import type { RuntimeTarget } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { wordsMark } from './carry.ts';
import { allBlocks } from './draft.ts';
import { checkScript, isBlocking } from './rules.ts';
import { issueResolution, reviewPatch, reviewSummary, type ReviewerPatch } from './review.ts';
import type { ScriptPatch, WriterBlock } from './schemas.ts';
import { syntheticDraft, syntheticScope } from './testing.ts';

/**
 * Granular review on synthetic films (an investigation and a biography):
 * every change a reviewer proposes is judged on its own. None of this is the
 * acceptance documentary.
 */

const TARGET: RuntimeTarget = { minSec: 10, maxSec: 400, targetSec: 200 };
const ALL = new Set([1, 2, 3]);

// ── Investigation: conflicting accounts, resolved by an inquiry ──────────────

const investigation = syntheticScope({
  question: 'Who sank the ferry?',
  claims: [
    { key: 'I1', statement: 'The ferry Aster sank in the harbour on 3 March 1912.', importance: 'KEY' },
    { key: 'I2', statement: 'Witnesses disagreed about whether the captain was on the bridge.', verdict: 'DISPUTED', importance: 'KEY' },
    { key: 'I3', statement: 'An inquiry found the hull was probably weakened by an earlier collision.', verdict: 'PROBABLE', importance: 'KEY' },
    { key: 'I4', statement: 'Captain Lena Ostrom testified at the inquiry in 1913.', importance: 'SUPPORTING' },
    { key: 'I5', statement: 'Lena Ostrom sold the ferry company in 1920.', importance: 'SUPPORTING' },
  ],
  cast: [{ id: 'R1', name: 'Lena Ostrom', kind: 'REAL_PERSON', description: 'Captain of the ferry.', claimKeys: ['I4', 'I5'] }],
  sequences: [
    { title: 'The sinking', beats: [{ id: '1.1', basis: 'DOCUMENTED', function: 'COLD_OPEN', claimKeys: ['I1'] }] },
    { title: 'The witnesses', beats: [{ id: '2.1', basis: 'UNCERTAIN', function: 'CONFLICT', claimKeys: ['I2'] }] },
    {
      title: 'The inquiry',
      beats: [
        { id: '3.1', basis: 'UNCERTAIN', function: 'REVEAL', claimKeys: ['I3'] },
        { id: '3.2', basis: 'DOCUMENTED', function: 'CONSEQUENCE', claimKeys: ['I4'], castIds: ['R1'] },
        { id: '3.3', basis: 'DOCUMENTED', function: 'CONSEQUENCE', claimKeys: ['I5'], castIds: ['R1'] },
      ],
    },
  ],
});

const inquiry = () =>
  syntheticDraft(investigation, [
    [
      { text: 'Who sank the ferry?', infoClass: 'FRAMING', extra: { centralQuestion: 'POSED' } },
      { text: 'On 3 March 1912 the ferry Aster sank in the harbour.', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['I1'] },
    ],
    [{ text: 'Witnesses disagree about whether the captain was on the bridge.', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['I2'] }],
    [
      { text: 'An inquiry found the hull was probably weakened by an earlier collision.', infoClass: 'UNCERTAIN', beatIds: ['3.1'], claimKeys: ['I3'], extra: { centralQuestion: 'ANSWERED' } },
      { text: 'Captain Lena Ostrom testified at the inquiry in 1913.', infoClass: 'DOCUMENTED', beatIds: ['3.2'], claimKeys: ['I4'] },
    ],
  ]);

const edit = (ref: string, text: string, reason: string, extra: Partial<ScriptPatch['edits'][number]> = {}): ScriptPatch['edits'][number] => ({ ref, reason, text, infoClass: null, claimKeys: null, beatIds: null, ...extra });
const framing = (text: string): WriterBlock => ({ text, infoClass: 'FRAMING', beatIds: [], claimKeys: [], speakerId: null, speechKind: null, visual: { intent: 'ON_SCREEN_TEXT', mustShow: [], mustAvoid: [], priority: 'NORMAL', note: '' } });

