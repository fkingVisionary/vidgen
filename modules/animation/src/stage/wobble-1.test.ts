import { RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { joinCut, type JoinOpts } from './build.ts';
import { CAMERA_PACE, wobbles } from './camera-pace.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';

/**
 * KI-865: the camera never pans there and straight back. SYS-11 and SYS-12's reviewers both named story 1's SH094,
 * whose camera panned 7% of the frame across and, 0.8 s later, 7% straight back: the way the shot was joined to the
 * next shot of the place (KI-760) added the move back, where its last move could go there instead.
 */

const COURT = 'cast/sets/set-the-district-court.png';
const key = (atMs: number, zoom = 1, x = 0, y = 0, ease: StageCameraKey['ease'] = 'smooth'): StageCameraKey => ({ atMs, zoom, x, y, ease });
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${who}/base.png` }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const here = (a: StageActor): StageActor => ({ ...a, enter: { atMs: 0, from: 'here' } });
const scene = (actors: StageActor[], keys: StageCameraKey[]) => RenderStageParams.parse({ set: { background: COURT, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys }, effects: [] });
// SH094 as the system staged it (sim 295): a zoom out panning right, held 833 ms, and a pan straight back left.
const SH094 = [key(0, 1.692, 0.009, -0.073, 'snap'), key(1360, 1.579, 0.048, -0.096), key(2193, 1.579, 0.048, -0.096), key(3000, 1.579, 0.005, -0.096)];

describe('the camera panning there and straight back is a wobble (KI-865)', () => {
  it("SH094's camera: a pan right, 833 ms held, and a pan straight back left, both seen", () => {
    const w = wobbles(SH094);
    expect(w).toHaveLength(1);
    expect(w[0]!.axis).toBe('x');
    expect(w[0]!.a.by).toBeCloseTo(0.066, 3);
    expect(w[0]!.b.by).toBeCloseTo(-0.068, 3);
    expect(w[0]!.holdMs).toBe(833);
    // Without the pan back, none.
    expect(wobbles(SH094.slice(0, 3))).toEqual([]);
  });

  it('up and down as across; a pan in two moves the same way is one pan', () => {
    expect(wobbles([key(0, 1.2), key(1000, 1.2, 0, 0.04), key(2000, 1.2, 0, 0)]).map((w) => w.axis)).toEqual(['y']);
    // Two pans of 2.5% each way: under `minAim` apart, one pan of 5% together, and straight back.
    const twice = [key(0, 1), key(500, 1, 0.025), key(1000, 1, 0.05), key(2000, 1, 0)];
    expect(CAMERA_PACE.minAim).toBeGreaterThan(0.025);
    expect(wobbles(twice)).toHaveLength(1);
    expect(wobbles(twice)[0]!.a.by).toBeCloseTo(0.05);
  });

  it(`not one: held ${CAMERA_PACE.holdMs} ms or more between, a pan too small to see, a shake of snaps, or a pan back while the zoom goes on`, () => {
    expect(wobbles([key(0, 1.2), key(1000, 1.2, 0.06), key(1000 + CAMERA_PACE.holdMs, 1.2, 0.06), key(2000 + CAMERA_PACE.holdMs, 1.2, 0)])).toEqual([]);
    expect(wobbles([key(0, 1.2), key(1000, 1.2, 0.06), key(1000 + CAMERA_PACE.holdMs - 1, 1.2, 0.06), key(2000 + CAMERA_PACE.holdMs, 1.2, 0)])).toHaveLength(1);
    expect(wobbles([key(0, 1), key(1000, 1, 0.02), key(2000, 1, 0)])).toEqual([]);
    expect(wobbles([key(0, 1), key(1000, 1, 0.06), key(2000, 1, 0.04)])).toEqual([]);
    // Render 4's SH076: a shake, snaps 160 ms apart.
    expect(wobbles([key(0, 1, 0, 0, 'snap'), key(360, 1.05, 0.023, 0, 'snap'), key(840, 1.05, -0.023, 0.01, 'snap'), key(1000, 1.05, 0.023, -0.006, 'snap'), key(1160, 1, 0, 0, 'snap')])).toEqual([]);
    // One snap and one smooth pan back is one.
    expect(wobbles([key(0, 1.2), key(500, 1.2, 0.06, 0, 'snap'), key(1500, 1.2, 0)])).toHaveLength(1);
    // Render 4's SH008: pushing in on a curve, the aim turning while the zoom goes on in.
    expect(wobbles([key(0, 1), key(1500, 1.15, 0.05, -0.034), key(3000, 1.3, 0.045, 0.02)])).toEqual([]);
  });

  it('the continuity check counts each, once', () => {
    const shot = (id: string, startMs: number, keys: StageCameraKey[]): ContinuityScene => ({ id, template: 'stage', startMs, endMs: startMs + 3200, params: scene([], keys) });
    const flags = continuityFlags([shot('S1', 0, SH094), shot('S2', 3200, SH094.slice(0, 3))]).filter((f) => f.kind === 'WOBBLE');
    expect(flags.map((f) => f.scene)).toEqual(['S1']);
    expect(flags[0]!.detail).toBe('WOBBLE S1: the camera pans right 6.6% of the frame by 1360 ms and straight back left 6.8% from 2193 ms, 833 ms between');
  });
});

describe('a cut within one place is joined without the camera panning straight back (KI-865)', () => {
  const opts: JoinOpts = { corner: null, maxHold: 60_000, motion: 'calm' };
  const MS = 4000;
  // The last shot pans right onto the judge and rests; the next opens back where it started, its clerk at the left,
  // whom the last shot's framing would cut off: so the last shot ends on the next one's opening framing.
  const a = scene([actor('j', 'judge', 0.5)], [key(0, 1.3, 0, 0.1), key(1400, 1.3, 0.06, 0.1)]);
  const b = scene([here(actor('j', 'judge', 0.5)), here(actor('c', 'clerk', 0.15))], [key(0, 1.3, 0, 0.1)]);
  const shotOf = (p: RenderStageParams) => ({ params: p, sceneMs: MS });

  it('its last move goes there instead, not a move there over its last moments and straight back', () => {
    const r = joinCut(shotOf(a), shotOf(b), opts)!;
    expect(r.a!.params.camera.keys).toEqual([key(0, 1.3, 0, 0.1), key(1400, 1.3, 0, 0.1)]);
    expect(r.a!.note).toBe("ends on the next shot's framing of this place: its last move goes there instead (KI-760)");
    expect(wobbles(r.a!.params.camera.keys)).toEqual([]);
  });

  it('where only the move straight back holds, it is still taken: better than a jump at the cut', () => {
    const backOnly = (side: 'a' | 'b', _: RenderStageParams, after: RenderStageParams) => side === 'a' && wobbles(after.camera.keys).length > 0;
    const r = joinCut(shotOf(a), shotOf(b), { ...opts, holds: backOnly })!;
    expect(wobbles(r.a!.params.camera.keys)).toHaveLength(1);
    expect(r.a!.note).toMatch(/^ends on the next shot's framing of this place: the camera moves there over its last \d+ ms \(KI-760\)$/);
  });
});
