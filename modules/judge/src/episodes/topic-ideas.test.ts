import { SAY_WHAT_ERA, SAY_WHAT_PROFILE } from '@docengine/channel';
import { ChannelProfile, EraPolicy, HISTORY_ECONOMICS_PROFILE, eraSpread } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  ERA_TOPIC_FORMATS,
  MODERN_TOPIC_FORMATS,
  EraTopicIdeasOutput,
  MOCK_ERA_TOPIC_IDEAS,
  MOCK_TOPIC_IDEAS,
  REFILL_BELOW,
  REFILL_PAUSE_MS,
  MAKING_STALE_MS,
  TOPIC_FORMATS,
  TOPIC_IDEAS_ASKED,
  TOPIC_IDEAS_ERA_TASK,
  TOPIC_IDEAS_MOCK_FIXTURES,
  TOPIC_IDEAS_SYSTEM,
  TOPIC_IDEAS_TASK,
  TOPIC_NEVER,
  TopicIdeasOutput,
  isMaking,
  isUsedTopic,
  lastFailed,
  refillDue,
  topicIdeasEraSystem,
  topicIdeasPrompt,
  topicKey,
  unusedTopics,
} from './topic-ideas.ts';

/** Say What? now: with its era policy (ERA-1, SW-036). */
const SAY_WHAT_NOW = ChannelProfile.parse(SAY_WHAT_PROFILE);
/** Say What? as it was before its era policy: how any channel without one is asked, word for word as before. */
const SAY_WHAT = (() => {
  const { era: _era, ...commissioning } = SAY_WHAT_NOW.editorial.commissioning;
  return { ...SAY_WHAT_NOW, editorial: { ...SAY_WHAT_NOW.editorial, commissioning } };
})();
const fifteen = Array.from({ length: 15 }, (_, i) => `Topic ${'abcdefghijklmno'[i]} about strange things`);

describe('the answer schema: topics only, each a few words', () => {
  it('takes fifteen topics, trimmed', () => {
    expect(TopicIdeasOutput.parse({ topics: [`  ${fifteen[0]} `, ...fifteen.slice(1)] }).topics[0]).toBe(fifteen[0]);
  });

  it('refuses a topic over 48 characters, one with a digit, one of fewer than 3, an answer of fewer than 5, and anything but topics', () => {
    const bad = (topics: string[], extra: object = {}) => TopicIdeasOutput.safeParse({ topics, ...extra }).success;
    expect(bad([...fifteen.slice(1), 'x'.repeat(49)])).toBe(false);
    expect(bad([...fifteen.slice(1), 'x'.repeat(48)])).toBe(true);
    expect(bad([...fifteen.slice(1), 'The 10 worst fixes'])).toBe(false);
    expect(bad([...fifteen.slice(1), 'Disasters of 1919'])).toBe(false);
    expect(bad([...fifteen.slice(1), 'ab'])).toBe(false);
    expect(bad(fifteen.slice(0, 4))).toBe(false);
    expect(bad(fifteen, { examples: [] })).toBe(false);
    expect(TopicIdeasOutput.safeParse({ topics: fifteen.map((t) => ({ topic: t, examples: ['Hanoi, 1902'] })) }).success).toBe(false);
  });

  it('the MOCK answer is fifteen placeholders labelled MOCK that the schema takes, registered for the task', () => {
    expect(TopicIdeasOutput.parse(MOCK_TOPIC_IDEAS).topics).toHaveLength(TOPIC_IDEAS_ASKED);
    expect(MOCK_TOPIC_IDEAS.topics.every((t) => t.startsWith('MOCK '))).toBe(true);
    expect(new Set(MOCK_TOPIC_IDEAS.topics.map(topicKey)).size).toBe(TOPIC_IDEAS_ASKED);
    expect(TOPIC_IDEAS_MOCK_FIXTURES[TOPIC_IDEAS_TASK]).toBe(MOCK_TOPIC_IDEAS);
  });
});

