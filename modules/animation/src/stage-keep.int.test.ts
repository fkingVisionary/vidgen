import { existsSync } from 'node:fs';
import { AnimationRenderReport, SCOPE_END, type RenderStageParams } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type StageHandler } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ImageProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { facingAt } from '@docengine/render';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { seedSayWhat } from './channel/say-what-seed.ts';
import { askRedraw, askedOf, triedOf } from './cast/asked.ts';
import { setProjectChannel } from './channel/service.ts';
import { createAnimationRenderStage } from './stage/job.ts';
import { HELD_ENTRY, keptStagingKey, keptStagingOfRenderKey, loadKeptStaging, saveKeptStaging, type KeepStagingMode, type KeptStaging } from './stage/keep-staging.ts';
import type { ChoreographyOutput, SceneOutput } from './stage/schemas.ts';
import { AnimationService } from './stage/service.ts';
import { StorySoundStaging, storySoundKey } from './sfx/preview.ts';
import { directReviewVersion } from './stage/direct-review.ts';
import { CARRY_ON_RULE, POSE_REQUEST_RULE, STRESS_RULE } from './stage/prompts.ts';
import { storyTag, tagged, untagged } from './stage/story-keys.ts';
import { plainChunk } from './stage/testing-plain-chunk.ts';

/**
 * STAGEKEEP-1 (KI-896) through the ANIMATION_RENDER job, against a real database with a scripted AI, a priced stand-in
 * for the image service (no paid call, no network), MOCK storage and voice, real Remotion and ffmpeg. A story's second
 * render asked the choreographer about every shot again, whatever had changed: here a two-shot story is rendered with
 * the switch off, on report and on, and what each render asks of the choreographer, takes of the story's kept staging,
 * keeps for the next and puts in the video is held against the render before it.
 */

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

const CHOREOGRAPH = 'animation.choreograph';
const DIRECT_REVIEW = 'animation.direct-review';
const DIRECTOR_NOTE = 'have the judge turn to the car on the word that names it';
const OWNER_NOTE = 'the judge must stand by the window';
/** The owner's words as a render gets them: for every scene ("*"), though these name one shot. */
const OWNER_ON_TWO = 'The owner watched this story and asked: In SH002 the judge must stand by the window';

/**
 * The storyboard's planning calls, and the animation calls scripted. The choreographer stages every shot it is asked
 * about, the same way each time: the story's first shot with the judge and a clerk it adds in the office, every other
 * shot with the judge and the police car in the street.
 */
class StageAI extends FakeStoryboardAI {
  animationCalls: Record<string, number> = {};
  /** Every call made of the choreographer: what it was told, and the shots it was asked about. */
  asked: { system: string; user: string; shots: string[] }[] = [];
  /** Shots the choreographer gives no scene for, when asked. */
  silent = new Set<string>();
  /** The story's shots in order, as the art director's call lists them. */
  private order: string[] = [];
  /** Called when a render reaches its look judge: the staging is made and saved by then. */
  peek: (() => Promise<void>) | null = null;
  /** The director scores every scene 8, or (`lowAll`) every scene of a read 5 with a note; the shots of each of its reads. */
  lowAll = false;
  reads: string[][] = [];
  /** What the director and the look judge were told, call by call (KI-982). */
  directed: { system: string; user: string }[] = [];
  looked: { system: string; user: string }[] = [];
  /** How many of its next answers for a shot stage nobody in it (they break the channel's people rule). */
  nobody: Record<string, number> = {};
  /** How many of its next answers stage the story's first shot in a place the story does not have. */
  elsewhere = 0;
  /** Set: once the director has read a staging, as many answers for his first shot stage nobody (nobody). */
  nobodyAfterRead = 0;
  /** What the cast review finds fault with, by its item's key without the story's tag ("police-car"). */
  faults: Record<string, string> = {};
  /** Set: after the first shot the judge points, just past the middle of the frame, the car on her right (KI-982). */
  pointsAtCar = false;
  /** Set: the asset QA refuses every new picture of a thing. */
  badThings = false;

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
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
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: this.badThings ? ['its wheels are square'] : [], issues: [] });
    if (req.task === 'animation.cast-recheck') {
      const labels = (req.messages[0]?.images ?? []).map((i) => (i.label ?? '').replace('DRAWING ', ''));
      return answer({ drawings: labels.map((drawing) => ({ drawing, otherThings: [], parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 }, drawingDefects: [], carries: [], seen: null })) });
    }
    if (req.task === 'animation.cast-review') {
      const items = [...user.matchAll(/^(\d+)\. \S+ (\S+)$/gm)].map((m) => ({ item: Number(m[1]), key: m[2]! }));
      const flagged = items.flatMap(({ item, key }) => (this.faults[untagged(key)] ? [{ item, issue: this.faults[untagged(key)]! }] : []));
      return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged, notes: [] });
    }
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [] });
    if (req.task === 'animation.look-judge') {
      await this.peek?.();
      this.looked.push({ system: req.system ?? '', user });
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id) => ({ id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    if (req.task === 'animation.direct-review') {
      const keys = [...user.matchAll(/^## (SH\d+) \(/gm)].map((m) => m[1]!);
      this.reads.push(keys);
      if (this.nobodyAfterRead) this.nobody = { [keys[0]!]: this.nobodyAfterRead };
      this.directed.push({ system: req.system ?? '', user });
      return answer({ scenes: keys.map((shotKey) => (this.lowAll ? { shotKey, score: 5, issues: [DIRECTOR_NOTE] } : { shotKey, score: 8, issues: [] })) });
    }
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    this.asked.push({ system: req.system ?? '', user, shots: shots.map((s) => s.key) });
    const staged = shots.filter((s) => !this.silent.has(s.key));
    const opening = staged.some((s) => s.key === this.order[0]);
    const alone = new Set(staged.filter((s) => (this.nobody[s.key] ?? 0) > 0).map((s) => s.key));
    for (const key of alone) this.nobody[key]! -= 1;
    const out: ChoreographyOutput = {
      scenes: staged.map((shot) => {
        const w = (i: number) => shot.words[Math.min(shot.words.length - 1, i)]!;
        const person = (id: string, character: string, x: number, poses: string[] = []) => ({ id, character, subjectKey: null, x, height: 0.6, flip: false, enter: { at: w(0), from: 'none' as const }, exit: null, poses: poses.map((pose) => ({ at: w(3), pose })), talk: [], hops: [], sizeGag: false });
        if (shot.key === this.order[0]) return { shotKey: shot.key, set: 'office', colour: '#f2d9a6', actors: [person('judge', 'the-judge', 0.3, ['point']), person('clerk', 'court-clerk', 0.75)], props: [], pops: [], shapes: [], camera: [] };
        return { shotKey: shot.key, set: 'street', colour: '#cfe3f2', actors: [this.pointsAtCar ? person('judge', 'the-judge', 0.55, ['point']) : person('judge', 'the-judge', 0.3)], props: [{ id: 'car', prop: 'police-car', height: 0.3, keys: [{ at: w(0), x: this.pointsAtCar ? 0.85 : 0.72, y: 0.9, rotation: 0 }], arc: 0, landing: 'none' as const, placement: 'rests' as const }], pops: [], shapes: [], camera: [] };
      }),
      newCast: {
        characters: opening ? [{ key: 'court-clerk', name: 'A court clerk', subjectKey: null, basis: 'GENERIC', description: 'a young man, a generic court clerk', costume: 'a grey waistcoat over a white shirt, dark trousers', features: 'curly red hair and freckles', role: 'a court clerk', genericFigure: null }] : [],
        poses: opening ? [{ character: 'the-judge', pose: 'point', description: null }] : [],
        props: [],
        sets: [],
      },
    };
    out.scenes = out.scenes.map((scene) => (alone.has(scene.shotKey) ? { ...scene, actors: [] } : scene));
    if (opening && this.elsewhere > 0) {
      this.elsewhere -= 1;
      out.scenes = out.scenes.map((x) => (x.shotKey === this.order[0] ? { ...x, set: 'old-yard' } : x));
    }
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

function setup(keyGuard: 'on' | 'off' = 'on') {
  const priced = pricedImages(0.001);
  const ai = new StageAI();
  ai.beats = twoBeats;
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, image: priced.image };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  /** A runner whose render stage has the switch as given (absent: the stage's own default). KEYGUARD-1 is on unless a test turns it off. */
  const runner = (keepStaging?: KeepStagingMode, directReview = false) => {
    const render: StageHandler = createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, renderChunk: plainChunk, keyGuard, directReview, ...(keepStaging ? { keepStaging } : {}), narrationAudio: (id) => voice.assemblyAudio(id), ...(browserExecutable ? { browserExecutable } : {}) });
    return new JobRunner({
      db,
      queue: new PostgresJobQueue(db),
      projects,
      providers,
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
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true, keyGuard });
  return { ai, priced, providers, projects, voice, storyboards, animation, off: runner('off'), report: runner('report'), on: runner('on'), unset: runner(), reviewed: runner('on', true) };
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
  await s.off.drain();
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  await s.projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, 'editor');
  await s.off.drain();
  await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await s.projects.generateScript(p.id, {}, 'editor');
  await s.off.drain();
  await s.projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
  const { run: number } = await s.voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 20 } }, 'editor');
  await s.off.drain();
  const run = await db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  await s.storyboards.generate(p.id, { narration: { runId: run.id }, selectionRevision: 0, confirm: true }, 'editor');
  await s.off.drain();
  const board = await db.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  // The test's stand-in for a person's approval of the preview (its own rules are the storyboard engine's tests).
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  await setProjectChannel(db, p.id, seeded.channelId);
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

