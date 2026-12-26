import {
  ATTENTION_GROUP_OF,
  ATTENTION_WORDS,
  HOME_ANCHORS,
  JOB_TYPE_LABELS,
  PROGRESS_ACTION_ANCHORS,
  PROGRESS_WORDS,
  attentionKindOf,
  compareAttention,
  EpisodeHoldChoice,
  EPISODE_HOLD_KINDS,
  EPISODE_PROGRESS_WORDS,
  frameHoldHref,
  frameHoldStepOf,
  episodeWaitsOf,
  ownerHold,
  isSideJob,
  jobPhase,
  needsOwner,
  plainError,
  retryConfirmWords,
  retryHeldWords,
  type AttentionAction,
  type AttentionCard,
  type AttentionSummary,
  type EpisodeHoldKind,
  type FilmSnapshot,
  type HoldChoiceEstimates,
  type EpisodeWait,
  type FrameHoldStep,
  type JobType,
  type OpenEpisode,
  type OpenEpisodes,
  type ProductionProgress,
  type RetryBasis,
  type SnapshotJob,
} from '@docengine/core';
import type { Database } from '@docengine/database';
import { STEP_ESTIMATES_USD, researchEstimateUsd, stepEstimateUsd, type JobStep, type PaidStep } from './budget.ts';
import { z } from 'zod';
import { boardFilms, type BoardFilmsCache, type ProgressDeps } from './progress/loader.ts';

/**
 * The "Needs you" queue (dashboard S5, owner-controls OC-1): one card for everything waiting on the owner. A film's
 * card is the progress model's answer for it (deriveProgress, needsOwner: the board's "Needs you" over the same
 * films); an idea pitched to an active channel is a Gate 1 card; a channel whose publishing account answers with an
 * error is a card of its own. Paused and archived channels make none (their films wait on purpose, the progress model
 * says so), and archived films are not read.
 *
 * KI-976: what waits inside an open episode (a story's step at Manual, names to check, a step that failed) is read by
 * the loader of the episode's own page and never worked out again here: each item that page lists is a card, in its
 * words, so Home, the badge and the page cannot say different things.
 *
 * The derivation is pure (deriveAttention: rows in, cards out); the loader reads them set-based: the board's own
 * reading of the films (a fixed number of statements, whatever their number) and one statement each for the ideas and
 * the connections.
 *
 * Every action is a link to the page where it is decided, or the one call that is free to look at and safe to repeat:
 * Retry of the job that failed a film, only where POST /api/jobs/:id/retry takes it, with its price. No card
 * publishes, approves, or starts a paid step without its price.
 */

export interface AttentionFilm {
  snapshot: FilmSnapshot;
  progress: ProductionProgress;
}

/** A Gate 1 idea: pitched by its channel's Ideas agent, waiting for the owner. */
export interface AttentionIdea {
  id: string;
  title: string;
  createdAt: string;
  channel: { id: string; slug: string; name: string };
  mock: boolean;
}

/** A channel whose publishing account answered with an error (channel_connections.status ERROR). */
export interface AttentionConnection {
  channel: { id: string; slug: string; name: string };
  error: string | null;
  since: string;
}

/** A channel whose topic costumes wait for the owner's OK (COSTUME-2): how many, since when. */
export interface AttentionCostumes {
  channel: { id: string; slug: string; name: string };
  count: number;
  since: string;
  mock: boolean;
}

/** What Home lists below the queue: a Gate 1 or Gate 2 card opens its place there. */
export interface AttentionHome {
  ideaIds: ReadonlySet<string>;
  videoProjectIds: ReadonlySet<string>;
}

/** What a retry of a failed film's job is estimated to cost, by the Autopilot's own estimators, and from where. */
export interface RetryEstimate {
  usd: number;
  basis: RetryBasis;
}

/**
 * An anthology episode waiting on the owner (V3, read only while EPISODES_ENABLED): its stories pitched and waiting to
 * be picked (Gate 1), or held by the Director for the owner's answer.
 */
export interface AttentionEpisode {
  id: string;
  /** The theme, else the owner's topic, else "A new episode". */
  title: string;
  status: string;
  /** Its frame project (the presenter's lines): an L0 frame hold's card opens its page (L0-FRAME). */
  frameProjectId: string;
  /** episodes.hold_reason (null: not held). */
  holdReason: string | null;
  heldAt: string | null;
  /** The hold's escalation (the EPISODE_ESCALATED event at its held_at; null: none, as a weak pitch's hold, decided at Gate 1). */
  escalation: { kind: EpisodeHoldKind; code: string; message: string; choices: EpisodeHoldChoice[]; numbers?: Record<string, number> } | null;
  /** Its stories' titles, by candidate key (the hold names them by title). */
  titles: Record<string, string>;
  /** The stories the owner named, as they stand (the newest EPISODE_NAMED_STORIES). */
  named: { named: number; line: string; status: string }[];
  /** The owner's ask for more stories is being answered (ownerTopUps' pending): the stories cannot be picked yet. */
  findingMore: boolean;
  /** When its status last changed (else when it was made). */
  statusAt: string;
  channel: { id: string; slug: string; name: string };
  /** The channel's status: a paused one's episode cannot be started, so it makes no Gate 1 card (its holds still do). */
  channelStatus: string;
  mock: boolean;
  /**
   * KI-937: the estimates its hold is said with, the same as its own page reads them (AttentionLoad.holdMoney; absent:
   * none were read, and the hold's words name no figure that needs them).
   */
  money?: HoldChoiceEstimates;
}

