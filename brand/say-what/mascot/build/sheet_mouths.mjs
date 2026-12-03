// Review sheet of the talking mouths (../mouths/), approved by the owner (SW-014): one block per speaking
// expression with
//   - the full head wearing each state (closed | half | open) on near-black with the boards' white
//     sticker halo (presentation only), the rest state framed in yellow: the approved state, or for the
//     mouthless skeptical face an extra tile of the approved head as drawn;
//   - a 64 px row: each state rendered 64 px wide, shown x3 nearest-neighbour and at 1:1 on near-black
//     and on white;
//   - a talking strip: rest (no narration), 12 frames driven by a made-up loudness sequence (bars under
//     the frames), rest again.
// The sheet is composed at 1800 px wide, so the 1:1 tiles really are 64 px. Writes SHEETS/mouths.png
// (lib.mjs) and ../../review/mouths.jpg (quality 82, as review.mjs).
// node sheet_mouths.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, SHEETS, REVIEW } from './lib.mjs';
import { SPEAKING, EXPRESSIONS, STATES, approvedHead, headWith } from './mouthlib.mjs';

mkdirSync(SHEETS, { recursive: true });
const BG = '#1a1a1a', DARK = '#0B0B0E', WHITE = '#FFFFFF', YELLOW = '#FFD700', TEXT = '#F2F2F2', DIM = '#A8A8A8';
const WIDTH = 1800, M = 24; // sheet width, outer margin
const BIG = 300; //             full head tiles: at most this height in px (cropped to the expression's art)
const SMALL = 124; //           talking-strip frames: at most this height in px
const PAD = 14; //              margin round the art, in head-canvas px (room for the halo)
// A made-up loudness sequence (0..1, one value per frame) and the state thresholds the strip uses.
export const LOUDNESS = [0.04, 0.32, 0.78, 0.62, 0.26, 0.06, 0.44, 0.92, 0.7, 0.36, 0.12, 0.5];
export const stateFor = (v) => (v < 0.2 ? 'closed' : v < 0.55 ? 'half' : 'open');

