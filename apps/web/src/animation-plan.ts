import type {
  AnimationCheck,
  AnimationEstimateView,
  AnimationRenderReport,
  AnimationRenderSummaryView,
  AnimationRenderView,
  CastAssetStatus,
  CastBasis,
  CastReviewReport,
  GuideRuleArea,
  GuideRuleSource,
  ImportTrackInput,
  JobView,
  MusicSource,
  MusicTone,
  ProjectDetailView,
  RenderAgainRequest,
  StoryboardSummaryView,
} from '@docengine/core';
import { ANIMATION_RENDER_STATUSES, GUIDE_RULE_AREAS, INFORMATION_CHECKS, ImportTrackInput as ImportTrackSchema, MUSIC_TONES } from '@docengine/core';
import type { CastLibraryView, CastRedraw } from './api.ts';
import { formatLength, withLocal } from './format.ts';

/**
 * The Animation and Channel pages' arithmetic, kept out of the components:
 * which storyboard version a render is of (the newest approved by default),
 * how the estimate and the paid button read, the confirmation's key (tied to
 * exactly the request and the estimate shown), a render's report in plain
 * words, a guide's rules and tone profile, a track upload's licence fields,
 * and the Emporium import's progress. The server decides what is allowed
 * and why not; these only put its answers into words.
 */

/** "$0.39"; a fraction of a cent keeps its digit ("$0.002"), never "$0.00". With a display rate: "$0.39 (about A$0.57)". */
const usd = (n: number) => withLocal(`$${n > 0 && n < 0.01 ? String(Number(n.toFixed(3))) : n.toFixed(2)}`, n);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ── Where a render stands in the project ─────────────────────────────────────

/** The project's animated render jobs, newest first. */
export const renderJobs = (p: Pick<ProjectDetailView, 'jobs'>): JobView[] => p.jobs.filter((j) => j.type === 'ANIMATION_RENDER');

/** The approved storyboard version that stands (the newest version, or the approved one a newer edit leaves standing), or null. */
export function approvedVersion(p: Pick<ProjectDetailView, 'storyboard'>): number | null {
  const s = p.storyboard;
  if (!s) return null;
  if (s.status === 'APPROVED') return s.version;
  return s.approved && !s.approved.stale ? s.approved.version : null;
}

/** True when the project has an approved storyboard to render, or renders to show. */
export function hasAnimationPage(p: Pick<ProjectDetailView, 'storyboard' | 'jobs'>): boolean {
  return approvedVersion(p) !== null || renderJobs(p).length > 0;
}

