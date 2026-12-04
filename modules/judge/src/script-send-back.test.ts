import type { Database } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { loadGateArtifact, type ArtifactDeps } from './artifacts.ts';
import { scriptRevisionPath } from './autopilot.ts';
import { precheck, type GateFacts } from './verdict.ts';

/**
 * How the autopilot sends a script back: a fact check of the version as it
 * stands when all it fails is the fact checker's verdict (it did not answer,
 * or narration changed after its critical issues), a revision for anything
 * else; and the facts the Judge reads of a script for it, from rows as the
 * database returns them (a stand-in client).
 */

const FACT_CHECK = { id: 'fact_check', label: "The fact checker's critical issues are fixed", detail: 'Block 2.1: its narration changed after the fact checker found "x"; run a fact check of this version before approval' };
const FACT_CHECKED = { id: 'fact_checked', label: 'The fact checker reviewed this version', detail: 'Not fact-checked: approval waits until a fact check of this version answers' };
const RUNTIME = { id: 'runtime', label: 'Estimated voice runtime', detail: 'Target 3:00 · script 6:10' };
const script = (facts: Partial<GateFacts>): GateFacts => ({ gate: 'SCRIPT', qualityPassed: false, rejectedSections: [], factFindings: [], ...facts });

describe('how a script the Judge sends back is revised', () => {
  it("a fact check of the version as it stands, when all it fails is the fact checker's verdict", () => {
    // Narration changed after the fact checker's critical issues: only a fact check of the new words settles them.
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECK], factFindings: ['FACT_RECHECK_REQUIRED', 'FACT_RECHECK_REQUIRED'] }))).toBe('FACT_CHECK');
    // The fact checker did not answer.
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECKED], factFindings: [] }))).toBe('FACT_CHECK');
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECKED, FACT_CHECK], factFindings: ['FACT_RECHECK_REQUIRED'] }))).toBe('FACT_CHECK');
    // The Judge's precheck sends such a version back with its failing checks as the fixes (no model call).
    expect(precheck(script({ failedChecks: [FACT_CHECK], factFindings: ['FACT_RECHECK_REQUIRED'] }))).toMatchObject({ verdict: 'SEND_BACK', fixes: [{ instruction: `${FACT_CHECK.label}: ${FACT_CHECK.detail}` }] });
  });

  it("an episode frame's version no fact check that answered has covered: a fact check of it as it stands", () => {
    const FRAME_FACT_CHECKED = { id: 'episode.fact-checked', label: 'Every part covered by a fact check that answered', detail: 'Not fact-checked: sections 3, 4 unchecked: approval waits until a fact check of this version answers (run a fact check, or make a new version)' };
    const FRAME_FACT_CHECK = { id: 'episode.fact-check', label: 'Fact check', detail: '3.2: The total was 90,000 guilders (test). (open: left for the editor)' };
    expect(scriptRevisionPath(script({ failedChecks: [FRAME_FACT_CHECKED], factFindings: [] }))).toBe('FACT_CHECK');
    // An open critical issue under episode.fact-check needs new words: a revision, alone or beside the unchecked parts.
    expect(scriptRevisionPath(script({ failedChecks: [FRAME_FACT_CHECK], factFindings: ['OPEN_CRITICAL_FACT_ISSUE'] }))).toBe('REVISION');
    expect(scriptRevisionPath(script({ failedChecks: [FRAME_FACT_CHECKED, FRAME_FACT_CHECK], factFindings: ['OPEN_CRITICAL_FACT_ISSUE'] }))).toBe('REVISION');
  });

  it('a revision for anything else', () => {
    // Words the fact checker found wrong are still spoken (alone, or beside changed ones): they need new words.
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECK], factFindings: ['OPEN_CRITICAL_FACT_ISSUE'] }))).toBe('REVISION');
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECK], factFindings: ['FACT_RECHECK_REQUIRED', 'OPEN_CRITICAL_FACT_ISSUE'] }))).toBe('REVISION');
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECKED], factFindings: ['OPEN_CRITICAL_FACT_ISSUE'] }))).toBe('REVISION');
    // Another check fails too.
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECK, RUNTIME], factFindings: ['FACT_RECHECK_REQUIRED'] }))).toBe('REVISION');
    expect(scriptRevisionPath(script({ failedChecks: [RUNTIME] }))).toBe('REVISION');
    // A section a person rejected.
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECKED], rejectedSections: [3] }))).toBe('REVISION');
    // The version passed its checks: the Judge's own fixes need a writer.
    expect(scriptRevisionPath(script({ qualityPassed: true, failedChecks: [] }))).toBe('REVISION');
    expect(scriptRevisionPath(script({ qualityPassed: null, failedChecks: [] }))).toBe('REVISION');
    // What the record cannot tell is never assumed: a report without check ids, fact findings that could not be read,
    // a failing fact check with no open issue behind it, a failing gate with no check named.
    expect(scriptRevisionPath(script({ failedChecks: [{ label: FACT_CHECK.label, detail: FACT_CHECK.detail }], factFindings: ['FACT_RECHECK_REQUIRED'] }))).toBe('REVISION');
    expect(scriptRevisionPath({ gate: 'SCRIPT', qualityPassed: false, rejectedSections: [], failedChecks: [FACT_CHECKED] })).toBe('REVISION');
    expect(scriptRevisionPath(script({ failedChecks: [FACT_CHECK], factFindings: [] }))).toBe('REVISION');
    expect(scriptRevisionPath(script({ failedChecks: [] }))).toBe('REVISION');
  });
});

