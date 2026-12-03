import {
  GenerateIdeasInput,
  IdeaDecisionInput,
  IdeaRisk,
  IdeaScores,
  ideaScore,
  type IdeaBatchView,
  type IdeaView,
  type InboxVideoView,
  type InboxView,
} from '@docengine/core';
import { libraryCaller, setProjectChannel } from '@docengine/animation';
import { ChannelConfigError, channelConfigById, configScriptStyle, resolveChannelConfig } from '@docengine/channel';
import type { ChannelIdea, Database, IdeaBatch, Prisma } from '@docengine/database';
import { ConflictError, NotFoundError, silentLogger, type Logger, type ProjectService } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { z } from 'zod';
import { toPackageView } from './packaging.ts';

/**
 * The Ideas agent and Gate 1 (STUDIO_PLAN §2–§3). A channel's agent pitches
 * ideas for its next long videos — from the channel's niche, script style,
 * rules and its whole history (every idea it pitched, every decision with its
 * reason, every video it made) — scored on interest, evidence, fit and
 * novelty. Repeats of the history are dropped by code. The person approves
 * or denies each one (a denial's reason is a lesson for the next batch); an
 * approved idea becomes a project of the channel, pinned to the channel's
 * newest guide version, and its research starts. The agent reads the channel
 * as it is now (its newest guide version, read strictly: a guide that cannot
 * be read fails the batch with the reason). At L1 the Judge then decides
 * every gate up to the finished video.
 */

export const IDEAS_TASK = 'studio.ideas';
export const IDEAS_PROMPT_VERSION = 'studio-ideas-1.0-2026-12-07';
const IDEAS_MAX_TOKENS = 16_000;
/** A batch still RUNNING after this long is taken as failed (the process stopped under it). */
const STALE_BATCH_MS = 15 * 60_000;
/** Title/premise word overlap at which an idea repeats one in the channel's history. */
const DUPLICATE_OVERLAP = 0.5;

const IdeaOutput = z
  .object({
    title: z.string().trim().min(3).max(120),
    hook: z.string().trim().min(10).max(600),
    premise: z.string().trim().min(20).max(1200),
    angle: z.string().trim().min(10).max(600),
    whyNow: z.string().trim().max(400).nullable(),
    thumbnail: z.string().trim().max(400),
    evidenceNotes: z.string().trim().min(10).max(1200),
    risks: z.array(IdeaRisk).max(5),
    scores: IdeaScores,
  })
  .strict();
export const IdeasOutput = z.object({ ideas: z.array(IdeaOutput).min(1).max(12) }).strict();
export type IdeasOutput = z.infer<typeof IdeasOutput>;

export interface IdeasDeps {
  db: Database;
  providers: Pick<ProviderSet, 'ai'>;
  projects: Pick<ProjectService, 'createProject' | 'enqueueJob'>;
  /** The model the Ideas agent uses (unset: the provider's default). */
  model?: string;
  logger?: Logger;
  /** Called once an approved idea's project has started (the autopilot looks at it). */
  onStarted?: (projectId: string) => void;
}

export function ideasSystemPrompt(): string {
  return `You are the Ideas agent of one YouTube channel: you pitch the channel's next long videos to its owner, who approves or denies each one.

WHAT MAKES A GOOD IDEA FOR THIS CHANNEL
- A real story with people who want something, a decision, a turn and a consequence: not a topic ("the history of X") but a story ("how one bad bet on X ruined a city").
- A hook a viewer feels in the first fifteen seconds: an absurd price, a paradox, a disaster, a question nobody asks.
- Enough documented history to tell it honestly at the channel's length: primary records, solid historians. Say what the record is likely to support and where it is thin; never invent sources.
- Fits the channel's niche, its script style and its rules; feels like this channel, not any channel.
- Fresh: not a repeat of the channel's own videos or ideas (listed below), and not just the most obvious take on a famous subject; if the subject is famous, the angle must be new.
- Varied across the batch: different eras, places and kinds of story.

LEARN FROM THE OWNER
- Every idea the owner denied, with the reason, is listed: never pitch that again, and take the reason as a rule (if they said "too dark", pitch fewer dark stories).
- Ideas they approved show what they like: pitch more like those, never the same subject.

SCORE HONESTLY (0–10, a 9 or 10 is rare)
- interest: would this channel's audience click the title and thumbnail, and stay?
- evidence: is it documented well enough to tell at this length without guessing?
- fit: does it fit the niche, the script style and the rules?
- novelty: is it fresh against the channel's history and the obvious takes?
Flag risks: SENSITIVE_TOPIC, THIN_SOURCES, REAL_PEOPLE (real people who are portrayed), CONTESTED_HISTORY, OVERDONE.

For each idea: a title as it would appear on YouTube (curious and specific, never a lie or a bait it cannot pay off), the hook (the first seconds), the premise (what the video tells, a paragraph), the angle (what makes it this channel's), why now (optional), the thumbnail in words, evidence notes, risks and scores.`;
}

