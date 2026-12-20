import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectOrderMedia, inspectOrderMediaReport } from './order-media-qa.ts';

const storage = createProviders(ALL_MOCK).storage;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'synthetic-order-'));
  vi.stubEnv('TMPDIR', dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  const remaining = await readdir(dir);
  await rm(dir, { recursive: true, force: true });
  expect(remaining).toEqual([]);
});

async function put(bytes: Buffer) {
  const key = 'private/' + randomUUID() + '.mp4';
  await storage.put(key, bytes, { contentType: 'video/mp4' });
  return { key, size: bytes.length, checksum: createHash('sha256').update(bytes).digest('hex') };
}

/** All media is synthetic and local. The real decoders must reject invalid streams even with matching proofs. */
async function movie(video = 'testsrc2', seconds = 7, audio: string | null = 'sine', size = '1280x720', options: string[] = []) {
  const path = join(dir, 'fixture.mp4');
  try {
    await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-nostdin', '-v', 'error', '-filter_threads', '1',
      '-f', 'lavfi', '-i', video + (video.includes('=') ? ':' : '=') + 's=' + size + ':r=6:d=' + seconds,
      ...(audio ? ['-f', 'lavfi', '-i', audio + '=d=' + seconds, '-c:a', 'aac'] : []),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '1', '-crf', '32', '-movflags', '+faststart', ...options, path,
    ]);
    return await readFile(path);
  } finally {
    await rm(path, { force: true });
  }
}

describe('Final media inspection for automated orders', () => {
  it('checks the full 30-second MP4 and returns actual dimensions and duration', async () => {
    const file = await put(await movie('testsrc2', 30));
    await expect(inspectOrderMedia(storage, file, 30)).resolves.toEqual({ width: 1280, height: 720, durationMs: 30_000 });
    await expect(inspectOrderMedia(storage, file, 60)).rejects.toThrow(/runtime/);
  }, 60_000);

  it.each([
    ['black picture', 'color=c=black', 'sine', '1280x720', /black screen/],
    ['frozen picture', 'color=c=red', 'sine', '1280x720', /frozen/],
    ['silent track', 'testsrc2', 'anullsrc', '1280x720', /silent/],
    ['missing audio', 'testsrc2', null, '1280x720', /audio track/],
    ['low resolution', 'testsrc2', 'sine', '640x360', /1280/],
  ] as const)('blocks %s', async (_condition, source, audio, size, message) => {
    const file = await put(await movie(source, 7, audio, size));
    await expect(inspectOrderMedia(storage, file, 7)).rejects.toThrow(message);
  }, 60_000);

  it('retains full-decode measurements and a seekable note for a brief audio pause', async () => {
    const file = await put(await movie('testsrc2', 7, 'sine', '1280x720', ['-af', "volume=0:enable='between(t,2,3.5)'"]));
    const report = await inspectOrderMediaReport(storage, file, 7);
    expect(report).toMatchObject({
      checksum: file.checksum, sizeBytes: file.size, reportVersion: 1, width: 1280, height: 720, durationMs: 7000,
      decodedFrames: 42, videoCodec: 'h264', audioCodec: 'aac', audioChannels: 1, sampleRate: 44100,
      warningCount: 1, loudnessWarning: true, markers: [{ kind: 'silence' }],
    });
    expect(report.markers[0]!.startMs).toBeGreaterThanOrEqual(1950);
    expect(report.markers[0]!.startMs).toBeLessThan(2100);
    expect(report.markers[0]!.endMs).toBeGreaterThan(3400);
    expect(report.trackDifferenceMs).toBeLessThanOrEqual(150);
    expect(Number.isFinite(report.integratedLufs)).toBe(true);
    expect(Number.isFinite(report.truePeakDb)).toBe(true);
  }, 60_000);

  it('rejects a playable-on-server but incompatible MPEG-4 Part 2 or 4:4:4 H.264 master', async () => {
    for (const options of [['-c:v', 'mpeg4', '-q:v', '8'], ['-pix_fmt', 'yuv444p']]) {
      const file = await put(await movie('testsrc2', 7, 'sine', '1280x720', options));
      await expect(inspectOrderMediaReport(storage, file, 7)).rejects.toThrow(/browser-compatible/);
    }
  }, 60_000);

  it('blocks a truncated video even when the stored size and checksum match its damaged bytes', async () => {
    const master = await movie();
    const truncated = await put(master.subarray(0, Math.floor(master.length * 0.75)));
    await expect(inspectOrderMedia(storage, truncated, 7)).rejects.toThrow(/decoded|verified/);
  });

  it('fails closed on a wrong object, unavailable tools and cancellation without leaking paths or keys', async () => {
    const file = await put(Buffer.from('private contents'));
    for (const bad of [{ ...file, size: file.size - 1 }, { ...file, checksum: '0'.repeat(64) }]) {
      await expect(inspectOrderMedia(storage, bad, 30)).rejects.toThrow('The stored master does not match this version.');
    }
    vi.stubEnv('FFPROBE_PATH', join(dir, 'unavailable'));
    await expect(inspectOrderMedia(storage, file, 30)).rejects.toThrow('The master could not be verified. Check the stored file and media tools.');
    await expect(inspectOrderMedia(storage, file, 30, AbortSignal.abort(new Error(file.key)))).rejects.toThrow('The media check was cancelled.');
    await storage.delete(file.key);
    await expect(inspectOrderMedia(storage, file, 30)).rejects.toThrow('The master could not be verified. Check the stored file and media tools.');
  });
});
