import { MockVoiceProvider, type ProviderInfo } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { RUN_SUMMARY_SELECT, approveWaits, runSummary } from './views.ts';

/**
 * The Voice page lists every run of the project and shows one. Only the run that is shown is read in full (every
 * take's text, word timings and prepared narration); every other run is read through RUN_SUMMARY_SELECT, the columns
 * its line in the list is made of. These tests keep the line the same from either read, and the heavy columns out of
 * the narrow one.
 */

type Select = { [key: string]: true | { select: Select; orderBy?: unknown } };

/** Only what `select` names, as the database answers (lists and relations too). */
function pick(value: unknown, select: Select): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => pick(v, select));
  const from = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(select).map(([k, v]) => [k, v === true ? from[k] : pick(from[k], v.select)]));
}

const rates: ProviderInfo['rates'] = [{ provider: 'elevenlabs', model: 'eleven_v4', unit: 'CHARACTERS', usdPerUnit: 0.00008, source: 'rate card (test)' }];
const voice = { ...new MockVoiceProvider(), info: { ...new MockVoiceProvider().info, name: 'elevenlabs', mock: false, rates } } as unknown as Parameters<typeof runSummary>[2];

const family = { id: 'family-1', name: 'The storyteller', provider: 'elevenlabs', language: 'en', description: 'A long description of the family', createdAt: new Date('2026-01-01T00:00:00Z') };
const profile = { id: 'profile-1', name: 'Calm', version: 3, modelId: 'eleven_v4', voiceId: 'voice-1', familyId: 'family-1', family, settings: { stability: 0.4, style: 0.2 }, notes: 'profile notes', createdAt: new Date('2026-01-02T00:00:00Z') };
const ledger = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  status: 'SUCCEEDED',
  provider: 'elevenlabs',
  model: 'eleven_v4',
  costBasis: 'ESTIMATED',
  estimatedCostUsd: 0.0016,
  actualCostUsd: null,
  usage: [{ unit: 'CHARACTERS', quantity: 20 }],
  response: { usageSource: 'REPORTED', attempts: 1 },
  costNote: 'a note the take shows, not the list',
  ...over,
});

/** A take as the run that is shown reads it: with its text, its prepared narration and every word's timing. */
const take = (id: string, chunkId: string, generation: number, over: Record<string, unknown> = {}) => ({
  id,
  runId: 'run-1',
  chunkId,
  generation,
  status: 'GENERATED',
  durationMs: 12_000,
  characters: 184,
  text: `THE-NARRATION-TEXT of ${id}`,
  prepared: { segments: [{ text: `PREPARED-NARRATION of ${id}` }] },
  alignment: { source: 'PROVIDER', words: Array.from({ length: 50 }, (_, i) => ({ word: `WORD-TIMING-${i}`, startMs: i * 100, endMs: i * 100 + 90 })) },
  audioAssetId: `asset-${id}`,
  provider: 'elevenlabs',
  profile,
  audioAsset: { mimeType: 'audio/mpeg', isMock: false },
  providerCall: ledger(`ledger-${id}`),
  createdAt: new Date('2026-02-01T10:00:00Z'),
  ...over,
});

const takes = [
  take('take-4', 'chunk-2', 2, { status: 'APPROVED', durationMs: 9_500, characters: 150, providerCall: ledger('ledger-4', { costBasis: 'VENDOR_REPORTED', estimatedCostUsd: 0.012, actualCostUsd: 0.0125, response: { usageSource: 'SENT', attempts: 1 } }) }),
  take('take-3', 'chunk-2', 1, { status: 'REJECTED' }),
  take('take-2', 'chunk-1', 1),
  // An attempt that never reached the provider: no ledger row, so no cost and no characters in the run's line.
  take('take-1', 'chunk-3', 1, { status: 'FAILED', durationMs: null, providerCall: null, audioAsset: null }),
];
const chunk = (id: string, chunkIndex: number, current: (typeof takes)[number] | null) => ({
  id,
  runId: 'run-1',
  chunkIndex,
  sectionKey: 'S1',
  blockKeys: ['B1'],
  sourceText: `THE-CHUNK-TEXT of ${id}`,
  spans: [{ blockKey: 'B1', start: 0, end: 40 }],
  words: 40,
  boundary: 'PARAGRAPH',
  performance: null,
  currentGenerationId: current?.id ?? null,
  current,
});

/** A run as RUN_INCLUDE reads it. */
const run = (over: Record<string, unknown> = {}) => ({
  id: 'run-1',
  projectId: 'project-1',
  number: 7,
  kind: 'FULL',
  experiment: null,
  variant: null,
  scope: { kind: 'FULL', description: 'The whole script' },
  scriptId: 'script-1',
  profileId: 'profile-1',
  strategy: 'PARAGRAPHS',
  config: { chunking: { strategy: 'PARAGRAPHS' } },
  notes: 'run notes',
  createdAt: new Date('2026-02-01T09:00:00Z'),
  profile,
  script: { version: 4 },
  chunks: [chunk('chunk-1', 0, takes[2]!), chunk('chunk-2', 1, takes[0]!), chunk('chunk-3', 2, null)],
  generations: takes,
  ...over,
});

