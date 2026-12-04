import { PRODUCTION_PHASES, PRODUCTION_STEPS, PROGRESS_WORDS, STEP_PHASE, type HealthView, type ProductionProgress, type ProductionsBoardView, type WaitingOn } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  CHUNK_RELOAD_WINDOW_MS,
  activeTab,
  actionLink,
  cardAction,
  boardRank,
  channelChips,
  clockOffset,
  filterCounts,
  groupByChannel,
  healthTone,
  isChunkLoadError,
  shouldReloadForChunk,
  showNextStep,
  leftWords,
  matchesFilter,
  moneyGroups,
  nestedCount,
  orderForBoard,
  parseFilter,
  pollInterval,
  shownState,
  sinceWords,
  spanWords,
  spendLine,
  stepHref,
  untilWords,
  usd,
} from './making-plan.ts';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

type Partial2 = Omit<Partial<ProductionProgress>, 'waitingOn' | 'cost'> & { who?: WaitingOn; code?: ProductionProgress['waitingOn']['code']; since?: string; cost?: Partial<ProductionProgress['cost']>; action?: ProductionProgress['waitingOn']['action'] };

function card(id: string, o: Partial2 = {}): ProductionProgress {
  const channel = o.channel === undefined ? { id: 'c1', slug: 'say-what', name: 'Say What?', autonomyLevel: 'L0' as const } : o.channel;
  return {
    kind: 'FILM',
    id,
    href: `/projects/${id}`,
    title: o.title ?? id,
    channel,
    percent: o.percent ?? 40,
    finished: o.finished ?? false,
    step: o.step ?? 'SCRIPT',
    phase: o.phase ?? 'WORDS',
    steps: o.steps ?? PRODUCTION_STEPS.map((step) => ({ step, phase: STEP_PHASE[step], status: 'TODO' as const, percent: 0 })),
    phases: PRODUCTION_PHASES.map((phase) => ({ phase, status: 'TODO' as const, percent: 0 })),
    activity: null,
    waitingOn: { who: o.who ?? 'OWNER', code: o.code ?? 'GATE_SCRIPT', reason: 'Your call: the script', detail: null, since: o.since ?? ago(60), until: null, action: o.action === undefined ? null : o.action },
    health: 'OK',
    timing: o.timing ?? { startedAt: ago(600), statusSince: o.since ?? ago(60), slow: false, left: null, publishesAt: null, finishedAt: null },
    cost: { spentUsd: 1, capUsd: 5, capSource: 'channel', capError: null, committedUsd: null, expectedTotalUsd: null, over: false, enforced: false, includesEstimates: false, unpricedCalls: 0, ...o.cost },
    rework: [],
    preview: null,
    flags: { mock: false, autopilotOff: false, archived: false, channelPaused: false, ...o.flags },
  };
}

const board = (items: ProductionProgress[], channels: ProductionsBoardView['channels']): Pick<ProductionsBoardView, 'channels' | 'items'> => ({ channels, items });
const ch = (slug: string, name: string) => ({ channel: { id: slug, slug, name, autonomyLevel: 'L0' as const, status: 'ACTIVE' }, counts: { total: 0, needsYou: 0, stuck: 0, working: 0, finished: 0 }, ids: [] });

describe('the five tabs', () => {
  it('marks the tab each page belongs to', () => {
    expect(activeTab('/')).toBe('home');
    expect(activeTab('/inbox')).toBe('home');
    expect(activeTab('/making')).toBe('making');
    expect(activeTab('/projects')).toBe('making');
    expect(activeTab('/projects/tulip-mania/voice')).toBe('making');
    expect(activeTab('/channels/say-what')).toBe('channels');
    expect(activeTab('/money')).toBe('money');
    expect(activeTab('/more/system')).toBe('more');
    expect(activeTab('/writing')).toBe('more');
    expect(activeTab('/voice-profiles/abc')).toBe('more');
    expect(activeTab('/visual-profiles')).toBe('more');
    expect(activeTab('/making/')).toBe('making');
    expect(activeTab('/moneybags')).toBeNull();
    expect(activeTab('/nowhere')).toBeNull();
  });
});

