import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { EPISODE_STATUS_CHANGED, EpisodeStatusChangedData } from '@docengine/core';
import { EPISODE_PITCH_TASK, EPISODE_STORY_COMMISSIONED } from '@docengine/judge';
import { CountingSearch, FakePitchAI, experimentsPitch } from '@docengine/judge/episodes/testing';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo, type TextGenerationResult } from '@docengine/providers';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { researched, scriptApproved, storyOf } from '../../../test/fixtures/episode-director.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { createContainer, nudgeAfterJob, runsEpisodeSweep, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The EpisodeDirector on the production wiring (docs/design/ANTHOLOGY_EPISODES.md §3, behind EPISODES_ENABLED): an
 * episode pitched by its job, approved at Gate 1 with the owner's stories first, commissioned, its stories accepted by
 * the Autopilot's COMMISSION, scripted, and handed to ORDERING (the step A5b2 builds). The container wires the nudges:
 * Gate 1 and the Autopilot nudge the Director, a settled job of an episode's project has it look, and its status
 * changes nudge the members. A scripted model and search, MOCK providers otherwise, a real database: nothing is paid.
 * With the flag off nothing of this exists.
 */

const db = useTestDatabase();
let open: AppContainer[] = [];

afterEach(async () => {
  for (const c of open) await c.close();
  open = [];
});

/** One model for the studio: the pitch writer answers the pitch, the studio's fake everything else. */
class RoutingAI implements AIProvider {
  readonly info: ProviderInfo;
  constructor(
    readonly studio: FakeStudioAI,
    readonly pitch: FakePitchAI,
  ) {
    this.info = studio.info;
  }
  /** The studio's fake writes no free text (it throws). */
  generateText(): Promise<TextGenerationResult> {
    return this.studio.generateText();
  }
  generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    return req.task === EPISODE_PITCH_TASK ? this.pitch.generateObject(req) : this.studio.generateObject(req);
  }
}

function start(extra: Record<string, string> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true', EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model', ...extra });
  const studio = new FakeStudioAI();
  const pitch = new FakePitchAI();
  const search = new CountingSearch();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai: new RoutingAI(studio, pitch), research: search } });
  open.push(c);
  return { c, studio, pitch, search, director: c.director!, episodes: c.episodes! };
}

/** Until the Director's and the Autopilot's nudges have all finished (each may start the other's). */
async function quiet(c: AppContainer): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await c.director?.settled();
    await c.autopilot.settled();
  }
}

const episodeOf = (id: string) => db.episode.findUniqueOrThrow({ where: { id } });
const statuses = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_STATUS_CHANGED }, orderBy: { createdAt: 'asc' } })).map((e) => {
    const d = EpisodeStatusChangedData.parse(e.data);
    return `${d.from ?? '-'}>${d.to} (${d.by})`;
  });

