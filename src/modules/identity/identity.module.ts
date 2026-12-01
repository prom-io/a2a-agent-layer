import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Agent } from './entities/agent.entity';
import { IdentityService } from './identity.service';
import { IdentityController } from './identity.controller';
import { AgentHeartbeatService } from './agent-heartbeat.service';
import { WebhooksModule } from '../webhooks/webhooks.module';

@Module({
  imports: [TypeOrmModule.forFeature([Agent]), WebhooksModule],
  controllers: [IdentityController],
  providers: [IdentityService, AgentHeartbeatService],
  exports: [IdentityService, AgentHeartbeatService],
})
export class IdentityModule {}
