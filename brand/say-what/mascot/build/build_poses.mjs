// Pose library builder for the Say What? TV mascot.
//
// The LOCKED master (../mascot_front.svg) is the only source for the head and body:
//   backpack, legs, shoes, body (torso + hood), backpack-straps, question-mark and #head are copied
//   byte-for-byte from the master. #face is swapped for the matching expression face, copied
//   byte-for-byte from ../heads/head_<expr>.svg (those faces are authored in master units).
//   The head may be tilted by a wrapper group (#head-tilt, a rotation about the neck pivot 500 766);
//   the #head markup itself is never edited.
// Only the arms (sleeve + glove) and the hand-held props are new. Every new path is hand-written
// below (absolute M/C/L/Z coordinates); the script only (a) places/mirrors hand shapes, baking the
// placement into absolute coordinates (no transforms on limbs, as in the master), and (b) runs the
// sleeve outline through a Catmull-Rom smoother from hand-picked joint points.
//
// node build_poses.mjs   (reads ../mascot_front.svg and ../heads/, writes ../poses/; OUT=<dir> writes elsewhere)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MASCOT, HEADS, POSES_DIR } from './lib.mjs';

const OUT = process.env.OUT || POSES_DIR;
mkdirSync(OUT, { recursive: true });
const master = readFileSync(join(MASCOT, 'mascot_front.svg'), 'utf8');
const headSrc = (n) => readFileSync(join(HEADS, `head_${n}.svg`), 'utf8');

// ---------- markup extraction (verbatim copies) ----------
function groupSpan(s, start) {
  const re = /<g\b[^>]*?(\/?)>|<\/g>/g; re.lastIndex = start; let depth = 0, m;
  while ((m = re.exec(s))) { if (m[0] === '</g>') { depth--; if (depth === 0) return re.lastIndex; } else if (!m[1]) depth++; else if (depth === 0) return re.lastIndex; }
  throw new Error('unbalanced');
}
function grab(s, id) {
  const i = s.indexOf(`<g id="${id}"`);
  if (i < 0) throw new Error(`missing group ${id}`);
  return s.slice(i, groupSpan(s, i));
}
function grabDef(s, id) {
  let m = s.match(new RegExp(`<clipPath id="${id}">[\\s\\S]*?</clipPath>`));
  if (!m) m = s.match(new RegExp(`<path id="${id}" [^>]*/>`));
  if (!m) throw new Error(`missing def ${id}`);
  return m[0];
}

// ---------- geometry ----------
const V = (x, y) => ({ x, y });
const add = (a, b) => V(a.x + b.x, a.y + b.y);
const sub = (a, b) => V(a.x - b.x, a.y - b.y);
const mul = (a, k) => V(a.x * k, a.y * k);
const len = (a) => Math.hypot(a.x, a.y);
const norm = (a) => mul(a, 1 / len(a));
const perp = (a) => V(-a.y, a.x);
const cross = (a, b) => a.x * b.y - a.y * b.x;
const dot = (a, b) => a.x * b.x + a.y * b.y;
const lerp = (a, b, t) => add(a, mul(sub(b, a), t));
const rot = (p, deg, c = V(0, 0)) => {
  const r = (deg * Math.PI) / 180, q = sub(p, c);
  return add(c, V(q.x * Math.cos(r) - q.y * Math.sin(r), q.x * Math.sin(r) + q.y * Math.cos(r)));
};
const f = (n) => String(Math.round(n));
const P = (p) => `${f(p.x)} ${f(p.y)}`;

// Map every coordinate pair of an absolute M/C/L/Z path through fn.
function mapPath(d, fn) {
  const tok = d.match(/[MCLZ]|-?\d+(?:\.\d+)?/g);
  let out = [], nums = [];
  const flush = () => { for (let i = 0; i < nums.length; i += 2) { const q = fn(V(nums[i], nums[i + 1])); out.push(`${f(q.x)} ${f(q.y)}${i + 2 < nums.length ? ',' : ''}`); } nums = []; };
  for (const t of tok) { if (/[MCLZ]/.test(t)) { flush(); out.push(t); } else nums.push(Number(t)); }
  flush();
  return out.join(' ').replace(/ ,/g, ',');
}

// Catmull-Rom open chain -> cubic segments (string of " C ..." from pts[0] to pts[n-1]).
function crChain(pts, t0, tn) {
  const n = pts.length;
  const T = pts.map((p, i) => i === 0 ? (t0 ?? sub(pts[1], pts[0])) : i === n - 1 ? (tn ?? sub(pts[n - 1], pts[n - 2])) : mul(sub(pts[i + 1], pts[i - 1]), 0.5));
  let d = '';
  for (let i = 0; i < n - 1; i++) {
    const c1 = add(pts[i], mul(T[i], 1 / 3)), c2 = sub(pts[i + 1], mul(T[i + 1], 1 / 3));
    d += ` C ${P(c1)}, ${P(c2)}, ${P(pts[i + 1])}`;
  }
  return d;
}

