import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeMouthLevels,
  decodeMouthLevels,
  MOUTH_LEVEL,
  MOUTH_STATES,
  PRESENTER_EXPRESSIONS,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_MOUTH_KEYS,
  PRESENTER_POSE_FILES,
  PRESENTER_POSES,
  PRESENTER_SPEAKING_EXPRESSIONS,
  type PresenterBeat,
  type PresenterExpression,
} from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  approvedMouthState,
  buildMascotRig,
  commentPivots,
  elements,
  emphasisFrames,
  faceTree,
  changeSpan,
  FIGURE_BOX,
  findById,
  HALO,
  isElement,
  mascotBox,
  MASCOT_CANVAS,
  meanLuma,
  needsHalo,
  type MascotSources,
  mouthFor,
  NO_SQUASH,
  parseSvg,
  PRESENTER_MOTION,
  presenterFrame,
  type PresenterFrame,
  presenterTimeline,
  type PresenterTimeline,
  readPivots,
  referencedIds,
  restMouth,
  RIG_CHANGES,
  rigChanges,
  RIG_LAYER_IDS,
  rigMotion,
  rigTransforms,
  sameTree,
  type SvgNode,
  vectorProblem,
} from './mascot-rig.ts';
import { LIVELY_MOUTH_RULE, shiftTimings, timedMouthLevels } from '../mouth.ts';

/**
 * The presenter's rig against the canonical vector set in brand/say-what/mascot
 * (SW-006, SW-013): the layer ids and pivots of SPEC.md §7, the faces of every
 * expression, the talking mouths (mouths/README.md), the vector-only rule, and
 * the timeline the composition draws (rest versus closed, the blink cut and
 * the pose change's squash, never a fade (NARR-1), the motion's bounds).
 */

const MASCOT = fileURLToPath(new URL('../../../../brand/say-what/mascot/', import.meta.url));
const read = (rel: string) => readFileSync(join(MASCOT, rel), 'utf8');

const sources = (): MascotSources => ({
  master: read('mascot_front.svg'),
  heads: Object.fromEntries(PRESENTER_HEAD_EXPRESSIONS.map((e) => [e, read(`heads/head_${e}.svg`)])) as MascotSources['heads'],
  poses: Object.fromEntries(PRESENTER_POSE_FILES.map((p) => [p, read(`poses/pose_${p}.svg`)])) as MascotSources['poses'],
  mouths: Object.fromEntries(PRESENTER_MOUTH_KEYS.map((k) => [k, read(`mouths/${k}.svg`)])) as MascotSources['mouths'],
});

const rig = buildMascotRig(sources());

/** The four brand colours and the two approved cel-shades (SPEC §6). */
const PALETTE = new Set(['#FFD700', '#FFFFFF', '#0B0B0E', '#E53935', '#F2AE00', '#D4DEE8']);

/** SPEC.md §7, and its "Master paint order" block. */
const specSection = () => {
  const spec = readFileSync(join(MASCOT, 'SPEC.md'), 'utf8');
  return spec.slice(spec.indexOf('## 7. Layers, ids and rig'), spec.indexOf('## 8.'));
};
const specRigBlock = () => {
  const block = /```\n([\s\S]*?)```/.exec(specSection());
  if (!block) throw new Error('SPEC.md §7 has no paint-order block');
  return block[1]!;
};

describe('parseSvg', () => {
  it('parses every SVG of the mascot set', () => {
    const files = (dir: string): string[] =>
      readdirSync(join(MASCOT, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'build' ? [] : files(join(dir, e.name))) : e.name.endsWith('.svg') ? [join(dir, e.name)] : []));
    const all = files('.');
    expect(all.length).toBeGreaterThanOrEqual(1 + 6 + 3 + 5 + 18);
    for (const f of all) {
      const root = parseSvg(read(f), f);
      expect(root.tag).toBe('svg');
      expect(vectorProblem(root)).toBeNull();
    }
  });

  it('keeps comments, decodes entities and refuses malformed markup', () => {
    const root = parseSvg('<?xml version="1.0"?>\n<svg viewBox="0 0 1 1"><g id="a"><!-- rig pivot (x): 1 2 --><title>A &amp; B &#x41;</title></g></svg>');
    const g = findById(root, 'a')!;
    expect(commentPivots(g)).toEqual({ x: [1, 2] });
    const title = g.children.find(isElement)!;
    expect(title.children).toEqual([{ text: 'A & B A' }]);
    for (const bad of [
      '<svg viewBox="0 0 1 1"><g></svg>',
      '<svg viewBox="0 0 1 1"><g/></g></svg>',
      '<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 1 1"/>',
      '<svg viewBox="0 0 1 1">A & B</svg>',
      '<svg viewBox="0 0 1 1" a="1" a="2"/>',
      '<svg viewBox="0 0 1 1"/><svg/>',
      '<html/>',
      'not markup',
    ]) {
      expect(() => parseSvg(bad)).toThrow(/not well-formed SVG/);
    }
  });
});

