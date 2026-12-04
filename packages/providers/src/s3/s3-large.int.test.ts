import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { S3StorageProvider } from './s3.ts';
import { startFakeS3 } from './testing.ts';

/**
 * A 300 MB master through putFile and getToFile, and read back as a range
 * (getRange), against the local fake endpoint (which also streams): memory
 * stays far below the file's size.
 * Slow and disk-hungry, so it runs only with LARGE_IO=1.
 */

const SIZE = 300 * 2 ** 20;
const MiB = 2 ** 20;
const KEYS = { region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'SECRET', date: new Date('2026-10-05T12:00:00Z') };

const hashFile = async (file: string) => {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest('hex');
};

describe.skipIf(!process.env.LARGE_IO)('streamed transfers of a 300 MB file (LARGE_IO=1)', () => {
  let fake: Awaited<ReturnType<typeof startFakeS3>>;
  let dir = '';

  beforeAll(async () => {
    fake = await startFakeS3(KEYS);
    dir = await mkdtemp(join(tmpdir(), 's3-large-'));
    // 300 MB written 1 MB at a time from a random block, each block stamped with its index.
    const fh = await open(join(dir, 'master.mp4'), 'w');
    const block = randomBytes(MiB);
    for (let i = 0; i < SIZE / MiB; i++) {
      block.writeUInt32BE(i, 0);
      await fh.write(block);
    }
    await fh.close();
  }, 120_000);

  afterAll(async () => {
    await fake?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('putFile and getToFile move the file with memory bounded far below its size', { timeout: 300_000 }, async () => {
    const s3 = new S3StorageProvider({ ...KEYS, endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date });
    const source = join(dir, 'master.mp4');
    const expected = await hashFile(source);

    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
    try {
      expect(await s3.putFile('episodes/c1/master.mp4', source, { contentType: 'video/mp4' })).toMatchObject({ size: SIZE });
      expect(await s3.getToFile('episodes/c1/master.mp4', join(dir, 'back', 'master.mp4'))).toMatchObject({ size: SIZE, contentType: 'video/mp4' });
    } finally {
      clearInterval(sampler);
    }
    peak = Math.max(peak, process.memoryUsage().rss);

    expect(fake.puts[0]).toMatchObject({ bytes: SIZE, sha256: expected, headers: { 'content-length': String(SIZE), 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' } });
    expect((await stat(join(dir, 'back', 'master.mp4'))).size).toBe(SIZE);
    expect(await hashFile(join(dir, 'back', 'master.mp4'))).toBe(expected);
    // Holding the file once would take 300 MB; both directions together stay under a third of that.
    expect(peak - baseline).toBeLessThan(100 * MiB);
    console.log(`rss grew ${((peak - baseline) / MiB).toFixed(1)} MB moving ${SIZE / MiB} MB each way`);
  });

  it('getRange streams the whole object, and a range near its end, with memory bounded far below its size', { timeout: 300_000 }, async () => {
    const s3 = new S3StorageProvider({ ...KEYS, endpoint: fake.endpoint, bucket: fake.bucket, forcePathStyle: true, now: () => KEYS.date });
    const source = join(dir, 'master.mp4');
    if (!(await s3.head('episodes/c1/master.mp4'))) await s3.putFile('episodes/c1/master.mp4', source, { contentType: 'video/mp4' });
    const expected = await hashFile(source);

    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
    const h = createHash('sha256');
    let tail = Buffer.alloc(0);
    try {
      const whole = await s3.getRange('episodes/c1/master.mp4', 0, SIZE - 1);
      for await (const chunk of whole.body) h.update(chunk as Buffer);
      // The block stamped 299 starts 1 MB before the end.
      const near = await s3.getRange('episodes/c1/master.mp4', SIZE - MiB, SIZE - MiB + 3);
      tail = Buffer.concat(await near.body.toArray());
    } finally {
      clearInterval(sampler);
    }
    peak = Math.max(peak, process.memoryUsage().rss);
    expect(h.digest('hex')).toBe(expected);
    expect(tail.readUInt32BE(0)).toBe(SIZE / MiB - 1);
    expect(peak - baseline).toBeLessThan(100 * MiB);
    console.log(`rss grew ${((peak - baseline) / MiB).toFixed(1)} MB reading ${SIZE / MiB} MB as one range`);
  });
});
