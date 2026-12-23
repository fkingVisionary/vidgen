import { readFileSync } from 'node:fs';
import type { RenderSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { probeVideo } from '../mix.ts';
import { assessDetections, scanFile, storySegments } from './detect.ts';
import { assessFrames, FRAME_SCAN, frameMarks, plannedFrames, unplannedFrames, type FrameScanRules } from './frame-scan.ts';

/**
 * The file scan's numbers, measured again on any local video (FILECHECK-1, KI-897). Skipped unless FILE_SCAN_VIDEO
 * names a file; nothing is copied or kept, and no video belongs in the repository.
 *
 *   FILE_SCAN_VIDEO         the finished video to scan
 *   FILE_SCAN_SPEC          its render spec (JSON); without it the file is read as one shot with nothing planned
 *   FILE_SCAN_REFERENCE     per-frame numbers measured some other way, to hold the reducer to frame for frame (JSON:
 *                           { d1: number[], flat: number[], d2?: number[], d3?: number[], d4?: number[] }, flat at the
 *                           tolerance of FRAME_SCAN, -1 where a difference could not be taken)
 *   FILE_SCAN_EXPECT_FLASH  the first frame of every flash run the rules must mark, before any is reported as blank
 *                           (comma separated; empty: none may be marked)
 *   FILE_SCAN_EXPECT_BLANK  every blank frame the rules must mark (the same)
 *   FILE_SCAN_EXPECT_BARE   the flash runs' first frames with nothing of the narrator's planned (the prototype's own
 *                           list: it did not know a narrator cut-in from a fault)
 *
 * It prints what the thresholds were set by (the findings, how large a change is at a planned cut and inside a shot,
 * how flat frames and scenes are, and how many candidates there would be at half and at double each threshold), so a
 * new look or template can be measured before its findings are trusted: run it on a local render of the look and
 * read the candidates.
 */

const video = process.env.FILE_SCAN_VIDEO;
const frameList = (name: string) => {
  const value = process.env[name];
  return value === undefined ? undefined : value.split(',').map((x) => x.trim()).filter(Boolean).map(Number);
};
const percentile = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! : NaN);
const spread = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return `n ${s.length}, p50 ${percentile(s, 50).toFixed(2)}, p99 ${percentile(s, 99).toFixed(2)}, p99.9 ${percentile(s, 99.9).toFixed(2)}, max ${(s.at(-1) ?? NaN).toFixed(2)}`;
};

