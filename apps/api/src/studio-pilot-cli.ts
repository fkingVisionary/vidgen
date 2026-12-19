/** Closed exports and synthetic orders only. No database or application bootstrap. */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  anthologyDemo, auditCutLedger, compareAnthology, cutLedgerDemo,
  maxAnthologyBytes, maxCutInventoryBytes, maxEconomicBytes, parseAnthologyCut, parseCutInventory,
  pilotDefaults, runStudioPilot, scoreAnthology, type AnthologyCut, type PilotSettings,
} from '@docengine/core';
import { EpisodeError, mediaDigest, regular } from './studio-episode-media.ts';
import { measureAnthology } from './studio-anthology-media.ts';
import { renderAnthologyFixture } from './studio-anthology-fixture.ts';

const help = [
  'pnpm --silent studio:pilot settings',
  'pnpm --silent studio:pilot rehearse [SETTINGS.json]',
  'pnpm --silent studio:pilot fixture NEW_DIR',
  'pnpm --silent studio:pilot template NEW_DIR',
  'pnpm --silent studio:pilot prepare PLAN.json MASTER.mp4 NEW_DIR',
  'pnpm --silent studio:pilot inspect PLAN.json OBSERVED.json MASTER.mp4 NEW_DIR',
  'pnpm --silent studio:pilot verify BASELINE.json CANDIDATE.json INVENTORY.json LEDGER.json MASTER.mp4 [ORIGINAL.mp4]',
  'Use absolute local paths. Results cannot authorise generation, delivery or payment.',
].join('\n');

