import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodeMouthLevels,
  encodeMouthLevels,
  MOUTH_LEVEL,
  NARRATOR_FRAMING,
  narratorZone,
  PRESENTER_EXPRESSIONS,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_MOUTH_KEYS,
  PRESENTER_POSE_FILES,
  PRESENTER_POSES,
  presenterMascotFilesIn,
  type RenderNarrator,
} from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  ARM_POLICIES,
  buildMascotRig,
  changeSpan,
  findById,
  FIGURE_BOX,
  HALO,
  type MascotSources,
  PRESENTER_MOTION,
  presenterFrame,
  presenterTimeline,
  RIG_CHANGES,
  rigChanges,
  RIG_MOVING_IDS,
  squashOf,
  rigMotion,
  type RigMotion,
  rigTransforms,
} from './mascot-rig.ts';
import {
  ART_REACH,
  artReach,
  blinkAt,
  blinksClearOf,
  blinkStarts,
  bodyLimits,
  bodyOrigin,
  bodyStyle,
  eyesBase,
  eyesPivot,
  eyesTransform,
  HEAD_REACH,
  headReach,
  LIVING_MOTION,
  livingTimeline,
  movedBox,
  movedReach,
  narratorBody,
  settleShape,
  shutEyes,
} from './narrator-motion.ts';
import { narratorBox, narratorLife, narratorTimeline, narratorWindowFrames, settleAtEntries } from './narrator-overlay.tsx';

/**
 * The narrator's living motion (SW-031): drawn only for a spec whose narrator
 * carries `motion`, a function of the frame alone, never out of his reserved
 * corner (so never over the captions, which keep clear of it), never still
 * for more than about two seconds, settling where each sentence ends, and
 * blinking only on faces whose eyes can. The pixels are narrator.int's.
 */

const MASCOT = fileURLToPath(new URL('../../../../brand/say-what/mascot/', import.meta.url));
const read = (rel: string) => readFileSync(join(MASCOT, rel), 'utf8');
const rig = buildMascotRig({
  master: read('mascot_front.svg'),
  heads: Object.fromEntries(PRESENTER_HEAD_EXPRESSIONS.map((e) => [e, read(`heads/head_${e}.svg`)])) as MascotSources['heads'],
  poses: Object.fromEntries(PRESENTER_POSE_FILES.map((p) => [p, read(`poses/pose_${p}.svg`)])) as MascotSources['poses'],
  mouths: Object.fromEntries(PRESENTER_MOUTH_KEYS.map((k) => [k, read(`mouths/${k}.svg`)])) as MascotSources['mouths'],
});

const FPS = 30;
const FRAMES = 30 * FPS;

/** Speech: phrases of open and half mouths with quiet gaps (so the rig nods), silence after 20 s. */
const speech = (() => {
  const levels = new Uint8Array(FRAMES).fill(MOUTH_LEVEL.rest);
  for (let f = 15; f < 20 * FPS; f++) {
    const inPhrase = f % 70 < 52;
    levels[f] = inPhrase ? (f % 6 < 2 ? MOUTH_LEVEL.open : f % 6 < 4 ? MOUTH_LEVEL.half : MOUTH_LEVEL.closed) : MOUTH_LEVEL.rest;
  }
  return levels;
})();

const SENTENCE_ENDS = [2300, 5100, 8800, 12_400, 16_000, 19_500];

const narrator = (o: Partial<RenderNarrator> = {}): RenderNarrator => ({
  files: presenterMascotFilesIn('mascot'),
  height: 0.42,
  windows: [{ fromMs: 0, toMs: 30_000, enter: 'cut', exit: 'cut', halo: false }],
  track: [
    { fromMs: 0, expression: 'default', pose: 'front' },
    { fromMs: 6000, expression: 'skeptical', pose: 'front' },
    { fromMs: 11_000, expression: 'excited', pose: 'presenting' },
  ],
  mouth: { levels: encodeMouthLevels(speech) },
  motion: { sentenceEndsMs: SENTENCE_ENDS },
  ...o,
});

