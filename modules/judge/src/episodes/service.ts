import { randomBytes } from 'node:crypto';
import {
  DECISION_KEYS,
  EPISODE_ESCALATED,
  EPISODE_RESUMED,
  EpisodeDecisionInput,
  EpisodeEscalatedData,
  EpisodeResumedData,
  EpisodeResumeInput,
  EpisodePitchInput,
  EpisodeSettings,
  formatOf,
  formatStoryCount,
  holdKindOf,
  PILOT_MIN_STORIES,
  productionMinutes,
  scaledEpisodeCapUsd,
  scaledRuntimeWindow,
  statusIndex,
  type ChannelFormat,
  type CommissioningStage,
  type EpisodeCandidateStatus,
  type EpisodeHoldKind,
  type EpisodeResumeAction,
  type EpisodeStatus,
  type MinuteRange,
  type ProjectStatus,
} from '@docengine/core';
import { channelConfigById, type ChannelConfig } from '@docengine/channel';
import type { Database, Episode, Prisma } from '@docengine/database';
import { ConflictError, NotFoundError, silentLogger, type Logger, type ProjectService } from '@docengine/pipeline';
import { VIDEO_CAP_NAMES, capsFor, type CapSource } from '../budget.ts';
import { recordEpisodeStatus } from './status-events.ts';

/**
 * Anthology episodes as a person and the scheduler start and decide them (docs/design/ANTHOLOGY_EPISODES.md §3.1):
 * pitching an episode for a channel whose guide makes anthologies, and Gate 1, the owner's decision on the pitched
 * theme. The pitch itself is the EPISODE_PITCH job (episodes/pitch.ts), which the EpisodeDirector ensures for an
 * episode in PITCHING; nothing here enqueues it.
 */

/** ProjectEvent types an episode writes on its frame project. */
export const EPISODE_EVENTS = {
  /** An episode was made to be pitched (its frame project hosts its jobs). */
  CREATED: 'EPISODE_CREATED',
  /** The pitch job wrote the theme and the candidate stories (or a top-up of them). */
  PITCHED: 'EPISODE_PITCHED',
  /** Gate 1: the owner approved the theme (striking candidates or not) or denied it. */
  THEME_DECIDED: 'EPISODE_THEME_DECIDED',
} as const;

/** What a channel shows while its guide has no episode cap (§13.1): nothing is pitched until there is one. */
export const SET_EPISODE_BUDGET = 'Set the episode budget';
/** A hold the pitch job sets (a weak pitch) starts so; Gate 1's approval clears it. */
export const PITCH_HOLD_PREFIX = 'pitch:';

/** An episode is open to a new pitch's race in these: the partial index episodes_one_open_pitch allows one per channel. */
const OPEN_PITCH: EpisodeStatus[] = ['PITCHING', 'PITCHED'];

export interface EpisodeServiceDeps {
  db: Database;
  projects: Pick<ProjectService, 'createProject'>;
  logger?: Logger;
  /**
   * The platform's per-video ceiling (STUDIO_MAX_VIDEO_COST_USD, as the environment sets it): an episode's story cap
   * is the channel's videoCapUsd within it, as the Autopilot holds every project to (budget.ts capsFor). Required, so
   * no caller pitches against a default that is not the deployment's.
   */
  videoCeilingUsd: number;
  /** The research configuration a format's stories are researched with, snapshotted into settings.research (unset: null). */
  researchFor?: (minutes: MinuteRange) => Record<string, unknown>;
  /**
   * Called once Gate 1's decision, or the owner's answer to a hold (resume), is committed: the EpisodeDirector's
   * nudge. Its failure (a throw, or a promise it returns that rejects) is logged, never the decision's: the Director's
   * own sweep finds the episode anyway.
   */
  onDecided?: (episodeId: string) => void;
}

