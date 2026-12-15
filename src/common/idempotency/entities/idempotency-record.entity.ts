import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export enum IdempotencyStatus {
  IN_PROGRESS = 'in_progress',
  COMPLETED = 'completed',
}

/**
 * A request made with an Idempotency-Key and, once it finished, the response
 * it produced. The unique index is the lock: two requests racing with the
 * same key cannot both insert, whichever instance of the service they hit.
 */
@Entity('idempotency_records')
@Index('UQ_idempotency_caller_scope_key', ['caller', 'scope', 'key'], { unique: true })
@Index('IDX_idempotency_expires', ['expiresAt'])
export class IdempotencyRecord {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 255 })
  key!: string;

  /**
   * Who sent it (token subject). Keys are per caller: two agents that both
   * pick "retry-1" must not see each other's responses.
   */
  @Column({ type: 'varchar', length: 255 })
  caller!: string;

  /** "<METHOD> <path>", so one key cannot be replayed against another route. */
  @Column({ type: 'varchar', length: 512 })
  scope!: string;

  /** sha256 of the canonical request body. */
  @Column({ type: 'varchar', length: 64 })
  requestHash!: string;

  @Column({ type: 'varchar', length: 16, default: IdempotencyStatus.IN_PROGRESS })
  status!: IdempotencyStatus;

  @Column({ type: 'int', nullable: true })
  responseStatus!: number | null;

  @Column({ type: 'jsonb', nullable: true })
  responseBody!: unknown;

  @CreateDateColumn()
  createdAt!: Date;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;
}
