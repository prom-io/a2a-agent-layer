import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Usage quotas per consumer.
 *
 * usage_records gains the consumer (the calling agent's DID) so usage can be
 * summed per consumer over a rolling window. Records written before this
 * migration have no consumer and count towards nobody's quota. The composite
 * index serves the window sums: equality on the consumer, range on the time.
 */
export class AddUsageQuotas1725000000000 implements MigrationInterface {
  name = 'AddUsageQuotas1725000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "usage_records" ADD COLUMN "consumerId" varchar;`);
    await queryRunner.query(
      `CREATE INDEX "IDX_usage_records_consumer_created" ON "usage_records" ("consumerId", "createdAt") WHERE "consumerId" IS NOT NULL;`,
    );

    await queryRunner.query(`
      CREATE TABLE "usage_quotas" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "consumerId" varchar NOT NULL,
        "providerId" varchar,
        "metric" varchar(16) NOT NULL,
        "limit" bigint NOT NULL,
        "windowSeconds" int NOT NULL,
        "active" boolean NOT NULL DEFAULT true,
        "description" varchar(256),
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_usage_quotas" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_usage_quotas_metric" CHECK ("metric" IN ('requests', 'tokens', 'bytes')),
        CONSTRAINT "CHK_usage_quotas_limit" CHECK ("limit" >= 0),
        CONSTRAINT "CHK_usage_quotas_window" CHECK ("windowSeconds" BETWEEN 1 AND 2678400)
      );
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_usage_quotas_consumer" ON "usage_quotas" ("consumerId", "active");`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "usage_quotas";`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_usage_records_consumer_created";`);
    await queryRunner.query(`ALTER TABLE "usage_records" DROP COLUMN IF EXISTS "consumerId";`);
  }
}
