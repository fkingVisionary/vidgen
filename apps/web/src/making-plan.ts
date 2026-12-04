import {
  PRODUCTION_PHASES,
  PROGRESS_WORDS,
  needsOwner,
  type BoardChannelView,
  type HealthView,
  type ProductionPhase,
  type ProductionProgress,
  type ProductionStep,
  type ProductionsBoardView,
  type StepProgress,
  type StepShownState,
} from '@docengine/core';

/**
 * The pure half of the phone shell, the Making board, the step strip and the Money page: which tab is active, the
 * health dot, the board's order, filters and groups, the poll interval, the clock and the "for 3 h" wording, and the
 * spend line. No React, no fetch, no clock of its own: every function takes the time it needs.
 *
 * The words about progress (step names, the reasons, the action labels, what a step's state is called) come from the
 * response and from core's PROGRESS_WORDS. What is here is the card's own frame: durations, money, the filters.
 */

// ── The five tabs ──────────────────────────────────────────────────────────

export const TABS = [
  { key: 'home', label: 'Home', to: '/' },
  { key: 'making', label: 'Making', to: '/making' },
  { key: 'channels', label: 'Channels', to: '/channels' },
  { key: 'money', label: 'Money', to: '/money' },
  { key: 'more', label: 'More', to: '/more' },
] as const;
export type TabKey = (typeof TABS)[number]['key'];

/**
 * The tab a page belongs to. A project and its stage pages, and the projects table, are part of Making; the
 * libraries (house style, voice and visual profiles) and System are part of More.
 */
export function activeTab(pathname: string): TabKey | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  const under = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
  if (path === '/' || path === '/inbox') return 'home';
  if (under('/making') || under('/projects')) return 'making';
  if (under('/channels')) return 'channels';
  if (under('/money')) return 'money';
  if (under('/more') || under('/writing') || under('/voice-profiles') || under('/visual-profiles')) return 'more';
  return null;
}

// ── The health dot and System ──────────────────────────────────────────────

export type HealthTone = 'green' | 'amber' | 'red';

/**
 * Red: the API cannot be reached or its database is down. Amber: still asking, or a provider check failed at
 * start-up. Green otherwise.
 *
 * Neither a mock provider slot (said per slot on More > System) nor the worker colours the dot. The health route says
 * only whether a worker runs inside the API ("embedded") or not ("disabled"); a worker deployed as its own service
 * reads "disabled" for good, so that answer cannot tell a separate worker from none (System says "not checked here").
 */
export function healthTone(h: HealthView | undefined, unreachable: boolean): HealthTone {
  if (h && (h.status !== 'ok' || h.database !== 'ok')) return 'red';
  if (unreachable) return 'red';
  if (!h) return 'amber';
  if (h.storage === 'error' || h.voice === 'error') return 'amber';
  return 'green';
}

export const HEALTH_TONE_WORDS: Record<HealthTone, string> = {
  green: 'Everything is up',
  amber: 'Something needs a look',
  red: 'The server cannot be reached',
};

/** Each provider slot, mock or real, in the order the API lists them. */
export function providerSlots(h: HealthView): { kind: string; name: string; mock: boolean }[] {
  return h.providers.map((p) => ({ kind: p.kind, name: p.name, mock: p.mock }));
}

// ── Board order and filters ────────────────────────────────────────────────

const MOVING = new Set(['WORKER', 'QUEUE', 'JUDGE', 'AUTOPILOT']);

/** The machine is on it (a job runs or waits in the queue, the Judge reviews, the Autopilot starts the next step). */
export const isRunning = (p: Pick<ProductionProgress, 'waitingOn'>) => MOVING.has(p.waitingOn.who);
/** It failed or stalled. */
export const isFailure = (p: Pick<ProductionProgress, 'waitingOn'>) => p.waitingOn.who === 'FAILURE' || p.waitingOn.who === 'STALLED';
/** A decision, a start or a budget call only the owner can make (a paused channel's film is not: it waits on purpose). */
export const waitsOnOwner = (p: Pick<ProductionProgress, 'waitingOn'>) => needsOwner(p) && !isFailure(p);

const ms = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? 0 : t;
};

