import { MigrationInterface, QueryRunner } from 'typeorm';
import { API_ROLE, SYNC_ROLE } from '../database/database-roles';

/**
 * The own Lightning address of an account, step L1 of docs/lightning-address.md (feature `lightningAddress`): only the
 * username the account claimed and the Spark identity it is bound to. No public LNURL route and no invoice exist yet.
 *
 * - `username` is unique for ever: a released username stays reserved for the account that claimed it
 *   (`released_at`), so a payer who kept the old address never reaches another wallet. Only that account can claim it
 *   again.
 * - An account has at most one active address (`LIGHTNING_ADDRESS_ACTIVE_INDEX`, `released_at` null).
 * - `identity_public_key` is the identity of the account's stored Spark address when the username was claimed: the
 *   identity the invoices of the address are for (L3).
 *
 * The endpoints insert and release; the sync service only reads (L2, L3).
 */
export const LIGHTNING_ADDRESS_ACTIVE_INDEX = 'UQ_lightning_address_active';
export const LIGHTNING_USERNAME_CHECK = 'CHK_lightning_address_username';

export class LightningAddress1799220000000 implements MigrationInterface {
  name = 'LightningAddress1799220000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "lightning_address" (
      "username" text PRIMARY KEY CONSTRAINT "${LIGHTNING_USERNAME_CHECK}" CHECK ("username" ~ '^[a-z0-9]{3,32}$'),
      "wallet_account_id" uuid NOT NULL REFERENCES "wallet_account" ("id") ON DELETE CASCADE,
      "identity_public_key" text NOT NULL CHECK ("identity_public_key" ~ '^0[23][0-9a-f]{64}$'),
      "claimed_at" timestamptz NOT NULL DEFAULT now(),
      "released_at" timestamptz NULL
    )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "${LIGHTNING_ADDRESS_ACTIVE_INDEX}" ON "lightning_address" ("wallet_account_id")
       WHERE "released_at" IS NULL`,
    );
    await queryRunner.query(
      `GRANT SELECT, INSERT ("username", "wallet_account_id", "identity_public_key"),
         UPDATE ("identity_public_key", "claimed_at", "released_at") ON "lightning_address" TO "${API_ROLE}"`,
    );
    await queryRunner.query(`GRANT SELECT ON "lightning_address" TO "${SYNC_ROLE}"`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "lightning_address"`);
  }
}
