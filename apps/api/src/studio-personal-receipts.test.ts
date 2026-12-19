import { analyseEconomics } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { personalExample, personalReceipts } from './studio-personal-receipts.ts';

function measured() {
  const data = personalExample();
  data.source = 'measured';
  for (const c of data.calls) {
    c.isMock = false;
    c.costBasis = 'VENDOR_REPORTED';
    c.actualCostUsd = c.estimatedCostUsd;
    c.provider = c.kind === 'IMAGE' ? 'runware' : c.kind === 'VOICE' ? 'elevenlabs' : 'anthropic';
  }
  return data;
}

describe('offline personal episode receipt adaptation', () => {
  it('attributes frame, five stories, episode-only and correction calls to one timed master', () => {
    const data = measured();
    data.calls[0]!.status = 'FAILED';
    data.calls[0]!.actualCostUsd = '1.000001';
    data.calls[0]!.id = 'private-call';
    data.episodes[0]!.approvedDurationMs = 1800999;
    const result = personalReceipts(data);
    expect(result.orders).toHaveLength(1);
    expect(result.orders[0]).toMatchObject({
      account: null, priceCents: null, verified: false, finishedSeconds: 1800, revisions: 1, status: 'delivered',
    });
    const costs = result.orders[0]!.charges;
    expect(costs).toHaveLength(8);
    expect(costs[0]).toMatchObject({ provider: 'elevenlabs', stage: 'voice', spentMicros: 1_000_001 });
    expect(costs.at(-1)).toMatchObject({ repeated: true, version: 2, spentMicros: 4_125_000 });
    expect(costs.reduce((n, c) => n + c.spentMicros!, 0)).toBe(141_375_001);
    expect(JSON.stringify(result)).not.toMatch(/part3|frame|private-call|pickup/);
    expect(personalReceipts(data)).toEqual(result);
  });

  it('keeps episode costs out of customer revenue and counts the approved runtime once', () => {
    const data = measured();
    const episode = data.episodes[0]!;
    data.episodes.push({
      ...episode, id: 'second', status: 'OPEN', approvedCutId: null, approvedDurationMs: null, revisions: 0,
      storyProjectIds: [], frameProjectId: 'second-frame', expectedCalls: 1,
    });
    data.calls.push({ ...data.calls[0]!, id: 'second-call', projectId: 'second-frame' });
    const report = analyseEconomics(personalReceipts(data));
    expect(report.ready).toBe(false);
    expect(report.accounts).toHaveLength(0);
    expect(report.totals).toMatchObject({
      personal: 2, delivered: 1, open: 1, revenueCents: 0, finishedSeconds: 1800, correctionMicros: 4_125_000,
    });
    expect(report.stages).toContainEqual(expect.objectContaining({ name: 'review', spentMicros: 1_250_000 }));
    expect(report.history[0]).toMatchObject({ account: null, minimumCents: null, contributionCents: null });
  });

  it('rejects missing, duplicate, ambiguous or unassigned receipts and reused projects', () => {
    const data = measured();
    const first = data.calls[0]!;
    const episode = data.episodes[0]!;
    expect(() => personalReceipts({ ...data, calls: data.calls.slice(1) })).toThrow(/count/);
    expect(() => personalReceipts({ ...data, calls: [...data.calls, { ...first, id: first.id.toUpperCase() }] })).toThrow(/Duplicate/);
    expect(() => personalReceipts({ ...data, episodes: [episode, episode] })).toThrow(/Duplicate/);
    const other = { ...episode, id: 'another' };
    expect(() => personalReceipts({ ...data, episodes: [episode, other] })).toThrow(/master was counted/);
    other.approvedCutId = 'another-cut';
    expect(() => personalReceipts({ ...data, episodes: [episode, other] })).toThrow(/assigned more/);
    for (const change of [{ projectId: 'other' }, { projectId: null }, { episodeId: 'episode' }]) {
      expect(() => personalReceipts({ ...data, calls: [{ ...first, ...change }, ...data.calls.slice(1)] })).toThrow(/reference/);
    }
    first.version = 3;
    expect(() => personalReceipts(data)).toThrow(/revision/);
  });

  it('keeps estimates, explicit overages and unresolved maxima distinct', () => {
    const data = measured();
    data.complete = false;
    const [first, second, third] = data.calls;
    Object.assign(first!, { costBasis: 'ESTIMATED', actualCostUsd: null, estimatedCostUsd: '0.000001' });
    Object.assign(second!, { costBasis: 'UNPRICED', actualCostUsd: null, maximumCostUsd: '30', repeated: null });
    Object.assign(third!, { actualCostUsd: '40' });
    const ledger = personalReceipts(data);
    expect(ledger.complete).toBe(false);
    const costs = ledger.orders[0]!.charges;
    expect(costs[0]).toMatchObject({ spentMicros: 1, basis: 'estimate' });
    expect(costs[1]).toMatchObject({ spentMicros: null, maximumMicros: 30_000_000, basis: 'pending', repeated: null });
    expect(costs[2]).toMatchObject({ spentMicros: 40_000_000, maximumMicros: 30_000_000, basis: 'vendor' });
    second!.maximumCostUsd = null;
    expect(() => personalReceipts(data)).toThrow(/maximum/);
    second!.status = 'RUNNING';
    second!.costBasis = null;
    second!.maximumCostUsd = '0';
    expect(() => personalReceipts(data)).toThrow(/maximum/);
  });

  it('cannot relabel a rehearsal, fabricate an approved cut or silently lose failed charges', () => {
    const demo = personalExample();
    expect(personalReceipts(demo).orders[0]!.charges.every(c => c.basis === 'rehearsal')).toBe(true);
    expect(() => personalReceipts({ ...demo, source: 'measured' })).toThrow(/Mock/);
    const data = measured();
    data.episodes[0]!.status = 'CANCELLED';
    expect(() => personalReceipts(data)).toThrow(/master/);
    data.episodes[0]!.approvedCutId = null;
    data.episodes[0]!.approvedDurationMs = null;
    expect(personalReceipts(data).orders[0]).toMatchObject({ status: 'cancelled', finishedSeconds: null });
    const first = data.calls[0]!;
    first.status = 'FAILED';
    first.actualCostUsd = null;
    expect(() => personalReceipts(data)).toThrow(/basis/);
  });

  it('rejects malformed USD strings, arbitrary extra fields and oversized imports without reflecting input', () => {
    const data = measured();
    const first = data.calls[0]!;
    for (const value of [0.1, '1e2', '1.1234567', ' 2', '0x20', '-1', '100000.000001', '1\n']) {
      const row = { ...first, actualCostUsd: value };
      expect(() => personalReceipts({ ...data, calls: [row] })).toThrow(/actualCostUsd/);
    }
    expect(() => personalReceipts({ ...data, calls: new Array(50001) })).toThrow(/50,000/);
    for (const secret of ['providerJobId', 'prompt', 'request', 'mediaKey', 'response']) {
      const raw = { ...data, calls: [{ ...first, [secret]: 'PRIVATE' }] };
      expect(() => personalReceipts(raw)).toThrow(/^Check the personal receipts format in calls row 1\./);
      expect(() => personalReceipts(raw)).not.toThrow(/PRIVATE/);
    }
  });
});
