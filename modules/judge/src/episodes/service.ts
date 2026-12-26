import { randomBytes } from 'node:crypto';
import {
  DECISION_KEYS,
  DECISION_SOURCES,
  EPISODE_CANCELLED,
  EPISODE_CAP_CHANGED,
  EPISODE_CAP_LOCKED,
  EPISODE_ESCALATED,
  EPISODE_NOT_STOPPABLE,
  EPISODE_RESUMED,
  EpisodeCancelledData,
  EpisodeCapChangedData,
  EpisodeCapInput,
  EpisodeDecisionInput,
  EpisodeEscalatedData,
  EpisodeFinalDecisionInput,
  EpisodeResumedData,
  EpisodeResumeInput,
  EpisodePitchInput,
  EpisodeSettings,
  formatOf,
  formatStoryCount,
  holdKindOf,
  lowestCapUsd,
  PILOT_MIN_STORIES,
  productionMinutes,
  scaledEpisodeCapUsd,
  scaledRuntimeWindow,
  statusIndex,
  usdToMicros,
  type ChannelFormat,
  type CommissioningStage,
  type DecisionRef,
  type EpisodeApproveInput,
  type EpisodeCapChange,
  type EpisodeCandidateStatus,
  type EpisodeHoldKind,
  type EpisodeResumeAction,
  type EpisodeStatus,
  type EpisodeUseView,
  type MinuteRange,
  type ProjectStatus,
  type RenderAgainView,
} from '@docengine/core';
import { channelConfigById, type ChannelConfig } from '@docengine/channel';
import { APPROVED_WHOLE_BOARD, type Database, type Episode, type Prisma } from '@docengine/database';
import { ConflictError, EVENT, NotFoundError, captureFact, decisionRefOf, primaryDecision, silentLogger, type Logger, type ProjectService } from '@docengine/pipeline';
import { VIDEO_CAP_NAMES, capsFor, renderMaxCostUsd, type CapSource } from '../budget.ts';
import { sameTitle, spokenTitleConflict, spokenTitleOf } from '../packaging.ts';
import type { Publisher } from '../publisher.ts';
import type { AnimationService } from '@docengine/animation';
import { EPISODE_BUDGET_GRANTED, EpisodeBudgetGrantData, EpisodeBudgetUnreadableError, canCommit, commitmentUsd, episodeBudget, grantCommitment, reopenStory, type EpisodeBudget } from './budget.ts';
import { lockEpisode } from './director-ctx.ts';
import { FIX_ROUTE_ESTIMATES_USD, FIX_TAIL_USD, GATE2_REJECTED, Gate2RejectedData, NEW_CUT_FRAME_USD, renderRoom } from './fix-routes.ts';
import { loadGuardSnapshot, themeGuard, themeWhy } from './guard.ts';
import { EPISODE_NAMED_STORIES, pinnedKeys, rankPitched, readNamed, shortLine, unanswered, writeNamed, type NamedStory } from './named.ts';
import { recordEpisodeStatus } from './status-events.ts';
import { EPISODE_MORE_ASKED, EpisodeMoreAskedData, EpisodeSuggestMoreInput, MAX_CANDIDATE_NUMBER, SUGGEST_MORE, holdSentenceOf, type EpisodeSuggestedMore } from '@docengine/core';
import { askCounted, askOpen, readOwnerAsks } from './steps/pitching.ts';
import { EPISODE_RENDER_ACCEPTED, FIRST_WATCH_BUDGET, NEW_VIDEO_MEANT, STORY_EARLIER, escalationOfKey, overshareGrantUsd, overshareOf } from './steps/common.ts';
import { madeNow } from './steps/made.ts';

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
  /** The stories the owner named, as they stand (named.ts): written whole by the pitch and by the owner's answers. */
  NAMED: EPISODE_NAMED_STORIES,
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
  /** Gate 2 (decideFinal): the approval is the Publisher's; a rejection withdraws the cut's publication that has not started. */
  publisher?: Pick<Publisher, 'approveEpisode' | 'withdrawEpisodePublication'>;
  /** Nudges a story project's Autopilot (the REOPEN answer: the story starts again). Errors are logged. */
  nudgeMember?: (projectId: string) => void | Promise<void>;
}

/**
 * Why an episode can no longer be stopped, in the owner's words (null: it can be): at Gate 2 or after it, Gate 2
 * decides it; one that is over has nothing left to stop (KI-367).
 */
export function stopRefusal(status: EpisodeStatus): string | null {
  if (!EPISODE_NOT_STOPPABLE.includes(status)) return null;
  switch (status) {
    case 'AWAITING_APPROVAL':
      return 'This episode is waiting for your final check: it can no longer be stopped. Approve it or reject it there';
    case 'APPROVED':
      return 'This episode is approved and on its way to publishing: it can no longer be stopped';
    case 'PUBLISHED':
      return 'This episode is published: there is nothing left to stop';
    case 'CANCELLED':
      return 'This episode was stopped already: there is nothing left to stop';
    case 'REJECTED':
      return 'This episode was rejected at the final check: there is nothing left to stop';
    default:
      return 'This episode is over (its theme was turned down): there is nothing left to stop';
  }
}

/**
 * Why an episode's budget can no longer be changed, in the owner's words (null: it can be): once it is over
 * (EPISODE_CAP_LOCKED). At Gate 2, and once approved, it still can: the cut can still be sent back there, and its fix
 * may need more.
 */
export function capRefusal(status: EpisodeStatus): string | null {
  if (!EPISODE_CAP_LOCKED.includes(status)) return null;
  switch (status) {
    case 'PUBLISHED':
      return 'This episode is published: its budget can no longer be changed';
    case 'CANCELLED':
      return 'This episode was stopped: its budget can no longer be changed';
    case 'REJECTED':
      return 'This episode was rejected at the final check: its budget can no longer be changed';
    default:
      return 'This episode is over (its theme was turned down): its budget can no longer be changed';
  }
}

/** The owner's words when the episode's budget cannot be read (a budget grant on its frame that does not read). */
export const CAP_UNREADABLE = "This episode's budget could not be read, so it cannot be changed until that is fixed";

const usDollars = (usd: number) => `US$${usd.toFixed(2)}`;

/**
 * Why a new budget does not fit the episode's budget as it stands, in the owner's words (null: it fits): it is the
 * budget the episode has already, or less than it has committed (budget.ts: what it spent, plus the most its open parts
 * may still spend), which is as low as a budget can go.
 */
export function capChangeRefusal(toUsd: number, budget: Pick<EpisodeBudget, 'episodeCapUsd' | 'spentUsd' | 'committedUsd'>): string | null {
  const to = usdToMicros(toUsd);
  if (to === usdToMicros(budget.episodeCapUsd)) return `This episode's budget is ${usDollars(budget.episodeCapUsd)} already: nothing was changed`;
  if (to < usdToMicros(budget.committedUsd)) {
    return `${usDollars(toUsd)} is less than this episode has set aside already (${usDollars(budget.spentUsd)} spent, and the most its unfinished parts may still spend): the lowest its budget can be is ${usDollars(lowestCapUsd(budget.committedUsd))}`;
  }
  return null;
}

/** What came of stopping an episode (EpisodeService.cancel). */
export interface EpisodeCancellation {
  episodeId: string;
  status: 'CANCELLED';
  from: EpisodeStatus;
  /** Queued jobs of its frame and its stories, cancelled. */
  cancelledJobs: number;
  /** Jobs that were running: left to finish or fail, never killed (their spend counts). */
  runningJobs: number;
  /** Whether a hold waiting for the owner was closed with it. */
  holdClosed: boolean;
  /** What it had spent when it was stopped (USD). */
  spentUsd: number;
  /** The owner decision recorded (LEARNING_LOOP.md §3.2; null: not recorded, the reconciler writes it). */
  ownerDecision?: DecisionRef | null;
}

/** What came of the owner's Gate 2 decision (decideFinal). */
/** Gate 2's answer to a rejection of a cut that is not the one waiting (a newer cut was made meanwhile). */
export const STALE_CUT = 'That cut is no longer the one waiting for you';

/** Why the pilot goes out private, in the approval's words. */
export const PILOT_PRIVACY_NOTE = 'the pilot, SW-028';

/**
 * SW-028, the owner's decision: "the pilot goes out private; from episode 2, Approve means public". The pilot (no
 * other episode of its channel published yet) is sent to the Publisher private and with no publish time, whatever the
 * owner sent (it uploads private at once), and the approval's words say why. From the channel's second episode the
 * owner's input passes through unchanged.
 */
export function gate2Approval(input: EpisodeApproveInput, pilot: boolean): { input: EpisodeApproveInput; privacyNote: string | null } {
  if (!pilot) return { input, privacyNote: null };
  const { publishAt: _publishAt, ...rest } = input;
  return { input: { ...rest, privacy: 'private' }, privacyNote: PILOT_PRIVACY_NOTE };
}

/** The pilot: no publication of another episode of the channel is PUBLISHED. */
export async function isPilot(db: Database, channelId: string, episodeId: string): Promise<boolean> {
  const [row] = await db.$queryRaw<{ n: number }[]>`
    SELECT COUNT(*)::int AS n FROM publications p JOIN episode_cuts c ON c.id = p.episode_cut_id
     WHERE p.channel_id = ${channelId}::uuid AND p.status = 'PUBLISHED' AND c.episode_id <> ${episodeId}::uuid`;
  return (row?.n ?? 0) === 0;
}

