import { randomUUID } from 'node:crypto';
import { DEFAULT_DELIVERY, DEFAULT_VOICE_PROFILE_CONFIG, type VoiceTakeConfig } from '@docengine/core';
import { NonRetryableError, serviceFault, type StageContext } from '@docengine/pipeline';
import { MockStorageProvider, MockVoiceProvider, ProviderError, type NarrationRequest, type NarrationResult } from '@docengine/providers';
import { describe, expect, it, vi } from 'vitest';
import { newRunConfig, type ProfileRow } from './config.ts';
import type { VoiceScript } from './script.ts';
import { ACCOUNT_REFUSAL, PROVIDER_REFUSAL, createVoiceStage, creditStop, storeAudio } from './stage.ts';
import { sha256 } from './text.ts';
import { voiceRetries } from './views.ts';

/**
 * A run, a regeneration or a comparison the voice account stops for want of credits, and its retry (KI-913, KI-914):
 * the whole VOICE job against rows kept in memory and a MOCK voice that refuses on cue. No database, no network. The
 * script and the run's log are read by modules of their own, replaced here: the job's own reads and writes are the
 * ones under test.
 */

const SENTENCES = ['The first bulb changed hands in spring.', 'By summer it had a price.', 'In autumn the price doubled.', 'In winter nobody could pay.', 'By the next spring it was over.'];
const BLOCKS = SENTENCES.map((text, i) => ({ id: `block-${i + 1}`, key: `1.${i + 1}`, text }));

const hoisted = vi.hoisted(() => ({ script: null as unknown }));
vi.mock('./script.ts', async (original) => ({ ...(await original<typeof import('./script.ts')>()), approvedScript: async () => ({ id: 'script-1', version: 1 }), loadScriptForVoice: async () => hoisted.script }));
vi.mock('./summary.ts', async (original) => ({ ...(await original<typeof import('./summary.ts')>()), summarizeRun: async () => ({ run: {}, chunks: [] }), comparisonRow: () => ({}), comparisonText: () => '' }));

hoisted.script = {
  id: 'script-1',
  version: 1,
  status: 'APPROVED',
  sections: [],
  pronunciations: [],
  blocks: new Map(BLOCKS.map((b, order) => [b.key, { ...b, delivery: DEFAULT_DELIVERY, visual: { intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: '' }, infoClass: 'DOCUMENTED', speakerId: null, order, sectionKey: 'SC01', estimatedDurationSec: 3 }])),
} satisfies VoiceScript;

/** The MOCK voice on an account with credits for so many takes: past them, every request is refused (HTTP 402). */
class MeteredVoice extends MockVoiceProvider {
  credits = Infinity;
  /** What a refused request is answered with. */
  refusal = () => new ProviderError('mock', 'quota_exceeded: You have 0 credits remaining', false, { status: 402 });
  /** The chunk texts paid for, in order. */
  bought: string[] = [];
  asked = 0;
  /** Chunk texts the provider rejects for what they say (HTTP 422), whatever the credits. */
  rejects = new Set<string>();
  /** The service does not answer once this many takes were made. */
  downAfter = Infinity;
  /** Chunk texts it never answers for, though it makes the others. */
  silentFor = new Set<string>();
  override async generateNarration(req: NarrationRequest): Promise<NarrationResult> {
    this.asked++;
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (this.bought.length >= this.downAfter || this.silentFor.has(req.text)) {
      throw new ProviderError('mock', 'text-to-speech: HTTP 503: down', true, { status: 503, attempts: 3 });
    }
    if (this.rejects.has(req.text)) throw new ProviderError('mock', 'text rejected', false, { status: 422 });
    if (this.credits <= 0) throw this.refusal();
    this.credits--;
    this.bought.push(req.text);
    return super.generateNarration(req);
  }
}

type Row = Record<string, any>;
/** A row as the database gives it back: with `select`, the columns asked for and no other. */
const columns = (row: Row, select?: Row): Row =>
  select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : row;
const matches = (row: Row, where: Row = {}): boolean =>
  Object.entries(where).every(([key, want]) => {
    if (want && typeof want === 'object' && 'in' in want) return (want.in as unknown[]).includes(row[key]);
    if (want && typeof want === 'object' && 'not' in want) return row[key] !== want.not;
    return row[key] === want;
  });

/**
 * The rows a voice run has, and as much of the database client as the VOICE job uses on them. `variants`: one run
 * (null), or the runs of a comparison, one per label, each with its own chunks of the same passage.
 */
