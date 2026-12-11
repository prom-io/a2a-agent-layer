import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Volume breakpoints on tariffs. Both columns are nullable: a tariff without
 * tiers keeps its flat basePrice, so existing rows need no backfill.
 */
export class AddTariffTiers1726000000000 implements MigrationInterface {
  name = 'AddTariffTiers1726000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "tariffs" ADD COLUMN "tiers" jsonb;`);
    await queryRunner.query(`ALTER TABLE "tariffs" ADD COLUMN "tierMode" varchar(16);`);
    await queryRunner.query(`
      ALTER TABLE "tariffs" ADD CONSTRAINT "CHK_tariffs_tier_mode"
        CHECK ("tierMode" IS NULL OR "tierMode" IN ('graduated', 'volume'));
    `);
    await queryRunner.query(`
      ALTER TABLE "tariffs" ADD CONSTRAINT "CHK_tariffs_tiers_array"
        CHECK ("tiers" IS NULL OR jsonb_typeof("tiers") = 'array');
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "tariffs" DROP CONSTRAINT IF EXISTS "CHK_tariffs_tiers_array";`);
    await queryRunner.query(`ALTER TABLE "tariffs" DROP CONSTRAINT IF EXISTS "CHK_tariffs_tier_mode";`);
    await queryRunner.query(`ALTER TABLE "tariffs" DROP COLUMN IF EXISTS "tierMode";`);
    await queryRunner.query(`ALTER TABLE "tariffs" DROP COLUMN IF EXISTS "tiers";`);
  }
}
