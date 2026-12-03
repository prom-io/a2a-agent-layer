import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-subscription signing secret.
 *
 * Existing subscriptions get a random secret so the column can be NOT NULL;
 * their owners read it once through the rotate-secret endpoint, since it was
 * never handed out. The backfill uses md5 over random() twice (64 hex chars)
 * because gen_random_bytes needs the pgcrypto extension, which is not
 * installed everywhere; new secrets always come from the application's CSPRNG.
 */
export class AddWebhookSecrets1723000000000 implements MigrationInterface {
  name = 'AddWebhookSecrets1723000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "webhook_subscriptions" ADD COLUMN "secret" varchar(64);`);
    await queryRunner.query(`
      UPDATE "webhook_subscriptions"
         SET "secret" = md5(random()::text || clock_timestamp()::text || "id"::text)
                     || md5(random()::text || "id"::text || clock_timestamp()::text)
       WHERE "secret" IS NULL;
    `);
    await queryRunner.query(`ALTER TABLE "webhook_subscriptions" ALTER COLUMN "secret" SET NOT NULL;`);
    await queryRunner.query(
      `ALTER TABLE "webhook_subscriptions" ADD COLUMN "secretRotatedAt" TIMESTAMPTZ;`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "webhook_subscriptions" DROP COLUMN IF EXISTS "secretRotatedAt";`);
    await queryRunner.query(`ALTER TABLE "webhook_subscriptions" DROP COLUMN IF EXISTS "secret";`);
  }
}