describe('the health dot', () => {
  const ok: HealthView = {
    status: 'ok',
    version: '0.1.0',
    commit: null,
    environment: 'production',
    database: 'ok',
    worker: 'embedded',
    mockMode: true,
    providers: [{ kind: 'RENDER', name: 'mock', mock: true }],
    realStages: [],
    storage: 'ok',
    voice: 'mock',
    storageDetail: null,
    voiceDetail: null,
  };
  it('is green when all is well, mock slots or not', () => expect(healthTone(ok, false)).toBe('green'));
  it('is red when the API cannot be reached or the database is down', () => {
    expect(healthTone(undefined, true)).toBe('red');
    expect(healthTone({ ...ok, status: 'degraded', database: 'error' }, false)).toBe('red');
  });
  it('is red from the health body itself when the database is down (the route answers 503 with it)', () => {
    expect(healthTone({ ...ok, status: 'degraded', database: 'error' }, true)).toBe('red');
  });
  it('is amber while asking, or when a provider check failed', () => {
    expect(healthTone(undefined, false)).toBe('amber');
    expect(healthTone({ ...ok, storage: 'error' }, false)).toBe('amber');
    expect(healthTone({ ...ok, voice: 'error' }, false)).toBe('amber');
  });
  it('stays green when the worker runs as its own service (the API reports "disabled" and cannot tell)', () => {
    expect(healthTone({ ...ok, worker: 'disabled' }, false)).toBe('green');
  });
});

describe('the board order', () => {
  it('puts what waits on the owner first, then failures, then running, then the rest by most recent change', () => {
    const items = [
      card('published-old', { who: 'NOBODY', code: 'PUBLISHED', since: ago(3000), finished: true }),
      card('running', { who: 'WORKER', code: 'RUNNING', since: ago(5) }),
      card('failed', { who: 'FAILURE', code: 'JOB_FAILED', since: ago(30) }),
      card('owner-new', { who: 'OWNER', code: 'GATE_SCRIPT', since: ago(10) }),
      card('paused', { who: 'OWNER', code: 'CHANNEL_PAUSED', since: ago(1) }),
      card('owner-old', { who: 'OWNER', code: 'GATE_RESEARCH', since: ago(500) }),
      card('budget', { who: 'BUDGET', code: 'BUDGET_STOP', since: ago(100) }),
      card('stalled', { who: 'STALLED', code: 'IDLE', since: ago(200) }),
      card('scheduled', { who: 'SCHEDULE', code: 'GOES_PUBLIC', since: ago(20) }),
      card('judge', { who: 'JUDGE', code: 'JUDGING', since: ago(2) }),
    ];
    expect(orderForBoard(items).map((p) => p.id)).toEqual(['owner-old', 'budget', 'owner-new', 'stalled', 'failed', 'running', 'judge', 'paused', 'scheduled', 'published-old']);
  });

  it('ranks a paused channel\'s film with the rest, not as the owner\'s', () => {
    expect(boardRank(card('p', { who: 'OWNER', code: 'CHANNEL_PAUSED' }))).toBe(3);
    expect(boardRank(card('o', { who: 'OWNER', code: 'START' }))).toBe(0);
  });

  it('keeps the server\'s order among running cards', () => {
    const items = [card('b', { who: 'QUEUE', code: 'QUEUED_NEXT', since: ago(1) }), card('a', { who: 'WORKER', code: 'RUNNING', since: ago(100) })];
    expect(orderForBoard(items).map((p) => p.id)).toEqual(['b', 'a']);
  });
});