// ---------- sleeves ----------
// Root seam = exactly the master's: the sleeve tucks under the hood wing between R1 (strap side) and R2 (collar edge).
const ROOT = {
  right: { R1: V(334, 840), R2: V(298, 806), seam: 'C 318 834, 304 822, 298 806' },
  left: { R1: V(666, 840), R2: V(702, 806), seam: 'C 682 834, 696 822, 702 806' },
};
// E = elbow, W = cuff centre (the wrist). Widths follow the master sleeve: ~92 upper arm, round puffy elbow, ~106 bell cuff.
// The outer side of the bend is a true arc of radius rE around the elbow (no mitred points); the inner side is a soft crook.
function sleeveGeom(side, { E, W, wU = 92, rE = 52, wF = 100, wW = 106, pinch = 0.62, cap = 12, cuff = 36, uT = 0.42 }) {
  const { R1, R2, seam } = ROOT[side];
  const Rc = lerp(R1, R2, 0.5);
  const d1 = norm(sub(E, Rc)), d2 = norm(sub(W, E));
  const n1 = perp(d1), n2 = perp(d2);
  const nE = norm(add(n1, n2));
  const s = Math.sign(cross(d1, sub(R2, Rc))) || 1; // side (+n / -n) that R2 lies on
  const turn = Math.sign(cross(d1, d2)) || 1; // > 0: bends toward +n, so +n is the inner side
  const U = lerp(Rc, E, uT), F = lerp(E, W, 0.55);
  // inner crook: where the inner offset lines of upper arm and forearm meet (pulled toward the joint by `pinch`)
  const crook = (sg) => {
    const p1 = add(Rc, mul(n1, sg * wU / 2)), p2 = add(W, mul(n2, sg * wF / 2));
    const den = cross(d1, d2);
    let X = Math.abs(den) > 0.08 ? add(p1, mul(d1, cross(sub(p2, p1), d2) / den)) : add(E, mul(nE, sg * rE * pinch));
    if (len(sub(X, E)) > rE * 1.9) X = add(E, mul(norm(sub(X, E)), rE * 1.9));
    return lerp(E, X, 0.96); // the true inner corner (a deeper crook cuts a slit into the sleeve)
  };
  const elbowPts = (sg) => {
    const a1 = Math.atan2(sg * n1.y, sg * n1.x);
    let a2 = Math.atan2(sg * n2.y, sg * n2.x);
    while (a2 - a1 > Math.PI) a2 -= 2 * Math.PI;
    while (a1 - a2 > Math.PI) a2 += 2 * Math.PI;
    const span = Math.abs(a2 - a1);
    const k = span < 0.5 ? 1 : span < 1.4 ? 2 : 3;
    const pts = [];
    for (let i = 0; i <= k; i++) { const a = a1 + ((a2 - a1) * i) / k; pts.push(add(E, V(Math.cos(a) * rE, Math.sin(a) * rE))); }
    return k === 1 ? [lerp(pts[0], pts[1], 0.5)] : pts;
  };
  const side_ = (sg) => {
    const u = add(U, mul(n1, sg * wU / 2)), fm = add(F, mul(n2, sg * wF / 2)), w = add(W, mul(n2, sg * wW / 2));
    if (sg !== turn) return [u, ...elbowPts(sg), fm, w];
    const c = crook(sg); // inner side: drop the mid points that fall behind the crook (sharp bends)
    const pts = [];
    if (dot(sub(u, c), d1) < -14) pts.push(u);
    pts.push(c);
    if (dot(sub(fm, c), d2) > 14) pts.push(fm);
    pts.push(w);
    return pts;
  };
  // armpit: the inner contour reaches the root seam from below, along the torso side (as in the master)
  const pit = add(R1, V(side === 'right' ? 4 : -4, 34));
  const A = [R2, ...side_(s)];
  const Bpts = [...side_(-s)].reverse();
  const B = (dot(sub(Bpts[Bpts.length - 1], R1), V(0, 1)) > 60 || turn === -s) ? [...Bpts, pit, R1] : [...Bpts, R1];
  const a = A[A.length - 1], b = B[0];
  const capD = ` C ${P(add(a, mul(d2, cap * 1.3)))}, ${P(add(b, mul(d2, cap * 1.3)))}, ${P(b)}`;
  const d = `M ${P(R1)} ${seam}${crChain(A)}${capD}${crChain(B)} Z`;
  // cuff band + cuff line, perpendicular to the forearm, `cuff` units in from the end (master: 37)
  const C0 = sub(W, mul(d2, cuff));
  const cL = add(C0, mul(n2, 90)), cR = sub(C0, mul(n2, 90));
  const sag = mul(d2, 14);
  const lineD = `M ${P(cL)} C ${P(add(lerp(cL, cR, 1 / 3), sag))}, ${P(add(lerp(cL, cR, 2 / 3), sag))}, ${P(cR)}`;
  const bandD = `${lineD} L ${P(add(cR, mul(d2, 90)))} L ${P(add(cL, mul(d2, 90)))} Z`;
  return { d, lineD, bandD, d2 };
}

