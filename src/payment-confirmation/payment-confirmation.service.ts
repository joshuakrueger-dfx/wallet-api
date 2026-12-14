import { Injectable } from '@nestjs/common';
import { ClientKeys } from '../common/client-key.service';
import { WalletErrors, walletError } from '../common/wallet-error';
import { WalletFeatures } from '../config/wallet-features';
import { AuthenticateBeginResult, PasskeyService } from '../passkey/passkey.service';
import { PaymentConfirmationStore, PaymentKind } from './payment-confirmation.store';

export type PaymentConfirmationSetting = { passkeyBeforePayment: boolean };

/**
 * What a payment route holds once {@link PaymentConfirmationService.require} let a signature pass: `use` uses up the
 * passkey assertion (nothing to do when none was required). The route runs it once nothing else can refuse the payment
 * any more, directly before it stores the signature; it throws 400 `ChallengeInvalid` when the assertion was used or
 * expired meanwhile, and then nothing is stored.
 */
export type ConfirmedPayment = { use: () => Promise<void> };

const NOT_REQUIRED: ConfirmedPayment = { use: () => Promise.resolve() };

/** The payment a challenge of purpose `payment` is bound to: `bitcoin:<prepareId>` or `spark:<send id>`. */
export function paymentRef(kind: PaymentKind, id: string): string {
  return `${kind}:${id.toLowerCase()}`;
}

/**
 * "Passkey before every payment" (README, section "Payment confirmation"; feature `paymentConfirmation`): a setting of
 * the wallet account, off by default. While it is on, the routes that take the device's signature of a payment (the
 * submit of a prepared Bitcoin payment, of the wallet or of a DFX Ultra account, and the signature of a Spark send)
 * accept it only together with a fresh passkey assertion with user verification for exactly that payment: a challenge
 * bound to the account, the payment and the session that began it, verified here against the stored public key, used
 * once, and accepted only from that session.
 *
 * The setting itself changes only with such an assertion (of its own purpose), in both directions: whoever holds an
 * unlocked device with a live session cannot switch the check off, and cannot switch it on for the owner either.
 *
 * While the feature is off, the setting routes answer 403 `WalletFeatureDisabled` and the payment routes ignore the
 * stored setting. Everything here reads and writes only the database of this service (docs/architecture-rule.md).
 */
@Injectable()
export class PaymentConfirmationService {
  constructor(
    private readonly store: PaymentConfirmationStore,
    private readonly passkeys: PasskeyService,
    private readonly features: WalletFeatures,
  ) {}

  async get(walletAccountId: string): Promise<PaymentConfirmationSetting> {
    const passkeyBeforePayment = await this.store.passkeyBeforePayment(walletAccountId);
    if (passkeyBeforePayment === undefined) {
      // The session's account is gone.
      throw WalletErrors.sessionInvalid();
    }
    return { passkeyBeforePayment };
  }

  /** The challenge of a change of the setting, bound to the account and the session. */
  beginChange(
    walletAccountId: string,
    sessionKey: string,
    client: ClientKeys | null,
    origin?: string,
  ): Promise<AuthenticateBeginResult> {
    return this.passkeys.beginPaymentSettingChange(walletAccountId, sessionKey, client, origin);
  }

  /**
   * `{ passkeyBeforePayment, challengeId, response }`: checks and uses up the assertion of {@link beginChange}, then
   * stores the setting. Switching on and switching off both need it.
   */
  async change(
    walletAccountId: string,
    sessionKey: string,
    body: { passkeyBeforePayment: boolean; challengeId?: unknown; response?: unknown },
  ): Promise<PaymentConfirmationSetting> {
    await this.passkeys.verifyPaymentSettingChange(walletAccountId, sessionKey, body);
    if (!(await this.store.setPasskeyBeforePayment(walletAccountId, body.passkeyBeforePayment))) {
      throw WalletErrors.sessionInvalid();
    }
    return { passkeyBeforePayment: body.passkeyBeforePayment };
  }

  /**
   * The challenge of the assertion for one payment of the account: 404 `PrepareNotFound` (`bitcoin`) or 404
   * `SparkRequestNotFound` (`spark`) when the account has no such payment. Answered whatever the setting says, so a
   * device need not read the setting first; an assertion nobody asks for is simply never used.
   */
  async beginPayment(
    walletAccountId: string,
    sessionKey: string,
    kind: PaymentKind,
    paymentId: string,
    client: ClientKeys | null,
    origin?: string,
  ): Promise<AuthenticateBeginResult> {
    if (!(await this.store.paymentExists(walletAccountId, kind, paymentId))) {
      throw kind === 'bitcoin' ? walletError(404, 'PrepareNotFound') : WalletErrors.sparkRequestNotFound();
    }
    return this.passkeys.beginPaymentConfirmation(
      walletAccountId,
      sessionKey,
      paymentRef(kind, paymentId),
      client,
      origin,
    );
  }

  /**
   * Called by a payment route before it stores the device's signature of payment `paymentId`. While the feature or
   * the account's setting is off, nothing is required and `confirmation` is ignored. While both are on: 403
   * `PaymentConfirmationRequired` without `confirmation`; else the assertion (`{ challengeId, response }`) is checked
   * for exactly this account, session and payment (400 `ChallengeInvalid`, 400 `PrfResultsRefused`, 404
   * `PasskeyCredentialNotFound`, 401 `PasskeyCredentialRevoked` as on the other passkey ceremonies) and is used up by
   * `use` of the answer.
   */
  async require(
    walletAccountId: string,
    sessionKey: string,
    kind: PaymentKind,
    paymentId: string,
    confirmation: unknown,
  ): Promise<ConfirmedPayment> {
    if (!this.features.isEnabled('paymentConfirmation')) {
      return NOT_REQUIRED;
    }
    if (!(await this.store.passkeyBeforePayment(walletAccountId))) {
      return NOT_REQUIRED;
    }
    if (confirmation === undefined || confirmation === null) {
      throw walletError(403, 'PaymentConfirmationRequired');
    }
    return this.passkeys.checkPaymentConfirmation(
      walletAccountId,
      sessionKey,
      paymentRef(kind, paymentId),
      confirmation,
    );
  }
}