const living = (n = narrator(), width = 1920, height = 1080) => {
  const box = narratorBox(n, width, height);
  const windows = narratorWindowFrames(n.windows, FPS);
  const tl = narratorTimeline(n, windows, FRAMES, FPS);
  const life = narratorLife(n.motion!, tl);
  const limits = bodyLimits(box, n, width, height);
  const squash = (f: number) => presenterFrame(tl, f).squash;
  return { box, tl, life, limits, body: (f: number) => narratorBody(life, tl, f, limits, squash(f)), squash };
};

describe('the gate', () => {
  it('without motion his timeline is exactly the one he always had', () => {
    const n = narrator({ motion: undefined });
    delete (n as Partial<RenderNarrator>).motion;
    const windows = narratorWindowFrames(n.windows, FPS);
    const raw = presenterTimeline(n.track, decodeMouthLevels(n.mouth.levels), FRAMES, FPS);
    expect(narratorTimeline(n, windows, FRAMES, FPS)).toEqual({ ...raw, beats: settleAtEntries(raw.beats, windows) });
    // The rig's own default is PRESENTER_MOTION's, to the bit.
    expect(rigMotion(speech, FRAMES, FPS)).toEqual(rigMotion(speech, FRAMES, FPS, PRESENTER_MOTION));
  });

  it('a blink of 0 changes no face, and a presenter scene has one only where its spec asks for it (KI-983)', () => {
    for (const e of PRESENTER_EXPRESSIONS) expect(eyesTransform(rig.faces[e].group, 0)).toBeUndefined();
    const presenter = readFileSync(fileURLToPath(new URL('./presenter.tsx', import.meta.url)), 'utf8');
    // Without the flag the presenter scene's list of blinks is empty, and an empty list is a blink of 0 at every frame.
    expect(presenter).toContain('params.blink ? presenterBlinks(tl) : []');
    expect(presenter.match(/<Mascot [^>]*\/>/g)).toEqual([expect.stringContaining('blink={blinkAt({ blinks }, frame)}')]);
    for (const f of [0, 1, 42, 9000]) expect(blinkAt({ blinks: [] }, f)).toBe(0);
  });
});

