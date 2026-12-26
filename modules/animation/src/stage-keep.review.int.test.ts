import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { AnimationRenderReport, SCOPE_END } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type StageHandler } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, withSimulatedBatch, type ImageProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet, type SimulatedAIBatch, type StorageProvider } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { seedSayWhat } from './channel/say-what-seed.ts';
import { setProjectChannel } from './channel/service.ts';
import { createAnimationRenderStage } from './stage/job.ts';
import { loadKeptCast, saveKeptCast } from './stage/keep.ts';
import { keptStagingKey, loadKeptStaging, type KeepStagingMode } from './stage/keep-staging.ts';
import type { ChoreographyOutput } from './stage/schemas.ts';
import { AnimationService } from './stage/service.ts';
import { storyTag, tagged } from './stage/story-keys.ts';
import { plainChunk } from './stage/testing-plain-chunk.ts';

/**
 * STAGEKEEP-1 (KI-896), the second engineer's proofs through the ANIMATION_RENDER job: a real database, a scripted AI
 * with a simulated batch service, a priced stand-in for the image service (no paid call, no network), MOCK storage and
 * voice, real Remotion and ffmpeg. The first test holds EVERY request a render sends to a model (not the
 * choreographer's alone) with the switch off against the same render on report, with the batch service and the
 * director's read on and with a Judge's notes, and against renders whose storage fails. The second changes one real
 * input of a story at a time with the switch on, stops a render midway and carries it on, and renders with a mock
 * image service.
 */

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

const CHOREOGRAPH = 'animation.choreograph';
const DIRECT_REVIEW = 'animation.direct-review';
const DIRECTOR_NOTE = 'have the judge turn to the car on the word that names it';
const NO_FILE = 'the story has no kept staging yet: all staged';
// A file that is there and cannot be used, or a storage that does not answer: said as that, never as 'none yet'.
const UNREADABLE = 'the kept staging could not be read: all staged';
const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
/** Two renders held against each other: each files its own pictures and jobs (their ids). */
const likeFor = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id')) as T;

/** A request as a model provider is sent it: everything but the abort signal, the answer shape by its JSON schema. */
function sentOf(req: ObjectGenerationRequest<unknown>) {
  let shape: string;
  try {
    shape = sha(JSON.stringify(z.toJSONSchema(req.schema as z.ZodType)));
  } catch {
    shape = 'not rendered';
  }
  return {
    task: req.task,
    schemaName: req.schemaName,
    shape,
    system: req.system ?? null,
    cacheSystemPrompt: req.cacheSystemPrompt ?? null,
    messages: req.messages.map((m) => ({ role: m.role, content: m.content, images: (m.images ?? []).map((i) => ({ label: i.label ?? null, mimeType: i.mimeType })) })),
    model: req.model ?? null,
    maxTokens: req.maxTokens ?? null,
    effort: req.effort ?? null,
  };
}
type Sent = ReturnType<typeof sentOf>;

/**
 * The storyboard's planning calls, and the animation calls scripted (as in stage-keep.int.test.ts). The choreographer
 * stages every shot it is asked about, the same way each time: the story's first shot with the judge and a clerk it
 * adds in the office, every other shot with the judge and the police car in the street.
 */
