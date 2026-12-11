import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

/** The longest text a QR code, a paste or a manual entry may be. */
export const MAX_DESTINATION_INPUT_LENGTH = 2048;
/** The Bitcoin network a Bitcoin address is read for when the request names none. */
export const DEFAULT_DESTINATION_BLOCKCHAIN = 'Bitcoin';

export class DestinationRequestDto {
  @ApiProperty({
    description:
      'The raw text of a QR code, a paste or a manual entry: a BOLT11 invoice, a Spark address, a Bitcoin address, or a BIP-21 URI.',
    minLength: 1,
    maxLength: MAX_DESTINATION_INPUT_LENGTH,
  })
  @IsString()
  @Length(1, MAX_DESTINATION_INPUT_LENGTH)
  @Matches(/\S/)
  input: string;

  @ApiPropertyOptional({
    description:
      'The blockchain id of the Bitcoin routes the wallet pays on; a Bitcoin address of another network answers `DestinationOtherNetwork`.',
    default: DEFAULT_DESTINATION_BLOCKCHAIN,
    example: DEFAULT_DESTINATION_BLOCKCHAIN,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  blockchain?: string;
}

export class DestinationDto {
  @ApiProperty({ enum: ['bolt11', 'sparkAddress', 'bitcoinAddress'] })
  kind: string;

  @ApiProperty({ enum: ['spark', 'bitcoin'], description: 'The wallet family that pays the destination.' })
  family: string;

  @ApiProperty({ description: 'The destination as the send routes take it.' })
  normalized: string;

  @ApiPropertyOptional({ description: 'For a Bitcoin address: the blockchain id of the Bitcoin routes.' })
  blockchain?: string;

  @ApiPropertyOptional({ description: 'The amount the destination asks for, in sats.' })
  amountSats?: number;

  @ApiPropertyOptional({ description: 'For an invoice: when it expires, ISO 8601.' })
  expiresAt?: string;
}
