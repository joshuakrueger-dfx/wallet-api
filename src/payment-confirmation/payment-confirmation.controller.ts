import { Body, Controller, Get, HttpCode, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthenticatedRequest, SessionGuard } from '../auth/session.guard';
import { ClientKeyService } from '../common/client-key.service';
import { RequireWalletFeature, WalletFeatureGuard } from '../config/wallet-feature.guard';
import { retryWhenBusy } from '../passkey/passkey.controller';
import {
  BeginPaymentConfirmationDto,
  ChangePaymentConfirmationSettingDto,
  PaymentConfirmationSettingDto,
} from './payment-confirmation.dto';
import { PaymentConfirmationService } from './payment-confirmation.service';

/**
 * `/v1/wallet/payment-confirmation` (feature `paymentConfirmation`; README, section "Payment confirmation"). Order:
 * WalletFeatureGuard (403 `WalletFeatureDisabled` while off), SessionGuard, the ValidationPipe (JSON types only), then
 * the service, which reads and writes only this service's database. The begin routes answer WebAuthn request options
 * for the account's active passkeys with user verification required, as the other passkey ceremonies do.
 */
@ApiTags('payment-confirmation')
@ApiBearerAuth()
@RequireWalletFeature('paymentConfirmation')
@UseGuards(WalletFeatureGuard, SessionGuard)
@Controller('wallet/payment-confirmation')
export class PaymentConfirmationController {
  constructor(
    private readonly confirmations: PaymentConfirmationService,
    private readonly clients: ClientKeyService,
  ) {}

  @Get()
  @ApiOkResponse({ type: PaymentConfirmationSettingDto })
  get(@Req() request: AuthenticatedRequest) {
    return this.confirmations.get(request.walletAccountId as string);
  }

  /** The challenge of a change of the setting. */
  @Post('setting/begin')
  @HttpCode(200)
  async beginChange(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    // 503 `ChallengeLockBusy` with `Retry-After`, as on every begin.
    const result = await retryWhenBusy(response, () =>
      this.confirmations.beginChange(
        request.walletAccountId as string,
        request.walletSessionKey as string,
        this.clients.keysOf(request),
        request.headers.origin,
      ),
    );
    return { ...result.options, challengeId: result.challengeId };
  }

  @Put('setting')
  @ApiOkResponse({ type: PaymentConfirmationSettingDto })
  change(@Req() request: AuthenticatedRequest, @Body() dto: ChangePaymentConfirmationSettingDto) {
    return this.confirmations.change(request.walletAccountId as string, request.walletSessionKey as string, dto);
  }

  /** The challenge of the assertion for one payment. */
  @Post('begin')
  @HttpCode(200)
  async beginPayment(
    @Req() request: AuthenticatedRequest,
    @Body() dto: BeginPaymentConfirmationDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await retryWhenBusy(response, () =>
      this.confirmations.beginPayment(
        request.walletAccountId as string,
        request.walletSessionKey as string,
        dto.kind,
        dto.paymentId,
        this.clients.keysOf(request),
        request.headers.origin,
      ),
    );
    return { ...result.options, challengeId: result.challengeId };
  }
}
