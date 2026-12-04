import {
  ATTENTION_GROUP_OF,
  ATTENTION_WORDS,
  HOME_ANCHORS,
  PROGRESS_ACTION_ANCHORS,
  PROGRESS_WORDS,
  attentionKindOf,
  compareAttention,
  isSideJob,
  jobPhase,
  needsOwner,
  type AttentionAction,
  type AttentionCard,
  type AttentionSummary,
  type FilmSnapshot,
  type JobType,
  type ProductionProgress,
  type SnapshotJob,
} from '@docengine/core';
import { STEP_ESTIMATES_USD, type PaidStep } from './budget.ts';
import { boardFilms, type ProgressDeps } from './progress/loader.ts';

/**
 * The "Needs you" queue (dashboard S5, owner-controls OC-1): one card for everything waiting on the owner. A film's
 * card is the progress model's answer for it (deriveProgress, needsOwner: the board's "Needs you" over the same
 * films); an idea pitched to an active channel is a Gate 1 card; a channel whose publishing account answers with an
 * error is a card of its own. Paused and archived channels make none (their films wait on purpose, the progress model
 * says so), and archived films are not read.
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

/** What Home lists below the queue: a Gate 1 or Gate 2 card opens its place there. */
export interface AttentionHome {
  ideaIds: ReadonlySet<string>;
  videoProjectIds: ReadonlySet<string>;
}

export interface AttentionSources {
  serverNow: string;
  films: readonly AttentionFilm[];
  ideas: readonly AttentionIdea[];
  connections: readonly AttentionConnection[];
  home: AttentionHome;
}

const MOVING = new Set(['WORKER', 'QUEUE', 'JUDGE', 'AUTOPILOT']);

