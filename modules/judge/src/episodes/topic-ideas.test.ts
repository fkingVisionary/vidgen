import { SAY_WHAT_PROFILE } from '@docengine/channel';
import { ChannelProfile, HISTORY_ECONOMICS_PROFILE } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  MOCK_TOPIC_IDEAS,
  REFILL_BELOW,
  REFILL_PAUSE_MS,
  MAKING_STALE_MS,
  TOPIC_FORMATS,
  TOPIC_IDEAS_ASKED,
  TOPIC_IDEAS_MOCK_FIXTURES,
  TOPIC_IDEAS_SYSTEM,
  TOPIC_IDEAS_TASK,
  TOPIC_NEVER,
  TopicIdeasOutput,
  isMaking,
  isUsedTopic,
  lastFailed,
  refillDue,
  topicIdeasPrompt,
  topicKey,
  unusedTopics,
} from './topic-ideas.ts';

const SAY_WHAT = ChannelProfile.parse(SAY_WHAT_PROFILE);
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
