import { useCallback, useMemo, useRef, useState } from 'react';

type SaveState = 'failed' | 'saved' | 'saving';

/** What the page says about its saves. */
export type SavesState = SaveState | null;

/** Saves one at a time, in the order made, so an older choice never lands after a newer one. */
export type SaveQueue = (save: () => Promise<void>) => void;

export function useSaveQueue(): SaveQueue {
  const last = useRef<Promise<void>>(Promise.resolve());
  return useMemo(() => save => void (last.current = last.current.then(save)), []);
}

export interface Choice<T> {
  /**
   * The choice until its save lands, then null: the profile has it. Kept after a failure, so the
   * page shows what was chosen and the next choice retries it.
   */
  draft: T | null;
  state: SavesState;
  choose: (value: T) => void;
  /** Forget what was chosen and how its save went or goes, such as when it was for something gone. */
  reset: () => void;
}

/** A preference that shows as soon as it is chosen, and of which only the newest choice is saved. */
export function useChoice<T>(queue: SaveQueue, save: (value: T) => Promise<unknown>): Choice<T> {
  const [draft, setDraft] = useState<{ value: T } | null>(null);
  const [state, setState] = useState<SavesState>(null);
  const latest = useRef<{ value: T } | null>(null);
  const reset = useCallback(() => {
    latest.current = null;
    setDraft(null);
    setState(null);
  }, []);
  const choose = (value: T) => {
    const choice = { value };
    latest.current = choice;
    setDraft(choice);
    setState('saving');
    queue(async () => {
      if (latest.current !== choice) return;
      let result: SaveState = 'saved';
      try {
        await save(value);
      } catch {
        result = 'failed';
      }
      if (latest.current !== choice) return;
      setState(result);
      if (result === 'saved') setDraft(null);
    });
  };
  return { draft: draft && draft.value, state, choose, reset };
}

/** What became of several choices together. */
export function savesState(choices: Array<{ state: SavesState }>): SavesState {
  const states = choices.map(({ state }) => state);
  return (['saving', 'failed', 'saved'] as const).find(state => states.includes(state)) ?? null;
}
