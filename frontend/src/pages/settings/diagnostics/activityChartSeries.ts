import { type ChartSeries } from '@features/diagnostics/lib/chart-math';
import { MAX_SERIES, SERIES_COLORS } from '@features/diagnostics/ui/chartPalette';
import type {
  ProviderSearchChartDto,
  ProviderSearchCounts,
  ResourcePointDto,
  ResourceService,
  StorageItemView,
} from '@miauwatch/backend';

/** A source's charts cover the day of samples media-load keeps. */
export const SOURCE_CHART_HOURS = 24;

export const ACTIVITY_NAV = {
  torrent: 'diagnostics-torrent',
} as const;

export type Count = keyof ProviderSearchCounts;

/**
 * The providers as series: the busiest apart (up to the palette's slots), the rest as "Other" in
 * the last one. Colors follow the provider's place among them by name, so a provider keeps its
 * color across the three charts and when another one gets busier.
 */
export function providerSeries(
  chart: ProviderSearchChartDto,
  count: Count,
  otherLabel: string
): ChartSeries[] {
  const apart =
    chart.providers.length > MAX_SERIES
      ? chart.providers.slice(0, MAX_SERIES - 1)
      : chart.providers;
  const shown = [...apart].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const ids = new Set(shown.map(provider => provider.id));
  const series: ChartSeries[] = shown.map((provider, index) => ({
    id: provider.id,
    label: provider.name,
    color: SERIES_COLORS[index]!,
    values: chart.points.map(point => point.providers[provider.id]?.[count] ?? 0),
  }));
  if (chart.providers.length > shown.length)
    series.push({
      id: 'other',
      label: otherLabel,
      color: SERIES_COLORS[MAX_SERIES - 1],
      values: chart.points.map(point =>
        Object.entries(point.providers)
          .filter(([id]) => !ids.has(id))
          .reduce((sum, [, counts]) => sum + counts[count], 0)
      ),
    });
  return series;
}

/** The recorded processes in the order of their series, so each keeps its color. */
const RESOURCE_SERVICES: readonly ResourceService[] = [
  'server',
  'media-load',
  'sources',
  'catalog',
  'list',
];

/** Each process that reported in the period as a series; null where it did not. */
export function resourceSeries(
  points: ResourcePointDto[],
  value: 'cpuPercent' | 'ramBytes',
  label: (service: ResourceService) => string
): ChartSeries[] {
  return RESOURCE_SERVICES.flatMap((service, index) => {
    const values = points.map(point => point.services[service]?.[value] ?? null);
    return values.some(entry => entry !== null)
      ? [{ id: service, label: label(service), color: SERIES_COLORS[index]!, values }]
      : [];
  });
}

/** A size on a chart's axis, in the unit of the axis' top, so every tick reads in one unit. */
export function bytesAxisText(bytes: number, top: number, locale: string): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const unit =
    top >= 1 ? Math.min(units.length - 1, Math.floor(Math.log(top) / Math.log(1024))) : 0;
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return `${format.format(bytes / 1024 ** unit)} ${units[unit]}`;
}

/** The torrent's name in pickers: the title, and the episodes for a show. */
export const storageItemName = (item: StorageItemView) =>
  item.kind !== 'movie' && item.subtitle ? `${item.title} (${item.subtitle})` : item.title;
