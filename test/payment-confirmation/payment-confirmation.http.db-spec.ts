import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { bitcoinNetwork, decodeWalletAddress } from '../../src/bitcoin/bitcoin-network';
import { BitcoinSendService } from '../../src/bitcoin/bitcoin-send.service';
import { BitcoinSendStore } from '../../src/bitcoin/bitcoin-send.store';
import { WalletFamilies } from '../../src/config/wallet-families';
import { WalletFeatures } from '../../src/config/wallet-features';
import { PaymentConfirmationService } from '../../src/payment-confirmation/payment-confirmation.service';
import { TestAuthenticator } from '../architecture/test-authenticator';
import {
  CHANGE,
  DESTINATION,
  PREVIOUS_TRANSACTIONS,
  RECEIVE,
  signedHex,
  spendableUtxo,
} from '../bitcoin-service.fixtures';
import { freshSchema, testDatabaseUrl } from '../sync/support/database';
import { allFamiliesOn } from '../wallet-families.fixtures';
import { featuresWith } from '../wallet-features.fixtures';

/**
 * "Passkey before every payment" over HTTP, end to end (README, "Payment confirmation"): the whole service (AppModule,
 * the production request pipeline) on a real Postgres database, with passkeys of a software authenticator whose
 * assertions the real WebAuthn verifier checks. The setting is switched with an assertion; while it is on, the submit
 * of a prepared Bitcoin payment and the signature of a Spark send are stored only with an assertion for exactly that
 * payment; while it or the feature is off, both routes answer as without the feature.
 */

const REGTEST = 'BitcoinRegtest';
const BITCOIN = `/v1/wallet/bitcoin/${REGTEST}`;
const CONFIRMATION = '/v1/wallet/payment-confirmation';
const ORIGIN = 'http://localhost:3000';

type Answer = { status: number; body: any; retryAfter: string | null };

