import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Which provider returned which source for which episode or movie (`unit_source_provider`), and
 * which searches recorded it (`provider_search.attributed`). Written by hand: the generator
 * created the table then rebuilt it for its foreign key, and rebuilt `provider_search` to add a
 * column. Searches recorded before stay unattributed and keep their inferred credit.
 */
export class AddUnitSourceProviders1796906244267 implements MigrationInterface {
  name = 'AddUnitSourceProviders1796906244267';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "unit_source_provider" ("unit" varchar(32) NOT NULL, "sourceId" integer NOT NULL, "providerId" varchar(100) NOT NULL, CONSTRAINT "FK_290a7d77eb3d49ca6a8c9e63d51" FOREIGN KEY ("sourceId") REFERENCES "content_source" ("id") ON DELETE CASCADE ON UPDATE NO ACTION, PRIMARY KEY ("unit", "sourceId", "providerId"))`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_290a7d77eb3d49ca6a8c9e63d5" ON "unit_source_provider" ("sourceId") `
    );
    await queryRunner.query(
      `ALTER TABLE "provider_search" ADD COLUMN "attributed" boolean NOT NULL DEFAULT (0)`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "provider_search" DROP COLUMN "attributed"`);
    await queryRunner.query(`DROP INDEX "IDX_290a7d77eb3d49ca6a8c9e63d5"`);
    await queryRunner.query(`DROP TABLE "unit_source_provider"`);
  }
}