describe('living', () => {
  const { box, tl, life, limits, body } = living();

  it('is a function of the frame alone (any order, any number of times)', () => {
    const order = Array.from({ length: FRAMES }, (_, i) => (i * 7919) % FRAMES);
    const once = order.map((f) => [f, body(f), blinkAt(life, f)] as const);
    const again = living();
    for (const [f, b, k] of once) {
      expect(again.body(f)).toEqual(b);
      expect(blinkAt(again.life, f)).toBe(k);
    }
    expect(bodyStyle(box, body(123), -4)).toEqual(bodyStyle(again.box, again.body(123), -4));
  });

  it('draws the rig larger than the presenter, within its own bounds', () => {
    const heads = tl.motion.map((m) => Math.abs(m.head));
    const antennae = tl.motion.flatMap((m) => [Math.abs(m.antennaRight), Math.abs(m.antennaLeft)]);
    expect(Math.max(...heads)).toBeGreaterThan(PRESENTER_MOTION.nodDeg);
    expect(Math.max(...heads)).toBeLessThanOrEqual(LIVING_MOTION.rig.nodDeg + LIVING_MOTION.settleNodDeg + 1e-9);
    expect(Math.max(...antennae)).toBeGreaterThan(PRESENTER_MOTION.antennaDeg);
    expect(Math.max(...antennae)).toBeLessThanOrEqual(LIVING_MOTION.rig.antennaDeg);
  });

  it('bobs a few px, leans a degree or so, and the antennae wobble', () => {
    const ys = Array.from({ length: FRAMES }, (_, f) => body(f).y);
    const degs = Array.from({ length: FRAMES }, (_, f) => body(f).deg);
    expect(Math.min(...ys)).toBeLessThan(-2.5);
    expect(Math.min(...ys)).toBeGreaterThan(-5);
    expect(Math.max(...degs) - Math.min(...degs)).toBeGreaterThan(1.2);
    expect(Math.max(...degs)).toBeLessThanOrEqual(limits.right);
    expect(Math.min(...degs)).toBeGreaterThanOrEqual(-limits.left);
  });

  it('is never still for more than about 2 s, talking or silent', () => {
    // The top of his head (px), as the body moves it, plus the antennae's angle: some part moves at least a px in every 2 s.
    const o = bodyOrigin(box);
    const top = { x: box.left + 500 * box.unit, y: box.top + 300 * box.unit };
    const at = (f: number) => {
      const b = body(f);
      const a = (b.deg * Math.PI) / 180;
      const [dx, dy] = [top.x - o.x, top.y - o.y];
      return { x: o.x + dx * Math.cos(a) - dy * Math.sin(a), y: o.y + dx * Math.sin(a) + dy * Math.cos(a) + b.y, antenna: tl.motion[f]!.antennaRight };
    };
    const span = 2 * FPS;
    for (let f0 = 0; f0 + span <= FRAMES; f0 += 5) {
      const pts = Array.from({ length: span }, (_, k) => at(f0 + k));
      const moved = Math.max(Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.y)) - Math.min(...pts.map((p) => p.y)));
      expect(moved, `frames ${f0}..${f0 + span}`).toBeGreaterThan(1);
    }
  });

  it('settles where a sentence ends: a dip, a nod, the sway eased', () => {
    const end = Math.round((SENTENCE_ENDS[1]! * FPS) / 1000);
    const peak = end + LIVING_MOTION.settleRiseFrames;
    expect(life.settle[peak]).toBeCloseTo(1, 5);
    expect(life.settle[end - 1]).toBe(0);
    expect(life.settle[end + LIVING_MOTION.settleFrames]).toBe(0);
    // Against the same frame with no sentence ending there.
    const calm = living(narrator({ motion: { sentenceEndsMs: [] } }));
    expect(body(peak).y).toBeGreaterThan(calm.body(peak).y + 2);
    expect(tl.motion[peak]!.head).toBeCloseTo(calm.tl.motion[peak]!.head + LIVING_MOTION.settleNodDeg, 6);
    expect(settleShape(-1)).toBe(0);
    expect(settleShape(LIVING_MOTION.settleFrames)).toBe(0);
  });

  it('leans into the picture on a nod', () => {
    const f = tl.motion.findIndex((m) => m.nodLift > 0.99);
    expect(f).toBeGreaterThan(0);
    const still = living(narrator({ mouth: { levels: encodeMouthLevels(new Uint8Array(FRAMES).fill(MOUTH_LEVEL.rest)) } }));
    expect(body(f).deg - still.body(f).deg).toBeCloseTo(LIVING_MOTION.stressDeg * tl.motion[f]!.nodLift, 1);
  });
});

