import { AnimationRenderJobInput, HISTORY_ECONOMICS_CHANNEL, type ProjectDetailView, type RenderAgainView } from '@docengine/core';
import { CastLibrary, seedAnimationLibrary } from '@docengine/animation';
import { ALL_MOCK, createProviders, encodeWav } from '@docengine/providers';
import { FakeScriptAI } from '@docengine/script/testing';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
 * Emporium import refused on MOCK storage; the cast library list. SOUND-2:
 * the Emporium's tracks for the upload's pick list (an upload of one is the
 * import's track, stored once), and an import whose downloads the site
 * refuses (a scripted fetch: nothing reaches the network) says so and stops.
 * KI-984: a render again with the owner's words (a MOCK estimate; its job is
 * written and never run).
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
      expect(above.json().message).toBe('The limit set for this render ($9) is more than the most one render may cost ($3): set it to $3 or less');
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

  it('renders again with what the owner wrote about a finished video, and keeps it as a note on that video (KI-984)', async () => {
    const { c, app } = await start(true);
    try {
      await seedAnimationLibrary(db);
      const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: tulipInput })).json<ProjectDetailView>();
      expect((await app.inject({ method: 'PUT', url: `/api/projects/${p.slug}/channel`, payload: { channel: HISTORY_ECONOMICS_CHANNEL.slug } })).statusCode).toBe(200);
      const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
      const board = (version: number, status: 'APPROVED' | 'SUPERSEDED') => db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version, status } });
      const [old, now] = [await board(1, 'SUPERSEDED'), await board(2, 'APPROVED')];
      await db.project.update({ where: { id: p.id }, data: { status: 'STORYBOARD_APPROVED' } });
      vi.spyOn(c.animation, 'estimate').mockImplementation(async (_ref, storyboardId, version) => ({ storyboardId, version: version ?? 2, blocked: null, totalUsd: 0.6 }) as never);
      const again = async (render = '') => app.inject({ method: 'GET', url: `/api/projects/${p.id}/animation/again${render ? `?render=${render}` : ''}` });
      const ask = (payload: object) => app.inject({ method: 'POST', url: `/api/projects/${p.id}/animation/renders`, payload: { storyboardId: now.id, version: 2, confirm: true, maxCostUsd: 1, ...payload } });
      const jobs = () => db.job.findMany({ where: { projectId: p.id, type: 'ANIMATION_RENDER' }, orderBy: { createdAt: 'asc' } });
      const fixesOf = async () => AnimationRenderJobInput.parse((await jobs()).at(-1)!.input).fixes?.['*']?.join(' ');
      const words = 'At 0:20 the van is too small.';

      // With no finished video there is nothing for the words to be about: refused, and nothing is started.
      expect((await again()).json<RenderAgainView>()).toEqual({ projectId: p.id, watched: null, aboutUsd: null, limitUsd: null, shortUsd: 0, blocked: null, episode: null });
      const none = await ask({ words });
      expect([none.statusCode, none.json().message]).toEqual([409, 'There is no finished video here for the note to be about yet. Ask for the render without a note']);
      expect(await jobs()).toHaveLength(0);

      const finished = async (storyboardId: string, version: number, key: string) => {
        const asset = await db.mediaAsset.create({ data: { projectId: p.id, kind: 'VIDEO_CLIP', storageKey: `test/${key}.mp4`, mimeType: 'video/mp4', isMock: true } });
        const report = { scenes: { list: [{ shotKey: key, startMs: 0, endMs: 60_000 }] } };
        return db.animationRender.create({ data: { projectId: p.id, storyboardId, storyboardVersion: version, status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 1, report } });
      };
      const video = await finished(now.id, 2, 'SH007');
      const older = await finished(old.id, 1, 'SH003');
      // The newest video of the approved storyboard, unless another is named.
      expect((await again()).json<RenderAgainView>().watched).toEqual({ renderId: video.id, storyboardId: now.id, scenes: [{ n: '7', key: 'SH007', startMs: 0, endMs: 60_000 }] });
      expect((await again(older.id)).json<RenderAgainView>().watched).toMatchObject({ renderId: older.id, storyboardId: old.id });
      expect((await again('01900000-0000-7000-8000-000000000000')).statusCode).toBe(404);

      expect((await ask({ words, watchedRenderId: video.id })).statusCode).toBe(202);
      expect(await fixesOf()).toContain('At 0:20 (SH007) the van is too small.');
      expect(await db.reviewNote.findMany({ where: { projectId: p.id } })).toMatchObject([{ targetKind: 'render', targetRef: video.id, text: words }]);
      // Refused because one runs: no second note is left behind.
      expect((await ask({ words, watchedRenderId: video.id })).statusCode).toBe(409);
      expect(await db.reviewNote.count({ where: { projectId: p.id } })).toBe(1);

      // Of a video of another storyboard version the scene is not named: that key is another scene in this one.
      await db.job.updateMany({ where: { projectId: p.id }, data: { status: 'FAILED' } });
      expect((await ask({ words, watchedRenderId: older.id })).statusCode).toBe(202);
      expect(await fixesOf()).toContain(words);
      expect(await fixesOf()).not.toContain('SH');
      // Without words it is as before; and a film's video is in no episode.
      await db.job.updateMany({ where: { projectId: p.id }, data: { status: 'FAILED' } });
      expect((await ask({})).statusCode).toBe(202);
      expect(await fixesOf()).toBeUndefined();
      await db.job.updateMany({ where: { projectId: p.id }, data: { status: 'FAILED' } });
      const use = await ask({ useInEpisode: true });
      expect([use.statusCode, use.json().message]).toEqual([409, expect.stringMatching(/Nothing was started/)]);
      expect(await jobs()).toHaveLength(3);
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

  it('takes a request to draw a thing of the cast library again, shows it with the library, and takes it back (KI-966)', async () => {
    const { c, app } = await start(false);
    try {
      await seedAnimationLibrary(db);
      const ref = HISTORY_ECONOMICS_CHANNEL.slug;
      const { item } = await (await CastLibrary.forChannel({ db, providers: c.providers }, ref)).ensureProp({ key: 'cart', name: 'Cart', description: 'a wooden cart' });
      const url = `/api/channels/${ref}/cast/redraw`;
      const shown = async () => (await app.inject({ method: 'GET', url: `/api/channels/${ref}/cast` })).json().props[0].redraw;
      expect(await shown()).toEqual({ asked: null, tried: null });
      const asked = await app.inject({ method: 'POST', url, payload: { kind: 'prop', id: item.id, note: 'it has three wheels' } });
      expect(asked.statusCode).toBe(200);
      expect(await shown()).toEqual({ asked: { note: 'it has three wheels', at: expect.any(String) }, tried: null });
      expect((await app.inject({ method: 'POST', url, payload: { kind: 'prop', id: item.id } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url, payload: { kind: 'set', id: item.id, note: 'wrong table' } })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url, payload: { kind: 'prop', id: item.id, note: null } })).statusCode).toBe(200);
      expect(await shown()).toEqual({ asked: null, tried: null });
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
      expect((await app.inject({ method: 'GET', url: '/api/music/emporium/import' })).json()).toMatchObject({ running: false, total: 0, refused: 0, stopped: null });
    } finally {
      await app.close();
      await c.close();
    }
  });

  it("lists the Emporium's tracks with the fields an upload prefills; an upload of one is that track, stored once (SOUND-2)", async () => {
    const { c, app } = await start(false);
    try {
      await seedAnimationLibrary(db);
      const url = `/api/music/emporium/tracks?channel=${HISTORY_ECONOMICS_CHANNEL.slug}`;
      const list = (await app.inject({ method: 'GET', url })).json();
      expect(list).toMatchObject({ page: 'https://pmmusic.pro/downloads/', maxTrackBytes: 250 * 1024 * 1024 });
      expect(list.tracks).toHaveLength(28);
      const swan = list.tracks.find((t: { key: string }) => t.key === 'the-swan');
      expect(swan).toEqual({
        key: 'the-swan',
        title: 'The Swan (Saint-Saëns)',
        album: 'Classical Music Recordings (2026)',
        listed: '3:31',
        url: 'https://pmmusic.pro/wp-content/uploads/2026/11/The-Swan-Cello-PM-Music.wav',
        fileName: 'The-Swan-Cello-PM-Music.wav',
        estimatedBytes: 60_768_000,
        inLibrary: false,
        eligible: true,
        fields: expect.objectContaining({ source: 'EMPORIUM', sourceKey: 'emporium:the-swan', title: 'The Swan (Saint-Saëns)', attribution: expect.stringMatching(/^Music: The Swan \(Saint-Saëns\) — /) }),
      });
      expect(list.tracks.find((t: { key: string }) => t.key === 'grand-opening').eligible).toBe(false);
      expect((await app.inject({ method: 'GET', url: '/api/music/emporium/tracks' })).json().tracks[0].eligible).toBeNull();

      const upload = (meta: unknown) => app.inject({ method: 'POST', url: `/api/music/tracks?meta=${encodeURIComponent(JSON.stringify(meta))}`, headers: { 'content-type': 'audio/x-wav' }, payload: Buffer.from(wav(1)) });
      const first = await upload(swan.fields);
      expect(first.statusCode).toBe(201);
      expect(first.json().track).toMatchObject({ source: 'EMPORIUM', sourceKey: 'emporium:the-swan', title: 'The Swan (Saint-Saëns)', originUrl: swan.url, tones: ['melancholy', 'wonder'] });
      const again = await upload(swan.fields);
      expect(again.statusCode).toBe(200);
      expect(again.json()).toMatchObject({ created: false, track: { id: first.json().track.id } });
      expect((await app.inject({ method: 'GET', url })).json().tracks.find((t: { key: string }) => t.key === 'the-swan').inLibrary).toBe(true);
    } finally {
      await app.close();
      await c.close();
    }
  });

  describe('an Emporium import the site refuses', () => {
    afterEach(() => vi.unstubAllGlobals());

    it("records each refused download, stops after three in a row, and says why (SOUND-2)", async () => {
      const asked: string[] = [];
      vi.stubGlobal('fetch', async (u: string | URL) => {
        asked.push(String(u));
        return new Response('blocked', { status: 403 });
      });
      const providers = createProviders(ALL_MOCK);
      // Real-looking storage: the import is refused on MOCK storage before any download.
      const storage = Object.create(providers.storage, { info: { value: { ...providers.storage.info, mock: false } } });
      const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
      const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...providers, storage } });
      const app = await buildApp(c);
      try {
        const only = ['sugar-plum-fairy', 'bach-prelude-in-c', 'the-swan', 'clair-de-lune', 'blue-danube'];
        const started = await app.inject({ method: 'POST', url: `/api/music/emporium/import?only=${only.join(',')}` });
        expect(started.statusCode).toBe(202);
        let p = started.json();
        for (let i = 0; i < 100 && p.running; i++) {
          await new Promise((r) => setTimeout(r, 20));
          p = (await app.inject({ method: 'GET', url: '/api/music/emporium/import' })).json();
        }
        expect(p).toMatchObject({ running: false, total: 5, done: 3, imported: 0, skipped: 0, refused: 3, stopped: "the site refused the server's download 3 times in a row" });
        expect(p.failed).toEqual(only.slice(0, 3).map((key) => ({ key, refused: true, error: expect.stringMatching(/^The site refused the server's download \(HTTP 403\) of https:\/\/pmmusic\.pro\/wp-content\/uploads\//) })));
        expect(asked).toHaveLength(3);
        expect(await db.musicTrack.count()).toBe(0);
      } finally {
        await app.close();
        await c.close();
      }
    });
  });
});
