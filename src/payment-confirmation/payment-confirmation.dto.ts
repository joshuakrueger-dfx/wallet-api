import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsObject, IsString, IsUUID } from 'class-validator';
import { PAYMENT_KINDS, PaymentKind } from './payment-confirmation.store';

// The decorators check only JSON type and presence (400 `BadRequest`). The assertion itself is checked by
// PasskeyService, which answers the codes of the passkey ceremonies.

export class PaymentConfirmationSettingDto {
  @ApiProperty({ description: 'Whether a payment needs a fresh passkey assertion. Off by default.' })
  passkeyBeforePayment: boolean;
}

/** A WebAuthn assertion with the id of its challenge: the answer to the options of a `begin` route. */
export class PasskeyAssertionDto {
  @ApiProperty({ description: 'The `challengeId` of the begin answer.', format: 'uuid' })
  @IsString()
  challengeId: string;

  @ApiProperty({
    description:
      'The WebAuthn authentication response (`AuthenticationResponseJSON`) of a passkey of the account, with user ' +
      'verification and without PRF results.',
    type: Object,
  })
  @IsObject()
  response: Record<string, unknown>;
}

export class ChangePaymentConfirmationSettingDto extends PasskeyAssertionDto {
  @ApiProperty({ description: 'The new value of the setting.' })
  @IsBoolean()
  passkeyBeforePayment: boolean;
}

export class BeginPaymentConfirmationDto {
  @ApiProperty({
    enum: PAYMENT_KINDS,
    description:
      '`bitcoin`: a prepared payment of the Bitcoin routes or of a DFX Ultra account; `spark`: a Spark send.',
  })
  @IsIn(PAYMENT_KINDS)
  kind: PaymentKind;

  @ApiProperty({
    description: 'The `prepareId` of the prepared payment, or the `id` of the Spark send.',
    format: 'uuid',
  })
  @IsUUID()
  paymentId: string;
}
