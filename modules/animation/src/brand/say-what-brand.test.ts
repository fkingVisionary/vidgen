import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

/**
 * Regression test for the canonical Say What? vector set: every SVG in brand/say-what/mascot and
 * brand/say-what/logo. It checks that each file is well-formed SVG 1.1, paints with the palette tokens
 * only, carries its required layer ids, and keeps the shared head geometry the specs require
 * (brand/say-what/mascot/SPEC.md §7, §9, §12, §13; brand/say-what/logo/SPEC_BRAND.md §2, §6). The talking
 * mouths in mascot/mouths keep each expression's approved mouth as one of their states, except the
 * mouthless skeptical face, which keeps its empty mouth at rest and draws all three (SW-014;
 * mascot/mouths/README.md). A small render of each file is compared with its stored fingerprint in
 * brand/say-what/fingerprints/.
 *
 * After an intended change to the art, regenerate the fingerprints and commit them with the change:
 *   UPDATE_BRAND_FINGERPRINTS=1 pnpm exec vitest run --project unit modules/animation/src/brand/say-what-brand.test.ts
 */

const BRAND = fileURLToPath(new URL('../../../../brand/say-what/', import.meta.url));
const FINGERPRINTS = join(BRAND, 'fingerprints');
const UPDATE = process.env.UPDATE_BRAND_FINGERPRINTS === '1';

/** The four brand colours and the two approved cel-shades. */
const TOKENS = new Set(['#FFD700', '#FFFFFF', '#0B0B0E', '#E53935', '#F2AE00', '#D4DEE8']);

const svgsIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? svgsIn(join(dir, e.name)) : e.name.endsWith('.svg') ? [join(dir, e.name)] : [],
  );
const FILES = ['mascot', 'logo']
  .flatMap((d) => svgsIn(join(BRAND, d)))
  .map((p) => relative(BRAND, p).split(sep).join('/'))
  .sort();

const sources = new Map<string, string>();
const read = (rel: string): string => {
  let s = sources.get(rel);
  if (s === undefined) {
    s = readFileSync(join(BRAND, rel), 'utf8');
    sources.set(rel, s);
  }
  return s;
};

// ------------------------------------------------------------------------------------------ markup helpers

/** Null when the markup is well-formed XML with a single root element, otherwise the first problem. */
function xmlProblem(src: string): string | null {
  const badAmp = (t: string) => t.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+);/g, '').includes('&');
  const END = /<\/([A-Za-z_][\w.:-]*)\s*>/y;
  const START = /<([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  const stack: string[] = [];
  let roots = 0;
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const text = src.slice(i, lt < 0 ? src.length : lt);
    if (badAmp(text)) return `bad '&' in text near offset ${i}`;
    if (!stack.length && text.trim()) return `text outside the root element near offset ${i}`;
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end < 0) return 'unclosed comment';
      if (src.slice(lt + 4, end).includes('--')) return `'--' inside a comment near offset ${lt}`;
      i = end + 3;
    } else if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt);
      if (end < 0) return 'unclosed processing instruction';
      i = end + 2;
    } else if (src.startsWith('<!', lt)) {
      return `unexpected markup declaration near offset ${lt}`;
    } else if (src[lt + 1] === '/') {
      END.lastIndex = lt;
      const m = END.exec(src);
      if (!m) return `malformed end tag near offset ${lt}`;
      const open = stack.pop();
      if (open !== m[1]) return `</${m[1]}> closes <${open ?? 'nothing'}> near offset ${lt}`;
      i = END.lastIndex;
    } else {
      START.lastIndex = lt;
      const m = START.exec(src);
      if (!m) return `malformed start tag near offset ${lt}`;
      if (!stack.length && ++roots > 1) return 'more than one root element';
      const seen = new Set<string>();
      for (const [, name = '', value = ''] of (m[2] ?? '').matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*("[^"]*"|'[^']*')/g)) {
        if (seen.has(name)) return `duplicate attribute ${name} on <${m[1]}>`;
        seen.add(name);
        if (badAmp(value)) return `bad '&' in attribute ${name} on <${m[1]}>`;
      }
      if (!m[3]) stack.push(m[1] ?? '');
      i = START.lastIndex;
    }
  }
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  return roots === 1 ? null : 'no root element';
}