describe('the rig reads the master', () => {
  it('has every layer id of SPEC §7, in every pose and the master', () => {
    // Every layer the rig moves is one SPEC §7 names (in its paint-order block, or "#character" around it).
    const named = [...specSection().matchAll(/\b([a-z]+(?:-[a-z0-9]+)*)\b/g)].map((m) => m[1]!);
    for (const id of RIG_LAYER_IDS) expect(named).toContain(id);
    for (const pose of PRESENTER_POSES) {
      for (const id of RIG_LAYER_IDS) expect(findById(rig.poses[pose], id), `${pose} #${id}`).not.toBeNull();
    }
  });

  it("reads the pivots from the master's comments, and they are SPEC §7's", () => {
    const block = specRigBlock();
    const at = (re: RegExp) => {
      const m = re.exec(block);
      if (!m) throw new Error(`SPEC §7 does not state ${re}`);
      return [Number(m[1]), Number(m[2])];
    };
    const spec = {
      hips: at(/pivot hips (\d+) (\d+)/),
      neck: at(/pivot neck (\d+) (\d+)/),
      shoulderRight: at(/arm-right\s.*shoulder (\d+) (\d+)/),
      wristRight: at(/arm-right\s.*wrist (\d+) (\d+)/),
      shoulderLeft: at(/arm-left\s.*shoulder (\d+) (\d+)/),
      wristLeft: at(/arm-left\s.*wrist (\d+) (\d+)/),
      antennaRight: at(/antenna-right \(pivot (\d+) (\d+)\)/),
      antennaLeft: at(/antenna-left \(pivot (\d+) (\d+)\)/),
    };
    expect(readPivots(rig.poses.front)).toEqual(spec);
    expect(rig.pivots).toEqual(spec);
    expect(spec).toMatchObject({ neck: [500, 766], hips: [500, 1056], shoulderRight: [330, 812], shoulderLeft: [670, 812], antennaRight: [462, 300], antennaLeft: [538, 300] });
  });

  it('finds the same pivots in every pose: the neck, the shoulders and the antenna bases', () => {
    for (const pose of PRESENTER_POSE_FILES) {
      const root = rig.poses[pose];
      expect(commentPivots(findById(root, 'head')!).neck, pose).toEqual(rig.pivots.neck);
      expect(commentPivots(findById(root, 'antenna-right')!).base, pose).toEqual(rig.pivots.antennaRight);
      expect(commentPivots(findById(root, 'antenna-left')!).base, pose).toEqual(rig.pivots.antennaLeft);
      expect(commentPivots(findById(root, 'arm-right')!).shoulder, pose).toEqual(rig.pivots.shoulderRight);
      expect(commentPivots(findById(root, 'arm-left')!).shoulder, pose).toEqual(rig.pivots.shoulderLeft);
      // The pose's own head tilt turns about the same neck.
      expect(findById(root, 'head-tilt')!.attrs.transform, pose).toMatch(new RegExp(`^rotate\\(-?\\d+ ${rig.pivots.neck[0]} ${rig.pivots.neck[1]}\\)$`));
    }
  });
});

describe('faces and mouths', () => {
  it('gives every expression brows, eyes and a mouth', () => {
    for (const e of PRESENTER_EXPRESSIONS) {
      const ids = rig.faces[e].group.children.filter(isElement).map((g) => g.attrs.id);
      expect(ids, e).toEqual(expect.arrayContaining(['brows', 'eyes', 'mouth']));
    }
    // Neutral and skeptical are mouthless by design: their mouth group is empty.
    expect(restMouth(rig.faces.neutral).children.filter(isElement)).toEqual([]);
    expect(restMouth(rig.faces.skeptical).children.filter(isElement)).toEqual([]);
  });

  it('gives every speaking expression a closed, half and open mouth; neutral has none', () => {
    expect([...PRESENTER_SPEAKING_EXPRESSIONS].sort()).toEqual(['default', 'excited', 'investigating', 'shocked', 'skeptical', 'thinking']);
    for (const e of PRESENTER_SPEAKING_EXPRESSIONS) {
      for (const s of MOUTH_STATES) {
        expect(rig.mouths[e][s].group.attrs.id).toBe('mouth');
        expect(rig.mouths[e][s].group.attrs.transform).toBeUndefined();
      }
    }
    expect(PRESENTER_SPEAKING_EXPRESSIONS).not.toContain('neutral' as never);
  });

  it("keeps each face's approved mouth as one of its states; the mouthless skeptical face has none (SW-014)", () => {
    expect(Object.fromEntries(PRESENTER_SPEAKING_EXPRESSIONS.map((e) => [e, approvedMouthState(rig, e)]))).toEqual({
      default: 'open',
      excited: 'open',
      shocked: 'open',
      thinking: 'closed',
      investigating: 'closed',
      skeptical: null,
    });
  });

  it('paints the mouths and faces with palette colours only', () => {
    const colours = new Set<string>();
    const parts = [...Object.values(rig.faces), ...Object.values(rig.mouths).flatMap((m) => Object.values(m))];
    for (const part of parts) {
      for (const el of [part.group, ...part.defs].flatMap((g) => [...elements(g)])) {
        for (const k of ['fill', 'stroke', 'stop-color', 'color']) {
          const v = el.attrs[k];
          if (v && v !== 'none') colours.add(v.toUpperCase());
        }
        expect(el.attrs.style, 'no inline styles').toBeUndefined();
      }
    }
    for (const c of colours) expect(PALETTE.has(c), c).toBe(true);
    // The mouths themselves are ink and red only (mouths/README.md).
    const mouthColours = new Set<string>();
    for (const m of Object.values(rig.mouths).flatMap((x) => Object.values(x))) {
      for (const el of elements(m.group)) for (const k of ['fill', 'stroke']) if (el.attrs[k] && el.attrs[k] !== 'none') mouthColours.add(el.attrs[k]!.toUpperCase());
    }
    expect([...mouthColours].sort()).toEqual(['#0B0B0E', '#E53935']);
  });

  it('collects the clip paths the faces and mouths use, each id once', () => {
    const ids = rig.faceDefs.map((d) => d.attrs.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(['mouth-default-clip', 'mouth-shocked-clip', 'mouth-excited-clip', 'mouth-default-half-clip']));
  });
});

