// Browser-safe evidence contract. No reads from the editor, storage, workers or customer ledger.
import { z } from 'zod';

export const episodeSuite = 'studio-episode-v1';
export const maxEpisodeBytes = 1024 * 1024;

const name = z.string().min(1).max(100).regex(/^[^\p{C}]+$/u).refine(v => v.trim() === v);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const ms = z.int().min(0).max(24 * 3600_000);
const pts = z.int().min(-60_000).max(24 * 3600_000);
const appearance = z.strictObject({
  atMs: ms, character: name, scope: z.enum(['story', 'episode']), expected: name, observed: name.nullable(),
});
const story = z.strictObject({
  id, title: name, startMs: ms, chapterMs: ms.nullable(), chapterTitle: name.nullable(), cutMs: ms.nullable(),
  sha256: digest.nullable(), videoMs: pts.nullable(), audioMs: pts.nullable(),
  visualCueMs: ms.nullable(), audioCueMs: ms.nullable(),
  appearances: z.array(appearance).max(240),
});
const schema = z.strictObject({
  suite: z.literal(episodeSuite), source: z.enum(['demo', 'measured']),
  episodeId: id, version: id, reviewer: name.nullable(), targetMs: ms.min(60_000).max(7_200_000),
  media: z.strictObject({
    sha256: digest, durationMs: ms.positive(), videoStartMs: pts, audioStartMs: pts,
    videoEndMs: pts, audioEndMs: pts, chapterCount: z.int().min(0).max(10_000),
  }).nullable(),
  revision: z.strictObject({ version: id, sha256: digest }).nullable(),
  stories: z.array(story).min(1).max(30),
});

export type EpisodeRun = z.infer<typeof schema>;
export type EpisodeStory = EpisodeRun['stories'][number];
export type EpisodeQaStatus = 'PASS' | 'REVIEW' | 'FAIL';
export type EpisodeCheck = 'evidence' | 'runtime' | 'boundary' | 'chapter' | 'continuity' | 'sync' | 'isolation';
export type EpisodeFinding = {
  check: EpisodeCheck;
  status: 'REVIEW' | 'FAIL';
  storyId: string | null;
  atMs: number | null;
  message: string;
};
export type EpisodeReport = {
  run: EpisodeRun;
  status: EpisodeQaStatus;
  eligible: boolean;
  findings: EpisodeFinding[];
  stories: {
    id: string;
    status: EpisodeQaStatus;
    endMs: number;
    chapterErrorMs: number | null;
    cutErrorMs: number | null;
    driftMs: number | null;
    packetDriftMs: number | null;
    changed: boolean | null;
    observed: number;
    planned: number;
  }[];
  metrics: {
    observed: number;
    planned: number;
    maxDriftMs: number | null;
    cumulativeDriftMs: number | null;
    maxChapterErrorMs: number | null;
    failures: number;
    reviews: number;
  };
};
export type EpisodeComparison = {
  baseline: EpisodeReport;
  candidate: EpisodeReport;
  allowed: string[];
  changed: string[];
  unexpected: string[];
  improved: string[];
  regressed: string[];
};

/** Plans contain no measured observations. The owner supplies the expected
 * visual reference separately from the review of the actual exported cut. */
export function episodeTemplate(): EpisodeRun {
  const titles = ['The lighthouse', 'The crossing', 'The island', 'The return', 'The harbour'];
  return {
    suite: episodeSuite, source: 'measured', episodeId: 'harbour-tales', version: 'cut-1',
    targetMs: 1_800_000, reviewer: null, media: null, revision: null,
    stories: titles.map((title, i) => ({
      id: 'story-' + (i + 1), title, startMs: i * 360_000, cutMs: null, chapterTitle: null, chapterMs: null,
      sha256: null, videoMs: null, audioMs: null, visualCueMs: null, audioCueMs: null,
      appearances: [15, 90, 210, 330].map(s => ({
        atMs: i * 360_000 + s * 1000, character: 'Fern', scope: 'episode', expected: 'yellow coat', observed: null,
      })),
    })),
  };
}

/** Illustrative values only. The candidate fixes the third story, while the
 * regression also changes the fifth story outside the authorised revision. */
