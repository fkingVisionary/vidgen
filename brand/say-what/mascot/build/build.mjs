// Say What? TV mascot - CANONICAL MASTER builder (final; refined from attempt B, with attempt A's
// measured proportions, line-weight system, cel-shade recipe and rig pivots grafted in).
//
// Every path below is hand-written path data (absolute M/L/C/Z only). This script does nothing but
// string templating: it assembles the parts into clean SVG 1.1 files and mirrors the character's
// right-side limbs to make the left ones (x -> 1000 - x, baked into absolute coordinates, so the
// output contains no negative-scale transforms).
//
// ONE coordinate space: the head is authored directly in MASTER units (viewBox 0 0 1000 1400,
// centre line x = 500, soles at y = 1360). In mascot_front.svg #head carries no transform; in the six
// heads/head_*.svg files the identical #head markup is placed by ONE shared transform (HEAD_T). The
// inner markup of #head minus #face and prop-* overlays is byte-identical in all seven files (verify.mjs).
//
// node build.mjs   (writes ../mascot_front.svg and ../heads/head_*.svg; OUT=<dir> writes elsewhere)
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MASCOT } from './lib.mjs';

const OUT = process.env.OUT || MASCOT;
mkdirSync(join(OUT, 'heads'), { recursive: true });

// ---------------------------------------------------------------- tokens
export const C = {
  yellow: '#FFD700',      // brand primary yellow: casing, antennae, hoodie
  yellowShade: '#F2AE00', // the ONE cel-shade for yellow (from attempt A)
  white: '#FFFFFF',       // screen, gloves, shoes, glints
  whiteShade: '#D4DEE8',  // the ONE cel-shade for white (from attempt A)
  ink: '#0B0B0E',         // near-black: outlines, facial features, trousers, backpack, straps
  red: '#E53935',         // accent: question mark, tongue
};
// Line-weight system (master units)
export const W = {
  casing: 24,   // TV casing outer contour (the heaviest line)
  figure: 20,   // every other silhouette contour + the screen outline + antenna balls
  inner: 12,    // structural inner lines: side-panel edge, hem line, cuff line, sole line, mouth rim
  detail: 10,   // creases, zipper, glove/thumb lines, toe-cap line
  vent: 14,     // speaker-vent slots (round-capped slots, read as shapes rather than lines)
  stalkInk: 40, stalkCore: 18, // antenna stalk = 40 ink under an 18 yellow core (11 outline per side)
};
const ink = C.ink;

// mirror absolute M/L/C/Z path data about the centre line x = 500
const mirrorD = (d) => {
  let i = 0;
  return d.replace(/-?\d*\.?\d+/g, (n) => (i++ % 2 === 0 ? String(+(1000 - Number(n)).toFixed(2)) : n));
};

// ================================================================ HEAD (master units)
// Casing contour centre line (24 stroke). Outer edge: x 170-830 (660), y 268-766 (498).
// Corners: ~128 horizontal x ~112 vertical radius; edges very slightly pillowed (2-4 u).
const CASING_D = 'M 312 284 C 420 279, 580 279, 688 284 C 776 288, 814 318, 816 396 C 819 470, 819 566, 816 640 C 814 716, 776 746, 688 750 C 580 755, 420 755, 312 750 C 224 746, 186 716, 184 640 C 181 566, 181 470, 184 396 C 186 318, 224 288, 312 284 Z';
// Lit front plane (clipped to the casing). Its left edge is the side-panel edge; its bottom edge sits
// 34 u above the casing contour so a yellowShade band shows under the bezel and round the BR corner.
const FRONT_D = 'M 326 258 L 850 258 L 850 606 C 840 690, 800 716, 688 718 C 580 722, 420 722, 330 718 C 292 716, 268 700, 264 664 C 259 596, 259 452, 262 386 C 264 322, 280 292, 314 283 Z';
// Side-panel edge (the fold between the receding left side panel and the front plane).
const SIDE_EDGE_D = 'M 318 752 C 280 744, 264 712, 262 650 C 259 580, 259 452, 262 386 C 264 322, 280 292, 314 283';
// Screen outline centre line (20 stroke). White glass inside: x 304-758, y 340-687, centre (531, 513).
const SCREEN_D = 'M 370 330 C 462 326, 594 326, 688 330 C 740 332, 766 356, 768 408 C 771 480, 771 548, 768 620 C 766 672, 740 695, 688 697 C 594 701, 462 701, 370 697 C 320 695, 296 672, 294 620 C 291 548, 291 480, 294 408 C 296 356, 320 332, 370 330 Z';

