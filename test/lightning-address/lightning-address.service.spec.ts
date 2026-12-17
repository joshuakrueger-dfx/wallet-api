import { ConfigService } from '@nestjs/config';
import { decodeSparkAddress } from '../../src/addresses/spark-address';
import {
  LIGHTNING_USERNAME,
  LNURL_INVOICE_UNAVAILABLE,
  LightningAddressService,
  RESERVED_USERNAMES,
} from '../../src/lightning-address/lightning-address.service';
import { LIGHTNING_ADDRESS_DEFAULTS } from '../../src/lightning-address/lightning-address-defaults';
import type { LightningAddressStore } from '../../src/lightning-address/lightning-address.store';
import { LIGHTNING_ADDRESS_ACTIVE_INDEX } from '../../src/migrations/1799220000000-LightningAddress';
import { VALID_SPARK_ADDRESS } from '../spark-address.fixtures';

const ACCOUNT = '00000000-0000-4000-8000-0000000000d1';
const AT = new Date('2026-12-17T10:00:00.000Z');
const IDENTITY = (decodeSparkAddress(VALID_SPARK_ADDRESS) as { identityPublicKey: string }).identityPublicKey;

function setup(domain: string | null = 'Pay.Example') {
  const store = {
    activeByUsername: jest.fn(async (_name: string): Promise<unknown> => undefined),
    sessionLive: jest.fn(async () => false),
    storedSparkAddress: jest.fn(async (): Promise<string | undefined> => VALID_SPARK_ADDRESS),
    active: jest.fn(async (): Promise<unknown> => undefined),
    claim: jest.fn(async (_a: string, username: string, identity: string): Promise<unknown> => ({
      username,
      identityPublicKey: identity,
      claimedAt: AT,
    })),
    release: jest.fn(async () => true),
  };
  const config = { get: jest.fn(() => domain ?? undefined) };
  return {
    store,
    config,
    service: new LightningAddressService(store as unknown as LightningAddressStore, config as unknown as ConfigService),
  };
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
      lightningAddress: { username: 'alice', address: 'alice@pay.example', claimedAt: AT.toISOString() },
    });
    expect(store.active).toHaveBeenCalledWith(ACCOUNT);
  });

  it('answers no address without a domain of the deployment (L-a), only the username', async () => {
    for (const domain of [null, '  ']) {
      const { service, store, config } = setup(domain);
      store.active.mockResolvedValue({ username: 'alice', identityPublicKey: IDENTITY, claimedAt: AT });
      await expect(service.get(ACCOUNT)).resolves.toEqual({
        lightningAddress: { username: 'alice', address: null, claimedAt: AT.toISOString() },
      });
      expect(config.get).toHaveBeenCalledWith('WALLET_LIGHTNING_ADDRESS_DOMAIN');
    }
  });

  it('claims a username for the identity of the stored Spark address', async () => {
    const { service, store } = setup();
    await expect(service.claim(ACCOUNT, 'alice42')).resolves.toEqual({
      username: 'alice42',
      address: 'alice42@pay.example',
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

describe('the public LNURL-pay answers of an address (L2)', () => {
  const ACTIVE = { username: 'alice', identityPublicKey: IDENTITY, claimedAt: AT, accountId: ACCOUNT };
  const METADATA = JSON.stringify([
    ['text/plain', 'Pay to alice@pay.example'],
    ['text/identifier', 'alice@pay.example'],
  ]);

  it('answers the pay request of an active address on the domain (LUD-06, LUD-16)', async () => {
    const { service, store } = setup();
    store.activeByUsername.mockResolvedValue(ACTIVE);
    await expect(service.payRequest('alice')).resolves.toEqual({
      status: 200,
      body: {
        tag: 'payRequest',
        callback: 'https://pay.example/v1/wallet/lnurlp/alice/invoice',
        minSendable: 1000,
        maxSendable: 1_000_000_000,
        metadata: METADATA,
        commentAllowed: 0,
      },
    });
    expect(store.activeByUsername).toHaveBeenCalledWith('alice');
  });

  it.each([
    ['an unknown or released username', 'bob', 'Pay.Example'],
    ['a username outside the rule', 'Bob!', 'Pay.Example'],
    ['no domain', 'alice', null],
  ])('answers 404 for %s, without reading more than it must', async (_label, username, domain) => {
    const { service, store } = setup(domain);
    store.activeByUsername.mockImplementation(async (name: string) => (name === 'alice' ? ACTIVE : undefined));
    const unknown = { status: 404, body: { status: 'ERROR', reason: 'Unknown Lightning address' } };
    await expect(service.payRequest(username)).resolves.toEqual(unknown);
    await expect(service.invoice(username, '1000')).resolves.toEqual(unknown);
    if (username !== 'bob') expect(store.activeByUsername).not.toHaveBeenCalled();
    expect(store.sessionLive).not.toHaveBeenCalled();
  });

  it.each([
    ['none', undefined],
    ['no number', 'abc'],
    ['a fraction of a sat', '1500'],
    ['below the minimum', '0'],
    ['above the maximum', '1000001000'],
    ['a leading zero', '01000'],
  ])('refuses an amount with %s before the session is read', async (_label, amount) => {
    const { service, store } = setup();
    store.activeByUsername.mockResolvedValue(ACTIVE);
    await expect(service.invoice('alice', amount)).resolves.toEqual({
      status: 400,
      body: { status: 'ERROR', reason: 'Invalid amount' },
    });
    expect(store.sessionLive).not.toHaveBeenCalled();
  });

  it("answers 'receiver offline' while the device's session is not live (L-e)", async () => {
    const { service, store } = setup();
    store.activeByUsername.mockResolvedValue(ACTIVE);
    for (const amount of ['1000', '1000000000']) {
      await expect(service.invoice('alice', amount)).resolves.toEqual({
        status: 200,
        body: { status: 'ERROR', reason: 'receiver offline' },
      });
    }
    expect(store.sessionLive).toHaveBeenCalledWith(ACCOUNT, 60);
  });

  it('makes no invoice while the session is live either, until L3', async () => {
    const { service, store } = setup();
    store.activeByUsername.mockResolvedValue(ACTIVE);
    store.sessionLive.mockResolvedValue(true);
    await expect(service.invoice('alice', '21000')).resolves.toEqual({
      status: 200,
      body: { status: 'ERROR', reason: LNURL_INVOICE_UNAVAILABLE },
    });
  });

  it('keeps every open default in one place (L-a to L-h)', () => {
    expect(LIGHTNING_ADDRESS_DEFAULTS).toMatchObject({
      domainVariable: 'WALLET_LIGHTNING_ADDRESS_DOMAIN',
      oneActivePerAccount: true,
      releasedStaysReserved: true,
      offlineInvoices: false,
      offlineReason: 'receiver offline',
      minSendableMsat: 1000,
      maxSendableMsat: 1_000_000_000,
      commentAllowed: 0,
    });
    expect(LIGHTNING_ADDRESS_DEFAULTS.username).toBe(LIGHTNING_USERNAME);
    expect(LIGHTNING_ADDRESS_DEFAULTS.reserved).toBe(RESERVED_USERNAMES);
    expect(LIGHTNING_ADDRESS_DEFAULTS.description('a@b')).toBe('Pay to a@b');
  });
});
