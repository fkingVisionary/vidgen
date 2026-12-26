import { EPISODE_LOOPS, statusIndex, type EpisodeSegmentRole, type JobStatus, type JudgeFix } from '@docengine/core';
import { APPROVED_WHOLE_BOARD, type Database, type Prisma, type Tx } from '@docengine/database';
import { ConflictError, EVENT } from '@docengine/pipeline';
import { z } from 'zod';
import { projectCaps, renderMaxCostUsd, spentUsd } from '../budget.ts';
import { EPISODE_BUDGET_GRANTED, EpisodeBudgetGrantData, commitmentUsd, episodeBudget, grantCommitment, reopenStory } from './budget.ts';
import type { Applied, DirectorCtx, EpisodeSnapshot, HoldSpec } from './director-ctx.ts';
import { ownerAnswer } from './steps/common.ts';

/**
 * The fix routes of a cut sent back (docs/design/ANTHOLOGY_EPISODES.md §9.5): by QA (a blocking finding: the FINAL
 * pre-check, rejected_by 'qa'), by the Judge at FINAL (rejected_by 'judge'), or by the owner at Gate 2 (rejected_by
 * the owner). Each fix names what it targets: a segment key (a story, or a connective part of the frame), ASSEMBLY or
 * PACKAGE. The targets are routed by kind:
 *
 *   | Route        | What the Director does                                                              | Estimate (tail incl.) |
 *   |--------------|--------------------------------------------------------------------------------------|-----------------------|
 *   | ASSEMBLY     | the next cut's manifest re-encodes the named segments (a new hash)                    | $0.55                 |
 *   | PACKAGE      | a new cut on the same manifest (master and QA reused), packaged anew with the fixes   | $0.60                 |
 *   | FRAME_VISUAL | EPISODE_FRAME_RENDER with the fixes by segment: only the named parts change           | $0.65                 |
 *   | FRAME_WORDS  | the frame's reviseScript of the named parts; every connective segment is made again   | $1.75                 |
 *   | STORY_VISUAL | the story's render again, with the fixes (its story reopened)                         | $2.75                 |
 *   | STORY_WORDS  | the story rewound to SCRIPT_APPROVED and its script revised (its story reopened)      | $7.25                 |
 *
 * The tail (QA $0.25 and FINAL $0.30, FIX_TAIL_USD) is the frame's: a story route grants the story its estimate less
 * the tail, the frame the tail (once, whatever the routes); a frame-side route grants the frame its estimate less the
 * tail. The Director commits the whole (a REOPEN for a finished story, a GRANT otherwise) against the episode cap
 * before it starts anything (canCommit, under the episode's lock), and starts nothing it cannot afford (a budget
 * hold with the numbers). The cut's rejection, the grants, the stories reopened (their STORY segment out of RENDERED)
 * and the EPISODE_FIX_ROUTED event are one transaction. The requests then go out one look at a time (each is done
 * once something it asked for exists after the route started: a revision request, a render, a frame render job), and
 * the episode goes back to PRODUCING (a segment route) or ASSEMBLING (ASSEMBLY or PACKAGE only).
 */

type Db = Database | Tx;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const usd = (n: number) => `$${n.toFixed(2)}`;
/** A shortfall in whole cents rounded up, from micro-dollars (0.7999999 is 0.80, never 0.81). */
export const centsUp = (x: number) => Math.max(0, Math.ceil(Math.round(x * 1e6) / 1e4) / 100);

// ── A note as a render's fix lines ───────────────────────────────────────────

/** What the render job reads of its fixes (core AnimationRenderJobInput): lines this long, and this many for a scene. */
export const FIX_LINE_CHARS = 500;
export const FIX_LINES = 8;

const shotsIn = (text: string) => [...new Set([...text.matchAll(/\bSH\d+\b/gi)].map((m) => m[0].toUpperCase()))];

