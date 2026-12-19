import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { ALL_MOCK, createProviders, type CallMeta, type ObjectGenerationRequest, type OrderSpendRequest } from '@docengine/providers';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { guardGeneration } from '../../../packages/providers/src/order-guard.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { creditPayment, reserveOrder } from './billing-ledger.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { runOrderProduction } from './order-fulfillment.ts';
import { tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
let c: AppContainer;
afterEach(async () => { await c?.close(); });
const style = 'Wildlife';
const channelSlug = 'private-studio';
const creative = {
  kit: { name: 'Cove', audience: 'Families', tone: 'Quiet', voice: 'warm', color: '#11CC88', look: 'paper' },
  script: 'A sea turtle crosses the reef as the sun rises.',
};
const lines = [
  'First light brushes the reef as a young turtle swims out of the cool morning shadows.',
  'A school of tiny fish glitters beside her as she passes over the swaying sea grass.',
  'She breaks the surface for a breath beneath the wide and slowly brightening morning sky.',
];

async function media(filter: string, ...output: string[]) {
  const { stdout } = await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
    '-nostdin', '-v', 'error', '-filter_threads', '1', '-f', 'lavfi', '-i', filter,
    '-threads', '1', ...output, 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: 3_000_000 });
  return stdout;
}

