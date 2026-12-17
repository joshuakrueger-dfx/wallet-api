import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decodeSparkAddress } from '../addresses/spark-address';
import { WalletErrors, walletError } from '../common/wallet-error';
import { SPARK_SESSION_LIVE_SECONDS } from '../spark/spark-session';
import { LIGHTNING_ADDRESS_DEFAULTS as DEFAULTS } from './lightning-address-defaults';
import { LightningAddressRow, LightningAddressStore, isActiveAddressConflict } from './lightning-address.store';

/** The username rule in force (L-b of `LIGHTNING_ADDRESS_DEFAULTS`). */
export const LIGHTNING_USERNAME = DEFAULTS.username;

/** Usernames no account may claim (L-b of `LIGHTNING_ADDRESS_DEFAULTS`). */
export const RESERVED_USERNAMES: readonly string[] = DEFAULTS.reserved;

/**
 * Why the invoice callback answers no invoice while the device's session is live: the invoice an address must give is
 * one whose description hash is the SHA-256 of the metadata (LUD-06), and the Breez SDK's receive (`receivePayment`,
 * up to 0.32.0) sets only a memo. Step L3 of docs/lightning-address.md needs a decision first.
 */
export const LNURL_INVOICE_UNAVAILABLE = 'Payments to this Lightning address are not available yet';

/** The answer for a username without an active address on the domain, or without a domain. */
export const UNKNOWN_ADDRESS = 'Unknown Lightning address';

export type LightningAddressView = { username: string; address: string | null; claimedAt: string };

/** An answer of the public LNURL routes: its HTTP status and its body, as payers read it (LUD-06). */
export type LnurlAnswer = { status: number; body: Record<string, unknown> };

/** An LNURL error: `{ status: 'ERROR', reason }` with an HTTP status. */
export function lnurlError(status: number, reason: string): LnurlAnswer {
  return { status, body: { status: 'ERROR', reason } };
}

/** A username as a path segment carries: the rule in force, else undefined. */
function knownUsername(username: unknown): string | undefined {
  return typeof username === 'string' && DEFAULTS.username.test(username) ? username : undefined;
}

/**
 * The account's own Lightning address, steps L1 and L2 of docs/lightning-address.md: claim, read and release the
 * username, bound to the identity of the account's stored Spark address, and the public LNURL-pay answers of an address
 * on the domain of the deployment (L-a: `WALLET_LIGHTNING_ADDRESS_DOMAIN`, none in code). Answers from the database
 * only. No invoice yet: the callback answers `receiver offline` while the device's session is not live (L-e), and
 * {@link LNURL_INVOICE_UNAVAILABLE} while it is, until L3.
 */
@Injectable()
export class LightningAddressService {
  constructor(
    private readonly store: LightningAddressStore,
    private readonly config: ConfigService,
  ) {}

  /** The domain of the deployment, lower case, or undefined without one. */
  private domain(): string | undefined {
    const domain = this.config.get<string>(DEFAULTS.domainVariable)?.trim().toLowerCase();
    return domain ? domain : undefined;
  }

  private view(row: LightningAddressRow): LightningAddressView {
    const domain = this.domain();
    return {
      username: row.username,
      address: domain ? `${row.username}@${domain}` : null,
      claimedAt: new Date(row.claimedAt).toISOString(),
    };
  }

  async get(accountId: string): Promise<{ lightningAddress: LightningAddressView | null }> {
    const row = await this.store.active(accountId);
    return { lightningAddress: row ? this.view(row) : null };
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
    return this.view(row);
  }

  /** Releases the active address; the username stays reserved for the account. Nothing to release changes nothing. */
  async release(accountId: string): Promise<void> {
    await this.store.release(accountId);
  }

  /** The active address of `username` with the domain, or an LNURL error 404 (no domain, unknown or released). */
  private async address(
    username: unknown,
  ): Promise<{ row: LightningAddressRow & { accountId: string }; address: string } | undefined> {
    const domain = this.domain();
    const name = knownUsername(username);
    const row = domain && name ? await this.store.activeByUsername(name) : undefined;
    return row ? { row, address: `${row.username}@${domain}` } : undefined;
  }

  /** The metadata of the address (LUD-06, LUD-16): its description and its identifier. */
  private static metadata(address: string): string {
    return JSON.stringify([
      ['text/plain', DEFAULTS.description(address)],
      ['text/identifier', address],
    ]);
  }

  /** `GET /.well-known/lnurlp/:username` as the deployment maps it: the pay request of the address (LUD-06). */
  async payRequest(username: unknown): Promise<LnurlAnswer> {
    const known = await this.address(username);
    if (!known) {
      return lnurlError(404, UNKNOWN_ADDRESS);
    }
    const { row, address } = known;
    const domain = address.slice(address.indexOf('@') + 1);
    const body = {
      tag: 'payRequest',
      callback: `https://${domain}/v1/wallet/lnurlp/${row.username}/invoice`,
      minSendable: DEFAULTS.minSendableMsat,
      maxSendable: DEFAULTS.maxSendableMsat,
      metadata: LightningAddressService.metadata(address),
      commentAllowed: DEFAULTS.commentAllowed,
    };
    return { status: 200, body };
  }

  /**
   * The invoice callback of the address (LUD-06): an amount in whole sats within the limits (else an LNURL error 400),
   * then `receiver offline` while the device's session is not live (L-e), else {@link LNURL_INVOICE_UNAVAILABLE} until
   * L3 makes the invoice. Never an invoice of anyone else: none is made here.
   */
  async invoice(username: unknown, amount: unknown): Promise<LnurlAnswer> {
    const known = await this.address(username);
    if (!known) {
      return lnurlError(404, UNKNOWN_ADDRESS);
    }
    const { row } = known;
    const msat = typeof amount === 'string' && /^[1-9][0-9]{0,15}$/.test(amount) ? Number(amount) : undefined;
    if (msat === undefined || msat % 1000 !== 0 || msat < DEFAULTS.minSendableMsat || msat > DEFAULTS.maxSendableMsat) {
      return lnurlError(400, 'Invalid amount');
    }
    // L-e: online-only (`offlineInvoices` false); an offline mode needs L3 with an invoice wallet first.
    if (!(await this.store.sessionLive(row.accountId, SPARK_SESSION_LIVE_SECONDS))) {
      return lnurlError(200, DEFAULTS.offlineReason);
    }
    return lnurlError(200, LNURL_INVOICE_UNAVAILABLE);
  }
}
