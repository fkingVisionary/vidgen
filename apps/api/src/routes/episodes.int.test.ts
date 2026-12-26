import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide, type EpisodeFirstStoryView, type EpisodePageView, type EpisodeReadinessView, type EpisodeSummaryView, type HealthView, type PitchCandidate } from '@docengine/core';
import { NAMED_NOT_FOUND } from '@docengine/judge';
import { emptyDraft, pitchRequest } from '../../../web/src/episode-plan.ts';
import { CountingSearch, FakePitchAI, pitchStory, themedPitch, type StoryOpts } from '@docengine/judge/episodes/testing';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { seedEpisodeMedia, setFrameCaptionLook } from '../../../../modules/episode-media/src/testing.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * The episode routes (V3: the New video sheet and the episode's page) on the production wiring, behind
 * EPISODES_ENABLED: readiness, the pitch (the owner's story count, topic and named stories), the episode as its page
 * reads it while it is pitched and once its stories are picked, Gate 1 with the owner's picks first, the owner's answer
 * to a hold, and the list. A scripted pitch writer and search, MOCK providers otherwise, a real database: nothing is paid.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];

afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

/** The pilot the owner asks for: three stories, named in this order. */
const PILOT = ['Hanoi rat bounty, 1902', "Diocletian's price edict, 301 AD", 'Kipper- und Wipperzeit, 1620s'];
const TOPIC = 'Fixes that backfired';

async function start(extra: Record<string, string> = {}, other: Partial<ProviderSet> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model', ...extra });
  const ai = new FakePitchAI();
  const search = new CountingSearch();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai, research: search, ...other } });
  const app = await buildApp(c);
  open.push({ app, c });
  const get = (url: string) => app.inject({ method: 'GET', url });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload });
  const ok = async <T>(res: Awaited<ReturnType<typeof get>>, code = 200): Promise<T> => {
    expect(res.statusCode, res.body.slice(0, 400)).toBe(code);
    return res.json<T>();
  };
  /** Until the Director's nudges and the jobs they queue have run and settled. */
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await c.director?.settled();
      await c.runner.drain();
      await c.director?.settled();
    }
  };
  return { c, app, ai, search, get, post, ok, settle };
}
type Started = Awaited<ReturnType<typeof start>>;

const sayWhat = (slug = 'say-what', production: Partial<typeof SAY_WHAT_PROFILE.production> = {}) => {
  const guide = sayWhatGuide(SAY_WHAT_PROFILE);
  return createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: { ...guide, profile: { ...guide.profile, production: { ...guide.profile.production, ...production } } } }, 'test');
};
const film = () =>
  createChannel(db, { slug: 'money-films', name: 'Money Films', niche: 'Economic history', guide: { ...historyEconomicsGuide('2026-12-01T00:00:00.000Z'), profile: { ...HISTORY_ECONOMICS_PROFILE, identity: { ...HISTORY_ECONOMICS_PROFILE.identity, descriptor: 'a test channel', tagline: 'Test.', audience: 'testers' } } } }, 'test');

const named = (n: number | null, o: StoryOpts): PitchCandidate => ({ ...pitchStory(o), named: n });
/**
 * The writer's pitch for the pilot (as the episode service's own test scripts it): the three named stories are K5
 * (the first named), K6 (the second) and K3 (the third), among three of the writer's own.
 */
const pilotPitch = (theme = TOPIC) =>
  themedPitch(theme, [
    named(null, { title: 'The Tulip Crash', subjectKey: 'Tulip mania, 1637', era: '1637', region: 'Dutch Republic', tone: 'SCANDAL', score: 9 }),
    named(null, { title: 'The Mississippi Bubble', subjectKey: 'Mississippi Company collapse, 1720', era: '1720', region: 'France', tone: 'TRAGEDY', score: 9 }),
    named(3, { title: 'The Clipping Years', subjectKey: 'Kipper- und Wipperzeit, 1619–1623', era: '1620s', region: 'Holy Roman Empire', tone: 'ABSURD', score: 6 }),
    named(null, { title: 'The Trillion-Dollar Note', subjectKey: 'Zimbabwean hyperinflation, 2008', era: '2008', region: 'Zimbabwe', tone: 'TRAGEDY', score: 9 }),
    named(1, { title: 'The Great Hanoi Rat Hunt', subjectKey: 'Hanoi rat massacre, 1902', era: '1902', region: 'Hanoi', tone: 'ABSURD', score: 6 }),
    named(2, { title: 'The Emperor Who Fixed Every Price', subjectKey: "Diocletian's Edict on Maximum Prices, 301", era: '301 AD', region: 'Roman Empire', tone: 'ABSURD', score: 6 }),
  ]);