describe('his corner', () => {
  const sizes = [
    [1920, 1080],
    [1280, 720],
    [1080, 1920],
    [1080, 1080],
  ] as const;
  for (const [w, h] of sizes) {
    for (const height of [0.3, 0.42, 0.5]) {
      it(`keeps him inside his corner, towards the picture and the captions halo and all (${w}×${h}, height ${height})`, () => {
        const n = narrator({ height });
        const { box, body, limits, squash } = living(n, w, h);
        const r = narratorZone(height, w / h).reserved;
        const corner = { x1: r.x1 * w, y0: r.y0 * h };
        let lean = 0;
        let rise = 0;
        for (let f = 0; f < FRAMES; f++) {
          const b = body(f);
          lean = Math.max(lean, Math.abs(b.deg));
          rise = Math.max(rise, -b.y);
          // Right and up (the picture, the captions' inset): his whole reach, the halo included, inside the reserved corner,
          // squashed and stretched by a pose change too (NARR-1).
          for (const p of movedReach(box, b, true, squash(f))) {
            expect(p.x, `frame ${f}`).toBeLessThanOrEqual(corner.x1 + 1e-6);
            expect(p.y, `frame ${f}`).toBeGreaterThanOrEqual(corner.y0 - 1e-6);
          }
          // Left and down (the frame's edges): his art inside the frame.
          for (const p of movedReach(box, b, false, squash(f))) {
            expect(p.x, `frame ${f}`).toBeGreaterThanOrEqual(-1e-6);
            expect(p.y, `frame ${f}`).toBeLessThanOrEqual(h + 1e-6);
          }
        }
        // And he still moves there (in a portrait frame the corner's margin leaves him less lean into the picture).
        expect(limits.left + limits.right).toBeGreaterThan(w > h ? 2 : 1);
        expect(lean).toBeGreaterThan(0.5);
        expect(rise).toBeGreaterThan(1);
      });
    }
  }

  it('keeps him inside his corner and the frame through a pose change at any frame: the squash and the stretch about his soles (NARR-1)', () => {
    const extremes = RIG_CHANGES.pose.dip.map(squashOf);
    for (const [w, h] of sizes) {
      for (const n of [narrator(), narrator({ scale: 1.4, bleed: { left: 0.1, below: 0.18 } })]) {
        const { box, tl, life, limits } = living(n, w, h);
        const r = narratorZone(n, w / h).reserved;
        const corner = { x1: r.x1 * w, y0: r.y0 * h };
        const bleeds = 'bleed' in n;
        for (let f = 0; f < FRAMES; f += 2) {
          for (const sq of extremes) {
            const b = narratorBody(life, tl, f, limits, sq);
            for (const p of movedBox(box, b, artReach(box, true), sq)) {
              expect(p.x, `${w}×${h} frame ${f}`).toBeLessThanOrEqual(corner.x1 + 1e-6);
              expect(p.y, `${w}×${h} frame ${f}`).toBeGreaterThanOrEqual(corner.y0 - 1e-6);
            }
            for (const p of bleeds ? movedBox(box, b, headReach(box), sq) : movedReach(box, b, false, sq)) {
              expect(p.x, `${w}×${h} frame ${f}`).toBeGreaterThanOrEqual(-1e-6);
              expect(p.y, `${w}×${h} frame ${f}`).toBeLessThanOrEqual(h + 1e-6);
            }
          }
        }
        // Without a squash the bounds are the ones he always had.
        expect(narratorBody(life, tl, 100, limits, { x: 1, y: 1 })).toEqual(narratorBody(life, tl, 100, limits));
      }
    }
  });

  it("the larger rig stays inside the figure's box: the antenna tips at full sway under the largest nod", () => {
    const tips = ['antenna-right-tip-shade', 'antenna-left-tip-shade'].map((id) => findById(rig.poses.front, id)!);
    const maxHead = LIVING_MOTION.rig.nodDeg + LIVING_MOTION.settleNodDeg;
    const rot = ([x, y]: readonly [number, number], [px, py]: readonly [number, number], deg: number) => {
      const a = (deg * Math.PI) / 180;
      return [px + (x - px) * Math.cos(a) - (y - py) * Math.sin(a), py + (x - px) * Math.sin(a) + (y - py) * Math.cos(a)] as const;
    };
    tips.forEach((tip, i) => {
      const base = i === 0 ? rig.pivots.antennaRight : rig.pivots.antennaLeft;
      for (const a of [-LIVING_MOTION.rig.antennaDeg, LIVING_MOTION.rig.antennaDeg]) {
        for (const h of [-maxHead, maxHead]) {
          const c = rot(rot([+tip.attrs.cx!, +tip.attrs.cy!], base, a), rig.pivots.neck, h);
          const radius = +tip.attrs.r!;
          expect(c[1] - radius).toBeGreaterThanOrEqual(FIGURE_BOX.y0);
          expect(c[0] - radius).toBeGreaterThanOrEqual(FIGURE_BOX.x0);
          expect(c[0] + radius).toBeLessThanOrEqual(FIGURE_BOX.x1);
        }
      }
    });
  });
});

