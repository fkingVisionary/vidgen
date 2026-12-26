import { describe, expect, it } from 'vitest';
import { compareDrafts, diffBlocks, evidenceChanges, wordDiff } from './compare.ts';
import {
  allBlocks,
  applyPerformance,
  cleanRef,
  mergePronunciations,
  normalizeBlock,
  parseRef,
  sectionsFromWriter,
} from './draft.ts';
import type { WriterBlock } from './schemas.ts';
import { fixtureDraft, fixtureScope } from './testing.ts';

const scope = fixtureScope();
const block = (text: string, extra: Partial<WriterBlock> = {}): WriterBlock => ({ text, infoClass: 'DOCUMENTED', beatIds: ['2.2'], claimKeys: ['C007'], speakerId: null, speechKind: null, visual: { intent: 'DOCUMENT', mustShow: [], mustAvoid: [], priority: 'NORMAL', note: '' }, ...extra });

describe('a draft from the writer', () => {
  it('has one section per sequence asked for, in architecture order, with keys, timing and presentation derived', () => {
    const notes: string[] = [];
    const sections = sectionsFromWriter(
      {
        sections: [
          { sequence: 2, blocks: [block('In April 1637 the courts sent the contracts back.', { claimKeys: ['C007', 'C999'], beatIds: ['2.2', '9.9'] })] },
          { sequence: 7, blocks: [block('Out of scope.')] },
        ],
        centralQuestion: { posedIn: '2.1', answeredIn: '5.5' },
        changeLog: { summary: '', changes: [] },
      },
      scope,
      [1, 2],
      new Map(),
      notes,
    );
    expect(sections.map((s) => `${s.key} ${s.blocks.map((b) => b.key).join(',')}`)).toEqual(['SC01 ', 'SC02 2.1']);
    expect(sections[1]!.blocks[0]).toMatchObject({ claimKeys: ['C007'], beatIds: ['2.2'], centralQuestion: 'POSED', wordCount: 10, generatedText: 'In April 1637 the courts sent the contracts back.' });
    expect(notes).toEqual([
      'The writer returned section 7, which was not asked for; ignored',
      'Block 2.1: C999 not in the approved dossier; dropped',
      'Block 2.1: beat 9.9 is not in the architecture; dropped',
      'The central question is answered in 5.5, which is not a block of the script; ignored',
    ]);
  });
});

