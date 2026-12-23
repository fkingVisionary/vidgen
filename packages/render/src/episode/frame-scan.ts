import { narratorMomentEdges, type RenderSpec } from '@docengine/core';
import { boundaryShade, msToFrame, sceneTimings, specFrames } from '../compositions/timing.ts';

/**
 * The per-frame half of a finished file's scan (FILECHECK-1, KI-897). Pure: no ffmpeg, no file. One decode writes
 * every frame as a small picture (detect.ts: scanFile); FrameReducer turns each into three numbers as it arrives,
 * plannedFrames says what the render spec plans at each frame, and assessFrames holds the one against the other:
 * - a flash: one to three frames that differ sharply from the frames on both sides, or from the rest of their shot at
 *   its very start or end (KI-761's and KI-890's picture: a frame nobody planned);
 * - a blank: a frame that is nearly one flat colour, of any hue, and far flatter than its own shot.
 * Only what the spec plans is excused: a cut, a dip or fade, a title flash, a clip, the narrator's own cut-ins.
 * The numbers were measured on four full renders of one story and a clip of another; the calibration test
 * (frame-scan.calibrate.int.test.ts) prints them again for any local file, and a new look or template is counted only
 * after a local render of it has gone through that test with no false finding.
 */

export const FRAME_SCAN = {
  /** The small picture every frame is read as. A portrait frame is squeezed to it all the same: no harm to these. */
  width: 96,
  height: 54,
  /**
   * A pixel is of the frame's commonest colour when every channel is within this many levels of it (0-255). 20 and
   * not 12: a set's backdrop is a soft vignette, and at 12 the same blank frames read 0.55-0.79 flat.
   */
  flatTolerance: 20,
  /** The commonest colour is the fullest bin of this many levels a channel (4,096 bins), then its mean. */
  colourLevels: 16,
  /**
   * Inside a shot: a run of up to maxFrames whose change in and change out are both at least spikeMin (mean absolute
   * difference, 0-255), with the picture after it matching the picture before it to within the larger of roundFloor
   * and roundShare of the spike. Real flashes measured 26.7-90.9 in and out and at most 0.27 of that across; nothing
   * else in four renders is a candidate from a floor of 4 up to 10.
   */
  flash: { maxFrames: 3, spikeMin: 6, roundFloor: 2, roundShare: 1 / 3 },
  /**
   * At a shot's first or last frames (the frame on one side is another shot, so both sides cannot be asked): a jump
   * of at least jumpMin up to maxFrames from the cut, with the steadyFrames changes beyond it, and those inside the
   * run, at most steadyShare of it. Honest fast action reaches 21 but keeps going; real first-frame faults measured
   * 20.8-44.2 and then dropped under a quarter.
   */
  edge: { jumpMin: 20, steadyShare: 1 / 4, steadyFrames: 2 },
  /**
   * A frame at least `floor` flat and at least `overScene` flatter than the median of its own scene. Real blank
   * frames measured 0.72-0.88 against scene medians of 0.14-0.48; a scene flat by its own norm (a card, a chart)
   * excuses itself.
   */
  blank: { floor: 0.7, overScene: 0.25 },
} as const;

type Loose<T> = { readonly [K in keyof T]: T[K] extends number ? number : Loose<T[K]> };
/** FRAME_SCAN's shape with any numbers: the calibration test tries half and double each. */
export type FrameScanRules = Loose<typeof FRAME_SCAN>;

const PIXELS = FRAME_SCAN.width * FRAME_SCAN.height;
/** One frame on the pipe: rgb24. */
export const FRAME_SCAN_BYTES = PIXELS * 3;
const SHIFT = Math.log2(FRAME_SCAN.colourLevels);
const BINS = 256 >> SHIFT;
/** The frames kept: this one and the four before it (the picture before a run of three is four back from the next). */
const RING = FRAME_SCAN.flash.maxFrames + 2;

/** What the reducer keeps of a file: a few numbers a frame, in decode order. */
export interface FrameStats {
  frames: number;
  /** The change from the frame before: mean absolute difference over every pixel and channel (0-255). 0 for frame 0. */
  d1: Float64Array;
  /** The share of the frame's pixels that are of its commonest colour (0-1). */
  flat: Float64Array;
  /** That colour: r, g, b for each frame. */
  colour: Uint8Array;
  /** The difference to the frame 2, 3 and 4 back, where d1 is at least backFloor; NaN elsewhere. */
  back2: Float64Array;
  back3: Float64Array;
  back4: Float64Array;
  /** The floor back2..back4 were computed from: assessFrames cannot ask for a lower spike floor than this. */
  backFloor: number;
  /** Bytes left over after the last whole frame (0 unless the stream ended inside a frame). */
  partialBytes: number;
}

