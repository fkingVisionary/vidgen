import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NO_STYLE_ANCHORS, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide, roundUsd, type CreateChannelInput, type LookSceneScore } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ProviderError, sniffImage, stopsTheJob, type ProviderSet } from '@docengine/providers';
import { renderVideo } from '@docengine/render';
import sharp from 'sharp';
import { importStyleAnchor, loadAnchors } from '../cast/anchors.ts';
import { forVision } from '../cast/qa.ts';
import { CastBudgetError, CastLibrary, CastPresenterError, CastRejectedError, SEEN_ON_SCREEN, qaCallTokens, qaUsd, rejectionReasons, type AnchorCandidateSpec, type CastLibraryDeps, type Ensured } from '../cast/service.ts';
import { CARTOON_ANCHOR_FILES } from '../channel/anchor-files.ts';
import { HISTORY_ECONOMICS_ANCHOR_FILES } from '../channel/seed.ts';
import { createChannel, getEffectiveGuide, setGuideContent, setStyleAnchors } from '../channel/service.ts';
import { buildScenes } from '../stage/build.ts';
import { basePathOf, measurePoses } from '../stage/pose-scale.ts';
import { facesOf, headedRight, type Faces } from '../stage/heading.ts';
import { contactSheet, derivedCastPlan, type SheetItem } from '../stage/direction.ts';
import { castIndex } from '../stage/inputs.ts';
import { LOOK_TASK, batches, castDefectNote, castDefectsOf, gradedLight, heardAndShown, judgesCast, lookImages, lookJudgeSchema, lookPrompt, lookPromptVersion, lookSystemPrompt, lookThresholdOf, sampleFrames, sceneCast, scoreOf, type LookCastDefect, type LookScene } from '../stage/look.ts';
import { ANCHOR_SET_PATH, spritesOf } from '../stage/motion.ts';
import { NeverBlankError, unshowableShots, type RejectedSet } from '../stage/never-blank.ts';
import { MAX_PROP_HEIGHT, planScenes } from '../stage/plan.ts';
import { MAX_LARGE_PROP_HEIGHT, largeSprites } from '../stage/scale.ts';
import { SEATED_POSE, personOf, placesOf } from '../stage/places.ts';
import { assembleSpec, renderLookOf } from '../stage/spec.ts';
import { SURFACES_CLEAR_PROMPT_VERSION, SURFACES_MAX_TOKENS, SURFACES_PROMPT_VERSION, SURFACES_TASK, SurfacesOutput, ambientOf, cleanSurfaces, footOf, storedSurfaces, surfacesClearSystemPrompt, surfacesSystemPrompt, type Ambient, type SetSurfaces } from '../stage/surfaces.ts';
import { needOfPath, spritePath, type CastNeed } from '../stage/types.ts';
import { anchorIsStyleOnly, cartoonWithoutGuide, stagingRules, visualPolicy } from '../visual-policy.ts';
import { surfacesFor } from '../stage/staging.ts';
import { benchCap, type BenchCap } from './cap.ts';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_ANCHOR_CANDIDATES, SAY_WHAT_FIXTURE, type BenchFixture } from './fixtures.ts';

export { BENCH_SHOTS, BENCH_SUBJECTS, BENCH_WORDS, SAY_WHAT_ANCHOR_CANDIDATES, SAY_WHAT_BENCH_DIRECTION, SAY_WHAT_BENCH_SHOTS, SAY_WHAT_BENCH_SUBJECTS, SAY_WHAT_BENCH_WORDS, type BenchFixture } from './fixtures.ts';

/**
 * The look benchmark (Revision 2, Q6): a fixed 20-second fixture of one
 * channel's look (a profile: History & Economics' Tulip Mania, or Say What?'s
 * Dancing Plague) — an opener with a fictional figure and a group (split into
 * single people), a legend shot, a "no people" shot at night, an unsourced
 * document and a dusk scene — planned with the art director's derived plan
 * and either the fixture's own direction (Say What?: a fixed choreography
 * with a pose for what each person does, pops, a thought bubble and an insert
 * card, planned exactly as a choreographer's answer is) or the simple staging
 * (History & Economics, as the bench was first made). Its cast (the poses
 * included) is ensured through the bench channel's library (style anchors,
 * asset QA), its scenes are built as a production render builds them (a set
 * for every scene, props settled on a surface, actors framed, the channel's
 * render look), rendered silent, and judged by the look judge. Frames, the
 * contact sheet, the cast's pictures, staging.json (who is in which pose,
 * what is on the picture, where each object sits), the video and scores.json
 * land in `outDir`.
 *
 * Each profile has its own bench channel, never the production one, and it
 * never spends on its own (pinned PAUSED at L0, with no projects). Both
 * profiles use the cut-out cartoon look's approved anchor files (Say What?
 * adopted them with the look, SW-021), saved as anchor-character.png and
 * anchor-set.png for review. A channel whose anchors are not approved yet can
 * still have candidates painted (`anchorSource: 'candidates'`: a figure on
 * white and an environment, painted before the cast, set on the bench channel
 * only when their vision check approved them, reused by later runs unless
 * `fresh`; a candidate not used: anchor-<role>-not-used.png).
 *
 * Every paid call (anchor candidates, cast pictures, vision checks, the sets'
 * surfaces, the look judge) goes through the provider_calls ledger under one
 * cap per run: its estimate is checked before it is made (a call without a
 * price never is), and the ledger's recorded cost counts instead when it is
 * higher.
 *
 * Real providers only in production (the API's trigger) or when the CLI runs
 * with BENCH_REAL=1, never in tests or CI; the integration tests run it with
 * MOCK images and a scripted AI.
 */

/** The bench's own channel (never the production one): the history-economics guide and its approved anchors. */
export const BENCH_CHANNEL = 'look-bench';
/** The Say What? bench channel (never the production say-what channel): the channel's guide and the cartoon look's approved anchors. */
export const SAY_WHAT_BENCH_CHANNEL = 'look-bench-say-what';

export const LOOK_BENCH_PROFILES = ['history-economics', 'say-what'] as const;
export type LookBenchProfile = (typeof LOOK_BENCH_PROFILES)[number];

type AnchorRole = 'character' | 'set';

interface BenchProfile {
  channel: { slug: string; name: string; niche: string };
  /** The guide the bench channel is created with (its version 1). */
  guide: () => CreateChannelInput['guide'];
  /** The bench channel follows that guide: when its content changes, a new version (the bench's anchors kept) and the cast drawn again. */
  followsGuide: boolean;
  /** Where the anchors come from: the channel's approved files, or candidates the bench paints. */
  anchors: { from: 'files'; files: Readonly<Record<AnchorRole, string>> } | { from: 'candidates'; candidates: typeof SAY_WHAT_ANCHOR_CANDIDATES };
  fixture: BenchFixture;
}

export const LOOK_BENCH: Readonly<Record<LookBenchProfile, BenchProfile>> = {
  'history-economics': {
    channel: { slug: BENCH_CHANNEL, name: 'Look benchmark', niche: 'The look benchmark fixture (not a production channel)' },
    guide: () => historyEconomicsGuide(new Date().toISOString()),
    // The original fixture: its guide stays as the bench channel was made (its rules carry the time they were made).
    followsGuide: false,
    anchors: { from: 'files', files: HISTORY_ECONOMICS_ANCHOR_FILES },
    fixture: HISTORY_ECONOMICS_FIXTURE,
  },
  'say-what': {
    channel: { slug: SAY_WHAT_BENCH_CHANNEL, name: 'Look benchmark (Say What?)', niche: 'The Say What? look benchmark fixture (not a production channel)' },
    guide: () => sayWhatGuide(),
    followsGuide: true,
    // The cut-out cartoon look's approved anchors, which the channel adopted with the look (SW-021).
    anchors: { from: 'files', files: CARTOON_ANCHOR_FILES },
    fixture: SAY_WHAT_FIXTURE,
  },
};

