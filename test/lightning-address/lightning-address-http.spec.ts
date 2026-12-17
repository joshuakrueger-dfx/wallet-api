import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SessionAccountService } from '../../src/auth/session-account.service';
import { SessionGuard } from '../../src/auth/session.guard';
import { WalletExceptionFilter } from '../../src/common/wallet-exception.filter';
import { WalletFamilies } from '../../src/config/wallet-families';
import { WalletFeatureGuard } from '../../src/config/wallet-feature.guard';
import { WalletFeatures } from '../../src/config/wallet-features';
import { LightningAddressController } from '../../src/lightning-address/lightning-address.controller';
import { LightningAddressService } from '../../src/lightning-address/lightning-address.service';
import { LnurlPayController } from '../../src/lightning-address/lnurl-pay.controller';
import { SparkFamilyGuard } from '../../src/spark/spark-family.guard';
import { allFamiliesOn, launchFamilies } from '../wallet-families.fixtures';
import { featuresWith } from '../wallet-features.fixtures';

// The guard order of /v1/wallet/lightning-address (README.md, "Lightning address"): the spark family, then the feature
// `lightningAddress`, both before the session check; then the session, then validation.

const ACCOUNT = 'account-1';

function fakeService() {
  return {
    get: jest.fn(async () => ({ lightningAddress: null })),
    claim: jest.fn(async () => ({ username: 'alice', claimedAt: '2026-12-17T10:00:00.000Z' })),
    release: jest.fn(async () => undefined),
    payRequest: jest.fn(async () => ({ status: 200, body: { tag: 'payRequest' } })),
    invoice: jest.fn(async () => ({ status: 200, body: { status: 'ERROR', reason: 'receiver offline' } })),
  };
}

async function start(families: WalletFamilies, feature: boolean) {
  const service = fakeService();
  const accounts = { requireAccountId: jest.fn(async () => ACCOUNT) };
  const moduleRef = await Test.createTestingModule({
    controllers: [LightningAddressController, LnurlPayController],
    providers: [
      { provide: WalletFamilies, useValue: families },
      { provide: WalletFeatures, useValue: featuresWith({ lightningAddress: feature }) },
      { provide: SessionAccountService, useValue: accounts },
      { provide: LightningAddressService, useValue: service },
      SessionGuard,
      SparkFamilyGuard,
      WalletFeatureGuard,
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalFilters(new WalletExceptionFilter());
  await app.listen(0, '127.0.0.1');
  return { app, baseUrl: (await app.getUrl()).replace('[::1]', '127.0.0.1'), service, accounts };
}

const ROUTES: [string, string, unknown][] = [
  ['GET', '/v1/wallet/lightning-address', undefined],
  ['PUT', '/v1/wallet/lightning-address', { username: 'alice' }],
  ['POST', '/v1/wallet/lightning-address/release', undefined],
  ['GET', '/v1/wallet/lnurlp/alice', undefined],
  ['GET', '/v1/wallet/lnurlp/alice/invoice?amount=1000', undefined],
];
const OWN_ROUTES = ROUTES.slice(0, 3);

function request(baseUrl: string, method: string, path: string, body?: unknown, session = true) {
  const headers: Record<string, string> = {};
  if (session) headers.authorization = 'Bearer token';
  if (body !== undefined) headers['content-type'] = 'application/json';
  return fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

describe.each([
  ['the spark family is off', false, true, 'WalletFamilyDisabled'],
  ['the feature lightningAddress is off', true, false, 'WalletFeatureDisabled'],
  ['both are off', false, false, 'WalletFamilyDisabled'],
])('Lightning-address routes while %s', (_label, sparkOn, featureOn, code) => {
  let started: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => (started = await start(sparkOn ? allFamiliesOn() : launchFamilies(), featureOn)));
  afterAll(() => started.app.close());

  it.each(ROUTES)('%s %s answers 403 before the session check and touches nothing', async (method, path, body) => {
    for (const session of [true, false]) {
      const response = await request(started.baseUrl, method, path, body, session);
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ code });
    }
    expect(started.accounts.requireAccountId).not.toHaveBeenCalled();
    for (const call of Object.values(started.service)) expect(call).not.toHaveBeenCalled();
  });
});

describe('Lightning-address routes while the spark family and the feature are on', () => {
  let started: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => (started = await start(allFamiliesOn(), true)));
  afterAll(() => started.app.close());

  it.each(OWN_ROUTES)('%s %s needs a session', async (method, path, body) => {
    const response = await request(started.baseUrl, method, path, body, false);
    expect(response.status).toBe(401);
  });

  it('reads, claims and releases the address of the session account', async () => {
    let response = await request(started.baseUrl, 'GET', '/v1/wallet/lightning-address');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ lightningAddress: null });
    expect(started.service.get).toHaveBeenCalledWith(ACCOUNT);

    response = await request(started.baseUrl, 'PUT', '/v1/wallet/lightning-address', { username: 'alice' });
    expect(response.status).toBe(200);
    expect(started.service.claim).toHaveBeenCalledWith(ACCOUNT, 'alice');

    response = await request(started.baseUrl, 'POST', '/v1/wallet/lightning-address/release');
    expect(response.status).toBe(204);
    expect(started.service.release).toHaveBeenCalledWith(ACCOUNT);
  });

  it('refuses a claim without a username before the service', async () => {
    started.service.claim.mockClear();
    const response = await request(started.baseUrl, 'PUT', '/v1/wallet/lightning-address', {});
    expect(response.status).toBe(400);
    expect(started.service.claim).not.toHaveBeenCalled();
  });
});

describe('the public LNURL-pay routes while the spark family and the feature are on', () => {
  let started: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => (started = await start(allFamiliesOn(), true)));
  afterAll(() => started.app.close());

  it('answers the pay request without a session, with the status and body of the service, never cached', async () => {
    const response = await request(started.baseUrl, 'GET', '/v1/wallet/lnurlp/alice', undefined, false);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ tag: 'payRequest' });
    expect(started.service.payRequest).toHaveBeenCalledWith('alice');
    expect(started.accounts.requireAccountId).not.toHaveBeenCalled();
  });

  it('answers the invoice callback with the amount of the query, and an LNURL error with its status', async () => {
    started.service.invoice.mockResolvedValueOnce({ status: 404, body: { status: 'ERROR', reason: 'Unknown' } });
    let response = await request(started.baseUrl, 'GET', '/v1/wallet/lnurlp/bob/invoice?amount=5000', undefined, false);
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ status: 'ERROR', reason: 'Unknown' });
    expect(started.service.invoice).toHaveBeenCalledWith('bob', '5000');
    response = await request(started.baseUrl, 'GET', '/v1/wallet/lnurlp/alice/invoice?amount=1000', undefined, false);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ status: 'ERROR', reason: 'receiver offline' });
  });
});
