import { NARRATOR_LAYOUT, NARRATOR_MODES, type PresenterPose, type RenderNarratorModes, type RenderNarratorWindow } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { FIGURE_BOX, NO_SQUASH, RIG_CHANGES } from './mascot-rig.ts';
import {
  ALL_POSES,
  ART_RIGHT_ROWS,
  artRightBelow,
  ASSUMED_CAPTION_BAND,
  clearOfBand,
  clearOfLabel,
  dropCurve,
  LABEL_FOOT_PX,
  MODE_ROOM,
  modeFrames,
  modeLimits,
  modeShares,
  offFrameDrop,
  PUNCH_SHAKE,
  punchAnchor,
  punchZoom,
  RISE_OVERSHOOT,
  riseCurve,
  standingBox,
  standingHeight,
  zoomedCanvas,
} from './narrator-modes.ts';
import { HEAD_REACH } from './narrator-motion.ts';
import { narratorBox, narratorWindowFrames } from './narrator-overlay.tsx';
import { LABEL_TAG } from './parts.tsx';

const W = 1920;
const H = 1080;
const FPS = 30;
/** Say What?'s corner (SW-031): 0.42 × 1.4, a tenth of his width past the left edge, 0.18 of his height below. */
const SAY_WHAT = { height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } };
const corner = narratorBox(SAY_WHAT, W, H);
const face = (b: { left: number; unit: number }) => b.left + HEAD_REACH.x0 * b.unit;

const win = (fromMs: number, toMs: number): RenderNarratorWindow => ({ fromMs, toMs, halo: false, enter: 'cut', exit: 'cut' });
const framesOf = (modes: RenderNarratorModes, windows: RenderNarratorWindow[], durationMs: number, poses?: PresenterPose[]) =>
  modeFrames({
    modes,
    windows: narratorWindowFrames(windows, FPS),
    corner,
    width: W,
    height: H,
    fps: FPS,
    frames: Math.round((durationMs * FPS) / 1000),
    ...(poses ? { posesIn: () => poses } : {}),
  });

describe('his size in a mode is set by the captions band (NARR-2)', () => {
  it('measures every pose of the master on the same rows', () => {
    for (const pose of ALL_POSES) expect(ART_RIGHT_ROWS[pose]).toHaveLength(28);
  });

  it('stands as tall as keeps his widest pose out of the band, and no taller', () => {
    const cases: [PresenterPose[], number][] = [
      [ALL_POSES, 0.76],
      [['front'], 0.83],
      [['front', 'presenting'], 0.83],
      // The band would allow 0.86 here; his head under the honesty label holds him to 0.84.
      [['shocked'], 0.84],
    ];
    for (const [poses, want] of cases) {
      const h = standingHeight(0.86, W, H, poses);
      expect(h).toBeCloseTo(want, 3);
      const box = standingBox(h, W, H);
      expect(clearOfBand(box, W, H, poses) && clearOfLabel(box, W, H)).toBe(true);
      const up = standingBox(h + 0.005, W, H);
      if (h < 0.86) expect(clearOfBand(up, W, H, poses) && clearOfLabel(up, W, H)).toBe(false);
    }
    expect(clearOfBand(standingBox(0.86, W, H), W, H, ['shocked'])).toBe(true);
    expect(clearOfLabel(standingBox(0.86, W, H), W, H)).toBe(false);
  });

  it("reads the honesty label's foot from the label tag's own numbers", () => {
    expect(LABEL_FOOT_PX).toBeCloseTo(46 + 2 * LABEL_TAG.padY + LABEL_TAG.fontSize * 1.15, 9);
    expect(clearOfLabel(corner, W, H)).toBe(true);
  });

  it('stands on the presenter floor with his face inside the frame', () => {
    const b = standingBox(0.83, W, H);
    expect(b.top + FIGURE_BOX.y1 * b.unit).toBeCloseTo(NARRATOR_LAYOUT.soles * H, 6);
    expect(face(b)).toBeCloseTo(MODE_ROOM.face * W, 6);
    expect((FIGURE_BOX.y1 - FIGURE_BOX.y0) * b.unit).toBeCloseTo(0.83 * H, 6);
  });

  it('falls back to the least height when no size clears the band', () => {
    const everywhere = { x0: 0, x1: 1, y0: 0, y1: 1 };
    expect(standingHeight(0.86, W, H, ALL_POSES, everywhere)).toBe(NARRATOR_MODES.height.min);
  });

  it('punches in toward his corner as far as keeps his face in and his art out of the band', () => {
    expect(punchZoom(1.5, corner, W, H, ['shocked'])).toBeCloseTo(1.28, 2);
    expect(punchZoom(1.5, corner, W, H, ALL_POSES)).toBeCloseTo(1.15, 2);
    for (const z of [1.1, 1.28, 1.4]) {
      const a = punchAnchor(corner, z, W, H);
      expect(a.y).toBe(H);
      expect(face(zoomedCanvas(corner, z, a.x, a.y))).toBeCloseTo(MODE_ROOM.face * W, 6);
    }
    const z = punchZoom(1.5, corner, W, H, ['shocked']);
    const a = punchAnchor(corner, z, W, H);
    expect(clearOfBand(zoomedCanvas(corner, z, a.x, a.y), W, H, ['shocked'])).toBe(true);
    expect(punchZoom(1.5, corner, W, H, ALL_POSES, { x0: 0, x1: 1, y0: 0, y1: 1 })).toBe(1);
  });

  it('reads his art only in the rows below a line', () => {
    expect(artRightBelow(corner, H * 2)).toBe(-Infinity);
    expect(artRightBelow(corner, 0)).toBeGreaterThan(artRightBelow(corner, ASSUMED_CAPTION_BAND.y0 * H) - 1);
  });
});

