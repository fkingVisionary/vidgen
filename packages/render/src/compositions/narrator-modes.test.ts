import { CaptionLook, captionBlock, NARRATOR_LAYOUT, NARRATOR_MODES, NARRATOR_PLACES, narratorZone, type PresenterPose, type RenderNarratorModes, type RenderNarratorWindow, type RenderScene } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { FIGURE_BOX, NO_SQUASH, RIG_CHANGES } from './mascot-rig.ts';
import {
  ALL_POSES,
  ART_RIGHT_ROWS,
  artRightBelow,
  DEFAULT_CAPTION_BAND,
  captionBandFor,
  captionBandOf,
  clearOfBand,
  clearOfLabel,
  dropCurve,
  easeOutCurve,
  furthestFaceX,
  LABEL_FOOT_PX,
  lerpCanvas,
  MODE_ROOM,
  modeFrames,
  modeLimits,
  MOVES,
  modeShares,
  momentFrames,
  momentMoves,
  moveStyle,
  narratorBox,
  narratorWindowFrames,
  offFrameDrop,
  offFrameLeft,
  PEEK_PLACE,
  placedCorner,
  placedCorners,
  placeLean,
  posesOver,
  PUNCH_SHAKE,
  punchAnchor,
  punchStyle,
  punchZoom,
  RISE_OVERSHOOT,
  riseCurve,
  sceneLabelOf,
  solesOf,
  standingBox,
  standingHeight,
  withoutLabel,
  zoomedCanvas,
} from './narrator-modes.ts';
import { artReach, HEAD_REACH } from './narrator-motion.ts';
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

