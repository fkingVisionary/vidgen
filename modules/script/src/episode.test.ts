import { DEFAULT_DELIVERY, PRESENTER_EXPRESSIONS, PRESENTER_POSES, Rubric, ScriptVisual, spokenWordCount, type EpisodeMediaContract, type EpisodeScriptMeta, type ScriptBlockClass } from '@docengine/core';
import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { EvidenceBase } from '@docengine/story/shared';
import { fakeEvidenceInput } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { allBlocks, type DraftBlock, type DraftSection, type ScriptDraft } from './draft.ts';
import { EPISODE_SCRIPT_RUBRIC } from './episode-rubric.ts';
import { FRAME_STYLE_OVERRIDE, episodeFactCheckSystemPrompt, episodeRepairSystemPrompt, episodeWriterSystemPrompt } from './episode-prompts.ts';
import {
  applyFramePatch,
  checkCitations,
  checkClaimKeys,
  checkFramingFigures,
  checkParts,
  checkSourcing,
  checkSpoilers,
  checkWordBudget,
  checkWording,
  calendarDates,
  DEFAULT_EPISODE_SCRIPT_CONFIG,
  episodeConfigOf,
  episodeJobInput,
  estimatedPayoffBlockKeys,
  framePrechecks,
  frameReport,
  frameRulesOf,
  keepRepair,
  lowEnd,
  payoffBlockKeys,
  refuseFrameInput,
  runEpisodeScript,
  sectionWordCount,
  spokenNumbers,
  storyClaimSets,
  validateFrame,
  wordBudget,
  type FrameCheckBlock,
  type FrameCheckSection,
  type FrameRules,
  type FrameRulesContext,
} from './episode.ts';
import { DEFAULT_SCRIPT_CONFIG } from './config.ts';
import type { FactCheckOutput } from './schemas.ts';
import { fixtureDraft } from './testing.ts';

const framing = (text: string): FrameCheckBlock => ({ text, infoClass: 'FRAMING', claimKeys: [] });
const doc = (text: string, claimKeys: string[]): FrameCheckBlock => ({ text, infoClass: 'DOCUMENTED', claimKeys });
const unc = (text: string, claimKeys: string[]): FrameCheckBlock => ({ text, infoClass: 'UNCERTAIN', claimKeys });
const section = (key: string, seq: number, blocks: FrameCheckBlock[]): FrameCheckSection => ({ seq, key, blocks });
const words = (n: number) => `${Array.from({ length: n }, () => 'word').join(' ')}.`;

/** The synthetic tulip dossier as story S1 of an episode. */
const union = EvidenceBase.union([{ prefix: 'S1', base: new EvidenceBase(fakeEvidenceInput()) }]);

describe('word budgets', () => {
  it("turn a part's planned seconds into spoken words at 2.5 a second (the Say What? format's parts)", () => {
    expect(wordBudget({ min: 30, max: 60 })).toEqual({ min: 75, max: 150, target: 113 });
    expect(wordBudget({ min: 20, max: 40 })).toEqual({ min: 50, max: 100, target: 75 });
    expect(wordBudget({ min: 5, max: 15 })).toEqual({ min: 12, max: 37, target: 25 });
    expect(wordBudget({ min: 45, max: 90 })).toEqual({ min: 112, max: 225, target: 169 });
    // When the stories ran long, the writer aims a quarter of the way up.
    expect(lowEnd(wordBudget({ min: 30, max: 60 }))).toBe(94);
  });

  it('a miss of up to 15% of the bound is a warning; more is a problem', () => {
    const budget = { min: 100, max: 200, target: 150 };
    const intro = (n: number) => section('INTRO', 2, [framing(words(n))]);
    expect(checkWordBudget(intro(100), budget)).toBeNull();
    expect(checkWordBudget(intro(200), budget)).toBeNull();
    expect(checkWordBudget(intro(230), budget)).toMatchObject({ kind: 'WORDS', severity: 'WARNING', section: 2, part: 'INTRO', ref: null });
    expect(checkWordBudget(intro(231), budget)).toMatchObject({ kind: 'WORDS', severity: 'PROBLEM', detail: 'Section 2 (INTRO): 231 words for a budget of 100–200 (16% over the maximum): cut it to about 150 words' });
    expect(checkWordBudget(intro(85), budget)).toMatchObject({ severity: 'WARNING' });
    expect(checkWordBudget(intro(84), budget)).toMatchObject({ severity: 'PROBLEM', detail: expect.stringContaining('16% under the minimum): bring it to about 150 words') });
  });

  it('counts the words as they are spoken: a figure as it is read aloud', () => {
    expect(sectionWordCount(section('T1', 3, [framing('A bulb.'), doc('In 1637 it fetched 90,000 guilders.', ['S1:C003'])]))).toBe(2 + spokenWordCount('In 1637 it fetched 90,000 guilders.'));
    expect(spokenWordCount('In 1637 it fetched 90,000 guilders.')).toBe(9);
  });
});

