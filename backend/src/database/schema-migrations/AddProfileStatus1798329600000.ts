import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Whether a profile may sign in, and when a deleted one is erased. Written by hand: the generator rebuilds referenced tables. */
export class AddProfileStatus1798329600000 implements MigrationInterface {
  name = 'AddProfileStatus1798329600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "status" varchar(24) NOT NULL DEFAULT ('active')`
    );
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "statusChangedAt" datetime`);
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "purgeAfter" datetime`);
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "statusBeforeDeletion" varchar(24)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "statusBeforeDeletion"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "purgeAfter"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "statusChangedAt"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "status"`);
  }
}
