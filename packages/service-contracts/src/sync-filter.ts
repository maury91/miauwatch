import type { RemuxSyncedTrack } from './media-load.js';

/** Sample rate a synced track is built at, so its pieces and silences concatenate. */
const SYNCED_RATE = 48_000;
/** Shorter gaps are rounding between the map and the file's length, not missing scenes. */
const MIN_FILL_SECONDS = 0.05;

type Part =
  /** A's span `[gapFrom, gapTo)`, where B has nothing. */
  | { gapFrom: number; gapTo: number }
  /** B's span `[from, to)`, re-timed by `rate` to last `span` seconds of A. */
  | { from: number; to: number; rate: number; span: number };

/**
 * What a sync map lays onto A's timeline from `start` to `durationSeconds`: B's spans and the
 * gaps between them, in order: before B starts (a negative `bStart`), across scenes B lacks, and
 * past B's last piece.
 */
function parts(
  track: Pick<RemuxSyncedTrack, 'pieces'>,
  durationSeconds: number,
  start: number
): Part[] {
  const out: Part[] = [];
  let cursor = start;
  for (const piece of [...track.pieces].sort((x, y) => x.aStart - y.aStart)) {
    const aEnd = Math.min(piece.aEnd, durationSeconds);
    const aFrom = Math.max(piece.aStart, cursor, piece.aStart - piece.bStart / piece.rate);
    if (aEnd <= aFrom) continue;
    const from = piece.bStart + (aFrom - piece.aStart) * piece.rate;
    const to = piece.bStart + (aEnd - piece.aStart) * piece.rate;
    if (aFrom > cursor) out.push({ gapFrom: cursor, gapTo: aFrom });
    out.push({ from, to, rate: piece.rate, span: aEnd - aFrom });
    cursor = aEnd;
  }
  if (durationSeconds > cursor) out.push({ gapFrom: cursor, gapTo: durationSeconds });
  return out;
}

/**
 * Where B has to be read from to lay its track onto A from `start` on (seconds of B's own
 * timeline, `lead` earlier so a seek landing a little late still covers it); null when B has
 * nothing past `start`.
 */
export function syncedReadStart(
  track: Pick<RemuxSyncedTrack, 'pieces'>,
  durationSeconds: number,
  start: number,
  lead = 2
): number | null {
  const first = parts(track, durationSeconds, start).find(part => 'from' in part);
  return first && 'from' in first ? Math.max(0, first.from - lead) : null;
}

const seconds = (value: number) => value.toFixed(6);

/**
 * The FFmpeg filter graph laying B's track (from input `input`) onto A's timeline into
 * `[output]`. Each piece of the map takes B's span for it, re-timed by `atempo` (the pitch stays
 * as B has it) and held to exactly the piece's length so rounding never adds up across pieces.
 * Where A plays and B has nothing, A's own `fillIndex` track (input 0) is
 * heard, or silence without one. Silence also fills whatever either file turns out to lack.
 *
 * From the start (a remux, `start` 0), B is put on its file's timeline as the measurement heard
 * it (`aresample=async=1:first_pts=0`) and the track starts at 0. From `start` on (a live
 * conversion after a seek, run with `-copyts -start_at_zero`, B read from
 * {@link syncedReadStart}), B's frames already carry its file's times and the track is placed at
 * `start` on A's timeline.
 */
export function syncedFilter(
  track: Pick<RemuxSyncedTrack, 'audioIndex' | 'channels' | 'fillIndex' | 'pieces'>,
  input: number,
  durationSeconds: number,
  output: string,
  start = 0
): string {
  const layout = (track.channels ?? 2) >= 6 ? '5.1' : 'stereo';
  const label = output.replace(/\W/g, '');
  const laid = parts(track, durationSeconds, start);
  const spans = laid.filter(part => 'from' in part);
  const filled = (part: Part) =>
    track.fillIndex !== undefined &&
    'gapFrom' in part &&
    part.gapTo - part.gapFrom >= MIN_FILL_SECONDS;
  const fills = laid.filter(filled);
  const chains: string[] = [];
  const labels: string[] = [];
  if (spans.length) {
    const splits = spans.map((_, index) => `[${label}b${index}]`).join('');
    chains.push(
      `[${input}:a:${track.audioIndex}]aresample=async=1${start > 0 ? '' : ':first_pts=0'},` +
        `aformat=sample_fmts=fltp:sample_rates=${SYNCED_RATE}:channel_layouts=${layout},` +
        `asplit=${spans.length}${splits}`
    );
  }
  if (fills.length) {
    const splits = fills.map((_, index) => `[${label}a${index}]`).join('');
    // Counted from `start`, with silence up to A's first frame when it is read from after it. FFmpeg
    // fails on a `first_pts` as large as `start` itself.
    chains.push(
      `[0:a:${track.fillIndex}]${start > 0 ? `atrim=start=${seconds(start)},asetpts=PTS-${seconds(start)}/TB,` : ''}` +
        `aresample=${SYNCED_RATE}:async=1:first_pts=0,` +
        `aformat=sample_fmts=fltp:sample_rates=${SYNCED_RATE}:channel_layouts=${layout},` +
        `asplit=${fills.length}${splits}`
    );
  }
  /**
   * One part, exactly `length` long: `chain`, with silence for what it lacks. The silence is a
   * stream of its own, not `apad`: when a file ends before the part, `chain` gives no frame at
   * all, and `apad` then makes frames without a time, on which FFmpeg gives up.
   */
  const padded = (chain: string, length: string, name: string) => {
    const inner = name.slice(1, -1);
    chains.push(
      `${chain}[${inner}h]`,
      `anullsrc=r=${SYNCED_RATE}:cl=${layout},atrim=duration=${length},aformat=sample_fmts=fltp[${inner}q]`,
      `[${inner}h][${inner}q]concat=n=2:v=0:a=1,atrim=end=${length}${name}`
    );
  };
  let span = 0;
  let fill = 0;
  for (const [index, part] of laid.entries()) {
    const name = `[${label}p${index}]`;
    labels.push(name);
    if ('gapFrom' in part) {
      const length = seconds(part.gapTo - part.gapFrom);
      if (filled(part)) {
        const [from, to] = [seconds(part.gapFrom - start), seconds(part.gapTo - start)];
        padded(
          `[${label}a${fill++}]atrim=start=${from}:end=${to},asetpts=PTS-STARTPTS`,
          length,
          name
        );
      } else {
        chains.push(
          `anullsrc=r=${SYNCED_RATE}:cl=${layout},atrim=duration=${length},` +
            `aformat=sample_fmts=fltp${name}`
        );
      }
      continue;
    }
    const tempo = Math.abs(part.rate - 1) > 1e-9 ? `,atempo=${part.rate.toFixed(9)}` : '';
    padded(
      `[${label}b${span++}]atrim=start=${seconds(part.from)}:end=${seconds(part.to)},` +
        `asetpts=PTS-STARTPTS${tempo}`,
      seconds(part.span),
      name
    );
  }
  // Nothing of A left to lay a track onto
  if (!labels.length) {
    chains.push(`anullsrc=r=${SYNCED_RATE}:cl=${layout},aformat=sample_fmts=fltp[${label}p0]`);
    labels.push(`[${label}p0]`);
  }
  const length = Math.max(0, durationSeconds - start);
  chains.push(
    `${labels.join('')}concat=n=${labels.length}:v=0:a=1,` +
      `apad=whole_dur=${seconds(length)},atrim=end=${seconds(length)}` +
      `${start > 0 ? `,asetpts=PTS+${seconds(start)}/TB` : ''}[${label}]`
  );
  return chains.join(';');
}
