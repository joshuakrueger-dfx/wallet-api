import { Controller, Get, Header, Param, Query, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { RequireWalletFeature, WalletFeatureGuard } from '../config/wallet-feature.guard';
import { SparkFamilyGuard } from '../spark/spark-family.guard';
import { LightningAddressService, LnurlAnswer } from './lightning-address.service';

/**
 * The public LNURL-pay routes of the own Lightning addresses, step L2 of docs/lightning-address.md: what a payer's
 * wallet asks, without a session. The deployment maps `https://<domain>/.well-known/lnurlp/<username>` to
 * `/v1/wallet/lnurlp/<username>` (the domain is `WALLET_LIGHTNING_ADDRESS_DOMAIN`, L-a). The spark family and the
 * feature `lightningAddress` come first (403 while off). Answers from the database only; never cached.
 */
@ApiTags('lightning-address')
@RequireWalletFeature('lightningAddress')
@UseGuards(SparkFamilyGuard, WalletFeatureGuard)
@Controller('wallet/lnurlp')
export class LnurlPayController {
  constructor(private readonly addresses: LightningAddressService) {}

  private static send(response: Response, answer: LnurlAnswer): Record<string, unknown> {
    response.status(answer.status);
    return answer.body;
  }

  @Get(':username')
  @Header('Cache-Control', 'no-store')
  async payRequest(@Param('username') username: string, @Res({ passthrough: true }) response: Response) {
    return LnurlPayController.send(response, await this.addresses.payRequest(username));
  }

  @Get(':username/invoice')
  @Header('Cache-Control', 'no-store')
  async invoice(
    @Param('username') username: string,
    @Query('amount') amount: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return LnurlPayController.send(response, await this.addresses.invoice(username, amount));
  }
}
