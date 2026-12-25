import { VOICE_ACCEPTANCE_EXPERIMENT, VoiceQaFinding, VoiceTakeConfig, type JobType } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type JobRunnerOptions, type Logger } from '@docengine/pipeline';
import {
  ALL_MOCK,
  MockStorageProvider,
  MockVoiceProvider,
  ProviderError,
  createProviders,
  type NarrationRequest,
  type NarrationResult,
  type ProviderSet,
  type PutOptions,
  type SignedUrlOptions,
  type StorageProvider,
  type StoredObject,
  type TransferOptions,
} from '@docengine/providers';
import type { Database } from '@docengine/database';
import { createScriptStage } from '@docengine/script';
import { FakeScriptAI } from '@docengine/script/testing';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { voiceGate } from './gate.ts';
import { headSentences, tailSentences } from './runs.ts';
import { VoiceService } from './service.ts';
import { createVoiceStage, type VoiceStageConfig } from './stage.ts';
import { sha256 } from './text.ts';

/**
 * The VOICE job's integrity against a real database, with the MOCK voice
 * and memory storage that fail on cue: what a take records and logs, storage
 * failures after a paid request, takes caught mid-request, shutdowns, stops
 * no take would get past, script approval, A/B variants and comparisons.
 * No API key, no network.
 */

const db = useTestDatabase();

/** Every line logged, with the logger's bindings (job id, attempt…). */
class CaptureLogger implements Logger {
  constructor(
    readonly lines: { msg: string; obj: Record<string, unknown> }[] = [],
    private readonly bindings: Record<string, unknown> = {},
  ) {}
  private add(obj: object, msg?: string) {
    this.lines.push({ msg: msg ?? '', obj: { ...this.bindings, ...obj } });
  }
  debug() {}
  info(obj: object, msg?: string) {
    this.add(obj, msg);
  }
  warn(obj: object, msg?: string) {
    this.add(obj, msg);
  }
  error(obj: object, msg?: string) {
    this.add(obj, msg);
  }
  child(bindings: Record<string, unknown>): Logger {
    return new CaptureLogger(this.lines, { ...this.bindings, ...bindings });
  }
  /** The logged objects with this message (loosely typed: they are checked field by field). */
  of(msg: string): any[] {
    return this.lines.filter((l) => l.msg === msg).map((l) => l.obj);
  }
}

/** The MOCK voice with failures on cue and a look at each call. */
class ScriptedVoice extends MockVoiceProvider {
  calls: NarrationRequest[] = [];
  failOn = new Map<number, ProviderError>();
  /** Milliseconds a call takes to answer, by call number. */
  delayOn = new Map<number, number>();
  /** Changes to what a call returns, by call number. */
  alterOn = new Map<number, Partial<NarrationResult>>();
  onCall: ((n: number) => void) | null = null;
  override async generateNarration(req: NarrationRequest): Promise<NarrationResult> {
    this.calls.push(req);
    const n = this.calls.length;
    this.onCall?.(n);
    const delay = this.delayOn.get(n);
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const failure = this.failOn.get(n);
    if (failure) throw failure;
    return { ...(await super.generateNarration(req)), ...this.alterOn.get(n) };
  }
}

/** Memory storage whose writes fail on cue. */
class FlakyStorage implements StorageProvider {
  private readonly inner = new MockStorageProvider();
  readonly info = this.inner.info;
  puts: string[] = [];
  failOn = new Map<number, ProviderError>();
  /** While set, nothing is answered. */
  down: ProviderError | null = null;
  /** What each write may be cut off by. */
  signals: (AbortSignal | undefined)[] = [];
  async put(key: string, body: Uint8Array | string, opts: PutOptions & TransferOptions): Promise<StoredObject> {
    this.puts.push(key);
    this.signals.push(opts.signal);
    const failure = this.down ?? this.failOn.get(this.puts.length);
    if (failure) throw failure;
    return this.inner.put(key, body, opts);
  }
  get(key: string) {
    return this.inner.get(key);
  }
  getRange(key: string, start: number, end: number) {
    return this.inner.getRange(key, start, end);
  }
  async head(key: string) {
    if (this.down) throw this.down;
    return this.inner.head(key);
  }
  delete(key: string) {
    return this.inner.delete(key);
  }
  list(prefix: string) {
    return this.inner.list(prefix);
  }
  getSignedUrl(key: string, opts?: SignedUrlOptions) {
    return this.inner.getSignedUrl(key, opts);
  }
}

/** The test database with one method of a model failing on cue (`times` times), as a dropped connection would. */
function failing(model: 'voiceRun' | 'voiceGeneration' | 'providerCall', method: string, when: (args: any) => boolean, times = Number.POSITIVE_INFINITY, said = `connection lost during ${model}.${method}`): Database {
  let left = times;
  const wrap = (target: object) =>
    new Proxy(target, {
      get(m, key) {
        const fn = Reflect.get(m, key) as unknown;
        if (typeof fn !== 'function') return fn;
        if (key !== method) return fn.bind(m);
        return (args: unknown) => {
          if (left <= 0 || !when(args)) return fn.call(m, args);
          left--;
          return Promise.reject(new Error(said));
        };
      },
    });
  return new Proxy(db, {
    get(t, key) {
      const v = Reflect.get(t, key) as unknown;
      if (key === model) return wrap(v as object);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

function setup(o: { voice?: ScriptedVoice; storage?: StorageProvider; stage?: Partial<VoiceStageConfig>; runnerDb?: Database } = {}) {
  const voice = o.voice ?? new ScriptedVoice();
  const ai = new FakeScriptAI();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, voice, ...(o.storage ? { storage: o.storage } : {}) };
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate() } });
  const log = new CaptureLogger();
  const newRunner = (extra: Partial<JobRunnerOptions> = {}) =>
    new JobRunner({
      db: o.runnerDb ?? db,
      queue: new PostgresJobQueue(db),
      projects,
      providers,
      logger: log,
      handlers: { ...createMockStageHandlers(), STORY_MINING: createStoryMiningStage(), STORY_ARCHITECTURE: createStoryArchitectureStage(), SCRIPT: createScriptStage(), VOICE: createVoiceStage({ concurrency: 1, storeRetryDelayMs: 0, ...o.stage }) },
      retryBaseDelayMs: 0,
      ...extra,
    });
  const service = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  return { ai, voice, providers, projects, log, newRunner, runner: newRunner(), service };
}
type Setup = ReturnType<typeof setup>;

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];
const AUDITION = { kind: 'AUDITION', seconds: 60 } as const;