const firstLine = (s: string | null | undefined, max = 240): string | null => {
  const line = (s ?? '').split('\n')[0]!.trim();
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** Job types whose run is priced (the Autopilot's step estimates): a retry of any other is offered as a link only. */
const PRICED: ReadonlySet<string> = new Set(Object.keys(STEP_ESTIMATES_USD));
/** Held by the hard stop on visual generation when it runs for real: never a call from a card. */
const NEVER_CALLED: ReadonlySet<JobType> = new Set(['VISUAL_GENERATION', 'INFOGRAPHIC']);

/**
 * The job that failed a failed film, when POST /api/jobs/:id/retry recovers the film with it, and what it may spend.
 * The route's own rules: a FAILED job of the phase the film failed in, of the current phase sequence, not a side job,
 * not held by the hard stop. A second call is refused (the job is queued again already), so the call is safe to
 * repeat. A job with no price is not called from a card. Null: the card links to the film instead.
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
  // A job of its type queued or running already: the route would refuse a second one.
  if (s.jobs.active.some((j) => j.type === job.type)) return null;
  return { jobId: job.id, type: job.type, priceUsd: STEP_ESTIMATES_USD[job.type as PaidStep] };
}

const link = (key: AttentionAction['key'], label: string, href: string): AttentionAction => ({ key, label, href, post: null, priceUsd: null });

/** The page (and the part of it) where a production's answer is decided. */
function productionActions(film: AttentionFilm, home: AttentionHome): AttentionAction[] {
  const { progress: p, snapshot: s } = film;
  const a = p.waitingOn.action;
  const open = link('OPEN', PROGRESS_WORDS.actions.OPEN, p.href);
  if (!a) return [open];
  if (a.key === 'RETRY') {
    const call = p.waitingOn.code === 'JOB_FAILED' ? retryCall(s) : null;
    // Retry recovers the film where the route allows it; otherwise the film's page, where it is retried or rewound.
    if (!call) return [open];
    return [{ key: 'RETRY', label: a.label, href: p.href, post: `/api/jobs/${call.jobId}/retry`, priceUsd: call.priceUsd }, open];
  }
  if (a.href === '/inbox') {
    // Gate 2 is decided on Home, in the list of videos below the queue; a film not listed there opens its Animation page.
    const href = home.videoProjectIds.has(p.id) ? `/#${HOME_ANCHORS.video(p.id)}` : `${p.href}/animation`;
    return [link(a.key, a.label, href)];
  }
  // The nudge runs the Autopilot, which may start a paid step: the card opens the Judge panel, where it is done.
  const anchor = PROGRESS_ACTION_ANCHORS[a.key];
  const href = anchor && !a.href.includes('#') ? `${a.href}#${anchor}` : a.href;
  return [link(a.key, a.label, href)];
}

/** A film's card, or null when it does not wait on the owner (needsOwner, the board's own rule). */
export function productionCard(film: AttentionFilm, home: AttentionHome): AttentionCard | null {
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
    detail: p.waitingOn.detail,
    since: p.waitingOn.since,
    code: p.waitingOn.code,
    actions: productionActions(film, home),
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
    detail: firstLine(c.error),
    since: c.since,
    code: null,
    actions: [link('OPEN_CHANNEL', PROGRESS_WORDS.actions.OPEN_CHANNEL, href)],
    mock: false,
  };
}

/** The queue, in its one order (compareAttention), and the counts beside it. */
export function deriveAttention(src: AttentionSources): { cards: AttentionCard[]; attention: AttentionSummary } {
  const films = src.films.map((f) => productionCard(f, src.home)).filter((c): c is AttentionCard => c !== null);
  const cards = [...films, ...src.ideas.map((i) => ideaCard(i, src.home)), ...src.connections.map(connectionCard)].sort(compareAttention);
  const running = src.films.filter((f) => MOVING.has(f.progress.waitingOn.who)).length;
  return { cards, attention: { count: cards.length, productions: films.length, running, serverNow: src.serverNow } };
}

// ── The loader ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The rows of the queue: the films as the board reads them (boardFilms), and in one statement each, the ideas
 * pitched to active channels (the newest hundred by score, as Home lists them) and the active channels whose
 * publishing account is in error. Internal channels are never read.
 */
export async function loadAttention(deps: ProgressDeps, home: AttentionHome): Promise<AttentionSources> {
  const { now, films } = await boardFilms(deps);
  const ideas = await deps.db.$queryRaw<{ id: string; title: string; created_at: Date; channel_id: string; slug: string; name: string; mock: boolean | null }[]>`
    SELECT i.id, i.title, i.created_at, c.id AS channel_id, c.slug, c.name, pc.is_mock AS mock
      FROM channel_ideas i
      JOIN channels c ON c.id = i.channel_id
      LEFT JOIN idea_batches b ON b.id = i.batch_id
      LEFT JOIN provider_calls pc ON pc.id = b.provider_call_id
     WHERE i.status = 'PITCHED' AND c.status::text = 'ACTIVE' AND NOT c.internal
     ORDER BY i.score DESC, i.created_at DESC
     LIMIT 100`;
  const connections = await deps.db.$queryRaw<{ channel_id: string; slug: string; name: string; last_error: string | null; updated_at: Date }[]>`
    SELECT c.id AS channel_id, c.slug, c.name, cc.last_error, cc.updated_at
      FROM channel_connections cc
      JOIN channels c ON c.id = cc.channel_id
     WHERE cc.status = 'ERROR' AND c.status::text = 'ACTIVE' AND NOT c.internal
     ORDER BY cc.updated_at`;
  return {
    serverNow: now.toISOString(),
    films: films.map((f) => ({ snapshot: f.loaded.snapshot, progress: f.progress })),
    ideas: ideas.map((i) => ({ id: i.id, title: i.title, createdAt: i.created_at.toISOString(), channel: { id: i.channel_id, slug: i.slug, name: i.name }, mock: i.mock === true })),
    connections: connections.map((c) => ({ channel: { id: c.channel_id, slug: c.slug, name: c.name }, error: c.last_error, since: c.updated_at.toISOString() })),
    home,
  };
}

/** The queue as Home shows it. */
export async function attentionQueue(deps: ProgressDeps, home: AttentionHome): Promise<{ cards: AttentionCard[]; attention: AttentionSummary }> {
  return deriveAttention(await loadAttention(deps, home));
}
