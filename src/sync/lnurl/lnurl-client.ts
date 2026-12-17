import { LnurlHostList } from '../../config/lnurl-hosts';
import { FetchLike, SYNC_USER_AGENT, discard, readLimited } from '../prices/http-json';
import { PublicFetchError, PublicFetchLimits, publicGet } from './public-fetch';

/** Largest answer of a pay request or a callback; a DFX pay request is about 2 KiB. */
export const LNURL_MAX_BYTES = 64 * 1024;
/** A DFX pay request waits up to 10 s for a pending payment (`GET /v1/lnurlp/<id>`), so a little more. */
export const LNURL_TIMEOUT_MS = 15_000;

/** Largest body of a refusal (4xx) the client reads for its `message`; a NestJS error answer is under 200 bytes. */
export const LNURL_REFUSAL_MAX_BYTES = 4 * 1024;

/**
 * Why a request gave no JSON answer: not reachable (a host that is neither listed nor public, or a third-party name
 * that resolves to a private address), refused by the server (4xx, kept with the `message` of its JSON body, when it
 * names one), or not answered properly.
 */
export class LnurlRequestError extends Error {
  constructor(
    readonly reason: 'hostNotAllowed' | 'status' | 'unreachable',
    readonly status?: number,
    readonly answerMessage?: string,
  ) {
    super(status === undefined ? `LNURL request failed: ${reason}` : `LNURL request failed: ${reason} ${status}`);
  }
}

/** The `message` of a refusal's JSON body (`{ statusCode, message, error }` of the DFX API); undefined otherwise. */
function messageOf(text: string): string | undefined {
  try {
    const body: unknown = JSON.parse(text);
    const message = typeof body === 'object' && body !== null ? (body as { message?: unknown }).message : undefined;
    return typeof message === 'string' ? message : undefined;
  } catch {
    return undefined;
  }
}

/** The message of a refusal read from a fetch answer, within `LNURL_REFUSAL_MAX_BYTES`. */
async function refusalMessage(response: Response, host: string): Promise<string | undefined> {
  try {
    return messageOf(await readLimited(response, LNURL_REFUSAL_MAX_BYTES, host));
  } catch {
    return undefined;
  }
}

/** The GET of a third-party LNURL server: the body text of a 200, `PublicFetchError` otherwise (`public-fetch.ts`). */
export type PublicGet = (url: URL, headers: Record<string, string>, limits: PublicFetchLimits) => Promise<string>;

const HEADERS = { accept: 'application/json', 'user-agent': SYNC_USER_AGENT };

/**
 * The only HTTP client of the LNURL lookups: a GET of JSON, checked before every request (`LnurlHostList.reachable`,
 * src/config/lnurl-hosts.ts), no redirect, a time and a size limit, no cookie, no login, nothing of the wallet in the
 * request. A listed DFX API host is asked with `fetch` (at its mapped origin on `loc`); a third-party LNURL server
 * (owner decision D2) only through `publicGet`, which connects to public addresses only.
 */
export class LnurlClient {
  constructor(
    private readonly hosts: LnurlHostList,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly timeoutMs = LNURL_TIMEOUT_MS,
    private readonly publicGetImpl: PublicGet = (url, headers, limits) => publicGet(url, headers, limits),
  ) {}

  async getJson(url: URL): Promise<unknown> {
    const reachable = this.hosts.reachable(url);
    if (!reachable) {
      throw new LnurlRequestError('hostNotAllowed');
    }
    if (!reachable.dfx) {
      return this.getPublic(url);
    }
    let response: Response;
    try {
      response = await this.fetchImpl(reachable.connect.toString(), {
        method: 'GET',
        headers: HEADERS,
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new LnurlRequestError('unreachable');
    }
    if (response.status >= 400 && response.status < 500) {
      throw new LnurlRequestError('status', response.status, await refusalMessage(response, url.hostname));
    }
    if (response.status !== 200) {
      await discard(response.body);
      throw new LnurlRequestError('unreachable', response.status);
    }
    try {
      return JSON.parse(await readLimited(response, LNURL_MAX_BYTES, url.hostname)) as unknown;
    } catch {
      throw new LnurlRequestError('unreachable');
    }
  }

  private async getPublic(url: URL): Promise<unknown> {
    let body: string;
    try {
      body = await this.publicGetImpl(url, HEADERS, {
        timeoutMs: this.timeoutMs,
        maxBytes: LNURL_MAX_BYTES,
        refusalMaxBytes: LNURL_REFUSAL_MAX_BYTES,
      });
    } catch (error) {
      if (error instanceof PublicFetchError && error.reason === 'privateAddress') {
        throw new LnurlRequestError('hostNotAllowed');
      }
      if (error instanceof PublicFetchError && error.reason === 'status') {
        throw new LnurlRequestError(
          'status',
          error.status,
          error.body === undefined ? undefined : messageOf(error.body),
        );
      }
      throw new LnurlRequestError('unreachable', error instanceof PublicFetchError ? error.status : undefined);
    }
    try {
      return JSON.parse(body) as unknown;
    } catch {
      throw new LnurlRequestError('unreachable');
    }
  }
}
