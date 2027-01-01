import { startAudioPlayback } from '@features/player/lib/audio-playback';
import type { PlayerMedia } from '@features/player/lib/avplay-media';
import { nativeTrackPosition } from '@features/player/lib/native-audio-track';
import type { PlaybackStatus } from '@features/player/lib/playback-copy';
import { reportPlayerEvent } from '@features/realtime/realtime.middleware';
import type { CreatePlaybackSessionResponse, PlaybackDelivery } from '@miauwatch/backend';
import { mediaLanguage } from '@shared/i18n';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';

import type { ResumePoint } from './usePlaybackProgress';
import type { PlaybackSource } from './usePlaybackSource';

type PlaybackSession = NonNullable<PlaybackSource['session']>;

interface AudioDeliveryOptions {
  session: PlaybackSource['session'];
  deliveryUpdate: PlaybackSource['deliveryUpdate'];
  /**
   * The audio language the session was asked for: played from the player's own track list until
   * the server's probe says which track has it.
   */
  audioLanguage?: string;
  /** The player decodes through Samsung's AVPlay, unless audio has to be converted. */
  avplay: boolean;
  videoRef: RefObject<PlayerMedia | null>;
  resume: ResumePoint;
  setStatus: (status: PlaybackStatus) => void;
  failPlayback: (message: string) => void;
  failUnsupported: (playbackId: string) => void;
  /**
   * `keepPicture` holds the current picture on screen until the new session plays; `sourceFailed`
   * says the current source stopped delivering data, so the new session avoids it.
   */
  restartSession: (keepPicture?: boolean, options?: { sourceFailed?: boolean }) => void;
  /** The picture is held for a new session: stopping converted audio must not blank it. */
  pictureHeld: boolean;
  settlePendingFailure: (mode: PlaybackDelivery['mode']) => void;
  /** The track the source was chosen for, in a delivery that arrives late; null when it is gone. */
  chosenTrackIn: PlaybackSource['chosenTrackIn'];
  /** Go back to the source played before the chosen one; false when there is none. */
  backToPrevious: () => boolean;
}

/**
 * Whether a track of a file has to be converted, though its default one plays as it is: one the
 * player can't decode, or can't switch to because it has no track list (`nativeTracks`).
 */
function convertsTrack(
  delivery: PlaybackDelivery | undefined,
  index: number | null | undefined,
  nativeTracks: boolean
) {
  const track = delivery?.audioTracks?.find(item => item.index === index);
  return (
    !!track &&
    delivery?.mode !== 'audio-transcode' &&
    (track.canPlayDirect === false ||
      (!nativeTracks &&
        delivery?.mode === 'direct' &&
        track.index !== delivery.defaultAudioTrackIndex)) &&
    !!track.mimeType
  );
}

/**
 * Whether the player switches the file's tracks itself: AVPlay, or a browser with AudioTrackList.
 * On a TV the element may be the converted audio's <video> meanwhile, which AVPlay takes over from.
 */
const hasNativeTracks = (avplay: boolean, media: PlayerMedia | null) =>
  avplay || (!!media && 'audioTracks' in media);

/**
 * Whether the player plays, or will by itself once it has data: one that hasn't started yet
 * reports itself paused. One the viewer paused stays paused, before it started too
 * (`pausedByViewer`).
 */
function willPlay(media: PlayerMedia, pausedByViewer: boolean): boolean {
  if (!media.paused) return true;
  if (pausedByViewer) return false;
  const started = media instanceof HTMLVideoElement ? !!media.played?.length : media.readyState > 0;
  return !started && media.autoplay;
}

/**
 * How the audio reaches the player: the file's own tracks, or audio the backend converts and
 * streams into the `<video>` element through Media Source Extensions. Converted audio cannot
 * seek, so a seek or a track switch restarts the conversion at the new position.
 */