describe('his moves between modes are cuts, squashes, rises and drops: never a fade (SW-034)', () => {
  it('rises from the frame foot with an overshoot, and his corner settles more gently than a pop', () => {
    const pop = riseCurve();
    const back = riseCurve(undefined, RISE_OVERSHOOT.corner);
    expect(pop).toHaveLength(NARRATOR_MODES.riseFrames);
    expect(pop.at(-1)).toBeCloseTo(0, 9);
    expect(back.at(-1)).toBeCloseTo(0, 9);
    expect(pop[0]).toBeGreaterThan(0.4);
    expect(Math.min(...pop)).toBeLessThan(-0.05);
    expect(Math.min(...back)).toBeGreaterThan(-0.03);
    // His corner's overshoot lifts him by a few px only: his shoes stay below the frame foot (SW-031's bleed).
    expect(-Math.min(...back) * offFrameDrop(corner, H)).toBeLessThan(15);
  });

  it('drops out of the frame with an ease in', () => {
    const d = dropCurve();
    expect(d).toHaveLength(NARRATOR_MODES.dropFrames);
    expect(d.at(-1)).toBe(1);
    for (let k = 1; k < d.length; k++) expect(d[k]!).toBeGreaterThan(d[k - 1]!);
    // Dropped by offFrameDrop, his antennae (and the halo) are under the frame foot.
    expect(corner.top + offFrameDrop(corner, H) + FIGURE_BOX.y0 * corner.unit).toBeGreaterThan(H);
  });

  it('steps in to a presenter beat on a squash, cut at its low point; a cut edge has no squash', () => {
    const P = RIG_CHANGES.pose;
    const f = framesOf(
      {
        moments: [
          { fromMs: 2000, toMs: 5000, kind: 'presenter', height: 0.83, enter: 'squash', exit: 'cut' },
          { fromMs: 8000, toMs: 10_000, kind: 'presenter', height: 0.83 },
        ],
      },
      [win(0, 12_000)],
      12_000,
      ['front', 'presenting'],
    );
    const from = 60;
    expect(f[from - 1]!.kind).toBe('corner');
    expect(f[from]!.kind).toBe('presenter');
    expect(f[from]!.box).toEqual(standingBox(0.83, W, H));
    P.dip.forEach((_, k) => {
      expect(f[from - P.lead + k]!.squash).not.toEqual(NO_SQUASH);
      expect(f[from - P.lead + k]!.eyes).toBe(P.eyes[k]);
    });
    expect(f[from - P.lead - 1]!.squash).toEqual(NO_SQUASH);
    // The cut exit and the cut beat: no squash about them.
    for (let k = 140; k < 160; k++) expect(f[k]!.squash).toEqual(NO_SQUASH);
    for (let k = 230; k < 310; k++) expect(f[k]!.squash).toEqual(NO_SQUASH);
    expect(f[150]!.kind).toBe('corner');
    expect(f[240]!.kind).toBe('presenter');
    expect(f[300]!.kind).toBe('corner');
  });

  it('punches the frame in on a cut with a small shake, his own canvas unchanged', () => {
    const f = framesOf({ moments: [{ fromMs: 1000, toMs: 2000, kind: 'punch', zoom: 1.4 }] }, [win(0, 4000)], 4000, ['shocked']);
    expect(f[29]!.zoom).toBeUndefined();
    PUNCH_SHAKE.forEach((s, k) => expect(f[30 + k]!.zoom!.dy).toBeCloseTo(s * H, 6));
    expect(f[40]!.zoom!.dy).toBe(0);
    expect(f[40]!.zoom!.z).toBeCloseTo(1.28, 2);
    expect(f[40]!.box).toBe(corner);
    expect(f[60]!.zoom).toBeUndefined();
  });

  it('pops up big from the frame foot, drops out, and his corner rises back', () => {
    const f = framesOf({ moments: [{ fromMs: 1000, toMs: 2500, kind: 'pop', height: 0.86 }] }, [win(0, 5000)], 5000, ['shocked']);
    const R = NARRATOR_MODES.riseFrames;
    const D = NARRATOR_MODES.dropFrames;
    const box = f[30]!.box;
    // The corner's anticipation: the dip's first frames, eyes closing.
    expect(f[30 - RIG_CHANGES.pose.lead]!.squash).not.toEqual(NO_SQUASH);
    expect(f[30]!.kind).toBe('pop');
    expect(f[30]!.dy).toBeCloseTo(riseCurve()[0]! * offFrameDrop(box, H), 6);
    expect(f[30 + R]!.dy).toBe(0);
    expect(f[75 - 1]!.dy).toBeCloseTo(offFrameDrop(box, H), 6);
    expect(f[75 - D]!.dy).toBeGreaterThan(0);
    expect(f[75]!.kind).toBe('corner');
    expect(f[75]!.dy).toBeCloseTo(riseCurve(undefined, RISE_OVERSHOOT.corner)[0]! * offFrameDrop(corner, H), 6);
    expect(f[75 + R]!.dy).toBe(0);
  });

  it("with returns 'pop' rises into a window after an away and drops out before one; none at the video's ends", () => {
    const windows = [win(0, 3000), win(5000, 8000)];
    const f = framesOf({ moments: [], returns: 'pop' }, windows, 10_000);
    expect(f[0]!.dy).toBe(0);
    expect(f[89]!.dy).toBeCloseTo(offFrameDrop(corner, H), 6);
    expect(f[150]!.dy).toBeGreaterThan(0);
    expect(f[150 + NARRATOR_MODES.riseFrames]!.dy).toBe(0);
    expect(f[239]!.dy).toBeCloseTo(offFrameDrop(corner, H), 6);
    const plain = framesOf({ moments: [] }, windows, 10_000);
    expect(plain.every((m) => m.dy === 0 && m.kind === 'corner')).toBe(true);
  });
});

