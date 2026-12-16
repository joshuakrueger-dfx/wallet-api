import type { WalletEnvironment } from './environment';

/**
 * The hosts whose LNURL-pay routes the wallet resolves (docs/spark-scan-to-pay.md, section 4): the public `lnurlp`
 * routes of the DFX API of each environment, called without a login. The list is fixed in code, one per environment;
 * no switch file entry and no environment variable widens it. Only `loc` takes `LNURL_LOCAL_ORIGINS`, pairs
 * `<origin in the link>=<origin to connect to>` separated by commas, because a local DFX API writes
 * `http://localhost:<port>` into its links and is reached under another name (the app's Full-Stack harness); the
 * variable on any other environment stops the start.
 */
export const LNURL_HOSTS: Readonly<Record<WalletEnvironment, readonly string[]>> = Object.freeze({
  prd: Object.freeze(['api.dfx.swiss']),
  stg: Object.freeze(['stg.api.dfx.swiss']),
  dev: Object.freeze(['dev.api.dfx.swiss']),
  loc: Object.freeze([]),
});

/** The variable of the local pairs (`loc` only). */
export const LNURL_LOCAL_ORIGINS_VARIABLE = 'LNURL_LOCAL_ORIGINS';

/** A URL of a listed host: `link` as the link names it, `connect` where the request goes (equal but on `loc`). */
export type ListedLnurl = { link: URL; connect: URL };

const LOCAL_RULE = `${LNURL_LOCAL_ORIGINS_VARIABLE} must be pairs <origin>=<origin> of http or https origins, separated by commas`;

function parseOrigin(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(LOCAL_RULE);
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    raw.replace(/\/$/, '').toLowerCase() !== url.origin
  ) {
    throw new Error(LOCAL_RULE);
  }
  return url;
}

/** Parses `LNURL_LOCAL_ORIGINS` into link origin -> connect origin; throws (stops the start) for anything else. */
export function parseLocalOrigins(raw: string | undefined, environment: WalletEnvironment): ReadonlyMap<string, URL> {
  const text = raw?.trim() ?? '';
  if (text === '') {
    return new Map();
  }
  if (environment !== 'loc') {
    throw new Error(`${LNURL_LOCAL_ORIGINS_VARIABLE} is accepted only on loc`);
  }
  const pairs = new Map<string, URL>();
  for (const pair of text.split(',')) {
    const parts = pair.trim().split('=');
    if (parts.length !== 2) {
      throw new Error(LOCAL_RULE);
    }
    pairs.set(parseOrigin(parts[0].trim()).origin, parseOrigin(parts[1].trim()));
  }
  return pairs;
}

/**
 * The host list of one process. `listed` answers the URL to connect to for a URL of a listed host, and undefined for
 * every other URL: another host, another scheme or port than the list's (`https`, port 443), user info. Both the
 * endpoints (to refuse a destination before a lookup is written) and the sync service (before every request) ask it.
 */
export class LnurlHostList {
  private readonly hosts: ReadonlySet<string>;

  constructor(
    hosts: readonly string[],
    private readonly localOrigins: ReadonlyMap<string, URL> = new Map(),
  ) {
    this.hosts = new Set(hosts);
  }

  static forEnvironment(environment: WalletEnvironment, localOrigins: string | undefined): LnurlHostList {
    return new LnurlHostList(LNURL_HOSTS[environment], parseLocalOrigins(localOrigins, environment));
  }

  listed(url: URL): ListedLnurl | undefined {
    if (url.username || url.password) {
      return undefined;
    }
    const local = this.localOrigins.get(url.origin);
    if (local) {
      return { link: url, connect: new URL(`${url.pathname}${url.search}`, local) };
    }
    if (url.protocol !== 'https:' || url.port !== '' || !this.hosts.has(url.hostname)) {
      return undefined;
    }
    return { link: url, connect: url };
  }
}
