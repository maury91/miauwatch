import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Which profiles may use AI subtitles, and those invited. Everyone until an administrator says so. */
export class AddAiSubtitlesPermission1798466400000 implements MigrationInterface {
  name = 'AddAiSubtitlesPermission1798466400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "canUseAiSubtitles" boolean NOT NULL DEFAULT (1)`
    );
    await queryRunner.query(
      `ALTER TABLE "profile_invitation" ADD COLUMN "canUseAiSubtitles" boolean NOT NULL DEFAULT (1)`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "profile_invitation" DROP COLUMN "canUseAiSubtitles"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "canUseAiSubtitles"`);
  }
}
