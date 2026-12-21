import { RenderStageParams, type StageActor, type StagePose } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { clearOf, dangerScale } from './danger.ts';
import { HEAD_LINES, headContact, headsCheck, headsClear, keptForHeads, headsOnLines, movesKept, personContact, roomsOf, type MoveRules } from './heads.ts';
import type { PlannedScene } from './plan.ts';
import { HEAD_RAYS, headDiscAtOfAlpha, headDiscOfAlpha, headRayAngle, headShapeOf, type HeadShape } from './pose-scale.ts';
import { BODY_IN_FRONT } from './spacing.ts';
import type { Stand } from './surfaces.ts';
import { EDGE_ALONG, EDGE_ANY, type EdgeField } from './tangents.ts';

/**
 * KI-829: people's heads kept off the set's painted lines. Story 1's reviewers saw the hangar crew in a "propeller hat"
 * (the painted helicopter's tail rotor on the bald worker's crown), a register on a cashier's cap and a corkboard
 * framing an officer's head: the outline of a thing painted in the set running along the top of a head or ending at it.
 */

/** A figure's alpha: a round head (radius `r`, middle at `hx`, `hy`), a body under it, and boxes added (an arm). */
function alphaOf(w: number, h: number, hx: number, hy: number, r: number, boxes: [number, number, number, number][] = []): Uint8Array {
  const a = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const head = (x + 0.5 - hx) ** 2 + (y + 0.5 - hy) ** 2 <= r * r;
      const body = y >= hy + r * 0.8 && x >= w * 0.25 && x < w * 0.75;
      const box = boxes.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
      if (head || body || box) a[y * w + x] = 255;
    }
  return a;
}

// The test drawing: 100 × 200 px, a head of radius 20 at (50, 22): drawn 0.5 of the frame tall at aspect 0.5, it is
// 135 px wide on the working screen (960 × 540), its head's radius 27 px.
const W = 100;
const H = 200;
const SHAPE = (() => {
  const alpha = alphaOf(W, H, 50, 22, 20);
  return headShapeOf(alpha, W, H, headDiscAtOfAlpha(alpha, W, H)!);
})();
const SPRITE = 'cast/characters/crew/base.png';
const LYING = 'cast/characters/crew/lying.png';
const shapeOf = (sprite: string): HeadShape | undefined => (sprite === LYING ? undefined : SHAPE);
const aspect = () => 0.5;

type Line = [number, number, number, number];

/**
 * The set's edges on the working screen: lines (from, to, px) as a drawn outline's edges read, each pixel within 1.5 px
 * of one an edge, its gradient across the line.
 */
function field(lines: readonly Line[]): EdgeField {
  const x0 = -4;
  const y0 = -4;
  const w = 968;
  const h = 548;
  const code = new Uint8Array(w * h);
  const ang = new Uint8Array(w * h);
  for (const [ax, ay, bx, by] of lines) {
    const len = Math.hypot(bx - ax, by - ay);
    // The gradient runs across the line: its direction as a half turn in 256 steps.
    let t = Math.atan2(bx - ax, -(by - ay));
    if (t < 0) t += Math.PI;
    const g = Math.round((t / Math.PI) * 256) & 255;
    // Across the line: its unit normal.
    const nx = -(by - ay) / len;
    const ny = (bx - ax) / len;
    for (let s = 0; s <= len; s += 0.25)
      for (let o = -1.5; o <= 1.5; o += 0.25) {
        const px = Math.floor(ax + ((bx - ax) * s) / len + nx * o) - x0;
        const py = Math.floor(ay + ((by - ay) * s) / len + ny * o) - y0;
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        code[py * w + px] = EDGE_ANY | EDGE_ALONG;
        ang[py * w + px] = g;
      }
  }
  return { x0, y0, w, h, code, ang };
}

const pose = (atMs: number, sprite = SPRITE): StagePose => ({ atMs, sprite });
const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [pose(0)],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'here' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const HANGAR = 'cast/sets/hangar.png';
const scene = (actors: StageActor[], background = HANGAR) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const MS = 4000;

// Where the test drawing's head is on the working screen, standing at x (feet at 0.95 of the frame, 0.5 of it tall).
const headAt = (x: number) => ({ cx: x * 960, cy: (0.95 - 0.5) * 540 + (22 / 200) * 270, r: (20 / 200) * 270 });
// A tail rotor painted on the crown of someone standing at 0.45: its blade's two edges just over the crown, from 0.38
// to 0.5 of the frame, and its hub's upright from the crown up.
const crown = headAt(0.45);
const ROTOR: Line[] = [
  [0.38 * 960, crown.cy - crown.r - 3, 0.5 * 960, crown.cy - crown.r - 3],
  [0.38 * 960, crown.cy - crown.r - 8, 0.5 * 960, crown.cy - crown.r - 8],
  [crown.cx, crown.cy - crown.r - 3, crown.cx, crown.cy - crown.r - 22],
];
/** Lines moved up the screen by `dy` px. */
const raised = (lines: readonly Line[], dy: number): Line[] => lines.map(([ax, ay, bx, by]) => [ax, ay - dy, bx, by - dy]);

