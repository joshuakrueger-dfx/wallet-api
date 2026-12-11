import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthenticatedRequest } from '../../src/auth/session.guard';
import { walletError } from '../../src/common/wallet-error';
import { PaymentConfirmationService } from '../../src/payment-confirmation/payment-confirmation.service';
import { SparkController } from '../../src/spark/spark.controller';
import { SignSparkSendDto } from '../../src/spark/spark.dto';
import { SparkService } from '../../src/spark/spark.service';

const ACCOUNT = '00000000-0000-4000-8000-0000000000a1';
const ID = '00000000-0000-4000-8000-0000000000c3';
const SIGNATURE = { type: 'transfer', signed: {} };
const CONFIRMATION = { challengeId: '00000000-0000-4000-8000-0000000000aa', response: { id: 'credential' } };

/**
 * `POST /v1/wallet/spark/send/:id/signature` and the setting "passkey before every payment" (README, "Payment
 * confirmation"): the route asks the confirmation service before it hands the signature to the Spark service, and
 * uses the assertion up first. The service decides whether an assertion is required (the feature, the account's
 * setting); test/payment-confirmation/ runs it on Postgres and over HTTP.
 */
describe('Spark send signature and the payment confirmation', () => {
  function setup() {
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
    const service = {
      signSend: jest.fn(async (..._args: unknown[]) => {
        order.push('signSend');
        return { id: ID, status: 'signed' };
      }),
    };
    const controller = new SparkController(
      service as unknown as SparkService,
      confirmations as unknown as PaymentConfirmationService,
    );
    const request = { walletAccountId: ACCOUNT, walletSessionKey: 'session' } as AuthenticatedRequest;
    return { controller, confirmations, service, use, order, request };
  }

  it('asks for the confirmation of exactly this send and uses it up before the signature is stored', async () => {
    const { controller, confirmations, service, order, request } = setup();
    await expect(
      controller.signSend(request, ID, { signature: SIGNATURE, confirmation: CONFIRMATION }),
    ).resolves.toEqual({ id: ID, status: 'signed' });
    expect(confirmations.require).toHaveBeenCalledWith(ACCOUNT, 'session', 'spark', ID, CONFIRMATION);
    expect(service.signSend).toHaveBeenCalledWith(ACCOUNT, ID, SIGNATURE);
    expect(order).toEqual(['require', 'use', 'signSend']);
  });

  it('hands a request without a confirmation to the confirmation service, which decides', async () => {
    const { controller, confirmations, order, request } = setup();
    await controller.signSend(request, ID, { signature: SIGNATURE });
    expect(confirmations.require).toHaveBeenCalledWith(ACCOUNT, 'session', 'spark', ID, undefined);
    expect(order).toEqual(['require', 'use', 'signSend']);
  });

  it('stores no signature when the confirmation is required, invalid, or used meanwhile', async () => {
    const required = walletError(403, 'PaymentConfirmationRequired');
    const first = setup();
    first.confirmations.require.mockRejectedValueOnce(required);
    await expect(first.controller.signSend(first.request, ID, { signature: SIGNATURE })).rejects.toBe(required);
    expect(first.use).not.toHaveBeenCalled();
    expect(first.service.signSend).not.toHaveBeenCalled();

    const used = walletError(400, 'ChallengeInvalid');
    const second = setup();
    second.use.mockRejectedValueOnce(used);
    await expect(
      second.controller.signSend(second.request, ID, { signature: SIGNATURE, confirmation: CONFIRMATION }),
    ).rejects.toBe(used);
    expect(second.service.signSend).not.toHaveBeenCalled();
  });

  it('stores the signature as before when it is built without the confirmation service', async () => {
    const { service, request } = setup();
    const controller = new SparkController(service as unknown as SparkService);
    await expect(controller.signSend(request, ID, { signature: SIGNATURE })).resolves.toEqual({
      id: ID,
      status: 'signed',
    });
    expect(service.signSend).toHaveBeenCalledWith(ACCOUNT, ID, SIGNATURE);
  });

  it('takes the confirmation as an optional object', async () => {
    const errors = (body: unknown) => validate(plainToInstance(SignSparkSendDto, body), { whitelist: true });
    await expect(errors({ signature: SIGNATURE })).resolves.toEqual([]);
    await expect(errors({ signature: SIGNATURE, confirmation: null })).resolves.toEqual([]);
    const kept = plainToInstance(SignSparkSendDto, { signature: SIGNATURE, confirmation: CONFIRMATION });
    await expect(validate(kept, { whitelist: true })).resolves.toEqual([]);
    expect(kept.confirmation).toEqual(CONFIRMATION);
    for (const confirmation of ['yes', 7, true]) {
      const [error] = await errors({ signature: SIGNATURE, confirmation });
      expect(error.property).toBe('confirmation');
    }
  });
});
