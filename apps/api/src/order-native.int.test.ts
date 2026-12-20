import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { seedAnimationLibrary } from '@docengine/animation';
import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { Autopilot } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ConflictError } from '@docengine/pipeline';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { seedFakeDossier } from '@docengine/story/testing';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { creditPayment, reserveOrder } from './billing-ledger.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { requireIntake } from './order-health.ts';
import { runOrderProduction } from './order-fulfillment.ts';
import { launchNativeOrder, nativeFilmProject, pollNativeOrder, verifyNativeSelection } from './order-native.ts';
import { tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const style = 'Economic history';
const channelSlug = HISTORY_ECONOMICS_CHANNEL.slug;
const options = { revision: 0, channelSlug, budgetCents: 800 };
let c: AppContainer;
afterEach(async () => { await c?.close(); });

async function setup() {
  const env = parseEnv({
    NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, AUTOPILOT_ENABLED: 'true',
    STUDIO_ID: 'commission-test', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    STUDIO_ORDER_CHANNEL: channelSlug,
    STUDIO_STANDARD_OFFER: JSON.stringify({ style, sampleCents: 1000, episodeCents: 5000, episodeMinutes: 2, revisionLimit: 1, deliveryDays: 2 }),
  });
  // No real clients or workers. The scripted model can answer a gate and the other slots
  // only advertise readiness, so no job execution is needed to exercise transaction boundaries.
  const ai = new FakeStudioAI();
  const base = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  const autopilot = new Autopilot({ ...base, config: { enabled: true, nativeOrders: true, capUsd: 15, animationCeilingUsd: 5 } });
  const providers = createProviders(ALL_MOCK);
  for (const slot of ['ai', 'research', 'voice', 'image', 'storage'] as const) {
    Object.defineProperty(providers[slot], 'info', { value: { ...providers[slot].info, mock: false } });
  }
  c = {
    ...base, autopilot, providers, realStages: [...base.realStages, 'RESEARCH'], env: { ...env, STUDIO_FULFILLMENT: 'native' },
    close: async () => { autopilot.stop(); await autopilot.settled(); await base.close(); },
  };
  const { channelId } = await seedAnimationLibrary(db);
  await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L1' } });
  const member = await db.studioMember.create({ data: { role: 'CLIENT', name: 'Buyer', email: 'buyer@example.test', passwordHash: 'unused' } });
  const order = await db.billingOrder.create({ data: {
    memberId: member.id, fulfillmentMode: 'native', status: 'IN_PROGRESS', acceptedAt: new Date(), priceCents: 5000,
    kind: 'EPISODE', style, brief: 'The Dutch tulip bulb market of 1636–37', targetSeconds: 120,
  } });
  const run = await db.orderProduction.create({ data: {
    mode: 'native', orderId: order.id, version: 1, channelSlug, capCents: options.budgetCents, state: 'RUNNING',
  } });
  const launch = () => db.$transaction(async tx => {
    const ids = await launchNativeOrder(c, tx, order, options);
    await tx.orderProduction.update({ where: { id: run.id }, data: ids });
    return ids;
  });
  return { launch, order, run, channelId, ai, base };
}

async function completedResearch() {
  const setupData = await setup();
  const ids = await setupData.launch();
  const { projectId, jobId } = ids;
  await db.job.update({ where: { id: jobId }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
  await db.project.update({ where: { id: projectId }, data: { status: 'RESEARCH_REVIEW' } });
  const { dossierId } = await seedFakeDossier(db, projectId);
  await db.researchDossier.update({ where: { id: dossierId }, data: { status: 'IN_REVIEW' } });
  return { ...setupData, ...ids, poll: () => pollNativeOrder(c, projectId, jobId) };
}

async function rendered() {
  const data = await completedResearch();
  const { projectId } = data;
  await db.project.update({ where: { id: projectId }, data: { status: 'STORYBOARD_APPROVED' } });
  const script = await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  const job = await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', phaseSeq: 1, status: 'SUCCEEDED', completedAt: new Date() } });
  const id = randomUUID();
  const asset = await db.mediaAsset.create({ data: {
    projectId, storageKey: 'private/film.mp4', sizeBytes: 1024, durationMs: 120000, checksumSha256: 'a'.repeat(64),
    kind: 'VIDEO_CLIP', mimeType: 'video/mp4', metadata: { renderId: id },
  } });
  const render = await db.animationRender.create({ data: {
    id, jobId: job.id, projectId, storyboardId: board.id, storyboardVersion: 1, assetId: asset.id,
    status: 'SUCCEEDED', maxCostUsd: 3, costUsd: 0.2, checksPassed: true, finishedAt: new Date(Date.now() - 500),
    report: { durationMs: 120000, checks: [{ name: 'probe', ok: true, detail: '120s' }], costs: { spentUsd: 0.2, ceilingUsd: 3 } },
  } });
  return { ...data, render, asset, verify: () => db.$transaction(tx => verifyNativeSelection(tx, projectId, id)) };
}

describe('native single-film commissions', () => {
  it('blocks new native commitments during a worker outage, production pause or invalid channel without calling a provider', async () => {
    const { order, channelId } = await setup();
    await db.studioBinding.create({ data: {
      slot: 1, workspaceId: c.env.STUDIO_ID, kind: 'customer', accounts: true, billingMode: 'sandbox', fulfillmentMode: 'native',
    } });
    const checks = { storage: 'ok' as const, voice: 'ok' as const, storageDetail: null, voiceDetail: null };
    c.connectivity = { current: () => checks, done: Promise.resolve(checks) };
    const check = () => db.$transaction(tx => requireIntake(tx, c, order));
    await expect(check()).rejects.toThrow(/temporarily unavailable/);
    const now = new Date();
    await db.studioHeartbeat.createMany({ data: ['worker', 'scheduler'].map(role => ({ id: role, role, startedAt: now, seenAt: now })) });
    await expect(check()).resolves.toBeUndefined();
    for (const patch of [{ style: 'Changed' }, { targetSeconds: 600 }, { kind: 'SAMPLE' }]) {
      await expect(db.$transaction(tx => requireIntake(tx, c, { ...order, ...patch }))).rejects.toThrow(/format has changed/);
    }
    c.connectivity.current = () => ({ ...checks, voice: 'error' });
    await expect(check()).rejects.toThrow(/temporarily unavailable/);
    c.connectivity.current = () => checks;
    await db.studioBinding.update({ where: { slot: 1 }, data: { productionPaused: true } });
    await expect(check()).rejects.toThrow(/temporarily unavailable/);
    await db.studioBinding.update({ where: { slot: 1 }, data: { productionPaused: false } });
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L0' } });
    await expect(check()).rejects.toThrow(/temporarily unavailable/);
    expect(await db.orderSpend.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
  });

  it('moves a funded native master through real media QA and private HTTP approval', async () => {
    const { order, run, asset, render, ai } = await rendered();
    const memberId = order.memberId;
    const session = randomUUID();
    await db.studioBinding.create({ data: {
      slot: 1, workspaceId: c.env.STUDIO_ID, kind: 'customer', accounts: true, billingMode: 'sandbox', fulfillmentMode: 'native',
    } });
    await db.studioSession.create({ data: { memberId, tokenHash: tokenHash(session), expiresAt: new Date(Date.now() + 3600_000) } });
    await db.$transaction(async tx => {
      await creditPayment(tx, { memberId, paymentId: randomUUID(), eventId: randomUUID(), amountCents: 5000 });
      await reserveOrder(tx, { memberId, orderId: order.id, amountCents: 5000 });
    });
    const dir = await mkdtemp(join(tmpdir(), 'native-master-'));
    try {
      const file = join(dir, 'master.mp4');
      await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
        '-nostdin', '-v', 'error', '-filter_threads', '1',
        '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=4:d=120',
        '-f', 'lavfi', '-i', 'sine=d=120', '-c:a', 'aac',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '1', '-crf', '32', '-movflags', '+faststart', file,
      ]);
      const bytes = await readFile(file);
      await c.providers.storage.put(asset.storageKey, bytes, { contentType: 'video/mp4' });
      await db.mediaAsset.update({ where: { id: asset.id }, data: {
        sizeBytes: bytes.length, checksumSha256: createHash('sha256').update(bytes).digest('hex'),
      } });
    } finally { await rm(dir, { recursive: true, force: true }); }
    await runOrderProduction(c);
    const production = await db.orderProduction.findUniqueOrThrow({ where: { id: run.id } });
    expect(production, production.reason ?? undefined).toMatchObject({
      state: 'REVIEW', assetId: asset.id, quality: { width: 1280, height: 720, durationMs: 120000 },
    });
    expect(ai.judgePrompts.ANIMATION).toHaveLength(1);
    expect(await db.billingOrder.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: 'IN_REVIEW', previewVersion: 1, approvedVersion: null,
    });
    expect(await db.billingDelivery.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ sourceId: render.id, assetId: asset.id });
    const reservation = () => db.billingReservation.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(await reservation()).toMatchObject({ status: 'RESERVED', amountCents: 5000 });
    const app = await buildApp(c);
    try {
      const result = await app.inject({
        method: 'POST', url: '/api/billing/orders/' + order.id + '/approve', payload: { version: 1 },
        headers: { cookie: 'studio=' + session, 'x-studio-action': '1' },
      });
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toMatchObject({ status: 'DELIVERED', approvedVersion: 1 });
      expect(await reservation()).toMatchObject({ status: 'SETTLED', amountCents: 5000 });
      expect(await db.publication.count()).toBe(0);
    } finally { await app.close(); }
  }, 90_000);

  it('atomically pins the brief and duration, recovers a repeated launch and queues research exactly once', async () => {
    const { launch, order, channelId } = await setup();
    await expect(db.$transaction(async tx => {
      await launchNativeOrder(c, tx, order, options);
      throw new Error('rollback');
    })).rejects.toThrow('rollback');
    expect(await db.project.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
    const [ids, again] = await Promise.all([launch(), launch()]);
    expect(ids).toEqual(again);
    expect(await db.project.findUniqueOrThrow({ where: { id: ids.projectId } })).toMatchObject({
      channelId, channelGuideId: expect.any(String), format: 'SINGLE_FILM', targetMinutesMin: 2, targetMinutesMax: 2,
      description: order.brief, style, metadata: { orderId: order.id, orderVersion: 1, budgetCents: options.budgetCents },
    });
    expect(await db.job.count()).toBe(1);
    expect(await pollNativeOrder(c, ids.projectId, ids.jobId)).toEqual({ state: 'running' });
    expect(await pollNativeOrder(c, ids.projectId, randomUUID())).toMatchObject({ state: 'held' });
  });

  it('keeps rehearsal boards out of the native worker and sends a separately accepted film script only as direction', async () => {
    const { launch, order } = await setup();
    const kit = { name: 'Archive', tone: '', audience: '', look: 'paper', voice: 'warm', color: '#abcdef' };
    const script = 'Private quotation "from the manuscript"';
    const parts = [{ title: order.brief, synopsis: 'Private note', seconds: 120, narration: script }];
    const projection = nativeFilmProject({ structure: 'single', minutes: 2, parts });
    expect(projection).toEqual({ title: order.brief, topic: order.brief, targetMinutesMin: 2, targetMinutesMax: 2 });
    for (const structure of ['single', 'anthology', 'chapters', 'countdown']) {
      await db.billingOrder.update({ where: { id: order.id }, data: {
        creative: { kit, script, board: { episode: { structure, minutes: 2, parts } } },
      } });
      await expect(launch()).rejects.toThrow(/rehearsal-only/);
    }
    expect(await db.project.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
    await db.billingOrder.update({ where: { id: order.id }, data: { creative: { kit, script } } });
    const { projectId } = await launch();
    const project = await db.project.findUniqueOrThrow({ where: { id: projectId } });
    expect(project).toMatchObject({ ...projection, targetMinutesExplicit: true, format: 'SINGLE_FILM' });
    const quoted = expect.stringContaining(JSON.stringify(script));
    expect(project.metadata).toMatchObject({
      editorialBrief: expect.arrayContaining([quoted]), ownerNotes: expect.arrayContaining([quoted]), budgetCents: options.budgetCents,
    });
    const events = await db.projectEvent.findMany({ where: { projectId } });
    expect(JSON.stringify(events)).not.toContain('Private');
    expect(await db.job.count()).toBe(1);
    expect(await db.providerCall.count()).toBe(0);
  });

  it('rejects fixtures, mocked providers, mismatched budgets and inactive channels before spending', async () => {
    const { order, channelId, launch, base } = await setup();
    const dedicated = createContainer(c.env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
    try {
      await expect(db.$transaction(tx => launchNativeOrder(dedicated, tx, order, options))).rejects.toThrow(/real research/);
    } finally { await dedicated.close(); }
    await expect(db.$transaction(tx => launchNativeOrder(c, tx, { ...order, kind: 'SAMPLE' }, options))).rejects.toThrow(/excerpt/);
    await expect(db.$transaction(tx => launchNativeOrder({ ...c, providers: base.providers }, tx, order, options))).rejects.toThrow(/real research/);
    await expect(db.$transaction(tx => launchNativeOrder(c, tx, order, { ...options, budgetCents: 900 }))).rejects.toThrow(ConflictError);
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L0' } });
    await expect(launch()).rejects.toThrow(/L1/);
    expect(await db.project.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
  });

  it('recovers the research handoff only under the authorized poll and leaves ordinary and stopped projects alone', async () => {
    const { poll, projectId, ai, run, base } = await completedResearch();
    await c.autopilot.advance(projectId, 'RESEARCH succeeded');
    await c.autopilot.advance(projectId, 'commissioned order check');
    await base.autopilot.advanceOrder(projectId);
    expect(ai.judgePrompts.RESEARCH).toBeUndefined();
    await db.orderProduction.update({ where: { id: run.id }, data: { state: 'HELD' } });
    await c.autopilot.advanceOrder(projectId);
    expect(await poll()).toMatchObject({ state: 'held' });
    expect(ai.judgePrompts.RESEARCH).toBeUndefined();
    await db.orderProduction.update({ where: { id: run.id }, data: { state: 'RUNNING' } });
    expect(await poll()).toEqual({ state: 'running' });
    expect(ai.judgePrompts.RESEARCH).toHaveLength(1);
    expect(await db.job.count({ where: { type: 'STORY_MINING', status: 'QUEUED' } })).toBe(1);
    expect(await db.channelIdea.count()).toBe(0);
  });

  it('keeps the original order identity across a successful operator retry and starts a fresh revision project', async () => {
    const { poll, projectId, jobId, order } = await completedResearch();
    await db.job.update({ where: { id: jobId }, data: { status: 'FAILED' } });
    expect(await poll()).toMatchObject({ state: 'held' });
    await db.job.create({ data: { projectId, type: 'RESEARCH', phaseSeq: 2, status: 'SUCCEEDED', completedAt: new Date() } });
    expect(await poll()).toEqual({ state: 'running' });
    const revised = await db.billingOrder.update({ where: { id: order.id }, data: {
      status: 'REVISION_REQUESTED', revisionsUsed: 1, revisionNotes: 'Clarify the market history.',
    } });
    const second = await db.orderProduction.create({ data: {
      mode: 'native', orderId: order.id, version: 2, channelSlug, capCents: options.budgetCents, state: 'QUEUED',
    } });
    const linked = await db.$transaction(async tx => {
      const ids = await launchNativeOrder(c, tx, revised, { ...options, revision: 1 });
      return tx.orderProduction.update({ where: { id: second.id }, data: { ...ids, state: 'RUNNING' } });
    });
    expect(linked.projectId).not.toBe(projectId);
    expect(await db.project.findUniqueOrThrow({ where: { id: linked.projectId! } })).toMatchObject({
      metadata: { orderVersion: 2, editorialBrief: expect.arrayContaining([expect.stringContaining(revised.revisionNotes!)]),
        ownerNotes: expect.arrayContaining([expect.stringContaining(order.brief), expect.stringContaining(revised.revisionNotes!)]) },
    });
    expect(await poll()).toMatchObject({ state: 'held' });
  });

  it('requires the current, checked, non-mock master and an exact passing verdict without publishing', async () => {
    const { poll, ai, render, asset, verify, run, order, projectId } = await rendered();
    await c.autopilot.advance(projectId, 'ANIMATION_RENDER succeeded');
    expect(ai.judgePrompts.ANIMATION).toBeUndefined();
    await expect(verify()).rejects.toThrow(ConflictError);
    expect(await poll()).toEqual({ state: 'ready', selection: {
      kind: 'film', id: render.id, assetId: asset.id, checksum: asset.checksumSha256, sizeBytes: '1024',
    } });
    expect(ai.judgePrompts.ANIMATION).toHaveLength(1);
    expect(await db.publication.count()).toBe(0);
    expect(await db.videoPackage.count()).toBe(0);
    expect(await db.billingDelivery.count()).toBe(0);
    await db.orderProduction.update({ where: { id: run.id }, data: { state: 'QA' } });
    await verify();
    await db.orderProduction.update({ where: { id: run.id }, data: { state: 'REVIEW', assetId: asset.id } });
    await db.billingOrder.update({ where: { id: order.id }, data: { status: 'IN_REVIEW' } });
    await verify();
    await db.mediaAsset.update({ where: { id: asset.id }, data: { isMock: true } });
    await expect(verify()).rejects.toThrow(ConflictError);
    await db.mediaAsset.update({ where: { id: asset.id }, data: { isMock: false } });
    await db.animationRender.create({ data: { projectId, storyboardVersion: 1, storyboardId: render.storyboardId, status: 'FAILED', maxCostUsd: 3 } });
    await expect(verify()).rejects.toThrow(ConflictError);
  });

  it('refuses a superseding verdict, failed checks or the wrong duration', async () => {
    const { poll, render, asset, projectId } = await rendered();
    await db.animationRender.update({ where: { id: render.id }, data: { checksPassed: false } });
    expect(await poll()).toMatchObject({ state: 'held' });
    await db.animationRender.update({ where: { id: render.id }, data: { checksPassed: true } });
    await db.mediaAsset.update({ where: { id: asset.id }, data: { durationMs: 45000 } });
    expect(await poll()).toMatchObject({ state: 'held', reason: expect.stringContaining('runtime') });
    await db.mediaAsset.update({ where: { id: asset.id }, data: { durationMs: 120000 } });
    expect(await poll()).toMatchObject({ state: 'ready' });
    await db.judgement.create({ data: {
      projectId, gate: 'ANIMATION', artifactKind: 'animation_render', artifactId: render.id, verdict: 'ESCALATE',
      summary: 'Needs review', rubricVersion: '1', rubric: {}, autonomyLevel: 'L1',
    } });
    expect(await poll()).toMatchObject({ state: 'held' });
  });
});
