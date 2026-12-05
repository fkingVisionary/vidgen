import { createHash } from 'node:crypto';
import sharp from 'sharp';

/**
 * The yellow torn-paper banner of the owner's drafts (THUMB-1), set by code: every word, every shape.
 *
 * - The banner is a torn-paper polygon in the brand yellow: a rectangle whose edges are broken into short segments
 *   with a jitter drawn from a seed (the same seed, the same tear), a little tilted.
 * - The key word has its own line, the biggest, in heavy black caps on the yellow; the other words sit on a line above
 *   it, below it or both, smaller, white on a black torn strip (the drafts' "THE TRAIN THAT" over "DISAPPEARED").
 * - A red brush stroke under the key word: an SVG path that starts full and tapers to a point.
 * - The font is the channel's thumbnail font; a font with no italic (Bebas Neue) is skewed into one, and its strokes
 *   are thickened with an outline in the same colour (heavy).
 *
 * Every size is measured: each line is drawn once at a reference size and its inked box read back, so a line's
 * width is the font's own, never a guess, and the words never leave the banner or the frame.
 */

export const BANNER_COLOURS = { paper: '#FFD700', ink: '#0B0B0E', strip: '#0B0B0E', stripText: '#FFFFFF', brush: '#E53935' } as const;

/** A deterministic pseudo-random sequence in [0, 1) from a text seed (mulberry32 on the seed's hash). */
export function seededRandom(seed: string): () => number {
  let a = createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * A torn-paper polygon around a box: each edge cut into segments of about `step` px, every point pushed in or out by
 * up to `jag` px, with a few deeper bites; deterministic for a seed. The points never leave the box grown by `jag`.
 */
export function tornPolygon(box: Box, seed: string, opts: { step?: number; jag?: number } = {}): [number, number][] {
  const rnd = seededRandom(seed);
  const step = opts.step ?? 18;
  const jag = opts.jag ?? 9;
  const pts: [number, number][] = [];
  const edge = (x0: number, y0: number, x1: number, y1: number, nx: number, ny: number) => {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(2, Math.round(len / step));
    for (let i = 0; i < n; i++) {
      const t = (i + (i === 0 ? 0 : (rnd() - 0.5) * 0.6)) / n;
      // Mostly small teeth; now and then a deeper bite into the paper.
      const bite = rnd() < 0.12 ? -jag * (0.6 + rnd() * 0.4) : (rnd() - 0.5) * jag;
      const d = Math.max(-jag, Math.min(jag, bite));
      pts.push([r1(x0 + (x1 - x0) * t + nx * d), r1(y0 + (y1 - y0) * t + ny * d)]);
    }
  };
  const { x, y, width: w, height: h } = box;
  edge(x, y, x + w, y, 0, -1);
  edge(x + w, y, x + w, y + h, 1, 0);
  edge(x + w, y + h, x, y + h, 0, 1);
  edge(x, y + h, x, y, -1, 0);
  return pts;
}

export const polygonPath = (pts: readonly [number, number][]) => `M ${pts.map(([x, y]) => `${x} ${y}`).join(' L ')} Z`;

/**
 * A brush stroke from (x0, y) to (x1, y): full thickness from the start, bristle-rough on its edges, tapering to a
 * point at the end, with a slight upward sweep (deterministic for a seed).
 */
export function brushStrokePath(x0: number, x1: number, y: number, thickness: number, seed: string): string {
  const rnd = seededRandom(`${seed}:brush`);
  const n = 24;
  const top: [number, number][] = [];
  const bottom: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = x0 + (x1 - x0) * t;
    // The sweep: the stroke rises a little toward its end.
    const cy = y - thickness * 0.5 * t * t;
    // Full until 55%, then a taper to a point.
    const half = (thickness / 2) * (t < 0.55 ? 1 - 0.1 * t : Math.max(0.02, 1 - ((t - 0.55) / 0.45) ** 1.3)) * (i === 0 ? 0.75 : 1);
    const rough = thickness * 0.07;
    top.push([r1(x), r1(cy - half + (rnd() - 0.5) * rough)]);
    bottom.push([r1(x), r1(cy + half + (rnd() - 0.5) * rough)]);
  }
  return `M ${top.map(([a, b]) => `${a} ${b}`).join(' L ')} L ${bottom
    .reverse()
    .map(([a, b]) => `${a} ${b}`)
    .join(' L ')} Z`;
}

