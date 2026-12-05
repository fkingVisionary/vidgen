import sharp from 'sharp';
import { elementOf } from './figure.ts';

/**
 * The costume contract (THUMB-1, extended by COSTUME-2): what a costume piece is, where it sits on the presenter's head,
 * and the checks every piece passes, hand-made or written by a model.
 *
 * A costume is one SVG in the mascot master's units (viewBox 0 0 1000 1400) with:
 * - `<g id="costume">`: drawn at the end of the head's group, over the casing;
 * - `data-antennae="over"` (the antennae are drawn again over it: they come through a hat) or `"under"` (they stay
 *   behind it: goggles, a mask pushed up);
 * - optionally `<g id="costume-front">`: drawn over the antennae (a bill or a visor in front of their stalks).
 * The head's anchor (HEAD_ANCHOR) is the same in the master, every pose and every expression head (the head files place
 * the master's units with one transform), so one piece fits them all.
 *
 * The fit (costumeFit) is measured on the picture, not read from the path text: the piece is rasterised alone and its
 * ink is held to the bounds, kept off the screen-face below the brow line, and kept off the antenna tips where it is
 * drawn over them. The validator (validateCostumeSvg) adds the text rules a model's answer must keep: it parses, it has
 * only drawing elements and flat colours, no text, no external reference, no script, and a size limit.
 */

/** The presenter's head in the master's units: what a costume is drawn to. */
export const HEAD_ANCHOR = {
  viewBox: { width: 1000, height: 1400 },
  /** The casing's box (its outline is 24 wide) and its top edge's middle, where a hat sits. */
  casing: { x0: 181, y0: 279, x1: 819, y1: 755 },
  crown: { x: 500, y: 282 },
  /** The screen (the face's white glass, its outline 20 wide). */
  screen: { x0: 291, y0: 326, x1: 771, y1: 701 },
  /** The brow line: the top of the highest brow of any expression. Below it, inside the screen, is the face. */
  browLineY: 345,
  featureLineY: 360,
  /**
   * The face's features (brows, eyes, mouth) of every expression head, as boxes (x0, y0, x1, y1), measured from the six
   * head files: a costume never covers them below `featureLineY` (a brim may touch the top of a brow, as THUMB-1's caps
   * do, and dip a little past the brow line at the screen's top corners, never onto an eye, a mouth or a brow's body).
   */
  features: [
    [436, 344, 492, 376], [568, 344, 624, 376], [440, 388, 492, 508], [568, 388, 620, 508], [488, 520, 576, 660],
    [416, 348, 500, 384], [560, 348, 644, 384], [436, 420, 488, 556], [572, 420, 624, 556],
    [368, 380, 496, 480], [568, 380, 696, 480], [404, 504, 664, 672],
    [356, 420, 524, 540], [540, 420, 712, 540],
    [544, 408, 656, 456], [372, 412, 516, 536], [584, 444, 636, 528], [520, 572, 608, 596],
    [352, 364, 520, 544], [552, 364, 692, 444], [576, 420, 640, 540], [460, 572, 588, 604],
  ] as readonly (readonly [number, number, number, number])[],
  /** The two antennae: the stalk's base and the tip's centre and radius (outline included). */
  antennae: [
    { side: 'right', base: { x: 462, y: 300 }, tip: { x: 378, y: 143 }, r: 43 },
    { side: 'left', base: { x: 538, y: 300 }, tip: { x: 622, y: 143 }, r: 43 },
  ],
  /** Where a costume's ink may be: inside the head files' own canvas, with a margin. */
  bounds: { x0: 40, y0: 12, x1: 960, y1: 940 },
  /** The brand's line: ink #0B0B0E, 20 wide (the casing's 24), detail lines 8-14. */
  outline: { color: '#0B0B0E', width: 20 },
} as const;

/** The screen's own shape (the master's #screen-shape). */
const SCREEN_PATH =
  'M 370 330 C 462 326, 594 326, 688 330 C 740 332, 766 356, 768 408 C 771 480, 771 548, 768 620 C 766 672, 740 695, 688 697 C 594 701, 462 701, 370 697 C 320 695, 296 672, 294 620 C 291 548, 291 480, 294 408 C 296 356, 320 332, 370 330 Z';

/** The most a costume's ink may cover of the face's features below the feature line (a brim's edge, anti-aliasing). */
export const MAX_FACE_COVER = 0.01;
/** The most it may cover of the screen below the brow line (a brim dipping at the screen's top corners). */
export const MAX_SCREEN_COVER = 0.045;
/** The most of an antenna tip a costume drawn over it may hide (the antennae are part of the joke). */
export const MAX_TIP_COVER = 0.4;
/** The largest costume file accepted (bytes). THUMB-1's largest, the laurel wreath, is under 8 KB. */
export const MAX_COSTUME_BYTES = 24_000;

