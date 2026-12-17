import { Body, Controller, Get, HttpCode, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsDefined } from 'class-validator';
import { AuthenticatedRequest, SessionGuard } from '../auth/session.guard';
import { RequireWalletFeature, WalletFeatureGuard } from '../config/wallet-feature.guard';
import { SparkFamilyGuard } from '../spark/spark-family.guard';
import { LightningAddressService } from './lightning-address.service';

export class ClaimLightningAddressDto {
  /** The username to claim; the service checks the rule (400 `LightningAddressInvalid`). */
  @IsDefined()
  username: unknown;
}

/**
 * `/v1/wallet/lightning-address` (feature `lightningAddress`, step L1 of docs/lightning-address.md). The spark family
 * comes first (403 `WalletFamilyDisabled`), then the feature (403 `WalletFeatureDisabled`), both before the session
 * check; then the session, then validation.
 */
@ApiTags('lightning-address')
@ApiBearerAuth()
@RequireWalletFeature('lightningAddress')
@UseGuards(SparkFamilyGuard, WalletFeatureGuard, SessionGuard)
@Controller('wallet/lightning-address')
export class LightningAddressController {
  constructor(private readonly addresses: LightningAddressService) {}

  @Get()
  get(@Req() request: AuthenticatedRequest) {
    return this.addresses.get(request.walletAccountId as string);
  }

  @Put()
  claim(@Req() request: AuthenticatedRequest, @Body() dto: ClaimLightningAddressDto) {
    return this.addresses.claim(request.walletAccountId as string, dto.username);
  }

  @Post('release')
  @HttpCode(204)
  async release(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.addresses.release(request.walletAccountId as string);
  }
}
