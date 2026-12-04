// Shared tables and helpers for the talking mouths (../mouths/, see ../mouths/README.md):
// which expressions speak, which state is each expression's approved mouth, verbatim markup
// extraction, and a head with a chosen mouth state swapped into #face (for the sheet and the checks).
// Used by build_mouths.mjs, verify_mouths.mjs and sheet_mouths.mjs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MASCOT, HEADS } from './lib.mjs';

export const MOUTHS = join(MASCOT, 'mouths');
export const STATES = ['closed', 'half', 'open'];
// The speaking expressions, in sheet order. `approved` is the state that IS the approved mouth
// (byte for byte), so a frame at rest shows the approved art. It is null for skeptical: its approved
// face is mouthless, so none of its states is its approved mouth and its rest is the head's own empty
// mouth; its closed state is a drawn flat line, shown only between words (SW-014, option (b)). Neutral
// is mouthless and never speaks: a neutral beat with speech is spoken with the default face. `round`:
// the shocked O has no corners; its states share their widest points instead.
export const SPEAKING = {
  default: { approved: 'open', source: 'mascot_front.svg' },
  excited: { approved: 'open', source: 'heads/head_excited.svg' },
  shocked: { approved: 'open', source: 'heads/head_shocked.svg', round: true },
  thinking: { approved: 'closed', source: 'heads/head_thinking.svg' },
  investigating: { approved: 'closed', source: 'heads/head_investigating.svg' },
  skeptical: { approved: null, source: 'heads/head_skeptical.svg' },
};
export const EXPRESSIONS = Object.keys(SPEAKING);
export const mouthPath = (expr, state) => join(MOUTHS, `${expr}_${state}.svg`);
// Every mouth file previews in the screen's outer box (master units, SPEC §3).
export const VIEWBOX = '282 317 498 393';

export const readSource = (expr) => readFileSync(join(MASCOT, SPEAKING[expr].source), 'utf8');

/** End offset of the <g> element that starts at `start` (self-closing or not). */
export function groupSpan(s, start) {
  const re = /<g\b[^>]*?(\/?)>|<\/g>/g;
  re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(s))) {
    if (m[0] === '</g>') { depth--; if (depth === 0) return re.lastIndex; }
    else if (!m[1]) depth++;
    else if (depth === 0) return re.lastIndex;
  }
  throw new Error(`unbalanced <g> at ${start}`);
}
/** The <g id="…"> element, verbatim. */
export function grab(s, id) {
  const i = s.search(new RegExp(`<g id="${id}"[\\s/>]`));
  if (i < 0) throw new Error(`missing group ${id}`);
  return s.slice(i, groupSpan(s, i));
}
/** The <clipPath id="…"> element, verbatim. */
export function grabClip(s, id) {
  const m = s.match(new RegExp(`<clipPath id="${id}">[\\s\\S]*?</clipPath>`));
  if (!m) throw new Error(`missing clipPath ${id}`);
  return m[0];
}
/** The clipPath elements a piece of markup references, verbatim from `src`. */
export const clipsFor = (src, markup) => [...markup.matchAll(/url\(#([^)]+)\)/g)].map((m) => grabClip(src, m[1]));

/** The approved mouth of an expression: its <g id="mouth"> and the clipPaths it uses, verbatim. */
export function approvedMouth(expr) {
  const src = readSource(expr);
  const group = grab(grab(src, 'face'), 'mouth');
  return { group, clips: clipsFor(src, group) };
}
/**
 * The two corners of a mouth: the start of its outline (the line, or the cavity) and the end of the
 * outline's first segment. Every cornered mouth is drawn from its left corner along its top edge to its
 * right corner. Null for an empty mouth.
 */
export function cornersOf(group) {
  const d = (group.match(/ d="([^"]+)"/) || [])[1];
  if (!d) return null;
  const [, start, cmd, rest] = d.match(/^M ([-\d. ]+?) ([CL]) ([^CLZ]+)/);
  const n = rest.split(/[ ,]+/).filter(Boolean).map(Number);
  const end = cmd === 'C' ? n.slice(4, 6) : n.slice(0, 2);
  return [start.split(' ').map(Number), end];
}
/** A mouth file's <g id="mouth"> and its clipPaths. */
export function readMouth(expr, state, path = mouthPath(expr, state)) {
  const src = readFileSync(path, 'utf8');
  const group = grab(src, 'mouth');
  return { src, group, clips: clipsFor(src, group) };
}

/**
 * The 600 x 600 head file of an expression as approved. The default face has no head file: it is the
 * master's #face (and its clip) in the shared head, which is identical in every head file (SPEC §9).
 */
export function approvedHead(expr) {
  if (expr !== 'default') return readSource(expr);
  const neutral = readFileSync(join(HEADS, 'head_neutral.svg'), 'utf8');
  const master = readSource('default');
  const face = grab(master, 'face');
  return neutral.replace(grab(neutral, 'face'), face)
    .replace('</defs>', `  ${clipsFor(master, face).join('\n    ')}\n  </defs>`)
    .replace(/head - neutral/, 'head - default (the master face)');
}
/** A head SVG with the given mouth (group + clips) in place of the approved mouth. */
export function withMouth(headSvg, expr, mouth) {
  const approved = approvedMouth(expr);
  const out = headSvg.replace(approved.group, mouth.group);
  if (out === headSvg && approved.group !== mouth.group) throw new Error(`no approved mouth to replace in ${expr}`);
  // The approved state's clip is already in the head's defs; add only the clips it lacks.
  const add = mouth.clips.filter((c) => !out.includes(c.slice(0, c.indexOf('>') + 1)));
  return add.length ? out.replace('</defs>', `  ${add.join('\n    ')}\n  </defs>`) : out;
}
/** The head of `expr` wearing mouth state `state` read from ../mouths (or `dir`). */
export const headWith = (expr, state, dir) =>
  withMouth(approvedHead(expr), expr, readMouth(expr, state, dir ? join(dir, `${expr}_${state}.svg`) : undefined));