export interface LookBenchOptions {
  db: Database;
  providers: ProviderSet;
  outDir: string;
  /** Whose look (default history-economics). */
  profile?: LookBenchProfile;
  /** Retire the bench channel's cast first, so it is drawn again (and, with anchor candidates, paint new ones). */
  fresh?: boolean;
  /**
   * 'candidates': paint style-anchor candidates on the bench channel instead of using the profile's approved anchor
   * files (the flow of a channel whose anchors are not approved yet). No profile needs it today: both have approved
   * anchors, and the production trigger never passes it.
   */
  anchorSource?: 'candidates';
  /** The run's id: tags its ledger calls (request.lookBench) and varies the anchor candidates' seeds. */
  runId?: string;
  signal?: AbortSignal;
  width?: number;
  height?: number;
  browserExecutable?: string;
  concurrency?: number;
  qaModel?: string;
  threshold?: number;
  /** The most the bench may spend (estimates, USD). */
  maxCostUsd?: number;
  /** Appended to the note a MOCK AI leaves (how to get a real judge; the CLI's BENCH_REAL=1 by default). */
  mockAiHint?: string;
  /** 'cast': stop once the anchors and the cast are drawn (no render, no judge): the tests, and a cheap look at the cast. */
  until?: 'cast';
  /** What the run knows so far: after the anchors, after the cast, and when it fails (so a failed run's record keeps it). */
  onProgress?: (progress: LookBenchProgress) => void;
}

/** What a run knows so far: what it spent, its anchors, the cast it drew, its notes. */
export interface LookBenchProgress {
  spentUsd: number;
  anchors: Record<AnchorRole, BenchAnchor> | null;
  cast: LookBenchResult['cast'];
  notes: string[];
  channel: string;
  guideVersion: number | null;
}

/** A run's state as it goes (live references), for its progress reports. */
interface Live {
  channel: string;
  cap?: BenchCap;
  anchors?: Record<AnchorRole, BenchAnchor>;
  cast?: LookBenchResult['cast'];
  notes?: string[];
  guideVersion?: number;
}

const progressOf = (live: Live): LookBenchProgress => ({
  spentUsd: roundUsd(live.cap?.spent() ?? 0),
  anchors: live.anchors ?? null,
  cast: [...(live.cast ?? [])],
  notes: [...(live.notes ?? [])],
  channel: live.channel,
  guideVersion: live.guideVersion ?? null,
});

/** The style anchor a run's cast was drawn with, where it came from, and what became of the candidate the run painted. */
export interface BenchAnchor {
  /** approved: the channel's approved file; painted: a candidate this run painted and set; reused: one an earlier run set (kept); none: no anchor. */
  source: 'approved' | 'painted' | 'reused' | 'none';
  /** APPROVED (an anchor checked by its vision check, or the channel's approved file), or NONE. */
  status: string;
  /** The anchor the cast was drawn with (null: none). */
  assetId: string | null;
  /** Its picture in outDir (anchor-character.png, anchor-set.png), when the role has one. */
  file: string | null;
  /** What this run spent on the role's candidate (every attempt, its checks included); 0 when it reused the anchor. */
  costUsd: number | null;
  /** Why the role has no anchor. */
  reasons: string[];
  prompt?: string;
  /**
   * The candidate this run painted and did not use, and why: REJECTED by its
   * QA, DRAFT (its vision check could not be made: never an anchor
   * unchecked), OVER_BUDGET or FAILED (not painted). Its picture, when there
   * is one, is anchor-<role>-not-used.png. The anchor above is the one kept.
   */
  candidate?: { status: string; file: string | null; reasons: string[]; prompt?: string };
}

export interface LookBenchResult {
  outDir: string;
  scenes: LookSceneScore[];
  judged: boolean;
  ok: boolean;
  notes: string[];
  spentUsd: number;
  cast: { kind: string; key: string; status: string; file?: string }[];
  profile: LookBenchProfile;
  /** The bench channel and the guide version the cast was drawn and judged with. */
  channel: string;
  guideVersion: number;
  threshold: number;
  maxCostUsd: number;
  anchors: Record<AnchorRole, BenchAnchor>;
  /** MOCK providers: their pictures are placeholders, and a MOCK AI checks and judges nothing. */
  mock: { image: boolean; ai: boolean; storage: boolean };
  /** Wall time of each step, ms. */
  timings: Record<string, number>;
  /** What each shot was staged as (absent when the run stopped after the cast); also written to staging.json. */
  staging?: BenchStaging[];
  /** The drawing defects the look judge saw in cast pictures on screen, each mapped to its cast item; marked: the next run draws that item again (absent when the run stopped after the cast). */
  castDefects?: (LookCastDefect & { marked: boolean })[];
}

/** A run refused before anything is done: its cap cannot cover the look judge's estimate (minimumUsd: the least cap that can), or the judge has no price (null). */
export class LookBenchCapError extends Error {
  constructor(
    message: string,
    readonly minimumUsd: number | null,
  ) {
    super(message);
    this.name = 'LookBenchCapError';
  }
}

/**
 * What the look judge of a profile's run may cost at most (USD; null: the AI
 * lists no price) and how many calls it makes: every batch of the fixture's
 * scenes, two frames each, at the dearer of with and without the anchor
 * image, priced as the judge prices its calls (ANIMATION_QA_MODEL's rates,
 * else the dearest listed). `content` is the guide the judge will see (by
 * default the profile's own); a MOCK AI costs nothing.
 */
export function lookBenchJudgeEstimate(a: { providers: Pick<ProviderSet, 'ai'>; profile?: LookBenchProfile; qaModel?: string; content?: ChannelStyleGuideContent }): { usd: number | null; calls: number } {
  const bench = LOOK_BENCH[a.profile ?? 'history-economics'];
  const content = a.content ?? ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(bench.guide()));
  const scenes: LookScene[] = bench.fixture.shots.map((s) => ({ id: s.key, shotKey: s.key, startMs: s.startMs, endMs: s.endMs, brief: s.spec.description, ...heardAndShown(content, s, bench.fixture.words, true) }));
  const all = batches(scenes);
  let usd = 0;
  // Where the judge is told the cast on screen, each scene's line is longer by that list (allowed for: 300 characters a scene).
  const castChars = judgesCast(content) ? 300 : 0;
  for (const batch of all) {
    const prompt = lookPrompt(batch).length + castChars * batch.length;
    const each = [true, false].map((anchored) => qaUsd(a.providers.ai.info, a.qaModel, qaCallTokens(2 * batch.length + (anchored ? 1 : 0), lookSystemPrompt(content, anchored, true).length + prompt)));
    if (each.some((x) => x === null)) return { usd: null, calls: all.length };
    usd += Math.max(...(each as number[]));
  }
  return { usd: Math.round(usd * 1e6) / 1e6, calls: all.length };
}

/**
 * Why a run with this cap is refused before anything is done, or null: a
 * cap that cannot cover the look judge's estimate at all (the message names
 * the least cap that can), or a judge without a price. Never for a MOCK AI
 * (it judges nothing) or a run stopped after the cast.
 */
