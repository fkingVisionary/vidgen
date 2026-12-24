import { describe, expect, it } from 'vitest';
import { ASK_ARM_MS, ASK_WORDS, allPractice, armed, autopilotAsk, judgeAsk, judgePractice, publishAsk, requesterWords, retryAsk, tookWords } from './ask-plan.ts';

describe('the question before a paid tap (KI-911)', () => {
  it('says what it does and that it spends money, in short plain sentences', () => {
    expect(ASK_WORDS.retry).toBe('Try this again? It can spend money. Work already paid for is reused.');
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
