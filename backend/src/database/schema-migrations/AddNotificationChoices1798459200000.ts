import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What each profile is told about, and removing what it watched from its storage. Written by
 * hand: the generator rebuilds tables that other tables reference.
 */
export class AddNotificationChoices1798459200000 implements MigrationInterface {
  name = 'AddNotificationChoices1798459200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "libraryCleanupDays" integer`);
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "mutedNotifications" text`);
    await queryRunner.query(`ALTER TABLE "notification" ADD COLUMN "c" varchar`);
    await queryRunner.query(`ALTER TABLE "profile_library" ADD COLUMN "notice" varchar(8)`);
    await queryRunner.query(`ALTER TABLE "profile_library" ADD COLUMN "savedAt" datetime`);
    await queryRunner.query(`UPDATE "profile_library" SET "savedAt" = "createdAt"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "profile_library" DROP COLUMN "savedAt"`);
    await queryRunner.query(`ALTER TABLE "profile_library" DROP COLUMN "notice"`);
    await queryRunner.query(`ALTER TABLE "notification" DROP COLUMN "c"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "mutedNotifications"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "libraryCleanupDays"`);
  }
}
