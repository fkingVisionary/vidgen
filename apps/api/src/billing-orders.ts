import { createHash } from 'node:crypto';
import { requireIntake, studioHealth } from './order-health.ts';
import { registerSafety } from './order-safety.ts';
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
import { assertAffordable, forecast } from './order-forecast.ts';
import { economics } from './order-profit.ts';
import { autoMode, queueProduction, retryProduction, showProduction, transition } from './order-state.ts';

const root = '/api/billing/orders';
const DAY = 86_400_000;
const MAX_CENTS = 9_999_999;
const Id = z.object({ id: z.uuid().toLowerCase() });
const text = (limit: number) => z.string().trim().min(1).max(limit).refine(value => !value.includes('\0'));
const requestKey = z.uuid().toLowerCase().optional();
const CustomOrder = z.strictObject({
  requestId: requestKey,
  creative: Creative.optional(),
  kind: z.enum(['SAMPLE', 'EPISODE']), brief: text(5_000), style: text(500), targetSeconds: z.int().min(1).max(7_200),
}).refine(x => x.kind !== 'SAMPLE' || x.targetSeconds === 30, { path: ['targetSeconds'], message: 'Samples are 30 seconds.' });
const NewOrder = z.union([CustomOrder, z.strictObject({
  requestId: requestKey,
  creative: Creative.optional(),
  kind: z.enum(['SAMPLE', 'EPISODE']), brief: text(5_000), standard: z.literal(true),
})]).refine(o => o.kind !== 'SAMPLE' || (o.creative?.script.length ?? 0) <= 700, 'Keep the sample script within 700 characters.');
const Quote = z.strictObject({
  priceCents: z.int().positive().max(MAX_CENTS), revisionLimit: z.int().min(0).max(50),
  deliveryDays: z.int().min(1).max(365), expiresAt: z.iso.datetime({ offset: true }),
});
const Accept = z.strictObject({ quoteVersion: z.int().positive() });
const Version = z.strictObject({ version: z.int().positive() });
const Revision = Version.extend({ notes: text(2_500), sceneEdits: Edits.optional() });
const Cancellation = z.strictObject({ reason: text(1_000) });
const Support = z.strictObject({ supportMinutes: z.int().min(0).max(1_000_000), operatorCostCents: z.int().min(0).max(MAX_CENTS) });
const member = { member: { select: { email: true } } } as const;
type Stored = OrderRow & { member: { email: string } };
type User = { id: string; role: 'CLIENT' | 'OWNER' };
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
  const deliveryUrl = o.status === 'DELIVERED' && o.approvedVersion ? `${root}/${o.id}/delivery/${o.approvedVersion}` : null;
  return {
    ...o, kind: o.kind as BillingOrder['kind'], status: o.status as BillingOrderStatus, memberEmail: buyer.email,
    creative: creative ? Creative.parse(creative) : undefined, sceneEdits: sceneEdits ? Edits.parse(sceneEdits) : undefined,
    totalCents: total(o), dueAt: o.acceptedAt && o.deliveryDays ? new Date(+o.acceptedAt + o.deliveryDays * DAY).toISOString() : null,
    expiresAt: iso(o.expiresAt), acceptedAt: iso(o.acceptedAt), startedAt: iso(o.startedAt), deliveredAt: iso(o.deliveredAt),
    createdAt: o.createdAt.toISOString(), updatedAt: o.updatedAt.toISOString(), cancelledAt: iso(o.cancelledAt),
    previewUrl: o.status === 'IN_REVIEW' && o.previewVersion ? `${root}/${o.id}/preview/${o.previewVersion}/master` : null,
    deliveryUrl, downloadUrl: deliveryUrl ? deliveryUrl + '/master' : null,
    supportMinutes: user.role === 'OWNER' ? o.supportMinutes : null,
    operatorCostCents: user.role === 'OWNER' ? o.operatorCostCents : null,
  };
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

function requireVersion(o: Stored, version: number) {
  requireStatus(o, 'IN_REVIEW');
  if (o.previewVersion !== version) throw new ConflictError('This preview has changed. Review the newest version.');
}

