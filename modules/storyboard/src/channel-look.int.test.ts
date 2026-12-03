import { adoptLatestGuide, pinProjectGuide } from '@docengine/channel';
import { NewChannelProfile, StoryboardContent, historyEconomicsGuide, visualPreset } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { storyboardGate } from './gate.ts';
import { VisualProfileError, ensurePresets, ensureVisualPreset, resolveVisualProduction } from './profiles.ts';
import { StoryboardService } from './service.ts';
import { createStoryboardStage } from './stage.ts';
import { FakeStoryboardAI, acmeCatalog, fakeBeats } from './testing.ts';

/**
 * A channel's look in the storyboard, against a real database: the
 * illustrated documentary preset made once when a channel asks for it (the
 * library's first use still makes the five); a project that chose no profile
 * of its own planned with the family its pinned guide version names, before
 * the library default; and a storyboard planned for the channel told its
 * framing and look, with no archival material offered or kept.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;

function setup() {
  const ai = new FakeStoryboardAI();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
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
      VISUAL_PLAN: createStoryboardStage('VISUAL_PLAN', { catalog }),
      STORYBOARD_PREVIEW: createStoryboardStage('STORYBOARD_PREVIEW', { catalog }),
    },
    retryBaseDelayMs: 0,
  });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  return { ai, projects, runner, voice, storyboards };
}
type Setup = ReturnType<typeof setup>;

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

/** A project with an approved script and an opening audition narrated with the MOCK voice: VOICE_REVIEW. */
async function narrated(s: Setup): Promise<{ projectId: string; runId: string }> {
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
  const { run: number } = await s.voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 60 } }, 'editor');
  await s.runner.drain();
  const run = await db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  return { projectId: p.id, runId: run.id };
}

/** A guide version of a channel whose profile is Say What?'s, naming this visual profile family. */
async function guideVersion(channelId: string, version: number, visualProfileFamilyId: string | null) {
  const content = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
  const profile = NewChannelProfile.parse({ ...SAY_WHAT_PROFILE_V1, visual: { ...SAY_WHAT_PROFILE_V1.visual, visualProfileFamilyId } });
  return db.channelStyleGuide.create({
    data: { channelId, version, visualStyle: json(content.visualStyle), captionStyle: json(content.captionStyle), musicTone: json(content.musicTone), pacing: json(content.pacing), rules: json(content.rules), scriptStyle: 'DOCUMENTARY', profile: json(profile) },
  });
}

/** The project put in the channel, pinned to its newest guide version. */
async function bind(projectId: string, channelId: string) {
  await db.project.update({ where: { id: projectId }, data: { channelId } });
  await pinProjectGuide(db, projectId);
}

