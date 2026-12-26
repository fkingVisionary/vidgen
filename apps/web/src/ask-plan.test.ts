import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EPISODE_STATUSES, type ChannelView, type EpisodeStatus } from '@docengine/core';
import { createElement, type FormEvent, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ASK_ARM_MS, ASK_WORDS, allPractice, armed, autonomyAsk, autonomySaved, autopilotAsk, judgeAsk, judgePractice, pressSave, publishAsk, raisesLevel, requesterWords, retryAsk, tookWords } from './ask-plan.ts';
import { setDisplayCurrency } from './format.ts';
import type { AskFirst } from './components/ask-first.tsx';
import { AutonomyChoice, AutonomySection } from './pages/ChannelPage.tsx';
import channelPageSource from './pages/ChannelPage.tsx?raw';

/** Every question drawn, with what its button and its "yes" do: the real one is drawn, and its props are kept. */
const drawn = vi.hoisted(() => [] as Parameters<typeof AskFirst>[0][]);
vi.mock('./components/ask-first.tsx', async (load) => {
  const real = await load<typeof import('./components/ask-first.tsx')>();
  const Kept: typeof AskFirst = (props) => {
    drawn.push(props);
    return createElement(real.AskFirst, props);
  };
  return { ...real, AskFirst: Kept };
});