/** The newest thing that happened to it: its status moving, or what it now waits on. */
export const lastChange = (p: Pick<ProductionProgress, 'waitingOn' | 'timing'>) => Math.max(ms(p.waitingOn.since), ms(p.timing.statusSince));

/** 0 waits on the owner, 1 failed or stalled, 2 running, 3 the rest. */
export function boardRank(p: Pick<ProductionProgress, 'waitingOn'>): 0 | 1 | 2 | 3 {
  if (waitsOnOwner(p)) return 0;
  if (isFailure(p)) return 1;
  if (isRunning(p)) return 2;
  return 3;
}

/**
 * The board's order: what waits on the owner first (longest waiting first), then failures (oldest first), then what
 * is running (the server's order: least work left first), then the rest by most recent change.
 */
export function orderForBoard<T extends Pick<ProductionProgress, 'id' | 'waitingOn' | 'timing'>>(items: readonly T[]): T[] {
  const position = new Map(items.map((p, i) => [p.id, i]));
  return items.slice().sort((a, b) => {
    const ra = boardRank(a);
    const rb = boardRank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0 || ra === 1) return ms(a.waitingOn.since) - ms(b.waitingOn.since) || position.get(a.id)! - position.get(b.id)!;
    if (ra === 3) return lastChange(b) - lastChange(a) || position.get(a.id)! - position.get(b.id)!;
    return position.get(a.id)! - position.get(b.id)!;
  });
}

export const BOARD_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'needs-you', label: 'Needs you' },
  // The journey's words (SW-028): the card's chip says "Working"; a published video is "Out".
  { key: 'running', label: 'Working' },
  { key: 'done', label: 'Out' },
] as const;
export type BoardFilter = (typeof BOARD_FILTERS)[number]['key'];

/** "Needs you" is the server's own rule (the same one behind `counts.needsYou`), failures included. */
export function matchesFilter(p: Pick<ProductionProgress, 'waitingOn' | 'finished'>, filter: BoardFilter): boolean {
  if (filter === 'needs-you') return needsOwner(p);
  if (filter === 'running') return isRunning(p);
  if (filter === 'done') return p.finished;
  return true;
}

export function filterCounts(items: readonly Pick<ProductionProgress, 'waitingOn' | 'finished'>[]): Record<BoardFilter, number> {
  const out = { all: 0, 'needs-you': 0, running: 0, done: 0 } as Record<BoardFilter, number>;
  for (const p of items) for (const f of BOARD_FILTERS) if (matchesFilter(p, f.key)) out[f.key]++;
  return out;
}

export const parseFilter = (v: string | null): BoardFilter => (BOARD_FILTERS.some((f) => f.key === v) ? (v as BoardFilter) : 'all');

// ── Channels ───────────────────────────────────────────────────────────────

/** The key a production's channel is grouped under ("" for productions in no channel). */
export const channelKey = (p: Pick<ProductionProgress, 'channel'>) => p.channel?.slug ?? '';

export interface ChannelGroup<T> {
  key: string;
  channel: BoardChannelView['channel'];
  items: T[];
}

/**
 * The items grouped by channel, each group's items in the order given. A channel the board names but none of these
 * items belongs to is left out. The groups come in the board's channel order (by name, no channel last), or with
 * `byItems`, in the order of each group's first item: given the board's order, the channel with the most urgent card
 * comes first, so grouping never puts a finished film above another channel's failure.
 */
export function groupByChannel<T extends Pick<ProductionProgress, 'channel'>>(channels: readonly BoardChannelView[], items: readonly T[], byItems = false): ChannelGroup<T>[] {
  const groups = new Map<string, ChannelGroup<T>>();
  for (const c of channels) groups.set(c.channel?.slug ?? '', { key: c.channel?.slug ?? '', channel: c.channel, items: [] });
  for (const p of items) {
    const key = channelKey(p);
    let g = groups.get(key);
    if (!g) {
      g = { key, channel: p.channel ? { ...p.channel, status: 'ACTIVE' } : null, items: [] };
      groups.set(key, g);
    }
    g.items.push(p);
  }
  const filled = [...groups.values()].filter((g) => g.items.length > 0);
  if (!byItems) return filled;
  const first = (g: ChannelGroup<T>) => items.indexOf(g.items[0]!);
  return filled.sort((a, b) => first(a) - first(b));
}

