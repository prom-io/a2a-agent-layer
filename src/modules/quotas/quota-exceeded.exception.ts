import { HttpException, HttpStatus } from '@nestjs/common';
import { QuotaMetric } from './entities/usage-quota.entity';

export interface QuotaBreach {
  quotaId: string;
  metric: QuotaMetric;
  limit: string;
  used: string;
  requested: string;
  windowSeconds: number;
  /** Seconds until enough of the window has aged out to make room, at least 1. */
  retryAfterSeconds: number;
}

/** 429 with the quota that was hit, so a client can back off precisely. */
export class QuotaExceededException extends HttpException {
  readonly retryAfterSeconds: number;

  constructor(readonly breach: QuotaBreach) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message: `Usage quota exceeded: ${breach.metric} ${breach.used}/${breach.limit} in ${breach.windowSeconds}s`,
        details: breach,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    this.retryAfterSeconds = breach.retryAfterSeconds;
  }
}