// ── Rest is the approved art ────────────────────────────────────────────────

/** Each expression's canonical file: the master draws the presenter (default) face, the head files the others. */
const CANONICAL = Object.fromEntries(PRESENTER_EXPRESSIONS.map((e) => [e, e === 'default' ? 'mascot_front.svg' : `heads/head_${e}.svg`])) as Record<PresenterExpression, string>;

/** The <g id="…"> element of a file, verbatim (balanced <g> tags). */
const groupText = (src: string, id: string): string => {
  const start = src.indexOf(`<g id="${id}"`);
  const re = /<g\b[^>]*?(\/?)>|<\/g>/g;
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[0] === '</g>') depth--;
    else if (!m[1]) depth++;
    if (depth === 0) return src.slice(start, re.lastIndex);
  }
  throw new Error(`no balanced #${id}`);
};
/** A parsed tree written back as markup: attributes in file order, comments kept, childless elements self-closed. */
const markup = (n: SvgNode): string =>
  'comment' in n
    ? `<!--${n.comment}-->`
    : 'text' in n
      ? n.text
      : `<${n.tag}${Object.entries(n.attrs).map(([k, v]) => ` ${k}="${v}"`).join('')}${n.children.length ? `>${n.children.map(markup).join('')}</${n.tag}>` : '/>'}`;

describe('rest is the approved art', () => {
  it("draws every expression at rest as its canonical file's #face: the same tree, the same markup and the same clip paths", () => {
    for (const e of PRESENTER_EXPRESSIONS) {
      const src = read(CANONICAL[e]);
      const file = parseSvg(src, CANONICAL[e]);
      const face = findById(file, 'face')!;
      const rest = faceTree(rig, { expression: e, mouth: null });
      // The parsed file's own #face, not a copy or an edit of it.
      expect(rest, e).toBe(rig.faces[e].group);
      expect(sameTree(rest, face), e).toBe(true);
      // Byte for byte but for the indentation between tags.
      expect(markup(rest), e).toBe(groupText(src, 'face').replace(/>\s+</g, '><'));
      for (const id of referencedIds(face)) {
        const def = rig.faceDefs.find((d) => d.attrs.id === id);
        expect(def !== undefined && sameTree(def, findById(file, id)!), `${e} #${id}`).toBe(true);
      }
    }
    // Neutral and skeptical are mouthless at rest.
    for (const e of ['neutral', 'skeptical'] as const) expect(markup(restMouth(rig.faces[e])), e).toBe('<g id="mouth"/>');
  });

  it("never shows skeptical's flat line at rest: the line is a talking state, between words only (SW-014)", () => {
    // Rest, speech with closed frames between words, a pause, speech again, then past the end of the levels.
    const levels = levelsOf('rrr0112210r0rrrr01102rr');
    const tl = presenterTimeline([{ fromMs: 0, expression: 'skeptical', pose: 'front' }], levels, 30, 30);
    const restFace = findById(parseSvg(read(CANONICAL.skeptical)), 'face')!;
    const seen = new Set<string>();
    for (let f = 0; f < 30; f++) {
      const face = presenterFrame(tl, f).face;
      const tree = faceTree(rig, face);
      const line = findById(tree, 'mouth-line');
      if (tl.levels[f] === R) {
        expect(face.mouth, `frame ${f}`).toBeNull();
        expect(tree, `frame ${f}`).toBe(rig.faces.skeptical.group);
        expect(sameTree(tree, restFace), `frame ${f}`).toBe(true);
        expect(line, `frame ${f}`).toBeNull();
        seen.add('rest');
      } else {
        const state = MOUTH_STATES[tl.levels[f] as 0 | 1 | 2];
        expect(face.mouth, `frame ${f}`).toBe(state);
        expect(findById(tree, 'mouth'), `frame ${f}`).toBe(rig.mouths.skeptical[state].group);
        // The flat line is the closed state, and only the closed state.
        expect(line !== null, `frame ${f}`).toBe(state === 'closed');
        seen.add(state);
      }
      // Brows and eyes stay the approved ones while it talks.
      for (const id of ['brows', 'eyes']) expect(findById(tree, id), `frame ${f} #${id}`).toBe(findById(rig.faces.skeptical.group, id));
    }
    expect([...seen].sort()).toEqual(['closed', 'half', 'open', 'rest']);
    // No mouth file is the mouthless rest, so nothing can mistake the closed line for the approved face.
    expect(approvedMouthState(rig, 'skeptical')).toBeNull();
    expect(mouthFor('skeptical', MOUTH_LEVEL.rest)).toBeNull();
    expect(mouthFor('skeptical', undefined)).toBeNull();
  });

  it('keeps every face at rest through a blink cut between two silent beats', () => {
    const track: PresenterBeat[] = PRESENTER_EXPRESSIONS.map((expression, i) => ({ fromMs: i * 500, expression, pose: 'front' }));
    const tl = presenterTimeline(track, new Uint8Array(0), 120, 30);
    for (let f = 0; f < 120; f++) {
      const layer = presenterFrame(tl, f).face;
      expect(layer.mouth, `frame ${f}`).toBeNull();
      expect(faceTree(rig, layer), `frame ${f}`).toBe(rig.faces[layer.expression].group);
    }
  });
});

