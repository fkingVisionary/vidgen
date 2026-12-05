import { roundUsd, type ChannelSfx } from '@docengine/core';
import type { Channel, Database, Job, JobType, Prisma, Project, Tx } from '@docengine/database';
import { ConflictError, DomainError, EVENT, type ProjectService } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { findChannel, getEffectiveGuide } from '../channel/service.ts';
import { eligibleTracks } from '../music/library.ts';
import { wordsUnder } from '../sfx/flair.ts';
import { planSounds, type PlannedSound, type SoundPlan } from '../sfx/plan.ts';
import { SoundStaging } from '../sfx/preview.ts';
import { sfxOf, type SceneSoundOutput } from '../sfx/prompt.ts';
import { isSampleInput } from './contract.ts';
import { SAMPLE_BLOCKING_JOBS } from './service.ts';

/**
 * The Sample page's "Sound preview" (SOUND-3): the newest sample's narration and staging mixed again with REAL sound
 * effects, made through production's sound-effects path (the voice provider's endpoint, the render's own cache) and
 * the music bed when the channel's library has an eligible track, so the owner hears the sound itself, not a stand-in.
 * It plays an audio file on the page with the cue list under it: each effect, its time, the words it sits on, and its
 * level against the voice.
 *
 * It runs on the job runner as an ANIMATION_RENDER job of the channel's sample project (input `soundPreview`), on its
 * own cap of SOUND_PREVIEW_CAP_USD (US$0.50): only sound effects are paid for (the narration and the staging are the
 * sample's). The sounds are kept as the sample's own (its id is the cache's render): a second preview of the same
 * sample finds the ones made already and pays nothing for them. Refused with 409 in plain words while a sample, a
 * preview or any render runs, before any sample has been made (or the newest was made before this preview existed),
 * where the channel has no sound effects, where the voice provider makes none, where the stage is a stand-in, where
 * real sounds would be kept in memory, and where it cannot be priced or would pass its cap.
 */

type Db = Database | Tx;

/** What a sound preview may spend (USD): sound effects only, a few cents for a 30 s sample. */
export const SOUND_PREVIEW_CAP_USD = 0.5;
/** The advisory lock a sample's tap takes: a sample and a preview never start together. */
const SAMPLE_LOCK = 'docengine:channel-sample';

/** The ANIMATION_RENDER job's input for a sound preview. */
export const SoundPreviewJobInput = z.object({
  /** The preview's id: what its spend is keyed by (as a sample's is). */
  renderId: z.uuid(),
  soundPreview: z.object({ channelId: z.uuid(), sampleId: z.string().min(1), sampleJobId: z.uuid() }),
  maxCostUsd: z.number().positive(),
  estimateUsd: z.number().min(0).nullable(),
  requestedBy: z.string().min(1).max(200),
});
export type SoundPreviewJobInput = z.infer<typeof SoundPreviewJobInput>;

/** Whether a job's input is a sound preview's. */
export const isSoundPreviewInput = (input: unknown): boolean => !!input && typeof input === 'object' && !Array.isArray(input) && 'soundPreview' in input;

export const StartSoundPreviewBody = z.strictObject({ maxCostUsd: z.number().positive().optional() });

/** One line of the cue list: what plays, when, over which words, why it fits, and how loud against the voice. */
export interface SoundPreviewCue {
  id: string;
  /** bed: the place's ambience; action: a thing the words name or the shot shows; whoosh, impact: code's accents. */
  kind: 'bed' | 'action' | 'whoosh' | 'impact';
  /** What it is (the sound asked for). */
  what: string;
  /** Why it fits: the words or action it illustrates, the cut or the reveal (a bed: its place). */
  cue: string;
  startSec: number;
  endSec: number;
  /** The words it sits on ("" for one wholly in a pause; a bed: the first words it plays under). */
  words: string;
  /** Over the narrator's words (a bed: always under the talking, rising in the gaps). */
  underSpeech: boolean;
  /** The level it is set to: dB under the voice (a bed: under speech). */
  aimDb: number;
  /** The level measured in the mix (null before the mix, or not measured). */
  measuredDb: number | null;
  /** Already made (the sample's own, or the library's): nothing paid for it. */
  reused: boolean | null;
}

