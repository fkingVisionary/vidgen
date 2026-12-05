import { randomUUID } from 'node:crypto';
import { SAMPLE_BLOCKING_JOBS, findChannel, getEffectiveGuide, narrationEstimate, sampleVoice, type EffectiveGuide, type SampleVoice } from '@docengine/animation';
import { roundUsd } from '@docengine/core';
import type { Channel, Database, Job, JobType, Prisma, Project, Tx } from '@docengine/database';
import { TITLE_FLASH_MAX_PEOPLE, TITLE_PREVIEW_CAP_USD, TITLE_PREVIEW_MAX_CHARS, isTitlePreviewInput, libraryCastOf, titlePreviewLines, titlePreviewSoundsUsd, type TitlePreviewRequest } from '@docengine/episode-media';
import { ConflictError, DomainError, EVENT, type ProjectService } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { effectiveConfig, familyCurrent, libraryDefault, profileLabel, profileRef } from '@docengine/voice';
import { z } from 'zod';

/**
 * The title intro preview on a channel's Sample page (SW-033): the title flash of a title the owner types, or picks
 * from the channel's topic ideas, narrated with the channel's real voice, before any episode exists. Queued as an
 * EPISODE_FRAME_RENDER job of the channel's sample project (input `titlePreview`), which the frame render stage hands
 * to its preview (modules/episode-media/src/frame-render-preview.ts). Its people and props are the channel library's.
 *
 * Its own cap (TITLE_PREVIEW_CAP_USD, US$0.50): the title's narration and at most three sounds, a few cents. Refused
 * with 409 in plain words while a sample, a preview or any render runs (one tap at a time across samples and
 * previews: they take the same lock), where the episode stages are not run here, on a paused or archived channel,
 * where the channel has no voice, where real narration would be kept in memory, and where it cannot be priced or is
 * expected to pass its cap. A title that is empty or too long is a 400.
 */

type Db = Database | Tx;

/** The lock a sample's tap takes too: a sample and a preview never start together. */
const SAMPLE_LOCK = 'docengine:channel-sample';
/** What the estimate counts before a title is typed: a title of this many characters. */
const NOMINAL_TITLE = 'The Money That Stopped Working';
/** At most this many of the channel's topic ideas are offered. */
const MAX_TOPICS = 10;

export const StartTitlePreviewBody = z.strictObject({ title: z.string().trim().min(1, 'Type a title first').max(TITLE_PREVIEW_MAX_CHARS, `A title is at most ${TITLE_PREVIEW_MAX_CHARS} characters`), maxCostUsd: z.number().positive().optional() });

export interface TitlePreviewEstimate {
  /** The title it was counted for. */
  title: string;
  voice: string | null;
  characters: number;
  /** USD by part (null: no price); the total is null when any part is. The sounds are counted as if none were kept yet. */
  usd: { voice: number | null; sounds: number | null; total: number | null };
  notes: string[];
}

export type TitlePreviewStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED';
export type TitlePreviewRefusal = 'BLOCKED' | 'PREVIEW_RUNNING' | 'SAMPLE_RUNNING' | 'RENDER_RUNNING' | 'OVER_CAP';

export interface TitlePreviewResult {
  assetId: string;
  videoUrl: string;
  durationSec: number;
  theme: { key: string; reason: string };
  characters: string[];
  props: string[];
  sounds: { placed: number; missing: number; levelsOk: boolean | null };
  loudness: { integratedLufs: number; truePeakDb: number } | null;
  castNotes: string[];
}

export interface TitlePreviewRunView {
  id: string;
  jobId: string;
  status: TitlePreviewStatus;
  title: string;
  requestedBy: string;
  createdAt: string;
  finishedAt: string | null;
  maxCostUsd: number;
  estimateUsd: number | null;
  progress: { message: string; at: string } | null;
  spentUsd: number;
  error: string | null;
  result: TitlePreviewResult | null;
}

