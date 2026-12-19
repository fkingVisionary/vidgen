/** Development-only. No studio worker, editor, database or provider imports. */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  compareEpisodes, episodeTemplate, maxEpisodeBytes, parseEpisodeJson, parseEpisodeRun, scoreEpisode,
  type EpisodeReport, type EpisodeRun,
} from '@docengine/core';
import { z } from 'zod';
import { fixtureObservation, fixturePlan, renderFixture } from './studio-episode-fixture.ts';
import { EpisodeError, measure, mediaDigest, regular } from './studio-episode-media.ts';

const usage = [
  'pnpm studio:episode fixture NEW_DIR [--revision]',
  'pnpm studio:episode template NEW_DIR',
  'pnpm studio:episode prepare PLAN.json CUT.mp4 NEW_DIR',
  'pnpm studio:episode inspect PLAN.json OBSERVED.json CUT.mp4 NEW_DIR',
  'pnpm studio:episode compare BASELINE.json CANDIDATE.json [--allow story-3,story-4]',
  'Use absolute paths. Requires local FFmpeg 7+ with fd support and libx264 for the fixture.',
].join('\n');

async function readText(path: string) {
  const f = await regular(path, maxEpisodeBytes);
  try {
    const { size } = await f.stat();
    if (size > maxEpisodeBytes) throw new EpisodeError('Episode JSON exceeds 1 MiB.');
    const buffer = Buffer.alloc(size);
    if ((await f.read(buffer)).bytesRead !== buffer.length) {
      throw new EpisodeError('Incomplete episode JSON.');
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } finally {
    await f.close();
  }
}

async function save(dir: string, name: string, value: unknown) {
  const json = JSON.stringify(value, null, 2) + '\n';
  if (Buffer.byteLength(json) > maxEpisodeBytes) throw new EpisodeError('Episode evidence exceeds 1 MiB.');
  await writeFile(join(dir, name + '.json'), json, { mode: 0o600, flag: 'wx' });
}

async function create(dir: string) {
  await mkdir(dir, { mode: 0o700 });
  return dir;
}

async function readPlan(path: string) {
  const run = parseEpisodeJson(await readText(path));
  if (run.media || run.reviewer || run.stories.some(s => s.appearances.some(a => a.observed !== null) ||
      [s.cutMs, s.videoMs, s.audioMs, s.chapterMs, s.chapterTitle, s.sha256, s.audioCueMs, s.visualCueMs].some(v => v !== null))) {
    throw new EpisodeError('Use an independent plan with blank measurements and observations.');
  }
  return run;
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const cue = z.int().nonnegative().nullable();
const sheetSchema = z.strictObject({
  source: z.enum(['demo', 'measured']), episodeId: z.string(), version: z.string(), reviewer: z.string().nullable(),
  planSha256: digest, masterSha256: digest,
  stories: z.array(z.strictObject({
    id: z.string(), cutMs: cue, visualCueMs: cue, audioCueMs: cue,
    appearances: z.array(z.strictObject({ atMs: z.int(), character: z.string(), observed: z.string().nullable() })).max(240),
  })).max(30),
});

// Schema parsing gives templates, generated fixtures and imported JSON the
// same field order. Whitespace and key ordering are not plan changes.
const planDigest = (plan: EpisodeRun) => createHash('sha256').update(JSON.stringify(parseEpisodeRun(plan))).digest('hex');

// Do not show the answer key to the observer. Fill only checkpoint times,
// character labels and identifiers. The separate plan holds reference looks.
export function blankSheet(plan: EpisodeRun, masterSha256: string): z.infer<typeof sheetSchema> {
  return {
    source: plan.source, episodeId: plan.episodeId, version: plan.version, reviewer: null,
    masterSha256, planSha256: planDigest(plan),
    stories: plan.stories.map(s => ({
      id: s.id, cutMs: null, visualCueMs: null, audioCueMs: null,
      appearances: s.appearances.map(a => ({ character: a.character, atMs: a.atMs, observed: null })),
    })),
  };
}

export function attachObservations(plan: EpisodeRun, raw: unknown, hash: string) {
  const result = sheetSchema.safeParse(raw);
  if (!result.success) throw new EpisodeError('Use the original observation sheet and fill only its blank fields.');
  const sheet = result.data;
  const mismatch = new EpisodeError('The observations do not match this plan, version, master or checkpoint list.');
  if (sheet.source !== plan.source || sheet.episodeId !== plan.episodeId || sheet.version !== plan.version ||
      sheet.masterSha256 !== hash || sheet.planSha256 !== planDigest(plan) ||
      sheet.stories.length !== plan.stories.length) throw mismatch;
  return parseEpisodeRun({
    ...plan, reviewer: sheet.reviewer,
    stories: plan.stories.map((s, i) => {
      const view = sheet.stories[i]!;
      if (view.id !== s.id || view.appearances.length !== s.appearances.length) throw mismatch;
      return {
        ...s, cutMs: view.cutMs, visualCueMs: view.visualCueMs, audioCueMs: view.audioCueMs,
        appearances: s.appearances.map((a, index) => {
          const item = view.appearances[index]!;
          if (a.atMs !== item.atMs || a.character !== item.character) throw mismatch;
          return { ...a, observed: item.observed };
        }),
      };
    }),
  });
}

function report({ run, ...result }: EpisodeReport) {
  return { source: run.source, version: run.version, media: run.media, ...result };
}

function compare(base: EpisodeRun, candidate: EpisodeRun, allowed: string[]) {
  const result = compareEpisodes(base, candidate, allowed);
  return { ...result, baseline: report(result.baseline), candidate: report(result.candidate) };
}

async function inspect(dir: string, path: string, run: EpisodeRun, hash: string) {
  const evidence = parseEpisodeRun(await measure(run, path, hash));
  await save(dir, 'evidence', evidence);
  return evidence;
}

async function fixture(dir: string, previous?: EpisodeRun) {
  await create(dir);
  const plan = fixturePlan(previous?.media?.sha256);
  const master = await renderFixture(dir, !!previous);
  const hash = await mediaDigest(master);
  const observed = blankSheet(plan, hash);
  observed.reviewer = 'Synthetic fixture';
  observed.stories = plan.stories.map((s, i) => ({ id: s.id, ...fixtureObservation(s, i, !!previous) }));
  await save(dir, 'plan', plan);
  await save(dir, 'observed', observed);
  return inspect(dir, master, attachObservations(plan, observed, hash), hash);
}

export async function runEpisodeCli(args: string[]) {
  const [command, first, second, third, fourth] = args;
  if (args.length === 1 && command === '--help') return usage;
  if (!first || args.length > 5 || args.slice(1).some(s => !s || s.startsWith('-') && s !== '--allow' && s !== '--revision')) {
    throw new EpisodeError(usage);
  }
  const path = (s: string) => {
    if (s.startsWith('-')) throw new EpisodeError(usage);
    return resolve(s);
  };
  if (command === 'template' && !second) {
    await save(await create(path(first)), 'plan', episodeTemplate());
    return { written: 'plan.json' };
  }
  if (command === 'fixture' && (!second || second === '--revision') && !third) {
    const dir = path(first);
    const baseline = await fixture(dir);
    if (!second) return report(scoreEpisode(baseline));
    return compare(baseline, await fixture(join(dir, 'revision'), baseline), ['story-3']);
  }
  if (command === 'prepare' && second && third && !fourth) {
    const plan = await readPlan(path(first));
    const hash = await mediaDigest(path(second));
    await save(await create(path(third)), 'observed', blankSheet(plan, hash));
    return { written: 'observed.json', masterSha256: hash, source: plan.source };
  }
  if (command === 'inspect' && second && third && fourth) {
    const plan = await readPlan(path(first));
    const sheet: unknown = JSON.parse(await readText(path(second)));
    const hash = await mediaDigest(path(third));
    const run = attachObservations(plan, sheet, hash);
    const evidence = await inspect(await create(path(fourth)), path(third), run, hash);
    return report(scoreEpisode(evidence));
  }
  if (command === 'compare' && second && (!third || (third === '--allow' && fourth))) {
    const allowed = fourth?.split(',') ?? [];
    return compare(parseEpisodeJson(await readText(path(first))), parseEpisodeJson(await readText(path(second))), allowed);
  }
  throw new EpisodeError(usage);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runEpisodeCli(process.argv.slice(2)).then(result => {
    process.stdout.write((typeof result === 'string' ? result : JSON.stringify(result, null, 2)) + '\n');
  }).catch(error => {
    // Never echo incoming documents, paths, child arguments or decoder output.
    console.error(error instanceof EpisodeError || (error instanceof Error && error.constructor === Error && !('code' in error))
      ? error.message : 'Offline check failed. Check JSON, local files, FFmpeg and an unused destination.');
    process.exitCode = 1;
  });
}
