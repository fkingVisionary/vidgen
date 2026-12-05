import {
  GenerateIdeasInput,
  HISTORY_ECONOMICS_PROFILE,
  IDEA_BANDS,
  IdeaDecisionInput,
  IdeaRisk,
  IdeaScores,
  criterionLine,
  eraScopeWords,
  type ChannelProfile,
  type CommissioningCriterion,
  type CommissioningProfile,
  type IdeaBand,
  type IdeaBatchView,
  type IdeaView,
  type IdeasPauseView,
  type InboxVideoView,
  type InboxView,
} from '@docengine/core';
import { libraryCaller, setProjectChannel } from '@docengine/animation';
import { ChannelConfigError, channelConfigById, configScriptStyle, resolveChannelConfig } from '@docengine/channel';
import type { ChannelIdea, Database, IdeaBatch, Prisma } from '@docengine/database';
import { ConflictError, NotFoundError, assertChannelAllows, captureFact, silentLogger, type Logger, type ProjectService } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { z } from 'zod';
import { attentionQueue, retryEstimator, unavailableAttention } from './attention.ts';
import { channelFramingBlock } from './framing.ts';
import { toPackageView } from './packaging.ts';
import { SINGLE_FILM } from './single-film.ts';
import type { BoardFilmsCache, ProgressDeps } from './progress/loader.ts';

/**
 * The Ideas agent and Gate 1 (STUDIO_PLAN §2–§3). A channel's agent pitches
 * ideas for its next long videos — from the channel's niche, script style,
 * rules and its whole history (every idea it pitched, every decision with its
 * reason, every video it made) — scored on interest, evidence, fit and
 * novelty. Repeats of the history are dropped by code. The person approves
 * or denies each one (a denial's reason is a lesson for the next batch); an
 * approved idea becomes a project of the channel, pinned to the channel's
 * newest guide version and following its format's length, and its research
 * starts. The agent reads the channel
 * as it is now (its newest guide version, read strictly: a guide that cannot
 * be read fails the batch with the reason). At L1 the Judge then decides
 * every gate up to the finished video.
 *
 * The channel's profile frames the agent (its identity and subjects) and
 * drives the scoring (editorial.commissioning): the model scores each
 * criterion, code weighs them; with a bar set (strongAt, reviewAt) an idea is
 * STRONG, REVIEW or REJECT, and one any listed hard failure applies to is
 * REJECT whatever it scores. A rejected idea is kept with its reason and
 * never waits for the person. History & Economics sets no bar and no hard
 * failure: its four criteria, prompts and ideas are what they were.
 */

export const IDEAS_TASK = 'studio.ideas';
/** Who decided an idea the channel's commissioning rejected. */
export const COMMISSIONING_ACTOR = 'commissioning';
export const IDEAS_PROMPT_VERSION = 'studio-ideas-1.0-2026-12-07';
/** The Ideas agent's prompt version for a channel with an era policy (ERA-1): its times and the evidence for a recent story. */
export const IDEAS_ERA_PROMPT_VERSION = 'studio-ideas-1.0-era-2026-12-06';
const IDEAS_MAX_TOKENS = 16_000;
/** A batch still RUNNING after this long is taken as failed (the process stopped under it). Exported for the parity test with the channel lifecycle's copy. */
export const STALE_BATCH_MS = 15 * 60_000;
/** Title/premise word overlap at which an idea repeats one in the channel's history. */
const DUPLICATE_OVERLAP = 0.5;
/** A channel whose last this many batches pitched nothing to decide… */
export const IDLE_BATCHES = 2;
/** …gets no batch started on its own for this long after the last one (a person can ask at any time). */
export const IDLE_WAIT_MS = 24 * 3_600_000;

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

/** An idea as a channel's commissioning has it scored: one score per criterion, and the hard failures flagged (by number). */
export type CommissionedIdea = Omit<IdeasOutput['ideas'][number], 'scores'> & { scores: Record<string, number>; hardFailures?: number[] };

const DEFAULT_CRITERIA_KEYS = Object.keys(IdeaScores.shape);

