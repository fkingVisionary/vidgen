import { EvidenceBase, checkFigures } from '@docengine/story/shared';
import { fakeEvidenceInput } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { allBlocks } from './draft.ts';
import { checkSourcing } from './episode.ts';
import { bareNumberWords, blockFigures, figuresResting } from './figures.ts';
import { reviewPatch } from './review.ts';
import { SCRIPT_BLOCKING, SCRIPT_WARNINGS, checkScript } from './rules.ts';
import { buildScope, type ScriptScope } from './scope.ts';
import {
  fixtureArchitecture,
  fixtureBlock,
  fixtureDraft,
  fixtureScope,
  syntheticDraft,
  syntheticScope,
} from './testing.ts';

/** The fixture with the craftsman's wage (C018) cited beside the court case: its evidence supports money context. */
function moneyScope(): ScriptScope {
  const architecture = fixtureArchitecture();
  const court = architecture.sequences[1]!;
  court.beats[0]!.claimKeys.push('C018');
  court.claimKeys.push('C018');
  return buildScope({ architectureId: 'arch-test', architectureVersion: 1, architecture, evidence: new EvidenceBase(fakeEvidenceInput()) });
}

/** Nothing found: no figure without a claim, no claim to link, no number in words to warn of. */
const NONE = { unsupported: [], links: [], unstated: [], weak: [] };