describe('granular review (investigation)', () => {
  const patch: ScriptPatch = {
    edits: [
      edit('2.1', 'Witnesses saw the captain on the bridge.', 'Plainer.'),
      edit('1.2', 'On 3 March 1912 the ferry Aster went down in the harbour, in sight of the quay.', 'A picture the viewer can hold.'),
      edit('3.1', 'The inquiry found the hull was weakened by an earlier collision.', 'Less hedging.'),
      edit('9.9', 'Nothing.', 'A block that does not exist.'),
      edit('3.2', 'Captain Lena Ostrom testified at the inquiry in 1913, and later she sold the ferry company.', 'Close her story.'),
      edit('3.1', 'An inquiry found the hull was probably weakened by an earlier collision.', 'Cite the opening fact instead.', { claimKeys: ['I1'] }),
    ],
    removals: [{ ref: '1.1', reason: 'The opening question slows the start.' }],
    insertions: [{ after: '2.1', reason: 'Turn the dispute into a question.', block: framing('So who was on the bridge?') }],
  };

  it('keeps the safe changes and rejects each unsafe one with the invariant it breaks', () => {
    const r = reviewPatch(inquiry(), patch, 'SCRIPT_EDITOR', { scope: investigation, target: TARGET, allowed: ALL, base: null });
    expect(r.changes.map((c) => `${c.id} ${c.type} ${c.ref} ${c.status}`)).toEqual([
      'E1 EDIT 2.1 REJECTED',
      'E2 EDIT 1.2 ACCEPTED',
      'E3 EDIT 3.1 REJECTED',
      'E4 EDIT 9.9 SKIPPED',
      'E5 EDIT 3.2 REJECTED',
      'E6 EDIT 3.1 REJECTED',
      'E7 REMOVE 1.1 REJECTED',
      'E8 INSERT 2.1 ACCEPTED',
    ]);
    const by = Object.fromEntries(r.changes.map((c) => [c.id, c]));
    expect(by.E1).toMatchObject({ rulesImpacted: ['DISPUTED_AS_FACT'], originalText: 'Witnesses disagree about whether the captain was on the bridge.', proposedText: 'Witnesses saw the captain on the bridge.', reason: 'Plainer.' });
    expect(by.E1!.rejectionReason).toBe('Violates uncertainty presentation — Block 2.1: I2 is DISPUTED but the narration does not say it is disputed [DISPUTED_AS_FACT]');
    expect(by.E3!.rejectionReason).toMatch(/^Violates uncertainty presentation — Block 3\.1: I3 is PROBABLE but the narration does not hedge it/);
    expect(by.E4!.rejectionReason).toBe('There is no block 9.9 in the version it reviewed');
    expect(by.E5).toMatchObject({ rulesImpacted: ['ASSERTION_UNCITED'] });
    expect(by.E5!.rejectionReason).toMatch(/^Violates claim relationships — Block 3\.2: "Captain Lena Ostrom testified .*" says of Lena Ostrom what I5 \(ESTABLISHED\) carries \(sell, company\), but the block does not cite I5/);
    expect(by.E6).toMatchObject({ rulesImpacted: ['CLAIM_LINK_LOST'] });
    expect(by.E6!.rejectionReason).toBe('Violates claim relationships — Block 3.1 keeps "An inquiry found the hull was probably weakened by an earlier…" from the version before, but no longer cites I3 (PROBABLE), the claim behind it — cite it, worded as its verdict requires, or cut the sentence [CLAIM_LINK_LOST]');
    expect(by.E7!.rejectionReason).toMatch(/^Violates the central narrative question — No block poses the central question/);
    expect(by.E2).toMatchObject({ savedRef: '1.2', rejectionReason: null });
    expect(by.E8).toMatchObject({ savedRef: '2.2', proposedText: 'So who was on the bridge?' });

    // The script: the two safe changes, nothing else.
    expect(allBlocks(r.draft).map((b) => `${b.key} ${b.text}`)).toEqual([
      '1.1 Who sank the ferry?',
      '1.2 On 3 March 1912 the ferry Aster went down in the harbour, in sight of the quay.',
      '2.1 Witnesses disagree about whether the captain was on the bridge.',
      '2.2 So who was on the bridge?',
      '3.1 An inquiry found the hull was probably weakened by an earlier collision.',
      '3.2 Captain Lena Ostrom testified at the inquiry in 1913.',
    ]);
    expect(r.keyMap.get('3.1')).toBe('3.1');
    expect(reviewSummary('Script editor', r.changes)).toBe('Script editor: 2 of 8 change(s) kept, 5 rejected, 1 skipped');
    // An issue whose fix was rejected stays open, and says why.
    expect(issueResolution('2.1', r).resolution).toMatch(/^open: its change E1 was rejected — Violates uncertainty presentation/);
    expect(issueResolution('1.2', r)).toEqual({ ref: '1.2', resolution: 'fixed by its own change (E2)' });
  });

  it('skips what cannot apply: a section the run may not change, a block already removed, a change that changes nothing', () => {
    const r = reviewPatch(
      inquiry(),
      {
        edits: [edit('1.2', 'On 3 March 1912 the ferry Aster sank in the harbour.', 'No change.'), edit('2.1', 'Witnesses disagree, the accounts differ, about the bridge.', 'Outside the run.'), edit('3.2', 'Captain Lena Ostrom testified at the inquiry in 1913.', 'After its removal.', { claimKeys: ['I4'] })],
        removals: [{ ref: '3.2', reason: 'A passenger.' }],
        insertions: [],
      },
      'FACT_CHECKER',
      { scope: investigation, target: TARGET, allowed: new Set([1, 3]), base: null },
    );
    expect(r.changes.map((c) => `${c.id} ${c.status}: ${c.rejectionReason}`)).toEqual([
      'F1 SKIPPED: It changes nothing',
      'F2 SKIPPED: Section 2 is not one this run may change',
      'F3 SKIPPED: It changes nothing',
      'F4 ACCEPTED: null',
    ]);
    expect(r.keyMap.get('3.2')).toBeNull();
  });
});

