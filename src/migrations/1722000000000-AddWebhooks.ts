import { MigrationInterface, QueryRunner } from 'typeorm';

/** Webhook subscriptions and the record of every delivery made to them. */
export class AddWebhooks1722000000000 implements MigrationInterface {
  name = 'AddWebhooks1722000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "webhook_subscriptions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "owner" varchar(255) NOT NULL,
        "url" varchar(2048) NOT NULL,
        "events" text[] NOT NULL,
        "active" boolean NOT NULL DEFAULT true,
        "description" varchar(256),
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_webhook_subscriptions" PRIMARY KEY ("id")
      );
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_webhook_subscriptions_owner" ON "webhook_subscriptions" ("owner");`,
    );

    await queryRunner.query(`
      CREATE TABLE "webhook_deliveries" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "subscriptionId" uuid NOT NULL,
        "event" varchar(64) NOT NULL,
        "payload" jsonb NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "attempts" int NOT NULL DEFAULT 0,
        "responseStatus" int,
        "lastError" text,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "deliveredAt" TIMESTAMPTZ,
        CONSTRAINT "PK_webhook_deliveries" PRIMARY KEY ("id"),
        CONSTRAINT "FK_webhook_deliveries_subscription" FOREIGN KEY ("subscriptionId")
          REFERENCES "webhook_subscriptions"("id") ON DELETE CASCADE
      );
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_webhook_deliveries_subscription" ON "webhook_deliveries" ("subscriptionId", "createdAt");`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "webhook_deliveries";`);
    await queryRunner.query(`DROP TABLE IF EXISTS "webhook_subscriptions";`);
  }
}