describe('a block’s figures, read as narration says them (KI-925)', () => {
  const scope = fixtureScope();
  // C003: "An auction in Alkmaar on 5 February 1637 sold bulbs for a total of 90,000 guilders."
  const auction = (text: string, claimKeys = ['C003']) => blockFigures(text, claimKeys, scope);

  it('checks a figure in words, and a figure with its scale word, against the claims', () => {
    expect(auction('The Alkmaar sale raised ninety thousand guilders.')).toEqual(NONE);
    expect(auction('The Alkmaar sale raised 90 thousand guilders.')).toEqual(NONE);
    expect(auction('The Alkmaar sale raised ninety million guilders.').unsupported).toEqual(['ninety million']);
    expect(auction('The Alkmaar sale raised 90 million guilders.').unsupported).toEqual(['90 million']);
    // No scale word from a thousand up: a number in words to warn of (KI-925).
    expect(auction('The Alkmaar sale raised nine hundred guilders.')).toEqual({ ...NONE, unstated: ['nine hundred'] });
    // What it never read, it still does not: small counts, ordinals, a year said in words.
    expect(auction('Six buyers came on the fifth of February, in sixteen thirty-seven.')).toEqual(NONE);
  });

  it('links the claim of the architecture that states an uncited figure in words', () => {
    // C008 (cited by the architecture): "... bulbs he had bought for 1,200 guilders."
    const text = 'It seems one buyer had agreed to pay twelve hundred guilders.';
    expect(blockFigures(text, ['C002'], scope).links).toEqual([{ figure: 'twelve hundred', claimKeys: ['C008'] }]);
    expect(fixtureBlock(scope, { text, infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['C002'] }).claimKeys).toEqual(['C002', 'C008']);
    // A claim the architecture does not cite (C003, the 90,000 guilders) is not linked: the figure stays unsupported.
    expect(auction('The Alkmaar sale raised ninety thousand guilders.', ['C002'])).toEqual({ ...NONE, unsupported: ['ninety thousand'] });
  });

  it('asks no claim for the comparison the evidence’s money context works out, and does for any other number in its place', () => {
    const mscope = moneyScope();
    const said = 'It appears a single bulb was offered for 5,500 guilders.';
    // 5,500 guilders over a wage of 300 a year: "more than eighteen years' pay" is in neither claim.
    expect(blockFigures(`${said} That was more than eighteen years' pay for a skilled craftsman.`, ['C009', 'C018'], mscope)).toEqual(NONE);
    expect(blockFigures(`${said} That was more than eighteen years’ pay for a skilled craftsman.`, ['C009', 'C018'], mscope)).toEqual(NONE);
    // Any other number in its place is asked for: a bare number in words, so as a warning (KI-925).
    expect(blockFigures(`${said} That was more than eighty years' pay for a skilled craftsman.`, ['C009', 'C018'], mscope)).toEqual({ ...NONE, unstated: ['eighty'] });
    expect(blockFigures(`${said} That was eighteen times what a bulb had cost.`, ['C009', 'C018'], mscope)).toEqual({ ...NONE, unstated: ['eighteen'] });
    // Where the evidence supports no such context, the words are a figure like any other.
    expect(blockFigures(`${said} That was more than eighteen years' pay for a skilled craftsman.`, ['C009'], scope)).toEqual({ ...NONE, unstated: ['eighteen'] });
  });

  it('KI-925: stops approval for a figure with a scale word or in digits; a bare number in words only warns', () => {
    // C003: 90,000 guilders, 5 February 1637. A scale word, in words or after digits (also digits under 10): blocking.
    for (const [text, figure] of [
      ['The Alkmaar sale raised ninety billion guilders.', 'ninety billion'],
      ['The Alkmaar sale raised 90 thousand million guilders.', '90 thousand million'],
      ['The Alkmaar sale raised nine thousand guilders.', 'nine thousand'],
      ['The Alkmaar sale raised 9 thousand guilders.', '9 thousand'],
      ['The Alkmaar sale raised about 7 million dollars.', '7 million'],
      ['The Alkmaar sale raised a million guilders.', 'a million'],
      ['The Alkmaar sale raised 45,000 guilders.', '45000'],
      ['The Alkmaar sale drew 45 buyers.', '45'],
    ] as const) {
      expect(auction(text), text).toEqual({ ...NONE, unsupported: [figure] });
    }
    // The writer's own arithmetic, a conversion, a count no claim gives: bare numbers in words, warned of.
    for (const [text, number] of [
      ['Eleven years later the bulbs were worth nothing.', 'eleven'],
      ['Within forty-eight hours the buyers were gone.', 'forty-eight'],
      ['He was nineteen years old.', 'nineteen'],
      ['Over two hundred years later the story was told again.', 'two hundred'],
      ['Twelve times a craftsman’s yearly wage.', 'twelve'],
      ['Thirteen buyers stood in the room.', 'thirteen'],
    ] as const) {
      expect(auction(text), text).toEqual({ ...NONE, unstated: [number] });
    }
    expect(['eleven', 'forty-eight', 'two hundred', 'a hundred', 'twenty two'].every(bareNumberWords)).toBe(true);
    expect(['four thousand', 'a thousand', 'thirty-nine billion', '39 thousand', '5 million', '4000', '22'].some(bareNumberWords)).toBe(false);
  });

  it('KI-925: finds nothing in a decade, a year or a range of years said in words, hyperbole, or a count', () => {
    for (const text of [
      'In the sixteen thirties Haarlem traded bulbs.',
      'By the eighteen hundreds the story had hardened into legend.',
      'In sixteen oh five nobody in Alkmaar traded bulbs.',
      'In the winter of sixteen thirty-six to thirty-seven prices peaked.',
      'It was not the year two thousand.',
      'The auctioneer had said it a thousand times, and there were a million ways it could go wrong.',
      'The taverns traded twenty-four hours a day.',
      'Alkmaar was in the top ten of the bulb towns.',
      'Ten. Nine. Eight. The hammer falls.',
    ]) {
      expect(auction(text), text).toEqual(NONE);
    }
  });
});

