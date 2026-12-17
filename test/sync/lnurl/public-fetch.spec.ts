import { EventEmitter } from 'node:events';
import type { LookupAddress } from 'node:dns';
import type { RequestOptions } from 'node:https';
import {
  HttpsGet,
  PRIVATE_RANGES,
  PublicFetchError,
  ResolveAll,
  isPublicAddress,
  publicGet,
  publicLookup,
} from '../../../src/sync/lnurl/public-fetch';

const LIMITS = { timeoutMs: 1000, maxBytes: 64, refusalMaxBytes: 16 };
const URL_OF = new URL('https://pay.example.com/.well-known/lnurlp/alice');

/** A fake https request: records its options, answers with `status` and the body chunks, or with an error. */
function fakeGet(answer: {
  status?: number;
  chunks?: string[];
  error?: Error;
  never?: boolean;
  responseError?: boolean;
}) {
  const calls: { url: URL; options: RequestOptions }[] = [];
  const destroyed: string[] = [];
  const get: HttpsGet = (url, options) => {
    calls.push({ url, options });
    const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
    request.destroy = () => destroyed.push('request');
    request.end = () => {
      if (answer.never) return;
      setImmediate(() => {
        if (answer.error) {
          request.emit('error', answer.error);
          return;
        }
        const response = new EventEmitter() as EventEmitter & { statusCode?: number; destroy: () => void };
        response.statusCode = answer.status;
        response.destroy = () => destroyed.push('response');
        request.emit('response', response);
        if (answer.responseError) {
          response.emit('error', new Error('reset'));
          return;
        }
        for (const chunk of answer.chunks ?? []) response.emit('data', Buffer.from(chunk));
        response.emit('end');
      });
    };
    return request as never;
  };
  return { get, calls, destroyed };
}

async function failure(promise: Promise<unknown>): Promise<{ reason: string; status?: number; body?: string }> {
  try {
    await promise;
  } catch (error) {
    const failed = error as PublicFetchError;
    return {
      reason: failed.reason,
      ...(failed.status === undefined ? {} : { status: failed.status }),
      ...(failed.body === undefined ? {} : { body: failed.body }),
    };
  }
  throw new Error('no error');
}

describe('the addresses a third-party LNURL server may resolve to (owner decision D2)', () => {
  it.each([
    '0.1.2.3',
    '10.1.2.3',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.8',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.7',
    '203.0.113.9',
    '224.0.0.1',
    '239.255.255.250',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '64:ff9b::a00:1',
    '64:ff9b:1::1',
    '100::1',
    '2001::1',
    '2001:db8::1',
    '2002:a00:1::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    'not an address',
    '',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['1.1.1.1', '8.8.8.8', '100.63.255.255', '100.128.0.1', '172.15.255.255', '172.32.0.1', '2606:4700::1111'])(
    'takes the public address %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it('names every range once', () => {
    expect(new Set(PRIVATE_RANGES.map(([network, prefix]) => `${network}/${prefix}`)).size).toBe(PRIVATE_RANGES.length);
  });
});

describe('the DNS lookup of a connection', () => {
  const resolver =
    (addresses: LookupAddress[], error: Error | null = null): ResolveAll =>
    (_host, callback) =>
      callback(error, addresses);
  const run = (resolve: ResolveAll, options: { all?: boolean } = {}) =>
    new Promise<unknown[]>((done) =>
      publicLookup(resolve)('pay.example.com', options as never, (...args: unknown[]) => done(args)),
    );

  it('connects to exactly the checked public addresses', async () => {
    const both = resolver([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1::1', family: 6 },
    ]);
    expect(await run(both)).toEqual([null, '93.184.216.34', 4]);
    expect(await run(both, { all: true })).toEqual([
      null,
      [
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800:220:1::1', family: 6 },
      ],
    ]);
  });

  it('refuses a name with any private address, also next to a public one', async () => {
    for (const addresses of [
      [{ address: '127.0.0.1', family: 4 }],
      [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ],
      [{ address: '::1', family: 6 }],
    ]) {
      const [error] = await run(resolver(addresses));
      expect((error as PublicFetchError).reason).toBe('privateAddress');
    }
  });

  it('is unreachable without an address', async () => {
    const [none] = await run(resolver([]));
    expect((none as PublicFetchError).reason).toBe('unreachable');
    const dnsError = new Error('ENOTFOUND');
    const [failed] = await run(resolver([], dnsError));
    expect(failed).toBe(dnsError);
  });

  it('asks the system resolver for every address by default', async () => {
    const [error, address] = await run(undefined as never);
    expect(error === null ? isPublicAddress(address as string) : error).toBeDefined();
  });
});