export interface TitlePreviewView {
  channel: { id: string; slug: string; name: string };
  capUsd: number;
  maxChars: number;
  estimate: TitlePreviewEstimate | null;
  /** The channel's stored topic ideas (none are made here). */
  topics: string[];
  /** The library's people who can run in a flash (an approved walk pose, never a real person), and its approved props. */
  cast: { people: number; props: number };
  refused: string | null;
  refusedCode: TitlePreviewRefusal | null;
  mock: { voice: boolean; storage: boolean };
  preview: TitlePreviewRunView | null;
}

export interface TitlePreviewServiceDeps {
  db: Database;
  projects: ProjectService;
  providers: ProviderSet;
  /** The EPISODE_FRAME_RENDER stage is real here (EPISODES_ENABLED): else a preview is refused. */
  realStage: boolean;
  maxAttempts?: number;
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

export class TitlePreviewService {
  constructor(private readonly deps: TitlePreviewServiceDeps) {}

  private sampleProject(db: Db, channelId: string): Promise<Project | null> {
    return db.project.findFirst({ where: { channelId, metadata: { path: ['sample', 'channelId'], equals: channelId } }, orderBy: { createdAt: 'asc' } });
  }

  /** The job in the way now, in plain words (null: none). */
  private async busy(db: Db): Promise<{ code: TitlePreviewRefusal; message: string } | null> {
    const job = await db.job.findFirst({ where: { type: { in: [...SAMPLE_BLOCKING_JOBS] }, status: { in: ['QUEUED', 'RUNNING'] } }, orderBy: { createdAt: 'asc' }, select: { type: true, input: true, project: { select: { title: true } } } });
    if (!job) return null;
    if (job.type === 'EPISODE_FRAME_RENDER' && isTitlePreviewInput(job.input)) return { code: 'PREVIEW_RUNNING', message: 'A title preview is already being made. Wait for it to finish: one at a time.' };
    if (job.type === 'ANIMATION_RENDER' && (job.input as { sample?: unknown } | null)?.sample) return { code: 'SAMPLE_RUNNING', message: 'A sample is being made right now. The title preview waits until it is done: try again in a moment.' };
    if (job.type === 'ANIMATION_RENDER') return { code: 'RENDER_RUNNING', message: `"${job.project.title}" is being rendered right now. The preview waits until no video is rendering, so it never slows real work down: try again once it is done.` };
    return { code: 'RENDER_RUNNING', message: 'An episode is being put together right now. The preview waits until that is done: try again once it is finished.' };
  }

  private blocker(channel: Channel): string | null {
    const { providers } = this.deps;
    if (!this.deps.realStage) return 'The title preview is drawn by the episode stages, and this server does not run them (episodes are switched off here).';
    if (channel.status === 'PAUSED') return `${channel.name} is paused: nothing is made for it, a preview included. Resume the channel first.`;
    if (channel.status === 'ARCHIVED') return `${channel.name} is archived: nothing is made for it.`;
    if (!providers.voice.info.mock && providers.storage.info.mock) return 'A preview with the real voice needs durable storage, and this server keeps files in memory (they would be lost, and paid for, on a restart).';
    return null;
  }

  /** The channel's voice as the sample project narrates (the sample service's rule), read only. */
  private async voiceFor(db: Db, channel: Channel, guide: EffectiveGuide, project: Project | null): Promise<SampleVoice> {
    const { voice } = this.deps.providers;
    if (project) return sampleVoice(db, voice, project.id);
    const version = channel.voiceProfileFamilyId ? await familyCurrent(db, channel.voiceProfileFamilyId) : guide.content.profile.voice.requireExplicit ? null : await libraryDefault(db, voice, 'en', { create: false, actor: 'title-preview' });
    if (!version) throw new ConflictError(`${channel.name} has no voice to narrate with yet: set the channel's voice first`);
    const label = profileLabel(profileRef(version));
    const effective = effectiveConfig(version, [], voice).effective;
    if (version.provider === voice.info.name) return { effective, label, mock: voice.info.mock, notes: [] };
    if (!voice.info.mock) throw new ConflictError(`Profile ${version.name} v${version.version} is for ${version.provider}; the configured voice provider is ${voice.info.name}`);
    return { effective: { ...effective, provider: voice.info.name, voiceId: voice.defaults.voiceId ?? effective.voiceId, model: voice.defaults.model, outputFormat: voice.defaults.outputFormat, providerSettings: voice.normalizeSettings({}).settings }, label, mock: true, notes: [`MOCK voice: placeholder audio in place of ${label}`] };
  }