describe('used topics are left out', () => {
  const used = ['Fixes that made things worse', 'When money went mad'];

  it('the same words, whatever the case or punctuation, and a close repeat count as used', () => {
    expect(isUsedTopic('fixes that made things WORSE!', used)).toBe(true);
    expect(isUsedTopic('Fixes that made things even worse', used)).toBe(true);
    expect(isUsedTopic('When money went completely mad', used)).toBe(true);
    expect(isUsedTopic('Hoaxes that fooled the world', used)).toBe(false);
    expect(isUsedTopic('Lost ships found long after', used)).toBe(false);
  });

  it('unusedTopics keeps the order, drops the used and the repeated, and keeps each once', () => {
    expect(unusedTopics(['Hoaxes that fooled the world', 'Fixes that made things worse', 'Lost ships found long after', 'hoaxes that fooled the world.', 'When money went mad'], used)).toEqual([
      'Hoaxes that fooled the world',
      'Lost ships found long after',
    ]);
    expect(unusedTopics([], used)).toEqual([]);
    expect(unusedTopics(['Hoaxes that fooled the world'], [])).toEqual(['Hoaxes that fooled the world']);
  });

  it('topicKey: lower case, accents and punctuation gone', () => {
    expect(topicKey('  Hungary’s Pengő — money gone MAD! ')).toBe('hungary s pengo money gone mad');
  });
});

describe('the refill rule', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const row = (o: { generatedAt?: Date | null; failedAt?: Date | null; makingSince?: Date | null } = {}) => ({ generatedAt: null, failedAt: null, makingSince: null, ...o });

  it(`starts a set for a channel with none, or fewer than ${REFILL_BELOW} unused topics, only when it can start an episode`, () => {
    expect(refillDue({ ready: true, row: null, unused: 0, now })).toBe(true);
    expect(refillDue({ ready: true, row: row({ generatedAt: ago(86_400_000) }), unused: REFILL_BELOW - 1, now })).toBe(true);
    expect(refillDue({ ready: true, row: row({ generatedAt: ago(86_400_000) }), unused: REFILL_BELOW, now })).toBe(false);
    expect(refillDue({ ready: false, row: null, unused: 0, now })).toBe(false);
  });

  it('never while one is being made (a stale claim does not count), nor within the pause after the last attempt, made or failed', () => {
    expect(refillDue({ ready: true, row: row({ makingSince: ago(1_000) }), unused: 0, now })).toBe(false);
    expect(refillDue({ ready: true, row: row({ makingSince: ago(MAKING_STALE_MS + 1) }), unused: 0, now })).toBe(true);
    expect(refillDue({ ready: true, row: row({ generatedAt: ago(REFILL_PAUSE_MS - 1) }), unused: 2, now })).toBe(false);
    expect(refillDue({ ready: true, row: row({ failedAt: ago(60_000) }), unused: 0, now })).toBe(false);
    expect(refillDue({ ready: true, row: row({ failedAt: ago(REFILL_PAUSE_MS + 1) }), unused: 0, now })).toBe(true);
    expect(refillDue({ ready: true, row: row({ failedAt: ago(60_000) }), unused: 0, now, pauseMs: 0 })).toBe(true);
  });

  it('isMaking and lastFailed', () => {
    expect(isMaking(null, now)).toBe(false);
    expect(isMaking(row({ makingSince: ago(1_000) }), now)).toBe(true);
    expect(isMaking(row({ makingSince: ago(MAKING_STALE_MS) }), now)).toBe(false);
    expect(lastFailed(null)).toBe(false);
    expect(lastFailed(row({ failedAt: ago(1) }))).toBe(true);
    expect(lastFailed(row({ failedAt: ago(10), generatedAt: ago(5) }))).toBe(false);
    expect(lastFailed(row({ failedAt: ago(5), generatedAt: ago(10) }))).toBe(true);
  });
});

