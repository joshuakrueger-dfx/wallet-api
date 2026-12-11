import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { json } from 'express';
import { createHash } from 'node:crypto';
import { SessionAccountService } from '../../src/auth/session-account.service';
import { SessionGuard } from '../../src/auth/session.guard';
import { ClientKeyService } from '../../src/common/client-key.service';
import { walletError } from '../../src/common/wallet-error';
import { WALLET_ERROR_CATALOG } from '../../src/common/wallet-error-catalog';
import { WalletExceptionFilter, walletParserErrorMiddleware } from '../../src/common/wallet-exception.filter';
import { WalletFeatureGuard } from '../../src/config/wallet-feature.guard';
import { WalletFeatures } from '../../src/config/wallet-features';
import { PaymentConfirmationController } from '../../src/payment-confirmation/payment-confirmation.controller';
import { PaymentConfirmationModule } from '../../src/payment-confirmation/payment-confirmation.module';
import { PaymentConfirmationService } from '../../src/payment-confirmation/payment-confirmation.service';
import { featuresWith } from '../wallet-features.fixtures';

const ACCOUNT = '00000000-0000-4000-8000-0000000000e6';
const PAYMENT = '00000000-0000-4000-8000-0000000b17c1';
const SESSION_KEY = createHash('sha256').update('good').digest('hex');
const CLIENT = { key: 'client', networkKey: 'network' };
const ORIGIN = 'https://wallet.example';

/**
 * The payment-confirmation routes over HTTP (feature `paymentConfirmation`), with the service replaced: the feature
 * switch before the session, the validation pipe, and what the routes hand to the service (the session key, the
 * client keys and the origin of a begin).
 */
