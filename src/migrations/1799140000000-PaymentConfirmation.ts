import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * "Passkey before every payment" (README, section "Payment confirmation"; feature `paymentConfirmation`):
 *
 * - `wallet_account.passkey_before_payment`: the setting of the account, off for every account before this migration
 *   and by default. While it is on, the routes that take the device's signature of a payment accept it only with a
 *   fresh passkey assertion for exactly that payment.
 * - `passkey_challenge.payment_ref`: the payment a challenge of purpose `payment` is bound to (`bitcoin:<prepareId>`
 *   or `spark:<send id>`); null for every other purpose.
 *
 * The grants of the two database roles on these tables stay as they are: both columns belong to tables the endpoints
 * already write.
 *
 * Down removes both columns and the live challenges of the two purposes this migration brings: an older service knows
 * neither purpose, and a challenge lives five minutes at most.
 */
export class PaymentConfirmation1799140000000 implements MigrationInterface {
  name = 'PaymentConfirmation1799140000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "wallet_account" ADD COLUMN "passkey_before_payment" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(`ALTER TABLE "passkey_challenge" ADD COLUMN "payment_ref" text NULL
      CONSTRAINT "CHK_passkey_challenge_payment_ref" CHECK (("purpose" = 'payment') = ("payment_ref" IS NOT NULL))`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "passkey_challenge" WHERE "purpose" IN ('payment', 'payment-setting')`);
    await queryRunner.query(`ALTER TABLE "passkey_challenge" DROP COLUMN IF EXISTS "payment_ref"`);
    await queryRunner.query(`ALTER TABLE "wallet_account" DROP COLUMN IF EXISTS "passkey_before_payment"`);
  }
}