/** The complete <g> element starting at `start` (self-closing or not), verbatim. */
function groupAt(src: string, start: number): string {
  const re = /<g\b[^>]*?(\/?)>|<\/g>/g;
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[0] === '</g>') depth--;
    else if (!m[1]) depth++;
    if (depth === 0) return src.slice(start, re.lastIndex);
  }
  throw new Error(`unbalanced <g> at offset ${start}`);
}
/** The <g id="…"> element, verbatim, or '' when the file has none. */
const group = (src: string, id: string): string => {
  const start = src.search(new RegExp(`<g id="${id}"[\\s/>]`));
  return start < 0 ? '' : groupAt(src, start);
};
/** The markup with every <g> whose id matches `idPattern` removed. */
function strip(src: string, idPattern: string): string {
  const re = new RegExp(`<g id="(?:${idPattern})"[\\s/>]`);
  let out = src;
  for (let m = re.exec(out); m; m = re.exec(out)) out = out.slice(0, m.index) + out.slice(m.index + groupAt(out, m.index).length);
  return out;
}
/** Whitespace-insensitive form: builders and the logo placement re-indent copied markup. */
const flat = (markup: string): string => markup.replace(/\s+/g, ' ').trim();
/** A <path>, <clipPath> or <mask> definition, flattened, or '' when missing. */
const def = (src: string, id: string): string =>
  flat(new RegExp(`<(clipPath|mask) id="${id}"[\\s\\S]*?</\\1>|<path id="${id}"[^>]*/>`).exec(src)?.[0] ?? '');
/** #head's content minus #face, prop-* overlays and rig-pivot comments (SPEC §9 "shared head"). */
const headCore = (src: string, id = 'head'): string => {
  const head = group(src, id);
  const inner = head.slice(head.indexOf('>') + 1, -'</g>'.length);
  return flat(strip(strip(inner, 'face'), 'prop-[a-z-]+').replace(/<!-- rig pivot[^>]*-->/g, ''));
};
const ids = (src: string): string[] => [...src.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1] ?? '');

// ------------------------------------------------------------------------------------------ required layers

const HEAD_LAYERS = ['head', 'antennae', 'antenna-left', 'antenna-right', 'casing', 'vents', 'screen', 'face', 'brows', 'eyes', 'mouth'];
const MASTER_LAYERS = [
  'character', ...HEAD_LAYERS, 'backpack', 'backpack-straps', 'body', 'torso', 'hood', 'question-mark',
  'arm-left', 'arm-right', 'arm-left-glove', 'arm-right-glove', 'legs', 'shoes', 'shoe-left', 'shoe-right',
];
const VIEW_LAYERS = [
  'character', ...HEAD_LAYERS, 'backpack', 'body', 'torso', 'hood', 'backpack-straps', 'question-mark',
  'arm-left', 'arm-right', 'legs', 'shoes', 'shoe-left', 'shoe-right',
];
const POSE_LAYERS = [...MASTER_LAYERS, 'head-tilt', 'arm-left-sleeve', 'arm-right-sleeve'];
const WORDMARK = ['wordmark', 'sticker-halo', 'plate', 'offset', 'outline', 'swoosh', 'lettering', 'word-say', 'word-what', 'word-question'];
const LOGO_LAYERS: Record<string, string[]> = {
  'logo_stacked.svg': ['logo-stacked', ...WORDMARK, 'head-sticker-halo', 'mascot-head', ...HEAD_LAYERS],
  'logo_horizontal.svg': ['logo-horizontal', ...WORDMARK],
  'icon_app.svg': ['icon-app', 'tile', 'mascot-head', ...HEAD_LAYERS],
  'icon_profile.svg': [
    'icon-profile', 'disc', 'bust', 'ring', 'mascot-body', 'mascot-head', 'backpack', 'body', 'backpack-straps',
    'question-mark', 'arm-right', 'arm-left', ...HEAD_LAYERS,
  ],
  'icon_mono.svg': ['icon-mono', 'mono-ink', 'mono-mask', 'mono-halo', ...HEAD_LAYERS.map((l) => `mono-${l}`)],
  'wordmark_tagline.svg': ['wordmark-tagline', 'tagline-halo', 'tagline-plate', 'tagline-lettering', 'tagline-text'],
};
/** Layer ids a file must carry; undefined for a file the test does not know (a new file needs a rule here). */
function requiredLayers(rel: string): string[] | undefined {
  if (rel === 'mascot/mascot_front.svg') return MASTER_LAYERS;
  if (rel.startsWith('mascot/heads/')) return HEAD_LAYERS;
  if (rel.startsWith('mascot/views/')) return VIEW_LAYERS;
  if (rel.startsWith('mascot/poses/')) return POSE_LAYERS;
  if (rel.startsWith('mascot/mouths/')) return ['mouth']; // talking mouths: one #mouth group each (mouths/README.md)
  if (rel.startsWith('logo/')) return LOGO_LAYERS[rel.split('/').pop() ?? ''];
  return undefined;
}