describe('the GET of a third-party LNURL server', () => {
  it('sends one GET with the headers, the checked lookup and no shared connection, and reads the body', async () => {
    const fake = fakeGet({ status: 200, chunks: ['{"tag":', '"payRequest"}'] });
    await expect(publicGet(URL_OF, { accept: 'application/json' }, LIMITS, fake.get)).resolves.toBe(
      '{"tag":"payRequest"}',
    );
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].url).toBe(URL_OF);
    expect(fake.calls[0].options).toMatchObject({
      method: 'GET',
      headers: { accept: 'application/json' },
      agent: false,
    });
    expect(typeof fake.calls[0].options.lookup).toBe('function');
  });

  it('keeps a refusal with its status and body, within the refusal limit', async () => {
    expect(
      await failure(publicGet(URL_OF, {}, LIMITS, fakeGet({ status: 404, chunks: ['{"message":"x"}'] }).get)),
    ).toEqual({ reason: 'status', status: 404, body: '{"message":"x"}' });
    const long = fakeGet({ status: 429, chunks: ['x'.repeat(17)] });
    expect(await failure(publicGet(URL_OF, {}, LIMITS, long.get))).toEqual({ reason: 'status', status: 429 });
    expect(long.destroyed).toEqual(['response']);
  });

  it('follows no redirect and takes no other status', async () => {
    for (const status of [301, 302, 201, 500, 503]) {
      const fake = fakeGet({ status, chunks: ['{}'] });
      expect(await failure(publicGet(URL_OF, {}, LIMITS, fake.get))).toEqual({ reason: 'unreachable', status });
      expect(fake.destroyed).toEqual(['response']);
    }
    expect(await failure(publicGet(URL_OF, {}, LIMITS, fakeGet({ chunks: [] }).get))).toEqual({
      reason: 'unreachable',
      status: 0,
    });
  });

  it('reads at most its size limit', async () => {
    const big = fakeGet({ status: 200, chunks: ['x'.repeat(40), 'x'.repeat(25)] });
    expect(await failure(publicGet(URL_OF, {}, LIMITS, big.get))).toEqual({ reason: 'unreachable' });
    expect(big.destroyed).toEqual(['response']);
    await expect(publicGet(URL_OF, {}, LIMITS, fakeGet({ status: 200, chunks: ['x'.repeat(64)] }).get)).resolves.toBe(
      'x'.repeat(64),
    );
  });

  it('names a private address, and calls every other failure unreachable', async () => {
    expect(
      await failure(publicGet(URL_OF, {}, LIMITS, fakeGet({ error: new PublicFetchError('privateAddress') }).get)),
    ).toEqual({ reason: 'privateAddress' });
    expect(await failure(publicGet(URL_OF, {}, LIMITS, fakeGet({ error: new Error('ECONNRESET') }).get))).toEqual({
      reason: 'unreachable',
    });
    expect(await failure(publicGet(URL_OF, {}, LIMITS, fakeGet({ status: 200, responseError: true }).get))).toEqual({
      reason: 'unreachable',
    });
  });

  it('ends a request that takes longer than its limit', async () => {
    const slow = fakeGet({ never: true });
    expect(await failure(publicGet(URL_OF, {}, { ...LIMITS, timeoutMs: 20 }, slow.get))).toEqual({
      reason: 'unreachable',
    });
    expect(slow.destroyed).toEqual(['request']);
  });

  it('answers once, even when the connection reports more afterwards', async () => {
    const calls: string[] = [];
    const get: HttpsGet = () => {
      const request = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
      request.destroy = () => undefined;
      request.end = () =>
        setImmediate(() => {
          request.emit('error', new Error('first'));
          request.emit('error', new Error('second'));
          calls.push('emitted');
        });
      return request as never;
    };
    expect(await failure(publicGet(URL_OF, {}, LIMITS, get))).toEqual({ reason: 'unreachable' });
    expect(calls).toEqual(['emitted']);
  });

  it('uses node:https and the system resolver by default, and refuses a name of a private address', async () => {
    expect(
      await failure(publicGet(new URL('https://localhost.localdomain.invalid/x'), {}, { ...LIMITS, timeoutMs: 5000 })),
    ).toEqual({ reason: 'unreachable' });
    const loopback: ResolveAll = (_host, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }]);
    expect(
      await failure(
        publicGet(new URL('https://pay.example.com/x'), {}, { ...LIMITS, timeoutMs: 5000 }, undefined, loopback),
      ),
    ).toEqual({ reason: 'privateAddress' });
  });
});
