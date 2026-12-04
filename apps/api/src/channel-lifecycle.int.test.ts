import { HIDDEN_ARCHIVED_HEADER, HIDDEN_INTERNAL_HEADER, HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide, type ChannelView, type IdeaView, type InboxView } from '@docengine/core';
import { seedAnimationLibrary, setChannelStatus, setProjectChannel } from '@docengine/animation';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, nudgeAfterJob, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The channel lifecycle on the production wiring (dashboard package S2): a
 * channel is paused, resumed, archived and brought back through the API;
 * each thing a paused channel refuses, and what it still allows; what
 * refuses an archive; what an archived channel refuses on top; the lists and
 * the inbox; the seed; and that archiving then bringing back leaves every
 * row of the channel as it was.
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
  const ai = new FakeStudioAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, ai, app, call };
}
type Studio = Awaited<ReturnType<typeof start>>;
type Reply = Awaited<ReturnType<Studio['call']>>;

const H = HISTORY_ECONOMICS_CHANNEL.slug;
const NAME = HISTORY_ECONOMICS_CHANNEL.name;
const message = (res: Reply) => res.json<{ message: string }>().message;
const paused = (words: string) => `${NAME} is paused: resume it to ${words}.`;
const archived = (words: string) => `${NAME} is archived: bring it back to ${words}.`;
const WORK = 'start, approve, retry or rewind work on its films';

/** Asserts a 409 with exactly this sentence. */
function refused(res: Reply, sentence: string) {
  expect(res.statusCode, res.body).toBe(409);
  expect(message(res)).toBe(sentence);
}

const setStatus = (s: Studio, ref: string, body: Record<string, unknown>) => s.call('PUT', `/api/channels/${ref}/status`, body);

