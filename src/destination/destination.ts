import { BitcoinNetwork, readDestination } from '../bitcoin/bitcoin-network';
import { WalletErrors } from '../common/wallet-error';
import { bolt11AmountSats, bolt11ExpiresAt } from '../spark/bolt11';
import { SparkInput, readSparkInput } from '../spark/spark-destination';
import { sparkNetwork } from '../spark/spark-network';
import { isBip21, parseBip21 } from './bip21';

/**
 * What the text of a QR code, a paste or a manual entry is, for the wallet's one send field. The classifiers are those
 * of the routes that later carry the payment out, so this answer and theirs never differ: `readSparkInput` of
 * `POST /v1/wallet/spark/send`, `readDestination` of `POST /v1/wallet/bitcoin/:blockchain/prepare`.
 */
export type DestinationAnswer = {
  kind: 'bolt11' | 'sparkAddress' | 'bitcoinAddress';
  /** The wallet family that pays it. */
  family: 'spark' | 'bitcoin';
  /** The destination as the send routes take it: the invoice in lower case, the address in its canonical form. */
  normalized: string;
  /** For a Bitcoin address: the blockchain id of the Bitcoin routes it is valid on. */
  blockchain?: string;
  /** The amount the destination asks for, in sats; absent when it names none. */
  amountSats?: number;
  /** For an invoice: when it expires, ISO 8601. */
  expiresAt?: string;
};

export type DestinationContext = {
  /** The switches of the two families a destination can belong to. */
  families: { bitcoin: boolean; spark: boolean };
  /** The Bitcoin network the wallet pays on. */
  network: BitcoinNetwork;
  /** The time an invoice's expiry is compared with, Unix milliseconds. */
  now: number;
};

// What the wallet recognises but does not pay (stage 1): an LNURL in bech32 or as a URI of its own scheme (pay,
// withdraw, channel, login), and a Lightning address. Paying one needs a lookup at a third-party server first.
const LNURL = /^lnurl1[02-9ac-hj-np-z]+$/i;
const LNURL_SCHEME = /^(?:lnurlp|lnurlw|lnurlc|keyauth):/i;
const LIGHTNING_ADDRESS = /^[a-z0-9._+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function isLookup(text: string): boolean {
  const target = text.replace(/^lightning:/i, '');
  return LNURL.test(target) || LNURL_SCHEME.test(target) || LIGHTNING_ADDRESS.test(target);
}

/** True for a BOLT11 invoice of this service's Spark network that has not expired: one a send can still pay. */
function isPayableInvoice(input: SparkInput, now: number): boolean {
  return input.kind === 'bolt11' && input.network === sparkNetwork() && bolt11ExpiresAt(input.invoice).getTime() > now;
}

function sparkAnswer(input: SparkInput, context: DestinationContext): DestinationAnswer {
  if (!context.families.spark) {
    throw WalletErrors.destinationUnsupported();
  }
  if (input.network !== sparkNetwork()) {
    throw WalletErrors.destinationOtherNetwork();
  }
  if (input.kind === 'sparkAddress') {
    return { kind: 'sparkAddress', family: 'spark', normalized: input.destination };
  }
  const expiresAt = bolt11ExpiresAt(input.invoice);
  if (expiresAt.getTime() <= context.now) {
    throw WalletErrors.destinationExpired();
  }
  const amountSats = bolt11AmountSats(input.invoice);
  return {
    kind: 'bolt11',
    family: 'spark',
    normalized: input.destination,
    ...(amountSats !== null ? { amountSats } : {}),
    expiresAt: expiresAt.toISOString(),
  };
}

function bitcoinAnswer(text: string, amountSats: number | null, context: DestinationContext): DestinationAnswer {
  const decoded = readDestination(context.network, text);
  if (!decoded) {
    throw WalletErrors.destinationUnrecognized();
  }
  if (!context.families.bitcoin) {
    throw WalletErrors.destinationUnsupported();
  }
  if (decoded === 'wrongNetwork') {
    throw WalletErrors.destinationOtherNetwork();
  }
  return {
    kind: 'bitcoinAddress',
    family: 'bitcoin',
    normalized: decoded.address,
    blockchain: context.network.blockchain,
    ...(amountSats !== null ? { amountSats } : {}),
  };
}

/** Everything but a BIP-21 URI: a Spark address or invoice, something the wallet only recognises, a Bitcoin address. */
function plainAnswer(text: string, amountSats: number | null, context: DestinationContext): DestinationAnswer {
  const spark = readSparkInput(text);
  if (spark) {
    return sparkAnswer(spark, context);
  }
  if (isLookup(text)) {
    throw WalletErrors.destinationUnsupported();
  }
  return bitcoinAnswer(text, amountSats, context);
}

/**
 * Classifies `input` (surrounding white space is dropped). Throws 400 `DestinationUnrecognized` for text that is none
 * of the known destinations, 400 `DestinationUnsupported` for one the wallet knows but does not offer (an LNURL, a
 * Lightning address, a destination of a family that is off, a BIP-21 URI with a `req-` parameter), 400
 * `DestinationOtherNetwork` for an invoice or address of another network, and 400 `DestinationExpired` for an invoice
 * that has expired.
 *
 * A BIP-21 URI answers its `lightning` invoice when the spark family is on and a send can still pay that invoice
 * (Lightning first), otherwise its address with the URI's amount; without an address, what its `lightning` value is.
 */
export function classifyDestination(input: string, context: DestinationContext): DestinationAnswer {
  const text = input.trim();
  if (!isBip21(text)) {
    return plainAnswer(text, null, context);
  }
  const uri = parseBip21(text);
  if (!uri) {
    throw WalletErrors.destinationUnrecognized();
  }
  if (uri.unknownRequired) {
    throw WalletErrors.destinationUnsupported();
  }
  const lightning = uri.lightning === null ? undefined : readSparkInput(uri.lightning);
  if (lightning && context.families.spark && isPayableInvoice(lightning, context.now)) {
    return sparkAnswer(lightning, context);
  }
  if (uri.address === '' && uri.lightning !== null) {
    return plainAnswer(uri.lightning, null, context);
  }
  return bitcoinAnswer(uri.address, uri.amountSats, context);
}
