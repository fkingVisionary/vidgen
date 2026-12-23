import { existsSync } from 'node:fs';
import { AnimationRenderReport, RenderSpec, SCOPE_END } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { specFrames } from '@docengine/render';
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
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { createAnimationRenderStage } from './job.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { AnimationService } from './service.ts';

/**
 * The finished file's scan through the ANIMATION_RENDER job (FILECHECK-1, KI-897), against a real database with MOCK
 * images, storage and voice, a scripted AI, real Remotion and ffmpeg: the render's report carries the scan and its
 * five checks; and with the scan made to fail (the job's own scan pointed at a file that is not there, in this test
 * only) the render still succeeds, with its video, and only 'file-scan' says so.
 */

/** The job's scan, turned towards a file that is not there while `broken` is set. All else is the module's own. */
const scan = vi.hoisted(() => ({ broken: false, calls: 0 }));
vi.mock('./file-scan.ts', async (original) => {
  const real = await original<typeof import('./file-scan.ts')>();
  return {
    ...real,
    scanStoryFile: (file: string, ...rest: [Parameters<typeof real.scanStoryFile>[1], AbortSignal]) => {
      scan.calls++;
      return real.scanStoryFile(scan.broken ? `${file}.gone` : file, ...rest);
    },
  };
});

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