export interface AttentionSources {
  serverNow: string;
  films: readonly AttentionFilm[];
  ideas: readonly AttentionIdea[];
  connections: readonly AttentionConnection[];
  /** Channels with costumes waiting for the owner's OK (absent: none read). */
  costumes?: readonly AttentionCostumes[];
  /** Open episodes waiting on the owner (absent: episodes are switched off). */
  episodes?: readonly AttentionEpisode[];
  /** KI-976: the open episodes as their own pages read them (absent: not read here). */
  open?: OpenEpisodes;
  home: AttentionHome;
  /** The retries' estimates, by the failed job's id (none: the step's usual cost). */
  estimates?: ReadonlyMap<string, RetryEstimate>;
}

const MOVING = new Set(['WORKER', 'QUEUE', 'JUDGE', 'AUTOPILOT']);

/** Job types whose run is priced (the Autopilot's step estimates): a retry of any other is offered as a link only. */
const PRICED: ReadonlySet<string> = new Set(Object.keys(STEP_ESTIMATES_USD));
/** Held by the hard stop on visual generation when it runs for real: never a call from a card. */
const NEVER_CALLED: ReadonlySet<JobType> = new Set(['VISUAL_GENERATION', 'INFOGRAPHIC']);
/** The storyboard jobs: the route refuses one while another is queued or running (requireNoStoryboardJob). */
const STORYBOARD_JOBS: ReadonlySet<JobType> = new Set(['VISUAL_PLAN', 'STORYBOARD_PREVIEW']);

/** Where an estimate comes from, against the step's usual cost: more is this film's last run, less the research ceiling it ran with. */
export function retryBasis(type: JobType, usd: number): RetryBasis {
  const usual = STEP_ESTIMATES_USD[type as PaidStep];
  if (usual === undefined || Math.abs(usd - usual) < 0.005) return 'USUAL';
  return usd > usual ? 'LAST_RUN' : 'CEILING';
}

/**
 * The job that failed a failed film, when POST /api/jobs/:id/retry recovers the film with it. The route's own rules:
 * a FAILED job of the phase the film failed in, of the current phase sequence, the film's newest failed job (the route
 * refuses an older one), not a side job, not held by the hard stop, no job of its type (or another storyboard job)
 * queued or running. A second call is refused (the job is queued again already), so the call is safe to repeat. A job
 * with no price is not called from a card. Null: the card links to the film instead.
 */
export function retryCall(s: FilmSnapshot): { jobId: string; type: JobType; priceUsd: number } | null {
  if (s.project.status !== 'FAILED' || !s.project.failedFromStatus) return null;
  const at = (j: SnapshotJob) => Date.parse(j.completedAt ?? j.createdAt) || 0;
  const job = s.jobs.latest.filter((j) => j.status === 'FAILED').sort((a, b) => at(b) - at(a))[0];
  if (!job || NEVER_CALLED.has(job.type) || isSideJob(job.type) || !PRICED.has(job.type)) return null;
  let phase: string;
  try {
    phase = jobPhase(job.type);
  } catch {
    return null;
  }
  if (phase !== s.project.failedFromStatus || job.phaseSeq !== s.project.phaseSeq) return null;
  // A job of its type queued or running already (or, for a storyboard job, another one): the route would refuse it.
  if (s.jobs.active.some((j) => j.type === job.type || (STORYBOARD_JOBS.has(job.type) && STORYBOARD_JOBS.has(j.type)))) return null;
  return { jobId: job.id, type: job.type, priceUsd: STEP_ESTIMATES_USD[job.type as PaidStep] };
}

const link = (key: AttentionAction['key'], label: string, href: string, note: string | null = null): AttentionAction => ({ key, label, href, post: null, priceUsd: null, confirm: null, note });

/**
 * A failed film's Retry: the call, asked once with what it may spend (the estimate and where it comes from) and what
 * the video has spent of its cap; or, when the video is over its cap or the run would take it past it, the film's page
 * with one sentence why (only the Autopilot holds a film to its cap, and only above L0: a card must not be the way past it).
 */
function retryActions(film: AttentionFilm, estimates: ReadonlyMap<string, RetryEstimate> | undefined): AttentionAction[] {
  const { progress: p, snapshot: s } = film;
  const open = link('OPEN', PROGRESS_WORDS.actions.OPEN, p.href);
  const call = p.waitingOn.code === 'JOB_FAILED' ? retryCall(s) : null;
  // Retry recovers the film where the route allows it; otherwise the film's page, where it is retried or rewound.
  if (!call) return [open];
  const estimate = estimates?.get(call.jobId) ?? { usd: call.priceUsd, basis: 'USUAL' as const };
  const cost = { usd: estimate.usd, spentUsd: p.cost.spentUsd, capUsd: p.cost.capUsd };
  const held = retryHeldWords({ ...cost, over: p.cost.over });
  if (held) return [link('OPEN', PROGRESS_WORDS.actions.OPEN, p.href, held)];
  const confirm = retryConfirmWords({ ...cost, step: JOB_TYPE_LABELS[call.type] ?? call.type, basis: estimate.basis, mock: p.flags.mock });
  return [{ key: 'RETRY', label: p.waitingOn.action?.label ?? PROGRESS_WORDS.actions.RETRY, href: p.href, post: `/api/jobs/${call.jobId}/retry`, priceUsd: estimate.usd, confirm, note: null }, open];
}

