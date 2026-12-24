import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import type { EpisodeReadinessView, TopicIdeasFreshView } from '@docengine/core';
import { MOCK_ERA_TOPIC_IDEAS, MOCK_TOPIC_IDEAS, TOPIC_IDEAS_ERA_PROMPT_VERSION, TOPIC_IDEAS_ERA_TASK, TOPIC_IDEAS_PROMPT_VERSION, TOPIC_IDEAS_TASK } from '@docengine/judge';
import { ALL_MOCK, ProviderError, createProviders, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo, type TextGenerationResult } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * The channel's topic ideas (TOPICS-1) on the production wiring, behind EPISODES_ENABLED: readiness carries them and
 * starts a set in the background (the MOCK AI answers with its registered placeholders, labelled MOCK), the refill
 * rule (fewer than five unused topics starts one set, never two at once), "Fresh ideas" (POST), and a bad answer
 * asked again once, then refused in plain words. A scripted AI stands in where an answer must be held or bad; nothing
 * is paid. The channel here is Say What? without its era policy (a channel asked, checked and stored as before);
 * the last block is Say What? as it is now, with its era policy (ERA-1, SW-036): each topic with its era, the spread
 * checked, a lopsided set asked again once and then evened.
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

/** An AI provider answering topic ideas from a script, priced like a real one; `hold()` keeps its answers until released. */
class ScriptedTopicAI implements AIProvider {
  readonly info: ProviderInfo = {
    kind: 'AI',
    name: 'scripted-ai',
    mock: false,
    rates: [
      { provider: 'scripted-ai', unit: 'INPUT_TOKENS', usdPerUnit: 4e-6 },
      { provider: 'scripted-ai', unit: 'OUTPUT_TOKENS', usdPerUnit: 2e-5 },
    ],
  };
  readonly answers: unknown[] = [];
  readonly requests: { task: string; system: string; prompt: string; model?: string }[] = [];
  private gate: Promise<void> | null = null;

  queue(...answers: unknown[]): this {
    this.answers.push(...answers);
    return this;
  }

  /** Holds every answer until the returned function is called. */
  hold(): () => void {
    let release!: () => void;
    this.gate = new Promise((r) => (release = r));
    return () => {
      this.gate = null;
      release();
    };
  }

  async generateText(): Promise<TextGenerationResult> {
    throw new ProviderError('scripted-ai', 'objects only (test)', false);
  }

  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.requests.push({ task: req.task, system: req.system ?? '', prompt: req.messages.map((m) => m.content).join('\n'), ...(req.model ? { model: req.model } : {}) });
    if (this.gate) await this.gate;
    const next = this.answers.shift();
    if (next === undefined) throw new ProviderError('scripted-ai', 'no scripted answer left (test)', false);
    // 2,000 tokens in and 500 out: $0.008 + $0.01 = $0.018 a call by the rates above.
    const meta = { provider: 'scripted-ai', model: 'scripted-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: 2_000 }, { unit: 'OUTPUT_TOKENS' as const, quantity: 500 }] };
    const parsed = req.schema.safeParse(next);
    // As a provider's structured output that does not match: billed, and retryable.
    if (!parsed.success) throw new ProviderError('scripted-ai', `the answer does not match ${req.schemaName}`, true, { meta });
    return { object: parsed.data, meta };
  }
}

const TOPICS = [
  'Fixes that made things worse',
  'Wars over the strangest things',
  'Disasters caused by something ordinary',
  'Hoaxes that fooled the world',
  'Tiny mistakes that cost a fortune',
  'When money went mad',
  'Discoveries made by accident',
  'Legends that turned out to be real',
  'Lost ships found long after',
  'Places almost no one may visit',
  'Famous brands with strange beginnings',
  'Jobs that no longer exist',
  'Myths most people still believe',
  'Get-rich manias that collapsed',
  'Inventions that arrived too early',
];

