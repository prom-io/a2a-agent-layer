import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { CapabilityManifest } from '../capability-manifest';

export enum AgentStatus {
  ACTIVE = 'active',
  INACTIVE = 'inactive',
}

@Entity('agents')
export class Agent {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ unique: true })
  agentDid!: string;

  @Column()
  owner!: string;

  @Column()
  publicKey!: string;

  @Column()
  endpoint!: string;

  @Column({ type: 'enum', enum: AgentStatus, default: AgentStatus.ACTIVE })
  status!: AgentStatus;

  /** Last liveness report; null until the agent sends its first heartbeat. */
  @Column({ type: 'timestamptz', nullable: true })
  lastHeartbeatAt!: Date | null;

  /** Validated capability manifest; never selected by listings. */
  @Column({ type: 'jsonb', nullable: true, select: false })
  capabilityManifest?: CapabilityManifest | null;

  @Column({ type: 'timestamptz', nullable: true })
  manifestUpdatedAt!: Date | null;

  @CreateDateColumn()
  createdAt!: Date;

  @UpdateDateColumn()
  updatedAt!: Date;
}
