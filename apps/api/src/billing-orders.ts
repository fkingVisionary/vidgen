import { queueDelivery } from './studio-mail.ts';
import { partRevisionSchema, scriptRevisionSchema } from '@docengine/core';
import { applyPartRevision, revisedBoard } from './order-part-revision.ts';
import { isDeepStrictEqual } from 'node:util';
import { previewJoins } from './order-episode-engine.ts';
import { estimateStudioEpisode } from './order-studio-estimate.ts';
import { productionReport, proofRenderer } from './order-studio-proof.ts';
import { admissionQueue } from './order-admission.ts';
import {
  assertQuoteLimits, catalogueOffer, change, checkProfile, createBrief, hasBoard, isBoardSandbox, member, now, sampleCredit, type Stored, type User,
} from './order-create.ts';
import { registerSeries, requireSeriesBudget } from './order-series.ts';
import { registerProtection, requireUnblocked } from './order-protection.ts';
import { requireIntake, studioHealth } from './order-health.ts';
import { registerCommand } from './studio-guard.ts';
import { registerSafety } from './order-safety.ts';
import { registerIdentities } from './studio-identities.ts';
import { registerMemory } from './order-memory.ts';
import { registerUpdates } from './order-updates.ts';
import { requireSchedule, scheduleView } from './order-schedule.ts';
import type { BillingMetrics, BillingOrder, BillingOrderStatus, BillingOrdersView } from '@docengine/core';
import { Prisma, type BillingOrder as OrderRow, type Job, type Tx } from '@docengine/database';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { approveDelivery, attachDelivery, prepareDelivery, verifyPreview } from './billing-delivery.ts';
import { assertNoDebt, lockMember, releaseOrder, reserveOrder, settleOrder } from './billing-ledger.ts';
import type { AppContainer } from './container.ts';
import { studioUser } from './studio-auth.ts';
import { funded, monthSpend } from './order-budget.ts';
import { Creative, Edits, Kit } from './order-creative.ts';
import { forecast } from './order-forecast.ts';
import { economics } from './order-profit.ts';
import { queueProduction, retryProduction, showProduction, transition } from './order-state.ts';

const root = '/api/billing/orders';
const DAY = 86_400_000;
const MAX_CENTS = 9_999_999;
const Id = z.object({ id: z.uuid().toLowerCase() });
const OrderList = z.object({ omitScripts: z.literal('1').optional() });
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !value.includes('\0'));
const Quote = z.strictObject({
  priceCents: z.int().positive().max(MAX_CENTS), revisionLimit: z.int().min(0).max(50),
  deliveryDays: z.int().min(1).max(365), expiresAt: z.iso.datetime({ offset: true }),
});
const Accept = z.strictObject({ quoteVersion: z.int().positive(), rights: z.literal(true).optional() });
const Version = z.strictObject({ version: z.int().positive() });
const Revision = Version.extend({
  requestId: z.uuid().toLowerCase().optional(), notes: text(2_500), sceneEdits: Edits.optional(),
  partRevision: partRevisionSchema.optional(), scriptRevision: scriptRevisionSchema.optional(),
});
const Cancellation = z.strictObject({ reason: text(1_000) });
const Support = z.strictObject({ supportMinutes: z.int().min(0).max(1_000_000), operatorCostCents: z.int().min(0).max(MAX_CENTS) });
const iso = (d: Date | null) => d?.toISOString() ?? null;
const total = (row: Pick<OrderRow, 'priceCents' | 'creditCents'>) => row.priceCents === null ? null : row.priceCents - row.creditCents;

function actor(req: FastifyRequest, role?: User['role']): User {
  const user = studioUser(req);
  if (!user || (user.role !== 'CLIENT' && user.role !== 'OWNER') || (role && user.role !== role)) {
    throw new DomainError('Your account cannot perform this action.', 403, 'FORBIDDEN');
  }
  return { id: user.id, role: user.role };
}

