import { createHash, randomUUID } from 'node:crypto';
import { DirectorMark, type VoiceQaFinding, type VoiceTakeConfig } from '@docengine/core';
import type { Prisma, Tx, VoiceChunk, VoiceGeneration, VoiceGenerationStatus, VoiceRun } from '@docengine/database';
import {
  NonRetryableError,
  partSaved,
  transactionMayPass,
  writeAgain,
  type StageContext,
  type StageHandler,
} from '@docengine/pipeline';
import {
  ProviderError,
  buildAssetKey,
  outOfCredit,
  storageUntil,
  type NarrationResult,
  type PutOptions,
  type StorageProvider,
} from '@docengine/providers';
import { z } from 'zod';
import { alignTake } from './alignment.ts';
import { describeOverrides, profileLabel, runConfig, takeConfig, takeSource, type ProfileRow } from './config.ts';
import { prepareTake, type TakeBlock } from './prepare.ts';
import { rulesFor } from './pronunciation.ts';
import { takeQa } from './qa.ts';
import { headSentences, lexicon, readPerformance, readSpans, rebuildAssembly, seedFor, tailSentences } from './runs.ts';
import { approvedScript, loadScriptForVoice, type VoiceScript } from './script.ts';
import { toSpoken } from './spoken.ts';
import { comparisonRow, comparisonText, snapshotRun, summarizeRegeneration, summarizeRun, type RunLine, type RunSnapshot } from './summary.ts';
import { sentenceSpans, sha256 } from './text.ts';

/**
 * The VOICE job: generates the pending takes of one or more voice runs, one
 * small chunk per request. For each take, with the configuration it records
 * (the run's, the production profile, or a temporary override): the
 * derived text is prepared and checked (nothing failing a check is sent),
 * the provider is called through
 * the ledger, the audio is stored, its timestamps are mapped to the script's
 * words, the take is checked, and it becomes its chunk's current take, to
 * review (the one before is superseded, never deleted; an A/B variant take
 * is kept beside it instead). Then each run's assembly is rebuilt on the
 * measured clock — also when the run stopped — and the job is logged.
 */

export interface VoiceStageConfig {
  /** Hard ceiling on the characters one job may send. */
  maxCharacters: number;
  /** Takes generated at the same time (1 when stitching). */
  concurrency: number;
  /** Wait before storing a take's audio again after a transient failure (times the attempt). */
  storeRetryDelayMs: number;
}

export const DEFAULT_VOICE_CONFIG: VoiceStageConfig = { maxCharacters: 40_000, concurrency: 2, storeRetryDelayMs: 1_000 };

export const VoiceJobInput = z.object({ runIds: z.array(z.string()).min(1), generationIds: z.array(z.string()).optional() });
export type VoiceJobInput = z.infer<typeof VoiceJobInput>;

/** Request stitching only reaches back this far (ElevenLabs: two hours). */
const STITCH_WINDOW_MS = 2 * 60 * 60 * 1000;

/** Attempts at storing a take's audio: it is paid for, so a transient failure is retried here, not by re-running the job (which would buy it again). */
const STORE_ATTEMPTS = 3;
/**
 * … and no new one starts once this long has gone by (KI-970). The storage sends a request again by itself, for up to
 * three minutes when it gets no answer: with that repeated here, one take could hold its job for nine. A storage that
 * answers with an error has given up within seconds, and paid audio is worth asking again for.
 */
const STORE_AGAIN_WITHIN_MS = 60_000;

/**
 * Audio that was paid for and could not be stored, by take (KI-970): the job's next try stores it, and buys nothing.
 * Only this server has it, and the last few of it: after a restart such a take is made again, as one whose request a
 * restart cut short is (replaceInterrupted).
 */
type Unstored = Map<string, { result: NarrationResult; performanceTextHash: string }>;
const MOST_UNSTORED = 8;

/**
 * After so many takes in a row that the voice service did not answer for, no more are asked for in this try of the job
 * (KI-970): it is down. One take alone is not: the others are made first, and it is asked for again in the next try.
 */
const SILENT_TAKES = 2;

/** HTTP statuses no other request would get past: a rejected key, no credits, no access, an unknown voice, model or bucket. */
const FATAL_STATUS = new Set([401, 402, 403, 404]);

/**
 * How the error of a take the voice account itself refused opens: its key (HTTP 401) or its credits. Nothing was made
 * or billed for such a take, so a retry of its job asks for it again (reopenRefused, KI-913, KI-914).
 */
export const ACCOUNT_REFUSAL = 'Not made: the voice account refused it';
/**
 * How the error of a take the provider refused for another reason no other take would get past opens (KI-913: no
 * access, HTTP 403; a voice or a model it cannot find, HTTP 404). It is not the account's refusal and is not called
 * one. Nothing was made or billed for it either, so a retry asks for it again once that is put right.
 */
export const PROVIDER_REFUSAL = 'Not made: the voice provider refused it';
/** A take refused before any audio was made (either mark above): the only failed takes a retry asks for again. */
const refusedUnmade = (g: Pick<VoiceGeneration, 'status' | 'error'>) => g.status === 'FAILED' && !!g.error && (g.error.startsWith(ACCOUNT_REFUSAL) || g.error.startsWith(PROVIDER_REFUSAL));

/**
 * What a refusal no other take would get past tells the owner (KI-913): what is wrong and what to do, by its status.
 * A refused key keeps the sentence it always had.
 */
function refusalStop(status: number | undefined, said: string): string {
  if (status === 404) return `the voice provider cannot find the voice or the model this narration uses (HTTP 404). Check that the voice is still in the voice account, then press Retry; or choose another voice and start the narration again. It said: ${said}`;
  if (status === 403) return `the voice provider does not allow this narration with the account's key or plan (HTTP 403). Check the key and the plan, then press Retry. It said: ${said}`;
  return `the voice provider answered HTTP ${status}, which no other take would get past: ${said}`;
}

