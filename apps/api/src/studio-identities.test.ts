import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AppContainer } from './container.ts';
import { changeIdentities, identityView, registerIdentities } from './studio-identities.ts';

const entry = {
  id: randomUUID(), name: 'Canopy',
  kit: { name: 'Canopy', audience: 'Gardeners', tone: 'Calm', voice: 'studio', color: '#009933', look: 'paper' },
  identity: {
    style: 'botanical', host: { name: 'Jess', face: 'tan', hair: 'wave', hairColor: 'silver', outfit: 'shirt', glasses: false, color: '#335577' },
    accent: 'en-AU', format: 'youtube', captions: 'plain', speed: 'natural', mix: 12, transition: 'cut', score: 'auto', sfx: 'off',
  },
} as const;

it('fails closed on malformed saved data and keeps write receipts out of client views', () => {
  expect(identityView(null)).toEqual({ version: 0, items: [] });
  const create = { ...entry, action: 'create', version: 0 } as const;
  const saved = changeIdentities(null, create)!;
  expect(identityView(saved)).toEqual({ version: 1, items: [entry] });
  expect(() => identityView({ ...saved, items: [{ ...entry, memberId: 'secret' }] })).toThrow();
  expect(() => changeIdentities({}, create)).toThrow();
  expect(changeIdentities(saved, create)).toBeNull();
  expect(() => changeIdentities(saved, { ...create, name: 'New name' })).toThrow(/changed/);
  const update = { ...entry, action: 'update', name: 'Summer shoots', version: 1 } as const;
  const changed = changeIdentities(saved, update)!;
  expect(changeIdentities(changed, update)).toBeNull();
  expect(identityView(changed)).toEqual({ version: 2, items: [{ ...entry, name: 'Summer shoots' }] });
  expect(identityView(saved)).toEqual({ version: 1, items: [entry] });
  expect(() => changeIdentities(changed, { ...create, id: randomUUID(), version: 2, name: 'SUMMER   SHOOTS' })).toThrow(/already saved/);
});

it('registers no handlers outside an account-based customer rehearsal using sandbox credits', () => {
  const app = { get: vi.fn(), post: vi.fn() };
  const base = { STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_FULFILLMENT: 'rehearsal', STUDIO_BILLING: 'sandbox' };
  const register = (env: object) => registerIdentities(app as unknown as FastifyInstance, { env } as AppContainer, vi.fn());
  for (const patch of [{ STUDIO_AUTH: 'legacy' }, { STUDIO_KIND: 'owner' }, { STUDIO_FULFILLMENT: 'native' }, { STUDIO_BILLING: 'stripe_test' }]) {
    register({ ...base, ...patch });
  }
  expect(app.get).not.toHaveBeenCalled();
  expect(app.post).not.toHaveBeenCalled();
  register(base);
  expect(app.get).toHaveBeenCalledOnce();
  expect(app.post).toHaveBeenCalledOnce();
});
