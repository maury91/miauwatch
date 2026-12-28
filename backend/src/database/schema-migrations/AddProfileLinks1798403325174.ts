import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Invitations and password reset links. */
export class AddProfileLinks1798403325174 implements MigrationInterface {
  name = 'AddProfileLinks1798403325174';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "password_reset" ("id" varchar PRIMARY KEY NOT NULL, "tokenHash" varchar(64) NOT NULL, "userId" varchar NOT NULL, "createdBy" varchar, "expiresAt" datetime NOT NULL, "usedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "FK_05baebe80e9f8fab8207eda250c" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION, CONSTRAINT "FK_a35dd30acb7a358ad6d65355222" FOREIGN KEY ("createdBy") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_dc6908de54eb09f588adfdb285" ON "password_reset" ("tokenHash") `
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_05baebe80e9f8fab8207eda250" ON "password_reset" ("userId") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_a35dd30acb7a358ad6d6535522" ON "password_reset" ("createdBy") `
    );
    await queryRunner.query(
      `CREATE TABLE "profile_invitation" ("id" varchar PRIMARY KEY NOT NULL, "tokenHash" varchar(64) NOT NULL, "label" varchar(40), "email" varchar, "expiresAt" datetime NOT NULL, "acceptedAt" datetime, "revokedAt" datetime, "createdBy" varchar NOT NULL, "acceptedUserId" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "FK_d2f70b34085c2a72d5261efd8fc" FOREIGN KEY ("createdBy") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION, CONSTRAINT "FK_8a62f9b144f95450ec03bdf1aa4" FOREIGN KEY ("acceptedUserId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_5604dcf00021f85cfa07811fd4" ON "profile_invitation" ("tokenHash") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_d2f70b34085c2a72d5261efd8f" ON "profile_invitation" ("createdBy") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_8a62f9b144f95450ec03bdf1aa" ON "profile_invitation" ("acceptedUserId") `
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "profile_invitation"`);
    await queryRunner.query(`DROP TABLE "password_reset"`);
  }
}