type FullRun = Parameters<typeof runSummary>[0];
const lineOf = (r: unknown, approved: { id: string } | null = { id: 'script-1' }) => runSummary(r as FullRun, approved, voice);
const narrow = (r: unknown) => pick(r, RUN_SUMMARY_SELECT as unknown as Select);

describe("a run's line in the Voice page's list", () => {
  it('reads the same from the narrow read as from the run read in full', () => {
    const full = run();
    expect(lineOf(narrow(full))).toEqual(lineOf(full));
    // And it is a line worth comparing: takes by status, a length, characters and costs on two bases.
    expect(lineOf(full)).toMatchObject({
      id: 'run-1',
      number: 7,
      label: 'The whole script',
      scriptVersion: 4,
      profile: { id: 'profile-1', name: 'Calm', version: 3, modelId: 'eleven_v4', voiceId: 'voice-1', familyId: 'family-1', familyName: 'The storyteller' },
      chunkCount: 3,
      // chunk 1's current take is GENERATED (it awaits review), chunk 2's is approved, chunk 3 has none yet.
      takes: { IN_REVIEW: 1, APPROVED: 1, PENDING: 1 },
      durationMs: null,
      characters: 184 + 184 + 150,
      cost: { basis: 'MIXED', reestimated: true },
      stale: false,
      createdAt: '2026-02-01T09:00:00.000Z',
    });
    expect(lineOf(full).cost.totalUsd).toBeGreaterThan(0);
    expect(lineOf(full).cost.reported.length).toBeGreaterThan(0);
  });

  it('reads the same for an experiment, a run of an older script, and a run with every chunk voiced', () => {
    const experiment = run({ kind: 'EXPERIMENT', experiment: 'Pacing', variant: 'slow', scope: { kind: 'SECTION' } });
    expect(lineOf(narrow(experiment))).toEqual(lineOf(experiment));
    expect(lineOf(narrow(experiment)).label).toBe('Pacing — slow');

    const older = run({ scriptId: 'script-0' });
    expect(lineOf(narrow(older))).toEqual(lineOf(older));
    expect(lineOf(narrow(older)).stale).toBe(true);
    expect(lineOf(narrow(older), null).stale).toBe(false);

    const voiced = run({ chunks: [chunk('chunk-1', 0, takes[2]!), chunk('chunk-2', 1, takes[0]!)] });
    expect(lineOf(narrow(voiced))).toEqual(lineOf(voiced));
    expect(lineOf(narrow(voiced)).durationMs).toBe(12_000 + 9_500);

    const none = run({ chunks: [], generations: [] });
    expect(lineOf(narrow(none))).toEqual(lineOf(none));
    expect(lineOf(narrow(none))).toMatchObject({ chunkCount: 0, takes: {}, durationMs: null, characters: 0, cost: { totalUsd: 0, basis: null, reported: [], reestimated: false } });
  });

  it('the narrow read carries no text, no word timings and no prepared narration of any take', () => {
    const read = JSON.stringify(narrow(run()));
    expect(JSON.stringify(run())).toMatch(/WORD-TIMING-49/);
    for (const heavy of ['WORD-TIMING', 'PREPARED-NARRATION', 'THE-NARRATION-TEXT', 'THE-CHUNK-TEXT', 'alignment', 'prepared', 'sourceText', 'spans', 'settings', 'costNote', 'audioAsset']) expect(read).not.toContain(heavy);
    // A take is read for its characters and its ledger row alone; a chunk for its current take's status and length.
    expect(Object.keys(RUN_SUMMARY_SELECT.generations.select).sort()).toEqual(['characters', 'providerCall']);
    expect(Object.keys(RUN_SUMMARY_SELECT.chunks.select).sort()).toEqual(['current', 'currentGenerationId']);
    expect(Object.keys(RUN_SUMMARY_SELECT.chunks.select.current.select).sort()).toEqual(['durationMs', 'id', 'status']);
  });

  it('chunks and takes come in the order the full read has them', () => {
    expect(RUN_SUMMARY_SELECT.chunks.orderBy).toEqual({ chunkIndex: 'asc' });
    expect(RUN_SUMMARY_SELECT.generations.orderBy).toEqual({ generation: 'desc' });
  });
});

describe('what the narration waits for before it can be approved (KI-975)', () => {
  it('counts the takes of the whole recording still to be listened to', () => {
    const waits = (takes: Record<string, number>, chunkCount = 26) => approveWaits({ chunkCount, takes });
    expect(waits({ IN_REVIEW: 26 })).toBe('Listen first: 0 of 26 takes are approved');
    expect(waits({ IN_REVIEW: 25, APPROVED: 1 })).toBe('Listen first: 1 of 26 takes is approved');
    // A take turned down, one that failed and one not made yet are waited for as well.
    const mixed = { APPROVED: 23, REJECTED: 1, FAILED: 1, PENDING: 1 };
    expect(waits(mixed)).toBe('Listen first: 23 of 26 takes are approved');
    expect(waits({ APPROVED: 26 })).toBeNull();
    // From a run's own line, as the page's view reads it.
    expect(approveWaits(lineOf(narrow(run())))).toBe('Listen first: 1 of 3 takes is approved');
  });
});