describe('the filters', () => {
  const items = [
    card('owner', { who: 'OWNER' }),
    card('failed', { who: 'FAILURE', code: 'JOB_FAILED' }),
    card('running', { who: 'WORKER', code: 'RUNNING' }),
    card('queued', { who: 'QUEUE', code: 'QUEUED_NEXT' }),
    card('done', { who: 'NOBODY', code: 'PUBLISHED', finished: true }),
    card('paused', { who: 'OWNER', code: 'CHANNEL_PAUSED' }),
  ];
  it('counts what each filter shows; needs you is the server\'s rule, failures included', () => {
    expect(filterCounts(items)).toEqual({ all: 6, 'needs-you': 2, running: 2, done: 1 });
    expect(items.filter((p) => matchesFilter(p, 'needs-you')).map((p) => p.id)).toEqual(['owner', 'failed']);
  });
  it('reads a filter from the address, falling back to all', () => {
    expect(parseFilter('running')).toBe('running');
    expect(parseFilter('nonsense')).toBe('all');
    expect(parseFilter(null)).toBe('all');
  });
});

describe('channels', () => {
  const items = [card('a'), card('b', { channel: { id: 'c2', slug: 'other', name: 'Other', autonomyLevel: 'L1' } }), card('c', { channel: null }), card('d')];
  const channels = [ch('other', 'Other'), ch('say-what', 'Say What?'), { ...ch('', ''), channel: null }, ch('empty', 'Empty')];
  it('groups in the board\'s channel order and leaves out channels with nothing', () => {
    const groups = groupByChannel(channels, items);
    expect(groups.map((g) => [g.key, g.items.map((p) => p.id)])).toEqual([
      ['other', ['b']],
      ['say-what', ['a', 'd']],
      ['', ['c']],
    ]);
  });
  it('can order the groups by their most urgent card instead of by name', () => {
    const ordered = orderForBoard([
      card('done', { who: 'NOBODY', code: 'PUBLISHED', finished: true, channel: { id: 'c0', slug: 'aardvark', name: 'Aardvark', autonomyLevel: 'L0' } }),
      card('failed', { who: 'FAILURE', code: 'JOB_FAILED', channel: { id: 'c9', slug: 'zebra', name: 'Zebra', autonomyLevel: 'L0' } }),
      card('owner', { who: 'OWNER', channel: { id: 'c5', slug: 'middle', name: 'Middle', autonomyLevel: 'L0' } }),
    ]);
    const chans = [ch('aardvark', 'Aardvark'), ch('middle', 'Middle'), ch('zebra', 'Zebra')];
    expect(groupByChannel(chans, ordered).map((g) => g.key)).toEqual(['aardvark', 'middle', 'zebra']);
    expect(groupByChannel(chans, ordered, true).map((g) => g.key)).toEqual(['middle', 'zebra', 'aardvark']);
  });
  it('makes one chip per channel with productions', () => {
    expect(channelChips(board(items, channels))).toEqual([
      { key: 'other', name: 'Other', count: 1 },
      { key: 'say-what', name: 'Say What?', count: 2 },
      { key: '', name: 'No channel', count: 1 },
    ]);
    expect(channelChips(board([card('a')], [ch('say-what', 'Say What?')]))).toHaveLength(1);
  });
  it('still groups a production whose channel the board did not list', () => {
    expect(groupByChannel([], [card('a')]).map((g) => g.channel?.name)).toEqual(['Say What?']);
  });
});

