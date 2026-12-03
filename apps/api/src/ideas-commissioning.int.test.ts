import { HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide, type IdeaBatchView, type IdeaView, type InboxView } from '@docengine/core';
import { seedAnimationLibrary } from '@docengine/animation';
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
 * Commissioning from the channel's profile (Stage 2B) on the production
 * wiring: the agent is framed by the channel's identity and scores its own
 * criteria; code weighs them and bands each idea by the channel's bar; an
 * idea under the bar or with a hard failure flagged is kept as REJECTED with
 * its reason and never waits for the person; the next batch learns from it.
 * History & Economics: no bar, no hard failure, every idea waits as before.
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
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const ai = new FakeStudioAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, ai, call };
}

const SAY_WHAT_PROFILE = {
  ...HISTORY_ECONOMICS_PROFILE,
  identity: { ...HISTORY_ECONOMICS_PROFILE.identity, descriptor: 'quick-fire illustrated channel of strange true stories', tagline: 'Say what?!', audience: 'curious adults who like a twist' },
  editorial: {
    ...HISTORY_ECONOMICS_PROFILE.editorial,
    subjects: ['odd history', 'bizarre law'],
    commissioning: {
      criteria: [
        { key: 'surprise', label: 'Surprise', weight: 0.5, guidance: 'would a viewer say "say what?!" at the premise?' },
        { key: 'sourcing', label: 'Sourcing', weight: 0.5, guidance: 'can every claim be sourced to the record?' },
      ],
      strongAt: 8,
      reviewAt: 6,
      hardFailures: ['The story is a known hoax or urban legend'],
    },
  },
};

async function generate(s: Awaited<ReturnType<typeof start>>, ref: string, count: number) {
  const started = await s.call('POST', `/api/channels/${ref}/ideas/generate`, { count });
  expect(started.statusCode).toBe(202);
  await s.c.ideas.settled();
  return (await s.call('GET', `/api/idea-batches/${started.json<IdeaBatchView>().id}`)).json<IdeaBatchView>();
}

