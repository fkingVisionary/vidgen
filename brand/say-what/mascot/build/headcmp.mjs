// Pair each reference expression head with my head, both scaled so the TV casing is CW px wide and
// framed by the same casing-relative window, on the boards' near-black. Output: one sheet.
// node headcmp.mjs <out.png> [CW=300] [headDir=../heads] [suffix=''] [haloPx=0]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, BUILD, HEADS, REFERENCE } from './lib.mjs';
const [, , out, cwArg = '300', headDir = HEADS, suffix = '', haloArg = '0'] = process.argv;
const CW = Number(cwArg);
const LIB = join(REFERENCE, 'character_expression_library.png');
// casing outer-contour boxes in the library crop (measured from ASCII colour maps)
const REF = {
  neutral: [37, 57.5, 62, 48.5], thinking: [105, 57.5, 62, 48.5], shocked: [170, 57.5, 62, 48.5],
  excited: [241, 57.5, 62, 48.5], skeptical: [307, 57.5, 63, 48.5], investigating: [375, 57.5, 64, 48.5],
};
// my casing box in head-file canvas units (head space bbox 176.3,297.3,647.8,494.6 through HEAD_T)
const m = (readFileSync(join(BUILD, 'build.mjs'), 'utf8').match(/HEAD_T = process\.env\.HEAD_T \|\| '([^']+)'/) || [])[1];
const [tx, ty, s] = m.match(/-?\d*\.?\d+/g).map(Number);
// casing outer-contour box in MASTER units: x 170-830, y 268-766
const MY = [170 * s + tx, 268 * s + ty, 660 * s, 498 * s];
// window around the casing, in casing widths
const WIN = process.env.WIN ? Object.fromEntries(process.env.WIN.split(',').map((v, i) => [['l', 'r', 't', 'b'][i], Number(v)])) : { l: 0.28, r: 0.62, t: 0.62, b: 0.42 };
const TILES = process.env.TILES || '';
const BG = { r: 11, g: 11, b: 14, alpha: 1 };
async function frame(buf, box, k) {
  // buf: image whose pixel coords map box -> scaled by k already applied
  const meta = await sharp(buf).metadata();
  const [bx, by, bw] = box.map((v) => v * k);
  const L = Math.round(bx - WIN.l * CW), T = Math.round(by - WIN.t * CW);
  const Wd = Math.round(CW * (1 + WIN.l + WIN.r)), Hd = Math.round(CW * (box[3] / box[2]) + CW * (WIN.t + WIN.b));
  const ext = { top: Math.max(0, -T), left: Math.max(0, -L), bottom: Math.max(0, T + Hd - meta.height), right: Math.max(0, L + Wd - meta.width) };
  const padded = await sharp(buf).extend({ ...ext, background: BG }).flatten({ background: BG }).png().toBuffer();
  return sharp(padded).extract({ left: L + ext.left, top: T + ext.top, width: Wd, height: Hd }).png().toBuffer();
}
const tiles = [];
for (const f of Object.keys(REF)) {
  const rb = REF[f]; const kr = CW / rb[2];
  const lib = await sharp(LIB).resize({ width: Math.round(470 * kr), kernel: 'lanczos3' }).png().toBuffer();
  tiles.push(await frame(lib, rb, kr));
  if (TILES) writeFileSync(`${TILES}/tile_ref_${f}.png`, tiles[tiles.length - 1]);
  const svg = readFileSync(`${headDir}/head_${f}${suffix}.svg`);
  const km = CW / MY[2];
  let art = await sharp(svg, { density: 72 * km }).resize({ width: Math.round(600 * km) }).png().toBuffer();
  if (Number(haloArg) > 0) {
    // white sticker halo like the boards (presentation only)
    const h = Number(haloArg); const meta = await sharp(art).metadata();
    const a = await sharp(art).extractChannel(3).blur(h * 0.6).threshold(6).toColourspace('b-w').png().toBuffer();
    const white = await sharp({ create: { width: meta.width, height: meta.height, channels: 3, background: '#FFFFFF' } }).joinChannel(a).png().toBuffer();
    art = await sharp({ create: { width: meta.width, height: meta.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: white }, { input: art }]).png().toBuffer();
  }
  const onBg = await sharp({ create: { width: Math.round(600 * km), height: Math.round(600 * km), channels: 4, background: BG } }).composite([{ input: art }]).png().toBuffer();
  tiles.push(await frame(onBg, MY, km));
  if (TILES) writeFileSync(`${TILES}/tile_my_${f}.png`, tiles[tiles.length - 1]);
}
const tm = await sharp(tiles[0]).metadata();
const gap = 14, cols = 4, rows = Math.ceil(tiles.length / cols);
const sheet = await sharp({ create: { width: cols * (tm.width + gap) + gap, height: rows * (tm.height + gap) + gap, channels: 3, background: '#2a2a2a' } })
  .composite(tiles.map((t, i) => ({ input: t, left: gap + (i % cols) * (tm.width + gap), top: gap + Math.floor(i / cols) * (tm.height + gap) })))
  .png().toBuffer();
writeFileSync(out, sheet);
console.log('headcmp', out);
