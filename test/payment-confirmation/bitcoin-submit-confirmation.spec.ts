import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BitcoinSendService } from '../../src/bitcoin/bitcoin-send.service';
import { BitcoinSendStore } from '../../src/bitcoin/bitcoin-send.store';
import { BitcoinSubmitRequestDto } from '../../src/bitcoin/bitcoin-submit.dto';
import { UltraSubmitRequestDto } from '../../src/bitcoin/ultra/ultra.dto';
import { UltraService } from '../../src/bitcoin/ultra/ultra.service';
import { UltraStore } from '../../src/bitcoin/ultra/ultra.store';
import { walletError } from '../../src/common/wallet-error';
import { PaymentConfirmationService } from '../../src/payment-confirmation/payment-confirmation.service';
import { allFeaturesOn } from '../wallet-features.fixtures';

// The PSBT work of an Ultra submit is not what is tested here: every PSBT counts as completely signed.
jest.mock('../../src/bitcoin/ultra/ultra-psbt', () => ({
  ...jest.requireActual('../../src/bitcoin/ultra/ultra-psbt'),
  combineMultisigPsbts: jest.fn(() => ({ psbt: 'combined', signatures: [2], complete: true })),
  finalizeMultisigPayment: jest.fn(() => Buffer.from('00', 'hex')),
}));

const ACCOUNT = '00000000-0000-4000-8000-0000000000d1';
const PREPARED = '00000000-0000-4000-8000-0000000b17c1';
const REGTEST = 'BitcoinRegtest';
const CONFIRMATION = { challengeId: '00000000-0000-4000-8000-0000000000aa', response: { id: 'credential' } };

const config = { get: () => 'loc' } as unknown as ConfigService;

/**
 * The submit of a prepared payment of a DFX Ultra account and the setting "passkey before every payment" (README,
 * "Payment confirmation"): it asks the confirmation service for exactly its prepared payment before it takes the spend
 * lock, and uses the assertion up under the lock, after the last check that can refuse the payment and before the
 * payment is queued. The submit of the Bitcoin routes does the same; test/payment-confirmation/
 * payment-confirmation.http.db-spec.ts runs it end to end on Postgres.
 */
