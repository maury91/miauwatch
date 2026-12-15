import type { MediaDto } from '@miauwatch/backend';
import { batch, computed, type ReadonlySignal, signal } from '@preact/signals-react';
import { useSignals } from '@preact/signals-react/runtime';

const HERO_SETTLE_MS = 300;

interface RowState {
  focused: boolean;
  first: number;
  items?: MediaDto[];
}

// The TV bundle has no signals transform. Track just the read and close the
// hook's scope immediately, including when a recycled slot switches signals.
export function useHomeValue<T>(source: ReadonlySignal<T>): T {
  const tracking = useSignals(2);
  try {
    return source.value;
  } finally {
    tracking.f();
  }
}

export function createHomeSignals(count: number) {
  const selected = signal(0);
  const rows = Array.from({ length: count }, (_, index) =>
    signal<RowState>({ focused: index === 0, first: 0 })
  );
  const settled = signal({ row: 0, col: 0 });
  const hero = computed(() => {
    const { row, col } = settled.value;
    return rows[row]?.value.items?.[col];
  });
  let timer: ReturnType<typeof setTimeout> | undefined;

  function publish(index: number, items: MediaDto[]) {
    rows[index].value = { ...rows[index].peek(), items };
  }

  /**
   * Moves focus by a direction key. Returns false at an edge it can't cross (Left on a row's first
   * card, Up on the first row), so the page can move focus past it (Left into the rail).
   */
  function move(key: string): boolean {
    const index = selected.peek();
    const row = rows[index];
    if (!row) return false;
    const current = row.peek();
    const col = current.first;
    if (key === 'right' && col + 1 < (current.items?.length ?? 0)) {
      row.value = { ...current, first: col + 1 };
    } else if (key === 'left' && col > 0) {
      row.value = { ...current, first: col - 1 };
    } else {
      const next = key === 'down' ? index + 1 : key === 'up' ? index - 1 : index;
      if (next === index || !rows[next]) return false;
      batch(() => {
        row.value = { ...current, focused: false };
        rows[next].value = { ...rows[next].peek(), focused: true };
        selected.value = next;
      });
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      const row = selected.peek();
      settled.value = { row, col: rows[row].peek().first };
    }, HERO_SETTLE_MS);
    return true;
  }

  return { rows, selected, hero, publish, move, dispose: () => clearTimeout(timer) };
}

export type HomeSignals = ReturnType<typeof createHomeSignals>;
