import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The HTTP status a request was answered with. Events from before stay without one. Written by
 * hand: the generated version copies the whole audit log, which can hold hundreds of megabytes.
 */
export class AddAuditStatusCode1798649374170 implements MigrationInterface {
  name = 'AddAuditStatusCode1798649374170';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "audit_logs" ADD COLUMN "statusCode" integer`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "audit_logs" DROP COLUMN "statusCode"`);
  }
}
