import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import {
  ATTENTION_WORDS,
  EPISODE_ESCALATED,
  EPISODE_MORE_ASKED,
  EPISODE_PROGRESS_WORDS,
  type AttentionSummary,
  type EpisodePageView,
  type EpisodeSummaryView,
  type InboxView,
  type ProjectDetailView,
  type StudioOperationsView,
} from '@docengine/core';
import {
  EPISODE_NAMED_STORIES,
  EPISODE_PRONUNCIATIONS_NEEDED,
  EpisodeDirector,
  EpisodeService,
  recordPronunciationCard,
} from '@docengine/judge';
import { Prisma, type Database } from '@docengine/database';
import {
  JobRunner,
  PostgresJobQueue,
  ProjectService,
  createMockStageHandlers,
  type StageHandler,
} from '@docengine/pipeline';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scriptApproved } from '../../../test/fixtures/episode-director.ts';
import { startedStage } from '../../../test/fixtures/episode-progress.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { boardCacheOf } from './board-cache.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { loadProjectDetail } from './views.ts';

/**
 * The "Needs you" queue's episode cards (V3) on a real database, through GET /api/inbox and its badge: a pitched
 * episode waiting for its stories to be picked is one card, a held one is one card with its sentence in the owner's
 * words, a closed episode or one of an archived channel makes none, nor does one with work in progress (a story the
 * owner named looked for again, more stories being found), nor a paused channel's pitched one (its holds still do);
 * the badge counts them like any other card. Off without EPISODES_ENABLED.
 *
 * KI-976: and what waits inside an open episode, read by its own page's loader: at Manual a story's step is one card,
 * said the same on Home, the badge, the board, the episode's page, the Operations page and the story's own pages; a
 * failed upload is one; an episode that cannot be read is said, never taken for one that waits for nothing. Names to
 * check are one card with the hold the Director sets for them; a render says the same start on every page.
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

async function start(episodes = true, database: Database = db) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', EPISODES_ENABLED: episodes ? 'true' : 'false', QA_MODEL: 'checker-model' });
  const c = createContainer(env, pino({ level: 'silent' }), { db: database });
  const app = await buildApp(c);
  open.push({ app, c });
  const get = async <T>(url: string) => {
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return res.json<T>();
  };
  return { c, get };
}

const json = (v: unknown) => v as Prisma.InputJsonValue;

/** An episode of its own Say What? channel, made by the service and set to `status` (pitched by hand: no job runs). */
async function episode(c: AppContainer, slug: string, status: 'PITCHED' | 'COMMISSIONING' | 'DENIED' | 'AWAITING_APPROVAL' | 'APPROVED' | 'PUBLISHED', theme: string) {
  await createChannel(db, { slug, name: `Say What? (${slug})`, niche: 'True stories', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  const ep = await c.episodes!.pitch(slug, 'owner', { stories: 3 });
  await db.episode.update({ where: { id: ep.id }, data: { status, theme } });
  return ep;
}

/** Holds the episode as the Director does: its hold_reason, and the EPISODE_ESCALATED event at the same moment. */
async function hold(ep: { id: string; frameProjectId: string }, message: string, choices: { action: string; label: string; candidateKey?: string }[]) {
  const at = new Date();
  await db.episode.update({ where: { id: ep.id }, data: { holdReason: `budget: ${message}`, heldAt: at } });
  await db.projectEvent.create({
    data: { projectId: ep.frameProjectId, type: EPISODE_ESCALATED, message, createdAt: at, data: json({ episodeId: ep.id, kind: 'budget', code: 'budget', key: `budget:${ep.id}`, status: 'COMMISSIONING', message, choices }) },
  });
}

const BUDGET = 'The episode\'s budget does not cover K4 "The Paper Mark": committing 22 USD would take the episode over its cap (60 of 66 USD committed)';
// KI-976: word for word as the episode's own page says it, with that page's estimate of what the whole episode costs.
const OWNER_BUDGET = 'There is not enough left in this episode’s budget to start “The Paper Mark”. It needs to be at least $82 to start it. To finish the episode, it needs to be about $99 (an estimate of what the whole episode costs).';

describe('the episode cards of the Needs-you queue', () => {
  it('one for a pitched episode, one for a held one, none for a closed one or one of an archived channel; the badge counts them', async () => {
    const s = await start();
    const pitched = await episode(s.c, 'say-what', 'PITCHED', 'Fixes that backfired');
    const held = await episode(s.c, 'say-what-held', 'COMMISSIONING', 'Money that stopped working');
    await hold(held, BUDGET, [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }]);
    await episode(s.c, 'say-what-denied', 'DENIED', 'Inventions nobody wanted');
    const archived = await episode(s.c, 'say-what-archived', 'PITCHED', 'Laws that backfired');
    await db.channel.update({ where: { id: archived.channelId }, data: { status: 'ARCHIVED' } });
    // Moving along on its own: nothing waits on the owner.
    await episode(s.c, 'say-what-working', 'COMMISSIONING', 'Maps that lied');

    const inbox = await s.get<InboxView>('/api/inbox');
    const cards = (inbox.cards ?? []).filter((c) => c.kind === 'GATE_1_EPISODE' || c.kind === 'EPISODE_HOLD');
    expect(cards.map((c) => [c.kind, c.subject.id, c.sentence, c.actions[0]?.href])).toEqual([
      ['EPISODE_HOLD', held.id, OWNER_BUDGET, `/episodes/${held.id}`],
      ['GATE_1_EPISODE', pitched.id, 'Your stories are ready to pick', `/episodes/${pitched.id}`],
    ]);
    expect(cards[1]).toMatchObject({ label: 'A new episode: pick its stories', subject: { title: 'Fixes that backfired', href: `/episodes/${pitched.id}` }, channel: { slug: 'say-what' }, actions: [{ label: 'Pick the stories' }] });
    expect(inbox.attention?.count).toBe(inbox.cards?.length);
    const badge = await s.get<AttentionSummary>('/api/inbox/count');
    expect(badge.count).toBe(inbox.cards?.length);
    expect(badge.count).toBeGreaterThanOrEqual(2);
  });

  it("none while there is work in progress, nor for a paused channel waiting to be picked; a paused channel's hold still asks", async () => {
    const s = await start();
    // A story the owner named is looked for again: nothing to answer, nothing to pick yet.
    const looking = await episode(s.c, 'say-what-looking', 'PITCHED', 'Fixes that backfired');
    await db.projectEvent.create({
      data: {
        projectId: looking.frameProjectId,
        type: EPISODE_NAMED_STORIES,
        message: 'named stories',
        data: json({ episodeId: looking.id, stories: [{ named: 1, line: "Diocletian's price edict, 301 AD", status: 'LOOKING', key: null, swapped: false, why: 'a search for it found nothing', lookedAgain: true }] }),
      },
    });
    // More stories the owner asked for are being found (no job yet, then its job queued): Start waits for them.
    const more = await episode(s.c, 'say-what-more', 'PITCHED', 'Money that stopped working');
    const ask = await db.projectEvent.create({ data: { projectId: more.frameProjectId, type: EPISODE_MORE_ASKED, message: 'more', data: json({ episodeId: more.id, count: 4, requested: 4, note: null, held: null, by: 'owner' }) } });
    // A paused channel: its pitched episode cannot be started, its held one is asked about.
    const paused = await episode(s.c, 'say-what-paused', 'PITCHED', 'Laws that backfired');
    const pausedHeld = await episode(s.c, 'say-what-paused-held', 'COMMISSIONING', 'Inventions nobody wanted');
    await hold(pausedHeld, BUDGET, [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }]);
    await db.channel.updateMany({ where: { slug: { in: ['say-what-paused', 'say-what-paused-held'] } }, data: { status: 'PAUSED' } });

    const ids = async () =>
      ((await s.get<InboxView>('/api/inbox')).cards ?? []).filter((c) => c.kind === 'GATE_1_EPISODE' || c.kind === 'EPISODE_HOLD').map((c) => [c.kind, c.subject.id]);
    expect(await ids()).toEqual([['EPISODE_HOLD', pausedHeld.id]]);
    // The ask's job queued: still finding; once it has ended, the stories can be picked.
    const job = await db.job.create({ data: { projectId: more.frameProjectId, type: 'EPISODE_PITCH', status: 'QUEUED', phaseSeq: 0, input: { episodeId: more.id, mode: 'TOP_UP', want: 4, ask: ask.id } } });
    expect(await ids()).toEqual([['EPISODE_HOLD', pausedHeld.id]]);
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED' } });
    expect(await ids()).toEqual([
      ['EPISODE_HOLD', pausedHeld.id],
      ['GATE_1_EPISODE', more.id],
    ]);
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe((await s.get<InboxView>('/api/inbox')).cards?.length);
  });

  it('one for a finished episode waiting to be watched (V5), opening its page; none once approved or out; the badge counts it', async () => {
    const s = await start();
    const ready = await episode(s.c, 'say-what', 'AWAITING_APPROVAL', 'Fixes that backfired');
    await episode(s.c, 'say-what-approved', 'APPROVED', 'Money that stopped working');
    await episode(s.c, 'say-what-out', 'PUBLISHED', 'Laws that backfired');
    const inbox = await s.get<InboxView>('/api/inbox');
    const cards = (inbox.cards ?? []).filter((c) => c.kind === 'GATE_2_EPISODE');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: `GATE_2_EPISODE:${ready.id}`,
      group: 'DECISION',
      label: 'A finished episode: watch it',
      sentence: 'Your episode is ready to watch',
      subject: { title: 'Fixes that backfired', href: `/episodes/${ready.id}` },
      channel: { slug: 'say-what' },
      actions: [{ key: 'WATCH_VIDEO', label: 'Watch and approve', href: `/episodes/${ready.id}` }],
    });
    expect(inbox.attention?.count).toBe(inbox.cards?.length);
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe(inbox.cards?.length);
  });

  it('none while episodes are switched off', async () => {
    const on = await start();
    await episode(on.c, 'say-what', 'PITCHED', 'Fixes that backfired');
    const s = await start(false);
    const inbox = await s.get<InboxView>('/api/inbox');
    expect((inbox.cards ?? []).filter((c) => c.kind === 'GATE_1_EPISODE' || c.kind === 'EPISODE_HOLD')).toEqual([]);
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe(inbox.cards?.length);
  });
});