describe('the frame checks', () => {
  it("the spoiler rule: no part that plays before a story cites its payoff claim; the conclusion may cite any", () => {
    // COLD_OPEN · INTRO · S1 · T1 · S2 · T2 · S3 · CONCLUSION: the stories that play after each part.
    const payoff = new Set(['S1:C005', 'S2:C005']);
    const cold = section('COLD_OPEN', 1, [doc('A tease (test).', ['S2:C001']), doc('The answer (test).', ['S2:C001', 'S2:C005'])]);
    expect(checkSpoilers(cold, payoff, ['S1', 'S2', 'S3'])).toEqual([
      { kind: 'SPOILER', severity: 'PROBLEM', section: 1, part: 'COLD_OPEN', ref: '1.2', detail: "Section 1 (COLD_OPEN), block 1.2: cites S2:C005, S2's payoff (told in the last 20% of its narration), before the story plays: tease without giving it away" },
    ]);
    const answer = (key: string, seq: number, claimKeys: string[]) => section(key, seq, [doc('The answer (test).', claimKeys)]);
    // The introduction, and every transition up to and including the one into S2 (T1: S1 → S2), play before S2.
    expect(checkSpoilers(answer('INTRO', 2, ['S2:C005']), payoff, ['S1', 'S2', 'S3']).map((f) => [f.kind, f.ref])).toEqual([['SPOILER', '2.1']]);
    expect(checkSpoilers(answer('T1', 3, ['S2:C005']), payoff, ['S2', 'S3']).map((f) => [f.kind, f.ref])).toEqual([['SPOILER', '3.1']]);
    expect(checkSpoilers(answer('INTRO', 2, ['S1:C005', 'S2:C005']), payoff, ['S1', 'S2', 'S3'])[0]!.detail).toContain('cites S1:C005, S2:C005, the payoffs of S1 and S2 (told');
    // Once a story has played, a transition may carry its payoff (T1 lands S1's; T2, S2's); the conclusion, any.
    expect(checkSpoilers(answer('T1', 3, ['S1:C005']), payoff, ['S2', 'S3'])).toEqual([]);
    expect(checkSpoilers(answer('T2', 4, ['S2:C005']), payoff, ['S3'])).toEqual([]);
    expect(checkSpoilers(answer('CONCLUSION', 5, ['S1:C005', 'S2:C005']), payoff, [])).toEqual([]);
  });

  it("an unresolved claim key: every key names a claim its story's approved script cites", () => {
    const resolvable = new Set(['S1:C001', 'S2:C001']);
    const found = checkClaimKeys(section('T1', 3, [doc('A fact (test).', ['S1:C001', 'S2:C009', 'C001'])]), resolvable);
    expect(found.map((f) => [f.kind, f.severity, f.section, f.ref])).toEqual([
      ['CLAIM_KEY', 'PROBLEM', 3, '3.1'],
      ['CLAIM_KEY', 'PROBLEM', 3, '3.1'],
    ]);
    expect(found[0]!.detail).toBe('Section 3 (T1), block 3.1: "S2:C009" is not a claim story S2\'s approved script cites');
    expect(found[1]!.detail).toBe('Section 3 (T1), block 3.1: "C001" is not a story claim key ("S2:C014": the story key, a colon, the claim key)');
  });

  it("a figure without a claim: a figure, a date or a name is in the evidence of a claim its block cites", () => {
    expect(checkSourcing(section('CONCLUSION', 5, [doc('In Alkmaar, in 1637, the bulbs sold for 90,000 guilders.', ['S1:C003'])]), union)).toEqual([]);
    const loose = checkSourcing(section('CONCLUSION', 5, [doc('In Alkmaar, in 1637, the bulbs sold for 95,000 guilders.', ['S1:C003'])]), union);
    expect(loose).toEqual([{ kind: 'UNSOURCED', severity: 'PROBLEM', section: 5, part: 'CONCLUSION', ref: '5.1', detail: 'Section 5 (CONCLUSION), block 5.1: "95,000" is in no claim the block cites ("In Alkmaar, in 1637, the bulbs sold for 95,000 guilders.")' }]);
    // The right figure from another claim is still unsourced: it must be a claim the block cites.
    expect(checkSourcing(section('T1', 3, [doc('The bulbs sold for 90,000 guilders.', ['S1:C001'])]), union).map((f) => f.kind)).toEqual(['UNSOURCED']);
    // A name no cited claim gives; the presenter's own words (the channel's name, its tagline) need none.
    const names = checkSourcing(section('T1', 3, [doc('Then Jan Testbroek met Pieter Graanhout in Alkmaar.', ['S1:C004'])]), union);
    expect(names.map((f) => f.detail)).toEqual(['Section 3 (T1), block 3.1: the names "Pieter", "Graanhout" are in no claim the block cites ("Then Jan Testbroek met Pieter Graanhout in Alkmaar.")']);
    expect(checkSourcing(section('INTRO', 2, [framing('Hello, and welcome to Say What?')]), union).map((f) => f.kind)).toEqual(['UNSOURCED']);
    expect(checkSourcing(section('INTRO', 2, [framing('Hello, and welcome to Say What?')]), union, ['Say What?'])).toEqual([]);
  });

  it("FRAMING with a figure: the presenter's own lines carry no figures, numbers or dates, but the story count", () => {
    const intro = section('INTRO', 2, [framing('Welcome back (test).'), framing('Tonight: 90,000 guilders for a flower, in 1637.')]);
    expect(checkFramingFigures(intro)).toEqual([
      { kind: 'FRAMING_FIGURE', severity: 'PROBLEM', section: 2, part: 'INTRO', ref: '2.2', detail: 'Section 2 (INTRO), block 2.2: a FRAMING block says "90,000", "1637": framing carries no figures, numbers or dates (say it in a DOCUMENTED or UNCERTAIN block that cites its claim, or cut it)', count: 2 },
    ]);
    // Every number, small or spelled out, and every date; the number of stories is the presenter's own.
    const said = (text: string, storyCount?: number) => checkFramingFigures(section('INTRO', 2, [framing(text)]), [], storyCount).map((f) => f.detail.replace(/^.*a FRAMING block says (.*): framing.*$/, '$1'));
    expect(said('On 3 May, nineteen florists met in 7 taverns.', 3)).toEqual(['"3 May", "nineteen", "7"']);
    expect(said('Three stories and 5 surprises.', 3)).toEqual(['"5"']);
    expect(said('Three stories tonight.', 3)).toEqual([]);
    expect(said('Three stories tonight.')).toEqual(['"Three"']);
    expect(said('Our first story is one of the strangest I know.', 3)).toEqual([]);
    // The common number idioms say no figure; the same words with any other number do.
    for (const line of ['One in a million.', 'A hundred years later…', 'It was a million to one.', 'A thousand times no.', 'Nine times out of ten, it is a mistake.', 'I am a hundred percent sure.', 'Not in a million years.', 'Two of a kind.', 'I was in two minds about this one.', 'You learn a thing or two.', 'They were on cloud nine.', 'A picture is worth a thousand words.']) {
      expect(said(line, 3), line).toEqual([]);
    }
    expect(said('One in five buyers lost everything.', 3)).toEqual(['"five"']);
    expect(said('Two hundred years later, the bulbs were forgotten.', 3)).toEqual(['"Two hundred"']);
    expect(said('The horse started at a hundred to one.', 3)).toEqual(['"a hundred"']);
    expect(said('Nine out of ten florists lost money.', 3)).toEqual(['"Nine", "ten"']);
    // A cited block's figures are the sourcing check's.
    expect(checkFramingFigures(section('INTRO', 2, [doc('It sold for 90,000 guilders.', ['S1:C003'])]))).toEqual([]);
    // Sourcing does not report a FRAMING block's figures again.
    expect(checkSourcing(intro, union)).toEqual([]);
  });

  it('sourcing reads every number, date and name a frame says: digits of any size, spelled-out numbers, dates, and a name that opens a sentence', () => {
    const own = ['Say What?', 'That Actually Happened.', 'Things that refused to behave', 'Three true stories of things that refused to behave.', 'The Clock That Ran Backwards'];
    const found = (b: FrameCheckBlock) => checkSourcing(section('T1', 3, [b]), union, own, 3).map((f) => f.detail.replace(/^Section 3 \(T1\), block 3\.1: /, ''));
    // S1:C002 (trading in taverns, florists' colleges) gives no name, number or date.
    expect(found(doc('Rembrandt bought a bulb in a tavern.', ['S1:C002']))).toEqual(['the name "Rembrandt" is in no claim the block cites ("Rembrandt bought a bulb in a tavern.")']);
    expect(found(doc('In a tavern, Rembrandt bought a bulb.', ['S1:C002']))).toEqual(['the name "Rembrandt" is in no claim the block cites ("In a tavern, Rembrandt bought a bulb.")']);
    expect(found(doc('On 3 May, trading moved into the taverns.', ['S1:C002']))).toEqual(['"3 May" is in no claim the block cites ("On 3 May, trading moved into the taverns.")']);
    expect(found(doc('Nineteen colleges met in 7 taverns.', ['S1:C002']))).toEqual(['"Nineteen", "7" are in no claim the block cites ("Nineteen colleges met in 7 taverns.")']);
    // A name another claim gives (S1:C004's innkeeper), opening a sentence.
    expect(found(doc('Testbroek kept a tavern.', ['S1:C002']))).toEqual(['the name "Testbroek" is in no claim the block cites ("Testbroek kept a tavern.")']);
    // The cited claims' numbers, dates and names, in digits or in words; the presenter's own words.
    expect(found(doc('In Alkmaar, on 5 February 1637, the bulbs fetched ninety thousand guilders.', ['S1:C003']))).toEqual([]);
    expect(found(doc('Prices rose sharply between November 1636 and January 1637.', ['S1:C020']))).toEqual([]);
    expect(found(doc('Jan Testbroek kept a tavern.', ['S1:C004']))).toEqual([]);
    expect(found(doc('On 5 May 1637, the bulbs fetched 90,000 guilders.', ['S1:C003']))).toEqual(['"5 May 1637" is in no claim the block cites ("On 5 May 1637, the bulbs fetched 90,000 guilders.")']);
    for (const line of ['Three stories tonight.', 'Our first story begins in a tavern.', 'It is one of the strangest stories I know.', "Tonight's theme: Things that refused to behave.", 'Our first story is called The Clock That Ran Backwards.', 'Hello, and welcome to Say What? That Actually Happened.']) {
      expect(found(framing(line)), line).toEqual([]);
    }
  });

  it("a sentence's first word, in any block, a presenter's line included: a name the dossiers know, or one a person's verb follows; never a common noun", () => {
    const found = (b: FrameCheckBlock) => checkSourcing(section('CONCLUSION', 5, [b]), union).map((f) => f.detail.replace(/^Section 5 \(CONCLUSION\), block 5\.1: /, ''));
    // Sound presenter lines, whatever verb follows the noun (S1:C002 gives no name, number or date).
    for (const line of ['Greed won.', 'Luck ran out.', 'Fortune smiled on nobody.', 'Nature took its course.', 'Word got out.', 'Trouble began with a flower.', 'History made fools of them.', 'Money talks.', 'Reason left the room.']) {
      expect(found(framing(line)), line).toEqual([]);
      expect(found(doc(line, ['S1:C002'])), line).toEqual([]);
    }
    // A real unsourced name fails in any tense and in any block: where facts are stated, and in a presenter's line,
    // where code is all that judges a fact checker's own edit (applyFramePatch); a name the dossiers know (S1:C004's
    // innkeeper) too.
    expect(found(doc('Rembrandt bought a bulb in a tavern.', ['S1:C002']))).toEqual(['the name "Rembrandt" is in no claim the block cites ("Rembrandt bought a bulb in a tavern.")']);
    expect(found(unc('Rembrandt walks into a tavern, reportedly.', ['S1:C002']))).toEqual(['the name "Rembrandt" is in no claim the block cites ("Rembrandt walks into a tavern, reportedly.")']);
    for (const [line, name] of [
      ['Rembrandt bought a bulb in a tavern.', 'Rembrandt'],
      ['Rembrandt walks into a tavern.', 'Rembrandt'],
      ['Rembrandt feared the worst.', 'Rembrandt'],
      ['Vermeer lost everything.', 'Vermeer'],
    ] as const) {
      expect(found(framing(line)), line).toEqual([`the name "${name}" is in no claim the block cites ("${line}")`]);
    }
    expect(found(framing('Testbroek kept a tavern.'))).toEqual(['the name "Testbroek" is in no claim the block cites ("Testbroek kept a tavern.")']);
    // Inside a sentence, a capitalised word is a name in any block.
    expect(found(framing('Then Pieter Graanhout won.'))).toEqual(['the names "Pieter", "Graanhout" are in no claim the block cites ("Then Pieter Graanhout won.")']);
  });

  it('numbers as they are said: digits of any size, spelled-out numbers, but not a lone "one", an ordinal or a fraction', () => {
    const values = (text: string) => spokenNumbers(text).map((n) => [n.text, n.value]);
    expect(values('7 taverns, 5,500 guilders and 5.500 more')).toEqual([['7', 7], ['5,500', 5500], ['5.500', 5500]]);
    expect(values('Nineteen colleges and forty-one days')).toEqual([['Nineteen', 19], ['forty-one', 41]]);
    expect(values('a hundred and twenty bulbs, ninety thousand guilders, five thousand five hundred more')).toEqual([['a hundred and twenty', 120], ['ninety thousand', 90000], ['five thousand five hundred', 5500]]);
    expect(values('one of the strangest, no one, the first half, one hundred')).toEqual([['one hundred', 100]]);
    expect(values('two three, two and three')).toEqual([['two', 2], ['three', 3], ['two', 2], ['three', 3]]);
  });

  it('dates as they are said: a day and a month, a month and a year, or all three', () => {
    const keys = (text: string) => calendarDates(text).map((d) => [d.text, d.keys]);
    expect(keys('On 3 May, on the 3rd of May 1637, on May 3, 1637')).toEqual([
      ['3 May', ['3 may']],
      ['3rd of May 1637', ['3 may', 'may 1637']],
      ['May 3, 1637', ['3 may', 'may 1637']],
    ]);
    expect(keys('In the first week of February 1637, and on 5 Feb 1637')).toEqual([
      ['February 1637', ['february 1637']],
      ['5 Feb 1637', ['5 february', 'february 1637']],
    ]);
    // "may" is a verb; a month needs its capital and a day or a year.
    expect(keys('It may rain in May.')).toEqual([]);
  });

  it('a fact cites its claims; DOCUMENTED rests on ESTABLISHED claims only, and a FRAMING line cites none', () => {
    const t1 = section('T1', 3, [
      doc('Prices collapsed (test).', []),
      doc('A bulb was offered for 5,500 guilders.', ['S1:C009']),
      unc('Reportedly, a bulb was offered for 5,500 guilders.', ['S1:C009']),
      framing('What a story (test).'),
      { text: 'Many people were ruined, and the Dutch economy suffered a severe shock.', infoClass: 'FRAMING', claimKeys: ['S1:C010'] },
    ]);
    expect(checkCitations(t1, union).map((f) => [f.kind, f.severity, f.ref])).toEqual([
      ['UNCITED', 'PROBLEM', '3.1'],
      ['CLASS', 'PROBLEM', '3.2'],
      ['CLASS', 'PROBLEM', '3.5'],
    ]);
    expect(checkCitations(t1, union)[1]!.detail).toContain('cites S1:C009 (DISPUTED): say it as its verdict allows, as UNCERTAIN');
    expect(checkCitations(t1, union)[2]!.detail).toBe("Section 3 (T1), block 3.5: a FRAMING block cites S1:C010: framing states no facts (make it DOCUMENTED or UNCERTAIN, worded as its claims' verdicts allow, or cut the facts)");
    // A DOCUMENTED block on a MYTH claim.
    expect(checkCitations(section('T1', 3, [doc('A sailor ate a Semper Augustus bulb, thinking it was an onion.', ['S1:C011'])]), union).map((f) => [f.kind, f.severity])).toEqual([['CLASS', 'PROBLEM']]);
  });

  it("the words keep to the evidence (SAY_WHAT.md §5): uncertainty worded as its verdict requires, quotations verified, no invented thoughts", () => {
    const found = (b: FrameCheckBlock) => checkWording(section('CONCLUSION', 5, [b]), union, ['Say What?', 'That Actually Happened.']).map((f) => `${f.kind}/${f.severity}: ${f.detail.replace(/^Section 5 \(CONCLUSION\), block 5\.1: /, '')}`);
    // S1:C009 is DISPUTED, S1:C010 and S1:C011 MYTHs, S1:C008 PROBABLE; S1:C004 is ESTABLISHED, with two verified quotations.
    expect(found(unc('A single Semper Augustus bulb was offered for 5,500 guilders.', ['S1:C009']))).toEqual(['WORDING/PROBLEM: S1:C009 is DISPUTED but the narration does not say it is disputed']);
    expect(found(unc('A sailor ate a Semper Augustus bulb, mistaking it for an onion.', ['S1:C011']))).toEqual(['WORDING/PROBLEM: S1:C011 is a MYTH but the narration does not frame it as the popular story or legend']);
    expect(found(doc('In Alkmaar, the innkeeper Jan Testbroek wrote: "I leave my bulbs to my children, and may they never sell them."', ['S1:C004']))).toEqual([
      'QUOTE/PROBLEM: "I leave my bulbs to my children, and may they never sell them." is in quotation marks but is not a verified quotation of the claims the block cites: quote the record word for word, attributed, or say it without quotation marks',
    ]);
    expect(found({ text: 'Many people were ruined, and the Dutch economy suffered a severe shock.', infoClass: 'FRAMING', claimKeys: ['S1:C010'] })).toEqual([
      'WORDING/PROBLEM: S1:C010 is a MYTH but the narration does not frame it as the popular story or legend (and a myth is told in an UNCERTAIN block, not FRAMING)',
    ]);
    expect(found(doc('A sailor ate a Semper Augustus bulb, thinking it was an onion.', ['S1:C011']))).toEqual([
      'WORDING/PROBLEM: S1:C011 is a MYTH but the narration does not frame it as the popular story or legend (and a myth is told in an UNCERTAIN block, not DOCUMENTED)',
    ]);
    expect(found(unc('In court, Cornelis Proefman felt sick with shame, and he regretted every one of those 1,200 guilders.', ['S1:C008']))).toEqual([
      'WORDING/PROBLEM: S1:C008 is PROBABLE but the narration does not hedge it ("records suggest", "probably", "it appears")',
      'INTERIORITY/PROBLEM: "In court, Cornelis Proefman felt sick with shame, and he regretted every one of those 1,2…" gives someone a thought, feeling or motive no source records: say what the record shows, or that nobody knows',
    ]);
    // Worded as the verdicts allow; a verified quotation, attributed; the presenter's own words; a thought nobody knows.
    for (const b of [
      unc('Some say a single Semper Augustus bulb was offered for 5,500 guilders, though historians dispute the figure.', ['S1:C009']),
      unc('The legend goes that a sailor ate a Semper Augustus bulb, mistaking it for an onion.', ['S1:C011']),
      unc('Records suggest Cornelis Proefman paid 1,200 guilders, and nobody knows what he thought of it.', ['S1:C008']),
      doc('The auction notice read: "the estate of Jan Testbroek, innkeeper, for his orphans."', ['S1:C004']),
      framing('Our story ends the way they all do here: "That Actually Happened."'),
      framing('Some stories sound made up. This one is on the record.'),
    ]) {
      expect(found(b), b.text).toEqual([]);
    }
    // The presenter, named in the channel profile with its aliases, speaks for themself; a person of the story does not.
    const hosted = (b: FrameCheckBlock, presenter = ['Professor Quill', 'the Professor']) => checkWording(section('INTRO', 2, [b]), union, ['Professor Quill', 'the Professor'], presenter).map((f) => f.kind);
    expect(hosted(framing('Professor Quill thinks you will love this one.'))).toEqual([]);
    expect(hosted(framing('Tonight the Professor hopes you stay for all three.'))).toEqual([]);
    expect(hosted(framing('Professor Quill thinks you will love this one.'), [])).toEqual(['INTERIORITY']);
    expect(hosted(doc('In Alkmaar, Jan Testbroek thought his bulbs were worth a fortune.', ['S1:C004']))).toEqual(['INTERIORITY']);
    expect(hosted(doc('Professor Quill thinks Jan Testbroek feared the worst.', ['S1:C004']))).toEqual(['INTERIORITY']);
  });

  it('every part asked for, once; nothing outside the running order', () => {
    const parts = [
      { seq: 1, key: 'COLD_OPEN' },
      { seq: 2, key: 'INTRO' },
      { seq: 3, key: 'T1' },
      { seq: 4, key: 'CONCLUSION' },
    ];
    expect(checkParts(['COLD_OPEN', 'INTRO', 'T1', 'CONCLUSION'], parts)).toEqual([]);
    expect(checkParts(['COLD_OPEN', 'T1', 'T1', 'CONCLUSION', 'T7'], parts).map((f) => f.detail)).toEqual(['Section 2 (INTRO) is missing: write it', 'Section 3 (T1) is written 2 times: write it once', '"T7" is not a part of the running order (COLD_OPEN, INTRO, T1, CONCLUSION)']);
    // A revision of T1 alone: a part of the order it was not asked for is ignored, not reported.
    expect(checkParts(['T1', 'INTRO'], [{ seq: 3, key: 'T1' }], ['COLD_OPEN', 'INTRO', 'T1', 'CONCLUSION'])).toEqual([]);
  });

  it('validateFrame runs every check on the parts of the order it is given', () => {
    const rules: FrameRules = {
      parts: [
        { seq: 1, key: 'COLD_OPEN', words: { min: 3, max: 40, target: 20 }, ahead: ['S1'] },
        { seq: 2, key: 'INTRO', words: { min: 3, max: 40, target: 20 }, ahead: ['S1'] },
      ],
      resolvable: new Set(['S1:C003', 'S1:C005']),
      payoff: new Set(['S1:C005']),
      evidence: union,
      ownWords: ['Say What?', 'Professor Quill'],
      presenter: ['Professor Quill'],
    };
    const ok = [section('COLD_OPEN', 1, [doc('In Alkmaar, in 1637, the bulbs sold for 90,000 guilders.', ['S1:C003'])]), section('INTRO', 2, [framing('Hello, and welcome to Say What?'), framing('Professor Quill thinks you will love this one.')])];
    expect(validateFrame(ok, rules)).toEqual([]);
    expect(validateFrame(ok, { ...rules, presenter: [] }).map((f) => [f.kind, f.ref])).toEqual([['INTERIORITY', '2.2']]);
    const bad = [section('COLD_OPEN', 1, [doc('In the first week of February 1637 nobody came.', ['S1:C005'])]), section('INTRO', 2, [framing('Hello, and welcome to Say What? Tonight: 1637.')])];
    expect(validateFrame(bad, rules).map((f) => [f.kind, f.ref])).toEqual([
      ['SPOILER', '1.1'],
      ['FRAMING_FIGURE', '2.1'],
    ]);
  });
});

