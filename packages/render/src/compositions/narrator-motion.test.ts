import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodeMouthLevels,
  encodeMouthLevels,
  MOUTH_LEVEL,
  narratorZone,
  PRESENTER_EXPRESSIONS,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_MOUTH_KEYS,
  PRESENTER_POSE_FILES,
  presenterMascotFilesIn,
  type RenderNarrator,
} from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildMascotRig, findById, FIGURE_BOX, type MascotSources, PRESENTER_MOTION, presenterTimeline, rigMotion } from './mascot-rig.ts';
import {
  blinkAt,
  blinkStarts,
  bodyLimits,
  bodyOrigin,
  bodyStyle,
  eyesPivot,
  eyesTransform,
  LIVING_MOTION,
  livingTimeline,
  movedReach,
  narratorBody,
  settleShape,
} from './narrator-motion.ts';
import { narratorBox, narratorTimeline, narratorWindowFrames, settleAtEntries } from './narrator-overlay.tsx';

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
  const box = narratorBox(n.height, width, height);
  const windows = narratorWindowFrames(n.windows, FPS);
  const tl = narratorTimeline(n, windows, FRAMES, FPS);
  const life = livingTimeline(n.motion!, FRAMES, FPS);
  const limits = bodyLimits(box, n.height, width, height);
  return { box, tl, life, limits, body: (f: number) => narratorBody(life, tl, f, limits) };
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

  it('a blink of 0 changes no face, and the presenter scenes never pass one', () => {
    for (const e of PRESENTER_EXPRESSIONS) expect(eyesTransform(rig.faces[e].group, 0)).toBeUndefined();
    const presenter = readFileSync(fileURLToPath(new URL('./presenter.tsx', import.meta.url)), 'utf8');
    // Only the narrator overlay draws a blink: the presenter scene's <Mascot> has no blink prop.
    expect(presenter.match(/<Mascot [^>]*\/>/g)!.every((m) => !m.includes('blink'))).toBe(true);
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
        const { box, body, limits } = living(n, w, h);
        const r = narratorZone(height, w / h).reserved;
        const corner = { x1: r.x1 * w, y0: r.y0 * h };
        let lean = 0;
        let rise = 0;
        for (let f = 0; f < FRAMES; f++) {
          const b = body(f);
          lean = Math.max(lean, Math.abs(b.deg));
          rise = Math.max(rise, -b.y);
          // Right and up (the picture, the captions' inset): his whole reach, the halo included, inside the reserved corner.
          for (const p of movedReach(box, b, true)) {
            expect(p.x, `frame ${f}`).toBeLessThanOrEqual(corner.x1 + 1e-6);
            expect(p.y, `frame ${f}`).toBeGreaterThanOrEqual(corner.y0 - 1e-6);
          }
          // Left and down (the frame's edges): his art inside the frame.
          for (const p of movedReach(box, b, false)) {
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
