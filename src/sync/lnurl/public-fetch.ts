import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * The address ranges a third-party LNURL server must not resolve to (owner decision D2: no private or loopback
 * address): IPv4 "this network", private, shared (CGNAT), loopback, link-local, IETF protocol assignments, the
 * documentation, benchmark and 6to4 relay ranges, multicast and reserved; IPv6 unspecified, loopback, IPv4-mapped and
 * -translated, discard, Teredo, documentation, 6to4, unique local, link-local and multicast.
 */
export const PRIVATE_RANGES: readonly [string, number, 'ipv4' | 'ipv6'][] = Object.freeze([
  ['0.0.0.0', 8, 'ipv4'],
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.0.0.0', 24, 'ipv4'],
  ['192.0.2.0', 24, 'ipv4'],
  ['192.88.99.0', 24, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['198.18.0.0', 15, 'ipv4'],
  ['198.51.100.0', 24, 'ipv4'],
  ['203.0.113.0', 24, 'ipv4'],
  ['224.0.0.0', 3, 'ipv4'],
  ['::', 128, 'ipv6'],
  ['::1', 128, 'ipv6'],
  ['::ffff:0:0', 96, 'ipv6'],
  ['64:ff9b::', 96, 'ipv6'],
  ['64:ff9b:1::', 48, 'ipv6'],
  ['100::', 64, 'ipv6'],
  ['2001::', 32, 'ipv6'],
  ['2001:db8::', 32, 'ipv6'],
  ['2002::', 16, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
  ['ff00::', 8, 'ipv6'],
]);

// One list per family: a BlockList matches an IPv4 address against its IPv4-mapped IPv6 subnet as well, and every
// IPv4-mapped IPv6 address is refused.
const PRIVATE = { ipv4: new BlockList(), ipv6: new BlockList() };
for (const [network, prefix, type] of PRIVATE_RANGES) {
  PRIVATE[type].addSubnet(network, prefix, type);
}

/** True for an IP address of the public internet: none of `PRIVATE_RANGES`, and no text that is no address. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) {
    return false;
  }
  const type = family === 4 ? 'ipv4' : 'ipv6';
  return !PRIVATE[type].check(address, type);
}

/** Why the public fetch gave no JSON answer; the LNURL client maps it to its own reasons. */
export class PublicFetchError extends Error {
  constructor(
    readonly reason: 'privateAddress' | 'status' | 'unreachable',
    readonly status?: number,
    readonly body?: string,
  ) {
    super(`public fetch failed: ${reason}${status === undefined ? '' : ` ${status}`}`);
  }
}

export type PublicFetchLimits = { timeoutMs: number; maxBytes: number; refusalMaxBytes: number };

export type ResolveAll = (
  hostname: string,
  callback: (error: Error | null, addresses: LookupAddress[]) => void,
) => void;

const defaultResolve: ResolveAll = (hostname, callback) => dnsLookup(hostname, { all: true, verbatim: true }, callback);

/**
 * The DNS lookup of a connection: every address the name resolves to must be public, or the connection is refused
 * (`privateAddress`); the connection then goes to exactly the addresses checked here, so a second answer of the name
 * cannot point it elsewhere (no DNS rebinding between the check and the connect).
 */
export function publicLookup(resolve: ResolveAll = defaultResolve): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, (error, addresses) => {
      if (error || addresses.length === 0) {
        callback(error ?? new PublicFetchError('unreachable'), '', 4);
        return;
      }
      if (!addresses.every((entry) => isPublicAddress(entry.address))) {
        callback(new PublicFetchError('privateAddress'), '', 4);
        return;
      }
      if ((options as { all?: boolean }).all) {
        (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, addresses);
        return;
      }
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

export type HttpsGet = (url: URL, options: RequestOptions) => ReturnType<typeof httpsRequest>;

/**
 * One GET of JSON from a third-party LNURL server (owner decision D2), the only way the sync service reaches a host
 * that is not on the fixed list: https with the system's certificate check, the DNS lookup of `publicLookup`, no
 * redirect followed (a 3xx is no answer), no cookie, no login, nothing of the wallet in the request, a time limit for
 * the whole request and a size limit for the body (a refusal is read up to `refusalMaxBytes` for its message).
 * Resolves the body text of a 200; rejects with `PublicFetchError` otherwise.
 */
export function publicGet(
  url: URL,
  headers: Record<string, string>,
  limits: PublicFetchLimits,
  get: HttpsGet = (target, options) => httpsRequest(target, options),
  resolve: ResolveAll = defaultResolve,
): Promise<string> {
  return new Promise<string>((done, failed) => {
    let settled = false;
    const finish = (error: PublicFetchError | undefined, body?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) failed(error);
      else done(body as string);
    };
    const request = get(url, { method: 'GET', headers, lookup: publicLookup(resolve), agent: false });
    const timer = setTimeout(() => {
      request.destroy();
      finish(new PublicFetchError('unreachable'));
    }, limits.timeoutMs);
    request.on('error', (error) =>
      finish(error instanceof PublicFetchError ? error : new PublicFetchError('unreachable')),
    );
    request.on('response', (response) => {
      const status = response.statusCode ?? 0;
      const refusal = status >= 400 && status < 500;
      if (status !== 200 && !refusal) {
        response.destroy();
        finish(new PublicFetchError('unreachable', status));
        return;
      }
      const max = refusal ? limits.refusalMaxBytes : limits.maxBytes;
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > max) {
          response.destroy();
          finish(refusal ? new PublicFetchError('status', status) : new PublicFetchError('unreachable'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', () => finish(new PublicFetchError('unreachable')));
      response.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        finish(refusal ? new PublicFetchError('status', status, body) : undefined, body);
      });
    });
    request.end();
  });
}
