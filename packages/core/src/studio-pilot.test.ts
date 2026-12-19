import { describe, expect, it } from 'vitest';
import { anthologyDemo } from './studio-anthology.ts';
import { pilotDefaults, runStudioPilot, type PilotSettings } from './studio-pilot.ts';

const result = runStudioPilot();
function find(id: string, report = result) {
  const row = report.scenarios.find(r => r.id === id);
  if (!row) throw new Error('Missing exercise');
  return row;
}

describe('isolated five-story order pilot', () => {
  it('replays all checks independently and never infers live readiness', () => {
    const pair = anthologyDemo();
    expect(runStudioPilot({}, pair)).toEqual(result);
    expect(pair).toEqual(anthologyDemo());
    expect(result).toMatchObject({ source: 'demo', eligible: false, passed: 20, failed: 0,
      slots: 6, personalMinutes: 540, accepted: 6, waitlisted: 44, reservedCents: 144000 });
    expect(new Set(result.scenarios.map(r => r.id)).size).toBe(20);
    expect(result.blockers.length).toBeGreaterThan(0);
    pair.baseline.source = 'measured';
    expect(() => runStudioPilot({}, pair)).toThrow(/synthetic/);
  });
  it('records both attempts in the repaired story and reconciles fees to the cent', () => {
    for (const id of ['repair', 'requested', 'restart', 'approval', 'payment']) {
      expect(find(id)).toMatchObject({ outcome: 'DELIVERED', attempts: 11, repairs: 1, spentCents: 15350,
        contributionCents: 39900 - 15350 - 2500 - 1227, deliveries: 1, settlements: 1, heldCents: 0 });
    }
    expect(find('restart').events.some(e => e.detail.includes('4 previously settled'))).toBe(true);
    expect(find('approval').events.some(e => e.stage === 'Replay')).toBe(true);
    expect(find('payment').events.some(e => e.stage === 'Funding')).toBe(true);
    expect(find('repair', runStudioPilot({ priceCents: 39901 })).contributionCents).toBe(20823);
  });
  it('retains uncertain exposure and the costs of a cancelled order', () => {
    expect(find('pending')).toMatchObject({ attempts: 3, spentCents: 1400, pendingCents: 3000, heldCents: 39900 });
    expect(find('outage')).toMatchObject({ attempts: 2, spentCents: 1400, pendingCents: 0 });
    expect(find('cancel')).toMatchObject({ outcome: 'CANCELLED', heldCents: 0, spentCents: 4000 });
    expect(find('limit')).toMatchObject({ attempts: 8, spentCents: 14550, heldCents: 39900 });
    expect(find('missing').spentCents).toBe(15350);
  });
  it('never settles, delivers or shows contribution on a blocked order', () => {
    for (const row of result.scenarios.filter(r => r.outcome !== 'DELIVERED')) {
      expect(row).toMatchObject({ settlements: 0, deliveries: 0, contributionCents: null });
    }
    for (const id of ['repeat', 'foreign', 'stale', 'bridge', 'missing', 'delivery', 'revision']) {
      expect(find(id)).toMatchObject({ outcome: 'HELD', passed: true, repairs: 1 });
    }
  });
  it('keeps internal QA repairs separate from customer change requests', () => {
    const none = runStudioPilot({ revisionLimit: 0 });
    expect(find('requested', none)).toMatchObject({ outcome: 'HELD', passed: false, attempts: 8, repairs: 0 });
    expect(find('repair', none).outcome).toBe('DELIVERED');
  });
  it('uses the maximum before dispatch and allows an exact limit only', () => {
    const below = runStudioPilot({ orderCapCents: 15449 });
    expect(find('repair', below)).toMatchObject({ attempts: 9, spentCents: 14700, passed: false, outcome: 'HELD' });
    expect(find('repair', runStudioPilot({ orderCapCents: 15450 })).outcome).toBe('DELIVERED');
    expect(find('repair', runStudioPilot({ callCapCents: 2999 }))).toMatchObject({ attempts: 2, spentCents: 1400 });
    expect(find('repair', runStudioPilot({ callCapCents: 3000 })).outcome).toBe('DELIVERED');
  });
  it('reserves time and money atomically and fails an exercise that never reaches the intended stop', () => {
    for (const options of [{ monthCapCents: 23999 }, { weeklyMinutes: 809 }, { priceCents: 1999 },
      { callCapCents: 0 }, { orderCapCents: 0 }]) {
      const unready = runStudioPilot(options);
      expect(unready).toMatchObject({ accepted: 0, waitlisted: 50, reservedCents: 0 });
      expect(find('foreign', unready)).toMatchObject({ passed: false, attempts: 0, heldCents: 0 });
    }
    expect(runStudioPilot({ monthCapCents: 24000, weeklyMinutes: 810 })).toMatchObject({ accepted: 1, reservedCents: 24000 });
  });
  it('does not mistake agreement on an unrelated segment edit for a successful order', () => {
    const pair = anthologyDemo();
    pair.candidate.segments[1]!.sha256 = 'c'.repeat(64);
    expect(find('repair', runStudioPilot({}, pair))).toMatchObject({ outcome: 'HELD', passed: false, settlements: 0 });
  });
  it('rejects fractional amounts, unknown knobs and invalid JSON settings', () => {
    for (const value of [null, [], { ...pilotDefaults, native: true }, { orderCapCents: 0.5 },
      { monthCapCents: -1 }, { priceCents: 0 }, { revisionLimit: 4 }, { weeklyMinutes: NaN }]) {
      expect(() => runStudioPilot(value as PilotSettings)).toThrow();
    }
  });
});
