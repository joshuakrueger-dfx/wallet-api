/**
 * Every open product default of the own Lightning address in one place (docs/lightning-address.md, section 6, L-a to
 * L-h). The owner's answer to a question changes the value here, and the tests that name it; no other module decides
 * one of these.
 */
export const LIGHTNING_ADDRESS_DEFAULTS = Object.freeze({
  /**
   * L-a domain: none in code. The domain is a connection setting of the deployment (`WALLET_LIGHTNING_ADDRESS_DOMAIN`);
   * without it no address and no LNURL route is answered.
   */
  domainVariable: 'WALLET_LIGHTNING_ADDRESS_DOMAIN',
  /** L-b username rule: lower-case letters and digits, 3 to 32; stricter than any likely rule. */
  username: /^[a-z0-9]{3,32}$/,
  /** L-b reserved usernames. */
  reserved: Object.freeze([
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
  ]) as readonly string[],
  /**
   * L-c uniqueness and L-d change and release: one active address per account, no direct change, a released username
   * stays the account's for ever. Enforced by the table (migration 1799220000000-LightningAddress) and the claim; named
   * here so the answer is found in one place.
   */
  oneActivePerAccount: true,
  releasedStaysReserved: true,
  /** L-e offline behaviour: no invoice while the device's session is not live (online-only); the payer is told so. */
  offlineInvoices: false,
  offlineReason: 'receiver offline',
  /** The reason of the invoice callback while the session is live, until L3 makes the invoice. */
  notAvailableReason: 'Payments to this Lightning address are not available yet',
  /** L-f amount limits of the LNURL-pay answer, in millisatoshi: 1 sat to 1,000,000 sats. */
  minSendableMsat: 1_000,
  maxSendableMsat: 1_000_000_000,
  /** L-g payer comments (LUD-12), Nostr zaps (NIP-57) and the verify URL (LUD-21): not offered. */
  commentAllowed: 0,
  /** L-h description the payer sees: `Pay to <address>` (the SDK's default). */
  description: (address: string): string => `Pay to ${address}`,
});

/**
 * The LNURL errors of the invoice callback of an own Lightning address, by the code wallet-api's lookup answers for
 * them (src/sync/lnurl/lnurl-resolver.ts), so a payer with a DFX wallet is told what is the case instead of `refused`.
 * The lookup recognises only these exact reasons; any other LNURL error stays `refused`.
 */
export const LIGHTNING_ADDRESS_LNURL_REASONS = Object.freeze({
  receiverOffline: LIGHTNING_ADDRESS_DEFAULTS.offlineReason,
  notAvailableYet: LIGHTNING_ADDRESS_DEFAULTS.notAvailableReason,
});
