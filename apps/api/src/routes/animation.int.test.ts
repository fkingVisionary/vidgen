import { HISTORY_ECONOMICS_CHANNEL, type ProjectDetailView } from '@docengine/core';
import { seedAnimationLibrary } from '@docengine/animation';
import { ALL_MOCK, createProviders, encodeWav } from '@docengine/providers';
import { FakeScriptAI } from '@docengine/script/testing';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * The animation routes without a render (the job itself is tested in
 * modules/animation): the stage is real only with a real AI provider; a
 * render is refused without an approved version and above the ceiling; the
 * generic job route points to the render route; a project is put in a
 * channel; guide rules and review notes; the music library's raw upload
 * (audio only, with licence fields) and the media route's byte ranges; the
 * Emporium import refused on MOCK storage; the cast library list.
 */

const db = useTestDatabase();

async function start(real: boolean, extra: Record<string, string> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ...extra });
  const c = createContainer(env, pino({ level: 'silent' }), { db, ...(real ? { providers: { ...createProviders(ALL_MOCK), ai: new FakeScriptAI() } } : {}) });
  return { c, app: await buildApp(c) };
}

function wav(seconds: number): Uint8Array {
  const rate = 22_050;
  const s = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < s.length; i++) s[i] = Math.round(Math.sin((2 * Math.PI * 330 * i) / rate) * 6_000);
  return encodeWav(s, rate);
}

const META = { source: 'OTHER', title: 'Upload (test)', artist: null, licence: 'Test licence.', attribution: null, originUrl: null, tags: { tones: ['serious'], energy: 2, instrumentation: ['sine'] } };

