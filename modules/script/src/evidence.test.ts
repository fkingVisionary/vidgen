import { REVIEW_LEFT_OPEN, type ClaimVerdict, type RuntimeTarget } from '@docengine/core';
import type { EvidenceBase } from '@docengine/story/shared';
import { withWords } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { claimLinksLost, doubtTold, evidenceInvariants } from './evidence.ts';
import { checkScript, SCRIPT_BLOCKING, type ScriptFinding } from './rules.ts';
import { buildScope, castTokens, namedIn } from './scope.ts';
import { syntheticDraft, syntheticScope } from './testing.ts';

/**
 * The evidence invariants on synthetic films — history, science, business,
 * biography: a truth status never upgraded, every assertion about a person
 * resting on a claim the block cites, and claim links kept when a sentence
 * is kept or moved.
 */

const TARGET: RuntimeTarget = { minSec: 10, maxSec: 400, targetSec: 200 };
const kinds = (fs: readonly ScriptFinding[], kind: ScriptFinding['kind']) => fs.filter((f) => f.kind === kind);

// ── History: a historical figure and an uncertain event ──────────────────────

const history = syntheticScope({
  question: 'Did the general really burn the bridge?',
  claims: [
    { key: 'H1', statement: 'General Aldo Ferrant commanded the northern army in 1809.', importance: 'KEY' },
    { key: 'H2', statement: 'A popular story says Ferrant burned the bridge to stop his own men retreating.', verdict: 'MYTH', importance: 'KEY' },
    { key: 'H3', statement: 'The bridge was probably destroyed by the spring flood.', verdict: 'PROBABLE', importance: 'KEY' },
    { key: 'H4', statement: 'Ferrant resigned his command after the campaign.', importance: 'SUPPORTING' },
    { key: 'H5', statement: 'Ferrant went to the capital after the war.', importance: 'SUPPORTING' },
  ],
  cast: [{ id: 'R1', name: 'Aldo Ferrant', kind: 'REAL_PERSON', description: 'General commanding the northern army.', claimKeys: ['H1', 'H4'] }],
  sequences: [
    { title: 'The general', beats: [{ id: '1.1', basis: 'DOCUMENTED', function: 'ORIENTATION', claimKeys: ['H1'], castIds: ['R1'] }] },
    { title: 'The legend', beats: [{ id: '2.1', basis: 'UNCERTAIN', function: 'CONFLICT', claimKeys: ['H2'] }, { id: '2.2', basis: 'RECONSTRUCTION', function: 'ESCALATION', claimKeys: ['H1'] }] },
    { title: 'The flood', beats: [{ id: '3.1', basis: 'UNCERTAIN', function: 'REVEAL', claimKeys: ['H3'] }, { id: '3.2', basis: 'DOCUMENTED', function: 'CONSEQUENCE', claimKeys: ['H4', 'H5'], castIds: ['R1'] }] },
  ],
});

describe('a doubt is told of the claim it is about (KI-997)', () => {
  const statements: Record<string, [ClaimVerdict, string]> = {
    G1: ['ESTABLISHED', 'The night guard Tomas Brekke found the empty frames.'],
    G2: ['UNVERIFIED', 'The night guard Tomas Brekke was drunk on duty.'],
    G3: ['PROBABLE', 'Observers reported that each flock seemed to have a leader, a tall bird that kept watch.'],
    G4: ['MYTH', 'The thieves left a rose in each empty frame.'],
  };
  const evidence = {
    claim: (key: string) => {
      const c = statements[key];
      return c ? ({ verdict: c[0], statement: c[1] } as ReturnType<EvidenceBase['claim']>) : undefined;
    },
  };

  it.each([
    // It shares a word with the claim; one that another cited claim has too does not tell which is doubted.
    ['Nobody can prove that Brekke was drunk.', 'G2', true],
    ['Nobody can prove that Brekke lied. Brekke was drunk on duty.', 'G2', false],
    // One shared word is not enough beside a sentence that tells the claim, unless the doubt says nothing else.
    ['Nobody can prove that a rose is a clue. The thieves left a rose in each empty frame.', 'G4', false],
    ['Nobody can prove the rose. The thieves left a rose in each empty frame.', 'G4', true],
    ['Every wall got its rose. Nobody can prove that thieves love flowers.', 'G4', true],
    // It says nothing but the doubt, after the claim, or first of all.
    ['Brekke was drunk on duty. Nobody can prove it.', 'G2', true],
    ['Nobody can prove it. Brekke was drunk on duty.', 'G2', true],
    ['Brekke found the frames. Nobody can prove it. Brekke was drunk on duty.', 'G2', false],
    // The claim's own words of doubt; a doubt that always counted.
    ['The birds seemed to have officers. Each flock had a leader that kept watch.', 'G3', true],
    ['The museum was said to be haunted. Legend says so. The thieves left a rose in each frame.', 'G4', true],
    // No sentence tells the claim in its words: only a doubt that says nothing else is taken for one about it.
    ['Every gang has its flower. Nobody can prove a thing about theirs.', 'G4', true],
    ['Every gang has its flower. The police shrug. Nobody can prove a word of it.', 'G4', true],
    ['Every gang has its flower. Nobody can prove that the driver helped.', 'G4', false],
    ['Nobody can prove that the driver helped. Every gang has its flower.', 'G4', false],
    ['Nobody can prove that they said it with flowers.', 'G4', true],
    // Nothing to doubt.
    ['Brekke found the empty frames.', 'G1', true],
    ['Brekke was drunk on duty.', 'G9', true],
  ])('%s (%s): %s', (text, key, told) => {
    expect(doubtTold(text, key, ['G1', key], evidence)).toBe(told);
  });
});