const HEAD_DEFS = `
    <path id="casing-shape" d="${CASING_D}"/>
    <clipPath id="casing-clip"><use xlink:href="#casing-shape"/></clipPath>
    <path id="screen-shape" d="${SCREEN_D}"/>`;

// Antennae (one group per antenna so each can rotate about its own base).
// Ball centres (378, 143) / (622, 143), r 43 + 20 contour -> outer diameter 106, top at y 90.
// Stalks lean ~28 deg from vertical and leave the casing top at x ~452 / ~548; bases hidden under the casing.
const STALK_R = 'M 462 300 C 446 262, 410 196, 384 154'; // character's RIGHT antenna = viewer's left
const antenna = (id, side) => {
  const m = side === 'left' ? mirrorD : (d) => d;
  const cx = side === 'left' ? 622 : 378;
  const pivot = side === 'left' ? '538 300' : '462 300';
  return `
      <g id="${id}">
        <!-- rig pivot (base): ${pivot} -->
        <path id="${id}-stalk-outline" fill="none" stroke="${ink}" stroke-width="${W.stalkInk}" stroke-linecap="round" d="${m(STALK_R)}"/>
        <path id="${id}-stalk" fill="none" stroke="${C.yellow}" stroke-width="${W.stalkCore}" stroke-linecap="round" d="${m(STALK_R)}"/>
        <circle id="${id}-tip-shade" cx="${cx}" cy="143" r="43" fill="${C.yellowShade}"/>
        <circle id="${id}-tip" cx="${cx - 6}" cy="136" r="34" fill="${C.yellow}"/>
        <ellipse id="${id}-tip-glint" cx="${cx - 16}" cy="128" rx="12" ry="8" fill="${C.white}" transform="rotate(-35 ${cx - 16} 128)"/>
        <circle id="${id}-tip-outline" cx="${cx}" cy="143" r="43" fill="none" stroke="${ink}" stroke-width="${W.figure}"/>
      </g>`;
};
const ANTENNAE = `
    <g id="antennae">${antenna('antenna-right', 'right')}${antenna('antenna-left', 'left')}
    </g>`;

// Casing: whole shape in yellowShade (= receding left side panel + under-bezel band), the lit front
// plane in yellow on top (clipped), the side-panel edge line, a top-left gloss, then the 24 contour.
const CASING = `
    <g id="casing">
      <use id="casing-side" xlink:href="#casing-shape" fill="${C.yellowShade}"/>
      <g id="casing-front-clip" clip-path="url(#casing-clip)">
        <path id="casing-front" fill="${C.yellow}" d="${FRONT_D}"/>
        <path id="casing-side-edge" fill="none" stroke="${ink}" stroke-width="${W.inner}" d="${SIDE_EDGE_D}"/>
      </g>
      <path id="casing-gloss" fill="none" stroke="${C.white}" stroke-width="${W.detail}" stroke-linecap="round" d="M 290 318 C 306 306, 326 302, 350 301"/>
      <use id="casing-outline" xlink:href="#casing-shape" fill="none" stroke="${ink}" stroke-width="${W.casing}" stroke-linejoin="round"/>
    </g>`;

// Four speaker-vent slots on the side panel, fanned slightly toward the back (perspective).
const VENTS = `
    <g id="vents" fill="none" stroke="${ink}" stroke-width="${W.vent}" stroke-linecap="round">
      <path id="vent-1" d="M 212 476 L 242 470"/>
      <path id="vent-2" d="M 212 516 L 242 512"/>
      <path id="vent-3" d="M 212 556 L 242 556"/>
      <path id="vent-4" d="M 212 596 L 242 600"/>
    </g>`;

const SCREEN = `
    <g id="screen">
      <use id="screen-glass" xlink:href="#screen-shape" fill="${C.white}"/>
      <use id="screen-outline" xlink:href="#screen-shape" fill="none" stroke="${ink}" stroke-width="${W.figure}" stroke-linejoin="round"/>
    </g>`;