/**
 * The numbers of the hard failures that apply. The model is told 1..n, at most n of them (its schema says so), but
 * structured outputs do not hold it to a range: a number outside it is accepted here and dropped in code with a
 * warning (flaggedHardFailures), never failing the whole paid batch.
 */
const hardFailureNumbers = (n: number) => z.array(z.number().int().meta({ minimum: 1, maximum: n })).meta({ maxItems: n });

/**
 * What the Ideas agent answers for a channel's commissioning: one score per criterion key, and (when the channel
 * lists hard failures) the numbers of those that apply. The default criteria with no hard failure: IdeasOutput itself.
 */
export function ideasOutputFor(c: Pick<CommissioningProfile, 'criteria' | 'hardFailures'>): z.ZodType<{ ideas: CommissionedIdea[] }> {
  const keys = c.criteria.map((x) => x.key);
  const defaults = keys.length === DEFAULT_CRITERIA_KEYS.length && DEFAULT_CRITERIA_KEYS.every((k) => keys.includes(k));
  if (defaults && !c.hardFailures.length) return IdeasOutput;
  const scores = defaults ? IdeaScores : z.object(Object.fromEntries(keys.map((k) => [k, z.number().min(0).max(10)])));
  const n = c.hardFailures.length;
  const idea = IdeaOutput.extend({ scores, ...(n ? { hardFailures: hardFailureNumbers(n) } : {}) });
  return z.object({ ideas: z.array(idea).min(1).max(12) }).strict() as unknown as z.ZodType<{ ideas: CommissionedIdea[] }>;
}

/** The hard failures an idea's numbers name (each once, in the channel's order of numbers given), and the numbers that name none. */
export function flaggedHardFailures(numbers: readonly number[], listed: readonly string[]): { flagged: string[]; dropped: number[] } {
  const unique = [...new Set(numbers)];
  const dropped = unique.filter((n) => !Number.isInteger(n) || n < 1 || n > listed.length);
  return { flagged: unique.filter((n) => !dropped.includes(n)).map((n) => listed[n - 1]!), dropped };
}

/** The weighted score of an idea (0–10, two decimals), weighed in code from its criterion scores: what is stored and shown. */
export function commissionScore(scores: Readonly<Record<string, number>>, criteria: readonly Pick<CommissioningCriterion, 'key' | 'weight'>[]): number {
  return Math.round(criteria.reduce((sum, c) => sum + (scores[c.key] ?? 0) * c.weight, 0) * 100) / 100;
}

/**
 * The weighted score unrounded, as the bands compare it: rounding to two decimals first would lift 7.495 to a bar of
 * 7.5. Only float noise is removed (to 1e-9), so weights of 0.2 + 0.2 + … never put an 8 just under a bar of 8.
 */
export function commissionBandScore(scores: Readonly<Record<string, number>>, criteria: readonly Pick<CommissioningCriterion, 'key' | 'weight'>[]): number {
  return Math.round(criteria.reduce((sum, c) => sum + (scores[c.key] ?? 0) * c.weight, 0) * 1e9) / 1e9;
}

/**
 * The commissioning band: a flagged hard failure rejects the idea whatever it scores; with a bar set, STRONG from
 * strongAt, REVIEW from reviewAt, REJECT below; no bar and nothing flagged: null (the person decides, as before).
 */
export function commissionBand(score: number, flagged: readonly string[], c: Pick<CommissioningProfile, 'strongAt' | 'reviewAt'>): IdeaBand | null {
  if (flagged.length) return 'REJECT';
  if (c.strongAt === null || c.reviewAt === null) return null;
  return score >= c.strongAt ? 'STRONG' : score >= c.reviewAt ? 'REVIEW' : 'REJECT';
}

/**
 * Why the commissioning rejected an idea (kept as its reason; the next batch learns from it). The score is the one the
 * band compared (commissionBandScore), shown to two decimals unless that would read as the bar itself (7.4999, not 7.50).
 */