function memory(voice: MockVoiceProvider, variants: readonly (string | null)[] = [null]) {
  const profile = {
    id: randomUUID(),
    name: 'House narrator',
    version: 1,
    provider: 'mock',
    voiceId: 'mock-narrator-deep',
    modelId: 'mock',
    language: 'en',
    outputFormat: 'wav_22050',
    config: { ...DEFAULT_VOICE_PROFILE_CONFIG, providerSettings: voice.normalizeSettings({}).settings },
    active: true,
    notes: null,
    createdBy: 'system',
    createdAt: new Date(0),
    familyId: null,
    basedOnId: null,
    origin: { kind: 'DEFAULTS' },
    family: null,
  } as unknown as ProfileRow;
  const config = newRunConfig({ version: profile, selection: { mode: 'DEFAULT', revision: 1 }, projectOverrides: {}, runOptions: {} }, voice);
  const made: VoiceTakeConfig = { reconstructed: false, base: 'RUN', override: null, profile: config.profile, effective: config.effective, provenance: config.provenance, differs: [], identityDiffers: false };
  const runs = variants.map((variant, i) => ({ id: `run-${i + 1}`, projectId: 'project-1', languageVersionId: 'language-1', scriptId: 'script-1', profileId: profile.id, number: i + 1, kind: variants.length > 1 ? 'SECTION' : 'FULL', experiment: variants.length > 1 ? 'Pace' : null, variant, strategy: config.effective.strategy, settings: {}, config, profile }));
  const run = runs[0]!;
  // The first run's chunks are chunk-1 … chunk-5; a later variant's are named after its run.
  const chunks: Row[] = runs.flatMap((r, i) =>
    BLOCKS.map((b, chunkIndex) => ({
      id: `${i ? `${r.id}-` : ''}chunk-${chunkIndex + 1}`,
      runId: r.id,
      chunkIndex,
      sectionKey: 'SC01',
      blockKeys: [b.key],
      spans: [{ blockId: b.id, blockKey: b.key, start: 0, end: b.text.length }],
      sourceText: b.text,
      textHash: sha256(b.text),
      boundary: 'PARAGRAPH',
      performance: null,
      currentGenerationId: null,
    })),
  );
  let clock = 0;
  const newTake = (data: Row): Row => ({ id: randomUUID(), error: null, audioAssetId: null, durationMs: null, alignment: null, qa: null, config: null, directions: null, variant: null, note: null, createdAt: new Date(++clock), ...data });
  const firstTake = (c: Row): Row => ({ chunkId: c.id, runId: c.runId, projectId: run.projectId, generation: 1, status: 'PENDING', profileId: profile.id, provider: 'mock', model: 'mock', voiceId: profile.voiceId, strategy: config.effective.strategy, config: made, canonicalText: c.sourceText, textHash: c.textHash, createdBy: 'autopilot' });
  const takes: Row[] = chunks.map((c) => newTake(firstTake(c)));
  /** A new take of a chunk of the first run, pending, as a regeneration asks for it (an A/B's take carries its variant). */
  const retake = (chunk: number, variant: string | null = null): Row => {
    const c = chunks.find((x) => x.id === `chunk-${chunk}`)!;
    const row = newTake({ ...firstTake(c), generation: Math.max(...takes.filter((t) => t.chunkId === c.id).map((t) => t.generation)) + 1, variant, createdBy: 'editor' });
    takes.push(row);
    return row;
  };
  const assemblies: Row[] = [];
  const withCurrent = (c: Row) => ({ ...c, current: takes.find((t) => t.id === c.currentGenerationId) ?? null });
  const newestFirst = (rows: Row[]) => [...rows].sort((a, b) => b.generation - a.generation);
  const update = (rows: Row[]) => async ({ where, data }: { where: Row; data: Row }) => Object.assign(rows.find((r) => r.id === where.id)!, data);
  const db: Row = {
    voiceRun: {
      findMany: async ({ where }: { where: Row }) => runs.filter((r) => matches(r, where)),
      findUniqueOrThrow: async ({ where }: { where: Row }) => ({ ...runs.find((r) => r.id === where.id)!, chunks: chunks.filter((c) => c.runId === where.id).map(withCurrent) }),
    },
    voiceChunk: {
      findMany: async ({ where, include, select }: { where: Row; include?: Row; select?: Row }) =>
        chunks.filter((c) => matches(c, where)).map((c) => columns(include?.current ? withCurrent(c) : c, select)),
      findUnique: async ({ where }: { where: Row }) => withCurrent(chunks.find((c) => c.id === where.id)!),
      findUniqueOrThrow: async ({ where }: { where: Row }) => withCurrent(chunks.find((c) => c.id === where.id)!),
      update: update(chunks),
    },
    voiceGeneration: {
      findMany: async ({ where, select }: { where: Row; select?: Row }) =>
        takes.filter((t) => matches(t, where)).map((t) => columns({ ...t, profile }, select)),
      findFirst: async ({ where }: { where: Row }) => newestFirst(takes.filter((t) => matches(t, where)))[0] ?? null,
      findUnique: async ({ where }: { where: Row }) => takes.find((t) => t.id === where.id) ?? null,
      findFirstOrThrow: async ({ where }: { where: Row }) => newestFirst(takes.filter((t) => matches(t, where)))[0]!,
      create: async ({ data }: { data: Row }) => {
        const row = newTake(data);
        takes.push(row);
        return { ...row, profile };
      },
      update: update(takes),
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const hit = takes.filter((t) => matches(t, where));
        for (const t of hit) Object.assign(t, data);
        return { count: hit.length };
      },
      count: async ({ where }: { where: Row }) => takes.filter((t) => matches(t, where)).length,
    },
    voicePronunciation: { findMany: async () => [] },
    mediaAsset: { create: async () => ({}) },
    voiceAssembly: {
      findFirst: async ({ where }: { where: Row }) => assemblies.filter((a) => a.runId === where.runId).at(-1) ?? null,
      updateMany: async () => ({ count: 0 }),
      create: async ({ data }: { data: Row }) => {
        assemblies.push({ id: randomUUID(), ...data });
        return assemblies.at(-1);
      },
    },
    $transaction: async (fn: (tx: Row) => Promise<unknown>) => fn(db),
  };
  /** The takes of a chunk, oldest first (`of`: the run, the first by default). */
  const takesOf = (chunk: number, of: { id: string } = run) => takes.filter((t) => t.runId === of.id && t.chunkId.endsWith(`chunk-${chunk}`)).sort((a, b) => a.generation - b.generation);
  return { db, run, runs, chunks, takes, assemblies, takesOf, retake };
}