describe('the EpisodeDirector on the production wiring', () => {
  it("drives an episode from its pitch through Gate 1 (the owner's story first), COMMISSIONING and SCRIPTING to ORDERING", async () => {
    const s = start();
    const slug = 'say-what';
    const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1' } });
    expect(s.c.realStages).toContain('EPISODE_PITCH');

    // The pitch: the Director queues it, the runner runs it, and the settled job has the Director look again.
    const ep = await s.episodes.pitch(slug, 'owner');
    expect(await s.director.advance(ep.id, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 1, waiting: 'the pitch job is running' });
    expect(await db.job.findMany({ where: { projectId: ep.frameProjectId }, select: { type: true, status: true, input: true } })).toEqual([{ type: 'EPISODE_PITCH', status: 'QUEUED', input: { episodeId: ep.id, mode: 'INITIAL', want: 8 } }]);
    s.pitch.queue(experimentsPitch());
    const looked = vi.spyOn(s.director, 'advance');
    await s.c.runner.drain();
    await quiet(s.c);
    expect(looked).toHaveBeenCalledWith(ep.id, 'EPISODE_PITCH succeeded');
    looked.mockRestore();
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'PITCHED', theme: 'Experiments that went horribly wrong' });
    expect(await db.project.count({ where: { episodeId: ep.id, kind: 'EPISODE_STORY' } })).toBe(0);

    // Gate 1: the owner approves the theme and puts K5 first; the decision nudges the Director, which commissions.
    await s.episodes.decide(ep.id, { decision: 'APPROVE', first: ['K5'] }, 'owner');
    await quiet(s.c);
    const commissioned = await db.projectEvent.findMany({ where: { projectId: ep.frameProjectId, type: EPISODE_STORY_COMMISSIONED }, orderBy: { createdAt: 'asc' } });
    expect(commissioned.map((e) => (e.data as { candidateKey: string }).candidateKey)).toEqual(['K5', 'K1', 'K2', 'K3', 'K4']);
    const stories = await Promise.all(['K5', 'K1', 'K2', 'K3', 'K4'].map((k) => storyOf(db, ep.id, k)));
    for (const p of stories) expect(await db.job.findMany({ where: { projectId: p }, select: { type: true, status: true } })).toEqual([{ type: 'RESEARCH', status: 'QUEUED' }]);
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'COMMISSIONING', holdReason: null });

    // Each story's research is in; the Autopilot's COMMISSION accepts it and nudges the Director, which reconciles it.
    for (const p of stories) {
      await researched(db, p);
      await s.c.autopilot.advance(p, 'RESEARCH succeeded');
      await quiet(s.c);
    }
    expect(s.studio.judgePrompts.COMMISSION ?? []).toHaveLength(5);
    const rows = await db.commissioningDecision.findMany({ where: { episodeId: ep.id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => [r.stage, r.outcome, r.decidedBy, r.projectId])).toEqual(stories.map((p) => ['RESEARCH', 'ACCEPTED', 'judge', p]));
    expect(Object.fromEntries((await db.episodeCandidate.findMany({ where: { episodeId: ep.id } })).map((c) => [c.candidateKey, c.status]))).toMatchObject({ K1: 'ACCEPTED', K2: 'ACCEPTED', K3: 'ACCEPTED', K4: 'ACCEPTED', K5: 'ACCEPTED', K6: 'PITCHED', K7: 'PITCHED', K8: 'PITCHED' });
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'SCRIPTING', holdReason: null });

    // The stories' scripts are approved (as the Autopilot leaves them): the episode goes to ORDERING, and waits there.
    await db.job.updateMany({ where: { projectId: { in: stories }, status: 'QUEUED' }, data: { status: 'CANCELLED' } });
    for (const p of stories) await scriptApproved(db, p);
    expect(await s.director.advance(ep.id, 'test')).toMatchObject({ status: 'ORDERING', waiting: 'the episode is ordering: its step is not built yet (A5b2)' });
    await quiet(s.c);
    expect(await statuses(ep.frameProjectId)).toEqual(['->PITCHING (owner)', 'PITCHING>PITCHED (pitch)', 'PITCHED>COMMISSIONING (owner)', 'COMMISSIONING>SCRIPTING (director)', 'SCRIPTING>ORDERING (director)']);
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'ORDERING', holdReason: null, leaseOwner: null });
    // Nothing paid ran: the pitch only, on the scripted writer and search.
    expect(await db.job.findMany({ where: { projectId: ep.frameProjectId, status: { not: 'CANCELLED' } }, select: { type: true, status: true } })).toEqual([{ type: 'EPISODE_PITCH', status: 'SUCCEEDED' }]);
  });

  it("has the episode's Director look after a settled job of its frame or a story, never after a film's", async () => {
    const looks: [string, string][] = [];
    const autopilot: string[] = [];
    const nudge = nudgeAfterJob(db, { advance: async (id: string) => void autopilot.push(id) } as never, { advance: async (id: string, trigger: string) => void looks.push([id, trigger]) } as never);
    const s = start();
    const film = await s.c.projects.createProject(tulipInput, 'test');
    await nudge({ projectId: film.id, type: 'RESEARCH', status: 'SUCCEEDED' });
    expect(looks).toEqual([]);
    const slug = 'say-what-nudge';
    await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    const ep = await s.episodes.pitch(slug, 'owner');
    await nudge({ projectId: ep.frameProjectId, type: 'EPISODE_PITCH', status: 'FAILED' });
    expect(looks).toEqual([[ep.id, 'EPISODE_PITCH failed']]);
    expect(autopilot).toEqual([film.id, ep.frameProjectId]);
  });
});