function view(row: Stored, user: User): BillingOrder {
  const { satisfaction: _satisfaction, requestId: _key, requestDigest: _digest, member: buyer, creditedSampleId: _, fulfillmentMode: _mode, forecast: _estimate, creative, sceneEdits, ...o } = row;
  const parsed = creative ? Creative.parse(creative) : undefined;
  const plan = parsed?.board?.episode;
  const joins = _mode === 'rehearsal' && o.status === 'IN_REVIEW' && o.previewVersion && plan &&
    o.kind === 'EPISODE' && plan.parts.length > 1 && o.targetSeconds === plan.minutes * 60 ? previewJoins(plan) : undefined;
  const deliveryUrl = o.status === 'DELIVERED' && o.approvedVersion ? `${root}/${o.id}/delivery/${o.approvedVersion}` : null;
  return {
    ...o, kind: o.kind as BillingOrder['kind'], status: o.status as BillingOrderStatus, memberEmail: buyer.email,
    creative: parsed, ...(joins && { previewJoins: joins }), sceneEdits: sceneEdits ? Edits.parse(sceneEdits) : undefined,
    totalCents: total(o), dueAt: o.acceptedAt && o.deliveryDays ? new Date(+o.acceptedAt + o.deliveryDays * DAY).toISOString() : null,
    expiresAt: iso(o.expiresAt), acceptedAt: iso(o.acceptedAt), startedAt: iso(o.startedAt), deliveredAt: iso(o.deliveredAt),
    createdAt: o.createdAt.toISOString(), updatedAt: o.updatedAt.toISOString(), cancelledAt: iso(o.cancelledAt),
    previewUrl: o.status === 'IN_REVIEW' && o.previewVersion ? `${root}/${o.id}/preview/${o.previewVersion}/master` : null,
    deliveryUrl, downloadUrl: deliveryUrl ? deliveryUrl + '/master' : null,
    supportMinutes: user.role === 'OWNER' ? o.supportMinutes : null,
    operatorCostCents: user.role === 'OWNER' ? o.operatorCostCents : null,
  };
}

// Only compact the freshly parsed response, never the persisted brief or a
// transaction input. Keep the trailer, timings and per-story settings intact.
function omitEpisodeScript(order: BillingOrder) {
  for (const part of order.creative?.board?.episode?.parts ?? []) {
    if (part.narration === undefined) continue;
    delete part.narration;
    order.episodeScriptOmitted = true;
  }
}

function metrics(rows: OrderRow[]): BillingMetrics {
  const m: BillingMetrics = {
    deliveredOrders: 0, deliveredEpisodes: 0, cancelledOrders: 0, payingClients: 0, repeatClients: 0, repeatEpisodeClients: 0,
    revenueCents: 0, reservedCents: 0, sampleCreditsCents: 0, operatorCostCents: 0, supportMinutes: 0,
  };
  const clients = new Map<string, { orders: number; episodes: number }>();
  for (const row of rows) {
    m.supportMinutes += row.supportMinutes;
    m.operatorCostCents += row.operatorCostCents;
    if (row.status === 'CANCELLED') m.cancelledOrders++;
    else if (row.status === 'DELIVERED') {
      const buyer = clients.get(row.memberId) ?? { orders: 0, episodes: 0 };
      buyer.orders++;
      if (row.kind === 'EPISODE') { buyer.episodes++; m.deliveredEpisodes++; }
      clients.set(row.memberId, buyer);
      m.deliveredOrders++;
      m.revenueCents += total(row) ?? 0;
      m.sampleCreditsCents += row.creditCents;
    } else if (row.acceptedAt) m.reservedCents += total(row) ?? 0;
  }
  m.payingClients = clients.size;
  for (const buyer of clients.values()) {
    if (buyer.orders >= 2) m.repeatClients++;
    if (buyer.episodes >= 2) m.repeatEpisodeClients++;
  }
  return m;
}

async function lookup(db: Tx, id: string, user: User): Promise<Stored> {
  const order = await db.billingOrder.findFirst({ where: { id, ...(user.role === 'CLIENT' ? { memberId: user.id } : {}) }, include: member });
  if (!order) throw new NotFoundError('Order', id);
  return order;
}

function requireStatus(o: Stored, ...statuses: BillingOrderStatus[]) {
  if (!statuses.some(s => s === o.status)) throw new ConflictError('The order has moved on. Refresh to review its current status.');
}