function studio(voice = new MeteredVoice(), concurrency = 2, variants: readonly (string | null)[] = [null]) {
  const m = memory(voice, variants);
  let jobs = 0;
  let calls = 0;
  /** The files kept, and what the storage answers instead of keeping one (null: it keeps it). */
  const files = { stored: 0, down: null as ProviderError | null };
  const storage = new MockStorageProvider();
  const put = storage.put.bind(storage);
  storage.put = async (...args) => {
    if (files.down) throw files.down;
    files.stored++;
    return put(...args);
  };
  // The server that runs the jobs; another one takes over after a restart.
  let stage = createVoiceStage({ concurrency, storeRetryDelayMs: 0 });
  const restart = () => void (stage = createVoiceStage({ concurrency, storeRetryDelayMs: 0 }));
  /**
   * Where the connection to the database drops, once, at a call: as its row is opened (`before` it is made), or as its
   * answer is written (`after`), its number counted from the first job on.
   */
  const cut = { at: 0, when: 'before' as 'before' | 'after' };
  const dropped = (when: 'before' | 'after') => {
    if (calls === cut.at && when === cut.when) throw new Error('Connection terminated unexpectedly');
  };
  /** One VOICE job on the run or the comparison's runs (a retry is a new job with the same input); its error when it fails. */
  const job = async (input: Record<string, unknown> = { runIds: m.runs.map((r) => r.id) }): Promise<unknown> => {
    const ctx = {
      job: { id: `job-${++jobs}`, input, attempts: 1 },
      project: { id: m.run.projectId },
      db: m.db,
      providers: { voice, storage },
      logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: new AbortController().signal,
      progress: async () => undefined,
      callProvider: async (_slot: string, _operation: string, fn: () => Promise<unknown>, opts?: { onRecorded?: (id: string) => void }) => {
        const id = `call-${++calls}`;
        dropped('before');
        opts?.onRecorded?.(id);
        const answer = await fn();
        dropped('after');
        return answer;
      },
    } as unknown as StageContext;
    return stage.run(ctx).catch((err: unknown) => err);
  };
  return { ...m, voice, job, files, cut, restart };
}

/** The spoken text each chunk sends (plain narration: the sentence itself). */
const bought = (voice: MeteredVoice) => voice.bought.map((text) => SENTENCES.findIndex((s) => text.includes(s)) + 1).sort();

describe('a run the voice account stops for want of credits (KI-913, KI-914)', () => {
  it('says what is kept and what to do, in plain words', () => {
    expect(creditStop(2)).toBe('The voice account ran out of credits. The 2 takes already made are kept. Add credits, then press Retry.');
    expect(creditStop(1)).toBe('The voice account ran out of credits. The 1 take already made is kept. Add credits, then press Retry.');
    expect(creditStop(0)).toBe('The voice account ran out of credits. No take was made yet. Add credits, then press Retry.');
  });

  it('credits end at chunk 3 of 5 with two workers: the job stops with that sentence, the two takes made are kept, and one Retry makes exactly the missing chunks', async () => {
    const s = studio();
    s.voice.credits = 2;
    const stopped = await s.job();
    expect(stopped).toBeInstanceOf(NonRetryableError);
    expect((stopped as Error).message).toBe('The voice account ran out of credits. The 2 takes already made are kept. Add credits, then press Retry.');
    expect(bought(s.voice)).toEqual([1, 2]);
    expect(s.chunks.map((c) => s.takes.find((t) => t.id === c.currentGenerationId)?.status ?? null).slice(0, 3)).toEqual(['IN_REVIEW', 'IN_REVIEW', null]);
    // The refused take says whose refusal it was; nothing was made of it.
    expect(s.takesOf(3).map((t) => [t.status, t.audioAssetId])).toEqual([['FAILED', null]]);
    expect(s.takesOf(3)[0]!.error).toBe('Not made: the voice account refused it (it ran out of credits). Retry asks for it again. [mock] quota_exceeded: You have 0 credits remaining');
    // The other worker's request was refused too, or never sent: either way chunk 5 was not tried.
    expect(['FAILED', 'PENDING']).toContain(s.takesOf(4)[0]!.status);
    expect(s.takesOf(5).map((t) => t.status)).toEqual(['PENDING']);
    // The two takes made are assembled, as before.
    expect((s.assemblies.at(-1)!.entries as { chunkIndex: number }[]).map((e) => e.chunkIndex)).toEqual([0, 1]);

    // Credits return; one Retry.
    s.voice.credits = Infinity;
    const result = await s.job();
    expect(result).toMatchObject({ kind: 'RUN', generated: 3, failed: 0 });
    // Every chunk was paid for exactly once across both jobs.
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
    expect(s.chunks.map((c) => s.takes.find((t) => t.id === c.currentGenerationId)?.status)).toEqual(['IN_REVIEW', 'IN_REVIEW', 'IN_REVIEW', 'IN_REVIEW', 'IN_REVIEW']);
    expect(s.takesOf(1).map((t) => t.generation)).toEqual([1]);
    expect(s.takesOf(3).map((t) => [t.generation, t.status])).toEqual([[1, 'FAILED'], [2, 'IN_REVIEW']]);
    expect(s.takes.filter((t) => t.status === 'PENDING' || t.status === 'GENERATING')).toEqual([]);
    expect((s.assemblies.at(-1)!.entries as { chunkIndex: number }[]).map((e) => e.chunkIndex)).toEqual([0, 1, 2, 3, 4]);

    // A further job on the finished run asks for nothing.
    const asked = s.voice.asked;
    await s.job();
    expect(s.voice.asked).toBe(asked);
  });

  it('a Retry while the account is still empty buys nothing and says how many takes are kept', async () => {
    const s = studio();
    s.voice.credits = 2;
    await s.job();
    const again = await s.job();
    expect((again as Error).message).toBe('The voice account ran out of credits. The 2 takes already made are kept. Add credits, then press Retry.');
    expect(bought(s.voice)).toEqual([1, 2]);
    s.voice.credits = Infinity;
    await s.job();
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
  });

  it('asks again only for what was refused: a take the provider rejected for its text stays failed, and a job of chosen takes asks again for its own only', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.rejects.add(SENTENCES[1]!);
    s.voice.credits = 3;
    const stopped = await s.job();
    expect((stopped as Error).message).toBe('The voice account ran out of credits. The 3 takes already made are kept. Add credits, then press Retry.');
    expect(s.takesOf(2).map((t) => [t.status, t.error])).toEqual([['FAILED', '[mock] text rejected']]);
    expect(s.takesOf(5)[0]!.error.startsWith(ACCOUNT_REFUSAL)).toBe(true);
    s.voice.credits = Infinity;
    // A job of chosen takes (a regeneration) asks again for its own takes only: one that names chunk 1's take leaves
    // the refused take of chunk 5 as it is, and buys nothing.
    const asked = s.voice.asked;
    expect(await s.job({ runIds: [s.run.id], generationIds: [s.takesOf(1)[0]!.id] })).toMatchObject({ kind: 'REGENERATION', generated: 0, failed: 0 });
    expect(s.takesOf(5).map((t) => t.status)).toEqual(['FAILED']);
    expect(s.voice.asked).toBe(asked);
    // The run's Retry makes chunk 5, and leaves the rejected text alone (it would be refused again).
    expect(await s.job()).toMatchObject({ generated: 1, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 3, 4, 5]);
    expect(s.takesOf(2).map((t) => t.status)).toEqual(['FAILED']);
    expect(s.takesOf(5).map((t) => t.status)).toEqual(['FAILED', 'IN_REVIEW']);
  });

  it('a refused key stops the run as before, and its take is asked for again once the key is right', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.credits = 0;
    s.voice.refusal = () => new ProviderError('mock', 'invalid_api_key: Invalid API key', false, { status: 401 });
    const stopped = await s.job();
    expect((stopped as Error).message).toBe('Voice run 1 stopped: the voice provider answered HTTP 401, which no other take would get past: [mock] invalid_api_key: Invalid API key');
    expect(s.takesOf(1)[0]!.error).toBe('Not made: the voice account refused it (HTTP 401). Retry asks for it again. [mock] invalid_api_key: Invalid API key');
    s.voice.credits = Infinity;
    expect(await s.job()).toMatchObject({ generated: 5, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
  });

  it('a voice the provider cannot find stops the run in plain words, is not called the account’s refusal, and one Retry finishes the run once it is put right', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.credits = 0;
    s.voice.refusal = () => new ProviderError('mock', 'voice_not_found: A voice with the voice_id x was not found.', false, { status: 404 });
    const stopped = await s.job();
    expect(stopped).toBeInstanceOf(NonRetryableError);
    expect((stopped as Error).message).toBe(
      'Voice run 1 stopped: the voice provider cannot find the voice or the model this narration uses (HTTP 404). Check that the voice is still in the voice account, then press Retry; or choose another voice and start the narration again. It said: [mock] voice_not_found: A voice with the voice_id x was not found.',
    );
    expect(s.takesOf(1)[0]!.error).toBe('Not made: the voice provider refused it (HTTP 404). Retry asks for it again once that is put right. [mock] voice_not_found: A voice with the voice_id x was not found.');
    expect(s.takesOf(1)[0]!.error.startsWith(PROVIDER_REFUSAL)).toBe(true);
    expect(s.takesOf(1)[0]!.error.startsWith(ACCOUNT_REFUSAL)).toBe(false);
    // Still gone: the same chunk is asked for again and refused again. No other chunk's take is used up by a Retry.
    expect(((await s.job()) as Error).message).toMatch(/^Voice run 1 stopped: the voice provider cannot find the voice or the model/);
    expect(s.takesOf(1).map((t) => t.status)).toEqual(['FAILED', 'FAILED']);
    expect([2, 3, 4, 5].map((n) => s.takesOf(n).map((t) => t.status))).toEqual([['PENDING'], ['PENDING'], ['PENDING'], ['PENDING']]);
    s.voice.credits = Infinity;
    expect(await s.job()).toMatchObject({ generated: 5, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
  });

  it('a narration the provider does not allow (HTTP 403) says to check the key and the plan', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.credits = 0;
    s.voice.refusal = () => new ProviderError('mock', 'only_for_creator+: This voice needs the Creator plan.', false, { status: 403 });
    expect(((await s.job()) as Error).message).toBe(
      "Voice run 1 stopped: the voice provider does not allow this narration with the account's key or plan (HTTP 403). Check the key and the plan, then press Retry. It said: [mock] only_for_creator+: This voice needs the Creator plan.",
    );
    expect(s.takesOf(1)[0]!.error).toBe('Not made: the voice provider refused it (HTTP 403). Retry asks for it again once that is put right. [mock] only_for_creator+: This voice needs the Creator plan.');
  });
});

