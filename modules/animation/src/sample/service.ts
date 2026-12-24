import { AnimationRenderReport, CaptionLook, roundUsd, type AnimationCheck } from '@docengine/core';
import { BrandRegistryError, channelBrandAssets, presenterMascotAssets } from '@docengine/channel';
import type { Channel, Database, Job, JobType, Prisma, Project, Tx } from '@docengine/database';
import { ConflictError, DomainError, EVENT, sampleInProgress, type ProjectService } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { effectiveConfig, familyCurrent, libraryDefault, profileLabel, profileRef } from '@docengine/voice';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { findChannel, getEffectiveGuide, type EffectiveGuide } from '../channel/service.ts';
import { eligibleTracks } from '../music/library.ts';
import { estimateRender, unpricedImageModel } from '../stage/estimate.ts';
import { castIndex } from '../stage/inputs.ts';
import { mascotDownloads } from '../stage/job.ts';
import { narratorOf } from '../stage/narrator.ts';
import { storyCast } from '../stage/plan.ts';
import { visualPolicy } from '../visual-policy.ts';
import { SAMPLE_DEFAULT_CAP_USD, SAMPLE_FIXTURES, isSampleInput, sampleFixtureOf, type SampleFixtureKey, type SampleJobInput } from './contract.ts';
import { linesOf, nominalLines, sampleRenderInputs } from './inputs.ts';
import { narrationEstimate, sampleVoice, type SampleVoice } from './narration.ts';

/**
 * Samples for the API: what the channel page shows before the tap (the cap,
 * the estimate, why a tap would be refused now), the tap (one sample, queued
 * as an ANIMATION_RENDER job of the channel's sample project), and the latest
 * sample read back from its job (status, progress line, spend, the result or
 * its failure in plain words). See contract.ts.
 *
 * Refused with 409 (owner words): while another sample, or any
 * ANIMATION_RENDER, EPISODE_FRAME_RENDER or EPISODE_ASSEMBLE job, is queued or
 * running (with a dedicated preview worker, only another sample blocks it);
 * on a channel that is paused or archived; where the narrator's
 * files await approval; where the voice cannot narrate; where real narration
 * would be kept in memory; where the estimate cannot be priced or passes the
 * cap; where the render is a MOCK stage. A cap above ANIMATION_MAX_COST_USD is
 * a 400. Taps are serialised by an advisory lock: a double tap starts one.
 */

type Db = Database | Tx;

export interface SampleServiceDeps {
  db: Database;
  projects: ProjectService;
  providers: ProviderSet;
  /** ANIMATION_MAX_COST_USD: the most a sample (like any render) may spend. */
  ceilingUsd: number;
  /** The ANIMATION_RENDER stage is real here (the AI provider is configured); else a sample is refused. */
  realStage: boolean;
  /** A separate standalone worker runs just the studio's 30-second samples. */
  dedicatedPreview?: boolean;
  /** ANIMATION_QA_MODEL and the render's model, for the estimate. */
  qaModel?: string;
  aiModel?: string;
  /** ANIMATION_DIRECTOR_REVIEW is on: a sample's render has the director read its staging too, and the estimate counts that read (KI-903). */
  directReview?: boolean;
  /** JOB_MAX_ATTEMPTS (default 3): a sample's job is retried like any job (paid takes and steps are reused). */
  maxAttempts?: number;
}

/** Blocking jobs on the default shared worker (a sample is itself an ANIMATION_RENDER job). */
export const SAMPLE_BLOCKING_JOBS = ['ANIMATION_RENDER', 'EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE'] as const satisfies readonly JobType[];
const SAMPLE_LOCK = 'docengine:channel-sample';

export interface SampleEstimate {
  fixture: SampleFixtureKey;
  /** The story's title ("The Dancing Plague"). */
  story: string;
  shots: number;
  /** The channel's guide puts its narrator on screen. */
  narrator: boolean;
  guideVersion: number;
  /** The voice it is narrated with ("Say What? narrator v1"); null: none can narrate it. */
  voice: string | null;
  characters: number;
  /** USD by provider (null: no price); the total is null when any part is. */
  usd: { voice: number | null; ai: number | null; images: number | null; total: number | null };
  aiCalls: number;
  newImages: number;
  /** Music tracks of the channel the cue plan may use (0: narration only). */
  eligibleTracks: number;
  notes: string[];
}

