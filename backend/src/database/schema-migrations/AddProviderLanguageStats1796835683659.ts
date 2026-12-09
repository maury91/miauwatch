import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which providers returned each source (`source_provider`) and which were asked for each episode
 * or movie (`provider_search`): what the providers bringing a language are learned from. The
 * generator created `source_provider` then rebuilt it for its foreign key; written in one step.
 * Filled from the stored sources by the `backfillProviderLanguageStats` data migration.
 */
export class AddProviderLanguageStats1796835683659 implements MigrationInterface {
  name = 'AddProviderLanguageStats1796835683659';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "provider_search" ("unit" varchar(32) NOT NULL, "providerId" varchar(100) NOT NULL, "title" varchar(32) NOT NULL, "position" integer NOT NULL DEFAULT (0), "category" varchar(16), "searchedAt" datetime NOT NULL, PRIMARY KEY ("unit", "providerId"))`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_17ca6f07cb3f97d153c064e0d9" ON "provider_search" ("category", "searchedAt") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_896e30ccfce123b99ca89e0196" ON "provider_search" ("title") `
    );
    await queryRunner.query(
      `CREATE TABLE "source_provider" ("sourceId" integer NOT NULL, "providerId" varchar(100) NOT NULL, CONSTRAINT "FK_45ea9dd3ecd47b3cfb72e4a3366" FOREIGN KEY ("sourceId") REFERENCES "content_source" ("id") ON DELETE CASCADE ON UPDATE NO ACTION, PRIMARY KEY ("sourceId", "providerId"))`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_e46673907f957994733b234217" ON "source_provider" ("providerId") `
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_e46673907f957994733b234217"`);
    await queryRunner.query(`DROP TABLE "source_provider"`);
    await queryRunner.query(`DROP INDEX "IDX_896e30ccfce123b99ca89e0196"`);
    await queryRunner.query(`DROP INDEX "IDX_17ca6f07cb3f97d153c064e0d9"`);
    await queryRunner.query(`DROP TABLE "provider_search"`);
  }
}