describe('KI-976: whose turn it is inside an open episode', () => {
  /**
   * An episode at Manual whose story 2 came to its script's approval `hours` ago; stories 1 and 3 wait for the running
   * order.
   */
  async function atScriptGate(hours = 5) {
    const ep = await startedStage(db, { theme: 'Tiny causes', titles: ['The Rat Bounty', 'The Edict', 'Stone Money'] });
    const [k1, k2, k3] = ep.stories as [string, string, string];
    await db.job.deleteMany({ where: { projectId: { in: ep.stories } } });
    for (const k of ep.stories) await scriptApproved(db, k);
    await db.script.updateMany({ where: { projectId: k2 }, data: { status: 'IN_REVIEW' } });
    const since = new Date(Date.now() - hours * 3_600_000);
    await db.project.update({ where: { id: k2 }, data: { status: 'SCRIPT_REVIEW', statusChangedAt: since } });
    await db.episode.update({ where: { id: ep.episodeId }, data: { status: 'SCRIPTING' } });
    return { ...ep, k1, k2, k3, since };
  }
  const of = (inbox: InboxView, id: string) => (inbox.cards ?? []).filter((c) => c.episode?.id === id);

  it('at Manual, story 2 at its script: one card with its page’s words and link, and every place agrees', async () => {
    const s = await start();
    const ep = await atScriptGate();
    const [inbox, badge, page, board, ops] = await Promise.all([
      s.get<InboxView>('/api/inbox'),
      s.get<AttentionSummary>('/api/inbox/count'),
      s.get<EpisodePageView>(`/api/episodes/${ep.episodeId}`),
      s.get<{ items: EpisodeSummaryView[] }>('/api/episodes?open=true'),
      s.get<StudioOperationsView>('/api/studio/operations'),
    ]);
    const need = page.progress.needsYou;
    expect(need).toEqual([{ kind: 'STEP', title: '“The Edict”: approve its script', detail: null, story: 2, href: `/projects/${ep.k2}/script`, action: 'Open the script', since: ep.since.toISOString(), projectId: ep.k2, card: 'STAGE_GATE' }]);
    expect(board.items.find((e) => e.id === ep.episodeId)!.progress.needsYou).toEqual(need);

    const cards = of(inbox, ep.episodeId);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: `STAGE_GATE:${ep.k2}`, group: 'DECISION', sentence: need[0]!.title, since: ep.since.toISOString(),
      subject: { title: 'Tiny causes', href: `/episodes/${ep.episodeId}` }, actions: [{ label: 'Open the script', href: `/projects/${ep.k2}/script`, post: null }],
    });
    expect(inbox.attention).toMatchObject({ count: 1, running: 0 });
    expect(inbox.attention).not.toHaveProperty('episodes');
    expect(badge.count).toBe(1);

    const alerts = ops.alerts.filter((a) => a.episodeId === ep.episodeId);
    expect(alerts).toEqual([{ id: expect.any(String), kind: 'approval', severity: 'info', message: 'Tiny causes: “The Edict”: approve its script.', projectId: ep.k2, episodeId: ep.episodeId }]);
    expect((await s.get<StudioOperationsView>('/api/studio/operations')).alerts.map((a) => a.id)).toEqual(ops.alerts.map((a) => a.id));

    // The own pages of the stories and of the presenter's lines: the way back to the episode.
    const back = { id: ep.episodeId, title: 'Tiny causes', href: `/episodes/${ep.episodeId}` };
    const project = (id: string) => s.get<ProjectDetailView>(`/api/projects/${id}`);
    expect((await project(ep.k2)).episode).toEqual(back);
    expect((await project(ep.k1)).episode).toEqual(back);
    expect(await project(ep.frameProjectId)).toMatchObject({ kind: 'EPISODE_FRAME', episode: back });

    // Another story is worked on: Home says both. Its script approved: nothing of the episode's waits any more.
    await db.job.create({ data: { projectId: ep.k3, type: 'SCRIPT', status: 'RUNNING', phaseSeq: 9, attempts: 1, startedAt: new Date() } });
    expect(await s.get<AttentionSummary>('/api/inbox/count')).toMatchObject({ count: 1, running: 1 });
    await db.project.update({ where: { id: ep.k2 }, data: { status: 'SCRIPT_APPROVED' } });
    expect(await s.get<AttentionSummary>('/api/inbox/count')).toMatchObject({ count: 0, running: 1 });
  });

  it('a script whose checks failed: every place asks to have it fixed, never to approve it (KI-974)', async () => {
    const s = await start();
    const ep = await atScriptGate();
    const script = { projectId: ep.k2, status: 'IN_REVIEW' as const };
    await db.script.updateMany({ where: script, data: { qualityPassed: false } });
    const page = await s.get<EpisodePageView>(`/api/episodes/${ep.episodeId}`);
    expect(page.progress.needsYou).toMatchObject([
      {
        title: '“The Edict”: have its script fixed',
        detail: EPISODE_PROGRESS_WORDS.you.fix.why,
        href: `/projects/${ep.k2}/script`,
        action: 'Open the script',
      },
    ]);
    const cards = async () => of(await s.get<InboxView>('/api/inbox'), ep.episodeId).map((c) => c.sentence);
    expect(await cards()).toEqual(['“The Edict”: have its script fixed']);
    // Fixed: the newest version is the one to approve.
    await db.script.updateMany({ where: script, data: { status: 'SUPERSEDED' } });
    await db.script.create({ data: { ...script, version: 2, qualityPassed: true } });
    expect(await cards()).toEqual(['“The Edict”: approve its script']);
  });

  it('a step that failed at Manual: one failed card and one critical alert, since it failed', async () => {
    const s = await start();
    const ep = await atScriptGate();
    const at = new Date(Date.now() - 600_000);
    await db.project.update({ where: { id: ep.k2 }, data: { status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', statusChangedAt: at } });
    const cards = of(await s.get<InboxView>('/api/inbox'), ep.episodeId);
    expect(cards.map((c) => [c.kind, c.group, c.sentence, c.since])).toEqual([['JOB_FAILED', 'FAILED', '“The Edict”: try writing its script again', at.toISOString()]]);
    expect((await s.get<StudioOperationsView>('/api/studio/operations')).alerts.filter((a) => a.episodeId === ep.episodeId)).toMatchObject([{ kind: 'failed', severity: 'critical', projectId: ep.k2 }]);
  });

  it('a hold and a story’s step are two cards, each once; a paused channel’s story asks nothing, on its page or on Home', async () => {
    const s = await start();
    const ep = await atScriptGate();
    await hold({ id: ep.episodeId, frameProjectId: ep.frameProjectId }, BUDGET, [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }]);
    const inbox = await s.get<InboxView>('/api/inbox');
    const page = await s.get<EpisodePageView>(`/api/episodes/${ep.episodeId}`);
    expect(of(inbox, ep.episodeId).map((c) => c.kind)).toEqual(['EPISODE_HOLD', 'STAGE_GATE']);
    expect(of(inbox, ep.episodeId)[0]!.sentence).toBe(page.openHold!.sentence);
    expect(inbox.attention!.count).toBe(page.progress.needsYou.length);

    await db.episode.update({ where: { id: ep.episodeId }, data: { holdReason: null, heldAt: null } });
    const { channelId } = await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } });
    await db.channel.update({ where: { id: channelId }, data: { status: 'PAUSED' } });
    const paused = await s.get<InboxView>('/api/inbox');
    const now = (await s.get<EpisodePageView>(`/api/episodes/${ep.episodeId}`)).progress;
    expect(of(paused, ep.episodeId)).toEqual([]);
    expect(now.needsYou).toEqual([]);
    expect(paused.attention).not.toHaveProperty('episodes');
    expect(paused.attention).toMatchObject({ count: 0, running: 0 });
    // A job that waits there is taken by no worker until the channel is resumed: nothing is said to be running.
    const waiting = await db.job.create({ data: { projectId: ep.k1, type: 'VOICE', status: 'QUEUED', phaseSeq: 1 } });
    const running = async () => (await s.get<InboxView>('/api/inbox')).attention!.running;
    expect(await running()).toBe(0);
    await db.channel.update({ where: { id: channelId }, data: { status: 'ACTIVE' } });
    expect(await running()).toBe(1);
    await db.channel.update({ where: { id: channelId }, data: { status: 'PAUSED' } });
    await db.job.delete({ where: { id: waiting.id } });

    // At Gate 1 its page still lists the stories to pick, which no card asks while the channel is paused: Home names the
    // episode in that page's own sentence, so it does not say that nothing waits.
    await db.episode.update({ where: { id: ep.episodeId }, data: { status: 'PITCHED' } });
    const picking = await s.get<InboxView>('/api/inbox');
    const page1 = (await s.get<EpisodePageView>(`/api/episodes/${ep.episodeId}`)).progress;
    expect(page1.needsYou.map((n) => n.kind)).toEqual(['GATE_1']);
    expect(of(picking, ep.episodeId)).toEqual([]);
    expect(picking.attention!.episodes).toEqual([{ id: ep.episodeId, title: 'Tiny causes', href: `/episodes/${ep.episodeId}`, sentence: page1.now.sentence }]);
  });

  it('names to check are asked once, by their own card or by the Director’s hold; each wait keeps its start', async () => {
    const s = await start();
    const titles = ['The Rat Bounty', 'The Edict', 'Stone Money'];
    const ep = await startedStage(db, { theme: 'Tiny causes', titles });
    await db.job.deleteMany({ where: { projectId: { in: ep.stories } } });
    for (const k of ep.stories) await scriptApproved(db, k);
    const { channelId } = await db.episode.update({ where: { id: ep.episodeId }, data: { status: 'SCRIPTING' } });
    // Above Manual, where the Autopilot starts a narration and has the names decided first.
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L1' } });
    // As the pronunciation pass leaves a name: its record on the project, then the episode's card of all still open.
    const left = async (projectId: string, term: string) => {
      const why = { term, reason: 'the pass is 60% sure (test)', suggestion: null };
      const data = { key: term, language: 'en', outcome: 'ASKED', asked: [term], approved: [], left: [why] };
      const row = { projectId, language: 'en', term, kind: 'PERSON', source: 'DETECTED' };
      await db.voicePronunciation.create({ data: row });
      await db.projectEvent.create({ data: { projectId, type: 'PRONUNCIATION_PASS', message: '1 left (test)', data } });
      expect(await recordPronunciationCard(db, ep.episodeId)).toMatchObject({ written: true });
    };
    const projects = new ProjectService({ db });
    const director = new EpisodeDirector({ db, projects });
    const [k1, k2] = ep.stories as [string, string, string];
    const cards = async () => {
      const mine = of(await s.get<InboxView>('/api/inbox'), ep.episodeId);
      return mine.map((c) => [c.kind, c.sentence, c.since]);
    };
    const kinds = async () => (await cards()).map(([kind]) => kind);
    const alerts = async () => {
      const ops = await s.get<StudioOperationsView>('/api/studio/operations');
      return ops.alerts.filter((a) => a.episodeId === ep.episodeId).map((a) => a.message);
    };
    const listed = async () => {
      const page = await s.get<EpisodePageView>(`/api/episodes/${ep.episodeId}`);
      return page.progress.needsYou.map((n) => [n.kind, n.projectId]);
    };

    // Story 1's name has waited two days when story 2's is left: a new card of both, and story 1 waits since the first.
    const asked = { projectId: ep.frameProjectId, type: EPISODE_PRONUNCIATIONS_NEEDED };
    await left(k1, 'Alkmaar');
    const twoDays = new Date(Date.now() - 2 * 86_400_000);
    await db.projectEvent.updateMany({ where: asked, data: { createdAt: twoDays } });
    await left(k2, 'Diocletian');
    const newest = await db.projectEvent.findFirstOrThrow({ where: asked, orderBy: { createdAt: 'desc' } });
    const own = [
      ['EPISODE_PRONUNCIATION', 'Check how 1 name is said in “The Rat Bounty”', twoDays.toISOString()],
      ['EPISODE_PRONUNCIATION', 'Check how 1 name is said in “The Edict”', newest.createdAt.toISOString()],
    ];
    expect(await cards()).toEqual(own);

    // The Director's next look holds the episode for them: one card and one alert ask it. The page lists both still.
    expect(await director.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD' });
    expect(await kinds()).toEqual(['EPISODE_HOLD']);
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe(1);
    expect(await alerts()).toEqual(['Review the hold for Tiny causes.']);
    expect(await listed()).toEqual([['HOLD', k1], ['NAMES', k1], ['NAMES', k2]]);

    // One of the presenter's lines too: the same hold, asked again with it.
    await left(ep.frameProjectId, 'Paracelsus');
    await director.advance(ep.episodeId, 'test');
    expect(await kinds()).toEqual(['EPISODE_HOLD']);
    expect(await alerts()).toHaveLength(1);

    // "Go on" with none of them decided: nothing else asks for them now, so their own cards do.
    const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 20 });
    await episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    const all = await cards();
    expect(all.slice(0, 2)).toEqual(own);
    expect(all.slice(2).map(([, sentence]) => sentence)).toEqual([
      "Check how 1 name is said in the presenter's parts",
    ]);
    expect(await alerts()).toHaveLength(3);
  });

  it('PAGES-8: a deploy stops a render that worked for hours: its lane and its pages say it started again', async () => {
    const s = await start();
    const { k1, episodeId } = await atScriptGate();
    await db.job.deleteMany({});
    const script = await db.script.findFirstOrThrow({ where: { projectId: k1, status: 'APPROVED' } });
    const board = await db.storyboard.create({
      data: { projectId: k1, scriptId: script.id, version: 1, status: 'APPROVED', shotCount: 12 },
    });
    await db.project.update({ where: { id: k1 }, data: { status: 'STORYBOARD_APPROVED' } });
    const language = { projectId: k1, language: 'en' };
    await db.languageVersion.upsert({ where: { projectId_language: language }, create: language, update: {} });
    const { id } = await db.job.create({
      data: { projectId: k1, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 9 },
    });
    await db.animationRender.create({
      data: { projectId: k1, storyboardId: board.id, storyboardVersion: 1, status: 'RUNNING', maxCostUsd: 1 },
    });
    /** A finished render of a storyboard of the story (a MOCK: no file), as it stood an hour ago. */
    const finished = async (storyboardId: string, storyboardVersion: number) => {
      const video = { kind: 'VIDEO_CLIP', storageKey: `test/${storyboardId}.mp4`, mimeType: 'video/mp4' } as const;
      const asset = await db.mediaAsset.create({ data: { projectId: k1, ...video, provider: 'test', isMock: true } });
      const at = new Date(Date.now() - 3_600_000);
      const made = { status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 1, createdAt: at, finishedAt: at } as const;
      await db.animationRender.create({ data: { projectId: k1, storyboardId, storyboardVersion, ...made } });
    };
    // Its preview has a video, which is not the story's (KI-927): the render that runs is still the story's first.
    const preview = await db.storyboard.create({
      data: { projectId: k1, scriptId: script.id, version: 2, scope: 'PARTIAL', status: 'APPROVED', shotCount: 2 },
    });
    await finished(preview.id, 2);
    // A MOCK render: it says what it draws, and works until the worker stops.
    const render: StageHandler = {
      type: 'ANIMATION_RENDER',
      mock: true,
      run: async (ctx) => {
        await ctx.progress('Drawing the pictures (MOCK)');
        return new Promise((_, reject) => {
          const stop = () => reject(new Error('the worker stops (test)'));
          ctx.signal.addEventListener('abort', stop, { once: true });
        });
      },
    };
    const runner = () =>
      new JobRunner({
        db,
        queue: new PostgresJobQueue(db),
        projects: new ProjectService({ db }),
        handlers: { ...createMockStageHandlers(), ANIMATION_RENDER: render },
        providers: createProviders(ALL_MOCK),
        pollIntervalMs: 20,
      });
    const drawing = (n: number) =>
      vi.waitFor(async () => {
        expect(await db.projectEvent.count({ where: { jobId: id, type: 'JOB_PROGRESS' } })).toBe(n);
      }, { timeout: 10_000, interval: 20 });
    // The project's view as its pages read it, but for its storyboard (this test's has no content to read).
    const boards = { summary: () => Promise.resolve(null) };
    const said = async () => {
      const page = await s.get<EpisodePageView>(`/api/episodes/${episodeId}`);
      const project = await loadProjectDetail(db, s.c.projects, boards, s.c.providers, s.c.autopilot, k1);
      const lane = page.progress.stories.find((x) => x.projectId === k1)!.started;
      const { startedAgain: again, firstRender } = project!.jobs.find((j) => j.id === id)!;
      return { lane, again, firstRender };
    };
    const first = "A story's first render takes several hours.";

    const stopped = runner();
    stopped.start();
    try {
      await drawing(1);
      expect(await said()).toEqual({ lane: `Started just now. ${first}`, again: undefined, firstRender: true });
      // Four hours on.
      const earlier = Prisma.sql`interval '4 hours'`;
      await db.$executeRaw`UPDATE jobs SET started_at = started_at - ${earlier} WHERE id = ${id}::uuid`;
      await db.$executeRaw`UPDATE project_events SET created_at = created_at - ${earlier} WHERE job_id = ${id}::uuid`;
      expect(await said()).toEqual({ lane: `Started 4 h ago. ${first}`, again: undefined, firstRender: true });
    } finally {
      await stopped.stop();
    }
    const next = runner();
    next.start();
    try {
      await drawing(2);
      // The stopped worker handed the try back: it is the job's first again, but not the first time it is worked on.
      const job = await db.job.findUniqueOrThrow({ where: { id } });
      expect(job).toMatchObject({ status: 'RUNNING', attempts: 1 });
      expect(await said()).toEqual({ lane: `Started again just now. ${first}`, again: true, firstRender: true });
      // Once a video of the whole story is finished, neither page promises the hours of a first one.
      await finished(board.id, 1);
      expect(await said()).toEqual({ lane: 'Started again just now.', again: true, firstRender: undefined });
    } finally {
      await next.stop();
    }
  });

  it('PUBLISH-2: an approved episode whose upload failed: one card, one alert, and the right words on the board; a newer upload clears it', async () => {
    const s = await start();
    const ep = await episode(s.c, 'say-what', 'APPROVED', 'Tiny causes');
    const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    const upload = (status: 'FAILED' | 'UPLOADING', error: string | null, at: Date) =>
      db.publication.create({ data: { projectId: ep.frameProjectId, channelId: row.channelId, renderId: ep.id, title: 'Tiny causes', privacy: 'private', approvedBy: 'owner', status, error, createdAt: at } });
    await upload('FAILED', 'quotaExceeded (test)', new Date(Date.now() - 60_000));
    const inbox = await s.get<InboxView>('/api/inbox');
    const [item] = (await s.get<{ items: EpisodeSummaryView[] }>('/api/episodes?open=true')).items;
    expect(of(inbox, ep.id)).toHaveLength(1);
    expect(of(inbox, ep.id)[0]).toMatchObject({ id: `UPLOAD_FAILED:${ep.id}`, group: 'FAILED', sentence: 'The upload did not go through', detail: item!.upload!.detail, actions: [{ label: 'Open the episode', href: `/episodes/${ep.id}` }] });
    expect(item!.journey).toMatchObject({ badge: 'Failed', now: { tone: 'FAILED', text: 'The upload did not go through' } });
    expect(item!.progress.now).toMatchObject({ tone: 'FAILED', sentence: 'The upload did not go through' });
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe(1);
    expect((await s.get<StudioOperationsView>('/api/studio/operations')).alerts.filter((a) => a.episodeId === ep.id).map((a) => a.kind)).toEqual(['delivery']);
    // Approved again: its newest upload runs, so the failed one asks for nothing.
    await upload('UPLOADING', null, new Date());
    const again = await s.get<InboxView>('/api/inbox');
    expect(of(again, ep.id)).toEqual([]);
    expect(again.attention).toMatchObject({ count: 0, running: 1 });
  });

  it('FAILS SAFE: an episode that cannot be read is a card that says so and links to it, on Home, the badge and Operations; its story keeps the way back', async () => {
    const ep = await atScriptGate();
    // The loader's own statement for the stories' segments fails; nothing else of Home reads them.
    const broken = new Proxy(db, { get: (target, prop) => (prop === 'episodeSegment' ? { findMany: () => Promise.reject(new Error('the connection was lost (test)')) } : Reflect.get(target, prop)) });
    const s = await start(true, broken);
    const inbox = await s.get<InboxView>('/api/inbox');
    expect(inbox.attention?.unavailable).toBeUndefined();
    expect(of(inbox, ep.episodeId)).toMatchObject([{ kind: 'EPISODE_UNREAD', sentence: ATTENTION_WORDS.sentences.EPISODE_UNREAD, subject: { title: 'Tiny causes' }, actions: [{ label: 'Open the episode', href: `/episodes/${ep.episodeId}` }] }]);
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe(1);
    expect((await s.get<StudioOperationsView>('/api/studio/operations')).alerts.filter((a) => a.episodeId === ep.episodeId)).toMatchObject([{ kind: 'stalled', severity: 'warning' }]);
    const story = await s.get<ProjectDetailView>(`/api/projects/${ep.k2}`);
    expect(story.episode).toMatchObject({ id: ep.episodeId, title: 'Tiny causes' });
  });

  it('a film has no episode and looks as before; with episodes switched off a story has none either', async () => {
    const film = await db.project.create({ data: { slug: 'a-film', title: 'A film', topic: 'x' } });
    const s = await start();
    expect(await s.get<ProjectDetailView>(`/api/projects/${film.id}`)).toMatchObject({ kind: 'FILM', episode: null });
    expect(boardCacheOf(s.c).episodeReads).toBe(0);
    const ep = await atScriptGate();
    const off = await start(false);
    expect(await off.get<ProjectDetailView>(`/api/projects/${ep.k2}`)).toMatchObject({ episode: null });
    const inbox = await off.get<InboxView>('/api/inbox');
    expect(of(inbox, ep.episodeId)).toEqual([]);
    // The film itself is the one card, as before.
    expect((inbox.cards ?? []).map((c) => c.subject.id)).toEqual([film.id]);
  });

  it('Home and the badge asking at once read the episodes once; a story’s own page never does', async () => {
    const s = await start();
    const ep = await atScriptGate();
    const cache = boardCacheOf(s.c);
    const before = cache.episodeReads;
    const [a, b] = await Promise.all([cache.episodes(), cache.episodes()]);
    expect(a).toBe(b);
    expect(cache.episodeReads).toBe(before + 1);
    // A story's page asks for itself every few seconds while something runs: it reads its own episode's name alone.
    await s.get(`/api/projects/${ep.k2}`);
    expect(cache.episodeReads).toBe(before + 1);
    // The others read them, and through that shared reading: one more a request, as a test keeps nothing between two.
    const pages = ['/api/inbox', '/api/inbox/count'];
    for (const [i, url] of pages.entries()) {
      await s.get(url);
      expect(cache.episodeReads, url).toBe(before + 2 + i);
    }
    // Kept for a while, as on the server (and longer here, for a slow machine): one reading for the two.
    Object.assign(cache, { shareMs: 60_000 });
    cache.clear();
    await Promise.all(pages.map((url) => s.get(url)));
    expect(cache.episodeReads).toBe(before + 4);
  });
});
