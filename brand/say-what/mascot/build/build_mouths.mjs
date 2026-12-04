// Talking-mouth builder for the Say What? TV mascot: three mouth states (closed, half, open) for each
// speaking expression, one small SVG file per state in ../mouths/ (format: ../mouths/README.md).
//
// The approved mouth of each expression is copied byte for byte from its approved file (the master for
// the default face, heads/head_<expr>.svg otherwise): its <g id="mouth"> and its clipPath, ids included.
// That copy is the expression's approved state, so a frame at rest shows the approved art. The other
// states are new, hand-written path data below (absolute M/L/C/Z, master units, the coordinate system of
// every #face). This script only templates them, as build.mjs does. The skeptical face is mouthless, so
// all three of its states are new and its rest is the face's own empty mouth (SW-014). The owner
// approved the new states on 2026-12-03 (SW-014).
//
// Style (SPEC §5, §6): closed mouths are 16 u ink lines with round caps, like the approved thinking and
// investigating mouths; open mouths are an ink cavity, a red tongue clipped to it and a 12 u ink rim,
// like the approved open mouths. The three states of an expression share their corners (or, for the
// shocked O, their widest points), so a talking sequence opens and closes one mouth in place.
//
// node build_mouths.mjs   (reads ../mascot_front.svg and ../heads/, writes ../mouths/; OUT=<dir> writes elsewhere)
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MOUTHS, SPEAKING, STATES, VIEWBOX, approvedMouth } from './mouthlib.mjs';

const OUT = process.env.OUT || MOUTHS;
mkdirSync(OUT, { recursive: true });
const ink = '#0B0B0E', red = '#E53935';

// ---------------------------------------------------------------- the new states (master units)
// line: a closed mouth (16 u, round caps). cavity + tongue: an open mouth (12 u rim; the tongue is
// clipped to the cavity, so only its top shows).
const NEW = {
  // Approved: open D-smile, corners (446, 566) / (614, 566), top edge sagging 10 u, bottom 672.
  default: {
    closed: { line: 'M 446 566 C 494 598, 566 598, 614 566' },
    half: {
      cavity: 'M 446 566 C 502 580, 558 580, 614 566 C 618 604, 584 622, 530 622 C 476 622, 442 604, 446 566 Z',
      tongue: 'M 482 632 C 488 610, 508 598, 530 598 C 552 598, 572 610, 578 632 Z',
    },
  },
  // Approved: open grin, corners (419, 512) / (647, 512), top edge sagging 20 u, bottom 664.
  excited: {
    closed: { line: 'M 419 512 C 482 562, 584 562, 647 512' },
    half: {
      cavity: 'M 419 512 C 490 539, 575 539, 647 512 C 662 560, 622 596, 533 596 C 444 596, 404 560, 419 512 Z',
      tongue: 'M 468 608 C 476 576, 503 560, 533 560 C 563 560, 590 576, 598 608 Z',
    },
  },
  // Approved: tall O, x 493-570, y 528-655 (widest at y 595). The states grow about the same centre.
  shocked: {
    closed: { line: 'M 499 595 C 515 592, 547 592, 563 595' },
    half: {
      cavity: 'M 531 553 C 554 553, 569 571, 569 593 C 569 615, 554 633, 531 633 C 508 633, 494 615, 494 593 C 494 571, 508 553, 531 553 Z',
      tongue: 'M 497 648 C 501 622, 515 611, 532 611 C 549 611, 563 622, 567 648 Z',
    },
  },
  // Approved: a flat line set off to the right, (528, 588) to (598, 585). The opening hangs from it.
  thinking: {
    half: {
      cavity: 'M 528 588 C 548 582, 574 581, 598 585 C 602 597, 597 607, 584 608 C 569 610, 553 611, 540 610 C 527 609, 524 599, 528 588 Z',
      tongue: 'M 538 622 C 543 604, 552 596, 564 596 C 576 596, 585 604, 590 622 Z',
    },
    open: {
      cavity: 'M 528 588 C 546 579, 576 577, 598 585 C 604 600, 601 621, 585 623 C 570 625, 552 626, 540 625 C 524 623, 521 603, 528 588 Z',
      tongue: 'M 534 638 C 539 614, 550 602, 564 602 C 578 602, 589 614, 594 638 Z',
    },
  },
  // Approved: a smirk rising to the right, (470, 596) to (580, 581). The opening hangs from it, deepest
  // right of centre, so the smirk survives while talking.
  investigating: {
    half: {
      cavity: 'M 470 596 C 500 598, 546 594, 580 581 C 587 601, 562 620, 528 620 C 498 620, 474 612, 470 596 Z',
      tongue: 'M 496 632 C 502 613, 515 605, 531 605 C 547 605, 560 613, 566 632 Z',
    },
    open: {
      cavity: 'M 470 596 C 500 598, 546 594, 580 581 C 592 610, 566 637, 528 637 C 494 637, 470 620, 470 596 Z',
      tongue: 'M 488 648 C 494 624, 510 612, 530 612 C 550 612, 566 624, 572 648 Z',
    },
  },
  // Approved: no mouth (as in the library). The face keeps its empty mouth at rest, so none of these
  // states is the approved mouth. While it talks: a small flat-topped mouth under the "T T" eyes, and
  // between words a short flat line along the mouth's top edge, corner to corner (SW-014, option (b)).
  skeptical: {
    closed: { line: 'M 490 604 L 570 604' },
    half: {
      cavity: 'M 490 604 L 570 604 C 577 613, 573 628, 560 628 L 500 628 C 487 628, 483 613, 490 604 Z',
      tongue: 'M 500 638 C 505 620, 516 612, 530 612 C 544 612, 555 620, 560 638 Z',
    },
    open: {
      cavity: 'M 490 604 L 570 604 C 581 620, 577 648, 558 648 L 502 648 C 483 648, 479 620, 490 604 Z',
      tongue: 'M 498 660 C 503 636, 515 624, 530 624 C 545 624, 557 636, 562 660 Z',
    },
  },
};

