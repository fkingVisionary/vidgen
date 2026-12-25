import { describe, expect, it } from 'vitest';
import { visualPreset } from '@docengine/core';
import { syntheticDraft, syntheticScope } from '@docengine/script/testing';
import type { DraftSubject, PlannedStoryboard, StoryboardFacts } from './draft.ts';
import { planStoryboard } from './plan.ts';
import { SPOKEN, STAGE, STORYBOARD_SPOKEN_VERSION, beatsSystemPrompt, repairSystemPrompt, shotsSystemPrompt } from './prompts.ts';
import { checkStoryboard } from './rules.ts';
import { spokenMarking, spokenMarkingMissing, wordsHeardOver, type SpokenNeed } from './spoken.ts';
import { DOMAIN_FILMS, domainFilm, sketchDraft, subject, syntheticFacts, withRowIds, type BeatSketch, type DomainName, type FactsOptions } from './testing.ts';

/**
 * The spoken marking (SW-039, LABEL-1). The owner, on a Say What? sample: "I don't like the a later tale in the top
 * corner". On a channel that marks in words (visual.honestyLabels 'spoken') no label is drawn, so the rules that took a
 * reconstruction or fiction label as the marking (LABELLED_LEGEND, UNCERTAINTY_MARKED, FICTION_LABEL_MISSING) take
 * the words heard over the shot instead, and only those: where the words do not say it, the finding stands as it
 * would for a missing label. A channel that tags (every other, and every version stored before) is checked as it was.
 */

