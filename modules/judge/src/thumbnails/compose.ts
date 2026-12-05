import sharp, { type OverlayOptions, type Sharp } from 'sharp';
import { bannerLines, bannerSvg, layoutBanner, tiltedCorners, type BannerLayout, type Box } from './banner.ts';
import { elementSpan, figureSvg, rasterFigure, viewBoxOf } from './figure.ts';
import { STICKER_HALO, haloed, meanLuma, opaqueBox } from './halo.ts';

/**
 * The two thumbnail styles of THUMB-1 (SW-035), 1280×720:
 *
 * - banner-scene, the owner's own drafts: the episode's painted scene full-bleed; the presenter big on the left third,
 *   cropped at the waist, in a pose and with a face suited to the words, a soft shadow under him (and the sticker halo
 *   of SW-013 where the scene behind him is near-black); the yellow torn-paper banner from the upper left to the
 *   centre with two to four words, the key word on its own line and biggest, over a red brush stroke.
 * - big-reaction, the principles of a recurring-character channel in our own expression: the presenter's head huge
 *   (55–70% of the frame's height) a little right of centre, in his strongest reaction, a topic costume on his head;
 *   one or two words in the same banner across the top, his head over the banner's lower edge; one or two small
 *   figures of the episode's own cast reacting at the sides; the painted scene behind, brightened, softened and lifted
 *   behind his head so the face pops.
 *
 * Everything is the channel's own: its mascot's approved vector files, its palette, its font, its banner.
 */

export const FRAME = { width: 1280, height: 720 } as const;
/** The master's units of the head: the antenna tips' top, the casing's top and bottom, its sides. */
const HEAD_UNITS = { antennaTop: 93, casingTop: 280, casingBottom: 755, left: 184, right: 816 } as const;
/** The share of the frame's height the big-reaction head takes (antenna tips to the casing's bottom). */
export const BIG_HEAD_SHARE = { min: 0.55, max: 0.7, target: 0.64 } as const;

/** The presenter as the composition draws him: his approved files' SVG text. */
export interface PresenterDrawing {
  /** A pose file (or the master): the body and the head. */
  pose: string;
  /** A head file whose face replaces the pose's own (null: the pose's face). */
  face?: string | null;
  /** A costume file worn on his head (null: none). */
  costume?: string | null;
}

export interface SceneThumbnailInput {
  /** The painted scene (or the fallback picture); null: the channel's background colour. */
  scene: Uint8Array | null;
  presenter: PresenterDrawing;
  text: string;
  /** The word that gets its own line, the biggest (null: the code picks it). */
  keyWord?: string | null;
  /** The banner's tear and the brush's grain: the same seed draws the same banner. */
  seed: string;
  /** The channel's thumbnail font (its first family is used). */
  fontFamily: string;
  background?: string;
  /** big-reaction: up to two of the episode's cast (their sprites, transparent PNG). */
  sideFigures?: readonly Uint8Array[];
}

export interface SceneThumbnailGeometry {
  banner: BannerLayout;
  /** The presenter's drawn box in the frame (what is visible of it). */
  presenter: Box;
  /** The head's height (antenna tips to the casing's bottom) in px, and as a share of the frame's height. */
  headHeight: number;
  headShare: number;
  sideFigures: Box[];
  halo: boolean;
}

export interface SceneThumbnail {
  png: Uint8Array;
  geometry: SceneThumbnailGeometry;
}