// ── The script's facts, as the Judge reads them ────────────────────────────

const issue = (ref: string, checkedText: string | undefined, extra: Record<string, unknown> = {}) => ({
  ref,
  severity: 'CRITICAL',
  kind: 'WRONG_DATE',
  note: `The date in ${ref} is wrong (test).`,
  resolution: 'open: left for the editor',
  ...(checkedText === undefined ? {} : { checkedText }),
  ...extra,
});

const BLOCKS = [
  { blockKey: '1.1', text: 'In 1636 the price of one bulb rose past a house.', infoClass: 'DOCUMENTED', speakerId: null, editedAt: null },
  { blockKey: '2.1', text: 'The court in Haarlem stepped back (edited, test).', infoClass: 'DOCUMENTED', speakerId: null, editedAt: new Date('2026-12-01T10:00:00.000Z') },
  { blockKey: '2.2', text: 'The buyers never paid.', infoClass: 'DOCUMENTED', speakerId: null, editedAt: null },
];

const report = (...failing: { id: string; label: string; detail: string }[]) => ({
  passed: failing.length === 0,
  checks: [FACT_CHECK, FACT_CHECKED, RUNTIME].map((c) => ({ ...c, status: failing.some((f) => f.id === c.id) ? 'FAIL' : 'PASS', metric: 0, threshold: 0 })),
});

/** A client that answers the script gate's two queries. */
function scriptDb(content: unknown, qualityReport: unknown) {
  const row = {
    id: 'script-2',
    version: 2,
    wordCount: 320,
    estimatedDurationSec: 150,
    targetDurationSec: 180,
    scores: {},
    qualityPassed: false,
    qualityReport,
    content,
    scenes: [
      { sequenceNumber: 1, title: 'The bulb', reviewStatus: 'PENDING' },
      { sequenceNumber: 2, title: 'The court', reviewStatus: 'PENDING' },
    ],
  };
  const db = {
    script: { findFirst: async () => row },
    scriptBlock: { findMany: async () => BLOCKS },
  } as unknown as Database;
  return { db } as unknown as ArtifactDeps;
}

const scriptFacts = async (content: unknown, qualityReport: unknown = report(FACT_CHECK)) => (await loadGateArtifact(scriptDb(content, qualityReport), 'project-1', 'SCRIPT'))!.facts;

