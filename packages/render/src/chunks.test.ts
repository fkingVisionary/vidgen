import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, RENDER_TEMPLATES, type RenderScene, type RenderSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { TEMPLATE_FILES, chunkDigest, coreClosure, drawingIdentity, planChunks, sliceFiles, specSlice, topLevelDeclarations, valueImports, type DrawingIdentity } from './chunks.ts';
import { coreSourceDir, renderPackageDir } from './entry-point.ts';

const motion = (id: string, startMs: number, endMs: number, tin: RenderScene['transitionIn'] = 'cut', tout: RenderScene['transitionOut'] = 'cut'): RenderScene => ({
  id,
  shotKey: null,
  startMs,
  endMs,
  transitionIn: tin,
  transitionOut: tout,
  template: 'motion',
  params: { kind: 'chapter', text: id },
});

const spec = (scenes: RenderScene[], extra: Partial<RenderSpec> = {}): RenderSpec => ({
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 640,
  height: 360,
  durationMs: scenes.at(-1)!.endMs,
  transitionMs: 400,
  style: DEFAULT_RENDER_STYLE,
  scenes,
  ...extra,
});

/** Scenes of `ms` each, back to back, every join a hard cut. */
const evenScenes = (n: number, ms: number) => Array.from({ length: n }, (_, i) => motion(`s${i}`, i * ms, (i + 1) * ms));

describe('planChunks', () => {
  it('keeps a video up to one and a half targets in one chunk (rendered exactly as before)', () => {
    expect(planChunks(spec(evenScenes(9, 10_000)))).toEqual([{ index: 0, fromFrame: 0, toFrame: 2699, frames: 2700, firstScene: 0, scenes: [0, 1, 2, 3, 4, 5, 6, 7, 8], atCut: true }]);
  });

  it('cuts a long video at the hard cut nearest each target, covering every frame once, in order', () => {
    const s = spec(evenScenes(30, 7_000));
    const chunks = planChunks(s);
    expect(chunks.map((c) => [c.fromFrame, c.firstScene])).toEqual([
      [0, 0],
      [1890, 9],
      [3780, 18],
    ]);
    expect(chunks.every((c) => c.atCut)).toBe(true);
    expect(chunks[0]!.fromFrame).toBe(0);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i]!.fromFrame).toBe(chunks[i - 1]!.toFrame + 1);
    expect(chunks.at(-1)!.toFrame).toBe(30 * 7 * 30 - 1);
    expect(chunks.reduce((n, c) => n + c.frames, 0)).toBe(6300);
  });

  it('prefers a hard cut to a nearer cross-fade, takes a scene start when no hard cut is in reach, and cuts inside a scene longer than the window', () => {
    // A cross-fade at 60 s (the target), a hard cut at 75 s.
    const a = spec([motion('a', 0, 60_400, 'cut', 'fade'), motion('b', 60_000, 75_000, 'fade', 'cut'), motion('c', 75_000, 150_000)]);
    expect(planChunks(a).map((c) => [c.fromFrame, c.atCut])).toEqual([
      [0, true],
      [2250, true],
    ]);
    // Only cross-fades: the scene start nearest the target.
    const b = spec([motion('a', 0, 50_400, 'cut', 'fade'), motion('b', 50_000, 100_400, 'fade', 'fade'), motion('c', 100_000, 150_000, 'fade', 'cut')]);
    expect(planChunks(b).map((c) => [c.fromFrame, c.firstScene, c.atCut])).toEqual([
      [0, 0, true],
      [1500, 1, false],
      [3000, 2, false],
    ]);
    // One long scene: cut at the target, inside it; both chunks show it.
    const c = spec([motion('long', 0, 150_000)]);
    expect(planChunks(c).map((x) => [x.fromFrame, x.toFrame, x.scenes])).toEqual([
      [0, 1799, [0]],
      [1800, 4499, [0]],
    ]);
  });

  it('lists every scene on screen in a chunk, a cross-fade on both sides', () => {
    const s = spec([motion('a', 0, 60_400, 'cut', 'fade'), motion('b', 60_000, 150_000, 'fade', 'cut')]);
    const [first, second] = planChunks(s);
    expect(first).toMatchObject({ fromFrame: 0, toFrame: 1799, scenes: [0] });
    expect(second).toMatchObject({ fromFrame: 1800, firstScene: 1, scenes: [0, 1] });
  });
});

