import { t } from '@shared/i18n';

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB', 'ZiB', 'YiB'];

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return t('storage.unavailable');
  }
  if (bytes === 0) return '0 B';

  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), UNITS.length - 1);
  const value = bytes / 1024 ** unitIndex;
  const formattedValue = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(
    value
  );

  return `${formattedValue} ${UNITS[unitIndex]}`;
}
