import { existsSync } from 'node:fs';
import { AnimationRenderReport, SCOPE_END } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type StageHandler } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it, vi } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { setProjectChannel } from '../channel/service.ts';
import { SampleService } from '../sample/service.ts';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { createAnimationRenderStage } from './job.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { AnimationService } from './service.ts';
import { plainChunk } from './testing-plain-chunk.ts';

/**
 * Said and shown through the ANIMATION_RENDER job, attacked (SHOWN-1, KI-901: the second engineer's cases), against a
 * real database with MOCK images, storage and voice, a scripted AI, real Remotion and ffmpeg. The check reads the very
 * scenes the heard words are read over (the planned ones), whose times are not the built scenes' once a title scene is
 * first; a render with the check and one where it gives nothing are the same render but for the check, its notes and
 * its line (the scenes, every request to the model, the stored report, the progress), and so are two in which a
 * staging rule is broken and shots go back to be staged again (the fix is off); a check that throws on every
 * build is said once and fails nothing; a render that fails after its scenes were staged and is taken up again reports
 * the same check, asking the choreographer nothing twice; and a channel's sample carries no 'shown' check at all
 * (absent, which is not a pass).
 */

type Times = readonly { id: string; startMs: number; endMs: number }[];
/**
 * The job's check as it was read: how often, and what it was given each time; made to throw while `throws` is set, and
 * to give nothing (as if the job never read it) while `nothing` is; and the scenes the heard words were read over.
 */
const spy = vi.hoisted(() => ({ throws: false, nothing: false, calls: 0, inputs: [] as { clock: Times; scenes: Times }[], heard: [] as unknown[] }));
vi.mock('./shown.ts', async (original) => {
  const real = await original<typeof import('./shown.ts')>();
  return {
    ...real,
    shownFlags: (input: Parameters<typeof real.shownFlags>[0]) => {
      spy.calls++;
      spy.inputs.push({ clock: input.clock, scenes: input.scenes });
      if (spy.throws) throw new Error('the shown check broke (test)');
      if (spy.nothing) return null as unknown as ReturnType<typeof real.shownFlags>;
      return real.shownFlags(input);
    },
  };
});
vi.mock('./closeups.ts', async (original) => {
  const real = await original<typeof import('./closeups.ts')>();
  return {
    ...real,
    heardOver: (...args: Parameters<typeof real.heardOver>) => {
      spy.heard.push(args[0]);
      return real.heardOver(...args);
    },
  };
});

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

const MUST_SHOW = 'A brass telescope on the quay';
const TELESCOPE = 'brass-telescope';