describe('the script rules on figures in words (KI-925)', () => {
  const scope = fixtureScope();
  const target = { minSec: 40, maxSec: 80, targetSec: 60 };
  const found = (text: string) => {
    const d = fixtureDraft(scope);
    const s = d.sections.find((x) => x.sequence === 2)!;
    s.blocks[1] = { ...fixtureBlock(scope, { text, infoClass: 'DOCUMENTED', beatIds: ['2.2'], claimKeys: ['C007'] }), key: s.blocks[1]!.key };
    return checkScript(d, scope, { target });
  };
  const blocking = (text: string) =>
    found(text)
      .filter((f) => SCRIPT_BLOCKING.includes(f.kind))
      .map((f) => `${f.kind} ${f.detail}`);
  /** The findings about figures, blocking or not. */
  const figures = (text: string) =>
    found(text)
      .filter((f) => f.kind === 'UNSUPPORTED_FIGURE' || f.kind === 'NUMBER_IN_WORDS_UNSTATED')
      .map((f) => `${f.kind} ${f.detail}`);

  it('block a figure in words that no claim states, and name it as the script says it', () => {
    expect(blocking('In April 1637 the courts sent four thousand unsettled contracts back to the towns.')).toEqual(['UNSUPPORTED_FIGURE Block 2.2: four thousand is in no claim of the approved architecture']);
    expect(blocking('In April 1637 the courts sent the unsettled contracts back to the towns, all six of them.')).toEqual([]);
  });

  it('find nothing new in the fixture script, whose every figure passed before', () => {
    const d = fixtureDraft(scope);
    expect(allBlocks(d).length).toBeGreaterThan(5);
    expect(checkScript(d, scope, { target }).filter((f) => f.kind === 'UNSUPPORTED_FIGURE' || f.kind === 'NUMBER_IN_WORDS_UNSTATED')).toEqual([]);
  });

  it('KI-925: warn of a bare number in words that no claim states, and never stop approval for it', () => {
    expect(SCRIPT_WARNINGS).toContain('NUMBER_IN_WORDS_UNSTATED');
    expect(SCRIPT_BLOCKING).not.toContain('NUMBER_IN_WORDS_UNSTATED');
    const warned = 'NUMBER_IN_WORDS_UNSTATED Block 2.2 says "eleven", which no claim of the approved architecture states; check it against the evidence (the writer’s own sum or conversion stands when it is right)'.replace('’', "'");
    expect(figures('Eleven years after April 1637 the courts had still not settled the contracts.')).toEqual([warned]);
    expect(blocking('Eleven years after April 1637 the courts had still not settled the contracts.')).toEqual([]);
    // A wrong count in words is a warning too (accepted: it cannot be told from the writer's arithmetic).
    expect(figures('In April 1637 thirteen courts sent the unsettled contracts back, within forty-eight hours.')).toEqual([warned.replace('"eleven"', '"thirteen", "forty-eight"')]);
    // A scale word beside it still stops approval, and each is reported under its own kind.
    expect(figures('Eleven years after April 1637 the courts sent four thousand contracts back.')).toEqual(['UNSUPPORTED_FIGURE Block 2.2: four thousand is in no claim of the approved architecture', warned]);
    // Digits are judged as they always were.
    expect(figures('In April 1637 the courts sent 48 contracts back.')).toEqual(['UNSUPPORTED_FIGURE Block 2.2: 48 is in no claim of the approved architecture']);
    // A decade, a year or a range said in words, hyperbole and a count: nothing at all.
    expect(figures('In the sixteen thirties, and in sixteen thirty-six to thirty-seven, the courts heard it a thousand times. Three. Two. One.')).toEqual([]);
    expect(figures('In April 1637 the courts sent the contracts back. Ten. Nine. Eight.')).toEqual([]);
  });
});