describe('Ultra submit and the payment confirmation', () => {
  function setup(locked: Record<string, unknown> = {}) {
    const order: string[] = [];
    const use = jest.fn(async () => {
      order.push('use');
    });
    const confirmations = {
      require: jest.fn(async (..._args: unknown[]) => {
        order.push('require');
        return { use };
      }),
    };
    const record = { id: PREPARED, txid: 'ab'.repeat(32), psbt: 'unsigned' };
    const spend = {
      lockPrepared: jest.fn(async () => ({
        id: PREPARED,
        txid: record.txid,
        live: true,
        submittedAt: null,
        inputs: [{ address: 'bcrt1input' }],
        outputs: [{ kind: 'destination', address: 'bcrt1destination' }],
        amount: '1000',
        fee: '100',
        ...locked,
      })),
      unresolved: jest.fn(async (): Promise<unknown> => {
        order.push('unresolved');
        return undefined;
      }),
      claimOwnership: jest.fn(async () => undefined),
      queue: jest.fn(async () => {
        order.push('queue');
        return true;
      }),
    };
    const send = {
      outgoingOfPrepare: jest.fn(async (): Promise<unknown> => undefined),
      underSpendLock: jest.fn(async (_blockchain: string, _account: string, work: (tx: unknown) => unknown) => {
        order.push('lock');
        return work(spend);
      }),
    };
    const sendService = new BitcoinSendService(
      config,
      send as unknown as BitcoinSendStore,
      { waitMs: 1, pollMs: 1 },
      allFeaturesOn(),
      // No stored prices: the answers of this test carry no fiat values.
      undefined,
      confirmations as unknown as PaymentConfirmationService,
    );
    const answer = jest.spyOn(sendService, 'answer').mockResolvedValue({ httpStatus: 202, body: {} as never });
    const ultra = new UltraService(
      config,
      {} as never,
      { findPrepared: jest.fn(async () => record) } as unknown as UltraStore,
      send as unknown as BitcoinSendStore,
      sendService,
    );
    return { ultra, confirmations, use, spend, send, answer, order };
  }

  const dto = (confirmation?: unknown): UltraSubmitRequestDto => ({
    preparedId: PREPARED,
    psbt: 'signed',
    confirmation,
  });

  it('asks for the confirmation of exactly this payment and uses it up directly before the payment is queued', async () => {
    const { ultra, confirmations, spend, order } = setup();
    await expect(ultra.submit(ACCOUNT, REGTEST, dto(CONFIRMATION), 'session')).resolves.toMatchObject({
      httpStatus: 202,
    });
    expect(confirmations.require).toHaveBeenCalledWith(ACCOUNT, 'session', 'bitcoin', PREPARED, CONFIRMATION);
    expect(order).toEqual(['require', 'lock', 'unresolved', 'use', 'queue']);
    expect(spend.queue).toHaveBeenCalledTimes(1);
  });

  it('queues nothing and takes no lock when the confirmation is required or invalid', async () => {
    const { ultra, confirmations, send, spend, use } = setup();
    const required = walletError(403, 'PaymentConfirmationRequired');
    confirmations.require.mockRejectedValueOnce(required);
    await expect(ultra.submit(ACCOUNT, REGTEST, dto(), 'session')).rejects.toBe(required);
    expect(confirmations.require).toHaveBeenCalledWith(ACCOUNT, 'session', 'bitcoin', PREPARED, undefined);
    expect(send.underSpendLock).not.toHaveBeenCalled();
    expect(use).not.toHaveBeenCalled();
    expect(spend.queue).not.toHaveBeenCalled();
  });

  it('queues nothing when the assertion was used meanwhile', async () => {
    const { ultra, use, spend } = setup();
    const used = walletError(400, 'ChallengeInvalid');
    use.mockRejectedValueOnce(used);
    await expect(ultra.submit(ACCOUNT, REGTEST, dto(CONFIRMATION), 'session')).rejects.toBe(used);
    expect(spend.claimOwnership).not.toHaveBeenCalled();
    expect(spend.queue).not.toHaveBeenCalled();
  });

  it('does not use the assertion up for a payment that is refused for another reason', async () => {
    const expired = setup({ live: false });
    await expect(expired.ultra.submit(ACCOUNT, REGTEST, dto(CONFIRMATION), 'session')).rejects.toMatchObject({
      status: 410,
    });
    expect(expired.use).not.toHaveBeenCalled();

    const waiting = setup();
    waiting.spend.unresolved.mockResolvedValueOnce({ prepareId: 'another', txid: 'cd'.repeat(32) });
    await expect(waiting.ultra.submit(ACCOUNT, REGTEST, dto(CONFIRMATION), 'session')).rejects.toMatchObject({
      status: 409,
    });
    expect(waiting.use).not.toHaveBeenCalled();
    expect(waiting.spend.queue).not.toHaveBeenCalled();
  });

  it('answers a payment that is already queued without asking for a confirmation', async () => {
    const { ultra, confirmations, send, answer } = setup();
    send.outgoingOfPrepare.mockResolvedValueOnce({ status: 'queued' });
    await expect(ultra.submit(ACCOUNT, REGTEST, dto(), 'session')).resolves.toMatchObject({ httpStatus: 202 });
    expect(answer).toHaveBeenCalledWith(REGTEST, expect.objectContaining({ id: PREPARED }), true);
    expect(confirmations.require).not.toHaveBeenCalled();
    expect(send.underSpendLock).not.toHaveBeenCalled();
  });

  it('hands in no session when it is called without one, so that no assertion fits', async () => {
    const { ultra, confirmations } = setup();
    await ultra.submit(ACCOUNT, REGTEST, dto(CONFIRMATION));
    expect(confirmations.require).toHaveBeenCalledWith(ACCOUNT, '', 'bitcoin', PREPARED, CONFIRMATION);
  });

  it('asks for nothing when the send service is built without the confirmation service', async () => {
    const bare = new BitcoinSendService(config, {} as BitcoinSendStore);
    const confirmed = await bare.confirmedPayment(ACCOUNT, 'session', PREPARED, undefined);
    await expect(confirmed.use()).resolves.toBeUndefined();
  });
});

describe('the confirmation field of the submit requests', () => {
  it.each([
    ['the Bitcoin submit', BitcoinSubmitRequestDto, { prepareId: PREPARED, transactionHex: '00' }],
    ['the Ultra submit', UltraSubmitRequestDto, { preparedId: PREPARED, psbt: 'cHNidA' }],
  ])('is an optional object of %s', async (_label, type, body) => {
    const errors = (extra: Record<string, unknown>) =>
      validate(plainToInstance(type as new () => object, { ...body, ...extra }), { whitelist: true });
    await expect(errors({})).resolves.toEqual([]);
    const kept = plainToInstance(type as new () => { confirmation?: unknown }, { ...body, confirmation: CONFIRMATION });
    await expect(validate(kept, { whitelist: true })).resolves.toEqual([]);
    expect(kept.confirmation).toEqual(CONFIRMATION);
    for (const confirmation of [null, 'yes', 7, true]) {
      const [error] = await errors({ confirmation });
      expect(error.property).toBe('confirmation');
    }
  });
});