/** The preview's plan from a sample's sound record and the channel's sound rule now: the cue list before it is mixed. */
export function previewPlan(staging: SoundStaging, sfx: ChannelSfx): { plan: SoundPlan; cues: SoundPreviewCue[] } {
  const answers = new Map<string, SceneSoundOutput>(Object.entries(staging.answers));
  const plan = planSounds({ scenes: staging.scenes, words: staging.words, answers, sfx, durationMs: staging.durationMs });
  return { plan, cues: plan.sounds.map((s) => cueLine(s, staging, sfx)) };
}

const sec = (ms: number) => Math.round(ms / 100) / 10;

function cueLine(s: PlannedSound, staging: SoundStaging, sfx: ChannelSfx): SoundPreviewCue {
  const under = wordsUnder(s, staging.words);
  const text = (ws: readonly { text?: string }[]) => ws.map((w) => (w.text ?? '').trim()).filter(Boolean).join(' ');
  if (s.role === 'ambience') {
    return { id: s.id, kind: 'bed', what: s.description, cue: `the place: ${s.description}`, startSec: sec(s.startMs), endSec: sec(s.endMs), words: `${text(under.slice(0, 6))}${under.length > 6 ? ' …' : ''}`, underSpeech: true, aimDb: sfx.ambience.underSpeechDbBelowVoice, measuredDb: null, reused: null };
  }
  return {
    id: s.id,
    kind: s.kind ?? 'action',
    what: s.description,
    cue: s.cue ?? '',
    startSec: sec(s.startMs),
    endSec: sec(s.endMs),
    words: text(under),
    underSpeech: s.underSpeech ?? under.length > 0,
    aimDb: s.dbBelowVoice ?? sfx.spot.dbBelowVoice,
    measuredDb: null,
    reused: null,
  };
}

/** The most the preview's sounds can cost: every sound of the plan made now (none found). Null: unpriced. */
export function previewEstimateUsd(plan: Pick<SoundPlan, 'sounds'>, voice: { soundEffectUsd?: (seconds: number) => number | null }): number | null {
  const unique = [...new Map(plan.sounds.map((s) => [s.key, s.seconds])).values()];
  let usd = 0;
  for (const seconds of unique) {
    const one = voice.soundEffectUsd?.(seconds) ?? null;
    if (one === null) return null;
    usd += one;
  }
  return roundUsd(usd);
}

export type SoundPreviewStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED';
export type SoundPreviewRefusal = 'BLOCKED' | 'NO_SAMPLE' | 'PREVIEW_RUNNING' | 'SAMPLE_RUNNING' | 'RENDER_RUNNING' | 'OVER_CAP';

export interface SoundPreviewResult {
  assetId: string;
  audioUrl: string;
  durationSec: number;
  cues: SoundPreviewCue[];
  /** What the plan left out, and why (the rules of meaning, spacing and the ceiling). */
  dropped: { what: string; why: string }[];
  music: { cues: number; tracks: string[]; note: string };
  levelsOk: boolean | null;
  loudness: { integratedLufs: number; truePeakDb: number } | null;
  sounds: { generated: number; reused: number; missing: { key: string; why: string }[] };
  /** MOCK sounds: placeholder tones, not the real thing. */
  mock: boolean;
  guideVersion: number;
}

export interface SoundPreviewRunView {
  id: string;
  jobId: string;
  status: SoundPreviewStatus;
  sampleId: string;
  requestedBy: string;
  createdAt: string;
  finishedAt: string | null;
  maxCostUsd: number;
  estimateUsd: number | null;
  progress: { message: string; at: string } | null;
  spentUsd: number;
  error: string | null;
  result: SoundPreviewResult | null;
}