// Sharp folds (bend > FOLD deg): the sleeve is two overlapping pieces, the upper arm (root seam -> rounded elbow end)
// and the forearm (rounded elbow end -> cuff) painted in front of it, like a folded cartoon sleeve.
const FOLD = 125;
const KAPPA = 0.5523;
function arcAround(c, r, fromN, dir) { // half circle around c from c+fromN*r to c-fromN*r passing through c+dir*r
  const p0 = add(c, mul(fromN, r)), p1 = add(c, mul(dir, r)), p2 = sub(c, mul(fromN, r));
  return ` C ${P(add(p0, mul(dir, r * KAPPA)))}, ${P(add(p1, mul(fromN, r * KAPPA)))}, ${P(p1)}`
    + ` C ${P(sub(p1, mul(fromN, r * KAPPA)))}, ${P(add(p2, mul(dir, r * KAPPA)))}, ${P(p2)}`;
}
function foldedSleeveGeom(side, { E, W, wU = 92, rE = 50, wF = 100, wW = 106, cap = 12, cuff = 36, uT = 0.45 }) {
  const { R1, R2, seam } = ROOT[side];
  const Rc = lerp(R1, R2, 0.5);
  const d1 = norm(sub(E, Rc)), d2 = norm(sub(W, E));
  const n1 = perp(d1), n2 = perp(d2);
  const s = Math.sign(cross(d1, sub(R2, Rc))) || 1;
  const pit = add(R1, V(side === 'right' ? 4 : -4, 34));
  const U = lerp(Rc, E, uT);
  const rU = rE * 0.96;
  // upper arm: R1 -seam-> R2 -> outer edge -> round end at the elbow -> inner edge -> armpit -> R1
  const up = [R2, add(U, mul(n1, s * wU / 2)), add(E, mul(n1, s * rU))];
  const back = [sub(E, mul(n1, s * rU)), sub(U, mul(n1, s * wU / 2)), pit, R1];
  const upper = `M ${P(R1)} ${seam}${crChain(up, undefined, mul(d1, rU))}${arcAround(E, rU, mul(n1, s), d1)}${crChain(back, mul(d1, -rU))} Z`;
  // forearm: round back end at the elbow, slightly bell-shaped toward the cuff
  const F = lerp(E, W, 0.5);
  const fa = [add(E, mul(n2, rE)), add(F, mul(n2, wF / 2)), add(W, mul(n2, wW / 2))];
  const fb = [sub(W, mul(n2, wW / 2)), sub(F, mul(n2, wF / 2)), sub(E, mul(n2, rE))];
  const a = fa[2], b = fb[0];
  const fore = `M ${P(fa[0])}${crChain(fa, mul(d2, rE))} C ${P(add(a, mul(d2, cap * 1.3)))}, ${P(add(b, mul(d2, cap * 1.3)))}, ${P(b)}${crChain(fb, undefined, mul(d2, -rE))}${arcAround(E, rE, mul(n2, -1), mul(d2, -1))} Z`;
  const C0 = sub(W, mul(d2, cuff));
  const cL = add(C0, mul(n2, 90)), cR = sub(C0, mul(n2, 90));
  const sag = mul(d2, 14);
  const lineD = `M ${P(cL)} C ${P(add(lerp(cL, cR, 1 / 3), sag))}, ${P(add(lerp(cL, cR, 2 / 3), sag))}, ${P(cR)}`;
  const bandD = `${lineD} L ${P(add(cR, mul(d2, 90)))} L ${P(add(cL, mul(d2, 90)))} Z`;
  return { folded: true, upper, fore, lineD, bandD, d2 };
}
function bendDeg(side, E, W) {
  const { R1, R2 } = ROOT[side];
  const d1 = norm(sub(E, lerp(R1, R2, 0.5))), d2 = norm(sub(W, E));
  return (Math.acos(Math.max(-1, Math.min(1, -dot(d1, d2)))) * 180) / Math.PI; // 180 = straight
}
function foldedSleeveMarkup(side, g, ind) {
  const id = `arm-${side}`;
  return [
    `${ind}<g id="${id}-sleeve">`,
    `${ind}  <!-- folded sleeve: upper arm, then the forearm overlapping it -->`,
    `${ind}  <g id="${id}-upper">`,
    `${ind}    <path id="${id}-upper-shade" fill="#F2AE00" d="${g.upper}"/>`,
    `${ind}    <g clip-path="url(#${id}-upper-clip)"><path id="${id}-upper-lit" fill="#FFD700" transform="translate(-24 -20)" d="${g.upper}"/></g>`,
    `${ind}    <path id="${id}-upper-outline" fill="none" stroke="#0B0B0E" stroke-width="20" stroke-linejoin="round" d="${g.upper}"/>`,
    `${ind}  </g>`,
    `${ind}  <g id="${id}-forearm">`,
    `${ind}    <path id="${id}-sleeve-shade" fill="#F2AE00" d="${g.fore}"/>`,
    `${ind}    <g clip-path="url(#${id}-sleeve-clip)">`,
    `${ind}      <path id="${id}-sleeve-lit" fill="#FFD700" transform="translate(-24 -20)" d="${g.fore}"/>`,
    `${ind}      <path id="${id}-cuff" fill="#F2AE00" d="${g.bandD}"/>`,
    `${ind}      <path id="${id}-cuff-line" fill="none" stroke="#0B0B0E" stroke-width="12" d="${g.lineD}"/>`,
    `${ind}    </g>`,
    `${ind}    <path id="${id}-sleeve-outline" fill="none" stroke="#0B0B0E" stroke-width="20" stroke-linejoin="round" d="${g.fore}"/>`,
    `${ind}  </g>`,
    `${ind}</g>`,
  ].join('\n');
}

