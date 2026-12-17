import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { WalletConfigModule } from '../config/config.module';
import { WalletFeatureGuard } from '../config/wallet-feature.guard';
import { SparkFamilyGuard } from '../spark/spark-family.guard';
import { LightningAddressController } from './lightning-address.controller';
import { LightningAddressService } from './lightning-address.service';
import { LightningAddressStore } from './lightning-address.store';
import { LnurlPayController } from './lnurl-pay.controller';

@Module({
  imports: [AuthModule, WalletConfigModule],
  controllers: [LightningAddressController, LnurlPayController],
  providers: [SparkFamilyGuard, WalletFeatureGuard, LightningAddressService, LightningAddressStore],
})
export class LightningAddressModule {}
