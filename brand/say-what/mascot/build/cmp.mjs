// Registered comparison: for each view, crop the turnaround reference so that it maps onto master units
// (x_m = 500 + (x_ref - cx) * 8.99, y_m = 268 + (y_ref - 68.49) * 8.99: the master's own registration of the
// turnaround front casing box), then show [reference | onion overlay | our view on near-black].
// node cmp.mjs <out.png> <view.svg>:<cx_ref> [...]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, REFERENCE } from './lib.mjs';
const REF = join(REFERENCE, 'character_turnaround_reference.png');
const [, , out, ...pairs] = process.argv;
const PW = 500, PH = 700, U = 1000 / PW; // 2 master units per output px
const F = 8.99 / U; // output px per reference px
const meta = await sharp(REF).metadata();
const big = await sharp(REF).resize({ width: Math.round(meta.width * F), kernel: 'lanczos3' }).removeAlpha().png().toBuffer();
const bm = await sharp(big).metadata();
const panels = [];
for (const p of pairs) {
  const [svgPath, cxS] = p.split(':');
  const cx = Number(cxS);
  const left = Math.round((cx - 500 / 8.99) * F), top = Math.round((68.49 - 268 / 8.99) * F);
  const ex = { left: Math.max(0, left), top: Math.max(0, top) };
  ex.width = Math.min(PW, bm.width - ex.left); ex.height = Math.min(PH, bm.height - ex.top);
  const refP = await sharp({ create: { width: PW, height: PH, channels: 3, background: '#0B0B0E' } })
    .composite([{ input: await sharp(big).extract(ex).png().toBuffer(), left: ex.left - left, top: ex.top - top }]).png().toBuffer();
  const svg = readFileSync(svgPath);
  const art = await sharp(svg, { density: 72 * PW / 1000 * 1 }).resize({ width: PW, height: PH }).png().toBuffer();
  // boards' white sticker halo (presentation only) so ink edges read on near-black like the reference
  const halo = 5;
  const blurred = await sharp(art).extractChannel(3).blur(halo * 0.6).png().toBuffer();
  const mask = await sharp(blurred).threshold(6).extractChannel(0).toColourspace('b-w').png().toBuffer();
  const white = await sharp({ create: { width: PW, height: PH, channels: 3, background: '#FFFFFF' } }).joinChannel(mask).png().toBuffer();
  const mine = await sharp({ create: { width: PW, height: PH, channels: 3, background: '#0B0B0E' } }).composite([{ input: white }, { input: art }]).png().toBuffer();
  const half = await sharp(art).ensureAlpha().linear([1, 1, 1, 0.55], [0, 0, 0, 0]).png().toBuffer();
  const blend = await sharp(refP).composite([{ input: half }]).png().toBuffer();
  panels.push(refP, blend, mine);
}
const gap = 12;
const n = panels.length;
const sheet = await sharp({ create: { width: n * PW + (n + 1) * gap, height: PH + 2 * gap, channels: 3, background: '#2a2a2a' } })
  .composite(panels.map((b, i) => ({ input: b, left: gap + i * (PW + gap), top: gap }))).png().toBuffer();
writeFileSync(out, sheet);
console.log('cmp', out);
