import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Memory, CPU and storage over time, for the Diagnostics charts. Timestamped after
 * AddSyncMapMatchKind, which was dated ahead.
 */
export class AddResourceUsage1798243200000 implements MigrationInterface {
  name = 'AddResourceUsage1798243200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "resource_usage_bucket" ("at" integer NOT NULL, "service" varchar(16) NOT NULL, "runtime" varchar(32) NOT NULL, "samples" integer NOT NULL, "rssSum" integer NOT NULL, "rssMax" integer NOT NULL, "cpuMs" integer NOT NULL, "cpuElapsedMs" integer NOT NULL, PRIMARY KEY ("at", "service", "runtime"))`
    );
    await queryRunner.query(
      `CREATE TABLE "storage_usage_sample" ("at" integer PRIMARY KEY NOT NULL, "downloadsBytes" integer, "databasesBytes" integer NOT NULL, "backupsBytes" integer NOT NULL)`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "storage_usage_sample"`);
    await queryRunner.query(`DROP TABLE "resource_usage_bucket"`);
  }
}
