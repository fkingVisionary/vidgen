import { z } from 'zod';
import { anthologyDemo, parseAnthologyCut } from './studio-anthology.ts';

/** Portable, channel-scoped performance evidence. No account or provider identifiers are required. */
export const audienceAges = [1, 24, 72, 168, 672, 720] as const;
export type AudienceAge = typeof audienceAges[number];
export type AudienceFormat = 'episode' | 'short';
export const maxAudienceBytes = 16 * 1024 * 1024;
export type RetentionPoint = { atMs: number; depthBps: number };
export type AudienceSegment = {
  id: string; title: string; kind: 'cold' | 'intro' | 'story' | 'bridge' | 'conclusion' | 'scene';
  startMs: number; durationMs: number;
};
export type AudienceSnapshot = {
  ageHours: AudienceAge; views: number; engagedViews?: number | null; watchSeconds: number | null; impressions: number | null;
  ctrBps: number | null; subscribers: number | null; linkShown: number | null; linkClicks: number | null;
  retention: RetentionPoint[];
};
export const audienceFeatures = ['opening', 'titleStyle', 'thumbnail', 'pace'] as const;
export type AudienceFeature = typeof audienceFeatures[number];
export type AudienceVideo = {
  id: string; title: string; format: AudienceFormat; parentId: string | null; publishedAt: string;
  durationMs: number; masterSha256: string; costCents: number | null;
  features: Partial<Record<AudienceFeature, string>>;
  segments: AudienceSegment[]; snapshots: AudienceSnapshot[];
};
export type AudienceDecision = { cutoff: string; version: number; learningId: string; ageHours: AudienceAge; format: AudienceFormat;
  feature: AudienceFeature; action: 'test' | 'decline' | 'undo'; reason: string; evidence: string };
export type AudienceBook = {
  decisions: AudienceDecision[];
  schema: 'studio.audience.v1'; channelId: string; source: 'demo' | 'measured'; asOf: string; videos: AudienceVideo[];
};


const code = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const text = (max: number) => z.string().min(1).max(max).regex(/^[^\p{C}\u2028\u2029]+$/u).refine(v => v === v.trim());
const count = z.int().min(0).max(10_000_000_000);
const age = z.literal(audienceAges);
const format = z.enum(['episode', 'short']);
const time = z.iso.datetime({ offset: true }).refine(t => Number.isFinite(Date.parse(t)) && +t.slice(0, 4) >= 1970 && +t.slice(0, 4) < 9999)
  .transform(t => new Date(t).toISOString());
const duration = z.int().positive().max(86_400_000);
const point = z.strictObject({ atMs: z.int().nonnegative(), depthBps: z.int().min(0).max(100_000) });
const snapshot = z.strictObject({
  ageHours: age, views: count, engagedViews: count.nullable().default(null), watchSeconds: z.int().min(0).max(100_000_000_000).nullable(),
  impressions: count.nullable(), ctrBps: z.int().min(0).max(10_000).nullable(), subscribers: z.int().min(-1e10).max(1e10).nullable(),
  linkShown: count.nullable(), linkClicks: count.nullable(), retention: z.array(point).max(5000),
});
const segment = z.strictObject({
  id: code, title: text(160), kind: z.enum(['cold', 'intro', 'story', 'bridge', 'conclusion', 'scene']),
  startMs: z.int().nonnegative(), durationMs: duration,
});
const feature = text(56).optional();
const video = z.strictObject({
  id: code, title: text(160), format, parentId: code.nullable(), publishedAt: time,
  durationMs: duration, masterSha256: z.string().regex(/^[0-9a-f]{64}$/), costCents: z.int().min(0).max(1_000_000_000).nullable(),
  features: z.strictObject({ opening: feature, titleStyle: feature, thumbnail: feature, pace: feature }),
  segments: z.array(segment).max(250), snapshots: z.array(snapshot).max(audienceAges.length),
});
const decision = z.strictObject({
  cutoff: time, version: z.int().positive(), learningId: z.string().min(1).max(1024), ageHours: age, format,
  feature: z.enum(audienceFeatures), action: z.enum(['test', 'decline', 'undo']), reason: text(240),
  evidence: z.string().min(1).max(500_000),
});
const schema = z.strictObject({
  schema: z.literal('studio.audience.v1'), source: z.enum(['demo','measured']), channelId: code, asOf: time,
  videos: z.array(video).max(500), decisions: z.array(decision).max(500).default([]),
});