export type FinalDecision =
  | { decision: 'APPROVE'; episodeId: string; cutId: string; publication: Awaited<ReturnType<Publisher['approveEpisode']>>; ownerDecision?: DecisionRef | null }
  | { decision: 'REJECT'; episodeId: string; cutId: string; cutVersion: number; target: string[]; status: EpisodeStatus; withdrawn: number; ownerDecision?: DecisionRef | null };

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
  /** REOPEN: the story project reopened for its fix (absent: another action). */
  reopened?: string | null;
  /** KEEP_LOOKING, DROP, SWAP: the number of the story the owner named it answers (null: another action). */
  named: number | null;
  resumedBy: string;
  /** The EPISODE_RESUMED event. */
  eventId: string;
  /** The owner decision recorded (LEARNING_LOOP.md §3.2; null: not recorded, the reconciler writes it). */
  ownerDecision?: DecisionRef | null;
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
  /** The theme the owner asked for (null: none; the writer chooses). */
  topic: string | null;
  /** The stories the owner named, in their order (empty: none). */
  named: string[];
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
  /** "Make one story first" was chosen (PILOT-SAFE-1; absent: it was not). */
  oneStoryFirst?: true;
  /** The owner decision recorded (docs/design/LEARNING_LOOP.md §3.2): the phone attaches its "Why?" to it (null: not recorded; the reconciler writes it). */
  ownerDecision?: DecisionRef | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
/** Why a new video of a story the episode already has one of cannot be used in it now (videoInEpisode), as its owner reads it. */
const USE_NEW_VIDEO = {
  finished: 'The episode is finished with the earlier video of this story. To use a new one, send the episode back there and say what to change in this story.',
  assembling: 'The episode is being put together with the earlier video of this story. Once it is finished, send it back there and say what to change in this story.',
  approved: 'The episode is approved with the earlier video of this story, so it stays in it.',
  over: 'The episode is over, so it takes no new video.',
  early: 'The order of the episode’s stories is being worked out. Ask for this again once its stories are being made.',
  budget: 'The episode’s budget has no room to take this story out and in again. Raise it on the episode’s page first.',
} as const;

/** A stop of "Make one story first" (PILOT-SAFE-1): `first-script:<story>:<pass>` or `first-watch:<story>:<pass>`. */
const FIRST_STOP_KEY = /^first-(script|watch):([0-9a-f-]{36}):/;

/** KI-1008: what a page is told when the question it answers is no longer asked; and when the episode asks another one now. */
const ANSWERED = 'That question has been answered already.';
const ANSWERED_ALREADY = `${ANSWERED} The page now shows the next one.`;
/** KI-1008: a story to make next is asked for after watching a finished one, and nowhere else. */
const NOT_ASKED_NEXT = 'The episode is not asking which story to make next. Nothing was started';
/** KI-1008: the story asked for next was started, or is out, since the page was read. */
const NOT_WAITING = 'The story you picked is not waiting to be made any more. Nothing was started: pick another one';

/**
 * KI-1008: the owner keeps the story they watched (in resume's transaction, under its locks) and asks for `key` next, or
 * for all the others at once (null). Refused in plain words, with nothing started, when that story is not one still
 * suggested (an old page), or no place is left for it. `rest`: nothing is left to ask about, so the others start.
 *
 * The stories keep their numbers ("story 2" on the pages is a story's place by its stored rank until the running order
 * is written): the rank values of the stories in the episode and of those still suggested are handed out again, the
 * ones in the episode first in the order they stand, then the one asked for, then the others as they stood. The order
 * the episode tells them in is the running order's own (running-order.ts), which does not read these ranks.
 */
