import { existsSync } from 'node:fs';
import { AnimationRenderReport, SCOPE_END } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type StageHandler } from '@docengine/pipeline';
import { ALL_MOCK, ProviderError, createProviders, type ImageProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { seedSayWhat } from './channel/say-what-seed.ts';
import { reviseGuide, setProjectChannel } from './channel/service.ts';
import { NARRATOR_DIR, createAnimationRenderStage } from './stage/job.ts';
import { keptCastKey, loadKeptCast, saveKeptCast } from './stage/keep.ts';
import type { ChoreographyOutput } from './stage/schemas.ts';
import { AnimationService } from './stage/service.ts';
import { CAST_KEYS_CHECK, storyTag, tagOf } from './stage/story-keys.ts';
import { plainChunk } from './stage/testing-plain-chunk.ts';
import { needOfPath } from './stage/types.ts';

/**
 * KEYGUARD-1 (KI-895) through the ANIMATION_RENDER job, against a real database with a scripted AI, a priced stand-in
 * for the image service (no paid call, no network), MOCK storage and voice, real Remotion and ffmpeg. A channel's
 * library held every drawing under its key alone, so a second story that asked for "the-judge", "police-car" or
 * "office" got the first story's drawings, and could repaint them in place. Here: story 1 is rendered as it was before
 * the tags (the switch off), and then new stories ask for the same keys with the switch on.
 */

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

/** The channel's narrator, given to Say What?'s guide in this test (as the narrator's own test gives it). */
const NARRATOR = { targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 };
const REAL_PERSON = 'anna-lindqvist';

/**
 * The storyboard's planning calls, and the animation calls scripted: every key the art director and the choreographer
 * say is a plain one.
 */
class StoryAI extends FakeStoryboardAI {
  animationCalls: Record<string, number> = {};
  /** The art director's call is refused: the cast plan is derived by code; the choreographer adds one person to it. */
  refuseArt = false;
  /** The story has the library's labelled real person in it, asked for by her plain key. */
  anna = false;

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    this.animationCalls[req.task] = (this.animationCalls[req.task] ?? 0) + 1;
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      if (this.refuseArt) throw new ProviderError('fake-ai', 'animation.art-direction: the request was refused', false);
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Stockholm, 2011',
        characters: [
          { key: 'the-judge', name: 'The judge', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: true, description: 'a stern woman in her fifties', costume: 'a plain black robe over a white shirt, small round glasses', features: 'grey hair in a bun', role: 'the judge', genericFigure: null },
          ...(this.anna ? [{ key: REAL_PERSON, name: 'A prosecutor', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: true, description: 'a woman in her forties', costume: 'a navy trouser suit and a white blouse', features: 'short dark hair', role: 'the prosecutor', genericFigure: null }] : []),
        ],
        props: [{ key: 'police-car', name: 'Police car', description: 'a single white and blue police car', reuse: true, sizeVsPerson: 0.9 }],
        sets: [{ key: 'office', name: 'Office', description: 'a plain office with a desk and a window', reuse: true, shots: [first] }],
        unseen: [],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] });
    if (req.task === 'animation.cast-recheck') {
      const labels = (req.messages[0]?.images ?? []).map((i) => (i.label ?? '').replace('DRAWING ', ''));
      // Every drawing clean; a claim that one shows the wrong sex does not hold, any other claim made of one does.
      const claim = (drawing: string) => new RegExp(`^CLAIM for DRAWING ${drawing}: (.*)$`, 'm').exec(user)?.[1];
      const seen = (c: string | undefined) => (c === undefined ? null : !c.includes('the person is a'));
      return answer({ drawings: labels.map((drawing) => ({ drawing, otherThings: [], parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 }, drawingDefects: [], carries: [], seen: seen(claim(drawing)) })) });
    }
    if (req.task === 'animation.cast-review') return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] });
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [] });
    if (req.task === 'animation.look-judge') {
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id) => ({ id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    // The choreographer stages the first shot. With an art director's plan: the judge, the labelled person and a clerk
    // it adds, in the office, the police car outside. With none (the plan is code's own): the clerk alone, in the place
    // the plan gives the shot.
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    const first = shots[0]!;
    const w = (i: number) => first.words[Math.min(first.words.length - 1, i)]!;
    const person = (id: string, character: string, x: number, poses: string[] = []) => ({ id, character, subjectKey: null, x, height: 0.6, flip: false, enter: { at: w(0), from: 'none' as const }, exit: null, poses: poses.map((pose) => ({ at: w(3), pose })), talk: [], hops: [], sizeGag: false });
    const out: ChoreographyOutput = {
      scenes: [
        {
          shotKey: first.key,
          set: this.refuseArt ? null : 'office',
          colour: '#f2d9a6',
          actors: this.refuseArt ? [person('clerk', 'court-clerk', 0.6)] : [person('judge', 'the-judge', 0.3, ['point']), ...(this.anna ? [person('anna', REAL_PERSON, 0.55)] : []), person('clerk', 'court-clerk', 0.8)],
          props: this.refuseArt ? [] : [{ id: 'car', prop: 'police-car', height: 0.3, keys: [{ at: w(0), x: 0.5, y: 0.8, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests' }],
          pops: [],
          shapes: [],
          camera: [],
        },
      ],
      newCast: {
        characters: [{ key: 'court-clerk', name: 'A court clerk', subjectKey: null, basis: 'GENERIC', description: 'a young man, a generic court clerk', costume: 'a grey waistcoat over a white shirt, dark trousers', features: 'curly red hair and freckles', role: 'a court clerk', genericFigure: null }],
        poses: this.refuseArt ? [] : [{ character: 'the-judge', pose: 'point', description: null }],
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

/**
 * The MOCK image provider with a price: as far as a render can tell, a real provider (so a story's cast is kept);
 * `creditFor`: the pictures it draws before it refuses every request for want of credit.
 */
function pricedImages(usd: number): { image: ImageProvider; prompts: string[]; fail: { creditFor: number | null } } {
  const inner = createProviders(ALL_MOCK).image;
  const prompts: string[] = [];
  const fail: { creditFor: number | null } = { creditFor: null };
  const image: ImageProvider = {
    info: { kind: 'IMAGE', name: 'fake-images', mock: false, rates: [{ provider: 'fake-images', model: 'fake', unit: 'IMAGES', usdPerUnit: usd }] },
    defaults: { model: 'fake' },
    estimateCostUsd: () => ({ usd, source: 'the test price' }),
    check: () => inner.check(),
    generate: async (req) => {
      prompts.push(req.prompt);
      if (fail.creditFor !== null) {
        if (fail.creditFor <= 0) throw new ProviderError('fake-images', 'the account has insufficient credits (Insufficient available balance.)', false, { status: 402 });
        fail.creditFor--;
      }
      const r = await inner.generate(req);
      return { ...r, costUsd: usd, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: usd } };
    },
  };
  return { image, prompts, fail };
}

function setup(image: ImageProvider) {
  const ai = new StoryAI();
  ai.beats = twoBeats;
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, image };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  /** A runner whose render stage has the switch as given: 'off' is the stage as it was before the tags. */
  const runner = (keyGuard: 'on' | 'off') => {
    const render: StageHandler = createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, renderChunk: plainChunk, keyGuard, narrationAudio: (id) => voice.assemblyAudio(id), ...(browserExecutable ? { browserExecutable } : {}) });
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
  // The estimate as the API makes it (the switch on), and as it is with the switch off (absent here, as for the stage).
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true, keyGuard: 'on' });
  const animationOff = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true });
  return { ai, providers, projects, off: runner('off'), on: runner('on'), voice, storyboards, animation, animationOff };
}
type Setup = ReturnType<typeof setup>;
type Story = { projectId: string; storyboardId: string; version: number };

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice), the project a story of the channel. */
async function approvedStory(s: Setup, channelId: string): Promise<Story> {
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
  await setProjectChannel(db, p.id, channelId);
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

/**
 * Every row of the channel's library as a later look must find it: which rows, which pictures, when last written, which
 * poses.
 */
async function library(channelId: string) {
  const [characters, props, sets] = await Promise.all([
    db.castCharacter.findMany({ where: { channelId }, orderBy: { key: 'asc' }, include: { poses: { orderBy: { poseKey: 'asc' } } } }),
    db.castProp.findMany({ where: { channelId }, orderBy: { key: 'asc' } }),
    db.castSet.findMany({ where: { channelId }, orderBy: { key: 'asc' } }),
  ]);
  return [
    ...characters.map((c) => ({ kind: 'character', key: c.key, id: c.id, pictures: [c.baseAssetId, c.baseOriginalAssetId], status: c.status, basis: c.basis as string, updatedAt: c.updatedAt.toISOString(), poses: c.poses.map((p) => `${p.poseKey} ${p.id} ${p.spriteAssetId} ${p.status} ${p.updatedAt.toISOString()}`) })),
    ...props.map((p) => ({ kind: 'prop', key: p.key, id: p.id, pictures: [p.spriteAssetId, p.originalAssetId], status: p.status, basis: '', updatedAt: p.updatedAt.toISOString(), poses: [] as string[] })),
    ...sets.map((x) => ({ kind: 'set', key: x.key, id: x.id, pictures: [x.imageAssetId, x.originalAssetId], status: x.status, basis: '', updatedAt: x.updatedAt.toISOString(), poses: [] as string[] })),
  ];
}
type Row = Awaited<ReturnType<typeof library>>[number];
const plainOf = (rows: Row[]) => rows.filter((r) => tagOf(r.key) === null);
const under = (rows: Row[], tag: string) => rows.filter((r) => tagOf(r.key) === tag);
const keysOf = (rows: Row[]) => rows.map((r) => r.key).sort();
/**
 * The rows and their pictures, whenever a row's own record was last written (a story's re-check of its own drawing
 * notes its answer on the row).
 */
const drawings = (rows: Row[]) => rows.map(({ updatedAt: _updatedAt, ...r }) => r);

/** Every library key a value shows a picture of (the narrator's and a sourced picture's files are no library keys). */
function shownIn(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    const need = needOfPath(value);
    if (need) out.add(need.key.split('/')[0]!);
  } else if (Array.isArray(value)) for (const x of value) shownIn(x, out);
  else if (value && typeof value === 'object') for (const x of Object.values(value)) shownIn(x, out);
  return out;
}