describe('a figure only a claim that is not established has (KI-997)', () => {
  const scope = syntheticScope({
    question: 'Who sold the tower?',
    claims: [
      {
        key: 'C001',
        statement: 'In 1925 a newspaper wrote that the tower was rusting, on 13 May.',
        verdict: 'PROBABLE',
      },
      { key: 'C004', statement: 'Victor Lustig met six scrap dealers in Paris.' },
      {
        key: 'C012',
        statement: 'A dealer paid seventy thousand francs, or 1,840 pounds, for the tower.',
        verdict: 'DISPUTED',
      },
      { key: 'C013', statement: 'Eleven letters were sent to 14 dealers.', verdict: 'UNVERIFIED' },
      { key: 'C014', statement: 'The tower was built in 1889 for a fair of 1889.' },
      { key: 'C015', statement: 'Some say it was built for only 20 years from 1889.', verdict: 'DISPUTED' },
    ],
    sequences: [
      {
        title: 'One',
        beats: [
          { id: 'B1', basis: 'DOCUMENTED', claimKeys: ['C004', 'C014'] },
          { id: 'B2', basis: 'UNCERTAIN', claimKeys: ['C001', 'C012', 'C013', 'C015'] },
        ],
      },
    ],
  });
  const read = (text: string) => {
    const f = blockFigures(text, ['C004'], scope);
    return {
      links: f.links.map((l) => `${l.figure} ${l.claimKeys.join(' ')}`),
      weak: f.weak.map((w) => `${w.figure} ${w.claimKey}`),
      unsupported: f.unsupported,
    };
  };

  it.each([
    // A year, a day of a month and a bare number in words are shared by chance: noted, never linked.
    ['Paris, 1925.', [], ['1925 C001']],
    ['On 13 May 1925 they met.', [], ['13 C001', '1925 C001']],
    ['On May 13, they met.', [], ['13 C001']],
    ['Eleven dealers came.', [], ['eleven C013']],
    // A sum, a count in digits or a figure with a scale word is what a claim is about: linked, and so judged.
    ['It cost seventy thousand francs.', ['seventy thousand C012'], []],
    ['It cost 1,840 pounds.', ['1840 C012'], []],
    ['He wrote to 14 dealers.', ['14 C013'], []],
    // The same number as a year and as a sum: the sum decides.
    ['In 1925 it cost 1925 pounds.', ['1925 C001'], []],
    // An established claim is linked whatever the figure is, and is taken before a doubtful one.
    ['Built in 1889, it stood.', ['1889 C014'], []],
  ])('%s', (text, links, weak) => {
    expect(read(text)).toEqual({ links, weak, unsupported: [] });
  });

  it.each([
    // Two of three: the text says it as money, the claim does, both count the same thing.
    ['A bribe of fifty kronor changed hands.', 'Fifty kronor changed hands.', true],
    ['The guard was paid 50 kronor.', 'They paid the guard fifty kronor.', true],
    ['The guard was paid 50 pounds.', 'The guard got fifty quid.', true],
    ['A dealer paid seventy francs.', 'He paid seventy.', true],
    // One alone is chance.
    ['A dealer paid seventy francs.', 'He was seventy.', false],
    ['A dealer paid seventy francs.', 'Seventy dealers came.', false],
    ['A dealer paid seventy francs.', 'He got home at seventy.', false],
    ['Eleven men waited in the hall.', 'He paid eleven.', false],
    ['The reward stood for seventy days.', 'He got seventy days.', false],
  ])('beside a doubtful "%s", a bare number in words is its sum or a chance: %s', (statement, text, sum) => {
    const doubtful = syntheticScope({
      question: 'Who paid?',
      claims: [
        { key: 'C001', statement: 'Six dealers met.' },
        { key: 'C002', statement, verdict: 'DISPUTED' },
      ],
      sequences: [
        {
          title: 'One',
          beats: [
            { id: 'B1', basis: 'DOCUMENTED', claimKeys: ['C001'] },
            { id: 'B2', basis: 'UNCERTAIN', claimKeys: ['C002'] },
          ],
        },
      ],
    });
    const f = blockFigures(text, ['C001'], doubtful);
    expect([f.links.length, f.weak.length]).toEqual(sum ? [1, 0] : [0, 1]);
  });

  it('names the figures a cited claim is there for', () => {
    const text = 'In 1889 it cost seventy thousand francs.';
    expect(figuresResting(text, ['C012', 'C014'], 'C012', scope)).toEqual(['seventy thousand']);
    expect(figuresResting(text, ['C012', 'C014', 'C015'], 'C015', scope)).toEqual([]);
    expect(figuresResting('It was paid for.', ['C012'], 'C012', scope)).toEqual([]);
  });

  it('leaves the claims a reviewer cites as they are: an edit back to the established claim stays there', () => {
    const line = 'Paris, 1925. Six dealers sit down for a secret meeting.';
    const draft = syntheticDraft(scope, [
      [{ text: line, infoClass: 'DOCUMENTED', beatIds: ['B1'], claimKeys: ['C004', 'C001'] }],
    ]);
    expect(allBlocks(draft)[0]!.claimKeys).toEqual(['C001', 'C004']);
    const change = {
      ref: '1.1',
      reason: 'The article is not what this says.',
      text: line,
      infoClass: null,
      claimKeys: ['C004'],
      beatIds: null,
    };
    const ctx = { scope, target: { minSec: 1, maxSec: 400, targetSec: 60 }, allowed: new Set([1]), base: null };
    const r = reviewPatch(draft, { edits: [change], removals: [], insertions: [] }, 'FACT_CHECKER', ctx);
    expect(r.changes[0]!.status).toBe('ACCEPTED');
    expect(allBlocks(r.draft)[0]!.claimKeys).toEqual(['C004']);
  });
});

