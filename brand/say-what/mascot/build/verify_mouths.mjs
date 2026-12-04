// Checks for the talking mouths in ../mouths/ (format and rules: ../mouths/README.md).
//  - exactly the 18 files: 6 speaking expressions x closed, half, open (no neutral mouths)
//  - well-formed SVG 1.1 (lib.mjs xmlProblem), the shared viewBox, no raster, filter, gradient, style,
//    script, data URI or external reference; one <g id="mouth">; no duplicate ids; every url(#) resolves
//  - palette tokens only; closed lines 16 u with round caps; open mouths an ink cavity, a red tongue
//    clipped to it and a 12 u rim; ids mouth-<expr>-<state>-{clip,cavity,rim} on the new open shapes
//  - the approved state is the approved mouth byte for byte (its <g id="mouth"> and its clipPath); an
//    expression whose approved face is mouthless (skeptical) has no approved state, and none of its
//    states is that empty mouth: its rest is the face's own (SW-014)
//  - the files rebuild byte for byte from build_mouths.mjs
//  - measured from renders, in master units: each state centred on the approved mouth's centre, the
//    three states one width family with the same corners, clear of the eyes, brows, screen edge and
//    props, and the three states distinguishable from one another at 64 px
// node verify_mouths.mjs
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { sharp, BUILD, xmlProblem } from './lib.mjs';
import { MOUTHS, SPEAKING, EXPRESSIONS, STATES, VIEWBOX, mouthPath, readSource, approvedMouth, approvedHead, headWith, grab, readMouth, cornersOf } from './mouthlib.mjs';

const PALETTE = new Set(['#FFD700', '#FFFFFF', '#0B0B0E', '#E53935', '#F2AE00', '#D4DEE8']);
const CLEAR_FEATURES = 20; // u, a new state to the eyes and brows
const CLEAR_EDGE = 20; //     u, a new state to the screen outline
const CLEAR_PROPS = 20; //    u, a new state to a prop (chin-rest hand, magnifier, burst)
const CENTRE_TOL = 3; //      u, horizontal centre against the approved mouth's
const CORNER_TOL = 10; //     u, corners (or the O's widest points) and the left and right extents between states
const WIDTH_TOL = 0.12; //    relative width against the expression's widest state
const PX64_MIN = 6; //        pixels that must differ between two states at 64 px

let ok = true;
const fail = (msg) => { ok = false; console.log('  FAIL', msg); };

// ---------------------------------------------------------------- files and markup
const want = EXPRESSIONS.flatMap((e) => STATES.map((s) => `${e}_${s}.svg`)).sort();
const have = readdirSync(MOUTHS).filter((f) => f.endsWith('.svg')).sort();
if (JSON.stringify(have) !== JSON.stringify(want)) fail(`mouths/ holds ${have.join(', ')}; expected ${want.join(', ')}`);