export function lookBenchCapRefusal(a: { providers: Pick<ProviderSet, 'ai'>; profile?: LookBenchProfile; qaModel?: string; maxCostUsd: number; content?: ChannelStyleGuideContent; until?: 'cast' }): LookBenchCapError | null {
  if (a.providers.ai.info.mock || a.until === 'cast') return null;
  const judge = lookBenchJudgeEstimate(a);
  if (judge.usd === null) return new LookBenchCapError("The look judge has no price (the AI provider lists no rates for it), so its spend could not be kept under the run's cap: nothing was started", null);
  if (judge.usd <= a.maxCostUsd) return null;
  const minimum = Math.ceil(judge.usd * 100) / 100;
  return new LookBenchCapError(
    `A cap of $${a.maxCostUsd} cannot cover the look judge (about $${roundUsd(judge.usd)} for its ${judge.calls} call(s)${a.qaModel ? '' : ', at the dearest listed rates while no QA model is set'}): the cap must be at least $${minimum}, and more to paint the anchors and the cast. Nothing was started`,
    minimum,
  );
}

export async function runLookBench(o: LookBenchOptions): Promise<LookBenchResult> {
  const live: Live = { channel: LOOK_BENCH[o.profile ?? 'history-economics']?.channel.slug ?? '' };
  try {
    return await benchRun(o, live);
  } catch (err) {
    // A run that fails (or is stopped) reports what it knew: its record keeps the cast, the anchors and the spend.
    if (live.cap) o.onProgress?.(progressOf(live));
    throw err;
  }
}