// ================================================================ FACES (master units)
// Face centre line x = 530 (= the screen-glass centre; the screen itself sits 31 u right of the casing
// centre because of the side panel).
// Open mouths: black cavity, red tongue clipped to the cavity, then a 12 u rim so the tongue never
// touches the glass.
const openMouth = (id, d, tongue) => `
        <path id="${id}-cavity" fill="${ink}" d="${d}"/>
        <g clip-path="url(#${id}-clip)"><path id="tongue" fill="${C.red}" d="${tongue}"/></g>
        <path id="${id}-rim" fill="none" stroke="${ink}" stroke-width="${W.inner}" stroke-linejoin="round" d="${d}"/>`;

const M_DEFAULT = 'M 446 566 C 502 580, 558 580, 614 566 C 622 626, 590 672, 530 672 C 470 672, 438 626, 446 566 Z';
const M_SHOCKED = 'M 531 528 C 555 528, 570 559, 570 595 C 570 632, 555 655, 531 655 C 508 655, 493 632, 493 595 C 493 559, 508 528, 531 528 Z';
const M_EXCITED = 'M 419 512 C 490 539, 575 539, 647 512 C 674 553, 649 664, 533 664 C 417 664, 392 553, 419 512 Z';

export const FACES = {
  // DEFAULT / presenter face (master): the turnaround front + hero - confident brows (inner ends low),
  // tall oval eyes, wide open D-smile with a red tongue in its lower half.
  default: {
    clip: M_DEFAULT,
    face: `
      <g id="brows" fill="none" stroke="${ink}" stroke-width="24" stroke-linecap="round">
        <path id="brow-right" d="M 402 394 C 424 374, 462 378, 492 404"/>
        <path id="brow-left" d="M 658 394 C 636 374, 598 378, 568 404"/>
      </g>
      <g id="eyes" fill="${ink}">
        <ellipse id="eye-right" cx="456" cy="482" rx="23" ry="55"/>
        <ellipse id="eye-left" cx="604" cy="482" rx="23" ry="55"/>
      </g>
      <g id="mouth">${openMouth('mouth-default', M_DEFAULT, 'M 474 680 C 480 640, 504 622, 532 622 C 560 622, 584 640, 590 680 Z')}
      </g>`,
  },
  // NEUTRAL: small relaxed arches, big tall eyes, no mouth (as the library).
  neutral: {
    face: `
      <g id="brows" fill="${ink}">
        <path id="brow-right" d="M 417 377 C 423 359, 440 350, 457 350 C 475 350, 492 359, 498 377 C 500 382, 492 385, 488 381 C 481 369, 469 364, 457 364 C 446 364, 434 369, 426 381 C 423 385, 415 382, 417 377 Z"/>
        <path id="brow-left" d="M 643 377 C 637 359, 620 350, 603 350 C 585 350, 568 359, 562 377 C 560 382, 568 385, 572 381 C 579 369, 591 364, 603 364 C 614 364, 626 369, 634 381 C 637 385, 645 382, 643 377 Z"/>
      </g>
      <g id="eyes" fill="${ink}">
        <ellipse id="eye-right" cx="462" cy="488" rx="27" ry="66"/>
        <ellipse id="eye-left" cx="598" cy="488" rx="27" ry="66"/>
      </g>
      <g id="mouth"/>`,
  },
  // THINKING: furrowed brows slanting down to the centre, half-lidded eyes whose flat tops follow
  // the brows, short flat mouth set off to the right.
  thinking: {
    face: `
      <g id="brows" fill="${ink}">
        <path id="brow-right" d="M 386 413 C 425 419, 471 431, 510 442 C 521 446, 519 466, 506 464 C 467 458, 421 442, 384 435 C 370 432, 372 411, 386 413 Z"/>
        <path id="brow-left" d="M 552 431 C 581 423, 614 413, 643 408 C 657 405, 661 425, 647 429 C 618 437, 587 446, 560 454 C 546 458, 541 435, 552 431 Z"/>
      </g>
      <g id="eyes" fill="${ink}">
        <path id="eye-right" d="M 446 446 L 500 461 C 504 497, 494 535, 473 535 C 452 535, 442 501, 446 446 Z"/>
        <path id="eye-left" d="M 587 458 L 635 444 C 639 489, 630 528, 610 528 C 591 528, 583 497, 587 458 Z"/>
      </g>
      <g id="mouth" fill="none" stroke="${ink}" stroke-width="16" stroke-linecap="round">
        <path id="mouth-line" d="M 528 588 C 548 582, 574 581, 598 585"/>
      </g>`,
  },
  // SHOCKED: brows popped up into small high arches, tall eyes set high, tall O-mouth with tongue.
  // Centred on x = 530 like the other faces (eyes 466 / 593, mouth x 493-570).
  shocked: {
    clip: M_SHOCKED,
    face: `
      <g id="brows" fill="${ink}">
        <path id="brow-right" d="M 435 371 C 441 353, 454 346, 464 346 C 475 346, 487 353, 491 369 C 493 375, 485 377, 482 372 C 477 362, 472 358, 464 358 C 454 358, 447 363, 443 373 C 441 378, 433 377, 435 371 Z"/>
        <path id="brow-left" d="M 624 371 C 619 353, 605 346, 595 346 C 584 346, 572 353, 568 369 C 566 375, 574 377, 577 372 C 582 362, 588 358, 595 358 C 605 358, 612 363, 616 373 C 619 378, 626 377, 624 371 Z"/>
      </g>
      <g id="eyes" fill="${ink}">
        <ellipse id="eye-right" cx="466" cy="448" rx="26" ry="58"/>
        <ellipse id="eye-left" cx="593" cy="448" rx="26" ry="58"/>
      </g>
      <g id="mouth">${openMouth('mouth-shocked', M_SHOCKED, 'M 495 669 C 499 632, 514 620, 533 620 C 553 620, 566 632, 570 669 Z')}
      </g>`,
  },
  // EXCITED: eyes squeezed into happy arches, no brows, huge open grin with a big tongue.
  excited: {
    clip: M_EXCITED,
    face: `
      <g id="brows"/>
      <g id="eyes" fill="none" stroke="${ink}" stroke-width="30" stroke-linecap="round">
        <path id="eye-right" d="M 384 466 C 384 374, 479 374, 479 466"/>
        <path id="eye-left" d="M 585 466 C 585 374, 680 374, 680 466"/>
      </g>
      <g id="mouth">${openMouth('mouth-excited', M_EXCITED, 'M 452 686 C 461 613, 500 580, 535 580 C 570 580, 606 613, 616 686 Z')}
      </g>`,
  },
  // SKEPTICAL: heavy flat brows nearly meeting, eyes hanging from them as half-ovals ("T T"), no mouth.
  skeptical: {
    face: `
      <g id="brows" fill="${ink}">
        <path id="brow-right" d="M 370 423 L 512 423 C 519 423, 525 429, 525 436 C 525 442, 519 448, 512 448 L 370 448 C 363 448, 357 442, 357 436 C 357 429, 363 423, 370 423 Z"/>
        <path id="brow-left" d="M 556 423 L 697 423 C 705 423, 711 429, 711 436 C 711 442, 705 448, 697 448 L 556 448 C 548 448, 542 442, 542 436 C 542 429, 548 423, 556 423 Z"/>
      </g>
      <g id="eyes" fill="${ink}">
        <path id="eye-right" d="M 430 446 L 490 446 C 492 500, 481 541, 460 541 C 440 541, 428 500, 430 446 Z"/>
        <path id="eye-left" d="M 577 446 L 637 446 C 639 500, 628 541, 607 541 C 587 541, 575 500, 577 446 Z"/>
      </g>
      <g id="mouth"/>`,
  },
  // INVESTIGATING: hard V of brows, eyes cut diagonally by them, a one-sided smirk.
  investigating: {
    face: `
      <g id="brows" fill="${ink}">
        <path id="brow-right" d="M 367 367 C 417 379, 467 398, 512 425 C 523 432, 517 452, 504 448 C 457 435, 409 413, 361 392 C 347 386, 353 364, 367 367 Z"/>
        <path id="brow-left" d="M 676 365 C 635 375, 595 394, 558 419 C 546 427, 554 446, 568 442 C 604 429, 643 410, 682 390 C 695 383, 689 361, 676 365 Z"/>
      </g>
      <g id="eyes" fill="${ink}">
        <path id="eye-right" d="M 430 419 L 490 445 C 494 500, 483 543, 461 543 C 440 543, 426 502, 430 419 Z"/>
        <path id="eye-left" d="M 579 448 L 639 421 C 643 491, 633 541, 610 541 C 589 541, 575 502, 579 448 Z"/>
      </g>
      <g id="mouth" fill="none" stroke="${ink}" stroke-width="16" stroke-linecap="round">
        <path id="mouth-line" d="M 470 596 C 500 598, 546 594, 580 581"/>
      </g>`,
  },
};