export function episodeDemo(which: 'baseline' | 'candidate' | 'regression'): EpisodeRun {
  const run = episodeTemplate();
  const fakeHash = (n: number) => n.toString(16).padStart(64, '0');
  run.source = 'demo';
  run.episodeId = 'demo-harbour';
  run.reviewer = 'Example reviewer';
  run.version = which;
  run.media = {
    sha256: fakeHash(which === 'baseline' ? 1 : which === 'candidate' ? 2 : 3),
    durationMs: run.targetMs, chapterCount: run.stories.length,
    videoStartMs: 0, audioStartMs: 0, videoEndMs: run.targetMs, audioEndMs: run.targetMs,
  };
  if (which !== 'baseline') run.revision = { version: 'baseline', sha256: fakeHash(1) };
  for (const [i, s] of run.stories.entries()) {
    s.videoMs = s.audioMs = s.chapterMs = s.cutMs = s.startMs;
    s.visualCueMs = s.audioCueMs = s.startMs + 5_000;
    s.chapterTitle = s.title;
    s.sha256 = fakeHash(10 + i);
    for (const a of s.appearances) a.observed = a.expected;
    if (i === 2) {
      if (which === 'baseline') {
        s.appearances[2]!.observed = 'purple coat';
        s.audioCueMs += 240;
        s.chapterMs += 1_500;
      } else s.sha256 = fakeHash(30);
    }
    if (i === 4 && which === 'regression') {
      s.sha256 = fakeHash(50);
      s.audioCueMs += 360;
      s.cutMs += 900;
    }
  }
  return run;
}

const endOf = (run: EpisodeRun, i: number) => run.stories[i + 1]?.startMs ?? run.targetMs;

/** Strict boundary validation protects comparison identities. A malformed
 * reference plan is invalid input. Missing measurements instead produce
 * actionable REVIEW findings, and measured discrepancies can FAIL. */
export function parseEpisodeRun(input: unknown): EpisodeRun {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const index = issue.path[0] === 'stories' ? issue.path[1] : null;
    if (typeof index === 'number') throw new Error('Check story ' + (index + 1) + ' against the episode template.');
    throw new Error('Use a valid studio-episode-v1 report with all fields from the template.');
  }
  const run = parsed.data;
  const ids = new Set<string>();
  const references = new Map<string, string>();
  const scopes = new Map<string, string>();
  if (run.stories[0]!.startMs !== 0) throw new Error('The approved timeline must begin at 0 ms.');
  if (run.revision && run.revision.version === run.version) throw new Error('A revision cannot name itself as its predecessor.');
  for (const [i, s] of run.stories.entries()) {
    if (ids.has(s.id)) throw new Error('Each story needs a unique ID.');
    ids.add(s.id);
    const end = endOf(run, i);
    if (s.startMs >= end) throw new Error('Story starts must increase strictly within the planned runtime.');
    const seen = new Set<string>();
    for (const a of s.appearances) {
      if (a.atMs < s.startMs || a.atMs >= end) throw new Error('A character checkpoint is outside its planned story.');
      const character = a.character.normalize('NFKC').toLowerCase();
      const key = JSON.stringify([character, a.atMs]);
      if (seen.has(key)) throw new Error('A character appears twice at one checkpoint.');
      seen.add(key);
      if (scopes.has(character) && scopes.get(character) !== a.scope) {
        throw new Error('Each character needs one consistent scope. Use distinct IDs for separate roles.');
      }
      scopes.set(character, a.scope);
      const ref = JSON.stringify([a.scope === 'story' ? s.id : null, character]);
      if (references.has(ref) && references.get(ref) !== a.expected) {
        throw new Error('Conflicting reference looks. Use a story-scoped role for a planned change between stories.');
      }
      references.set(ref, a.expected);
    }
  }
  return run;
}

export function parseEpisodeJson(text: string): EpisodeRun {
  let bytes = 0;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes > maxEpisodeBytes) throw new Error('Episode files must be 1 MiB or smaller.');
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('Choose a valid JSON episode file.'); }
  return parseEpisodeRun(raw);
}

function planKey(run: EpisodeRun) {
  return JSON.stringify([run.episodeId, run.targetMs, run.stories.map(s => [
    s.id, s.title, s.startMs, s.appearances.map(a => [a.character, a.atMs, a.scope, a.expected]),
  ])]);
}

function checkVersions(base: EpisodeRun, next: EpisodeRun, allowed: string[]) {
  if (base.source !== next.source || planKey(base) !== planKey(next)) {
    throw new Error('Compare exports from the same approved episode plan and evidence source.');
  }
  if (base.version === next.version) throw new Error('Use different version labels for these cuts.');
  if (!base.media) throw new Error('Supply a baseline with a verified master fingerprint.');
  if (next.revision && (next.revision.version !== base.version || next.revision.sha256 !== base.media.sha256)) {
    throw new Error('The revision references a different baseline cut.');
  }
  if (new Set(allowed).size !== allowed.length || allowed.some(key => !base.stories.some(s => s.id === key))) {
    throw new Error('Select each authorised story exactly once from the approved plan.');
  }
}

