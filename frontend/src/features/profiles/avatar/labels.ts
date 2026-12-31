import type { FineTune } from '@miauwatch/plushies';
import { type MessageKey, t } from '@shared/i18n';

/** An option value's name, e.g. `hardhat` → "Hard hat"; unknown values are capitalized. */
export function optionLabel(value: string): string {
  const key = `look.option.${value}` as MessageKey;
  const label = t(key);
  return label === key ? value.charAt(0).toUpperCase() + value.slice(1) : label;
}

/** A fur colour's name. */
export function colorLabel(name: string): string {
  const key = `look.color.${name.toLowerCase()}` as MessageKey;
  const label = t(key);
  return label === key ? name : label;
}

/** A fine-tune slider's name. */
export function fineTuneLabel(key: FineTune['key']): string {
  return t(`look.tune.${key}`);
}
