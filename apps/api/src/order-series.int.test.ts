import { randomUUID } from 'node:crypto';
import { seriesDueDate, type SeriesProfile, type SeriesView } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { creditPayment } from './billing-ledger.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { orderChannel } from './order-channel.ts';
import { expireStudioRecords } from './order-retention.ts';
import { prepareSeriesQuotes } from './order-series.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';

const db = useTestDatabase();
const orders = '/api/billing/orders';
const root = orders + '/series';
const [buyer, other, owner] = [randomUUID(), randomUUID(), randomUUID()] as const;
const offer = { style: 'Paper', episodeMinutes: 2, episodeCents: 3200, sampleCents: 500, deliveryDays: 4, revisionLimit: 1 };
const config = {
  NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-series-build',
  STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'series-test', STUDIO_BILLING: 'sandbox',
  STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_FULFILLMENT: 'rehearsal', STUDIO_REQUIRE_RIGHTS: 'true',
  STUDIO_BOOTSTRAP_EMAIL: 'bootstrap@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(),
  STUDIO_ORDER_LIMIT: '4', STUDIO_RESERVED_SLOTS: '1', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
  STUDIO_ORDER_CAP_CENTS: '1500', STUDIO_MONTHLY_CAP_CENTS: '10000', STUDIO_CALL_CAP_CENTS: '1000',
};
let app: FastifyInstance;
let c: AppContainer;
let today: string;
let profile: SeriesProfile;

const call = (id: string, url: string, payload?: object) => app.inject({
  url, method: payload ? 'POST' : 'GET', headers: { cookie: 'studio=' + id, 'x-studio-action': '1' },
  ...(payload && { payload }),
});
async function read(url = root, payload?: object) {
  const res = await call(buyer, url, payload);
  expect(res.statusCode, res.body).toBe(200);
  return res.json<SeriesView>();
}
async function add(input = profile) {
  const view = await read(root, { version: 0, profile: input });
  return view.channels.find(row => row.name === input.name)!;
}
const next = (n: number) => seriesDueDate(today, n);
const item = (n: number) => ({ date: next(n), topic: 'Story of the reef number ' + n });
const plan = (version: number, ...days: number[]) => ({ version, priceCents: offer.episodeCents, rights: true, items: days.map(item) });
const path = (id: string, action: string) => root + '/' + id + '/' + action;
const accept = (id: string, rights = true) => call(buyer, orders + '/' + id + '/accept', { quoteVersion: 1, ...(rights && { rights: true }) });

beforeEach(async () => {
  const env = parseEnv(config);
  await assertStudioBinding(db, env);
  for (const id of [buyer, other, owner]) {
    await db.studioMember.create({ data: {
      id, email: id + '@example.test', role: id === owner ? 'OWNER' : 'CLIENT', name: 'Test', passwordHash: 'unused',
      sessions: { create: { tokenHash: tokenHash(id), expiresAt: new Date(Date.now() + 300_000) } },
    } });
  }
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
  today = (await read()).today;
  profile = {
    name: 'Reef studio', niche: 'Marine life', series: 'Coral', continuity: 'Same marine biologist each week',
    kit: { name: 'Reef', audience: 'Families', tone: 'Curious', color: '#234567', voice: 'warm', look: 'paper' },
    firstDate: today, cadence: 'twice-weekly', monthlyCents: 12800, shortsPerEpisode: 6,
  };
});
afterEach(async () => { await app?.close(); await c?.close(); });

