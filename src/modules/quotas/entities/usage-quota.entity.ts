import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum QuotaMetric {
  REQUESTS = 'requests',
  TOKENS = 'tokens',
  BYTES = 'bytes',
}

/** Matches every consumer; each consumer is still measured on its own usage. */
export const ANY_CONSUMER = '*';

/**
 * A ceiling on what one consumer may use in a rolling window, e.g. at most
 * 10 000 tokens in any 3 600 seconds, optionally towards one provider only.
 */
@Entity('usage_quotas')
@Index('IDX_usage_quotas_consumer', ['consumerId', 'active'])
export class UsageQuota {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Consumer agent DID, or `*` for a default that applies to every consumer. */
  @Column({ type: 'varchar' })
  consumerId!: string;

  /** Provider agent DID the quota is limited to; null for usage towards any provider. */
  @Column({ type: 'varchar', nullable: true })
  providerId!: string | null;

  @Column({ type: 'varchar', length: 16 })
  metric!: QuotaMetric;

  /** bigint in the database; kept as a string so token and byte limits never lose precision. */
  @Column({ type: 'bigint' })
  limit!: string;

  @Column({ type: 'int' })
  windowSeconds!: number;

  @Column({ default: true })
  active!: boolean;

  @Column({ type: 'varchar', length: 256, nullable: true })
  description!: string | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
