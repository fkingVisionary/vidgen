import { SAY_WHAT_PROFILE } from '@docengine/channel';
import { ChannelProfile, EpisodeSettings, formatOf, formatStoryCount, scaledRuntimeWindow, type CostBasis, type EpisodeSegmentStatus, type JobStatus, type JobType, type JudgeGate } from '@docengine/core';
import type { Database } from '@docengine/database';

/**
 * Rows for the budget and cost-report integration tests (budget.int.test.ts, costs.int.test.ts), seeded directly: an
 * episode with its frame project, story projects with their candidates and STORY segments, jobs, provider calls,
 * Judgements and budget grants. Test code only; nothing in production imports it.
 */

let seq = 0;
const uid = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`;
const json = <T>(v: T) => JSON.parse(JSON.stringify(v)) as object;

export interface SeedChannel {
  channelId: string;
  guideId: string;
}

export interface SeededEpisode {
  episodeId: string;
  frameProjectId: string;
  channel: SeedChannel;
  settings: EpisodeSettings;
}

export interface EpisodeSeedOptions {
  stories?: number;
  storyCapUsd?: number;
  episodeCapUsd?: number;
  orderVersion?: number;
  estimates?: EpisodeSettings['estimates'];
  /** Further settings keys (kept as they are). */
  extraSettings?: Record<string, unknown>;
}

/** An episode of the Say What? format with its frame project (nothing spent, no stories yet). */
export async function seedEpisode(db: Database, channel: SeedChannel, o: EpisodeSeedOptions = {}): Promise<SeededEpisode> {
  const profile = ChannelProfile.parse(SAY_WHAT_PROFILE);
  const format = formatOf(profile, 'ANTHOLOGY');
  const n = o.stories ?? formatStoryCount(format);
  const settings = EpisodeSettings.parse({ format, commissioning: profile.editorial.commissioning, pilot: n < formatStoryCount(format), runtimeMinutes: scaledRuntimeWindow(format, n), research: null, estimates: o.estimates ?? null });
  const frame = await db.project.create({
    data: { slug: `episode-frame-${uid()}`, title: 'The frame (test)', topic: 'The connective parts of a test episode', kind: 'EPISODE_FRAME', status: 'IDEA', phaseSeq: 1, channelId: channel.channelId, channelGuideId: channel.guideId, format: 'ANTHOLOGY' },
  });
  const episode = await db.episode.create({
    data: {
      channelId: channel.channelId,
      channelGuideId: channel.guideId,
      frameProjectId: frame.id,
      status: 'COMMISSIONING',
      theme: 'Things that refused to behave',
      themeKey: `things-that-refused-to-behave-${uid()}`,
      storiesTarget: n,
      settings: json({ ...settings, ...o.extraSettings }),
      storyCapUsd: o.storyCapUsd ?? 16,
      episodeCapUsd: o.episodeCapUsd ?? 110,
      orderVersion: o.orderVersion ?? 1,
      createdBy: 'test',
    },
  });
  await db.project.update({ where: { id: frame.id }, data: { episodeId: episode.id } });
  return { episodeId: episode.id, frameProjectId: frame.id, channel, settings };
}

export interface StorySeedOptions {
  /** The candidate key: K1, K2, … */
  key: string;
  title?: string;
  commissionScore?: number;
  archived?: boolean;
  /** Its STORY segment, if it is in an order. */
  segment?: { segmentKey: string; position: number; status?: EpisodeSegmentStatus; orderVersion?: number };
}

/** A story project of the episode, with its ACCEPTED candidate and, when asked, its STORY segment. */
export async function seedStory(db: Database, ep: SeededEpisode, o: StorySeedOptions): Promise<{ projectId: string; candidateId: string }> {
  const title = o.title ?? `The story of ${o.key}`;
  const project = await db.project.create({
    data: {
      slug: `episode-story-${uid()}`,
      title,
      topic: `A test story (${o.key})`,
      kind: 'EPISODE_STORY',
      status: 'RESEARCHING',
      phaseSeq: 1,
      channelId: ep.channel.channelId,
      channelGuideId: ep.channel.guideId,
      format: 'ANTHOLOGY',
      episodeId: ep.episodeId,
      archivedAt: o.archived ? new Date() : null,
    },
  });
  const candidate = await db.episodeCandidate.create({
    data: {
      episodeId: ep.episodeId,
      candidateKey: o.key,
      storyKey: `story-${o.key.toLowerCase()}-${uid()}`,
      status: o.archived ? 'RESERVE' : 'ACCEPTED',
      title,
      subjectKey: `test, ${o.key}`,
      hook: 'A hook (test).',
      premise: 'A premise (test).',
      angle: 'An angle (test).',
      evidenceNotes: 'Evidence notes (test).',
      subject: 'strange human stories',
      era: '1950s',
      region: 'France',
      tone: 'MYSTERY',
      pitchScores: {},
      pitchScore: 7,
      rank: Number(o.key.slice(1)) || 1,
      projectId: project.id,
      commissionScore: o.commissionScore ?? 7.5,
    },
  });
  if (o.segment) {
    await db.episodeSegment.create({
      data: {
        episodeId: ep.episodeId,
        orderVersion: o.segment.orderVersion ?? 1,
        position: o.segment.position,
        role: 'STORY',
        segmentKey: o.segment.segmentKey,
        storyProjectId: project.id,
        candidateId: candidate.id,
        plannedSec: { min: 240, max: 420 },
        status: o.segment.status ?? 'PLANNED',
      },
    });
  }
  return { projectId: project.id, candidateId: candidate.id };
}

/** A job of a project, with its start and completion times. */
export async function seedJob(db: Database, projectId: string, type: JobType, o: { startedAt?: Date | null; completedAt?: Date | null; status?: JobStatus } = {}): Promise<string> {
  const row = await db.job.create({ data: { projectId, type, phaseSeq: 1, status: o.status ?? 'SUCCEEDED', startedAt: o.startedAt ?? null, completedAt: o.completedAt ?? null } });
  return row.id;
}

export interface CallSeed {
  projectId: string | null;
  jobId?: string | null;
  /** request.task */
  task?: string;
  operation?: string;
  actualUsd?: number | null;
  estimatedUsd?: number | null;
  basis?: CostBasis | null;
  /** response.reported: the vendor's own usage figures. */
  reported?: { name: string; quantity: number }[];
  /** request.effort */
  effort?: string;
}

/** One provider call, as the ledger records it. */
export async function seedCall(db: Database, o: CallSeed): Promise<string> {
  const basis = o.basis !== undefined ? o.basis : o.actualUsd != null ? 'VENDOR_REPORTED' : o.estimatedUsd != null ? 'ESTIMATED' : 'UNPRICED';
  const row = await db.providerCall.create({
    data: {
      projectId: o.projectId,
      jobId: o.jobId ?? null,
      kind: 'AI',
      provider: 'test-provider',
      operation: o.operation ?? 'generate',
      status: 'SUCCEEDED',
      request: json({ ...(o.task ? { task: o.task } : {}), ...(o.effort ? { effort: o.effort } : {}) }),
      response: json({ reported: o.reported ?? [] }),
      estimatedCostUsd: o.estimatedUsd ?? null,
      actualCostUsd: o.actualUsd ?? null,
      costBasis: basis,
      completedAt: new Date(),
    },
  });
  return row.id;
}

/** A Judgement recorded from a provider call. */
export async function seedJudgement(db: Database, projectId: string, gate: JudgeGate, providerCallId: string | null): Promise<string> {
  const row = await db.judgement.create({
    data: { projectId, gate, artifactKind: 'test', artifactId: projectId, verdict: 'PASS', summary: 'Fine (test).', rubricVersion: 'test.1', rubric: {}, providerCallId, autonomyLevel: 'L1' },
  });
  return row.id;
}

/** An EPISODE_BUDGET_GRANTED event on the frame project. */
export async function seedGrant(db: Database, ep: SeededEpisode, data: Record<string, unknown>): Promise<string> {
  const row = await db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: 'EPISODE_BUDGET_GRANTED', message: 'A budget grant (test)', data: json(data) } });
  return row.id;
}
