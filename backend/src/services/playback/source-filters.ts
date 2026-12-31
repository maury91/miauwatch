import { VideoCodec } from '@miauwatch/source-metadata-extractor';

import type { ContentSource } from '@entities/content-source.entity';
import { QUALITIES } from '@entities/content-source.entity';
import { knowsFiles } from '@services/source/source-transport';
import { byPlaybackRank } from '@utils/streaming-score.util';

/**
 * Filter sources that can be streamed without delay: their file list is known and holds a
 * real video.
 *
 * @param sources - Array of movie sources to filter
 * @returns Filtered sources that can be streamed without delay
 */
export function filterStreamableSources(sources: ContentSource[]): ContentSource[] {
  return sources.filter(source => knowsFiles(source) && source.hasVideo !== false);
}

/**
 * Filter sources that are not HEVC/H.265 (if allowHevc is false)
 *
 * @param sources - Array of movie sources to filter
 * @param allowHevc - Whether to allow HEVC/H.265 codecs (default: true)
 * @returns Filtered sources that are not HEVC/H.265 (if allowHevc is false)
 */
export function filterHevcSources(sources: ContentSource[], allowHevc = true): ContentSource[] {
  if (allowHevc) {
    return sources;
  }
  return sources.filter(
    source => source.videoCodec !== VideoCodec.X265 && source.videoCodec !== VideoCodec.X265_10BIT
  );
}

/** The video codecs a client plays: HEVC by `allowHevc`, the rest by ffprobe name when known. */
export interface VideoCodecPreferences {
  allowHevc: boolean;
  /** ffprobe names ("h264", "av1"); unknown (every codec plays) when absent. */
  supportedVideoCodecs?: string[];
}

/** A release's video codec in ffprobe's names; HEVC is left to `allowHevc`. */
const PROBE_VIDEO_CODEC: Record<VideoCodec, string | null> = {
  [VideoCodec.X265]: null,
  [VideoCodec.X265_10BIT]: null,
  [VideoCodec.X264]: 'h264',
  [VideoCodec.X264_10BIT]: 'h264',
  [VideoCodec.AV1]: 'av1',
  [VideoCodec.AV1_10BIT]: 'av1',
  [VideoCodec.VP9]: 'vp9',
  [VideoCodec.VP8]: 'vp8',
  [VideoCodec.XVID]: 'mpeg4',
  [VideoCodec.MPEG4]: 'mpeg4',
  [VideoCodec.MPEG2]: 'mpeg2video',
  [VideoCodec.VC1]: 'vc1',
};

/**
 * Filter out sources whose video the client cannot play: HEVC as `filterHevcSources` does (it
 * can be converted, so `allowHevc` decides), any other codec the client reported it does not
 * decode (nothing converts it). A source whose codec is unknown stays.
 */
export function filterVideoCodecSources(
  sources: ContentSource[],
  { allowHevc, supportedVideoCodecs }: VideoCodecPreferences
): ContentSource[] {
  const compatible = filterHevcSources(sources, allowHevc);
  if (!supportedVideoCodecs) return compatible;
  return compatible.filter(source => {
    const codec = source.videoCodec ? PROBE_VIDEO_CODEC[source.videoCodec] : null;
    return codec === null || codec === undefined || supportedVideoCodecs.includes(codec);
  });
}

/**
 * Filter and sort movie sources for streaming
 *
 * @param sources - Array of movie sources to filter
 * @param codecs - The video codecs the client plays (default: every one)
 * @returns Filtered and sorted sources ready for streaming
 */
export function filterSources(
  sources: ContentSource[],
  codecs: VideoCodecPreferences = { allowHevc: true }
): ContentSource[] {
  return (
    filterVideoCodecSources(filterStreamableSources(sources), codecs)
      // Best first: streaming score, boosted by a recent proven playback
      .sort(byPlaybackRank())
  );
}

/** The bytes a source plays, or null when unknown: the whole source, or an episode's file. */
export type PlayedSize = (source: ContentSource) => number | null;
const wholeSource: PlayedSize = source => source.size || null;