function sleeveMarkup(side, g, ind) {
  const id = `arm-${side}`;
  return [
    `${ind}<g id="${id}-sleeve">`,
    `${ind}  <path id="${id}-sleeve-shade" fill="#F2AE00" d="${g.d}"/>`,
    `${ind}  <g clip-path="url(#${id}-sleeve-clip)">`,
    `${ind}    <path id="${id}-sleeve-lit" fill="#FFD700" transform="translate(-24 -20)" d="${g.d}"/>`,
    `${ind}    <path id="${id}-cuff" fill="#F2AE00" d="${g.bandD}"/>`,
    `${ind}    <path id="${id}-cuff-line" fill="none" stroke="#0B0B0E" stroke-width="12" d="${g.lineD}"/>`,
    `${ind}  </g>`,
    `${ind}  <path id="${id}-sleeve-outline" fill="none" stroke="#0B0B0E" stroke-width="20" stroke-linejoin="round" d="${g.d}"/>`,
    `${ind}</g>`,
  ].join('\n');
}

// ---------- hands ----------
// Hand shapes are authored for the CHARACTER'S LEFT hand (viewer right) in a local frame:
// wrist at (0, 0), the hand pointing along +x, "up" = -y. The wrist stub (x < 0) is hidden under the cuff:
// in every pose the glove is painted first and the sleeve's cuff overlaps it.
// place(): optional mirror (character's right hand), rotate by `r` degrees (clockwise), translate to the wrist W.
const HANDS = {
  // Open hand, palm up / presenting: three fat fingers, slightly fanned toward +x, big thumb up (-y). Drawn at 0.86.
  open: {
    scale: 0.86,
    d: 'M -40 46 C -8 60, 46 66, 96 60 C 120 58, 144 56, 154 42 C 164 28, 156 12, 140 12 C 158 8, 172 -6, 170 -20 C 168 -34, 154 -40, 138 -36 C 152 -46, 156 -64, 144 -74 C 132 -84, 112 -80, 100 -70 C 88 -60, 78 -54, 66 -54 C 70 -76, 64 -104, 46 -116 C 28 -128, 2 -122, 0 -102 C -2 -84, 0 -64, -10 -54 C -24 -44, -40 -46, -50 -36 C -62 -18, -60 32, -40 46 Z',
    creases: ['M 140 12 C 126 14, 112 16, 100 18', 'M 138 -36 C 124 -32, 112 -30, 102 -28', 'M 26 -50 C 32 -28, 50 -16, 72 -16'],
  },
  // Fist: knuckles to the viewer, thumb lying across the curled fingers.
  fist: {
    scale: 1.08,
    d: 'M -40 -36 C -10 -56, 50 -62, 88 -48 C 120 -36, 132 -6, 124 26 C 116 58, 80 70, 42 66 C 6 62, -24 54, -40 38 C -56 22, -56 -24, -40 -36 Z',
    creases: ['M 22 -52 C 32 -28, 58 -16, 96 -18', 'M 98 6 C 108 8, 118 14, 124 22', 'M 84 38 C 96 40, 106 46, 112 54'],
  },
  // Grip: fingers together, curled forward over an edge (book cover), thumb hidden behind.
  grip: {
    scale: 1.08,
    d: 'M -40 -40 C -6 -54, 50 -56, 92 -48 C 112 -44, 132 -42, 138 -28 C 144 -14, 134 -4, 122 -2 C 138 2, 146 16, 140 28 C 134 40, 122 40, 112 38 C 124 44, 128 58, 116 64 C 100 72, 60 64, 30 58 C 0 54, -30 48, -44 36 C -56 24, -54 -32, -40 -40 Z',
    creases: ['M 122 -2 C 106 -3, 90 -3, 76 -2', 'M 112 38 C 98 35, 84 33, 72 32'],
  },
};
// Magnifier fist = the investigating head's own `magnifier-hand` geometry (heads/head_investigating.svg), re-expressed in the
// hand frame so that a = -90 (pointing up) reproduces the head file's orientation, fist centre 52 u beyond the wrist.
{
  const src = headSrc('investigating');
  const outline = src.match(/<path id="magnifier-hand-outline"[^>]* d="([^"]+)"/)[1];
  const creases = [...grab(src, 'magnifier-hand-creases').matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
  const toLocal = (q) => add(rot(sub(q, V(696, 848)), 90), V(52, 0));
  HANDS.magfist = { d: mapPath(outline, toLocal), creases: creases.map((c) => mapPath(c, toLocal)) };
}
const LIGHT = V(-18, -16); // glove lit-copy offset (global key light from the top-left)
function placeHand(type, { W, a = 0, flip = false, out = 6 }) {
  const H = HANDS[type];
  const O = add(W, rot(V(out, 0), a)); // push the hand out of the cuff along its pointing direction
  const k = H.scale ?? 1;
  const fn = (p) => add(O, rot(flip ? V(p.x * k, -p.y * k) : mul(p, k), a));
  return { d: mapPath(H.d, fn), creases: H.creases.map((c) => mapPath(c, fn)), W };
}
function gloveMarkup(side, h, ind, extra = '') {
  const id = `arm-${side}`;
  return [
    `${ind}<g id="${id}-glove">`,
    `${ind}  <!-- rig pivot (wrist): ${P(h.W)} -->`,
    `${ind}  <path id="${id}-glove-shade" fill="#D4DEE8" d="${h.d}"/>`,
    `${ind}  <g clip-path="url(#${id}-glove-clip)"><path id="${id}-glove-lit" fill="#FFFFFF" transform="translate(${LIGHT.x} ${LIGHT.y})" d="${h.d}"/></g>`,
    `${ind}  <g id="${id}-glove-creases" fill="none" stroke="#0B0B0E" stroke-width="10" stroke-linecap="round">`,
    ...h.creases.map((c) => `${ind}    <path d="${c}"/>`),
    `${ind}  </g>`,
    `${ind}  <path id="${id}-glove-outline" fill="none" stroke="#0B0B0E" stroke-width="20" stroke-linejoin="round" d="${h.d}"/>`,
    extra,
    `${ind}</g>`,
  ].filter((l) => l !== '').join('\n');
}

