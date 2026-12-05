// Builds the Say What? topic costumes (THUMB-1): one SVG per costume, drawn in the mascot master's units
// (viewBox 0 0 1000 1400), so a costume sits on #head of the master, every pose and (with the head files' own
// transform) every expression head. Run: node brand/say-what/costumes/build/build_costumes.mjs
// The costumes are separate pieces drawn over the mascot; his master, heads and poses are never changed.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..');
const INK = '#0B0B0E';
const W = 20; // the outline, as the antenna tips' (the casing's is 24)
/** An inked line; `extra` overrides the stroke's colour or width (' stroke="#E53935" stroke-width="14"'). */
const line = (d, extra = '') => {
  const stroke = /stroke="([^"]*)"/.exec(extra)?.[1] ?? INK;
  const width = /stroke-width="([^"]*)"/.exec(extra)?.[1] ?? W;
  return `<path fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>`;
};
const shape = (id, fill, d, sw = W) => `<path id="${id}" fill="${fill}" stroke="${INK}" stroke-width="${sw}" stroke-linejoin="round" d="${d}"/>`;
const flat = (id, fill, d) => `<path id="${id}" fill="${fill}" d="${d}"/>`;
const r1 = (n) => Math.round(n * 10) / 10;
const K = 0.5523;
/** An ellipse as four cubic curves (the costumes use paths only). */
const ellipseD = (cx, cy, rx, ry) =>
  `M ${r1(cx - rx)} ${cy} C ${r1(cx - rx)} ${r1(cy - K * ry)}, ${r1(cx - K * rx)} ${r1(cy - ry)}, ${cx} ${r1(cy - ry)} C ${r1(cx + K * rx)} ${r1(cy - ry)}, ${r1(cx + rx)} ${r1(cy - K * ry)}, ${r1(cx + rx)} ${cy} C ${r1(cx + rx)} ${r1(cy + K * ry)}, ${r1(cx + K * rx)} ${r1(cy + ry)}, ${cx} ${r1(cy + ry)} C ${r1(cx - K * rx)} ${r1(cy + ry)}, ${r1(cx - rx)} ${r1(cy + K * ry)}, ${r1(cx - rx)} ${cy} Z`;
/** A fluffy ball (a pom-pom): a circle of small bumps. */
function pom(id, fill, cx, cy, r, bumps = 10) {
  const pts = [];
  for (let i = 0; i < bumps; i++) {
    const a0 = (2 * Math.PI * i) / bumps;
    const a1 = (2 * Math.PI * (i + 1)) / bumps;
    const am = (a0 + a1) / 2;
    const p1 = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
    const c = [cx + r * 1.32 * Math.cos(am), cy + r * 1.32 * Math.sin(am)];
    if (i === 0) pts.push(`M ${r1(cx + r * Math.cos(a0))} ${r1(cy + r * Math.sin(a0))}`);
    pts.push(`Q ${r1(c[0])} ${r1(c[1])} ${r1(p1[0])} ${r1(p1[1])}`);
  }
  return shape(id, fill, `${pts.join(' ')} Z`, 14);
}
/** A path mirrored about the head's centre line (x = 500). */
const mirror = (d) => d.replace(/(-?\d+(?:\.\d+)?)([\s,]+)(-?\d+(?:\.\d+)?)/g, (_, x, sep, y) => `${r1(1000 - Number(x))}${sep}${y}`);

/** Laurel leaves along a curve, alternating sides, pointing up the branch. */
function laurel() {
  const leaves = [];
  const branch = (sign) => {
    // From the casing's side (x 500 ± 330, y 420) over the top to the front (x 500 ± 40, y 268).
    const p = (t) => {
      const a = Math.PI * (0.06 + 0.42 * t);
      return [500 + sign * 330 * Math.cos(a) * (1 - 0.05 * t), 420 - 168 * Math.sin(a) * (1 + 0.1 * t)];
    };
    for (let i = 0; i < 9; i++) {
      const t = i / 8.6;
      const [x, y] = p(t);
      const [x2, y2] = p(Math.min(1, t + 0.04));
      const along = Math.atan2(y2 - y, x2 - x);
      for (const side of [-1, 1]) {
        const ang = along + side * 0.75 * sign;
        const len = 74 - 18 * t;
        const wid = 26 - 6 * t;
        const tx = x + Math.cos(ang) * len;
        const ty = y + Math.sin(ang) * len;
        const nx = -Math.sin(ang) * wid;
        const ny = Math.cos(ang) * wid;
        const mx = (x + tx) / 2;
        const my = (y + ty) / 2;
        const d = `M ${r1(x)} ${r1(y)} Q ${r1(mx + nx)} ${r1(my + ny)} ${r1(tx)} ${r1(ty)} Q ${r1(mx - nx)} ${r1(my - ny)} ${r1(x)} ${r1(y)} Z`;
        const shade = (i + (side > 0 ? 1 : 0)) % 2 === 0;
        leaves.push(`<path fill="${shade ? '#3E9A45' : '#5CBF60'}" stroke="${INK}" stroke-width="12" stroke-linejoin="round" d="${d}"/>`);
      }
    }
    const pts = Array.from({ length: 13 }, (_, k) => p(k / 12));
    return `M ${pts.map(([x, y]) => `${r1(x)} ${r1(y)}`).join(' L ')}`;
  };
  const right = branch(-1);
  const left = branch(1);
  return [
    line(right, ' stroke-width="18"'),
    line(left, ' stroke-width="18"'),
    `<path fill="none" stroke="#7A5A2E" stroke-width="8" stroke-linecap="round" d="${right}"/>`,
    `<path fill="none" stroke="#7A5A2E" stroke-width="8" stroke-linecap="round" d="${left}"/>`,
    ...leaves,
    // The ribbon tie at the front.
    shape('wreath-tie', '#E53935', 'M 470 262 C 482 250, 518 250, 530 262 C 536 276, 524 290, 500 290 C 476 290, 464 276, 470 262 Z', 14),
  ].join('\n    ');
}

