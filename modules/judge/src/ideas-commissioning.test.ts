import { ChannelProfile, HISTORY_ECONOMICS_PROFILE, IDEA_SCORE_WEIGHTS, ideaScore, type ChannelProfileInput } from '@docengine/core';
import type { ChannelIdea } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { IDEAS_SAMPLE } from './fixtures/default-profile-samples.ts';
import { commissionBand, commissionBandScore, commissionScore, flaggedHardFailures, ideasOutputFor, ideasPrompt, ideasSystemPrompt, rejectionReason, toIdeaView } from './ideas.ts';
import { criterionKeysIn } from './testing.ts';

/**
 * The Ideas agent driven by the channel's profile (Stage 2B): framed by its
 * identity, scored on its commissioning criteria (one score per criterion,
 * weighed in code), banded by its bar, and told its hard failures (any one
 * flagged rejects the idea whatever it scores).
 */

const SAY_WHAT: ChannelProfileInput = {
  identity: {
    descriptor: 'quick-fire illustrated channel of strange true stories',
    tagline: 'Say what?!',
    promise: 'Every story is true, sourced, and stranger than you think.',
    audience: 'curious adults who like a twist',
    personality: ['curious', 'occasionally cheeky'],
  },
  editorial: {
    subjects: ['odd history', 'unlikely science', 'bizarre law'],
    commissioning: {
      criteria: [
        { key: 'surprise', label: 'Surprise', weight: 0.4, guidance: 'would a viewer say "say what?!" at the premise?' },
        { key: 'sourcing', label: 'Sourcing', weight: 0.35, guidance: 'can every claim be sourced to the record?' },
        { key: 'brevity', label: 'Brevity', weight: 0.25, guidance: 'can it be told in five minutes without padding?' },
      ],
      strongAt: 7.5,
      reviewAt: 6,
      hardFailures: ['The story is a known hoax or urban legend', 'It mocks a victim of a real tragedy'],
    },
  },
};
const profile = ChannelProfile.parse(SAY_WHAT);
const c = profile.editorial.commissioning;

describe('the weighted score is computed in code', () => {
  it("equals the default criteria's score as before, for any scores", () => {
    for (let i = 0; i < 200; i++) {
      const s = { interest: (i * 7) % 11, evidence: (i * 3) % 11, fit: (i * 5) % 11, novelty: (i * 13) % 11 };
      expect(commissionScore(s, HISTORY_ECONOMICS_PROFILE.editorial.commissioning.criteria)).toBe(ideaScore(s));
    }
    expect(Object.fromEntries(HISTORY_ECONOMICS_PROFILE.editorial.commissioning.criteria.map((x) => [x.key, x.weight]))).toEqual(IDEA_SCORE_WEIGHTS);
  });

  it("weighs a channel's own criteria by their weights (a missing score counts 0)", () => {
    expect(commissionScore({ surprise: 9, sourcing: 7, brevity: 6 }, c.criteria)).toBe(7.55);
    expect(commissionScore({ surprise: 9 }, c.criteria)).toBe(3.6);
  });
});

describe('the commissioning band', () => {
  it('is null with no bar and nothing flagged: the person decides every idea, as History & Economics does', () => {
    expect(commissionBand(2, [], HISTORY_ECONOMICS_PROFILE.editorial.commissioning)).toBeNull();
    expect(commissionBand(9.5, [], HISTORY_ECONOMICS_PROFILE.editorial.commissioning)).toBeNull();
  });

  it('is STRONG from strongAt, REVIEW from reviewAt, REJECT below', () => {
    expect(commissionBand(7.5, [], c)).toBe('STRONG');
    expect(commissionBand(7.49, [], c)).toBe('REVIEW');
    expect(commissionBand(6, [], c)).toBe('REVIEW');
    expect(commissionBand(5.99, [], c)).toBe('REJECT');
    expect(rejectionReason(5.99, [], c)).toBe("Rejected by the channel's commissioning: it scored 5.99, under the review bar of 6");
  });

  it('compares the unrounded score with the bar: 7.4951 shows as 7.50 and is still under a bar of 7.5', () => {
    const near = { surprise: 7.48775, sourcing: 7.5, brevity: 7.5 };
    expect(commissionScore(near, c.criteria)).toBe(7.5);
    expect(commissionBandScore(near, c.criteria)).toBe(7.4951);
    expect(commissionBand(commissionBandScore(near, c.criteria), [], c)).toBe('REVIEW');
    // Under the review bar: the reason never reads as the bar itself.
    const under = { surprise: 5.98775, sourcing: 6, brevity: 6 };
    expect(commissionBand(commissionBandScore(under, c.criteria), [], c)).toBe('REJECT');
    expect(rejectionReason(commissionBandScore(under, c.criteria), [], c)).toBe("Rejected by the channel's commissioning: it scored 5.9951, under the review bar of 6");
    // Float noise never puts a score that reaches a bar under it: 8 on every criterion weighs 7.999999999999999 unrounded.
    const tenths = [{ key: 'a', weight: 0.3 }, { key: 'b', weight: 0.6 }, { key: 'c', weight: 0.1 }];
    expect(tenths.reduce((sum, x) => sum + 8 * x.weight, 0)).toBeLessThan(8);
    expect(commissionBandScore({ a: 8, b: 8, c: 8 }, tenths)).toBe(8);
    expect(commissionBand(commissionBandScore({ a: 8, b: 8, c: 8 }, tenths), [], { strongAt: 8, reviewAt: 6 })).toBe('STRONG');
  });

  it('is REJECT whatever the score once a hard failure is flagged, with or without a bar', () => {
    expect(commissionBand(9.8, ['The story is a known hoax or urban legend'], c)).toBe('REJECT');
    expect(commissionBand(9.8, ['x'], { strongAt: null, reviewAt: null })).toBe('REJECT');
    expect(rejectionReason(9.8, ['The story is a known hoax or urban legend'], c)).toBe("Rejected by the channel's commissioning: a hard failure applies — The story is a known hoax or urban legend");
  });
});

