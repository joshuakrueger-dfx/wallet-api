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
  constructor(
    readonly network: SparkNetwork,
    /** The SSP of a local Spark network (`SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY`); undefined in every deployment. */
    readonly localSspIdentityPublicKey?: string,
    /** The signing operators of a local Spark network (`SPARK_LOCAL_OPERATORS`); undefined in every deployment. */
    readonly localOperators?: SparkLocalOperators,
  ) {}
}

/**
 * A local Spark network: operators and a service provider (SSP) of one's own on a regtest chain, as a full-stack test
 * runs them, instead of the hosted network the SDK knows by name. Three connection settings describe it, one for the
 * sync service and two for wallet-api, and each is refused at boot unless `ENVIRONMENT` is `loc` and `SPARK_NETWORK`
 * is `regtest`:
 *
 * - `SPARK_CONFIG_FILE` (sync service): the file with the network's operators and SSP that the SDK is built with
 *   (`src/sync/spark/spark-config.ts`).
 * - `SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY` (wallet-api): the identity key of that SSP, which `GET /v1/wallet/config`
 *   hands to the device. A device pins the SSP of each network and signs Lightning transfers only to it; it takes a
 *   key named by the server only in a local build (`@dfx.swiss/wallet`), so this answer can never move the pin of a
 *   deployed environment.
 * - `SPARK_LOCAL_OPERATORS` (wallet-api): the signing operators of that network and their threshold, which
 *   `GET /v1/wallet/config` hands to the device as `sparkLocalOperators`. A device pins the operators of each network
 *   and signs a claim, a transfer or a Lightning receive only for exactly them; on a local network it takes them from
 *   this answer, and only in a local build. wallet-api does not read the sync service's file: an endpoint process
 *   reads its own settings only, so it is given the public part it answers, as it is given the SSP's key.
 *
 * None is set in `dev`, `stg` or `prd`: there the process does not start with one of them.
 */
export const SPARK_CONFIG_FILE_VARIABLE = 'SPARK_CONFIG_FILE';

export const SPARK_LOCAL_SSP_VARIABLE = 'SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY';

export const SPARK_LOCAL_OPERATORS_VARIABLE = 'SPARK_LOCAL_OPERATORS';

/** A local Spark network exists only in a local run. */
export const SPARK_LOCAL_NETWORK_ENVIRONMENTS: readonly string[] = ['loc'];

/** A compressed secp256k1 public key in lower-case hex. */
const COMPRESSED_PUBLIC_KEY = /^0[23][0-9a-f]{64}$/;

/**
 * The value of a setting of the local Spark network: undefined when it is unset or blank. Set, it stops boot unless
 * the environment is `loc` and the network `regtest`. The error names the variable, never its value.
 */
export function readSparkLocalSetting(
  env: Readonly<Record<string, unknown>>,
  variable: string,
  environment: string,
  network: SparkNetwork,
): string | undefined {
  const raw = env[variable];
  const value = typeof raw === 'string' ? raw.trim() : raw;
  if (value === undefined || value === '') {
    return undefined;
  }
  if (!SPARK_LOCAL_NETWORK_ENVIRONMENTS.includes(environment)) {
    throw new Error(`${variable} is not allowed when ENVIRONMENT is ${environment}`);
  }
  if (network !== 'regtest') {
    throw new Error(`${variable} needs ${SPARK_NETWORK_VARIABLE}=regtest`);
  }
  if (typeof value !== 'string') {
    throw new Error(`${variable} must be a string`);
  }
  return value;
}

/**
 * `SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY`: the identity key of the local network's SSP, or undefined without one (every
 * deployed environment). Anything but a compressed public key in lower-case hex stops boot.
 */
export function readSparkLocalSsp(
  env: Readonly<Record<string, unknown>>,
  environment: string,
  network: SparkNetwork,
): string | undefined {
  const value = readSparkLocalSetting(env, SPARK_LOCAL_SSP_VARIABLE, environment, network);
  if (value !== undefined && !COMPRESSED_PUBLIC_KEY.test(value)) {
    throw new Error(`${SPARK_LOCAL_SSP_VARIABLE} must be a compressed public key in lower-case hex`);
  }
  return value;
}