// An arm = glove (under) + sleeve (over), inside one group so it can be rigged as a unit.
function arm(side, spec) {
  const folded = bendDeg(side, spec.sleeve.E, spec.sleeve.W) < 180 - FOLD;
  const g = folded ? foldedSleeveGeom(side, spec.sleeve) : sleeveGeom(side, spec.sleeve);
  const h = placeHand(spec.hand.type, { W: spec.hand.W ?? spec.sleeve.W, a: spec.hand.a, flip: spec.hand.flip ?? side === 'right', out: spec.hand.out ?? (spec.hand.type === 'open' ? 6 : 18) });
  const shoulder = side === 'right' ? '330 812' : '670 812';
  console.log(`  arm-${side}: bend ${Math.round(180 - bendDeg(side, spec.sleeve.E, spec.sleeve.W))} deg${folded ? ' (folded two-piece sleeve)' : ''}`);
  const defs = [
    ...(folded ? [`    <clipPath id="arm-${side}-upper-clip"><path d="${g.upper}"/></clipPath>`] : []),
    `    <clipPath id="arm-${side}-sleeve-clip"><path d="${folded ? g.fore : g.d}"/></clipPath>`,
    `    <clipPath id="arm-${side}-glove-clip"><path d="${h.d}"/></clipPath>`,
  ];
  const body = [
    `  <g id="arm-${side}">`,
    `    <!-- rig pivots: shoulder ${shoulder}, elbow ${P(spec.sleeve.E)}, wrist ${P(spec.sleeve.W)}. Glove painted under the cuff. -->`,
    spec.propBefore ? spec.propBefore('    ') : '',
    gloveMarkup(side, h, '    '),
    folded ? foldedSleeveMarkup(side, g, '    ') : sleeveMarkup(side, g, '    '),
    spec.propAfter ? spec.propAfter('    ') : '',
    `  </g>`,
  ].filter(Boolean).join('\n');
  return { defs, body };
}