describe('a regeneration or a comparison the voice account stops, and its Retry (KI-913)', () => {
  const takesOf = (s: ReturnType<typeof studio>, chunk: number, of?: { id: string }) => s.takesOf(chunk, of).map((t) => [t.generation, t.variant, t.status]);
  const current = (s: ReturnType<typeof studio>, chunk: number) => s.takes.find((t) => t.id === s.chunks.find((c) => c.id === `chunk-${chunk}`)!.currentGenerationId)?.generation ?? null;

  it('one chunk taken again on an empty account: the job fails with what to do, the chunk keeps the take it had, and one Retry after credits return makes the new take', async () => {
    const s = studio(new MeteredVoice(), 1);
    expect(await s.job()).toMatchObject({ kind: 'RUN', generated: 5, failed: 0 });
    // The editor asks for chunk 3 again: a job of that one take.
    const input = { runIds: [s.run.id], generationIds: [s.retake(3).id] };
    s.voice.credits = 0;
    const stopped = await s.job(input);
    expect(stopped).toBeInstanceOf(NonRetryableError);
    expect((stopped as Error).message).toBe('The voice account ran out of credits. The 5 takes already made are kept. Add credits, then press Retry.');
    expect(takesOf(s, 3)).toEqual([[1, null, 'IN_REVIEW'], [2, null, 'FAILED']]);
    expect(s.takesOf(3)[1]!.error).toBe('Not made: the voice account refused it (it ran out of credits). Retry asks for it again. [mock] quota_exceeded: You have 0 credits remaining');
    expect(current(s, 3)).toBe(1);

    // A Retry while the account is still empty fails again and says so: never a success with nothing made.
    const again = await s.job(input);
    expect(again).toBeInstanceOf(NonRetryableError);
    expect((again as Error).message).toBe('The voice account ran out of credits. The 5 takes already made are kept. Add credits, then press Retry.');
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);

    // Credits return; Retry (a new job with the same input) makes the take that was asked for, and only it.
    s.voice.credits = Infinity;
    expect(await s.job(input)).toMatchObject({ kind: 'REGENERATION', generated: 1, failed: 0 });
    expect(takesOf(s, 3)).toEqual([[1, null, 'SUPERSEDED'], [2, null, 'FAILED'], [3, null, 'FAILED'], [4, null, 'IN_REVIEW']]);
    expect(current(s, 3)).toBe(4);
    expect(bought(s.voice)).toEqual([1, 2, 3, 3, 4, 5]);
    expect([1, 2, 4, 5].map((n) => takesOf(s, n))).toEqual([[[1, null, 'IN_REVIEW']], [[1, null, 'IN_REVIEW']], [[1, null, 'IN_REVIEW']], [[1, null, 'IN_REVIEW']]]);
    expect(s.takes.filter((t) => t.status === 'PENDING' || t.status === 'GENERATING')).toEqual([]);

    // A further Retry of the finished job asks for nothing; nor does the run's own job.
    const asked = s.voice.asked;
    expect(await s.job(input)).toMatchObject({ kind: 'REGENERATION', generated: 0, failed: 0 });
    expect(await s.job()).toMatchObject({ kind: 'RUN', generated: 0, failed: 0 });
    expect(s.voice.asked).toBe(asked);
  });

  it('a take the editor has since replaced is not asked for again by a Retry of the job that was refused', async () => {
    const s = studio(new MeteredVoice(), 1);
    await s.job();
    const first = { runIds: [s.run.id], generationIds: [s.retake(3).id] };
    s.voice.credits = 0;
    await s.job(first);
    // Credits return and the editor asks again (another job): its take is made.
    s.voice.credits = Infinity;
    expect(await s.job({ runIds: [s.run.id], generationIds: [s.retake(3).id] })).toMatchObject({ generated: 1 });
    expect(takesOf(s, 3)).toEqual([[1, null, 'SUPERSEDED'], [2, null, 'FAILED'], [3, null, 'IN_REVIEW']]);
    // The older job's Retry finds its refused take replaced: nothing is bought twice.
    const asked = s.voice.asked;
    expect(await s.job(first)).toMatchObject({ kind: 'REGENERATION', generated: 0, failed: 0 });
    expect(s.voice.asked).toBe(asked);
    expect(takesOf(s, 3)).toEqual([[1, null, 'SUPERSEDED'], [2, null, 'FAILED'], [3, null, 'IN_REVIEW']]);
  });

  it('an A/B whose second variant was refused: Retry makes that variant only, beside the first and the chunk’s own take', async () => {
    const s = studio(new MeteredVoice(), 1);
    await s.job();
    const input = { runIds: [s.run.id], generationIds: [s.retake(2, 'calm').id, s.retake(2, 'urgent').id] };
    s.voice.credits = 1;
    expect(((await s.job(input)) as Error).message).toBe('The voice account ran out of credits. The 6 takes already made are kept. Add credits, then press Retry.');
    expect(takesOf(s, 2)).toEqual([[1, null, 'IN_REVIEW'], [2, 'calm', 'GENERATED'], [3, 'urgent', 'FAILED']]);
    s.voice.credits = Infinity;
    expect(await s.job(input)).toMatchObject({ kind: 'REGENERATION', generated: 1, failed: 0 });
    expect(takesOf(s, 2)).toEqual([[1, null, 'IN_REVIEW'], [2, 'calm', 'GENERATED'], [3, 'urgent', 'FAILED'], [4, 'urgent', 'GENERATED']]);
    expect(current(s, 2)).toBe(1);
    expect(bought(s.voice)).toEqual([1, 2, 2, 2, 3, 4, 5]);
  });

  it('an A/B whose first variant was refused while the second was still to come: Retry makes both, each once', async () => {
    const s = studio(new MeteredVoice(), 1);
    await s.job();
    const input = { runIds: [s.run.id], generationIds: [s.retake(2, 'calm').id, s.retake(2, 'urgent').id] };
    s.voice.credits = 0;
    await s.job(input);
    expect(takesOf(s, 2)).toEqual([[1, null, 'IN_REVIEW'], [2, 'calm', 'FAILED'], [3, 'urgent', 'PENDING']]);
    s.voice.credits = Infinity;
    expect(await s.job(input)).toMatchObject({ kind: 'REGENERATION', generated: 2, failed: 0 });
    expect(takesOf(s, 2)).toEqual([[1, null, 'IN_REVIEW'], [2, 'calm', 'FAILED'], [3, 'urgent', 'GENERATED'], [4, 'calm', 'GENERATED']]);
    expect(bought(s.voice)).toEqual([1, 2, 2, 2, 3, 4, 5]);
  });

  it('a chunk the run never reached, asked for again on an empty account: the run’s Retry buys it once, not twice', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.credits = 2;
    await s.job();
    // The run stopped at chunk 3: chunk 4's own take was never reached.
    expect([3, 4].map((n) => takesOf(s, n))).toEqual([[[1, null, 'FAILED']], [[1, null, 'PENDING']]]);
    // The editor asks for chunk 4 again while the account is still empty: refused.
    const regen = { runIds: [s.run.id], generationIds: [s.retake(4).id] };
    expect(await s.job(regen)).toBeInstanceOf(NonRetryableError);
    expect(takesOf(s, 4)).toEqual([[1, null, 'PENDING'], [2, null, 'FAILED']]);
    // Credits return; one Retry of the run. The take still to be made is made; the refused one is not reopened beside it.
    s.voice.credits = Infinity;
    expect(await s.job()).toMatchObject({ kind: 'RUN', generated: 3, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
    expect(takesOf(s, 4).filter(([, , status]) => status === 'PENDING' || status === 'GENERATING')).toEqual([]);
  });

  it('a run’s Retry asks for the run’s own takes, never for the refused variant of an A/B another job asked for', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.credits = 2;
    await s.job();
    // An A/B on chunk 3 while the account is empty: its first variant is refused, its second is still to come.
    const ab = { runIds: [s.run.id], generationIds: [s.retake(3, 'calm').id, s.retake(3, 'urgent').id] };
    await s.job(ab);
    expect(takesOf(s, 3)).toEqual([[1, null, 'FAILED'], [2, 'calm', 'FAILED'], [3, 'urgent', 'PENDING']]);
    s.voice.credits = Infinity;
    await s.job();
    // Chunk 3: its own take, asked for again, and the variant that was still to be made (as before); "calm" waits for
    // the Retry of the job that asked for it.
    expect(bought(s.voice)).toEqual([1, 2, 3, 3, 4, 5]);
    expect(takesOf(s, 3).filter(([, variant]) => variant === 'calm')).toEqual([[2, 'calm', 'FAILED']]);
    // That job's Retry then makes "calm", once.
    expect(await s.job(ab)).toMatchObject({ kind: 'REGENERATION', generated: 1, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 2, 3, 3, 3, 4, 5]);
  });

  it('an A/B’s Retry never reopens the chunk’s own refused take from before it: only the takes it asked for', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.credits = 2;
    await s.job();
    const ab = { runIds: [s.run.id], generationIds: [s.retake(3, 'calm').id, s.retake(3, 'urgent').id] };
    await s.job(ab);
    s.voice.credits = Infinity;
    expect(await s.job(ab)).toMatchObject({ kind: 'REGENERATION', generated: 2, failed: 0 });
    // The two variants, each once; the chunk's own refused take (generation 1) is the run's to ask for again.
    expect(bought(s.voice)).toEqual([1, 2, 3, 3]);
    expect(takesOf(s, 3).filter(([, variant]) => variant === null)).toEqual([[1, null, 'FAILED']]);
  });

  it('a comparison stopped in its first variant: Retry finishes both variants, every chunk paid for once', async () => {
    const s = studio(new MeteredVoice(), 1, ['plain', 'expressive']);
    s.voice.credits = 3;
    const stopped = await s.job();
    expect((stopped as Error).message).toBe('The voice account ran out of credits. The 3 takes already made are kept. Add credits, then press Retry.');
    expect(takesOf(s, 4)).toEqual([[1, null, 'FAILED']]);
    // The second variant was not started.
    expect([1, 2, 3, 4, 5].map((n) => takesOf(s, n, s.runs[1]))).toEqual(Array(5).fill([[1, null, 'PENDING']]));
    s.voice.credits = Infinity;
    expect(await s.job()).toMatchObject({ kind: 'EXPERIMENT', generated: 7, failed: 0 });
    expect(takesOf(s, 4)).toEqual([[1, null, 'FAILED'], [2, null, 'IN_REVIEW']]);
    expect(s.chunks.map((c) => s.takes.find((t) => t.id === c.currentGenerationId)?.status)).toEqual(Array(10).fill('IN_REVIEW'));
    expect(bought(s.voice)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    // Each variant has its own assembly of all five chunks.
    expect(s.runs.map((r) => (s.assemblies.filter((a) => a.runId === r.id).at(-1)!.entries as unknown[]).length)).toEqual([5, 5]);
  });
});

