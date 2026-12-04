import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { ArrayContains, LessThanOrEqual, Repository } from 'typeorm';
import { CreateWebhookDto } from './dto/create-webhook.dto';
import { WebhookDelivery, WebhookDeliveryStatus } from './entities/webhook-delivery.entity';
import { WebhookSubscription } from './entities/webhook-subscription.entity';
import { WebhookEnvelope, WebhookEvent } from './webhook-events';
import { WebhookTransport } from './webhook-transport';
import { buildSignatureHeader, generateWebhookSecret, SIGNATURE_HEADER } from './webhook-signature';

/** A subscription as listed: everything but the secret. */
export type WebhookSubscriptionView = Omit<WebhookSubscription, 'secret'>;

const MAX_ERROR_LENGTH = 500;
const MAX_DELIVERY_PAGE = 200;
const HTTP_GONE = 410;

/**
 * Webhook subscriptions and event fan-out.
 *
 * Domain services call `publish()` after their change is committed. It
 * returns immediately and never throws: a subscriber that is slow or down
 * must not be able to slow down or fail an agent registration or a usage
 * write. The pending fan-outs are awaited on shutdown.
 */
@Injectable()
export class WebhooksService implements OnModuleDestroy {
  private readonly logger = new Logger(WebhooksService.name);
  private readonly timeoutMs: number;
  private readonly allowHttp: boolean;
  private readonly maxSubscriptions: number;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly jitterPercent: number;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    @InjectRepository(WebhookSubscription)
    protected readonly subscriptions: Repository<WebhookSubscription>,
    @InjectRepository(WebhookDelivery)
    protected readonly deliveries: Repository<WebhookDelivery>,
    protected readonly transport: WebhookTransport,
    config: ConfigService,
  ) {
    this.timeoutMs = config.get<number>('webhooks.timeoutMs', 5_000);
    this.allowHttp = config.get<boolean>('webhooks.allowHttp', true);
    this.maxSubscriptions = config.get<number>('webhooks.maxSubscriptionsPerOwner', 20);
    this.maxAttempts = config.get<number>('webhooks.retry.maxAttempts', 6);
    this.baseDelayMs = config.get<number>('webhooks.retry.baseDelayMs', 10_000);
    this.maxDelayMs = config.get<number>('webhooks.retry.maxDelayMs', 3_600_000);
    this.jitterPercent = config.get<number>('webhooks.retry.jitterPercent', 10);
  }

  /** The only responses that carry the secret are this one and rotateSecret(). */
  async create(owner: string, dto: CreateWebhookDto): Promise<WebhookSubscription> {
    if (!this.allowHttp && !dto.url.toLowerCase().startsWith('https://')) {
      throw new BadRequestException('Webhook url must use https');
    }
    const existing = await this.subscriptions.count({ where: { owner } });
    if (existing >= this.maxSubscriptions) {
      throw new ConflictException(`At most ${this.maxSubscriptions} webhook subscriptions per owner`);
    }
    return this.subscriptions.save(
      this.subscriptions.create({
        owner,
        url: dto.url,
        events: dto.events,
        description: dto.description ?? null,
        secret: generateWebhookSecret(),
        secretRotatedAt: null,
        active: true,
      }),
    );
  }

  async list(owner: string): Promise<WebhookSubscriptionView[]> {
    const rows = await this.subscriptions.find({ where: { owner }, order: { createdAt: 'ASC' } });
    return rows.map(withoutSecret);
  }

  /**
   * Replaces the secret. Deliveries signed from now on verify only against
   * the new one, so a receiver should accept both until it has switched.
   */
  async rotateSecret(id: string, owner: string, now = new Date()): Promise<WebhookSubscription> {
    const subscription = await this.findOwned(id, owner);
    subscription.secret = generateWebhookSecret();
    subscription.secretRotatedAt = now;
    return this.subscriptions.save(subscription);
  }

  /** Someone else's subscription answers 404, exactly like a missing one. */
  async findOwned(id: string, owner: string): Promise<WebhookSubscription> {
    const subscription = await this.subscriptions.findOne({ where: { id, owner } });
    if (!subscription) throw new NotFoundException(`Webhook subscription ${id} not found`);
    return subscription;
  }

  async remove(id: string, owner: string): Promise<void> {
    const result = await this.subscriptions.delete({ id, owner });
    if (!result.affected) throw new NotFoundException(`Webhook subscription ${id} not found`);
  }

  async listDeliveries(id: string, owner: string, limit = 50): Promise<WebhookDelivery[]> {
    await this.findOwned(id, owner);
    return this.deliveries.find({
      where: { subscriptionId: id },
      order: { createdAt: 'DESC' },
      take: Math.min(Math.max(limit, 1), MAX_DELIVERY_PAGE),
    });
  }

  /** Fire-and-forget fan-out for domain services. */
  publish(event: WebhookEvent, data: Record<string, unknown>): void {
    const pending = this.emit(event, data).finally(() => this.inFlight.delete(pending));
    this.inFlight.add(pending);
  }

  /** Resolves once every fan-out started so far has finished. */
  async drain(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.drain();
  }

  /** Records one delivery per interested subscription and sends it. Never throws. */
  async emit(event: WebhookEvent, data: Record<string, unknown>, now = new Date()): Promise<void> {
    try {
      const interested = await this.subscriptions.find({
        where: { active: true, events: ArrayContains([event]) },
      });
      await Promise.all(
        interested.map(async (subscription) => {
          const delivery = await this.deliveries.save(
            this.deliveries.create({
              subscriptionId: subscription.id,
              event,
              payload: data,
              status: WebhookDeliveryStatus.PENDING,
              attempts: 0,
            }),
          );
          await this.deliver(delivery, subscription, now);
        }),
      );
    } catch (error) {
      this.logger.error(`Webhook fan-out for ${event} failed: ${(error as Error).message}`);
    }
  }

  /** Failed deliveries whose next attempt is due, oldest first. */
  async findDueDeliveries(now: Date, limit: number): Promise<WebhookDelivery[]> {
    return this.deliveries.find({
      where: { status: WebhookDeliveryStatus.FAILED, nextAttemptAt: LessThanOrEqual(now) },
      order: { nextAttemptAt: 'ASC' },
      take: limit,
    });
  }

  /** Next attempt of a failed delivery; gives up if its subscription is gone or paused. */
  async redeliver(delivery: WebhookDelivery, now = new Date()): Promise<WebhookDelivery> {
    const subscription = await this.subscriptions.findOne({ where: { id: delivery.subscriptionId } });
    if (!subscription || !subscription.active) {
      delivery.status = WebhookDeliveryStatus.EXHAUSTED;
      delivery.nextAttemptAt = null;
      delivery.lastError = 'subscription is no longer active';
      return this.deliveries.save(delivery);
    }
    return this.deliver(delivery, subscription, now);
  }

  /**
   * Manual replay by the owner, e.g. after fixing their endpoint. Works on
   * failed and exhausted deliveries alike and grants a fresh attempt budget;
   * a delivered one is refused, receivers dedupe on the id anyway.
   */
  async replay(
    subscriptionId: string,
    deliveryId: string,
    owner: string,
    now = new Date(),
  ): Promise<WebhookDelivery> {
    const subscription = await this.findOwned(subscriptionId, owner);
    const delivery = await this.deliveries.findOne({ where: { id: deliveryId, subscriptionId } });
    if (!delivery) throw new NotFoundException(`Delivery ${deliveryId} not found`);
    if (delivery.status === WebhookDeliveryStatus.DELIVERED) {
      throw new ConflictException(`Delivery ${deliveryId} was already delivered`);
    }
    if (!subscription.active) {
      subscription.active = true;
      await this.subscriptions.save(subscription);
    }
    delivery.attempts = 0;
    return this.deliver(delivery, subscription, now);
  }

  /**
   * Delay before attempt `attempts + 1`: base, 2x base, 4x base ... capped at
   * maxDelayMs, then shortened by a random share of up to jitterPercent.
   */
  backoffMs(attempts: number, random: () => number = Math.random): number {
    const exponent = Math.min(Math.max(attempts - 1, 0), 30);
    const delay = Math.min(this.baseDelayMs * 2 ** exponent, this.maxDelayMs);
    const jitter = Math.floor(delay * (this.jitterPercent / 100) * random());
    return delay - jitter;
  }

  /**
   * One HTTP attempt; the outcome is written to the delivery row.
   *
   *   2xx            -> delivered
   *   410 Gone       -> exhausted, and the subscription is paused
   *   anything else  -> failed, retried after backoffMs(attempts);
   *                     exhausted once maxAttempts is reached
   */
  async deliver(
    delivery: WebhookDelivery,
    subscription: WebhookSubscription,
    now = new Date(),
  ): Promise<WebhookDelivery> {
    const body = JSON.stringify(this.envelope(delivery));

    delivery.attempts += 1;
    try {
      const response = await this.transport.post(
        subscription.url,
        body,
        this.headers(delivery, subscription, body),
        this.timeoutMs,
      );
      delivery.responseStatus = response.status;
      if (response.status >= 200 && response.status < 300) {
        delivery.status = WebhookDeliveryStatus.DELIVERED;
        delivery.deliveredAt = now;
        delivery.lastError = null;
      } else {
        delivery.status = WebhookDeliveryStatus.FAILED;
        delivery.lastError = `subscriber answered ${response.status}`;
      }
    } catch (error) {
      delivery.status = WebhookDeliveryStatus.FAILED;
      delivery.responseStatus = null;
      delivery.lastError = String((error as Error).message ?? error).slice(0, MAX_ERROR_LENGTH);
    }
    delivery.nextAttemptAt = null;
    if (delivery.status === WebhookDeliveryStatus.FAILED) {
      if (delivery.responseStatus === HTTP_GONE) {
        // The subscriber says the endpoint is gone for good: stop sending to it.
        delivery.status = WebhookDeliveryStatus.EXHAUSTED;
        subscription.active = false;
        await this.subscriptions.save(subscription);
      } else if (delivery.attempts >= this.maxAttempts) {
        delivery.status = WebhookDeliveryStatus.EXHAUSTED;
      } else {
        delivery.nextAttemptAt = new Date(now.getTime() + this.backoffMs(delivery.attempts));
      }
      this.logger.warn(
        `Webhook ${delivery.event} to subscription ${subscription.id} failed ` +
          `(attempt ${delivery.attempts}/${this.maxAttempts}, now ${delivery.status}): ${delivery.lastError}`,
      );
    }
    return this.deliveries.save(delivery);
  }

  protected envelope(delivery: WebhookDelivery): WebhookEnvelope {
    return {
      id: delivery.id,
      event: delivery.event,
      createdAt: new Date(delivery.createdAt ?? Date.now()).toISOString(),
      data: delivery.payload,
    };
  }

  // Signed at send time, so every attempt carries a fresh timestamp and the
  // receiver's tolerance window applies to the attempt, not to the event.
  protected headers(
    delivery: WebhookDelivery,
    subscription: WebhookSubscription,
    body: string,
  ): Record<string, string> {
    return {
      [SIGNATURE_HEADER]: buildSignatureHeader(subscription.secret, body),
      'Content-Type': 'application/json',
      'User-Agent': 'a2a-agent-layer-webhooks/1',
      'X-Prom-Event': delivery.event,
      'X-Prom-Delivery': delivery.id,
    };
  }
}

export function withoutSecret(subscription: WebhookSubscription): WebhookSubscriptionView {
  const { secret: _secret, ...view } = subscription;
  return view;
}