describe('a chunk digest', () => {
  const identity: DrawingIdentity = { shared: 'shared', templates: Object.fromEntries(RENDER_TEMPLATES.map((t) => [t, `code-of-${t}`])) };
  const base = spec(evenScenes(30, 7_000), { captions: { style: 'bold', words: [{ text: 'hi', startMs: 0, endMs: 500 }] } });
  const digests = (s: RenderSpec, id: DrawingIdentity = identity, files: Record<string, string> = {}) => planChunks(s).map((c) => chunkDigest({ identity: id, chunk: c, spec: s, files }));

  it('is the same for the same spec, code and files, and moves only for the chunks a scene change is on screen in', () => {
    const before = digests(base);
    expect(new Set(before).size).toBe(3);
    expect(digests(structuredClone(base))).toEqual(before);
    // Scene 12 (second chunk) says something else.
    const changed = structuredClone(base);
    (changed.scenes[12]!.params as { text: string }).text = 'changed';
    const after = digests(changed);
    expect(after.map((d, i) => d === before[i])).toEqual([true, false, true]);
    // The narration file is not drawn: changing it changes nothing.
    expect(digests({ ...base, audio: { narration: 'other.wav' } })).toEqual(before);
  });

  it('moves everywhere for a change every chunk shows (the captions, the style, a scene time) and per template for the drawing code', () => {
    const before = digests(base);
    const captions = digests({ ...base, captions: { style: 'bold', words: [{ text: 'ho', startMs: 0, endMs: 500 }] } });
    expect(captions.some((d, i) => d === before[i])).toBe(false);
    const style = digests({ ...base, style: { ...base.style, grain: 0.1 } });
    expect(style.some((d, i) => d === before[i])).toBe(false);
    expect(digests(base, { ...identity, shared: 'other' }).some((d, i) => d === before[i])).toBe(false);
    // The stage's drawing code changed: no chunk here shows a stage scene.
    expect(digests(base, { ...identity, templates: { ...identity.templates, stage: 'new' } })).toEqual(before);
    expect(digests(base, { ...identity, templates: { ...identity.templates, motion: 'new' } }).some((d, i) => d === before[i])).toBe(false);
    // A file's bytes.
    expect(digests(base, identity, { 'a.png': 'x' }).some((d, i) => d === before[i])).toBe(false);
  });

  it('hashes the files a slice names in the public directory, by their bytes, and nothing else', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chunks-files-'));
    try {
      await writeFile(join(dir, 'set.png'), 'one');
      await writeFile(join(dir, 'unused.png'), 'two');
      const slice = { scenes: [{ params: { set: { background: 'set.png' }, text: 'cut', url: 'https://x.test/set.png', escape: '../outside.png' } }] };
      const files = await sliceFiles(slice, dir);
      expect(Object.keys(files)).toEqual(['set.png']);
      await writeFile(join(dir, 'set.png'), 'changed');
      expect((await sliceFiles(slice, dir))['set.png']).not.toBe(files['set.png']);
      expect(await sliceFiles(slice, undefined)).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('slices the spec: every scene time, the scenes on screen whole, the captions and the narrator whole, no audio', () => {
    const s = { ...base, audio: { narration: 'n.wav' } };
    const slice = specSlice(s, { scenes: [3, 4] });
    expect(slice.scenes).toEqual([s.scenes[3], s.scenes[4]]);
    expect((slice.timeline as unknown[]).length).toBe(30);
    expect(slice.captions).toEqual(s.captions);
    expect(slice).not.toHaveProperty('audio');
  });
});

describe('the drawing code identity', () => {
  it('names a composition file for every template, the ones the episode composition draws with', async () => {
    expect(Object.keys(TEMPLATE_FILES).sort()).toEqual([...RENDER_TEMPLATES].sort());
    const episode = await readFile(join(renderPackageDir(), 'src', 'compositions', 'episode.tsx'), 'utf8');
    const imported = valueImports(episode).map((i) => i.from.replace(/^\.\//, ''));
    for (const file of Object.values(TEMPLATE_FILES)) expect(imported).toContain(file);
  });

  it('places every core value the compositions read (so none is left out of the identity) and is stable', async () => {
    const a = await drawingIdentity();
    expect(a.missing).toEqual([]);
    expect(Object.keys(a.templates).sort()).toEqual([...RENDER_TEMPLATES].sort());
    expect(new Set(Object.values(a.templates)).size).toBe(RENDER_TEMPLATES.length);
    const b = await drawingIdentity();
    expect(b).toEqual(a);
  });

  it('reads the drawing code beside the compositions\' entry, wherever this code runs (bundled into the API, its own directory is apps/api/dist)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chunk-identity-'));
    const before = process.env.RENDER_ENTRY_POINT;
    try {
      const here = await drawingIdentity();
      for (const part of ['src', 'fonts', 'package.json']) await cp(join(renderPackageDir(), part), join(dir, 'packages', 'render', part), { recursive: true });
      await cp(coreSourceDir(), join(dir, 'packages', 'core', 'src'), { recursive: true });
      // As the image lays them out, elsewhere: the entry point names the tree, and the identity does not depend on where it is.
      process.env.RENDER_ENTRY_POINT = join(dir, 'packages', 'render', 'src', 'compositions', 'entry.ts');
      expect(renderPackageDir()).toBe(join(dir, 'packages', 'render'));
      expect(coreSourceDir()).toBe(join(dir, 'packages', 'core', 'src'));
      expect(await drawingIdentity()).toEqual(here);
      // It is that tree that is read: a change to one template there changes that template's part only.
      await writeFile(join(dir, 'packages', 'render', 'src', 'compositions', 'stage.tsx'), '\n// changed\n', { flag: 'a' });
      const changed = await drawingIdentity();
      expect(changed.templates.stage).not.toBe(here.templates.stage);
      expect({ ...changed, templates: { ...changed.templates, stage: null } }).toEqual({ ...here, templates: { ...here.templates, stage: null } });
    } finally {
      if (before === undefined) delete process.env.RENDER_ENTRY_POINT;
      else process.env.RENDER_ENTRY_POINT = before;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('follows a core value to the declarations its text names, and no further', async () => {
    const { text, missing } = await coreClosure(['narratorZone', 'DEFAULT_RENDER_STYLE'], coreSourceDir());
    expect(missing).toEqual([]);
    const keys = [...text.keys()];
    expect(keys).toEqual(expect.arrayContaining(['contracts/narrator.ts#narratorZone', 'contracts/render-spec.ts#DEFAULT_RENDER_STYLE', 'contracts/narrator.ts#NARRATOR_LAYOUT']));
    // Nothing of the episode's progress words, the channel profiles' schemas or the storyboard's.
    expect(keys.some((k) => /episode-progress|storyboard\.ts|ChannelProfile/.test(k))).toBe(false);
  });

  it('reads value imports and top-level declarations as the closure needs them', () => {
    expect(valueImports("import { a, type B, c as d } from './x.ts';\nimport type { E } from './y.ts';\nimport f, { g } from 'h';\nexport { i } from './j.ts';\nimport './k.css';")).toEqual([
      { from: './x.ts', names: ['a', 'c'] },
      { from: 'h', names: ['g', '*'] },
      { from: './j.ts', names: ['i'] },
      { from: './k.css', names: ['*'] },
    ]);
    const decls = topLevelDeclarations('export const A = 1;\n/** doc */\nexport function b(x: number) {\n  return x + A;\n}\ntype T = { a: 1 };\nconst c = {\n  k: b(1),\n};\n');
    expect([...decls.keys()]).toEqual(['A', 'b', 'c']);
    expect(decls.get('b')).toContain('return x + A');
    expect(decls.get('c')).toContain('k: b(1)');
  });
});