describe('polling and the clock', () => {
  it('polls every 5 s while anything runs, every 30 s otherwise', () => {
    expect(pollInterval([card('a', { who: 'OWNER' }), card('b', { who: 'AUTOPILOT', code: 'STARTING' })])).toBe(5_000);
    expect(pollInterval([card('a', { who: 'OWNER' }), card('b', { who: 'NOBODY', code: 'PUBLISHED' })])).toBe(30_000);
    expect(pollInterval(undefined)).toBe(30_000);
    expect(pollInterval([card('a', { who: 'JUDGE', code: 'JUDGING' })], 2_000, 20_000)).toBe(2_000);
  });
  it('reads the server clock against the browser\'s', () => {
    expect(clockOffset('2026-12-04T12:00:05.000Z', NOW)).toBe(5_000);
    expect(clockOffset(undefined, NOW)).toBe(0);
    expect(clockOffset('garbage', NOW)).toBe(0);
  });
  it('words a span the way a card says it', () => {
    expect(spanWords(0)).toBe('0 s');
    expect(spanWords(45.9)).toBe('45 s');
    expect(spanWords(60)).toBe('1 min');
    expect(spanWords(59 * 60 + 59)).toBe('59 min');
    expect(spanWords(3 * 3600)).toBe('3 h');
    expect(spanWords(3 * 3600 + 12 * 60)).toBe('3 h 12 min');
    expect(spanWords(14 * 3600 + 30 * 60)).toBe('14 h');
    expect(spanWords(52 * 3600)).toBe('2 d 4 h');
    expect(spanWords(48 * 3600)).toBe('2 d');
    expect(spanWords(-5)).toBe('0 s');
  });
  it('says for how long and in how long', () => {
    expect(sinceWords(ago(180), NOW)).toBe('for 3 h');
    expect(sinceWords(null, NOW)).toBeNull();
    expect(untilWords(new Date(NOW + 12 * 60_000).toISOString(), NOW)).toBe('in 12 min');
    expect(untilWords(ago(1), NOW)).toBeNull();
  });
  it('words the work left, roughly when it rests on seeds', () => {
    expect(leftWords(null)).toBeNull();
    expect(leftWords({ lowSec: 2530, midSec: 5060, highSec: 7590, basis: 'SEEDED' })).toBe('roughly 42 min to 2 h 7 min of work left');
    expect(leftWords({ lowSec: 100, midSec: 200, highSec: 300, basis: 'MEASURED' })).toBe('about 3 min of work left');
    expect(leftWords({ lowSec: 100, midSec: 4000, highSec: 300, basis: 'MIXED' })).toMatch(/^roughly/);
  });
});

describe('money', () => {
  it('writes US dollars to the cent', () => {
    expect(usd(7.2249)).toBe('$7.22');
    expect(usd(1204.5)).toBe('$1,204.50');
    expect(usd(0)).toBe('$0.00');
  });
  it('says the spend against the cap, over, and whether the cap is enforced', () => {
    expect(spendLine(card('a', { cost: { spentUsd: 7.22, capUsd: 5, over: true, enforced: false } }).cost)).toEqual({ text: '$7.22 of $5.00 cap', over: true, enforcement: 'cap not enforced', capError: null, estimated: false });
    expect(spendLine(card('a', { cost: { spentUsd: 1, capUsd: 16, enforced: true, includesEstimates: true } }).cost)).toMatchObject({ enforcement: 'cap enforced', estimated: true });
    expect(spendLine(card('a', { cost: { spentUsd: 0.4, capUsd: null, capError: 'The guide cannot be read' } }).cost)).toMatchObject({ text: '$0.40, no cap', enforcement: null, capError: 'The guide cannot be read' });
  });
  it('totals each channel to the cent, most spent first', () => {
    const items = [
      card('a', { title: 'A', cost: { spentUsd: 0.1, capUsd: 5 } }),
      card('b', { title: 'B', cost: { spentUsd: 0.2, capUsd: null } }),
      card('c', { title: 'C', cost: { spentUsd: 9, capUsd: 5, over: true }, channel: { id: 'c2', slug: 'other', name: 'Other', autonomyLevel: 'L0' } }),
    ];
    const groups = moneyGroups(board(items, [ch('other', 'Other'), ch('say-what', 'Say What?')]));
    expect(groups.map((g) => [g.name, g.spentUsd, g.capUsd, g.uncapped, g.over, g.rows.map((r) => r.title)])).toEqual([
      ['Other', 9, 5, 0, 1, ['C']],
      ['Say What?', 0.3, 5, 1, 0, ['B', 'A']],
    ]);
  });
});