// ---------- props ----------
// Floating red question mark: the chest mark's own hook + dot, scaled 1.8 and slanted 12 deg, with a 12 u ink contour.
function propQuestion(centre, scale = 1.8, slant = 12) {
  const hook = 'M 552 894 C 551 876, 564 866, 580 866 C 598 866, 610 878, 610 893 C 610 908, 598 916, 590 922 C 582 929, 578 935, 578 948';
  const o = V(581, 920);
  const fn = (p) => add(centre, rot(mul(sub(p, o), scale), slant));
  const hd = mapPath(hook, fn);
  const dot = fn(V(578, 975));
  const sw = Math.round(22 * scale);
  return [
    `    <g id="prop-question">`,
    `      <path id="prop-question-contour" fill="none" stroke="#0B0B0E" stroke-width="${sw + 24}" stroke-linecap="round" stroke-linejoin="round" d="${hd}"/>`,
    `      <circle id="prop-question-dot-contour" cx="${f(dot.x)}" cy="${f(dot.y)}" r="${f(12 * scale + 12)}" fill="#0B0B0E"/>`,
    `      <path id="prop-question-hook" fill="none" stroke="#E53935" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" d="${hd}"/>`,
    `      <circle id="prop-question-dot" cx="${f(dot.x)}" cy="${f(dot.y)}" r="${f(12 * scale)}" fill="#E53935"/>`,
    `    </g>`,
  ].join('\n');
}

// Small spark: the shocked head's own prop-burst wedges (verbatim geometry) scaled down and moved; contour kept at 12 u.
function propSpark(ind, at, k = 0.4) {
  const src = grab(headSrc('shocked'), 'prop-burst');
  const o = V(704, 310);
  const wedges = [...src.matchAll(/<path id="(burst-\d)" d="([^"]+)"\/>/g)].map(([, id, d]) => `${ind}  <path id="spark-${id.slice(6)}" d="${mapPath(d, (p) => add(at, mul(sub(p, o), k)))}"/>`);
  return [`${ind}<g id="prop-spark" fill="#FFD700" stroke="#0B0B0E" stroke-width="12" stroke-linejoin="round">`, ...wedges, `${ind}</g>`].join('\n');
}

// Open book seen from the outside (covers to the viewer, pages fanning above), spine roughly vertical.
// Cover in the yellow shade (#F2AE00), so it does not compete with the red chest question mark; pages
// white with the white cel-shade; ink spine and contours.
function propBook(ind, { dx = 0, dy = 0, r = 0, k = 1, c = V(596, 968), coverFill = '#F2AE00' } = {}) {
  const fn = (p) => add(rot(add(c, mul(sub(p, c), k)), r, c), V(dx, dy));
  const m = (d) => mapPath(d, fn);
  const pages = 'M 426 902 C 462 860, 540 846, 596 872 C 652 846, 730 858, 768 900 L 768 940 L 426 940 Z';
  const pageLine = 'M 446 896 C 480 870, 540 862, 590 880';
  const pageLine2 = 'M 602 880 C 652 862, 716 868, 750 894';
  const coverL = 'M 596 884 C 548 878, 480 880, 430 896 C 428 952, 428 1010, 432 1066 C 486 1056, 546 1056, 596 1072 Z';
  const coverR = 'M 596 884 C 650 876, 714 880, 766 894 C 770 950, 770 1010, 764 1064 C 712 1054, 650 1056, 596 1072 Z';
  const label = 'M 632 924 C 670 920, 704 922, 730 928 C 732 950, 732 972, 730 994 C 704 988, 670 988, 632 990 C 630 968, 630 946, 632 924 Z';
  return [
    `${ind}<g id="prop-book">`,
    `${ind}  <path id="book-pages" fill="#FFFFFF" stroke="#0B0B0E" stroke-width="20" stroke-linejoin="round" d="${m(pages)}"/>`,
    `${ind}  <g id="book-page-lines" fill="none" stroke="#D4DEE8" stroke-width="10" stroke-linecap="round">`,
    `${ind}    <path d="${m(pageLine)}"/>`,
    `${ind}    <path d="${m(pageLine2)}"/>`,
    `${ind}  </g>`,
    `${ind}  <path id="book-cover-back" fill="${coverFill}" stroke="#0B0B0E" stroke-width="20" stroke-linejoin="round" d="${m(coverL)}"/>`,
    `${ind}  <path id="book-cover-front" fill="${coverFill}" stroke="#0B0B0E" stroke-width="20" stroke-linejoin="round" d="${m(coverR)}"/>`,
    `${ind}  <path id="book-label" fill="#FFFFFF" stroke="#0B0B0E" stroke-width="10" stroke-linejoin="round" d="${m(label)}"/>`,
    `${ind}  <g id="book-title" fill="none" stroke="#0B0B0E" stroke-width="10" stroke-linecap="round">`,
    `${ind}    <path d="${m('M 652 948 L 710 949')}"/>`,
    `${ind}    <path d="${m('M 652 968 L 696 969')}"/>`,
    `${ind}  </g>`,
    `${ind}  <path id="book-spine" fill="none" stroke="#0B0B0E" stroke-width="16" stroke-linecap="round" d="${m('M 596 884 L 596 1072')}"/>`,
    `${ind}</g>`,
  ].join('\n');
}

