import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role } from '../../common/auth/roles.enum';
import { Agent, AgentStatus } from './entities/agent.entity';

export const DEFAULT_HEARTBEAT_STALE_AFTER_MS = 5 * 60 * 1000;

export interface HeartbeatCaller {
  did?: string;
  role?: string;
}

export interface HeartbeatAck {
  agentId: string;
  lastHeartbeatAt: string;
  /** Send the next heartbeat before this instant or the listings are suppressed. */
  staleAt: string;
  staleAfterMs: number;
}

export type Freshness = 'unknown' | 'fresh' | 'stale';

/**
 * Agents report liveness with a heartbeat. An agent that has sent one and
 * then stopped is "stale": its catalog listings are hidden from discovery
 * until it reports again. An agent that never sent one is "unknown" and stays
 * listed, so providers that predate heartbeats do not vanish from the catalog.
 */
@Injectable()
export class AgentHeartbeatService {
  readonly staleAfterMs: number;

  constructor(
    @InjectRepository(Agent)
    private readonly agents: Repository<Agent>,
    config: ConfigService,
  ) {
    this.staleAfterMs = config.get<number>('catalog.staleAfterMs', DEFAULT_HEARTBEAT_STALE_AFTER_MS);
  }

  /**
   * Records a heartbeat. An agent may only beat for itself (its token's DID
   * must be the agent's DID); operators, admins and internal services may
   * beat on behalf of any agent, e.g. from a health-checking sidecar.
   */
  async beat(agentId: string, caller: HeartbeatCaller, now = new Date()): Promise<HeartbeatAck> {
    const agent = await this.agents.findOneBy({ id: agentId });
    if (!agent) throw new NotFoundException(`Agent ${agentId} not found`);

    const privileged = [Role.OPERATOR, Role.ADMIN, Role.SERVICE].includes(caller.role as Role);
    if (!privileged && caller.did !== agent.agentDid) {
      throw new ForbiddenException('An agent can only send heartbeats for itself');
    }
    if (agent.status !== AgentStatus.ACTIVE) {
      throw new ConflictException(`Agent ${agentId} is inactive; reactivate it before heartbeats`);
    }

    // A targeted update: a heartbeat must never overwrite a concurrent
    // profile change with the copy of the agent it loaded.
    await this.agents.update({ id: agentId }, { lastHeartbeatAt: now });
    return {
      agentId,
      lastHeartbeatAt: now.toISOString(),
      staleAt: new Date(now.getTime() + this.staleAfterMs).toISOString(),
      staleAfterMs: this.staleAfterMs,
    };
  }

  /** Listings of agents whose last heartbeat is older than this are suppressed. */
  staleBefore(now = new Date()): Date {
    return new Date(now.getTime() - this.staleAfterMs);
  }

  freshness(lastHeartbeatAt: Date | null, now = new Date()): Freshness {
    if (!lastHeartbeatAt) return 'unknown';
    return lastHeartbeatAt.getTime() < this.staleBefore(now).getTime() ? 'stale' : 'fresh';
  }
}
