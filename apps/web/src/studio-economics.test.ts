import { analyseEconomics, economicDefaults, economicDemo, economicLimits, economicTemplate,
  maxEconomicBytes, parseEconomicLedger, type EconomicLedger } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as el } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole, type StudioSessionView } from './studio-account.tsx';
import { economicSummary, economicsDraft, importReceipts, privateLedger, readAssumptions, StudioEconomics } from './studio-economics.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

type Context = {
  mode?: StudioSessionView['mode']; role?: StudioRole;
  workspace?: Partial<StudioSessionView['workspace']>; data?: EconomicLedger;
};

function render({ role = 'OWNER', workspace = {}, mode = 'accounts', data }: Context = {}) {
  vi.mocked(useStudioSession).mockReturnValue({
    mode, user: { id: 'owner', name: 'Example', email: 'example@example.test', role }, logout() {},
    workspace: { id: 'studio', name: 'Example', kind: 'customer', billing: 'sandbox', ...workspace },
  });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const billing = workspace.billing ?? 'sandbox';
  const key = ['studio-economics', 'studio', 'owner', billing];
  client.setQueryData(['studio-economics', 'studio', 'other', billing], economicDemo());
  client.setQueryData(['studio-economics', 'other', 'owner', billing], economicDemo());
  if (data) client.setQueryData(key, data);
  const html = renderToStaticMarkup(el(QueryClientProvider, { client }, el(MemoryRouter, { initialEntries: ['/economics'] }, el(StudioEconomics))));
  client.clear();
  return html;
}

describe('owner commercial intelligence', () => {
  it('scopes all views and controls to owners of customer workspaces with test billing', () => {
    for (const role of ['CLIENT', 'REVIEWER', 'PRODUCER'] as const) expect(render({ role })).toBe('');
    expect(render({ workspace: { billing: 'off' } })).toBe('');
    expect(render({ workspace: { kind: 'owner' } })).toBe('');
    expect(render({ mode: 'legacy' })).toBe('');
    const html = render();
    expect(html).toContain('Try example');
    expect(html).toContain('Import receipt JSON');
    expect(html).not.toMatch(/Commercial overview|US\$|Example data/);
  });

  it('keeps an empty workspace separate from simulated pricing', () => {
    const html = render({ data: { ...economicTemplate(), source: 'sandbox' } });
    expect(html).toContain('No production receipts yet');
    expect(html).toContain('Download template');
    expect(html).toContain('Sandbox billing');
    expect(html).not.toMatch(/Full plan usage|US\$|Example data/);
  });

  it('labels test billing and guards the launch decision even with a populated plan', () => {
    const html = render({ data: { ...economicDemo(), source: 'stripe_test' }, workspace: { billing: 'stripe_test' } });
    expect(html).toContain('Stripe test billing');
    expect(html).toContain('Launch blocked');
    expect(html).toContain('Full plan usage');
    expect(html).toContain('Minimum episode quote');
    expect(html).toContain('Download ledger');
    expect(html).toContain('Edit assumptions');
    for (const key in economicLimits) expect(html).toContain('name="' + key + '"');
  });

  it('uses exact cents, whole durations and basis points, rejecting invalid input', () => {
    const draft = economicsDraft(economicDefaults);
    expect(readAssumptions(draft)).toEqual({ model: economicDefaults, errors: {}, valid: true });
    const adjusted = readAssumptions({ ...draft, offerCents: '123.45', feeBps: '2.05', fixedFeeCents: '0.01', cashCents: '10000' });
    expect(adjusted).toMatchObject({ valid: true, model: { offerCents: 12345, feeBps: 205, fixedFeeCents: 1, cashCents: 1000000 } });
    for (const offerCents of ['1e3', '99.999', '0', '', '-1', 'none', '100000.01']) {
      expect(readAssumptions({ ...draft, offerCents }).valid).toBe(false);
    }
    expect(readAssumptions({ ...draft, weeklyOrders: '1.5' }).valid).toBe(false);
    expect(readAssumptions({ ...draft, targetMarginBps: '80', feeBps: '20' }).errors.targetMarginBps).toBeTruthy();
  });

  it('rejects oversized files before reading and validates schema and encoding locally', async () => {
    const file = { arrayBuffer: vi.fn(), size: maxEconomicBytes + 1 };
    await expect(importReceipts(file)).rejects.toThrow(/MiB/);
    expect(file.arrayBuffer).not.toHaveBeenCalled();
    await expect(importReceipts(new Blob([new Uint8Array([0xff])]))).rejects.toThrow(/UTF-8/);
    await expect(importReceipts(new Blob(['{"secret":"private"}']))).rejects.toThrow(/schema/);
    const ledger = economicDemo();
    expect(await importReceipts(new Blob([JSON.stringify(ledger)]))).toEqual(ledger);
  });

  it('can combine separately numbered customer and personal exports without collisions', () => {
    const all = economicDemo();
    const people = privateLedger({ ...all, orders: all.orders.filter(row => row.account !== null) });
    const personal = privateLedger({ ...all, orders: all.orders.filter(row => row.account === null) });
    const joined = parseEconomicLedger({ ...people, orders: [...people.orders, ...personal.orders] });
    expect(analyseEconomics(joined).totals).toEqual(analyseEconomics(all).totals);
  });

  it('redacts links while retaining repeat buyers and reproducible pricing in offline exports', () => {
    const ledger = economicDemo();
    const clean = parseEconomicLedger(privateLedger(ledger));
    expect(clean.source).toBe(ledger.source);
    expect(clean.orders[0]!.account).toBe(clean.orders[1]!.account);
    expect(clean.orders[0]!.account).not.toBe(clean.orders[2]!.account);
    expect(clean.orders.at(-1)!.account).toBeNull();
    const result = economicSummary(analyseEconomics(ledger));
    expect(economicSummary(analyseEconomics(clean))).toEqual(result);
    expect(JSON.stringify([clean, result])).not.toMatch(/example-1|buyer-a/);
    expect(result).not.toHaveProperty('accounts');
    expect(result).not.toHaveProperty('history');
    expect(ledger).toEqual(economicDemo());
  });
});
