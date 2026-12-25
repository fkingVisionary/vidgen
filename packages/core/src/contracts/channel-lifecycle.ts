import { z } from 'zod';
import type { EpisodeStatus, ProjectKind } from '../enums.ts';
import { CHANNEL_STATUSES, type ChannelStatus } from './channel.ts';
import type { AutonomyLevel } from './judge.ts';

/**
 * Channel lifecycle (docs/design/STUDIO_DASHBOARD_AND_CHANNELS.md §5): what a
 * channel that is not ACTIVE refuses, what an archived film refuses, and the
 * one sentence each refusal is said in. Pure: the services read the rows and
 * ask here, so every caller refuses in the same words.
 *
 * PAUSED: nothing new starts on its own or by a tap. Reading, guide and rule
 * edits, the publishing sign-in and denying an idea stay allowed, and work
 * already running finishes. ARCHIVED: everything PAUSED means, plus no new
 * guide version and no publishing sign-in.
 */

/** What can be asked of a channel (or of a film of it) that its status may refuse. */
export const CHANNEL_HELD_ACTIONS = [
  /** A batch of the channel's Ideas agent. */
  'IDEAS_BATCH',
  /** Approving one of its ideas (denying is always allowed). */
  'IDEA_APPROVAL',
  /** A project being put in it. */
  'PROJECT_JOIN',
  /** An autonomy level above L0. */
  'AUTONOMY',
  /** A stage of one of its films being started, approved onward, retried or rewound (an animated render, which paints cast, included). */
  'STAGE_WORK',
  /** A video's package (a paid call). */
  'PACKAGE',
  /** The Judge's opinion asked for by a tap (a paid call). */
  'JUDGE',
  /** One of its videos approved for publishing. */
  'PUBLISH',
  /** A new guide version: a rule, the script style, the profile, the anchors (ARCHIVED only). */
  'GUIDE_VERSION',
  /** The publishing sign-in (ARCHIVED only). */
  'SIGN_IN',
] as const;
export type ChannelHeldAction = (typeof CHANNEL_HELD_ACTIONS)[number];

/** What only an ARCHIVED channel refuses: a PAUSED one still takes guide edits and the publishing sign-in. */
const ARCHIVED_ONLY: readonly ChannelHeldAction[] = ['GUIDE_VERSION', 'SIGN_IN'];

/** How each refusal ends: "<name> is paused: resume it to <this>." */
const CHANNEL_ACTION_WORDS: Record<ChannelHeldAction, string> = {
  IDEAS_BATCH: 'ask for new ideas',
  IDEA_APPROVAL: 'approve this idea (you can still deny it)',
  PROJECT_JOIN: 'put a project in it',
  AUTONOMY: 'raise its autonomy level',
  STAGE_WORK: 'start, approve, retry or rewind work on its films',
  PACKAGE: 'package its videos',
  JUDGE: 'ask the Judge about its films',
  PUBLISH: 'publish its videos',
  GUIDE_VERSION: 'change its guide',
  SIGN_IN: 'connect a publishing account',
};

/** The channel's rows a refusal is decided on. */
export interface ChannelHoldSubject {
  name: string;
  status: ChannelStatus;
}

/** Why the channel refuses `action` now, in one sentence; null when it allows it (an ACTIVE channel allows everything). */
export function channelRefusal(channel: ChannelHoldSubject, action: ChannelHeldAction): string | null {
  if (channel.status === 'ACTIVE') return null;
  if (channel.status === 'PAUSED' && ARCHIVED_ONLY.includes(action)) return null;
  const state = channel.status === 'PAUSED' ? 'is paused: resume it' : 'is archived: bring it back';
  return `${channel.name} ${state} to ${CHANNEL_ACTION_WORDS[action]}.`;
}

/** What can be asked of a film that its archive refuses. */
export type FilmHeldAction = 'STAGE_WORK' | 'PACKAGE' | 'JUDGE' | 'PUBLISH';

const FILM_ACTION_WORDS: Record<FilmHeldAction, string> = {
  STAGE_WORK: 'start, approve, retry or rewind work on it',
  PACKAGE: 'package it',
  JUDGE: 'ask the Judge about it',
  PUBLISH: 'publish it',
};

/** The project's rows an archive refusal is decided on. */
export interface FilmHoldSubject {
  title: string;
  kind: ProjectKind;
  archivedAt: Date | string | null;
}

/**
 * Why an archived film refuses `action`, in one sentence; null when it is not an archived film. Only a FILM: an
 * episode's archived frame is refused by its own rule, and an archived story is held by its episode's Director.
 */
export function archivedFilmRefusal(project: FilmHoldSubject, action: FilmHeldAction): string | null {
  if (project.kind !== 'FILM' || !project.archivedAt) return null;
  return `"${project.title}" is archived: bring it back to ${FILM_ACTION_WORDS[action]}.`;
}

/** An episode in one of these statuses is closed: an open one (any other) keeps its channel from being archived. */
export const ARCHIVE_CLOSED_EPISODE_STATUSES: readonly EpisodeStatus[] = ['DENIED', 'REJECTED', 'CANCELLED', 'PUBLISHED'];

/**
 * An ideas batch still RUNNING after this long stopped under a restart and holds nothing: the Ideas agent's own limit
 * (STALE_BATCH_MS in modules/judge/src/ideas.ts, which marks such a batch failed the next time one is asked for).
 */
export const STALE_IDEAS_BATCH_MS = 15 * 60_000;

/** A publication in one of these statuses is open: approved, and not yet uploaded or failed. */
export const OPEN_PUBLICATION_STATUSES = ['SCHEDULED', 'UPLOADING', 'WAITING'] as const;