describe('bigger and a bit off the screen (SW-031)', () => {
  /** Say What?'s (modules/channel's SAY_WHAT_NARRATOR_FRAMING). */
  const FRAMED = { scale: 1.4, bleed: { left: 0.1, below: 0.18 } } as const;
  const rot = ([x, y]: readonly [number, number], [px, py]: readonly [number, number], deg: number) => {
    const a = (deg * Math.PI) / 180;
    return [px + (x - px) * Math.cos(a) - (y - py) * Math.sin(a), py + (x - px) * Math.sin(a) + (y - py) * Math.cos(a)] as const;
  };

  it("HEAD_REACH holds his face (the screen and its outline) and his antennae's tips under the rig's largest nod, its antenna sway and the breath's rise", () => {
    const master = read('mascot_front.svg');
    const screen = /<path id="screen-shape" d="([^"]+)"/.exec(master)![1]!.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    const outline = +/<use id="screen-outline"[^>]*stroke-width="(\d+)"/.exec(master)![1]! / 2;
    const xs = screen.filter((_, i) => i % 2 === 0);
    const ys = screen.filter((_, i) => i % 2 === 1);
    const face = [
      [Math.min(...xs) - outline, Math.min(...ys) - outline],
      [Math.max(...xs) + outline, Math.min(...ys) - outline],
      [Math.max(...xs) + outline, Math.max(...ys) + outline],
      [Math.min(...xs) - outline, Math.max(...ys) + outline],
    ] as const;
    const maxHead = LIVING_MOTION.rig.nodDeg + LIVING_MOTION.settleNodDeg;
    // The breath lifts the head by at most (hips − neck) × breathScale.
    const rise = (rig.pivots.hips[1] - rig.pivots.neck[1]) * LIVING_MOTION.rig.breathScale;
    const inside = (x: number, y: number, r: number) => {
      expect(x - r).toBeGreaterThanOrEqual(HEAD_REACH.x0);
      expect(x + r).toBeLessThanOrEqual(HEAD_REACH.x1);
      expect(y - r - rise).toBeGreaterThanOrEqual(HEAD_REACH.y0);
      expect(y + r).toBeLessThanOrEqual(HEAD_REACH.y1);
    };
    for (const h of [-maxHead, 0, maxHead]) {
      for (const c of face) inside(...rot(c, rig.pivots.neck, h), 0);
      ['antenna-right-tip-outline', 'antenna-left-tip-outline'].forEach((id, i) => {
        const tip = findById(rig.poses.front, id)!;
        const base = i === 0 ? rig.pivots.antennaRight : rig.pivots.antennaLeft;
        for (const a of [-LIVING_MOTION.rig.antennaDeg, 0, LIVING_MOTION.rig.antennaDeg]) inside(...rot(rot([+tip.attrs.cx!, +tip.attrs.cy!], base, a), rig.pivots.neck, h), +tip.attrs.r! + +tip.attrs['stroke-width']! / 2);
      });
    }
  });

  it("ART_REACH holds all of his art, the master and every pose, under the living rig's largest nod, antenna and arm sway, gesture and breath; his larger corner reserves it with the halo", { timeout: 60_000 }, async () => {
    const P = 200;
    const head = LIVING_MOTION.rig.nodDeg + LIVING_MOTION.settleNodDeg;
    const seen = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const pose of PRESENTER_POSES) {
      const src = read(pose === 'front' ? 'mascot_front.svg' : `poses/pose_${pose}.svg`);
      const inner = src.slice(src.indexOf('>', src.indexOf('<svg')) + 1, src.lastIndexOf('</svg>'));
      // Every extreme at once, drawn over one another on a canvas padded by P (the rig draws him with overflow visible).
      const copies: string[] = [];
      const { periodSec } = ARM_POLICIES[pose];
      for (const h of [-head, head])
        for (const a of [-LIVING_MOTION.rig.antennaDeg, LIVING_MOTION.rig.antennaDeg])
          for (const nodLift of [0, 1])
            for (const t of [periodSec / 4, (3 * periodSec) / 4]) {
              const motion: RigMotion = { head: h, antennaRight: a, antennaLeft: a, breath: 1 + LIVING_MOTION.rig.breathScale, nodLift };
              const tr = rigTransforms(rig.pivots, pose, motion, t);
              copies.push(RIG_MOVING_IDS.reduce((s, id) => s.replace(`<g id="${id}"`, `<g id="${id}" transform="${tr[id]}"`), inner));
            }
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${-P} ${-P} ${1000 + 2 * P} ${1400 + 2 * P}" width="${1000 + 2 * P}" height="${1400 + 2 * P}">${copies.join('')}</svg>`;
      const { data, info } = await sharp(Buffer.from(svg), { density: 72 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          if (data[(y * info.width + x) * 4 + 3]! <= 8) continue;
          seen.x0 = Math.min(seen.x0, x - P);
          seen.y0 = Math.min(seen.y0, y - P);
          seen.x1 = Math.max(seen.x1, x + 1 - P);
          seen.y1 = Math.max(seen.y1, y + 1 - P);
        }
      }
    }
    // Inside it, and close to it (wider than FIGURE_BOX, which sizes and places him).
    expect(seen.x0).toBeGreaterThanOrEqual(ART_REACH.x0);
    expect(seen.y0).toBeGreaterThanOrEqual(ART_REACH.y0);
    expect(seen.x1).toBeLessThanOrEqual(ART_REACH.x1);
    expect(seen.y1).toBeLessThanOrEqual(ART_REACH.y1);
    for (const k of ['x0', 'y0', 'x1', 'y1'] as const) expect(Math.abs(seen[k] - ART_REACH[k]), k).toBeLessThanOrEqual(6);
    expect(seen.x1).toBeGreaterThan(FIGURE_BOX.x1 + 100);
    // Core's reach (shares of FIGURE_BOX's width and height) holds it with the halo, with under 3 units to spare.
    const halo = 2 * HALO.widthUnits;
    const right = FIGURE_BOX.x1 + NARRATOR_FRAMING.reach.right * (FIGURE_BOX.x1 - FIGURE_BOX.x0);
    const top = FIGURE_BOX.y0 - NARRATOR_FRAMING.reach.top * (FIGURE_BOX.y1 - FIGURE_BOX.y0);
    expect(right).toBeGreaterThanOrEqual(ART_REACH.x1 + halo);
    expect(right - (ART_REACH.x1 + halo)).toBeLessThan(3);
    expect(top).toBeLessThanOrEqual(ART_REACH.y0 - halo);
    expect(ART_REACH.y0 - halo - top).toBeLessThan(3);
  });

  it('crops him where the owner asked: his lower legs and feet below the frame, a little of his left side; his head about 248 px', () => {
    const box = narratorBox({ height: 0.42, ...FRAMED }, 1920, 1080);
    // The frame's edges in master units: the bottom between the hoodie's hem (1057) and the shoes (1170), across his trousers.
    const bottom = (1080 - box.top) / box.unit;
    expect(bottom).toBeGreaterThan(1100);
    expect(bottom).toBeLessThan(1170);
    // The left edge inside the casing's side panel (its outline from 169), well short of the screen (281) and the antennae.
    const left = -box.left / box.unit;
    expect(left).toBeGreaterThan(169);
    expect(left).toBeLessThan(HEAD_REACH.x0);
    // The casing (500 units with its outline) at 1080p: about 248 px, from about 177.
    expect(500 * box.unit).toBeGreaterThan(240);
    expect(500 * box.unit).toBeLessThan(250);
    expect(500 * narratorBox(0.42, 1920, 1080).unit).toBeCloseTo(177, 0);
  });

  const sizes = [
    [1920, 1080],
    [1280, 720],
    [1080, 1920],
    [1080, 1080],
  ] as const;
  for (const [w, h] of sizes) {
    it(`keeps his face and antennae on screen, and his whole reach inside his larger corner, at every frame (${w}×${h})`, () => {
      const n = narrator(FRAMED);
      const { box, body, limits, squash } = living(n, w, h);
      const r = narratorZone(n, w / h).reserved;
      const corner = { x1: r.x1 * w, y0: r.y0 * h };
      let lean = 0;
      let rise = 0;
      for (let f = 0; f < FRAMES; f++) {
        const b = body(f);
        lean = Math.max(lean, Math.abs(b.deg));
        rise = Math.max(rise, -b.y);
        for (const p of movedBox(box, b, artReach(box, true), squash(f))) {
          expect(p.x, `frame ${f}`).toBeLessThanOrEqual(corner.x1 + 1e-6);
          expect(p.y, `frame ${f}`).toBeGreaterThanOrEqual(corner.y0 - 1e-6);
        }
        for (const p of movedBox(box, b, headReach(box), squash(f))) {
          expect(p.x, `frame ${f}`).toBeGreaterThanOrEqual(0);
          expect(p.x, `frame ${f}`).toBeLessThanOrEqual(w);
          expect(p.y, `frame ${f}`).toBeGreaterThanOrEqual(0);
          expect(p.y, `frame ${f}`).toBeLessThanOrEqual(h);
        }
      }
      // His art runs past the frame's left and bottom edges, and he still moves.
      expect(movedReach(box, body(0), false).some((p) => p.x < 0)).toBe(true);
      expect(movedReach(box, body(0), false).some((p) => p.y > h)).toBe(true);
      expect(limits.left).toBeGreaterThan(0.5);
      expect(lean).toBeGreaterThan(0.5);
      expect(rise).toBeGreaterThan(1);
    });
  }

  it('the gate: without the settings his box and bounds are the ones he always had', () => {
    for (const [w, h] of sizes) {
      expect(narratorBox({ height: 0.42 }, w, h)).toEqual(narratorBox(0.42, w, h));
      const box = narratorBox(0.42, w, h);
      expect(bodyLimits(box, narrator(), w, h)).toEqual(bodyLimits(box, 0.42, w, h));
    }
  });
});

