import { ConfigService } from '@nestjs/config';
import { createSparkNetworkSetting } from '../../src/config/config.module';
import { readWalletRuntimeConfig, validateEnvironment } from '../../src/config/environment';
import { WalletConfigController } from '../../src/config/wallet-config.controller';
import {
  DEFAULT_SPARK_NETWORK,
  SPARK_CONFIG_FILE_VARIABLE,
  SPARK_LOCAL_NETWORK_ENVIRONMENTS,
  SPARK_LOCAL_OPERATORS_MAX_COUNT,
  SPARK_LOCAL_OPERATORS_MAX_LENGTH,
  SPARK_LOCAL_OPERATORS_VARIABLE,
  SPARK_LOCAL_SSP_VARIABLE,
  SPARK_NETWORKS,
  SPARK_NETWORK_PARAMETERS,
  SPARK_NETWORK_VARIABLE,
  SPARK_REGTEST_ENVIRONMENTS,
  SparkNetworkSetting,
  readSparkLocalOperators,
  readSparkLocalSetting,
  readSparkLocalSsp,
  readSparkNetwork,
} from '../../src/spark/spark-network';
import { allFeaturesOn } from '../wallet-features.fixtures';
import { launchFamilies } from '../wallet-families.fixtures';

const ENVIRONMENTS = ['loc', 'dev', 'stg', 'prd'] as const;
const BASE_ENV = {
  DATABASE_URL: 'postgres://wallet:wallet@127.0.0.1:5432/wallet',
  WALLET_SESSION_SECRET: 'a-session-secret-with-at-least-32-characters',
};