export function rejectionReason(score: number, flagged: readonly string[], c: Pick<CommissioningProfile, 'reviewAt'>): string {
  if (flagged.length) return `Rejected by the channel's commissioning: ${flagged.length === 1 ? 'a hard failure applies' : `${flagged.length} hard failures apply`} — ${flagged.join('; ')}`.slice(0, 1000);
  const shown = c.reviewAt !== null && Number(score.toFixed(2)) >= c.reviewAt ? (Math.floor(score * 10_000) / 10_000).toFixed(4) : score.toFixed(2);
  return `Rejected by the channel's commissioning: it scored ${shown}, under the review bar of ${c.reviewAt}`;
}

export interface IdeasDeps {
  db: Database;
  providers: Pick<ProviderSet, 'ai'>;
  projects: Pick<ProjectService, 'createProject' | 'enqueueJob' | 'jobQueued'>;
  /** The model the Ideas agent uses (unset: the provider's default). */
  model?: string;
  logger?: Logger;
  /** Called once an approved idea's project has started (the autopilot looks at it). */
  onStarted?: (projectId: string) => void | Promise<void>;
  /**
   * Anthology episodes are on (EPISODES_ENABLED): a channel whose guide makes anthology episodes gets no batch of ideas
   * and no project from an idea (docs/design/ANTHOLOGY_EPISODES.md §3.1, channel isolation). Off (the default): both as
   * before.
   */
  episodesEnabled?: boolean;
}

/** Why an idea of a channel that makes anthology episodes is not made into a project (with episodes on). */
export const ANTHOLOGY_IDEA_REFUSAL = 'this channel makes anthology episodes';

/**
 * The Ideas agent's instructions for a channel: framed by its profile's identity, scored on its commissioning
 * criteria, told its hard failures. The default profile's: word for word what they were before profiles.
 */