describe('payment-confirmation routes over HTTP', () => {
  const calls: unknown[][] = [];
  /** A begin finds the challenge lock busy. */
  let beginBusy = false;
  const begin =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args]);
      if (beginBusy) {
        throw walletError(503, 'ChallengeLockBusy');
      }
      return { options: { challenge: 'c', userVerification: 'required' }, challengeId: `${name}-id` };
    };
  const service = {
    get: async (...args: unknown[]) => (calls.push(['get', ...args]), { passkeyBeforePayment: false }),
    beginChange: begin('beginChange'),
    change: async (...args: unknown[]) => (calls.push(['change', ...args]), { passkeyBeforePayment: true }),
    beginPayment: begin('beginPayment'),
  };
  let app: INestApplication | undefined;
  let baseUrl: string;

  async function start(paymentConfirmation: boolean) {
    await app?.close();
    const moduleRef = await Test.createTestingModule({
      controllers: [PaymentConfirmationController],
      providers: [
        { provide: PaymentConfirmationService, useValue: service },
        { provide: ClientKeyService, useValue: { keysOf: () => CLIENT } },
        WalletFeatureGuard,
        SessionGuard,
        { provide: WalletFeatures, useValue: featuresWith({ paymentConfirmation }) },
        {
          provide: SessionAccountService,
          useValue: {
            requireAccountId: async (token: string) => {
              if (token !== 'good') throw walletError(401, 'SessionInvalid');
              return ACCOUNT;
            },
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
    const filter = new WalletExceptionFilter();
    app.use(json({ limit: '1mb' }));
    app.use(walletParserErrorMiddleware(filter));
    app.setGlobalPrefix('v1');
    app.useGlobalFilters(filter);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
    await app.listen(0, '127.0.0.1');
    baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  }

  /** `token` null sends no Authorization header. */
  async function call(method: string, path: string, body?: unknown, token: string | null = 'good') {
    const response = await fetch(`${baseUrl}/v1/wallet/payment-confirmation${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    return {
      status: response.status,
      code: parsed.code,
      body: parsed,
      retryAfter: response.headers.get('retry-after'),
    };
  }

  const assertion = { id: 'Y3JlZGVudGlhbA', response: { clientDataJSON: 'e30' }, clientExtensionResults: {} };
  const change = (overrides: Record<string, unknown> = {}) => ({
    passkeyBeforePayment: true,
    challengeId: '00000000-0000-4000-8000-0000000000aa',
    response: assertion,
    ...overrides,
  });
  const ROUTES = [
    ['GET', '', undefined],
    ['POST', '/setting/begin', {}],
    ['PUT', '/setting', change()],
    ['POST', '/begin', { kind: 'bitcoin', paymentId: PAYMENT }],
  ] as const;

  beforeEach(() => {
    calls.length = 0;
    beginBusy = false;
  });

  afterAll(async () => {
    await app?.close();
  });

  it('answers 403 WalletFeatureDisabled before the session check while the feature is off', async () => {
    await start(false);
    for (const [method, path, body] of ROUTES) {
      expect(await call(method, path, body, null)).toMatchObject({ status: 403, code: 'WalletFeatureDisabled' });
      expect(await call(method, path, body)).toMatchObject({ status: 403, code: 'WalletFeatureDisabled' });
    }
    expect(calls).toEqual([]);
  });

  it('needs a session on every route while the feature is on', async () => {
    await start(true);
    for (const [method, path, body] of ROUTES) {
      expect(await call(method, path, body, null)).toMatchObject({ status: 401, code: 'SessionRequired' });
      expect(await call(method, path, body, 'bad')).toMatchObject({ status: 401, code: 'SessionInvalid' });
    }
    expect(calls).toEqual([]);
  });

  it('reads the setting of the account of the session', async () => {
    expect(await call('GET', '')).toMatchObject({ status: 200, body: { passkeyBeforePayment: false } });
    expect(calls).toEqual([['get', ACCOUNT]]);
  });

  it('begins a change of the setting for the session, with the client keys and the origin', async () => {
    expect(await call('POST', '/setting/begin', {})).toMatchObject({
      status: 200,
      body: { challenge: 'c', userVerification: 'required', challengeId: 'beginChange-id' },
    });
    expect(calls).toEqual([['beginChange', ACCOUNT, SESSION_KEY, CLIENT, ORIGIN]]);
    beginBusy = true;
    expect(await call('POST', '/setting/begin', {})).toMatchObject({
      status: 503,
      code: 'ChallengeLockBusy',
      retryAfter: '2',
    });
  });

  it('hands a change with its assertion to the service and checks only its JSON types', async () => {
    expect(await call('PUT', '/setting', change({ stray: 1 }))).toMatchObject({
      status: 200,
      body: { passkeyBeforePayment: true },
    });
    expect(calls).toEqual([['change', ACCOUNT, SESSION_KEY, change()]]);
    calls.length = 0;
    for (const body of [
      {},
      change({ passkeyBeforePayment: 'true' }),
      change({ passkeyBeforePayment: undefined }),
      change({ challengeId: 7 }),
      change({ challengeId: undefined }),
      change({ response: 'assertion' }),
      change({ response: undefined }),
    ]) {
      expect(await call('PUT', '/setting', body)).toMatchObject({ status: 400, code: 'BadRequest' });
    }
    expect(calls).toEqual([]);
  });

  it('begins the assertion of one payment of a known kind', async () => {
    for (const kind of ['bitcoin', 'spark']) {
      expect(await call('POST', '/begin', { kind, paymentId: PAYMENT })).toMatchObject({
        status: 200,
        body: { challenge: 'c', challengeId: 'beginPayment-id' },
      });
      expect(calls.pop()).toEqual(['beginPayment', ACCOUNT, SESSION_KEY, kind, PAYMENT, CLIENT, ORIGIN]);
    }
    for (const body of [
      {},
      { kind: 'evm', paymentId: PAYMENT },
      { kind: 'bitcoin' },
      { kind: 'bitcoin', paymentId: 'p' },
      { kind: 'bitcoin', paymentId: 7 },
    ]) {
      expect(await call('POST', '/begin', body)).toMatchObject({ status: 400, code: 'BadRequest' });
    }
    expect(calls).toEqual([]);
    beginBusy = true;
    expect(await call('POST', '/begin', { kind: 'spark', paymentId: PAYMENT })).toMatchObject({
      status: 503,
      code: 'ChallengeLockBusy',
      retryAfter: '2',
    });
  });

  it('tells the user what a refused payment needs', () => {
    const refused = walletError(403, 'PaymentConfirmationRequired').getResponse();
    expect(refused).toEqual({
      statusCode: 403,
      code: 'PaymentConfirmationRequired',
      message: 'PaymentConfirmationRequired',
      userMessage: WALLET_ERROR_CATALOG.PaymentConfirmationRequired.userMessage,
      retryable: false,
    });
  });

  it('is a module that provides the check to the payment modules', () => {
    expect(Reflect.getMetadata('exports', PaymentConfirmationModule)).toEqual([PaymentConfirmationService]);
    expect(Reflect.getMetadata('controllers', PaymentConfirmationModule)).toEqual([PaymentConfirmationController]);
  });
});