/** The page (and the part of it) where a production's answer is decided. */
function productionActions(film: AttentionFilm, home: AttentionHome, estimates?: ReadonlyMap<string, RetryEstimate>): AttentionAction[] {
  const { progress: p } = film;
  const a = p.waitingOn.action;
  const open = link('OPEN', PROGRESS_WORDS.actions.OPEN, p.href);
  if (!a) return [open];
  if (a.key === 'RETRY') return retryActions(film, estimates);
  if (a.href === '/inbox') {
    // Gate 2 is decided on Home, in the list of videos below the queue; a film not listed there opens its Animation page.
    const href = home.videoProjectIds.has(p.id) ? `/#${HOME_ANCHORS.video(p.id)}` : `${p.href}/animation`;
    // After a failed upload the card opens the video, where it is approved again (or not): it approves nothing itself.
    return [link(a.key, a.key === 'APPROVE_AGAIN' ? ATTENTION_WORDS.actions.OPEN_VIDEO : a.label, href)];
  }
  // The nudge runs the Autopilot, which may start a paid step: the card opens the Judge panel, where it is done.
  const anchor = PROGRESS_ACTION_ANCHORS[a.key];
  const href = anchor && !a.href.includes('#') ? `${a.href}#${anchor}` : a.href;
  return [link(a.key, a.label, href)];
}

/** A film's card, or null when it does not wait on the owner (needsOwner, the board's own rule). */
export function productionCard(film: AttentionFilm, home: AttentionHome, estimates?: ReadonlyMap<string, RetryEstimate>): AttentionCard | null {
  const { progress: p, snapshot: s } = film;
  if (!needsOwner(p)) return null;
  const escalation = s.lastAction?.action === 'ESCALATED' ? s.lastAction : null;
  // A code with no kind of its own would be a model newer than this table: it still makes a card, as a generic one.
  const kind = attentionKindOf(p.waitingOn.code, escalation) ?? 'ESCALATION';
  return {
    id: `${kind}:${p.id}`,
    kind,
    group: ATTENTION_GROUP_OF[kind],
    subject: { type: 'PRODUCTION', id: p.id, title: p.title, href: p.href },
    production: { kind: p.kind, id: p.id, slug: s.project.slug, title: p.title, href: p.href },
    channel: p.channel ? { id: p.channel.id, slug: p.channel.slug, name: p.channel.name } : null,
    label: ATTENTION_WORDS.kinds[kind],
    sentence: p.waitingOn.reason,
    // The specifics in one plain sentence: a provider's raw body (an API error's JSON) is left out.
    detail: plainError(p.waitingOn.detail, 400),
    since: p.waitingOn.since,
    code: p.waitingOn.code,
    actions: productionActions(film, home, estimates),
    mock: p.flags.mock,
  };
}

export function ideaCard(idea: AttentionIdea, home: AttentionHome): AttentionCard {
  const href = home.ideaIds.has(idea.id) ? `/#${HOME_ANCHORS.idea(idea.id)}` : `/channels/${idea.channel.slug}`;
  return {
    id: `GATE_1_IDEA:${idea.id}`,
    kind: 'GATE_1_IDEA',
    group: ATTENTION_GROUP_OF.GATE_1_IDEA,
    subject: { type: 'IDEA', id: idea.id, title: idea.title, href },
    production: null,
    channel: idea.channel,
    label: ATTENTION_WORDS.kinds.GATE_1_IDEA,
    sentence: ATTENTION_WORDS.sentences.GATE_1_IDEA,
    detail: null,
    since: idea.createdAt,
    code: null,
    actions: [link('DECIDE_IDEA', ATTENTION_WORDS.actions.DECIDE_IDEA, href)],
    mock: idea.mock,
  };
}

export function connectionCard(c: AttentionConnection): AttentionCard {
  const href = `/channels/${c.channel.slug}`;
  return {
    id: `CHANNEL_ERROR:${c.channel.id}`,
    kind: 'CHANNEL_ERROR',
    group: ATTENTION_GROUP_OF.CHANNEL_ERROR,
    subject: { type: 'CHANNEL', id: c.channel.id, title: c.channel.name, href },
    production: null,
    channel: c.channel,
    label: ATTENTION_WORDS.kinds.CHANNEL_ERROR,
    sentence: ATTENTION_WORDS.sentences.CHANNEL_ERROR,
    detail: plainError(c.error),
    since: c.since,
    code: null,
    actions: [link('OPEN_CHANNEL', PROGRESS_WORDS.actions.OPEN_CHANNEL, href)],
    mock: false,
  };
}

/** A channel's costumes waiting for the owner's OK (COSTUME-2): its button opens the Brand page at the costumes. */
export function costumesCard(c: AttentionCostumes): AttentionCard {
  const href = `/channels/${c.channel.slug}#costumes`;
  return {
    id: `COSTUMES_WAITING:${c.channel.id}`,
    kind: 'COSTUMES_WAITING',
    group: ATTENTION_GROUP_OF.COSTUMES_WAITING,
    subject: { type: 'CHANNEL', id: c.channel.id, title: c.channel.name, href },
    production: null,
    channel: c.channel,
    label: `${ATTENTION_WORDS.kinds.COSTUMES_WAITING} (${c.count})`,
    sentence: ATTENTION_WORDS.sentences.COSTUMES_WAITING,
    detail: null,
    since: c.since,
    code: null,
    actions: [link('OPEN_CHANNEL', ATTENTION_WORDS.actions.SEE_COSTUMES, href)],
    mock: c.mock,
  };
}