describe('a narration waits for a service that is down (KI-970)', () => {
  /** What the runner tells the wait by: the service's own error behind the job's sentence. */
  const downSaid = (err: unknown) => ({ said: (err as Error).message, down: serviceFault(err) });
  const statuses = (s: ReturnType<typeof studio>) => [1, 2, 3, 4, 5].map((n) => s.takesOf(n).map((t) => t.status).join());

  for (const workers of [1, 2]) {
    it(`the voice service down from the start, ${workers} worker(s): no take fails, the asking stops, and the next try makes them all`, async () => {
      const s = studio(new MeteredVoice(), workers);
      s.voice.downAfter = 0;
      expect(downSaid(await s.job())).toEqual({
        said: 'The voice service is not answering. The takes already made are kept, and only the missing ones are asked for again. It said: [mock] text-to-speech: HTTP 503: down',
        down: 'The mock service is having trouble (HTTP 503)',
      });
      // Two in a row say that the service is down; a second worker may have asked for one more by then.
      expect(s.voice.asked).toBe(1 + workers);
      expect(statuses(s)).toEqual(Array(5).fill('PENDING'));
      // Read on the Voice page after the last try too, when nothing goes on by itself.
      const said = 'The next try of the job asks for it again; if the job has stopped, press Retry.';
      expect(s.takesOf(1)[0]!.error.startsWith(`Not made yet: the voice service did not answer. ${said} `)).toBe(true);
      s.voice.downAfter = Infinity;
      expect(await s.job()).toMatchObject({ generated: 5, failed: 0 });
      expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
      expect(s.takes.every((t) => t.generation === 1 && t.error === null)).toBe(true);
    });
  }

  it('gone after two takes: the job does not pass for done with three parts missing, and the next try makes those three', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.downAfter = 2;
    expect(downSaid(await s.job()).down).toBe('The mock service is having trouble (HTTP 503)');
    expect(statuses(s)).toEqual(['IN_REVIEW', 'IN_REVIEW', 'PENDING', 'PENDING', 'PENDING']);
    s.voice.downAfter = Infinity;
    expect(await s.job()).toMatchObject({ generated: 3, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
  });

  it('one part it does not answer for holds nobody up: the others are made, and it alone is asked for again', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.silentFor.add(SENTENCES[1]!);
    expect(downSaid(await s.job()).down).not.toBeNull();
    expect(statuses(s)).toEqual(['IN_REVIEW', 'PENDING', 'IN_REVIEW', 'IN_REVIEW', 'IN_REVIEW']);
    s.voice.silentFor.clear();
    const asked = s.voice.asked;
    expect(await s.job()).toMatchObject({ generated: 1, failed: 0 });
    expect(s.voice.asked).toBe(asked + 1);
  });

  it('the storage down after a take was paid for: nothing more is bought, and the next try stores it without paying again', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.files.down = new ProviderError('s3', 'PUT a.mp3: HTTP 503', true, { status: 503 });
    expect(downSaid(await s.job())).toMatchObject({
      said: expect.stringMatching(/^The file storage is not answering, so no more narration is bought until it does\./),
      down: 'The s3 service is having trouble (HTTP 503)',
    });
    expect(bought(s.voice)).toEqual([1]);
    expect(statuses(s)).toEqual(Array(5).fill('PENDING'));
    expect(s.takesOf(1)[0]!.error).toMatch(
      /^Made and paid for, not stored yet: .* The next try of the job stores it; if the job has stopped, press Retry\. /,
    );
    s.files.down = null;
    expect(await s.job()).toMatchObject({ generated: 5, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
    expect(s.files.stored).toBe(5);
    // The one take kept its call in the ledger.
    expect(s.takesOf(1)[0]).toMatchObject({ status: 'IN_REVIEW', providerCallId: 'call-1' });
  });

  it('… and makes it again when the server was restarted meanwhile: no part of the narration is left out', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.files.down = new ProviderError('s3', 'PUT a.mp3: HTTP 503', true, { status: 503 });
    await s.job();
    s.files.down = null;
    s.restart();
    expect(await s.job()).toMatchObject({ generated: 5, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 1, 2, 3, 4, 5]);
  });

  it('the connection to the database dropped as a part was to be asked for: the part waits, and is asked for once', async () => {
    const s = studio(new MeteredVoice(), 1);
    Object.assign(s.cut, { at: 3, when: 'before' });
    expect(downSaid(await s.job())).toEqual({
      said: 'Connection terminated unexpectedly',
      down: 'The database did not answer',
    });
    expect(statuses(s)).toEqual(['IN_REVIEW', 'IN_REVIEW', 'PENDING', 'PENDING', 'PENDING']);
    expect(s.takesOf(3)[0]!.error).toMatch(/^Not made yet: the database did not answer\. The next try of the job asks/);
    expect(await s.job()).toMatchObject({ generated: 3, failed: 0 });
    expect(bought(s.voice)).toEqual([1, 2, 3, 4, 5]);
    expect(s.takes.every((t) => t.generation === 1 && t.error === null)).toBe(true);
  });

  it('… or as its answer was written down, when it may be paid for: a new take is made in its place, and no part is left out', async () => {
    const s = studio(new MeteredVoice(), 1);
    Object.assign(s.cut, { at: 3, when: 'after' });
    expect(downSaid(await s.job()).down).toBe('The database did not answer');
    expect(statuses(s)).toEqual(['IN_REVIEW', 'IN_REVIEW', 'GENERATING', 'PENDING', 'PENDING']);
    expect(await s.job()).toMatchObject({ generated: 3, failed: 0 });
    expect(statuses(s)).toEqual(['IN_REVIEW', 'IN_REVIEW', 'FAILED,IN_REVIEW', 'IN_REVIEW', 'IN_REVIEW']);
  });

  it('a Retry that finds nothing to ask for does not pass for a finished narration when there is no audio at all', async () => {
    const s = studio(new MeteredVoice(), 1);
    for (const text of SENTENCES) s.voice.rejects.add(text);
    expect((await s.job() as Error).message).toMatch(/^No take could be generated \(5 failed\)/);
    const again = await s.job();
    expect(again).toBeInstanceOf(NonRetryableError);
    expect((again as Error).message).toMatch(/^This narration has no audio: every part of it failed before for a reason of its own/);
    expect(s.voice.asked).toBe(5);
  });
});

