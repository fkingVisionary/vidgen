import {
  MOUTH_LEVEL,
  MOUTH_STATES,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_POSE_FILES,
  PRESENTER_POSES,
  PRESENTER_SPEAKING_EXPRESSIONS,
  type MouthState,
  type PresenterBeat,
  type PresenterExpression,
  type PresenterHeadExpression,
  type PresenterMouthKey,
  type PresenterPlacement,
  type PresenterPose,
  type PresenterPoseFile,
  type PresenterSpeakingExpression,
} from '@docengine/core';

/**
 * The presenter's rig (SW-006: the mascot comes only from its canonical
 * vector set). Pure: no React and no DOM, so the same code runs in the
 * render's browser tabs and in the unit tests.
 *
 * - The SVG files are parsed once per render tab (parseSvg) into plain trees.
 * - buildMascotRig checks them (vector only, the SPEC §7 layer ids) and
 *   collects what the composition draws: each pose's tree, each expression's
 *   #face (the master's for default, the head files' for the rest) and each
 *   talking mouth's #mouth, with the clip paths they need.
 * - The pivots are read from the master's own comments (SPEC §7).
 * - presenterTimeline turns the spec's track and mouth levels into what every
 *   frame shows: one pose and one face with its mouth state, never two at
 *   once (NARR-1: an expression change is a blink cut, a pose change a hard
 *   swap hidden by a squash, as cut-out cartoons change them), and the motion
 *   (head nods on emphasis, antenna spring sway, arm sway, breathing).
 *
 * Every number is in master units (the master's viewBox 0 0 1000 1400).
 *
 * An episode's frame render skips a connective segment by a hash of its data,
 * not of this code. A change here that a viewer could see needs a bump of
 * FRAME_RENDER_VERSION (modules/episode-media/src/presenter-spec.ts), or
 * segments already rendered keep the old picture.
 */

// ── SVG parsing ──────────────────────────────────────────────────────────────

export interface SvgElement {
  tag: string;
  attrs: Record<string, string>;
  children: SvgNode[];
}
export interface SvgComment {
  comment: string;
}
export interface SvgText {
  text: string;
}
export type SvgNode = SvgElement | SvgComment | SvgText;

export const isElement = (n: SvgNode): n is SvgElement => 'tag' in n;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (s: string, fail: (msg: string) => never) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z]+);|&/g, (m, ref: string | undefined) => {
    if (!ref) return fail("a bare '&'");
    if (ref.startsWith('#x')) return String.fromCodePoint(parseInt(ref.slice(2), 16));
    if (ref.startsWith('#')) return String.fromCodePoint(parseInt(ref.slice(1), 10));
    const e = ENTITIES[ref];
    if (e === undefined) return fail(`an unknown entity ${m}`);
    return e;
  });

const NAME = '[A-Za-z_][\\w.:-]*';
const OPEN = new RegExp(`<(${NAME})`, 'y');
const ATTR = new RegExp(`\\s+(${NAME})\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`, 'y');
const OPEN_END = /\s*(\/?)>/y;
const CLOSE = new RegExp(`</(${NAME})\\s*>`, 'y');

/**
 * A strict parser for the SVG files of the brand set: elements with quoted
 * attributes, comments, text, the XML declaration. A DOCTYPE (and with it
 * any custom entity) is refused. Whitespace-only text is dropped. Returns
 * the root <svg> element; throws on anything malformed.
 */
export function parseSvg(src: string, name = 'the SVG'): SvgElement {
  let i = 0;
  const fail = (msg: string): never => {
    throw new Error(`${name} is not well-formed SVG: ${msg} near offset ${i}`);
  };
  const doc: SvgElement = { tag: '#document', attrs: {}, children: [] };
  const stack: SvgElement[] = [doc];
  const top = () => stack[stack.length - 1]!;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const end = lt < 0 ? src.length : lt;
    if (end > i) {
      const raw = src.slice(i, end);
      if (raw.trim()) {
        if (stack.length === 1) fail('text outside the root element');
        top().children.push({ text: decodeEntities(raw, fail) });
      }
      i = end;
      continue;
    }
    if (src.startsWith('<!--', i)) {
      const close = src.indexOf('-->', i + 4);
      if (close < 0) fail('an unclosed comment');
      if (stack.length > 1) top().children.push({ comment: src.slice(i + 4, close) });
      i = close + 3;
    } else if (src.startsWith('<?', i)) {
      const close = src.indexOf('?>', i);
      if (close < 0) fail('an unclosed processing instruction');
      i = close + 2;
    } else if (src.startsWith('<![CDATA[', i)) {
      const close = src.indexOf(']]>', i);
      if (close < 0 || stack.length === 1) fail('a misplaced CDATA section');
      top().children.push({ text: src.slice(i + 9, close) });
      i = close + 3;
    } else if (src.startsWith('<!', i)) {
      fail('a DOCTYPE or other markup declaration');
    } else if (src[i + 1] === '/') {
      CLOSE.lastIndex = i;
      const m = CLOSE.exec(src) ?? fail('a malformed end tag');
      const open = stack.pop();
      if (!open || open === doc || open.tag !== m[1]) fail(`</${m[1]}> closes <${open?.tag ?? 'nothing'}>`);
      i = CLOSE.lastIndex;
    } else {
      OPEN.lastIndex = i;
      const m = OPEN.exec(src) ?? fail('a malformed start tag');
      const el: SvgElement = { tag: m[1]!, attrs: {}, children: [] };
      let j = OPEN.lastIndex;
      for (;;) {
        ATTR.lastIndex = j;
        const a = ATTR.exec(src);
        if (!a) break;
        if (a[1]! in el.attrs) fail(`a repeated attribute ${a[1]}`);
        el.attrs[a[1]!] = decodeEntities(a[2] ?? a[3] ?? '', fail);
        j = ATTR.lastIndex;
      }
      OPEN_END.lastIndex = j;
      const e = OPEN_END.exec(src) ?? fail(`a malformed <${el.tag}> tag`);
      if (stack.length === 1 && doc.children.length) fail('a second root element');
      top().children.push(el);
      if (!e[1]) stack.push(el);
      i = OPEN_END.lastIndex;
    }
  }
  if (stack.length > 1) fail(`an unclosed <${top().tag}>`);
  const root = doc.children[0];
  if (!root || !isElement(root) || root.tag !== 'svg') fail('the root element is not <svg>');
  return root as SvgElement;
}

