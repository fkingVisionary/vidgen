import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RenderSpec, RenderTemplate } from '@docengine/core';
import { msToFrame, sceneTimings, specFrames } from './compositions/timing.ts';

/**
 * A render in chunks (docs/design/RENDER_RESUME.md, KI-23): the pure parts.
 * A chunk is a run of frames of the silent picture, cut where a scene starts
 * (a hard cut first), rendered from the whole spec with a frame range, stored
 * under its digest, and joined by stream copy. Its digest is what its frames
 * show: the drawing code they run, the spec's slice on screen in them and
 * the bytes of the files that slice names. A stored chunk whose digest is
 * still the one a new attempt computes is what that attempt would draw.
 */

/** The chunk files' format: a change to what a chunk file holds, or how it is encoded or joined, moves it. */
export const CHUNK_FORMAT = 'render-chunk.1';
/** About how much video one chunk holds: a deploy loses at most the chunk in hand. */
export const CHUNK_TARGET_MS = 60_000;
/** A chunk ends between half and one and a half targets in (a video up to 1.5 targets long is one chunk). */
const WINDOW = { min: 0.5, max: 1.5 } as const;

export interface ChunkPlan {
  index: number;
  /** Frames a..b of the spec's clock, both included. */
  fromFrame: number;
  toFrame: number;
  frames: number;
  /** The scene (0-based, in spec order) on top at the chunk's first frame: "resumed at scene n". */
  firstScene: number;
  /** Every scene (0-based) on screen in a..b. */
  scenes: number[];
  /** Whether the chunk starts at a hard cut (or at frame 0). */
  atCut: boolean;
}

/**
 * The spec's chunks: about `targetMs` each, cut at a scene's first frame. A
 * hard cut (the scene cuts in, the one before cuts out, they do not overlap)
 * nearest the target within the window is preferred, then any scene start
 * nearest it, then (a scene longer than the window) the target frame itself.
 * One chunk when the whole video fits in the window. Pure: the same spec and
 * target always give the same chunks.
 */
export function planChunks(spec: Pick<RenderSpec, 'durationMs' | 'fps' | 'transitionMs' | 'scenes'>, targetMs: number = CHUNK_TARGET_MS): ChunkPlan[] {
  const total = specFrames(spec);
  const target = Math.max(1, msToFrame(targetMs, spec.fps));
  const timings = sceneTimings(spec);
  const starts = spec.scenes.map((s, i) => {
    const prev = spec.scenes[i - 1];
    const hard = i > 0 && !!prev && s.transitionIn === 'cut' && prev.transitionOut === 'cut' && msToFrame(prev.endMs, spec.fps) <= timings[i]!.from;
    return { frame: timings[i]!.from, hard };
  });
  const cuts: { frame: number; hard: boolean }[] = [];
  let from = 0;
  while (total - from > Math.floor(target * WINDOW.max)) {
    const lo = from + Math.ceil(target * WINDOW.min);
    const hi = from + Math.floor(target * WINDOW.max);
    const want = from + target;
    const inWindow = starts.filter((s) => s.frame >= lo && s.frame <= hi && s.frame < total);
    const nearest = (xs: typeof inWindow) => [...xs].sort((x, y) => Math.abs(x.frame - want) - Math.abs(y.frame - want) || x.frame - y.frame)[0];
    const cut = nearest(inWindow.filter((s) => s.hard)) ?? nearest(inWindow) ?? { frame: want, hard: false };
    cuts.push(cut);
    from = cut.frame;
  }
  const edges = [{ frame: 0, hard: true }, ...cuts];
  return edges.map((e, index) => {
    const a = e.frame;
    const b = (edges[index + 1]?.frame ?? total) - 1;
    const scenes = timings.flatMap((t, i) => (t.from <= b && t.from + t.durationInFrames - 1 >= a ? [i] : []));
    const firstScene = Math.max(0, timings.reduce((top, t, i) => (t.from <= a && t.from + t.durationInFrames - 1 >= a ? i : top), -1));
    return { index, fromFrame: a, toFrame: b, frames: b - a + 1, firstScene, scenes, atCut: e.hard };
  });
}

/**
 * What a chunk's frames show of the spec: the video's frame, size, style,
 * boundary and transition length, every scene's id, template and times (a
 * scene's ramps depend on its neighbours', and the captions are cut at scene
 * starts), the whole of each scene on screen in the chunk, and the captions
 * and the narrator whole (conservative: they are planned over the whole
 * video). The narration's file is not drawn and is left out.
 */