export function ideasSystemPrompt(profile: Pick<ChannelProfile, 'identity' | 'editorial'> = HISTORY_ECONOMICS_PROFILE): string {
  const c = profile.editorial.commissioning;
  const framing = channelFramingBlock(profile);
  const hard = c.hardFailures;
  // A channel with an era policy (ERA-1): its times, a record that is not only a historian's, and the same evidence
  // for a recent story. Without one, word for word as before.
  const era = c.era;
  const record =
    era && era.mix !== 'historic'
      ? "Enough documented record to tell it honestly at the channel's length: primary records, solid scholarship, reporting by a named outlet on a stated date. Say what the record is likely to support and where it is thin; never invent sources."
      : "Enough documented history to tell it honestly at the channel's length: primary records, solid historians. Say what the record is likely to support and where it is thin; never invent sources.";
  const eraLine = era
    ? `\n- The channel tells ${eraScopeWords(era, new Date().getUTCFullYear())}: every idea from those times. A recent story needs the same evidence as an old one: named, dated and sourced, never rumour, and never a laugh at a living private person.`
    : '';
  return `You are the Ideas agent of one YouTube channel: you pitch the channel's next long videos to its owner, who approves or denies each one.
${framing ? `\n${framing}\n` : ''}
WHAT MAKES A GOOD IDEA FOR THIS CHANNEL
- A real story with people who want something, a decision, a turn and a consequence: not a topic ("the history of X") but a story ("how one bad bet on X ruined a city").
- A hook a viewer feels in the first fifteen seconds: an absurd price, a paradox, a disaster, a question nobody asks.
- ${record}
- Fits the channel's niche, its script style and its rules; feels like this channel, not any channel.
- Fresh: not a repeat of the channel's own videos or ideas (listed below), and not just the most obvious take on a famous subject; if the subject is famous, the angle must be new.
- Varied across the batch: different eras, places and kinds of story.${eraLine}

LEARN FROM THE OWNER
- Every idea the owner denied, with the reason, is listed: never pitch that again, and take the reason as a rule (if they said "too dark", pitch fewer dark stories).
- Ideas they approved show what they like: pitch more like those, never the same subject.

SCORE HONESTLY (0–10, a 9 or 10 is rare)
${c.criteria.map(criterionLine).join('\n')}
Flag risks: SENSITIVE_TOPIC, THIN_SOURCES, REAL_PEOPLE (real people who are portrayed), CONTESTED_HISTORY, OVERDONE.${
    hard.length
      ? `\n\nHARD FAILURES (an idea any of these applies to is rejected whatever it scores: be strict, and list in hardFailures the number of each that applies, none: an empty list)\n${hard.map((h, i) => `${i + 1}. ${h}`).join('\n')}`
      : ''
  }

For each idea: a title as it would appear on YouTube (curious and specific, never a lie or a bait it cannot pay off), the hook (the first seconds), the premise (what the video tells, a paragraph), the angle (what makes it this channel's), why now (optional), the thumbnail in words, evidence notes, risks and scores${hard.length ? ' (one per criterion, by its key), and hardFailures' : ''}.`;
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
  const rejected = a.history.filter((h) => h.status === 'REJECTED');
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
    rejected.length ? `IDEAS THE CHANNEL'S COMMISSIONING REJECTED (never pitch again; learn from the reasons):\n${rejected.map((h) => `- ${h.title}${h.reason ? ` — ${h.reason}` : ''}`).join('\n')}` : null,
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

const StoredScores = z.record(z.string(), z.number());
const StoredHardFailures = z.array(z.string());

export function toIdeaView(row: ChannelIdea & { channel: IdeaView['channel'] }): IdeaView {
  const scores = StoredScores.safeParse(row.scores);
  const risks = z.array(IdeaRisk).safeParse(row.risks);
  const hardFailures = StoredHardFailures.safeParse(row.hardFailures);
  return {
    id: row.id,
    channel: { id: row.channel.id, slug: row.channel.slug, name: row.channel.name, status: row.channel.status },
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
    band: (IDEA_BANDS as readonly string[]).includes(row.band ?? '') ? (row.band as IdeaBand) : null,
    hardFailures: hardFailures.success ? hardFailures.data : [],
    guideVersion: row.guideVersion ?? null,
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
    rejected: row.rejected,
    requestedBy: row.requestedBy,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    finishedAt: iso(row.finishedAt),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Whether a channel's Ideas agent rests (null: it does not): its last IDLE_BATCHES finished batches pitched nothing
 * for the person to decide — the commissioning rejected every idea, they repeated earlier ones, or the batch failed —
 * so another batch on the same brief would most likely be paid for nothing. The scheduler starts none until
 * IDLE_WAIT_MS after the last of them; a person can ask at any time, and a batch that pitches something ends the rest.
 */
export async function ideasPause(db: Database, channel: { id: string; slug: string; name: string }, now: Date = new Date()): Promise<IdeasPauseView | null> {
  const last = await db.ideaBatch.findMany({ where: { channelId: channel.id, status: { in: ['SUCCEEDED', 'FAILED'] } }, orderBy: { createdAt: 'desc' }, take: IDLE_BATCHES, select: { status: true, pitched: true, rejected: true, duplicates: true, createdAt: true, finishedAt: true } });
  if (last.length < IDLE_BATCHES || last.some((b) => b.status === 'SUCCEEDED' && b.pitched > 0)) return null;
  const newest = last[0]!;
  const until = new Date((newest.finishedAt ?? newest.createdAt).getTime() + IDLE_WAIT_MS);
  if (until.getTime() <= now.getTime()) return null;
  const done = last.filter((b) => b.status === 'SUCCEEDED');
  const rejected = done.reduce((n, b) => n + b.rejected, 0);
  const duplicates = done.reduce((n, b) => n + b.duplicates, 0);
  const failed = last.length - done.length;
  const batches = `its last ${last.length} batches`;
  const message =
    rejected && !duplicates && !failed
      ? `The channel's commissioning rejected every idea of ${batches} (${plural(rejected, 'idea')}).`
      : failed === last.length
        ? `${batches[0]!.toUpperCase()}${batches.slice(1)} failed.`
        : `${batches[0]!.toUpperCase()}${batches.slice(1)} pitched nothing to decide: ${[rejected ? `the commissioning rejected ${plural(rejected, 'idea')}` : null, duplicates ? `${plural(duplicates, 'idea')} repeated earlier ones` : null, failed ? `${plural(failed, 'batch', 'batches')} failed` : null].filter(Boolean).join(', ')}.`;
  return { channel: { slug: channel.slug, name: channel.name }, batches: last.length, rejected, duplicates, failed, message, until: until.toISOString() };
}

const channelSelect = { select: { id: true, slug: true, name: true, status: true } } as const;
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

  /**
   * Starts a batch of the channel's Ideas agent (one model call, in the background); 409 while one is running, and,
   * with episodes on, for a channel whose guide makes anthology episodes (its stories are pitched in episodes, so a
   * paid batch of film ideas it could never approve is not started).
   */
  async generate(channelRef: string, raw: GenerateIdeasInput, actor: string): Promise<IdeaBatchView> {
    const input = GenerateIdeasInput.parse(raw ?? {});
    const { db } = this.deps;
    const channel = await this.channel(channelRef);
    // A channel that is paused or archived asks for no new ideas (a batch already running finishes).
    await assertChannelAllows(db, channel.id, 'IDEAS_BATCH');
    if (this.deps.episodesEnabled === true) {
      const config = await channelConfigById(db, channel.id);
      if (config.guide !== null && config.profile.editorial.defaultFormat === 'ANTHOLOGY') {
        throw new ConflictError(`${channel.name}: ${ANTHOLOGY_IDEA_REFUSAL} (its guide v${config.guide.version}), so its Ideas agent makes no ideas for films of their own: its stories are pitched in episodes`);
      }
    }
    // The batch is made under the channel's lock, with the hold asked again inside it: a pause or an archive that lands
    // after the check above waits for this transaction (and an archive then counts the batch), or is seen here.
    const batch = await db.$transaction(async (tx) => {
      await assertChannelAllows(tx, channel.id, 'IDEAS_BATCH', { lock: true });
      await tx.ideaBatch.updateMany({ where: { channelId: channel.id, status: 'RUNNING', createdAt: { lt: new Date(Date.now() - STALE_BATCH_MS) } }, data: { status: 'FAILED', error: 'stopped (the process restarted under it)', finishedAt: new Date() } });
      if (await tx.ideaBatch.findFirst({ where: { channelId: channel.id, status: 'RUNNING' }, select: { id: true } })) throw new ConflictError(`${channel.name}'s Ideas agent is already working on a batch`);
      return tx.ideaBatch.create({ data: { channelId: channel.id, requested: input.count, requestedBy: actor } });
    });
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
      const commissioning = config.profile.editorial.commissioning;
      const schema = ideasOutputFor(commissioning);
      const content = ideasPrompt({ channel: { name: channel.name, niche: channel.niche }, style: { label: style.label, summary: style.summary }, minutes: { min: channel.targetMinutesMin, max: channel.targetMinutesMax }, rules, count, history, made });
      let callId: string | null = null;
      const call = libraryCaller(db, providers as ProviderSet, {});
      const r = await call(
        'ai',
        'generateObject',
        () =>
          providers.ai.generateObject({
            task: IDEAS_TASK,
            schema,
            schemaName: 'ChannelIdeas',
            system: ideasSystemPrompt(config.profile),
            messages: [{ role: 'user', content }],
            effort: 'medium',
            maxTokens: IDEAS_MAX_TOKENS,
            ...(this.deps.model ? { model: this.deps.model } : {}),
          }),
        { request: { task: IDEAS_TASK, channel: channel.slug, count, promptVersion: config.profile.editorial.commissioning.era ? IDEAS_ERA_PROMPT_VERSION : IDEAS_PROMPT_VERSION }, summarize: (x) => ({ ideas: x.object.ideas.length }), onRecorded: (id) => (callId = id) },
      );
      const known = [...made, ...history.map((h) => h.title)];
      let duplicates = 0;
      const fresh: CommissionedIdea[] = [];
      for (const idea of r.object.ideas) {
        if (repeats(idea.title, [...known, ...fresh.map((f) => f.title)])) {
          duplicates++;
          continue;
        }
        fresh.push(idea);
      }
      let rejected = 0;
      await db.$transaction(async (tx) => {
        for (const idea of fresh.slice(0, count)) {
          // Weighed in code; a flagged hard failure (by its number) or a score under the review bar rejects it.
          const score = commissionScore(idea.scores, commissioning.criteria);
          const banded = commissionBandScore(idea.scores, commissioning.criteria);
          const { flagged, dropped } = flaggedHardFailures(idea.hardFailures ?? [], commissioning.hardFailures);
          if (dropped.length) this.logger.warn({ batchId, title: idea.title, dropped, listed: commissioning.hardFailures.length }, 'the Ideas agent flagged hard failures the channel does not list: dropped');
          const band = commissionBand(banded, flagged, commissioning);
          if (band === 'REJECT') rejected++;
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
              score,
              band,
              hardFailures: flagged,
              // The guide version whose commissioning scored and banded it.
              guideVersion: config.guide?.version ?? null,
              targetMinutesMin: channel.targetMinutesMin,
              targetMinutesMax: channel.targetMinutesMax,
              ...(band === 'REJECT' ? { status: 'REJECTED' as const, reason: rejectionReason(banded, flagged, commissioning), decidedBy: COMMISSIONING_ACTOR, decidedAt: new Date() } : {}),
            },
          });
        }
        const pitched = Math.min(fresh.length, count) - rejected;
        await tx.ideaBatch.update({ where: { id: batchId }, data: { status: 'SUCCEEDED', pitched, duplicates, rejected, providerCallId: callId, finishedAt: new Date() } });
      });
      this.logger.info({ channel: channel.slug, batchId, pitched: Math.min(fresh.length, count) - rejected, duplicates, rejected }, 'ideas pitched');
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
      // The learning loop's record (docs/design/LEARNING_LOOP.md §3.2).
      await captureFact(db, { idea: ideaId }, { live: true });
      return toIdeaView(row);
    }
    // Approving starts paid research: not in a channel that is paused or archived (denying, above, is always allowed).
    await assertChannelAllows(db, idea.channelId, 'IDEA_APPROVAL');
    // The project is pinned to the channel's newest guide version: one that cannot be read refuses the approval before anything changes.
    const config = await channelConfigById(db, idea.channelId);
    // Channel isolation: a channel whose guide makes anthology episodes makes nothing else (an idea pitched before its guide changed included).
    const anthology = this.deps.episodesEnabled === true && config.guide !== null && config.profile.editorial.defaultFormat === 'ANTHOLOGY';
    if (anthology) throw new ConflictError(`${idea.channel.name}: ${ANTHOLOGY_IDEA_REFUSAL} (its guide v${config.guide!.version}), so "${idea.title}" is not made into a project of its own: deny it, or pitch its story in an episode`);
    // Its length: a channel with a guide makes it in the guide's format, so the project names no target of its own and
    // follows the format's minutes once pinned (one story of an anthology, a single film's total); a channel without a
    // guide has no format, and the project keeps the length the idea was pitched at as its own target.
    const length = config.guide ? {} : { targetMinutesMin: idea.targetMinutesMin, targetMinutesMax: idea.targetMinutesMax };
    // One transaction under the channel's lock, with the hold asked again inside it: the idea is marked, its project is
    // created and put in the channel, and the research is queued, or none of it happens and the idea stays undecided.
    // A pause or an archive that lands after the check above waits for this transaction, or is seen here.
    const { project, job } = await db.$transaction(async (tx) => {
      await assertChannelAllows(tx, idea.channelId, 'IDEA_APPROVAL', { lock: true });
      const claimed = await tx.channelIdea.updateMany({ where: { id: ideaId, status: 'PITCHED' }, data: { status: 'APPROVED', reason: input.reason?.trim() || null, decidedBy: actor, decidedAt: new Date() } });
      if (!claimed.count) throw new ConflictError(`"${idea.title}" was decided by someone else just now`);
      await captureFact(tx, { idea: ideaId }, { live: true });
      const project = await projects.createProject(
        {
          title: idea.title,
          topic: idea.premise.slice(0, 500),
          description: [`Hook: ${idea.hook}`, `Angle: ${idea.angle}`, idea.whyNow ? `Why now: ${idea.whyNow}` : null, `Evidence: ${idea.evidenceNotes}`].filter(Boolean).join('\n\n').slice(0, 5000),
          ...length,
        },
        actor,
        { metadata: { ideaId: idea.id, channel: idea.channel.slug } },
        tx,
      );
      // Put in the channel and pinned to its newest guide version: the guide the video is made with from research to render.
      await setProjectChannel(tx, project.id, idea.channelId, { refuseAnthologyFilm: this.deps.episodesEnabled === true });
      await tx.channelIdea.update({ where: { id: ideaId }, data: { status: 'STARTED', projectId: project.id } });
      const job = await projects.enqueueJob(project.id, { type: 'RESEARCH', input: {} }, actor, tx);
      return { project, job };
    });
    await projects.jobQueued(job);
    await this.deps.onStarted?.(project.id);
    const row = await db.channelIdea.findUniqueOrThrow({ where: { id: ideaId }, include: { channel: channelSelect } });
    return toIdeaView(row);
  }

  /**
   * The approvals inbox: ideas waiting (best first), finished videos waiting to be watched, the newest batches, the
   * autonomous channels whose Ideas agent rests, and the "Needs you" queue (attention.ts), read with `progress` (the
   * board's own settings, so a film the board counts as "needs you" is exactly one card; `cache`: the board's reading
   * it shares). A queue that cannot be read is said so, and the lists are still returned.
   */
  async inbox(progress: ProgressDeps, cache?: BoardFilmsCache): Promise<InboxView> {
    const { db } = this.deps;
    // Only the owner's open channels: an archived or internal channel's ideas, batches and videos are not in the inbox, nor is an archived film's video.
    const open = { status: { not: 'ARCHIVED' }, internal: false } as const;
    const ideas = (await db.channelIdea.findMany({ where: { status: 'PITCHED', channel: open }, orderBy: [{ score: 'desc' }, { createdAt: 'desc' }], take: 100, include: { channel: channelSelect } })).map(toIdeaView);
    const batches = (await db.ideaBatch.findMany({ where: { channel: open }, orderBy: { createdAt: 'desc' }, take: 10 })).map(toBatchView);
    const autonomous = await db.channel.findMany({ where: { status: 'ACTIVE', autonomyLevel: { not: 'L0' } }, select: { id: true, slug: true, name: true }, orderBy: { name: 'asc' } });
    const ideasPaused = (await Promise.all(autonomous.map((c) => ideasPause(db, c)))).filter((p): p is IdeasPauseView => p !== null);
    // Gate 2: each single film's newest finished render that no approval of a later phase has passed. Never a story
    // or the frame of an episode, which is packaged and published whole at its own Gate 2 (KI-377); never an archived film.
    const renders = await db.animationRender.findMany({ where: { status: 'SUCCEEDED', project: { ...SINGLE_FILM, archivedAt: null, OR: [{ channelId: null }, { channel: open }] } }, orderBy: { createdAt: 'desc' }, take: 100, include: { project: { select: { id: true, title: true, status: true, channel: { select: { slug: true, name: true } } } } } });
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
    const home = { ideaIds: new Set(ideas.map((i) => i.id)), videoProjectIds: new Set(videos.map((v) => v.projectId)) };
    const queue = await attentionQueue(progress, home, { ...(cache ? { cache } : {}), estimate: retryEstimator(db), ...(this.deps.episodesEnabled === true ? { episodes: true } : {}) }).catch((err: unknown) => {
      this.logger.error({ err: err instanceof Error ? err.message : String(err) }, 'the Needs-you queue could not be read');
      return unavailableAttention();
    });
    return { ideas, videos, batches, ideasPaused, cards: queue.cards, attention: queue.attention };
  }
}
