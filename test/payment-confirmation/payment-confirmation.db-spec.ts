import { DataSource } from 'typeorm';
import { API_ROLE } from '../../src/database/database-roles';
import { BitcoinPreparedPayment } from '../../src/entities/bitcoin-prepared-payment.entity';
import { PasskeyAddress } from '../../src/entities/passkey-address.entity';
import { PasskeyChallenge } from '../../src/entities/passkey-challenge.entity';
import { PasskeyCredential } from '../../src/entities/passkey-credential.entity';
import { PasskeyDiagnostic } from '../../src/entities/passkey-diagnostic.entity';
import { WalletAccount } from '../../src/entities/wallet-account.entity';
import { PaymentConfirmation1799180000000 } from '../../src/migrations/1799180000000-PaymentConfirmation';
import { MAX_LIVE_REVOKE_CHALLENGES_PER_SESSION, PasskeyService } from '../../src/passkey/passkey.service';
import { PaymentConfirmationService, paymentRef } from '../../src/payment-confirmation/payment-confirmation.service';
import { PaymentConfirmationStore } from '../../src/payment-confirmation/payment-confirmation.store';
import { freshSchema, testDatabaseUrl } from '../sync/support/database';
import { allFeaturesOn, featuresWith } from '../wallet-features.fixtures';

const ACCOUNT = '00000000-0000-4000-8000-00000000e6a1';
const OTHER = '00000000-0000-4000-8000-00000000e6a2';
const GONE = '00000000-0000-4000-8000-00000000e6ff';
const PREPARED = '00000000-0000-4000-8000-0000000b17c1';
const OTHER_PREPARED = '00000000-0000-4000-8000-0000000b17c2';
const FOREIGN_PREPARED = '00000000-0000-4000-8000-0000000b17c3';
const SEND = '00000000-0000-4000-8000-00000005a4c1';
const CLIENT = { key: 'payment-client', networkKey: 'payment-network' };
const ORIGIN = 'https://localhost';

/**
 * "Passkey before every payment" on Postgres (README, "Payment confirmation"; migration
 * `1799180000000-PaymentConfirmation`): the setting of the account, its change with a passkey assertion, and the
 * assertion for one payment, bound to the account and the payment and used once. The passkey service is the real one
 * over the database; only the signature check of the assertion is answered by the test. Needs SYNC_TEST_DATABASE_URL
 * (`npm run test:sync`), a database the test wipes.
 */