/**
 * An episode's card (V3): one for a pitched episode waiting for its stories to be picked (Gate 1; a weak pitch's hold,
 * which offers no choice, is decided there too, and says why in its detail), one for a hold the owner answers (the
 * Director's, with its choices, in the owner's words: ownerHold). Its button opens the episode's page, where both are
 * answered. Null: nothing of it waits on the owner: a story the owner named being looked for again, or more stories
 * the owner asked for being found, is work in progress, and a paused channel's episode cannot be started. A finished
 * episode at Gate 2 with no hold to answer has its own card (V5: gate2Card). An L0 frame hold (L0-FRAME, kind frame)
 * offers no choice: its card says the step the presenter's lines wait for and opens the frame's page where it is done.
 */
export function episodeCard(e: AttentionEpisode): AttentionCard | null {
  const href = `/episodes/${e.id}`;
  const held = e.holdReason !== null;
  const choices = held ? (e.escalation?.choices ?? []) : [];
  const looking = e.named.some((s) => s.status === 'LOOKING' && !choices.some((c) => c.named === s.named));
  const pickable = e.status === 'PITCHED' && choices.length === 0 && !looking && !e.findingMore && e.channelStatus === 'ACTIVE';
  const answer = held && choices.length > 0;
  // Gate 2 (V5): a finished episode waits for the owner to watch it, and approve it or say what is wrong.
  if (!answer && e.status === 'AWAITING_APPROVAL') return gate2Card(e, href);
  const frameStep = held ? frameHoldStepOf(e.escalation?.code) : null;
  if (frameStep) return frameHoldCard(e, href, frameStep);
  if (!pickable && !answer) return null;
  const kind = answer ? 'EPISODE_HOLD' : 'GATE_1_EPISODE';
  // "Make one story first" (PILOT-SAFE-1): each stop is its own card, said as what it waits for.
  const stop = answer && e.escalation?.code === 'first-script' ? 'read' : answer && e.escalation?.code === 'first-watch' ? 'watch' : null;
  const F = ATTENTION_WORDS.firstStory;
  // KI-1008: story 1, or the one made after it (its number is on the hold; none on a hold set before that).
  const n = Number(e.escalation?.numbers?.story ?? 1);
  const watched = F.watchLabel.replace('{story}', n > 1 ? F.later.replace('{n}', String(n)) : F.first);
  const hold = held
    ? ownerHold({
        kind: e.escalation?.kind ?? null,
        code: e.escalation?.code ?? null,
        message: e.escalation?.message ?? e.holdReason!,
        choices,
        titles: e.titles,
        named: Object.fromEntries(e.named.map((s) => [s.named, s.line])),
      }, e.money)
    : null;
  return {
    id: `${kind}:${e.id}`,
    kind,
    group: ATTENTION_GROUP_OF[kind],
    subject: { type: 'PRODUCTION', id: e.id, title: e.title, href },
    production: { kind: 'EPISODE', id: e.id, slug: `episode-${e.id}`, title: e.title, href },
    episode: { id: e.id, title: e.title, href },
    channel: e.channel,
    label: stop === 'read' ? F.readLabel : stop === 'watch' ? watched : ATTENTION_WORDS.kinds[kind],
    sentence: answer ? hold!.sentence : ATTENTION_WORDS.sentences.GATE_1_EPISODE,
    detail: !answer && hold ? hold.sentence : null,
    since: answer ? (e.heldAt ?? e.statusAt) : e.statusAt,
    code: null,
    actions: [answer ? link('OPEN', stop === 'read' ? F.read : stop === 'watch' ? F.watch : ATTENTION_WORDS.actions.OPEN_EPISODE, stop ? `${href}#first-story` : href) : link('CHOOSE_STORIES', ATTENTION_WORDS.actions.PICK_STORIES, href)],
    mock: e.mock,
  };
}

/** A finished episode at Gate 2 (V5): "Your episode is ready to watch", opening its page (Watch and approve). */
function gate2Card(e: AttentionEpisode, href: string): AttentionCard {
  const kind = 'GATE_2_EPISODE';
  return {
    id: `${kind}:${e.id}`,
    kind,
    group: ATTENTION_GROUP_OF[kind],
    subject: { type: 'PRODUCTION', id: e.id, title: e.title, href },
    production: { kind: 'EPISODE', id: e.id, slug: `episode-${e.id}`, title: e.title, href },
    episode: { id: e.id, title: e.title, href },
    channel: e.channel,
    label: ATTENTION_WORDS.kinds[kind],
    sentence: ATTENTION_WORDS.sentences.GATE_2_EPISODE,
    detail: null,
    since: e.statusAt,
    code: null,
    actions: [link('WATCH_VIDEO', ATTENTION_WORDS.actions.WATCH_EPISODE, href)],
    mock: e.mock,
  };
}