describe("a drawing's head outline (KI-829)", () => {
  it('its disc where headDiscOfAlpha finds it, and its outline round it on each ray; the figure again where an arm is raised beside it', () => {
    const alpha = alphaOf(W, H, 50, 22, 20);
    const at = headDiscAtOfAlpha(alpha, W, H)!;
    expect(at.disc).toBe(headDiscOfAlpha(alpha, W, H));
    expect(at.x).toBeCloseTo(50, 0);
    expect(Math.abs(at.y - 22)).toBeLessThanOrEqual(0.5);
    // The disc read on a grid: within a step of it.
    expect(Math.abs(at.r - 20)).toBeLessThanOrEqual(1);
    expect(SHAPE.x).toBeCloseTo(0.5, 2);
    expect(SHAPE.y).toBeCloseTo(0.11, 2);
    expect(SHAPE.r).toBeCloseTo(0.1, 2);
    expect(SHAPE.out.length).toBe(HEAD_RAYS.count);
    // Straight up (the middle ray) and level either side: the head's own edge, a radius out; nothing further out.
    const up = (HEAD_RAYS.count - 1) / 2;
    expect(headRayAngle(up)).toBe(0);
    expect(SHAPE.out[up]! * H).toBeCloseTo(20, 0);
    expect(SHAPE.back[up]).toBe(Number.POSITIVE_INFINITY);
    // An arm raised beside the head on the right, 6 px from it: the rays to the right meet the figure again there.
    const armed = alphaOf(W, H, 50, 22, 20, [[76, 5, 84, 60]]);
    const shape = headShapeOf(armed, W, H, headDiscAtOfAlpha(armed, W, H)!);
    const right = HEAD_RAYS.count - 1 - Math.round(((HEAD_RAYS.count - 1) / 2) * (2 / 8));
    expect(headRayAngle(right)).toBeGreaterThan(1.2);
    expect(shape.back[right]! * H).toBeLessThan(30);
    expect(shape.back[0]).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('the share of the band round a head on the set\'s lines (KI-829)', () => {
  const box = (x: number) => ({ x0: x * 960 - 67.5, y0: (0.95 - 0.5) * 540, x1: x * 960 + 67.5, y1: 0.95 * 540 });

  it('lines just over the crown count; the same well above it, or none, do not', () => {
    const on = headContact(field(ROTOR), SHAPE, box(0.45), false)!;
    expect(on).toBeGreaterThan(HEAD_LINES.over);
    expect(headContact(field(raised(ROTOR, 45)), SHAPE, box(0.45), false)).toBe(0);
    expect(headContact(field([]), SHAPE, box(0.45), false)).toBe(0);
    // Mirrored, the same (the head is on its picture's middle).
    expect(headContact(field(ROTOR), SHAPE, box(0.45), true)).toBeCloseTo(on, 6);
  });

  it('down the sides only a line running along the outline counts, not one crossing it; round the crown any line does', () => {
    const { cx, cy, r } = headAt(0.45);
    // Upright, just right of the head (along its side) against level, across the same place (crossing the band).
    const along = headContact(field([[cx + r + 4, cy - 0.2 * r, cx + r + 4, cy + 0.6 * r]]), SHAPE, box(0.45), false)!;
    const across = headContact(field([[cx + r, cy + 0.2 * r, cx + r + 20, cy + 0.2 * r]]), SHAPE, box(0.45), false)!;
    expect(along).toBeGreaterThan(0.02);
    expect(across).toBe(0);
    // An upright line from the crown up (an antenna) counts, along it or not.
    expect(headContact(field([[cx, cy - r - 20, cx, cy - r - 2]]), SHAPE, box(0.45), false)).toBeGreaterThan(0);
    // So does one pointing at the head from 45° off its top (round the crown, any line); the same from the side does not.
    const pointing = (deg: number): Line => {
      const t = (deg * Math.PI) / 180;
      return [cx + (r + 1) * Math.sin(t), cy - (r + 1) * Math.cos(t), cx + (r + 24) * Math.sin(t), cy - (r + 24) * Math.cos(t)];
    };
    expect(headContact(field([pointing(45)]), SHAPE, box(0.45), false)).toBeGreaterThan(0);
    expect(headContact(field([pointing(90)]), SHAPE, box(0.45), false)).toBe(0);
  });

  it('a line behind an arm raised beside the head does not count: the arm is drawn over it', () => {
    const alpha = alphaOf(W, H, 50, 22, 20, [[72, 0, 80, 40]]);
    const armed = headShapeOf(alpha, W, H, headDiscAtOfAlpha(alpha, W, H)!);
    const { cx, cy } = headAt(0.45);
    // Upright, 33 px right of the head's middle: under the arm (30 to 40 px), in the band round a head with no arm.
    const behind = field([[cx + 33, cy - 20, cx + 33, cy + 10]]);
    expect(headContact(behind, SHAPE, box(0.45), false)).toBeGreaterThan(0.02);
    expect(headContact(behind, armed, box(0.45), false)).toBe(0);
  });

  it("a head off its picture's middle is mirrored with the person; a head too small to tell or off the field is not checked", () => {
    const alpha = alphaOf(W, H, 35, 22, 20);
    const off = headShapeOf(alpha, W, H, headDiscAtOfAlpha(alpha, W, H)!);
    // The head 15 px of the picture (20 on the screen) left of its middle: the boom over its crown when the person
    // stands 20 px right of 0.45, mirrored when they stand 20 px left of it.
    const dx = (15 / 100) * 135;
    expect(headContact(field(ROTOR), off, box(0.45 + dx / 960), false)).toBeCloseTo(headContact(field(ROTOR), SHAPE, box(0.45), false)!, 1);
    expect(headContact(field(ROTOR), off, box(0.45 - dx / 960), true)).toBeCloseTo(headContact(field(ROTOR), SHAPE, box(0.45), false)!, 1);
    // A narrow upright over 0.45 (an antenna): on the head as drawn there, off it mirrored.
    const { cx, cy, r } = headAt(0.45);
    const antenna = field([[cx, cy - r - 20, cx, cy - r - 2]]);
    expect(headContact(antenna, off, box(0.45 + dx / 960), false)).toBeGreaterThan(0);
    expect(headContact(antenna, off, box(0.45 + dx / 960), true)).toBe(0);
    expect(headContact(antenna, off, box(0.45 - dx / 960), true)).toBeGreaterThan(0);
    expect(headContact(field(ROTOR), SHAPE, { x0: 400, y0: 300, x1: 403, y1: 306 }, false)).toBeNull();
    expect(headContact(field(ROTOR), SHAPE, { x0: 2000, y0: 300, x1: 2135, y1: 570 }, false)).toBeNull();
  });

  it('a person through their time on stage: each pose held long enough, by how long, without the poses with no head told apart', () => {
    const f = { field: field(ROTOR), shape: shapeOf, aspect };
    const one = personContact(actor('a1', 0.45), MS, f)!;
    expect(one).toBeGreaterThan(HEAD_LINES.over);
    // Lying for the second half: only the first counts, as much as before.
    expect(personContact(actor('a1', 0.45, { poses: [pose(0), pose(2000, LYING)] }), MS, f)).toBeCloseTo(one, 6);
    // Only lying, or only on for less than minSpanMs: nothing to tell.
    expect(personContact(actor('a1', 0.45, { poses: [pose(0, LYING)] }), MS, f)).toBeNull();
    expect(personContact(actor('a1', 0.45, { enter: { atMs: MS - HEAD_LINES.minSpanMs + 1, from: 'none' } }), MS, f)).toBeNull();
    // A quarter of the time under the boom, the rest well clear of it (a pose drawn lower: the same drawing, half the
    // size): a quarter as much.
    const small = (s: string) => (s === 'cast/characters/crew/kneel.png' ? SHAPE : shapeOf(s));
    const quarter = personContact(actor('a1', 0.45, { poses: [pose(0), { atMs: 1000, sprite: 'cast/characters/crew/kneel.png', scale: 0.5 }] }), MS, { ...f, shape: small })!;
    expect(quarter).toBeCloseTo(one / 4, 2);
  });
});

describe('heads moved off the lines (KI-829)', () => {
  const opts = (o: Partial<Parameters<typeof headsClear>[2]> = {}) => ({ field: field(ROTOR), shape: shapeOf, aspect, keep: new Set<string>(), ok: () => true, ...o });

  it('the least move that takes most of it off, within 6% of the frame, the row saying so', () => {
    const p = scene([actor('a1', 0.45, {})]);
    const before = personContact(p.actors[0]!, MS, opts())!;
    const r = headsClear(p, MS, opts());
    const a = r.params.actors[0]!;
    const after = personContact(a, MS, opts())!;
    expect(r.moved).toEqual(['a1']);
    expect(Math.abs(a.x - 0.45)).toBeGreaterThan(0);
    expect(Math.abs(a.x - 0.45)).toBeLessThanOrEqual(0.06 + 1e-9);
    expect(after).toBeLessThanOrEqual(before * (1 - HEAD_LINES.gain));
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toMatch(/^.+'s head moved off the set's painted lines: \d+% of the frame to the (left|right), its band on them \d+% to \d+% \(KI-829\)$/);
    // Nothing else changed.
    expect({ ...r.params, actors: [{ ...a, x: 0.45 }] }).toEqual(p);
  });

  it('no one kept where they stand, no move the scene refuses, no one whose head is clear; nothing changes', () => {
    const p = scene([actor('a1', 0.45), actor('a2', 0.8)]);
    for (const o of [opts({ keep: new Set(['a1']) }), opts({ ok: () => false }), opts({ field: field([]) })]) {
      const r = headsClear(p, MS, o);
      expect([r.params, r.moved, r.notes]).toEqual([p, [], []]);
    }
  });

  it('the people beside them make room where the scene refuses a move alone, each the least it needs; never past someone kept where they stand', () => {
    // Two standing 0.08 apart either side of a1, two more beyond them 0.1 further: the scene refuses any two closer than 0.08.
    const apart = (_: RenderStageParams, after: RenderStageParams) => {
      const xs = after.actors.map((a) => a.x).sort((u, v) => u - v);
      return xs.every((x, i) => i === 0 || x - xs[i - 1]! >= 0.08 - 1e-9);
    };
    const p = scene([actor('a1', 0.45), actor('a2', 0.53), actor('a3', 0.37), actor('a4', 0.63), actor('a5', 0.27)]);
    const r = headsClear(p, MS, opts({ ok: apart }));
    const xs = Object.fromEntries(r.params.actors.map((a) => [a.id, a.x]));
    const dx = xs.a1! - 0.45;
    expect(dx).not.toBe(0);
    // The next one on the side they moved to steps as far (they stood as close as the scene allows); the one beyond
    // only as far as it must, to within a step; the other side stays.
    const [near, far, nearAt, farAt, other] = dx > 0 ? (['a2', 'a4', 0.53, 0.63, { a3: 0.37, a5: 0.27 }] as const) : (['a3', 'a5', 0.37, 0.27, { a2: 0.53, a4: 0.63 }] as const);
    expect(xs[near]! - nearAt).toBeCloseTo(dx, 9);
    const must = Math.max(0, Math.abs(dx) - 0.02);
    expect(Math.abs(xs[far]! - farAt)).toBeGreaterThanOrEqual(must - 1e-9);
    expect(Math.abs(xs[far]! - farAt)).toBeLessThan(must + HEAD_LINES.push + 1e-9);
    for (const [id, x] of Object.entries(other)) expect(xs[id]).toBe(x);
    expect(r.notes[0]).toMatch(/ making room, /);
    // Both neighbours kept where they stand: no move.
    const held = headsClear(p, MS, opts({ ok: apart, keep: new Set(['a2', 'a3']) }));
    expect(held.moved).toEqual([]);
  });

  it('kept where they stand: those here at the cut, those a later shot of the place needs (by person), anyone seated', () => {
    const sit = 'cast/characters/clerk/sitting.png';
    const p = scene([actor('a1', 0.2), actor('a2', 0.4, { poses: [pose(0, 'cast/characters/pilot/base.png')] }), actor('a3', 0.6, { poses: [pose(0, 'cast/characters/clerk/base.png'), pose(1000, sit)] }), actor('a4', 0.8, { poses: [pose(0, 'cast/characters/judge/base.png')] })]);
    expect([...keptForHeads(p, new Set(['a1']), new Map([['pilot', 0.4]]), (s) => s === sit)].sort()).toEqual(['a1', 'a2', 'a3']);
    // A later shot's need is by person, never by who they are in a shot.
    expect([...keptForHeads(p, new Set(), new Map([['a4', 0.8]]))]).toEqual([]);
    expect([...keptForHeads(p, new Set(), undefined)]).toEqual([]);
  });

  it('the ways to make room: whole steps, at least one, never more than the move nor the one nearer, the least first', () => {
    expect(roomsOf(0, 0.03)).toEqual([[]]);
    const two = roomsOf(2, 0.01);
    expect(two).toEqual([[0.005, 0.005], [0.01, 0.005], [0.01, 0.01]]);
    for (const r of roomsOf(3, 0.06)) {
      expect(r).toHaveLength(3);
      r.forEach((x, j) => {
        expect(x).toBeGreaterThanOrEqual(HEAD_LINES.push - 1e-12);
        expect(x).toBeLessThanOrEqual(j ? r[j - 1]! : 0.06);
      });
    }
    const sums = roomsOf(3, 0.06).map((r) => r.reduce((n, x) => n + x, 0));
    expect(sums).toEqual([...sums].sort((u, v) => u - v));
  });

  it('never puts the head of someone moved with them on the lines', () => {
    // A second boom over where a2 would go, either way.
    const { cx, cy, r } = headAt(0.53);
    const boom2: Line[] = [
      [cx - 150, cy - r - 4, cx + 150, cy - r - 4],
      [0.2 * 960, cy - r - 4, 0.42 * 960, cy - r - 4],
    ];
    const apart = (_: RenderStageParams, after: RenderStageParams) => Math.abs(after.actors[0]!.x - after.actors[1]!.x) >= 0.08 - 1e-9;
    const f = field([...ROTOR, ...boom2]);
    const p = scene([actor('a1', 0.45), actor('a2', 0.53)]);
    const before = personContact(p.actors[1]!, MS, opts({ field: f }))!;
    const res = headsClear(p, MS, opts({ field: f, ok: apart, keep: new Set() }));
    const a2 = res.params.actors.find((a) => a.id === 'a2')!;
    expect(Math.max(personContact(a2, MS, opts({ field: f }))!, HEAD_LINES.over)).toBeLessThanOrEqual(Math.max(before, HEAD_LINES.over));
  });

  // a3, kept where they stand 0.08 left of a1, blocks a move left; the scene refuses any two closer than 0.08, so a move
  // right takes a2 with them, as far.
  const row = () => scene([actor('a1', 0.45), actor('a2', 0.53), actor('a3', 0.37)]);
  const apart = (_: RenderStageParams, after: RenderStageParams) => {
    const xs = after.actors.map((a) => a.x).sort((u, v) => u - v);
    return xs.every((x, i) => i === 0 || x - xs[i - 1]! >= 0.08 - 1e-9);
  };

  it('never puts the head of someone making room on the lines, even where that takes more off than it puts on', () => {
    // Two rings round a1's head (a wheel painted behind it): a 1% move takes most of it off. A boom from over a2's crown
    // to their right: just clear of it where they stand, any step right puts them on it.
    const { cx, cy, r } = headAt(0.45);
    const ring = (rad: number): Line[] =>
      Array.from({ length: 80 }, (_, k) => {
        const [t0, t1] = [((-120 + 3 * k) * Math.PI) / 180, ((-117 + 3 * k) * Math.PI) / 180];
        return [cx + rad * Math.sin(t0), cy - rad * Math.cos(t0), cx + rad * Math.sin(t1), cy - rad * Math.cos(t1)];
      });
    const b = headAt(0.53);
    const o = opts({ field: field([...ring(r + 3), ...ring(r + 8), ...[3, 8].map((u): Line => [b.cx + 4, b.cy - b.r - u, b.cx + 200, b.cy - b.r - u])]), ok: apart, keep: new Set(['a3']) });
    const p = row();
    const [c, was] = [personContact(p.actors[0]!, MS, o)!, personContact(p.actors[1]!, MS, o)!];
    const [c2, now] = [personContact({ ...p.actors[0]!, x: 0.46 }, MS, o)!, personContact({ ...p.actors[1]!, x: 0.54 }, MS, o)!];
    expect(was).toBeLessThan(HEAD_LINES.over);
    // A 1% move with a2 making room 1%: most of it off a1, less than that onto a2, but a2's head on the lines.
    expect(c2).toBeLessThanOrEqual(c * (1 - HEAD_LINES.gain));
    expect(now).toBeGreaterThanOrEqual(HEAD_LINES.over);
    expect(c2 + (now - was) + HEAD_LINES.price * 0.015).toBeLessThan(c);
    const res = headsClear(p, MS, o);
    expect([res.params, res.moved]).toEqual([p, []]);
  });

  it('no move that costs more than it takes off: what is left on the lines and put on others, and how far they all move', () => {
    // A short boom over a1's crown, a 4% move right takes enough of it off; a2 making room walks under another boom,
    // not enough of it to have their head on it.
    const { cx, cy, r } = headAt(0.45);
    const o = opts({ field: field([3, 8].flatMap((u): Line[] => [[cx - 37, cy - r - u, cx + 37, cy - r - u], [548, cy - r - u, 748, cy - r - u]])), ok: apart, keep: new Set(['a3']) });
    const p = row();
    const c = personContact(p.actors[0]!, MS, o)!;
    const [c2, now] = [personContact({ ...p.actors[0]!, x: 0.49 }, MS, o)!, personContact({ ...p.actors[1]!, x: 0.57 }, MS, o)!];
    expect(personContact(p.actors[1]!, MS, o)).toBe(0);
    expect(c2).toBeLessThanOrEqual(c * (1 - HEAD_LINES.gain));
    expect(now).toBeLessThan(HEAD_LINES.over);
    // Less on the lines than before; with how far both move (a1 4%, a2 making room 4%), more than it takes off.
    expect(c2 + now).toBeLessThan(c);
    expect(c2 + now + HEAD_LINES.price * (0.04 + 0.04 / 2)).toBeGreaterThan(c);
    const res = headsClear(p, MS, o);
    expect([res.params, res.moved]).toEqual([p, []]);
  });
});

describe('what a move off the lines keeps (KI-829)', () => {
  const none = { overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0 };
  // Each drawing 0.1 of the frame wide: 0.13 apart leaves 0.03 between their edges, 0.11 leaves 0.01 (under AIR).
  const rules = (o: Partial<MoveRules> = {}): MoveRules => ({ lo: 0.04, hi: 0.96, halfOf: () => 0.05, stillHere: [], faultsOf: () => none, ...o });
  const two = (x1: number, x2: number, o2: Partial<StageActor> = {}, o1: Partial<StageActor> = {}) => scene([actor('a1', x1, o1), actor('a2', x2, o2)]);

  it('the left to right order, and the floor: no one further out past its stretch than they were', () => {
    expect(movesKept(two(0.4, 0.6), two(0.45, 0.6), rules())).toBe(true);
    // Past someone (never on with them, the gap the same): refused.
    const gone = { exit: { atMs: 1000, to: 'left' as const } };
    const late = { enter: { atMs: 2000, from: 'right' as const } };
    expect(movesKept(two(0.4, 0.45, late, gone), two(0.5, 0.45, late, gone), rules())).toBe(false);
    expect(movesKept(two(0.1, 0.6), two(0.03, 0.6), rules())).toBe(false);
    expect(movesKept(two(0.4, 0.97), two(0.4, 0.98), rules())).toBe(false);
    // Out past it already, a move inward (or not as far out) is kept.
    expect(movesKept(two(0.02, 0.6), two(0.03, 0.6), rules())).toBe(true);
    expect(movesKept(two(0.4, 0.98), two(0.4, 0.97), rules())).toBe(true);
  });

  it('no one brought nearer than AIR to someone on stage with them, nor to whoever stood here at the cut', () => {
    expect(movesKept(two(0.4, 0.53), two(0.42, 0.53), rules())).toBe(false);
    expect(movesKept(two(0.4, 0.53), two(0.41, 0.53), rules())).toBe(true);
    // Nearer than AIR already, moved away: kept; never on stage together: kept.
    expect(movesKept(two(0.43, 0.53), two(0.42, 0.53), rules())).toBe(true);
    const gone = { exit: { atMs: 1000, to: 'left' as const } };
    const late = { enter: { atMs: 2000, from: 'right' as const } };
    expect(movesKept(two(0.4, 0.53, late, gone), two(0.42, 0.53, late, gone), rules())).toBe(true);
    // Whoever stood at 0.53 at the end of the shot before: as if on stage with them.
    const one = (x: number) => scene([actor('a1', x)]);
    expect(movesKept(one(0.4), one(0.42), rules({ stillHere: [actor('b1', 0.53)] }))).toBe(false);
    expect(movesKept(one(0.4), one(0.38), rules({ stillHere: [actor('b1', 0.53)] }))).toBe(true);
  });

  it('nothing the spacing counts wrong made worse: overlapping, in front of a large object (or its ends: FRONT-1), in the corner, in a solid thing', () => {
    for (const k of ['overlaps', 'inFront', 'inCorner', 'inSolid', 'atEnds'] as const) {
      const faultsOf = (p: RenderStageParams) => ({ ...none, [k]: p.actors[0]!.x > 0.42 ? 1 : 0 });
      expect(movesKept(two(0.4, 0.7), two(0.44, 0.7), rules({ faultsOf }))).toBe(false);
      expect(movesKept(two(0.44, 0.7), two(0.4, 0.7), rules({ faultsOf }))).toBe(true);
    }
  });
});

describe("the 'heads' check: what is left on the scenes as rendered (KI-829)", () => {
  const scenes = [
    { id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: scene([actor('a1', 0.45, {}), actor('a2', 0.8)]) },
    { id: 'SH002', template: 'stage', startMs: MS, endMs: 2 * MS, params: scene([actor('b1', 0.45)], 'cast/sets/office.png') },
    { id: 'SH003', template: 'motion', startMs: 2 * MS, endMs: 3 * MS, params: {} },
  ];

  it('each head on its set\'s lines, by scene; none where no set was read', () => {
    const fields = new Map([[HANGAR, field(ROTOR)]]);
    const found = headsOnLines(scenes, (bg) => fields.get(bg), shapeOf, aspect)!;
    expect(found.map((f) => [f.scene, f.contact >= HEAD_LINES.over])).toEqual([['SH001', true]]);
    expect(found[0]!.detail).toMatch(/^SH001: .+'s head on the set's painted lines \(\d+% of the band round it\)$/);
    expect(headsOnLines(scenes, () => undefined, shapeOf, aspect)).toBeNull();
    expect(headsOnLines(scenes, (bg) => (bg === HANGAR ? field([]) : undefined), shapeOf, aspect)).toEqual([]);
    expect(headsCheck(found)).toEqual({ name: 'heads', ok: false, detail: expect.stringMatching(/^1 head\(s\) left on the set's painted lines, in 1 shot\(s\): SH001: /) });
    expect(headsCheck([])).toEqual({ name: 'heads', ok: true, detail: "no one's head is on the set's painted lines (a thing's outline along it or ending at it) in any shot" });
    // Information only: never counted against the render.
    expect(INFORMATION_CHECKS).toContain('heads');
  });
});

describe('in the scene builder (KI-829)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  // The hangar's lines: the tail rotor (ROTOR), or those given; its floor where given.
  const build = (shots: PlannedScene[], heads: boolean | readonly Line[] = true, seated?: (sprite: string) => boolean, stand?: Stand) =>
    buildScenes({
      planned: shots,
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(stand ? [[HANGAR, { floorY: stand.y, surfaces: [], stand }]] : []),
      maxHold: 60_000,
      motion: 'calm',
      spriteAspect: aspect,
      places: { rooms: new Map(), vehicles: new Map() },
      ...(heads ? { heads: { field: (bg: string) => (bg === HANGAR ? field(heads === true ? ROTOR : heads) : undefined), shape: shapeOf } } : {}),
      ...(seated ? { seated } : {}),
    });

  it('someone new to the place stands off the lines, the row saying so; the next shot of the place keeps them there', () => {
    const built = build([planned('SH001', 0, scene([actor('a1', 0.45)])), planned('SH002', MS, scene([actor('b1', 0.45)]))]);
    const [one, two] = built.final.map((x) => x.params as RenderStageParams);
    const x = one!.actors[0]!.x;
    expect(x).not.toBeCloseTo(0.45, 3);
    expect(built.reports[0]!.notes.filter((n) => n.includes('KI-829'))).toHaveLength(1);
    expect(two!.actors[0]!.x).toBeCloseTo(x, 3);
    expect(built.reports[1]!.notes.filter((n) => n.includes('KI-829'))).toEqual([]);
    expect(headsOnLines(built.final, (bg) => (bg === HANGAR ? field(ROTOR) : undefined), shapeOf, aspect)).toEqual([]);
  });

  it('nor into the room kept clear around a danger they watch (KI-860)', () => {
    // Off the tail rotor is a step right (0.51), into the clearance of a box at 0.72 (two small figures far right set
    // the scene's size: it reaches 0.54); they go no further right than stands clear of it.
    const BOX = 'cast/props/decoy-plastic-box.png';
    const box = { id: 'p1', sprite: BOX, height: 0.1, keys: [{ atMs: 0, x: 0.72, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' as const };
    const people = () => [actor('a1', 0.45), actor('b1', 0.9, { height: 0.1 }), actor('b2', 0.95, { height: 0.1 })];
    const shot = (props: (typeof box)[]) => {
      const p = RenderStageParams.parse({ ...scene(people()), props });
      return { ...planned('SH001', 0, p), ...(props.length ? { danger: { keys: ['decoy-plastic-box'], watchers: ['a1'], moved: 0, wary: 0, shifted: 0 } } : {}) };
    };
    const xOf = (built: ReturnType<typeof build>) => (built.final[0]!.params as RenderStageParams).actors.find((q) => q.id === 'a1')!.x;
    expect(xOf(build([shot([])]))).toBeCloseTo(0.51, 3);
    const x = xOf(build([shot([box])]));
    expect(x).toBeLessThan(0.505);
    expect(x + (0.5 * 0.5) / (16 / 9) / 2 - (0.72 - clearOf({ height: 0.1 }, dangerScale(people())))).toBeLessThanOrEqual(BODY_IN_FRONT * ((0.5 * 0.5) / (16 / 9)) + 1e-9);
  });

  it('no move brings them nearer than AIR to someone beside them, nor to whoever stood here at the cut and may stay on to walk off', () => {
    // The test drawing is 0.14 of the frame wide: two standing 0.02 apart beyond that have AIR between them, and either
    // move of 1% or more leaves less.
    const w = (0.5 * 0.5) / (16 / 9);
    const [left, right] = [0.45 - w - 0.02, 0.45 + w + 0.02];
    // Each taking a last pose just before the cut: no time to walk off before it (they may stay on to walk off after it).
    const others = (exit: boolean) => [
      actor('b1', left, { poses: [pose(0, 'cast/characters/guard/base.png'), ...(exit ? [] : [pose(MS - 100, 'cast/characters/guard/shrug.png')])], ...(exit ? { exit: { atMs: 1000, to: 'left' as const } } : {}) }),
      actor('b2', right, { poses: [pose(0, 'cast/characters/clerk/base.png'), ...(exit ? [] : [pose(MS - 100, 'cast/characters/clerk/shrug.png')])], ...(exit ? { exit: { atMs: 1000, to: 'right' as const } } : {}) }),
    ];
    // Standing beside them, here since the shot before (so not making room): not moved.
    const beside = build([planned('SH001', 0, scene(others(false))), planned('SH002', MS, scene([...others(false), actor('a1', 0.45)]))]);
    expect((beside.final[1]!.params as RenderStageParams).actors.find((q) => q.id === 'a1')!.x).toBeCloseTo(0.45, 6);
    expect(beside.reports[1]!.notes.filter((n) => n.includes('KI-829'))).toEqual([]);
    // Standing there at the end of the place's shot before, not in this one: not moved either; gone before its end, moved.
    const after = (exit: boolean) => build([planned('SH001', 0, scene(others(exit))), planned('SH002', MS, scene([actor('a1', 0.45)]))]);
    const [kept, moved] = [after(false), after(true)];
    expect((kept.final[1]!.params as RenderStageParams).actors.find((q) => q.id === 'a1')!.x).toBeCloseTo(0.45, 6);
    expect(kept.reports[1]!.notes.filter((n) => n.includes('KI-829'))).toEqual([]);
    expect((moved.final[1]!.params as RenderStageParams).actors.find((q) => q.id === 'a1')!.x).not.toBeCloseTo(0.45, 3);
    expect(moved.reports[1]!.notes.filter((n) => n.includes('KI-829'))).toHaveLength(1);
  });

  it('no move where the spacing found no room for them all, nor where it had to squeeze them', () => {
    // A boom over a1's crown running off to their right: a step left takes it off their head.
    const boomAt = (x: number): Line[] => {
      const { cx, cy, r } = headAt(x);
      return [3, 8].map((u): Line => [cx - 5, cy - r - u, cx + 60, cy - r - u]);
    };
    const a1At = (b: ReturnType<typeof build>) => (b.final[0]!.params as RenderStageParams).actors.find((q) => q.id === 'a1')!.x;
    // Two to a1's right: room for them all, and the boom moves a1. Seven: squeezed past the overlap rule; eleven: no room
    // for them all at all, left where they stand. Neither moves a1.
    for (const [n, note] of [[2, null], [7, /squeezed evenly/], [11, /no room for them all beside each other/]] as const) {
      const crowd = Array.from({ length: n }, (_, k) => actor(`c${k}`, Math.round((0.52 + k * (n > 2 ? 0.04 : 0.2)) * 1000) / 1000, { poses: [pose(0, `cast/characters/p${k}/base.png`)] }));
      const shots = [planned('SH001', 0, scene([actor('a1', 0.45), ...crowd]))];
      const x = a1At(build(shots, false));
      const built = build(shots, boomAt(x));
      const moved = built.reports[0]!.notes.filter((s) => s.includes('KI-829'));
      if (note === null) {
        expect(a1At(built)).toBeLessThan(x);
        expect(moved).toHaveLength(1);
      } else {
        expect(built.reports[0]!.notes.some((s) => note.test(s))).toBe(true);
        expect(a1At(built)).toBe(x);
        expect(moved).toEqual([]);
      }
    }
  });

  it("no move takes anyone past the end of the set's own floor", () => {
    // The hangar's floor from 0.3 across, its people drawn 0.3 of the frame tall: a1 is laid at its left end (KI-694),
    // half their width in from it (under 5% of the frame).
    const stand: Stand = { y: 0.95, x0: 0.3, x1: 0.95, person: 0.3 };
    const shots = [planned('SH001', 0, scene([actor('a1', 0.32)]))];
    const a1Of = (b: ReturnType<typeof build>) => (b.final[0]!.params as RenderStageParams).actors.find((q) => q.id === 'a1')!;
    const moved = (b: ReturnType<typeof build>) => b.reports[0]!.notes.filter((s) => s.includes('KI-829'));
    const plain = a1Of(build(shots, false, undefined, stand));
    expect(plain.height).toBeCloseTo(0.3, 6);
    expect(plain.x - stand.x0).toBeLessThan(0.05);
    // A boom over their crown running off to their right, from 30 or 40 px to their left: a step left takes it off.
    const [cx, cy, r] = [plain.x * 960, (plain.y - plain.height) * 540 + (22 / 200) * plain.height * 540, (20 / 200) * plain.height * 540];
    const boom = (off: number) => [3, 8].map((u): Line => [cx - off, cy - r - u, cx + 300, cy - r - u]);
    // From 30 px: a 4% step takes most of it off, still on the floor. From 40 px: only a step past the floor's end
    // would, so none is taken.
    const near = build(shots, boom(30), undefined, stand);
    expect(a1Of(near).x).toBeLessThan(plain.x);
    expect(a1Of(near).x).toBeGreaterThanOrEqual(stand.x0);
    expect(moved(near)).toHaveLength(1);
    const far = build(shots, boom(40), undefined, stand);
    expect(a1Of(far).x).toBe(plain.x);
    expect(moved(far)).toEqual([]);
  });

  it('someone walking across the place (KI-844) stops short of a spot where their head would be on the lines', () => {
    // a1 stood at 0.75 when the story was last here; this shot's plan walks them to 0.45, under a short beam painted
    // across the crown there (0.43 to 0.47 of the frame).
    const WALKING = 'cast/characters/crew/walking.png';
    const walker = (x: number) => actor('a1', x, { poses: [pose(0), pose(400, WALKING), pose(2400)] });
    const shots = [planned('SH001', 0, scene([actor('a1', 0.75)])), planned('SH002', MS, scene([walker(0.45)]))];
    const beam: Line[] = [3, 8].map((u): Line => [0.43 * 960, crown.cy - crown.r - u, 0.47 * 960, crown.cy - crown.r - u]);
    const a1Of = (b: ReturnType<typeof build>) => (b.final[1]!.params as RenderStageParams).actors.find((q) => q.id === 'a1')!;
    // Without the lines, all the way.
    const plain = a1Of(build(shots, false));
    expect(plain.walk?.from).toBeCloseTo(0.75, 6);
    expect(plain.x).toBeCloseTo(0.45, 6);
    // With them, to the nearest spot clear of them, the shorter walk first.
    const built = build(shots, beam);
    const a1 = a1Of(built);
    expect(a1.walk?.from).toBeCloseTo(0.75, 6);
    expect(a1.x).toBeGreaterThan(0.45);
    expect(a1.x - 0.45).toBeLessThanOrEqual(0.06 + 1e-9);
    expect(personContact(a1, MS, { field: field(beam), shape: shapeOf, aspect })!).toBeLessThan(HEAD_LINES.over);
    expect(personContact({ ...a1, x: 0.45, walk: undefined }, MS, { field: field(beam), shape: shapeOf, aspect })!).toBeGreaterThanOrEqual(HEAD_LINES.over);
  });

  it('without the lines, or in a set not read, or seated, no one is moved for them', () => {
    const shots = [planned('SH001', 0, scene([actor('a1', 0.45)]))];
    const plain = build(shots, false).final[0]!.params as RenderStageParams;
    for (const b of [build([planned('SH001', 0, scene([actor('a1', 0.45)], 'cast/sets/office.png'))]), build(shots, true, () => true)]) {
      expect((b.final[0]!.params as RenderStageParams).actors[0]!.x).toBe(plain.actors[0]!.x);
      expect(b.reports[0]!.notes.filter((n) => n.includes('KI-829'))).toEqual([]);
    }
  });
});
