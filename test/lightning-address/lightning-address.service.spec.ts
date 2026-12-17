import { decodeSparkAddress } from '../../src/addresses/spark-address';
import {
  LIGHTNING_USERNAME,
  LightningAddressService,
  RESERVED_USERNAMES,
} from '../../src/lightning-address/lightning-address.service';
import type { LightningAddressStore } from '../../src/lightning-address/lightning-address.store';
import { LIGHTNING_ADDRESS_ACTIVE_INDEX } from '../../src/migrations/1799220000000-LightningAddress';
import { VALID_SPARK_ADDRESS } from '../spark-address.fixtures';

const ACCOUNT = '00000000-0000-4000-8000-0000000000d1';
const AT = new Date('2026-12-17T10:00:00.000Z');
const IDENTITY = (decodeSparkAddress(VALID_SPARK_ADDRESS) as { identityPublicKey: string }).identityPublicKey;

function setup() {
  const store = {
    storedSparkAddress: jest.fn(async (): Promise<string | undefined> => VALID_SPARK_ADDRESS),
    active: jest.fn(async (): Promise<unknown> => undefined),
    claim: jest.fn(async (_a: string, username: string, identity: string): Promise<unknown> => ({
      username,
      identityPublicKey: identity,
      claimedAt: AT,
    })),
    release: jest.fn(async () => true),
  };
  return { store, service: new LightningAddressService(store as unknown as LightningAddressStore) };
}

async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    const response = (error as { getResponse?: () => { code: string } }).getResponse?.();
    return response ? { status: (error as { getStatus: () => number }).getStatus(), code: response.code } : error;
  }
}

describe('the own Lightning address (L1)', () => {
  it('answers no address before a claim, and the active one after it', async () => {
    const { service, store } = setup();
    await expect(service.get(ACCOUNT)).resolves.toEqual({ lightningAddress: null });
    store.active.mockResolvedValue({ username: 'alice', identityPublicKey: IDENTITY, claimedAt: AT });
    await expect(service.get(ACCOUNT)).resolves.toEqual({
      lightningAddress: { username: 'alice', claimedAt: AT.toISOString() },
    });
    expect(store.active).toHaveBeenCalledWith(ACCOUNT);
  });

  it('claims a username for the identity of the stored Spark address', async () => {
    const { service, store } = setup();
    await expect(service.claim(ACCOUNT, 'alice42')).resolves.toEqual({
      username: 'alice42',
      claimedAt: AT.toISOString(),
    });
    expect(store.claim).toHaveBeenCalledWith(ACCOUNT, 'alice42', IDENTITY);
  });

  it.each([
    // A number that would pass the rule as text.
    ['no string', 12345],
    ['too short', 'ab'],
    ['too long', 'a'.repeat(33)],
    ['upper case', 'Alice'],
    ['a dot', 'al.ice'],
    ['a dash', 'al-ice'],
    ['a reserved name', 'support'],
  ])('refuses a username with %s before any read', async (_label, username) => {
    const { service, store } = setup();
    expect(await code(service.claim(ACCOUNT, username))).toEqual({ status: 400, code: 'LightningAddressInvalid' });
    expect(store.storedSparkAddress).not.toHaveBeenCalled();
    expect(store.claim).not.toHaveBeenCalled();
  });

  it('takes 3 and 32 characters, and keeps the provisional rule and reserved list', async () => {
    const { service } = setup();
    await expect(service.claim(ACCOUNT, 'abc')).resolves.toMatchObject({ username: 'abc' });
    await expect(service.claim(ACCOUNT, 'a'.repeat(32))).resolves.toMatchObject({ username: 'a'.repeat(32) });
    expect(LIGHTNING_USERNAME.source).toBe('^[a-z0-9]{3,32}$');
    expect(RESERVED_USERNAMES).toEqual([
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
    ]);
  });

  it('refuses a claim without a stored Spark address, or with one that does not decode', async () => {
    const { service, store } = setup();
    store.storedSparkAddress.mockResolvedValue(undefined);
    expect(await code(service.claim(ACCOUNT, 'alice'))).toEqual({ status: 409, code: 'SparkAddressMissing' });
    store.storedSparkAddress.mockResolvedValue('spark1notanaddress');
    expect(await code(service.claim(ACCOUNT, 'alice'))).toEqual({ status: 409, code: 'SparkAddressMissing' });
    expect(store.claim).not.toHaveBeenCalled();
  });

  it('refuses a second address while one is active: release it first', async () => {
    const { service, store } = setup();
    store.active.mockResolvedValue({ username: 'alice', identityPublicKey: IDENTITY, claimedAt: AT });
    expect(await code(service.claim(ACCOUNT, 'bob'))).toEqual({ status: 409, code: 'LightningAddressExists' });
    expect(store.claim).not.toHaveBeenCalled();
  });

  it('answers a claim at the same time as another of the account as an existing address', async () => {
    const { service, store } = setup();
    store.claim.mockRejectedValue(
      Object.assign(new Error('duplicate'), { code: '23505', constraint: LIGHTNING_ADDRESS_ACTIVE_INDEX }),
    );
    expect(await code(service.claim(ACCOUNT, 'bob'))).toEqual({ status: 409, code: 'LightningAddressExists' });
    const other = Object.assign(new Error('other'), { code: '23505', constraint: 'other_index' });
    store.claim.mockRejectedValue(other);
    expect(await code(service.claim(ACCOUNT, 'bob'))).toBe(other);
  });

  it('refuses a username of another account', async () => {
    const { service, store } = setup();
    store.claim.mockResolvedValue(undefined);
    expect(await code(service.claim(ACCOUNT, 'taken'))).toEqual({ status: 409, code: 'LightningAddressTaken' });
  });

  it('releases the active address', async () => {
    const { service, store } = setup();
    await expect(service.release(ACCOUNT)).resolves.toBeUndefined();
    expect(store.release).toHaveBeenCalledWith(ACCOUNT);
  });
});