export interface IdeasPromptInput {
  channel: { name: string; niche: string | null };
  style: { label: string; summary: string };
  minutes: { min: number; max: number };
  rules: string[];
  count: number;
  history: { title: string; status: string; reason: string | null }[];
  made: string[];
}

export function ideasPrompt(a: IdeasPromptInput): string {
  const denied = a.history.filter((h) => h.status === 'DENIED');
  const liked = a.history.filter((h) => h.status === 'APPROVED' || h.status === 'STARTED');
  const open = a.history.filter((h) => h.status === 'PITCHED');
  return [
    `CHANNEL: ${a.channel.name}${a.channel.niche ? ` — ${a.channel.niche}` : ''}`,
    `SCRIPT STYLE: ${a.style.label}: ${a.style.summary}`,
    `LENGTH: long videos of ${a.minutes.min}–${a.minutes.max} minutes.`,
    a.rules.length ? `THE CHANNEL'S RULES:\n${a.rules.map((r) => `- ${r}`).join('\n')}` : null,
    '',
    `VIDEOS THE CHANNEL HAS MADE OR IS MAKING (never repeat):\n${a.made.length ? a.made.map((t) => `- ${t}`).join('\n') : '- none yet'}`,
    `IDEAS THE OWNER DENIED (never pitch again; learn from the reasons):\n${denied.length ? denied.map((h) => `- ${h.title}${h.reason ? ` — reason: ${h.reason}` : ''}`).join('\n') : '- none yet'}`,
    `IDEAS THE OWNER APPROVED (pitch more like these, never the same subject):\n${liked.length ? liked.map((h) => `- ${h.title}${h.reason ? ` — note: ${h.reason}` : ''}`).join('\n') : '- none yet'}`,
    open.length ? `IDEAS ALREADY WAITING FOR THE OWNER (do not repeat):\n${open.map((h) => `- ${h.title}`).join('\n')}` : null,
    '',
    `Pitch ${a.count} new ideas.`,
  ]
    .filter((x): x is string => x !== null)
    .join('\n');
}

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'to', 'how', 'why', 'what', 'when', 'who', 'that', 'this', 'with', 'for', 'from', 'was', 'were', 'is', 'it', 'its', 'by', 'at', 'as', 'one', 'into', 'their', 'they']);
/** The content words of a text (lower case, no stop words, no plurals' s). */
export function ideaWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9 ]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
      .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w)),
  );
}

