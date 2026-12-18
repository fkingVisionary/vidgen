import { RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { STAGE_MOTION } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { CAMERA_PACE, breaths, firstMove, moveSize, moveSpan, openingKeepsPace, paceFaults, paceMs, steadyCamera, zoomLegs } from './camera-pace.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import type { PlannedScene } from './plan.ts';

/**
 * KI-825: the camera at a camera's pace. Story 1's full run on the system pushed in and straight back out in 21 of its
 * 106 shots, and slid 5 to 16% of the frame in 400 ms just after 8 cuts within one place.
 */

const key = (atMs: number, zoom: number, x = 0, y = 0, ease: StageCameraKey['ease'] = 'smooth'): StageCameraKey => ({ atMs, zoom, x, y, ease });
const all = () => true;
const HANGAR = 'cast/sets/set-hangar.png';
const who = (o: Partial<StageActor> = {}): StageActor => ({ id: 'a1', poses: [{ atMs: 0, sprite: 'cast/characters/crew-1/base.png' }], x: 0.5, y: 0.8, height: 0.4, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const stage = (keys: StageCameraKey[], actors: StageActor[] = []) => RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys }, effects: [] });

describe('a move and its size, as seen (KI-825)', () => {
  it('a smooth key eases over its whole span, a snap one over its last snapMs', () => {
    const keys = [key(0, 1), key(2000, 1.2), key(3000, 1, 0, 0, 'snap')];
    expect(moveSpan(keys, 1)).toEqual([0, 2000]);
    expect(moveSpan(keys, 2)).toEqual([3000 - STAGE_MOTION.snapMs, 3000]);
    expect(moveSpan([key(0, 1), key(250, 1.2, 0, 0, 'snap')], 1)).toEqual([0, 250]);
  });

  it('the larger of the change of zoom and of aim, as a share of the frame; the pace grows with it', () => {
    expect(moveSize({ zoom: 1, x: 0, y: 0 }, { zoom: 1.2, x: 0, y: 0 })).toBeCloseTo(0.2);
    expect(moveSize({ zoom: 2, x: -0.063, y: 0.324 }, { zoom: 2, x: -0.143, y: 0.317 })).toBeCloseTo(0.16);
    expect(paceMs(0)).toBe(CAMERA_PACE.baseMs);
    expect(paceMs(0.16)).toBe(CAMERA_PACE.baseMs + 0.16 * CAMERA_PACE.msPerShare);
  });

  it('zoom legs join the moves that zoom one way; a move that only aims is none', () => {
    const legs = zoomLegs([key(0, 1), key(1000, 1.1), key(2000, 1.2), key(2500, 1.2, 0.05), key(3500, 1)]);
    expect(legs.map((l) => [l.first, l.last, Math.round(l.change * 100)])).toEqual([
      [1, 2, 20],
      [4, 4, -17],
    ]);
  });
});

