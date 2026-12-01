import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { WebhookEvent } from '../webhook-events';

@Entity('webhook_subscriptions')
@Index('IDX_webhook_subscriptions_owner', ['owner'])
export class WebhookSubscription {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Caller that created the subscription (token subject); only it can see or remove it. */
  @Column({ type: 'varchar', length: 255 })
  owner!: string;

  @Column({ type: 'varchar', length: 2048 })
  url!: string;

  @Column({ type: 'text', array: true })
  events!: WebhookEvent[];

  @Column({ default: true })
  active!: boolean;

  @Column({ type: 'varchar', length: 256, nullable: true })
  description!: string | null;

  @CreateDateColumn()
  createdAt!: Date;
}