describe('recurring quote preparation', () => {
  it('hides an unaffordable episode before a future calendar can be approved', async () => {
    const channel = await add();
    const price = (await read()).priceCents;
    c.env.STUDIO_CALL_CAP_CENTS = 150;
    expect((await read()).priceCents).toBeNull();
    expect((await call(buyer, path(channel.id, 'approve'), { ...plan(1, 7), priceCents: price })).statusCode).toBe(409);
    expect(await db.studioSeriesSlot.count()).toBe(0);
    c.env.STUDIO_CALL_CAP_CENTS = 1000;
    c.env.STUDIO_BURST_CAP_CENTS = 150;
    expect((await read()).priceCents).toBeNull();
  });

  it('scopes independent brands, calendar history and exports to their buyer, with no funding on batch approval', async () => {
    const reef = await add();
    const sky = await add({ ...profile, name: 'Sky', kit: { ...profile.kit, name: 'Sky', voice: 'bright' } });
    const submit = path(reef.id, 'approve');
    expect((await call(other, submit, plan(1, 0))).statusCode).toBe(404);
    expect((await call(owner, root)).statusCode).toBe(403);
    expect((await call(buyer, submit, { ...plan(1, 0), rights: false })).statusCode).toBe(400);
    expect((await call(buyer, submit, { ...plan(1, 0), priceCents: 1 })).statusCode).toBe(409);
    const confirmed = await Promise.all([call(buyer, submit, plan(1, 0, 3)), call(buyer, submit, plan(1, 0, 3))]);
    expect(confirmed.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const all = await read(path(sky.id, 'approve'), plan(1, 0));
    expect(all.channels.map(row => row.slots[0]?.state)).toEqual(['QUOTED','QUOTED']);
    expect((await db.billingOrder.findMany()).map(o => (o.creative as { kit: { voice: string } }).kit.voice).sort()).toEqual(['bright','warm']);
    expect(await db.billingReservation.count()).toBe(0);
    expect(await db.orderProduction.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
    expect((await call(owner, orders + '/protection/' + buyer)).json().channels).toMatchObject([{ id: reef.id, scheduled: 1 }, { id: sky.id, scheduled: 0 }]);
    expect((await call(other, root)).body).not.toContain('Reef');
    expect((await call(other, '/api/billing/export')).body).not.toContain('Reef');
    expect((await call(buyer, '/api/billing/export')).json().series).toHaveLength(2);
    expect((await call(buyer, submit, { ...plan(2, 4), items: [{ date: next(4), topic: 'Story of the REEF... number 0!' }] })).statusCode).toBe(409);
    expect((await call(buyer, submit, plan(2, 3))).statusCode).toBe(409);
  });

  it('holds a changed offer, respects the pause and issues a single frozen quote on retry', async () => {
    const channel = await add();
    const view = await read(path(channel.id, 'approve'), plan(1, 7));
    const slotId = view.channels[0]!.slots[0]!.id;
    await read(root, { id: channel.id, version: 2, profile: { ...profile, name: 'New name', continuity: 'Unrelated change' } });
    await read(path(channel.id, 'pause'), { version: 3, paused: true });
    await db.studioSeriesSlot.update({ where: { id: slotId }, data: { date: today } });
    expect(await prepareSeriesQuotes(c)).toBe(0);
    await read(path(channel.id, 'pause'), { version: 4, paused: false });
    const changed = { ...c, env: { ...c.env, STUDIO_STANDARD_OFFER: { ...offer, episodeCents: 3300 } } };
    expect(await prepareSeriesQuotes(changed)).toBe(0);
    const held = (await read()).channels[0]!;
    expect(held.slots[0]?.state).toBe('HELD');
    expect(await db.billingOrder.count()).toBe(0);
    const retry = () => call(buyer, path(channel.id, 'retry'), { version: held.version, slotId });
    expect((await Promise.all([retry(), retry()])).map(row => row.statusCode).sort()).toEqual([200,409]);
    const order = await db.billingOrder.findFirstOrThrow();
    expect(order.brief).toContain(profile.continuity);
    expect(order.brief).not.toContain('Unrelated change');
    expect(await prepareSeriesQuotes(c)).toBe(0);
    expect(await db.billingOrder.count()).toBe(1);
  });

  it('blocks both an overbooked month and simultaneous acceptances from different planned months', async () => {
    const channel = await add({ ...profile, monthlyCents: 3200 });
    const approve = path(channel.id, 'approve');
    const firstOfNextMonth = next(32 - Number(today.slice(-2)));
    const first = firstOfNextMonth.slice(0, 7) + '-01';
    const i = Math.round((Date.parse(first) - Date.parse(today)) / 86400000);
    expect((await call(buyer, approve, plan(1, i, i + 1))).statusCode).toBe(409);
    expect(await db.studioSeriesSlot.count()).toBe(0);
    await read(approve, plan(1, 0, i));
    await db.studioSeriesSlot.updateMany({ where: { state: 'PLANNED' }, data: { date: today } });
    expect((await Promise.all([prepareSeriesQuotes(c), prepareSeriesQuotes(c)])).sort()).toEqual([0, 1]);
    const quotes = await db.billingOrder.findMany();
    expect(quotes).toHaveLength(2);
    await db.$transaction(tx => creditPayment(tx, { memberId: buyer, paymentId: randomUUID(), eventId: randomUUID(), amountCents: 15_000 }));
    expect((await accept(quotes[0]!.id, false)).statusCode).toBe(409);
    expect(await db.billingReservation.count()).toBe(0);
    const responses = await Promise.all(quotes.map(o => accept(o.id)));
    expect(responses.map(r => r.statusCode).sort()).toEqual([200,409]);
    expect(responses.find(r => r.statusCode === 409)?.body).toContain('channel monthly limit');
    expect(await db.billingReservation.count()).toBe(1);
    expect(await db.orderProduction.count()).toBe(1);
    const accepted = responses.find(r => r.statusCode === 200)!.json();
    expect((await accept(accepted.id)).statusCode).toBe(200);
    expect(await db.billingOrderEvent.findFirst({ where: { action: 'RESERVED' } })).toMatchObject({ details: { rightsVersion: 1 } });
    expect(await db.orderSpend.count()).toBe(0);
  });

  it('fences scheduled requests during an emergency and order pause, allows skipping and releases the date', async () => {
    const channel = await add();
    const approve = path(channel.id, 'approve');
    const calendar = await read(approve, plan(1, 1));
    const slotId = calendar.channels[0]!.slots[0]!.id;
    await db.studioSeriesSlot.update({ where: { id: slotId }, data: { date: today } });
    await db.studioMember.update({ where: { id: buyer }, data: { ordersBlocked: true } });
    expect(await prepareSeriesQuotes(c)).toBe(0);
    expect((await call(buyer, approve, plan(3, 3))).statusCode).toBe(409);
    await db.studioMember.update({ where: { id: buyer }, data: { ordersBlocked: false } });
    const skipped = await read(path(channel.id, 'skip'), { version: 3, slotId });
    expect(skipped.channels[0]?.slots[0]?.state).toBe('SKIPPED');
    await read(approve, plan(4, 1));
    await db.studioSeriesSlot.updateMany({ where: { state: 'PLANNED' }, data: { date: today } });
    expect((await call(owner, orders + '/safety/stop', {})).statusCode).toBe(200);
    expect(await prepareSeriesQuotes(c)).toBe(0);
    expect(await db.billingOrder.count()).toBe(0);
    expect(await db.studioSeriesSlot.count({ where: { state: 'HELD' } })).toBe(1);
  });

  it('routes native series by owner mapping only and refuses a missing or misowned assignment', async () => {
    const channel = await add();
    const slot = (await read(path(channel.id, 'approve'), plan(1, 0))).channels[0]!.slots[0]!;
    const order = await db.billingOrder.findUniqueOrThrow({ where: { id: slot.orderId! } });
    const mapped = parseEnv({ ...config, STUDIO_ORDER_CHANNEL: 'legacy', STUDIO_SERIES_CHANNELS: JSON.stringify({ [channel.id]: 'guide-two' }) });
    expect(await orderChannel(db, mapped, order)).toBe('guide-two');
    expect(await orderChannel(db, mapped, { ...order, id: randomUUID() })).toBe('legacy');
    await expect(orderChannel(db, { ...mapped, STUDIO_SERIES_CHANNELS: {} }, order)).rejects.toThrow(/assign/);
    await expect(orderChannel(db, mapped, { ...order, memberId: other })).rejects.toThrow(/assign/);
    expect((await call(buyer, root)).body).not.toContain('guide-two');
    expect(() => parseEnv({ ...config, STUDIO_SERIES_CHANNELS: '{"fake":"guide"}' })).toThrow();
    expect((await call(buyer, root, { version: 0, profile: { ...profile, channelSlug: 'guide-two' } })).statusCode).toBe(400);
  });

  it('redacts only old resolved support and skipped material after retention is explicitly enabled', async () => {
    const channel = await add();
    await read(path(channel.id, 'approve'), plan(1, 7, 9));
    const old = new Date(Date.now() - 32 * 86_400_000);
    await db.studioSeriesSlot.updateMany({ where: { sequence: 1 }, data: { state: 'SKIPPED', updatedAt: old } });
    const data = { memberId: buyer, actorId: buyer, category: 'REFUND', message: 'Original support content', createdAt: old };
    await db.studioCase.createMany({ data: [data, { ...data, resolvedAt: old, resolvedBy: owner, resolution: 'Resolved' },
      { ...data, resolvedAt: new Date(), resolvedBy: owner, resolution: 'Recently resolved' }] });
    expect(await expireStudioRecords(c)).toBe(0);
    const configured = { ...c, env: { ...c.env, STUDIO_RETENTION_DAYS: 30 } };
    expect(await expireStudioRecords({ ...configured, env: { ...configured.env, STUDIO_ID: 'different' } })).toBe(0);
    expect(await expireStudioRecords(configured)).toBe(2);
    expect(await expireStudioRecords(configured)).toBe(0);
    expect(await db.studioCase.count({ where: { message: data.message } })).toBe(2);
    expect(await db.studioSeriesSlot.findFirst({ where: { state: 'SKIPPED' } })).toMatchObject({ snapshot: null, topic: '[removed]' });
    expect(await db.studioSeriesSlot.findFirst({ where: { state: 'PLANNED' } })).toMatchObject({ topic: item(9).topic });
    expect(() => parseEnv({ ...config, STUDIO_RETENTION_DAYS: '7' })).toThrow();
  });
});
