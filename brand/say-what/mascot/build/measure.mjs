// Measure the master's proportions from RENDERED pixels (strokes included), one layer at a time.
// Renders each named group in isolation at 1 px = 1 master unit (1000 x 1400) and reports its alpha
// bounding box, then the key ratios against attempt A's measurement of the turnaround front view.
// node measure.mjs [master.svg]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, MASCOT } from './lib.mjs';
const file = process.argv[2] || join(MASCOT, 'mascot_front.svg');
const s = readFileSync(file, 'utf8');
const defs = s.slice(s.indexOf('<defs>'), s.indexOf('</defs>') + 7);
function groupSpan(str, start) {
  const re = /<g\b[^>]*?(\/?)>|<\/g>/g; re.lastIndex = start; let depth = 0, m;
  while ((m = re.exec(str))) { if (m[0] === '</g>') { depth--; if (depth === 0) return re.lastIndex; } else if (!m[1]) depth++; }
  throw new Error('unbalanced');
}
const grab = (id) => { const i = s.indexOf(`<g id="${id}"`); if (i < 0) throw new Error(id); return s.slice(i, groupSpan(s, i)); };
async function bbox(markup) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1000 1400" width="1000" height="1400">${defs}${markup}</svg>`;
  const { data, info } = await sharp(Buffer.from(svg), { density: 72 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * 4 + 3] > 127) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  return { x0, y0, x1: x1 + 1, y1: y1 + 1, w: x1 + 1 - x0, h: y1 + 1 - y0 };
}
const ids = ['character', 'antennae', 'casing', 'screen', 'vents', 'face', 'backpack', 'body', 'hood', 'torso', 'question-mark', 'arm-right', 'arm-right-glove', 'legs', 'shoes', 'shoe-right'];
const B = {};
for (const id of ids) B[id] = await bbox(grab(id));
for (const id of ids) { const b = B[id]; console.log(id.padEnd(16), `x ${b.x0}-${b.x1}  y ${b.y0}-${b.y1}  (${b.w} x ${b.h})`); }
const tot = B.character.h, cas = B.casing;
const r = (v) => v.toFixed(3);
const sideOf = (b) => b; // eslint
console.log('\nKEY RATIOS (master | turnaround front, A measured)');
console.log('total height (antenna top -> sole)  ', tot, '| 1270');
console.log('casing W x H (outer)                ', cas.w, 'x', cas.h, ' aspect', r(cas.w / cas.h), '| 660 x 498, 1.327');
console.log('head width : total height           ', r(cas.w / tot), '| 0.521');
console.log('casing height : total height        ', r(cas.h / tot), '| 0.393');
console.log('antenna (ball top -> casing top) / casing H', r((cas.y0 - B.antennae.y0) / cas.h), '| 0.354 (A master 0.361)');
console.log('antenna band / total                ', r((cas.y0 - B.antennae.y0) / tot), '| 0.139');
console.log('hoodie band (casing foot -> hem) / total', r((B.torso.y1 - cas.y1) / tot), '| 0.234');
const shoeTop = B.shoes.y0;
console.log('visible trousers (hem -> shoe top) / total', r((shoeTop - B.torso.y1) / tot), '| 0.073');
console.log('shoes (shoe top -> sole) / total    ', r((B.shoes.y1 - shoeTop) / tot), '| 0.161 (A master 0.157)');
console.log('shoes span / casing width           ', r(B.shoes.w / cas.w), '| 0.874');
console.log('screen outline outer W,H / casing   ', r(B.screen.w / cas.w), r(B.screen.h / cas.h), '| 0.827 0.787 (front view, no side panel)');
console.log('screen inset L/R/T/B (u)            ', B.screen.x0 - cas.x0, cas.x1 - B.screen.x1, B.screen.y0 - cas.y0, cas.y1 - B.screen.y1, '| 57 57 53 53 (front view)');
console.log('glove bottom                        ', B['arm-right-glove'].y1, '| ~1121');
console.log('sleeve/glove outer left edge        ', Math.min(B['arm-right'].x0), '| ~171-183');