const blocking = (p: PlannedStoryboard, kind: string) => p.qa.filter((f) => f.severity === 'BLOCKING' && f.kind === kind).map((f) => f.detail);
const plan = (facts: StoryboardFacts, beats: BeatSketch[], subjects: DraftSubject[] = []) => planStoryboard(sketchDraft(facts, beats, { subjects }), facts);
const MIRA = subject('CS01', { name: 'Mira', kind: 'CHARACTER', castId: 'F1', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION' });
const BRANDT = subject('CS02', { name: 'Elias Brandt', kind: 'CHARACTER', castId: 'R1', castKind: 'REAL_PERSON', basis: 'DOCUMENTED' });
const detail = (action = '') => ({ role: 'PRIMARY' as const, action, interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null });

/** A domain film with some of its blocks' words changed (`texts`: block key → its new text). */
function film(name: DomainName, texts: Record<string, string>, o: FactsOptions = {}): StoryboardFacts {
  const spec = structuredClone(DOMAIN_FILMS[name]);
  spec.blocks.forEach((section, s) => section.forEach((b, i) => (b.text = texts[`${s + 1}.${i + 1}`] ?? b.text)));
  const scope = syntheticScope(spec.spec);
  return syntheticFacts(scope, withRowIds(syntheticDraft(scope, spec.blocks)), o);
}

describe('the hedge list: what the words must say', () => {
  const cases: [string, SpokenNeed, boolean][] = [
    // The owner's frame (the Dancing Plague sample, SH002).
    ["Later tales said fifteen died a day. The records? They don't say so.", 'legend', true],
    ['A later tale has the dancers dropping dead in the street.', 'legend', true],
    ['Legend has it a sailor ate a priceless bulb.', 'legend', true],
    ['Legend says a sailor once ate a priceless bulb, thinking it was an onion. Nobody can prove it.', 'legend', true],
    ['The story goes that the mayor hid in the cellar.', 'legend', true],
    ['The mayor, so the story goes, hid in the cellar.', 'legend', true],
    ['He reportedly hid in the cellar.', 'legend', true],
    ['He supposedly hid in the cellar.', 'legend', true],
    ['Nobody knows who opened the gate.', 'legend', true],
    ['No one knows who opened the gate.', 'legend', true],
    ['We may never know who opened the gate.', 'legend', true],
    ['People said the river ran red for a week.', 'legend', true],
    ['The river, it is said, ran red for a week.', 'legend', true],
    ['A popular story blames smugglers for the fire.', 'legend', true],
    ['Scientists still disagree: some blame the algae, others blame the iron.', 'legend', true],
    ['Picture this: a crowd of dancers in the July heat.', 'legend', true],
    ['Imagine the square at noon.', 'legend', true],
    // Plain statements, and a probable claim's hedge, never mark a legend (probability would make it likely).
    ['Fifteen died a day.', 'legend', false],
    ['The dancers were led to a shrine and given red shoes.', 'legend', false],
    ['Records suggest the harbourmaster ordered the warehouses opened.', 'legend', false],
    ['The dancers probably collapsed from exhaustion.', 'legend', false],
    ['The tale of the dancing spread fast.', 'legend', true],
    ['In the end the town council paid the musicians.', 'legend', false],
    // Uncertain material (a map, a timeline, a diagram): any of those, or a probable claim's hedge.
    ['The dancers probably collapsed from exhaustion.', 'uncertain', true],
    ['Records suggest the harbourmaster ordered the warehouses opened.', 'uncertain', true],
    ['Witnesses disagree about whether the captain was on the bridge.', 'uncertain', true],
    ['The ship may have been overloaded.', 'uncertain', true],
    ['Later tales said fifteen died a day.', 'uncertain', true],
    ['The captain was on the bridge.', 'uncertain', false],
    ['She sailed between Nordhavn and the island of Vell.', 'uncertain', false],
    // A fiction: imagined, made up, a stand-in; never "reportedly" or "probably".
    ['Mira, a dock worker we imagine for this story, runs along the quay.', 'fiction', true],
    ["Picture a dock worker. Let's call her Mira.", 'fiction', true],
    ['Our made-up witness watches from the crowd.', 'fiction', true],
    ['Imagine you are standing on the quay.', 'fiction', true],
    ['Mira, a dock worker, runs along the quay.', 'fiction', false],
    ['Mira reportedly ran along the quay.', 'fiction', false],
    ['Mira probably ran along the quay.', 'fiction', false],
  ];
  it.each(cases)('%s (%s): %s', (text, need, marked) => {
    expect(spokenMarking(text, need) !== null).toBe(marked);
    expect(spokenMarkingMissing(text, need) === null).toBe(marked);
  });

  it('names what it found, and what is missing in plain words', () => {
    expect(spokenMarking("Later tales said fifteen died a day. The records? They don't say so.", 'legend')).toBe('Later tales');
    expect(spokenMarking('Mira, a dock worker we imagine for this story', 'fiction')).toBe('imagine');
    expect(spokenMarkingMissing('Fifteen died a day.', 'legend')).toBe('the narration over it does not say that it is a later tale or a legend ("a later tale", "legend has it", "the story goes", "nobody can prove it"), and the channel marks it in words (no label is drawn)');
    // Typographic apostrophes read as plain ones.
    expect(spokenMarking('The records? They don’t say so.', 'legend')).not.toBeNull();
  });
});

describe('the words heard over a shot', () => {
  it('are the whole sentences its words belong to: a hedge governs the sentence it opens', () => {
    const { facts } = domainFilm('history');
    // 2.2 has a cut point between its sentences (2.2:8): each shot hears its own sentence with its closing mark, so a hedge in one does not cover the other.
    expect(wordsHeardOver(facts.spine, { narration: { from: '2.1:end', to: '2.2:8' } })).toBe('A popular story blames smugglers for the fire.');
    expect(wordsHeardOver(facts.spine, { narration: { from: '2.2:8', to: '2.2:end' } })).toBe('The archives do not support it.');
    expect(wordsHeardOver(facts.spine, { narration: { from: '2.1:end', to: '2.2:end' } })).toBe('A popular story blames smugglers for the fire. The archives do not support it.');
    expect(wordsHeardOver(facts.spine, { narration: null })).toBe('');
    expect(wordsHeardOver(facts.spine, { narration: { from: '9.9:1', to: '9.9:end' } })).toBe('');
  });
});

describe('LABELLED_LEGEND: a label, or on a channel that marks in words, the words over the shot', () => {
  const LABEL = { kind: 'RECONSTRUCTION_LABEL' as const, text: 'A later tale', reason: 'the legend is labelled as one', claimKeys: [], auto: false };
  const CAPTION = { kind: 'CAPTION' as const, text: 'A later tale', reason: 'the legend is captioned as one', claimKeys: [], auto: false };
  /** History's beat over 2.1 ("Records suggest …") or 2.2 ("A popular story …"), shown as a labelled legend. */
  const legend = (facts: StoryboardFacts, to: '2.1:end' | '2.2:end', overlays: (typeof LABEL | typeof CAPTION)[] = []) =>
    blocking(
      plan(facts, [{ to: '1.3:end' }, ...(to === '2.2:end' ? [{ to: '2.1:end' }] : []), { to, treatment: 'CINEMATIC_RECONSTRUCTION', shots: [{ claims: [{ claimKey: to === '2.1:end' ? 'H2' : 'H4', role: 'CONTEXT' }], spec: { uncertaintyDevice: 'LABELLED_LEGEND', overlays } }] }, { to: '⟨end⟩' }], [MIRA, BRANDT]),
      'DEVICE_UNREALIZED',
    );
  const tag = domainFilm('history').facts;
  const spoken = domainFilm('history', { spoken: true }).facts;

  it('a channel that tags: the label (or a caption) is the marking, as before', () => {
    expect(tag).not.toHaveProperty('spoken');
    expect(legend(tag, '2.2:end')).toEqual(['SH003 declares LABELLED_LEGEND, but no reconstruction label or caption']);
    expect(legend(tag, '2.2:end', [LABEL])).toEqual([]);
    // Whatever the words: the drawn label marks it.
    expect(legend(tag, '2.1:end', [LABEL])).toEqual([]);
  });

  it('a channel that marks in words: the words over the shot, with or without a label (which is never drawn)', () => {
    // "A popular story blames smugglers for the fire": told as the popular story.
    expect(legend(spoken, '2.2:end')).toEqual([]);
    expect(legend(spoken, '2.2:end', [LABEL])).toEqual([]);
    // "Records suggest …" makes it probable, not a legend: the label would not be drawn, so it does not count.
    const missing = ['SH002 declares LABELLED_LEGEND, but the narration over it does not say that it is a later tale or a legend ("a later tale", "legend has it", "the story goes", "nobody can prove it"), and the channel marks it in words (no label is drawn)'];
    expect(legend(spoken, '2.1:end', [LABEL])).toEqual(missing);
    expect(legend(spoken, '2.1:end')).toEqual(missing);
    // Nor does a caption (a stage scene never draws one, KI-450): never a silent pass. A channel that tags keeps it.
    expect(legend(spoken, '2.1:end', [CAPTION])).toEqual(missing);
    expect(legend(tag, '2.1:end', [CAPTION])).toEqual([]);
    // The same words with a hedge pass.
    expect(legend(film('history', { '2.1': 'Legend has it the harbourmaster, Elias Brandt, ordered the warehouses opened.' }, { spoken: true }), '2.1:end')).toEqual([]);
  });

  it('a saved version is checked the same way (a re-check, an edit)', () => {
    const p = plan(spoken, [{ to: '1.3:end' }, { to: '2.1:end' }, { to: '2.2:end', treatment: 'CINEMATIC_RECONSTRUCTION', shots: [{ claims: [{ claimKey: 'H4', role: 'CONTEXT' }], spec: { uncertaintyDevice: 'LABELLED_LEGEND', overlays: [LABEL] } }] }, { to: '⟨end⟩' }], [MIRA, BRANDT]);
    expect(checkStoryboard(p, spoken).filter((f) => f.kind === 'DEVICE_UNREALIZED')).toEqual([]);
    const unhedged = film('history', { '2.2': 'Smugglers started the fire. The archives do not support it.' }, { spoken: true });
    expect(checkStoryboard(p, unhedged).filter((f) => f.kind === 'DEVICE_UNREALIZED').map((f) => f.ref)).toEqual(['SH003']);
    expect(checkStoryboard(p, { ...unhedged, spoken: false }).filter((f) => f.kind === 'DEVICE_UNREALIZED')).toEqual([]);
  });
});

describe('COMPETING_VERSIONS: two accounts in the beat, a caption naming two, or on a channel that marks in words, the words over the shot (KI-596)', () => {
  /** History's beat over 2.2, one shot that gives one account (its claim as context only) and declares competing versions. */
  const versions = (facts: StoryboardFacts) =>
    blocking(plan(facts, [{ to: '1.3:end' }, { to: '2.1:end' }, { to: '2.2:end', treatment: 'CINEMATIC_RECONSTRUCTION', shots: [{ claims: [{ claimKey: 'H4', role: 'CONTEXT' }], spec: { uncertaintyDevice: 'COMPETING_VERSIONS' } }] }, { to: '⟨end⟩' }], [MIRA, BRANDT]), 'DEVICE_UNREALIZED');

  it('a channel that tags: one account and no caption is refused, whatever the words', () => {
    expect(versions(film('history', { '2.2': 'Accounts differ on who started the fire.' }))).toEqual(['SH003 declares COMPETING_VERSIONS, but the beat shows only one account, and no caption names two']);
  });

  it('a channel that marks in words: the words saying the accounts differ are the other version; plain words are not', () => {
    expect(versions(film('history', { '2.2': 'Accounts differ on who started the fire.' }, { spoken: true }))).toEqual([]);
    expect(versions(film('history', { '2.2': 'Others say the harbourmaster started the fire.' }, { spoken: true }))).toEqual([]);
    expect(versions(film('history', { '2.2': 'Smugglers started the fire.' }, { spoken: true }))).toEqual([
      'SH003 declares COMPETING_VERSIONS, but the beat shows only one account, and the narration over it does not say that the accounts differ ("the accounts differ", "others say", "it is disputed", "reportedly"), and the channel marks it in words (no label is drawn)',
    ]);
  });
});

describe('UNCERTAINTY_MARKED: a map, timeline or diagram of uncertain material', () => {
  const LABEL = { kind: 'RECONSTRUCTION_LABEL' as const, text: 'Reconstruction', reason: 'test', claimKeys: [], auto: false };
  /** Investigation's 2.1 ("Witnesses disagree …"), drawn as a diagram with no device. */
  const diagram = (facts: StoryboardFacts, overlays: (typeof LABEL)[] = []) =>
    blocking(plan(facts, [{ to: '1.2:end' }, { to: '2.1:end', treatment: 'DIAGRAM', shots: [{ claims: [{ claimKey: 'I2', role: 'CONTEXT' }], spec: { overlays } }] }, { to: '⟨end⟩' }]), 'UNCERTAIN_AS_FACT');
  const plain = { '2.1': 'The captain was not on the bridge.' };

  it('a channel that tags: a device, a caption or the label, as before', () => {
    expect(diagram(film('investigation', plain))).toEqual(['SH002: a DIAGRAM of uncertain material marks what is uncertain (a device or a caption)']);
    expect(diagram(film('investigation', plain), [LABEL])).toEqual([]);
  });

  it('a channel that marks in words: the words over it, never the label or a caption', () => {
    expect(diagram(domainFilm('investigation', { spoken: true }).facts)).toEqual([]);
    expect(diagram(domainFilm('investigation', { spoken: true }).facts, [LABEL])).toEqual([]);
    const unmarked = [
      'SH002: a DIAGRAM of uncertain material marks what is uncertain (a device, or the words over it): the narration over it does not say that it is uncertain ("probably", "reportedly", "nobody knows", "the accounts differ"), and the channel marks it in words (no label is drawn)',
    ];
    expect(diagram(film('investigation', plain, { spoken: true }), [LABEL])).toEqual(unmarked);
    expect(diagram(film('investigation', plain, { spoken: true }))).toEqual(unmarked);
    // A caption does not stand in for the words either; a channel that tags keeps it as its marking.
    const CAPTION = { ...LABEL, kind: 'CAPTION' as const };
    expect(diagram(film('investigation', plain, { spoken: true }), [CAPTION] as never)).toEqual(unmarked);
    expect(diagram(film('investigation', plain), [CAPTION] as never)).toEqual([]);
  });
});

describe('a chart of uncertain or reconstructed data (KI-977)', () => {
  const CAPTION = { kind: 'CAPTION' as const, text: 'Estimates differ', reason: 'test', claimKeys: [], auto: false };
  const spec = (claimKey: string, overlays: (typeof CAPTION)[]) => ({ overlays, dataSpec: { chartType: 'COMPARISON' as const, title: 'A comparison (test)', items: [{ label: 'One side (test)', figure: null, date: null, place: null, claimKey }], note: '' } });
  /** Science's 2.1 ("Scientists still disagree …"): uncertain, so its chart shows ranges (RANGES_CAPTIONED). */
  const ranges = (facts: StoryboardFacts, overlays: (typeof CAPTION)[] = []) =>
    blocking(plan(facts, [{ to: '1.2:end' }, { to: '2.1:end', treatment: 'DATA_VISUALIZATION', shots: [{ claims: [{ claimKey: 'L2', role: 'DATA' }], spec: spec('L2', overlays) }] }, { to: '⟨end⟩' }]), 'UNCERTAIN_AS_FACT');
  /** Business's 1.2: a reconstruction, so its data is hedged (HEDGED_DATA). */
  const hedged = (facts: StoryboardFacts, overlays: (typeof CAPTION)[] = []) =>
    blocking(plan(facts, [{ to: '1.1:end' }, { to: '1.2:end', treatment: 'DATA_VISUALIZATION', shots: [{ claims: [{ claimKey: 'B4', role: 'DATA' }], spec: spec('B4', overlays) }] }, { to: '⟨end⟩' }]), 'UNCERTAIN_AS_FACT').filter((d) => d.includes('hedged caption'));

  it('a channel that tags: a caption, as before, whatever is heard', () => {
    expect(ranges(domainFilm('science').facts)).toEqual(['SH002: uncertain data shows its ranges or competing series with a caption']);
    expect(ranges(domainFilm('science').facts, [CAPTION])).toEqual([]);
    const said = film('business', { '1.2': 'She reportedly showed perhaps forty devices on the table.' });
    expect(hedged(said)).toEqual(['SH002: reconstructed data needs a hedged caption']);
    expect(hedged(said, [CAPTION])).toEqual([]);
  });

  it('a channel that marks in words: the hedge heard over it is enough, and without one the finding stands as it did', () => {
    expect(ranges(domainFilm('science', { spoken: true }).facts)).toEqual([]);
    const flat = film('science', { '2.1': 'The lake was measured in three places that year.' }, { spoken: true });
    expect(ranges(flat)).toEqual(['SH002: uncertain data shows its ranges or competing series with a caption, or has words over it that say it is uncertain']);
    expect(ranges(flat, [CAPTION])).toEqual([]);
    expect(hedged(film('business', { '1.2': 'She reportedly showed perhaps forty devices on the table.' }, { spoken: true }))).toEqual([]);
    expect(hedged(film('business', { '1.2': 'She showed forty devices on the table.' }, { spoken: true }))).toEqual(['SH002: reconstructed data needs a hedged caption, or words over it that say it is uncertain']);
  });
});

describe('FICTION_LABEL_MISSING: the fictional device the script promised to label', () => {
  /** History's plan: Mira (1.3) gets the automatic fiction label; `drop` takes it off the saved rows. */
  const check = (facts: StoryboardFacts, drop: boolean) => {
    const p = plan(facts, [
      { to: '1.2:end', treatment: 'CINEMATIC_RECONSTRUCTION', shots: [{ to: '1.1:end', treatment: 'TEXT_ON_SCREEN' }, { claims: [{ claimKey: 'H1', role: 'DEPICTS' }] }] },
      { to: '1.3:end', treatment: 'CINEMATIC_RECONSTRUCTION', shots: [{ subjects: [{ subjectKey: 'CS01', detail: detail('runs with a bucket') }], claims: [{ claimKey: 'H5', role: 'CONTEXT' }] }] },
      { to: '⟨end⟩', treatment: 'ENVIRONMENT' },
    ], [MIRA, BRANDT]);
    const rows = structuredClone(p);
    if (drop) rows.shots[2]!.direction.overlays = [];
    return checkStoryboard(rows, facts).filter((f) => f.kind === 'FICTION_LABEL_MISSING').map((f) => f.detail);
  };
  const unnamed = { '1.3': 'Mira, a dock worker, runs along the quay with a bucket. Smoke fills the warehouses.' };

  it('a channel that tags: the label on a shot over the block, as before', () => {
    expect(check(domainFilm('history').facts, false)).toEqual([]);
    expect(check(domainFilm('history').facts, true)).toEqual(['The script labels the fictional device in 1.3 on screen, and no shot over it carries the label']);
    expect(check(film('history', unnamed), false)).toEqual([]);
  });

  it('a channel that marks in words: "a dock worker we imagine" says it; without such words the finding stands, label or not', () => {
    expect(check(domainFilm('history', { spoken: true }).facts, true)).toEqual([]);
    const missing = ['The script introduces the fictional device in 1.3, and the channel marks it in words (no label is drawn), but no narration over a shot of it says it is imagined or made up ("picture this", "imagine", "let\'s say")'];
    expect(check(film('history', unnamed, { spoken: true }), false)).toEqual(missing);
    expect(check(film('history', unnamed, { spoken: true }), true)).toEqual(missing);
  });
});

describe("the spoken rule in the storyboard's prompts (a channel's visual.honestyLabels 'spoken', SW-039)", () => {
  const history = visualPreset('cinematic-history')!.config;
  it('is said to the planning calls only when asked, after the people rule, and nothing else of the prompts changes', () => {
    for (const build of [beatsSystemPrompt, shotsSystemPrompt, repairSystemPrompt]) {
      const people = build(history, 'illustrated true-story documentary', true);
      expect(build(history, 'illustrated true-story documentary', true, false)).toBe(people);
      expect(people).not.toContain('HONESTY IN WORDS');
      const both = build(history, 'illustrated true-story documentary', true, true);
      // What the stage draws stays last (KI-977): it overrides what is above it.
      expect(both).toBe(people.replace(`\n\n${STAGE}`, `\n\n${SPOKEN}\n\n${STAGE}`));
      expect(both).toContain(SPOKEN);
      expect(build(history, 'documentary')).not.toContain('HONESTY IN WORDS');
    }
    for (const w of ['No label is drawn on the picture', 'code checks the words', 'the whole sentences its words belong to', '"Illustration" label']) expect(SPOKEN).toContain(w);
    expect(STORYBOARD_SPOKEN_VERSION).toBe('spoken-1');
  });
});