export interface SoundPreviewView {
  channel: { id: string; slug: string; name: string };
  capUsd: number;
  /** The newest sample it would remix (null: none with its sound kept). */
  sample: { id: string; finishedAt: string | null; guideVersion: number | null } | null;
  /** The cue list it would play, before the sounds are made (null: nothing to plan from). */
  planned: { cues: SoundPreviewCue[]; dropped: { what: string; why: string }[]; guideVersion: number } | null;
  estimateUsd: number | null;
  refused: string | null;
  refusedCode: SoundPreviewRefusal | null;
  mock: { voice: boolean; storage: boolean };
  preview: SoundPreviewRunView | null;
}

export interface SoundPreviewServiceDeps {
  db: Database;
  projects: ProjectService;
  providers: ProviderSet;
  /** The ANIMATION_RENDER stage is real here: else a preview is refused (a stand-in stage would not run it). */
  realStage: boolean;
  maxAttempts?: number;
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/** The newest finished sample of a project whose result kept its sound. */
async function newestSample(db: Db, projectId: string): Promise<{ job: Job; sampleId: string; staging: SoundStaging | null; guideVersion: number | null } | null> {
  const jobs = await db.job.findMany({ where: { projectId, type: 'ANIMATION_RENDER', status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, take: 20 });
  const job = jobs.find((j) => isSampleInput(j.input));
  if (!job) return null;
  const result = (job.result ?? {}) as { sound?: unknown; report?: { guide?: { version?: unknown } } };
  const staging = SoundStaging.safeParse(result.sound);
  const version = result.report?.guide?.version;
  return { job, sampleId: String((job.input as { renderId?: unknown }).renderId ?? ''), staging: staging.success ? staging.data : null, guideVersion: typeof version === 'number' ? version : null };
}

export class SoundPreviewService {
  constructor(private readonly deps: SoundPreviewServiceDeps) {}

  private sampleProject(db: Db, channelId: string): Promise<Project | null> {
    return db.project.findFirst({ where: { channelId, metadata: { path: ['sample', 'channelId'], equals: channelId } }, orderBy: { createdAt: 'asc' } });
  }

  /** The job in the way now, in plain words (null: none). */
  private async busy(db: Db): Promise<{ code: SoundPreviewRefusal; message: string } | null> {
    const job = await db.job.findFirst({ where: { type: { in: [...SAMPLE_BLOCKING_JOBS] satisfies JobType[] }, status: { in: ['QUEUED', 'RUNNING'] } }, orderBy: { createdAt: 'asc' }, select: { type: true, input: true, project: { select: { title: true } } } });
    if (!job) return null;
    if (isSoundPreviewInput(job.input)) return { code: 'PREVIEW_RUNNING', message: 'A sound preview is already being made. Wait for it to finish: one at a time.' };
    if (isSampleInput(job.input)) return { code: 'SAMPLE_RUNNING', message: 'A sample is being made right now. The sound preview waits until it is done: try again in a moment.' };
    if (job.type === 'ANIMATION_RENDER') return { code: 'RENDER_RUNNING', message: `"${job.project.title}" is being rendered right now. The preview waits until no video is rendering, so it never slows real work down: try again once it is done.` };
    return { code: 'RENDER_RUNNING', message: 'A preview or an episode is being made right now. The sound preview waits until that is done: try again once it is finished.' };
  }

  private blocker(channel: Channel, sfx: ChannelSfx | null): string | null {
    const { providers } = this.deps;
    if (!this.deps.realStage) return 'The sound preview runs on the real animation engine, and this server runs it as a stand-in (no AI provider is configured).';
    if (channel.status === 'PAUSED') return `${channel.name} is paused: nothing is made for it, a preview included. Resume the channel first.`;
    if (channel.status === 'ARCHIVED') return `${channel.name} is archived: nothing is made for it.`;
    if (!sfx) return `${channel.name}'s guide has no sound effects: there is nothing to preview.`;
    if (!providers.voice.soundEffect) return 'The voice provider here makes no sound effects.';
    if (!providers.voice.info.mock && providers.storage.info.mock) return 'Real sound effects need durable storage, and this server keeps files in memory (they would be lost, and paid for, on a restart).';
    return null;
  }

  /** The page's reading: the newest sample it would remix, the cue list it would play, the estimate, why a tap would be refused, the latest preview. */
  async view(channelRef: string): Promise<SoundPreviewView> {
    const { db, providers } = this.deps;
    const channel = await findChannel(db, channelRef);
    const guide = await getEffectiveGuide(db, channel.id);
    const sfx = sfxOf(guide.content.profile);
    const project = await this.sampleProject(db, channel.id);
    const newest = project ? await newestSample(db, project.id) : null;
    let refusal: { code: SoundPreviewRefusal; message: string } | null = null;
    const refuse = (code: SoundPreviewRefusal, message: string | null | undefined) => (refusal ??= message ? { code, message } : null);
    refuse('BLOCKED', this.blocker(channel, sfx));
    if (!newest) refuse('NO_SAMPLE', 'Make a sample first: the sound preview mixes the newest sample again with real sound effects.');
    else if (!newest.staging) refuse('NO_SAMPLE', 'The newest sample was made before the sound preview existed, so its staging was not kept. Make a new sample first.');
    const busy = await this.busy(db);
    if (busy) refuse(busy.code, busy.message);
    const planned = newest?.staging && sfx ? previewPlan(newest.staging, sfx) : null;
    const estimateUsd = planned ? previewEstimateUsd(planned.plan, providers.voice) : null;
    if (planned) refuse(estimateUsd === null ? 'BLOCKED' : 'OVER_CAP', overCap(estimateUsd, SOUND_PREVIEW_CAP_USD));
    const refused = refusal as { code: SoundPreviewRefusal; message: string } | null;
    return {
      channel: { id: channel.id, slug: channel.slug, name: channel.name },
      capUsd: SOUND_PREVIEW_CAP_USD,
      sample: newest ? { id: newest.sampleId, finishedAt: newest.job.completedAt?.toISOString() ?? null, guideVersion: newest.guideVersion } : null,
      planned: planned ? { cues: planned.cues, dropped: planned.plan.dropped.map(({ what, why }) => ({ what, why })), guideVersion: guide.version } : null,
      estimateUsd,
      refused: refused?.message ?? null,
      refusedCode: refused?.code ?? null,
      mock: { voice: providers.voice.info.mock, storage: providers.storage.info.mock },
      preview: project ? await this.latest(project.id) : null,
    };
  }

  /** Start a preview (one at a time, with samples and renders too): the job is queued, the view returned. */
  async start(channelRef: string, raw: unknown, actor: string): Promise<SoundPreviewView> {
    const parsed = StartSoundPreviewBody.safeParse(raw ?? {});
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message ?? 'The request cannot be read', 400, 'BAD_REQUEST');
    const capUsd = parsed.data.maxCostUsd ?? SOUND_PREVIEW_CAP_USD;
    if (capUsd > SOUND_PREVIEW_CAP_USD) throw new DomainError(`A sound preview may spend at most $${SOUND_PREVIEW_CAP_USD}.`, 400, 'CAP_ABOVE_LIMIT');
    const { db, providers } = this.deps;
    const channel = await findChannel(db, channelRef);
    const guide = await getEffectiveGuide(db, channel.id);
    const sfx = sfxOf(guide.content.profile);
    const blocked = this.blocker(channel, sfx);
    if (blocked) throw new ConflictError(blocked);
    const job = await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${SAMPLE_LOCK}, 0))`;
        const busy = await this.busy(tx);
        if (busy) throw new DomainError(busy.message, 409, busy.code);
        const project = await this.sampleProject(tx, channel.id);
        const newest = project ? await newestSample(tx, project.id) : null;
        if (!project || !newest) throw new DomainError('Make a sample first: the sound preview mixes the newest sample again with real sound effects.', 409, 'NO_SAMPLE');
        if (!newest.staging) throw new DomainError('The newest sample was made before the sound preview existed, so its staging was not kept. Make a new sample first.', 409, 'NO_SAMPLE');
        const { plan } = previewPlan(newest.staging, sfx!);
        const estimateUsd = previewEstimateUsd(plan, providers.voice);
        const over = overCap(estimateUsd, capUsd);
        if (over) throw new DomainError(over, 409, 'OVER_CAP');
        const lv = await tx.languageVersion.findUniqueOrThrow({ where: { projectId_language: { projectId: project.id, language: project.masterLanguage } } });
        const input: SoundPreviewJobInput = { renderId: randomUUID(), soundPreview: { channelId: channel.id, sampleId: newest.sampleId, sampleJobId: newest.job.id }, maxCostUsd: capUsd, estimateUsd, requestedBy: actor };
        const created = await tx.job.create({ data: { projectId: project.id, languageVersionId: lv.id, type: 'ANIMATION_RENDER' satisfies JobType, phaseSeq: project.phaseSeq, maxAttempts: this.deps.maxAttempts ?? 3, input: input as unknown as Prisma.InputJsonValue } });
        await tx.projectEvent.create({
          data: { projectId: project.id, jobId: created.id, type: EVENT.JOB_QUEUED, message: `A sound preview of ${channel.name} asked for by ${actor}: the sample ${newest.sampleId} mixed again with real sound effects, estimate $${(estimateUsd ?? 0).toFixed(3)}, cap $${capUsd}`, data: { actor, previewId: input.renderId, estimateUsd, maxCostUsd: capUsd } as Prisma.InputJsonValue },
        });
        return created;
      },
      { timeout: 30_000 },
    );
    await this.deps.projects.jobQueued(job);
    return this.view(channel.id);
  }

  /** The latest preview of the project, read back from its job. */
  private async latest(projectId: string): Promise<SoundPreviewRunView | null> {
    const { db } = this.deps;
    const jobs = await db.job.findMany({ where: { projectId, type: 'ANIMATION_RENDER' }, orderBy: { createdAt: 'desc' }, take: 20 });
    const job = jobs.find((j) => isSoundPreviewInput(j.input));
    if (!job) return null;
    const input = job.input as Partial<SoundPreviewJobInput>;
    const [progress, spent] = await Promise.all([
      db.projectEvent.findFirst({ where: { jobId: job.id, type: EVENT.JOB_PROGRESS }, orderBy: { createdAt: 'desc' }, select: { message: true, createdAt: true } }),
      db.$queryRaw<{ spent: string | null }[]>`SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd))::text AS spent FROM provider_calls WHERE job_id = ${job.id}::uuid`,
    ]);
    const status: SoundPreviewStatus = job.status === 'SUCCEEDED' ? 'DONE' : job.status === 'FAILED' || job.status === 'CANCELLED' ? 'FAILED' : job.status === 'RUNNING' ? 'RUNNING' : 'QUEUED';
    return {
      id: String(input.renderId ?? ''),
      jobId: job.id,
      status,
      sampleId: String(input.soundPreview?.sampleId ?? ''),
      requestedBy: input.requestedBy ?? 'unknown',
      createdAt: job.createdAt.toISOString(),
      finishedAt: job.completedAt?.toISOString() ?? null,
      maxCostUsd: num(input.maxCostUsd),
      estimateUsd: input.estimateUsd ?? null,
      progress: progress ? { message: progress.message, at: progress.createdAt.toISOString() } : null,
      spentUsd: roundUsd(num(spent[0]?.spent)),
      error: status === 'FAILED' ? `It stopped: ${(job.error ?? 'without saying why').replace(/^(Non[Rr]etryable)?Error: /, '')}` : null,
      result: status === 'DONE' ? resultOf(job) : null,
    };
  }
}

function overCap(usd: number | null, capUsd: number): string | null {
  if (usd === null) return 'The sound preview cannot be priced (the voice provider lists no price for sound effects): a preview whose spend cannot be bounded is not started.';
  if (usd > capUsd) return `This preview is expected to cost about $${usd.toFixed(2)}, more than its $${capUsd} limit.`;
  return null;
}

const ResultSchema = z.object({ soundPreview: z.custom<SoundPreviewResult>((v) => !!v && typeof v === 'object' && typeof (v as { assetId?: unknown }).assetId === 'string') });

function resultOf(job: Job): SoundPreviewResult | null {
  const r = ResultSchema.safeParse(job.result);
  return r.success ? r.data.soundPreview : null;
}
