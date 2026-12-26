import { randomUUID } from 'node:crypto';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import {
  DEFAULT_DELIVERY,
  SUGGESTIONS_FAILED,
  spokenWordCount,
  type ApprovedNamesView,
  type SuggestedNamesView,
  type VoicePlanView,
  type VoiceView,
} from '@docengine/core';
import { PRONUNCIATION_ESTIMATE_USD, PRONUNCIATION_TASK } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * How names are said, through the voice routes on the production wiring (KI-993): the tap that asks for suggestions
 * (what it costs, one call for two pages, a call that fails), and the tap that approves several names as the page
 * showed them. A scripted model, MOCK providers otherwise, a real database: nothing is paid.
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

const ENV = {
  DATABASE_URL: process.env.TEST_DATABASE_URL!,
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  WEB_DIST_DIR: '/nonexistent',
};

interface Start {
  level?: 'L0' | 'L1';
  env?: Record<string, string>;
  mock?: boolean;
  /** The names the approved script says (default: every one). */
  says?: string[];
}

/** An approved script of one block that says these names. */
async function scripted(projectId: string, names: string[]) {
  const text = `The road went by ${names.join(', then by ')}, and nobody looked back.`;
  const words = { wordCount: spokenWordCount(text), estimatedDurationSec: 20 };
  const lv = { projectId, language: 'en' };
  const { id: languageVersionId } = await db.languageVersion.upsert({
    where: { projectId_language: lv },
    create: lv,
    update: {},
  });
  const { id: scriptId } = await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } });
  const scene = { scriptId, sceneKey: 'seq-1', sortOrder: 0, sequenceNumber: 1, title: 'The road (test)' };
  const { id: sceneId } = await db.scene.create({ data: { ...scene, targetDurationSec: 20 } });
  const { id: narrationId } = await db.sceneNarration.create({ data: { sceneId, languageVersionId, text, ...words } });
  const visual = { intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: '' };
  const block = { scriptId, narrationId, blockKey: '1.1', sortOrder: 0, text, generatedText: text, ...words };
  await db.scriptBlock.create({ data: { ...block, infoClass: 'DOCUMENTED', delivery: DEFAULT_DELIVERY, visual } });
}

/**
 * The app with a scripted model (`mock`: the MOCK one), and a film in a channel at `level` with names to decide, which
 * its approved script says.
 */
async function start(terms: string[], o: Start = {}) {
  const ai = new FakeStudioAI();
  if (o.mock) Object.assign(ai, { info: { ...ai.info, mock: true } });
  const env = parseEnv({ ...ENV, ...o.env });
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  const app = await buildApp(c);
  open.push({ app, c });
  const guide = sayWhatGuide(SAY_WHAT_PROFILE);
  await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories', guide }, 'test');
  const channel = await db.channel.update({ where: { slug: 'say-what' }, data: { autonomyLevel: o.level ?? 'L0' } });
  const film = await c.projects.createProject({ title: 'Tulips (test)', topic: 'Tulip mania' }, 'test');
  await db.project.update({ where: { id: film.id }, data: { channelId: channel.id } });
  await scripted(film.id, o.says ?? terms);
  const detected = { projectId: film.id, language: 'en', kind: 'PLACE', source: 'DETECTED' };
  await db.voicePronunciation.createMany({ data: terms.map((term) => ({ ...detected, term })) });
  const url = `/api/projects/${film.id}/voice`;
  const voice = async () => (await app.inject({ method: 'GET', url })).json<VoiceView>();
  const post = (path: 'suggest' | 'approve', payload?: object) =>
    app.inject({ method: 'POST', url: `${url}/pronunciations/${path}`, ...(payload ? { payload } : {}) });
  const row = (term: string) => db.voicePronunciation.findFirstOrThrow({ where: { projectId: film.id, term } });
  const calls = () => ai.calls[PRONUNCIATION_TASK] ?? 0;
  return { ai, c, app, film, voice, post, row, calls };
}

const answer = (term: string, pronunciation: string | null, confidence = 0.97) =>
  ({ term, method: pronunciation ? 'ALIAS' : 'DEFAULT', pronunciation, confidence, note: 'Known (test).' }) as const;