/**
 * Cuts the raw picture stream into frames, however the pipe chunks it, and keeps a few numbers of each. Whole
 * numbers are summed and divided once, so the same bytes always give the same numbers, bit for bit.
 */
export class FrameReducer {
  private readonly ring = Array.from({ length: RING }, () => new Uint8Array(FRAME_SCAN_BYTES));
  private readonly bins = new Uint16Array(BINS * BINS * BINS);
  private readonly keys = new Uint16Array(PIXELS);
  private filled = 0;
  private frames = 0;
  private readonly d1: number[] = [];
  private readonly flat: number[] = [];
  private readonly colour: number[] = [];
  private readonly back: [number[], number[], number[]] = [[], [], []];

  /** backFloor: the change from which the looks further back are worth taking (the flash rule's spike floor). */
  constructor(private readonly backFloor: number = FRAME_SCAN.flash.spikeMin) {}

  push(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.length) {
      const cur = this.ring[this.frames % RING]!;
      const take = Math.min(FRAME_SCAN_BYTES - this.filled, chunk.length - at);
      cur.set(chunk.subarray(at, at + take), this.filled);
      this.filled += take;
      at += take;
      if (this.filled === FRAME_SCAN_BYTES) {
        this.reduce(cur);
        this.frames++;
        this.filled = 0;
      }
    }
  }

  private difference(cur: Uint8Array, back: number): number {
    const prev = this.ring[(this.frames - back) % RING]!;
    let sum = 0;
    for (let i = 0; i < FRAME_SCAN_BYTES; i++) sum += Math.abs(cur[i]! - prev[i]!);
    return sum / FRAME_SCAN_BYTES;
  }

  private reduce(cur: Uint8Array): void {
    const f = this.frames;
    const d1 = f >= 1 ? this.difference(cur, 1) : 0;
    this.d1.push(d1);
    for (let k = 0; k < this.back.length; k++) this.back[k]!.push(d1 >= this.backFloor && f >= k + 2 ? this.difference(cur, k + 2) : NaN);

    // The commonest colour: the fullest bin (the first of equals), then the mean of the pixels in it.
    const { bins, keys } = this;
    bins.fill(0);
    for (let p = 0, i = 0; p < PIXELS; p++, i += 3) {
      const key = (((cur[i]! >> SHIFT) * BINS + (cur[i + 1]! >> SHIFT)) * BINS + (cur[i + 2]! >> SHIFT)) | 0;
      keys[p] = key;
      bins[key]!++;
    }
    let top = 0;
    for (let k = 1; k < bins.length; k++) if (bins[k]! > bins[top]!) top = k;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let p = 0, i = 0; p < PIXELS; p++, i += 3) {
      if (keys[p] !== top) continue;
      r += cur[i]!;
      g += cur[i + 1]!;
      b += cur[i + 2]!;
    }
    const n = bins[top]!;
    r /= n;
    g /= n;
    b /= n;
    const tol = FRAME_SCAN.flatTolerance;
    let near = 0;
    for (let i = 0; i < FRAME_SCAN_BYTES; i += 3) if (Math.abs(cur[i]! - r) <= tol && Math.abs(cur[i + 1]! - g) <= tol && Math.abs(cur[i + 2]! - b) <= tol) near++;
    this.flat.push(near / PIXELS);
    this.colour.push(Math.round(r), Math.round(g), Math.round(b));
  }

  end(): FrameStats {
    return {
      frames: this.frames,
      d1: Float64Array.from(this.d1),
      flat: Float64Array.from(this.flat),
      colour: Uint8Array.from(this.colour),
      back2: Float64Array.from(this.back[0]),
      back3: Float64Array.from(this.back[1]),
      back4: Float64Array.from(this.back[2]),
      backFloor: this.backFloor,
      partialBytes: this.filled,
    };
  }
}

// ── The plan ─────────────────────────────────────────────────────────────────

/** Templates whose own picture flashes or is somebody else's footage: nothing in them is a finding. */
const EXEMPT_TEMPLATES: ReadonlySet<string> = new Set(['title-flash', 'clip']);