describe('the facts the Judge reads of a script', () => {
  it('names each failing check of its quality gate', async () => {
    const facts = await scriptFacts({ factCheck: { verdict: 'v', issues: [] } }, report(FACT_CHECK, RUNTIME));
    expect(facts.failedChecks).toEqual([
      { id: 'fact_check', label: FACT_CHECK.label, detail: FACT_CHECK.detail },
      { id: 'runtime', label: RUNTIME.label, detail: RUNTIME.detail },
    ]);
  });

  it("reads the fact checker's open critical issues on the narration as it is now: changed words wait for a fact check, unchanged ones for new words", async () => {
    // 2.1 was found wrong in words a person has since changed; 1.1 still speaks the words found wrong.
    const changed = issue('2.1', 'The court in Haarlem stepped back in 1638.');
    const unchanged = issue('1.1', BLOCKS[0]!.text);
    expect((await scriptFacts({ factCheck: { verdict: 'v', issues: [changed] } })).factFindings).toEqual(['FACT_RECHECK_REQUIRED']);
    expect((await scriptFacts({ factCheck: { verdict: 'v', issues: [unchanged, changed] } })).factFindings).toEqual(['OPEN_CRITICAL_FACT_ISSUE', 'FACT_RECHECK_REQUIRED']);
    // Recorded before the checked words were kept: an edited block needs the fact check, an unedited one new words.
    expect((await scriptFacts({ factCheck: { verdict: 'v', issues: [issue('2.1', undefined), issue('2.2', undefined)] } })).factFindings).toEqual(['FACT_RECHECK_REQUIRED', 'OPEN_CRITICAL_FACT_ISSUE']);
    // An issue on no block of the version cannot be settled by an edit.
    expect((await scriptFacts({ factCheck: { verdict: 'v', issues: [issue('9.9', 'gone')] } })).factFindings).toEqual(['OPEN_CRITICAL_FACT_ISSUE']);
    // Settled, minor and fixed issues are not open critical ones.
    const minor = issue('1.1', BLOCKS[0]!.text, { severity: 'MINOR' });
    const fixed = issue('1.1', BLOCKS[0]!.text, { resolution: 'fixed by the fact checker' });
    expect((await scriptFacts({ factCheck: { verdict: 'v', issues: [minor, fixed] } })).factFindings).toEqual([]);
  });

  it('counts the open critical issues the version carries from the one before it', async () => {
    const carried = issue('2.1', 'The court in Haarlem stepped back in 1638.', { carriedFrom: 1, resolution: 'open: found in v1; changed in this version, not fact-checked in the run that made it' });
    const facts = await scriptFacts({ factCheck: { verdict: 'Every block matches its evidence (test).', issues: [] }, carriedFactIssues: [carried] });
    expect(facts.factFindings).toEqual(['FACT_RECHECK_REQUIRED']);
    expect(scriptRevisionPath(facts)).toBe('FACT_CHECK');
    const stillSpoken = issue('1.1', BLOCKS[0]!.text, { carriedFrom: 1 });
    expect(scriptRevisionPath(await scriptFacts({ factCheck: { verdict: 'v', issues: [] }, carriedFactIssues: [stillSpoken] }))).toBe('REVISION');
  });

  it('a version the fact checker did not answer: nothing open, so a fact check is all it needs', async () => {
    const facts = await scriptFacts({ factCheck: null }, report(FACT_CHECKED));
    expect(facts.factFindings).toEqual([]);
    expect(scriptRevisionPath(facts)).toBe('FACT_CHECK');
  });

  it('a record that cannot be read gives no fact findings, and a revision', async () => {
    const facts = await scriptFacts({ factCheck: { verdict: 'v', issues: 'unreadable' } }, report(FACT_CHECKED));
    expect(facts).not.toHaveProperty('factFindings');
    expect(scriptRevisionPath(facts)).toBe('REVISION');
  });
});
