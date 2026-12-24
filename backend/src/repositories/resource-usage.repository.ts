import type { Repository } from 'typeorm';
import { LessThan } from 'typeorm';

import type { Database } from '@database/database';
import { ResourceUsageBucket, StorageUsageSample } from '@entities/resource-usage.entity';
import type { ResourceRuntimeDto, ResourceService } from '@mytypes/diagnostics.types';

/** One process' usage in a chart's bucket. */
export interface ServiceUsage {
  at: number;
  service: ResourceService;
  ramBytes: number;
  cpuPercent: number | null;
}

/** The average memory and the CPU as a percentage of one core, over the rows grouped. */
const AVERAGES = `CAST(ROUND(SUM("rssSum") * 1.0 / SUM("samples")) AS INTEGER) AS "ramBytes",
  ROUND(SUM("cpuMs") * 100.0 / NULLIF(SUM("cpuElapsedMs"), 0), 1) AS "cpuPercent"`;

export class ResourceUsageRepository {
  private readonly usage: Repository<ResourceUsageBucket>;
  private readonly storage: Repository<StorageUsageSample>;

  constructor(private readonly database: Database) {
    this.usage = database.getRepository(ResourceUsageBucket);
    this.storage = database.getRepository(StorageUsageSample);
  }

  /** Add samples to their buckets, if still `wanted` once it is this write's turn. */
  async add(rows: ResourceUsageBucket[], wanted: () => boolean = () => true): Promise<void> {
    if (!rows.length) return;
    await this.database.transaction(async manager => {
      if (!wanted()) return;
      for (const row of rows)
        await manager.query(
          `INSERT INTO "resource_usage_bucket"
             ("at", "service", "runtime", "samples", "rssSum", "rssMax", "cpuMs", "cpuElapsedMs")
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT ("at", "service", "runtime") DO UPDATE SET
             "samples" = "samples" + excluded."samples",
             "rssSum" = "rssSum" + excluded."rssSum",
             "rssMax" = MAX("rssMax", excluded."rssMax"),
             "cpuMs" = "cpuMs" + excluded."cpuMs",
             "cpuElapsedMs" = "cpuElapsedMs" + excluded."cpuElapsedMs"`,
          [
            row.at,
            row.service,
            row.runtime,
            row.samples,
            row.rssSum,
            row.rssMax,
            row.cpuMs,
            row.cpuElapsedMs,
          ]
        );
    });
  }

  /** Save a measurement, if still `wanted` once it is this write's turn. */
  async saveStorage(sample: StorageUsageSample, wanted: () => boolean = () => true): Promise<void> {
    await this.database.transaction(async manager => {
      if (wanted()) await manager.upsert(StorageUsageSample, sample, ['at']);
    });
  }

  /** Each process' usage since, in buckets of `bucketMs`. */
  async byService(since: number, bucketMs: number): Promise<ServiceUsage[]> {
    return this.usage.query(
      `SELECT "at" - "at" % CAST(? AS INTEGER) AS "at", "service", ${AVERAGES}
       FROM "resource_usage_bucket" WHERE "at" >= ?
       GROUP BY 1, "service" ORDER BY 1`,
      [bucketMs, since]
    );
  }

  /** Each process' usage since by the runtime it ran on, the oldest first. */
  async byRuntime(since: number): Promise<ResourceRuntimeDto[]> {
    return this.usage.query(
      `SELECT "service", "runtime", ${AVERAGES}, MAX("rssMax") AS "peakRamBytes",
         SUM("samples") AS "minutes"
       FROM "resource_usage_bucket" WHERE "at" >= ?
       GROUP BY "service", "runtime" ORDER BY "service", MIN("at")`,
      [since]
    );
  }

  async storageSince(since: number): Promise<StorageUsageSample[]> {
    return this.storage
      .createQueryBuilder('sample')
      .where('sample.at >= :since', { since })
      .orderBy('sample.at')
      .getMany();
  }

  /** Delete the history before `cutoff` (epoch ms). Returns the rows deleted. */
  async deleteBefore(cutoff: number): Promise<number> {
    const usage = await this.usage.delete({ at: LessThan(cutoff) });
    const storage = await this.storage.delete({ at: LessThan(cutoff) });
    return (usage.affected ?? 0) + (storage.affected ?? 0);
  }
}