async function benchRun(o: LookBenchOptions, live: Live): Promise<LookBenchResult> {
  const { db, providers, signal } = o;
  const max = o.maxCostUsd ?? 1;
  // A cap that is not a number above 0 (NaN passes every comparison) is refused before anything is done.
  if (typeof max !== 'number' || !Number.isFinite(max) || max <= 0) throw new Error(`The look bench's cap must be a number of dollars above 0 (maxCostUsd is ${String(o.maxCostUsd)})`);
  const profile = o.profile ?? 'history-economics';
  const bench = LOOK_BENCH[profile];
  if (!bench) throw new Error(`Unknown look bench profile "${String(profile)}" (one of ${LOOK_BENCH_PROFILES.join(', ')})`);
  const { fixture } = bench;
  const notes: string[] = [];
  const qaModel = o.qaModel ? { qaModel: o.qaModel } : {};
  // A cap that cannot cover the look judge at all is refused before anything is done.
  const refused = lookBenchCapRefusal({ providers, profile, maxCostUsd: max, ...qaModel, ...(o.until ? { until: o.until } : {}) });
  if (refused) throw refused;
  const cap = benchCap(db, providers, max, o.runId ?? null);
  live.cap = cap;
  live.notes = notes;
  const report = () => o.onProgress?.(progressOf(live));
  const timings: Record<string, number> = {};
  const started = Date.now();
  const timed = async <T>(step: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      timings[step] = (timings[step] ?? 0) + (Date.now() - t0);
    }
  };
  await mkdir(join(o.outDir, 'public'), { recursive: true });
  const source: BenchProfile['anchors'] = o.anchorSource === 'candidates' ? { from: 'candidates', candidates: SAY_WHAT_ANCHOR_CANDIDATES } : bench.anchors;
  const channelId = await timed('channel', () => benchChannel(db, providers, { ...bench, anchors: source }, !!o.fresh, notes));
  // The look judge's estimate (with the guide the judge will see) is held back from the start: the anchors and
  // the cast can never spend it, so a run that fits its cap is always judged.
  if (o.until !== 'cast' && !providers.ai.info.mock) {
    const content = (await getEffectiveGuide(db, channelId)).content;
    const late = lookBenchCapRefusal({ providers, profile, maxCostUsd: max, content, ...qaModel });
    if (late) throw late;
    const held = lookBenchJudgeEstimate({ providers, profile, content, ...qaModel }).usd ?? 0;
    cap.holdBack(held);
    if (held > 0) notes.push(`the look judge's estimate ($${roundUsd(held)}) was held back from the start: the anchors and the cast could spend $${roundUsd(max - held)} of the $${max} cap`);
  }
  const deps: CastLibraryDeps = { db, providers, budget: cap.budget, callProvider: cap.call, ...(o.qaModel ? { qaModel: o.qaModel } : {}), ...(signal ? { signal } : {}) };
  const bytesOf = async (assetId: string) => providers.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).storageKey);
  const anchors =
    source.from === 'candidates'
      ? await timed('anchors', () => anchorCandidates({ db, providers, channelId, cap, deps: { ...deps, period: fixture.period }, candidates: source.candidates, fresh: !!o.fresh, nonce: o.runId ?? new Date().toISOString(), outDir: o.outDir, notes }))
      : await approvedAnchors(db, providers, channelId, o.outDir);
  live.anchors = anchors;
  report();
  const guide = await getEffectiveGuide(db, channelId);
  live.guideVersion = guide.version;
  const cast = await castIndex(db, channelId);
  const plan = derivedCastPlan({ shots: fixture.shots, subjects: fixture.subjects, cast, period: fixture.period, visual: visualPolicy(guide.content.profile), people: !!stagingRules(guide.content.profile)?.people });
  // The fixture's direction (when it has one) is planned as a choreographer's answer is: its poses are checked
  // requests, its scenes go through every staging rule, and each keeps its simple staging behind it.
  const planned = planScenes({ shots: fixture.shots, subjects: fixture.subjects, words: fixture.words, guide: guide.content, cast, plan }, fixture.direction ? [fixture.direction] : []);
  notes.push(...planned.notes.map((n) => `plan: ${n}`));
  const lib = await CastLibrary.forChannel({ ...deps, period: plan.period }, channelId);

  // The cast: every sprite any scene (or the simple staging kept behind it) may show, as a render ensures it, in
  // order (sets, characters, poses, props); an APPROVED library item is reused as it is.
  const needs = new Map<string, CastNeed>();
  for (const s of planned.scenes) for (const n of [...s.needs, ...(s.fallback?.needs ?? [])]) needs.set(`${n.kind}:${n.key}`, n);
  const paths = new Set<string>();
  for (const s of planned.scenes) {
    if (s.template !== 'stage') continue;
    for (const p of [s.params, s.fallback?.params]) if (p) for (const path of spritesOf(RenderStageParams.parse(p))) paths.add(path);
  }
  const order: Record<string, number> = { set: 0, character: 1, pose: 2, prop: 3 };
  const wanted = [...paths].map((path) => ({ path, need: needOfPath(path)! })).filter((x) => x.need).sort((a, b) => order[a.need.kind]! - order[b.need.kind]!);
  const files = new Map<string, Uint8Array>();
  const rejected = new Map<string, Uint8Array>();
  const sheet: SheetItem[] = [];
  const castOut: LookBenchResult['cast'] = [];
  live.cast = castOut;
  const characters = new Map<string, string>();
  // Never blank: the MOCK placeholder pictures a run with a real image provider must not show; and, where the channel's
  // anchors are style only (a shot is shown in its own place or not at all), the sets the asset QA rejected and why
  // every other set or object could not be had.
  const ownPlaceOnly = anchorIsStyleOnly(visualPolicy(guide.content.profile));
  const rejectedSets = new Map<string, RejectedSet>();
  const missing = new Map<string, string>();
  const unused = new Map<string, Uint8Array>();
  const mockPictures = new Set<string>();
  const failedQa = (reasons: readonly string[]) => `failed the asset QA (${reasons.slice(0, 6).join('; ') || 'no reason was recorded'})`;
  const approved = <T extends { status: string }>(row: T | null) => (row?.status === 'APPROVED' ? row : null);
  await timed('cast', async () => {
    for (const { path, need } of wanted) {
      signal?.throwIfAborted();
      const n = needs.get(`${need.kind}:${need.key}`);
      const where = { channelId_key: { channelId, key: need.key } };
      const failed0 = cap.failures().length;
      // An approved picture an earlier run's look judge marked with a drawing defect was drawn again by the library: say so.
      const told = <T>(r: Ensured<T>): Ensured<T> => {
        const seen = (r.qa?.reviewNotes ?? []).filter((x) => x.startsWith(SEEN_ON_SCREEN)).map((x) => x.slice(SEEN_ON_SCREEN.length));
        if (seen.length) notes.push(`${need.kind} ${need.key}: ${r.created ? 'drawn again' : 'kept as it was (no new picture passed its QA)'} for the drawing defect the look judge saw (${seen.join('; ')})`);
        return r;
      };
      try {
        let asset: string | null = null;
        let status = 'MISSING';
        let qa: unknown = null;
        // The way a pose's check says the person faces (KI-982).
        let faces: Faces | null = null;
        if (need.kind === 'set') {
          // Where the anchors are style only, a set an earlier run left rejected is painted again, told why (bounded);
          // still rejected, its shot fails below. On any other channel ensureSetAgain is ensureSet.
          const item = n?.kind === 'set' ? (await lib.ensureSetAgain(n.spec)).item : approved(await db.castSet.findUnique({ where }));
          if (item) ({ asset, status } = { asset: item.imageAssetId, status: item.status });
          if (item?.status === 'REJECTED') {
            const qa = item.qa as { attempts?: unknown[] } | null;
            rejectedSets.set(need.key, { attempts: qa?.attempts?.length ?? 0, reasons: rejectionReasons(item.qa) });
          }
        } else if (need.kind === 'character') {
          const item = n?.kind === 'character' ? told(await lib.ensureCharacter(n.spec)).item : approved(await db.castCharacter.findUnique({ where }));
          if (item) {
            characters.set(need.key, item.id);
            ({ asset, status } = { asset: item.baseAssetId, status: item.status });
          }
        } else if (need.kind === 'prop') {
          const item = n?.kind === 'prop' ? told(await lib.ensureProp(n.spec)).item : approved(await db.castProp.findUnique({ where }));
          if (item) ({ asset, status, qa } = { asset: item.spriteAssetId, status: item.status, qa: item.qa });
        } else if (need.kind === 'pose') {
          const [character, pose] = need.key.split('/') as [string, string];
          const id = characters.get(character);
          // The pose as its scene asked for it (what the person is doing), painted from the character's base drawing.
          const asked = n?.kind === 'pose' && n.description ? { description: n.description } : {};
          if (id) ({ asset, status, faces } = await lib.ensurePose(id, pose, asked).then((r) => ({ asset: told(r).item.spriteAssetId, status: r.item.status, faces: facesOf(r.item.qa) })));
        }
        const entry: LookBenchResult['cast'][number] = { kind: need.kind, key: need.key, status };
        // A vision check that failed (a provider error) leaves its picture DRAFT, unchecked: say so.
        const checkFailed = cap.failures().slice(failed0).filter((f) => f.slot === 'ai').at(-1);
        if (checkFailed && status === 'DRAFT') notes.push(`${need.kind} ${need.key}: DRAFT, its vision check failed (${checkFailed.message})`);
        // Where a shot must be shown in its own place, a set that was not checked (DRAFT) is not used as passed.
        const uncheckedSet = need.kind === 'set' && ownPlaceOnly && !!asset && status !== 'APPROVED' && status !== 'REJECTED';
        if (!asset) missing.set(`${need.kind}:${need.key}`, 'not an approved library item and not requested');
        else if (status === 'REJECTED') missing.set(`${need.kind}:${need.key}`, failedQa(rejectionReasons(qa)));
        if (uncheckedSet && asset) {
          missing.set(`set:${need.key}`, 'its picture was not checked by the asset QA (the check was not made, or did not say whether it shows the right place)');
          notes.push(`set ${need.key}: ${status}, not checked for the place it shows, so it is not used (the next run checks it again)`);
          unused.set(path, await bytesOf(asset));
          entry.file = `not-used/${path}`;
        } else if (asset && status !== 'REJECTED') {
          const bytes = await bytesOf(asset);
          if (!providers.image.info.mock && (await db.mediaAsset.findUnique({ where: { id: asset }, select: { isMock: true } }))?.isMock) mockPictures.add(path);
          // A drawing on the move heads the way the stage walks it (KI-858).
          files.set(path, (await headedRight(path, bytes, faces)) ?? bytes);
          sheet.push({ kind: need.kind, key: need.key, bytes });
          entry.file = `public/${path}`;
        } else if (asset) {
          // What failed its QA, for review (never on the stage).
          rejected.set(path, await bytesOf(asset));
          entry.file = `rejected/${path}`;
        }
        castOut.push(entry);
      } catch (err) {
        // An unpriced image model is not caught: nothing could be painted with it (the run fails, saying why). Nor is an
        // account with no credit left (KI-967) or a refused key (KI-969): every picture after it would be bought and
        // lost.
        if (stopsTheJob(err, providers) || !(err instanceof CastRejectedError || err instanceof CastBudgetError || err instanceof CastPresenterError || err instanceof ProviderError)) throw err;
        // A call that failed (a provider error) is FAILED, as the anchors' are; REJECTED is only what failed its QA.
        const status = err instanceof CastBudgetError ? 'OVER_BUDGET' : err instanceof CastPresenterError ? 'REFUSED' : err instanceof ProviderError ? 'FAILED' : 'REJECTED';
        if (need.kind === 'set' && err instanceof CastRejectedError) rejectedSets.set(need.key, { attempts: 0, reasons: err.reasons });
        const why = err instanceof CastBudgetError ? `over the run's cap of $${max}` : err instanceof ProviderError ? `the provider failed (${err.message})` : err instanceof CastRejectedError ? failedQa(err.reasons) : err.message;
        missing.set(`${need.kind}:${need.key}`, why);
        castOut.push({ kind: need.kind, key: need.key, status });
        notes.push(err instanceof CastBudgetError ? `${need.kind} ${need.key}: OVER_BUDGET, not painted (the run's cap of $${max} would be passed)` : err instanceof ProviderError ? `${need.kind} ${need.key}: FAILED (${err.message})` : `${need.kind} ${need.key}: ${err.message}`);
      }
    }
  });
  report();
  // Vision checks the cap refused (anchors and cast): the pictures they were for are DRAFT, unchecked.
  const unchecked = cap.refused().filter((r) => r.slot === 'ai');
  if (unchecked.length) {
    const why = unchecked.some((r) => r.usd === null)
      ? 'a check has no price, so it cannot be kept under the cap'
      : `OVER_BUDGET: the run's cap of $${max} would be passed (about $${roundUsd(Math.max(...unchecked.map((r) => r.usd ?? 0)))} a check${o.qaModel ? '' : ', estimated at the dearest listed rates while no QA model is set'})`;
    notes.push(`${unchecked.length} vision check(s) of the anchors and cast were not made, so the pictures they were for are DRAFT: ${why}`);
  }
  for (const [dir, map] of [['public', files], ['rejected', rejected], ['not-used', unused]] as const) {
    for (const [path, bytes] of map) {
      await mkdir(join(o.outDir, dir, path, '..'), { recursive: true });
      await writeFile(join(o.outDir, dir, path), bytes);
    }
  }
  if (sheet.length) await writeFile(join(o.outDir, 'contact-sheet.png'), await contactSheet(sheet));
  if (o.until === 'cast') {
    notes.push('stopped after the cast (until: cast): nothing was rendered or judged');
    timings.total = Date.now() - started;
    return {
      outDir: o.outDir,
      scenes: [],
      judged: false,
      ok: false,
      notes,
      spentUsd: roundUsd(cap.spent()),
      cast: castOut,
      profile,
      channel: bench.channel.slug,
      guideVersion: guide.version,
      threshold: lookThresholdOf(guide.content, o.threshold),
      maxCostUsd: max,
      anchors,
      mock: { image: providers.image.info.mock, ai: providers.ai.info.mock, storage: providers.storage.info.mock },
      timings,
    };
  }

  // The scenes as a render builds them: the sets' own light and surfaces, then the one build a production render uses
  // (a set for every scene, the sprites the run has, props settled on a surface, actors framed, something moving).
  // The set anchor is a scene's last-resort set only where it is one of the channel's own places (History & Economics);
  // where the anchors are style only it is another story's place and never stands in.
  const setAnchor = anchorIsStyleOnly(visualPolicy(guide.content.profile)) ? null : (await loadAnchors(db, providers.storage, guide.content.visualStyle.anchors)).set;
  const anchorPath = setAnchor ? ANCHOR_SET_PATH : null;
  if (setAnchor) {
    await mkdir(join(o.outDir, 'public', ANCHOR_SET_PATH, '..'), { recursive: true });
    await writeFile(join(o.outDir, 'public', ANCHOR_SET_PATH), setAnchor.bytes);
  }
  const look = renderLookOf(guide.content);
  const has = (path: string) => files.has(path) || (anchorPath !== null && path === anchorPath);
  // Each sprite's own shape: the framing of the actors reckons a pose's width from its picture (arms flung wide), never a standing figure's.
  const aspects = new Map<string, number>();
  for (const [path, bytes] of files) {
    if (needOfPath(path)?.kind === 'set') continue;
    const meta = await sharp(bytes).metadata().catch(() => null);
    if (meta?.width && meta.height) aspects.set(path, meta.width / meta.height);
  }
  // One head size per person whatever the pose (STAGE-1): each pose drawn at its share of the actor's height, as a render draws it.
  // A drawing off its person's model is left out where another of theirs in its shot can stand in (KI-796): seated or
  // low by its key's words (a drawing of someone seated is never the one a person's drawings are sized against).
  const lowDrawn = (sprite: string) => SEATED_POSE.test(/\/([^/]+)\.png$/.exec(sprite)?.[1] ?? '');
  const { scales, heads, offModel, references } = await measurePoses(files.keys(), async (path) => files.get(path) ?? null, { low: lowDrawn });
  const build = (light: ReadonlyMap<string, Ambient | null>, rests: ReadonlyMap<string, SetSurfaces | null>, feet?: ReadonlyMap<string, string | null>) =>
    buildScenes({ planned: planned.scenes, has, anchorPath, ambient: light, ...(feet ? { feet } : {}), surfaces: surfacesFor(rests, stagingRules(guide.content.profile)), maxHold: guide.content.pacing.maxStaticHoldMs, motion: look.style.motion ?? 'cartoon', spriteAspect: (path) => aspects.get(path) ?? null, poseScale: (path) => scales.get(path), poseHead: (path) => heads.get(path), ...(offModel.size ? { offModel: (path: string) => offModel.has(path) } : {}), ...(references.size ? { poseReference: (path: string) => references.get(basePathOf(path) ?? '') } : {}), ...(cartoonWithoutGuide(visualPolicy(guide.content.profile)) ? { maxPropHeight: MAX_PROP_HEIGHT, large: { sprites: largeSprites(plan), maxHeight: MAX_LARGE_PROP_HEIGHT }, places: placesOf(plan) } : {}) });
  // Never blank: a scene with no set at all or a MOCK placeholder in a real run, and (where the anchors are style only)
  // a shot whose own set or insert-card object could not be had, stop the run here, before anything is rendered, with
  // every reason (the cast and what was rejected stay in the run's files). A mock run carries on (its pictures are
  // placeholders anyway) and says so. Checked on a first build, before the sets' surfaces are read: what a shot is
  // shown in does not depend on where its objects rest, and a run that stops pays for no surfaces call.
  const unshowable = unshowableShots({ planned: planned.scenes, built: build(new Map(), new Map()), ownPlaceOnly, rejectedSets, missing, mockPictures });
  if (unshowable.length) {
    const failure = new NeverBlankError(unshowable);
    if (!providers.image.info.mock) {
      notes.push(failure.message);
      throw failure;
    }
    notes.push(...unshowable.map((u) => `${u.shotKey ?? u.id}: in a run that is not a mock this shot would fail and nothing would be rendered: ${u.why}`));
  }
  const ambient = new Map<string, Ambient | null>();
  const feet = new Map<string, string | null>();
  const surfaces = new Map<string, SetSurfaces | null>();
  await timed('surfaces', async () => {
    // The cut-out cartoon also maps the large vehicles painted in a set (STAGE-1b), as the render does.
    const keepClear = cartoonWithoutGuide(visualPolicy(guide.content.profile));
    const system = (keepClear ? surfacesClearSystemPrompt : surfacesSystemPrompt)(visualPolicy(guide.content.profile));
    for (const [path, bytes] of [...files, ...(setAnchor ? [[ANCHOR_SET_PATH, setAnchor.bytes] as const] : [])]) {
      const key = path === ANCHOR_SET_PATH ? null : needOfPath(path)?.kind === 'set' ? needOfPath(path)!.key : undefined;
      if (key === undefined) continue;
      signal?.throwIfAborted();
      ambient.set(path, await ambientOf(bytes).catch(() => null));
      // Whether its picture's foot is plain, as the render reads it (KI-783).
      feet.set(path, await footOf(bytes).catch(() => null));
      // Where objects can rest in the set: kept on the set once read (one vision call per set picture, ever: a set
      // painted again is read again, KI-788), under the cap.
      const row = key ? await db.castSet.findUnique({ where: { channelId_key: { channelId, key } }, select: { id: true, surfaces: true, imageAsset: { select: { storageKey: true } } } }) : null;
      const from = row?.imageAsset.storageKey;
      const stored = storedSurfaces(row?.surfaces, keepClear, from);
      if (stored) {
        surfaces.set(path, stored);
        continue;
      }
      surfaces.set(path, null);
      if (providers.ai.info.mock) continue;
      const usd = qaUsd(providers.ai.info, o.qaModel, qaCallTokens(1, system.length + 400));
      if (!(await cap.budget('ai', usd))) {
        notes.push(`${path}: its surfaces were not read (${usd === null ? 'the call has no price' : `over the bench ceiling of $${max}`}): objects rest on its floor line`);
        continue;
      }
      try {
        const image = await forVision(bytes, 1024);
        const r = await cap.call(
          'ai',
          'generateObject',
          () =>
            providers.ai.generateObject({
              task: SURFACES_TASK,
              schema: SurfacesOutput,
              schemaName: 'SetSurfaces',
              system,
              messages: [{ role: 'user', content: 'Map the surfaces of this background.', images: [{ mimeType: 'image/png' as const, data: image, label: 'BACKGROUND' }] }],
              effort: 'low',
              maxTokens: SURFACES_MAX_TOKENS,
              ...(o.qaModel ? { model: o.qaModel } : {}),
              ...(signal ? { signal } : {}),
            }),
          { request: { task: SURFACES_TASK, path, promptVersion: keepClear ? SURFACES_CLEAR_PROMPT_VERSION : SURFACES_PROMPT_VERSION }, summarize: (x) => ({ surfaces: x.object.surfaces.length, keepClear: x.object.keepClear?.length ?? null, stand: x.object.stand === undefined ? null : x.object.stand ? x.object.stand.person : 'none', floors: x.object.floors?.length ?? null, solids: x.object.solids?.length ?? null }) },
        );
        const clean = cleanSurfaces(keepClear ? { ...r.object, keepClear: r.object.keepClear ?? [], stand: r.object.stand ?? null, floors: r.object.floors ?? [], solids: r.object.solids ?? [] } : r.object);
        surfaces.set(path, clean);
        if (row) await db.castSet.update({ where: { id: row.id }, data: { surfaces: { ...clean, from } as unknown as Prisma.InputJsonValue } });
      } catch (err) {
        // Surfaces are an aid: unknown, objects rest on the floor line.
        if (!(err instanceof ProviderError)) throw err;
        notes.push(`${path}: its surfaces could not be read (${err.message}): objects rest on its floor line`);
      }
    }
  });
  const built = build(ambient, surfaces, feet);
  notes.push(...built.notes);
  // The prop precheck: what would have hung in mid-air over a place, or been too large, and what was done about it.
  notes.push(...built.caught.flatMap((c) => c.notes.map((n) => `${c.shotKey ?? c.id}: ${n}`)));
  const assembled = assembleSpec({ scenes: built.final, shots: fixture.shots, words: fixture.words, title: fixture.title, width: o.width ?? 1280, height: o.height ?? 720, titleMs: 1000, ...look });
  const staging = stagingOf(built);
  await writeFile(join(o.outDir, 'spec.json'), JSON.stringify(assembled.spec, null, 2));
  await writeFile(join(o.outDir, 'staging.json'), JSON.stringify(staging, null, 2));
  const video = join(o.outDir, 'silent.mp4');
  signal?.throwIfAborted();
  await timed('render', () => renderVideo(assembled.spec, { outFile: video, publicDir: join(o.outDir, 'public'), ...(o.concurrency ? { concurrency: o.concurrency } : {}), ...(o.browserExecutable ? { browserExecutable: o.browserExecutable } : {}), ...(signal ? { signal } : {}) }));

  // The look judge, asked as a new story's render asks it (KI-982).
  const threshold = lookThresholdOf(guide.content, o.threshold);
  const scenes: LookScene[] = assembled.spec.scenes
    .filter((s) => s.id !== 'title')
    .map((s) => ({ id: s.id, shotKey: s.shotKey ?? null, startMs: s.startMs, endMs: s.endMs, brief: fixture.shots.find((x) => x.key === s.shotKey)?.spec.description ?? '', light: gradedLight(s, fixture.shots.find((x) => x.key === s.shotKey)), cast: sceneCast(guide.content, s), ...heardAndShown(guide.content, fixture.shots.find((x) => x.key === s.shotKey), fixture.words, true) }));
  const frames = await timed('frames', () => sampleFrames(video, scenes, join(o.outDir, 'frames'), signal));
  const scores: LookSceneScore[] = [];
  const castDefects: (LookCastDefect & { marked: boolean })[] = [];
  let judged = false;
  if (providers.ai.info.mock) notes.push(`the look judge did not run: the AI provider is MOCK${o.mockAiHint ?? ' (BENCH_REAL=1 for a real judge)'}`);
  else {
    // What was held back for the judge is the judge's now.
    cap.release();
    await timed('judge', async () => {
      const anchorId = guide.content.visualStyle.anchors.character;
      const anchor = anchorId ? await forVision(await bytesOf(anchorId)) : null;
      const system = lookSystemPrompt(guide.content, !!anchor, true);
      for (const batch of batches(scenes)) {
        signal?.throwIfAborted();
        const ids = batch.map((b) => b.id).join(', ');
        const images = lookImages(batch, frames, anchor);
        const content = lookPrompt(batch);
        const usd = qaUsd(providers.ai.info, o.qaModel, qaCallTokens(images.length, system.length + content.length));
        if (!(await cap.budget('ai', usd))) {
          notes.push(`${ids}: not judged (${usd === null ? 'the call has no price, so it cannot be kept under the cap' : `over the bench ceiling of $${max}`})`);
          continue;
        }
        try {
          const r = await cap.call(
            'ai',
            'generateObject',
            () =>
              providers.ai.generateObject({
                task: LOOK_TASK,
                schema: lookJudgeSchema(guide.content),
                schemaName: 'LookJudge',
                system,
                cacheSystemPrompt: true,
                messages: [{ role: 'user', content, images }],
                effort: 'low',
                maxTokens: 6000,
                ...(o.qaModel ? { model: o.qaModel } : {}),
                ...(signal ? { signal } : {}),
              }),
            { request: { task: LOOK_TASK, scenes: batch.map((b) => b.id), images: images.length, promptVersion: lookPromptVersion(guide.content, true) }, summarize: (x) => x.object },
          );
          judged = true;
          for (const s of batch) {
            const answer = r.object.scenes.find((a) => a.id === s.id);
            const score = scoreOf(s, answer, threshold);
            if (score) scores.push(score);
            else notes.push(`${s.id}: the judge gave no score`);
            // A drawing defect of a cast picture is nothing a staging can fix: its item is marked, and the next run
            // (which reuses the approved cast) draws that one picture again, told the defect.
            const seen = castDefectsOf(s, answer);
            notes.push(...seen.notes);
            for (const d of seen.defects) {
              const marked = await lib.markDefect(d, [d.defect]);
              castDefects.push({ ...d, marked });
              notes.push(castDefectNote(d, marked ? 'marked' : 'notLibrary'));
            }
          }
        } catch (err) {
          if (!(err instanceof ProviderError)) throw err;
          notes.push(`${ids}: not judged (${err.message})`);
        }
      }
      // A stop that landed in the last batch is a stop, not a finished run.
      signal?.throwIfAborted();
    });
  }
  timings.total = Date.now() - started;
  const result: LookBenchResult = {
    outDir: o.outDir,
    scenes: scores,
    judged,
    ok: judged && scores.length === scenes.length && scores.every((s) => s.ok),
    notes,
    spentUsd: roundUsd(cap.spent()),
    cast: castOut,
    profile,
    channel: bench.channel.slug,
    guideVersion: guide.version,
    threshold,
    maxCostUsd: max,
    anchors,
    mock: { image: providers.image.info.mock, ai: providers.ai.info.mock, storage: providers.storage.info.mock },
    timings,
    staging,
    castDefects,
  };
  await writeFile(join(o.outDir, 'scores.json'), JSON.stringify({ ...result, threshold, channel: bench.channel.slug, guideVersion: guide.version, plan }, null, 2));
  return result;
}