/** A film of the history channel (pinned to its guide), at IDEA. */
async function film(s: Studio, channelId: string, title = 'Tulip Mania') {
  const p = await s.c.projects.createProject({ ...tulipInput, title, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await setProjectChannel(db, p.id, channelId);
  return p.id;
}

/** A film of the channel with an approved storyboard, a finished render and its package (STORYBOARD_APPROVED). */
async function finishedFilm(s: Studio, channelId: string, title = 'A finished film') {
  const id = await film(s, channelId, title);
  await db.project.update({ where: { id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  const script = await db.script.create({ data: { projectId: id, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId: id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  const asset = await db.mediaAsset.create({ data: { projectId: id, kind: 'RENDER', storageKey: `test/${id}.mp4`, mimeType: 'video/mp4', durationMs: 240_000 } });
  const render = await db.animationRender.create({
    data: { projectId: id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: asset.id, report: { durationMs: 4000, checks: [{ name: 'probe', ok: true, detail: '320×180, 4.00 s' }], costs: { spentUsd: 0.03, ceilingUsd: 3 } }, maxCostUsd: 3, costUsd: 0.03, checksPassed: true, finishedAt: new Date() },
  });
  return { id, renderId: render.id, boardId: board.id };
}

/** Three ideas pitched for the channel (the scripted Ideas agent's default batch). */
async function pitched(s: Studio, ref = H): Promise<IdeaView[]> {
  expect((await s.call('POST', `/api/channels/${ref}/ideas/generate`, { count: 3 })).statusCode).toBe(202);
  await s.c.ideas.settled();
  return (await s.call('GET', `/api/ideas?channel=${ref}&status=PITCHED`)).json<IdeaView[]>();
}

/** A second channel, made through the API. */
async function secondChannel(s: Studio, slug = 'say-what', name = 'Say What?') {
  const profile = { ...HISTORY_ECONOMICS_PROFILE, identity: { ...HISTORY_ECONOMICS_PROFILE.identity, descriptor: 'quick-fire illustrated story channel', tagline: 'Say what?!', audience: 'curious adults' } };
  const res = await s.call('POST', '/api/channels', { slug, name, niche: 'Strange true stories', guide: { ...historyEconomicsGuide('2026-12-01T00:00:00.000Z'), profile } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ channelId: string }>().channelId;
}

describe('PUT /api/channels/:ref/status', () => {
  it('pauses and resumes: recorded with who, when and why, and the level goes to L0 and stays there until it is raised', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    expect((await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L1' })).statusCode).toBe(200);

    const before = (await s.call('GET', `/api/channels/${H}`)).json<ChannelView>();
    expect(before).toMatchObject({ id: channelId, slug: H, status: 'ACTIVE', internal: false, autonomyLevel: 'L1', guideVersion: 1, foldedInto: null, lastChange: null, changes: [], archiveBlockers: [] });

    const res = await setStatus(s, H, { status: 'PAUSED', reason: 'on holiday until March' });
    expect(res.statusCode, res.body).toBe(200);
    const view = res.json<ChannelView>();
    expect(view).toMatchObject({ status: 'PAUSED', autonomyLevel: 'L0', lastChange: { from: 'ACTIVE', to: 'PAUSED', fromLevel: 'L1', actor: 'dashboard', reason: 'on holiday until March' } });
    expect(Date.now() - new Date(view.lastChange!.at).getTime()).toBeLessThan(60_000);
    // One channel, by slug or id, whatever its status.
    expect((await s.call('GET', `/api/channels/${channelId}`)).json<ChannelView>()).toMatchObject({ status: 'PAUSED', changes: [{ to: 'PAUSED' }] });

    // The same status again changes and records nothing.
    expect((await setStatus(s, H, { status: 'PAUSED', reason: 'again' })).json<ChannelView>().changes).toHaveLength(1);

    // A paused channel stays at L0: no level above it is taken (L0, and the voice, still are).
    refused(await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L1' }), paused('raise its autonomy level'));
    expect((await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L0' })).statusCode).toBe(200);

    // Resumed: ACTIVE at L0. The owner raises the level on purpose.
    const resumed = (await setStatus(s, channelId, { status: 'ACTIVE' })).json<ChannelView>();
    expect(resumed).toMatchObject({ status: 'ACTIVE', autonomyLevel: 'L0', lastChange: { from: 'PAUSED', to: 'ACTIVE', fromLevel: 'L0', reason: null } });
    expect(resumed.changes.map((c) => c.to)).toEqual(['ACTIVE', 'PAUSED']);
    expect((await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    expect(await db.channelStatusChange.count({ where: { channelId } })).toBe(2);
  });

  it('refuses a status it does not know, a fold named without an archive, and a channel that does not exist', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    expect((await setStatus(s, H, { status: 'DELETED' })).statusCode).toBe(400);
    expect((await setStatus(s, H, { status: 'PAUSED', foldedInto: 'say-what' })).statusCode).toBe(400);
    expect((await setStatus(s, H, { status: 'PAUSED', internal: true })).statusCode).toBe(400);
    expect((await setStatus(s, 'no-such-channel', { status: 'PAUSED' })).statusCode).toBe(404);
    expect((await s.call('GET', '/api/channels/no-such-channel')).statusCode).toBe(404);
    expect(await db.channelStatusChange.count()).toBe(0);
  });
});

describe('a paused channel', () => {
  it('refuses each thing that starts work, in one sentence, and starts nothing', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const ideas = await pitched(s);
    // A film at the research gate with its job done, a film whose job failed, a film not started, a finished film.
    const atGate = await film(s, channelId, 'At the research gate');
    await s.c.projects.enqueueJob(atGate, { type: 'RESEARCH' }, 'test');
    await s.c.runner.drain();
    const failedFilm = await film(s, channelId, 'Its job failed');
    const failedJob = await s.c.projects.enqueueJob(failedFilm, { type: 'RESEARCH' }, 'test');
    await db.job.update({ where: { id: failedJob.id }, data: { status: 'FAILED', error: 'the vendor timed out', completedAt: new Date() } });
    await db.project.update({ where: { id: failedFilm }, data: { status: 'FAILED', failedFromStatus: 'RESEARCHING' } });
    const fresh = await film(s, channelId, 'Not started');
    const done = await finishedFilm(s, channelId);
    const outside = await s.c.projects.createProject({ ...tulipInput, title: 'In no channel' }, 'test');
    await db.channelConnection.create({ data: { channelId, provider: 'youtube', externalChannelId: 'UC1', externalTitle: 'History', refreshTokenEnc: 'sealed', scopes: 'upload' } });

    // Pause has no preconditions: a connected account and work that is waiting do not refuse it.
    expect((await setStatus(s, H, { status: 'PAUSED', reason: 'brake' })).statusCode).toBe(200);
    const count = async () => ({ jobs: await db.job.count(), calls: await db.providerCall.count(), projects: await db.project.count(), approvals: await db.approval.count(), judgements: await db.judgement.count(), publications: await db.publication.count(), packages: await db.videoPackage.count() });
    const was = await count();

    // An ideas batch; approving an idea.
    refused(await s.call('POST', `/api/channels/${H}/ideas/generate`, { count: 3 }), paused('ask for new ideas'));
    refused(await s.call('POST', `/api/ideas/${ideas[0]!.id}/decision`, { decision: 'APPROVE' }), paused('approve this idea (you can still deny it)'));
    // A project being put in it: one moved in, and one made for it.
    refused(await s.call('PUT', `/api/projects/${outside.id}/channel`, { channel: H }), paused('put a project in it'));
    refused(await s.call('POST', '/api/projects', { ...tulipInput, title: 'Made for a paused channel', channel: H }), paused('put a project in it'));
    // A level above L0.
    refused(await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L1' }), paused('raise its autonomy level'));
    // A stage started, approved onward, retried or rewound by a person.
    refused(await s.call('POST', `/api/projects/${fresh}/jobs`, { type: 'RESEARCH' }), paused(WORK));
    refused(await s.call('POST', `/api/projects/${atGate}/approvals`, { gate: 'RESEARCH', decision: 'APPROVED' }), paused(WORK));
    refused(await s.call('POST', `/api/jobs/${failedJob.id}/retry`), paused(WORK));
    refused(await s.call('POST', `/api/projects/${atGate}/rewind`, { to: 'IDEA', reason: 'start again' }), paused(WORK));
    // Cast generation: an animated render is the only thing that paints cast, and its one door is this request.
    await expect(s.c.projects.animationRenderJob(done.id, 'dashboard', 'a render', async () => ({ input: {} }))).rejects.toThrow(paused(WORK));
    // By the Autopilot: a person's nudge is refused, and on its own it does nothing (the channel is at L0).
    refused(await s.call('POST', `/api/projects/${atGate}/autopilot/run`), paused(WORK));
    await s.c.autopilot.advance(atGate, 'nudge');
    await s.c.autopilot.settled();
    // The paid calls that pass no project lock: a package, the Judge, a video approved for publishing.
    refused(await s.call('POST', `/api/projects/${done.id}/package`), paused('package its videos'));
    refused(await s.call('POST', `/api/projects/${atGate}/judge`, {}), paused('ask the Judge about its films'));
    refused(await s.call('POST', `/api/animation/renders/${done.renderId}/judge`), paused('ask the Judge about its films'));
    refused(await s.call('POST', `/api/projects/${done.id}/publish`, {}), paused('publish its videos'));

    expect(await count()).toEqual(was);
    expect(await db.project.findUniqueOrThrow({ where: { id: atGate } })).toMatchObject({ status: 'RESEARCH_REVIEW' });
    expect(await db.channelIdea.count({ where: { status: 'PITCHED' } })).toBe(3);
    expect(await db.project.findUniqueOrThrow({ where: { id: outside.id } })).toMatchObject({ channelId: null });
  });

  it('still allows reading, guide and rule edits, the sign-in, denying an idea and rejecting at a gate', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const ideas = await pitched(s);
    const atGate = await film(s, channelId, 'At the research gate');
    await s.c.projects.enqueueJob(atGate, { type: 'RESEARCH' }, 'test');
    await s.c.runner.drain();
    const done = await finishedFilm(s, channelId);
    expect((await setStatus(s, H, { status: 'PAUSED' })).statusCode).toBe(200);

    // Reading: the channel is in the list and the inbox, its films and guide open.
    const list = await s.call('GET', '/api/channels');
    expect(list.json<{ slug: string; status: string }[]>()).toEqual([expect.objectContaining({ slug: H, status: 'PAUSED' })]);
    expect(list.headers[HIDDEN_ARCHIVED_HEADER]).toBe('0');
    const inbox = (await s.call('GET', '/api/inbox')).json<InboxView>();
    expect(inbox.ideas).toHaveLength(3);
    expect(inbox.videos.map((v) => v.projectId)).toEqual([done.id]);
    expect((await s.call('GET', `/api/projects/${atGate}`)).statusCode).toBe(200);
    expect((await s.call('GET', `/api/channels/${H}/guide`)).statusCode).toBe(200);
    expect((await s.call('GET', `/api/channels/${H}/cast`)).statusCode).toBe(200);

    // Guide and rule edits make new guide versions.
    expect((await s.call('POST', `/api/channels/${H}/guide/rules`, { area: 'writing', text: 'Name the year in the first line.' })).statusCode).toBe(201);
    expect((await s.call('PUT', `/api/channels/${H}/guide/script-style`, { style: 'ANIMATED_EXPLAINER' })).statusCode).toBe(200);
    expect((await s.call('PUT', `/api/channels/${H}/profile`, { profile: { ...HISTORY_ECONOMICS_PROFILE, identity: { ...HISTORY_ECONOMICS_PROFILE.identity, tagline: 'Money has a history.' } } })).statusCode).toBe(200);
    expect((await s.call('GET', `/api/channels/${H}`)).json<ChannelView>().guideVersion).toBeGreaterThan(1);
    // The publishing sign-in is not refused by the pause (this server has no client configured, which is what it says).
    const signIn = await s.call('GET', `/api/channels/${H}/youtube/connect`);
    expect(signIn.body).not.toMatch(/is paused/);
    expect(signIn.body).toMatch(/Publishing is not set up/);
    expect((await s.call('PUT', `/api/channels/${H}/length`, { targetMinutesMin: 9, targetMinutesMax: 11 })).statusCode).toBe(200);

    // Denying an idea, and rejecting at a gate.
    expect((await s.call('POST', `/api/ideas/${ideas[0]!.id}/decision`, { decision: 'DENY', reason: 'not for us' })).json<IdeaView>()).toMatchObject({ status: 'DENIED', reason: 'not for us' });
    expect((await s.call('POST', `/api/projects/${atGate}/approvals`, { gate: 'RESEARCH', decision: 'REJECTED', notes: 'thin sources' })).statusCode).toBe(201);
    expect(await db.job.count({ where: { status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);
  });

  it('holds an upload that has not started, and lets it go once the channel is active again', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const done = await finishedFilm(s, channelId);
    const publication = await db.publication.create({ data: { projectId: done.id, channelId, renderId: done.renderId, title: 'The Tulip Crash', approvedBy: 'owner', notBefore: new Date(Date.now() - 1000) } });
    await setChannelStatus(db, H, { status: 'PAUSED' }, 'owner');
    await s.c.publisher.tick();
    await s.c.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: publication.id } })).toMatchObject({ status: 'SCHEDULED', attempts: 0 });
    // Resumed: the publisher takes it (and fails it here: this server has no publishing client).
    await setChannelStatus(db, H, { status: 'ACTIVE' }, 'owner');
    await s.c.publisher.tick();
    await s.c.publisher.settled();
    expect((await db.publication.findUniqueOrThrow({ where: { id: publication.id } })).attempts).toBe(1);

    // The same for an archived film of an active channel (a row that is in the table however it got there): its upload waits.
    const other = await finishedFilm(s, channelId, 'An archived film');
    const held = await db.publication.create({ data: { projectId: other.id, channelId, renderId: other.renderId, title: 'The Bubble', approvedBy: 'owner', notBefore: new Date(Date.now() - 1000) } });
    await db.project.update({ where: { id: other.id }, data: { archivedAt: new Date() } });
    for (let i = 0; i < 2; i++) {
      await s.c.publisher.tick();
      await s.c.publisher.settled();
    }
    expect(await db.publication.findUniqueOrThrow({ where: { id: held.id } })).toMatchObject({ status: 'SCHEDULED', attempts: 0 });
    await db.project.update({ where: { id: other.id }, data: { archivedAt: null } });
    await s.c.publisher.tick();
    await s.c.publisher.settled();
    expect((await db.publication.findUniqueOrThrow({ where: { id: held.id } })).attempts).toBe(1);
  });

  it("gets no Judge's advice on its own when a render that was running finishes; an active channel does", async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const done = await finishedFilm(s, channelId);
    const settled = { projectId: done.id, type: 'ANIMATION_RENDER', status: 'SUCCEEDED' };
    await setChannelStatus(db, H, { status: 'PAUSED' }, 'owner');
    await nudgeAfterJob(db, s.c.autopilot)(settled);
    await s.c.autopilot.settled();
    expect(await db.judgement.count({ where: { projectId: done.id } })).toBe(0);
    expect(await db.providerCall.count()).toBe(0);

    await setChannelStatus(db, H, { status: 'ACTIVE' }, 'owner');
    await nudgeAfterJob(db, s.c.autopilot)(settled);
    await s.c.autopilot.settled();
    expect(await db.judgement.findMany({ where: { projectId: done.id } })).toEqual([expect.objectContaining({ gate: 'ANIMATION', advisory: true, artifactId: done.renderId })]);
  });
});

describe('archiving a channel', () => {
  it('is refused while something is still under way, each reason in plain words; a pause is not', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const guide = await db.channelStyleGuide.findFirstOrThrow({ where: { channelId } });
    const done = await finishedFilm(s, channelId);
    const fresh = await film(s, channelId, 'Queued');

    const batch = await db.ideaBatch.create({ data: { channelId, requested: 3, requestedBy: 'owner' } });
    const job = await s.c.projects.enqueueJob(fresh, { type: 'RESEARCH' }, 'test');
    const publication = await db.publication.create({ data: { projectId: done.id, channelId, renderId: done.renderId, title: 'The Tulip Crash', approvedBy: 'owner', status: 'WAITING', notBefore: new Date(Date.now() + 3_600_000) } });
    const frame = await s.c.projects.createProject({ ...tulipInput, title: 'An episode frame' }, 'test');
    const episode = await db.episode.create({ data: { channelId, channelGuideId: guide.id, frameProjectId: frame.id, storyCapUsd: 1, episodeCapUsd: 5, createdBy: 'test' } });
    await db.channelConnection.create({ data: { channelId, provider: 'youtube', externalChannelId: 'UC1', externalTitle: 'History on YouTube', refreshTokenEnc: 'sealed', scopes: 'upload' } });

    const blockers = [
      'Its Ideas agent is still working on a batch.',
      '1 job on its films is queued or running.',
      '1 video is approved for publishing and not uploaded yet.',
      '1 episode is still open.',
      'A publishing account is connected (History on YouTube): disconnect it first.',
    ];
    refused(await setStatus(s, H, { status: 'ARCHIVED', reason: 'folded into Say What?' }), `${NAME} cannot be archived yet. ${blockers.join(' ')}`);
    expect((await s.call('GET', `/api/channels/${H}`)).json<ChannelView>()).toMatchObject({ status: 'ACTIVE', archiveBlockers: blockers, changes: [] });

    // The brake has no preconditions; the archive is still refused from PAUSED, for the same reasons.
    expect((await setStatus(s, H, { status: 'PAUSED' })).statusCode).toBe(200);
    expect((await setStatus(s, H, { status: 'ARCHIVED' })).statusCode).toBe(409);

    // Each one dealt with, one at a time: the last one left is still said.
    await db.ideaBatch.update({ where: { id: batch.id }, data: { createdAt: new Date(Date.now() - 16 * 60_000) } }); // stopped under a restart: it holds nothing
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED' } });
    await db.publication.update({ where: { id: publication.id }, data: { status: 'PUBLISHED' } });
    await db.episode.update({ where: { id: episode.id }, data: { status: 'CANCELLED' } });
    refused(await setStatus(s, H, { status: 'ARCHIVED' }), `${NAME} cannot be archived yet. ${blockers[4]}`);
    expect((await s.call('DELETE', `/api/channels/${H}/connection`)).statusCode).toBeLessThan(300);

    const res = await setStatus(s, H, { status: 'ARCHIVED', reason: 'folded into Say What?' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<ChannelView>()).toMatchObject({ status: 'ARCHIVED', autonomyLevel: 'L0', archiveBlockers: [], lastChange: { from: 'PAUSED', to: 'ARCHIVED', reason: 'folded into Say What?' } });
  });

  it('refuses what a paused channel refuses, and a new guide version and a publishing sign-in on top', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const ideas = await pitched(s);
    const fresh = await film(s, channelId, 'Not started');
    const note = await db.reviewNote.create({ data: { channelId, targetKind: 'other', targetRef: 'a note', text: 'Too many captions.', author: 'owner' } });
    expect((await setStatus(s, H, { status: 'ARCHIVED', reason: 'folded' })).statusCode).toBe(200);
    const versions = await db.channelStyleGuide.count({ where: { channelId } });

    // What PAUSED means.
    refused(await s.call('POST', `/api/channels/${H}/ideas/generate`, {}), archived('ask for new ideas'));
    refused(await s.call('POST', `/api/ideas/${ideas[0]!.id}/decision`, { decision: 'APPROVE' }), archived('approve this idea (you can still deny it)'));
    refused(await s.call('POST', `/api/projects/${fresh}/jobs`, { type: 'RESEARCH' }), archived(WORK));
    refused(await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L1' }), archived('raise its autonomy level'));
    refused(await s.call('POST', '/api/projects', { ...tulipInput, title: 'Made for an archived channel', channel: H }), archived('put a project in it'));
    // Plus: its guide is frozen, and no account is connected to it.
    refused(await s.call('POST', `/api/channels/${H}/guide/rules`, { area: 'writing', text: 'Name the year in the first line.' }), archived('change its guide'));
    refused(await s.call('PUT', `/api/channels/${H}/guide/script-style`, { style: 'ANIMATED_EXPLAINER' }), archived('change its guide'));
    refused(await s.call('PUT', `/api/channels/${H}/profile`, { profile: { ...HISTORY_ECONOMICS_PROFILE, identity: { ...HISTORY_ECONOMICS_PROFILE.identity, tagline: 'Money has a history.' } } }), archived('change its guide'));
    refused(await s.call('POST', `/api/review-notes/${note.id}/rule`, { area: 'captions' }), archived('change its guide'));
    refused(await s.call('GET', `/api/channels/${H}/youtube/connect`), archived('connect a publishing account'));
    expect(await db.channelStyleGuide.count({ where: { channelId } })).toBe(versions);
    expect(await db.reviewNote.findUniqueOrThrow({ where: { id: note.id } })).toMatchObject({ status: 'OPEN' });
    // Still: reading it, and denying.
    expect((await s.call('GET', `/api/channels/${H}/guide`)).statusCode).toBe(200);
    expect((await s.call('POST', `/api/ideas/${ideas[0]!.id}/decision`, { decision: 'DENY' })).json<IdeaView>().status).toBe('DENIED');
  });

  it('leaves it out of the default list and the inbox, and counts what the list left out', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    await secondChannel(s);
    await pitched(s);
    const done = await finishedFilm(s, channelId);
    const loose = await s.c.projects.createProject({ ...tulipInput, title: 'In no channel' }, 'test');
    await db.animationRender.create({ data: { projectId: loose.id, storyboardId: done.boardId, storyboardVersion: 1, status: 'SUCCEEDED', maxCostUsd: 3, checksPassed: true } });
    await db.project.update({ where: { id: loose.id }, data: { status: 'STORYBOARD_APPROVED' } });

    const slugs = async (query = '') => {
      const res = await s.call('GET', `/api/channels${query}`);
      return { slugs: res.json<{ slug: string }[]>().map((c) => c.slug), archived: res.headers[HIDDEN_ARCHIVED_HEADER], internal: res.headers[HIDDEN_INTERNAL_HEADER] };
    };
    expect(await slugs()).toEqual({ slugs: [H, 'say-what'], archived: '0', internal: '0' });
    const inboxBefore = (await s.call('GET', '/api/inbox')).json<InboxView>();
    expect(inboxBefore.ideas).toHaveLength(3);
    expect(inboxBefore.batches).toHaveLength(1);
    expect(inboxBefore.videos.map((v) => v.projectId).sort()).toEqual([done.id, loose.id].sort());

    expect((await setStatus(s, H, { status: 'ARCHIVED', reason: 'folded', foldedInto: 'say-what' })).json<ChannelView>()).toMatchObject({ status: 'ARCHIVED', foldedInto: { slug: 'say-what', name: 'Say What?' } });

    expect(await slugs()).toEqual({ slugs: ['say-what'], archived: '1', internal: '0' });
    expect(await slugs('?include=archived')).toEqual({ slugs: [H, 'say-what'], archived: '0', internal: '0' });
    expect(await slugs('?include=archived,internal')).toEqual({ slugs: [H, 'say-what'], archived: '0', internal: '0' });
    expect((await s.call('GET', '/api/channels?include=deleted')).statusCode).toBe(400);
    // One channel is still read by its ref, whatever its status.
    expect((await s.call('GET', `/api/channels/${H}`)).json<ChannelView>()).toMatchObject({ status: 'ARCHIVED' });

    // The inbox: its ideas, its batches and its finished video are gone; a film in no channel stays.
    const inbox = (await s.call('GET', '/api/inbox')).json<InboxView>();
    expect(inbox.ideas).toEqual([]);
    expect(inbox.batches).toEqual([]);
    expect(inbox.videos.map((v) => v.projectId)).toEqual([loose.id]);
    // Its ideas are still there to read, by their channel.
    expect((await s.call('GET', `/api/ideas?channel=${H}&status=PITCHED`)).json<IdeaView[]>()).toHaveLength(3);
  });

  it('names the channel it was folded into: an open channel of the owner, not itself', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    await secondChannel(s);
    await secondChannel(s, 'third', 'Third');
    refused(await setStatus(s, H, { status: 'ARCHIVED', foldedInto: H }), `${NAME} cannot be folded into itself`);
    expect((await setStatus(s, H, { status: 'ARCHIVED', foldedInto: 'no-such-channel' })).statusCode).toBe(404);
    expect((await setStatus(s, 'third', { status: 'ARCHIVED' })).statusCode).toBe(200);
    refused(await setStatus(s, H, { status: 'ARCHIVED', foldedInto: 'third' }), `${NAME} cannot be folded into Third: it is archived`);
    expect((await s.call('GET', `/api/channels/${H}`)).json<ChannelView>()).toMatchObject({ status: 'ACTIVE', foldedInto: null });
  });

  it('then bringing it back leaves every row as it was (the level at L0, and the two changes recorded)', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const target = await secondChannel(s);
    await pitched(s);
    const atGate = await film(s, channelId, 'At the research gate');
    await s.c.projects.enqueueJob(atGate, { type: 'RESEARCH' }, 'test');
    await s.c.runner.drain();
    await finishedFilm(s, channelId);
    expect((await s.call('POST', `/api/channels/${H}/guide/rules`, { area: 'writing', text: 'Name the year in the first line.' })).statusCode).toBe(201);
    await db.reviewNote.create({ data: { channelId, targetKind: 'other', targetRef: 'a note', text: 'Too many captions.', author: 'owner' } });
    expect((await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    await s.c.autopilot.settled();

    const rows = async () => ({
      channel: (({ updatedAt: _u, autonomyLevel: _l, ...rest }) => rest)(await db.channel.findUniqueOrThrow({ where: { id: channelId } })),
      guides: await db.channelStyleGuide.findMany({ where: { channelId }, orderBy: { version: 'asc' } }),
      ideas: await db.channelIdea.findMany({ where: { channelId }, orderBy: { id: 'asc' } }),
      batches: await db.ideaBatch.findMany({ where: { channelId }, orderBy: { id: 'asc' } }),
      projects: await db.project.findMany({ where: { channelId }, orderBy: { id: 'asc' } }),
      jobs: await db.job.findMany({ where: { project: { channelId } }, orderBy: { id: 'asc' } }),
      events: await db.projectEvent.findMany({ where: { project: { channelId } }, orderBy: { id: 'asc' } }),
      renders: await db.animationRender.findMany({ where: { project: { channelId } }, orderBy: { id: 'asc' } }),
      notes: await db.reviewNote.findMany({ where: { channelId }, orderBy: { id: 'asc' } }),
      assets: await db.mediaAsset.findMany({ orderBy: { id: 'asc' } }),
      judgements: await db.judgement.count(),
      calls: await db.providerCall.count(),
    });
    const before = await rows();
    expect(before.ideas).toHaveLength(3);
    expect(before.projects).toHaveLength(2);

    expect((await setStatus(s, H, { status: 'ARCHIVED', reason: 'folded into Say What?', foldedInto: 'say-what' })).statusCode).toBe(200);
    expect(await db.channel.findUniqueOrThrow({ where: { id: channelId } })).toMatchObject({ status: 'ARCHIVED', autonomyLevel: 'L0', foldedIntoId: target });
    const back = await setStatus(s, H, { status: 'ACTIVE', reason: 'not yet' });
    expect(back.json<ChannelView>()).toMatchObject({ status: 'ACTIVE', autonomyLevel: 'L0', foldedInto: null, lastChange: { from: 'ARCHIVED', to: 'ACTIVE', reason: 'not yet' } });
    await s.c.autopilot.settled();

    expect(await rows()).toEqual(before);
    // What changed, and only this: the level (the owner raises it on purpose), and the record of the two changes.
    expect((await db.channel.findUniqueOrThrow({ where: { id: channelId } })).autonomyLevel).toBe('L0');
    expect(await db.channelStatusChange.findMany({ where: { channelId }, orderBy: { id: 'asc' } })).toMatchObject([
      { fromStatus: 'ACTIVE', toStatus: 'ARCHIVED', fromLevel: 'L1', actor: 'dashboard', reason: 'folded into Say What?', foldedIntoId: target },
      { fromStatus: 'ARCHIVED', toStatus: 'ACTIVE', fromLevel: 'L0', actor: 'dashboard', reason: 'not yet', foldedIntoId: null },
    ]);
    // And it works again: a rule is a new guide version, a film starts.
    expect((await s.call('POST', `/api/channels/${H}/guide/rules`, { area: 'pacing', text: 'One idea per scene.' })).statusCode).toBe(201);
    expect((await s.call('POST', `/api/projects/${atGate}/approvals`, { gate: 'RESEARCH', decision: 'APPROVED' })).statusCode).toBe(201);
  });
});

describe('the seed', () => {
  it('leaves an archived channel completely alone: no rule, no anchor, no new guide version', async () => {
    const storage = createProviders(ALL_MOCK).storage;
    // A fresh database: the channel is made, ACTIVE, at guide v1.
    const first = await seedAnimationLibrary(db);
    expect(first).toEqual({ channelId: first.channelId, created: true, anchorsSet: false });
    expect(await db.channel.findUniqueOrThrow({ where: { id: first.channelId } })).toMatchObject({ status: 'ACTIVE', internal: false, autonomyLevel: 'L0' });
    await setChannelStatus(db, H, { status: 'ARCHIVED', reason: 'folded' }, 'owner');

    // With storage the seed would add the quality rules and import the anchors: a new guide version each.
    expect(await seedAnimationLibrary(db, storage)).toEqual({ channelId: first.channelId, created: false, anchorsSet: false, archived: true });
    expect(await db.channelStyleGuide.count({ where: { channelId: first.channelId } })).toBe(1);
    expect(await db.mediaAsset.count()).toBe(0);
    expect((await db.channel.findUniqueOrThrow({ where: { id: first.channelId } })).status).toBe('ARCHIVED');

    // Brought back, the seed completes it as it always did.
    await setChannelStatus(db, H, { status: 'ACTIVE' }, 'owner');
    expect(await seedAnimationLibrary(db, storage)).toEqual({ channelId: first.channelId, created: false, anchorsSet: true });
    expect(await db.channelStyleGuide.count({ where: { channelId: first.channelId } })).toBeGreaterThan(1);
    expect(await db.mediaAsset.count()).toBe(2);
  });
});
