// Build the master and expression review images (run after build.mjs). PNGs go to SHEETS (lib.mjs:
// $SHEETS_DIR or <tmp>/say-what-sheets); review.mjs turns the ones kept in ../../review into JPEGs.
//   master_vs_reference.png      turnaround front ref | master (board-style halo, presentation only) | onion overlay
//                                (master 55% over the ref, casing boxes aligned) | master on white | full-body ref (3/4)
//   expressions_vs_reference.png pairs (library head, our head) at equal casing width, board-style halo
//   master_64.png                64 px wide master, transparent
//   master_on_dark.png           master on #0B0B0E: raw (left) and with the boards' white sticker halo (right)
//   heads_64.png                 the six heads rendered at 64 px, shown x5 nearest-neighbour (legibility check)
// node sheets.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, BUILD, MASCOT, HEADS, REFERENCE as R, SHEETS } from './lib.mjs';
const T = join(BUILD, 'svgtool.mjs');
const MASTER = join(MASCOT, 'mascot_front.svg');
const run = (...a) => execFileSync('node', a, { cwd: BUILD, stdio: 'pipe' }).toString().trim();
const OUTD = join(SHEETS, 'tiles');
mkdirSync(OUTD, { recursive: true });
const F = `${SHEETS}/`; // output folder for the sheets

// ---- master vs reference
run('crop.mjs', `${R}/character_turnaround_reference.png`, `${OUTD}/ref_turn_front.png`, '34', '44', '92', '152', '6');
run('present.mjs', MASTER, `${OUTD}/master_halo.png`, '640');
run(T, 'onbg', MASTER, `${OUTD}/master_white.png`, '#FFFFFF', '640');
run('overlay.mjs', `${R}/character_turnaround_reference.png`, '42.27,68.49,73.41,55.38', MASTER, '170,268,660,498', `${OUTD}/overlay3.png`, '7', '9,24,9,72');
const om = await sharp(`${OUTD}/overlay3.png`).metadata();
const pw = (om.width - 64) / 3;
await sharp(`${OUTD}/overlay3.png`).extract({ left: pw + 32, top: 16, width: pw, height: om.height - 32 }).toFile(`${OUTD}/overlay_onion.png`);
run(T, 'sheet', `${F}master_vs_reference.png`, '800', `${OUTD}/ref_turn_front.png`, `${OUTD}/master_halo.png`, `${OUTD}/overlay_onion.png`, `${OUTD}/master_white.png`, `${R}/character_full_body_reference.png`);

// ---- expressions vs reference
run('headcmp.mjs', `${F}expressions_vs_reference.png`, '240', HEADS, '', '7');

// ---- 64 px master + on dark
run(T, 'render', MASTER, `${F}master_64.png`, '64');
run(T, 'onbg', MASTER, `${OUTD}/dark_raw.png`, '#0B0B0E', '700');
run('present.mjs', MASTER, `${OUTD}/dark_halo.png`, '700', '#0B0B0E', '9');
const a = await sharp(`${OUTD}/dark_raw.png`).metadata(), b = await sharp(`${OUTD}/dark_halo.png`).metadata();
const H = Math.max(a.height, b.height) + 40;
await sharp({ create: { width: a.width + b.width + 60, height: H, channels: 3, background: '#0B0B0E' } })
  .composite([{ input: `${OUTD}/dark_raw.png`, left: 20, top: 20 }, { input: `${OUTD}/dark_halo.png`, left: a.width + 40, top: 20 + Math.round((a.height - b.height) / 2) }])
  .png().toFile(`${F}master_on_dark.png`);

// ---- heads at 64 px (x5 nearest-neighbour) on near-black and on white, plus the master at 64
const tiles = [];
for (const bg of ['#0B0B0E', '#FFFFFF']) {
  for (const e of ['master', 'neutral', 'thinking', 'shocked', 'excited', 'skeptical', 'investigating']) {
    const src = e === 'master' ? MASTER : join(HEADS, `head_${e}.svg`);
    run(T, 'render', src, `${OUTD}/s64_${e}.png`, '64');
    const m = await sharp(`${OUTD}/s64_${e}.png`).metadata();
    const big = await sharp(`${OUTD}/s64_${e}.png`).resize({ width: m.width * 5, kernel: 'nearest' }).png().toBuffer();
    const bm = await sharp(big).metadata();
    tiles.push({ buf: await sharp({ create: { width: 64 * 5, height: 90 * 5, channels: 3, background: bg } }).composite([{ input: big, left: 0, top: Math.round((90 * 5 - bm.height) / 2) }]).png().toBuffer(), w: 320, h: 450 });
  }
}
const cols = 7, gap = 12;
await sharp({ create: { width: cols * (320 + gap) + gap, height: 2 * (450 + gap) + gap, channels: 3, background: '#2a2a2a' } })
  .composite(tiles.map((t, i) => ({ input: t.buf, left: gap + (i % cols) * (320 + gap), top: gap + Math.floor(i / cols) * (450 + gap) })))
  .png().toFile(`${F}heads_64.png`);
console.log('sheets done ->', SHEETS);