const COSTUMES = {
  'detective-fedora': {
    scale: 1.12,
    name: 'detective fedora',
    antennae: 'over',
    tilt: -6,
    body: [
      shape('fedora-brim', '#6A5643', 'M 168 304 C 214 268, 786 268, 832 304 C 850 318, 834 340, 800 334 C 690 316, 310 316, 200 334 C 166 340, 150 318, 168 304 Z'),
      shape('fedora-crown', '#7F6A53', 'M 300 296 C 292 230, 306 178, 352 158 C 400 138, 448 170, 500 168 C 552 170, 600 138, 648 158 C 694 178, 708 230, 700 296 C 580 284, 420 284, 300 296 Z'),
      flat('fedora-crown-shade', '#655240', 'M 312 284 C 306 232, 318 192, 352 172 C 340 206, 338 246, 348 286 Z'),
      shape('fedora-band', INK, 'M 302 258 C 420 244, 580 244, 698 258 L 700 296 C 580 284, 420 284, 300 296 Z', 12),
      line('M 500 172 C 492 196, 492 222, 500 244', ' stroke-width="14"'),
      flat('fedora-band-glint', '#E53935', 'M 640 258 L 676 262 L 676 286 L 640 284 Z'),
    ],
  },
  'explorer-hat': {
    scale: 1.12,
    name: 'explorer hat',
    antennae: 'over',
    tilt: 5,
    body: [
      shape('pith-brim', '#C9AE76', 'M 146 314 C 196 266, 804 266, 854 314 C 866 334, 836 350, 792 342 C 680 326, 320 326, 208 342 C 164 350, 134 334, 146 314 Z'),
      shape('pith-dome', '#DCC592', 'M 272 300 C 262 200, 352 140, 500 140 C 648 140, 738 200, 728 300 C 580 288, 420 288, 272 300 Z'),
      flat('pith-dome-shade', '#C2A66E', 'M 640 160 C 700 190, 730 240, 724 296 C 690 292, 676 292, 664 292 C 672 240, 664 196, 640 160 Z'),
      line('M 500 146 C 500 190, 500 236, 500 286', ' stroke-width="10"'),
      line('M 420 150 C 400 196, 392 240, 394 288', ' stroke-width="10"'),
      line('M 580 150 C 600 196, 608 240, 606 288', ' stroke-width="10"'),
      shape('pith-band', '#6B4A2B', 'M 274 262 C 420 248, 580 248, 726 262 L 728 300 C 580 288, 420 288, 272 300 Z', 12),
      shape('pith-button', '#C2A66E', 'M 474 144 C 474 124, 526 124, 526 144 C 526 152, 474 152, 474 144 Z', 12),
    ],
  },
  'miner-helmet': {
    scale: 1.12,
    name: "miner's helmet with a lamp",
    antennae: 'over',
    tilt: -4,
    body: [
      shape('helmet-dome', '#E53935', 'M 262 300 C 252 196, 348 138, 500 138 C 652 138, 748 196, 738 300 C 580 286, 420 286, 262 300 Z'),
      flat('helmet-dome-shade', '#B9282B', 'M 654 156 C 716 190, 746 240, 736 298 C 712 296, 696 294, 684 294 C 690 236, 680 190, 654 156 Z'),
      shape('helmet-brim', '#C62F31', 'M 214 304 C 300 280, 700 280, 786 304 C 800 316, 786 332, 760 328 C 660 312, 340 312, 240 328 C 214 332, 200 316, 214 304 Z'),
      shape('lamp-mount', '#6E737C', 'M 462 236 L 538 236 L 532 282 L 468 282 Z', 14),
      shape('lamp-housing', '#8A9099', 'M 448 196 C 448 150, 552 150, 552 196 C 552 242, 448 242, 448 196 Z'),
      shape('lamp-lens', '#FFF6C8', 'M 466 196 C 466 170, 534 170, 534 196 C 534 222, 466 222, 466 196 Z', 12),
      flat('lamp-glint', '#FFFFFF', 'M 478 186 C 482 177, 496 175, 500 180 C 496 188, 484 191, 478 186 Z'),
      `<g id="lamp-rays">${line('M 500 130 L 500 100', ' stroke="#FFD700" stroke-width="16"')}${line('M 462 140 L 446 114', ' stroke="#FFD700" stroke-width="16"')}${line('M 538 140 L 554 114', ' stroke="#FFD700" stroke-width="16"')}</g>`,
    ],
  },
  'laurel-wreath': {
    scale: 1.06,
    name: 'Roman laurel wreath',
    antennae: 'over',
    tilt: 0,
    body: [laurel()],
  },
  'top-hat': {
    scale: 1.12,
    name: 'top hat',
    antennae: 'over',
    tilt: 8,
    body: [
      shape('tophat-crown', '#26262E', 'M 398 292 L 410 96 C 410 80, 590 80, 590 96 L 602 292 C 540 286, 460 286, 398 292 Z'),
      flat('tophat-crown-glint', '#45454F', 'M 424 110 L 452 108 L 444 280 L 414 282 Z'),
      shape('tophat-top', '#33333C', 'M 410 96 C 410 74, 590 74, 590 96 C 590 112, 410 112, 410 96 Z', 14),
      shape('tophat-band', '#E53935', 'M 404 236 C 470 228, 530 228, 596 236 L 600 272 C 532 264, 468 264, 400 272 Z', 12),
      shape('tophat-brim', '#26262E', 'M 300 300 C 340 274, 660 274, 700 300 C 712 312, 694 324, 668 320 C 590 306, 410 306, 332 320 C 306 324, 288 312, 300 300 Z'),
    ],
  },
  'captain-cap': {
    scale: 1.12,
    name: "captain's cap",
    antennae: 'over',
    tilt: -5,
    body: [
      shape('cap-crown', '#FFFFFF', 'M 250 286 C 236 222, 300 168, 500 164 C 700 168, 764 222, 750 286 C 600 272, 400 272, 250 286 Z'),
      flat('cap-crown-shade', '#D4DEE8', 'M 262 270 C 260 230, 300 200, 380 186 C 330 210, 314 238, 318 268 Z'),
      shape('cap-band', INK, 'M 268 248 C 420 236, 580 236, 732 248 L 736 292 C 580 280, 420 280, 264 292 Z', 12),
      line('M 300 258 C 420 248, 580 248, 700 258', ' stroke="#FFD700" stroke-width="10"'),
      shape('cap-visor', '#1E1E26', 'M 286 290 C 380 280, 620 280, 714 290 C 700 330, 620 346, 500 346 C 380 346, 300 330, 286 290 Z'),
      flat('cap-visor-glint', '#4A4A56', 'M 360 300 C 420 296, 470 296, 520 298 C 470 306, 420 310, 372 312 Z'),
      shape('cap-badge', '#FFD700', 'M 500 186 C 530 186, 550 206, 550 230 C 550 254, 530 268, 500 268 C 470 268, 450 254, 450 230 C 450 206, 470 186, 500 186 Z', 12),
      line('M 500 204 L 500 252 M 482 216 L 518 216 M 476 238 C 484 254, 516 254, 524 238', ' stroke-width="9"'),
    ],
  },
  'hard-hat': {
    scale: 1.12,
    name: 'hard hat',
    antennae: 'over',
    tilt: 4,
    body: [
      shape('hardhat-dome', '#FF9A1F', 'M 266 300 C 256 196, 350 136, 500 136 C 650 136, 744 196, 734 300 C 580 288, 420 288, 266 300 Z'),
      flat('hardhat-dome-shade', '#E07A00', 'M 656 154 C 716 186, 744 238, 732 298 C 710 296, 694 294, 682 294 C 688 236, 680 190, 656 154 Z'),
      shape('hardhat-ridge', '#FFB34D', 'M 470 140 C 470 132, 530 132, 530 140 L 536 290 C 512 288, 488 288, 464 290 Z', 14),
      shape('hardhat-brim', '#F28A0F', 'M 196 304 C 300 284, 700 284, 804 304 C 818 318, 800 334, 770 330 C 660 314, 340 314, 230 330 C 200 334, 182 318, 196 304 Z'),
    ],
  },
  'lab-goggles': {
    name: 'lab goggles',
    antennae: 'under',
    tilt: 0,
    body: [
      shape('goggles-strap', '#3A3A46', 'M 186 270 C 330 256, 670 256, 814 270 L 816 312 C 670 298, 330 298, 184 312 Z', 14),
      shape('goggles-bridge', '#3A3A46', 'M 448 270 L 552 270 L 552 304 L 448 304 Z', 14),
      shape('goggles-frame-right', '#26262E', 'M 316 286 C 316 238, 356 222, 396 222 C 436 222, 476 238, 476 286 C 476 334, 436 346, 396 346 C 356 346, 316 334, 316 286 Z'),
      shape('goggles-frame-left', '#26262E', 'M 524 286 C 524 238, 564 222, 604 222 C 644 222, 684 238, 684 286 C 684 334, 644 346, 604 346 C 564 346, 524 334, 524 286 Z'),
      shape('goggles-lens-right', '#BFE6F7', 'M 340 286 C 340 254, 366 244, 396 244 C 426 244, 452 254, 452 286 C 452 318, 426 324, 396 324 C 366 324, 340 318, 340 286 Z', 10),
      shape('goggles-lens-left', '#BFE6F7', 'M 548 286 C 548 254, 574 244, 604 244 C 634 244, 660 254, 660 286 C 660 318, 634 324, 604 324 C 574 324, 548 318, 548 286 Z', 10),
      flat('goggles-glint-right', '#FFFFFF', 'M 360 272 C 366 258, 388 254, 398 258 C 386 266, 372 276, 364 286 Z'),
      flat('goggles-glint-left', '#FFFFFF', 'M 568 272 C 574 258, 596 254, 606 258 C 594 266, 580 276, 572 286 Z'),
    ],
  },

  // ── COSTUME-2: the library grows (modern and historic). `front` is drawn over the antennae (a visor, a bill). ──
  'baseball-cap': {
    scale: 1.08,
    name: 'baseball cap',
    antennae: 'over',
    tilt: -4,
    body: [
      shape('cap-crown', '#2D6CDF', 'M 262 300 C 250 200, 340 142, 500 142 C 660 142, 750 200, 738 300 C 580 290, 420 290, 262 300 Z'),
      flat('cap-crown-shade', '#1F55B8', 'M 650 160 C 712 192, 744 240, 736 298 C 712 296, 696 294, 684 294 C 690 238, 680 194, 650 160 Z'),
      flat('cap-crown-glint', '#5B8EF0', 'M 322 226 C 338 194, 372 168, 420 156 C 392 180, 372 206, 356 238 Z'),
      line('M 496 150 C 466 200, 440 250, 426 290', ' stroke-width="10"'),
      line('M 504 150 C 534 200, 560 250, 574 290', ' stroke-width="10"'),
      shape('cap-button', '#1F55B8', ellipseD(500, 146, 28, 14), 12),
    ],
    front: [
      shape('cap-bill', '#2458C2', 'M 250 290 C 320 272, 680 272, 750 290 C 770 300, 760 324, 728 332 C 640 346, 360 346, 272 332 C 240 324, 230 300, 250 290 Z'),
      flat('cap-bill-glint', '#5B8EF0', 'M 318 292 C 420 280, 580 280, 682 290 C 580 292, 420 294, 324 302 Z'),
    ],
  },
  beanie: {
    name: 'knitted beanie with a pom-pom',
    antennae: 'over',
    tilt: 4,
    body: [
      pom('beanie-pom', '#FFFFFF', 500, 112, 44),
      shape('beanie-dome', '#E53935', 'M 236 300 C 226 190, 330 132, 500 132 C 670 132, 774 190, 764 300 Z'),
      flat('beanie-dome-shade', '#B9282B', 'M 664 152 C 730 188, 768 240, 762 296 C 738 296, 722 296, 706 296 C 708 236, 694 190, 664 152 Z'),
      line('M 400 146 C 380 196, 370 246, 368 292', ' stroke="#9E2124" stroke-width="9"'),
      line('M 500 136 C 500 190, 500 244, 500 292', ' stroke="#9E2124" stroke-width="9"'),
      line('M 600 146 C 620 196, 630 246, 632 292', ' stroke="#9E2124" stroke-width="9"'),
      shape('beanie-cuff', '#FFFFFF', 'M 212 262 C 360 240, 640 240, 788 262 C 798 290, 794 314, 782 332 C 640 312, 360 312, 218 332 C 206 314, 202 290, 212 262 Z'),
      line('M 260 262 L 262 326 M 310 256 L 311 320 M 360 252 L 360 316 M 410 249 L 410 314 M 460 248 L 460 312 M 510 248 L 510 312 M 560 249 L 560 313 M 610 251 L 610 315 M 660 254 L 659 318 M 710 258 L 708 322 M 750 262 L 748 326', ' stroke="#C9D3DE" stroke-width="9"'),
      line('M 222 290 C 360 270, 640 270, 778 290', ' stroke="#E53935" stroke-width="14"'),
    ],
  },
  headset: {
    name: 'headset with a microphone',
    antennae: 'over',
    tilt: 0,
    body: [
      shape('headset-band', '#3A3A46', 'M 168 430 C 160 300, 250 214, 500 212 C 750 214, 840 300, 832 430 L 796 430 C 800 320, 732 250, 500 248 C 268 250, 200 320, 204 430 Z'),
      line('M 214 360 C 240 290, 330 238, 500 234 C 670 238, 760 290, 786 360', ' stroke="#6A6A78" stroke-width="8"'),
      line('M 190 540 C 198 620, 232 680, 286 702', ' stroke-width="30"'),
      line('M 190 540 C 198 620, 232 680, 286 702', ' stroke="#3A3A46" stroke-width="12"'),
      shape('headset-mic', '#26262E', ellipseD(296, 704, 30, 22), 14),
      shape('headset-cup-right', '#26262E', ellipseD(176, 476, 50, 86)),
      shape('headset-cup-right-ring', '#E53935', ellipseD(170, 476, 26, 50), 12),
      shape('headset-cup-left', '#26262E', ellipseD(824, 476, 50, 86)),
      shape('headset-cup-left-ring', '#E53935', ellipseD(830, 476, 26, 50), 12),
      flat('headset-glint', '#6A6A78', 'M 146 430 C 150 412, 160 400, 172 394 C 164 412, 160 430, 158 450 Z'),
    ],
  },
  'vr-headset': {
    scale: 1.12,
    name: 'VR headset pushed up on the forehead',
    antennae: 'under',
    tilt: -3,
    body: [
      shape('vr-strap', '#3A3A46', 'M 192 282 C 330 262, 670 262, 808 282 L 810 318 C 670 300, 330 300, 190 318 Z', 14),
      shape('vr-body', '#F4F4F7', 'M 340 198 L 660 198 C 690 198, 708 216, 708 246 L 708 270 C 708 300, 690 314, 660 314 L 340 314 C 310 314, 292 300, 292 270 L 292 246 C 292 216, 310 198, 340 198 Z'),
      flat('vr-body-shade', '#D4DAE2', 'M 296 282 C 300 302, 316 312, 340 312 L 660 312 C 684 312, 700 302, 704 282 C 600 292, 400 292, 296 282 Z'),
      shape('vr-panel', '#26262E', 'M 356 218 L 644 218 C 664 218, 678 230, 678 250 L 678 262 C 678 282, 664 292, 644 292 L 356 292 C 336 292, 322 282, 322 262 L 322 250 C 322 230, 336 218, 356 218 Z', 12),
      flat('vr-panel-glint', '#56657E', 'M 352 232 L 470 232 L 436 278 L 344 278 C 338 268, 338 240, 352 232 Z'),
      line('M 560 270 L 640 270', ' stroke="#4FC3F7" stroke-width="10"'),
    ],
  },
  sunglasses: {
    name: 'sunglasses pushed up on the head',
    antennae: 'under',
    tilt: -3,
    body: [
      line('M 300 250 L 196 240', ' stroke-width="22"'),
      line('M 700 250 L 804 240', ' stroke-width="22"'),
      shape('shades-lens-right', '#1E1E26', 'M 294 238 L 486 238 C 490 280, 478 318, 448 326 L 340 326 C 308 318, 296 284, 294 238 Z'),
      shape('shades-lens-left', '#1E1E26', 'M 514 238 L 706 238 C 704 284, 692 318, 660 326 L 552 326 C 522 318, 510 280, 514 238 Z'),
      line('M 484 248 C 494 238, 506 238, 516 248', ' stroke-width="16"'),
      flat('shades-glint-right', '#FFFFFF', 'M 330 252 L 362 252 L 318 300 L 312 280 Z'),
      flat('shades-glint-right-2', '#FFFFFF', 'M 382 252 L 398 252 L 350 310 L 338 310 Z'),
      flat('shades-glint-left', '#FFFFFF', 'M 550 252 L 582 252 L 538 300 L 532 280 Z'),
      flat('shades-glint-left-2', '#FFFFFF', 'M 602 252 L 618 252 L 570 310 L 558 310 Z'),
    ],
  },
  'graduation-cap': {
    name: 'graduation cap',
    antennae: 'over',
    tilt: -5,
    body: [
      shape('grad-skull', '#26262E', 'M 316 300 C 314 262, 330 232, 362 224 L 638 224 C 670 232, 686 262, 684 300 C 600 290, 400 290, 316 300 Z'),
      shape('grad-board-edge', '#15151B', 'M 166 190 L 500 252 L 834 190 L 834 212 L 500 274 L 166 212 Z', 16),
      shape('grad-board', '#33333C', 'M 166 190 L 500 128 L 834 190 L 500 252 Z'),
      flat('grad-board-glint', '#4A4A56', 'M 214 190 L 500 136 L 524 141 L 240 195 Z'),
      line('M 500 190 C 610 194, 730 200, 806 214 C 816 240, 816 280, 810 304', ' stroke-width="22"'),
      line('M 500 190 C 610 194, 730 200, 806 214 C 816 240, 816 280, 810 304', ' stroke="#E53935" stroke-width="10"'),
      shape('grad-button', '#E53935', ellipseD(500, 190, 20, 12), 12),
      shape('grad-tassel', '#E53935', 'M 794 296 L 826 296 L 840 384 L 780 384 Z', 14),
      line('M 796 330 L 790 376 M 810 330 L 810 376 M 824 330 L 830 376', ' stroke="#9E2124" stroke-width="6"'),
    ],
  },
  'party-hat': {
    scale: 1.3,
    name: 'party hat',
    antennae: 'under',
    tilt: 12,
    body: [
      shape('party-cone', '#29B6F6', 'M 418 296 L 500 112 L 582 296 C 552 304, 448 304, 418 296 Z'),
      flat('party-cone-shade', '#0288D1', 'M 500 112 L 582 296 C 566 300, 548 302, 530 302 Z'),
      flat('party-dot-1', '#FFFFFF', ellipseD(470, 256, 14, 12)),
      flat('party-dot-2', '#FFFFFF', ellipseD(528, 214, 12, 11)),
      flat('party-dot-3', '#FFFFFF', ellipseD(486, 182, 11, 10)),
      flat('party-dot-4', '#FFFFFF', ellipseD(512, 146, 8, 7)),
      flat('party-dot-5', '#FFFFFF', ellipseD(552, 266, 11, 10)),
      shape('party-trim', '#FFFFFF', 'M 400 290 L 420 272 L 440 292 L 460 274 L 480 294 L 500 274 L 520 294 L 540 274 L 560 294 L 580 272 L 600 290 L 598 310 C 560 320, 440 320, 402 310 Z', 14),
      pom('party-pom', '#E53935', 500, 108, 22, 8),
    ],
  },
  'police-cap': {
    scale: 1.1,
    name: 'peaked police-style cap (no insignia)',
    antennae: 'over',
    tilt: -4,
    body: [
      shape('police-crown', '#24324F', 'M 240 280 C 226 214, 296 158, 500 154 C 704 158, 774 214, 760 280 C 600 266, 400 266, 240 280 Z'),
      flat('police-crown-glint', '#3A4C72', 'M 262 262 C 262 224, 302 196, 382 180 C 334 206, 318 234, 322 262 Z'),
      shape('police-band', '#0B0B0E', 'M 270 246 C 420 234, 580 234, 730 246 L 734 296 C 580 284, 420 284, 266 296 Z', 12),
      line('M 290 256 C 420 246, 580 246, 710 256', ' stroke="#C7CCD6" stroke-width="8"'),
      shape('police-badge', '#D7DCE4', 'M 500 176 C 528 186, 546 186, 556 182 C 558 222, 546 252, 500 272 C 454 252, 442 222, 444 182 C 454 186, 472 186, 500 176 Z', 12),
      flat('police-badge-inner', '#AEB6C2', 'M 500 200 C 516 206, 526 206, 532 204 C 532 228, 524 244, 500 256 C 476 244, 468 228, 468 204 C 474 206, 484 206, 500 200 Z'),
    ],
    front: [
      shape('police-visor', '#121218', 'M 280 292 C 380 282, 620 282, 720 292 C 706 322, 626 338, 500 338 C 374 338, 294 322, 280 292 Z'),
      flat('police-visor-glint', '#3D3D4A', 'M 350 300 C 420 296, 470 296, 520 298 C 470 306, 420 310, 362 312 Z'),
    ],
  },
  'firefighter-helmet': {
    scale: 1.06,
    name: "firefighter's helmet (no insignia)",
    antennae: 'over',
    tilt: 4,
    body: [
      shape('fire-brim', '#B71C1C', 'M 150 318 C 190 262, 810 262, 850 318 C 862 340, 836 352, 800 344 C 690 322, 310 322, 200 344 C 164 352, 138 340, 150 318 Z'),
      shape('fire-dome', '#E53935', 'M 268 300 C 258 190, 352 128, 500 128 C 648 128, 742 190, 732 300 C 580 288, 420 288, 268 300 Z'),
      flat('fire-dome-shade', '#B9282B', 'M 652 148 C 714 182, 744 236, 730 298 C 708 296, 694 294, 682 294 C 688 236, 678 188, 652 148 Z'),
      line('M 380 150 C 350 200, 336 250, 334 294', ' stroke="#9E2124" stroke-width="10"'),
      line('M 620 150 C 650 200, 664 250, 666 294', ' stroke="#9E2124" stroke-width="10"'),
      shape('fire-comb', '#C7CCD6', 'M 476 128 C 476 112, 524 112, 524 128 L 528 290 C 510 288, 490 288, 472 290 Z', 14),
      shape('fire-shield', '#1E1E26', 'M 426 156 C 458 140, 542 140, 574 156 L 580 266 C 552 282, 448 282, 420 266 Z'),
      line('M 444 170 C 470 160, 530 160, 556 170 L 560 256 C 536 266, 464 266, 440 256 Z', ' stroke="#F2AE00" stroke-width="8"'),
    ],
  },
  'astronaut-helmet': {
    name: "astronaut's helmet",
    antennae: 'under',
    tilt: 0,
    body: [
      shape('astro-collar', '#E9EDF2', 'M 196 790 C 300 860, 700 860, 804 790 L 826 862 C 700 944, 300 944, 174 862 Z'),
      flat('astro-collar-shade', '#C3CCD6', 'M 182 850 C 300 924, 700 924, 818 850 L 826 862 C 700 944, 300 944, 174 862 Z'),
      shape('astro-light-red', '#E53935', ellipseD(300, 868, 16, 12), 10),
      shape('astro-light-blue', '#1E88E5', ellipseD(700, 868, 16, 12), 10),
      line(ellipseD(500, 446, 396, 412), ' stroke-width="34"'),
      line(ellipseD(500, 446, 396, 412), ' stroke="#DDE7F0" stroke-width="14"'),
      flat('astro-glint', '#FFFFFF', 'M 196 320 C 214 216, 284 134, 392 98 C 318 152, 262 226, 238 326 Z'),
      flat('astro-glint-2', '#FFFFFF', 'M 832 500 C 838 560, 830 620, 806 676 C 812 620, 816 560, 816 500 Z'),
    ],
  },
  'aviator-cap': {
    name: "1920s aviator's leather cap with goggles",
    antennae: 'over',
    tilt: 0,
    body: [
      shape('aviator-flap-right', '#7A4E2D', 'M 198 284 C 178 364, 174 462, 188 540 C 198 566, 250 570, 266 546 C 280 470, 282 380, 278 302 Z'),
      // The screen sits right of the casing's middle (x 291-771 in a casing of 181-819): the flap on his left is narrower.
      shape('aviator-flap-left', '#7A4E2D', 'M 786 284 C 830 364, 840 462, 828 540 C 818 566, 790 570, 782 546 C 780 470, 780 380, 782 302 Z'),
      shape('aviator-dome', '#8B5A33', 'M 222 310 C 210 196, 330 130, 500 130 C 670 130, 790 196, 778 310 C 600 290, 400 290, 222 310 Z'),
      flat('aviator-dome-shade', '#6E4426', 'M 664 150 C 740 190, 784 244, 776 306 C 750 302, 732 300, 716 298 C 718 238, 702 190, 664 150 Z'),
      line('M 500 134 C 500 190, 500 240, 500 290', ' stroke="#5C3A20" stroke-width="9"'),
      shape('aviator-trim', '#F3E3C3', 'M 212 298 C 400 274, 600 274, 788 298 L 786 330 C 600 306, 400 306, 214 330 Z', 14),
      shape('aviator-goggle-strap', '#4A3020', 'M 232 232 C 400 214, 600 214, 768 232 L 770 262 C 600 246, 400 246, 230 262 Z', 12),
      shape('aviator-goggle-right', '#C8962E', ellipseD(410, 234, 64, 56)),
      shape('aviator-goggle-left', '#C8962E', ellipseD(590, 234, 64, 56)),
      shape('aviator-lens-right', '#9ED8C8', ellipseD(410, 234, 40, 34), 10),
      shape('aviator-lens-left', '#9ED8C8', ellipseD(590, 234, 40, 34), 10),
      flat('aviator-glint-right', '#FFFFFF', 'M 384 226 C 388 212, 404 206, 416 208 C 404 216, 394 228, 390 240 Z'),
      flat('aviator-glint-left', '#FFFFFF', 'M 564 226 C 568 212, 584 206, 596 208 C 584 216, 574 228, 570 240 Z'),
      line('M 474 232 C 488 222, 512 222, 526 232', ' stroke-width="14"'),
    ],
  },
  'chef-toque': {
    name: "chef's toque",
    antennae: 'over',
    tilt: -3,
    body: [
      shape('toque-puff', '#FFFFFF', 'M 330 226 C 262 214, 244 146, 288 110 C 298 58, 368 38, 410 62 C 440 22, 524 18, 552 56 C 594 26, 672 40, 682 96 C 742 118, 742 204, 670 222 Z'),
      flat('toque-puff-shade', '#E3E9F0', 'M 682 100 C 726 124, 732 190, 672 214 C 690 180, 694 140, 682 100 Z'),
      line('M 410 66 C 398 100, 402 132, 420 156', ' stroke-width="10"'),
      line('M 552 60 C 562 94, 558 126, 540 150', ' stroke-width="10"'),
      shape('toque-band', '#FFFFFF', 'M 320 300 L 330 212 C 420 204, 580 204, 670 212 L 680 300 C 580 292, 420 292, 320 300 Z'),
      flat('toque-band-shade', '#DCE3EA', 'M 624 208 L 670 212 L 678 296 C 662 295, 646 294, 630 293 Z'),
      line('M 380 214 L 376 292 M 440 210 L 438 290 M 500 208 L 500 290 M 560 210 L 562 290 M 620 214 L 624 292', ' stroke="#B8C2CE" stroke-width="8"'),
    ],
  },
  'surgeon-cap': {
    name: "surgeon's cap, the mask hanging from one ear",
    antennae: 'over',
    tilt: 3,
    body: [
      line('M 812 372 C 852 400, 862 462, 840 512', ' stroke-width="18"'),
      line('M 812 372 C 852 400, 862 462, 840 512', ' stroke="#FFFFFF" stroke-width="7"'),
      shape('surgeon-mask', '#BFE6F7', 'M 796 478 L 884 504 L 874 610 L 786 584 Z'),
      line('M 800 512 L 878 534 M 796 546 L 874 568', ' stroke="#7FB8D0" stroke-width="8"'),
      shape('surgeon-tie-1', '#26A69A', 'M 766 270 C 806 246, 840 258, 854 288 C 830 290, 806 288, 776 298 Z', 14),
      shape('surgeon-tie-2', '#26A69A', 'M 770 292 C 810 302, 836 328, 838 360 C 816 344, 794 330, 766 318 Z', 14),
      shape('surgeon-cap', '#26A69A', 'M 230 306 C 218 196, 330 140, 500 140 C 670 140, 782 196, 770 306 C 600 292, 400 292, 230 306 Z'),
      flat('surgeon-cap-shade', '#1C7F76', 'M 664 160 C 734 196, 774 248, 768 302 C 744 300, 728 298, 712 297 C 714 240, 700 194, 664 160 Z'),
      flat('surgeon-cap-glint', '#6FD3C8', 'M 290 240 C 306 206, 344 176, 400 160 C 362 188, 340 214, 326 246 Z'),
      shape('surgeon-cap-edge', '#2BB7A9', 'M 222 282 C 400 262, 600 262, 778 282 L 776 314 C 600 296, 400 296, 224 314 Z', 14),
    ],
  },
  'reporter-fedora': {
    scale: 1.1,
    name: "news reporter's fedora with a press card",
    antennae: 'over',
    tilt: 6,
    body: [
      shape('reporter-brim', '#7D8794', 'M 172 300 C 220 264, 780 264, 828 300 C 846 314, 830 336, 796 330 C 686 312, 314 312, 204 330 C 170 336, 154 314, 172 300 Z'),
      shape('reporter-crown', '#959FAB', 'M 304 292 C 296 226, 310 174, 356 154 C 404 134, 452 166, 500 164 C 548 166, 596 134, 644 154 C 690 174, 704 226, 696 292 C 576 280, 424 280, 304 292 Z'),
      flat('reporter-crown-shade', '#7D8794', 'M 316 280 C 310 232, 322 192, 356 172 C 344 206, 342 246, 352 282 Z'),
      line('M 500 168 C 492 192, 492 218, 500 240', ' stroke-width="14"'),
      shape('reporter-band', '#26262E', 'M 306 254 C 424 240, 576 240, 694 254 L 696 292 C 576 280, 424 280, 304 292 Z', 12),
      shape('reporter-card', '#FFFFFF', 'M 598 168 L 680 180 L 670 264 L 588 252 Z', 12),
      flat('reporter-card-band', '#E53935', 'M 598 170 L 678 182 L 675 204 L 595 192 Z'),
      line('M 604 218 L 660 226 M 602 240 L 640 245', ' stroke-width="9"'),
    ],
  },
  'hazmat-hood': {
    name: 'hazmat suit hood',
    antennae: 'over',
    tilt: 0,
    body: [
      `<path id="hazmat-hood" fill="#D4E157" fill-rule="evenodd" stroke="${INK}" stroke-width="${W}" stroke-linejoin="round" d="M 150 520 C 140 360, 170 196, 300 140 C 380 104, 620 104, 700 140 C 830 196, 860 360, 850 520 C 846 620, 830 720, 800 790 L 200 790 C 170 720, 154 620, 150 520 Z M 342 300 L 720 300 C 754 300, 780 326, 780 360 L 780 654 C 780 688, 754 714, 720 714 L 342 714 C 308 714, 282 688, 282 654 L 282 360 C 282 326, 308 300, 342 300 Z"/>`,
      flat('hazmat-hood-shade', '#AFB42B', 'M 700 144 C 820 200, 856 360, 848 520 C 844 620, 830 720, 800 788 L 780 788 L 780 360 C 780 326, 754 300, 720 300 L 712 300 C 740 240, 736 186, 700 144 Z'),
      flat('hazmat-hood-glint', '#ECF5A0', 'M 196 330 C 210 242, 250 186, 312 156 C 266 200, 240 256, 232 330 Z'),
      line('M 342 300 L 720 300 C 754 300, 780 326, 780 360 L 780 654 C 780 688, 754 714, 720 714 L 342 714 C 308 714, 282 688, 282 654 L 282 360 C 282 326, 308 300, 342 300 Z', ' stroke-width="26"'),
      shape('hazmat-filter-right', '#6E737C', ellipseD(214, 640, 42, 54)),
      flat('hazmat-filter-right-inner', '#4A4F57', ellipseD(214, 640, 22, 30)),
      shape('hazmat-filter-left', '#6E737C', ellipseD(786, 640, 42, 54)),
      flat('hazmat-filter-left-inner', '#4A4F57', ellipseD(786, 640, 22, 30)),
    ],
  },
  'scuba-mask': {
    name: 'scuba mask and snorkel pushed up on the forehead',
    antennae: 'under',
    tilt: -3,
    body: [
      shape('scuba-strap', '#26262E', 'M 186 276 C 330 258, 670 258, 814 276 L 816 312 C 670 296, 330 296, 184 312 Z', 14),
      shape('scuba-snorkel', '#FF7043', 'M 800 600 C 812 500, 812 300, 806 140 C 804 110, 840 104, 842 136 C 848 300, 848 500, 836 606 Z'),
      shape('scuba-mouthpiece', '#26262E', ellipseD(818, 612, 30, 18), 14),
      shape('scuba-clip', '#26262E', 'M 796 282 L 852 282 L 852 314 L 796 314 Z', 12),
      shape('scuba-skirt', '#1E1E26', 'M 300 232 C 300 198, 340 188, 400 188 L 600 188 C 660 188, 700 198, 700 232 L 700 290 C 700 318, 666 330, 600 330 L 562 330 C 542 330, 526 314, 500 314 C 474 314, 458 330, 438 330 L 400 330 C 334 330, 300 318, 300 290 Z'),
      shape('scuba-lens', '#8FDDF0', 'M 326 238 C 326 216, 350 210, 400 210 L 600 210 C 650 210, 674 216, 674 238 L 674 280 C 674 300, 652 306, 600 306 L 566 306 C 548 306, 530 292, 500 292 C 470 292, 452 306, 434 306 L 400 306 C 348 306, 326 300, 326 280 Z', 12),
      flat('scuba-glint', '#FFFFFF', 'M 350 266 L 392 220 L 420 220 L 362 286 Z'),
      flat('scuba-glint-2', '#FFFFFF', 'M 560 266 L 602 220 L 616 220 L 568 276 Z'),
    ],
  },
  'welding-mask': {
    name: 'welding mask flipped up',
    antennae: 'over',
    tilt: 0,
    body: [
      shape('welding-pivot-right', '#6E737C', ellipseD(214, 306, 34, 34), 14),
      shape('welding-pivot-left', '#6E737C', ellipseD(786, 306, 34, 34), 14),
      shape('welding-shell', '#3E4652', 'M 220 302 C 204 190, 300 74, 500 70 C 700 74, 796 190, 780 302 C 640 272, 360 272, 220 302 Z'),
      flat('welding-shell-shade', '#2C333D', 'M 660 96 C 752 140, 794 214, 778 300 C 750 294, 726 290, 704 288 C 720 220, 704 148, 660 96 Z'),
      flat('welding-shell-glint', '#5C6676', 'M 270 232 C 290 168, 340 120, 410 96 C 360 138, 330 182, 312 236 Z'),
      line('M 236 292 C 380 266, 620 266, 764 292', ' stroke="#6E737C" stroke-width="10"'),
      shape('welding-window', '#1E1E26', 'M 420 118 L 580 118 C 594 118, 602 126, 602 140 L 602 184 C 602 198, 594 206, 580 206 L 420 206 C 406 206, 398 198, 398 184 L 398 140 C 398 126, 406 118, 420 118 Z'),
      flat('welding-glass', '#1B4D3E', 'M 424 134 L 576 134 L 576 190 L 424 190 Z'),
      flat('welding-glass-glint', '#4E8C74', 'M 436 180 L 470 140 L 490 140 L 456 180 Z'),
    ],
  },
  'viking-helmet': {
    scale: 1.04,
    name: 'horned Viking-style helmet',
    antennae: 'over',
    tilt: -4,
    body: [
      shape('viking-horn-right', '#F5EBD7', 'M 298 246 C 232 248, 172 206, 156 116 C 150 80, 178 72, 190 100 C 210 152, 252 178, 316 182 Z'),
      shape('viking-horn-left', '#F5EBD7', mirror('M 298 246 C 232 248, 172 206, 156 116 C 150 80, 178 72, 190 100 C 210 152, 252 178, 316 182 Z')),
      line('M 236 204 C 246 190, 250 176, 250 162 M 186 168 C 200 158, 206 144, 206 130', ' stroke="#C9B58E" stroke-width="10"'),
      line(mirror('M 236 204 C 246 190, 250 176, 250 162 M 186 168 C 200 158, 206 144, 206 130'), ' stroke="#C9B58E" stroke-width="10"'),
      shape('viking-dome', '#A7B1BC', 'M 262 300 C 252 196, 348 132, 500 132 C 652 132, 748 196, 738 300 C 580 288, 420 288, 262 300 Z'),
      flat('viking-dome-shade', '#86909B', 'M 654 150 C 716 186, 748 238, 736 298 C 712 296, 696 294, 684 294 C 690 236, 680 190, 654 150 Z'),
      flat('viking-dome-glint', '#D3DAE2', 'M 300 232 C 316 196, 350 168, 400 152 C 368 178, 346 206, 334 240 Z'),
      shape('viking-ridge', '#B87333', 'M 478 136 L 522 136 L 526 262 L 474 262 Z', 14),
      shape('viking-rim', '#B87333', 'M 252 268 C 420 252, 580 252, 748 268 L 750 306 C 580 292, 420 292, 250 306 Z', 14),
      flat('viking-rivet-1', '#7A4A1E', ellipseD(320, 286, 9, 8)),
      flat('viking-rivet-2', '#7A4A1E', ellipseD(410, 280, 9, 8)),
      flat('viking-rivet-3', '#7A4A1E', ellipseD(590, 280, 9, 8)),
      flat('viking-rivet-4', '#7A4A1E', ellipseD(680, 286, 9, 8)),
      shape('viking-nasal', '#A7B1BC', 'M 484 296 L 516 296 L 512 326 C 506 332, 494 332, 488 326 Z', 12),
    ],
  },
  'knight-helmet': {
    name: "knight's helmet, the visor up",
    antennae: 'over',
    tilt: 0,
    body: [
      shape('knight-cheek-right', '#B0BAC5', 'M 250 290 C 214 370, 206 450, 222 530 C 240 548, 270 548, 284 530 C 280 450, 280 370, 286 300 Z'),
      shape('knight-cheek-left', '#B0BAC5', 'M 760 290 C 806 370, 816 450, 806 530 C 798 546, 788 548, 782 530 C 782 450, 782 370, 778 300 Z'),
      shape('knight-dome', '#B0BAC5', 'M 250 310 C 240 190, 340 124, 500 124 C 660 124, 760 190, 750 310 C 590 296, 410 296, 250 310 Z'),
      flat('knight-dome-shade', '#8E99A6', 'M 664 146 C 730 186, 762 244, 748 306 C 724 304, 708 302, 692 300 C 700 238, 690 186, 664 146 Z'),
      shape('knight-visor', '#C9D1DA', 'M 296 254 C 336 196, 436 170, 500 170 C 564 170, 664 196, 704 254 C 640 240, 560 234, 500 234 C 440 234, 360 240, 296 254 Z'),
      line('M 372 216 L 456 204 M 544 204 L 628 216', ' stroke-width="12"'),
      line('M 500 172 L 500 232', ' stroke="#8E99A6" stroke-width="8"'),
      shape('knight-plume', '#E53935', 'M 470 130 C 440 70, 470 26, 530 24 C 600 22, 650 64, 640 128 C 610 104, 580 104, 556 116 C 530 104, 500 110, 470 130 Z', 14),
      flat('knight-plume-shade', '#B9282B', 'M 590 108 C 612 102, 630 108, 640 122 C 646 96, 634 70, 614 56 C 622 80, 614 98, 590 108 Z'),
      shape('knight-plume-socket', '#8E99A6', 'M 520 112 L 580 112 L 576 136 L 524 136 Z', 12),
      shape('knight-rim', '#8E99A6', 'M 244 286 C 420 270, 580 270, 756 286 L 758 318 C 580 302, 420 302, 242 318 Z', 14),
      flat('knight-rivet-1', '#5E6875', ellipseD(330, 298, 9, 8)),
      flat('knight-rivet-2', '#5E6875', ellipseD(500, 292, 9, 8)),
      flat('knight-rivet-3', '#5E6875', ellipseD(670, 298, 9, 8)),
    ],
  },
  crown: {
    scale: 1.22,
    name: 'crown',
    antennae: 'over',
    tilt: -6,
    body: [
      shape('crown-points', '#F5A623', 'M 304 240 L 286 140 L 370 196 L 412 124 L 456 192 L 500 108 L 544 192 L 588 124 L 630 196 L 714 140 L 696 240 C 580 228, 420 228, 304 240 Z'),
      flat('crown-points-shade', '#D4861B', 'M 630 196 L 714 140 L 696 240 C 670 238, 650 236, 630 234 Z'),
      shape('crown-band', '#F5A623', 'M 300 300 L 304 236 C 420 226, 580 226, 696 236 L 700 300 C 580 290, 420 290, 300 300 Z'),
      flat('crown-band-shade', '#D4861B', 'M 640 230 L 696 236 L 700 298 C 680 296, 660 294, 640 293 Z'),
      shape('crown-pearl-1', '#FFFFFF', ellipseD(286, 134, 15, 14), 12),
      shape('crown-pearl-2', '#FFFFFF', ellipseD(412, 118, 15, 14), 12),
      shape('crown-pearl-3', '#FFFFFF', ellipseD(500, 102, 17, 16), 12),
      shape('crown-pearl-4', '#FFFFFF', ellipseD(588, 118, 15, 14), 12),
      shape('crown-pearl-5', '#FFFFFF', ellipseD(714, 134, 15, 14), 12),
      shape('crown-gem-red', '#E53935', ellipseD(500, 264, 26, 20), 12),
      shape('crown-gem-blue', '#1E88E5', ellipseD(394, 266, 18, 16), 12),
      shape('crown-gem-green', '#43A047', ellipseD(606, 266, 18, 16), 12),
    ],
  },
  'pirate-hat': {
    name: "pirate's tricorn hat",
    antennae: 'over',
    tilt: -5,
    body: [
      shape('pirate-hat', '#1E1E26', 'M 150 250 C 190 196, 262 186, 320 214 C 380 146, 620 146, 680 214 C 738 186, 810 196, 850 250 C 818 268, 784 298, 762 322 C 650 300, 560 324, 500 338 C 440 324, 350 300, 238 322 C 216 298, 182 268, 150 250 Z'),
      line('M 176 248 C 214 214, 270 208, 322 232 M 678 232 C 730 208, 786 214, 824 248', ' stroke="#F5A623" stroke-width="12"'),
      flat('pirate-hat-glint', '#3A3A46', 'M 360 210 C 400 178, 450 166, 500 166 C 450 178, 410 196, 382 222 Z'),
      line('M 444 220 L 556 286 M 556 220 L 444 286', ' stroke-width="34"'),
      line('M 444 220 L 556 286 M 556 220 L 444 286', ' stroke="#FFFFFF" stroke-width="16"'),
      shape('pirate-skull', '#FFFFFF', 'M 500 196 C 532 196, 552 218, 552 242 C 552 260, 540 268, 530 272 L 530 286 L 470 286 L 470 272 C 460 268, 448 260, 448 242 C 448 218, 468 196, 500 196 Z', 12),
      flat('pirate-eye-right', INK, ellipseD(482, 240, 11, 12)),
      flat('pirate-eye-left', INK, ellipseD(518, 240, 11, 12)),
      line('M 490 276 L 490 286 M 510 276 L 510 286', ' stroke-width="6"'),
    ],
  },
  'cowboy-hat': {
    name: 'cowboy hat',
    antennae: 'over',
    tilt: 5,
    body: [
      shape('cowboy-brim', '#A8743C', 'M 130 230 C 150 270, 210 292, 300 292 C 400 292, 600 292, 700 292 C 790 292, 850 270, 870 230 C 878 264, 862 310, 812 324 C 700 342, 300 342, 188 324 C 138 310, 122 264, 130 230 Z'),
      flat('cowboy-brim-shade', '#8A5C2C', 'M 188 324 C 300 342, 700 342, 812 324 C 760 318, 700 314, 500 314 C 300 314, 240 318, 188 324 Z'),
      shape('cowboy-crown', '#B98547', 'M 300 290 C 290 210, 310 140, 360 120 C 400 108, 440 140, 500 130 C 560 140, 600 108, 640 120 C 690 140, 710 210, 700 290 C 580 280, 420 280, 300 290 Z'),
      flat('cowboy-crown-shade', '#9C6C36', 'M 640 124 C 684 146, 704 206, 698 288 C 682 287, 666 286, 650 285 C 660 220, 656 164, 640 124 Z'),
      line('M 500 134 C 494 160, 494 190, 500 214', ' stroke-width="12"'),
      shape('cowboy-band', '#5C3A20', 'M 302 252 C 420 240, 580 240, 698 252 L 700 288 C 580 278, 420 278, 300 288 Z', 12),
    ],
  },
  deerstalker: {
    scale: 1.08,
    name: 'deerstalker cap',
    antennae: 'over',
    tilt: -4,
    body: [
      shape('deer-dome', '#C9A46A', 'M 252 300 C 242 196, 338 134, 500 134 C 662 134, 758 196, 748 300 C 580 288, 420 288, 252 300 Z'),
      line('M 274 196 C 400 176, 600 176, 726 196 M 260 246 C 400 228, 600 228, 740 246', ' stroke="#8A6A3A" stroke-width="10"'),
      line('M 380 156 C 362 200, 354 250, 354 290 M 500 136 C 500 190, 500 240, 500 288 M 620 156 C 638 200, 646 250, 646 290', ' stroke="#8A6A3A" stroke-width="10"'),
      line('M 316 180 C 302 220, 296 260, 298 296 M 440 140 C 432 190, 428 240, 428 288 M 560 140 C 568 190, 572 240, 572 288 M 684 180 C 698 220, 704 260, 702 296', ' stroke="#A9864E" stroke-width="6"'),
      shape('deer-flap-right', '#B8935A', 'M 262 262 C 250 214, 276 170, 328 156 L 352 222 C 322 236, 296 252, 262 262 Z', 14),
      shape('deer-flap-left', '#B8935A', mirror('M 262 262 C 250 214, 276 170, 328 156 L 352 222 C 322 236, 296 252, 262 262 Z'), 14),
      shape('deer-bow-right', '#7A5A2E', 'M 496 134 C 462 104, 430 112, 432 138 C 446 150, 474 146, 496 134 Z', 12),
      shape('deer-bow-left', '#7A5A2E', mirror('M 496 134 C 462 104, 430 112, 432 138 C 446 150, 474 146, 496 134 Z'), 12),
      shape('deer-bow-knot', '#7A5A2E', ellipseD(500, 134, 14, 12), 12),
    ],
    front: [
      shape('deer-peak', '#B8935A', 'M 330 292 C 400 282, 600 282, 670 292 C 660 318, 600 332, 500 332 C 400 332, 340 318, 330 292 Z'),
      line('M 360 302 C 440 296, 560 296, 640 302', ' stroke="#8A6A3A" stroke-width="8"'),
    ],
  },
  'banker-visor': {
    name: "banker's green eyeshade visor",
    antennae: 'over',
    tilt: 0,
    body: [shape('visor-band', '#26262E', 'M 210 270 C 400 250, 600 250, 790 270 L 790 298 C 600 280, 400 280, 210 298 Z', 14)],
    front: [
      shape('visor-shade', '#2FA866', 'M 196 278 C 300 236, 700 236, 804 278 C 806 306, 730 336, 500 338 C 270 336, 194 306, 196 278 Z'),
      flat('visor-shade-glint', '#8FE3B0', 'M 262 272 C 380 248, 620 248, 738 272 C 620 262, 380 264, 272 290 Z'),
      flat('visor-shade-dark', '#1F8A50', 'M 214 300 C 300 322, 400 330, 500 332 C 600 330, 700 322, 786 300 C 760 320, 680 334, 500 336 C 320 334, 240 320, 214 300 Z'),
    ],
  },
};

