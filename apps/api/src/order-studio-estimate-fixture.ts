import { randomUUID } from 'node:crypto';
import type { Database } from '@docengine/database';
import { DomainError } from '@docengine/pipeline';
import Fastify from 'fastify';
import { ZodError } from 'zod';
import { billingOrderRoutes } from './billing-orders.ts';
import type { AppContainer } from './container.ts';
import { parseEnv, type Env } from './env.ts';
import { studioAuth } from './studio-auth.ts';
import { tokenHash } from './studio-binding.ts';

// Authenticated loopback tests only. No listening socket, providers or worker.
export async function studioFixture(db: Database, mode: 'rehearsal' | 'off' = 'rehearsal') {
  const offer = { episodeMinutes: 2, style: 'Flat cartoon', sampleCents: 1800, episodeCents: 3200, revisionLimit: 1, deliveryDays: 4 };
  async function account(role: string) {
    const token = randomUUID();
    const { id } = await db.studioMember.create({ data: {
      email: token + '@example.test', role, name: 'Synthetic member', passwordHash: 'unused',
      sessions: { create: { tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + 3600000) } },
    } });
    return { id, cookie: 'studio=' + token };
  }
  const env: Env = {
    ...parseEnv({
      DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test',
      STUDIO_ID: 'estimate-test', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    }),
    STUDIO_FULFILLMENT: mode, STUDIO_STOREFRONT: mode === 'off' ? 'closed' : 'beta', STUDIO_STANDARD_OFFER: offer,
    STUDIO_PRICING: 'adaptive', STUDIO_COST_PER_MINUTE_CENTS: 250, STUDIO_REHEARSAL_CENTS_PER_MINUTE: 80,
    STUDIO_CALL_CAP_CENTS: 200, STUDIO_ORDER_CAP_CENTS: 500, STUDIO_MONTHLY_CAP_CENTS: 2000,
  };
  await db.studioBinding.create({ data: {
    workspaceId: env.STUDIO_ID, kind: 'customer', accounts: true, billingMode: 'sandbox', fulfillmentMode: mode === 'off' ? null : mode,
  } });
  const app = Fastify();
  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof DomainError) return reply.code(error.httpStatus).send({ code: error.code });
    if (error instanceof ZodError) return reply.code(400).send({ code: 'BAD_INPUT' });
    return reply.code(500).send({ code: 'UNEXPECTED' });
  });
  const c = { env, db } as AppContainer;
  await studioAuth(app, c);
  await billingOrderRoutes(app, c);
  const client = await account('CLIENT');
  return { client, account, env, app };
}

export type StudioFixture = Awaited<ReturnType<typeof studioFixture>>;
