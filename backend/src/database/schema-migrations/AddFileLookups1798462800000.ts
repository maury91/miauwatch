import type { MigrationInterface, QueryRunner } from 'typeorm';

/** When a source whose file no site had is looked for again. */
export class AddFileLookups1798462800000 implements MigrationInterface {
  name = 'AddFileLookups1798462800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "content_source" ADD COLUMN "fileLookups" integer NOT NULL DEFAULT (0)`
    );
    await queryRunner.query(`ALTER TABLE "content_source" ADD COLUMN "nextFileLookupAt" datetime`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "content_source" DROP COLUMN "nextFileLookupAt"`);
    await queryRunner.query(`ALTER TABLE "content_source" DROP COLUMN "fileLookups"`);
  }
}
