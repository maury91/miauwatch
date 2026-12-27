/**
 * A synced track built by real FFmpeg lines up with A: B (a dub, cut, shifted and sped up) goes
 * through `syncedFilter` with the map of its edit, and the result is measured against A, which
 * must find one piece with no offset and no speed change. Skipped where FFmpeg is not installed
 * (it is in the media-load image).
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { syncedFilter, syncedReadStart } from '@miauwatch/service-contracts';
import { afterAll, describe, expect, it } from 'bun:test';

import { measureAudio } from '../../src/av-sync/measure';
import { onsetEnvelope, PCM_RATE } from '../../src/av-sync/onsets';
import type { SyncPiece } from '../../src/av-sync/types';
import { dialogue, edit, effects, mix } from '../av-sync/synthetic';

const ffmpeg = process.env.FFMPEG_PATH ?? Bun.which('ffmpeg');
const LENGTH = 600;

/** 16-bit mono WAV of `pcm` at the envelope's rate. */
function wav(pcm: Float32Array): Buffer {
  const data = Buffer.alloc(pcm.length * 2);
  pcm.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(PCM_RATE, 24);
  header.writeUInt32LE(PCM_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

describe.skipIf(!ffmpeg)('synced track through FFmpeg', () => {
  const root = mkdtemp(join(tmpdir(), 'synced-ffmpeg-'));
  afterAll(async () => rm(await root, { recursive: true, force: true }));

  const stem = effects(LENGTH, 1);
  const original = mix(stem, dialogue(LENGTH, 2));
  const dub = mix(stem, dialogue(LENGTH, 3));
  const other = mix(effects(LENGTH + 120, 11), dialogue(LENGTH + 120, 12));

  /**
   * B's audio laid onto A's timeline by FFmpeg, as mono PCM at the envelope's rate; from `start`
   * as a live conversion runs it (B seeked, `-copyts -start_at_zero`), with the first frame's
   * time on A's timeline. With `fill`, A's own audio is read too, from `fill.from` when live, and
   * heard where B has nothing.
   */
  async function laid(
    b: Float32Array,
    pieces: SyncPiece[],
    start = 0,
    fill?: { a: Float32Array; from?: number }
  ): Promise<{ pcm: Float32Array; firstSeconds: number }> {
    const dir = await root;
    const input = join(dir, 'b.wav');
    await writeFile(input, wav(b));
    const output = join(dir, 'out.pcm');
    const live =
      start > 0
        ? ['-copyts', '-start_at_zero', '-ss', String(syncedReadStart({ pieces }, LENGTH, start))]
        : [];
    const main = join(dir, 'a.wav');
    if (fill) await writeFile(main, wav(fill.a));
    const mainInput = fill
      ? [...(start > 0 ? ['-copyts', '-start_at_zero', '-ss', String(fill.from)] : []), '-i', main]
      : [];
    const graph = syncedFilter(
      { audioIndex: 0, pieces, channels: 2, ...(fill ? { fillIndex: 0 } : {}) },
      fill ? 1 : 0,
      LENGTH,
      's0',
      start
    );
    const run = async (...out: string[]) => {
      const child = Bun.spawn(
        [
          ffmpeg!,
          '-nostdin',
          '-loglevel',
          'error',
          '-y',
          ...mainInput,
          ...live,
          '-i',
          input,
          '-filter_complex',
          graph,
          '-map',
          '[s0]',
          '-ac',
          '1',
          '-ar',
          String(PCM_RATE),
          ...out,
        ],
        { stdout: 'pipe', stderr: 'pipe' }
      );
      const text = await new Response(child.stdout).text();
      if ((await child.exited) !== 0) throw new Error(await new Response(child.stderr).text());
      return text;
    };
    await run('-f', 's16le', output);
    // The first frame's time, in the stream's time base (`#tb 0: 1/8000`)
    const crc = await run('-c:a', 'pcm_s16le', '-f', 'framecrc', '-');
    const base = /#tb 0: (\d+)\/(\d+)/.exec(crc)!;
    const first = crc
      .split('\n')
      .find(line => /^0,/.test(line))!
      .split(',')
      .map(x => x.trim());
    const firstSeconds = (Number(first[1]) * Number(base[1])) / Number(base[2]);
    const bytes = await readFile(output);
    const pcm = new Float32Array(bytes.length / 2);
    for (let i = 0; i < pcm.length; i++) pcm[i] = bytes.readInt16LE(i * 2) / 32768;
    return { pcm, firstSeconds };
  }

  it('undoes an offset, a PAL speed-up and a cut', async () => {
    const rate = 25 / 24;
    const firstEnd = -3 + 200 * rate;
    // B starts 3 s into A, runs 4% fast, and has 8 s of its own between the pieces; A has 15 s
    // B lacks.
    const truth: SyncPiece[] = [
      { aStart: 0, aEnd: 200, bStart: -3, rate },
      { aStart: 215, aEnd: LENGTH, bStart: firstEnd + 8, rate },
    ];
    const duration = truth[1]!.bStart + (LENGTH - 215) * rate + 5;
    const { pcm: out, firstSeconds } = await laid(edit(dub, truth, duration, other), truth);
    expect(firstSeconds).toBe(0);
    // Exactly A's length
    expect(Math.abs(out.length / PCM_RATE - LENGTH)).toBeLessThan(0.01);
    const measured = measureAudio(onsetEnvelope(original), onsetEnvelope(out));
    expect(measured.rejected).toBeNull();
    expect(measured.pieces).toHaveLength(1);
    expect(measured.pieces[0]!.rate).toBe(1);
    expect(Math.abs(measured.pieces[0]!.bStart)).toBeLessThan(0.02);
    // Silence where B has nothing: before B starts, and across the scene B lacks
    const loudness = (from: number, to: number) => {
      let sum = 0;
      for (let i = Math.round(from * PCM_RATE); i < Math.round(to * PCM_RATE); i++)
        sum += out[i]! ** 2;
      return Math.sqrt(sum / ((to - from) * PCM_RATE));
    };
    expect(loudness(0.2, 2.8)).toBeLessThan(1e-3);
    expect(loudness(200.2, 214.8)).toBeLessThan(1e-3);
    expect(loudness(220, 230)).toBeGreaterThan(1e-2);
  }, 60_000);

  it('lays the same track from a later start, at that time, as a live conversion does', async () => {
    const truth: SyncPiece[] = [
      { aStart: 0, aEnd: 200, bStart: 7, rate: 1 },
      { aStart: 215, aEnd: LENGTH, bStart: 215, rate: 1 },
    ];
    const b = edit(dub, truth, LENGTH + 10, other);
    const { pcm: whole } = await laid(b, truth);
    for (const start of [250, 205]) {
      const { pcm: live, firstSeconds } = await laid(b, truth, start);
      expect(Math.abs(firstSeconds - start)).toBeLessThan(0.001);
      expect(Math.abs(live.length / PCM_RATE - (LENGTH - start))).toBeLessThan(0.01);
      // Sample for sample what the whole build has from `start` on (within a sample of shift)
      const offset = Math.round(start * PCM_RATE);
      let worst = 0;
      for (let i = PCM_RATE; i < live.length - PCM_RATE; i += 997) {
        const near = Math.min(...[-1, 0, 1].map(d => Math.abs(live[i]! - whole[offset + i + d]!)));
        worst = Math.max(worst, near);
      }
      expect(worst).toBeLessThan(0.02);
    }
  }, 60_000);

  it('plays A’s own audio, in step, where B has nothing', async () => {
    const truth: SyncPiece[] = [
      { aStart: 0, aEnd: 200, bStart: -3, rate: 1 },
      { aStart: 215, aEnd: 590, bStart: 197, rate: 1 },
    ];
    const b = edit(dub, truth, 580, other);
    /** How alike `out` (from `at` seconds of A) and `expected` are over a stretch: 1 is the same. */
    const alike = (
      out: Float32Array,
      at: number,
      expected: Float32Array,
      from: number,
      to: number
    ) => {
      let [xy, xx, yy] = [0, 0, 0];
      for (let i = Math.round(from * PCM_RATE); i < Math.round(to * PCM_RATE); i++) {
        const [x, y] = [out[i - Math.round(at * PCM_RATE)]!, expected[i]!];
        xy += x * y;
        xx += x * x;
        yy += y * y;
      }
      return xx && yy ? xy / Math.sqrt(xx * yy) : 0;
    };
    const { pcm: whole } = await laid(b, truth, 0, { a: original });
    expect(Math.abs(whole.length / PCM_RATE - LENGTH)).toBeLessThan(0.01);
    // Before B starts, across the scene it lacks, and past its end
    for (const [from, to] of [
      [0.2, 2.8],
      [200.2, 214.8],
      [590.2, 599.8],
    ] as const)
      expect(alike(whole, 0, original, from, to)).toBeGreaterThan(0.95);
    // Everywhere else, exactly the dub a track without the fill has
    const { pcm: unfilled } = await laid(b, truth);
    for (const [from, to] of [
      [150, 199.8],
      [215.2, 260],
    ] as const) {
      expect(alike(whole, 0, unfilled, from, to)).toBeGreaterThan(0.9999);
      expect(alike(whole, 0, original, from, to)).toBeLessThan(0.5);
    }
    // Live from inside the scene, with A read from before and from after that point
    for (const from of [201, 207]) {
      const { pcm: live, firstSeconds } = await laid(b, truth, 205, { a: original, from });
      expect(Math.abs(firstSeconds - 205)).toBeLessThan(0.001);
      expect(Math.abs(live.length / PCM_RATE - (LENGTH - 205))).toBeLessThan(0.01);
      expect(alike(live, 205, original, Math.max(from, 205) + 0.2, 214.8)).toBeGreaterThan(0.95);
      expect(alike(live, 205, unfilled, 215.2, 260)).toBeGreaterThan(0.95);
    }
  }, 60_000);

  it('keeps B in place when either file ends before a stretch it should be heard in', async () => {
    const truth: SyncPiece[] = [
      { aStart: 0, aEnd: 200, bStart: 0, rate: 1 },
      { aStart: 215, aEnd: 400, bStart: 215, rate: 1 },
      { aStart: 420, aEnd: LENGTH, bStart: 420, rate: 1 },
    ];
    const seconds = (pcm: Float32Array, to: number) => pcm.slice(0, to * PCM_RATE);
    // What full-length files give, through the same resampling
    const { pcm: whole } = await laid(dub, truth, 0, { a: original });
    /** The largest difference from `want` (silence for null) over a stretch, within a sample. */
    const worst = (out: Float32Array, at: number, want: Float32Array | null, span: number[]) => {
      let most = 0;
      for (let i = Math.round(span[0]! * PCM_RATE); i < span[1]! * PCM_RATE; i += 7) {
        const got = out[i - at * PCM_RATE]!;
        const near = [-1, 0, 1].map(d => Math.abs(got - (want ? want[i + d]! : 0)));
        most = Math.max(most, Math.min(...near));
      }
      return most;
    };
    // A's audio ends at 100 s: silence in the scenes B lacks, and B on time after each. From 205,
    // A has nothing at all
    const a = seconds(original, 100);
    for (const start of [0, 50, 205]) {
      const { pcm, firstSeconds } = await laid(dub, truth, start, { a, from: Math.min(start, 98) });
      expect(Math.abs(firstSeconds - start)).toBeLessThan(0.001);
      expect(Math.abs(pcm.length / PCM_RATE - (LENGTH - start))).toBeLessThan(0.01);
      expect(worst(pcm, start, null, [Math.max(200, start) + 0.2, 214.8])).toBeLessThan(1e-3);
      expect(worst(pcm, start, null, [400.2, 419.8])).toBeLessThan(1e-3);
      expect(worst(pcm, start, whole, [215.2, 399.8])).toBeLessThan(0.02);
      expect(worst(pcm, start, whole, [420.2, 599.8])).toBeLessThan(0.02);
    }
    // B's file ends at 300 s, before its last piece: A is still heard, on time, between them
    const { pcm } = await laid(seconds(dub, 300), truth, 0, { a: original });
    expect(Math.abs(pcm.length / PCM_RATE - LENGTH)).toBeLessThan(0.01);
    expect(worst(pcm, 0, whole, [215.2, 299.8])).toBeLessThan(0.02);
    expect(worst(pcm, 0, null, [300.2, 399.8])).toBeLessThan(1e-3);
    expect(worst(pcm, 0, whole, [400.2, 419.8])).toBeLessThan(0.02);
    expect(worst(pcm, 0, null, [420.2, 599.8])).toBeLessThan(1e-3);
  }, 60_000);
});
