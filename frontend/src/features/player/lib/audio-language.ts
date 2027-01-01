import type { CreatePlaybackSessionResponse } from '@miauwatch/backend';
import { mediaLanguage } from '@shared/i18n';

import { canPlayConverted, usesAppleMedia } from './media-source';

/** A track's or locale's language (`eng`, `en-GB` → `en`), also where Intl.Locale is missing. */
export function audioLanguage(code: string | null): string | undefined {
  return mediaLanguage(code);
}

export function preferredAudioTrack(
  delivery: CreatePlaybackSessionResponse['delivery'],
  languages: readonly string[] = typeof navigator === 'undefined' ? [] : navigator.languages
) {
  const tracks = delivery?.audioTracks ?? [];
  for (const language of languages) {
    const wanted = audioLanguage(language);
    if (!wanted) continue;
    const track = tracks.find(track => audioLanguage(track.language) === wanted);
    if (track) return track.index;
  }
  return delivery?.defaultAudioTrackIndex ?? tracks[0]?.index;
}

/** Report actual decoder support; device names cannot tell us which codecs work. */
export function playbackAudioCapabilities(
  video: HTMLVideoElement
): Pick<
  import('@miauwatch/backend').CreatePlaybackSessionRequest['preferences'],
  | 'audioLanguages'
  | 'supportedAudioCodecs'
  | 'supportedMseAudioCodecs'
  | 'nativeAudioTracks'
  | 'allowHevc'
  | 'nativeContainers'
  | 'nativeHevcContainers'
  | 'supportedMseVideoCodecs'
> {
  const codecs = {
    aac: 'mp4a.40.2',
    mp3: 'mp4a.69',
    ac3: 'ac-3',
    eac3: 'ec-3',
    dts: 'dtsc',
    opus: 'opus',
    flac: 'flac',
    vorbis: 'vorbis',
  };
  const mp4Only = usesAppleMedia(video);
  const nativeHevcContainers = (
    [
      ['mp4', 'video/mp4; codecs="hvc1.1.6.L93.B0"'],
      ['matroska', 'video/x-matroska; codecs="hvc1.1.6.L93.B0"'],
    ] as const
  )
    .filter(
      ([container, mimeType]) =>
        (container === 'mp4' || !mp4Only) && video.canPlayType(mimeType) !== ''
    )
    .map(([container]) => container);
  return {
    allowHevc: nativeHevcContainers.length > 0,
    nativeHevcContainers,
    // Left out elsewhere: other browsers open more than they admit to
    nativeContainers: mp4Only ? ['mp4'] : undefined,
    supportedMseVideoCodecs: (['h264', 'hevc'] as const).filter(codec =>
      canPlayConverted(
        `video/mp4; codecs="${codec === 'hevc' ? 'hvc1.1.6.L93.B0' : 'avc1.640028'}, mp4a.40.2"`
      )
    ),
    audioLanguages: [...navigator.languages].slice(0, 20),
    supportedAudioCodecs: (Object.keys(codecs) as Array<keyof typeof codecs>).filter(
      codec => video.canPlayType(`audio/mp4; codecs="${codecs[codec]}"`) !== ''
    ),
    supportedMseAudioCodecs: (Object.keys(codecs) as Array<keyof typeof codecs>).filter(codec =>
      canPlayConverted(`video/mp4; codecs="avc1.42E01E, ${codecs[codec]}"`)
    ),
    nativeAudioTracks: 'audioTracks' in video,
  };
}
