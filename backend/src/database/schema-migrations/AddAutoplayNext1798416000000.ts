import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Written by hand: the generator rebuilds tables that other tables reference. */
export class AddAutoplayNext1798416000000 implements MigrationInterface {
  name = 'AddAutoplayNext1798416000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "autoplayNext" boolean NOT NULL DEFAULT (1)`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "autoplayNext"`);
  }
}