describe('payoff and tease-able claims', () => {
  it('the payoff blocks are those spoken in the last 20% of the measured narration', () => {
    const timeline = [
      { scriptBlock: { key: '1.1' }, endMs: 40_000, words: [{ startMs: 0 }, { startMs: 30_000 }] },
      // It ends after the cutoff (80 s), but no word of it starts there.
      { scriptBlock: { key: '1.2' }, endMs: 81_000, words: [{ startMs: 40_000 }, { startMs: 79_999 }] },
      { scriptBlock: { key: '2.1' }, endMs: 90_000, words: [{ startMs: 79_000 }, { startMs: 80_000 }] },
      // No word timings: an entry ending after the cutoff.
      { scriptBlock: { key: '2.2' }, endMs: 100_000, words: [] },
    ];
    expect([...payoffBlockKeys(timeline, 100_000)]).toEqual(['2.1', '2.2']);
  });

  it("without a narration, the blocks ending after 80% of the script's estimated duration", () => {
    const blocks = ['1.1', '1.2', '2.1', '2.2', '3.1', '3.2'].map((key) => ({ key, estimatedDurationSec: 50 }));
    expect([...estimatedPayoffBlockKeys(blocks)]).toEqual(['3.1', '3.2']);
    expect([...estimatedPayoffBlockKeys([{ key: '1.1', estimatedDurationSec: 10 }, { key: '1.2', estimatedDurationSec: 90 }])]).toEqual(['1.2']);
  });

  it("splits a story's cited claims: a claim a payoff block cites is a payoff claim, wherever else it is cited", () => {
    const blocks = [
      { key: '1.1', claimKeys: ['C001'] },
      { key: '1.2', claimKeys: ['C002', 'C004'] },
      { key: '2.1', claimKeys: ['C003', 'C005'] },
      { key: '2.2', claimKeys: ['C005', 'C006'] },
    ];
    const verdicts: Record<string, 'ESTABLISHED' | 'PROBABLE' | 'MYTH' | 'DISPUTED'> = { C001: 'ESTABLISHED', C002: 'PROBABLE', C003: 'ESTABLISHED', C004: 'MYTH', C005: 'ESTABLISHED', C006: 'DISPUTED' };
    expect(storyClaimSets(blocks, new Set(['2.2']), (k) => verdicts[k])).toEqual({
      cited: ['C001', 'C002', 'C004', 'C003', 'C005', 'C006'],
      payoff: ['C005', 'C006'],
      teaseable: ['C001', 'C002', 'C003'],
      other: ['C004'],
    });
  });
});

