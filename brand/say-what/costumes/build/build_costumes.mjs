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
};

for (const [key, c] of Object.entries(COSTUMES)) {
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="0 0 1000 1400" data-costume="${key}" data-antennae="${c.antennae}">
  <title>Say What? topic costume: ${c.name}</title>
  <desc>A topic costume for thumbnails (THUMB-1), drawn in the mascot master's units so it sits on #head of the master, every pose and every expression head (with the head files' own transform). Thick ink outline, flat fills, one cel shade. data-antennae="${c.antennae}": ${c.antennae === 'over' ? "the code draws the pose's own #antennae again over it, so they come through the hat" : 'the antennae stay where they are, behind it'}. A separate piece drawn over the mascot: his master, heads and poses are unchanged. Awaiting the owner's approval.</desc>
  <g id="costume" transform="${[c.tilt ? `rotate(${c.tilt} 500 290)` : null, c.scale && c.scale !== 1 ? `translate(500 300) scale(${c.scale}) translate(-500 -300)` : null].filter(Boolean).join(' ') || 'translate(0 0)'}">
    ${c.body.join('\n    ')}
  </g>
</svg>
`;
  writeFileSync(join(OUT, `costume_${key}.svg`), svg);
}
console.log(Object.keys(COSTUMES).length, 'costumes written to', OUT);
