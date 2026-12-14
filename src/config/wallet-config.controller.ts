import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { SPARK_NETWORKS, SparkNetwork, SparkNetworkSetting } from '../spark/spark-network';
import { WalletConfigResponse, WalletFamilies } from './wallet-families';
import { WalletFeature, WalletFeatures } from './wallet-features';

class WalletFamiliesDto {
  @ApiProperty({ description: 'Bitcoin on-chain', example: true })
  bitcoin: boolean;

  @ApiProperty({ description: 'Spark and Lightning', example: false })
  spark: boolean;

  @ApiProperty({ description: 'EVM chains', example: false })
  evm: boolean;
}

class WalletFeaturesDto {
  @ApiProperty({ description: 'Central registry of networks and assets (GET /v1/wallet/assets)', example: false })
  assetList: boolean;

  @ApiProperty({
    description:
      'Cancel an unconfirmed outgoing Bitcoin payment (POST /v1/wallet/bitcoin/:blockchain/outgoing/:txid/cancel)',
    example: false,
  })
  bitcoinCancel: boolean;

  @ApiProperty({
    description:
      'PDF receipt of a history entry and the CoinTracking export (/v1/wallet/history/:id/receipt, /v1/wallet/history/export/cointracking)',
    example: false,
  })
  businessReceipts: boolean;

  @ApiProperty({
    description: 'PDF receipt of a chain transaction (GET /v1/wallet/bitcoin/:blockchain/transactions/:txid/receipt)',
    example: false,
  })
  chainReceipts: boolean;

  @ApiProperty({
    description:
      'Bounds of a custom fee rate (custom of GET /v1/wallet/bitcoin/:blockchain/fees) and their check in prepare',
    example: false,
  })
  customFeeRate: boolean;

  @ApiProperty({
    description: 'DFX account link and merged history (/v1/wallet/dfx-link, /v1/wallet/history)',
    example: false,
  })
  dfxHistory: boolean;

  @ApiProperty({ description: 'EUR and CHF balances of the linked DFX account (GET /v1/wallet/fiat)', example: false })
  fiatBalances: boolean;

  @ApiProperty({
    description: 'Fiat values of sats and of a prepared payment (GET /v1/wallet/prices/btc/value, fiat of prepare)',
    example: false,
  })
  fiatValues: boolean;

  @ApiProperty({ description: 'BIP-32 derivation for a hardware wallet (bip32Derivation of prepare)', example: false })
  hardwareWallets: boolean;

  @ApiProperty({
    description: 'Revocation of the last active passkey needs confirmLast true (POST /v1/wallet/revoke/finish)',
    example: false,
  })
  lastPasskeyConfirmation: boolean;

  @ApiProperty({ description: 'Wallet seed of a passkey without PRF under a personal password', example: false })
  passwordWallet: boolean;

  @ApiProperty({
    description: 'Pre-computed portfolio value and its history (GET /v1/wallet/portfolio[/history])',
    example: false,
  })
  portfolioHistory: boolean;

  @ApiProperty({
    description:
      'Per-session secret for keeping the passkey wallet over a page reload (POST /v1/wallet/session/reload-secret)',
    example: false,
  })
  sessionReloadSecret: boolean;

  @ApiProperty({ description: 'DFX Ultra 2-of-3 multisig account (/v1/wallet/ultra/:blockchain/*)', example: false })
  ultra: boolean;

  @ApiProperty({
    description: 'Wallet list, watch-only and private-key wallets of the account (/v1/wallet/wallets)',
    example: false,
  })
  walletManagement: boolean;
}

export type WalletConfigAnswer = WalletConfigResponse & {
  features: Record<WalletFeature, boolean>;
  sparkNetwork: SparkNetwork;
  sparkLocalSsp?: SparkLocalSspDto;
  sparkLocalOperators?: SparkLocalOperatorsDto;
};

class SparkLocalSspDto {
  @ApiProperty({
    description: 'Identity public key of the SSP of the local Spark network, compressed, in lower-case hex',
    example: '02a0c5b7e0b4a3f1d2c9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6',
  })
  identityPublicKey: string;
}

class SparkLocalOperatorDto {
  @ApiProperty({ description: 'Index of the operator in the configuration of the local Spark network', example: 0 })
  id: number;

  @ApiProperty({
    description: 'FROST identifier of the operator: 32 bytes as 64 lower-case hex characters',
    example: '0000000000000000000000000000000000000000000000000000000000000001',
  })
  identifier: string;

  @ApiProperty({
    description: 'Identity public key of the operator, compressed, in lower-case hex',
    example: '03a0c5b7e0b4a3f1d2c9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6',
  })
  identityPublicKey: string;
}

class SparkLocalOperatorsDto {
  @ApiProperty({ description: 'Number of operators whose shares rebuild a secret', example: 2 })
  threshold: number;

  @ApiProperty({ type: [SparkLocalOperatorDto] })
  operators: SparkLocalOperatorDto[];
}

class WalletConfigDto implements WalletConfigAnswer {
  @ApiProperty({ type: WalletFamiliesDto })
  families: WalletFamiliesDto;

  @ApiProperty({ type: WalletFeaturesDto })
  features: WalletFeaturesDto;

  @ApiProperty({
    description:
      'The Spark network of this deployment: the device signer derives its keys for it and accepts only its ' +
      'addresses (spark1 or sparkrt1) and invoices (lnbc or lnbcrt). Present also while the spark family is off.',
    enum: SPARK_NETWORKS,
    example: 'mainnet',
  })
  sparkNetwork: SparkNetwork;

  @ApiPropertyOptional({
    type: SparkLocalSspDto,
    description:
      'Only in a local run (ENVIRONMENT loc) on a Spark network of its own: the SSP of that network. Absent in every ' +
      'deployed environment; a device accepts it only in a local build and keeps its pinned SSP otherwise.',
  })
  sparkLocalSsp?: SparkLocalSspDto;

  @ApiPropertyOptional({
    type: SparkLocalOperatorsDto,
    description:
      'Only in a local run (ENVIRONMENT loc) on a Spark network of its own: the signing operators of that network ' +
      'and their threshold. Absent in every deployed environment; a device accepts it only in a local build on ' +
      'regtest and keeps its pinned operators otherwise.',
  })
  sparkLocalOperators?: SparkLocalOperatorsDto;
}

@ApiTags('config')
@Controller('wallet/config')
export class WalletConfigController {
  constructor(
    private readonly families: WalletFamilies,
    private readonly features: WalletFeatures,
    private readonly spark: SparkNetworkSetting,
  ) {}

  // Public: the app shows exactly the families and features that are true here, and its Spark signer follows the
  // network named here.
  @Get()
  @ApiOkResponse({ type: WalletConfigDto })
  get(): WalletConfigAnswer {
    const localSsp = this.spark.localSspIdentityPublicKey;
    const localOperators = this.spark.localOperators;
    return {
      ...this.families.toResponse(),
      features: this.features.toResponse(),
      sparkNetwork: this.spark.network,
      ...(localSsp === undefined ? {} : { sparkLocalSsp: { identityPublicKey: localSsp } }),
      ...(localOperators === undefined ? {} : { sparkLocalOperators: localOperators }),
    };
  }
}
