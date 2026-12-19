import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { episodeDemo, episodeTemplate, maxEpisodeBytes, parseEpisodeJson } from '@docengine/core';
import { afterEach, describe, expect, it } from 'vitest';
import { attachObservations, blankSheet, runEpisodeCli } from './studio-episode-cli.ts';
import { fixtureObservation, fixturePlan } from './studio-episode-fixture.ts';
import { frameReader } from './studio-episode-media.ts';

const scratch: string[] = [];
async function temp() {
  const dir = await mkdtemp(join(tmpdir(), 'episode-'));
  scratch.push(dir);
  return dir;
}
afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true });
});

const hash = 'a'.repeat(64);

describe('independent episode evidence', () => {
  it('separates blank observation sheets from the plan and binds the exact master and references', async () => {
    const root = await temp();
    const planDir = join(root, 'ticket');
    const notes = join(root, 'notes');
    const file = join(root, 'master.mp4');
    await runEpisodeCli(['template', planDir]);
    const plan = join(planDir, 'plan.json');
    const run = parseEpisodeJson(await readFile(plan, 'utf8'));
    await writeFile(file, 'test master bytes');
    await runEpisodeCli(['prepare', plan, file, notes]);
    const sheetPath = join(notes, 'observed.json');
    const raw = await readFile(sheetPath, 'utf8');
    expect(raw).not.toMatch(/expected|yellow coat|lighthouse/i);
    const sheet = JSON.parse(raw);
    expect(attachObservations(run, sheet, sheet.masterSha256)).toEqual(run);
    await writeFile(file, 'changed master bytes');
    await expect(runEpisodeCli(['inspect', plan, sheetPath, file, join(root, 'out')])).rejects.toThrow(/do not match/);
    run.stories[0]!.title = 'Changed';
    expect(() => attachObservations(run, sheet, sheet.masterSha256)).toThrow(/do not match/);
    await expect(runEpisodeCli(['template', planDir])).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(runEpisodeCli(['fixture', planDir])).rejects.toMatchObject({ code: 'EEXIST' });
  });

  it('rejects hidden inputs, duplicate observations, altered source and checkpoint substitution', () => {
    const plan = episodeTemplate();
    const sheet = blankSheet(plan, hash);
    const apply = (raw: unknown) => attachObservations(plan, raw, hash);
    expect(() => apply({ ...sheet, source: 'demo' })).toThrow();
    expect(() => apply({ ...sheet, path: 'master.mp4' })).toThrow();
    expect(() => apply({ ...sheet, stories: sheet.stories.slice(1) })).toThrow();
    expect(() => apply({ ...sheet, stories: sheet.stories.toReversed() })).toThrow();
    sheet.stories[0]!.appearances[0]!.atMs++;
    expect(() => apply(sheet)).toThrow();
  });

  it('rejects symlinked and oversized files and prefilled plans before starting any media tool', async () => {
    const root = await temp();
    const notes = join(root, 'notes');
    const actual = join(root, 'real.json');
    const alias = join(root, 'alias.json');
    await writeFile(actual, JSON.stringify(episodeTemplate()));
    await symlink(actual, alias);
    await expect(runEpisodeCli(['prepare', alias, actual, notes])).rejects.toThrow();
    await expect(runEpisodeCli(['prepare', actual, alias, notes])).rejects.toThrow();
    await writeFile(actual, 'a'.repeat(maxEpisodeBytes + 1));
    await expect(runEpisodeCli(['prepare', actual, actual, notes])).rejects.toThrow(/size limit/);
    await writeFile(actual, JSON.stringify(episodeDemo('baseline')));
    await expect(runEpisodeCli(['prepare', actual, actual, notes])).rejects.toThrow(/independent plan/);
    await expect(runEpisodeCli(['fixture', '--allow'])).rejects.toThrow();
  });

  it('reconstructs the seeded appearance error and repair only for the demo', () => {
    for (const revised of [false, true]) {
      const plan = fixturePlan(revised ? hash : undefined);
      const sheet = blankSheet(plan, hash);
      sheet.stories = plan.stories.map((s, i) => ({ id: s.id, ...fixtureObservation(s, i, revised) }));
      const run = attachObservations(parseEpisodeJson(JSON.stringify(plan)), sheet, hash);
      expect(run.source).toBe('demo');
      expect(run.targetMs).toBe(1800_000);
      expect(run.stories.filter(s => s.appearances.some(a => a.expected !== a.observed)).map(s => s.id))
        .toEqual(revised ? [] : ['story-3']);
    }
  });

  it('defaults to no approval for revisions and keeps reviewer data out of comparison output', async () => {
    const root = await temp();
    const first = join(root, 'first.json');
    const second = join(root, 'second.json');
    await writeFile(first, JSON.stringify(episodeDemo('baseline')));
    await writeFile(second, JSON.stringify(episodeDemo('candidate')));
    expect(await runEpisodeCli(['compare', first, second])).toMatchObject({ unexpected: ['story-3'] });
    const allowed = await runEpisodeCli(['compare', first, second, '--allow', 'story-3']);
    expect(allowed).toMatchObject({ unexpected: [], candidate: { eligible: false } });
    expect(JSON.stringify(allowed)).not.toContain('Example reviewer');
    await expect(runEpisodeCli(['compare', first, second, '--allow', 'story-5,bogus'])).rejects.toThrow();
  });
});

const row = (track: number, pts: number, duration: number, sum = hash) =>
  [track, pts, pts, duration, 256, sum].join(', ');

describe('streaming decoded media measurement', () => {
  function decode(firstAudio = 10, lastVideo = hash, reorder = false) {
    const reader = frameReader([0, 1000]);
    const video = [row(0, 0, 1000), row(0, 1000, 1000, lastVideo)];
    const audio = [row(1, firstAudio, 48000), row(1, 48000 + firstAudio, 48000)];
    const frames = reorder ? audio.concat(video) : video.concat(audio);
    ['#tb 0: 1/1000', '#tb 1: 1/48000', ...frames].forEach(reader.read);
    return reader.finish();
  }
  it('ignores stream interleave while detecting timeline drift and isolating a one-story decoded change', () => {
    const first = decode(2400);
    expect(first).toEqual(decode(2400, hash, true));
    expect(first).toMatchObject({
      audioStartMs: 50, audioEndMs: 2050, videoStartMs: 0, videoEndMs: 2000,
      slices: [{ videoMs: 0, audioMs: 50 }, { videoMs: 1000, audioMs: 1050 }],
    });
    const second = decode(2400, 'b'.repeat(64));
    expect(first.slices[0]).toEqual(second.slices[0]);
    expect(first.slices[1]!.sha256).not.toEqual(second.slices[1]!.sha256);
  });
  it('refuses malformed timing and missing tracks, preserving nulls for an empty story', () => {
    const r = frameReader([0, 5000]);
    expect(() => r.read('bad line')).toThrow();
    expect(() => r.read(row(0, 0, 1))).toThrow();
    r.read('#tb 0: 1/1000');
    r.read(row(0, 0, 1000));
    expect(() => r.read(row(0, 0, 1000))).toThrow();
    expect(() => r.finish()).toThrow();
    r.read('#tb 1: 1/1000');
    r.read(row(1, 0, 1000));
    expect(r.finish().slices[1]).toEqual({ videoMs: null, audioMs: null, sha256: null });
  });
});