/** The channel chips: one per channel that has productions. Shown only when there are two or more. */
export function channelChips(board: Pick<ProductionsBoardView, 'channels' | 'items'>): { key: string; name: string; count: number }[] {
  return groupByChannel(board.channels, board.items).map((g) => ({ key: g.key, name: g.channel?.name ?? NO_CHANNEL, count: g.items.length }));
}

export const NO_CHANNEL = 'No channel';

// ── Polling and the clock ──────────────────────────────────────────────────

export const POLL_FAST_MS = 5_000;
export const POLL_SLOW_MS = 30_000;

/**
 * How often to ask again: every 5 s while anything on the page is running (a job, the queue, the Judge, the
 * Autopilot), every 30 s otherwise. The query is not refetched while the tab is hidden (react-query's default).
 */
export function pollInterval(items: readonly Pick<ProductionProgress, 'waitingOn'>[] | undefined, fastMs = POLL_FAST_MS, slowMs = POLL_SLOW_MS): number {
  return items?.some(isRunning) ? fastMs : slowMs;
}

/** How far the server's clock is ahead of the browser's (ms), from a response's `serverNow` and when it arrived. */
export function clockOffset(serverNow: string | undefined, receivedAtMs: number): number {
  if (!serverNow || !receivedAtMs) return 0;
  const t = Date.parse(serverNow);
  return Number.isNaN(t) ? 0 : t - receivedAtMs;
}

/**
 * A span of time in a card's words: "45 s", "12 min", "3 h 12 min", "14 h", "2 d 4 h". Seconds under a minute,
 * minutes under an hour, hours and minutes under ten hours, whole hours under a day, then days and hours.
 */