describe('steps', () => {
  it('tells a waiting step that is yours from one that is held or just waiting', () => {
    const waiting = { status: 'WAITING' as const };
    expect(shownState(waiting, card('a', { who: 'OWNER', code: 'GATE_SCRIPT' }))).toBe('WAITING_YOU');
    expect(shownState(waiting, card('a', { who: 'BUDGET', code: 'BUDGET_STOP' }))).toBe('WAITING_YOU');
    expect(shownState(waiting, card('a', { who: 'OWNER', code: 'CHANNEL_PAUSED' }))).toBe('HELD');
    expect(shownState(waiting, card('a', { who: 'OWNER', code: 'HELD' }))).toBe('HELD');
    expect(shownState(waiting, card('a', { who: 'EPISODE', code: 'EPISODE_HOLD' }))).toBe('HELD');
    expect(shownState(waiting, card('a', { who: 'SCHEDULE', code: 'GOES_PUBLIC' }))).toBe('WAITING');
    for (const status of ['DONE', 'ACTIVE', 'BLOCKED', 'TODO'] as const) expect(shownState({ status }, card('a'))).toBe(status);
    // Every state the strip shows has its words in core's table.
    for (const s of ['DONE', 'ACTIVE', 'WAITING_YOU', 'WAITING', 'HELD', 'BLOCKED', 'TODO'] as const) expect(PROGRESS_WORDS.stepStates[s]).toBeTruthy();
  });
  it('links a reached step to its stage page', () => {
    const p = card('tulip');
    expect(stepHref(p, { step: 'NARRATE', status: 'WAITING' })).toBe('/projects/tulip/voice');
    expect(stepHref(p, { step: 'RESEARCH', status: 'DONE' })).toBe('/projects/tulip/research');
    expect(stepHref(p, { step: 'RENDER', status: 'TODO' })).toBeNull();
    expect(stepHref(p, { step: 'GATE_1', status: 'DONE' })).toBeNull();
    expect(stepHref(p, { step: 'PUBLISH', status: 'ACTIVE' })).toBeNull();
    // A page the project does not have yet (a film that never had a story stage) is not linked.
    expect(stepHref(p, { step: 'SCRIPT', status: 'DONE' }, (page) => page !== '/story')).toBeNull();
    expect(stepHref(p, { step: 'NARRATE', status: 'WAITING' }, (page) => page !== '/story')).toBe('/projects/tulip/voice');
  });
  it('reads an episode\'s nested count from its steps; a film has none', () => {
    expect(nestedCount(card('film'))).toBeNull();
    const steps = PRODUCTION_STEPS.map((step) => ({ step, phase: STEP_PHASE[step], status: 'TODO' as const, percent: 0, ...(step === 'SCRIPT' ? { count: { done: 2, total: 3, unit: 'stories' as const } } : {}) }));
    expect(nestedCount(card('ep', { steps, step: 'SCRIPT' }))).toEqual({ done: 2, total: 3, unit: 'stories' });
  });
});

describe('the card\'s one button', () => {
  it('opens the page and anchor where it is decided, and never posts', () => {
    expect(actionLink(card('a'))).toBeNull();
    expect(actionLink(card('a', { action: { key: 'REVIEW_VOICE', label: 'Review the narration', href: '/projects/a/voice', post: null } }))).toEqual({ label: 'Review the narration', to: '/projects/a/voice#narration-gate' });
    expect(actionLink(card('a', { action: { key: 'NUDGE', label: 'Nudge', href: '/projects/a', post: '/api/projects/x/autopilot/run' } }))).toEqual({ label: 'Nudge', to: '/projects/a#judge' });
    expect(actionLink(card('a', { action: { key: 'WATCH_VIDEO', label: 'Watch the video', href: '/inbox', post: null } }))).toEqual({ label: 'Watch the video', to: '/' });
    expect(actionLink(card('a', { action: { key: 'REVIEW_SCRIPT', label: 'Review the script', href: '/projects/a/script', post: null } }))).toEqual({ label: 'Review the script', to: '/projects/a/script' });
  });
  it('leaves the button off a card when it would only open the card\'s own page', () => {
    const watch = card('a', { who: 'WORKER', code: 'RUNNING', action: { key: 'WATCH', label: 'Watch', href: '/projects/a', post: null } });
    expect(actionLink(watch)).toEqual({ label: 'Watch', to: '/projects/a' });
    expect(cardAction(watch)).toBeNull();
    expect(cardAction(card('a', { action: { key: 'START', label: 'Start', href: '/projects/a', post: null } }))).toEqual({ label: 'Start', to: '/projects/a' });
    expect(cardAction(card('a', { who: 'NOBODY', code: 'PUBLISHED', action: { key: 'OPEN', label: 'Open', href: '/projects/a', post: null } }))).toBeNull();
    expect(cardAction(card('a', { action: { key: 'NUDGE', label: 'Nudge', href: '/projects/a', post: '/api/x' } }))).toEqual({ label: 'Nudge', to: '/projects/a#judge' });
  });
});