/** A costume's layers: under the antennae (#costume), over them (#costume-front), and whether the antennae are drawn again over #costume. */
export interface CostumeLayers {
  under: string;
  front: string | null;
  antennae: 'over' | 'under';
}

export function costumeLayers(svg: string): CostumeLayers {
  const under = elementOf(svg, 'costume');
  if (!under) throw new Error('the costume has no <g id="costume">');
  return { under, front: elementOf(svg, 'costume-front'), antennae: /data-antennae="under"/.test(svg) ? 'under' : 'over' };
}

/** Where a costume's ink is, how much of the face it covers, how much of the antenna tips it hides. */
export interface CostumeFit {
  /** The ink's box in master units (null: no ink at all). */
  ink: { x0: number; y0: number; x1: number; y1: number } | null;
  /** The ink's area as a share of the casing's box (a piece too small to read is refused). */
  inkShare: number;
  inBounds: boolean;
  /** The share of the face's features (HEAD_ANCHOR.features) the ink covers. */
  faceCover: number;
  /** The share of the screen below the brow line the ink covers. */
  screenCover: number;
  /** The share of the antenna tips hidden by the layers drawn over them. */
  tipCover: number;
  /** What is wrong with it, in words (empty: it fits). */
  problems: string[];
}

/** Master units per raster pixel for the fit (2: a 600×800 raster of the padded canvas). */
const UNIT = 2;
/** The padded canvas the fit is measured on: ink past the bounds stays visible to the check. */
const PAD = { x: -100, y: -100, width: 1200, height: 1600 };

async function alphaOf(body: string): Promise<{ data: Buffer; width: number; height: number }> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${PAD.x} ${PAD.y} ${PAD.width} ${PAD.height}" width="${PAD.width / UNIT}" height="${PAD.height / UNIT}">${body}</svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** The face region (the screen's glass below the brow line) and the antenna tips, rasterised once. */
let regions: Promise<{ face: Buffer; screen: Buffer; tips: Buffer; width: number }> | null = null;
function anchorRegions() {
  regions ??= (async () => {
    const a = HEAD_ANCHOR;
    // The glass: the screen's shape less its outline's inner half; only below the brow line.
    const face = await alphaOf(`<defs><clipPath id="below"><rect x="0" y="${a.browLineY}" width="1000" height="1400"/></clipPath></defs><g clip-path="url(#below)"><path d="${SCREEN_PATH}" fill="#000"/></g>`);
    const glass = await alphaOf(`<path d="${SCREEN_PATH}" fill="none" stroke="#000" stroke-width="20"/>`);
    const screen = Buffer.from(face.data.map((v, i) => (v > 127 && glass.data[i]! < 64 ? 255 : 0)));
    const features = await alphaOf(a.features.map(([x0, y0, x1, y1]) => [x0, Math.max(y0, a.featureLineY), x1, y1]).filter(([, y0, , y1]) => y1! > y0!).map(([x0, y0, x1, y1]) => `<rect x="${x0}" y="${y0}" width="${x1! - x0!}" height="${y1! - y0!}" fill="#000"/>`).join(''));
    const tips = await alphaOf(a.antennae.map((t) => `<circle cx="${t.tip.x}" cy="${t.tip.y}" r="${t.r}" fill="#000"/>`).join(''));
    const solid = (b: Buffer) => Buffer.from(b.map((v) => (v > 127 ? 255 : 0)));
    return { face: solid(features.data), screen, tips: solid(tips.data), width: face.width };
  })();
  return regions;
}

/** The share of a region's pixels that a layer's ink covers. */
function cover(region: Buffer, ink: Buffer): number {
  let n = 0;
  let hit = 0;
  for (let i = 0; i < region.length; i++) {
    if (!region[i]) continue;
    n++;
    if (ink[i]! > 96) hit++;
  }
  return n ? hit / n : 0;
}

