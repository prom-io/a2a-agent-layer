import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddIdempotencyRecords1727000000000 implements MigrationInterface {
  name = 'AddIdempotencyRecords1727000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "idempotency_records" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "key" varchar(255) NOT NULL,
        "caller" varchar(255) NOT NULL,
        "scope" varchar(512) NOT NULL,
        "requestHash" varchar(64) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'in_progress',
        "responseStatus" int,
        "responseBody" jsonb,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "expiresAt" TIMESTAMPTZ NOT NULL,
        CONSTRAINT "PK_idempotency_records" PRIMARY KEY ("id")
      );
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_idempotency_caller_scope_key" ON "idempotency_records" ("caller", "scope", "key");`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_idempotency_expires" ON "idempotency_records" ("expiresAt");`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "idempotency_records";`);
  }
}
