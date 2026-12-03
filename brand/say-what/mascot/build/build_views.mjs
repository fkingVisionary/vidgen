// Say What? TV mascot - TURNAROUND builder (three-quarter, side, back).
//
// Derived from the LOCKED canonical master ../mascot_front.svg. Nothing in the master is redrawn:
// master geometry is EXTRACTED from the master file by id at build time and either copied verbatim
// (back-view casing silhouette, antennae, trousers, torso, arms; 3/4 casing silhouette) or carried
// through an affine map that is BAKED into absolute coordinates (screen, hood, torso, straps and
// limbs in the 3/4 view). Only parts that have no front-view counterpart (side panels seen square-on,
// the side-view casing, the shoes in profile / from the heel, the backpack seen whole) are new
// hand-written path data, built on the master's landmarks: same canvas (viewBox 0 0 1000 1400),
// same scale, soles at y = 1360, antenna-ball tops at y = 90, casing y 268-766, hem 1066,
// glove bottom ~1122, shoe tops ~1160-1176, same line-weight system and the same six colours.
//
// The FACE is swappable in every view: #face is the master's #face markup byte-for-byte, wrapped in a
// projection group (horizontal scale + offset) and clipped to that view's screen glass. Swap #face
// (and copy its clip defs) exactly as in the head_*.svg files and the expression follows the turn.
//
// Rebuild (from this folder):  node build_views.mjs && node verify_views.mjs   (writes ../views/; OUT=<dir> writes elsewhere)
// Compare one view against the registered reference:  node cmp.mjs out.png ../views/mascot_side.svg:286   (cx: front 79, 3/4 184, side 286, back 381)
// Face-swap check:  node swaptest.mjs ../views/mascot_three_quarter.svg ../heads/head_shocked.svg out.svg
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MASCOT, VIEWS } from './lib.mjs';

const OUT = process.env.OUT || VIEWS;
mkdirSync(OUT, { recursive: true });
const master = readFileSync(join(MASCOT, 'mascot_front.svg'), 'utf8');

// ---------------------------------------------------------------- tokens (identical to the master)
const C = { yellow: '#FFD700', yellowShade: '#F2AE00', white: '#FFFFFF', whiteShade: '#D4DEE8', ink: '#0B0B0E', red: '#E53935' };
const ink = C.ink;

// ---------------------------------------------------------------- master extraction
function el(id, src = master) {
  const i = src.indexOf(`id="${id}"`);
  if (i < 0) throw new Error(`master has no #${id}`);
  const start = src.lastIndexOf('<', i);
  const tag = src.slice(start + 1).match(/^[\w:]+/)[0];
  const gt = src.indexOf('>', i);
  if (src[gt - 1] === '/') return src.slice(start, gt + 1);
  const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, 'g');
  re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(src))) { if (m[1]) depth--; else if (!m[2]) depth++; if (depth === 0) return src.slice(start, re.lastIndex); }
  throw new Error(`unbalanced #${id}`);
}
const dOf = (id) => el(id).match(/\sd="([^"]*)"/)[1];

const CASING_D = dOf('casing-shape');          // symmetric about x = 500: x 184-816, y 284-750 (centre line)
const SCREEN_D = dOf('screen-shape');          // glass centre (531, 513)
const FACE = el('face');                       // the swappable expression group, verbatim
const MOUTH_CLIP = el('mouth-default-clip');   // clip def the default face needs, verbatim
const TROUSERS = el('trousers');               // verbatim (back view)
const TORSO = el('torso');                     // verbatim (back view minus zipper)
const ARM_R = el('arm-right'), ARM_L = el('arm-left');
const ANT_R = el('antenna-right'), ANT_L = el('antenna-left');
const CLIPS = Object.fromEntries(['torso-clip', 'arm-right-sleeve-clip', 'arm-left-sleeve-clip', 'arm-right-glove-clip', 'arm-left-glove-clip']
  .map((id) => [id, el(id)]));

