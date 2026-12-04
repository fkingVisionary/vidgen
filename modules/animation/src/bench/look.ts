import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sayWhatGuide } from '@docengine/channel';
import { RenderStageParams, historyEconomicsGuide, roundUsd, type CreateChannelInput, type LookSceneScore } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ProviderError, sniffImage, type ProviderSet } from '@docengine/providers';
import { renderVideo } from '@docengine/render';
import sharp from 'sharp';
import { importStyleAnchor, loadAnchors } from '../cast/anchors.ts';
import { forVision } from '../cast/qa.ts';
import { CastBudgetError, CastLibrary, CastPresenterError, CastRejectedError, qaCallTokens, qaUsd, type AnchorCandidateSpec, type CastLibraryDeps } from '../cast/service.ts';
import { HISTORY_ECONOMICS_ANCHOR_FILES } from '../channel/seed.ts';
import { createChannel, getEffectiveGuide, setStyleAnchors } from '../channel/service.ts';
import { libraryCaller, type CallProvider } from '../ledger.ts';
import { contactSheet, derivedCastPlan, type SheetItem } from '../stage/direction.ts';
import { castIndex } from '../stage/inputs.ts';
import { LOOK_PROMPT_VERSION, LOOK_TASK, LookJudgeOutput, batches, lookImages, lookPrompt, lookSystemPrompt, lookThresholdOf, sampleFrames, scoreOf, type LookScene } from '../stage/look.ts';
import { ensureMotion, finalizeStage, spritesOf } from '../stage/motion.ts';
import { planScenes } from '../stage/plan.ts';
import { assembleSpec, type SpecScene } from '../stage/spec.ts';
import { needOfPath, type CastNeed } from '../stage/types.ts';
import { visualPolicy } from '../visual-policy.ts';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_ANCHOR_CANDIDATES, SAY_WHAT_FIXTURE, type BenchFixture } from './fixtures.ts';

export { BENCH_SHOTS, BENCH_SUBJECTS, BENCH_WORDS, SAY_WHAT_ANCHOR_CANDIDATES, SAY_WHAT_BENCH_SHOTS, SAY_WHAT_BENCH_SUBJECTS, SAY_WHAT_BENCH_WORDS, type BenchFixture } from './fixtures.ts';

/**
 * The look benchmark (Revision 2, Q6): a fixed 20-second fixture of one
 * channel's look (a profile: History & Economics' Tulip Mania, or Say What?'s
 * Dancing Plague) — an opener with a fictional figure and a group (split into
 * single people), a legend shot, a "no people" shot at night, an unsourced
 * document and a dusk scene — planned with the art director's derived plan
 * and the simple staging (no choreographer: the fixture is fixed), its cast
 * ensured through the bench channel's library (style anchors, asset QA),
 * rendered silent, and judged by the look judge. Frames, the contact sheet,
 * the video and scores.json land in `outDir`.
 *
 * Each profile has its own bench channel, never the production one, and it
 * never spends on its own (pinned PAUSED at L0, with no projects). History &
 * Economics uses its approved anchor files. Say What? has no approved anchors
 * yet: the bench paints anchor candidates (a figure on white, an environment)
 * before the cast, sets them on its own channel and casts with them; they are
 * reused by later runs unless `fresh`, and saved as anchor-character.png and
 * anchor-set.png for review.
 *
 * Every paid call (anchor candidates, cast pictures, vision checks, the look
 * judge) goes through the provider_calls ledger under one cap per run: its
 * estimate is checked before it is made (a call without a price never is),
 * and the ledger's recorded cost counts instead when it is higher.
 *
 * Real providers only in production (the API's trigger) or when the CLI runs
 * with BENCH_REAL=1, never in tests or CI; the integration tests run it with
 * MOCK images and a scripted AI.
 */

/** The bench's own channel (never the production one): the history-economics guide and its approved anchors. */
export const BENCH_CHANNEL = 'look-bench';
/** The Say What? bench channel (never the production say-what channel): the channel's guide v1 and the anchor candidates the bench paints. */
export const SAY_WHAT_BENCH_CHANNEL = 'look-bench-say-what';

export const LOOK_BENCH_PROFILES = ['history-economics', 'say-what'] as const;
export type LookBenchProfile = (typeof LOOK_BENCH_PROFILES)[number];

