import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { LIGHTNING_ADDRESS_ACTIVE_INDEX } from '../migrations/1799220000000-LightningAddress';

/** Anything that runs SQL: the TypeORM DataSource in the service, a recording fake in the tests. */
export interface LightningAddressDb {
  query(sql: string, params?: unknown[]): Promise<any[]>;
}

export type LightningAddressRow = { username: string; identityPublicKey: string; claimedAt: Date };

/** True for the error of a claim while the account has an active address already (the unique index decides it). */
export function isActiveAddressConflict(error: unknown): boolean {
  const failure = error as { code?: unknown; constraint?: unknown } | null;
  return failure?.code === '23505' && failure.constraint === LIGHTNING_ADDRESS_ACTIVE_INDEX;
}

const toRow = (row: any): LightningAddressRow => ({
  username: row.username,
  identityPublicKey: row.identity_public_key,
  claimedAt: row.claimed_at,
});

/** The SQL of the Lightning-address routes; reads and writes `lightning_address` and the account's Spark address. */
@Injectable()
export class LightningAddressStore {
  constructor(@Inject(DataSource) private readonly db: LightningAddressDb) {}

  /** The account's Spark address as `PUT /v1/wallet/addresses` stored it, or undefined. */
  async storedSparkAddress(accountId: string): Promise<string | undefined> {
    const [row] = await this.db.query(
      `SELECT "address" FROM "passkey_address" WHERE "wallet_account_id" = $1 AND "chain" = 'spark'`,
      [accountId],
    );
    return row?.address;
  }

  async active(accountId: string): Promise<LightningAddressRow | undefined> {
    const [row] = await this.db.query(
      `SELECT "username", "identity_public_key", "claimed_at" FROM "lightning_address"
       WHERE "wallet_account_id" = $1 AND "released_at" IS NULL`,
      [accountId],
    );
    return row ? toRow(row) : undefined;
  }

  /** The active address of `username` with its account, for the public LNURL routes; undefined when none is active. */
  async activeByUsername(username: string): Promise<(LightningAddressRow & { accountId: string }) | undefined> {
    const [row] = await this.db.query(
      `SELECT "username", "identity_public_key", "claimed_at", "wallet_account_id" FROM "lightning_address"
       WHERE "username" = $1 AND "released_at" IS NULL`,
      [username],
    );
    return row ? { ...toRow(row), accountId: row.wallet_account_id } : undefined;
  }

  /** Whether the account's device session is live: open and seen within `liveSeconds` (the rule of `GET state`). */
  async sessionLive(accountId: string, liveSeconds: number): Promise<boolean> {
    const rows = await this.db.query(
      `SELECT 1 FROM "spark_session" WHERE "wallet_account_id" = $1 AND "ended_at" IS NULL
         AND "last_seen_at" >= now() - make_interval(secs => $2)`,
      [accountId, liveSeconds],
    );
    return rows.length > 0;
  }

  /**
   * Claims `username` for the account: a new username, or one the account itself released before. Undefined when the
   * username belongs to another account or is the account's active one; throws the unique violation of
   * `LIGHTNING_ADDRESS_ACTIVE_INDEX` when the account has another active address.
   */
  async claim(
    accountId: string,
    username: string,
    identityPublicKey: string,
  ): Promise<LightningAddressRow | undefined> {
    const [row] = await this.db.query(
      `INSERT INTO "lightning_address" ("username", "wallet_account_id", "identity_public_key") VALUES ($1, $2, $3)
       ON CONFLICT ("username") DO UPDATE
         SET "released_at" = NULL, "identity_public_key" = EXCLUDED."identity_public_key", "claimed_at" = now()
         WHERE "lightning_address"."wallet_account_id" = EXCLUDED."wallet_account_id"
           AND "lightning_address"."released_at" IS NOT NULL
       RETURNING "username", "identity_public_key", "claimed_at"`,
      [username, accountId, identityPublicKey],
    );
    return row ? toRow(row) : undefined;
  }

  /** Releases the account's active address; the username stays reserved for the account. False without one. */
  async release(accountId: string): Promise<boolean> {
    // A SELECT around the UPDATE: TypeORM answers a bare UPDATE with its rows and their count, not the rows alone.
    const [row] = await this.db.query(
      `WITH "released" AS (
         UPDATE "lightning_address" SET "released_at" = now()
         WHERE "wallet_account_id" = $1 AND "released_at" IS NULL RETURNING "username"
       )
       SELECT count(*)::int AS "released" FROM "released"`,
      [accountId],
    );
    return row.released > 0;
  }
}