export function specSlice(spec: RenderSpec, chunk: Pick<ChunkPlan, 'scenes'>): Record<string, unknown> {
  return {
    version: spec.version,
    fps: spec.fps,
    width: spec.width,
    height: spec.height,
    durationMs: spec.durationMs,
    transitionMs: spec.transitionMs,
    style: spec.style,
    boundary: spec.boundary ?? null,
    timeline: spec.scenes.map((s) => [s.id, s.template, s.startMs, s.endMs, s.transitionIn, s.transitionOut]),
    scenes: chunk.scenes.map((i) => spec.scenes[i]),
    captions: spec.captions ?? null,
    narrator: spec.narrator ?? null,
  };
}

/** JSON with every object's keys sorted (undefined members dropped): the same value always hashes the same. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v).sort()) {
        const x = (v as Record<string, unknown>)[k];
        if (x !== undefined) out[k] = sort(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

export const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

/** sha256 of a file, streamed. */
export async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part as Buffer);
  return hash.digest('hex');
}

/** Every string in a value (object keys left out). */
const stringsIn = (v: unknown, out: Set<string> = new Set()): Set<string> => {
  if (typeof v === 'string') out.add(v);
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) stringsIn(x, out);
  return out;
};

/**
 * The sha256 of every file of the public directory a slice names (a sprite,
 * a set, the narrator's vector set): by its path as the spec writes it. A
 * string that names no file there (a word, a colour, a URL) is passed over.
 * `cache` keeps one hash per path across a render's chunks.
 */
export async function sliceFiles(slice: unknown, publicDir: string | undefined, cache: Map<string, string | null> = new Map()): Promise<Record<string, string>> {
  if (!publicDir) return {};
  const root = resolve(publicDir);
  const out: Record<string, string> = {};
  for (const s of [...stringsIn(slice)].sort()) {
    if (!s || s.length > 1024 || s.includes('\0') || isAbsolute(s) || /^[a-z]+:\/\//i.test(s)) continue;
    const path = resolve(root, normalize(s));
    if (!path.startsWith(root + sep)) continue;
    if (!cache.has(path)) {
      const st = await stat(path).catch(() => null);
      cache.set(path, st?.isFile() ? await fileSha256(path) : null);
    }
    const h = cache.get(path);
    if (h) out[s] = h;
  }
  return out;
}

/** A chunk's digest: its format and frames, the drawing code of its templates, its slice and the files the slice names. */
export function chunkDigest(p: { identity: DrawingIdentity; chunk: Pick<ChunkPlan, 'fromFrame' | 'toFrame' | 'scenes'>; spec: RenderSpec; files: Record<string, string> }): string {
  const templates = [...new Set(p.chunk.scenes.map((i) => p.spec.scenes[i]!.template))].sort();
  return sha256(
    canonicalJson({
      format: CHUNK_FORMAT,
      frames: [p.chunk.fromFrame, p.chunk.toFrame],
      drawing: { shared: p.identity.shared, templates: Object.fromEntries(templates.map((t) => [t, p.identity.templates[t] ?? null])) },
      slice: specSlice(p.spec, p.chunk),
      files: p.files,
    }),
  );
}

// ── The drawing code ───────────────────────────────────────────────────────

/**
 * Each scene template's own composition file (the episode composition's
 * switch). A unit test checks it against episode.tsx's imports.
 */
export const TEMPLATE_FILES: Record<RenderTemplate, string> = {
  painted: 'painted.tsx',
  map: 'map.tsx',
  document: 'document.tsx',
  chart: 'chart.tsx',
  timeline: 'timeline.tsx',
  motion: 'motion.tsx',
  stage: 'stage.tsx',
  presenter: 'presenter.tsx',
  clip: 'clip.tsx',
  'title-flash': 'title-flash.tsx',
};

/** The drawing code's identity: the shared part every frame runs, and each template's own. */
export interface DrawingIdentity {
  shared: string;
  templates: Partial<Record<RenderTemplate, string>>;
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** packages/render (its src, fonts and package.json). */
export const RENDER_PACKAGE_DIR = resolve(HERE, '..');
/** packages/core/src: where the compositions' '@docengine/core' values are declared. */
export const CORE_SOURCE_DIR = resolve(HERE, '..', '..', 'core', 'src');

const IMPORT_RE = /(?:^|\n)[ \t]*(import|export)[ \t]+(type[ \t]+)?([\s\S]*?)[ \t\n]*from[ \t]+['"]([^'"]+)['"]/g;
const BARE_IMPORT_RE = /(?:^|\n)[ \t]*import[ \t]+['"]([^'"]+)['"]/g;

/** A module's value imports: what it names from each specifier (type-only imports and members dropped; a default or namespace import as "*"). */
export function valueImports(source: string): { from: string; names: string[] }[] {
  const out: { from: string; names: string[] }[] = [];
  for (const m of source.matchAll(IMPORT_RE)) {
    if (m[2]) continue;
    const clause = m[3]!;
    if (m[1] === 'export' && !/[{*]/.test(clause)) continue;
    const braced = /\{([\s\S]*)\}/.exec(clause)?.[1] ?? '';
    const names = braced
      .split(',')
      .map((x) => x.trim())
      .filter((x) => x && !x.startsWith('type '))
      .map((x) => x.split(/\s+as\s+/)[0]!.trim());
    const rest = clause.replace(/\{[\s\S]*\}/, '').replace(/,/g, ' ').trim();
    out.push({ from: m[4]!, names: [...names, ...(rest ? ['*'] : [])] });
  }
  for (const m of source.matchAll(BARE_IMPORT_RE)) out.push({ from: m[1]!, names: ['*'] });
  return out;
}

/** Top-level declarations of a TypeScript module: name → its text (from its line to the next top-level line). Types and interfaces are left out. */
export function topLevelDeclarations(source: string): Map<string, string> {
  const lines = source.split('\n');
  const DECL = /^(?:export\s+)?(?:declare\s+)?(?:async\s+)?(const|let|var|function\*?|class|abstract\s+class|enum|type|interface)\s+([A-Za-z_$][\w$]*)/;
  const out = new Map<string, string>();
  let cur: { name: string; kind: string; lines: string[] } | null = null;
  const close = () => {
    if (cur && cur.kind !== 'type' && cur.kind !== 'interface') out.set(cur.name, (out.get(cur.name) ?? '') + cur.lines.join('\n'));
    cur = null;
  };
  for (const line of lines) {
    // A new top-level statement: anything at column 0 but a closing bracket.
    if (/^[^\s})\]]/.test(line)) {
      close();
      const m = DECL.exec(line);
      if (m) cur = { name: m[2]!, kind: m[1]!.replace(/\s+/g, ' '), lines: [line] };
      continue;
    }
    cur?.lines.push(line);
  }
  close();
  return out;
}