/** One signing operator of a local Spark network, as `GET /v1/wallet/config` answers it. */
export type SparkLocalOperator = {
  /** The index of the operator in the network's configuration: a whole number from 0. */
  id: number;
  /** The operator's FROST identifier: 32 bytes as 64 lower-case hex characters. */
  identifier: string;
  /** The operator's identity key: a compressed public key as 66 lower-case hex characters. */
  identityPublicKey: string;
};

/** The signing operators of a local Spark network and the number of them whose shares rebuild a secret. */
export type SparkLocalOperators = { threshold: number; operators: SparkLocalOperator[] };

/** The largest `SPARK_LOCAL_OPERATORS` that is read, in characters. */
export const SPARK_LOCAL_OPERATORS_MAX_LENGTH = 16_384;

/** The most operators `SPARK_LOCAL_OPERATORS` may name. */
export const SPARK_LOCAL_OPERATORS_MAX_COUNT = 32;

/** 32 bytes in lower-case hex. */
const IDENTIFIER = /^[0-9a-f]{64}$/;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));

const isIndex = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** The operators of `value` when it is exactly the documented form, else undefined. */
function parseSparkLocalOperators(value: unknown): SparkLocalOperators | undefined {
  if (!isPlainObject(value) || !hasExactly(value, ['threshold', 'operators'])) {
    return undefined;
  }
  const { threshold, operators } = value;
  if (!Array.isArray(operators) || operators.length === 0 || operators.length > SPARK_LOCAL_OPERATORS_MAX_COUNT) {
    return undefined;
  }
  if (!isIndex(threshold) || threshold < 1 || threshold > operators.length) {
    return undefined;
  }
  const seen = new Set<string>();
  const parsed: SparkLocalOperator[] = [];
  for (const operator of operators as unknown[]) {
    if (!isPlainObject(operator) || !hasExactly(operator, ['id', 'identifier', 'identityPublicKey'])) {
      return undefined;
    }
    const { id, identifier, identityPublicKey } = operator;
    if (
      !isIndex(id) ||
      typeof identifier !== 'string' ||
      !IDENTIFIER.test(identifier) ||
      typeof identityPublicKey !== 'string' ||
      !COMPRESSED_PUBLIC_KEY.test(identityPublicKey)
    ) {
      return undefined;
    }
    // No operator twice: neither an id, nor an identifier, nor a key.
    const marks = [`id:${id}`, `identifier:${identifier}`, `key:${identityPublicKey}`];
    if (marks.some((mark) => seen.has(mark))) {
      return undefined;
    }
    marks.forEach((mark) => seen.add(mark));
    parsed.push({ id, identifier, identityPublicKey });
  }
  return { threshold, operators: parsed };
}

/**
 * `SPARK_LOCAL_OPERATORS`: the signing operators of the local network, or undefined without the setting (every
 * deployed environment). The value is JSON of exactly this form, in at most `SPARK_LOCAL_OPERATORS_MAX_LENGTH`
 * characters: `{ "threshold": n, "operators": [{ "id": n, "identifier": "<64 hex>", "identityPublicKey": "<66 hex>" }] }`
 * with 1 to `SPARK_LOCAL_OPERATORS_MAX_COUNT` operators, a whole `threshold` from 1 to their number, whole ids from 0,
 * identifiers of 32 bytes and compressed public keys in lower-case hex, no id, identifier or key twice, and no other
 * field. Anything else stops boot; the error names the variable, never its value.
 */
export function readSparkLocalOperators(
  env: Readonly<Record<string, unknown>>,
  environment: string,
  network: SparkNetwork,
): SparkLocalOperators | undefined {
  const value = readSparkLocalSetting(env, SPARK_LOCAL_OPERATORS_VARIABLE, environment, network);
  if (value === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = value.length > SPARK_LOCAL_OPERATORS_MAX_LENGTH ? undefined : JSON.parse(value);
  } catch {
    parsed = undefined;
  }
  const operators = parseSparkLocalOperators(parsed);
  if (operators === undefined) {
    throw new Error(
      `${SPARK_LOCAL_OPERATORS_VARIABLE} must be JSON of the form {"threshold":n,"operators":[{"id":n,"identifier":"<64 hex>","identityPublicKey":"<66 hex>"}]}: a threshold from 1 to the number of operators, lower-case hex, no operator twice, no other field`,
    );
  }
  return operators;
}
