import { PROGRESS_ACTIONS, PROGRESS_ACTION_ANCHORS, type AttentionCard, type ProductionProgress } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { actionWords, badgeCount, badgeWords, callFailedWords, cardOffer, costWords, emptyQueue, groupCards, homePlace, linesByDay, listNotes, waitedWords, whoWords } from './attention-plan.ts';
import { actionLink } from './making-plan.ts';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

function card(id: string, over: Partial<AttentionCard> = {}): AttentionCard {
  return {
    id,
    kind: 'STAGE_GATE',
    group: 'DECISION',
    subject: { type: 'PRODUCTION', id, title: id, href: `/projects/${id}` },
    production: { kind: 'FILM', id, slug: id, title: id, href: `/projects/${id}` },
    channel: null,
    label: 'Your call',
    sentence: 'Your call: the script',
    detail: null,
    since: minutesAgo(10),
    code: 'GATE_SCRIPT',
    actions: [{ key: 'REVIEW_SCRIPT', label: 'Review the script', href: `/projects/${id}/script`, post: null, priceUsd: null }],
    mock: false,
    ...over,
  };
}

describe('the queue', () => {
  it('groups the cards under their headings, most urgent first, the oldest first inside each', () => {
    const groups = groupCards([
      card('gate-new', { since: minutesAgo(5) }),
      card('failed', { kind: 'JOB_FAILED', group: 'FAILED', since: minutesAgo(1) }),
      card('gate-old', { since: minutesAgo(500) }),
      card('budget', { kind: 'COST_OVERRUN', group: 'STOPPED' }),
    ]);
    expect(groups.map((g) => [g.title, g.cards.map((c) => c.id)])).toEqual([
      ['Failed', ['failed']],
      ['Stopped', ['budget']],
      ['Your decisions', ['gate-old', 'gate-new']],
    ]);
    expect(groupCards([])).toEqual([]);
  });

  it('says how long a card has waited, in the board\'s words', () => {
    expect(waitedWords(minutesAgo(0.5), NOW)).toBe('for 30 s');
    expect(waitedWords(minutesAgo(192), NOW)).toBe('for 3 h 12 min');
    expect(waitedWords(minutesAgo(60 * 52), NOW)).toBe('for 2 d 4 h');
    expect(waitedWords(null, NOW)).toBeNull();
    // A clock a little ahead of the browser's reads as no time at all, not a negative one.
    expect(waitedWords(new Date(NOW + 20_000).toISOString(), NOW)).toBe('for 0 s');
  });

  it('offers a link for almost every card, and the retry as a call asked once, with its price and the film beside it', () => {
    expect(cardOffer(card('a'))).toEqual({ mode: 'link', link: { label: 'Review the script', to: '/projects/a/script' }, note: null });
    const confirm = "Retry: Research. It may spend about $4.50, an estimate from this step's usual cost. This video has spent $0.00 of its $15.00 cap.";
    const actions: AttentionCard['actions'] = [
      { key: 'RETRY', label: 'Retry', href: '/projects/b', post: '/api/jobs/j1/retry', priceUsd: 4.5, confirm, note: null },
      { key: 'OPEN', label: 'Open', href: '/projects/b', post: null, priceUsd: null, confirm: null, note: null },
    ];
    const retry = card('b', { kind: 'JOB_FAILED', group: 'FAILED', actions });
    expect(cardOffer(retry)).toEqual({ mode: 'call', label: 'Retry', post: '/api/jobs/j1/retry', price: 'May spend about $4.50 (an estimate)', confirm, also: { label: 'Open', to: '/projects/b' } });
    // A mock film's price says what a real run would cost.
    expect(cardOffer({ ...retry, mock: true })).toMatchObject({ mode: 'call', price: 'Mock film: a real run would cost about $4.50' });
    // An answer with no question still asks, with the button and its price.
    expect(cardOffer(card('b', { actions: [{ ...actions[0]!, confirm: undefined }] }))).toMatchObject({ mode: 'call', confirm: 'Retry. May spend about $4.50 (an estimate)' });
    // Past the cap: the film, and the sentence why.
    const held = card('d', { actions: [{ key: 'OPEN', label: 'Open', href: '/projects/d', post: null, priceUsd: null, confirm: null, note: 'Not retried from here: this video has spent $30.00, over its $15.00 cap. Open it to decide.' }] });
    expect(cardOffer(held)).toEqual({ mode: 'link', link: { label: 'Open', to: '/projects/d' }, note: 'Not retried from here: this video has spent $30.00, over its $15.00 cap. Open it to decide.' });
    // No action at all: the subject's own page.
    expect(cardOffer(card('c', { actions: [] }))).toEqual({ mode: 'link', link: { label: 'Open', to: '/projects/c' }, note: null });
  });

  it('gives each button its context for a screen reader, and says a refused call plainly', () => {
    expect(actionWords('Open', card('The Bank of Amsterdam'))).toBe('Open: The Bank of Amsterdam');
    expect(callFailedWords('A RESEARCH job is already queued or running (01a24350-91c9-7046-b5c8-5ab1615c5afe)')).toBe('It is being retried already; the card goes once its run starts.');
    expect(callFailedWords('Project failed in SCRIPT_DRAFT; this job 01a24350-91c9-7046-b5c8-5ab1615c5afe cannot recover it')).toBe('That did not work: Project failed in SCRIPT_DRAFT; this cannot recover it');
    expect(callFailedWords('This attempt is out of date: the same step was tried again since and failed again. Reload the page to retry its newest attempt.')).toBe(
      'That did not work: This attempt is out of date: the same step was tried again since and failed again. Reload the page to retry its newest attempt.',
    );
  });

  it("shows a list's note only when a card opens that list", () => {
    expect(listNotes([])).toEqual({ ideas: false, videos: false });
    expect(listNotes([card('i', { actions: [{ key: 'DECIDE_IDEA', label: 'Decide', href: '/#idea-1', post: null, priceUsd: null }] })])).toEqual({ ideas: true, videos: false });
    expect(listNotes([card('v', { actions: [{ key: 'APPROVE_AGAIN', label: 'Open the video', href: '/#video-1', post: null, priceUsd: null }] })])).toEqual({ ideas: false, videos: true });
  });

  it('knows a link to a place on Home', () => {
    expect(homePlace('/#idea-0193')).toBe('idea-0193');
    expect(homePlace('/projects/a/voice#narration-gate')).toBeNull();
  });

  it('says the empty queue in one plain sentence', () => {
    expect(emptyQueue({ running: 3 })).toEqual({ text: 'Nothing needs you. 3 productions are running.', episodes: [] });
    expect(emptyQueue({ running: 1 }).text).toBe('Nothing needs you. 1 production is running.');
    expect(emptyQueue({ running: 0 }).text).toBe('Nothing needs you. Nothing is running.');
    // KI-976: an episode whose own page lists something is named in that page's sentence, with the way to it; then
    // nothing says that nothing needs the owner.
    const line = { id: 'e1', title: 'Tiny causes', href: '/episodes/e1', sentence: 'Say What? is paused: this episode goes on when you resume it.' };
    const empty = emptyQueue({ running: 1, episodes: [line] });
    expect(empty).toEqual({ text: '1 production is running.', episodes: [{ id: 'e1', text: `“Tiny causes”: ${line.sentence}`, link: { label: 'Open the episode', to: '/episodes/e1' } }] });
    expect(JSON.stringify(empty)).not.toContain('Nothing needs you');
  });

  it('badges the number of cards', () => {
    expect(badgeCount({ cards: [card('a'), card('b')], attention: { count: 2, productions: 2, running: 0, serverNow: minutesAgo(0) } })).toBe(2);
    expect(badgeCount({ cards: [card('a')] })).toBe(1);
    expect(badgeCount(undefined)).toBe(0);
    expect([badgeWords(1), badgeWords(10)]).toEqual(['1 thing needs you', '10 things need you']);
  });

  it("lands a card's button where the board's button lands (the same anchors, from core)", () => {
    for (const key of PROGRESS_ACTIONS) {
      const p = { waitingOn: { action: { key, label: 'x', href: '/projects/a/voice', post: null } } } as unknown as Pick<ProductionProgress, 'waitingOn'>;
      const anchor = PROGRESS_ACTION_ANCHORS[key];
      expect(actionLink(p)!.to, key).toBe(anchor ? `/projects/a/voice#${anchor}` : '/projects/a/voice');
    }
  });
});

describe('the activity feed', () => {
  const line = (id: string, at: string) => ({ id, at, kind: 'STATUS' as const, channel: null, production: null, who: 'OWNER' as const, what: 'x', costUsd: null, mock: false });

  it('groups the lines by day, keeping the newest first', () => {
    const days = linesByDay([line('a', '2026-12-04T10:00:00'), line('b', '2026-12-04T08:00:00'), line('c', '2026-12-03T22:00:00')], 'en-GB');
    expect(days.map((d) => d.lines.map((l) => l.id))).toEqual([['a', 'b'], ['c']]);
    expect(days[0]!.title).toMatch(/4 December 2026/);
  });

  it('says who and what it cost', () => {
    expect(whoWords({ who: 'AUTOPILOT' })).toBe('The Autopilot');
    expect(costWords(0.15)).toBe('$0.15');
    expect(costWords(0.001)).toBe('<$0.01');
    expect(costWords(0)).toBe('$0.00');
    expect(costWords(null)).toBeNull();
  });
});