export type SampleStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED';
/** BLOCKED: the channel or the server cannot make one (paused, no voice, files awaiting approval, unpriced, a stand-in engine). */
export type SampleRefusal = 'BLOCKED' | 'SAMPLE_RUNNING' | 'RENDER_RUNNING' | 'OVER_CAP';

export interface SampleResult {
  assetId: string;
  videoUrl: string;
  durationSec: number;
  width: number;
  height: number;
  look: { ran: boolean; ok: boolean; threshold: number; scenes: { id: string; score: number; ok: boolean; issues: string[] }[]; notes: string[] };
  /** Null: the channel's guide has no narrator on screen. */
  narrator: { coverage: number; target: number; min: number; ok: boolean } | null;
  music: { played: boolean; cues: number; coverage: number; note: string };
  /** The captions' cue style and words, and the channel's caption look they are drawn in (SW-041; null: the guide's preset). */
  captions: { style: string; words: number; look?: CaptionLook | null } | null;
  checks: AnimationCheck[];
  checksPassed: boolean;
  costs: { spentUsd: number; ceilingUsd: number; voiceUsd: number; aiUsd: number; imagesUsd: number };
}

export interface SampleRunView {
  id: string;
  jobId: string;
  status: SampleStatus;
  fixture: SampleFixtureKey | null;
  story: string | null;
  requestedBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  maxCostUsd: number;
  estimateUsd: number | null;
  /** The latest progress line. */
  progress: { message: string; at: string } | null;
  /** Recorded spend of every paid call of the sample so far (USD). */
  spentUsd: number;
  /** Its failure in plain words, and as the job recorded it. */
  error: string | null;
  errorDetail: string | null;
  /** Retrying after an error (queued again). */
  retrying: boolean;
  result: SampleResult | null;
}

export interface SampleView {
  channel: { id: string; slug: string; name: string };
  cap: { defaultUsd: number; maxUsd: number };
  estimate: SampleEstimate | null;
  /** Why a tap with the default cap would be refused now, in plain words (null: it would start). */
  refused: string | null;
  /** Which kind of refusal: OVER_CAP is lifted by a higher cap (up to cap.maxUsd); the others are not. */
  refusedCode: SampleRefusal | null;
  mock: { ai: boolean; image: boolean; voice: boolean; storage: boolean };
  sample: SampleRunView | null;
}

export const StartSampleBody = z.object({ maxCostUsd: z.number().positive().optional() }).strict();

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/** A job's failure in plain words (its own text kept as the detail). */
export function ownerFailure(error: string | null): string | null {
  if (!error) return null;
  // A job's error is stored with the code's name for it ("NonRetryableError: …"): the sentence alone is shown.
  const e = error.replace(/^(?:[A-Z][A-Za-z]*)?Error: /, '');
  // "cap" as a word of its own: "captions" and "captured" are not a spending limit.
  if (/\bcaps?\b|ceiling/i.test(e)) return `It stopped so as not to spend more than its limit: ${e}`;
  if (/storage/i.test(e)) return `It stopped because its files could not be kept: ${e}`;
  if (/voice|narrat/i.test(e)) return `It stopped while making the narration: ${e}`;
  if (/ffmpeg|remotion|render|browser|frames?/i.test(e)) return 'It stopped while the video was being put together (a technical fault, not something you did). Try again; if it happens again, the detail below says what broke.';
  return `It stopped: ${e}`;
}

/**
 * A sample's cap: the owner's, else $3 (or ANIMATION_MAX_COST_USD when that is lower). A cap above
 * ANIMATION_MAX_COST_USD is refused (400 CAP_ABOVE_LIMIT): no sample may spend more than any one video may.
 */