/**
 * A source's average bitrate in kbit/s, from the bytes it plays and the runtime, or null when
 * either is unknown. Extras in the source count too, so this errs on the high side.
 */
export function estimatedBitrateKbps(
  source: ContentSource,
  runtimeSeconds: number,
  sizeOf: PlayedSize = wholeSource
): number | null {
  const size = sizeOf(source);
  if (!size || !(runtimeSeconds > 0)) return null;
  return (size * 8) / runtimeSeconds / 1000;
}

/** Whether a source fits the client's bitrate cap; a source of unknown bitrate fits. */
export function fitsBitrate(
  source: ContentSource,
  maxBitrateKbps: number,
  runtimeSeconds: number,
  sizeOf: PlayedSize = wholeSource
): boolean {
  const bitrate = estimatedBitrateKbps(source, runtimeSeconds, sizeOf);
  return bitrate === null || bitrate <= maxBitrateKbps;
}

/**
 * Order sources for a client that cannot sustain more than `maxBitrateKbps`: the ones that fit
 * keep their order, then the rest from the leanest, so a source over the cap is still a fallback.
 */
export function preferWithinBitrate(
  sources: ContentSource[],
  maxBitrateKbps: number,
  runtimeSeconds: number,
  sizeOf: PlayedSize = wholeSource
): ContentSource[] {
  const fits = (source: ContentSource) =>
    fitsBitrate(source, maxBitrateKbps, runtimeSeconds, sizeOf);
  const over = sources
    .filter(source => !fits(source))
    .sort((a, b) => (sizeOf(a) ?? 0) - (sizeOf(b) ?? 0));
  return [...sources.filter(fits), ...over];
}

/** The highest picture class a viewer asks sources to stay within (their profile setting). */
export const MAX_VIDEO_QUALITIES = ['HD', 'FHD', '2K', '4K'] as const;
export type MaxVideoQuality = (typeof MAX_VIDEO_QUALITIES)[number];

/** A source's picture class, ranked as `QUALITIES` (SD 0 … 8K 5); -1 when unknown or 3D. */
export const qualityRank = (source: Pick<ContentSource, 'quality'>) =>
  source.quality && source.quality !== '3D' ? QUALITIES.indexOf(source.quality) : -1;

/** The rank of the highest picture class `maxVideoQuality` allows. */
export const maxQualityRank = (maxVideoQuality: MaxVideoQuality) =>
  QUALITIES.indexOf(maxVideoQuality as ContentSource['quality'] & string);

/** Whether a source's picture stays within the viewer's class; one of unknown class does. */
export function fitsQuality(source: ContentSource, maxVideoQuality: MaxVideoQuality): boolean {
  return qualityRank(source) <= maxQualityRank(maxVideoQuality);
}

/**
 * Order sources for a viewer who wants no picture above `maxVideoQuality`: the ones within it keep
 * their order, then the rest from the lowest class, so a title released only above it still plays.
 */
export function preferWithinQuality(
  sources: ContentSource[],
  maxVideoQuality: MaxVideoQuality
): ContentSource[] {
  const fits = (source: ContentSource) => fitsQuality(source, maxVideoQuality);
  const over = sources
    .filter(source => !fits(source))
    .sort((a, b) => qualityRank(a) - qualityRank(b));
  return [...sources.filter(fits), ...over];
}

/**
 * The least H.264 bitrate (kbit/s) that shows each picture class (SD 0 … 8K 5) better than the one
 * below it. Set low: only copies far outside what releases use fall under it.
 */
const MIN_KBPS = [0, 500, 1_000, 2_000, 4_000, 8_000];
/** Codecs, as ffprobe names them, that need about twice the data of the newer ones. */
const OLDER_CODECS = new Set(['h264', 'mpeg4', 'mpeg2video', 'vc1', 'vp8']);

/**
 * Whether a picture of this class has far too little data to look it: a "4K" film of 300 MB looks
 * worse than a 720p one. Never when the class or the bitrate is unknown; an unknown codec
 * (ffprobe's name) counts as a newer one, which needs half as much.
 */
export function isStarvedPicture(
  rank: number,
  kbps: number | null,
  codec: string | null | undefined
): boolean {
  if (kbps === null) return false;
  return kbps < (MIN_KBPS[rank] ?? 0) * (codec && OLDER_CODECS.has(codec) ? 1 : 0.5);
}

