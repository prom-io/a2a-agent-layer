import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { Role } from '../../common/auth/roles.enum';
import { AgentHeartbeatService, DEFAULT_HEARTBEAT_STALE_AFTER_MS } from './agent-heartbeat.service';
import { Agent, AgentStatus } from './entities/agent.entity';

const AGENT_ID = '11111111-1111-4111-8111-111111111111';

describe('AgentHeartbeatService', () => {
  let findOneBy: jest.Mock;
  let update: jest.Mock;
  let service: AgentHeartbeatService;
  const now = new Date('2026-11-30T12:00:00.000Z');

  const config = (staleAfterMs?: number) =>
    ({
      get: (key: string, fallback: unknown) =>
        key === 'catalog.staleAfterMs' && staleAfterMs !== undefined ? staleAfterMs : fallback,
    }) as ConfigService;

  beforeEach(() => {
    findOneBy = jest.fn(async () => ({
      id: AGENT_ID,
      agentDid: 'did:prom:worker',
      status: AgentStatus.ACTIVE,
    }));
    update = jest.fn(async () => ({ affected: 1 }));
    service = new AgentHeartbeatService(
      { findOneBy, update } as unknown as Repository<Agent>,
      config(60_000),
    );
  });

  it('lets an agent beat for itself and returns the next deadline', async () => {
    const ack = await service.beat(AGENT_ID, { did: 'did:prom:worker', role: Role.AGENT }, now);

    expect(update).toHaveBeenCalledWith({ id: AGENT_ID }, { lastHeartbeatAt: now });
    expect(ack).toEqual({
      agentId: AGENT_ID,
      lastHeartbeatAt: '2026-11-30T12:00:00.000Z',
      staleAt: '2026-11-30T12:01:00.000Z',
      staleAfterMs: 60_000,
    });
  });

  it('refuses a heartbeat for another agent', async () => {
    await expect(
      service.beat(AGENT_ID, { did: 'did:prom:impostor', role: Role.AGENT }, now),
    ).rejects.toThrow(ForbiddenException);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([Role.OPERATOR, Role.ADMIN, Role.SERVICE])('lets %s beat on behalf of an agent', async (role) => {
    await service.beat(AGENT_ID, { did: 'did:prom:sidecar', role }, now);

    expect(update).toHaveBeenCalled();
  });

  it('answers 404 for an unknown agent and 409 for an inactive one', async () => {
    findOneBy.mockResolvedValueOnce(null);
    await expect(service.beat(AGENT_ID, { role: Role.ADMIN })).rejects.toThrow(NotFoundException);

    findOneBy.mockResolvedValueOnce({ id: AGENT_ID, agentDid: 'x', status: AgentStatus.INACTIVE });
    await expect(service.beat(AGENT_ID, { role: Role.ADMIN })).rejects.toThrow(ConflictException);
  });

  it('classifies freshness against the threshold', () => {
    expect(service.freshness(null, now)).toBe('unknown');
    expect(service.freshness(new Date(now.getTime() - 59_000), now)).toBe('fresh');
    expect(service.freshness(new Date(now.getTime() - 61_000), now)).toBe('stale');
    expect(service.staleBefore(now)).toEqual(new Date('2026-11-30T11:59:00.000Z'));
  });

  it('defaults to five minutes', () => {
    const defaulted = new AgentHeartbeatService({} as Repository<Agent>, config());
    expect(defaulted.staleAfterMs).toBe(DEFAULT_HEARTBEAT_STALE_AFTER_MS);
  });
});