export function sampleCap(maxCostUsd: number | undefined, ceilingUsd: number): number {
  const capUsd = maxCostUsd ?? Math.min(SAMPLE_DEFAULT_CAP_USD, ceilingUsd);
  if (capUsd > ceilingUsd) throw new DomainError(`A sample may spend at most $${ceilingUsd} (the server's limit for any one video): choose $${ceilingUsd} or less.`, 400, 'CAP_ABOVE_LIMIT');
  return capUsd;
}

/** Why a sample with this estimate cannot start under `capUsd` (null: it can): unpriced, or expected to pass the cap. */
export function overCap(e: Pick<SampleEstimate, 'usd'>, capUsd: number, ceilingUsd: number): string | null {
  if (e.usd.total === null) return `The sample cannot be priced (${e.usd.voice === null ? 'the voice' : 'the AI or image provider'} has no price for it): a sample whose spend cannot be bounded is not started.`;
  if (e.usd.total > capUsd) return `This sample is expected to cost about $${e.usd.total.toFixed(2)}, more than the $${capUsd} limit${capUsd < ceilingUsd ? `: raise the limit (up to $${ceilingUsd})` : ''}.`;
  return null;
}

const sampleRunning = { code: 'SAMPLE_RUNNING', message: 'A sample is already being made. Wait for it to finish: one sample at a time.' } as const;

/** A queued or running job of SAMPLE_BLOCKING_JOBS, as the 409 says it (code SAMPLE_RUNNING or RENDER_RUNNING). */
export function busyReason(job: { type: JobType; input: unknown; project: { title: string } }): { code: 'SAMPLE_RUNNING' | 'RENDER_RUNNING'; message: string } {
  if (isSampleInput(job.input)) return sampleRunning;
  const input = job.input as { soundPreview?: unknown } | null;
  if (job.type === 'ANIMATION_RENDER' && input && typeof input === 'object' && 'soundPreview' in input) return { code: 'RENDER_RUNNING', message: 'A sound preview is being made right now. A sample waits until it is done: try again in a moment.' };
  if (job.type === 'ANIMATION_RENDER') return { code: 'RENDER_RUNNING', message: `"${job.project.title}" is being rendered right now. A sample waits until no video is rendering, so it never slows real work down: try again once it is done.` };
  return { code: 'RENDER_RUNNING', message: 'An episode is being put together right now. A sample waits until that is done, so it never slows real work down: try again once it is finished.' };
}

export class SampleService {
  constructor(private readonly deps: SampleServiceDeps) {}

  /** The channel's sample project (an archived film that carries metadata.sample), if one was made. */
  private sampleProject(db: Db, channelId: string): Promise<Project | null> {
    return db.project.findFirst({ where: { channelId, metadata: { path: ['sample', 'channelId'], equals: channelId } }, orderBy: { createdAt: 'asc' } });
  }

