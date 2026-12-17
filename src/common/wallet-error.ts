import { HttpException } from '@nestjs/common';
import { WALLET_ERROR_CATALOG, WALLET_ERROR_REASONS } from './wallet-error-catalog';

export type WalletErrorBody = {
  statusCode: number;
  code: string;
  /** The code. Released clients compare it; the sentence for the user is `userMessage`. */
  message: string;
  /** For the codes of the payment routes (`WALLET_ERROR_CATALOG`): a sentence meant for the user. */
  userMessage?: string;
  /** For the codes of the payment routes: whether the same request can succeed when it is sent again. */
  retryable?: boolean;
  /** For `PaymentUnresolved`: the prepared payment that is still being sent. */
  prepareId?: string;
  /** For `FeeRateOutOfRange`: the lowest fee rate in sat/vB that a custom rate may have. */
  min?: number;
  /** For `FeeRateOutOfRange`: the highest fee rate in sat/vB that a custom rate may have. */
  max?: number;
  /** For `SparkInvoiceSendOpen`: the send of the account that holds the invoice. */
  sendId?: string;
  /** For `DestinationUnsupported` of a scan-to-pay target: why it is refused (`hostNotAllowed`). */
  reason?: WalletErrorReason;
};

/** The reasons of a code that has a sentence of its own for one of them (`WALLET_ERROR_REASONS`). */
export type WalletErrorReason = keyof typeof WALLET_ERROR_REASONS;

/**
 * Fields an error may carry besides its code: `prepareId` (`PaymentUnresolved`), `min` and `max` of
 * `FeeRateOutOfRange`, `sendId` (`SparkInvoiceSendOpen`: the Spark send that holds the invoice) and `reason`
 * (a reason of `WALLET_ERROR_REASONS`, whose sentence replaces the code's).
 */
export type WalletErrorDetails = {
  prepareId?: string;
  min?: number;
  max?: number;
  sendId?: string;
  reason?: WalletErrorReason;
};

export function walletError(status: number, code: string, details: WalletErrorDetails = {}): HttpException {
  const catalogEntry = WALLET_ERROR_CATALOG[code];
  // A reason with a sentence of its own: the user is told why, not only what kind of refusal it is.
  const entry =
    catalogEntry && details.reason ? { ...catalogEntry, ...WALLET_ERROR_REASONS[details.reason] } : catalogEntry;
  const body: WalletErrorBody = entry
    ? {
        statusCode: status,
        code,
        message: code,
        userMessage: entry.userMessage,
        retryable: entry.retryable,
        ...details,
      }
    : { statusCode: status, code, message: code, ...details };
  return new HttpException(body, status);
}

export const WalletErrors = {
  passkeyNotConfigured: () => walletError(503, 'PasskeyNotConfigured'),
  challengeInvalid: () => walletError(400, 'ChallengeInvalid'),
  passkeyCredentialNotFound: () => walletError(404, 'PasskeyCredentialNotFound'),
  passkeyCredentialRevoked: () => walletError(401, 'PasskeyCredentialRevoked'),
  prfResultsRefused: () => walletError(400, 'PrfResultsRefused'),
  crossDeviceRegistration: () => walletError(400, 'CrossDeviceRegistration'),
  sessionRequired: () => walletError(401, 'SessionRequired'),
  sessionInvalid: () => walletError(401, 'SessionInvalid'),
  addressConflict: () => walletError(409, 'AddressConflict'),
  esploraNotConfigured: () => walletError(404, 'EsploraNotConfigured'),
  outboundRefused: () => walletError(400, 'OutboundUrlRefused'),
  outboundFailed: () => walletError(502, 'OutboundRequestFailed'),
  listNotFound: () => walletError(404, 'WalletListNotFound'),
  diagnosticInvalid: () => walletError(400, 'DiagnosticInvalid'),
  diagnosticTooLarge: () => walletError(413, 'DiagnosticTooLarge'),
  challengeRateLimited: () => walletError(429, 'ChallengeRateLimited'),
  diagnosticRateLimited: () => walletError(429, 'DiagnosticRateLimited'),
  walletFamilyDisabled: () => walletError(403, 'WalletFamilyDisabled'),
  // Like `WalletFamilyDisabled`, a code of every route of a switched-off feature, so it is not in the catalog.
  walletFeatureDisabled: () => walletError(403, 'WalletFeatureDisabled'),
  sparkAddressMissing: () => walletError(409, 'SparkAddressMissing'),
  sparkIdentityMismatch: () => walletError(409, 'SparkIdentityMismatch'),
  sparkIdentityProofRequired: () => walletError(400, 'SparkIdentityProofRequired'),
  sparkIdentityProofInvalid: () => walletError(403, 'SparkIdentityProofInvalid'),
  sparkIdentityInUse: () => walletError(409, 'SparkIdentityInUse'),
  sparkSessionRequired: () => walletError(409, 'SparkSessionRequired'),
  sparkRequestNotFound: () => walletError(404, 'SparkRequestNotFound'),
  sparkRequestClosed: () => walletError(409, 'SparkRequestClosed'),
  sparkRequestExpired: () => walletError(410, 'SparkRequestExpired'),
  sparkAnswerTooLarge: () => walletError(413, 'SparkAnswerTooLarge'),
  sparkTooManyOpenRequests: () => walletError(429, 'SparkTooManyOpenRequests'),
  sparkDestinationUnsupported: () => walletError(400, 'SparkDestinationUnsupported'),
  sparkAmountRequired: () => walletError(400, 'SparkAmountRequired'),
  sparkInvoiceSendOpen: (sendId?: string) => walletError(409, 'SparkInvoiceSendOpen', sendId ? { sendId } : {}),
  sparkInvoiceExpired: () => walletError(410, 'SparkInvoiceExpired'),
  sparkAmountConflict: () => walletError(400, 'SparkAmountConflict'),
  sparkAmountInvalid: () => walletError(400, 'SparkAmountInvalid'),
  sparkRequestIdConflict: () => walletError(409, 'SparkRequestIdConflict'),
  // The code of the price routes: no price of `price_quote` that is fresh enough to convert with.
  pricesNotSynced: () => walletError(503, 'PricesNotSynced'),
  // `POST /v1/wallet/destination` (README.md, "Destination"); in the catalog, so each carries a sentence for the user.
  destinationUnrecognized: () => walletError(400, 'DestinationUnrecognized'),
  destinationUnsupported: () => walletError(400, 'DestinationUnsupported'),
  // An LNURL-pay or a Lightning address of a host that is not on the environment's list (docs/spark-scan-to-pay.md,
  // section 4): the same code, with the reason and its own sentence.
  destinationHostNotAllowed: () => walletError(400, 'DestinationUnsupported', { reason: 'hostNotAllowed' }),
  destinationOtherNetwork: () => walletError(400, 'DestinationOtherNetwork'),
  destinationExpired: () => walletError(400, 'DestinationExpired'),
};