// ================================================================ PROPS (master units, head overlays)
// Glove recipe (attempt A's cel-shade): fill whiteShade, a white copy offset up-left clipped to the
// glove (leaves a crescent lower-right = light from the top-left), creases, then the 20 contour.
const shadedGlove = (id, d, dx, dy, creases) => `
      <g id="${id}">
        <path id="${id}-shade" fill="${C.whiteShade}" d="${d}"/>
        <g clip-path="url(#${id}-clip)"><path id="${id}-lit" fill="${C.white}" transform="translate(${dx} ${dy})" d="${d}"/></g>
        <g id="${id}-creases" fill="none" stroke="${ink}" stroke-width="${W.detail}" stroke-linecap="round">${creases.map((c) => `
          <path d="${c}"/>`).join('')}
        </g>
        <path id="${id}-outline" fill="none" stroke="${ink}" stroke-width="${W.figure}" stroke-linejoin="round" d="${d}"/>
      </g>`;

const THINK_HAND_D = 'M 548 714 C 528 714, 520 690, 534 678 C 548 666, 590 666, 622 670 C 640 672, 652 672, 664 668 C 664 650, 670 630, 688 628 C 706 626, 716 640, 714 660 C 712 690, 712 714, 716 732 C 736 752, 740 790, 722 816 C 704 846, 664 856, 630 846 C 598 836, 584 806, 590 780 C 592 760, 600 740, 606 728 C 590 722, 570 716, 548 714 Z';
const MAG_HAND_D = 'M 650 822 C 662 796, 698 788, 724 802 C 750 816, 756 850, 742 876 C 728 900, 694 908, 668 896 C 642 884, 638 848, 650 822 Z';

