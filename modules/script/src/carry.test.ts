import type { ScriptIssue } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { carryFactIssues, factIssuesOf, type CarryArgs } from './carry.ts';
import { allBlocks, type ScriptDraft } from './draft.ts';
import { checkScript } from './rules.ts';
import { fixtureDraft, fixtureScope } from './testing.ts';

/**
 * KI-01 across versions: a version made from another carries each open
 * critical fact issue whose words it still speaks, or whose changed words its
 * own fact check did not read. Only new narration, then a fact check of it,
 * settles one.
 */

const scope = fixtureScope();
const target = { minSec: 40, maxSec: 80, targetSec: 60 };
const ALL = new Set([1, 2, 3]);

/** The fixture as v3, with a critical issue on block 2.2 as the fact checker judged it. */
function v3() {
  const draft = fixtureDraft(scope);
  const flagged = draft.sections[1]!.blocks[1]!;
  const issue: ScriptIssue = { ref: flagged.key, severity: 'CRITICAL', kind: 'WRONG_DATE', note: 'The month is wrong (test).', resolution: 'open: left for the editor', checkedText: flagged.text };
  return { draft, issue };
}

const copy = (d: ScriptDraft): ScriptDraft => structuredClone(d);
const carry = (a: Partial<CarryArgs> & Pick<CarryArgs, 'base' | 'draft'>) => carryFactIssues({ keyMaps: [], reviewed: ALL, rewritten: new Set(), found: [], ...a });
const gate = (draft: ScriptDraft, issues: readonly ScriptIssue[]) => checkScript(draft, scope, { target, factIssues: issues }).filter((f) => f.kind === 'OPEN_CRITICAL_FACT_ISSUE' || f.kind === 'FACT_RECHECK_REQUIRED').map((f) => `${f.kind} ${f.ref}`);