/** One staged shot as the run rendered it: who is on stage in which poses, what is on the picture and where each object sits. */
export interface BenchStaging {
  shot: string;
  /** choreography: the fixture's direction; fallback: the simple staging. */
  source: string;
  /** The set's cast key, "insert card" (an object on a sunburst), or null: none (never in a run that is not a mock). */
  set: string | null;
  /** Each person: who, the poses they are shown in (in order, from the one they come on in unless it is their base drawing), where they stand and how many hops. */
  actors: { character: string; poses: string[]; x: number; hops: number }[];
  /** Each object, its height as a share of the frame, and where its centre comes to rest. */
  props: { prop: string; height: number; x: number; y: number; placement: string }[];
  pops: string[];
  shapes: string[];
  notes: string[];
}

function stagingOf(built: ReturnType<typeof buildScenes>): BenchStaging[] {
  return built.final.flatMap((s) => {
    const p = s.template === 'stage' ? RenderStageParams.safeParse(s.params) : null;
    if (!p?.success) return [];
    const report = built.reports.find((r) => r.id === s.id);
    const key = (path: string) => needOfPath(path)?.key ?? path;
    return [
      {
        shot: s.shotKey ?? s.id,
        source: report?.source ?? 'unknown',
        set: p.data.set.background ? key(p.data.set.background) : p.data.set.pattern === 'sunburst' && p.data.props.length ? 'insert card' : null,
        // The drawings each person is shown in, in order: the pose they come on in unless it is their base drawing (KI-761:
        // a first pose on their first word is the one they come on in), then each change; a drawing started again where
        // they turn round (KI-740) is no change.
        actors: p.data.actors.map((a) => {
          const who = personOf(a);
          const shown = a.poses.filter((x, i) => (i === 0 ? who === null || x.sprite !== spritePath.base(who) : x.sprite !== a.poses[i - 1]!.sprite));
          return { character: who ?? key(a.poses[0]!.sprite), poses: shown.map((x) => key(x.sprite).split('/')[1] ?? key(x.sprite)), x: a.x, hops: a.hops.length };
        }),
        props: p.data.props.map((x) => ({ prop: key(x.sprite), height: x.height, x: x.keys.at(-1)!.x, y: x.keys.at(-1)!.y, placement: x.placement ?? 'rests' })),
        pops: p.data.pops.map((x) => x.text),
        shapes: p.data.shapes.map((x) => x.kind),
        notes: report?.notes ?? [],
      },
    ];
  });
}

