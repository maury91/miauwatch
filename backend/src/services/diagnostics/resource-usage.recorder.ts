import { logger } from '@logger';
import type { ResourceUsage } from '@miauwatch/contract';

import type { ResourceUsageBucket, StorageUsageSample } from '@entities/resource-usage.entity';
import type { ResourceService } from '@mytypes/diagnostics.types';
import type { ResourceUsageRepository } from '@repositories/resource-usage.repository';

const SAMPLE_INTERVAL_MS = 60_000;
/** The rows kept: the finest bucket a chart shows. */
export const RESOURCE_BUCKET_MS = 5 * 60_000;
export const RESOURCE_USAGE_RETENTION_DAYS = 30;
/** Readings further apart (a service that was away) say nothing about when the CPU was used. */
const MAX_CPU_GAP_MS = 3 * SAMPLE_INTERVAL_MS;

export interface ResourceUsageRecorderOptions {
  repository: Pick<ResourceUsageRepository, 'add' | 'saveStorage'>;
  /** The COLLECT_DIAGNOSTICS setting, asked at each sample: nothing is measured while it is off. */
  enabled: () => boolean;
  /** Reads each process' usage; one that fails (not connected, too old) is left out. */
  processes: Record<ResourceService, () => Promise<ResourceUsage> | ResourceUsage>;
  storage: () => Promise<Omit<StorageUsageSample, 'at'>>;
  now?: () => number;
}

/** Records the memory, CPU and storage Miauwatch uses, for the diagnostics charts. */
export class ResourceUsageRecorder {
  private readonly now: () => number;
  /** Each process' last reading: its CPU time is a running total. */
  private readonly previous = new Map<ResourceService, ResourceUsage & { readAt: number }>();
  private storageMeasuredFor: number | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private sampling: Promise<void> | null = null;

  constructor(private readonly options: ResourceUsageRecorderOptions) {
    this.now = options.now ?? Date.now;
  }

  start(): void {
    this.timer ??= setInterval(() => void this.sample(), SAMPLE_INTERVAL_MS);
  }

  /** Stops, once a sample under way is written. */
  async close(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.sampling;
  }

  /** Take one sample; joins the one under way. Never rejects: a lost sample is a gap. */
  sample(): Promise<void> {
    this.sampling ??= this.record()
      .catch(error => logger.warn('ResourceUsage', 'Unable to record resource usage', error))
      .finally(() => {
        this.sampling = null;
      });
    return this.sampling;
  }

  private async record(): Promise<void> {
    if (!this.options.enabled()) {
      this.previous.clear();
      return;
    }
    const at = Math.floor(this.now() / RESOURCE_BUCKET_MS) * RESOURCE_BUCKET_MS;
    const services = Object.keys(this.options.processes) as ResourceService[];
    const [rows] = await Promise.all([
      Promise.all(services.map(service => this.read(service, at))),
      this.recordStorage(at),
    ]);
    await this.options.repository.add(rows.filter(row => row !== null));
  }

  private async read(service: ResourceService, at: number): Promise<ResourceUsageBucket | null> {
    let usage: ResourceUsage;
    try {
      usage = await this.options.processes[service]();
    } catch (error) {
      logger.debug('ResourceUsage', `${service} did not report its usage`, error);
      return null;
    }
    const readAt = this.now();
    const last = this.previous.get(service);
    this.previous.set(service, { ...usage, readAt });
    const elapsed = last ? readAt - last.readAt : 0;
    const measured =
      last?.startedAt === usage.startedAt && elapsed > 0 && elapsed <= MAX_CPU_GAP_MS;
    return {
      at,
      service,
      runtime: usage.runtime,
      samples: 1,
      rssSum: usage.rssBytes,
      rssMax: usage.rssBytes,
      cpuMs: measured ? Math.max(0, usage.cpuMs - last.cpuMs) : 0,
      cpuElapsedMs: measured ? elapsed : 0,
    };
  }

  /** Once per bucket: measuring the downloads goes through every stored file. */
  private async recordStorage(at: number): Promise<void> {
    if (this.storageMeasuredFor === at) return;
    try {
      await this.options.repository.saveStorage({ at, ...(await this.options.storage()) });
      this.storageMeasuredFor = at;
    } catch (error) {
      logger.debug('ResourceUsage', 'Storage could not be measured', error);
    }
  }
}