describe('the question before a paid tap (KI-911)', () => {
  it('says what it does and that it spends money, in short plain sentences', () => {
    expect(ASK_WORDS.retry).toBe('Try this again? It can spend money. Work already paid for is reused, unless the studio was updated since.');
    expect(ASK_WORDS.judge).toBe('Ask the Judge? It costs about $0.15.');
    expect(ASK_WORDS.run('Run Research')).toBe('Run Research? It can spend money.');
  });

  it('names the Judge’s price only where it is paid: nothing on a practice run, "at most" where the page cannot tell', () => {
    expect(judgeAsk(false)).toBe('Ask the Judge? It costs about $0.15.');
    expect(judgeAsk(true)).toBe('Ask the Judge? This is a practice run, so it costs nothing.');
    expect(judgeAsk(true)).not.toContain('$');
    expect(judgeAsk(null)).toBe('Ask the Judge? It costs at most about $0.15.');
    expect(judgeAsk(undefined)).toBe(judgeAsk(null));
  });

  it('knows a practice run by the provider the Judge uses, and cannot tell before the list is read', () => {
    const real = [{ kind: 'AI', mock: false }, { kind: 'VOICE', mock: true }];
    const practice = [{ kind: 'AI', mock: true }, { kind: 'VOICE', mock: false }];
    expect(judgePractice(real)).toBe(false);
    expect(judgePractice(practice)).toBe(true);
    expect(judgePractice(undefined)).toBeNull();
    expect(judgePractice(null)).toBeNull();
    expect(judgePractice([{ kind: 'VOICE', mock: true }])).toBeNull();
    // A step the studio starts on its own is free only where everything is a stand-in.
    expect(allPractice(practice)).toBe(false);
    expect(allPractice([{ kind: 'AI', mock: true }, { kind: 'VOICE', mock: true }])).toBe(true);
    expect(allPractice([])).toBe(false);
    expect(allPractice(undefined)).toBe(false);
  });

  it('asks before the studio’s own checker is sent to look: what it does and what it can cost, with no code names', () => {
    expect(autopilotAsk(false)).toBe(ASK_WORDS.autopilot);
    expect(autopilotAsk(false)).toMatch(/^Run the autopilot now\? /);
    // The same price the Judge's own button names, and that a step it starts is not covered by it.
    expect(autopilotAsk(false)).toContain('A look costs about $0.15. A step it starts can cost more.');
    expect(autopilotAsk(true)).toContain('This is a practice run, so it costs nothing.');
    expect(autopilotAsk(true)).not.toMatch(/\$|cost more/);
    for (const words of [ASK_WORDS.autopilot, ASK_WORDS.autopilotPractice, ASK_WORDS.judgePractice, ASK_WORDS.judgeAtMost]) expect(words).not.toMatch(/\b(L[0-2]|Gate [12]|MOCK|mock|escalat|AUTOPILOT_ENABLED)\b/);
  });

  it('does not take a tap on "Yes" in the first moment after the question opens (the second tap of a double tap)', () => {
    expect(ASK_ARM_MS).toBe(350);
    expect(armed(1_000, 1_000)).toBe(false);
    expect(armed(1_000, 1_349)).toBe(false);
    expect(armed(1_000, 1_350)).toBe(true);
    expect(armed(1_000, 5_000)).toBe(true);
    // Not open: never taken.
    expect(armed(null, 5_000)).toBe(false);
  });

  it('asks before a failed job is run again with the question and the price Home’s card for that job shows, and makes up no figure', () => {
    const subject = { type: 'PRODUCTION' as const, id: 'p1', title: 'Tulip Mania', href: '/projects/tulip-mania' };
    const open = { key: 'OPEN' as const, label: 'Open', href: '/projects/tulip-mania', post: null, priceUsd: null, confirm: null, note: null };
    const confirm = 'Retry: Animating the video. It may spend about $15.00, an estimate from this step’s usual cost. This video has spent $41.20 of its $120.00 cap.';
    const retry = { key: 'RETRY' as const, label: 'Try again', href: '/projects/tulip-mania/animation', post: '/api/jobs/job-7/retry', priceUsd: 15, confirm, note: null };
    const cards = [
      { subject, actions: [open] },
      { subject, actions: [retry, open], mock: false },
    ];
    // The card that makes this very call: its question, and the price line under its button.
    expect(retryAsk('job-7', cards)).toEqual({ question: confirm, price: 'May spend about $15.00 (an estimate)' });
    // Another job, no queue read yet, or a card that only links (the retry would pass the cap): no figure, only that it can spend.
    for (const none of [retryAsk('job-8', cards), retryAsk('job-7', undefined), retryAsk('job-7', null), retryAsk('job-7', []), retryAsk('job-7', [{ subject, actions: [{ ...retry, post: null, priceUsd: null, confirm: null }] }])]) {
      expect(none).toEqual({ question: ASK_WORDS.retry, price: null });
      expect(none.question).not.toContain('$');
    }
    // A retry that costs nothing has no price line, and still its question.
    expect(retryAsk('job-7', [{ subject, actions: [{ ...retry, priceUsd: 0 }] }])).toEqual({ question: confirm, price: null });
  });

  it('asks before a stopped recording is tried again with what is still to be made, and what it costs (KI-993)', () => {
    const subject = { type: 'PRODUCTION' as const, id: 'p1', title: 'Tulip Mania', href: '/projects/tulip-mania' };
    const confirm = 'Retry: Recording the voice. It may spend about $2.00, an estimate from this step’s usual cost.';
    const [href, post] = ['/projects/tulip-mania/voice', '/api/jobs/job-7/retry'];
    const retry = { key: 'RETRY' as const, label: 'Try again', href, post, priceUsd: 2, confirm, note: null };
    const card = { subject, actions: [retry] };
    type Recording = NonNullable<Parameters<typeof retryAsk>[2]>[number];
    const said = (over: Partial<Recording> = {}, cards = [card]) =>
      retryAsk('job-7', cards, [
        { jobId: 'job-1', parts: 9, aboutUsd: 9, mock: false },
        { jobId: 'job-7', parts: 3, aboutUsd: 0.46, mock: false, ...over },
      ]);
    const three = {
      question:
        'Try this again? It records the 3 parts still to be made, for about $0.46. ' +
        'Parts already recorded are kept and not paid for again.',
      price: 'About $0.46',
    };
    expect(said()).toEqual(three);
    // An episode's story has no card on Home: the figure is the same.
    expect(said({}, [])).toEqual(three);
    const one = said({ parts: 1, aboutUsd: 0.1 }).question;
    expect(one).toContain('the 1 part still to be made, for about $0.10.');
    // Nothing to buy, or a practice run: no figure at all.
    expect(said({ parts: 0, aboutUsd: 0 })).toEqual({
      question:
        'Try this again? It records nothing new, so it costs nothing. A part the voice refused for its own words has to ' +
        'be put right on the Voice page first.',
      price: null,
    });
    expect(said({ mock: true, aboutUsd: 0 })).toEqual({
      question: 'Try this again? This is a practice run, so it costs nothing.',
      price: null,
    });
    // Not known for this job: what is said today, from the card or without one.
    expect(retryAsk('job-7', [card], [])).toEqual({ question: confirm, price: 'May spend about $2.00 (an estimate)' });
    expect(retryAsk('job-7', [], undefined)).toEqual({ question: ASK_WORDS.retry, price: null });
    setDisplayCurrency({ currency: 'AUD', rate: 1.5 });
    expect(said().price).toBe('About $0.46 (about A$0.69)');
    setDisplayCurrency(null);
  });

  it('asks before a film is packaged: what is made, that it can spend money, and that packaging again replaces what is shown', () => {
    expect(ASK_WORDS.packageFirst).toBe('Package this video? Titles, a description and thumbnails are made for it. It can spend money.');
    expect(ASK_WORDS.packageAgain).toBe('Package this video again? New titles, a new description and new thumbnails are made, and they replace the ones shown here. It can spend money.');
    // No figure is at hand on the card, so none is named.
    for (const words of [ASK_WORDS.packageFirst, ASK_WORDS.packageAgain]) expect(words).not.toContain('$');
  });

  it('asks before a film is published: that it goes to YouTube, and how visible it will be', () => {
    expect(publishAsk('public', null)).toBe('Publish this video to YouTube as Public? Anyone can find and watch it as soon as the upload ends.');
    expect(publishAsk('unlisted', null)).toBe('Publish this video to YouTube as Unlisted? Only people with the link can watch it.');
    expect(publishAsk('private', null)).toBe('Publish this video to YouTube as Private? Only you can see it.');
    // With a time to go public the upload is private until then, whatever privacy is chosen: the question says that.
    for (const privacy of ['public', 'unlisted', 'private'] as const) expect(publishAsk(privacy, '25 Dec 2026, 09:00')).toBe('Approve this video and schedule it on YouTube? It goes up as Private and turns Public on 25 Dec 2026, 09:00.');
    for (const words of [publishAsk('public', null), publishAsk('unlisted', null), publishAsk('private', null), publishAsk('public', 'tomorrow')]) expect(words).toContain('YouTube');
  });

  it('says how long a job ran as the Making board says a span of time, never seconds with a decimal', () => {
    const from = '2026-12-24T08:00:00.000Z';
    expect(tookWords(from, '2026-12-24T08:23:00.000Z')).toBe('23 min');
    expect(tookWords(from, '2026-12-24T08:00:45.900Z')).toBe('45 s');
    expect(tookWords(from, '2026-12-24T09:05:00.000Z')).toBe('1 h 5 min');
    expect(tookWords(from, '2026-12-24T08:00:00.412Z')).toBe('under 1 s');
    expect(tookWords(from, null)).toBe('—');
    expect(tookWords(null, from)).toBe('—');
    expect(tookWords(from, 'not a time')).toBe('—');
    expect(tookWords(from, '2026-12-24T08:23:00.000Z')).not.toMatch(/\d\.\d/);
  });

  it('calls the studio’s own machinery "the system", the owner "you", and another person by name', () => {
    expect(requesterWords('autopilot')).toBe('the system');
    expect(requesterWords('Director')).toBe('the system');
    expect(requesterWords('dana@example.com')).toBe('dana@example.com');
    expect(requesterWords(null)).toBeNull();
    expect(requesterWords(' ')).toBeNull();
    // The owner's own taps reach the server as "dashboard": "asked for by you", never "by dashboard".
    expect(requesterWords('dashboard')).toBe('you');
    expect(requesterWords(' Dashboard ')).toBe('you');
    expect(`by ${requesterWords('dashboard')}`).toBe('by you');
  });
});