describe("a frame run's rules (frameRulesOf)", () => {
  it("names the presenter from the channel profile's presenter and its aliases, among the presenter's own words", () => {
    const c: FrameRulesContext = {
      parts: [{ seq: 2, key: 'INTRO', words: { min: 1, max: 60, target: 20 }, ahead: ['S1'] }],
      stories: [{ key: 'S1', title: 'The Tulip Crash', cited: ['C003', 'C005'], payoff: ['C005'] }],
      union,
      episode: { theme: 'Things that refused to behave', logline: 'Three true stories.' },
      channel: { name: 'Say What?', tagline: 'That Actually Happened.', presenter: { castKey: 'quill', name: 'Professor Quill', aliases: ['the Professor', ' Professor Quill '] } },
    };
    const rules = frameRulesOf(c);
    expect(rules.presenter).toEqual(['Professor Quill', 'the Professor']);
    expect(rules.ownWords).toEqual(['Say What?', 'That Actually Happened.', 'Professor Quill', 'the Professor', 'Things that refused to behave', 'Three true stories.', 'The Tulip Crash']);
    expect(rules).toMatchObject({ resolvable: new Set(['S1:C003', 'S1:C005']), payoff: new Set(['S1:C005']), storyCount: 1, evidence: union });
    // The presenter speaks for themself; a channel with no presenter in its profile has nobody to exempt.
    const intro = [section('INTRO', 2, [framing('Professor Quill thinks you will love this one.')])];
    expect(validateFrame(intro, rules)).toEqual([]);
    expect(validateFrame(intro, frameRulesOf({ ...c, channel: { ...c.channel, presenter: null } })).map((f) => f.kind)).toEqual(['UNSOURCED', 'INTERIORITY']);
  });
});