/** The costume's fit on the head (see the module's comment). Never throws on a costume that renders. */
export async function costumeFit(svg: string): Promise<CostumeFit> {
  const layers = costumeLayers(svg);
  const all = await alphaOf(`${layers.under}${layers.front ?? ''}`);
  const overTips = layers.antennae === 'under' ? all : await alphaOf(layers.front ?? '');
  const { face, screen, tips, width } = await anchorRegions();
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let inkPx = 0;
  for (let i = 0; i < all.data.length; i++) {
    if (all.data[i]! <= 24) continue;
    inkPx++;
    const x = i % width;
    const y = (i - x) / width;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const a = HEAD_ANCHOR;
  const ink = inkPx ? { x0: PAD.x + x0 * UNIT, y0: PAD.y + y0 * UNIT, x1: PAD.x + (x1 + 1) * UNIT, y1: PAD.y + (y1 + 1) * UNIT } : null;
  const inkShare = (inkPx * UNIT * UNIT) / ((a.casing.x1 - a.casing.x0) * (a.casing.y1 - a.casing.y0));
  const inBounds = !!ink && ink.x0 >= a.bounds.x0 && ink.y0 >= a.bounds.y0 && ink.x1 <= a.bounds.x1 && ink.y1 <= a.bounds.y1;
  const faceCover = cover(face, all.data);
  const screenCover = cover(screen, all.data);
  const tipCover = cover(tips, overTips.data);
  const problems: string[] = [];
  if (!ink) problems.push('it draws nothing');
  else {
    if (!inBounds) problems.push(`its ink reaches (${Math.round(ink.x0)}, ${Math.round(ink.y0)})-(${Math.round(ink.x1)}, ${Math.round(ink.y1)}), outside the head's bounds (${a.bounds.x0}, ${a.bounds.y0})-(${a.bounds.x1}, ${a.bounds.y1})`);
    if (inkShare < 0.04) problems.push(`it is too small to read (${(inkShare * 100).toFixed(1)}% of the casing's box)`);
  }
  if (faceCover > MAX_FACE_COVER) problems.push(`it covers ${(faceCover * 100).toFixed(1)}% of the face's features (brows, eyes, mouth): nothing may be drawn on the face`);
  if (screenCover > MAX_SCREEN_COVER) problems.push(`it covers ${(screenCover * 100).toFixed(1)}% of the screen below the brow line (y ${a.browLineY}), more than a brim's ${(MAX_SCREEN_COVER * 100).toFixed(1)}%`);
  if (tipCover > MAX_TIP_COVER) problems.push(`it hides ${Math.round(tipCover * 100)}% of the antenna tips`);
  return { ink, inkShare, inBounds, faceCover, screenCover, tipCover, problems };
}

// ── The validator (a model's answer) ─────────────────────────────────────────

/** The elements a costume may use: shapes and groups, a title and a description. */
const ELEMENTS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line', 'title', 'desc']);
/** The attributes a costume may use: geometry, flat paint, its own data attributes. */
const ATTRIBUTES = new Set([
  'xmlns',
  'version',
  'viewBox',
  'id',
  'd',
  'fill',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'width',
  'height',
  'points',
  'x1',
  'y1',
  'x2',
  'y2',
  'transform',
  'data-costume',
  'data-antennae',
]);
const PAINT = /^(none|#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6})$/;

export interface CostumeValidation {
  ok: boolean;
  /** Every rule it breaks, in words (empty: it passes). */
  problems: string[];
  fit: CostumeFit | null;
}

/** The SVG's tags in order, or why it does not parse (a small well-formedness check: no DTD, no CDATA, tags closed in order). */
export function svgTags(svg: string): { tags: { name: string; attrs: [string, string][]; close: boolean; selfClose: boolean }[] } | { error: string } {
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(svg)) return { error: 'it has a DOCTYPE, an entity or a CDATA section' };
  const body = svg.replace(/^﻿?\s*<\?xml[^?]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
  if (/<\?/.test(body)) return { error: 'it has a processing instruction' };
  const tags: { name: string; attrs: [string, string][]; close: boolean; selfClose: boolean }[] = [];
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let at = 0;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    const between = body.slice(at, m.index);
    if (/[<>]/.test(between)) return { error: `it does not parse near "${between.trim().slice(0, 40)}"` };
    at = m.index + m[0].length;
    const [, slash, name, rawAttrs, self] = m;
    const attrs = [...rawAttrs!.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1]!, a[2] ?? a[3] ?? ''] as [string, string]);
    if (slash) {
      if (stack.pop() !== name) return { error: `it does not parse: </${name}> closes nothing open` };
    } else if (!self) stack.push(name!);
    tags.push({ name: name!, attrs, close: !!slash, selfClose: !!self });
  }
  if (/[<>]/.test(body.slice(at))) return { error: 'it does not parse at its end' };
  if (stack.length) return { error: `it does not parse: <${stack.at(-1)}> is never closed` };
  if (!tags.length || tags[0]!.name !== 'svg') return { error: 'it is not an <svg>' };
  return { tags };
}

