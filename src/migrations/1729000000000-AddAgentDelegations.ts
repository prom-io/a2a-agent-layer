import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAgentDelegations1729000000000 implements MigrationInterface {
  name = 'AddAgentDelegations1729000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "agent_delegations" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "agentId" uuid NOT NULL,
        "agentDid" varchar NOT NULL,
        "keyPrefix" varchar(16) NOT NULL,
        "keyHash" varchar(64) NOT NULL,
        "scopes" text[] NOT NULL,
        "label" varchar(128),
        "createdBy" varchar(255) NOT NULL,
        "expiresAt" TIMESTAMPTZ NOT NULL,
        "revokedAt" TIMESTAMPTZ,
        "lastUsedAt" TIMESTAMPTZ,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_agent_delegations" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_agent_delegations_scopes" CHECK (cardinality("scopes") > 0),
        CONSTRAINT "FK_agent_delegations_agent" FOREIGN KEY ("agentId")
          REFERENCES "agents"("id") ON DELETE CASCADE
      );
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_agent_delegations_prefix" ON "agent_delegations" ("keyPrefix");`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_agent_delegations_agent" ON "agent_delegations" ("agentId", "createdAt");`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_delegations";`);
  }
}
