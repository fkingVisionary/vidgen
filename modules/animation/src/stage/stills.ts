import { readFile } from 'node:fs/promises';
import type { RenderSpec } from '@docengine/core';
import { msToFrame, renderStills, specFrames } from '@docengine/render';
import { LOOK_FRAME_WIDTH, sampleTimes, type LookScene } from './look.ts';

/**
 * FIX-AT-SOURCE (SW-049): the look judge's two frames of each scene (a third and two thirds in: sampleTimes) drawn
 * from the spec as stills before any video is rendered, LOOK_FRAME_WIDTH wide. They are the same composition, browser
 * and settings as the video (renderStills), so what the judge finds in them is fixed before the render, which is made
 * once. A frame two scenes share is drawn once.
 */
export async function stillFrames(
  spec: RenderSpec,
  scenes: readonly Pick<LookScene, 'id' | 'startMs' | 'endMs'>[],
  dir: string,
  opts: { publicDir: string; browserExecutable?: string; signal?: AbortSignal },
): Promise<Map<string, [Uint8Array, Uint8Array]>> {
  const last = specFrames(spec) - 1;
  const frameOf = (ms: number) => Math.min(last, Math.max(0, msToFrame(ms, spec.fps)));
  const wanted = scenes.map((s) => [s.id, sampleTimes(s).map(frameOf) as [number, number]] as const);
  const frames = [...new Set(wanted.flatMap(([, f]) => f))].sort((a, b) => a - b);
  const files = await renderStills(spec, {
    frames,
    outDir: dir,
    publicDir: opts.publicDir,
    scale: Math.min(1, LOOK_FRAME_WIDTH / spec.width),
    ...(opts.browserExecutable ? { browserExecutable: opts.browserExecutable } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const read = new Map<number, Uint8Array>();
  for (const [i, f] of frames.entries()) read.set(f, new Uint8Array(await readFile(files[i]!)));
  return new Map(wanted.map(([id, [a, b]]) => [id, [read.get(a)!, read.get(b)!]]));
}