async function run(s: Setup, projectId: string, type: JobType) {
  const job = await s.projects.enqueueJob(projectId, { type }, 'editor');
  await s.runner.drain();
  return db.job.findUniqueOrThrow({ where: { id: job.id } });
}

/** A project whose script v1 is approved (synthetic dossier, fake model). */
async function approvedScript(s: Setup): Promise<string> {
  const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  expect((await run(s, p.id, 'STORY_MINING')).status).toBe('SUCCEEDED');
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  expect((await run(s, p.id, 'STORY_ARCHITECTURE')).status).toBe('SUCCEEDED');
  await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await s.projects.generateScript(p.id, {}, 'editor');
  await s.runner.drain();
  await s.projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
  return p.id;
}

const runOf = (projectId: string, number: number) =>
  db.voiceRun.findUniqueOrThrow({
    where: { projectId_number: { projectId, number } },
    include: { script: { select: { version: true } }, chunks: { orderBy: { chunkIndex: 'asc' }, include: { current: { include: { providerCall: true } } } } },
  });
const takesOf = (chunkId: string) => db.voiceGeneration.findMany({ where: { chunkId }, orderBy: { generation: 'asc' } });
const latestAssembly = (runId: string) => db.voiceAssembly.findFirst({ where: { runId }, orderBy: { version: 'desc' } });
const voiceJob = (projectId: string) => db.job.findFirstOrThrow({ where: { projectId, type: 'VOICE' }, orderBy: { createdAt: 'desc' } });