// ---------------------------------------------------------------- geometry helpers
const r1 = (v) => String(+v.toFixed(1));
// Bake an affine/piecewise map into absolute M/L/C/Z path data (pairs of x y).
const bake = (d, f) => {
  const nums = []; d.replace(/-?\d*\.?\d+/g, (n) => nums.push(Number(n)));
  const out = [];
  for (let j = 0; j < nums.length; j += 2) { const [x, y] = f(nums[j], nums[j + 1]); out.push(r1(x), r1(y)); }
  let k = 0; return d.replace(/-?\d*\.?\d+/g, () => out[k++]);
};
// Bake every d="" (and cx/cy pairs) inside a markup fragment.
const bakeMarkup = (markup, f) => markup.replace(/\sd="([^"]*)"/g, (_, d) => ` d="${bake(d, f)}"`);
const sx = (s, from, to) => (x, y) => [to + (x - from) * s, y];   // horizontal scale about `from`, landing on `to`
const tr = (dx, dy = 0) => (x, y) => [x + dx, y + dy];
// Pillowed rounded box in the master's own construction (corner control points 0.6875 rx / 0.696 ry,
// 2-5 u edge bulges). With x0 184, x1 816, y0 284, y1 750, rx 128, ry 112/110 it reproduces CASING_D.
function box({ x0, x1, y0, y1, rxL, rxR, ryT = 112, ryB = 110, bt = 5, bs = 3 }) {
  const a = x0 + rxL, b = x1 - rxR, f = 0.6875, g = 0.696;
  const P = (...v) => v.map(r1).join(' ');
  return [
    `M ${P(a, y0)}`,
    `C ${P(a + (b - a) / 3, y0 - bt)}, ${P(a + 2 * (b - a) / 3, y0 - bt)}, ${P(b, y0)}`,
    `C ${P(b + f * rxR, y0 + 4)}, ${P(x1 - 2, y0 + ryT - g * ryT)}, ${P(x1, y0 + ryT)}`,
    `C ${P(x1 + bs, y0 + ryT + (y1 - ryB - y0 - ryT) / 3)}, ${P(x1 + bs, y0 + ryT + 2 * (y1 - ryB - y0 - ryT) / 3)}, ${P(x1, y1 - ryB)}`,
    `C ${P(x1 - 2, y1 - ryB + 0.69 * ryB)}, ${P(b + f * rxR, y1 - 4)}, ${P(b, y1)}`,
    `C ${P(b - (b - a) / 3, y1 + bt)}, ${P(b - 2 * (b - a) / 3, y1 + bt)}, ${P(a, y1)}`,
    `C ${P(a - f * rxL, y1 - 4)}, ${P(x0 + 2, y1 - ryB + 0.69 * ryB)}, ${P(x0, y1 - ryB)}`,
    `C ${P(x0 - bs, y1 - ryB - (y1 - ryB - y0 - ryT) / 3)}, ${P(x0 - bs, y1 - ryB - 2 * (y1 - ryB - y0 - ryT) / 3)}, ${P(x0, y0 + ryT)}`,
    `C ${P(x0 + 2, y0 + ryT - g * ryT)}, ${P(a - f * rxL, y0 + 4)}, ${P(a, y0)} Z`,
  ].join(' ');
}
if (box({ x0: 184, x1: 816, y0: 284, y1: 750, rxL: 128, rxR: 128 }).replace(/\s+/g, ' ').length < 10) throw new Error('box');

// Antenna in the master's construction: 40 ink stalk under an 18 yellow core, r43 ball with a
// yellowShade disc, a lit r34 disc offset (-6,-7), a white glint upper-left, a 20 u contour.
function antenna(id, base, ctrl1, ctrl2, end, ball, pivotNote) {
  const [bx, by] = ball;
  const d = `M ${base.join(' ')} C ${ctrl1.join(' ')}, ${ctrl2.join(' ')}, ${end.join(' ')}`;
  return `<g id="${id}">
        <!-- rig pivot (base): ${base.join(' ')}${pivotNote ? ' - ' + pivotNote : ''} -->
        <path id="${id}-stalk-outline" fill="none" stroke="${ink}" stroke-width="40" stroke-linecap="round" d="${d}"/>
        <path id="${id}-stalk" fill="none" stroke="${C.yellow}" stroke-width="18" stroke-linecap="round" d="${d}"/>
        <circle id="${id}-tip-shade" cx="${bx}" cy="${by}" r="43" fill="${C.yellowShade}"/>
        <circle id="${id}-tip" cx="${bx - 6}" cy="${by - 7}" r="34" fill="${C.yellow}"/>
        <ellipse id="${id}-tip-glint" cx="${bx - 16}" cy="${by - 15}" rx="12" ry="8" fill="${C.white}" transform="rotate(-35 ${bx - 16} ${by - 15})"/>
        <circle id="${id}-tip-outline" cx="${bx}" cy="${by}" r="43" fill="none" stroke="${ink}" stroke-width="20"/>
      </g>`;
}

// Swappable face, projected onto a turned screen: master #face verbatim inside a scale+offset group,
// clipped to the view's screen shape (the wrap-around reads as the convex CRT glass).
function projectedFace(view, s, centre) {
  const tx = +(centre - s * 530).toFixed(2); // the master face is centred on x = 530
  return `<g id="face-clip" clip-path="url(#screen-clip)">
      <g id="face-projection" transform="matrix(${s} 0 0 1 ${tx} 0)">
      <!-- ${view}: the master #face, unchanged, mapped by x' = ${s} x + ${tx} (face centre 530 -> ${centre}). Swap #face to change the expression. -->
      ${FACE}
      </g>
    </g>`;
}

const sleeveShade = (id, d, clipId, cuffD, cuffLineD) => `<g id="${id}">
      <path id="${id}-shade" fill="${C.yellowShade}" d="${d}"/>
      <g clip-path="url(#${clipId})">
        <path id="${id}-lit" fill="${C.yellow}" transform="translate(-24 -20)" d="${d}"/>
        <path id="${id.replace('-sleeve', '')}-cuff" fill="${C.yellowShade}" d="${cuffD}"/>
        <path id="${id.replace('-sleeve', '')}-cuff-line" fill="none" stroke="${ink}" stroke-width="12" d="${cuffLineD}"/>
      </g>
      <path id="${id}-outline" fill="none" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="${d}"/>
    </g>`;
const glove = (id, d, clipId, creases) => `<g id="${id}">
      <path id="${id}-shade" fill="${C.whiteShade}" d="${d}"/>
      <g clip-path="url(#${clipId})"><path id="${id}-lit" fill="${C.white}" transform="translate(-18 -16)" d="${d}"/></g>
      <g id="${id}-creases" fill="none" stroke="${ink}" stroke-width="10" stroke-linecap="round">
        ${creases.map((c) => `<path d="${c}"/>`).join('\n        ')}
      </g>
      <path id="${id}-outline" fill="none" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="${d}"/>
    </g>`;
