// Browser-safe checks on separately supplied exports. A passing report never releases a video.
import { z } from 'zod';

export const maxAnthologyBytes = 1024 * 1024;
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const name = z.string().min(1).max(160).regex(/^[^\p{C}]+$/u).refine(v => v === v.trim());
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const ms = z.int().min(0).max(24 * 3600_000);
const pts = z.int().min(-60_000).max(24 * 3600_000);
const segment = z.strictObject({
  id, kind: z.enum(['cold', 'intro', 'story', 'bridge', 'conclusion']), title: name,
  startMs: ms, durationMs: ms.positive(), sha256: hash.nullable(),
  // Absolute timestamps on the master.
  chapterMs: ms.nullable(), chapterTitle: name.nullable(), cutMs: ms.nullable(),
  // Cues and appearance checkpoints are offsets from this segment's start.
  visualCueMs: ms.nullable(), audioCueMs: ms.nullable(),
  appearances: z.array(z.strictObject({
    atMs: ms, character: name, scope: z.enum(['story', 'episode']), expected: name, observed: name.nullable(),
  })).max(240),
});
const schema = z.strictObject({
  schema: z.literal('studio.anthology.v1'), source: z.enum(['demo', 'measured']),
  episodeId: id, version: id, reviewer: name.nullable(), previousSha256: hash.nullable(),
  media: z.strictObject({
    sha256: hash, durationMs: ms.positive(), videoStartMs: pts, audioStartMs: pts, videoEndMs: pts, audioEndMs: pts,
    chapterCount: z.int().min(0).max(10_000),
  }),
  segments: z.array(segment).min(1).max(14),
});

export type AnthologyCut = z.infer<typeof schema>;
export type AnthologySegment = z.infer<typeof segment>;
export type AnthologyFinding = {
  status: 'FAIL' | 'REVIEW';
  check: 'format' | 'evidence' | 'runtime' | 'boundary' | 'chapter' | 'sync' | 'continuity' | 'isolation';
  segmentId: string | null;
  message: string;
};
type Verdict = AnthologyFinding['status'] | 'PASS';
export type AnthologyReport = {
  cut: AnthologyCut;
  status: Verdict;
  eligible: boolean;
  findings: AnthologyFinding[];
  segments: {
    id: string;
    status: Verdict;
    shiftMs: number;
    changed: boolean | null;
    driftMs: number | null;
  }[];
  metrics: { planned: number; observed: number; cumulativeDriftMs: number | null; maxDriftMs: number | null };
};
export type AnthologyComparison = {
  baseline: AnthologyReport;
  candidate: AnthologyReport;
  allowed: string[];
  changed: string[];
  unexpected: string[];
  shifted: string[];
};

/** Fictional cuts for rehearsal. Ignore the assembly clock when comparing
 * content. A 15-second correction to story 3 moves the next five segments. */
export function anthologyDemo(): { baseline: AnthologyCut; candidate: AnthologyCut } {
  const digest = (n: number) => n.toString(16).padStart(64, '0');
  const titles = ['The lighthouse', 'The crossing', 'The island', 'The return', 'The harbour'];
  function make(revised: boolean): AnthologyCut {
    const segments: AnthologySegment[] = [];
    let time = 0;
    function add(id: string, kind: AnthologySegment['kind'], title: string, seconds: number) {
      const durationMs = seconds * 1000;
      const chapterTitle = kind === 'cold' ? 'Intro' : kind === 'story' ? title : null;
      const third = id === 'story-3';
      const checks = kind === 'cold' ? [] : kind === 'story' ? [0.1, 0.35, 0.65, 0.9] : [0.25, 0.75];
      segments.push({
        id, kind, title, startMs: time, durationMs, sha256: digest(revised && third ? 31 : segments.length + 10),
        chapterMs: chapterTitle ? time : null, chapterTitle, cutMs: time, visualCueMs: 1000, audioCueMs: 1000,
        appearances: checks.map(ratio => ({
          atMs: Math.round(ratio * (third ? 322 : seconds)) * 1000, character: 'Fern', scope: 'episode',
          expected: 'yellow coat', observed: third && !revised ? 'purple coat' : 'yellow coat',
        })),
      });
      time += durationMs;
    }
    add('cold', 'cold', 'Harbour tales', 4);
    add('intro', 'intro', 'Introduction', 20);
    for (const [index, seconds] of [318, 340, 322, 361, 335].entries()) {
      if (index) add('bridge-' + index, 'bridge', 'Bridge ' + index, 10);
      add('story-' + (index + 1), 'story', titles[index]!, seconds + (index === 2 && revised ? 15 : 0));
    }
    add('conclusion', 'conclusion', 'Conclusion', 60);
    return {
      schema: 'studio.anthology.v1', source: 'demo', episodeId: 'demo-harbour', version: revised ? 'cut-2' : 'cut-1',
      reviewer: 'Scripted observations', previousSha256: revised ? digest(1) : null,
      media: {
        sha256: digest(revised ? 2 : 1), durationMs: time, videoStartMs: 0, audioStartMs: 0,
        videoEndMs: time, audioEndMs: time, chapterCount: 6,
      },
      segments,
    };
  }
  return { baseline: make(false), candidate: make(true) };
}