class ReviewAI extends FakeStoryboardAI {
  animationCalls: Record<string, number> = {};
  /** Every request made of a model, in order, as it was sent. */
  sent: Sent[] = [];
  /** Every call made of the choreographer: the shots it was asked about, and what it was told. */
  asked: { user: string; shots: string[] }[] = [];
  private order: string[] = [];
  /** Called when a render reaches its look judge: the staging is made and saved by then. */
  peek: (() => Promise<void>) | null = null;
  /** The look judge's next calls that stop the worker (an error no provider gives: the job's attempt fails). */
  stopAtLook = 0;
  /** The director scores the second scene of a read 5 with a note (the rest 8). */
  lowSecond = false;

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.sent.push(sentOf(req as ObjectGenerationRequest<unknown>));
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    this.animationCalls[req.task] = (this.animationCalls[req.task] ?? 0) + 1;
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      this.order = [...user.matchAll(/^- (SH\d+):/gm)].map((m) => m[1]!);
      const [first, ...rest] = this.order;
      return answer({
        period: 'Stockholm, 2011',
        characters: [{ key: 'the-judge', name: 'The judge', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: true, description: 'a stern woman in her fifties', costume: 'a plain black robe over a white shirt, small round glasses', features: 'grey hair in a bun', role: 'the judge', genericFigure: null }],
        props: [{ key: 'police-car', name: 'Police car', description: 'a single white and blue police car', reuse: true, sizeVsPerson: 0.9 }],
        sets: [
          { key: 'office', name: 'Office', description: 'a plain office with a desk and a window', reuse: true, shots: [first] },
          { key: 'street', name: 'Street', description: 'a quiet street by a courthouse, by day', reuse: true, shots: rest },
        ],
        unseen: [],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] });
    if (req.task === 'animation.cast-recheck') {
      const labels = (req.messages[0]?.images ?? []).map((i) => (i.label ?? '').replace('DRAWING ', ''));
      return answer({ drawings: labels.map((drawing) => ({ drawing, otherThings: [], parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 }, drawingDefects: [], carries: [], seen: null })) });
    }
    if (req.task === 'animation.cast-review') return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] });
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [] });
    if (req.task === 'animation.look-judge') {
      await this.peek?.();
      if (this.stopAtLook > 0) {
        this.stopAtLook--;
        throw new Error('the worker stopped (test)');
      }
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id) => ({ id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    if (req.task === DIRECT_REVIEW) {
      const keys = [...user.matchAll(/^## (SH\d+) \(/gm)].map((m) => m[1]!);
      return answer({ scenes: keys.map((shotKey, i) => (this.lowSecond && i === 1 ? { shotKey, score: 5, issues: [DIRECTOR_NOTE] } : { shotKey, score: 8, issues: [] })) });
    }
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    this.asked.push({ user, shots: shots.map((s) => s.key) });
    const opening = shots.some((s) => s.key === this.order[0]);
    const out: ChoreographyOutput = {
      scenes: shots.map((shot) => {
        const w = (i: number) => shot.words[Math.min(shot.words.length - 1, i)]!;
        const person = (id: string, character: string, x: number, poses: string[] = []) => ({ id, character, subjectKey: null, x, height: 0.6, flip: false, enter: { at: w(0), from: 'none' as const }, exit: null, poses: poses.map((pose) => ({ at: w(3), pose })), talk: [], hops: [], sizeGag: false });
        if (shot.key === this.order[0]) return { shotKey: shot.key, set: 'office', colour: '#f2d9a6', actors: [person('judge', 'the-judge', 0.3, ['point']), person('clerk', 'court-clerk', 0.75)], props: [], pops: [], shapes: [], camera: [] };
        return { shotKey: shot.key, set: 'street', colour: '#cfe3f2', actors: [person('judge', 'the-judge', 0.3)], props: [{ id: 'car', prop: 'police-car', height: 0.3, keys: [{ at: w(0), x: 0.72, y: 0.9, rotation: 0 }], arc: 0, landing: 'none' as const, placement: 'rests' as const }], pops: [], shapes: [], camera: [] };
      }),
      newCast: {
        characters: opening ? [{ key: 'court-clerk', name: 'A court clerk', subjectKey: null, basis: 'GENERIC', description: 'a young man, a generic court clerk', costume: 'a grey waistcoat over a white shirt, dark trousers', features: 'curly red hair and freckles', role: 'a court clerk', genericFigure: null }] : [],
        poses: opening ? [{ character: 'the-judge', pose: 'point', description: null }] : [],
        props: [],
        sets: [],
      },
    };
    if ((req.system ?? '').includes('NO WORDS ON THE PICTURE: the answer has no pops')) return answer({ ...out, scenes: out.scenes.map(({ pops: _pops, ...scene }) => scene) });
    return answer(out);
  }
}

/** Two beats: up to the first block's end, then to the end of the scope (two shots, one per beat). */
function twoBeats(prompt: string) {
  const all = fakeBeats(prompt);
  const ids = cutPointsIn(prompt);
  const firstEnd = ids.find((id) => id.endsWith(':end') && id !== ids[ids.length - 1]) ?? ids[Math.floor(ids.length / 2)]!;
  const [a] = all.beats;
  return { beats: [{ ...a!, from: ids[0]!, to: firstEnd }, { ...a!, from: firstEnd, to: SCOPE_END, title: 'The rest (test)' }], subjects: [] };
}

/** The MOCK image provider with a price: as far as a render can tell, a real provider (so the staging is kept). */
function pricedImages(usd: number): { image: ImageProvider; prompts: string[] } {
  const inner = createProviders(ALL_MOCK).image;
  const prompts: string[] = [];
  const image: ImageProvider = {
    info: { kind: 'IMAGE', name: 'fake-images', mock: false, rates: [{ provider: 'fake-images', model: 'fake', unit: 'IMAGES', usdPerUnit: usd }] },
    defaults: { model: 'fake' },
    estimateCostUsd: () => ({ usd, source: 'the test price' }),
    check: () => inner.check(),
    generate: async (req) => {
      prompts.push(req.prompt);
      const r = await inner.generate(req);
      return { ...r, costUsd: usd, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: usd } };
    },
  };
  return { image, prompts };
}

/**
 * The storage with every touch of a story's kept staging written down (its file and each render's copy; never the
 * kept cast beside them), and a switch for each way it can be down.
 */
function watched(inner: StorageProvider) {
  const state = { touched: [] as string[], readsFail: false, writesFail: false };
  const kept = (key: unknown) => typeof key === 'string' && /^animation\/keep\/[^/]+\/staging/.test(key);
  const storage = new Proxy(inner, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (kept(args[0])) {
          const op = String(prop);
          state.touched.push(`${op} ${String(args[0])}`);
          if (state.readsFail && /^(get|head|list)/.test(op)) return Promise.reject(new Error('the storage is down (test)'));
          if (state.writesFail && /^put/.test(op)) return Promise.reject(new Error('the storage is down (test)'));
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { storage, state };
}

function setup(o: { batch?: boolean } = {}) {
  const priced = pricedImages(0.001);
  const ai = new ReviewAI();
  ai.beats = twoBeats;
  const sim: SimulatedAIBatch | null = o.batch ? withSimulatedBatch(ai, {}).batch : null;
  const base = createProviders(ALL_MOCK);
  const watch = watched(base.storage);
  const providers: ProviderSet = { ...base, ai, image: priced.image, storage: watch.storage };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  /** A runner whose render stage has the switch as given (absent: the stage's own default). KEYGUARD-1 is on. */
  const runner = (keepStaging: KeepStagingMode | undefined, c: { directReview?: boolean; providers?: ProviderSet } = {}) => {
    const render: StageHandler = createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, renderChunk: plainChunk, keyGuard: 'on', directReview: c.directReview ?? false, ...(keepStaging ? { keepStaging } : {}), narrationAudio: (id) => voice.assemblyAudio(id), ...(browserExecutable ? { browserExecutable } : {}) });
    return new JobRunner({
      db,
      queue: new PostgresJobQueue(db),
      projects,
      providers: c.providers ?? providers,
      handlers: {
        ...createMockStageHandlers(),
        STORY_MINING: createStoryMiningStage(),
        STORY_ARCHITECTURE: createStoryArchitectureStage(),
        SCRIPT: createScriptStage(),
        VOICE: createVoiceStage({ concurrency: 2 }),
        STORYBOARD_PREVIEW: createStoryboardStage('STORYBOARD_PREVIEW', { catalog }),
        ANIMATION_RENDER: render,
      },
      retryBaseDelayMs: 0,
      pollIntervalMs: 200,
    });
  };
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true, keyGuard: 'on' });
  return { ai, sim, priced, watch: watch.state, providers, projects, voice, storyboards, animation, runner, plain: runner('off') };
}
type Setup = ReturnType<typeof setup>;
type Story = { projectId: string; storyboardId: string; version: number };

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice), the project a story of the channel. */
async function approvedStory(s: Setup): Promise<Story> {
  const seeded = await seedSayWhat(db, s.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
  if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
  const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await s.projects.enqueueJob(p.id, { type: 'STORY_MINING' }, 'editor');
  await s.plain.drain();
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  await s.projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, 'editor');
  await s.plain.drain();
  await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await s.projects.generateScript(p.id, {}, 'editor');
  await s.plain.drain();
  await s.projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
  const { run: number } = await s.voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 20 } }, 'editor');
  await s.plain.drain();
  const run = await db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  await s.storyboards.generate(p.id, { narration: { runId: run.id }, selectionRevision: 0, confirm: true }, 'editor');
  await s.plain.drain();
  const board = await db.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  // The test's stand-in for a person's approval of the preview (its own rules are the storyboard engine's tests).
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  await setProjectChannel(db, p.id, seeded.channelId);
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

