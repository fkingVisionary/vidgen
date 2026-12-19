import { seriesDueDate, seriesForecast, seriesKey, type SeriesProfile, type SeriesSlot, type SeriesView, type StudioSeries } from '@docengine/core';
import type { BillingOrder, StudioSeriesSlot, Tx } from '@docengine/database';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { lockMember } from './billing-ledger.ts';
import type { AppContainer } from './container.ts';
import type { Env } from './env.ts';
import { checkProfile, createBrief, episodePrice } from './order-create.ts';
import { Direction, Kit } from './order-creative.ts';
import { requireIntake } from './order-health.ts';
import { requireUnblocked } from './order-protection.ts';
import { scheduleView } from './order-schedule.ts';

const root = '/api/billing/orders/series';
const uuid = z.uuid().toLowerCase();
const version = z.int().positive();
const day = z.iso.date().refine(d => d >= '2000-01-01');
const text = (max: number, min = 0) => z.string().trim().min(min).max(max).refine(v => !v.includes('\0'));
const profileSchema = z.strictObject({
  name: text(80, 1), niche: text(180, 1), series: text(100), continuity: text(1000),
  kit: Kit, direction: Direction.optional(), cadence: z.enum(['weekly', 'twice-weekly', 'monthly']),
  firstDate: day, monthlyCents: z.int().min(1).max(99_999_999), shortsPerEpisode: z.int().min(0).max(12),
});
const save = z.strictObject({ id: uuid.optional(), profile: profileSchema, version: z.int().nonnegative() });
const batch = z.strictObject({
  version, priceCents: z.int().positive(), rights: z.literal(true),
  items: z.array(z.strictObject({ date: day, topic: text(500, 5) })).min(1).max(12),
});
const pause = z.strictObject({ version, paused: z.boolean() });
const choice = z.strictObject({ version, slotId: uuid });
const terms = z.strictObject({
  profile: profileSchema, style: z.string(), episodeMinutes: z.int(), deliveryDays: z.int(), revisionLimit: z.int(),
});
type Actor = (req: FastifyRequest, role: 'CLIENT') => { id: string };
type Ctx = Pick<AppContainer, 'db' | 'env'>;
const conflict = () => new ConflictError('Your calendar changed. Refresh before scheduling more episodes.');

async function calendarDay(tx: Tx, env: Env) {
  const [{ today }] = await tx.$queryRaw<[{ today: string }]>`
    SELECT to_char(clock_timestamp() AT TIME ZONE ${env.STUDIO_REPORT_TIMEZONE}, 'YYYY-MM-DD') AS today`;
  return today;
}

function slotView(row: StudioSeriesSlot): SeriesSlot {
  const { id, date, topic, sequence, estimateCents, orderId, note, dueDate } = row;
  return { id, date, topic, sequence, estimateCents, orderId, note, dueDate, state: row.state as SeriesSlot['state'] };
}

