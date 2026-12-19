import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { runOrderProduction } from './order-fulfillment.ts';
import { assertStudioBinding } from './studio-binding.ts';

// The observer and the mock object store survive. Each boot has a new HTTP
// app, worker, providers and database pool, with no background schedulers.
const db = useTestDatabase();
const token = () => randomBytes(24).toString('hex');
const orders = '/api/billing/orders';
const old = new Date(0);

async function drill() {
  const bootstrap = token();
  const storage = createProviders(ALL_MOCK).storage;
  const boot = async (limit: number) => {
    const env = parseEnv({
      NODE_ENV: 'test', LOG_LEVEL: 'silent', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-restart-build',
      STUDIO_ID: 'restart-test', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
      STUDIO_BOOTSTRAP_EMAIL: 'owner@example.test', STUDIO_BOOTSTRAP_TOKEN: bootstrap,
      STUDIO_STANDARD_OFFER: JSON.stringify({
        style: 'Paper cutouts', sampleCents: 1800, episodeCents: 32000, episodeMinutes: 20, revisionLimit: 1, deliveryDays: 4,
      }),
      STUDIO_FULFILLMENT: 'rehearsal', STUDIO_AUTO_RECOVERIES: '1', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80',
      STUDIO_CALL_CAP_CENTS: '40', STUDIO_ORDER_CAP_CENTS: String(limit), STUDIO_MONTHLY_CAP_CENTS: '10000',
    });
    await assertStudioBinding(db, env);
    const c = createContainer(env, pino({ level: 'silent' }), { providers: { ...createProviders(ALL_MOCK), storage } });
    const app = await buildApp(c).catch(async err => { await c.close(); throw err; });
    const call = async (cookie: string, url: string, payload?: object, status = 200) => {
      const res = await app.inject({
        method: payload ? 'POST' : 'GET', url, headers: { cookie, 'x-studio-action': '1' }, ...(payload && { payload }),
      });
      expect(res.statusCode, url).toBe(status);
      return res;
    };
    return { c, call, close: async () => { try { await app.close(); } finally { await c.close(); } } };
  };
  let server = await boot(900);
  const restart = async (limit: number) => { await server.close(); server = await boot(limit); };
  const join = async (invite: string) => {
    const response = await server.call('', '/api/studio/accept', { token: invite, name: 'Test member', password: token() });
    return { id: response.json().user.id as string, cookie: String(response.headers['set-cookie']).split(';')[0]! };
  };
  const sweep = () => runOrderProduction(server.c);
  return {
    join, restart, sweep, call: (...args: Parameters<typeof server.call>) => server.call(...args),
    stop: () => server.close(), bootstrap,
    interrupt: async () => {
      // Stop at the first QA read, after the simulated charge and asset
      // checkpoint are durable but before any buyer preview is available.
      const halt = new AbortController();
      const read = vi.spyOn(storage, 'getRange').mockImplementationOnce(async () => {
        halt.abort();
        throw new Error('Interrupted during QA');
      });
      try {
        await runOrderProduction(server.c, halt.signal);
        expect(read).toHaveBeenCalledTimes(1);
      } finally { read.mockRestore(); }
    },
  };
}