/** What a run that stopped for want of credits says: what is kept and what to do, in plain words (KI-913). */
export function creditStop(kept: number): string {
  const takes = kept === 0 ? 'No take was made yet.' : kept === 1 ? 'The 1 take already made is kept.' : `The ${kept} takes already made are kept.`;
  return `The voice account ran out of credits. ${takes} Add credits, then press Retry.`;
}

/** A current take of these is superseded by a newer one. */
const SUPERSEDABLE = new Set<VoiceGenerationStatus>(['IN_REVIEW', 'GENERATED', 'APPROVED']);

type ChunkWithTakes = VoiceChunk & { current: VoiceGeneration | null };
type RunRow = VoiceRun & { profile: ProfileRow };
/** A take to generate, with what it is made with (stored on it, or its run's for a take made before saved profiles). */
type Take = VoiceGeneration & { chunk: ChunkWithTakes; run: RunRow; made: VoiceTakeConfig };
/** As much of a take as what it sends depends on (preparedTake). */
type TakeSent = Pick<VoiceGeneration, 'directions' | 'textHash' | 'generation'> & {
  chunk: Pick<VoiceChunk, 'sourceText' | 'spans' | 'performance'>;
  made: VoiceTakeConfig;
};

interface Tally {
  generated: number;
  failed: number;
  characters: number;
}

/** A regeneration (chosen takes), a comparison (runs of one experiment) or a run. */
type JobKind = 'REGENERATION' | 'EXPERIMENT' | 'RUN';

/** What a try of the job goes by: its settings, and the paid audio an earlier try could not store. */
type Setup = VoiceStageConfig & { unstored: Unstored };

/** The voice account has no credits left: every worker stops, and the run then says what is kept (creditStop). */
class OutOfCredits extends NonRetryableError {}

/** The voice service did not answer for a take, and made nothing: the take waits (KI-970); `cause`: what it said. */
class VoiceAway extends Error {}

/** The job was interrupted (a shutdown): the runner hands it back to the queue. */
class Interrupted extends Error {
  constructor() {
    super('Voice job interrupted: untried takes stay pending, and a take caught mid-request is replaced on the next attempt');
    this.name = 'Interrupted';
  }
}

