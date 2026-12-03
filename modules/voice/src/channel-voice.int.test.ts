import { historyEconomicsGuide } from '@docengine/core';
import { pinProjectGuide } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { ConflictError, JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, MockVoiceProvider, createProviders, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { FakeScriptAI } from '@docengine/script/testing';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { voiceGate } from './gate.ts';
import { resolveProduction } from './profiles.ts';
import { VoiceService } from './service.ts';
import { createVoiceStage } from './stage.ts';
import { loadProduction } from './views.ts';

/**
 * What a project narrates with: its own choice, else its channel's voice,
 * else the library default — unless the channel's profile requires a voice
 * chosen for it (voice.requireExplicit), where the plan is blocked instead.
 */

const db = useTestDatabase();
const voice = new MockVoiceProvider();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const AUDITION = { kind: 'AUDITION' as const, seconds: 60 };

function setup() {
  const ai = new FakeScriptAI();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, voice };
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate() } });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: { ...createMockStageHandlers(), STORY_MINING: createStoryMiningStage(), STORY_ARCHITECTURE: createStoryArchitectureStage(), SCRIPT: createScriptStage(), VOICE: createVoiceStage({ concurrency: 2 }) },
    retryBaseDelayMs: 0,
  });
  const service = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  return { ai, providers, projects, runner, service };
}
type Setup = ReturnType<typeof setup>;

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** A project whose script v1 is approved (synthetic dossier, fake model). */
async function approvedScript(s: Setup): Promise<string> {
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
  return p.id;
}

/** A channel with one guide version of this profile, and the project in it, pinned. */
async function inChannel(projectId: string, slug: string, name: string, profile: unknown) {
  const channel = await db.channel.create({ data: { slug, name } });
  await db.channelStyleGuide.create({ data: { channelId: channel.id, version: 1, visualStyle: json(guide.visualStyle), captionStyle: json(guide.captionStyle), musicTone: json(guide.musicTone), pacing: json(guide.pacing), rules: json(guide.rules), scriptStyle: 'DOCUMENTARY', profile: json(profile) } });
  await db.project.update({ where: { id: projectId }, data: { channelId: channel.id } });
  await pinProjectGuide(db, projectId);
  return channel;
}

const languageVersion = (projectId: string) => db.project.findUniqueOrThrow({ where: { id: projectId } }).then((p) => db.languageVersion.findUniqueOrThrow({ where: { projectId_language: { projectId, language: p.masterLanguage } } }));
const production = async (projectId: string, create = false) => resolveProduction(db, voice, await languageVersion(projectId), { create, actor: 'editor' });