async function start(o: { env?: Record<string, string>; ai?: AIProvider } = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model', ...o.env });
  // Without `ai`, the providers are the container's own (every one MOCK, the MOCK AI with its registered fixtures).
  const c = createContainer(env, pino({ level: 'silent' }), { db, ...(o.ai ? { providers: { ...createProviders(ALL_MOCK), ai: o.ai } } : {}) });
  const app = await buildApp(c);
  open.push({ app, c });
  const readiness = async (slug = 'say-what') => {
    const res = await app.inject({ method: 'GET', url: `/api/channels/${slug}/episodes/readiness` });
    expect(res.statusCode, res.body.slice(0, 400)).toBe(200);
    return res.json<EpisodeReadinessView>().topicIdeas;
  };
  const fresh = (slug = 'say-what') => app.inject({ method: 'POST', url: `/api/channels/${slug}/topic-ideas`, payload: {} });
  /** Reads readiness until no set is being made. */
  const settled = async (slug = 'say-what') => {
    for (let i = 0; i < 500; i++) {
      const t = await readiness(slug);
      if (!t.making) return t;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('the topic ideas were still being made');
  };
  return { c, app, readiness, fresh, settled };
}

/** Say What? without its era policy: how any channel without one is asked, checked and stored, as before ERA-1. */
const { era: _era, ...commissioningBefore } = SAY_WHAT_PROFILE.editorial!.commissioning!;
const NO_ERA = { ...SAY_WHAT_PROFILE, editorial: { ...SAY_WHAT_PROFILE.editorial!, commissioning: commissioningBefore } };
const sayWhat = (slug = 'say-what', profile: typeof SAY_WHAT_PROFILE = NO_ERA) => createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(profile) }, 'test');
const topicCalls = () => db.providerCall.findMany({ where: { operation: 'generateObject' }, orderBy: { startedAt: 'asc' } });

