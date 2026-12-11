import { bech32Residue, bech32Words, decodeSparkAddress } from '../addresses/spark-address';
import { SPARK_NETWORK_PARAMETERS, SparkNetwork } from './spark-network';

/**
 * What a Spark send may go to: a Spark address or a BOLT11 invoice of the deployment's Spark network (`SPARK_NETWORK`,
 * `spark-network.ts`); one of the other network is refused like anything else. Both carry everything the SDK needs
 * to pay them, so preparing the send reaches only the Spark operators and the SSP. A Lightning address, an LNURL or a
 * BIP-21 URI would make the SDK fetch data from a third-party server first, which the architecture rule leaves to the
 * sync service's own lookups (docs/architecture-rule.md); they are refused before a request is stored.
 */
export type SparkDestination = { kind: 'sparkAddress' | 'bolt11'; destination: string };

// `ln` + the network (`bc` mainnet, `bcrt` regtest) + an optional amount with its multiplier, which starts with a
// digit, so `lnbcrt...` never reads as a mainnet invoice; the separator is the last `1`.
const BOLT11_AMOUNT = /^(?:[0-9]+[munp]?)?$/;
// Timestamp (7 words), signature with recovery id (104 words) and checksum (6 words) at least.
const BOLT11_MIN_DATA_WORDS = 7 + 104 + 6;
const BECH32_RESIDUE = 1;

function bolt11(lower: string, network: SparkNetwork): boolean {
  const prefix = SPARK_NETWORK_PARAMETERS[network].bolt11Hrp;
  const separator = lower.lastIndexOf('1');
  const hrp = lower.slice(0, separator);
  const words = bech32Words(lower.slice(separator + 1));
  return (
    separator > 0 &&
    hrp.startsWith(prefix) &&
    BOLT11_AMOUNT.test(hrp.slice(prefix.length)) &&
    words !== undefined &&
    words.length >= BOLT11_MIN_DATA_WORDS &&
    bech32Residue(hrp, words) === BECH32_RESIDUE
  );
}

/**
 * Classifies what the user pasted or scanned (surrounding white space and a `lightning:` prefix are dropped; an invoice
 * may be all upper case, as in QR codes). Undefined for everything else.
 */
export function classifySparkDestination(raw: string, network: SparkNetwork): SparkDestination | undefined {
  const text = raw.trim().replace(/^lightning:/i, '');
  if (decodeSparkAddress(text, network)) {
    return { kind: 'sparkAddress', destination: text };
  }
  const lower = text.toLowerCase();
  // bech32 is either all lower or all upper case; mixed case is refused.
  if ((text === lower || text === text.toUpperCase()) && bolt11(lower, network)) {
    return { kind: 'bolt11', destination: lower };
  }
  return undefined;
}
