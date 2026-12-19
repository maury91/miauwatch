import type { SourceJourneyEvent } from '@entities/source-journey.entity';
import type { Percentiles, ProviderContributionDto } from '@mytypes/diagnostics.types';
import type { SourceJourneyStats } from '@repositories/source-journey.repository';

interface SearchData {
  providers?: Record<string, { candidates?: number; firstMs?: number }>;
  providersSearched?: string[];
  providersFailed?: string[];
  providersSkipped?: string[];
  providerTimings?: Record<string, { outcome?: string; durationMs?: number; releases?: number }>;
}

interface SelectionData {
  candidates?: Array<{ id?: number; provider?: string }>;
}

interface Tally {
  searches: number;
  searched: number;
  failed: number;
  skipped: number;
  notNeeded: number;
  answered: number;
  releases: number;
  durations: number[];
  firstReleases: number[];
  picked: number;
  played: number;
  proven: number;
  failedOver: number;
}

const tally = (): Tally => ({
  searches: 0,
  searched: 0,
  failed: 0,
  skipped: 0,
  notNeeded: 0,
  answered: 0,
  releases: 0,
  durations: [],
  firstReleases: [],
  picked: 0,
  played: 0,
  proven: 0,
  failedOver: 0,
});

const parse = <T>(data: string | null): T | null => {
  if (!data) return null;
  try {
    return JSON.parse(data) as T;
  } catch {
    return null;
  }
};

/**
 * What each provider brought to the journeys: how often it was asked and answered (and how fast),
 * how often its release was the one picked, and how the sources picked from it fared once played.
 * A source's provider is the one its selection step recorded.
 */
export function providerContribution(
  journeys: SourceJourneyStats[],
  steps: SourceJourneyEvent[],
  percentiles: (values: number[]) => Percentiles
): ProviderContributionDto[] {
  const byProvider = new Map<string, Tally>();
  const of = (provider: string) => {
    let entry = byProvider.get(provider);
    if (!entry) byProvider.set(provider, (entry = tally()));
    return entry;
  };
  /** Each journey's sources and the provider each was picked from. */
  const sourceProvider = new Map<string, Map<number, string>>();
  const failovers: SourceJourneyEvent[] = [];

  for (const step of steps) {
    if (step.type === 'search') {
      const data = parse<SearchData>(step.data);
      if (!data) continue;
      const releases = data.providers ?? {};
      const timings = data.providerTimings;
      const asked = new Set([
        ...Object.keys(releases),
        ...(data.providersSearched ?? []),
        ...(data.providersFailed ?? []),
        ...(data.providersSkipped ?? []),
        ...Object.keys(timings ?? {}),
      ]);
      for (const provider of asked) {
        const entry = of(provider);
        const timing = timings?.[provider];
        if (timing?.outcome === 'not_needed') {
          entry.notNeeded++;
          continue;
        }
        entry.searches++;
        if (data.providersFailed?.includes(provider) || timing?.outcome === 'failed')
          entry.failed++;
        else if (data.providersSkipped?.includes(provider) || timing?.outcome === 'skipped')
          entry.skipped++;
        else if (data.providersSearched?.includes(provider) || timing?.outcome === 'searched')
          entry.searched++;
        const found = releases[provider];
        if (found?.candidates) {
          entry.answered++;
          entry.releases += found.candidates;
          if (typeof found.firstMs === 'number') entry.firstReleases.push(found.firstMs);
        }
        if (timing?.outcome === 'searched' && typeof timing.durationMs === 'number')
          entry.durations.push(timing.durationMs);
      }
    } else if (step.type === 'selection') {
      const data = parse<SelectionData>(step.data);
      const picked = data?.candidates?.find(candidate => candidate.id === step.sourceId);
      if (!picked?.provider || step.sourceId === null) continue;
      of(picked.provider).picked++;
      let sources = sourceProvider.get(step.journeyId);
      if (!sources) sourceProvider.set(step.journeyId, (sources = new Map()));
      sources.set(step.sourceId, picked.provider);
    } else if (step.type === 'failover') failovers.push(step);
  }

  for (const step of failovers) {
    const provider =
      step.sourceId !== null ? sourceProvider.get(step.journeyId)?.get(step.sourceId) : undefined;
    if (provider) of(provider).failedOver++;
  }
  for (const journey of journeys) {
    if (journey.kind !== 'play' || journey.finalSourceId === null || !journey.sessions) continue;
    const provider = sourceProvider.get(journey.id)?.get(journey.finalSourceId);
    if (!provider) continue;
    of(provider).played++;
    if (journey.provenAt) of(provider).proven++;
  }

  return [...byProvider.entries()]
    .map(([provider, entry]) => ({
      provider,
      searches: entry.searches,
      searched: entry.searched,
      failed: entry.failed,
      skipped: entry.skipped,
      notNeeded: entry.notNeeded,
      answered: entry.answered,
      releases: entry.releases,
      durationMs: percentiles(entry.durations),
      firstReleaseMs: percentiles(entry.firstReleases),
      picked: entry.picked,
      played: entry.played,
      proven: entry.proven,
      failedOver: entry.failedOver,
    }))
    .sort(
      (left, right) =>
        right.picked - left.picked ||
        right.searches - left.searches ||
        left.provider.localeCompare(right.provider)
    );
}
