import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SPARK_NETWORK_VARIABLE, SparkNetworkSetting, readSparkNetwork } from '../spark/spark-network';
import { parseEnvironment } from './environment';
import { RelyingPartyService } from './relying-party.service';
import { WalletConfigController } from './wallet-config.controller';
import { WalletFamilies, readWalletFamilies } from './wallet-families';
import { WalletFeatures, readWalletFeatures } from './wallet-features';
import { WalletLookups, readWalletLookups } from './wallet-lookups';

// Read once at boot. A missing or unknown ENVIRONMENT or an invalid switch stops the application.
export function createWalletFamilies(config: ConfigService): WalletFamilies {
  return new WalletFamilies(readWalletFamilies(parseEnvironment(config.get<string>('ENVIRONMENT'))));
}

export function createWalletLookups(config: ConfigService): WalletLookups {
  return new WalletLookups(readWalletLookups(parseEnvironment(config.get<string>('ENVIRONMENT'))));
}

export function createWalletFeatures(config: ConfigService): WalletFeatures {
  return new WalletFeatures(readWalletFeatures(parseEnvironment(config.get<string>('ENVIRONMENT'))));
}

// A connection setting, not a switch: the Spark network comes from SPARK_NETWORK (src/spark/spark-network.ts). An
// unknown value, or regtest on prd, stops the application.
export function createSparkNetworkSetting(config: ConfigService): SparkNetworkSetting {
  const environment = parseEnvironment(config.get<string>('ENVIRONMENT'));
  return new SparkNetworkSetting(
    readSparkNetwork({ [SPARK_NETWORK_VARIABLE]: config.get<unknown>(SPARK_NETWORK_VARIABLE) }, environment),
  );
}

@Module({
  controllers: [WalletConfigController],
  providers: [
    RelyingPartyService,
    { provide: SparkNetworkSetting, inject: [ConfigService], useFactory: createSparkNetworkSetting },
    { provide: WalletFamilies, inject: [ConfigService], useFactory: createWalletFamilies },
    { provide: WalletLookups, inject: [ConfigService], useFactory: createWalletLookups },
    { provide: WalletFeatures, inject: [ConfigService], useFactory: createWalletFeatures },
  ],
  exports: [RelyingPartyService, WalletFamilies, WalletLookups, WalletFeatures, SparkNetworkSetting],
})
export class WalletConfigModule {}