/** The storyboard's planning calls, and the animation calls scripted: every picture passes, every scene looks fine. */
class FakeRenderAI extends FakeStoryboardAI {
  /** Every animation request a render made, as the model was sent it. */
  readonly requests: { task: string; system: string; user: string }[] = [];
  /** The animation calls made, by task. */
  readonly byTask: Record<string, number> = {};
  /** The shots the choreographer leaves with nobody on stage, however often it is asked: a staging rule broken. */
  readonly nobody = new Set<string>();

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    this.byTask[req.task] = (this.byTask[req.task] ?? 0) + 1;
    const user = req.messages.map((m) => m.content).join('\n');
    this.requests.push({ task: req.task, system: req.system ?? '', user });
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Haarlem, 1637',
        characters: [{ key: 'bulb-trader', name: 'A bulb trader', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a plump middle-aged man', costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a forked beard and red cheeks', role: 'an anonymous trader', genericFigure: null }],
        props: [
          { key: 'tulip-bulb', name: 'Tulip bulb', description: 'a single brown tulip bulb with a pale tip', reuse: false, sizeVsPerson: 0.12 },
          // In the cast plan, asked for by every shot's brief of the story, and staged by nobody.
          { key: TELESCOPE, name: 'Brass telescope', description: 'a small brass telescope on a wooden stand', reuse: false, sizeVsPerson: 0.25 },
        ],
        sets: [{ key: 'quay-at-dusk', name: 'Quay', description: 'an empty canal quay with brick houses', reuse: false, shots: [first] }],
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
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id) => ({ id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    // The choreographer: every shot staged with the trader, a bulb that falls, a pop and a punch-in; never the
    // telescope.
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    const out: ChoreographyOutput = {
      scenes: shots.map((shot) => {
        const w = (i: number) => shot.words[Math.min(shot.words.length - 1, i)]!;
        return {
          shotKey: shot.key,
          set: 'quay-at-dusk',
          colour: '#f2d9a6',
          actors: this.nobody.has(shot.key) ? [] : [{ id: 'trader', character: 'bulb-trader', subjectKey: null, x: 0.16, height: 0.6, flip: false, enter: { at: w(0), from: 'none' }, exit: null, poses: [{ at: w(3), pose: 'point' }], talk: [{ from: w(1), to: w(5) }], hops: [w(6)], sizeGag: false }],
          props: [{ id: 'bulb', prop: 'tulip-bulb', height: 0.12, keys: [{ at: w(2), x: 0.6, y: -0.2, rotation: 0 }, { at: w(4), x: 0.62, y: 0.62, rotation: 90 }], arc: 60, landing: 'bounce', placement: 'moves' }],
          pops: [{ at: w(4), until: null, text: '!', x: 0.1, y: 0.8, size: 120, colour: null, rotation: -8 }],
          shapes: [],
          camera: [{ at: w(7), zoom: 1.3, x: 0.08, y: 0.05, ease: 'snap' }],
        };
      }),
      newCast: { characters: [], poses: [{ character: 'bulb-trader', pose: 'point', description: null }], props: [], sets: [] },
    };
    // Pops off (Say What?'s guide v6, SW-031): its answer schema has no pops field, so the scenes leave them out.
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

type RunnerLogger = NonNullable<ConstructorParameters<typeof JobRunner>[0]['logger']>;

/** All of a studio but its render stage: a runner is made with the stage it is to render with. */
function studio() {
  const ai = new FakeRenderAI();
  ai.beats = twoBeats;
  // Every shot's brief must show the telescope.
  const planned = ai.shots;
  ai.shots = (prompt) => {
    const out = planned(prompt);
    return { ...out, shots: out.shots.map((sh) => ({ ...sh, mustShow: [{ detail: MUST_SHOW, claimKeys: [] }] })) };
  };
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  const runner = (render: StageHandler, logger?: RunnerLogger) =>
    new JobRunner({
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
      ...(logger ? { logger } : {}),
    });
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true, keyGuard: 'on' });
  const samples = new SampleService({ db, projects, providers, ceilingUsd: 5, realStage: true });
  const size = { width: 640, height: 360, concurrency: 2, renderChunk: plainChunk, ...(browserExecutable ? { browserExecutable } : {}) };
  return { ai, providers, projects, voice, storyboards, animation, samples, runner, size };
}
type Studio = ReturnType<typeof studio>;
type Story = { projectId: string; storyboardId: string; version: number };

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice), the project a story of the channel. */
async function approvedStory(s: Studio, runner: JobRunner, channelId: string): Promise<Story> {
  const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await s.projects.enqueueJob(p.id, { type: 'STORY_MINING' }, 'editor');
  await runner.drain();
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  await s.projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, 'editor');
  await runner.drain();
  await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await s.projects.generateScript(p.id, {}, 'editor');
  await runner.drain();
  await s.projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
  const { run: number } = await s.voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 20 } }, 'editor');
  await runner.drain();
  const run = await db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  await s.storyboards.generate(p.id, { narration: { runId: run.id }, selectionRevision: 0, confirm: true }, 'editor');
  await runner.drain();
  const board = await db.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  // The test's stand-in for a person's approval of the preview (its own rules are the storyboard engine's tests).
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  await setProjectChannel(db, p.id, channelId);
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