/** Every element of a tree, depth first, the root included. */
export function* elements(root: SvgElement): Generator<SvgElement> {
  yield root;
  for (const c of root.children) if (isElement(c)) yield* elements(c);
}

/** The first element with an id (depth first), or null. */
export const findById = (root: SvgElement, id: string): SvgElement | null => {
  for (const el of elements(root)) if (el.attrs.id === id) return el;
  return null;
};

/** The ids an element's subtree refers to (url(#id), href="#id"). */
export const referencedIds = (root: SvgElement): Set<string> => {
  const out = new Set<string>();
  for (const el of elements(root)) {
    for (const [k, v] of Object.entries(el.attrs)) {
      if ((k === 'href' || k === 'xlink:href') && v.startsWith('#')) out.add(v.slice(1));
      for (const m of v.matchAll(/url\(\s*#([^)\s]+)\s*\)/g)) out.add(m[1]!);
    }
  }
  return out;
};

/** Structural equality of two trees (tags, attributes, elements and text; comments ignored). */
export const sameTree = (a: SvgElement, b: SvgElement): boolean => {
  if (a.tag !== b.tag) return false;
  const ak = Object.keys(a.attrs).sort();
  const bk = Object.keys(b.attrs).sort();
  if (ak.length !== bk.length || ak.some((k, i) => k !== bk[i] || a.attrs[k] !== b.attrs[k])) return false;
  const ac = a.children.filter((c) => !('comment' in c));
  const bc = b.children.filter((c) => !('comment' in c));
  if (ac.length !== bc.length) return false;
  return ac.every((c, i) => {
    const d = bc[i]!;
    if (isElement(c)) return isElement(d) && sameTree(c, d);
    return 'text' in c && 'text' in d && c.text === d.text;
  });
};

// ── Vector only ──────────────────────────────────────────────────────────────

/** Elements a mascot file may not contain: rasters, foreign content, scripts, styles. */
const FORBIDDEN = new Set(['image', 'foreignObject', 'script', 'style', 'iframe', 'video', 'audio', 'canvas', 'object', 'embed']);

/**
 * Why a parsed file is not a pure vector drawing (null: it is). The rig
 * never touches a raster: no <image>, no foreign content, no scripts or
 * styles, no data: URIs, no reference outside the file, no event handlers.
 */
export const vectorProblem = (root: SvgElement): string | null => {
  if (!root.attrs.viewBox) return 'it has no viewBox';
  for (const el of elements(root)) {
    if (FORBIDDEN.has(el.tag)) return `it contains <${el.tag}>`;
    for (const [k, v] of Object.entries(el.attrs)) {
      if (/^on/i.test(k)) return `it has an event handler (${k})`;
      if (/data:/i.test(v)) return 'it embeds a data: URI';
      if ((k === 'href' || k === 'xlink:href') && !v.startsWith('#')) return `it refers outside the file (${v})`;
      if (/url\(\s*(?!#)/.test(v)) return `it refers outside the file (${v})`;
    }
  }
  return null;
};

// ── The rig ──────────────────────────────────────────────────────────────────

export type Point = readonly [number, number];

/** The pivots of SPEC §7, as the master's own comments state them. */
export interface RigPivots {
  neck: Point;
  hips: Point;
  antennaRight: Point;
  antennaLeft: Point;
  shoulderRight: Point;
  shoulderLeft: Point;
  wristRight: Point;
  wristLeft: Point;
}

/** The layer ids every pose (and the master) must carry (SPEC §7): the rig moves these groups. */
export const RIG_LAYER_IDS = [
  'character',
  'backpack',
  'legs',
  'shoes',
  'body',
  'torso',
  'hood',
  'backpack-straps',
  'question-mark',
  'arm-right',
  'arm-left',
  'head',
  'antennae',
  'antenna-right',
  'antenna-left',
  'casing',
  'vents',
  'screen',
  'face',
  'brows',
  'eyes',
  'mouth',
] as const;

/** The groups the rig transforms each frame; none may carry a transform of its own. */
export const RIG_MOVING_IDS = ['backpack', 'body', 'backpack-straps', 'question-mark', 'arm-right', 'arm-left', 'head', 'antenna-right', 'antenna-left', 'prop-book'] as const;

/** Pivots a group's comments name: "rig pivot (neck): 500 766" or "rig pivots: shoulder 330 812, wrist 247 1004". */
export const commentPivots = (el: SvgElement): Record<string, Point> => {
  const out: Record<string, Point> = {};
  const num = '(-?\\d+(?:\\.\\d+)?)';
  for (const c of el.children) {
    if (!('comment' in c)) continue;
    const one = new RegExp(`rig pivot \\(([\\w-]+)\\):\\s*${num}\\s+${num}`).exec(c.comment);
    if (one) out[one[1]!] = [Number(one[2]), Number(one[3])];
    const many = /rig pivots:\s*([^.]*)/.exec(c.comment);
    if (many) {
      for (const part of many[1]!.split(',')) {
        const p = new RegExp(`^\\s*([\\w-]+)\\s+${num}\\s+${num}`).exec(part);
        if (p) out[p[1]!] = [Number(p[2]), Number(p[3])];
      }
    }
  }
  return out;
};

/** The rig pivots read from the master (throws when one is missing). */
export const readPivots = (master: SvgElement): RigPivots => {
  const at = (id: string, pivot: string): Point => {
    const el = findById(master, id);
    const p = el ? commentPivots(el)[pivot] : undefined;
    if (!p) throw new Error(`The mascot master has no "${pivot}" pivot in #${id}`);
    return p;
  };
  return {
    neck: at('head', 'neck'),
    hips: at('legs', 'hips'),
    antennaRight: at('antenna-right', 'base'),
    antennaLeft: at('antenna-left', 'base'),
    shoulderRight: at('arm-right', 'shoulder'),
    shoulderLeft: at('arm-left', 'shoulder'),
    wristRight: at('arm-right', 'wrist'),
    wristLeft: at('arm-left', 'wrist'),
  };
};

/** A group taken from a file with the definitions (clip paths) it refers to. */
export interface RigPart {
  group: SvgElement;
  defs: SvgElement[];
}

/** The SVG text of every file of the set. */
export interface MascotSources {
  master: string;
  heads: Record<PresenterHeadExpression, string>;
  poses: Record<PresenterPoseFile, string>;
  mouths: Record<PresenterMouthKey, string>;
}

export interface MascotRig {
  pivots: RigPivots;
  /** Each pose's whole drawing (front: the master). */
  poses: Record<PresenterPose, SvgElement>;
  /** Each expression's #face as its file draws it: the face at rest, with its approved mouth. */
  faces: Record<PresenterExpression, RigPart>;
  /** The talking mouths: each speaking expression's #mouth per state. */
  mouths: Record<PresenterSpeakingExpression, Record<MouthState, RigPart>>;
  /** Every definition a face or mouth needs, each id once (identical wherever it appears). */
  faceDefs: SvgElement[];
}

/** The definitions an element refers to, from its file's <defs> (transitively). */
const partOf = (file: SvgElement, group: SvgElement, what: string): RigPart => {
  const defs = new Map<string, SvgElement>();
  const pending = [...referencedIds(group)];
  while (pending.length) {
    const id = pending.pop()!;
    if (defs.has(id)) continue;
    const def = [...elements(file)].find((el) => el.attrs.id === id && el !== group);
    if (!def) throw new Error(`${what} refers to #${id}, which its file does not define`);
    defs.set(id, def);
    for (const more of referencedIds(def)) if (!defs.has(more)) pending.push(more);
  }
  return { group, defs: [...defs.values()] };
};

const childGroups = (el: SvgElement) => el.children.filter(isElement);

/** Parses and checks the vector set, and collects what the presenter draws. Throws a descriptive error on any problem. */
export function buildMascotRig(src: MascotSources): MascotRig {
  const parse = (text: string, what: string) => {
    if (typeof text !== 'string' || !/<svg[\s>]/.test(text)) throw new Error(`${what} is not an SVG file: the presenter draws the mascot only from its vector set`);
    const root = parseSvg(text, what);
    const problem = vectorProblem(root);
    if (problem) throw new Error(`${what} is not a pure vector drawing: ${problem}`);
    return root;
  };
  const master = parse(src.master, 'The mascot master');
  const pivots = readPivots(master);

  const poses = { front: master } as Record<PresenterPose, SvgElement>;
  for (const p of PRESENTER_POSE_FILES) poses[p] = parse(src.poses[p], `The pose "${p}"`);
  for (const p of PRESENTER_POSES) {
    const root = poses[p];
    for (const id of RIG_LAYER_IDS) if (!findById(root, id)) throw new Error(`The pose "${p}" has no #${id} layer`);
    for (const id of RIG_MOVING_IDS) {
      const el = findById(root, id);
      if (el?.attrs.transform) throw new Error(`The pose "${p}" transforms #${id} itself; the rig moves that group`);
    }
  }

  const faceOf = (file: SvgElement, what: string): RigPart => {
    const face = findById(file, 'face');
    if (!face) throw new Error(`${what} has no #face`);
    for (const id of ['brows', 'eyes', 'mouth']) {
      if (!childGroups(face).some((g) => g.attrs.id === id)) throw new Error(`${what}'s #face has no #${id} group`);
    }
    return partOf(file, face, `${what}'s face`);
  };
  const faces = { default: faceOf(master, 'The mascot master') } as Record<PresenterExpression, RigPart>;
  for (const e of PRESENTER_HEAD_EXPRESSIONS) faces[e] = faceOf(parse(src.heads[e], `The head "${e}"`), `The head "${e}"`);

  const mouths = {} as Record<PresenterSpeakingExpression, Record<MouthState, RigPart>>;
  for (const e of PRESENTER_SPEAKING_EXPRESSIONS) {
    mouths[e] = {} as Record<MouthState, RigPart>;
    for (const s of MOUTH_STATES) {
      const what = `The mouth "${e}_${s}"`;
      const file = parse(src.mouths[`${e}_${s}`], what);
      const group = childGroups(file).find((g) => g.attrs.id === 'mouth');
      if (!group) throw new Error(`${what} has no top-level <g id="mouth">`);
      mouths[e][s] = partOf(file, group, what);
    }
  }

  const faceDefs = new Map<string, SvgElement>();
  const parts = [...Object.values(faces), ...Object.values(mouths).flatMap((m) => Object.values(m))];
  for (const part of parts) {
    for (const def of part.defs) {
      const id = def.attrs.id!;
      const seen = faceDefs.get(id);
      if (seen && !sameTree(seen, def)) throw new Error(`Two files define #${id} differently`);
      faceDefs.set(id, def);
    }
  }
  return { pivots, poses, faces, mouths, faceDefs: [...faceDefs.values()] };
}

/** A face's #mouth group as its file draws it (the rest mouth). */
export const restMouth = (face: RigPart): SvgElement => childGroups(face.group).find((g) => g.attrs.id === 'mouth')!;

/** Each speaking expression's approved state: the mouth file that equals the face's own mouth (null: none does). */
export const approvedMouthState = (rig: MascotRig, e: PresenterSpeakingExpression): MouthState | null =>
  MOUTH_STATES.find((s) => sameTree(rig.mouths[e][s].group, restMouth(rig.faces[e]))) ?? null;

// ── Motion ───────────────────────────────────────────────────────────────────

/**
 * How the mascot changes his face and his pose (NARR-1; the owner on the guide v6 sample: "it feels weird when we fade
 * between his faces instead of like closing his eyes then opening them in a different pose"). Never a fade: every
 * frame shows one face and one pose, whole.
 *
 * - An expression change is a blink cut: his eyes close over two frames, the face swaps on a fully shut frame (the
 *   second of two), and they open in the new face over two more, open on the third (about 0.2 s). The shape is the
 *   living narrator's natural blink (narrator-motion.ts LIVING_MOTION.blinkShape), so a blink cut reads as a blink.
 * - A pose change is a hard swap hidden by motion: his eyes close and the figure squashes down about its soles (4% of
 *   its height, a little wider) over three frames, the pose (and the face, if it changes too) swaps on the squash's
 *   low point, and he springs back up past his height (a 1.2% stretch, a little narrower) and settles over four
 *   more, his eyes opening as he rises (8 frames, about 0.27 s).
 *
 * Each list is one value per frame of the change, from `lead` frames before the swap (the swap is the frame at index
 * `lead`, the first to show the new face or pose).
 */
export const RIG_CHANGES = {
  face: {
    lead: 2,
    /** How far shut his eyes are (1 shut). */
    eyes: [0.5, 1, 1, 0.55, 0.2],
    /** The figure's dip, a share of its height (positive: squashed down; negative: stretched up). */
    dip: [0, 0, 0, 0, 0],
  },
  pose: {
    lead: 3,
    eyes: [0, 0.5, 1, 1, 0.55, 0.2, 0, 0],
    dip: [0.01, 0.024, 0.036, 0.04, 0.012, -0.012, -0.008, -0.003],
  },
  /** A squash widens the figure by this share of its dip, and a stretch narrows it as much. */
  widen: 0.5,
  /** Shut eyes keep this share of their height (narrator-motion.ts's blink shuts them as far). */
  eyesShut: 0.1,
} as const;

/** The rig's motion and timing constants. */
export const PRESENTER_MOTION = {
  /** Head nod on emphasis: at most this tilt (degrees) about the neck. */
  nodDeg: 2,
  /** A nod's shape: a swing with this period, decaying with this time constant (frames). */
  nodPeriodFrames: 18,
  nodDecayFrames: 9,
  /** Emphasis: an open mouth after at least this many frames without one; nods at least this far apart (frames). */
  emphasisQuietFrames: 9,
  nodSpacingFrames: 30,
  /** Antenna sway: at most this angle (degrees); an idle sway plus a spring that lags the head. */
  antennaDeg: 4,
  antennaIdleDeg: 1.3,
  antennaIdlePeriodSec: [2.6, 2.9] as const,
  antennaSpringHz: [1.3, 1.45] as const,
  antennaDamping: 0.22,
  /** Breathing: the torso's scaleY about the hips, 1 → 1 + breathScale at breathHz. */
  breathHz: 0.25,
  breathScale: 0.008,
} as const;

/** How a pose's arms move: idle sway amplitudes (degrees, outward positive), or following the head (hands on the casing). */
export interface ArmPolicy {
  right: number;
  left: number;
  periodSec: number;
  /** The arms ride the head's nod about the neck instead of swaying (their hands rest on the casing). */
  followHead?: boolean;
  /** Extra outward lift of an arm on each nod (degrees): a presenting gesture. */
  gestureRight?: number;
  gestureLeft?: number;
}

export const ARM_POLICIES: Record<PresenterPose, ArmPolicy> = {
  front: { right: 0.8, left: 0.8, periodSec: 3.4 },
  presenting: { right: 0.6, left: 1.2, periodSec: 3.2, gestureLeft: 2 },
  investigating: { right: 0.6, left: 1.2, periodSec: 3.8 },
  // The hands hold the book: arms and book ride the breath together, without sway.
  reading_question: { right: 0, left: 0, periodSec: 4 },
  shocked: { right: 0, left: 0, periodSec: 4, followHead: true },
  shrug_laugh: { right: 1.4, left: 1.4, periodSec: 1.4 },
};

/**
 * The rig's amplitudes: PRESENTER_MOTION's by default. The narrator's living motion (SW-031, narrator-motion.ts)
 * draws the same nods, antennae and breath larger, since at his size the presenter's full-frame angles are a pixel.
 */
export interface RigAmplitudes {
  nodDeg: number;
  antennaDeg: number;
  antennaIdleDeg: number;
  breathScale: number;
}

/** The rig's angles and breath at one frame. */
export interface RigMotion {
  /** Head tilt about the neck, degrees (clockwise on screen positive). */
  head: number;
  antennaRight: number;
  antennaLeft: number;
  /** Torso scaleY about the hips. */
  breath: number;
  /** 0..1 envelope of the current nods (for gestures). */
  nodLift: number;
}

/** Frames where an emphasis starts: an open mouth after a quiet stretch, nods kept apart. */
export const emphasisFrames = (levels: Uint8Array): number[] => {
  const out: number[] = [];
  let sinceOpen = Infinity;
  for (let f = 0; f < levels.length; f++) {
    if (levels[f] === MOUTH_LEVEL.open) {
      const last = out[out.length - 1];
      if (sinceOpen >= PRESENTER_MOTION.emphasisQuietFrames && (last === undefined || f - last >= PRESENTER_MOTION.nodSpacingFrames)) out.push(f);
      sinceOpen = 0;
    } else sinceOpen++;
  }
  return out;
};

/** A nod's swing k frames after its start, peaking at 1. */
const nodShape = (() => {
  const { nodPeriodFrames: T, nodDecayFrames: tau } = PRESENTER_MOTION;
  const raw = (k: number) => (k < 0 ? 0 : Math.sin((2 * Math.PI * k) / T) * Math.exp(-k / tau));
  let peak = 0;
  for (let k = 0; k < T; k += 0.05) peak = Math.max(peak, raw(k));
  return (k: number) => (k < 0 || k > 4 * T ? 0 : raw(k) / peak);
})();

const clampAbs = (x: number, max: number) => Math.max(-max, Math.min(max, x));

/**
 * The rig's motion for every frame of a scene (computed once; frames render
 * in any order). Frame 0 is the drawing exactly as its file has it: every
 * angle starts at zero and the breath at 1.
 */
export function rigMotion(levels: Uint8Array, frames: number, fps: number, amp: RigAmplitudes = PRESENTER_MOTION): RigMotion[] {
  const M = PRESENTER_MOTION;
  const nods = emphasisFrames(levels);
  const head = new Float64Array(frames);
  const lift = new Float64Array(frames);
  nods.forEach((start, n) => {
    const dir = n % 2 === 0 ? 1 : -1;
    for (let f = start; f < Math.min(frames, start + 4 * M.nodPeriodFrames); f++) {
      const s = nodShape(f - start);
      head[f]! += dir * amp.nodDeg * s;
      lift[f] = Math.max(lift[f]!, Math.max(0, s));
    }
  });
  for (let f = 0; f < frames; f++) head[f] = clampAbs(head[f]!, amp.nodDeg);

  // Antennae: a damped spring per antenna, driven by the head's angular acceleration (they lag the nod), plus an idle sway.
  const dt = 1 / fps;
  const spring = (hz: number) => {
    const w = 2 * Math.PI * hz;
    const out = new Float64Array(frames);
    let x = 0;
    let v = 0;
    for (let f = 0; f < frames; f++) {
      const prev = f > 0 ? head[f - 1]! : 0;
      const prev2 = f > 1 ? head[f - 2]! : prev;
      const acc = (head[f]! - 2 * prev + prev2) / (dt * dt);
      // Semi-implicit Euler: stable at these rates.
      v += (-w * w * x - 2 * M.antennaDamping * w * v - acc) * dt;
      x += v * dt;
      out[f] = x;
    }
    return out;
  };
  const springR = spring(M.antennaSpringHz[0]);
  const springL = spring(M.antennaSpringHz[1]);
  const out: RigMotion[] = [];
  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    const idleR = amp.antennaIdleDeg * Math.sin((2 * Math.PI * t) / M.antennaIdlePeriodSec[0]);
    const idleL = -amp.antennaIdleDeg * Math.sin((2 * Math.PI * t) / M.antennaIdlePeriodSec[1]);
    out.push({
      head: head[f]!,
      antennaRight: clampAbs(idleR + springR[f]!, amp.antennaDeg),
      antennaLeft: clampAbs(idleL + springL[f]!, amp.antennaDeg),
      breath: 1 + (amp.breathScale / 2) * (1 - Math.cos(2 * Math.PI * M.breathHz * t)),
      nodLift: lift[f]!,
    });
  }
  return out;
}

/** A pose's arm angles (degrees, outward positive) at a time, from its policy. */
export const armAngles = (pose: PresenterPose, t: number, motion: Pick<RigMotion, 'nodLift'>): { right: number; left: number } => {
  const p = ARM_POLICIES[pose];
  if (p.followHead) return { right: 0, left: 0 };
  const s = Math.sin((2 * Math.PI * t) / p.periodSec);
  return { right: p.right * s + (p.gestureRight ?? 0) * motion.nodLift, left: p.left * s + (p.gestureLeft ?? 0) * motion.nodLift };
};

// ── Track ────────────────────────────────────────────────────────────────────

/** A beat on the frame clock, with the face it shows (a neutral beat with speech: the default face). */
export interface TimelineBeat {
  from: number;
  face: PresenterExpression;
  pose: PresenterPose;
}

/** The face drawn at a frame: the expression and its mouth (null: at rest, the face as its file draws it). */
export interface FaceLayer {
  expression: PresenterExpression;
  mouth: MouthState | null;
}

/** The figure's squash about its soles: its width and height scales (1, 1: as drawn). */
export interface RigSquash {
  x: number;
  y: number;
}

export const NO_SQUASH: RigSquash = Object.freeze({ x: 1, y: 1 });

export interface PresenterFrame {
  /** The one pose drawn, whole. */
  pose: PresenterPose;
  /** The one face drawn, whole, with its mouth. */
  face: FaceLayer;
  /** How far shut his eyes are for a change (RIG_CHANGES; 0 open): a blink cut's or a pose change's. */
  eyes: number;
  /** The figure's squash for a pose change (NO_SQUASH otherwise). */
  squash: RigSquash;
  motion: RigMotion;
}

/** The frame at a scene time (ms), as the render's timing places it. */
const msFrame = (ms: number, fps: number) => Math.round((ms * fps) / 1000);

const isSpeech = (level: number | undefined) => level !== undefined && level <= MOUTH_LEVEL.open;

/** The beats on the frame clock; neutral beats that carry speech take the default face (neutral never speaks). */
export const timelineBeats = (track: readonly PresenterBeat[], levels: Uint8Array, frames: number, fps: number): TimelineBeat[] =>
  track.map((b, i) => {
    const from = i === 0 ? 0 : Math.min(frames, msFrame(b.fromMs, fps));
    const to = i + 1 < track.length ? Math.min(frames, msFrame(track[i + 1]!.fromMs, fps)) : frames;
    let face: PresenterExpression = b.expression;
    if (face === 'neutral') {
      for (let f = from; f < to; f++) {
        if (isSpeech(levels[f])) {
          face = 'default';
          break;
        }
      }
    }
    return { from, face, pose: b.pose };
  });

/** The mouth an expression shows at a level: null at rest (and for neutral, which never speaks). */
export const mouthFor = (expression: PresenterExpression, level: number | undefined): MouthState | null => {
  if (!isSpeech(level) || expression === 'neutral') return null;
  return MOUTH_STATES[level as 0 | 1 | 2];
};

/**
 * The #face a face layer draws. At rest (mouth null) it is the expression's
 * #face exactly as its file has it: the same parsed tree, approved mouth and
 * all (none for neutral and skeptical). While the face talks, it is a copy
 * with the mouth state's #mouth in place of the face's own; the talking mouth
 * files are a temporary state over the approved art, never the art at rest.
 */
export const faceTree = (rig: MascotRig, layer: Pick<FaceLayer, 'expression' | 'mouth'>): SvgElement => {
  const face = rig.faces[layer.expression].group;
  if (layer.mouth === null || layer.expression === 'neutral') return face;
  const mouth = rig.mouths[layer.expression][layer.mouth].group;
  return { ...face, children: face.children.map((c) => (isElement(c) && c.attrs.id === 'mouth' ? mouth : c)) };
};

export interface PresenterTimeline {
  frames: number;
  fps: number;
  beats: TimelineBeat[];
  /** One level per frame (rest past the spec's levels). */
  levels: Uint8Array;
  motion: RigMotion[];
}

/** Everything the presenter shows over a scene of `frames` frames (computed once per scene); `amp`: the rig's amplitudes (default PRESENTER_MOTION's). */
export function presenterTimeline(track: readonly PresenterBeat[], encodedLevels: Uint8Array, frames: number, fps: number, amp?: RigAmplitudes): PresenterTimeline {
  const levels = new Uint8Array(frames).fill(MOUTH_LEVEL.rest);
  levels.set(encodedLevels.subarray(0, frames));
  const beats = timelineBeats(track, levels, frames, fps);
  return { frames, fps, beats, levels, motion: rigMotion(levels, frames, fps, amp) };
}

/** The index of the beat a frame falls in. */
const beatAt = (beats: readonly TimelineBeat[], frame: number) => {
  let i = 0;
  while (i + 1 < beats.length && beats[i + 1]!.from <= frame) i++;
  return i;
};

/**
 * A fade's weight k frames into an n-frame transition: (k + 1) / (n + 1),
 * so each of the n frames is a blend and the frame after is the new state.
 */
export const fadeWeight = (k: number, n: number) => (k < 0 ? 0 : k >= n ? 1 : (k + 1) / (n + 1));

/** A change of the mascot on the frame clock: `at` is the swap, the first frame to show the new face or pose. */
export interface RigChange {
  at: number;
  /** pose: the pose changes (the face may change with it, on the same swap); face: only the expression. */
  kind: keyof Pick<typeof RIG_CHANGES, 'face' | 'pose'>;
}

/** The frames a change shows: from its lead-in to its last frame, both included. */
export const changeSpan = (c: RigChange): { from: number; to: number } => {
  const shape = RIG_CHANGES[c.kind];
  return { from: c.at - shape.lead, to: c.at - shape.lead + shape.eyes.length - 1 };
};

const changesOf = new WeakMap<readonly TimelineBeat[], RigChange[]>();

/**
 * The changes a timeline's beats make, in time order: wherever the beat shown changes its face or its pose (a beat
 * another one replaces on the same frame, or one at or past the timeline's end, is never shown and changes nothing).
 * One swap per change: a beat that changes the pose and the face is one pose change.
 */
export const rigChanges = (beats: readonly TimelineBeat[], frames: number): RigChange[] => {
  const cached = changesOf.get(beats);
  if (cached) return cached.filter((c) => c.at < frames);
  const out: RigChange[] = [];
  let shown = beats[0];
  for (let j = 1; j < beats.length; j++) {
    const b = beats[j]!;
    if (beats[j + 1] && beats[j + 1]!.from <= b.from) continue;
    if (shown && b.from > 0 && (b.pose !== shown.pose || b.face !== shown.face)) out.push({ at: b.from, kind: b.pose !== shown.pose ? 'pose' : 'face' });
    shown = b;
  }
  changesOf.set(beats, out);
  return out.filter((c) => c.at < frames);
};

/** The changes whose frames include `frame`, each with how far into it the frame is (k: 0 at the swap). */
const changesAt = (changes: readonly RigChange[], frame: number): { change: RigChange; k: number }[] => {
  const out: { change: RigChange; k: number }[] = [];
  for (const change of changes) {
    const span = changeSpan(change);
    if (span.from > frame) break;
    if (frame <= span.to) out.push({ change, k: frame - change.at });
  }
  return out;
};

/** The squash of a figure that dips by `dip` (a share of its height; negative: stretched up). */
export const squashOf = (dip: number): RigSquash => (dip === 0 ? NO_SQUASH : { x: 1 + RIG_CHANGES.widen * dip, y: 1 - dip });

/**
 * What a frame shows: one pose, one face (with the mouth its level gives that face), the eyes a change shuts and the
 * squash a pose change makes. Changes never overlap when their beats are further apart than a change lasts (the
 * planner keeps them seconds apart); closer ones keep his eyes shut from one swap to the next (each swap still on a
 * shut frame), and the figure squashes for the nearest pose change only.
 */
export function presenterFrame(tl: PresenterTimeline, frame: number): PresenterFrame {
  const f = Math.max(0, Math.min(tl.frames - 1, frame));
  const beat = tl.beats[beatAt(tl.beats, f)]!;
  let eyes = 0;
  let squash: { k: number; dip: number } | null = null;
  const here = changesAt(rigChanges(tl.beats, tl.frames), f);
  for (const { change, k } of here) {
    const shape = RIG_CHANGES[change.kind];
    eyes = Math.max(eyes, shape.eyes[k + shape.lead] ?? 0);
    const dip = shape.dip[k + shape.lead] ?? 0;
    if (dip !== 0 && (!squash || Math.abs(k) <= Math.abs(squash.k))) squash = { k, dip };
  }
  // Between two swaps whose changes overlap, his eyes stay shut: one long blink, not a flutter.
  if (here.some((c) => c.k > 0) && here.some((c) => c.k < 0)) eyes = 1;
  return { pose: beat.pose, face: { expression: beat.face, mouth: mouthFor(beat.face, tl.levels[f]) }, eyes, squash: squash ? squashOf(squash.dip) : NO_SQUASH, motion: tl.motion[f]! };
}

// ── Transforms ───────────────────────────────────────────────────────────────

const n4 = (x: number) => +x.toFixed(4);

/** The rig's transform (SVG transform attribute) of each moving group of a pose at a frame. */
export function rigTransforms(pivots: RigPivots, pose: PresenterPose, motion: RigMotion, t: number): Record<(typeof RIG_MOVING_IDS)[number], string> {
  const { neck, hips, antennaRight, antennaLeft, shoulderRight, shoulderLeft } = pivots;
  const s = motion.breath;
  // The torso stretches about the hips; what sits on it rides up with it.
  const rise = (y: number) => n4((hips[1] - y) * (s - 1));
  const breathe = `translate(0 ${n4(hips[1] * (1 - s))}) scale(1 ${n4(s)})`;
  const head = `translate(0 ${-rise(neck[1])}) rotate(${n4(motion.head)} ${neck[0]} ${neck[1]})`;
  const policy = ARM_POLICIES[pose];
  const arms = armAngles(pose, t, motion);
  const arm = (shoulder: Point, deg: number) => `translate(0 ${-rise(shoulder[1])}) rotate(${n4(deg)} ${shoulder[0]} ${shoulder[1]})`;
  return {
    backpack: breathe,
    body: breathe,
    'backpack-straps': breathe,
    'question-mark': breathe,
    head,
    // Outward is clockwise for the right arm (viewer left), anticlockwise for the left.
    'arm-right': policy.followHead ? head : arm(shoulderRight, arms.right),
    'arm-left': policy.followHead ? head : arm(shoulderLeft, -arms.left),
    'prop-book': `translate(0 ${-rise(shoulderRight[1])})`,
    'antenna-right': `rotate(${n4(motion.antennaRight)} ${antennaRight[0]} ${antennaRight[1]})`,
    'antenna-left': `rotate(${n4(motion.antennaLeft)} ${antennaLeft[0]} ${antennaLeft[1]})`,
  };
}

// ── Placement ────────────────────────────────────────────────────────────────

/** The master canvas (viewBox 0 0 1000 1400): the figure spans y 90 (antenna tops) to 1360 (soles). */
export const MASCOT_CANVAS = { width: 1000, height: 1400, top: 90, soles: 1360 } as const;

export const PRESENTER_LAYOUT = {
  /** The figure's height at scale 1, a fraction of the frame's height. */
  figure: 0.86,
  /** Where the soles rest, a fraction of the frame's height. */
  floor: 0.965,
  /** The figure's centre for each placement, a fraction of the frame's width. */
  centre: { left: 0.26, center: 0.5, right: 0.74 } satisfies Record<PresenterPlacement, number>,
  /** The canvas never grows wider than this fraction of the frame (portrait frames). */
  maxWidth: 0.92,
} as const;

/** Where the master canvas sits in the frame (px). */
export const mascotBox = (width: number, height: number, placement: PresenterPlacement, scale: number) => {
  const L = PRESENTER_LAYOUT;
  const C = MASCOT_CANVAS;
  const px = Math.min((L.figure * height * scale) / (C.soles - C.top), (L.maxWidth * width) / C.width);
  const w = C.width * px;
  const h = C.height * px;
  const cx = Math.min(width - w / 2, Math.max(w / 2, L.centre[placement] * width));
  return { left: cx - w / 2, top: L.floor * height - C.soles * px, width: w, height: h, unit: px };
};

// ── The sticker halo (SW-013) ────────────────────────────────────────────────

/**
 * The boards' white sticker halo, drawn round the whole figure whenever it
 * stands on a near-black backdrop (SW-013: presentation only, never part of
 * the SVGs). As the brand's review sheets make it: the art's alpha blurred by
 * 0.6 of the halo width and cut at 6/255, the halo width being 1/85 of the
 * art's width (here the master canvas, in master units).
 */
export const HALO = {
  widthUnits: MASCOT_CANVAS.width / 85,
  blurOfWidth: 0.6,
  cut: 6 / 255,
  /** The cut's ramp (alpha per unit of blurred alpha): steep, but antialiased. */
  slope: 30,
  /** A backdrop is near-black when its mean luma (Rec. 709, 0..255) behind the figure is at most this. */
  nearBlackLuma: 40,
} as const;

/** The figure's extent on the master canvas (arms, props and antennae included), master units. */
export const FIGURE_BOX = { x0: 130, y0: 80, x1: 870, y1: 1360 } as const;

/** The mean Rec. 709 luma (0..255) of RGBA pixels, weighted by their alpha over black. */
export const meanLuma = (rgba: ArrayLike<number>): number => {
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    sum += ((0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!) * rgba[i + 3]!) / 255;
    n++;
  }
  return n ? sum / n : 0;
};

/** Whether the figure needs its sticker halo on a backdrop of this mean luma behind it. */
export const needsHalo = (luma: number): boolean => luma <= HALO.nearBlackLuma;

