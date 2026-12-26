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

/**
 * Bumped whenever the ASS this module writes for the same cues and look changes, or the way the cues are cut from the
 * narration's words does: part of what a burn is keyed on, so a picture burned under the older rules is not taken for
 * the same burn. `.2`: a caption no longer ends at an abbreviation's full stop ("Dr.", "U.S.", an initial, "No. 5"),
 * so the same words break at other places than they did (sentenceEndMarks, KI-916). `.3`: a look's captions and lines
 * break where they read well, and one stays until the next over a short blank (bestCuts, captionLookLines, KI-988).
 */
export const CAPTION_BURN_VERSION = 'caption-burn.3';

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
 * How a picture is encoded at a size other than its input's (SW-055: a 2160p master from 1080p segments): `scale`
 * upscales it to the target's size with lanczos before anything is drawn on it (so the captions are drawn at the
 * master's size, never upscaled); `crf` is x264's quality (default 18); `maxrateKbps` caps the bitrate (x264's VBV,
 * a buffer of two seconds of it), so a long master stays under a size its single upload can take. `threads` (KI-988):
 * the most threads FFmpeg decodes and encodes with, for a copy made beside other work; without it, as many as it likes.
 */
export interface PictureEncodeOptions {
  scale?: boolean;
  crf?: number;
  maxrateKbps?: number;
  threads?: number;
}

/** The filter that brings a picture to the target's size (lanczos), where it is upscaled: empty otherwise. */
const scaleFilter = (target: VideoTarget, o: PictureEncodeOptions) => (o.scale ? `scale=${target.width}:${target.height}:flags=lanczos,` : '');

/** The rate cap's arguments (x264 VBV: the most bits a second, a buffer of two seconds); none without a cap. */
const rateCap = (o: PictureEncodeOptions): string[] => {
  if (o.maxrateKbps === undefined) return [];
  const k = Math.round(o.maxrateKbps);
  if (!Number.isFinite(k) || k <= 0) throw new Error(`A picture's bitrate cap must be a positive number of kb/s, not ${o.maxrateKbps}`);
  return ['-maxrate', `${k}k`, '-bufsize', `${2 * k}k`];
};

/** The most threads, for the input's decoder or the output's encoder; none of it without a limit. */
const threadLimit = (o: PictureEncodeOptions): string[] =>
  o.threads === undefined ? [] : ['-threads', String(o.threads)];

/**
 * FFmpeg's arguments to burn an ASS file over a video's picture: the timestamps from 0 (an MPEG-TS starts later),
 * libass with the look's fonts, re-encoded to the target stream as normalisation re-encodes (x264 medium, CRF 18,
 * High, yuv420p, BT.709, CFR), no sound (`audio`: the input's first sound stream copied, for a preview); `out` an
 * MPEG-TS (.ts) or an MP4. `scale`, `crf`, `maxrateKbps`, `threads`: PictureEncodeOptions (without them, as it was).
 */
export const burnCaptionsArgs = (input: string, ass: string, fontsDir: string, out: string, target: VideoTarget = TARGET_STREAM.video, o: { audio?: boolean } & PictureEncodeOptions = {}): string[] =>
  pictureEncodeArgs(input, out, target, `setpts=PTS-STARTPTS,${scaleFilter(target, o)}subtitles=filename=${filterPath(ass)}:fontsdir=${filterPath(fontsDir)}`, o);

/**
 * FFmpeg's arguments to bring a picture to a larger target without drawing on it (SW-055: a 2160p master of a cut whose
 * captions are not burned): upscaled with lanczos, encoded as burnCaptionsArgs encodes, no sound.
 */
export const scalePictureArgs = (input: string, out: string, target: VideoTarget, o: Omit<PictureEncodeOptions, 'scale'> = {}): string[] =>
  pictureEncodeArgs(input, out, target, `setpts=PTS-STARTPTS,scale=${target.width}:${target.height}:flags=lanczos`, o);

/**
 * FFmpeg's arguments to bring a picture down to a smaller target (KI-751: a 2160p master's copy to watch on a phone):
 * area averaging (each pixel the mean of those it covers, so the captions drawn at 2160p stay smooth), encoded as a
 * burn is at `crf` under `maxrateKbps`, no sound (the caller muxes the master's).
 */