describe('one truth on the project page', () => {
  const voice = (to: string) => ({ action: { to } });
  const narrate = card('t', { step: 'NARRATE', who: 'OWNER', code: 'NO_NARRATION', action: { key: 'NARRATE', label: 'Narrate the script', href: '/projects/t/voice', post: null } });
  it('shows the next-step card when it opens the same step deeper than the strip does', () => {
    expect(showNextStep(voice('/projects/t/voice?tab=generate&scope=full'), narrate)).toBe(true);
    expect(showNextStep(voice('/projects/t/voice?run=3#takes'), narrate)).toBe(true);
  });
  it('hides it when it repeats the strip, names another step, or the Judge panel', () => {
    expect(showNextStep(voice('/projects/t/voice'), narrate)).toBe(false);
    expect(showNextStep(voice('/projects/t/storyboard#plan'), narrate)).toBe(false);
    expect(showNextStep(voice('/projects/t#judge'), card('t', { step: 'NARRATE', who: 'BUDGET', code: 'BUDGET_STOP' }))).toBe(false);
  });
  it("hides it when its button is the strip's action in another place (the same verb)", () => {
    const gate2 = card('t', { step: 'GATE_2', who: 'OWNER', code: 'GATE_2', action: { key: 'WATCH_VIDEO', label: 'Watch the video', href: '/inbox', post: null } });
    expect(showNextStep({ action: { to: '/projects/t/animation#render', label: 'Watch the animated video' } }, gate2)).toBe(false);
    expect(showNextStep({ action: { to: '/projects/t/voice#takes', label: 'Listen to the takes' } }, narrate)).toBe(true);
  });
  it('hides it while the machine has the film, or the channel is paused', () => {
    expect(showNextStep(voice('/projects/t/voice?x'), card('t', { step: 'NARRATE', who: 'WORKER', code: 'RUNNING' }))).toBe(false);
    expect(showNextStep(voice('/projects/t/voice?x'), card('t', { step: 'NARRATE', who: 'OWNER', code: 'CHANNEL_PAUSED' }))).toBe(false);
    expect(showNextStep(voice('/projects/t/voice?x'), card('t', { step: 'PUBLISH', who: 'FAILURE', code: 'UPLOAD_FAILED' }))).toBe(false);
    // A budget stop at the narration: the strip's "See the budget" answers it, not "Narrate the script".
    expect(showNextStep(voice('/projects/t/voice?tab=generate'), card('t', { step: 'NARRATE', who: 'BUDGET', code: 'BUDGET_STOP', action: { key: 'SEE_BUDGET', label: 'See the budget', href: '/projects/t', post: null } }))).toBe(false);
  });
  it('shows it as before when the strip could not load, and never when there is no next step', () => {
    expect(showNextStep(voice('/projects/t#judge'), undefined)).toBe(true);
    expect(showNextStep(null, narrate)).toBe(false);
  });
});

describe('a page whose code cannot load', () => {
  it('recognises a failed lazy import', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: http://x/assets/MoneyPage-abc.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });
  it('reloads once, then not again inside the window', () => {
    expect(shouldReloadForChunk(null, NOW)).toBe(true);
    expect(shouldReloadForChunk(String(NOW - 5_000), NOW)).toBe(false);
    expect(shouldReloadForChunk(String(NOW - CHUNK_RELOAD_WINDOW_MS - 1), NOW)).toBe(true);
    expect(shouldReloadForChunk('garbage', NOW)).toBe(true);
  });
});