/** The story rendered to its end with this runner: what was stored, said and asked of the model. */
async function finished(s: Studio, label: string, story: Story, runner: JobRunner, retry = false) {
  const from = Date.now();
  const before = { requests: s.ai.requests.length, calls: { ...s.ai.byTask }, read: spy.calls };
  const { render, job } = await s.animation.render(story.projectId, { storyboardId: story.storyboardId, version: story.version, confirm: true, maxCostUsd: 2 }, 'editor');
  await runner.drain();
  let done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
  // A job the runner does not take up again by itself is retried as a person would (Retry on the render): the failed
  // job is kept, and a new one takes up its checkpoint.
  if (retry && done.status === 'FAILED') {
    const next = await s.projects.retryJob(job.id, 'editor');
    await runner.drain();
    done = await db.job.findUniqueOrThrow({ where: { id: next.id } });
  }
  expect(done.error, label).toBeNull();
  expect(done.status, label).toBe('SUCCEEDED');
  const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
  const report = AnimationRenderReport.parse(row.report);
  const spec = row.spec as unknown as { scenes: { id: string; template: string; startMs: number; endMs: number; params: unknown }[] };
  const progress = (await db.projectEvent.findMany({ where: { jobId: { in: [job.id, done.id] }, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
  const calls = Object.fromEntries(Object.entries(s.ai.byTask).map(([task, n]) => [task, n - (before.calls[task] ?? 0)] as const).filter(([, n]) => n > 0));
  const x = {
    report,
    spec,
    row,
    // How many times the render's job was run: a job's attempts, and one more for a failed job a new one took up.
    tries: done.attempts + (done.id === job.id ? 0 : 1),
    progress,
    calls,
    requests: s.ai.requests.slice(before.requests),
    check: report.checks.find((c) => c.name === 'shown'),
    notes: report.scenes.list.map((sc) => ({ id: sc.id, shown: sc.notes.filter((n) => n.startsWith('shown: ')), others: sc.notes.filter((n) => !n.startsWith('shown: ')) })),
    said: progress.filter((l) => l.startsWith('Said and shown')),
    rules: progress.filter((l) => l.startsWith('Staging rules')),
    read: spy.calls - before.read,
  };
  console.log(`[shown-review] ${label}: ${JSON.stringify({ seconds: Math.round((Date.now() - from) / 1000), tries: x.tries, read: x.read, check: x.check ? { ok: x.check.ok, detail: x.check.detail.slice(0, 90) } : null, said: x.said.length, rules: x.rules.map((l) => l.slice(0, 110)), shownNotes: x.notes.flatMap((n) => n.shown).length, calls, checksPassed: report.checksPassed, failed: report.checks.filter((c) => !c.ok).map((c) => c.name), scenes: spec.scenes.map((sc) => `${sc.id}@${sc.startMs}`) })}`);
  return x;
}
type Finished = Awaited<ReturnType<typeof finished>>;

/** A channel's sample rendered to its end with this runner: its job, its report, what it said. */
async function sampleOf(s: Studio, label: string, channelId: string, runner: JobRunner) {
  const read = spy.calls;
  const view = await s.samples.start(channelId, { maxCostUsd: 5 }, 'test');
  await runner.drain();
  const job = await db.job.findUniqueOrThrow({ where: { id: view.sample!.jobId } });
  expect(job.error, label).toBeNull();
  expect(job.status, label).toBe('SUCCEEDED');
  const report = (job.result as unknown as { report: { checksPassed: boolean; checks: { name: string; ok: boolean; detail: string }[]; scenes: { list: { id: string; notes: string[] }[] } } }).report;
  const progress = (await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
  const x = { report, check: report.checks.find((c) => c.name === 'shown'), names: report.checks.map((c) => c.name), shownNotes: report.scenes.list.flatMap((sc) => sc.notes).filter((n) => n.startsWith('shown: ')), said: progress.filter((l) => l.startsWith('Said and shown')), read: spy.calls - read };
  console.log(`[shown-review] ${label}: ${JSON.stringify({ read: x.read, check: x.check ?? null, names: x.names, shownNotes: x.shownNotes.length, said: x.said, scenes: report.scenes.list.length, checksPassed: report.checksPassed })}`);
  return x;
}

/** Every path at which two values differ, with both (cut short). */
function diffPaths(a: unknown, b: unknown, at = ''): string[] {
  if (Object.is(a, b)) return [];
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return [`${at || '.'}: ${String(JSON.stringify(a)).slice(0, 400)} | ${String(JSON.stringify(b)).slice(0, 400)}`];
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.flatMap((k) => diffPaths((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], at ? `${at}.${k}` : k));
}

/** A value with every string in it passed through `f`. */
function strings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === 'string') return f(v);
  if (Array.isArray(v)) return v.map((x) => strings(x, f));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strings(x, f)]));
  return v;
}