/** A guide's content without its anchors, hashed stably (Postgres jsonb does not keep key order). */
export function guideContentHash(content: ChannelStyleGuideContent): string {
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
          )
        : v;
  return createHash('sha256')
    .update(JSON.stringify(stable({ ...content, visualStyle: { ...content.visualStyle, anchors: NO_STYLE_ANCHORS } })))
    .digest('hex');
}

/** The bench channel of a profile: created with the profile's guide (followed when it changes), pinned PAUSED at L0, its anchors (approved files) in place. */
async function benchChannel(db: Database, providers: ProviderSet, bench: BenchProfile, fresh: boolean, notes: string[]): Promise<string> {
  const existing = await db.channel.findUnique({ where: { slug: bench.channel.slug }, select: { id: true, status: true, autonomyLevel: true, internal: true } });
  // Internal: the bench's own channel is never in the owner's lists, pickers or inbox (one made before the column is marked now).
  const channelId = existing?.id ?? (await createChannel(db, { ...bench.channel, guide: bench.guide() }, 'bench', { internal: true })).channelId;
  // It never spends on its own: the scheduler and the idea generation take only ACTIVE channels above L0, the
  // autopilot advances only projects of a channel above L0 (and the bench channel has none).
  if (existing?.status !== 'PAUSED' || existing.autonomyLevel !== 'L0' || !existing.internal) await db.channel.update({ where: { id: channelId }, data: { status: 'PAUSED', autonomyLevel: 'L0', internal: true } });
  // The channel's guide changed since the bench channel was made: the bench follows it (a new version keeping the
  // bench's anchors), and the cast is drawn again under it, so a run judges the look the channel has now.
  if (existing && bench.followsGuide) {
    const wanted = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(bench.guide()));
    const current = await getEffectiveGuide(db, channelId);
    if (guideContentHash(current.content) !== guideContentHash(wanted)) {
      const g = await setGuideContent(db, channelId, wanted, 'bench', `the ${bench.channel.name} bench follows its channel's guide, which changed`);
      await retireCast(db, channelId);
      notes.push(`the channel's guide changed since the bench channel's v${current.version}: the bench follows it (v${g.version}, its anchors kept) and draws the cast again`);
    }
  }
  if (bench.anchors.from === 'files') {
    // The anchors' bytes are put again every run (MOCK storage forgets them between processes).
    const ids: Record<AnchorRole, string> = { character: '', set: '' };
    for (const role of ['character', 'set'] as const) {
      const bytes = new Uint8Array(await readFile(bench.anchors.files[role]));
      const asset = await importStyleAnchor(db, providers.storage, channelId, bytes, role);
      await providers.storage.put(asset.storageKey, bytes, { contentType: asset.mimeType });
      ids[role] = asset.id;
    }
    const anchors = (await getEffectiveGuide(db, channelId)).content.visualStyle.anchors;
    if (anchors.character !== ids.character || anchors.set !== ids.set) await setStyleAnchors(db, channelId, ids, 'bench');
  }
  // With MOCK storage the library's pictures of an earlier run are gone: everything is drawn again (as `fresh` asks).
  if (providers.storage.info.mock || fresh) await retireCast(db, channelId);
  return channelId;
}

