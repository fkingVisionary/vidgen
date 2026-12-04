import { existsSync } from 'node:fs';
import { AnimationRenderReport, SCOPE_END, type JobType } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type StageHandler } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, encodeWav, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { seedAnimationLibrary } from './channel/seed.ts';
import { setProjectChannel } from './channel/service.ts';
import { importTrack } from './music/library.ts';
import { createAnimationRenderStage } from './stage/job.ts';
import type { ChoreographyOutput } from './stage/schemas.ts';
import { AnimationService } from './stage/service.ts';

/**
 * The ANIMATION_RENDER job end to end against a real database, with a
 * scripted AI (the storyboard's planning calls and the choreography), the
 * MOCK image provider, MOCK storage and the MOCK voice: a tiny two-shot
 * storyboard of an opening audition is approved, a render is estimated and
 * confirmed, and the job choreographs, generates the cast it lacks, renders
 * with Remotion at 640×360, mixes narration and a library track, muxes,
 * probes and stores the MP4. No paid call, no network.
 */

const db = useTestDatabase();

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

/**
 * The storyboard's planning calls, plus the scripted animation calls: the art
 * director (a bulb trader, a bulb, a quay for the first shot), the
 * choreographer (the first shot of each section staged, the rest left to the
 * simple staging), the asset QA (every picture passes), the contact-sheet
 * review (flags the bulb once) and the look judge (the first shot under the
 * bar on the first look, fine after it is re-staged).
 */
class FakeRenderAI extends FakeStoryboardAI {
  choreographies: string[] = [];
  animationCalls: Record<string, number> = {};
  lookCalls = 0;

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
        characters: [{ key: 'bulb-trader', name: 'A bulb trader', subjectKey: null, basis: 'GENERIC', reuse: false, description: 'a plump middle-aged man', costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a forked beard and red cheeks', role: 'an anonymous trader', genericFigure: null }],
        props: [{ key: 'tulip-bulb', name: 'Tulip bulb', description: 'a single brown tulip bulb with a pale tip', reuse: false, sizeVsPerson: 0.12 }],
        sets: [{ key: 'quay-at-dusk', name: 'Quay', description: 'an empty canal quay with brick houses', reuse: false, shots: [first] }],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, issues: [] });
    if (req.task === 'animation.cast-review') {
      const bulb = Number(/^(\d+)\. prop tulip-bulb$/m.exec(user)?.[1] ?? 0);
      return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: bulb ? [{ item: bulb, issue: 'make the bulb rounder and browner' }] : [], notes: [] });
    }
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [{ label: 'quay wall', y: 0.7, x0: 0.2, x1: 0.8 }] });
    if (req.task === 'animation.look-judge') {
      this.lookCalls++;
      const ids = [...user.matchAll(/^- (SH\d+)/gm)].map((m) => m[1]!);
      return answer({ scenes: ids.map((id, i) => (this.lookCalls === 1 && i === 0 ? { id, styleMatch: 8, legibility: 3, composition: 4, onBrief: 7, physics: 8, issues: ['the trader is too small and stands off the floor'] } : { id, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    }
    this.choreographies.push(user);
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    const first = shots[0]!;
    const w = (i: number) => first.words[Math.min(first.words.length - 1, i)]!;
    const out: ChoreographyOutput = {
      scenes: [
        {
          shotKey: first.key,
          set: 'quay-at-dusk',
          colour: '#f2d9a6',
          actors: [
            {
              id: 'trader',
              character: 'bulb-trader',
              subjectKey: null,
              x: 0.35,
              height: 0.6,
              flip: false,
              enter: { at: w(0), from: 'left' },
              exit: null,
              poses: [{ at: w(3), pose: 'point' }],
              talk: [{ from: w(1), to: w(5) }],
              hops: [w(6)],
              sizeGag: false,
            },
          ],
          props: [{ id: 'bulb', prop: 'tulip-bulb', height: 0.12, keys: [{ at: w(2), x: 0.6, y: -0.2, rotation: 0 }, { at: w(4), x: 0.62, y: 0.62, rotation: 90 }], arc: 60, landing: 'bounce', placement: 'moves' }],
          pops: [{ at: w(4), until: null, text: '!', x: 0.7, y: 0.3, size: 120, colour: null, rotation: -8 }],
          shapes: [],
          camera: [{ at: w(7), zoom: 1.2, x: 0, y: 0, ease: 'snap' }],
        },
      ],
      newCast: { characters: [], poses: [{ character: 'bulb-trader', pose: 'point', description: null }], props: [], sets: [] },
    };
    return answer(out);
  }
}

/** Two beats: up to the first block's end, then to the end of the scope (so two shots, one per beat). */
function twoBeats(prompt: string) {
  const all = fakeBeats(prompt);
  const ids = cutPointsIn(prompt);
  const firstEnd = ids.find((id) => id.endsWith(':end') && id !== ids[ids.length - 1]) ?? ids[Math.floor(ids.length / 2)]!;
  const [a] = all.beats;
  return { beats: [{ ...a!, from: ids[0]!, to: firstEnd }, { ...a!, from: firstEnd, to: SCOPE_END, title: 'The rest (test)' }], subjects: [] };
}

/** A generated tone (no download): the library's one track, tagged with an allowed tone. */
function wav(seconds: number): Uint8Array {
  const rate = 22_050;
  const s = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < s.length; i++) s[i] = Math.round((Math.sin((2 * Math.PI * 196 * i) / rate) + 0.5 * Math.sin((2 * Math.PI * 294 * i) / rate)) * 8_000);
  return encodeWav(s, rate);
}

function setup() {
  const ai = new FakeRenderAI();
  ai.beats = twoBeats;
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  const render: StageHandler = createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, narrationAudio: (id) => voice.assemblyAudio(id), ...(browserExecutable ? { browserExecutable } : {}) });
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
      ANIMATION_RENDER: render,
    },
    retryBaseDelayMs: 0,
  });
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true });
  return { ai, providers, projects, runner, voice, storyboards, animation };
}
type Setup = ReturnType<typeof setup>;

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** An approved two-shot storyboard of a 20-second opening audition (MOCK voice), the project in History & Economics. */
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
  // The test's stand-in for a person's approval of the preview (its own rules are the storyboard engine's tests).
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  const { channelId } = await seedAnimationLibrary(db, s.providers.storage);
  await setProjectChannel(db, p.id, channelId);
  return { projectId: p.id, storyboardId: board.id, version: board.version };
}