describe('vector only', () => {
  const bad = (patch: Partial<MascotSources>) => () => buildMascotRig({ ...sources(), ...patch });

  it('never draws from a raster or anything outside the vector files', () => {
    const png = readFileSync(join(MASCOT, '../fingerprints/mascot/poses/pose_presenting.png')).toString('latin1');
    expect(bad({ master: png })).toThrow(/not an SVG file/);
    const s = sources();
    expect(bad({ poses: { ...s.poses, shocked: s.poses.shocked.replace('<g id="legs">', '<image href="photo.png" width="10" height="10"/><g id="legs">') } })).toThrow(/contains <image>/);
    expect(bad({ heads: { ...s.heads, thinking: s.heads.thinking.replace('xlink:href="#casing-shape"', 'xlink:href="other.svg#casing-shape"') } })).toThrow(/refers outside the file/);
    expect(bad({ mouths: { ...s.mouths, default_half: s.mouths.default_half.replace('fill="#0B0B0E"', 'fill="url(data:image/png;base64,AAAA)"') } })).toThrow(/data: URI/);
    expect(bad({ poses: { ...s.poses, presenting: s.poses.presenting.replace('<g id="arm-left">', '<g id="arm-left" transform="rotate(4 670 812)">') } })).toThrow(/transforms #arm-left itself/);
    expect(bad({ heads: { ...s.heads, excited: s.heads.excited.replace('<g id="eyes"', '<g id="eyes-gone"') } })).toThrow(/has no #eyes group/);
  });
});

// ── The timeline ─────────────────────────────────────────────────────────────

const R = MOUTH_LEVEL.rest;
const levelsOf = (s: string) => Uint8Array.from([...s].map((c) => (c === 'r' ? R : Number(c))));

describe('the presenter timeline', () => {
  const track: PresenterBeat[] = [
    { fromMs: 0, expression: 'default', pose: 'presenting' },
    { fromMs: 1000, expression: 'thinking', pose: 'presenting' },
    { fromMs: 2000, expression: 'shocked', pose: 'shocked' },
  ];

  it('shows the approved mouth at rest and the closed file between syllables', () => {
    const tl = presenterTimeline(track, levelsOf('rr0120r'), 90, 30);
    const at = (f: number) => presenterFrame(tl, f).face;
    expect(at(0)).toMatchObject({ expression: 'default', mouth: null });
    expect(at(2)).toMatchObject({ expression: 'default', mouth: 'closed' });
    expect(at(3)).toMatchObject({ mouth: 'half' });
    expect(at(4)).toMatchObject({ mouth: 'open' });
    expect(at(6)).toMatchObject({ mouth: null });
    // Past the end of the levels: rest.
    expect(at(80)).toMatchObject({ expression: 'shocked', mouth: null });
    expect(mouthFor('thinking', MOUTH_LEVEL.closed)).toBe('closed');
    expect(mouthFor('thinking', MOUTH_LEVEL.rest)).toBeNull();
    expect(mouthFor('neutral', MOUTH_LEVEL.open)).toBeNull();
  });

  it('speaks a neutral beat with the default face; a silent neutral beat keeps the neutral face', () => {
    const neutral: PresenterBeat[] = [
      { fromMs: 0, expression: 'neutral', pose: 'front' },
      { fromMs: 1000, expression: 'neutral', pose: 'front' },
    ];
    const levels = new Uint8Array(60).fill(R);
    levels[40] = MOUTH_LEVEL.open;
    const tl = presenterTimeline(neutral, levels, 60, 30);
    expect(tl.beats.map((b) => b.face)).toEqual(['neutral', 'default']);
    expect(presenterFrame(tl, 40).face).toEqual({ expression: 'default', mouth: 'open' });
  });

  it('starts every motion at zero, so frame 0 is the drawing exactly as its file has it', () => {
    const motion = rigMotion(levelsOf('2222'), 10, 30);
    expect(motion[0]).toEqual({ head: 0, antennaRight: 0, antennaLeft: 0, breath: 1, nodLift: 0 });
    for (const pose of PRESENTER_POSES) {
      const t = rigTransforms(rig.pivots, pose, motion[0]!, 0);
      for (const [id, tr] of Object.entries(t)) {
        // Identity: zero translations, zero rotations, unit scales.
        expect(tr.replace(/translate\(0 -?0\)|rotate\(0 \d+ \d+\)|scale\(1 1\)/g, '').trim(), `${pose} #${id}: ${tr}`).toBe('');
      }
    }
  });

  it('keeps the motion inside its bounds: nods ±2°, antennae ±4°, breath 1 → 1.008 at 0.25 Hz', () => {
    // A minute of busy speech: syllables, phrases, pauses.
    const frames = 1800;
    const levels = new Uint8Array(frames);
    for (let f = 0; f < frames; f++) levels[f] = f % 150 > 120 ? R : [0, 1, 2, 2, 1, 0, 1, 2][Math.floor(f / 3) % 8]!;
    const motion = rigMotion(levels, frames, 30);
    const max = (k: 'head' | 'antennaRight' | 'antennaLeft') => Math.max(...motion.map((m) => Math.abs(m[k])));
    expect(max('head')).toBeLessThanOrEqual(PRESENTER_MOTION.nodDeg + 1e-9);
    expect(max('head')).toBeGreaterThan(1.5);
    expect(max('antennaRight')).toBeLessThanOrEqual(4 + 1e-9);
    expect(max('antennaLeft')).toBeGreaterThan(1);
    const breath = motion.map((m) => m.breath);
    expect(Math.min(...breath)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...breath)).toBeCloseTo(1.008, 6);
    // Peaks every 4 s (0.25 Hz).
    expect(motion[60]!.breath).toBeCloseTo(1.008, 6);
    expect(motion[120]!.breath).toBeCloseTo(1, 6);
    // Nods come on emphasis: an open mouth after a quiet stretch, kept apart.
    const nods = emphasisFrames(levels);
    expect(nods.length).toBeGreaterThan(5);
    expect(nods.every((f, i) => i === 0 || f - nods[i - 1]! >= PRESENTER_MOTION.nodSpacingFrames)).toBe(true);
    expect(emphasisFrames(levelsOf('rrrr'))).toEqual([]);
  });

  it('turns each group about its own pivot', () => {
    const motion = { head: 2, antennaRight: -4, antennaLeft: 4, breath: 1.008, nodLift: 0 };
    const t = rigTransforms(rig.pivots, 'presenting', motion, 0);
    expect(t.head).toBe('translate(0 -2.32) rotate(2 500 766)');
    expect(t['antenna-right']).toBe('rotate(-4 462 300)');
    expect(t['antenna-left']).toBe('rotate(4 538 300)');
    expect(t.body).toBe('translate(0 -8.448) scale(1 1.008)');
    expect(t['arm-right']).toMatch(/^translate\(0 -1\.952\) rotate\(0 330 812\)$/);
    // The shocked pose's hands rest on the casing: its arms ride the head.
    expect(rigTransforms(rig.pivots, 'shocked', motion, 1)['arm-left']).toBe(t.head);
  });
});

// ── Changes of face and pose (NARR-1) ───────────────────────────────────────

/** Every frame of a timeline as presenterFrame draws it. */
const framesOf = (tl: PresenterTimeline) => Array.from({ length: tl.frames }, (_, f) => presenterFrame(tl, f));

/** The frames where the face shown differs from the frame before, and where the pose does. */
const swaps = (shown: readonly PresenterFrame[]) => ({
  face: shown.flatMap((s, f) => (f > 0 && s.face.expression !== shown[f - 1]!.face.expression ? [f] : [])),
  pose: shown.flatMap((s, f) => (f > 0 && s.pose !== shown[f - 1]!.pose ? [f] : [])),
});

/** A level per frame as the drawn face's mouth says it (rest: null). */
const drawnLevel = (face: { mouth: string | null }) => (face.mouth === null ? R : MOUTH_STATES.indexOf(face.mouth as (typeof MOUTH_STATES)[number]));

describe('changes of face and pose (NARR-1): never a fade', () => {
  const track: PresenterBeat[] = [
    { fromMs: 0, expression: 'default', pose: 'presenting' },
    { fromMs: 1000, expression: 'thinking', pose: 'presenting' },
    { fromMs: 2000, expression: 'shocked', pose: 'shocked' },
    { fromMs: 3000, expression: 'shocked', pose: 'front' },
    { fromMs: 4000, expression: 'excited', pose: 'front' },
  ];
  const tl = presenterTimeline(track, new Uint8Array(0), 150, 30);
  const shown = framesOf(tl);

  it('draws one face and one pose, whole, at every frame: no frame has two faces at partial opacity or two poses blended', () => {
    for (const s of shown) {
      expect(Object.keys(s).sort()).toEqual(['eyes', 'face', 'motion', 'pose', 'squash']);
      expect(Object.keys(s.face).sort()).toEqual(['expression', 'mouth']);
      expect(typeof s.pose).toBe('string');
    }
    // The drawing has nothing to blend with: no opacity and no blend mode on the mascot (presenter.tsx).
    const presenter = readFileSync(fileURLToPath(new URL('./presenter.tsx', import.meta.url)), 'utf8');
    const mascot = presenter.slice(presenter.indexOf('const faceNode'), presenter.indexOf('// ── Backdrop'));
    expect(mascot).not.toMatch(/opacity|mixBlendMode|plus-lighter/);
    expect(rigChanges(tl.beats, tl.frames)).toEqual([
      { at: 30, kind: 'face' },
      { at: 60, kind: 'pose' },
      { at: 90, kind: 'pose' },
      { at: 120, kind: 'face' },
    ]);
  });

  it('changes a face by a blink cut: shut over 2 frames, the swap on a shut frame, open in the new face over 2 more (about 0.2 s)', () => {
    const at = (f: number) => [shown[f]!.face.expression, shown[f]!.eyes, shown[f]!.squash.y] as const;
    expect([27, 28, 29, 30, 31, 32, 33].map(at)).toEqual([
      ['default', 0, 1],
      ['default', 0.5, 1],
      ['default', 1, 1],
      ['thinking', 1, 1],
      ['thinking', 0.55, 1],
      ['thinking', 0.2, 1],
      ['thinking', 0, 1],
    ]);
    // The pose stays through a face-only change, and nothing squashes.
    for (let f = 25; f < 40; f++) expect([shown[f]!.pose, shown[f]!.squash], `frame ${f}`).toEqual(['presenting', NO_SQUASH]);
    expect(RIG_CHANGES.face.eyes.length - 1).toBe(4);
  });

  it('lands every expression swap on a fully shut frame, after one', () => {
    const { face } = swaps(shown);
    expect(face).toEqual([30, 60, 120]);
    for (const f of face) {
      expect(shown[f]!.eyes, `frame ${f}`).toBe(1);
      expect(shown[f - 1]!.eyes, `frame ${f - 1}`).toBe(1);
    }
  });

  it('changes a pose by a hard swap on the low point of a squash, eyes shut, then a small overshoot as they open (8 frames, about 0.27 s)', () => {
    const at = (f: number) => [shown[f]!.pose, shown[f]!.face.expression, shown[f]!.eyes, +(1 - shown[f]!.squash.y).toFixed(3), +shown[f]!.squash.x.toFixed(3)] as const;
    expect([56, 57, 58, 59, 60, 61, 62, 63, 64, 65].map(at)).toEqual([
      ['presenting', 'thinking', 0, 0, 1],
      ['presenting', 'thinking', 0, 0.01, 1.005],
      ['presenting', 'thinking', 0.5, 0.024, 1.012],
      ['presenting', 'thinking', 1, 0.036, 1.018],
      ['shocked', 'shocked', 1, 0.04, 1.02],
      ['shocked', 'shocked', 0.55, 0.012, 1.006],
      ['shocked', 'shocked', 0.2, -0.012, 0.994],
      ['shocked', 'shocked', 0, -0.008, 0.996],
      ['shocked', 'shocked', 0, -0.003, 0.999],
      ['shocked', 'shocked', 0, 0, 1],
    ]);
    const { pose } = swaps(shown);
    expect(pose).toEqual([60, 90]);
    for (const f of pose) {
      // The swap is the squash's low point and a shut frame; the figure is never squashed further.
      const span = changeSpan({ at: f, kind: 'pose' });
      const ys = Array.from({ length: span.to - span.from + 1 }, (_, k) => shown[span.from + k]!.squash.y);
      expect(shown[f]!.squash.y, `frame ${f}`).toBe(Math.min(...ys));
      expect(shown[f]!.squash.y).toBeCloseTo(0.96, 9);
      expect(shown[f]!.eyes).toBe(1);
      // The overshoot: taller than drawn after the swap, and back to as drawn.
      expect(Math.max(...ys)).toBeCloseTo(1.012, 9);
      expect(shown[span.to + 1]!.squash).toBe(NO_SQUASH);
    }
    // A pose change that changes the face too is one change: the face swaps with the pose, on the low point.
    expect(swaps(shown).face).toContain(60);
  });

  it('one change at a time: changes further apart than a change lasts never overlap, and no blink rides a change', () => {
    const spans = rigChanges(tl.beats, tl.frames).map(changeSpan);
    for (let i = 1; i < spans.length; i++) expect(spans[i]!.from).toBeGreaterThan(spans[i - 1]!.to);
    // Outside the changes his eyes are open and he stands as drawn.
    for (let f = 0; f < tl.frames; f++) {
      if (spans.some((s) => f >= s.from && f <= s.to)) continue;
      expect([shown[f]!.eyes, shown[f]!.squash], `frame ${f}`).toEqual([0, NO_SQUASH]);
    }
  });

  it('keeps his eyes shut from one swap to the next when beats come closer than a change lasts, every swap still on a shut frame', () => {
    const close: PresenterBeat[] = [
      { fromMs: 0, expression: 'default', pose: 'front' },
      { fromMs: 1000, expression: 'thinking', pose: 'front' },
      { fromMs: 1100, expression: 'skeptical', pose: 'presenting' },
      { fromMs: 1167, expression: 'excited', pose: 'presenting' },
    ];
    const t = presenterTimeline(close, new Uint8Array(0), 60, 30);
    const s = framesOf(t);
    const { face, pose } = swaps(s);
    expect(face).toEqual([30, 33, 35]);
    expect(pose).toEqual([33]);
    for (let f = 29; f <= 35; f++) expect(s[f]!.eyes, `frame ${f}`).toBe(1);
    // One squash at a time: the nearest pose change's.
    expect(s[33]!.squash.y).toBeCloseTo(0.96, 9);
    // A beat replaced on its own frame, or one past the end, changes nothing.
    const same = presenterTimeline([...close.slice(0, 2), { fromMs: 1010, expression: 'shocked', pose: 'front' }], new Uint8Array(0), 60, 30);
    expect(rigChanges(same.beats, same.frames)).toEqual([{ at: 30, kind: 'face' }]);
    expect(rigChanges(t.beats, 31)).toEqual([{ at: 30, kind: 'face' }]);
  });

  it('draws the mouth on whichever face shows, at its level: a swap on a closed frame keeps the closure', () => {
    const levels = levelsOf('r'.repeat(26) + '22200011122200011122r');
    const t = presenterTimeline(
      [
        { fromMs: 0, expression: 'default', pose: 'front' },
        { fromMs: 1000, expression: 'thinking', pose: 'front' },
        { fromMs: 1500, expression: 'investigating', pose: 'presenting' },
      ],
      levels,
      60,
      30,
    );
    const s = framesOf(t);
    expect([levels[28], levels[29], levels[30]]).toEqual([MOUTH_LEVEL.open, MOUTH_LEVEL.closed, MOUTH_LEVEL.closed]);
    expect(s[28]!.face).toEqual({ expression: 'default', mouth: 'open' });
    expect(s[29]!.face).toEqual({ expression: 'default', mouth: 'closed' });
    expect(s[30]!.face).toEqual({ expression: 'thinking', mouth: 'closed' });
    expect(s[45]!.face).toEqual({ expression: 'investigating', mouth: 'open' });
    for (let f = 0; f < 60; f++) expect(drawnLevel(s[f]!.face), `frame ${f}`).toBe(t.levels[f]);
  });
});

// ── The lively mouth through the changes (NARR-1) ───────────────────────────

interface TuningVoice {
  voice: string;
  frames: number;
  heardLateMs: number;
  amp: number[];
  words: [number, number][];
  chars: string;
  charMs: [number, number][];
}
const TUNING = JSON.parse(readFileSync(fileURLToPath(new URL('../../test/fixtures/mouth-tuning-speech.json', import.meta.url)), 'utf8')) as { voices: TuningVoice[] };

describe('the lively mouth through the changes (NARR-1, on the tuning speech)', () => {
  const FRAME_MS = 1000 / 30;
  const SPEAKING = PRESENTER_SPEAKING_EXPRESSIONS;

  /** The lively narrator's levels on a tuning voice, as the story render makes them (characters, timed on the sound). */
  const livelyLevels = (v: TuningVoice) =>
    timedMouthLevels(
      { energies: v.amp.map((a) => (a / 1e5) ** 2), blockMs: FRAME_MS },
      shiftTimings({ words: v.words.map(([startMs, endMs]) => ({ startMs, endMs })), characters: { chars: [...v.chars], startMs: v.charMs.map((x) => x[0]), endMs: v.charMs.map((x) => x[1]) } }, v.heardLateMs),
      v.frames,
      LIVELY_MOUTH_RULE,
    );

  /** The frames of each heard m, b and p (not ph, nor a final mb), as mouth.test.ts counts them. */
  const bilabialFrames = (v: TuningVoice) =>
    [...v.chars].flatMap((ch, k) => {
      const c = ch.toLowerCase();
      const next = (v.chars[k + 1] ?? ' ').toLowerCase();
      const prev = (v.chars[k - 1] ?? ' ').toLowerCase();
      if (!'mbp'.includes(c) || (c === 'p' && next === 'h') || (c === 'b' && prev === 'm' && !/[a-z]/.test(next))) return [];
      const [a, b] = v.charMs[k]!;
      const from = Math.floor((a + v.heardLateMs) / FRAME_MS);
      const to = Math.max(from, Math.floor((b - 1 + v.heardLateMs) / FRAME_MS));
      return [[from, to] as const];
    });

  const stats = (levels: ArrayLike<number>, bilabials: readonly (readonly [number, number])[]) => {
    let talking = 0;
    let open = 0;
    let changes = 0;
    for (let f = 0; f < levels.length; f++) {
      if (levels[f] === R) continue;
      talking++;
      if (levels[f] === MOUTH_LEVEL.open) open++;
      if (f > 0 && levels[f - 1] !== R && levels[f] !== levels[f - 1]) changes++;
    }
    const closed = bilabials.filter(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => levels[a + k]).includes(MOUTH_LEVEL.closed)).length;
    return { open: open / talking, changesPerSec: changes / (talking / 30), bilabialsClosed: closed / bilabials.length };
  };

  it('keeps its character timings through every swap: the mouth drawn is the level, frame for frame, on four voices', () => {
    for (const v of TUNING.voices) {
      const levels = livelyLevels(v);
      const bilabials = bilabialFrames(v);
      const closures = bilabials.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)).filter((f) => levels[f] === MOUTH_LEVEL.closed);
      // A change every 1.5 s or so, half of them moved onto a heard bilabial's closure, every third a pose change.
      const track: PresenterBeat[] = [{ fromMs: 0, expression: 'default', pose: 'front' }];
      let onClosure = 0;
      for (let k = 1, target = 45; target < v.frames - 10; k++, target += 45) {
        const near = k % 2 === 0 ? closures.find((f) => f >= target && f < target + 30) : undefined;
        const at = near ?? target;
        if (near !== undefined) onClosure++;
        track.push({ fromMs: (at * 1000) / 30, expression: SPEAKING[k % SPEAKING.length]!, pose: k % 3 === 0 ? PRESENTER_POSES[(k / 3) % PRESENTER_POSES.length]! : track[k - 1]!.pose });
      }
      const t = presenterTimeline(track, levels, v.frames, 30);
      const shown = framesOf(t);
      const drawn = Uint8Array.from(shown.map((s) => drawnLevel(s.face)));
      expect([...drawn], v.voice).toEqual([...levels]);
      // The lively mouth's character (brand/say-what/mascot/mouths/README.md), measured on the mouth drawn: open on
      // 32-35% of the talking frames since LIPS-1 (a join closes only where the voice falls), 32-34% before.
      const st = stats(drawn, bilabials);
      expect(st, v.voice).toEqual(stats(levels, bilabials));
      expect(Math.round(st.open * 100), v.voice).toBeGreaterThanOrEqual(32);
      expect(Math.round(st.open * 100), v.voice).toBeLessThanOrEqual(35);
      expect(+st.changesPerSec.toFixed(1), v.voice).toBeGreaterThanOrEqual(6.2);
      expect(+st.changesPerSec.toFixed(1), v.voice).toBeLessThanOrEqual(6.6);
      expect(st.bilabialsClosed, v.voice).toBe(1);
      // Swaps on a closure keep it: the new face shows its closed mouth on the swap frame.
      const { face, pose } = swaps(shown);
      expect(onClosure, v.voice).toBeGreaterThanOrEqual(8);
      for (const f of [...face, ...pose]) {
        expect(shown[f]!.eyes, `${v.voice} frame ${f}`).toBe(1);
        if (closures.includes(f)) expect(shown[f]!.face.mouth, `${v.voice} frame ${f}`).toBe('closed');
      }
      expect(face.length, v.voice).toBeGreaterThan(30);
      expect(pose.length, v.voice).toBeGreaterThan(10);
    }
  });
});