export const PROPS = {
  // Chin-rest hand (the thinking-emoji pose): index finger curled horizontally under the chin, thumb
  // up at the right, fist below the casing. The finger's top edge (y ~656) stays >= 60 u below the
  // mouth line and the thumb sits right of the mouth, so the mouth stays readable at 64 px.
  thinking: {
    clips: [['prop-hand-glove', THINK_HAND_D]],
    svg: `
    <g id="prop-hand">
      <!-- rig pivot (wrist): 660 850 -->${shadedGlove('prop-hand-glove', THINK_HAND_D, -18, -16, [
      'M 606 728 C 628 736, 652 734, 668 722',
      'M 598 784 C 630 796, 676 796, 716 780',
      'M 606 816 C 634 826, 672 824, 704 810'])}
    </g>`,
  },
  // Comic shock wedges radiating from the upper right of the head (yellow, ink contour).
  shocked: {
    svg: `
    <g id="prop-burst" fill="${C.yellow}" stroke="${ink}" stroke-width="${W.inner}" stroke-linejoin="round">
      <path id="burst-1" d="M 704 198 L 738 204 L 772 92 L 722 82 Z"/>
      <path id="burst-2" d="M 764 226 L 790 248 L 872 166 L 834 132 Z"/>
      <path id="burst-3" d="M 808 278 L 820 310 L 922 284 L 904 234 Z"/>
    </g>`,
  },
  // Magnifying glass beside the lower-right corner of the screen, clear of both eyes and the mouth;
  // a short handle runs down-left to a gloved fist below the casing.
  investigating: {
    clips: [['magnifier-hand', MAG_HAND_D]],
    svg: `
    <g id="prop-magnifier">
      <!-- rig pivot (fist): 696 848 -->
      <path id="magnifier-handle" fill="none" stroke="${ink}" stroke-width="36" stroke-linecap="round" d="M 756 772 L 704 840"/>
      <circle id="magnifier-rim" cx="822" cy="680" r="120" fill="${C.yellowShade}" stroke="${ink}" stroke-width="${W.figure}"/>
      <circle id="magnifier-lens" cx="822" cy="680" r="90" fill="${C.whiteShade}" stroke="${ink}" stroke-width="${W.detail}"/>
      <g id="magnifier-glints" fill="none" stroke="${C.white}" stroke-linecap="round">
        <path stroke-width="16" d="M 760 670 C 762 634, 784 610, 818 604"/>
        <path stroke-width="14" d="M 766 708 L 768 714"/>
      </g>${shadedGlove('magnifier-hand', MAG_HAND_D, -16, -14, [
      'M 652 842 C 674 836, 700 840, 716 854',
      'M 656 870 C 676 864, 700 868, 714 880'])}
    </g>`,
  },
};