describe('order restart and lost responses', () => {
  it.each([
    { limit: 39, held: true },
    { limit: 40, held: false },
  ])('rechecks a $limit-cent order cap on a fresh worker after a 40-cent charge', async ({ limit, held }) => {
    const test = await drill();
    const { call, join, restart, sweep, interrupt } = test;
    try {
      const owner = await join(test.bootstrap);
      const invitation = await call(owner.cookie, '/api/studio/invites', { email: 'client@example.test', role: 'CLIENT' });
      const buyer = await join(invitation.json().token);
      const fund = { action: 'TOP_UP', requestId: randomUUID(), memberId: buyer.id };
      const payment = async () => (await call(owner.cookie, '/api/billing/sandbox', fund)).json().applied;
      expect(await payment()).toBe(true);
      const quote = await call(buyer.cookie, orders, {
        kind: 'SAMPLE', standard: true, brief: 'Lighthouse keepers in winter, short rehearsal.',
      }, 201);
      const id = quote.json().id as string;
      const path = orders + '/' + id;
      const accept = () => call(buyer.cookie, path + '/accept', { quoteVersion: 1 });
      const approve = (status = 200) => call(buyer.cookie, path + '/approve', { version: 1 }, status);
      const download = path + '/delivery/1/master';
      await accept();
      await interrupt();
      const where = { orderId_version: { orderId: id, version: 1 } };
      const run = () => db.orderProduction.findUniqueOrThrow({ where });
      const abandoned = await run();
      expect(abandoned).toMatchObject({ state: 'QA', attempts: 1, lease: expect.any(String), assetId: expect.any(String) });
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: abandoned.assetId! } });
      const spend = await db.orderSpend.findFirstOrThrow();
      expect(spend).toMatchObject({ productionId: abandoned.id, maximumMicros: 400000n, spentMicros: 400000n, basis: 'SIMULATED' });
      expect(await db.billingDelivery.count()).toBe(0);

      await restart(limit);
      expect(await payment()).toBe(false);
      await accept();
      await sweep();
      expect(await run()).toEqual(abandoned); // a live lease cannot be stolen
      await db.orderProduction.update({ where, data: { leaseUntil: old } });
      await Promise.all([sweep(), sweep()]);
      expect(await db.billingReservation.findMany()).toMatchObject([{ orderId: id, amountCents: 1800, status: 'RESERVED' }]);
      expect(await db.billingReceipt.count({ where: { kind: 'SETTLE' } })).toBe(0);
      await call(buyer.cookie, download, undefined, 404);
      if (held) {
        expect(await run()).toMatchObject({ state: 'HELD', reason: expect.stringMatching(/spending limits/), recoveryCount: 0 });
        // Restoring the cap and booting again cannot silently clear a hold.
        await restart(900);
        await sweep();
        await approve(409);
        expect(await run()).toMatchObject({ state: 'HELD', lease: null });
        expect(await db.billingDelivery.count()).toBe(0);
        expect(await db.billingReservation.findMany()).toMatchObject([{ orderId: id, status: 'RESERVED' }]);
      } else {
        expect(await run()).toMatchObject({ state: 'QA', recoveryCount: 1, lease: null });
        await db.orderProduction.update({ where, data: { nextRunAt: old } });
        await Promise.all([sweep(), sweep()]);
        expect(await run()).toMatchObject({ state: 'REVIEW', attempts: 3, assetId: asset.id });
        await call(buyer.cookie, download, undefined, 404);
        await approve();
        // The approval committed, but the buyer never saw the response.
        await restart(limit);
        await Promise.all([approve(), approve(), sweep()]);
        const bytes = (await call(buyer.cookie, download)).rawPayload;
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(asset.checksumSha256);
        expect(await db.billingDelivery.findMany()).toMatchObject([{ orderId: id, version: 1, assetId: asset.id, checksum: asset.checksumSha256 }]);
        expect(await db.billingReservation.findMany()).toMatchObject([{ orderId: id, status: 'SETTLED' }]);
        for (const action of ['PRODUCTION_STARTED', 'RECOVERY_SCHEDULED', 'QA_PASSED', 'DELIVERED']) {
          expect(await db.billingOrderEvent.count({ where: { orderId: id, action } })).toBe(1);
        }
      }
      const receipts = await db.billingReceipt.findMany({ select: { kind: true, amountCents: true } });
      expect(receipts).toHaveLength(held ? 2 : 3);
      expect(receipts).toEqual(expect.arrayContaining([
        { kind: 'TOP_UP', amountCents: 5000 }, { kind: 'RESERVE', amountCents: 1800 },
        ...(held ? [] : [{ kind: 'SETTLE', amountCents: 1800 }]),
      ]));
      expect(await db.orderSpend.findMany()).toEqual([spend]);
      expect(await db.mediaAsset.count()).toBe(1);
      expect(await db.orderProduction.count()).toBe(1);
      expect(await db.providerCall.count()).toBe(0);
      expect(await db.job.count()).toBe(0);
      expect(await db.publication.count()).toBe(0);
    } finally { await test.stop(); }
  }, 120_000);
});
