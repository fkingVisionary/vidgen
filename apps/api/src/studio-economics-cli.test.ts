import { mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { economicDefaults, economicDemo, episodeDemo, maxEconomicBytes, parseEconomicLedger } from '@docengine/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runEconomicsCli as run } from './studio-economics-cli.ts';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'studio-cost-test-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
async function save(name: string, input: unknown) {
  const path = join(dir, name);
  await writeFile(path, JSON.stringify(input), { flag: 'wx' });
  return path;
}

describe('local receipt tools', () => {
  it('round-trips a synthetic personal export without creating customer revenue', async () => {
    const input = await save('example', await run(['personal-example']));
    const result = parseEconomicLedger(await run(['personal', input]));
    expect(result.orders[0]!.charges).toHaveLength(8);
    expect(await run(['analyse', await save('ledger', result)])).toMatchObject({
      ready: false, source: 'demo', totals: { personal: 1, revenueCents: 0, finishedSeconds: 1800, spentMicros: 143875000 },
    });
    expect(await run(['template'])).toMatchObject({ orders: [], complete: false });
  });

  it('keeps partial cohorts incomplete and rejects mixed sources, ambiguous accounts and duplicate receipts', async () => {
    const demo = economicDemo();
    const buyers = { ...demo, orders: demo.orders.filter(r => r.account !== null) };
    const own = { ...demo, complete: false, orders: demo.orders.filter(r => r.account === null) };
    const a = await save('buyers', buyers);
    const b = await save('personal', own);
    expect(await run(['combine', a, b])).toEqual({ ...demo, complete: false });
    await expect(run(['combine', a, a])).rejects.toThrow(/customer-only/);
    await expect(run(['combine', a, await save('sandbox', { ...own, source: 'sandbox' })])).rejects.toThrow(/source/);
    own.orders[0]!.charges[0]!.id = buyers.orders[0]!.charges[0]!.id;
    await expect(run(['combine', a, await save('duplicate', own)])).rejects.toThrow(/Duplicate/);
  });

  it('blocks synthetic evidence despite an isolated passing cut and reports unauthorised changes', async () => {
    const ledger = await save('ledger', await run(['demo']));
    const terms = await save('terms', await run(['scenario']));
    const baseline = await save('initial', episodeDemo('baseline'));
    const revision = await save('fix', episodeDemo('candidate'));
    const args = ['review', ledger, terms, baseline, revision];
    const pass = await run([...args, 'story-3']);
    expect(pass).toMatchObject({
      decision: 'HOLD', episode: { status: 'PASS', changed: ['story-3'], unexpected: [] },
      economics: { ready: false, scenario: economicDefaults },
    });
    expect(JSON.stringify(pass)).not.toMatch(/reviewer|buyer-a|purple coat/i);
    expect(await run([...args, 'story-1'])).toMatchObject({
      decision: 'HOLD', episode: { status: 'FAIL', unexpected: ['story-3'] },
    });
  });

  it('refuses large or malformed input, special references and unknown assumptions', async () => {
    const ledger = await save('valid', economicDemo());
    const link = join(dir, 'link');
    await symlink(ledger, link);
    await expect(run(['analyse', link])).rejects.toThrow();
    await expect(run(['analyse', ledger, await save('unknown', { ...economicDefaults, autoCharge: true })])).rejects.toThrow();
    await writeFile(ledger, 'invalid secret');
    await expect(run(['analyse', ledger])).rejects.toThrow(/^Choose a valid JSON ledger/);
    await truncate(ledger, maxEconomicBytes + 1);
    await expect(run(['analyse', ledger])).rejects.toThrow(/size limit/);
    await expect(run(['publish', ledger])).rejects.toThrow(/studio:economics/);
  });
});
