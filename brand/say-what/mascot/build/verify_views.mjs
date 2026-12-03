// Validation for the turnaround views (run after build_views.mjs).
// Structure, colours and forbidden content are checked on the markup; scale and floor line are
// MEASURED from rendered pixels (1 px = 1 master unit) and compared against the master.
// node verify_views.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, MASCOT, VIEWS, xmlProblem } from './lib.mjs';
const files = { front: join(MASCOT, 'mascot_front.svg'), three_quarter: join(VIEWS, 'mascot_three_quarter.svg'), side: join(VIEWS, 'mascot_side.svg'), back: join(VIEWS, 'mascot_back.svg') };
const REQUIRED = ['character', 'head', 'antennae', 'antenna-left', 'antenna-right', 'casing', 'vents', 'screen', 'face', 'brows', 'eyes', 'mouth',
  'backpack', 'body', 'torso', 'hood', 'backpack-straps', 'question-mark', 'arm-left', 'arm-right', 'legs', 'shoes', 'shoe-left', 'shoe-right'];
const TOKENS = new Set(['#FFD700', '#F2AE00', '#FFFFFF', '#D4DEE8', '#0B0B0E', '#E53935']);
let fail = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fail++; };
const src = Object.fromEntries(Object.entries(files).map(([k, p]) => [k, readFileSync(p, 'utf8')]));
const groupOf = (s, id) => { const i = s.indexOf(`<g id="${id}"`); if (i < 0) return ''; let d = 0, j = i; const re = /<(\/?)g\b[^>]*?(\/?)>/g; re.lastIndex = i; let m; while ((m = re.exec(s))) { if (m[1]) d--; else if (!m[2]) d++; if (d === 0) { j = re.lastIndex; break; } } return s.slice(i, j); };
const faceOf = (s) => { const i = s.indexOf('<g id="face">'); let d = 0, j = i; const re = /<(\/?)g\b[^>]*?(\/?)>/g; re.lastIndex = i; let m; while ((m = re.exec(s))) { if (m[1]) d--; else if (!m[2]) d++; if (d === 0) { j = re.lastIndex; break; } } return s.slice(i, j); };
for (const [k, s] of Object.entries(src)) {
  if (k === 'front') continue;
  const xml = xmlProblem(s);
  check(!xml, `${k}: well-formed XML${xml ? ' (' + xml + ')' : ''}`);
  check(/<svg[^>]*version="1.1"[^>]*viewBox="0 0 1000 1400"/.test(s), `${k}: SVG 1.1, viewBox 0 0 1000 1400`);
  const ids = [...s.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  check(dup.length === 0, `${k}: no duplicate ids${dup.length ? ' (' + dup.join(',') + ')' : ''}`);
  const missing = REQUIRED.filter((x) => !ids.includes(x));
  check(missing.length === 0, `${k}: all ${REQUIRED.length} rig layer ids present${missing.length ? ' (missing ' + missing.join(',') + ')' : ''}`);
  check(!/<image|<filter|Gradient|<style|<script|data:|href="(?!#)|url\((?!#)/.test(s), `${k}: no rasters, filters, gradients, style, script, data URIs or external refs`);
  const cols = new Set([...s.matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0].toUpperCase()));
  const extra = [...cols].filter((c) => !TOKENS.has(c));
  check(extra.length === 0, `${k}: colours = ${[...cols].join(' ')}${extra.length ? ' EXTRA ' + extra.join(',') : ''}`);
  const urls = [...s.matchAll(/url\(#([^)]+)\)|href="#([^"]+)"/g)].map((m) => m[1] || m[2]);
  const dangling = urls.filter((u) => !ids.includes(u));
  check(dangling.length === 0, `${k}: every url(#)/href(#) resolves${dangling.length ? ' (' + dangling.join(',') + ')' : ''}`);
  // order: head last; backpack behind body except in the back view where it is in front
  const pos = (id) => s.indexOf(`id="${id}"`);
  check(pos('head') > pos('arm-left') && pos('head') > pos('arm-right'), `${k}: head drawn over arms and body`);
  if (k === 'back') check(pos('backpack') > pos('body'), `${k}: backpack drawn in front of the body (seen from behind)`);
  else check(pos('backpack') < pos('body') && pos('backpack') < pos('legs'), `${k}: backpack drawn behind legs and body`);
  if (k !== 'back') check(faceOf(s) === faceOf(src.front), `${k}: #face is byte-identical to the master's #face (${faceOf(s).length} chars)`);
  // vents: on the character's right side panel only (as in the master), so only the 3/4 view shows them
  const vents = [...groupOf(s, 'vents').matchAll(/id="(vent-\d)"/g)].map((m) => m[1]).join(',');
  if (k === 'three_quarter') check(vents === 'vent-1,vent-2,vent-3,vent-4', `${k}: four vents on the receding right side panel (${vents})`);
  else check(vents === '', `${k}: no vents (the right side panel is out of sight)${vents ? ' (' + vents + ')' : ''}`);
  // backpack: where the flat ink bag sticks out past the figure, a light detail would float on near-black
  if (k !== 'back') {
    const light = [...groupOf(s, 'backpack').matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0].toUpperCase()).filter((c) => c !== '#0B0B0E');
    check(light.length === 0, `${k}: backpack paints ink only${light.length ? ' (' + [...new Set(light)].join(',') + ')' : ''}`);
  }
}
// pixel measurements at 1 u = 1 px
const measure = async (p) => {
  const { data, info } = await sharp(readFileSync(p), { density: 72 }).resize({ width: 1000, height: 1400 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const A = (x, y) => data[(y * info.width + x) * 4 + 3];
  const RGB = (x, y) => { const i = (y * info.width + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
  let top = 1e9, bot = -1, left = 1e9, right = -1;
  for (let y = 0; y < 1400; y++) for (let x = 0; x < 1000; x++) if (A(x, y) > 128) { top = Math.min(top, y); bot = Math.max(bot, y); left = Math.min(left, x); right = Math.max(right, x); }
  // casing band: rows 300-740 at the head's widest: leftmost/rightmost opaque pixel
  let cl = 1e9, cr = -1; for (let y = 420; y < 640; y += 4) for (let x = 0; x < 1000; x++) if (A(x, y) > 128) { cl = Math.min(cl, x); cr = Math.max(cr, x); }
  // casing top/bottom: scan the column x = 700 (clear of antennae) for the first/last ink run in 240..800
  let ct = -1, cb = -1; for (let y = 240; y < 800; y++) { const [r, g, b] = RGB(700, y); if (A(700, y) > 128 && r + g + b < 120) { if (ct < 0) ct = y; } }
  for (let y = 790; y > 600; y--) { const [r, g, b] = RGB(700, y); if (A(700, y) > 128 && r + g + b < 120 && RGB(700, y - 14)[0] > 150) { cb = y; break; } }
  return { top, bot, left, right, casingL: cl, casingR: cr, casingTop: ct };
};
const M = {};
for (const [k, p] of Object.entries(files)) { M[k] = await measure(p); console.log(`      ${k.padEnd(14)} ${JSON.stringify(M[k])}`); }
for (const k of ['three_quarter', 'side', 'back']) {
  check(Math.abs(M[k].bot - M.front.bot) <= 2, `${k}: floor line (sole bottom) ${M[k].bot} = master ${M.front.bot} (+-2)`);
  check(Math.abs(M[k].top - M.front.top) <= 4, `${k}: antenna-ball top ${M[k].top} = master ${M.front.top} (+-4)`);
  check(Math.abs(M[k].casingTop - M.front.casingTop) <= 4, `${k}: casing top ${M[k].casingTop} = master ${M.front.casingTop} (+-4)`);
  const w = M[k].casingR - M[k].casingL + 1, wf = M.front.casingR - M.front.casingL + 1;
  console.log(`      ${k}: head width ${w} (master ${wf}, ratio ${(w / wf).toFixed(3)}); figure x ${M[k].left}-${M[k].right}`);
}
console.log(fail ? `\n${fail} CHECK(S) FAILED` : '\nALL CHECKS PASS');
process.exit(fail ? 1 : 0);
