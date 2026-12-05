import type { AnimationRenderReport } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { summaryOf } from './job.ts';

/** A render's report, cut down to what the summary line reads. */
function report(checks: { name: string; ok: boolean }[], narrationOnly: boolean): AnimationRenderReport {
  return {
    durationMs: 312_400,
    width: 1920,
    height: 1080,
    scenes: { total: 24, byTemplate: { 'narrator-wide': 10, 'map-route': 14 } },
    fallbacks: [],
    newCast: [],
    missingCast: [],
    music: { narrationOnly, cues: narrationOnly ? [] : [{}, {}], coverage: narrationOnly ? 0 : 0.8 },
    render: { framesPerSecond: 31 },
    costs: { spentUsd: 1.5, ceilingUsd: 15 },
    checks: checks.map((c) => ({ ...c, detail: `${c.name} (test)` })),
    checksPassed: checks.filter((c) => c.name !== 'music' && c.name !== 'sfx').every((c) => c.ok),
  } as unknown as AnimationRenderReport;
}

describe("a render's summary line (KI-380)", () => {
  it('never lists an information check as flagged: a channel with no music reads "checks passed"', () => {
    const s = summaryOf(report([{ name: 'duration', ok: true }, { name: 'music', ok: false }, { name: 'sfx', ok: false }], true), { renderId: 'r1', version: 3 });
    expect(s.line).toMatch(/; music none \(narration only\); .*; checks passed$/);
    expect(s.line).not.toMatch(/flagged/);
    expect(s.data).toMatchObject({ checksPassed: true, failedChecks: [], narrationOnly: true });
  });

  it('still lists every other check that failed, and only those', () => {
    const s = summaryOf(report([{ name: 'duration', ok: false }, { name: 'music', ok: false }, { name: 'cast', ok: false }], true), { renderId: 'r1', version: 3 });
    expect(s.line).toMatch(/; checks flagged: duration, cast$/);
    expect(s.data).toMatchObject({ checksPassed: false, failedChecks: ['duration', 'cast'] });
  });
});