function difference(value: number | null, ref: number | null) {
  return value === null || ref === null ? null : value - ref;
}
function peak(values: (number | null)[]) {
  const present = values.filter(v => v !== null);
  return present.length ? Math.max(...present.map(Math.abs)) : null;
}
function status(findings: EpisodeFinding[]): EpisodeQaStatus {
  return findings.some(f => f.status === 'FAIL') ? 'FAIL' : findings.length ? 'REVIEW' : 'PASS';
}

export function scoreEpisode(input: unknown, previous?: unknown, allowedStoryIds: string[] = []): EpisodeReport {
  const run = parseEpisodeRun(input);
  const base = previous === undefined ? null : parseEpisodeRun(previous);
  if (base) checkVersions(base, run, allowedStoryIds);
  else if (allowedStoryIds.length) throw new Error('Supply a baseline before authorising revisions.');

  const findings: EpisodeFinding[] = [];
  const add = (severity: EpisodeFinding['status'], check: EpisodeCheck, message: string,
    story?: EpisodeStory, atMs: number | null = story?.startMs ?? null) => {
    findings.push({ status: severity, check, message, storyId: story?.id ?? null, atMs });
  };
  const offset = (check: EpisodeCheck, amount: number | null, label: string, story?: EpisodeStory,
    warn = 80, fail = 150, atMs?: number) => {
    if (amount === null) add('REVIEW', check, label + ' is missing.', story, atMs);
    else if (Math.abs(amount) > warn) {
      add(Math.abs(amount) > fail ? 'FAIL' : 'REVIEW', check, label + ' differs by ' + amount + ' ms.', story, atMs);
    }
  };

  const { media } = run;
  if (!run.reviewer || run.reviewer.toLowerCase() === run.version.toLowerCase()) {
    add('REVIEW', 'evidence', 'Identify an independent reviewer of the exported cut.');
  }
  if (run.revision && !base) add('REVIEW', 'isolation', 'Supply the preceding cut to verify revision isolation.');
  const drift: (number | null)[] = [];
  if (!media) add('REVIEW', 'evidence', 'Inspect the exported master to measure its tracks and fingerprint.');
  else {
    if (media.videoEndMs <= media.videoStartMs || media.audioEndMs <= media.audioStartMs) {
      add('FAIL', 'runtime', 'A media track has no positive duration.');
    }
    if (media.chapterCount !== run.stories.length) add('FAIL', 'chapter', 'Embedded chapter count differs from the story count.');
    for (const [label, delta] of [
      ['Master runtime', media.durationMs - run.targetMs],
      ['Video start', media.videoStartMs], ['Audio start', media.audioStartMs],
      ['Video end', media.videoEndMs - run.targetMs], ['Audio end', media.audioEndMs - run.targetMs],
    ] as const) offset('runtime', delta, label, undefined, 150, 500);
    const first = media.audioStartMs - media.videoStartMs;
    const last = media.audioEndMs - media.videoEndMs;
    drift.push(first, last);
    offset('sync', first, 'Opening A/V offset');
    offset('sync', last, 'Closing A/V offset');
    offset('sync', last - first, 'Change in A/V offset from start to end');
    if (run.source === 'measured' && (/^0{60}/.test(media.sha256) ||
        ['demo-harbour', 'fixture-harbour'].includes(run.episodeId))) {
      add('FAIL', 'evidence', 'Example fingerprints cannot qualify as measured evidence.');
    }
  }

  const stories = run.stories.map((s, i) => {
    const from = findings.length;
    const endMs = endOf(run, i);
    const cutErrorMs = difference(s.cutMs, s.startMs);
    const chapterErrorMs = difference(s.chapterMs, s.cutMs);
    const driftMs = difference(s.audioCueMs, s.visualCueMs);
    const packetDriftMs = difference(s.audioMs, s.videoMs);
    drift.push(driftMs, packetDriftMs);
    offset('boundary', cutErrorMs, 'Observed start against plan', s, 150, 500);
    offset('chapter', chapterErrorMs, 'Chapter against observed start', s, 500, 1000);
    if (!s.chapterTitle) add('REVIEW', 'chapter', 'Missing chapter title.', s);
    else if (s.chapterTitle !== s.title) add('FAIL', 'chapter', 'Chapter title differs from the approved story.', s);
    const prior = run.stories[i - 1];
    for (const key of ['cutMs', 'chapterMs'] as const) {
      const value = s[key];
      const last = prior?.[key];
      if (value !== null && (value >= (media?.durationMs ?? run.targetMs) || (last != null && value <= last))) {
        add('FAIL', key === 'cutMs' ? 'boundary' : 'chapter', 'Start is out of order or beyond the master.', s);
      }
    }
    // Packet timestamps establish transport alignment. Visible and audible
    // event observations provide separate evidence about the actual content.
    offset('sync', packetDriftMs, 'Packet alignment', s);
    if ([s.videoMs, s.audioMs].some(value => value !== null && Math.abs(value - s.startMs) > 500)) {
      add('FAIL', 'sync', 'Packet evidence is not from this boundary.', s);
    }
    offset('sync', driftMs, 'Audio against visible cue', s, 80, 150, s.visualCueMs ?? s.startMs);
    if ([s.visualCueMs, s.audioCueMs].some(value => value !== null && (value < s.startMs || value >= endMs))) {
      add('FAIL', 'sync', 'The content cue falls outside this story.', s);
    }
    const observed = s.appearances.filter(a => a.observed !== null).length;
    const midpoint = (s.startMs + endMs) / 2;
    if (!s.appearances.some(a => a.atMs < midpoint) || !s.appearances.some(a => a.atMs >= midpoint)) {
      add('REVIEW', 'continuity', 'Plan character checks in both halves of this story.', s);
    }
    for (const a of s.appearances) {
      if (!a.observed) add('REVIEW', 'continuity', 'A planned character check needs an observation.', s, a.atMs);
      else if (a.observed !== a.expected) add('FAIL', 'continuity', 'Observed appearance differs from the approved reference.', s, a.atMs);
    }
    const previousStory = base?.stories[i];
    const changed = s.sha256 && previousStory?.sha256 ? s.sha256 !== previousStory.sha256 : null;
    if (!s.sha256 || (base && !previousStory?.sha256)) {
      add('REVIEW', 'isolation', 'Missing story fingerprint. Inspect the original media.', s);
    } else if (changed && !allowedStoryIds.includes(s.id)) {
      add('FAIL', 'isolation', 'An unapproved story changed between the two cuts.', s);
    }
    if (changed && media?.sha256 === base?.media?.sha256) {
      add('FAIL', 'evidence', 'Story hashes changed despite an identical master.', s);
    }
    if (changed === false && previousStory && s.appearances.some((a, n) => {
      const before = previousStory.appearances[n]!.observed;
      return before !== null && a.observed !== null && before !== a.observed;
    })) {
      add('REVIEW', 'evidence', 'Reviewers recorded different looks for identical story content.', s);
    }
    return {
      id: s.id, status: status(findings.slice(from)), endMs, chapterErrorMs, cutErrorMs, driftMs, packetDriftMs,
      changed, observed, planned: s.appearances.length,
    };
  });

  const cumulativeDriftMs = stories.length > 1
    ? difference(stories.at(-1)!.driftMs, stories[0]!.driftMs) : null;
  if (stories.length > 1 && cumulativeDriftMs !== null) offset('sync', cumulativeDriftMs, 'First-to-last story cue drift');
  const verdict = status(findings);
  const failures = findings.filter(f => f.status === 'FAIL').length;
  return {
    run, status: verdict, eligible: run.source === 'measured' && verdict === 'PASS', findings, stories,
    metrics: {
      planned: stories.reduce((sum, s) => sum + s.planned, 0),
      observed: stories.reduce((sum, s) => sum + s.observed, 0),
      maxDriftMs: peak(drift), cumulativeDriftMs, maxChapterErrorMs: peak(stories.map(s => s.chapterErrorMs)),
      failures, reviews: findings.length - failures,
    },
  };
}

export function compareEpisodes(previous: unknown, input: unknown, allowedStoryIds: string[] = []): EpisodeComparison {
  const baseline = scoreEpisode(previous);
  const candidate = scoreEpisode(input, baseline.run, allowedStoryIds);
  const changed = candidate.stories.filter(s => s.changed).map(s => s.id);
  const rank = { PASS: 0, REVIEW: 1, FAIL: 2 };
  const improved: string[] = [];
  const regressed: string[] = [];
  for (const [i, s] of candidate.stories.entries()) {
    const delta = rank[s.status] - rank[baseline.stories[i]!.status];
    if (delta < 0) improved.push(s.id);
    if (delta > 0) regressed.push(s.id);
  }
  return {
    baseline, candidate, allowed: [...allowedStoryIds], changed,
    unexpected: changed.filter(storyId => !allowedStoryIds.includes(storyId)), improved, regressed,
  };
}
