import {
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { createHash } from 'crypto';
import { Repository } from 'typeorm';
import { Role } from '../../common/auth/roles.enum';
import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { Agent, AgentStatus } from '../identity/entities/agent.entity';
import { DelegatedUser, DelegationScope, REQUIRED_SCOPE_KEY } from './delegation-scopes';
import { DelegationKeyGuard, DelegationScopeGuard } from './delegation.guards';
import { DelegationService, MAX_ACTIVE_DELEGATIONS } from './delegation.service';
import { AgentDelegation } from './entities/agent-delegation.entity';

const AGENT_ID = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-18T10:00:00.000Z');
const owner = { userId: 'worker-owner', did: 'did:prom:worker', role: Role.AGENT };

describe('DelegationService', () => {
  let rows: AgentDelegation[];
  let delegations: Record<string, jest.Mock>;
  let agents: Record<string, jest.Mock>;
  let qb: Record<string, jest.Mock>;
  let service: DelegationService;

  beforeEach(() => {
    rows = [];
    qb = {};
    for (const method of ['where', 'andWhere', 'addSelect', 'innerJoin']) qb[method] = jest.fn().mockReturnValue(qb);
    qb.getCount = jest.fn(async () => 0);
    qb.getOne = jest.fn(async () => null);
    delegations = {
      createQueryBuilder: jest.fn(() => qb),
      create: jest.fn((data) => data),
      save: jest.fn(async (row) => {
        const saved = { id: `del-${rows.length + 1}`, createdAt: NOW, ...row };
        rows.push(saved);
        return saved;
      }),
      find: jest.fn(async () => rows),
      findOne: jest.fn(async ({ where }) => rows.find((r) => r.id === where.id && r.agentId === where.agentId) ?? null),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    agents = {
      findOneBy: jest.fn(async () => ({ id: AGENT_ID, agentDid: 'did:prom:worker', status: AgentStatus.ACTIVE })),
    };
    service = new DelegationService(
      delegations as unknown as Repository<AgentDelegation>,
      agents as unknown as Repository<Agent>,
    );
  });

  describe('issue', () => {
    it('returns the key once and stores only its hash', async () => {
      const issued = await service.issue(
        AGENT_ID,
        { scopes: [DelegationScope.A2A_INVOKE, DelegationScope.CATALOG_READ], ttlSeconds: 3600, label: 'worker' },
        owner,
        NOW,
      );

      expect(issued.key).toMatch(/^pdk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
      expect(issued.key.slice(4, 16)).toBe(issued.keyPrefix);
      expect(issued).not.toHaveProperty('keyHash');
      expect(issued).toMatchObject({
        agentDid: 'did:prom:worker',
        scopes: ['a2a:invoke', 'catalog:read'],
        label: 'worker',
        createdBy: 'worker-owner',
        expiresAt: new Date('2026-12-18T11:00:00.000Z'),
        active: true,
      });
      expect(rows[0].keyHash).toBe(createHash('sha256').update(issued.key).digest('hex'));
    });

    it('defaults to a one-day lifetime', async () => {
      const issued = await service.issue(AGENT_ID, { scopes: [DelegationScope.HEARTBEAT] }, owner, NOW);

      expect(issued.expiresAt).toEqual(new Date('2026-12-19T10:00:00.000Z'));
    });

    it('lets operators delegate for any agent but not other agents', async () => {
      await expect(
        service.issue(AGENT_ID, { scopes: [DelegationScope.HEARTBEAT] }, { role: Role.OPERATOR, userId: 'ops' }),
      ).resolves.toBeDefined();
      await expect(
        service.issue(AGENT_ID, { scopes: [DelegationScope.HEARTBEAT] }, { ...owner, did: 'did:prom:other' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('refuses inactive agents and too many live keys', async () => {
      agents.findOneBy.mockResolvedValueOnce({ id: AGENT_ID, agentDid: 'did:prom:worker', status: AgentStatus.INACTIVE });
      await expect(service.issue(AGENT_ID, { scopes: [DelegationScope.HEARTBEAT] }, owner)).rejects.toThrow(
        ConflictException,
      );

      qb.getCount.mockResolvedValueOnce(MAX_ACTIVE_DELEGATIONS);
      await expect(service.issue(AGENT_ID, { scopes: [DelegationScope.HEARTBEAT] }, owner)).rejects.toThrow(
        'live delegations',
      );
    });

    it('answers 404 for an unknown agent', async () => {
      agents.findOneBy.mockResolvedValue(null);
      await expect(service.list(AGENT_ID, owner)).rejects.toThrow(NotFoundException);
    });
  });

  describe('authenticate', () => {
    let key: string;

    beforeEach(async () => {
      key = (await service.issue(AGENT_ID, { scopes: [DelegationScope.A2A_INVOKE] }, owner, NOW)).key;
      qb.getOne.mockImplementation(async () => ({ ...rows[0] }));
    });

    it('resolves a valid key to the agent it acts as', async () => {
      const user = await service.authenticate(key, new Date(NOW.getTime() + 1000));

      expect(user).toEqual({
        userId: 'delegation:del-1',
        did: 'did:prom:worker',
        role: Role.AGENT,
        delegationId: 'del-1',
        agentId: AGENT_ID,
        scopes: ['a2a:invoke'],
      });
      expect(qb.where).toHaveBeenCalledWith('d.keyPrefix = :prefix', { prefix: key.slice(4, 16) });
      expect(qb.andWhere).toHaveBeenCalledWith('a.status = :status', { status: AgentStatus.ACTIVE });
    });

    it('rejects a key whose secret part was changed', async () => {
      const forged = `${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`;
      await expect(service.authenticate(forged, NOW)).resolves.toBeNull();
    });

    it('rejects expired and revoked keys', async () => {
      await expect(service.authenticate(key, new Date('2026-12-19T10:00:00.000Z'))).resolves.toBeNull();

      await service.revoke(AGENT_ID, 'del-1', owner, NOW);
      rows[0].revokedAt = NOW;
      await expect(service.authenticate(key, NOW)).resolves.toBeNull();
    });

    it.each(['', 'pdk_short', 'Bearer pdk_x', `pdk_${'g'.repeat(12)}_${'a'.repeat(43)}`])(
      'rejects the malformed key %p without a lookup',
      async (bad) => {
        await expect(service.authenticate(bad)).resolves.toBeNull();
        expect(qb.getOne).not.toHaveBeenCalled();
      },
    );

    it('records use at most once a minute', async () => {
      await service.authenticate(key, NOW);
      rows[0].lastUsedAt = NOW;
      await service.authenticate(key, new Date(NOW.getTime() + 30_000));

      expect(delegations.update).toHaveBeenCalledTimes(1);
    });
  });

  it('revokes idempotently and lists without hashes', async () => {
    await service.issue(AGENT_ID, { scopes: [DelegationScope.A2A_INVOKE] }, owner, NOW);

    const first = await service.revoke(AGENT_ID, 'del-1', owner, NOW);
    rows[0].revokedAt = NOW;
    const again = await service.revoke(AGENT_ID, 'del-1', owner, new Date(NOW.getTime() + 5000));
    const listed = await service.list(AGENT_ID, owner, NOW);

    expect(first.active).toBe(false);
    expect(again.revokedAt).toEqual(NOW);
    expect(delegations.update).toHaveBeenCalledTimes(1);
    expect(listed[0]).not.toHaveProperty('keyHash');
    await expect(service.revoke(AGENT_ID, 'nope', owner)).rejects.toThrow(NotFoundException);
  });
});

describe('delegation guards', () => {
  const contextFor = (request: Record<string, unknown>) =>
    ({
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => undefined,
      getClass: () => undefined,
    }) as unknown as ExecutionContext;

  const delegated: DelegatedUser = {
    userId: 'delegation:d-1',
    did: 'did:prom:worker',
    role: Role.AGENT,
    delegationId: 'd-1',
    agentId: AGENT_ID,
    scopes: [DelegationScope.A2A_INVOKE],
  };

  describe('DelegationKeyGuard', () => {
    const config = { get: (_: string, fallback: unknown) => fallback } as ConfigService;

    it('ignores requests without the header', async () => {
      const authenticate = jest.fn();
      const guard = new DelegationKeyGuard({ authenticate } as never, config);

      await expect(guard.canActivate(contextFor({ headers: {} }))).resolves.toBe(true);
      expect(authenticate).not.toHaveBeenCalled();
    });

    it('authenticates a valid key and marks the request', async () => {
      const guard = new DelegationKeyGuard({ authenticate: async () => delegated } as never, config);
      const request: Record<string, unknown> = { headers: { 'x-delegation-key': 'pdk_x' } };

      await guard.canActivate(contextFor(request));

      expect(request.user).toBe(delegated);
      expect(request.delegated).toBe(true);
    });

    it('answers 401 for a bad key instead of falling through', async () => {
      const guard = new DelegationKeyGuard({ authenticate: async () => null } as never, config);

      await expect(guard.canActivate(contextFor({ headers: { 'x-delegation-key': 'pdk_bad' } }))).rejects.toThrow(
        UnauthorizedException,
      );
      await expect(guard.canActivate(contextFor({ headers: { 'x-delegation-key': '' } }))).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('DelegationScopeGuard', () => {
    const guardWith = (metadata: Record<string, unknown>) =>
      new DelegationScopeGuard({
        getAllAndOverride: (key: string) => metadata[key],
      } as unknown as Reflector);

    it('leaves ordinary callers to the role checks', () => {
      expect(guardWith({}).canActivate(contextFor({ user: { role: Role.AGENT } }))).toBe(true);
    });

    it('lets a sub-key call an endpoint requiring a scope it holds', () => {
      const guard = guardWith({ [REQUIRED_SCOPE_KEY]: DelegationScope.A2A_INVOKE });
      expect(guard.canActivate(contextFor({ delegated: true, user: delegated }))).toBe(true);
    });

    it('refuses a scope the key does not hold', () => {
      const guard = guardWith({ [REQUIRED_SCOPE_KEY]: DelegationScope.USAGE_WRITE });
      expect(() => guard.canActivate(contextFor({ delegated: true, user: delegated }))).toThrow(
        'lacks the usage:write scope',
      );
    });

    it('closes endpoints without a scope to sub-keys, except public ones', () => {
      expect(() => guardWith({}).canActivate(contextFor({ delegated: true, user: delegated }))).toThrow(
        ForbiddenException,
      );
      expect(guardWith({ [IS_PUBLIC_KEY]: true }).canActivate(contextFor({ delegated: true, user: delegated }))).toBe(
        true,
      );
    });
  });
});
