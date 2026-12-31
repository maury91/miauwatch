/**
 * Apple's variant of `MediaSource`, the only one iPhone Safari has (iOS 17.1+). The browser may
 * ask the page to pause loading (`streaming` false), and it only opens on an element with remote
 * playback disabled.
 */
interface ManagedMediaSource extends MediaSource {
  readonly streaming: boolean;
}

type MediaSourceConstructor = typeof MediaSource;

/** The browser's `MediaSource`, or Apple's managed one where that is all there is. */
export function mediaSourceClass(): MediaSourceConstructor | undefined {
  if (typeof MediaSource !== 'undefined') return MediaSource;
  return (globalThis as { ManagedMediaSource?: MediaSourceConstructor }).ManagedMediaSource;
}

/** Whether this browser can be fed converted video of this type. */
export function canPlayConverted(mimeType: string): boolean {
  return mediaSourceClass()?.isTypeSupported(mimeType) === true;
}

/** The browser asks not to be given more media for now; an ordinary `MediaSource` never does. */
export function wantsNoMedia(media: MediaSource): boolean {
  return (media as Partial<ManagedMediaSource>).streaming === false;
}

/**
 * Whether the element plays files through Apple's media framework (every browser on an iPhone,
 * and Safari elsewhere), which opens MP4 but not Matroska. `canPlayType` can't be asked instead:
 * Chrome denies Matroska files it plays.
 */
export function usesAppleMedia(video: HTMLVideoElement): boolean {
  return 'webkitSetPresentationMode' in video || 'ManagedMediaSource' in globalThis;
}