describe('mouth levels on the wire', () => {
  it('decode to the levels the timeline reads', () => {
    const levels = levelsOf('r0122210r');
    expect([...decodeMouthLevels(encodeMouthLevels(levels))]).toEqual([...levels]);
  });
});

describe('placement', () => {
  it('stands the figure on the floor line inside the frame', () => {
    for (const [w, h] of [[1920, 1080], [854, 480], [1080, 1920]] as const) {
      for (const placement of ['left', 'center', 'right'] as const) {
        for (const scale of [0.5, 0.75, 1]) {
          const box = mascotBox(w, h, placement, scale);
          expect(box.left).toBeGreaterThanOrEqual(-1e-6);
          expect(box.left + box.width).toBeLessThanOrEqual(w + 1e-6);
          expect(box.top + MASCOT_CANVAS.top * box.unit).toBeGreaterThan(0);
          expect(box.top + MASCOT_CANVAS.soles * box.unit).toBeCloseTo(0.965 * h, 6);
        }
      }
    }
    const big = mascotBox(1920, 1080, 'left', 1);
    expect(((MASCOT_CANVAS.soles - MASCOT_CANVAS.top) * big.unit) / 1080).toBeCloseTo(0.86, 6);
    expect(mascotBox(1920, 1080, 'left', 0.5).unit).toBeCloseTo(big.unit / 2, 6);
  });
});

