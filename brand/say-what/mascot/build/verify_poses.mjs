// Validation for the pose library (pose_*.svg) against the LOCKED master.
//  - required layer ids present, no duplicate ids; arm-left / arm-right are separate top-level groups of #character
//  - SVG 1.1, viewBox 0 0 1000 1400, no <image>, filters, gradients, <style>/<script>, data URIs or external refs
//  - only the 4 palette tokens + the 2 documented shades
//  - LOCKED geometry: backpack, legs, shoes, body, backpack-straps, question-mark are byte-identical to the master;
//    #head minus #face / prop-* is byte-identical to the master's #head; #face is byte-identical to its source face;
//    shared defs (casing-shape, casing-clip, screen-shape, torso-clip, shoe clips) identical
//  - the head is only rotated about the neck pivot (500 766) by #head-tilt, |tilt| <= 6 deg
//  - rendered art stays inside the canvas with a margin; soles rest at y = 1360 (lowest opaque pixel)
//  - well-formed XML (lib.mjs xmlProblem)
// node verify_poses.mjs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, MASCOT, HEADS, POSES_DIR, xmlProblem } from './lib.mjs';
const poses = { presenting: 'default', shrug_laugh: 'excited', reading_question: 'thinking', investigating: 'investigating', shocked: 'shocked' };
const need = ['character', 'head-tilt', 'head', 'antennae', 'antenna-left', 'antenna-right', 'casing', 'vents', 'screen', 'face', 'brows', 'eyes', 'mouth',
  'backpack', 'backpack-straps', 'body', 'torso', 'hood', 'question-mark', 'arm-left', 'arm-right', 'arm-left-sleeve', 'arm-right-sleeve',
  'arm-left-glove', 'arm-right-glove', 'legs', 'shoes', 'shoe-left', 'shoe-right'];
