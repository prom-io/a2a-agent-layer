import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Agent } from '../identity/entities/agent.entity';
import { AgentDelegation } from './entities/agent-delegation.entity';
import { DelegationController } from './delegation.controller';
import { DelegationKeyGuard, DelegationScopeGuard } from './delegation.guards';
import { DelegationService } from './delegation.service';

@Module({
  imports: [TypeOrmModule.forFeature([AgentDelegation, Agent])],
  controllers: [DelegationController],
  providers: [DelegationService, DelegationKeyGuard, DelegationScopeGuard],
  exports: [DelegationService, DelegationKeyGuard, DelegationScopeGuard],
})
export class DelegationModule {}