const firstFamily = (css: string) => css.split(',')[0]!.trim().replace(/^["']|["']$/g, '');
const svgLayer = (body: string): OverlayOptions => ({ input: Buffer.from(`<svg width="${FRAME.width}" height="${FRAME.height}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`), left: 0, top: 0 });

/** The scene cover-fitted to the frame (the channel's background without one). */
async function sceneBase(scene: Uint8Array | null, background: string, adjust: (s: Sharp) => Sharp = (s) => s): Promise<Buffer> {
  const { width: W, height: H } = FRAME;
  if (!scene) return sharp({ create: { width: W, height: H, channels: 3, background } }).png().toBuffer();
  return adjust(sharp(scene).resize(W, H, { fit: 'cover', position: 'attention' })).png().toBuffer();
}

/**
 * The topmost ink of a costume in master units, as drawn (its paths' y values through its own scale about the head's
 * centre, the small tilt left out); null without one.
 */
function costumeTop(costume: string | null | undefined): number | null {
  if (!costume) return null;
  const group = /<g\b[^>]*\bid="costume"[^>]*>/.exec(costume)?.[0] ?? '';
  const scale = Number(/scale\(\s*([\d.]+)/.exec(group)?.[1] ?? 1);
  const pivot = Number(/translate\(\s*-?[\d.]+[\s,]+(-?[\d.]+)\s*\)\s*scale/.exec(group)?.[1] ?? 300);
  const ys = [...costume.matchAll(/\bd="([^"]*)"/g)].flatMap((m) => [...m[1]!.matchAll(/-?\d+(?:\.\d+)?[\s,]+(-?\d+(?:\.\d+)?)/g)].map((x) => Number(x[1])));
  return ys.length ? pivot + (Math.min(...ys) - pivot) * scale : null;
}

/**
 * The presenter rasterised at `k` px per master unit and placed with the master point (ux, uy) at (x, y) of the frame:
 * the part inside the frame, with a soft shadow, and the halo where the scene behind him is near-black.
 */
async function placePresenter(base: Buffer, drawing: PresenterDrawing, k: number, at: { ux: number; uy: number; x: number; y: number }): Promise<{ layers: OverlayOptions[]; box: Box; halo: boolean }> {
  const { width: W, height: H } = FRAME;
  const svg = figureSvg({ base: drawing.pose, face: drawing.face ?? null, costume: drawing.costume ?? null });
  const fig = await rasterFigure(svg, k);
  const left = Math.round(at.x - at.ux * k);
  const top = Math.round(at.y - at.uy * k);
  // The part of the canvas inside the frame.
  const cx0 = Math.max(0, -left);
  const cy0 = Math.max(0, -top);
  const cx1 = Math.min(fig.width, W - left);
  const cy1 = Math.min(fig.height, H - top);
  if (cx1 <= cx0 || cy1 <= cy0) throw new Error('the presenter falls outside the frame');
  const crop = { left: cx0, top: cy0, width: cx1 - cx0, height: cy1 - cy0 };
  const at0 = { left: left + cx0, top: top + cy0 };
  const plain = await sharp(fig.png).extract(crop).png().toBuffer();
  const ink = await opaqueBox(plain);
  // The halo (SW-013) where the scene behind his ink is near-black.
  const behind = await sharp(base).extract({ left: at0.left + ink.left, top: at0.top + ink.top, width: ink.width, height: ink.height }).ensureAlpha().raw().toBuffer();
  const halo = meanLuma(behind) <= STICKER_HALO.nearBlackLuma;
  const art = halo ? await haloed(plain, crop.width, crop.height) : plain;
  // A soft shadow: his alpha, blurred, darkened, a little down and right.
  const alpha = await sharp(plain).ensureAlpha().extractChannel(3).blur(10).toBuffer();
  const shadow = await sharp({ create: { width: crop.width, height: crop.height, channels: 3, background: '#000000' } })
    .joinChannel(await sharp(alpha).linear(0.55, 0).toBuffer())
    .png()
    .toBuffer();
  const sx = Math.min(W - 1, at0.left + 12);
  const sy = Math.min(H - 1, at0.top + 10);
  const sw = Math.min(crop.width, W - sx);
  const sh = Math.min(crop.height, H - sy);
  const layers: OverlayOptions[] = [];
  if (sw > 0 && sh > 0) layers.push({ input: await sharp(shadow).extract({ left: 0, top: 0, width: sw, height: sh }).png().toBuffer(), left: sx, top: sy });
  layers.push({ input: art, left: at0.left, top: at0.top });
  return { layers, box: { x: at0.left + ink.left, y: at0.top + ink.top, width: ink.width, height: ink.height }, halo };
}

/** banner-scene (the owner's drafts): see the module's comment. */
export async function composeBannerScene(a: SceneThumbnailInput): Promise<SceneThumbnail> {
  const { width: W, height: H } = FRAME;
  const family = firstFamily(a.fontFamily);
  const base = await sceneBase(a.scene, a.background ?? '#0B0B0E', (s) => s.modulate({ saturation: 1.12 }));
  // The presenter: the casing about 48% of the frame's height, his antenna tips near the top, his casing's left edge
  // near the frame's left: big on the left third, cropped at the waist.
  const k = (0.48 * H) / (HEAD_UNITS.casingBottom - HEAD_UNITS.casingTop);
  const top = Math.max(0, Math.min(HEAD_UNITS.antennaTop - 43, (costumeTop(a.presenter.costume) ?? Infinity) - 20));
  const p = await placePresenter(base, a.presenter, k, { ux: HEAD_UNITS.left, uy: top, x: Math.round(W * 0.012), y: Math.round(H * 0.03) });
  // The banner: from the presenter's head's right edge to near the frame's right, from the top down to about half.
  const x0 = Math.round(Math.max(W * 0.33, p.box.x + (HEAD_UNITS.right - HEAD_UNITS.left) * k * 0.86));
  const region = { x: x0, y: Math.round(H * 0.04), width: Math.round(W * 0.975) - x0, height: Math.round(H * 0.56) };
  const banner = await layoutBanner(bannerLines(a.text, a.keyWord ?? null), family, { region, maxKeySize: 200, supportShare: 0.5, tiltDeg: -2.5 });
  const png = await sharp(base)
    .composite([...p.layers, svgLayer(bannerSvg(banner, a.seed))])
    .png()
    .toBuffer();
  const headHeight = (HEAD_UNITS.casingBottom - HEAD_UNITS.antennaTop) * k;
  return { png: new Uint8Array(png), geometry: { banner, presenter: p.box, headHeight, headShare: headHeight / H, sideFigures: [], halo: p.halo } };
}

/** A cast sprite trimmed and fitted to a height (at most a width), as a transparent PNG. */
async function fittedSprite(png: Uint8Array, maxW: number, maxH: number): Promise<{ buf: Buffer; width: number; height: number }> {
  const buf = await sharp(png).ensureAlpha().trim({ threshold: 10 }).resize({ width: maxW, height: maxH, fit: 'inside' }).png().toBuffer();
  const m = await sharp(buf).metadata();
  return { buf, width: m.width ?? maxW, height: m.height ?? maxH };
}

/** big-reaction (a recurring character's huge reaction, in our own expression): see the module's comment. */
export async function composeBigReaction(a: SceneThumbnailInput): Promise<SceneThumbnail> {
  const { width: W, height: H } = FRAME;
  const family = firstFamily(a.fontFamily);
  // The scene brighter, softer and simpler, so the face pops.
  const soft = await sceneBase(a.scene, a.background ?? '#0B0B0E', (s) => s.blur(5).modulate({ brightness: 1.12, saturation: 1.25 }));
  // The banner across the top: one line, the words as one key line.
  const words = a.text.trim().toUpperCase().split(/\s+/).filter(Boolean).join(' ');
  const banner = await layoutBanner([{ text: words, key: true }], family, { region: { x: Math.round(W * 0.07), y: Math.round(H * 0.025), width: Math.round(W * 0.86), height: Math.round(H * 0.3) }, maxKeySize: 230, tiltDeg: -2 });
  // The head 55–70% of the frame's height (antenna tips to the casing's bottom), its crown (the costume's top, or the
  // casing's) over the paper's lower edge: the paper under him, the words over him, so no word is ever hidden.
  const span = HEAD_UNITS.casingBottom - HEAD_UNITS.antennaTop;
  const k = ((BIG_HEAD_SHARE.max - 0.02) * H) / span;
  const crownU = costumeTop(a.presenter.costume) ?? HEAD_UNITS.casingTop;
  const paperBottom = banner.paper.y + banner.paper.height;
  const crownY = paperBottom - banner.paper.height * 0.36;
  // Never so high that his antenna tips reach into the words (a low costume, a wreath, would lift him that far).
  const wordsBottom = Math.max(...banner.lines.map((l) => l.box.y + l.box.height));
  const casingBottom = Math.max(crownY + (HEAD_UNITS.casingBottom - crownU) * k, wordsBottom + 6 + span * k);
  const cx = W * 0.54;
  // A radial lift behind the head.
  const headCy = casingBottom - ((HEAD_UNITS.casingBottom - HEAD_UNITS.casingTop) * k) / 2;
  const lift = `<defs><radialGradient id="lift" cx="${cx}" cy="${headCy}" r="${H * 0.62}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FFF6D0" stop-opacity="0.62"/><stop offset="0.55" stop-color="#FFF6D0" stop-opacity="0.25"/><stop offset="1" stop-color="#FFF6D0" stop-opacity="0"/></radialGradient></defs><rect width="${W}" height="${H}" fill="url(#lift)"/>`;
  const base = await sharp(soft).composite([svgLayer(lift)]).png().toBuffer();
  const p = await placePresenter(base, a.presenter, k, { ux: 500, uy: HEAD_UNITS.casingBottom, x: Math.round(cx), y: Math.round(casingBottom) });
  // The side figures: small, standing on the bottom edge at either side, clear of the head.
  const side: OverlayOptions[] = [];
  const sideBoxes: Box[] = [];
  const figures = (a.sideFigures ?? []).slice(0, 2);
  const roomLeft = Math.max(0, p.box.x - 16);
  const roomRight = Math.max(0, W - (p.box.x + p.box.width) - 16);
  for (const [i, sprite] of figures.entries()) {
    const right = figures.length === 1 ? roomRight >= roomLeft : i === 1;
    const room = right ? roomRight : roomLeft;
    if (room < 90) continue;
    const f = await fittedSprite(sprite, Math.min(room, Math.round(W * 0.26)), Math.round(H * 0.46));
    const left = right ? W - f.width - Math.round(W * 0.02) : Math.round(W * 0.02);
    const top = H - f.height - Math.round(H * 0.015);
    const alpha = await sharp(f.buf).ensureAlpha().extractChannel(3).blur(6).toBuffer();
    const shadow = await sharp({ create: { width: f.width, height: f.height, channels: 3, background: '#000000' } }).joinChannel(await sharp(alpha).linear(0.5, 0).toBuffer()).png().toBuffer();
    side.push({ input: shadow, left: Math.min(left + 6, W - f.width), top: Math.min(top + 6, H - f.height) }, { input: f.buf, left, top });
    sideBoxes.push({ x: left, y: top, width: f.width, height: f.height });
  }
  // Order: the figures, the paper, the head over the paper's lower edge, the words.
  const png = await sharp(base)
    .composite([...side, svgLayer(bannerSvg(banner, a.seed, 'paper')), ...p.layers, svgLayer(bannerSvg(banner, a.seed, 'words'))])
    .png()
    .toBuffer();
  const headHeight = span * k;
  return { png: new Uint8Array(png), geometry: { banner, presenter: p.box, headHeight, headShare: headHeight / H, sideFigures: sideBoxes, halo: p.halo } };
}

/** Whether every word of a banner stays inside the frame (its tilted boxes), with a margin. */
export function wordsInsideFrame(layout: BannerLayout, margin = 0): boolean {
  return layout.lines.every((l) => tiltedCorners(l.box, layout).every(([x, y]) => x >= margin && y >= margin && x <= FRAME.width - margin && y <= FRAME.height - margin));
}

export { viewBoxOf, elementSpan };
