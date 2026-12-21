import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PreloadFixtureProps } from './preload.fixture.tsx';

/**
 * FLASH-1 (KI-890) on real tools: a scene's first frame must not be taken
 * before its pictures are drawn. preload.fixture.tsx logs `PRELOAD-FLASH`
 * whenever Remotion marks a frame ready while a scene on the page has not
 * drawn its pictures. The control (the hold as it was) must be caught, so
 * the check is known to see the fault; usePreload must never be.
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const SCENES = 8;

let dir = '';
let serveUrl = '';
const props: PreloadFixtureProps = { scenes: [], framesPerScene: 3 };

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-preload-int-'));
  // Full-size noise pictures, two per scene and none shared, so each scene's load outlasts a frame.
  for (let s = 0; s < SCENES; s++) {
    const refs: string[] = [];
    for (let k = 0; k < 2; k++) {
      const name = `s${s}-${k}.png`;
      execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=1920x1080', '-frames:v', '1', '-vf', `noise=alls=100:allf=u:all_seed=${s * 10 + k + 1}`, join(dir, name)]);
      refs.push(name);
    }
    props.scenes.push(refs);
  }
  serveUrl = await bundle({ entryPoint: fileURLToPath(new URL('./preload.fixture.tsx', import.meta.url)), publicDir: dir, onProgress: () => undefined });
}, 300_000);

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  if (serveUrl) await rm(serveUrl, { recursive: true, force: true });
});

/** The scenes caught with their pictures not drawn when a frame was taken. */
const flashes = async (id: string): Promise<string[]> => {
  const inputProps = props as Record<string, unknown>;
  const composition = await selectComposition({ serveUrl, id, inputProps, browserExecutable, logLevel: 'error' });
  const caught: string[] = [];
  await renderMedia({
    composition,
    serveUrl,
    inputProps,
    codec: 'h264',
    muted: true,
    enforceAudioTrack: false,
    outputLocation: join(dir, `${id}.mp4`),
    overwrite: true,
    browserExecutable,
    concurrency: 1,
    logLevel: 'error',
    onBrowserLog: (log) => {
      const m = /PRELOAD-FLASH (\d+)/.exec(log.text);
      if (m) caught.push(m[1] ?? '');
    },
  });
  return caught;
};

describe('a scene is drawn before its first frame is taken (KI-890)', () => {
  it('catches the hold that ended as the pictures loaded', { timeout: 300_000 }, async () => {
    expect((await flashes('preload-early')).length).toBeGreaterThan(0);
  });

  it('usePreload holds every scene until its pictures are drawn', { timeout: 300_000 }, async () => {
    expect(await flashes('preload')).toEqual([]);
  });
});