describe('his size in a mode is set by the captions band (SW-042)', () => {
  it('measures every pose of the master on the same rows', () => {
    for (const pose of ALL_POSES) expect(ART_RIGHT_ROWS[pose]).toHaveLength(28);
  });

  it('stands as tall as keeps his widest pose out of the band, and no taller', () => {
    const cases: [PresenterPose[], number][] = [
      [ALL_POSES, 0.76],
      [['front'], 0.83],
      // The presenting and shocked poses hold their hands out at the band's top.
      [['front', 'presenting'], 0.805],
      [['shocked'], 0.77],
      [['reading_question'], 0.76],
    ];
    for (const [poses, want] of cases) {
      const h = standingHeight(0.86, W, H, poses);
      expect(h).toBeCloseTo(want, 3);
      const box = standingBox(h, W, H);
      expect(clearOfBand(box, W, H, poses) && clearOfLabel(box, W, H)).toBe(true);
      const up = standingBox(h + 0.005, W, H);
      if (h < 0.86) expect(clearOfBand(up, W, H, poses) && clearOfLabel(up, W, H)).toBe(false);
    }
    // Larger, his hands rise above the band's top: the band would allow 0.86, but his head under the honesty label would not.
    expect(clearOfBand(standingBox(0.86, W, H), W, H, ['shocked'])).toBe(true);
    expect(clearOfLabel(standingBox(0.86, W, H), W, H)).toBe(false);
    expect(clearOfLabel(standingBox(0.84, W, H), W, H)).toBe(true);
  });

  it("keeps clear of the band the planner measured, else the caption look's block, else the default band (captionBandFor, captionBandOf)", () => {
    // A two-line look with its last baseline at 0.89 (as Say What?'s): its block reaches higher than the default band.
    const look = CaptionLook.parse({ font: 'Montserrat ExtraBold', size: 0.086, lineHeight: 1.12, outline: 0.09, shadow: 0.07, colours: { text: '#FFFFFF', spoken: '#FFD700', outline: '#0B0B0E', shadow: '#0B0B0E' }, maxLines: 2, lineChars: 17, band: { x0: 0.25, x1: 0.75, baseline: 0.89 } });
    const block = captionBlock(look);
    expect(block.y0).toBeLessThan(DEFAULT_CAPTION_BAND.y0);
    expect(DEFAULT_CAPTION_BAND).toEqual({ x0: 0.25, x1: 0.75, y0: 0.726, y1: 0.925 });
    expect(captionBandFor(undefined)).toBe(DEFAULT_CAPTION_BAND);
    expect(captionBandFor(look)).toEqual(block);
    expect(captionBandOf({})).toBe(DEFAULT_CAPTION_BAND);
    expect(captionBandOf({ captions: { look } })).toEqual(block);
    const planned = { x0: 0.25, x1: 0.75, y0: 0.7, y1: 0.93 };
    expect(captionBandOf({ captions: { look }, narrator: { modes: { band: planned } } })).toBe(planned);
    expect(captionBandOf({ narrator: { modes: { band: planned } } })).toBe(planned);
  });

  it('stands a little further right only where his size allows it, and peeks leaning in from the left edge', () => {
    // At the band's limit there is no room to move right; a smaller figure has some.
    expect(furthestFaceX(0.83, W, H, ['front'])).toBeCloseTo(MODE_ROOM.face, 6);
    expect(furthestFaceX(0.75, W, H, ['front'])).toBeGreaterThan(0.02);
    const h = standingHeight(0.7, W, H, ALL_POSES, DEFAULT_CAPTION_BAND, PEEK_PLACE);
    expect(h).toBeCloseTo(0.68, 3);
    const peek = standingBox(h, W, H, PEEK_PLACE);
    // His soles below the frame's foot; his face on screen after the lean (the head's foot moves least).
    expect(solesOf(peek).y).toBeGreaterThan(H);
    const lean = placeLean(peek, PEEK_PLACE)!;
    const headFoot = peek.top + HEAD_REACH.y1 * peek.unit;
    const faceAfter = face(peek) + (lean.pivotY - headFoot) * Math.sin((PEEK_PLACE.lean * Math.PI) / 180);
    expect(faceAfter).toBeCloseTo(PEEK_PLACE.faceX * W, 6);
    // Part of his casing is past the frame's left edge.
    expect(peek.left + FIGURE_BOX.x0 * peek.unit).toBeLessThan(0);
    expect(clearOfBand(peek, W, H, ALL_POSES, DEFAULT_CAPTION_BAND, lean)).toBe(true);
    // The same box without counting the lean would be judged wrongly: the lean moves his rows right.
    expect(artRightBelow(peek, DEFAULT_CAPTION_BAND.y0 * H, ALL_POSES, lean)).toBeGreaterThan(artRightBelow(peek, DEFAULT_CAPTION_BAND.y0 * H, ALL_POSES));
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
    expect(artRightBelow(corner, 0)).toBeGreaterThan(artRightBelow(corner, DEFAULT_CAPTION_BAND.y0 * H) - 1);
  });
});

