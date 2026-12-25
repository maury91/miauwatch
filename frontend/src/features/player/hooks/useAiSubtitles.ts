import { useTranslateSubtitlesMutation } from '@features/player/api/playback.api';
import { mergeCues, type SubtitleCue } from '@features/player/lib/vtt';
import type { SubtitleTranslationResponse } from '@miauwatch/backend';
import { useEffect, useState } from 'react';

/** How soon to ask again while the stretch at the playhead, or one after it, is being translated. */
const PENDING_POLL_MS = 2500;
/** Otherwise: it keeps the translation running ahead of the playhead. */
const POLL_MS = 10_000;

type Range = SubtitleTranslationResponse['ranges'][number];

interface Translation {
  key: string | null;
  cues: SubtitleCue[];
  /** By start; later answers replace what an earlier one said of a range. */
  ranges: ReadonlyMap<number, Range>;
  paused: SubtitleTranslationResponse['paused'];
  failed: boolean;
}

const NOTHING: Translation = {
  key: null,
  cues: [],
  ranges: new Map(),
  paused: null,
  failed: false,
};

// The answers are kept here: the mutation's own state would render the player on every poll
const withoutState = { selectFromResult: () => ({}) };

/**
 * The translated cues of an AI track, gathered as they are made. Asks for the stretch at
 * `position` (seconds, in the track's own time) and the ones after it, again and again: what is
 * missing is translated only with `generate`, and only while it keeps asking.
 */
export function useAiSubtitles({
  candidateId,
  streamingKey,
  position,
  generate,
}: {
  /** The chosen AI track, or null. */
  candidateId: string | null;
  streamingKey: string | null;
  position: number;
  /** The viewer chose the track in this playback. */
  generate: boolean;
}) {
  const [translateSubtitles] = useTranslateSubtitlesMutation(withoutState);
  const [translation, setTranslation] = useState(NOTHING);
  const key = candidateId && streamingKey ? `ai:${candidateId}:${streamingKey}` : null;

  useEffect(() => {
    if (!key || !candidateId || !streamingKey) return;
    let stopped = false;
    let timer: number | undefined;
    const ask = async () => {
      let pending = false;
      try {
        const answer = await translateSubtitles({
          candidateId,
          streamingKey,
          position,
          generate,
        }).unwrap();
        if (stopped) return;
        pending = answer.ranges.some(range => range.status === 'pending');
        setTranslation(previous => {
          const current = previous.key === key ? previous : NOTHING;
          const ranges = new Map(current.ranges);
          for (const range of answer.ranges) ranges.set(range.start, range);
          return {
            key,
            cues: mergeCues(current.cues, answer.cues),
            ranges,
            paused: answer.paused,
            failed: false,
          };
        });
      } catch {
        if (stopped) return;
        setTranslation(previous => ({
          ...(previous.key === key ? previous : NOTHING),
          key,
          failed: true,
        }));
      }
      timer = window.setTimeout(() => void ask(), pending ? PENDING_POLL_MS : POLL_MS);
    };
    void ask();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [key, candidateId, streamingKey, position, generate, translateSubtitles]);

  const current = translation.key === key ? translation : NOTHING;
  const range = [...current.ranges.values()].find(
    ({ start, end }) => start <= position && position < end
  );
  return {
    /** Names the track shown; null without one. */
    key,
    cues: current.cues,
    /**
     * How far the stretch at the playhead is: `error` when the server couldn't be asked, null when
     * it has no dialogue (or nothing is known of it yet and nothing was asked for).
     */
    status:
      range?.status === 'ready'
        ? ('ready' as const)
        : current.failed
          ? ('error' as const)
          : (range?.status ?? (key && generate && !current.key ? ('pending' as const) : null)),
    paused: current.paused,
  };
}
