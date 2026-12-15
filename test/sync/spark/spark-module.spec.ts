import type { SparkSdkLoader } from '../../../src/sync/spark/sdk-port';
import { SPARK_JOBS, SPARK_PURGE_INTERVAL_MS, sparkModule } from '../../../src/sync/spark/spark-module';
import type { SyncContext } from '../../../src/sync/sync-app';
import { SyncMetrics } from '../../../src/sync/metrics';
import { withSwitchesAsync } from '../../environment-switches.fixtures';
import { FakeListenClient, MemoryLogger, RecordingDb } from '../support/fakes';

function context(db = new RecordingDb(), triggered: string[] = []): SyncContext {
  return {
    env: { SPARK_BREEZ_API_KEY: 'k', SPARK_STORAGE: '/var/lib/spark' },
    config: {
      environment: 'stg',
      databaseUrl: 'postgres://x',
      health: { host: '127.0.0.1', port: 0 },
      staleAfterMs: 120000,
    },
    db: db as unknown as SyncContext['db'],
    metrics: new SyncMetrics(),
    log: new MemoryLogger(),
    trigger: (job) => triggered.push(job),
  };
}

describe('Spark module of the sync service', () => {
  it('has no jobs and never loads the SDK while the spark family is off', async () => {
    // The module reads the switch spark of the environment file; the test sets it itself (CONTRIBUTING.md, "Switch
    // changes").
    await withSwitchesAsync('stg', { walletFamilies: { spark: false } }, async () => {
      const loader = { load: jest.fn() };
      const module = await sparkModule({ loader: loader as unknown as SparkSdkLoader })(context());
      expect(module.jobs).toEqual([]);
      expect(module.stop).toBeUndefined();
      expect(loader.load).not.toHaveBeenCalled();
      expect((await sparkModule()(context())).jobs).toEqual([]);
    });
  });

  it('runs sessions, sync, requests and purge once the family is on', async () => {
    const db = new RecordingDb(() => []);
    const loader = { load: jest.fn() };
    const module = await sparkModule({ loader: loader as unknown as SparkSdkLoader, sparkEnabled: () => true })(
      context(db),
    );
    expect(module.jobs.map((job) => [job.name, job.intervalMs])).toEqual([
      ['spark.sessions', 5000],
      ['spark.sync', 30000],
      ['spark.requests', 2000],
      ['spark.purge', SPARK_PURGE_INTERVAL_MS],
    ]);
    for (const job of module.jobs) {
      await job.run();
    }
    const statements = db.calls.map((call) => call.sql.replace(/\s+/g, ' ').slice(0, 60));
    // No wallet is open, so the requests job reads no requests.
    expect(statements).toEqual([
      expect.stringContaining('SELECT "wallet_account_id", "identity_public_key"'),
      expect.stringContaining('UPDATE "spark_sign_request" SET "status" = \'expired\''),
      expect.stringContaining('UPDATE "spark_send_request" SET "status" = \'expired\''),
      expect.stringContaining('UPDATE "spark_send_request" SET "status" = \'failed\''),
      expect.stringContaining('UPDATE "spark_receive_request" SET "status" = \'failed\''),
      expect.stringContaining('DELETE FROM "spark_sign_request"'),
    ]);
    await module.stop?.();
    expect(loader.load).not.toHaveBeenCalled();
  });

  it('opens a connection of its own to the Postgres storage of the SDK for the leaf data, and closes it when it stops', async () => {
    const opened: string[] = [];
    const close = jest.fn(async () => undefined);
    const storage = { ...context(), env: { SPARK_BREEZ_API_KEY: 'k', SPARK_STORAGE: 'postgres://spark@db/spark' } };
    const module = await sparkModule({
      loader: { load: jest.fn() } as unknown as SparkSdkLoader,
      sparkEnabled: () => true,
      connectStorage: (url) => {
        opened.push(url);
        return { query: jest.fn(async () => []), close };
      },
    })(storage);
    expect(opened).toEqual(['postgres://spark@db/spark']);
    expect(close).not.toHaveBeenCalled();
    await module.stop?.();
    expect(close).toHaveBeenCalledTimes(1);
    // By default the connection is a pool of the sync service's own kind; it connects only with its first query.
    const byDefault = await sparkModule({
      loader: { load: jest.fn() } as unknown as SparkSdkLoader,
      sparkEnabled: () => true,
    })(storage);
    await expect(byDefault.stop?.()).resolves.toBeUndefined();
  });

  it('opens no storage connection while the SDK keeps its state in a directory', async () => {
    const connectStorage = jest.fn();
    const module = await sparkModule({
      loader: { load: jest.fn() } as unknown as SparkSdkLoader,
      sparkEnabled: () => true,
      connectStorage,
    })(context());
    await module.stop?.();
    expect(connectStorage).not.toHaveBeenCalled();
  });

  it('wakes the jobs and the waiting signer calls on the notifications of wallet-api', async () => {
    const listen = new FakeListenClient();
    const urls: string[] = [];
    const triggered: string[] = [];
    const db = new RecordingDb();
    const module = await sparkModule({
      loader: { load: jest.fn() } as unknown as SparkSdkLoader,
      sparkEnabled: () => true,
      listenClient: (url) => {
        urls.push(url);
        return listen;
      },
      listenOptions: { minBackoffMs: 10, maxBackoffMs: 20 },
    })(context(db, triggered));
    await module.start?.();
    while (listen.queries.length < 4) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(urls).toEqual(['postgres://x']);
    expect(listen.queries).toEqual([
      'LISTEN "spark_session"',
      'LISTEN "spark_receive"',
      'LISTEN "spark_send"',
      'LISTEN "spark_sign_answer"',
    ]);
    triggered.length = 0;
    listen.emit('notification', { channel: 'spark_session', payload: 'a' });
    listen.emit('notification', { channel: 'spark_receive', payload: 'r' });
    listen.emit('notification', { channel: 'spark_send', payload: 's' });
    // An answer wakes the signer bridge, not a job (the bridge itself is covered in sign-bridge.spec.ts).
    listen.emit('notification', { channel: 'spark_sign_answer', payload: 'q1' });
    expect(triggered).toEqual([SPARK_JOBS.sessions, SPARK_JOBS.requests, SPARK_JOBS.requests]);
    await module.stop?.();
    expect(listen.ended).toBe(true);
  });
});
