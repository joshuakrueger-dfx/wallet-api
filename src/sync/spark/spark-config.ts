import { WalletEnvironment } from '../../config/environment';
import { readWalletFamilies } from '../../config/wallet-families';
import { readFileSync } from 'node:fs';
import {
  SPARK_CONFIG_FILE_VARIABLE,
  SPARK_NETWORK_PARAMETERS,
  SparkNetwork,
  readSparkLocalSetting,
  readSparkNetwork,
} from '../../spark/spark-network';
import { SPARK_SESSION_LIVE_SECONDS } from '../../spark/spark-session';
import { Env, integerVariable, requireVariable } from '../config';

/**
 * Configuration of the Spark part of the sync service (docs/spark-spike.md, step S2). It runs only while the spark
 * family of the environment is on (`walletFamilies.spark` in `src/config/environments/<env>.ts`); then the SDK storage is
 * required, and on mainnet the Breez API key. Nothing has a default that points at a server. The Spark network
 * (`SPARK_NETWORK`, `src/spark/spark-network.ts`) is checked in every case.
 */
export type SparkSyncConfig =
  | { enabled: false }
  | {
      enabled: true;
      /** The network the SDK is built for; wallet-api reads the same variable for its checks. */
      network: SparkNetwork;
      /**
       * Breez API key; read only by the sync service, never by wallet-api or a client. Mainnet only: regtest takes none.
       */
      apiKey: string | undefined;
      /**
       * The operators and the SSP of a local Spark network, as the SDK's `parseSparkConfig` reads them: the content of
       * `SPARK_CONFIG_FILE`. Undefined in every deployment, where the SDK uses the network it knows by name.
       */
      localSparkConfig: string | undefined;
      /**
       * Where the SDK keeps its state: a `postgres://` URL (SDK's Postgres storage) or a directory. The SDK stores the
       * preimages of Lightning payments there, so it must be a database of its own (see `readSparkSyncConfig`).
       */
      storage: { kind: 'postgres'; url: string } | { kind: 'directory'; path: string };
      /** A device session not seen for this long is not live; its SDK instance is closed (shared with the endpoints). */
      sessionLiveSeconds: number;
      sessionIntervalMs: number;
      syncIntervalMs: number;
      requestIntervalMs: number;
      /** Wait for the device's answer to a sign request; the operator login gets its own, shorter one. */
      signTimeoutMs: number;
      loginSignTimeoutMs: number;
      /** How long a prepared send package may be signed and published. */
      packageLifetimeMs: number;
      /**
       * A receive or send request that no open wallet takes up for this long fails with `no-session`, also while its
       * session is live and its wallet waits for an instance (`maxOpenWallets`).
       */
      requestTimeoutMs: number;
      /** How many wallets may open at the same time (building the SDK instance; the device's login waits outside). */
      maxParallelOpens: number;
      /** How many SDK instances (wallets opening, open or closing) may exist at the same time. */
      maxOpenWallets: number;
    };

/** Host, port and database name of a Postgres URL: two URLs with the same key name the same database. */
export function postgresDatabaseKey(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
      return undefined;
    }
    return `${parsed.hostname.toLowerCase()}:${parsed.port || '5432'}${decodeURIComponent(parsed.pathname)}`;
  } catch {
    return undefined;
  }
}

/**
 * SPARK_STORAGE must not be the database of wallet-api or of the sync service: the SDK keeps Lightning preimages and
 * its session tokens there, which neither role may read.
 */
function assertOwnStorage(env: Env, storage: string): void {
  const key = postgresDatabaseKey(storage);
  for (const name of ['SYNC_DATABASE_URL', 'DATABASE_URL']) {
    const other = env[name];
    if (key !== undefined && other !== undefined && postgresDatabaseKey(other) === key) {
      throw new Error(`SPARK_STORAGE must be a database of its own, not the one of ${name}`);
    }
  }
}