// The union of the rendered art of some head SVGs (600 x 600 canvas), plus PAD: [x, y, w, h].
async function artBox(svgs) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const svg of svgs) {
    const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      if (data[(y * info.width + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
    }
  }
  return [x0 - PAD, y0 - PAD, x1 - x0 + 2 * PAD, y1 - y0 + 2 * PAD];
}
const cropTo = (svg, box) => svg.replace('viewBox="0 0 600 600"', `viewBox="${box.join(' ')}"`);
// A head SVG cropped to `box`, rasterised `height` px tall on `bg`, with the boards' white sticker halo
// (as present.mjs; presentation only).
async function halo(svg, box, height, bg = DARK) {
  const art = await sharp(Buffer.from(cropTo(svg, box)), { density: (72 * height) / box[3] }).resize({ height }).png().toBuffer();
  const { width: w, height: h } = await sharp(art).metadata();
  const r = Math.max(2, Math.round(h / 85));
  const alpha = await sharp(art).extractChannel(3).blur(r * 0.6).threshold(6).toColourspace('b-w').png().toBuffer();
  const white = await sharp({ create: { width: w, height: h, channels: 3, background: WHITE } }).joinChannel(alpha).png().toBuffer();
  return sharp({ create: { width: w, height: h, channels: 3, background: bg } }).composite([{ input: white }, { input: art }]).png().toBuffer();
}
// The head rendered 64 px wide (as overview.mjs) and flattened on `bg`.
async function px64(svg, bg) {
  const small = await sharp(Buffer.from(svg), { density: 300 }).resize({ width: 64 }).png().toBuffer();
  return sharp({ create: { width: 64, height: 64, channels: 3, background: bg } }).composite([{ input: small }]).png().toBuffer();
}
const frame = async (buf, colour, t = 4) => {
  const m = await sharp(buf).metadata();
  return sharp({ create: { width: m.width + 2 * t, height: m.height + 2 * t, channels: 3, background: colour } })
    .composite([{ input: buf, left: t, top: t }]).png().toBuffer();
};

const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const texts = [];
const text = (x, y, size, weight, fill, t, anchor = 'start') =>
  texts.push(`<text x="${x}" y="${y}" font-family="Inter" font-weight="${weight}" font-size="${size}" fill="${fill}" text-anchor="${anchor}">${esc(t)}</text>`);
const comps = [];
const rects = [];

text(M, 46, 30, 700, TEXT, 'Say What? talking mouths: closed | half | open for each speaking expression');
text(M, 78, 18, 400, DIM, 'Approved by the owner on 2026-12-03 (SW-014). Yellow frame = the rest state, the approved face exactly as drawn. The other states show only while it talks.');
text(M, 102, 18, 400, DIM, 'Neutral is mouthless and never speaks: a neutral beat with speech is spoken with the default face. Heads are cropped to their art; halo = presentation only.');
text(M, 126, 18, 400, DIM, 'Talking strips: rest, one made-up loudness sequence (bars; closed below 0.20, half below 0.55, open from 0.55), rest. 64 px: x3 nearest, then 1:1 on near-black and on white.');
let y = 140;

const NAMES = {
  default: 'DEFAULT - the presenter face of the master (shown on the shared head)',
  excited: 'EXCITED', shocked: 'SHOCKED', thinking: 'THINKING (with its chin-rest hand)',
  investigating: 'INVESTIGATING (with its magnifier)',
  skeptical: 'SKEPTICAL - the approved face has no mouth and keeps none at rest; closed is a short flat line, between words only',
};
for (const expr of EXPRESSIONS) {
  const approved = SPEAKING[expr].approved;
  text(M, y + 26, 22, 700, YELLOW, NAMES[expr]);
  text(WIDTH - M, y + 26, 18, 400, DIM, approved ? `approved mouth = ${approved}` : 'approved face: no mouth (rest)', 'end');
  const top = y + 40;
  const heads = Object.fromEntries(STATES.map((s) => [s, headWith(expr, s)]));
  // The face at rest: the approved state, or (no approved state: a mouthless face) the approved head itself.
  const rest = approved ? heads[approved] : approvedHead(expr);
  const box = await artBox([...Object.values(heads), rest]);

  // Full heads: the rest tile first when it is none of the states, all of them left of the 64 px row.
  const tiles = [...(approved ? [] : [['rest', rest, 'rest - approved, no mouth']]), ...STATES.map((s) => [s, heads[s], `${s} - ${s === approved ? 'approved' : 'new'}`])];
  const room = WIDTH - M - (3 * 192 + 2 * 24) - 24 - M - (tiles.length - 1) * 16;
  const big = Math.min(BIG, Math.floor(((room / tiles.length - 8) * box[3]) / box[2]));
  let x = M;
  for (const [s, svg, label] of tiles) {
    const atRest = s === approved || s === 'rest';
    const tile = await frame(await halo(svg, box, big), atRest ? YELLOW : BG);
    const tw = (await sharp(tile).metadata()).width;
    comps.push({ input: tile, left: x, top });
    text(x + tw / 2, top + BIG + 34, 18, 600, atRest ? YELLOW : TEXT, label, 'middle');
    x += tw + 16;
  }

  // 64 px row (the whole head canvas, as heads_64 and the overview).
  x = WIDTH - M - 3 * 192 - 2 * 24;
  for (const s of STATES) {
    const dark = await px64(heads[s], DARK), white = await px64(heads[s], WHITE);
    comps.push({ input: await sharp(dark).resize({ width: 192, kernel: 'nearest' }).png().toBuffer(), left: x, top: top + 4 });
    comps.push({ input: dark, left: x, top: top + 4 + 192 + 12 });
    comps.push({ input: white, left: x + 64 + 12, top: top + 4 + 192 + 12 });
    text(x + 96, top + BIG + 34, 18, 600, s === approved ? YELLOW : TEXT, `${s} at 64 px`, 'middle');
    x += 192 + 24;
  }

  // Talking strip: no narration (rest), the loudness sequence, no narration again.
  const strip = [null, ...LOUDNESS, null];
  const stripTop = top + BIG + 52;
  const small = Math.min(SMALL, Math.floor((((WIDTH - 2 * M) / strip.length - 6) * box[3]) / box[2]));
  const fw = Math.round((small * box[2]) / box[3]);
  const step = (WIDTH - 2 * M - fw) / (strip.length - 1);
  for (const [i, v] of strip.entries()) {
    const s = v === null ? 'rest' : stateFor(v);
    const atRest = v === null || s === approved;
    const fx = Math.round(M + i * step);
    comps.push({ input: await halo(v === null ? rest : heads[s], box, small), left: fx, top: stripTop });
    const barH = Math.round((v ?? 0) * 36);
    if (barH) rects.push(`<rect x="${fx + 10}" y="${stripTop + SMALL + 4 + 36 - barH}" width="${fw - 20}" height="${barH}" fill="${atRest ? YELLOW : '#6B6F78'}"/>`);
    text(fx + fw / 2, stripTop + SMALL + 60, 15, 600, atRest ? YELLOW : TEXT, v === null ? 'rest' : `${i} ${s} ${v.toFixed(2)}`, 'middle');
  }
  y = stripTop + SMALL + 74;
}

const H = y + 12;
comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${H}">${rects.join('')}${texts.join('')}</svg>`), left: 0, top: 0 });
const png = await sharp({ create: { width: WIDTH, height: H, channels: 3, background: BG } }).composite(comps).png().toBuffer();
writeFileSync(join(SHEETS, 'mouths.png'), png);
const info = await sharp(png).jpeg({ quality: 82, mozjpeg: true }).toFile(join(REVIEW, 'mouths.jpg'));
console.log(`review/mouths.jpg ${info.width}x${info.height} ${(info.size / 1024).toFixed(0)} KB; PNG ->`, join(SHEETS, 'mouths.png'));