describe('the prompt', () => {
  const prompt = (profile = SAY_WHAT, used: string[] = [], current: string[] = []) =>
    topicIdeasPrompt({ channel: { name: 'Say What?', niche: 'True stories too strange to be made up' }, profile, rules: [{ area: 'writing', text: 'Never call a victim foolish.' }, { area: 'visual', text: 'No photographs.' }], used, current });

  it("reads the channel from its guide: what it is, its subjects, its personality, its hard failures and its writing rules", () => {
    const p = prompt();
    for (const s of SAY_WHAT.editorial.subjects) expect(p).toContain(s);
    for (const t of SAY_WHAT.identity.personality) expect(p).toContain(t);
    expect(p).toContain(SAY_WHAT.identity.descriptor);
    expect(p).toContain('The title would need exaggeration');
    expect(p).toContain('Never call a victim foolish.');
    expect(p).not.toContain('No photographs.');
  });

  it('states the never rules and the shapes, asks for fifteen topics of at most 48 characters, and never for stories', () => {
    const p = prompt();
    for (const n of TOPIC_NEVER) expect(p).toContain(n);
    for (const f of TOPIC_FORMATS) expect(p).toContain(f);
    expect(p).toContain(`Suggest ${TOPIC_IDEAS_ASKED} topics`);
    expect(p).toContain('at most 48 characters');
    expect(p).toContain('Never name, quote or imitate another channel');
    expect(TOPIC_IDEAS_SYSTEM).toContain('Never name a story');
  });

  it("lists the channel's used topics and themes, and its current list, to leave out", () => {
    const p = prompt(SAY_WHAT, ['Fixes that made things worse', 'Money that stopped working'], ['Hoaxes that fooled the world']);
    expect(p).toMatch(/HAS USED[^\n]*\n- Fixes that made things worse\n- Money that stopped working/);
    expect(p).toMatch(/CURRENT LIST[^\n]*\n- Hoaxes that fooled the world/);
  });

  it('works unchanged for a channel with none of it written: the defaults read, nothing per channel', () => {
    const p = topicIdeasPrompt({ channel: { name: 'New channel', niche: null }, profile: HISTORY_ECONOMICS_PROFILE, rules: [], used: [], current: [] });
    expect(p).toContain('- Name: New channel');
    expect(p).toContain(`- What it is: ${HISTORY_ECONOMICS_PROFILE.identity.descriptor}`);
    expect(p).not.toContain('Niche:');
  });
});

