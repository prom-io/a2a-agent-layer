import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LessThanOrEqual, Repository } from 'typeorm';
import { WebhookDelivery, WebhookDeliveryStatus } from './entities/webhook-delivery.entity';
import { WebhookSubscription } from './entities/webhook-subscription.entity';
import { WebhookEvent } from './webhook-events';
import { WebhookRetryService } from './webhook-retry.service';
import { WebhookTransport } from './webhook-transport';
import { WebhooksService } from './webhooks.service';

const config = (values: Record<string, unknown> = {}) =>
  ({ get: (key: string, fallback?: unknown) => (key in values ? values[key] : fallback) }) as ConfigService;

const NOW = new Date('2026-12-04T09:00:00.000Z');

describe('webhook retries', () => {
  let subscriptions: Record<string, jest.Mock>;
  let deliveries: Record<string, jest.Mock>;
  let post: jest.Mock;
  let service: WebhooksService;
  let subscription: WebhookSubscription;

  const delivery = (overrides: Partial<WebhookDelivery> = {}) =>
    ({
      id: 'del-1',
      subscriptionId: 'sub-1',
      event: WebhookEvent.USAGE_RECORDED,
      payload: {},
      status: WebhookDeliveryStatus.PENDING,
      attempts: 0,
      responseStatus: null,
      lastError: null,
      nextAttemptAt: null,
      createdAt: NOW,
      deliveredAt: null,
      ...overrides,
    }) as WebhookDelivery;

  beforeEach(() => {
    subscription = {
      id: 'sub-1',
      owner: 'op',
      url: 'https://hooks.example.com',
      events: [WebhookEvent.USAGE_RECORDED],
      secret: 'e'.repeat(64),
      active: true,
    } as WebhookSubscription;
    subscriptions = {
      findOne: jest.fn(async () => subscription),
      save: jest.fn(async (row) => row),
    };
    deliveries = {
      save: jest.fn(async (row) => row),
      find: jest.fn(async () => []),
      findOne: jest.fn(),
    };
    post = jest.fn(async () => ({ status: 503 }));
    service = new WebhooksService(
      subscriptions as unknown as Repository<WebhookSubscription>,
      deliveries as unknown as Repository<WebhookDelivery>,
      { post } as unknown as WebhookTransport,
      config({
        'webhooks.retry.maxAttempts': 4,
        'webhooks.retry.baseDelayMs': 1_000,
        'webhooks.retry.maxDelayMs': 5_000,
        'webhooks.retry.jitterPercent': 0,
      }),
    );
  });

  describe('backoff', () => {
    it('doubles from the base delay and stops at the cap', () => {
      expect([1, 2, 3, 4, 5, 40].map((n) => service.backoffMs(n))).toEqual([
        1_000, 2_000, 4_000, 5_000, 5_000, 5_000,
      ]);
    });

    it('only ever shortens a delay by the jitter share', () => {
      const jittery = new WebhooksService(
        subscriptions as unknown as Repository<WebhookSubscription>,
        deliveries as unknown as Repository<WebhookDelivery>,
        { post } as unknown as WebhookTransport,
        config({ 'webhooks.retry.baseDelayMs': 1_000, 'webhooks.retry.jitterPercent': 20 }),
      );

      expect(jittery.backoffMs(1, () => 0)).toBe(1_000);
      expect(jittery.backoffMs(1, () => 0.999999)).toBe(801);
      expect(jittery.backoffMs(2, () => 0.5)).toBe(1_800);
    });
  });

  describe('attempt outcomes', () => {
    it('schedules the next attempt after a failure', async () => {
      const result = await service.deliver(delivery(), subscription, NOW);

      expect(result).toMatchObject({
        status: WebhookDeliveryStatus.FAILED,
        attempts: 1,
        nextAttemptAt: new Date(NOW.getTime() + 1_000),
      });
    });

    it('gives up after the last attempt', async () => {
      const result = await service.deliver(delivery({ attempts: 3 }), subscription, NOW);

      expect(result).toMatchObject({ status: WebhookDeliveryStatus.EXHAUSTED, attempts: 4, nextAttemptAt: null });
    });

    it('pauses the subscription when the endpoint answers 410 Gone', async () => {
      post.mockResolvedValue({ status: 410 });

      const result = await service.deliver(delivery(), subscription, NOW);

      expect(result.status).toBe(WebhookDeliveryStatus.EXHAUSTED);
      expect(subscriptions.save).toHaveBeenCalledWith(expect.objectContaining({ active: false }));
    });

    it('clears the schedule once delivered', async () => {
      post.mockResolvedValue({ status: 200 });

      const result = await service.deliver(
        delivery({ status: WebhookDeliveryStatus.FAILED, attempts: 2, nextAttemptAt: NOW }),
        subscription,
        NOW,
      );

      expect(result).toMatchObject({ status: WebhookDeliveryStatus.DELIVERED, nextAttemptAt: null, attempts: 3 });
    });
  });

  describe('queue', () => {
    it('asks for failed deliveries that are due, oldest first', async () => {
      await service.findDueDeliveries(NOW, 25);

      expect(deliveries.find).toHaveBeenCalledWith({
        where: { status: WebhookDeliveryStatus.FAILED, nextAttemptAt: LessThanOrEqual(NOW) },
        order: { nextAttemptAt: 'ASC' },
        take: 25,
      });
    });

    it('exhausts a delivery whose subscription was paused or removed', async () => {
      subscriptions.findOne.mockResolvedValueOnce(null);

      const result = await service.redeliver(delivery({ status: WebhookDeliveryStatus.FAILED }), NOW);

      expect(result).toMatchObject({
        status: WebhookDeliveryStatus.EXHAUSTED,
        lastError: 'subscription is no longer active',
      });
      expect(post).not.toHaveBeenCalled();
    });
  });

  describe('manual replay', () => {
    it('sends an exhausted delivery again with a fresh budget and resumes the subscription', async () => {
      subscription.active = false;
      deliveries.findOne.mockResolvedValue(
        delivery({ status: WebhookDeliveryStatus.EXHAUSTED, attempts: 4 }),
      );
      post.mockResolvedValue({ status: 202 });

      const result = await service.replay('sub-1', 'del-1', 'op', NOW);

      expect(result).toMatchObject({ status: WebhookDeliveryStatus.DELIVERED, attempts: 1 });
      expect(subscriptions.save).toHaveBeenCalledWith(expect.objectContaining({ active: true }));
    });

    it('refuses to replay a delivered event', async () => {
      deliveries.findOne.mockResolvedValue(delivery({ status: WebhookDeliveryStatus.DELIVERED }));

      await expect(service.replay('sub-1', 'del-1', 'op')).rejects.toThrow(ConflictException);
    });

    it('answers 404 for a delivery of another subscription', async () => {
      deliveries.findOne.mockResolvedValue(null);

      await expect(service.replay('sub-1', 'del-x', 'op')).rejects.toThrow(NotFoundException);
      expect(deliveries.findOne).toHaveBeenCalledWith({
        where: { id: 'del-x', subscriptionId: 'sub-1' },
      });
    });
  });
});