/** What came of the owner's answer to a hold (EpisodeService.resume). */
export interface EpisodeResumption {
  episodeId: string;
  action: EpisodeResumeAction;
  /** The hold it cleared: its kind and code (null: a hold written before kinds). */
  kind: EpisodeHoldKind | null;
  code: string | null;
  status: EpisodeStatus;
  /** The stories the episode tells now (PROCEED may lower it). */
  storiesTarget: number;
  /** REPLACE: the story taken out. */
  replaced: string | null;
  resumedBy: string;
  /** The EPISODE_RESUMED event. */
  eventId: string;
}

/** Why a channel is not pitched an episode. */
export type PitchRefusalCode = 'NO_GUIDE' | 'NOT_ANTHOLOGY' | 'NO_EPISODE_BUDGET' | 'ARCHIVED';

export interface PitchedEpisode {
  id: string;
  channelId: string;
  channelGuideId: string;
  guideVersion: number;
  frameProjectId: string;
  status: EpisodeStatus;
  storiesTarget: number;
  pilot: boolean;
  runtimeMinutes: MinuteRange;
  storyCapUsd: number;
  episodeCapUsd: number;
  /** The owner's brief the episode is pitched with (null: none). */
  brief: string | null;
  createdBy: string;
  createdAt: string;
}

/** What ensurePitched did: pitched an episode, found one open (or lost the race to one), or was refused (with why). */
export type EnsurePitchedResult =
  | { outcome: 'PITCHED'; episode: PitchedEpisode }
  | { outcome: 'OPEN'; episodeId: string }
  | { outcome: 'REFUSED'; code: PitchRefusalCode; message: string };

