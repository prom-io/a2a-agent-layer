import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Role } from '../../common/auth/roles.enum';
import { Roles } from '../../common/decorators/roles.decorator';
import { ParseDidPipe } from '../../common/pipes/parse-did.pipe';
import { CreateQuotaDto } from './dto/create-quota.dto';
import { UsageQuota } from './entities/usage-quota.entity';
import { QuotasService, QuotaStatus } from './quotas.service';

@ApiTags('quotas')
@Controller('quotas')
export class QuotasController {
  constructor(private readonly quotas: QuotasService) {}

  @Post()
  @Roles(Role.OPERATOR, Role.ADMIN)
  @ApiOperation({ summary: 'Limit what a consumer may use in a rolling window' })
  @ApiResponse({ status: 201, description: 'Quota created' })
  @ApiResponse({ status: 400, description: 'Invalid consumer, metric, limit or window' })
  async create(@Body() dto: CreateQuotaDto): Promise<UsageQuota> {
    return this.quotas.create(dto);
  }

  @Get()
  @Roles(Role.OPERATOR, Role.ADMIN, Role.SERVICE)
  @ApiOperation({ summary: 'List quotas, optionally of one consumer' })
  @ApiQuery({ name: 'consumerId', required: false })
  async list(@Query('consumerId') consumerId?: string): Promise<UsageQuota[]> {
    return this.quotas.list(consumerId);
  }

  @Get('status/:consumerId')
  @ApiOperation({ summary: 'Usage and remaining room of every quota that applies to a consumer' })
  @ApiParam({ name: 'consumerId', description: 'Consumer DID' })
  @ApiQuery({ name: 'providerId', required: false, description: 'Include quotas towards this provider' })
  async status(
    @Param('consumerId', ParseDidPipe) consumer: { did: string },
    @Query('providerId') providerId?: string,
  ): Promise<QuotaStatus[]> {
    return this.quotas.status(consumer.did, providerId || undefined);
  }

  @Delete(':id')
  @HttpCode(204)
  @Roles(Role.OPERATOR, Role.ADMIN)
  @ApiOperation({ summary: 'Remove a quota' })
  @ApiResponse({ status: 404, description: 'Quota not found' })
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.quotas.remove(id);
  }
}
