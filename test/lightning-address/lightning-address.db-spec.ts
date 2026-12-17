import { DataSource } from 'typeorm';
import { decodeSparkAddress } from '../../src/addresses/spark-address';
import { API_ROLE, SYNC_ROLE } from '../../src/database/database-roles';
import { LightningAddressStore, isActiveAddressConflict } from '../../src/lightning-address/lightning-address.store';
import {
  LIGHTNING_ADDRESS_ACTIVE_INDEX,
  LIGHTNING_USERNAME_CHECK,
  LightningAddress1799220000000,
} from '../../src/migrations/1799220000000-LightningAddress';
import { VALID_SPARK_ADDRESS } from '../spark-address.fixtures';
import { freshSchema, testDatabaseUrl } from '../sync/support/database';

// The table of the own Lightning address (migration 1799220000000-LightningAddress) and the SQL of its routes, as the
// role of the endpoints (README.md, "Lightning address").

const A = '00000000-0000-4000-8000-0000000000d1';
const B = '00000000-0000-4000-8000-0000000000d2';
const IDENTITY = (decodeSparkAddress(VALID_SPARK_ADDRESS) as { identityPublicKey: string }).identityPublicKey;
const OTHER_IDENTITY = `03${'11'.repeat(32)}`;

function roleUrl(role: string): string {
  const url = new URL(testDatabaseUrl());
  url.searchParams.set('options', `-c role=${role}`);
  return url.toString();
}

async function tryAs(source: DataSource, role: string, sql: string): Promise<string> {
  const runner = source.createQueryRunner();
  await runner.startTransaction();
  try {
    await runner.query(`SET LOCAL ROLE "${role}"`);
    await runner.query(sql);
    return 'ok';
  } catch (error) {
    const message = (error as Error).message;
    return message.includes('permission denied') ? 'denied' : message;
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
  }
}

