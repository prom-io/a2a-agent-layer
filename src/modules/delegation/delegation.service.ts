import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { Repository } from 'typeorm';
import { Role } from '../../common/auth/roles.enum';
import { Agent, AgentStatus } from '../identity/entities/agent.entity';
import { DelegatedUser, DelegationScope } from './delegation-scopes';
import { CreateDelegationDto, DEFAULT_DELEGATION_TTL_SECONDS } from './dto/create-delegation.dto';
import { AgentDelegation } from './entities/agent-delegation.entity';

export const DELEGATION_KEY_PREFIX = 'pdk_';
const KEY_PATTERN = /^pdk_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;
/** lastUsedAt is bookkeeping; writing it on every request would double the writes. */
const LAST_USED_RESOLUTION_MS = 60_000;
/** Live keys an agent may hold at once. */
export const MAX_ACTIVE_DELEGATIONS = 50;

export interface DelegationCaller {
  userId?: string;
  did?: string;
  role?: string;
}

export type DelegationView = Omit<AgentDelegation, 'keyHash'> & { active: boolean };

export interface IssuedDelegation extends DelegationView {
  /** The sub-key itself. Shown once; only its hash is stored. */
  key: string;
}

const hashKey = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex');

@Injectable()
export class DelegationService {
  private readonly logger = new Logger(DelegationService.name);

  constructor(
    @InjectRepository(AgentDelegation)
    private readonly delegations: Repository<AgentDelegation>,
    @InjectRepository(Agent)
    private readonly agents: Repository<Agent>,
  ) {}

  async issue(
    agentId: string,
    dto: CreateDelegationDto,
    caller: DelegationCaller,
    now = new Date(),
  ): Promise<IssuedDelegation> {
    const agent = await this.ownedAgent(agentId, caller);
    if (agent.status !== AgentStatus.ACTIVE) {
      throw new ConflictException(`Agent ${agentId} is inactive and cannot delegate`);
    }
    const live = await this.delegations
      .createQueryBuilder('d')
      .where('d.agentId = :agentId', { agentId })
      .andWhere('d.revokedAt IS NULL')
      .andWhere('d.expiresAt > :now', { now })
      .getCount();
    if (live >= MAX_ACTIVE_DELEGATIONS) {
      throw new ConflictException(`At most ${MAX_ACTIVE_DELEGATIONS} live delegations per agent`);
    }

    const prefix = randomBytes(6).toString('hex');
    const key = `${DELEGATION_KEY_PREFIX}${prefix}_${randomBytes(32).toString('base64url')}`;
    const saved = await this.delegations.save(
      this.delegations.create({
        agentId,
        agentDid: agent.agentDid,
        keyPrefix: prefix,
        keyHash: hashKey(key),
        scopes: [...new Set(dto.scopes)],
        label: dto.label ?? null,
        createdBy: caller.userId ?? 'unknown',
        expiresAt: new Date(now.getTime() + (dto.ttlSeconds ?? DEFAULT_DELEGATION_TTL_SECONDS) * 1000),
        revokedAt: null,
        lastUsedAt: null,
      }),
    );
    this.logger.log(`Delegation ${saved.id} issued for ${agent.agentDid}: ${saved.scopes.join(',')}`);
    return { ...this.view(saved, now), key };
  }

  async list(agentId: string, caller: DelegationCaller, now = new Date()): Promise<DelegationView[]> {
    await this.ownedAgent(agentId, caller);
    const rows = await this.delegations.find({ where: { agentId }, order: { createdAt: 'DESC' } });
    return rows.map((row) => this.view(row, now));
  }

  /** Revoking twice is fine; the first revocation time is kept. */
  async revoke(
    agentId: string,
    delegationId: string,
    caller: DelegationCaller,
    now = new Date(),
  ): Promise<DelegationView> {
    await this.ownedAgent(agentId, caller);
    const row = await this.delegations.findOne({ where: { id: delegationId, agentId } });
    if (!row) throw new NotFoundException(`Delegation ${delegationId} not found`);
    if (!row.revokedAt) {
      row.revokedAt = now;
      await this.delegations.update({ id: row.id }, { revokedAt: now });
    }
    return this.view(row, now);
  }

  /**
   * Resolves a presented sub-key to the identity it acts as, or null when it
   * is malformed, unknown, expired, revoked, or its agent was deactivated.
   * The hash comparison is constant-time.
   */
  async authenticate(presented: string, now = new Date()): Promise<DelegatedUser | null> {
    const match = KEY_PATTERN.exec(presented.trim());
    if (!match) return null;

    const row = await this.delegations
      .createQueryBuilder('d')
      .addSelect('d.keyHash')
      .innerJoin(Agent, 'a', 'a.id = d.agentId')
      .where('d.keyPrefix = :prefix', { prefix: match[1] })
      .andWhere('a.status = :status', { status: AgentStatus.ACTIVE })
      .getOne();
    if (!row) return null;

    const expected = Buffer.from(row.keyHash, 'hex');
    const given = Buffer.from(hashKey(presented.trim()), 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    if (row.revokedAt || row.expiresAt.getTime() <= now.getTime()) return null;

    if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
      await this.delegations.update({ id: row.id }, { lastUsedAt: now }).catch(() => undefined);
    }
    return {
      userId: `delegation:${row.id}`,
      did: row.agentDid,
      role: Role.AGENT,
      delegationId: row.id,
      agentId: row.agentId,
      scopes: row.scopes as DelegationScope[],
    };
  }

  /** The agent itself, or an operator or admin, manages its delegations. */
  private async ownedAgent(agentId: string, caller: DelegationCaller): Promise<Agent> {
    const agent = await this.agents.findOneBy({ id: agentId });
    if (!agent) throw new NotFoundException(`Agent ${agentId} not found`);
    const privileged = caller.role === Role.OPERATOR || caller.role === Role.ADMIN;
    if (!privileged && caller.did !== agent.agentDid) {
      throw new ForbiddenException('Only the agent itself or an operator manages its delegations');
    }
    return agent;
  }

  private view(row: AgentDelegation, now: Date): DelegationView {
    const { keyHash: _hash, ...rest } = row;
    return { ...rest, active: !row.revokedAt && row.expiresAt.getTime() > now.getTime() };
  }
}