async function read(path: string, limit = maxAnthologyBytes): Promise<unknown> {
  const f = await regular(path, limit);
  try {
    const { size } = await f.stat();
    if (size > limit) throw new EpisodeError('The file exceeds the input limit.');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset <= size) {
      const { bytesRead } = await f.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new EpisodeError('The input changed while reading.');
    try { return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes.subarray(0, size))); }
    catch { throw new EpisodeError('Check the local UTF-8 JSON file.'); }
  } finally { await f.close(); }
}
async function create(dir: string) {
  await mkdir(dir, { mode: 0o700 });
  return dir;
}
async function save(dir: string, name: string, value: unknown) {
  await writeFile(join(dir, name + '.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

// The canonical plan contains neither observed answers nor media measurements.
type Plan = Omit<AnthologyCut, 'media'> & { media: null };
export function emptyPlan(cut: AnthologyCut): Plan {
  return {
    ...cut, reviewer: null, media: null,
    segments: cut.segments.map(s => ({
      ...s, cutMs: null, audioCueMs: null, visualCueMs: null, sha256: null,
      chapterMs: null, chapterTitle: null,
      appearances: s.appearances.map(a => ({ ...a, observed: null })),
    })),
  };
}

function readPlan(input: unknown): Plan {
  const invalid = new EpisodeError('Use a plan with blank observations and no imported media measurements.');
  if (!input || typeof input !== 'object' || !('media' in input) || input.media !== null) throw invalid;
  // Reuse the same strict validation of all timeline fields as the browser.
  const parsed = parseAnthologyCut({ ...input, media: anthologyDemo().baseline.media });
  if (parsed.reviewer !== null || parsed.segments.some(s => s.appearances.some(a => a.observed !== null) ||
      [s.sha256, s.chapterMs, s.chapterTitle, s.cutMs, s.audioCueMs, s.visualCueMs].some(v => v !== null))) throw invalid;
  return emptyPlan(parsed);
}

const text = z.string().min(1).max(160);
const ms = z.int().nonnegative().nullable();
const sheet = z.strictObject({
  episodeId: text, version: text, masterSha256: text, planSha256: text, reviewer: text.nullable(),
  segments: z.array(z.strictObject({
    id: text, cutMs: ms, visualCueMs: ms, audioCueMs: ms,
    appearances: z.array(z.strictObject({ atMs: z.int(), character: text, observed: text.nullable() })).max(240),
  })).max(14),
});

export function prepareSheet(input: unknown, masterSha256: string): z.infer<typeof sheet> {
  const plan = readPlan(input);
  return {
    episodeId: plan.episodeId, version: plan.version, reviewer: null, masterSha256,
    planSha256: createHash('sha256').update(JSON.stringify(plan)).digest('hex'),
    segments: plan.segments.map(s => ({
      id: s.id, cutMs: null, visualCueMs: null, audioCueMs: null,
      appearances: s.appearances.map(a => ({ atMs: a.atMs, character: a.character, observed: null })),
    })),
  };
}

export function applySheet(input: unknown, observation: unknown, hash: string): Plan {
  const plan = readPlan(input);
  const expected = prepareSheet(plan, hash);
  const result = sheet.safeParse(observation);
  const mismatch = new EpisodeError('Observation sheet does not match the approved plan, cut, master or checkpoints.');
  if (!result.success) throw mismatch;
  const s = result.data;
  if (s.masterSha256 !== hash || s.planSha256 !== expected.planSha256 || s.episodeId !== plan.episodeId ||
    s.version !== plan.version || s.segments.length !== plan.segments.length) throw mismatch;
  plan.reviewer = s.reviewer;
  for (const [i, segment] of plan.segments.entries()) {
    const row = s.segments[i]!;
    if (row.id !== segment.id || row.appearances.length !== segment.appearances.length) throw mismatch;
    segment.cutMs = row.cutMs;
    segment.audioCueMs = row.audioCueMs;
    segment.visualCueMs = row.visualCueMs;
    for (const [j, point] of segment.appearances.entries()) {
      const observed = row.appearances[j]!;
      if (observed.atMs !== point.atMs || observed.character !== point.character) throw mismatch;
      point.observed = observed.observed;
    }
  }
  return plan;
}

async function fixtureCut(dir: string, example: AnthologyCut, previous?: AnthologyCut) {
  const master = await renderAnthologyFixture(dir, !!previous);
  example.previousSha256 = previous?.media.sha256 ?? null;
  const hash = await mediaDigest(master);
  const plan = emptyPlan(example);
  const observations = prepareSheet(plan, hash);
  observations.reviewer = example.reviewer;
  for (const [i, s] of example.segments.entries()) {
    const row = observations.segments[i]!;
    row.cutMs = s.cutMs;
    row.audioCueMs = s.audioCueMs;
    row.visualCueMs = s.visualCueMs;
    row.appearances.forEach((a, j) => { a.observed = s.appearances[j]!.observed; });
  }
  await save(dir, 'plan', plan);
  await save(dir, 'observed', observations);
  return parseAnthologyCut(await measureAnthology(applySheet(plan, observations, hash), master, hash));
}

/** For a real review require both re-decoded masters. Refuse stale measurements
 * even if a supplied digest happens to match. The original stays read-only. */
async function verifyBytes(cut: AnthologyCut, path: string) {
  const sha256 = await mediaDigest(path);
  if (sha256 !== cut.media.sha256) return false;
  const measured = parseAnthologyCut(await measureAnthology(cut, path, sha256));
  return JSON.stringify(measured) === JSON.stringify(cut);
}

function report(baseline: AnthologyCut, candidate: AnthologyCut, inventory: unknown, ledger: unknown,
  finalOk: boolean, originalOk: boolean) {
  const approval = parseCutInventory(inventory);
  const qa = compareAnthology(baseline, candidate, approval.allowed);
  const audit = auditCutLedger(baseline, candidate, approval, ledger, finalOk && originalOk ? candidate.media.sha256 : '');
  const blockers = [...audit.blockers];
  if (!finalOk) blockers.push('The delivery master differs from the candidate evidence.');
  if (!originalOk) blockers.push('Supply and verify the original master for this revision.');
  if (qa.candidate.status !== 'PASS') blockers.push('Resolve the revised cut findings.');
  if (!audit.eligible || !qa.candidate.eligible) blockers.push('The evidence does not qualify for measured owner review.');
  return {
    decision: blockers.length ? 'HOLD' : 'OWNER_REVIEW', blockers,
    source: candidate.source, originalOk, finalOk,
    original: baseline.media.sha256, revised: candidate.media.sha256,
    baseline: qa.baseline.status, candidate: qa.candidate.status,
    metrics: qa.candidate.metrics, changed: qa.changed, unexpected: qa.unexpected, shifted: qa.shifted,
    receipts: { status: audit.status, matchedCalls: audit.matchedCalls, expectedCalls: audit.expectedCalls,
      spentMicros: audit.spentMicros, pendingMicros: audit.pendingMicros, contributionCents: audit.contributionCents },
  };
}

export async function runPilotCli(args: string[]): Promise<unknown> {
  const [command, ...paths] = args;
  if (paths.some(p => !isAbsolute(p))) throw new EpisodeError(help);
  if (command === '--help' && !paths.length) return help;
  if (command === 'settings' && !paths.length) return pilotDefaults;
  if (command === 'rehearse' && paths.length < 2) {
    return runStudioPilot(paths.length ? await read(paths[0]!, 8192) as PilotSettings : undefined);
  }
  const [a, b, c, d, e, f] = paths;
  if (command === 'template' && a && !b) {
    const { baseline } = anthologyDemo();
    const plan = emptyPlan({ ...baseline, source: 'measured', episodeId: 'new-episode' });
    await save(await create(a), 'plan', plan);
    return { written: 'plan.json' };
  }
  if (command === 'prepare' && a && b && c && !d) {
    const plan = readPlan(await read(a));
    const masterSha256 = await mediaDigest(b);
    await save(await create(c), 'observed', prepareSheet(plan, masterSha256));
    return { written: 'observed.json', masterSha256 };
  }
  if (command === 'inspect' && a && b && c && d && !e) {
    const plan = readPlan(await read(a));
    const hash = await mediaDigest(c);
    const run = applySheet(plan, await read(b), hash);
    const evidence = parseAnthologyCut(await measureAnthology(run, c, hash));
    await save(await create(d), 'evidence', evidence);
    const { status, eligible, findings, metrics } = scoreAnthology(evidence);
    return { status, eligible, findings, metrics };
  }
  if (command === 'verify' && a && b && c && d && e && paths.length <= 6) {
    const base = parseAnthologyCut(await read(a));
    const cut = parseAnthologyCut(await read(b));
    const inventory = parseCutInventory(await read(c, maxCutInventoryBytes));
    const ledger = await read(d, maxEconomicBytes);
    return report(base, cut, inventory, ledger, await verifyBytes(cut, e), f ? await verifyBytes(base, f) : false);
  }
  if (command === 'fixture' && a && !b) {
    await create(a);
    const demo = anthologyDemo();
    const base = await fixtureCut(join(a, 'original'), demo.baseline);
    const cut = await fixtureCut(join(a, 'revision'), demo.candidate, base);
    const { inventory, ledger } = cutLedgerDemo(base, cut);
    const result = report(base, cut, inventory, ledger, true, true);
    await save(a, 'baseline', base);
    await save(a, 'candidate', cut);
    await save(a, 'inventory', inventory);
    await save(a, 'ledger', ledger);
    await save(a, 'review', result);
    await save(a, 'settings', pilotDefaults);
    await save(a, 'rehearsal', runStudioPilot(pilotDefaults, { baseline: base, candidate: cut }));
    return result;
  }
  throw new EpisodeError(help);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runPilotCli(process.argv.slice(2)).then(result => {
    process.stdout.write((typeof result === 'string' ? result : JSON.stringify(result, null, 2)) + '\n');
  }).catch(error => {
    console.error(error instanceof EpisodeError || error instanceof RangeError ||
      (error instanceof Error && error.constructor === Error && !('code' in error))
      ? error.message : 'Offline check failed. Check input files, FFmpeg, and an unused destination.');
    process.exitCode = 1;
  });
}
