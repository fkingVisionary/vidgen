import { HIDDEN_ARCHIVED_HEADER, HISTORY_ECONOMICS_CHANNEL, type InboxView, type ProjectDetailView, type ProjectSummaryView } from '@docengine/core';
import { seedAnimationLibrary, setChannelStatus, setProjectChannel } from '@docengine/animation';
import { FakeStudioAI } from '@docengine/judge/testing';
import { filmArchiveBlockers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Archiving a film through the API (dashboard package S2, the audit's F3):
 * the two routes with who and why, the project list and the inbox without
 * archived films, the summary's new fields, and the paid paths that pass no
 * project lock (a package, the Judge, a video approved for publishing).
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
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, ai, app, call };
}
type Studio = Awaited<ReturnType<typeof start>>;
type Reply = Awaited<ReturnType<Studio['call']>>;

const H = HISTORY_ECONOMICS_CHANNEL.slug;
function refused(res: Reply, sentence: string) {
  expect(res.statusCode, res.body).toBe(409);
  expect(res.json<{ message: string }>().message).toBe(sentence);
}

/**
 * A film of the history channel with a finished render (STORYBOARD_APPROVED). Its script and storyboard are bare rows,
 * enough for the render to hang on: the project's detail cannot be built from them, so the tests archive such a film
 * through the service the routes call (the routes themselves are driven on a film with nothing but its research).
 */
