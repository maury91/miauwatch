import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When a watch-once session finished its title (`playback_grant.completedAt`): that grant, and no
 * other session's, is the marker that its source waits to be reclaimed. Written by hand: the
 * generator rebuilds tables that other tables reference.
 */
export class AddGrantCompletedAt1797120000000 implements MigrationInterface {
  name = 'AddGrantCompletedAt1797120000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "playback_grant" ADD COLUMN "completedAt" datetime`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "playback_grant" DROP COLUMN "completedAt"`);
  }
}