/**
 * What the render spec plans at each frame, from the renderer's own timing (never re-derived: a scene that starts on
 * a half frame would be a frame early).
 */
export interface PlannedFrames {
  /** The spec's length in frames. */
  total: number;
  /** Each scene's own frames, in spec order. */
  scenes: { from: number; frames: number }[];
  /** The scene on top at each frame (the last one on at it); -1 where none is. */
  sceneOf: Int32Array;
  /** 1 inside a planned ramp (a scene's fade or dip, the spec's boundary fade) and a frame or two around it. */
  soft: Uint8Array;
  /** 1 where the scene on top is a title flash or a clip. */
  exempt: Uint8Array;
  /** The first frame of every scene that cuts in over one that cuts out. */
  cuts: number[];
  /**
   * Every frame a change of the picture at one frame is planned at: each scene's start, and each edge of the narrator's
   * that his plan calls a cut (a punch cuts the whole frame in and out; a presenter beat or a window may cut him in or
   * out). His other edges are moves over many frames and are not here: see plannedFrames.
   */
  hardChanges: Set<number>;
}

export const plannedFrames = (spec: Pick<RenderSpec, 'durationMs' | 'fps' | 'transitionMs' | 'scenes' | 'boundary' | 'narrator'>): PlannedFrames => {
  const total = specFrames(spec);
  const timings = sceneTimings(spec);
  const sceneOf = new Int32Array(total).fill(-1);
  const soft = new Uint8Array(total);
  const exempt = new Uint8Array(total);
  /** Frames a..b, both included. */
  const soften = (a: number, b: number) => {
    if (b >= 0 && a < total) soft.fill(1, Math.max(0, a), Math.min(total, b + 1));
  };
  const hardChanges = new Set<number>();
  const cuts: number[] = [];
  timings.forEach((x, i) => {
    const end = x.from + x.durationInFrames;
    if (x.from < total) sceneOf.fill(i, x.from, Math.min(total, end));
    // A ramp runs from the last frame fully on one side to the first fully on the other; one more each side for the
    // encoder's smear.
    if (x.fadeIn > 0) soften(x.from - 1, x.from + x.fadeIn + 1);
    if (x.fadeOut > 0) soften(end - x.fadeOut - 2, end);
    hardChanges.add(x.from);
    if (i > 0 && x.fadeIn === 0 && timings[i - 1]!.fadeOut === 0) cuts.push(x.from);
  });
  if (spec.boundary) for (let f = 0; f < total; f++) if (boundaryShade(spec.boundary, total, spec.fps, f) > 0) soften(f - 2, f + 2);
  for (let f = 0; f < total; f++) if (sceneOf[f]! >= 0 && EXEMPT_TEMPLATES.has(spec.scenes[sceneOf[f]!]!.template)) exempt[f] = 1;
  // Of the narrator's edges only a cut changes the picture at one frame. A slide, a rise, a spring, a pop-up or a drop
  // moves him over many frames, each changing nearly as much as the one before, so the rules' own steadiness tells it
  // from a fault. Counting every edge excused a real fault on render 4: a pop ended one frame after a cut, and the
  // shot's wrong first frame (frame 10,929) went unreported. On the three later renders no edge of his needed excusing
  // (KI-897).
  for (const w of spec.narrator?.windows ?? []) {
    if (w.enter === 'cut') hardChanges.add(msToFrame(w.fromMs, spec.fps));
    if (w.exit === 'cut') hardChanges.add(msToFrame(w.toMs, spec.fps));
  }
  for (const m of spec.narrator?.modes?.moments ?? []) {
    const edges = narratorMomentEdges(m);
    if (edges.enter === 'cut') hardChanges.add(msToFrame(m.fromMs, spec.fps));
    if (edges.exit === 'cut') hardChanges.add(msToFrame(m.toMs, spec.fps));
  }
  return { total, scenes: timings.map((x) => ({ from: x.from, frames: x.durationInFrames })), sceneOf, soft, exempt, cuts, hardChanges };
};

/** A file with no plan: one shot, nothing planned (the calibration test's, for a file with no spec). */
export const unplannedFrames = (total: number): PlannedFrames => ({
  total,
  scenes: [{ from: 0, frames: total }],
  sceneOf: new Int32Array(total),
  soft: new Uint8Array(total),
  exempt: new Uint8Array(total),
  cuts: [],
  hardChanges: new Set([0]),
});

