// This is the browser-safe leaf used by the native episode assembler. The render
// barrel also imports FFmpeg and Node APIs, which must not be bundled for the web.
import type { BoardEpisode, StudioBoard } from '../packages/core/src/studio-board.ts';
import { episodeCues as cutCues, episodeChapters as cutChapters, toSrt, toVtt } from '../packages/render/src/subtitles.ts';

type Part = BoardEpisode['parts'][number];
type Pace = StudioBoard['speed'];
export type EpisodeCue = { start: number; end: number; text: string; index: number };
const rates = { relaxed: 110, natural: 140, energetic: 165 };
const compact = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
const words = typeof Intl.Segmenter === 'function' && new Intl.Segmenter('en', { granularity: 'word' });
const glyphs = typeof Intl.Segmenter === 'function' && new Intl.Segmenter('en', { granularity: 'grapheme' });

// Most scripts use the same whitespace estimate as the trailer. For languages
// without word spaces, use dictionary boundaries when the device has them.
function count(text: string) {
  if (!compact.test(text)) return text.match(/\S+/gu)?.length ?? 0;
  if (!words) return Math.ceil(Array.from(text.replace(/\s/gu, '')).length / 2);
  let total = 0;
  for (const word of words.segment(text)) if (word.isWordLike) total++;
  return Math.max(1, total);
}

export function scriptStats(part: Pick<Part, 'seconds' | 'pace' | 'narration'>, speed: Pace = 'natural') {
  const wpm = rates[part.pace ?? speed];
  const words = count(part.narration ?? '');
  const targetWords = Math.floor(part.seconds * wpm / 60);
  const readSeconds = Math.ceil(words * 60 / wpm);
  return { words, wpm, targetWords, readSeconds, overSeconds: Math.max(0, readSeconds - part.seconds) };
}