export function createVoiceStage(config: Partial<VoiceStageConfig> = {}): StageHandler {
  const cfg: Setup = { ...DEFAULT_VOICE_CONFIG, ...config, unstored: new Map() };
  return {
    type: 'VOICE',
    mock: false,
    async run(given) {
      // KI-970: a stop of the job cuts a take's audio being stored off too, a moment later than the rest (it is paid
      // for): held for longer, the server is closed with the job unfinished.
      const cutOff = storageUntil(given.providers.storage, given.signal);
      const ctx = { ...given, providers: { ...given.providers, storage: cutOff } };
      const input = VoiceJobInput.safeParse(ctx.job.input);
      if (!input.success) throw new NonRetryableError(`Invalid voice job input: ${input.error.message}`);
      const { voice, storage } = ctx.providers;
      if (!voice.info.mock && storage.info.mock) {
        throw new NonRetryableError('Real narration needs durable storage: the configured storage is in memory (STORAGE_PROVIDER=mock) and would lose paid audio on restart. Set STORAGE_PROVIDER=s3 with a bucket.');
      }
      // Narration made on a plan whose audio may not go in a public video would have to be made again, paid twice (KI-867).
      await requireCommercialLicence(ctx);
      const runs = await ctx.db.voiceRun.findMany({ where: { id: { in: input.data.runIds }, projectId: ctx.project.id }, include: { profile: { include: { family: true } } }, orderBy: { number: 'asc' } });
      if (runs.length !== input.data.runIds.length) throw new NonRetryableError('A voice run of this job no longer exists');
      // Narration is made from the approved script only: a job queued or retried after another version was approved stops here.
      const approved = await approvedScript(ctx.db, ctx.project.id);
      for (const run of runs) {
        if (run.profile.provider !== voice.info.name) throw new NonRetryableError(`Voice run ${run.number} uses a ${run.profile.provider} profile; the configured voice provider is ${voice.info.name}`);
        if (!approved || approved.id !== run.scriptId) throw new NonRetryableError(`Voice run ${run.number} was made from a script version that is no longer the approved one: start a new run (stale audio is never reused)`);
      }
      const kind: JobKind = input.data.generationIds ? 'REGENERATION' : runs.length > 1 && runs.every((r) => r.experiment) ? 'EXPERIMENT' : 'RUN';
      const tally: Tally = { generated: 0, failed: 0, characters: 0 };
      const lines: RunLine[] = [];
      let stopped: unknown = null;
      for (const run of runs) {
        const script = await loadScriptForVoice(ctx.db, run.scriptId);
        if (!script) throw new NonRetryableError(`The script of voice run ${run.number} no longer exists`);
        const before = kind === 'REGENERATION' ? await snapshotRun(ctx.db, run.id) : null;
        try {
          await generateRun(ctx, run, script, input.data.generationIds ?? null, cfg, tally);
        } catch (err) {
          stopped = err;
        }
        // Whatever happened, the assembly is rebuilt from the current takes (those made before a stop are kept) and the run is logged.
        try {
          await rebuildAssembly(ctx.db, run.id, script, 'system');
        } catch (err) {
          if (!stopped) throw err;
          ctx.logger.error({ runId: run.id, err: reason(err) }, 'voice run not reassembled after it stopped');
        }
        // The log reads the run back; a failure there never fails a job whose takes are kept (a retry would only fail again).
        try {
          lines.push(await logRun(ctx, run.id, before, stopped));
        } catch (err) {
          ctx.logger.error({ runId: run.id, err: reason(err) }, 'voice run not summarized');
        }
        if (stopped) break;
      }
      if (kind === 'EXPERIMENT') {
        const rows = lines.map(comparisonRow);
        ctx.logger.info({ experiment: runs[0]!.experiment, variants: runs.length, rows, table: rows.map(comparisonText), stopped: stopped ? reason(stopped) : null }, 'voice experiment comparison');
      }
      if (stopped) throw stopped;
      if (tally.generated === 0 && tally.failed > 0) throw new NonRetryableError(`No take could be generated (${tally.failed} failed): see each take's error`);
      // KI-970: nor is a narration without one take finished because its Retry had nothing left to ask for.
      if (kind === 'RUN' && tally.generated === 0 && (await takesKept(ctx, input.data.runIds)) === 0) {
        throw new NonRetryableError(
          'This narration has no audio: every part of it failed before for a reason of its own, and is not asked for ' +
            "again by itself. See each take's error on the Voice page, then record those parts again, or start the " +
            'narration again.',
        );
      }
      return { kind, runs: lines, generated: tally.generated, failed: tally.failed, characters: tally.characters, mock: voice.info.mock };
    },
  };
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Whether the storage is down for now, and not that it refuses (KI-970). */
const storageAway = (err: unknown) => err instanceof ProviderError && err.retryable;

/** After the job's last try nothing goes on by itself. (A job without a count of its tries is a test's.) */
const thenRetry = ({ job }: Pick<StageContext, 'job'>) =>
  job.attempts >= job.maxAttempts ? ' Press Retry when it works again.' : '';

/** Ends this try of the job; its cause tells the runner that a service is down: the next try waits for it (KI-970). */
const storageDown = (ctx: StageContext, err: unknown) =>
  new Error(
    'The file storage is not answering, so no more narration is bought until it does. ' +
      `The takes already stored are kept.${thenRetry(ctx)} It said: ${reason(err)}`,
    { cause: err },
  );

/** The same for the voice service. */
const voiceDown = (ctx: StageContext, err: unknown) =>
  new Error(
    'The voice service is not answering. The takes already made are kept, and only the missing ones are asked for ' +
      `again.${thenRetry(ctx)} It said: ${reason(err)}`,
    { cause: err },
  );

/** Whether the voice service did not answer for a take, and nothing was made or billed that anyone knows of. */
const voiceAway = (err: unknown): err is ProviderError => err instanceof ProviderError && err.retryable && !err.meta;

/**
 * What becomes of a take that waits (KI-970). Shown with the take on the Voice page long after it was written, also
 * once the job's tries are used up and nothing goes on by itself any more: so it says both.
 */
const waitsFor = (does: string) => `The next try of the job ${does}; if the job has stopped, press Retry.`;

/** How many takes with audio these runs have. */
const takesKept = (ctx: StageContext, runIds: string[]): Promise<number> =>
  ctx.db.voiceGeneration.count({ where: { runId: { in: runIds }, audioAssetId: { not: null } } });

/**
 * Stops the job before anything is sent when the voice account's plan does not allow its audio in a public video
 * (ElevenLabs' Free plan: KI-633, KI-867): narration made on it would be made again on a paid plan. A plan that could
 * not be told goes on (the request itself then says what is wrong); a mock voice is never checked.
 */
async function requireCommercialLicence(ctx: StageContext): Promise<void> {
  const { voice } = ctx.providers;
  if (voice.info.mock || !voice.licence) return;
  const licence = await voice.licence();
  if (licence.commercial === false) {
    throw new NonRetryableError(`No narration was made: the voice account is on a plan whose audio may not be used in a public video (${licence.detail}). Move the account to a paid plan, then start the narration again; nothing was spent.`);
  }
  if (licence.commercial === null) ctx.logger.warn({ detail: licence.detail }, 'voice plan not confirmed; narration goes on');
}

/** The run's lines (each chunk, the run, and what a regeneration changed) on the job's logger. */
async function logRun(ctx: StageContext, runId: string, before: RunSnapshot | null, stopped: unknown): Promise<RunLine> {
  const { run, chunks } = await summarizeRun(ctx.db, ctx.providers.voice, runId, ctx.job.id, stopped ? reason(stopped) : null);
  for (const c of chunks) ctx.logger.info(c, 'voice chunk');
  ctx.logger.info(run, 'voice run summary');
  if (before) ctx.logger.info(await summarizeRegeneration(ctx.db, ctx.providers.voice, before, ctx.job.id), 'voice regeneration summary');
  return run;
}

/** Whether a take's configuration stitches requests (its context asks for it and its model can). */
const stitches = (ctx: StageContext, t: Take) => t.made.effective.context.stitch && ctx.providers.voice.capabilities(t.made.effective.model).stitching;

async function generateRun(ctx: StageContext, run: RunRow, script: VoiceScript, only: readonly string[] | null, cfg: Setup, tally: Tally): Promise<void> {
  const { voice } = ctx.providers;
  // The takes a regeneration was asked for, by chunk (null: a run or a comparison, which make every pending take).
  const asked = only ? await askedFor(ctx, run.id, only) : null;
  // A retry asks again for the takes that were refused before any audio was made: one Retry then finishes the job,
  // whether it narrates a run (KI-914), one variant of a comparison or chosen chunks again (KI-913).
  await reopenRefused(ctx, run.id, asked);
  const chunks = await ctx.db.voiceChunk.findMany({ where: { runId: run.id }, orderBy: { chunkIndex: 'asc' }, include: { current: true } });
  const open = await openTakes(ctx, run.id, asked);
  const config = runConfig(run, voice);
  const takes: Take[] = [];
  for (const g of open) {
    const take = g.status === 'GENERATING' ? await replaceInterrupted(ctx, g) : g;
    takes.push({ ...take, chunk: chunks.find((c) => c.id === take.chunkId)!, run, made: takeConfig(take, config) });
  }
  takes.sort((a, b) => a.chunk.chunkIndex - b.chunk.chunkIndex);
  if (!takes.length) return;
  for (const t of takes) {
    if (t.made.effective.provider !== voice.info.name) throw new NonRetryableError(`Voice run ${run.number}: take ${t.generation} of chunk ${t.chunk.chunkIndex + 1} is made with a ${t.made.effective.provider} profile; the configured voice provider is ${voice.info.name}`);
  }
  // KI-970: nothing is bought that could not be kept. A look costs nothing; without it each try of the job paid for
  // one take more while the storage was down. (A refusal is not told by a look: the first take's audio tells it.)
  await ctx.providers.storage.head(`projects/${run.projectId}/narration`).catch((err: unknown) => {
    if (storageAway(err)) throw storageDown(ctx, err);
  });
  // One worker when any take stitches: each then follows the one before it.
  const stitching = takes.some((t) => stitches(ctx, t));
  const words = await lexicon(ctx.db, run.projectId, config.effective.language);
  const models = [...new Set(takes.map((t) => `${t.made.effective.provider} ${t.made.effective.model}`))].join(', ');
  await ctx.progress(`Voice run ${run.number}: generating ${takes.length} take(s) with ${models}${voice.info.mock ? ' (MOCK)' : ''}`, { run: run.number, takes: takes.length });

  let next = 0;
  // The first error stops every worker: a fatal one, an unexpected one, or the job being interrupted.
  let halt: unknown = null;
  // The takes the voice service did not answer for: how many in a row, and what it said last.
  let silent = 0;
  let away: unknown = null;
  const worker = async () => {
    while (!halt && next < takes.length) {
      if (ctx.signal.aborted) {
        halt = new Interrupted();
        break;
      }
      const take = takes[next++]!;
      try {
        if (tally.characters >= cfg.maxCharacters) {
          await ctx.db.voiceGeneration.update({ where: { id: take.id }, data: { status: 'FAILED', jobId: ctx.job.id, error: `Not generated: the job's character ceiling (VOICE_MAX_CHARACTERS=${cfg.maxCharacters}) was reached`, completedAt: new Date() } });
          tally.failed++;
          continue;
        }
        await generateTake(ctx, take, chunks, script, words, cfg, tally);
        silent = 0;
      } catch (err) {
        if (err instanceof VoiceAway) {
          away = err.cause;
          if (++silent < SILENT_TAKES) continue;
        }
        halt ??= err;
      }
    }
  };
  await Promise.allSettled(Array.from({ length: stitching ? 1 : Math.max(1, cfg.concurrency) }, worker));
  if (ctx.signal.aborted) throw halt instanceof Interrupted ? halt : new Interrupted();
  // Counted once every worker has stopped: a request in flight beside the refusal may still have come back (KI-913).
  if (halt instanceof OutOfCredits) throw new NonRetryableError(creditStop(await takesKept(ctx, [run.id])));
  if (halt instanceof NonRetryableError) throw new NonRetryableError(`Voice run ${run.number} stopped: ${halt.message}`);
  if (halt && !(halt instanceof VoiceAway)) throw halt;
  if (away) throw voiceDown(ctx, away);
}

/**
 * The chunks of the takes a regeneration was asked for, each with the earliest generation asked for: those takes and
 * every later take of the same chunk (one that replaced an interrupted or a refused one) are the job's.
 */
async function askedFor(
  ctx: Pick<StageContext, 'db'>,
  runId: string,
  only: readonly string[],
): Promise<Map<string, number>> {
  const chosen = await ctx.db.voiceGeneration.findMany({ where: { runId, id: { in: [...only] } }, select: { chunkId: true, generation: true } });
  const floor = new Map<string, number>();
  for (const g of chosen) floor.set(g.chunkId, Math.min(floor.get(g.chunkId) ?? g.generation, g.generation));
  return floor;
}

/**
 * The takes a job generates: every pending take of the run, or the chosen
 * ones (`asked`) — and, for those, a take that replaced one of them after an
 * interruption or a refusal (a later generation of the same chunk). A take still
 * GENERATING was caught mid-request by an attempt that did not finish.
 */
async function openTakes(ctx: Pick<StageContext, 'db'>, runId: string, asked: ReadonlyMap<string, number> | null): Promise<(VoiceGeneration & { profile: ProfileRow })[]> {
  const open = await ctx.db.voiceGeneration.findMany({
    where: { runId, status: { in: ['PENDING', 'GENERATING'] }, ...(asked ? { chunkId: { in: [...asked.keys()] } } : {}) },
    orderBy: [{ createdAt: 'asc' }],
    include: { profile: { include: { family: true } } },
  });
  return asked ? open.filter((g) => g.generation >= asked.get(g.chunkId)!) : open;
}

/**
 * A take left GENERATING by an attempt that did not finish: its request may
 * have reached the provider (and been billed), so it is never sent again on
 * the same row. It is closed as FAILED and the chunk's next generation, with
 * the same configuration, strategy, directions, note and variant, takes its
 * place.
 */
async function replaceInterrupted(ctx: StageContext, g: VoiceGeneration): Promise<VoiceGeneration & { profile: ProfileRow }> {
  return ctx.db.$transaction(async (tx) => {
    await tx.voiceGeneration.update({
      where: { id: g.id },
      data: { status: 'FAILED', error: 'Interrupted mid-request: the voice provider may have received (and billed) it — see the ledger. A new take replaces it.', completedAt: new Date() },
    });
    return nextTake(tx, g);
  });
}

/** The chunk's next generation, pending, to be made as `g` was: its configuration, directions, note and variant. */
async function nextTake(tx: Tx, g: VoiceGeneration): Promise<VoiceGeneration & { profile: ProfileRow }> {
  const last = await tx.voiceGeneration.findFirstOrThrow({ where: { chunkId: g.chunkId }, orderBy: { generation: 'desc' }, select: { generation: true } });
  return tx.voiceGeneration.create({
    data: {
      chunkId: g.chunkId,
      runId: g.runId,
      projectId: g.projectId,
      generation: last.generation + 1,
      status: 'PENDING',
      profileId: g.profileId,
      provider: g.provider,
      model: g.model,
      voiceId: g.voiceId,
      strategy: g.strategy,
      ...(g.config !== null ? { config: g.config as Prisma.InputJsonValue } : {}),
      variant: g.variant,
      canonicalText: g.canonicalText,
      textHash: g.textHash,
      ...(g.directions !== null ? { directions: g.directions as Prisma.InputJsonValue } : {}),
      note: g.note,
      createdBy: g.createdBy,
    },
    include: { profile: { include: { family: true } } },
  });
}

/**
 * What a retry asks for again (KI-913, KI-914): a take that was refused before any audio was made (refusedUnmade: the
 * account's key or credits, or another refusal no take would get past) and that no later take of its chunk and
 * variant has replaced gets the chunk's next generation, pending, as replaceInterrupted gives an interrupted one.
 * Where it looks: a run or a comparison's variant, in the chunks with no take to hear; a regeneration (`asked`), in
 * the takes it was asked for, whatever take the chunk is heard with. A take that failed for its own text or audio
 * stays failed (asking again would fail again), and so does one whose audio may have been made (it may be paid for).
 *
 * Never a second take beside one still to be made: where an older take of the chunk and variant is still open (the
 * run never reached it, or it was interrupted) the job makes that one, so the refused take is not asked for again. A
 * refused take reopened beside it bought the chunk twice on one Retry. And a run's own Retry asks only for the run's
 * own takes: the variants of an A/B belong to the job that asked for them, and its Retry asks for them again.
 */
async function reopenRefused(ctx: StageContext, runId: string, asked: ReadonlyMap<string, number> | null): Promise<void> {
  const chunkIds = asked ? [...asked.keys()] : (await ctx.db.voiceChunk.findMany({ where: { runId, currentGenerationId: null }, select: { id: true } })).map((c) => c.id);
  for (const chunkId of chunkIds) {
    await ctx.db.$transaction(async (tx) => {
      const takes = await tx.voiceGeneration.findMany({ where: { chunkId } });
      for (const g of refusedToReopen(takes, asked?.get(chunkId) ?? null)) await nextTake(tx, g);
    });
  }
}

/**
 * Of one chunk's takes, the refused ones a retry asks for again (reopenRefused). `from`: the earliest generation a
 * regeneration was asked for (null: the job is a run's or a comparison's).
 */
function refusedToReopen<T extends Pick<VoiceGeneration, 'generation' | 'variant' | 'status' | 'error'>>(
  all: readonly T[],
  from: number | null,
): T[] {
  const takes = all.filter((g) => g.generation >= (from ?? 0)).sort((a, b) => a.generation - b.generation);
  // The newest take of each variant (null: the chunk's own take): an A/B's variants are each asked for.
  const newest = new Map<string | null, T>();
  for (const g of takes) newest.set(g.variant, g);
  const open = new Set(takes.filter((g) => g.status === 'PENDING' || g.status === 'GENERATING').map((g) => g.variant));
  return [...newest.values()]
    .sort((a, b) => a.generation - b.generation)
    .filter((g) => (from !== null || g.variant === null) && refusedUnmade(g) && !open.has(g.variant));
}

/**
 * What takesOfRetry reads of a take to tell whether it is asked for again, and of one that is. Every take of a run
 * passes the first, on every read of the project's page: never its word timings or what was prepared for it.
 */
const TAKE_STANDING = { id: true, chunkId: true, generation: true, variant: true, status: true, error: true } as const;
const TAKE_MADE_WITH = {
  chunkId: true,
  generation: true,
  textHash: true,
  directions: true,
  config: true,
  strategy: true,
  profile: { include: { family: true } },
} as const;
const CHUNK_SAID = { id: true, currentGenerationId: true, sourceText: true, spans: true, performance: true } as const;

/**
 * KI-993: what a Retry of a stopped job would ask the voice for, read and never written: the takes generateRun would
 * find (the open ones, and the refused ones reopenRefused gives a next take), each with its model and the characters
 * it sends, prepared as generateTake prepares it. Null: the stage would refuse the job, or a row it needs is gone.
 */
export async function takesOfRetry(
  ctx: { db: StageContext['db']; providers: Pick<StageContext['providers'], 'voice'> },
  projectId: string,
  jobInput: unknown,
): Promise<{ model: string; characters: number }[] | null> {
  const { db } = ctx;
  const { voice } = ctx.providers;
  const input = VoiceJobInput.safeParse(jobInput);
  if (!input.success) return null;
  const { runIds, generationIds: only } = input.data;
  const include = { profile: { include: { family: true } } };
  const runs = await db.voiceRun.findMany({ where: { id: { in: runIds }, projectId }, include });
  const approved = await approvedScript(db, projectId);
  if (!approved || runs.length !== runIds.length || runs.some((run) => run.scriptId !== approved.id)) return null;
  const script = await loadScriptForVoice(db, approved.id);
  if (!script) return null;
  const sent: { model: string; characters: number }[] = [];
  for (const run of runs) {
    const asked = only ? await askedFor(ctx, run.id, only) : null;
    const chunks = await db.voiceChunk.findMany({ where: { runId: run.id }, select: CHUNK_SAID });
    const takes = await db.voiceGeneration.findMany({ where: { runId: run.id }, select: TAKE_STANDING });
    const refused = chunks
      .filter((c) => (asked ? asked.has(c.id) : c.currentGenerationId === null))
      .flatMap((c) => refusedToReopen(takes.filter((g) => g.chunkId === c.id), asked?.get(c.id) ?? null))
      .map((g) => g.id);
    const again = refused.length
      ? await db.voiceGeneration.findMany({ where: { id: { in: refused } }, select: TAKE_MADE_WITH })
      : [];
    const config = runConfig(run, voice);
    const words = await lexicon(db, projectId, config.effective.language);
    for (const g of [...(await openTakes(ctx, run.id, asked)), ...again]) {
      const chunk = chunks.find((c) => c.id === g.chunkId);
      const made = takeConfig(g, config);
      if (!chunk || made.effective.provider !== voice.info.name) return null;
      // The neighbouring text is sent beside it, and is not what is said (or paid for).
      const beside = { previousText: null, nextText: null };
      const { rendered } = preparedTake({ ...g, chunk, made }, script, words, voice, beside);
      sent.push({ model: made.effective.model, characters: rendered.text.length });
    }
  }
  return sent;
}

/**
 * What a take sends: its chunk as its configuration says it, with the project's approved pronunciations (then the
 * profile's own rules for terms the project has not decided).
 */
function preparedTake(
  take: TakeSent,
  script: VoiceScript,
  words: Awaited<ReturnType<typeof lexicon>>,
  voice: StageContext['providers']['voice'],
  context: { previousText: string | null; nextText: string | null },
): ReturnType<typeof prepareTake> {
  const { chunk, made } = take;
  const { effective } = made;
  const rules = rulesFor(chunk.sourceText, words, effective.pronunciation.rules);
  const directions = z.array(DirectorMark).catch([]).parse(take.directions ?? []);
  const blocks = [...script.blocks.values()].map(
    (b): [string, TakeBlock] => [b.key, { delivery: b.delivery, infoClass: b.infoClass }],
  );
  return prepareTake({
    chunk: {
      text: chunk.sourceText,
      sentences: chunkSentences(chunk),
      performance: readPerformance(chunk.performance),
    },
    blocks: new Map(blocks),
    strategy: effective.strategy,
    ...(directions.length ? { director: directions } : {}),
    numberStyle: effective.numberStyle,
    aliases: rules.aliases,
    phonemes: rules.phonemes,
    provider: voice,
    model: effective.model,
    settings: effective.providerSettings,
    rules: effective.performanceRules,
    context,
    seed: seedFor(take.textHash, take.generation),
  });
}

/** Errors no other take would get past, by the provider's HTTP status (never by its wording). */
function isFatal(err: ProviderError): boolean {
  return !err.retryable && err.status !== undefined && FATAL_STATUS.has(err.status);
}

async function generateTake(
  ctx: StageContext,
  take: Take,
  chunks: readonly ChunkWithTakes[],
  script: VoiceScript,
  words: Awaited<ReturnType<typeof lexicon>>,
  cfg: Setup,
  tally: Tally,
): Promise<void> {
  const { voice, storage } = ctx.providers;
  const { run, chunk, made } = take;
  const { effective } = made;
  const { context } = effective;
  const prev = chunks.find((c) => c.chunkIndex === chunk.chunkIndex - 1 && c.sectionKey === chunk.sectionKey);
  const nextChunk = chunks.find((c) => c.chunkIndex === chunk.chunkIndex + 1 && c.sectionKey === chunk.sectionKey);
  // Neighbouring narration is heard as it is spoken (figures and approved aliases in words), like the chunk itself.
  const spoken = (text: string) => toSpoken(text.replace(/\n/g, ' '), { style: effective.numberStyle, aliases: rulesFor(text, words, effective.pronunciation.rules).aliases }).text;
  const previousText = prev ? tailSentences(spoken(prev.sourceText), context.previousChars) : null;
  const nextText = nextChunk ? headSentences(spoken(nextChunk.sourceText), context.nextChars) : null;
  const prepared = preparedTake(take, script, words, voice, { previousText, nextText });
  const characters = prepared.rendered.text.length;
  const performanceTextHash = sha256(prepared.rendered.text);
  await ctx.db.voiceGeneration.update({
    where: { id: take.id },
    data: { status: 'GENERATING', jobId: ctx.job.id, spokenText: prepared.spokenText, performanceText: prepared.rendered.text, performanceTextHash, prepared: prepared.prepared as unknown as Prisma.InputJsonValue, characters },
  });
  if (!prepared.passed) {
    const failed = prepared.prepared.checks.filter((c) => c.status === 'FAIL').map((c) => `${c.label}: ${c.detail}`);
    await ctx.db.voiceGeneration.update({ where: { id: take.id }, data: { status: 'FAILED', error: `Not sent — performance checks failed: ${failed.join('; ')}`, completedAt: new Date() } });
    tally.failed++;
    return;
  }

  // Request stitching: the previous chunk's current take, if recent and from the same model.
  const prevTake = prev ? await ctx.db.voiceChunk.findUnique({ where: { id: prev.id }, include: { current: true } }).then((c) => c?.current ?? null) : null;
  const stitchIds = stitches(ctx, take) && prevTake?.providerRequestId && prevTake.model === effective.model && prevTake.completedAt && Date.now() - prevTake.completedAt.getTime() < STITCH_WINDOW_MS ? [prevTake.providerRequestId] : undefined;

  // Paid for by an earlier try that could not store it (KI-970): only that is done now. Not where what is to be said
  // has changed since (a name's pronunciation).
  const unstored = cfg.unstored.get(take.id);
  cfg.unstored.delete(take.id);
  const kept = unstored?.performanceTextHash === performanceTextHash ? unstored.result : null;
  let callId: string | null = kept ? take.providerCallId : null;
  /** Whether the voice service was asked: only then can there be anything to pay for. */
  let asked = false;
  let result: NarrationResult;
  try {
    result = kept ?? await ctx.callProvider(
      'voice',
      'generateNarration',
      () => {
        asked = true;
        return voice.generateNarration({
          text: prepared.rendered.text,
          language: effective.language,
          // Every setting with the chunk's pace applied; the provider sends what the model takes.
          settings: { voiceId: effective.voiceId, model: effective.model, provider: prepared.prepared.settings },
          withTimestamps: true,
          ...(previousText ? { previousText } : {}),
          ...(nextText ? { nextText } : {}),
          ...(stitchIds ? { previousRequestIds: stitchIds } : {}),
          outputFormat: effective.outputFormat,
          ...(prepared.prepared.seed !== null ? { seed: prepared.prepared.seed } : {}),
          ...(prepared.phonemes.length ? { pronunciations: prepared.phonemes } : {}),
          signal: ctx.signal,
        });
      },
      {
        request: {
          runId: run.id,
          run: run.number,
          scriptId: run.scriptId,
          scriptVersion: script.version,
          sectionKey: chunk.sectionKey,
          blockKeys: chunk.blockKeys,
          chunkId: chunk.id,
          chunk: chunk.chunkIndex + 1,
          generationId: take.id,
          take: take.generation,
          variant: take.variant,
          model: effective.model,
          voiceId: effective.voiceId,
          characters,
          strategy: effective.strategy,
          profile: { familyId: made.profile.familyId, family: made.profile.familyName, versionId: made.profile.versionId, version: made.profile.version },
          configuration: { base: made.base, override: made.override },
          textHash: take.textHash,
          performanceTextHash,
          jobAttempt: ctx.job.attempts,
          context: { previous: previousText?.length ?? 0, next: nextText?.length ?? 0, stitched: !!stitchIds },
        },
        summarize: (r) => ({ durationMs: r.durationMs, mimeType: r.mimeType, bytes: r.audio.byteLength, timestamps: !!r.characters, requestId: r.requestId ?? null, dictionary: r.dictionary ?? null }),
        onRecorded: (id) => {
          callId = id;
        },
      },
    );
  } catch (err) {
    if (ctx.signal.aborted) {
      // Left GENERATING, linked to its ledger row: the next attempt closes it and makes a new take.
      await ctx.db.voiceGeneration.update({ where: { id: take.id }, data: { providerCallId: callId } });
      throw new Interrupted();
    }
    if (voiceAway(err)) {
      // KI-970: the take did not fail, the service was away. Closed as failed, it was never asked for again: a story
      // went to its review with parts, or all, of its narration missing.
      const error = `Not made yet: the voice service did not answer. ${waitsFor('asks for it again')} ${reason(err)}`;
      const data = { status: 'PENDING', error, providerCallId: callId } as const;
      await ctx.db.voiceGeneration.update({ where: { id: take.id }, data });
      throw new VoiceAway(reason(err), { cause: err });
    }
    if (transactionMayPass(err)) {
      // KI-970: nor did it fail where the database was away as its request was noted down, and nothing was asked for.
      // Where it was asked for, and may be paid for, it stays GENERATING: the next try makes a new take in its place
      // (replaceInterrupted), as it does where not even this can be written.
      if (!asked) {
        const error = `Not made yet: the database did not answer. ${waitsFor('asks for it again')} ${reason(err)}`;
        const wait = () =>
          ctx.db.voiceGeneration.update({ where: { id: take.id }, data: { status: 'PENDING', error } });
        await writeAgain(wait, { signal: ctx.signal }).catch(() => undefined);
      }
      throw err;
    }
    const refusal = err instanceof ProviderError && isFatal(err) ? err : null;
    const noCredits: boolean = outOfCredit(refusal);
    // The account's refusal is its credits or its key (KI-913); a voice the provider cannot find is not the account's.
    const account = !!refusal && (noCredits || refusal.status === 401);
    // Marked as a refusal, not the take's fault: nothing was made, and a retry of the job asks for it again
    // (reopenRefused).
    const error = refusal
      ? `${account ? ACCOUNT_REFUSAL : PROVIDER_REFUSAL} (${noCredits ? 'it ran out of credits' : `HTTP ${refusal.status}`}). Retry asks for it again${account ? '' : ' once that is put right'}. ${reason(err)}`
      : reason(err);
    await ctx.db.voiceGeneration.update({ where: { id: take.id }, data: { status: 'FAILED', error, providerCallId: callId, completedAt: new Date() } });
    tally.failed++;
    if (refusal && noCredits) throw new OutOfCredits(refusal.message);
    if (refusal) throw new NonRetryableError(refusalStop(refusal.status, refusal.message));
    if (err instanceof ProviderError) return; // this take failed; the others go on
    throw err;
  }
  if (!kept) tally.characters += characters;
  const ext = result.mimeType === 'audio/mpeg' ? 'mp3' : 'wav';
  const assetId = randomUUID();
  const key = buildAssetKey({ projectId: ctx.project.id, language: effective.language, kind: 'NARRATION_AUDIO', assetId, ext });
  let stored = false;
  let alignment: ReturnType<typeof alignTake>;
  try {
    // Linked before anything else can fail: the take is paid for.
    const linked = { providerCallId: callId, providerRequestId: result.requestId ?? null };
    const link = () => ctx.db.voiceGeneration.update({ where: { id: take.id }, data: linked });
    await writeAgain(link, { signal: ctx.signal });
    try {
      await storeAudio(storage, key, result.audio, { contentType: result.mimeType, metadata: { take: take.id, chunk: String(chunk.chunkIndex + 1), run: String(run.number) } }, cfg.storeRetryDelayMs);
      stored = true;
    } catch (err) {
      // Storage that is down is down for every take: stop before paying for more audio that cannot be kept, and wait
      // for it (KI-970). This take's audio is stored by the next try. So is, or is made again, one a stop cut short.
      if (storageAway(err) || ctx.signal.aborted) {
        cfg.unstored.set(take.id, { result, performanceTextHash });
        for (const oldest of cfg.unstored.keys()) if (cfg.unstored.size > MOST_UNSTORED) cfg.unstored.delete(oldest);
        const error =
          `Made and paid for, not stored yet: the storage did not take it. ${waitsFor('stores it')} ${reason(err)}`;
        await ctx.db.voiceGeneration.update({ where: { id: take.id }, data: { status: 'PENDING', error } });
        throw storageDown(ctx, err);
      }
      const finding: VoiceQaFinding = { kind: 'STORAGE_FAILED', severity: 'BLOCKING', ref: `#${chunk.chunkIndex + 1}`, detail: `Take ${take.generation}'s audio came back but could not be stored (it was paid for): ${reason(err)}` };
      await ctx.db.voiceGeneration.update({ where: { id: take.id }, data: { status: 'FAILED', error: `Storage failed: ${reason(err)}`, qa: [finding] as unknown as Prisma.InputJsonValue, completedAt: new Date() } });
      tally.failed++;
      // Storage that refuses outright refuses every take: stop before paying for more audio that cannot be kept.
      throw new NonRetryableError(`storage refused the audio${err instanceof ProviderError && err.status ? ` (HTTP ${err.status})` : ''}, so no other take could be kept: ${reason(err)}`);
    }
    alignment = alignTake({
      canonical: chunk.sourceText,
      forms: prepared.prepared.spokenForms,
      canonicalSentences: chunkSentences(chunk),
      spokenSentences: prepared.spokenSentences,
      rendered: prepared.rendered,
      characters: result.characters,
      mock: voice.info.mock,
    });
    await writeAgain(() => commitTake(ctx, take, result, alignment, prepared, key, assetId), { signal: ctx.signal });
    partSaved();
  } catch (err) {
    if (err instanceof NonRetryableError) throw err;
    // Paid for but not kept (a fault after the audio came back): the take is closed, so no retry of the job buys it again.
    const closed = await ctx.db.voiceGeneration
      .updateMany({ where: { id: take.id, status: 'GENERATING' }, data: { status: 'FAILED', providerCallId: callId, error: `Not kept after the audio came back (paid for; ${stored ? `stored at ${key}` : 'not stored'}): ${reason(err)}`, completedAt: new Date() } })
      .then((r) => r.count === 1, () => false);
    // Waiting again (the storage, above), or still GENERATING: the next attempt closes it and makes a new take.
    if (!closed) throw err;
    tally.failed++;
    throw new NonRetryableError(`take ${take.generation} of chunk ${chunk.chunkIndex + 1} came back but could not be kept, and a retry would buy it again: ${reason(err)}`);
  }
  tally.generated++;
  // A take not made with the run's own configuration says so ("production profile Tulip narrator v2", "temporary override: stability 0.3").
  const source = takeSource(made);
  const withWhat = made.base === 'PRODUCTION' ? `production profile ${profileLabel(made.profile)}${made.override ? `, temporary override: ${describeOverrides(made.override)}` : ''}` : source === 'temporary override' && !take.variant ? `temporary override: ${describeOverrides(made.override)}` : null;
  const labels = [take.variant, withWhat].filter(Boolean).join('; ');
  await ctx.progress(`Voice run ${run.number}: chunk ${chunk.chunkIndex + 1} take ${take.generation}${labels ? ` (${labels})` : ''} — ${(result.durationMs / 1000).toFixed(1)} s, ${characters} characters${alignment ? '' : ', no timestamps'}`, {
    run: run.number,
    chunk: chunk.chunkIndex + 1,
    take: take.generation,
    durationMs: result.durationMs,
    characters,
  });
}

/**
 * A stored take's audio becomes a media asset and the take is checked and
 * made its chunk's current take, to review (the one before is superseded);
 * an A/B variant is kept beside the current take instead.
 */
async function commitTake(ctx: StageContext, take: Take, result: NarrationResult, alignment: ReturnType<typeof alignTake>, prepared: ReturnType<typeof prepareTake>, key: string, assetId: string): Promise<void> {
  const { voice } = ctx.providers;
  const { run, chunk } = take;
  const qa = takeQa({ ref: `#${chunk.chunkIndex + 1}`, canonical: chunk.sourceText, renderedText: prepared.rendered.text, durationMs: result.durationMs, hasAudio: true, alignment, forms: prepared.prepared.spokenForms, spokenText: prepared.spokenText, checks: prepared.prepared.checks, mock: voice.info.mock });
  // An A/B variant is kept beside the chunk's current take: the editor chooses.
  const current = !take.variant;

  await ctx.db.$transaction(async (tx) => {
    // Done again after its answer was lost, though it was saved (writeAgain, KI-970): there is nothing left to do. The
    // asset made a second time was refused, and that ended the job's try.
    const saved = await tx.voiceGeneration.findUnique({ where: { id: take.id }, select: { audioAssetId: true } });
    if (saved?.audioAssetId === assetId) return;
    await tx.mediaAsset.create({
      data: {
        id: assetId,
        projectId: ctx.project.id,
        languageVersionId: run.languageVersionId,
        kind: 'NARRATION_AUDIO',
        storageKey: key,
        mimeType: result.mimeType,
        sizeBytes: BigInt(result.audio.byteLength),
        durationMs: result.durationMs,
        checksumSha256: createHash('sha256').update(result.audio).digest('hex'),
        provider: voice.info.name,
        isMock: voice.info.mock,
        metadata: { runId: run.id, run: run.number, chunk: chunk.chunkIndex + 1, take: take.generation, takeId: take.id, dictionary: result.dictionary ?? null } as Prisma.InputJsonValue,
      },
    });
    if (current) {
      const fresh = await tx.voiceChunk.findUniqueOrThrow({ where: { id: chunk.id }, include: { current: true } });
      if (fresh.current && fresh.current.id !== take.id && SUPERSEDABLE.has(fresh.current.status)) {
        await tx.voiceGeneration.update({ where: { id: fresh.current.id }, data: { status: 'SUPERSEDED' } });
      }
    }
    await tx.voiceGeneration.update({
      where: { id: take.id },
      data: {
        status: current ? 'IN_REVIEW' : 'GENERATED',
        audioAssetId: assetId,
        durationMs: result.durationMs,
        alignment: (alignment ?? undefined) as unknown as Prisma.InputJsonValue | undefined,
        qa: qa as unknown as Prisma.InputJsonValue,
        completedAt: new Date(),
        error: null,
      },
    });
    if (current) await tx.voiceChunk.update({ where: { id: chunk.id }, data: { currentGenerationId: take.id } });
  });
}

/** Stores a take's audio, trying again after a transient failure (`now`: a clock in milliseconds, for tests). */
export async function storeAudio(
  storage: Pick<StorageProvider, 'put'>, key: string, audio: Uint8Array, opts: PutOptions, delayMs: number,
  now = () => performance.now(),
): Promise<void> {
  const started = now();
  for (let attempt = 1; ; attempt++) {
    try {
      await storage.put(key, audio, opts);
      return;
    } catch (err) {
      if (!storageAway(err) || attempt >= STORE_ATTEMPTS || now() - started >= STORE_AGAIN_WITHIN_MS) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
    }
  }
}

/** The chunk's sentences (ranges in its canonical text) and the blocks they come from. */
export function chunkSentences(chunk: Pick<VoiceChunk, 'sourceText' | 'spans'>): { start: number; end: number; blockKey: string }[] {
  const out: { start: number; end: number; blockKey: string }[] = [];
  let at = 0;
  for (const span of readSpans(chunk.spans)) {
    const length = span.end - span.start;
    const part = chunk.sourceText.slice(at, at + length);
    for (const s of sentenceSpans(part)) out.push({ start: at + s.start, end: at + s.end, blockKey: span.blockKey });
    at += length + 1;
  }
  return out;
}