/** Whether an idea's title repeats one of the titles given (word overlap of the shorter one). */
export function repeats(title: string, known: readonly string[]): string | null {
  const a = ideaWords(title);
  if (!a.size) return null;
  for (const k of known) {
    const b = ideaWords(k);
    if (!b.size) continue;
    const shared = [...a].filter((w) => b.has(w)).length;
    // Two content words at least (one shared word is a theme, not a repeat: two different bubbles are two stories).
    if (shared >= Math.min(2, a.size, b.size) && shared / Math.min(a.size, b.size) >= DUPLICATE_OVERLAP && (shared >= 2 || a.size === 1 && b.size === 1)) return k;
  }
  return null;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toIdeaView(row: ChannelIdea & { channel: { id: string; slug: string; name: string } }): IdeaView {
  const scores = IdeaScores.safeParse(row.scores);
  const risks = z.array(IdeaRisk).safeParse(row.risks);
  return {
    id: row.id,
    channel: { id: row.channel.id, slug: row.channel.slug, name: row.channel.name },
    batchId: row.batchId,
    status: row.status,
    title: row.title,
    hook: row.hook,
    premise: row.premise,
    angle: row.angle,
    whyNow: row.whyNow,
    thumbnail: row.thumbnail,
    evidenceNotes: row.evidenceNotes,
    risks: risks.success ? risks.data : [],
    scores: scores.success ? scores.data : { interest: 0, evidence: 0, fit: 0, novelty: 0 },
    score: row.score,
    targetMinutesMin: row.targetMinutesMin,
    targetMinutesMax: row.targetMinutesMax,
    decidedBy: row.decidedBy,
    decidedAt: iso(row.decidedAt),
    reason: row.reason,
    projectId: row.projectId,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toBatchView(row: IdeaBatch): IdeaBatchView {
  return {
    id: row.id,
    channelId: row.channelId,
    status: (['RUNNING', 'SUCCEEDED', 'FAILED'].includes(row.status) ? row.status : 'FAILED') as IdeaBatchView['status'],
    requested: row.requested,
    pitched: row.pitched,
    duplicates: row.duplicates,
    requestedBy: row.requestedBy,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    finishedAt: iso(row.finishedAt),
  };
}

const channelSelect = { select: { id: true, slug: true, name: true } } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class IdeasService {
  private readonly logger: Logger;
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly deps: IdeasDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  private async channel(ref: string) {
    const { db } = this.deps;
    const channel = UUID.test(ref) ? await db.channel.findUnique({ where: { id: ref } }) : await db.channel.findUnique({ where: { slug: ref } });
    if (!channel) throw new NotFoundError('Channel', ref);
    return channel;
  }

  /** Starts a batch of the channel's Ideas agent (one model call, in the background); 409 while one is running. */
  async generate(channelRef: string, raw: GenerateIdeasInput, actor: string): Promise<IdeaBatchView> {
    const input = GenerateIdeasInput.parse(raw ?? {});
    const { db } = this.deps;
    const channel = await this.channel(channelRef);
    await db.ideaBatch.updateMany({ where: { channelId: channel.id, status: 'RUNNING', createdAt: { lt: new Date(Date.now() - STALE_BATCH_MS) } }, data: { status: 'FAILED', error: 'stopped (the process restarted under it)', finishedAt: new Date() } });
    if (await db.ideaBatch.findFirst({ where: { channelId: channel.id, status: 'RUNNING' }, select: { id: true } })) throw new ConflictError(`${channel.name}'s Ideas agent is already working on a batch`);
    const batch = await db.ideaBatch.create({ data: { channelId: channel.id, requested: input.count, requestedBy: actor } });
    const work = this.run(batch.id, channel.id, input.count).catch((err: unknown) => this.logger.error({ batchId: batch.id, err: err instanceof Error ? err.message : String(err) }, 'ideas batch crashed'));
    this.running.add(work);
    void work.finally(() => this.running.delete(work));
    return toBatchView(batch);
  }

  /** Resolves once no batch is running (tests, shutdown). */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  private async run(batchId: string, channelId: string, count: number): Promise<void> {
    const { db, providers } = this.deps;
    try {
      const config = await channelConfigById(db, channelId);
      const channel = config.channel!;
      const style = configScriptStyle(config);
      const rules = (config.guide?.content.rules ?? []).filter((r) => r.area === 'writing' || r.area === 'other').map((r) => r.text);
      const history = await db.channelIdea.findMany({ where: { channelId }, orderBy: { createdAt: 'desc' }, take: 200, select: { title: true, status: true, reason: true } });
      const made = (await db.project.findMany({ where: { channelId }, orderBy: { createdAt: 'desc' }, take: 200, select: { title: true } })).map((p) => p.title);
      const content = ideasPrompt({ channel: { name: channel.name, niche: channel.niche }, style: { label: style.label, summary: style.summary }, minutes: { min: channel.targetMinutesMin, max: channel.targetMinutesMax }, rules, count, history, made });
      let callId: string | null = null;
      const call = libraryCaller(db, providers as ProviderSet, {});
      const r = await call(
        'ai',
        'generateObject',
        () =>
          providers.ai.generateObject({
            task: IDEAS_TASK,
            schema: IdeasOutput,
            schemaName: 'ChannelIdeas',
            system: ideasSystemPrompt(),
            messages: [{ role: 'user', content }],
            effort: 'medium',
            maxTokens: IDEAS_MAX_TOKENS,
            ...(this.deps.model ? { model: this.deps.model } : {}),
          }),
        { request: { task: IDEAS_TASK, channel: channel.slug, count, promptVersion: IDEAS_PROMPT_VERSION }, summarize: (x) => ({ ideas: x.object.ideas.length }), onRecorded: (id) => (callId = id) },
      );
      const known = [...made, ...history.map((h) => h.title)];
      let duplicates = 0;
      const fresh: IdeasOutput['ideas'] = [];
      for (const idea of r.object.ideas) {
        if (repeats(idea.title, [...known, ...fresh.map((f) => f.title)])) {
          duplicates++;
          continue;
        }
        fresh.push(idea);
      }
      await db.$transaction(async (tx) => {
        for (const idea of fresh.slice(0, count)) {
          await tx.channelIdea.create({
            data: {
              channelId,
              batchId,
              title: idea.title,
              hook: idea.hook,
              premise: idea.premise,
              angle: idea.angle,
              whyNow: idea.whyNow,
              thumbnail: idea.thumbnail || null,
              evidenceNotes: idea.evidenceNotes,
              risks: idea.risks as unknown as Prisma.InputJsonValue,
              scores: idea.scores as unknown as Prisma.InputJsonValue,
              score: ideaScore(idea.scores),
              targetMinutesMin: channel.targetMinutesMin,
              targetMinutesMax: channel.targetMinutesMax,
            },
          });
        }
        await tx.ideaBatch.update({ where: { id: batchId }, data: { status: 'SUCCEEDED', pitched: Math.min(fresh.length, count), duplicates, providerCallId: callId, finishedAt: new Date() } });
      });
      this.logger.info({ channel: channel.slug, batchId, pitched: Math.min(fresh.length, count), duplicates }, 'ideas pitched');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await db.ideaBatch.update({ where: { id: batchId }, data: { status: 'FAILED', error: message.slice(0, 2000), finishedAt: new Date() } }).catch(() => undefined);
      this.logger.warn({ batchId, err: message }, 'ideas batch failed');
    }
  }

  async batch(id: string): Promise<IdeaBatchView> {
    const row = await this.deps.db.ideaBatch.findUnique({ where: { id } });
    if (!row) throw new NotFoundError('Idea batch', id);
    return toBatchView(row);
  }

  async list(filter: { channel?: string; status?: IdeaView['status'] } = {}): Promise<IdeaView[]> {
    const channel = filter.channel ? await this.channel(filter.channel) : null;
    const rows = await this.deps.db.channelIdea.findMany({
      where: { ...(channel ? { channelId: channel.id } : {}), ...(filter.status ? { status: filter.status } : {}) },
      orderBy: [{ createdAt: 'desc' }],
      take: 200,
      include: { channel: channelSelect },
    });
    return rows.map(toIdeaView);
  }

  /**
   * Gate 1: the person's decision. A denial keeps its reason (the next batch learns from it). An approval makes
   * the idea a project of the channel (its length, its premise as the topic) and starts the research; the autopilot
   * then takes it on at L1.
   */
  async decide(ideaId: string, raw: IdeaDecisionInput, actor: string): Promise<IdeaView> {
    const input = IdeaDecisionInput.parse(raw);
    const { db, projects } = this.deps;
    const idea = await db.channelIdea.findUnique({ where: { id: ideaId }, include: { channel: channelSelect } });
    if (!idea) throw new NotFoundError('Idea', ideaId);
    if (idea.status !== 'PITCHED') throw new ConflictError(`"${idea.title}" was already decided (${idea.status.toLowerCase()})`);
    if (input.decision === 'DENY') {
      const row = await db.channelIdea.update({ where: { id: ideaId }, data: { status: 'DENIED', reason: input.reason?.trim() || null, decidedBy: actor, decidedAt: new Date() }, include: { channel: channelSelect } });
      return toIdeaView(row);
    }
    // The project is pinned to the channel's newest guide version: one that cannot be read refuses the approval before anything changes.
    await channelConfigById(db, idea.channelId);
    const claimed = await db.channelIdea.updateMany({ where: { id: ideaId, status: 'PITCHED' }, data: { status: 'APPROVED', reason: input.reason?.trim() || null, decidedBy: actor, decidedAt: new Date() } });
    if (!claimed.count) throw new ConflictError(`"${idea.title}" was decided by someone else just now`);
    const project = await projects.createProject(
      {
        title: idea.title,
        topic: idea.premise.slice(0, 500),
        description: [`Hook: ${idea.hook}`, `Angle: ${idea.angle}`, idea.whyNow ? `Why now: ${idea.whyNow}` : null, `Evidence: ${idea.evidenceNotes}`].filter(Boolean).join('\n\n').slice(0, 5000),
        targetMinutesMin: idea.targetMinutesMin,
        targetMinutesMax: idea.targetMinutesMax,
      },
      actor,
      { metadata: { ideaId: idea.id, channel: idea.channel.slug } },
    );
    // Put in the channel and pinned to its newest guide version: the guide the video is made with from research to render.
    await setProjectChannel(db, project.id, idea.channelId);
    await db.channelIdea.update({ where: { id: ideaId }, data: { status: 'STARTED', projectId: project.id } });
    try {
      await projects.enqueueJob(project.id, { type: 'RESEARCH', input: {} }, actor);
    } catch (err) {
      this.logger.warn({ ideaId, projectId: project.id, err: err instanceof Error ? err.message : String(err) }, 'the approved idea\'s research could not start');
    }
    this.deps.onStarted?.(project.id);
    const row = await db.channelIdea.findUniqueOrThrow({ where: { id: ideaId }, include: { channel: channelSelect } });
    return toIdeaView(row);
  }

  /** The approvals inbox: ideas waiting (best first), finished videos waiting to be watched, the newest batches. */
  async inbox(): Promise<InboxView> {
    const { db } = this.deps;
    const ideas = (await db.channelIdea.findMany({ where: { status: 'PITCHED' }, orderBy: [{ score: 'desc' }, { createdAt: 'desc' }], take: 100, include: { channel: channelSelect } })).map(toIdeaView);
    const batches = (await db.ideaBatch.findMany({ orderBy: { createdAt: 'desc' }, take: 10 })).map(toBatchView);
    // Gate 2: each project's newest finished render that no approval of a later phase has passed.
    const renders = await db.animationRender.findMany({ where: { status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, take: 100, include: { project: { select: { id: true, title: true, status: true, channel: { select: { slug: true, name: true } } } } } });
    const seen = new Set<string>();
    const videos: InboxVideoView[] = [];
    for (const r of renders) {
      if (seen.has(r.projectId)) continue;
      seen.add(r.projectId);
      if (['APPROVED', 'PUBLISHED', 'ARCHIVED'].includes(r.project.status)) continue;
      if (await db.publication.findFirst({ where: { renderId: r.id, status: { not: 'FAILED' } }, select: { id: true } })) continue;
      const j = await db.judgement.findFirst({ where: { projectId: r.projectId, gate: 'ANIMATION', artifactId: r.id }, orderBy: { createdAt: 'desc' } });
      const asset = r.assetId ? await db.mediaAsset.findUnique({ where: { id: r.assetId }, select: { durationMs: true } }) : null;
      videos.push({
        projectId: r.projectId,
        projectTitle: r.project.title,
        channel: r.project.channel ? { slug: r.project.channel.slug, name: r.project.channel.name } : null,
        renderId: r.id,
        videoUrl: r.assetId ? `/api/media/${r.assetId}` : null,
        durationMs: asset?.durationMs ?? null,
        costUsd: r.costUsd === null ? null : Number(r.costUsd),
        finishedAt: iso(r.finishedAt),
        judge: j ? { verdict: j.verdict, score: j.score, summary: j.summary } : null,
        package: await (async () => {
          const p = await db.videoPackage.findFirst({ where: { renderId: r.id }, orderBy: { createdAt: 'desc' } });
          return p ? toPackageView(p, p.thumbnailAssetId ? `/api/media/${p.thumbnailAssetId}` : null) : null;
        })(),
        defaultPrivacy: await resolveChannelConfig(db, r.projectId).then(
          (c) => c.profile.publishing.defaultPrivacy,
          (err: unknown) => {
            if (err instanceof ChannelConfigError) return null;
            throw err;
          },
        ),
      });
      if (videos.length >= 20) break;
    }
    return { ideas, videos, batches };
  }
}