const MASTER = 'mascot/mascot_front.svg';
const HEADS = FILES.filter((f) => f.startsWith('mascot/heads/'));
const POSE_FACES: Record<string, string> = {
  'mascot/poses/pose_presenting.svg': MASTER,
  'mascot/poses/pose_shrug_laugh.svg': 'mascot/heads/head_excited.svg',
  'mascot/poses/pose_reading_question.svg': 'mascot/heads/head_thinking.svg',
  'mascot/poses/pose_investigating.svg': 'mascot/heads/head_investigating.svg',
  'mascot/poses/pose_shocked.svg': 'mascot/heads/head_shocked.svg',
};

// ------------------------------------------------------------------------------------------ structure

describe('Say What? brand SVGs: structure and palette', () => {
  it('finds the whole set', () => {
    expect(FILES.filter((f) => f.startsWith('mascot/') && !f.startsWith('mascot/mouths/'))).toHaveLength(15); // master, 6 heads, 3 views, 5 poses
    expect(FILES.filter((f) => f.startsWith('mascot/mouths/'))).toHaveLength(18); // 6 speaking expressions x 3 mouth states
    expect(FILES.filter((f) => f.startsWith('logo/'))).toHaveLength(9); // 6 logos and icons, 3 outlined twins
    expect(FILES.filter((f) => f.startsWith('mascot/poses/'))).toEqual(Object.keys(POSE_FACES).sort());
  });

  it.each(FILES)('%s is well-formed SVG 1.1 with its required layer ids', (rel) => {
    const src = read(rel);
    expect(xmlProblem(src)).toBeNull();
    const root = /<svg\b[^>]*>/.exec(src)?.[0] ?? '';
    expect(root).toMatch(/\sversion="1\.1"/);
    expect(root).toMatch(/\sviewBox="[^"]+"/);
    const forbidden = [
      /<image\b/, /<filter\b|\sfilter=/, /<(?:linear|radial)Gradient\b/, /<style\b/, /\sstyle="/, /<script\b/,
      /<foreignObject\b/, /<pattern\b/, /data:/, /href="(?!#)/, /url\((?!#)/,
    ].filter((re) => re.test(src));
    expect(forbidden.map(String)).toEqual([]);
    const all = ids(src);
    expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
    const refs = [...src.matchAll(/url\(#([^)]+)\)|href="#([^"]+)"/g)].map((m) => m[1] ?? m[2] ?? '');
    expect(refs.filter((r) => !all.includes(r))).toEqual([]);
    const required = requiredLayers(rel);
    expect(required, `no layer rule for ${rel}`).toBeDefined();
    expect((required ?? []).filter((id) => !all.includes(id))).toEqual([]);
  });

  it.each(FILES)('%s paints with the palette tokens only', (rel) => {
    let src = read(rel);
    if (rel === 'logo/icon_mono.svg') {
      // The mono icon's luminance mask may use black; outside it the icon paints white only (SPEC_BRAND §5).
      src = src.replace(/<mask\b[\s\S]*?<\/mask>/, '');
      const painted = new Set([...src.matchAll(/\s(?:fill|stroke)="([^"]*)"/g)].map((m) => m[1]).filter((v) => v !== 'none'));
      expect([...painted]).toEqual(['#FFFFFF']);
    }
    const paints = [...src.matchAll(/\s(?:fill|stroke|color|stop-color|flood-color|lighting-color)="([^"]*)"/g)].map((m) => m[1] ?? '');
    expect(paints.filter((v) => v !== 'none' && !TOKENS.has(v))).toEqual([]);
    const hexes = [...src.matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0].toUpperCase());
    expect(hexes.filter((h) => !TOKENS.has(h))).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------ shared geometry

describe('Say What? brand SVGs: shared head geometry', () => {
  const master = read(MASTER);
  const masterHead = headCore(master);

  it('the master head is the shared reference', () => {
    expect(masterHead.length).toBeGreaterThan(2000);
    expect(group(master, 'face')).toContain('<g id="eyes"');
  });

  it.each(HEADS)('%s carries the master #head and head defs unchanged', (rel) => {
    const src = read(rel);
    expect(headCore(src)).toBe(masterHead);
    for (const id of ['casing-shape', 'casing-clip', 'screen-shape']) expect(def(src, id), id).toBe(def(master, id));
  });

  it.each(Object.keys(POSE_FACES))('%s keeps the master head and body; only the arms, props and tilt change', (rel) => {
    const src = read(rel);
    expect(FILES).toContain(rel);
    expect(headCore(src)).toBe(masterHead);
    expect(flat(group(src, 'face'))).toBe(flat(group(read(POSE_FACES[rel] ?? ''), 'face')));
    for (const id of ['backpack', 'legs', 'shoes', 'body', 'backpack-straps', 'question-mark']) expect(flat(group(src, id)), id).toBe(flat(group(master, id)));
    for (const id of ['casing-shape', 'casing-clip', 'screen-shape', 'torso-clip', 'shoe-right-clip', 'shoe-left-clip']) expect(def(src, id), id).toBe(def(master, id));
    const tilt = Number(/<g id="head-tilt" transform="rotate\((-?[\d.]+) 500 766\)">/.exec(src)?.[1]);
    expect(Math.abs(tilt)).toBeLessThanOrEqual(6); // SPEC §13: the head turns only about the neck pivot
  });

  it('the reading pose keeps the chest question mark clear of a red book', () => {
    const book = group(read('mascot/poses/pose_reading_question.svg'), 'prop-book');
    expect(book).not.toBe('');
    expect(book).not.toContain('#E53935');
  });

  it('views: the 3/4 and side faces are the master face; vents only on the right side panel; ink-only bags', () => {
    const v = (n: string) => read(`mascot/views/mascot_${n}.svg`);
    for (const n of ['three_quarter', 'side']) {
      expect(flat(group(v(n), 'face')), n).toBe(flat(group(master, 'face')));
      expect(def(v(n), 'mouth-default-clip'), n).toBe(def(master, 'mouth-default-clip'));
      // SPEC §12: the flat ink bag sticks out past the figure there; a light detail would float on near-black.
      expect([...group(v(n), 'backpack').matchAll(/#[0-9A-Fa-f]{6}/g)].map((m) => m[0]).filter((c) => c !== '#0B0B0E'), n).toEqual([]);
    }
    for (const n of ['three_quarter', 'back']) expect(def(v(n), 'casing-shape'), n).toBe(def(master, 'casing-shape'));
    const vents = (n: string) => ids(group(v(n), 'vents')).filter((id) => id.startsWith('vent-'));
    expect(vents('three_quarter')).toEqual(['vent-1', 'vent-2', 'vent-3', 'vent-4']);
    expect(vents('side')).toEqual([]);
    expect(vents('back')).toEqual([]);
  });

  it.each(['logo/logo_stacked.svg', 'logo/outlined/logo_stacked.svg', 'logo/icon_app.svg', 'logo/icon_profile.svg'])(
    '%s carries the master head with the brand face (the default face, brows tilted 13 deg)',
    (rel) => {
      const src = read(rel);
      expect(headCore(src)).toBe(masterHead);
      const brand = group(src, 'face')
        .replace(/ transform="rotate\(-?13 (?:447|613) 394\)"/g, '')
        .replace(/<!-- expression: brand[^>]*-->/, '<!-- expression: default -->');
      expect(flat(brand)).toBe(flat(group(master, 'face')));
      for (const id of ['casing-shape', 'casing-clip', 'screen-shape', 'mouth-default-clip']) expect(def(src, id), id).toBe(def(master, id));
    },
  );

  it('the profile icon carries the master body groups; the mono icon head matches the app icon head', () => {
    const profile = read('logo/icon_profile.svg');
    for (const id of ['backpack', 'body', 'backpack-straps', 'question-mark', 'arm-right', 'arm-left']) expect(flat(group(profile, id)), id).toBe(flat(group(master, id)));
    const neutral = (markup: string) => flat(markup).replace(/#[0-9A-Fa-f]{6}/g, '#C');
    const mono = group(read('logo/icon_mono.svg'), 'mono-head').replace(/id="mono-/g, 'id="');
    expect(neutral(mono)).toBe(neutral(group(read('logo/icon_app.svg'), 'head')));
  });

  it.each(['mascot/mascot_front.svg', ...['neutral', 'shocked', 'excited', 'skeptical'].map((f) => `mascot/heads/head_${f}.svg`)])(
    '%s: the symmetric face is centred on the screen glass at x = 530 (SPEC §8)',
    async (rel) => {
      const src = read(rel);
      const face = group(src, 'face');
      const clips = [...face.matchAll(/url\(#([^)]+)\)/g)].map((m) => def(src, m[1] ?? '')).join('');
      // The face alone, in master units, at 0.5 px per unit.
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1000 1400" width="500" height="700"><defs>${clips}</defs>${face}</svg>`;
      const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let x0 = Infinity;
      let x1 = -Infinity;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          if ((data[(y * info.width + x) * 4 + 3] ?? 0) > 127) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x + 1);
          }
        }
      }
      expect(Math.abs(x0 + x1 - 530)).toBeLessThanOrEqual(5); // (x0 + x1) / 2 px = (x0 + x1) units
    },
  );
});

// ------------------------------------------------------------------------------------------ talking mouths

/**
 * The speaking expressions (brand/say-what/mascot/mouths/README.md): the approved file each mouth comes
 * from and the state that is that approved mouth. The skeptical face has none: it is mouthless, keeps
 * its empty mouth at rest and shows a short flat line between words (SW-014). Neutral is mouthless and
 * never speaks.
 */
const SPEAKING: Record<string, { source: string; approved: string | null }> = {
  default: { source: MASTER, approved: 'open' },
  excited: { source: 'mascot/heads/head_excited.svg', approved: 'open' },
  shocked: { source: 'mascot/heads/head_shocked.svg', approved: 'open' },
  thinking: { source: 'mascot/heads/head_thinking.svg', approved: 'closed' },
  investigating: { source: 'mascot/heads/head_investigating.svg', approved: 'closed' },
  skeptical: { source: 'mascot/heads/head_skeptical.svg', approved: null },
};
const MOUTH_STATES = ['closed', 'half', 'open'];
const MOUTHS = FILES.filter((f) => f.startsWith('mascot/mouths/'));
/** The clipPath elements `markup` references, verbatim from `src`. */
const clipsUsed = (src: string, markup: string): string[] =>
  [...markup.matchAll(/url\(#([^)]+)\)/g)].map((m) => new RegExp(`<clipPath id="${m[1] ?? ''}">[\\s\\S]*?</clipPath>`).exec(src)?.[0] ?? `missing ${m[1] ?? ''}`);

describe('Say What? talking mouths (mascot/mouths)', () => {
  it('has the closed, half and open states of each speaking expression, and none for neutral', () => {
    expect(MOUTHS).toEqual(Object.keys(SPEAKING).flatMap((e) => MOUTH_STATES.map((s) => `mascot/mouths/${e}_${s}.svg`)).sort());
  });

  it.each(Object.entries(SPEAKING).filter(([, s]) => s.approved !== null))('%s: the approved state is the approved mouth, byte for byte', (expr, { source, approved }) => {
    const src = read(source);
    const mouth = group(group(src, 'face'), 'mouth');
    const file = read(`mascot/mouths/${expr}_${approved}.svg`);
    expect(mouth).not.toBe('');
    expect(group(file, 'mouth')).toBe(mouth);
    expect(clipsUsed(file, mouth)).toEqual(clipsUsed(src, mouth));
  });

  it('skeptical: the approved face stays mouthless, and closed is a short flat line across the mouth corners (SW-014)', () => {
    // The approved face keeps its empty mouth at rest, so no state may be that empty group.
    expect(group(group(read(SPEAKING.skeptical!.source), 'face'), 'mouth')).toBe('<g id="mouth"/>');
    for (const state of MOUTH_STATES) expect(ids(group(read(`mascot/mouths/skeptical_${state}.svg`), 'mouth')).length, state).toBeGreaterThan(1);
    // One horizontal line from corner to corner of the half and open mouths, which share their flat top edge.
    const line = /<path id="mouth-line" d="M (\d+) (\d+) L (\d+) (\d+)"\/>/.exec(read('mascot/mouths/skeptical_closed.svg'));
    expect(line?.slice(1).map(Number)).toEqual([490, 604, 570, 604]);
    for (const state of ['half', 'open']) expect(read(`mascot/mouths/skeptical_${state}.svg`)).toContain('-cavity" fill="#0B0B0E" d="M 490 604 L 570 604 ');
  });

  it.each(MOUTHS)('%s is one mouth group in master units, ready for #face', (rel) => {
    const src = read(rel);
    const [, expr = '', state = ''] = /([a-z]+)_([a-z]+)\.svg$/.exec(rel) ?? [];
    expect(/<svg\b[^>]*>/.exec(src)?.[0]).toContain('viewBox="282 317 498 393"'); // the screen's outer box
    expect(ids(src).filter((id) => id === 'mouth')).toHaveLength(1);
    const mouth = group(src, 'mouth');
    expect(src.trimEnd().endsWith(`${mouth}\n</svg>`)).toBe(true);
    expect(mouth).not.toMatch(/\stransform=/);
    expect(src).not.toMatch(/awaiting/i);
    if (SPEAKING[expr]?.approved === state) return; // the approved ids, checked above
    // A new state says it was approved (SW-014).
    expect(/<desc>([^<]*)<\/desc>/.exec(src)?.[1]).toContain('approved by the owner on 2026-12-03 (SW-014)');
    const clips = ids(src).filter((id) => id.endsWith('-clip'));
    if (mouth.includes('clip-path=')) {
      // A new open mouth: an ink cavity, a red tongue clipped to it, a 12 u rim (SPEC §5).
      const id = `mouth-${expr}-${state}`;
      expect(ids(mouth)).toEqual(['mouth', `${id}-cavity`, 'tongue', `${id}-rim`]);
      expect(clips).toEqual([`${id}-clip`]);
      expect(mouth).toContain(`<g clip-path="url(#${id}-clip)"><path id="tongue" fill="#E53935"`);
      expect(mouth).toContain(`<path id="${id}-rim" fill="none" stroke="#0B0B0E" stroke-width="12"`);
    } else {
      // A new closed mouth: one 16 u ink line with round caps, like the approved line mouths.
      expect(ids(mouth)).toEqual(['mouth', 'mouth-line']);
      expect(mouth.startsWith('<g id="mouth" fill="none" stroke="#0B0B0E" stroke-width="16" stroke-linecap="round">')).toBe(true);
      expect(clips).toEqual([]);
    }
  });

  it('gives every clipPath its own id, so a rig can hold all of an expression\'s clips at once', () => {
    const clipIds = MOUTHS.flatMap((rel) => ids(read(rel)).filter((id) => id.endsWith('-clip')));
    expect(clipIds.filter((id, i) => clipIds.indexOf(id) !== i)).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------ render fingerprints

/** Pixels per fingerprint (the size follows each file's aspect ratio). */
const AREA = 40_000;
/** A pixel differs when a channel moves by more than this; a fingerprint matches when few pixels differ. */
const CHANNEL_TOLERANCE = 32;
const allowedPixels = (n: number) => Math.max(4, Math.round(n * 0.0005));
const fingerprintPath = (rel: string) => join(FINGERPRINTS, rel.replace(/\.svg$/, '.png'));

/** The file rendered small and flattened on mid grey (white and ink both stay visible). */
function render(rel: string): ReturnType<typeof sharp> {
  let src = read(rel);
  // Live text needs the brand font installed; the outlined twins in logo/outlined/ carry the lettering.
  if (/^logo\/[^/]+\.svg$/.test(rel)) src = src.replace(/<text\b[^>]*>[\s\S]*?<\/text>/g, '');
  const viewBox = (/viewBox="([^"]+)"/.exec(src)?.[1] ?? '').trim().split(/[\s,]+/).map(Number);
  const vw = viewBox[2] ?? 1;
  const vh = viewBox[3] ?? 1;
  const k = Math.sqrt(AREA / (vw * vh));
  return sharp(Buffer.from(src), { density: 72 * k })
    .resize(Math.max(1, Math.round(vw * k)), Math.max(1, Math.round(vh * k)), { fit: 'fill' })
    .flatten({ background: '#808080' })
    .removeAlpha();
}

describe('Say What? brand SVGs: render fingerprints', () => {
  it.each(FILES)('%s matches its fingerprint', async (rel) => {
    const out = fingerprintPath(rel);
    if (UPDATE) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, await render(rel).png({ compressionLevel: 9 }).toBuffer());
      return;
    }
    expect(existsSync(out), `no fingerprint for ${rel}: run with UPDATE_BRAND_FINGERPRINTS=1`).toBe(true);
    const now = await render(rel).raw().toBuffer({ resolveWithObject: true });
    const ref = await sharp(readFileSync(out)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([now.info.width, now.info.height]).toEqual([ref.info.width, ref.info.height]);
    let differing = 0;
    for (let p = 0; p < now.data.length; p += 3) {
      const d = Math.max(
        Math.abs((now.data[p] ?? 0) - (ref.data[p] ?? 0)),
        Math.abs((now.data[p + 1] ?? 0) - (ref.data[p + 1] ?? 0)),
        Math.abs((now.data[p + 2] ?? 0) - (ref.data[p + 2] ?? 0)),
      );
      if (d > CHANNEL_TOLERANCE) differing++;
    }
    expect(differing, `${differing} pixels differ from ${relative(BRAND, out)}`).toBeLessThanOrEqual(allowedPixels(now.info.width * now.info.height));
  });

  it('keeps no fingerprint for a file that no longer exists', () => {
    const pngs = (dir: string): string[] =>
      existsSync(dir)
        ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pngs(join(dir, e.name)) : e.name.endsWith('.png') ? [join(dir, e.name)] : []))
        : [];
    const wanted = new Set(FILES.map(fingerprintPath));
    const stale = pngs(FINGERPRINTS).filter((p) => !wanted.has(p));
    if (UPDATE) for (const p of stale) rmSync(p);
    else expect(stale.map((p) => relative(BRAND, p))).toEqual([]);
  });
});