describe('suggestions for how names are said (KI-993)', () => {
  it('at Manual: the price first, one paid call on the tap, a suggestion for each name, nothing decided', async () => {
    const s = await start(['Alkmaar', 'Haarlem']);
    const before = await s.voice();
    // The price is the constant the pass's own budget check uses.
    expect(before.names).toEqual({
      without: 2,
      asks: 2,
      estimateUsd: PRONUNCIATION_ESTIMATE_USD,
      mock: false,
      approves: false,
      onItsWay: false,
      failed: false,
      unanswered: [],
    });
    expect(s.calls()).toBe(0);

    s.ai.pronunciations.push({ terms: [answer('Alkmaar', null), answer('Haarlem', 'HAR-lem', 0.6)] });
    // While the call is out, a second page's tap is told so, and that page shows it too.
    let second: SuggestedNamesView | null = null;
    let shown: VoiceView | null = null;
    s.ai.whilePronouncing = async () => {
      second = (await s.post('suggest')).json();
      shown = await s.voice();
    };
    const res = await s.post('suggest');
    expect(res.statusCode, res.body).toBe(200);
    const both = ['Alkmaar', 'Haarlem'];
    expect(res.json<SuggestedNamesView>()).toEqual({ onItsWay: false, suggested: both, approved: [] });
    expect(second).toEqual({ onItsWay: true, suggested: [], approved: [] });
    expect(shown!.names).toMatchObject({ onItsWay: true, without: 2 });
    expect(s.calls()).toBe(1);

    const after = await s.voice();
    expect(after.names).toMatchObject({ without: 0, asks: 0, onItsWay: false });
    expect(after.pronunciations.map((p) => [p.term, p.status, p.proposal?.saying])).toEqual([
      ['Alkmaar', 'PENDING', 'Say it as it is written'],
      ['Haarlem', 'PENDING', 'Say it like “HAR-lem”'],
    ]);
    // Sent again (its answer was lost): the suggestions are there, and nothing is asked for.
    expect((await s.post('suggest')).json<SuggestedNamesView>().suggested).toEqual(both);
    expect(s.calls()).toBe(1);
  });

  it('a call that failed says so in plain words, changes nothing, and can be tried again', async () => {
    const s = await start(['Alkmaar']);
    s.ai.pronounceDown = true;
    const res = await s.post('suggest');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'SUGGESTIONS_UNAVAILABLE', message: SUGGESTIONS_FAILED });
    const v = await s.voice();
    expect(v.names).toMatchObject({ failed: true, asks: 1, onItsWay: false });
    expect(v.pronunciations[0]).toMatchObject({ status: 'PENDING', updatedBy: null });
    expect(v.pronunciations[0]!.proposal ?? null).toBeNull();
    // The name can be decided by hand all the same, and then nothing is said about suggestions any more.
    const payload = { method: 'ALIAS', pronunciation: 'ALK-mar', status: 'APPROVED' };
    const url = `/api/voice/pronunciations/${v.pronunciations[0]!.id}`;
    expect((await s.app.inject({ method: 'PATCH', url, payload })).statusCode).toBe(200);
    expect((await s.voice()).names).toBeUndefined();
    const none = await s.post('suggest');
    expect(none.statusCode).toBe(409);
    expect(none.json<{ message: string }>().message).toBe(
      'No recording waits for a name here: there is nothing to suggest',
    );
  });

  it('where the budget has no room nothing is asked for, and the answer says how to go on', async () => {
    const s = await start(['Alkmaar'], { env: { STUDIO_MAX_VIDEO_COST_USD: '0.5' } });
    const spent = { kind: 'AI', provider: 'test', operation: 'x', status: 'SUCCEEDED', actualCostUsd: 0.46 } as const;
    await db.providerCall.create({ data: { ...spent, projectId: s.film.id } });
    const res = await s.post('suggest');
    expect(res.statusCode).toBe(409);
    expect(res.json<{ message: string }>().message).toBe(
      '“Tulips (test)” has $0.04 left of its budget, and suggestions cost about $0.05: none was asked for. ' +
        'You can still decide each name yourself.',
    );
    expect(s.calls()).toBe(0);
  });

  it('at L1 with the Autopilot on, the names it is sure of are decided, as the page said before the tap', async () => {
    const s = await start(['Alkmaar', 'Haarlem'], { level: 'L1', env: { AUTOPILOT_ENABLED: 'true' } });
    expect((await s.voice()).names).toMatchObject({ approves: true });
    s.ai.pronunciations.push({ terms: [answer('Alkmaar', null), answer('Haarlem', 'HAR-lem', 0.6)] });
    const done = (await s.post('suggest')).json<SuggestedNamesView>();
    expect(done).toEqual({ onItsWay: false, suggested: ['Haarlem'], approved: ['Alkmaar'] });
    expect(await s.row('Alkmaar')).toMatchObject({ status: 'APPROVED', updatedBy: 'judge' });
  });

  it('asks only about the names a recording waits for: none the voice profile says, nor one of an old script', async () => {
    const s = await start(['Alkmaar', 'Haarlem', 'Leiden'], { says: ['Alkmaar', 'Haarlem'] });
    const rule = { term: 'Haarlem', method: 'ALIAS' as const, pronunciation: 'HAR-lem' };
    const fields = { pronunciation: { rules: [rule] } };
    const { familyId } = await s.c.voice.createProfileFamily({ name: 'Narrator (test)', fields }, 'owner');
    await s.c.voice.setSelection(s.film.id, { familyId, revision: 0 }, 'owner');
    const waitsFor = async () => {
      const payload = { scope: { kind: 'FULL' }, options: {} };
      const res = await s.app.inject({ method: 'POST', url: `/api/projects/${s.film.id}/voice/plan`, payload });
      expect(res.statusCode, res.body).toBe(200);
      return res.json<VoicePlanView>().unresolvedPronunciations;
    };
    // The page counts what the recording itself waits for.
    expect(await waitsFor()).toEqual(['Alkmaar']);
    const before = await s.voice();
    expect(before.names).toMatchObject({ without: 1, asks: 1 });
    const why = (v: VoiceView) => Object.fromEntries(v.pronunciations.map((p) => [p.term, p.notNeeded]));
    expect(why(before)).toEqual({
      Alkmaar: null,
      Haarlem: { ruleSays: 'Say it like “HAR-lem”' },
      Leiden: { ruleSays: null },
    });

    s.ai.pronunciations.push({ terms: [answer('Alkmaar', null)] });
    const done = (await s.post('suggest')).json<SuggestedNamesView>();
    expect(done).toEqual({ onItsWay: false, suggested: ['Alkmaar'], approved: [] });
    expect((await s.voice()).pronunciations.filter((p) => p.proposal).map((p) => p.term)).toEqual(['Alkmaar']);
    const { id } = await s.row('Alkmaar');
    await s.post('approve', { names: [{ id, method: 'DEFAULT', pronunciation: null }] });
    expect(await waitsFor()).toEqual([]);

    // Two names are still open, and nothing is offered or paid for: no recording waits for them.
    expect((await s.voice()).names).toBeUndefined();
    expect((await s.post('suggest')).statusCode).toBe(409);
    expect(s.calls()).toBe(1);
    // With no approved script no recording waits for any, and none is asked about.
    await db.script.updateMany({ where: { projectId: s.film.id }, data: { status: 'SUPERSEDED' } });
    await db.voicePronunciation.updateMany({ where: { id }, data: { status: 'PENDING', updatedBy: null } });
    expect(why(await s.voice())).toMatchObject({ Alkmaar: { ruleSays: null } });
    expect((await s.post('suggest')).statusCode).toBe(409);
    expect(s.calls()).toBe(1);
  });

  it('with a practice model there is no script to narrate: nothing is offered, and nothing is asked for', async () => {
    const s = await start(['Alkmaar'], { mock: true });
    expect(s.c.realStages).not.toContain('VOICE');
    const v = await s.voice();
    expect(v.names).toBeUndefined();
    expect(v.pronunciations.map((p) => p.term)).toEqual(['Alkmaar']);
    expect((await s.post('suggest')).statusCode).toBe(409);
    expect(s.calls()).toBe(0);
  });
});

