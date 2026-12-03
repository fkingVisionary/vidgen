// views_vs_reference.png: 4 columns (front master, three-quarter, side, back) x 3 rows
//   row 1: the turnaround reference figure, registered to master units (casing box of the front = 170,268,660,498)
//   row 2: our SVG view with the boards' white sticker halo on near-black (presentation only)
//   row 3: onion overlay (ours at 55% over the reference)
// A strip of the untouched turnaround reference crop runs across the top.
// node sheet_views.mjs [out.png]   (default: SHEETS/views_vs_reference.png)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, MASCOT, VIEWS, REFERENCE, SHEETS } from './lib.mjs';
const REF = join(REFERENCE, 'character_turnaround_reference.png');
const OUTP = process.argv[2] || join(SHEETS, 'views_vs_reference.png');
mkdirSync(SHEETS, { recursive: true });
const cols = [[join(MASCOT, 'mascot_front.svg'), 79], [join(VIEWS, 'mascot_three_quarter.svg'), 184], [join(VIEWS, 'mascot_side.svg'), 286], [join(VIEWS, 'mascot_back.svg'), 381]];
const PW = 420, PH = 588, U = 1000 / PW, F = 8.99 / U, gap = 16, BG = '#0B0B0E';
const meta = await sharp(REF).metadata();
const big = await sharp(REF).resize({ width: Math.round(meta.width * F), kernel: 'lanczos3' }).removeAlpha().png().toBuffer();
const bm = await sharp(big).metadata();
const rows = [[], [], []];
for (const [svgPath, cx] of cols) {
  const left = Math.round((cx - 500 / 8.99) * F), top = Math.round((68.49 - 268 / 8.99) * F);
  const ex = { left: Math.max(0, left), top: Math.max(0, top) };
  ex.width = Math.min(PW - (ex.left - left), bm.width - ex.left); ex.height = Math.min(PH - (ex.top - top), bm.height - ex.top);
  const refP = await sharp({ create: { width: PW, height: PH, channels: 3, background: BG } })
    .composite([{ input: await sharp(big).extract(ex).png().toBuffer(), left: ex.left - left, top: ex.top - top }]).png().toBuffer();
  const art = await sharp(readFileSync(svgPath), { density: 72 * PW / 1000 }).resize({ width: PW, height: PH }).png().toBuffer();
  const halo = 4;
  const blurred = await sharp(art).extractChannel(3).blur(halo * 0.6).png().toBuffer();
  const mask = await sharp(blurred).threshold(6).extractChannel(0).toColourspace('b-w').png().toBuffer();
  const white = await sharp({ create: { width: PW, height: PH, channels: 3, background: '#FFFFFF' } }).joinChannel(mask).png().toBuffer();
  const mine = await sharp({ create: { width: PW, height: PH, channels: 3, background: BG } }).composite([{ input: white }, { input: art }]).png().toBuffer();
  const half = await sharp(art).ensureAlpha().linear([1, 1, 1, 0.55], [0, 0, 0, 0]).png().toBuffer();
  rows[0].push(refP); rows[1].push(mine); rows[2].push(await sharp(refP).composite([{ input: half }]).png().toBuffer());
}
const SW = 4 * PW + 5 * gap;
const strip = await sharp(REF).resize({ width: SW - 2 * gap, kernel: 'lanczos3' }).removeAlpha().png().toBuffer();
const sm = await sharp(strip).metadata();
const H = gap + sm.height + gap + 3 * (PH + gap);
const layers = [{ input: strip, left: gap, top: gap }];
rows.forEach((r, ri) => r.forEach((b, ci) => layers.push({ input: b, left: gap + ci * (PW + gap), top: gap + sm.height + gap + ri * (PH + gap) })));
writeFileSync(OUTP, await sharp({ create: { width: SW, height: H, channels: 3, background: '#2a2a2a' } }).composite(layers).png().toBuffer());
console.log('sheet', OUTP, SW, H);