describe('topic ideas on readiness', () => {
  it('with the MOCK AI: none at first and a set being made in the background, then fifteen MOCK topics, one ledger row, and no second set', async () => {
    const s = await start();
    const ch = await sayWhat();
    expect(await db.channelTopicIdeas.count()).toBe(0);
    // The first read answers at once: nothing yet, a set being made.
    expect(await s.readiness()).toEqual({ topics: [], generatedAt: null, making: true, failed: false, mock: false, costUsd: null });
    const after = await s.settled();
    expect(after).toMatchObject({ topics: MOCK_TOPIC_IDEAS.topics, making: false, failed: false, mock: true, costUsd: 0 });
    expect(after.topics).toHaveLength(15);
    expect(after.topics.every((t) => t.startsWith('MOCK '))).toBe(true);
    expect(Date.parse(after.generatedAt!)).not.toBeNaN();
    const calls = await topicCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ kind: 'AI', provider: 'mock', isMock: true, status: 'SUCCEEDED', costBasis: 'MOCK', projectId: null, jobId: null, request: expect.objectContaining({ task: TOPIC_IDEAS_TASK, channel: 'say-what', count: 15, promptVersion: TOPIC_IDEAS_PROMPT_VERSION }) });
    expect(calls[0]!.request).not.toHaveProperty('era');
    // Stored as before: the topics, strings only.
    expect((await db.channelTopicIdeas.findUniqueOrThrow({ where: { channelId: ch.channelId } })).topics).toEqual(MOCK_TOPIC_IDEAS.topics);
    expect(after).not.toHaveProperty('eras');
    expect(await db.channelTopicIdeas.findUniqueOrThrow({ where: { channelId: ch.channelId } })).toMatchObject({ mock: true, model: 'mock-model', makingSince: null, failedAt: null, requestedBy: 'dashboard' });
    // Read again: the stored set, nothing made.
    expect((await s.readiness()).topics).toEqual(after.topics);
    expect(await topicCalls()).toHaveLength(1);
  });

  it('starts nothing for a channel that cannot start an episode (archived, or one already being pitched)', async () => {
    const s = await start();
    const ch = await sayWhat();
    await db.channel.update({ where: { id: ch.channelId }, data: { status: 'ARCHIVED' } });
    expect(await s.readiness()).toEqual({ topics: [], generatedAt: null, making: false, failed: false, mock: false, costUsd: null });
    await sayWhat('say-what-2');
    expect((await s.app.inject({ method: 'POST', url: '/api/channels/say-what-2/episodes/pitch', payload: {} })).statusCode).toBe(201);
    expect((await s.readiness('say-what-2')).making).toBe(false);
    expect(await topicCalls()).toHaveLength(0);
  });

  it("starts nothing for a read that comes from another site: it is answered, and a set is made only once the studio's own page reads", async () => {
    const s = await start();
    await sayWhat();
    const from = async (site: string) => {
      const res = await s.app.inject({ method: 'GET', url: '/api/channels/say-what/episodes/readiness', headers: { 'sec-fetch-site': site } });
      expect(res.statusCode, res.body.slice(0, 400)).toBe(200);
      return res.json<EpisodeReadinessView>().topicIdeas;
    };
    // A picture or a link on someone else's page (the browser sends the password it holds), or the address typed in.
    for (const site of ['cross-site', 'same-site', 'none']) expect(await from(site), site).toMatchObject({ topics: [], making: false });
    expect(await topicCalls()).toHaveLength(0);
    expect(await from('same-origin')).toMatchObject({ making: true });
    await s.settled();
    expect(await topicCalls()).toHaveLength(1);
  });

  it("leaves out the topics the channel's episodes were pitched with; fewer than five unused starts one set (never two at once) with the Ideas agent's model", async () => {
    const ai = new ScriptedTopicAI();
    const s = await start({ ai, env: { IDEAS_MODEL: 'ideas-model' } });
    const ch = await sayWhat();
    // A set of six, made yesterday; two episodes were pitched with two of its topics (then turned down, so the channel can start another).
    await db.channelTopicIdeas.create({ data: { channelId: ch.channelId, topics: TOPICS.slice(0, 6), generatedAt: new Date(Date.now() - 86_400_000), mock: false, costUsd: 0.018, model: 'scripted-model' } });
    for (const topic of [TOPICS[0]!, TOPICS[3]!]) {
      const ep = await s.app.inject({ method: 'POST', url: '/api/channels/say-what/episodes/pitch', payload: { topic } });
      expect(ep.statusCode, ep.body).toBe(201);
      await db.episode.update({ where: { id: ep.json<{ id: string }>().id }, data: { status: 'DENIED' } });
    }
    const release = ai.hold();
    ai.queue({ topics: TOPICS.slice(5) });
    // Four unused (fewer than five): one set is started; two reads at once while it is made start no other.
    const [a, b] = await Promise.all([s.readiness(), s.readiness()]);
    for (const t of [a, b]) expect(t).toMatchObject({ topics: [TOPICS[1], TOPICS[2], TOPICS[4], TOPICS[5]], making: true, failed: false, costUsd: 0.018 });
    expect((await s.readiness()).making).toBe(true);
    expect(ai.requests).toHaveLength(1);
    const asked = ai.requests[0]!;
    expect(asked).toMatchObject({ task: TOPIC_IDEAS_TASK, model: 'ideas-model' });
    expect(asked.prompt).toMatch(new RegExp(`HAS USED[^\\n]*\\n(- .*\\n)*- ${TOPICS[0]}\\n`));
    expect(asked.prompt).toContain(`- ${TOPICS[3]}`);
    expect(asked.prompt).toMatch(/CURRENT LIST[^\n]*\n- Fixes that made things worse\n- Wars over the strangest things/);
    for (const s of SAY_WHAT_PROFILE.editorial!.subjects!) expect(asked.prompt).toContain(s);
    release();
    const after = await s.settled();
    // The new set: what the writer answered, less the one used topic it repeated (When money went mad is unused, so kept).
    expect(after).toMatchObject({ topics: TOPICS.slice(5), making: false, failed: false, mock: false, costUsd: 0.018 });
    expect(ai.requests).toHaveLength(1);
    const calls = await topicCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ provider: 'scripted-ai', model: 'scripted-model', isMock: false, costBasis: 'ESTIMATED' });
    expect(Number(calls[0]!.estimatedCostUsd)).toBe(0.018);
  });

  it('a set that failed: said so, and not tried again in the background within the pause', async () => {
    const ai = new ScriptedTopicAI().queue({ topics: ['The 10 worst fixes'] }, { topics: ['x'.repeat(60)] });
    const s = await start({ ai });
    await sayWhat();
    expect((await s.readiness()).making).toBe(true);
    expect(await s.settled()).toEqual({ topics: [], generatedAt: null, making: false, failed: true, mock: false, costUsd: null });
    expect(ai.requests).toHaveLength(2);
    expect(await s.readiness()).toMatchObject({ making: false, failed: true });
    expect(ai.requests).toHaveLength(2);
    const calls = await topicCalls();
    expect(calls.map((c) => c.status)).toEqual(['FAILED', 'FAILED']);
    // Billed all the same: the failed calls are priced in the ledger.
    expect(calls.every((c) => Number(c.estimatedCostUsd) === 0.018)).toBe(true);
  });
});