// ── Inputs ───────────────────────────────────────────────────────────────────

const Reason = z.string().trim().min(1).max(500);
const ChannelRef = z.string().trim().min(1).max(100);

/**
 * PUT /api/channels/:ref/status. `foldedInto` (a channel's id or slug) goes with ARCHIVED only. `restoreLevel: true`
 * goes with ACTIVE only (KI-365): the owner's explicit choice to resume at the autonomy level the pause recorded
 * (ChannelView.levelBeforePause) instead of L0. Without it every change leaves the channel at L0, as before.
 */
export const SetChannelStatusInput = z
  .object({
    status: z.enum(CHANNEL_STATUSES),
    reason: Reason.optional(),
    foldedInto: ChannelRef.optional(),
    restoreLevel: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => v.foldedInto === undefined || v.status === 'ARCHIVED', { message: 'foldedInto goes with status ARCHIVED only', path: ['foldedInto'] })
  .refine((v) => v.restoreLevel === undefined || v.status === 'ACTIVE', { message: 'restoreLevel goes with status ACTIVE only', path: ['restoreLevel'] });
export type SetChannelStatusInput = z.infer<typeof SetChannelStatusInput>;

/** POST /api/projects/:id/archive: why the film is archived. */
export const ArchiveProjectInput = z.object({ reason: Reason }).strict();
export type ArchiveProjectInput = z.infer<typeof ArchiveProjectInput>;

/** POST /api/projects/:id/unarchive: why it is brought back, if the person says. */
export const UnarchiveProjectInput = z.object({ reason: Reason.optional() }).strict();
export type UnarchiveProjectInput = z.infer<typeof UnarchiveProjectInput>;

/** What GET /api/channels and GET /api/projects add to their default lists with ?include=. */
export const CHANNEL_LIST_INCLUDES = ['archived', 'internal'] as const;
export type ChannelListInclude = (typeof CHANNEL_LIST_INCLUDES)[number];
export const PROJECT_LIST_INCLUDES = ['archived'] as const;

/**
 * `?include=` as a list of the values a route knows: the comma form (`?include=archived,internal`), the parameter
 * given more than once (`?include=archived&include=internal`), or both. Empty items and spaces around an item are
 * dropped, and a value given twice is as good as once. The values are case-sensitive (lower case, as listed above): an
 * unknown value, another spelling included, is a 400.
 */
export function listIncludes<T extends string>(known: readonly T[]) {
  const One = z.string().max(200);
  return z
    .union([One, z.array(One).max(20)])
    .optional()
    .transform((raw) =>
      [raw ?? []]
        .flat()
        .flatMap((item) => item.split(','))
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(known as readonly [T, ...T[]])));
}

/**
 * The lists stay arrays, so what a default list left out is said in response headers: how many archived and how many
 * internal channels (or archived films) the request did not return.
 */
export const HIDDEN_ARCHIVED_HEADER = 'x-hidden-archived';
export const HIDDEN_INTERNAL_HEADER = 'x-hidden-internal';

// ── Views ────────────────────────────────────────────────────────────────────

/** One change of a channel's status. */
export interface ChannelStatusChangeView {
  from: ChannelStatus;
  to: ChannelStatus;
  /** The autonomy level it had before the change (every change leaves it at L0). */
  fromLevel: AutonomyLevel;
  actor: string;
  reason: string | null;
  at: string;
}

/** A channel in a list (GET /api/channels). */
export interface ChannelListItemView {
  id: string;
  slug: string;
  name: string;
  niche: string | null;
  status: ChannelStatus;
  internal: boolean;
  autonomyLevel: AutonomyLevel;
  voiceProfileFamilyId: string | null;
  targetMinutesMin: number;
  targetMinutesMax: number;
  guideVersion: number | null;
  projects: number;
  characters: number;
}

/** What a raise of the channel's autonomy level is about (KI-975): the channel's page asks with it before it saves. */
export interface ChannelAutonomyView {
  /** Whether the studio's autopilot is switched on: off, a raise starts nothing. */
  autopilotOn: boolean;
  /**
   * How many of its projects the raise sends the autopilot to look at: every one neither published nor archived. A
   * finished one, or one that waits, starts nothing, so it is no count of what moves.
   */
  wouldMove: number;
  /** Those of them that are single films: the others are an episode's own stories and presenter. */
  films: number;
}

/** One channel, whatever its status (GET /api/channels/:ref, and what PUT …/status returns). */
export interface ChannelView extends ChannelListItemView {
  /** The channel it was folded into when archived (null: none, or not archived). */
  foldedInto: { id: string; slug: string; name: string } | null;
  /** The newest status change (null: its status never changed). */
  lastChange: ChannelStatusChangeView | null;
  /** Every status change, newest first (at most 20). */
  changes: ChannelStatusChangeView[];
  /** What would refuse an archive now, each in plain words (empty: it can be archived; always empty once archived). */
  archiveBlockers: string[];
  /**
   * How many queued jobs an archive would cancel now: a PAUSED channel's, which are held and would never run (each
   * gets an event naming the archive). 0 for an ACTIVE channel, where a queued job is a blocker instead, and once archived.
   */
  archiveCancels: number;
  /**
   * The autonomy level the channel had when it was paused or archived, when it was above L0 (null: it was at L0, or the
   * channel is active). Resuming with `restoreLevel: true` brings it back at this level (KI-365).
   */
  levelBeforePause: AutonomyLevel | null;
  /** Only on GET /api/channels/:ref (KI-975). Absent: a server from before it, or the answer to a status change. */
  autonomy?: ChannelAutonomyView;
}