// ── Biography: a real person and a documented quotation ──────────────────────

const biography = syntheticScope({
  question: 'Why did she leave the observatory?',
  claims: [
    { key: 'Q1', statement: 'Mara Lind left the observatory in 1889.', importance: 'KEY' },
    { key: 'Q2', statement: 'Mara Lind wrote that the work had become a cage.', quote: 'The work had become a cage.', importance: 'KEY' },
  ],
  cast: [{ id: 'R1', name: 'Mara Lind', kind: 'REAL_PERSON', description: 'Astronomer who left the observatory.', claimKeys: ['Q1', 'Q2'] }],
  sequences: [{ title: 'The letter', beats: [{ id: '1.1', basis: 'DOCUMENTED', function: 'TURN', claimKeys: ['Q1', 'Q2'], castIds: ['R1'] }] }],
});

describe('granular review (biography)', () => {
  it('rejects a change that alters a recorded quotation and keeps the one beside it', () => {
    const draft = syntheticDraft(biography, [
      [
        { text: 'In 1889 the astronomer Mara Lind left the observatory.', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['Q1'], extra: { centralQuestion: 'POSED' } },
        { text: '"The work had become a cage."', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['Q2'], speakerId: 'R1', speechKind: 'RECORDED_QUOTE', extra: { centralQuestion: 'ANSWERED' } },
      ],
    ]);
    const r = reviewPatch(
      draft,
      {
        edits: [edit('1.2', '"The work had become a prison."', 'Stronger word.'), edit('1.1', 'In 1889 Mara Lind, an astronomer, walked out of the observatory.', 'A verb you can see.')],
        removals: [],
        insertions: [],
      },
      'SCRIPT_EDITOR',
      { scope: biography, target: TARGET, allowed: new Set([1]), base: null },
    );
    expect(r.changes.map((c) => `${c.id} ${c.status}`)).toEqual(['E1 REJECTED', 'E2 ACCEPTED']);
    expect(r.changes[0]!.rejectionReason).toMatch(/^Violates recorded-quote integrity — Block 1\.2: the words given to Mara Lind are not a verified quotation of Q2 \[UNVERIFIED_RECORDED_QUOTE\]/);
    expect(allBlocks(r.draft)[1]!.text).toBe('"The work had become a cage."');
    expect(allBlocks(r.draft)[0]!.text).toBe('In 1889 Mara Lind, an astronomer, walked out of the observatory.');
  });
});

// ── History with a fictional companion: the fiction boundary holds ────────────

