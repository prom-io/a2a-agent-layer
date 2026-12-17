import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Agent } from './entities/agent.entity';
import { IdentityService } from './identity.service';
import { IdentityController } from './identity.controller';
import { AgentHeartbeatService } from './agent-heartbeat.service';
import { CapabilityManifestService } from './capability-manifest.service';
import { CapabilityManifestController } from './capability-manifest.controller';
import { WebhooksModule } from '../webhooks/webhooks.module';

@Module({
  imports: [TypeOrmModule.forFeature([Agent]), WebhooksModule],
  controllers: [IdentityController, CapabilityManifestController],
  providers: [IdentityService, AgentHeartbeatService, CapabilityManifestService],
  exports: [IdentityService, AgentHeartbeatService],
})
export class IdentityModule {}