async function finishedFilm(s: Studio, channelId: string, title: string) {
  const p = await s.c.projects.createProject({ ...tulipInput, title, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await setProjectChannel(db, p.id, channelId);
  await db.project.update({ where: { id: p.id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  const asset = await db.mediaAsset.create({ data: { projectId: p.id, kind: 'RENDER', storageKey: `test/${p.id}.mp4`, mimeType: 'video/mp4', durationMs: 240_000 } });
  const render = await db.animationRender.create({
    data: { projectId: p.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: asset.id, report: { durationMs: 4000, checks: [{ name: 'probe', ok: true, detail: '320×180, 4.00 s' }], costs: { spentUsd: 0.03, ceilingUsd: 3 } }, maxCostUsd: 3, costUsd: 0.03, checksPassed: true, finishedAt: new Date() },
  });
  return { id: p.id, renderId: render.id };
}

describe('POST /api/projects/:id/archive and /unarchive', () => {
  it('archive a film with who and why, leave it out of the list and the inbox, and bring it back as it was', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const film = await s.c.projects.createProject({ ...tulipInput, title: 'Tulip Mania' }, 'test');
    await setProjectChannel(db, film.id, channelId);
    const other = await finishedFilm(s, channelId, 'The South Sea Bubble');
    const done = await finishedFilm(s, channelId, 'The Mississippi Company');
    const loose = await s.c.projects.createProject({ ...tulipInput, title: 'In no channel' }, 'test');

    // The summary names the channel, the kind and the archive.
    const list = async (query = '') => {
      const res = await s.call('GET', `/api/projects${query}`);
      return { projects: res.json<ProjectSummaryView[]>(), hidden: res.headers[HIDDEN_ARCHIVED_HEADER] };
    };
    const inboxVideos = async () => (await s.call('GET', '/api/inbox')).json<InboxView>().videos.map((v) => v.projectId).sort();
    const before = await list();
    expect(before.hidden).toBe('0');
    expect(before.projects.map((p) => p.title).sort()).toEqual(['In no channel', 'The Mississippi Company', 'The South Sea Bubble', 'Tulip Mania']);
    expect(before.projects.find((p) => p.id === film.id)).toMatchObject({ kind: 'FILM', archivedAt: null, channel: { id: channelId, slug: H, name: 'History & Economics', status: 'ACTIVE' } });
    expect(before.projects.find((p) => p.id === loose.id)).toMatchObject({ kind: 'FILM', archivedAt: null, channel: null });
    expect(await inboxVideos()).toEqual([other.id, done.id].sort());

    // A reason is asked for.
    expect((await s.call('POST', `/api/projects/${film.id}/archive`, {})).statusCode).toBe(400);
    expect((await s.call('POST', `/api/projects/${film.id}/archive`, { reason: '' })).statusCode).toBe(400);
    expect((await s.call('POST', '/api/projects/no-such-film/archive', { reason: 'x' })).statusCode).toBe(404);

    const res = await s.call('POST', `/api/projects/${film.id}/archive`, { reason: 'made under the old channel' });
    expect(res.statusCode, res.body).toBe(200);
    const detail = res.json<ProjectDetailView>();
    expect(detail).toMatchObject({ id: film.id, status: 'IDEA', kind: 'FILM', channel: { slug: H } });
    expect(detail.archivedAt).not.toBeNull();
    expect(detail.events[0]).toMatchObject({ type: 'PROJECT_ARCHIVED', message: 'Archived by dashboard: made under the old channel' });
    // Archived a second time: the same answer, and no second event.
    expect((await s.call('POST', `/api/projects/${film.id}/archive`, { reason: 'again' })).json<ProjectDetailView>().archivedAt).toBe(detail.archivedAt);
    expect(await db.projectEvent.count({ where: { projectId: film.id, type: 'PROJECT_ARCHIVED' } })).toBe(1);

    // Left out by default, with a count; returned when asked for.
    const after = await list();
    expect(after.hidden).toBe('1');
    expect(after.projects.map((p) => p.title).sort()).toEqual(['In no channel', 'The Mississippi Company', 'The South Sea Bubble']);
    const all = await list('?include=archived');
    expect(all.hidden).toBe('0');
    expect(all.projects.find((p) => p.id === film.id)!.archivedAt).toBe(detail.archivedAt);
    expect((await list('?include=archived&include=archived')).hidden).toBe('0');
    expect((await s.call('GET', '/api/projects?include=deleted')).statusCode).toBe(400);
    // Still read by its id, with everything it has.
    expect((await s.call('GET', `/api/projects/${film.id}`)).json<ProjectDetailView>().archivedAt).toBe(detail.archivedAt);

    const back = await s.call('POST', `/api/projects/${film.id}/unarchive`, { reason: 'one more look' });
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json<ProjectDetailView>()).toMatchObject({ archivedAt: null, status: 'IDEA' });
    expect(back.json<ProjectDetailView>().events[0]).toMatchObject({ type: 'PROJECT_UNARCHIVED', message: 'Brought back by dashboard: one more look' });
    expect((await list()).projects).toHaveLength(4);

    // The inbox: an archived film's finished video is gone, the other film's stays; brought back, it returns.
    await s.c.projects.archiveProject(done.id, { reason: 'made under the old channel' }, 'owner');
    expect(await inboxVideos()).toEqual([other.id]);
    expect((await list()).hidden).toBe('1');
    expect((await s.call('GET', `/api/projects/${done.id}/animation/renders`)).json<unknown[]>()).toHaveLength(1); // still read
    await s.c.projects.unarchiveProject(done.id, {}, 'owner');
    expect(await inboxVideos()).toEqual([other.id, done.id].sort());
    expect(await db.animationRender.count({ where: { projectId: done.id } })).toBe(1);
  });

  it('refuse while a job is queued or a video waits to upload, and for an episode’s project', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const film = await finishedFilm(s, channelId, 'Tulip Mania');
    const fresh = await s.c.projects.createProject({ ...tulipInput, title: 'Queued' }, 'test');
    // What would refuse the archive is said before it is asked for (the confirm sheet reads it), and when it is.
    const blockers = async (id: string) => (await s.call('GET', `/api/projects/${id}`)).json<ProjectDetailView>().archiveBlockers;
    expect(await blockers(fresh.id)).toEqual([]);
    await s.c.projects.enqueueJob(fresh.id, { type: 'RESEARCH' }, 'test');
    expect(await blockers(fresh.id)).toEqual(['A RESEARCH job is queued. Wait for it to finish, then archive it.']);
    refused(await s.call('POST', `/api/projects/${fresh.id}/archive`, { reason: 'x' }), '"Queued" cannot be archived yet: a RESEARCH job is queued. Wait for it to finish, then archive it.');
    expect(await filmArchiveBlockers(db, film.id)).toEqual([]);
    await db.publication.create({ data: { projectId: film.id, channelId, renderId: film.renderId, title: 'Tulip Mania', approvedBy: 'owner', status: 'WAITING', notBefore: new Date(Date.now() + 3_600_000) } });
    expect(await filmArchiveBlockers(db, film.id)).toEqual(['A video of it is approved for publishing and not uploaded yet. Wait for the upload, then archive it.']);
    refused(await s.call('POST', `/api/projects/${film.id}/archive`, { reason: 'x' }), '"Tulip Mania" cannot be archived yet: a video of it is approved for publishing and not uploaded yet. Wait for the upload, then archive it.');
    await db.project.update({ where: { id: fresh.id }, data: { kind: 'EPISODE_STORY' } });
    expect((await s.call('POST', `/api/projects/${fresh.id}/archive`, { reason: 'x' })).statusCode).toBe(409);
    expect(await db.project.count({ where: { archivedAt: { not: null } } })).toBe(0);
  });
});

describe('an archived film', () => {
  it('starts nothing by a tap: no job, no approval onward, no rewind, no package, no Judge, no publishing', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const film = await finishedFilm(s, channelId, 'Tulip Mania');
    await db.channelConnection.create({ data: { channelId, provider: 'youtube', externalChannelId: 'UC1', externalTitle: 'History', refreshTokenEnc: 'sealed', scopes: 'upload' } });
    await s.c.projects.archiveProject(film.id, { reason: 'folded' }, 'owner');
    const count = async () => ({ jobs: await db.job.count(), calls: await db.providerCall.count(), judgements: await db.judgement.count(), publications: await db.publication.count(), packages: await db.videoPackage.count(), approvals: await db.approval.count() });
    const was = await count();
    const archived = (words: string) => `"Tulip Mania" is archived: bring it back to ${words}.`;
    const WORK = archived('start, approve, retry or rewind work on it');

    refused(await s.call('POST', `/api/projects/${film.id}/jobs`, { type: 'RESEARCH' }), WORK);
    refused(await s.call('POST', `/api/projects/${film.id}/rewind`, { to: 'IDEA', reason: 'again' }), WORK);
    refused(await s.call('POST', `/api/projects/${film.id}/autopilot/run`), WORK);
    refused(await s.call('POST', `/api/projects/${film.id}/package`), archived('package it'));
    refused(await s.call('POST', `/api/animation/renders/${film.renderId}/judge`), archived('ask the Judge about it'));
    refused(await s.call('POST', `/api/projects/${film.id}/publish`, {}), archived('publish it'));
    expect(await count()).toEqual(was);

    // Brought back, the same taps work.
    await s.c.projects.unarchiveProject(film.id, {}, 'owner');
    expect((await s.call('POST', `/api/animation/renders/${film.renderId}/judge`)).statusCode).toBe(201);
    expect((await s.call('POST', `/api/projects/${film.id}/package`)).statusCode).toBe(201);
    expect((await s.call('POST', `/api/projects/${film.id}/publish`, {})).statusCode).toBe(201);
  });

  it('gets no publication through an archive, or a pause, that lands while its video is being approved for publishing', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const film = await finishedFilm(s, channelId, 'Tulip Mania');
    await db.channelConnection.create({ data: { channelId, provider: 'youtube', externalChannelId: 'UC1', externalTitle: 'History', refreshTokenEnc: 'sealed', scopes: 'upload' } });
    expect((await s.call('POST', `/api/projects/${film.id}/package`)).statusCode).toBe(201);

    // The approval has passed its first question and is reading the package (where a paid packaging call would take
    // seconds) when the owner's change commits.
    const forRender = s.c.packager.forRender.bind(s.c.packager);
    const during = (change: () => Promise<unknown>) => {
      let landed = false;
      s.c.packager.forRender = async (renderId) => {
        if (!landed) {
          landed = true;
          await change();
        }
        return forRender(renderId);
      };
      return () => landed;
    };

    let landed = during(() => s.c.projects.archiveProject(film.id, { reason: 'folded' }, 'owner'));
    refused(await s.call('POST', `/api/projects/${film.id}/publish`, {}), '"Tulip Mania" is archived: bring it back to publish it.');
    expect(landed()).toBe(true);
    expect((await db.project.findUniqueOrThrow({ where: { id: film.id } })).archivedAt).not.toBeNull();
    expect(await db.publication.count()).toBe(0);
    await s.c.publisher.tick();
    await s.c.publisher.settled();
    expect(await db.publication.count()).toBe(0);

    // The same when the channel is paused in that instant.
    await s.c.projects.unarchiveProject(film.id, {}, 'owner');
    landed = during(() => setChannelStatus(db, H, { status: 'PAUSED' }, 'owner'));
    refused(await s.call('POST', `/api/projects/${film.id}/publish`, {}), 'History & Economics is paused: resume it to publish its videos.');
    expect(landed()).toBe(true);
    expect(await db.publication.count()).toBe(0);

    // Nothing in the way: approved, and an archive that comes after it is refused (a video of it waits to upload).
    await setChannelStatus(db, H, { status: 'ACTIVE' }, 'owner');
    s.c.packager.forRender = forRender;
    expect((await s.call('POST', `/api/projects/${film.id}/publish`, {})).statusCode).toBe(201);
    expect(await db.publication.count()).toBe(1);
  });

  it('is left alone by the Autopilot of an L1 channel: nothing is judged, nothing is spent', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'true' });
    const { channelId } = await seedAnimationLibrary(db);
    const film = await finishedFilm(s, channelId, 'Tulip Mania');
    await s.c.projects.archiveProject(film.id, { reason: 'folded' }, 'owner');

    // The level is raised: the Autopilot looks at the channel's films, not at the archived one.
    expect((await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L1' })).json<{ projects: number }>().projects).toBe(0);
    await s.c.autopilot.settled();
    // Asked to look at it anyway, the Judge refuses the call.
    await s.c.autopilot.advance(film.id, 'nudge');
    await s.c.autopilot.settled();
    expect(await db.judgement.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
    expect(await db.job.count()).toBe(0);

    // Brought back, the Autopilot takes it on as it does any film at L1.
    await s.c.projects.unarchiveProject(film.id, {}, 'owner');
    await s.c.autopilot.advance(film.id, 'nudge');
    await s.c.autopilot.settled();
    expect(await db.judgement.count({ where: { projectId: film.id, gate: 'ANIMATION' } })).toBe(1);
  });
});