async function checkProfile(tx: Tx, memberId: string) {
  const profile = await tx.billingProfile.findUnique({ where: { memberId } });
  if (profile?.deletionRequestedAt || profile?.closingAt || profile?.closedAt) throw new ConflictError('Your account is closing. No new work or charges can be authorised.');
}

/** Read the current time after waiting on locks, even across hosts with different clocks. */
async function now(tx: Tx) {
  const [row] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at`;
  if (!row) throw new Error('Missing database time');
  return row.at;
}

/** Under the ledger's member lock. A quote can show a discount, but only explicit acceptance consumes it.
 * Recheck on acceptance, including when a newly delivered sample now qualifies. Never silently change a total. */
async function sampleCredit(tx: Tx, o: Stored, priceCents: number) {
  const none = { sampleOrderId: null, creditCents: 0 };
  if (o.kind !== 'EPISODE') return none;
  const prior = await tx.billingOrder.findFirst({
    where: { memberId: o.memberId, kind: 'EPISODE', acceptedAt: { not: null }, status: { not: 'CANCELLED' } }, select: { id: true },
  });
  if (prior) return none;
  const [sample] = await tx.$queryRaw<{ id: string; amount: number }[]>`
    SELECT s.id, r.amount_cents AS amount FROM billing_orders s
    JOIN billing_reservations r ON r.order_id = s.id::text AND r.member_id = s.member_id
    WHERE s.member_id = ${o.memberId}::uuid AND s.kind = 'SAMPLE' AND s.status = 'DELIVERED' AND r.status = 'SETTLED'
    ORDER BY r.amount_cents DESC, s.delivered_at DESC, s.id LIMIT 1`;
  return sample ? { sampleOrderId: sample.id, creditCents: Math.min(priceCents, sample.amount) } : none;
}

/** Order snapshots and their history commit atomically with the reservation and immutable delivery proof. */
async function change(tx: Tx, o: Stored, user: User, action: string, data: Prisma.BillingOrderUpdateInput, details: Prisma.InputJsonObject = {}) {
  return tx.billingOrder.update({
    where: { id: o.id }, data: { ...data, events: { create: { actorId: user.id, action, details } } }, include: member,
  });
}

export async function billingOrderRoutes(app: FastifyInstance, c: AppContainer) {
  if (c.env.STUDIO_KIND !== 'customer' || c.env.STUDIO_AUTH !== 'accounts' || !['sandbox', 'stripe_test'].includes(c.env.STUDIO_BILLING)) return;
  const db = c.db;
  registerSafety(app, c, actor);
  await registerMemory(app, c, actor);
  await registerUpdates(app, c, actor);
  app.get(root + '/schedule', async req => {
    actor(req, 'OWNER');
    return db.$transaction(tx => scheduleView(tx, c.env), { isolationLevel: 'RepeatableRead' });
  });
  const present = async (order: Stored, user: User, monthly?: bigint,
    batch?: Awaited<ReturnType<typeof economics>>): Promise<BillingOrder> => ({
    ...view(order, user), production: await showProduction(db, c.env, order, user.role === 'OWNER', monthly),
    ownerEconomics: user.role === 'OWNER' ? (batch ?? await economics(db, c.env, [order])).get(order.id) : undefined,
  });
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
    });
    return present(saved, user);
  };

  app.get(root, async (req): Promise<BillingOrdersView> => {
    const user = actor(req);
    const rows = await db.billingOrder.findMany({
      where: user.role === 'CLIENT' ? { memberId: user.id } : {}, include: member, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    });
    const automation = c.env.STUDIO_FULFILLMENT === 'off' ? undefined : c.env.STUDIO_FULFILLMENT;
    const owner = user.role === 'OWNER';
    const binding = await db.studioBinding.findUniqueOrThrow({ where: { slot: 1 } });
    const paused = automation && owner ? binding.productionPaused : undefined;
    const monthly = owner && automation ? await monthSpend(db) : undefined;
    const batch = owner ? await economics(db, c.env, rows) : undefined;
    return { orders: await Promise.all(rows.map(o => present(o, user, monthly, batch))), metrics: owner ? metrics(rows) : null,
      adaptive: c.env.STUDIO_PRICING === 'adaptive' || undefined, nativeSamples: c.env.STUDIO_NATIVE_SAMPLES || undefined,
      intakeVersion: owner && automation ? binding.intakeVersion : undefined,
      safetyStopped: owner && !!binding.safetyStopId || undefined,
      standardOffer: c.env.STUDIO_STANDARD_OFFER, automation, paused, intakeClosed: binding.intakeClosed || undefined };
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
    const { requestId, ...input } = NewOrder.parse(req.body);
    // Hash the validated, normalised schema fields, independent of JSON key order.
    const requestDigest = requestId ? createHash('sha256').update(JSON.stringify(input)).digest('hex') : null;
    const saved = await db.$transaction(async tx => {
      await lockMember(tx, user.id);
      await checkProfile(tx, user.id);
      if (requestId) {
        const existing = await tx.billingOrder.findUnique({
          where: { memberId_requestId: { memberId: user.id, requestId } }, include: member,
        });
        if (existing) {
          if (requestDigest !== existing.requestDigest) throw new ConflictError('This submission belongs to a different brief. Review your existing projects.');
          return existing;
        }
      }
      await requireIntake(tx, c);
      const current = await now(tx);
      const recent = await tx.billingOrder.count({ where: { memberId: user.id, createdAt: { gte: new Date(+current - DAY) } } });
      // An expired quote remains available for re-quoting, but cannot be accepted or block a new brief.
      const open = await tx.billingOrder.count({
        where: {
          memberId: user.id,
          OR: [
            { status: { notIn: ['DELIVERED', 'CANCELLED', 'QUOTED'] } },
            { status: 'QUOTED', expiresAt: { gt: current } },
          ],
        },
      });
      if (recent >= 20 || open >= 20) throw new DomainError('You can have 20 open requests and submit up to 20 briefs per day.', 429, 'RATE_LIMITED');
      const offer = 'standard' in input ? c.env.STUDIO_STANDARD_OFFER : undefined;
      if ('standard' in input && !offer) throw new ConflictError('This studio format is unavailable. Request a custom quote.');
      const { kind, brief, creative } = input;
      const format = 'style' in input ? input : {
        kind, brief, creative, style: offer!.style, targetSeconds: kind === 'SAMPLE' ? 30 : offer!.episodeMinutes * 60,
      };
      const order = await tx.billingOrder.create({
        data: { ...format, requestId, requestDigest, memberId: user.id, events: { create: { actorId: user.id, action: 'REQUESTED' } } }, include: member,
      });
      const base = offer ? (kind === 'SAMPLE' ? offer.sampleCents : offer.episodeCents) : 0;
      // Standard episodes carry the same sample allowance for EVERY buyer.
      // Derive it independently of eligibility, so applying a buyer's discount
      // cannot itself raise their gross quote. Existing and custom sample
      // credits above the allowance still get the same affordability check.
      const adaptive = c.env.STUDIO_PRICING === 'adaptive';
      const eligible = await sampleCredit(tx, order, MAX_CENTS);
      let allowance = eligible.creditCents;
      if (offer && kind === 'EPISODE' && adaptive) {
        const sample = await forecast(tx, c.env, { ...order, kind: 'SAMPLE', targetSeconds: 30 }, offer.sampleCents, 0);
        if (sample.suggestedCents === null) throw new ConflictError('This format requires a custom quote.');
        allowance = sample.suggestedCents;
      }
      const estimate = await forecast(tx, c.env, order, base, allowance);
      if (!offer) return tx.billingOrder.update({ where: { id: order.id }, data: { forecast: estimate }, include: member });
      const priceCents = adaptive ? estimate.suggestedCents : base;
      if (priceCents === null) throw new ConflictError('This format requires a custom quote.');
      const credit = { ...eligible, creditCents: Math.min(priceCents, eligible.creditCents) };
      const fulfillmentMode = autoMode(c.env, kind, !!creative);
      assertAffordable(c.env, { ...order, ...credit, priceCents, fulfillmentMode }, estimate);
      const terms = { priceCents, ...credit, revisionLimit: offer.revisionLimit, deliveryDays: offer.deliveryDays, quoteVersion: 1 };
      const expiresAt = new Date(+current + 7 * DAY);
      return change(tx, order, user, 'QUOTED', { ...terms, expiresAt, status: 'QUOTED', fulfillmentMode, forecast: estimate },
        { ...terms, standard: true, expiresAt: expiresAt.toISOString() });
    });
    return reply.code(201).send(view(saved, user));
  });
  app.post(root + '/:id/quote', async req => {
    const user = actor(req, 'OWNER');
    const input = Quote.parse(req.body);
    return update(Id.parse(req.params).id, user, async (tx, o) => {
      requireStatus(o, 'REQUESTED', 'QUOTED');
      const expiresAt = new Date(input.expiresAt);
      if (!(expiresAt > await now(tx))) throw new ConflictError('Set the quote expiry in the future.');
      const credit = await sampleCredit(tx, o, input.priceCents);
      const estimate = await forecast(tx, c.env, o, 0, credit.creditCents);
      assertAffordable(c.env, { ...o, ...credit, priceCents: input.priceCents, fulfillmentMode: null }, estimate);
      const quoteVersion = o.quoteVersion + 1;
      return change(tx, o, user, 'QUOTED', { ...input, ...credit, expiresAt, quoteVersion, status: 'QUOTED', fulfillmentMode: null, forecast: estimate }, { ...input, ...credit, quoteVersion });
    });
  });
  app.post(root + '/:id/accept', async req => {
    const user = actor(req, 'CLIENT');
    const { quoteVersion } = Accept.parse(req.body);
    return update(Id.parse(req.params).id, user, async (tx, o) => {
      if (o.quoteVersion !== quoteVersion) throw new ConflictError('The quote changed. Review the new total before accepting.');
      if (o.acceptedAt && o.status !== 'CANCELLED') return o;
      requireStatus(o, 'QUOTED');
      await checkProfile(tx, o.memberId);
      if (!o.priceCents || !o.expiresAt) throw new ConflictError('Request a new quote before accepting.');
      const credit = await sampleCredit(tx, o, o.priceCents);
      if (credit.sampleOrderId !== o.sampleOrderId || credit.creditCents !== o.creditCents) throw new ConflictError('Your sample credit changed. Ask the studio for an updated quote.');
      const amountCents = o.priceCents - o.creditCents;
      // Never silently change an issued quote. A higher forecast can block
      // acceptance only. A fresh total always requires new client approval.
      if (c.env.STUDIO_PRICING === 'adaptive') {
        assertAffordable(c.env, o, await forecast(tx, c.env, o, 0, credit.creditCents));
      }
      // Acceptance is the only transition into paid work. Serialize across buyers,
      // including fully discounted orders, before allocating the final open slot.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('studio:order-capacity', 0))`;
      await requireIntake(tx, c, o);
      const acceptedAt = await now(tx);
      if (o.expiresAt <= acceptedAt) throw new ConflictError('This quote has expired. Request an updated quote.');
      await requireSchedule(tx, c.env, o, acceptedAt);
      if (amountCents > 0) {
        const hold = await reserveOrder(tx, { memberId: o.memberId, orderId: o.id, amountCents });
        if (hold.status !== 'RESERVED') throw new ConflictError('This reservation has already closed.');
      } else await assertNoDebt(tx, o.memberId);
      const reserved = await change(tx, o, user, 'RESERVED', { status: 'RESERVED', acceptedAt, creditedSampleId: o.sampleOrderId }, { quoteVersion, amountCents, ...credit });
      await queueProduction(tx, c.env, reserved);
      return reserved;
    });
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
    const { version, notes, sceneEdits = [] } = Revision.parse(req.body);
    return update(Id.parse(req.params).id, user, async (tx, o) => {
      requireVersion(o, version);
      await checkProfile(tx, o.memberId);
      if (o.revisionsUsed >= o.revisionLimit) throw new ConflictError('All revisions in this quote have been used.');
      if (sceneEdits.some(edit => edit.second >= o.targetSeconds)) throw new ConflictError('Choose timestamps inside this video.');
      const revised = await change(tx, o, user, 'REVISION_REQUESTED', {
        status: 'REVISION_REQUESTED', revisionNotes: notes, sceneEdits, revisionsUsed: { increment: 1 },
      }, { version, notes, sceneEdits });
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