  /** What a preview of `title` would cost now: its narration's characters at the voice's price, and the three sounds. */
  estimate(title: string, voice: SampleVoice | null): TitlePreviewEstimate {
    const { providers } = this.deps;
    const narration = voice ? narrationEstimate(titlePreviewLines(title), voice, providers.voice) : null;
    const sounds = titlePreviewSoundsUsd(providers.voice);
    const voiceUsd = narration?.usd ?? null;
    const total = voiceUsd === null || sounds === null ? null : roundUsd(voiceUsd + sounds);
    return {
      title,
      voice: voice?.label ?? null,
      characters: narration?.characters ?? 0,
      usd: { voice: voiceUsd, sounds, total },
      notes: [...(voice?.notes ?? []), ...(providers.voice.soundEffect ? [] : ['the voice provider makes no sound effects: the flash is silent but for the voice'])],
    };
  }

  private overCap(e: TitlePreviewEstimate, capUsd: number): string | null {
    if (e.usd.total === null) return `The preview cannot be priced (${e.usd.voice === null ? 'the voice' : 'the sound effects'} has no price): a preview whose spend cannot be bounded is not started.`;
    if (e.usd.total > capUsd) return `This preview is expected to cost about $${e.usd.total.toFixed(2)}, more than its $${capUsd} limit.`;
    return null;
  }

  private async topics(channelId: string): Promise<string[]> {
    const row = await this.deps.db.channelTopicIdeas.findUnique({ where: { channelId }, select: { topics: true } });
    // A channel with an era policy stores each topic with its era (ERA-1): the topic is what is read here.
    const topics = z.array(z.union([z.string(), z.object({ topic: z.string() }).transform((t) => t.topic)])).safeParse(row?.topics).data ?? [];
    return topics.filter((t) => t.trim() && t.length <= TITLE_PREVIEW_MAX_CHARS).slice(0, MAX_TOPICS);
  }

  private async castCounts(channelId: string): Promise<{ people: number; props: number }> {
    const library = await libraryCastOf(this.deps.db, channelId);
    const group = library.groups[0]!;
    return { people: Math.min(TITLE_FLASH_MAX_PEOPLE, group.characters.filter((c) => c.basis !== 'REAL_LABELLED' && !!c.poses.walk).length), props: group.props.length };
  }

  /** The page's reading: the cap, the estimate for `title` (or a nominal one), the topic ideas, why a tap would be refused, the latest preview. */
  async view(channelRef: string, title?: string): Promise<TitlePreviewView> {
    const { db, providers } = this.deps;
    const channel = await findChannel(db, channelRef);
    const project = await this.sampleProject(db, channel.id);
    let estimate: TitlePreviewEstimate | null = null;
    let refusal: { code: TitlePreviewRefusal; message: string } | null = null;
    const refuse = (code: TitlePreviewRefusal, message: string | null | undefined) => (refusal ??= message ? { code, message } : null);
    refuse('BLOCKED', this.blocker(channel));
    try {
      const guide = await getEffectiveGuide(db, channel.id);
      let voice: SampleVoice | null = null;
      try {
        voice = await this.voiceFor(db, channel, guide, project);
      } catch (err) {
        if (!(err instanceof DomainError)) throw err;
        refuse('BLOCKED', err.message);
      }
      estimate = this.estimate(title?.trim() || NOMINAL_TITLE, voice);
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      refuse('BLOCKED', err.message);
    }
    const busy = await this.busy(db);
    if (busy) refuse(busy.code, busy.message);
    if (estimate) refuse(estimate.usd.total === null ? 'BLOCKED' : 'OVER_CAP', this.overCap(estimate, TITLE_PREVIEW_CAP_USD));
    const refused = refusal as { code: TitlePreviewRefusal; message: string } | null;
    return {
      channel: { id: channel.id, slug: channel.slug, name: channel.name },
      capUsd: TITLE_PREVIEW_CAP_USD,
      maxChars: TITLE_PREVIEW_MAX_CHARS,
      estimate,
      topics: await this.topics(channel.id),
      cast: await this.castCounts(channel.id),
      refused: refused?.message ?? null,
      refusedCode: refused?.code ?? null,
      mock: { voice: providers.voice.info.mock, storage: providers.storage.info.mock },
      preview: project ? await this.latest(project.id) : null,
    };
  }

