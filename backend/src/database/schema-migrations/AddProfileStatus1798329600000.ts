import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Whether a profile may sign in, when a deleted one is erased, and when each was last used. Written by hand: the generator rebuilds referenced tables. */
export class AddProfileStatus1798329600000 implements MigrationInterface {
  name = 'AddProfileStatus1798329600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "status" varchar(24) NOT NULL DEFAULT ('active')`
    );
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "statusChangedAt" datetime`);
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "purgeAfter" datetime`);
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "statusBeforeDeletion" varchar(24)`);
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "lastActiveAt" datetime`);
    await queryRunner.query(
      `UPDATE "users" SET "lastActiveAt" =
         (SELECT MAX("lastAccessedAt") FROM "refresh_tokens" WHERE "userId" = "users"."id")`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "lastActiveAt"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "statusBeforeDeletion"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "purgeAfter"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "statusChangedAt"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "status"`);
  }
}
