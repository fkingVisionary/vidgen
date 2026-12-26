import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { lastWritten } from './moving.ts';

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'moving-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

it('goes by the files alone: a folder marked as in use is no sign of work (KI-985)', async () => {
  const attempt = join(dir, 'cut', 'job', 'a1');
  await mkdir(attempt, { recursive: true });
  expect(await lastWritten(dir)).toBeNull();
  const wrote = new Date('2026-12-26T05:00:00Z');
  await writeFile(join(attempt, 'master.mp4'), 'x');
  await utimes(join(attempt, 'master.mp4'), wrote, wrote);
  // What the assembly does once a minute for as long as it runs, also where it hangs.
  await utimes(attempt, new Date(), new Date());
  expect(await lastWritten(dir)).toEqual(wrote);
});

it('finds nothing where the assembly has not worked yet', async () => {
  expect(await lastWritten(join(dir, 'none'))).toBeNull();
});