describe('payment confirmation over HTTP (Postgres)', () => {
  let owner: DataSource;
  let app: INestApplication | undefined;
  let baseUrl: string;
  let passkey: TestAuthenticator;
  let token: string;
  let accountId: string;

  /** Starts the whole service with the feature `paymentConfirmation` on or off (every other feature on). */
  async function start(paymentConfirmation: boolean): Promise<void> {
    await app?.close();
    Object.assign(process.env, {
      ENVIRONMENT: 'loc',
      DATABASE_URL: testDatabaseUrl(),
      WALLET_SESSION_SECRET: 'payment-confirmation-test-session-secret',
      PASSKEY_RP_ID: 'localhost',
      PASSKEY_ORIGIN: ORIGIN,
    });
    // Imported only now: the configuration module reads the variables above when the module is loaded.
    const { AppModule } = await import('../../src/app.module');
    const { configureWalletApp } = await import('../../src/app-setup');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(WalletFamilies)
      .useValue(allFamiliesOn())
      .overrideProvider(WalletFeatures)
      .useValue(featuresWith({ paymentConfirmation }))
      // The broadcaster does not run here: submit waits 300 ms for it instead of 5 s.
      .overrideProvider(BitcoinSendService)
      .useFactory({
        factory: (
          config: ConfigService,
          store: BitcoinSendStore,
          features: WalletFeatures,
          confirmations: PaymentConfirmationService,
        ) => new BitcoinSendService(config, store, { waitMs: 300, pollMs: 20 }, features, undefined, confirmations),
        inject: [ConfigService, BitcoinSendStore, WalletFeatures, PaymentConfirmationService],
      })
      .compile();
    app = moduleRef.createNestApplication({ bodyParser: false, logger: false });
    configureWalletApp(app, 'loc', ORIGIN);
    await app.listen(0, '127.0.0.1');
    baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  }

  beforeAll(async () => {
    owner = await freshSchema();
    await start(true);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await owner?.destroy();
  });

  beforeEach(async () => {
    for (const table of [
      'btc_outgoing_transaction',
      'bitcoin_prepared_payment',
      'spark_send_request',
      'btc_utxo',
      'btc_transaction',
      'btc_address_transaction',
      'btc_address_request',
      'btc_address_owner',
      'btc_watched_address',
      'btc_chain_tip',
      'btc_fee_estimate',
      'passkey_challenge',
      'passkey_ceremony_begin',
      'passkey_credential',
      'wallet_account',
    ]) {
      await owner.query(`DELETE FROM "${table}"`);
    }
    passkey = new TestAuthenticator('localhost', ORIGIN);
    ({ token, accountId } = await register(passkey));
    await storeSyncedWallet(accountId, ['1', '2']);
  });

  async function call(method: string, path: string, json?: unknown, session = token): Promise<Answer> {
    const headers: Record<string, string> = { origin: ORIGIN };
    if (session) {
      headers.authorization = `Bearer ${session}`;
    }
    if (json !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: text ? JSON.parse(text) : undefined,
      retryAfter: response.headers.get('retry-after'),
    };
  }

  async function register(authenticator: TestAuthenticator): Promise<{ token: string; accountId: string }> {
    const begin = await call('POST', '/v1/wallet/register/begin', {}, '');
    const finish = await call(
      'POST',
      '/v1/wallet/register/finish',
      { challengeId: begin.body.challengeId, response: authenticator.register(begin.body.challenge) },
      '',
    );
    expect(finish.status).toBe(200);
    return { token: finish.body.token, accountId: finish.body.accountId };
  }

  /** A new login with the same passkey: a second session of the same wallet account. */
  async function login(authenticator: TestAuthenticator): Promise<string> {
    const begin = await call('POST', '/v1/wallet/authenticate/begin', {}, '');
    const finish = await call(
      'POST',
      '/v1/wallet/authenticate/finish',
      { challengeId: begin.body.challengeId, response: authenticator.authenticate(begin.body.challenge) },
      '',
    );
    expect(finish.status).toBe(200);
    return finish.body.token;
  }

  /**
   * The rows the sync service would have written: a fresh tip, fresh fee estimates (the bounds of the custom fee rate
   * the payments here name), the two addresses, 100,000 sats per byte in `bytes`.
   */
  async function storeSyncedWallet(account: string, bytes: string[]): Promise<void> {
    const network = bitcoinNetwork(REGTEST) as NonNullable<ReturnType<typeof bitcoinNetwork>>;
    await owner.query(
      `INSERT INTO btc_chain_tip (blockchain, height, hash, node_height, synced_at) VALUES ($1, 200, $2, 200, now())`,
      [REGTEST, '00'.repeat(32)],
    );
    await owner.query(
      `INSERT INTO btc_fee_estimate (blockchain, estimates, synced_at) VALUES ($1, '{"1": 3, "6": 2, "144": 1}', now())`,
      [REGTEST],
    );
    await owner.query(
      `INSERT INTO btc_watched_address (blockchain, address, wallet_account_id, status, synced_at, synced_tip_height)
       SELECT $1, address, $2, 'synced', now(), 200 FROM unnest($3::text[]) AS address`,
      [REGTEST, account, [RECEIVE, CHANGE]],
    );
    await owner.query(
      `INSERT INTO btc_address_request (blockchain, wallet_account_id, address, first_requested_at)
       SELECT $1, $2, address, now() - interval '1 hour' FROM unnest($3::text[]) AS address`,
      [REGTEST, account, [RECEIVE, CHANGE]],
    );
    await owner.query(
      `INSERT INTO btc_address_owner (blockchain, address, wallet_account_id)
       SELECT $1, address, $2 FROM unnest($3::text[]) AS address`,
      [REGTEST, account, [RECEIVE, CHANGE]],
    );
    for (const byte of bytes) {
      const utxo = spendableUtxo(100_000, byte);
      const raw = PREVIOUS_TRANSACTIONS.get(utxo.txid) as string;
      await owner.query(
        `INSERT INTO btc_transaction (blockchain, txid, raw_hex, block_height, vsize, status, synced_at)
         VALUES ($1, $2, $3, 100, $4, 'confirmed', now())`,
        [REGTEST, utxo.txid, raw, raw.length / 2],
      );
      await owner.query(
        `INSERT INTO btc_utxo (blockchain, txid, vout, address, value, script, block_height, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, 100, now())`,
        [
          REGTEST,
          utxo.txid,
          utxo.vout,
          RECEIVE,
          utxo.value,
          Buffer.from(decodeWalletAddress(network, RECEIVE).script).toString('hex'),
        ],
      );
    }
  }

  async function prepare(amount = '40000', session = token): Promise<any> {
    const answer = await call(
      'POST',
      `${BITCOIN}/prepare`,
      { addresses: [RECEIVE, CHANGE], changeAddress: CHANGE, destination: DESTINATION, amount, feeRateSatPerVb: 2 },
      session,
    );
    expect(answer.status).toBe(201);
    return answer.body;
  }

  /** A Spark send the sync service prepared: it waits for the device's signature. */
  async function preparedSend(account = accountId): Promise<string> {
    const [{ id }] = await owner.query(
      `INSERT INTO "spark_send_request" ("wallet_account_id", "destination", "status", "package", "amount_sat",
         "fee_sat", "prepared_at", "expires_at")
       VALUES ($1, 'sp1destination', 'prepared', '{"type":"transfer"}', 1000, 0, now(), now() + interval '5 minutes')
       RETURNING "id"`,
      [account],
    );
    return id;
  }

  /** Changes the setting with a fresh assertion of the passkey. */
  async function setSetting(value: boolean, session = token, authenticator = passkey): Promise<Answer> {
    const begin = await call('POST', `${CONFIRMATION}/setting/begin`, {}, session);
    expect(begin.status).toBe(200);
    return call(
      'PUT',
      `${CONFIRMATION}/setting`,
      {
        passkeyBeforePayment: value,
        challengeId: begin.body.challengeId,
        response: authenticator.authenticate(begin.body.challenge),
      },
      session,
    );
  }

  /** The assertion for one payment: `{ challengeId, response }`, the `confirmation` of its signature route. */
  async function confirm(kind: 'bitcoin' | 'spark', paymentId: string, session = token, authenticator = passkey) {
    const begin = await call('POST', `${CONFIRMATION}/begin`, { kind, paymentId }, session);
    expect(begin).toMatchObject({ status: 200, body: { userVerification: 'required', rpId: 'localhost' } });
    expect(begin.body.allowCredentials.map((entry: { id: string }) => entry.id)).toEqual([passkey.credentialId]);
    return { challengeId: begin.body.challengeId, response: authenticator.authenticate(begin.body.challenge) };
  }

  const outgoing = async () =>
    (await owner.query(`SELECT count(*)::int AS "count" FROM btc_outgoing_transaction`))[0].count as number;
  const sendStatus = async (id: string) =>
    (await owner.query(`SELECT "status" FROM "spark_send_request" WHERE "id" = $1`, [id]))[0].status as string;
  const required = {
    status: 403,
    body: {
      statusCode: 403,
      code: 'PaymentConfirmationRequired',
      message: 'PaymentConfirmationRequired',
      userMessage: 'Please confirm this payment with your passkey. Nothing was sent.',
      retryable: false,
    },
  };

  it('is off for a new account, and the payment routes then answer as without the feature', async () => {
    await expect(call('GET', CONFIRMATION)).resolves.toMatchObject({
      status: 200,
      body: { passkeyBeforePayment: false },
    });
    const payment = await prepare();
    await expect(
      call('POST', `${BITCOIN}/submit`, { prepareId: payment.prepareId, transactionHex: signedHex(payment) }),
    ).resolves.toMatchObject({ status: 202, body: { status: 'queued', alreadySubmitted: false } });
    const send = await preparedSend();
    await expect(
      call('POST', `/v1/wallet/spark/send/${send}/signature`, { signature: { type: 'transfer' } }),
    ).resolves.toMatchObject({ status: 201, body: { id: send, status: 'signed' } });
  });

  it('switches the setting only with a fresh assertion of a passkey of the account, in both directions', async () => {
    // Without an assertion, with a used one, and with the assertion of a login: no change.
    const begin = await call('POST', `${CONFIRMATION}/setting/begin`, {});
    expect(begin).toMatchObject({ status: 200, body: { userVerification: 'required' } });
    await expect(call('PUT', `${CONFIRMATION}/setting`, { passkeyBeforePayment: true })).resolves.toMatchObject({
      status: 400,
      body: { code: 'BadRequest' },
    });
    const loginBegin = await call('POST', '/v1/wallet/authenticate/begin', {}, '');
    await expect(
      call('PUT', `${CONFIRMATION}/setting`, {
        passkeyBeforePayment: true,
        challengeId: loginBegin.body.challengeId,
        response: passkey.authenticate(loginBegin.body.challenge),
      }),
    ).resolves.toMatchObject({ status: 400, body: { code: 'ChallengeInvalid' } });
    // The passkey of another account answers this account's challenge.
    const stranger = new TestAuthenticator('localhost', ORIGIN);
    await register(stranger);
    await expect(
      call('PUT', `${CONFIRMATION}/setting`, {
        passkeyBeforePayment: true,
        challengeId: begin.body.challengeId,
        response: stranger.authenticate(begin.body.challenge),
      }),
    ).resolves.toMatchObject({ status: 404, body: { code: 'PasskeyCredentialNotFound' } });
    // A signature that does not verify.
    const forged = passkey.authenticate(begin.body.challenge) as { response: { signature: string } };
    forged.response.signature = Buffer.alloc(70, 1).toString('base64url');
    await expect(
      call('PUT', `${CONFIRMATION}/setting`, {
        passkeyBeforePayment: true,
        challengeId: begin.body.challengeId,
        response: forged,
      }),
    ).resolves.toMatchObject({ status: 400, body: { code: 'ChallengeInvalid' } });
    await expect(call('GET', CONFIRMATION)).resolves.toMatchObject({ body: { passkeyBeforePayment: false } });

    const on = {
      passkeyBeforePayment: true,
      challengeId: begin.body.challengeId,
      response: passkey.authenticate(begin.body.challenge),
    };
    await expect(call('PUT', `${CONFIRMATION}/setting`, on)).resolves.toEqual({
      status: 200,
      retryAfter: null,
      body: { passkeyBeforePayment: true },
    });
    // Used once: the same assertion does not switch it off again.
    await expect(call('PUT', `${CONFIRMATION}/setting`, { ...on, passkeyBeforePayment: false })).resolves.toMatchObject(
      { status: 400, body: { code: 'ChallengeInvalid' } },
    );
    // The setting belongs to the account: another session of it reads it, another account does not have it.
    const second = await login(passkey);
    await expect(call('GET', CONFIRMATION, undefined, second)).resolves.toMatchObject({
      body: { passkeyBeforePayment: true },
    });
    await expect(setSetting(false, second)).resolves.toMatchObject({
      status: 200,
      body: { passkeyBeforePayment: false },
    });
    await expect(call('GET', CONFIRMATION)).resolves.toMatchObject({ body: { passkeyBeforePayment: false } });
  });

  it('queues a signed Bitcoin payment only with an assertion for exactly that payment while the setting is on', async () => {
    await setSetting(true);
    // The assertion of another payment of the account, made while that one was live: a new prepare releases the
    // account's earlier unsubmitted prepares of its addresses, so the other payment comes first.
    const other = await prepare('10000');
    const forOther = await confirm('bitcoin', other.prepareId);
    const payment = await prepare();
    const signed = { prepareId: payment.prepareId, transactionHex: signedHex(payment) };

    await expect(call('POST', `${BITCOIN}/submit`, signed)).resolves.toMatchObject(required);
    // The assertion of the other payment, of a Spark send, of a login, and a malformed one.
    await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation: forOther })).resolves.toMatchObject({
      status: 400,
      body: { code: 'ChallengeInvalid' },
    });
    const send = await preparedSend();
    const forSend = await confirm('spark', send);
    await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation: forSend })).resolves.toMatchObject({
      status: 400,
      body: { code: 'ChallengeInvalid' },
    });
    await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation: {} })).resolves.toMatchObject({
      status: 400,
      body: { code: 'ChallengeInvalid' },
    });
    await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation: 'yes' })).resolves.toMatchObject({
      status: 400,
      body: { code: 'BadRequest' },
    });
    expect(await outgoing()).toBe(0);

    const confirmation = await confirm('bitcoin', payment.prepareId);
    await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation })).resolves.toMatchObject({
      status: 202,
      body: { prepareId: payment.prepareId, status: 'queued', alreadySubmitted: false },
    });
    expect(await outgoing()).toBe(1);
    expect(await owner.query(`SELECT 1 FROM "passkey_challenge" WHERE "id" = $1`, [confirmation.challengeId])).toEqual(
      [],
    );
    // The repeated submit of the queued payment needs no assertion: nothing is stored again.
    await expect(call('POST', `${BITCOIN}/submit`, signed)).resolves.toMatchObject({
      status: 202,
      body: { status: 'queued', alreadySubmitted: true },
    });
    // A valid assertion is not used up by a request that is refused for another reason: the other payment was released
    // by the newer prepare, so its submit answers 410 under the lock, and its challenge is still stored.
    const signedOther = { prepareId: other.prepareId, transactionHex: signedHex(other), confirmation: forOther };
    await expect(call('POST', `${BITCOIN}/submit`, signedOther)).resolves.toMatchObject({
      status: 410,
      body: { code: 'PrepareExpired' },
    });
    expect(
      await owner.query(`SELECT 1 AS "stored" FROM "passkey_challenge" WHERE "id" = $1`, [forOther.challengeId]),
    ).toEqual([{ stored: 1 }]);
    expect(await outgoing()).toBe(1);
  });

  it('accepts one assertion for one signature, only from the session that began it, and none of another account', async () => {
    await setSetting(true);
    // Reading the outcome by the id alone stores no signature and needs no assertion (it ends the unsent payment).
    const unsent = await prepare('5000');
    await expect(call('POST', `${BITCOIN}/submit`, { prepareId: unsent.prepareId })).resolves.toMatchObject({
      status: 409,
      body: { code: 'PaymentNotSubmitted' },
    });
    const payment = await prepare();
    const signed = { prepareId: payment.prepareId, transactionHex: signedHex(payment) };
    // Another account cannot begin an assertion for this account's payment.
    const stranger = new TestAuthenticator('localhost', ORIGIN);
    const other = await register(stranger);
    await expect(
      call('POST', `${CONFIRMATION}/begin`, { kind: 'bitcoin', paymentId: payment.prepareId }, other.token),
    ).resolves.toMatchObject({ status: 404, body: { code: 'PrepareNotFound' } });
    await expect(
      call('POST', `${CONFIRMATION}/begin`, { kind: 'spark', paymentId: payment.prepareId }),
    ).resolves.toMatchObject({ status: 404, body: { code: 'SparkRequestNotFound' } });
    // The challenge of this payment, answered by the other account's passkey.
    const begin = await call('POST', `${CONFIRMATION}/begin`, { kind: 'bitcoin', paymentId: payment.prepareId });
    await expect(
      call('POST', `${BITCOIN}/submit`, {
        ...signed,
        confirmation: { challengeId: begin.body.challengeId, response: stranger.authenticate(begin.body.challenge) },
      }),
    ).resolves.toMatchObject({ status: 404, body: { code: 'PasskeyCredentialNotFound' } });
    expect(await outgoing()).toBe(0);
    // Begun in one session, handed in by another session of the same account: refused, and not used up.
    const second = await login(passkey);
    const confirmation = {
      challengeId: begin.body.challengeId,
      response: passkey.authenticate(begin.body.challenge),
    };
    await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation }, second)).resolves.toMatchObject({
      status: 400,
      body: { code: 'ChallengeInvalid' },
    });
    expect(await outgoing()).toBe(0);
    await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation })).resolves.toMatchObject({
      status: 202,
      body: { alreadySubmitted: false },
    });
    // The same assertion confirms no second payment.
    await owner.query(`UPDATE btc_outgoing_transaction SET status = 'broadcast'`);
    const next = await prepare('10000');
    await expect(
      call('POST', `${BITCOIN}/submit`, { prepareId: next.prepareId, transactionHex: signedHex(next), confirmation }),
    ).resolves.toMatchObject({ status: 400, body: { code: 'ChallengeInvalid' } });
    expect(await outgoing()).toBe(1);
  });

  it('stores the signature of a Spark send only with an assertion for exactly that send while the setting is on', async () => {
    await setSetting(true);
    const send = await preparedSend();
    const otherSend = await preparedSend();
    const signature = { type: 'transfer', signed: { ok: 1 } };
    const path = `/v1/wallet/spark/send/${send}/signature`;

    await expect(call('POST', path, { signature })).resolves.toMatchObject(required);
    const forOther = await confirm('spark', otherSend);
    await expect(call('POST', path, { signature, confirmation: forOther })).resolves.toMatchObject({
      status: 400,
      body: { code: 'ChallengeInvalid' },
    });
    const payment = await prepare();
    const forPayment = await confirm('bitcoin', payment.prepareId);
    await expect(call('POST', path, { signature, confirmation: forPayment })).resolves.toMatchObject({
      status: 400,
      body: { code: 'ChallengeInvalid' },
    });
    await expect(call('POST', path, { signature, confirmation: 7 })).resolves.toMatchObject({
      status: 400,
      body: { code: 'BadRequest' },
    });
    expect(await sendStatus(send)).toBe('prepared');
    // A refusal of the send stores no signature and needs no assertion.
    await expect(
      call('POST', `/v1/wallet/spark/send/${otherSend}/refusal`, { code: 'user-declined' }),
    ).resolves.toMatchObject({ status: 201, body: { status: 'refused' } });

    const confirmation = await confirm('spark', send);
    // Another session of the account than the one that began the assertion.
    const second = await login(passkey);
    await expect(call('POST', path, { signature, confirmation }, second)).resolves.toMatchObject({
      status: 400,
      body: { code: 'ChallengeInvalid' },
    });
    expect(await sendStatus(send)).toBe('prepared');
    await expect(call('POST', path, { signature, confirmation })).resolves.toMatchObject({
      status: 201,
      body: { id: send, status: 'signed' },
    });
    expect(await sendStatus(send)).toBe('signed');
    // Used once.
    const third = await preparedSend();
    await expect(
      call('POST', `/v1/wallet/spark/send/${third}/signature`, { signature, confirmation }),
    ).resolves.toMatchObject({ status: 400, body: { code: 'ChallengeInvalid' } });
    expect(await sendStatus(third)).toBe('prepared');
  });

  describe('the replacement that cancels a sent payment (feature bitcoinCancel)', () => {
    /** Sends a payment (with the assertion it needs while the setting is on) and prepares its cancellation. */
    async function cancellation(withSetting: boolean): Promise<any> {
      const payment = await prepare();
      const confirmation = withSetting ? await confirm('bitcoin', payment.prepareId) : undefined;
      const sent = await call('POST', `${BITCOIN}/submit`, {
        prepareId: payment.prepareId,
        transactionHex: signedHex(payment),
        confirmation,
      });
      expect(sent).toMatchObject({ status: 202, body: { status: 'queued' } });
      await owner.query(`UPDATE btc_outgoing_transaction SET status = 'broadcast'`);
      // The cancel route only prepares: it stores the unsigned replacement and no signature, so it asks for nothing.
      const prepared = await call('POST', `${BITCOIN}/outgoing/${sent.body.txid}/cancel`, {});
      expect(prepared.status).toBe(201);
      expect(await outgoing()).toBe(1);
      return prepared.body;
    }

    it('is queued only with an assertion for exactly that replacement while the setting is on', async () => {
      await setSetting(true);
      const replacement = await cancellation(true);
      const signed = { prepareId: replacement.prepareId, transactionHex: signedHex(replacement) };
      await expect(call('POST', `${BITCOIN}/submit`, signed)).resolves.toMatchObject(required);
      // The assertion of another payment of the account does not confirm the replacement.
      const send = await preparedSend();
      const forSend = await confirm('spark', send);
      await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation: forSend })).resolves.toMatchObject({
        status: 400,
        body: { code: 'ChallengeInvalid' },
      });
      expect(await outgoing()).toBe(1);
      // Begin accepts the id of the replacement like the id of any prepared payment.
      const confirmation = await confirm('bitcoin', replacement.prepareId);
      await expect(call('POST', `${BITCOIN}/submit`, { ...signed, confirmation })).resolves.toMatchObject({
        status: 202,
        body: { prepareId: replacement.prepareId, alreadySubmitted: false },
      });
      expect(await outgoing()).toBe(2);
      expect(
        await owner.query(`SELECT 1 FROM "passkey_challenge" WHERE "id" = $1`, [confirmation.challengeId]),
      ).toEqual([]);
    });

    it('is queued without an assertion while the setting is off', async () => {
      const replacement = await cancellation(false);
      await expect(
        call('POST', `${BITCOIN}/submit`, {
          prepareId: replacement.prepareId,
          transactionHex: signedHex(replacement),
        }),
      ).resolves.toMatchObject({ status: 202, body: { prepareId: replacement.prepareId, alreadySubmitted: false } });
      expect(await outgoing()).toBe(2);
    });
  });

  it('asks for nothing again once the setting is switched off', async () => {
    await setSetting(true);
    await setSetting(false);
    const payment = await prepare();
    await expect(
      call('POST', `${BITCOIN}/submit`, { prepareId: payment.prepareId, transactionHex: signedHex(payment) }),
    ).resolves.toMatchObject({ status: 202, body: { alreadySubmitted: false } });
    const send = await preparedSend();
    await expect(
      call('POST', `/v1/wallet/spark/send/${send}/signature`, { signature: { type: 'transfer' } }),
    ).resolves.toMatchObject({ status: 201, body: { status: 'signed' } });
  });

  it('ignores the stored setting while the feature is off, and refuses the setting routes', async () => {
    await setSetting(true);
    const payment = await prepare();
    const send = await preparedSend();
    await start(false);
    try {
      for (const [method, path, body] of [
        ['GET', CONFIRMATION, undefined],
        ['POST', `${CONFIRMATION}/setting/begin`, {}],
        ['PUT', `${CONFIRMATION}/setting`, { passkeyBeforePayment: false }],
        ['POST', `${CONFIRMATION}/begin`, { kind: 'bitcoin', paymentId: payment.prepareId }],
      ] as const) {
        await expect(call(method, path, body, '')).resolves.toMatchObject({
          status: 403,
          body: { code: 'WalletFeatureDisabled' },
        });
      }
      await expect(
        call('POST', `${BITCOIN}/submit`, { prepareId: payment.prepareId, transactionHex: signedHex(payment) }),
      ).resolves.toMatchObject({ status: 202, body: { alreadySubmitted: false } });
      await expect(
        call('POST', `/v1/wallet/spark/send/${send}/signature`, { signature: { type: 'transfer' } }),
      ).resolves.toMatchObject({ status: 201, body: { status: 'signed' } });
      await expect(call('GET', '/v1/wallet/config', undefined, '')).resolves.toMatchObject({
        body: { features: { paymentConfirmation: false } },
      });
    } finally {
      await start(true);
    }
  }, 30_000);
});