const LOCKED = ['backpack', 'legs', 'shoes', 'body', 'backpack-straps', 'question-mark'];
const PALETTE = new Set(['#FFD700', '#FFFFFF', '#0B0B0E', '#E53935', '#F2AE00', '#D4DEE8']);
function groupSpan(s, start) {
  const re = /<g\b[^>]*?(\/?)>|<\/g>/g; re.lastIndex = start; let depth = 0, m;
  while ((m = re.exec(s))) { if (m[0] === '</g>') { depth--; if (depth === 0) return re.lastIndex; } else if (!m[1]) depth++; else if (depth === 0) return re.lastIndex; }
  throw new Error('unbalanced');
}
const grab = (s, id) => { const i = s.indexOf(`<g id="${id}"`); return i < 0 ? null : s.slice(i, groupSpan(s, i)); };
function strip(s, idRe) { let out = s, m; const re = new RegExp(`<g id="(${idRe})"`); while ((m = re.exec(out))) { const e = groupSpan(out, m.index); out = out.slice(0, m.index) + out.slice(e); } return out; }
const headCore = (s) => { const h = grab(s, 'head'); const inner = h.slice(h.indexOf('>') + 1, -4); return strip(strip(inner, 'face'), 'prop-[a-z-]+').replace(/<!-- rig pivot[^>]*-->/g, '').replace(/\s+/g, ' ').trim(); };
const defOf = (s, id) => (s.match(new RegExp(`<clipPath id="${id}">[\\s\\S]*?</clipPath>`)) || s.match(new RegExp(`<path id="${id}" [^>]*/>`)) || [''])[0];
const master = readFileSync(join(MASCOT, 'mascot_front.svg'), 'utf8');
const masterHead = headCore(master);
let ok = true;
const fail = (m) => { ok = false; console.log('  FAIL', m); };
for (const [pose, faceName] of Object.entries(poses)) {
  const f = `pose_${pose}.svg`;
  const s = readFileSync(join(POSES_DIR, f), 'utf8');
  const xml = xmlProblem(s);
  if (xml) fail(`${f}: not well-formed XML (${xml})`);
  const idList = [...s.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  const ids = new Set(idList);
  const dups = [...new Set(idList.filter((v, i) => idList.indexOf(v) !== i))];
  const missing = need.filter((id) => !ids.has(id));
  if (missing.length) fail(`${f}: missing ids ${missing}`);
  if (dups.length) fail(`${f}: duplicate ids ${dups}`);
  const bad = [/<image\b/i.test(s) && 'raster', /<filter\b|filter=/i.test(s) && 'filter', /<style\b|<script\b/i.test(s) && 'style/script',
    /(?:xlink:)?href="(?!#)/.test(s) && 'external href', /url\((?!#)/.test(s) && 'external url()', /data:/.test(s) && 'data URI',
    /<(?:linear|radial)Gradient\b/.test(s) && 'gradient', !/viewBox="0 0 1000 1400"/.test(s) && 'viewBox', !/version="1\.1"/.test(s) && 'version'].filter(Boolean);
  if (bad.length) fail(`${f}: ${bad}`);
  const colours = new Set([...s.matchAll(/(?:fill|stroke)="(#[0-9A-Fa-f]{3,8})"/g)].map((m) => m[1].toUpperCase()));
  const off = [...colours].filter((c) => !PALETTE.has(c));
  if (off.length) fail(`${f}: off-palette ${off}`);
  // arms are separate top-level groups of #character (not nested in each other or in #body/#head)
  const ch = grab(s, 'character');
  const tops = []; { const re = /<g\b[^>]*?(\/?)>|<\/g>/g; re.lastIndex = ch.indexOf('>') + 1; let depth = 0, m; while ((m = re.exec(ch))) { if (m[0] === '</g>') depth--; else { if (depth === 0) tops.push((m[0].match(/id="([^"]+)"/) || [])[1]); if (!m[1]) depth++; } } }
  if (!tops.includes('arm-left') || !tops.includes('arm-right')) fail(`${f}: arms are not top-level groups (${tops})`);
  const lockedSame = LOCKED.map((id) => [id, grab(s, id) === grab(master, id)]);
  lockedSame.filter(([, v]) => !v).forEach(([id]) => fail(`${f}: locked group #${id} differs from the master`));
  const headSame = headCore(s) === masterHead;
  if (!headSame) fail(`${f}: #head (minus face/props) differs from the master`);
  const faceSrc = faceName === 'default' ? master : readFileSync(join(HEADS, `head_${faceName}.svg`), 'utf8');
  const faceSame = grab(s, 'face') === grab(faceSrc, 'face');
  if (!faceSame) fail(`${f}: #face differs from ${faceName === 'default' ? 'the master' : `head_${faceName}.svg`}`);
  const defsSame = ['casing-shape', 'casing-clip', 'screen-shape', 'torso-clip', 'shoe-right-clip', 'shoe-left-clip'].every((id) => defOf(s, id) && defOf(s, id) === defOf(master, id));
  if (!defsSame) fail(`${f}: shared defs differ`);
  const tilt = Number((s.match(/<g id="head-tilt" transform="rotate\((-?[\d.]+) 500 766\)">/) || [])[1]);
  if (!Number.isFinite(tilt) || Math.abs(tilt) > 6) fail(`${f}: head tilt missing or > 6 deg`);
  const { data, info } = await sharp(Buffer.from(s), { density: 72 }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3] > 8) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x0 < 8 || y0 < 8 || x1 > info.width - 9 || y1 > info.height - 9) fail(`${f}: art within 8 px of the canvas edge`);
  if (Math.abs(y1 + 1 - 1360) > 2) fail(`${f}: soles not at y 1360 (lowest pixel ${y1 + 1})`);
  const props = [...ids].filter((i) => /^prop-/.test(i));
  console.log(`${f.padEnd(26)} face ${faceName.padEnd(13)} tilt ${String(tilt).padStart(3)} | head ${headSame ? 'IDENTICAL' : 'DIFFERS'} | face ${faceSame ? 'IDENTICAL' : 'DIFFERS'} | body ${lockedSame.every(([, v]) => v) ? 'IDENTICAL' : 'DIFFERS'} | defs ${defsSame ? 'ok' : 'DIFFER'} | bbox x ${x0}-${x1 + 1} y ${y0}-${y1 + 1} | props ${props.join(',') || '-'} | ${(s.length / 1024).toFixed(1)} KB`);
}
console.log(ok ? 'ALL CHECKS PASS' : 'CHECKS FAILED');
process.exit(ok ? 0 : 1);