describe('what EPISODES_ENABLED builds', () => {
  it('off (the default): builds no Director, no episode service and no episode stage', () => {
    const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true' });
    expect(env.EPISODES_ENABLED).toBe(false);
    const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai: new RoutingAI(new FakeStudioAI(), new FakePitchAI()), research: new CountingSearch() } });
    open.push(c);
    expect(c.director).toBeNull();
    expect(c.episodes).toBeNull();
    for (const type of ['EPISODE_PITCH', 'EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE', 'EPISODE_QA'] as const) expect(c.realStages).not.toContain(type);
  });

  it("with the flag on and EPISODES_AUTOPITCH off (the default), the scheduler pitches no episode and the owner's pilot goes through; with it on, the scheduler pitches its own", async () => {
    const off = start();
    expect(off.c.env.EPISODES_AUTOPITCH).toBe(false);
    const channel = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1' } });
    // A tick with an L1 Say What? channel: no episode, and no single-film ideas either.
    expect(await off.c.ideasScheduler.tick()).toEqual([]);
    expect(await db.episode.count()).toBe(0);
    expect(await db.ideaBatch.count()).toBe(0);
    // The owner's three-story pilot is pitched.
    const pilot = await off.episodes.pitch('say-what', 'owner', { stories: 3, brief: 'A three-story pilot (test).' });
    expect(pilot).toMatchObject({ storiesTarget: 3, pilot: true, createdBy: 'owner', status: 'PITCHING' });
    expect(await off.c.ideasScheduler.tick()).toEqual([]);
    expect(await db.episode.count()).toBe(1);

    // On: today's behaviour. The scheduler pitches the format's five stories, and the owner's pitch waits for it.
    await db.episode.update({ where: { id: pilot.id }, data: { status: 'DENIED' } });
    const on = start({ EPISODES_AUTOPITCH: 'true' });
    expect(await on.c.ideasScheduler.tick()).toEqual(['say-what']);
    const pitched = await db.episode.findFirstOrThrow({ where: { status: 'PITCHING' } });
    expect(pitched).toMatchObject({ storiesTarget: 5, createdBy: 'scheduler' });
    await expect(on.episodes.pitch('say-what', 'owner', { stories: 3 })).rejects.toThrow(/already has an episode being pitched/);
  });

  it('runs the sweep only with the flag on and only where the job runner runs', () => {
    const table = [
      [false, false, 'server', false],
      [false, true, 'server', false],
      [false, false, 'worker', false],
      [true, false, 'server', false],
      [true, true, 'server', true],
      [true, false, 'worker', true],
      [true, true, 'worker', true],
    ] as const;
    for (const [EPISODES_ENABLED, WORKER_ENABLED, process, runs] of table) expect(runsEpisodeSweep({ EPISODES_ENABLED, WORKER_ENABLED }, process)).toBe(runs);
  });

  it("with the flag on and a MOCK model, registers no pitch stage (a pitch needs a real writer): the MOCK pitch pitches nothing, and the episode is held for its owner, not left waiting", async () => {
    const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model' });
    const c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
    open.push(c);
    expect(c.director).not.toBeNull();
    expect(c.realStages).not.toContain('EPISODE_PITCH');
    await createChannel(db, { slug: 'say-what-mock', name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    const ep = await c.episodes!.pitch('say-what-mock', 'owner');
    await c.director!.advance(ep.id, 'test');
    await c.runner.drain();
    await quiet(c);
    expect(await db.job.findMany({ where: { projectId: ep.frameProjectId }, select: { type: true, status: true } })).toEqual([{ type: 'EPISODE_PITCH', status: 'SUCCEEDED' }]);
    const e = await episodeOf(ep.id);
    expect(e.status).toBe('PITCHING');
    expect(e.holdReason).toBe("pitch: The episode's pitch job finished without pitching it (a MOCK stage, or the pitch skipped the episode)");
  });
});
