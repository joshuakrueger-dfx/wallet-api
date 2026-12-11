import { Module } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthModule } from '../auth/auth.module';
import { WalletConfigModule } from '../config/config.module';
import { SparkFamilyGuard } from './spark-family.guard';
import { SparkNetworkSetting } from './spark-network';
import { SparkController } from './spark.controller';
import { SparkService } from './spark.service';
import { SparkStore } from './spark.store';

@Module({
  imports: [AuthModule, WalletConfigModule],
  controllers: [SparkController],
  providers: [
    SparkFamilyGuard,
    { provide: SparkStore, useFactory: (dataSource: DataSource) => new SparkStore(dataSource), inject: [DataSource] },
    {
      provide: SparkService,
      useFactory: (store: SparkStore, setting: SparkNetworkSetting) => new SparkService(store, setting.network),
      inject: [SparkStore, SparkNetworkSetting],
    },
  ],
})
export class SparkModule {}