describe("the SCRIPT gate's pre-checks (framePrechecks)", () => {
  const meta: EpisodeScriptMeta = {
    episodeId: 'episode-test',
    orderVersion: 1,
    parts: [
      { seq: 1, key: 'COLD_OPEN', words: { min: 5, max: 30, target: 15 }, ahead: ['S1', 'S2'] },
      { seq: 2, key: 'INTRO', words: { min: 5, max: 30, target: 15 }, ahead: ['S1', 'S2'] },
      { seq: 3, key: 'T1', words: { min: 5, max: 10, target: 8 }, ahead: ['S2'] },
      { seq: 4, key: 'CONCLUSION', words: { min: 5, max: 30, target: 15 }, ahead: [] },
    ],
    stories: [
      { key: 'S1', projectId: 'p1', scriptId: 's1', scriptVersion: 2, voiceAssemblyId: 'a1', cited: ['C001', 'C005'], payoff: ['C005'] },
      { key: 'S2', projectId: 'p2', scriptId: 's2', scriptVersion: 1, voiceAssemblyId: null, cited: ['C001'], payoff: [] },
    ],
    ownWords: ['Say What?'],
  };
  const sections = [
    section('COLD_OPEN', 1, [doc('A tease that gives the whole ending away.', ['S1:C005'])]),
    section('INTRO', 2, [framing('Hello and welcome, there are 41 surprises waiting tonight.')]),
    // Eleven words for a maximum of ten: a 10% miss, a warning, which is no pre-check.
    section('T1', 3, [doc(words(11), ['S2:C001'])]),
    section('CONCLUSION', 4, [doc('And that is how the story really ended.', ['S2:C404'])]),
  ];

  it("reports the problems only, each with the section to send back: a spoiler, a figure in a framing line, an unresolved key", () => {
    expect(framePrechecks(meta, sections).map((f) => [f.kind, f.section, f.ref])).toEqual([
      ['SPOILER', 1, '1.1'],
      ['FRAMING_FIGURE', 2, '2.1'],
      ['CLAIM_KEY', 4, '4.1'],
    ]);
  });

  it('a part no answering fact check has covered is a problem of its section until one does', () => {
    expect(framePrechecks({ ...meta, unchecked: [2, 4] }, sections).filter((f) => f.kind === 'UNCHECKED').map((f) => [f.section, f.severity, f.detail])).toEqual([
      [2, 'PROBLEM', 'Section 2 (INTRO): no fact check that answered has covered it: approval waits until a fact check of this version answers (run a fact check, or make a new version)'],
      [4, 'PROBLEM', 'Section 4 (CONCLUSION): no fact check that answered has covered it: approval waits until a fact check of this version answers (run a fact check, or make a new version)'],
    ]);
    expect(framePrechecks({ ...meta, unchecked: [] }, sections).filter((f) => f.kind === 'UNCHECKED')).toEqual([]);
  });

  it("reads a framing line's numbers against the version's own words and number of stories", () => {
    const framed = (text: string) => framePrechecks(meta, [section('INTRO', 2, [framing(text)])]).filter((f) => f.kind === 'FRAMING_FIGURE').map((f) => f.ref);
    expect(framed('Two stories tonight, on Say What?')).toEqual([]);
    expect(framed('Three stories tonight.')).toEqual(['2.1']);
  });

  it('a budget missed by more than 15%, a missing part included', () => {
    const long = [...sections.slice(0, 2), section('T1', 3, [doc(words(12), ['S2:C001'])])];
    expect(framePrechecks(meta, long).filter((f) => f.kind === 'WORDS').map((f) => [f.section, f.detail])).toEqual([
      [3, 'Section 3 (T1): 12 words for a budget of 5–10 (20% over the maximum): cut it to about 8 words'],
      [4, 'Section 4 (CONCLUSION): 0 words for a budget of 5–30 (100% under the minimum): bring it to about 15 words'],
    ]);
  });
});

/** A frame draft's block and part, as a run assembles them. */
const block = (key: string, infoClass: ScriptBlockClass, claimKeys: string[], text: string): DraftBlock => ({
  key,
  text,
  generatedText: text,
  infoClass,
  beatIds: [],
  claimKeys,
  speakerId: null,
  speechKind: null,
  fictionalDevice: false,
  delivery: DEFAULT_DELIVERY,
  visual: { intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: '' },
  presentation: [],
  wordCount: spokenWordCount(text),
  estimatedDurationSec: 1,
  editedBy: null,
  editedAt: null,
  centralQuestion: null,
});
const part = (sequence: number, key: string, blocks: DraftBlock[]): DraftSection => ({ sequence, key, title: key, plan: null, reviewStatus: 'PENDING', editorNotes: null, reviewedBy: null, reviewedAt: null, targetDurationSec: 10, blocks, written: true });