describe('the question before a channel’s level is raised (KI-975)', () => {
  afterEach(() => {
    setDisplayCurrency(null);
    vi.unstubAllGlobals();
  });
  type Ask = Parameters<typeof autonomyAsk>[0];
  /** The pilot as it stands: story 1 made (about $79), three stories to come, a budget of $250 and nothing else open. */
  const cost = { spentUsd: 79, capUsd: 250, expectedTotalUsd: 184.4 };
  const status: EpisodeStatus = 'PRODUCING';
  const ask = (over: Partial<Ask> = {}) =>
    autonomyAsk({
      name: 'Say What?',
      from: 'L0',
      to: 'L1',
      autonomy: { autopilotOn: true, wouldMove: 5, films: 0 },
      episodes: [{ status, cost }],
      ...over,
    });

  it('says what goes on by itself, about what it still costs, where it stops and what stays the owner’s', () => {
    expect(ask()).toBe(
      'Set Say What? to Two gates? The studio then makes this episode’s stories on its own, without asking at each ' +
        'step. Expected still to spend: about $105, never more than the episode’s budget of $250, of which about $79 ' +
        'is spent. You still approve the finished video.',
    );
    setDisplayCurrency({ currency: 'AUD', rate: 1.5 });
    expect(ask()).toContain('about $105 (about A$158), never more than the episode’s budget of $250');
  });

  it('counts the channel’s other open videos, and never an episode’s own stories as videos', () => {
    expect(ask()).not.toContain('other open video');
    const films = (n: number) => ask({ autonomy: { autopilotOn: true, wouldMove: 5 + n, films: n } });
    expect(films(1)).toMatch(/ 1 other open video of this channel also moves on, within its own budget\.$/);
    expect(films(3)).toMatch(/ 3 other open videos of this channel also move on, each within its own budget\.$/);
  });

  it('makes up no figure: unknown, it is what is left of the budget', () => {
    const money = (over: Partial<typeof cost> | { capUsd: null } | { expectedTotalUsd: null }) =>
      ask({ episodes: [{ status, cost: { ...cost, ...over } }] });
    expect(money({ expectedTotalUsd: null })).toContain(
      ' It can spend up to what is left of the episode’s budget of $250, of which about $79 is spent. ',
    );
    expect(money({ expectedTotalUsd: null, capUsd: null } as never)).toContain(
      ' It can spend up to what is left of the budget. ',
    );
    // An estimate the spend has passed says nothing about what is still to come.
    expect(money({ expectedTotalUsd: 60 })).toContain(' It can spend up to what is left of ');
    expect(money({ capUsd: null })).toContain('about $105, never more than the episode’s budget. ');
    // The list could not be read at all.
    for (const episodes of [null, undefined]) {
      expect(ask({ episodes })).toBe(
        'Set Say What? to Two gates? The studio then makes every open video of this channel on its own, without ' +
          'asking at each step. It can spend up to what is left of each one’s budget. You still approve each ' +
          'finished video.',
      );
    }
  });

  it('never says "never more than" of a budget the estimate passes: the episode stops there and asks', () => {
    const tight = ask({ episodes: [{ status, cost: { ...cost, capUsd: 120 } }] });
    expect(tight).toContain(
      'Expected still to spend: about $105. That is more than is left of the episode’s budget of $120, of which ' +
        'about $79 is spent: it stops there and asks you.',
    );
    expect(tight).not.toContain('never more');
    expect(ask({ episodes: [{ status, cost: { ...cost, capUsd: 79 } }] })).toContain(
      'It has reached the episode’s budget of $79, so it stops and asks you before it spends more.',
    );
  });

  it('two open episodes: both named, their estimates together, each with its own budget', () => {
    const second = { status, cost: { spentUsd: 0.4, capUsd: 90, expectedTotalUsd: 80.4 } };
    expect(ask({ episodes: [{ status, cost }, second] })).toBe(
      'Set Say What? to Two gates? The studio then makes the stories of 2 open episodes on its own, without asking ' +
        'at each step. Expected still to spend: about $185 in all. Each episode stops and asks you at its own ' +
        'budget. You still approve each finished video.',
    );
    expect(ask({ episodes: [{ status, cost }, { status, cost: { ...cost, expectedTotalUsd: null } }] })).toContain(
      'They can spend up to what is left of their budgets.',
    );
  });

  it('counts only the episodes whose stories are being made: not a new one, nor one that is finished', () => {
    // A new episode costs about $150 in all, and none of it is spent by raising the level: it waits for its Start.
    const idea = (at: EpisodeStatus) => ({ status: at, cost: { spentUsd: 0.4, capUsd: 90, expectedTotalUsd: 150 } });
    const on = (wouldMove: number, films = 0) => ({ autopilotOn: true, wouldMove, films });
    for (const at of ['PITCHING', 'PITCHED'] as const) {
      const both = ask({ episodes: [{ status, cost }, idea(at)], autonomy: on(6) })!;
      expect(both).toContain('makes the stories of the episode you started on its own');
      expect(both).toContain('Expected still to spend: about $105, never more than');
      expect(both).toMatch(/ A new episode still waits for your Start\.$/);
      expect(both).not.toContain('open episodes');
      // Only new ones: nothing starts, and no money is named.
      const alone = ask({ episodes: [idea(at)], autonomy: on(1) });
      expect(alone).toBe(
        'Set Say What? to Two gates? Nothing starts now. A new episode still waits for your Start. The videos you ' +
          'start here later are made without asking you at each step. You still approve the idea and the finished ' +
          'video.',
      );
    }
    const two = ask({ episodes: [idea('PITCHED'), idea('PITCHING')], autonomy: on(3, 1) });
    expect(two).toMatch(/makes this channel’s open video on its own.* 2 new episodes still wait for your Start\.$/);
    // Every story made: being put together, checked, waiting for the owner's yes, or approved.
    for (const at of ['ASSEMBLING', 'QA', 'AWAITING_APPROVAL', 'APPROVED'] as const) {
      const made = ask({ episodes: [{ status: at, cost }], autonomy: on(5) });
      expect(made, at).toContain('No story of this channel is being made, so nothing starts now.');
      expect(made, at).not.toMatch(/\$|Expected/);
    }
    // Each status is one or the other: none is left to chance.
    const starts = EPISODE_STATUSES.filter((at) => /\$105/.test(ask({ episodes: [{ status: at, cost }] })!));
    expect(starts).toEqual(['COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING', 'PRODUCING']);
  });

  it('without an open episode: the channel’s open films, or that nothing starts', () => {
    expect(ask({ episodes: [], autonomy: { autopilotOn: true, wouldMove: 1, films: 1 } })).toBe(
      'Set Say What? to Two gates? The studio then makes this channel’s open video on its own, without asking at ' +
        'each step. It can spend up to what is left of its budget. You still approve the finished video.',
    );
    expect(ask({ episodes: [], autonomy: { autopilotOn: true, wouldMove: 4, films: 4 } })).toContain(
      'makes every open video of this channel on its own',
    );
    const none = ask({ episodes: [], autonomy: { autopilotOn: true, wouldMove: 0, films: 0 } });
    expect(none).toContain('No video of this channel is open, so nothing starts now.');
    expect(none).not.toContain('$');
  });

  it('autopilot off: nothing starts, and no money is named; not known: worded as if it is on', () => {
    const off = ask({ autonomy: { autopilotOn: false, wouldMove: 5, films: 0 } });
    expect(off).toContain('Nothing starts now: the studio’s autopilot is switched off, so every step still waits');
    expect(off).not.toMatch(/\$|makes/);
    for (const autonomy of [null, undefined]) {
      expect(ask({ autonomy })).toContain('The studio then makes this episode’s stories on its own');
      expect(ask({ autonomy })).toMatch(/Any other open video of this channel also moves on\.$/);
    }
  });

  it('is asked only before a raise: lowering the level, or the same level, is saved at once', () => {
    expect(raisesLevel('L0', 'L1')).toBe(true);
    expect(raisesLevel('L1', 'L0')).toBe(false);
    expect(ask({ from: 'L1', to: 'L0' })).toBeNull();
    expect(ask({ from: 'L1', to: 'L1' })).toBeNull();
  });

  it('says afterwards how many projects are looked at, as that and not as moved, with no code name', () => {
    const on = { autopilotOn: true, wouldMove: 5, films: 0 };
    // A finished story is among them, and one that waits its turn: nothing is started on those.
    expect(autonomySaved({ level: 'L1', checked: 5, autonomy: on })).toBe(
      'Saved: Two gates. The studio now looks after this channel’s open videos by itself. It checks 5 open projects ' +
        'now (an episode counts as its stories and its presenter’s part) and starts only what is next.',
    );
    expect(autonomySaved({ level: 'L1', checked: 1, autonomy: { ...on, films: 1 } })).toBe(
      'Saved: Two gates. The studio now looks after this channel’s open videos by itself. It checks 1 open project ' +
        'now and starts only what is next.',
    );
    expect(autonomySaved({ level: 'L1', checked: 0, autonomy: on })).toMatch(/nothing starts now\.$/);
    expect(autonomySaved({ level: 'L1', checked: 5, autonomy: { ...on, autopilotOn: false } })).toBe(
      'Saved: Two gates. Nothing starts: the studio’s autopilot is switched off.',
    );
    expect(autonomySaved({ level: 'L0', checked: 5, autonomy: on })).toBe(
      'Saved: Manual. Nothing new starts by itself; what is already running finishes.',
    );
    for (const said of [ask(), ask({ autonomy: null }), autonomySaved({ level: 'L1', checked: 5, autonomy: on })]) {
      expect(said).not.toMatch(/\bL[0-2]\b|AUTOPILOT_ENABLED|EPISODE_/);
    }
  });

  it('a raise asks and saves nothing yet; anything else saves at once; a button that is off does neither', () => {
    const pressed = (off: boolean, question: string | null) => {
      const did: string[] = [];
      pressSave({ off, question, ask: () => did.push('asked'), save: () => did.push('saved') });
      return did;
    };
    expect(pressed(false, ask())).toEqual(['asked']);
    expect(pressed(false, ask({ from: 'L1', to: 'L0' }))).toEqual(['saved']);
    expect(pressed(true, ask())).toEqual([]);
    expect(pressed(true, null)).toEqual([]);
  });

  /** The section drawn with `chosen` in its list, then its Save pressed: what was asked, and what was sent. */
  async function pressed(from: 'L0' | 'L1', chosen: 'L0' | 'L1') {
    const sent: string[] = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') sent.push(`${url} ${String(init.body)}`);
      return Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }));
    });
    const client = new QueryClient();
    client.setQueryData(['health'], { episodes: true });
    client.setQueryData(['episodes', 'open'], [
      { status, cost, channel: { id: 'c1' } },
      { status, cost, channel: { id: 'another' } },
    ]);
    const autonomy = { autopilotOn: true, wouldMove: 5, films: 0 };
    const channel = { id: 'c1', name: 'Say What?', autonomyLevel: from, autonomy } as unknown as ChannelView;
    const props = { channelRef: 'say-what', channel, chosen, onChoose: () => undefined };
    drawn.length = 0;
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AutonomyChoice, props)));
    const box = drawn.at(-1)!;
    const asked: string[] = [];
    const form = box.children(() => asked.push(box.question)) as ReactElement<{ onSubmit: (e: FormEvent) => void }>;
    form.props.onSubmit({ preventDefault: () => undefined } as FormEvent);
    await new Promise((done) => setTimeout(done, 0));
    const before = [...sent];
    if (asked.length) box.onYes();
    await new Promise((done) => setTimeout(done, 0));
    return { asked, before, sent };
  }

  it('on the page: Save with a higher level sends nothing until "yes"; with a lower one it sends at once', async () => {
    const raised = await pressed('L0', 'L1');
    // This channel's one episode, not another channel's too.
    expect(raised.asked).toEqual([ask()]);
    expect(raised.before).toEqual([]);
    expect(raised.sent).toEqual(['/api/channels/say-what/autonomy {"level":"L1"}']);
    const lowered = await pressed('L1', 'L0');
    expect(lowered.asked).toEqual([]);
    expect(lowered.sent).toEqual(['/api/channels/say-what/autonomy {"level":"L0"}']);
    expect(await pressed('L1', 'L1')).toEqual({ asked: [], before: [], sent: [] });
  });

  it('reads the money from the open episodes, never from the readiness of one (that read can start paid work)', async () => {
    // What the section reads, asked for real with a stand-in for the network: every address its queries would call.
    const client = new QueryClient();
    const channel = { id: 'c1', slug: 'say-what', name: 'Say What?', autonomyLevel: 'L0' } as unknown as ChannelView;
    const html = renderToStaticMarkup(
      createElement(QueryClientProvider, { client }, createElement(AutonomySection, { channelRef: 'say-what', channel })),
    );
    expect(html).toMatch(/<button type="submit"[^>]*min-h-11[^>]*disabled=""[^>]*>Save<\/button>/);
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(String(url));
      return Promise.reject(new Error('no network in a test'));
    });
    for (const query of client.getQueryCache().getAll()) {
      await Promise.resolve((query.options.queryFn as () => unknown)()).catch(() => undefined);
    }
    expect(asked.some((url) => url.endsWith('/api/episodes?open=true'))).toBe(true);
    expect(asked.filter((url) => url.includes('readiness'))).toEqual([]);
    // Nor anywhere else on the channel's page.
    expect(channelPageSource).not.toMatch(/\.readiness\s*\(/);
  });
});