/** Where a text longer than `room` is cut: after its last sentence, else at its last space, else at `room` itself. */
function cutAt(text: string, room: number): number {
  const head = text.slice(0, room);
  const sentence = [...head.matchAll(/[.!?…]["'”’)]*(?=\s)/g)].at(-1);
  // A first short sentence is not a line by itself: the words after it still fit.
  if (sentence && sentence.index + sentence[0].length >= room / 2) return sentence.index + sentence[0].length;
  const space = head.search(/\s\S*$/);
  if (space > 0) return space;
  // One long word: never cut through a character written as a surrogate pair (an emoji).
  return /[\uD800-\uDBFF]$/.test(head) ? room - 1 : room;
}

/** One note as its fix lines (fixLines). */
function noteLines(note: string, prefix: string): string[] {
  let rest = note.trim();
  if (!rest) return [];
  if (prefix.length + rest.length <= FIX_LINE_CHARS) return [`${prefix}${rest}`];
  // A note that names shots is read as being for those shots only (modules/animation keep-staging.ts sentBack), and one
  // that names none as being for every scene: a line cut from such a note says which shots it is about, or it would
  // have the whole story staged again.
  const about = shotsIn(rest).slice(0, 20);
  const lead = about.length ? `(about ${about.join(', ')}) ` : '';
  const room = FIX_LINE_CHARS - prefix.length - lead.length;
  const lines: string[] = [];
  while (rest) {
    const line = rest.length <= room ? rest : rest.slice(0, cutAt(rest, room)).trimEnd();
    lines.push(`${prefix}${shotsIn(line).length ? '' : lead}${line}`);
    rest = rest.slice(line.length).trimStart();
  }
  return lines;
}

/**
 * Notes as the fixes a render reads (KI-968): each line is at most FIX_LINE_CHARS with its prefix, cut at the end of a
 * sentence or between two words, and FIX_LINES at most in all. A longer line made the whole render job unreadable: it
 * failed as it started, and the owner's words were lost with it. Every note keeps its first line before any gets more;
 * what does not fit in FIX_LINES is left out (about 3,500 characters fit).
 */
export function fixLines(notes: readonly string[], prefix = ''): string[] {
  const cut = notes.map((n) => noteLines(n, prefix)).filter((lines) => lines.length).slice(0, FIX_LINES);
  let left = FIX_LINES - cut.length;
  return cut.flatMap((lines) => {
    const more = Math.min(left, lines.length - 1);
    left -= more;
    return lines.slice(0, 1 + more);
  });
}

// ── The routes ───────────────────────────────────────────────────────────────

export const FIX_ROUTE_KINDS = ['ASSEMBLY', 'PACKAGE', 'FRAME_VISUAL', 'FRAME_WORDS', 'STORY_VISUAL', 'STORY_WORDS'] as const;
export type FixRouteKind = (typeof FIX_ROUTE_KINDS)[number];

/** Each route's estimate, the tail (QA and FINAL again) included (§9.5). */
export const FIX_ROUTE_ESTIMATES_USD: Readonly<Record<FixRouteKind, number>> = { ASSEMBLY: 0.55, PACKAGE: 0.6, FRAME_VISUAL: 0.65, FRAME_WORDS: 1.75, STORY_VISUAL: 2.75, STORY_WORDS: 7.25 };
/** QA ($0.25) and FINAL ($0.30) again: every route ends in a new cut that is judged again. */
export const FIX_TAIL_USD = 0.55;
/** Packaging an episode: the package call, the pays-off check and its one repair call (USD). */
export const EPISODE_PACKAGING_ESTIMATE_USD = 0.75;
/** What a new cut needs of the frame: QA, its packaging and the FINAL verdict (a REOPEN grants it). */
export const NEW_CUT_FRAME_USD = FIX_TAIL_USD + EPISODE_PACKAGING_ESTIMATE_USD;

/** The ProjectEvent (on the frame project) of the routes started for a cut sent back. */
export const EPISODE_FIX_ROUTED = 'EPISODE_FIX_ROUTED';
/** The ProjectEvent (on the frame project) of the owner's rejection at Gate 2. */
export const GATE2_REJECTED = 'GATE2_REJECTED';

/** Who sent a cut back: QA (its blocking findings, the FINAL pre-check), the Judge at FINAL, or the owner at Gate 2. */
export type FixSource = 'qa' | 'judge' | 'owner';

/** One fix as it is routed: what it targets (a segment key, ASSEMBLY or PACKAGE), its kind for a segment, and what to do. */
export interface FixItem {
  target: string;
  /** A segment's route: visual (rendered again) or words (written again); null: the default for the segment's role. */
  kind: 'visual' | 'words' | null;
  instruction: string;
  /** ASSEMBLY: the segment a re-encode touches (null: the whole master). */
  segmentKey?: string | null;
}

/** One route of a plan. */
export interface FixRoute {
  kind: FixRouteKind;
  /** The segments it fixes (a story route: its one segment; ASSEMBLY: the segments to re-encode; PACKAGE: none). */
  segments: string[];
  /** A story route: the story project. */
  projectId: string | null;
  instructions: string[];
}

/** What a cut's fixes come to: the routes, the cut's rejection target and reason, and what could not be routed. */
export interface FixPlan {
  routes: FixRoute[];
  /** The cut's rejection_target: segment keys, ASSEMBLY, PACKAGE. */
  rejectionTarget: string[];
  /** The cut's rejection_reason (the packager reads it as the package's fixes when PACKAGE is targeted). */
  reason: string;
  /** Fixes that name nothing in the cut's running order. */
  unroutable: string[];
}

/** A segment of the running order as routing reads it. */
export interface RoutableSegment {
  key: string;
  role: EpisodeSegmentRole;
  storyProjectId: string | null;
}

const ROUTABLE = /\b(COLD_OPEN|INTRO|CONCLUSION|ASSEMBLY|PACKAGE|[ST][1-9]\d?)\b/g;
const PACKAGE_WORDS = /\b(titles?|thumbnails?|package)\b/i;
/**
 * KI-910 (J7): a "title" that is a thing on the screen of a part of the video (its title card, the title flash, a
 * lower third's title), not the video's title. A fix about one is a fix to the part it names: it was read as one to
 * the package for the word alone, and the part was never made again.
 */
const ON_SCREEN_TITLE = /\b(?:titles?[- ](?:cards?|flash(?:es)?|screens?|sequences?)|(?:on[- ]screen|lower[- ]thirds?)(?:['’]s)? titles?)\b/gi;
const namesPackage = (s: string) => PACKAGE_WORDS.test(s.replace(ON_SCREEN_TITLE, ' '));
const VISUAL_WORDS = /\b(visual|picture|image|backdrop|pose|lower[- ]third|on[- ]model|shot|render(?:ed|ing)?|colou?r|look|frame rate|black|freeze)\b/i;
const WORDS_WORDS = /\b(words?|lines?|script|narration|says?|said|text|claims?|facts?|tease[sd]?|spoil(?:s|er|ed)?|wording|sentence)\b/i;

/** The targets a fix names: its target field first, else its instruction (a title or a thumbnail: PACKAGE). Empty: none. */
export function targetsOf(fix: Pick<JudgeFix, 'target' | 'instruction'>): string[] {
  const from = (s: string) => [...new Set([...s.matchAll(ROUTABLE)].map((m) => m[1]!))];
  const named = fix.target ? from(fix.target) : [];
  if (named.length) return named;
  if (namesPackage(fix.target ?? '') || namesPackage(fix.instruction)) return ['PACKAGE'];
  return from(fix.instruction).filter((k) => k !== 'ASSEMBLY' && k !== 'PACKAGE');
}

/** A Judge's fix as a segment fix's kind: words or visual by what it asks for (null: neither is clear, the role's default). */
export function kindOfInstruction(instruction: string): 'visual' | 'words' | null {
  const visual = VISUAL_WORDS.test(instruction);
  const words = WORDS_WORDS.test(instruction);
  return visual === words ? null : visual ? 'visual' : 'words';
}

/** One blocking QA finding as the episode's report stores it (findings.blockingErrors[]). */
export interface QaBlocking {
  check: string;
  target: string;
  segmentKey?: string | null;
  detail: string;
}

/** QA checks whose fault is a segment's length: words (written to length again); any other on a segment is its picture or sound. */
const LENGTH_CHECKS = new Set(['story-length', 'part-length']);

/**
 * QA checks on the cut as a whole (target ASSEMBLY) that a re-encode mends: the master's streams, its sound against
 * its picture, a segment's sound against its picture. The others (the runtime, the coverage of the running order, the
 * captions, the master's duration against its segments, the master's loudness, true peak and total black) come out
 * the same from a new cut of the same segments: no route the Director can ask for mends them (unmendable).
 */
export const REENCODE_CHECKS: ReadonlySet<string> = new Set(['stream', 'av', 'segment-av']);

/** The blocking findings on the cut as a whole that no route mends: they go to Gate 2 named, and spend no send-back. */
export function unmendableQa(blocking: readonly QaBlocking[]): QaBlocking[] {
  return blocking.filter((b) => b.target === 'ASSEMBLY' && !REENCODE_CHECKS.has(b.check));
}

/**
 * The fixes of a cut's blocking QA findings (the FINAL pre-check, §9.4): QA and EPISODE targets are not fixes (rerun,
 * owner), nor an ASSEMBLY finding a re-encode does not mend (unmendableQa).
 */
export function fixesFromQa(blocking: readonly QaBlocking[]): FixItem[] {
  return blocking
    .filter((b) => b.target !== 'QA' && b.target !== 'EPISODE' && !(b.target === 'ASSEMBLY' && !REENCODE_CHECKS.has(b.check)))
    .map((b) => (b.target === 'ASSEMBLY' ? { target: 'ASSEMBLY', kind: null, instruction: `${b.check}: ${b.detail}`, segmentKey: b.segmentKey ?? null } : { target: b.target, kind: LENGTH_CHECKS.has(b.check) ? 'words' : 'visual', instruction: `${b.check}: ${b.detail}` }));
}

/** The fixes of a FINAL send-back, each by the targets it names (a fix that names none is in `unroutable`). */
export function fixesFromJudge(fixes: readonly Pick<JudgeFix, 'target' | 'instruction'>[]): { items: FixItem[]; unroutable: string[] } {
  const items: FixItem[] = [];
  const unroutable: string[] = [];
  for (const f of fixes) {
    const targets = targetsOf(f);
    if (!targets.length) unroutable.push(f.instruction);
    for (const target of targets) items.push({ target, kind: target === 'PACKAGE' || target === 'ASSEMBLY' ? null : kindOfInstruction(f.instruction), instruction: f.instruction });
  }
  return { items, unroutable };
}

/** The owner's rejection at Gate 2 as fixes: the reason, at each target, of the kind they chose (EPISODE is no fix). */
export function fixesFromOwner(r: { target: readonly string[]; kind?: 'visual' | 'words' | null; reason: string }): FixItem[] {
  return r.target.filter((t) => t !== 'EPISODE').map((target) => ({ target, kind: target === 'PACKAGE' ? null : (r.kind ?? null), instruction: r.reason }));
}

/**
 * The routes of a cut's fixes over its running order. A story's fixes are one route (words when any asks for words,
 * else visual; no kind: visual, the re-render with the fixes by shot). The frame's are one route (words when any part's
 * fix asks for words, the default for a connective part: every connective segment is made again then, so its visual
 * fixes are not routed apart). ASSEMBLY is routed only when no segment is (a segment made again makes a new master
 * anyway). PACKAGE is routed whenever it is targeted.
 */
export function planRoutes(items: readonly FixItem[], order: readonly RoutableSegment[], o: { unroutable?: readonly string[] } = {}): FixPlan {
  const byKey = new Map(order.map((s) => [s.key, s]));
  const unroutable = [...(o.unroutable ?? [])];
  const stories = new Map<string, { segment: RoutableSegment; words: boolean; instructions: string[] }>();
  const frame = { words: new Set<string>(), visual: new Set<string>(), instructions: [] as string[] };
  const assembly = { segments: new Set<string>(), instructions: [] as string[] };
  const pkg: string[] = [];
  for (const item of items) {
    if (item.target === 'PACKAGE') pkg.push(item.instruction);
    else if (item.target === 'ASSEMBLY') {
      if (item.segmentKey && byKey.has(item.segmentKey)) assembly.segments.add(item.segmentKey);
      assembly.instructions.push(item.instruction);
    } else {
      const segment = byKey.get(item.target);
      if (!segment) {
        unroutable.push(`${item.target}: ${item.instruction}`);
        continue;
      }
      if (segment.role === 'STORY') {
        const s = stories.get(segment.key) ?? { segment, words: false, instructions: [] };
        s.words ||= item.kind === 'words';
        s.instructions.push(item.instruction);
        stories.set(segment.key, s);
      } else {
        (item.kind === 'visual' ? frame.visual : frame.words).add(segment.key);
        frame.instructions.push(`${segment.key}: ${item.instruction}`);
      }
    }
  }
  const uniq = (xs: string[]) => [...new Set(xs)];
  const routes: FixRoute[] = [];
  for (const [key, s] of [...stories].sort(([a], [b]) => byOrder(order, a) - byOrder(order, b))) {
    routes.push({ kind: s.words ? 'STORY_WORDS' : 'STORY_VISUAL', segments: [key], projectId: s.segment.storyProjectId, instructions: uniq(s.instructions) });
  }
  if (frame.words.size || frame.visual.size) {
    const segments = [...new Set([...frame.words, ...frame.visual])].sort((a, b) => byOrder(order, a) - byOrder(order, b));
    routes.push({ kind: frame.words.size ? 'FRAME_WORDS' : 'FRAME_VISUAL', segments, projectId: null, instructions: uniq(frame.instructions) });
  }
  const segmentRouted = routes.length > 0;
  if (!segmentRouted && assembly.instructions.length) routes.push({ kind: 'ASSEMBLY', segments: [...assembly.segments].sort((a, b) => byOrder(order, a) - byOrder(order, b)), projectId: null, instructions: uniq(assembly.instructions) });
  if (pkg.length) routes.push({ kind: 'PACKAGE', segments: [], projectId: null, instructions: uniq(pkg) });
  const rejectionTarget = [...routes.flatMap((r) => (r.kind === 'ASSEMBLY' ? ['ASSEMBLY'] : r.kind === 'PACKAGE' ? ['PACKAGE'] : r.segments))];
  const reason = routes.map((r) => `${r.kind === 'PACKAGE' ? 'PACKAGE' : r.kind === 'ASSEMBLY' ? 'ASSEMBLY' : r.segments.join(', ')} (${ROUTE_WORDS[r.kind]}): ${r.instructions.join(' · ')}`).join('\n');
  return { routes, rejectionTarget: [...new Set(rejectionTarget)], reason: reason.slice(0, 4000), unroutable };
}

const byOrder = (order: readonly RoutableSegment[], key: string) => {
  const i = order.findIndex((s) => s.key === key);
  return i < 0 ? 99 : i;
};

/** Each route in words (the dashboard's line and the event's message). */
export const ROUTE_WORDS: Readonly<Record<FixRouteKind, string>> = {
  ASSEMBLY: 'assembled again, re-encoding what QA named',
  PACKAGE: 'packaged again with the fixes',
  FRAME_VISUAL: "the presenter's parts rendered again with the fixes",
  FRAME_WORDS: "the presenter's words rewritten, voiced and rendered again",
  STORY_VISUAL: 'the story rendered again with the fixes',
  STORY_WORDS: "the story's script revised, then voiced, planned and rendered again",
};

/** A route's grants: a story route grants its story the estimate less the tail; the frame gets the rest and the tail once. */
export function grantsOf(plan: Pick<FixPlan, 'routes'>, frameProjectId: string): { projectId: string; usd: number; why: string }[] {
  const out = new Map<string, { projectId: string; usd: number; why: string[] }>();
  const add = (projectId: string, amount: number, why: string) => {
    const g = out.get(projectId) ?? { projectId, usd: 0, why: [] };
    g.usd = Math.round((g.usd + amount) * 1e6) / 1e6;
    g.why.push(why);
    out.set(projectId, g);
  };
  if (!plan.routes.length) return [];
  for (const r of plan.routes) {
    const less = FIX_ROUTE_ESTIMATES_USD[r.kind] - FIX_TAIL_USD;
    if (r.projectId && (r.kind === 'STORY_VISUAL' || r.kind === 'STORY_WORDS')) add(r.projectId, less, `${r.segments.join(', ')}: ${ROUTE_WORDS[r.kind]}`);
    else if (less > 0) add(frameProjectId, less, ROUTE_WORDS[r.kind]);
  }
  add(frameProjectId, FIX_TAIL_USD, 'QA and the final review of the new cut');
  return [...out.values()].map((g) => ({ projectId: g.projectId, usd: g.usd, why: g.why.join('; ') }));
}

/** A cut as send-back counting reads it. */
export interface CountedCut {
  version: number;
  status: string;
  /**
   * Who sent it back, by the events (never the actor's name, which an owner may share with 'qa' or 'judge'): 'owner'
   * when Gate 2 recorded its rejection (GATE2_REJECTED), else its fix's source (EPISODE_FIX_ROUTED); null: neither.
   */
  rejectedSource: FixSource | null;
}

/**
 * The FINAL send-backs used (EPISODE_LOOPS.finalSendBacks): cuts the Director rejected (source 'qa' or 'judge') since
 * the owner's last rejection at Gate 2. The owner's own rejections are never counted, and each starts the count again:
 * a cut the owner sent back may be sent back once more before it reaches them.
 */
export function sendBacksUsed(cuts: readonly CountedCut[]): number {
  const owner = cuts.filter((c) => c.status === 'REJECTED' && c.rejectedSource === 'owner').reduce((v, c) => Math.max(v, c.version), 0);
  return cuts.filter((c) => c.version > owner && c.status === 'REJECTED' && (c.rejectedSource === 'qa' || c.rejectedSource === 'judge')).length;
}

/** Whether another FINAL send-back is allowed (else the cut goes to Gate 2 with its faults listed). */
export const sendBackAllowed = (cuts: readonly CountedCut[]) => sendBacksUsed(cuts) < EPISODE_LOOPS.finalSendBacks;

// ── The routed event ─────────────────────────────────────────────────────────

export const FixRouteData = z.looseObject({ kind: z.enum(FIX_ROUTE_KINDS), segments: z.array(z.string()), projectId: z.string().nullable(), instructions: z.array(z.string()) });

/** EPISODE_FIX_ROUTED's data: the cut sent back, by whom, its routes and grants, and why. */
export const EpisodeFixRoutedData = z.looseObject({
  episodeId: z.uuid(),
  cutId: z.uuid(),
  cutVersion: z.number().int(),
  source: z.enum(['qa', 'judge', 'owner']),
  by: z.string(),
  routes: z.array(FixRouteData),
  grants: z.array(z.looseObject({ projectId: z.string(), usd: z.number(), reopened: z.boolean() })),
  reason: z.string(),
});
export type EpisodeFixRoutedData = z.infer<typeof EpisodeFixRoutedData>;

/** GATE2_REJECTED's data: the cut the owner rejected, why and what they targeted. */
export const Gate2RejectedData = z.looseObject({
  episodeId: z.uuid(),
  cutId: z.uuid(),
  cutVersion: z.number().int(),
  reason: z.string(),
  target: z.array(z.string()),
  kind: z.enum(['visual', 'words']).nullable(),
  by: z.string(),
});
export type Gate2RejectedData = z.infer<typeof Gate2RejectedData>;

/** A started fix, as the Director reads it back. */
export interface RoutedFix {
  eventId: string;
  at: Date;
  data: EpisodeFixRoutedData;
  /**
   * Per route (in order): whether it is asked for: a request of this fix, made after its event, that is live or done
   * (its job or render QUEUED, RUNNING or SUCCEEDED). ASSEMBLY and PACKAGE ask for nothing (the next cut is their fix).
   */
  requested: boolean[];
  /** Per route: this fix's requests that failed (a FAILED job or render), and the last one's error. */
  failed: { count: number; lastError: string | null }[];
}

/** A route's request that failed is asked for again once; at this many failures the owner is told (job-failed). */
export const ROUTE_FAILURES_HELD = 2;

/** The brief every request of a fix carries (the revision's notes): how this fix's own requests are told from others. */
export const fixBriefPrefix = (data: Pick<EpisodeFixRoutedData, 'cutVersion' | 'source' | 'by'>) => `Episode fix, cut v${data.cutVersion} (sent back by ${data.source === 'owner' ? data.by : data.source === 'qa' ? 'QA' : 'the Judge'}): `;

/** The brief of a route's request (the revision's notes): the fix's prefix, then the route's instructions. */
export const routeBrief = (data: Pick<EpisodeFixRoutedData, 'cutVersion' | 'source' | 'by'>, route: Pick<FixRoute, 'instructions'>) => `${fixBriefPrefix(data)}${route.instructions.join(' · ')}`.slice(0, 5000).trim();

/** The newest EPISODE_FIX_ROUTED of a cut (null: its routes were not started). */
export async function routedFix(db: Db, frameProjectId: string, cutId: string): Promise<RoutedFix | null> {
  const ev = await db.projectEvent.findFirst({ where: { projectId: frameProjectId, type: EPISODE_FIX_ROUTED, data: { path: ['cutId'], equals: cutId } }, orderBy: { createdAt: 'desc' }, select: { id: true, data: true, createdAt: true } });
  const data = EpisodeFixRoutedData.safeParse(ev?.data);
  if (!ev || !data.success) return null;
  const requested: boolean[] = [];
  const failed: RoutedFix['failed'] = [];
  for (const r of data.data.routes) {
    const state = await routeState(db, frameProjectId, r, ev.createdAt, routeBrief(data.data, r));
    requested.push(state.asked);
    failed.push({ count: state.failures, lastError: state.lastError });
  }
  return { eventId: ev.id, at: ev.createdAt, data: data.data, requested, failed };
}

const LIVE_OR_DONE = new Set(['QUEUED', 'RUNNING', 'SUCCEEDED']);

/** A route's requests since its fix started: asked for (one live or done), and the ones that failed. */
function stateOf(requests: readonly { status: string; error: string | null }[]): { asked: boolean; failures: number; lastError: string | null } {
  const failedOnes = requests.filter((r) => !LIVE_OR_DONE.has(r.status));
  return { asked: requests.some((r) => LIVE_OR_DONE.has(r.status)), failures: failedOnes.length, lastError: failedOnes.at(-1)?.error ?? null };
}

/**
 * What became of a route's requests made after `since` by this fix: the script revision's job (its notes are this
 * route's brief: this fix's revision of these sections, not any revision), the Director's own render of the story (the Autopilot's renders are not this fix's), the frame
 * render job with fixes. ASSEMBLY and PACKAGE ask for nothing.
 */
async function routeState(db: Db, frameProjectId: string, r: z.infer<typeof FixRouteData>, since: Date, brief: string) {
  switch (r.kind) {
    case 'ASSEMBLY':
    case 'PACKAGE':
      return { asked: true, failures: 0, lastError: null };
    case 'STORY_WORDS':
    case 'FRAME_WORDS': {
      const projectId = r.kind === 'STORY_WORDS' ? r.projectId : frameProjectId;
      if (!projectId) return { asked: false, failures: 0, lastError: null };
      const jobs = await db.job.findMany({ where: { projectId, type: 'SCRIPT', createdAt: { gt: since } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { status: true, error: true, input: true } });
      return stateOf(jobs.filter((j) => (j.input as { notes?: unknown } | null)?.notes === brief));
    }
    case 'STORY_VISUAL': {
      if (!r.projectId) return { asked: false, failures: 0, lastError: null };
      const renders = await db.animationRender.findMany({ where: { projectId: r.projectId, createdAt: { gt: since }, createdBy: DIRECTOR }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { status: true, error: true } });
      return stateOf(renders);
    }
    case 'FRAME_VISUAL': {
      const jobs = await db.job.findMany({ where: { projectId: frameProjectId, type: 'EPISODE_FRAME_RENDER', createdAt: { gt: since } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { status: true, error: true, input: true } });
      return stateOf(jobs.filter((j) => !!(j.input as { fixes?: unknown } | null)?.fixes));
    }
  }
}

/** Routes that leave a segment to be made again (production makes it): the stories', and the frame's words. A frame's picture fix re-renders segments that stay RENDERED. */
export const MAKES_AGAIN: ReadonlySet<FixRouteKind> = new Set(['STORY_VISUAL', 'STORY_WORDS', 'FRAME_WORDS']);

/**
 * Routes that render a finished picture again: a story's, or the presenter's parts. The Director never starts one on
 * its own (the channel owner's decision SW-049: faults are fixed at the step that makes them, and a finished video is
 * never rendered again on its own): a cut whose faults need one goes to Gate 2 with them, and the owner's rejection
 * there routes them. A re-encode (ASSEMBLY) and a package made again (PACKAGE) render nothing again.
 */
export const RENDERS_AGAIN: ReadonlySet<FixRouteKind> = new Set(['STORY_VISUAL', 'STORY_WORDS', 'FRAME_VISUAL', 'FRAME_WORDS']);
export const rendersAgain = (plan: Pick<FixPlan, 'routes'>): boolean => plan.routes.some((r) => RENDERS_AGAIN.has(r.kind));

/** Why a cut whose faults need a picture rendered again goes to Gate 2 (the owner's to ask for, SW-049). */
export const RENDER_AGAIN_IS_YOURS = "they need a story or the presenter's parts rendered again, which only you ask for (a finished video is never rendered again on its own)";

/**
 * The route of a started fix to ask for next (its index), or why none is: every one asked for, or the frame's picture
 * fix deferred until every story segment is RENDERED (the frame render refuses to start before: it is asked for in
 * ASSEMBLING, once production has made the stories again), or one whose requests failed ROUTE_FAILURES_HELD times
 * (the owner's: `held`).
 */
export function nextRoute(fix: Pick<RoutedFix, 'data' | 'requested' | 'failed'>, segments: readonly { role: EpisodeSegmentRole; status: string }[]): { index: number; held: boolean } | null {
  const storiesMade = segments.filter((x) => x.role === 'STORY').every((x) => x.status === 'RENDERED');
  for (let i = 0; i < fix.data.routes.length; i++) {
    if (fix.requested[i]) continue;
    if (fix.data.routes[i]!.kind === 'FRAME_VISUAL' && !storiesMade) continue;
    return { index: i, held: (fix.failed[i]?.count ?? 0) >= ROUTE_FAILURES_HELD };
  }
  return null;
}

// ── Starting a fix ───────────────────────────────────────────────────────────

/** A rejection the Director writes with the start (QA's pre-check, the Judge's send-back); the owner's is written already. */
export interface DirectorRejection {
  by: 'qa' | 'judge';
  /** The pre-check's judgement row to record first (QA's blocking findings; the package's shortfall), if any. */
  judgement?: Omit<Prisma.JudgementUncheckedCreateInput, 'id' | 'createdAt'> & { label: string };
}

/** The episode cap is short for a fix: the owner is told with the numbers (kind budget, code budget). */
export function fixBudgetHold(cut: { id: string; version: number }, plan: FixPlan, x: number, check: { committedUsd: number; capUsd: number }): HoldSpec {
  return {
    kind: 'budget',
    code: 'budget',
    key: `fix-budget:${cut.id}`,
    message: `Cut v${cut.version} needs ${plan.routes.map((r) => ROUTE_WORDS[r.kind]).join('; ')}, which commits about ${usd(x)}: the episode has ${usd(check.committedUsd)} committed of its ${usd(check.capUsd)} cap, so nothing is started. Raise the episode's cap, then go on`,
    choices: [{ action: 'CONTINUE', label: 'Try the fix again: the episode can afford it now' }],
    numbers: { requestedUsd: x, committedUsd: check.committedUsd, capUsd: check.capUsd },
  };
}

/** The lock a grant and a fix take (director-ctx's lockEpisode: the frame project's row, then the episode's), passed in. */
export type EpisodeLock = (tx: Tx, id: string) => Promise<{ frameProjectId: string; status: string } | null>;

/**
 * Grants `usd` to a member of the episode (its frame, or a story being fixed) as the owner's answer to the budget hold
 * `holdKey`, recorded on the grant (EPISODE_BUDGET_GRANTED's `holdKey`): one answer, one grant (grantAnswer). The
 * commitment is checked against the episode cap under the episode's lock; when it does not fit nothing is written and
 * the owner is told what to raise (a budget hold, key `<holdKey>:episode`).
 */
export async function grantFor(ctx: DirectorCtx, a: { projectId: string; usd: number; to: string; what: string; holdKey: string; lockEpisode: EpisodeLock }): Promise<HoldSpec | null> {
  return ctx.db.$transaction(async (tx) => {
    const e = await a.lockEpisode(tx, ctx.episodeId);
    if (!e) return null;
    const budget = await episodeBudget(tx, ctx.episodeId);
    const x = commitmentUsd(grantCommitment(budget, a.projectId, a.usd));
    if (budget.committedUsd + x > budget.episodeCapUsd + 1e-9) {
      return {
        kind: 'budget',
        code: 'budget',
        key: `${a.holdKey}:episode`,
        message: `The episode cannot afford to grant ${a.to} ${usd(a.usd)} for ${a.what}: it has ${usd(budget.committedUsd)} committed of its ${usd(budget.episodeCapUsd)} cap. Raise the episode's cap, then go on`,
        choices: [{ action: 'CONTINUE', label: "Go on: the episode's cap is raised" }],
        numbers: { requestedUsd: a.usd, committedUsd: budget.committedUsd, capUsd: budget.episodeCapUsd },
      } satisfies HoldSpec;
    }
    const data = EpisodeBudgetGrantData.parse({ projectId: a.projectId, usd: a.usd, reason: `${a.what}, as the owner chose`, holdKey: a.holdKey });
    await tx.projectEvent.create({ data: { projectId: e.frameProjectId, type: EPISODE_BUDGET_GRANTED, message: `The Director granted ${a.to} ${usd(a.usd)}: ${data.reason}`.slice(0, 2000), data: json(data) } });
    return null;
  });
}

/** Whether a grant answering the hold `holdKey` was booked at or after `since` (the owner's answer). */
export async function grantedSince(db: Db, frameProjectId: string, holdKey: string, since: Date): Promise<boolean> {
  return !!(await db.projectEvent.findFirst({ where: { projectId: frameProjectId, type: EPISODE_BUDGET_GRANTED, createdAt: { gte: since }, data: { path: ['holdKey'], equals: holdKey } }, select: { id: true } }));
}

/**
 * Starts a cut's fix in one transaction (the cut's row locked first, then the frame project and the episode, the
 * Publisher's order): the Director's rejection of the cut when it is the one sending it back (with its pre-check
 * judgement), the commitment checked under the lock (a budget hold when it does not fit, nothing written), the grants
 * (a finished story reopened: its segment out of RENDERED, EPISODE_STORY_REOPENED), the connective segments out of
 * RENDERED for a frame words route, and EPISODE_FIX_ROUTED. A cut that moved meanwhile: nothing written.
 */
export async function startFix(ctx: DirectorCtx, a: { cutId: string; plan: FixPlan; source: FixSource; by: string; reject?: DirectorRejection; lockEpisode: (tx: Tx, id: string) => Promise<{ frameProjectId: string; status: string } | null> }): Promise<Applied> {
  const { db } = ctx;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${a.cutId}::uuid FOR UPDATE`;
    const e = await a.lockEpisode(tx, ctx.episodeId);
    if (!e) return { wait: 'the episode cannot be found' };
    const cut = await tx.episodeCut.findUnique({ where: { id: a.cutId } });
    if (!cut || cut.episodeId !== ctx.episodeId) return { wait: 'the cut cannot be found' };
    const newer = await tx.episodeCut.findFirst({ where: { episodeId: ctx.episodeId, version: { gt: cut.version } }, select: { version: true } });
    if (newer) return { wait: `cut v${cut.version} is no longer the episode's newest (v${newer.version} is)` };
    if (a.reject ? cut.status !== 'READY' : cut.status !== 'REJECTED') return { wait: `cut v${cut.version} is ${cut.status} now` };
    if (await tx.projectEvent.findFirst({ where: { projectId: e.frameProjectId, type: EPISODE_FIX_ROUTED, data: { path: ['cutId'], equals: cut.id } }, select: { id: true } })) return { wait: `cut v${cut.version}'s fix is started already` };

    const budget = await episodeBudget(tx, ctx.episodeId);
    const grants = grantsOf(a.plan, e.frameProjectId);
    let x = 0;
    const plannedGrants: { projectId: string; usd: number; reopened: boolean; why: string }[] = [];
    for (const g of grants) {
      const member = budget.members.find((m) => m.projectId === g.projectId);
      if (!member) throw new ConflictError(`Project ${g.projectId} is not a member of the episode's budget: its fix cannot be granted`);
      if (member.archived) throw new ConflictError(`Story project ${g.projectId} is archived: it cannot be fixed for this episode`);
      x += commitmentUsd(grantCommitment(budget, g.projectId, g.usd));
      plannedGrants.push({ ...g, reopened: member.finished });
    }
    x = Math.round(x * 1e6) / 1e6;
    if (budget.committedUsd + x > budget.episodeCapUsd + 1e-9) return { hold: fixBudgetHold(cut, a.plan, x, { committedUsd: budget.committedUsd, capUsd: budget.episodeCapUsd }) };

    if (a.reject) {
      if (a.reject.judgement) {
        const { label, ...row } = a.reject.judgement;
        await recordJudgementRow(tx, row, label);
      }
      await tx.episodeCut.update({ where: { id: cut.id }, data: { status: 'REJECTED', rejectedBy: a.reject.by, rejectionReason: a.plan.reason || 'Sent back', rejectionTarget: a.plan.rejectionTarget } });
    }
    const why = (g: { why: string }) => `cut v${cut.version} sent back by ${a.source === 'owner' ? a.by : a.source === 'qa' ? 'QA' : 'the Judge'}: ${g.why}`.slice(0, 1000);
    for (const g of plannedGrants) {
      if (g.reopened) await reopenStory(tx, { episodeId: ctx.episodeId, projectId: g.projectId, grantUsd: g.usd, reason: why(g), by: a.by });
      else if (g.usd > 0) {
        const data = EpisodeBudgetGrantData.parse({ projectId: g.projectId, usd: g.usd, reason: why(g) });
        await tx.projectEvent.create({ data: { projectId: e.frameProjectId, type: EPISODE_BUDGET_GRANTED, message: `The Director granted ${usd(g.usd)} for a fix: ${data.reason}`.slice(0, 2000), data: json(data) } });
      }
    }
    if (a.plan.routes.some((r) => r.kind === 'FRAME_WORDS')) {
      const episode = await tx.episode.findUniqueOrThrow({ where: { id: ctx.episodeId }, select: { orderVersion: true } });
      await tx.episodeSegment.updateMany({ where: { episodeId: ctx.episodeId, orderVersion: episode.orderVersion, role: { not: 'STORY' }, status: 'RENDERED' }, data: { status: 'PLANNED' } });
    }
    const data = EpisodeFixRoutedData.parse({ episodeId: ctx.episodeId, cutId: cut.id, cutVersion: cut.version, source: a.source, by: a.by, routes: a.plan.routes, grants: plannedGrants.map(({ projectId, usd: amount, reopened }) => ({ projectId, usd: amount, reopened })), reason: a.plan.reason });
    await tx.projectEvent.create({
      data: { projectId: e.frameProjectId, type: EPISODE_FIX_ROUTED, message: `Cut v${cut.version} is fixed: ${a.plan.routes.map((r) => `${r.segments.length ? `${r.segments.join(', ')} ` : ''}${ROUTE_WORDS[r.kind]}`).join('; ')} (about ${usd(x)} committed)`.slice(0, 2000), data: json(data) },
    });
    ctx.logger.info({ episodeId: ctx.episodeId, cutId: cut.id, routes: a.plan.routes.map((r) => r.kind), committedUsd: x }, 'the Director started a fix of the cut');
    return 'did' as const;
  });
}

/** A judgement row the Director writes itself (a pre-check, a digest too large) and its JUDGEMENT_RECORDED event, in the caller's transaction. */
export async function recordJudgementRow(tx: Tx, row: Omit<Prisma.JudgementUncheckedCreateInput, 'id' | 'createdAt'>, label: string): Promise<string> {
  const j = await tx.judgement.create({ data: row });
  await tx.projectEvent.create({
    data: {
      projectId: j.projectId,
      type: EVENT.JUDGEMENT_RECORDED,
      message: `Judge on ${label}: ${j.verdict} (pre-checks, no model call): ${j.summary}`.slice(0, 2000),
      data: json({ judgementId: j.id, gate: j.gate, artifactId: j.artifactId, version: j.artifactVersion, verdict: j.verdict, score: j.score, advisory: j.advisory, costUsd: null }),
    },
  });
  return j.id;
}

// ── Asking for each route ────────────────────────────────────────────────────

const ACTIVE: JobStatus[] = ['QUEUED', 'RUNNING'];

/**
 * Asks for route `i` of a started fix (one a look; nextRoute chooses it): the story's script revised (the story rewound
 * to SCRIPT_APPROVED first when it is past it), the story's render again with the fixes (in the episode's render
 * turn, §6.7), the frame's render with the fixes by part (once every story segment is rendered), the frame's script
 * revised. Each carries the fix's brief, by which its request is found again. A route that cannot be asked for now
 * waits (another story renders) or holds the episode (its render is blocked or over its cap).
 */
export async function requestRoute(ctx: DirectorCtx, snap: EpisodeSnapshot, fix: RoutedFix, i: number, lock: EpisodeLock): Promise<Applied> {
  const route = fix.data.routes[i];
  if (!route || fix.requested[i]) return { wait: 'that route of the fix is asked for already' };
  const fixes = ctx.deps.fixes;
  if (!fixes && route.kind !== 'FRAME_VISUAL') return { wait: `the fix needs ${ROUTE_WORDS[route.kind]}, and no project or render service is wired to the Director` };
  const brief = routeBrief(fix.data, route);
  const { db } = ctx;
  switch (route.kind) {
    case 'STORY_WORDS': {
      const projectId = route.projectId!;
      const project = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { status: true, title: true } });
      const script = await db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { version: true } });
      if (!script) throw new ConflictError(`"${project.title}" has no approved script to revise`);
      if (statusIndex(project.status) > statusIndex('SCRIPT_APPROVED')) await fixes!.projects.rewind(projectId, { to: 'SCRIPT_APPROVED', reason: brief.slice(0, 2000) }, DIRECTOR);
      await fixes!.projects.reviseScript(projectId, { baseVersion: script.version, sections: [], brief }, DIRECTOR);
      return 'did';
    }
    case 'FRAME_WORDS': {
      const frameId = snap.episode.frameProjectId;
      const scripts = await db.script.findMany({ where: { projectId: frameId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { version: true, content: true } });
      const current = scripts.find((s) => FrameParts.safeParse((s.content as { episode?: unknown } | null)?.episode).data?.orderVersion === snap.episode.orderVersion);
      if (!current) throw new ConflictError(`The frame has no approved script for running order v${snap.episode.orderVersion} to revise`);
      const parts = FrameParts.parse((current.content as { episode: unknown }).episode).parts;
      const sections = parts.filter((p) => route.segments.includes(p.key)).map((p) => p.seq);
      await fixes!.projects.reviseScript(frameId, { baseVersion: current.version, sections, brief }, DIRECTOR);
      return 'did';
    }
    case 'FRAME_VISUAL': {
      // The frame render refuses to start while a story segment is not rendered: it is asked for once they all are.
      const open = await db.episodeSegment.findFirst({ where: { episodeId: ctx.episodeId, orderVersion: snap.episode.orderVersion, role: 'STORY', status: { not: 'RENDERED' } }, select: { segmentKey: true } });
      if (open) return { wait: `the presenter's parts are rendered again once ${open.segmentKey} is made again` };
      const byPart: Record<string, string[]> = {};
      for (const s of route.segments) byPart[s] = route.instructions.filter((x) => x.startsWith(`${s}: `)).map((x) => x.slice(s.length + 2).slice(0, 1500)).slice(0, 12);
      for (const s of route.segments) if (!byPart[s]!.length) byPart[s] = route.instructions.map((x) => x.slice(0, 1500)).slice(0, 12);
      const live = await db.job.findFirst({ where: { projectId: snap.episode.frameProjectId, type: 'EPISODE_FRAME_RENDER', status: { in: ACTIVE } }, select: { id: true } });
      if (live) return { wait: "a render of the presenter's parts runs: the fixes are rendered after it" };
      const ensured = await ctx.ensureJob({ projectId: snap.episode.frameProjectId, type: 'EPISODE_FRAME_RENDER', input: { episodeId: ctx.episodeId, orderVersion: snap.episode.orderVersion, fixes: byPart }, key: { orderVersion: snap.episode.orderVersion } });
      if ('refused' in ensured) return { wait: `the render of the presenter's parts with the fixes cannot start: ${ensured.refused}` };
      return 'did';
    }
    case 'STORY_VISUAL':
      return renderStoryAgain(ctx, snap, fix, route, lock);
    default:
      return { wait: 'nothing to ask for' };
  }
}

const DIRECTOR = 'director';
const FrameParts = z.looseObject({ orderVersion: z.number(), parts: z.array(z.looseObject({ seq: z.number(), key: z.string() })) });

/** What a story's render again needs and may spend: the estimate, the most one render may cost, and what the story has left. */
export async function renderRoom(db: Db, ctx: DirectorCtx, snap: EpisodeSnapshot, projectId: string, storyboard: { id: string; version: number }) {
  const fixes = ctx.deps.fixes!;
  const estimate = await fixes.animation.estimate(projectId, storyboard.id, storyboard.version);
  const caps = await projectCaps(db, projectId, { videoUsd: ctx.deps.videoCeilingUsd ?? 15, animationUsd: fixes.renderCeilingUsd });
  const member = (await episodeBudget(db, ctx.episodeId)).members.find((m) => m.projectId === projectId);
  const remainingUsd = Math.max(0, (member?.capUsd ?? snap.episode.storyCapUsd) - (await spentUsd(db, projectId)));
  const totalUsd = estimate.totalUsd;
  // A grant helps only when the story's budget binds, not the ceiling per render.
  const shortUsd = totalUsd !== null && totalUsd <= caps.animationUsd && totalUsd > remainingUsd ? centsUp(totalUsd - remainingUsd) : 0;
  return { blocked: estimate.blocked, totalUsd, ceilingUsd: caps.animationUsd, remainingUsd, shortUsd };
}

/**
 * A story's render again with the fixes (§9.5): in the episode's render turn (one story render at a time, §6.7), within
 * the story's cap and its cap per render, in a transaction given the Autopilot's render turn's time (60 s). Over the
 * story's budget, the owner is asked to grant the story what the render lacks (a budget hold whose "go on" grants it,
 * once); over the ceiling one render may cost, or with no price, a grant would change nothing, and the owner is told
 * what has to change first.
 */
async function renderStoryAgain(ctx: DirectorCtx, snap: EpisodeSnapshot, fix: RoutedFix, route: FixRoute, lock: EpisodeLock): Promise<Applied> {
  const { db } = ctx;
  const fixes = ctx.deps.fixes!;
  const projectId = route.projectId!;
  const story = `Story ${route.segments.join(', ')}`;
  const storyboard = await db.storyboard.findFirst({ where: { projectId, ...APPROVED_WHOLE_BOARD }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
  if (!storyboard) throw new ConflictError(`${story} has no approved storyboard to render again`);
  const key = `fix-render:${fix.data.cutId}:${projectId}`;
  const budgetKey = `fix-render-budget:${fix.data.cutId}:${projectId}`;
  // The owner's "go on" on the budget hold: the story is granted what the render lacks first (one answer, one grant).
  const answer = ownerAnswer(snap, budgetKey);
  if (answer && !(await grantedSince(db, snap.episode.frameProjectId, budgetKey, answer.createdAt))) {
    const room = await renderRoom(db, ctx, snap, projectId, storyboard);
    if (room.shortUsd > 0) {
      const hold = await grantFor(ctx, { projectId, usd: room.shortUsd, to: story.toLowerCase(), what: `its render again for the fix of cut v${fix.data.cutVersion}`, holdKey: budgetKey, lockEpisode: lock });
      if (hold) return { hold };
    }
  }
  return db.$transaction(
    async (tx): Promise<Applied> => {
      const [turn] = await tx.$queryRaw<{ free: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`episode-render:${ctx.episodeId}`}, 0)) AS free`;
      if (!turn?.free) return { wait: `${story.toLowerCase()} waits its turn to render again (another story is asking for its render)` };
      const other = await tx.job.findFirst({ where: { type: 'ANIMATION_RENDER', status: { in: ACTIVE }, projectId: { not: projectId }, project: { episodeId: ctx.episodeId, kind: 'EPISODE_STORY' } }, select: { projectId: true } });
      if (other) return { wait: `${story.toLowerCase()} waits its turn to render again (another story of the episode renders)` };
      const room = await renderRoom(tx, ctx, snap, projectId, storyboard);
      if (room.blocked) return { hold: { kind: 'final', code: 'render-blocked', key, message: `${story} cannot be rendered again for its fix: ${room.blocked}`, choices: [{ action: 'CONTINUE', label: 'Go on: it can render now' }] } satisfies HoldSpec };
      const allowed = Math.min(room.ceilingUsd, room.remainingUsd);
      if (room.totalUsd === null) {
        return { hold: { kind: 'budget', code: 'budget', key: budgetKey, message: `${story}'s render again for its fix cannot be priced, so it is not started: a grant changes nothing until its storyboard can be priced`, choices: [{ action: 'CONTINUE', label: 'Go on: it can be priced now' }], numbers: { allowedUsd: allowed } } satisfies HoldSpec };
      }
      if (room.totalUsd > room.ceilingUsd) {
        return {
          hold: {
            kind: 'budget',
            code: 'budget',
            key: budgetKey,
            message: `${story}'s render again for its fix (about ${usd(room.totalUsd)}) is over the most one render may cost (${usd(room.ceilingUsd)}, the channel's or the platform's ceiling): a grant changes nothing. Raise that ceiling, or shorten the storyboard, then go on`,
            choices: [{ action: 'CONTINUE', label: 'Go on: the ceiling is raised' }],
            numbers: { estimateUsd: room.totalUsd, ceilingUsd: room.ceilingUsd },
          } satisfies HoldSpec,
        };
      }
      if (room.totalUsd > room.remainingUsd) {
        return {
          hold: {
            kind: 'budget',
            code: 'budget',
            key: budgetKey,
            message: `${story}'s render again for its fix (about ${usd(room.totalUsd)}) is over what the story has left (${usd(room.remainingUsd)})`,
            choices: [{ action: 'CONTINUE', label: `Grant the story ${usd(room.shortUsd)} and render it again` }],
            numbers: { estimateUsd: room.totalUsd, remainingUsd: room.remainingUsd, grantUsd: room.shortUsd },
          } satisfies HoldSpec,
        };
      }
      const byShot = { '*': fixLines(route.instructions) };
      await fixes.animation.render(projectId, { storyboardId: storyboard.id, version: storyboard.version, confirm: true, maxCostUsd: renderMaxCostUsd(allowed, room.totalUsd) }, DIRECTOR, { fixes: byShot });
      return 'did';
    },
    { maxWait: 20_000, timeout: 60_000 },
  );
}
