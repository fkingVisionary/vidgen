// poses_vs_reference.png: for each pose, column = [pose-library reference crop (upscaled),
// our pose framed like the reference (head to upper legs), our full-body pose], on the boards' near-black
// with the boards' white sticker halo (presentation only; the halo is not part of the SVGs).
// node sheet_poses.mjs [out.png]   (default: SHEETS/poses_vs_reference.png)
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, POSES_DIR, REFERENCE, SHEETS } from './lib.mjs';
const REF = join(REFERENCE, 'character_pose_library.png');
const out = process.argv[2] || join(SHEETS, 'poses_vs_reference.png');
mkdirSync(SHEETS, { recursive: true });
const BG = '#0B0B0E';
// reference crops in the 690 x 175 pose library (x, y, w, h)
const poses = [
  ['presenting', 'PRESENTING', [8, 38, 142, 137]],
  ['shrug_laugh', 'SHRUG / LAUGH', [148, 38, 142, 137]],
  ['reading_question', 'READING ? (BOOK)', [286, 30, 142, 145]],
  ['investigating', 'INVESTIGATING', [423, 38, 136, 137]],
  ['shocked', 'SHOCKED', [548, 22, 142, 153]],
];
async function halo(svgPath, width) {
  const svg = readFileSync(svgPath, 'utf8');
  const art = await sharp(Buffer.from(svg), { density: (72 * width) / 1000 }).resize({ width }).png().toBuffer();
  const { width: w, height: h } = await sharp(art).metadata();
  const r = Math.max(3, Math.round(width / 70)), pad = r * 2;
  const artP = await sharp(art).extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const mask = await sharp(await sharp(artP).extractChannel(3).blur(r * 0.6).png().toBuffer()).threshold(6).extractChannel(0).toColourspace('b-w').png().toBuffer();
  const white = await sharp({ create: { width: w + 2 * pad, height: h + 2 * pad, channels: 3, background: '#FFFFFF' } }).joinChannel(mask).png().toBuffer();
  return sharp({ create: { width: w + 2 * pad, height: h + 2 * pad, channels: 3, background: BG } }).composite([{ input: white }, { input: artP }]).png().toBuffer();
}
const COLW = 420, REFH = 400, FULLH = 560, GAP = 24, TOP = 70, LABEL = 44;
const cols = [];
for (const [file, label, [x, y, w, h]] of poses) {
  const ref = await sharp(readFileSync(REF)).extract({ left: x, top: y, width: w, height: h }).resize({ height: REFH, width: COLW, fit: 'contain', background: BG, kernel: 'lanczos3' }).png().toBuffer();
  const full = await halo(join(POSES_DIR, `pose_${file}.svg`), 700);
  const fm = await sharp(full).metadata();
  // reference framing: antenna tips to upper legs (master y ~ 60 .. 1150 of 1400)
  const crop = await sharp(full).extract({ left: 0, top: Math.round(fm.height * 0.02), width: fm.width, height: Math.round(fm.height * 0.80) }).resize({ height: REFH, width: COLW, fit: 'contain', background: BG }).png().toBuffer();
  const fullR = await sharp(full).resize({ height: FULLH, width: COLW, fit: 'contain', background: BG }).png().toBuffer();
  cols.push({ label, ref, crop, fullR });
}
const W = GAP + poses.length * (COLW + GAP);
const H = TOP + LABEL + REFH + GAP + LABEL + REFH + GAP + LABEL + FULLH + GAP;
const esc = (t) => t.replace(/&/g, '&amp;');
const text = [];
text.push(`<text x="${GAP}" y="46" font-family="DejaVu Sans" font-weight="bold" font-size="30" fill="#FFD700">SAY WHAT? POSE LIBRARY - reference vs SVG poses from the locked master</text>`);
const rows = [
  [TOP, 'REFERENCE (pose library crop, upscaled)'],
  [TOP + LABEL + REFH + GAP, 'SVG POSE (same framing; white halo = board presentation only)'],
  [TOP + 2 * (LABEL + REFH + GAP), 'SVG POSE, FULL BODY MASTER CANVAS (1000 x 1400)'],
];
const comps = [];
cols.forEach((c, i) => {
  const x = GAP + i * (COLW + GAP);
  comps.push({ input: c.ref, left: x, top: rows[0][0] + LABEL });
  comps.push({ input: c.crop, left: x, top: rows[1][0] + LABEL });
  comps.push({ input: c.fullR, left: x, top: rows[2][0] + LABEL });
  text.push(`<text x="${x + COLW / 2}" y="${rows[0][0] + 30}" text-anchor="middle" font-family="DejaVu Sans" font-weight="bold" font-size="22" fill="#FFFFFF">${esc(c.label)}</text>`);
});
rows.forEach(([y, t], r) => { if (r > 0) text.push(`<text x="${GAP}" y="${y + 30}" font-family="DejaVu Sans" font-size="18" fill="#9A9AA0">${esc(t)}</text>`); });
text.push(`<text x="${W - GAP}" y="46" text-anchor="end" font-family="DejaVu Sans" font-size="18" fill="#9A9AA0">row 1: ${esc(rows[0][1])}</text>`);
const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${text.join('')}</svg>`);
comps.push({ input: overlay, left: 0, top: 0 });
await sharp({ create: { width: W, height: H, channels: 3, background: '#141417' } }).composite(comps).png().toFile(out);
console.log('sheet', out, W, H);