// A new owner quote normally switches to manual fulfilment. A storyboard must
// retain the sandbox worker, its spending limits and automatic quality checks.
function boardMode(c: AppContainer, o: Stored) {
  if (!hasBoard(o)) return null;
  const board = Creative.safeParse(o.creative).data?.board;
  if (!isBoardSandbox(c.env) || o.fulfillmentMode !== 'rehearsal' || !o.requestId || !board ||
    o.kind !== (board.episode ? 'EPISODE' : 'SAMPLE') || o.targetSeconds !== (board.episode ? board.episode.minutes * 60 : 30)) {
    throw new ConflictError('This storyboard needs a new request with a matching runtime in the rehearsal sandbox.');
  }
  return 'rehearsal' as const;
}

function requireVersion(o: Stored, version: number) {
  requireStatus(o, 'IN_REVIEW');
  if (o.previewVersion !== version) throw new ConflictError('This preview has changed. Review the newest version.');
}

export async function billingOrderRoutes(app: FastifyInstance, c: AppContainer) {
  if (c.env.STUDIO_KIND !== 'customer' || c.env.STUDIO_AUTH !== 'accounts' || !['sandbox', 'stripe_test'].includes(c.env.STUDIO_BILLING)) return;
  const db = c.db;
  const admit = admissionQueue();
  registerCommand(app, c, actor);
  registerSafety(app, c, actor);
  registerSeries(app, c, actor);
  registerProtection(app, c, actor);
  await registerMemory(app, c, actor);
  registerIdentities(app, c, actor);
  await registerUpdates(app, c, actor);
  if (isBoardSandbox(c.env)) app.post(root + '/estimate', { bodyLimit: 1024 }, async req => {
    const user = actor(req, 'CLIENT');
    return db.$transaction(tx => estimateStudioEpisode(tx, c, user.id, req.body), { isolationLevel: 'RepeatableRead' });
  });
  if (isBoardSandbox(c.env)) {
    const draw = proofRenderer();
    app.post(root + '/proof', { bodyLimit: 4096 }, async (req, reply) => {
      const user = actor(req, 'CLIENT');
      reply.header('Cache-Control', 'private, no-store');
      return draw(user.id, req.body);
    });
    app.get(root + '/:id/production-check', async (req, reply) => {
      const user = actor(req);
      const order = await lookup(db, Id.parse(req.params).id, user);
      if (order.kind !== 'EPISODE' || !boardMode(c, order) || order.cancelledAt) {
        throw new NotFoundError('Episode', order.id);
      }
      const { board, kit } = Creative.parse(order.creative);
      reply.header('Cache-Control', 'private, no-store');
      await revisedBoard(db, order, board!);
      return productionReport(board!, kit.color);
    });
  }
  app.get(root + '/schedule', async req => {
    actor(req, 'OWNER');
    return db.$transaction(tx => scheduleView(tx, c.env), { isolationLevel: 'RepeatableRead' });
  });
  const present = async (order: Stored, user: User, monthly?: bigint,
    batch?: Awaited<ReturnType<typeof economics>>): Promise<BillingOrder> => {
    const snapshot = view(order, user);
    const board = snapshot.creative?.board;
    const { partRevision, scriptRevision } = board?.episode ? await revisedBoard(db, order, board) : {};
    const edit = partRevision ?? scriptRevision;
    const part = edit && board?.episode?.parts[edit.index];
    return {
      ...snapshot, partRevision, scriptRevision, production: await showProduction(db, c.env, order, user.role === 'OWNER', monthly, part?.seconds),
      ownerEconomics: user.role === 'OWNER' ? (batch ?? await economics(db, c.env, [order])).get(order.id) : undefined,
    };
  };
  // The order row is always locked before the ledger member. Filter by owner in the
  // locking query as well, so unrelated clients cannot block each other's orders.
  const update = async (id: string, user: User, run: (tx: Tx, o: Stored) => Promise<Stored>) => {
    const saved = await db.$transaction(async tx => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM billing_orders WHERE id = ${id}::uuid AND (${user.role === 'OWNER'} OR member_id = ${user.id}::uuid) FOR UPDATE`;
      if (!locked.length) throw new NotFoundError('Order', id);
      const order = await lookup(tx, id, user);
      await lockMember(tx, order.memberId);
      return run(tx, order);
    }, { maxWait: 15_000 });
    return present(saved, user);
  };

  app.get(root, async (req): Promise<BillingOrdersView> => {
    const user = actor(req);
    const { omitScripts } = OrderList.parse(req.query);
    const rows = await db.billingOrder.findMany({
      where: user.role === 'CLIENT' ? { memberId: user.id } : {}, include: member, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    const automation = c.env.STUDIO_FULFILLMENT === 'off' ? undefined : c.env.STUDIO_FULFILLMENT;
    const owner = user.role === 'OWNER';
    const binding = await db.studioBinding.findUniqueOrThrow({ where: { slot: 1 } });
    const paused = automation && owner ? binding.productionPaused : undefined;
    const monthly = owner && automation ? await monthSpend(db) : undefined;
    const batch = owner ? await economics(db, c.env, rows) : undefined;
    const orders = await Promise.all(rows.map(o => present(o, user, monthly, batch)));
    if (omitScripts) orders.forEach(omitEpisodeScript);
    return { orders, metrics: owner ? metrics(rows) : null,
      adaptive: c.env.STUDIO_PRICING === 'adaptive' || undefined, nativeSamples: c.env.STUDIO_NATIVE_SAMPLES || undefined,
      intakeVersion: owner && automation ? binding.intakeVersion : undefined,
      safetyStopped: owner && !!binding.safetyStopId || undefined,
      standardOffer: await catalogueOffer(db, c.env), automation, paused, intakeClosed: binding.intakeClosed || undefined };
  });
  app.get(root + '/health', async req => {
    actor(req, 'OWNER');
    return studioHealth(c);
  });
  app.post(root + '/intake', async req => {
    const user = actor(req, 'OWNER');
    const { closed, version } = z.strictObject({ closed: z.boolean(), version: z.int().nonnegative() }).parse(req.body);
    // One owner cannot silently undo a later decision from a different session.
    const changed = await db.studioBinding.updateMany({
      where: { slot: 1, kind: 'customer', workspaceId: c.env.STUDIO_ID, intakeVersion: version, intakeClosed: !closed, safetyStopId: null },
      data: { intakeClosed: closed, intakeVersion: { increment: 1 } },
    });
    if (!changed.count) throw new ConflictError('Intake changed. Refresh the status before trying again.');
    req.log.info({ actor: user.id, closed, version: version + 1 }, 'Studio intake changed');
    return { closed, version: version + 1 };
  });
  // Kits are a convenience for the next brief. Every accepted order carries
  // its own snapshot, so editing a kit can never alter work in progress.
  app.get(root + '/kit', async req => {
    const { id } = actor(req, 'CLIENT');
    const { brandKit } = await db.studioMember.findUniqueOrThrow({ where: { id }, select: { brandKit: true } });
    return { kit: brandKit ? Kit.parse(brandKit) : null };
  });
  app.post(root + '/kit', async req => {
    const { id } = actor(req, 'CLIENT');
    const { kit } = z.strictObject({ kit: Kit.nullable() }).parse(req.body);
    return db.$transaction(async tx => {
      await lockMember(tx, id);
      await checkProfile(tx, id);
      await tx.studioMember.update({ where: { id }, data: { brandKit: kit ?? Prisma.DbNull } });
      return { kit };
    });
  });
  app.post(root + '/automation-pause', async req => {
    const user = actor(req, 'OWNER');
    const { paused, intakeVersion } = z.strictObject({
      paused: z.boolean(), intakeVersion: z.int().nonnegative().optional(),
    }).parse(req.body);
    if (c.env.STUDIO_FULFILLMENT === 'off') throw new ConflictError('Production automation is disabled.');
    // Existing callers without a revision can still pause. A historic
    // confirmation must never resume spending after a later emergency.
    const changed = await db.studioBinding.updateMany({
      where: { slot: 1, safetyStopId: null, ...(!paused && { intakeVersion: intakeVersion ?? 0 }) },
      data: { productionPaused: paused },
    });
    if (!changed.count) throw new ConflictError('The studio controls changed. Refresh and review any spending stop before continuing.');
    req.log.info({ actor: user.id, paused }, 'Automatic production pause changed');
    return { paused };
  });
  // An operator may account for a lost response only at its entire reserved
  // maximum. This never creates available credit or resubmits a request.
  app.post(root + '/:id/account-maximum', async req => {
    const user = actor(req, 'OWNER');
    const input = z.strictObject({ id: z.uuid(), maximumMicros: z.string().regex(/^(?:0|[1-9]\d{0,18})$/), verified: z.literal(true) }).parse(req.body);
    return update(Id.parse(req.params).id, user, async (tx, o) => {
      const run = await tx.orderProduction.findFirst({ where: {
        orderId: o.id, version: o.revisionsUsed + 1, mode: 'native', state: { in: ['HELD', 'CANCELLED'] },
      } });
      if (!run || (!run.projectId && o.kind !== 'SAMPLE') || (run.projectId && await tx.job.count({ where: { projectId: run.projectId, status: 'RUNNING' } }))) {
        throw new ConflictError('Wait until production stops and verify the provider statement before reconciling.');
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-spend', 0))`;
      const posted = await tx.orderSpend.updateMany({
        where: { id: input.id, productionId: run.id, spentMicros: null, maximumMicros: BigInt(input.maximumMicros) },
        data: { spentMicros: BigInt(input.maximumMicros), settledAt: new Date(), basis: 'REVIEWED_MAXIMUM' },
      });
      if (!posted.count) throw new ConflictError('The charge changed or has already been recorded. Refresh before continuing.');
      return change(tx, o, user, 'REVIEWED_MAXIMUM', {}, { receipt: input.id, maximumMicros: input.maximumMicros });
    });
  });
  app.post(root + '/:id/retry-production', async req => {
    const user = actor(req, 'OWNER');
    z.strictObject({}).parse(req.body ?? {});
    let queued: Job | undefined;
    const updated = await update(Id.parse(req.params).id, user, async (tx, o) => {
      requireStatus(o, 'RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED');
      await funded(tx, o.id);
      const run = await retryProduction(tx, c.env, o);
      if (run.mode === 'native' && run.projectId && !run.assetId) {
        const project = await tx.project.findUniqueOrThrow({ where: { id: run.projectId } });
        if (project.status === 'FAILED') {
          const job = await tx.job.findFirst({ where: { projectId: project.id, phaseSeq: project.phaseSeq, status: 'FAILED' },
            orderBy: [{ completedAt: 'desc' }, { id: 'desc' }] });
          if (!job) throw new ConflictError('The failed project has no recoverable job.');
          queued = await c.projects.retryJob(job.id, 'member:' + user.id, tx);
        }
      }
      return change(tx, o, user, 'RETRY_PRODUCTION', {}, { version: run.version });
    });
    if (queued) await c.projects.jobQueued(queued);
    return updated;
  });
  app.get(root + '/:id', async req => {
    const user = actor(req);
    return present(await lookup(db, Id.parse(req.params).id, user), user);
  });
  app.post(root, async (req, reply) => {
    const user = actor(req, 'CLIENT');
    const saved = await db.$transaction(tx => createBrief(tx, c, user, req.body));
    return reply.code(201).send(view(saved, user));
  });
  app.post(root + '/:id/quote', async req => {
    const user = actor(req, 'OWNER');
    const input = Quote.parse(req.body);
    return update(Id.parse(req.params).id, user, async (tx, o) => {
      requireStatus(o, 'REQUESTED', 'QUOTED');
      const fulfillmentMode = boardMode(c, o);
      const expiresAt = new Date(input.expiresAt);
      if (!(expiresAt > await now(tx))) throw new ConflictError('Set the quote expiry in the future.');
      const credit = await sampleCredit(tx, o, input.priceCents);
      const estimate = await forecast(tx, c.env, o, 0, credit.creditCents);
      assertQuoteLimits(c.env, { ...o, ...credit, priceCents: input.priceCents, fulfillmentMode }, estimate);
      const quoteVersion = o.quoteVersion + 1;
      return change(tx, o, user, 'QUOTED', { ...input, ...credit, expiresAt, quoteVersion, status: 'QUOTED', fulfillmentMode, forecast: estimate }, { ...input, ...credit, quoteVersion });
    });
  });
  app.post(root + '/:id/accept', async req => {
    const user = actor(req, 'CLIENT');
    const { quoteVersion, rights } = Accept.parse(req.body);
    const { id } = Id.parse(req.params);
    return admit(() => update(id, user, async (tx, o) => {
      if (o.quoteVersion !== quoteVersion) throw new ConflictError('The quote changed. Review the new total before accepting.');
      if (o.acceptedAt && o.status !== 'CANCELLED') return o;
      requireStatus(o, 'QUOTED');
      const storyboard = boardMode(c, o);
      await checkProfile(tx, o.memberId);
      await requireUnblocked(tx, o.memberId);
      if (!rights && (c.env.STUDIO_STOREFRONT !== 'closed' || c.env.STUDIO_REQUIRE_RIGHTS || c.env.STUDIO_FULFILLMENT === 'native')) {
        throw new ConflictError('Confirm that you have permission to use the materials in this order.');
      }
      if (!o.priceCents || !o.expiresAt) throw new ConflictError('Request a new quote before accepting.');
      const credit = await sampleCredit(tx, o, o.priceCents);
      if (credit.sampleOrderId !== o.sampleOrderId || credit.creditCents !== o.creditCents) throw new ConflictError('Your sample credit changed. Ask the studio for an updated quote.');
      const amountCents = o.priceCents - o.creditCents;
      // Never silently change an issued quote. A higher forecast can block
      // acceptance only. A fresh total always requires new client approval.
      if (storyboard || c.env.STUDIO_PRICING === 'adaptive' || c.env.STUDIO_STOREFRONT !== 'closed') {
        assertQuoteLimits(c.env, o, await forecast(tx, c.env, o, 0, credit.creditCents));
      }
      // Acceptance is the only transition into paid work. Serialize across buyers,
      // including fully discounted orders, before allocating the final open slot.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-capacity', 0))`;
      await requireIntake(tx, c, o);
      const acceptedAt = await now(tx);
      if (o.expiresAt <= acceptedAt) throw new ConflictError('This quote has expired. Request an updated quote.');
      await requireSeriesBudget(tx, c.env, o, amountCents, acceptedAt);
      await requireSchedule(tx, c.env, o, acceptedAt);
      if (amountCents > 0) {
        const hold = await reserveOrder(tx, { memberId: o.memberId, orderId: o.id, amountCents });
        if (hold.status !== 'RESERVED') throw new ConflictError('This reservation has already closed.');
      } else await assertNoDebt(tx, o.memberId);
      const reserved = await change(tx, o, user, 'RESERVED', { status: 'RESERVED', acceptedAt, creditedSampleId: o.sampleOrderId }, { quoteVersion, amountCents, ...credit, ...(rights && { rightsVersion: 1 }) });
      await queueProduction(tx, c.env, reserved);
      return reserved;
    }));
  });
  app.post(root + '/:id/start', async req => {
    const user = actor(req, 'OWNER');
    z.strictObject({}).parse(req.body ?? {});
    return update(Id.parse(req.params).id, user, (tx, o) => {
      requireStatus(o, 'RESERVED');
      if (o.fulfillmentMode) throw new ConflictError('This order is managed by the production worker.');
      return change(tx, o, user, 'STARTED', { status: 'IN_PROGRESS', startedAt: new Date() });
    });
  });
  app.post(root + '/:id/preview', async req => {
    const user = actor(req, 'OWNER');
    const { id } = Id.parse(req.params);
    const before = await lookup(db, id, user);
    if (before.fulfillmentMode) throw new ConflictError('This order requires automatic quality checks.');
    requireStatus(before, 'IN_PROGRESS', 'REVISION_REQUESTED');
    const proof = await prepareDelivery(c, id, req.body);
    return update(id, user, async (tx, o) => {
      requireStatus(o, 'IN_PROGRESS', 'REVISION_REQUESTED');
      if (o.previewVersion !== before.previewVersion) throw new ConflictError('The preview changed while it was being checked.');
      const { version } = await attachDelivery(tx, o.id, req.body, proof);
      return change(tx, o, user, 'PREVIEW', { status: 'IN_REVIEW', previewVersion: version }, { version });
    });
  });
  app.post(root + '/:id/revise', async req => {
    const user = actor(req, 'CLIENT');
    const { requestId, version, notes, sceneEdits = [], partRevision, scriptRevision } = Revision.parse(req.body);
    return update(Id.parse(req.params).id, user, async (tx, o) => {
      await checkProfile(tx, o.memberId);
      const details = {
        version, notes, sceneEdits, ...(partRevision && { partRevision }),
        ...(scriptRevision && { scriptRevision }), ...(requestId && { requestId }),
      };
      // The locked order and its immutable event are the receipt. A lost response
      // may be retried even after the next cut arrives. Return current state only.
      if (requestId) {
        const prior = await tx.billingOrderEvent.findFirst({
          where: { orderId: o.id, actorId: user.id, action: 'REVISION_REQUESTED',
            details: { path: ['requestId'], equals: requestId } },
          select: { details: true },
        });
        if (prior) {
          if (isDeepStrictEqual(prior.details, details)) return o;
          throw new ConflictError('This feedback was already submitted with different details. Check the latest preview before requesting more changes.');
        }
      }
      requireVersion(o, version);
      if (o.revisionsUsed >= o.revisionLimit) throw new ConflictError('All revisions in this quote have been used.');
      if (sceneEdits.some(edit => edit.second >= o.targetSeconds)) throw new ConflictError('Choose timestamps inside this video.');
      const edit = partRevision ?? scriptRevision;
      if (edit) {
        if (!requestId || sceneEdits.length || (partRevision && scriptRevision) ||
          o.kind !== 'EPISODE' || !boardMode(c, o) || version !== o.revisionsUsed + 1) {
          throw new ConflictError('Send one visual or narration change separately from other feedback on the current rehearsal preview.');
        }
        const { board } = Creative.parse(o.creative);
        await revisedBoard(tx, o, board!);
        applyPartRevision(board!, edit, o.targetSeconds);
      }
      const revised = await change(tx, o, user, 'REVISION_REQUESTED', {
        status: 'REVISION_REQUESTED', sceneEdits,
        revisionNotes: scriptRevision ? 'Part ' + (scriptRevision.index + 1) + ' only · Narration · ' + scriptRevision.pace + ' pace' : notes,
        revisionsUsed: { increment: 1 },
      }, details);
      await queueProduction(tx, c.env, revised);
      return revised;
    });
  });
  app.post(root + '/:id/approve', async req => {
    const user = actor(req, 'CLIENT');
    const { id } = Id.parse(req.params);
    const { version } = Version.parse(req.body);
    const before = await lookup(db, id, user);
    if (before.status === 'DELIVERED' && before.approvedVersion === version) return present(before, user);
    requireVersion(before, version);
    await verifyPreview(c, id, version, user.id);
    return update(id, user, async (tx, o) => {
      if (o.status === 'DELIVERED' && o.approvedVersion === version) return o;
      requireVersion(o, version);
      await checkProfile(tx, o.memberId);
      await approveDelivery(tx, id, version);
      await transition(tx, o, 'DELIVERED');
      const amountCents = total(o);
      if (amountCents === null || amountCents < 0 || !o.acceptedAt) throw new ConflictError('This order has no confirmed quote.');
      if (amountCents === 0) await assertNoDebt(tx, o.memberId);
      else {
        const settled = await settleOrder(tx, { memberId: o.memberId, orderId: o.id });
        if (settled.amountCents !== amountCents) throw new ConflictError('The reservation does not match the quote.');
      }
      await queueDelivery(tx, c.env, o.id, o.memberId);
      return change(tx, o, user, 'DELIVERED', { status: 'DELIVERED', approvedVersion: version, deliveredAt: new Date() }, { version, amountCents: total(o) });
    });
  });
  app.post(root + '/:id/cancel', async req => {
    const user = actor(req);
    const { reason } = Cancellation.parse(req.body);
    return update(Id.parse(req.params).id, user, async (tx, o) => {
      if (o.status === 'CANCELLED') return o;
      if (user.role === 'CLIENT') requireStatus(o, 'REQUESTED', 'QUOTED', 'RESERVED');
      if (o.status === 'DELIVERED') throw new ConflictError('Delivered orders cannot be cancelled.');
      await transition(tx, o, 'CANCELLED');
      if (o.acceptedAt && total(o)) await releaseOrder(tx, { memberId: o.memberId, orderId: o.id });
      return change(tx, o, user, 'CANCELLED', { status: 'CANCELLED', cancelledAt: new Date(), reason, creditedSampleId: null });
    });
  });
  app.post(root + '/:id/support', async req => {
    const user = actor(req, 'OWNER');
    const input = Support.parse(req.body);
    return update(Id.parse(req.params).id, user, (tx, o) => change(tx, o, user, 'SUPPORT', input, input));
  });
}