async function retireCast(db: Database, channelId: string): Promise<void> {
  for (const t of [db.castCharacter, db.castProp, db.castSet] as const) await (t as typeof db.castProp).updateMany({ where: { channelId }, data: { status: 'RETIRED' } });
}

const ANCHOR_FILE: Record<AnchorRole, string> = { character: 'anchor-character.png', set: 'anchor-set.png' };

/** The approved anchors a guide names (the profile's anchor files), each saved beside the run's files for review. */
async function approvedAnchors(db: Database, providers: ProviderSet, channelId: string, outDir: string): Promise<Record<AnchorRole, BenchAnchor>> {
  const loaded = await loadAnchors(db, providers.storage, (await getEffectiveGuide(db, channelId)).content.visualStyle.anchors);
  const of = async (role: AnchorRole): Promise<BenchAnchor> => {
    const have = loaded[role];
    if (!have) return { source: 'none', status: 'NONE', assetId: null, file: null, costUsd: null, reasons: loaded.problems.filter((p) => p.includes(` ${role} `)) };
    await writeFile(join(outDir, ANCHOR_FILE[role]), await asPng(have.bytes));
    return { source: 'approved', status: 'APPROVED', assetId: have.assetId, file: ANCHOR_FILE[role], costUsd: null, reasons: [] };
  };
  return { character: await of('character'), set: await of('set') };
}

/** A candidate this run painted but did not use (REJECTED, or DRAFT: unchecked), for review. */
const NOT_USED_FILE: Record<AnchorRole, string> = { character: 'anchor-character-not-used.png', set: 'anchor-set-not-used.png' };
const asPng = async (bytes: Uint8Array) => (sniffImage(bytes)?.mimeType === 'image/png' ? bytes : new Uint8Array(await sharp(bytes).png().toBuffer()));

/** What an earlier run recorded on an anchor it set (its QA status, its prompt): none on an anchor the bench did not paint. */
async function candidateOf(db: Database, assetId: string): Promise<{ status?: string; prompt?: string } | null> {
  const meta = (await db.mediaAsset.findUnique({ where: { id: assetId }, select: { metadata: true } }))?.metadata as { candidate?: { status?: string; prompt?: string } } | null;
  return meta?.candidate ?? null;
}

