import { HISTORY_ECONOMICS_CHANNEL, type IdeaBatchView, type IdeaView, type InboxView } from '@docengine/core';
import { seedAnimationLibrary } from '@docengine/animation';
import { IDEAS_TASK } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Gate 1 on the production wiring with a scripted Ideas agent: a channel's
 * agent pitches ideas (repeats of its history dropped); the person denies one
 * with a reason, which the next batch reads; approves another, which becomes a
 * project of the channel following its format's length and starts its research;
 * at L1 the autopilot treats that project's research as the Judge's gate.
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

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true' });
  const ai = new FakeStudioAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, ai, call };
}

describe('the Ideas agent and Gate 1', () => {
  it('pitches, learns from a denial, and starts a project from an approval', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    const ref = HISTORY_ECONOMICS_CHANNEL.slug;
    expect((await s.call('PUT', `/api/channels/${ref}/length`, { targetMinutesMin: 9, targetMinutesMax: 11 })).statusCode).toBe(200);

    const started = await s.call('POST', `/api/channels/${ref}/ideas/generate`, { count: 3 });
    expect(started.statusCode).toBe(202);
    await s.c.ideas.settled();
    const batch = (await s.call('GET', `/api/idea-batches/${(started.json() as IdeaBatchView).id}`)).json() as IdeaBatchView;
    expect(batch).toMatchObject({ status: 'SUCCEEDED', pitched: 3, duplicates: 0 });
    // The call went through the ledger.
    expect(await db.providerCall.count({ where: { operation: 'generateObject' } })).toBe(1);

    const inbox = (await s.call('GET', '/api/inbox')).json() as InboxView;
    expect(inbox.ideas).toHaveLength(3);
    expect(inbox.ideas[0]!.score).toBeGreaterThanOrEqual(inbox.ideas[2]!.score);
    expect(inbox.ideas[0]).toMatchObject({ status: 'PITCHED', targetMinutesMin: 9, targetMinutesMax: 11, channel: { slug: ref } });

    // Deny one with a reason: the next batch reads it, and a repeat of it is dropped.
    const coffee = inbox.ideas.find((i) => i.title === 'When Holland Banned Coffee')!;
    const denied = (await s.call('POST', `/api/ideas/${coffee.id}/decision`, { decision: 'DENY', reason: 'too small a story for ten minutes' })).json() as IdeaView;
    expect(denied).toMatchObject({ status: 'DENIED', reason: 'too small a story for ten minutes' });
    s.ai.ideaBatches.push([{ title: 'When Holland Banned the Coffee' }, { title: 'The Kipper und Wipper Coin Crisis' }]);
    const again = (await s.call('POST', `/api/channels/${ref}/ideas/generate`, { count: 2 })).json() as IdeaBatchView;
    await s.c.ideas.settled();
    expect(s.ai.ideasPrompts[1]).toMatch(/IDEAS THE OWNER DENIED[\s\S]*When Holland Banned Coffee — reason: too small a story for ten minutes/);
    expect((await s.call('GET', `/api/idea-batches/${again.id}`)).json()).toMatchObject({ status: 'SUCCEEDED', pitched: 1, duplicates: 1 });

    // A second batch while one runs is refused; a batch left RUNNING by a stopped process is cleared after 15 minutes.
    const channel = await db.channel.findUniqueOrThrow({ where: { slug: ref } });
    const running = await db.ideaBatch.create({ data: { channelId: channel.id, requested: 5, requestedBy: 'test' } });
    expect((await s.call('POST', `/api/channels/${ref}/ideas/generate`, {})).statusCode).toBe(409);
    await db.ideaBatch.update({ where: { id: running.id }, data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    expect((await s.call('POST', `/api/channels/${ref}/ideas/generate`, { count: 1 })).statusCode).toBe(202);
    await s.c.ideas.settled();
    expect(await db.ideaBatch.findUniqueOrThrow({ where: { id: running.id } })).toMatchObject({ status: 'FAILED' });

    // Approve one: a project of the channel, with its premise, its research started. Pitched at the channel's length,
    // it is made in the guide's format: it follows the format's minutes (a single film, 8–15), not a target of its own.
    const bubble = ((await s.call('GET', `/api/ideas?channel=${ref}&status=PITCHED`)).json() as IdeaView[]).find((i) => i.title === 'The Mississippi Bubble')!;
    const approved = (await s.call('POST', `/api/ideas/${bubble.id}/decision`, { decision: 'APPROVE' })).json() as IdeaView;
    expect(approved.status).toBe('STARTED');
    const project = await db.project.findUniqueOrThrow({ where: { id: approved.projectId! }, include: { channel: true } });
    expect(project).toMatchObject({ title: 'The Mississippi Bubble', format: 'SINGLE_FILM', targetMinutesMin: 8, targetMinutesMax: 15, targetMinutesExplicit: false, channel: { slug: ref } });
    expect(project.topic).toMatch(/Mississippi Bubble/);
    expect(await db.job.findFirst({ where: { projectId: project.id, type: 'RESEARCH' } })).not.toBeNull();
    // Decided once only.
    expect((await s.call('POST', `/api/ideas/${bubble.id}/decision`, { decision: 'DENY' })).statusCode).toBe(409);
  });

  it('keeps an autonomous channel topped up, and leaves an L0 channel alone', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    const ref = HISTORY_ECONOMICS_CHANNEL.slug;
    expect(await s.c.ideasScheduler.tick()).toEqual([]);
    expect((await s.call('PUT', `/api/channels/${ref}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    expect(await s.c.ideasScheduler.tick()).toEqual([ref]);
    await s.c.ideas.settled();
    expect(await db.channelIdea.count({ where: { status: 'PITCHED' } })).toBe(3);
    // Three waiting: nothing more until some are decided.
    expect(await s.c.ideasScheduler.tick()).toEqual([]);
  });

  it('rests a channel whose last batches pitched nothing (no paid batch every interval); the inbox says why; a person can ask at once', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    const ref = HISTORY_ECONOMICS_CHANNEL.slug;
    expect((await s.call('PUT', `/api/channels/${ref}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    const channel = await db.channel.findUniqueOrThrow({ where: { slug: ref } });
    const nothing = (hoursAgo: number) => {
      const at = new Date(Date.now() - hoursAgo * 3_600_000);
      return db.ideaBatch.create({ data: { channelId: channel.id, requested: 5, requestedBy: 'scheduler', status: 'SUCCEEDED', pitched: 0, rejected: 5, createdAt: at, finishedAt: at } });
    };
    await nothing(7);
    await nothing(1);
    // Two batches in a row the commissioning rejected everything of: the scheduler does not pay for a third.
    expect(await s.c.ideasScheduler.tick()).toEqual([]);
    expect(s.ai.calls[IDEAS_TASK]).toBeUndefined();
    const inbox = (await s.call('GET', '/api/inbox')).json() as InboxView;
    expect(inbox.ideasPaused).toEqual([{ channel: { slug: ref, name: channel.name }, batches: 2, rejected: 10, duplicates: 0, failed: 0, message: "The channel's commissioning rejected every idea of its last 2 batches (10 ideas).", until: expect.any(String) }]);
    const until = new Date(inbox.ideasPaused[0]!.until).getTime();
    expect(until).toBeGreaterThan(Date.now() + 22.9 * 3_600_000);
    expect(until).toBeLessThan(Date.now() + 23.1 * 3_600_000);

    // A day after the last one, the rest is over (the scheduler would ask again).
    await db.ideaBatch.updateMany({ where: { channelId: channel.id }, data: { finishedAt: new Date(Date.now() - 25 * 3_600_000) } });
    expect(((await s.call('GET', '/api/inbox')).json() as InboxView).ideasPaused).toEqual([]);
    await nothing(1);
    await nothing(0.5);
    expect(await s.c.ideasScheduler.tick()).toEqual([]);
    // A person can ask at any time; a batch that pitches something ends the rest.
    expect((await s.call('POST', `/api/channels/${ref}/ideas/generate`, { count: 3 })).statusCode).toBe(202);
    await s.c.ideas.settled();
    expect(((await s.call('GET', '/api/inbox')).json() as InboxView).ideasPaused).toEqual([]);
    await db.channelIdea.updateMany({ where: { channelId: channel.id }, data: { status: 'DENIED' } });
    expect(await s.c.ideasScheduler.tick()).toEqual([ref]);
    await s.c.ideas.settled();
  });
});