describe('POST /api/channels/:ref/topic-ideas ("Fresh ideas")', () => {
  it('with the MOCK AI: fifteen MOCK topics, labelled MOCK, one ledger row; readiness then lists them', async () => {
    const s = await start();
    await sayWhat();
    const res = await s.fresh();
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<TopicIdeasFreshView>()).toEqual({ topics: MOCK_TOPIC_IDEAS.topics, mock: true, costUsd: 0 });
    expect(await topicCalls()).toHaveLength(1);
    expect(await s.readiness()).toMatchObject({ topics: MOCK_TOPIC_IDEAS.topics, making: false, mock: true });
    expect(await topicCalls()).toHaveLength(1);
  });

  it('replaces the stored set with new topics, priced by the price table; a bad answer is asked again once', async () => {
    const ai = new ScriptedTopicAI().queue({ topics: TOPICS.slice(0, 6) }, { topics: ['Five wars in 1859'] }, { topics: TOPICS.slice(6) });
    const s = await start({ ai });
    await sayWhat();
    expect((await s.fresh()).json<TopicIdeasFreshView>()).toEqual({ topics: TOPICS.slice(0, 6), mock: false, costUsd: 0.018 });
    const second = await s.fresh();
    expect(second.json<TopicIdeasFreshView>()).toEqual({ topics: TOPICS.slice(6), mock: false, costUsd: 0.036 });
    expect(ai.requests).toHaveLength(3);
    // The second set was asked for topics other than the first's.
    expect(ai.requests[1]!.prompt).toMatch(/CURRENT LIST[^\n]*\n- Fixes that made things worse/);
    expect(await s.readiness()).toMatchObject({ topics: TOPICS.slice(6), making: false, failed: false, costUsd: 0.036 });
    expect((await topicCalls()).map((c) => c.status)).toEqual(['SUCCEEDED', 'FAILED', 'SUCCEEDED']);
  });

  it('a bad answer twice: refused in plain words (503), the stored set kept', async () => {
    const ai = new ScriptedTopicAI().queue({ topics: TOPICS.slice(0, 6) }, { topics: ['The 10 worst fixes'] }, { topics: [] });
    const s = await start({ ai });
    await sayWhat();
    expect((await s.fresh()).statusCode).toBe(200);
    const res = await s.fresh();
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'TOPIC_IDEAS_UNAVAILABLE', message: "Couldn't get topic ideas just now" });
    expect(ai.requests).toHaveLength(3);
    expect(await s.readiness()).toMatchObject({ topics: TOPICS.slice(0, 6), making: false, failed: true });
  });

  it('refuses while a set is being made (409), for an archived channel (409), for no channel (404), and with episodes off (404)', async () => {
    const ai = new ScriptedTopicAI().queue({ topics: TOPICS });
    const s = await start({ ai });
    const ch = await sayWhat();
    const release = ai.hold();
    expect((await s.readiness()).making).toBe(true);
    const busy = await s.fresh();
    expect(busy.statusCode).toBe(409);
    expect(busy.json().message).toBe('Topic ideas are being made right now: they will be on the list in a moment');
    release();
    await s.settled();
    await db.channel.update({ where: { id: ch.channelId }, data: { status: 'ARCHIVED' } });
    const archived = await s.fresh();
    expect(archived.statusCode).toBe(409);
    expect(archived.json().message).toBe('Say What? is archived: nothing new is made for it');
    expect((await s.fresh('nowhere')).statusCode).toBe(404);
    expect(ai.requests).toHaveLength(1);

    const off = await start({ env: { EPISODES_ENABLED: 'false' } });
    const res = await off.fresh();
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'NOT_FOUND', message: 'Episodes are switched off' });
  });
});

