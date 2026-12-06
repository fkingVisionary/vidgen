import { sayWhatGuide } from '@docengine/channel';
import { CastCharacterSpec, ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { DEFAULT_VISUAL_POLICY, visualPolicy } from '../visual-policy.ts';
import { GROUP_MEMBERS_RULE, MEMBERS_PROMPT_SUFFIX, artDirectionSystemPrompt, checkCastPlan } from './direction.ts';
import { coherentGroups, planCharactersOf } from './plan.ts';
import { groupSexOf, splitGroup } from './rules.ts';
import type { SubjectInput } from './types.ts';

/**
 * A group's members stay the group (LABEL-1). The owner's second sample drew the third of "the listeners at the
 * market" (a plain linen shirt, a brown woollen jerkin, grey woollen hose, a felt hat) in a woman's white bonnet, a
 * mustard laced bodice and a grey skirt with a basket, and gave her a man's thick moustache: the members had been
 * split with the costume kept but a description that said nothing of who they were, and a facial-hair mark each.
 * Where the anchors are style only (Say What?) each member now stays inside the group's description, is said to be a
 * man or a woman (the group's words or clothes decide; where they leave it open, the members alternate), and differs
 * in face, build, age, hair and shade, never clothes; only a man is given facial hair. History & Economics' members
 * are split exactly as before (its golden files hold them).
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const v = visualPolicy(sayWhat.profile);
const listeners = SAY_WHAT_FIXTURE.subjects.find((s) => s.spec.name === 'The listeners at the market')!;
const FACIAL = /\b(beards?|bearded|moustaches?|mustaches?|whiskers|stubble)\b/i;
const WOMANLY = /\b(skirts?|bodices?|bonnets?|baskets?|dress(es)?)\b/i;
const group = (name: string, description: string, clothing: string, physicalDescription: string | null = null): SubjectInput => ({ ...listeners, key: 'CS99', spec: { ...listeners.spec, name, description, clothing, physicalDescription } });

describe("a group's members stay the group where the anchors are style only (LABEL-1)", () => {
  it('is Say What?, not History & Economics', () => {
    expect(coherentGroups(v)).toBe(true);
    expect(coherentGroups(visualPolicy(history.profile))).toBe(false);
    expect(coherentGroups(DEFAULT_VISUAL_POLICY)).toBe(false);
    expect(coherentGroups({})).toBe(false);
  });

  it('the listeners at the market are three men in the group\'s jerkin and hose, differing in face, build, age and shade', () => {
    expect(groupSexOf(listeners.spec.name, listeners.spec.description, listeners.spec.clothing)).toBe('man');
    const members = planCharactersOf(listeners, v);
    expect(members.map((m) => m.key)).toEqual(['the-listeners-at-the-market-1', 'the-listeners-at-the-market-2', 'the-listeners-at-the-market-3']);
    const [costume] = new Set(members.map((m) => m.costume));
    expect(new Set(members.map((m) => m.costume)).size).toBe(1);
    expect(costume).toContain('a brown woollen jerkin, grey woollen hose, a felt hat');
    for (const m of members) {
      expect(m.description).toMatch(/^one single listener, a man, in his (twenties|thirties|forties|sixties), /);
      // Inside the group's description: who they are, as the storyboard says (never as a crowd: the cast library
      // refuses a character described as one, so "townsfolk of a later year…" stays the group's).
      expect(m.description).toContain(', one of the listeners at the market; curious, wide-eyed');
      expect(CastCharacterSpec.safeParse({ key: m.key, name: m.name, description: m.description, role: m.role, basis: m.basis, costume: m.costume, features: m.features }).success).toBe(true);
      expect(`${m.description} ${m.features}`).not.toMatch(WOMANLY);
      expect(m.features).not.toContain('no beard or moustache');
    }
    // Each one a different face, build and age; the clothes the same garments, at most in another shade.
    expect(new Set(members.map((m) => m.description)).size).toBe(3);
    expect(new Set(members.map((m) => m.features.split(';')[0])).size).toBe(3);
    expect(members.filter((m) => /the same clothes in a (lighter|darker|more faded) shade/.test(m.features))).toHaveLength(2);
    // What the cast QA is told of each (description; costume; features): a man in a jerkin and hose.
    for (const m of members) expect(`${m.description}; costume: ${m.costume}; features: ${m.features}`).toMatch(/a man.*jerkin, grey woollen hose/);
  });

  it('a group whose words leave sex open: the members alternate, each said to be a man or a woman, facial hair only on a man', () => {
    const onlookers = group('The onlookers at the gate', 'townsfolk who gather to watch', 'plain undyed wool clothes, a hood, wooden clogs');
    expect(groupSexOf(onlookers.spec.name, onlookers.spec.description, onlookers.spec.clothing)).toBeNull();
    const members = planCharactersOf(onlookers, v);
    const sexes = members.map((m) => /^one single onlooker, a (man|woman)\b/.exec(m.description)?.[1]);
    expect(sexes.every(Boolean)).toBe(true);
    expect(new Set(sexes).size).toBe(2);
    expect(sexes[0]).not.toBe(sexes[1]);
    expect(sexes[2]).toBe(sexes[0]);
    for (const m of members) {
      expect(m.costume).toBe(onlookers.spec.clothing);
      if (m.description.includes('a woman')) {
        expect(m.description).toMatch(/in her /);
        expect(m.features).toContain('no beard or moustache');
        expect(m.features.replace('no beard or moustache', '')).not.toMatch(FACIAL);
      } else expect(m.description).toMatch(/in his /);
    }
  });

  it('a group of women stays women; a mixed group says each; a facial-hair note of the group never reaches a woman', () => {
    const nuns = planCharactersOf(group('The nuns of the convent', 'sisters who tend the sick', 'a black habit and a white wimple'), v);
    expect(nuns.every((m) => m.description.startsWith('one single nun, a woman'))).toBe(true);
    expect(nuns.every((m) => !m.features.replace('no beard or moustache', '').match(FACIAL))).toBe(true);
    const crowd = splitGroup({ key: 'the-crowd', name: 'The crowd', description: 'men and women of the town', costume: 'plain wool clothes', features: 'weathered faces; some with beards', role: 'watch', subjectKey: null, basis: 'GENERIC' }, 3, true, true);
    expect(crowd.map((m) => /a (man|woman)/.exec(m.description)![1])).toHaveLength(3);
    // Facial hair is each member's own mark, never the group's note (which would put a beard on a woman, or on the clean-shaven).
    for (const m of crowd) expect(m.features).not.toContain('some with beards');
    for (const m of crowd) expect(m.features).toContain('weathered faces');
    // "men and women of the town" names a crowd: left out of each member's description.
    for (const m of crowd) expect(m.description).not.toContain('men and women');
  });

  it('a group description that would put text into the sprite is left out of the members (the cast check refuses it)', () => {
    const clerks = splitGroup({ key: 'the-clerks', name: 'The clerks', description: 'clerks reading letters aloud', costume: 'a black gown', features: '', role: 'read', subjectKey: null, basis: 'GENERIC' }, 2, true, true);
    for (const m of clerks) expect(m.description).not.toContain('letters');
  });

  it("the art director's own cast of a group is split the same way, and its prompt says so; History & Economics' is not", () => {
    expect(artDirectionSystemPrompt(sayWhat, { character: true, set: true })).toContain(GROUP_MEMBERS_RULE);
    expect(GROUP_MEMBERS_RULE).toContain("each member wears the group's costume, the same garments (only their shade may vary), and differs in face, build, age and hair");
    expect(GROUP_MEMBERS_RULE).toContain('facial hair only on a man');
    expect(artDirectionSystemPrompt(history, { character: true, set: true })).not.toContain("A GROUP'S MEMBERS");
    expect(MEMBERS_PROMPT_SUFFIX).toBe('members-1');
    const f = SAY_WHAT_FIXTURE;
    const out = {
      characters: [{ key: 'the-listeners', name: 'The listeners at the market', subjectKey: 'CS06', basis: 'GENERIC' as const, reuse: false, description: 'townsfolk who stop to hear the tale', costume: 'a plain linen shirt, a brown woollen jerkin, grey woollen hose, a felt hat', features: 'wide-eyed', role: 'listen', genericFigure: null }],
      props: [],
      sets: [],
      notes: [],
    };
    const checked = checkCastPlan(out as never, { shots: f.shots, subjects: f.subjects, cast: { characters: [], props: [], sets: [] }, visual: v } as never);
    const members = checked.characters.filter((c) => c.group === 'the-listeners');
    expect(members, checked.notes.join(' | ')).toHaveLength(3);
    for (const m of members) {
      expect(m.description).toMatch(/^one single listener, a man, /);
      expect(m.costume).toBe(out.characters[0]!.costume);
    }
  });

  it("History & Economics' members are split as they always were", () => {
    const members = planCharactersOf(listeners, DEFAULT_VISUAL_POLICY);
    expect(members.map((m) => m.description)).toEqual(splitGroup(members[0] ? { ...members[0], key: 'the-listeners-at-the-market', name: 'The listeners at the market' } : members[0]!, 3, true).map((m) => m.description));
    for (const m of members) expect(m.description).toMatch(/^one single listener of the period, /);
  });
});