describe('small slips of a writer that has the facts right (KI-997)', () => {
  const read = (extra: Partial<WriterBlock>, text = 'In April 1637 the courts sent the contracts back.') => {
    const notes: string[] = [];
    const b = normalizeBlock(block(text, extra), scope, notes, 'Block 2.1');
    return { ...b, notes };
  };

  it.each([
    ['c007', '2.2'],
    ['[C007]', '[2.2]'],
    ['Claim C007', 'beat 2.2'],
    ['"C007",', 'Beat 2.2.'],
    ['C7', '2.2'],
    ['C0007', '2.2'],
    ['C007 (ESTABLISHED)', '2.2'],
    ['C007 ESTABLISHED', '2.2'],
  ])('reads %s and %s as the ids they mean, without a note', (claim, beat) => {
    const b = read({ claimKeys: [claim], beatIds: [beat] });
    expect([b.claimKeys, b.beatIds, b.notes]).toEqual([['C007'], ['2.2'], []]);
  });

  it('reads several claims in one string, in a detail to show too', () => {
    const visual = block('').visual;
    const mustShow = [{ detail: 'the contracts', claimKeys: ['claims C7 and C010'] }];
    const b = read({ claimKeys: ['C007, C010'], beatIds: ['2.2'], visual: { ...visual, mustShow } });
    expect([b.claimKeys, b.visual.mustShow[0]!.claimKeys, b.notes]).toEqual([['C007', 'C010'], ['C007', 'C010'], []]);
  });

  it('never guesses an id: one that is nobody’s is dropped and noted as it was written', () => {
    const b = read({ claimKeys: ['C007-C010', 'C0070', 'C007'], beatIds: ['2', '2.20', '2.2'] });
    expect([b.claimKeys, b.beatIds]).toEqual([['C007'], ['2.2']]);
    expect(b.notes).toEqual([
      'Block 2.1: C007-C010, C0070 not in the approved dossier; dropped',
      'Block 2.1: beat 2 is not in the architecture; dropped',
      'Block 2.1: beat 2.20 is not in the architecture; dropped',
    ]);
  });

  it.each([
    ['NARRATOR', null, 'Block 2.1: the speaker "NARRATOR" is the narrator'],
    ['none', null, 'Block 2.1: the speaker "none" is the narrator'],
    ['', null, null],
    ['R1', 'R1', null],
    ['Cornelis Proefman', 'R1', 'Block 2.1: the speaker "Cornelis Proefman" is R1'],
    ['Testbroek', 'R2', 'Block 2.1: the speaker "Testbroek" is R2'],
    // Nobody of the cast, or a name with a word more than theirs: left for the rules, which refuse it.
    ['Jan Mulder', 'Jan Mulder', null],
    ['Charles Mackay', 'Charles Mackay', null],
  ])('reads the speaker %j as %j', (speakerId, id, note) => {
    const b = read({ speakerId, speechKind: 'RECORDED_QUOTE' });
    expect([b.speakerId, b.speechKind]).toEqual([id, id ? 'RECORDED_QUOTE' : null]);
    expect(b.notes).toEqual(note ? [note] : []);
  });

  it('leaves a speaker two people could be', () => {
    const cast = new Map(scope.cast);
    cast.set('R3', {
      member: { ...cast.get('R2')!.member, id: 'R3', name: 'Jan Mulder' },
      fictional: false,
      tokens: ['jan', 'mulder'],
    });
    const b = normalizeBlock(block('He refused.', { speakerId: 'Jan' }), { ...scope, cast }, [], 'Block 2.1');
    expect(b.speakerId).toBe('Jan');
  });

  it.each([
    // Told as documented on beats that are all uncertain: uncertain, and so held to the words of its claims' verdicts.
    ['DOCUMENTED', ['3.1'], ['C010'], 'UNCERTAIN'],
    ['DOCUMENTED', ['3.1', '2.1'], ['C010', 'C008'], 'UNCERTAIN'],
    // A framing line that cites the claims of its beats states facts: it has their class.
    ['FRAMING', ['2.2'], ['C007'], 'DOCUMENTED'],
    ['FRAMING', ['3.1'], ['C010'], 'UNCERTAIN'],
    ['FRAMING', ['2.2', '3.1'], ['C007', 'C010'], 'UNCERTAIN'],
    // With established claims only, no verdict would ask for words of doubt: the class stays, and stops the block.
    ['DOCUMENTED', ['3.1'], ['C007'], 'DOCUMENTED'],
    ['FRAMING', ['3.1'], ['C007'], 'FRAMING'],
    ['FRAMING', ['2.2', '3.1'], ['C007'], 'FRAMING'],
    // Anything else is as it was: the rules judge it.
    ['DOCUMENTED', ['2.2', '3.1'], ['C007', 'C010'], 'DOCUMENTED'],
    ['DOCUMENTED', ['1.1'], ['C002'], 'DOCUMENTED'],
    ['DOCUMENTED', [], ['C007'], 'DOCUMENTED'],
    ['UNCERTAIN', ['2.2'], ['C007'], 'UNCERTAIN'],
    ['RECONSTRUCTION', ['2.2'], ['C007'], 'RECONSTRUCTION'],
    ['FICTION', ['2.2'], ['C007'], 'FICTION'],
    ['FRAMING', ['2.2'], [], 'FRAMING'],
    ['FRAMING', ['1.3'], ['C007'], 'FRAMING'],
  ] as const)('%s on beats %j citing %j is %s', (infoClass, beatIds, claimKeys, is) => {
    const b = read({ infoClass, beatIds: [...beatIds], claimKeys: [...claimKeys] }, 'So what happened then?');
    expect(b.infoClass).toBe(is);
    expect(b.notes).toEqual(
      infoClass === is ? [] : [`Block 2.1: ${infoClass} on ${beatIds.join(', ')}; told as ${is}`],
    );
  });

  it('reads a block reference as the request prints it, and never another block', () => {
    for (const ref of ['2.5', '[2.5]', 'Block 2.5', 'S2.5', '2.5.', '(2.5)', 'Block [2.5]']) {
      expect([cleanRef(ref), parseRef(ref)], ref).toEqual(['2.5', { sequence: 2, index: 4 }]);
    }
    for (const ref of ['2', 'S2', '2.5.1', '2.5 and 2.6', '2-5', 'after 2.5', ''])
      expect(parseRef(ref), ref).toBeNull();
    expect(parseRef('2.55')).toEqual({ sequence: 2, index: 54 });
  });
});

