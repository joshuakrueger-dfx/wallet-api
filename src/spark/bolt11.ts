import { bech32Residue, bech32Words } from '../addresses/spark-address';
import { SPARK_NETWORKS } from './spark-network';

/**
 * What this service reads from a BOLT11 invoice (lightning/bolts, 11-payment-encoding.md): its network, amount,
 * timestamp and expiry. The decoder is pure and checks the form only: the bech32 checksum, the prefix, the amount, and
 * that the tagged fields fill the data exactly. It verifies no signature and asks for no field (payment hash, payment
 * secret, features); the SDK in the sync service does that when it prepares the payment.
 */
export type Bolt11Invoice = {
  /** The invoice in lower case, as it is stored and compared. */
  invoice: string;
  /** `ln` and the prefix of the Bitcoin network, for example `lnbc` (`SparkNetwork.invoicePrefix`). */
  prefix: string;
  /** The amount in millisatoshi, or null for an invoice without an amount. */
  amountMsat: bigint | null;
  /** When the invoice was made, Unix seconds. */
  timestamp: number;
  /** How long it is valid from then: its `x` field, 3600 seconds without one. */
  expirySeconds: number;
};

/** 21 million BTC in millisatoshi: no invoice can ask for more. */
const MAX_MSAT = 2_100_000_000_000_000_000n;
/** BOLT11: an invoice without an `x` field expires after one hour. */
export const BOLT11_DEFAULT_EXPIRY_SECONDS = 3600;
/** A longer expiry is held at 100 years, so the time an invoice expires is always a date. */
export const BOLT11_MAX_EXPIRY_SECONDS = 100 * 365 * 24 * 60 * 60;

const TIMESTAMP_WORDS = 7;
/** 64 bytes r || s and the recovery id: 520 bits. */
const SIGNATURE_WORDS = 104;
const CHECKSUM_WORDS = 6;
const MIN_DATA_WORDS = TIMESTAMP_WORDS + SIGNATURE_WORDS + CHECKSUM_WORDS;
const BECH32_RESIDUE = 1;
/** The tag `x` (expiry) as a five-bit word. */
const EXPIRY_TAG = 6;
/** Words of a tagged field before its data: the tag and the length in two words. */
const FIELD_HEADER_WORDS = 3;

/** Millisatoshi per unit of the amount: whole bitcoin without a multiplier, then milli, micro and nano. */
const MSAT_PER_UNIT: Readonly<Record<string, bigint>> = Object.freeze({
  '': 100_000_000_000n,
  m: 100_000_000n,
  u: 100_000n,
  n: 100n,
});

// The longest prefix first, so `lnbcrt` is not read as `lnbc` and `lntbs` not as `lntb`. The amount has no leading
// zero; the separator is the last `1`, so the prefix and the amount are everything before it.
const PREFIXES = SPARK_NETWORKS.map((network) => network.invoicePrefix).sort((a, b) => b.length - a.length);
const HRP = new RegExp(`^(${PREFIXES.join('|')})(?:([1-9][0-9]*)([munp]?))?$`);

/** The amount of the human-readable part in millisatoshi; undefined when it is no whole number of them or too large. */
function amountMsat(digits: string, multiplier: string): bigint | undefined {
  const amount = BigInt(digits);
  let msat: bigint;
  if (multiplier === 'p') {
    // A pico-bitcoin is a tenth of a millisatoshi: the last digit must be 0.
    if (amount % 10n !== 0n) {
      return undefined;
    }
    msat = amount / 10n;
  } else {
    msat = amount * MSAT_PER_UNIT[multiplier];
  }
  return msat <= MAX_MSAT ? msat : undefined;
}

/**
 * Walks the tagged fields (`words` without timestamp, signature and checksum) and answers the first expiry, or the
 * default; undefined when a field runs past the end, so the data is no list of tagged fields.
 */
function expirySeconds(fields: readonly number[]): number | undefined {
  let expiry: number | undefined;
  let index = 0;
  while (index < fields.length) {
    if (index + FIELD_HEADER_WORDS > fields.length) {
      return undefined;
    }
    const tag = fields[index];
    const length = fields[index + 1] * 32 + fields[index + 2];
    const start = index + FIELD_HEADER_WORDS;
    index = start + length;
    if (index > fields.length) {
      return undefined;
    }
    if (tag === EXPIRY_TAG && expiry === undefined) {
      expiry = 0;
      for (const word of fields.slice(start, index)) {
        expiry = Math.min(expiry * 32 + word, BOLT11_MAX_EXPIRY_SECONDS);
      }
    }
  }
  return expiry ?? BOLT11_DEFAULT_EXPIRY_SECONDS;
}

/**
 * Decodes a BOLT11 invoice of any known network, given in lower case without a `lightning:` prefix; undefined for
 * everything else. Never throws.
 */
export function decodeBolt11(lower: string): Bolt11Invoice | undefined {
  const separator = lower.lastIndexOf('1');
  const hrp = HRP.exec(lower.slice(0, Math.max(separator, 0)));
  const words = bech32Words(lower.slice(separator + 1));
  if (!hrp || !words || words.length < MIN_DATA_WORDS || bech32Residue(hrp[0], words) !== BECH32_RESIDUE) {
    return undefined;
  }
  const amount = hrp[2] === undefined ? null : amountMsat(hrp[2], hrp[3]);
  const expiry = expirySeconds(words.slice(TIMESTAMP_WORDS, words.length - SIGNATURE_WORDS - CHECKSUM_WORDS));
  if (amount === undefined || expiry === undefined) {
    return undefined;
  }
  return {
    invoice: lower,
    prefix: hrp[1],
    amountMsat: amount,
    // 35 bits: always a safe integer.
    timestamp: words.slice(0, TIMESTAMP_WORDS).reduce((time, word) => time * 32 + word, 0),
    expirySeconds: expiry,
  };
}

/**
 * The amount in whole sats, or null for an invoice without one. An amount that is no whole number of sats (BOLT11
 * counts millisatoshi) is rounded up: that many sats always cover it.
 */
export function bolt11AmountSats(invoice: Bolt11Invoice): number | null {
  return invoice.amountMsat === null ? null : Number((invoice.amountMsat + 999n) / 1000n);
}

/** When the invoice expires: from then on it can no longer be paid. */
export function bolt11ExpiresAt(invoice: Bolt11Invoice): Date {
  return new Date((invoice.timestamp + invoice.expirySeconds) * 1000);
}