describe('no breath: the camera never moves in and straight back out (KI-825)', () => {
  // Story 1's SH122: in 18% over 2.6 s, straight back out 15% over 1.4 s.
  const sh122 = [key(0, 1), key(2600, 1.18, 0.032, -0.009), key(4000, 1)];

  it('finds a move in reversed with less than holdMs between, and nothing else', () => {
    expect(breaths(sh122)).toMatchObject([{ holdMs: 0, a: { first: 1, last: 1 }, b: { first: 2, last: 2 } }]);
    expect(breaths([key(0, 1), key(2000, 1.18), key(2000 + CAMERA_PACE.holdMs, 1.18), key(2000 + CAMERA_PACE.holdMs + 2500, 1)])).toEqual([]);
    // Punch-ins of 4% (the still-check's beats) are no breath, nor moves that only aim.
    expect(breaths([key(0, 1), key(800, 1.04, 0, 0, 'snap'), key(1600, 1, 0, 0, 'snap')])).toEqual([]);
    expect(breaths([key(0, 1.2), key(1000, 1.2, 0.05), key(2000, 1.2, -0.05)])).toEqual([]);
    // A snap move back holds until its last snapMs.
    expect(breaths([key(0, 1), key(2600, 1.18), key(2600 + CAMERA_PACE.holdMs + STAGE_MOTION.snapMs, 1, 0, 0, 'snap')])).toEqual([]);
  });

  it('a punch in and a punch back out, both snaps, keep the 1 s least; a slow move on either side asks 3 s (KI-853)', () => {
    // The still check's beats in a lively cartoon (ensureMotion): in 7% at 1.5 s, back out at 3 s, both snaps (1.1 s between).
    const punches = [key(0, 1), key(1500, 1.07, 0, 0, 'snap'), key(3000, 1, 0, 0, 'snap')];
    expect(breaths(punches)).toEqual([]);
    // Closer than a second: a breath all the same, held to the punch's least.
    expect(breaths([key(0, 1), key(1500, 1.07, 0, 0, 'snap'), key(2800, 1, 0, 0, 'snap')])).toMatchObject([{ holdMs: 900, leastMs: CAMERA_PACE.punchHoldMs }]);
    // A punch in eased back out (SH030), or a slow move in punched back out (SH047): 3 s.
    expect(breaths([key(0, 1), key(1500, 1.07, 0, 0, 'snap'), key(4000, 1)])).toMatchObject([{ holdMs: 0, leastMs: CAMERA_PACE.holdMs }]);
    expect(breaths([key(0, 1), key(1500, 1.07), key(3000, 1, 0, 0, 'snap')])).toMatchObject([{ holdMs: 1100, leastMs: CAMERA_PACE.holdMs }]);
  });

  it('a move back held only a second after is still one (KI-853: the picture breathing, two reviewers of four)', () => {
    // Story 1's SH057 (SYS-9): in 25% over 2.1 s, held 1 s (KI-825's old least), out 20% over 1.2 s.
    const sh057 = [key(0, 1.6, -0.03, -0.042), key(2147, 2, -0.013, -0.023), key(3147, 2, -0.013, -0.023), key(4347, 1.6, -0.03, -0.042)];
    expect(CAMERA_PACE.holdMs).toBe(3000);
    expect(breaths(sh057)).toMatchObject([{ holdMs: 1000 }]);
    // SH028's 2.5 s too.
    expect(breaths([key(0, 1.16, -0.068), key(1911, 1), key(4406, 1), key(5766, 1.16, -0.068)])).toMatchObject([{ holdMs: 2495 }]);
  });

  it('one move instead: slowly to the framing it turned at, over both moves and the hold, where it stays', () => {
    const r = steadyCamera(sh122, 6000, false, all);
    expect(r.left).toEqual({ breaths: 0, opening: false });
    expect(r.keys).toEqual([key(0, 1), key(4000, 1.18, 0.032, -0.009)]);
    expect(r.notes).toEqual(['the camera moved in 18% and straight back out 15% with 0 ms between, which reads as the picture breathing: one slow move in instead, to the framing it turned at over 4000 ms, where it stays (KI-825)']);
    // A hold after the move back that only kept the framing goes with it.
    expect(steadyCamera([...sh122, key(5000, 1, 0.01)], 6000, false, all).keys).toEqual([key(0, 1), key(4000, 1.18, 0.032, -0.009)]);
  });

  it('straight to where the camera ends, where that is a move of its own', () => {
    // In 30%, held a second, back out only to 15% in: one move in of 15%.
    const r = steadyCamera([key(0, 1), key(1500, 1.3), key(2500, 1.3), key(4000, 1.15)], 5000, false, all);
    expect(r.keys).toEqual([key(0, 1), key(4000, 1.15)]);
    expect(r.notes[0]).toContain('the move in it would undo left out: one move in to where the camera ends');
  });

  it('else stays on the framing it moved to, else holds off the move back, else skips the move it would undo', () => {
    // Where the slow move does not hold (the caller's test: someone cut off on the way), the camera stays.
    const stay = steadyCamera(sh122, 4500, false, (keys) => keys.some((k) => k.atMs === 2600));
    expect(stay.keys).toEqual([key(0, 1), key(2600, 1.18, 0.032, -0.009)]);
    expect(stay.notes[0]).toContain('the camera stays on the framing it moved in to');
    // Nor that, where the shot has room: the move back held off until the camera has held holdMs.
    const held = steadyCamera(sh122, 9000, false, (keys) => keys.length === 4);
    expect(held.keys).toEqual([key(0, 1), key(2600, 1.18, 0.032, -0.009), key(5600, 1.18, 0.032, -0.009), key(7000, 1)]);
    expect(held.notes[0]).toContain('the move back out held off 3000 ms, so the camera holds 3000 ms between');
    // Where only the wider framing holds, the move in goes.
    const r = steadyCamera(sh122, 4500, false, (keys) => keys.at(-1)!.zoom === 1);
    expect(r.keys).toEqual([key(0, 1), key(4000, 1)]);
    expect(r.notes[0]).toContain('the move in it would undo left out');
  });

  it('where the next shot of the place runs on from where it ends, a mend that keeps that framing goes first (KI-853)', () => {
    // Story 1's SH093 (the court): in 24% to the bench, held a second, back out 15%, the next shot running on from there.
    const sh093 = [key(0, 1.486), key(1360, 1.698), key(2480, 1.84, 0, 0, 'snap'), key(3480, 1.84), key(4440, 1.557)];
    // On its own, one slow move in to the bench, where it stays: the shot ends 18% further in than the next opens.
    expect(steadyCamera(sh093, 4800, false, all).keys).toEqual([key(0, 1.486), key(4440, 1.84, 0, 0, 'smooth')]);
    // Run on from, the move in it would undo goes and the camera ends where it did.
    const kept = steadyCamera(sh093, 4800, false, all, true);
    expect(kept.keys).toEqual([key(0, 1.486), key(4440, 1.557)]);
    expect(kept.notes[0]).toContain('the move in it would undo left out');
    // Where no mend keeps it, one that moves it all the same.
    expect(steadyCamera(sh093, 4800, false, (keys) => keys.at(-1)!.zoom === 1.84, true).keys.at(-1)!.zoom).toBe(1.84);
  });

  it('leaves a breath no way holds for, and counts it', () => {
    expect(steadyCamera(sh122, 6000, false, () => false)).toEqual({ keys: sh122, notes: [], left: { breaths: 1, opening: false }, opened: false });
  });

  it('takes each out in turn', () => {
    const twice = [key(0, 1), key(1000, 1.2), key(2000, 1), key(3000, 1.2), key(4000, 1)];
    expect(breaths(twice)).toHaveLength(3);
    const r = steadyCamera(twice, 12000, false, all);
    expect(breaths(r.keys)).toEqual([]);
    expect(r.left).toEqual({ breaths: 0, opening: false });
    expect(r.notes.length).toBeGreaterThanOrEqual(1);
  });
});

