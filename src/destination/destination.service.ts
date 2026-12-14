import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { chainNetwork } from '../bitcoin/chain/chain-networks';
import { WalletFamilies } from '../config/wallet-families';
import { DestinationAnswer, classifyDestination } from './destination';
import { DEFAULT_DESTINATION_BLOCKCHAIN } from './destination.dto';

/**
 * `POST /v1/wallet/destination` (README.md, "Destination"): decodes the text it is given and reads the family switches.
 * It reaches nothing, not even the database: a lookup (LNURL, Lightning address) is refused, never carried out
 * (docs/architecture-rule.md).
 */
@Injectable()
export class DestinationService {
  constructor(
    private readonly families: WalletFamilies,
    private readonly config: ConfigService,
  ) {}

  /**
   * Classifies `input`. `blockchain` names the Bitcoin network the wallet pays on, as in the path of the Bitcoin
   * routes; an id they do not answer for is 404 `EsploraNotConfigured`, their code.
   */
  classify(
    input: string,
    blockchain: string = DEFAULT_DESTINATION_BLOCKCHAIN,
    now: number = Date.now(),
  ): DestinationAnswer {
    const network = chainNetwork(this.config.get<string>('ENVIRONMENT'), blockchain);
    return classifyDestination(input, {
      families: { bitcoin: this.families.isEnabled('bitcoin'), spark: this.families.isEnabled('spark') },
      network,
      now,
    });
  }
}