/** THUMB-1's eight (their files are kept byte for byte: they are registered by checksum). */
const THUMB1 = new Set(['detective-fedora', 'explorer-hat', 'miner-helmet', 'laurel-wreath', 'top-hat', 'captain-cap', 'hard-hat', 'lab-goggles']);
const transformOf = (c) => [c.tilt ? `rotate(${c.tilt} 500 290)` : null, c.scale && c.scale !== 1 ? `translate(500 300) scale(${c.scale}) translate(-500 -300)` : null].filter(Boolean).join(' ') || 'translate(0 0)';

for (const [key, c] of Object.entries(COSTUMES)) {
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="0 0 1000 1400" data-costume="${key}" data-antennae="${c.antennae}">
  <title>Say What? topic costume: ${c.name}</title>
  <desc>A topic costume for thumbnails (${THUMB1.has(key) ? 'THUMB-1' : 'COSTUME-2'}), drawn in the mascot master's units so it sits on #head of the master, every pose and every expression head (with the head files' own transform). Thick ink outline, flat fills, one cel shade. data-antennae="${c.antennae}": ${c.antennae === 'over' ? "the code draws the pose's own #antennae again over it, so they come through the hat" : 'the antennae stay where they are, behind it'}.${c.front ? ' #costume-front is drawn over the antennae (a bill or a visor in front of them).' : ''} A separate piece drawn over the mascot: his master, heads and poses are unchanged. Awaiting the owner's approval.</desc>
  <g id="costume" transform="${transformOf(c)}">
    ${c.body.join('\n    ')}
  </g>${c.front ? `\n  <g id="costume-front" transform="${transformOf(c)}">\n    ${c.front.join('\n    ')}\n  </g>` : ''}
</svg>
`;
  writeFileSync(join(OUT, `costume_${key}.svg`), svg);
}
console.log(Object.keys(COSTUMES).length, 'costumes written to', OUT);