describe('one rule for a rounded sum: the search for stories, the plan, the script and the presenter', () => {
  const claims = [
    { key: 'C001', statement: 'The car carried 294,307,500 yen in bonuses.' },
    { key: 'C002', statement: 'The police printed 780,000 pictures of the man.' },
    { key: 'C003', statement: 'They questioned 110,000 men.' },
    { key: 'C004', statement: 'The gold weighed 224 pounds.' },
  ];
  const beats = [{ id: '1.1', basis: 'DOCUMENTED' as const, claimKeys: claims.map((c) => c.key) }];
  const scope = syntheticScope({ question: 'Who took it?', claims, sequences: [{ title: 'One', beats }] });
  /** Where a line with this one cited claim is refused. */
  const refused = (line: string, key: string) => {
    const cited = [key];
    const block = { text: line, infoClass: 'DOCUMENTED' as const, claimKeys: cited };
    const places = {
      search: checkFigures([line], cited, scope.evidence).unsupported,
      plan: checkFigures([line], cited, scope.evidence, { strictYears: true, linkFrom: [] }).unsupported,
      script: blockFigures(line, cited, scope).unsupported,
      presenter: checkSourcing({ seq: 3, key: 'T1', blocks: [block] }, scope.evidence),
    };
    return Object.entries(places).flatMap(([place, found]) => (found.length ? [place] : []));
  };

  it.each([
    ['He drives away with 300 million yen.', 'C001'],
    ['He drives away with almost 300 million yen.', 'C001'],
    ['He drives away with nearly three hundred million yen.', 'C001'],
    ['They put up nearly 800,000 posters.', 'C002'],
    ['They put up nearly eight hundred thousand posters.', 'C002'],
    ['They write down more than 100,000 names.', 'C003'],
    ['The gold weighs more than 200 pounds.', 'C004'],
    ['The gold weighs over two hundred pounds.', 'C004'],
  ])('passes everywhere: %s', (line, key) => {
    expect(refused(line, key)).toEqual([]);
  });

  it.each([
    ['He drives away with 200 million yen.', 'C001'],
    ['He drives away with over 300 million yen.', 'C001'],
    ['They put up 800,000 posters.', 'C002'],
    ['They put up more than 800,000 posters.', 'C002'],
    ['They write down nearly 100,000 names.', 'C003'],
    ['The gold weighs more than 300 pounds.', 'C004'],
    ['The gold weighs nearly 200 pounds.', 'C004'],
  ])('stops everywhere: %s', (line, key) => {
    expect(refused(line, key)).toEqual(['search', 'plan', 'script', 'presenter']);
  });

  it('links the claim whose sum a line rounds and does not cite', () => {
    expect(blockFigures('They put up nearly 800,000 posters.', ['C003'], scope)).toEqual({
      ...NONE,
      links: [{ figure: '800000', claimKeys: ['C002'] }],
    });
  });
});