describe("a channel's look in the storyboard (real database)", () => {
  it('makes a preset a channel asks for once, whatever asks at the same time, beside the five and never the library default', async () => {
    await ensurePresets(db);
    expect(await db.visualProfileFamily.count()).toBe(5);
    const families = await Promise.all(Array.from({ length: 4 }, (_, i) => ensureVisualPreset(db, 'illustrated-documentary', `editor ${i}`)));
    expect(new Set(families.map((f) => f.id)).size).toBe(1);
    expect(await db.visualProfileFamily.count()).toBe(6);
    const family = families[0]!;
    expect(family).toMatchObject({ name: 'Illustrated Documentary', isDefault: false, archivedAt: null });
    const v1 = await db.visualProfile.findFirstOrThrow({ where: { familyId: family.id } });
    expect(v1).toMatchObject({ version: 1, origin: { kind: 'PRESET', preset: 'illustrated-documentary' } });
    expect(v1.config).toEqual(visualPreset('illustrated-documentary')!.config);
    expect((await db.visualProfileFamily.findMany({ where: { isDefault: true } })).map((f) => f.name)).toEqual(['Cinematic History']);
    // A renamed or archived preset is still the preset: it is returned, not made again.
    await db.visualProfileFamily.update({ where: { id: family.id }, data: { name: 'Our drawn look', archivedAt: new Date() } });
    expect((await ensureVisualPreset(db, 'illustrated-documentary')).id).toBe(family.id);
    await ensurePresets(db);
    expect(await db.visualProfileFamily.count()).toBe(6);
    await expect(ensureVisualPreset(db, 'no-such-preset')).rejects.toThrow(/No visual preset "no-such-preset" \(the presets: cinematic-history, .*illustrated-documentary\)/);
  });

  it("asked for first, it is made alone: the library's first use still makes the five, the first the library default", async () => {
    const family = await ensureVisualPreset(db, 'illustrated-documentary');
    expect(await db.visualProfileFamily.count()).toBe(1);
    expect(family.isDefault).toBe(false);
    await ensurePresets(db);
    expect(await db.visualProfileFamily.count()).toBe(6);
    expect((await db.visualProfileFamily.findMany({ where: { isDefault: true } })).map((f) => f.name)).toEqual(['Cinematic History']);
  });

  it("resolves a project that chose no profile to the family its pinned guide names, between the project's own choice and the library default", async () => {
    const s = setup();
    await ensurePresets(db);
    const drawn = await ensureVisualPreset(db, 'illustrated-documentary');
    const crime = (await db.visualProfile.findFirstOrThrow({ where: { origin: { path: ['preset'], equals: 'dark-true-crime' } }, include: { family: true } })).family;
    const channel = await db.channel.create({ data: { slug: 'say-what', name: 'Say What?', niche: null } });
    await guideVersion(channel.id, 1, drawn.id);
    const project = await s.projects.createProject(tulipInput, 'test');
    const loose = await s.projects.createProject({ ...tulipInput, title: 'Loose' }, 'test');
    await bind(project.id, channel.id);

    const p = await resolveVisualProduction(db, project.id);
    expect(p).toMatchObject({ mode: 'CHANNEL', revision: 0, family: { id: drawn.id }, version: { version: 1 }, effective: { realism: 'ILLUSTRATED', archival: 'NEVER' } });
    expect(p.notices.join(' ')).toMatch(/No profile chosen for this project: Say What\?'s visual profile \(Illustrated Documentary\) is used/);
    expect(await s.storyboards.production(project.id)).toMatchObject({ mode: 'CHANNEL', family: { name: 'Illustrated Documentary', isDefault: false }, profile: { version: 1 } });
    // A project in no channel: the library default, as before.
    expect(await resolveVisualProduction(db, loose.id)).toMatchObject({ mode: 'DEFAULT', family: { name: 'Cinematic History' } });

    // Overrides without a choice of the project's own lie over the channel's profile.
    await s.storyboards.setSelection(project.id, { familyId: null, overrides: { density: 'SPARSE' }, revision: 0 }, 'editor');
    expect((await db.projectEvent.findFirstOrThrow({ where: { projectId: project.id, type: 'VISUAL_PROFILE_SELECTED' } })).message).toMatch(/^Visual profile: Say What\?'s visual profile \(Illustrated Documentary\); 1 setting\(s\) overridden/);
    const over = await resolveVisualProduction(db, project.id);
    expect(over).toMatchObject({ mode: 'CHANNEL', revision: 1, effective: { density: 'SPARSE', archival: 'NEVER' }, provenance: { density: 'PROJECT' } });

    // The project's own choice comes first; giving it up returns to the channel's.
    await s.storyboards.setSelection(project.id, { familyId: crime.id, overrides: {}, revision: 1 }, 'editor');
    expect(await resolveVisualProduction(db, project.id)).toMatchObject({ mode: 'FOLLOW', family: { id: crime.id } });
    await s.storyboards.setSelection(project.id, { familyId: null, overrides: {}, revision: 2 }, 'editor');
    expect(await resolveVisualProduction(db, project.id)).toMatchObject({ mode: 'CHANNEL', family: { id: drawn.id } });

    // A newer guide version naming another family changes nothing until the project adopts it.
    await guideVersion(channel.id, 2, crime.id);
    expect(await resolveVisualProduction(db, project.id)).toMatchObject({ mode: 'CHANNEL', family: { id: drawn.id } });
    await adoptLatestGuide(db, project.id, 'editor');
    expect(await resolveVisualProduction(db, project.id)).toMatchObject({ mode: 'CHANNEL', family: { id: crime.id } });
    // A version naming no family: the library default.
    await guideVersion(channel.id, 3, null);
    await adoptLatestGuide(db, project.id, 'editor');
    expect(await resolveVisualProduction(db, project.id)).toMatchObject({ mode: 'DEFAULT', family: { name: 'Cinematic History' } });

    // A family the library does not have is an error naming the channel, never the library default.
    const gone = '00000000-0000-4000-8000-000000000001';
    await guideVersion(channel.id, 4, gone);
    await adoptLatestGuide(db, project.id, 'editor');
    const err = await resolveVisualProduction(db, project.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VisualProfileError);
    expect((err as Error).message).toBe(`Say What?'s profile names the visual profile ${gone}, which is not in the library: set the channel's visual profile again`);
  });

  it("plans a storyboard with the channel's look and framing: illustrated, no archival material offered or kept", async () => {
    const s = setup();
    const { projectId, runId } = await narrated(s);
    const drawn = await ensureVisualPreset(db, 'illustrated-documentary');
    const channel = await db.channel.create({ data: { slug: 'say-what', name: 'Say What?', niche: null } });
    await guideVersion(channel.id, 1, drawn.id);
    await bind(projectId, channel.id);
    // The model proposes archival images and news footage as options anyway.
    s.ai.beats = (prompt) => {
      const out = fakeBeats(prompt);
      return { ...out, beats: out.beats.map((b) => ({ ...b, options: { A: b.options.A, B: { treatment: 'ARCHIVAL_IMAGE', concept: 'A period print (test).' }, C: { treatment: 'NEWS_FOOTAGE', concept: 'Newsreel (test).' } } })) };
    };
    const production = await s.storyboards.production(projectId);
    expect(production).toMatchObject({ mode: 'CHANNEL', family: { name: 'Illustrated Documentary' } });
    await s.storyboards.generate(projectId, { narration: { runId }, selectionRevision: production.revision, confirm: true }, 'editor');
    await s.runner.drain();

    const row = await db.storyboard.findFirstOrThrow({ where: { projectId } });
    const content = StoryboardContent.parse(row.content);
    expect(content.inputs.profile).toMatchObject({ mode: 'CHANNEL', familyId: drawn.id, familyName: 'Illustrated Documentary', version: 1, effective: { realism: 'ILLUSTRATED', archival: 'NEVER' } });
    // The prompts name the channel's film and look.
    for (const task of ['storyboard.beats', 'storyboard.shots']) {
      const system = s.ai.storyboardSystems[task]?.[0] ?? '';
      expect(system).toMatch(/^You plan the (visual beats|shots of some visual beats) of an illustrated true-story documentary's storyboard/);
      expect(system).toContain('- Archival material: never;');
      expect(system).not.toContain("a documentary's storyboard");
    }
    // No archival-only treatment is offered in the brief, and none proposed is kept.
    const brief = s.ai.prompts['storyboard.beats']![0]!;
    expect(brief).toMatch(/Treatments allowed over \w+ words: /);
    expect(brief).not.toMatch(/Treatments allowed over [^\n]*(ARCHIVAL_IMAGE|ARCHIVAL_VIDEO|NEWS_FOOTAGE)/);
    expect(content.normalization.filter((n) => /is archival material, which the visual profile never uses; replaced by/.test(n)).length).toBeGreaterThan(0);
    const beats = await db.visualBeat.findMany({ where: { storyboardId: row.id } });
    expect(beats.length).toBeGreaterThan(0);
    for (const b of beats) expect(JSON.stringify(b)).not.toMatch(/ARCHIVAL_IMAGE|NEWS_FOOTAGE/);
    const shots = await db.shot.findMany({ where: { storyboardId: row.id } });
    expect(shots.length).toBeGreaterThan(0);
    expect(shots.filter((x) => x.productionMethod === 'ARCHIVAL_SOURCING' || x.treatment === 'ARCHIVAL_IMAGE' || x.treatment === 'NEWS_FOOTAGE')).toEqual([]);
  });
});
