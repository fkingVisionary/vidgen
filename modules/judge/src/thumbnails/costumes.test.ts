import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SAY_WHAT_COSTUME_FILES, brandRole, sayWhatBrandFile } from '@docengine/channel';
import { PRESENTER_HEAD_EXPRESSIONS, THUMBNAIL_COSTUMES, type PresenterHeadExpression } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { HEAD_ANCHOR, MAX_COSTUME_BYTES, costumeFit, costumeLayers, validateCostumeSvg } from './costumes.ts';
import { COSTUME_NAMES, COSTUME_TOPICS, elementSpan, figureSvg, rasterFigure } from './figure.ts';

/**
 * COSTUME-2: the library's fit on every expression head (bounds, the antennae's layers, the face never covered), and
 * the validator a model's costume passes, refusing a bad SVG of each kind. Nothing is called.
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');
const head = (e: PresenterHeadExpression) => read(sayWhatBrandFile(brandRole.mascotHead(e)).path);
const costume = (c: string) => read(SAY_WHAT_COSTUME_FILES.find((f) => f.role === brandRole.costume(c))!.path);

/** A head file's pixel for a master point (the head files place the master's units with translate(-20 -6) scale(0.64)). */
const PX = 0.5; // raster px per head-file unit (a 300 px head)
const toPx = (x: number, y: number) => [Math.round((x * 0.64 - 20) * PX), Math.round((y * 0.64 - 6) * PX)] as const;

async function rgba(svg: string): Promise<{ data: Buffer; width: number }> {
  const f = await rasterFigure(svg, PX);
  const { data, info } = await sharp(f.png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width };
}
/** The pixels where two rasters differ (any channel by more than 40), as a mask. */
function differs(a: Buffer, b: Buffer): Uint8Array {
  const out = new Uint8Array(a.length / 4);
  for (let i = 0; i < out.length; i++) {
    for (let c = 0; c < 4; c++) if (Math.abs(a[i * 4 + c]! - b[i * 4 + c]!) > 40) out[i] = 1;
  }
  return out;
}
/** A group of a head file emptied (its face, its antennae), the rest as it is. */
const without = (svg: string, id: string) => {
  const s = elementSpan(svg, id)!;
  return `${svg.slice(0, s.start)}<g id="${id}"/>${svg.slice(s.end)}`;
};
/** The share of a mask's pixels, inside a box of master units, that another mask also has. */
function share(region: Uint8Array, hit: Uint8Array, width: number, box: { x0: number; y0: number; x1: number; y1: number }): { share: number; pixels: number } {
  const [px0, py0] = toPx(box.x0, box.y0);
  const [px1, py1] = toPx(box.x1, box.y1);
  let n = 0;
  let h = 0;
  for (let y = Math.max(0, py0); y < py1; y++) {
    for (let x = Math.max(0, px0); x < Math.min(width, px1); x++) {
      const i = y * width + x;
      if (!region[i]) continue;
      n++;
      if (hit[i]) h++;
    }
  }
  return { share: n ? h / n : 0, pixels: n };
}

describe('the costume library (COSTUME-2)', () => {
  it('has 32 hand-made costumes, each a registered vector piece awaiting the owner, with a name and its topics', () => {
    expect(THUMBNAIL_COSTUMES).toHaveLength(32);
    expect(new Set(THUMBNAIL_COSTUMES).size).toBe(32);
    expect(SAY_WHAT_COSTUME_FILES.map((f) => f.role)).toEqual(THUMBNAIL_COSTUMES.map((c) => `costume.${c}`));
    for (const c of THUMBNAIL_COSTUMES) {
      expect(COSTUME_NAMES[c], c).toBeTruthy();
      expect(COSTUME_TOPICS[c], c).toBeTruthy();
      const svg = costume(c);
      expect(svg).toContain(`data-costume="${c}"`);
      expect(Buffer.byteLength(svg)).toBeLessThan(MAX_COSTUME_BYTES);
    }
  });

  it('every costume passes the validator a generated one must pass (bounds, the face, the antenna tips, the text rules)', async () => {
    for (const c of THUMBNAIL_COSTUMES) {
      const v = await validateCostumeSvg(costume(c));
      expect(v.problems, c).toEqual([]);
      expect(v.ok, c).toBe(true);
    }
  });

  it('fits every expression head: inside the head, the face untouched, the antenna tips showing, the antennae layered as it says', async () => {
    const screen = HEAD_ANCHOR.screen;
    for (const e of PRESENTER_HEAD_EXPRESSIONS) {
      const plain = head(e);
      const base = await rgba(plain);
      // The face's own ink (inside the screen) and the antenna tips, found by drawing the head without them.
      const face = differs(base.data, (await rgba(without(plain, 'face'))).data);
      const antennae = differs(base.data, (await rgba(without(plain, 'antennae'))).data);
      for (const c of THUMBNAIL_COSTUMES) {
        const svg = costume(c);
        const worn = await rgba(figureSvg({ base: plain, costume: svg }));
        const changed = differs(base.data, worn.data);
        const faceHit = share(face, changed, base.width, screen);
        expect(faceHit.pixels, `${e}: the face has ink`).toBeGreaterThan(100);
        expect(faceHit.share, `${c} on ${e}: the face is covered`).toBeLessThanOrEqual(0.02);
        const tips = share(antennae, changed, base.width, { x0: 300, y0: 80, x1: 700, y1: 190 });
        expect(tips.share, `${c} on ${e}: the antenna tips are hidden`).toBeLessThanOrEqual(0.4);
        // The antennae's layers: a hat they come through draws them again over it; goggles leave them behind.
        const layers = costumeLayers(svg);
        const drawn = figureSvg({ base: plain, costume: svg });
        // The right antenna's stalk is two paths (its outline and its fill); a hat's copy adds two more.
        const stalks = (drawn.match(/d="M 462 300 C 446 262, 410 196, 384 154"/g) ?? []).length;
        expect(stalks, `${c}: the antennae drawn again over it`).toBe(layers.antennae === 'over' ? 4 : 2);
      }
    }
  }, 120_000);

  it('the fit puts every costume inside the head canvas of every head file and every pose (master units)', async () => {
    for (const c of THUMBNAIL_COSTUMES) {
      const fit = await costumeFit(costume(c));
      expect(fit.inBounds, c).toBe(true);
      // The head files' canvas is the master's x 31-969, y 9-947 (600 units at translate(-20 -6) scale(0.64)).
      expect(fit.ink!.x0, c).toBeGreaterThanOrEqual(31);
      expect(fit.ink!.x1, c).toBeLessThanOrEqual(969);
      expect(fit.ink!.y0, c).toBeGreaterThanOrEqual(9);
      expect(fit.ink!.y1, c).toBeLessThanOrEqual(947);
    }
  });
});