/** A render job's saved progress (jobs.checkpoint), as it is while the render runs. */
type Saved = { version: number; promptVersion: string; job: string; steps: Record<string, unknown> };

/** One render of the story through the job, with everything it sent to a model and everything it saved. */
async function rendered(s: Setup, story: Story, runner: JobRunner, opts: { fixes?: Record<string, string[]>; before?: (jobId: string) => Promise<void>; attempts?: number } = {}) {
  const called = { ...s.ai.animationCalls };
  const [sent, asked, painted, batches, touched] = [s.ai.sent.length, s.ai.asked.length, s.priced.prompts.length, s.sim?.batches.size ?? 0, s.watch.touched.length];
  const { render: r, job } = await s.animation.render(story.projectId, { storyboardId: story.storyboardId, version: story.version, confirm: true, maxCostUsd: 2 }, 'editor', opts.fixes ? { fixes: opts.fixes } : {});
  await opts.before?.(job.id);
  // The job's saved progress each time the render reaches its look judge (it is cleared when the job ends).
  const saves: (Saved | null)[] = [];
  s.ai.peek = async () => void saves.push((await db.job.findUniqueOrThrow({ where: { id: job.id } })).checkpoint as Saved | null);
  await runner.drain();
  s.ai.peek = null;
  const calls = Object.fromEntries(Object.entries(s.ai.animationCalls).map(([task, n]) => [task, n - (called[task] ?? 0)] as const).filter(([, n]) => n > 0));
  const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
  const row = await db.animationRender.findUniqueOrThrow({ where: { id: r.id } });
  const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
  expect(done.error).toBeNull();
  expect([done.status, done.attempts]).toEqual(['SUCCEEDED', opts.attempts ?? 1]);
  const report = AnimationRenderReport.parse(row.report);
  const spec = row.spec as unknown as { scenes: { id: string; template: string; params: unknown }[] };
  const requests = likeFor(s.ai.sent.slice(sent));
  return {
    id: r.id,
    calls,
    asked: s.ai.asked.slice(asked),
    /** Every request sent to a model, in order; `sorted`: the same as a bag (drawings are checked in pairs). */
    requests,
    sorted: requests.map((x) => JSON.stringify(x)).sort(),
    painted: s.priced.prompts.slice(painted).sort(),
    batches: likeFor([...(s.sim?.batches.values() ?? [])].slice(batches).map((b) => b.requests.map((q) => ({ customId: q.customId, ...sentOf(q.request as ObjectGenerationRequest<unknown>) })))),
    touched: s.watch.touched.slice(touched),
    report,
    spec,
    staged: report.scenes.list.filter((x) => x.shotKey !== null).map((x) => ({ shotKey: x.shotKey!, source: x.source })),
    saves,
    steps: saves[0]?.steps ?? {},
    kept: progress.filter((m) => m.startsWith('Kept staging')),
    progress,
  };
}
type Rendered = Awaited<ReturnType<typeof rendered>>;