  /** Start a preview (one at a time, with samples too): the job is queued, the view returned. */
  async start(channelRef: string, raw: unknown, actor: string): Promise<TitlePreviewView> {
    const parsed = StartTitlePreviewBody.safeParse(raw ?? {});
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message ?? 'The title cannot be read', 400, 'BAD_TITLE');
    const { title } = parsed.data;
    const capUsd = parsed.data.maxCostUsd ?? TITLE_PREVIEW_CAP_USD;
    if (capUsd > TITLE_PREVIEW_CAP_USD) throw new DomainError(`A title preview may spend at most $${TITLE_PREVIEW_CAP_USD}.`, 400, 'CAP_ABOVE_LIMIT');
    const { db } = this.deps;
    const channel = await findChannel(db, channelRef);
    const blocked = this.blocker(channel);
    if (blocked) throw new ConflictError(blocked);
    const guide = await getEffectiveGuide(db, channel.id);
    const job = await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${SAMPLE_LOCK}, 0))`;
        const busy = await this.busy(tx);
        if (busy) throw new DomainError(busy.message, 409, busy.code);
        const project = await this.ensureProject(tx, channel, actor);
        const estimate = this.estimate(title, await this.voiceFor(tx, channel, guide, project));
        const over = this.overCap(estimate, capUsd);
        if (over) throw new DomainError(over, 409, 'OVER_CAP');
        const lv = await tx.languageVersion.findUniqueOrThrow({ where: { projectId_language: { projectId: project.id, language: project.masterLanguage } } });
        const request: TitlePreviewRequest = { previewId: randomUUID(), channelId: channel.id, title, maxCostUsd: capUsd, estimateUsd: estimate.usd.total, requestedBy: actor };
        const created = await tx.job.create({ data: { projectId: project.id, languageVersionId: lv.id, type: 'EPISODE_FRAME_RENDER' satisfies JobType, phaseSeq: project.phaseSeq, maxAttempts: this.deps.maxAttempts ?? 3, input: { titlePreview: request } as unknown as Prisma.InputJsonValue } });
        await tx.projectEvent.create({
          data: { projectId: project.id, jobId: created.id, type: EVENT.JOB_QUEUED, message: `A title intro preview of ${channel.name} asked for by ${actor}: "${title}", estimate $${(estimate.usd.total ?? 0).toFixed(3)}, cap $${capUsd}`, data: { actor, previewId: request.previewId, estimateUsd: estimate.usd.total, maxCostUsd: capUsd } as Prisma.InputJsonValue },
        });
        return created;
      },
      { timeout: 30_000 },
    );
    await this.deps.projects.jobQueued(job);
    return this.view(channel.id, title);
  }

  /** The channel's sample project (the sample service's; made here as it makes it when no sample was made yet). */
  private async ensureProject(tx: Tx, channel: Channel, actor: string): Promise<Project> {
    const found = await this.sampleProject(tx, channel.id);
    if (found) return found;
    const made = await this.deps.projects.createProject(
      { title: `${channel.name}: title intro preview`, workingTitle: 'A title intro preview', topic: `A title intro preview of ${channel.name}`, description: `Samples and title previews of ${channel.name}, made from the channel page. It is not a video of the channel and needs nothing from you.`, targetMinutesMin: 1, targetMinutesMax: 1 },
      actor,
      { slug: `sample-${channel.slug}`, metadata: { sample: { channelId: channel.id, note: 'Samples and title previews of the channel: made from its page, never published, need nothing from the owner' } } },
      tx,
    );
    return tx.project.update({ where: { id: made.id }, data: { channelId: channel.id, archivedAt: new Date() } });
  }

  /** The latest preview of the project, read back from its job. */
  private async latest(projectId: string): Promise<TitlePreviewRunView | null> {
    const { db } = this.deps;
    const jobs = await db.job.findMany({ where: { projectId, type: 'EPISODE_FRAME_RENDER' }, orderBy: { createdAt: 'desc' }, take: 10 });
    const job = jobs.find((j) => isTitlePreviewInput(j.input));
    if (!job) return null;
    const input = (job.input as { titlePreview: Partial<TitlePreviewRequest> }).titlePreview;
    const [progress, spent] = await Promise.all([
      db.projectEvent.findFirst({ where: { jobId: job.id, type: EVENT.JOB_PROGRESS }, orderBy: { createdAt: 'desc' }, select: { message: true, createdAt: true } }),
      db.$queryRaw<{ spent: string | null }[]>`SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd))::text AS spent FROM provider_calls WHERE job_id = ${job.id}::uuid`,
    ]);
    const status: TitlePreviewStatus = job.status === 'SUCCEEDED' ? 'DONE' : job.status === 'FAILED' || job.status === 'CANCELLED' ? 'FAILED' : job.status === 'RUNNING' ? 'RUNNING' : 'QUEUED';
    return {
      id: String(input.previewId ?? ''),
      jobId: job.id,
      status,
      title: String(input.title ?? ''),
      requestedBy: input.requestedBy ?? 'unknown',
      createdAt: job.createdAt.toISOString(),
      finishedAt: job.completedAt?.toISOString() ?? null,
      maxCostUsd: num(input.maxCostUsd),
      estimateUsd: input.estimateUsd ?? null,
      progress: progress ? { message: progress.message, at: progress.createdAt.toISOString() } : null,
      spentUsd: roundUsd(num(spent[0]?.spent)),
      error: status === 'FAILED' ? `It stopped: ${(job.error ?? 'without saying why').replace(/^Error: /, '')}` : null,
      result: status === 'DONE' ? resultOf(job) : null,
    };
  }
}

const PreviewResult = z.object({
  assetId: z.string(),
  report: z.looseObject({
    durationMs: z.number(),
    theme: z.looseObject({ key: z.string(), reason: z.string() }),
    characters: z.array(z.looseObject({ name: z.string() })),
    props: z.array(z.looseObject({ name: z.string() })),
    castNotes: z.array(z.string()).default([]),
    sounds: z.looseObject({ placed: z.number(), missing: z.array(z.unknown()), levelsOk: z.boolean().nullable() }),
    loudness: z.looseObject({ integratedLufs: z.number(), truePeakDb: z.number() }).nullable().default(null),
  }),
});

function resultOf(job: Job): TitlePreviewResult | null {
  const r = PreviewResult.safeParse(job.result);
  if (!r.success) return null;
  const rep = r.data.report;
  return {
    assetId: r.data.assetId,
    videoUrl: `/api/media/${r.data.assetId}`,
    durationSec: Math.round(rep.durationMs / 100) / 10,
    theme: { key: rep.theme.key, reason: rep.theme.reason },
    characters: rep.characters.map((c) => c.name),
    props: rep.props.map((p) => p.name),
    sounds: { placed: rep.sounds.placed, missing: rep.sounds.missing.length, levelsOk: rep.sounds.levelsOk },
    loudness: rep.loudness ? { integratedLufs: rep.loudness.integratedLufs, truePeakDb: rep.loudness.truePeakDb } : null,
    castNotes: rep.castNotes,
  };
}