const harbour = syntheticScope({
  question: 'Who opened the warehouses?',
  claims: [
    { key: 'H1', statement: 'A fire destroyed the harbour of Corvel in 1771.', importance: 'KEY' },
    { key: 'H2', statement: 'The harbourmaster Elias Brandt probably ordered the warehouses opened.', verdict: 'PROBABLE', importance: 'KEY' },
  ],
  cast: [
    { id: 'R1', name: 'Elias Brandt', kind: 'REAL_PERSON', description: 'Harbourmaster of Corvel.', claimKeys: ['H2'] },
    { id: 'F1', name: 'Mira', kind: 'FICTIONAL_COMPOSITE', description: 'An invented dock worker standing for the harbour labourers.' },
  ],
  sequences: [
    { title: 'The fire', beats: [{ id: '1.1', basis: 'DOCUMENTED', function: 'COLD_OPEN', claimKeys: ['H1'] }, { id: '1.2', basis: 'FICTION', function: 'ORIENTATION', castIds: ['F1'] }] },
    { title: 'The order', beats: [{ id: '2.1', basis: 'UNCERTAIN', function: 'REVEAL', claimKeys: ['H2'], castIds: ['R1'] }, { id: '2.2', basis: 'RECONSTRUCTION', function: 'ESCALATION', claimKeys: ['H1'] }] },
  ],
});

describe('granular review (history with a fictional companion)', () => {
  it('rejects a change that lets fiction touch a real person, or turns a reconstruction into "what probably happened"; keeps a plain improvement', () => {
    const draft = syntheticDraft(harbour, [
      [
        { text: 'In 1771 a fire destroyed the harbour of Corvel.', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['H1'], extra: { centralQuestion: 'POSED' } },
        { text: 'Mira, an invented dock worker, watches the smoke from the quay.', infoClass: 'FICTION', beatIds: ['1.2'] },
      ],
      [
        { text: 'The harbourmaster, Elias Brandt, probably ordered the warehouses opened.', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['H2'], extra: { centralQuestion: 'ANSWERED' } },
        { text: 'The quay is crowded. Smoke hangs over the water.', infoClass: 'RECONSTRUCTION', beatIds: ['2.2'], claimKeys: ['H1'] },
      ],
    ]);
    const r = reviewPatch(
      draft,
      {
        edits: [
          edit('1.2', 'Mira hands Brandt the warehouse keys.', 'Put her at the centre.'),
          edit('2.2', 'What probably happened next is simple: the crowd broke the doors.', 'Say what happened.'),
          edit('1.1', 'In 1771 fire took the harbour of Corvel.', 'Shorter.'),
        ],
        removals: [],
        insertions: [],
      },
      'SCRIPT_EDITOR',
      { scope: harbour, target: TARGET, allowed: new Set([1, 2]), base: null },
    );
    expect(r.changes.map((c) => `${c.id} ${c.status}`)).toEqual(['E1 REJECTED', 'E2 REJECTED', 'E3 ACCEPTED']);
    expect(r.changes[0]!.rejectionReason).toMatch(/^Violates fictional-character boundaries — Block 1\.2: a fictional character and a real person interact/);
    expect(r.changes[1]!.rejectionReason).toMatch(/^Violates uncertainty presentation — Block 2\.2: "What probably happened" presents a reconstruction as probable history/);
    expect(allBlocks(r.draft).map((b) => b.text)).toEqual([
      'In 1771 fire took the harbour of Corvel.',
      'Mira, an invented dock worker, watches the smoke from the quay.',
      'The harbourmaster, Elias Brandt, probably ordered the warehouses opened.',
      'The quay is crowded. Smoke hangs over the water.',
    ]);
  });
});

// ── KI-997: a good change is not refused for a fault that is not its own ─────

const expedition = syntheticScope({
  question: 'How do soldiers lose to birds?',
  claims: [
    { key: 'V1', statement: 'Captain Ruth Vale led two soldiers and one gun to the valley in 1911.' },
    { key: 'V2', statement: 'On the second day Vale hid near a dam and waited for the birds.' },
    { key: 'V3', statement: 'Vale reported 986 birds killed with 9,860 rounds.' },
    { key: 'V4', statement: 'Vale said that the birds had outrun her soldiers.', verdict: 'UNVERIFIED' },
    { key: 'V5', statement: 'The farmers paid for the food and the rounds.' },
  ],
  cast: [
    {
      id: 'R1',
      name: 'Captain Ruth Vale',
      kind: 'REAL_PERSON',
      description: 'An officer.',
      claimKeys: ['V1', 'V2', 'V3', 'V5'],
    },
  ],
  sequences: [
    { title: 'The valley', beats: [{ id: '1.1', basis: 'DOCUMENTED', claimKeys: ['V1', 'V5'], castIds: ['R1'] }] },
    { title: 'The dam', beats: [{ id: '2.1', basis: 'DOCUMENTED', claimKeys: ['V2'], castIds: ['R1'] }] },
    {
      title: 'The report',
      beats: [
        { id: '3.1', basis: 'DOCUMENTED', claimKeys: ['V3'], castIds: ['R1'] },
        { id: '3.2', basis: 'UNCERTAIN', claimKeys: ['V4'], castIds: ['R1'] },
      ],
    },
  ],
});
const DAM = 'Vale hid her soldiers near the dam.';
/** "Soldiers" stands in three blocks, so it is a word of the topic, and 2.1 says nothing of its own with it. */
const birds = () =>
  syntheticDraft(expedition, [
    [
      { text: 'How do soldiers lose to birds?', infoClass: 'FRAMING', extra: { centralQuestion: 'POSED' } },
      { text: 'The farmers paid for the food.', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['V5'] },
    ],
    [{ text: DAM, infoClass: 'DOCUMENTED', beatIds: ['2.1'], claimKeys: ['V2'] }],
    [
      {
        text: 'Vale reported 986 soldiers killed, with 9,860 rounds.',
        infoClass: 'DOCUMENTED',
        beatIds: ['3.1'],
        claimKeys: ['V3'],
        extra: { centralQuestion: 'ANSWERED' },
      },
    ],
  ]);

