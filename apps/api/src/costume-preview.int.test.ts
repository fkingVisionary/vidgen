import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { seedAnimationLibrary, seedSayWhat } from '@docengine/animation';
import { SAY_WHAT_CHANNEL, SAY_WHAT_COSTUME_FILES, brandRole, costumeLibrary } from '@docengine/channel';
import { COSTUME_DRAW_TASK, COSTUME_JUDGE_TASK } from '@docengine/judge';
import { ALL_MOCK, MockAIProvider, createProviders, type ProviderSet } from '@docengine/providers';
import { pino } from 'pino';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import type { CostumePreviewView } from './costume-preview.ts';
import { createContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The Sample page's Costume preview (COSTUME-2) against a real database with the MOCK providers. Every answer is MOCK:
 * the drawing model's answer is a hand-made library piece standing in for a drawing, the Judge's a scripted verdict,
 * the image edit the MOCK image provider's placeholder (which the identity check refuses, as it should). Nothing is
 * called and nothing is paid. The candidates of both designers, their scores and costs, the pick, the ledger on the
 * sample project within the $0.60 cap, and keeping one into the library, approved.
 */

const db = useTestDatabase();
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const handMade = (key: string) => readFileSync(`${ROOT}${SAY_WHAT_COSTUME_FILES.find((f) => f.role === brandRole.costume(key))!.path}`, 'utf8');
const scores = (n: number) => ({ onModel: n, readsAtPhoneSize: n, fitsTheme: n, craft: n, faceClear: n });

/** MOCK answers, the same for every call of a task (the MOCK AI answers each task from one fixture). */
const FIXTURES = {
  [COSTUME_DRAW_TASK]: { antennae: /data-antennae="under"/.test(handMade('aviator-cap')) ? 'under' : 'over', svg: handMade('aviator-cap'), notes: 'MOCK: the hand-made aviator cap standing in for a drawing' },
  [COSTUME_JUDGE_TASK]: { candidates: [...'ABCDEFGH'].map((label, i) => ({ label, scores: scores(i === 1 ? 9 : 8), clean: true, notes: ['MOCK: bigger goggles'] })) },
};

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai: new MockAIProvider(FIXTURES) };
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers });
  await seedAnimationLibrary(db, c.providers.storage);
  const seeded = await seedSayWhat(db, c.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
  if (seeded.skipped) throw new Error(seeded.reason);
  return { c, app: await buildApp(c), channelId: seeded.channelId };
}

describe('the Costume preview', () => {
  it('makes candidates with each designer, judges them, picks the best above the bar within the cap, and keeps one into the library', async () => {
    const { c, app, channelId } = await start();
    try {
      const url = `/api/channels/${SAY_WHAT_CHANNEL.slug}/costume-preview`;
      const before = (await app.inject({ method: 'GET', url })).json<CostumePreviewView>();
      expect(before).toMatchObject({ capUsd: 0.6, bar: { min: 6, mean: 7.5 }, refused: null, mock: { ai: true, image: true }, preview: null });
      expect(before.designers.map((d) => [d.designer, d.available])).toEqual([
        ['drawn', true],
        ['painted', true],
      ]);
      expect(Object.keys(before.rubric)).toEqual(['onModel', 'readsAtPhoneSize', 'fitsTheme', 'craft', 'faceClear']);

      // A cap above the limit and a topic too short: refused before anything is made.
      expect((await app.inject({ method: 'POST', url, payload: { topic: 'The air mail', maxCostUsd: 0.9 } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url, payload: { topic: 'x' } })).statusCode).toBe(400);

      const res = await app.inject({ method: 'POST', url, payload: { topic: 'The pilots who flew the US air mail at night, 1920s', costume: "a 1920s air-mail pilot's leather helmet" } });
      expect(res.statusCode, res.body.slice(0, 400)).toBe(200);
      const run = res.json<CostumePreviewView>().preview!;
      expect(run).toMatchObject({ topic: 'The pilots who flew the US air mail at night, 1920s', costume: "a 1920s air-mail pilot's leather helmet", maxCostUsd: 0.6, mock: true, unavailable: [] });
      expect(run.spentUsd).toBeLessThanOrEqual(0.6);
      const drawn = run.candidates.filter((x) => x.designer === 'drawn');
      const painted = run.candidates.filter((x) => x.designer === 'painted');
      // Three drawn candidates and their improvement; the painted ones made too, and refused by the identity check on
      // the MOCK placeholder (never shown, never kept).
      expect(drawn.filter((x) => x.round === 'first')).toHaveLength(3);
      expect(drawn.filter((x) => x.round === 'improved')).toHaveLength(1);
      expect(painted.length).toBeGreaterThan(0);
      for (const p of painted) expect(p).toMatchObject({ passed: false, canKeep: false, sheetUrl: null });
      for (const d of drawn) expect(d).toMatchObject({ passed: true, scores: expect.objectContaining({ onModel: expect.any(Number) }), canKeep: true });
      // The pick: the Judge's best (B scored 9 in the MOCK verdict).
      expect(run.pick).toBe('B');
      const sheet = (await app.inject({ method: 'GET', url: drawn[0]!.sheetUrl! })).rawPayload;
      expect(await sharp(sheet).metadata()).toMatchObject({ format: 'png' });

      // On the ledger of the channel's sample project, each call MOCK and under the costume's tasks.
      const sample = await db.project.findFirstOrThrow({ where: { channelId, metadata: { path: ['sample', 'channelId'], equals: channelId } } });
      const calls = await db.providerCall.findMany({ where: { projectId: sample.id } });
      expect(new Set(calls.map((x) => (x.request as { task?: string }).task))).toEqual(new Set([COSTUME_DRAW_TASK, COSTUME_JUDGE_TASK, 'studio.costume.paint']));
      expect(calls.every((x) => x.isMock)).toBe(true);

      // Keep the pick: registered in the library, approved, who kept it written on it; not kept twice.
      const kept = await app.inject({ method: 'POST', url: `${url}/keep`, payload: { previewId: run.id, label: 'B' } });
      expect(kept.statusCode, kept.body.slice(0, 400)).toBe(200);
      const after = kept.json<CostumePreviewView>().preview!;
      const b = after.candidates.find((x) => x.label === 'B')!;
      expect(b).toMatchObject({ canKeep: false, kept: expect.stringMatching(/^gen-/) });
      const entry = (await costumeLibrary(db, channelId)).find((e) => e.key === b.kept);
      expect(entry).toMatchObject({ status: 'approved', origin: 'generated' });
      expect([404, 409]).toContain((await app.inject({ method: 'POST', url: `${url}/keep`, payload: { previewId: run.id, label: 'B' } })).statusCode);
      // A painted candidate that did not pass is never kept.
      expect([404, 409]).toContain((await app.inject({ method: 'POST', url: `${url}/keep`, payload: { previewId: run.id, label: painted[0]!.label } })).statusCode);
    } finally {
      await app.close();
      await c.close();
    }
  }, 120_000);
});
