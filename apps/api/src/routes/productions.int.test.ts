import { randomUUID } from 'node:crypto';
import { seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import {
  HISTORY_ECONOMICS_CHANNEL,
  JOURNEY_STOPS,
  PRODUCTION_STEPS,
  PROGRESS_UNITS,
  PROGRESS_UNIT_DEFINITIONS,
  type DisplayCurrencyView,
  type ProductionWithJourney,
  type ProductionsJourneyBoardView,
  type ProgressDurationsView,
  type ProjectDetailView,
  type ProjectSummaryView,
} from '@docengine/core';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * The progress routes through the real application, on mock stages: GET /api/productions (the board),
 * GET /api/projects/:id/progress (one film's card with its step times) and GET /api/progress/durations (where the
 * estimates come from). All three only read.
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

async function start(extra: Record<string, string> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ...extra });
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  const app = await buildApp(c);
  open.push({ app, c });
  const get = async <T>(url: string) => {
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode, `${url}: ${res.body.slice(0, 300)}`).toBe(200);
    return res.json<T>();
  };
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload });
  const board = (query = '') => get<ProductionsJourneyBoardView>(`/api/productions${query}`);
  const progress = (ref: string) => get<ProductionWithJourney>(`/api/projects/${ref}/progress`);
  return { c, app, get, post, board, progress };
}

