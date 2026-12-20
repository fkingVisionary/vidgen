import type { StudioRegistration } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { AppContainer } from './container.ts';
import type { Env } from './env.ts';
import { productionCap } from './order-budget.ts';
import { catalogueOffer } from './order-create.ts';
import { productionFull } from './order-schedule.ts';
import { durableStorageReady, publicWorkerReady } from './studio-availability.ts';
import { readBudget } from './studio-plans-offers.ts';

// Sign-ups, invitation writes/acceptance and policy edits all take the existing
// studio_members lock first. Read the clock after waiting. Count inactive
// accounts too: re-enabling one should never put the studio over its limit.
async function seats(tx: Tx) {
  const [counts] = await tx.$queryRaw<[{ clients: number; invited: number; at: Date }]>`
    WITH observed AS (SELECT clock_timestamp() AS at)
    SELECT (SELECT count(*)::int FROM studio_members m LEFT JOIN billing_profiles p ON p.member_id = m.id
              WHERE m.role = 'CLIENT' AND p.closed_at IS NULL
                AND (NOT m.verification_pending OR m.created_at > observed.at - interval '24 hours')) AS clients,
           (SELECT count(*)::int FROM studio_invites WHERE role = 'CLIENT' AND expires_at > observed.at) AS invited,
           observed.at FROM observed`;
  const binding = await tx.studioBinding.findUniqueOrThrow({ where: { slot: 1 } });
  const { registrationLimit: limit, registrationPaused: paused, registrationVersion: version } = binding;
  const { clients, invited, at } = counts;
  const remaining = limit === null ? null : Math.max(0, limit - clients - invited);
  return { binding, at, current: { version, paused, limit, remaining, clients, invited, checkedAt: at.toISOString() } };
}

// Caller holds the same table lock as signup and invitation acceptance.
// An abandoned signup stops reserving capacity after a day. Both password
// recovery and email verification must recheck a lapsed reservation.
export async function requireActivationPlace(tx: Tx, createdAt: Date) {
  const { current, at } = await seats(tx);
  if (createdAt.getTime() <= at.getTime() - 86_400_000 && (current.paused || current.remaining === 0)) {
    throw new DomainError('Your reserved place expired. Contact the studio about availability.', 409, 'PLACE_EXPIRED');
  }
}

// Existing links reserve a place until expiry. Replacing a live link consumes
// no new place. Closing registrations leaves already issued links valid.
export async function requireClientPlace(tx: Tx, env: Env, email: string) {
  if (env.STUDIO_STOREFRONT === 'closed') return;
  const { current, at } = await seats(tx);
  if (current.paused) throw new ConflictError('New client invitations are paused. Review registration in Growth → Access.');
  if (current.remaining !== 0) return;
  const existing = await tx.studioInvite.findUnique({ where: { email } });
  if (existing?.role !== 'CLIENT' || existing.expiresAt <= at) {
    throw new ConflictError('All client places are taken. Review registration in Growth → Access.');
  }
}

// Use one assessment for the owner and the public storefront. No provider
// requests, wallet changes or manufacturing of reserved places on a GET.
export async function storefrontStatus(tx: Tx, c: AppContainer) {
  const { env } = c;
  const { binding: b, current, at } = await seats(tx);
  const offer = await catalogueOffer(tx, env);
  const storage = c.connectivity.current().storage;
  let hold: StudioRegistration['hold'] = null;
  if (!offer) hold = 'pricing';
  else if (current.paused) hold = 'paused';
  else if (current.remaining === 0) hold = 'full';
  else if (b.workspaceId !== env.STUDIO_ID || b.kind !== 'customer' || !b.accounts ||
    b.fulfillmentMode !== 'rehearsal' || b.billingMode !== 'sandbox' ||
    !await tx.studioMember.count({ where: { role: 'OWNER', active: true } })) hold = 'setup';
  else if (b.safetyStopId || b.intakeClosed || b.productionPaused) hold = 'intake';
  else if (!await publicWorkerReady(tx, env, storage)) {
    hold = durableStorageReady(env, storage) ? 'workers' : 'storage';
  } else if (await productionFull(tx, env, at)) hold = 'slots';
  else {
    // One-off registration starts with a sample. A full membership tier
    // alone should never close single-order registration.
    const budget = await readBudget(tx, env);
    const sampleCap = productionCap(env, { priceCents: offer.sampleCents, creditCents: 0, operatorCostCents: 0 });
    if (!budget || !sampleCap || budget.freeCents < sampleCap) hold = 'budget';
  }
  return { registration: { ...current, hold } satisfies StudioRegistration, offer };
}