describe("KEYGUARD-1 (KI-895): each story's drawings are its own, through the render job", () => {
  it("a new story that asks for another story's keys draws and keeps its own under its tag, never reads or writes the other's rows, asks for nothing at its second render; the story from before the tags is as it was; the narrator is the channel's", { timeout: 900_000 }, async () => {
    const priced = pricedImages(0.001);
    const s = setup(priced.image);
    const seeded = await seedSayWhat(db, s.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const channelId = seeded.channelId;
    // The channel's narrator: a guide revision every story of this test is bound to.
    const revised = await reviseGuide(db, channelId, (content) => ({ content: { ...content, profile: { ...content.profile, visual: { ...content.profile.visual, narrator: NARRATOR } } }, note: 'the narrator on screen (test)' }), 'test');
    expect(revised?.content.profile.visual.narrator).toEqual(NARRATOR);

    const render = async (story: Story, runner: JobRunner) => {
      const asked = priced.prompts.length;
      const called = { ...s.ai.animationCalls };
      const { render: r, job } = await s.animation.render(story.projectId, { storyboardId: story.storyboardId, version: story.version, confirm: true, maxCostUsd: 2 }, 'editor');
      await runner.drain();
      // The animation calls this render made of the AI, by task.
      const calls = Object.fromEntries(Object.entries(s.ai.animationCalls).map(([task, n]) => [task, n - (called[task] ?? 0)] as const).filter(([, n]) => n > 0));
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      const row = await db.animationRender.findUniqueOrThrow({ where: { id: r.id } });
      const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
      return { job, done, row, progress, calls, drawn: priced.prompts.slice(asked) };
    };
    const finished = async (story: Story, runner: JobRunner) => {
      const x = await render(story, runner);
      expect(x.done.error).toBeNull();
      expect([x.done.status, x.done.attempts]).toEqual(['SUCCEEDED', 1]);
      const report = AnimationRenderReport.parse(x.row.report);
      const spec = x.row.spec as unknown as { scenes: { id: string; template: string; params: unknown }[]; narrator?: { files: { master: string } } };
      const notes = [...(report.castPlan?.notes ?? []), ...report.scenes.list.flatMap((sc) => sc.notes)];
      return { ...x, report, spec, notes, shown: [...shownIn(spec.scenes)].sort(), check: report.checks.find((c) => c.name === CAST_KEYS_CHECK) };
    };

    // 1. Story 1, rendered as before the tags (the switch off): its drawings are filed under their plain keys.
    const one = await approvedStory(s, channelId);
    const estimateEmpty = await s.animation.estimate(one.projectId, one.storyboardId, one.version);
    const first = await finished(one, s.off);
    expect(first.check).toBeUndefined();
    const story1 = await library(channelId);
    expect(story1.filter((r) => tagOf(r.key) !== null)).toEqual([]);
    expect(keysOf(story1)).toEqual(expect.arrayContaining(['the-judge', 'court-clerk', 'police-car', 'office']));
    expect(first.shown).toEqual(expect.arrayContaining(['the-judge', 'court-clerk', 'office']));
    expect(first.drawn.length).toBeGreaterThan(4);
    expect(first.spec.narrator?.files.master).toBe(`${NARRATOR_DIR}/mascot_front.svg`);
    expect((await loadKeptCast(s.providers.storage, one.projectId))?.guard).toBeUndefined();
    // A labelled real person of story 1's, in the library under her plain key (the judge's row, copied).
    const judge = await db.castCharacter.findUniqueOrThrow({ where: { channelId_key: { channelId, key: 'the-judge' } } });
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...copied } = judge;
    await db.castCharacter.create({ data: { ...copied, key: REAL_PERSON, name: 'Anna Lindqvist', basis: 'REAL_LABELLED', nameLabel: true, genericFigure: 'a generic prosecutor in a navy suit', bbox: copied.bbox as Prisma.InputJsonValue, qa: (copied.qa ?? undefined) as Prisma.InputJsonValue | undefined } });
    // Story 1 rendered again as a re-render of it is today: the switch off, and no row of the library carries a tag yet.
    // What it stages, asks of the AI and spends is what its re-render with the switch on is held against (4).
    const today = await finished(one, s.off);
    expect(today.drawn).toEqual([]);
    expect(today.check).toBeUndefined();
    const plain = plainOf(await library(channelId));
    expect(plain.find((r) => r.key === REAL_PERSON)).toMatchObject({ basis: 'REAL_LABELLED', status: 'APPROVED' });
    expect(plain.find((r) => r.key === 'the-judge')!.poses.length).toBeGreaterThan(0);

    // 2. A new story of the channel asks for the same keys, the labelled person's among them. Its estimate counts every
    // picture as new, as on a channel with no drawings; the old story's own estimate counts its drawings as drawn.
    const two = await approvedStory(s, channelId);
    const tag = storyTag(two.projectId);
    const estimateNew = await s.animation.estimate(two.projectId, two.storyboardId, two.version);
    const estimateOld = await s.animation.estimate(one.projectId, one.storyboardId, one.version);
    expect(estimateNew.newImages).toBe(estimateEmpty.newImages);
    expect(estimateOld.newImages).toBeLessThan(estimateEmpty.newImages);
    // The estimate follows the switch: off, the new story's is counted against the library by plain keys, as its render
    // with the switch off would find it (story 1's drawings as drawn).
    const estimateNewOff = await s.animationOff.estimate(two.projectId, two.storyboardId, two.version);
    expect(estimateNewOff.newImages).toBeLessThan(estimateEmpty.newImages);
    // And the kept plan's mark: a story with a plan kept before the tags (no mark) is one from before the tags for the
    // estimate too, as for its render. (Story 1's kept plan, stored as this story's for the one read, then taken away.)
    const keptOne = (await loadKeptCast(s.providers.storage, one.projectId))!;
    await saveKeptCast(s.providers.storage, { ...keptOne, projectId: two.projectId });
    expect((await s.animation.estimate(two.projectId, two.storyboardId, two.version)).newImages).toBe(estimateNewOff.newImages);
    await s.providers.storage.delete(keptCastKey(two.projectId));
    expect(await loadKeptCast(s.providers.storage, two.projectId)).toBeNull();
    expect((await s.animation.estimate(two.projectId, two.storyboardId, two.version)).newImages).toBe(estimateEmpty.newImages);
    s.ai.anna = true;
    const second = await finished(two, s.on);
    const after = await library(channelId);
    // Not one of story 1's rows was read into the story or written: the same rows, pictures, poses and last-written
    // times.
    expect(plainOf(after)).toEqual(plain);
    // Every drawing it asked for is a row under its own tag; nothing else was added to the library.
    const mine = under(after, tag);
    expect(after.length).toBe(plain.length + mine.length);
    expect(keysOf(mine)).toEqual(expect.arrayContaining([`the-judge-${tag}`, `${REAL_PERSON}-${tag}`, `court-clerk-${tag}`, `police-car-${tag}`, `office-${tag}`]));
    expect(mine.every((r) => r.status === 'APPROVED')).toBe(true);
    expect(mine.find((r) => r.key === `${REAL_PERSON}-${tag}`)!.basis).toBe('GENERIC');
    expect(mine.find((r) => r.key === `the-judge-${tag}`)!.poses.some((p) => p.startsWith('point '))).toBe(true);
    const theirs = new Set(plain.flatMap((r) => r.pictures));
    expect(mine.flatMap((r) => r.pictures).filter((id) => theirs.has(id))).toEqual([]);
    // Every picture the video shows is one of them; the judge, the labelled person and the clerk are all on stage.
    expect(second.shown.length).toBeGreaterThan(4);
    expect(second.shown.filter((k) => tagOf(k) !== tag)).toEqual([]);
    expect(second.shown).toEqual(expect.arrayContaining([`the-judge-${tag}`, `${REAL_PERSON}-${tag}`, `court-clerk-${tag}`, `office-${tag}`]));
    expect(second.notes.filter((n) => /unknown|not one of this story's own keys/.test(n))).toEqual([]);
    expect(second.report.missingCast).toEqual([]);
    expect(second.drawn.length).toBeGreaterThanOrEqual(mine.length);
    // The report says so: its drawings are its own, none redirected.
    expect(second.check).toMatchObject({ ok: true });
    expect(second.check!.detail).toBe(`the story's drawings are its own (tag ${tag}): 0 held under it when the render started, ${mine.length + mine.reduce((n, r) => n + r.poses.length, 0)} made under it in this render, 0 redirected`);
    expect(second.progress).toContain(`Cast keys: this story keeps its own drawings (tag ${tag}): 0 held under it`);
    expect(second.progress.filter((m) => m.includes("is not one of this story's own keys"))).toEqual([]);
    // The narrator is the channel's, as in story 1's render.
    expect(second.spec.narrator?.files.master).toBe(first.spec.narrator!.files.master);
    expect((await loadKeptCast(s.providers.storage, two.projectId))?.guard).toBe(tag);

    // 3. The new story's second render: its kept cast finds its own drawings, and no picture is asked for.
    const calls = s.ai.animationCalls['animation.art-direction'];
    const third = await finished(two, s.on);
    expect(third.drawn).toEqual([]);
    const kept = await library(channelId);
    expect(plainOf(kept)).toEqual(plain);
    expect(drawings(under(kept, tag))).toEqual(drawings(mine));
    expect(kept.length).toBe(after.length);
    const own = under(kept, tag);
    expect(s.ai.animationCalls['animation.art-direction']).toBe(calls);
    expect(third.shown).toEqual(second.shown);
    expect(third.check).toMatchObject({ ok: true });
    expect(third.check!.detail).toMatch(new RegExp(`^the story's drawings are its own \\(tag ${tag}\\): \\d+ held under it when the render started, 0 made under it in this render, 0 redirected$`));
    expect(third.check!.detail).not.toContain(': 0 held');
    expect(third.notes.filter((n) => /unknown|not one of this story's own keys/.test(n))).toEqual([]);

    // 4. Story 1 again, the switch now on: a story from before the tags keeps its plain keys, draws nothing, and leaves
    // the new story's rows alone.
    s.ai.anna = false;
    const fourth = await finished(one, s.on);
    expect(fourth.drawn).toEqual([]);
    expect(fourth.shown).toEqual(first.shown);
    // Held against its re-render before the tags: the same scenes to the letter, not one AI call more of any kind, the
    // choreographer asked as often, and not a cent more.
    expect(fourth.spec.scenes).toEqual(today.spec.scenes);
    expect(Object.entries(fourth.calls).filter(([task, n]) => n > (today.calls[task] ?? 0))).toEqual([]);
    expect(fourth.calls['animation.choreograph']).toBe(today.calls['animation.choreograph']);
    expect(fourth.calls['animation.art-direction']).toBeUndefined();
    expect(Number(fourth.row.costUsd)).toBeLessThanOrEqual(Number(today.row.costUsd));
    expect(fourth.check).toMatchObject({ ok: true, detail: `plain keys as before; ${mine.length} tagged rows of other stories left alone` });
    const later = await library(channelId);
    expect(under(later, tag)).toEqual(own);
    expect(drawings(plainOf(later))).toEqual(drawings(plain));
    expect(keysOf(later)).toEqual(keysOf(after));
    expect((await loadKeptCast(s.providers.storage, one.projectId))?.guard).toBeUndefined();

    // 5. Another new story, its art director refused (the plan is code's own) and the image service out of credit after
    // one picture: the render stops; Retry carries on under the same keys (the staging answer, with its plain keys, is
    // read back from the stopped attempt), and draws no picture a second time.
    const three = await approvedStory(s, channelId);
    const other = storyTag(three.projectId);
    expect(other).not.toBe(tag);
    s.ai.refuseArt = true;
    priced.fail.creditFor = 1;
    const stopped = await render(three, s.on);
    expect(stopped.done.status).toBe('FAILED');
    expect(stopped.done.error).toMatch(/no credit left/);
    const begun = under(await library(channelId), other);
    expect(begun.length).toBeGreaterThan(0);
    priced.fail.creditFor = null;
    const asked = priced.prompts.length;
    await s.projects.retryJob(stopped.job.id, 'editor');
    await s.on.drain();
    const again = await db.job.findFirstOrThrow({ where: { projectId: three.projectId, type: 'ANIMATION_RENDER' }, orderBy: { createdAt: 'desc' } });
    expect(again.error).toBeNull();
    expect(again.status).toBe('SUCCEEDED');
    const fifth = await db.animationRender.findUniqueOrThrow({ where: { id: stopped.row.id } });
    const report = AnimationRenderReport.parse(fifth.report);
    const end = await library(channelId);
    const third3 = under(end, other);
    // The rows drawn before the stop are the rows of the finished render (the same keys, never drawn again).
    for (const r of begun) expect(third3.find((x) => x.key === r.key)).toMatchObject({ id: r.id, pictures: r.pictures });
    const redrawn = priced.prompts.slice(asked).filter((p) => p === stopped.drawn[0]);
    expect(redrawn).toEqual([]);
    expect(keysOf(third3)).toContain(`court-clerk-${other}`);
    const shown = [...shownIn((fifth.spec as unknown as { scenes: unknown[] }).scenes)];
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.filter((k) => tagOf(k) !== other)).toEqual([]);
    expect(shown).toContain(`court-clerk-${other}`);
    expect(report.checks.find((c) => c.name === CAST_KEYS_CHECK)).toMatchObject({ ok: true });
    expect(report.checks.find((c) => c.name === CAST_KEYS_CHECK)!.detail).toMatch(/, 0 redirected$/);
    expect([...(report.castPlan?.notes ?? []), ...report.scenes.list.flatMap((sc) => sc.notes)].filter((n) => /unknown|not one of this story's own keys/.test(n))).toEqual([]);
    expect(report.missingCast).toEqual([]);
    // Two new stories that asked for the same new keys hold two rows each, with their own pictures; the others' rows
    // are as they were.
    const bare = (rows: Row[], t: string) => rows.map((r) => `${r.kind} ${r.key.slice(0, -(t.length + 1))}`);
    const both = bare(third3, other).filter((k) => bare(mine, tag).includes(k));
    expect(both).toContain('character court-clerk');
    const pictures = new Set([...plain, ...mine].flatMap((r) => r.pictures));
    expect(third3.flatMap((r) => r.pictures).filter((id) => pictures.has(id))).toEqual([]);
    expect(plainOf(end)).toEqual(plainOf(later));
    expect(under(end, tag)).toEqual(own);
    expect(end.length).toBe(plainOf(later).length + mine.length + third3.length);
  });
});