describe('sticker halo (SW-013)', () => {
  it("is the brand sheets' halo: 1/85 of the art's width, its alpha blurred by 0.6 of that and cut at 6/255", () => {
    expect(HALO.widthUnits).toBeCloseTo(1000 / 85, 9);
    expect(HALO.blurOfWidth).toBe(0.6);
    expect(HALO.cut).toBeCloseTo(6 / 255, 9);
  });

  it('goes round the figure only on a near-black backdrop', () => {
    const px = (rgb: [number, number, number], n = 4, a = 255) => Array.from({ length: n }, () => [...rgb, a]).flat();
    expect(meanLuma(px([0x0b, 0x0b, 0x0e]))).toBeCloseTo(11.22, 2);
    expect(meanLuma(px([255, 255, 255]))).toBeCloseTo(255, 6);
    expect(meanLuma(px([255, 255, 255], 4, 0))).toBe(0);
    expect(meanLuma([])).toBe(0);
    // The brand near-black and a dark night still: halo. A mid-tone illustrated set: none.
    expect(needsHalo(meanLuma(px([0x0b, 0x0b, 0x0e])))).toBe(true);
    expect(needsHalo(meanLuma(px([20, 24, 36])))).toBe(true);
    expect(needsHalo(meanLuma(px([47, 106, 130])))).toBe(false);
  });

  it("measures the backdrop behind the whole figure, antennae to soles", () => {
    expect(FIGURE_BOX.y0).toBeLessThanOrEqual(MASCOT_CANVAS.top);
    expect(FIGURE_BOX.y1).toBe(MASCOT_CANVAS.soles);
    expect(FIGURE_BOX.x0).toBeGreaterThan(0);
    expect(FIGURE_BOX.x1).toBeLessThan(MASCOT_CANVAS.width);
  });
});
