import { IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsDid } from '../../../common/validators/field.validators';
import { QuotaMetric } from '../entities/usage-quota.entity';

/** 31 days: a rolling window longer than a month is a billing question, not a quota. */
export const MAX_QUOTA_WINDOW_SECONDS = 31 * 24 * 3600;

export class CreateQuotaDto {
  @ApiProperty({ example: 'did:prom:consumer-1', description: 'Consumer DID, or * for every consumer' })
  @IsString()
  @Matches(/^(\*|did:[a-z0-9]+:[a-zA-Z0-9._%-]+)$/, {
    message: 'consumerId must be a DID or *',
  })
  consumerId!: string;

  @ApiPropertyOptional({ example: 'did:prom:provider-1', description: 'Only usage towards this provider' })
  @IsOptional()
  @IsDid()
  providerId?: string;

  @ApiProperty({ enum: QuotaMetric })
  @IsEnum(QuotaMetric)
  metric!: QuotaMetric;

  @ApiProperty({ example: '10000', description: 'Integer ceiling, as a string or a number' })
  @Transform(({ value }) => (typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value))
  @Matches(/^\d{1,18}$/, { message: 'limit must be a non-negative integer' })
  limit!: string;

  @ApiProperty({ example: 3600, maximum: MAX_QUOTA_WINDOW_SECONDS })
  @IsInt()
  @Min(1)
  @Max(MAX_QUOTA_WINDOW_SECONDS)
  windowSeconds!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(256)
  description?: string;
}