// ================================================================ BODY (master units)
// Landmarks (attempt A's measurement of the turnaround front, 9.017 u per reference px):
// casing foot 766 | hood V 846 | sleeve outer 183 | cuff line ~1006 | hem outline bottom 1065 |
// glove bottom ~1121 | crotch 1114 | shoe top 1160 | soles 1360.
const TORSO_D = 'M 336 790 C 326 870, 316 960, 314 1022 C 313 1041, 324 1051, 344 1052 C 450 1057, 550 1057, 656 1052 C 676 1051, 687 1041, 686 1022 C 684 960, 674 870, 664 790 C 600 774, 400 774, 336 790 Z';

// Backpack bag: mostly hidden behind the body; with the slight turn shown by the casing's side panel
// a sliver of the bag peeks out behind the character's right shoulder (viewer's left), as on the board.
const BAG_D = 'M 262 820 C 214 826, 176 850, 164 894 C 152 940, 154 992, 170 1024 C 182 1046, 210 1052, 240 1048 L 420 1040 L 420 820 Z';
const BACKPACK = `
  <g id="backpack">
    <path id="backpack-bag" fill="${ink}" stroke="${ink}" stroke-width="${W.figure}" stroke-linejoin="round" d="${BAG_D}"/>
  </g>`;

const TROUSERS_D = 'M 318 1030 L 682 1030 C 684 1080, 682 1140, 678 1196 L 524 1196 L 524 1122 C 524 1112, 514 1104, 500 1104 C 486 1104, 476 1112, 476 1122 L 476 1196 L 322 1196 C 318 1140, 316 1080, 318 1030 Z';
const LEGS = `
  <g id="legs">
    <!-- rig pivot (hips): 500 1056 -->
    <path id="trousers" fill="${ink}" stroke="${ink}" stroke-width="${W.figure}" stroke-linejoin="round" d="${TROUSERS_D}"/>
  </g>`;

// Shoe: chunky sneaker - high domed toe box (peak over the outer half), rounded outer heel, flat sole
// with a sole line and a whiteShade sole band; one toe-cap line.
const SHOE_UPPER_D = 'M 478 1214 C 472 1188, 430 1170, 368 1170 C 306 1170, 256 1194, 238 1232 C 224 1260, 218 1294, 222 1318 C 226 1340, 242 1350, 268 1350 L 456 1350 C 472 1350, 480 1340, 480 1320 C 480 1284, 480 1240, 478 1214 Z';
const SHOE_SOLE_D = 'M 200 1324 C 300 1334, 420 1334, 500 1326 L 500 1370 L 200 1370 Z';
const SHOE_SOLE_LINE = 'M 230 1322 C 320 1331, 410 1331, 472 1325';
const SHOE_TOE_LINE = 'M 286 1238 C 326 1214, 400 1206, 462 1222';
const shoe = (id, side) => {
  const m = side === 'left' ? mirrorD : (d) => d;
  return `
    <g id="${id}">
      <path id="${id}-upper" fill="${C.white}" d="${m(SHOE_UPPER_D)}"/>
      <g clip-path="url(#${id}-clip)"><path id="${id}-sole" fill="${C.whiteShade}" d="${m(SHOE_SOLE_D)}"/></g>
      <path id="${id}-sole-line" fill="none" stroke="${ink}" stroke-width="${W.inner}" stroke-linecap="round" d="${m(SHOE_SOLE_LINE)}"/>
      <path id="${id}-toe-line" fill="none" stroke="${ink}" stroke-width="${W.detail}" stroke-linecap="round" d="${m(SHOE_TOE_LINE)}"/>
      <path id="${id}-outline" fill="none" stroke="${ink}" stroke-width="${W.figure}" stroke-linejoin="round" d="${m(SHOE_UPPER_D)}"/>
    </g>`;
};