// Keep a pasted subtitle, HTML tag or ASS override from becoming a control
// instruction. Paragraphs are split here, never inserted verbatim into SRT.
function lines(narration: string) {
  const plain = narration.replace(/\p{Bidi_Control}/gu, '').replace(/-->/g, '→')
    .replaceAll('<', '‹').replaceAll('>', '›').replaceAll('{', '〔').replaceAll('}', '〕').replaceAll('\\', '＼')
    .replace(/([。！？])(?=\S)/gu, '$1\n');
  const result: string[] = [];
  for (const paragraph of plain.split(/[\n\r\u2028\u2029]+/u)) {
    let line = '', size = 0;
    for (const token of paragraph.match(/\S+/gu) ?? []) {
      if (line && (line.length + token.length > 35 || size === 7 || /[.!?。！？…][”’"']?$/u.test(line))) {
        result.push(line);
        line = '';
        size = 0;
      }
      if (token.length > 36) {
        // Unbroken speech and long URLs still fit. Keep emoji sequences and combining marks together.
        const units = glyphs ? Array.from(glyphs.segment(token), g => g.segment) : Array.from(token);
        for (let i = 0; i < units.length; i += 36) result.push(units.slice(i, i + 36).join(''));
      } else {
        line += (line ? ' ' : '') + token;
        size++;
      }
    }
    if (line) result.push(line);
  }
  return result;
}

/** Absolute seconds. Silence stays empty and an overrun fits inside its own
 * part. Round cumulative word weights to milliseconds so preview and SRT
 * agree at every boundary, even after a re-order or a change in pace. */
function estimatedLines(plan: BoardEpisode, speed: Pace): EpisodeCue[] {
  const cues: EpisodeCue[] = [];
  let offset = 0;
  for (const [index, part] of plan.parts.entries()) {
    const base = offset;
    offset += part.seconds * 1000;
    if (!part.narration?.trim()) continue;
    const span = Math.min(part.seconds, scriptStats(part, speed).readSeconds) * 1000;
    const phrases = lines(part.narration);
    // Pathological pasted text can contain more line breaks than available
    // milliseconds. Coalesce adjacent lines without losing any narration.
    const stride = Math.max(1, Math.ceil(phrases.length / span));
    const groups: string[] = [];
    for (let i = 0; i < phrases.length; i += stride) groups.push(phrases.slice(i, i + stride).join(' '));
    const weights = groups.map(count);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let start = 0, spoken = 0;
    for (const [i, text] of groups.entries()) {
      spoken += weights[i]!;
      const latest = span - (groups.length - 1 - i);
      const end = Math.min(latest, Math.max(start + 1, Math.round(span * spoken / total)));
      cues.push({ start: (base + start) / 1000, end: (base + end) / 1000, index, text });
      start = end;
    }
  }
  return cues;
}

// Each written line has its own editorial boundary. Use native caption
// grouping and holds on the estimated clock, never across a line or cut.
// The production assembler replaces these estimates with recorded word times.
type Segment = { startMs: number; durationMs: number; segmentKey: string; role: 'STORY' };

function draftSchedule(plan: BoardEpisode): Segment[] {
  let startMs = 0;
  return plan.parts.map((p, i) => {
    const row: Segment = { segmentKey: 'part-' + i, role: 'STORY', startMs, durationMs: p.seconds * 1000 };
    startMs += row.durationMs;
    return row;
  });
}

export function timedCaptions(plan: BoardEpisode, speed: Pace, schedule = draftSchedule(plan)) {
  const segments = estimatedLines(plan, speed).map(({ start, end, text, index }) => {
    const startMs = Math.round(1000 * start);
    const durationMs = Math.round(1000 * end) - startMs;
    const story = schedule[index]!;
    if (startMs < story.startMs || startMs + durationMs > story.startMs + story.durationMs) {
      throw new Error('Caption timing falls outside the scheduled story.');
    }
    // Estimate word starts within the line. Coalesce very dense pasted
    // lines before cutting so no two cues compete for the same millisecond.
    const words = text.split(' ');
    const count = words.length > durationMs ? 1 : words.length;
    return { startMs, durationMs, words: (count === 1 ? [text] : words).map((token, i) => ({
      text: token, startMs: Math.floor(i * durationMs / count), endMs: Math.floor((i + 1) * durationMs / count),
    })) };
  });
  return cutCues(segments);
}

export function episodeCues(plan: BoardEpisode, speed: Pace = 'natural'): EpisodeCue[] {
  const schedule = draftSchedule(plan);
  let index = 0;
  return timedCaptions(plan, speed, schedule).map(cue => {
    while (schedule[index + 1] && cue.startMs >= schedule[index + 1]!.startMs) index++;
    return { start: cue.startMs / 1000, end: cue.endMs / 1000, index, text: cue.words.map(w => w.text).join(' ') };
  });
}

/** Half-open cues, with no carry-over into gaps or the next story. */
export function cueAt(cues: readonly EpisodeCue[], seconds: number) {
  if (!Number.isFinite(seconds)) return undefined;
  let lo = 0, hi = cues.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const cue = cues[mid]!;
    if (seconds < cue.start) hi = mid;
    else if (seconds >= cue.end) lo = mid + 1;
    else return cue;
  }
  return undefined;
}

export function episodeSrt(plan: BoardEpisode, speed: Pace = 'natural') {
  return toSrt(timedCaptions(plan, speed));
}

export function episodeVtt(plan: BoardEpisode, speed: Pace = 'natural') {
  return toVtt(timedCaptions(plan, speed));
}

export function chapterMarks(plan: BoardEpisode, timeline = draftSchedule(plan)) {
  const titles = Object.fromEntries(timeline.map(({ segmentKey }, i) => [
    segmentKey, plan.parts[i]!.title.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, ' ').trim() || 'Part ' + (i + 1),
  ]));
  return cutChapters(timeline, titles).map(({ startMs, title }) => ({ startMs, title }));
}

export function episodeChapters(plan: BoardEpisode) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return chapterMarks(plan).map(({ startMs, title }) => {
    const seconds = startMs / 1000;
    const hours = Math.floor(seconds / 3600);
    return (hours ? hours + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60) + ' ' + title;
  }).join('\n');
}

export function episodeScript(plan: BoardEpisode) {
  return plan.parts.map(part => part.narration?.trim()).filter(Boolean).join('\n\n');
}