describe("the Say What? bible's commissioning (the fixture)", () => {
  const bible = ChannelProfile.parse(SAY_WHAT_PROFILE_V1);
  const cc = bible.editorial.commissioning;
  const all = (n: number) => Object.fromEntries(cc.criteria.map((x) => [x.key, n]));

  it('asks its six criteria, bands at 8.5 and 7.5, and rejects any of its hard failures whatever the score', () => {
    expect(criterionKeysIn(ideasSystemPrompt(bible))).toEqual(['curiosity', 'narrative-depth', 'evidence', 'visual-potential', 'originality', 'runtime']);
    expect(commissionBand(commissionScore(all(9), cc.criteria), [], cc)).toBe('STRONG');
    expect(commissionBand(commissionScore(all(8), cc.criteria), [], cc)).toBe('REVIEW');
    expect(commissionBand(commissionScore(all(7), cc.criteria), [], cc)).toBe('REJECT');
    expect(commissionBand(9.5, [cc.hardFailures[0]!], cc)).toBe('REJECT');
  });
});

describe("the Ideas agent's instructions follow the channel's profile", () => {
  const system = ideasSystemPrompt(profile);

  it('frames the channel by its identity and subjects', () => {
    expect(system).toContain(
      [
        'THE CHANNEL',
        '- What it is: quick-fire illustrated channel of strange true stories',
        '- Tagline: Say what?!',
        '- Its promise (every video keeps it): Every story is true, sourced, and stranger than you think.',
        '- Audience: curious adults who like a twist',
        '- Subjects: odd history; unlikely science; bizarre law',
        '- Personality: curious, occasionally cheeky',
      ].join('\n'),
    );
    expect(system.indexOf('THE CHANNEL')).toBeLessThan(system.indexOf('WHAT MAKES A GOOD IDEA'));
  });

  it('asks one score per criterion of the channel, never the default four', () => {
    expect(system).toContain('SCORE HONESTLY (0–10, a 9 or 10 is rare)\n- surprise: would a viewer say "say what?!" at the premise?\n- sourcing: can every claim be sourced to the record?\n- brevity: can it be told in five minutes without padding?\nFlag risks:');
    expect(system).not.toMatch(/^- (interest|evidence|fit|novelty): /m);
    expect(criterionKeysIn(system)).toEqual(['surprise', 'sourcing', 'brevity']);
  });

  it('lists the hard failures by number, and asks for those that apply', () => {
    expect(system).toContain('HARD FAILURES (an idea any of these applies to is rejected whatever it scores');
    expect(system).toContain('1. The story is a known hoax or urban legend\n2. It mocks a victim of a real tragedy');
    expect(system).toMatch(/and hardFailures\.$/);
  });

  it('asks for exactly those scores and the hard failures in its answer', () => {
    const schema = ideasOutputFor(c);
    const idea = { title: 'The Man Who Sued God', hook: 'He filed the papers himself.', premise: 'A senator sues God to make a point about frivolous lawsuits, and the court has to answer.', angle: 'The law taken literally.', whyNow: null, thumbnail: 'A gavel and a cloud', evidenceNotes: 'Court records of the 2007 filing.', risks: [] };
    expect(schema.parse({ ideas: [{ ...idea, scores: { surprise: 9, sourcing: 8, brevity: 7 }, hardFailures: [2] }] }).ideas[0]!.hardFailures).toEqual([2]);
    expect(() => schema.parse({ ideas: [{ ...idea, scores: { interest: 9, evidence: 8, fit: 7, novelty: 6 }, hardFailures: [] }] })).toThrow();
    // A number the channel does not list (or one given twice) never fails the paid batch: it is dropped in code, with a warning.
    expect(schema.parse({ ideas: [{ ...idea, scores: { surprise: 9, sourcing: 8, brevity: 7 }, hardFailures: [3, 2, 2] }] }).ideas[0]!.hardFailures).toEqual([3, 2, 2]);
    expect(flaggedHardFailures([3, 2, 2, 0], c.hardFailures)).toEqual({ flagged: ['It mocks a victim of a real tragedy'], dropped: [3, 0] });
    expect(flaggedHardFailures([2, 1], c.hardFailures)).toEqual({ flagged: ['It mocks a victim of a real tragedy', 'The story is a known hoax or urban legend'], dropped: [] });
    const props = (z.toJSONSchema(schema) as unknown as { properties: { ideas: { items: { properties: Record<string, { properties?: object }> } } } }).properties.ideas.items.properties;
    expect(Object.keys(props.scores!.properties!)).toEqual(['surprise', 'sourcing', 'brevity']);
    // The model is still told 1..n, at most n of them.
    expect(props.hardFailures).toMatchObject({ type: 'array', maxItems: 2, items: { type: 'integer', minimum: 1, maximum: 2 } });
  });

  it('keeps the default four with hard failures listed, and asks for them', () => {
    const he = ChannelProfile.parse({ editorial: { commissioning: { hardFailures: ['Not documented at all'] } } });
    const schema = ideasOutputFor(he.editorial.commissioning);
    const props = (z.toJSONSchema(schema) as unknown as { properties: { ideas: { items: { properties: Record<string, { properties?: object }> } } } }).properties.ideas.items.properties;
    expect(Object.keys(props.scores!.properties!)).toEqual(['interest', 'evidence', 'fit', 'novelty']);
    expect(props.hardFailures).toBeDefined();
  });
});

