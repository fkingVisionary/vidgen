// Structural + palette + geometry checks for the final mascot set.
//  - required layer ids present (master and heads), no duplicate ids
//  - SVG 1.1, viewBox, no <image>, no filters, no <style>/<script>, no external href/url()
//  - only palette tokens (+ the two documented shades) used as colours
//  - #head inner markup minus #face and prop-* overlays is byte-identical in all 7 files
//  - shared head defs (casing-shape, casing-clip, screen-shape) identical
//  - every head file renders fully inside its 600 x 600 canvas (alpha bbox with margin)
//  - well-formed XML (lib.mjs xmlProblem)
// node verify.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, MASCOT, HEADS, xmlProblem } from './lib.mjs';
const files = ['mascot_front', 'head_neutral', 'head_thinking', 'head_shocked', 'head_excited', 'head_skeptical', 'head_investigating'];
const pathOf = (f) => (f === 'mascot_front' ? join(MASCOT, `${f}.svg`) : join(HEADS, `${f}.svg`));
const need = {
  master: ['character', 'head', 'antennae', 'antenna-left', 'antenna-right', 'casing', 'vents', 'screen', 'face', 'brows', 'eyes', 'mouth',
    'backpack', 'backpack-straps', 'body', 'torso', 'hood', 'question-mark', 'arm-left', 'arm-right', 'arm-left-glove', 'arm-right-glove', 'legs', 'shoes', 'shoe-left', 'shoe-right'],
  head: ['head', 'antennae', 'antenna-left', 'antenna-right', 'casing', 'vents', 'screen', 'face', 'brows', 'eyes', 'mouth'],
};
const PALETTE = new Set(['#FFD700', '#FFFFFF', '#0B0B0E', '#E53935', '#F2AE00', '#D4DEE8']);
function groupSpan(s, start) {
  const re = /<g\b[^>]*?(\/?)>|<\/g>/g; re.lastIndex = start; let depth = 0, m;
  while ((m = re.exec(s))) { if (m[0] === '</g>') { depth--; if (depth === 0) return re.lastIndex; } else if (!m[1]) depth++; }
  throw new Error('unbalanced');
}
function strip(s, idRe) { let out = s, m; const re = new RegExp(`<g id="(${idRe})"`); while ((m = re.exec(out))) { const e = groupSpan(out, m.index); out = out.slice(0, m.index) + out.slice(e); } return out; }
const heads = {}, defsMap = {};
let ok = true;
const fail = (msg) => { ok = false; console.log('  FAIL', msg); };
for (const f of files) {
  const s = readFileSync(pathOf(f), 'utf8');
  const xml = xmlProblem(s);
  if (xml) fail(`${f}: not well-formed XML (${xml})`);
  const idList = [...s.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const ids = new Set(idList);
  const dups = idList.filter((v, i) => idList.indexOf(v) !== i);
  const req = f === 'mascot_front' ? need.master : need.head;
  const missing = req.filter((id) => !ids.has(id));
  const props = [...ids].filter((i) => /^prop-[a-z]+$/.test(i));
  const bad = [
    /<image\b/i.test(s) && 'raster <image>', /<filter\b|filter=/i.test(s) && 'filter', /<style\b|<script\b/i.test(s) && 'style/script',
    /(?:xlink:)?href="(?!#)/.test(s) && 'external href', /url\((?!#)/.test(s) && 'external url()', /data:/.test(s) && 'data URI',
    /<(?:linear|radial)Gradient\b/.test(s) && 'gradient',
    !/viewBox="/.test(s) && 'no viewBox', !/version="1\.1"/.test(s) && 'no version=1.1',
  ].filter(Boolean);
  const colours = new Set([...s.matchAll(/(?:fill|stroke)="(#[0-9A-Fa-f]{3,8})"/g)].map((m) => m[1].toUpperCase()));
  const offPalette = [...colours].filter((c) => !PALETTE.has(c));
  const hs = s.indexOf('<g id="head"'); const he = groupSpan(s, hs);
  const headTag = s.slice(hs, s.indexOf('>', hs) + 1);
  const inner = s.slice(s.indexOf('>', hs) + 1, he - 4);
  heads[f] = strip(strip(inner, 'face'), 'prop-[a-z-]+').replace(/<!-- rig pivot[^>]*-->/g, '').replace(/\s+/g, ' ').trim();
  defsMap[f] = ['casing-shape', 'screen-shape'].map((id) => (s.match(new RegExp(`<path id="${id}" d="[^"]+"/>`)) || [''])[0]).join('|') + (s.match(/<clipPath id="casing-clip">.*?<\/clipPath>/) || [''])[0];
  const vb = s.match(/viewBox="([^"]+)"/)[1];
  console.log(f.padEnd(20), `viewBox ${vb} | ${headTag} | props: ${props.join(',') || '-'} | colours: ${[...colours].sort().join(' ')} | ${(s.length / 1024).toFixed(1)} KB`);
  if (missing.length) fail(`${f}: missing ids ${missing}`);
  if (dups.length) fail(`${f}: duplicate ids ${[...new Set(dups)]}`);
  if (bad.length) fail(`${f}: ${bad}`);
  if (offPalette.length) fail(`${f}: off-palette colours ${offPalette}`);
  // canvas fit
  const [, , vw, vh] = vb.split(/\s+/).map(Number);
  const { data, info } = await sharp(Buffer.from(s), { density: 72 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  console.log(' '.repeat(20), `rendered alpha bbox x ${x0}-${x1 + 1}, y ${y0}-${y1 + 1} in ${vw} x ${vh}; margins L${x0} R${vw - x1 - 1} T${y0} B${vh - y1 - 1}`);
  if (x0 < 4 || y0 < 4 || x1 > vw - 5 || y1 > vh - 5) fail(`${f}: art touches the canvas edge`);
}
for (const f of files) {
  const same = heads[f] === heads.mascot_front, sameDefs = defsMap[f] === defsMap.mascot_front;
  if (!same || !sameDefs) ok = false;
  console.log(`head geometry ${f.padEnd(20)} ${same ? 'IDENTICAL to master' : 'DIFFERS'} (${heads[f].length} chars) | head defs ${sameDefs ? 'identical' : 'DIFFER'}`);
}
console.log(ok ? 'ALL CHECKS PASS' : 'CHECKS FAILED');
process.exit(ok ? 0 : 1);
