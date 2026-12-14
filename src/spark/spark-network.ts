/**
 * The Spark network of a deployment. It is a connection setting, not a feature switch: the environment variable
 * `SPARK_NETWORK` names it, and wallet-api and the sync service each read it at boot through their own configuration
 * (`src/config/environment.ts`, `src/sync/spark/spark-config.ts`), so both must be given the same value. The model is
 * the Bitcoin test networks (`SYNC_BITCOIN_BLOCKCHAINS`, `ALLOWED` in `src/sync/bitcoin/bitcoin-config.ts`,
 * `REGTEST_ENVIRONMENTS` in `src/bitcoin/chain/chain-networks.ts`).
 *
 * Shared with the sync service, as `spark-session.ts` is: nothing here reads the environment by itself or reaches
 * anything.
 */
export const SPARK_NETWORKS = ['mainnet', 'regtest'] as const;

export type SparkNetwork = (typeof SPARK_NETWORKS)[number];

export const SPARK_NETWORK_VARIABLE = 'SPARK_NETWORK';

/** Without the variable a deployment is on mainnet, as every deployment was before the variable existed. */
export const DEFAULT_SPARK_NETWORK: SparkNetwork = 'mainnet';

/** Regtest is play money: never on `prd`. */
export const SPARK_REGTEST_ENVIRONMENTS: readonly string[] = ['stg', 'dev', 'loc'];

export type SparkNetworkParameters = {
  /** The bech32m prefix of a Spark address (`spark1...`, `sparkrt1...`). */
  addressHrp: string;
  /** The BOLT11 prefix of the network's invoices, without amount (`lnbc...`, `lnbcrt...`). */
  bolt11Hrp: string;
  /** The blockchain id of the Bitcoin rows (`btc_chain_tip`, `btc_fee_estimate`) the SDK's chain service reads. */
  bitcoinBlockchain: string;
  /** Mainnet needs the Breez API key; the hosted regtest takes none. */
  apiKeyRequired: boolean;
};

export const SPARK_NETWORK_PARAMETERS: Readonly<Record<SparkNetwork, SparkNetworkParameters>> = {
  mainnet: { addressHrp: 'spark', bolt11Hrp: 'lnbc', bitcoinBlockchain: 'Bitcoin', apiKeyRequired: true },
  regtest: { addressHrp: 'sparkrt', bolt11Hrp: 'lnbcrt', bitcoinBlockchain: 'BitcoinRegtest', apiKeyRequired: false },
};

/**
 * The Spark network of the process: `SPARK_NETWORK`, `mainnet` when it is unset or blank. An unknown value and
 * `regtest` outside stg, dev and loc stop boot; nothing falls back to a default. The error names the variable, never
 * its value.
 */
export function readSparkNetwork(env: Readonly<Record<string, unknown>>, environment: string): SparkNetwork {
  const raw = env[SPARK_NETWORK_VARIABLE];
  const value = typeof raw === 'string' ? raw.trim() : raw;
  if (value === undefined || value === '') {
    return DEFAULT_SPARK_NETWORK;
  }
  if (!(SPARK_NETWORKS as readonly unknown[]).includes(value)) {
    throw new Error(`${SPARK_NETWORK_VARIABLE} must be one of ${SPARK_NETWORKS.join(', ')}`);
  }
  if (value === 'regtest' && !SPARK_REGTEST_ENVIRONMENTS.includes(environment)) {
    throw new Error(`${SPARK_NETWORK_VARIABLE}: regtest is not allowed when ENVIRONMENT is ${environment}`);
  }
  return value as SparkNetwork;
}

/** The Spark network of the running wallet-api process, read once when the application starts (WalletConfigModule). */
export class SparkNetworkSetting {
  constructor(readonly network: SparkNetwork) {}
}
