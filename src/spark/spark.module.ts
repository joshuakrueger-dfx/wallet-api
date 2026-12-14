import { Module } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthModule } from '../auth/auth.module';
import { WalletConfigModule } from '../config/config.module';
import { DestinationModule } from '../destination/destination.module';
import { SparkFamilyGuard } from './spark-family.guard';
import { SparkController } from './spark.controller';
import { SparkService } from './spark.service';
import { SparkStore } from './spark.store';

@Module({
  // DestinationModule: its budget per account, which creating a send takes from (SparkController.createSend).
  imports: [AuthModule, WalletConfigModule, DestinationModule],
  controllers: [SparkController],
  providers: [
    SparkFamilyGuard,
    { provide: SparkStore, useFactory: (dataSource: DataSource) => new SparkStore(dataSource), inject: [DataSource] },
    { provide: SparkService, useFactory: (store: SparkStore) => new SparkService(store), inject: [SparkStore] },
  ],
})
export class SparkModule {}
