import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { Database } from '@docengine/database';
import type { Env } from './env.ts';

export const inviteLifetime = 48 * 60 * 60 * 1000;
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Each studio has its own origin, PostgreSQL database, workers and provider credentials.
 * Bind once under a database lock. Customer mode cannot adopt an unbound existing studio.
 * No request header, path, cookie or queued payload selects a workspace.
 */
export async function assertStudioBinding(db: Database, env: Env) {
  const marker = new URL('../../../.studio-kind', import.meta.url);
  if (existsSync(marker) && readFileSync(marker, 'utf8').trim() !== env.STUDIO_KIND) {
    throw new Error('The runtime image does not match STUDIO_KIND.');
  }
  const accounts = env.STUDIO_AUTH === 'accounts';
  const workspaceId = env.STUDIO_ID;
  const billingMode = env.STUDIO_BILLING === 'off' ? null : env.STUDIO_BILLING;
  // Delayed webhooks and renewals must still validate against the original price pair.
  const stripeTestPrices = billingMode === 'stripe_test' ? JSON.stringify([
    env.STRIPE_TEST_TOPUP_PRICE_ID, env.STRIPE_TEST_TOPUP_CENTS, env.STRIPE_TEST_MONTHLY_PRICE_ID, env.STRIPE_TEST_MONTHLY_CENTS,
  ]) : null;
  const kind = env.STUDIO_KIND;
  const fulfillmentMode = env.STUDIO_FULFILLMENT === 'off' ? null : env.STUDIO_FULFILLMENT;
  await db.$transaction(async tx => {
    await tx.$executeRaw`LOCK TABLE studio_binding IN EXCLUSIVE MODE`;
    const current = await tx.studioBinding.findUnique({ where: { slot: 1 } });
    if (current) {
      if (current.kind !== kind || current.workspaceId !== workspaceId) {
        throw new Error('Database is already bound to a different studio. Refusing to start.');
      }
      // Disabling the portal is always possible. Its test ledger cannot be reused by a different payment source.
      if (billingMode && current.billingMode && current.billingMode !== billingMode) throw new Error('Billing mode belongs to another ledger. Use a separate database.');
      // Never let a regular worker pick up a managed job without the provider guard.
      if (current.fulfillmentMode && current.fulfillmentMode !== fulfillmentMode) throw new Error('The automation mode is bound to this studio. Pause production in Orders instead.');
      if (stripeTestPrices && current.billingMode && current.stripeTestPrices !== stripeTestPrices) {
        throw new Error('Stripe test prices have changed. Restore the original prices to reconcile earlier purchases.');
      }
      if (billingMode && !current.billingMode) await tx.studioBinding.update({ where: { slot: 1 }, data: { billingMode, stripeTestPrices } });
      if (current.accounts && !accounts) throw new Error('This studio already uses individual accounts. Shared login is disabled.');
      if (accounts && !current.accounts) await tx.studioBinding.update({ where: { slot: 1 }, data: { accounts } });
      // Existing customer studios can enable billing and automation together.
      // The fulfillment constraint requires both prerequisites on the row.
      if (fulfillmentMode && !current.fulfillmentMode) await tx.studioBinding.update({ where: { slot: 1 }, data: { fulfillmentMode } });
    } else {
      if (kind === 'customer') {
        // Check every app table once, including shared assets and examples without a project.
        const tables = await tx.$queryRaw<{ name: string }[]>`
          SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'
          AND tablename NOT IN ('_prisma_migrations','studio_binding')`;
        const queries = tables.map(({ name }) => {
          if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error('Unexpected table in customer database');
          return 'EXISTS (SELECT 1 FROM public."' + name + '")';
        });
        if (queries.length && (await tx.$queryRawUnsafe<{ populated: boolean }[]>('SELECT (' + queries.join(' OR ') + ') AS populated'))[0]?.populated) {
          throw new Error('New customer studios require an empty database.');
        }
      }
      await tx.studioBinding.create({ data: { slot: 1, workspaceId, kind, accounts, billingMode, stripeTestPrices, fulfillmentMode } });
    }
    // Only the first account can be bootstrapped. A restart never renews a used or expired link.
    if (!accounts || await tx.studioMember.count()) return;
    const email = env.STUDIO_BOOTSTRAP_EMAIL;
    const token = env.STUDIO_BOOTSTRAP_TOKEN;
    const existing = await tx.studioInvite.findFirst({ where: { invitedBy: 'bootstrap' } });
    if (existing && (!token || (existing.tokenHash === tokenHash(token) && existing.email === email))) return;
    if (!email || !token) throw new Error('First setup needs STUDIO_BOOTSTRAP_EMAIL and a random STUDIO_BOOTSTRAP_TOKEN.');
    if (existing) await tx.studioInvite.delete({ where: { id: existing.id } });
    await tx.studioInvite.create({ data: { email, tokenHash: tokenHash(token), role: 'OWNER', invitedBy: 'bootstrap', expiresAt: new Date(Date.now() + inviteLifetime) } });
  });
}
