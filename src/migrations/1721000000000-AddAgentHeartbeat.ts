import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Last heartbeat of an agent. NULL means the agent never reported, which the
 * catalog treats as "unknown" and keeps listed. The partial index only covers
 * agents that do report.
 */
export class AddAgentHeartbeat1721000000000 implements MigrationInterface {
  name = 'AddAgentHeartbeat1721000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agents" ADD COLUMN "lastHeartbeatAt" TIMESTAMPTZ;`);
    await queryRunner.query(
      `CREATE INDEX "IDX_agents_last_heartbeat" ON "agents" ("lastHeartbeatAt") WHERE "lastHeartbeatAt" IS NOT NULL;`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_agents_last_heartbeat";`);
    await queryRunner.query(`ALTER TABLE "agents" DROP COLUMN IF EXISTS "lastHeartbeatAt";`);
  }
}
