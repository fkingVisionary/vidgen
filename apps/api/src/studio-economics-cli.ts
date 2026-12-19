/** Local, read-only. These commands never import the server, editor, database or a provider. */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  analyseEconomics, compareEpisodes, economicDefaults, economicDemo, economicTemplate, maxEconomicBytes,
  maxEpisodeBytes, parseEconomicJson, parseEconomicLedger, parseEconomicScenario, parseEpisodeJson,
} from '@docengine/core';
import { personalExample, personalReceipts } from './studio-personal-receipts.ts';

const help = [
  'pnpm --silent studio:economics template | demo | scenario | personal-example',
  'pnpm --silent studio:economics personal EXPORT.json',
  'pnpm --silent studio:economics combine CUSTOMER.json PERSONAL.json',
  'pnpm --silent studio:economics analyse LEDGER.json [SCENARIO.json]',
  'pnpm --silent studio:economics review LEDGER.json SCENARIO.json BASELINE.json CANDIDATE.json ALLOWED_STORY',
  'Use absolute paths. JSON goes to stdout. Decisions never authorise generation, billing or publication.',
].join('\n');

async function input(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    const size = stat.size;
    if (!size || size > limit || !stat.isFile()) throw new Error('Choose a regular file within the size limit.');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset <= size) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error('The input changed while being read.');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
  } finally {
    await file.close();
  }
}
function json(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new Error('Use valid JSON.'); }
}
const ledger = async (path: string) => parseEconomicJson(await input(path, maxEconomicBytes));
const scenario = async (path: string) => parseEconomicScenario(json(await input(path, 8192)));
const episode = async (path: string) => parseEpisodeJson(await input(path, maxEpisodeBytes));

/** Keep source labels and completeness. Never merge a sandbox into a measured history. */
async function combine(customers: string, own: string) {
  const a = await ledger(customers);
  const b = await ledger(own);
  if (a.source !== b.source) throw new Error('Both ledgers must have the same evidence source.');
  if (!a.orders.length || !b.orders.length || a.orders.some(o => o.account === null) || b.orders.some(o => o.account !== null)) {
    throw new Error('Supply a customer-only ledger followed by a personal-only ledger.');
  }
  const result = parseEconomicLedger({ ...a, orders: a.orders.concat(b.orders), complete: a.complete && b.complete });
  if (Buffer.byteLength(JSON.stringify(result)) > maxEconomicBytes) throw new Error('Combined export exceeds the ledger limit.');
  return result;
}

/** Pilot rehearsal for the five-story format. Recalculate both decisions from
 * evidence, never from an imported PASS field or a saved dashboard summary. */
async function review(receipts: string, assumptions: string, baseline: string, candidate: string, story: string) {
  const economics = analyseEconomics(await ledger(receipts), await scenario(assumptions));
  const qa = compareEpisodes(await episode(baseline), await episode(candidate), [story]);
  const { metrics, run, eligible, status } = qa.candidate;
  const blockers = [...economics.blockers];
  if (!eligible) blockers.push('Supply a measured passing episode with independent observations.');
  if (run.targetMs !== 1800_000 || run.stories.length !== 5) blockers.push('Use the five-story, 30-minute personal format for the pilot.');
  if (!run.revision || qa.changed.length !== 1 || qa.changed[0] !== story || qa.unexpected.length) {
    blockers.push('Demonstrate one authorised repair tied to the original cut with every other story unchanged.');
  }
  if (qa.baseline.run.stories.some(s => !s.sha256)) blockers.push('Provide all baseline story fingerprints.');
  return {
    decision: blockers.length ? 'HOLD' : 'OWNER_REVIEW', blockers,
    episode: { source: run.source, status, metrics, changed: qa.changed, unexpected: qa.unexpected,
      original: qa.baseline.run.media?.sha256, revised: run.media?.sha256 },
    economics: { source: economics.source, ready: economics.ready, scenario: economics.scenario,
      totals: economics.totals, pricing: economics.pricing, capacity: economics.capacity },
  };
}

export async function runEconomicsCli(args: string[]): Promise<unknown> {
  const [op, a, b, c, d, e] = args;
  if (args.length === 1) {
    if (op === '--help') return help;
    if (op === 'template') return economicTemplate();
    if (op === 'demo') return economicDemo();
    if (op === 'scenario') return economicDefaults;
    if (op === 'personal-example') return personalExample();
  }
  if (a && args.slice(1).every(x => x && !x.startsWith('-'))) {
    if (op === 'personal' && args.length === 2) return personalReceipts(json(await input(a, maxEconomicBytes)));
    if (op === 'analyse' && args.length <= 3) return analyseEconomics(await ledger(a), b ? await scenario(b) : economicDefaults);
    if (op === 'combine' && b && args.length === 3) return combine(a, b);
    if (op === 'review' && b && c && d && e && args.length === 6) return review(a, b, c, d, e);
  }
  throw new Error(help);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runEconomicsCli(process.argv.slice(2)).then(result => {
    process.stdout.write((typeof result === 'string' ? result : JSON.stringify(result)) + '\n');
  }).catch(error => {
    // Never include paths, OS messages, provider IDs or the input payload.
    console.error(error instanceof Error && error.constructor === Error && !('code' in error)
      ? error.message : 'Cannot read the local input. Check its size, path and UTF-8 encoding.');
    process.exitCode = 1;
  });
}
