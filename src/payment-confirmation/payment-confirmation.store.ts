import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

export type PaymentKind = 'bitcoin' | 'spark';

export const PAYMENT_KINDS: readonly PaymentKind[] = ['bitcoin', 'spark'];

/** The table of the payments of each kind; both carry `id` and `wallet_account_id`. */
const PAYMENT_TABLES: Record<PaymentKind, string> = {
  bitcoin: 'bitcoin_prepared_payment',
  spark: 'spark_send_request',
};

/**
 * The setting "passkey before every payment" of a wallet account (`wallet_account.passkey_before_payment`) and the
 * payments a confirmation can name. Reads and writes only the database of this service (docs/architecture-rule.md).
 */
@Injectable()
export class PaymentConfirmationStore {
  constructor(private readonly dataSource: DataSource) {}

  /** The setting of the account; undefined when the account does not exist. */
  async passkeyBeforePayment(walletAccountId: string): Promise<boolean | undefined> {
    const rows: { passkey_before_payment: boolean }[] = await this.dataSource.query(
      `SELECT "passkey_before_payment" FROM "wallet_account" WHERE "id" = $1`,
      [walletAccountId],
    );
    return rows[0]?.passkey_before_payment;
  }

  /** Stores the setting; false when the account does not exist. */
  async setPasskeyBeforePayment(walletAccountId: string, value: boolean): Promise<boolean> {
    const rows: unknown[] = await this.dataSource.query(
      `WITH "changed" AS (
         UPDATE "wallet_account" SET "passkey_before_payment" = $2, "updated_at" = now() WHERE "id" = $1
         RETURNING "id"
       )
       SELECT "id" FROM "changed"`,
      [walletAccountId, value],
    );
    return rows.length > 0;
  }

  /** True when the account has a payment of this kind with this id (a prepared payment, a Spark send). */
  async paymentExists(walletAccountId: string, kind: PaymentKind, id: string): Promise<boolean> {
    const rows: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM "${PAYMENT_TABLES[kind]}" WHERE "id" = $1 AND "wallet_account_id" = $2`,
      [id, walletAccountId],
    );
    return rows.length > 0;
  }
}