/**
 * An L0 frame hold (L0-FRAME): the presenter's lines wait for the owner's step on the frame's own page (the script read
 * and approved, the lines voiced, the narration approved). The card says the step and opens that page, where it is
 * done; the hold clears itself once it is, so nothing is answered here.
 */
function frameHoldCard(e: AttentionEpisode, href: string, step: FrameHoldStep): AttentionCard {
  const kind = 'EPISODE_HOLD';
  const hold = ownerHold({ kind: e.escalation?.kind ?? null, code: e.escalation?.code ?? null, message: e.escalation?.message ?? e.holdReason!, choices: [], titles: e.titles }, e.money);
  return {
    id: `${kind}:${e.id}`,
    kind,
    group: ATTENTION_GROUP_OF[kind],
    subject: { type: 'PRODUCTION', id: e.id, title: e.title, href },
    production: { kind: 'EPISODE', id: e.id, slug: `episode-${e.id}`, title: e.title, href },
    episode: { id: e.id, title: e.title, href },
    channel: e.channel,
    label: EPISODE_PROGRESS_WORDS.now.heldFrame[step],
    sentence: hold.sentence,
    detail: null,
    since: e.heldAt ?? e.statusAt,
    code: null,
    actions: [link('OPEN', EPISODE_PROGRESS_WORDS.needs.frameStep[step], frameHoldHref(step, e.frameProjectId))],
    mock: e.mock,
  };
}

/** What a card about an open episode as a whole says of it (its title, its page, its channel). */
const ofEpisode = (e: Pick<OpenEpisode, 'id' | 'title' | 'href' | 'channel'>) => ({
  subject: { type: 'PRODUCTION' as const, id: e.id, title: e.title, href: e.href },
  production: { kind: 'EPISODE' as const, id: e.id, slug: `episode-${e.id}`, title: e.title, href: e.href },
  episode: { id: e.id, title: e.title, href: e.href },
  channel: e.channel,
  code: null,
});

/**
 * KI-976: one item of an episode's "Needs you" (a story's step, names to check, a step that failed) as a card, in the
 * item's own words, with the link the page gives it.
 */
function waitCard(e: OpenEpisode, n: EpisodeWait): AttentionCard {
  return {
    ...ofEpisode(e),
    id: `${n.card}:${n.projectId}`,
    kind: n.card,
    group: ATTENTION_GROUP_OF[n.card],
    label: ATTENTION_WORDS.kinds[n.card],
    sentence: n.title,
    detail: n.detail,
    since: n.since ?? e.since,
    actions: [link('OPEN', n.action, n.href ?? e.href)],
    mock: e.mock,
  };
}

/** KI-976: an approved episode whose newest upload failed, in the words its page says it in; it is approved again there. */
function uploadCard(e: OpenEpisode): AttentionCard | null {
  if (e.status !== 'APPROVED' || e.upload?.status !== 'FAILED') return null;
  const kind = 'UPLOAD_FAILED';
  return {
    ...ofEpisode(e),
    id: `${kind}:${e.id}`,
    kind,
    group: ATTENTION_GROUP_OF[kind],
    label: ATTENTION_WORDS.kinds[kind],
    sentence: e.upload.sentence,
    detail: e.upload.detail,
    since: e.upload.at,
    actions: [link('OPEN', ATTENTION_WORDS.actions.OPEN_EPISODE, e.href)],
    mock: e.mock,
  };
}

/**
 * KI-976: a hold its page asks about that made no card (one that offers no choice and is not one of the kinds
 * episodeCard knows): said as the page says it, so that no hold is silent. Not at Gate 1, where a hold with nothing to
 * answer goes with the stories to pick.
 */
function bareHoldCard(e: OpenEpisode): AttentionCard | null {
  const n = e.progress.needsYou.find((x) => x.kind === 'HOLD');
  if (!n || e.status === 'PITCHED') return null;
  const kind = 'EPISODE_HOLD';
  return {
    ...ofEpisode(e),
    id: `${kind}:${e.id}`,
    kind,
    group: ATTENTION_GROUP_OF[kind],
    label: ATTENTION_WORDS.kinds[kind],
    sentence: n.detail ?? n.title,
    detail: null,
    since: n.since ?? e.since,
    actions: [link('OPEN', n.href ? n.action : ATTENTION_WORDS.actions.OPEN_EPISODE, n.href ?? e.href)],
    mock: e.mock,
  };
}

/** KI-976: an open episode that could not be read this time: said openly, with the way to its page. */
function unreadCard(e: OpenEpisodes['unread'][number], serverNow: string): AttentionCard {
  const kind = 'EPISODE_UNREAD';
  return {
    ...ofEpisode(e),
    id: `${kind}:${e.id}`,
    kind,
    group: ATTENTION_GROUP_OF[kind],
    label: ATTENTION_WORDS.kinds[kind],
    sentence: ATTENTION_WORDS.sentences.EPISODE_UNREAD,
    detail: null,
    since: serverNow,
    actions: [link('OPEN', ATTENTION_WORDS.actions.OPEN_EPISODE, e.href)],
    mock: false,
  };
}

/** The queue takes no new job of a paused or archived channel: what waits there for a worker does not move. */
const NOT_TAKEN: readonly string[] = ['PAUSED', 'ARCHIVED'];

/**
 * Something of the episode is being worked on, or waits for a worker: as its page's now sentence and its jobs say. In
 * a paused channel only what already runs counts: the page says there that the episode goes on once the channel does
 * (KI-976).
 */