// ── The validator: one bad SVG of each kind ──────────────────────────────────

/** A hand-written costume that passes: a small red cap, the antennae through it. */
const GOOD = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1400" data-costume="gen-test-cap" data-antennae="over">
  <title>A test cap</title>
  <g id="costume" transform="rotate(-4 500 290)">
    <path fill="#E53935" stroke="#0B0B0E" stroke-width="20" stroke-linejoin="round" d="M 262 300 C 250 200, 340 142, 500 142 C 660 142, 750 200, 738 300 C 580 290, 420 290, 262 300 Z"/>
    <circle cx="500" cy="146" r="20" fill="#B9282B" stroke="#0B0B0E" stroke-width="12"/>
  </g>
  <g id="costume-front"><path fill="#C62F31" stroke="#0B0B0E" stroke-width="20" d="M 250 290 C 320 272, 680 272, 750 290 C 760 316, 680 330, 500 330 C 320 330, 240 316, 250 290 Z"/></g>
</svg>`;
const swap = (a: string, b: string) => {
  expect(GOOD).toContain(a);
  return GOOD.replace(a, b);
};

describe('the costume validator', () => {
  it('passes a well-made costume', async () => {
    const v = await validateCostumeSvg(GOOD);
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.fit!.faceCover).toBeLessThan(0.01);
  });

  const bad: [string, () => string, RegExp][] = [
    ['does not parse', () => GOOD.replace('</g>\n  <g id="costume-front">', '\n  <g id="costume-front">'), /does not parse|never closed/],
    ['is not an svg', () => '<g id="costume"/>', /not an <svg>/],
    ['has text', () => swap('<circle', '<text x="400" y="200">WOW</text><circle'), /has text/],
    ['has words between its tags', () => swap('<circle', 'HELLO<circle'), /text between its tags/],
    ['refers outside (an image)', () => swap('<circle', '<image href="https://example.com/x.png" width="10" height="10"/><circle'), /outside it/],
    ['refers outside (a url)', () => swap('fill="#B9282B"', 'fill="url(#grad)"'), /outside it|flat colour/],
    ['has a script', () => swap('<circle', '<script>alert(1)</script><circle'), /script/],
    ['has an event handler', () => swap('<circle cx', '<circle onload="x()" cx'), /script/],
    ['has a style', () => swap('<circle cx', '<circle style="fill:red" cx'), /attribute style/],
    ['has a DOCTYPE', () => `<!DOCTYPE svg [<!ENTITY x "y">]>${GOOD}`, /DOCTYPE/],
    ['is too big', () => swap('</g>\n  <g id="costume-front">', `${'<path fill="#E53935" d="M 400 200 L 410 200 L 410 210 Z"/>'.repeat(500)}</g>\n  <g id="costume-front">`), /byte limit/],
    ['is outside the bounds', () => swap('<circle cx="500" cy="146"', '<circle cx="990" cy="146"'), /outside the head's bounds/],
    ['covers the face', () => swap('<circle cx="500" cy="146" r="20"', '<circle cx="466" cy="450" r="60"'), /face's features/],
    ['covers the screen below the brow line', () => swap('<circle cx="500" cy="146" r="20"', '<circle cx="330" cy="640" r="62"'), /screen below the brow line|face's features/],
    ['hides the antenna tips', () => swap('<g id="costume-front">', '<g id="costume-front"><circle cx="378" cy="143" r="60" fill="#E53935"/>'), /antenna tips/],
    ['has no #costume group', () => swap('<g id="costume" ', '<g id="hat" '), /no <g id="costume">/],
    ['says nothing of the antennae', () => swap(' data-antennae="over"', ''), /data-antennae/],
    ['has another viewBox', () => swap('viewBox="0 0 1000 1400"', 'viewBox="0 0 600 600"'), /viewBox/],
    ['uses a gradient', () => swap('<circle', '<linearGradient id="g"/><circle'), /linearGradient/],
  ];
  for (const [what, make, why] of bad) {
    it(`refuses a costume that ${what}`, async () => {
      const v = await validateCostumeSvg(make());
      expect(v.ok).toBe(false);
      expect(v.problems.join(' | ')).toMatch(why);
    });
  }
});
