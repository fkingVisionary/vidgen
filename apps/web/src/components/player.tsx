import type { ComponentProps } from 'react';

/** A caption track for a video: a WebVTT file (what a browser's <track> reads), from the media route. */
export interface VideoCaptions {
  url: string;
  /** What the player's caption menu calls it. Default "Captions". */
  label?: string;
  /** Its language (BCP 47). Default "en". */
  lang?: string;
}

/**
 * The dashboard's video player for a finished video, on a phone as on a desk. The file comes from the same-origin
 * media route, which streams byte ranges: the player fetches the header first (preload="metadata"), starts after the
 * first bytes and seeks by asking for the bytes at the new time, so a long master is never downloaded whole before
 * it plays (some phone browsers play nothing from a server without ranges). playsInline keeps a phone from going
 * full screen on play. The caption track, when there is one, is on from the start.
 */
export function VideoPlayer({ src, captions, ...rest }: { src: string; captions?: VideoCaptions | null } & Omit<ComponentProps<'video'>, 'src' | 'controls' | 'playsInline' | 'preload' | 'children'>) {
  return (
    <video {...rest} src={src} controls playsInline preload="metadata">
      {captions && <track kind="captions" src={captions.url} srcLang={captions.lang ?? 'en'} label={captions.label ?? 'Captions'} default />}
      Your browser cannot play this video.
    </video>
  );
}