describe('WebhookRetryService', () => {
  afterEach(() => jest.useRealTimers());

  const statusOf = (status: WebhookDeliveryStatus) => ({ status }) as WebhookDelivery;

  it('redelivers what is due and counts the outcomes', async () => {
    const webhooks = {
      findDueDeliveries: jest.fn(async () => [statusOf(WebhookDeliveryStatus.FAILED), statusOf(WebhookDeliveryStatus.FAILED), statusOf(WebhookDeliveryStatus.FAILED)]),
      redeliver: jest
        .fn()
        .mockResolvedValueOnce(statusOf(WebhookDeliveryStatus.DELIVERED))
        .mockResolvedValueOnce(statusOf(WebhookDeliveryStatus.EXHAUSTED))
        .mockResolvedValueOnce(statusOf(WebhookDeliveryStatus.FAILED)),
    };
    const retry = new WebhookRetryService(webhooks as unknown as WebhooksService, config({ 'webhooks.retry.batchSize': 3 }));

    const result = await retry.processDue(NOW);

    expect(result).toEqual({ ran: true, attempted: 3, delivered: 1, exhausted: 1 });
    expect(webhooks.findDueDeliveries).toHaveBeenCalledWith(NOW, 3);
  });

  it('skips a tick while the previous one is still running', async () => {
    let release: (rows: WebhookDelivery[]) => void = () => undefined;
    const webhooks = {
      findDueDeliveries: jest.fn(() => new Promise<WebhookDelivery[]>((resolve) => (release = resolve))),
      redeliver: jest.fn(),
    };
    const retry = new WebhookRetryService(webhooks as unknown as WebhooksService, config());

    const first = retry.processDue(NOW);
    expect((await retry.processDue(NOW)).ran).toBe(false);
    release([]);
    expect((await first).ran).toBe(true);
  });

  it('ticks on its interval only when enabled', async () => {
    jest.useFakeTimers();
    const findDueDeliveries = jest.fn(async () => []);
    const on = new WebhookRetryService(
      { findDueDeliveries } as unknown as WebhooksService,
      config({ 'webhooks.retry.tickMs': 1_000 }),
    );
    const off = new WebhookRetryService(
      { findDueDeliveries } as unknown as WebhooksService,
      config({ 'webhooks.retry.enabled': false }),
    );

    on.onModuleInit();
    off.onModuleInit();
    // One tick at a time, letting each finish, as the guard skips overlaps.
    for (let tick = 0; tick < 3; tick += 1) await jest.advanceTimersByTimeAsync(1_000);
    on.onModuleDestroy();
    off.onModuleDestroy();

    expect(findDueDeliveries).toHaveBeenCalledTimes(3);
  });
});