describe("commissioning from the channel's profile", () => {
  it('bands each idea by the bar, rejects a hard failure whatever it scores, and keeps rejected ideas out of the inbox', async () => {
    const s = await start();
    const created = await s.call('POST', '/api/channels', { slug: 'say-what', name: 'Say What?', niche: 'Strange true stories', guide: { ...historyEconomicsGuide('2026-12-01T00:00:00.000Z'), profile: SAY_WHAT_PROFILE } });
    expect(created.statusCode).toBe(201);
    s.ai.ideaBatches.push([
      { title: 'The Man Who Sued God', scores: { surprise: 9, sourcing: 8 } },
      { title: 'The Town That Banned Dying', scores: { surprise: 8, sourcing: 5 } },
      { title: 'The Emu War', scores: { surprise: 5, sourcing: 6 } },
      { title: 'The Hollow Earth Expedition', scores: { surprise: 10, sourcing: 9 }, hardFailures: [1] },
    ]);
    const batch = await generate(s, 'say-what', 4);
    expect(batch).toMatchObject({ status: 'SUCCEEDED', pitched: 2, rejected: 2, duplicates: 0 });

    // The agent was framed by the channel and asked its own criteria and hard failures.
    const system = s.ai.ideasSystems[0]!;
    expect(system).toContain('THE CHANNEL\n- What it is: quick-fire illustrated channel of strange true stories\n- Tagline: Say what?!');
    expect(system).toContain('- surprise: would a viewer say "say what?!" at the premise?\n- sourcing: can every claim be sourced to the record?\nFlag risks:');
    expect(system).toContain('1. The story is a known hoax or urban legend');

    const ideas = (await s.call('GET', '/api/ideas?channel=say-what')).json<IdeaView[]>();
    const by = (t: string) => ideas.find((i) => i.title === t)!;
    expect(by('The Man Who Sued God')).toMatchObject({ status: 'PITCHED', band: 'STRONG', score: 8.5, scores: { surprise: 9, sourcing: 8 }, hardFailures: [] });
    expect(by('The Town That Banned Dying')).toMatchObject({ status: 'PITCHED', band: 'REVIEW', score: 6.5 });
    expect(by('The Emu War')).toMatchObject({ status: 'REJECTED', band: 'REJECT', score: 5.5, decidedBy: 'commissioning', reason: "Rejected by the channel's commissioning: it scored 5.50, under the review bar of 6" });
    expect(by('The Hollow Earth Expedition')).toMatchObject({ status: 'REJECTED', band: 'REJECT', score: 9.5, hardFailures: ['The story is a known hoax or urban legend'] });
    expect(by('The Hollow Earth Expedition').reason).toMatch(/a hard failure applies — The story is a known hoax or urban legend/);

    // Only the strong and the review-worthy wait for the person, best first; a rejected idea cannot be decided.
    const inbox = (await s.call('GET', '/api/inbox')).json<InboxView>();
    expect(inbox.ideas.map((i) => i.title)).toEqual(['The Man Who Sued God', 'The Town That Banned Dying']);
    expect((await s.call('POST', `/api/ideas/${by('The Emu War').id}/decision`, { decision: 'APPROVE' })).statusCode).toBe(409);

    // The next batch reads why they were rejected, and does not repeat them.
    s.ai.ideaBatches.push([{ title: 'The Emu War Again' }, { title: 'The Dancing Plague of 1518', scores: { surprise: 9, sourcing: 9 } }]);
    await generate(s, 'say-what', 2);
    expect(s.ai.ideasPrompts[1]).toMatch(/IDEAS THE CHANNEL'S COMMISSIONING REJECTED[\s\S]*- The Emu War — Rejected by the channel's commissioning: it scored 5\.50/);
    expect((await s.call('GET', '/api/ideas?channel=say-what&status=REJECTED')).json<IdeaView[]>().map((i) => i.title).sort()).toEqual(['The Emu War', 'The Hollow Earth Expedition']);
    // Each idea keeps the guide version whose commissioning banded it.
    expect(by('The Emu War').guideVersion).toBe(1);
  });

  it('a hard failure number the channel does not list is dropped (the batch is not lost); the bar compares the unrounded score', async () => {
    const s = await start();
    expect((await s.call('POST', '/api/channels', { slug: 'say-what', name: 'Say What?', guide: { ...historyEconomicsGuide('2026-12-01T00:00:00.000Z'), profile: SAY_WHAT_PROFILE } })).statusCode).toBe(201);
    s.ai.ideaBatches.push([
      // Hard failure 3 of 1 listed: dropped, and the idea is banded by its score.
      { title: 'The Man Who Sued God', scores: { surprise: 9, sourcing: 8 }, hardFailures: [3, 1] },
      { title: 'The Great Molasses Flood', scores: { surprise: 9, sourcing: 7 }, hardFailures: [7] },
      // 7.995 shows as 8.00, under a strong bar of 8: REVIEW, not STRONG.
      { title: 'The Town That Banned Dying', scores: { surprise: 7.99, sourcing: 8 } },
      // 5.995 shows as 6.00, under the review bar of 6: rejected, and the reason says 5.9950.
      { title: 'The Emu War', scores: { surprise: 5.99, sourcing: 6 } },
    ]);
    const batch = await generate(s, 'say-what', 4);
    expect(batch).toMatchObject({ status: 'SUCCEEDED', pitched: 2, rejected: 2 });
    const ideas = (await s.call('GET', '/api/ideas?channel=say-what')).json<IdeaView[]>();
    const by = (t: string) => ideas.find((i) => i.title === t)!;
    expect(by('The Man Who Sued God')).toMatchObject({ status: 'REJECTED', hardFailures: ['The story is a known hoax or urban legend'] });
    expect(by('The Great Molasses Flood')).toMatchObject({ status: 'PITCHED', band: 'STRONG', hardFailures: [] });
    expect(by('The Town That Banned Dying')).toMatchObject({ status: 'PITCHED', band: 'REVIEW', score: 8 });
    expect(by('The Emu War')).toMatchObject({ status: 'REJECTED', band: 'REJECT', score: 6, reason: "Rejected by the channel's commissioning: it scored 5.9950, under the review bar of 6" });
  });

  it('History & Economics: no bar and no hard failure, so every idea waits for the person as before', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    s.ai.ideaBatches.push([{ title: 'The Mississippi Bubble', scores: { interest: 1, evidence: 1, fit: 1, novelty: 1 } }, { title: 'The Great Stink of London' }]);
    const batch = await generate(s, HISTORY_ECONOMICS_CHANNEL.slug, 2);
    expect(batch).toMatchObject({ pitched: 2, rejected: 0 });
    expect(s.ai.ideasSystems[0]).not.toContain('THE CHANNEL');
    expect(s.ai.ideasSystems[0]).not.toContain('HARD FAILURES');
    const inbox = (await s.call('GET', '/api/inbox')).json<InboxView>();
    expect(inbox.ideas.map((i) => [i.title, i.status, i.band, i.score])).toEqual([
      ['The Great Stink of London', 'PITCHED', null, 7.45],
      ['The Mississippi Bubble', 'PITCHED', null, 1],
    ]);
  });
});
