import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ClientKeyService } from '../common/client-key.service';
import { WalletConfigModule } from '../config/config.module';
import { WalletFeatureGuard } from '../config/wallet-feature.guard';
import { PasskeyModule } from '../passkey/passkey.module';
import { PaymentConfirmationController } from './payment-confirmation.controller';
import { PaymentConfirmationService } from './payment-confirmation.service';
import { PaymentConfirmationStore } from './payment-confirmation.store';

/**
 * "Passkey before every payment" (README, "Payment confirmation"), switched by the feature `paymentConfirmation`: the
 * setting of the account and its routes, and the check the payment routes of the Bitcoin and Spark modules run before
 * they store a signature (`PaymentConfirmationService.require`). Its routes read and write only the database of this
 * service (docs/architecture-rule.md).
 */
@Module({
  // PasskeyModule: the challenges and the verification of the assertions.
  imports: [AuthModule, WalletConfigModule, PasskeyModule],
  controllers: [PaymentConfirmationController],
  providers: [ClientKeyService, PaymentConfirmationStore, PaymentConfirmationService, WalletFeatureGuard],
  exports: [PaymentConfirmationService],
})
export class PaymentConfirmationModule {}
