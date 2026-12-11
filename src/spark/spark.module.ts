import { Module } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthModule } from '../auth/auth.module';
import { WalletConfigModule } from '../config/config.module';
import { PaymentConfirmationModule } from '../payment-confirmation/payment-confirmation.module';
import { SparkFamilyGuard } from './spark-family.guard';
import { SparkController } from './spark.controller';
import { SparkService } from './spark.service';
import { SparkStore } from './spark.store';

@Module({
  // PaymentConfirmationModule: the passkey assertion a send's signature needs while the account asks for one.
  imports: [AuthModule, WalletConfigModule, PaymentConfirmationModule],
  controllers: [SparkController],
  providers: [
    SparkFamilyGuard,
    { provide: SparkStore, useFactory: (dataSource: DataSource) => new SparkStore(dataSource), inject: [DataSource] },
    { provide: SparkService, useFactory: (store: SparkStore) => new SparkService(store), inject: [SparkStore] },
  ],
})
export class SparkModule {}