const normal = (v: string) => v.normalize('NFKC').toLowerCase();

/** Reject ambiguous references up front. Missing observations or violations of
 * the production timing guide instead get findings on the relevant segment. */
export function parseAnthologyCut(input: unknown): AnthologyCut {
  // Bound array traversal even for callers that already parsed their JSON.
  if (input && typeof input === 'object' && 'segments' in input && Array.isArray(input.segments)) {
    if (input.segments.length > 14 || input.segments.some(s => Array.isArray(s?.appearances) && s.appearances.length > 240)) {
      throw new Error('Too many anthology segments or appearance checks.');
    }
  }
  const result = schema.safeParse(input);
  if (!result.success) throw new Error('Use the complete studio.anthology.v1 format for each cut.');
  const cut = result.data;
  const n = cut.segments.filter(s => s.kind === 'story').length;
  if (n !== 5 && n !== 6) throw new Error('An anthology needs five or six stories.');
  const order = ['cold', 'intro', 'story'];
  for (let i = 1; i < n; i++) order.push('bridge', 'story');
  order.push('conclusion');
  if (order.length !== cut.segments.length || cut.segments.some((s, i) => s.kind !== order[i])) {
    throw new Error('Use a cold open, introduction, one bridge between each pair of stories and a conclusion.');
  }
  const ids = new Set<string>();
  const scopes = new Map<string, string>();
  const references = new Map<string, string>();
  let start = 0;
  for (const s of cut.segments) {
    if (ids.has(normal(s.id))) throw new Error('Segment IDs must be unique.');
    ids.add(normal(s.id));
    if (s.startMs !== start) throw new Error('The timeline must start at zero and have no gaps or overlaps.');
    start += s.durationMs;
    const seen = new Set<string>();
    for (const a of s.appearances) {
      if (a.atMs >= s.durationMs) throw new Error('Use appearance offsets within the segment.');
      const character = normal(a.character);
      const key = JSON.stringify([character, a.atMs]);
      if (seen.has(key)) throw new Error('Duplicate appearance at a single checkpoint.');
      seen.add(key);
      if (scopes.has(character) && scopes.get(character) !== a.scope) {
        throw new Error('A recurring character needs one consistent scope.');
      }
      scopes.set(character, a.scope);
      if (a.scope === 'story' && s.kind !== 'story') throw new Error('Use episode scope outside a story.');
      const reference = JSON.stringify([a.scope === 'story' ? s.id : null, character]);
      if (references.has(reference) && references.get(reference) !== a.expected) {
        throw new Error('Conflicting appearance references for the same role.');
      }
      references.set(reference, a.expected);
    }
  }
  return cut;
}

export function parseAnthologyJson(text: string): AnthologyCut {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
    if (bytes > maxAnthologyBytes) throw new Error('Anthology files must be 1 MiB or smaller.');
  }
  let input: unknown;
  try { input = JSON.parse(text); } catch { throw new Error('Choose a valid JSON anthology file.'); }
  return parseAnthologyCut(input);
}

const seconds = {
  cold: [3, 5], intro: [15, 25], story: [240, 420], bridge: [5, 15], conclusion: [45, 90],
} as const;

function verdict(findings: AnthologyFinding[]): Verdict {
  return findings.some(f => f.status === 'FAIL') ? 'FAIL' : findings.length ? 'REVIEW' : 'PASS';
}

function diff(value: number | null, reference: number | null) {
  return value === null || reference === null ? null : value - reference;
}

function plan(cut: AnthologyCut) {
  // Keep relative checkpoints and references fixed during a repair. Elapsed
  // segment lengths are compared separately so later clocks can move.
  return JSON.stringify(cut.segments.map(s => [
    s.id, s.kind, s.title, s.appearances.map(a => [a.character, a.scope, a.expected, a.atMs]),
  ]));
}

const hasChapter = (s: AnthologySegment) => s.chapterTitle !== null || s.chapterMs !== null;

// A valid bridge marker and a valid story marker are distinct editorial
// choices. Compare their anchors, never the absolute time on a later cut.
function chapterAnchor(cut: AnthologyCut, i: number) {
  const s = cut.segments[i]!;
  const prior = cut.segments[i - 1];
  if (s.kind === 'conclusion' && !hasChapter(s)) return null;
  if (s.kind === 'story' && prior?.kind === 'bridge' && s.chapterMs !== null &&
      Math.abs(s.chapterMs - prior.startMs) < Math.abs(s.chapterMs - s.startMs)) return prior;
  return s;
}

