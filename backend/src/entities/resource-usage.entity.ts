import { Column, Entity, PrimaryColumn } from 'typeorm';

import type { ResourceService } from '@mytypes/diagnostics.types';

/**
 * One process' memory and CPU over 5 minutes, summed so that buckets add up to longer ones. The
 * runtime is part of the key: a server updated within a bucket keeps both versions apart.
 */
@Entity()
export class ResourceUsageBucket {
  /** The bucket's start, epoch ms. */
  @PrimaryColumn({ type: 'integer' })
  at: number;

  @PrimaryColumn({ type: 'varchar', length: 16 })
  service: ResourceService;

  /** What runs the process, with its version (`Bun 1.4.0`). */
  @PrimaryColumn({ type: 'varchar', length: 32 })
  runtime: string;

  @Column({ type: 'integer' })
  samples: number;

  /** The samples' resident memory added up, in bytes: over `samples`, the average. */
  @Column({ type: 'integer' })
  rssSum: number;

  @Column({ type: 'integer' })
  rssMax: number;

  /** CPU time used, and the time it was measured over (0 until a process' second sample). */
  @Column({ type: 'integer' })
  cpuMs: number;

  @Column({ type: 'integer' })
  cpuElapsedMs: number;
}

/** What Miauwatch took on disk at one moment, at most once per 5 minutes. */
@Entity()
export class StorageUsageSample {
  /** The 5-minute bucket it was measured in, epoch ms. */
  @PrimaryColumn({ type: 'integer' })
  at: number;

  /** Null when media-load could not measure it. */
  @Column({ type: 'integer', nullable: true })
  downloadsBytes: number | null;

  @Column({ type: 'integer' })
  databasesBytes: number;

  @Column({ type: 'integer' })
  backupsBytes: number;
}
