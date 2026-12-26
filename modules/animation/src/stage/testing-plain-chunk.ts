import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RenderSpec } from '@docengine/core';
import { specFrames, type RenderVideoOptions, type RenderVideoResult } from '@docengine/render';

/**
 * For tests: a chunk of the video without a browser, a moving test picture of the right size and length. Drawing every
 * frame of every scene took most of the time of the tests that run a whole render, and most of them are about what is
 * staged, drawn, asked and paid for, not about the picture. The stills the judges look at, the sound, the joining of
 * the chunks and the checks of the finished file stay real. A test that looks at the video itself does not use it.
 */
export async function plainChunk(spec: RenderSpec, o: RenderVideoOptions): Promise<RenderVideoResult> {
  const { width, height, fps } = spec;
  const [a, b] = o.frameRange ?? [0, specFrames(spec) - 1];
  const frames = b - a + 1;
  const picture = ['-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=${fps}`, '-frames:v', `${frames}`];
  const file = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-an', o.outFile];
  await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-v', 'error', '-y', ...picture, ...file]);
  return { outFile: o.outFile, width, height, frames, bundleMs: 0, renderMs: 1, framesPerSecond: frames * 1000 };
}
