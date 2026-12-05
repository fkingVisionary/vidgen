import { seedAnimationLibrary, seedSayWhat } from '@docengine/animation';
import { readFileSync } from 'node:fs';
import { SAY_WHAT_CHANNEL, decideCostume, registerGeneratedCostume } from '@docengine/channel';
import { pino } from 'pino';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { previewWords, type ThumbnailPreviewView } from './thumbnail-preview.ts';

/**
 * The Sample page's thumbnail preview (THUMB-1, SW-035) against a real database with the MOCK providers: both styles
 * for the sample's story or a topic, one MOCK painting recorded on the sample project's ledger within its $0.30 cap,
 * the words the owner types held to each style's count. No paid provider is called.
 */

const db = useTestDatabase();

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  await seedAnimationLibrary(db, c.providers.storage);
  const seeded = await seedSayWhat(db, c.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
  if (seeded.skipped) throw new Error(seeded.reason);
  return { c, app: await buildApp(c) };
}

describe('the thumbnail preview', () => {
  it('draws both styles for a topic with one MOCK painting on the sample project, within the cap', async () => {
    const { c, app } = await start();
    try {
      const url = `/api/channels/${SAY_WHAT_CHANNEL.slug}/thumbnail-preview`;
      const before = (await app.inject({ method: 'GET', url })).json<ThumbnailPreviewView>();
      expect(before).toMatchObject({ capUsd: 0.3, estimateUsd: 0, story: 'The Dancing Plague', refused: null, mock: { image: true }, preview: null });
      expect(before.costumes.map((x) => x.key)).toContain('detective-fedora');

      const res = await app.inject({ method: 'POST', url, payload: { topic: 'The Great Hanoi Rat Hunt', words: 'The rat bounty backfired', bigWords: 'Rat farms', costume: 'miner-helmet' } });
      expect(res.statusCode).toBe(200);
      const view = res.json<ThumbnailPreviewView>();
      expect(view.preview).toMatchObject({ subject: 'The Great Hanoi Rat Hunt', costume: 'miner-helmet', scene: { source: 'painted', mock: true }, spentUsd: 0, maxCostUsd: 0.3 });
      expect(view.preview!.scene.note).toMatch(/^MOCK painted scene/);
      expect(view.preview!.thumbnails.map((t) => [t.layout, t.name, t.text])).toEqual([
        ['banner-scene', 'Banner over the scene', 'The rat bounty backfired'],
        ['big-reaction', 'Big reaction', 'Rat farms'],
      ]);
      for (const t of view.preview!.thumbnails) {
        const png = (await app.inject({ method: 'GET', url: t.url })).rawPayload;
        expect(await sharp(png).metadata()).toMatchObject({ width: 1280, height: 720, format: 'png' });
      }
      // One painting, in the ledger of the channel's sample project, under the Packager's task.
      const sample = await db.project.findFirstOrThrow({ where: { channelId: before.channel.id, metadata: { path: ['sample', 'channelId'], equals: before.channel.id } } });
      const calls = await db.providerCall.findMany({ where: { projectId: sample.id } });
      expect(calls.map((x) => [x.operation, x.isMock, (x.request as { task?: string }).task])).toEqual([['image.generate', true, 'studio.package.scene']]);

      // Words of the wrong count, and a cap above the limit: refused before anything is painted.
      expect((await app.inject({ method: 'POST', url, payload: { bigWords: 'Three words here' } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url, payload: { maxCostUsd: 0.5 } })).statusCode).toBe(400);
      expect(await db.providerCall.count({ where: { projectId: sample.id } })).toBe(1);

      // The sample's story when no topic is typed.
      const again = (await app.inject({ method: 'POST', url, payload: {} })).json<ThumbnailPreviewView>();
      expect(again.preview).toMatchObject({ subject: 'The Dancing Plague (Strasbourg, 1518)', costume: null });
      expect(again.preview!.thumbnails.map((t) => t.text)).toEqual(['The Dancing Plague', 'Dancing']);
    } finally {
      await app.close();
      await c.close();
    }
  }, 60_000);

  it('wears a designed costume of the library (COSTUME-2), and refuses a removed or unknown one', async () => {
    const { c, app } = await start();
    try {
      const url = `/api/channels/${SAY_WHAT_CHANNEL.slug}/thumbnail-preview`;
      const channelId = (await app.inject({ method: 'GET', url })).json<ThumbnailPreviewView>().channel.id;
      // MOCK: a hand-made piece stands in for a designed one.
      const svg = readFileSync('brand/say-what/costumes/costume_aviator-cap.svg', 'utf8');
      const base = { svg, topic: 'The air mail', providerCallIds: [], costUsd: 0, judgeNotes: [], requestedFor: 'test', mock: true, generator: 'drawn' };
      await registerGeneratedCostume(db, c.providers.storage, channelId, { ...base, key: 'gen-air-mail-pilots-helmet', name: "an air-mail pilot's helmet" });
      await registerGeneratedCostume(db, c.providers.storage, channelId, { ...base, key: 'gen-mail-sack', name: 'a mail sack' });
      await decideCostume(db, channelId, 'gen-mail-sack', 'remove', 'owner');
      const view = (await app.inject({ method: 'GET', url })).json<ThumbnailPreviewView>();
      expect(view.costumes).toContainEqual({ key: 'gen-air-mail-pilots-helmet', name: "An air-mail pilot's helmet (designed)" });
      expect(view.costumes.map((x) => x.key)).not.toContain('gen-mail-sack');

      const res = await app.inject({ method: 'POST', url, payload: { topic: 'The night air mail', costume: 'gen-air-mail-pilots-helmet' } });
      expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
      expect(res.json<ThumbnailPreviewView>().preview).toMatchObject({ costume: 'gen-air-mail-pilots-helmet' });
      expect((await app.inject({ method: 'POST', url, payload: { costume: 'gen-mail-sack' } })).statusCode).toBe(409);
      expect((await app.inject({ method: 'POST', url, payload: { costume: 'gen-no-such-thing' } })).statusCode).toBe(404);
      expect((await app.inject({ method: 'POST', url, payload: { costume: 'Not A Key!' } })).statusCode).toBe(400);
    } finally {
      await app.close();
      await c.close();
    }
  }, 60_000);

  it("takes the subject's first words when none are typed", () => {
    expect(previewWords('Diocletian and the price of everything')).toEqual({ banner: 'Diocletian and the price', big: 'Diocletian' });
    expect(previewWords('Kipper')).toEqual({ banner: 'Kipper Say what?', big: 'Kipper' });
  });
});