const episodeMoves = ({ progress: p }: OpenEpisode) =>
  p.activity.running || p.now.tone === 'NOW' || (p.activity.queued && !NOT_TAKEN.includes(p.channelNote?.kind ?? ''));

/** The queue, in its one order (compareAttention), and the counts beside it. */
export function deriveAttention(src: AttentionSources): { cards: AttentionCard[]; attention: AttentionSummary } {
  const films = src.films.map((f) => productionCard(f, src.home, src.estimates)).filter((c): c is AttentionCard => c !== null);
  // An archived channel's episodes are over for Home, as for the statement that reads the episodes' gates and holds.
  const open = (src.open?.read ?? []).filter((e) => e.progress.channelNote?.kind !== 'ARCHIVED');
  const pageHold = new Map(open.map((e) => [e.id, e.hold?.sentence] as const));
  // KI-937, KI-976: a held episode's card says its hold in its page's sentence, whose figures are read from the episode.
  const own = (src.episodes ?? []).flatMap((row) => {
    const card = episodeCard(row);
    if (card === null) return [];
    const said = card.kind === 'EPISODE_HOLD' ? pageHold.get(row.id) : undefined;
    return [said ? { ...card, sentence: said } : card];
  });
  const owned = new Set(own.map((c) => c.subject.id));
  const inside = open
    .flatMap((e) => [
      owned.has(e.id) ? null : bareHoldCard(e),
      uploadCard(e),
      ...episodeWaitsOf(e).map((n) => waitCard(e, n)),
    ])
    .filter((c): c is AttentionCard => c !== null);
  const unread = (src.open?.unread ?? []).map((e) => unreadCard(e, src.serverNow));
  const cards = [
    ...films,
    ...src.ideas.map((i) => ideaCard(i, src.home)),
    ...src.connections.map(connectionCard),
    ...(src.costumes ?? []).map(costumesCard),
    ...own,
    ...inside,
    ...unread,
  ].sort(compareAttention);
  const moving = src.films.filter((f) => MOVING.has(f.progress.waitingOn.who)).length;
  const running = moving + open.filter(episodeMoves).length;
  // KI-976: what an episode's page lists for the owner and no card here says (a paused channel's stories to pick).
  const said = new Set(cards.flatMap((c) => (c.episode ? [c.episode.id] : [])));
  const elsewhere = open
    .filter((e) => e.progress.needsYou.length > 0 && !said.has(e.id))
    .map((e) => ({ id: e.id, title: e.title, href: e.href, sentence: e.progress.now.sentence }));
  const attention = { count: cards.length, productions: films.length, running, serverNow: src.serverNow };
  return { cards, attention: elsewhere.length ? { ...attention, episodes: elsewhere } : attention };
}

// ── The loader ───────────────────────────────────────────────────────────────────────────────────────────────────

/** What a retry of a job type on a film is estimated to cost; null: not priced. */
export type RetryEstimator = (projectId: string, type: JobType) => Promise<number | null>;

/**
 * The Autopilot's own estimators (budget.ts), so a card prices a retry as the Autopilot prices the step: research by
 * researchEstimateUsd (its last run, else the constant held to its ceiling), any other priced step by stepEstimateUsd
 * (the larger of the usual cost and this film's last run of it).
 */
export function retryEstimator(db: Database): RetryEstimator {
  return async (projectId, type) => {
    if (type === 'RESEARCH') return researchEstimateUsd(db, projectId);
    if (!PRICED.has(type)) return null;
    return stepEstimateUsd(db, projectId, type as JobStep);
  };
}

export interface AttentionLoad {
  /**
   * The board's reading of the films, shared for a few seconds with the board itself (none: read now). KI-976: with
   * it, the open episodes as their own pages read them, shared the same way (`episodes`; without it they are not read,
   * and only an episode's own gate and hold make cards).
   */
  cache?: BoardFilmsCache & { episodes?: () => Promise<OpenEpisodes> };
  /** Prices each retry a card offers (none: the step's usual cost). */
  estimate?: RetryEstimator;
  /** Anthology episodes are switched on (EPISODES_ENABLED): their cards are read (none: not read). */
  episodes?: boolean;
  /**
   * KI-937: the estimates the held episodes' holds are said with, by episode id, as their own pages read them (none:
   * the holds are said without, and a budget hold's card may name another figure than its page).
   */
  holdMoney?: (episodeIds: readonly string[]) => Promise<ReadonlyMap<string, HoldChoiceEstimates>>;
}

/**
 * The rows of the queue: the films as the board reads them (boardFilms, or the reading the board shares), and in one
 * statement each, the ideas pitched to active channels (the newest hundred by score, as Home lists them) and the active
 * channels whose publishing account is in error; then, for each retry a card offers (failed films only, few), its
 * estimate. Internal channels are never read.
 */
