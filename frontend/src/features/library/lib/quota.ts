import type { SelectItems } from '@shared/design-system/option-list/selectItems';
import type { Translate } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';

const GIB = 1024 ** 3;
/** The sizes offered for a profile's storage. */
const SIZES = [10, 25, 50, 100, 200, 500, 1024, 2048, 4096].map(size => size * GIB);

/** The select value for a profile without a limit. */
const UNLIMITED = 'unlimited';

export const quotaValue = (bytes: number | null): string =>
  bytes === null ? UNLIMITED : String(bytes);
export const quotaFromValue = (value: string): number | null =>
  value === UNLIMITED ? null : Number(value);

/** The offered sizes, with the one in use when it is not among them. */
export function quotaItems(t: Translate, current: number | null): SelectItems {
  return [{ value: UNLIMITED, label: t('library.unlimited') }, ...sizeItems(current)];
}

/** Only the sizes above `quota`, for asking for more. */
export const largerSizes = (quota: number): number[] => {
  const larger = SIZES.filter(size => size > quota);
  return larger.length ? larger : [quota * 2];
};

export const sizeItems = (extra: number | null, sizes = SIZES) =>
  (extra === null || sizes.includes(extra) ? sizes : [...sizes, extra].sort((a, b) => a - b)).map(
    size => ({ value: String(size), label: formatBytes(size) })
  );
