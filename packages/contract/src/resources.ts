/** What a process uses now. Its CPU time is a running total: two readings give the usage between. */
export interface ResourceUsage {
  /** What runs the process, with its version (`Bun 1.4.0`), to compare one with the next. */
  runtime: string;
  /** When the process started (its own clock, epoch ms): a restart begins the CPU total again. */
  startedAt: number;
  /** Physical memory held (resident set), child processes such as FFmpeg left out. */
  rssBytes: number;
  /** User and system CPU time since the process started, every thread included. */
  cpuMs: number;
}

const runtime = process.versions.bun
  ? `Bun ${process.versions.bun}`
  : `Node ${process.versions.node}`;
const startedAt = Math.round(Date.now() - process.uptime() * 1000);

/** This process' usage now. */
export const resourceUsage = (): ResourceUsage => {
  const { user, system } = process.cpuUsage();
  return {
    runtime,
    startedAt,
    rssBytes: process.memoryUsage().rss,
    cpuMs: Math.round((user + system) / 1000),
  };
};
