/** Development-only entry point. No DB, studio, provider or editor imports. */
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  benchmarkCases, benchmarkIssues, benchmarkSuite, benchmarkTemplate, compareBenchmarks,
  maxBenchmarkBytes, parseBenchmarkJson, scoreBenchmark,
} from '@docengine/core';
import { clipDurationMs, renderClip, sceneFor } from './studio-benchmark-clips.ts';

const usage = [
  'pnpm studio:benchmark generate NEW_DIRECTORY',
  'pnpm studio:benchmark verify DIRECTORY [RESULTS.json]',
  'pnpm studio:benchmark score CANDIDATE.json [BASELINE.json]',
  'Use absolute paths. Generating clips requires local FFmpeg with flite and libx264.',
].join('\n');

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n';

async function localFile(path: string, max = maxBenchmarkBytes) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > max || stat.size === 0) throw new Error('Expected a nonempty local file within the size limit.');
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== stat.size) throw new Error('Incomplete file.');
    return buffer;
  } finally {
    await file.close();
  }
}

async function readRun(path: string) {
  return parseBenchmarkJson(new TextDecoder('utf-8', { fatal: true }).decode(await localFile(path)));
}

// Build from known case IDs and scripts only. Verification never opens a path from a manifest.
async function manifestFor(dir: string) {
  const clips = [];
  for (const { id } of benchmarkCases) {
    const { line, direction, speaker } = sceneFor(id);
    const file = id + '.mp4';
    const sha = sha256(await localFile(join(dir, file), 4 * 1024 * 1024));
    clips.push({
      id, file, sha256: sha, durationMs: clipDurationMs, direction,
      script: line, speaker: speaker ? 'Captain Fern' : 'off-screen narrator',
    });
  }
  return json({
    suite: benchmarkSuite,
    issues: benchmarkIssues,
    policy: [
      'Treat clips as separate edits. Check each against its own direction and script.',
      'Return pass with no issue, flag with the primary issue, or review with the issue needing human judgment.',
      'Send apparent repeats to review before correction. A change of story permits a change of setting.',
      'Allow requested stills. Investigate more than 3 seconds frozen during action and at least 400 ms of speech drift.',
    ],
    clips,
  });
}

export async function generatePack(dir: string) {
  await mkdir(dir, { mode: 0o700 });
  // Keep the machine responsive and memory bounded. Never start parallel encodes.
  for (const { id } of benchmarkCases) await renderClip(dir, id);
  const manifest = await manifestFor(dir);
  const packSha256 = sha256(manifest);
  const options = { mode: 0o600, flag: 'wx' };
  await writeFile(join(dir, 'results-template.json'), json(benchmarkTemplate(packSha256)), options);
  await writeFile(join(dir, 'manifest.json'), manifest, options);
  return { suite: benchmarkSuite, clips: benchmarkCases.length, packSha256 };
}

export async function verifyPack(dir: string, results?: string) {
  const saved = await localFile(join(dir, 'manifest.json'));
  if (!saved.equals(Buffer.from(await manifestFor(dir)))) throw new Error('Manifest or clip bytes differ.');
  const packSha256 = sha256(saved);
  if (results && (await readRun(results)).packSha256 !== packSha256) throw new Error('Results reference another pack.');
  return { suite: benchmarkSuite, clips: benchmarkCases.length, packSha256 };
}

export async function runBenchmarkCli(args: string[]) {
  const [command, first, other] = args;
  if (args.length === 1 && command === '--help') return usage;
  if (first && args.length <= 3 && args.slice(1).every(arg => arg && !arg.startsWith('-'))) {
    if (command === 'generate' && !other) return generatePack(resolve(first));
    if (command === 'verify') return verifyPack(resolve(first), other);
    if (command === 'score') {
      const candidate = await readRun(first);
      return other ? compareBenchmarks(await readRun(other), candidate) : scoreBenchmark(candidate);
    }
  }
  throw new Error(usage);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runBenchmarkCli(process.argv.slice(2)).then(result => {
    process.stdout.write(typeof result === 'string' ? result + '\n' : json(result));
  }).catch(error => {
    // Suppress raw paths, decoder diagnostics and input in CLI errors.
    const generic = 'Offline benchmark failed. Check paths, a fresh destination, compatible FFmpeg and input sizes.';
    console.error(error instanceof Error && error.constructor === Error && !('code' in error) ? error.message : generic);
    process.exitCode = 1;
  });
}