// ── Measuring ────────────────────────────────────────────────────────────────

const REF = 200;
const measured = new Map<string, { width: number; left: number; capTop: number }>();

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The font's weight to ask for: a display face (Bebas Neue) has one; anything else is set at black. */
export const fontWeightOf = (family: string) => (/bebas/i.test(family) ? 400 : 900);
/** Whether the family is skewed into an italic (it has none of its own). */
export const skewedFont = (family: string) => /bebas/i.test(family);
/** The skew of a font with no italic, in degrees. */
export const ITALIC_SKEW_DEG = 11;

/**
 * A line's inked width and where its ink starts, at the reference size (REF px), in the family as the renderer draws
 * it, and how high its capitals stand above the baseline: drawn once and read back (cached).
 */
export async function measureLine(text: string, family: string): Promise<{ width: number; left: number; capTop: number }> {
  const key = `${family}\u0000${text}`;
  const hit = measured.get(key);
  if (hit) return hit;
  const W = Math.max(400, Math.ceil([...text].length * REF * 1.1) + 200);
  const H = Math.round(REF * 1.6);
  const base = Math.round(REF * 1.2);
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><text x="100" y="${base}" font-family="${xml(family)}" font-weight="${fontWeightOf(family)}" font-size="${REF}" fill="#000">${xml(text)}</text></svg>`;
  const { info } = await sharp(Buffer.from(svg)).trim({ threshold: 1 }).toBuffer({ resolveWithObject: true });
  // sharp reports the trimmed box's offset as negative numbers (the crop's origin).
  const left = -(info.trimOffsetLeft ?? 0) - 100;
  const top = -(info.trimOffsetTop ?? 0);
  const m = { width: info.width, left, capTop: base - top };
  measured.set(key, m);
  return m;
}

/** The height of the family's capitals as a share of the font size (measured on "H"). */
export async function capHeightOf(family: string): Promise<number> {
  return (await measureLine('H', family)).capTop / REF;
}

// ── The words on lines ───────────────────────────────────────────────────────

export interface WordLine {
  text: string;
  /** The key word's line: the biggest, black on the yellow. */
  key: boolean;
}

const tokens = (text: string) => text.toUpperCase().split(/\s+/).filter(Boolean);
const bare = (w: string) => w.replace(/[^\p{L}\p{N}]/gu, '');

/**
 * The words on one to three lines: the key word alone on its line, the words before it on a line above, the words
 * after it on a line below. The key word is the one named (matched without punctuation or case), else the longest of
 * the last two (a title's twist comes last: "THE TRAIN THAT / DISAPPEARED").
 */
export function bannerLines(text: string, keyWord: string | null = null): WordLine[] {
  const words = tokens(text);
  if (!words.length) return [];
  let k = keyWord ? words.findIndex((w) => bare(w) === bare(keyWord.toUpperCase())) : -1;
  if (k < 0) {
    const last = words.length - 1;
    k = last > 0 && bare(words[last - 1]!).length > bare(words[last]!).length + 2 ? last - 1 : last;
  }
  const lines: WordLine[] = [];
  if (k > 0) lines.push({ text: words.slice(0, k).join(' '), key: false });
  lines.push({ text: words[k]!, key: true });
  if (k < words.length - 1) lines.push({ text: words.slice(k + 1).join(' '), key: false });
  return lines;
}

// ── The banner laid out ──────────────────────────────────────────────────────

export interface PlacedLine extends WordLine {
  /** The font size (px). */
  size: number;
  /** The baseline's start (the text's x, before the skew) and y. */
  x: number;
  y: number;
  /** The inked box (unskewed width, plus the skew's lean at the top). */
  box: Box;
}

export interface BannerLayout {
  lines: PlacedLine[];
  /** The yellow paper behind the key line. */
  paper: Box;
  /** A black strip behind each line that is not the key line (index into lines). */
  strips: { line: number; box: Box }[];
  /** The red brush stroke under the key word. */
  underline: { x0: number; x1: number; y: number; thickness: number };
  /** The banner's tilt (degrees) about its centre. */
  tiltDeg: number;
  /** Everything's outer box, before the tilt. */
  bounds: Box;
  family: string;
  skewDeg: number;
}

export interface BannerSpec {
  /** Where the banner may go: it is centred on the region's centre-x (or its left, `align: 'left'`), from its top. */
  region: Box;
  /** The key line's largest font size (px) and the share of it a support line may take, at most. */
  maxKeySize: number;
  supportShare?: number;
  tiltDeg?: number;
  align?: 'left' | 'center';
}

/**
 * The banner's layout: the key line as big as fits the region's width (up to maxKeySize), the other lines at most
 * `supportShare` of its size and as big as fits, the paper and strips padded around them, the brush under the key
 * word, all inside the region.
 */
export async function layoutBanner(lines: readonly WordLine[], family: string, spec: BannerSpec): Promise<BannerLayout> {
  const skewDeg = skewedFont(family) ? ITALIC_SKEW_DEG : 0;
  const lean = Math.tan((skewDeg * Math.PI) / 180);
  const cap = await capHeightOf(family);
  const share = spec.supportShare ?? 0.48;
  const pad = (size: number) => ({ x: size * cap * 0.32, y: size * cap * 0.26 });
  const keyLine = lines.find((l) => l.key) ?? lines[0]!;
  // The widest a line may be: the region less the paper's padding and the lean of its capitals.
  const fit = async (l: WordLine, cap0: number) => {
    const m = await measureLine(l.text, family);
    // A block's width per px of font size: the ink, the capitals' lean and the padding either side.
    const perPx = m.width / REF + cap * lean + 2 * pad(1).x;
    return Math.min(cap0, (spec.region.width - 8) / perPx);
  };
  let keySize = Math.floor(await fit(keyLine, spec.maxKeySize));
  const sizes = new Map<WordLine, number>();
  for (const l of lines) sizes.set(l, l === keyLine ? keySize : Math.floor(await fit(l, keySize * share)));
  // Height: the lines' capitals with gaps, the key line's paper padding, the brush below; shrink all to fit.
  const gap = (a: number, b: number) => Math.max(a, b) * cap * 0.34;
  const heightAt = (k: number) => {
    let h = 0;
    lines.forEach((l, i) => {
      const s = l === keyLine ? k : Math.min(sizes.get(l)!, k * share);
      h += s * cap + 2 * pad(s).y + (i ? gap(s, 0) * 0.2 : 0);
    });
    return h + k * cap * 0.42; // the brush under the key word
  };
  while (keySize > 24 && heightAt(keySize) > spec.region.height) keySize -= 2;
  for (const l of lines) sizes.set(l, l === keyLine ? keySize : Math.min(sizes.get(l)!, Math.floor(keySize * share)));

  const placed: PlacedLine[] = [];
  const strips: BannerLayout['strips'] = [];
  let y = spec.region.y;
  let paper: Box | null = null;
  let underline: BannerLayout['underline'] | null = null;
  const cx = spec.region.x + spec.region.width / 2;
  for (const [i, l] of lines.entries()) {
    const size = sizes.get(l)!;
    const m = await measureLine(l.text, family);
    const w = (m.width / REF) * size;
    const h = size * cap;
    const leanW = h * lean;
    const p = pad(size);
    const blockW = w + leanW + 2 * p.x;
    const left = spec.align === 'left' ? spec.region.x : cx - blockW / 2;
    const top = y + p.y;
    const baseline = top + h;
    // The text's x: where its ink should start, less the font's own side bearing (scaled), at the baseline (the skew
    // leans the capitals' tops right by leanW, so the ink starts at left + p.x at the baseline).
    const x = left + p.x - (m.left / REF) * size;
    const box = { x: left + p.x, y: top, width: w + leanW, height: h };
    placed.push({ ...l, size, x, y: baseline, box });
    const back = { x: left, y, width: blockW, height: h + 2 * p.y };
    if (l === keyLine) {
      // The paper holds the key line and the brush under it.
      const brushT = Math.max(8, size * cap * 0.2);
      const extra = size * cap * 0.42;
      paper = { ...back, height: back.height + extra };
      underline = { x0: box.x - size * cap * 0.15, x1: box.x + box.width * 0.98, y: baseline + p.y * 0.55 + brushT * 0.5, thickness: brushT };
      y += paper.height;
    } else {
      strips.push({ line: i, box: back });
      y += back.height;
    }
    // Lines overlap a little, as torn strips pasted on each other do.
    y -= Math.min(size, keySize * share) * cap * 0.18;
  }
  const all = [paper!, ...strips.map((s) => s.box)];
  const bx0 = Math.min(...all.map((b) => b.x));
  const by0 = Math.min(...all.map((b) => b.y));
  const bx1 = Math.max(...all.map((b) => b.x + b.width));
  const by1 = Math.max(...all.map((b) => b.y + b.height));
  return { lines: placed, paper: paper!, strips, underline: underline!, tiltDeg: spec.tiltDeg ?? -2.5, bounds: { x: bx0, y: by0, width: bx1 - bx0, height: by1 - by0 }, family, skewDeg };
}

/** A box's corners turned by the banner's tilt about the bounds' centre. */
export function tiltedCorners(b: Box, layout: Pick<BannerLayout, 'bounds' | 'tiltDeg'>): [number, number][] {
  const cx = layout.bounds.x + layout.bounds.width / 2;
  const cy = layout.bounds.y + layout.bounds.height / 2;
  const a = (layout.tiltDeg * Math.PI) / 180;
  const turn = ([x, y]: [number, number]): [number, number] => [cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)];
  return ([[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height]] as [number, number][]).map(turn);
}

/**
 * The banner as SVG markup (in frame pixels): the strips, the paper, the brush, the words. `part` draws the paper (with
 * its strips and brush) or the words alone, for a figure drawn between them (the big reaction's head over the paper's
 * lower edge, under the words).
 */
export function bannerSvg(layout: BannerLayout, seed: string, part: 'all' | 'paper' | 'words' = 'all'): string {
  const C = BANNER_COLOURS;
  const cx = r1(layout.bounds.x + layout.bounds.width / 2);
  const cy = r1(layout.bounds.y + layout.bounds.height / 2);
  const jag = (b: Box) => Math.max(5, Math.min(12, b.height * 0.06));
  const shadow = (d: string) => `<path d="${d}" fill="#000" fill-opacity="0.45" transform="translate(7 9)"/>`;
  const paperD = polygonPath(tornPolygon(layout.paper, `${seed}:paper`, { jag: jag(layout.paper), step: 22 }));
  const stripDs = layout.strips.map((s) => polygonPath(tornPolygon(s.box, `${seed}:strip${s.line}`, { jag: jag(s.box) * 0.8, step: 16 })));
  const u = layout.underline;
  const brush = brushStrokePath(u.x0, u.x1, u.y, u.thickness, seed);
  const text = (l: PlacedLine) => {
    const fill = l.key ? C.ink : C.stripText;
    const heavy = Math.max(1, Math.round(l.size * (layout.skewDeg ? 0.035 : 0.01)));
    const skew = layout.skewDeg ? ` transform="translate(${r1(l.x)} ${r1(l.y)}) skewX(${-layout.skewDeg}) translate(${r1(-l.x)} ${r1(-l.y)})"` : '';
    return `<text x="${r1(l.x)}" y="${r1(l.y)}" font-family="${xml(layout.family)}" font-weight="${fontWeightOf(layout.family)}" font-size="${l.size}" fill="${fill}" stroke="${fill}" stroke-width="${heavy}" stroke-linejoin="round" paint-order="stroke"${skew}>${xml(l.text)}</text>`;
  };
  // Strips under the paper when they are above it (pasted first), over it when below.
  const keyIndex = layout.lines.findIndex((l) => l.key);
  const under = layout.strips.filter((s) => s.line < keyIndex);
  const over = layout.strips.filter((s) => s.line > keyIndex);
  const stripD = (s: (typeof layout.strips)[number]) => stripDs[layout.strips.indexOf(s)]!;
  const paper = [
    shadow(paperD),
    `<path d="${paperD}" fill="${C.paper}"/>`,
    // The strips pasted over the paper's edge, as the drafts' white-on-black lines are.
    ...[...under, ...over].map((s) => shadow(stripD(s))),
    ...[...under, ...over].map((s) => `<path d="${stripD(s)}" fill="${C.strip}"/>`),
    `<path d="${brush}" fill="${C.brush}"/>`,
  ];
  return [`<g transform="rotate(${layout.tiltDeg} ${cx} ${cy})">`, ...(part === 'words' ? [] : paper), ...(part === 'paper' ? [] : layout.lines.map(text)), '</g>'].join('');
}