/**
 * What a render's report says of the video, apart from the take and the clock: its scenes, what was simply staged, what
 * was drawn or missing, each check's verdict, the director's and the look judge's reads, the staging rules left broken.
 */
const said = (r: Rendered) => likeFor({ scenes: r.report.scenes, fallbacks: r.report.fallbacks, newCast: r.report.newCast, missingCast: r.report.missingCast, checks: r.report.checks.map((c) => [c.name, c.ok]), checksPassed: r.report.checksPassed, director: r.report.director, look: r.report.look, staging: r.report.staging });

/** A render written down: all that sameRender holds two renders by, and the names of the steps it saved. */
function recordOf(r: Rendered) {
  const { take: _take, ...steps } = r.steps;
  return {
    calls: r.calls,
    asked: r.asked,
    requests: r.requests,
    sorted: r.sorted,
    batches: r.batches,
    painted: r.painted,
    steps: likeFor(steps),
    stepNames: Object.keys(r.steps),
    save: [r.saves[0]?.version ?? null, r.saves[0]?.promptVersion ?? null, r.saves[0]?.job ?? null],
    scenes: r.spec.scenes,
    staged: r.staged,
    said: said(r),
    costs: [r.report.costs.aiUsd, r.report.costs.imagesUsd],
    stagingKept: r.report.stagingKept?.mode ?? null,
  };
}