describe('animation routes', () => {
  it('registers the real render stage only with a real AI provider, and reads its ceiling from the environment', async () => {
    const mock = await start(false);
    const real = await start(true, { ANIMATION_MAX_COST_USD: '2.5' });
    try {
      expect(mock.c.realStages).not.toContain('ANIMATION_RENDER');
      expect(real.c.realStages).toContain('ANIMATION_RENDER');
      expect(real.c.env.ANIMATION_MAX_COST_USD).toBe(2.5);
      expect(mock.c.env.ANIMATION_MAX_COST_USD).toBe(3);
    } finally {
      for (const s of [mock, real]) {
        await s.app.close();
        await s.c.close();
      }
    }
  });

  it('refuses a render without an approved version, above the ceiling, and through the generic job route; puts the project in a channel', async () => {
    const { c, app } = await start(true);
    try {
      await seedAnimationLibrary(db);
      const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
      const none = await app.inject({ method: 'GET', url: `/api/projects/${p.id}/animation/estimate` });
      expect(none.statusCode).toBe(409);
      expect(none.json().message).toMatch(/no approved storyboard/);
      const generic = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/jobs`, payload: { type: 'ANIMATION_RENDER' } });
      expect(generic.statusCode).toBe(409);
      expect(generic.json().message).toMatch(/animation\/renders/);
      const unknown = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/animation/renders`, payload: { storyboardId: '01900000-0000-7000-8000-000000000000', version: 1, confirm: true, maxCostUsd: 1 } });
      expect(unknown.statusCode).toBe(404);
      const above = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/animation/renders`, payload: { storyboardId: '01900000-0000-7000-8000-000000000000', version: 1, confirm: true, maxCostUsd: 9 } });
      expect(above.statusCode).toBe(409);
      expect(above.json().message).toMatch(/above the ceiling/);
      const unconfirmed = await app.inject({ method: 'POST', url: `/api/projects/${p.id}/animation/renders`, payload: { storyboardId: '01900000-0000-7000-8000-000000000000', version: 1, confirm: false, maxCostUsd: 1 } });
      expect(unconfirmed.statusCode).toBe(400);
      expect((await app.inject({ method: 'GET', url: `/api/projects/${p.id}/animation/renders` })).json()).toEqual([]);

      const set = await app.inject({ method: 'PUT', url: `/api/projects/${p.slug}/channel`, payload: { channel: HISTORY_ECONOMICS_CHANNEL.slug } });
      expect(set.statusCode).toBe(200);
      expect(set.json()).toMatchObject({ projectId: p.id, channel: { slug: HISTORY_ECONOMICS_CHANNEL.slug, name: 'History & Economics' } });
      expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).channelId).not.toBeNull();
      const out = await app.inject({ method: 'PUT', url: `/api/projects/${p.id}/channel`, payload: { channel: null } });
      expect(out.json().channel).toBeNull();
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('serves the guide, adds a rule (a new version), turns a review note into a rule or dismisses it', async () => {
    const { c, app } = await start(false);
    try {
      await seedAnimationLibrary(db);
      const ref = HISTORY_ECONOMICS_CHANNEL.slug;
      expect((await app.inject({ method: 'GET', url: '/api/channels' })).json()).toEqual([expect.objectContaining({ slug: ref, guideVersion: 1 })]);
      expect((await app.inject({ method: 'GET', url: `/api/channels/${ref}/guide` })).json()).toMatchObject({ version: 1, content: { rules: expect.any(Array) } });
      const rule = await app.inject({ method: 'POST', url: `/api/channels/${ref}/guide/rules`, payload: { area: 'pacing', text: 'A pop or prop move at least every three seconds.' } });
      expect(rule.statusCode).toBe(201);
      expect(rule.json()).toMatchObject({ guide: { version: 2 }, rule: { area: 'pacing', source: 'manual' } });
      const channelId = (await db.channel.findUniqueOrThrow({ where: { slug: ref } })).id;
      const notes = await Promise.all(
        ['Captions cover the faces.', 'Too loud.'].map((text) => db.reviewNote.create({ data: { channelId, targetKind: 'render', targetRef: 'r1', text, author: 'reviewer' } })),
      );
      const ruled = await app.inject({ method: 'POST', url: `/api/review-notes/${notes[0]!.id}/rule`, payload: { area: 'captions', text: 'Captions never cover a face.' } });
      expect(ruled.statusCode).toBe(200);
      expect(ruled.json()).toMatchObject({ note: { status: 'RULED' }, guide: { version: 3 }, rule: { source: 'review-note' } });
      const dismissed = await app.inject({ method: 'POST', url: `/api/review-notes/${notes[1]!.id}/dismiss` });
      expect(dismissed.json()).toMatchObject({ status: 'DISMISSED' });
      expect((await app.inject({ method: 'POST', url: `/api/review-notes/${notes[1]!.id}/dismiss` })).statusCode).toBe(409);
      expect((await app.inject({ method: 'GET', url: `/api/channels/${ref}/review-notes?all=true` })).json()).toHaveLength(2);
      expect((await app.inject({ method: 'GET', url: `/api/channels/${ref}/cast` })).json()).toMatchObject({ channel: { slug: ref }, characters: [], props: [], sets: [] });
    } finally {
      await app.close();
      await c.close();
    }
  });

  it('imports an uploaded track (audio only, with its licence fields), lists it with its eligibility, streams it with ranges; refuses the Emporium on MOCK storage', async () => {
    const { c, app } = await start(false);
    try {
      await seedAnimationLibrary(db);
      const audio = Buffer.from(wav(1.5));
      const url = `/api/music/tracks?meta=${encodeURIComponent(JSON.stringify(META))}`;
      const notAudio = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: JSON.stringify({}) });
      expect(notAudio.statusCode).toBe(415);
      const bad = await app.inject({ method: 'POST', url, headers: { 'content-type': 'audio/wav' }, payload: Buffer.from('not audio at all') });
      expect(bad.statusCode).toBe(422);
      const res = await app.inject({ method: 'POST', url, headers: { 'content-type': 'audio/wav' }, payload: audio });
      expect(res.statusCode).toBe(201);
      const { track } = res.json();
      expect(track).toMatchObject({ title: 'Upload (test)', tones: ['serious'], licence: 'Test licence.', url: `/api/media/${track.assetId}` });
      const listed = (await app.inject({ method: 'GET', url: `/api/music/tracks?channel=${HISTORY_ECONOMICS_CHANNEL.slug}` })).json();
      expect(listed).toEqual([expect.objectContaining({ id: track.id, eligible: true })]);

      const whole = await app.inject({ method: 'GET', url: track.url });
      expect(whole.statusCode).toBe(200);
      expect(whole.headers['accept-ranges']).toBe('bytes');
      expect(whole.rawPayload.length).toBe(audio.length);
      const part = await app.inject({ method: 'GET', url: track.url, headers: { range: 'bytes=10-109' } });
      expect(part.statusCode).toBe(206);
      expect(part.headers['content-range']).toBe(`bytes 10-109/${audio.length}`);
      expect(part.rawPayload.equals(audio.subarray(10, 110))).toBe(true);
      expect((await app.inject({ method: 'GET', url: track.url, headers: { range: `bytes=${audio.length + 5}-` } })).statusCode).toBe(416);
      // Narration audio is not served here (it has its own route).
      const narration = await db.mediaAsset.create({ data: { kind: 'NARRATION_AUDIO', storageKey: 'test/narration.wav', mimeType: 'audio/wav' } });
      expect((await app.inject({ method: 'GET', url: `/api/media/${narration.id}` })).statusCode).toBe(404);

      const emporium = await app.inject({ method: 'POST', url: '/api/music/emporium/import' });
      expect(emporium.statusCode).toBe(409);
      expect(emporium.json().message).toMatch(/real storage/);
      expect((await app.inject({ method: 'GET', url: '/api/music/emporium/import' })).json()).toMatchObject({ running: false, total: 0 });
    } finally {
      await app.close();
      await c.close();
    }
  });
});