// Magnifier: the investigating head's prop geometry (rim r120 yellowShade, lens r90 whiteShade, glints)
// moved to `centre`; the ink handle runs from the rim toward the fist.
function propMagnifier(ind, centre, fist) {
  const o = V(822, 680), dlt = sub(centre, o);
  const mv = (d) => mapPath(d, (p) => add(p, dlt));
  const dir = norm(sub(fist, centre));
  const h0 = add(centre, mul(dir, 124)), h1 = fist;
  return [
    `${ind}<g id="prop-magnifier">`,
    `${ind}  <path id="magnifier-handle" fill="none" stroke="#0B0B0E" stroke-width="36" stroke-linecap="round" d="M ${P(h0)} L ${P(h1)}"/>`,
    `${ind}  <circle id="magnifier-rim" cx="${f(centre.x)}" cy="${f(centre.y)}" r="120" fill="#F2AE00" stroke="#0B0B0E" stroke-width="20"/>`,
    `${ind}  <circle id="magnifier-lens" cx="${f(centre.x)}" cy="${f(centre.y)}" r="90" fill="#D4DEE8" stroke="#0B0B0E" stroke-width="10"/>`,
    `${ind}  <g id="magnifier-glints" fill="none" stroke="#FFFFFF" stroke-linecap="round">`,
    `${ind}    <path stroke-width="16" d="${mv('M 760 670 C 762 634, 784 610, 818 604')}"/>`,
    `${ind}    <path stroke-width="14" d="${mv('M 766 708 L 768 714')}"/>`,
    `${ind}  </g>`,
    `${ind}</g>`,
  ].join('\n');
}

// ---------- pose assembly ----------
const NECK = V(500, 766);
const SHARED_DEFS = ['casing-shape', 'casing-clip', 'screen-shape', 'torso-clip', 'shoe-right-clip', 'shoe-left-clip'];
const indent = (s, n) => s.split('\n').map((l, i) => (i === 0 ? ' '.repeat(n) + l : l)).join('\n');