describe('truth status never upgraded (history)', () => {
  const film = (legend: string, scene: string, framing = 'So what really happened at the bridge?') =>
    syntheticDraft(history, [
      [
        { text: framing, infoClass: 'FRAMING', extra: { centralQuestion: 'POSED' } },
        { text: 'In 1809 General Aldo Ferrant commanded the northern army.', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['H1'] },
      ],
      [
        { text: legend, infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['H2'] },
        { text: scene, infoClass: 'RECONSTRUCTION', beatIds: ['2.2'], claimKeys: ['H1'] },
      ],
      [
        { text: 'The bridge was probably destroyed by the spring flood.', infoClass: 'UNCERTAIN', beatIds: ['3.1'], claimKeys: ['H3'], extra: { centralQuestion: 'ANSWERED' } },
        { text: 'After the campaign Ferrant resigned his command.', infoClass: 'DOCUMENTED', beatIds: ['3.2'], claimKeys: ['H4'] },
      ],
    ]);

  it('flags a legend told as "what probably happened", a reconstruction presented as probable history, and lets a PROBABLE claim say "probably"', () => {
    const drifted = film('The story goes that Ferrant probably burned the bridge himself.', 'What probably happened that night is simple: the men panicked at the river.');
    const fs = evidenceInvariants(drifted, history, null);
    expect(kinds(fs, 'UNCERTAINTY_UPGRADED').map((f) => f.detail)).toEqual([
      'Block 2.1: "probably" upgrades H2 (MYTH) to probable — word it as its verdict requires',
      'Block 2.2: "What probably happened" presents a reconstruction as probable history, and no PROBABLE claim stands behind it — tell it as the scene or question it is, or cite the claim that makes it probable',
    ]);
    // Blocking: no change may introduce it.
    expect(SCRIPT_BLOCKING).toContain('UNCERTAINTY_UPGRADED');
    // The legend framed as a legend, the scene as a scene, the question as a question: nothing to flag.
    const honest = film('The story goes that Ferrant burned the bridge to stop his own men retreating.', 'The river is loud. The men wait for an order.', 'So what probably happened at the bridge?');
    expect(kinds(evidenceInvariants(honest, history, null), 'UNCERTAINTY_UPGRADED')).toEqual([]);
  });

  it('blocks a sentence about the general that says what an uncited claim says', () => {
    const draft = film('The story goes that Ferrant burned the bridge to stop his own men retreating.', 'The river is loud. The men wait for an order.');
    draft.sections[0]!.blocks[1]!.text = 'In 1809 General Aldo Ferrant commanded the northern army, and he resigned his command soon after.';
    const fs = checkScript(draft, history, { target: TARGET });
    expect(kinds(fs, 'ASSERTION_UNCITED').map((f) => f.detail)).toEqual([
      'Block 1.2: "In 1809 General Aldo Ferrant commanded the northern army, and he…" says of Aldo Ferrant what H4 (ESTABLISHED) carries (resign), but the block does not cite H4 — cite it, worded as its verdict requires, or cut it',
    ]);
    // Cited, it rests on its claim.
    draft.sections[0]!.blocks[1]!.claimKeys = ['H1', 'H4'];
    expect(kinds(checkScript(draft, history, { target: TARGET }), 'ASSERTION_UNCITED')).toEqual([]);
    // A light verb another claim happens to use ("went") ties nothing: only what the sentence asserts does.
    draft.sections[0]!.blocks[1]!.claimKeys = ['H1'];
    draft.sections[0]!.blocks[1]!.text = 'In 1809 General Aldo Ferrant commanded the northern army, and he went to the river every morning.';
    expect(kinds(checkScript(draft, history, { target: TARGET }), 'ASSERTION_UNCITED')).toEqual([]);
  });
});

