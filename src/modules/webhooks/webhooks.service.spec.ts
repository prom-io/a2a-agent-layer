import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ArrayContains, Repository } from 'typeorm';
import { WebhookDelivery, WebhookDeliveryStatus } from './entities/webhook-delivery.entity';
import { WebhookSubscription } from './entities/webhook-subscription.entity';
import {
  agentEventData,
  receiptEventData,
  usageEventData,
  WebhookEvent,
} from './webhook-events';
import { WebhookTransport } from './webhook-transport';
import { WebhooksService } from './webhooks.service';
import { SECRET_PATTERN, verifySignatureHeader } from './webhook-signature';

const config = (values: Record<string, unknown> = {}) =>
  ({ get: (key: string, fallback?: unknown) => (key in values ? values[key] : fallback) }) as ConfigService;

const subscription = (overrides: Partial<WebhookSubscription> = {}) =>
  ({
    id: 'sub-1',
    owner: 'operator-1',
    url: 'https://hooks.example.com/prom',
    events: [WebhookEvent.USAGE_RECORDED],
    secret: 'f'.repeat(64),
    active: true,
    ...overrides,
  }) as WebhookSubscription;

describe('WebhooksService', () => {
  let subscriptions: Record<string, jest.Mock>;
  let deliveries: Record<string, jest.Mock>;
  let post: jest.Mock;
  let service: WebhooksService;
  let saved: WebhookDelivery[];

  const build = (values: Record<string, unknown> = {}) =>
    new WebhooksService(
      subscriptions as unknown as Repository<WebhookSubscription>,
      deliveries as unknown as Repository<WebhookDelivery>,
      { post } as unknown as WebhookTransport,
      config(values),
    );

  beforeEach(() => {
    saved = [];
    subscriptions = {
      count: jest.fn(async () => 0),
      create: jest.fn((data) => data),
      save: jest.fn(async (row) => ({ id: 'sub-new', ...row })),
      find: jest.fn(async () => [subscription()]),
      findOne: jest.fn(async () => subscription()),
      delete: jest.fn(async () => ({ affected: 1 })),
    };
    deliveries = {
      create: jest.fn((data) => ({ ...data, createdAt: new Date('2026-12-01T00:00:00Z') })),
      save: jest.fn(async (row) => {
        const stored = { id: row.id ?? `del-${saved.length + 1}`, ...row };
        saved.push({ ...stored });
        return stored;
      }),
      find: jest.fn(async () => []),
    };
    post = jest.fn(async () => ({ status: 204 }));
    service = build();
  });

  describe('subscriptions', () => {
    it('creates an active subscription owned by the caller', async () => {
      const created = await service.create('operator-1', {
        url: 'https://hooks.example.com/prom',
        events: [WebhookEvent.AGENT_REGISTERED],
      });

      expect(created).toMatchObject({ owner: 'operator-1', active: true, description: null });
      expect(created.secret).toMatch(SECRET_PATTERN);
    });

    it('never lists the secret', async () => {
      subscriptions.find.mockResolvedValue([subscription()]);

      const [listed] = await service.list('operator-1');

      expect(listed).not.toHaveProperty('secret');
      expect(listed.id).toBe('sub-1');
    });

    it('rotates the secret of an owned subscription', async () => {
      const now = new Date('2026-12-03T00:00:00Z');

      const rotated = await service.rotateSecret('sub-1', 'operator-1', now);

      expect(rotated.secret).toMatch(SECRET_PATTERN);
      expect(rotated.secret).not.toBe('f'.repeat(64));
      expect(rotated.secretRotatedAt).toEqual(now);
    });

    it('refuses plain http when it is not allowed', async () => {
      service = build({ 'webhooks.allowHttp': false });

      await expect(
        service.create('o', { url: 'http://hooks.example.com', events: [WebhookEvent.USAGE_RECORDED] }),
      ).rejects.toThrow(BadRequestException);
    });

    it('caps the subscriptions of one owner', async () => {
      subscriptions.count.mockResolvedValue(20);

      await expect(
        service.create('o', { url: 'https://h.example.com', events: [WebhookEvent.USAGE_RECORDED] }),
      ).rejects.toThrow(ConflictException);
    });

    it("scopes reads and deletes to the owner and hides other owners' subscriptions", async () => {
      subscriptions.findOne.mockResolvedValue(null);
      subscriptions.delete.mockResolvedValue({ affected: 0 });

      await expect(service.listDeliveries('sub-1', 'intruder')).rejects.toThrow(NotFoundException);
      await expect(service.remove('sub-1', 'intruder')).rejects.toThrow(NotFoundException);
      expect(subscriptions.findOne).toHaveBeenCalledWith({ where: { id: 'sub-1', owner: 'intruder' } });
      expect(subscriptions.delete).toHaveBeenCalledWith({ id: 'sub-1', owner: 'intruder' });
    });

    it('caps the delivery page size', async () => {
      await service.listDeliveries('sub-1', 'operator-1', 10_000);

      expect(deliveries.find).toHaveBeenCalledWith(expect.objectContaining({ take: 200 }));
    });
  });

  describe('fan-out', () => {
    it('only asks for active subscriptions to the event', async () => {
      await service.emit(WebhookEvent.USAGE_RECORDED, { usageId: 'u-1' });

      expect(subscriptions.find).toHaveBeenCalledWith({
        where: { active: true, events: ArrayContains([WebhookEvent.USAGE_RECORDED]) },
      });
    });

    it('records the delivery and posts the envelope', async () => {
      const now = new Date('2026-12-01T00:00:05Z');
      await service.emit(WebhookEvent.USAGE_RECORDED, { usageId: 'u-1' }, now);

      const [url, body, headers, timeout] = post.mock.calls[0];
      expect(url).toBe('https://hooks.example.com/prom');
      expect(JSON.parse(body)).toEqual({
        id: 'del-1',
        event: 'usage.recorded',
        createdAt: '2026-12-01T00:00:00.000Z',
        data: { usageId: 'u-1' },
      });
      expect(headers).toMatchObject({
        'Content-Type': 'application/json',
        'X-Prom-Event': 'usage.recorded',
        'X-Prom-Delivery': 'del-1',
      });
      expect(timeout).toBe(5_000);
      expect(
        verifySignatureHeader({ secret: 'f'.repeat(64), header: headers['X-Prom-Signature'], body }),
      ).toMatchObject({ valid: true });
      expect(saved.at(-1)).toMatchObject({
        status: WebhookDeliveryStatus.DELIVERED,
        attempts: 1,
        responseStatus: 204,
        deliveredAt: now,
      });
    });

    it('marks a non-2xx answer as failed', async () => {
      post.mockResolvedValue({ status: 500 });

      await service.emit(WebhookEvent.USAGE_RECORDED, {});

      expect(saved.at(-1)).toMatchObject({
        status: WebhookDeliveryStatus.FAILED,
        responseStatus: 500,
        lastError: 'subscriber answered 500',
      });
    });

    it('marks a network error as failed with the message', async () => {
      post.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.1:443'));

      await service.emit(WebhookEvent.USAGE_RECORDED, {});

      expect(saved.at(-1)).toMatchObject({
        status: WebhookDeliveryStatus.FAILED,
        responseStatus: null,
        lastError: 'connect ECONNREFUSED 10.0.0.1:443',
      });
    });

    it('never throws, even when the database is down', async () => {
      subscriptions.find.mockRejectedValue(new Error('connection terminated'));

      await expect(service.emit(WebhookEvent.USAGE_RECORDED, {})).resolves.toBeUndefined();
    });

    it('publishes in the background and drains on shutdown', async () => {
      let answer: (value: { status: number }) => void = () => undefined;
      post.mockReturnValue(new Promise((resolve) => (answer = resolve)));

      service.publish(WebhookEvent.USAGE_RECORDED, { usageId: 'u-2' });
      const draining = service.onModuleDestroy();
      await new Promise((resolve) => setImmediate(resolve));
      answer({ status: 200 });
      await draining;

      expect(saved.at(-1)?.status).toBe(WebhookDeliveryStatus.DELIVERED);
    });
  });
});

describe('webhook payloads', () => {
  it('only carries the documented agent fields', () => {
    const data = agentEventData({
      id: 'a-1',
      agentDid: 'did:prom:a',
      owner: '0xabc',
      endpoint: 'https://a.example.com',
      status: 'active',
      publicKey: 'secret-ish',
    } as never);

    expect(Object.keys(data).sort()).toEqual(['agentDid', 'agentId', 'endpoint', 'owner', 'status']);
  });

  it('serializes usage byte counters as strings', () => {
    expect(
      usageEventData({
        id: 'u',
        sessionId: 's',
        agentId: 'a',
        tokensUsed: 1,
        cpuMs: 2,
        bytesIn: 3,
        bytesOut: '4',
      }),
    ).toMatchObject({ bytesIn: '3', bytesOut: '4', toolCallsCount: 0 });
  });

  it('includes the receipt signature so subscribers can verify it', () => {
    expect(
      receiptEventData({
        id: 'r',
        sessionId: 's',
        requestHash: 'h',
        resultHash: null,
        priceComputed: '0.1',
        nonce: 'n',
        signature: '0xsig',
      }),
    ).toMatchObject({ receiptId: 'r', signature: '0xsig', resultHash: null });
  });
});