/** A render job's saved progress (jobs.checkpoint), as it is while the render runs. */
type Saved = { version: number; promptVersion: string; job: string; steps: Record<string, unknown> };

/** One render of the story through the job, and everything a later look holds it against. */
async function rendered(s: Setup, story: Story, runner: JobRunner, opts: { fixes?: Record<string, string[]>; before?: (jobId: string) => Promise<void> } = {}) {
  const called = { ...s.ai.animationCalls };
  const asked = s.ai.asked.length;
  const { render: r, job } = await s.animation.render(story.projectId, { storyboardId: story.storyboardId, version: story.version, confirm: true, maxCostUsd: 2 }, 'editor', opts.fixes ? { fixes: opts.fixes } : {});
  await opts.before?.(job.id);
  // The job's saved progress when the render reaches its look judge (it is cleared when the job ends).
  let saved: Saved | null = null;
  s.ai.peek = async () => {
    saved ??= (await db.job.findUniqueOrThrow({ where: { id: job.id } })).checkpoint as Saved | null;
  };
  await runner.drain();
  s.ai.peek = null;
  const calls = Object.fromEntries(Object.entries(s.ai.animationCalls).map(([task, n]) => [task, n - (called[task] ?? 0)] as const).filter(([, n]) => n > 0));
  const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
  const row = await db.animationRender.findUniqueOrThrow({ where: { id: r.id } });
  const events = await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } });
  const progress = events.map((e) => e.message);
  // The dashboard places a running render by its newest note's step: the end note must not fall back to staging.
  for (const e of events.filter((x) => x.message.includes("kept for the story's next render"))) expect((e.data as { step?: string } | null)?.step).toBe('store');
  expect(done.error).toBeNull();
  expect([done.status, done.attempts]).toEqual(['SUCCEEDED', 1]);
  const report = AnimationRenderReport.parse(row.report);
  const spec = row.spec as unknown as { scenes: { id: string; template: string; params: unknown }[] };
  const staged = report.scenes.list.filter((x) => x.shotKey !== null).map((x) => ({ shotKey: x.shotKey!, source: x.source, template: x.template }));
  const steps = (saved as Saved | null)?.steps ?? {};
  return { id: r.id, jobId: job.id, calls, asked: s.ai.asked.slice(asked), report, spec, staged, saved: saved as Saved | null, steps, kept: progress.filter((m) => m.startsWith('Kept staging')), rules: progress.filter((m) => m.startsWith('Staging rules')), progress };
}

