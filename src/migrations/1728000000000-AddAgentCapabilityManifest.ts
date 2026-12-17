import { MigrationInterface, QueryRunner } from 'typeorm';

/** The capability manifest an agent published, validated before it is stored. */
export class AddAgentCapabilityManifest1728000000000 implements MigrationInterface {
  name = 'AddAgentCapabilityManifest1728000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agents" ADD COLUMN "capabilityManifest" jsonb;`);
    await queryRunner.query(`ALTER TABLE "agents" ADD COLUMN "manifestUpdatedAt" TIMESTAMPTZ;`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agents" DROP COLUMN IF EXISTS "manifestUpdatedAt";`);
    await queryRunner.query(`ALTER TABLE "agents" DROP COLUMN IF EXISTS "capabilityManifest";`);
  }
}