/** A line without what is one render's own and no other's: the ids it made, and how long its machine took. */
const plain = (s: string) => s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22}/g, '<id>').replace(/\bchecked in \d+(?:\.\d+)? s\b/g, 'checked in # s').replace(/\brender [\d.?]+ fps\b/g, 'render # fps');

/**
 * The stored report without the 'shown' check and its notes, and without what is one render's own: how long its steps,
 * its renderer and its file scan took (stepsMs, render.renderMs, bundleMs and framesPerSecond, fileScan.ms and the
 * seconds in the scan's line) and the ids of the media it made (the cast review's sheets). Nothing else is left out.
 */
function bare(report: AnimationRenderReport): unknown {
  const x = JSON.parse(JSON.stringify(report)) as { stepsMs?: unknown; render?: Record<string, unknown> | null; fileScan?: Record<string, unknown> | null; checks: { name: string }[]; scenes: { list: { notes: string[] }[] } };
  delete x.stepsMs;
  for (const k of ['renderMs', 'bundleMs', 'framesPerSecond']) delete x.render?.[k];
  delete x.fileScan?.ms;
  x.checks = x.checks.filter((c) => c.name !== 'shown');
  for (const sc of x.scenes.list) sc.notes = sc.notes.filter((n) => !n.startsWith('shown: '));
  return strings(x, plain);
}
/** The progress lines without the check's own and the renderer's percent lines (how many of those is the clock's). */
const lines = (x: Finished) => x.progress.filter((l) => !l.startsWith('Said and shown') && !/^Rendering: \d+%/.test(l)).map((l) => plain(l).replace(/\b\d+(?:\.\d+)? ?(?:ms|s|min)\b/g, '#'));
const asked = (x: Finished) => x.requests.map((q) => JSON.stringify([q.task, q.system, q.user])).sort();

/** Two renders of one story held against each other: the same but for the 'shown' check, its notes and its line. */
function sameRenderBut(label: string, withIt: Finished, without: Finished): void {
  const scenes = JSON.stringify(withIt.spec.scenes) === JSON.stringify(without.spec.scenes);
  const requests = { with: asked(withIt), without: asked(without) };
  const requestsDiffer = requests.with.length !== requests.without.length ? -1 : requests.with.filter((q, i) => q !== requests.without[i]).length;
  const report = diffPaths(bare(withIt.report), bare(without.report));
  const said = diffPaths(lines(withIt), lines(without));
  console.log(`[shown-review] ${label}: ${JSON.stringify({ scenesSame: scenes, sceneBytes: JSON.stringify(withIt.spec.scenes).length, requests: requests.with.length, requestsDiffer, byTask: withIt.calls, reportDiffers: report, progressLines: lines(withIt).length, progressDiffers: said, checksPassed: [withIt.report.checksPassed, without.report.checksPassed], rowChecksPassed: [withIt.row.checksPassed, without.row.checksPassed], costUsd: [Number(withIt.row.costUsd), Number(without.row.costUsd)], checks: withIt.report.checks.map((c) => `${c.name}:${c.ok}`) })}`);
  expect.soft(scenes, `${label}: the built scenes`).toBe(true);
  expect.soft(requestsDiffer, `${label}: every request to the model`).toBe(0);
  expect.soft(withIt.calls, `${label}: the model calls by task`).toEqual(without.calls);
  expect.soft(report, `${label}: the stored report but for 'shown' and its notes`).toEqual([]);
  expect.soft(said, `${label}: the progress lines but for the check's own`).toEqual([]);
  expect.soft(withIt.report.checksPassed, `${label}: checksPassed`).toBe(without.report.checksPassed);
  expect.soft(withIt.row.checksPassed, `${label}: the render's stored checksPassed`).toBe(without.row.checksPassed);
  expect.soft(Number(withIt.row.costUsd), `${label}: the render's cost`).toBe(Number(without.row.costUsd));
  expect.soft(withIt.report.checksPassed, `${label}: passes by its counted checks`).toBe(withIt.report.checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).every((c) => c.ok));
}

