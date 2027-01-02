import { randomUUID } from 'node:crypto';

import type { MigrationInterface, QueryRunner } from 'typeorm';

const GIB = 1024 ** 3;

/**
 * Profiles share storage in pools instead of having a limit each. There are two to start with:
 * those who had a limit of their own join the limited one, as new profiles do, and the others the
 * one without. Whoever could hold nothing at all keeps downloading nothing by itself.
 */
export class AddStoragePools1798888196109 implements MigrationInterface {
  name = 'AddStoragePools1798888196109';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "storage_pool" ("id" varchar PRIMARY KEY NOT NULL, "name" varchar(40) NOT NULL, "position" integer NOT NULL, "maxBytes" integer, "guaranteedBytes" integer NOT NULL DEFAULT (0), "isDefault" boolean NOT NULL DEFAULT (0), "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`
    );
    const [friends, testers] = [randomUUID(), randomUUID()];
    await queryRunner.query(
      `INSERT INTO "storage_pool" ("id", "name", "position", "maxBytes", "guaranteedBytes", "isDefault")
       VALUES (?, 'Friends', 0, NULL, 0, 0), (?, 'Testers', 1, ?, ?, 1)`,
      [friends, testers, 75 * GIB, 30 * GIB]
    );

    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "storagePoolId" varchar`);
    await queryRunner.query(
      `UPDATE "users" SET "storagePoolId" = CASE WHEN "storageQuotaBytes" IS NULL THEN ? ELSE ? END`,
      [friends, testers]
    );
    await queryRunner.query(`UPDATE "users" SET "canDownload" = 0 WHERE "storageQuotaBytes" = 0`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "storageQuotaBytes"`);

    // Invitations without a pool lead to the one new profiles join
    await queryRunner.query(`ALTER TABLE "profile_invitation" ADD COLUMN "storagePoolId" varchar`);
    await queryRunner.query(
      `UPDATE "profile_invitation" SET "canDownload" = 0 WHERE "storageQuotaBytes" = 0`
    );
    await queryRunner.query(`ALTER TABLE "profile_invitation" DROP COLUMN "storageQuotaBytes"`);

    await queryRunner.query(`ALTER TABLE "storage_request" DROP COLUMN "requestedBytes"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "storage_request" ADD COLUMN "requestedBytes" integer NOT NULL DEFAULT (0)`
    );
    for (const table of ['profile_invitation', 'users']) {
      await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "storageQuotaBytes" integer`);
      await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "storagePoolId"`);
    }
    await queryRunner.query(`DROP TABLE "storage_pool"`);
  }
}