/** Where the project's renders stand: one running, the newest failed, one finished, or none yet. */
export function renderState(p: Pick<ProjectDetailView, 'jobs'>): 'RUNNING' | 'FAILED' | 'DONE' | 'NONE' {
  const jobs = renderJobs(p);
  if (jobs.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING')) return 'RUNNING';
  if (jobs.some((j) => j.status === 'SUCCEEDED')) return 'DONE';
  return jobs.length ? 'FAILED' : 'NONE';
}

/**
 * Whether a failed render is offered a Retry (KI-984, PAGES-3), by the error it left: not one whose job could not read
 * what it was asked (modules/animation stage/job.ts), which would stop the same way every time.
 */
export const renderRetry = (error: string | null | undefined): boolean =>
  !/^(?:[A-Za-z]*Error: )?The render job's input cannot be read/.test(error ?? '');

/** The Animation pill's note: "rendering…", "render failed", "rendered" or "ready to render". */
export function animationNote(p: Pick<ProjectDetailView, 'jobs' | 'storyboard'>): string | null {
  switch (renderState(p)) {
    case 'RUNNING':
      return 'rendering…';
    case 'FAILED':
      return 'render failed';
    case 'DONE':
      return 'rendered';
    default:
      return approvedVersion(p) !== null ? 'ready to render' : null;
  }
}

// ── Choosing the version and confirming the render ───────────────────────────

export interface VersionChoice {
  id: string;
  version: number;
  label: string;
  /** Why it cannot be rendered (null: it can). */
  reason: string | null;
}

const STATUS_WORDS: Record<string, string> = { DRAFT: 'a draft', IN_REVIEW: 'in review', CHANGES_REQUESTED: 'waiting for changes', REJECTED: 'rejected', SUPERSEDED: 'replaced by a newer version', APPROVED: 'approved' };

/** Every version, newest first, each with why it cannot be rendered (only an approved version is). */
export function versionChoices(versions: readonly Pick<StoryboardSummaryView, 'id' | 'version' | 'status' | 'scope' | 'wholeStory'>[]): VersionChoice[] {
  return versions.map((v) => {
    const what = `Storyboard v${v.version}${v.scope === 'PARTIAL' && !v.wholeStory ? ' (preview)' : ''}`;
    const ok = v.status === 'APPROVED';
    return { id: v.id, version: v.version, label: ok ? `${what} — approved` : `${what} — ${STATUS_WORDS[v.status] ?? v.status.toLowerCase()}`, reason: ok ? null : `Only an approved version is rendered: v${v.version} is ${STATUS_WORDS[v.status] ?? v.status.toLowerCase()}` };
  });
}

/** The version the form starts on: the one asked for when it can be rendered, else the newest approved one. */
export function defaultVersion(choices: readonly VersionChoice[], asked: string | null = null): VersionChoice | null {
  return choices.find((c) => c.id === asked && !c.reason) ?? choices.find((c) => !c.reason) ?? null;
}

/**
 * A server reason in plain words: the setting names and job ids it names
 * for operators are left out ("(job 0190…)", ", ANIMATION_MAX_COST_USD").
 */
export function plainReason(text: string): string {
  return text
    .replace(/\s*\(job [0-9a-f-]{36}\)/gi, '')
    .replace(/,\s*[A-Z][A-Z0-9]*_[A-Z0-9_]+(=\S+)?/g, '')
    .replace(/\s*\((?:set )?[A-Z][A-Z0-9]*_[A-Z0-9_]+(=\S+)?\)/g, '')
    .replace(/\s*\[[A-Z_]+\]/g, '')
    .trim();
}

/** "about $0.42: 6 new character/set images and the choreography" (or why it cannot be priced). */
/** One drawing of the cast library as its "Draw it again" form offers it. */
export interface RedrawChoice {
  kind: 'character' | 'pose' | 'prop' | 'set';
  id: string;
  /** How the form names it: "The person, with every pose", "talk". */
  label: string;
  redraw?: CastRedraw;
}

/** The drawings of a person that can be asked for again (KI-966): the person, then each pose in use. */
export function personChoices(c: CastLibraryView['characters'][number]): RedrawChoice[] {
  if (c.status !== 'APPROVED') return [];
  const poses = c.poses.filter((p) => p.status === 'APPROVED').map((p): RedrawChoice => ({ kind: 'pose', id: p.id, label: p.poseKey, ...(p.redraw ? { redraw: p.redraw } : {}) }));
  return [{ kind: 'character', id: c.id, label: poses.length ? 'The person, with every pose' : 'The person', ...(c.redraw ? { redraw: c.redraw } : {}) }, ...poses];
}

/** What became of the last time a drawing was asked for again (null: it never was). */
export function triedWords(r: CastRedraw | undefined): string | null {
  if (!r?.tried) return null;
  if (r.tried.refused) return `Not drawn again: the drawing service would not take the note (“${r.tried.note}”), so the old one stayed. Ask again in milder words.`;
  return r.tried.drawn ? `Drawn again as you asked (“${r.tried.note}”).` : `Tried again (“${r.tried.note}”), but the new one failed its check, so the old one stayed. Ask again in other words if it still looks wrong.`;
}

export function estimateText(e: Pick<AnimationEstimateView, 'totalUsd' | 'newImages' | 'aiCalls'>): string {
  const parts = [e.newImages ? `${plural(e.newImages, 'new character/set image')}` : 'no new character/set images', e.aiCalls ? 'the model calls (art direction, choreography, picture checks, look review)' : null].filter(Boolean).join(' and ');
  return e.totalUsd === null ? `Cannot be priced: ${parts}` : `about ${usd(e.totalUsd)}: ${parts}`;
}

/** The most the render may spend: the server's ceiling per render. */
export const renderCeiling = (e: Pick<AnimationEstimateView, 'ceilingUsd'>) => e.ceilingUsd;

/** The paid button's words. */
export const renderLabel = (e: Pick<AnimationEstimateView, 'ceilingUsd'>) => `Render the animated video (paid, at most ${usd(renderCeiling(e))})`;

/**
 * What the render request sends beside the estimate (KI-984): the owner's words with the video they are about, where
 * they wrote any, and that the episode is to use the new video, where they ticked it.
 */
export function againRequest(a: { words: string; watchedRenderId: string | null; useInEpisode: boolean }): Pick<RenderAgainRequest, 'words' | 'watchedRenderId' | 'useInEpisode'> {
  const words = a.words.trim();
  return { ...(words && a.watchedRenderId ? { words, watchedRenderId: a.watchedRenderId } : {}), ...(a.useInEpisode ? { useInEpisode: true } : {}) };
}

/** What the render request sends for this estimate. */
export function renderRequest(e: Pick<AnimationEstimateView, 'storyboardId' | 'version' | 'ceilingUsd'>) {
  return { storyboardId: e.storyboardId, version: e.version, confirm: true as const, maxCostUsd: renderCeiling(e) };
}

/** The confirmation belongs to exactly this request and this estimate: another version, a new estimate or ceiling asks again. */
export function confirmKey(e: Pick<AnimationEstimateView, 'storyboardId' | 'version' | 'totalUsd' | 'newImages' | 'aiCalls' | 'ceilingUsd' | 'look'>): string {
  return JSON.stringify({ ...renderRequest(e), totalUsd: e.totalUsd, newImages: e.newImages, aiCalls: e.aiCalls, ...(e.look ? { modern: e.look.modern } : {}) });
}

/** NS-2: the look the render will draw the story in, and what the owner can do about it, in words (null: an older server). */
export function lookWords(e: Pick<AnimationEstimateView, 'look'>): { line: string; unsure: string | null; other: { look: 'MODERN' | 'PERIOD'; label: string } | null; undo: string | null } | null {
  const l = e.look;
  if (!l) return null;
  const when = l.modern ? 'a story of today' : 'a story of the past';
  const line = `Drawn as ${when} (${l.period})${l.chosen ? ', as you chose' : ''}.`;
  const other = !l.choosable ? null : l.modern ? { look: 'PERIOD' as const, label: 'Draw it as a story of the past' } : { look: 'MODERN' as const, label: 'Draw it as a story of today' };
  return { line, unsure: l.unsure, other, undo: l.choosable && l.chosen ? 'Let the story decide' : null };
}

/**
 * NS-4: what the channel's last render like this one really cost, beside the estimate (null: none yet). The estimate
 * counts each new picture once, and a first render draws many of them again.
 */
export function lastLikeText(e: Pick<AnimationEstimateView, 'lastLike' | 'ceilingUsd'>): string | null {
  const l = e.lastLike;
  if (!l) return null;
  const more = l.spentUsd > l.estimateUsd * 1.1;
  return `The last render like this one was estimated at ${usd(l.estimateUsd)} and cost ${usd(l.spentUsd)}${more ? `, as many pictures are drawn again until they pass their check${l.spentUsd <= e.ceilingUsd ? '. Plan for about that much' : ''}` : ''}. This one stops at ${usd(e.ceilingUsd)}.`;
}

/** The confirmation's words. */
export function confirmText(e: Pick<AnimationEstimateView, 'totalUsd' | 'newImages' | 'aiCalls' | 'ceilingUsd' | 'version'>): string {
  const est = e.totalUsd === null ? 'an estimate that could not be priced' : `an estimate of ${usd(e.totalUsd)}`;
  return `I confirm a paid render of storyboard v${e.version}: ${est} for ${plural(e.newImages, 'new image')} and ${plural(e.aiCalls, 'model call')}, never more than ${usd(e.ceilingUsd)}. The project's status does not change.`;
}

/**
 * Which parts of a render are stand-ins here, in words (null: none). KI-911: a "Practice run" to the owner, as the
 * label on what was made with stand-ins says (progress.tsx).
 */
export function mockText(m: AnimationEstimateView['mock']): string | null {
  const names = [m.ai ? 'the choreographer' : null, m.image ? 'the image generator' : null, m.storage ? 'storage' : null].filter((n): n is string => n !== null);
  if (!names.length) return null;
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `Practice run: ${list} ${names.length === 1 ? 'is a stand-in' : 'are stand-ins'} here. Its pictures are labelled placeholders${m.storage ? ', and its files are lost when the server restarts' : ''}.`;
}

/**
 * KI-911: the estimate a page asks for without naming a version is the whole film's. Where no whole-film storyboard is
 * approved (only a preview is), the server answers 409: nothing went wrong, there is no such price yet, and the page
 * says so in this sentence in place of the server's refusal.
 */
export const NO_FULL_PRICE = 'The full storyboard is not approved yet, so there is no price for the full video yet.';

const NO_FULL_STORYBOARD = /no approved storyboard version/i;

/**
 * The sentence for the whole film's estimate the server refused for that reason (409, in these words of its own), else
 * null: no refusal, another failure, or another refusal (a channel whose settings cannot be read answers 409 too).
 */
export function noFullPrice(error: unknown): string | null {
  const e = error as { status?: unknown; message?: unknown } | null | undefined;
  return e?.status === 409 && typeof e.message === 'string' && NO_FULL_STORYBOARD.test(e.message) ? NO_FULL_PRICE : null;
}

// ── A render in words ────────────────────────────────────────────────────────

export const RENDER_STATUS_WORDS: Record<(typeof ANIMATION_RENDER_STATUSES)[number], string> = { QUEUED: 'Waiting to start', RUNNING: 'Rendering', SUCCEEDED: 'Finished', FAILED: 'Failed' };

/** "Storyboard v1 · Finished · checks passed · $0.03" */
export function renderLine(r: Pick<AnimationRenderSummaryView, 'storyboardVersion' | 'status' | 'checksPassed' | 'costUsd' | 'durationMs'>): string {
  const checks = r.checksPassed === null ? null : r.checksPassed ? 'checks passed' : 'a check failed';
  const length = r.durationMs !== null ? formatLength(r.durationMs) : null;
  return [`Storyboard v${r.storyboardVersion}`, RENDER_STATUS_WORDS[r.status], length, checks, r.costUsd !== null ? `spent ${usd(r.costUsd)}` : null].filter(Boolean).join(' · ');
}

// ── The render the page opens ────────────────────────────────────────────────
// The list carries the newest renders only, each without its report: the report of the one that is open is read with
// that render, and so is a render the link names that is older than the list.

/** A render read by itself (with its report), as the list carries one: its video's length is its report's. */
export function renderSummary(r: AnimationRenderView): AnimationRenderSummaryView {
  const { report, ...fields } = r;
  return { ...fields, durationMs: report?.durationMs ?? null };
}

/** A render of the list with its report (read by itself; null: none), as the page shows the one that is open. */
export function renderWithReport(r: AnimationRenderSummaryView, report: AnimationRenderReport | null): AnimationRenderView {
  const { durationMs: _length, ...fields } = r;
  return { ...fields, report };
}

const RENDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The link names a render the list does not hold (a review note's link to an older one): it is read by itself. */
export const linkedOutside = (list: readonly Pick<AnimationRenderSummaryView, 'id'>[], wanted: string | null): wanted is string => !!wanted && RENDER_ID.test(wanted) && !list.some((r) => r.id === wanted);

/**
 * What the link's render, read by itself, gives the page. A render: it is this project's, and is opened. Null: there is
 * none to open (it was not found, or it is another project's), or the list is being read again and may yet hold it (a
 * render just started is opened by its link before the list has it): the page opens what it would without the link.
 * Undefined: it is being read, and the page waits rather than open another render and then jump.
 */
export function linkedRender(read: { data: AnimationRenderView | undefined; failed: boolean; listReading: boolean }, projectId: string | undefined): AnimationRenderSummaryView | null | undefined {
  if (read.data) return read.data.projectId === projectId ? renderSummary(read.data) : null;
  return read.failed || read.listReading ? null : undefined;
}

/** The list with the link's own render in its place (newest first, as the server orders them), where it lacks it. */
export function withLinked(list: readonly AnimationRenderSummaryView[], linked: AnimationRenderSummaryView | null): AnimationRenderSummaryView[] {
  if (!linked || list.some((r) => r.id === linked.id)) return [...list];
  const newer = (a: AnimationRenderSummaryView, b: AnimationRenderSummaryView) => (a.createdAt !== b.createdAt ? a.createdAt > b.createdAt : a.id > b.id);
  const at = list.findIndex((r) => newer(linked, r));
  return at < 0 ? [...list, linked] : [...list.slice(0, at), linked, ...list.slice(at)];
}

/**
 * The render the page opens: the one its link names; else the newest where it is still being made or has failed (what
 * the owner came for is how far it is, or why it failed: an older finished video hid both); else the newest finished
 * one, else the newest (null: none yet, or `waiting`: the link's render is still being read by itself).
 */
export function openRender<T extends Pick<AnimationRenderSummaryView, 'id' | 'status'>>(list: readonly T[], wanted: string | null, waiting = false): T | null {
  const named = wanted ? list.find((r) => r.id === wanted) : undefined;
  if (named) return named;
  if (waiting) return null;
  const newest = list[0] ?? null;
  if (newest && newest.status !== 'SUCCEEDED') return newest;
  return list.find((r) => r.status === 'SUCCEEDED') ?? newest;
}

/** How far the read of the open render's report is (it is read apart from the list the render comes from). */
export type ReportRead = { state: 'READ' } | { state: 'READING' } | { state: 'FAILED'; why: string };

const TEMPLATE_WORDS: Record<string, [string, string]> = {
  stage: ['cartoon scene', 'cartoon scenes'],
  map: ['map', 'maps'],
  chart: ['chart', 'charts'],
  timeline: ['timeline', 'timelines'],
  document: ['document', 'documents'],
  motion: ['title or motion card', 'title or motion cards'],
  painted: ['painted scene', 'painted scenes'],
};
const SOURCE_WORDS: Record<string, string> = { title: 'title card', choreography: 'choreographed by the model', fallback: 'simple staging (fallback)', mapped: 'drawn from the storyboard' };

/** "12 cartoon scenes, 2 maps, 1 chart" — largest first. */
export function scenesText(byTemplate: Record<string, number>): string {
  const parts = Object.entries(byTemplate)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t, n]) => `${n} ${(TEMPLATE_WORDS[t] ?? [t, t])[n === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(', ') : 'no scenes';
}

/** "9 choreographed by the model, 2 simple staging (fallback), 1 title card". */
export function sourcesText(bySource: Record<string, number>): string {
  const parts = Object.entries(bySource)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([s, n]) => `${n} ${SOURCE_WORDS[s] ?? s}`);
  return parts.length ? parts.join(', ') : 'none';
}

const CAST_KIND_WORDS: Record<string, string> = { character: 'Character', pose: 'Pose', prop: 'Prop', set: 'Set' };
/** "Character pieter ($0.002)", "Pose pieter/talk". */
export const castItemText = (c: { kind: string; key: string; costUsd?: number | null }) => `${CAST_KIND_WORDS[c.kind] ?? c.kind} ${c.key}${c.costUsd != null ? ` (${usd(c.costUsd)})` : ''}`;

/** Each check the render can write, by a plain name (KI-911: none by its id, none in the words of its own code). */
const CHECK_WORDS: Record<string, string> = {
  probe: 'Video file check',
  'music-levels': 'Music level check',
  'narration-level': 'How even the voice is',
  motion: 'Motion check',
  music: 'Music',
  sets: 'Every scene has a place',
  'style-anchors': 'Style anchors',
  'cast-qa': 'Cast picture check',
  look: 'Look review',
  presenter: 'Narrator on screen',
  continuity: 'Cuts within a place',
  shown: 'Said and shown',
  flight: 'Flying things',
  solids: 'People inside solid things',
  heads: 'Heads clear',
  groups: 'Groups shown by two people',
  kinds: 'Right drawing for each thing',
  state: 'Places shown as the story left them',
  'cast-keys': "This story's own drawings",
  danger: 'People kept back from danger',
  'sfx-levels': 'Sound effect loudness',
  sfx: 'Sound effects',
  people: 'People in every scene',
  // The rule is "no words floating on the picture" (staging.ts): its id says pops, its name says what it checks.
  'no-pops': 'No words floating on the picture',
  'props-grounded': 'Things rest on something',
  cast: "Only the story's people",
  captions: 'Nothing hidden by captions',
  apart: 'People not on top of each other',
  flash: 'Flash frames',
  blank: 'Blank frames',
  'file-picture': 'Finished file: picture',
  'file-sound': 'Finished file: sound',
  'file-scan': 'Finished file check',
};
export const checkName = (c: Pick<AnimationCheck, 'name'>) => CHECK_WORDS[c.name] ?? c.name.replace(/[-_]/g, ' ').replace(/^./, (s) => s.toUpperCase());

/**
 * KI-911: a check that only informs (INFORMATION_CHECKS: never counted in a render's pass or fail) is never shown as
 * failed. Not passed, it is a note to read: amber "note", where a counted check shows red "fail" or "flagged".
 */
export const informs = (c: Pick<AnimationCheck, 'name'>): boolean => INFORMATION_CHECKS.includes(c.name);

/** A report row's pill: "pass", "note" (an information row that did not pass), "fail", or none (nothing checked). */
export const pillWord = (ok: boolean | null | undefined, info: boolean): 'pass' | 'note' | 'fail' | null => (ok === true ? 'pass' : ok === false ? (info ? 'note' : 'fail') : null);

/** A check's word in the sample's list: "passed", "note" or "flagged". */
export const checkWord = (c: Pick<AnimationCheck, 'name' | 'ok'>): 'passed' | 'note' | 'flagged' => (c.ok ? 'passed' : informs(c) ? 'note' : 'flagged');

/**
 * The sample's "Checks" line: the counted checks only ("2 of 9 flagged: …", each by its plain name), the information
 * checks left out of both numbers (the music's own line says when there is none).
 */
export function checksLine(checks: readonly Pick<AnimationCheck, 'name' | 'ok' | 'detail'>[]): string {
  const counted = checks.filter((c) => !informs(c));
  const flagged = counted.filter((c) => !c.ok);
  return flagged.length === 0 ? `All ${counted.length} checks passed.` : `${flagged.length} of ${counted.length} flagged: ${flagged.map((c) => `${checkName(c)} (${c.detail})`).join('; ')}.`;
}

/** The parts of a render, by how its job's progress lines start: the first that fits says what the render is doing. */
const RENDER_PARTS: readonly (readonly [RegExp, string])[] = [
  [
    /^The .+ is not answering; waiting\b/,
    'Waiting: a service it needs is not answering. It asks again by itself, and nothing is lost',
  ],
  [/batch service.*waiting at most/, 'Waiting for the AI to answer: it can take up to an hour, and costs half as much this way'],
  [/^(?:Art direction|Modern anchors|A story of|Cast keys)\b/, 'Planning the people, places and things'],
  [/^(?:Choreographing|Director's review|Kept staging)\b/, 'Planning what happens in each scene'],
  [/^(?:Re-staging|Director's fixes|Staging rules|Said and shown|Never blank)\b/, 'Putting right the scenes its checks sent back'],
  [/^Look review\b/, 'Checking how the finished scenes look'],
  [/^(?:Mixing|Sound effects)\b/, 'Mixing the voice, the music and the sounds'],
];

/**
 * What a render is doing now, from its job's latest progress line (KI-911: the line itself names frames, parts and
 * scenes for an operator): the pictures being drawn and the video being put together, with how far each is when the
 * line says, and which part of the work it is otherwise (KI-964).
 */
export function progressWords(message: string): string {
  const drawing = /^Drawing the cast: picture (\d+) of (\d+)\b/.exec(message);
  if (drawing) return `Drawing the people, places and things: ${drawing[1]} of ${drawing[2]}`;
  if (/^Rendering\b/.test(message)) {
    const percent = /^Rendering:\s*(\d{1,3})\s*%/.exec(message);
    return percent ? `Putting the video together: ${percent[1]}%` : 'Putting the video together';
  }
  return RENDER_PARTS.find(([starts]) => starts.test(message))?.[1] ?? 'Working on the pictures and sound';
}

/**
 * The newest progress of the render that runs now: null until it has written one. The project's newest progress line can
 * be an earlier job's (the narration's, yesterday's render's), which says nothing of this one.
 */
export function renderProgressEvent(p: Pick<ProjectDetailView, 'events' | 'jobs'>): ProjectDetailView['events'][number] | null {
  const started = p.jobs.find((j) => j.type === 'ANIMATION_RENDER' && j.status === 'RUNNING')?.startedAt;
  const latest = p.events.find((e) => e.type === 'JOB_PROGRESS');
  return latest && started && Date.parse(latest.createdAt) >= Date.parse(started) ? latest : null;
}

/** A render whose last step is older than this is said to be slower than usual: its longest planned wait is an hour. */
export const QUIET_AFTER_MS = 90 * 60_000;

/**
 * How long ago a running render last did something, so that a first render of hours is seen to move (KI-964); once that
 * is longer than any step should take, what it may mean and what is safe. Null for a time that cannot be read.
 */
export function lastStepWords(at: string, now: number): { text: string; quiet: boolean } | null {
  const ms = now - Date.parse(at);
  if (!Number.isFinite(ms)) return null;
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  const ago = hours ? `${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`;
  if (ms < QUIET_AFTER_MS) return { text: minutes < 1 ? 'Last step: just now.' : `Last step: ${ago} ago.`, quiet: false };
  return { text: `No new step for ${ago}, which is longer than a step should take. Everything it finished is kept; if this does not change, the server may need a restart, and the render then goes on by itself.`, quiet: true };
}

/** The mixer's measured levels, read defensively (the report stores it as the mixer wrote it). */
interface Levels {
  ok?: boolean;
  rule?: { speechDb?: number; gapDb?: number };
  cues?: { speechRatioDb?: number | null; gapRatioDb?: number | null }[];
  bus?: { speechRatioDb?: number | null; gapRatioDb?: number | null; ok?: boolean };
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const smallest = (xs: unknown[]) => {
  const f = xs.filter(finite);
  return f.length ? Math.min(...f) : null;
};

/** The music level check in words: pass or fail, with the measured dB below the voice under speech and between narration. */
export function levelsText(report: Pick<AnimationRenderReport, 'levels' | 'music'>): { ok: boolean | null; text: string } {
  if (report.music.narrationOnly || !report.levels) return { ok: null, text: 'No music: the video is narration only, so there is nothing to measure.' };
  const l = report.levels as Levels;
  const all = [...(l.cues ?? []), ...(l.bus ? [l.bus] : [])];
  const speech = smallest(all.map((c) => c.speechRatioDb));
  const gaps = smallest(all.map((c) => c.gapRatioDb));
  const rule = l.rule ?? {};
  const parts = [
    speech !== null ? `under speech the music is at least ${speech.toFixed(1)} dB below the voice${finite(rule.speechDb) ? ` (the rule: ${rule.speechDb} dB)` : ''}` : null,
    gaps !== null ? `between narration at least ${gaps.toFixed(1)} dB below${finite(rule.gapDb) ? ` (the rule: ${rule.gapDb} dB)` : ''}` : null,
  ].filter(Boolean);
  const ok = l.ok === true;
  return { ok, text: `${ok ? 'Pass' : 'Fail'}: ${parts.length ? parts.join('; ') : 'no level was measured'}.` };
}

/** "Rendered 1 650 frames at 7.2 frames a second (3:49), 4:12 in all." */
export function speedText(report: Pick<AnimationRenderReport, 'render' | 'stepsMs'>): string {
  const r = report.render;
  const total = report.stepsMs.total;
  if (!r) return 'Render speed not recorded.';
  return `${r.frames.toLocaleString('en-US')} frames at ${r.framesPerSecond.toFixed(1)} frames a second (${formatLength(r.renderMs)} of rendering)${finite(total) ? `, ${formatLength(total)} in all` : ''}.`;
}

/** "Spent $0.03 of an estimate of $0.04 (at most $3.00): $0.02 choreography, $0.01 images." */
export function costText(c: AnimationRenderReport['costs']): string {
  return `Spent ${usd(c.spentUsd)}${c.estimateUsd !== null ? ` of an estimate of ${usd(c.estimateUsd)}` : ''} (at most ${usd(c.ceilingUsd)}): ${usd(c.aiUsd)} choreography, ${usd(c.imagesUsd)} images.`;
}

/** "0:04–0:12" for a music cue. */
export const cueRange = (c: { startMs: number; endMs: number }) => `${formatLength(c.startMs)}–${formatLength(c.endMs)}`;

// ── Channels ─────────────────────────────────────────────────────────────────

export const AREA_WORDS: Record<GuideRuleArea, string> = { visual: 'Visual', music: 'Music', pacing: 'Pacing', captions: 'Captions', writing: 'Writing', other: 'Other' };
export const RULE_AREAS = GUIDE_RULE_AREAS;
export const SOURCE_RULE_WORDS: Record<GuideRuleSource, string> = { 'review-note': 'from a review note', seed: 'set up with the channel', manual: 'written by hand' };
export const BASIS_WORDS: Record<CastBasis, string> = { FICTION: 'Fictional', RECONSTRUCTION: 'Reconstruction', GENERIC: 'Generic figure', REAL_LABELLED: 'Real person (generic figure, labelled)' };
export const CAST_STATUS_WORDS: Record<CastAssetStatus, string> = { DRAFT: 'Draft', APPROVED: 'Approved', RETIRED: 'Retired', REJECTED: 'Rejected (failed QA)' };

/** The area a note most likely belongs to, from its words (the person changes it). */
export function guessArea(text: string): GuideRuleArea {
  const t = text.toLowerCase();
  if (/music|loud|track|score|song|volume/.test(t)) return 'music';
  if (/caption|subtitle/.test(t)) return 'captions';
  if (/slow|fast|pace|pacing|long|hold|cut/.test(t)) return 'pacing';
  if (/script|word|line|narrat|wording/.test(t)) return 'writing';
  if (/look|style|colou?r|character|picture|image|draw|face|set|background/.test(t)) return 'visual';
  return 'other';
}

/** "3 s" / "0.5 s". */
const secs = (ms: number) => `${Number((ms / 1000).toFixed(1))} s`;

/** The pacing rules in plain words. */
export function pacingText(p: { maxStaticHoldMs: number; maxShotMs: number; cutsPerSentence: number; jokesPerMinute: number | null }): string[] {
  return [
    `Something moves at least every ${secs(p.maxStaticHoldMs)} (no still holds).`,
    `No shot longer than ${secs(p.maxShotMs)}.`,
    `About ${p.cutsPerSentence} cut${p.cutsPerSentence === 1 ? '' : 's'} per narrated sentence.`,
    p.jokesPerMinute === null ? 'No target for comic beats.' : `About ${p.jokesPerMinute} comic beat${p.jokesPerMinute === 1 ? '' : 's'} a minute.`,
  ];
}

/** The music level rules in plain words. */
export function musicRuleText(m: { underSpeechDbBelowVoice: number; betweenSpeechDbBelowVoice: number; wallToWall: boolean }): string[] {
  return [
    `Under speech, music sits at least ${m.underSpeechDbBelowVoice} dB below the voice.`,
    `Between narration it may rise to ${m.betweenSpeechDbBelowVoice} dB below the voice.`,
    m.wallToWall ? 'Music may run under everything.' : 'A score, not wall-to-wall: music only where it earns its place.',
  ];
}

/** "2:48" for a track, "1 of 5" for energy. */
export const trackLength = (ms: number) => formatLength(ms);
export const energyText = (e: number) => `energy ${e} of 5`;

export const TONES = MUSIC_TONES;

export interface UploadForm {
  /** Where the track is from: the Emporium (picked from its list), the YouTube Audio Library, or elsewhere. */
  source: MusicSource;
  /** The Emporium track's key in the library (`emporium:<key>`): an upload of a track already imported is not stored twice. */
  sourceKey: string | null;
  title: string;
  artist: string;
  licence: string;
  attribution: string;
  originUrl: string;
  tones: MusicTone[];
  energy: number;
  instrumentation: string;
}

export const EMPTY_UPLOAD: UploadForm = { source: 'OTHER', sourceKey: null, title: '', artist: '', licence: '', attribution: '', originUrl: '', tones: [], energy: 2, instrumentation: '' };

/** Where a track is from, in words. */
export const MUSIC_SOURCE_WORDS: Record<MusicSource, string> = { EMPORIUM: "Lud and Schlatt's Musical Emporium", YOUTUBE_AUDIO_LIBRARY: 'YouTube Audio Library', ELEVENLABS: 'Generated music', OTHER: 'Somewhere else' };

/** The sources a person picks for music not from the Emporium's list. */
export const OTHER_SOURCES = ['OTHER', 'YOUTUBE_AUDIO_LIBRARY'] as const satisfies readonly MusicSource[];

/** What to write in the licence fields, by source. */
export const OTHER_SOURCE_HINTS: Record<(typeof OTHER_SOURCES)[number], string> = {
  OTHER: 'Write the licence as the source states it, and the credit line it asks for (empty when it asks for none).',
  YOUTUBE_AUDIO_LIBRARY:
    'Copy the licence the Audio Library shows for the track. A track that asks for attribution (a Creative Commons one) gives the credit text to copy into the credit line; one that does not leaves the credit line empty.',
};

/** The upload's licence fields and tags (?meta=), or what is missing, in words. */
export function uploadMeta(f: UploadForm): { meta: ImportTrackInput; problem: null } | { meta: null; problem: string } {
  const opt = (s: string) => (s.trim() ? s.trim() : null);
  if (!f.title.trim()) return { meta: null, problem: 'Give the track a title.' };
  if (!f.licence.trim()) return { meta: null, problem: 'Say under which licence the track may be used.' };
  if (!f.tones.length) return { meta: null, problem: 'Choose at least one tone.' };
  const raw = {
    source: f.source,
    ...(f.sourceKey ? { sourceKey: f.sourceKey } : {}),
    title: f.title.trim(),
    artist: opt(f.artist),
    licence: f.licence.trim(),
    attribution: opt(f.attribution),
    originUrl: opt(f.originUrl),
    tags: { tones: f.tones, energy: f.energy, instrumentation: f.instrumentation.split(',').map((s) => s.trim()).filter(Boolean) },
  };
  const parsed = ImportTrackSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const field = String(issue.path.at(-1) ?? '');
    return { meta: null, problem: field === 'originUrl' ? 'The source link must be a full web address (https://…).' : `Check the ${field || 'form'}: ${issue.message}.` };
  }
  return { meta: raw, problem: null };
}

const AUDIO_TYPES: Record<string, string> = { wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg' };

/** The content type an audio file is sent with (from the browser, else its extension), or null when it is not audio. */
export function audioType(file: { name: string; type: string }): string | null {
  if (/^audio\//i.test(file.type)) return file.type;
  return AUDIO_TYPES[file.name.split('.').at(-1)?.toLowerCase() ?? ''] ?? null;
}

export interface EmporiumProgress {
  running: boolean;
  total: number;
  done: number;
  imported: number;
  skipped: number;
  /** Downloads the site refused (absent from a server older than SOUND-2). */
  refused?: number;
  failed: { key: string; error: string; refused?: boolean }[];
  current: string | null;
  /** Why the import stopped before the end. */
  stopped?: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/** The Emporium import's progress in words (null: never run since the server started). */
export function emporiumText(e: EmporiumProgress): string | null {
  if (e.running) return `Importing ${e.done} of ${e.total}${e.current ? ` (now: ${e.current.replace(/-/g, ' ')})` : ''}: ${e.imported} new, ${e.skipped} already in the library${e.failed.length ? `, ${e.failed.length} failed` : ''}.`;
  if (!e.startedAt) return null;
  if (e.stopped) return `Stopped after ${e.done} of ${e.total}: ${e.imported} new, ${e.skipped} already in the library, ${e.failed.length} failed.`;
  return `Finished: ${e.imported} new, ${e.skipped} already in the library${e.failed.length ? `, ${e.failed.length} failed` : ''} (of ${e.total}).`;
}

/**
 * When the Emporium's site refused the server's downloads: what happened and the way that works, in plain words
 * (null: nothing was refused). A bot check lets a person's browser have the files but not a server.
 */
export function emporiumRefusal(e: EmporiumProgress): string | null {
  const refused = e.refused ?? e.failed.filter((f) => f.refused).length;
  if (!refused) return null;
  const which = refused === 1 ? 'one track' : `${refused} tracks`;
  return `The Emporium's website refused the server's download (${which}${e.stopped ? ', so the import stopped asking' : ''}). It lets a person's browser download its files, but not a server. The way that works: download the tracks in your own browser, then upload them here under “Upload a track”, picking each one from the Emporium's list so its title, licence and credit line are filled in.`;
}

/** One Emporium track for the upload's pick list (GET /api/music/emporium/tracks). */
export interface EmporiumEntry {
  key: string;
  /** The library title ("The Swan (Saint-Saëns)"). */
  title: string;
  album: string;
  /** The length the page lists (m:ss). */
  listed: string;
  /** The WAV on the Emporium's site, for a download in the browser. */
  url: string;
  /** The file's name as a browser saves it. */
  fileName: string;
  estimatedBytes: number;
  inLibrary: boolean;
  /** Whether the channel's tone profile allows it (null: no channel asked). */
  eligible: boolean | null;
  /** The import's fields: title, artist, licence, credit line, link and tags. */
  fields: ImportTrackInput;
}

export interface EmporiumList {
  page: string;
  maxTrackBytes: number;
  tracks: EmporiumEntry[];
}

/** The upload form, filled in from an Emporium track: the owner only picks the file. */
export function emporiumForm(e: Pick<EmporiumEntry, 'fields'>): UploadForm {
  const f = e.fields;
  return {
    source: 'EMPORIUM',
    sourceKey: f.sourceKey ?? null,
    title: f.title,
    artist: f.artist ?? '',
    licence: f.licence,
    attribution: f.attribution ?? '',
    originUrl: f.originUrl ?? '',
    tones: [...f.tags.tones],
    energy: f.tags.energy,
    instrumentation: f.tags.instrumentation.join(', '),
  };
}

/** "about 61 MB" (a small file keeps one decimal: "about 2.4 MB"). */
export const megabytes = (bytes: number): string => `about ${bytes < 10e6 ? Number((bytes / 1e6).toFixed(1)) : Math.round(bytes / 1e6)} MB`;

/** A pick-list line: "The Swan (Saint-Saëns) · 3:31 · about 61 MB", and whether it is already in or not for the channel. */
export function emporiumOption(e: Pick<EmporiumEntry, 'title' | 'listed' | 'estimatedBytes' | 'inLibrary' | 'eligible'>): string {
  const note = e.inLibrary ? ' · already in the library' : e.eligible === false ? ' · not for this channel' : '';
  return `${e.title} · ${e.listed} · ${megabytes(e.estimatedBytes)}${note}`;
}

const fileStem = (name: string) =>
  name
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/\s*\(\d+\)$/, '')
    .replace(/[^a-z0-9]+/g, '');

/** The Emporium track a chosen file is, by the name the browser saved it under ("Blue-Danube-PM-Music (1).wav"), or null. */
export function emporiumForFile(tracks: readonly Pick<EmporiumEntry, 'key' | 'fileName'>[], fileName: string): string | null {
  const stem = fileStem(fileName);
  return stem ? (tracks.find((t) => fileStem(t.fileName) === stem)?.key ?? null) : null;
}

/** Past this size a phone upload is slow: the page says so. */
export const LARGE_UPLOAD_BYTES = 50e6;

/** What the page says about a chosen file's size: a problem when the server cannot take it, a note when a phone will be slow. */
export function uploadSize(bytes: number, maxBytes: number): { problem: string | null; note: string | null } {
  if (bytes > maxBytes) return { problem: `The file is ${megabytes(bytes)}: the server takes up to ${Math.round(maxBytes / 1048576)} MB. Upload an MP3 of it instead (about a tenth of the size).`, note: null };
  if (bytes > LARGE_UPLOAD_BYTES) return { problem: null, note: `The file is ${megabytes(bytes)}: from a phone, send it over Wi-Fi and keep this page open until it says it is in the library. An MP3 of the same track works too and is about a tenth of the size.` };
  return { problem: null, note: null };
}

/** The licence caution shown before the Emporium import. */
export const EMPORIUM_CAUTION =
  "Free WAV downloads from Lud and Schlatt's Musical Emporium by Philip Milman (PM Music). Every use must credit it as each track's credit line says. The page states no further terms (its footer says \"All Rights Reserved\"): confirm monetised use with PM Music before publishing, and record any Content ID claim on the track. Its cosy game-style tracks are tagged playful/novelty, so a history channel never uses them.";

/** What a render made of the drawings its owner had asked for again (KI-966). */
export function askedSaid(asked: NonNullable<CastReviewReport['asked']>): string {
  const names = (of: (x: (typeof asked)[number]) => boolean) => asked.filter(of).map((x) => `${x.key} (“${x.note}”)`).join(', ');
  const [drawn, kept, refused] = [names((x) => x.drawn), names((x) => !x.drawn && !x.refused), names((x) => !!x.refused)];
  return [drawn && `Drawn again: ${drawn}.`, kept && `Kept, because the new drawing failed its check: ${kept}.`, refused && `Kept, because the drawing service would not take the note: ${refused}.`].filter(Boolean).join(' ');
}

/**
 * What the page says of the review of a render's cast: what it flagged, else what it saw. A cast larger than the
 * review's sheets is not called whole (KI-963): the page says how many drawings had their own check only.
 */
export function castReviewSaid(r: Pick<CastReviewReport, 'consistent' | 'distinguishable' | 'periodAppropriate' | 'flagged' | 'leftOut'>): string {
  const rest = r.leftOut ? ` ${r.leftOut} more ${r.leftOut === 1 ? 'drawing was' : 'drawings were'} looked at by ${r.leftOut === 1 ? 'its' : 'their'} own check only.` : '';
  if (r.flagged.length) return `${r.flagged.length} ${r.flagged.length === 1 ? 'drawing' : 'drawings'} flagged on the contact sheet: ${r.flagged.map((f) => `${f.kind} ${f.key} — ${f.issue}${f.fixed ? ' (redrawn)' : f.kept ? ' (left as it is: an earlier video of this story shows it)' : ' (kept)'}`).join('; ')}.${rest}`;
  const doubts = [...(r.consistent === false ? ['the drawings are not all in one style'] : []), ...(r.distinguishable === false ? ['some people are hard to tell apart'] : []), ...(r.periodAppropriate === false ? ['something is of another time'] : [])];
  const who = r.leftOut ? 'The drawings on the sheet look' : 'The whole cast looks';
  return doubts.length ? `The review had a doubt but named no drawing, so none was redrawn: ${doubts.join(', ')}.${rest}` : `${who} consistent, distinguishable and period-appropriate.${rest}`;
}
