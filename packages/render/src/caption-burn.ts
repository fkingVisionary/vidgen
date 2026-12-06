import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CAPTION_FONT_METRICS, type CaptionLook } from '@docengine/core';
import { captionLookLayout } from './compositions/caption-look.ts';
import type { CaptionCue } from './compositions/captions.ts';
import { renderPackageDir } from './entry-point.ts';
import { TARGET_STREAM, type VideoTarget } from './episode/normalise.ts';
import { ffmpegBin, run } from './mix.ts';

/**
 * Captions burned into a finished video in the channel's caption look (CAPS-1, SW-041): an anthology episode's master
 * (EPISODE_ASSEMBLE, over its whole cut, so every segment shares one band and one style and the cold open's captions
 * are the words heard there) and a story's preview (the story's own cues). The cues are cut by the look's cue rules
 * (CAPTION_LOOK_CUE_STYLE, the renderer's bold: at most 34 characters, a sentence end and a scene cut always break),
 * written as an ASS file (captionLookAss) and drawn by libass through FFmpeg's `subtitles` filter, with the vendored
 * static ExtraBold instance in `fontsdir` (packages/render/fonts/captions).
 *
 * Every line is placed where the renderer places it (captionLookLayout: the same band, baseline, size and fit), one
 * event per line. The words spoken so far and the current one turn the look's spoken colour as the renderer's do
 * (`\k` karaoke: a syllable takes the primary colour at its start); every change of a cue or a word falls on the same
 * frame as in the renderer (frameCs). libass draws no pop: neither does the look.
 */

/** The folder of the static font instances libass draws a look with (packages/render/fonts/captions; the image ships it). */
export const captionFontsDir = (): string => join(renderPackageDir(), 'fonts', 'captions');

/**
 * The family libass finds each look font under: the static instance's own name, which no installed font has, so libass
 * takes it from fontsdir on every machine (the image's fontconfig lists the variable font's ExtraBold instance too).
 */
export const CAPTION_ASS_FONT: Record<CaptionLook['font'], string> = { 'Montserrat ExtraBold': 'Montserrat Captions' };

/** Bumped whenever the ASS this module writes for the same cues and look changes: part of what a burn is keyed on. */
export const CAPTION_BURN_VERSION = 'caption-burn.1';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** ASS time (H:MM:SS.cc) from centiseconds. */
export const assTime = (cs: number): string => {
  const t = Math.max(0, Math.round(cs));
  return `${Math.floor(t / 360_000)}:${pad(Math.floor((t % 360_000) / 6000))}:${pad(Math.floor((t % 6000) / 100))}.${pad(t % 100)}`;
};

/**
 * The first frame at or after `ms`, as the centisecond libass sees it on: the renderer shows a cue or a word from the
 * first frame whose time reaches its start; libass from the frame whose time (truncated to ms) reaches the event's or
 * the syllable's centisecond. That centisecond is the frame's time rounded down, so both change on the same frame.
 */
export const frameCs = (ms: number, fps: number): number => {
  const frame = Math.ceil((ms * fps) / 1000 - 1e-9);
  return Math.floor((frame * 100) / fps + 1e-9);
};

/** "#RRGGBB" as an ASS colour (&HAABBGGRR, opaque). */
export const assColour = (hex: string): string => `&H00${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`.toUpperCase();

/** A word as ASS text: braces would open an override block and a backslash a tag, so they are drawn as their nearest plain marks. */
const assText = (t: string) => t.replace(/\{/g, '(').replace(/\}/g, ')').replace(/\\/g, '/');

const num = (n: number) => String(+n.toFixed(2));

/**
 * The ASS file of a video's cues in a look, for a width × height frame at `fps`: one style (the look's font, colours,
 * outline and shadow), then per cue one event per line, at the line's own position (`\an2\pos`: the bottom of the
 * line's box, which libass puts the font's Windows descent below the baseline) and size (`\fs`: libass sizes a font by
 * its Windows ascent plus descent), its words in karaoke syllables timed from the cue's start.
 */