/**
 * The checks a costume passes before it is drawn (a model's answer, or a file of the library): it parses; only shapes,
 * groups, a title and a description, flat colours, no text, no external reference, no script, no style, no filter; a
 * size limit; the contract's groups and attributes; and its fit (bounds, the face below the brow line, the antenna tips).
 */
/** A painted costume's file (one embedded PNG, written by code around the image edit): its size limit. */
export const MAX_PAINTED_COSTUME_BYTES = 1_500_000;
const PAINTED_HREF = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const PAINTED_ATTRIBUTES = new Set(['x', 'y', 'width', 'height', 'href', 'preserveAspectRatio']);

/**
 * Checks a costume file. A drawn one (a model's SVG) by every rule above. A painted one (`painted`: the image edit's
 * costume, cut out by code and wrapped by code as one embedded PNG in a <g id="costume">) by the same structure and fit,
 * with that one <image> allowed: its href only an embedded PNG, nothing else outside the file.
 */
export async function validateCostumeSvg(svg: string, opts: { painted?: boolean } = {}): Promise<CostumeValidation> {
  const problems: string[] = [];
  const bytes = Buffer.byteLength(svg, 'utf8');
  const limit = opts.painted ? MAX_PAINTED_COSTUME_BYTES : MAX_COSTUME_BYTES;
  if (bytes > limit) problems.push(`it is ${bytes} bytes, over the ${limit}-byte limit`);
  const parsed = svgTags(svg);
  if ('error' in parsed) return { ok: false, problems: [...problems, parsed.error], fit: null };
  const root = parsed.tags[0]!;
  const rootAttrs = new Map(root.attrs);
  if (rootAttrs.get('viewBox')?.trim().replace(/\s+/g, ' ') !== '0 0 1000 1400') problems.push('its viewBox is not the master\'s "0 0 1000 1400"');
  if (!['over', 'under'].includes(rootAttrs.get('data-antennae') ?? '')) problems.push('it does not say data-antennae="over" or "under"');
  const ids = parsed.tags.filter((t) => !t.close).flatMap((t) => t.attrs.filter(([k]) => k === 'id').map(([, v]) => v));
  if (!ids.includes('costume') || parsed.tags.find((t) => t.attrs.some(([k, v]) => k === 'id' && v === 'costume'))?.name !== 'g') problems.push('it has no <g id="costume">');
  for (const t of parsed.tags) {
    if (t.close) continue;
    if (opts.painted && t.name === 'image') {
      for (const [k, v] of t.attrs) {
        if (!PAINTED_ATTRIBUTES.has(k)) problems.push(`its picture has the attribute ${k}, which a painted costume may not`);
        else if (k === 'href' && !PAINTED_HREF.test(v)) problems.push('its picture is not an embedded PNG');
      }
      continue;
    }
    if (!ELEMENTS.has(t.name)) {
      problems.push(t.name === 'text' || t.name === 'tspan' || t.name === 'textPath' ? `it has text (<${t.name}>)` : t.name === 'script' ? 'it has a script' : t.name === 'image' || t.name === 'use' || t.name === 'a' ? `it refers to something outside it (<${t.name}>)` : `it uses <${t.name}>, which a costume may not`);
      continue;
    }
    for (const [k, v] of t.attrs) {
      if (/^on/i.test(k)) problems.push(`it has a script (${k})`);
      else if (/href$/i.test(k)) problems.push(`it refers to something outside it (${k})`);
      else if (!ATTRIBUTES.has(k)) problems.push(`it uses the attribute ${k}, which a costume may not`);
      if (/url\s*\(|javascript:|data:/i.test(v)) problems.push(`it refers to something outside it (${k}="${v.slice(0, 40)}")`);
      if ((k === 'fill' || k === 'stroke') && !PAINT.test(v.trim())) problems.push(`its ${k} "${v.slice(0, 30)}" is not a flat colour`);
    }
  }
  // A title or a description is text for people, never drawn: but words in them must not be drawn either.
  const textLike = /<(title|desc)\b[^>]*>([\s\S]*?)<\/\1>/g;
  const outside = svg.replace(textLike, '');
  if (/>\s*[^<\s][^<]*</.test(outside.replace(/<\?xml[^?]*\?>/, ''))) problems.push('it has text between its tags');
  const unique = [...new Set(problems)];
  if (unique.length) return { ok: false, problems: unique, fit: null };
  let fit: CostumeFit;
  try {
    fit = await costumeFit(svg);
  } catch (err) {
    return { ok: false, problems: [`it does not render (${(err instanceof Error ? err.message : String(err)).slice(0, 120)})`], fit: null };
  }
  return { ok: fit.problems.length === 0, problems: fit.problems, fit };
}