export async function loadAttention(deps: ProgressDeps, home: AttentionHome, load: AttentionLoad = {}): Promise<AttentionSources> {
  const ideasRead = deps.db.$queryRaw<{ id: string; title: string; created_at: Date; channel_id: string; slug: string; name: string; mock: boolean | null }[]>`
    SELECT i.id, i.title, i.created_at, c.id AS channel_id, c.slug, c.name, pc.is_mock AS mock
      FROM channel_ideas i
      JOIN channels c ON c.id = i.channel_id
      LEFT JOIN idea_batches b ON b.id = i.batch_id
      LEFT JOIN provider_calls pc ON pc.id = b.provider_call_id
     WHERE i.status = 'PITCHED' AND c.status::text = 'ACTIVE' AND NOT c.internal
     ORDER BY i.score DESC, i.created_at DESC
     LIMIT 100`;
  const connectionsRead = deps.db.$queryRaw<{ channel_id: string; slug: string; name: string; last_error: string | null; updated_at: Date }[]>`
    SELECT c.id AS channel_id, c.slug, c.name, cc.last_error, cc.updated_at
      FROM channel_connections cc
      JOIN channels c ON c.id = cc.channel_id
     WHERE cc.status = 'ERROR' AND c.status::text = 'ACTIVE' AND NOT c.internal
     ORDER BY cc.updated_at`;
  const episodesRead = load.episodes ? readAttentionEpisodes(deps.db) : Promise.resolve([] as AttentionEpisode[]);
  // COSTUME-2: the topic costumes (brand registry rows, costume.*) waiting for the owner's OK, by channel.
  const costumesRead = deps.db.$queryRaw<{ channel_id: string; slug: string; name: string; n: number; since: Date; mock: boolean | null }[]>`
    SELECT c.id AS channel_id, c.slug, c.name, count(DISTINCT m.metadata->>'role')::int AS n, min(m.created_at) AS since, bool_or(m.is_mock) AS mock
      FROM media_assets m
      JOIN channels c ON c.id = m.channel_id
     WHERE m.project_id IS NULL AND m.metadata->>'registry' = 'brand' AND m.metadata->>'role' LIKE 'costume.%' AND m.metadata->>'approval' = 'awaiting-owner'
       AND c.status::text = 'ACTIVE' AND NOT c.internal
     GROUP BY c.id, c.slug, c.name
     ORDER BY min(m.created_at)`;
  // KI-976: one that fails names each open episode it could not read (the caller's own rule); where even that fails, so
  // does the queue, which then says that it could not be read.
  const openRead = load.episodes && load.cache?.episodes ? load.cache.episodes() : Promise.resolve(null);
  const [{ now, films }, ideas, connections, episodes, costumes, open] = await Promise.all([load.cache ? load.cache.read(deps) : boardFilms(deps), ideasRead, connectionsRead, episodesRead, costumesRead, openRead]);
  const attentionFilms = films.map((f) => ({ snapshot: f.loaded.snapshot, progress: f.progress }));
  const estimates = new Map<string, RetryEstimate>();
  if (load.estimate) {
    for (const f of attentionFilms) {
      if (!needsOwner(f.progress) || f.progress.waitingOn.code !== 'JOB_FAILED') continue;
      const call = retryCall(f.snapshot);
      if (!call) continue;
      // One by one: each is two or three short statements (measured: about 2 ms a film; reading four at a time
      // saved nothing).
      const usd = await load.estimate(f.progress.id, call.type);
      if (usd !== null) estimates.set(call.jobId, { usd, basis: retryBasis(call.type, usd) });
    }
  }
  // KI-937: the held episodes' holds are said with the estimates their own pages read. A reading that fails leaves them
  // out (the cards still say the holds) rather than taking the whole queue with it.
  const held = episodes.filter((e) => e.holdReason !== null).map((e) => e.id);
  const money = load.holdMoney && held.length ? await load.holdMoney(held).catch(() => null) : null;
  const withMoney = money ? episodes.map((e) => (money.has(e.id) ? { ...e, money: money.get(e.id)! } : e)) : episodes;
  return {
    serverNow: now.toISOString(),
    films: attentionFilms,
    ideas: ideas.map((i) => ({ id: i.id, title: i.title, createdAt: i.created_at.toISOString(), channel: { id: i.channel_id, slug: i.slug, name: i.name }, mock: i.mock === true })),
    connections: connections.map((c) => ({ channel: { id: c.channel_id, slug: c.slug, name: c.name }, error: c.last_error, since: c.updated_at.toISOString() })),
    costumes: costumes.filter((c) => c.n > 0).map((c) => ({ channel: { id: c.channel_id, slug: c.slug, name: c.name }, count: c.n, since: c.since.toISOString(), mock: c.mock === true })),
    ...(load.episodes ? { episodes: withMoney } : {}),
    ...(open ? { open } : {}),
    home,
    estimates,
  };
}

const Escalation = z.looseObject({ kind: z.enum(EPISODE_HOLD_KINDS), code: z.string(), message: z.string(), choices: z.array(EpisodeHoldChoice), numbers: z.record(z.string(), z.number()).optional() });
const NamedLines = z.array(z.looseObject({ named: z.number(), line: z.string(), status: z.string() }));

/**
 * The open episodes that may wait on the owner, in one statement: pitched (Gate 1), finished (Gate 2, V5), or held. With each, its hold's
 * escalation (the EPISODE_ESCALATED event at its held_at), its stories' titles, the stories the owner named as they
 * stand, when its status last changed, and whether the owner's ask for more stories is being answered (an
 * EPISODE_MORE_ASKED with no EPISODE_PITCH job for it that has ended: askOpen, as ownerTopUps reads it, in SQL since
 * the queue reads with $queryRaw alone; the Director queues one job an ask). Episodes of paused channels are read (a
 * hold on one says the channel is paused); archived and internal channels' never are.
 */