describe('after a cut within one place, the first move at a camera pace (KI-825)', () => {
  // Story 1's SH068: the last shot's framing, then 16% of the frame across in a 400 ms snap.
  const sh068 = [key(0, 2, -0.063, 0.324, 'snap'), key(400, 2, -0.143, 0.317, 'snap'), key(1680, 2, -0.143, 0.317)];

  it('a move faster than paceMs of its size, starting within afterCutMs of the cut, does not keep pace', () => {
    expect(openingKeepsPace(sh068)).toBe(false);
    expect(paceFaults(sh068, true)).toBe(1);
    expect(paceFaults(sh068, false)).toBe(0);
    expect(openingKeepsPace([key(0, 1), key(2000, 1.2)])).toBe(true);
    // Too small to be seen, or a beat well after the cut.
    expect(openingKeepsPace([key(0, 1), key(400, 1.03, 0, 0, 'snap')])).toBe(true);
    expect(openingKeepsPace([key(0, 1), key(2000, 1.2, 0, 0, 'snap')])).toBe(true);
  });

  it('eases it later, by as much as it needs, where that comes before the next key', () => {
    const r = steadyCamera(sh068, 3000, true, all);
    expect(r.keys).toEqual([sh068[0], { ...sh068[1], atMs: paceMs(0.16), ease: 'smooth' }, sh068[2]]);
    expect(openingKeepsPace(r.keys)).toBe(true);
    expect(r.notes).toEqual(["opens on the last shot's framing of this place, then moved 16% of the frame in 400 ms, a jump a few frames after the cut: its first move eased over 1360 ms (KI-825)"]);
    expect(steadyCamera([key(0, 1), key(500, 1.2, 0, 0, 'snap'), key(3000, 1.2)], 4000, true, all).keys[1]).toMatchObject({ atMs: paceMs(0.2), ease: 'smooth' });
    // Only after a cut within one place: a shot that opens on its own framing is left as it is.
    expect(steadyCamera(sh068, 3000, false, all).keys).toEqual(sh068);
  });

  it('else straight on to the next framing where that is slow enough, else only part of the way', () => {
    const tight = [key(0, 1), key(400, 1.2, 0, 0, 'snap'), key(1500, 1.15, 0.02)];
    const r = steadyCamera(tight, 2000, true, all);
    expect(r.keys).toEqual([key(0, 1), key(1500, 1.15, 0.02)]);
    expect(r.notes[0]).toContain('its first move eased straight on to the framing after it');
    expect(steadyCamera(tight, 2000, true, () => false)).toEqual({ keys: tight, notes: [], left: { breaths: 0, opening: true }, opened: true });
    // A third of the way: 0.1 of the frame in 1 s.
    const part = steadyCamera([key(0, 1), key(1000, 1.3)], 1500, true, all);
    expect(part.keys).toEqual([key(0, 1), key(1000, 1.1)]);
    expect(part.notes[0]).toContain('going 33% of the way');
  });

  it('keys that only hold the opening framing are no move: the first is the one after them', () => {
    // Held 500 ms, then 20% in a 400 ms snap: it starts 500 ms after the cut.
    const held = [key(0, 1), key(500, 1), key(900, 1.2, 0, 0, 'snap'), key(3000, 1.2)];
    expect(firstMove(held)).toBe(2);
    expect(openingKeepsPace(held)).toBe(false);
    expect(firstMove([key(0, 1), key(500, 1.002)])).toBe(-1);
    // Mended after the hold, which stays: eased over paceMs(0.2) from it.
    const r = steadyCamera(held, 4000, true, all);
    expect(r.keys).toEqual([key(0, 1), key(500, 1), { ...key(500 + paceMs(0.2), 1.2), ease: 'smooth' }, key(3000, 1.2)]);
    expect(openingKeepsPace(r.keys)).toBe(true);
  });

  it('else, where the move goes plainly elsewhere, the shot cuts straight there: a cut in at the cut, no longer opening on the last framing', () => {
    // A random story's crash zoom: the last shot's whole set, then 85% closer in 600 ms of a 1.5 s shot.
    const crash = [key(0, 1), key(600, 1.852, 0.144, 0.2)];
    const r = steadyCamera(crash, 1500, true, all);
    expect(r.keys).toEqual([key(0, 1.852, 0.144, 0.2)]);
    expect(r.opened).toBe(false);
    expect(r.left).toEqual({ breaths: 0, opening: false });
    expect(r.notes[0]).toContain('cut straight to the framing it moved to: the shot opens on it, a plain change of framing at the cut (a cut in) (KI-825)');
    // With a move after it, the camera still sets off from there when it did.
    const on = steadyCamera([key(0, 1), key(600, 1.5), key(2000, 1.5), key(4000, 1.6, 0.05)], 4500, true, all);
    expect(on.keys).toEqual([key(0, 1.5), key(600, 1.5), key(2000, 1.5), key(4000, 1.6, 0.05)]);
    // A cut out names itself.
    expect(steadyCamera([key(0, 1.6), key(500, 1)], 1500, true, all).notes[0]).toContain('(a cut out)');
  });

  it('a shot cut in or out from the last framing of its place keeps pace from the cut too, its opening the cut\'s (KI-854)', () => {
    // Story 1's SH004 (sim 261): cut out 1.4 times from SH003's 1.714, then pushed 28% back in within 1.5 s.
    const sh004 = [key(0, 1.224, 0.091, 0.091), key(1465, 1.571, 0.181, 0.157), key(3905, 1.68, 0.126, 0.18)];
    const r = steadyCamera(sh004, 5065, true, all, false, true);
    expect(r.keys).toEqual([sh004[0], key(paceMs(moveSize(sh004[0]!, sh004[1]!)), 1.571, 0.181, 0.157), sh004[2]]);
    expect(r.keys[1]!.atMs).toBe(2101);
    expect(r.opened).toBe(true);
    expect(r.notes[0]).toMatch(/^cuts in or out from the last shot's framing of this place, then moved 28% of the frame in 1465 ms.*eased over 2101 ms \(KI-825, KI-854\)$/);
    // No fix cuts it on to the framing it moves to: the cut chose its opening against the last shot's framing.
    const held = steadyCamera([key(0, 1.6), key(500, 1)], 1500, true, all, false, true);
    expect(held.keys).toEqual([key(0, 1.6)]);
    expect(held.notes[0]).toContain('left out: the camera holds the framing it opened on');
    expect(held.opened).toBe(true);
  });

  it('else the move is left out: the camera holds the framing it opened on, until its next move', () => {
    // 20% in 500 ms of a 1.5 s shot: no time to ease it, too little to cut to.
    const short = [key(0, 1), key(500, 1.2, 0, 0, 'snap')];
    const r = steadyCamera(short, 1500, true, all);
    expect(r.keys).toEqual([key(0, 1)]);
    expect(r.opened).toBe(true);
    expect(r.notes[0]).toContain('left out: the camera holds the framing it opened on');
    // A cut in the caller's test refuses (someone cut off, say) leaves the hold.
    const held = steadyCamera([key(0, 1), key(600, 1.852, 0.144, 0.2)], 1500, true, (k) => k[0]!.zoom === 1);
    expect(held.keys).toEqual([key(0, 1)]);
    // With a move after it, where easing it or going straight on does not hold: held to the left-out move's time, then
    // on to the next framing from there.
    const then = steadyCamera([key(0, 1), key(500, 1.2, 0, 0, 'snap'), key(3500, 1.1)], 4000, true, (k) => k.some((x) => x.atMs === 500) && k.every((x) => x.zoom !== 1.2));
    expect(then.keys).toEqual([key(0, 1), key(500, 1), key(3500, 1.1)]);
    expect(openingKeepsPace(then.keys)).toBe(true);
  });

  it('the change that leaves the fewest faults: a breath the carried opening starts goes with it', () => {
    // The carried framing, out 17% in 600 ms, then straight back in to it: held off, it would still be too fast.
    const keys = [key(0, 1.2, 0.05), key(600, 1), key(2000, 1.2, 0.05)];
    expect(paceFaults(keys, true)).toBe(2);
    const r = steadyCamera(keys, 4000, true, all);
    expect(r.keys).toEqual([key(0, 1.2, 0.05), key(2000, 1.2, 0.05)]);
    expect(r.left).toEqual({ breaths: 0, opening: false });
  });
});

describe('the continuity check counts both, and the scene builder mends them (KI-825)', () => {
  const shot = (id: string, startMs: number, keys: StageCameraKey[], endMs = startMs + 4000): ContinuityScene => ({ id, template: 'stage', startMs, endMs, params: stage(keys) });

  it('BREATH in a shot, WHIP just after a straight cut within one place', () => {
    const inOut = [key(0, 1.3), key(2000, 1.55), key(3000, 1.3)];
    const slide = [key(0, 1.3, 0, 0, 'snap'), key(400, 1.3, 0.08, 0, 'snap')];
    const flags = continuityFlags([shot('S1', 0, inOut, 5000), shot('S2', 5000, slide)]);
    expect(flags.filter((f) => f.kind === 'BREATH').map((f) => f.scene)).toEqual(['S1']);
    expect(flags.filter((f) => f.kind === 'WHIP').map((f) => [f.from, f.scene])).toEqual([['S1', 'S2']]);
    // Steadied: neither.
    const calm = continuityFlags([shot('S1', 0, steadyCamera(inOut, 5000, false, all).keys, 5000), shot('S2', 5000, steadyCamera(slide, 4000, true, all).keys)]);
    expect(calm.filter((f) => f.kind === 'BREATH' || f.kind === 'WHIP')).toEqual([]);
  });

  it('in the scene builder: a camera moving in and straight back out is steadied, with a note', () => {
    const planned: PlannedScene = { id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 4000, template: 'stage', params: stage([key(0, 1), key(2000, 1.15), key(3000, 1)], [who()]), source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] };
    const built = buildScenes({ planned: [planned], has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });
    const keys = (built.final[0]!.params as RenderStageParams).camera.keys;
    expect(breaths(keys)).toEqual([]);
    expect(built.reports[0]!.notes.filter((n) => n.includes('(KI-825)'))).toHaveLength(1);
  });
});