export function spanWords(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 10) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} d ${h % 24} h` : `${d} d`;
}

/** "for 3 h": how long since a moment, read against the server's clock. Null when the moment is unknown or ahead. */
export function sinceWords(fromIso: string | null | undefined, nowMs: number): string | null {
  const from = fromIso ? Date.parse(fromIso) : Number.NaN;
  if (Number.isNaN(from)) return null;
  return `for ${spanWords((nowMs - from) / 1000)}`;
}

/** "in 12 min": how long until a moment (a retry, a publish time). Null when it has passed. */
export function untilWords(toIso: string | null | undefined, nowMs: number): string | null {
  const to = toIso ? Date.parse(toIso) : Number.NaN;
  if (Number.isNaN(to) || to <= nowMs) return null;
  return `in ${spanWords((to - nowMs) / 1000)}`;
}

/** The machine work left as a range: "about 1 h 24 min of work left", "roughly 42 min to 2 h 6 min of work left". */
export function leftWords(left: ProductionProgress['timing']['left']): string | null {
  if (!left) return null;
  const round = (s: number) => (s >= 600 ? Math.round(s / 60) * 60 : s);
  if (left.basis === 'MEASURED') return `about ${spanWords(round(left.midSec))} of work left`;
  return `roughly ${spanWords(round(left.lowSec))} to ${spanWords(round(left.highSec))} of work left`;
}

// ── Money ──────────────────────────────────────────────────────────────────

/** US dollars to the cent: "$7.22", "$1,204.50". */
export function usd(v: number): string {
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface SpendLine {
  /** "$7.22 of $5.00 cap", "$0.40, no cap". */
  text: string;
  over: boolean;
  /** "cap enforced" or "cap not enforced" (null without a cap). */
  enforcement: string | null;
  /** Why there is no cap, when the cap could not be read. */
  capError: string | null;
  /** Part of the spend is an estimate. */
  estimated: boolean;
}

export function spendLine(cost: ProductionProgress['cost']): SpendLine {
  const hasCap = cost.capUsd !== null;
  return {
    text: hasCap ? `${usd(cost.spentUsd)} of ${usd(cost.capUsd!)} cap` : `${usd(cost.spentUsd)}, no cap`,
    over: cost.over,
    enforcement: hasCap ? (cost.enforced ? 'cap enforced' : 'cap not enforced') : null,
    capError: cost.capError,
    estimated: cost.includesEstimates,
  };
}

export interface MoneyGroup {
  key: string;
  name: string;
  /** Sum of the productions' spend. */
  spentUsd: number;
  /** Sum of the caps of those that have one, and how many have none. */
  capUsd: number;
  uncapped: number;
  over: number;
  rows: { id: string; title: string; href: string; spentUsd: number; capUsd: number | null; over: boolean; enforced: boolean; mock: boolean; estimated: boolean }[];
}

/** Spend against caps, grouped by channel (the board's channel order), most spent first inside a channel. */
export function moneyGroups(board: Pick<ProductionsBoardView, 'channels' | 'items'>): MoneyGroup[] {
  return groupByChannel(board.channels, board.items).map((g) => {
    const rows = g.items
      .map((p) => ({ id: p.id, title: p.title, href: p.href, spentUsd: p.cost.spentUsd, capUsd: p.cost.capUsd, over: p.cost.over, enforced: p.cost.enforced, mock: p.flags.mock, estimated: p.cost.includesEstimates }))
      .sort((a, b) => b.spentUsd - a.spentUsd || a.title.localeCompare(b.title));
    const cents = (n: number) => Math.round(n * 100);
    return {
      key: g.key,
      name: g.channel?.name ?? NO_CHANNEL,
      spentUsd: rows.reduce((s, r) => s + cents(r.spentUsd), 0) / 100,
      capUsd: rows.reduce((s, r) => s + cents(r.capUsd ?? 0), 0) / 100,
      uncapped: rows.filter((r) => r.capUsd === null).length,
      over: rows.filter((r) => r.over).length,
      rows,
    };
  });
}

// ── Steps and phases ───────────────────────────────────────────────────────

const HELD_CODES = new Set(['CHANNEL_PAUSED', 'HELD', 'EPISODE_HOLD']);

/** How the strip shows one entry: a WAITING one is the owner's, held, or plain waiting (a publish time). */
export function shownState(step: Pick<StepProgress, 'status'>, p: Pick<ProductionProgress, 'waitingOn'>): StepShownState {
  if (step.status !== 'WAITING') return step.status;
  if (HELD_CODES.has(p.waitingOn.code) || p.waitingOn.who === 'EPISODE') return 'HELD';
  return needsOwner(p) ? 'WAITING_YOU' : 'WAITING';
}

export const shownStateWords = (state: StepShownState) => PROGRESS_WORDS.stepStates[state];

/** The phase the production stands in, as an index into PRODUCTION_PHASES. */
export const phaseIndex = (phase: ProductionPhase) => PRODUCTION_PHASES.indexOf(phase);

/**
 * The page of the project where a step is worked on, when there is one and the step has been reached (a page of a
 * stage not started yet has nothing on it). The same pages the progress model's actions open.
 */
const STEP_PAGE: Readonly<Record<ProductionStep, string | null>> = {
  DISCOVER: null,
  GATE_1: null,
  RESEARCH: '/research',
  EVALUATE: '/research',
  COMMISSION: '/research',
  SCRIPT: '/story',
  SCRIPT_QA: '/script',
  NARRATE: '/voice',
  PLAN_VISUALS: '/storyboard',
  GENERATE_VISUALS: '/animation',
  EDIT: '/animation',
  RENDER: '/animation',
  INDEPENDENT_QA: '/animation',
  PACKAGE: '/animation',
  GATE_2: '/animation',
  PUBLISH: null,
};

export function stepHref(p: Pick<ProductionProgress, 'href'>, step: Pick<StepProgress, 'step' | 'status'>, hasPage: (page: string) => boolean = () => true): string | null {
  const page = STEP_PAGE[step.step];
  if (page === null || step.status === 'TODO' || !hasPage(page)) return null;
  return `${p.href}${page}`;
}

/** The page of the project a step is worked on ("/voice"), or null. */
export const stepPageOf = (step: ProductionStep): string | null => STEP_PAGE[step];

/** Where on the page each decision is made (the anchors the stage pages already carry: next-step.ts ANCHORS). */
const ACTION_ANCHOR: Readonly<Partial<Record<string, string>>> = {
  REVIEW_VOICE: 'narration-gate',
  REVIEW_STORYBOARD: 'decision',
  RENDER_AGAIN: 'render',
  NUDGE: 'judge',
};

/**
 * The card's one button: the page and anchor where the thing is decided. Never a call: an action that is a POST on
 * the server (the nudge) opens the project's Judge panel instead, where it is done with the owner looking. The inbox
 * is Home now.
 */
export function actionLink(p: Pick<ProductionProgress, 'waitingOn'>): { label: string; to: string } | null {
  const a = p.waitingOn.action;
  if (!a) return null;
  let to = a.href === '/inbox' ? '/' : a.href;
  const anchor = ACTION_ANCHOR[a.key];
  if (anchor && !to.includes('#')) to = `${to}#${anchor}`;
  return { label: a.label, to };
}

