import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { UsageRecord } from '../metering/entities/usage-record.entity';
import { WebhookEvent } from '../webhooks/webhook-events';
import { WebhooksService } from '../webhooks/webhooks.service';
import { CreateQuotaDto } from './dto/create-quota.dto';
import { ANY_CONSUMER, QuotaMetric, UsageQuota } from './entities/usage-quota.entity';
import { QuotaBreach, QuotaExceededException } from './quota-exceeded.exception';

/** What a call is about to consume, per metric. */
export type QuotaDemand = Partial<Record<QuotaMetric, number>>;

export interface WindowUsage {
  requests: bigint;
  tokens: bigint;
  bytes: bigint;
  /** Seconds between the window start and its oldest record; null for an empty window. */
  oldestOffsetSeconds: number | null;
}

export interface QuotaStatus {
  quota: UsageQuota;
  used: string;
  remaining: string;
  /** When the oldest usage in the window ages out; null if nothing is used. */
  nextReleaseAt: string | null;
}

/**
 * Rolling-window usage quotas.
 *
 * The window always ends now: "10 000 tokens per hour" means no hour-long
 * stretch may contain more, rather than a counter that resets on the hour
 * and lets a client spend twice the limit across a boundary. Usage is summed
 * from usage_records itself, so there is no second counter to drift.
 *
 * The check runs before the work and is not a lock: two concurrent calls can
 * both pass when there is room for one. That overshoot is bounded by the
 * consumer's concurrency and is accepted; quotas are a guard rail, the bill
 * is computed from the receipts.
 */
@Injectable()
export class QuotasService {
  private readonly logger = new Logger(QuotasService.name);

  constructor(
    @InjectRepository(UsageQuota)
    private readonly quotas: Repository<UsageQuota>,
    @InjectRepository(UsageRecord)
    private readonly usage: Repository<UsageRecord>,
    @Optional() private readonly webhooks?: WebhooksService,
  ) {}

  async create(dto: CreateQuotaDto): Promise<UsageQuota> {
    return this.quotas.save(
      this.quotas.create({
        consumerId: dto.consumerId,
        providerId: dto.providerId ?? null,
        metric: dto.metric,
        limit: dto.limit,
        windowSeconds: dto.windowSeconds,
        description: dto.description ?? null,
        active: true,
      }),
    );
  }

  async list(consumerId?: string): Promise<UsageQuota[]> {
    return this.quotas.find({
      where: consumerId ? { consumerId } : {},
      order: { createdAt: 'ASC' },
    });
  }

  async remove(id: string): Promise<void> {
    const result = await this.quotas.delete({ id });
    if (!result.affected) throw new NotFoundException(`Quota ${id} not found`);
  }

  /** Active quotas that govern calls from `consumerId` to `providerId`. */
  async applicable(consumerId: string, providerId?: string): Promise<UsageQuota[]> {
    const qb = this.quotas
      .createQueryBuilder('q')
      .where('q.active = true')
      .andWhere('q.consumerId IN (:...consumers)', { consumers: [consumerId, ANY_CONSUMER] });
    if (providerId) {
      qb.andWhere(
        new Brackets((inner) =>
          inner.where('q.providerId IS NULL').orWhere('q.providerId = :providerId', { providerId }),
        ),
      );
    } else {
      qb.andWhere('q.providerId IS NULL');
    }
    return qb.orderBy('q.createdAt', 'ASC').getMany();
  }

  /**
   * Usage of one consumer inside a quota's window. Times are computed by the
   * database (now() minus the window) so the check does not depend on the
   * clock or time zone of the process.
   */
  async measure(consumerId: string, quota: UsageQuota): Promise<WindowUsage> {
    const params: unknown[] = [consumerId, quota.windowSeconds];
    let providerClause = '';
    if (quota.providerId) {
      params.push(quota.providerId);
      providerClause = ' AND "agentId" = $3';
    }
    const [row] = await this.usage.query(
      `SELECT COUNT(*)::bigint AS requests,
              COALESCE(SUM("tokensUsed"), 0)::bigint AS tokens,
              COALESCE(SUM("bytesIn" + "bytesOut"), 0)::bigint AS bytes,
              EXTRACT(EPOCH FROM MIN("createdAt") - (now() - make_interval(secs => $2::int))::timestamp) AS oldest
         FROM "usage_records"
        WHERE "consumerId" = $1
          AND "createdAt" >= (now() - make_interval(secs => $2::int))::timestamp${providerClause}`,
      params,
    );
    return {
      requests: BigInt(row?.requests ?? 0),
      tokens: BigInt(row?.tokens ?? 0),
      bytes: BigInt(row?.bytes ?? 0),
      oldestOffsetSeconds: row?.oldest === null || row?.oldest === undefined ? null : Number(row.oldest),
    };
  }

  /**
   * Throws QuotaExceededException (429) when the demand would push any
   * applicable quota over its limit. The first breached quota is reported.
   */
  async assertWithinQuota(consumerId: string, providerId: string, demand: QuotaDemand): Promise<void> {
    for (const quota of await this.applicable(consumerId, providerId)) {
      const requested = BigInt(Math.max(0, Math.ceil(demand[quota.metric] ?? 0)));
      if (requested === 0n) continue;
      const window = await this.measure(consumerId, quota);
      const used = window[quota.metric];
      if (used + requested <= BigInt(quota.limit)) continue;

      const breach: QuotaBreach = {
        quotaId: quota.id,
        metric: quota.metric,
        limit: quota.limit,
        used: used.toString(),
        requested: requested.toString(),
        windowSeconds: quota.windowSeconds,
        retryAfterSeconds: retryAfter(window),
      };
      this.logger.warn(
        `Quota ${quota.id} exceeded by ${consumerId}: ${breach.metric} ${breach.used}+${breach.requested} > ${breach.limit}`,
      );
      this.webhooks?.publish(WebhookEvent.QUOTA_EXCEEDED, { consumerId, providerId, ...breach });
      throw new QuotaExceededException(breach);
    }
  }

  async status(consumerId: string, providerId?: string): Promise<QuotaStatus[]> {
    const result: QuotaStatus[] = [];
    for (const quota of await this.applicable(consumerId, providerId)) {
      const window = await this.measure(consumerId, quota);
      const used = window[quota.metric];
      const remaining = BigInt(quota.limit) - used;
      result.push({
        quota,
        used: used.toString(),
        remaining: (remaining > 0n ? remaining : 0n).toString(),
        nextReleaseAt:
          window.oldestOffsetSeconds === null
            ? null
            : new Date(Date.now() + retryAfter(window) * 1000).toISOString(),
      });
    }
    return result;
  }
}

/** Seconds until the oldest usage in the window leaves it; at least 1. */
export function retryAfter(window: Pick<WindowUsage, 'oldestOffsetSeconds'>): number {
  if (window.oldestOffsetSeconds === null) return 1;
  return Math.max(1, Math.ceil(window.oldestOffsetSeconds));
}