/**
 * `isStarvedPicture` by a source's label and codec, and the length of the file it plays (null when
 * unknown). Never by its listed size: providers list full 4K copies at a few hundred MB.
 */
export function isStarved(
  source: ContentSource,
  runtimeSeconds: number | undefined,
  fileLength: number | null | undefined
): boolean {
  return isStarvedPicture(
    qualityRank(source),
    estimatedBitrateKbps(source, runtimeSeconds ?? 0, () => fileLength ?? null),
    source.videoCodec && PROBE_VIDEO_CODEC[source.videoCodec]
  );
}

/**
 * The bitrate (kbit/s, H.265 or newer) past which more data hardly shows, per picture class
 * (SD 0 … 8K 5). Close to what streaming services send for each.
 */
const ENOUGH_KBPS = [1_000, 2_500, 6_000, 9_000, 16_000, 32_000];
/** The share of `ENOUGH_KBPS` a file of unknown bitrate is taken to have. */
const UNKNOWN_SHARE = 0.4;
/** Pictures whose data differs by less than this look alike: something else decides. */
const VISIBLE_RATIO = 1.25;

/**
 * How good a picture looks, by its class and its data: a class only sets how much data it can put
 * to use, so a 1.4 GB "4K" episode (3.4 Mbit/s) ranks below a 1080p one of 5.9 Mbit/s. In steps
 * wide enough to be seen, so equal means alike; -1 when the class is unknown.
 */
export function pictureStep(
  rank: number,
  kbps: number | null,
  codec: string | null | undefined
): number {
  const enough = ENOUGH_KBPS[rank];
  if (enough === undefined) return -1;
  const data =
    kbps === null ? enough * UNKNOWN_SHARE : kbps * (codec && OLDER_CODECS.has(codec) ? 0.5 : 1);
  return Math.max(0, Math.round(Math.log(Math.min(data, enough)) / Math.log(VISIBLE_RATIO)));
}

/**
 * `pictureStep` by a source's label and codec, and the length of the file it plays. While that is
 * unknown its listed size stands in, unless it is too small to be true.
 */
export function sourcePictureStep(
  source: ContentSource,
  runtimeSeconds: number | undefined,
  fileLength: number | null | undefined
): number {
  const listed =
    fileLength ?? (isStarved(source, runtimeSeconds, source.size) ? null : source.size);
  return pictureStep(
    qualityRank(source),
    estimatedBitrateKbps(source, runtimeSeconds ?? 0, () => listed ?? null),
    source.videoCodec && PROBE_VIDEO_CODEC[source.videoCodec]
  );
}

/** The playback limits a source is held to: the picture class and the bitrate. */
export interface SourceLimits {
  maxVideoQuality?: MaxVideoQuality;
  maxBitrateKbps?: number;
}

/**
 * Whether a source stays within the viewer's limits: its class within `maxVideoQuality`, its
 * bitrate (when the runtime is known) within `maxBitrateKbps`. What is unknown fits.
 */
export function withinLimits(
  source: ContentSource,
  { maxVideoQuality, maxBitrateKbps }: SourceLimits,
  runtimeSeconds: number | undefined,
  sizeOf: PlayedSize = wholeSource
): boolean {
  return (
    (!maxVideoQuality || fitsQuality(source, maxVideoQuality)) &&
    (!maxBitrateKbps ||
      !runtimeSeconds ||
      fitsBitrate(source, maxBitrateKbps, runtimeSeconds, sizeOf))
  );
}

/**
 * `preferences` held to the viewer's limits: each one the viewer set replaces the device's own (a
 * TV's bitrate), the others stay as the device sent them.
 */
export function applyLimits<P extends SourceLimits>(preferences: P, limits: SourceLimits): P {
  return {
    ...preferences,
    ...(limits.maxVideoQuality ? { maxVideoQuality: limits.maxVideoQuality } : {}),
    ...(limits.maxBitrateKbps ? { maxBitrateKbps: limits.maxBitrateKbps } : {}),
  };
}