type AnchorRole = 'character' | 'set';

interface BenchProfile {
  channel: { slug: string; name: string; niche: string };
  /** The guide the bench channel is created with (its version 1). */
  guide: () => CreateChannelInput['guide'];
  /** Where the anchors come from: the channel's approved files, or candidates the bench paints. */
  anchors: { from: 'files'; files: Readonly<Record<AnchorRole, string>> } | { from: 'candidates'; candidates: typeof SAY_WHAT_ANCHOR_CANDIDATES };
  fixture: BenchFixture;
}

export const LOOK_BENCH: Readonly<Record<LookBenchProfile, BenchProfile>> = {
  'history-economics': {
    channel: { slug: BENCH_CHANNEL, name: 'Look benchmark', niche: 'The look benchmark fixture (not a production channel)' },
    guide: () => historyEconomicsGuide(new Date().toISOString()),
    anchors: { from: 'files', files: HISTORY_ECONOMICS_ANCHOR_FILES },
    fixture: HISTORY_ECONOMICS_FIXTURE,
  },
  'say-what': {
    channel: { slug: SAY_WHAT_BENCH_CHANNEL, name: 'Look benchmark (Say What?)', niche: 'The Say What? look benchmark fixture (not a production channel)' },
    guide: () => sayWhatGuide(),
    anchors: { from: 'candidates', candidates: SAY_WHAT_ANCHOR_CANDIDATES },
    fixture: SAY_WHAT_FIXTURE,
  },
};

export interface LookBenchOptions {
  db: Database;
  providers: ProviderSet;
  outDir: string;
  /** Whose look (default history-economics). */
  profile?: LookBenchProfile;
  /** Retire the bench channel's cast first, so it is drawn again; Say What? also paints new anchor candidates. */
  fresh?: boolean;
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
}

/** Where a run's style anchor came from, and what became of it. */
export interface BenchAnchor {
  /** approved: the channel's approved file; painted: a candidate this run painted; reused: one an earlier run painted; none: no anchor. */
  source: 'approved' | 'painted' | 'reused' | 'none';
  /** The candidate's QA (APPROVED, DRAFT: no vision check could be made, REJECTED), OVER_BUDGET or FAILED when it was not painted. */
  status: string;
  /** The anchor the cast was drawn with (null: none). */
  assetId: string | null;
  /** The picture in outDir (anchor-character.png, anchor-set.png), when the run has one. */
  file: string | null;
  costUsd: number | null;
  /** Why it was rejected or not painted. */
  reasons: string[];
  prompt?: string;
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
}

