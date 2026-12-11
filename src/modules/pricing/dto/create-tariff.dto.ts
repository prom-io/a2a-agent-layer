import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TariffType } from '../entities/tariff.entity';
import { MAX_TIERS, TIER_MODES, TierMode } from '../tiered-pricing';

const PRICE = /^\d{1,10}(\.\d{1,8})?$/;
const PRICE_MESSAGE = 'must be a decimal with at most 8 fractional digits';

export class PriceTierDto {
  @ApiProperty({ nullable: true, example: 1000, description: 'Inclusive bound; null on the last tier' })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(1)
  upTo!: number | null;

  @ApiProperty({ example: '0.002' })
  @IsString()
  @Matches(PRICE, { message: `unitPrice ${PRICE_MESSAGE}` })
  unitPrice!: string;
}

export class CreateTariffDto {
  @ApiProperty()
  @IsUUID()
  agentId!: string;

  @ApiProperty()
  @IsUUID()
  serviceId!: string;

  @ApiProperty({ enum: TariffType })
  @IsEnum(TariffType)
  type!: TariffType;

  @ApiPropertyOptional({
    example: '0.5',
    description: 'Unit price; defaults to the first tier price when tiers are given',
  })
  @ValidateIf((dto: CreateTariffDto) => dto.tiers === undefined || dto.basePrice !== undefined)
  @IsString()
  @Matches(PRICE, { message: `basePrice ${PRICE_MESSAGE}` })
  basePrice?: string;

  @ApiPropertyOptional({ example: '0.0001' })
  @IsOptional()
  @IsString()
  @Matches(PRICE, { message: `variablePrice ${PRICE_MESSAGE}` })
  variablePrice?: string;

  @ApiPropertyOptional({ default: 'PROM' })
  @IsOptional()
  @IsString()
  @MaxLength(16)
  currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  metadataUri?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(132)
  metadataHash?: string;

  @ApiPropertyOptional({ type: [PriceTierDto], description: 'Volume breakpoints, ascending' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_TIERS)
  @ValidateNested({ each: true })
  @Type(() => PriceTierDto)
  tiers?: PriceTierDto[];

  @ApiPropertyOptional({ enum: TIER_MODES, default: 'graduated' })
  @IsOptional()
  @IsIn(TIER_MODES)
  tierMode?: TierMode;
}

export class QuoteDto {
  @ApiProperty({ example: '25000', description: 'Units to price; integer, as a string or a number' })
  @Type(() => String)
  @Matches(/^\d{1,18}$/, { message: 'units must be a non-negative integer' })
  units!: string;
}