export function useAudioDelivery({
  session,
  deliveryUpdate,
  audioLanguage,
  avplay,
  videoRef,
  resume: { resumeRef, resumeApplied, hasProgress, savedPosition },
  setStatus,
  failPlayback,
  failUnsupported,
  restartSession,
  pictureHeld,
  settlePendingFailure,
  chosenTrackIn,
  backToPrevious,
}: AudioDeliveryOptions) {
  const pictureHeldRef = useRef(pictureHeld);
  pictureHeldRef.current = pictureHeld;
  const [audioSeek, setAudioSeek] = useState({ position: 0, autoplay: true, revision: 0 });
  const [pendingPosition, setPendingPosition] = useState<number | undefined>();
  const [audioTrackIndex, setAudioTrackIndex] = useState<number | undefined>();
  const [audioRemux, setAudioRemux] = useState(false);
  /**
   * Where AVPlay reopens the file after converted audio, once a track it decodes is chosen again:
   * the position and whether it was playing. Null until then.
   */
  const [avplayReturn, setAvplayReturn] = useState<{ start: number; autoplay: boolean } | null>(
    null
  );
  /** Converted audio is (re)starting: the element's time is not the playback position yet. */
  const audioPreparing = useRef(false);

  /**
   * The player was paused since this playback was opened, and not played again: an element that
   * hasn't started looks the same as one still to start by itself. Opening a file pauses nothing.
   */
  const paused = useRef(false);

  /** The playback the player was last rendered for: until then it still shows the one before. */
  const shownPlayback = useRef<string | null | undefined>(null);
  const [appliedUpdate, setAppliedUpdate] = useState<PlaybackSource['deliveryUpdate']>();
  // The probe's answer changes how a stream already opened is played. Taken over while rendering:
  // starting the conversion pauses and empties the element (and a TV swaps it for another one), so
  // afterwards it no longer tells where the stream got to, or whether it was to play.
  if (deliveryUpdate !== appliedUpdate) {
    setAppliedUpdate(deliveryUpdate);
    if (deliveryUpdate?.type === 'delivery') {
      const { delivery } = deliveryUpdate;
      const chosen = chosenTrackIn(delivery);
      const media = videoRef.current;
      const converts = convertsTrack(delivery, chosen, hasNativeTracks(avplay, media));
      setAudioTrackIndex(chosen ?? delivery.defaultAudioTrackIndex);
      // One only out of the player's reach is converted by `needsSelectedTrack`, for as long as it is
      if (convertsTrack(delivery, chosen, true)) setAudioRemux(true);
      if (
        (delivery.mode === 'audio-transcode' || converts) &&
        media &&
        shownPlayback.current === session?.playbackId
      )
        setAudioSeek(previous => ({
          position: media.currentTime,
          autoplay: willPlay(media, paused.current),
          revision: previous.revision + 1,
        }));
    }
  }

  const selectedAudio = session?.delivery?.audioTracks?.find(
    track => track.index === audioTrackIndex
  );
  const nativeTracks = hasNativeTracks(avplay, videoRef.current);
  const needsSelectedTrack =
    session?.delivery?.mode === 'direct' &&
    audioTrackIndex !== session.delivery.defaultAudioTrackIndex &&
    (!nativeTracks || selectedAudio?.canPlayDirect === false) &&
    !!selectedAudio?.mimeType;
  const audioDelivery =
    session?.delivery?.mode === 'audio-transcode' || needsSelectedTrack || audioRemux
      ? session?.delivery
      : undefined;
  // Converted audio is fed to a <video> element through Media Source Extensions
  const playsInAvplay = avplay && !audioDelivery;
  const audioDeliveryRef = useRef(audioDelivery);
  audioDeliveryRef.current = audioDelivery;

  /**
   * Converted audio restarts the conversion at the new position; anything else seeks itself. It
   * plays on as before unless `play` says otherwise (the TV's seek preview paused it to choose).
   */
  const seekConvertedAudio = useCallback(
    (position: number, play?: boolean) => {
      const autoplay =
        play ?? (audioPreparing.current ? audioSeek.autoplay : !videoRef.current?.paused);
      resumeApplied.current = true;
      audioPreparing.current = true;
      setPendingPosition(position);
      setAudioSeek(previous => ({ position, autoplay, revision: previous.revision + 1 }));
    },
    [audioSeek.autoplay, resumeApplied, videoRef]
  );

  const seekTo = useCallback(
    (position: number) => {
      const video = videoRef.current;
      if (!video) return;
      if (audioDelivery) seekConvertedAudio(position);
      else video.currentTime = position;
    },
    [audioDelivery, seekConvertedAudio, videoRef]
  );

  /**
   * A new session starts from the beginning, on its default track, or on `chosenTrack` (another
   * release's synced track the source was chosen for): converted, when the file's own playback
   * can't play it.
   */
  const resetForSession = useCallback(
    (created: CreatePlaybackSessionResponse, chosenTrack?: number) => {
      const delivery = created.delivery;
      const chosen = delivery?.audioTracks?.find(track => track.index === chosenTrack);
      const converts = convertsTrack(delivery, chosenTrack, true);
      setAudioSeek({ position: 0, autoplay: true, revision: 0 });
      setPendingPosition(undefined);
      setAudioRemux(converts);
      setAvplayReturn(null);
      setAudioTrackIndex(chosen ? chosen.index : delivery?.defaultAudioTrackIndex);
      audioPreparing.current = delivery?.mode === 'audio-transcode' || converts;
    },
    []
  );

  useEffect(() => {
    const video = videoRef.current as
      | (PlayerMedia & {
          audioTracks?: {
            length: number;
            [index: number]: { enabled: boolean; language?: string };
          };
        })
      | null;
    if (audioDelivery || !video?.audioTracks || audioTrackIndex === undefined) return;
    // The player's list follows the file's audio streams, but may leave out tracks it can't
    // decode (AVPlay and DTS): its position is worked out once the list is known.
    const deliveryTracks = session?.delivery?.audioTracks;
    const select = () => {
      if (!video.audioTracks) return;
      const position = nativeTrackPosition(deliveryTracks, audioTrackIndex, video.audioTracks);
      if (position < 0 || !video.audioTracks[position]) return;
      for (let index = 0; index < video.audioTracks.length; index++)
        video.audioTracks[index].enabled = index === position;
    };
    select();
    video.addEventListener('loadedmetadata', select);
    return () => video.removeEventListener('loadedmetadata', select);
  }, [session, audioDelivery, audioTrackIndex, videoRef]);

  // A source the server hasn't probed yet plays the file's default track, often the original
  // language: until its delivery names the tracks, pick the asked-for language from the
  // player's own list (AVPlay's tracks, or a browser's AudioTrackList).
  useEffect(() => {
    const video = videoRef.current as
      | (PlayerMedia & {
          audioTracks?: {
            length: number;
            [index: number]: { enabled: boolean; language?: string };
          };
        })
      | null;
    const wanted = mediaLanguage(audioLanguage);
    if (
      !video ||
      !wanted ||
      audioDelivery ||
      audioTrackIndex !== undefined ||
      session?.delivery?.audioTracks?.length
    )
      return;
    const select = () => {
      const tracks = video.audioTracks;
      if (!tracks) return;
      let position = -1;
      for (let index = 0; index < tracks.length && position < 0; index++)
        if (mediaLanguage(tracks[index].language) === wanted) position = index;
      if (position < 0 || tracks[position].enabled) return;
      for (let index = 0; index < tracks.length; index++)
        tracks[index].enabled = index === position;
    };
    select();
    video.addEventListener('loadedmetadata', select);
    return () => video.removeEventListener('loadedmetadata', select);
  }, [session, audioDelivery, audioTrackIndex, audioLanguage, videoRef]);

  useEffect(() => {
    if (!session || !audioDelivery) return;
    let position = audioSeek.position;
    if (!resumeApplied.current && hasProgress) {
      resumeApplied.current = true;
      const saved = resumeRef.current;
      if (
        saved &&
        saved.state !== 'completed' &&
        saved.positionSeconds > 5 &&
        saved.durationSeconds > 0
      ) {
        position = savedPosition(saved, audioDelivery.durationSeconds);
      }
    }
    // Converted audio plays through Media Source Extensions, in the <video> element
    const video = videoRef.current;
    if (!(video instanceof HTMLVideoElement)) return;
    audioPreparing.current = true;
    setStatus('preparing');
    setPendingPosition(position);
    const stop = startAudioPlayback({
      video,
      transcodeVideo: audioDelivery.transcodeVideo,
      url: session.streamUrl.endsWith('/audio') ? session.streamUrl : `${session.streamUrl}/audio`,
      mimeType:
        audioDelivery.audioTracks?.find(track => track.index === audioTrackIndex)?.mimeType ??
        audioDelivery.mimeType,
      copyAudio: audioDelivery.audioTracks?.find(track => track.index === audioTrackIndex)
        ?.copyAudio,
      durationSeconds: audioDelivery.durationSeconds,
      startSeconds: position,
      autoplay: audioSeek.autoplay,
      audioTrackIndex,
      onReady: () => {
        audioPreparing.current = false;
        setPendingPosition(undefined);
        setStatus('ready');
      },
      onError: (message, unsupported) => {
        if (unsupported) failUnsupported(session.playbackId);
        else failPlayback(message);
      },
      onRecovery: event => reportPlayerEvent({ playbackId: session.playbackId, ...event }),
    });
    return () => stop({ keepPicture: pictureHeldRef.current });
  }, [
    session,
    audioDelivery,
    audioSeek,
    hasProgress,
    audioTrackIndex,
    failPlayback,
    failUnsupported,
    resumeApplied,
    resumeRef,
    savedPosition,
    setStatus,
    videoRef,
  ]);

  useEffect(() => {
    shownPlayback.current = session?.playbackId;
    paused.current = false;
    const media = videoRef.current;
    if (!media) return;
    const onPause = () => {
      paused.current = true;
    };
    const onPlay = () => {
      paused.current = false;
    };
    media.addEventListener('pause', onPause);
    media.addEventListener('play', onPlay);
    return () => {
      media.removeEventListener('pause', onPause);
      media.removeEventListener('play', onPlay);
    };
  }, [playsInAvplay, session?.playbackId, videoRef]);

  useEffect(() => {
    if (!deliveryUpdate) return;
    if (deliveryUpdate.type === 'recreate') {
      // On a TV, converted audio plays on, picture and all, until AVPlay takes over.
      restartSession(avplay && !!audioDeliveryRef.current, {
        sourceFailed: deliveryUpdate.sourceFailed === true,
      });
      return;
    }
    if (deliveryUpdate.type === 'unprobed') {
      // No delivery will come: a direct-stream failure held meanwhile is final
      settlePendingFailure('direct');
      return;
    }
    if (deliveryUpdate.type !== 'delivery') return;
    const { delivery } = deliveryUpdate;
    const chosen = chosenTrackIn(delivery);
    // The audio it was chosen for is gone: rather than play another language
    if (chosen === null && backToPrevious()) return;
    const nativeTracks = hasNativeTracks(avplay, videoRef.current);
    const mode = convertsTrack(delivery, chosen, nativeTracks) ? 'audio-transcode' : delivery.mode;
    if (mode === 'audio-transcode') audioPreparing.current = true;
    settlePendingFailure(mode);
  }, [
    avplay,
    backToPrevious,
    chosenTrackIn,
    deliveryUpdate,
    restartSession,
    settlePendingFailure,
    videoRef,
  ]);

  /**
   * Whether the player switches to the track in place, the stream playing on (AVPlay's
   * `setSelectTrack`, a browser's AudioTrackList), rather than restarting playback: converting
   * its audio, or a TV leaving converted audio for AVPlay.
   */
  const switchesInPlace = (index: number) =>
    (session?.delivery?.mode === 'direct' || session?.delivery?.mode === 'remux') &&
    !audioRemux &&
    (avplay ? playsInAvplay : !!videoRef.current && 'audioTracks' in videoRef.current) &&
    session.delivery.audioTracks?.find(track => track.index === index)?.canPlayDirect !== false;

  /** Switch tracks natively when the element can, else restart conversion with the new track. */
  const selectAudioTrack = (index: number) => {
    if (index === audioTrackIndex) return;
    const position = pendingPosition ?? videoRef.current?.currentTime ?? 0;
    const autoplay = audioPreparing.current ? audioSeek.autoplay : !videoRef.current?.paused;
    resumeApplied.current = true;
    // A remux's tracks are all ones the TV decodes: AVPlay switches between them itself.
    const nativeSelection = switchesInPlace(index);
    // Converted audio on a TV, and a track AVPlay decodes: AVPlay reopens the file where it is,
    // and switches tracks in place from then on.
    const backToAvplay =
      !nativeSelection &&
      avplay &&
      audioRemux &&
      session?.delivery?.mode === 'direct' &&
      session.delivery.audioTracks?.find(track => track.index === index)?.canPlayDirect !== false;
    audioPreparing.current = !nativeSelection && !backToAvplay;
    if (backToAvplay) {
      setAudioRemux(false);
      setPendingPosition(undefined);
      setAvplayReturn({ start: position, autoplay });
    } else if (!nativeSelection) {
      setAudioRemux(true);
      setPendingPosition(position);
    }
    setAudioTrackIndex(index);
    setAudioSeek(previous => ({ position, autoplay, revision: previous.revision + 1 }));
  };

  return {
    audioSeek,
    audioTrackIndex,
    pendingPosition,
    audioPreparing,
    /** The delivery while audio is converted, else undefined. */
    audioDelivery,
    playsInAvplay,
    /** Where AVPlay reopens the file after converted audio; null when it opens as usual. */
    avplayReturn,
    /** The tracks this player can switch to, with whether it switches to each in place. */
    audioTracks: listedAudioTracks(session, nativeTracks)?.map(track => ({
      ...track,
      switchesInPlace: track.index !== audioTrackIndex && switchesInPlace(track.index),
    })),
    selectAudioTrack,
    seekConvertedAudio,
    seekTo,
    resetForSession,
  };
}

function listedAudioTracks(session: PlaybackSession | null, nativeTracks: boolean) {
  return session?.delivery?.audioTracks?.filter(
    track =>
      session.delivery?.mode === 'audio-transcode' ||
      track.index === session.delivery?.defaultAudioTrackIndex ||
      !!track.mimeType ||
      (nativeTracks && track.canPlayDirect)
  );
}