async function readAttentionEpisodes(db: ProgressDeps['db']): Promise<AttentionEpisode[]> {
  const rows = await db.$queryRaw<
    {
      id: string;
      theme: string;
      topic: string | null;
      status: string;
      frame_project_id: string;
      hold_reason: string | null;
      held_at: Date | null;
      created_at: Date;
      channel_id: string;
      slug: string;
      name: string;
      channel_status: string;
      escalation: unknown;
      titles: Record<string, string> | null;
      named: unknown;
      status_at: Date | null;
      finding_more: boolean;
      mock: boolean;
    }[]
  >`
    SELECT e.id, e.theme, e.settings ->> 'topic' AS topic, e.status::text AS status, e.frame_project_id, e.hold_reason, e.held_at, e.created_at,
           c.id AS channel_id, c.slug, c.name, c.status::text AS channel_status, esc.data AS escalation, t.titles, n.data -> 'stories' AS named,
           st.at AS status_at,
           EXISTS (SELECT 1 FROM project_events a
                    WHERE a.project_id = e.frame_project_id AND a.type = 'EPISODE_MORE_ASKED'
                      AND NOT EXISTS (SELECT 1 FROM jobs j
                                       WHERE j.project_id = e.frame_project_id AND j.type::text = 'EPISODE_PITCH' AND j.input ->> 'ask' = a.id::text
                                         AND j.status::text NOT IN ('QUEUED', 'RUNNING'))) AS finding_more,
           EXISTS (SELECT 1 FROM jobs j WHERE j.project_id = e.frame_project_id AND j.is_mock) AS mock
      FROM episodes e
      JOIN channels c ON c.id = e.channel_id
      LEFT JOIN LATERAL (
        SELECT x.data FROM project_events x
         WHERE x.project_id = e.frame_project_id AND x.type = 'EPISODE_ESCALATED' AND x.created_at = e.held_at
         ORDER BY x.id DESC LIMIT 1) esc ON e.hold_reason IS NOT NULL
      LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(k.candidate_key, coalesce(nullif(s.title, ''), k.title)) AS titles
        FROM episode_candidates k LEFT JOIN projects s ON s.id = k.project_id WHERE k.episode_id = e.id) t ON true
      LEFT JOIN LATERAL (
        SELECT x.data FROM project_events x
         WHERE x.project_id = e.frame_project_id AND x.type = 'EPISODE_NAMED_STORIES'
         ORDER BY x.created_at DESC, x.id DESC LIMIT 1) n ON true
      LEFT JOIN LATERAL (
        SELECT max(x.created_at) AS at FROM project_events x WHERE x.project_id = e.frame_project_id AND x.type = 'EPISODE_STATUS_CHANGED') st ON true
     WHERE e.status::text NOT IN ('DENIED', 'PUBLISHED', 'REJECTED', 'CANCELLED')
       AND (e.status::text IN ('PITCHED', 'AWAITING_APPROVAL') OR e.hold_reason IS NOT NULL)
       AND c.status::text <> 'ARCHIVED' AND NOT c.internal
     ORDER BY e.created_at`;
  return rows.map((r) => {
    const esc = Escalation.safeParse(r.escalation);
    const named = NamedLines.safeParse(r.named);
    return {
      id: r.id,
      title: r.theme || r.topic || 'A new episode',
      status: r.status,
      frameProjectId: r.frame_project_id,
      holdReason: r.hold_reason,
      heldAt: r.held_at?.toISOString() ?? null,
      escalation: esc.success ? { kind: esc.data.kind, code: esc.data.code, message: esc.data.message, choices: esc.data.choices, ...(esc.data.numbers ? { numbers: esc.data.numbers } : {}) } : null,
      titles: r.titles ?? {},
      named: named.success ? named.data.map((s) => ({ named: s.named, line: s.line, status: s.status })) : [],
      findingMore: r.status === 'PITCHED' && r.finding_more,
      statusAt: (r.status_at ?? r.created_at).toISOString(),
      channel: { id: r.channel_id, slug: r.slug, name: r.name },
      channelStatus: r.channel_status,
      mock: r.mock,
    };
  });
}

/** The queue as Home shows it. */
export async function attentionQueue(deps: ProgressDeps, home: AttentionHome, load: AttentionLoad = {}): Promise<{ cards: AttentionCard[]; attention: AttentionSummary }> {
  return deriveAttention(await loadAttention(deps, home, load));
}

/** The queue when it cannot be read: no cards, no count, and saying so (Home keeps its lists). */
export const unavailableAttention = (now: Date = new Date()): { cards: AttentionCard[]; attention: AttentionSummary } => ({
  cards: [],
  attention: { count: 0, productions: 0, running: 0, serverNow: now.toISOString(), unavailable: true },
});

/** The badge's count alone (GET /api/inbox/count): the queue's summary, without its cards or their prices. */
export async function attentionSummary(deps: ProgressDeps, load: Pick<AttentionLoad, 'cache' | 'episodes'> = {}): Promise<AttentionSummary> {
  return deriveAttention(await loadAttention(deps, { ideaIds: new Set(), videoProjectIds: new Set() }, { ...(load.cache ? { cache: load.cache } : {}), ...(load.episodes ? { episodes: true } : {}) })).attention;
}
