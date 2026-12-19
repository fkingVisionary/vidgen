import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { benchmarkCases, benchmarkDemo, maxBenchmarkBytes } from '@docengine/core';
import { runBenchmarkCli } from './studio-benchmark-cli.ts';
import * as clips from './studio-benchmark-clips.ts';

const temp: string[] = [];
async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), 'benchmark-'));
  temp.push(dir);
  return dir;
}
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of temp.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('offline continuity pack', () => {
  it('writes blind instructions and blank results, pins every byte and refuses overwrites', async () => {
    // Exercise manifest and command handling without requiring a system encoder in the unit suite.
    const render = vi.spyOn(clips, 'renderClip').mockImplementation(async (dir, id) => {
      await writeFile(join(dir, id + '.mp4'), 'clip ' + id, { flag: 'wx' });
    });
    const dir = join(await scratch(), 'pack');
    const generated = await runBenchmarkCli(['generate', dir]);
    expect(render).toHaveBeenCalledTimes(18);
    await expect(runBenchmarkCli(['generate', dir])).rejects.toMatchObject({ code: 'EEXIST' });
    expect(render).toHaveBeenCalledTimes(18);
    const manifest = await readFile(join(dir, 'manifest.json'));
    const hash = createHash('sha256').update(manifest).digest('hex');
    expect(generated).toMatchObject({ clips: benchmarkCases.length, packSha256: hash });
    const data = JSON.parse(manifest.toString());
    expect(Object.keys(data).sort()).toEqual(['clips', 'issues', 'policy', 'suite']);
    for (const [i, item] of data.clips.entries()) {
      expect(Object.keys(item).sort()).toEqual(['direction', 'durationMs', 'file', 'id', 'script', 'sha256', 'speaker']);
      expect(item.id).toBe(benchmarkCases[i]!.id);
      expect(item.file).toEqual(item.id + '.mp4');
      expect(item.sha256).toEqual(createHash('sha256').update('clip ' + item.id).digest('hex'));
    }
    const template = join(dir, 'results-template.json');
    expect(JSON.parse(await readFile(template, 'utf8'))).toMatchObject({ packSha256: hash, source: 'measured' });
    await expect(runBenchmarkCli(['score', template])).rejects.toThrow();
    await expect(runBenchmarkCli(['verify', dir])).resolves.toEqual(generated);
    const result = join(dir, 'results.json');
    const run = { ...benchmarkDemo('candidate'), packSha256: hash, source: 'measured' };
    await writeFile(result, JSON.stringify(run));
    await expect(runBenchmarkCli(['verify', dir, result])).resolves.toEqual(generated);
    await writeFile(result, JSON.stringify({ ...run, packSha256: 'a'.repeat(64) }));
    await expect(runBenchmarkCli(['verify', dir, result])).rejects.toThrow(/another pack/);
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...data, clips: [{ file: '../outside' }] }));
    await expect(runBenchmarkCli(['verify', dir])).rejects.toThrow(/differ/);
    await writeFile(join(dir, 'manifest.json'), manifest);
    await writeFile(join(dir, 'c12.mp4'), 'different');
    await expect(runBenchmarkCli(['verify', dir])).rejects.toThrow(/differ/);
  });

  it('reports candidate minus baseline and fails closed on unexpected arguments or large files', async () => {
    const dir = await scratch();
    const first = join(dir, 'first.json');
    const second = join(dir, 'second.json');
    const baseline = benchmarkDemo('baseline');
    const candidate = benchmarkDemo('candidate');
    await writeFile(first, JSON.stringify(baseline));
    await writeFile(second, JSON.stringify(candidate));
    await expect(runBenchmarkCli(['score', second])).resolves.toMatchObject({ run: candidate });
    await expect(runBenchmarkCli(['score', second, first])).resolves.toMatchObject({
      baseline: { run: baseline }, candidate: { run: candidate },
    });
    await expect(runBenchmarkCli(['score', dir])).rejects.toThrow();
    await expect(runBenchmarkCli(['generate', dir, '--force'])).rejects.toThrow(/NEW_DIRECTORY/);
    await writeFile(second, Buffer.alloc(maxBenchmarkBytes + 1));
    await expect(runBenchmarkCli(['score', second])).rejects.toThrow(/size limit/);
  });
});

describe('synthetic challenge footage', () => {
  const pcm = Buffer.alloc(6 * 24_000 * 2);
  pcm.fill(31, 6 * 4000, 7 * 4000);
  const frame = (id: string, n: number) => clips.drawFrame(clips.sceneFor(id), n, pcm);

  it('isolates props, wardrobe, identity and speech from matched controls', () => {
    for (const [sample, control] of [['c02', 'c11'], ['c06', 'c15'], ['c10', 'c01']] as const) {
      expect(frame(sample, 35)).toBe(frame(control, 35));
      expect(frame(sample, 36)).not.toBe(frame(control, 36));
    }
    expect(frame('c02', 36)).not.toContain('#ef343b');
    expect(frame('c06', 36)).toContain('#963bd1');
    expect(frame('c10', 36)).toContain('#a76148');
    expect(frame('c17', 30)).toContain('#235df2');
    expect(frame('c08', 30)).toContain('#ef343b');
    expect(clips.sceneFor('c17').line).toEqual(clips.sceneFor('c08').line);
    expect(frame('c13', 6)).toContain('ry="12"');
    expect(frame('c04', 6)).not.toContain('ry="12"');
    expect(frame('c04', 14)).toContain('ry="12"');
    expect(frame('c13', 14)).not.toContain('ry="12"');
  });

  it('preserves deliberate story cues and holds, with distinct frozen and repeated sequences', () => {
    expect(frame('c03', 36)).toContain('HOURS LATER');
    expect(frame('c12', 36)).not.toContain('HOURS LATER');
    expect(frame('c09', 35)).toContain('STORY 02');
    expect(frame('c09', 36)).toContain('STORY 03');
    expect(frame('c18', 36)).not.toContain('STORY');
    expect(frame('c05', 0)).toEqual(frame('c05', 71));
    expect(frame('c14', 0)).not.toEqual(frame('c14', 12));
    expect(frame('c14', 12)).toEqual(frame('c14', 71));
    for (let i = 0; i < 36; i++) {
      expect(frame('c07', i)).toEqual(frame('c07', i + 36));
      expect(frame('c16', i)).not.toEqual(frame('c16', i + 36));
    }
    expect(() => clips.sceneFor('../c01')).toThrow();
  });
});