export async function runLookBench(o: LookBenchOptions): Promise<LookBenchResult> {
  const { db, providers, signal } = o;
  const profile = o.profile ?? 'history-economics';
  const bench = LOOK_BENCH[profile];
  if (!bench) throw new Error(`Unknown look bench profile "${String(profile)}" (one of ${LOOK_BENCH_PROFILES.join(', ')})`);
  const { fixture } = bench;
  const notes: string[] = [];
  const max = o.maxCostUsd ?? 1;
  const cap = runCap(db, providers, max, o.runId ?? null);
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
  const channelId = await timed('channel', () => benchChannel(db, providers, bench, !!o.fresh));
  const deps: CastLibraryDeps = { db, providers, budget: cap.budget, callProvider: cap.call, ...(o.qaModel ? { qaModel: o.qaModel } : {}), ...(signal ? { signal } : {}) };
  const bytesOf = async (assetId: string) => providers.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).storageKey);
  const source = bench.anchors;
  const anchors =
    source.from === 'candidates'
      ? await timed('anchors', () => anchorCandidates({ db, providers, channelId, deps: { ...deps, period: fixture.period }, candidates: source.candidates, fresh: !!o.fresh, nonce: o.runId ?? new Date().toISOString(), outDir: o.outDir, notes }))
      : await approvedAnchors(db, channelId);
  const guide = await getEffectiveGuide(db, channelId);
  const cast = await castIndex(db, channelId);
  const plan = derivedCastPlan({ shots: fixture.shots, subjects: fixture.subjects, cast, period: fixture.period, visual: visualPolicy(guide.content.profile) });
  const planned = planScenes({ shots: fixture.shots, subjects: fixture.subjects, words: fixture.words, guide: guide.content, cast, plan }, []);
  const lib = await CastLibrary.forChannel({ ...deps, period: plan.period }, channelId);

  // The cast: every sprite any scene may show, ensured in order (sets, characters, poses, props); an APPROVED library item is reused as it is.
  const needs = new Map<string, CastNeed>();
  for (const s of planned.scenes) for (const n of [...s.needs, ...(s.fallback?.needs ?? [])]) needs.set(`${n.kind}:${n.key}`, n);
  const paths = new Set<string>();
  for (const s of planned.scenes) if (s.template === 'stage') for (const p of spritesOf(RenderStageParams.parse(s.params))) paths.add(p);
  const order: Record<string, number> = { set: 0, character: 1, pose: 2, prop: 3 };
  const wanted = [...paths].map((path) => ({ path, need: needOfPath(path)! })).filter((x) => x.need).sort((a, b) => order[a.need.kind]! - order[b.need.kind]!);
  const files = new Map<string, Uint8Array>();
  const rejected = new Map<string, Uint8Array>();
  const sheet: SheetItem[] = [];
  const castOut: LookBenchResult['cast'] = [];
  const characters = new Map<string, string>();
  const approved = <T extends { status: string }>(row: T | null) => (row?.status === 'APPROVED' ? row : null);
  await timed('cast', async () => {
    for (const { path, need } of wanted) {
      signal?.throwIfAborted();
      const n = needs.get(`${need.kind}:${need.key}`);
      const where = { channelId_key: { channelId, key: need.key } };
      try {
        let asset: string | null = null;
        let status = 'MISSING';
        if (need.kind === 'set') {
          const item = n?.kind === 'set' ? (await lib.ensureSet(n.spec)).item : approved(await db.castSet.findUnique({ where }));
          if (item) ({ asset, status } = { asset: item.imageAssetId, status: item.status });
        } else if (need.kind === 'character') {
          const item = n?.kind === 'character' ? (await lib.ensureCharacter(n.spec)).item : approved(await db.castCharacter.findUnique({ where }));
          if (item) {
            characters.set(need.key, item.id);
            ({ asset, status } = { asset: item.baseAssetId, status: item.status });
          }
        } else if (need.kind === 'prop') {
          const item = n?.kind === 'prop' ? (await lib.ensureProp(n.spec)).item : approved(await db.castProp.findUnique({ where }));
          if (item) ({ asset, status } = { asset: item.spriteAssetId, status: item.status });
        } else if (need.kind === 'pose') {
          const [character, pose] = need.key.split('/') as [string, string];
          const id = characters.get(character);
          if (id) ({ asset, status } = await lib.ensurePose(id, pose).then((r) => ({ asset: r.item.spriteAssetId, status: r.item.status })));
        }
        const entry: LookBenchResult['cast'][number] = { kind: need.kind, key: need.key, status };
        if (asset && status !== 'REJECTED') {
          const bytes = await bytesOf(asset);
          files.set(path, bytes);
          sheet.push({ kind: need.kind, key: need.key, bytes });
          entry.file = `public/${path}`;
        } else if (asset) {
          // What failed its QA, for review (never on the stage).
          rejected.set(path, await bytesOf(asset));
          entry.file = `rejected/${path}`;
        }
        castOut.push(entry);
      } catch (err) {
        // An unpriced image model is not caught: nothing could be painted with it (the run fails, saying why).
        if (!(err instanceof CastRejectedError || err instanceof CastBudgetError || err instanceof CastPresenterError || err instanceof ProviderError)) throw err;
        castOut.push({ kind: need.kind, key: need.key, status: err instanceof CastBudgetError ? 'OVER_BUDGET' : err instanceof CastPresenterError ? 'REFUSED' : 'REJECTED' });
        notes.push(err instanceof CastBudgetError ? `${need.kind} ${need.key}: OVER_BUDGET, not painted (the run's cap of $${max} would be passed)` : `${need.kind} ${need.key}: ${err.message}`);
      }
    }
  });
  // Vision checks the cap refused (anchors and cast): the pictures they were for are DRAFT, unchecked.
  const unchecked = cap.refused().filter((r) => r.slot === 'ai');
  if (unchecked.length) {
    const why = unchecked.some((r) => r.usd === null)
      ? 'a check has no price, so it cannot be kept under the cap'
      : `OVER_BUDGET: the run's cap of $${max} would be passed (about $${roundUsd(Math.max(...unchecked.map((r) => r.usd ?? 0)))} a check${o.qaModel ? '' : ', estimated at the dearest listed rates while no QA model is set'})`;
    notes.push(`${unchecked.length} vision check(s) of the anchors and cast were not made, so the pictures they were for are DRAFT: ${why}`);
  }
  for (const [dir, map] of [['public', files], ['rejected', rejected]] as const) {
    for (const [path, bytes] of map) {
      await mkdir(join(o.outDir, dir, path, '..'), { recursive: true });
      await writeFile(join(o.outDir, dir, path), bytes);
    }
  }
  if (sheet.length) await writeFile(join(o.outDir, 'contact-sheet.png'), await contactSheet(sheet));

  // The scenes, the spec, the silent render.
  const final: SpecScene[] = planned.scenes.map((s) => {
    if (s.template !== 'stage') return { id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: s.template, params: s.params };
    const f = finalizeStage(s, (p) => files.has(p));
    return { id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: 'stage', params: ensureMotion(f.params, s.endMs - s.startMs, guide.content.pacing.maxStaticHoldMs).params };
  });
  const assembled = assembleSpec({ scenes: final, shots: fixture.shots, words: fixture.words, title: fixture.title, width: o.width ?? 1280, height: o.height ?? 720, titleMs: 1000 });
  await writeFile(join(o.outDir, 'spec.json'), JSON.stringify(assembled.spec, null, 2));
  const video = join(o.outDir, 'silent.mp4');
  signal?.throwIfAborted();
  await timed('render', () => renderVideo(assembled.spec, { outFile: video, publicDir: join(o.outDir, 'public'), ...(o.concurrency ? { concurrency: o.concurrency } : {}), ...(o.browserExecutable ? { browserExecutable: o.browserExecutable } : {}), ...(signal ? { signal } : {}) }));

  // The look judge.
  const threshold = lookThresholdOf(guide.content, o.threshold);
  const scenes: LookScene[] = assembled.spec.scenes.filter((s) => s.id !== 'title').map((s) => ({ id: s.id, shotKey: s.shotKey ?? null, startMs: s.startMs, endMs: s.endMs, brief: fixture.shots.find((x) => x.key === s.shotKey)?.spec.description ?? '' }));
  const frames = await timed('frames', () => sampleFrames(video, scenes, join(o.outDir, 'frames'), signal));
  const scores: LookSceneScore[] = [];
  let judged = false;
  if (providers.ai.info.mock) notes.push(`the look judge did not run: the AI provider is MOCK${o.mockAiHint ?? ' (BENCH_REAL=1 for a real judge)'}`);
  else {
    await timed('judge', async () => {
      const anchorId = guide.content.visualStyle.anchors.character;
      const anchor = anchorId ? await forVision(await bytesOf(anchorId)) : null;
      const system = lookSystemPrompt(guide.content, !!anchor);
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
                schema: LookJudgeOutput,
                schemaName: 'LookJudge',
                system,
                cacheSystemPrompt: true,
                messages: [{ role: 'user', content, images }],
                effort: 'low',
                maxTokens: 6000,
                ...(o.qaModel ? { model: o.qaModel } : {}),
                ...(signal ? { signal } : {}),
              }),
            { request: { task: LOOK_TASK, scenes: batch.map((b) => b.id), images: images.length, promptVersion: LOOK_PROMPT_VERSION }, summarize: (x) => x.object },
          );
          judged = true;
          for (const s of batch) {
            const score = scoreOf(s, r.object.scenes.find((a) => a.id === s.id), threshold);
            if (score) scores.push(score);
            else notes.push(`${s.id}: the judge gave no score`);
          }
        } catch (err) {
          if (!(err instanceof ProviderError)) throw err;
          notes.push(`${ids}: not judged (${err.message})`);
        }
      }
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
  };
  await writeFile(join(o.outDir, 'scores.json'), JSON.stringify({ ...result, threshold, channel: bench.channel.slug, guideVersion: guide.version, plan }, null, 2));
  return result;
}

