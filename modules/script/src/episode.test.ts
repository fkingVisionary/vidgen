import { DEFAULT_DELIVERY, REVIEW_LEFT_OPEN, readClaimKeys, PRESENTER_EXPRESSIONS, PRESENTER_POSES, QualityReport, Rubric, ScriptVisual, spokenWordCount, type ClaimVerdict, type EpisodeMediaContract, type EpisodeScriptMeta, type ScriptBlockClass } from '@docengine/core';
import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { ProviderError, type ReasoningEffort } from '@docengine/providers';
import { EvidenceBase } from '@docengine/story/shared';
import { fakeEvidenceInput, withWords } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { allBlocks, type DraftBlock, type DraftSection, type ScriptDraft } from './draft.ts';
import { EPISODE_SCRIPT_RUBRIC } from './episode-rubric.ts';
import { FRAME_STYLE_OVERRIDE, episodeFactCheckSystemPrompt, episodeRepairSystemPrompt, episodeWriterSystemPrompt } from './episode-prompts.ts';
import {
  applyFramePatch,
  checkCitations,
  checkClaimKeys,
  checkEcho,
  checkFramingFigures,
  checkHostLines,
  checkParts,
  checkSourcing,
  checkSpoilers,
  checkWordBudget,
  checkWording,
  calendarDates,
  DEFAULT_EPISODE_SCRIPT_CONFIG,
  episodeConfigOf,
  episodeJobInput,
  EpisodeScriptOutput,
  estimatedPayoffBlockKeys,
  FRAME_CHECK_KINDS,
  FRAME_CHECKS,
  framePrechecks,
  frameReport,
  frameRulesOf,
  keepRepair,
  lowEnd,
  mendFrameOutput,
  mendsKept,
  onceMoreWhenCutOff,
  payoffBlockKeys,
  readBlockRef,
  readPartKey,
  refuseFrameInput,
  runEpisodeScript,
  sectionWordCount,
  spokenNumbers,
  storyClaimSets,
  validateFrame,
  withBlockRefs,
  wordBudget,
  type EpisodeScriptBlock,
  type FrameCheckBlock,
  type FrameCheckSection,
  type FrameRules,
  type FrameRulesContext,
} from './episode.ts';
import { DEFAULT_SCRIPT_CONFIG } from './config.ts';
import { DOUBT_ELSEWHERE, WORDING } from './rules.ts';
import type { EpisodeFactCheckOutput, FactCheckOutput } from './schemas.ts';
import { fixtureDraft } from './testing.ts';

const framing = (text: string): FrameCheckBlock => ({ text, infoClass: 'FRAMING', claimKeys: [] });
const doc = (text: string, claimKeys: string[]): FrameCheckBlock => ({ text, infoClass: 'DOCUMENTED', claimKeys });
const unc = (text: string, claimKeys: string[]): FrameCheckBlock => ({ text, infoClass: 'UNCERTAIN', claimKeys });
const section = (key: string, seq: number, blocks: FrameCheckBlock[]): FrameCheckSection => ({ seq, key, blocks });
const words = (n: number) => `${Array.from({ length: n }, () => 'word').join(' ')}.`;

/** The synthetic tulip dossier as story S1 of an episode. */
const union = EvidenceBase.union([{ prefix: 'S1', base: new EvidenceBase(fakeEvidenceInput()) }]);

/** A dossier whose claims are these statements, as a story writes its research (made up for the test). */
const dossierOf = (statements: readonly (string | readonly [ClaimVerdict, string])[]) => {
  const base = fakeEvidenceInput();
  return new EvidenceBase({
    ...base,
    claims: statements.map((x, i) => {
      const [verdict, statement] = typeof x === 'string' ? (['ESTABLISHED', x] as const) : x;
      const said = { id: `claim-${i}`, key: `C${String(i + 1).padStart(3, '0')}`, verdict, statement };
      return { ...base.claims[0]!, ...said, popularVersion: null, notes: null, citations: [] };
    }),
  });
};