// ── Science: a discovery and competing explanations ──────────────────────────

const science = syntheticScope({
  question: 'Why did the lake turn red?',
  claims: [
    { key: 'S1', statement: 'The lake turned red in the summer of 1962.', importance: 'KEY' },
    { key: 'S2', statement: 'Scientists disagree whether algae or iron caused the colour.', verdict: 'DISPUTED', importance: 'KEY' },
  ],
  sequences: [
    { title: 'The colour', beats: [{ id: '1.1', basis: 'DOCUMENTED', function: 'COLD_OPEN', claimKeys: ['S1'] }] },
    { title: 'The explanations', beats: [{ id: '2.1', basis: 'UNCERTAIN', function: 'INVESTIGATION', claimKeys: ['S2'] }] },
  ],
});

describe('competing explanations stay competing (science)', () => {
  it('flags "most likely" for a disputed explanation, and accepts saying it is disputed', () => {
    const draft = (text: string) =>
      syntheticDraft(science, [
        [{ text: 'In the summer of 1962 the lake turned red.', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['S1'], extra: { centralQuestion: 'POSED' } }],
        [{ text, infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['S2'], extra: { centralQuestion: 'ANSWERED' } }],
      ]);
    expect(kinds(evidenceInvariants(draft('It was most likely the algae, though some scientists disagree.'), science, null), 'UNCERTAINTY_UPGRADED').map((f) => f.ref)).toEqual(['2.1']);
    expect(kinds(evidenceInvariants(draft('Scientists still disagree: algae, or iron.'), science, null), 'UNCERTAINTY_UPGRADED')).toEqual([]);
  });
});

// ── Business and biography: claim links kept when a sentence moves ──────────

const business = syntheticScope({
  question: 'How did the bakery chain grow so fast?',
  claims: [
    { key: 'B1', statement: 'Corra Bakeries opened forty shops between 1998 and 2003.', importance: 'KEY' },
    { key: 'B2', statement: 'Founder Ida Corra borrowed against her house to open the first shop.', importance: 'KEY' },
    { key: 'B3', statement: 'The chain closed most shops in 2009.', importance: 'KEY' },
  ],
  cast: [{ id: 'R1', name: 'Ida Corra', kind: 'REAL_PERSON', description: 'Founder of the bakery chain.', claimKeys: ['B2'] }],
  sequences: [
    { title: 'The start', beats: [{ id: '1.1', basis: 'DOCUMENTED', function: 'STAKES', claimKeys: ['B2'], castIds: ['R1'] }] },
    { title: 'The rise', beats: [{ id: '2.1', basis: 'DOCUMENTED', function: 'ESCALATION', claimKeys: ['B1'] }] },
    { title: 'The fall', beats: [{ id: '3.1', basis: 'DOCUMENTED', function: 'CONSEQUENCE', claimKeys: ['B3'] }] },
  ],
});