function evaluate(cut: AnthologyCut, baseline?: AnthologyCut, allowed: string[] = []): AnthologyReport {
  const findings: AnthologyFinding[] = [];
  const add = (status: AnthologyFinding['status'], check: AnthologyFinding['check'], message: string, s?: AnthologySegment) => {
    findings.push({ status, check, message, segmentId: s?.id ?? null });
  };
  const drift: number[] = [];
  function offset(check: AnthologyFinding['check'], delta: number | null, label: string,
    s?: AnthologySegment, warn = 80, fail = 150) {
    if (delta === null) add('REVIEW', check, label + ' is missing.', s);
    else if (Math.abs(delta) > warn) {
      add(Math.abs(delta) > fail ? 'FAIL' : 'REVIEW', check, label + ' differs by ' + delta + ' ms.', s);
    }
  }
  const { media, segments } = cut;
  const last = segments.at(-1)!;
  const duration = last.startMs + last.durationMs;
  if (!cut.reviewer || normal(cut.reviewer) === normal(cut.version)) {
    add('REVIEW', 'evidence', 'Record an independent review of the exported master.');
  }
  if (cut.source === 'measured' && (cut.episodeId === 'demo-harbour' ||
      [media.sha256, cut.previousSha256, ...segments.map(s => s.sha256)].some(v => v && /^0{55}/.test(v)))) {
    add('FAIL', 'evidence', 'Example fingerprints cannot establish measured evidence.');
  }
  if (cut.previousSha256 === media.sha256) add('FAIL', 'isolation', 'A revision cannot reference its own bytes.');
  if (!baseline && cut.previousSha256) add('REVIEW', 'isolation', 'Compare this revision with its previous master.');
  if (baseline && cut.previousSha256 !== baseline.media.sha256) {
    add('FAIL', 'isolation', 'The revised master must reference this exact baseline.');
  }
  if ([duration, media.durationMs].some(value => value < 1500_000 || value > 2160_000)) {
    add('FAIL', 'runtime', 'The full anthology must run 25 to 36 minutes.');
  }
  offset('runtime', media.durationMs - duration, 'Master against timeline', undefined, 150, 500);
  for (const track of ['video', 'audio'] as const) {
    const start = media[track === 'video' ? 'videoStartMs' : 'audioStartMs'];
    const end = media[track === 'video' ? 'videoEndMs' : 'audioEndMs'];
    if (end <= start) add('FAIL', 'runtime', 'An audio or video track has no duration.');
    offset('runtime', start, track + ' start', undefined, 150, 500);
    offset('runtime', end - duration, track + ' end', undefined, 150, 500);
  }
  const firstOffset = media.audioStartMs - media.videoStartMs;
  const lastOffset = media.audioEndMs - media.videoEndMs;
  drift.push(firstOffset, lastOffset);
  offset('sync', firstOffset, 'Opening audio offset');
  offset('sync', lastOffset, 'Closing audio offset');
  offset('sync', lastOffset - firstOffset, 'Opening to closing audio drift');

  // Intro includes the title flash. A bridge may belong to the next story's
  // chapter. A conclusion chapter is optional. Count every marker exactly once.
  const chapterCount = 1 + segments.filter(s => s.kind === 'story').length + Number(hasChapter(last));
  if (media.chapterCount !== chapterCount) add('FAIL', 'chapter', 'The master has an unexpected chapter count.');
  let planned = 0;
  let observed = 0;
  const reports = segments.map((s, i) => {
    const from = findings.length;
    const [min, max] = seconds[s.kind];
    if (s.durationMs < min * 1000 || s.durationMs > max * 1000) {
      add('FAIL', 'format', 'This segment must run ' + min + ' to ' + max + ' seconds.', s);
    }
    offset('boundary', diff(s.cutMs, s.startMs), 'Observed cut against timeline', s, 150, 500);
    if (s.cutMs !== null && s.cutMs >= media.durationMs) add('FAIL', 'boundary', 'Cut falls outside the master.', s);
    const chapter = s.kind === 'cold' || s.kind === 'story' || (s.kind === 'conclusion' && hasChapter(s));
    if (chapter) {
      const title = s.kind === 'cold' ? 'Intro' : s.title;
      if (s.chapterTitle === null) add('REVIEW', 'chapter', 'Record the embedded chapter title.', s);
      else if (s.chapterTitle !== title) add('FAIL', 'chapter', 'The embedded chapter has the wrong title.', s);
      if (s.kind === 'cold' && s.chapterMs !== null && s.chapterMs !== 0) add('FAIL', 'chapter', 'Intro must start at zero.', s);
      if (s.chapterMs !== null && s.chapterMs >= media.durationMs) add('FAIL', 'chapter', 'Chapter falls outside the master.', s);
      offset('chapter', diff(s.chapterMs, chapterAnchor(cut, i)!.cutMs), 'Chapter against observed cut', s, 500, 1000);
    } else if (hasChapter(s)) add('FAIL', 'chapter', 'Unexpected separate chapter for the introduction or a bridge.', s);

    const driftMs = diff(s.audioCueMs, s.visualCueMs);
    if (driftMs !== null) drift.push(driftMs);
    offset('sync', driftMs, 'Audio against visible cue', s);
    if ([s.audioCueMs, s.visualCueMs].some(v => v !== null && v >= s.durationMs)) {
      add('FAIL', 'sync', 'Cue offset falls outside this segment.', s);
    }
    planned += s.appearances.length;
    const midpoint = s.durationMs / 2;
    if (s.kind !== 'cold' && !s.appearances.length) add('REVIEW', 'continuity', 'Plan an appearance check for this segment.', s);
    else if (s.kind === 'story' && (!s.appearances.some(a => a.atMs < midpoint) || !s.appearances.some(a => a.atMs >= midpoint))) {
      add('REVIEW', 'continuity', 'Check appearances in both halves of the story.', s);
    }
    for (const a of s.appearances) {
      if (a.observed === null) add('REVIEW', 'continuity', 'Record the appearance at +' + a.atMs + ' ms.', s);
      else {
        observed++;
        if (a.observed !== a.expected) add('FAIL', 'continuity', 'Appearance differs from the reference at +' + a.atMs + ' ms.', s);
      }
    }

    const before = baseline?.segments[i];
    const movedChapter = baseline && before && (s.kind === 'conclusion' ||
      (s.kind === 'story' && before.chapterMs !== null && s.chapterMs !== null)) &&
      chapterAnchor(cut, i)?.id !== chapterAnchor(baseline, i)?.id;
    const contentChanged = before && s.sha256 && before.sha256 ? s.sha256 !== before.sha256 : null;
    const changed = movedChapter || (before && s.durationMs !== before.durationMs) ? true : contentChanged;
    if (!s.sha256 || (before && !before.sha256)) add('REVIEW', 'isolation', 'Inspect both cuts for segment fingerprints.', s);
    if (before) {
      if (changed && !allowed.includes(s.id)) {
        add('FAIL', 'isolation', 'Content, duration or chapter placement changed outside the approved repair.', s);
      }
      if (changed && baseline?.media.sha256 === media.sha256) add('FAIL', 'evidence', 'The master bytes did not change.', s);
      if (s.durationMs !== before.durationMs && s.sha256 && s.sha256 === before.sha256) {
        add('FAIL', 'evidence', 'A new duration needs new segment evidence.', s);
      }
      if (contentChanged === false && s.appearances.some((a, j) => {
        const old = before.appearances[j]!.observed;
        return old !== null && a.observed !== null && old !== a.observed;
      })) add('REVIEW', 'evidence', 'Reviewers disagreed about an unchanged segment.', s);
    }
    return { id: s.id, status: verdict(findings.slice(from)), shiftMs: before ? s.startMs - before.startMs : 0, changed, driftMs };
  });

  const cumulativeDriftMs = diff(reports.at(-1)!.driftMs, reports[0]!.driftMs);
  if (cumulativeDriftMs !== null) offset('sync', cumulativeDriftMs, 'First to last cue drift');
  const status = verdict(findings);
  return {
    cut, status, eligible: status === 'PASS' && cut.source === 'measured', findings, segments: reports,
    metrics: { planned, observed, cumulativeDriftMs, maxDriftMs: Math.max(...drift.map(Math.abs)) },
  };
}

export function scoreAnthology(input: unknown): AnthologyReport {
  return evaluate(parseAnthologyCut(input));
}

export function compareAnthology(previous: unknown, next: unknown, allowed: string[] = []): AnthologyComparison {
  const a = parseAnthologyCut(previous);
  const b = parseAnthologyCut(next);
  if (a.source !== b.source || a.episodeId !== b.episodeId || plan(a) !== plan(b)) {
    throw new Error('Compare the same episode, source, running order and relative appearance references.');
  }
  if (normal(a.version) === normal(b.version)) throw new Error('Supply two different versions.');
  if (new Set(allowed).size !== allowed.length || allowed.some(id => !a.segments.some(s => s.id === id))) {
    throw new Error('Select each authorised segment once from the baseline.');
  }
  const candidate = evaluate(b, a, allowed);
  const changed = candidate.segments.filter(s => s.changed).map(s => s.id);
  return {
    baseline: evaluate(a), candidate, allowed: [...allowed], changed,
    unexpected: changed.filter(id => !allowed.includes(id)),
    shifted: candidate.segments.filter(s => s.shiftMs !== 0).map(s => s.id),
  };
}
