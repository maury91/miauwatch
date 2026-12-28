import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Every time a profile finished a title, here or as Trakt remembers it. */
export class AddWatchEvents1798455276436 implements MigrationInterface {
  name = 'AddWatchEvents1798455276436';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "watch_event" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "userId" varchar NOT NULL, "k" varchar NOT NULL, "watchedAt" datetime NOT NULL, "origin" varchar(8) NOT NULL, "externalId" varchar(24), CONSTRAINT "UQ_8466fb8bd21f8df7515c1d3f3d8" UNIQUE ("userId", "externalId"), CONSTRAINT "FK_c943e1a259ceb8a7a0596a27566" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_d15a1ffe16a4879157da1111dd" ON "watch_event" ("userId", "k") `
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "watch_event"`);
  }
}