function checkSize(value: string) {
  if (value.length <= Math.floor(maxAudienceBytes / 3)) return;
  let bytes = 0;
  for (const char of value) {
    const cp = char.codePointAt(0)!;
    bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    if (bytes > maxAudienceBytes) throw new Error('The channel workbook exceeds 16 MiB.');
  }
}

function validateVideo(v: AudienceVideo, book: AudienceBook, byId: Map<string, AudienceVideo>) {
  const publication = Date.parse(v.publishedAt);
  const horizon = Date.parse(book.asOf);
  if (publication > horizon) throw new Error('The workbook predates an upload. Advance the reporting date.');
  if (v.parentId !== null && (v.format !== 'short' || byId.get(v.parentId)?.format !== 'episode')) {
    throw new Error('Link a Short only to an episode in this channel.');
  }
  if (book.source === 'measured' && /^0{48}/.test(v.masterSha256)) {
    throw new Error('Keep the example masters separate from measured performance.');
  }
  let pos = 0;
  const ids = new Set<string>();
  for (const s of v.segments) {
    if (ids.has(s.id) || s.startMs !== pos) throw new Error('Give segments unique IDs and continuous timings from the start.');
    ids.add(s.id);
    pos += s.durationMs;
  }
  if (pos && pos !== v.durationMs) throw new Error('The segment timeline must cover exactly the uploaded master.');
  const ages = new Set<AudienceAge>();
  for (const s of v.snapshots) {
    if (ages.has(s.ageHours)) throw new Error('Each upload can have only one observation at each age.');
    ages.add(s.ageHours);
    if (publication + s.ageHours * 3_600_000 > horizon) throw new Error('An observation is too early for its selected age.');
    if (s.ctrBps !== null && !s.impressions) throw new Error('An impression click rate requires measured impressions.');
    if (s.engagedViews != null && (v.format !== 'short' || s.engagedViews > s.views)) {
      throw new Error('Only Shorts have engaged views and they cannot exceed total views.');
    }
    if ((!s.views && (s.retention.length || s.watchSeconds)) || (s.engagedViews === 0 && s.watchSeconds)) {
      throw new Error('Check the watch time and view counts before importing.');
    }
    if ((s.linkClicks !== null || s.linkShown !== null) && !v.parentId) {
      throw new Error('Attribution requires an explicitly linked Short and episode.');
    }
    if (s.linkClicks !== null && (s.linkShown === null || s.linkClicks > s.linkShown)) {
      throw new Error('Supply eligible link exposures covering all recorded clicks.');
    }
    let last = -1;
    for (const p of s.retention) {
      if (p.atMs <= last || p.atMs > v.durationMs) throw new Error('Use increasing, unique retention times within the upload.');
      last = p.atMs;
    }
  }
  v.snapshots.sort((a, b) => a.ageHours - b.ageHours);
}