export const shrinkPictureArgs = (input: string, out: string, target: VideoTarget, o: Omit<PictureEncodeOptions, 'scale'> = {}): string[] =>
  pictureEncodeArgs(input, out, target, `setpts=PTS-STARTPTS,scale=${target.width}:${target.height}:flags=area`, o);

const pictureEncodeArgs = (input: string, out: string, target: VideoTarget, filters: string, o: { audio?: boolean } & PictureEncodeOptions): string[] => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  ...threadLimit(o),
  '-i',
  input,
  '-map',
  '0:v:0',
  ...(o.audio ? ['-map', '0:a:0?', '-c:a', 'copy'] : ['-an']),
  '-vf',
  filters,
  '-c:v',
  'libx264',
  '-preset',
  'medium',
  '-crf',
  String(o.crf ?? 18),
  ...rateCap(o),
  ...threadLimit(o),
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

/**
 * Burns `cues` in `look` over `input`'s picture into `out` (no sound: the caller muxes it; `audio`: the input's copied);
 * the ASS is written to `ass` (default: beside `out`) at the target's size. `scale`, `crf`, `maxrateKbps`:
 * PictureEncodeOptions (a 2160p master: the picture upscaled first, the captions drawn at 2160p).
 */
export async function burnCaptions(a: { input: string; out: string; cues: readonly CaptionCue[]; look: CaptionLook; target?: VideoTarget; ass?: string; fontsDir?: string; audio?: boolean; signal?: AbortSignal } & PictureEncodeOptions): Promise<BurnCaptionsResult> {
  const target = a.target ?? TARGET_STREAM.video;
  const ass = a.ass ?? join(dirname(a.out), 'captions.ass');
  const text = captionLookAss(a.cues, a.look, { width: target.width, height: target.height, fps: target.fps });
  await mkdir(dirname(ass), { recursive: true });
  await writeFile(ass, text);
  const t0 = Date.now();
  const encode: PictureEncodeOptions = { ...(a.scale ? { scale: true } : {}), ...(a.crf !== undefined ? { crf: a.crf } : {}), ...(a.maxrateKbps !== undefined ? { maxrateKbps: a.maxrateKbps } : {}), ...(a.threads !== undefined ? { threads: a.threads } : {}) };
  await run(ffmpegBin(), burnCaptionsArgs(a.input, ass, a.fontsDir ?? captionFontsDir(), a.out, target, { audio: a.audio === true, ...encode }), a.signal, undefined, 'Burning in the captions');
  return { ass, events: text.split('\n').filter((l) => l.startsWith('Dialogue:')).length, ms: Date.now() - t0 };
}

/** Upscales `input`'s picture to `target` into `out` (no sound), encoded as a burn is (scalePictureArgs); its wall time in ms. */
export async function scalePicture(a: { input: string; out: string; target: VideoTarget; signal?: AbortSignal } & Omit<PictureEncodeOptions, 'scale'>): Promise<{ ms: number }> {
  await mkdir(dirname(a.out), { recursive: true });
  const t0 = Date.now();
  await run(ffmpegBin(), scalePictureArgs(a.input, a.out, a.target, { ...(a.crf !== undefined ? { crf: a.crf } : {}), ...(a.maxrateKbps !== undefined ? { maxrateKbps: a.maxrateKbps } : {}) }), a.signal, undefined, 'Enlarging the picture');
  return { ms: Date.now() - t0 };
}

/** Brings `input`'s picture down to `target` into `out` (no sound), encoded as shrinkPictureArgs says; its wall time in ms. */
export async function shrinkPicture(a: { input: string; out: string; target: VideoTarget; signal?: AbortSignal } & Omit<PictureEncodeOptions, 'scale'>): Promise<{ ms: number }> {
  await mkdir(dirname(a.out), { recursive: true });
  const t0 = Date.now();
  await run(ffmpegBin(), shrinkPictureArgs(a.input, a.out, a.target, { ...(a.crf !== undefined ? { crf: a.crf } : {}), ...(a.maxrateKbps !== undefined ? { maxrateKbps: a.maxrateKbps } : {}) }), a.signal, undefined, 'Making a smaller copy of the picture');
  return { ms: Date.now() - t0 };
}
