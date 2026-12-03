import { pinProjectGuide } from '@docengine/channel';
import { EPISODE_JOB_TYPES, historyEconomicsGuide, type ProjectDetailView } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { FakeScriptAI } from '@docengine/script/testing';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/** The generic job route and the stages that start through their own routes. */

const db = useTestDatabase();

async function start(real: boolean) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const c = createContainer(env, pino({ level: 'silent' }), { db, ...(real ? { providers: { ...createProviders(ALL_MOCK), ai: new FakeScriptAI() } } : {}) });
  return { c, app: await buildApp(c) };
}

describe('POST /api/projects/:id/jobs', () => {
  it('refuses a bare VOICE job when narration is real, pointing to the voice routes', async () => {
    const { c, app } = await start(true);
    try {
      expect(c.realStages).toContain('VOICE');
      const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
      const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/jobs`, payload: { type: 'VOICE' } });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'CONFLICT', message: 'Use POST /api/projects/:id/voice/runs to generate narration' });
      expect(await db.job.count({ where: { projectId: p.id } })).toBe(0);
    } finally {
      await app.close();
      await c.close();
    }
  });

  it("refuses an episode's jobs on any project: its Director starts them", async () => {
    const { c, app } = await start(false);
    try {
      const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
      for (const type of EPISODE_JOB_TYPES) {
        const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/jobs`, payload: { type } });
        expect(res.statusCode, type).toBe(409);
        expect(res.json()).toMatchObject({ error: 'CONFLICT', message: "An episode's jobs are started by its Director" });
      }
      expect(await db.job.count({ where: { projectId: p.id } })).toBe(0);
      expect((await db.project.findUniqueOrThrow({ where: { id: p.id }, select: { status: true } })).status).toBe('IDEA');
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('leaves the placeholder VOICE stage to the pipeline when narration is MOCK', async () => {
    const { c, app } = await start(false);
    try {
      expect(c.realStages).not.toContain('VOICE');
      const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
      const res = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/jobs`, payload: { type: 'VOICE' } });
      expect(res.statusCode).toBe(409);
      expect(res.json().message).not.toMatch(/voice\/runs/);
    } finally {
      await app.close();
      await c.close();
    }
  });
});

describe('POST /api/projects', () => {
  const target = async (id: string) => {
    const p = await db.project.findUniqueOrThrow({ where: { id }, select: { targetMinutesMin: true, targetMinutesMax: true, targetMinutesExplicit: true } });
    return [p.targetMinutesMin, p.targetMinutesMax, p.targetMinutesExplicit] as const;
  };

  it('gives a project a target of its own only when the request names minutes: without, it follows its channel format', async () => {
    const { c, app } = await start(false);
    try {
      const create = async (payload: object) => {
        const res = await app.inject({ method: 'POST', url: '/api/projects', payload });
        expect(res.statusCode).toBe(201);
        return res.json<ProjectDetailView>();
      };
      const follows = await create(tulipInput);
      // The defaults, named in the request: a target of its own all the same.
      const own = await create({ ...tulipInput, targetMinutesMin: 10, targetMinutesMax: 15 });
      const half = await create({ ...tulipInput, targetMinutesMax: 12 });
      expect(await target(follows.id)).toEqual([10, 15, false]);
      expect(await target(own.id)).toEqual([10, 15, true]);
      expect(await target(half.id)).toEqual([10, 12, true]);

      // Bound to Say What?, whose stories run 4–7 minutes: only the project without minutes of its own follows its format.
      const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
      const json = (v: unknown) => v as Prisma.InputJsonValue;
      const channel = await db.channel.create({ data: { slug: 'say-what', name: 'Say What?' } });
      await db.channelStyleGuide.create({ data: { channelId: channel.id, version: 1, visualStyle: json(guide.visualStyle), captionStyle: json(guide.captionStyle), musicTone: json(guide.musicTone), pacing: json(guide.pacing), rules: json(guide.rules), scriptStyle: 'CURIOSITY_DOCUMENTARY', profile: json(SAY_WHAT_PROFILE_V1) } });
      for (const p of [follows, own, half]) {
        await db.project.update({ where: { id: p.id }, data: { channelId: channel.id } });
        await pinProjectGuide(db, p.id);
      }
      expect(await target(follows.id)).toEqual([4, 7, false]);
      expect(await target(own.id)).toEqual([10, 15, true]);
      expect(await target(half.id)).toEqual([10, 12, true]);

      // Minutes out of order are refused, as before.
      const bad = await app.inject({ method: 'POST', url: '/api/projects', payload: { ...tulipInput, targetMinutesMin: 20, targetMinutesMax: 5 } });
      expect(bad.statusCode).toBe(400);
    } finally {
      await app.close();
      await c.close();
    }
  });
});