async function read(tx: Tx, c: Ctx, memberId: string): Promise<SeriesView> {
  const offer = c.env.STUDIO_STANDARD_OFFER;
  const rows = await tx.studioSeries.findMany({
    where: { memberId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { slots: { orderBy: { sequence: 'asc' } } },
  });
  const channels = rows.map(({ id, profile, version, paused, slots }): StudioSeries => ({
    ...profileSchema.parse(profile), id, version, paused, slots: slots.map(slotView),
  }));
  const binding = await tx.studioBinding.findFirstOrThrow({ where: { slot: 1 } });
  const client = await tx.studioMember.findUniqueOrThrow({ where: { id: memberId }, select: { ordersBlocked: true } });
  const schedule = await scheduleView(tx, c.env);
  // No other buyers' identifiers, finances, deadlines or queue rows in the forecast.
  const clearAt = schedule.clearAt && new Date(Math.ceil(Date.parse(schedule.clearAt) / 900_000) * 900_000).toISOString();
  return {
    channels, today: await calendarDay(tx, c.env), timeZone: c.env.STUDIO_REPORT_TIMEZONE,
    priceCents: await episodePrice(tx, c.env), deliveryDays: offer?.deliveryDays ?? 0, episodeMinutes: offer?.episodeMinutes ?? 0,
    intakeClosed: binding.intakeClosed || client.ordersBlocked,
    availableSlots: schedule.freeSlots, clearAt,
  };
}

function episodeBrief(profile: SeriesProfile, slot: StudioSeriesSlot) {
  return [
    slot.topic,
    'Channel: ' + profile.name,
    'Subject area: ' + profile.niche,
    (profile.series || 'Series') + ' · Episode ' + slot.sequence,
    profile.continuity && 'Continuity notes: ' + profile.continuity,
  ].filter(Boolean).join('\n');
}

// This path never accepts a quote. There is no reservation or dispatch until
// the authenticated buyer explicitly accepts the individual order.
async function issue(tx: Tx, c: AppContainer, memberId: string, slot: StudioSeriesSlot) {
  const snapshot = terms.parse(slot.snapshot);
  const offer = c.env.STUDIO_STANDARD_OFFER;
  const { profile } = snapshot;
  if (!offer || offer.style !== snapshot.style || offer.episodeMinutes !== snapshot.episodeMinutes ||
      offer.deliveryDays !== snapshot.deliveryDays || offer.revisionLimit !== snapshot.revisionLimit ||
      await episodePrice(tx, c.env) !== slot.estimateCents) {
    throw new ConflictError('This offer changed. Skip the date and plan it again with the current terms.');
  }
  const order = await createBrief(tx, c, { id: memberId, role: 'CLIENT' }, {
    standard: true, kind: 'EPISODE', brief: episodeBrief(profile, slot),
    creative: { kit: profile.kit, direction: profile.direction, script: '' },
  });
  if (order.priceCents !== slot.estimateCents) throw conflict();
  await tx.studioSeriesSlot.update({
    where: { id: slot.id }, data: { state: 'QUOTED', orderId: order.id, note: null },
  });
}

/** Call after locking the buyer. All their orders, including two different quotes
 * accepted at once, compete for one channel budget in the actual acceptance month. */
export async function requireSeriesBudget(tx: Tx, env: Env, order: BillingOrder, amount: number, at: Date) {
  const slot = await tx.studioSeriesSlot.findUnique({ where: { orderId: order.id }, include: { series: true } });
  if (!slot) return;
  const { series } = slot;
  if (series.memberId !== order.memberId || slot.state !== 'QUOTED') throw conflict();
  const profile = profileSchema.parse(series.profile);
  const [row] = await tx.$queryRaw<[{ used: bigint }]>`
    SELECT coalesce(sum(o.price_cents - o.credit_cents), 0)::bigint AS used
    FROM studio_series_slots s JOIN billing_orders o ON o.id = s.order_id
    WHERE s.series_id = ${series.id}::uuid AND o.member_id = ${order.memberId}::uuid AND o.status <> 'CANCELLED'
      AND date_trunc('month',o.accepted_at AT TIME ZONE ${env.STUDIO_REPORT_TIMEZONE}) =
          date_trunc('month',${at}::timestamptz AT TIME ZONE ${env.STUDIO_REPORT_TIMEZONE})`;
  if (row.used + BigInt(amount) > BigInt(profile.monthlyCents)) {
    throw new ConflictError('The channel monthly limit would be exceeded. No funds were reserved.');
  }
}

export function registerSeries(app: FastifyInstance, c: AppContainer, actor: Actor) {
  const db = c.db;
  const write = (req: FastifyRequest, apply: (tx: Tx, memberId: string, today: string) => Promise<void>) => {
    const { id } = actor(req, 'CLIENT');
    return db.$transaction(async tx => {
      await lockMember(tx, id);
      await checkProfile(tx, id);
      const today = await calendarDay(tx, c.env);
      await apply(tx, id, today);
      return read(tx, c, id);
    }, { timeout: 15_000 });
  };
  app.get(root, async req => {
    const { id } = actor(req, 'CLIENT');
    return db.$transaction(tx => read(tx, c, id), { isolationLevel: 'RepeatableRead', timeout: 10_000 });
  });
  app.post(root, req => write(req, async (tx, memberId, today) => {
    const { profile, version, id } = save.parse(req.body);
    if (profile.firstDate > seriesDueDate(today, 365)) throw new ConflictError('Choose a first date within the next year.');
    const records = await tx.studioSeries.findMany({ where: { memberId } });
    const name = seriesKey(profile.name);
    if (!name || records.some(row => row.id !== id && seriesKey(profileSchema.parse(row.profile).name) === name)) {
      throw new ConflictError('Choose a distinct channel name containing letters or numbers.');
    }
    if (!id) {
      if (version !== 0) throw conflict();
      if (records.length >= 8) throw new ConflictError('Each account can save up to eight channel profiles.');
      await tx.studioSeries.create({ data: { memberId, profile } });
      return;
    }
    const updated = await tx.studioSeries.updateMany({
      where: { id, memberId, version }, data: { profile, version: { increment: 1 } },
    });
    if (!updated.count) throw conflict();
  }));

  for (const action of ['approve', 'pause', 'skip', 'retry'] as const) {
    app.post(root + '/:id/' + action, req => write(req, async (tx, memberId, today) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const channel = await tx.studioSeries.findFirst({ where: { id, memberId } });
      if (!channel) throw new NotFoundError('Channel profile', id);
      const input = (action === 'pause' ? pause : action === 'approve' ? batch : choice).parse(req.body);
      if (input.version !== channel.version) throw conflict();
      const profile = profileSchema.parse(channel.profile);
      if ('paused' in input) {
        if (channel.paused === input.paused) throw conflict();
        await tx.studioSeries.update({ where: { id }, data: { paused: input.paused, version: { increment: 1 } } });
        return;
      }
      if ('slotId' in input) {
        const slot = await tx.studioSeriesSlot.findFirst({ where: { id: input.slotId, seriesId: id } });
        if (!slot || slot.orderId || !['PLANNED','HELD'].includes(slot.state)) throw conflict();
        if (action === 'skip') {
          await tx.studioSeriesSlot.update({ where: { id: slot.id }, data: { state: 'SKIPPED', note: null } });
        } else {
          if (slot.state !== 'HELD' || slot.date > today || channel.paused) throw conflict();
          await issue(tx, c, memberId, slot);
        }
      } else {
        if (channel.paused) throw new ConflictError('Resume the channel before scheduling new episodes.');
        await requireUnblocked(tx, memberId);
        await requireIntake(tx, c);
        const offer = c.env.STUDIO_STANDARD_OFFER;
        if (!offer || input.priceCents !== await episodePrice(tx, c.env)) throw new ConflictError('The offer changed. Refresh your calendar.');
        const history = await tx.studioSeriesSlot.findMany({
          where: { seriesId: id }, orderBy: { sequence: 'desc' }, include: { order: { select: { status: true } } },
        });
        const active = history.filter(slot => slot.state !== 'SKIPPED' && slot.order?.status !== 'CANCELLED');
        const items = input.items.sort((a, b) => a.date.localeCompare(b.date));
        const dates = new Set(active.map(s => s.date));
        const topics = new Set(active.map(s => seriesKey(s.topic)));
        for (const item of items) {
          if (item.date < today || item.date > seriesDueDate(today, 365)) throw new ConflictError('Choose dates from today through the next year.');
          const key = seriesKey(item.topic);
          if (!key || topics.has(key) || dates.has(item.date)) throw new ConflictError('Each planned episode needs a distinct topic and day in this channel.');
          dates.add(item.date);
          topics.add(key);
        }
        if (seriesForecast(items, profile, input.priceCents, active.map(slotView)).some(month => month.overBudget)) {
          throw new ConflictError('The calendar exceeds a monthly channel limit. Remove an episode or change the plan.');
        }
        const { style, episodeMinutes, deliveryDays, revisionLimit } = offer;
        const snapshot = { profile, style, episodeMinutes, deliveryDays, revisionLimit };
        let sequence = history[0]?.sequence ?? 0;
        for (const item of items) {
          const slot = await tx.studioSeriesSlot.create({ data: {
            ...item, seriesId: id, sequence: ++sequence, estimateCents: input.priceCents, rightsVersion: 1,
            dueDate: seriesDueDate(item.date, deliveryDays), snapshot,
          } });
          if (slot.date === today) await issue(tx, c, memberId, slot);
        }
      }
      await tx.studioSeries.update({ where: { id }, data: { version: { increment: 1 } } });
    }));
  }
}