for (const expr of EXPRESSIONS) {
  const approved = approvedMouth(expr);
  for (const state of STATES) {
    const name = `${expr}_${state}`;
    const s = readFileSync(mouthPath(expr, state), 'utf8');
    const xml = xmlProblem(s);
    if (xml) fail(`${name}: not well-formed XML (${xml})`);
    const root = (s.match(/<svg\b[^>]*>/) || [''])[0];
    const bad = [
      !/\sversion="1\.1"/.test(root) && 'no version=1.1', !root.includes(`viewBox="${VIEWBOX}"`) && `viewBox is not "${VIEWBOX}"`,
      /<image\b/.test(s) && 'raster <image>', /<filter\b|\sfilter=/.test(s) && 'filter', /<(?:linear|radial)Gradient\b/.test(s) && 'gradient',
      /<style\b|\sstyle="|<script\b/.test(s) && 'style/script', /data:/.test(s) && 'data URI', /href="(?!#)|url\((?!#)/.test(s) && 'external reference',
    ].filter(Boolean);
    if (bad.length) fail(`${name}: ${bad.join(', ')}`);
    const idList = [...s.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const dups = idList.filter((v, i) => idList.indexOf(v) !== i);
    if (dups.length) fail(`${name}: duplicate ids ${[...new Set(dups)]}`);
    if (idList.filter((i) => i === 'mouth').length !== 1) fail(`${name}: needs exactly one <g id="mouth">`);
    const refs = [...s.matchAll(/url\(#([^)]+)\)|href="#([^"]+)"/g)].map((m) => m[1] || m[2]);
    const dangling = refs.filter((r) => !idList.includes(r));
    if (dangling.length) fail(`${name}: unresolved references ${dangling}`);
    const colours = [...s.matchAll(/\s(?:fill|stroke|color|stop-color)="([^"]*)"/g)].map((m) => m[1]).filter((v) => v !== 'none');
    const hexes = [...s.matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0].toUpperCase());
    const off = [...new Set([...colours, ...hexes])].filter((c) => !PALETTE.has(c.toUpperCase()));
    if (off.length) fail(`${name}: off-palette colours ${off}`);

    const m = readMouth(expr, state);
    const isApproved = SPEAKING[expr].approved === state;
    if (SPEAKING[expr].approved === null) {
      if (!/^<g id="mouth"\s*\/>$/.test(approved.group)) fail(`${name}: ${expr} has no approved state, but the approved face of ${SPEAKING[expr].source} has a mouth`);
      if (m.group === approved.group) fail(`${name}: is the approved empty mouth; ${expr} keeps that at rest and draws every state`);
    }
    if (isApproved) {
      if (m.group !== approved.group) fail(`${name}: the approved state differs from the approved mouth of ${SPEAKING[expr].source}`);
      if (m.clips.join('\n') !== approved.clips.join('\n')) fail(`${name}: the approved state's clipPath differs from ${SPEAKING[expr].source}`);
      if ((s.match(/<clipPath\b/g) || []).length !== approved.clips.length) fail(`${name}: extra clipPaths`);
    } else if (/clip-path=/.test(m.group)) {
      const id = `mouth-${expr}-${state}`;
      const shape = [`<path id="${id}-cavity" fill="#0B0B0E" d="`, `<g clip-path="url(#${id}-clip)"><path id="tongue" fill="#E53935" d="`,
        `<path id="${id}-rim" fill="none" stroke="#0B0B0E" stroke-width="12" stroke-linejoin="round" d="`];
      if (!shape.every((t) => m.group.includes(t))) fail(`${name}: an open mouth needs ${id}-cavity (ink), a red tongue clipped by ${id}-clip and a 12 u ink ${id}-rim`);
      const d = (re) => (m.group.match(re) || [])[1];
      const cavity = d(new RegExp(`id="${id}-cavity"[^>]* d="([^"]+)"`)), rim = d(new RegExp(`id="${id}-rim"[^>]* d="([^"]+)"`));
      if (cavity !== rim || m.clips.length !== 1 || !m.clips[0].includes(`<clipPath id="${id}-clip"><path d="${cavity}"/></clipPath>`)) fail(`${name}: cavity, rim and ${id}-clip must share one outline`);
    } else if (!/^<g id="mouth" fill="none" stroke="#0B0B0E" stroke-width="16" stroke-linecap="round">\s*<path id="mouth-line" d="[^"]+"\/>\s*<\/g>$/.test(m.group)) {
      fail(`${name}: a closed mouth is one 16 u ink line with round caps (id mouth-line)`);
    }
    console.log(name.padEnd(24), isApproved ? `approved (= ${SPEAKING[expr].source}, byte for byte)` : 'new', `| ids: ${idList.join(' ')}`);
  }
}

// ---------------------------------------------------------------- reproducible
{
  const tmp = mkdtempSync(join(tmpdir(), 'say-what-mouths-'));
  execFileSync('node', ['build_mouths.mjs'], { cwd: BUILD, env: { ...process.env, OUT: tmp }, stdio: 'pipe' });
  const differ = want.filter((f) => readFileSync(join(tmp, f), 'utf8') !== readFileSync(join(MOUTHS, f), 'utf8'));
  rmSync(tmp, { recursive: true, force: true });
  if (differ.length) fail(`build_mouths.mjs does not reproduce ${differ.join(', ')}`);
  else console.log('rebuild: build_mouths.mjs reproduces all 18 files byte for byte');
}

// ---------------------------------------------------------------- geometry from renders (master units)
const K = 2; // px per unit
const [VX, VY, VW, VH] = VIEWBOX.split(' ').map(Number);
const W = VW * K, H = VH * K;
const svgOf = (defs, body) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${VIEWBOX}" width="${W}" height="${H}"><defs>${defs}</defs>${body}</svg>`;
async function mask(svg) {
  const { data } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = data[i * 4 + 3] > 127 ? 1 : 0;
  return out;
}
function stats(m) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) { n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
  if (!n) return null;
  // the mean y of the outermost 2 u on each side (the widest points of a round mouth)
  const band = (from, to) => { let s = 0, c = 0; for (let y = 0; y < H; y++) for (let x = from; x < to; x++) if (m[y * W + x]) { s += y; c++; } return s / c / K + VY; };
  return { x0: x0 / K + VX, x1: x1 / K + VX, y0: y0 / K + VY, y1: y1 / K + VY, cx: (x0 + x1) / 2 / K + VX, w: (x1 - x0) / K,
    left: band(x0, x0 + 2 * K), right: band(x1 - 2 * K, x1) };
}
const edgePixels = (m) => {
  const out = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (m[i] && (x === 0 || y === 0 || x === W - 1 || y === H - 1 || !m[i - 1] || !m[i + 1] || !m[i - W] || !m[i + W])) out.push(x, y);
  }
  return out;
};
// The smallest distance (u) between two masks; 0 when they overlap.
function distance(a, b) {
  for (let i = 0; i < W * H; i++) if (a[i] && b[i]) return 0;
  const ea = edgePixels(a), eb = edgePixels(b);
  let best = Infinity;
  for (let i = 0; i < ea.length; i += 2) for (let j = 0; j < eb.length; j += 2) {
    const dx = ea[i] - eb[j], dy = ea[i + 1] - eb[j + 1], d = dx * dx + dy * dy;
    if (d < best) best = d;
  }
  return Math.sqrt(best) / K;
}
const fmt = (v) => (v === Infinity ? '-' : v.toFixed(1));

const master = readSource('default');
const screenOutline = `<use xlink:href="#screen-shape" fill="none" stroke="#0B0B0E" stroke-width="20"/>`;
const screenShape = (master.match(/<path id="screen-shape" d="[^"]+"\/>/) || [''])[0];
for (const expr of EXPRESSIONS) {
  const head = approvedHead(expr);
  const face = grab(head, 'face');
  const features = await mask(svgOf('', grab(face, 'brows') + grab(face, 'eyes')));
  const edge = await mask(svgOf(screenShape, screenOutline));
  const propIds = [...head.matchAll(/<g id="(prop-[a-z]+)"/g)].map((m) => m[1]);
  const clips = [...head.matchAll(/<clipPath id="[^"]+">[\s\S]*?<\/clipPath>/g)].map((m) => m[0]).join('');
  const props = propIds.length ? await mask(svgOf(clips, propIds.map((id) => grab(head, id)).join(''))) : null;
  const approvedState = SPEAKING[expr].approved;
  const st = {};
  for (const state of STATES) {
    const m = readMouth(expr, state);
    st[state] = { mask: await mask(svgOf(m.clips.join(''), m.group)), isNew: state !== approvedState, corners: cornersOf(m.group) };
    st[state].s = stats(st[state].mask);
    if (st[state].s && !SPEAKING[expr].round) Object.assign(st[state].s, { cl: st[state].corners[0], cr: st[state].corners[1] });
  }
  const ref = approvedState ? st[approvedState].s : null; // null for the mouthless skeptical face
  const centre = ref ? ref.cx : 530; // the face centre (SPEC §8) when the approved face has no mouth
  const drawn = STATES.filter((s) => st[s].s);
  const widest = Math.max(...drawn.map((s) => st[s].s.w));
  for (const state of STATES) {
    const { s, mask: mm, isNew } = st[state];
    const tag = `${expr}_${state}`;
    if (!s) { console.log(tag.padEnd(24), 'empty (the approved face has no mouth)'); continue; }
    const dF = distance(mm, features), dE = distance(mm, edge), dP = props ? distance(mm, props) : Infinity;
    const corners = s.cl ? `corners ${s.cl.join(',')} ${s.cr.join(',')}` : `widest at y ${fmt(s.left)} / ${fmt(s.right)}`;
    console.log(tag.padEnd(24), `x ${fmt(s.x0)}-${fmt(s.x1)} (w ${fmt(s.w)}, centre ${fmt(s.cx)}) y ${fmt(s.y0)}-${fmt(s.y1)} | ${corners} | clear: eyes/brows ${fmt(dF)}, screen edge ${fmt(dE)}, props ${fmt(dP)}`);
    if (Math.abs(s.cx - centre) > CENTRE_TOL) fail(`${tag}: centre x ${fmt(s.cx)}, the ${ref ? 'approved mouth' : 'face'} is centred on ${fmt(centre)}`);
    if (s.w < widest * (1 - WIDTH_TOL)) fail(`${tag}: width ${fmt(s.w)} is outside the width family (widest ${fmt(widest)})`);
    for (const o of drawn.filter((x) => x !== state)) {
      const t = st[o].s;
      const moved = s.cl
        ? [...s.cl, ...s.cr].some((v, i) => Math.abs(v - [...t.cl, ...t.cr][i]) > CORNER_TOL)
        : Math.abs(s.left - t.left) > CORNER_TOL || Math.abs(s.right - t.right) > CORNER_TOL;
      if (moved) fail(`${tag}: its ${s.cl ? 'corners move' : 'widest points move'} more than ${CORNER_TOL} u against ${o}`);
      if (Math.abs(s.x0 - t.x0) > CORNER_TOL || Math.abs(s.x1 - t.x1) > CORNER_TOL) fail(`${tag}: its left or right extent moves more than ${CORNER_TOL} u against ${o}`);
    }
    if (isNew) {
      if (dF < CLEAR_FEATURES) fail(`${tag}: ${fmt(dF)} u from the eyes or brows (minimum ${CLEAR_FEATURES})`);
      if (dE < CLEAR_EDGE) fail(`${tag}: ${fmt(dE)} u from the screen outline (minimum ${CLEAR_EDGE})`);
      if (dP < CLEAR_PROPS) fail(`${tag}: ${fmt(dP)} u from ${propIds.join(', ')} (minimum ${CLEAR_PROPS})`);
    } else if (dF === 0 || dE === 0 || dP === 0) {
      fail(`${tag}: the approved mouth touches a feature`);
    }
  }
  // 64 px: the head with each state, 64 px wide (as heads_64): every pair of states must differ.
  const px = {};
  for (const state of STATES) {
    px[state] = await sharp(Buffer.from(headWith(expr, state)), { density: 300 }).resize({ width: 64 }).flatten({ background: '#FFFFFF' }).raw().toBuffer();
  }
  const diffs = [];
  for (const [a, b] of [['closed', 'half'], ['half', 'open'], ['closed', 'open']]) {
    let n = 0;
    for (let i = 0; i < px[a].length; i += 3) if (Math.max(Math.abs(px[a][i] - px[b][i]), Math.abs(px[a][i + 1] - px[b][i + 1]), Math.abs(px[a][i + 2] - px[b][i + 2])) > 48) n++;
    diffs.push(`${a}/${b} ${n}`);
    if (n < PX64_MIN) fail(`${expr}: ${a} and ${b} differ in only ${n} pixels at 64 px`);
  }
  console.log(' '.repeat(24), `64 px: pixels differing ${diffs.join(', ')}`);
}

console.log(ok ? 'ALL CHECKS PASS' : 'CHECKS FAILED');
process.exit(ok ? 0 : 1);