/**
 * One cap over every paid call of a run. Before a call its estimate is
 * checked against what the run has spent and reserved (a call without a
 * price is never made: it could not be kept under the cap); after it, the
 * ledger's recorded cost replaces the estimate when it is higher. Every call
 * goes through the provider_calls ledger, tagged with the run's id. What it
 * refused is kept, for the run's notes.
 */
function runCap(
  db: Database,
  providers: ProviderSet,
  max: number,
  runId: string | null,
): { budget: NonNullable<CastLibraryDeps['budget']>; call: CallProvider; spent: () => number; refused: () => { slot: 'image' | 'ai'; usd: number | null }[] } {
  let spent = 0;
  const held: Partial<Record<string, number>> = {};
  const refused: { slot: 'image' | 'ai'; usd: number | null }[] = [];
  const ledger = libraryCaller(db, providers);
  const budget = async (slot: 'image' | 'ai', usd: number | null): Promise<boolean> => {
    if (usd === null || spent + usd > max + 1e-9) {
      refused.push({ slot, usd });
      return false;
    }
    spent += usd;
    held[slot] = usd;
    return true;
  };
  const tagged = (request: unknown) => (runId === null ? request : { ...(request && typeof request === 'object' ? request : { request }), lookBench: runId });
  const call: CallProvider = async (slot, operation, fn, opts = {}) => {
    const reserved = held[slot] ?? 0;
    delete held[slot];
    let id: string | null = null;
    try {
      return await ledger(slot, operation, fn, {
        ...opts,
        request: tagged(opts.request),
        onRecorded: (x) => {
          id = x;
          opts.onRecorded?.(x);
        },
      });
    } finally {
      if (id) {
        const row = await db.providerCall.findUnique({ where: { id }, select: { actualCostUsd: true, estimatedCostUsd: true } });
        const cost = Number(row?.actualCostUsd ?? row?.estimatedCostUsd ?? 0);
        if (cost > reserved) spent += cost - reserved;
      }
    }
  };
  return { budget, call, spent: () => spent, refused: () => refused.slice() };
}