const shoe = (id, d, soleD, soleLineD, extraLines) => `<g id="${id}">
      <path id="${id}-upper" fill="${C.white}" d="${d}"/>
      <g clip-path="url(#${id}-clip)"><path id="${id}-sole" fill="${C.whiteShade}" d="${soleD}"/></g>
      <path id="${id}-sole-line" fill="none" stroke="${ink}" stroke-width="12" stroke-linecap="round" d="${soleLineD}"/>
      ${extraLines.map(([n, w, dd]) => `<path id="${id}-${n}" fill="none" stroke="${ink}" stroke-width="${w}" stroke-linecap="round" d="${dd}"/>`).join('\n      ')}
      <path id="${id}-outline" fill="none" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="${d}"/>
    </g>`;

function svgDoc(title, desc, defs, body) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" viewBox="0 0 1000 1400">
  <title>${title}</title>
  <desc>${desc}</desc>
  <defs>
${defs.map((x) => '    ' + x).join('\n')}
  </defs>
  <g id="character">
${body}
  </g>
</svg>
`;
}

// =====================================================================================================
// THREE-QUARTER VIEW: turned ~50 degrees to the character's left (toward the viewer's right), like the
// turnaround's second figure. The receding right side panel (viewer's left) shows its four vents; the
// face leads the turn; the backpack shows behind the near (right) arm; the far arm peeks past the chest.
// =====================================================================================================
function threeQuarter() {
  // --- head
  const S_SCREEN = 0.633, SCREEN_CX = 628;                    // screen centre line x 478-778
  const SCREEN34 = bake(SCREEN_D, sx(S_SCREEN, 531, SCREEN_CX));
  const FRONT34 = 'M 476 258 L 850 258 L 850 606 C 840 690, 800 716, 688 718 C 610 722, 540 722, 494 718 C 464 716, 450 700, 448 664 C 444 596, 444 452, 446 386 C 448 322, 456 292, 474 283 Z';
  const EDGE34 = 'M 480 752 C 458 744, 449 712, 447 650 C 444 580, 444 452, 446 386 C 448 322, 456 292, 474 283';
  const head = `<g id="head">
    <!-- rig pivot (neck): 512 766 -->
    <g id="antennae">
      ${antenna('antenna-left', [527, 300], [541, 262], [574, 196], [602, 154], [608, 143], 'far side')}
      ${antenna('antenna-right', [473, 300], [459, 262], [426, 196], [398, 154], [392, 143], 'near side')}
    </g>
    <g id="casing">
      <!-- silhouette = the master's casing-shape, unchanged -->
      <use id="casing-side" xlink:href="#casing-shape" fill="${C.yellowShade}"/>
      <g id="casing-front-clip" clip-path="url(#casing-clip)">
        <path id="casing-front" fill="${C.yellow}" d="${FRONT34}"/>
        <path id="casing-side-edge" fill="none" stroke="${ink}" stroke-width="12" d="${EDGE34}"/>
      </g>
      <path id="casing-gloss" fill="none" stroke="${C.white}" stroke-width="10" stroke-linecap="round" d="M 474 322 C 486 310, 504 305, 526 304"/>
      <use id="casing-outline" xlink:href="#casing-shape" fill="none" stroke="${ink}" stroke-width="24" stroke-linejoin="round"/>
    </g>
    <g id="vents" fill="none" stroke="${ink}" stroke-width="14" stroke-linecap="round">
      <!-- same four slots and heights as the master, seen on the receding right side panel -->
      <path id="vent-1" d="M 252 480 L 344 468"/>
      <path id="vent-2" d="M 252 518 L 344 512"/>
      <path id="vent-3" d="M 252 556 L 344 556"/>
      <path id="vent-4" d="M 252 594 L 344 600"/>
    </g>
    <g id="screen">
      <!-- the master's screen-shape scaled x ${S_SCREEN} about its centre (531 -> ${SCREEN_CX}), baked -->
      <use id="screen-glass" xlink:href="#screen-shape" fill="${C.white}"/>
      <use id="screen-outline" xlink:href="#screen-shape" fill="none" stroke="${ink}" stroke-width="20" stroke-linejoin="round"/>
    </g>
    ${projectedFace('three-quarter', 0.67, 668)}
  </g>`;

  // --- body: master parts through baked maps
  const TORSO_MAP = sx(0.82, 500, 548);                       // torso x 412-682 (top) / 394-700 (hem)
  const torsoFillD = bake(dOf('torso-fill'), TORSO_MAP);
  // Relaxed, slightly bent arms: the turnaround's 3/4 and side figures carry the hands ~45 u higher
  // than the front (forearm swung forward). Sleeves shorten x0.8 below the shoulder line; gloves rise 42.
  const bent = (dx) => (x, y) => [x + dx, 806 + (y - 806) * 0.8];
  const lift = (dx) => tr(dx, -42);
  const bendArm = (m, dx, side) => m.replace(el(`arm-${side}-sleeve`, m), bakeMarkup(el(`arm-${side}-sleeve`, m), bent(dx)))
    .replace(el(`arm-${side}-glove`, m), bakeMarkup(el(`arm-${side}-glove`, m), lift(dx)));
  const NEAR = 232, FAR = -92;
  const armR = bendArm(ARM_R, NEAR, 'right').replace('rig pivots: shoulder 330 812, wrist 247 1004', 'rig pivots: shoulder 562 812, wrist 479 962 (near arm, relaxed bend)');
  // the master sleeve's tucked tip would poke through the turned hood: give the NEAR sleeve a rounded cap
  const nearSleeveBaked = bake(dOf('arm-right-sleeve-shade'), bent(NEAR));
  const NEAR_SLEEVE = 'M 566 842 C 560 832, 548 824, 530 822 C 494 820, 462 840, 444 870 C 428 899, 424 932, 430 966 C 464 974, 504 974, 538 966 C 538 939, 542 909, 548 883 C 552 866, 558 852, 566 842 Z';
  const armRCapped = armR.split(nearSleeveBaked).join(NEAR_SLEEVE);
  const armL = bendArm(ARM_L, FAR, 'left').replace('rig pivots: shoulder 670 812, wrist 753 1004', 'rig pivots: shoulder 578 812, wrist 661 962 (far arm, mostly behind the chest)');
  const clips = {
    'torso-clip': `<clipPath id="torso-clip"><path d="${torsoFillD}"/></clipPath>`,
    'arm-right-sleeve-clip': `<clipPath id="arm-right-sleeve-clip"><path d="${NEAR_SLEEVE}"/></clipPath>`,
    'arm-right-glove-clip': bakeMarkup(CLIPS['arm-right-glove-clip'], lift(NEAR)),
    'arm-left-sleeve-clip': bakeMarkup(CLIPS['arm-left-sleeve-clip'], bent(FAR)),
    'arm-left-glove-clip': bakeMarkup(CLIPS['arm-left-glove-clip'], lift(FAR)),
  };
  // shoes: toes point to the viewer's right; the far (left) shoe is the near one moved 118 u right.
  const SHOE_NEAR = 'M 482 1184 C 432 1186, 394 1206, 380 1244 C 370 1274, 370 1310, 380 1332 C 388 1346, 402 1350, 426 1350 L 652 1350 C 676 1350, 688 1338, 688 1314 C 688 1270, 670 1232, 632 1210 C 606 1194, 582 1186, 558 1184 Z';
  const SHOE_FAR = bake(SHOE_NEAR, tr(118));
  const soleNear = 'M 360 1324 C 460 1334, 600 1334, 700 1324 L 700 1370 L 360 1370 Z';
  const body = `
  <!-- draw order, back to front: backpack, far arm, legs, shoes, body (torso, hood), straps, question mark, near arm, head -->
  <g id="backpack">
    <path id="backpack-bag" fill="${ink}" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="M 452 806 C 372 802, 300 814, 272 852 C 248 886, 244 958, 250 1008 C 254 1040, 274 1056, 306 1058 L 452 1058 Z"/>
    <path id="backpack-seam" fill="none" stroke="${C.whiteShade}" stroke-width="10" stroke-linecap="round" d="M 290 872 C 276 912, 272 966, 280 1012"/>
    <path id="backpack-pull" fill="${C.yellowShade}" stroke="${ink}" stroke-width="8" stroke-linejoin="round" d="M 272 896 C 280 892, 290 894, 292 902 L 296 930 C 297 938, 290 942, 282 940 C 276 938, 273 934, 272 928 Z"/>
  </g>
  ${armL}
  <g id="legs">
    <!-- rig pivot (hips): 548 1056 -->
    <!-- the master trousers' outer line (x 0.72), with the legs overlapping: only a short crotch notch shows -->
    <path id="trousers" fill="${ink}" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="M 413 1030 L 683 1030 C 685 1080, 684 1140, 680 1196 L 584 1196 L 582 1150 C 581 1138, 575 1132, 566 1132 C 557 1132, 551 1138, 550 1150 L 548 1196 L 416 1196 C 412 1140, 411 1080, 413 1030 Z"/>
  </g>
  <g id="shoes">
    ${shoe('shoe-left', SHOE_FAR, bake(soleNear, tr(118)), bake('M 392 1322 C 480 1331, 580 1331, 676 1322', tr(118)), [['toe-line', 10, bake('M 588 1206 C 628 1218, 658 1244, 670 1280', tr(118))]])}
    ${shoe('shoe-right', SHOE_NEAR, soleNear, 'M 392 1322 C 480 1331, 580 1331, 676 1322', [['toe-line', 10, 'M 588 1206 C 628 1218, 658 1244, 670 1280']])}
  </g>
  <g id="body">
    <g id="torso">
      <path id="torso-fill" fill="${C.yellow}" d="${torsoFillD}"/>
      <g clip-path="url(#torso-clip)">
        <path id="under-hood-shadow" fill="${C.yellowShade}" d="M 380 834 C 470 842, 580 852, 642 880 C 664 858, 690 846, 724 836 L 724 770 L 380 770 Z"/>
        <path id="hem-band" fill="${C.yellowShade}" d="${bake(dOf('hem-band'), TORSO_MAP)}"/>
      </g>
      <path id="hem-line" fill="none" stroke="${ink}" stroke-width="12" stroke-linecap="round" d="${bake(dOf('hem-line'), TORSO_MAP)}"/>
      <path id="zipper" fill="none" stroke="${ink}" stroke-width="10" stroke-linecap="round" d="M 640 872 C 641 934, 641 996, 640 1051"/>
      <path id="torso-outline" fill="none" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="${torsoFillD}"/>
    </g>
    <g id="hood">
      <!-- the master's shawl hood turned: the near wing wraps from behind the neck to the V, which sits on
           the zipper line; the far wing is foreshortened to a narrow band -->
      <path id="hood-collar" fill="${C.yellow}" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="M 418 800 C 414 782, 426 766, 448 764 L 690 764 C 708 766, 716 780, 712 796 C 708 810, 698 818, 684 822 C 670 828, 656 840, 642 858 C 616 838, 566 826, 500 822 C 466 820, 436 816, 424 810 C 420 806, 418 803, 418 800 Z"/>
      <path id="hood-opening" fill="${ink}" stroke="${ink}" stroke-width="12" stroke-linejoin="round" d="M 566 760 C 588 790, 614 814, 640 834 C 656 814, 670 790, 680 760 Z"/>
    </g>
  </g>
  <g id="backpack-straps" fill="${ink}" stroke="${ink}" stroke-width="12" stroke-linejoin="round">
    <path id="strap-right" d="${bake(dOf('strap-right'), tr(250))}"/>
    <!-- strap-left: on the far half of the chest, turned out of sight at this angle -->
  </g>
  <g id="question-mark">
    <!-- the red question mark sits on the character's LEFT chest (master: x 541-621), which this turn
         rotates onto the far side of the chest: hidden, as in the turnaround reference. -->
  </g>
  ${armRCapped}`;
  if (armRCapped === armR) throw new Error('near sleeve not replaced');
  const defs = [
    `<path id="casing-shape" d="${CASING_D}"/>`,
    `<clipPath id="casing-clip"><use xlink:href="#casing-shape"/></clipPath>`,
    `<path id="screen-shape" d="${SCREEN34}"/>`,
    `<clipPath id="screen-clip"><use xlink:href="#screen-shape"/></clipPath>`,
    MOUTH_CLIP,
    ...Object.values(clips),
    `<clipPath id="shoe-right-clip"><path d="${SHOE_NEAR}"/></clipPath>`,
    `<clipPath id="shoe-left-clip"><path d="${SHOE_FAR}"/></clipPath>`,
  ];
  return svgDoc('Say What? TV mascot - three-quarter view',
    'Turnaround three-quarter view of the canonical Say What? TV mascot, derived from mascot_front.svg (same canvas, scale and floor line). Turned toward the viewer\'s right: the right side panel with its four vents, the backpack and the near arm show. Side names follow the CHARACTER. #face is the master face, projected; swap it to change the expression.',
    defs, `  ${body}\n  ${head}`);
}

// =====================================================================================================
// SIDE VIEW: near-profile facing the viewer's left (as the turnaround's third figure): the casing's
// full depth and its LEFT side panel with four vents; a sliver of screen with the leading eye; the
// backpack's full depth behind; the near (left) arm hanging at the side; shoes in profile.
// =====================================================================================================
function side() {
  const CAS = box({ x0: 230, x1: 770, y0: 284, y1: 750, rxL: 56, rxR: 110 });
  const S_SCREEN = 0.27, SCREEN_CX = 316;                    // screen centre line x 252-380: fills the front sliver
  const SCREENS = bake(SCREEN_D, sx(S_SCREEN, 531, SCREEN_CX));
  const LIT = 'M 388 258 L 800 258 L 800 606 C 790 690, 760 716, 680 718 C 560 722, 460 722, 402 718 C 392 716, 388 700, 388 664 Z';
  const EDGE = 'M 364 754 C 380 728, 386 700, 388 650 C 390 580, 390 452, 388 386 C 386 334, 380 304, 364 282';
  const head = `<g id="head">
    <!-- rig pivot (neck): 500 766 -->
    <g id="antennae">
      ${antenna('antenna-right', [510, 300], [516, 262], [524, 198], [526, 156], [528, 144], 'far side')}
      ${antenna('antenna-left', [490, 300], [474, 262], [432, 200], [400, 157], [394, 146], 'near side')}
    </g>
    <g id="casing">
      <use id="casing-side" xlink:href="#casing-shape" fill="${C.yellowShade}"/>
      <g id="casing-front-clip" clip-path="url(#casing-clip)">
        <!-- here the LIT plane is the left side panel, square-on; the receding front (screen) plane keeps the shade -->
        <path id="casing-front" fill="${C.yellow}" d="${LIT}"/>
        <path id="casing-side-edge" fill="none" stroke="${ink}" stroke-width="12" d="${EDGE}"/>
      </g>
      <path id="casing-gloss" fill="none" stroke="${C.white}" stroke-width="10" stroke-linecap="round" d="M 426 320 C 442 308, 464 303, 490 302"/>
      <use id="casing-outline" xlink:href="#casing-shape" fill="none" stroke="${ink}" stroke-width="24" stroke-linejoin="round"/>
    </g>
    <g id="vents" fill="none" stroke="${ink}" stroke-width="14" stroke-linecap="round">
      <!-- the master's four slots at the master heights, seen square-on on the left side panel -->
      <path id="vent-1" d="M 528 473 L 648 473"/>
      <path id="vent-2" d="M 528 514 L 648 514"/>
      <path id="vent-3" d="M 528 556 L 648 556"/>
      <path id="vent-4" d="M 528 598 L 648 598"/>
    </g>
    <g id="screen">
      <!-- the master's screen-shape scaled x ${S_SCREEN} about its centre (531 -> ${SCREEN_CX}), baked -->
      <use id="screen-glass" xlink:href="#screen-shape" fill="${C.white}"/>
      <use id="screen-outline" xlink:href="#screen-shape" fill="none" stroke="${ink}" stroke-width="20" stroke-linejoin="round"/>
    </g>
    ${projectedFace('side', 0.5, 253)}
  </g>`;
  // relaxed, slightly bent arm (hand forward and ~44 u higher than the front view, as in the reference)
  // the sleeve's top edge runs along the hood's lower edge, so the arm hangs from under the hood
  const SLEEVE = 'M 452 824 C 440 866, 436 920, 440 968 C 474 978, 520 978, 552 968 C 556 920, 552 880, 542 845 C 520 838, 480 828, 452 824 Z';
  const GLOVE = 'M 446 954 C 416 968, 402 998, 406 1028 C 410 1056, 436 1072, 468 1070 C 502 1068, 524 1048, 528 1020 C 532 992, 520 966, 500 954 Z';
  const SHOE = 'M 478 1180 C 426 1182, 378 1196, 346 1222 C 316 1246, 302 1282, 304 1314 C 306 1340, 322 1350, 348 1350 L 570 1350 C 590 1350, 600 1338, 600 1316 C 600 1270, 596 1222, 582 1196 C 576 1184, 566 1180, 556 1180 Z';
  const SHOE_FAR = bake(SHOE, tr(62));
  const sole = 'M 290 1324 C 400 1334, 520 1334, 620 1324 L 620 1370 L 290 1370 Z';
  const TORSO_S = 'M 390 790 C 370 860, 354 950, 352 1022 C 351 1041, 362 1051, 382 1052 C 450 1056, 540 1056, 604 1052 C 622 1051, 632 1041, 632 1022 C 630 950, 624 860, 614 790 C 540 776, 460 776, 390 790 Z';
  const body = `
  <!-- draw order, back to front: backpack, far arm (hidden), legs, shoes, body (torso, hood), straps, question mark, near arm, head -->
  <g id="backpack">
    <path id="backpack-bag" fill="${ink}" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="M 590 812 C 652 806, 716 814, 744 842 C 768 868, 772 934, 768 990 C 764 1032, 744 1054, 704 1056 L 590 1056 Z"/>
    <path id="backpack-seam" fill="none" stroke="${C.whiteShade}" stroke-width="10" stroke-linecap="round" d="M 676 902 C 712 898, 744 910, 756 934"/>
    <path id="backpack-pull" fill="${C.yellowShade}" stroke="${ink}" stroke-width="8" stroke-linejoin="round" d="M 716 910 C 722 904, 732 904, 736 912 L 744 940 C 746 948, 740 952, 732 951 C 726 950, 722 946, 721 940 Z"/>
  </g>
  <g id="arm-right">
    <!-- the far (right) arm hangs behind the chest: hidden in profile. rig pivots: shoulder 500 812 -->
  </g>
  <g id="legs">
    <!-- rig pivot (hips): 508 1056 -->
    <path id="trousers" fill="${ink}" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="M 416 1030 L 606 1030 C 610 1080, 610 1140, 606 1196 L 570 1196 L 566 1160 C 564 1150, 556 1146, 550 1150 L 548 1196 L 420 1196 C 416 1140, 414 1080, 416 1030 Z"/>
  </g>
  <g id="shoes">
    ${shoe('shoe-right', SHOE_FAR, bake(sole, tr(62)), bake('M 314 1322 C 400 1331, 500 1331, 592 1322', tr(62)), [])}
    ${shoe('shoe-left', SHOE, sole, 'M 314 1322 C 400 1331, 500 1331, 592 1322', [['toe-line', 10, 'M 330 1244 C 356 1222, 392 1210, 432 1208']])}
  </g>
  <g id="body">
    <g id="torso">
      <path id="torso-fill" fill="${C.yellow}" d="${TORSO_S}"/>
      <g clip-path="url(#torso-clip)">
        <path id="under-hood-shadow" fill="${C.yellowShade}" d="M 330 834 C 420 842, 520 850, 660 842 L 660 770 L 330 770 Z"/>
        <path id="hem-band" fill="${C.yellowShade}" d="M 330 1022 C 440 1034, 540 1034, 660 1022 L 660 1080 L 330 1080 Z"/>
      </g>
      <path id="hem-line" fill="none" stroke="${ink}" stroke-width="12" stroke-linecap="round" d="M 352 1022 C 440 1033, 540 1033, 632 1022"/>
      <!-- zipper: on the chest's front edge, i.e. on the silhouette in profile -->
      <path id="torso-outline" fill="none" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="${TORSO_S}"/>
    </g>
    <g id="hood">
      <path id="hood-collar" fill="${C.yellow}" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="M 374 798 C 370 780, 382 766, 404 764 L 612 764 C 642 766, 664 784, 664 810 C 664 840, 644 858, 614 858 C 568 856, 530 842, 490 832 C 452 824, 416 820, 396 816 C 384 812, 376 806, 374 798 Z"/>
      <path id="hood-opening" fill="${ink}" stroke="${ink}" stroke-width="12" stroke-linejoin="round" d="M 382 760 C 392 784, 404 800, 418 812 C 430 794, 438 778, 442 760 Z"/>
    </g>
  </g>
  <g id="backpack-straps" fill="${ink}" stroke="${ink}" stroke-width="12" stroke-linejoin="round">
    <path id="strap-left" d="M 400 832 C 394 880, 390 940, 392 992 L 418 992 C 416 940, 418 882, 426 836 Z"/>
    <!-- strap-right: on the far side, hidden -->
  </g>
  <g id="question-mark">
    <!-- on the left chest, foreshortened onto the chest's front edge and covered by the near arm in profile: hidden -->
  </g>
  <g id="arm-left">
    <!-- rig pivots: shoulder 496 812, wrist 488 962 (near arm, relaxed bend) -->
    ${sleeveShade('arm-left-sleeve', SLEEVE, 'arm-left-sleeve-clip', 'M 420 936 C 470 948, 520 948, 572 934 L 572 1000 L 420 1000 Z', 'M 426 935 C 472 947, 518 947, 566 935')}
    ${glove('arm-left-glove', GLOVE, 'arm-left-glove-clip', ['M 410 998 C 430 992, 446 1004, 446 1020 C 446 1036, 436 1046, 424 1048', 'M 500 1056 C 488 1064, 474 1066, 460 1064'])}
  </g>`;
  const defs = [
    `<path id="casing-shape" d="${CAS}"/>`,
    `<clipPath id="casing-clip"><use xlink:href="#casing-shape"/></clipPath>`,
    `<path id="screen-shape" d="${SCREENS}"/>`,
    `<clipPath id="screen-clip"><use xlink:href="#screen-shape"/></clipPath>`,
    MOUTH_CLIP,
    `<clipPath id="torso-clip"><path d="${TORSO_S}"/></clipPath>`,
    `<clipPath id="arm-left-sleeve-clip"><path d="${SLEEVE}"/></clipPath>`,
    `<clipPath id="arm-left-glove-clip"><path d="${GLOVE}"/></clipPath>`,
    `<clipPath id="shoe-left-clip"><path d="${SHOE}"/></clipPath>`,
    `<clipPath id="shoe-right-clip"><path d="${SHOE_FAR}"/></clipPath>`,
  ];
  return svgDoc('Say What? TV mascot - side view',
    'Turnaround side view (near-profile, facing the viewer\'s left) of the canonical Say What? TV mascot, derived from mascot_front.svg (same canvas, scale and floor line). Shows the casing depth with the left side panel and its four vents, a sliver of screen with the leading eye, the backpack and the near (left) arm. Side names follow the CHARACTER. #face is the master face, projected and clipped to the screen sliver.',
    defs, `  ${body}\n  ${head}`);
}

// =====================================================================================================
// BACK VIEW: straight from behind (the turnaround's fourth figure). The casing's rear is the master
// casing-shape; the antennae are the master's (mirror-symmetric, so only their ids swap sides); the
// trousers and torso are the master's; the arms are the master's with sides swapped; the backpack is
// seen whole; the shoes are seen from the heel.
// =====================================================================================================
function back() {
  const swap = (m) => m.replace(/arm-left/g, '@@L').replace(/arm-right/g, 'arm-left').replace(/@@L/g, 'arm-right');
  // back of the hand: drop the thumb crease (first crease path)
  const dropThumb = (m) => m.replace(/(<g id="arm-(?:left|right)-glove-creases"[^>]*>\s*)<path d="[^"]*"\/>\s*/, '$1');
  const armR = dropThumb(swap(ARM_L)).replace(/rig pivots: shoulder 670 812, wrist 753 1004/, 'rig pivots: shoulder 670 812, wrist 753 1004 (right arm, on the viewer\'s right from behind)');
  const armL = dropThumb(swap(ARM_R)).replace(/rig pivots: shoulder 330 812, wrist 247 1004/, 'rig pivots: shoulder 330 812, wrist 247 1004 (left arm, on the viewer\'s left from behind)');
  const antL = ANT_R.replace(/antenna-right/g, 'antenna-left');  // geometry at x 378: the left antenna seen from behind
  const antR = ANT_L.replace(/antenna-left/g, 'antenna-right');  // geometry at x 622
  const torso = TORSO.replace(/\s*<path id="zipper"[^>]*\/>/, '').replace(/\s*<path id="under-hood-shadow"[^>]*\/>/, '\n        <path id="under-hood-shadow" fill="#F2AE00" d="M 290 846 C 400 856, 600 856, 710 846 L 710 770 L 290 770 Z"/>');
  const LIT = 'M 150 258 L 850 258 L 850 606 C 840 690, 800 716, 688 718 C 580 722, 420 722, 312 720 C 244 720, 204 708, 188 680 L 150 680 Z';
  const SHOE_L = 'M 236 1250 C 240 1214, 270 1194, 312 1192 L 396 1192 C 440 1194, 470 1214, 476 1250 C 480 1276, 480 1300, 480 1320 C 480 1340, 470 1350, 450 1350 L 252 1350 C 232 1350, 222 1340, 222 1320 C 222 1296, 230 1272, 236 1250 Z';
  const SHOE_R = bake(SHOE_L, (x, y) => [1000 - x, y]);
  const soleL = 'M 200 1324 C 300 1334, 420 1334, 500 1326 L 500 1370 L 200 1370 Z';
  const head = `<g id="head">
    <!-- rig pivot (neck): 500 766 -->
    <g id="antennae">
      ${antL}
      ${antR}
    </g>
    <g id="casing">
      <!-- the rear of the casing: the master's casing-shape, unchanged; plain (no rear detail is shown on the final board) -->
      <use id="casing-side" xlink:href="#casing-shape" fill="${C.yellowShade}"/>
      <g id="casing-front-clip" clip-path="url(#casing-clip)">
        <path id="casing-rear" fill="${C.yellow}" d="${LIT}"/>
      </g>
      <path id="casing-gloss" fill="none" stroke="${C.white}" stroke-width="10" stroke-linecap="round" d="M 222 336 C 232 316, 254 304, 284 301"/>
      <use id="casing-outline" xlink:href="#casing-shape" fill="none" stroke="${ink}" stroke-width="24" stroke-linejoin="round"/>
    </g>
    <g id="vents"><!-- on the side panels: not visible from directly behind --></g>
    <g id="screen"><!-- on the front: not visible from behind --></g>
    <g id="face"><!-- on the screen: not visible from behind -->
      <g id="brows"/>
      <g id="eyes"/>
      <g id="mouth"/>
    </g>
  </g>`;
  const body = `
  <!-- draw order, back to front: legs, shoes, body (torso, hood), straps, backpack (now nearest), arms, head -->
  <g id="legs">
    <!-- rig pivot (hips): 500 1056 -->
    ${TROUSERS}
  </g>
  <g id="shoes">
    ${shoe('shoe-left', SHOE_L, soleL, 'M 232 1322 C 320 1331, 400 1331, 470 1324', [])}
    ${shoe('shoe-right', SHOE_R, bake(soleL, (x, y) => [1000 - x, y]), bake('M 232 1322 C 320 1331, 400 1331, 470 1324', (x, y) => [1000 - x, y]), [])}
  </g>
  <g id="body">
    ${torso}
    <g id="hood">
      <!-- the hood seen from behind: a collar band under the casing; the backpack covers the rest -->
      <path id="hood-collar" fill="${C.yellow}" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="M 290 798 C 286 780, 298 766, 320 764 L 680 764 C 702 766, 714 780, 710 798 C 706 818, 690 828, 668 830 C 600 836, 400 836, 332 830 C 310 828, 294 818, 290 798 Z"/>
    </g>
  </g>
  <g id="question-mark"><!-- on the front of the chest: not visible from behind --></g>
  <g id="backpack-straps" fill="${ink}" stroke="${ink}" stroke-width="12" stroke-linejoin="round">
    <path id="strap-left" d="M 366 806 L 360 770 L 392 770 L 396 806 Z"/>
    <path id="strap-right" d="M 634 806 L 640 770 L 608 770 L 604 806 Z"/>
  </g>
  <g id="backpack">
    <path id="backpack-bag" fill="${ink}" stroke="${ink}" stroke-width="20" stroke-linejoin="round" d="M 382 810 C 440 802, 560 802, 618 810 C 640 814, 650 828, 650 850 L 652 972 C 652 992, 640 1002, 618 1002 L 382 1002 C 360 1002, 348 992, 348 972 L 350 850 C 350 828, 360 814, 382 810 Z"/>
    <path id="backpack-rim" fill="none" stroke="${C.whiteShade}" stroke-width="10" stroke-linecap="round" d="M 388 828 C 450 821, 550 821, 612 828"/>
    <path id="backpack-flap-seam" fill="none" stroke="${C.whiteShade}" stroke-width="10" stroke-linecap="round" d="M 368 850 C 368 896, 382 914, 418 916 L 582 916 C 618 914, 632 896, 632 850"/>
    <rect id="backpack-buckle" x="480" y="900" width="40" height="30" rx="8" fill="${C.yellowShade}" stroke="${ink}" stroke-width="10"/>
  </g>
  ${armL}
  ${armR}`;
  const clipDefs = Object.entries(CLIPS).filter(([k]) => k !== 'torso-clip').map(([, v]) => swap(v));
  const defs = [
    `<path id="casing-shape" d="${CASING_D}"/>`,
    `<clipPath id="casing-clip"><use xlink:href="#casing-shape"/></clipPath>`,
    CLIPS['torso-clip'],
    ...clipDefs,
    `<clipPath id="shoe-left-clip"><path d="${SHOE_L}"/></clipPath>`,
    `<clipPath id="shoe-right-clip"><path d="${SHOE_R}"/></clipPath>`,
  ];
  return svgDoc('Say What? TV mascot - back view',
    'Turnaround back view of the canonical Say What? TV mascot, derived from mascot_front.svg (same canvas, scale and floor line). Shows the plain rear of the casing (the master casing silhouette), the antennae, the backpack with its flap and buckle, the hoodie back, the arms (sides swapped: the character\'s right arm is on the viewer\'s right) and the heels of the shoes. The face, screen, vents and question mark are on the far side: their groups are kept, empty, so every view has the same layer structure.',
    defs, `  ${body}\n  ${head}`);
}

const files = { 'mascot_three_quarter.svg': threeQuarter(), 'mascot_side.svg': side(), 'mascot_back.svg': back() };
for (const [name, svg] of Object.entries(files)) { writeFileSync(join(OUT, name), svg); console.log('wrote', join(OUT, name), svg.length); }