/**
 * The button a card shows: the action's link, unless it is Watch or Open on the production's own page, which a tap on
 * the card already does. A decision or a start ("Start" on a film nobody started) keeps its button.
 */
export function cardAction(p: Pick<ProductionProgress, 'waitingOn' | 'href'>): { label: string; to: string } | null {
  const a = actionLink(p);
  const passive = p.waitingOn.action?.key === 'WATCH' || p.waitingOn.action?.key === 'OPEN';
  return a && !(passive && a.to === p.href) ? a : null;
}

/**
 * One truth on the project page: the strip's answer leads. The older next-step card (next-step.ts) is shown under it
 * only when it is about the same step the strip is waiting on the owner for, on that step's own page, and its button
 * goes somewhere the strip's does not (the narration's takes, the storyboard's plan, the render form with its price).
 * Hidden while the machine has the film, during a budget stop or a failure (the strip's action answers those), when it
 * names another step or the Judge panel, and when it would repeat the strip's link or its verb (the strip's "Watch the
 * video" on Home and the card's "Watch the animated video" on the Animation page are one action). With no strip (it
 * could not load) the card is shown as before.
 */
export function showNextStep(next: { action: { to: string; label?: string } } | null, p: Pick<ProductionProgress, 'href' | 'step' | 'waitingOn'> | undefined): boolean {
  if (!next) return false;
  if (!p) return true;
  // A budget stop or a failure is answered by the strip's own action (See the budget, Retry): a card proposing the
  // step's work beside it would contradict it.
  if (!needsOwner(p) || p.waitingOn.who !== 'OWNER') return false;
  const page = STEP_PAGE[p.step];
  if (page === null) return false;
  const target = next.action.to.split(/[?#]/)[0];
  if (target !== `${p.href}${page}`) return false;
  const strip = actionLink(p);
  if (!strip) return true;
  const verb = (label: string) => label.trim().split(/\s+/)[0]!.toLowerCase();
  return strip.to !== next.action.to && (next.action.label === undefined || verb(strip.label) !== verb(next.action.label));
}

// ── A page that cannot load ────────────────────────────────────────────────

/** A lazy page's code that could not be fetched: after a deploy, the old file names are gone. */
export function isChunkLoadError(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Failed to fetch module|ChunkLoadError|Unable to preload CSS/i.test(text);
}

export const CHUNK_RELOAD_KEY = 'shell:chunk-reload-at';
/** A reload this recent already tried: do not try again (no loop). */
export const CHUNK_RELOAD_WINDOW_MS = 60_000;

/** Whether to reload the page once to fetch the new build's files, given when the last such reload was (ms, or null). */
export function shouldReloadForChunk(lastReloadAt: string | null, nowMs: number): boolean {
  const last = lastReloadAt === null ? Number.NaN : Number(lastReloadAt);
  return Number.isNaN(last) || nowMs - last > CHUNK_RELOAD_WINDOW_MS || nowMs < last;
}

/** An episode's nested count ("2 of 3 stories"), read from the step that carries one. Films have none. */
export function nestedCount(p: Pick<ProductionProgress, 'steps' | 'step'>): { done: number; total: number; unit: string } | null {
  const current = p.steps.find((s) => s.step === p.step && s.count);
  const any = current ?? p.steps.find((s) => s.count);
  return any?.count ?? null;
}