const WORD = /[A-Za-z_$][\w$]*/g;
const RUNTIME_PACKAGES = /^(remotion|@remotion\/.+|react|react-dom)$/;

/** Every file under a directory (recursive). */
const walkFiles = async (dir: string): Promise<string[]> => ((await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])) as { isFile(): boolean; name: string; parentPath: string }[]).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

/** Where each name '@docengine/core' exports is declared (its non-test source files). */
async function coreDeclarations(coreDir: string): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  for (const file of (await walkFiles(coreDir)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort()) {
    for (const name of topLevelDeclarations(await readFile(file, 'utf8')).keys()) if (!index.has(name)) index.set(name, file);
  }
  return index;
}

/**
 * The text of the core declarations a set of names needs: each name's own,
 * and every top-level declaration of its module (or one it imports
 * relatively) whose name appears in an included one. A word-level closure:
 * it may take in more than is used, never less of what a name's text names.
 */
export async function coreClosure(names: Iterable<string>, coreDir: string = CORE_SOURCE_DIR, index?: Map<string, string>): Promise<{ text: Map<string, string>; missing: string[] }> {
  const where = index ?? (await coreDeclarations(coreDir));
  const sources = new Map<string, { decls: Map<string, string>; imports: Map<string, string> }>();
  const load = async (file: string) => {
    let s = sources.get(file);
    if (!s) {
      const src = await readFile(file, 'utf8');
      const imports = new Map<string, string>();
      for (const i of valueImports(src)) if (i.from.startsWith('.')) for (const n of i.names) if (n !== '*') imports.set(n, resolve(dirname(file), i.from));
      s = { decls: topLevelDeclarations(src), imports };
      sources.set(file, s);
    }
    return s;
  };
  const text = new Map<string, string>();
  const missing: string[] = [];
  const queue: [string, string | undefined][] = [...names].map((n) => [n, where.get(n)]);
  while (queue.length) {
    const [name, file] = queue.shift()!;
    if (!file) {
      missing.push(name);
      continue;
    }
    const key = `${relative(coreDir, file)}#${name}`;
    if (text.has(key)) continue;
    const mod = await load(file);
    const decl = mod.decls.get(name);
    if (decl === undefined) {
      // Not declared here (a type, or re-exported): its declaration where the index found it, if elsewhere.
      if (where.get(name) && where.get(name) !== file) queue.push([name, where.get(name)]);
      else text.set(key, '');
      continue;
    }
    text.set(key, decl);
    for (const w of new Set(decl.match(WORD) ?? [])) {
      if (w === name) continue;
      if (mod.decls.has(w)) queue.push([w, file]);
      else if (mod.imports.has(w)) queue.push([w, mod.imports.get(w)]);
    }
  }
  return { text, missing: [...new Set(missing)].sort() };
}