export function captionLookAss(cues: readonly CaptionCue[], look: CaptionLook, frame: { width: number; height: number; fps: number }): string {
  const metrics = CAPTION_FONT_METRICS[look.font];
  const assSize = (fontPx: number) => fontPx * (metrics.winAscent + metrics.winDescent);
  const base = captionLookLayout(look, [], frame.width, frame.height);
  const c = look.colours;
  const head = [
    '[Script Info]',
    `; ${CAPTION_BURN_VERSION}: the channel's caption look (SW-041), written by @docengine/render`,
    'ScriptType: v4.00+',
    `PlayResX: ${frame.width}`,
    `PlayResY: ${frame.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: None',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // Primary: a word from its start on (spoken); secondary: before it (not yet spoken).
    `Style: Look,${CAPTION_ASS_FONT[look.font]},${num(assSize(base.fontPx))},${assColour(c.spoken)},${assColour(c.text)},${assColour(c.outline)},${assColour(c.shadow)},0,0,0,0,100,100,0,0,1,${num(base.outlinePx)},${num(base.shadowPx)},2,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const events: string[] = [];
  for (const cue of cues) {
    const start = frameCs(cue.startMs, frame.fps);
    const end = frameCs(cue.endMs, frame.fps);
    if (end <= start || !cue.words.length) continue;
    const layout = captionLookLayout(look, cue.words, frame.width, frame.height);
    const at = cue.words.map((w) => Math.min(end, Math.max(start, frameCs(w.startMs, frame.fps))));
    for (const line of layout.lines) {
      const first = line.words[0]!.index;
      const parts = [`{\\an2\\pos(${num(line.centre)},${num(line.baseline + metrics.winDescent * layout.fontPx)})\\fs${num(assSize(layout.fontPx))}\\bord${num(layout.outlinePx)}\\shad${num(layout.shadowPx)}}`];
      // The wait before the line's first word, then each word until the next one (the last until the cue ends).
      if (at[first]! > start) parts.push(`{\\k${at[first]! - start}}`);
      line.words.forEach((w, i) => {
        const until = w.index + 1 < at.length ? at[w.index + 1]! : end;
        parts.push(`{\\k${Math.max(0, until - at[w.index]!)}}${assText(w.text)}${i < line.words.length - 1 ? ' ' : ''}`);
      });
      events.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Look,,0,0,0,,${parts.join('')}`);
    }
  }
  return [...head, ...events, ''].join('\n');
}

/** A path as an FFmpeg filter option value: quoted; a path with a quote or a backslash is refused rather than escaped. */
const filterPath = (p: string) => {
  if (/['\\]/.test(p)) throw new Error(`A caption burn cannot use the path ${p}: it holds a quote or a backslash`);
  return `'${p}'`;
};

/**
 * FFmpeg's arguments to burn an ASS file over a video's picture: the timestamps from 0 (an MPEG-TS starts later),
 * libass with the look's fonts, re-encoded to the target stream as normalisation re-encodes (x264 medium, CRF 18,
 * High, yuv420p, BT.709, CFR), no sound (`audio`: the input's first sound stream copied, for a preview); `out` an
 * MPEG-TS (.ts) or an MP4.
 */
export const burnCaptionsArgs = (input: string, ass: string, fontsDir: string, out: string, target: VideoTarget = TARGET_STREAM.video, o: { audio?: boolean } = {}): string[] => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  '-i',
  input,
  '-map',
  '0:v:0',
  ...(o.audio ? ['-map', '0:a:0?', '-c:a', 'copy'] : ['-an']),
  '-vf',
  `setpts=PTS-STARTPTS,subtitles=filename=${filterPath(ass)}:fontsdir=${filterPath(fontsDir)}`,
  '-c:v',
  'libx264',
  '-preset',
  'medium',
  '-crf',
  '18',
  '-profile:v',
  target.profile.toLowerCase(),
  '-pix_fmt',
  target.pixFmt,
  '-colorspace',
  'bt709',
  '-color_primaries',
  'bt709',
  '-color_trc',
  'bt709',
  '-color_range',
  'tv',
  '-r',
  String(target.fps),
  '-fps_mode',
  'cfr',
  ...(out.endsWith('.ts') ? ['-f', 'mpegts'] : ['-video_track_timescale', String(target.timescale), '-movflags', '+faststart']),
  '-fflags',
  '+bitexact',
  out,
];

export interface BurnCaptionsResult {
  /** The ASS file written beside `out`. */
  ass: string;
  /** Its events (one per line of each cue on screen). */
  events: number;
  ms: number;
}

/** Burns `cues` in `look` over `input`'s picture into `out` (no sound: the caller muxes it; `audio`: the input's copied); the ASS is written to `ass` (default: beside `out`). */
export async function burnCaptions(a: { input: string; out: string; cues: readonly CaptionCue[]; look: CaptionLook; target?: VideoTarget; ass?: string; fontsDir?: string; audio?: boolean; signal?: AbortSignal }): Promise<BurnCaptionsResult> {
  const target = a.target ?? TARGET_STREAM.video;
  const ass = a.ass ?? join(dirname(a.out), 'captions.ass');
  const text = captionLookAss(a.cues, a.look, { width: target.width, height: target.height, fps: target.fps });
  await mkdir(dirname(ass), { recursive: true });
  await writeFile(ass, text);
  const t0 = Date.now();
  await run(ffmpegBin(), burnCaptionsArgs(a.input, ass, a.fontsDir ?? captionFontsDir(), a.out, target, { audio: a.audio === true }), a.signal);
  return { ass, events: text.split('\n').filter((l) => l.startsWith('Dialogue:')).length, ms: Date.now() - t0 };
}