describe('his moves between modes are rises, drops, slides and springs: never a fade (SW-042)', () => {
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

  it('springs from his corner to a presenter beat and back on screen, stretching on the way and settling with a squash', () => {
    const f = framesOf({ moments: [{ fromMs: 2000, toMs: 5000, kind: 'presenter', height: 0.83 }, { fromMs: 8000, toMs: 10_000, kind: 'presenter', height: 0.83, enter: 'cut', exit: 'cut' }] }, [win(0, 12_000)], 12_000, ['front']);
    const big = standingBox(0.83, W, H);
    const n = MOVES.springFrames;
    expect(f[59]!.box).toBe(corner);
    // On the way: between the two sizes and places, growing every frame, stretched then squashed.
    for (let k = 0; k < n - 1; k++) {
      expect(f[60 + k]!.kind).toBe('presenter');
      expect(f[60 + k]!.box.unit).toBeGreaterThan(corner.unit);
      expect(f[60 + k]!.box.unit).toBeLessThan(big.unit);
      expect(f[61 + k]!.box.unit).toBeGreaterThan(f[60 + k]!.box.unit);
    }
    expect(f[60 + n - 1]!.box).toEqual(big);
    expect(f[62]!.squash.y).toBeGreaterThan(1);
    expect(f[60 + n - 2]!.squash.y).toBeLessThan(1);
    expect(f[60 + n]!.squash).toEqual(NO_SQUASH);
    // And back to his corner over the beat's last frames.
    expect(f[150 - 1]!.box).toEqual(corner);
    expect(f[150 - n]!.box.unit).toBeLessThan(big.unit);
    expect(f[150]!.kind).toBe('corner');
    // A cut edge: the new size at once, no squash about it.
    for (let k = 230; k < 310; k++) expect(f[k]!.squash).toEqual(NO_SQUASH);
    expect(f[240]!.box).toEqual(big);
    expect(f[300]!.box).toBe(corner);
  });

  it('keeps his art out of the band on the way between two sizes, in the pose each frame shows (KI-799)', () => {
    // A hand held out is low in his corner and high where he stands large: on a straight way between the two it passes
    // the corner of a caption look's band (higher than the default one).
    const look = CaptionLook.parse({ font: 'Montserrat ExtraBold', size: 0.086, lineHeight: 1.12, outline: 0.09, shadow: 0.07, colours: { text: '#FFFFFF', spoken: '#FFD700', outline: '#0B0B0E', shadow: '#0B0B0E' }, maxLines: 2, lineChars: 17, band: { x0: 0.25, x1: 0.75, baseline: 0.89 } });
    const band = captionBlock(look);
    const poses: PresenterPose[] = ['presenting'];
    const modes: RenderNarratorModes = { moments: [{ fromMs: 2000, toMs: 5000, kind: 'presenter', height: 0.83 }] };
    const f = modeFrames({ modes, windows: narratorWindowFrames([win(0, 8000)], FPS), corner, width: W, height: H, fps: FPS, frames: 240, band, posesIn: () => poses });
    const big = standingBox(standingHeight(0.83, W, H, poses, band), W, H);
    const n = MOVES.springFrames;
    const way = easeOutCurve(n).map((e) => lerpCanvas(corner, big, e));
    // Both ends keep out of it; the straight way between them does not.
    expect(clearOfBand(corner, W, H, poses, band) && clearOfBand(big, W, H, poses, band)).toBe(true);
    const crossing = way.filter((box) => !clearOfBand(box, W, H, poses, band)).length;
    expect(crossing).toBeGreaterThan(0);
    for (let k = 60; k < 150; k++) expect(clearOfBand(f[k]!.box, W, H, poses, band), `frame ${k}`).toBe(true);
    // Only the frames that would cross are moved, a little to the left; the rest go the straight way.
    let moved = 0;
    way.forEach((box, k) => {
      const got = f[60 + k]!.box;
      expect({ ...got, left: 0 }).toEqual({ ...box, left: 0 });
      if (got.left !== box.left) {
        moved++;
        expect(box.left - got.left).toBeGreaterThan(0);
        expect(box.left - got.left).toBeLessThan(0.01 * W);
      }
    });
    expect(moved).toBe(crossing);
    expect(f[60 + n - 1]!.box).toEqual(big);
    expect(f[150 - 1]!.box).toEqual(corner);
    // A pose that keeps its hands in goes the straight way on every frame.
    const g = modeFrames({ modes, windows: narratorWindowFrames([win(0, 8000)], FPS), corner, width: W, height: H, fps: FPS, frames: 240, band, posesIn: () => ['front'] });
    const tall = standingBox(standingHeight(0.83, W, H, ['front'], band), W, H);
    easeOutCurve(n).forEach((e, k) => expect(g[60 + k]!.box).toEqual(lerpCanvas(corner, tall, e)));
  });

  it('rises to a presenter beat at a window start more slowly than a pop-up, settling gently', () => {
    const f = framesOf({ moments: [{ fromMs: 0, toMs: 3000, kind: 'presenter', height: 0.83, enter: 'rise' }] }, [win(0, 6000)], 6000, ['front']);
    const box = standingBox(0.83, W, H);
    const n = MOVES.riseFrames;
    expect(f[0]!.dy).toBeCloseTo(riseCurve(n, RISE_OVERSHOOT.rise)[0]! * offFrameDrop(box, H), 6);
    expect(f[n - 1]!.dy).toBeCloseTo(0, 6);
    // Halfway through a pop-up's length he is still well below his place.
    expect(f[3]!.dy).toBeGreaterThan(riseCurve()[3]! * offFrameDrop(box, H));
    // Stretched while he shoots up.
    expect(f[0]!.squash.y).toBeGreaterThan(1);
  });

  it('slides into his corner at a window start and out of it at a window end, leaning against the move', () => {
    const f = framesOf({ moments: [{ fromMs: 3000, toMs: 4500, kind: 'corner', enter: 'slide-in' }, { fromMs: 6000, toMs: 8000, kind: 'corner', exit: 'slide-out' }], returns: 'pop' }, [win(0, 2000), win(3000, 8000)], 10_000);
    const off = offFrameLeft(corner);
    // In: from past the left edge, leaning back, then a small swing past upright.
    expect(f[90]!.dx).toBeLessThan(-0.5 * off);
    expect(f[90]!.deg).toBeLessThan(0);
    expect(f[90 + MOVES.slideFrames - 1]!.dx).toBeCloseTo(0, 6);
    expect(f[90 + MOVES.slideFrames]!.deg).toBeGreaterThan(0);
    // The return's rise is not drawn over it.
    expect(f[90]!.dy).toBe(0);
    // Out: easing in past the left edge; no drop.
    expect(f[239]!.dx).toBeCloseTo(-off, 6);
    expect(f[239]!.dy).toBe(0);
    expect(f[239 - MOVES.slideOutFrames]!.dx).toBe(0);
    // The first window (no moment at its edges) still drops out by the return.
    expect(f[59]!.dy).toBeCloseTo(offFrameDrop(corner, H), 6);
  });

  it('peeks in from behind the left edge from his corner, holds the lean, and slides back out, his corner sliding back', () => {
    const f = framesOf({ moments: [{ fromMs: 2000, toMs: 4000, kind: 'peek', height: 0.66 }] }, [win(0, 8000)], 8000, ['front']);
    const out = MOVES.slideOutFrames;
    // His corner slides out of the way first.
    expect(f[60 - 1]!.kind).toBe('corner');
    expect(f[60 - 1]!.dx).toBeCloseTo(-offFrameLeft(corner), 6);
    expect(f[60 - out - 1]!.dx).toBe(0);
    // Then the peek comes in, leaning to PEEK_PLACE.lean about his soles.
    expect(f[60]!.kind).toBe('peek');
    expect(f[60]!.dx).toBeLessThan(0);
    expect(f[90]!.deg).toBeCloseTo(PEEK_PLACE.lean, 6);
    expect(f[90]!.dx).toBe(0);
    expect(f[90]!.pivotY).toBeNull();
    // Out past the left edge; his corner slides back in.
    expect(f[119]!.dx).toBeCloseTo(-offFrameLeft(f[119]!.box), 6);
    expect(f[120]!.kind).toBe('corner');
    expect(f[120]!.dx).toBeLessThan(0);
    expect(f[120 + MOVES.slideFrames - 1]!.dx).toBeCloseTo(0, 6);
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
    const f = framesOf({ moments: [{ fromMs: 1000, toMs: 2500, kind: 'pop', height: 0.84 }] }, [win(0, 5000)], 5000, ['front']);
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
    // His size: the front pose stands 0.83 in the band (B's 0.84 asked).
    expect((FIGURE_BOX.y1 - FIGURE_BOX.y0) * box.unit).toBeCloseTo(0.83 * H, 6);
  });

  it('ducks out of a pop: a squash, then a quicker drop', () => {
    const f = framesOf({ moments: [{ fromMs: 1000, toMs: 2500, kind: 'pop', height: 0.84, exit: 'duck' }] }, [win(0, 5000)], 5000, ['front']);
    const n = NARRATOR_MODES.dropFrames - 1;
    const box = f[40]!.box;
    expect(f[75 - 1]!.dy).toBeCloseTo(offFrameDrop(box, H), 6);
    expect(f[75 - n - 1]!.squash.y).toBeLessThan(1);
    expect(f[75 - n - 1]!.dy).toBe(0);
    expect(f[75]!.kind).toBe('corner');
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

describe('his corner shot by shot (narrator.places, KI-743)', () => {
  it('moves his corner right and down by its shares, his size unchanged, and never past his reserved corner', () => {
    const p = placedCorner(corner, { x: 0.01, y: 0.03 }, SAY_WHAT, W, H);
    expect(p.left - corner.left).toBeCloseTo(0.01 * W, 6);
    expect(p.top - corner.top).toBeCloseTo(0.03 * H, 6);
    expect([p.unit, p.width, p.height]).toEqual([corner.unit, corner.width, corner.height]);
    expect(placedCorner(corner, { x: 0, y: 0 }, SAY_WHAT, W, H)).toBe(corner);
    // As far right and up as the bounds go, his art's whole reach (the halo's room too) stays in his reserved corner.
    const zone = narratorZone(SAY_WHAT, W / H).reserved;
    const far = placedCorner(corner, { x: NARRATOR_PLACES.x.max, y: NARRATOR_PLACES.y.min }, SAY_WHAT, W, H);
    expect(far.left - corner.left).toBeCloseTo(NARRATOR_PLACES.x.max * W, 6);
    expect(far.top - corner.top).toBeCloseTo(NARRATOR_PLACES.y.min * H, 6);
    expect(artReach(far, true).x1).toBeLessThanOrEqual(zone.x1 * W + 1e-6);
    expect(artReach(far, true).y0).toBeGreaterThanOrEqual(zone.y0 * H - 1e-6);
    // A corner with less room holds the move to the room it has.
    const tight = narratorBox(0.42, W, H);
    const held = placedCorner(tight, { x: NARRATOR_PLACES.x.max, y: NARRATOR_PLACES.y.min }, 0.42, W, H);
    const tz = narratorZone(0.42, W / H).reserved;
    expect(artReach(held, true).x1).toBeLessThanOrEqual(Math.max(tz.x1 * W, artReach(tight, true).x1) + 1e-6);
    expect(artReach(held, true).y0).toBeGreaterThanOrEqual(Math.min(tz.y0 * H, artReach(tight, true).y0) - 1e-6);
  });

  it("gives each frame the corner of the place it falls in, one canvas per place; none without places", () => {
    const cs = placedCorners(corner, [{ fromMs: 1000, x: 0, y: 0.02 }, { fromMs: 2000, x: 0.008, y: 0 }], SAY_WHAT, W, H, FPS, 90)!;
    expect(cs).toHaveLength(90);
    expect(cs[29]).toBe(corner);
    expect(cs[30]).toBe(cs[59]);
    expect(cs[30]!.top - corner.top).toBeCloseTo(0.02 * H, 6);
    expect(cs[60]).toBe(cs[89]);
    expect(cs[60]!.left - corner.left).toBeCloseTo(0.008 * W, 6);
    expect(cs[60]!.top).toBe(corner.top);
    expect(placedCorners(corner, undefined, SAY_WHAT, W, H, FPS, 90)).toBeNull();
    expect(placedCorners(corner, [], SAY_WHAT, W, H, FPS, 90)).toBeNull();
  });

  it('draws his corner and a corner moment in the placed corner, a presenter beat in its own place, and springs back to the placed corner', () => {
    const corners = placedCorners(corner, [{ fromMs: 0, x: 0, y: 0.03 }, { fromMs: 9000, x: 0.006, y: 0 }], SAY_WHAT, W, H, FPS, 360);
    const modes: RenderNarratorModes = { moments: [{ fromMs: 2000, toMs: 5000, kind: 'presenter', height: 0.83 }, { fromMs: 6000, toMs: 7000, kind: 'corner', actions: [{ fromMs: 6000, toMs: 6600, kind: 'hop' }] }] };
    const f = modeFrames({ modes, windows: narratorWindowFrames([win(0, 12_000)], FPS), corner, corners, width: W, height: H, fps: FPS, frames: 360, posesIn: () => ['front'] });
    const low = corners![0]!;
    expect(f[10]!.box).toBe(low);
    expect(f[100]!.box).toEqual(standingBox(0.83, W, H));
    // the spring back ends on the placed corner, not his own
    expect(f[149]!.box).toEqual(low);
    expect(f[150]!.box).toBe(low);
    expect(f[190]!.box).toBe(low);
    expect(f[190]!.kind).toBe('corner');
    // the next place from its cut on
    expect(f[269]!.box).toBe(low);
    expect(f[270]!.box).toBe(corners![270]);
    expect(f[270]!.box.left - corner.left).toBeCloseTo(0.006 * W, 6);
    // without places, as before
    const g = modeFrames({ modes, windows: narratorWindowFrames([win(0, 12_000)], FPS), corner, width: W, height: H, fps: FPS, frames: 360, posesIn: () => ['front'] });
    expect(g[10]!.box).toBe(corner);
    expect(g[149]!.box).toEqual(corner);
  });
});

describe('his actions in place: the scene behind him still (SW-042)', () => {
  const acting = (kind: 'look' | 'point' | 'lean-in' | 'hop' | 'shrug' | 'bob', momentKind: 'corner' | 'presenter' = 'corner') =>
    framesOf({ moments: [{ fromMs: 2000, toMs: 6000, kind: momentKind, ...(momentKind === 'presenter' ? { height: 0.83, enter: 'cut', exit: 'cut' } : {}), actions: [{ fromMs: 3000, toMs: 4500, kind, ...(kind === 'look' || kind === 'point' ? { toward: { x: 0.6, y: 0.4 } } : {}) }] }] }, [win(0, 8000)], 8000, ['front']);

  it('leans toward what he looks at or points to about his waist (the band top), easing in and out', () => {
    for (const [kind, deg] of [['look', MOVES.lookDeg], ['point', MOVES.pointDeg], ['lean-in', MOVES.leanInDeg]] as const) {
      const f = acting(kind, 'presenter');
      expect(f[89]!.deg).toBe(0);
      expect(f[90]!.deg).toBeGreaterThan(0);
      expect(f[110]!.deg).toBeCloseTo(deg, 6);
      expect(f[110]!.pivotY).toBeCloseTo(DEFAULT_CAPTION_BAND.y0 * H, 6);
      expect(f[134]!.deg).toBeLessThan(deg);
      expect(f[135]!.deg).toBe(0);
    }
    // In his corner, smaller.
    expect(acting('look')[110]!.deg).toBeCloseTo(MOVES.lookDeg * MOVES.cornerLean, 6);
    // A lean-in sinks him a little too.
    expect(acting('lean-in', 'presenter')[110]!.dy).toBeGreaterThan(0);
  });

  it('hops up with a squash before and after, shrugs twice, and bobs down and back', () => {
    const hop = acting('hop');
    expect(hop[90]!.squash.y).toBeLessThan(1);
    expect(Math.min(...hop.slice(90, 110).map((m) => m.dy))).toBeLessThan(-0.04 * (FIGURE_BOX.y1 - FIGURE_BOX.y0) * corner.unit);
    expect(hop[120]!.dy).toBe(0);
    const shrug = acting('shrug');
    expect(Math.min(...shrug.slice(90, 106).map((m) => m.dy))).toBeLessThan(0);
    expect(shrug[110]!.dy).toBe(0);
    const bob = acting('bob');
    expect(Math.max(...bob.slice(90, 104).map((m) => m.dy))).toBeGreaterThan(0);
    expect(Math.min(...bob.slice(90, 104).map((m) => m.dy))).toBeLessThan(0);
  });

  it('draws a move as a shift and a lean of the figure only; a punch alone scales the frame', () => {
    const f = acting('look', 'presenter');
    expect(moveStyle(f[10]!)).toBeUndefined();
    expect(moveStyle(f[110]!)!.transform).toContain('rotate(');
    expect(moveStyle(f[110]!)!.transformOrigin).toContain(`${(DEFAULT_CAPTION_BAND.y0 * H).toFixed(2)}px`);
    expect(punchStyle(f[110]!)).toBeUndefined();
  });

  it("reads the poses over a moment from his track, and lifts a scene's label out of a punch", () => {
    const beats = [{ from: 0, pose: 'front' as const }, { from: 30, pose: 'shocked' as const }, { from: 60, pose: 'front' as const }];
    expect(posesOver(beats, 0, 30)).toEqual(['front']);
    expect(posesOver(beats, 20, 40).sort()).toEqual(['front', 'shocked']);
    const scene = { id: 's', startMs: 0, endMs: 1000, template: 'stage', params: { label: 'Illustration', labelStyle: 'tag', actors: [] } } as unknown as RenderScene;
    expect(sceneLabelOf(scene)).toEqual({ text: 'Illustration', tag: true });
    expect(sceneLabelOf(withoutLabel(scene))).toBeNull();
    expect((withoutLabel(scene).params as { actors: unknown[] }).actors).toEqual([]);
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
    expect(s.peek).toBe(0);
  });

  it("scales his living motion's bounds with his size", () => {
    const limits = { up: 2, down: 3, half: 4, bobPx: 5, settlePx: 6, lean: 1 } as unknown as Parameters<typeof modeLimits>[0];
    expect(modeLimits(limits, corner, corner)).toBe(limits);
    const big = standingBox(0.83, W, H);
    const k = big.unit / corner.unit;
    expect(modeLimits(limits, corner, big).bobPx).toBeCloseTo(5 * k, 9);
  });
});

describe('his moves, span by span (KI-852: the planner keeps each clear of a cut)', () => {
  const kinds: [RenderNarratorModes['moments'][number], string][] = [
    [{ fromMs: 4000, toMs: 6000, kind: 'pop', height: 0.84 }, 'a pop-up and its drop'],
    [{ fromMs: 4000, toMs: 6000, kind: 'pop', height: 0.84, exit: 'duck' }, 'a pop-up and its duck'],
    [{ fromMs: 4000, toMs: 8000, kind: 'peek', height: 0.62, faceX: 0.004 }, 'a peek and its slide out'],
    [{ fromMs: 4000, toMs: 8000, kind: 'presenter', height: 0.83 }, 'a presenter beat sprung in and out'],
    [{ fromMs: 4000, toMs: 8000, kind: 'presenter', height: 0.83, enter: 'rise', exit: 'drop' }, 'a presenter beat risen in and dropped out'],
    [{ fromMs: 4000, toMs: 8000, kind: 'presenter', height: 0.83, enter: 'slide-in', exit: 'slide-out' }, 'a presenter beat slid in and out'],
    [{ fromMs: 4000, toMs: 5000, kind: 'punch', zoom: 1.2 }, 'a punch'],
  ];
  const rest = (m: ReturnType<typeof momentFrames>[number] | undefined) => ({ box: m && m.kind !== 'corner' && m.kind !== 'punch' ? m.box : corner, deg: m?.lean ?? 0 });
  const same = (x: number, y: number) => Math.abs(x - y) < 1e-9;
  for (const [moment, name] of kinds) {
    for (const edge of ['in a window', 'at its edges'] as const) {
      it(`${name} ${edge}: he moves on no frame outside its spans, and in each`, () => {
        const windows = edge === 'in a window' ? [win(0, 12000)] : [win(moment.fromMs, moment.toMs)];
        const modes: RenderNarratorModes = { moments: [moment] };
        const input = { modes, windows: narratorWindowFrames(windows, FPS), corner, width: W, height: H, fps: FPS, frames: 360 };
        const frames = modeFrames(input);
        const [m] = momentFrames(input);
        const spans = momentMoves(m!, FPS);
        const inSpan = (f: number) => spans.some(([a, b]) => f >= a && f < b);
        const moved = frames.map((x, f) => {
          const r = rest(f >= m!.from && f < m!.to ? m : undefined);
          const box = x.box;
          return !(x.dx === 0 && x.dy === 0 && x.eyes === 0 && x.squash === NO_SQUASH && same(x.deg, r.deg) && (x.zoom?.dy ?? 0) === 0 && same(box.left, r.box.left) && same(box.top, r.box.top) && same(box.unit, r.box.unit));
        });
        const outside = moved.flatMap((v, f) => (v && !inSpan(f) ? [f] : []));
        expect(outside).toEqual([]);
        for (const [a, b] of spans) if (b > a) expect(moved.slice(a, b).some(Boolean)).toBe(true);
      });
    }
  }
});