describe('voice stage (MOCK voice, real database)', () => {
  it('makes each new take its chunk’s current take to review, ledgers what was sent, sends context as spoken, and logs the run', async () => {
    const s = setup({ stage: { concurrency: 2 } });
    const projectId = await approvedScript(s);
    // The fixture's narration has no figures: section 2 gets some, as the real script has.
    for (const b of await db.scriptBlock.findMany({ where: { script: { projectId, status: 'APPROVED' }, blockKey: { startsWith: '2.' } } })) {
      await db.scriptBlock.update({ where: { id: b.id }, data: { text: `${b.text} It cost 1,200 guilders in 1637.` } });
    }
    const { run: number } = await s.service.createRun(projectId, { scope: { kind: 'AUDITION', seconds: 300 } }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    const job = await voiceJob(projectId);
    expect(job.status).toBe('SUCCEEDED');

    for (const c of run.chunks) {
      const take = c.current!;
      expect(take).toMatchObject({ status: 'IN_REVIEW', generation: 1, variant: null, jobId: job.id });
      expect(take.performanceTextHash).toBe(sha256(take.performanceText!));
      expect(take.providerCall!.request).toMatchObject({
        runId: run.id,
        scriptId: run.scriptId,
        scriptVersion: run.script.version,
        sectionKey: c.sectionKey,
        blockKeys: c.blockKeys,
        chunkId: c.id,
        chunk: c.chunkIndex + 1,
        generationId: take.id,
        take: 1,
        variant: null,
        textHash: c.textHash,
        performanceTextHash: take.performanceTextHash,
        jobAttempt: 1,
        // What the take was made with: the version and its base.
        profile: { familyId: expect.any(String), family: 'House narrator', versionId: take.profileId, version: 1 },
        configuration: { base: 'RUN', override: null },
      });
      expect(take.providerCall!.response).toHaveProperty('dictionary', null);
    }

    // Neighbouring context is heard as spoken (figures in words), like the chunk itself: the written neighbours had figures.
    const neighbour = (c: (typeof run.chunks)[number], d: number) => run.chunks.find((x) => x.chunkIndex === c.chunkIndex + d && x.sectionKey === c.sectionKey);
    const written = run.chunks.flatMap((c) => [tailSentences(neighbour(c, -1)?.sourceText.replace(/\n/g, ' ') ?? '', 200), headSentences(neighbour(c, 1)?.sourceText.replace(/\n/g, ' ') ?? '', 120)]);
    expect(written.some((t) => !!t && /\d/.test(t))).toBe(true);
    const heard = s.voice.calls.flatMap((c) => [c.previousText, c.nextText]).filter((t): t is string => !!t);
    expect(heard).toHaveLength(written.filter((t) => !!t).length);
    expect(heard.filter((t) => /\d/.test(t))).toEqual([]);
    expect(heard.some((t) => t.includes('one thousand two hundred guilders in sixteen thirty-seven'))).toBe(true);

    // The log: a line per chunk and one for the run, from what is stored.
    const chunkLines = s.log.of('voice chunk').filter((l) => l.jobId === job.id);
    expect(chunkLines.map((l) => l.chunk)).toEqual(run.chunks.map((c) => c.chunkIndex + 1));
    const first = run.chunks[0]!;
    expect(chunkLines[0]).toMatchObject({
      runId: run.id,
      run: number,
      chunkId: first.id,
      sectionKey: first.sectionKey,
      blockKeys: first.blockKeys,
      words: first.words,
      characters: first.current!.characters,
      take: {
        id: first.current!.id,
        generation: 1,
        status: 'IN_REVIEW',
        current: true,
        strategy: 'RESTRAINED',
        configuration: { base: 'RUN', override: null, profile: 'House narrator v1', source: 'run configuration', differs: [], reconstructed: false },
        performanceText: first.current!.performanceText,
        durationMs: first.current!.durationMs,
        alignment: { source: 'MOCK', unmatchedWords: 0 },
        cost: { ledgerId: first.current!.providerCallId, status: 'SUCCEEDED', basis: 'MOCK', characters: first.current!.characters, reported: [], reestimated: false },
      },
    });
    expect(chunkLines[0].estimatedSec).toBeGreaterThan(0);
    expect(chunkLines[0].take.alignment.characters).toBeGreaterThan(0);
    expect(chunkLines[0].take.alignment.words).toBeGreaterThan(0);

    const [summary] = s.log.of('voice run summary').filter((l) => l.jobId === job.id);
    const durations = run.chunks.map((c) => c.current!.durationMs!);
    expect(summary).toMatchObject({
      runId: run.id,
      run: number,
      kind: 'AUDITION',
      experiment: null,
      script: { id: run.scriptId, version: 1 },
      strategy: 'RESTRAINED',
      chunking: { minWords: 20, maxWords: 30 },
      context: { previousChars: 200, nextChars: 120, stitch: false },
      profile: { familyId: expect.any(String), family: 'House narrator', versionId: run.chunks[0]!.current!.profileId, version: 1, name: 'House narrator' },
      configuration: { reconstructed: false, selection: { mode: 'DEFAULT', revision: 0 }, projectOverrides: {}, runOptions: {}, provenance: {}, overrides: 'none' },
      effective: { providerSettings: { stability: 0.5, similarity: 0.75, style: 0, speakerBoost: true, speed: 1 }, sent: { stability: 0.5, similarity: 0.75, style: 0, speakerBoost: true, speed: 1 }, ignored: [], numberStyle: 'UK', pronunciation: { rules: [] } },
      provider: 'mock',
      model: 'mock',
      voiceId: 'mock-narrator-deep',
      outputFormat: 'wav_22050',
      chunks: run.chunks.length,
      job: { takes: run.chunks.length, characters: run.chunks.reduce((n, c) => n + c.current!.characters!, 0) },
      costBases: ['MOCK'],
      withTimestamps: run.chunks.length,
      durations: { totalMs: durations.reduce((n, d) => n + d, 0), shortestMs: Math.min(...durations), longestMs: Math.max(...durations) },
      stopped: null,
    });
    const sent = run.chunks.reduce((n, c) => n + c.current!.characters!, 0);
    expect(summary).toMatchObject({ characters: sent, providerReported: [], costText: `sent ${String(sent).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} characters; provider reported none`, reestimated: false });
    expect(summary).not.toHaveProperty('reportedCharacters');
    expect(summary.takes).toEqual({ IN_REVIEW: run.chunks.length });
    expect(summary.qa.blocking).toMatchObject({ TAKE_UNREVIEWED: run.chunks.length });
    expect(summary.pronunciation.unresolved).toEqual(expect.any(Array));
    const assembly = await latestAssembly(run.id);
    expect(summary.assembly).toEqual({ id: assembly!.id, version: 1, status: assembly!.status, totalDurationMs: assembly!.totalDurationMs, complete: false });
    expect(job.result).toMatchObject({ kind: 'RUN', runs: [{ runId: run.id, run: number }], generated: run.chunks.length, failed: 0 });
  });

  it('stores paid audio again after a transient storage failure, inside the job', async () => {
    const storage = new FlakyStorage();
    storage.failOn.set(1, new ProviderError('s3', 'PUT projects/x.wav: HTTP 503 SlowDown: Please reduce your request rate', true, { status: 503 }));
    const s = setup({ storage });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    expect((await voiceJob(projectId)).status).toBe('SUCCEEDED');
    // One request per chunk; the first chunk's audio written twice (the same key), not bought twice.
    expect(s.voice.calls).toHaveLength(run.chunks.length);
    expect(storage.puts).toHaveLength(run.chunks.length + 1);
    expect(storage.puts[0]).toBe(storage.puts[1]);
    expect(run.chunks.every((c) => c.current?.status === 'IN_REVIEW')).toBe(true);
    // A stop of the job can cut a write off (KI-970: storageUntil says when).
    expect(storage.signals.every((s) => s instanceof AbortSignal && !s.aborted)).toBe(true);
  });

  it('buys nothing more while the storage is down: the job waits for it, and then makes the rest (KI-970)', async () => {
    const voice = new ScriptedVoice();
    const storage = new FlakyStorage();
    // The storage goes away while the second take is being made.
    voice.onCall = (n) => {
      if (n === 2) storage.down = new ProviderError('s3', 'PUT projects/x.wav: HTTP 503 SlowDown', true, { status: 503 });
    };
    const s = setup({ voice, storage });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const job = await voiceJob(projectId);
    // Three tries, and one take that waits to be stored: each later try looked before it bought.
    expect(job).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect(job.error).toMatch(/^Error: The file storage is not answering, so no more narration is bought until it does\. /);
    expect(voice.calls).toHaveLength(2);
    const waited = await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_RETRY_SCHEDULED' } });
    const said = waited.map((e) => (e.data as { serviceDown?: string }).serviceDown);
    expect(said).toEqual(Array(2).fill('The s3 service is having trouble (HTTP 503)'));
    let run = await runOf(projectId, number);
    const statuses = () => run.chunks.map((c) => c.current?.status ?? null);
    expect(statuses()).toEqual(['IN_REVIEW', ...Array(run.chunks.length - 1).fill(null)]);

    storage.down = null;
    await s.projects.retryJob(job.id, 'editor');
    await s.runner.drain();
    run = await runOf(projectId, number);
    // The audio paid for before is stored now: every part is there, and none was bought twice.
    expect(voice.calls).toHaveLength(run.chunks.length);
    expect(statuses()).toEqual(Array(run.chunks.length).fill('IN_REVIEW'));
  });

  it('waits for a voice service that is down, and never passes for done with parts missing (KI-970)', async () => {
    const voice = new ScriptedVoice();
    const down = () => new ProviderError('elevenlabs', '/v1/text-to-speech/x/with-timestamps: HTTP 503: down', true, { status: 503 });
    // It goes away after the first take, for the rest of this try and the whole of the next.
    for (const n of [2, 3, 4, 5]) voice.failOn.set(n, down());
    const s = setup({ voice });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const job = await voiceJob(projectId);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 3 });
    const waited = await db.projectEvent.findMany({ where: { jobId: job.id, type: 'JOB_RETRY_SCHEDULED' } });
    expect(waited.map((e) => (e.data as { serviceDown?: string }).serviceDown)).toEqual(Array(2).fill('The elevenlabs service is having trouble (HTTP 503)'));
    const run = await runOf(projectId, number);
    expect(run.chunks.every((c) => c.current?.status === 'IN_REVIEW')).toBe(true);
    expect((await db.voiceGeneration.findMany({ where: { runId: run.id } })).every((t) => t.generation === 1)).toBe(true);
    expect(voice.calls).toHaveLength(run.chunks.length + 4);
  });

  it('leaves no part out for a connection to the database that dropped as the part was to be asked for (KI-970)', async () => {
    let calls = 0;
    const third = (args: { data: { operation: string } }) => args.data.operation === 'generateNarration' && ++calls === 3;
    const s = setup({ runnerDb: failing('providerCall', 'create', third, 1, 'Connection terminated unexpectedly') });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    expect(await voiceJob(projectId)).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    const run = await runOf(projectId, number);
    expect(run.chunks.length).toBeGreaterThanOrEqual(3);
    expect(run.chunks.map((c) => c.current?.status)).toEqual(run.chunks.map(() => 'IN_REVIEW'));
    expect(s.voice.calls).toHaveLength(run.chunks.length);
  });

  it('goes on when a take was kept and only the answer to that was lost: it is kept once, in the same try (KI-970)', async () => {
    const voice = new ScriptedVoice();
    // The first transaction after a take's audio came back is the one that keeps it: saved, and its answer lost.
    let lose = false;
    voice.onCall = (n) => void (lose = n === 2);
    const runnerDb = new Proxy(db, {
      get(t, key) {
        const v = Reflect.get(t, key) as unknown;
        if (typeof v !== 'function') return v;
        if (key !== '$transaction') return v.bind(t);
        return async (...args: unknown[]) => {
          const done = (await v.apply(t, args)) as unknown;
          if (!lose) return done;
          lose = false;
          throw new Error('Connection terminated unexpectedly');
        };
      },
    });
    const s = setup({ voice, runnerDb });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const job = await voiceJob(projectId);
    expect(job.error).toBeNull();
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    const run = await runOf(projectId, number);
    expect(run.chunks.map((c) => c.current?.status)).toEqual(run.chunks.map(() => 'IN_REVIEW'));
    expect(voice.calls).toHaveLength(run.chunks.length);
    expect(await db.mediaAsset.count({ where: { projectId, kind: 'NARRATION_AUDIO' } })).toBe(run.chunks.length);
  });

  it('fails a take whose audio storage refuses (ledger kept), stops before paying for more, still reassembles, and a retry never sends it again', async () => {
    const storage = new FlakyStorage();
    storage.failOn.set(2, new ProviderError('s3', 'PUT projects/x.wav: HTTP 403 AccessDenied: Access Denied', false, { status: 403 }));
    const s = setup({ storage });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    let run = await runOf(projectId, number);
    expect(run.chunks.length).toBeGreaterThanOrEqual(3);
    const job = await voiceJob(projectId);
    expect(job.status).toBe('FAILED');
    expect(job.error).toMatch(/Voice run \d+ stopped: storage refused the audio \(HTTP 403\)/);
    expect(s.voice.calls).toHaveLength(2);

    const [, second, ...rest] = run.chunks;
    expect(run.chunks[0]!.current).toMatchObject({ status: 'IN_REVIEW' });
    const [lost] = await takesOf(second!.id);
    expect(lost).toMatchObject({ status: 'FAILED', audioAssetId: null });
    expect(second!.current).toBeNull();
    expect(lost!.error).toMatch(/^Storage failed: .*HTTP 403 AccessDenied/);
    expect(VoiceQaFinding.array().parse(lost!.qa)).toEqual([expect.objectContaining({ kind: 'STORAGE_FAILED', severity: 'BLOCKING', ref: `#2` })]);
    const ledger = await db.providerCall.findUniqueOrThrow({ where: { id: lost!.providerCallId! } });
    expect(ledger).toMatchObject({ status: 'SUCCEEDED', costBasis: 'MOCK' });
    for (const c of rest) expect((await takesOf(c.id)).map((t) => t.status)).toEqual(['PENDING']);
    // Rebuilt after the stop: the take made before it is heard.
    const assembly = await latestAssembly(run.id);
    expect((assembly!.entries as { generationId: string }[]).map((e) => e.generationId)).toEqual([run.chunks[0]!.current!.id]);
    expect(s.log.of('voice run summary').at(-1)).toMatchObject({ runId: run.id, stopped: expect.stringMatching(/storage refused the audio/) });

    // A retry generates what was never tried; the paid-for, lost take is not sent again.
    await s.projects.retryJob(job.id, 'editor');
    await s.runner.drain();
    run = await runOf(projectId, number);
    expect(s.voice.calls).toHaveLength(run.chunks.length);
    expect((await takesOf(second!.id)).map((t) => t.status)).toEqual(['FAILED']);
    expect(rest.every((c) => run.chunks.find((x) => x.id === c.id)!.current?.status === 'IN_REVIEW')).toBe(true);
  });

  it('closes a take whose audio came back but could not be kept, and stops: no retry of the job buys it again', async () => {
    const voice = new ScriptedVoice();
    // Call 2's audio is stored, then its take cannot be committed (a duration the database refuses): a fault after the paid request.
    voice.alterOn.set(2, { durationMs: 2 ** 31 });
    const storage = new FlakyStorage();
    const s = setup({ voice, storage });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    let run = await runOf(projectId, number);
    const job = await voiceJob(projectId);
    expect(job).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(job.error).toMatch(/Voice run \d+ stopped: take 1 of chunk 2 came back but could not be kept, and a retry would buy it again/);
    expect(s.voice.calls).toHaveLength(2);

    const [, second, ...rest] = run.chunks;
    const [lost] = await takesOf(second!.id);
    expect(lost).toMatchObject({ status: 'FAILED', audioAssetId: null });
    // The paid audio is where the error says: it can still be recovered by hand.
    expect(lost!.error!.startsWith(`Not kept after the audio came back (paid for; stored at ${storage.puts[1]}): `)).toBe(true);
    expect(await storage.head(storage.puts[1]!)).not.toBeNull();
    expect(await db.providerCall.findUniqueOrThrow({ where: { id: lost!.providerCallId! } })).toMatchObject({ status: 'SUCCEEDED' });
    for (const c of rest) expect((await takesOf(c.id)).map((t) => t.status)).toEqual(['PENDING']);
    expect(((await latestAssembly(run.id))!.entries as { generationId: string }[]).map((e) => e.generationId)).toEqual([run.chunks[0]!.current!.id]);

    await s.projects.retryJob(job.id, 'editor');
    await s.runner.drain();
    run = await runOf(projectId, number);
    expect(s.voice.calls).toHaveLength(run.chunks.length);
    expect((await takesOf(second!.id)).map((t) => t.status)).toEqual(['FAILED']);
    expect(rest.every((c) => run.chunks.find((x) => x.id === c.id)!.current?.status === 'IN_REVIEW')).toBe(true);
  });

  it('closes a take caught mid-request as FAILED and generates the chunk’s next generation in its place, never re-sending the same row', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    const target = run.chunks[1]!;
    const first = target.current!;

    // A regeneration whose take was caught mid-request by an attempt that did not finish.
    const { job } = await s.service.regenerate(run.id, { chunkIds: [target.id] }, 'editor');
    const [, caught] = await takesOf(target.id);
    await db.voiceGeneration.update({ where: { id: caught!.id }, data: { status: 'GENERATING', jobId: job.id } });
    const calls = s.voice.calls.length;
    await s.runner.drain();
    let takes = await takesOf(target.id);
    expect(takes.map((t) => [t.generation, t.status])).toEqual([
      [1, 'SUPERSEDED'],
      [2, 'FAILED'],
      [3, 'IN_REVIEW'],
    ]);
    expect(takes[1]!.error).toMatch(/^Interrupted mid-request/);
    expect(takes[2]).toMatchObject({ strategy: caught!.strategy, variant: caught!.variant, jobId: job.id });
    // The replacement is made with what the caught take was to be made with.
    expect(caught!.config).not.toBeNull();
    expect(takes[2]!.config).toEqual(caught!.config);
    expect(s.voice.calls.length).toBe(calls + 1);
    expect((await db.voiceChunk.findUniqueOrThrow({ where: { id: target.id } })).currentGenerationId).toBe(takes[2]!.id);

    // What the regeneration changed, against the run as it was.
    const regen = s.log.of('voice regeneration summary').at(-1);
    expect(regen).toMatchObject({
      runId: run.id,
      jobId: job.id,
      regenerated: 1,
      otherChunks: run.chunks.length - 1,
      unchangedOthers: run.chunks.length - 1,
      othersIntact: true,
      assembly: { before: { version: 1 }, after: { version: 2 } },
    });
    expect(regen.chunks).toEqual([
      expect.objectContaining({
        chunk: 2,
        previous: { takeId: first.id, generation: 1, durationMs: first.durationMs },
        takes: [expect.objectContaining({ generation: 2, status: 'FAILED', current: false }), expect.objectContaining({ generation: 3, status: 'IN_REVIEW', current: true, durationMs: takes[2]!.durationMs, alignment: expect.objectContaining({ source: 'MOCK' }) })],
      }),
    ]);

    // Interrupted again after the replacement was made: the job still finds it (a later generation of its chunk).
    const again = await s.service.regenerate(run.id, { chunkIds: [target.id] }, 'editor');
    const listed = (await takesOf(target.id)).at(-1)!;
    await db.voiceGeneration.update({ where: { id: listed.id }, data: { status: 'FAILED', jobId: again.job.id } });
    const replacement = await db.voiceGeneration.create({
      data: { chunkId: target.id, runId: run.id, projectId, generation: listed.generation + 1, status: 'PENDING', profileId: listed.profileId, provider: listed.provider, model: listed.model, voiceId: listed.voiceId, strategy: listed.strategy, canonicalText: listed.canonicalText, textHash: listed.textHash },
    });
    await s.runner.drain();
    takes = await takesOf(target.id);
    expect(takes.find((t) => t.id === replacement.id)).toMatchObject({ status: 'IN_REVIEW' });
    expect(takes.find((t) => t.id === listed.id)).toMatchObject({ status: 'FAILED' });
    expect(s.voice.calls.length).toBe(calls + 2);
  });

  it('hands a job interrupted by a shutdown back to the queue, untried takes pending, and replaces the take caught mid-request', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    const runner = s.newRunner({ pollIntervalMs: 5 });
    // The second request is cut off by the shutdown (as a real provider reports a cancelled request).
    s.voice.failOn.set(2, new ProviderError('elevenlabs', '/v1/text-to-speech/x/with-timestamps: cancelled', false));
    const stopped = new Promise<void>((resolve) => {
      s.voice.onCall = (n) => {
        if (n === 2) void runner.stop().then(resolve);
      };
    });
    runner.start();
    await stopped;

    let run = await runOf(projectId, number);
    const job = await voiceJob(projectId);
    expect(job).toMatchObject({ status: 'QUEUED', attempts: 0 });
    const [one, two, ...rest] = run.chunks;
    expect(one!.current).toMatchObject({ status: 'IN_REVIEW' });
    const [caught] = await takesOf(two!.id);
    expect(caught).toMatchObject({ status: 'GENERATING', jobId: job.id });
    expect(await db.providerCall.findUniqueOrThrow({ where: { id: caught!.providerCallId! } })).toMatchObject({ status: 'FAILED' });
    for (const c of rest) expect((await takesOf(c.id)).map((t) => t.status)).toEqual(['PENDING']);
    expect(((await latestAssembly(run.id))!.entries as unknown[]).length).toBe(1);
    expect(s.log.of('voice run summary').at(-1)).toMatchObject({ stopped: expect.stringMatching(/interrupted/) });

    s.voice.onCall = null;
    await s.newRunner().drain();
    run = await runOf(projectId, number);
    expect((await voiceJob(projectId)).status).toBe('SUCCEEDED');
    expect((await takesOf(two!.id)).map((t) => [t.generation, t.status])).toEqual([
      [1, 'FAILED'],
      [2, 'IN_REVIEW'],
    ]);
    expect(run.chunks.every((c) => c.current?.status === 'IN_REVIEW')).toBe(true);
    expect(s.voice.calls).toHaveLength(run.chunks.length + 1);
  });

  it('stops on an error no take would get past — by the provider’s status, not its wording — and still reassembles the takes made before', async () => {
    const voice = new ScriptedVoice();
    voice.failOn.set(2, new ProviderError('elevenlabs', '/v1/text-to-speech/x/with-timestamps: HTTP 422: text_too_long: too long', false, { status: 422 }));
    voice.failOn.set(4, new ProviderError('elevenlabs', 'invalid_api_key: Invalid API key', false, { status: 401 }));
    const s = setup({ voice });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    expect(run.chunks.length).toBeGreaterThanOrEqual(5);
    const job = await voiceJob(projectId);
    expect(job.status).toBe('FAILED');
    expect(job.error).toMatch(/Voice run \d+ stopped: the voice provider answered HTTP 401, which no other take would get past: \[elevenlabs\] invalid_api_key/);
    expect(s.voice.calls).toHaveLength(4);
    expect(run.chunks.map((c) => c.current?.status ?? null).slice(0, 4)).toEqual(['IN_REVIEW', null, 'IN_REVIEW', null]);
    expect((await takesOf(run.chunks[4]!.id)).map((t) => t.status)).toEqual(['PENDING']);
    const assembly = await latestAssembly(run.id);
    expect((assembly!.entries as { chunkIndex: number }[]).map((e) => e.chunkIndex)).toEqual([0, 2]);
  });

  it('lets a paid request already in flight finish (and keeps its take) before a stop ends the job', async () => {
    const voice = new ScriptedVoice();
    voice.delayOn.set(1, 500);
    voice.failOn.set(2, new ProviderError('elevenlabs', 'quota_exceeded: no credits left', false, { status: 402 }));
    const s = setup({ voice, stage: { concurrency: 2 } });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    // Out of credits is said in plain words, with the take that came back beside the refusal counted as kept (KI-913).
    expect((await voiceJob(projectId)).error).toMatch(/The voice account ran out of credits\. The 1 take already made is kept\. Add credits, then press Retry\./);
    expect(s.voice.calls).toHaveLength(2);
    const takes = await db.voiceGeneration.findMany({ where: { runId: run.id } });
    expect(takes.filter((t) => t.status === 'GENERATING')).toEqual([]);
    expect(takes.map((t) => t.status).sort()).toEqual(['FAILED', 'IN_REVIEW', ...Array<string>(run.chunks.length - 2).fill('PENDING')].sort());
    expect(((await latestAssembly(run.id))!.entries as unknown[]).length).toBe(1);
  });

  it('keeps a job whose takes are all committed when its log cannot be read back', async () => {
    // The run summary's read fails every time (the assembly's read of the run does not).
    const s = setup({ runnerDb: failing('voiceRun', 'findUniqueOrThrow', (args: { include?: { generations?: unknown } }) => !!args.include?.generations) });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    const job = await voiceJob(projectId);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 1 });
    expect(run.chunks.every((c) => c.current?.status === 'IN_REVIEW')).toBe(true);
    expect((await latestAssembly(run.id))!.version).toBe(1);
    expect(s.log.of('voice run not summarized')).toEqual([expect.objectContaining({ jobId: job.id, runId: run.id, err: expect.stringMatching(/connection lost/) })]);
    expect(s.log.of('voice run summary').filter((l) => l.jobId === job.id)).toEqual([]);
  });

  it('never loses an error raised beside a take: the job is retried and every take is accounted for', async () => {
    // Recording a take that the character ceiling stopped fails once.
    const ceiling = (args: { data?: { error?: unknown } }) => typeof args.data?.error === 'string' && args.data.error.includes('character ceiling');
    const s = setup({ stage: { maxCharacters: 1 }, runnerDb: failing('voiceGeneration', 'update', ceiling, 1) });
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    const job = await voiceJob(projectId);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    const takes = await db.voiceGeneration.findMany({ where: { runId: run.id } });
    expect(takes.filter((t) => t.status === 'PENDING' || t.status === 'GENERATING')).toEqual([]);
    // One take per attempt fits under a ceiling of one character; the others are recorded as stopped by it.
    expect(takes.filter((t) => t.status === 'IN_REVIEW')).toHaveLength(2);
    expect(takes.filter((t) => t.status === 'FAILED').every((t) => t.error!.includes('character ceiling'))).toBe(true);
  });

  it('refuses a job whose run is of a script version that is no longer the approved one', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await db.script.updateMany({ where: { projectId, status: 'APPROVED' }, data: { status: 'SUPERSEDED' } });
    await s.runner.drain();
    const job = await voiceJob(projectId);
    expect(job.status).toBe('FAILED');
    expect(job.error).toMatch(/no longer the approved one/);
    expect(s.voice.calls).toHaveLength(0);
  });

  it('keeps A/B variant takes beside the chunk’s current take, never making one current by itself', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    const target = run.chunks[0]!;
    const current = target.current!;
    const variant = (generation: number, label: string, strategy: 'PLAIN' | 'DIRECTED') =>
      db.voiceGeneration.create({
        data: { chunkId: target.id, runId: run.id, projectId, generation, status: 'PENDING', variant: label, profileId: current.profileId, provider: current.provider, model: current.model, voiceId: current.voiceId, strategy, canonicalText: current.canonicalText, textHash: current.textHash },
      });
    const a = await variant(2, 'A', 'PLAIN');
    const b = await variant(3, 'B', 'DIRECTED');
    const job = await s.projects.voiceJob(projectId, 'editor', 'A/B (test)', async () => ({ runIds: [run.id], generationIds: [a.id, b.id] }));
    await s.runner.drain();

    expect((await takesOf(target.id)).map((t) => [t.generation, t.status, t.variant])).toEqual([
      [1, 'IN_REVIEW', null],
      [2, 'GENERATED', 'A'],
      [3, 'GENERATED', 'B'],
    ]);
    expect((await db.voiceChunk.findUniqueOrThrow({ where: { id: target.id } })).currentGenerationId).toBe(current.id);
    expect((await latestAssembly(run.id))!.version).toBe(1);
    const regen = s.log.of('voice regeneration summary').find((l) => l.jobId === job.id);
    expect(regen).toMatchObject({ regenerated: 1, othersIntact: true, assembly: { before: { version: 1 }, after: { version: 1 } } });
    expect(regen.chunks[0].takes.map((t: { variant: string; current: boolean }) => [t.variant, t.current])).toEqual([
      ['A', false],
      ['B', false],
    ]);
    // Takes written without a configuration (as before saved profiles) are made, and logged, as the run's with their own strategy.
    expect(regen.chunks[0].takes.map((t: { configuration: unknown }) => t.configuration)).toEqual([
      { base: 'RUN', override: { strategy: 'PLAIN' }, profile: 'House narrator v1', source: 'temporary override', differs: ['performance: plain (run: restrained)'], reconstructed: true },
      { base: 'RUN', override: { strategy: 'DIRECTED' }, profile: 'House narrator v1', source: 'temporary override', differs: ['performance: directed (run: restrained)'], reconstructed: true },
    ]);
    expect(regen).toMatchObject({ configurations: { run: 2, production: 0, overridden: 2 }, profiles: ['House narrator v1'] });
  });

  it('names the production profile on a take made with it, in the progress line, the ledger and the regeneration summary', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    const { run: number } = await s.service.createRun(projectId, { scope: AUDITION }, 'editor');
    await s.runner.drain();
    const run = await runOf(projectId, number);
    const tulip = await s.service.createProfileFamily({ name: 'Tulip narrator', fields: { providerSettings: { stability: 0.4 } } }, 'editor');
    await s.service.setSelection(projectId, { familyId: tulip.familyId, revision: 0 }, 'editor');
    const target = run.chunks[2]!;
    const { job } = await s.service.regenerate(run.id, { chunkIds: [target.id], configuration: 'PRODUCTION', override: { strategy: 'PLAIN' } }, 'editor');
    await s.runner.drain();
    const [take] = (await takesOf(target.id)).slice(-1);
    expect(VoiceTakeConfig.parse(take!.config)).toMatchObject({ base: 'PRODUCTION', override: { strategy: 'PLAIN' }, profile: { versionId: tulip.versionId } });
    const progress = s.log.lines.filter((l) => l.obj.jobId === job.id && l.msg.startsWith(`Voice run ${number}: chunk 3 take 2`));
    expect(progress.map((l) => l.msg)).toEqual([expect.stringMatching(new RegExp(`^Voice run ${number}: chunk 3 take 2 \\(production profile Tulip narrator v1, temporary override: performance plain\\) — \\d+\\.\\d s, \\d+ characters$`))]);
    const ledger = await db.providerCall.findUniqueOrThrow({ where: { id: take!.providerCallId! } });
    expect(ledger.request).toMatchObject({ profile: { familyId: tulip.familyId, family: 'Tulip narrator', versionId: tulip.versionId, version: 1 }, configuration: { base: 'PRODUCTION', override: { strategy: 'PLAIN' } } });
    const regen = s.log.of('voice regeneration summary').find((l) => l.jobId === job.id);
    expect(regen).toMatchObject({ configurations: { run: 0, production: 1, overridden: 1 }, profiles: ['Tulip narrator v1'] });
    expect(regen.chunks[0].takes[0].configuration).toEqual({ base: 'PRODUCTION', override: { strategy: 'PLAIN' }, profile: 'Tulip narrator v1', source: 'temporary override', differs: ['performance: plain (run: restrained)', 'stability: 0.4 (run: 0.5)'], reconstructed: false });
    const chunkLine = s.log.of('voice chunk').filter((l) => l.jobId === job.id).find((l) => l.chunk === 3);
    expect(chunkLine.take.configuration).toMatchObject({ base: 'PRODUCTION', source: 'temporary override' });
  });

  it('runs each variant of the acceptance experiment with its own strategy, context and chunking, and logs the comparison', async () => {
    const s = setup();
    const projectId = await approvedScript(s);
    const { runs, job } = await s.service.createExperiment(projectId, { ...VOICE_ACCEPTANCE_EXPERIMENT, confirm: true }, 'editor');
    await s.runner.drain();
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('SUCCEEDED');
    const byLabel = new Map<string, Awaited<ReturnType<typeof runOf>>>();
    for (const n of runs) {
      const r = await runOf(projectId, n);
      byLabel.set(r.variant!, r);
    }
    expect([...byLabel.keys()]).toEqual(VOICE_ACCEPTANCE_EXPERIMENT.variants.map((v) => v.label));
    for (const v of VOICE_ACCEPTANCE_EXPERIMENT.variants) {
      const r = byLabel.get(v.label)!;
      expect(r.chunks.every((c) => c.current?.strategy === v.strategy && (c.current.prepared as { strategy: string }).strategy === v.strategy)).toBe(true);
      const sent = r.chunks.map((c) => (c.current!.providerCall!.request as { context: { previous: number; next: number } }).context);
      if (v.context.previousChars === 0) expect(sent.every((x) => x.previous === 0 && x.next === 0)).toBe(true);
      else expect(sent.some((x) => x.previous > 0)).toBe(true);
    }
    const chunks = (label: string) => byLabel.get(label)!.chunks.length;
    expect(chunks('F 5–8 s chunks')).toBeGreaterThan(chunks('G 12–20 s chunks'));
    expect(chunks('F 5–8 s chunks')).toBeGreaterThanOrEqual(chunks('B restrained'));
    expect(chunks('B restrained')).toBeGreaterThanOrEqual(chunks('G 12–20 s chunks'));

    const lines = s.log.of('voice run summary').filter((l) => l.jobId === job.id);
    expect(lines.map((l) => l.variant)).toEqual([...byLabel.keys()]);
    expect(lines.every((l) => l.experiment === VOICE_ACCEPTANCE_EXPERIMENT.name)).toBe(true);
    const [comparison] = s.log.of('voice experiment comparison').filter((l) => l.jobId === job.id);
    expect(comparison.rows.map((r: { variant: string; profile: string; strategy: string; context: string; chunking: string; overrides: string }) => [r.variant, r.profile, r.strategy, r.context, r.chunking, r.overrides])).toEqual([
      ['A plain', 'House narrator v1', 'PLAIN', 'previous 200 / next 120 chars', '20–30 words', 'none'],
      ['B restrained', 'House narrator v1', 'RESTRAINED', 'previous 200 / next 120 chars', '20–30 words', 'none'],
      ['C expressive', 'House narrator v1', 'EXPRESSIVE', 'previous 200 / next 120 chars', '20–30 words', 'none'],
      ['D over-directed', 'House narrator v1', 'DIRECTED', 'previous 200 / next 120 chars', '20–30 words', 'none'],
      ['E no context', 'House narrator v1', 'RESTRAINED', 'none', '20–30 words', 'none'],
      ['F 5–8 s chunks', 'House narrator v1', 'RESTRAINED', 'previous 200 / next 120 chars', '13–20 words', 'none'],
      ['G 12–20 s chunks', 'House narrator v1', 'RESTRAINED', 'previous 200 / next 120 chars', '30–50 words', 'none'],
    ]);
    expect(comparison.table[2]).toMatch(/^C expressive \| House narrator v1 \| EXPRESSIVE \| context previous 200 \/ next 120 chars \| 20–30 words \| \d+ chunks \| /);
    // Each run line names its version and what the variant set over it.
    expect(lines.map((l) => [l.profile.name, l.configuration.selection.mode, l.configuration.overrides])[2]).toEqual(['House narrator', 'DEFAULT', 'performance expressive, chunk size 20–30 words, context previous 200 / next 120 chars']);
    expect(comparison.rows.every((r: { totalMs: number; characters: number }) => r.totalMs > 0 && r.characters > 0)).toBe(true);
    expect(comparison.table).toHaveLength(7);
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).result).toMatchObject({ kind: 'EXPERIMENT' });
  });
});