describe('a channel with an era policy (ERA-1): each topic with its era span', () => {
  const YEAR = 2026;
  const rules = [{ area: 'writing' as const, text: 'Never call a victim foolish.' }];
  const prompt = (o: { refused?: string | null; profile?: typeof SAY_WHAT_NOW } = {}) =>
    topicIdeasPrompt({ channel: { name: 'Say What?', niche: 'True stories too strange to be made up' }, profile: o.profile ?? SAY_WHAT_NOW, rules, used: [], current: [], year: YEAR, refused: o.refused ?? null });
  const fifteenWithEras = fifteen.map((topic, i) => ({ topic, era: i % 2 ? '2010s' : '1902' }));

  it('the answer takes each topic with its era: a year, a decade, a century or the present, at most 40 characters', () => {
    expect(EraTopicIdeasOutput.parse({ topics: [{ topic: ` ${fifteen[0]} `, era: ' 301 AD and 2008 ' }, ...fifteenWithEras.slice(1)] }).topics[0]).toEqual({ topic: fifteen[0], era: '301 AD and 2008' });
    const ok = (era: string) => EraTopicIdeasOutput.safeParse({ topics: [...fifteenWithEras.slice(1), { topic: fifteen[0], era }] }).success;
    for (const era of ['1902', '2010s', '17th century', '3rd century BC', 'present', '1850s and 1990s']) expect(ok(era)).toBe(true);
    for (const era of ['ancient', 'medieval times', '', 'x'.repeat(41)]) expect(ok(era)).toBe(false);
    // The topic keeps every rule of a topic: no digits (the era is beside it, never in it).
    expect(EraTopicIdeasOutput.safeParse({ topics: [...fifteenWithEras.slice(1), { topic: 'Disasters of 1919', era: '1919' }] }).success).toBe(false);
    expect(EraTopicIdeasOutput.safeParse({ topics: fifteen }).success).toBe(false);
  });

  it('the MOCK answer: the same placeholders labelled MOCK, with eras that spread across the bands, registered for its own task', () => {
    expect(EraTopicIdeasOutput.parse(MOCK_ERA_TOPIC_IDEAS).topics.map((t) => t.topic)).toEqual(MOCK_TOPIC_IDEAS.topics);
    expect(TOPIC_IDEAS_MOCK_FIXTURES[TOPIC_IDEAS_ERA_TASK]).toBe(MOCK_ERA_TOPIC_IDEAS);
    expect(TOPIC_IDEAS_MOCK_FIXTURES[TOPIC_IDEAS_TASK]).toBe(MOCK_TOPIC_IDEAS);
    const spread = eraSpread(MOCK_ERA_TOPIC_IDEAS.topics.map((t) => t.era), SAY_WHAT_ERA, YEAR);
    expect(spread).toMatchObject({ recent: 8, earlier: 6, mixed: 1, ok: true });
    expect(MOCK_ERA_TOPIC_IDEAS.topics.slice(0, 3).map((t) => t.era)).toEqual(['1902', '2010s', '301 AD and 2008']);
  });

  it("asks for a spread: as many from the last fifty years as before, at most 9 of 15 in either, each topic's era beside it", () => {
    const p = prompt();
    expect(p).toContain("WHEN THE STORIES HAPPENED (the channel's era policy: modern, historic or a mix)");
    expect(p).toContain('This is not a history channel. An episode may be all modern, all historic, or a mix of both, as its topic decides.');
    expect(p).toContain('about as many should draw on stories from the last 50 years (since 1976, very recent ones included) as on stories from before 1976: at most 9 of the 15 in either');
    expect(p).toContain('"1902", "2010s", "17th century", "301 AD and 2008"');
    expect(p).toContain('- with its era beside it, as above');
    expect(p).not.toContain('YOUR LAST SET WAS ASKED AGAIN');
  });

  it('keeps the evidence as strict for a recent story: named, dated, sourced, no rumour, no laugh at a living private person', () => {
    expect(prompt()).toContain('A recent story needs the same evidence as an old one: named, dated and sourced (court records, official reports, published data, reporting by name and date), never rumour, and never a laugh at a living private person.');
  });

  it('gives shapes with no time of their own: nothing "in history" or "of the past"', () => {
    const p = prompt();
    for (const f of ERA_TOPIC_FORMATS) expect(p).toContain(f);
    for (const f of TOPIC_FORMATS.filter((f) => !(ERA_TOPIC_FORMATS as readonly string[]).includes(f))) expect(p).not.toContain(f);
    expect(p).not.toMatch(/in history|of the past/);
    expect(ERA_TOPIC_FORMATS.join(' ')).toContain('in our own lifetimes');
  });

  it('its system: topics only, no date in a topic, the era beside it; modern and historic stories alike', () => {
    const system = topicIdeasEraSystem(SAY_WHAT_ERA, YEAR);
    expect(system.split('\n')[0]).toBe(TOPIC_IDEAS_SYSTEM.split('\n')[0]);
    expect(system).toContain('Never name a story, a person, a place or a date in a topic');
    expect(system).toContain('Beside each topic you give only its era');
    expect(system).toContain('a topic may be all modern, all historic, or both');
  });

  it('asked again, says why: the spread the code refused', () => {
    const why = '10 of the 12 (83%) sit before 1976: at most 7 may; give more from the last 50 years, very recent, well-documented stories included';
    expect(prompt({ refused: why })).toContain(`YOUR LAST SET WAS ASKED AGAIN: ${why}. Suggest a new set that keeps to the era policy.`);
  });

  it('is the prompt Say What? is asked with (the snapshot is updated deliberately)', async () => {
    await expect(`${prompt()}\n`).toMatchFileSnapshot('./__snapshots__/topic-ideas-prompt.era.txt');
  });

  it('a channel without an era policy is asked word for word as before (frozen)', async () => {
    const before = topicIdeasPrompt({ channel: { name: 'Say What?', niche: 'True stories too strange to be made up' }, profile: SAY_WHAT, rules, used: ['Fixes that made things worse'], current: [], year: YEAR, refused: 'never read without a policy' });
    expect(before).not.toContain('WHEN THE STORIES HAPPENED');
    expect(before).not.toContain('never read without a policy');
    await expect(`${before}\n`).toMatchFileSnapshot('./__snapshots__/topic-ideas-prompt.no-era.txt');
    const he = topicIdeasPrompt({ channel: { name: 'History & Economics', niche: null }, profile: HISTORY_ECONOMICS_PROFILE, rules: [], used: [], current: [] });
    for (const f of TOPIC_FORMATS) expect(he).toContain(f);
    expect(he).not.toContain('WHEN THE STORIES HAPPENED');
  });
});

