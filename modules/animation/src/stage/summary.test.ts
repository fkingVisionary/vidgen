import type { AnimationRenderReport } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { PROPORTIONS_REASON, faultClass, keyoutChecks, paperChecks, visionReasons } from '../cast/qa.ts';
import { CAST_PROGRESS_EVERY, castProgressDue, castProgressLine, summaryOf, wholeRenderProgress } from './job.ts';
import sharp from 'sharp';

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

describe("a render's drawings: attempts and what they were redrawn for (COST-3)", () => {
  const v = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, issues: [] as string[] };

  it('names the fault each reason the drawing checks give is about', async () => {
    const reasons = (x: Record<string, unknown>, kind: 'character' | 'pose' | 'prop' | 'set' = 'character') => visionReasons({ ...v, ...x } as Parameters<typeof visionReasons>[0], kind).map(faultClass);
    expect(reasons({ drawingDefects: ['a third hand on the hip'] })).toEqual(['drawing defect']);
    expect(reasons({ parts: { heads: 1, arms: 3, hands: 2, legs: 2, eyes: 2 } })).toEqual(['drawing defect']);
    expect(reasons({ otherThings: ['a helicopter beside the head'] })).toEqual(['not alone']);
    expect(reasons({ offBrief: ['a red coat, the brief says navy'] })).toEqual(['off brief']);
    expect(reasons({ drawingDefects: ['carries two boxes'] })).toEqual(['holds something']);
    expect(reasons({ matchesProportions: false })).toEqual(['build']);
    expect(reasons({ sameCharacter: false }, 'pose')).toEqual(['another person']);
    expect(reasons({ singleFigure: false })).toEqual(['framing']);
    expect(reasons({ noText: false })).toEqual(['framing']);
    expect(reasons({ rightPlace: false, fullBody: false }, 'set')).toEqual(['wrong place']);
    expect(reasons({ objectDefects: ['blood on the floor'] }, 'prop')).toEqual(['drawing defect']);
    expect(reasons({ resemblesPresenter: true })).toEqual(['presenter']);
    expect(reasons({ issues: ['the left shoe is missing'] })).toEqual(['other']);
    expect(faultClass(PROPORTIONS_REASON)).toBe('build');
    expect(faultClass('does not match the style anchor')).toBe('style');
    // The pixel checks: a set on blank paper, a picture that did not key out.
    const white = new Uint8Array(await sharp({ create: { width: 640, height: 360, channels: 3, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="640" height="360"><rect x="120" y="60" width="400" height="240" fill="#7a8f6a"/></svg>'), left: 0, top: 0 }]).png().toBuffer());
    expect((await paperChecks(white)).problems.map(faultClass)).toEqual(['paper']);
    const full = new Uint8Array(await sharp({ create: { width: 512, height: 512, channels: 4, background: '#335577ff' } }).png().toBuffer());
    const keyed = (await keyoutChecks(full, { x: 0, y: 0, width: 512, height: 512 }, { width: 512, height: 512 })).problems.map(faultClass);
    expect(keyed.length).toBeGreaterThan(0);
    expect(new Set(keyed)).toEqual(new Set(['key-out']));
  });

  it('counts the attempts and each picture once per fault it was redrawn for, commonest first', () => {
    const r = report([{ name: 'duration', ok: true }], false);
    r.castQa = [
      { kind: 'character', key: 'guard', status: 'APPROVED', attempts: 1, reasons: [] },
      { kind: 'pose', key: 'guard/run', status: 'APPROVED', attempts: 3, reasons: ['drawing defect: a third hand', 'drawing defect: two left feet'] },
      { kind: 'pose', key: 'guard/sit', status: 'APPROVED', attempts: 2, reasons: ['not alone in the picture: a chair'] },
      { kind: 'character', key: 'pilot', status: 'REJECTED', attempts: 5, reasons: ['drawing defect: an extra arm', 'not the brief: a red coat'] },
    ];
    const s = summaryOf(r, { renderId: 'r1', version: 3 });
    expect(s.line).toContain('; 11 drawing attempt(s) for 4 checked picture(s) (redrawn for: drawing defect 2, not alone 1, off brief 1); music');
    expect(s.data).toMatchObject({ checkedPictures: 4, drawingAttempts: 11, redrawnFor: { 'drawing defect': 2, 'not alone': 1, 'off brief': 1 } });
  });

  it('names a thing kept though it may be another thing, and none that was put right (KI-980)', () => {
    const reasons = ['plainly another kind of thing than the one asked for'];
    const wrong = { kind: 'prop' as const, status: 'APPROVED' as const, attempts: 2, reasons };
    const r = report([{ name: 'duration', ok: true }], false);
    r.castQa = [
      { ...wrong, key: 'helicopter' },
      { ...wrong, key: 'caltrop', wrongThing: true },
      // Its redraw failed for something else, and the one before it stays.
      { ...wrong, key: 'caltrop', status: 'REJECTED', reasons: ['unwanted text in the image'] },
      { ...wrong, key: 'safe', wrongThing: true },
      // Drawn again by the cast review in the same render, and right this time.
      { ...wrong, key: 'safe' },
    ];
    const s = summaryOf(r, { renderId: 'r1', version: 3 });
    expect(s.line).toContain('; kept though it may be another thing: caltrop; music');
    expect(s.data).toMatchObject({ keptAsOther: ['caltrop'] });
    r.castQa = [{ ...wrong, key: 'helicopter' }];
    const right = summaryOf(r, { renderId: 'r1', version: 3 });
    expect(right.line).not.toContain('another thing');
    expect(right.data).not.toHaveProperty('keptAsOther');
  });

  it('says nothing of drawings for a render that checked none', () => {
    const s = summaryOf(report([{ name: 'duration', ok: true }], false), { renderId: 'r1', version: 3 });
    expect(s.line).not.toMatch(/drawing attempt/);
    expect(s.data).not.toHaveProperty('drawingAttempts');
    const first = report([{ name: 'duration', ok: true }], false);
    first.castQa = [{ kind: 'set', key: 'yard', status: 'APPROVED', attempts: 1, reasons: [] }];
    expect(summaryOf(first, { renderId: 'r1', version: 3 }).line).toContain('; 1 drawing attempt(s) for 1 checked picture(s); music');
  });
});

describe("the cast step's progress (KI-684)", () => {
  it('reports the first picture, every tenth and the last: a line every few minutes, never one an item', () => {
    const due = Array.from({ length: 206 }, (_, i) => i + 1).filter((n) => castProgressDue(n, 206));
    expect(due).toEqual([1, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 206]);
    expect(CAST_PROGRESS_EVERY).toBe(10);
    // A redraw of two pictures: both reported.
    expect([1, 2].filter((n) => castProgressDue(n, 2))).toEqual([1, 2]);
  });

  it('says how far it is, what it is on and how many it has drawn new', () => {
    expect(castProgressLine(57, 206, 31, 'pose guard/run')).toBe('Drawing the cast: picture 57 of 206 (pose guard/run); 31 drawn new so far, the rest already in the library');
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