describe('the performance pass', () => {
  it('sets delivery only where listed, keeps emphasis to words in the text, and flags pronunciations to check', () => {
    const d = fixtureDraft(scope);
    const notes: string[] = [];
    const out = applyPerformance(
      d,
      {
        blocks: [{ ref: '3.1', pace: 'SLOW', energy: 'LOW', emotion: 'SOMBER', emphasis: [{ text: 'archives', level: 'STRONG' }, { text: 'nowhere', level: 'LIGHT' }], pauseBefore: { length: 'SHORT', reason: 'TRANSITION' }, pauseAfter: { length: 'LONG', reason: 'REVEAL' } }],
        pronunciations: [{ term: 'Proefman', respelling: 'PROOF-mahn', ipa: null, language: 'Dutch', confidence: 'MEDIUM', note: 'Check (test).' }],
        notes: [],
      },
      scope,
      new Set([1, 2, 3]),
      notes,
    );
    const b = allBlocks(out).find((x) => x.key === '3.1')!;
    expect(b.delivery).toMatchObject({ pace: 'SLOW', emotion: 'SOMBER', emphasis: [{ text: 'archives', level: 'STRONG' }], pauseAfter: { length: 'LONG', reason: 'REVEAL' } });
    expect(allBlocks(out).filter((x) => x.key !== '3.1').every((x) => x.delivery.pace === 'NORMAL' && x.delivery.pauseAfter.length === 'NONE')).toBe(true);
    expect(notes).toEqual(['Performance: emphasis on "nowhere" in 3.1 is not in its text; dropped']);
    expect(out.pronunciations).toEqual([{ term: 'Proefman', respelling: 'PROOF-mahn', ipa: null, language: 'Dutch', confidence: 'MEDIUM', note: 'Check (test).', needsReview: true, source: 'MODEL' }]);
  });

  it('never replaces an editor-confirmed pronunciation with a model one', () => {
    const editor = { term: 'Proefman', respelling: 'PROOF-man', ipa: null, language: 'Dutch', confidence: 'HIGH' as const, note: '', needsReview: false, source: 'EDITOR' as const };
    const model = { ...editor, respelling: 'PROFF-man', source: 'MODEL' as const, needsReview: true };
    expect(mergePronunciations([editor], [model])).toEqual([editor]);
  });
});

describe('comparing versions', () => {
  it('lists blocks as unchanged, removed or added, in order', () => {
    const d = fixtureDraft(scope);
    const a = d.sections[1]!.blocks;
    const b = [a[0]!, { ...a[1]!, text: 'The courts sent the contracts back to the towns.' }];
    expect(diffBlocks(a, b).map((x) => `${x.op}: ${x.text}`)).toEqual([
      `same: ${a[0]!.text}`,
      `added: The courts sent the contracts back to the towns.`,
      `removed: ${a[1]!.text}`,
    ]);
  });

  it('counts the words removed and added, and whether the evidence moved', () => {
    expect(wordDiff('the court sent the contracts back'.split(' '), 'in the end the court sent them back'.split(' '))).toEqual({ removed: 2, added: 4 });
    expect(wordDiff([], ['a', 'b'])).toEqual({ removed: 0, added: 2 });
    const d = fixtureDraft(scope);
    const refined = { ...d, sections: d.sections.map((s) => (s.sequence === 2 ? { ...s, blocks: [{ ...s.blocks[0]!, text: `${s.blocks[0]!.text} Plainly.` }, ...s.blocks.slice(1)] } : s)) };
    const cmp = compareDrafts(d, refined);
    expect(cmp.totals).toMatchObject({ sectionsChanged: 1, wordsRemoved: 0, wordsAdded: 1 });
    expect(cmp.sections[1]!.words).toMatchObject({ removed: 0, added: 1 });
    expect(evidenceChanges(d, refined)).toEqual({ claimsAdded: [], claimsRemoved: [], figuresAdded: [], figuresRemoved: [] });
    // Section 2 replaced by one block citing a new claim and saying a new figure: what it dropped is listed too.
    const moved = { ...d, sections: d.sections.map((s) => (s.sequence === 2 ? { ...s, blocks: [{ ...s.blocks[0]!, text: 'Some 7,123 people watched.', claimKeys: ['C999'] }] } : s)) };
    const before = new Set(d.sections[1]!.blocks.flatMap((b) => b.claimKeys));
    const elsewhere = new Set(d.sections.filter((s) => s.sequence !== 2).flatMap((s) => s.blocks.flatMap((b) => b.claimKeys)));
    expect(evidenceChanges(d, moved)).toMatchObject({ claimsAdded: ['C999'], claimsRemoved: [...before].filter((k) => !elsewhere.has(k)).sort(), figuresAdded: ['7123'] });
  });
});