export function parseAudienceBook(input: unknown): AudienceBook {
  // Bound nested arrays before schema validation can allocate one error per point.
  let points = 0;
  if (input && typeof input === 'object' && 'videos' in input && Array.isArray(input.videos)) {
    if (input.videos.length > 500) throw new Error('Use up to 500 uploads per workbook.');
    for (const v of input.videos) {
      if (Array.isArray(v?.segments) && v.segments.length > 250) throw new Error('Use up to 250 segments per upload.');
      if (!Array.isArray(v?.snapshots)) continue;
      if (v.snapshots.length > audienceAges.length) throw new Error('Use one snapshot per reporting age.');
      for (const s of v.snapshots) if (Array.isArray(s?.retention)) {
        points += s.retention.length;
        if (s.retention.length > 5000 || points > 200000) throw new Error('Limit retention to 5,000 points per snapshot and 200,000 in total.');
      }
    }
  }
  if (input && typeof input === 'object' && 'decisions' in input && Array.isArray(input.decisions) && input.decisions.length > 500) {
    throw new Error('Archive the decision history after 500 revisions.');
  }
  const result = schema.safeParse(input);
  if (!result.success) throw new Error('Check the channel workbook format, timestamps with timezone, identifiers and metric units.');
  const book = result.data;
  checkSize(JSON.stringify(book));
  const byId = new Map(book.videos.map(v => [v.id, v]));
  if (byId.size !== book.videos.length || new Set(book.videos.map(v => v.masterSha256)).size !== book.videos.length) {
    throw new Error('Each upload and master must appear once. Add later observations to the existing upload.');
  }
  for (const v of book.videos) validateVideo(v, book, byId);
  const state = new Map<string, AudienceDecision>();
  let previous = 0;
  for (const [i, d] of book.decisions.entries()) {
    let binding: unknown;
    try { binding = JSON.parse(d.evidence); } catch { throw new Error('Invalid decision record.'); }
    if (d.version !== i + 1 || !Array.isArray(binding) || binding[0] !== book.source || binding[1] !== book.channelId ||
        binding[2] !== d.format || binding[3] !== d.ageHours || binding[4] !== d.feature || binding[5] !== d.learningId) {
      throw new Error('The decision history is out of sequence or belongs to a different channel or experiment.');
    }
    const date = Date.parse(d.cutoff);
    let key: unknown;
    try { key = JSON.parse(d.learningId); } catch { throw new Error('Invalid experiment identity.'); }
    if (date < previous || date > Date.parse(book.asOf) || !Array.isArray(key) || key.length !== 7 ||
        key.slice(0, 5).some((k, index) => k !== binding[index]) || !text(112).safeParse(key[5]).success ||
        !text(112).safeParse(key[6]).success || key[5] === key[6] || binding.length !== 13 ||
        binding[6] !== 'TEST' || !['hold30Bps','ctrBps','averageViewedBps'].includes(binding[7]) ||
        !Number.isSafeInteger(binding[10]) || !binding[10] || !Array.isArray(binding[12])) {
      throw new Error('Check the decision date, experiment and supporting observations.');
    }
    previous = date;
    const prior = state.get(d.learningId);
    if (d.action === 'undo' && (!prior || prior.action === 'undo' || d.evidence !== prior.evidence)) {
      throw new Error('A reversal must reference the last active decision.');
    }
    if (d.action !== 'undo' && prior && prior.action !== 'undo' && d.evidence === prior.evidence) {
      throw new Error('Undo an existing decision before replacing it.');
    }
    state.set(d.learningId, d);
  }
  const active = new Set<string>();
  for (const d of state.values()) if (d.action === 'test') {
    const scope = JSON.stringify([d.feature, d.ageHours, d.format, JSON.parse(d.evidence)[12]]);
    if (active.has(scope)) throw new Error('A feature already has a test on this evidence.');
    active.add(scope);
  }
  return book;
}

export function parseAudienceJson(value: string) {
  checkSize(value);
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { throw new Error('Choose a valid UTF-8 channel JSON workbook.'); }
  return parseAudienceBook(raw);
}

export function advanceAudienceBook(book: AudienceBook, asOf: string) {
  const next = parseAudienceBook({ ...book, asOf });
  if (Date.parse(next.asOf) < Date.parse(book.asOf)) throw new Error('A reporting date cannot move backwards.');
  return next;
}

export function audienceTemplate(channelId = 'my-channel', asOf = new Date().toISOString()): AudienceBook {
  return parseAudienceBook({ schema: 'studio.audience.v1', channelId, source: 'measured', asOf, videos: [], decisions: [] });
}

/** Retain only timing and master identity from a locally inspected export.
 * Publishing is an external fact supplied by the owner, never inferred from QA. */
export function registerAudienceVideo(
  book: AudienceBook, item: Omit<AudienceVideo, 'segments' | 'snapshots'> & { segments?: AudienceSegment[] }, cut?: unknown,
) {
  const upload = { segments: [], ...item, snapshots: [] };
  if (cut !== undefined) {
    const checked = parseAnthologyCut(cut);
    if (book.source !== checked.source || upload.format !== 'episode' || upload.masterSha256 !== checked.media.sha256 ||
        upload.durationMs !== checked.media.durationMs) throw new Error('The inspection must match this exact episode, runtime and source.');
    upload.segments = checked.segments.map(({ id, kind, title, startMs, durationMs }, i) => ({
      id, kind, title, startMs, durationMs: i === checked.segments.length - 1 ? upload.durationMs - startMs : durationMs,
    }));
    if (Math.abs(upload.segments.at(-1)!.durationMs - checked.segments.at(-1)!.durationMs) > 500) {
      throw new Error('The inspection timeline differs from the master runtime.');
    }
  }
  return parseAudienceBook({ ...book, videos: [...book.videos, upload] });
}