/**
 * A render that is, for every model and for the video, the render `as`: the same requests (prompts, images, answer
 * shapes, models and settings), the same batches under the same ids, the same pictures asked for, the same saved steps
 * but the take, and the same scenes.
 */
function sameRender(now: Rendered, as: Rendered) {
  expect(now.requests.filter((x) => x.task === CHOREOGRAPH || x.task === DIRECT_REVIEW)).toEqual(as.requests.filter((x) => x.task === CHOREOGRAPH || x.task === DIRECT_REVIEW));
  expect(now.sorted).toEqual(as.sorted);
  expect(now.calls).toEqual(as.calls);
  expect(now.batches).toEqual(as.batches);
  expect(now.painted).toEqual(as.painted);
  const { take: _take, ...steps } = now.steps;
  expect(likeFor(steps)).toEqual(likeFor(as.steps));
  expect([now.saves[0]?.version, now.saves[0]?.promptVersion, now.saves[0]?.job]).toEqual([as.saves[0]?.version, as.saves[0]?.promptVersion, as.saves[0]?.job]);
  expect(now.spec.scenes).toEqual(as.spec.scenes);
  expect(now.staged).toEqual(as.staged);
  expect(said(now)).toEqual(said(as));
  // And what it cost: the same calls at the same prices.
  expect(now.report.costs.aiUsd).toBeCloseTo(as.report.costs.aiUsd, 6);
  expect(now.report.costs.imagesUsd).toBeCloseTo(as.report.costs.imagesUsd, 6);
}

