import { HttpStatus, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { UsageRecord } from '../metering/entities/usage-record.entity';
import { WebhookEvent } from '../webhooks/webhook-events';
import { WebhooksService } from '../webhooks/webhooks.service';
import { QuotaMetric, UsageQuota } from './entities/usage-quota.entity';
import { QuotaExceededException } from './quota-exceeded.exception';
import { QuotasService, retryAfter } from './quotas.service';

const quota = (overrides: Partial<UsageQuota> = {}) =>
  ({
    id: 'q-1',
    consumerId: 'did:prom:consumer',
    providerId: null,
    metric: QuotaMetric.TOKENS,
    limit: '100',
    windowSeconds: 3600,
    active: true,
    ...overrides,
  }) as UsageQuota;

describe('QuotasService', () => {
  let qb: Record<string, jest.Mock>;
  let quotas: Record<string, jest.Mock>;
  let query: jest.Mock;
  let publish: jest.Mock;
  let service: QuotasService;

  const windowRow = (row: Partial<Record<'requests' | 'tokens' | 'bytes' | 'oldest', unknown>>) =>
    query.mockResolvedValueOnce([{ requests: '0', tokens: '0', bytes: '0', oldest: null, ...row }]);

  beforeEach(() => {
    qb = {};
    for (const method of ['where', 'andWhere', 'orderBy']) qb[method] = jest.fn().mockReturnValue(qb);
    qb.getMany = jest.fn(async () => [quota()]);
    quotas = {
      createQueryBuilder: jest.fn(() => qb),
      create: jest.fn((data) => data),
      save: jest.fn(async (row) => ({ id: 'q-new', ...row })),
      find: jest.fn(async () => []),
      delete: jest.fn(async () => ({ affected: 1 })),
    };
    query = jest.fn();
    publish = jest.fn();
    service = new QuotasService(
      quotas as unknown as Repository<UsageQuota>,
      { query } as unknown as Repository<UsageRecord>,
      { publish } as unknown as WebhooksService,
    );
  });

  describe('assertWithinQuota', () => {
    it('lets a call through while there is room', async () => {
      windowRow({ tokens: '60' });

      await expect(
        service.assertWithinQuota('did:prom:consumer', 'did:prom:provider', { tokens: 40 }),
      ).resolves.toBeUndefined();
    });

    it('rejects a call that would go over the limit with 429 and the details', async () => {
      windowRow({ tokens: '60', oldest: '125.4' });

      const error = await service
        .assertWithinQuota('did:prom:consumer', 'did:prom:provider', { tokens: 41 })
        .catch((e) => e);

      expect(error).toBeInstanceOf(QuotaExceededException);
      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.breach).toEqual({
        quotaId: 'q-1',
        metric: 'tokens',
        limit: '100',
        used: '60',
        requested: '41',
        windowSeconds: 3600,
        retryAfterSeconds: 126,
      });
      expect(error.retryAfterSeconds).toBe(126);
      expect(publish).toHaveBeenCalledWith(
        WebhookEvent.QUOTA_EXCEEDED,
        expect.objectContaining({ consumerId: 'did:prom:consumer', quotaId: 'q-1' }),
      );
    });

    it('does not measure quotas the call does not touch', async () => {
      qb.getMany.mockResolvedValue([quota({ metric: QuotaMetric.BYTES })]);

      await service.assertWithinQuota('did:prom:consumer', 'did:prom:provider', { requests: 1 });

      expect(query).not.toHaveBeenCalled();
    });

    it('treats a limit of zero as a block', async () => {
      qb.getMany.mockResolvedValue([quota({ metric: QuotaMetric.REQUESTS, limit: '0' })]);
      windowRow({});

      await expect(
        service.assertWithinQuota('did:prom:consumer', 'did:prom:p', { requests: 1 }),
      ).rejects.toThrow(QuotaExceededException);
    });

    it('checks every applicable quota and reports the first breach', async () => {
      qb.getMany.mockResolvedValue([
        quota({ id: 'roomy', metric: QuotaMetric.REQUESTS, limit: '10' }),
        quota({ id: 'tight', metric: QuotaMetric.TOKENS, limit: '5' }),
      ]);
      windowRow({ requests: '3' });
      windowRow({ tokens: '5' });

      const error = await service
        .assertWithinQuota('did:prom:consumer', 'did:prom:p', { requests: 1, tokens: 1 })
        .catch((e) => e);

      expect(error.breach.quotaId).toBe('tight');
    });
  });

  describe('measure', () => {
    it('sums the rolling window in the database, per provider when the quota says so', async () => {
      windowRow({ requests: '2', tokens: '9007199254740993', bytes: '10', oldest: '5' });

      const usage = await service.measure('did:prom:c', quota({ providerId: 'did:prom:p', windowSeconds: 60 }));

      expect(usage).toEqual({ requests: 2n, tokens: 9007199254740993n, bytes: 10n, oldestOffsetSeconds: 5 });
      const [sql, params] = query.mock.calls[0];
      expect(params).toEqual(['did:prom:c', 60, 'did:prom:p']);
      expect(sql).toContain('make_interval(secs => $2::int)');
      expect(sql).toContain('AND "agentId" = $3');
    });

    it('has no provider clause for quotas towards any provider', async () => {
      windowRow({});

      await service.measure('did:prom:c', quota());

      expect(query.mock.calls[0][0]).not.toContain('$3');
      expect(query.mock.calls[0][1]).toEqual(['did:prom:c', 3600]);
    });
  });

  describe('applicable', () => {
    it('includes defaults for every consumer and quotas towards the provider', async () => {
      await service.applicable('did:prom:c', 'did:prom:p');

      expect(qb.andWhere).toHaveBeenCalledWith('q.consumerId IN (:...consumers)', {
        consumers: ['did:prom:c', '*'],
      });
      expect(qb.andWhere).toHaveBeenCalledTimes(2);
    });

    it('only takes provider-agnostic quotas without a provider', async () => {
      await service.applicable('did:prom:c');

      expect(qb.andWhere).toHaveBeenLastCalledWith('q.providerId IS NULL');
    });
  });

  describe('status and management', () => {
    it('reports used and remaining room, never negative', async () => {
      qb.getMany.mockResolvedValue([quota({ limit: '50' })]);
      windowRow({ tokens: '80', oldest: '30' });

      const [status] = await service.status('did:prom:consumer');

      expect(status).toMatchObject({ used: '80', remaining: '0' });
      expect(Date.parse(status.nextReleaseAt as string)).toBeGreaterThan(Date.now() + 29_000);
    });

    it('creates a quota for any provider by default', async () => {
      const created = await service.create({
        consumerId: '*',
        metric: QuotaMetric.REQUESTS,
        limit: '1000',
        windowSeconds: 60,
      });

      expect(created).toMatchObject({ providerId: null, active: true, limit: '1000' });
    });

    it('answers 404 when removing an unknown quota', async () => {
      quotas.delete.mockResolvedValue({ affected: 0 });

      await expect(service.remove('nope')).rejects.toThrow(NotFoundException);
    });
  });

  it('waits at least a second before a retry', () => {
    expect(retryAfter({ oldestOffsetSeconds: null })).toBe(1);
    expect(retryAfter({ oldestOffsetSeconds: 0.2 })).toBe(1);
    expect(retryAfter({ oldestOffsetSeconds: 59.01 })).toBe(60);
  });
});