describe("the agent's brief learns from what the commissioning rejected", () => {
  it('lists rejected ideas with their reasons, and nothing when there are none (the default brief)', () => {
    const brief = ideasPrompt({ ...IDEAS_SAMPLE, history: [...IDEAS_SAMPLE.history, { title: 'The Hollow Moon', status: 'REJECTED', reason: "Rejected by the channel's commissioning: a hard failure applies — The story is a known hoax or urban legend" }] });
    expect(brief).toContain("IDEAS THE CHANNEL'S COMMISSIONING REJECTED (never pitch again; learn from the reasons):\n- The Hollow Moon — Rejected by the channel's commissioning: a hard failure applies");
    expect(ideasPrompt(IDEAS_SAMPLE)).not.toContain('COMMISSIONING REJECTED');
  });
});

describe('an idea as the dashboard sees it', () => {
  const row = (over: Partial<ChannelIdea>) =>
    ({ id: 'i', channelId: 'c', batchId: null, status: 'PITCHED', title: 't', hook: 'h', premise: 'p', angle: 'a', whyNow: null, thumbnail: null, evidenceNotes: 'e', risks: [], scores: { interest: 7, evidence: 7, fit: 8, novelty: 6 }, score: 7.1, band: null, hardFailures: [], guideVersion: null, targetMinutesMin: 8, targetMinutesMax: 15, decidedBy: null, decidedAt: null, reason: null, projectId: null, createdAt: new Date(0), updatedAt: new Date(0), ...over }) as ChannelIdea;
  const channel = { id: 'c', slug: 's', name: 'n', status: 'ACTIVE' as const };

  it('carries its scores per criterion, its band and the hard failures flagged', () => {
    expect(toIdeaView({ ...row({}), channel })).toMatchObject({ scores: { interest: 7, evidence: 7, fit: 8, novelty: 6 }, band: null, hardFailures: [] });
    const rejected = toIdeaView({ ...row({ status: 'REJECTED', scores: { surprise: 9, sourcing: 3, brevity: 8 }, band: 'REJECT', hardFailures: ['The story is a known hoax or urban legend'], decidedBy: 'commissioning' }), channel });
    expect(rejected).toMatchObject({ status: 'REJECTED', scores: { surprise: 9, sourcing: 3, brevity: 8 }, band: 'REJECT', hardFailures: ['The story is a known hoax or urban legend'], decidedBy: 'commissioning' });
    expect(toIdeaView({ ...row({ guideVersion: 3 }), channel }).guideVersion).toBe(3);
    expect(toIdeaView({ ...row({}), channel }).guideVersion).toBeNull();
    expect(toIdeaView({ ...row({ band: 'nonsense' }), channel }).band).toBeNull();
  });
});