describe('claim links kept (business)', () => {
  const before = () =>
    syntheticDraft(business, [
      [{ text: 'To open her first shop, the founder Ida Corra borrowed against her house.', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['B2'], extra: { centralQuestion: 'POSED' } }],
      [{ text: 'Between 1998 and 2003 Corra Bakeries opened forty shops.', infoClass: 'DOCUMENTED', beatIds: ['2.1'], claimKeys: ['B1'] }],
      [{ text: 'In 2009 the chain closed most of its shops.', infoClass: 'DOCUMENTED', beatIds: ['3.1'], claimKeys: ['B3'], extra: { centralQuestion: 'ANSWERED' } }],
    ]);

  it('flags a sentence a refinement moved into a block that no longer cites the claim behind it', () => {
    const after = before();
    // The founder's loan moved into the rise, without its claim.
    after.sections[0]!.blocks[0]!.text = 'It started with one shop.';
    after.sections[1]!.blocks[0]!.text = 'To open her first shop, the founder Ida Corra borrowed against her house. Between 1998 and 2003 Corra Bakeries opened forty shops.';
    const lost = claimLinksLost(after, before(), business);
    expect(lost.map((f) => f.detail)).toEqual([
      'Block 2.1 keeps "To open her first shop, the founder Ida Corra borrowed against her…" from the version before, but no longer cites B2 (ESTABLISHED), the claim behind it — cite it, worded as its verdict requires, or cut the sentence',
    ]);
    // Through the rules: only when checked against the version before, and blocking.
    expect(kinds(checkScript(after, business, { target: TARGET }), 'CLAIM_LINK_LOST')).toEqual([]);
    expect(kinds(checkScript(after, business, { target: TARGET, previous: before() }), 'CLAIM_LINK_LOST').map((f) => f.ref)).toEqual(['2.1']);
    expect(SCRIPT_BLOCKING).toEqual(expect.arrayContaining(['CLAIM_LINK_LOST', 'ASSERTION_UNCITED']));
    // Moved with its claim, the link is kept.
    after.sections[1]!.blocks[0]!.claimKeys = ['B1', 'B2'];
    expect(claimLinksLost(after, before(), business)).toEqual([]);
  });

  it('leaves a reworded sentence alone when no claim was dropped', () => {
    const after = before();
    after.sections[1]!.blocks[0]!.text = 'In five years, from 1998 to 2003, Corra Bakeries opened forty shops.';
    expect(claimLinksLost(after, before(), business)).toEqual([]);
  });
});

// ── KI-997: who is named, and which fact a year or a sum belongs to ─────────

describe('who a sentence names (KI-997)', () => {
  const person = (name: string) => {
    const scope = syntheticScope({
      question: 'Who?',
      claims: [{ key: 'P1', statement: `${name} was there.` }],
      cast: [{ id: 'R1', name, kind: 'REAL_PERSON', description: 'Somebody.', claimKeys: ['P1'] }],
      sequences: [{ title: 'One', beats: [{ id: '1.1', basis: 'DOCUMENTED', claimKeys: ['P1'], castIds: ['R1'] }] }],
    });
    return scope.cast.get('R1')!;
  };

  it.each([
    ['Major G. P. W. Meredith', ['meredith'], 'Meredith asked for more.', true],
    ['Major G. P. W. Meredith', ['meredith'], 'The major asked for more.', true],
    ['Major G. P. W. Meredith', ['meredith'], 'By now the wheat had a major problem.', false],
    ['General Aldo Ferrant', ['aldo', 'ferrant'], 'In general, the men obeyed.', false],
    // A rank's word that is the name itself stays a name.
    ['John Major', ['john', 'major'], 'Major lost the vote.', true],
    ['Rosa Green', ['rosa', 'green'], 'They had one green field left.', false],
    ['Rosa Green', ['rosa', 'green'], 'Then Green left.', true],
    ['Rosa Green', ['rosa', 'green'], 'ROSA GREEN left.', true],
    // A name its owner writes small is found as it is written.
    ['bell hooks', ['bell', 'hooks'], 'Then hooks left.', true],
  ])('%s, known by %j: %s', (name, tokens, text, named) => {
    const c = person(name);
    expect(castTokens(c.member)).toEqual(tokens);
    expect(namedIn(text, c)).toBe(named);
  });
});

describe('a year or a sum of another fact (KI-997)', () => {
  const theft = syntheticScope({
    question: 'Who took the painting?',
    claims: [
      { key: 'T1', statement: 'In 1994 the dealer was tried for the theft and acquitted by the jury.' },
      { key: 'T2', statement: 'In 1995 the painting was found in a locker at the station.' },
      { key: 'T3', statement: 'The museum paid a reward of 20,000 pounds to the finder.' },
      { key: 'T4', statement: 'The painting was insured for 50,000 pounds.' },
    ],
    sequences: [{ title: 'One', beats: [{ id: '1.1', basis: 'DOCUMENTED', claimKeys: ['T1', 'T2', 'T3', 'T4'] }] }],
  });
  const notes = (text: string, claimKeys: string[]) =>
    kinds(
      checkScript(syntheticDraft(theft, [[{ text, infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys }]]), theft, {
        target: TARGET,
      }),
      'FIGURE_OF_OTHER_FACT',
    );

  it.each([
    ['In 1995 the dealer was tried for the theft.', ['T1'], 'T1 says 1994'],
    ['In 1995 the dealer was tried for the theft.', ['T1', 'T2'], 'T1 says 1994'],
    ['The museum paid a reward of 50,000 pounds.', ['T3'], 'T3 says 20,000 pounds'],
  ])('is noted: %s', (text, cited, clash) => {
    const fs = notes(text, cited);
    expect(fs).toHaveLength(1);
    expect(fs[0]!.detail).toContain(clash);
    expect(SCRIPT_BLOCKING).not.toContain(fs[0]!.kind);
  });

  it.each([
    ['In 1994 the dealer was tried for the theft.', ['T1', 'T2']],
    ['In 1995 the painting turned up at the station.', ['T1', 'T2']],
    // Two facts in one sentence, each with its own figure, or with one that is the other's.
    ['The dealer was tried for the theft in 1994, and in 1995 the painting was found.', ['T1', 'T2']],
    ['By 1995 the trial was over.', ['T1', 'T2']],
    ['The museum paid a reward of 20,000 pounds for a painting insured for 50,000.', ['T3', 'T4']],
  ])('is not: %s', (text, cited) => {
    expect(notes(text, cited)).toEqual([]);
  });
});