describe('word budgets', () => {
  it("turn a part's planned seconds into spoken words at 2.5 a second (the Say What? format's parts)", () => {
    expect(wordBudget({ min: 30, max: 60 })).toEqual({ min: 75, max: 150, target: 113 });
    expect(wordBudget({ min: 20, max: 40 })).toEqual({ min: 50, max: 100, target: 75 });
    expect(wordBudget({ min: 5, max: 15 })).toEqual({ min: 12, max: 37, target: 25 });
    expect(wordBudget({ min: 45, max: 90 })).toEqual({ min: 112, max: 225, target: 169 });
    // When the stories ran long, the writer aims a quarter of the way up.
    expect(lowEnd(wordBudget({ min: 30, max: 60 }))).toBe(94);
  });

  it('KI-999: the repair is sent after the length the writer was asked for, not a shorter one', () => {
    const words12 = { min: 12, max: 37, target: 25 };
    const long = section('T1', 3, [framing(words(50))]);
    expect(checkWordBudget(long, words12, 35)?.detail).toMatch(/cut it to about 35 words$/);
    expect(checkWordBudget(long, words12)?.detail).toMatch(/cut it to about 25 words$/);
    // The gate reads it from the version, so its send-back asks for the same length; saved without it: the target.
    const part = { seq: 3, key: 'T1', words: words12, ahead: [] };
    const meta: EpisodeScriptMeta = { episodeId: 'e', orderVersion: 1, parts: [part], stories: [], ownWords: [] };
    const atGate = (m: EpisodeScriptMeta) => framePrechecks(m, [long]).map((f) => f.detail);
    const about = (n: number) => [expect.stringMatching(new RegExp(`cut it to about ${n} words$`))];
    expect(atGate({ ...meta, parts: [{ ...part, aim: 35 }] })).toEqual(about(35));
    expect(atGate(meta)).toEqual(about(25));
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

  it('KI-979: a payoff claim the next story opens on is free in the transition straight into it, and in no other part', () => {
    // C001 is told in S2's first two blocks and again in its last fifth, so it is a payoff claim the story opens on.
    const payoff = new Set(['S2:C001', 'S2:C005', 'S3:C001']);
    const openers = new Set(['S2:C001', 'S2:C002', 'S3:C001']);
    const cites = (key: string, seq: number, claimKeys: string[]) => section(key, seq, [doc('The story opens on this (test).', claimKeys)]);
    expect(checkSpoilers(cites('T1', 3, ['S2:C001', 'S2:C002']), payoff, ['S2', 'S3'], openers)).toEqual([]);
    // The answer itself, and another story's opening claim, stay refused there; so does the claim one part too early.
    expect(checkSpoilers(cites('T1', 3, ['S2:C001', 'S2:C005']), payoff, ['S2', 'S3'], openers)[0]!.detail).toContain('cites S2:C005, S2\'s payoff');
    expect(checkSpoilers(cites('T1', 3, ['S3:C001']), payoff, ['S2', 'S3'], openers).map((f) => f.kind)).toEqual(['SPOILER']);
    // validateFrame and the gate's pre-checks give the exception to the transitions alone.
    const wide = { min: 1, max: 200, target: 20 };
    const meta: EpisodeScriptMeta = {
      episodeId: 'episode-test',
      orderVersion: 1,
      parts: [
        { seq: 1, key: 'COLD_OPEN', words: wide, ahead: ['S1', 'S2'] },
        { seq: 2, key: 'INTRO', words: wide, ahead: ['S1', 'S2'] },
        { seq: 3, key: 'T1', words: wide, ahead: ['S2'] },
        { seq: 4, key: 'CONCLUSION', words: wide, ahead: [] },
      ],
      stories: [
        { key: 'S1', projectId: 'p1', scriptId: 's1', scriptVersion: 1, voiceAssemblyId: null, cited: ['C001'], payoff: ['C001'], openers: ['C001'] },
        { key: 'S2', projectId: 'p2', scriptId: 's2', scriptVersion: 1, voiceAssemblyId: null, cited: ['C001'], payoff: ['C001'], openers: ['C001'] },
      ],
      ownWords: [],
    };
    const everywhere = [cites('COLD_OPEN', 1, ['S1:C001']), cites('INTRO', 2, ['S1:C001', 'S2:C001']), cites('T1', 3, ['S2:C001']), cites('CONCLUSION', 4, ['S1:C001', 'S2:C001'])];
    const spoilers = (m: EpisodeScriptMeta) => framePrechecks(m, everywhere).filter((f) => f.kind === 'SPOILER').map((f) => f.part);
    expect(spoilers(meta)).toEqual(['COLD_OPEN', 'INTRO']);
    const parts = meta.parts;
    const rules: FrameRules = { parts, resolvable: new Set(['S1:C001', 'S2:C001']), payoff: new Set(['S1:C001', 'S2:C001']), openers: new Set(['S1:C001', 'S2:C001']), storyCount: 2 };
    expect(validateFrame(everywhere, rules).filter((f) => f.kind === 'SPOILER').map((f) => f.part)).toEqual(['COLD_OPEN', 'INTRO']);
    // A version saved before the stories' opening claims were kept: its transition is refused the claim, as it was.
    const older = { ...meta, stories: meta.stories.map(({ openers: _none, ...s }) => s) };
    expect(spoilers(older)).toEqual(['COLD_OPEN', 'INTRO', 'T1']);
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

  // The dossiers of a week of stories: research capitalises everyday words inside its own names and headlines.
  const headlines = dossierOf([
    'The Great Emu War began in the First World War years, near the State Supreme Court (test).',
    'Officers of the New York Police Department and the National Bank met on Black Friday (test).',
    'A paper ran the headline "Out Of The Dust: When Nothing Was Enough" (test).',
    'Admiral Hope commanded the Prohibition patrol, and the Crowd was his ship (test).',
    'Jan Testbroek sold a lesson in patience to a bird keeper (test).',
    'The banker John Law owed money to Joy Adamson and Dawn Mabey on Armistice Day (test).',
  ]);
  const named = (text: string) => checkSourcing(section('T1', 3, [framing(text)]), headlines).map((f) => f.detail.replace(/^Section 3 \(T1\), block 3\.1: /, ''));

  it.each([
    // Function words, ordinals and words of time or place the dossiers capitalise in a name or a headline.
    'First, the bad news.',
    'Great plan.',
    'New idea: wait.',
    'Last one, I promise.',
    'World records have been set for less.',
    'Nothing about this was sensible.',
    'Court was busy that day.',
    'Out of ideas, they tried money.',
    'When the dust settled, nobody was happy.',
    'Enough said.',
    'Which takes nerve.',
    'Next came the bill.',
    'Out came the scissors.',
    'None made it.',
    'Another came back.',
    'Easier said than done.',
    'There is a lesson here.',
    "Don't ask.",
    // Nouns for things, states and groups, whatever verb follows.
    'Police were called.',
    'Police arrested nobody.',
    'Hope was in short supply.',
    "Hope wasn't on the ship's list.",
    'Law is no laughing matter.',
    'Law at last.',
    'Day one.',
    'War is rarely this silly.',
    'Bureaucracy won.',
    'Paperwork won.',
    'Crime paid.',
    'Gravity won.',
    'Lunch went cold.',
    'Confidence sells.',
    // A plain word after a colon.
    'Tonight: Four true stories.',
    'The lesson: Never trust a bird.',
    'The lesson: Patience pays.',
  ])('KI-979: an ordinary line is no unsourced name: "%s"', (line) => {
    expect(named(line)).toEqual([]);
  });

  it.each([
    ['Testbroek kept a tavern.', '"Testbroek"'],
    ['The buyer: Rembrandt.', '"Rembrandt"'],
    ['The buyer: Testbroek, of all people.', '"Testbroek"'],
    // A common noun the dossiers know only as a person's name, whatever the person does.
    ['Hope said nothing.', '"Hope"'],
    ['Hope ordered the attack.', '"Hope"'],
    ["Hope's last ship sank.", '"Hope"'],
    ['The captain: Hope.', '"Hope"'],
    ['Law died poor.', '"Law"'],
    ['Law had a plan.', '"Law"'],
    ['Law promised everyone a fortune.', '"Law"'],
    ['Dawn opened the door.', '"Dawn"'],
    ['Joy lied.', '"Joy"'],
    ['Pearce sent guns.', '"Pearce"'],
    ['Then Pieter Graanhout won.', '"Pieter", "Graanhout"'],
    ['Rembrandt bought a bulb.', '"Rembrandt"'],
    // A word for an idea the dossiers write only with a capital is the name of a thing: it still needs its claim.
    ['Prohibition won.', '"Prohibition"'],
    // The name stands elsewhere in the sentence with its capital too, so the colon frees nothing.
    ['The winner: Patience, though Patience was a horse.', '"Patience"'],
  ])('KI-979: a name still needs its claim: "%s"', (line, name) => {
    expect(named(line)).toHaveLength(1);
    expect(named(line)[0]).toContain(`the name${name.includes(',') ? 's' : ''} ${name} `);
  });

  it("KI-979: a person's thoughts are still caught behind a word the name check lets go", () => {
    const thoughts = (text: string) => checkWording(section('T1', 3, [framing(text)]), headlines).map((f) => f.kind);
    expect(named('Police feared the worst.')).toEqual([]);
    expect(thoughts('Police feared the worst.')).toEqual(['INTERIORITY']);
  });

  it('numbers as they are said: digits of any size, spelled-out numbers, but not a lone "one", an ordinal or a fraction', () => {
    const values = (text: string) => spokenNumbers(text).map((n) => [n.text, n.value]);
    expect(values('7 taverns, 5,500 guilders and 5.500 more')).toEqual([['7', 7], ['5,500', 5500], ['5.500', 5500]]);
    expect(values('Nineteen colleges and forty-one days')).toEqual([['Nineteen', 19], ['forty-one', 41]]);
    expect(values('a hundred and twenty bulbs, ninety thousand guilders, five thousand five hundred more')).toEqual([['a hundred and twenty', 120], ['ninety thousand', 90000], ['five thousand five hundred', 5500]]);
    expect(values('one of the strangest, no one, the first half, one hundred')).toEqual([['one hundred', 100]]);
    expect(values('two three, two and three')).toEqual([['two', 2], ['three', 3], ['two', 2], ['three', 3]]);
  });

  it('KI-999: digits and their scale word are one number, as are a sum with a half in it and a year said in words', () => {
    const table: [string, number[]][] = [
      ['The haul was 39 million kronor', [39_000_000]],
      ['$5.3 million, then 1.1 billion', [5_300_000, 1_100_000_000]],
      ['a 40-million-dollar haul', [40_000_000]],
      ['3 hundred thousand', [300_000]],
      ['2 and a half million', [2_500_000]],
      ['one and a half billion', [1_500_000_000]],
      ['a million and a half', [1_500_000]],
      ['half a million', [500_000]],
      ['In nineteen eighty-three, seven men', [1983, 7]],
      ['nineteen oh two and nineteen forty-one', [1902, 1941]],
      ['twenty eleven', [2011]],
      ['eighteen hundred', [1800]],
      // Not one number: a year before a scale word, a time of day, a count before an age, a number with no scale after its half.
      ['in 1998 million-dollar deals', [1998]],
      ['ten twenty', [10, 20]],
      ['nineteen twelve-year-olds', [19]],
      ['2 and a half years', [2]],
      ['39 million and 2 billion', [39_000_000, 2_000_000_000]],
      // Two figures of a range are two numbers, and each is read as it stands.
      ['between 100 and 500 million', [100, 500_000_000]],
      ['between a hundred and five hundred million', [100, 500_000_000]],
      ['between a hundred and twenty and a hundred and fifty thousand', [120, 150_000]],
      ['a hundred and five million', [105_000_000]],
      ['one or two million', [2_000_000]],
    ];
    for (const [text, values] of table) expect(spokenNumbers(text).map((n) => n.value), text).toEqual(values);
    // As written, and where: a number is told back in the words of the line.
    expect(spokenNumbers('Then 39 million kronor went.')).toEqual([{ text: '39 million', at: 5, value: 39_000_000 }]);
    expect(spokenNumbers('In nineteen oh two.')).toEqual([{ text: 'nineteen oh two', at: 3, value: 1902, year: true }]);
  });

  it('KI-999: a sum, a year or a span of years is sourced however the claim writes it, and a wrong one is still caught', () => {
    const said = (claims: string[], text: string) => {
      const keys = claims.map((_, i) => `C${String(i + 1).padStart(3, '0')}`);
      const what = (detail: string) =>
        /: ("[^("]*"(?:, "[^("]*")*) (?:is|are) in no claim/.exec(detail)?.[1] ??
        /: ("[^"]*") years lie between two years its claims give: check /.exec(detail)?.[1]?.concat(' order');
      const part = section('T1', 3, [doc(text, keys)]);
      return checkSourcing(part, dossierOf(claims)).map((f) => [f.severity, what(f.detail)]);
    };
    const ranged = ['The loss was put at between 100 and 500 million euros.'];
    const sorry = ['The museum was robbed in 1994.', 'The museum said sorry in 2006.'];
    const sound: [string[], string][] = [
      [['The haul was 39 million kronor.'], 'Thirty-nine million kronor were gone.'],
      [['The haul was 39 million kronor.'], 'All 39 million kronor were gone.'],
      [['The ring was worth £2 million.'], 'It was worth two million pounds.'],
      [['They took $5.3 million.'], 'They took over five million dollars.'],
      [['They took $5.325 million.'], 'They took over five million dollars.'],
      [['They took 39.6 million kronor.'], 'They took nearly forty million kronor.'],
      [['They took 1.5 billion kronor.'], 'They took one and a half billion kronor.'],
      [['The vault held 39 men.'], 'The vault held about forty men.'],
      [['It opened in 1983.'], 'In nineteen eighty-three, it opened.'],
      [['It closed in 1902.'], 'It closed in nineteen oh two.'],
      [['It was stolen in 1911.', 'It was stolen again in 2009.'], 'The thefts were ninety-eight years apart.'],
      [['It was stolen in 1922.', 'It was found in 1994.'], 'Seventy-two years lie between them.'],
      // A range says its scale once, for both of its figures.
      [ranged, 'The loss was at least 100 million euros.'],
      [ranged, 'The loss was at least a hundred million euros.'],
      [ranged, 'Between a hundred and five hundred million euros, gone.'],
      [['The loss was €100 million to €500 million.'], 'Between a hundred and five hundred million euros, gone.'],
      [['The damage was estimated at 20 to 30 million euros.'], 'It cost 20 million euros or more.'],
      [['The damage was estimated at 20 to 30 million euros.'], 'It cost twenty million euros or more.'],
      [['The damage was estimated at $20 million to $30 million.'], 'It cost 20 to 30 million dollars.'],
      [['The damage was estimated at 20–30 million euros.'], 'It cost at least 20 million.'],
      [['It cost one or two million euros.'], 'It cost at least a million euros.'],
      [['Two to three hundred thousand people came.'], 'At least two hundred thousand people came.'],
      [['The loss was put at 96 to 500 million euros.'], 'They took nearly a hundred million euros.'],
    ];
    for (const [claims, text] of sound) expect(said(claims, text), text).toEqual([]);

    const wrong: [string[], string, 'PROBLEM' | 'WARNING', string][] = [
      // A thousand times too much, or too little: the scale is part of the number.
      [['The haul was 39 million kronor.', 'The bank held 2 billion.'], 'They took 39 billion kronor.', 'PROBLEM', '39 billion'],
      [['The haul was 39 million kronor.'], 'They took a million kronor.', 'PROBLEM', 'a million'],
      [['The haul was 39 thousand kronor.'], 'They took forty million kronor.', 'PROBLEM', 'forty million'],
      [['The haul was a million kronor.'], 'They took half a million kronor.', 'PROBLEM', 'half a million'],
      // Rounded to the wrong side of what it says, or not said to be rounded, or rounded from a year.
      [['They took 4.8 million kronor.'], 'They took over five million kronor.', 'PROBLEM', 'five million'],
      [['They took 41 million kronor.'], 'They took nearly forty million kronor.', 'PROBLEM', 'forty million'],
      [['The vault held 39 men.'], 'The vault held forty men.', 'PROBLEM', 'forty'],
      [['It was stolen in 1911.'], 'They took two thousand coins.', 'PROBLEM', 'two thousand'],
      // The scale of a range is its own, not a bigger one, and nothing between its ends is a figure it gives.
      [ranged, 'The loss was at least 100 billion euros.', 'PROBLEM', '100 billion'],
      [ranged, 'The loss was at least a hundred thousand euros.', 'PROBLEM', 'a hundred thousand'],
      [['The damage was estimated at 20 to 30 million euros.'], 'It cost 25 million euros.', 'PROBLEM', '25 million'],
      [['The club grew from 900 to 2 million.'], 'It began with 900 million members.', 'PROBLEM', '900 million'],
      [['They took 20 paintings and 30 million euros.'], 'They took 20 million euros.', 'PROBLEM', '20 million'],
      // A year or a span that no cited claim gives: in digits refused, in words reported for the fact checker to read.
      [['It opened in 1983.'], 'It opened in 1893.', 'PROBLEM', '1893'],
      [['It opened in 1983.'], 'It opened in eighteen ninety-three.', 'WARNING', 'eighteen ninety-three'],
      [['It was stolen in 1911.', 'It was stolen again in 2009.'], 'The thefts were eighty-nine years apart.', 'WARNING', 'eighty-nine'],
      [['It was stolen in 1911.', 'It was stolen again in 2009.'], 'The thefts were 89 years apart.', 'PROBLEM', '89'],
      // Two years do not say which came first, nor how long anything else took.
      [['The museum was robbed in 1994.', 'The museum said sorry in 2006.'], 'The museum said sorry twelve years before the theft.', 'PROBLEM', 'twelve'],
      [['The museum was robbed in 1994.', 'The museum said sorry in 2006.'], 'They got twelve years in prison.', 'PROBLEM', 'twelve'],
      [['The gang was arrested in 2009.', 'The last man left prison in 2020.'], 'The gang got eleven years in prison between them.', 'PROBLEM', 'eleven'],
      [['The gang was arrested in 2009.', 'The last man left prison in 2020.'], 'They got 11 years between them.', 'PROBLEM', '11'],
      [['They took $5.325 million.'], 'They took over five billion dollars.', 'PROBLEM', 'five billion'],
      // Said the other way round it is the same lie: the right number of years, reported for its order, in digits too.
      [sorry, 'The museum was robbed twelve years after it said sorry.', 'WARNING', 'twelve" order'],
      [sorry, 'He walked free twelve years later.', 'WARNING', 'twelve" order'],
      [['It was stolen in May 1922.', 'It was found in 1994.'], 'It was found 72 years later.', 'WARNING', '72" order'],
      [['It was dated to the 1620s.', 'It was stolen in 1720.'], 'It was stolen a hundred years later.', 'WARNING', 'a hundred'],
    ];
    for (const [claims, text, severity, number] of wrong) {
      const what = number.endsWith('order') ? `"${number}` : `"${number}"`;
      expect(said(claims, text), text).toEqual([[severity, what]]);
    }
  });

  it('KI-999: "a hundred years apart" is a figure of speech in a framing line; counting the thieves is not', () => {
    const framed = (text: string) => checkFramingFigures(section('CONCLUSION', 5, [framing(text)]), [], 4).map((f) => f.detail.match(/says ("[^:]*"):/)?.[1]);
    expect(framed('A hundred years apart, and the same bad idea.')).toEqual([]);
    expect(framed("Two of tonight's thieves never saw a cell.")).toEqual(['"Two"']);
    expect(framed('Two hundred years apart, and the same bad idea.')).toEqual(['"Two hundred"']);
    expect(framed('It happened in nineteen eighty-three.')).toEqual(['"nineteen eighty-three"']);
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

  describe("a presenter's doubt is told of the claim it is about (KI-997)", () => {
    const [STOVE, ALARM, REWARD, ROSE] = ['S1:C001', 'S1:C002', 'S1:C003', 'S2:C001'] as const;
    const doubts = EvidenceBase.union([
      {
        prefix: 'S1',
        base: dossierOf([
          ['UNVERIFIED', 'The portrait of a girl was burned in a stove.'],
          ['PROBABLE', 'The alarm was switched off from inside the building.'],
          ['DISPUTED', 'A newspaper reported a reward of 50,000 pounds, while the museum said it paid 20,000 pounds.'],
          'Nobody knows if Poisson believed him.',
        ]),
      },
      { prefix: 'S2', base: dossierOf([['MYTH', 'The thieves left a rose in each empty frame.']]) },
    ]);
    const found = (b: FrameCheckBlock) =>
      checkWording(section('T1', 3, [b]), doubts).map((f) => [f.kind, f.severity, f.detail.replace(/^.*? 3\.1: /, '')]);

    it.each([
      // Every word of a doubt, and the claim is told as fact beside it.
      ['Nobody can prove that Vinter did it. The portrait was burned in a stove.', STOVE, WORDING.UNVERIFIED],
      ['Maybe he was tired. The alarm was switched off from inside.', ALARM, WORDING.PROBABLE],
      ['Newspapers reported a theft. The alarm was switched off from inside.', ALARM, WORDING.PROBABLE],
      ['The guard was allegedly asleep. The alarm was switched off from inside.', ALARM, WORDING.PROBABLE],
      ['Nobody can agree on a name. The museum paid 50,000 pounds.', REWARD, WORDING.DISPUTED],
      ['Nobody can prove that Vinter did it. The thieves left a rose in each frame.', ROSE, WORDING.MYTH],
    ])('refused, and told why: %s', (text, key, rule) => {
      expect(found(unc(text, [key]))).toEqual([['WORDING', 'PROBLEM', `${key} ${rule!.what}${DOUBT_ELSEWHERE}`]]);
    });

    it('says nothing of a doubt where there is none, and of a myth outside an UNCERTAIN block says that', () => {
      const plain = `${STOVE} ${WORDING.UNVERIFIED!.what}`;
      expect(found(unc('The portrait was burned in a stove.', [STOVE]))).toEqual([['WORDING', 'PROBLEM', plain]]);
      const outside = `${ROSE} ${WORDING.MYTH!.what} (and a myth is told in an UNCERTAIN block, not FRAMING)`;
      const legend = { text: 'Later tales added a rose in each frame.', infoClass: 'FRAMING', claimKeys: [ROSE] };
      expect(found(legend)).toEqual([['WORDING', 'PROBLEM', outside]]);
    });

    it.each([
      ['The alarm was allegedly switched off from inside.', [ALARM]],
      // One sentence with its doubt in it, however few words of the claim it has.
      ['They say it went up a chimney, and nobody can prove it.', [STOVE]],
      ['Legend has it that one of them kept somebody warm.', [STOVE]],
      ['Maybe the thief had a friend with a key.', [ALARM]],
      ['It paid for a house or for a hat, depending on who you ask.', [REWARD]],
      ['Later tales added flowers.', [ROSE]],
      // The doubt in a sentence of its own.
      ['The portrait went into a stove. Nobody can prove it.', [STOVE]],
      ['One night, one stove, one girl who was never seen again. Or so he said.', [STOVE]],
      ['Somebody switched off the alarm from inside. Maybe.', [ALARM]],
      ['The museum paid 50,000 pounds, or 20,000. Nobody can agree.', [REWARD]],
      ['What a night that was. Maybe somebody inside had a hand in it.', [ALARM]],
      // Two stories in one line, and one doubt for both.
      ['A portrait in a stove, a rose in a frame: nobody can prove either.', [STOVE, ROSE]],
      // The words that always counted still count wherever they stand.
      ['Somebody was careful that night. The alarm was probably switched off from inside.', [ALARM]],
      ['Reportedly, there was a stove. The portrait was burned in it.', [STOVE]],
    ])('passes: %s', (text, keys) => {
      expect(found(unc(text, keys))).toEqual([]);
    });

    const thoughts = (text: string) => found(doc(text, ['S1:C004'])).map(([kind]) => kind);
    it.each([
      // The claim it cites says that nobody knows it, which is no record of it.
      'Poisson believed him.',
      'And that is why Poisson believed him.',
      // A doubt about something else in the same sentence: those of KI-997 are everyday words.
      'Maybe it was late, but Poisson believed him.',
      'Newspapers reported a theft, and Poisson believed him.',
      'It seemed a good offer; Poisson believed him.',
    ])('a thought no source records is refused: %s', (text) => {
      expect(thoughts(text)).toEqual(['INTERIORITY']);
    });

    it.each([
      'Nobody knows if Poisson believed him.',
      'Maybe Poisson believed him.',
      'Maybe, just maybe, Poisson believed him.',
      'By most accounts Poisson believed him, and that was the end of it.',
      'The tower was for sale, and it seemed that Poisson believed him.',
      'It seemed that the tower was for sale and that Poisson believed him.',
      'Perhaps it was late, but Poisson believed him.',
    ])('a thought said with its doubt passes: %s', (text) => {
      expect(thoughts(text)).toEqual([]);
    });
  });

  it('KI-979: a transition that says a story\'s own line again is a warning, on whichever side of it the line is', () => {
    const around = {
      before: { key: 'S1', first: ['It began with a flower (test).'], last: ['Nobody paid.', 'And the innkeeper left his orphans ninety thousand guilders in bulbs.'] },
      after: { key: 'S2', first: ['On the island of Saltrock, the lamp came on every night by itself.', 'No keeper had lived there for a year.'], last: ['The lamp went out in spring.'] },
    };
    const found = (text: string, own: string[] = []) => checkEcho(section('T1', 3, [framing('A quiet start.'), framing(text)]), around, own);
    // Six words in a row, or most of a sentence's content words, of either story's neighbouring blocks.
    expect(found('So the innkeeper left his orphans ninety thousand guilders in bulbs, and that was that.')).toEqual([
      { kind: 'ECHO', severity: 'WARNING', section: 3, part: 'T1', ref: '3.2', detail: 'Section 3 (T1), block 3.2: "the innkeeper left his orphans ninety thousand guilders in bulbs" says again how S1 ends, which the viewer has just heard: carry its thought on in other words' },
    ]);
    expect(found('Every night, on the island of Saltrock, the lamp came on.')[0]!.detail).toBe('Section 3 (T1), block 3.2: "on the island of saltrock the lamp came on" says how S2 begins, which the viewer is about to hear: end on the question or turn that line answers');
    expect(found('Every night the Saltrock island lamp would light itself.').map((f) => f.kind)).toEqual(['ECHO']);
    // The question the next line answers, a shared word or two, and a short line are no echo.
    for (const line of ['A lamp needs someone to light it. What if there is no one?', 'Bulbs, it turns out, are a poor thing to leave anyone.', 'Nobody paid.', 'The island comes next.']) expect(found(line), line).toEqual([]);
    // What the other ends of the two stories say is not heard here.
    expect(found('The lamp went out in spring, and it began with a flower.')).toEqual([]);
    // The presenter's own words are no echo: a story's title is said by both.
    expect(found('The Lamp That Lit Itself Every Night, they call it.', ['The Lamp That Lit Itself Every Night'])).toEqual([]);
  });

  it('KI-979: validateFrame looks for an echo in the transitions alone, and only where the stories\' lines are known', () => {
    const line = 'The lamp came on every night by itself, with no keeper.';
    const wide = { min: 1, max: 200, target: 20 };
    const parts: FrameRules['parts'] = [
      { seq: 1, key: 'COLD_OPEN', words: wide, ahead: ['S1', 'S2', 'S3'] },
      { seq: 2, key: 'INTRO', words: wide, ahead: ['S1', 'S2', 'S3'] },
      { seq: 3, key: 'T1', words: wide, ahead: ['S2', 'S3'] },
      { seq: 4, key: 'T2', words: wide, ahead: ['S3'] },
      { seq: 5, key: 'CONCLUSION', words: wide, ahead: [] },
    ];
    const edges = (key: string, first: string, last: string) => ({ key, first: [first], last: [last] });
    const rules: FrameRules = { parts, resolvable: new Set(), payoff: new Set(), storyCount: 3, around: [edges('S1', 'One (test).', 'Two (test).'), edges('S2', line, 'Three (test).'), edges('S3', 'Four (test).', 'Five (test).')] };
    const everywhere = parts.map((p) => section(p.key, p.seq, [framing(line)]));
    const echoes = (r: FrameRules) => validateFrame(everywhere, r).filter((f) => f.kind === 'ECHO');
    // The cold open teases, the conclusion lands: neither is heard beside the line. T2 follows S2's end, not its start.
    expect(echoes(rules).map((f) => [f.severity, f.part])).toEqual([['WARNING', 'T1']]);
    const { around: _none, ...older } = rules;
    expect(echoes(older)).toEqual([]);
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
    const intro = [section('INTRO', 2, [framing('Hello! Professor Quill thinks you will love this one. That actually happened.')])];
    expect(validateFrame(intro, rules)).toEqual([]);
    expect(validateFrame(intro, frameRulesOf({ ...c, channel: { ...c.channel, presenter: null } })).map((f) => f.kind)).toEqual(['UNSOURCED', 'INTERIORITY']);
  });
});

describe('hello, the tagline and goodbye (KI-999)', () => {
  const tagline = 'That Actually Happened.';
  const intro = (...lines: string[]) => section('INTRO', 2, lines.map(framing));
  const end = (...lines: string[]) => section('CONCLUSION', 5, lines.map(framing));
  const found = (...sections: FrameCheckSection[]) => checkHostLines(sections, tagline).map((f) => [f.severity, f.section, f.ref]);

  it('passes the words the prompt asks for, however they are split or cased', () => {
    const ok: [string, FrameCheckSection][] = [
      ['as it is written', intro('Hello, and welcome to Say What?', 'That Actually Happened.')],
      ['over two sentences', intro('Good evening. That. Actually happened.')],
      ['over three', intro('Good evening. That. Actually. Happened.')],
      ['with an aside inside it', intro('Hi, I am your host.', 'And that, I promise you, actually happened.')],
      ['with a longer one', intro('Hi, I am your host.', 'That - believe it or not - actually happened.')],
      ['a goodbye in the last two blocks', end('One last thought.', 'Goodbye, and good night.', 'That actually happened.')],
    ];
    for (const [name, s] of ok) expect(found(s), name).toEqual([]);
  });

  it('a missing tagline is a problem the repair can mend; no hello and an early goodbye are warnings', () => {
    expect(found(intro('Hello, and welcome to Say What?'), end('One last thought.', 'Good night.'))).toEqual([['PROBLEM', 2, null], ['PROBLEM', 5, null]]);
    expect(found(intro('Tonight, four stories.', tagline))).toEqual([['WARNING', 2, null]]);
    expect(found(end('Goodbye and good night.', 'But one more thing.', 'They kept the ring.', tagline))).toEqual([['WARNING', 5, '5.1']]);
    // Its words, but not said together: that is not the tagline.
    expect(found(intro('Hello. That was a day when nobody actually knew what had happened.'))).toEqual([['PROBLEM', 2, null]]);
    // Nor are they inside a sentence that says the opposite.
    for (const line of [
      'Hello. Four thefts so strange that nobody believes they actually happened.',
      'Hello, these are stories that nobody thinks actually happened.',
      'Hello. You will tell me that none of it actually happened.',
      'Hello. You may not believe that. But it actually happened.',
    ]) {
      expect(found(intro(line)), line).toEqual([['PROBLEM', 2, null]]);
    }
    // The other parts are asked for none of it.
    expect(found(section('T1', 3, [framing('Goodbye, then.')]))).toEqual([]);
  });

  it("a channel without a tagline, and a version saved before it was kept, are not checked", () => {
    const wide = { min: 1, max: 60, target: 20 };
    const parts: FrameRules['parts'] = [{ seq: 2, key: 'INTRO', words: wide, ahead: [] }];
    const bare = [intro('Tonight, some stories.')];
    const kinds = (r: FrameRules) => validateFrame(bare, r).filter((f) => f.kind === 'HOST_LINES').length;
    expect(kinds({ parts, resolvable: new Set(), payoff: new Set() })).toBe(0);
    expect(kinds({ parts, resolvable: new Set(), payoff: new Set(), tagline })).toBe(2);
    const older: EpisodeScriptMeta = { episodeId: 'e', orderVersion: 1, parts: [{ seq: 2, key: 'INTRO', words: wide, ahead: [] }], stories: [], ownWords: [] };
    expect(framePrechecks(older, bare)).toEqual([]);
    expect(framePrechecks({ ...older, tagline }, bare).map((f) => [f.kind, f.severity])).toEqual([['HOST_LINES', 'PROBLEM']]);
    // One line of the report, for a channel that has a tagline.
    const report = (more: { tagline?: boolean }) => frameReport([], { factCheck: null, carried: [], unavailable: null, stories: [], ...more }).checks.map((c) => c.id);
    expect(report({})).not.toContain('episode.host-lines');
    expect(report({ tagline: true })).toContain('episode.host-lines');
  });
});

describe('slips of form in the paid answers, read by code (KI-999)', () => {
  const known = new Set(['S1:C002', 'S1:C010', 'S3:C002', 'S3:C010']);

  it("a part's key by its first word", () => {
    const order = ['COLD_OPEN', 'INTRO', 'T1', 'T11', 'CONCLUSION'];
    const table = [['Intro', 'INTRO'], ['T1 (S1 → S2)', 'T1'], ['t11', 'T11'], ['Cold open', 'COLD_OPEN'], ['3. T1 — bridge', 'T1'], [' CONCLUSION ', 'CONCLUSION'], ['Outro', 'Outro'], ['T7', 'T7']];
    for (const [written, key] of table) expect(readPartKey(written!, order), written).toBe(key);
  });

  it('a claim key in another dress is read; one that could be two claims, or none, is left as it is', () => {
    const table: [string[], string[]][] = [
      [['[S3:C002]'], ['S3:C002']],
      [['s3:c2'], ['S3:C002']],
      [['S3:C002, S1:C010'], ['S3:C002', 'S1:C010']],
      [['S3:C002 S3:C002'], ['S3:C002']],
      [['S3:C10', 'S1:C002'], ['S3:C010', 'S1:C002']],
      // A bare key names no story; an unknown one names nothing; and half a list is not read.
      [['C010'], ['C010']],
      [['S3:C099'], ['S3:C099']],
      [['S3:C002, S3:C099'], ['S3:C002, S3:C099']],
      [['S3'], ['S3']],
    ];
    for (const [written, keys] of table) expect(readClaimKeys(written, known), written.join(' | ')).toEqual(keys);
  });

  it('a block reference by its number, when it names one block', () => {
    const table = [['block 6.4', '6.4'], ['[6.4 DOCUMENTED · S1:C002]', '6.4'], ['6.4', '6.4'], ['6.4 and 6.5', '6.4 and 6.5'], ['Section 6', 'Section 6']];
    for (const [written, ref] of table) expect(readBlockRef(written!), written).toBe(ref);
  });

  const answerBlock = (text: string, claimKeys: string[], infoClass: 'FRAMING' | 'DOCUMENTED' | 'UNCERTAIN' = 'DOCUMENTED'): EpisodeScriptBlock => ({ text, infoClass, claimKeys, delivery: DEFAULT_DELIVERY, presenter: { expression: 'neutral', pose: 'front' } });
  const wide = { min: 1, max: 60, target: 20 };
  const two = EvidenceBase.union([
    { prefix: 'S1', base: dossierOf(['The robbers went for a painting (test).', 'The museum is in Stockholm.', 'Police in Stockholm had been told the plan.', 'Nobody in Oslo knew.']) },
    { prefix: 'S2', base: dossierOf(['A ring was sold in Oslo.', 'The buyer lived in Bergen.']) },
  ]);
  const rules = (more: Partial<FrameRules> = {}): FrameRules => ({ parts: [{ seq: 1, key: 'COLD_OPEN', words: wide, ahead: ['S1', 'S2'] }, { seq: 2, key: 'T1', words: wide, ahead: ['S2'] }], resolvable: new Set([...two.claims.keys()]), payoff: new Set(), evidence: two, ...more });
  const mend = (b: EpisodeScriptBlock, r = rules(), key = 'T1') => {
    const { out, mends } = mendFrameOutput({ parts: [{ key, blocks: [b] }] }, r);
    return { keys: out.parts[0]!.blocks[0]!.claimKeys, mends: mends.map((m) => m.what) };
  };

  it("cites a neighbour's claim for a name, in the story the block already cites, and says so", () => {
    expect(mend(answerBlock('The robbers went to the museum in Stockholm.', ['S1:C001']))).toEqual({ keys: ['S1:C001', 'S1:C002'], mends: ['Block 2.1: S1:C002 is cited too, for the name "Stockholm"'] });
    // The checks then find nothing: the paid repair is not started for a missing key.
    const fixed = section('T1', 2, [doc('The robbers went to the museum in Stockholm.', ['S1:C001', 'S1:C002'])]);
    expect(checkSourcing(fixed, two)).toEqual([]);
  });

  it('a claim that code added is told once more when the repair copied it into its own block', () => {
    const added = { key: 'S1:C002', name: 'Stockholm' };
    const writer = [
      { part: 'T1', what: 'The part "t1" is read as T1' },
      { part: 'T1', what: 'Block 2.1: S1:C002 is cited too, for the name "Stockholm"', added },
    ];
    const part = (repaired: boolean, ...claimKeys: string[][]) => [{ key: 'T1', seq: 2, repaired, blocks: claimKeys.map((k) => ({ claimKeys: k })) }];
    // The writer's part: its own mends. The repair's: its own, and the claim it copied, in the block that has it now.
    expect(mendsKept(writer, [], part(false, ['S1:C001', 'S1:C002']))).toEqual(writer.map((m) => m.what));
    expect(mendsKept(writer, [{ part: 'T1', what: 'x' }], part(true, ['S1:C001'], ['S1:C002']))).toEqual(['Block 2.2: S1:C002 is cited too, for the name "Stockholm"', 'x']);
    // Not where the repair left the claim out, nor twice where code added it to the repair's block as well.
    expect(mendsKept(writer, [], part(true, ['S1:C001']))).toEqual([]);
    expect(mendsKept(writer, [{ part: 'T1', what: 'x', added }], part(true, ['S1:C002']))).toEqual(['x']);
  });

  it('leaves to the repair what is not plain: another story, two stories, a payoff still to come, a verdict that does not fit, a framing line', () => {
    const left = (b: EpisodeScriptBlock, r?: FrameRules, key?: string) => expect(mend(b, r, key)).toEqual({ keys: b.claimKeys, mends: [] });
    left(answerBlock('The robbers fled to Bergen.', ['S1:C001']));
    left(answerBlock('The robbers fled to Oslo.', ['S1:C001']));
    left(answerBlock('The robbers went to Atlantis.', ['S1:C001']));
    left(answerBlock('The robbers went to Stockholm.', []));
    left(answerBlock('What a night in Stockholm.', [], 'FRAMING'));
    // T1 leads into S2: its payoff is no claim to add there, and S1's is none in the cold open.
    left(answerBlock('A ring was sold, and Bergen comes next.', ['S2:C001']), rules({ payoff: new Set(['S2:C002']) }));
    left(answerBlock('The robbers went to Stockholm.', ['S1:C001']), rules({ payoff: new Set(['S1:C002', 'S1:C003']) }), 'COLD_OPEN');
    // A figure is not mended: a number in the wrong story is a wrong number.
    left(answerBlock('The robbers took 41 paintings.', ['S1:C001']));
  });

  describe('a claim cited for a name excuses nothing else', () => {
    const base = dossierOf([
      'The robbers took 3 paintings from the wall.',
      'The museum in Stockholm employed 41 guards.',
      'Police in Stockholm had been told the plan.',
      'Anna Holm was convicted.',
      'On 22 December 2000 the museum in Uppsala was closed.',
      'The boat was sold by Vincent van Berg, a retired captain.',
      'The guard Lena Dahl met Karl Lund in Malmö.',
    ]);
    const guards = EvidenceBase.union([{ prefix: 'S1', base }]);
    /** Without the third claim there is one claim that names Stockholm, and it gives the guards. */
    const with_ = (left: string[] = []) => {
      const resolvable = new Set([...guards.claims.keys()].filter((k) => !left.includes(k)));
      return rules({ evidence: guards, resolvable });
    };
    const checked = (text: string, left?: string[]) => {
      const r = with_(left);
      const { keys, mends } = mend(answerBlock(text, ['S1:C001']), r);
      const what = (detail: string) => /block 2\.1: (.*?) (?:is|are) in no claim/.exec(detail)?.[1];
      const part = section('T1', 2, [doc(text, keys)]);
      const found = checkSourcing(part, guards).map((f) => [f.severity, what(f.detail)]);
      return { keys, told: mends.length, found };
    };

    it.each([
      // True, and only the name is missing: it is cited, and nothing is left to repair.
      ['In Stockholm, the robbers took three paintings.', 'S1:C002'],
      ['For Anna Holm it ended in court.', 'S1:C004'],
      ['The boat came from Vincent van Berg.', 'S1:C006'],
      ['The boat came from Captain Berg.', 'S1:C006'],
      ["Uppsala's museum was next.", 'S1:C005'],
    ])('cited: %s', (text, key) => {
      expect(checked(text)).toEqual({ keys: ['S1:C001', key], told: 1, found: [] });
    });

    it.each([
      // The claim that names the place would source the wrong number, year or date as well.
      ['In Stockholm, the robbers took forty-one paintings.', '"forty-one"', 'the name "Stockholm"'],
      ['In Stockholm, the robbers took 41 paintings.', '"41"', 'the name "Stockholm"'],
      ['In Uppsala, in 2000, the robbers took 22 paintings.', '"2000", "22"', 'the name "Uppsala"'],
      ['On 22 December the robbers came to Uppsala.', '"22 December"', 'the name "Uppsala"'],
      // Half a name is nobody's: no Lars Holm, no Bo Holm, no Lena Lund, though one claim holds both of her words.
      ['Lars Holm took three paintings.', 'the name "Holm"'],
      ['Bo Holm took three paintings.', 'the name "Holm"'],
      ['Lena Lund took three paintings.', 'the names "Lena", "Lund"'],
    ])('left to the repair: %s', (text, ...problems) => {
      const found = problems.map((x) => ['PROBLEM', x]);
      expect(checked(text, ['S1:C003'])).toEqual({ keys: ['S1:C001'], told: 0, found });
    });

    it('takes another claim that gives the name and no number, so the number is still found wrong', () => {
      const { keys, found } = checked('In Stockholm, the robbers took forty-one paintings.');
      expect(keys).toEqual(['S1:C001', 'S1:C003']);
      expect(found).toEqual([['PROBLEM', '"forty-one"']]);
    });

    it('does not let a claim cited for one name excuse half of another', () => {
      // S1:C007 gives Malmö, and would have excused "Lund" of a man it does not name.
      const { keys, found } = checked('In Malmö, Lars Lund took three paintings.');
      expect(keys).toEqual(['S1:C001']);
      expect(found).toEqual([['PROBLEM', 'the names "Malmö", "Lars", "Lund"']]);
    });

    it('nor a quotation the block does not cite', () => {
      // S1:C004 of the tulips holds the auction notice's words, and the name of the town.
      const tulips: FrameRules = { ...rules(), evidence: union, resolvable: new Set(['S1:C002', 'S1:C004']) };
      const quote = union.verifiedQuotes('S1:C004')[0]!;
      const cites = (text: string) => mend(answerBlock(text, ['S1:C002']), tulips).keys;
      expect(cites('It was the end for Jan Testbroek.')).toEqual(['S1:C002', 'S1:C004']);
      expect(cites(`It was the end for Jan Testbroek: "${quote}"`)).toEqual(['S1:C002']);
    });
  });

  it("a weaker claim is never slipped under a plain sentence: it is cited only where the words already say the doubt", () => {
    // S1:C008 (PROBABLE) is the one claim that names Cornelis Proefman.
    const tulips: FrameRules = { ...rules(), evidence: union, resolvable: new Set(['S1:C002', 'S1:C008']) };
    expect(mend(answerBlock('Cornelis Proefman met them in a tavern.', ['S1:C002']), tulips).keys).toEqual(['S1:C002']);
    expect(mend(answerBlock('Cornelis Proefman met them in a tavern.', ['S1:C002'], 'UNCERTAIN'), tulips).keys).toEqual(['S1:C002']);
    expect(mend(answerBlock('Cornelis Proefman probably met them in a tavern.', ['S1:C002'], 'UNCERTAIN'), tulips).keys).toEqual(['S1:C002', 'S1:C008']);
  });

  it('nor under a doubt about something else (KI-997), nor where it takes the words from a doubt already told', () => {
    const base = dossierOf([
      ['PROBABLE', 'The museum alarm was switched off.'],
      ['PROBABLE', 'The robbers slept in Stockholm.'],
      'The museum in Oslo had one alarm.',
    ]);
    const evidence = EvidenceBase.union([{ prefix: 'S1', base }]);
    const r = rules({ evidence, resolvable: new Set([...evidence.claims.keys()]) });
    const keys = (text: string) => mend(answerBlock(text, ['S1:C001'], 'UNCERTAIN'), r).keys;
    const alarm = 'Maybe the museum alarm was switched off.';
    expect(keys(`${alarm} The robbers slept in Stockholm.`)).toEqual(['S1:C001']);
    expect(keys(`${alarm} Maybe the robbers slept in Stockholm.`)).toEqual(['S1:C001', 'S1:C002']);
    // "The museum" shows that the doubt is S1:C001's; S1:C003 has the word too, and beside it nothing would.
    const wording = (cited: string[]) => {
      const part = section('T1', 2, [unc('Maybe the museum was asleep. So was Oslo.', cited)]);
      return checkWording(part, evidence).length;
    };
    expect([wording(['S1:C001']), wording(['S1:C001', 'S1:C003'])]).toEqual([0, 1]);
    expect(keys('Maybe the museum was asleep. So was Oslo.')).toEqual(['S1:C001']);
  });

  it("an answer without the picture nobody draws still reads, and one that sends it does too", () => {
    const { presenter, ...rest } = answerBlock('Hello (test).', [], 'FRAMING');
    expect(EpisodeScriptOutput.parse({ parts: [{ key: 'INTRO', blocks: [{ ...rest, presenter }] }] }).parts[0]!.blocks).toHaveLength(1);
    expect(EpisodeScriptOutput.parse({ parts: [{ key: 'INTRO', blocks: [{ ...rest, presenter, visualIntent: 'A title card (test)' }] }] }).parts[0]!.blocks[0]!.visualIntent).toBe('A title card (test)');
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

  it('KI-999: an edit that makes a line FRAMING and names no claims has none, and its reference and keys are read as they are meant', () => {
    const problem = (d: ScriptDraft) => applyFramePatch(d, { verdict: 'test', issues: [], edits: [{ ...edit('1.2', 'And then came the auction.'), infoClass: 'FRAMING' as const }], removals: [], insertions: [] }, new Set([1]), problems);
    const out = problem(draft);
    expect(out.changes.map((c) => c.status)).toEqual(['ACCEPTED']);
    expect(out.draft.sections[0]!.blocks[1]).toMatchObject({ infoClass: 'FRAMING', claimKeys: [], text: 'And then came the auction.' });
    // Claims it does name are not thrown away for it: that is a contradiction the checks refuse.
    const both = applyFramePatch(draft, { verdict: 'test', issues: [], edits: [{ ...edit('1.2', 'And then came the auction.', ['S1:C003']), infoClass: 'FRAMING' as const }], removals: [], insertions: [] }, new Set([1]), problems);
    expect(both.changes.map((c) => [c.status, c.rulesImpacted])).toEqual([['REJECTED', ['CLASS']]]);

    const fact: EpisodeFactCheckOutput = {
      verdict: 'test',
      issues: [{ ref: 'block 1.2', severity: 'CRITICAL', kind: 'SPOILER', note: 'test' }, { ref: null, severity: 'MINOR', kind: 'OTHER', note: 'test' }],
      edits: [edit('Block 1.2', 'In Alkmaar, the bulbs sold for 90,000 guilders.', ['[s1:c3]'])],
      removals: [],
      insertions: [],
    };
    const read = withBlockRefs(fact);
    expect([read.issues.map((i) => i.ref), read.edits.map((e) => e.ref)]).toEqual([['1.2', null], ['1.2']]);
    const mended = applyFramePatch(draft, read, new Set([1]), problems, rules.resolvable);
    expect(mended.changes.map((c) => c.status)).toEqual(['ACCEPTED']);
    expect(mended.draft.sections[0]!.blocks[1]!.claimKeys).toEqual(['S1:C003']);
    expect(mended.mends).toEqual(['Fact check, block 1.2: "[s1:c3]" is read as S1:C003']);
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
      'episode.echo': 'PASS',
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

  const plain = { factCheck: { verdict: 'fine (test)', issues: [] }, carried: [], unavailable: null, stories: [] };

  it('KI-979: every kind of finding is in exactly one check of the report, and none is ever dropped from it', () => {
    // An intro that still gave a story away had no check, so its report read "passed" and the owner was told so.
    for (const kind of FRAME_CHECK_KINDS) {
      const holding = FRAME_CHECKS.filter((c) => c.kinds.includes(kind)).map((c) => c.id);
      if (kind === 'UNCHECKED') {
        expect(holding, 'the pre-checks alone say a part is unchecked: the report has episode.fact-checked').toEqual([]);
        continue;
      }
      expect(holding, kind).toHaveLength(1);
      const report = frameReport([{ kind, severity: 'PROBLEM', section: 2, part: 'INTRO', ref: '2.1', detail: `${kind} (test)` }], plain);
      expect(report.passed, kind).toBe(false);
      expect(report.checks.filter((c) => c.status === 'FAIL').map((c) => [c.id, c.detail]), kind).toEqual([[holding[0], `${kind} (test)`]]);
    }
    expect(new Set(FRAME_CHECKS.map((c) => c.id)).size).toBe(FRAME_CHECKS.length);
  });

  it('KI-979: a check that is not PASS names the sections a rewrite needs, and none where it cannot say', () => {
    const at = (kind: 'WORDS' | 'SPOILER' | 'PARTS', severity: 'PROBLEM' | 'WARNING', n: number | null) => ({ kind, severity, section: n, part: null, ref: null, detail: 'x (test)' });
    const sections = (findings: Parameters<typeof frameReport>[0], extra: Partial<Parameters<typeof frameReport>[1]> = {}) =>
      Object.fromEntries(frameReport(findings, { ...plain, ...extra }).checks.flatMap((c) => (c.sections ? [[c.id, c.sections]] : [])));
    // Once each and in order; with a problem, the problems' parts alone (the warnings' parts pass as they are).
    expect(sections([at('SPOILER', 'PROBLEM', 3), at('SPOILER', 'PROBLEM', 1), at('SPOILER', 'PROBLEM', 3), at('WORDS', 'PROBLEM', 5), at('WORDS', 'WARNING', 2)])).toEqual({ 'episode.spoilers': [1, 3], 'episode.words': [5] });
    expect(sections([at('WORDS', 'WARNING', 2)])).toEqual({ 'episode.words': [2] });
    // A finding about the whole script: no list, so the whole script is what is rewritten.
    expect(sections([at('PARTS', 'PROBLEM', 2), at('PARTS', 'PROBLEM', null)])).toEqual({});
    // The fact check's open issues, by their block; one that names none leaves the list out.
    const open = (ref: string) => ({ ref, severity: 'CRITICAL' as const, kind: 'WRONG_NUMBER', note: 'wrong (test)', resolution: 'open: for the editor' });
    expect(sections([], { factCheck: { verdict: 'x', issues: [open('4.2'), open('1.1')] } })).toEqual({ 'episode.fact-check': [1, 4] });
    expect(sections([], { factCheck: { verdict: 'x', issues: [open('4.2'), open('the intro')] } })).toEqual({});
    // A missing fact check is settled by a fact check, never by a rewrite: it names no section.
    expect(sections([], { factCheck: null, unavailable: 'down (test)', unchecked: [1, 2] })).toEqual({});
    // A report saved before the sections were kept still reads.
    const saved = QualityReport.parse(JSON.parse(JSON.stringify(frameReport([at('WORDS', 'WARNING', 2)], plain))));
    expect(saved.checks.find((c) => c.id === 'episode.words')!.sections).toEqual([2]);
    const { sections: _none, ...older } = saved.checks[0]!;
    expect(QualityReport.parse({ ...saved, checks: [older] }).checks[0]).toEqual(older);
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
    // KI-979: the writer's thinking counts against its limit too, so it has twice the 16k its parts were given.
    expect(episodeConfigOf({ ...DEFAULT_SCRIPT_CONFIG, maxTokens: { ...DEFAULT_SCRIPT_CONFIG.maxTokens, factCheck: 50_000 } }).maxTokens).toEqual({ write: 32_000, repair: 32_000, factCheck: 50_000 });
  });

  it('KI-979: an answer cut off at the limit is asked for once more, at medium effort; any other failure is not', async () => {
    const cutOff = () => new ProviderError('anthropic', 'episode-script.write: output truncated at max_tokens=32000', false);
    const run = async (answers: (Error | string)[], known = false) => {
      const asked: (ReasoningEffort | undefined)[] = [];
      let kept = 0;
      let before = 0;
      const ask = async (effort?: ReasoningEffort) => {
        asked.push(effort);
        const next = answers.shift()!;
        if (next instanceof Error) throw next;
        return next;
      };
      const o = { known, keep: async () => { kept += 1; }, before: async () => { before += 1; } };
      const out = await onceMoreWhenCutOff(ask, o).catch((e: unknown) => e);
      return { out, asked, kept, before };
    };
    expect(await run(['the parts'])).toEqual({ out: 'the parts', asked: [undefined], kept: 0, before: 0 });
    expect(await run([cutOff(), 'the parts'])).toEqual({ out: 'the parts', asked: [undefined, 'medium'], kept: 1, before: 1 });
    // Cut off in an earlier attempt: the full ask is not bought again.
    expect(await run(['the parts'], true)).toEqual({ out: 'the parts', asked: ['medium'], kept: 0, before: 1 });
    // Cut off twice: it fails as it did before, never a third paid ask.
    const twice = await run([cutOff(), cutOff(), 'never asked']);
    expect(twice).toMatchObject({ asked: [undefined, 'medium'], kept: 1, before: 1 });
    expect((twice.out as Error).message).toContain('output truncated');
    const credit = await run([new ProviderError('anthropic', 'no credit (test)', false, { status: 402 })]);
    expect(credit).toMatchObject({ asked: [undefined], kept: 0, before: 0 });
    // The cost ceiling is asked before the second call: over it, nothing more is bought, and the cut-off is kept.
    const over = new Error('over the ceiling (test)');
    let calls = 0;
    let kept = 0;
    const overIt = { known: false, keep: async () => { kept += 1; }, before: async () => { throw over; } };
    await expect(onceMoreWhenCutOff(async () => { calls += 1; throw cutOff(); }, overIt)).rejects.toBe(over);
    expect([calls, kept]).toEqual([1, 1]);
  });
});

describe('the rubric and the prompts', () => {
  it("episode-script.3 is the SCRIPT gate's data: the six §7.4 criteria, pass score 7.5", () => {
    expect(Rubric.parse(EPISODE_SCRIPT_RUBRIC)).toEqual(EPISODE_SCRIPT_RUBRIC);
    expect(EPISODE_SCRIPT_RUBRIC).toMatchObject({ gate: 'SCRIPT', version: 'episode-script.3', passScore: 7.5 });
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

describe('what the reviewer called wrong is no proof of it in the presenter’s parts (KI-995)', () => {
  const gold = dossierOf(['On the night of 15 May 1855 gold worth £12,000 left London on the night train.']);
  const remark = 'One page wrongly gives 1857 as the year, £21,000 as its worth and Fakerton as the place';
  const open = [
    { question: `${remark}.`, whyUnresolved: REVIEW_LEFT_OPEN, whatWouldResolveIt: '', claimKeys: ['C001'] },
  ];
  const found = (text: string, words: Parameters<typeof withWords>[1]) => {
    const story = EvidenceBase.union([{ prefix: 'S1', base: withWords(gold, words) }]);
    return checkSourcing(section('CONCLUSION', 5, [doc(text, ['S1:C001'])]), story).map((f) => `${f.kind} ${f.severity}`);
  };

  it.each([
    ['its reason in the notes', { notes: { C001: `Reviewer: ${remark}; the quotation has 1855 and £12,000` } }],
    ['a remark nobody settled', { open }],
    ['the summary it is about', { open, summary: 'In 1857 gold worth £21,000 was taken at Fakerton.' }],
  ])('%s: the wrong sum, year and place are each a problem', (_where, words) => {
    for (const line of ['The gold was worth £21,000.', 'It left in 1857.', 'The gold left Fakerton.']) {
      expect(found(line, words), line).toEqual(['UNSOURCED PROBLEM']);
    }
    expect(found('It left London in 1855, worth £12,000.', words)).toEqual([]);
  });
});