const stored = async (s: Setup, key: string) => (await s.providers.storage.head(key)) !== null;
const keptOf = async (s: Setup, story: Story) => (await loadKeptStaging(s.providers.storage, story.projectId))!;
/** The story's kept staging as stored, changed by the test and stored again (the file, and its render's copy). */
async function tamper(s: Setup, story: Story, change: (file: KeptStaging) => void): Promise<KeptStaging> {
  const file = structuredClone(await keptOf(s, story));
  change(file);
  expect(await saveKeptStaging(s.providers.storage, file)).toBe(true);
  return file;
}
/** What a kept record is, apart from which render staged it. */
const recordsOf = (file: KeptStaging) => Object.values(file.shots).map((r) => ({ key: r.key, scene: r.scene, uses: r.uses, poses: r.poses, shown: r.shown }));
const NO_FILE = 'the story has no kept staging yet: all staged';
/** Where the judge and the car stand in a shot's scene at its end, and whether she is mirrored there (facingAt). */
const judgeAndCar = (r: Awaited<ReturnType<typeof rendered>>, shotKey: string) => {
  const { actors, props } = r.spec.scenes.find((x) => x.id === shotKey)!.params as RenderStageParams;
  const judge = actors.find((x) => x.poses.some((pose) => pose.sprite.includes('the-judge')))!;
  const car = props.find((x) => x.sprite.includes('police-car'))!;
  return { carOnHerRight: car.keys.at(-1)!.x > judge.x, mirrored: facingAt(judge, 60_000) };
};
/** Saved steps as two renders can be held against each other: each render files its own pictures (their ids). */
const likeFor = (steps: Record<string, unknown>) => JSON.parse(JSON.stringify(steps).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id')) as Record<string, unknown>;

describe("STAGEKEEP-1 (KI-896): a story's staging is kept between its renders, through the render job", () => {
  it('OFF, REPORT, ROUND TRIP: off keeps and says nothing; report asks every model what off asks, word for word, saves every step off saves, keeps the staging and counts what it would take (M of M); on takes every shot with 0 choreography calls and builds the same scenes; SENT BACK + RESERVE: a note that cannot be staged keeps the earlier staging', { timeout: 1_200_000 }, async () => {
    const s = setup();
    const story = await approvedStory(s);
    const own = (key: string) => tagged(storyTag(story.projectId), key);

    // 1. OFF. The story's first render draws its cast and its second checks the drawings it kept once; its third is
    // what a render of the story asks from then on. Nothing is kept, saved or said.
    const first = await rendered(s, story, s.off);
    const second = await rendered(s, story, s.off);
    const off = await rendered(s, story, s.off);
    for (const r of [first, second, off]) {
      expect(r.report.stagingKept).toBeUndefined();
      expect(r.kept).toEqual([]);
      expect(Object.keys(r.steps).filter((k) => k === 'take' || k.startsWith('kept'))).toEqual([]);
      expect(r.staged.map((x) => x.source)).toEqual(['choreography', 'choreography']);
      // The staging as scripted breaks no rule: no shot goes back to the choreographer in a render of this test.
      expect(r.rules).toEqual([]);
    }
    expect(await stored(s, keptStagingKey(story.projectId))).toBe(false);
    const shots = off.staged.map((x) => x.shotKey);
    const [one, two] = shots as [string, string];
    expect(off.asked.map((a) => a.shots)).toEqual([[one, two]]);
    // What the job has saved by its look judge: the choreographer's answer, the cast sheet's review, the plain maps
    // (the cast plan is the story's kept one from its second render on: no step).
    expect(Object.keys(off.steps).filter((k) => !k.startsWith('choreograph.')).sort()).toEqual(['maps', 'review']);
    expect(Object.keys(off.steps).filter((k) => k.startsWith('choreograph.'))).toHaveLength(1);

    // 2. REPORT. The same story with the switch on report: the choreographer is asked what off asked, word for word;
    // every model is called as often; every step off saved is saved the same; the video's scenes are the same.
    const report1 = await rendered(s, story, s.report);
    expect(report1.asked).toEqual(off.asked);
    expect(report1.calls).toEqual(off.calls);
    const { take: taken1, ...steps1 } = report1.steps;
    expect(taken1).toMatchObject({ mode: 'report', of: 2, wouldKeep: 0, taken: {}, reserve: {}, extras: [] });
    expect(likeFor(steps1)).toEqual(likeFor(off.steps));
    expect([report1.saved?.version, report1.saved?.promptVersion, report1.saved?.job]).toEqual([off.saved?.version, off.saved?.promptVersion, off.saved?.job]);
    expect(report1.spec.scenes).toEqual(off.spec.scenes);
    expect(report1.report.stagingKept).toEqual({ mode: 'report', of: 2, wouldKeep: 0, from: null, why: [NO_FILE], fresh: shots.map((shotKey) => ({ shotKey, why: NO_FILE })), notes: [], written: 2, notWritten: [], saved: true });
    expect(report1.kept).toEqual([
      `Kept staging (report only: every shot is staged as before): 0 of 2 shot(s) would be taken from the story's kept staging (${NO_FILE})`,
      "Kept staging (report only): 2 of 2 shot(s) kept for the story's next render to count against; it stages every shot all the same",
    ]);
    // The file: the story's, and the render's own copy. KEYGUARD-1: a story that keeps its own drawings keeps its
    // staging under its own keys. The clerk an earlier render added is by now a drawing the library holds.
    const kept1 = await keptOf(s, story);
    expect(kept1.renderId).toBe(report1.id);
    expect(await stored(s, keptStagingOfRenderKey(story.projectId, report1.id))).toBe(true);
    expect(Object.keys(kept1.shots)).toEqual(shots);
    const opening = kept1.shots[one]!;
    expect((opening.scene as SceneOutput).actors.map((a) => a.character)).toEqual([own('the-judge'), own('court-clerk')]);
    expect((opening.scene as SceneOutput).set).toBe(own('office'));
    expect(opening.uses.characters[own('court-clerk')]).toBe(HELD_ENTRY);
    expect(opening.uses.poses).toEqual([`${own('the-judge')}/point`]);
    expect([opening.from, opening.round, opening.left, opening.shown]).toEqual([report1.id, 'first', [], { people: 2, props: 0, set: true }]);
    expect(kept1.shots[two]!.shown).toEqual({ people: 1, props: 1, set: true });

    // The second render on report (the stage's own default, no switch given): the same requests again, and M of M
    // would be taken.
    const report2 = await rendered(s, story, s.unset);
    expect(report2.asked).toEqual(off.asked);
    expect(report2.calls).toEqual(off.calls);
    const { take: _taken2, ...steps2 } = report2.steps;
    expect(likeFor(steps2)).toEqual(likeFor(off.steps));
    expect(report2.spec.scenes).toEqual(off.spec.scenes);
    expect(report2.report.stagingKept).toEqual({ mode: 'report', of: 2, wouldKeep: 2, from: report1.id, why: [], fresh: [], notes: [], written: 2, notWritten: [], saved: true });
    expect(report2.kept[0]).toBe("Kept staging (report only: every shot is staged as before): 2 of 2 shot(s) would be taken from the story's kept staging");
    const kept2 = await keptOf(s, story);
    expect(kept2.renderId).toBe(report2.id);
    expect(recordsOf(kept2)).toEqual(recordsOf(kept1));

    // 3. ROUND TRIP, on. Render B on unchanged inputs: no choreography call, every other model called as before, and
    // the video's scenes (people, places, cameras, timings) are render A's.
    const on = await rendered(s, story, s.on);
    expect(on.asked).toEqual([]);
    expect(on.calls[CHOREOGRAPH]).toBeUndefined();
    const { [CHOREOGRAPH]: _asked, ...others } = off.calls;
    expect(on.calls).toEqual(others);
    expect(on.spec.scenes).toEqual(report2.spec.scenes);
    expect(on.spec.scenes).toEqual(off.spec.scenes);
    expect(on.staged).toEqual(off.staged);
    expect(on.rules).toEqual([]);
    expect(on.report.stagingKept).toEqual({ mode: 'on', of: 2, kept: 2, from: report2.id, why: [], fresh: [], notes: [], written: 2, notWritten: [], saved: true });
    expect(on.kept).toEqual(["Kept staging: 2 of 2 shot(s) taken from the story's kept staging with no model call", "Kept staging: 2 of 2 shot(s) kept for the story's next render"]);
    expect(Object.keys(on.steps).filter((k) => k.startsWith('choreograph.'))).toEqual([]);
    // What it keeps for the next render is what it took, each shot still marked with the render that staged it.
    const kept3 = await keptOf(s, story);
    expect(kept3.renderId).toBe(on.id);
    expect(Object.values(kept3.shots).map((r) => [r.from, r.round])).toEqual([[report2.id, 'first'], [report2.id, 'first']]);
    expect(recordsOf(kept3)).toEqual(recordsOf(kept2));

    // 4. SENT BACK + RESERVE (F7, F8). The second shot is sent back with a note: it alone is asked about, told the
    // note; the first is taken from the staging the render before kept (itself made of kept scenes). The choreographer
    // gives no scene for it, so its earlier staging is put back and the report says so.
    s.ai.silent.add(two);
    const sent = await rendered(s, story, s.on, { fixes: { [two]: ['the judge should look at the car'] } });
    s.ai.silent.clear();
    expect(sent.asked.map((a) => a.shots)).toEqual([[two]]);
    expect(sent.asked[0]!.user).toContain('the judge should look at the car');
    // KI-982: a new story's shot sent back is told why, and shown the scene kept of it that the note is about.
    expect(sent.asked[0]!.user).toContain(
      'RE-STAGING: these shots of the last video were sent back with the notes below.\nUnder a shot\'s notes is the staging'
    );
    expect(sent.asked[0]!.user).toContain(`- ${two}: the judge should look at the car\n  staged now: {"set":"`);
    expect(sent.asked[0]!.user).not.toContain(`SHOT ${one}`);
    expect(sent.report.stagingKept).toEqual({ mode: 'on', of: 2, kept: 2, from: on.id, why: [], fresh: [{ shotKey: two, why: 'sent back with a note' }], notes: [`${two}: the note could not be staged; its earlier staging kept`], written: 2, notWritten: [], saved: true });
    expect(sent.kept[0]).toBe("Kept staging: 1 of 2 shot(s) taken from the story's kept staging with no model call; staged again: 1 sent back with a note");
    expect(sent.spec.scenes).toEqual(off.spec.scenes);
    expect(sent.staged).toEqual(off.staged);
    expect(recordsOf(await keptOf(s, story))).toEqual(recordsOf(kept2));
  });

  it("ON from a story's first render: ROUND TRIP with the people it added (CARRIED EXTRAS, POSES); ONE SHOT EDITED and the NET each stage one shot alone; RULE BREAK: a kept scene that breaks a coded rule is staged again alone; a '*' NOTE WITH NO SHOT KEY and a STALE FILE stage everything and say so; OLD CHECKPOINT: a job from before the step pays for nothing again", { timeout: 1_200_000 }, async () => {
    const s = setup();
    const story = await approvedStory(s);
    const own = (key: string) => tagged(storyTag(story.projectId), key);

    // 1. The story's first render, the switch on: there is nothing to take, every shot is staged, and its staging is
    // kept with the clerk the choreographer added and the pose it asked for.
    s.ai.faults = { 'police-car': 'its wheels are square' };
    const a = await rendered(s, story, s.on);
    const shots = a.staged.map((x) => x.shotKey);
    const [one, two] = shots as [string, string];
    expect(a.asked.map((x) => x.shots)).toEqual([[one, two]]);
    expect(a.rules).toEqual([]);
    expect(a.report.stagingKept).toEqual({ mode: 'on', of: 2, kept: 0, from: null, why: [NO_FILE], fresh: shots.map((shotKey) => ({ shotKey, why: NO_FILE })), notes: [], written: 2, notWritten: [], saved: true });
    expect(a.kept[0]).toBe(`Kept staging: 0 of 2 shot(s) taken from the story's kept staging with no model call (${NO_FILE})`);
    const keptA = await keptOf(s, story);
    expect(keptA.extras.map((e) => e.key)).toEqual([own('court-clerk')]);
    expect(keptA.shots[one]!.uses).toMatchObject({ extras: [own('court-clerk')], poses: [] });
    expect(keptA.shots[one]!.poses).toEqual([{ character: own('the-judge'), pose: 'point', description: null }]);

    // 2. ROUND TRIP. Its second render: no choreography call; the clerk comes with the kept staging (F2), the pose is
    // asked for again with its scene and is in the library by now (F9); the scenes built are the first render's.
    // KI-965: its cast review finds fault with the car, as the first render's did, and with the judge. The first render
    // drew the car again; now that a finished video shows them both, neither is, and the report says so.
    expect(a.report.castReview!.flagged).toEqual([{ kind: 'prop', key: own('police-car'), issue: 'its wheels are square', regenerated: true, fixed: true }]);
    const judge = () => db.castCharacter.findFirstOrThrow({ where: { key: own('the-judge') }, select: { baseAssetId: true, poses: { select: { spriteAssetId: true }, orderBy: { poseKey: 'asc' } } } });
    const drawn = { judge: await judge(), pictures: s.priced.prompts.length };
    s.ai.faults = { 'police-car': 'its wheels are square', 'the-judge': 'her robe is another black' };
    const b = await rendered(s, story, s.on);
    s.ai.faults = {};
    expect(b.report.castReview!.flagged.map(({ kind, key, regenerated, fixed, kept }) => ({ kind, key, regenerated, fixed, kept }))).toEqual([
      { kind: 'character', key: own('the-judge'), regenerated: false, fixed: false, kept: true },
      { kind: 'prop', key: own('police-car'), regenerated: false, fixed: false, kept: true },
    ]);
    expect({ judge: await judge(), pictures: s.priced.prompts.length }).toEqual(drawn);
    expect(b.asked).toEqual([]);
    expect(b.calls[CHOREOGRAPH]).toBeUndefined();
    expect(b.rules).toEqual([]);
    expect(b.report.stagingKept).toEqual({ mode: 'on', of: 2, kept: 2, from: a.id, why: [], fresh: [], notes: [], written: 2, notWritten: [], saved: true });
    expect(b.staged).toEqual(a.staged);
    expect(b.spec.scenes).toEqual(a.spec.scenes);
    const keptB = await keptOf(s, story);
    expect(Object.values(keptB.shots).map((r) => [r.from, r.round])).toEqual([[a.id, 'first'], [a.id, 'first']]);
    expect(keptB.extras.map((e) => e.key)).toEqual([own('court-clerk')]);
    expect(keptB.shots[one]!.uses.extras).toEqual([own('court-clerk')]);

    // 3. ONE SHOT EDITED, and the NET (F13). What the choreographer is told of the second shot changed (its key in the
    // file is not today's): it alone is asked about by the first staging. The first shot's kept scene is said to have
    // shown more people than its plan now gives: it is taken, found short, and staged afresh, alone.
    await tamper(s, story, (file) => {
      file.shots[two]!.key = 'what-it-was-told-before';
      file.shots[one]!.shown.people = 9;
    });
    const c = await rendered(s, story, s.on);
    expect(c.asked.map((x) => x.shots)).toEqual([[two], [one]]);
    expect(c.asked[0]!.user).not.toContain(`SHOT ${one}`);
    expect(c.asked[1]!.user).not.toContain(`SHOT ${two}`);
    expect(c.report.stagingKept).toEqual({ mode: 'on', of: 2, kept: 0, from: b.id, why: [], fresh: [{ shotKey: two, why: 'what the choreographer is told of it changed' }], notes: [`${one}: its kept scene shows fewer people than it did; staged afresh`], written: 2, notWritten: [], saved: true });
    expect(c.kept).toEqual([
      "Kept staging: 1 of 2 shot(s) taken from the story's kept staging with no model call; staged again: 1 what the choreographer is told of it changed",
      'Kept staging: 1 taken shot(s) lost what their kept scene gave and were staged afresh (1 answered)',
      "Kept staging: 2 of 2 shot(s) kept for the story's next render",
    ]);
    expect(Object.keys(c.steps).filter((k) => k.startsWith('kept'))).toHaveLength(1);
    expect(c.spec.scenes).toEqual(b.spec.scenes);
    const keptC = await keptOf(s, story);
    expect(Object.values(keptC.shots).map((r) => [r.from, r.round])).toEqual([[c.id, 'net'], [c.id, 'first']]);
    expect(keptC.shots[one]!.shown.people).toBe(2);

    // 4. RULE BREAK. The second shot's kept scene has nobody in it (the channel's people rule): it is taken with no
    // call, planned, built and checked as any answer is, and the check sends that shot alone back to the choreographer.
    await tamper(s, story, (file) => {
      const record = file.shots[two]!;
      record.scene = { ...(record.scene as SceneOutput), actors: [] };
      record.uses = { ...record.uses, characters: {}, poses: [] };
      record.shown.people = 0;
    });
    const d = await rendered(s, story, s.on);
    expect(d.asked.map((x) => x.shots)).toEqual([[two]]);
    expect(d.asked[0]!.user).toContain('PEOPLE: nobody is on screen');
    expect(d.rules[0]).toContain(`Staging rules: 1 shot(s) break one before the render (${two} people): re-staged with the reasons`);
    expect(d.report.stagingKept).toEqual({ mode: 'on', of: 2, kept: 1, from: c.id, why: [], fresh: [], notes: [`${two}: its kept scene was staged again by the choreographer in the "precheck" round`], written: 2, notWritten: [], saved: true });
    expect(d.kept[0]).toBe("Kept staging: 2 of 2 shot(s) taken from the story's kept staging with no model call");
    expect(d.spec.scenes).toEqual(b.spec.scenes);
    const keptD = await keptOf(s, story);
    expect(Object.values(keptD.shots).map((r) => [r.from, r.round])).toEqual([[c.id, 'net'], [d.id, 'precheck']]);
    expect((keptD.shots[two]!.scene as SceneOutput).actors.map((x) => x.character)).toEqual([own('the-judge')]);

    // 5. A '*' NOTE WITH NO SHOT KEY: every scene is staged again, told the note, and the line says so.
    // KI-966: before it, the owner asks for the judge and the car again: the price counts the judge, her pose and the car,
    // the render draws them told why, and says so. The car's new picture fails its check, so the old one stays.
    const estimate = () => s.animation.estimate(story.projectId, story.storyboardId, story.version);
    const quiet = await estimate();
    expect(quiet.askedRedraws).toBeUndefined();
    const things = () => db.castProp.findFirstOrThrow({ where: { key: own('police-car') }, select: { id: true, spriteAssetId: true, qa: true } });
    const [person, car] = [await db.castCharacter.findFirstOrThrow({ where: { key: own('the-judge') } }), await things()];
    const judged = await judge();
    await askRedraw(db, 'say-what', { kind: 'character', id: person.id, note: 'her collar is torn' }, 'editor');
    await askRedraw(db, 'say-what', { kind: 'prop', id: car.id, note: 'it has three wheels' }, 'editor');
    const priced = await estimate();
    expect(priced.askedRedraws).toBe(1 + judged.poses.length + 1);
    expect(priced.newImages).toBe(quiet.newImages + priced.askedRedraws!);
    const painted = s.priced.prompts.length;
    s.ai.badThings = true;
    // The cast review then finds something else wrong with the new judge: drawn once more, told both.
    s.ai.faults = { 'the-judge': 'a robe of another colour' };
    const e = await rendered(s, story, s.on, { fixes: { '*': ['make every scene livelier'] } });
    s.ai.badThings = false;
    s.ai.faults = {};
    expect(e.report.castReview!.flagged).toEqual([expect.objectContaining({ kind: 'character', key: own('the-judge'), regenerated: true, fixed: true })]);
    expect(e.report.castReview!.asked).toEqual([
      { kind: 'character', key: own('the-judge'), note: 'her collar is torn', drawn: true },
      { kind: 'prop', key: own('police-car'), note: 'it has three wheels', drawn: false },
    ]);
    const told = s.priced.prompts.slice(painted);
    expect(told.filter((p) => p.includes('her collar is torn')).map((p) => p.includes('a robe of another colour'))).toEqual([false, true]);
    expect(told.some((p) => p.includes('it has three wheels'))).toBe(true);
    const redrawn = await judge();
    expect(redrawn.baseAssetId).not.toBe(judged.baseAssetId);
    expect(redrawn.poses).toHaveLength(judged.poses.length);
    for (const p of redrawn.poses) expect(judged.poses.map((x) => x.spriteAssetId)).not.toContain(p.spriteAssetId);
    const kept = await things();
    expect(kept.spriteAssetId).toBe(car.spriteAssetId);
    expect([askedOf(kept.qa), triedOf(kept.qa)]).toEqual([null, { note: 'it has three wheels', at: expect.any(String), renderId: e.id, drawn: false }]);
    // Asked once, drawn once: the next render's price has none of it.
    expect((await estimate()).askedRedraws).toBeUndefined();
    expect(e.asked.map((x) => x.shots)).toEqual([[one, two]]);
    expect(e.asked[0]!.user).toContain('make every scene livelier');
    expect(e.report.stagingKept).toEqual({ mode: 'on', of: 2, kept: 0, from: d.id, why: ['the note was for every scene: all staged again'], fresh: shots.map((shotKey) => ({ shotKey, why: 'the note was for every scene' })), notes: [], written: 2, notWritten: [], saved: true });
    expect(e.kept[0]).toBe("Kept staging: 0 of 2 shot(s) taken from the story's kept staging with no model call (the note was for every scene: all staged again)");

    // 6. STALE FILE (F6). The file is not the last finished render's (a failed write left an older one behind): nothing
    // of it is taken.
    const elsewhere = '00000000-0000-4000-8000-000000000000';
    await tamper(s, story, (file) => {
      file.renderId = elsewhere;
    });
    const f = await rendered(s, story, s.on);
    const stale = `the kept staging is from render ${elsewhere}, not from the last finished render: all staged`;
    expect(f.asked.map((x) => x.shots)).toEqual([[one, two]]);
    expect(f.report.stagingKept).toEqual({ mode: 'on', of: 2, kept: 0, from: elsewhere, why: [stale], fresh: shots.map((shotKey) => ({ shotKey, why: stale })), notes: [], written: 2, notWritten: [], saved: true });
    expect((await keptOf(s, story)).renderId).toBe(f.id);

    // 7. OLD CHECKPOINT (F5). A render job that began before the take step existed: its saved progress has the
    // choreographer's answers and no take. Carried on, it is not asked the new step (asking would drop the answers it
    // saved after it): it takes nothing of a kept staging it could take, and pays the choreographer for nothing again.
    // KI-896 (K-1): it noted nothing of what its choreographer was told when those answers were given, so nothing says
    // they answer what the choreographer is told today: no shot of it is kept, no file is written, and the story's
    // kept staging is left as the render before it wrote it.
    const before = f.saved!;
    expect(Object.keys(before.steps)).toContain('take');
    const answered = Object.keys(before.steps).filter((k) => k.startsWith('choreograph.'));
    expect(answered).toHaveLength(1);
    const old: Saved = { ...before, steps: Object.fromEntries(Object.entries(before.steps).filter(([k]) => answered.includes(k))) };
    const g = await rendered(s, story, s.on, { before: async (jobId) => void (await db.job.update({ where: { id: jobId }, data: { checkpoint: old as unknown as Prisma.InputJsonValue } })) });
    expect(g.asked).toEqual([]);
    expect(g.calls[CHOREOGRAPH]).toBeUndefined();
    const unknown = 'this job did not note what its choreographer was told when it began';
    expect(g.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 0, from: null, why: ['this job began before the staging was kept: all staged as before'], written: 0, notWritten: shots.map((shotKey) => ({ shotKey, why: unknown })), saved: false });
    expect((await keptOf(s, story)).renderId).toBe(f.id);
    expect(Object.keys(g.steps)).not.toContain('take');
    expect(Object.keys(g.steps)).toEqual(expect.arrayContaining(answered));
    expect(g.steps[answered[0]!]).toEqual(before.steps[answered[0]!]);
    expect(g.spec.scenes).toEqual(f.spec.scenes);
  });

  it("DIRECTOR'S READ (F10): a kept scene comes with the director's read of it and is not read again; the report holds that read as kept and says the one under the bar; a scene staged again after its read is kept with no read, and read, alone, by the next render", { timeout: 900_000 }, async () => {
    const s = setup();
    const story = await approvedStory(s);
    // KI-982: a new story's reads are of its own words, and are kept and held under their version.
    const version = directReviewVersion(true);

    // 1. The story's first render: the director reads both scenes and scores both under its bar; it sends back the one
    // its share allows (the first of two equally low), and the choreographer stages that one again with its note. The
    // second scene is kept with the read it had. KI-896 (K-8): the first is kept with no read: the scene kept is the
    // one staged again, which nobody read (it was kept with the read of the scene it replaced, so no later render
    // read it).
    s.ai.lowAll = true;
    const a = await rendered(s, story, s.reviewed);
    s.ai.lowAll = false;
    const shots = a.staged.map((x) => x.shotKey);
    const [one, two] = shots as [string, string];
    expect(s.ai.reads).toEqual([[one, two]]);
    expect(a.asked.map((x) => x.shots)).toEqual([[one, two], [one]]);
    expect(a.asked[1]!.user).toContain(DIRECTOR_NOTE);
    expect(a.report.director).toMatchObject({ bar: 7, scores: [{ shotKey: one, score: 5, issues: [DIRECTOR_NOTE] }, { shotKey: two, score: 5, issues: [DIRECTOR_NOTE] }], sentBack: [one], restaged: [one] });
    const keptA = await keptOf(s, story);
    expect(Object.values(keptA.shots).map((r) => [r.round, r.director])).toEqual([['director', null], ['first', { version, score: 5, issues: [DIRECTOR_NOTE], sentBack: false }]]);

    // 2. Its second render: both scenes are taken, and the choreographer is asked nothing. The second scene comes with
    // its read: it is not read again, the report holds that read as a kept one, and as it is under the bar it is said
    // by its key (it is not staged again: that is off). The first scene, staged again in the render before and read by
    // nobody since, is read now, alone.
    const under = `${two} (5): kept scene(s) the director scored under 7 in an earlier render; not staged again`;
    s.ai.reads = [];
    const b = await rendered(s, story, s.reviewed);
    expect(b.asked).toEqual([]);
    expect(b.calls[CHOREOGRAPH]).toBeUndefined();
    expect(s.ai.reads).toEqual([[one]]);
    expect(b.calls[DIRECT_REVIEW]).toBe(1);
    expect(b.report.director).toEqual({ bar: 7, scores: [{ shotKey: one, score: 8, issues: [] }, { shotKey: two, score: 5, issues: [DIRECTOR_NOTE], kept: true }], sentBack: [], restaged: [], notes: [under] });
    expect(b.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 2, from: a.id, fresh: [] });
    expect(b.spec.scenes).toEqual(a.spec.scenes);
    // The reads are kept on with the scenes: the first with the read it has now, the second with the one it came with.
    const keptB = await keptOf(s, story);
    expect(Object.values(keptB.shots).map((r) => [r.round, r.director])).toEqual([['director', { version, score: 8, issues: [], sentBack: false }], ['first', { version, score: 5, issues: [DIRECTOR_NOTE], sentBack: false }]]);

    // 3. The first shot is told something new: it alone is staged again and it alone is read by the director; the
    // second scene's kept read stands in the report beside the new one.
    await tamper(s, story, (file) => {
      file.shots[one]!.key = 'what-it-was-told-before';
    });
    s.ai.reads = [];
    const c = await rendered(s, story, s.reviewed);
    expect(c.asked.map((x) => x.shots)).toEqual([[one]]);
    expect(s.ai.reads).toEqual([[one]]);
    expect(c.report.director).toEqual({ bar: 7, scores: [{ shotKey: one, score: 8, issues: [] }, { shotKey: two, score: 5, issues: [DIRECTOR_NOTE], kept: true }], sentBack: [], restaged: [], notes: [under] });
    expect(c.report.stagingKept).toMatchObject({ mode: 'on', of: 2, kept: 1, from: b.id, fresh: [{ shotKey: one, why: 'what the choreographer is told of it changed' }] });
  });

  it("KI-982: a new story's calls say what a shot is for and why it is staged again; its sound is kept", { timeout: 1_200_000 }, async () => {
    const s = setup();
    const story = await approvedStory(s);
    const own = (key: string) => tagged(storyTag(story.projectId), key);

    // 1. The director sends the first shot back; staged by his note it has nobody in it, twice: once in his round and
    // once in the staging check's first.
    s.ai.lowAll = true;
    s.ai.nobodyAfterRead = 2;
    const a = await rendered(s, story, s.reviewed);
    s.ai.lowAll = false;
    const [one, two] = a.staged.map((x) => x.shotKey) as [string, string];
    expect(a.asked.map((x) => x.shots)).toEqual([[one, two], [one], [one], [one]]);
    const [first, director, rule, again] = a.asked.map((x) => x.user) as [string, string, string, string];
    const rules = [STRESS_RULE, CARRY_ON_RULE, POSE_REQUEST_RULE];
    for (const { system } of a.asked) for (const words of rules) expect(system.split(words).length - 1).toBe(1);
    expect(first).not.toContain('RE-STAGING');

    // The director's round: his reason, his note, and the staging he read.
    expect(director).toContain(
      'RE-STAGING: the director read these shots as staged, before anything was drawn, and sends them back',
    );
    expect(director).toContain('Change only what the notes need and keep everything else as it is');
    const place = `staged now: {"set":"${own('office')}","colour":"#f2d9a6"`;
    expect(director).toContain(`- ${one}: ${DIRECTOR_NOTE}\n  ${place},"actors":[{"id":"judge","character":"${own('the-judge')}"`);
    // The staging check's first round: the rule, the staging that broke it (nobody in it), and his note is still asked.
    expect(rule).toContain(
      'RE-STAGING: as staged, and before anything is rendered, these shots break a rule of the stage',
    );
    expect(rule).toContain('Code moves people a little for spacing');
    expect(rule).toMatch(new RegExp(`- ${one}: .*PEOPLE: nobody is on screen.*; ALREADY ASKED OF THIS SHOT`));
    expect(rule).toContain(`still to be kept: ${DIRECTOR_NOTE}\n  ${place}`);
    expect(/staged now: (.*)/.exec(rule)![1]).not.toContain('"actors"');
    // Its second: not to be repeated, nothing said of keeping the rest, and the note is there yet.
    expect(again).toContain('RE-STAGING: this staging broke the rule, do not repeat it.');
    expect(again).not.toContain('keep everything else');
    expect(again).toContain(`ALREADY ASKED OF THIS SHOT, still to be kept: ${DIRECTOR_NOTE}`);
    expect(again).toContain('PEOPLE: nobody is on screen');
    // Each round shows and names its own shots alone, and none says the video was judged.
    for (const user of [director, rule, again]) {
      expect(user).not.toContain(`- ${two}: `);
      expect(user).not.toContain('judged below the bar');
      expect(user.split('staged now: ').length - 1).toBe(1);
    }
    expect(a.report.director).toMatchObject({ sentBack: [one], restaged: [one] });

    // What the director and the look judge were told.
    expect(s.ai.directed).toHaveLength(1);
    expect(s.ai.directed[0]!.user).toContain("\nThe story's people: The judge; A court clerk\n");
    expect(s.ai.directed[0]!.user).toContain("\nThe story's things: Police car\nThe story's places: Office; Street\n");
    expect(s.ai.directed[0]!.system).toContain('Ask for a different place, not a turn.');
    expect(s.ai.looked[0]!.system).toContain('Judge onBrief first against what is heard and what must be shown');
    expect(s.ai.looked[0]!.user).toMatch(new RegExp(`^- ${one} \\(shot ${one}\\): (must show: .* \\| )?heard: "`, 'm'));
    // Its saved progress is under its own words.
    expect(a.saved!.promptVersion).toMatch(/\+new-story-1\+heard-1$/);

    // 2. Its sound: what the mix planned it from is beside the render, whole, and names the narration it is timed to.
    const board = await db.storyboard.findUniqueOrThrow({ where: { id: story.storyboardId } });
    const soundOf = async (id: string) => StorySoundStaging.parse(
      JSON.parse(Buffer.from(await s.providers.storage.get(storySoundKey(story.projectId, id))).toString('utf8'))
    );
    const kept = await soundOf(a.id);
    expect(kept).toMatchObject({
      projectId: story.projectId,
      renderId: a.id,
      storyboardId: story.storyboardId,
      storyboardVersion: story.version,
      voiceAssemblyId: board.voiceAssemblyId,
      mock: true,
    });
    expect(kept.scenes.filter((x) => x.shotKey).map((x) => x.shotKey)).toEqual([one, two]);
    expect(kept.words.length).toBeGreaterThan(10);
    expect(kept.scenes.at(-1)!.endMs).toBeLessThanOrEqual(kept.durationMs);

    // 3. The owner sends the first shot back, and the director marks its new staging down again. One pose is by now
    // recorded as drawn facing left (as its check would record it); the shot is first staged in a place the story does
    // not have. And a sound record that cannot be stored: the render is finished all the same (rendered() holds it to
    // be), and says so.
    const point = await db.castPose.findFirstOrThrow({
      where: { poseKey: 'point', character: { key: own('the-judge') } },
      select: { id: true, qa: true },
    });
    const recorded = { ...(point.qa as Record<string, unknown>), faces: 'left' } as Prisma.InputJsonValue;
    await db.castPose.update({ where: { id: point.id }, data: { qa: recorded } });
    const put = s.providers.storage.put.bind(s.providers.storage);
    s.providers.storage.put = async (key, ...rest) => {
      if (key.includes('/sound/')) throw new Error('refused (test)');
      return put(key, ...rest);
    };
    s.ai.nobodyAfterRead = 0;
    s.ai.lowAll = true;
    s.ai.elsewhere = 1;
    const b = await rendered(s, story, s.reviewed, { fixes: { [one]: [OWNER_NOTE] } });
    s.ai.lowAll = false;
    s.providers.storage.put = put;
    expect(b.progress).toContain(
      "The record of this story's sound could not be stored; the video is not changed by it"
    );
    expect(a.progress.join()).not.toContain('could not be stored');
    expect(await stored(s, storySoundKey(story.projectId, b.id))).toBe(false);

    // What the owner asked for is in every round: the first staging, the director's reading of it, and his own round,
    // which would have been told his note alone.
    expect(b.asked.map((x) => x.shots)).toEqual([[one], [one]]);
    expect(b.asked[0]!.user).toContain(`- ${one}: ${OWNER_NOTE}\n  ${place}`);
    expect(s.ai.directed).toHaveLength(2);
    expect(s.ai.directed[0]!.user).not.toContain('Sent back with');
    expect(s.ai.directed[1]!.user).toContain(`\nSent back with this asked of this scene: ${OWNER_NOTE}\nStaging:`);
    expect(b.asked[1]!.user).toContain(
      `- ${one}: ${DIRECTOR_NOTE}; ALREADY ASKED OF THIS SHOT, still to be kept: ${OWNER_NOTE}\n  staged now: `,
    );
    // The staging he read is shown without the place nobody has, and the choreographer is told to take another.
    expect(/staged now: (.*)/.exec(b.asked[1]!.user)![1]).not.toContain('"set"');
    expect(b.asked[1]!.user).toContain(']}\n  its set is left out of that: it cannot be used now. Choose a set of the');
    for (const { user } of [...a.asked, b.asked[0]!]) expect(user).not.toContain('its set is left out');

    // 4. The pose recorded facing left is mirrored for the video, and the report lists the mirrored drawing: the cold
    // open and the still under a transition are drawn again from the files it lists.
    const mirrored = /1 drawing\(s\) made facing or heading left, mirrored .*the-judge[^/]*\/point/;
    expect(b.progress.join('\n')).toMatch(mirrored);
    expect(a.progress.join('\n')).not.toContain('made facing or heading left');
    const path = `cast/characters/${own('the-judge')}/point.png`;
    const listed = (r: typeof a) => r.report.publicFiles!.find((f) => f.path === path)!.storageKey;
    expect(listed(a)).not.toContain('/headed/');
    expect(listed(b)).toContain('/headed/');
    const pixels = async (key: string, flopped: boolean) => {
      const drawing = sharp(await s.providers.storage.get(key)).ensureAlpha();
      return (flopped ? drawing.flop() : drawing).raw().toBuffer();
    };
    const [asDrawn, wanted, inReport] = [
      await pixels(listed(a), false),
      await pixels(listed(a), true),
      await pixels(listed(b), false),
    ];
    expect(asDrawn.equals(wanted)).toBe(false);
    expect(inReport.equals(wanted)).toBe(true);
    // Every other drawing both renders used is listed as the library holds it.
    const files = (r: typeof a) => new Map(r.report.publicFiles!.map((f) => [f.path, f.storageKey] as const));
    const [inA, inB] = [files(a), files(b)];
    for (const [file, key] of inA) if (file !== path && inB.has(file)) expect(inB.get(file)).toBe(key);
  });

  it("KI-982: the owner's words on one shot of a new story are asked of that shot alone, in every round", { timeout: 900_000 }, async () => {
    const s = setup();
    const story = await approvedStory(s);
    // The first shot goes through every round: the director sends it back, and the staging check does twice.
    s.ai.lowAll = true;
    s.ai.nobodyAfterRead = 2;
    s.ai.pointsAtCar = true;
    const a = await rendered(s, story, s.reviewed, { fixes: { '*': [OWNER_ON_TWO] } });
    const [one, two] = a.staged.map((x) => x.shotKey) as [string, string];
    expect([one, two]).toEqual(['SH001', 'SH002']);
    // Its drawings are asked for looking right: with no record of it, whoever points at the car is turned to it.
    expect(judgeAndCar(a, two)).toEqual({ carOnHerRight: true, mirrored: false });
    expect(a.asked.map((x) => x.shots)).toEqual([[one, two], [one], [one], [one]]);
    const [first, ...later] = a.asked.map((x) => x.user) as [string, ...string[]];
    expect(first).toContain(`- ${two}: ${OWNER_ON_TWO}`);
    expect(first.split(OWNER_ON_TWO).length - 1).toBe(1);
    for (const user of later) expect(user).not.toContain('The owner watched');
    expect(later[1]).toContain(`ALREADY ASKED OF THIS SHOT, still to be kept: ${DIRECTOR_NOTE}`);
    // The director reads it at its own scene, and nothing is said to be asked of every scene.
    const read = s.ai.directed[0]!.user;
    expect(read.split('Sent back with').length - 1).toBe(1);
    const itsScene = read.slice(read.indexOf(`## ${two} `));
    expect(itsScene).toContain(`\nSent back with this asked of this scene: ${OWNER_ON_TWO}\n`);
  });

  it('KI-982: a story that is no new one (the key guard off) is told what it always was, in every round', { timeout: 900_000 }, async () => {
    const s = setup('off');
    const story = await approvedStory(s);
    s.ai.lowAll = true;
    s.ai.nobodyAfterRead = 2;
    s.ai.pointsAtCar = true;
    const a = await rendered(s, story, s.reviewed, { fixes: { '*': [OWNER_ON_TWO] } });
    const [one, two] = a.staged.map((x) => x.shotKey) as [string, string];
    expect(a.saved!.promptVersion).not.toMatch(/new-story|heard/);
    expect(a.asked.map((x) => x.shots)).toEqual([[one, two], [one], [one], [one]]);
    const OLD_HEAD = 'RE-STAGING: these shots were rendered and judged below the bar. Stage them again and FIX:';
    const NEW_WORDS = /staged now|ALREADY ASKED|camera asked|stressed: |said: /;
    for (const { system, user } of a.asked) {
      for (const words of [STRESS_RULE, CARRY_ON_RULE, POSE_REQUEST_RULE]) expect(system).not.toContain(words);
      expect(user).not.toMatch(NEW_WORDS);
    }
    for (const { user } of a.asked) expect(user).toContain(OLD_HEAD);
    // Its first staging has a note for every scene at every shot, whatever shot it names; no later round has it.
    for (const key of [one, two]) expect(a.asked[0]!.user).toContain(`- ${key}: ${OWNER_ON_TWO}`);
    for (const { user } of a.asked.slice(1)) expect(user).not.toContain('The owner watched');
    expect(s.ai.directed[0]!.user).not.toMatch(/The story's |Purpose: |Mood: |Sent back with/);
    expect(s.ai.looked[0]!.user).not.toContain('heard: "');
    // The director's read of its second shot is kept under the version it always had.
    expect((await keptOf(s, story)).shots[two]!.director!.version).toBe('direct-review-2');

    // Which way her drawing looks nobody knows: she is faced as she always was, not turned to the car she points at.
    expect(judgeAndCar(a, two)).toEqual({ carOnHerRight: true, mirrored: true });
    // Once its check has recorded it, she is turned to it, in a staging kept from before.
    const point = await db.castPose.findFirstOrThrow({
      where: { poseKey: 'point', character: { key: 'the-judge' } },
      select: { id: true, qa: true },
    });
    const recorded = { ...(point.qa as Record<string, unknown>), faces: 'right' } as Prisma.InputJsonValue;
    await db.castPose.update({ where: { id: point.id }, data: { qa: recorded } });
    s.ai.lowAll = false;
    const b = await rendered(s, story, s.on);
    expect(b.asked).toEqual([]);
    expect(judgeAndCar(b, two)).toEqual({ carOnHerRight: true, mirrored: false });
  });
});