// ---------------------------------------------------------------- markup (as build.mjs, indented as in #face)
const lineMouth = (d) => `<g id="mouth" fill="none" stroke="${ink}" stroke-width="16" stroke-linecap="round">
        <path id="mouth-line" d="${d}"/>
      </g>`;
const openMouth = (id, d, tongue) => `<g id="mouth">
        <path id="${id}-cavity" fill="${ink}" d="${d}"/>
        <g clip-path="url(#${id}-clip)"><path id="tongue" fill="${red}" d="${tongue}"/></g>
        <path id="${id}-rim" fill="none" stroke="${ink}" stroke-width="12" stroke-linejoin="round" d="${d}"/>
      </g>`;

function newMouth(expr, state) {
  const g = NEW[expr][state];
  if (g.line) return { group: lineMouth(g.line), clips: [] };
  const id = `mouth-${expr}-${state}`;
  return { group: openMouth(id, g.cavity, g.tongue), clips: [`<clipPath id="${id}-clip"><path d="${g.cavity}"/></clipPath>`] };
}

const FACE = { default: 'the default (presenter) face of mascot_front.svg' };
function file(expr, state) {
  const approved = SPEAKING[expr].approved === state;
  const m = approved ? approvedMouth(expr) : newMouth(expr, state);
  const what = approved
    ? `the approved mouth of ${SPEAKING[expr].source}, copied byte for byte (ids included)`
    : 'a new drawing in the style of the approved mouths, approved by the owner on 2026-12-03 (SW-014)';
  const shown = SPEAKING[expr].approved === null && state === 'closed'
    ? ` The approved ${expr} face has no mouth and keeps none at rest: this short flat line shows only between words while it talks.`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="${VIEWBOX}">
  <title>Say What? TV mascot talking mouth - ${expr}, ${state}</title>
  <desc>Talking mouth, ${FACE[expr] || `the ${expr} face`}, state ${state}: ${what}.${shown} Master units, the coordinate system of #face in every mascot file: put the mouth group into #face in place of the existing mouth, without a transform, and its clipPath (if any) into defs. The viewBox is the screen's outer box. See mouths/README.md.</desc>${m.clips.length ? `
  <defs>
    ${m.clips.join('\n    ')}
  </defs>` : ''}
      ${m.group}
</svg>
`;
}

let n = 0;
for (const expr of Object.keys(SPEAKING)) {
  for (const state of STATES) {
    writeFileSync(join(OUT, `${expr}_${state}.svg`), file(expr, state));
    n++;
  }
}
console.log(`built ${n} mouth files ->`, OUT);