/** The bench channel of a profile: created with the profile's guide, pinned PAUSED at L0, its anchors (approved files) in place. */
async function benchChannel(db: Database, providers: ProviderSet, bench: BenchProfile, fresh: boolean): Promise<string> {
  const existing = await db.channel.findUnique({ where: { slug: bench.channel.slug }, select: { id: true, status: true, autonomyLevel: true } });
  const channelId = existing?.id ?? (await createChannel(db, { ...bench.channel, guide: bench.guide() }, 'bench')).channelId;
  // It never spends on its own: the scheduler and the idea generation take only ACTIVE channels above L0, the
  // autopilot advances only projects of a channel above L0 (and the bench channel has none).
  if (existing?.status !== 'PAUSED' || existing.autonomyLevel !== 'L0') await db.channel.update({ where: { id: channelId }, data: { status: 'PAUSED', autonomyLevel: 'L0' } });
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

/** The approved anchors a guide names (History & Economics' files). */
async function approvedAnchors(db: Database, channelId: string): Promise<Record<AnchorRole, BenchAnchor>> {
  const anchors = (await getEffectiveGuide(db, channelId)).content.visualStyle.anchors;
  const of = (id: string | null): BenchAnchor => ({ source: id ? 'approved' : 'none', status: id ? 'APPROVED' : 'NONE', assetId: id, file: null, costUsd: null, reasons: [] });
  return { character: of(anchors.character), set: of(anchors.set) };
}

const ANCHOR_FILE: Record<AnchorRole, string> = { character: 'anchor-character.png', set: 'anchor-set.png' };
const asPng = async (bytes: Uint8Array) => (sniffImage(bytes)?.mimeType === 'image/png' ? bytes : new Uint8Array(await sharp(bytes).png().toBuffer()));

/**
 * The Say What? bench's style anchors: the candidates an earlier run set on
 * the bench channel (when their pictures can still be read and the run is
 * not fresh), else new candidates painted from the style pack alone (no
 * reference), checked by the asset QA, imported into the bench channel's
 * library and set on its guide (a new version), the cast retired to be
 * drawn again with them. A candidate the QA rejects is saved for review but
 * never anchors anything; one that cannot be painted (over the cap, a failed
 * call) leaves its role without an anchor. Nothing touches another channel.
 */
async function anchorCandidates(a: {
  db: Database;
  providers: ProviderSet;
  channelId: string;
  deps: CastLibraryDeps;
  candidates: Record<AnchorRole, AnchorCandidateSpec>;
  fresh: boolean;
  nonce: string;
  outDir: string;
  notes: string[];
}): Promise<Record<AnchorRole, BenchAnchor>> {
  const { db, providers, channelId } = a;
  const guide = await getEffectiveGuide(db, channelId);
  const current = guide.content.visualStyle.anchors;
  const loaded = await loadAnchors(db, providers.storage, current);
  const lib = await CastLibrary.forChannel(a.deps, channelId);
  const out = {} as Record<AnchorRole, BenchAnchor>;
  const next: Record<AnchorRole, string | null> = { character: current.character, set: current.set };
  let painted = false;
  for (const role of ['character', 'set'] as const) {
    const have = loaded[role];
    if (have && !a.fresh) {
      await writeFile(join(a.outDir, ANCHOR_FILE[role]), await asPng(have.bytes));
      const meta = (await db.mediaAsset.findUnique({ where: { id: have.assetId }, select: { metadata: true } }))?.metadata as { candidate?: { status?: string; prompt?: string } } | null;
      out[role] = { source: 'reused', status: meta?.candidate?.status ?? 'APPROVED', assetId: have.assetId, file: ANCHOR_FILE[role], costUsd: 0, reasons: [], ...(meta?.candidate?.prompt ? { prompt: meta.candidate.prompt } : {}) };
      continue;
    }
    if (current[role] && !have) a.notes.push(`anchor candidate ${role}: the one set before cannot be read (${loaded.problems.find((p) => p.includes(` ${role} `)) ?? 'missing'}): painted again`);
    painted = true;
    try {
      const c = await lib.paintAnchorCandidate(a.candidates[role], { nonce: a.nonce });
      await writeFile(join(a.outDir, ANCHOR_FILE[role]), await asPng(c.bytes));
      const reasons = [...new Set(c.qa.attempts.flatMap((x) => x.reasons))];
      if (c.status === 'REJECTED') {
        next[role] = null;
        out[role] = { source: 'painted', status: 'REJECTED', assetId: null, file: ANCHOR_FILE[role], costUsd: c.costUsd, reasons, prompt: c.prompt.prompt };
        a.notes.push(`anchor candidate ${role}: rejected by its QA (${reasons.slice(0, 3).join('; ') || 'no reason given'}): the cast is drawn without a ${role} anchor`);
        continue;
      }
      const asset = await importStyleAnchor(db, providers.storage, channelId, c.bytes, role);
      // Put again (an identical picture imported earlier may be gone from MOCK storage); marked MOCK when it is a placeholder.
      await providers.storage.put(asset.storageKey, c.bytes, { contentType: asset.mimeType });
      const candidate = { status: c.status, run: a.nonce, prompt: c.prompt.prompt, qa: c.qa.status };
      await db.mediaAsset.update({ where: { id: asset.id }, data: { isMock: c.mock, metadata: { ...((asset.metadata as Record<string, unknown> | null) ?? {}), candidate } as Prisma.InputJsonValue } });
      if (c.providerCallId) await db.providerCall.updateMany({ where: { id: c.providerCallId, outputAssetId: null }, data: { outputAssetId: asset.id } });
      next[role] = asset.id;
      out[role] = { source: 'painted', status: c.status, assetId: asset.id, file: ANCHOR_FILE[role], costUsd: c.costUsd, reasons: c.status === 'APPROVED' ? [] : reasons, prompt: c.prompt.prompt };
    } catch (err) {
      if (!(err instanceof CastBudgetError || err instanceof CastPresenterError || err instanceof ProviderError)) throw err;
      next[role] = null;
      const status = err instanceof CastBudgetError ? 'OVER_BUDGET' : 'FAILED';
      out[role] = { source: 'none', status, assetId: null, file: null, costUsd: null, reasons: [err.message] };
      a.notes.push(err instanceof CastBudgetError ? `anchor candidate ${role}: OVER_BUDGET, not painted (the run's cap would be passed)` : `anchor candidate ${role}: ${err.message}`);
    }
  }
  if (painted) {
    if (next.character !== current.character || next.set !== current.set) await setStyleAnchors(db, channelId, next, 'bench');
    // New anchors: the cast is drawn again with them.
    await retireCast(db, channelId);
  }
  return out;
}
