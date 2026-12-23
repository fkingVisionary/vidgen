import { DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderScene, type RenderSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { sceneOpacity, sceneTimings } from '../compositions/timing.ts';
import { assessFrames, FRAME_SCAN, FRAME_SCAN_BYTES, frameMarks, FrameReducer, plannedFrames, unplannedFrames, type FrameStats } from './frame-scan.ts';

/**
 * The per-frame half of the file scan (FILECHECK-1, KI-897) on pictures made here: a few bytes a frame, no ffmpeg and
 * no file. Each test plants one thing in a small render (a blank frame, a wrong picture, a late jump after a cut) and
 * asks for exactly that finding, or plants what a spec plans (a cut, a dip, a title flash, a narrator cut-in) and
 * asks for none.
 */

const PIXELS = FRAME_SCAN.width * FRAME_SCAN.height;
const BACKGROUND: [number, number, number] = [11, 11, 14];

/** A textured picture: a different one for every seed, the same for the same seed, nowhere near flat. */
const picture = (seed: number): Uint8Array => {
  const out = new Uint8Array(FRAME_SCAN_BYTES);
  let x = (Math.imul(seed + 1, 2654435761) >>> 0) || 1;
  for (let i = 0; i < out.length; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
};
/** One colour over the whole frame. */
const flat = ([r, g, b]: readonly [number, number, number]): Uint8Array => {
  const out = new Uint8Array(FRAME_SCAN_BYTES);
  for (let i = 0; i < out.length; i += 3) out.set([r, g, b], i);
  return out;
};
/** `share` of the frame one colour, the rest 25 levels off it on every channel (past the tolerance, a small change). */
const partFlat = (share: number, level = 100): Uint8Array => {
  const out = flat([level, level, level]);
  for (let p = Math.round(share * PIXELS); p < PIXELS; p++) out.set([level + 25, level + 25, level + 25], p * 3);
  return out;
};
/** `share` of the frame one colour, the rest a textured picture. */
const overPicture = (share: number, colour: readonly [number, number, number], seed: number): Uint8Array => {
  const out = picture(seed);
  for (let p = 0; p < Math.round(share * PIXELS); p++) out.set(colour, p * 3);
  return out;
};

const reduce = (frames: readonly Uint8Array[], backFloor?: number): FrameStats => {
  const r = new FrameReducer(backFloor);
  for (const f of frames) r.push(f);
  return r.end();
};

const scene = (id: string, startMs: number, endMs: number, transitionIn: RenderScene['transitionIn'] = 'cut', transitionOut: RenderScene['transitionOut'] = 'cut', template = 'motion'): RenderScene =>
  ({ id, shotKey: id, startMs, endMs, transitionIn, transitionOut, template, params: { kind: 'title', text: id } }) as RenderScene;
const spec = (scenes: RenderScene[], extra: Partial<RenderSpec> = {}): RenderSpec => ({
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: scenes[scenes.length - 1]!.endMs,
  transitionMs: 400,
  style: DEFAULT_RENDER_STYLE,
  scenes,
  ...extra,
});

/** The spec as its renderer would draw it: scene i shows picture(i), faded over the background as its timing says. */
const render = (s: RenderSpec): Uint8Array[] => {
  const timings = sceneTimings(s);
  const total = Math.round((s.durationMs * s.fps) / 1000);
  return Array.from({ length: total }, (_, f) => {
    const out = flat(BACKGROUND);
    timings.forEach((t, i) => {
      if (f < t.from || f >= t.from + t.durationInFrames) return;
      const a = sceneOpacity(t, f - t.from);
      const pic = picture(i);
      for (let k = 0; k < out.length; k++) out[k] = Math.round(out[k]! * (1 - a) + pic[k]! * a);
    });
    return out;
  });
};

/** Two shots of two seconds with a cut between them at frame 60, and a third after another cut at 120. */
const THREE = spec([scene('SH001', 0, 2000), scene('SH002', 2000, 4000), scene('SH003', 4000, 6000)]);
const findingsOf = (frames: readonly Uint8Array[], s: RenderSpec = THREE) => assessFrames(reduce(frames), plannedFrames(s));

describe('FrameReducer: a few numbers of every frame, however the pipe cuts the stream', () => {
  const frames = [picture(1), picture(1), picture(2), flat([200, 40, 40]), picture(2), picture(3), picture(3)];
  const stream = new Uint8Array(frames.length * FRAME_SCAN_BYTES + 100);
  frames.forEach((f, i) => stream.set(f, i * FRAME_SCAN_BYTES));

  it('gives the same numbers for the same bytes pushed whole, a byte at a time, or in pieces that split a frame', () => {
    const whole = new FrameReducer();
    whole.push(stream);
    const bytes = new FrameReducer();
    for (let i = 0; i < stream.length; i++) bytes.push(stream.subarray(i, i + 1));
    const pieces = new FrameReducer();
    for (let i = 0; i < stream.length; i += 10_007) pieces.push(stream.subarray(i, i + 10_007));
    const a = whole.end();
    expect(bytes.end()).toEqual(a);
    expect(pieces.end()).toEqual(a);
    // The part of a frame after the last whole one is not a frame, and is said.
    expect(a.frames).toBe(frames.length);
    expect(a.partialBytes).toBe(100);
    expect(a.d1).toHaveLength(frames.length);
    expect(reduce(frames).partialBytes).toBe(0);
  });

  it('measures the change from the frame before, and from two, three and four back where the change is large', () => {
    const s = reduce([flat([0, 0, 0]), flat([0, 0, 0]), flat([255, 255, 255]), flat([255, 255, 255]), flat([0, 0, 0]), flat([10, 10, 10])]);
    expect([...s.d1]).toEqual([0, 0, 255, 0, 255, 10]);
    // Frame 2 against frame 0; frame 4 against frames 2, 1 and 0; frame 5 against 3, 2 and 1.
    expect(s.back2[2]).toBe(255);
    expect([s.back2[4], s.back3[4], s.back4[4]]).toEqual([255, 0, 0]);
    expect([s.back2[5], s.back3[5], s.back4[5]]).toEqual([245, 245, 10]);
    // Not taken where the change is under the floor, or the frame is too early to have one.
    expect(s.back2[3]).toBeNaN();
    expect(s.back3[2]).toBeNaN();
    expect(s.backFloor).toBe(FRAME_SCAN.flash.spikeMin);
    expect(reduce([flat([0, 0, 0]), flat([0, 0, 0]), flat([2, 2, 2])], 1).back2[2]).toBe(2);
  });

  it('reads how much of a frame is its commonest colour, and that colour', () => {
    const one = reduce([flat([63, 83, 151])]);
    expect(one.flat[0]).toBe(1);
    expect([...one.colour]).toEqual([63, 83, 151]);
    // A colour that straddles two bins of the count is still one colour: the tolerance is wider than a bin.
    const straddling = flat([15, 100, 100]);
    for (let p = 0; p < PIXELS; p += 2) straddling[p * 3] = 16;
    expect(reduce([straddling]).flat[0]).toBeGreaterThan(0.95);
    // A textured picture has none; a frame 60% one colour reads 60% and a little.
    expect(reduce([picture(7)]).flat[0]).toBeLessThan(0.05);
    const part = reduce([overPicture(0.6, [240, 216, 164], 7)]);
    expect(part.flat[0]).toBeGreaterThanOrEqual(0.6);
    expect(part.flat[0]).toBeLessThan(0.62);
    expect([...part.colour]).toEqual([240, 216, 164]);
    expect(reduce([partFlat(0.74)]).flat[0]).toBeCloseTo(0.74, 3);
  });
});

describe('plannedFrames: what the spec plans at each frame, from the renderer\'s own timing', () => {
  it('starts a scene on the frame the renderer does, half frames included', () => {
    // 367,550 ms at 30 fps is frame 11,026.5: the renderer rounds it up, and a floor would read the cut a frame early.
    const p = plannedFrames(spec([scene('A', 0, 367_550), scene('B', 367_550, 370_000)]));
    expect(p.scenes[1]).toEqual({ from: 11_027, frames: 73 });
    expect(p.cuts).toEqual([11_027]);
    expect([p.sceneOf[11_026], p.sceneOf[11_027]]).toEqual([0, 1]);
    expect(p.total).toBe(11_100);
  });

  it('knows a cut from a dip and a cross-fade: only a cut is one, and a ramp is soft with a frame each side', () => {
    const p = plannedFrames(spec([scene('A', 0, 2000, 'cut', 'dip'), scene('B', 2000, 4000, 'dip', 'fade'), scene('C', 3600, 6000, 'fade', 'cut'), scene('D', 6000, 8000)]));
    expect(p.cuts).toEqual([180]);
    const soft = (a: number, b: number) => [...p.soft.subarray(a, b + 1)].every((x) => x === 1);
    // The dip: A's last 12 frames, B's first 12, and the frames either side; the cross-fade: the 12 frames of overlap.
    expect(soft(46, 73)).toBe(true);
    expect([p.soft[45], p.soft[74]]).toEqual([0, 0]);
    expect(soft(107, 121)).toBe(true);
    expect([p.soft[106], p.soft[122], p.soft[179], p.soft[180]]).toEqual([0, 0, 0, 0]);
    // The scene on top through the overlap is the one fading in.
    expect([p.sceneOf[107], p.sceneOf[108]]).toEqual([1, 2]);
  });

  it("softens the spec's own fade in and dip out, and excuses a title flash and a clip", () => {
    const p = plannedFrames(spec([scene('A', 0, 2000), scene('T', 2000, 3000, 'cut', 'cut', 'title-flash'), scene('C', 3000, 4000, 'cut', 'cut', 'clip'), scene('D', 4000, 6000)], { boundary: { fadeInMs: 200, dipOutMs: 400 } }));
    expect([...p.soft.subarray(0, 8)].every((x) => x === 1)).toBe(true);
    expect(p.soft[9]).toBe(0);
    expect([...p.soft.subarray(168, 180)].every((x) => x === 1)).toBe(true);
    expect(p.soft[165]).toBe(0);
    expect([p.exempt[59], p.exempt[60], p.exempt[119], p.exempt[120]]).toEqual([0, 1, 1, 0]);
  });

  it("lists every planned change at one frame: each scene's start and each edge the narrator's plan calls a cut", () => {
    const hard = (narrator: unknown) => [...plannedFrames({ ...THREE, narrator: narrator as RenderSpec['narrator'] }).hardChanges].sort((a, b) => a - b);
    // His moves over many frames are no hard change: a window's slides, a pop's pop-up and drop, a presenter beat's
    // springs, a peek, a corner moment.
    const moves = [
      { fromMs: 2067, toMs: 3033, kind: 'pop' },
      { fromMs: 3100, toMs: 3500, kind: 'presenter' },
      { fromMs: 3600, toMs: 3800, kind: 'peek' },
      { fromMs: 4100, toMs: 4500, kind: 'corner' },
    ];
    expect(hard({ windows: [{ fromMs: 500, toMs: 1500, enter: 'slide', exit: 'slide' }], modes: { moments: moves } })).toEqual([0, 60, 120]);
    // His cuts are: a punch's two edges (its kind's own), a presenter beat's where it says cut, a window's.
    expect(hard({ windows: [], modes: { moments: [{ fromMs: 2067, toMs: 3033, kind: 'punch', zoom: 1.2 }] } })).toEqual([0, 60, 62, 91, 120]);
    expect(hard({ windows: [], modes: { moments: [{ fromMs: 2067, toMs: 3033, kind: 'presenter', enter: 'cut' }] } })).toEqual([0, 60, 62, 120]);
    expect(hard({ windows: [], modes: { moments: [{ fromMs: 2067, toMs: 3033, kind: 'presenter', exit: 'cut' }] } })).toEqual([0, 60, 91, 120]);
    expect(hard({ windows: [{ fromMs: 500, toMs: 1500, enter: 'cut', exit: 'slide' }] })).toEqual([0, 15, 60, 120]);
    expect(hard({ windows: [{ fromMs: 500, toMs: 1500, enter: 'slide', exit: 'cut' }] })).toEqual([0, 45, 60, 120]);
    expect([...plannedFrames(THREE).hardChanges].sort((a, b) => a - b)).toEqual([0, 60, 120]);
    expect([...unplannedFrames(90).hardChanges]).toEqual([0]);
  });
});

describe('assessFrames: the frames nobody planned', () => {
  const clean = render(THREE);
  /** The render with frames from..from+n-1 replaced. */
  const withFrames = (from: number, pictures: readonly Uint8Array[], base: readonly Uint8Array[] = clean) => base.map((f, i) => (i >= from && i < from + pictures.length ? pictures[i - from]! : f));
  const BLUE: [number, number, number] = [63, 83, 151];

  it('finds nothing in a steady render, at a planned cut, or at a cut within one place where nothing changes', () => {
    expect(findingsOf(clean)).toEqual([]);
    expect(findingsOf(Array.from({ length: 180 }, () => picture(0)))).toEqual([]);
    // Nothing planned at all (a file without its spec): the cuts themselves are not flashes either.
    expect(frameMarks(reduce(clean), unplannedFrames(180)).flashes).toEqual([]);
  });

  it('reports a flat frame inside a shot once, as blank, with its colour; runs of two and three the same; four are no flash', () => {
    expect(findingsOf(withFrames(30, [flat(BLUE)]))).toEqual([{ kind: 'blank', where: 'inside', fromFrame: 30, frames: 1, scene: 0, measured: 1, threshold: 0.7, colour: '#3f5397' }]);
    for (const n of [2, 3, 4]) {
      const run = Array.from({ length: n }, () => flat(BLUE));
      expect(findingsOf(withFrames(90, run)), `${n} frames`).toEqual([{ kind: 'blank', where: 'inside', fromFrame: 90, frames: n, scene: 1, measured: 1, threshold: 0.7, colour: '#3f5397' }]);
    }
    // The rules themselves mark one to three as a flash too (the picture goes away and comes back); four are past it.
    expect(frameMarks(reduce(withFrames(90, [flat(BLUE), flat(BLUE), flat(BLUE)])), plannedFrames(THREE)).flashes).toEqual([{ where: 'inside', fromFrame: 90, frames: 3, measured: expect.any(Number) }]);
    expect(frameMarks(reduce(withFrames(90, [flat(BLUE), flat(BLUE), flat(BLUE), flat(BLUE)])), plannedFrames(THREE)).flashes).toEqual([]);
  });

  it("finds a blank on a shot's very first frame and on its third, and says where in the shot", () => {
    const first = findingsOf(withFrames(60, [flat(BLUE)]));
    expect(first).toMatchObject([{ kind: 'blank', where: 'start', fromFrame: 60, frames: 1, scene: 1 }]);
    const third = findingsOf(withFrames(62, [flat(BLUE)]));
    expect(third).toMatchObject([{ kind: 'blank', where: 'inside', fromFrame: 62, frames: 1, scene: 1 }]);
    const last = findingsOf(withFrames(119, [flat(BLUE)]));
    expect(last).toMatchObject([{ kind: 'blank', where: 'end', fromFrame: 119, frames: 1, scene: 1 }]);
    // Two blank frames either side of a cut belong to two shots: one finding each.
    expect(findingsOf(withFrames(59, [flat(BLUE), flat(BLUE)]))).toMatchObject([
      { kind: 'blank', where: 'end', fromFrame: 59, frames: 1, scene: 0 },
      { kind: 'blank', where: 'start', fromFrame: 60, frames: 1, scene: 1 },
    ]);
  });

  it('reports another picture for one, two or three frames inside a shot as a flash, and not for four', () => {
    for (const n of [1, 2, 3]) {
      const wrong = Array.from({ length: n }, () => picture(50));
      expect(findingsOf(withFrames(30, wrong)), `${n} frames`).toEqual([{ kind: 'flash', where: 'inside', fromFrame: 30, frames: n, scene: 0, measured: expect.any(Number), threshold: 6 }]);
    }
    expect(findingsOf(withFrames(30, [picture(50), picture(50), picture(50), picture(50)]))).toEqual([]);
    // A figure over a blank frame pulls its flat share under the floor: still a flash, by both its sides.
    const half = findingsOf(withFrames(30, [overPicture(0.6, BLUE, 0)]));
    expect(half).toMatchObject([{ kind: 'flash', where: 'inside', fromFrame: 30, frames: 1 }]);
  });

  it("finds the wrong picture on a shot's first frames: a late jump after the cut, the shot steady beyond it", () => {
    expect(findingsOf(withFrames(60, [picture(50)]))).toEqual([{ kind: 'flash', where: 'start', fromFrame: 60, frames: 1, scene: 1, measured: expect.any(Number), threshold: 20 }]);
    expect(findingsOf(withFrames(60, [picture(50), picture(50)]))).toMatchObject([{ kind: 'flash', where: 'start', fromFrame: 60, frames: 2 }]);
    expect(findingsOf(withFrames(60, [picture(50), picture(50), picture(50)]))).toMatchObject([{ kind: 'flash', where: 'start', fromFrame: 60, frames: 3 }]);
    // Fast action after a cut keeps changing: not isolated, so not a finding.
    expect(findingsOf(withFrames(60, [picture(50), picture(51), picture(52), picture(53), picture(54)]))).toEqual([]);
  });

  it("finds the wrong picture on a shot's last frame before a planned cut", () => {
    expect(findingsOf(withFrames(59, [picture(50)]))).toEqual([{ kind: 'flash', where: 'end', fromFrame: 59, frames: 1, scene: 0, measured: expect.any(Number), threshold: 20 }]);
    expect(findingsOf(withFrames(58, [picture(50), picture(50)]))).toMatchObject([{ kind: 'flash', where: 'end', fromFrame: 58, frames: 2 }]);
  });

  it("does not take the narrator's planned cut-in a frame or two after a cut for a late jump", () => {
    // The whole frame changes two frames into the second shot and then holds.
    const late = withFrames(60, [picture(50), picture(50)]);
    const START = [{ kind: 'flash', where: 'start', fromFrame: 60, frames: 2 }];
    const withMoments = (moments: unknown[]) => ({ ...THREE, narrator: { windows: [], modes: { moments } } as unknown as RenderSpec['narrator'] });
    expect(findingsOf(late)).toMatchObject(START);
    // A punch cuts the whole frame in there, as planned: within a frame of the jump it is no finding.
    for (const edgeMs of [2033, 2067, 2100]) {
      expect(findingsOf(late, withMoments([{ fromMs: edgeMs, toMs: 3500, kind: 'punch', zoom: 1.2 }])), `a punch in at ${edgeMs} ms`).toEqual([]);
      expect(findingsOf(late, withMoments([{ fromMs: 800, toMs: edgeMs, kind: 'punch', zoom: 1.2 }])), `a punch out at ${edgeMs} ms`).toEqual([]);
    }
    // A cut further off excuses nothing.
    expect(findingsOf(late, withMoments([{ fromMs: 2200, toMs: 3000, kind: 'punch', zoom: 1.2 }]))).toMatchObject(START);
  });

  it("still finds a shot's wrong first frames where an edge of the narrator's that is no cut falls beside them", () => {
    // Render 4's frame 10,929: the shot's first frame had the camera in the wrong place, and a pop of the narrator's
    // ended on the next frame. A pop drops out over several frames; it plans no change of the whole picture at one.
    const wrongFirst = withFrames(60, [picture(50)]);
    const late = withFrames(60, [picture(50), picture(50)]);
    for (const edgeMs of [2033, 2067, 2100]) {
      const edges: unknown[] = [
        { windows: [], modes: { moments: [{ fromMs: 1000, toMs: edgeMs, kind: 'pop' }] } },
        { windows: [], modes: { moments: [{ fromMs: edgeMs, toMs: 3500, kind: 'pop' }] } },
        { windows: [], modes: { moments: [{ fromMs: edgeMs, toMs: 3500, kind: 'presenter' }] } },
        { windows: [{ fromMs: edgeMs, toMs: 3500, enter: 'slide', exit: 'slide' }] },
        { windows: [{ fromMs: 500, toMs: edgeMs, enter: 'slide', exit: 'slide' }] },
      ];
      for (const narrator of edges) {
        const s = { ...THREE, narrator: narrator as RenderSpec['narrator'] };
        expect(findingsOf(wrongFirst, s), `one frame, ${JSON.stringify(narrator)}`).toMatchObject([{ kind: 'flash', where: 'start', fromFrame: 60, frames: 1 }]);
        expect(findingsOf(late, s), `two frames, ${JSON.stringify(narrator)}`).toMatchObject([{ kind: 'flash', where: 'start', fromFrame: 60, frames: 2 }]);
      }
    }
  });

  it('finds nothing in a planned dip, and blank frames in the same pictures where the spec says cut', () => {
    const dipped = spec([scene('SH001', 0, 2000, 'cut', 'dip'), scene('SH002', 2000, 4000, 'dip', 'cut')]);
    const frames = render(dipped);
    // The bottom of the dip is the background alone.
    expect(reduce(frames).flat[60]).toBe(1);
    expect(findingsOf(frames, dipped)).toEqual([]);
    const asCut = findingsOf(frames, spec([scene('SH001', 0, 2000), scene('SH002', 2000, 4000)]));
    expect(asCut.filter((f) => f.kind === 'blank').length).toBeGreaterThan(0);
    expect(asCut.every((f) => f.fromFrame >= 46 && f.fromFrame <= 73)).toBe(true);
    // The second shot's first frame is the bottom itself: its blank run starts there, in the background's colour.
    expect(asCut.find((f) => f.kind === 'blank' && f.fromFrame === 60)).toMatchObject({ where: 'start', scene: 1, colour: '#0b0b0e', measured: 1 });
  });

  it("finds nothing in the spec's own fade in and dip out, or in a title flash or a clip full of one-frame changes", () => {
    const bounded = spec([scene('SH001', 0, 2000), scene('SH002', 2000, 4000)], { boundary: { fadeInMs: 200, dipOutMs: 400 } });
    const faded = render(bounded).map((f, i) => (i < 2 || i > 117 ? flat([0, 0, 0]) : f));
    expect(findingsOf(faded, bounded)).toEqual([]);
    for (const template of ['title-flash', 'clip']) {
      const s = spec([scene('SH001', 0, 2000), scene('X', 2000, 4000, 'cut', 'cut', template), scene('SH003', 4000, 6000)]);
      const busy = clean.map((f, i) => (i >= 60 && i < 120 ? (i % 2 ? flat([250, 250, 250]) : picture(i)) : f));
      expect(findingsOf(busy, s), template).toEqual([]);
      // The same frames in a scene of any other template are findings.
      expect(findingsOf(busy).length, template).toBeGreaterThan(0);
    }
  });

  it('excuses a scene that is flat by its own norm, and a frame not far enough over its scene', () => {
    // Every frame 90% one colour (a card, a chart): nothing.
    expect(findingsOf(Array.from({ length: 180 }, () => partFlat(0.9)))).toEqual([]);
    // One frame at 95% in a scene of 74% is under the margin of 25 points; in a scene of 50% it is blank.
    const in74 = Array.from({ length: 180 }, (_, i) => partFlat(i === 30 ? 0.95 : 0.74));
    expect(findingsOf(in74)).toEqual([]);
    const in50 = Array.from({ length: 180 }, (_, i) => partFlat(i === 30 ? 0.95 : 0.5));
    expect(findingsOf(in50)).toEqual([{ kind: 'blank', where: 'inside', fromFrame: 30, frames: 1, scene: 0, measured: 0.95, threshold: 0.75, colour: '#646464' }]);
    // Under the floor nothing is blank, however far over its scene.
    const low = Array.from({ length: 180 }, (_, i) => partFlat(i === 30 ? 0.69 : 0.2));
    expect(findingsOf(low).filter((f) => f.kind === 'blank')).toEqual([]);
  });

  it('reads a file a frame longer or shorter than its spec, and holds a rule only to frames reduced for it', () => {
    expect(findingsOf([...clean, clean[179]!])).toEqual([]);
    expect(findingsOf(clean.slice(0, 179))).toEqual([]);
    expect(findingsOf([...withFrames(30, [flat(BLUE)]), clean[179]!])).toMatchObject([{ kind: 'blank', fromFrame: 30 }]);
    const stats = reduce(clean);
    expect(() => frameMarks(stats, plannedFrames(THREE), { ...FRAME_SCAN, flash: { ...FRAME_SCAN.flash, spikeMin: 3 } })).toThrow(/reduced for a spike floor of 6/);
    expect(frameMarks(reduce(clean, 3), plannedFrames(THREE), { ...FRAME_SCAN, flash: { ...FRAME_SCAN.flash, spikeMin: 3 } }).flashes).toEqual([]);
  });

  it('orders the findings by frame and gives each scene its own median', () => {
    const frames = withFrames(150, [picture(50)], withFrames(30, [flat(BLUE)]));
    expect(findingsOf(frames).map((f) => [f.kind, f.fromFrame, f.scene])).toEqual([
      ['blank', 30, 0],
      ['flash', 150, 2],
    ]);
    const marks = frameMarks(reduce(frames), plannedFrames(THREE));
    expect(marks.blanks).toEqual([30]);
    expect(marks.medians).toHaveLength(3);
    expect(Math.max(...marks.medians)).toBeLessThan(0.05);
  });
});