const jobOf = (projectId: string, type: JobType) => db.job.findFirstOrThrow({ where: { projectId, type }, orderBy: { createdAt: 'desc' } });

describe('the animated render (scripted AI, MOCK images, storage and voice, real database, real Remotion and ffmpeg)', () => {
  it('renders an approved two-shot storyboard into an MP4 that passes the probe check, with a complete report, the project left where it was', { timeout: 600_000 }, async () => {
    const s = setup();
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    expect(await db.shot.count({ where: { storyboardId } })).toBe(2);
    await importTrack({ db, storage: s.providers.storage }, { bytes: wav(30) }, { source: 'OTHER', title: 'Test bed', artist: null, licence: 'Test licence.', attribution: 'Music: Test bed (test)', originUrl: null, tags: { tones: ['serious', 'dramatic'], energy: 2, instrumentation: ['sine'] } }, 'test');
    const before = await db.project.findUniqueOrThrow({ where: { id: projectId } });

    // The estimate, then refusals: above the server ceiling, an unconfirmed request, an unapproved version.
    const estimate = await s.animation.estimate(projectId, storyboardId, version);
    // One choreography call, the art director, a QA call per expected picture, the review, two look rounds, one re-staging.
    expect(estimate).toMatchObject({ blocked: null, shots: 2, stageShots: 2, sections: 1, imagesUsd: 0, ceilingUsd: 3, eligibleTracks: 1 });
    expect(estimate.aiCalls).toBe(1 + 1 + estimate.newImages + 1 + 2 + 1);
    expect(estimate.newImages).toBeGreaterThan(0);
    await expect(s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 4 }, 'editor')).rejects.toThrow(/above the ceiling/);
    await expect(s.animation.render(projectId, { storyboardId, version, confirm: false as true, maxCostUsd: 2 }, 'editor')).rejects.toThrow();
    await expect(s.animation.render(projectId, { storyboardId, version: version + 1, confirm: true, maxCostUsd: 2 }, 'editor')).rejects.toThrow(/not v/);

    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    expect(render).toMatchObject({ status: 'QUEUED', storyboardId, storyboardVersion: version, maxCostUsd: 2 });
    // One render at a time.
    await expect(s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor')).rejects.toThrow(/already queued/);
    await s.runner.drain();

    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    const view = await s.animation.get(render.id);
    expect(view).toMatchObject({ status: 'SUCCEEDED', videoUrl: `/api/media/${view.assetId}` });
    const report = AnimationRenderReport.parse(view.report);
    expect(report).toMatchObject({ width: 640, height: 360 });
    expect(report.scenes.list.map((x) => [x.id === 'title' ? 'title' : 'shot', x.template, x.source])).toEqual([
      ['title', 'motion', 'title'],
      ['shot', 'stage', 'choreography'],
      ['shot', 'stage', 'fallback'],
    ]);
    expect(report.fallbacks).toHaveLength(1);
    expect(report.newCast.map((c) => `${c.kind}:${c.key}`)).toEqual(expect.arrayContaining(['set:quay-at-dusk', 'character:bulb-trader', 'pose:bulb-trader/point', 'prop:tulip-bulb']));
    expect(report.missingCast).toEqual([]);
    expect(report.music.narrationOnly).toBe(false);
    expect(report.music.cues.length).toBeGreaterThan(0);
    expect(report.music.attributions).toEqual(['Music: Test bed (test)']);
    expect(report.levels).toMatchObject({ speechSource: 'words' });
    expect(report.stillCheck.ok).toBe(true);
    expect(report.probe).toMatchObject({ width: 640, height: 360, sar: '1:1', hasAudio: true, check: { ok: true, problems: [] } });
    expect(report.checks.find((c) => c.name === 'probe')).toMatchObject({ ok: true });
    expect(report.render?.frames).toBe(Math.round((report.durationMs / 1000) * 30));
    expect(report.costs).toMatchObject({ ceilingUsd: 2, imagesUsd: 0 });
    expect(Object.keys(report.stepsMs)).toEqual(expect.arrayContaining(['direct', 'choreograph', 'cast', 'review', 'render', 'look', 'restage', 'render.2', 'mix', 'total']));

    // The MP4 is a stored VIDEO_CLIP media asset; the spec is kept with the render.
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: view.assetId! } });
    expect(asset).toMatchObject({ projectId, kind: 'VIDEO_CLIP', mimeType: 'video/mp4', width: 640, height: 360 });
    const bytes = await s.providers.storage.get(asset.storageKey);
    expect(bytes.byteLength).toBeGreaterThan(10_000);
    const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
    expect((row.spec as { scenes: unknown[] }).scenes).toHaveLength(3);
    // Revision 2: the art director's plan, the anchors, the asset QA, the contact-sheet review and the look judge.
    expect(report.castPlan).toMatchObject({ source: 'ai', period: 'Haarlem, 1637', characters: [{ key: 'bulb-trader', costume: expect.stringContaining('brown coat') }] });
    expect(report.checks.find((c) => c.name === 'style-anchors')).toMatchObject({ ok: true });
    expect(report.castQa!.length).toBeGreaterThanOrEqual(report.newCast.length);
    expect(report.castQa!.every((q) => q.status === 'APPROVED')).toBe(true);
    expect(report.castReview).toMatchObject({ ran: true, flagged: [{ kind: 'prop', key: 'tulip-bulb', regenerated: true, fixed: true }] });
    expect(report.look).toMatchObject({ ran: true, rounds: 2, ok: true });
    const firstShot = report.scenes.list[1]!.id;
    expect(report.look!.scenes.find((x) => x.id === firstShot)).toMatchObject({ restaged: true, ok: true });
    expect(report.look!.scenes).toHaveLength(2);
    expect(report.checks.find((c) => c.name === 'look')).toMatchObject({ ok: true });
    expect(report.checks.find((c) => c.name === 'cast-qa')).toMatchObject({ ok: true });
    // The choreographer stages with the plan's cast; the re-staging call carries the look review's fixes.
    expect(s.ai.choreographies).toHaveLength(2);
    expect(s.ai.choreographies[0]).toMatch(/CAST FOR THIS VIDEO/);
    expect(s.ai.choreographies[1]).toMatch(/RE-STAGING[\s\S]*the trader is too small/);
    expect(s.ai.animationCalls).toMatchObject({ 'animation.art-direction': 1, 'animation.choreograph': 2, 'animation.cast-review': 1, 'animation.look-judge': 2 });
    // Every call through the ledger: one QA per picture (the review's redraw included).
    const calls = await db.providerCall.findMany({ where: { jobId: job.id } });
    const images = calls.filter((c) => c.operation === 'image.generate').length;
    expect(images).toBe(report.newCast.length + 1);
    expect(s.ai.animationCalls['animation.cast-qa']).toBe(images);
    // One surfaces call per set the render may show (and the set anchor), read once and kept on the set.
    const surfaces = s.ai.animationCalls['animation.set-surfaces'] ?? 0;
    expect(surfaces).toBeGreaterThanOrEqual(1);
    expect(calls.filter((c) => c.operation === 'generateObject')).toHaveLength(1 + 2 + images + 1 + 2 + surfaces);
    // The contact sheet is stored with the project.
    expect(await db.mediaAsset.findUnique({ where: { id: report.castReview!.sheetAssetId! } })).toMatchObject({ projectId, kind: 'IMAGE' });
    // A side job: the project did not move.
    const after = await db.project.findUniqueOrThrow({ where: { id: projectId } });
    expect([after.status, after.phaseSeq]).toEqual([before.status, before.phaseSeq]);
    expect((await jobOf(projectId, 'ANIMATION_RENDER')).id).toBe(job.id);
    const summary = await db.projectEvent.findFirst({ where: { jobId: job.id, message: { startsWith: 'animation render summary' } } });
    expect(summary).not.toBeNull();
  });

  it("renders an anthology episode's story as a member segment: no title card, no burned-in captions, and a report that says where its narration starts", { timeout: 600_000 }, async () => {
    const s = setup();
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    await importTrack({ db, storage: s.providers.storage }, { bytes: wav(30) }, { source: 'OTHER', title: 'Test bed', artist: null, licence: 'Test licence.', attribution: 'Music: Test bed (test)', originUrl: null, tags: { tones: ['serious', 'dramatic'], energy: 2, instrumentation: ['sine'] } }, 'test');
    // The project's kind alone picks the variant: the same storyboard, the same job, the same channel.
    await db.project.update({ where: { id: projectId }, data: { kind: 'EPISODE_STORY' } });

    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'editor');
    await s.runner.drain();
    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.error).toBeNull();
    expect(done.status).toBe('SUCCEEDED');
    const view = await s.animation.get(render.id);
    expect(view.status).toBe('SUCCEEDED');
    const report = AnimationRenderReport.parse(view.report);

    // The report names the variant and where the narration starts on the segment's clock (the assembler's captions read it).
    expect(report.variant).toBe('EPISODE_MEMBER');
    const shots = await db.shot.findMany({ where: { storyboardId }, orderBy: { sortOrder: 'asc' } });
    expect(report.narrationOffsetMs).toBe(0 - shots[0]!.startMs!);
    // No title entry: the two shots only, the first from the segment's first frame.
    expect(report.scenes.list.map((x) => [x.id === 'title' ? 'title' : 'shot', x.template])).toEqual([
      ['shot', 'stage'],
      ['shot', 'stage'],
    ]);
    expect(report.scenes.list[0]!.startMs).toBe(0);
    expect(report.look!.scenes).toHaveLength(2);

    // The stored spec: no title scene, the first shot fades in from black, and no burned-in captions.
    const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
    const spec = row.spec as { durationMs: number; captions?: unknown; scenes: { id: string; startMs: number; transitionIn: string }[] };
    expect(spec.scenes).toHaveLength(2);
    expect(spec.scenes.some((x) => x.id === 'title')).toBe(false);
    expect(spec.scenes[0]).toMatchObject({ startMs: 0, transitionIn: 'fade' });
    expect(spec.captions).toBeUndefined();

    // The segment is a whole, sound MP4 of the spec's length.
    expect(report.durationMs).toBe(spec.durationMs);
    expect(report.stillCheck.ok).toBe(true);
    expect(report.probe).toMatchObject({ width: 640, height: 360, hasAudio: true, check: { ok: true, problems: [] } });
    expect(report.render?.frames).toBe(Math.round((report.durationMs / 1000) * 30));
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: view.assetId! } });
    expect(asset).toMatchObject({ projectId, kind: 'VIDEO_CLIP', mimeType: 'video/mp4' });
  });
});