const BODY = `
  <g id="body">
    <g id="torso">
      <path id="torso-fill" fill="${C.yellow}" d="${TORSO_D}"/>
      <g clip-path="url(#torso-clip)">
        <path id="under-hood-shadow" fill="${C.yellowShade}" d="M 290 832 C 384 842, 444 854, 500 880 C 556 854, 616 842, 710 832 L 710 770 L 290 770 Z"/>
        <path id="hem-band" fill="${C.yellowShade}" d="M 296 1022 C 440 1036, 560 1036, 704 1022 L 704 1080 L 296 1080 Z"/>
      </g>
      <path id="hem-line" fill="none" stroke="${ink}" stroke-width="${W.inner}" stroke-linecap="round" d="M 314 1022 C 440 1035, 560 1035, 686 1022"/>
      <path id="zipper" fill="none" stroke="${ink}" stroke-width="${W.detail}" stroke-linecap="round" d="M 500 866 C 501 930, 501 994, 500 1051"/>
      <path id="torso-outline" fill="none" stroke="${ink}" stroke-width="${W.figure}" stroke-linejoin="round" d="${TORSO_D}"/>
    </g>
    <g id="hood">
      <!-- Shawl hood: two wings meeting in a V under the head; the dark V is the neck opening. -->
      <path id="hood-collar" fill="${C.yellow}" stroke="${ink}" stroke-width="${W.figure}" stroke-linejoin="round" d="M 290 798 C 286 780, 298 766, 320 764 L 680 764 C 702 766, 714 780, 710 798 C 706 812, 694 818, 676 820 C 616 826, 556 836, 500 856 C 444 836, 384 826, 324 820 C 306 818, 294 812, 290 798 Z"/>
      <path id="hood-opening" fill="${ink}" stroke="${ink}" stroke-width="${W.inner}" stroke-linejoin="round" d="M 410 760 C 436 792, 468 816, 500 834 C 532 816, 564 792, 590 760 Z"/>
    </g>
  </g>`;

// Straps: dark bands tucked under the hood wings, running down the chest edges; the sleeves overlap
// their outer halves.
const STRAP_D = 'M 330 836 C 342 840, 354 842, 366 844 C 358 886, 350 934, 344 992 L 318 992 C 322 934, 326 886, 330 836 Z';
const STRAPS = `
  <g id="backpack-straps" fill="${ink}" stroke="${ink}" stroke-width="${W.inner}" stroke-linejoin="round">
    <path id="strap-right" d="${STRAP_D}"/>
    <path id="strap-left" d="${mirrorD(STRAP_D)}"/>
  </g>`;

// Red question mark on the wearer's LEFT chest (viewer's right), ~135 u tall.
const QMARK = `
  <g id="question-mark">
    <path id="question-mark-hook" fill="none" stroke="${C.red}" stroke-width="22" stroke-linecap="round" stroke-linejoin="round" d="M 552 894 C 551 876, 564 866, 580 866 C 598 866, 610 878, 610 893 C 610 908, 598 916, 590 922 C 582 929, 578 935, 578 948"/>
    <circle id="question-mark-dot" cx="578" cy="975" r="12" fill="${C.red}"/>
  </g>`;

// Sleeve: narrow at the shoulder (tucked under the hood wing), bulging to the elbow, cuff band.
const SLEEVE_D = 'M 334 840 C 318 834, 304 822, 298 806 C 262 818, 230 846, 212 886 C 196 922, 192 964, 198 1006 C 232 1016, 272 1016, 306 1006 C 306 972, 310 934, 316 902 C 320 880, 326 860, 334 840 Z';
// Cuff: a yellowShade band below the cuff line, clipped to the sleeve (no corners poke out).
const CUFF_BAND_D = 'M 180 970 C 232 982, 274 982, 330 968 L 330 1030 L 180 1030 Z';
const CUFF_LINE_D = 'M 186 969 C 232 981, 274 981, 322 969';
// Glove: soft mitt fist with the thumb lobe on the inner (body) side.
const GLOVE_D = 'M 214 1000 C 188 1016, 180 1046, 184 1074 C 188 1100, 212 1114, 244 1112 C 278 1110, 302 1094, 306 1066 C 310 1040, 300 1016, 284 1000 Z';
const GLOVE_CREASES = ['M 302 1042 C 280 1040, 264 1052, 264 1068 C 264 1082, 272 1090, 284 1092', 'M 200 1086 C 212 1096, 228 1100, 242 1098'];
const arm = (id, side) => {
  const m = side === 'left' ? mirrorD : (d) => d;
  const sh = side === 'left' ? '670 812' : '330 812';
  const wr = side === 'left' ? '753 1004' : '247 1004';
  // one global light (top-left): every offset copy moves up-left, on both sides of the body
  const glove = shadedGlove(`${id}-glove`, m(GLOVE_D), -18, -16, GLOVE_CREASES.map(m));
  return `
  <g id="${id}">
    <!-- rig pivots: shoulder ${sh}, wrist ${wr} -->
    <g id="${id}-sleeve">
      <path id="${id}-sleeve-shade" fill="${C.yellowShade}" d="${m(SLEEVE_D)}"/>
      <g clip-path="url(#${id}-sleeve-clip)">
        <path id="${id}-sleeve-lit" fill="${C.yellow}" transform="translate(-24 -20)" d="${m(SLEEVE_D)}"/>
        <path id="${id}-cuff" fill="${C.yellowShade}" d="${m(CUFF_BAND_D)}"/>
        <path id="${id}-cuff-line" fill="none" stroke="${ink}" stroke-width="${W.inner}" d="${m(CUFF_LINE_D)}"/>
      </g>
      <path id="${id}-sleeve-outline" fill="none" stroke="${ink}" stroke-width="${W.figure}" stroke-linejoin="round" d="${m(SLEEVE_D)}"/>
    </g>${glove}
  </g>`;
};