describe('a good change beside a fault that is not its own (KI-997)', () => {
  const ctx = { scope: expedition, target: TARGET, allowed: ALL, base: null };
  const review = (draft: ReturnType<typeof birds>, patch: Partial<ReviewerPatch>) =>
    reviewPatch(draft, { edits: [], removals: [], insertions: [], ...patch }, 'FACT_CHECKER', ctx);
  const stops = (draft: ReturnType<typeof birds>) =>
    checkScript(draft, expedition, { target: TARGET })
      .filter(isBlocking)
      .map((f) => `${f.kind} ${f.ref}`);

  it('keeps a true correction that turns up a fault in a block it does not touch, and notes it', () => {
    expect(stops(birds())).toEqual([]);
    const right = 'Vale reported 986 birds killed, with 9,860 rounds.';
    const issues = [{ ref: 'Block 3.1', severity: 'CRITICAL' as const }];
    const r = review(birds(), { issues, edits: [edit('3.1', right, 'Birds, not soldiers.')] });
    expect(r.changes[0]).toMatchObject({
      status: 'ACCEPTED',
      rejectionReason: null,
      rulesImpacted: ['adds ASSERTION_UNCITED in block 2.1, which it does not change'],
    });
    expect(allBlocks(r.draft).find((b) => b.key === '3.1')!.text).toBe(right);
    // Nothing is waved through: the version itself still stops on it.
    expect(stops(r.draft)).toEqual(['ASSERTION_UNCITED 2.1']);
    // Nor does it hide a later change's own fault in that block, or throw out a good one beside it.
    const both = review(birds(), {
      issues,
      edits: [
        edit('3.1', right, 'Birds, not soldiers.'),
        edit('1.2', 'The farmers paid for all the food.', 'Fuller.'),
        edit('2.1', `${DAM} Vale feared nobody in 1950.`, 'Bolder.'),
      ],
    });
    expect(both.changes.map((c) => c.status)).toEqual(['ACCEPTED', 'ACCEPTED', 'REJECTED']);
    expect(both.changes[2]!.rejectionReason).toContain('1950');
  });

  it('refuses the fact checker’s correction of a minor point for such a fault: the version would stop for it', () => {
    const right = edit('3.1', 'Vale reported 986 birds killed, with 9,860 rounds.', 'Birds, not soldiers.');
    const outcome = (issues?: ReviewerPatch['issues']) =>
      review(birds(), { edits: [right], ...(issues ? { issues } : {}) }).changes[0]!.status;
    expect(outcome([{ ref: '3.1', severity: 'MAJOR' }])).toBe('ACCEPTED');
    expect(outcome([{ ref: '3.1', severity: 'MINOR' }])).toBe('REJECTED');
    // Something serious in another block, or in none it names, is no reason either.
    expect(outcome([{ ref: '1.2', severity: 'CRITICAL' }])).toBe('REJECTED');
    expect(outcome([{ ref: null, severity: 'CRITICAL' }])).toBe('REJECTED');
    expect(outcome()).toBe('REJECTED');
  });

  it('marks the words the fact checker read, with its corrections, and only in the sections it read', () => {
    const right = 'Vale reported 986 birds killed, with 9,860 rounds.';
    const patch = { edits: [edit('3.1', right, 'Birds.')], removals: [], insertions: [] };
    const issues = [{ ref: '3.1', severity: 'MAJOR' as const }];
    const read = { ...ctx, allowed: new Set([2, 3]) };
    const r = reviewPatch(birds(), { ...patch, issues }, 'FACT_CHECKER', read);
    expect(allBlocks(r.draft).map((b) => [b.key, b.factChecked])).toEqual([
      ['1.1', undefined],
      ['1.2', undefined],
      ['2.1', wordsMark(DAM)],
      ['3.1', wordsMark(right)],
    ]);
    const edited = reviewPatch(birds(), patch, 'SCRIPT_EDITOR', read);
    expect(allBlocks(edited.draft).some((b) => b.factChecked !== undefined)).toBe(false);
  });

  it('refuses a line that only reads better for a fault it turns up anywhere', () => {
    const livelier = edit('3.1', 'Vale reported 986 birds killed, with 9,860 rounds.', 'Livelier.');
    const r = reviewPatch(birds(), { edits: [livelier], removals: [], insertions: [] }, 'SCRIPT_EDITOR', ctx);
    expect(r.changes[0]).toMatchObject({ status: 'REJECTED', rulesImpacted: ['ASSERTION_UNCITED'] });
  });

  it('keeps a sentence put better, with the fault its block had; refuses the same fault with another claim', () => {
    const faulty = birds();
    const text = 'Vale hid near the dam. The birds outrun Vale.';
    Object.assign(allBlocks(faulty).find((b) => b.key === '2.1')!, { text, generatedText: text });
    expect(stops(faulty)).toContain('ASSERTION_UNCITED 2.1');
    const r = review(faulty, {
      edits: [edit('2.1', 'Near the dam, Vale hid. And the birds outrun Vale.', 'A dry close.')],
    });
    expect(r.changes[0]).toMatchObject({ status: 'ACCEPTED' });
    // The same rule in the same block, about a claim it did not touch on before.
    const more = review(faulty, { edits: [edit('2.1', `${text} Vale took the food and the farmers.`, 'More.')] });
    expect(more.changes[0]).toMatchObject({ status: 'REJECTED', rulesImpacted: ['ASSERTION_UNCITED'] });
  });

  it('refuses a change that drops the claim its own block needs', () => {
    const r = review(birds(), {
      issues: [{ ref: '3.1', severity: 'MAJOR' }],
      edits: [edit('3.1', 'Vale reported 986 birds killed, with 9,860 rounds.', 'Tidier.', { claimKeys: [] })],
    });
    // Its figures bring the claim back; without them nothing does.
    expect(r.changes[0]!.status).toBe('ACCEPTED');
    const bare = review(birds(), {
      edits: [edit('3.1', 'Vale reported the birds killed.', 'Shorter.', { claimKeys: ['V5'] })],
    });
    expect(bare.changes[0]).toMatchObject({ status: 'REJECTED' });
  });

  it('reads a block reference in the forms a model gives it back, and no other', () => {
    const fix = 'Vale reported 986 birds killed, with 9,860 rounds.';
    for (const ref of ['3.1', ' 3.1 ', '[3.1]', 'Block 3.1', 'S3.1', '3.1.', '"3.1"', 'block [3.1]']) {
      const r = review(birds(), { issues: [{ ref, severity: 'CRITICAL' }], edits: [edit(ref, fix, 'Birds.')] });
      expect(r.changes[0], ref).toMatchObject({ status: 'ACCEPTED', ref: '3.1', savedRef: '3.1' });
      expect(issueResolution(ref, r), ref).toEqual({ ref: '3.1', resolution: 'fixed by its own change (F1)' });
    }
    for (const ref of ['3.11', '3', 'S3', '3.1 and 1.2', 'the third block']) {
      const r = review(birds(), { issues: [{ ref, severity: 'CRITICAL' }], edits: [edit(ref, fix, 'Birds.')] });
      expect(r.changes[0], ref).toMatchObject({ status: 'SKIPPED' });
      expect(issueResolution(ref, r), ref).toEqual({ ref, resolution: 'open: left for the editor' });
    }
    const block = framing('And the farmers?');
    const r = review(birds(), {
      removals: [{ ref: '[1.2]', reason: 'Dull.' }],
      insertions: [{ after: 'Block 2.1', reason: 'A turn.', block }],
    });
    expect(r.changes.map((c) => `${c.type} ${c.ref} ${c.status}`)).toEqual([
      'REMOVE 1.2 ACCEPTED',
      'INSERT 2.1 ACCEPTED',
    ]);
  });
});
