import type { AnimationRenderReport } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { summaryOf, wholeRenderProgress } from './job.ts';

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

describe("a resumed render's progress (KI-514)", () => {
  it('counts the parts kept from before the restart: it goes on from where it was, never back', () => {
    // PILOT-DRY-2: resumed at scene 9 of 21 with 3,577 of 10,282 frames kept; 723 of the 6,705 left drawn.
    const p = wholeRenderProgress(3577, { renderedFrames: 723, totalFrames: 6705, progress: 723 / 6705 });
    expect(p).toMatchObject({ renderedFrames: 4300, totalFrames: 10282 });
    expect(p.progress).toBeCloseTo(4300 / 10282, 6);
    expect(Math.floor(p.progress * 10) * 10).toBe(40);
    // Nothing kept: as the render says it.
    expect(wholeRenderProgress(0, { renderedFrames: 723, totalFrames: 6705, progress: 0.1078 })).toEqual({ renderedFrames: 723, totalFrames: 6705, progress: 0.1078 });
    // Every part kept: done.
    expect(wholeRenderProgress(10282, { renderedFrames: 0, totalFrames: 0, progress: 0 }).progress).toBe(1);
  });
});