describe('the Spark network of a deployment', () => {
  it('fixes the variable, the networks and their parameters', () => {
    expect(SPARK_NETWORK_VARIABLE).toBe('SPARK_NETWORK');
    expect(SPARK_NETWORKS).toEqual(['mainnet', 'regtest']);
    expect(DEFAULT_SPARK_NETWORK).toBe('mainnet');
    expect(SPARK_REGTEST_ENVIRONMENTS).toEqual(['stg', 'dev', 'loc']);
    expect(SPARK_NETWORK_PARAMETERS).toEqual({
      mainnet: { addressHrp: 'spark', bolt11Hrp: 'lnbc', bitcoinBlockchain: 'Bitcoin', apiKeyRequired: true },
      regtest: {
        addressHrp: 'sparkrt',
        bolt11Hrp: 'lnbcrt',
        bitcoinBlockchain: 'BitcoinRegtest',
        apiKeyRequired: false,
      },
    });
  });

  it.each(ENVIRONMENTS)(
    'is mainnet on %s without the variable, with a blank one, and when it says so',
    (environment) => {
      expect(readSparkNetwork({}, environment)).toBe('mainnet');
      expect(readSparkNetwork({ SPARK_NETWORK: undefined }, environment)).toBe('mainnet');
      expect(readSparkNetwork({ SPARK_NETWORK: '' }, environment)).toBe('mainnet');
      expect(readSparkNetwork({ SPARK_NETWORK: '  ' }, environment)).toBe('mainnet');
      expect(readSparkNetwork({ SPARK_NETWORK: ' mainnet ' }, environment)).toBe('mainnet');
    },
  );

  it.each(['loc', 'dev', 'stg'] as const)('allows regtest on %s', (environment) => {
    expect(readSparkNetwork({ SPARK_NETWORK: 'regtest' }, environment)).toBe('regtest');
    expect(readSparkNetwork({ SPARK_NETWORK: ' regtest\n' }, environment)).toBe('regtest');
  });

  it('refuses regtest on prd and on anything that is no test environment', () => {
    expect(() => readSparkNetwork({ SPARK_NETWORK: 'regtest' }, 'prd')).toThrow(
      'SPARK_NETWORK: regtest is not allowed when ENVIRONMENT is prd',
    );
    expect(() => readSparkNetwork({ SPARK_NETWORK: 'regtest' }, 'PRD')).toThrow('regtest is not allowed');
    expect(() => readSparkNetwork({ SPARK_NETWORK: 'regtest' }, '')).toThrow('regtest is not allowed');
  });

  it.each([
    ['another network', 'testnet'],
    ['signet', 'signet'],
    ['upper case', 'Mainnet'],
    ['upper-case regtest', 'REGTEST'],
    ['two values', 'mainnet,regtest'],
    ['an inherited key', 'toString'],
    ['a number', 1],
    ['a boolean', true],
    ['null', null],
    ['an array', ['regtest']],
  ])('refuses %s in every environment, without naming the value', (_label, value) => {
    for (const environment of ENVIRONMENTS) {
      let message = '';
      try {
        readSparkNetwork({ SPARK_NETWORK: value }, environment);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe('SPARK_NETWORK must be one of mainnet, regtest');
    }
  });
});

describe('the Spark network in wallet-api', () => {
  it('is part of the runtime configuration: mainnet by default, regtest where it is allowed', () => {
    for (const environment of ENVIRONMENTS) {
      expect(readWalletRuntimeConfig({ ...BASE_ENV, ENVIRONMENT: environment }).sparkNetwork).toBe('mainnet');
    }
    for (const environment of ['loc', 'dev', 'stg']) {
      expect(
        readWalletRuntimeConfig({ ...BASE_ENV, ENVIRONMENT: environment, SPARK_NETWORK: 'regtest' }).sparkNetwork,
      ).toBe('regtest');
      expect(() =>
        validateEnvironment({ ...BASE_ENV, ENVIRONMENT: environment, SPARK_NETWORK: 'regtest' }),
      ).not.toThrow();
    }
  });

  it('stops boot for regtest on prd and for an unknown network', () => {
    const regtestOnPrd = { ...BASE_ENV, ENVIRONMENT: 'prd', SPARK_NETWORK: 'regtest' };
    expect(() => readWalletRuntimeConfig(regtestOnPrd)).toThrow('regtest is not allowed when ENVIRONMENT is prd');
    expect(() => validateEnvironment(regtestOnPrd)).toThrow('regtest is not allowed when ENVIRONMENT is prd');
    for (const environment of ENVIRONMENTS) {
      const unknown = { ...BASE_ENV, ENVIRONMENT: environment, SPARK_NETWORK: 'testnet' };
      expect(() => readWalletRuntimeConfig(unknown)).toThrow('SPARK_NETWORK must be one of mainnet, regtest');
      expect(() => validateEnvironment(unknown)).toThrow('SPARK_NETWORK must be one of mainnet, regtest');
    }
  });

  function configService(values: Record<string, unknown>): ConfigService {
    return { get: (name: string) => values[name] } as unknown as ConfigService;
  }

  it('gives the endpoints the network of the process', () => {
    expect(createSparkNetworkSetting(configService({ ENVIRONMENT: 'prd' })).network).toBe('mainnet');
    expect(createSparkNetworkSetting(configService({ ENVIRONMENT: 'loc', SPARK_NETWORK: 'regtest' })).network).toBe(
      'regtest',
    );
    expect(() => createSparkNetworkSetting(configService({ ENVIRONMENT: 'prd', SPARK_NETWORK: 'regtest' }))).toThrow(
      'regtest is not allowed when ENVIRONMENT is prd',
    );
    expect(() => createSparkNetworkSetting(configService({ ENVIRONMENT: 'dev', SPARK_NETWORK: 'testnet' }))).toThrow(
      'SPARK_NETWORK must be one of mainnet, regtest',
    );
  });

  it.each(SPARK_NETWORKS)('tells the client the network in GET /v1/wallet/config (%s)', (network) => {
    const features = allFeaturesOn();
    const controller = new WalletConfigController(launchFamilies(), features, new SparkNetworkSetting(network));
    expect(controller.get()).toEqual({
      families: { bitcoin: true, spark: false, evm: false },
      features: features.toResponse(),
      sparkNetwork: network,
    });
  });
});

describe('a local Spark network', () => {
  const SSP = `02${'ab'.repeat(32)}`;
  const DEPLOYED = ['dev', 'stg', 'prd'] as const;

  function configService(values: Record<string, unknown>): ConfigService {
    return { get: (name: string) => values[name] } as unknown as ConfigService;
  }

  it('fixes its two variables and the one environment that may have it', () => {
    expect(SPARK_CONFIG_FILE_VARIABLE).toBe('SPARK_CONFIG_FILE');
    expect(SPARK_LOCAL_SSP_VARIABLE).toBe('SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY');
    expect(SPARK_LOCAL_NETWORK_ENVIRONMENTS).toEqual(['loc']);
  });

  it('is absent without its setting, in every environment and on both networks', () => {
    for (const environment of ENVIRONMENTS) {
      for (const network of SPARK_NETWORKS) {
        for (const value of [undefined, '', '   ']) {
          expect(readSparkLocalSetting({ X: value }, 'X', environment, network)).toBeUndefined();
          expect(readSparkLocalSsp({ [SPARK_LOCAL_SSP_VARIABLE]: value }, environment, network)).toBeUndefined();
        }
      }
    }
  });

  it('reads a setting on loc with regtest, trimmed', () => {
    expect(readSparkLocalSetting({ X: ' /run/spark.json ' }, 'X', 'loc', 'regtest')).toBe('/run/spark.json');
    expect(readSparkLocalSsp({ [SPARK_LOCAL_SSP_VARIABLE]: ` ${SSP}\n` }, 'loc', 'regtest')).toBe(SSP);
  });

  it.each(DEPLOYED)('stops boot for a setting on %s, on either network, and names no value', (environment) => {
    for (const network of SPARK_NETWORKS) {
      if (environment === 'prd' && network === 'regtest') {
        continue; // regtest itself is refused on prd before
      }
      expect(() => readSparkLocalSetting({ X: '/run/spark.json' }, 'X', environment, network)).toThrow(
        new Error(`X is not allowed when ENVIRONMENT is ${environment}`),
      );
      expect(() => readSparkLocalSsp({ [SPARK_LOCAL_SSP_VARIABLE]: SSP }, environment, network)).toThrow(
        new Error(`SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY is not allowed when ENVIRONMENT is ${environment}`),
      );
    }
  });

  it('stops boot for a setting on loc with mainnet, and for one that is no string', () => {
    expect(() => readSparkLocalSetting({ X: '/run/spark.json' }, 'X', 'loc', 'mainnet')).toThrow(
      new Error('X needs SPARK_NETWORK=regtest'),
    );
    expect(() => readSparkLocalSetting({ X: 7 }, 'X', 'loc', 'regtest')).toThrow(new Error('X must be a string'));
  });

  it.each([
    ['an uncompressed key', `04${'ab'.repeat(64)}`],
    ['a key in upper case', SSP.toUpperCase()],
    ['a key that is too short', SSP.slice(2)],
    ['a key with another prefix', `05${'ab'.repeat(32)}`],
    ['text that is no key', 'ssp'],
  ])('stops boot for %s as the SSP identity, and names no value', (_label, value) => {
    expect(() => readSparkLocalSsp({ [SPARK_LOCAL_SSP_VARIABLE]: value }, 'loc', 'regtest')).toThrow(
      new Error('SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY must be a compressed public key in lower-case hex'),
    );
  });

  it('is checked when wallet-api boots: refused on dev, stg and prd, taken on loc with regtest', () => {
    const local = { ...BASE_ENV, ENVIRONMENT: 'loc', SPARK_NETWORK: 'regtest', [SPARK_LOCAL_SSP_VARIABLE]: SSP };
    expect(readWalletRuntimeConfig(local).sparkNetwork).toBe('regtest');
    expect(() => validateEnvironment(local)).not.toThrow();
    for (const environment of DEPLOYED) {
      const deployed = { ...BASE_ENV, ENVIRONMENT: environment, [SPARK_LOCAL_SSP_VARIABLE]: SSP };
      const message = `SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY is not allowed when ENVIRONMENT is ${environment}`;
      expect(() => readWalletRuntimeConfig(deployed)).toThrow(message);
      expect(() => validateEnvironment(deployed)).toThrow(message);
      expect(() => createSparkNetworkSetting(configService(deployed))).toThrow(message);
    }
    const mainnet = { ...BASE_ENV, ENVIRONMENT: 'loc', [SPARK_LOCAL_SSP_VARIABLE]: SSP };
    expect(() => readWalletRuntimeConfig(mainnet)).toThrow('needs SPARK_NETWORK=regtest');
    expect(() => validateEnvironment(mainnet)).toThrow('needs SPARK_NETWORK=regtest');
    expect(() => createSparkNetworkSetting(configService(mainnet))).toThrow('needs SPARK_NETWORK=regtest');
  });

  it('gives the endpoints the SSP of the local network, and none without the setting', () => {
    const local = { ENVIRONMENT: 'loc', SPARK_NETWORK: 'regtest', [SPARK_LOCAL_SSP_VARIABLE]: SSP };
    expect(createSparkNetworkSetting(configService(local))).toEqual(new SparkNetworkSetting('regtest', SSP));
    const hosted = createSparkNetworkSetting(configService({ ENVIRONMENT: 'loc', SPARK_NETWORK: 'regtest' }));
    expect(hosted.localSspIdentityPublicKey).toBeUndefined();
  });

  it('names the SSP in GET /v1/wallet/config only when the process has one', () => {
    const features = allFeaturesOn();
    const local = new WalletConfigController(launchFamilies(), features, new SparkNetworkSetting('regtest', SSP));
    expect(local.get()).toEqual({
      families: { bitcoin: true, spark: false, evm: false },
      features: features.toResponse(),
      sparkNetwork: 'regtest',
      sparkLocalSsp: { identityPublicKey: SSP },
    });
    for (const network of SPARK_NETWORKS) {
      const deployed = new WalletConfigController(launchFamilies(), features, new SparkNetworkSetting(network));
      expect(Object.keys(deployed.get())).toEqual(['families', 'features', 'sparkNetwork']);
    }
  });
});

describe('the operators of a local Spark network', () => {
  const DEPLOYED = ['dev', 'stg', 'prd'] as const;
  const SSP = `02${'ab'.repeat(32)}`;
  const operator = (id: number) => ({
    id,
    identifier: `${'00'.repeat(31)}${(id + 1).toString(16).padStart(2, '0')}`,
    identityPublicKey: `03${id.toString(16).padStart(2, '0').repeat(32)}`,
  });
  const OPERATORS = { threshold: 2, operators: [operator(0), operator(1), operator(2)] };
  const SETTING = JSON.stringify(OPERATORS);
  const REFUSAL =
    'SPARK_LOCAL_OPERATORS must be JSON of the form {"threshold":n,"operators":[{"id":n,"identifier":"<64 hex>","identityPublicKey":"<66 hex>"}]}: a threshold from 1 to the number of operators, lower-case hex, no operator twice, no other field';

  const read = (value: unknown, environment = 'loc', network: 'mainnet' | 'regtest' = 'regtest') =>
    readSparkLocalOperators({ [SPARK_LOCAL_OPERATORS_VARIABLE]: value }, environment, network);

  function configService(values: Record<string, unknown>): ConfigService {
    return { get: (name: string) => values[name] } as unknown as ConfigService;
  }

  it('fixes its variable and its bounds', () => {
    expect(SPARK_LOCAL_OPERATORS_VARIABLE).toBe('SPARK_LOCAL_OPERATORS');
    expect(SPARK_LOCAL_OPERATORS_MAX_LENGTH).toBe(16_384);
    expect(SPARK_LOCAL_OPERATORS_MAX_COUNT).toBe(32);
  });

  it('is absent without its setting, in every environment and on both networks', () => {
    for (const environment of ENVIRONMENTS) {
      for (const network of SPARK_NETWORKS) {
        for (const value of [undefined, '', '   ']) {
          expect(read(value, environment, network)).toBeUndefined();
        }
      }
    }
  });

  it('reads the setting on loc with regtest, trimmed, as exactly its fields', () => {
    expect(read(SETTING)).toEqual(OPERATORS);
    expect(read(` ${JSON.stringify(OPERATORS, null, 2)}\n`)).toEqual(OPERATORS);
    // The order of the keys and of the operators is the setting's.
    const reordered = {
      operators: [operator(2), operator(0)].map(({ id, identifier, identityPublicKey }) => ({
        identityPublicKey,
        identifier,
        id,
      })),
      threshold: 1,
    };
    expect(read(JSON.stringify(reordered))).toEqual({ threshold: 1, operators: [operator(2), operator(0)] });
  });

  it('takes one operator with the threshold 1, as many as the bound, and a threshold of all', () => {
    expect(read(JSON.stringify({ threshold: 1, operators: [operator(0)] }))).toEqual({
      threshold: 1,
      operators: [operator(0)],
    });
    const many = Array.from({ length: SPARK_LOCAL_OPERATORS_MAX_COUNT }, (_, id) => operator(id));
    expect(read(JSON.stringify({ threshold: many.length, operators: many }))?.operators).toHaveLength(many.length);
  });

  it.each(DEPLOYED)('stops boot for a setting on %s, on either network, and names no value', (environment) => {
    for (const network of SPARK_NETWORKS) {
      if (environment === 'prd' && network === 'regtest') {
        continue;
      }
      expect(() => read(SETTING, environment, network)).toThrow(
        new Error(`SPARK_LOCAL_OPERATORS is not allowed when ENVIRONMENT is ${environment}`),
      );
    }
  });

  it('stops boot for a setting on loc with mainnet, and for one that is no string', () => {
    expect(() => read(SETTING, 'loc', 'mainnet')).toThrow(
      new Error('SPARK_LOCAL_OPERATORS needs SPARK_NETWORK=regtest'),
    );
    expect(() => read(OPERATORS)).toThrow(new Error('SPARK_LOCAL_OPERATORS must be a string'));
  });

  const with1 = (change: Record<string, unknown>) => ({
    threshold: 2,
    operators: [operator(0), { ...operator(1), ...change }, operator(2)],
  });
  const without = (key: string) => {
    const changed: Record<string, unknown> = { ...operator(1) };
    delete changed[key];
    return { threshold: 2, operators: [operator(0), changed, operator(2)] };
  };

  it.each<[string, unknown]>([
    ['text that is no JSON', '{threshold: 2}'],
    ['a JSON list', '[]'],
    ['JSON null', 'null'],
    ['a JSON number', '2'],
    ['a JSON string', JSON.stringify(SETTING)],
    ['no threshold', { operators: OPERATORS.operators }],
    ['no operators', { threshold: 2 }],
    ['another field next to them', { ...OPERATORS, coordinatorIdentifier: operator(0).identifier }],
    ['operators that are no list', { threshold: 1, operators: { 0: operator(0) } }],
    ['an empty list of operators', { threshold: 1, operators: [] }],
    ['a threshold of 0', { ...OPERATORS, threshold: 0 }],
    ['a negative threshold', { ...OPERATORS, threshold: -1 }],
    ['a threshold above the number of operators', { ...OPERATORS, threshold: 4 }],
    ['a threshold that is no whole number', { ...OPERATORS, threshold: 1.5 }],
    ['a threshold as text', { ...OPERATORS, threshold: '2' }],
    ['a threshold beyond the safe integers', `{"threshold":1e400,"operators":${JSON.stringify(OPERATORS.operators)}}`],
    ['an operator that is no object', { threshold: 1, operators: [operator(0), null] }],
    ['an operator that is a list', { threshold: 1, operators: [operator(0), []] }],
    ['an operator with another field', with1({ address: 'https://localhost:8535' })],
    ['an operator without an id', without('id')],
    ['an operator without an identifier', without('identifier')],
    ['an operator without a public key', without('identityPublicKey')],
    ['an id as text', with1({ id: '1' })],
    ['a negative id', with1({ id: -1 })],
    ['an id that is no whole number', with1({ id: 1.5 })],
    ['an identifier of 31 bytes', with1({ identifier: '00'.repeat(31) })],
    ['an identifier of 33 bytes', with1({ identifier: '00'.repeat(33) })],
    ['an identifier in upper-case hex', with1({ identifier: `${'00'.repeat(31)}AB` })],
    ['an identifier that is no hex', with1({ identifier: 'zz'.repeat(32) })],
    ['an identifier as a number', with1({ identifier: 2 })],
    ['an identifier with a 0x prefix', with1({ identifier: `0x${'00'.repeat(31)}` })],
    ['a public key that is not compressed', with1({ identityPublicKey: `04${'ab'.repeat(64)}` })],
    ['a public key of 32 bytes', with1({ identityPublicKey: 'ab'.repeat(32) })],
    ['a public key in upper-case hex', with1({ identityPublicKey: `03${'AB'.repeat(32)}` })],
    ['a public key with another first byte', with1({ identityPublicKey: `05${'ab'.repeat(32)}` })],
    ['a public key as a list of bytes', with1({ identityPublicKey: [3, 1] })],
    ['an id twice', with1({ id: 0 })],
    ['an identifier twice', with1({ identifier: operator(0).identifier })],
    ['a public key twice', with1({ identityPublicKey: operator(2).identityPublicKey })],
    ['an operator twice', { threshold: 1, operators: [operator(0), operator(0)] }],
    [
      'more operators than the bound',
      {
        threshold: 1,
        operators: Array.from({ length: SPARK_LOCAL_OPERATORS_MAX_COUNT + 1 }, (_, id) => operator(id)),
      },
    ],
    ['a value longer than the bound', `${SETTING}${' '.repeat(SPARK_LOCAL_OPERATORS_MAX_LENGTH)}x`],
  ])('stops boot for %s, and names no value', (_label, value) => {
    const setting = typeof value === 'string' ? value : JSON.stringify(value);
    expect(() => read(setting)).toThrow(new Error(REFUSAL));
  });

  it('reads a value of exactly the longest length', () => {
    const padded = SETTING.replace('{', `{${' '.repeat(SPARK_LOCAL_OPERATORS_MAX_LENGTH - SETTING.length)}`);
    expect(padded).toHaveLength(SPARK_LOCAL_OPERATORS_MAX_LENGTH);
    expect(read(padded)).toEqual(OPERATORS);
    expect(() => read(padded.replace('{', '{ '))).toThrow(new Error(REFUSAL));
  });

  it('is checked when wallet-api boots: refused on dev, stg and prd and when malformed, taken on loc with regtest', () => {
    const local = {
      ...BASE_ENV,
      ENVIRONMENT: 'loc',
      SPARK_NETWORK: 'regtest',
      [SPARK_LOCAL_OPERATORS_VARIABLE]: SETTING,
    };
    expect(readWalletRuntimeConfig(local).sparkNetwork).toBe('regtest');
    expect(() => validateEnvironment(local)).not.toThrow();
    for (const environment of DEPLOYED) {
      const deployed = { ...BASE_ENV, ENVIRONMENT: environment, [SPARK_LOCAL_OPERATORS_VARIABLE]: SETTING };
      const message = `SPARK_LOCAL_OPERATORS is not allowed when ENVIRONMENT is ${environment}`;
      expect(() => readWalletRuntimeConfig(deployed)).toThrow(message);
      expect(() => validateEnvironment(deployed)).toThrow(message);
      expect(() => createSparkNetworkSetting(configService(deployed))).toThrow(message);
    }
    const mainnet = { ...BASE_ENV, ENVIRONMENT: 'loc', [SPARK_LOCAL_OPERATORS_VARIABLE]: SETTING };
    const malformed = { ...local, [SPARK_LOCAL_OPERATORS_VARIABLE]: '{}' };
    for (const [env, message] of [
      [mainnet, 'needs SPARK_NETWORK=regtest'],
      [malformed, REFUSAL],
    ] as const) {
      expect(() => readWalletRuntimeConfig(env)).toThrow(message);
      expect(() => validateEnvironment(env)).toThrow(message);
      expect(() => createSparkNetworkSetting(configService(env))).toThrow(message);
    }
  });

  it('gives the endpoints the operators of the local network, and none without the setting', () => {
    const local = {
      ENVIRONMENT: 'loc',
      SPARK_NETWORK: 'regtest',
      SPARK_LOCAL_SSP_IDENTITY_PUBLIC_KEY: SSP,
      [SPARK_LOCAL_OPERATORS_VARIABLE]: SETTING,
    };
    expect(createSparkNetworkSetting(configService(local))).toEqual(new SparkNetworkSetting('regtest', SSP, OPERATORS));
    const hosted = createSparkNetworkSetting(configService({ ENVIRONMENT: 'loc', SPARK_NETWORK: 'regtest' }));
    expect(hosted.localOperators).toBeUndefined();
  });

  it('names the operators in GET /v1/wallet/config only when the process has them', () => {
    const features = allFeaturesOn();
    const answer = (setting: SparkNetworkSetting) =>
      new WalletConfigController(launchFamilies(), features, setting).get();
    expect(answer(new SparkNetworkSetting('regtest', SSP, OPERATORS))).toEqual({
      families: { bitcoin: true, spark: false, evm: false },
      features: features.toResponse(),
      sparkNetwork: 'regtest',
      sparkLocalSsp: { identityPublicKey: SSP },
      sparkLocalOperators: OPERATORS,
    });
    // Each field follows its own setting.
    expect(Object.keys(answer(new SparkNetworkSetting('regtest', undefined, OPERATORS)))).toEqual([
      'families',
      'features',
      'sparkNetwork',
      'sparkLocalOperators',
    ]);
    expect(Object.keys(answer(new SparkNetworkSetting('regtest', SSP)))).toEqual([
      'families',
      'features',
      'sparkNetwork',
      'sparkLocalSsp',
    ]);
    // Without the settings, as in every deployed environment, the answer has exactly the keys it had.
    for (const network of SPARK_NETWORKS) {
      expect(Object.keys(answer(new SparkNetworkSetting(network)))).toEqual(['families', 'features', 'sparkNetwork']);
    }
  });
});
