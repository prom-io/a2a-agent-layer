import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Retry schedule of webhook deliveries. The retry worker asks for failed rows
 * whose next attempt is due; delivered and exhausted rows (nearly all of
 * them) never queue, so the index is partial and stays small.
 */
export class AddWebhookRetryQueue1724000000000 implements MigrationInterface {
  name = 'AddWebhookRetryQueue1724000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "webhook_deliveries" ADD COLUMN "nextAttemptAt" TIMESTAMPTZ;`);
    await queryRunner.query(
      `CREATE INDEX "IDX_webhook_deliveries_retry_queue" ON "webhook_deliveries" ("nextAttemptAt") WHERE "status" = 'failed';`,
    );
    // Deliveries that failed before retries existed get one more chance now.
    await queryRunner.query(
      `UPDATE "webhook_deliveries" SET "nextAttemptAt" = now() WHERE "status" = 'failed';`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_webhook_deliveries_retry_queue";`);
    await queryRunner.query(`UPDATE "webhook_deliveries" SET "status" = 'failed' WHERE "status" = 'exhausted';`);
    await queryRunner.query(`ALTER TABLE "webhook_deliveries" DROP COLUMN IF EXISTS "nextAttemptAt";`);
  }
}