// ================================================================ assembly
const svgOpen = (vb, title, desc) => `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" viewBox="${vb}">
  <title>${title}</title>
  <desc>${desc}</desc>`;

const faceClip = (name) => (FACES[name].clip ? `
    <clipPath id="mouth-${name}-clip"><path d="${FACES[name].clip}"/></clipPath>` : '');
const propClips = (name) => ((PROPS[name] && PROPS[name].clips) || []).map(([id, d]) => `
    <clipPath id="${id}-clip"><path d="${d}"/></clipPath>`).join('');

const headGroups = (face) => `${ANTENNAE}${CASING}${VENTS}${SCREEN}
    <g id="face">
      <!-- expression: ${face} -->${FACES[face].face}
    </g>`;

function master() {
  return `${svgOpen('0 0 1000 1400', 'Say What? TV mascot - canonical front master',
    'Canonical hand-authored master of the Say What? TV mascot: full-body front view (very slight turn: the left side panel with its speaker vents shows), friendly default expression. Named groups are rig layers; rig pivots are given in comments. Side names follow the CHARACTER (arm-left, shoe-left, antenna-left = character left = viewer right). The #head markup is identical in every head_*.svg except #face and prop-* overlays.')}
  <defs>${HEAD_DEFS}${faceClip('default')}
    <clipPath id="torso-clip"><path d="${TORSO_D}"/></clipPath>
    <clipPath id="shoe-right-clip"><path d="${SHOE_UPPER_D}"/></clipPath>
    <clipPath id="shoe-left-clip"><path d="${mirrorD(SHOE_UPPER_D)}"/></clipPath>
    <clipPath id="arm-right-sleeve-clip"><path d="${SLEEVE_D}"/></clipPath>
    <clipPath id="arm-left-sleeve-clip"><path d="${mirrorD(SLEEVE_D)}"/></clipPath>
    <clipPath id="arm-right-glove-clip"><path d="${GLOVE_D}"/></clipPath>
    <clipPath id="arm-left-glove-clip"><path d="${mirrorD(GLOVE_D)}"/></clipPath>
  </defs>
  <g id="character">
  <!-- draw order, back to front: backpack, legs, shoes, body (torso, hood), straps, question mark, arms, head -->${BACKPACK}${LEGS}
  <g id="shoes">${shoe('shoe-right', 'right')}${shoe('shoe-left', 'left')}
  </g>${BODY}${STRAPS}${QMARK}${arm('arm-right', 'right')}${arm('arm-left', 'left')}
  <g id="head">
    <!-- rig pivot (neck): 500 766 -->${headGroups('default')}
  </g>
  </g>
</svg>
`;
}

// Head canvas 600 x 600: ONE transform for all six heads (fits the largest prop overlay).
export const HEAD_T = process.env.HEAD_T || 'translate(-20 -6) scale(0.64)';
function head(face) {
  const p = PROPS[face];
  return `${svgOpen('0 0 600 600', `Say What? TV mascot head - ${face}`,
    `Head-only expression asset (${face}). Same head geometry as mascot_front.svg (master units placed by one shared transform); only #face and prop-* overlays differ between expressions.`)}
  <defs>${HEAD_DEFS}${faceClip(face)}${propClips(face)}
  </defs>
  <g id="head" transform="${HEAD_T}">
    <!-- rig pivot (neck): 500 766 -->${headGroups(face)}${p ? p.svg : ''}
  </g>
</svg>
`;
}

writeFileSync(join(OUT, 'mascot_front.svg'), master());
for (const f of ['neutral', 'thinking', 'shocked', 'excited', 'skeptical', 'investigating']) {
  writeFileSync(join(OUT, 'heads', `head_${f}.svg`), head(f));
}
console.log('built master + 6 heads ->', OUT);