describe('a channel with an era policy (ERA-1, SW-036: Say What? as it is now)', () => {
  const sayWhatNow = (slug = 'say-what') => sayWhat(slug, SAY_WHAT_PROFILE);
  const OLD = ['1650s', '1902', '17th century', '1518', '1850s', '1720s', '1890s', '1666', '1347', '1912', '1783', '1610s'];
  const NEW = ['2019', '2008', '2010s', '1990s', '2021', '2015', '1980s', '2023'];
  const withEras = (topics: readonly string[], eras: readonly string[]) => ({ topics: topics.map((topic, i) => ({ topic, era: eras[i % eras.length]! })) });
  const erasOf = (x: { topics: { topic: string; era: string }[] }) => Object.fromEntries(x.topics.map((t) => [t.topic, t.era]));

  it('with the MOCK AI: fifteen MOCK topics, each with its era, under its own task and prompt version; stored with their eras', async () => {
    const s = await start();
    const ch = await sayWhatNow();
    expect(await s.readiness()).toEqual({ topics: [], generatedAt: null, making: true, failed: false, mock: false, costUsd: null });
    const after = await s.settled();
    expect(after).toMatchObject({ topics: MOCK_TOPIC_IDEAS.topics, eras: erasOf(MOCK_ERA_TOPIC_IDEAS), making: false, failed: false, mock: true, costUsd: 0 });
    expect(after.eras![MOCK_TOPIC_IDEAS.topics[2]!]).toBe('301 AD and 2008');
    const calls = await topicCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request).toMatchObject({ task: TOPIC_IDEAS_ERA_TASK, channel: 'say-what', count: 15, promptVersion: TOPIC_IDEAS_ERA_PROMPT_VERSION, era: { mix: 'mixed', recentYears: 50, maxBandShare: 0.6 }, asked: null });
    expect(calls[0]!.response).toMatchObject({ topics: 15, spread: { recent: 8, earlier: 6, mixed: 1, ok: true } });
    expect((await db.channelTopicIdeas.findUniqueOrThrow({ where: { channelId: ch.channelId } })).topics).toEqual(MOCK_ERA_TOPIC_IDEAS.topics);
    // Fresh ideas: the eras with the topics.
    const fresh = await s.fresh();
    expect(fresh.json<TopicIdeasFreshView>()).toEqual({ topics: MOCK_TOPIC_IDEAS.topics, eras: erasOf(MOCK_ERA_TOPIC_IDEAS), mock: true, costUsd: 0 });
  });

  it('a set that leans old is asked again once, the writer told why; the balanced second set is kept', async () => {
    const lopsided = withEras(TOPICS, [...OLD, ...NEW.slice(0, 3)]);
    const balanced = withEras(TOPICS, ['1902', '2019', '1650s', '2008', '301 AD and 2008', '2010s', '1518', '1990s', '17th century', '2021', '1850s', '2015', '1720s', '2023', '1980s']);
    const ai = new ScriptedTopicAI().queue(lopsided, balanced);
    const s = await start({ ai });
    await sayWhatNow();
    const res = await s.fresh();
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<TopicIdeasFreshView>()).toEqual({ topics: TOPICS, eras: erasOf(balanced), mock: false, costUsd: 0.036 });
    expect(ai.requests).toHaveLength(2);
    expect(ai.requests.map((r) => r.task)).toEqual([TOPIC_IDEAS_ERA_TASK, TOPIC_IDEAS_ERA_TASK]);
    expect(ai.requests[0]!.system).toContain('modern and historic stories alike');
    expect(ai.requests[0]!.prompt).toContain('at most 9 of the 15 in either');
    expect(ai.requests[0]!.prompt).not.toContain('ASKED AGAIN');
    expect(ai.requests[1]!.prompt).toContain('YOUR LAST SET WAS ASKED AGAIN: 12 of the 15 (80%) sit before');
    expect(ai.requests[1]!.prompt).toContain('give more from the last 50 years, very recent, well-documented stories included');
    const calls = await topicCalls();
    expect(calls.map((c) => [c.status, (c.request as { asked: string | null }).asked])).toEqual([
      ['SUCCEEDED', null],
      ['SUCCEEDED', 'again: the era policy'],
    ]);
  });

  it('lopsided twice: the second set is cut to a spread the policy accepts (the last ideas of the full band left out)', async () => {
    const eras = [...OLD.slice(0, 10), ...NEW.slice(0, 5)];
    const ai = new ScriptedTopicAI().queue(withEras(TOPICS, [...OLD, ...NEW.slice(0, 3)]), withEras(TOPICS, eras));
    const s = await start({ ai });
    await sayWhatNow();
    const made = (await s.fresh()).json<TopicIdeasFreshView>();
    // 10 old of 15 (at most 9): two old ones are left out from the end of the old ones (13 kept: 8 old, at most round(7.8) = 8).
    expect(made.topics).toEqual([...TOPICS.slice(0, 8), ...TOPICS.slice(10)]);
    expect(made.topics).toHaveLength(13);
    expect(Object.values(made.eras!)).toEqual([...OLD.slice(0, 8), ...NEW.slice(0, 5)]);
    expect(await s.readiness()).toMatchObject({ topics: made.topics, eras: made.eras, failed: false });
  });

  it('lopsided twice with too few left once evened: refused in plain words (503), nothing stored', async () => {
    const allOld = withEras(TOPICS, [...OLD, OLD[0]!, OLD[1]!, '2019']);
    const ai = new ScriptedTopicAI().queue(allOld, allOld);
    const s = await start({ ai });
    await sayWhatNow();
    const res = await s.fresh();
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'TOPIC_IDEAS_UNAVAILABLE', message: "Couldn't get topic ideas just now" });
    expect(ai.requests).toHaveLength(2);
    expect(await s.readiness()).toMatchObject({ topics: [], making: false, failed: true });
  });
});