/** Gate 1's decision, as recorded. */
export interface ThemeDecision {
  episodeId: string;
  decision: 'APPROVE' | 'DENY';
  status: EpisodeStatus;
  theme: string;
  /** The candidates struck at approval. */
  struck: string[];
  /** The struck stories were retired. */
  retired: boolean;
  /** The candidates the owner put first, in order (empty: the pitch's own order stands). */
  first: string[];
  reason: string | null;
  decidedBy: string;
  decidedAt: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
/**
 * The commissioning stage a story was at when the owner replaced it (its REPLACE ledger row): RESEARCH while its
 * research is undecided, then by where its project stands (a failed one where it failed): STORY up to its approved
 * architecture, SCRIPT up to its approved script, EPISODE after that or as a standby (the episode's own work).
 */
export function replacedAtStage(candidate: EpisodeCandidateStatus, project: { status: ProjectStatus; failedFromStatus: ProjectStatus | null } | null): CommissioningStage {
  if (candidate === 'RESEARCHING') return 'RESEARCH';
  if (candidate === 'STANDBY') return 'EPISODE';
  const at = project?.status === 'FAILED' ? project.failedFromStatus : (project?.status ?? null);
  if (!at) return 'SCRIPT';
  if (statusIndex(at) <= statusIndex('RESEARCH_REVIEW')) return 'RESEARCH';
  if (statusIndex(at) <= statusIndex('STORY_APPROVED')) return 'STORY';
  if (statusIndex(at) <= statusIndex('SCRIPT_APPROVED')) return 'SCRIPT';
  return 'EPISODE';
}

/** A unique index refused the write (Postgres 23505, as the client reports it). */
export const isUniqueViolation = (err: unknown): boolean => !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';

/**
 * Where an episode's story cap came from, as its EPISODE_CREATED event says: the channel's own video cap, or the
 * platform's ceiling (STUDIO_MAX_VIDEO_COST_USD) when it is below the channel's figure or the channel sets none.
 */
export function storyCapNote(source: CapSource, channelVideoCapUsd: number | null): string {
  if (source === 'channel') return VIDEO_CAP_NAMES.channel;
  return `${VIDEO_CAP_NAMES.platform}; ${channelVideoCapUsd === null ? 'the channel sets none' : `the channel's own is $${channelVideoCapUsd}`}`;
}

/** A time-ordered id (UUID version 7), as the schema's own default makes: the episode's id is made before its row. */
export function uuidv7(now: number = Date.now()): string {
  const b = randomBytes(16);
  b.writeUIntBE(now, 0, 6);
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** An episode's frame project's slug: from the episode's id, so two pitches at once never take the same one. */
export const frameSlug = (episodeId: string) => `episode-${episodeId}`;

function toPitched(e: Episode, guideVersion: number): PitchedEpisode {
  const settings = EpisodeSettings.safeParse(e.settings);
  return {
    id: e.id,
    channelId: e.channelId,
    channelGuideId: e.channelGuideId,
    guideVersion,
    frameProjectId: e.frameProjectId,
    status: e.status,
    storiesTarget: e.storiesTarget,
    pilot: settings.success ? settings.data.pilot : false,
    runtimeMinutes: settings.success ? settings.data.runtimeMinutes : { min: 0, max: 0 },
    storyCapUsd: Number(e.storyCapUsd),
    episodeCapUsd: Number(e.episodeCapUsd),
    brief: settings.success ? (settings.data.brief ?? null) : null,
    createdBy: e.createdBy,
    createdAt: e.createdAt.toISOString(),
  };
}

export class EpisodeService {
  private readonly logger: Logger;

  constructor(private readonly deps: EpisodeServiceDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  private async channel(ref: string) {
    const { db } = this.deps;
    const channel = UUID.test(ref) ? await db.channel.findUnique({ where: { id: ref } }) : await db.channel.findUnique({ where: { slug: ref } });
    if (!channel) throw new NotFoundError('Channel', ref);
    return channel;
  }

  /** Why the channel's newest guide version pitches no episode (null: it does), and the anthology format it pitches in. */
  private refusal(channel: { name: string; status: string }, config: ChannelConfig): { code: PitchRefusalCode; message: string } | { format: ChannelFormat } {
    if (channel.status === 'ARCHIVED') return { code: 'ARCHIVED', message: `${channel.name} is archived: no episode is pitched for it` };
    if (!config.guide) return { code: 'NO_GUIDE', message: `${channel.name} has no style guide: an episode is made with its channel's guide` };
    const { editorial, production } = config.profile;
    if (editorial.defaultFormat !== 'ANTHOLOGY') return { code: 'NOT_ANTHOLOGY', message: `${channel.name} makes ${formatOf(config.profile, null).label.toLowerCase()}s: its guide v${config.guide.version} makes no anthology episodes` };
    const format = formatOf(config.profile, 'ANTHOLOGY');
    if (!format.stories) return { code: 'NOT_ANTHOLOGY', message: `${channel.name}'s anthology format tells no stories (guide v${config.guide.version})` };
    if (production.episodeCapUsd === null || production.episodeCapUsd === undefined) {
      return { code: 'NO_EPISODE_BUDGET', message: `${SET_EPISODE_BUDGET}: ${channel.name}'s guide v${config.guide.version} has no episode cap (production.episodeCapUsd), so no episode is pitched` };
    }
    return { format };
  }

  private async openPitch(channelId: string): Promise<{ id: string; status: EpisodeStatus } | null> {
    return this.deps.db.episode.findFirst({ where: { channelId, status: { in: OPEN_PITCH } }, select: { id: true, status: true } });
  }

  /**
   * Makes an episode to be pitched for the channel (§3.1), in one transaction: its frame project (pinned to the
   * channel's newest guide version, in the anthology format, its slug from the episode's id), the episode in PITCHING
   * with the settings and both caps snapshotted from that version (§11.1), then the frame's episode. The EPISODE_PITCH
   * job is the Director's to ensure. A pilot names its story count (`input.stories`, 3 to the format's maximum; §5.7)
   * and may name a lower cap. The owner's brief (`input.brief`) is snapshotted into the settings, where every pitch job
   * of the episode reads it, and recorded on the EPISODE_CREATED event; without one, neither has the key. Refused
   * (409) for a channel that pitches no episode (no guide, not an anthology, no episode budget, archived) or while one
   * is open (PITCHING or PITCHED): two pitches at once leave one.
   */
  async pitch(channelRef: string, actor: string, raw: EpisodePitchInput = {}): Promise<PitchedEpisode> {
    const input = EpisodePitchInput.parse(raw ?? {});
    const { db, projects } = this.deps;
    const channel = await this.channel(channelRef);
    const config = await channelConfigById(db, channel.id);
    const checked = this.refusal(channel, config);
    if ('code' in checked) throw new ConflictError(checked.message);
    const { format } = checked;
    const guide = config.guide!;
    const open = await this.openPitch(channel.id);
    if (open) throw new ConflictError(`${channel.name} already has an episode being pitched (${open.id}, ${open.status.toLowerCase()}): decide it first`);

    const count = formatStoryCount(format);
    const stories = input.stories ?? count;
    if (stories > format.stories!.max) throw new ConflictError(`${channel.name}'s anthology tells at most ${format.stories!.max} stories: an episode of ${stories} is not pitched`);
    const production = config.profile.production;
    const episodeCapUsd = scaledEpisodeCapUsd(production.episodeCapUsd, format, stories, input.capUsd)!;
    const caps = capsFor(production, { videoUsd: this.deps.videoCeilingUsd, animationUsd: Number.POSITIVE_INFINITY });
    const storyCapUsd = caps.videoUsd;
    const channelVideoCapUsd = production.videoCapUsd ?? null;
    const settings = EpisodeSettings.parse({
      format,
      commissioning: config.profile.editorial.commissioning,
      pilot: stories < count,
      runtimeMinutes: scaledRuntimeWindow(format, stories),
      research: this.deps.researchFor ? this.deps.researchFor(productionMinutes(format)) : null,
      estimates: null,
      ...(input.brief ? { brief: input.brief } : {}),
    });

    const id = uuidv7();
    try {
      const episode = await db.$transaction(async (tx) => {
        const frame = await projects.createProject(
          { title: 'Episode (pitching)', topic: `${channel.name}: an anthology episode of ${stories} true stories, being pitched`, masterLanguage: config.profile.identity.language },
          actor,
          { kind: 'EPISODE_FRAME', channelId: channel.id, channelGuideId: guide.id, format: format.key, slug: frameSlug(id) },
          tx,
        );
        const row = await tx.episode.create({
          data: {
            id,
            channelId: channel.id,
            channelGuideId: guide.id,
            format: format.key,
            frameProjectId: frame.id,
            status: 'PITCHING',
            storiesTarget: stories,
            settings: json(settings),
            storyCapUsd,
            episodeCapUsd,
            createdBy: actor,
          },
        });
        await tx.project.update({ where: { id: frame.id }, data: { episodeId: id } });
        await tx.projectEvent.create({
          data: {
            projectId: frame.id,
            type: EPISODE_EVENTS.CREATED,
            message: `Episode made to be pitched for ${channel.name}: ${stories} stories${settings.pilot ? ' (a pilot)' : ''}, ${settings.runtimeMinutes.min}–${settings.runtimeMinutes.max} minutes, caps $${storyCapUsd} a story (${storyCapNote(caps.video, channelVideoCapUsd)}) and $${episodeCapUsd} the episode (guide v${guide.version})${settings.brief ? `. With the owner's brief (${settings.brief.length} characters): it names the stories to consider first, and changes no rule` : ''}`,
            data: json({
              episodeId: id,
              actor,
              storiesTarget: stories,
              pilot: settings.pilot,
              runtimeMinutes: settings.runtimeMinutes,
              storyCapUsd,
              storyCapSource: caps.video,
              channelVideoCapUsd,
              videoCeilingUsd: this.deps.videoCeilingUsd,
              episodeCapUsd,
              guideVersion: guide.version,
              ...(settings.brief ? { brief: settings.brief } : {}),
            }),
          },
        });
        await recordEpisodeStatus(tx, { frameProjectId: frame.id, episodeId: id, from: null, to: 'PITCHING', reason: `made to be pitched for ${channel.name}`, by: actor });
        return row;
      });
      this.logger.info({ channel: channel.slug, episodeId: id, stories, actor, ...(settings.brief ? { brief: true } : {}) }, 'episode made to be pitched');
      return toPitched(episode, guide.version);
    } catch (err) {
      // Another pitch of the channel won the race (the partial unique index refused this one): a 409, even when the
      // winner was decided or cancelled before this read.
      if (isUniqueViolation(err)) {
        const winner = await this.openPitch(channel.id);
        if (winner) throw new ConflictError(`${channel.name} already has an episode being pitched (${winner.id}, ${winner.status.toLowerCase()}): decide it first`);
        throw new ConflictError(`${channel.name} had another episode pitched at the same moment, already decided or cancelled: pitch again`);
      }
      throw err;
    }
  }

  /**
   * The scheduler's pitch (§3.1): an episode for the channel unless one is open (PITCHING or PITCHED), never a pilot.
   * A channel whose guide pitches no episode is refused with why (no episode budget: "Set the episode budget"); a pitch
   * that loses a race to another reads as the open one.
   */
  async ensurePitched(channelId: string): Promise<EnsurePitchedResult> {
    const { db } = this.deps;
    const channel = await this.channel(channelId);
    const open = await this.openPitch(channel.id);
    if (open) return { outcome: 'OPEN', episodeId: open.id };
    const checked = this.refusal(channel, await channelConfigById(db, channel.id));
    if ('code' in checked) return { outcome: 'REFUSED', code: checked.code, message: checked.message };
    try {
      return { outcome: 'PITCHED', episode: await this.pitch(channel.id, 'scheduler') };
    } catch (err) {
      if (err instanceof ConflictError) {
        const winner = await this.openPitch(channel.id);
        if (winner) return { outcome: 'OPEN', episodeId: winner.id };
      }
      throw err;
    }
  }

  /**
   * Gate 1 (§3.1): the owner approves the pitched theme, striking candidates or not, or denies it with a reason.
   * Approval: PITCHED → COMMISSIONING; each struck candidate is REJECTED, with its ledger row (strike:<episode>:<key>,
   * PITCH / REJECTED, decided by the owner; retired when strikeRetire, else resolvable) written in the same
   * transaction; a weak pitch's hold is cleared. The owner may put candidates first (`first`, in order): each must be
   * PITCHED (a key that is not is a 409 naming it), at most as many as the episode tells stories; they take the
   * lowest ranks of the pitched candidates in the order given, and the others keep their order after them. The same
   * rank values are used again, so the highest rank does not move and a later repitch ranks after it as before.
   * Denial: DENIED, the reason kept as the next pitch's lesson, the frame project archived. Only a PITCHED episode is
   * decided: a second decision is a 409. Locks the frame project's row, then the episode's.
   */
  async decide(episodeId: string, raw: EpisodeDecisionInput, actor: string): Promise<ThemeDecision> {
    const input = EpisodeDecisionInput.parse(raw);
    const { db } = this.deps;
    const found = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
    if (!found) throw new NotFoundError('Episode', episodeId);
    const reason = input.reason?.trim() || null;
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${found.frameProjectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${episodeId}::uuid FOR UPDATE`;
      const episode = await tx.episode.findUniqueOrThrow({ where: { id: episodeId }, include: { channelGuide: { select: { version: true } } } });
      if (episode.status === 'PITCHING') throw new ConflictError(`Episode ${episodeId} is still being pitched: Gate 1 decides its theme once the pitch is in`);
      if (episode.status !== 'PITCHED') throw new ConflictError(`The theme of episode ${episodeId} was already decided: the episode is ${episode.status.toLowerCase()}`);
      const now = new Date();
      const strike = input.decision === 'APPROVE' ? (input.strike ?? []) : [];
      const retire = strike.length > 0 && input.strikeRetire === true;
      const candidates = strike.length ? await tx.episodeCandidate.findMany({ where: { episodeId, candidateKey: { in: strike } } }) : [];
      for (const key of strike) {
        const c = candidates.find((x) => x.candidateKey === key);
        if (!c) throw new NotFoundError('Candidate', `${key} of episode ${episodeId}`);
        if (c.status !== 'PITCHED') throw new ConflictError(`Candidate ${key} is ${c.status.toLowerCase()}: only a pitched candidate is struck`);
      }
      if (candidates.length) {
        await tx.episodeCandidate.updateMany({ where: { id: { in: candidates.map((c) => c.id) } }, data: { status: 'REJECTED' } });
        await tx.commissioningDecision.createMany({
          data: strike.map((key) => {
            const c = candidates.find((x) => x.candidateKey === key)!;
            return {
              decisionKey: DECISION_KEYS.strike(episodeId, key),
              channelId: episode.channelId,
              episodeId,
              candidateId: c.id,
              storyKey: c.storyKey,
              stage: 'PITCH' as const,
              outcome: 'REJECTED' as const,
              reason: `Struck at Gate 1 by ${actor}${retire ? ' and retired' : ''}${reason ? `: ${reason}` : ''}`.slice(0, 2000),
              resolvable: !retire,
              retired: retire,
              guideVersion: episode.channelGuide.version,
              decidedBy: actor,
            };
          }),
          skipDuplicates: true,
        });
      }
      // The candidates the owner puts first: the lowest ranks among the pitched ones, in the order given.
      const first = input.decision === 'APPROVE' ? (input.first ?? []) : [];
      if (first.length) {
        if (first.length > episode.storiesTarget) throw new ConflictError(`Episode ${episodeId} tells ${episode.storiesTarget} stories: at most ${episode.storiesTarget} candidates are put first, not ${first.length}`);
        const all = await tx.episodeCandidate.findMany({ where: { episodeId }, select: { id: true, candidateKey: true, status: true, rank: true } });
        for (const key of first) {
          const c = all.find((x) => x.candidateKey === key);
          if (!c) throw new NotFoundError('Candidate', `${key} of episode ${episodeId}`);
          if (c.status !== 'PITCHED') throw new ConflictError(`Candidate ${key} is ${c.status.toLowerCase()}: only a pitched candidate is put first`);
        }
        const keyNumber = (key: string) => Number(key.slice(1));
        const inOrder = all.filter((c) => c.status === 'PITCHED').sort((a, b) => a.rank - b.rank || keyNumber(a.candidateKey) - keyNumber(b.candidateKey));
        const next = [...first.map((key) => inOrder.find((c) => c.candidateKey === key)!), ...inOrder.filter((c) => !first.includes(c.candidateKey))];
        // The pitched candidates' own rank values, handed out again in the new order: no rank is added, none is lost.
        const ranks = inOrder.map((c) => c.rank);
        for (const [i, c] of next.entries()) if (c.rank !== ranks[i]) await tx.episodeCandidate.update({ where: { id: c.id }, data: { rank: ranks[i]! } });
      }
      const status: EpisodeStatus = input.decision === 'APPROVE' ? 'COMMISSIONING' : 'DENIED';
      const pitchHold = episode.holdReason?.startsWith(PITCH_HOLD_PREFIX) === true;
      await tx.episode.update({
        where: { id: episodeId },
        data: { status, themeDecidedBy: actor, themeDecidedAt: now, themeReason: reason, ...(input.decision === 'APPROVE' && pitchHold ? { holdReason: null, heldAt: null } : {}) },
      });
      if (input.decision === 'DENY') await tx.project.update({ where: { id: episode.frameProjectId }, data: { archivedAt: now } });
      await recordEpisodeStatus(tx, { frameProjectId: episode.frameProjectId, episodeId, from: 'PITCHED', to: status, reason: input.decision === 'APPROVE' ? 'Gate 1: the theme was approved' : 'Gate 1: the theme was denied', by: actor });
      const message =
        input.decision === 'APPROVE'
          ? `Gate 1: ${actor} approved the theme "${episode.theme}"${strike.length ? `, striking ${strike.join(', ')}${retire ? ' (retired)' : ''}` : ''}${first.length ? `, putting ${first.join(', ')} first` : ''}${reason ? `: ${reason}` : ''}`
          : `Gate 1: ${actor} denied the theme "${episode.theme}": ${reason}. The frame project is archived`;
      await tx.projectEvent.create({ data: { projectId: episode.frameProjectId, type: EPISODE_EVENTS.THEME_DECIDED, message, data: json({ episodeId, decision: input.decision, actor, reason, strike, strikeRetire: retire, ...(first.length ? { first } : {}) }) } });
      return { episodeId, decision: input.decision, status, theme: episode.theme, struck: strike, retired: retire, first, reason, decidedBy: actor, decidedAt: now.toISOString() } satisfies ThemeDecision;
    });
    this.logger.info({ episodeId, decision: result.decision, struck: result.struck, ...(result.first.length ? { first: result.first } : {}) }, 'Gate 1 decided');
    this.nudge(episodeId);
    return result;
  }

  /**
   * The owner clears the episode's hold with one of the choices its escalation offered (EPISODE_ESCALATED's
   * `choices`; anything else is a 409 naming them). The hold must be one the Director set: a weak pitch's hold
   * (`pitch:`, no escalation) is decided at Gate 1, and an episode that is not held is a 409. What the choice does:
   *   - CONTINUE: nothing more; the Director looks again (after a fix made elsewhere: the cap raised, a channel resumed).
   *     A story whose research failed for another reason than its evidence is retried by the Director.
   *   - REPITCH: one more repitch and a fresh round of replacements for the episode (replacements.ts loopAllowance).
   *   - PROCEED: the episode tells the stories at hand (accepted, or still in research), never fewer than
   *     PILOT_MIN_STORIES: storiesTarget is lowered to that count (never raised).
   *   - REPLACE: the named story is taken out (candidate REJECTED, its project archived, ledger `replace:`), and the
   *     Director commissions its replacement.
   * One transaction under the frame project's lock, then the episode's: the hold is cleared and EPISODE_RESUMED is
   * written (its kind, code and the escalation it answers). Then the Director is nudged (onDecided).
   */
  async resume(episodeId: string, raw: EpisodeResumeInput, actor: string): Promise<EpisodeResumption> {
    const input = EpisodeResumeInput.parse(raw);
    const { db } = this.deps;
    const found = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
    if (!found) throw new NotFoundError('Episode', episodeId);
    const note = input.note?.trim() || null;
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${found.frameProjectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${episodeId}::uuid FOR UPDATE`;
      const episode = await tx.episode.findUniqueOrThrow({ where: { id: episodeId }, include: { channelGuide: { select: { version: true } } } });
      if (!episode.holdReason || !episode.heldAt) throw new ConflictError(`Episode ${episodeId} is not held: there is nothing to resume`);
      const escalation = await tx.projectEvent.findFirst({ where: { projectId: episode.frameProjectId, type: EPISODE_ESCALATED, createdAt: episode.heldAt }, orderBy: { id: 'desc' } });
      const held = EpisodeEscalatedData.safeParse(escalation?.data);
      if (!escalation || !held.success) {
        throw new ConflictError(
          episode.holdReason.startsWith(PITCH_HOLD_PREFIX) ? `Episode ${episodeId} is held for its pitch: Gate 1 decides it (approve the theme, or deny it)` : `Episode ${episodeId} is held (${episode.holdReason}), but not by the Director: there is no choice to make here`,
        );
      }
      const choice = held.data.choices.find((c) => c.action === input.action && (input.action !== 'REPLACE' || c.candidateKey === input.candidateKey));
      if (!choice) {
        const offered = held.data.choices.map((c) => (c.candidateKey ? `${c.action} ${c.candidateKey}` : c.action)).join(', ') || 'none';
        throw new ConflictError(`The hold on episode ${episodeId} offers ${offered}, not ${input.action}${input.candidateKey ? ` ${input.candidateKey}` : ''}`);
      }
      let storiesTarget = episode.storiesTarget;
      if (input.action === 'PROCEED') {
        const live = await tx.episodeCandidate.count({ where: { episodeId, status: { in: ['ACCEPTED', 'RESEARCHING'] }, project: { archivedAt: null } } });
        if (live < PILOT_MIN_STORIES) throw new ConflictError(`Episode ${episodeId} has ${live} stories at hand: an episode tells at least ${PILOT_MIN_STORIES}`);
        storiesTarget = Math.min(episode.storiesTarget, live);
      }
      const now = new Date();
      await tx.episode.update({ where: { id: episodeId }, data: { holdReason: null, heldAt: null, storiesTarget } });
      const data = EpisodeResumedData.parse({ episodeId, action: input.action, candidateKey: input.candidateKey ?? null, note, kind: held.data.kind, code: held.data.code, escalationId: escalation.id, by: actor });
      const event = await tx.projectEvent.create({
        data: {
          projectId: episode.frameProjectId,
          type: EPISODE_RESUMED,
          message: `${actor} cleared the hold (${held.data.kind}): ${choice.label}${storiesTarget !== episode.storiesTarget ? ` (the episode tells ${storiesTarget} stories)` : ''}${note ? `: ${note}` : ''}`.slice(0, 2000),
          data: json(data),
        },
        select: { id: true },
      });
      let replaced: string | null = null;
      if (input.action === 'REPLACE') {
        const c = await tx.episodeCandidate.findUnique({ where: { episodeId_candidateKey: { episodeId, candidateKey: input.candidateKey! } } });
        if (!c) throw new NotFoundError('Candidate', `${input.candidateKey} of episode ${episodeId}`);
        if (!['RESEARCHING', 'ACCEPTED', 'STANDBY'].includes(c.status)) throw new ConflictError(`Candidate ${c.candidateKey} is ${c.status.toLowerCase()}: only a story in the episode is replaced`);
        const project = c.projectId ? await tx.project.findUnique({ where: { id: c.projectId }, select: { status: true, failedFromStatus: true } }) : null;
        await tx.episodeCandidate.update({ where: { id: c.id }, data: { status: 'REJECTED' } });
        if (c.projectId) await tx.project.updateMany({ where: { id: c.projectId, archivedAt: null }, data: { archivedAt: now } });
        await tx.commissioningDecision.createMany({
          data: [
            {
              decisionKey: DECISION_KEYS.replace(event.id, c.candidateKey),
              channelId: episode.channelId,
              episodeId,
              candidateId: c.id,
              projectId: c.projectId,
              storyKey: c.storyKey,
              stage: replacedAtStage(c.status, project),
              outcome: 'REJECTED',
              reason: `Replaced by ${actor} when they cleared a hold (${held.data.kind})${note ? `: ${note}` : ''}`.slice(0, 2000),
              resolvable: true,
              guideVersion: episode.channelGuide.version,
              decidedBy: actor,
            },
          ],
          skipDuplicates: true,
        });
        replaced = c.candidateKey;
      }
      return { episodeId, action: input.action, kind: holdKindOf(episode.holdReason) ?? held.data.kind, code: held.data.code, status: episode.status, storiesTarget, replaced, resumedBy: actor, eventId: event.id } satisfies EpisodeResumption;
    });
    this.logger.info({ episodeId, action: result.action, kind: result.kind, code: result.code, ...(result.replaced ? { replaced: result.replaced } : {}) }, "the owner cleared the episode's hold");
    this.nudge(episodeId);
    return result;
  }

  /** The Director's nudge after a committed decision: a failure (thrown or rejected) is logged, and the decision stands. */
  private nudge(episodeId: string): void {
    const failed = (err: unknown) => this.logger.error({ episodeId, err: err instanceof Error ? err.message : String(err) }, "Gate 1 decided, but the Director's nudge failed: its next tick finds the episode");
    try {
      void Promise.resolve(this.deps.onDecided?.(episodeId)).catch(failed);
    } catch (err) {
      failed(err);
    }
  }
}
