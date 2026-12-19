/** Local evidence only. No application bootstrap, publisher, database or provider clients. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  analyseAudience, audienceAges, audienceBrief, audienceCsvTemplate, audienceDecisionState, audienceDemo,
  audienceFollowups, audienceSummary, audienceTemplate, channelLearnings, exportAudienceCsv,
  importAudienceCsv, maxAnthologyBytes, maxAudienceBytes, maxAudienceCsvBytes, parseAudienceJson,
  recordAudienceDecision, withdrawAudienceDecision, registerAudienceVideo, retentionReport, type AudienceBook, type AudienceVideo,
} from '@docengine/core';
import { EpisodeError, regular } from './studio-episode-media.ts';

const usage = [
  'pnpm --silent studio:audience demo',
  'pnpm --silent studio:audience init CHANNEL_ID AS_OF_ISO',
  'pnpm --silent studio:audience add BOOK.json UPLOAD.json [INSPECTION.json]',
  'pnpm --silent studio:audience template|csv BOOK.json',
  'pnpm --silent studio:audience import BOOK.json METRICS.csv [AS_OF_ISO]',
  'pnpm --silent studio:audience report|summary|brief BOOK.json AGE_HOURS episode|short',
  'pnpm --silent studio:audience decide BOOK.json DECISION.json',
  'Use absolute local paths. Send stdout to a new file. The input is never replaced.',
].join('\n');

async function read(path: string, limit: number) {
  if (!isAbsolute(path)) throw new EpisodeError('Use an absolute local path.');
  const file = await regular(path, limit);
  try {
    const stat = await file.stat();
    const { size } = stat;
    if (size > limit) throw new EpisodeError('Input exceeds the supported size.');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset <= size) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await file.stat();
    if (offset !== size || after.size !== size || after.ctimeMs !== stat.ctimeMs) throw new EpisodeError('Input changed during import.');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
  } finally { await file.close(); }
}
async function object(path: string, limit: number) {
  const content = await read(path, limit);
  try {
    const value: unknown = JSON.parse(content);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* Do not echo the payload. */ }
  throw new EpisodeError('Supply one valid JSON object.');
}

function scope(age: unknown, format: unknown) {
  const ageHours = audienceAges.find(n => String(n) === String(age));
  if (!ageHours || (format !== 'episode' && format !== 'short')) throw new EpisodeError(usage);
  return { ageHours, format } as const;
}

const workbookDigest = (book: AudienceBook) => createHash('sha256').update(JSON.stringify(book)).digest('hex');

/** A decision file must identify an unchanged proposal from the current private report. */
function decide(book: AudienceBook, input: Record<string, unknown>) {
  const { proposal, action, reason } = input;
  if (action === 'undo' && typeof input.version === 'number' && typeof reason === 'string' &&
      Object.keys(input).length === 4 && input.workbookSha256 === workbookDigest(book)) {
    return withdrawAudienceDecision(book, input.version, reason);
  }
  if (!proposal || typeof proposal !== 'object' || !('ageHours' in proposal) || !('format' in proposal) ||
      !('id' in proposal) || typeof action !== 'string' || !['test', 'decline', 'undo'].includes(action) ||
      typeof reason !== 'string' || Object.keys(input).length !== 4) throw new EpisodeError('Supply workbookSha256, proposal, action and reason.');
  if (input.workbookSha256 !== workbookDigest(book)) throw new EpisodeError('Review the latest workbook before recording a decision.');
  const { ageHours, format } = scope(proposal.ageHours, proposal.format);
  const row = channelLearnings(book, ageHours, format).find(r => r.id === proposal.id);
  if (!row || !isDeepStrictEqual(proposal, row)) throw new EpisodeError('Use the current proposal from the private report.');
  return recordAudienceDecision(book, row, action as 'test' | 'decline' | 'undo', reason);
}

export async function runAudienceCli(args: string[]) {
  const [op, a, b, c] = args;
  if (args.length === 1 && op === '--help') return usage;
  if (args.length === 1 && op === 'demo') return audienceDemo();
  if (args.length === 3 && op === 'init' && a && b) return audienceTemplate(a, b);
  if (!a || args.length > 4 || args.some(t => !t)) throw new EpisodeError(usage);
  const book = parseAudienceJson(await read(a, maxAudienceBytes));
  if (op === 'template' && !b) return audienceCsvTemplate(book);
  if (op === 'csv' && !b) return exportAudienceCsv(book);
  if (op === 'import' && b) return importAudienceCsv(book, await read(b, maxAudienceCsvBytes), c);
  if (op === 'decide' && b && !c) return decide(book, await object(b, 256 * 1024));
  if (op === 'add' && b) {
    const entry = await object(b, 192 * 1024);
    if ('snapshots' in entry || (c && 'segments' in entry)) throw new EpisodeError('Supply upload metadata only and a single source for the timeline.');
    return registerAudienceVideo(book, entry as Omit<AudienceVideo, 'snapshots'>, c ? await object(c, maxAnthologyBytes) : undefined);
  }
  const { ageHours, format } = scope(b, c);
  if (op === 'summary') return audienceSummary(book, ageHours, format);
  if (op === 'brief') return audienceBrief(book, ageHours, format);
  if (op === 'report') {
    const { metrics, missing, upcoming, reminders, warnings, rows } = analyseAudience(book, ageHours, format);
    return {
      schema: 'studio.audience.report.v1', workbookSha256: workbookDigest(book), source: book.source, channelId: book.channelId, asOf: book.asOf,
      ageHours, format, metrics, missing, upcoming, reminders, warnings,
      uploads: rows.map(({ video, snapshot, metrics, focus, detail }) => ({
        id: video.id, title: video.title, metrics, focus, detail, retention: retentionReport(video, snapshot),
      })),
      comparisons: channelLearnings(book, ageHours, format).map(proposal => ({
        proposal, decision: audienceDecisionState(book, proposal),
      })),
      history: book.decisions.filter(d => d.format === format && d.ageHours === ageHours)
        .map(({ version, action, feature, cutoff, reason, learningId }) => ({ version, action, feature, cutoff, reason, learningId })),
      followups: audienceFollowups(book, ageHours, format),
    };
  }
  throw new EpisodeError(usage);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runAudienceCli(process.argv.slice(2)).then(value => {
    const output = typeof value === 'string' ? value : JSON.stringify(value);
    process.stdout.write(output.endsWith('\n') ? output : output + '\n');
  }).catch(error => {
    console.error(error instanceof EpisodeError || (error instanceof Error && error.constructor === Error && !('code' in error))
      ? error.message : 'Check local input paths, sizes and UTF-8 encoding.');
    process.exitCode = 1;
  });
}