describe('lightning_address on the database', () => {
  let owner: DataSource;
  let api: DataSource;
  let store: LightningAddressStore;

  beforeAll(async () => {
    owner = await freshSchema();
    api = new DataSource({ type: 'postgres', url: roleUrl(API_ROLE) });
    await api.initialize();
    store = new LightningAddressStore(api);
    await owner.query(`INSERT INTO "wallet_account" ("id") VALUES ($1), ($2)`, [A, B]);
    await owner.query(
      `INSERT INTO "passkey_address" ("wallet_account_id", "chain", "address") VALUES ($1, 'spark', $2)`,
      [A, VALID_SPARK_ADDRESS],
    );
  });

  afterAll(async () => {
    await api.destroy();
    await owner.destroy();
  });

  beforeEach(() => owner.query(`DELETE FROM "lightning_address"`));

  it('reads the stored Spark address of the account, and none of another', async () => {
    expect(await store.storedSparkAddress(A)).toBe(VALID_SPARK_ADDRESS);
    expect(await store.storedSparkAddress(B)).toBeUndefined();
  });

  it('claims a username, answers it as the active address, and releases it', async () => {
    expect(await store.active(A)).toBeUndefined();
    const claimed = await store.claim(A, 'alice', IDENTITY);
    expect(claimed).toMatchObject({ username: 'alice', identityPublicKey: IDENTITY });
    expect(await store.active(A)).toMatchObject({ username: 'alice' });
    expect(await store.active(B)).toBeUndefined();
    expect(await store.release(A)).toBe(true);
    expect(await store.release(A)).toBe(false);
    expect(await store.active(A)).toBeUndefined();
  });

  it('keeps a released username for its account: another account cannot take it, the account can again', async () => {
    await store.claim(A, 'alice', IDENTITY);
    expect(await store.claim(B, 'alice', OTHER_IDENTITY)).toBeUndefined();
    await store.release(A);
    expect(await store.claim(B, 'alice', OTHER_IDENTITY)).toBeUndefined();
    const again = await store.claim(A, 'alice', OTHER_IDENTITY);
    // Bound to the identity the account has now.
    expect(again).toMatchObject({ username: 'alice', identityPublicKey: OTHER_IDENTITY });
  });

  it('answers the active username claimed again as taken, and keeps one active address per account', async () => {
    await store.claim(A, 'alice', IDENTITY);
    expect(await store.claim(A, 'alice', IDENTITY)).toBeUndefined();
    const error = await store.claim(A, 'bob', IDENTITY).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(isActiveAddressConflict(error)).toBe(true);
    expect(isActiveAddressConflict(new Error('other'))).toBe(false);
    expect(isActiveAddressConflict(null)).toBe(false);
    expect((error as { constraint?: string }).constraint).toBe(LIGHTNING_ADDRESS_ACTIVE_INDEX);
    // After a release the account claims another username.
    await store.release(A);
    expect(await store.claim(A, 'bob', IDENTITY)).toMatchObject({ username: 'bob' });
  });

  it('refuses a username outside the rule and an identity that is no compressed public key', async () => {
    const insert = (username: string, identity: string) =>
      tryAs(
        owner,
        API_ROLE,
        `INSERT INTO "lightning_address" ("username", "wallet_account_id", "identity_public_key")
         VALUES ('${username}', '${A}', '${identity}')`,
      );
    expect(await insert('Alice', IDENTITY)).toContain(LIGHTNING_USERNAME_CHECK);
    expect(await insert('ab', IDENTITY)).toContain(LIGHTNING_USERNAME_CHECK);
    expect(await insert('alice', 'xyz')).toContain('violates check constraint');
    expect(await insert('alice', IDENTITY)).toBe('ok');
  });

  it('lets the endpoints insert and release, the sync service only read', async () => {
    await store.claim(A, 'alice', IDENTITY);
    expect(await tryAs(owner, API_ROLE, `UPDATE "lightning_address" SET "released_at" = now()`)).toBe('ok');
    expect(await tryAs(owner, API_ROLE, `UPDATE "lightning_address" SET "username" = 'bob'`)).toBe('denied');
    expect(await tryAs(owner, API_ROLE, `UPDATE "lightning_address" SET "wallet_account_id" = '${B}'`)).toBe('denied');
    expect(await tryAs(owner, API_ROLE, `DELETE FROM "lightning_address"`)).toBe('denied');
    expect(await tryAs(owner, SYNC_ROLE, `SELECT * FROM "lightning_address"`)).toBe('ok');
    expect(await tryAs(owner, SYNC_ROLE, `UPDATE "lightning_address" SET "released_at" = now()`)).toBe('denied');
    expect(
      await tryAs(
        owner,
        SYNC_ROLE,
        `INSERT INTO "lightning_address" ("username", "wallet_account_id", "identity_public_key")
         VALUES ('carol', '${B}', '${IDENTITY}')`,
      ),
    ).toBe('denied');
  });

  it('finds the active address of a username with its account, for the public routes', async () => {
    await store.claim(A, 'alice', IDENTITY);
    expect(await store.activeByUsername('alice')).toMatchObject({ username: 'alice', accountId: A });
    expect(await store.activeByUsername('bob')).toBeUndefined();
    await store.release(A);
    expect(await store.activeByUsername('alice')).toBeUndefined();
  });

  it("tells whether the account's device session is live", async () => {
    expect(await store.sessionLive(A, 60)).toBe(false);
    await owner.query(
      `INSERT INTO "spark_session" ("wallet_account_id", "identity_public_key", "last_seen_at") VALUES ($1, $2, now())`,
      [A, IDENTITY],
    );
    expect(await store.sessionLive(A, 60)).toBe(true);
    expect(await store.sessionLive(B, 60)).toBe(false);
    await owner.query(`UPDATE "spark_session" SET "last_seen_at" = now() - interval '61 seconds'`);
    expect(await store.sessionLive(A, 60)).toBe(false);
    await owner.query(`UPDATE "spark_session" SET "last_seen_at" = now(), "ended_at" = now()`);
    expect(await store.sessionLive(A, 60)).toBe(false);
    await owner.query(`DELETE FROM "spark_session"`);
  });

  it('migrates down and up again', async () => {
    const runner = owner.createQueryRunner();
    const exists = async () =>
      (await owner.query(`SELECT to_regclass('lightning_address') IS NOT NULL AS "exists"`))[0].exists;
    try {
      await new LightningAddress1799220000000().down(runner);
      expect(await exists()).toBe(false);
      await new LightningAddress1799220000000().up(runner);
      expect(await exists()).toBe(true);
    } finally {
      await runner.release();
    }
  });
});