/** The largest `SPARK_CONFIG_FILE` that is read: a config names a few operators and one SSP. */
export const SPARK_CONFIG_FILE_MAX_BYTES = 65_536;

/**
 * The content of `SPARK_CONFIG_FILE`, or undefined without the variable. The file must be a JSON object of at most
 * `SPARK_CONFIG_FILE_MAX_BYTES`; the SDK checks what it says when the first wallet opens. Errors name the variable,
 * never the path or the content.
 */
function readLocalSparkConfig(path: string | undefined, readFile: (path: string) => string): string | undefined {
  if (path === undefined) {
    return undefined;
  }
  let text: string;
  try {
    text = readFile(path);
  } catch {
    throw new Error(`${SPARK_CONFIG_FILE_VARIABLE} cannot be read`);
  }
  let parsed: unknown;
  try {
    parsed = text.length > SPARK_CONFIG_FILE_MAX_BYTES ? undefined : JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `${SPARK_CONFIG_FILE_VARIABLE} must name a JSON object of at most ${SPARK_CONFIG_FILE_MAX_BYTES} bytes`,
    );
  }
  return text;
}

export function readSparkSyncConfig(
  env: Env,
  environment: WalletEnvironment,
  sparkEnabled: (environment: WalletEnvironment) => boolean = (name) => readWalletFamilies(name).spark,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): SparkSyncConfig {
  // Read also while the family is off, so a wrong network stops boot in every deployment, as it does in wallet-api.
  const network = readSparkNetwork(env, environment);
  // Checked also while the family is off: a local Spark network anywhere but on loc with regtest stops boot.
  const configFile = readSparkLocalSetting(env, SPARK_CONFIG_FILE_VARIABLE, environment, network);
  if (!sparkEnabled(environment)) {
    return { enabled: false };
  }
  // Regtest takes no key, and the key of the mainnet account is never read for it.
  const apiKey = SPARK_NETWORK_PARAMETERS[network].apiKeyRequired
    ? requireVariable(env, 'SPARK_BREEZ_API_KEY')
    : undefined;
  const storage = requireVariable(env, 'SPARK_STORAGE');
  assertOwnStorage(env, storage);
  // Operators refuse a login answer after one minute (docs/spark-spike.md, section 4): the device gets at most 50 s.
  const loginSignTimeoutMs = integerVariable(env, 'SPARK_LOGIN_SIGN_TIMEOUT_SECONDS', 30, 5, 50) * 1000;
  return {
    enabled: true,
    network,
    apiKey,
    localSparkConfig: readLocalSparkConfig(configFile, readFile),
    storage: /^postgres(ql)?:\/\//.test(storage)
      ? { kind: 'postgres', url: storage }
      : { kind: 'directory', path: storage },
    sessionLiveSeconds: SPARK_SESSION_LIVE_SECONDS,
    sessionIntervalMs: integerVariable(env, 'SPARK_SESSION_INTERVAL_SECONDS', 5, 1, 300) * 1000,
    syncIntervalMs: integerVariable(env, 'SPARK_SYNC_INTERVAL_SECONDS', 30, 5, 3600) * 1000,
    requestIntervalMs: integerVariable(env, 'SPARK_REQUEST_INTERVAL_SECONDS', 2, 1, 60) * 1000,
    signTimeoutMs: integerVariable(env, 'SPARK_SIGN_TIMEOUT_SECONDS', 60, 5, 600) * 1000,
    loginSignTimeoutMs,
    packageLifetimeMs: integerVariable(env, 'SPARK_PACKAGE_LIFETIME_SECONDS', 300, 30, 3600) * 1000,
    requestTimeoutMs: integerVariable(env, 'SPARK_REQUEST_TIMEOUT_SECONDS', 600, 60, 86400) * 1000,
    maxParallelOpens: integerVariable(env, 'SPARK_MAX_PARALLEL_OPENS', 4, 1, 32),
    maxOpenWallets: integerVariable(env, 'SPARK_MAX_OPEN_WALLETS', 200, 1, 10000),
  };
}