// ── The rules ────────────────────────────────────────────────────────────────

export type FrameWhere = 'inside' | 'start' | 'end';

/** What the rules mark before anything is folded: the calibration test counts these against the prototype's. */
export interface FrameMarks {
  /**
   * Flash runs: neighbouring marked frames of one rule are one run. `measured`: the spike (inside) or the jump (start,
   * end) of its first frame's finding.
   */
  flashes: { where: FrameWhere; fromFrame: number; frames: number; measured: number }[];
  /** Every blank frame, in order. */
  blanks: number[];
  /** Each scene's median flat share over its own frames (0 for a scene the file never reaches). */
  medians: Float64Array;
}

const median = (xs: Float64Array): number => {
  if (!xs.length) return 0;
  const s = Float64Array.from(xs).sort();
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

export const frameMarks = (s: FrameStats, p: PlannedFrames, t: FrameScanRules = FRAME_SCAN): FrameMarks => {
  if (t.flash.spikeMin < s.backFloor) throw new Error(`These frames were reduced for a spike floor of ${s.backFloor}: they cannot be held to ${t.flash.spikeMin}`);
  const n = s.frames;
  const { d1 } = s;
  // A frame past the plan's end (a file one frame longer than its spec) is read as the plan's last frame.
  const at = (f: number) => Math.min(f, p.total - 1);
  const excused = (f: number) => p.soft[at(f)] === 1 || p.exempt[at(f)] === 1;
  const hits = new Map<number, { where: FrameWhere; measured: number }>();
  /** Marks frames from..from+k-1 unless one is excused; a frame already marked keeps its first mark. */
  const add = (from: number, k: number, where: FrameWhere, measured: number) => {
    for (let f = from; f < from + k; f++) if (excused(f)) return;
    for (let f = from; f < from + k; f++) if (!hits.has(f)) hits.set(f, { where, measured });
  };
  const marked = (a: number, b: number) => {
    for (let f = a; f <= b; f++) if (hits.has(f)) return true;
    return false;
  };
  const most = (a: number, b: number) => {
    let m = 0;
    for (let f = a; f <= b; f++) m = Math.max(m, d1[f]!);
    return m;
  };

  // 1. Inside a shot: the picture goes away and comes back. No planned shot can do this (the shortest scene and the
  // shortest narrator reaction are both far longer than three frames).
  const back = [s.back2, s.back3, s.back4];
  const longest = Math.min(t.flash.maxFrames, back.length);
  for (let i = 1; i < n - 1; ) {
    let next = i + 1;
    for (let k = 1; k <= longest; k++) {
      const j = i + k;
      if (j >= n) break;
      const spike = Math.min(d1[i]!, d1[j]!);
      if (spike >= t.flash.spikeMin && back[k - 1]![j]! <= Math.max(t.flash.roundFloor, spike * t.flash.roundShare)) {
        add(i, k, 'inside', spike);
        next = j;
        break;
      }
    }
    i = next;
  }

  // 2. At a shot's start and end: a late jump after a planned cut (or an early one before it) with the shot steady
  // beyond it. Not where the jump itself is planned: a narrator's cut (a punch's) a frame or two after the cut.
  const plannedNear = (f: number, cut: number) => [f - 1, f, f + 1].some((h) => h !== cut && p.hardChanges.has(h));
  const steady = t.edge.steadyFrames;
  for (const cut of p.cuts) {
    for (let k = 1; k <= t.flash.maxFrames; k++) {
      const f = cut + k;
      if (f + steady >= n) break;
      const jump = d1[f]!;
      if (jump >= t.edge.jumpMin && most(f + 1, f + steady) <= jump * t.edge.steadyShare && most(cut + 1, f - 1) <= jump * t.edge.steadyShare) {
        if (!plannedNear(f, cut) && !marked(cut, f)) add(cut, k, 'start', jump);
        break;
      }
    }
    for (let k = 1; k <= t.flash.maxFrames; k++) {
      // The change into the run is at f; the run is f..cut-1.
      const f = cut - k;
      if (f - steady < 1) break;
      const jump = d1[f]!;
      if (jump >= t.edge.jumpMin && most(f - steady, f - 1) <= jump * t.edge.steadyShare && most(f + 1, cut - 1) <= jump * t.edge.steadyShare) {
        if (!plannedNear(f, cut) && !marked(f - 1, cut - 1)) add(f, k, 'end', jump);
        break;
      }
    }
  }

  const flashes: FrameMarks['flashes'] = [];
  for (const f of [...hits.keys()].sort((a, b) => a - b)) {
    const hit = hits.get(f)!;
    const last = flashes.at(-1);
    if (last && f === last.fromFrame + last.frames && hit.where === last.where) last.frames++;
    else flashes.push({ where: hit.where, fromFrame: f, frames: 1, measured: hit.measured });
  }

  // 3. Blank: far flatter than the frame's own scene.
  const medians = Float64Array.from(p.scenes, (x) => (x.from < n ? median(s.flat.subarray(x.from, Math.min(n, x.from + x.frames))) : 0));
  const blanks: number[] = [];
  for (let f = 0; f < n; f++) {
    const scene = p.sceneOf[at(f)]!;
    const flat = s.flat[f]!;
    if (!excused(f) && flat >= t.blank.floor && flat >= (scene >= 0 ? medians[scene]! : 0) + t.blank.overScene) blanks.push(f);
  }
  return { flashes, blanks, medians };
};

export interface FrameFinding {
  kind: 'flash' | 'blank';
  /** Where in its shot: its first frames, its last, or neither. */
  where: FrameWhere;
  fromFrame: number;
  frames: number;
  /** The scene on top at fromFrame (its index in the spec); -1 where the plan has none. */
  scene: number;
  /** flash: the change in and out (inside) or the jump (start, end), 0-255. blank: the flattest frame's flat share. */
  measured: number;
  /** The limit it passed, same unit (a blank's: the larger of the floor and its scene's median plus the margin). */
  threshold: number;
  /** A blank's flat colour (#rrggbb, of its first frame). */
  colour?: string;
}

const round = (x: number, places: number) => +x.toFixed(places);
const hex = (s: FrameStats, f: number) => `#${[0, 1, 2].map((c) => s.colour[f * 3 + c]!.toString(16).padStart(2, '0')).join('')}`;

/**
 * The flash and blank findings of a file's frames against its plan, in frame order. Blank frames next to each other
 * in one shot are one finding. A flash run made only of blank frames is reported once, as blank; any other flash run
 * is a flash (a large figure over a blank frame can pull its flat share under the floor: still a flash).
 */
export const assessFrames = (s: FrameStats, p: PlannedFrames, t: FrameScanRules = FRAME_SCAN): FrameFinding[] => {
  const marks = frameMarks(s, p, t);
  const at = (f: number) => Math.min(f, p.total - 1);
  const sceneAt = (f: number) => p.sceneOf[at(f)]!;
  const blank = new Set(marks.blanks);
  const findings: FrameFinding[] = [];
  for (const run of marks.flashes) {
    let onlyBlank = true;
    for (let f = run.fromFrame; f < run.fromFrame + run.frames; f++) onlyBlank &&= blank.has(f);
    if (onlyBlank) continue;
    findings.push({ kind: 'flash', where: run.where, fromFrame: run.fromFrame, frames: run.frames, scene: sceneAt(run.fromFrame), measured: round(run.measured, 2), threshold: run.where === 'inside' ? t.flash.spikeMin : t.edge.jumpMin });
  }
  for (let i = 0; i < marks.blanks.length; ) {
    const from = marks.blanks[i]!;
    const scene = sceneAt(from);
    let j = i + 1;
    while (j < marks.blanks.length && marks.blanks[j] === marks.blanks[j - 1]! + 1 && sceneAt(marks.blanks[j]!) === scene) j++;
    const frames = j - i;
    const own = scene >= 0 ? p.scenes[scene]! : null;
    let flattest = 0;
    for (let f = from; f < from + frames; f++) flattest = Math.max(flattest, s.flat[f]!);
    findings.push({
      kind: 'blank',
      where: own && from === own.from ? 'start' : own && from + frames >= Math.min(s.frames, own.from + own.frames) ? 'end' : 'inside',
      fromFrame: from,
      frames,
      scene,
      measured: round(flattest, 3),
      threshold: round(Math.max(t.blank.floor, (scene >= 0 ? marks.medians[scene]! : 0) + t.blank.overScene), 3),
      colour: hex(s, from),
    });
    i = j;
  }
  return findings.sort((a, b) => a.fromFrame - b.fromFrame || a.kind.localeCompare(b.kind));
};