/** A pitch with no named stories asked for: the writer maps none. */
const plainPitch = (theme = TOPIC) =>
  themedPitch(
    theme,
    [
      { title: 'The Tulip Crash', subjectKey: 'Tulip mania, 1637', era: '1637', region: 'Dutch Republic', tone: 'SCANDAL', score: 9 },
      { title: 'The Mississippi Bubble', subjectKey: 'Mississippi Company collapse, 1720', era: '1720', region: 'France', tone: 'TRAGEDY', score: 9 },
      { title: 'The Trillion-Dollar Note', subjectKey: 'Zimbabwean hyperinflation, 2008', era: '2008', region: 'Zimbabwe', tone: 'TRAGEDY', score: 8 },
      { title: 'The Island of Stone Money', subjectKey: 'Rai stones of Yap', era: '19th century', region: 'Micronesia', tone: 'WONDER', score: 8 },
      { title: 'The Paper Mark', subjectKey: 'German hyperinflation, 1923', era: '1923', region: 'Germany', tone: 'TRAGEDY', score: 8 },
      { title: 'The Coin That Was Too Pure', subjectKey: 'Byzantine solidus debasement, 1040s', era: '1040s', region: 'Byzantine Empire', tone: 'MYSTERY', score: 8 },
    ].map((o) => pitchStory(o as StoryOpts)),
  );

const PILOT_REQUEST = { stories: 3, topic: TOPIC, named: PILOT };

/** The pilot started from the sheet, its pitch job run (the second named story unknown to the web when `held`). */
async function pitchedPilot(s: Started, o: { held?: boolean } = {}) {
  await sayWhat();
  if (o.held) s.search.unknown.add('Diocletian');
  s.ai.queue(pilotPitch());
  const ep = await s.ok<{ id: string; frameProjectId: string; href: string }>(await s.post('/api/channels/say-what/episodes/pitch', PILOT_REQUEST), 201);
  await s.settle();
  return ep;
}