describe('the rhythm measure', () => {
  it('counts each frame once: in its mode inside a window, away outside', () => {
    const windows = [win(0, 3000), win(5000, 10_000)];
    const f = framesOf(
      { moments: [{ fromMs: 0, toMs: 2000, kind: 'presenter', height: 0.83 }, { fromMs: 6000, toMs: 7000, kind: 'punch', zoom: 1.2 }] },
      windows,
      10_000,
    );
    const s = modeShares(f, narratorWindowFrames(windows, FPS));
    expect(s.presenter).toBeCloseTo(0.2, 6);
    expect(s.punch).toBeCloseTo(0.1, 6);
    expect(s.away).toBeCloseTo(0.2, 6);
    expect(s.corner).toBeCloseTo(0.5, 6);
    expect(s.pop).toBe(0);
  });

  it("scales his living motion's bounds with his size", () => {
    const limits = { up: 2, down: 3, half: 4, bobPx: 5, settlePx: 6, lean: 1 } as unknown as Parameters<typeof modeLimits>[0];
    expect(modeLimits(limits, corner, corner)).toBe(limits);
    const big = standingBox(0.83, W, H);
    const k = big.unit / corner.unit;
    expect(modeLimits(limits, corner, big).bobPx).toBeCloseTo(5 * k, 9);
  });
});