function buildPose(pose) {
  // head: verbatim master #head with #face swapped (verbatim from the expression head) + head-attached props
  let head = grab(master, 'head');
  const faceSrc = pose.face === 'default' ? master : headSrc(pose.face);
  const face = grab(faceSrc, 'face');
  const props = (pose.headProps || []).map((p) => (typeof p === 'function' ? p() : `    ${grab(headSrc(p.from), p.id)}`));
  head = head.replace(grab(master, 'face'), face + (props.length ? '\n' + props.join('\n') : ''));
  const faceDefs = [...faceSrc.matchAll(/<clipPath id="(mouth-[a-z]+-clip)">/g)].map((m) => grabDef(faceSrc, m[1]));

  const arms = { right: arm('right', pose.armRight), left: arm('left', pose.armLeft) };
  const defs = [
    ...SHARED_DEFS.map((id) => '    ' + grabDef(master, id)),
    ...faceDefs.map((d) => '    ' + d),
    ...arms.right.defs, ...arms.left.defs,
  ];
  const headBlock = [
    `  <g id="head-tilt" transform="rotate(${pose.tilt} ${NECK.x} ${NECK.y})">`,
    `    <!-- neck rig: rotates the untouched master #head about the neck pivot ${NECK.x} ${NECK.y} -->`,
    indent(head, 2).replace(/^ {2}/, '  '),
    `  </g>`,
  ].join('\n');
  const layer = { 'arm-right': arms.right.body, 'arm-left': arms.left.body, head: headBlock, 'prop-book': pose.book ? propBook('  ', pose.book) : '' };
  const order = pose.order; // paint order of the posed layers, after the locked body
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" viewBox="0 0 1000 1400">
  <title>Say What? TV mascot - pose: ${pose.name}</title>
  <desc>${pose.desc} Built from the locked canonical master (mascot_front.svg): backpack, legs, shoes, body, straps, chest question mark and #head are verbatim copies; #face is the verbatim ${pose.face} face. Only the arms and props are posed. Side names follow the CHARACTER (arm-left = viewer right).</desc>
  <defs>
${defs.join('\n')}
  </defs>
  <g id="character">
  <!-- paint order, back to front: backpack, legs, shoes, body, straps, question mark, ${order.join(', ')} -->
  ${grab(master, 'backpack')}
  ${grab(master, 'legs')}
  ${grab(master, 'shoes')}
  ${grab(master, 'body')}
  ${grab(master, 'backpack-straps')}
  ${grab(master, 'question-mark')}
${order.map((k) => layer[k]).filter(Boolean).join('\n')}
  </g>
</svg>
`;
  writeFileSync(join(OUT, `pose_${pose.file}.svg`), svg);
  console.log('wrote', `pose_${pose.file}.svg`, (svg.length / 1024).toFixed(1), 'KB');
}

// ---------- the five poses (joint coordinates hand-picked over eight render-and-compare rounds) ----------
export const POSES = [
  {
    file: 'presenting', name: 'presenting', face: 'default', tilt: -3,
    desc: 'Presenter pose from the brand board: the left hand (viewer right) held out palm-up presenting, the right hand a fist at the belly; default confident face with the yellow emphasis burst.',
    headProps: [{ from: 'shocked', id: 'prop-burst' }],
    armRight: { sleeve: { E: V(214, 950), W: V(296, 1000) }, hand: { type: 'fist', a: 26 } },
    armLeft: { sleeve: { E: V(802, 908), W: V(832, 800) }, hand: { type: 'open', a: -34 } },
    order: ['arm-right', 'head', 'arm-left'],
  },
  {
    file: 'shrug_laugh', name: 'shrug laugh', face: 'excited', tilt: 2,
    desc: 'Shrug-and-laugh pose: both forearms out to the sides, open palms up; excited face (closed happy eyes, big grin).',
    armRight: { sleeve: { E: V(218, 944), W: V(176, 850) }, hand: { type: 'open', a: 200 } },
    armLeft: { sleeve: { E: V(782, 944), W: V(824, 850) }, hand: { type: 'open', a: -20 } },
    order: ['arm-right', 'arm-left', 'head'],
  },
  {
    file: 'reading_question', name: 'reading question', face: 'thinking', tilt: 3,
    desc: 'Reading pose: holding an open book low in front of the body, below the chest question mark, puzzled thinking face, a red question mark floating beside the head.',
    headProps: [() => propSpark('    ', V(686, 126), 0.46), () => propQuestion(V(846, 168))],
    // Held low enough that the chest question mark's hook stays in view above the pages.
    book: { k: 0.95, r: 4, dy: 78, dx: 0 },
    armRight: { sleeve: { E: V(249, 1003), W: V(344, 1073) }, hand: { type: 'fist', a: 30 } },
    armLeft: { sleeve: { E: V(823, 964), W: V(808, 1069) }, hand: { type: 'grip', a: 184, flip: false } },
    order: ['prop-book', 'arm-right', 'arm-left', 'head'],
  },
  {
    file: 'investigating', name: 'investigating', face: 'investigating', tilt: -2,
    desc: 'Investigating pose: the left hand (viewer right) raises a magnifying glass beside the screen, the right hand a fist at the chest; investigating face (hard V brows, smirk).',
    armRight: { sleeve: { E: V(220, 966), W: V(306, 934) }, hand: { type: 'fist', a: -24 } },
    armLeft: {
      sleeve: { E: V(804, 962), W: V(846, 904) }, hand: { type: 'magfist', a: -90, flip: false, out: 4 },
      propBefore: (ind) => propMagnifier(ind, V(846, 598), V(850, 846)),
    },
    order: ['arm-right', 'head', 'arm-left'],
  },
  {
    file: 'shocked', name: 'shocked', face: 'shocked', tilt: -5,
    desc: 'Shocked pose: both hands pressed on the sides of the TV casing, shocked face with the yellow burst.',
    headProps: [{ from: 'shocked', id: 'prop-burst' }],
    armRight: { sleeve: { E: V(166, 910), W: V(218, 748) }, hand: { type: 'open', a: -72 } },
    armLeft: { sleeve: { E: V(834, 910), W: V(782, 748) }, hand: { type: 'open', a: -108 } },
    order: ['head', 'arm-right', 'arm-left'],
  },
];

for (const p of POSES) buildPose(p);