describe('GET /api/productions', () => {
  it('is an empty board when there is nothing', async () => {
    const s = await start();
    const board = await s.board();
    expect(board).toMatchObject({ view: 'all', counts: { total: 0, needsYou: 0, stuck: 0, working: 0, finished: 0 }, channels: [], items: [] });
    expect(Number.isNaN(Date.parse(board.serverNow))).toBe(false);
  });

  it('follows a film from the idea through research: who has it, how far, and the same answer on its own route', async () => {
    const s = await start();
    const created = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();

    // An idea nobody started: the owner's, nothing done.
    let board = await s.board();
    expect(board.counts).toEqual({ total: 1, needsYou: 1, stuck: 0, working: 0, finished: 0 });
    expect(board.items).toHaveLength(1);
    expect(board.items[0]).toMatchObject({
      kind: 'FILM',
      id: created.id,
      href: '/projects/tulip-mania',
      title: 'Tulip Mania',
      channel: null,
      percent: 0,
      finished: false,
      step: 'RESEARCH',
      phase: 'WORDS',
      health: 'ATTENTION',
      waitingOn: { who: 'OWNER', code: 'START', reason: 'Ready for the next step: Research', action: { key: 'START', label: 'Start', href: '/projects/tulip-mania', post: null } },
      cost: { spentUsd: 0, capUsd: 15, capSource: 'platform', over: false, enforced: false },
      flags: { mock: false, autopilotOff: false, archived: false, channelPaused: false },
    });
    expect(board.items[0]!.steps.map((x) => x.step)).toEqual([...PRODUCTION_STEPS]);
    expect(board.channels).toEqual([{ channel: null, counts: board.counts, ids: [created.id] }]);
    // Beside the card, in plain words: the six steps and Out, one lane, the "now" sentence. No picture yet.
    expect(board.items[0]!.journey).toMatchObject({
      kind: 'FILM',
      stop: 'RESEARCH',
      now: { tone: 'YOU', text: 'Waiting for you: start the research', left: null, sentence: 'Waiting for you: start the research' },
      badge: 'You',
      what: 'film',
    });
    expect(board.items[0]!.journey.stops.map((x) => [x.stop, x.state])).toEqual(JOURNEY_STOPS.map((stop) => [stop, stop === 'STORIES' ? 'DONE' : stop === 'RESEARCH' ? 'YOU' : 'TODO']));
    expect(board.items[0]!.journey.lanes).toEqual([expect.objectContaining({ n: 1, projectId: created.id, title: 'Tulip Mania', word: 'waits for you' })]);
    expect(board.items[0]!.frameUrl).toBeNull();

    // Queued: it waits for a worker.
    expect((await s.post(`/api/projects/${created.id}/jobs`, { type: 'RESEARCH' })).statusCode).toBe(202);
    board = await s.board();
    expect(board.items[0]).toMatchObject({ step: 'RESEARCH', percent: 0, health: 'OK', waitingOn: { who: 'QUEUE', code: 'QUEUED_NEXT', reason: 'Next in the queue', action: { key: 'WATCH' } }, activity: { jobType: 'RESEARCH', attempt: 1, maxAttempts: 3 } });
    expect(board.items[0]!.journey).toMatchObject({ stop: 'RESEARCH', now: { tone: 'NOW', text: 'The research starts next' }, badge: 'Working' });
    expect(board.items[0]!.journey.now.left).toMatch(/^about .+ left$/);
    expect(board.counts).toMatchObject({ needsYou: 0, working: 1 });

    // Researched (a mock stage): the research is the owner's to judge, and the machine's part of it is done.
    await s.c.runner.drain();
    board = await s.board();
    expect(board.items[0]).toMatchObject({
      step: 'EVALUATE',
      phase: 'WORDS',
      percent: 11,
      waitingOn: { who: 'OWNER', code: 'GATE_RESEARCH', reason: 'Your call: the research', action: { key: 'REVIEW_RESEARCH', href: '/projects/tulip-mania/research' } },
      activity: null,
      flags: { mock: true },
    });
    expect(board.items[0]!.steps.find((x) => x.step === 'RESEARCH')).toEqual({ step: 'RESEARCH', phase: 'WORDS', status: 'DONE', percent: 100, mock: true });
    expect(board.items[0]!.journey).toMatchObject({ stop: 'RESEARCH', now: { tone: 'YOU', sentence: 'Waiting for you: approve the research' } });

    // Its own route: the same card, with each step's start and end. By id or by slug.
    const detail = await s.progress(created.id);
    expect(await s.progress('tulip-mania')).toMatchObject({ id: created.id, step: 'EVALUATE' });
    const { steps, waitingOn, ...rest } = detail;
    const { steps: boardSteps, waitingOn: boardWaiting, ...boardRest } = board.items[0]!;
    expect(rest).toEqual(boardRest);
    expect(waitingOn).toEqual(boardWaiting);
    expect(steps.map(({ startedAt: _s, finishedAt: _f, decidedBy: _d, ...step }) => step)).toEqual(boardSteps);
    const research = steps.find((x) => x.step === 'RESEARCH')!;
    expect(research.decidedBy).toBe('code');
    expect(Date.parse(research.startedAt!)).toBeLessThanOrEqual(Date.parse(research.finishedAt!));
    expect(steps.find((x) => x.step === 'GATE_1')).toMatchObject({ decidedBy: 'owner' });
    expect(steps.find((x) => x.step === 'PUBLISH')).toMatchObject({ startedAt: null, finishedAt: null, decidedBy: null });

    // The owner approves: no machine work in that, so the percentage does not move; the next start is the owner's too.
    expect((await s.post(`/api/projects/${created.id}/approvals`, { gate: 'RESEARCH', decision: 'APPROVED' })).statusCode).toBe(201);
    const after = await s.progress(created.id);
    expect(after).toMatchObject({ percent: 11, step: 'SCRIPT', waitingOn: { who: 'OWNER', code: 'START', reason: 'Ready for the next step: Script' } });
    expect(after.steps.find((x) => x.step === 'EVALUATE')).toMatchObject({ status: 'DONE', decidedBy: 'owner' });
    expect(after.steps.find((x) => x.step === 'COMMISSION')).toMatchObject({ status: 'DONE', decidedBy: 'owner' });

    // The pages that exist already say what they said: nothing was added to them.
    const list = await s.get<ProjectSummaryView[]>('/api/projects');
    expect(list[0]).not.toHaveProperty('production');
    expect(list[0]).not.toHaveProperty('waitingOn');
    expect(list[0]!.progress).toBeGreaterThan(0);
  });

  it('only reads: no event, job or call is written by looking', async () => {
    const s = await start();
    const created = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    const rows = async () => [await db.projectEvent.count(), await db.job.count(), await db.providerCall.count(), await db.judgement.count()];
    const before = await rows();
    await s.board();
    await s.board('?view=needs-me&limit=5');
    await s.progress(created.id);
    expect(await rows()).toEqual(before);
  });

  it("carries each film's newest picture the media route serves, or null", async () => {
    const s = await start();
    const tulip = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    const other = (await s.post('/api/projects', { ...tulipInput, title: 'The Emu War' })).json<ProjectDetailView>();
    const asset = (kind: 'IMAGE' | 'VIDEO_CLIP' | 'RENDER', mimeType: string, minutesAgo: number, role: string) =>
      db.mediaAsset.create({ data: { projectId: tulip.id, kind, mimeType, storageKey: `test/${randomUUID()}`, metadata: { role }, createdAt: new Date(Date.now() - minutesAgo * 60_000) } });
    const frame = async (id: string) => (await s.board()).items.find((x) => x.id === id)!.frameUrl;

    // The render stages the cast: its contact sheet is the first picture. A newer clip or video is not a still.
    const sheet = await asset('IMAGE', 'image/png', 30, 'cast-contact-sheet');
    await asset('VIDEO_CLIP', 'video/mp4', 5, 'clip');
    await asset('RENDER', 'video/mp4', 4, 'render');
    expect(await frame(tulip.id)).toBe(`/api/media/${sheet.id}`);
    // Packaged: the newest thumbnail.
    const thumb = await asset('IMAGE', 'image/png', 2, 'thumbnail');
    expect(await frame(tulip.id)).toBe(`/api/media/${thumb.id}`);
    expect((await s.progress(tulip.id)).frameUrl).toBe(`/api/media/${thumb.id}`);
    // A film with none has none; nothing of another film or of a channel's library is borrowed.
    expect(await frame(other.id)).toBeNull();
    expect((await s.progress(other.id)).frameUrl).toBeNull();
  });

  it('groups by channel, narrows by channel and view, and says when the Autopilot is off', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    expect((await s.app.inject({ method: 'PUT', url: `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, payload: { level: 'L1' } })).statusCode).toBe(200);
    const inChannel = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    await setProjectChannel(db, inChannel.id, channelId);
    const alone = (await s.post('/api/projects', { ...tulipInput, title: 'The South Sea Bubble' })).json<ProjectDetailView>();
    await s.post(`/api/projects/${inChannel.id}/jobs`, { type: 'RESEARCH' });
    await s.c.runner.drain();
    await s.post(`/api/projects/${inChannel.id}/approvals`, { gate: 'RESEARCH', decision: 'APPROVED' });

    const board = await s.board();
    expect(board.counts).toMatchObject({ total: 2, needsYou: 2 });
    expect(board.channels.map((g) => [g.channel?.slug ?? null, g.ids])).toEqual([
      [HISTORY_ECONOMICS_CHANNEL.slug, [inChannel.id]],
      [null, [alone.id]],
    ]);
    expect(board.channels[0]!.channel).toMatchObject({ id: channelId, autonomyLevel: 'L1', status: 'ACTIVE' });
    // AUTOPILOT_ENABLED is off by default: at L1 every start and gate is still the owner's, and the card says why.
    const card = board.items.find((x) => x.id === inChannel.id)!;
    expect(card).toMatchObject({ channel: { slug: HISTORY_ECONOMICS_CHANNEL.slug, autonomyLevel: 'L1' }, waitingOn: { who: 'OWNER', code: 'AUTOPILOT_OFF_START', reason: 'The Autopilot is off. Start the next step: Script' }, flags: { autopilotOff: true }, cost: { enforced: false } });

    expect((await s.board(`?channel=${HISTORY_ECONOMICS_CHANNEL.slug}`)).items.map((x) => x.id)).toEqual([inChannel.id]);
    expect((await s.board(`?channel=${channelId}`)).items.map((x) => x.id)).toEqual([inChannel.id]);
    // A channel that does not exist is not an empty board that reads "nothing needs you": it is 404.
    for (const ref of ['no-such-channel', 'histroy-economics', crypto.randomUUID()]) {
      const missing = await s.app.inject({ method: 'GET', url: `/api/productions?channel=${ref}` });
      expect(missing.statusCode, ref).toBe(404);
      expect(missing.json(), ref).toMatchObject({ error: 'NOT_FOUND' });
    }
    expect((await s.board('?view=finished')).items).toEqual([]);
    expect((await s.board('?view=finished')).counts.total).toBe(2);
    expect((await s.board('?view=needs-me&limit=1')).items).toHaveLength(1);

    // Archived: off the board unless asked for.
    await db.project.update({ where: { id: alone.id }, data: { archivedAt: new Date() } });
    expect((await s.board()).items.map((x) => x.id)).toEqual([inChannel.id]);
    expect((await s.board('?archived=true')).items.map((x) => x.id).sort()).toEqual([inChannel.id, alone.id].sort());
    // Its own route still answers.
    expect(await s.progress(alone.id)).toMatchObject({ flags: { archived: true }, waitingOn: { who: 'NOBODY', code: 'ARCHIVED' } });
  });

  it('with the Autopilot on, an L1 film\'s cap is enforced and its next start is the Autopilot\'s', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'true' });
    const { channelId } = await seedAnimationLibrary(db);
    const p = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    await setProjectChannel(db, p.id, channelId);
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L1' } });
    // Set by hand: the Autopilot itself is not run here.
    await db.project.update({ where: { id: p.id }, data: { status: 'SCRIPT_APPROVED', statusChangedAt: new Date() } });
    expect(await s.progress(p.id)).toMatchObject({ step: 'NARRATE', waitingOn: { who: 'AUTOPILOT', code: 'STARTING', reason: 'Starting: Narrate', action: null }, health: 'OK', cost: { enforced: true }, flags: { autopilotOff: false } });
    // Nothing started for ten minutes: it says so, with the nudge.
    await db.project.update({ where: { id: p.id }, data: { statusChangedAt: new Date(Date.now() - 10 * 60_000) } });
    expect(await s.progress(p.id)).toMatchObject({
      waitingOn: { who: 'STALLED', code: 'IDLE', reason: 'Nothing is running. Nudge the Autopilot to carry on.', action: { key: 'NUDGE', label: 'Nudge', post: `/api/projects/${p.id}/autopilot/run` } },
      health: 'STUCK',
    });
    expect((await s.board()).counts).toEqual({ total: 1, needsYou: 1, stuck: 1, working: 0, finished: 0 });
  });

  it('at L1 with the Autopilot on, a rejected gate and a rewind leave the step with the owner: "start it again", never "the Autopilot is starting it"', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'true' });
    const { channelId } = await seedAnimationLibrary(db);
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L1' } });
    const p = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    await setProjectChannel(db, p.id, channelId);
    await s.post(`/api/projects/${p.id}/jobs`, { type: 'RESEARCH' });
    await s.c.runner.drain();
    expect((await s.progress(p.id)).waitingOn).toMatchObject({ who: 'OWNER', code: 'GATE_RESEARCH' });

    // The owner rejects the research: the project goes back to RESEARCHING, and nothing is queued.
    expect((await s.post(`/api/projects/${p.id}/approvals`, { gate: 'RESEARCH', decision: 'REJECTED', notes: 'Too thin' })).statusCode).toBe(201);
    const active = () => db.job.count({ where: { projectId: p.id, status: { in: ['QUEUED', 'RUNNING'] } } });
    expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('RESEARCHING');
    expect(await active()).toBe(0);
    const restart = { who: 'OWNER', code: 'RESTART', reason: 'Nothing is running. Start this step again: Research', action: { key: 'START', label: 'Start it again', href: `/projects/${p.slug}/research`, post: null } };
    expect(await s.progress(p.id)).toMatchObject({ step: 'RESEARCH', waitingOn: restart, health: 'ATTENTION' });
    expect((await s.board()).counts).toEqual({ total: 1, needsYou: 1, stuck: 0, working: 0, finished: 0 });
    // Ten minutes on it reads the same, and the nudge it used to offer starts nothing.
    await db.project.update({ where: { id: p.id }, data: { statusChangedAt: new Date(Date.now() - 10 * 60_000) } });
    expect((await s.progress(p.id)).waitingOn).toMatchObject(restart);
    expect((await s.post(`/api/projects/${p.id}/autopilot/run`)).statusCode).toBe(200);
    expect(await active()).toBe(0);
    expect((await s.progress(p.id)).waitingOn).toMatchObject(restart);
    expect((await s.board('?view=needs-me')).items.map((x) => x.id)).toEqual([p.id]);

    // The owner starts it again: now it is in the queue.
    await s.post(`/api/projects/${p.id}/jobs`, { type: 'RESEARCH' });
    expect((await s.progress(p.id)).waitingOn).toMatchObject({ who: 'QUEUE', code: 'QUEUED_NEXT' });
    await s.c.runner.drain();
    expect((await s.post(`/api/projects/${p.id}/approvals`, { gate: 'RESEARCH', decision: 'APPROVED' })).statusCode).toBe(201);

    // A rewind to a working status queues nothing either.
    await db.job.updateMany({ where: { projectId: p.id, status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'CANCELLED', completedAt: new Date() } });
    const rewound = await s.post(`/api/projects/${p.id}/rewind`, { to: 'RESEARCHING', reason: 'Start over from the research' });
    expect(rewound.statusCode, rewound.body.slice(0, 300)).toBe(200);
    expect(await active()).toBe(0);
    expect((await s.progress(p.id)).waitingOn).toMatchObject(restart);
  });

  it('a failed render retried from the Jobs table is working, not failed: no "Render again" while the retry waits', async () => {
    const s = await start();
    const p = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    // A film whose storyboard is approved and whose whole-film render failed for good, as the rows stand then.
    await db.project.update({ where: { id: p.id }, data: { status: 'STORYBOARD_APPROVED', statusChangedAt: new Date(Date.now() - 3_600_000) } });
    const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    const renderId = crypto.randomUUID();
    const failed = await db.job.create({
      data: { projectId: p.id, type: 'ANIMATION_RENDER', status: 'FAILED', phaseSeq: 0, attempts: 3, error: 'ffmpeg exited with code 1', input: { renderId, storyboardId: board.id, version: 1, maxCostUsd: 3 }, startedAt: new Date(Date.now() - 1_800_000), completedAt: new Date(Date.now() - 1_200_000) },
    });
    await db.animationRender.create({ data: { id: renderId, projectId: p.id, storyboardId: board.id, storyboardVersion: 1, status: 'FAILED', maxCostUsd: 3, jobId: failed.id, error: 'ffmpeg exited with code 1', finishedAt: new Date(Date.now() - 1_200_000) } });

    expect(await s.progress(p.id)).toMatchObject({ step: 'RENDER', waitingOn: { who: 'FAILURE', code: 'RENDER_FAILED', reason: 'The render failed', detail: 'ffmpeg exited with code 1', action: { key: 'RENDER_AGAIN' } }, health: 'STUCK' });
    expect((await s.board()).counts).toMatchObject({ needsYou: 1, stuck: 1 });

    // The Retry button of the Jobs table: a new job with the old one's input. No worker runs here, so it waits.
    const retry = await s.post(`/api/jobs/${failed.id}/retry`);
    expect(retry.statusCode, retry.body.slice(0, 300)).toBe(202);
    const queued = await db.job.findMany({ where: { projectId: p.id, status: 'QUEUED' } });
    expect(queued).toHaveLength(1);
    expect(queued[0]!.id).not.toBe(failed.id);
    // The render's row waits with it (KI-984): it still said FAILED, and named the failed job, until a worker took it.
    expect(await db.animationRender.findUniqueOrThrow({ where: { id: renderId } })).toMatchObject({ status: 'QUEUED', jobId: queued[0]!.id });

    const card = await s.progress(p.id);
    expect(card.waitingOn).toMatchObject({ who: 'QUEUE', code: 'QUEUED_NEXT', reason: 'Next in the queue', action: { key: 'WATCH' } });
    expect(card.activity).toMatchObject({ text: 'Next in the queue', jobType: 'ANIMATION_RENDER' });
    expect(card.health).toBe('OK');
    expect(card.step).toBe('GENERATE_VISUALS');
    expect((await s.board()).counts).toEqual({ total: 1, needsYou: 0, stuck: 0, working: 1, finished: 0 });

    // A cancelled render job, retried: the same, never "ready for the next step".
    await db.job.updateMany({ where: { projectId: p.id, status: 'QUEUED' }, data: { status: 'CANCELLED', completedAt: new Date() } });
    await db.animationRender.update({ where: { id: renderId }, data: { status: 'QUEUED', jobId: queued[0]!.id, error: null, finishedAt: null } });
    expect((await s.progress(p.id)).waitingOn).toMatchObject({ who: 'OWNER', code: 'START' });
    expect((await s.post(`/api/jobs/${queued[0]!.id}/retry`)).statusCode).toBe(202);
    expect((await s.progress(p.id)).waitingOn).toMatchObject({ who: 'QUEUE', code: 'QUEUED_NEXT' });
  });

  it('refuses a query it does not know', async () => {
    const s = await start();
    for (const query of ['?view=everything', '?limit=0', '?limit=5000', '?archived=yes']) {
      const res = await s.app.inject({ method: 'GET', url: `/api/productions${query}` });
      expect(res.statusCode, query).toBe(400);
      expect(res.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    }
  });
});

describe('GET /api/projects/:id/progress', () => {
  it('is 404 for a project that does not exist', async () => {
    const s = await start();
    for (const ref of ['no-such-film', crypto.randomUUID()]) {
      const res = await s.app.inject({ method: 'GET', url: `/api/projects/${ref}/progress` });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ error: 'NOT_FOUND' });
    }
  });

  it("is 409 for an episode's story or frame, and neither is ever a row of the board", async () => {
    const s = await start();
    const film = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    const story = (await s.post('/api/projects', { ...tulipInput, title: 'A Story of an Episode' })).json<ProjectDetailView>();
    await db.project.update({ where: { id: story.id }, data: { kind: 'EPISODE_STORY' } });
    const res = await s.app.inject({ method: 'GET', url: `/api/projects/${story.id}/progress` });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'CONFLICT', message: expect.stringContaining('part of an anthology episode') });
    expect((await s.board()).items.map((x) => x.id)).toEqual([film.id]);
  });
});

describe('GET /api/display', () => {
  it("is the owner's currency with no rate by default (nothing extra is shown), and the rate when one is set", async () => {
    expect(await (await start()).get<DisplayCurrencyView>('/api/display')).toEqual({ currency: 'AUD', rate: null });
    expect(await (await start({ DISPLAY_CURRENCY: 'nzd', DISPLAY_FX_RATE: '1.7' })).get<DisplayCurrencyView>('/api/display')).toEqual({ currency: 'NZD', rate: 1.7 });
  });
});

describe('GET /api/progress/durations', () => {
  /** A job of `type` that ran for `seconds`, seeded directly: a real run unless said otherwise. */
  const ran = (projectId: string, seconds: number, isMock = false) => {
    const completedAt = new Date(Date.now() - 3_600_000);
    return db.job.create({ data: { projectId, type: 'RESEARCH', status: 'SUCCEEDED', phaseSeq: 0, attempts: 1, isMock, startedAt: new Date(completedAt.getTime() - seconds * 1000), completedAt } });
  };

  it('is every unit as a seed, marked as a seed, when nothing real has run', async () => {
    const s = await start();
    const created = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    // A mock run measures nothing.
    await s.post(`/api/projects/${created.id}/jobs`, { type: 'RESEARCH' });
    await s.c.runner.drain();
    await ran(created.id, 5_000, true);

    const view = await s.get<ProgressDurationsView>('/api/progress/durations');
    expect(view).toMatchObject({ cachedForSec: 600, minSamples: 3, windowDays: 120, channel: null, rows: [] });
    expect(Number.isNaN(Date.parse(view.computedAt))).toBe(false);
    expect(view.units.map((u) => u.unit)).toEqual([...PROGRESS_UNITS]);
    for (const u of view.units) {
      const seedSec = PROGRESS_UNIT_DEFINITIONS[u.unit].seedSec;
      expect(u, u.unit).toMatchObject({ source: 'SEED', basis: 'SEEDED', scope: null, samples: 0, seedSec, midSec: seedSec, lowSec: Math.round(seedSec * 0.5), highSec: Math.round(seedSec * 1.5), slowSec: seedSec * 2 });
      expect(u.seedSource.length, u.unit).toBeGreaterThan(0);
    }
    expect(view.units.find((u) => u.unit === 'RESEARCH')?.measuredFrom).toBe('RESEARCH');
    expect(view.units.find((u) => u.unit === 'RENDER_GATE')?.measuredFrom).toBe('JUDGE:ANIMATION');
    expect(view.units.find((u) => u.unit === 'UPLOAD')?.measuredFrom).toBeNull();
  });

  it('shows what was measured, for the channel asked for, and the board uses the same figures', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const inChannel = (await s.post('/api/projects', tulipInput)).json<ProjectDetailView>();
    await setProjectChannel(db, inChannel.id, channelId);
    const alone = (await s.post('/api/projects', { ...tulipInput, title: 'The South Sea Bubble' })).json<ProjectDetailView>();
    for (const seconds of [100, 200, 300]) await ran(inChannel.id, seconds);
    for (const seconds of [1_000, 2_000]) await ran(alone.id, seconds);

    // The channel's own three runs.
    const forChannel = await s.get<ProgressDurationsView>(`/api/progress/durations?channel=${HISTORY_ECONOMICS_CHANNEL.slug}`);
    expect(forChannel.channel).toEqual({ id: channelId, slug: HISTORY_ECONOMICS_CHANNEL.slug, name: HISTORY_ECONOMICS_CHANNEL.name });
    expect(forChannel.units.find((u) => u.unit === 'RESEARCH')).toMatchObject({ source: 'MEASURED', basis: 'MEASURED', scope: 'CHANNEL', samples: 3, lowSec: 150, midSec: 200, highSec: 250, slowSec: 280, seedSec: 1000 });
    expect(forChannel.units.filter((u) => u.source === 'MEASURED').map((u) => u.unit)).toEqual(['RESEARCH']);
    expect((await s.get<ProgressDurationsView>(`/api/progress/durations?channel=${channelId}`)).units).toEqual(forChannel.units);

    // A film in no channel has two runs of its own: every film's five are used.
    const forNone = await s.get<ProgressDurationsView>('/api/progress/durations');
    expect(forNone.channel).toBeNull();
    expect(forNone.units.find((u) => u.unit === 'RESEARCH')).toMatchObject({ source: 'MEASURED', scope: 'KIND', samples: 5, midSec: 300 });
    expect(forNone.rows).toEqual(forChannel.rows);
    expect(forNone.rows.map((r) => [r.type, r.scope, r.channelId, r.samples])).toEqual([
      ['RESEARCH', 'CHANNEL', channelId, 3],
      ['RESEARCH', 'CHANNEL', null, 2],
      ['RESEARCH', 'KIND', null, 5],
      ['RESEARCH', 'TYPE', null, 5],
    ]);

    // Kept ten minutes: a run that finishes now is not in the figures yet.
    await ran(alone.id, 3_000);
    const again = await s.get<ProgressDurationsView>('/api/progress/durations');
    expect(again.computedAt).toBe(forNone.computedAt);
    expect(again.rows).toEqual(forNone.rows);

    // The board estimates with the same figures: research is expected to take 200 s in the channel, 300 s outside it.
    const board = await s.board();
    const left = (id: string) => board.items.find((x) => x.id === id)!.timing.left!;
    expect(left(inChannel.id).basis).toBe('MIXED');
    expect(left(alone.id).midSec - left(inChannel.id).midSec).toBe(100);
    expect((await s.progress(inChannel.id)).timing.left).toEqual(left(inChannel.id));
  });

  it('is 404 for a channel that does not exist, and refuses an empty one', async () => {
    const s = await start();
    const missing = await s.app.inject({ method: 'GET', url: '/api/progress/durations?channel=no-such-channel' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: 'NOT_FOUND' });
    expect((await s.app.inject({ method: 'GET', url: '/api/progress/durations?channel=' })).statusCode).toBe(400);
  });
});