describe('payment confirmation on Postgres', () => {
  let owner: DataSource;
  let source: DataSource;
  let passkeys: PasskeyService;
  let store: PaymentConfirmationStore;
  let service: PaymentConfirmationService;
  /** What the verifier answers for the next assertion. */
  let verified = true;

  beforeAll(async () => {
    owner = await freshSchema();
    source = new DataSource({
      type: 'postgres',
      url: testDatabaseUrl(),
      entities: [
        WalletAccount,
        PasskeyCredential,
        PasskeyChallenge,
        PasskeyAddress,
        PasskeyDiagnostic,
        BitcoinPreparedPayment,
      ],
    });
    await source.initialize();
    passkeys = new PasskeyService(
      source.getRepository(PasskeyCredential),
      source.getRepository(PasskeyChallenge),
      { assertConfigured: () => ({ rpId: 'localhost', origin: ORIGIN }) } as any,
      { issue: () => 'token' } as any,
      source,
      { verifyAuthentication: async () => ({ verified, backedUp: false }) } as any,
      allFeaturesOn(),
    );
    store = new PaymentConfirmationStore(source);
    service = new PaymentConfirmationService(store, passkeys, allFeaturesOn());
  }, 60_000);

  afterAll(async () => {
    await source?.destroy();
    await owner?.destroy();
  });

  beforeEach(async () => {
    verified = true;
    await source.query(`TRUNCATE "wallet_account", "passkey_challenge", "passkey_ceremony_begin" CASCADE`);
    await source.query(`INSERT INTO "wallet_account" ("id") VALUES ($1), ($2)`, [ACCOUNT, OTHER]);
    const credential = (account: string, credentialId: string, revoked: boolean) =>
      source.query(
        `INSERT INTO "passkey_credential" ("wallet_account_id", "credential_id", "public_key", "user_handle", "revoked_at")
         VALUES ($1, $2, 'pk', 'handle', $3)`,
        [account, credentialId, revoked ? new Date() : null],
      );
    await credential(ACCOUNT, 'bWluZQ', false);
    await credential(ACCOUNT, 'cmV2b2tlZA', true);
    await credential(OTHER, 'b3RoZXI', false);
    const prepared = (id: string, account: string) =>
      source.query(
        `INSERT INTO "bitcoin_prepared_payment" ("id", "wallet_account_id", "blockchain", "txid", "psbt", "inputs",
           "outputs", "amount", "fee", "fee_rate", "expires_at")
         VALUES ($1, $2, 'BitcoinRegtest', $3, 'psbt', '[]', '[]', 1000, 100, 1, now() + interval '10 minutes')`,
        [id, account, 'ab'.repeat(32)],
      );
    await prepared(PREPARED, ACCOUNT);
    await prepared(OTHER_PREPARED, ACCOUNT);
    await prepared(FOREIGN_PREPARED, OTHER);
    await source.query(
      `INSERT INTO "spark_send_request" ("id", "wallet_account_id", "destination") VALUES ($1, $2, 'sp1destination')`,
      [SEND, ACCOUNT],
    );
  });

  const assertion = (
    challenge: string,
    credentialId = 'bWluZQ',
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    id: credentialId,
    rawId: credentialId,
    type: 'public-key',
    response: {
      clientDataJSON: Buffer.from(JSON.stringify({ challenge, origin: ORIGIN })).toString('base64url'),
    },
    clientExtensionResults: {},
    ...extra,
  });
  const answer = (started: { challengeId: string; options: { challenge: string } }, credentialId?: string) => ({
    challengeId: started.challengeId,
    response: assertion(started.options.challenge, credentialId),
  });
  const failure = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      const { status, response } = error as { status: number; response: { code: string } };
      return `${status} ${response.code}`;
    }
    throw new Error('expected a rejection');
  };
  const challenges = (purpose: string) =>
    source.query(
      `SELECT "id", "wallet_account_id", "session_key", "payment_ref" FROM "passkey_challenge" WHERE "purpose" = $1
       ORDER BY "expires_at", "id"`,
      [purpose],
    );
  const switchOn = async (account = ACCOUNT, credentialId = 'bWluZQ') => {
    const started = await service.beginChange(account, 'session-a', CLIENT, ORIGIN);
    await service.change(account, 'session-a', { passkeyBeforePayment: true, ...answer(started, credentialId) });
  };
  const beginPayment = (kind: 'bitcoin' | 'spark' = 'bitcoin', id = PREPARED, session = 'session-a') =>
    service.beginPayment(ACCOUNT, session, kind, id, CLIENT, ORIGIN);

  describe('the migration', () => {
    it('adds the setting, off for every account, and the payment of a challenge', async () => {
      const columns = await source.query(
        `SELECT "table_name", "column_name", "data_type", "is_nullable", "column_default" FROM information_schema.columns
         WHERE ("table_name" = 'wallet_account' AND "column_name" = 'passkey_before_payment')
            OR ("table_name" = 'passkey_challenge' AND "column_name" = 'payment_ref') ORDER BY "table_name"`,
      );
      expect(columns).toEqual([
        {
          table_name: 'passkey_challenge',
          column_name: 'payment_ref',
          data_type: 'text',
          is_nullable: 'YES',
          column_default: null,
        },
        {
          table_name: 'wallet_account',
          column_name: 'passkey_before_payment',
          data_type: 'boolean',
          is_nullable: 'NO',
          column_default: 'false',
        },
      ]);
      expect(await store.passkeyBeforePayment(ACCOUNT)).toBe(false);
    });

    it('lets exactly a payment challenge name a payment', async () => {
      const insert = (purpose: string, ref: string | null) =>
        source.query(
          `INSERT INTO "passkey_challenge" ("challenge", "purpose", "expires_at", "payment_ref")
           VALUES ($1, $2, now() + interval '1 minute', $3)`,
          [`${purpose}-${ref}`, purpose, ref],
        );
      await insert('payment', 'bitcoin:x');
      await insert('step-up', null);
      await expect(insert('payment', null)).rejects.toThrow('CHK_passkey_challenge_payment_ref');
      await expect(insert('step-up', 'bitcoin:x')).rejects.toThrow('CHK_passkey_challenge_payment_ref');
    });

    it('lets the role of the endpoints read and write both columns', async () => {
      const runner = source.createQueryRunner();
      await runner.startTransaction();
      try {
        await runner.query(`SET LOCAL ROLE "${API_ROLE}"`);
        await runner.query(`UPDATE "wallet_account" SET "passkey_before_payment" = true WHERE "id" = $1`, [ACCOUNT]);
        await runner.query(
          `INSERT INTO "passkey_challenge" ("challenge", "purpose", "expires_at", "payment_ref")
           VALUES ('role', 'payment', now() + interval '1 minute', 'spark:x')`,
        );
        expect(
          await runner.query(`SELECT "passkey_before_payment" FROM "wallet_account" WHERE "id" = $1`, [ACCOUNT]),
        ).toEqual([{ passkey_before_payment: true }]);
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
    });

    it('goes down without the columns and the challenges of its purposes, and up again', async () => {
      await switchOn();
      await beginPayment();
      await service.beginChange(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      await passkeys.beginStepUp(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      const migration = new PaymentConfirmation1799180000000();
      const runner = owner.createQueryRunner();
      try {
        await migration.down(runner);
        expect(
          await runner.query(
            `SELECT "column_name" FROM information_schema.columns
             WHERE "column_name" IN ('passkey_before_payment', 'payment_ref')`,
          ),
        ).toEqual([]);
        expect(await runner.query(`SELECT "purpose" FROM "passkey_challenge"`)).toEqual([{ purpose: 'step-up' }]);
        await migration.up(runner);
      } finally {
        await runner.release();
      }
      // The setting of before the rollback is gone with its column: off again.
      expect(await store.passkeyBeforePayment(ACCOUNT)).toBe(false);
    });
  });

  describe('the setting', () => {
    it('is off by default and answers 401 for an account that is gone', async () => {
      expect(await service.get(ACCOUNT)).toEqual({ passkeyBeforePayment: false });
      expect(await failure(service.get(GONE))).toBe('401 SessionInvalid');
      expect(await store.passkeyBeforePayment(GONE)).toBeUndefined();
      expect(await store.setPasskeyBeforePayment(GONE, true)).toBe(false);
    });

    it('changes in both directions only with an assertion of its own purpose, used once', async () => {
      const on = await service.beginChange(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      expect(on.options.userVerification).toBe('required');
      expect(on.options.allowCredentials?.map((entry) => entry.id)).toEqual(['bWluZQ']);
      expect(await challenges('payment-setting')).toEqual([
        { id: on.challengeId, wallet_account_id: ACCOUNT, session_key: 'session-a', payment_ref: null },
      ]);
      const body = { passkeyBeforePayment: true, ...answer(on) };
      expect(await service.change(ACCOUNT, 'session-a', body)).toEqual({ passkeyBeforePayment: true });
      expect(await service.get(ACCOUNT)).toEqual({ passkeyBeforePayment: true });
      expect(await service.get(OTHER)).toEqual({ passkeyBeforePayment: false });
      // The same assertion switches nothing a second time.
      expect(await failure(service.change(ACCOUNT, 'session-a', { ...body, passkeyBeforePayment: false }))).toBe(
        '400 ChallengeInvalid',
      );
      expect(await service.get(ACCOUNT)).toEqual({ passkeyBeforePayment: true });

      const off = await service.beginChange(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      expect(await service.change(ACCOUNT, 'session-a', { passkeyBeforePayment: false, ...answer(off) })).toEqual({
        passkeyBeforePayment: false,
      });
      expect(await service.get(ACCOUNT)).toEqual({ passkeyBeforePayment: false });
    });

    it('refuses another session, account, passkey and purpose, and a failed verification', async () => {
      const started = await service.beginChange(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      const body = { passkeyBeforePayment: true, ...answer(started) };
      expect(await failure(service.change(ACCOUNT, 'session-b', body))).toBe('400 ChallengeInvalid');
      expect(await failure(service.change(OTHER, 'session-a', body))).toBe('404 PasskeyCredentialNotFound');
      expect(await failure(service.change(ACCOUNT, 'session-a', { ...body, ...answer(started, 'cmV2b2tlZA') }))).toBe(
        '401 PasskeyCredentialRevoked',
      );
      // The assertion of a password change, of a payment, or of a revocation changes no setting.
      const stepUp = await passkeys.beginStepUp(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      const payment = await beginPayment();
      const revoke = await passkeys.beginRevocation(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      for (const other of [stepUp, payment, revoke]) {
        expect(await failure(service.change(ACCOUNT, 'session-a', { ...body, ...answer(other) }))).toBe(
          '400 ChallengeInvalid',
        );
      }
      // And the assertion of a setting change allows no password change.
      expect(await failure(passkeys.verifyStepUp(ACCOUNT, 'session-a', answer(started)))).toBe('400 ChallengeInvalid');
      verified = false;
      expect(await failure(service.change(ACCOUNT, 'session-a', body))).toBe('400 ChallengeInvalid');
      const prf = assertion(started.options.challenge, 'bWluZQ', {
        clientExtensionResults: { prf: { results: { first: 'AAAA' } } },
      });
      expect(await failure(service.change(ACCOUNT, 'session-a', { ...body, response: prf }))).toBe(
        '400 PrfResultsRefused',
      );
      expect(await service.get(ACCOUNT)).toEqual({ passkeyBeforePayment: false });
      // None of these used the challenge up.
      verified = true;
      await service.change(ACCOUNT, 'session-a', body);
      expect(await service.get(ACCOUNT)).toEqual({ passkeyBeforePayment: true });
    });

    it('answers 401 when the account goes while its assertion is checked', async () => {
      const started = await service.beginChange(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      const gone = new PaymentConfirmationService(
        Object.assign(new PaymentConfirmationStore(source), { setPasskeyBeforePayment: async () => false }),
        passkeys,
        allFeaturesOn(),
      );
      expect(await failure(gone.change(ACCOUNT, 'session-a', { passkeyBeforePayment: true, ...answer(started) }))).toBe(
        '401 SessionInvalid',
      );
    });
  });

  describe('the assertion for one payment', () => {
    it('begins only for a payment of the account and binds the challenge to it', async () => {
      const started = await beginPayment();
      expect(started.options.userVerification).toBe('required');
      expect(started.options.allowCredentials?.map((entry) => entry.id)).toEqual(['bWluZQ']);
      const send = await beginPayment('spark', SEND.toUpperCase());
      expect(await challenges('payment')).toEqual(
        expect.arrayContaining([
          {
            id: started.challengeId,
            wallet_account_id: ACCOUNT,
            session_key: 'session-a',
            payment_ref: `bitcoin:${PREPARED}`,
          },
          { id: send.challengeId, wallet_account_id: ACCOUNT, session_key: 'session-a', payment_ref: `spark:${SEND}` },
        ]),
      );
      expect(paymentRef('spark', SEND.toUpperCase())).toBe(`spark:${SEND}`);
      // Another account's payment, an unknown one, and an id of the other kind.
      expect(await failure(beginPayment('bitcoin', FOREIGN_PREPARED))).toBe('404 PrepareNotFound');
      expect(await failure(beginPayment('bitcoin', SEND))).toBe('404 PrepareNotFound');
      expect(await failure(beginPayment('spark', PREPARED))).toBe('404 SparkRequestNotFound');
      expect(await store.paymentExists(OTHER, 'bitcoin', FOREIGN_PREPARED)).toBe(true);
    });

    it('asks for nothing while the setting or the feature is off, whatever the request carries', async () => {
      const started = await beginPayment();
      for (const confirmation of [undefined, null, answer(started), 'nonsense']) {
        const confirmed = await service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, confirmation);
        await confirmed.use();
      }
      await switchOn();
      const off = new PaymentConfirmationService(store, passkeys, featuresWith({ paymentConfirmation: false }));
      const confirmed = await off.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, undefined);
      await confirmed.use();
      // Nothing was used up.
      expect((await challenges('payment')).map((row: { id: string }) => row.id)).toEqual([started.challengeId]);
      // The setting of another account does not count.
      await (await service.require(OTHER, 'session-a', 'bitcoin', FOREIGN_PREPARED, undefined)).use();
    });

    it('requires an assertion for exactly this payment while the setting is on, and uses it once', async () => {
      await switchOn();
      expect(await failure(service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, undefined))).toBe(
        '403 PaymentConfirmationRequired',
      );
      expect(await failure(service.require(ACCOUNT, 'session-a', 'spark', SEND, null))).toBe(
        '403 PaymentConfirmationRequired',
      );

      const started = await beginPayment();
      const confirmation = answer(started);
      // Checking does not use the assertion up: a request refused afterwards for another reason costs no prompt.
      const first = await service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, confirmation);
      const second = await service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, confirmation);
      await first.use();
      expect(await challenges('payment')).toEqual([]);
      // One assertion allows one signature.
      expect(await failure(second.use())).toBe('400 ChallengeInvalid');
      expect(await failure(service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, confirmation))).toBe(
        '400 ChallengeInvalid',
      );
    });

    it('refuses the assertion of another payment, kind, account, passkey or purpose', async () => {
      await switchOn();
      await switchOn(OTHER, 'b3RoZXI');
      const started = await beginPayment();
      const confirmation = answer(started);
      expect(await failure(service.require(ACCOUNT, 'session-a', 'bitcoin', OTHER_PREPARED, confirmation))).toBe(
        '400 ChallengeInvalid',
      );
      expect(await failure(service.require(ACCOUNT, 'session-a', 'spark', PREPARED, confirmation))).toBe(
        '400 ChallengeInvalid',
      );
      expect(await failure(service.require(OTHER, 'session-a', 'bitcoin', PREPARED, confirmation))).toBe(
        '404 PasskeyCredentialNotFound',
      );
      // The challenge of this account's payment, answered by the other account's passkey for the other account.
      expect(await failure(service.require(OTHER, 'session-a', 'bitcoin', PREPARED, answer(started, 'b3RoZXI')))).toBe(
        '400 ChallengeInvalid',
      );
      expect(
        await failure(service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, answer(started, 'cmV2b2tlZA'))),
      ).toBe('401 PasskeyCredentialRevoked');
      // A setting change, a password change, or a revocation confirms no payment.
      const setting = await service.beginChange(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      const stepUp = await passkeys.beginStepUp(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      const revoke = await passkeys.beginRevocation(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      for (const other of [setting, stepUp, revoke]) {
        expect(await failure(service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, answer(other)))).toBe(
          '400 ChallengeInvalid',
        );
      }
      // And the assertion of a payment revokes no passkey.
      expect(await failure(passkeys.finishRevocation(ACCOUNT, confirmation))).toBe('400 ChallengeInvalid');
      for (const malformed of [{}, { challengeId: started.challengeId, response: { id: 'bWluZQ' } }, 'text']) {
        expect(await failure(service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, malformed))).toBe(
          '400 ChallengeInvalid',
        );
      }
      verified = false;
      expect(await failure(service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, confirmation))).toBe(
        '400 ChallengeInvalid',
      );
      // Another session of the account than the one that began the challenge.
      verified = true;
      expect(await failure(service.require(ACCOUNT, 'session-b', 'bitcoin', PREPARED, confirmation))).toBe(
        '400 ChallengeInvalid',
      );
      // None of these used the challenge up.
      await (await service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, confirmation)).use();
    });

    it('refuses an expired challenge', async () => {
      await switchOn();
      const started = await beginPayment();
      await source.query(`UPDATE "passkey_challenge" SET "expires_at" = now() - interval '1 second' WHERE "id" = $1`, [
        started.challengeId,
      ]);
      expect(await failure(service.require(ACCOUNT, 'session-a', 'bitcoin', PREPARED, answer(started)))).toBe(
        '400 ChallengeInvalid',
      );
    });

    it('keeps at most five live payment challenges per session, apart from the other purposes', async () => {
      await service.beginChange(ACCOUNT, 'session-a', CLIENT, ORIGIN);
      for (let n = 0; n < MAX_LIVE_REVOKE_CHALLENGES_PER_SESSION + 2; n++) {
        await beginPayment();
      }
      const counts = await source.query(
        `SELECT "purpose", count(*)::int AS "n" FROM "passkey_challenge" WHERE "session_key" = 'session-a'
         GROUP BY "purpose" ORDER BY "purpose"`,
      );
      expect(counts).toEqual([
        { purpose: 'payment', n: MAX_LIVE_REVOKE_CHALLENGES_PER_SESSION },
        { purpose: 'payment-setting', n: 1 },
      ]);
    });
  });
});