describe("the fact checker's patch on a frame", () => {
  const draft: ScriptDraft = {
    sections: [
      part(1, 'COLD_OPEN', [block('1.1', 'FRAMING', [], 'Some stories sound made up (test).'), block('1.2', 'DOCUMENTED', ['S1:C003'], 'In Alkmaar, the bulbs sold for 95,000 guilders.')]),
      part(2, 'INTRO', [block('2.1', 'FRAMING', [], 'Hello, and welcome (test).')]),
    ],
    pronunciations: [],
  };
  const rules: FrameRules = {
    parts: [
      { seq: 1, key: 'COLD_OPEN', words: { min: 1, max: 60, target: 20 }, ahead: ['S1'] },
      { seq: 2, key: 'INTRO', words: { min: 1, max: 60, target: 20 }, ahead: ['S1'] },
    ],
    resolvable: new Set(['S1:C003', 'S1:C005']),
    payoff: new Set(['S1:C005']),
    evidence: union,
  };
  const problems = (d: ScriptDraft) => validateFrame(d.sections.map((s) => ({ seq: s.sequence, key: s.key, blocks: s.blocks })), rules);
  const edit = (ref: string, text: string, claimKeys: string[] | null = null) => ({ ref, reason: 'test', text, infoClass: null, claimKeys, beatIds: null });

  it('keeps a change that adds no problem, rejects one that adds one, and makes no insertion or empty part', () => {
    expect(problems(draft).map((f) => [f.kind, f.ref])).toEqual([['UNSOURCED', '1.2']]);
    const patch: FactCheckOutput = {
      verdict: 'One wrong figure (test).',
      issues: [{ ref: '1.2', severity: 'CRITICAL', kind: 'WRONG_NUMBER', note: 'The total was 90,000 guilders (test).' }],
      edits: [edit('1.2', 'In Alkmaar, the bulbs sold for 90,000 guilders.'), edit('2.1', 'Hello, and welcome to 1637 (test).'), edit('1.1', 'Some stories give the ending away (test).', ['S1:C005'])],
      removals: [{ ref: '2.1', reason: 'test' }],
      insertions: [{ after: '1.2', reason: 'test', block: { text: 'A new line (test).', infoClass: 'FRAMING', beatIds: [], claimKeys: [], speakerId: null, speechKind: null, visual: { intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', note: '' } } }],
    };
    const out = applyFramePatch(draft, patch, new Set([1, 2]), problems);
    expect(out.changes.map((c) => [c.type, c.ref, c.status])).toEqual([
      ['EDIT', '1.2', 'ACCEPTED'],
      ['EDIT', '2.1', 'REJECTED'],
      ['EDIT', '1.1', 'REJECTED'],
      ['REMOVE', '2.1', 'SKIPPED'],
      ['INSERT', '1.2', 'SKIPPED'],
    ]);
    expect(out.changes[0]).toMatchObject({ reviewer: 'FACT_CHECKER', section: 1, savedRef: '1.2', rulesImpacted: ['resolves UNSOURCED'], originalText: 'In Alkmaar, the bulbs sold for 95,000 guilders.', proposedText: 'In Alkmaar, the bulbs sold for 90,000 guilders.' });
    expect(out.changes[1]!.rejectionReason).toContain('[FRAMING_FIGURE]');
    expect(out.changes[2]!.rejectionReason).toContain('[SPOILER]');
    expect(out.changes[3]!.rejectionReason).toBe("Block 2.1 is its part's only block: edit it instead");
    expect(out.changes[4]!.rejectionReason).toBe('A frame block is fixed where it stands: the fact check adds no block');
    expect(out.draft.sections.map((s) => s.blocks.map((b) => b.text))).toEqual([['Some stories sound made up (test).', 'In Alkmaar, the bulbs sold for 90,000 guilders.'], ['Hello, and welcome (test).']]);
    expect(problems(out.draft)).toEqual([]);
    // The draft it was given is unchanged.
    expect(draft.sections[0]!.blocks[1]!.text).toBe('In Alkmaar, the bulbs sold for 95,000 guilders.');
  });

  it('knows a problem by its kind and its block or part, not its wording: a part that already misses its budget may be corrected', () => {
    // A 15-word cold open for a budget of 75–150: a problem before the fact check, and after either correction.
    const tight: FrameRules = { ...rules, parts: [{ seq: 1, key: 'COLD_OPEN', words: { min: 75, max: 150, target: 113 }, ahead: ['S1'] }] };
    const short: ScriptDraft = { ...draft, sections: [part(1, 'COLD_OPEN', [block('1.1', 'FRAMING', [], 'Some stories sound made up.'), draft.sections[0]!.blocks[1]!])] };
    expect(sectionWordCount({ seq: 1, key: 'COLD_OPEN', blocks: short.sections[0]!.blocks })).toBe(15);
    const check = (d: ScriptDraft) => validateFrame(d.sections.map((s) => ({ seq: s.sequence, key: s.key, blocks: s.blocks })), tight);
    expect(check(short).map((f) => [f.kind, f.severity, f.ref ?? f.section])).toEqual([
      ['WORDS', 'PROBLEM', 1],
      ['UNSOURCED', 'PROBLEM', '1.2'],
    ]);
    const issue = { ref: '1.2', severity: 'CRITICAL' as const, kind: 'WRONG_NUMBER' as const, note: 'The total was 90,000 guilders (test).' };
    for (const text of ['In Alkmaar, the bulbs sold for 90,000 guilders.', 'In Alkmaar, the bulbs sold for 90,000 guilders in all.']) {
      const out = applyFramePatch(short, { verdict: 'test', issues: [issue], edits: [edit('1.2', text)], removals: [], insertions: [] }, new Set([1]), check);
      expect(out.changes.map((c) => [c.status, c.rejectionReason]), text).toEqual([['ACCEPTED', null]]);
      expect(check(out.draft).map((f) => f.kind)).toEqual(['WORDS']);
    }
  });

  it('counts the problems of a kind in a block: a change that adds a figure, a name or a thought to a block already flagged for the kind adds a problem', () => {
    // 1.2's "95,000" is in no claim it cites (S1:C003 gives 90,000): flagged before the fact check.
    const tried = (d: ScriptDraft, text: string, check = problems) => applyFramePatch(d, { verdict: 'test', issues: [], edits: [edit('1.2', text)], removals: [], insertions: [] }, new Set([1]), check).changes.map((c) => [c.status, c.rejectionReason]);
    const at = 'Adds a problem the checks find — Section 1 (COLD_OPEN), block 1.2:';
    // A second sentence with a figure no claim gives; a second figure in the same sentence; a name no claim gives.
    expect(tried(draft, 'In Alkmaar, the bulbs sold for 95,000 guilders. A single bulb fetched 5,200.')).toEqual([['REJECTED', `${at} "5,200" is in no claim the block cites ("A single bulb fetched 5,200.") [UNSOURCED]`]]);
    expect(tried(draft, 'In Alkmaar, the bulbs sold for 95,000 guilders, or 400 a bulb.')).toEqual([['REJECTED', `${at} "95,000", "400" are in no claim the block cites ("In Alkmaar, the bulbs sold for 95,000 guilders, or 400 a bulb.") [UNSOURCED]`]]);
    expect(tried(draft, 'In Alkmaar, the bulbs sold for 95,000 guilders. Rembrandt bought one.')).toEqual([['REJECTED', `${at} the name "Rembrandt" is in no claim the block cites ("Rembrandt bought one.") [UNSOURCED]`]]);
    // The flagged sentence reworded, its figure kept: as many as before, no problem added.
    expect(tried(draft, 'In Alkmaar, all the bulbs sold for 95,000 guilders.')).toEqual([['ACCEPTED', null]]);
    // A second thought nobody recorded, in a block that already gives one.
    const felt: ScriptDraft = { ...draft, sections: [part(1, 'COLD_OPEN', [draft.sections[0]!.blocks[0]!, block('1.2', 'DOCUMENTED', ['S1:C004'], 'Jan Testbroek kept a tavern. He feared the worst.')])] };
    const check = (d: ScriptDraft) => validateFrame(d.sections.map((s) => ({ seq: s.sequence, key: s.key, blocks: s.blocks })), { ...rules, resolvable: new Set(['S1:C004']) });
    expect(check(felt).map((f) => [f.kind, f.ref])).toEqual([['INTERIORITY', '1.2']]);
    expect(tried(felt, 'Jan Testbroek kept a tavern. He feared the worst. He regretted every bulb.', check)).toEqual([
      ['REJECTED', `${at} "He regretted every bulb." gives someone a thought, feeling or motive no source records: say what the record shows, or that nobody knows [INTERIORITY]`],
    ]);
    expect(tried(felt, 'Jan Testbroek kept a tavern. Nobody knows what he feared.', check)).toEqual([['ACCEPTED', null]]);
  });

  it("rejects a fact checker's edit that puts a real person's unsourced name at the start of a presenter's line", () => {
    const out = applyFramePatch(draft, { verdict: 'test', issues: [], edits: [edit('1.1', 'Some stories sound made up (test). Rembrandt bought a bulb in a tavern.')], removals: [], insertions: [] }, new Set([1]), problems);
    expect(out.changes.map((c) => [c.status, c.rulesImpacted, c.rejectionReason])).toEqual([
      ['REJECTED', ['UNSOURCED'], 'Adds a problem the checks find — Section 1 (COLD_OPEN), block 1.1: the name "Rembrandt" is in no claim the block cites ("Rembrandt bought a bulb in a tavern.") [UNSOURCED]'],
    ]);
    expect(out.draft.sections[0]!.blocks[0]!.text).toBe('Some stories sound made up (test).');
  });

  it('a change that moves a part from within 15% of its budget to outside it adds a problem; one that keeps it within adds none', () => {
    // 1.1 and 1.2 speak 6 + 10 words, within a budget of 14–18: "in all" makes it 18, "at a single auction" 22 (22% over).
    const sized: FrameRules = { ...rules, parts: [{ seq: 1, key: 'COLD_OPEN', words: { min: 14, max: 18, target: 16 }, ahead: ['S1'] }] };
    const short: ScriptDraft = { ...draft, sections: [draft.sections[0]!] };
    const check = (d: ScriptDraft) => validateFrame(d.sections.map((s) => ({ seq: s.sequence, key: s.key, blocks: s.blocks })), sized);
    expect(check(short).filter((f) => f.kind === 'WORDS')).toEqual([]);
    const longer = 'In Alkmaar, the bulbs sold for 90,000 guilders in all, at a single auction.';
    const out = applyFramePatch(short, { verdict: 'test', issues: [], edits: [edit('1.2', longer), edit('1.2', 'In Alkmaar, the bulbs sold for 90,000 guilders in all.')], removals: [], insertions: [] }, new Set([1]), check);
    expect(out.changes.map((c) => [c.status, c.rulesImpacted])).toEqual([
      ['REJECTED', ['WORDS']],
      ['ACCEPTED', ['resolves UNSOURCED']],
    ]);
    expect(out.changes[0]!.rejectionReason).toMatch(/^Adds a problem the checks find — Section 1 \(COLD_OPEN\): 22 words for a budget of 14–18 \(22% over the maximum\)/);
  });

  it("skips an edit that only reorders a block's claims: the claims are compared as sets", () => {
    const cited = { ...draft, sections: [part(1, 'COLD_OPEN', [block('1.1', 'DOCUMENTED', ['S1:C003', 'S1:C020'], 'In Alkmaar, the bulbs sold for 90,000 guilders.')])] };
    const same = edit('1.1', 'In Alkmaar, the bulbs sold for 90,000 guilders.', ['S1:C020', 'S1:C003']);
    const out = applyFramePatch(cited, { verdict: 'test', issues: [], edits: [same], removals: [], insertions: [] }, new Set([1]), problems);
    expect(out.changes.map((c) => [c.ref, c.status, c.rejectionReason])).toEqual([['1.1', 'SKIPPED', 'It changes nothing']]);
    expect(out.draft.sections[0]!.blocks[0]!.claimKeys).toEqual(['S1:C003', 'S1:C020']);
  });

  it('changes only the sections the run may change, and removes a block from a part that keeps others', () => {
    const patch: FactCheckOutput = { verdict: 'test', issues: [], edits: [edit('2.1', 'Hello there (test).')], removals: [{ ref: '1.1', reason: 'test' }], insertions: [] };
    const out = applyFramePatch(draft, patch, new Set([1]), problems);
    expect(out.changes.map((c) => [c.ref, c.status, c.rejectionReason])).toEqual([
      ['2.1', 'SKIPPED', 'Section 2 is not one this run may change'],
      ['1.1', 'ACCEPTED', null],
    ]);
    expect(out.draft.sections[0]!.blocks.map((b) => b.key)).toEqual(['1.1']);
    expect(out.keyMap.get('1.2')).toBe('1.1');
    expect(out.keyMap.get('1.1')).toBeNull();
  });
});

describe('the repair, kept part by part (keepRepair)', () => {
  const rules: FrameRules = {
    parts: [
      { seq: 1, key: 'COLD_OPEN', words: { min: 1, max: 60, target: 20 }, ahead: ['S1'] },
      { seq: 2, key: 'INTRO', words: { min: 1, max: 60, target: 20 }, ahead: ['S1'] },
      { seq: 3, key: 'CONCLUSION', words: { min: 1, max: 60, target: 20 }, ahead: [] },
    ],
    resolvable: new Set(['S1:C003', 'S1:C004', 'S1:C005']),
    payoff: new Set(['S1:C005']),
    evidence: union,
  };
  const write = new Set([1, 2, 3]);
  /** A draft with its problems, as a run counts them: its parts (missing, repeated) and every check's problems. */
  const checked = (sections: DraftSection[], keys = sections.filter((s) => s.blocks.length).map((s) => s.key)) => {
    const draft: ScriptDraft = { sections, pronunciations: [] };
    return { draft, problems: [...checkParts(keys, rules.parts), ...validateFrame(draft.sections.map((s) => ({ seq: s.sequence, key: s.key, blocks: s.blocks })), rules).filter((f) => f.severity === 'PROBLEM')] };
  };
  const whole = (d: ScriptDraft) => checked(d.sections).problems;
  const kinds = (fs: readonly { kind: string; section: number | null }[]) => fs.map((f) => `${f.section}:${f.kind}`);
  // The writer's draft: a spoiler in the cold open, and two names no cited claim gives in the conclusion.
  const coldOpen = part(1, 'COLD_OPEN', [block('1.1', 'DOCUMENTED', ['S1:C005'], 'In the first week of February 1637 nobody came.')]);
  const intro = part(2, 'INTRO', [block('2.1', 'FRAMING', [], 'Hello, and welcome (test).')]);
  const conclusion = part(3, 'CONCLUSION', [block('3.1', 'DOCUMENTED', ['S1:C004'], 'Then Jan Testbroek met Pieter Graanhout.'), block('3.2', 'DOCUMENTED', ['S1:C004'], 'In Alkmaar, Rembrandt kept a tavern.')]);
  const writer = checked([coldOpen, intro, conclusion]);
  const fixedOpen = part(1, 'COLD_OPEN', [block('1.1', 'FRAMING', [], 'Some stories sound made up (test).')]);

  it('never takes a part the repair dropped or emptied, though the repair counts fewer problems in all', () => {
    expect(kinds(writer.problems)).toEqual(['1:SPOILER', '3:UNSOURCED', '3:UNSOURCED']);
    const emptied = part(3, 'CONCLUSION', []);
    for (const repair of [checked([fixedOpen, intro, emptied], ['COLD_OPEN', 'INTRO']), checked([fixedOpen, intro, emptied], ['COLD_OPEN', 'INTRO', 'CONCLUSION'])]) {
      // The repair fixed the cold open and lost the conclusion: 2 problems against the writer's 3.
      expect(kinds(repair.problems)).toEqual(expect.arrayContaining(['3:WORDS']));
      expect(repair.problems.length).toBeLessThan(writer.problems.length);
      const kept = keepRepair(writer, repair, write, whole);
      expect(kept.parts).toEqual([1]);
      expect(kept.draft.sections).toEqual([fixedOpen, intro, conclusion]);
      expect(kinds(kept.problems)).toEqual(['3:UNSOURCED', '3:UNSOURCED']);
    }
  });

  it("takes each part's better version: the repair's only with fewer problems in it, else the writer's", () => {
    const oneName = part(3, 'CONCLUSION', [block('3.1', 'DOCUMENTED', ['S1:C004'], 'Then Jan Testbroek met Pieter Graanhout.'), block('3.2', 'DOCUMENTED', ['S1:C004'], 'In Alkmaar, Jan Testbroek kept a tavern.')]);
    // The cold open is no better (a spoiler for a spoiler), the introduction changed but no better, the conclusion better.
    const spoiledAgain = part(1, 'COLD_OPEN', [block('1.1', 'DOCUMENTED', ['S1:C005'], 'Nobody came in the first week of February 1637.')]);
    const otherIntro = part(2, 'INTRO', [block('2.1', 'FRAMING', [], 'Good evening (test).')]);
    const kept = keepRepair(writer, checked([spoiledAgain, otherIntro, oneName]), write, whole);
    expect(kept.parts).toEqual([3]);
    expect(kept.draft.sections).toEqual([coldOpen, intro, oneName]);
    expect(kinds(kept.problems)).toEqual(['1:SPOILER', '3:UNSOURCED']);
    // Only the parts the run writes are taken.
    expect(keepRepair(writer, checked([fixedOpen, intro, oneName]), new Set([1, 2]), whole).parts).toEqual([1]);
  });

  it("keeps the writer's draft when the combined draft, checked as a whole, has more problems than the writer's", () => {
    const worse = () => [...writer.problems, ...writer.problems];
    expect(keepRepair(writer, checked([fixedOpen, intro, conclusion]), write, worse)).toEqual({ ...writer, parts: [] });
  });
});

describe('the quality report', () => {
  it('one check per kind of finding (FAIL on a problem, WARN on a warning), the fact check, and the narration the payoffs come from', () => {
    const findings = [
      { kind: 'WORDS' as const, severity: 'WARNING' as const, section: 2, part: 'INTRO', ref: null, detail: 'long (test)' },
      { kind: 'SPOILER' as const, severity: 'PROBLEM' as const, section: 1, part: 'COLD_OPEN', ref: '1.2', detail: 'spoiler (test)' },
    ];
    const report = frameReport(findings, { factCheck: { verdict: 'fine (test)', issues: [] }, carried: [], unavailable: null, stories: [{ key: 'S1', measured: true }, { key: 'S2', measured: false }] });
    expect(report.passed).toBe(false);
    expect(Object.fromEntries(report.checks.map((c) => [c.id, c.status]))).toEqual({
      'episode.parts': 'PASS',
      'episode.words': 'WARN',
      'episode.claim-keys': 'PASS',
      'episode.spoilers': 'FAIL',
      'episode.framing-figures': 'PASS',
      'episode.sourcing': 'PASS',
      'episode.citations': 'PASS',
      'episode.wording': 'PASS',
      'episode.quotes': 'PASS',
      'episode.interiority': 'PASS',
      'episode.house-voice': 'PASS',
      'episode.fact-check': 'PASS',
      'episode.fact-checked': 'PASS',
      'episode.narration': 'WARN',
    });
    expect(report.checks.find((c) => c.id === 'episode.narration')!.detail).toBe("No measured narration for S2: payoff claims taken from the script's estimated timing");

    // An open critical issue fails the fact check (the words need fixing); the version is fact-checked all the same.
    const open = { ref: '1.2', severity: 'CRITICAL' as const, kind: 'WRONG_NUMBER', note: 'wrong (test)', resolution: 'open: for the editor' };
    const issue = frameReport([], { factCheck: { verdict: 'x', issues: [open] }, carried: [], unavailable: null, stories: [] });
    expect(issue.passed).toBe(false);
    expect(issue.checks.filter((c) => c.id.startsWith('episode.fact-check')).map((c) => [c.id, c.status, c.metric, c.detail])).toEqual([
      ['episode.fact-check', 'FAIL', 1, '1.2: wrong (test) (open: for the editor)'],
      ['episode.fact-checked', 'PASS', 0, 'Every part covered'],
    ]);
    // A carried open issue on a version whose own fact check did not answer fails both.
    const both = frameReport([], { factCheck: null, carried: [open], unavailable: 'down (test)', unchecked: [1], stories: [] });
    expect(both.checks.filter((c) => c.status === 'FAIL').map((c) => c.id)).toEqual(['episode.fact-check', 'episode.fact-checked']);
  });

  it('fails closed, under its own check: a fact check that did not answer, or parts no answering fact check has covered, keep the version from approval', () => {
    const unavailable = frameReport([], { factCheck: null, carried: [], unavailable: 'down (test)', unchecked: [1, 2, 3], stories: [] });
    expect(unavailable.passed).toBe(false);
    expect(unavailable.checks.find((c) => c.id === 'episode.fact-checked')).toMatchObject({
      status: 'FAIL',
      label: 'Every part covered by a fact check that answered',
      detail: 'Not fact-checked (down (test)): sections 1, 2, 3 unchecked: approval waits until a fact check of this version answers (run a fact check, or make a new version)',
      metric: 3,
    });
    // No open fact issue: what is missing is a fact check (a fact check alone settles it), not a fix of the words.
    expect(unavailable.checks.find((c) => c.id === 'episode.fact-check')).toMatchObject({ status: 'PASS', detail: 'No open fact issue', metric: 0 });
    // A version written on a base with unchecked parts, whose own fact check answered for what it rewrote only.
    const inherited = frameReport([], { factCheck: { verdict: 'fine (test)', issues: [] }, carried: [], unavailable: null, unchecked: [4], stories: [] });
    expect(inherited.passed).toBe(false);
    expect(inherited.checks.find((c) => c.id === 'episode.fact-checked')).toMatchObject({ status: 'FAIL', metric: 1, detail: expect.stringMatching(/^Not fact-checked: section 4 unchecked: approval waits until a fact check of this version answers/) });
    const answered = frameReport([], { factCheck: { verdict: 'fine (test)', issues: [] }, carried: [], unavailable: null, unchecked: [], stories: [] });
    expect(answered.passed).toBe(true);
    expect(answered.checks.filter((c) => c.id.startsWith('episode.fact-check')).map((c) => [c.id, c.status, c.detail, c.metric])).toEqual([
      ['episode.fact-check', 'PASS', 'fine (test)', 0],
      ['episode.fact-checked', 'PASS', 'Every part covered', 0],
    ]);
  });
});

describe("a frame job's input", () => {
  const episodeFrame = { episodeId: '0190a4e2-0000-7000-8000-000000000001', orderVersion: 2 };

  it("takes the running order, and a revision's brief from the job's notes", () => {
    expect(episodeJobInput({ episodeFrame })).toEqual({ episodeFrame });
    expect(episodeJobInput({ episodeFrame, notes: 'Warmer (test).' })).toEqual({ episodeFrame, notes: 'Warmer (test).' });
    expect(episodeJobInput({ notes: 'Warmer (test).', revise: { baseVersion: 3, sections: [4] }, episodeFrame })).toEqual({ episodeFrame, notes: 'Warmer (test).', revise: { baseVersion: 3, sections: [4], brief: 'Warmer (test).' } });
    expect(episodeJobInput({ revise: { baseVersion: 3 }, episodeFrame })).toEqual({ episodeFrame, revise: { baseVersion: 3, sections: [], brief: '' } });
  });

  it('takes a fact check alone of a version (ProjectService.factCheckScript)', () => {
    expect(episodeJobInput({ revise: { baseVersion: 2, sections: [], factCheck: true }, episodeFrame })).toEqual({ episodeFrame, revise: { baseVersion: 2, sections: [], brief: '', factCheck: true } });
  });

  it('refuses a job without a running order, and a refinement or a narration pass', () => {
    expect(() => episodeJobInput({ notes: 'x' })).toThrow(NonRetryableError);
    expect(() => episodeJobInput(undefined)).toThrow(/names none \(input\.episodeFrame\)/);
    for (const flag of ['refine', 'narration']) expect(() => episodeJobInput({ episodeFrame, revise: { baseVersion: 1, [flag]: true } })).toThrow(/a refinement or a narration pass is not made for it/);
  });

  it("refuses a film's job that names a running order", () => {
    expect(() => refuseFrameInput({ episodeFrame })).toThrow(NonRetryableError);
    expect(() => refuseFrameInput({ notes: 'x' })).not.toThrow();
    expect(() => refuseFrameInput({ episodeFrame: null })).not.toThrow();
    expect(() => refuseFrameInput(undefined)).not.toThrow();
  });
});

describe('the token budgets', () => {
  it("the frame's fact check answers in as many tokens as a film's (it may return a patch over every part)", () => {
    expect(DEFAULT_EPISODE_SCRIPT_CONFIG.maxTokens.factCheck).toBe(DEFAULT_SCRIPT_CONFIG.maxTokens.factCheck);
    expect(DEFAULT_EPISODE_SCRIPT_CONFIG.maxTokens.factCheck).toBe(48_000);
    expect(episodeConfigOf({ ...DEFAULT_SCRIPT_CONFIG, maxTokens: { ...DEFAULT_SCRIPT_CONFIG.maxTokens, factCheck: 50_000 } }).maxTokens).toEqual({ write: 16_000, repair: 16_000, factCheck: 50_000 });
  });
});

describe('the rubric and the prompts', () => {
  it("episode-script.1 is the SCRIPT gate's data: the six §7.4 criteria, pass score 7.5", () => {
    expect(Rubric.parse(EPISODE_SCRIPT_RUBRIC)).toEqual(EPISODE_SCRIPT_RUBRIC);
    expect(EPISODE_SCRIPT_RUBRIC).toMatchObject({ gate: 'SCRIPT', version: 'episode-script.1', passScore: 7.5 });
    expect(EPISODE_SCRIPT_RUBRIC.criteria.map((c) => [c.id, c.weight, c.passAt])).toEqual([
      ['cold-open-tease', 2, 7],
      ['intro', 1, 6],
      ['transitions', 2, 6],
      ['conclusion', 1.5, 6],
      ['accuracy', 3, 7],
      ['presenter-voice', 1.5, 6],
    ]);
    expect(EPISODE_SCRIPT_RUBRIC.artifact).toContain('by its section number');
  });

  it('tell the writer every presenter expression and pose, the spoiler rule and the evidence boundary', () => {
    const writer = episodeWriterSystemPrompt();
    for (const x of [...PRESENTER_EXPRESSIONS, ...PRESENTER_POSES]) expect(writer).toContain(x);
    expect(writer).toContain("NO SPOILERS: a story's payoff claims, and the outcome they reveal, never appear before the story has played — not in the cold open, not in the introduction, not in any transition up to and including the one into that story.");
    expect(writer).toContain('cited in the block by its key ("S2:C014"');
    expect(episodeRepairSystemPrompt().startsWith(writer)).toBe(true);
    expect(episodeFactCheckSystemPrompt()).toContain('Propose no insertions');
  });

  it("the parts' own jobs override a story style's opening and ending: the introduction greets, the conclusion signs off", () => {
    expect(FRAME_STYLE_OVERRIDE).toContain('The INTRO greets: you say hello in the first person');
    expect(FRAME_STYLE_OVERRIDE).toContain('The CONCLUSION ends on your sign-off with the tagline, not on a turn.');
    expect(FRAME_STYLE_OVERRIDE).toContain("The episode's opening lines are the COLD_OPEN's: no greeting there");
  });
});

describe("a block visual's presenter (ScriptVisual)", () => {
  it("a film's block visual parses unchanged, with no presenter; a frame block's keeps its presenter", () => {
    const film = allBlocks(fixtureDraft());
    expect(film.length).toBeGreaterThan(5);
    for (const b of film) {
      const parsed = ScriptVisual.parse(b.visual);
      expect(parsed).toStrictEqual(b.visual);
      expect(JSON.stringify(parsed)).toBe(JSON.stringify(b.visual));
      expect(parsed).not.toHaveProperty('presenter');
    }
    const frame = { intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: 'The channel title card', presenter: { expression: 'excited', pose: 'presenting' } };
    expect(ScriptVisual.parse(frame)).toStrictEqual(frame);
    expect(ScriptVisual.safeParse({ ...frame, presenter: { expression: 'grinning', pose: 'presenting' } }).success).toBe(false);
  });
});

describe("A1's contract (contracts/episode.ts)", () => {
  it('names the writer and its rubric as this module exports them (the compiler checks the shapes)', () => {
    const exported = { runEpisodeScript, EPISODE_SCRIPT_RUBRIC } satisfies Pick<EpisodeMediaContract<StageContext>, 'runEpisodeScript' | 'EPISODE_SCRIPT_RUBRIC'>;
    expect(typeof exported.runEpisodeScript).toBe('function');
    expect(exported.EPISODE_SCRIPT_RUBRIC.gate).toBe('SCRIPT');
  });
});
