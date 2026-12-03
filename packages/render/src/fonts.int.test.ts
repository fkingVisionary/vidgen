import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CARTOON_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderSpec, type RenderStylePack } from '@docengine/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderVideo } from './render.ts';

/**
 * The style pack's fonts in a real render. The machine's fonts are cut down
 * to the system directory (a fontconfig file of its own), so a brand family
 * can only come from the renderer's bundled copy: a title set in the bundled
 * Bebas Neue renders and differs from the same title in the generic
 * sans-serif, and a family that is neither bundled nor installed fails the
 * render loudly instead of falling back.
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';

let dir = '';
const before = process.env.FONTCONFIG_FILE;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-fonts-int-'));
  await mkdir(join(dir, 'fc-cache'));
  await writeFile(
    join(dir, 'fonts.conf'),
    `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n  <dir>/usr/share/fonts</dir>\n  <cachedir>${join(dir, 'fc-cache')}</cachedir>\n</fontconfig>\n`,
  );
  process.env.FONTCONFIG_FILE = join(dir, 'fonts.conf');
});

afterAll(async () => {
  if (before === undefined) delete process.env.FONTCONFIG_FILE;
  else process.env.FONTCONFIG_FILE = before;
  if (dir) await rm(dir, { recursive: true, force: true });
});

const style = (display: string): RenderStylePack => ({ ...CARTOON_RENDER_STYLE, name: 'Font test', fonts: { display, body: 'Montserrat, sans-serif', caption: 'Montserrat, sans-serif' } });

const spec = (s: RenderStylePack): RenderSpec => ({
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 320,
  height: 180,
  durationMs: 600,
  transitionMs: 0,
  style: s,
  scenes: [{ id: 'title', shotKey: null, startMs: 0, endMs: 600, transitionIn: 'cut', transitionOut: 'cut', template: 'motion', params: { kind: 'title', text: 'SAY WHAT', subtitle: 'That actually happened' } }],
  captions: { style: 'subtitle', words: [{ text: 'Say', startMs: 0, endMs: 300 }, { text: 'what?', startMs: 300, endMs: 600 }] },
});

/** The frame at 0.5 s as 8-bit grey pixels. */
const greyFrame = (video: string): Buffer => spawnSync(ffmpeg, ['-v', 'error', '-ss', '0.5', '-i', video, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).stdout;

describe('render fonts', () => {
  it('renders a bundled family the machine does not have', { timeout: 300_000 }, async () => {
    // The cut-down fontconfig has no Bebas Neue: only the bundle can give it.
    const listed = spawnSync('fc-list', [':', 'family'], { env: { ...process.env, FONTCONFIG_FILE: join(dir, 'fonts.conf') } });
    if (listed.status === 0) expect(listed.stdout.toString()).not.toMatch(/Bebas Neue/);
    const brand = join(dir, 'brand.mp4');
    const generic = join(dir, 'generic.mp4');
    await renderVideo(spec(style('"Bebas Neue", sans-serif')), { outFile: brand, browserExecutable, concurrency: 1 });
    await renderVideo(spec(style('sans-serif')), { outFile: generic, browserExecutable, concurrency: 1 });
    const a = greyFrame(brand);
    const b = greyFrame(generic);
    expect(a.length).toBe(320 * 180);
    expect(b.length).toBe(a.length);
    let differ = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 40) differ++;
    // The condensed display face sets the title differently from the fallback.
    expect(differ).toBeGreaterThan(200);
  });

  it("renders a family that is the machine's only font, never taking it for missing (the cut-out cartoon's DejaVu Sans)", { timeout: 300_000 }, async () => {
    // A machine whose only font is DejaVu Sans: every generic family is DejaVu Sans too.
    const only = join(dir, 'only-dejavu');
    await mkdir(join(only, 'fonts'), { recursive: true });
    await mkdir(join(only, 'fc-cache'));
    await copyFile('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', join(only, 'fonts', 'DejaVuSans.ttf'));
    const conf = join(only, 'fonts.conf');
    await writeFile(conf, `<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n  <dir>${join(only, 'fonts')}</dir>\n  <cachedir>${join(only, 'fc-cache')}</cachedir>\n</fontconfig>\n`);
    process.env.FONTCONFIG_FILE = conf;
    try {
      const listed = spawnSync('fc-list', [':', 'family'], { env: { ...process.env, FONTCONFIG_FILE: conf } });
      if (listed.status === 0) expect(listed.stdout.toString().trim()).toBe('DejaVu Sans');
      const out = join(only, 'cartoon.mp4');
      await renderVideo(spec(CARTOON_RENDER_STYLE), { outFile: out, browserExecutable, concurrency: 1 });
      expect(greyFrame(out).length).toBe(320 * 180);
    } finally {
      process.env.FONTCONFIG_FILE = join(dir, 'fonts.conf');
    }
  });

  it('fails loudly on a family that is neither bundled nor installed', { timeout: 300_000 }, async () => {
    await expect(renderVideo(spec(style('"No Such Family Xyz", sans-serif')), { outFile: join(dir, 'missing.mp4'), browserExecutable, concurrency: 1 })).rejects.toThrow(/font family "No Such Family Xyz" \(display\), which is not available/);
    expect(existsSync(join(dir, 'missing.mp4'))).toBe(false);
  });
});
