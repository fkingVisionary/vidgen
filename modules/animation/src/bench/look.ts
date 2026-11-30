import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { RenderStageParams, historyEconomicsGuide, roundUsd, type ContinuitySpec, type LookSceneScore, type ShotSpec } from '@docengine/core';
import type { Database } from '@docengine/database';
import { ProviderError, type ProviderSet } from '@docengine/providers';
import { renderVideo } from '@docengine/render';
import { forVision } from '../cast/qa.ts';
import { CastBudgetError, CastLibrary, CastRejectedError, qaCallTokens, qaUsd } from '../cast/service.ts';
import { importStyleAnchor } from '../cast/anchors.ts';
import { HISTORY_ECONOMICS_ANCHOR_FILES } from '../channel/seed.ts';
import { createChannel, getEffectiveGuide, setStyleAnchors } from '../channel/service.ts';
import { contactSheet, derivedCastPlan, type SheetItem } from '../stage/direction.ts';
import { castIndex } from '../stage/inputs.ts';
import { DEFAULT_LOOK_THRESHOLD, LOOK_TASK, LookJudgeOutput, batches, lookImages, lookPrompt, lookSystemPrompt, sampleFrames, scoreOf, type LookScene } from '../stage/look.ts';
import { ensureMotion, finalizeStage, spritesOf } from '../stage/motion.ts';
import { planScenes } from '../stage/plan.ts';
import { assembleSpec, type SpecScene } from '../stage/spec.ts';
import { needOfPath, type CastNeed, type ShotInput, type StageWord, type SubjectInput } from '../stage/types.ts';

/**
 * The look benchmark (Revision 2, Q6): a fixed 20-second Tulip-shaped
 * fixture — a tavern scene with a fictional trader and a florist group (to
 * be split into single people), a legend shot, a "no people" canal at night,
 * an unsourced document and a dusk auction — planned with the art
 * director's derived plan and the simple staging (no choreographer: the
 * fixture is fixed), its cast ensured through the channel's library (style
 * anchors, asset QA), rendered silent, and judged by the look judge. Frames,
 * the contact sheet, the video and scores.json land in `outDir`.
 *
 * Real providers only when the CLI runs with BENCH_REAL=1 (never in tests or
 * CI); the integration test runs it with MOCK images and a scripted AI.
 */

export interface LookBenchOptions {
  db: Database;
  providers: ProviderSet;
  outDir: string;
  width?: number;
  height?: number;
  browserExecutable?: string;
  concurrency?: number;
  qaModel?: string;
  threshold?: number;
  /** The most the bench may spend (estimates, USD). */
  maxCostUsd?: number;
}

export interface LookBenchResult {
  outDir: string;
  scenes: LookSceneScore[];
  judged: boolean;
  ok: boolean;
  notes: string[];
  spentUsd: number;
  cast: { kind: string; key: string; status: string }[];
}

const spec = (o: Partial<ShotSpec>): ShotSpec => ({
  purpose: 'Bench shot.',
  description: 'A bench shot.',
  composition: 'Wide.',
  shotType: 'WIDE',
  camera: { angle: 'eye level', lens: null },
  movement: { motion: 'PUSH_IN', intensity: 'LOW', note: '' },
  environment: { subjectKey: null, description: 'A room' },
  objects: [],
  lighting: 'flat daylight',
  mood: 'curious',
  transitionIn: 'CUT',
  transitionOut: 'CUT',
  continuity: { subjectKeys: [], notes: [] },
  mustShow: [],
  mustAvoid: [],
  specifics: [],
  overlays: [],
  uncertaintyDevice: 'NONE',
  dataSpec: null,
  depiction: 'RECONSTRUCTED',
  styleOverrides: {},
  notes: [],
  ...o,
});

const continuity = (o: Partial<ContinuitySpec> & Pick<ContinuitySpec, 'name' | 'kind'>): ContinuitySpec => ({
  castId: null,
  castKind: null,
  basis: 'RECONSTRUCTION',
  anonymous: false,
  description: o.name,
  era: 'Haarlem, 1637',
  location: 'Haarlem',
  approximateAge: null,
  clothing: null,
  physicalDescription: null,
  visualIdentity: { palette: [], silhouette: null, props: [] },
  designDetails: [],
  rules: [],
  claimKeys: [],
  referenceAsset: { required: false, status: 'MISSING', note: '' },
  ...o,
});

