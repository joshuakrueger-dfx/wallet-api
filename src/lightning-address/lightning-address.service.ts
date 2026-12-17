import { Injectable } from '@nestjs/common';
import { decodeSparkAddress } from '../addresses/spark-address';
import { WalletErrors, walletError } from '../common/wallet-error';
import { LightningAddressRow, LightningAddressStore, isActiveAddressConflict } from './lightning-address.store';

/**
 * The username rule of docs/lightning-address.md, section 6, in force until the owner decides: lower-case letters and
 * digits, 3 to 32 of them. Stricter than any likely rule, so a decision can only loosen it.
 */
export const LIGHTNING_USERNAME = /^[a-z0-9]{3,32}$/;

/** Usernames no account may claim (provisional, docs/lightning-address.md, section 6). */
export const RESERVED_USERNAMES: readonly string[] = Object.freeze([
  'admin',
  'api',
  'dfx',
  'help',
  'info',
  'pay',
  'root',
  'security',
  'support',
  'wallet',
]);

export type LightningAddressView = { username: string; claimedAt: string };

const view = (row: LightningAddressRow): LightningAddressView => ({
  username: row.username,
  claimedAt: new Date(row.claimedAt).toISOString(),
});

/**
 * The account's own Lightning address, step L1 of docs/lightning-address.md: claim, read and release the username, bound
 * to the identity of the account's stored Spark address. Answers from the database only; no LNURL route, no invoice.
 * The address itself (`username@domain`) is not answered: its domain is an open product question.
 */
@Injectable()
export class LightningAddressService {
  constructor(private readonly store: LightningAddressStore) {}

  async get(accountId: string): Promise<{ lightningAddress: LightningAddressView | null }> {
    const row = await this.store.active(accountId);
    return { lightningAddress: row ? view(row) : null };
  }

  /**
   * 400 `LightningAddressInvalid` for a username outside the rule or reserved; 409 `SparkAddressMissing` without a
   * stored Spark address; 409 `LightningAddressExists` while the account has an active address (release it first: no
   * direct change); 409 `LightningAddressTaken` for a username of another account.
   */
  async claim(accountId: string, username: unknown): Promise<LightningAddressView> {
    if (typeof username !== 'string' || !LIGHTNING_USERNAME.test(username) || RESERVED_USERNAMES.includes(username)) {
      throw walletError(400, 'LightningAddressInvalid');
    }
    const spark = decodeSparkAddress(await this.store.storedSparkAddress(accountId));
    if (!spark) {
      throw WalletErrors.sparkAddressMissing();
    }
    if (await this.store.active(accountId)) {
      throw walletError(409, 'LightningAddressExists');
    }
    let row: LightningAddressRow | undefined;
    try {
      row = await this.store.claim(accountId, username, spark.identityPublicKey);
    } catch (error) {
      // An active address claimed at the same time by another request of the account.
      if (isActiveAddressConflict(error)) {
        throw walletError(409, 'LightningAddressExists');
      }
      throw error;
    }
    if (!row) {
      throw walletError(409, 'LightningAddressTaken');
    }
    return view(row);
  }

  /** Releases the active address; the username stays reserved for the account. Nothing to release changes nothing. */
  async release(accountId: string): Promise<void> {
    await this.store.release(accountId);
  }
}
