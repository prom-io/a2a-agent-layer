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

  /**
   * HMAC key of the deliveries. Returned once, when the subscription is
   * created or the secret rotated, and never listed again.
   */
  @Column({ type: 'varchar', length: 64 })
  secret!: string;

  @Column({ type: 'timestamptz', nullable: true })
  secretRotatedAt!: Date | null;

  @Column({ default: true })
  active!: boolean;

  @Column({ type: 'varchar', length: 256, nullable: true })
  description!: string | null;

  @CreateDateColumn()
  createdAt!: Date;
}
