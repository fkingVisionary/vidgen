import { randomUUID } from 'node:crypto';
import { AnimationRenderJobInput, SCOPE_END } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, ProviderError, createProviders, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { setProjectChannel } from '../channel/service.ts';
import { createAnimationRenderStage } from './job.ts';
import { AnimationService } from './service.ts';

/**
 * NS-2: the look the owner chooses for a story before its first render, against a real database (MOCK images, storage
 * and voice, a scripted AI): the estimate says the look and whether it can still be chosen, the choice is kept with the
 * project, the render's job carries it and picks the anchors by it, and once a render has started it stands.
 */

const db = useTestDatabase();

/** The storyboard's planning calls; every animation call is refused for want of credit, so a render stops at its first. */
class NoCreditForRenders extends FakeStoryboardAI {
  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task.startsWith('animation.')) throw new ProviderError(this.info.name, 'Your credit balance is too low (test)', false, { status: 402 });
    return super.generateObject(req);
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
  const ai = new NoCreditForRenders();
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
      ANIMATION_RENDER: createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, narrationAudio: (id) => voice.assemblyAudio(id) }),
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

/** The channel's guide with a modern figure and place, as the owner's pick of them leaves it (its pictures are not needed here). */
async function withModernLook(projectId: string) {
  const { channelGuideId } = await db.project.findUniqueOrThrow({ where: { id: projectId } });
  const row = await db.channelStyleGuide.findUniqueOrThrow({ where: { id: channelGuideId! } });
  await db.channelStyleGuide.update({ where: { id: row.id }, data: { visualStyle: { ...(row.visualStyle as object), modernAnchors: { character: randomUUID(), set: randomUUID() } } } });
}

describe('the look a story is drawn in, chosen before its first render (NS-2)', () => {
  it('is said with the estimate, kept with the project, carried by the render, and stands once a render has started', { timeout: 240_000 }, async () => {
    const s = setup();
    const { projectId, storyboardId, version } = await approvedStoryboard(s);
    const look = async () => (await s.animation.estimate(projectId, storyboardId, version)).look!;

    // One look only: nothing to choose.
    expect(await look()).toMatchObject({ modern: false, chosen: null, choosable: false });
    await expect(s.animation.chooseLook(projectId, 'MODERN', 'owner')).rejects.toThrow('The channel has one look only');

    await withModernLook(projectId);
    await db.project.update({ where: { id: projectId }, data: { metadata: { kept: 'as it was' } } });
    expect(await look()).toMatchObject({ modern: false, chosen: null, choosable: true });

    // Chosen, changed back, and chosen again: one event each, and the rest of the project's record as it was.
    expect(await s.animation.chooseLook(projectId, 'MODERN', 'owner')).toBe('MODERN');
    expect(await look()).toMatchObject({ modern: true, unsure: null, chosen: 'MODERN', choosable: true });
    await s.animation.chooseLook(projectId, 'MODERN', 'owner');
    await s.animation.chooseLook(projectId, null, 'owner');
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).metadata).toEqual({ kept: 'as it was' });
    await s.animation.chooseLook(projectId, 'MODERN', 'owner');
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).metadata).toEqual({ kept: 'as it was', look: 'MODERN' });
    const events = await db.projectEvent.findMany({ where: { projectId, type: 'STORY_LOOK_CHOSEN' }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => (e.data as { look: string | null }).look)).toEqual(['MODERN', null, 'MODERN']);

    // The render carries it, and picks the modern figure and place by it. While it waits the choice stands.
    const { render, job } = await s.animation.render(projectId, { storyboardId, version, confirm: true, maxCostUsd: 2 }, 'owner');
    expect(AnimationRenderJobInput.parse((await db.job.findUniqueOrThrow({ where: { id: job.id } })).input).look).toBe('MODERN');
    await expect(s.animation.chooseLook(projectId, 'PERIOD', 'owner')).rejects.toThrow('only before the first render of a story');
    await s.runner.drain();
    expect(await db.animationRender.findUniqueOrThrow({ where: { id: render.id } })).toMatchObject({ status: 'FAILED', startedAt: expect.any(Date) });
    const said = (await db.projectEvent.findMany({ where: { projectId, jobId: job.id } })).map((e) => e.message);
    expect(said.filter((m) => /^Modern anchors: .*, as its owner chose$/.test(m))).toHaveLength(1);

    // A render has started: its people and places are drawn in that look.
    expect(await look()).toMatchObject({ modern: true, chosen: 'MODERN', choosable: false });
    await expect(s.animation.chooseLook(projectId, null, 'owner')).rejects.toThrow('only before the first render of a story');
  });
});
