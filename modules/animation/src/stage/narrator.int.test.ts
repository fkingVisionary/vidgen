import { existsSync } from 'node:fs';
import { AnimationRenderReport, NARRATOR_AWAY_REASONS, PRESENTER_HEAD_EXPRESSIONS, PRESENTER_MOUTH_KEYS, PRESENTER_POSE_FILES, RenderSpec, RenderStageParams, SCOPE_END, decodeMouthLevels, narratorTally } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { specFrames } from '@docengine/render';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { reviseGuide, setProjectChannel } from '../channel/service.ts';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { spritesOf } from './motion.ts';
import { loadRenderInputs } from './inputs.ts';
import { NARRATOR_DIR, createAnimationRenderStage } from './job.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { AnimationService } from './service.ts';

/**
 * The narrator on screen through the ANIMATION_RENDER job (PRES-3), against a
 * real database with MOCK images, storage and voice, a scripted AI, real
 * Remotion and ffmpeg: Say What?'s profile is given a narrator IN THIS TEST
 * ONLY (a guide revision the project is pinned to; the channel's own file has
 * none until PRES-6). The render carries spec.narrator (his windows, his
 * track, a mouth level a frame), the 'presenter' check, the report's presenter
 * section (with the job's mouth count) and its public files; a scene the look
 * judge finds him in the way in (an issue starting "NARRATOR:") is rendered
 * again with him stepped aside, with no choreography call.
 */

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

const NARRATOR = { targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 };