describe('storing paid audio again (KI-970)', () => {
  /** Stores one take while every write fails after `tookMs`; how many writes were sent. */
  const writes = async (err: Error, tookMs: number) => {
    let sent = 0;
    let clock = 0;
    const put = async () => {
      sent++;
      clock += tookMs;
      throw err;
    };
    const stored = storeAudio({ put }, 'a.mp3', new Uint8Array(1), { contentType: 'audio/mpeg' }, 0, () => clock);
    await expect(stored).rejects.toBe(err);
    return sent;
  };
  const away = new ProviderError('s3', 'PUT a.mp3: HTTP 503', true, { status: 503 });

  it('asks three times a storage that says at once it is busy, and once one that hangs or refuses', async () => {
    expect(await writes(away, 5_000)).toBe(3);
    // The storage has asked again for three minutes by itself: not nine.
    expect(await writes(away, 180_000)).toBe(1);
    expect(await writes(new ProviderError('s3', 'PUT a.mp3: HTTP 403', false, { status: 403 }), 100)).toBe(1);
  });
});

describe('what a Retry costs, said before it is pressed (KI-993)', () => {
  /** A price that makes one sentence of the script cost a few cents, so that rounding shows. */
  const USD_PER_CHARACTER = 0.00123;
  const priced = (voice: MeteredVoice, over: Partial<typeof voice.info> = {}): MeteredVoice => {
    const rate = { provider: 'mock', unit: 'CHARACTERS' as const, usdPerUnit: USD_PER_CHARACTER, source: 'test rate' };
    const rates = [rate];
    return Object.create(voice, { info: { value: { ...voice.info, mock: false, rates, ...over } } }) as MeteredVoice;
  };
  type Studio = ReturnType<typeof studio>;
  const allOf = (s: Studio): unknown => ({ runIds: s.runs.map((r) => r.id) });
  const project = (s: Studio, status = 'FAILED') => ({ id: s.run.projectId, status: status as never });
  const withJobs = (s: Studio, jobs: { id: string; input: unknown }[]) =>
    ({ ...s.db, job: { findMany: async () => jobs } }) as never;
  const asks = (s: Studio, input = allOf(s), status = 'FAILED', voice = priced(s.voice)) =>
    voiceRetries(
      { db: withJobs(s, [{ id: 'job-stopped', input }]), providers: { voice } },
      project(s, status),
    );
  /** The figure said before the Retry, and what the Retry then really bought, at the same price. */
  const retried = async (s: Studio, input?: Record<string, unknown>) => {
    const [said] = await asks(s, input);
    const before = s.voice.bought.length;
    s.voice.credits = Infinity;
    s.voice.downAfter = Infinity;
    await s.job(input);
    const sent = s.voice.bought.slice(before);
    return { said: said!, parts: sent.length, cost: sent.reduce((n, text) => n + text.length, 0) * USD_PER_CHARACTER };
  };

  it('is what the Retry buys, rounded up to a cent, whatever stopped the recording', async () => {
    const cases: [string, number, () => Promise<{ s: Studio; input?: Record<string, unknown> }>][] = [
      ['out of credits after two of five', 3, async () => {
        const s = studio(new MeteredVoice(), 1);
        s.voice.credits = 2;
        await s.job();
        return { s };
      }],
      ['the service away after one', 4, async () => {
        const s = studio(new MeteredVoice(), 1);
        s.voice.downAfter = 1;
        await s.job();
        return { s };
      }],
      ['a part refused for its own text, which is not asked for again', 1, async () => {
        const s = studio(new MeteredVoice(), 1);
        s.voice.rejects.add(SENTENCES[1]!);
        s.voice.credits = 3;
        await s.job();
        return { s };
      }],
      ['a part caught in the middle of its request', 5, async () => {
        const s = studio(new MeteredVoice(), 1);
        s.takesOf(1)[0]!.status = 'GENERATING';
        return { s };
      }],
      ['one chosen part of a finished recording, refused', 1, async () => {
        const s = studio(new MeteredVoice(), 1);
        await s.job();
        const input = { runIds: [s.run.id], generationIds: [s.retake(2).id] };
        s.voice.credits = 0;
        await s.job(input);
        return { s, input };
      }],
      ['a comparison stopped in its first run', 9, async () => {
        const s = studio(new MeteredVoice(), 1, ['A', 'B']);
        s.voice.credits = 1;
        await s.job();
        return { s };
      }],
      ['nothing left to ask for', 0, async () => {
        const s = studio(new MeteredVoice(), 1);
        await s.job();
        return { s };
      }],
    ];
    for (const [why, parts, stopped] of cases) {
      const { s, input } = await stopped();
      const r = await retried(s, input);
      expect(r.said, why).toMatchObject({ jobId: 'job-stopped', parts, mock: false });
      expect(r.parts, why).toBe(parts);
      expect(r.said.aboutUsd, why).toBeGreaterThanOrEqual(r.cost - 1e-9);
      expect(r.said.aboutUsd - r.cost, why).toBeLessThan(0.01);
    }
  });

  it('says no figure where none is sure, and nothing for a MOCK voice', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.credits = 2;
    await s.job();
    // A MOCK voice records for nothing.
    const free = { jobId: 'job-stopped', parts: 3, aboutUsd: 0, mock: true };
    expect(await asks(s, undefined, 'FAILED', s.voice)).toEqual([free]);
    // No price for the voice; a job with nothing to go by; a run that is gone; another voice provider now.
    expect(await asks(s, undefined, 'FAILED', priced(s.voice, { rates: [] }))).toEqual([]);
    expect(await asks(s, null)).toEqual([]);
    expect(await asks(s, { runIds: ['run-gone'] })).toEqual([]);
    expect(await asks(s, undefined, 'FAILED', priced(s.voice, { name: 'another' }))).toEqual([]);
    // Past its narration nothing is tried again; the script it was made from is no longer the approved one.
    expect(await asks(s, undefined, 'VOICE_COMPLETE')).toEqual([]);
    s.run.scriptId = 'script-0';
    expect(await asks(s)).toEqual([]);
  });

  it('reads only what the figure needs: never the timings of a take that is not asked for again', async () => {
    const s = studio(new MeteredVoice(), 1);
    s.voice.credits = 2;
    await s.job();
    const heavy = ['alignment', 'prepared', 'canonicalText', 'performanceText', 'qa'];
    const spies = [vi.spyOn(s.db.voiceChunk, 'findMany'), vi.spyOn(s.db.voiceGeneration, 'findMany')];
    expect((await asks(s))[0]).toMatchObject({ parts: 3 });
    const asked = spies.flatMap((spy) => spy.mock.calls.map((call) => call[0] as { where: Row; select?: Row }));
    // The open takes come as the stage itself reads them: they have no sound yet.
    const whole = asked.filter((q) => !q.select);
    expect(whole.map((q) => q.where.status)).toEqual([{ in: ['PENDING', 'GENERATING'] }]);
    for (const { select } of asked) expect(heavy.concat('current').filter((x) => select?.[x])).toEqual([]);
  });

  it('leaves out and logs a figure that cannot be worked out: the page and the other jobs do not fail for it', async () => {
    const s = studio(new MeteredVoice(), 1, ['A', 'B']);
    s.voice.credits = 0;
    await s.job();
    // The second run's own chunk cannot be read as text any more.
    s.chunks.find((c) => c.runId === s.runs[1]!.id)!.sourceText = null;
    const jobs = s.runs.map((r) => ({ id: `job-of-${r.id}`, input: { runIds: [r.id] } }));
    const warned: unknown[][] = [];
    const logger = { warn: (...said: unknown[]) => void warned.push(said) };
    const deps = { db: withJobs(s, jobs), providers: { voice: priced(s.voice) }, logger: logger as never };
    expect((await voiceRetries(deps, project(s))).map((r) => r.jobId)).toEqual(['job-of-run-1']);
    expect(warned).toHaveLength(1);
    expect(warned[0]![0]).toMatchObject({ projectId: s.run.projectId, jobId: 'job-of-run-2' });
    // With nobody to tell, the page is all the same.
    expect(await voiceRetries({ ...deps, logger: undefined }, project(s))).toHaveLength(1);
  });
});
