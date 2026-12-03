// Face-swap test: drop an expression head's #face (and its clip defs) into a turnaround view.
// node swaptest.mjs <view.svg> <head_x.svg> <out.svg>
import { readFileSync, writeFileSync } from 'node:fs';
const [, , viewP, headP, outP] = process.argv;
const view = readFileSync(viewP, 'utf8'), head = readFileSync(headP, 'utf8');
const grab = (s, id) => { const i = s.indexOf(`id="${id}"`); const st = s.lastIndexOf('<', i); const tag = s.slice(st + 1).match(/^[\w:]+/)[0]; const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, 'g'); re.lastIndex = st; let d = 0, m; while ((m = re.exec(s))) { if (m[1]) d--; else if (!m[2]) d++; if (d === 0) return s.slice(st, re.lastIndex); } };
const face = grab(head, 'face');
const clipIds = [...face.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
const clips = clipIds.map((id) => grab(head, id)).join('\n    ');
let out = view.replace(grab(view, 'face'), face).replace('</defs>', `  ${clips}\n  </defs>`);
writeFileSync(outP, out); console.log('swapped', clipIds.join(','), '->', outP);
