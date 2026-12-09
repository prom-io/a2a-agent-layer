import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsageRecord } from '../metering/entities/usage-record.entity';
import { WebhooksModule } from '../webhooks/webhooks.module';
import { UsageQuota } from './entities/usage-quota.entity';
import { QuotasController } from './quotas.controller';
import { QuotasService } from './quotas.service';

@Module({
  imports: [TypeOrmModule.forFeature([UsageQuota, UsageRecord]), WebhooksModule],
  controllers: [QuotasController],
  providers: [QuotasService],
  exports: [QuotasService],
})
export class QuotasModule {}