describe('several names approved with one tap (KI-993)', () => {
  it('approves each as the page showed it, once, and leaves alone what somebody decided meanwhile', async () => {
    const s = await start(['Alkmaar', 'Haarlem', 'Leiden']);
    const [alkmaar, haarlem, leiden] = [await s.row('Alkmaar'), await s.row('Haarlem'), await s.row('Leiden')];
    const wrong = { method: 'ALIAS', pronunciation: 'LY-den', status: 'FLAGGED' } as const;
    await s.c.voice.updatePronunciation(leiden.id, wrong, 'owner');
    const payload = {
      names: [
        { id: alkmaar.id, method: 'DEFAULT', pronunciation: null },
        { id: haarlem.id, method: 'ALIAS', pronunciation: 'HAR-lem' },
        { id: leiden.id, method: 'DEFAULT', pronunciation: null },
      ],
    };
    const res = await s.post('approve', payload);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<ApprovedNamesView>()).toEqual({ approved: 2, changed: ['Leiden'] });
    expect(await s.row('Alkmaar')).toMatchObject({ status: 'APPROVED', method: 'DEFAULT', pronunciation: null });
    expect(await s.row('Haarlem')).toMatchObject({ status: 'APPROVED', method: 'ALIAS', pronunciation: 'HAR-lem' });
    expect(await s.row('Leiden')).toMatchObject({ status: 'FLAGGED', pronunciation: 'LY-den', updatedBy: 'owner' });
    // The same tap sent twice says the same, and writes nothing more.
    const written = await db.projectEvent.count({ where: { projectId: s.film.id } });
    expect((await s.post('approve', payload)).json<ApprovedNamesView>()).toEqual({ approved: 2, changed: ['Leiden'] });
    expect(await db.projectEvent.count({ where: { projectId: s.film.id } })).toBe(written);
    expect(s.calls()).toBe(0);
  });

  it("refuses a name that is not this project's, or has nothing to say, and changes none", async () => {
    const s = await start(['Alkmaar']);
    const { id } = await s.row('Alkmaar');
    const mine = { id, method: 'DEFAULT', pronunciation: null };
    const strange = { names: [mine, { ...mine, id: randomUUID() }] };
    expect((await s.post('approve', strange)).statusCode).toBe(404);
    expect((await s.post('approve', { names: [{ ...mine, method: 'ALIAS' }] })).statusCode).toBe(400);
    expect((await s.post('approve', { names: [] })).statusCode).toBe(400);
    expect(await s.row('Alkmaar')).toMatchObject({ status: 'PENDING', updatedBy: null });
  });
});