describe('the episode routes', () => {
  it('are switched off with EPISODES_ENABLED: each answers a plain 404, and the health says so', async () => {
    const s = await start({ EPISODES_ENABLED: 'false' });
    await sayWhat();
    const id = '0190a5a4-0000-7000-8000-000000000000';
    for (const [method, url] of [
      ['GET', '/api/channels/say-what/episodes/readiness'],
      ['POST', '/api/channels/say-what/episodes/pitch'],
      ['GET', '/api/episodes'],
      ['GET', `/api/episodes/${id}`],
      ['POST', `/api/episodes/${id}/decision`],
      ['POST', `/api/episodes/${id}/resume`],
      ['POST', `/api/episodes/${id}/cancel`],
    ] as const) {
      const res = await s.app.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
      expect(res.statusCode, url).toBe(404);
      expect(res.json(), url).toEqual({ error: 'NOT_FOUND', message: 'Episodes are switched off' });
    }
    expect((await s.get('/api/health')).json<HealthView>().episodes).toBe(false);
    expect(await db.episode.count()).toBe(0);
  });

  it('the health says when episodes are on', async () => {
    const s = await start();
    expect((await s.get('/api/health')).json<HealthView>().episodes).toBe(true);
  });

  describe('readiness', () => {
    it('an anthology channel: ready, its format, each story count from 3 to its maximum with its length and its cap, and the publishing account', async () => {
      const s = await start();
      await sayWhat();
      const r = await s.ok<EpisodeReadinessView>(await s.get('/api/channels/say-what/episodes/readiness'));
      expect(r).toMatchObject({ channel: { slug: 'say-what', name: 'Say What?', status: 'ACTIVE' }, kind: 'EPISODE', ready: true, refusal: null, film: null, connection: { configured: false, connected: false, status: null } });
      expect(r.format).toMatchObject({ key: 'ANTHOLOGY', stories: { min: 5, max: 6 }, count: 5 });
      expect(r.counts).toEqual([
        { stories: 3, runtimeMinutes: { min: 15, max: 21.5 }, episodeCapUsd: 66, expectedUsd: 98.85, pilot: true },
        { stories: 4, runtimeMinutes: { min: 20, max: 29 }, episodeCapUsd: 88, expectedUsd: 129.8, pilot: true },
        { stories: 5, runtimeMinutes: { min: 25, max: 36 }, episodeCapUsd: 110, expectedUsd: 160.75, pilot: false },
        { stories: 6, runtimeMinutes: { min: 30, max: 43 }, episodeCapUsd: 132, expectedUsd: 191.7, pilot: false },
      ]);
    });

    it('a single-film channel: not ready for an episode, in plain words, with its film length and cap', async () => {
      const s = await start();
      await film();
      const r = await s.ok<EpisodeReadinessView>(await s.get('/api/channels/money-films/episodes/readiness'));
      expect(r).toMatchObject({ kind: 'FILM', ready: false, refusal: { code: 'NOT_ANTHOLOGY', message: 'Money Films makes single films, not episodes of true stories', episodeId: null }, format: null, counts: [] });
      expect(r.film).toEqual({ minutes: expect.objectContaining({ min: expect.any(Number), max: expect.any(Number) }), capUsd: expect.any(Number) });
    });

    it('an archived channel, one with no guide, and one with no episode budget: each refused in its words', async () => {
      const s = await start();
      const archived = await sayWhat();
      await db.channel.update({ where: { id: archived.channelId }, data: { status: 'ARCHIVED' } });
      const unguided = await sayWhat('unguided');
      await db.channel.update({ where: { id: unguided.channelId }, data: { name: 'Unguided' } });
      await db.channelStyleGuide.deleteMany({ where: { channelId: unguided.channelId } });
      await sayWhat('no-budget', { episodeCapUsd: null });
      const r = async (slug: string) => s.ok<EpisodeReadinessView>(await s.get(`/api/channels/${slug}/episodes/readiness`));
      expect((await r('say-what')).refusal).toEqual({ code: 'ARCHIVED', message: 'Say What? is archived: nothing new is made for it', episodeId: null });
      expect(await r('unguided')).toMatchObject({ kind: 'FILM', ready: false, refusal: { code: 'NO_GUIDE', message: "Unguided has no style guide yet: an episode is made with its channel's guide" } });
      expect(await r('no-budget')).toMatchObject({ kind: 'EPISODE', ready: false, refusal: { code: 'NO_EPISODE_BUDGET', message: 'Set the episode budget: Say What? has none yet, so no episode can be started' }, counts: [] });
      expect((await s.get('/api/channels/nowhere/episodes/readiness')).statusCode).toBe(404);
    });

    it('says before Start whether the episode runs on its own: the autopilot off, the channel at L0, and at L1', async () => {
      const off = await start();
      const ch = await sayWhat();
      await db.channel.update({ where: { id: ch.channelId }, data: { autonomyLevel: 'L1' } });
      const r0 = await off.ok<EpisodeReadinessView>(await off.get('/api/channels/say-what/episodes/readiness'));
      expect(r0).toMatchObject({ ready: true, autonomy: { level: 'L1', autopilot: false, runsOnItsOwn: false, message: expect.stringContaining("The studio's autopilot is switched off") } });
      const on = await start({ AUTOPILOT_ENABLED: 'true' });
      const r1 = await on.ok<EpisodeReadinessView>(await on.get('/api/channels/say-what/episodes/readiness'));
      expect(r1.autonomy).toEqual({ level: 'L1', autopilot: true, runsOnItsOwn: true, message: null });
      await db.channel.update({ where: { id: ch.channelId }, data: { autonomyLevel: 'L0' } });
      const r2 = await on.ok<EpisodeReadinessView>(await on.get('/api/channels/say-what/episodes/readiness'));
      // Still ready: Start stays allowed; the owner is told the stories will wait for them.
      expect(r2).toMatchObject({ ready: true, autonomy: { level: 'L0', autopilot: true, runsOnItsOwn: false, message: expect.stringContaining('Say What? is set to Manual') } });
    });

    it('a channel with an episode being pitched: not ready, naming it', async () => {
      const s = await start();
      await sayWhat();
      const ep = await s.ok<{ id: string }>(await s.post('/api/channels/say-what/episodes/pitch', {}), 201);
      const r = await s.ok<EpisodeReadinessView>(await s.get('/api/channels/say-what/episodes/readiness'));
      expect(r).toMatchObject({ ready: false, refusal: { code: 'OPEN_PITCH', message: 'Say What? already has an episode being pitched: pick its stories, or turn them down, first', episodeId: ep.id } });
    });
  });

  describe('the pitch', () => {
    it("starts the pilot: three stories, the owner's topic and three named stories, its cap and length scaled; the Director queues its pitch job", async () => {
      const s = await start();
      await sayWhat();
      const res = await s.post('/api/channels/say-what/episodes/pitch', PILOT_REQUEST);
      const ep = await s.ok<Record<string, unknown> & { id: string; frameProjectId: string }>(res, 201);
      expect(ep).toMatchObject({ status: 'PITCHING', storiesTarget: 3, pilot: true, runtimeMinutes: { min: 15, max: 21.5 }, episodeCapUsd: 66, topic: TOPIC, named: PILOT, brief: null, createdBy: 'dashboard', href: `/episodes/${ep.id}` });
      await s.c.director!.settled();
      expect(await db.job.findMany({ where: { projectId: ep.frameProjectId }, select: { type: true, status: true } })).toEqual([{ type: 'EPISODE_PITCH', status: 'QUEUED' }]);
      // Nothing was spent: the pitch job has not run.
      expect(await db.providerCall.count()).toBe(0);
    });

    it("takes the New video sheet's own request as the web sends it: the empty sheet, and one with a topic and how many to suggest", async () => {
      const s = await start();
      await sayWhat();
      await sayWhat('say-what-2');
      const plain = await s.ok<{ storiesTarget: number; topic: string | null }>(await s.post('/api/channels/say-what/episodes/pitch', pitchRequest(emptyDraft(3))), 201);
      expect(plain).toMatchObject({ storiesTarget: 3, topic: null });
      const asked = pitchRequest({ ...emptyDraft(3), topic: `  ${TOPIC} `, suggest: 10 });
      expect(asked).toEqual({ stories: 3, suggest: 10, topic: TOPIC });
      const ep = await s.ok<{ id: string; topic: string | null }>(await s.post('/api/channels/say-what-2/episodes/pitch', asked), 201);
      expect(ep.topic).toBe(TOPIC);
      expect((await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`))).suggest).toBe(10);
    });

    it('refuses in plain words (409) what the episode service refuses, and a malformed request (400)', async () => {
      const s = await start();
      await sayWhat();
      const refused = async (payload: object, message: string | RegExp, slug = 'say-what') => {
        const res = await s.post(`/api/channels/${slug}/episodes/pitch`, payload);
        expect(res.statusCode, res.body).toBe(409);
        expect(res.json().message).toMatch(message);
      };
      await refused({ stories: 7 }, 'An episode on Say What? tells 3 to 6 stories: 7 is not pitched (its anthology format tells at most 6 stories)');
      await refused({ stories: 3, named: [...PILOT, 'The Tulip Crash, 1637'] }, 'An episode of 3 stories has room for 3 named stories, not 4: name fewer, or ask for more stories');
      await refused({ stories: 3, runtimeMinutes: { min: 10, max: 20 } }, 'An episode of 3 stories on Say What? runs 15 to 21.5 minutes (its anthology format): 10 to 20 minutes is outside that');
      await film();
      await refused({}, /^Money Films makes .*s: its guide v1 makes no anthology episodes$/, 'money-films');
      await sayWhat('no-budget', { episodeCapUsd: null });
      await refused({}, /^Set the episode budget: /, 'no-budget');

      // One being pitched: the next is refused.
      const first = await s.ok<{ id: string }>(await s.post('/api/channels/say-what/episodes/pitch', { stories: 3, topic: TOPIC }), 201);
      await refused({}, `Say What? already has an episode being pitched (${first.id}, pitching): decide it first`);

      await db.channel.update({ where: { slug: 'say-what' }, data: { status: 'ARCHIVED' } });
      await refused({}, 'Say What? is archived: no episode is pitched for it');

      const bad = await s.post('/api/channels/no-budget/episodes/pitch', { stories: 2, brief: 'short' });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    });

    it("refuses a topic the owner turned down lately, under the topic's words", async () => {
      const s = await start();
      await sayWhat();
      s.ai.queue(plainPitch());
      const ep = await s.ok<{ id: string }>(await s.post('/api/channels/say-what/episodes/pitch', { stories: 3, topic: TOPIC }), 201);
      await s.settle();
      await s.ok(await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'DENY', reason: 'Not these stories, thank you' }));
      const again = await s.post('/api/channels/say-what/episodes/pitch', { stories: 3, topic: TOPIC });
      expect(again.statusCode).toBe(409);
      expect(again.json().message).toMatch(/^The topic "Fixes that backfired" repeats a theme the owner denied in the last 90 days .*: ask for another topic$/);
    });
  });

  describe('the episode', () => {
    it('while it is pitched: what the owner asked for, finding stories, nothing to pick yet', async () => {
      const s = await start();
      await sayWhat();
      const ep = await s.ok<{ id: string }>(await s.post('/api/channels/say-what/episodes/pitch', PILOT_REQUEST), 201);
      await s.c.director!.settled();
      const page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(page).toMatchObject({ id: ep.id, status: 'PITCHING', channel: { slug: 'say-what', name: 'Say What?' }, channelStatus: 'ACTIVE', storiesTarget: 3, pilot: true, topic: TOPIC, brief: null, asked: PILOT, named: [], suggest: null, topUps: null, picks: [], openHold: null, episodeCapUsd: 66, cost: { spentUsd: 0, capUsd: 66, over: false } });
      // Its pitch job is queued and no worker has taken it (the runner is drained by hand here): it waits to start.
      expect(page.journey).toMatchObject({ kind: 'EPISODE', stop: 'STORIES', now: { tone: 'WAITING', text: 'Waiting to start', more: 'Nothing has picked it up yet.' }, badge: 'Waiting', lanes: [], what: 'pilot · 3 stories' });
      // Taken: being found.
      await db.job.updateMany({ where: { projectId: page.frameProjectId }, data: { status: 'RUNNING' } });
      expect((await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`))).journey.now).toMatchObject({ tone: 'NOW', text: 'Finding stories' });
      expect((await s.get('/api/episodes/not-an-id')).statusCode).toBe(404);
      expect((await s.get('/api/episodes/0190a5a4-0000-7000-8000-000000000000')).statusCode).toBe(404);
    });

    it("once pitched: the stories to pick, the owner's named ones first and pinned, one held with its sentence and the hold's choices exactly", async () => {
      const s = await start();
      const ep = await pitchedPilot(s, { held: true });
      const page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(page).toMatchObject({ status: 'PITCHED', theme: TOPIC, topic: TOPIC });
      const raw = `We could not confirm "${PILOT[1]}": ${NAMED_NOT_FOUND}.`;
      expect(page.named).toEqual([
        { named: 1, line: PILOT[0], status: 'PINNED', key: 'K5', swapped: false, sentence: null, lookedAgain: false, looking: false },
        { named: 2, line: PILOT[1], status: 'MISSING', key: null, swapped: false, sentence: `We could not confirm “${PILOT[1]}”: ${NAMED_NOT_FOUND}.`, lookedAgain: false, looking: false },
        { named: 3, line: PILOT[2], status: 'PINNED', key: 'K3', swapped: false, sentence: null, lookedAgain: false, looking: false },
      ]);
      expect(page.picks.map((p) => [p.key, p.named, p.pinned])).toEqual([
        ['K5', 1, true],
        ['K3', 3, true],
        ['K1', null, false],
        ['K2', null, false],
        ['K4', null, false],
      ]);
      expect(page.picks[0]).toMatchObject({ title: 'The Great Hanoi Rat Hunt', hook: expect.any(String), place: 'Hanoi', year: '1902', status: 'PITCHED' });
      // In the owner's words; each choice says which story, and what it may spend. Its stored reason names a gate by its
      // code ("Gate 1"), which "Details" never shows: nothing is shown there (the reason stays in `message`).
      expect(page.openHold).toEqual({
        kind: 'pitch',
        code: 'named-missing',
        sentence: `We could not confirm “${PILOT[1]}”. Choose what to do with it, then pick the stories.`,
        details: null,
        message: `${raw} Gate 1 waits until it is answered.`,
        choices: [
          { action: 'KEEP_LOOKING', named: 2, label: `Look again for “${PILOT[1]}”`, aboutUsd: 0.25 },
          { action: 'DROP', named: 2, label: `Drop “${PILOT[1]}”`, aboutUsd: null },
          { action: 'SWAP', named: 2, candidateKey: 'K2', label: `Use “The Mississippi Bubble” instead of “${PILOT[1]}”`, aboutUsd: null },
        ],
        at: expect.any(String),
        atGate1: false,
        // KI-910: a hold about one story's render links to that story; this one is about the pitch.
        storyHref: null,
        storyProjectId: null,
      });
      expect(page.journey.now).toMatchObject({ tone: 'YOU' });
      // The pitch was paid for by the scripted writer: the spend is the episode's.
      expect(page.cost.spentUsd).toBeGreaterThan(0);
    });

    it("while more stories the owner asked for are found: the ask being answered (Start waits), the asks used and left, how it ended; the Director's own top-up and a look are not it", async () => {
      const s = await start();
      const ep = await pitchedPilot(s);
      let page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(page).toMatchObject({ status: 'PITCHED', suggest: null, topUps: { pending: null, used: 0, left: 3, last: null } });
      expect(page.journey.now).toMatchObject({ tone: 'YOU' });
      // The Director's own top-up, and one more look for a named story, are not the owner's ask.
      await db.job.create({ data: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH', status: 'RUNNING', phaseSeq: 0, input: { episodeId: ep.id, mode: 'TOP_UP', want: 4 } } });
      await db.job.create({ data: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH', status: 'QUEUED', phaseSeq: 0, input: { episodeId: ep.id, mode: 'NAMED', want: 1, named: 2 } } });
      expect((await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`))).topUps).toMatchObject({ pending: null, used: 0, left: 3 });
      await db.job.updateMany({ where: { projectId: ep.frameProjectId, status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'CANCELLED' } });

      // "Suggest more": asked, then its job queued by the Director.
      expect(await s.ok<{ asked: number }>(await s.post(`/api/episodes/${ep.id}/suggest`, { count: 4, note: 'More from Asia' }), 202)).toMatchObject({ asked: 4 });
      page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(page.topUps).toMatchObject({ pending: { count: 4, note: 'More from Asia' }, used: 1, left: 2, last: null });
      expect(page.journey.now).toMatchObject({ tone: 'NOW', text: 'Finding more stories' });
      const early = await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'APPROVE' });
      expect(early.statusCode).toBe(409);
      expect(early.json().message).toBe("We're still finding more stories for this episode: pick once they are in");
      await s.c.director!.settled();
      page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(page.topUps?.pending).toMatchObject({ status: 'QUEUED', jobId: expect.any(String) });
      // Its job failed: the ask is not counted, and the page says how it ended.
      await db.job.update({ where: { id: page.topUps!.pending!.jobId! }, data: { status: 'FAILED', error: 'boom' } });
      page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(page.topUps).toMatchObject({ pending: null, used: 0, left: 3, last: { status: 'FAILED', error: 'boom' } });
      expect(page.journey.now).toMatchObject({ tone: 'YOU' });
      // The suggestion count the owner asked for, as the episode's settings keep it.
      const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id }, select: { settings: true } });
      await db.episode.update({ where: { id: ep.id }, data: { settings: { ...(row.settings as object), suggest: 10 } } });
      expect((await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`))).suggest).toBe(10);
    });

    it('a named story looked for again is work in progress: no hold, the sentence says so, Start waits; when the look ends without it, the hold returns', async () => {
      const s = await start();
      const ep = await pitchedPilot(s, { held: true });
      await s.ok(await s.post(`/api/episodes/${ep.id}/resume`, { action: 'KEEP_LOOKING', named: 2 }));
      await s.c.director!.settled();
      let page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(page.openHold).toBeNull();
      expect(page.named[1]).toMatchObject({ status: 'LOOKING', looking: true, sentence: `Looking again for “${PILOT[1]}”…` });
      // Its look is queued and no worker has taken it: waiting to start; once a worker runs it, looking again.
      expect(page.journey.now).toMatchObject({ tone: 'WAITING', text: 'Waiting to start' });
      const look = { projectId: ep.frameProjectId, type: 'EPISODE_PITCH' as const, status: 'QUEUED' as const };
      await db.job.updateMany({ where: look, data: { status: 'RUNNING' } });
      expect((await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`))).journey.now).toMatchObject({ tone: 'NOW', text: 'Looking again for a story you named' });
      await db.job.updateMany({ where: { ...look, status: 'RUNNING' }, data: { status: 'QUEUED' } });
      const early = await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'APPROVE' });
      expect(early.statusCode).toBe(409);
      // The look ends without the story (the scripted writer has no answer for it): held again, asking about it.
      await s.settle();
      page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(page.openHold).toMatchObject({ code: 'named-missing', sentence: `We could not confirm “${PILOT[1]}”. Choose what to do with it, then pick the stories.` });
      expect(page.openHold!.choices.map((c) => c.action)).not.toContain('KEEP_LOOKING');
      expect(page.named[1]).toMatchObject({ status: 'LOOKING', looking: false });
      expect(page.named[1]!.sentence).toMatch(new RegExp(`^We looked again for “${PILOT[1]!.replace(/[()]/g, '.')}”`));
      expect(page.journey.now).toMatchObject({ tone: 'YOU' });
    });

    it('Gate 1 waits for the answer (409); the hold takes only what it offers; then the owner picks and starts it, picks first', async () => {
      const s = await start();
      const ep = await pitchedPilot(s, { held: true });
      const approve = await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', first: ['K1'] });
      expect(approve.statusCode).toBe(409);
      expect(approve.json().message).toBe(`Episode ${ep.id} waits for your answer on a story you named: "${PILOT[1]}" (not confirmed). Answer the hold (keep looking, drop it or swap in a spare) before Gate 1 approves the theme`);

      const unoffered = await s.post(`/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
      expect(unoffered.statusCode).toBe(409);
      expect(unoffered.json().message).toBe(`The hold on episode ${ep.id} offers KEEP_LOOKING named 2, DROP named 2, SWAP named 2 K2, not CONTINUE`);
      expect((await s.post(`/api/episodes/${ep.id}/resume`, { action: 'DROP' })).statusCode).toBe(400);

      const dropped = await s.ok<{ action: string; named: number | null; status: string }>(await s.post(`/api/episodes/${ep.id}/resume`, { action: 'DROP', named: 2 }));
      expect(dropped).toMatchObject({ action: 'DROP', named: 2, status: 'PITCHED' });
      await s.c.director!.settled();
      const picking = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(picking.openHold).toBeNull();
      expect(picking.named[1]).toMatchObject({ status: 'DROPPED', sentence: null });

      // The owner picks K2 to go with the two named (pinned first already).
      const decided = await s.ok<{ status: string; first: string[] }>(await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', first: ['K2'] }));
      expect(decided).toMatchObject({ status: 'COMMISSIONING', first: ['K2'] });
      expect((await db.episodeCandidate.findMany({ where: { episodeId: ep.id, status: { not: 'DROPPED' } }, orderBy: { rank: 'asc' } })).slice(0, 3).map((c) => c.candidateKey)).toEqual(['K5', 'K3', 'K2']);
      expect((await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'APPROVE' })).statusCode).toBe(409);

      await s.c.director!.settled();
      const started = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
      expect(started.status).not.toBe('PITCHED');
      expect(started.themeDecision).toMatchObject({ decidedBy: 'dashboard' });
      expect(started.journey.stop).not.toBe('STORIES');
    });

    it('a resume with nothing held, and one on an episode that does not exist', async () => {
      const s = await start();
      await sayWhat();
      const ep = await s.ok<{ id: string }>(await s.post('/api/channels/say-what/episodes/pitch', {}), 201);
      const res = await s.post(`/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).toBe(`Episode ${ep.id} is not held: there is nothing to resume`);
      expect((await s.post('/api/episodes/0190a5a4-0000-7000-8000-000000000000/resume', { action: 'CONTINUE' })).statusCode).toBe(404);
      const early = await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'APPROVE' });
      expect(early.statusCode).toBe(409);
      expect(early.json().message).toBe(`Episode ${ep.id} is still being pitched: Gate 1 decides its theme once the pitch is in`);
      expect((await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'DENY', reason: 'no' })).statusCode).toBe(400);
    });
  });

  it('stop (KI-367): the owner stops an episode before Gate 2; once stopped, or at Gate 2, a 409 in plain words', async () => {
    const s = await start();
    const ep = await pitchedPilot(s);
    expect((await s.post(`/api/episodes/${ep.id}/cancel`, { reason: 'x'.repeat(1001) })).statusCode).toBe(400);
    const stopped = await s.ok<{ status: string; from: string; cancelledJobs: number; runningJobs: number; holdClosed: boolean; spentUsd: number }>(await s.post(`/api/episodes/${ep.id}/cancel`, { reason: 'Wrong topic (test)' }));
    expect(stopped).toMatchObject({ status: 'CANCELLED', from: 'PITCHED', runningJobs: 0, holdClosed: false });
    await s.settle();
    const page = await s.ok<EpisodePageView>(await s.get(`/api/episodes/${ep.id}`));
    expect(page.status).toBe('CANCELLED');
    const again = await s.post(`/api/episodes/${ep.id}/cancel`, {});
    expect(again.statusCode).toBe(409);
    expect(again.json<{ message: string }>().message).toBe('This episode was stopped already: there is nothing left to stop');

    // At Gate 2 Gate 2 decides it: the stop is refused, and nothing is changed.
    const other = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    await db.episode.update({ where: { id: other.id }, data: { status: 'AWAITING_APPROVAL' } });
    const atGate2 = await s.post(`/api/episodes/${ep.id}/cancel`, {});
    expect(atGate2.statusCode).toBe(409);
    expect(atGate2.json<{ message: string }>().message).toBe('This episode is waiting for your final check: it can no longer be stopped. Approve it or reject it there');
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe('AWAITING_APPROVAL');
  });

  it('the list after Gate 1: open episodes first, then the newest; each with its journey, title, spend and page', async () => {
    const s = await start();
    const ep = await pitchedPilot(s);
    // A second channel's episode, turned down: closed.
    await sayWhat('say-what-2');
    s.ai.queue(plainPitch('Money that stopped working'));
    const denied = await s.ok<{ id: string }>(await s.post('/api/channels/say-what-2/episodes/pitch', { stories: 3 }), 201);
    await s.settle();
    await s.ok(await s.post(`/api/episodes/${denied.id}/decision`, { decision: 'DENY', reason: 'Not these stories, thank you' }));
    await s.ok(await s.post(`/api/episodes/${ep.id}/decision`, { decision: 'APPROVE' }));
    await s.c.director!.settled();

    const { items } = await s.ok<{ items: EpisodeSummaryView[] }>(await s.get('/api/episodes'));
    expect(items.map((i) => [i.id, i.open])).toEqual([
      [ep.id, true],
      [denied.id, false],
    ]);
    expect(items[0]).toMatchObject({ channel: { slug: 'say-what' }, title: TOPIC, theme: TOPIC, topic: TOPIC, storiesTarget: 3, pilot: true, hold: null, href: `/episodes/${ep.id}`, cost: { capUsd: 66, capSource: 'episode' }, mock: false });
    expect(items[0]!.status).not.toBe('PITCHED');
    expect(items[0]!.journey).toMatchObject({ kind: 'EPISODE', what: 'pilot · 3 stories' });
    expect(items[0]!.journey.stop).not.toBe('STORIES');
    expect(items[1]).toMatchObject({ status: 'DENIED', open: false, journey: { now: { tone: 'ENDED' } } });
    const openOnly = await s.ok<{ items: EpisodeSummaryView[] }>(await s.get('/api/episodes?open=true'));
    expect(openOnly.items.map((i) => i.id)).toEqual([ep.id]);
  });
});

/**
 * KI-988: a finished story gets its lighter copy, with its captions in it, because a page was read: without that, every
 * story plays its full file. Nothing hands these reads a stand-in: the route starts the copy, and FFmpeg makes it from
 * a test picture of a few seconds in MOCK storage.
 */
describe("the lighter copies of an episode's finished stories (KI-988)", () => {
  async function finishedStories() {
    const dir = await mkdtemp(join(tmpdir(), 'story-copies-'));
    const f = await seedEpisodeMedia(db, { dir }).finally(() => rm(dir, { recursive: true, force: true }));
    await setFrameCaptionLook(db, f.frame.frameProjectId, SAY_WHAT_CAPTION_LOOK);
    const s = await start({}, { storage: f.providers.storage });
    const renders = [f.renders.S1!, f.renders.S2!];
    const { projectId } = await db.animationRender.findUniqueOrThrow({ where: { id: renders[0]!.renderId } });
    /** The renders that have a copy, one entry for each copy. */
    const copied = async () => {
      const rows = await db.mediaAsset.findMany({ where: { provider: 'story-caption-preview' } });
      return rows.map((r) => (r.metadata as { renderId: string }).renderId).sort();
    };
    /** The page read again every quarter of a second, as an open page reads it, until these renders have a copy. */
    const readUntil = async (url: string, wanted: string[]) => {
      const read = async () => {
        await s.ok(await s.get(url));
        return copied();
      };
      await expect.poll(read, { timeout: 120_000, interval: 250 }).toEqual([...wanted].sort());
    };
    const { episodeId, frameProjectId } = f.frame;
    return { s, episodeId, frameProjectId, renders, firstProjectId: projectId, copied, readUntil };
  }

  it("reading the episode's page has one made of every finished story, and then plays it", { timeout: 300_000 }, async () => {
    const { s, episodeId, renders, copied, readUntil } = await finishedStories();
    const url = `/api/episodes/${episodeId}`;
    const full = renders.map((r) => `/api/media/${r.assetId}`);
    const videos = async () => (await s.ok<EpisodePageView>(await s.get(url))).progress.stories.map((x) => x.video!);
    expect(await copied()).toEqual([]);
    expect((await videos()).map((v) => v.url)).toEqual(full);
    await readUntil(url, renders.map((r) => r.renderId));
    const now = await videos();
    expect(now.map((v) => v.fullUrl)).toEqual(full);
    for (const [i, v] of now.entries()) expect(v).toMatchObject({ url: expect.not.stringContaining(full[i]!), captions: null });
  });

  it("so does reading the first story's section, after “Make the rest” and before it", { timeout: 300_000 }, async () => {
    const { s, episodeId, frameProjectId, renders, firstProjectId, readUntil } = await finishedStories();
    const url = `/api/episodes/${episodeId}/first-story`;
    const { renderId, assetId } = renders[0]!;
    const section = async () => s.ok<EpisodeFirstStoryView>(await s.get(url));
    const data = { oneStoryFirst: true, firstStoryProjectId: firstProjectId, restStartedAt: new Date() };
    await db.episode.update({ where: { id: episodeId }, data });
    await readUntil(url, [renderId]);
    const rest = await section();
    const played = { fullUrl: `/api/media/${assetId}`, captions: null };
    expect(rest).toMatchObject({ stage: 'REST', stop: null, video: played });

    // Another look: the copy made in the old one is not this one's, and a new one is made.
    await db.episode.update({ where: { id: episodeId }, data: { restStartedAt: null } });
    await setFrameCaptionLook(db, frameProjectId, { ...SAY_WHAT_CAPTION_LOOK, size: 0.08 });
    await readUntil(url, [renderId, renderId]);
    const making = await section();
    expect(making).toMatchObject({ stage: 'MAKING', stop: null, video: played });
    expect(making.video!.url).not.toBe(rest.video!.url);
  });
});