describe("the 'shown' check through the render job, attacked (scripted AI, MOCK images, storage and voice, real Remotion and ffmpeg)", () => {
  it('reads the planned clock; nothing else of a render moves with it, what a re-staging round is asked included; a throw is said once and fails nothing; a render taken up again reports it the same; a sample has none', { timeout: 1_600_000 }, async () => {
    const s = studio();
    const seeded = await seedSayWhat(db, s.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    // The render stage as the product has it, but for a log that is kept and a narration that can be made to fail once,
    // and only once the choreographer has been asked for the render's scenes (`after`: its calls before the render).
    const fail = { narration: 0, after: 0, asked: null as Record<string, number> | null };
    const warned: string[] = [];
    const logger: Parameters<Studio['runner']>[1] = { debug() {}, info() {}, error() {}, warn: (_obj, msg) => void warned.push(msg ?? ''), child: () => logger! };
    const stage = createAnimationRenderStage({
      ...s.size,
      narrationAudio: async (id) => {
        if (fail.narration > 0 && (s.ai.byTask['animation.choreograph'] ?? 0) > fail.after) {
          fail.narration--;
          fail.asked = { ...s.ai.byTask };
          throw new Error('the narration could not be read (test)');
        }
        return s.voice.assemblyAudio(id);
      },
    });
    const runner = s.runner(stage, logger);
    const unread = () => warned.filter((m) => m.includes("the 'shown' check could not be read")).length;
    const story = await approvedStory(s, runner, seeded.channelId);

    // 1. The check is read on the planned scenes: each time, the very list the heard words are read over.
    const first = await finished(s, '1 as it is (draws the cast)', story, runner);
    expect(first.check).toMatchObject({ name: 'shown', ok: false });
    expect(first.read).toBeGreaterThan(1);
    const given = spy.inputs.slice(-first.read);
    for (const input of given) expect(spy.heard.includes(input.clock)).toBe(true);
    // And in this story those are not the built scenes' times: a title scene is first, and every built scene starts
    // later than it is planned by the title's length. The check is given the planned ones.
    const last = given.at(-1)!;
    expect.soft(last.scenes[0]!.id).toBe('title');
    expect(last.clock.map((c) => c.id)).not.toContain('title');
    const late = last.clock.map((c) => last.scenes.find((x) => x.id === c.id)!.startMs - c.startMs);
    expect(late.length).toBeGreaterThan(1);
    expect(new Set(late).size).toBe(1);
    expect(late[0]).toBeGreaterThan(0);
    expect.soft(late[0]).toBe(last.scenes[0]!.endMs);
    // The stored spec is those built scenes: their times, not the clock's.
    expect(first.spec.scenes.map((sc) => [sc.id, sc.startMs])).toEqual(last.scenes.map((sc) => [sc.id, sc.startMs]));
    expect(unread()).toBe(0);
    // Information only: the render passes by its counted checks, though 'shown' is not ok.
    expect(first.report.checksPassed).toBe(first.report.checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).every((c) => c.ok));
    expect(first.row.checksPassed).toBe(first.report.checksPassed);

    // 2 and 3. The same story with the check giving nothing (as a job that never read it), then with the check as it
    // is: both find the cast in the library, and they are the same render but for the check, its notes and its line.
    spy.nothing = true;
    const without = await finished(s, '2 the check gives nothing', story, runner).finally(() => {
      spy.nothing = false;
    });
    expect(without.read).toBeGreaterThan(1);
    expect(without.check).toBeUndefined();
    expect(without.notes.flatMap((n) => n.shown)).toEqual([]);
    expect(without.said).toEqual([]);
    const withIt = await finished(s, '3 as it is, again', story, runner);
    expect(withIt.check).toEqual(first.check);
    expect(withIt.notes.flatMap((n) => n.shown)).toHaveLength(2);
    expect(withIt.said).toEqual(first.said);
    expect(withIt.said).toHaveLength(1);
    sameRenderBut('3 against 2', withIt, without);
    expect(unread()).toBe(0);

    // 4. The check throws on every build: the render succeeds without it, and says so once, not once a build.
    spy.throws = true;
    const thrown = await finished(s, '4 the check throws', story, runner).finally(() => {
      spy.throws = false;
    });
    expect(thrown.read).toBeGreaterThan(1);
    expect(unread()).toBe(1);
    expect(thrown.check).toBeUndefined();
    expect(thrown.notes.flatMap((n) => n.shown)).toEqual([]);
    expect(thrown.said).toEqual([]);
    expect.soft(JSON.stringify(thrown.spec.scenes) === JSON.stringify(without.spec.scenes), 'the built scenes when the check throws').toBe(true);
    expect.soft(thrown.calls).toEqual(without.calls);
    expect.soft(thrown.report.checksPassed).toBe(without.report.checksPassed);

    // 5. A render that fails after its scenes were staged (its narration cannot be read) and is taken up again: the
    // choreographer was asked before the failure and is not asked again, and the check is the same as a render's that
    // never stopped (it is read from the scenes on every build, not kept in a checkpoint).
    fail.after = s.ai.byTask['animation.choreograph'] ?? 0;
    fail.narration = 1;
    const again = await finished(s, '5 failed once, taken up again', story, runner, true);
    expect(fail.narration).toBe(0);
    expect(again.tries).toBe(2);
    expect((fail.asked?.['animation.choreograph'] ?? 0) - fail.after).toBe(1);
    expect.soft(again.calls, 'a render taken up again asks the model what one that never stopped asks').toEqual(withIt.calls);
    expect.soft(again.check).toEqual(withIt.check);
    expect.soft(again.notes).toEqual(withIt.notes);
    expect.soft(new Set(again.said)).toEqual(new Set(withIt.said));
    expect.soft(JSON.stringify(again.spec.scenes) === JSON.stringify(withIt.spec.scenes), 'the built scenes of a render taken up again').toBe(true);
    expect.soft(again.report.checksPassed).toBe(withIt.report.checksPassed);
    expect.soft(unread()).toBe(1);

    // 6. A channel's sample: no 'shown' check, no note and no line of it; the check is never read at all.
    const sample = await sampleOf(s, '6 a sample', seeded.channelId, runner);
    expect(sample.names.length).toBeGreaterThan(3);
    expect(sample.names).not.toContain('shown');
    expect(sample.shownNotes).toEqual([]);
    expect(sample.said).toEqual([]);
    expect(sample.read).toBe(0);
    expect(unread()).toBe(1);

    // 7 and 8. A staging rule broken (the second shot is left with nobody on stage), so the shots that break one go
    // back to be staged again. The fix for what a shot does not show is off: no shot goes back for that, and the round
    // is asked word for word what it is asked where the check gives nothing.
    s.ai.nobody.add('SH002');
    spy.nothing = true;
    const brokenWithout = await finished(s, '7 a rule broken, the check gives nothing', story, runner).finally(() => {
      spy.nothing = false;
    });
    const broken = await finished(s, '8 a rule broken, as it is', story, runner);
    s.ai.nobody.clear();
    expect.soft(broken.rules.some((l) => l.includes('SH002 people') && l.includes('re-staged with the reasons'))).toBe(true);
    expect(broken.calls['animation.choreograph']).toBeGreaterThan(1);
    expect(broken.check).toMatchObject({ name: 'shown', ok: false });
    expect.soft(broken.said.filter((l) => l.includes('go back to be staged again'))).toEqual([]);
    expect.soft(broken.requests.filter((q) => /: put prop \S+ on stage /.test(q.user))).toEqual([]);
    sameRenderBut('8 against 7', broken, brokenWithout);
    expect(unread()).toBe(1);
  });
});
