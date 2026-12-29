import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What each profile keeps on the server, its quota and its requests for more. Columns are added
 * by hand: the generator rebuilds tables that other tables reference.
 */
export class AddProfileLibrary1798450340488 implements MigrationInterface {
  name = 'AddProfileLibrary1798450340488';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "profile_library" ("id" varchar PRIMARY KEY NOT NULL, "userId" varchar NOT NULL, "playableKind" varchar(8) NOT NULL, "k" varchar NOT NULL, "sourceId" integer, "f" varchar, "chargedBytes" integer NOT NULL DEFAULT (0), "origin" varchar(16) NOT NULL, "state" varchar(24) NOT NULL, "stateReason" varchar(16), "stateChangedAt" datetime NOT NULL, "completedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "UQ_de7bcfe801ba0b52c9e3f224e42" UNIQUE ("userId", "k"), CONSTRAINT "FK_e0bba53a7dda294b92ab582e3a8" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_ea51bed418455bf9f852e54ebf" ON "profile_library" ("state") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_a605925d549f6ff04cdf01c7f8" ON "profile_library" ("sourceId") `
    );
    await queryRunner.query(
      `CREATE TABLE "storage_request" ("id" varchar PRIMARY KEY NOT NULL, "userId" varchar NOT NULL, "requestedBytes" integer NOT NULL, "m" varchar, "state" varchar(16) NOT NULL DEFAULT ('open'), "resolvedBy" varchar, "resolvedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "FK_5c8e434a727b62fd0d49a8180ab" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_e8ddabab9e59dff8ce7db265a9" ON "storage_request" ("userId") WHERE "state" = 'open'`
    );
    await queryRunner.query(`ALTER TABLE "users" ADD COLUMN "storageQuotaBytes" integer`);
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "canDownload" boolean NOT NULL DEFAULT (1)`
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "autoDownloadWatchlist" boolean NOT NULL DEFAULT (0)`
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "storageNoticeSent" boolean NOT NULL DEFAULT (0)`
    );
    // Profiles that are here already keep what their watchlist does today; new ones choose it
    await queryRunner.query(`UPDATE "users" SET "autoDownloadWatchlist" = 1`);
    await queryRunner.query(
      `ALTER TABLE "profile_invitation" ADD COLUMN "storageQuotaBytes" integer`
    );
    await queryRunner.query(
      `ALTER TABLE "profile_invitation" ADD COLUMN "canDownload" boolean NOT NULL DEFAULT (1)`
    );
    // A notification about storage has no title; nothing refers to this table
    await queryRunner.query(`DROP INDEX "IDX_039c7fcba309434f48b3ffaa58"`);
    await queryRunner.query(`DROP INDEX "IDX_b142beadffd32dfe9c1afc1c28"`);
    await queryRunner.query(
      `CREATE TABLE "temporary_notification" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "userId" varchar NOT NULL, "dedupeKey" varchar(40) NOT NULL, "type" varchar(40) NOT NULL, "mediaType" varchar(8), "mediaId" integer, "a" varchar NOT NULL, "b" varchar NOT NULL, "seasonNumber" integer, "episodeNumber" integer, "quality" varchar(8), "sourceType" varchar(8), "previousSourceType" varchar(8), "readAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "UQ_f260e755ecee379407534d15ae6" UNIQUE ("userId", "dedupeKey"), CONSTRAINT "FK_1ced25315eb974b73391fb1c81b" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
    );
    await queryRunner.query(
      `INSERT INTO "temporary_notification"("id", "userId", "dedupeKey", "type", "mediaType", "mediaId", "a", "b", "seasonNumber", "episodeNumber", "quality", "sourceType", "previousSourceType", "readAt", "createdAt") SELECT "id", "userId", "dedupeKey", "type", "mediaType", "mediaId", "a", "b", "seasonNumber", "episodeNumber", "quality", "sourceType", "previousSourceType", "readAt", "createdAt" FROM "notification"`
    );
    await queryRunner.query(`DROP TABLE "notification"`);
    await queryRunner.query(`ALTER TABLE "temporary_notification" RENAME TO "notification"`);
    await queryRunner.query(
      `CREATE INDEX "IDX_039c7fcba309434f48b3ffaa58" ON "notification" ("userId", "createdAt") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_b142beadffd32dfe9c1afc1c28" ON "notification" ("userId", "readAt") `
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_039c7fcba309434f48b3ffaa58"`);
    await queryRunner.query(`DROP INDEX "IDX_b142beadffd32dfe9c1afc1c28"`);
    await queryRunner.query(
      `CREATE TABLE "temporary_notification" ("id" integer PRIMARY KEY AUTOINCREMENT NOT NULL, "userId" varchar NOT NULL, "dedupeKey" varchar(40) NOT NULL, "type" varchar(40) NOT NULL, "mediaType" varchar(8) NOT NULL, "mediaId" integer NOT NULL, "a" varchar NOT NULL, "b" varchar NOT NULL, "seasonNumber" integer, "episodeNumber" integer, "quality" varchar(8), "sourceType" varchar(8), "previousSourceType" varchar(8), "readAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "UQ_f260e755ecee379407534d15ae6" UNIQUE ("userId", "dedupeKey"), CONSTRAINT "FK_1ced25315eb974b73391fb1c81b" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`
    );
    await queryRunner.query(
      `INSERT INTO "temporary_notification"("id", "userId", "dedupeKey", "type", "mediaType", "mediaId", "a", "b", "seasonNumber", "episodeNumber", "quality", "sourceType", "previousSourceType", "readAt", "createdAt") SELECT "id", "userId", "dedupeKey", "type", "mediaType", "mediaId", "a", "b", "seasonNumber", "episodeNumber", "quality", "sourceType", "previousSourceType", "readAt", "createdAt" FROM "notification" WHERE "mediaId" IS NOT NULL`
    );
    await queryRunner.query(`DROP TABLE "notification"`);
    await queryRunner.query(`ALTER TABLE "temporary_notification" RENAME TO "notification"`);
    await queryRunner.query(
      `CREATE INDEX "IDX_039c7fcba309434f48b3ffaa58" ON "notification" ("userId", "createdAt") `
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_b142beadffd32dfe9c1afc1c28" ON "notification" ("userId", "readAt") `
    );
    await queryRunner.query(`ALTER TABLE "profile_invitation" DROP COLUMN "canDownload"`);
    await queryRunner.query(`ALTER TABLE "profile_invitation" DROP COLUMN "storageQuotaBytes"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "storageNoticeSent"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "autoDownloadWatchlist"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "canDownload"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "storageQuotaBytes"`);
    await queryRunner.query(`DROP TABLE "storage_request"`);
    await queryRunner.query(`DROP TABLE "profile_library"`);
  }
}
