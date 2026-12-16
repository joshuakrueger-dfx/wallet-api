import { WALLET_ENVIRONMENTS } from '../../src/config/environment';
import { LNURL_HOSTS, LnurlHostList, parseLocalOrigins } from '../../src/config/lnurl-hosts';

function connect(list: LnurlHostList, url: string): string | undefined {
  return list.listed(new URL(url))?.connect.toString();
}

describe('the LNURL host list', () => {
  it('names the DFX API of each environment and nothing on loc', () => {
    expect(LNURL_HOSTS).toEqual({
      prd: ['api.dfx.swiss'],
      stg: ['stg.api.dfx.swiss'],
      dev: ['dev.api.dfx.swiss'],
      loc: [],
    });
    expect(Object.keys(LNURL_HOSTS).sort()).toEqual([...WALLET_ENVIRONMENTS].sort());
    expect(Object.isFrozen(LNURL_HOSTS) && Object.isFrozen(LNURL_HOSTS.prd)).toBe(true);
  });

  it('lists exactly the host of its environment, on https and the default port', () => {
    const prd = LnurlHostList.forEnvironment('prd', undefined);
    const url = 'https://api.dfx.swiss/v1/lnurlp/pl_1?x=1';
    expect(prd.listed(new URL(url))).toEqual({ link: new URL(url), connect: new URL(url) });
    expect(connect(prd, 'https://API.DFX.SWISS/v1/lnurlp/pl_1')).toBe('https://api.dfx.swiss/v1/lnurlp/pl_1');
    expect(connect(prd, 'https://api.dfx.swiss:443/x')).toBe('https://api.dfx.swiss/x');
    for (const refused of [
      'http://api.dfx.swiss/x',
      'https://api.dfx.swiss:8443/x',
      'https://user:pw@api.dfx.swiss/x',
      'https://user@api.dfx.swiss/x',
      'https://dev.api.dfx.swiss/x',
      'https://evil-api.dfx.swiss/x',
      'https://api.dfx.swiss.evil.example/x',
      'https://api.dfx.swiss./x',
      'https://dfx.swiss/x',
    ]) {
      expect(connect(prd, refused)).toBeUndefined();
    }
    expect(connect(LnurlHostList.forEnvironment('dev', undefined), 'https://dev.api.dfx.swiss/x')).toBe(
      'https://dev.api.dfx.swiss/x',
    );
    expect(connect(LnurlHostList.forEnvironment('stg', ''), 'https://api.dfx.swiss/x')).toBeUndefined();
    expect(connect(LnurlHostList.forEnvironment('loc', undefined), 'https://api.dfx.swiss/x')).toBeUndefined();
  });

  it('maps a local origin to the origin to connect to, only on loc', () => {
    const loc = LnurlHostList.forEnvironment(
      'loc',
      ' http://localhost:3000=http://api:3000 , https://a.test=http://b ',
    );
    expect(loc.listed(new URL('http://localhost:3000/v1/lnurlp/pl_1?timeout=0'))).toEqual({
      link: new URL('http://localhost:3000/v1/lnurlp/pl_1?timeout=0'),
      connect: new URL('http://api:3000/v1/lnurlp/pl_1?timeout=0'),
    });
    expect(connect(loc, 'https://a.test/x')).toBe('http://b/x');
    for (const refused of [
      'http://localhost:3001/x',
      'https://localhost:3000/x',
      'http://localhost/x',
      'http://u@localhost:3000/x',
    ]) {
      expect(connect(loc, refused)).toBeUndefined();
    }
    for (const environment of ['prd', 'stg', 'dev'] as const) {
      expect(() => LnurlHostList.forEnvironment(environment, 'http://localhost:3000=http://api:3000')).toThrow(
        'LNURL_LOCAL_ORIGINS is accepted only on loc',
      );
    }
  });

  it('stops the start for a malformed local pair', () => {
    for (const raw of [
      'http://localhost:3000',
      'http://localhost:3000=http://api:3000=x',
      'http://localhost:3000/v1=http://api:3000',
      'ftp://a=http://b',
      'http://a=ftp://b',
      'http://u:p@a=http://b',
      'not a url=http://b',
      'http://a=',
    ]) {
      expect(() => parseLocalOrigins(raw, 'loc')).toThrow('LNURL_LOCAL_ORIGINS must be pairs');
    }
    expect(parseLocalOrigins('   ', 'prd').size).toBe(0);
    expect(connect(new LnurlHostList(['pay.example']), 'https://pay.example/x')).toBe('https://pay.example/x');
    expect(parseLocalOrigins('http://a/=http://b/', 'loc').get('http://a')?.toString()).toBe('http://b/');
  });
});