/** The storyboard's planning calls, and the animation calls scripted: every picture passes, every scene looks fine. */
class FakeRenderAI extends FakeStoryboardAI {
  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Haarlem, 1637',
        characters: [{ key: 'bulb-trader', name: 'A bulb trader', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a plump middle-aged man', costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a forked beard and red cheeks', role: 'an anonymous trader', genericFigure: null }],
        props: [{ key: 'tulip-bulb', name: 'Tulip bulb', description: 'a single brown tulip bulb with a pale tip', reuse: false, sizeVsPerson: 0.12 }],
        sets: [{ key: 'quay-at-dusk', name: 'Quay', description: 'an empty canal quay with brick houses', reuse: false, shots: [first] }],
        unseen: [],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] });
    if (req.task === 'animation.cast-review') return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] });
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [] });
    if (req.task === 'animation.look-judge') {
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id) => ({ id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    // The choreographer: every shot staged with the trader, a bulb that falls, a pop and a punch-in.
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    const out: ChoreographyOutput = {
      scenes: shots.map((shot) => {
        const w = (i: number) => shot.words[Math.min(shot.words.length - 1, i)]!;
        return {
          shotKey: shot.key,
          set: 'quay-at-dusk',
          colour: '#f2d9a6',
          actors: [{ id: 'trader', character: 'bulb-trader', subjectKey: null, x: 0.16, height: 0.6, flip: false, enter: { at: w(0), from: 'none' }, exit: null, poses: [{ at: w(3), pose: 'point' }], talk: [{ from: w(1), to: w(5) }], hops: [w(6)], sizeGag: false }],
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

function setup() {
  const ai = new FakeRenderAI();
  ai.beats = twoBeats;
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  const runner = new JobRunner({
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
      ANIMATION_RENDER: createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, narrationAudio: (id) => voice.assemblyAudio(id), ...(browserExecutable ? { browserExecutable } : {}) }),
    },
    retryBaseDelayMs: 0,
  });
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true });
  return { ai, providers, projects, runner, voice, storyboards, animation };
}
type Setup = ReturnType<typeof setup>;

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice), on Say What? as its seed makes it. */
async function approvedStoryboard(s: Setup): Promise<{ projectId: string; storyboardId: string; version: number }> {
  const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await s.projects.enqueueJob(p.id, { type: 'STORY_MINING' }, 'editor');
  await s.runner.drain();
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  await s.projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, 'editor');
  await s.runner.drain();
  await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await s.projects.generateScript(p.id, {}, 'editor');
  await s.runner.drain();
  await s.projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
  const { run: number } = await s.voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 20 } }, 'editor');
  await s.runner.drain();
  const run = await db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  await s.storyboards.generate(p.id, { narration: { runId: run.id }, selectionRevision: 0, confirm: true }, 'editor');
  await s.runner.drain();
  const board = await db.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  const seeded = await seedSayWhat(db, s.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
  if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
  await setProjectChannel(db, p.id, seeded.channelId);
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

const SCAN_CHECKS = ['flash', 'blank', 'file-picture', 'file-sound', 'file-scan'];

describe("the finished file's scan through the render job (scripted AI, MOCK images, storage and voice, real Remotion and ffmpeg)", () => {
  it("scans the finished file once, reports it with its five checks, and a scan that fails changes nothing of the render but 'file-scan'", { timeout: 900_000 }, async () => {
    const s = setup();
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    const renderOnce = async () => {
      const before = scan.calls;
      const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await s.runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error).toBeNull();
      expect(done.status).toBe('SUCCEEDED');
      // One decode of the finished file a render, however its look rounds went.
      expect(scan.calls - before).toBe(1);
      const view = await s.animation.get(render.id);
      expect(view).toMatchObject({ status: 'SUCCEEDED', videoUrl: `/api/media/${view.assetId}` });
      const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: view.assetId! } });
      return { report: AnimationRenderReport.parse(view.report), spec: RenderSpec.parse(row.spec), bytes: (await s.providers.storage.get(asset.storageKey)).byteLength };
    };

    // 1. The scan as it runs: the report carries it, on every frame of the file, and its five checks close the list.
    scan.broken = false;
    const first = await renderOnce();
    const { report, spec } = first;
    const fileScan = report.fileScan!;
    expect(fileScan).toMatchObject({ ran: true, frames: specFrames(spec), expectedFrames: specFrames(spec), dropped: 0, findings: expect.any(Array), tally: expect.any(Object) });
    expect(fileScan.thresholds).toMatchObject({ blank: { floor: 0.7, overScene: 0.25 }, flash: { maxFrames: 3, spikeMin: 6 } });
    expect(fileScan.loudness).toMatchObject({ integratedLufs: expect.any(Number) });
    expect(report.checks.slice(-5).map((c) => c.name)).toEqual(SCAN_CHECKS);
    expect(report.checks.filter((c) => SCAN_CHECKS.includes(c.name))).toHaveLength(5);
    const check = (name: string) => report.checks.find((c) => c.name === name)!;
    // The counted two say what the scan found: not ok exactly where a finding of the kind is in the report.
    for (const kind of ['flash', 'blank']) expect(check(kind).ok, `${kind}: ${check(kind).detail}`).toBe(!fileScan.tally![kind]?.findings);
    // And this render is a clean one, so there is nothing to find: everything its picture does, its spec plans. A
    // counted check that failed here would hold every clean render for the owner (KI-897).
    for (const kind of ['flash', 'blank']) expect(check(kind), `${kind} on a clean render`).toMatchObject({ ok: true, detail: `no ${kind} frame in ${specFrames(spec)} frames` });
    expect(check('file-scan')).toMatchObject({ ok: true, detail: expect.stringMatching(new RegExp(`^${specFrames(spec)} frames of the finished file decoded and checked in [\\d.]+ s`)) });
    expect(report.checksPassed).toBe(report.checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).every((c) => c.ok));
    // Every finding names a scene of the spec and frames inside the file.
    for (const f of fileScan.findings!.filter((x) => x.kind === 'flash' || x.kind === 'blank')) {
      expect(spec.scenes.some((x) => x.id === f.sceneId), f.detail).toBe(true);
      expect(f.fromFrame! + f.frames!, f.detail).toBeLessThanOrEqual(specFrames(spec));
    }
    expect(report.stepsMs['file-scan']).toEqual(expect.any(Number));
    expect(first.bytes).toBeGreaterThan(10_000);
    // Shown here so a run of this test says what the scan made of a small mock render.
    console.log(`[file-scan] first render: ${JSON.stringify({ frames: fileScan.frames, ms: fileScan.ms, tally: fileScan.tally, loudness: fileScan.loudness, findings: fileScan.findings!.map((f) => f.detail), checks: report.checks.slice(-5) })}`);

    // 2. The scan made to fail: the render is the same render, stored and succeeded; only 'file-scan' says so.
    scan.broken = true;
    const second = await renderOnce().finally(() => {
      scan.broken = false;
    });
    expect(second.report.fileScan).toEqual({ ran: false, reason: expect.stringMatching(/No such file or directory/), ms: expect.any(Number) });
    expect(second.report.checks.filter((c) => SCAN_CHECKS.includes(c.name))).toEqual([{ name: 'file-scan', ok: false, detail: expect.stringMatching(/^the finished file was not scanned \(ffmpeg exited with [\s\S]*\): the render stands as it is, unchecked for flash and blank frames$/) }]);
    // Nothing else of the report moved: the same checks before the scan's, the same answers, the same video length.
    const others = (r: typeof report) => r.checks.filter((c) => !SCAN_CHECKS.includes(c.name)).map((c) => [c.name, c.ok]);
    expect(others(second.report)).toEqual(others(report));
    expect(second.report.checksPassed).toBe(second.report.checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).every((c) => c.ok));
    expect(second.report.checksPassed).toBe(others(report).filter(([name]) => !INFORMATION_CHECKS.includes(name as string)).every(([, ok]) => ok));
    expect([second.report.durationMs, second.report.render?.frames, second.spec.scenes.length]).toEqual([report.durationMs, report.render?.frames, spec.scenes.length]);
    expect(second.report.probe).toMatchObject({ check: { ok: true } });
    expect(second.bytes).toBeGreaterThan(10_000);
  });
});