const detail = (role: 'PRIMARY' | 'SECONDARY') => ({ role, action: 'haggles over a bulb', interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null });

export const BENCH_SUBJECTS: SubjectInput[] = [
  { key: 'CS01', spec: continuity({ name: 'Thijs', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', description: 'a young florist buying on credit', clothing: 'a green doublet, a white falling collar, brown breeches, a brown felt hat', physicalDescription: 'lanky, a long nose, a wispy moustache', approximateAge: 'about twenty' }) },
  { key: 'CS02', spec: continuity({ name: 'The florists of the tavern colleges', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED', description: 'bulb traders meeting in tavern back rooms', clothing: 'black coats, white ruffs, black wide-brimmed hats' }) },
  { key: 'CS03', spec: continuity({ name: 'The auctioneer', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'RECONSTRUCTION', anonymous: true, description: 'an auctioneer with a gavel', clothing: 'a dark red coat, a white collar, a black cap', physicalDescription: 'stout, bald, a grey beard' }) },
];

const shot = (key: string, startMs: number, endMs: number, o: Partial<ShotInput>): ShotInput => ({ key, sectionKey: 'SC01', startMs, endMs, treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: 'RECONSTRUCTION', spec: spec({}), subjects: [], beatFunctions: [], beatTitle: null, sourcedImage: null, opener: false, ...o });

export const BENCH_SHOTS: ShotInput[] = [
  shot('SH001', 0, 5000, { spec: spec({ description: 'Thijs haggles with florists over a bulb in a tavern back room.', environment: { subjectKey: null, description: 'A tavern back room with a long wooden table' }, lighting: 'candlelight' }), subjects: [{ subjectKey: 'CS01', detail: detail('PRIMARY') }, { subjectKey: 'CS02', detail: detail('SECONDARY') }], opener: true }),
  shot('SH002', 5000, 9000, { treatment: 'TEXT_ON_SCREEN', spec: spec({ description: 'The legend of the sailor who ate a Semper Augustus bulb.', uncertaintyDevice: 'LABELLED_LEGEND', environment: { subjectKey: null, description: 'A merchant ship deck in the harbour' }, objects: [{ name: 'tulip bulb', basis: 'PERIOD_GENERIC', claimKeys: [] }] }) }),
  shot('SH003', 9000, 13000, { spec: spec({ description: 'The empty canal: nobody came to the auction.', uncertaintyDevice: 'ABSENCE', environment: { subjectKey: null, description: 'A still town canal between brick houses' }, lighting: 'moonlit night', objects: [{ name: 'wooden chair', basis: 'PERIOD_GENERIC', claimKeys: [] }] }) }),
  shot('SH004', 13000, 16000, { treatment: 'DOCUMENT_ANIMATION', spec: spec({ description: 'A promissory note for a bulb.', environment: { subjectKey: null, description: 'A tavern table' } }) }),
  shot('SH005', 16000, 20000, { spec: spec({ description: 'The auctioneer and Thijs in an empty auction room.', environment: { subjectKey: null, description: 'An auction room with rows of empty chairs' }, lighting: 'dusk' }), subjects: [{ subjectKey: 'CS03', detail: detail('PRIMARY') }, { subjectKey: 'CS01', detail: detail('SECONDARY') }] }),
];

/** Narration words over the 20 s, ~2.5 a second. */
export const BENCH_WORDS: StageWord[] = Array.from({ length: 48 }, (_, i) => ({ id: `w${i}`, text: ['in', 'the', 'winter', 'of', '1637', 'bulbs', 'changed', 'hands'][i % 8]!, startMs: 200 + i * 410, endMs: 200 + i * 410 + 330 }));

export async function runLookBench(o: LookBenchOptions): Promise<LookBenchResult> {
  const { db, providers } = o;
  const notes: string[] = [];
  const max = o.maxCostUsd ?? 1;
  let spent = 0;
  const budget = async (_slot: 'image' | 'ai', usd: number | null) => {
    if (spent + (usd ?? 0) > max + 1e-9) return false;
    spent += usd ?? 0;
    return true;
  };
  await mkdir(join(o.outDir, 'public'), { recursive: true });
  const channelId = await benchChannel(db, providers);
  const guide = await getEffectiveGuide(db, channelId);
  const cast = await castIndex(db, channelId);
  const plan = derivedCastPlan({ shots: BENCH_SHOTS, subjects: BENCH_SUBJECTS, cast, period: 'Haarlem, 1637' });
  const planned = planScenes({ shots: BENCH_SHOTS, subjects: BENCH_SUBJECTS, words: BENCH_WORDS, guide: guide.content, cast, plan }, []);
  const lib = await CastLibrary.forChannel({ db, providers, budget, period: plan.period, ...(o.qaModel ? { qaModel: o.qaModel } : {}) }, channelId);

  // The cast: every sprite any scene may show, ensured in order (sets, characters, poses, props).
  const needs = new Map<string, CastNeed>();
  for (const s of planned.scenes) for (const n of [...s.needs, ...(s.fallback?.needs ?? [])]) needs.set(`${n.kind}:${n.key}`, n);
  const paths = new Set<string>();
  for (const s of planned.scenes) if (s.template === 'stage') for (const p of spritesOf(RenderStageParams.parse(s.params))) paths.add(p);
  const order: Record<string, number> = { set: 0, character: 1, pose: 2, prop: 3 };
  const wanted = [...paths].map((path) => ({ path, need: needOfPath(path)! })).filter((x) => x.need).sort((a, b) => order[a.need.kind]! - order[b.need.kind]!);
  const files = new Map<string, Uint8Array>();
  const sheet: SheetItem[] = [];
  const castOut: LookBenchResult['cast'] = [];
  const characters = new Map<string, string>();
  const bytesOf = async (assetId: string) => providers.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).storageKey);
  for (const { path, need } of wanted) {
    const n = needs.get(`${need.kind}:${need.key}`);
    try {
      let asset: string | null = null;
      let status = 'MISSING';
      if (need.kind === 'set' && n?.kind === 'set') ({ asset, status } = await lib.ensureSet(n.spec).then((r) => ({ asset: r.item.imageAssetId, status: r.item.status })));
      else if (need.kind === 'character' && n?.kind === 'character') {
        const r = await lib.ensureCharacter(n.spec);
        characters.set(need.key, r.item.id);
        ({ asset, status } = { asset: r.item.baseAssetId, status: r.item.status });
      } else if (need.kind === 'prop' && n?.kind === 'prop') ({ asset, status } = await lib.ensureProp(n.spec).then((r) => ({ asset: r.item.spriteAssetId, status: r.item.status })));
      else if (need.kind === 'pose') {
        const [character, pose] = need.key.split('/') as [string, string];
        const id = characters.get(character);
        if (id) ({ asset, status } = await lib.ensurePose(id, pose).then((r) => ({ asset: r.item.spriteAssetId, status: r.item.status })));
      }
      castOut.push({ kind: need.kind, key: need.key, status });
      if (asset && status !== 'REJECTED') {
        const bytes = await bytesOf(asset);
        files.set(path, bytes);
        sheet.push({ kind: need.kind, key: need.key, bytes });
      }
    } catch (err) {
      if (!(err instanceof CastRejectedError || err instanceof CastBudgetError || err instanceof ProviderError)) throw err;
      castOut.push({ kind: need.kind, key: need.key, status: err instanceof CastBudgetError ? 'OVER_BUDGET' : 'REJECTED' });
      notes.push(`${need.kind} ${need.key}: ${err.message}`);
    }
  }
  for (const [path, bytes] of files) {
    await mkdir(join(o.outDir, 'public', path, '..'), { recursive: true });
    await writeFile(join(o.outDir, 'public', path), bytes);
  }
  if (sheet.length) await writeFile(join(o.outDir, 'contact-sheet.png'), await contactSheet(sheet));

  // The scenes, the spec, the silent render.
  const final: SpecScene[] = planned.scenes.map((s) => {
    if (s.template !== 'stage') return { id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: s.template, params: s.params };
    const f = finalizeStage(s, (p) => files.has(p));
    return { id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: 'stage', params: ensureMotion(f.params, s.endMs - s.startMs, guide.content.pacing.maxStaticHoldMs).params };
  });
  const assembled = assembleSpec({ scenes: final, shots: BENCH_SHOTS, words: BENCH_WORDS, title: { text: 'Tulip Mania', subtitle: 'look benchmark' }, width: o.width ?? 1280, height: o.height ?? 720, titleMs: 1000 });
  await writeFile(join(o.outDir, 'spec.json'), JSON.stringify(assembled.spec, null, 2));
  const video = join(o.outDir, 'silent.mp4');
  await renderVideo(assembled.spec, { outFile: video, publicDir: join(o.outDir, 'public'), ...(o.concurrency ? { concurrency: o.concurrency } : {}), ...(o.browserExecutable ? { browserExecutable: o.browserExecutable } : {}) });

  // The look judge.
  const threshold = o.threshold ?? DEFAULT_LOOK_THRESHOLD;
  const scenes: LookScene[] = assembled.spec.scenes.filter((s) => s.id !== 'title').map((s) => ({ id: s.id, shotKey: s.shotKey ?? null, startMs: s.startMs, endMs: s.endMs, brief: BENCH_SHOTS.find((x) => x.key === s.shotKey)?.spec.description ?? '' }));
  const frames = await sampleFrames(video, scenes, join(o.outDir, 'frames'));
  const scores: LookSceneScore[] = [];
  let judged = false;
  if (providers.ai.info.mock) notes.push('the look judge did not run: the AI provider is MOCK (BENCH_REAL=1 for a real judge)');
  else {
    const anchorId = guide.content.visualStyle.anchors.character;
    const anchor = anchorId ? await forVision(await bytesOf(anchorId)) : null;
    const system = lookSystemPrompt(guide.content, !!anchor);
    for (const batch of batches(scenes)) {
      const images = lookImages(batch, frames, anchor);
      const content = lookPrompt(batch);
      if (!(await budget('ai', qaUsd(providers.ai.info, o.qaModel, qaCallTokens(images.length, system.length + content.length))))) {
        notes.push(`${batch.map((b) => b.id).join(', ')}: not judged (over the bench ceiling of $${max})`);
        continue;
      }
      try {
        const r = await providers.ai.generateObject({ task: LOOK_TASK, schema: LookJudgeOutput, schemaName: 'LookJudge', system, messages: [{ role: 'user', content, images }], effort: 'low', maxTokens: 6000, ...(o.qaModel ? { model: o.qaModel } : {}) });
        judged = true;
        for (const s of batch) {
          const score = scoreOf(s, r.object.scenes.find((a) => a.id === s.id), threshold);
          if (score) scores.push(score);
        }
      } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        notes.push(`${batch.map((b) => b.id).join(', ')}: not judged (${err.message})`);
      }
    }
  }
  const result: LookBenchResult = { outDir: o.outDir, scenes: scores, judged, ok: judged && scores.length === scenes.length && scores.every((s) => s.ok), notes, spentUsd: roundUsd(spent), cast: castOut };
  await writeFile(join(o.outDir, 'scores.json'), JSON.stringify({ ...result, threshold, channel: BENCH_CHANNEL, guideVersion: guide.version, plan }, null, 2));
  return result;
}

/** The bench's own channel (never the production one): the history-economics guide and its approved anchors. */
export const BENCH_CHANNEL = 'look-bench';

async function benchChannel(db: Database, providers: ProviderSet): Promise<string> {
  const existing = await db.channel.findUnique({ where: { slug: BENCH_CHANNEL }, select: { id: true } });
  const channelId = existing?.id ?? (await createChannel(db, { slug: BENCH_CHANNEL, name: 'Look benchmark', niche: 'The look benchmark fixture (not a production channel)', guide: historyEconomicsGuide(new Date().toISOString()) }, 'bench')).channelId;
  // The anchors' bytes are put again every run (MOCK storage forgets them between processes).
  const ids: Record<'character' | 'set', string> = { character: '', set: '' };
  for (const role of ['character', 'set'] as const) {
    const bytes = new Uint8Array(await readFile(HISTORY_ECONOMICS_ANCHOR_FILES[role]));
    const asset = await importStyleAnchor(db, providers.storage, channelId, bytes, role);
    await providers.storage.put(asset.storageKey, bytes, { contentType: asset.mimeType });
    ids[role] = asset.id;
  }
  const anchors = (await getEffectiveGuide(db, channelId)).content.visualStyle.anchors;
  if (anchors.character !== ids.character || anchors.set !== ids.set) await setStyleAnchors(db, channelId, ids, 'bench');
  // With MOCK storage the library's pictures of an earlier run are gone: everything is drawn again.
  if (providers.storage.info.mock) {
    for (const t of [db.castCharacter, db.castProp, db.castSet] as const) await (t as typeof db.castProp).updateMany({ where: { channelId }, data: { status: 'RETIRED' } });
  }
  return channelId;
}