/**
 * Style-anchor candidates for a bench channel without approved anchors (`anchorSource: 'candidates'`).
 *
 * An anchor an earlier run set is reused while its picture can be read, it
 * passed its vision check (APPROVED), and the run is not fresh. Otherwise a
 * new candidate is painted from the style pack alone (no reference) and
 * checked by the asset QA; only an APPROVED one is imported into the bench
 * channel's library and set. A candidate that is REJECTED or DRAFT (its
 * vision check could not be made) is saved for review and never anchors
 * anything, and one that is OVER_BUDGET or FAILED (a provider error, a
 * server stop among them) is not painted. Either way the role keeps the
 * anchor it had when that one is readable and checked, else it has none (an
 * anchor that was never checked is never used). The candidates are painted
 * and checked before the cast, so their checks come first under the cap.
 *
 * Only anchors that changed make a new guide version, and only then is the
 * cast retired to be drawn again with them. Nothing touches another channel.
 */
async function anchorCandidates(a: {
  db: Database;
  providers: ProviderSet;
  channelId: string;
  cap: BenchCap;
  deps: CastLibraryDeps;
  candidates: Record<AnchorRole, AnchorCandidateSpec>;
  fresh: boolean;
  nonce: string;
  outDir: string;
  notes: string[];
}): Promise<Record<AnchorRole, BenchAnchor>> {
  const { db, providers, channelId, cap } = a;
  const guide = await getEffectiveGuide(db, channelId);
  const current = guide.content.visualStyle.anchors;
  const loaded = await loadAnchors(db, providers.storage, current);
  const lib = await CastLibrary.forChannel(a.deps, channelId);
  const out = {} as Record<AnchorRole, BenchAnchor>;
  const next: Record<AnchorRole, string | null> = { character: current.character, set: current.set };
  for (const role of ['character', 'set'] as const) {
    a.deps.signal?.throwIfAborted();
    const have = loaded[role];
    const meta = have ? await candidateOf(db, have.assetId) : null;
    // A readable anchor that passed its vision check (one the bench did not paint has no record: the channel's own).
    const good = have && (meta?.status ?? 'APPROVED') === 'APPROVED' ? have : null;
    const reusedAs = (costUsd: number): BenchAnchor => ({ source: 'reused', status: 'APPROVED', assetId: good!.assetId, file: ANCHOR_FILE[role], costUsd, reasons: [], ...(meta?.prompt ? { prompt: meta.prompt } : {}) });
    if (good && !a.fresh) {
      await writeFile(join(a.outDir, ANCHOR_FILE[role]), await asPng(good.bytes));
      out[role] = reusedAs(0);
      continue;
    }
    if (current[role] && !have) a.notes.push(`anchor candidate ${role}: the one set before cannot be read (${loaded.problems.find((p) => p.includes(` ${role} `)) ?? 'missing'}): painted again`);
    else if (have && !good) a.notes.push(`anchor candidate ${role}: the one set before was never checked (${meta?.status ?? 'unknown'}): painted again, never used unchecked`);
    const spent0 = cap.spent();
    const refused0 = cap.refused().length;
    const failed0 = cap.failures().length;
    let tried: NonNullable<BenchAnchor['candidate']>;
    try {
      const c = await lib.paintAnchorCandidate(a.candidates[role], { nonce: a.nonce });
      if (c.status === 'APPROVED') {
        const asset = await importStyleAnchor(db, providers.storage, channelId, c.bytes, role);
        // Put again (an identical picture imported earlier may be gone from MOCK storage); marked MOCK when it is a placeholder.
        await providers.storage.put(asset.storageKey, c.bytes, { contentType: asset.mimeType });
        const candidate = { status: c.status, run: a.nonce, prompt: c.prompt.prompt, qa: c.qa.status };
        await db.mediaAsset.update({ where: { id: asset.id }, data: { isMock: c.mock, metadata: { ...((asset.metadata as Record<string, unknown> | null) ?? {}), candidate } as Prisma.InputJsonValue } });
        if (c.providerCallId) await db.providerCall.updateMany({ where: { id: c.providerCallId, outputAssetId: null }, data: { outputAssetId: asset.id } });
        await writeFile(join(a.outDir, ANCHOR_FILE[role]), await asPng(c.bytes));
        next[role] = asset.id;
        out[role] = { source: 'painted', status: 'APPROVED', assetId: asset.id, file: ANCHOR_FILE[role], costUsd: roundUsd(cap.spent() - spent0), reasons: [], prompt: c.prompt.prompt };
        continue;
      }
      // REJECTED by its QA, or DRAFT (no vision check could be made): saved for review, never an anchor.
      await writeFile(join(a.outDir, NOT_USED_FILE[role]), await asPng(c.bytes));
      const reasons = c.status === 'REJECTED' ? [...new Set(c.qa.attempts.flatMap((x) => x.reasons))] : [uncheckedWhy(cap, refused0, failed0)];
      tried = { status: c.status, file: NOT_USED_FILE[role], reasons, prompt: c.prompt.prompt };
    } catch (err) {
      if (stopsTheJob(err, providers) || !(err instanceof CastBudgetError || err instanceof CastPresenterError || err instanceof ProviderError)) throw err;
      tried = err instanceof CastBudgetError ? { status: 'OVER_BUDGET', file: null, reasons: ["not painted: the run's cap would be passed"] } : { status: 'FAILED', file: null, reasons: [err.message] };
    }
    const costUsd = roundUsd(cap.spent() - spent0);
    const what = tried.status === 'REJECTED' ? `REJECTED by its QA (${tried.reasons.slice(0, 3).join('; ') || 'no reason given'})` : tried.status === 'DRAFT' ? `DRAFT, ${tried.reasons[0]}` : `${tried.status} (${tried.reasons[0]})`;
    if (good) {
      // The new candidate is not used: the anchor that was set stays, and so does everything drawn with it.
      await writeFile(join(a.outDir, ANCHOR_FILE[role]), await asPng(good.bytes));
      out[role] = { ...reusedAs(costUsd), candidate: tried };
      a.notes.push(`anchor candidate ${role}: ${what}: not used, the ${role} anchor set before is kept`);
    } else {
      next[role] = null;
      out[role] = { source: 'none', status: 'NONE', assetId: null, file: null, costUsd, reasons: tried.reasons, candidate: tried };
      a.notes.push(`anchor candidate ${role}: ${what}: not used, the cast is drawn without a ${role} anchor`);
    }
  }
  // Only anchors that changed make a new guide version, and only then is the cast drawn again (with them): a
  // candidate that keeps failing leaves the guide and the cast as they were, so runs stay comparable.
  a.deps.signal?.throwIfAborted();
  if (next.character !== current.character || next.set !== current.set) {
    await setStyleAnchors(db, channelId, next, 'bench');
    await retireCast(db, channelId);
  }
  return out;
}

/** Why a candidate's vision check was not made (it is DRAFT): the cap refused it (over the cap, or no price), or the call failed. */
function uncheckedWhy(cap: BenchCap, refused0: number, failed0: number): string {
  const refused = cap.refused().slice(refused0).filter((r) => r.slot === 'ai');
  const failed = cap.failures().slice(failed0).filter((f) => f.slot === 'ai');
  if (refused.some((r) => r.usd === null)) return 'its vision check has no price, so it was not made';
  if (refused.length) return "its vision check was not made: the run's cap would be passed";
  if (failed.length) return `its vision check failed (${failed.at(-1)!.message})`;
  return 'its vision check could not be made';
}
