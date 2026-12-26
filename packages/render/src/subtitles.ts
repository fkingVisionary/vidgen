import type { RenderCaptionStyle, RenderCaptionWord } from '@docengine/core';
import {
  buildCaptionCues,
  CAPTION_RULES,
  type CaptionCue,
  type CaptionCueOptions,
  captionLines,
} from './compositions/captions.ts';
import type { SegmentRole, SegmentTiming } from './episode/normalise.ts';

/**
 * Sidecar captions and chapters for an assembled episode (design §8.4).
 * Nothing is burned in: the cues come from the narration's word timings, cut
 * by the same rules as the rendered captions (compositions/captions.ts), and
 * are written as SRT and WebVTT. Chapters come from the segment offsets.
 */

/**
 * Cues from word timings, by the caption rules of a style (subtitle: up to two lines of ~40 characters), never across a
 * scene cut (`cuts`, on the words' timeline). `look` (KI-988): the caption look they are drawn in, for captions burned
 * into a picture; a caption file has none, and is cut as it always was.
 */
export const cuesFromWords = (
  words: readonly RenderCaptionWord[],
  style: RenderCaptionStyle = 'subtitle',
  cuts: readonly number[] = [],
  o: CaptionCueOptions = {},
): CaptionCue[] => buildCaptionCues(words, style, cuts, o);

/** Cues moved along the timeline (their words too). */
export const shiftCues = (cues: readonly CaptionCue[], offsetMs: number): CaptionCue[] =>
  cues.map((c) => ({
    startMs: c.startMs + offsetMs,
    endMs: c.endMs + offsetMs,
    words: c.words.map((w) => ({ ...w, startMs: w.startMs + offsetMs, endMs: w.endMs + offsetMs })),
  }));

export interface CaptionPart {
  /** The segment's offset on the master. */
  startMs: number;
  durationMs: number;
  /** Where the narration starts inside the segment's MP4 (its words are timed from there). Default 0. */
  narrationOffsetMs?: number;
  words: readonly RenderCaptionWord[];
  /** Where the segment's scenes cut, on its words' timeline: a cue never spans one. Default none. */
  cuts?: readonly number[];
}

/**
 * The episode's cues: each segment's words cut into cues on their own (a cue
 * never spans a join), shifted by the segment's offset plus its narration
 * offset, and held no longer than the segment lasts or the next cue begins.
 * Cue times are whole milliseconds. `look`: as in cuesFromWords.
 */
export const episodeCues = (
  parts: readonly CaptionPart[],
  style: RenderCaptionStyle = 'subtitle',
  o: CaptionCueOptions = {},
): CaptionCue[] => {
  const all = parts.flatMap((p) => {
    const end = p.startMs + p.durationMs;
    return shiftCues(cuesFromWords(p.words, style, p.cuts, o), p.startMs + (p.narrationOffsetMs ?? 0))
      .map((c) => ({ ...c, startMs: Math.round(c.startMs), endMs: Math.round(Math.min(c.endMs, end)) }))
      .filter((c) => c.endMs > c.startMs);
  });
  all.sort((a, b) => a.startMs - b.startMs);
  return all
    .map((c, i) => {
      const next = all[i + 1];
      return next && c.endMs > next.startMs ? { ...c, endMs: next.startMs } : c;
    })
    .filter((c) => c.endMs > c.startMs);
};

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** HH:MM:SS plus milliseconds after `sep`. */
const stamp = (ms: number, sep: ',' | '.') => {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor((t % 3_600_000) / 60_000);
  const s = Math.floor((t % 60_000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(t % 1000, 3)}`;
};

/** SRT time: HH:MM:SS,mmm. */
export const srtTime = (ms: number) => stamp(ms, ',');
/** WebVTT time: HH:MM:SS.mmm. */
export const vttTime = (ms: number) => stamp(ms, '.');

/** A cue's text: one line if it fits, else two balanced lines (the rendered captions' split). */
const cueLines = (c: CaptionCue, lineChars: number) => captionLines(c.words, lineChars).map((line) => line.map((w) => w.text).join(' '));

/** SubRip: numbered blocks, `HH:MM:SS,mmm --> HH:MM:SS,mmm`, the text, a blank line between blocks. */
export const toSrt = (cues: readonly CaptionCue[], lineChars: number = CAPTION_RULES.subtitle.lineChars): string =>
  cues.map((c, i) => `${i + 1}\n${srtTime(c.startMs)} --> ${srtTime(c.endMs)}\n${cueLines(c, lineChars).join('\n')}\n`).join('\n');

/** WebVTT cue text is markup: &, < and > are escaped. */
const vttEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** WebVTT: the WEBVTT header, then `HH:MM:SS.mmm --> HH:MM:SS.mmm` and the text per cue. */
export const toVtt = (cues: readonly CaptionCue[], lineChars: number = CAPTION_RULES.subtitle.lineChars): string =>
  ['WEBVTT\n', ...cues.map((c) => `${vttTime(c.startMs)} --> ${vttTime(c.endMs)}\n${cueLines(c, lineChars).map(vttEscape).join('\n')}\n`)].join('\n');

// ── Chapters ─────────────────────────────────────────────────────────────────

export interface Chapter {
  startMs: number;
  title: string;
  segmentKey: string;
}

export const CHAPTER_TITLES: Record<Exclude<SegmentRole, 'STORY' | 'TRANSITION'>, string> = {
  COLD_OPEN: 'Cold open',
  INTRO: 'Introduction',
  CONCLUSION: 'Conclusion',
};

/**
 * The episode's chapters from its timeline: the cold open, the introduction,
 * each story under its title, and the conclusion. A story's chapter starts
 * at the transition before it (a 5–15 s transition is never a chapter of its
 * own, so none is shorter than a video platform's minimum chapter length).
 * `titles`: story titles by segment key.
 */
export const episodeChapters = (segments: readonly SegmentTiming[], titles: Readonly<Record<string, string>> = {}): Chapter[] =>
  segments.flatMap((s, i) => {
    if (s.role === 'TRANSITION') return [];
    if (s.role === 'STORY') {
      const before = segments[i - 1];
      return [{ startMs: before?.role === 'TRANSITION' ? before.startMs : s.startMs, title: titles[s.segmentKey] ?? s.segmentKey, segmentKey: s.segmentKey }];
    }
    return [{ startMs: s.startMs, title: CHAPTER_TITLES[s.role], segmentKey: s.segmentKey }];
  });