/** The storyboard's planning calls, and the animation calls scripted: every picture passes, every scene looks fine but those `inTheWay` names (NARRATOR:). */
class FakeRenderAI extends FakeStoryboardAI {
  animationCalls: Record<string, number> = {};
  /** Scene ids the look judge finds the narrator in the way in. */
  inTheWay = new Set<string>();
  lookPrompts: string[] = [];

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    this.animationCalls[req.task] = (this.animationCalls[req.task] ?? 0) + 1;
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
      this.lookPrompts.push(req.system ?? '');
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id) => ({ id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: this.inTheWay.has(id) ? ["NARRATOR: he covers the trader's face"] : [] })) });
    }
    // The choreographer: every shot staged with the trader standing where the narrator's corner is, a pop low in it and a
    // punch-in looking right (as a choreographer that ignored the prompt's sentence would).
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

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice) on Say What?, its guide given a narrator here. */
async function approvedSayWhatStoryboard(s: Setup): Promise<{ projectId: string; storyboardId: string; version: number }> {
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
  // The narrator, in this test only: a revision of Say What?'s guide, the newest version when the project is bound.
  const revised = await reviseGuide(db, seeded.channelId, (content) => ({ content: { ...content, profile: { ...content.profile, visual: { ...content.profile.visual, narrator: NARRATOR } } }, note: 'the narrator on screen (test)' }), 'test');
  expect(revised?.content.profile.visual.narrator).toEqual(NARRATOR);
  await setProjectChannel(db, p.id, seeded.channelId);
  expect(await db.project.findUniqueOrThrow({ where: { id: p.id }, select: { channelGuideId: true } })).toEqual({ channelGuideId: revised!.guideId });
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

describe('the narrator on screen through the render job (Say What? with a narrator in its profile, in this test only)', () => {
  it('plans spec.narrator, runs the presenter check, reports him and his public files, and steps him aside where the look judge finds him in the way', { timeout: 900_000 }, async () => {
    const s = setup();
    const { projectId, storyboardId, version } = await approvedSayWhatStoryboard(s);
    // The voice's character timings reach the story render's inputs (KI-356): the pinned takes' alignment, through the
    // spine, on the clock of the words, every word's letters in order.
    const inputs = await loadRenderInputs(db, { projectId, storyboardId, version });
    const chars = inputs.characters!;
    expect(chars.chars.length).toBeGreaterThan(inputs.words.length);
    expect([chars.startMs.length, chars.endMs.length]).toEqual([chars.chars.length, chars.chars.length]);
    for (let i = 1; i < chars.startMs.length; i++) expect(chars.startMs[i]!).toBeGreaterThanOrEqual(chars.startMs[i - 1]!);
    const spoken = chars.chars.join('').toLowerCase();
    let from = 0;
    for (const w of inputs.words) {
      const at = spoken.indexOf(w.text.toLowerCase(), from);
      expect(at, w.text).toBeGreaterThanOrEqual(0);
      // The word's first letter is heard inside the word (the take's characters and words share one alignment).
      expect(chars.startMs[at]!, w.text).toBeGreaterThanOrEqual(w.startMs - 1);
      expect(chars.startMs[at]!, w.text).toBeLessThanOrEqual(w.endMs + 1);
      from = at + w.text.length;
    }
    const renderOnce = async () => {
      const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
      await s.runner.drain();
      const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(done.error).toBeNull();
      expect(done.status).toBe('SUCCEEDED');
      const view = await s.animation.get(render.id);
      const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
      // The job's narrator progress line (its data: the step and, where the check ran, the sets' lines kept off him, KI-743).
      const events = await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_PROGRESS' }, orderBy: { createdAt: 'asc' } });
      const narratorLine = events.find((e) => (e.data as { step?: string }).step === 'narrator');
      return { report: AnimationRenderReport.parse(view.report), spec: RenderSpec.parse(row.spec), assetId: view.assetId!, narratorLine };
    };

    // 1. The first render: the look judge finds nothing.
    const first = await renderOnce();
    const { spec, report } = first;
    // Say What?'s staging rules (guide v6): the report names each shot still breaking one, as its checks count them (KI-353).
    const stagingChecks = report.checks.filter((c) => ['people', 'no-pops', 'props-grounded'].includes(c.name));
    expect(stagingChecks.map((c) => c.name)).toEqual(['people', 'no-pops', 'props-grounded']);
    expect(report.staging).toEqual({ problems: expect.any(Array) });
    for (const c of stagingChecks) expect(c.ok, c.name).toBe(!report.staging!.problems.some((p) => p.check === c.name));
    expect(spec.narrator).toBeDefined();
    const narrator = spec.narrator!;
    expect(narrator.height).toBe(NARRATOR.height);
    expect(narrator.files.master).toBe(`${NARRATOR_DIR}/mascot_front.svg`);
    // The mouth: one level a frame of the whole video, and the render is that many frames.
    expect(decodeMouthLevels(narrator.mouth.levels).length).toBe(specFrames(spec));
    expect(report.render?.frames).toBe(specFrames(spec));
    // The windows switch at the cuts; the title card is a required step-aside.
    const cuts = new Set([0, spec.durationMs, ...spec.scenes.slice(1).map((x) => x.startMs)]);
    for (const w of narrator.windows) expect([cuts.has(w.fromMs), cuts.has(w.toMs)]).toEqual([true, true]);
    expect(narrator.windows.some((w) => w.fromMs < spec.scenes[0]!.endMs)).toBe(false);
    expect(narrator.track[0]).toMatchObject({ fromMs: 0 });

    // The report's presenter section: complete, the tally of the spec's windows, the profile's numbers.
    const p = report.presenter!;
    expect(p).toBeDefined();
    const tally = narratorTally(narrator.windows, spec.durationMs);
    expect(p).toMatchObject({ target: NARRATOR.targetCoverage, min: NARRATOR.minCoverage, onMs: tally.onMs, awayMs: tally.awayMs, longestAwayMs: tally.longestAwayMs, overlaps: 0 });
    expect(p.coverage).toBeCloseTo(tally.coverage, 3);
    expect(Object.keys(p.away).sort()).toEqual([...NARRATOR_AWAY_REASONS].sort());
    expect(Object.values(p.away).reduce((a, b) => a + b, 0)).toBe(p.awayMs);
    expect(p.away.template).toBeGreaterThanOrEqual(spec.scenes[0]!.endMs - 1);
    // The job's own count of frames his mouth is open with no word heard (KI-250): a number, the narration has word timings.
    expect(typeof p.mouthOffFrames).toBe('number');
    expect(p.mouthOffFrames).toBeGreaterThanOrEqual(0);
    // The 'presenter' check.
    const check = report.checks.find((c) => c.name === 'presenter')!;
    expect(check).toMatchObject({ ok: p.coverage >= p.min && p.overlaps === 0 });
    expect(check.detail).toMatch(/^on screen \d+% of the story \(target 75%, floor 60%\); .*0 overlap\(s\)/);
    expect(report.checksPassed).toBe(report.checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).every((c) => c.ok));
    // The sets' lines kept off him (KI-743): the check ran in the job on his drawing and the sets' pictures, frames he is
    // on screen in were scored, and the totals are in the job's narrator progress line, with the cuts he kept his place
    // at (KI-831).
    const lines = (first.narratorLine?.data as { lines?: { scored: number; cameras: number; places: number; held: number; before: number; after: number } } | undefined)?.lines;
    expect(lines).toMatchObject({ scored: expect.any(Number), cameras: expect.any(Number), places: expect.any(Number), held: expect.any(Number), before: expect.any(Number), after: expect.any(Number) });
    expect(lines!.scored).toBeGreaterThan(0);
    expect(lines!.after).toBeLessThanOrEqual(lines!.before);
    expect(first.narratorLine!.message).toMatch(/; the sets' lines kept off him: \d+ frame\(s\) scored, \d+ shot\(s\)' cameras moved \(over its limits [\d.]+ → [\d.]+\), \d+ place\(s\) in his corner, kept at the \d+ cut\(s\) he stands still at \(KI-831\)$/);

    // The trader the choreographer stood at x 0.16 stands right of the corner in both shots of the quay, the opening WIDE
    // shot the narrator steps aside for (to land near the target) too: each shot is built with his corner clear, so his
    // coming on at the cut to the next shot of the place moves no one (KI-760). The first shot moved him; the next keeps
    // him where he stood.
    const on = (x: { startMs: number; endMs: number }) => narrator.windows.some((w) => w.fromMs <= x.startMs && w.toMs >= x.endMs);
    const stages = spec.scenes.filter((x) => x.template === 'stage');
    expect(stages.some(on)).toBe(true);
    expect(stages.some((x) => !on(x))).toBe(true);
    const notesOf = (id: string) => report.scenes.list.find((r) => r.id === id)!.notes.join('; ');
    const traders = stages.map((x) => RenderStageParams.parse(x.params).actors[0]!);
    for (const [i, x] of stages.entries()) {
      expect(traders[i]!.x, x.id).toBeGreaterThanOrEqual(0.266);
      if (!on(x)) expect(notesOf(x.id)).toMatch(/the narrator steps aside/);
    }
    expect(new Set(traders.map((t) => t.x)).size).toBe(1);
    expect(notesOf(stages[0]!.id)).toMatch(/actor\(s\) moved right of the narrator's corner/);
    expect(notesOf(stages[1]!.id)).toMatch(/kept where they stood when the story was last in this place/);

    // The public files: every picture the spec names and the narrator's whole vector set, each with the key it was read from.
    const files = new Map(report.publicFiles!.map((f) => [f.path, f.storageKey]));
    const mascot = 1 + PRESENTER_HEAD_EXPRESSIONS.length + PRESENTER_POSE_FILES.length + PRESENTER_MOUTH_KEYS.length;
    expect([...files.keys()].filter((k) => k.startsWith(`${NARRATOR_DIR}/`))).toHaveLength(mascot);
    for (const x of spec.scenes.filter((y) => y.template === 'stage')) for (const path of spritesOf(RenderStageParams.parse(x.params))) expect(files.has(path), path).toBe(true);
    for (const [path, key] of files) expect((await s.providers.storage.get(key)).byteLength, path).toBeGreaterThan(0);

    // The look judge was told about him.
    expect(s.ai.lookPrompts.at(-1)).toContain("write that issue starting with 'NARRATOR:'");
    const choreographed = s.ai.animationCalls['animation.choreograph']!;

    // 2. The look judge finds him in the way of a scene he is on screen in: he steps aside there (reason 'look') before
    // the video is rendered, once, and no choreography call for it (FIX-AT-SOURCE).
    const mark = spec.scenes.find((x) => x.id !== 'title' && narrator.windows.some((w) => w.fromMs <= x.startMs && w.toMs >= x.endMs));
    expect(mark).toBeDefined();
    s.ai.inTheWay = new Set([mark!.id]);
    const second = await renderOnce();
    expect(s.ai.animationCalls['animation.choreograph']).toBe(choreographed * 2);
    expect(second.report.look).toMatchObject({ ran: true, rounds: 2 });
    expect(second.report.look!.notes.join('; ')).toContain(`the narrator steps aside for ${mark!.id}: the look judge found him in the way`);
    expect(Object.keys(second.report.stepsMs)).not.toContain('render.2');
    expect(Object.keys(second.report.stepsMs)).not.toContain('restage');
    const sp = second.report.presenter!;
    const scene = second.spec.scenes.find((x) => x.id === mark!.id)!;
    expect(sp.away.look).toBeGreaterThan(0);
    expect(sp.windows.find((w) => w.reason === 'look')).toMatchObject({ fromMs: expect.any(Number) });
    expect(second.spec.narrator!.windows.some((w) => w.fromMs < scene.endMs && w.toMs > scene.startMs + 100)).toBe(false);
    expect(sp.coverage).toBeLessThan(p.coverage);
    expect(second.report.scenes.list.find((x) => x.id === mark!.id)!.notes).toContain('the narrator steps aside: the look judge found him in the way');
  });
});