  /** The job in the way of a sample now, in plain words (null: none). */
  private async busy(db: Db): Promise<{ code: SampleRefusal; message: string } | null> {
    if (this.deps.dedicatedPreview) {
      // Four missed pulses. Stay off the production queue if no preview
      // worker is available, including during a rolling deployment.
      const [heartbeat] = await db.$queryRaw<{ alive: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM studio_heartbeats
          WHERE role = 'preview' AND seen_at > clock_timestamp() - interval '60 seconds') AS alive`;
      if (!heartbeat?.alive) return { code: 'BLOCKED', message: 'The sample worker is offline. Try again when it reconnects.' };
      return await sampleInProgress(db, true) ? sampleRunning : null;
    }
    const job = await db.job.findFirst({
      where: { type: { in: [...SAMPLE_BLOCKING_JOBS] }, status: { in: ['QUEUED', 'RUNNING'] } },
      orderBy: { createdAt: 'asc' },
      select: { type: true, input: true, project: { select: { title: true } } },
    });
    return job ? busyReason(job) : null;
  }

  /** Why the channel cannot have a sample whatever runs (null: it can). */
  private async blocker(channel: Channel, guide: EffectiveGuide): Promise<string | null> {
    const { providers } = this.deps;
    if (!this.deps.realStage) return 'Samples need the real animation engine, and this server runs it as a stand-in (no AI provider is configured).';
    if (channel.status === 'PAUSED') return `${channel.name} is paused: nothing is made for it, a sample included. Resume the channel first.`;
    if (channel.status === 'ARCHIVED') return `${channel.name} is archived: nothing is made for it.`;
    if (!providers.voice.info.mock && providers.storage.info.mock) return 'A sample with the real voice needs durable storage, and this server keeps files in memory (they would be lost, and paid for, on a restart).';
    // His files are checked before anything is paid for: the render stops without them.
    if (narratorOf(guide.content.profile)) {
      try {
        const awaiting = mascotDownloads(presenterMascotAssets(await channelBrandAssets(this.deps.db, channel.id))).filter((f) => f.ref.awaitingApproval);
        if (awaiting.length) return `The narrator's drawings await your approval (${awaiting.length} file(s)): approve them on the channel's brand page first.`;
      } catch (err) {
        if (err instanceof BrandRegistryError) return `The channel puts its narrator on screen, but ${err.message.replace(/^The/, 'the')}`;
        throw err;
      }
    }
    return null;
  }

  /**
   * The voice the sample is narrated with: the sample project's, as a voice run of it resolves it; before the first
   * sample (no project yet) the channel's voice the same way (its family's current version, else the library default
   * unless the channel requires a voice of its own). Read only.
   */
  private async voiceFor(db: Db, channel: Channel, guide: EffectiveGuide, project: Project | null): Promise<SampleVoice> {
    const { voice } = this.deps.providers;
    if (project) return sampleVoice(db, voice, project.id);
    const version = channel.voiceProfileFamilyId ? await familyCurrent(db, channel.voiceProfileFamilyId) : guide.content.profile.voice.requireExplicit ? null : await libraryDefault(db, voice, 'en', { create: false, actor: 'sample' });
    if (!version) throw new ConflictError(`${channel.name} has no voice to narrate with yet: set the channel's voice first`);
    const label = profileLabel(profileRef(version));
    const effective = effectiveConfig(version, [], voice).effective;
    if (version.provider === voice.info.name) return { effective, label, mock: voice.info.mock, notes: [] };
    if (!voice.info.mock) throw new ConflictError(`Profile ${version.name} v${version.version} is for ${version.provider}; the configured voice provider is ${voice.info.name}`);
    return { effective: { ...effective, provider: voice.info.name, voiceId: voice.defaults.voiceId ?? effective.voiceId, model: voice.defaults.model, outputFormat: voice.defaults.outputFormat, providerSettings: voice.normalizeSettings({}).settings }, label, mock: true, notes: [`MOCK voice: placeholder audio in place of ${label}`] };
  }

  /** What a sample of the channel would cost now, by provider (the render's own estimate plus its narration). */
  async estimate(db: Db, guide: EffectiveGuide, fixtureKey: SampleFixtureKey, voice: SampleVoice | null): Promise<SampleEstimate> {
    const { providers } = this.deps;
    const fixture = SAMPLE_FIXTURES[fixtureKey];
    const cast = storyCast(await castIndex(db, guide.channelId), visualPolicy(guide.content.profile));
    const inputs = sampleRenderInputs({ fixture, lines: nominalLines(fixture), guide, cast });
    const e = estimateRender(inputs, providers, fixture.title.text, { ...(this.deps.qaModel ? { qaModel: this.deps.qaModel } : {}), ...(this.deps.aiModel ? { model: this.deps.aiModel } : {}), ...(this.deps.directReview ? { directReview: true } : {}) });
    const narration = voice ? narrationEstimate(linesOf(fixture), voice, providers.voice) : null;
    const unpriced = unpricedImageModel(guide, providers.image);
    const voiceUsd = narration?.usd ?? null;
    const total = voiceUsd === null || e.totalUsd === null || unpriced ? null : roundUsd(voiceUsd + e.totalUsd);
    // The tracks are read outside the caller's transaction (they are the channel's library, not the sample's).
    const tracks = await eligibleTracks(this.deps.db, guide);
    return {
      fixture: fixtureKey,
      story: fixture.title.text,
      shots: inputs.shots.length,
      narrator: !!narratorOf(guide.content.profile),
      guideVersion: guide.version,
      voice: voice?.label ?? null,
      characters: narration?.characters ?? 0,
      usd: { voice: voiceUsd, ai: e.aiUsd, images: e.imagesUsd, total },
      aiCalls: e.aiCalls,
      newImages: e.newImages,
      eligibleTracks: tracks.length,
      notes: [...(voice?.notes ?? []), ...(unpriced ? [unpriced] : []), ...(tracks.length ? [] : ['the channel has no eligible music track: the sample is narration only'])],
    };
  }

  /** The page's reading: the cap, the estimate, why a tap would be refused now, the latest sample. */
  async view(channelRef: string): Promise<SampleView> {
    const { db, providers, ceilingUsd } = this.deps;
    const channel = await findChannel(db, channelRef);
    const project = await this.sampleProject(db, channel.id);
    let estimate: SampleEstimate | null = null;
    let refusal: { code: SampleRefusal; message: string } | null = null;
    const refuse = (code: SampleRefusal, message: string | null | undefined) => (refusal ??= message ? { code, message } : null);
    try {
      const guide = await getEffectiveGuide(db, channel.id);
      refuse('BLOCKED', await this.blocker(channel, guide));
      let voice: SampleVoice | null = null;
      try {
        voice = await this.voiceFor(db, channel, guide, project);
      } catch (err) {
        if (!(err instanceof DomainError)) throw err;
        refuse('BLOCKED', err.message);
      }
      estimate = await this.estimate(db, guide, sampleFixtureOf(guide), voice);
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      refuse('BLOCKED', err.message);
    }
    const busy = await this.busy(db);
    if (busy) refuse(busy.code, busy.message);
    if (estimate) refuse(estimate.usd.total === null ? 'BLOCKED' : 'OVER_CAP', overCap(estimate, sampleCap(undefined, ceilingUsd), ceilingUsd));
    const refused = refusal as { code: SampleRefusal; message: string } | null;
    return {
      channel: { id: channel.id, slug: channel.slug, name: channel.name },
      cap: { defaultUsd: sampleCap(undefined, ceilingUsd), maxUsd: ceilingUsd },
      estimate,
      refused: refused?.message ?? null,
      refusedCode: refused?.code ?? null,
      mock: { ai: providers.ai.info.mock, image: providers.image.info.mock, voice: providers.voice.info.mock, storage: providers.storage.info.mock },
      sample: project ? await this.latest(project.id) : null,
    };
  }

  /** Start a sample (one at a time; a double tap starts one): the job is queued, the view returned. */
  async start(channelRef: string, raw: unknown, actor: string): Promise<SampleView> {
    const body = StartSampleBody.parse(raw ?? {});
    const { db, ceilingUsd } = this.deps;
    const capUsd = sampleCap(body.maxCostUsd, ceilingUsd);
    const channel = await findChannel(db, channelRef);
    const guide = await getEffectiveGuide(db, channel.id);
    const blocked = await this.blocker(channel, guide);
    if (blocked) throw new ConflictError(blocked);
    const fixtureKey = sampleFixtureOf(guide);
    const fixture = SAMPLE_FIXTURES[fixtureKey];
    const job = await db.$transaction(
      async (tx) => {
        // Taps are taken one after another: the second of a double tap finds the first one's job.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${SAMPLE_LOCK}, 0))`;
        const busy = await this.busy(tx);
        if (busy) throw new DomainError(busy.message, 409, busy.code);
        const project = await this.ensureProject(tx, channel, fixtureKey, actor);
        const voice = await sampleVoice(tx, this.deps.providers.voice, project.id);
        const estimate = await this.estimate(tx, guide, fixtureKey, voice);
        const over = overCap(estimate, capUsd, ceilingUsd);
        if (over) throw new DomainError(over, 409, 'OVER_CAP');
        const lv = await tx.languageVersion.findUniqueOrThrow({ where: { projectId_language: { projectId: project.id, language: project.masterLanguage } } });
        const sampleId = randomUUID();
        const input: SampleJobInput = { renderId: sampleId, sample: { channelId: channel.id, fixture: fixtureKey }, maxCostUsd: capUsd, estimateUsd: estimate.usd.total, requestedBy: actor };
        const created = await tx.job.create({ data: { projectId: project.id, languageVersionId: lv.id, type: 'ANIMATION_RENDER', phaseSeq: project.phaseSeq, maxAttempts: this.deps.maxAttempts ?? 3, input: input as unknown as Prisma.InputJsonValue } });
        await tx.projectEvent.create({
          data: { projectId: project.id, jobId: created.id, type: EVENT.JOB_QUEUED, message: `A 30-second sample of ${channel.name} asked for by ${actor}: "${fixture.title.text}", estimate $${(estimate.usd.total ?? 0).toFixed(2)}, cap $${capUsd}`, data: { actor, sampleId, fixture: fixtureKey, estimateUsd: estimate.usd.total, maxCostUsd: capUsd } as Prisma.InputJsonValue },
        });
        return created;
      },
      { timeout: 30_000 },
    );
    await this.deps.projects.jobQueued(job);
    return this.view(channel.id);
  }

  /**
   * The channel's sample project, made on the first sample: a film in the channel, pinned to no guide version (it
   * reads the newest one each time) and archived from the start, so it is on no board, needs no decision and nothing
   * moves it. Its title is the sample's story (the title card shows it); metadata.sample marks it.
   */
  private async ensureProject(tx: Tx, channel: Channel, fixtureKey: SampleFixtureKey, actor: string): Promise<Project> {
    const fixture = SAMPLE_FIXTURES[fixtureKey];
    const story = { title: fixture.title.text, workingTitle: 'A 30-second sample', topic: `${fixture.title.text} (${fixture.period}): a sample of ${channel.name}` };
    const found = await this.sampleProject(tx, channel.id);
    if (found) {
      if (found.title === story.title && found.topic === story.topic) return found;
      return tx.project.update({ where: { id: found.id }, data: story });
    }
    const made = await this.deps.projects.createProject(
      { ...story, description: `A 30-second sample of ${channel.name}, made from the channel page. It is not a video of the channel and needs nothing from you.`, targetMinutesMin: 1, targetMinutesMax: 1 },
      actor,
      { slug: `sample-${channel.slug}`, metadata: { sample: { channelId: channel.id, note: 'A 30-second sample of the channel: made from its page, never published, needs nothing from the owner' } } },
      tx,
    );
    return tx.project.update({ where: { id: made.id }, data: { channelId: channel.id, archivedAt: new Date() } });
  }

  /** The latest sample of the project, read back from its job. */
  private async latest(projectId: string): Promise<SampleRunView | null> {
    const { db } = this.deps;
    const jobs = await db.job.findMany({ where: { projectId, type: 'ANIMATION_RENDER' }, orderBy: { createdAt: 'desc' }, take: 10 });
    const job = jobs.find((j) => isSampleInput(j.input));
    if (!job) return null;
    const input = job.input as Partial<SampleJobInput>;
    const sampleId = String(input.renderId ?? '');
    const [progress, spent] = await Promise.all([
      db.projectEvent.findFirst({ where: { jobId: job.id, type: EVENT.JOB_PROGRESS }, orderBy: { createdAt: 'desc' }, select: { message: true, createdAt: true } }),
      this.spent(sampleId),
    ]);
    const status: SampleStatus = job.status === 'SUCCEEDED' ? 'DONE' : job.status === 'FAILED' || job.status === 'CANCELLED' ? 'FAILED' : job.status === 'RUNNING' ? 'RUNNING' : 'QUEUED';
    const fixture = input.sample?.fixture && input.sample.fixture in SAMPLE_FIXTURES ? input.sample.fixture : null;
    return {
      id: sampleId,
      jobId: job.id,
      status,
      fixture,
      story: fixture ? SAMPLE_FIXTURES[fixture].title.text : null,
      requestedBy: input.requestedBy ?? 'unknown',
      createdAt: job.createdAt.toISOString(),
      startedAt: job.startedAt?.toISOString() ?? null,
      finishedAt: job.completedAt?.toISOString() ?? null,
      maxCostUsd: num(input.maxCostUsd),
      estimateUsd: input.estimateUsd ?? null,
      progress: progress ? { message: progress.message, at: progress.createdAt.toISOString() } : null,
      spentUsd: spent.total,
      error: status === 'FAILED' ? (ownerFailure(job.error) ?? 'It stopped without saying why.') : null,
      errorDetail: job.error,
      retrying: status === 'QUEUED' && job.attempts > 0 && !!job.error,
      result: status === 'DONE' ? resultOf(job, spent) : null,
    };
  }

  /** What the sample's paid calls recorded (every job of it), by provider kind. */
  private async spent(sampleId: string): Promise<{ total: number; voice: number; ai: number; image: number }> {
    if (!sampleId) return { total: 0, voice: 0, ai: 0, image: 0 };
    const rows = await this.deps.db.$queryRaw<{ kind: string; spent: string | null }[]>`
      SELECT pc.kind::text AS kind, SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd))::text AS spent
      FROM provider_calls pc JOIN jobs j ON j.id = pc.job_id
      WHERE j.type = 'ANIMATION_RENDER' AND j.input->>'renderId' = ${sampleId}
      GROUP BY pc.kind`;
    const by = (k: string) => roundUsd(num(rows.find((r) => r.kind === k)?.spent));
    return { total: roundUsd(rows.reduce((n, r) => n + num(r.spent), 0)), voice: by('VOICE'), ai: by('AI'), image: by('IMAGE') };
  }
}

const JobResult = z.object({ assetId: z.string(), report: z.unknown(), captions: z.object({ style: z.string(), words: z.number(), look: CaptionLook.nullable().optional() }).nullable().optional() });

/** The result of a finished sample: its video and its report's facts, in what the page says. */
function resultOf(job: Job, spent: { total: number; voice: number; ai: number; image: number }): SampleResult | null {
  const r = JobResult.safeParse(job.result);
  if (!r.success) return null;
  const report = AnimationRenderReport.safeParse(r.data.report);
  if (!report.success) return null;
  const rep = report.data;
  const presenter = rep.checks.find((c) => c.name === 'presenter');
  return {
    assetId: r.data.assetId,
    videoUrl: `/api/media/${r.data.assetId}`,
    durationSec: Math.round(rep.durationMs / 100) / 10,
    width: rep.width,
    height: rep.height,
    look: { ran: rep.look?.ran ?? false, ok: rep.look?.ok ?? true, threshold: rep.look?.threshold ?? 0, scenes: (rep.look?.scenes ?? []).map((x) => ({ id: x.id, score: x.score, ok: x.ok, issues: x.issues })), notes: rep.look?.notes ?? [] },
    narrator: rep.presenter ? { coverage: rep.presenter.coverage, target: rep.presenter.target, min: rep.presenter.min, ok: presenter?.ok ?? false } : null,
    music: {
      played: !rep.music.narrationOnly,
      cues: rep.music.cues.length,
      coverage: rep.music.coverage,
      note: rep.music.narrationOnly ? 'No music: the channel has no eligible track, so the sample is narration only.' : `${rep.music.cues.length} music cue(s) under ${Math.round(rep.music.coverage * 100)}% of the video.`,
    },
    captions: r.data.captions ?? null,
    checks: rep.checks,
    checksPassed: rep.checksPassed,
    costs: { spentUsd: spent.total, ceilingUsd: rep.costs.ceilingUsd, voiceUsd: spent.voice, aiUsd: spent.ai, imagesUsd: spent.image },
  };
}