/** Deterministic, invented data for testing. No relation to an actual channel. */
export function audienceDemo(): AudienceBook {
  const videos: AudienceVideo[] = [];
  const asOf = '2026-12-19T00:00:00.000Z';
  const titles = ['The lighthouse that moved', 'A message under the ice', 'The impossible crossing',
    'Dinner at the end of the world', 'A station in the clouds', 'The clock that lost a day',
    'Returning to the island', 'Five surprises at sea', 'The wandering coast', 'Hidden in the tide'];
  const { candidate } = anthologyDemo();
  const sections = candidate.segments.map(({ id, kind, title, startMs, durationMs }) => ({ id, kind, title, startMs, durationMs }));
  const ages = [85, 75, 65, 55, 45, 35, 25, 15, 9, 2];
  const fraction = [4, 26, 62, 82, 98, 100];
  for (const [i, title] of titles.entries()) {
    for (const short of [false, true]) {
      const day = ages[i]!;
      const hoursAgo = day * 24 - (short ? 18 : 0);
      const id = 'ep-' + (i + 1);
      const direct = !!(i & 1);
      const question = !!(i & 2);
      const fast = !!(i & 4);
      const length = short ? 45_000 : candidate.media.durationMs;
      const snapshots: AudienceSnapshot[] = [];
      for (const [j, ageHours] of audienceAges.entries()) {
        if (ageHours > hoursAgo || (i === 8 && ageHours === 168)) continue;
        const views = Math.round((short ? 6200 : 2500) * (i + 2) / 5 * fraction[j]! / 100);
        const engaged = Math.round(views * (0.62 + (i % 3) / 40));
        const impressions = Math.round(views * 13.35);
        const ctrBps = (question ? 614 : 471) + (i % 3) * 9 - j * 5;
        const linkShown = short ? Math.round(engaged * 0.65) : null;
        const retention: RetentionPoint[] = [];
        const step = short ? 1000 : 15_000;
        for (let atMs = 0; atMs <= length; atMs += step) {
          const onset = direct ? 1330 : 2360;
          const fall = Math.min(1, atMs / (short ? 4000 : 30000)) * onset;
          const dip = short ? 0 : (atMs >= 720_000 ? 930 : 0);
          const rise = short ? 0 : Math.max(0, 1 - Math.abs(atMs - 1_245_000) / 30_000) * 1260;
          const tail = (short ? 3700 : 4700) + (fast ? -440 : 220);
          const depthBps = Math.round((short ? 11300 : 10000) - fall - tail * atMs / length - dip + rise + (i % 3) * 42 - j * 12);
          retention.push({ atMs, depthBps });
        }
        const watched = retention.slice(1).reduce((sum, point, k) => sum + (point.depthBps + retention[k]!.depthBps)
          * step / 20_000_000, 0);
        snapshots.push({ ageHours, views, engagedViews: short ? engaged : null,
          watchSeconds: Math.round((short ? engaged : views) * watched),
          impressions: short ? null : impressions, ctrBps: short ? null : ctrBps, subscribers: Math.round(views / (short ? 210 : 81)),
          linkShown, linkClicks: linkShown === null ? null : Math.round(linkShown * 0.039), retention });
      }
      videos.push({
        id: short ? 'short-' + (i + 1) : id, title: short ? title + ' · Short' : title, format: short ? 'short' : 'episode',
        parentId: short ? id : null, durationMs: length,
        masterSha256: (videos.length + 1).toString(16).padStart(64, '0'),
        publishedAt: new Date(Date.parse(asOf) - hoursAgo * 3_600_000).toISOString(),
        costCents: short ? 250 + 12 * i : 14550 + i * 87,
        features: { opening: direct ? 'Surprise first' : 'Setting first', titleStyle: question ? 'Question' : 'Statement',
          thumbnail: i % 3 ? 'Portrait' : 'Landmark', pace: fast ? 'Brisk' : 'Measured' },
        segments: short ? [{ id: 'hook', kind: 'scene', title: 'Hook', startMs: 0, durationMs: 5000 },
          { id: 'story', kind: 'scene', title: 'Story', startMs: 5000, durationMs: 35_000 },
          { id: 'end', kind: 'scene', title: 'End card', startMs: 40_000, durationMs: 5000 }] : sections,
        snapshots,
      });
    }
  }
  return parseAudienceBook({ schema: 'studio.audience.v1', source: 'demo', channelId: 'harbour-demo', asOf, videos, decisions: [] });
}