describe('the blink', () => {
  it(`comes every ${LIVING_MOTION.blinkGapSec[0]}–${LIVING_MOTION.blinkGapSec[1]} s, the same every time`, () => {
    const starts = blinkStarts(60 * FPS, FPS);
    expect(starts[0]).toBe(Math.round(LIVING_MOTION.blinkFirstSec * FPS));
    for (let i = 1; i < starts.length; i++) {
      const gap = (starts[i]! - starts[i - 1]!) / FPS;
      expect(gap).toBeGreaterThanOrEqual(LIVING_MOTION.blinkGapSec[0] - 1 / FPS);
      expect(gap).toBeLessThanOrEqual(LIVING_MOTION.blinkGapSec[1] + 1 / FPS);
    }
    expect(new Set(starts.slice(1).map((s, i) => s - starts[i]!)).size).toBeGreaterThan(3);
    expect(blinkStarts(60 * FPS, FPS)).toEqual(starts);
    const life = { blinks: starts };
    const s = starts[2]!;
    expect([s - 1, s, s + 1, s + 2, s + 3, s + 4, s + 5].map((f) => blinkAt(life, f))).toEqual([0, ...LIVING_MOTION.blinkShape, 0]);
  });

  it('keeps clear of a change of face or pose: a blink cut counts as a blink, so none lands within blinkClearSec of one (NARR-1)', () => {
    const all = blinkStarts(FRAMES, FPS);
    // A face change 12 frames after a natural blink would start, a pose change 20 frames before another.
    const ms = (f: number) => (f * 1000) / FPS;
    const { tl, life } = living(
      narrator({
        track: [
          { fromMs: 0, expression: 'default', pose: 'front' },
          { fromMs: ms(all[2]! + 12), expression: 'skeptical', pose: 'front' },
          { fromMs: ms(all[5]! - 20), expression: 'excited', pose: 'presenting' },
        ],
      }),
    );
    const changes = rigChanges(tl.beats, tl.frames);
    expect(changes.map((c) => c.kind)).toEqual(['face', 'pose']);
    const clear = LIVING_MOTION.blinkClearSec * FPS;
    const near = (b: number) => changes.some((c) => {
      const span = changeSpan(c);
      return b <= span.to + clear && b + LIVING_MOTION.blinkShape.length - 1 >= span.from - clear;
    });
    // Only the blinks beside a change go; the others keep their frames, and none comes within a second of a change.
    expect(life.blinks).toEqual(all.filter((b) => !near(b)));
    expect(all.filter((b) => !life.blinks.includes(b))).toEqual([all[2], all[5]]);
    for (const b of life.blinks) expect(near(b), `blink at ${b}`).toBe(false);
    // His eyes at every frame: shut by a change, or by a natural blink, never both at once.
    for (let f = 0; f < FRAMES; f++) expect(presenterFrame(tl, f).eyes > 0 && blinkAt(life, f) > 0, `frame ${f}`).toBe(false);
    // Without changes the blinks are the natural ones, as before.
    expect(blinksClearOf(all, [], FPS)).toEqual(all);
    expect(livingTimeline({ sentenceEndsMs: [] }, FRAMES, FPS).blinks).toEqual(all);
    // A blink cut is shaped as a blink: the same closure frame by frame.
    expect(RIG_CHANGES.face.eyes).toEqual(LIVING_MOTION.blinkShape);
    expect(RIG_CHANGES.eyesShut).toBe(LIVING_MOTION.blinkShut);
  });

  it('a change shuts every face’s eyes, the excited face’s arcs too: filled eyes squeezed as a blink squeezes them, the arcs flattened onto their base line with their stroke (NARR-1)', () => {
    for (const e of PRESENTER_EXPRESSIONS) {
      const face = rig.faces[e].group;
      expect(shutEyes(face, 0), e).toBeNull();
      const shut = shutEyes(face, 1);
      expect(shut, e).not.toBeNull();
      if (e === 'excited') {
        expect(shut && 'eyes' in shut).toBe(true);
        continue;
      }
      // The same squeeze as the natural blink at every closure.
      for (const k of [0.2, 0.5, 1]) expect(shutEyes(face, k), `${e} ${k}`).toEqual({ transform: eyesTransform(face, k) });
    }
    const excited = rig.faces.excited.group;
    expect(eyesBase(excited)).toBe(466);
    expect(eyesBase(rig.faces.default.group)).toBeNull();
    const open = findById(excited, 'eyes')!;
    const shut = shutEyes(excited, 1) as { eyes: typeof open };
    // The group keeps its stroke and its paths' ids; only their heights change, onto the base line.
    expect(shut.eyes.attrs).toEqual(open.attrs);
    const ys = (g: typeof open) => g.children.flatMap((c) => ('attrs' in c ? (c.attrs.d!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter((_, i) => i % 2 === 1) : []));
    const xs = (g: typeof open) => g.children.flatMap((c) => ('attrs' in c ? (c.attrs.d!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter((_, i) => i % 2 === 0) : []));
    expect(xs(shut.eyes)).toEqual(xs(open));
    expect(Math.max(...ys(shut.eyes))).toBe(466);
    // Open, the arcs rise 92 units above their base; shut, a tenth of that.
    expect(466 - Math.min(...ys(open))).toBe(92);
    expect(466 - Math.min(...ys(shut.eyes))).toBeCloseTo(9.2, 6);
    expect(shut.eyes.children.filter((c) => 'attrs' in c).map((c) => (c as typeof open).attrs.id)).toEqual(['eye-right', 'eye-left']);
    // The natural blink still leaves the excited face's eyes alone.
    expect(eyesTransform(excited, 1)).toBeUndefined();
  });

  it('closes the filled eyes about their middle, and never the excited face’s outlined arcs', () => {
    expect(eyesPivot(rig.faces.default.group)).toBe(482);
    expect(eyesPivot(rig.faces.neutral.group)).toBe(488);
    expect(eyesPivot(rig.faces.excited.group)).toBeNull();
    for (const e of ['default', 'neutral', 'shocked', 'skeptical', 'thinking', 'investigating'] as const) expect(eyesPivot(rig.faces[e].group), e).not.toBeNull();
    // At the pivot the squeeze leaves the line where it is: y·(1 − k) + k·y = y.
    expect(eyesTransform(rig.faces.default.group, 1)).toBe(`translate(0 ${+(482 * 0.9).toFixed(4)}) scale(1 0.1)`);
    expect(eyesTransform(rig.faces.excited.group, 1)).toBeUndefined();
  });
});