describe.skipIf(!video)('the file scan on a local video (calibration, KI-897)', () => {
  it('scans the file, prints what the thresholds are set by, and marks what it is told to expect', async () => {
    const probe = await probeVideo(video!);
    const spec = process.env.FILE_SCAN_SPEC ? (JSON.parse(readFileSync(process.env.FILE_SCAN_SPEC, 'utf8')) as RenderSpec) : null;
    const fps = spec?.fps ?? probe.fps;
    const durationMs = spec?.durationMs ?? Math.round(probe.durationSec * 1000);
    const started = Date.now();
    // Half the spike floor, so the candidates at half of it can be counted from the same decode.
    const { detections, stats } = await scanFile(video!, durationMs, undefined, FRAME_SCAN.flash.spikeMin / 2);
    const seconds = (Date.now() - started) / 1000;
    const plan = spec ? plannedFrames(spec) : unplannedFrames(stats.frames);
    const clock = (f: number) => `${Math.floor(f / fps / 60)}:${((f / fps) % 60).toFixed(2).padStart(5, '0')}`;
    const sceneName = (i: number) => (spec && i >= 0 ? (spec.scenes[i]!.shotKey ?? spec.scenes[i]!.id) : '-');
    const out: string[] = [];

    out.push(`${stats.frames} frames decoded (${probe.width}x${probe.height}, ${fps} fps; the plan has ${plan.total}) in ${seconds.toFixed(1)} s`);
    expect(stats.frames).toBeGreaterThan(0);
    expect(stats.partialBytes).toBe(0);
    if (spec) expect(Math.abs(stats.frames - plan.total)).toBeLessThanOrEqual(1);

    // The detectors, as the master's own assessment reads them on this file's timeline.
    const segments = spec ? storySegments(spec) : [{ segmentKey: 'file', role: 'STORY' as const, startMs: 0, durationMs }];
    out.push(`detectors: ${detections.black.length} black run(s), ${detections.freeze.length} frozen, ${detections.silence.length} silent; loudness ${detections.loudness ? `${detections.loudness.integratedLufs} LUFS, true peak ${detections.loudness.truePeakDb} dBTP` : 'none (no sound)'}; ${segments.length} segment(s)`);
    for (const f of assessDetections(detections, segments)) out.push(`  ${f.severity} ${f.check}: ${f.detail}`);

    const marks = frameMarks(stats, plan);
    const blank = new Set(marks.blanks);
    const flashFrames = new Set(marks.flashes.flatMap((r) => Array.from({ length: r.frames }, (_, i) => r.fromFrame + i)));
    const count = (where: string) => marks.flashes.filter((r) => r.where === where).length;
    out.push(`marked: ${marks.flashes.length} flash run(s) (inside ${count('inside')}, start ${count('start')}, end ${count('end')}) of ${flashFrames.size} frame(s); ${marks.blanks.length} blank frame(s), ${marks.blanks.filter((f) => flashFrames.has(f)).length} of them in a flash run, not in one: [${marks.blanks.filter((f) => !flashFrames.has(f)).join(', ')}]`);
    for (const r of marks.flashes) {
      const scene = plan.sceneOf[Math.min(r.fromFrame, plan.total - 1)]!;
      out.push(`  flash ${r.where.padEnd(6)} f${r.fromFrame} x${r.frames} ${clock(r.fromFrame)} ${sceneName(scene)} +${scene >= 0 ? r.fromFrame - plan.scenes[scene]!.from : r.fromFrame} measured ${r.measured.toFixed(1)}${Array.from({ length: r.frames }, (_, i) => r.fromFrame + i).every((f) => blank.has(f)) ? ' (all blank: reported as blank)' : ''}`);
    }
    // The same with only the scenes' own starts planned: what the narrator's planned cut-ins excuse.
    const bare = frameMarks(stats, { ...plan, hardChanges: new Set(plan.scenes.map((x) => x.from)) });
    const excusedByNarrator = bare.flashes.filter((r) => !marks.flashes.some((m) => m.fromFrame === r.fromFrame));
    out.push(`excused as a planned narrator cut-in: ${excusedByNarrator.length ? excusedByNarrator.map((r) => `f${r.fromFrame} (${r.where}, ${r.measured.toFixed(1)})`).join(', ') : 'none'}`);
    const findings = assessFrames(stats, plan);
    out.push(`reported: ${findings.filter((f) => f.kind === 'flash').length} flash, ${findings.filter((f) => f.kind === 'blank').length} blank finding(s) in ${new Set(findings.map((f) => f.scene)).size} shot(s)`);
    for (const f of findings) out.push(`  ${f.kind} ${f.where.padEnd(6)} f${f.fromFrame} x${f.frames} ${clock(f.fromFrame)} ${sceneName(f.scene)} measured ${f.measured} threshold ${f.threshold}${f.colour ? ` ${f.colour}` : ''}`);

    // What the thresholds stand between.
    const unplanned = (f: number) => plan.soft[Math.min(f, plan.total - 1)] !== 1 && plan.exempt[Math.min(f, plan.total - 1)] !== 1;
    const cuts = new Set(plan.cuts);
    const all = Array.from({ length: stats.frames }, (_, f) => f);
    out.push(`change at a planned cut (0-255): ${spread(plan.cuts.filter((f) => f < stats.frames).map((f) => stats.d1[f]!))}`);
    out.push(`change inside a shot, outside ramps and flash runs: ${spread(all.filter((f) => f > 0 && !cuts.has(f) && unplanned(f) && !flashFrames.has(f) && !flashFrames.has(f - 1)).map((f) => stats.d1[f]!))}`);
    out.push(`flat share outside ramps, blank frames left out: ${spread(all.filter((f) => unplanned(f) && !blank.has(f)).map((f) => stats.flat[f]!))}`);
    out.push(`flattest scene medians: ${[...marks.medians].map((m, i) => [m, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 3).map(([m, i]) => `${sceneName(i)} ${m.toFixed(2)}`).join(', ')}`);

    // How many candidates half and double of each threshold would make: the room each one has.
    const tried: [string, (factor: number) => FrameScanRules][] = [
      ['flash.spikeMin', (x) => ({ ...FRAME_SCAN, flash: { ...FRAME_SCAN.flash, spikeMin: FRAME_SCAN.flash.spikeMin * x } })],
      ['flash.roundShare', (x) => ({ ...FRAME_SCAN, flash: { ...FRAME_SCAN.flash, roundShare: FRAME_SCAN.flash.roundShare * x } })],
      ['edge.jumpMin', (x) => ({ ...FRAME_SCAN, edge: { ...FRAME_SCAN.edge, jumpMin: FRAME_SCAN.edge.jumpMin * x } })],
      ['edge.steadyShare', (x) => ({ ...FRAME_SCAN, edge: { ...FRAME_SCAN.edge, steadyShare: FRAME_SCAN.edge.steadyShare * x } })],
      ['blank.floor', (x) => ({ ...FRAME_SCAN, blank: { ...FRAME_SCAN.blank, floor: FRAME_SCAN.blank.floor * x } })],
      ['blank.overScene', (x) => ({ ...FRAME_SCAN, blank: { ...FRAME_SCAN.blank, overScene: FRAME_SCAN.blank.overScene * x } })],
    ];
    out.push(`candidates as set: ${marks.flashes.length} flash run(s), ${marks.blanks.length} blank frame(s)`);
    for (const [name, rules] of tried) {
      const [half, double] = [frameMarks(stats, plan, rules(0.5)), frameMarks(stats, plan, rules(2))];
      out.push(`  ${name.padEnd(17)} at half: ${half.flashes.length} flash run(s), ${half.blanks.length} blank frame(s); at double: ${double.flashes.length}, ${double.blanks.length}`);
    }

    // The reducer against numbers taken some other way, frame for frame.
    const differences: number[] = [];
    if (process.env.FILE_SCAN_REFERENCE) {
      const ref = JSON.parse(readFileSync(process.env.FILE_SCAN_REFERENCE, 'utf8')) as { d1: number[]; flat: number[]; d2?: number[]; d3?: number[]; d4?: number[] };
      out.push(`the reference has ${ref.d1.length} frames`);
      differences.push(Math.abs(stats.frames - ref.d1.length));
      const worst = (mine: Float64Array, theirs: number[] | undefined, from: number) => {
        let most = 0;
        let compared = 0;
        if (theirs) for (let f = from; f < stats.frames; f++) if (!Number.isNaN(mine[f]!) && theirs[f]! >= 0) (compared++, (most = Math.max(most, Math.abs(mine[f]! - theirs[f]!))));
        return { most, compared };
      };
      const [d1, flat, b2, b3, b4] = [worst(stats.d1, ref.d1, 1), worst(stats.flat, ref.flat, 0), worst(stats.back2, ref.d2, 2), worst(stats.back3, ref.d3, 3), worst(stats.back4, ref.d4, 4)];
      out.push(`against the reference, the largest difference over ${stats.frames} frames: d1 ${d1.most} (${d1.compared} frames), flat ${flat.most} (${flat.compared}), 2 back ${b2.most} (${b2.compared}), 3 back ${b3.most} (${b3.compared}), 4 back ${b4.most} (${b4.compared})`);
      differences.push(...[d1, flat, b2, b3, b4].map((x) => x.most));
    }

    // Printed before anything is held to an expectation, so a miss still shows what was measured.
    console.log(`\n${out.join('\n')}\n`);
    for (const most of differences) expect(most).toBeLessThanOrEqual(1e-9);
    const [wantFlash, wantBlank, wantBare] = [frameList('FILE_SCAN_EXPECT_FLASH'), frameList('FILE_SCAN_EXPECT_BLANK'), frameList('FILE_SCAN_EXPECT_BARE')];
    if (wantFlash) expect(marks.flashes.map((r) => r.fromFrame)).toEqual(wantFlash);
    if (wantBlank) expect(marks.blanks).toEqual(wantBlank);
    if (wantBare) expect(bare.flashes.map((r) => r.fromFrame)).toEqual(wantBare);
  }, 30 * 60_000);
});
