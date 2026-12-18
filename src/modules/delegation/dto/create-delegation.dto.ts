import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DELEGATION_SCOPES, DelegationScope } from '../delegation-scopes';

export const DEFAULT_DELEGATION_TTL_SECONDS = 24 * 3600;
export const MAX_DELEGATION_TTL_SECONDS = 90 * 24 * 3600;

export class CreateDelegationDto {
  @ApiProperty({ enum: DELEGATION_SCOPES, isArray: true, example: ['a2a:invoke', 'catalog:read'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DELEGATION_SCOPES.length)
  @ArrayUnique()
  @IsIn(DELEGATION_SCOPES, { each: true })
  scopes!: DelegationScope[];

  @ApiPropertyOptional({
    default: DEFAULT_DELEGATION_TTL_SECONDS,
    maximum: MAX_DELEGATION_TTL_SECONDS,
    description: 'Lifetime of the key in seconds',
  })
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(MAX_DELEGATION_TTL_SECONDS)
  ttlSeconds?: number;

  @ApiPropertyOptional({ example: 'batch worker eu-1' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  label?: string;
}