describe('STAGEKEEP-1 (KI-896), reviewed through the render job', () => {
  it('OFF and REPORT are one render for every model: every request (the choreographer, the director, the drawings\' checks, the look judge), every batch, every saved step and every scene, with the batch service and the director on, with a Judge\'s notes, and with the storage down; ON with a file it cannot read is that render too', { timeout: 1_500_000 }, async () => {
    const s = setup({ batch: true });
    const story = await approvedStory(s);
    s.ai.lowSecond = true;
    const off = s.runner('off', { directReview: true });

    // 1. OFF. The story's first render draws its cast and its second checks the drawings it kept once: its third is
    // what a render of the story asks from then on. The kept staging is never touched: no read, no write, no list.
    await rendered(s, story, off);
    await rendered(s, story, off);
    const base = await rendered(s, story, off);
    expect(s.watch.touched).toEqual([]);
    expect(base.report.stagingKept).toBeUndefined();
    expect(base.kept).toEqual([]);
    expect(Object.keys(base.steps).filter((k) => k === 'take' || k.startsWith('kept'))).toEqual([]);
    const shots = base.staged.map((x) => x.shotKey);
    const [one, two] = shots as [string, string];
    // The render this test is about: the first staging through the batch service, the director's read, one scene sent
    // back and staged again, then the drawings' and the look judge's calls.
    expect(base.asked.map((a) => a.shots)).toEqual([[one, two], [two]]);
    expect(base.calls[DIRECT_REVIEW]).toBe(1);
    expect(base.batches.length).toBeGreaterThanOrEqual(1);
    expect(base.batches.flat().map((q) => q.task)).toContain(CHOREOGRAPH);
    expect(new Set(base.requests.map((x) => x.task)).size).toBeGreaterThanOrEqual(4);

    // 2. REPORT, as the build ships it (no setting: the default). Nothing a model is sent differs; the take is the one
    // new saved step; the staging is kept for the next render.
    const report1 = await rendered(s, story, s.runner(undefined, { directReview: true }));
    sameRender(report1, base);
    expect(report1.steps.take).toMatchObject({ mode: 'report', of: 2, wouldKeep: 0, taken: {}, reserve: {}, extras: [] });
    expect(report1.report.stagingKept).toMatchObject({ mode: 'report', of: 2, wouldKeep: 0, from: null, why: [NO_FILE], written: 2, notWritten: [], saved: true });
    expect((await loadKeptStaging(s.providers.storage, story.projectId))?.renderId).toBe(report1.id);

    // 3. REPORT again, nothing changed: the same render once more, and the count is every shot (M of M).
    const report2 = await rendered(s, story, s.runner('report', { directReview: true }));
    sameRender(report2, base);
    expect(report2.steps.take).toMatchObject({ mode: 'report', of: 2, wouldKeep: 2, taken: {}, reserve: {}, extras: [] });
    expect(report2.report.stagingKept).toMatchObject({ mode: 'report', of: 2, wouldKeep: 2, from: report1.id, why: [], fresh: [], written: 2, saved: true });
    expect(report2.kept[0]).toContain("2 of 2 shot(s) would be taken from the story's kept staging");

    // 4. A Judge's notes (a shot's own, one for every scene that names a shot, one for every scene): off and report
    // tell each shot the same notes, and the one that names a shot to that shot alone (KI-982: every shot was told it,
    // where only 'on' read it as that shot's). The render with the switch off kept nothing, so the story's file is no
    // longer its last finished render's (F6, through real renders): the report counts nothing of it, and says why.
    const fixes = { [two]: ['bring the car closer'], '*': [`${one} is too empty`, 'make every scene livelier'] };
    const offNotes = await rendered(s, story, off, { fixes });
    expect(offNotes.asked[0]!.user).toContain(`- ${one}: ${one} is too empty; make every scene livelier`);
    expect(offNotes.asked[0]!.user).toContain(`- ${two}: bring the car closer; make every scene livelier`);
    const reportNotes = await rendered(s, story, s.runner('report', { directReview: true }), { fixes });
    sameRender(reportNotes, offNotes);
    expect(reportNotes.report.stagingKept).toMatchObject({ mode: 'report', wouldKeep: 0, from: report2.id, why: [`the kept staging is from render ${report2.id}, not from the last finished render: all staged`], written: 2, saved: true });

    // 5. The storage down for reads and for writes, on report: the same render; it says nothing was saved, and ends
    // as a finished render (rendered() holds that: SUCCEEDED, one attempt, no error).
    s.watch.readsFail = true;
    s.watch.writesFail = true;
    const down = await rendered(s, story, s.runner('report', { directReview: true }));
    sameRender(down, base);
    expect(down.report.stagingKept).toMatchObject({ mode: 'report', of: 2, wouldKeep: 0, why: [UNREADABLE], saved: false });
    // Each of its two files is asked of the storage once: the storage tries again by itself (KI-970).
    expect(down.touched.filter((t) => t.startsWith('put '))).toHaveLength(2);

    // 6. ON, and the file cannot be read: nothing is taken, and the render is again the render with the switch off,
    // request for request (the first staging's calls are the ones given: no note is read otherwise).
    s.watch.writesFail = false;
    const blind = await rendered(s, story, s.runner('on', { directReview: true }));
    sameRender(blind, base);
    expect(blind.steps.take).toMatchObject({ mode: 'on', of: 2, wouldKeep: 0, taken: {}, reserve: {} });
    expect(blind.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 0, why: [UNREADABLE], written: 2, saved: true });
  });

  it("ON, one real change at a time, through the batch service: fresh staging asked for stages all; one shot's storyboard text stages that shot alone; a thing of the plan that changed stages the shots that show it; a note for one shot stages that shot; a render stopped midway carries on with the take it saved and asks nothing twice; a render with a mock image service reads and writes nothing; a file cut off mid-write is no file", { timeout: 1_500_000 }, async () => {
    const s = setup({ batch: true });
    const story = await approvedStory(s);
    const own = (key: string) => tagged(storyTag(story.projectId), key);
    const on = s.runner('on');
    /** The shots of each choreography request a render sent through the batch service. */
    const batched = (r: Rendered) => r.batches.flat().filter((q) => q.task === CHOREOGRAPH).map((q) => [...q.messages.map((m) => m.content).join('\n').matchAll(/^SHOT (SH\d+)/gm)].map((m) => m[1]!));

    // 1. The story's first two renders with the switch on: all staged and kept (through the batch service, as a
    // production render stages), then all taken with no call and no batch.
    const a = await rendered(s, story, on);
    const shots = a.staged.map((x) => x.shotKey);
    const [one, two] = shots as [string, string];
    expect(a.asked.map((x) => x.shots)).toEqual([[one, two]]);
    expect(batched(a)).toEqual([[one, two]]);
    const b = await rendered(s, story, on);
    expect(b.asked).toEqual([]);
    expect(batched(b)).toEqual([]);
    expect(b.calls[CHOREOGRAPH]).toBeUndefined();
    expect(b.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 2, from: a.id, fresh: [] });
    expect(b.spec.scenes).toEqual(a.spec.scenes);

    // 2. FRESH STAGING asked for on the job: every shot is staged again, and it is said.
    const fresh = await rendered(s, story, on, {
      before: async (jobId) => {
        const job = await db.job.findUniqueOrThrow({ where: { id: jobId } });
        await db.job.update({ where: { id: jobId }, data: { input: { ...(job.input as Record<string, unknown>), freshStaging: true } as Prisma.InputJsonValue } });
      },
    });
    expect(fresh.asked.map((x) => x.shots)).toEqual([[one, two]]);
    expect(fresh.report.stagingKept).toMatchObject({ mode: 'on', kept: 0, from: b.id, why: ['fresh staging was asked for: all staged again'] });
    expect(fresh.spec.scenes).toEqual(a.spec.scenes);

    // 3. ONE SHOT'S STORYBOARD TEXT, changed in the storyboard itself: that shot alone is asked about, and told the
    // new text; the other is taken.
    const row = await db.shot.findFirstOrThrow({ where: { storyboardId: story.storyboardId, shotKey: two } });
    const direction = row.direction as { description: string };
    await db.shot.update({ where: { id: row.id }, data: { direction: { ...direction, description: `${direction.description} A dog trots past the courthouse.` } as Prisma.InputJsonValue } });
    const edited = await rendered(s, story, on);
    expect(edited.asked.map((x) => x.shots)).toEqual([[two]]);
    expect(batched(edited)).toEqual([[two]]);
    expect(edited.asked[0]!.user).toContain('A dog trots past the courthouse.');
    expect(edited.asked[0]!.user).not.toContain(`SHOT ${one}`);
    expect(edited.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 1, from: fresh.id, fresh: [{ shotKey: two, why: 'what the choreographer is told of it changed' }] });

    // 4. ONE THING OF THE PLAN: the story's kept plan has the police car at another size. The shot that shows the car
    // is staged again; the shot that does not is taken.
    const cast = (await loadKeptCast(s.providers.storage, story.projectId))!;
    const car = cast.plan.props.find((p) => p.key === own('police-car'))!;
    expect(car).toBeDefined();
    await saveKeptCast(s.providers.storage, { ...cast, plan: { ...cast.plan, props: cast.plan.props.map((p) => (p === car ? { ...p, sizeVsPerson: p.sizeVsPerson / 2 } : p)) } });
    const resized = await rendered(s, story, on);
    expect(resized.asked.map((x) => x.shots)).toEqual([[two]]);
    expect(resized.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 1, from: edited.id, fresh: [{ shotKey: two, why: `"${own('police-car')}" changed in the plan` }] });

    // 4b. A NOTE FOR ONE SHOT: that shot is staged again and told the note; the other is taken, and told nothing.
    const noted = await rendered(s, story, on, { fixes: { [two]: ['bring the car closer to the judge'] } });
    expect(noted.asked.map((x) => x.shots)).toEqual([[two]]);
    expect(noted.asked[0]!.user).toContain(`- ${two}: bring the car closer to the judge`);
    expect(noted.asked[0]!.user).not.toContain(`SHOT ${one}`);
    expect(noted.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 1, from: resized.id, why: [], fresh: [{ shotKey: two, why: 'sent back with a note' }], written: 2, saved: true });

    // 5. STOPPED MIDWAY. A note sends the first shot back; the render takes the second, asks about the first, and its
    // worker stops at the look judge. Carried on, the job takes what it took (the saved take, though the story's last
    // finished render is no other), asks the choreographer nothing again, and ends as the render it began.
    s.ai.stopAtLook = 1;
    const note = { '*': [`${one}: have the judge look at the clerk`] };
    const stopped = await rendered(s, story, on, { fixes: note, attempts: 2 });
    expect(stopped.asked.map((x) => x.shots)).toEqual([[one]]);
    expect(stopped.asked[0]!.user).toContain(`- ${one}: ${one}: have the judge look at the clerk`);
    expect(stopped.saves).toHaveLength(2);
    expect(stopped.saves[1]!.steps.take).toEqual(stopped.saves[0]!.steps.take);
    expect(stopped.saves[0]!.steps.take).toMatchObject({ mode: 'on', of: 2, wouldKeep: 1, from: noted.id });
    const answers = Object.keys(stopped.saves[0]!.steps).filter((k) => k.startsWith('choreograph.'));
    expect(answers).toHaveLength(1);
    expect(stopped.saves[1]!.steps[answers[0]!]).toEqual(stopped.saves[0]!.steps[answers[0]!]);
    expect(stopped.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 1, from: noted.id, fresh: [{ shotKey: one, why: 'sent back with a note' }], written: 2, saved: true });
    expect((await loadKeptStaging(s.providers.storage, story.projectId))?.renderId).toBe(stopped.id);

    // 6. A MOCK image service (a rehearsal, never a paid render): the story's kept staging is not read, not written
    // and not said, whatever the switch.
    const before = s.watch.touched.length;
    const mock = await rendered(s, story, s.runner('on', { providers: { ...s.providers, image: createProviders(ALL_MOCK).image } }));
    expect(s.watch.touched.slice(before)).toEqual([]);
    expect(mock.report.stagingKept).toBeUndefined();
    expect(mock.kept).toEqual([]);
    expect(Object.keys(mock.steps).filter((k) => k === 'take' || k.startsWith('kept'))).toEqual([]);
    expect(mock.asked.map((x) => x.shots)).toEqual([[one, two]]);
    expect((await loadKeptStaging(s.providers.storage, story.projectId))?.renderId).toBe(stopped.id);
    expect(await s.providers.storage.head(keptStagingKey(story.projectId))).not.toBeNull();

    // 7. A FILE THAT IS NO KEPT STAGING (cut off mid-write, or not this format): nothing is taken, every shot is staged
    // as with the switch off, the render ends as a finished render and keeps a good file for the next.
    await s.providers.storage.put(keptStagingKey(story.projectId), '{"version":1,"projectId":"' + story.projectId + '","shots":{"SH0', { contentType: 'application/json' });
    const broken = await rendered(s, story, on);
    expect(broken.asked.map((x) => x.shots)).toEqual([[one, two]]);
    expect(broken.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 0, from: null, why: [UNREADABLE], written: 2, saved: true });
    expect((await loadKeptStaging(s.providers.storage, story.projectId))?.renderId).toBe(broken.id);
  });

  // One story, render for render, written down so that two commits of this repository can be held against each other:
  // the review of KI-896 held the commit before the change against it this way (the switch off, then on report, then
  // on report with a Judge's notes). It runs only where STAGEKEEP_REVIEW_RECORD names the file to write.
  it.skipIf(!process.env.STAGEKEEP_REVIEW_RECORD)('RECORD: three renders with the switch off, one on report and one on report with notes, written to a file to be held against another commit', { timeout: 1_500_000 }, async () => {
    const s = setup({ batch: true });
    const story = await approvedStory(s);
    s.ai.lowSecond = true;
    const off = s.runner('off', { directReview: true });
    const report = s.runner(undefined, { directReview: true });
    const renders = [await rendered(s, story, off), await rendered(s, story, off), await rendered(s, story, off), await rendered(s, story, report)];
    const [one, two] = renders[2]!.staged.map((x) => x.shotKey) as [string, string];
    renders.push(await rendered(s, story, report, { fixes: { [two]: ['bring the car closer'], '*': [`${one} is too empty`, 'make every scene livelier'] } }));
    await writeFile(process.env.STAGEKEEP_REVIEW_RECORD!, JSON.stringify({ tag: storyTag(story.projectId), renders: renders.map(recordOf) }, null, 1));
  });
});