describe('open critical fact issues carried into the next version', () => {
  it('a fact check of the version as it stands does not settle an issue on words it leaves unchanged', () => {
    const { draft, issue } = v3();
    const v4 = copy(draft);
    const carried = carry({ base: { version: 3, draft, issues: [issue] }, draft: v4 });
    expect(carried).toEqual([{ ...issue, resolution: 'open: found in v3; the words it was found in are still spoken', carriedFrom: 3 }]);
    expect(gate(v4, carried)).toEqual(['OPEN_CRITICAL_FACT_ISSUE 2.2']);
    expect(checkScript(v4, scope, { target, factIssues: carried }).find((f) => f.kind === 'OPEN_CRITICAL_FACT_ISSUE')?.detail).toBe('Block 2.2: the fact checker found "The month is wrong (test)." in v3 and it is not fixed; change the block\'s narration or rewrite its section');
    // Carried again from v4 to v5: still found in v3.
    expect(carry({ base: { version: 4, draft: v4, issues: carried }, draft: copy(v4) }).map((i) => i.carriedFrom)).toEqual([3]);
  });

  it('a rewrite of another section leaves it standing, whatever that rewrite was reviewed for', () => {
    const { draft, issue } = v3();
    const v4 = copy(draft);
    v4.sections[0]!.blocks[2]!.text = 'The buyers signed paper for bulbs nobody could see (rewritten, test).';
    expect(gate(v4, carry({ base: { version: 3, draft, issues: [issue] }, draft: v4, reviewed: new Set([1]) }))).toEqual(['OPEN_CRITICAL_FACT_ISSUE 2.2']);
  });

  it('new words read by this run’s fact check settle it; new words it did not read are carried, to be fact-checked', () => {
    const { draft, issue } = v3();
    const v4 = copy(draft);
    v4.sections[1]!.blocks[1]!.text = 'In 1637 the courts sent the unsettled contracts back to the towns (edited, test).';
    expect(carry({ base: { version: 3, draft, issues: [issue] }, draft: v4, reviewed: new Set([2]) })).toEqual([]);
    const unread = carry({ base: { version: 3, draft, issues: [issue] }, draft: v4, reviewed: new Set([1]) });
    expect(unread).toEqual([{ ...issue, resolution: 'open: found in v3; the narration changed and has not been fact-checked since', carriedFrom: 3 }]);
    expect(gate(v4, unread)).toEqual(['FACT_RECHECK_REQUIRED 2.2']);
    // A fact checker that could not answer read nothing.
    expect(carry({ base: { version: 3, draft, issues: [issue] }, draft: v4, reviewed: new Set() })).toHaveLength(1);
  });

  it('follows the block through the reviewers’ renumbering, and the words wherever they moved in a section the writer wrote anew', () => {
    const { draft, issue } = v3();
    const v4 = copy(draft);
    const [a, b] = v4.sections[1]!.blocks;
    v4.sections[1]!.blocks = [{ ...a!, key: '2.1' }, { ...a!, key: '2.2', text: 'A new block a reviewer inserted (test).' }, { ...b!, key: '2.3' }];
    expect(carry({ base: { version: 3, draft, issues: [issue] }, draft: v4, keyMaps: [new Map([['2.2', '2.3']])] }).map((i) => i.ref)).toEqual(['2.3']);
    // The writer rewrote section 2 and kept the flagged words in another block: found where they moved.
    expect(carry({ base: { version: 3, draft, issues: [issue] }, draft: v4, rewritten: new Set([2]) }).map((i) => i.ref)).toEqual(['2.3']);
    // The same words in a block of a section nobody rewrote are that block's own: the flagged block's new words were fact-checked.
    const elsewhere = copy(draft);
    elsewhere.sections[1]!.blocks[1]!.text = 'In 1637 the courts sent the unsettled contracts back to the towns (edited, test).';
    elsewhere.sections[2]!.blocks[0]!.text = issue.checkedText!;
    expect(carry({ base: { version: 3, draft, issues: [issue] }, draft: elsewhere })).toEqual([]);
    // A block a reviewer removed, whose words are nowhere: settled.
    const gone = copy(draft);
    gone.sections[1]!.blocks.pop();
    expect(carry({ base: { version: 3, draft, issues: [issue] }, draft: gone, keyMaps: [new Map([['2.2', null]])] })).toEqual([]);
  });

  it('an issue recorded before the checked words were kept is carried with the block’s words if nobody edited it; not a settled or minor issue', () => {
    const { draft, issue } = v3();
    const { checkedText: _, ...legacy } = issue;
    expect(carry({ base: { version: 3, draft, issues: [legacy] }, draft: copy(draft) })).toEqual([expect.objectContaining({ ref: '2.2', checkedText: allBlocks(draft).find((b) => b.key === '2.2')!.text, carriedFrom: 3 })]);
    const edited = copy(draft);
    edited.sections[1]!.blocks[1]!.editedAt = new Date().toISOString();
    // Edited since: the words are unknown — carried only where this run did not fact-check them.
    expect(carry({ base: { version: 3, draft: edited, issues: [legacy] }, draft: copy(edited) })).toEqual([]);
    expect(carry({ base: { version: 3, draft: edited, issues: [legacy] }, draft: copy(edited), reviewed: new Set([1]) })).toEqual([expect.objectContaining({ ref: '2.2', carriedFrom: 3 })]);
    for (const settled of [{ ...issue, severity: 'MAJOR' as const }, { ...issue, resolution: 'fixed by its own change (F1)' }, { ...issue, ref: '9.9' }]) expect(carry({ base: { version: 3, draft, issues: [settled] }, draft: copy(draft) })).toEqual([]);
  });

  it('is not carried twice when the run’s own fact check found it again', () => {
    const { draft, issue } = v3();
    expect(carry({ base: { version: 3, draft, issues: [issue] }, draft: copy(draft), found: [{ ...issue, note: 'Still the wrong month (test).' }] })).toEqual([]);
    expect(carry({ base: { version: 3, draft, issues: [issue] }, draft: copy(draft), found: [{ ...issue, kind: 'WRONG_NAME' }] })).toHaveLength(1);
  });

  it('a version answers for its own issues and those it carries', () => {
    const { issue } = v3();
    const carried = { ...issue, carriedFrom: 2 };
    expect(factIssuesOf({ factCheck: { verdict: '', issues: [issue] }, carriedFactIssues: [carried] })).toEqual([issue, carried]);
    expect(factIssuesOf({ factCheck: null, carriedFactIssues: [carried] })).toEqual([carried]);
    expect(factIssuesOf(null)).toEqual([]);
  });
});