interface Closure {
  files: Set<string>;
  coreNames: Set<string>;
  packages: Set<string>;
}

/** The relative-import closure of `roots` inside the render package, stopping at `stops`; what each file names from core and from the runtime packages. */
async function renderClosure(roots: readonly string[], stops: ReadonlySet<string>): Promise<Closure> {
  const c: Closure = { files: new Set(), coreNames: new Set(), packages: new Set() };
  const queue = [...roots];
  while (queue.length) {
    const file = queue.shift()!;
    if (c.files.has(file)) continue;
    c.files.add(file);
    if (!/\.(tsx?|jsx?|mjs)$/.test(file)) continue;
    for (const i of valueImports(await readFile(file, 'utf8'))) {
      if (i.from.startsWith('.')) {
        const next = resolve(dirname(file), i.from);
        if (!stops.has(next)) queue.push(next);
      } else if (i.from === '@docengine/core') for (const n of i.names) c.coreNames.add(n);
      else if (RUNTIME_PACKAGES.test(i.from)) c.packages.add(i.from);
    }
  }
  return c;
}

/** The hash of a closure: its files' bytes by path, the core text its names need, the runtime packages' pinned versions. */
async function closureHash(c: Closure, coreText: Map<string, string>, versions: Record<string, string>): Promise<string> {
  const files: [string, string][] = [];
  for (const f of [...c.files].sort()) files.push([relative(RENDER_PACKAGE_DIR, f).split(sep).join('/'), sha256(await readFile(f))]);
  return sha256(canonicalJson({ files, core: [...coreText].sort(([a], [b]) => a.localeCompare(b)), packages: [...c.packages].sort().map((p) => `${p}@${versions[p] ?? '?'}`) }));
}

/**
 * The drawing code's identity, read from the source the bundle is built
 * from (the image ships it): the shared part (the composition entry's
 * closure, every template file left out) and each template's own (its
 * file's closure less the shared files). Each part hashes its files, the
 * core declarations its '@docengine/core' values need, and the pinned
 * Remotion and React versions. The encoder settings and the browser are
 * added by the caller (renderIdentity).
 */
export async function drawingIdentity(): Promise<DrawingIdentity & { missing: string[] }> {
  const compositions = join(RENDER_PACKAGE_DIR, 'src', 'compositions');
  const pkg = JSON.parse(await readFile(join(RENDER_PACKAGE_DIR, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
  const versions = pkg.dependencies ?? {};
  const templateFiles = Object.entries(TEMPLATE_FILES).map(([t, f]) => [t as RenderTemplate, join(compositions, f)] as const);
  const stops = new Set(templateFiles.map(([, f]) => f));
  const index = await coreDeclarations(CORE_SOURCE_DIR);
  const shared = await renderClosure([join(compositions, 'entry.ts')], stops);
  const sharedCore = await coreClosure(shared.coreNames, CORE_SOURCE_DIR, index);
  const missing = new Set(sharedCore.missing);
  const templates: Partial<Record<RenderTemplate, string>> = {};
  for (const [t, file] of templateFiles) {
    const own = await renderClosure([file], new Set([...stops].filter((f) => f !== file)));
    for (const f of shared.files) own.files.delete(f);
    const core = await coreClosure(own.coreNames, CORE_SOURCE_DIR, index);
    for (const k of sharedCore.text.keys()) core.text.delete(k);
    for (const m of core.missing) missing.add(m);
    for (const p of shared.packages) own.packages.delete(p);
    templates[t] = await closureHash(own, core.text, versions);
  }
  // A core value the closure cannot place (a namespace import, a name declared nowhere): all of core counts, so nothing stale is ever reused.
  if (missing.size) {
    const all = new Map<string, string>();
    for (const f of (await walkFiles(CORE_SOURCE_DIR)).filter((x) => x.endsWith('.ts') && !x.endsWith('.test.ts')).sort()) all.set(relative(CORE_SOURCE_DIR, f), sha256(await readFile(f)));
    sharedCore.text.set('*', canonicalJson([...all]));
  }
  return { shared: await closureHash(shared, sharedCore.text, versions), templates, missing: [...missing].sort() };
}