describe("a channel's voice", () => {
  it("a project with no voice of its own narrates with its channel's (planned, run, and as the autopilot asks); the project's own choice wins", async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    const narrator = await s.service.createProfileFamily({ name: 'Channel narrator' }, 'editor');
    const own = await s.service.createProfileFamily({ name: 'Project narrator' }, 'editor');
    const channel = await inChannel(projectId, 'history-economics', 'History & Economics', guide.profile);

    // A channel with no voice and no requirement (History & Economics): the library default, as before.
    expect(await production(projectId, true)).toMatchObject({ mode: 'DEFAULT', blocked: null, problem: null });
    expect((await s.service.plan(projectId, { scope: AUDITION })).configuration.mode).toBe('DEFAULT');

    // The channel's voice, for a manual plan and run.
    await db.channel.update({ where: { id: channel.id }, data: { voiceProfileFamilyId: narrator.familyId } });
    expect(await production(projectId, true)).toMatchObject({ mode: 'CHANNEL', family: { id: narrator.familyId }, version: { id: narrator.versionId }, blocked: null, problem: null });
    const plan = await s.service.plan(projectId, { scope: AUDITION });
    expect([plan.profile.name, plan.configuration.mode, plan.blocked]).toEqual(['Channel narrator', 'CHANNEL', null]);
    const { run } = await s.service.createRun(projectId, { scope: AUDITION, selectionRevision: plan.configuration.selectionRevision }, 'editor');
    const made = await db.voiceRun.findFirstOrThrow({ where: { projectId, number: run } });
    expect(made.profileId).toBe(narrator.versionId);
    expect(made.config).toMatchObject({ selection: { mode: 'CHANNEL', revision: 0 } });
    // The autopilot's call (the channel's current version, named): the same version.
    const autopilot = await s.service.plan(projectId, { scope: { kind: 'FULL' }, profileId: narrator.versionId }, 'autopilot');
    expect(autopilot.profile.id).toBe(narrator.versionId);
    // The production view says so, and names the channel's voice (never "the library default").
    expect(await loadProduction({ db, providers: s.providers }, await db.project.findUniqueOrThrow({ where: { id: projectId } }))).toMatchObject({
      mode: 'CHANNEL',
      family: { id: narrator.familyId },
      problem: null,
      channel: { name: 'History & Economics', family: { id: narrator.familyId, name: 'Channel narrator' }, requireExplicit: false },
    });
    // Following the channel, with overrides of the project's: no profile of the project's is saved, so it is still the channel's voice.
    await s.service.setSelection(projectId, { familyId: null, overrides: { strategy: 'PLAIN' }, revision: 0 }, 'editor');
    expect(await production(projectId)).toMatchObject({ mode: 'CHANNEL', family: { id: narrator.familyId }, revision: 1, overrides: { strategy: 'PLAIN' } });

    // The project's own choice comes first.
    await s.service.setSelection(projectId, { familyId: own.familyId, revision: 1 }, 'editor');
    expect(await production(projectId)).toMatchObject({ mode: 'FOLLOW', family: { id: own.familyId } });
  });

  it('a channel that requires a voice of its own blocks the plan instead of falling back to the library default, until a voice is chosen', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    const narrator = await s.service.createProfileFamily({ name: 'Say What narrator' }, 'editor');
    const channel = await inChannel(projectId, 'say-what', 'Say What?', SAY_WHAT_PROFILE_V1);
    const reason = /^Say What\? narrates only with a voice chosen for it, and none is: set the channel's voice \(or choose one for this project\) — the library default is never used$/;

    const p = await production(projectId, true);
    expect(p.mode).toBe('DEFAULT');
    expect(p.blocked).toMatch(reason);
    const plan = await s.service.plan(projectId, { scope: AUDITION });
    expect(plan.blocked).toMatch(reason);
    // The autopilot's call when the channel has no voice: the plan is blocked (it escalates instead of starting).
    expect((await s.service.plan(projectId, { scope: { kind: 'FULL' } }, 'autopilot')).blocked).toMatch(reason);
    const err = await s.service.createRun(projectId, { scope: AUDITION }, 'editor').then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toMatch(reason);
    expect(await db.voiceRun.count({ where: { projectId } })).toBe(0);
    expect(await loadProduction({ db, providers: s.providers }, await db.project.findUniqueOrThrow({ where: { id: projectId } }))).toMatchObject({ problem: expect.stringMatching(reason), channel: { name: 'Say What?', family: null, requireExplicit: true } });

    // A voice of another family, named for the run, is a person's choice: not blocked.
    expect((await s.service.plan(projectId, { scope: AUDITION, profileId: narrator.versionId })).blocked).toBeNull();
    // The channel's voice unblocks it.
    await db.channel.update({ where: { id: channel.id }, data: { voiceProfileFamilyId: narrator.familyId } });
    expect(await production(projectId)).toMatchObject({ mode: 'CHANNEL', blocked: null });
    expect((await s.service.plan(projectId, { scope: AUDITION })).blocked).toBeNull();
    // So does the project's own choice, with no channel voice.
    await db.channel.update({ where: { id: channel.id }, data: { voiceProfileFamilyId: null } });
    await s.service.setSelection(projectId, { familyId: narrator.familyId, revision: 0 }, 'editor');
    expect(await production(projectId)).toMatchObject({ mode: 'FOLLOW', blocked: null });
  });

  it('while the channel blocks production, the library default is never heard: not named, not in a comparison, not on a retake — a voice someone chose is', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    // A run with the library default, made before the project joined the channel.
    const planned = await s.service.plan(projectId, { scope: AUDITION });
    const library = planned.profile;
    expect(planned.configuration.mode).toBe('DEFAULT');
    const { run: old } = await s.service.createRun(projectId, { scope: AUDITION, productionVersionId: library.id }, 'editor');
    await s.runner.drain();
    const narrator = await s.service.createProfileFamily({ name: 'Say What narrator' }, 'editor');
    await inChannel(projectId, 'say-what', 'Say What?', SAY_WHAT_PROFILE_V1);
    const reason = /Say What\? narrates only with a voice chosen for it, and none is/;

    // The library default named (as the dashboard sent the version it planned with) is still blocked.
    expect((await s.service.plan(projectId, { scope: AUDITION, profileId: library.id })).blocked).toMatch(reason);
    await expect(s.service.createRun(projectId, { scope: AUDITION, profileId: library.id }, 'editor')).rejects.toThrow(reason);
    await expect(s.service.createExperiment(projectId, { scope: AUDITION, name: 'Two voices', confirm: true, variants: [{ label: 'A', profileId: library.id }, { label: 'B', profileId: narrator.versionId }] }, 'editor')).rejects.toThrow(reason);
    // A retake of the run made with it, on the run's own voice.
    const oldRun = await db.voiceRun.findFirstOrThrow({ where: { projectId, number: old }, include: { chunks: { orderBy: { chunkIndex: 'asc' } } } });
    await expect(s.service.regenerate(oldRun.id, { chunkIds: [oldRun.chunks[0]!.id] }, 'editor')).rejects.toThrow(new RegExp(`^Voice run ${old} narrates with ${library.name} v${library.version}, which nobody chose for this channel: ${reason.source}`));
    expect(await db.voiceRun.count({ where: { projectId } })).toBe(1);
    expect(await db.voiceGeneration.count({ where: { runId: oldRun.id } })).toBe(oldRun.chunks.length);

    // A voice someone chose is heard: a run with it, and a retake on it.
    const { run: chosen } = await s.service.createRun(projectId, { scope: AUDITION, profileId: narrator.versionId }, 'editor');
    await s.runner.drain();
    const chosenRun = await db.voiceRun.findFirstOrThrow({ where: { projectId, number: chosen }, include: { chunks: { orderBy: { chunkIndex: 'asc' } } } });
    expect(chosenRun.profileId).toBe(narrator.versionId);
    expect((await s.service.regenerate(chosenRun.id, { chunkIds: [chosenRun.chunks[0]!.id] }, 'editor')).takes).toBe(1);
  });

  it('a run planned on the production profile names no version: it is guarded to the version planned, refused once production moved on', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    const own = await s.service.createProfileFamily({ name: 'Project narrator' }, 'editor');
    await s.service.setSelection(projectId, { familyId: own.familyId, revision: 0 }, 'editor');
    const plan = await s.service.plan(projectId, { scope: AUDITION });
    expect(plan.profile.id).toBe(own.versionId);
    // A newer version of the family it follows, saved in another tab: production narrates with it now.
    await s.service.newProfileVersion(own.familyId, { fields: { strategy: 'EXPRESSIVE' } }, 'editor');
    const request = { scope: AUDITION, productionVersionId: plan.profile.id, selectionRevision: plan.configuration.selectionRevision };
    await expect(s.service.createRun(projectId, request, 'editor')).rejects.toThrow(/^The production profile is now Project narrator v2, not the version this was planned with: plan again$/);
    await expect(s.service.createExperiment(projectId, { ...request, name: 'Two ways', confirm: true, variants: [{ label: 'A', strategy: 'PLAIN' }, { label: 'B', strategy: 'RESTRAINED' }] }, 'editor')).rejects.toThrow(/plan again$/);
    expect(await db.voiceRun.count({ where: { projectId } })).toBe(0);
    const again = await s.service.plan(projectId, { scope: AUDITION });
    const { run } = await s.service.createRun(projectId, { scope: AUDITION, productionVersionId: again.profile.id, selectionRevision: again.configuration.selectionRevision }, 'editor');
    expect((await db.voiceRun.findFirstOrThrow({ where: { projectId, number: run } })).config).toMatchObject({ selection: { mode: 'FOLLOW' } });
  });
});