async function keepStory(tx: Prisma.TransactionClient, episode: Pick<Episode, 'id' | 'storiesTarget'>, key: string | null): Promise<{ rest: boolean; said: string | null }> {
  const number = (k: string) => Number(k.slice(1));
  const all = await tx.episodeCandidate.findMany({
    where: { episodeId: episode.id },
    select: { id: true, candidateKey: true, title: true, rank: true, status: true, projectId: true },
  });
  const rows = all.sort((a, b) => a.rank - b.rank || number(a.candidateKey) - number(b.candidateKey));
  const live = rows.filter((c) => c.projectId !== null && (c.status === 'ACCEPTED' || c.status === 'RESEARCHING'));
  const pitched = rows.filter((c) => c.projectId === null && c.status === 'PITCHED');
  const next = pitched.find((c) => c.candidateKey === key) ?? null;
  const left = episode.storiesTarget - live.length;
  if (key && !next) throw new ConflictError(NOT_WAITING);
  if (next && left < 1) throw new ConflictError(`This episode already has all its ${episode.storiesTarget} stories. Nothing was started`);
  const order = [...live, ...(next ? [next] : []), ...pitched.filter((c) => c !== next)];
  const ranks = order.map((c) => c.rank).sort((a, b) => a - b);
  for (const [i, c] of order.entries()) {
    if (c.rank !== ranks[i]) await tx.episodeCandidate.update({ where: { id: c.id }, data: { rank: ranks[i]! } });
  }
  return { rest: !next || left === 1, said: next ? `Make ${next.candidateKey} "${next.title}" next` : null };
}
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
    topic: settings.success ? (settings.data.topic ?? null) : null,
    named: settings.success ? (settings.data.named ?? []) : [],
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
   * job is the Director's to ensure. The owner chooses the story count (`input.stories`: any count from 3 to the
   * format's maximum, else a 409 in plain words; absent, the format's count): the runtime window and the episode cap
   * are scaled by it (scaledRuntimeWindow, scaledEpisodeCapUsd; settings.pilot marks a count below the format's), and
   * the owner may name a lower cap. The owner's brief (`input.brief`) is snapshotted into the settings, where every
   * pitch job of the episode reads it, and recorded on the EPISODE_CREATED event; without one, neither has the key.
   * Refused (409) for a channel that pitches no episode (no guide, not an anthology, no episode budget, archived) or
   * while one is open (PITCHING or PITCHED): two pitches at once leave one.
   *
   * The owner's request, binding where the brief is not: `topic` (the theme is this topic, worded by the writer; one
   * the theme guard refuses — an open episode's theme, or one denied lately — is a 409 that says why), `named` (the
   * stories the owner wants, at most as many as the episode tells: each is pitched, checked, and pinned first, or
   * asked about: named.ts) and `runtimeMinutes` (within the window the format gives the story count, else a 409). All
   * three are snapshotted into the settings and recorded on EPISODE_CREATED. So is `suggest`, how many stories the
   * first pitch suggests (from the story count, else a 409 "To pick 5 stories, ask for at least 5 suggestions", to 12).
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
    // Any count from PILOT_MIN_STORIES to the format's maximum, the owner's choice; the window and the cap scale with it.
    if (stories < PILOT_MIN_STORIES || stories > format.stories!.max) {
      throw new ConflictError(`An episode on ${channel.name} tells ${PILOT_MIN_STORIES} to ${format.stories!.max} stories: ${stories} is not pitched (its anthology format tells at most ${format.stories!.max} stories)`);
    }
    if (input.named && input.named.length > stories) throw new ConflictError(`An episode of ${stories} stories has room for ${stories} named stories, not ${input.named.length}: name fewer, or ask for more stories`);
    // The stories to pick from: at least as many as the episode tells.
    if (input.suggest !== undefined && input.suggest < stories) throw new ConflictError(`To pick ${stories} stories, ask for at least ${stories} suggestions`);
    const window = scaledRuntimeWindow(format, stories);
    const asked = input.runtimeMinutes;
    if (asked && (asked.min < window.min || asked.max > window.max)) {
      throw new ConflictError(`An episode of ${stories} stories on ${channel.name} runs ${window.min} to ${window.max} minutes (its anthology format): ${asked.min} to ${asked.max} minutes is outside that`);
    }
    if (input.topic) {
      const problem = themeGuard(await loadGuardSnapshot(db, channel.id), input.topic, new Date());
      if (problem) throw new ConflictError(`The topic "${input.topic}" ${themeWhy(problem)}: ask for another topic`);
    }
    const production = config.profile.production;
    const episodeCapUsd = scaledEpisodeCapUsd(production.episodeCapUsd, format, stories, input.capUsd)!;
    const caps = capsFor(production, { videoUsd: this.deps.videoCeilingUsd, animationUsd: Number.POSITIVE_INFINITY });
    const storyCapUsd = caps.videoUsd;
    const channelVideoCapUsd = production.videoCapUsd ?? null;
    const settings = EpisodeSettings.parse({
      format,
      commissioning: config.profile.editorial.commissioning,
      pilot: stories < count,
      runtimeMinutes: asked ?? window,
      research: this.deps.researchFor ? this.deps.researchFor(productionMinutes(format)) : null,
      estimates: null,
      ...(input.brief ? { brief: input.brief } : {}),
      ...(input.topic ? { topic: input.topic } : {}),
      ...(input.named ? { named: input.named } : {}),
      ...(input.suggest !== undefined ? { suggest: input.suggest } : {}),
    });
    const request = [
      settings.brief ? `With the owner's brief (${settings.brief.length} characters): it names the stories to consider first, and changes no rule` : null,
      settings.topic ? `The owner asked for the topic "${settings.topic}": it is the theme` : null,
      settings.named ? `The owner named ${settings.named.length} ${settings.named.length === 1 ? 'story' : 'stories'}, each pitched and put first: ${settings.named.map((l) => `"${shortLine(l)}"`).join(', ')}` : null,
      asked ? `The owner asked for ${asked.min}–${asked.max} minutes` : null,
      settings.suggest ? `The owner asked for ${settings.suggest} stories to pick from` : null,
    ].filter((x): x is string => x !== null);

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
            message: `Episode made to be pitched for ${channel.name}: ${stories} stories${stories !== count ? ` (the runtime and the episode cap scaled from the format's ${count} to ${stories})` : ''}, ${settings.runtimeMinutes.min}–${settings.runtimeMinutes.max} minutes, caps $${storyCapUsd} a story (${storyCapNote(caps.video, channelVideoCapUsd)}) and $${episodeCapUsd} the episode (guide v${guide.version})${request.map((r) => `. ${r}`).join('')}`.slice(0, 2000),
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
              ...(settings.topic ? { topic: settings.topic } : {}),
              ...(settings.named ? { named: settings.named } : {}),
              ...(asked ? { runtimeAsked: asked } : {}),
              ...(settings.suggest ? { suggest: settings.suggest } : {}),
            }),
          },
        });
        await recordEpisodeStatus(tx, { frameProjectId: frame.id, episodeId: id, from: null, to: 'PITCHING', reason: `made to be pitched for ${channel.name}`, by: actor });
        return row;
      });
      this.logger.info({ channel: channel.slug, episodeId: id, stories, actor, ...(settings.brief ? { brief: true } : {}), ...(settings.topic ? { topic: true } : {}), ...(settings.named ? { named: settings.named.length } : {}), ...(settings.suggest ? { suggest: settings.suggest } : {}) }, 'episode made to be pitched');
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
   * The owner asks for more stories while the pitch waits for Gate 1 ("Suggest more"): `count` more (1 to 8), for the
   * theme as it stands, steered by an optional note as the brief steers the pitch. Recorded as an EPISODE_MORE_ASKED
   * event on the frame project (who asked, how many, the note), in one transaction under the frame project's lock, then
   * the episode's; then the Director is nudged, and it runs one TOP_UP pitch job for the ask (steps/pitching.ts). Its
   * stories join the pickable ones, ranked after them; the episode stays PITCHED.
   *
   * Refused (409, plain words): an episode still being pitched or whose theme Gate 1 decided; a channel that is not
   * active; a story the owner named still to be answered, or a hold the owner must answer (a weak pitch's hold, Gate
   * 1's to decide, is set aside instead, and set again once the stories are in); an ask still being answered ("We're
   * already finding more stories: they will appear here": a double tap asks once); SUGGEST_MORE.asks asks already (an
   * ask whose job failed or was cancelled is not counted); and no candidate key left (K99). A count past the keys left
   * is cut to them (`asked`).
   */
  async suggestMore(episodeId: string, raw: EpisodeSuggestMoreInput, actor: string): Promise<EpisodeSuggestedMore> {
    const input = EpisodeSuggestMoreInput.parse(raw);
    const { db } = this.deps;
    const found = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
    if (!found) throw new NotFoundError('Episode', episodeId);
    const note = input.note?.trim() || null;
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${found.frameProjectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${episodeId}::uuid FOR UPDATE`;
      const episode = await tx.episode.findUniqueOrThrow({ where: { id: episodeId }, include: { channel: { select: { name: true, status: true } } } });
      if (episode.status === 'PITCHING') throw new ConflictError(`Episode ${episodeId} is still being pitched: ask for more stories once its first suggestions are in`);
      if (episode.status !== 'PITCHED') throw new ConflictError(`The theme of episode ${episodeId} was already decided (the episode is ${episode.status.toLowerCase()}): more stories are suggested only while the pitch waits for Gate 1`);
      if (episode.channel.status !== 'ACTIVE') throw new ConflictError(`${episode.channel.name} is ${episode.channel.status.toLowerCase()}: nothing new starts in it until it is active again`);
      const named = await readNamed(tx, episode.frameProjectId);
      const open = named ? unanswered(named.stories) : [];
      if (open.length) {
        throw new ConflictError(`Episode ${episodeId} waits for your answer on ${open.length === 1 ? 'a story' : `${open.length} stories`} you named: ${open.map((s) => `"${shortLine(s.line)}"`).join(', ')}. Answer that first, then ask for more stories`);
      }
      // A hold: the pitch's own (a weak pitch: no escalation, or the Director's with no choice) is Gate 1's to decide,
      // so it is set aside while the stories are found; any other waits for the owner's answer.
      let held: string | null = null;
      if (episode.holdReason) {
        const escalation = episode.heldAt ? await tx.projectEvent.findFirst({ where: { projectId: episode.frameProjectId, type: EPISODE_ESCALATED, createdAt: episode.heldAt }, orderBy: { id: 'desc' } }) : null;
        const data = EpisodeEscalatedData.safeParse(escalation?.data);
        const ownHold = escalation ? data.success && data.data.kind === 'pitch' && data.data.choices.length === 0 : episode.holdReason.startsWith(PITCH_HOLD_PREFIX);
        if (!ownHold) throw new ConflictError(`Episode ${episodeId} is held (${holdSentenceOf(episode.holdReason)}): answer the hold first, then ask for more stories`);
        held = episode.holdReason;
      }
      const asks = await readOwnerAsks(tx, episode.frameProjectId);
      if (asks.some(askOpen)) throw new ConflictError("We're already finding more stories: they will appear here");
      const used = asks.filter(askCounted).length;
      if (used >= SUGGEST_MORE.asks) throw new ConflictError(`You have asked for more stories ${SUGGEST_MORE.asks} times on this episode, the most there is: pick from the stories suggested so far`);
      const keys = await tx.episodeCandidate.findMany({ where: { episodeId }, select: { candidateKey: true } });
      const room = MAX_CANDIDATE_NUMBER - Math.max(0, ...keys.map((c) => Number(c.candidateKey.slice(1)) || 0));
      if (room < 1) throw new ConflictError(`Episode ${episodeId} has used every candidate key (K1–K${MAX_CANDIDATE_NUMBER}): no more stories are suggested for it`);
      const asked = Math.min(input.count, room);
      // The hold an earlier ask set aside that the Director has not set again yet: this ask carries it.
      const last = asks.at(-1);
      if (!held && last?.held && !last.restored) held = last.held;
      if (episode.holdReason) await tx.episode.update({ where: { id: episodeId }, data: { holdReason: null, heldAt: null } });
      const data = EpisodeMoreAskedData.parse({ episodeId, count: asked, requested: input.count, note, held, by: actor });
      const stories = `${asked} more ${asked === 1 ? 'story' : 'stories'}`;
      const event = await tx.projectEvent.create({
        data: {
          projectId: episode.frameProjectId,
          type: EPISODE_MORE_ASKED,
          message: `${actor} asked for ${stories} for "${episode.theme}"${asked < input.count ? ` (${input.count} asked: the candidate keys left)` : ''}${note ? `: "${note}"` : ''}${episode.holdReason ? `. The pitch's hold (${holdSentenceOf(episode.holdReason)}) is set aside until they are in` : ''}`.slice(0, 2000),
          data: json(data),
        },
        select: { id: true, createdAt: true },
      });
      return { episodeId, asked, requested: input.count, note, askedBy: actor, askedAt: event.createdAt.toISOString(), askId: event.id, asksLeft: SUGGEST_MORE.asks - used - 1 } satisfies EpisodeSuggestedMore;
    });
    this.logger.info({ episodeId, asked: result.asked, askId: result.askId, actor }, 'the owner asked for more stories');
    this.nudge(episodeId);
    return result;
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
   *
   * The stories the owner named (named.ts): approval is a 409 while one is still to be answered (missing, or being
   * looked for again), naming it; the pinned ones keep the first ranks, in the owner's order, without being put
   * first, and `first` orders the others after them (pinned and first together at most the stories the episode tells).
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
      // The owner's "Suggest more" still being answered (suggestMore takes the same locks): its job's work is not wasted.
      if ((await readOwnerAsks(tx, episode.frameProjectId)).some(askOpen)) throw new ConflictError("We're still finding more stories for this episode: pick once they are in");
      const now = new Date();
      const named = await readNamed(tx, episode.frameProjectId);
      const open = named ? unanswered(named.stories) : [];
      if (input.decision === 'APPROVE' && open.length) {
        throw new ConflictError(
          `Episode ${episodeId} waits for your answer on ${open.length === 1 ? 'a story' : `${open.length} stories`} you named: ${open.map((s) => `"${shortLine(s.line)}" (${s.status === 'LOOKING' ? 'being looked for again' : 'not confirmed'})`).join(', ')}. Answer the hold (keep looking, drop it or swap in a spare) before Gate 1 approves the theme`,
        );
      }
      const pinned = named ? pinnedKeys(named.stories) : [];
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
      // The candidates the owner puts first: the lowest ranks among the pitched ones after the pinned, in the order given.
      const first = input.decision === 'APPROVE' ? (input.first ?? []).filter((key) => !pinned.includes(key)) : [];
      // The pinned stories the owner did not strike: they stay first.
      const kept = input.decision === 'APPROVE' ? pinned.filter((key) => !strike.includes(key)) : [];
      if (first.length) {
        if (kept.length + first.length > episode.storiesTarget) {
          throw new ConflictError(
            `Episode ${episodeId} tells ${episode.storiesTarget} stories: at most ${episode.storiesTarget} candidates are put first, not ${kept.length + first.length}${kept.length ? ` (${kept.length} you named ${kept.length === 1 ? 'is' : 'are'} first already)` : ''}`,
          );
        }
        const all = await tx.episodeCandidate.findMany({ where: { episodeId }, select: { id: true, candidateKey: true, status: true, rank: true } });
        for (const key of first) {
          const c = all.find((x) => x.candidateKey === key);
          if (!c) throw new NotFoundError('Candidate', `${key} of episode ${episodeId}`);
          if (c.status !== 'PITCHED') throw new ConflictError(`Candidate ${key} is ${c.status.toLowerCase()}: only a pitched candidate is put first`);
        }
      }
      // The pitched candidates' own rank values, handed out again in the new order: no rank is added, none is lost.
      if (first.length || kept.length) await rankPitched(tx, episodeId, [...kept, ...first]);
      const status: EpisodeStatus = input.decision === 'APPROVE' ? 'COMMISSIONING' : 'DENIED';
      const pitchHold = episode.holdReason?.startsWith(PITCH_HOLD_PREFIX) === true;
      // "Make one story first" (PILOT-SAFE-1, SW-040): chosen with the approval, kept on the episode.
      const oneStoryFirst = input.decision === 'APPROVE' && input.oneStoryFirst === true;
      await tx.episode.update({
        where: { id: episodeId },
        data: { status, themeDecidedBy: actor, themeDecidedAt: now, themeReason: reason, ...(input.decision === 'APPROVE' && pitchHold ? { holdReason: null, heldAt: null } : {}), ...(oneStoryFirst ? { oneStoryFirst: true } : {}) },
      });
      if (input.decision === 'DENY') await tx.project.update({ where: { id: episode.frameProjectId }, data: { archivedAt: now } });
      await recordEpisodeStatus(tx, { frameProjectId: episode.frameProjectId, episodeId, from: 'PITCHED', to: status, reason: input.decision === 'APPROVE' ? 'Gate 1: the theme was approved' : 'Gate 1: the theme was denied', by: actor });
      const message =
        input.decision === 'APPROVE'
          ? `Gate 1: ${actor} approved the theme "${episode.theme}"${strike.length ? `, striking ${strike.join(', ')}${retire ? ' (retired)' : ''}` : ''}${kept.length ? `, the stories they named first (${kept.join(', ')})` : ''}${first.length ? `, putting ${first.join(', ')} first${kept.length ? ' after them' : ''}` : ''}${oneStoryFirst ? ', making one story first' : ''}${reason ? `: ${reason}` : ''}`
          : `Gate 1: ${actor} denied the theme "${episode.theme}": ${reason}. The frame project is archived`;
      const decided = await tx.projectEvent.create({ data: { projectId: episode.frameProjectId, type: EPISODE_EVENTS.THEME_DECIDED, message, data: json({ episodeId, decision: input.decision, actor, reason, strike, strikeRetire: retire, ...(first.length ? { first } : {}), ...(kept.length ? { pinned: kept } : {}), ...(oneStoryFirst ? { oneStoryFirst: true } : {}) }) }, select: { id: true } });
      // The learning loop's record (LEARNING_LOOP.md §3.2): the stories picked and left, and each strike's ledger row.
      const captured = await captureFact(tx, { event: decided.id }, { live: true, logger: this.logger });
      for (const key of strike) await captureFact(tx, { ledger: DECISION_KEYS.strike(episodeId, key) }, { live: true, logger: this.logger });
      return { episodeId, decision: input.decision, status, theme: episode.theme, struck: strike, retired: retire, first, reason, decidedBy: actor, decidedAt: now.toISOString(), ...(oneStoryFirst ? { oneStoryFirst: true } : {}), ownerDecision: primaryDecision(captured) } satisfies ThemeDecision;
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
   *     A story whose research failed for another reason than its evidence is retried by the Director. A story (or the
   *     frame) its Autopilot escalated (member-escalated) has its Autopilot nudged to look again.
   *   - REPITCH: one more repitch and a fresh round of replacements for the episode (replacements.ts loopAllowance).
   *   - PROCEED: the episode tells the stories at hand (accepted, or still in research), never fewer than
   *     PILOT_MIN_STORIES: storiesTarget is lowered to that count (never raised).
   *   - REPLACE: the named story is taken out (candidate REJECTED, its project archived, ledger `replace:`), and the
   *     Director commissions its replacement.
   *   - KEEP_LOOKING, DROP, SWAP (`named`: the number of a story the owner named that the pitch could not confirm;
   *     named.ts): KEEP_LOOKING once per story (it is LOOKING: the Director queues one NAMED pitch job for it); DROP (its
   *     place goes to the next story by rank); SWAP `candidateKey` (any pitched candidate not pinned already; the choice
   *     names the best spare): that story is pinned in its place. The named stories' state is written whole.
   * One transaction under the frame project's lock, then the episode's: the hold is cleared and EPISODE_RESUMED is
   * written (its kind, code and the escalation it answers). Then the Director is nudged (onDecided).
   */
  async resume(episodeId: string, raw: EpisodeResumeInput, actor: string): Promise<EpisodeResumption> {
    const input = EpisodeResumeInput.parse(raw);
    const { db } = this.deps;
    const found = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
    if (!found) throw new NotFoundError('Episode', episodeId);
    const note = input.note?.trim() || null;
    /** On CONTINUE, the episode's open projects (the frame and its stories): their Autopilots look again; on GRANT, the story given more. */
    let lookAgain: string[] = [];
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${found.frameProjectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${episodeId}::uuid FOR UPDATE`;
      const episode = await tx.episode.findUniqueOrThrow({ where: { id: episodeId }, include: { channelGuide: { select: { version: true } } } });
      // KI-1008: a page says which question it answers. The second of two taps, or a tap on a page left open or one
      // refresh behind, answers nothing, and is told so in plain words.
      if (!episode.holdReason || !episode.heldAt) throw new ConflictError(input.heldAt ? ANSWERED : `Episode ${episodeId} is not held: there is nothing to resume`);
      if (input.heldAt && Date.parse(input.heldAt) !== episode.heldAt.getTime()) throw new ConflictError(ANSWERED_ALREADY);
      const escalation = await tx.projectEvent.findFirst({ where: { projectId: episode.frameProjectId, type: EPISODE_ESCALATED, createdAt: episode.heldAt }, orderBy: { id: 'desc' } });
      const held = EpisodeEscalatedData.safeParse(escalation?.data);
      // A pitch's own hold the Director set (a weak pitch, once the stories the owner named are answered) offers no
      // choice: Gate 1 decides it, as it does the hold the pitch job sets.
      if (!escalation || !held.success || (held.data.kind === 'pitch' && held.data.choices.length === 0)) {
        throw new ConflictError(
          episode.holdReason.startsWith(PITCH_HOLD_PREFIX) ? `Episode ${episodeId} is held for its pitch: Gate 1 decides it (approve the theme, or deny it)` : `Episode ${episodeId} is held (${episode.holdReason}), but not by the Director: there is no choice to make here`,
        );
      }
      // A SWAP choice names the best spare; any spare may be swapped in (checked below), so it is matched by its story.
      const choice = held.data.choices.find(
        (c) => c.action === input.action && (input.action !== 'REPLACE' || c.candidateKey === input.candidateKey) && (c.named ?? null) === (input.named ?? null),
      );
      if (!choice) {
        const offered = held.data.choices.map((c) => [c.action, c.named ? `named ${c.named}` : null, c.candidateKey ?? null].filter(Boolean).join(' ')).join(', ') || 'none';
        throw new ConflictError(`The hold on episode ${episodeId} offers ${offered}, not ${[input.action, input.named ? `named ${input.named}` : null, input.candidateKey ?? null].filter(Boolean).join(' ')}`);
      }
      const stop = FIRST_STOP_KEY.exec(held.data.key);
      const keep = stop?.[1] === 'watch' && input.action === 'CONTINUE' ? stop[2]! : null;
      if (input.action === 'CONTINUE' && input.candidateKey && !keep) throw new ConflictError(NOT_ASKED_NEXT);
      const answered = input.named ? await this.answerNamed(tx, episode, input.action, input.named, input.candidateKey ?? null, actor) : null;
      if (input.action === 'CONTINUE') {
        const open = await tx.project.findMany({ where: { archivedAt: null, OR: [{ id: episode.frameProjectId }, { episodeId, kind: 'EPISODE_STORY' }] }, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        lookAgain = open.map((p) => p.id);
      }
      let storiesTarget = episode.storiesTarget;
      if (input.action === 'PROCEED') {
        const live = await tx.episodeCandidate.count({ where: { episodeId, status: { in: ['ACCEPTED', 'RESEARCHING'] }, project: { archivedAt: null } } });
        if (live < PILOT_MIN_STORIES) throw new ConflictError(`Episode ${episodeId} has ${live} stories at hand: an episode tells at least ${PILOT_MIN_STORIES}`);
        storiesTarget = Math.min(episode.storiesTarget, live);
      }
      const now = new Date();
      // "Make one story first" (PILOT-SAFE-1): "Looks good" lets story 1 be made; "Make the rest" lets the others start.
      // KI-1008: so does the last story asked for; any other one asked for is let start alone.
      const next = keep ? await keepStory(tx, { ...episode, storiesTarget }, input.candidateKey ?? null) : null;
      let firstStory: { firstStoryProjectId?: string | null; restStartedAt?: Date } = {};
      if (stop?.[1] === 'script' && input.action === 'CONTINUE') firstStory = { firstStoryProjectId: stop[2]! };
      if (next) firstStory = next.rest ? { restStartedAt: now } : { firstStoryProjectId: null };
      // KI-1008: with the stories at hand as all the episode tells, none is left to ask for next.
      if (input.action === 'PROCEED' && episode.oneStoryFirst && !episode.restStartedAt) firstStory = { restStartedAt: now };
      await tx.episode.update({ where: { id: episodeId }, data: { holdReason: null, heldAt: null, storiesTarget, ...firstStory } });
      // "Looks good": story 1's Autopilot takes it on at once (voice, storyboard, render).
      if (stop && input.action === 'CONTINUE' && stop[1] === 'script') lookAgain = [...lookAgain, stop[2]!];
      // Their words at a stop: an episode note the other stories' briefs carry ("The owner said, about story 1: …"),
      // which the episode's page offers to make a channel rule (never on its own).
      if (stop && input.action === 'CHANGE' && note) {
        await tx.reviewNote.create({ data: { channelId: episode.channelId, projectId: stop[2]!, targetKind: 'episode', targetRef: episodeId, text: note.slice(0, 4000), author: actor } });
      }
      const data = EpisodeResumedData.parse({ episodeId, action: input.action, candidateKey: input.candidateKey ?? null, note, kind: held.data.kind, code: held.data.code, escalationId: escalation.id, by: actor, ...(input.named ? { named: input.named } : {}), ...(keep ? { keptStory: keep } : {}) });
      const event = await tx.projectEvent.create({
        data: {
          projectId: episode.frameProjectId,
          type: EPISODE_RESUMED,
          message: `${actor} cleared the hold (${held.data.kind}): ${answered ?? next?.said ?? choice.label}${storiesTarget !== episode.storiesTarget ? ` (the episode tells ${storiesTarget} stories)` : ''}${note ? `: ${note}` : ''}`.slice(0, 2000),
          data: json(data),
        },
        select: { id: true },
      });
      let replaced: string | null = null;
      if (input.action === 'REPLACE') {
        const c = await tx.episodeCandidate.findUnique({ where: { episodeId_candidateKey: { episodeId, candidateKey: input.candidateKey! } } });
        if (!c) throw new NotFoundError('Candidate', `${input.candidateKey} of episode ${episodeId}`);
        if (!['RESEARCHING', 'ACCEPTED', 'STANDBY'].includes(c.status)) throw new ConflictError(`Candidate ${c.candidateKey} is ${c.status.toLowerCase()}: only a story in the episode is replaced`);
        // KI-968: a story already made is not thrown away from a hold, whatever choices the hold was written with: one
        // tap archived its project, and nothing brings an episode's project back.
        if (c.projectId && (await madeNow(tx, c.projectId))) {
          throw new ConflictError(`"${c.title}" is already made, so it is not replaced. Go on with it, or make it again on its own pages`);
        }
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
      const reopened = input.action === 'REOPEN' ? await this.reopenFromHold(tx, episode, held.data.key, actor, note) : null;
      if (input.action === 'ACCEPT') await this.acceptRender(tx, episode, held.data.key, actor, note);
      if (input.action === 'GRANT') {
        const replaceable = held.data.choices.some((c) => c.action === 'REPLACE');
        lookAgain = [await this.grantFromHold(tx, episode, held.data.key, actor, note, replaceable)];
      }
      // KI-984: "Fix this" on a story's finished render: their words are kept as a note on that render, as a note
      // written on its Animation page is, where they can become a rule of the channel.
      if (!stop && input.action === 'CHANGE' && note) {
        const of = await this.heldRender(tx, held.data.key);
        await tx.reviewNote.create({ data: { channelId: episode.channelId, projectId: of.projectId, targetKind: 'render', targetRef: of.renderId, text: note.slice(0, 4000), author: actor } });
      }
      // The learning loop's record, once the answer's own writes are in (LEARNING_LOOP.md §3.2).
      const captured = await captureFact(tx, { event: event.id }, { live: true, logger: this.logger });
      return { episodeId, action: input.action, kind: holdKindOf(episode.holdReason) ?? held.data.kind, code: held.data.code, status: reopened?.status ?? episode.status, storiesTarget, replaced, ...(reopened ? { reopened: reopened.projectId } : {}), named: input.named ?? null, resumedBy: actor, eventId: event.id, ownerDecision: primaryDecision(captured) } satisfies EpisodeResumption;
    });
    this.logger.info({ episodeId, action: result.action, kind: result.kind, code: result.code, ...(result.replaced ? { replaced: result.replaced } : {}), ...(result.reopened ? { reopened: result.reopened } : {}) }, "the owner cleared the episode's hold");
    this.nudge(episodeId);
    if (result.reopened) this.nudgeStory(result.reopened);
    // After a fix made elsewhere (the voice set, names decided, the channel resumed, a cap raised) the step an Autopilot
    // could not take, or waited for without an escalation (names), is tried again: every open project's Autopilot looks.
    for (const projectId of lookAgain) this.nudgeStory(projectId);
    return result;
  }

  /**
   * The owner's answer about a story they named (in resume's transaction): the named stories' state, written whole
   * with what changed, and the pinned stories ranked first (SWAP). Returns what was done, in a sentence. A 409 when the
   * story is not one to answer for any more (pinned or dropped meanwhile), when KEEP_LOOKING was used for it already,
   * or when the story to swap in is not a pitched candidate, or is in another named story's place.
   */
  private async answerNamed(tx: Prisma.TransactionClient, episode: Episode, action: EpisodeResumeAction, n: number, candidateKey: string | null, actor: string): Promise<string> {
    const state = await readNamed(tx, episode.frameProjectId);
    const story = state?.stories.find((s) => s.named === n);
    if (!state || !story) throw new ConflictError(`Episode ${episode.id} has no story named ${n}`);
    const short = `"${shortLine(story.line)}"`;
    if (story.status !== 'MISSING' && story.status !== 'LOOKING') throw new ConflictError(`The story you named ${short} is ${story.status.toLowerCase()} already: there is nothing to answer for it`);
    let next: NamedStory;
    let done: string;
    if (action === 'KEEP_LOOKING') {
      if (story.status !== 'MISSING' || story.lookedAgain) throw new ConflictError(`The pitch looked for ${short} once more already: drop it, or swap in a spare`);
      next = { ...story, status: 'LOOKING', lookedAgain: true };
      done = `keep looking for ${short} (one more pitch call)`;
    } else if (action === 'DROP') {
      next = { ...story, status: 'DROPPED', key: null };
      done = `drop ${short}: its place goes to the next story`;
    } else {
      const pinned = pinnedKeys(state.stories);
      const c = candidateKey ? await tx.episodeCandidate.findUnique({ where: { episodeId_candidateKey: { episodeId: episode.id, candidateKey } } }) : null;
      if (!c) throw new NotFoundError('Candidate', `${candidateKey} of episode ${episode.id}`);
      if (c.status !== 'PITCHED') throw new ConflictError(`Candidate ${c.candidateKey} is ${c.status.toLowerCase()}: only a pitched candidate is swapped in`);
      if (pinned.includes(c.candidateKey)) throw new ConflictError(`Candidate ${c.candidateKey} is in the place of another story you named: swap in a spare`);
      next = { ...story, status: 'PINNED', key: c.candidateKey, swapped: true };
      done = `swap in ${c.candidateKey} "${shortLine(c.title)}" for ${short}`;
    }
    const stories = state.stories.map((s) => (s.named === n ? next : s));
    await writeNamed(tx, { frameProjectId: episode.frameProjectId, episodeId: episode.id, stories, message: `${actor}: ${done}` });
    if (action === 'SWAP') await rankPitched(tx, episode.id, pinnedKeys(stories));
    return done;
  }

  /**
   * GRANT (PILOT-DRY), in resume's transaction (the frame project and the episode locked): the story over its share
   * that the hold is about (its key names the story and the Autopilot's escalation, whose words name the step and the
   * overrun) is given more from what the episode has not committed: overshareGrantUsd on the episode's budget now, as
   * the hold offered it. The GRANT commitment is checked against the episode cap first (a 409 with the numbers when it
   * does not fit). EPISODE_BUDGET_GRANTED on the frame project raises the story's cap (grantsFor), which the Autopilot's
   * own budget check reads; the caller nudges the story, whose Autopilot tries the step again. Returns the story project.
   * Refused for want of room, it names only what the owner can do (KI-968): replacing the story where the hold offers
   * it (`replaceable`) and the story is not made yet, else a higher budget for the episode.
   */
  private async grantFromHold(
    tx: Prisma.TransactionClient,
    episode: Episode,
    key: string,
    actor: string,
    note: string | null,
    replaceable: boolean,
  ): Promise<string> {
    const of = escalationOfKey(key);
    if (!of) throw new ConflictError("GRANT gives a story over its share more from the episode's budget: this hold is about something else");
    const ev = await tx.projectEvent.findFirst({ where: { id: of.eventId, projectId: of.projectId, type: 'AUTOPILOT_ACTION' }, select: { message: true, project: { select: { title: true } } } });
    const over = ev ? overshareOf(ev.message) : null;
    if (!ev || !over) throw new ConflictError('The step this hold is about cannot be read from its escalation: decide the story on its own page');
    const title = ev.project.title;
    const budget = await episodeBudget(tx, episode.id);
    const grantUsd = overshareGrantUsd(over, budget.storyCapUsd, budget.headroomUsd);
    const x = grantUsd === null ? null : commitmentUsd(grantCommitment(budget, of.projectId, grantUsd));
    if (grantUsd === null || x === null || budget.committedUsd + x > budget.episodeCapUsd + 1e-9) {
      const next =
        replaceable && !(await madeNow(tx, of.projectId))
          ? 'Replace the story, or go on without it'
          : `Raise the episode's budget first ("Change budget" on this page), then give the story more`;
      throw new ConflictError(
        `"${title}" needs $${Math.max(0, over.toUsd - over.capUsd).toFixed(2)} more than its share for ${over.what}, and the episode has $${budget.committedUsd.toFixed(2)} committed of its $${budget.episodeCapUsd.toFixed(2)} cap: there is no room to give it more. ${next}`,
      );
    }
    const data = EpisodeBudgetGrantData.parse({ projectId: of.projectId, usd: grantUsd, reason: `${actor} gave "${title}" more than its share: ${over.what} would have taken it to $${over.toUsd.toFixed(2)} of its $${over.capUsd.toFixed(2)}${note ? `: ${note}` : ''}`.slice(0, 1000) });
    await tx.projectEvent.create({ data: { projectId: episode.frameProjectId, type: EPISODE_BUDGET_GRANTED, message: `${actor} granted "${title}" $${grantUsd.toFixed(2)} from the episode's budget: it would have gone over its share`.slice(0, 2000), data: json(data) } });
    return of.projectId;
  }

  /**
   * ACCEPT (KI-360): the story's render the Judge would not pass is kept as it is, as the story's segment; or, where the
   * Judge only advised on it (L0-EP: the channel at L0), the render its owner keeps. The hold's key names the story and
   * the Autopilot's escalation (or its advice); that event names the judgement, and the judgement the render, which
   * must have finished with its video. EPISODE_RENDER_ACCEPTED on the frame project is the durable fact PRODUCING marks
   * the segment from (segmentMarks), as it does from the Autopilot's own pass.
   */
  private async acceptRender(tx: Prisma.TransactionClient, episode: Episode, key: string, actor: string, note: string | null): Promise<void> {
    // KI-984: "Keep it as it is" where story 1's fix needed more money: the stop to watch it comes back with it
    // (first-story.ts fixOutcome), and only "Make the rest" there keeps it.
    if (key.startsWith(FIRST_WATCH_BUDGET)) return;
    const { projectId, renderId, judgementId, title, advisory, verdict } = await this.heldRender(tx, key);
    await tx.projectEvent.create({
      data: {
        projectId: episode.frameProjectId,
        type: EPISODE_RENDER_ACCEPTED,
        // KI-641: a render the Judge only advised on (L0-EP) is said as such, with its verdict.
        message: `${actor} kept the render of "${title}" as it is (${advisory ? `the Judge only advised on it: ${verdict}` : verdict === 'PASS' ? 'the Judge passed it' : 'the Judge would not pass it'}): it is the story's segment${note ? `: ${note}` : ''}`.slice(0, 2000),
        data: { episodeId: episode.id, projectId, renderId, judgementId, by: actor },
      },
    });
  }

  /**
   * The finished render a hold is about, with the judgement it is kept from (KI-984: read alike for keeping it and for
   * a fix to it): from the Autopilot's event its key names, or, where a story's earlier video is offered back, the
   * render its part of the running order had, with the Judge's newest look at it. A 409 says what is wrong with it.
   */
  private async heldRender(tx: Prisma.TransactionClient, key: string) {
    const earlier = key.startsWith(STORY_EARLIER) ? key.slice(STORY_EARLIER.length).split(':')[0]! : null;
    if (earlier) {
      const p = await tx.project.findUnique({ where: { id: earlier }, select: { episode: { select: { id: true, orderVersion: true } } } });
      const segment = p?.episode ? await tx.episodeSegment.findFirst({ where: { episodeId: p.episode.id, orderVersion: p.episode.orderVersion, role: 'STORY', storyProjectId: earlier }, select: { animationRenderId: true } }) : null;
      const last = segment?.animationRenderId ? await tx.judgement.findFirst({ where: { projectId: earlier, gate: 'ANIMATION', artifactId: segment.animationRenderId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } }) : null;
      return this.judgedRender(tx, earlier, last?.id ?? null);
    }
    const of = escalationOfKey(key);
    if (!of) throw new ConflictError("This answer is about a story's finished render, and this hold is about something else");
    const ev = await tx.projectEvent.findFirst({ where: { id: of.eventId, projectId: of.projectId, type: 'AUTOPILOT_ACTION' }, select: { data: true } });
    const judgementId = (ev?.data as { judgementId?: unknown } | null | undefined)?.judgementId;
    return this.judgedRender(tx, of.projectId, typeof judgementId === 'string' ? judgementId : null);
  }

  private async judgedRender(tx: Prisma.TransactionClient, projectId: string, judgementId: string | null) {
    const judgement = judgementId ? await tx.judgement.findFirst({ where: { id: judgementId, projectId, gate: 'ANIMATION' }, select: { id: true, artifactId: true, advisory: true, verdict: true } }) : null;
    if (!judgement) throw new ConflictError('The render this hold is about cannot be found from its escalation: watch it on its Animation page, and render it again there if you need to');
    const render = await tx.animationRender.findFirst({ where: { id: judgement.artifactId, projectId }, select: { id: true, status: true, assetId: true, project: { select: { title: true } } } });
    if (!render || render.status !== 'SUCCEEDED' || !render.assetId) throw new ConflictError(`The render this hold is about ${render ? `is ${render.status.toLowerCase()}${render.assetId ? '' : ', without its video'}` : 'cannot be found'}: only a finished render is kept as it is`);
    return { projectId, renderId: render.id, judgementId: judgement.id, title: render.project.title, advisory: judgement.advisory, verdict: judgement.verdict };
  }

  /**
   * What the episode does with a new video of one of its stories (DIRECTOR-4; null: it has no video of it yet, so it
   * takes the new one once its owner keeps it; or the project is no story of an episode). An episode takes a story's
   * video once: from then on a new one is made, paid for, and not used, and nothing said so. Its owner can have it used
   * instead while the episode is still being produced; later, the finished episode is sent back.
   */
  async videoInEpisode(projectId: string, db: Database | Prisma.TransactionClient = this.deps.db): Promise<EpisodeUseView | null> {
    const p = await db.project.findUnique({ where: { id: projectId }, select: { kind: true, episode: { select: { id: true, status: true, orderVersion: true } } } });
    if (p?.kind !== 'EPISODE_STORY' || !p.episode) return null;
    const { id: episodeId, status, orderVersion } = p.episode;
    const has = await db.episodeSegment.count({ where: { episodeId, orderVersion, role: 'STORY', storyProjectId: projectId, status: 'RENDERED' } });
    if (!has) return null;
    const cannot = (why: string, href: string | null = null): EpisodeUseView => ({ episodeId, canUse: false, why, href });
    if (status === 'AWAITING_APPROVAL') return cannot(USE_NEW_VIDEO.finished, `/episodes/${episodeId}`);
    if (status === 'ASSEMBLING' || status === 'QA') return cannot(USE_NEW_VIDEO.assembling, `/episodes/${episodeId}`);
    if (status === 'APPROVED' || status === 'PUBLISHED') return cannot(USE_NEW_VIDEO.approved);
    if (EPISODE_NOT_STOPPABLE.includes(status)) return cannot(USE_NEW_VIDEO.over);
    if (status !== 'PRODUCING') return cannot(USE_NEW_VIDEO.early, `/episodes/${episodeId}`);
    const room = await canCommit(db, episodeId, commitmentUsd(grantCommitment(await episodeBudget(db, episodeId), projectId, 0)));
    return room.ok ? { episodeId, canUse: true, why: null, href: null } : cannot(USE_NEW_VIDEO.budget, `/episodes/${episodeId}`);
  }

  /**
   * "Use the new one in the episode" (DIRECTOR-4), in the transaction that asks for the render, before it locks the
   * story: under the episode's lock the story's part leaves RENDERED (reopenStory, granting nothing), so PRODUCING takes
   * the first render made from now on. If that render is not made, the earlier video is offered back (producing.ts
   * earlierVideo). Only ever on the owner's tap; a 409 says why it cannot be, and nothing is started then.
   */
  async useNewVideo(tx: Prisma.TransactionClient, projectId: string, actor: string): Promise<void> {
    const p = await tx.project.findUnique({ where: { id: projectId }, select: { episodeId: true } });
    if (p?.episodeId) await lockEpisode(tx, p.episodeId);
    const use = await this.videoInEpisode(projectId, tx);
    if (!use) throw new ConflictError('The episode has no earlier video of this story to replace. Reload the page, then ask for the render again. Nothing was started');
    if (!use.canUse) throw new ConflictError(`${use.why} Nothing was started`);
    await reopenStory(tx, { episodeId: use.episodeId, projectId, grantUsd: 0, reason: NEW_VIDEO_MEANT, by: actor });
  }

  /**
   * What the render "Fix this" asks for on the episode's page may spend, read as the Director reads it when it asks for
   * it (askForRender), so its owner sees the price and the limit before they send their words (DIRECTOR-3). `shortUsd`:
   * what they are asked to allow first, because the story's share does not cover it. Where the episode's budget has no
   * room for that either, their yes to it could start nothing: they are told before they send anything, and the episode
   * is not put on hold for it. Null: no storyboard to render.
   */
  async renderAgainRoom(projectId: string, fixes: { animation: Pick<AnimationService, 'estimate'>; renderCeilingUsd: number }): Promise<Pick<RenderAgainView, 'aboutUsd' | 'limitUsd' | 'shortUsd' | 'blocked'> | null> {
    const { db, videoCeilingUsd } = this.deps;
    const project = await db.project.findUnique({ where: { id: projectId }, select: { episodeId: true } });
    const storyboard = await db.storyboard.findFirst({ where: { projectId, ...APPROVED_WHOLE_BOARD }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    if (!project?.episodeId || !storyboard) return null;
    const room = await renderRoom(db, { deps: { fixes, videoCeilingUsd }, episodeId: project.episodeId }, projectId, storyboard, { whole: true });
    const over = room.totalUsd !== null && room.totalUsd > room.ceilingUsd;
    const tooDear = over ? `The render is over the most one render may cost ($${room.ceilingUsd.toFixed(2)})` : null;
    const needs = room.episodeNeedsUsd === null ? null : Math.ceil(Math.round(room.episodeNeedsUsd * 100) / 100);
    const first = `It has to be at least $${needs} first: change it with “Change budget” on the episode’s page`;
    const noRoom = needs === null ? null : `The episode’s budget has no room for it. ${first}`;
    const blocked = room.blocked ?? tooDear ?? noRoom;
    const limitUsd = room.totalUsd === null || over ? null : renderMaxCostUsd(Math.min(room.ceilingUsd, room.remainingUsd + room.riseUsd), room.totalUsd);
    return { aboutUsd: room.totalUsd, limitUsd, shortUsd: room.riseUsd, blocked };
  }

  /**
   * REOPEN (KI-207), in resume's transaction (the frame project and the episode locked): the finished story the hold is
   * about (its key, `story-rewound:<projectId>:<phaseSeq>`) is reopened through reopenStory, granted its fix: the
   * words route's estimate when it was rewound to its script or before, else the visual route's (each less the tail,
   * FIX_TAIL_USD), and the frame granted what the new cut needs of it (NEW_CUT_FRAME_USD: QA, packaging and the FINAL
   * verdict). The whole commitment is checked against the episode cap first (a 409 with the numbers when it does not
   * fit). An episode past production (assembling, in QA or at Gate 2) goes back to PRODUCING in the same transaction,
   * so the cut made before can no longer be approved while the story is made again. Not once the episode is approved
   * for publishing, or over. Returns the story project reopened and the episode's status.
   */
  private async reopenFromHold(tx: Prisma.TransactionClient, episode: Episode, key: string, actor: string, note: string | null): Promise<{ projectId: string; status: EpisodeStatus }> {
    const m = /^story-rewound:([0-9a-f-]{36}):\d+$/i.exec(key);
    if (!m) throw new ConflictError('REOPEN answers the hold on a finished story rewound by hand: this hold is about something else');
    if (['APPROVED', 'PUBLISHED', 'REJECTED', 'CANCELLED', 'DENIED'].includes(episode.status)) throw new ConflictError(`Episode ${episode.id} is ${episode.status.toLowerCase()}: its stories are not reopened`);
    const projectId = m[1]!;
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { status: true, title: true } });
    if (!project) throw new NotFoundError('Project', projectId);
    const words = statusIndex(project.status) <= statusIndex('SCRIPT_APPROVED');
    const grantUsd = Math.round((FIX_ROUTE_ESTIMATES_USD[words ? 'STORY_WORDS' : 'STORY_VISUAL'] - FIX_TAIL_USD) * 100) / 100;
    const budget = await episodeBudget(tx, episode.id);
    const x = commitmentUsd(grantCommitment(budget, projectId, grantUsd)) + commitmentUsd(grantCommitment(budget, episode.frameProjectId, NEW_CUT_FRAME_USD));
    if (budget.committedUsd + x > budget.episodeCapUsd + 1e-9) {
      throw new ConflictError(
        `Reopening "${project.title}" commits $${x.toFixed(2)} (its unspent cap, a $${grantUsd.toFixed(2)} grant for its fix, and $${NEW_CUT_FRAME_USD.toFixed(2)} for the new cut's QA, packaging and final review): the episode has $${budget.committedUsd.toFixed(2)} committed of its $${budget.episodeCapUsd.toFixed(2)} cap, so it cannot be reopened. Go on with the story as it was rendered, or raise the cap`,
      );
    }
    await reopenStory(tx, { episodeId: episode.id, projectId, grantUsd, reason: `${actor} reopened "${project.title}" after it was rewound by hand${note ? `: ${note}` : ''}`.slice(0, 1000), by: actor });
    const frameGrant = EpisodeBudgetGrantData.parse({ projectId: episode.frameProjectId, usd: NEW_CUT_FRAME_USD, reason: `QA, packaging and the final review of the new cut after "${project.title}" was reopened by ${actor}`.slice(0, 1000) });
    await tx.projectEvent.create({ data: { projectId: episode.frameProjectId, type: EPISODE_BUDGET_GRANTED, message: `The frame was granted $${NEW_CUT_FRAME_USD.toFixed(2)} for the new cut after "${project.title}" was reopened`.slice(0, 2000), data: json(frameGrant) } });
    if (episode.status === 'ASSEMBLING' || episode.status === 'QA' || episode.status === 'AWAITING_APPROVAL') {
      await tx.episode.update({ where: { id: episode.id }, data: { status: 'PRODUCING' } });
      const from = episode.status === 'AWAITING_APPROVAL' ? 'the cut waiting for your decision can no longer be approved, and ' : '';
      await recordEpisodeStatus(tx, { frameProjectId: episode.frameProjectId, episodeId: episode.id, from: episode.status, to: 'PRODUCING', reason: `${actor} reopened "${project.title}": ${from}the episode goes back to production for a new cut once the story is made again`.slice(0, 1000), by: actor });
      return { projectId, status: 'PRODUCING' };
    }
    return { projectId, status: episode.status };
  }

  /**
   * Gate 2 (docs/design/ANTHOLOGY_EPISODES.md §9.5): the owner's decision on the episode's newest cut. APPROVE is the
   * Publisher's (approveEpisode: the cut and the episode to APPROVED, its publication), with SW-028 applied first
   * (gate2Approval: the channel's pilot goes out private, at once, whatever was sent). REJECT names the cut the owner
   * saw (another is a 409, STALE_CUT) and gives a reason, a target and a kind for a segment; in one transaction, the
   * cut's row locked first, then the frame project and the episode (the Publisher's order): the cut's publication that
   * has not started is withdrawn (one uploading or published is a 409, and nothing is changed); the Approval REJECTED
   * with the reason and the cut; the cut REJECTED by the owner, with its reason and target; GATE2_REJECTED. Target EPISODE closes the episode (REJECTED, one ledger row per story,
   * `final:<cutId>:<candidateKey>`); any other is routed by the Director, which commits the fix under its lease. The
   * owner's rejections are not counted against EPISODE_LOOPS.finalSendBacks (the Director's are, and start again from
   * each of the owner's). Then the Director is nudged.
   */
  async decideFinal(episodeId: string, raw: EpisodeFinalDecisionInput, actor: string): Promise<FinalDecision> {
    const input = EpisodeFinalDecisionInput.parse(raw);
    const { db } = this.deps;
    if (input.decision === 'APPROVE') {
      if (!this.deps.publisher) throw new ConflictError('Approving an episode needs the Publisher, and none is configured here');
      const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { channelId: true } });
      if (!episode) throw new NotFoundError('Episode', episodeId);
      const sent = gate2Approval(input, await isPilot(db, episode.channelId, episodeId));
      // SW-033: an episode that opens on its title, read aloud, is published under it, never silently under another.
      if (sent.input.title !== undefined) {
        const pkg = await db.videoPackage.findFirst({ where: { episodeCutId: input.cutId }, orderBy: { createdAt: 'desc' }, select: { payOffCheck: true } });
        const spoken = pkg ? spokenTitleOf(pkg.payOffCheck) : null;
        if (spoken && !sameTitle(sent.input.title, spoken)) throw new ConflictError(spokenTitleConflict(spoken, sent.input.title));
      }
      const publication = await this.deps.publisher.approveEpisode(episodeId, sent.input, actor, sent.privacyNote ? { privacyNote: sent.privacyNote } : {});
      this.nudge(episodeId);
      const approval = await db.approval.findFirst({ where: { episodeCutId: input.cutId.toLowerCase(), gate: 'FINAL_VIDEO', decision: 'APPROVED' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
      const ownerDecision = approval ? await decisionRefOf(db, DECISION_SOURCES.approval(approval.id)) : null;
      return { decision: 'APPROVE', episodeId, cutId: input.cutId, publication, ownerDecision };
    }
    const found = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true, status: true } });
    if (!found) throw new NotFoundError('Episode', episodeId);
    const newest = await db.episodeCut.findFirst({ where: { episodeId }, orderBy: { version: 'desc' }, select: { id: true } });
    if (!newest) throw new ConflictError('The episode has no cut to reject');
    // The rejection is of the cut the owner saw: a newer cut made meanwhile is never rejected unseen.
    if (input.cutId.toLowerCase() !== newest.id.toLowerCase()) throw new ConflictError(STALE_CUT);
    const reason = input.reason.trim();
    const target: string[] = [...input.target];
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${newest.id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${found.frameProjectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${episodeId}::uuid FOR UPDATE`;
      const episode = await tx.episode.findUniqueOrThrow({ where: { id: episodeId }, include: { channelGuide: { select: { version: true } }, frame: { select: { status: true } } } });
      if (episode.status !== 'AWAITING_APPROVAL' && episode.status !== 'APPROVED') throw new ConflictError(`The episode is ${episode.status}: Gate 2 decides an episode awaiting approval (or approved and not yet uploaded)`);
      const cut = await tx.episodeCut.findUniqueOrThrow({ where: { id: newest.id } });
      if (await tx.episodeCut.findFirst({ where: { episodeId, version: { gt: cut.version } }, select: { id: true } })) throw new ConflictError(STALE_CUT);
      if (cut.status !== 'READY' && cut.status !== 'APPROVED') throw new ConflictError(`Cut v${cut.version} is ${cut.status}: only the cut at Gate 2 is rejected`);
      const decided = await tx.approval.findFirst({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' }, select: { decision: true } });
      if (decided && decided.decision !== 'APPROVED') throw new ConflictError(`Gate 2 has already decided on cut v${cut.version} (${decided.decision.toLowerCase()})`);
      const segments = await tx.episodeSegment.findMany({ where: { episodeId, orderVersion: cut.orderVersion }, select: { segmentKey: true, role: true, candidateId: true, storyProjectId: true } });
      const unknown = target.filter((t) => t !== 'PACKAGE' && t !== 'EPISODE' && !segments.some((x) => x.segmentKey === t));
      if (unknown.length) throw new ConflictError(`Cut v${cut.version}'s running order has no ${unknown.join(', ')}: its segments are ${segments.map((x) => x.segmentKey).join(', ')}`);
      // The publication of the cut that has not started is withdrawn; one uploading or on the platform refuses (409) and nothing is changed.
      let withdrawn = 0;
      if (this.deps.publisher) withdrawn = (await this.deps.publisher.withdrawEpisodePublication(cut.id, `Rejected at Gate 2 by ${actor}: ${reason}`, tx)).length;
      else if (await tx.publication.findFirst({ where: { episodeCutId: cut.id, status: { not: 'FAILED' } }, select: { id: true } })) throw new ConflictError(`Cut v${cut.version} has a publication, and no Publisher is configured here to withdraw it`);
      await tx.approval.create({ data: { projectId: episode.frameProjectId, gate: 'FINAL_VIDEO', decision: 'REJECTED', notes: reason.slice(0, 4000), decidedBy: actor, projectStatus: episode.frame.status, episodeCutId: cut.id } });
      await tx.episodeCut.update({ where: { id: cut.id }, data: { status: 'REJECTED', rejectedBy: actor, rejectionReason: reason, rejectionTarget: target } });
      const kind = input.kind ?? null;
      const data = Gate2RejectedData.parse({ episodeId, cutId: cut.id, cutVersion: cut.version, reason, target, kind, by: actor });
      const rejected = await tx.projectEvent.create({ select: { id: true }, data: { projectId: episode.frameProjectId, type: GATE2_REJECTED, message: `${actor} rejected cut v${cut.version} at Gate 2 (${target.join(', ')}${kind ? `, ${kind}` : ''}): ${reason}`.slice(0, 2000), data: json(data) } });
      let status: EpisodeStatus = episode.status;
      if (target[0] === 'EPISODE') {
        status = 'REJECTED';
        await tx.episode.update({ where: { id: episodeId }, data: { status, holdReason: null, heldAt: null } });
        await recordEpisodeStatus(tx, { frameProjectId: episode.frameProjectId, episodeId, from: episode.status, to: status, reason: `Rejected at Gate 2 by ${actor}: ${reason}`.slice(0, 1000), by: actor });
        const candidates = await tx.episodeCandidate.findMany({ where: { id: { in: segments.flatMap((x) => (x.role === 'STORY' && x.candidateId ? [x.candidateId] : [])) } } });
        await tx.commissioningDecision.createMany({
          data: candidates.map((c) => ({
            decisionKey: DECISION_KEYS.final(cut.id, c.candidateKey),
            channelId: episode.channelId,
            episodeId,
            candidateId: c.id,
            projectId: c.projectId,
            storyKey: c.storyKey,
            storyVersion: cut.version,
            stage: 'FINAL' as CommissioningStage,
            outcome: 'REJECTED' as const,
            reason: `The episode was rejected at Gate 2 by ${actor} (cut v${cut.version}): ${reason}`.slice(0, 2000),
            resolvable: true,
            guideVersion: episode.channelGuide.version,
            decidedBy: actor,
          })),
          skipDuplicates: true,
        });
      }
      // The learning loop's record (LEARNING_LOOP.md §3.2): the cut's, and one per story or connective part it targets.
      const captured = await captureFact(tx, { event: rejected.id }, { live: true, logger: this.logger });
      return { decision: 'REJECT' as const, episodeId, cutId: cut.id, cutVersion: cut.version, target, status, withdrawn, ownerDecision: primaryDecision(captured) };
    });
    this.logger.info({ episodeId, cutId: result.cutId, target: result.target, status: result.status, withdrawn: result.withdrawn }, 'the owner rejected the cut at Gate 2');
    this.nudge(episodeId);
    return result;
  }

  /**
   * The owner stops the episode (KI-367), in one transaction under the frame's and the episode's locks: every QUEUED
   * job of its frame and its stories is cancelled (a JOB_CANCELLED event each), a hold waiting for the owner is closed,
   * the episode is CANCELLED with the reason (EPISODE_STATUS_CHANGED) and the fact is recorded (EPISODE_CANCELLED: what
   * was cancelled, what was left running, what it had spent). A job already running is left to finish or fail, never
   * killed. Then the Director is nudged: it archives the member projects (closed.ts), and the Autopilot starts nothing
   * on a member of an episode that is over (memberOut). Refused (409, stopRefusal) at Gate 2 or after it, or once over.
   */
  async cancel(episodeId: string, actor: string, reason?: string | null): Promise<EpisodeCancellation> {
    const { db } = this.deps;
    const why = reason?.trim() || null;
    const found = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
    if (!found) throw new NotFoundError('Episode', episodeId);
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${found.frameProjectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${episodeId}::uuid FOR UPDATE`;
      const episode = await tx.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { status: true, holdReason: true, frameProjectId: true } });
      const refused = stopRefusal(episode.status);
      if (refused) throw new ConflictError(refused);
      const projects = await tx.project.findMany({ where: { OR: [{ id: episode.frameProjectId }, { episodeId, kind: 'EPISODE_STORY' }] }, select: { id: true } });
      const ids = projects.map((p) => p.id);
      const said = `Stopped by ${actor}${why ? `: ${why}` : ''}`.slice(0, 1000);
      const cancelled = await tx.job.updateManyAndReturn({
        where: { status: 'QUEUED', projectId: { in: ids } },
        data: { status: 'CANCELLED', completedAt: new Date(), error: `Cancelled: the episode was stopped by ${actor}` },
        select: { id: true, projectId: true, type: true },
      });
      if (cancelled.length) {
        await tx.projectEvent.createMany({
          data: cancelled.map((job) => ({
            projectId: job.projectId,
            jobId: job.id,
            type: EVENT.JOB_CANCELLED,
            message: `Queued ${job.type} job cancelled: the episode was stopped by ${actor}${why ? ` (${why})` : ''}`.slice(0, 2000),
            data: json({ actor, episodeId, reason: why, jobType: job.type }),
          })),
        });
      }
      const runningJobs = await tx.job.count({ where: { status: 'RUNNING', projectId: { in: ids } } });
      const spentUsd = (await episodeBudget(tx, episodeId)).spentUsd;
      const holdClosed = episode.holdReason !== null;
      await tx.episode.update({ where: { id: episodeId }, data: { status: 'CANCELLED', holdReason: null, heldAt: null } });
      await recordEpisodeStatus(tx, { frameProjectId: episode.frameProjectId, episodeId, from: episode.status, to: 'CANCELLED', reason: said, by: actor });
      const data = EpisodeCancelledData.parse({ episodeId, from: episode.status, reason: said, by: actor, cancelledJobs: cancelled.length, runningJobs, holdClosed, spentUsd });
      const left = runningJobs ? `, ${runningJobs} left running to finish or fail` : '';
      const stopped = await tx.projectEvent.create({
        select: { id: true },
        data: {
          projectId: episode.frameProjectId,
          type: EPISODE_CANCELLED,
          message: `${said}. ${cancelled.length} queued job(s) cancelled${left}${holdClosed ? ', its hold closed' : ''}; US$${spentUsd.toFixed(2)} spent`.slice(0, 2000),
          data: json(data),
        },
      });
      const captured = await captureFact(tx, { event: stopped.id }, { live: true, logger: this.logger });
      return { episodeId, status: 'CANCELLED' as const, from: episode.status, cancelledJobs: cancelled.length, runningJobs, holdClosed, spentUsd, ownerDecision: primaryDecision(captured) };
    });
    this.logger.info({ episodeId, actor, from: result.from, cancelledJobs: result.cancelledJobs, runningJobs: result.runningJobs, holdClosed: result.holdClosed }, 'the owner stopped the episode');
    this.nudge(episodeId);
    return result;
  }

  /**
   * The owner changes the episode's budget (BUDGET-1): episodes.episode_cap_usd, set when it was pitched, raised, or
   * lowered as far as what it has committed (budget.ts episodeBudget: spent, plus the most its open members may still
   * spend) and no lower. One transaction under the frame project's lock, then the episode's, the locks the Director
   * takes for every commitment, so none is made between the check and the write: the cap is written, and
   * EPISODE_CAP_CHANGED on the frame project records from what, to what, who and why. Then the Director is nudged
   * (onDecided), so a commitment it waits on is looked at again. A hold is never answered here: the owner still answers
   * the budget hold ("Go on: I have raised its budget"). Refused (409, plain words): an episode that is over
   * (capRefusal), a budget below what is committed or the one it has already (capChangeRefusal), and a budget that
   * cannot be read (CAP_UNREADABLE). Not an owner decision of the learning loop: its kinds have none for a budget.
   */
  async setCap(episodeId: string, raw: EpisodeCapInput, actor: string): Promise<EpisodeCapChange> {
    const input = EpisodeCapInput.parse(raw);
    const { db } = this.deps;
    const found = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
    if (!found) throw new NotFoundError('Episode', episodeId);
    const reason = input.reason?.trim() || null;
    const budgetOf = (tx: Prisma.TransactionClient) =>
      episodeBudget(tx, episodeId).catch((err: unknown) => {
        throw err instanceof EpisodeBudgetUnreadableError ? new ConflictError(CAP_UNREADABLE) : err;
      });
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${found.frameProjectId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${episodeId}::uuid FOR UPDATE`;
      const episode = await tx.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { status: true, frameProjectId: true } });
      const locked = capRefusal(episode.status);
      if (locked) throw new ConflictError(locked);
      const before = await budgetOf(tx);
      const refused = capChangeRefusal(input.capUsd, before);
      if (refused) throw new ConflictError(refused);
      await tx.episode.update({ where: { id: episodeId }, data: { episodeCapUsd: input.capUsd } });
      const data = EpisodeCapChangedData.parse({ episodeId, fromUsd: before.episodeCapUsd, toUsd: input.capUsd, actor, reason, spentUsd: before.spentUsd, committedUsd: before.committedUsd });
      const raised = usdToMicros(data.toUsd) > usdToMicros(data.fromUsd);
      const event = await tx.projectEvent.create({
        select: { id: true, createdAt: true },
        data: {
          projectId: episode.frameProjectId,
          type: EPISODE_CAP_CHANGED,
          message: `${actor} ${raised ? 'raised' : 'lowered'} the episode's budget from ${usDollars(data.fromUsd)} to ${usDollars(data.toUsd)} (${usDollars(data.spentUsd)} spent, ${usDollars(data.committedUsd)} committed)${reason ? `: ${reason}` : ''}`.slice(0, 2000),
          data: json(data),
        },
      });
      // The figures under the new budget, as the budget reads them (its headroom is the new cap less what is committed).
      const after = await budgetOf(tx);
      return { episodeId, fromUsd: data.fromUsd, toUsd: after.episodeCapUsd, spentUsd: after.spentUsd, committedUsd: after.committedUsd, headroomUsd: after.headroomUsd, reason, changedBy: actor, changedAt: event.createdAt.toISOString(), eventId: event.id } satisfies EpisodeCapChange;
    });
    this.logger.info({ episodeId, actor, fromUsd: result.fromUsd, toUsd: result.toUsd, committedUsd: result.committedUsd }, "the owner changed the episode's budget");
    this.nudge(episodeId);
    return result;
  }

  /** A story project's Autopilot, nudged after the owner reopened it (a failure is logged). */
  private nudgeStory(projectId: string): void {
    const failed = (err: unknown) => this.logger.warn({ projectId, err: err instanceof Error ? err.message : String(err) }, "a reopened story's autopilot could not be nudged: its next look finds it");
    try {
      void Promise.resolve(this.deps.nudgeMember?.(projectId)).catch(failed);
    } catch (err) {
      failed(err);
    }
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