describe('what the reviewer called wrong is no proof of it (KI-995)', () => {
  const heist = syntheticScope({
    question: 'Who took the gold?',
    claims: [
      { key: 'C001', statement: 'On the night of 15 May 1855 gold worth £12,000 was taken from the night train.' },
      { key: 'C002', statement: 'Edwin Moss sold the gold in small lots.' },
      { key: 'C003', statement: 'In 1857 a jury found Edwin Moss guilty.' },
    ],
    cast: [{ id: 'R1', name: 'Edwin Moss', kind: 'REAL_PERSON', description: 'A thief.', claimKeys: ['C002'] }],
    sequences: [{ title: 'One', beats: [{ id: '1.1', basis: 'DOCUMENTED', claimKeys: ['C001', 'C002', 'C003'], castIds: ['R1'] }] }],
  });
  const found = (text: string, claimKeys: string[], words: Parameters<typeof withWords>[1]) => {
    const { architectureId, architectureVersion, architecture } = heist;
    const evidence = withWords(heist.evidence, words);
    const args = { architectureId, architectureVersion, architecture, evidence };
    const scope = buildScope({ ...args, fictionDevices: 'forbidden' });
    const draft = syntheticDraft(scope, [[{ text, infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys }]]);
    return checkScript(draft, scope, { target: TARGET }).map((f) => f.kind);
  };
  const open = (question: string, claimKeys: string[]) => [
    { question, whyUnresolved: REVIEW_LEFT_OPEN, whatWouldResolveIt: '', claimKeys },
  ];

  const remark = 'One page wrongly gives 1857 and 1862 as the year of the theft and £21,000 as its worth';
  it.each([
    ['its reason in the notes', { notes: { C001: `Reviewer: ${remark}; the quotation has 1855 and £12,000` } }],
    ['a remark nobody settled', { open: open(`${remark}.`, ['C001']) }],
  ])('%s: a wrong sum and a wrong year stop, and the year of another fact is noted', (_where, words) => {
    const lines: [string, string][] = [
      ['The gold on the night train is worth £21,000.', 'UNSUPPORTED_FIGURE'],
      ['In 1862 the gold is taken from the night train.', 'UNSUPPORTED_FIGURE'],
      ['In 1857 the gold is taken from the night train.', 'FIGURE_OF_OTHER_FACT'],
    ];
    for (const [line, kind] of lines) expect(found(line, ['C001'], words), line).toContain(kind);
    const right = 'In 1855 the gold is taken from the night train. It is worth £12,000.';
    expect(found(right, ['C001'], words)).toEqual(found(right, ['C001'], {}));
  });

  it('a wrong place and sum that only the summary has stop, though the open remark names them', () => {
    const doubt = 'The summary says Moss sold the gold to a collector in Geneva for 3 million euros. No source says so.';
    const summary = 'Edwin Moss sells the gold to a collector in Geneva for 3 million euros.';
    const line = 'Moss sold it to a collector in Geneva for 3 million euros.';
    for (const words of [{ open: open(doubt, ['C002']) }, { open: open(doubt, ['C002']), summary }]) {
      expect(found(line, ['C002'], words)).toEqual(expect.arrayContaining(['UNKNOWN_NAME', 'UNSUPPORTED_FIGURE']));
    }
  });

  it('a note that a feeling is not recorded does not record it', () => {
    expect(found('Moss is furious.', ['C002'], { notes: { C002: 'No source records that Moss was furious.' } })).toContain(
      'FEELING_UNRECORDED',
    );
    expect(found('Moss is furious.', ['C002'], { notes: { C002: 'The letters show that Moss was furious.' } })).not.toContain(
      'FEELING_UNRECORDED',
    );
  });
});