describe('each era policy (ERA-1: a general per-channel setting)', () => {
  const YEAR = 2026;
  const withEra = (era: unknown) => {
    const { era: _e, ...commissioning } = SAY_WHAT_NOW.editorial.commissioning;
    return { ...SAY_WHAT_NOW, editorial: { ...SAY_WHAT_NOW.editorial, commissioning: { ...commissioning, era: EraPolicy.parse(era) } } };
  };
  const prompt = (era: unknown) => topicIdeasPrompt({ channel: { name: 'A channel', niche: null }, profile: withEra(era), rules: [], used: [], current: [], year: YEAR });

  it('history only: the past, its years, the historic shapes and examples, no spread', () => {
    const p = prompt({ mix: 'historic' });
    expect(p).toContain("WHEN THE STORIES HAPPENED (the channel's era policy: history only)");
    expect(p).toContain('- This is a history channel: every topic draws on historic stories, up to 1975. A topic whose stories fall outside those years is left out.');
    expect(p).toContain('"1902", "17th century", "1630s", "301 AD", "1850s and 1890s", "5th century BC"');
    for (const f of TOPIC_FORMATS) expect(p).toContain(f);
    expect(p).not.toMatch(/at most \d+ of the 15/);
    expect(p).toContain('A recent story needs the same evidence as an old one');
    expect(topicIdeasEraSystem(EraPolicy.parse({ mix: 'historic' }), YEAR)).toContain('The channel tells historic stories only, up to 1975: every topic draws on stories from those times.');
  });

  it('a history channel "before 1900": its own years', () => {
    expect(prompt({ mix: 'historic', years: { from: null, to: 1899 } })).toContain('- This is a history channel: every topic draws on historic stories, up to 1899.');
  });

  it('modern only: our own times, the modern shapes and examples, no spread', () => {
    const p = prompt({ mix: 'modern' });
    expect(p).toContain("WHEN THE STORIES HAPPENED (the channel's era policy: modern only)");
    expect(p).toContain('- This channel tells modern stories: every topic draws on stories of our own times, very recent ones included, from 1976 to today.');
    expect(p).toContain('"2010s", "2019", "1990s", "2008", "2019 and 2023", "present"');
    for (const f of MODERN_TOPIC_FORMATS) expect(p).toContain(f);
    expect(p).not.toMatch(/in history|of the past|at most \d+ of the 15/);
    expect(topicIdeasEraSystem(EraPolicy.parse({ mix: 'modern' }), YEAR)).toContain('The channel tells modern stories only, from 1976 to today, very recent ones included: every topic draws on stories from those times.');
  });

  it('mixed with its own share of modern ideas, and with years', () => {
    expect(prompt({ mix: 'mixed', modernShare: 0.3 })).toContain(
      '- Across these 15 topics, about 3 in 10 should draw on stories from the last 50 years (since 1976, very recent ones included) and the rest on stories from before 1976: at most 6 of the 15 modern and at most 12 historic.',
    );
    const p = prompt({ mix: 'mixed', years: { from: 1800, to: null } });
    expect(p).toContain('- Every topic draws on stories from 1800 to today. A topic whose stories fall outside those years is left out.');
    expect(topicIdeasEraSystem(EraPolicy.parse({ mix: 'mixed', years: { from: 1800, to: null } }), YEAR)).toContain('The channel tells modern and historic stories alike, from 1800 to today: every topic draws on stories from those times.');
  });

  it("Say What?'s (mixed, even, any years): the even spread, no years line", () => {
    const p = prompt(SAY_WHAT_ERA);
    expect(p).toContain('at most 9 of the 15 in either');
    expect(p).not.toContain('A topic whose stories fall outside those years is left out.');
  });
});