/** One transaction per slot. On a predictable failure the quote is rolled back
 * before a second fenced transaction marks it for explicit review. */
export async function prepareSeriesQuotes(c: AppContainer) {
  const { db, env } = c;
  if (env.STUDIO_KIND !== 'customer' || env.STUDIO_AUTH !== 'accounts' || env.STUDIO_BILLING === 'off') return 0;
  const today = await calendarDay(db, env);
  const candidates = await db.studioSeriesSlot.findMany({
    where: { state: 'PLANNED', date: { lte: today }, series: { paused: false } },
    orderBy: [{ date: 'asc' }, { id: 'asc' }], take: 20, select: { id: true, series: { select: { memberId: true } } },
  });
  let issued = 0;
  for (const candidate of candidates) {
    const { memberId } = candidate.series;
    const attempt = (held: boolean) => db.$transaction(async tx => {
      await lockMember(tx, memberId);
      const slot = await tx.studioSeriesSlot.findFirst({
        where: { id: candidate.id, state: 'PLANNED', date: { lte: today }, series: { memberId, paused: false } },
      });
      if (!slot) return false;
      if (held) {
        await tx.studioSeriesSlot.update({ where: { id: slot.id }, data: {
          state: 'HELD', note: 'Quote preparation paused. Check the current offer and intake before retrying.',
        } });
      } else await issue(tx, c, memberId, slot);
      await tx.studioSeries.update({ where: { id: slot.seriesId }, data: { version: { increment: 1 } } });
      return !held;
    });
    try {
      if (await attempt(false)) issued++;
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      await attempt(true);
    }
  }
  return issued;
}