// Real spend guard, worker, FFmpeg, review and settlement path. No network clients.
async function setup(holds = 0) {
  const env = parseEnv({
    NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!,
    STUDIO_ID: 'sample-test', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    STUDIO_ORDER_CHANNEL: channelSlug,
    STUDIO_STANDARD_OFFER: JSON.stringify({ style, sampleCents: 3000, episodeCents: 5000, episodeMinutes: 2, revisionLimit: 2, deliveryDays: 2 }),
  });
  const providers = createProviders(ALL_MOCK);
  const base = createContainer(env, pino({ level: 'silent' }), { db, providers });
  for (const slot of ['ai', 'voice', 'image', 'storage'] as const) {
    Object.defineProperty(providers[slot], 'info', { value: { ...providers[slot].info, mock: false } });
  }
  c = { ...base, env: {
    ...env, STUDIO_NATIVE_SAMPLES: true, STUDIO_FULFILLMENT: 'native',
    STUDIO_CALL_CAP_CENTS: 1000, STUDIO_ORDER_CAP_CENTS: 1600, STUDIO_MONTHLY_CAP_CENTS: 20000,
    STUDIO_MAX_VIDEO_COST_USD: 20, ELEVENLABS_VOICE_ID: 'studio-narrator', ANIMATION_QA_MODEL: 'claude-opus-5',
    AI_MODEL: 'claude-sonnet-5-5', STUDIO_SAMPLE_MODEL: 'claude-haiku-4-5',
  } };
  const calls = { plans: [] as string[], reviews: [] as number[], images: [] as string[], voices: [] as string[] };
  const reply = <T>(slot: object, service: OrderSpendRequest['service'], operation: OrderSpendRequest['operation'], model: string, data: T) => {
    const meta: CallMeta = { provider: service, mock: false, model, usage: [] };
    return guardGeneration(slot, () => ({ service, operation, model, units: 1, maxCostMicros: 10000 }), async () => ({ ...data, meta }));
  };
  providers.ai.generateObject = async <T>(req: ObjectGenerationRequest<T>) => {
    const planning = req.task === 'sample.plan';
    if (planning) calls.plans.push(req.messages[0]!.content);
    else calls.reviews.push(req.messages[0]!.images?.length ?? 0);
    const fail = calls.reviews.length <= holds;
    const object = req.schema.parse(planning ? {
      safe: true, title: 'Dawn on the reef',
      beats: lines.map((text, i) => ({ text, visual: 'Turtle in scene ' + i + ', cut ' + calls.plans.length })),
    } : {
      verdict: fail ? 'HOLD' : 'PASS', safe: true, followsBrief: true, consistent: true,
      scenes: [1, 2, 3].map(scene => ({ scene, matchesNarration: true, cleanFrame: true, score: fail && scene === 2 ? 3 : 9 })),
    });
    return reply(providers.ai, 'anthropic', 'messages', req.model!, { object });
  };
  providers.voice.generateNarration = async req => {
    expect(req.settings).toMatchObject({ voiceId: 'studio-narrator', speed: 0.95 });
    calls.voices.push(req.text);
    const audio = await media('sine=d=8', '-c:a', 'libmp3lame', '-f', 'mp3');
    return reply(providers.voice, 'elevenlabs', 'speech', req.settings.model, {
      audio, durationMs: 8000, mimeType: 'audio/mpeg', characters: null,
      alignment: req.text.split(' ').map((word, i) => ({ word, startMs: i * 440, endMs: i * 440 + 400 })),
    });
  };
  providers.image.generate = async req => {
    calls.images.push(req.prompt);
    const bytes = await media('testsrc2=s=1536x864:d=1,hue=h=' + calls.images.length * 30, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe');
    return reply(providers.image, 'runware', 'image', req.model!, {
      bytes, width: req.width, height: req.height, mimeType: 'image/png' as const, seed: req.seed, costUsd: null, notes: [],
    });
  };
  const { id: memberId } = await db.studioMember.create({ data: {
    role: 'CLIENT', name: 'Buyer', email: 'buyer@example.test', passwordHash: 'unused',
  } });
  const order = await db.billingOrder.create({ data: {
    memberId, kind: 'SAMPLE', brief: 'A morning swim on the reef.', creative, style, targetSeconds: 30,
    acceptedAt: new Date(), status: 'RESERVED', fulfillmentMode: 'native', priceCents: 3000, revisionLimit: 2,
  } });
  const session = randomUUID();
  await db.studioBinding.create({ data: {
    slot: 1, workspaceId: env.STUDIO_ID, kind: 'customer', accounts: true, billingMode: 'sandbox', fulfillmentMode: 'native',
  } });
  await db.studioSession.create({ data: { memberId, tokenHash: tokenHash(session), expiresAt: new Date(Date.now() + 3600_000) } });
  await db.$transaction(async tx => {
    await creditPayment(tx, { memberId, paymentId: randomUUID(), eventId: randomUUID(), amountCents: 3000 });
    await reserveOrder(tx, { memberId, orderId: order.id, amountCents: 3000 });
  });
  await db.orderProduction.create({ data: { orderId: order.id, version: 1, mode: 'native', channelSlug, capCents: 1600 } });
  const run = (version = 1) => db.orderProduction.findUniqueOrThrow({ where: { orderId_version: { orderId: order.id, version } } });
  const reservation = () => db.billingReservation.findUniqueOrThrow({ where: { orderId: order.id } });
  return { run, calls, reservation, order, session };
}

describe('private commissioned samples', () => {
  it('never uses mocked input or a demonstration story to produce a paid sample', async () => {
    const { run, calls, reservation } = await setup();
    c = { ...c, providers: { ...c.providers, voice: createProviders(ALL_MOCK).voice } };
    await runOrderProduction(c);
    expect(await run()).toMatchObject({ state: 'HELD', reason: expect.stringContaining('unavailable') });
    expect(calls.plans).toEqual([]);
    expect(await db.orderSpend.count()).toBe(0);
    expect(await db.project.count()).toBe(0);
    expect((await reservation()).status).toBe('RESERVED');
  });

  it('keeps an ambiguous charge pending and refuses to repeat the provider request after a restart', async () => {
    const { run, reservation } = await setup();
    let sent = 0;
    c.providers.ai.generateObject = async req => guardGeneration(c.providers.ai, () => ({
      service: 'anthropic', operation: 'messages', model: req.model!, units: 1, maxCostMicros: 10000,
    }), async () => { ++sent; throw new Error('Lost reply'); });
    await runOrderProduction(c);
    const stopped = await run();
    expect(stopped.state).toBe('HELD');
    await db.orderProduction.update({ where: { id: stopped.id }, data: { state: 'QUEUED', reason: null } });
    await runOrderProduction(c);
    expect(await run()).toMatchObject({ state: 'HELD', reason: expect.stringContaining('Unresolved') });
    expect(sent).toBe(1);
    expect(await db.orderSpend.count({ where: { spentMicros: null } })).toBe(1);
    expect(await db.mediaAsset.count()).toBe(0);
    expect((await reservation()).status).toBe('RESERVED');
  });

  it('redraws only the rejected artwork once and requires a fresh passing review of new bytes', async () => {
    const { run, calls, reservation } = await setup(1);
    await runOrderProduction(c);
    const completed = await run();
    expect(completed, completed.reason ?? undefined).toMatchObject({ state: 'REVIEW' });
    expect(calls.voices).toEqual(lines);
    expect(calls.images).toHaveLength(4);
    expect(calls.images[3]).toContain('Turtle in scene 1');
    expect(calls.reviews).toEqual([6, 6]);
    expect(await db.orderSpend.count()).toBe(10);
    expect((await reservation()).status).toBe('RESERVED');
    const file = await db.mediaAsset.findUniqueOrThrow({ where: { id: completed.assetId! } });
    expect(file.metadata).toMatchObject({
      qa: { passed: true, checksum: file.checksumSha256 }, scenes: [{ repaired: false }, { repaired: true }, { repaired: false }],
    });
  }, 120_000);

  it('holds on a second failure and replays verified checkpoints without paying again, even after tampering', async () => {
    const { run, calls, reservation } = await setup(2);
    await runOrderProduction(c);
    const failed = await run();
    expect(failed, failed.reason ?? undefined).toMatchObject({ state: 'HELD', assetId: null, reason: expect.stringContaining('visual quality') });
    const retry = async () => {
      await db.orderProduction.update({ where: { id: failed.id }, data: { state: 'QUEUED', reason: null } });
      await runOrderProduction(c);
      return run();
    };
    expect(await retry()).toMatchObject({ state: 'HELD', reason: failed.reason });
    const clip = await db.mediaAsset.findFirstOrThrow({ where: { provider: 'order-sample-scene' } });
    const bytes = Buffer.from(await c.providers.storage.get(clip.storageKey));
    bytes[0] = bytes[0]! ^ 1;
    await c.providers.storage.put(clip.storageKey, bytes, { contentType: clip.mimeType! });
    expect(await retry()).toMatchObject({ state: 'HELD', reason: expect.stringContaining('no longer matches') });
    expect(calls.reviews).toEqual([6, 6]);
    expect(calls.images).toHaveLength(4);
    expect(await db.orderSpend.count()).toBe(10);
    expect(await db.mediaAsset.count({ where: { provider: 'order-sample' } })).toBe(0);
    expect(await db.billingDelivery.count()).toBe(0);
    expect((await reservation()).status).toBe('RESERVED');
  }, 120_000);

  it('charges guarded calls, checks actual media, revises just the requested scene, and settles only after HTTP approval', async () => {
    const { run, calls, reservation, order, session } = await setup();
    await runOrderProduction(c);
    const first = await run();
    expect(first, first.reason ?? undefined).toMatchObject({ state: 'REVIEW', quality: { durationMs: 30000, width: 1280, height: 720 } });
    expect(calls.plans[0]).toContain(creative.script);
    expect(calls.voices).toEqual(lines);
    expect(calls.images[0]).toContain(creative.kit.color);
    expect(calls.reviews).toEqual([6]);
    expect(await db.orderSpend.count()).toBe(8);
    expect(await db.orderSpend.findFirst({ where: { stage: 'writing' } })).toMatchObject({ model: c.env.STUDIO_SAMPLE_MODEL });
    expect(await db.orderSpend.findFirst({ where: { stage: 'review' } })).toMatchObject({ model: c.env.ANIMATION_QA_MODEL });
    const app = await buildApp(c);
    try {
      const post = (action: string, payload: object) => app.inject({
        method: 'POST', url: '/api/billing/orders/' + order.id + '/' + action, payload,
        headers: { cookie: 'studio=' + session, 'x-studio-action': '1' },
      });
      const note = 'Make the fish golden.';
      const revised = await post('revise', { version: 1, notes: note, sceneEdits: [{ second: 14, note }] });
      expect(revised.statusCode, revised.body).toBe(200);
      await runOrderProduction(c);
      const second = await run(2);
      expect(second, second.reason ?? undefined).toMatchObject({ state: 'REVIEW' });
      expect(second.projectId).not.toEqual(first.projectId);
      const clips = async (id: string) => {
        const file = await db.mediaAsset.findUniqueOrThrow({ where: { id } });
        expect(file.metadata).toMatchObject({ sample: true, qa: { passed: true, checksum: file.checksumSha256, frames: 6 } });
        return (file.metadata as { scenes: { clipId: string }[] }).scenes.map(s => s.clipId);
      };
      const [a, b] = await Promise.all([clips(first.assetId!), clips(second.assetId!)]);
      expect(b).toEqual([a[0], expect.not.stringMatching(a[1]!), a[2]]);
      expect(calls.plans[1]).toContain(note);
      expect(calls.voices).toEqual([...lines, lines[1]]);
      expect(calls.images).toHaveLength(4);
      expect(calls.reviews).toEqual([6, 6]);
      expect(await db.orderSpend.count()).toBe(12);
      expect((await reservation()).status).toBe('RESERVED');
      const approved = await post('approve', { version: 2 });
      expect(approved.statusCode, approved.body).toBe(200);
      expect(approved.json()).toMatchObject({ status: 'DELIVERED', approvedVersion: 2 });
      expect((await reservation()).status).toBe('SETTLED');
      expect(await db.publication.count()).toBe(0);
    } finally { await app.close(); }
  }, 120_000);
});
