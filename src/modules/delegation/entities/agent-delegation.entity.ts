import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { DelegationScope } from '../delegation-scopes';

/**
 * A scoped sub-key an agent hands to a worker, a sidecar or another agent:
 * it acts as the agent, but only for the listed scopes and only until it
 * expires or is revoked. The secret itself is never stored, only its hash.
 */
@Entity('agent_delegations')
@Index('UQ_agent_delegations_prefix', ['keyPrefix'], { unique: true })
@Index('IDX_agent_delegations_agent', ['agentId', 'createdAt'])
export class AgentDelegation {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  agentId!: string;

  @Column({ type: 'varchar' })
  agentDid!: string;

  /** Public part of the key, used to find the row without scanning hashes. */
  @Column({ type: 'varchar', length: 16 })
  keyPrefix!: string;

  /** sha256 of the full key, hex. */
  @Column({ type: 'varchar', length: 64, select: false })
  keyHash!: string;

  @Column({ type: 'text', array: true })
  scopes!: DelegationScope[];

  @Column({ type: 'varchar', length: 128, nullable: true })
  label!: string | null;

  /** Subject of the token that issued the key. */
  @Column({ type: 'varchar', length: 255 })
  createdBy!: string;

  @Column({ type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt!: Date;
}
