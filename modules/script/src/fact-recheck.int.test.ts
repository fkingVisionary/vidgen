import { QualityReport, ScriptContent } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { ScriptEditing, recheckForApproval } from './editing.ts';
import { createScriptStage } from './stage.ts';
import { loadVersion } from './store.ts';
import { FakeScriptAI } from './testing.ts';

/**
 * A critical fact issue (KNOWN_ISSUES KI-01): only a change to the block's
 * narration settles it, and the changed narration must be fact-checked again
 * before the version can be approved. A delivery or visual edit leaves the
 * faulty words in the script and the gate closed.
 */

const db = useTestDatabase();

function setup(opts: { recheckAtApproval?: boolean } = {}) {
  const ai = new FakeScriptAI();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const projects = new ProjectService({ db, ...(opts.recheckAtApproval ? { scriptRecheck: recheckForApproval } : {}) });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: { ...createMockStageHandlers(), STORY_MINING: createStoryMiningStage(), STORY_ARCHITECTURE: createStoryArchitectureStage(), SCRIPT: createScriptStage() },
    retryBaseDelayMs: 0,
  });
  return { ai, projects, runner, editing: new ScriptEditing(db) };
}

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];

async function scripted(s: ReturnType<typeof setup>) {
  const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await s.projects.enqueueJob(p.id, { type: 'STORY_MINING' }, 'editor');
  await s.runner.drain();
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  await s.projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, 'editor');
  await s.runner.drain();
  await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await s.projects.generateScript(p.id, {}, 'editor');
  await s.runner.drain();
  return p.id;
}

const version = async (projectId: string, v: number) => (await loadVersion(db, projectId, v))!;
const blockAt = (projectId: string, v: number, key: string) => db.scriptBlock.findFirstOrThrow({ where: { blockKey: key, script: { projectId, version: v } } });
const factCheckState = async (projectId: string, v: number) => QualityReport.parse((await version(projectId, v)).row.qualityReport).checks.find((c) => c.id === 'fact_check')!;

describe('a critical fact issue is settled by the narration, then a new fact check', () => {
  it('a delivery-only or visual-only edit keeps the gate closed; a changed narration waits for a fact check; the fact check of the version as it stands opens it', async () => {
    const s = setup();
    s.ai.factChecker = () => ({ verdict: 'One date is wrong (test).', issues: [{ ref: '5.2', severity: 'CRITICAL', kind: 'WRONG_DATE', note: 'The block misstates the claim (test).' }], edits: [], removals: [], insertions: [] });
    const projectId = await scripted(s);
    const v1 = await version(projectId, 1);
    const flagged = v1.draft.sections.flatMap((x) => x.blocks).find((b) => b.key === '5.2')!;
    // The issue keeps the narration it was judged on.
    expect(ScriptContent.parse(v1.row.content).factCheck?.issues).toEqual([expect.objectContaining({ ref: '5.2', severity: 'CRITICAL', resolution: 'open: left for the editor', checkedText: flagged.text })]);
    expect(v1.row.qualityPassed).toBe(false);
    expect(await factCheckState(projectId, 1)).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/^Block 5\.2: the fact checker found "The block misstates the claim \(test\)\." and it is not fixed/) });

    // The bug this fixes: an edit of the delivery or the visual note marked the block edited and opened the gate.
    const target = await blockAt(projectId, 1, '5.2');
    await s.editing.editBlock(target.id, { delivery: { pace: 'SLOW' } }, 'editor');
    await s.editing.editBlock(target.id, { visual: { note: 'Hold on the ledger (test).' } }, 'editor');
    expect((await version(projectId, 1)).row.qualityPassed).toBe(false);
    expect(await factCheckState(projectId, 1)).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/not fixed/) });
    await expect(s.projects.recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor')).rejects.toThrow(/blocking quality findings/);

    // A new narration settles the flagged words; the new words are unchecked, so the gate stays closed for a fact check.
    await s.editing.editBlock(target.id, { text: 'The record shows what happened next (edited, test).' }, 'editor');
    expect((await version(projectId, 1)).row.qualityPassed).toBe(false);
    expect(await factCheckState(projectId, 1)).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/^Block 5\.2: its narration changed after the fact checker found .*run a fact check of this version before approval/) });

    // The fact check of v1 as it stands: no writer, no narration pass, no editor, no performance — the same text, checked.
    const calls = { ...s.ai.calls };
    s.ai.factChecker = () => ({ verdict: 'Every block matches its evidence (test).', issues: [], edits: [], removals: [], insertions: [] });
    await s.projects.factCheckScript(projectId, { baseVersion: 1 }, 'editor');
    await s.runner.drain();
    const delta = Object.fromEntries(Object.entries(s.ai.calls).map(([k, n]) => [k, n - (calls[k] ?? 0)]).filter(([, n]) => n !== 0));
    expect(delta).toEqual({ 'script.factCheck': 1 });
    expect(s.ai.prompts['script.factCheck']!.at(-1)).toMatch(/# A fact check of this version as it stands — check these blocks first.*\n- 5\.2: the fact checker found "The block misstates the claim \(test\)\." in ".*"; the narration is now "The record shows what happened next \(edited, test\)\."/);
    const v2 = await version(projectId, 2);
    const v1After = await version(projectId, 1);
    const text = (v: typeof v1) => v.draft.sections.flatMap((x) => x.blocks).map((b) => [b.key, b.text, JSON.stringify(b.delivery)]);
    expect(text(v2)).toEqual(text(v1After));
    const content = ScriptContent.parse(v2.row.content);
    expect(content.provenance).toMatchObject({ origin: 'FACT_CHECK', baseVersion: 1, sections: [] });
    expect(content.factCheck).toEqual({ verdict: 'Every block matches its evidence (test).', issues: [] });
    expect(content.editor).toEqual(ScriptContent.parse(v1After.row.content).editor);
    expect(v2.row.qualityPassed).toBe(true);
    await s.projects.recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
    expect((await db.script.findMany({ where: { projectId }, orderBy: { version: 'asc' } })).map((x) => `v${x.version} ${x.status}`)).toEqual(['v1 SUPERSEDED', 'v2 APPROVED']);
  });
});

describe('the script gate at approval: the rules as they are now, not the report stored when the version was made', () => {
  it('a version stored as passing under older rules is refused, and its report shows why', async () => {
    const s = setup({ recheckAtApproval: true });
    const projectId = await scripted(s);
    const v1 = await version(projectId, 1);
    expect(v1.row.qualityPassed).toBe(true);
    // A version made before KI-02: its fact checker never answered, and its report passed all the same.
    await db.script.update({ where: { id: v1.row.id }, data: { content: { ...(v1.row.content as object), factCheck: null } } });
    await expect(s.projects.recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor')).rejects.toThrow(/Script v1 has blocking quality findings \(The fact checker reviewed this version\)/);
    const after = await version(projectId, 1);
    expect(after.row.status).toBe('IN_REVIEW');
    expect(after.row.qualityPassed).toBe(false);
    const report = QualityReport.parse(after.row.qualityReport);
    expect(report.checks.find((c) => c.id === 'fact_checked')?.status).toBe('FAIL');
    expect(report.normalizations).toEqual(['Re-checked at approval (rules only, no model calls): the rules as they are now']);
  });

  it('a current report is approved as it stands, and kept; a refusal the rules no longer make is lifted', async () => {
    const s = setup({ recheckAtApproval: true });
    const projectId = await scripted(s);
    const v1 = await version(projectId, 1);
    const stored = QualityReport.parse(v1.row.qualityReport);
    // Stored as refused, though nothing in the version fails the rules as they are now.
    await db.script.update({ where: { id: v1.row.id }, data: { qualityPassed: false } });
    await s.projects.recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
    const after = await version(projectId, 1);
    expect(after.row.status).toBe('APPROVED');
    expect(after.row.qualityPassed).toBe(true);
    expect(QualityReport.parse(after.row.qualityReport).checks.map((c) => [c.id, c.status])).toEqual(stored.checks.map((c) => [c.id, c.status]));
  });

  it('a report whose outcome is unchanged is not rewritten', async () => {
    const s = setup({ recheckAtApproval: true });
    const projectId = await scripted(s);
    const before = (await version(projectId, 1)).row.qualityReport;
    await s.projects.recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
    expect((await version(projectId, 1)).row.qualityReport).toEqual(before);
  });
});

describe('which words were changed after the fact check (KI-997)', () => {
  const state = async (projectId: string, v: number) => {
    const row = await db.script.findUniqueOrThrow({ where: { projectId_version: { projectId, version: v } } });
    const check = QualityReport.parse(row.qualityReport).checks.find((c) => c.id === 'fact_checked')!;
    return [check.status, check.detail];
  };
  const CHANGED =
    'The words of block 5.2 were changed after the fact check: only the automatic checks have read the new ones';
  const words = 'The record shows what happened next (edited, test).';

  it('is told by the words the last fact check read, through later versions and edits', async () => {
    const s = setup();
    const projectId = await scripted(s);
    expect(await state(projectId, 1)).toEqual(['PASS', 'Reviewed']);
    const generated = (await blockAt(projectId, 1, '5.2')).text;
    await s.editing.editBlock((await blockAt(projectId, 1, '5.2')).id, { text: words }, 'editor');
    expect(await state(projectId, 1)).toEqual(['WARN', CHANGED]);

    // The edited words are fact-checked: a change of the delivery leaves them as read.
    await s.projects.factCheckScript(projectId, { baseVersion: 1 }, 'editor');
    await s.runner.drain();
    expect(await state(projectId, 2)).toEqual(['PASS', 'Reviewed']);
    const checked = await blockAt(projectId, 2, '5.2');
    await s.editing.editBlock(checked.id, { delivery: { pace: 'SLOW' } }, 'editor');
    expect(await state(projectId, 2)).toEqual(['PASS', 'Reviewed']);
    // Put back, the generated words are not the ones that check read; a copy of the version still knows it.
    await s.editing.editBlock(checked.id, { text: generated }, 'editor');
    expect(await state(projectId, 2)).toEqual(['WARN', CHANGED]);
    expect((await s.editing.restore(projectId, { version: 1 }, 'editor')).version).toBe(3);
    expect((await s.editing.restore(projectId, { version: 2 }, 'editor')).version).toBe(4);
    expect(await state(projectId, 4)).toEqual(['WARN', CHANGED]);
  });

  it('is not told of an edited block that a rewrite of another section had checked with the rest', async () => {
    const s = setup();
    const projectId = await scripted(s);
    await s.editing.editBlock((await blockAt(projectId, 1, '5.2')).id, { text: words }, 'editor');
    // A version whose fact checker never answered: the next one has every section checked.
    const v1 = await version(projectId, 1);
    const content = { ...(v1.row.content as object), factCheck: null };
    await db.script.update({ where: { id: v1.row.id }, data: { content } });
    await s.projects.reviseScript(projectId, { baseVersion: 1, sections: [2], brief: 'Tighter (test).' }, 'editor');
    await s.runner.drain();
    const copied = await blockAt(projectId, 2, '5.2');
    expect([copied.text, copied.editedAt === null]).toEqual([words, false]);
    expect(await state(projectId, 2)).toEqual(['PASS', 'Reviewed']);
  });
});

describe('a fact check of a version as it stands keeps the editor’s review of it', () => {
  it('a rejected section stays rejected (and blocks approval), notes stay; an approval is not carried', async () => {
    const s = setup();
    const projectId = await scripted(s);
    const scenes = await db.scene.findMany({ where: { script: { projectId, version: 1 } }, orderBy: { sequenceNumber: 'asc' } });
    const [first, second, third] = scenes;
    await s.editing.reviewSection(first!.id, { reviewStatus: 'APPROVED' }, 'editor');
    await s.editing.reviewSection(second!.id, { reviewStatus: 'REJECTED', editorNotes: 'Too slow; open on the auction (test).' }, 'editor');
    await s.editing.reviewSection(third!.id, { editorNotes: 'Name the court (test).' }, 'editor');
    await s.projects.factCheckScript(projectId, { baseVersion: 1 }, 'editor');
    await s.runner.drain();
    const v2 = await version(projectId, 2);
    const review = v2.draft.sections.slice(0, 3).map((x) => [x.sequence, x.reviewStatus, x.editorNotes, x.reviewedBy]);
    expect(review).toEqual([
      [first!.sequenceNumber, 'PENDING', null, null],
      [second!.sequenceNumber, 'REJECTED', 'Too slow; open on the auction (test).', 'editor'],
      [third!.sequenceNumber, 'PENDING', 'Name the court (test).', null],
    ]);
    expect(v2.row.qualityPassed).toBe(true);
    await expect(s.projects.recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor')).rejects.toThrow(new RegExp(`v2 has rejected section\\(s\\) ${second!.sequenceNumber}`));
  });
});

describe('a critical fact issue across versions: a new version carries it while its words stand', () => {
  const flaggedNote = 'The block misstates the claim (test).';
  const flagging = () => ({ verdict: 'One date is wrong (test).', issues: [{ ref: '5.2', severity: 'CRITICAL' as const, kind: 'WRONG_DATE' as const, note: flaggedNote }], edits: [], removals: [], insertions: [] });
  const clean = () => ({ verdict: 'Every block matches its evidence (test).', issues: [], edits: [], removals: [], insertions: [] });
  const blocksOf = (v: Awaited<ReturnType<typeof version>>) => v.draft.sections.flatMap((x) => x.blocks);

  it('a fact check that does not find the issue again, on the words it was found in, leaves the version blocked', async () => {
    const s = setup();
    s.ai.factChecker = flagging;
    const projectId = await scripted(s);
    const words = blocksOf(await version(projectId, 1)).find((b) => b.key === '5.2')!.text;
    // The fresh fact check of v1 as it stands does not flag 5.2 again; nobody changed its words.
    s.ai.factChecker = clean;
    await s.projects.factCheckScript(projectId, { baseVersion: 1 }, 'editor');
    await s.runner.drain();
    expect(s.ai.prompts['script.factCheck']!.at(-1)).toMatch(/# A fact check of this version as it stands — check these blocks first.*\n- 5\.2: the fact checker found "The block misstates the claim \(test\)\.", and the narration is unchanged: ".*" — the issue stands until the narration changes/);
    const v2 = await version(projectId, 2);
    const content = ScriptContent.parse(v2.row.content);
    expect(content.factCheck).toEqual({ verdict: 'Every block matches its evidence (test).', issues: [] });
    expect(content.carriedFactIssues).toEqual([{ ref: '5.2', severity: 'CRITICAL', kind: 'WRONG_DATE', note: flaggedNote, resolution: 'open: found in v1; the words it was found in are still spoken', checkedText: words, carriedFrom: 1 }]);
    expect(v2.row.qualityPassed).toBe(false);
    expect(await factCheckState(projectId, 2)).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/^Block 5\.2: the fact checker found "The block misstates the claim \(test\)\." in v1 and it is not fixed/) });
    await expect(s.projects.recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor')).rejects.toThrow(/blocking quality findings/);

    // Fact-checked again: still carried, still found in v1.
    await s.projects.factCheckScript(projectId, { baseVersion: 2 }, 'editor');
    await s.runner.drain();
    expect(ScriptContent.parse((await version(projectId, 3)).row.content).carriedFactIssues?.map((i) => [i.ref, i.carriedFrom])).toEqual([['5.2', 1]]);

    // New words for the block, then a fact check of them: settled.
    const target = await blockAt(projectId, 3, '5.2');
    await s.editing.editBlock(target.id, { text: 'The record shows what happened next (edited, test).' }, 'editor');
    expect(await factCheckState(projectId, 3)).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/^Block 5\.2: its narration changed after the fact checker found .* in v1; run a fact check/) });
    await s.projects.factCheckScript(projectId, { baseVersion: 3 }, 'editor');
    await s.runner.drain();
    const v4 = await version(projectId, 4);
    expect(ScriptContent.parse(v4.row.content).carriedFactIssues).toBeUndefined();
    expect(v4.row.qualityPassed).toBe(true);
  });

  it('a rewrite of another section leaves the version blocked; edited words in a section it did not rewrite wait for a fact check', async () => {
    const s = setup();
    s.ai.factChecker = flagging;
    const projectId = await scripted(s);
    s.ai.factChecker = clean;
    await s.projects.reviseScript(projectId, { baseVersion: 1, sections: [1], brief: 'Open on the auction itself, not the tavern (test).' }, 'editor');
    await s.runner.drain();
    const v2 = await version(projectId, 2);
    expect(v2.draft.sections.find((x) => x.sequence === 1)!.blocks.some((b) => b.text.includes('This time it is told more tightly (test).'))).toBe(true);
    expect(ScriptContent.parse(v2.row.content).carriedFactIssues?.map((i) => [i.ref, i.carriedFrom, i.resolution])).toEqual([['5.2', 1, 'open: found in v1; the words it was found in are still spoken']]);
    expect(v2.row.qualityPassed).toBe(false);
    expect(await factCheckState(projectId, 2)).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/^Block 5\.2: the fact checker found .* in v1 and it is not fixed/) });

    // The editor rewords 5.2 in v2, then rewrites section 1 again: the new words of 5.2 were never fact-checked.
    await s.editing.editBlock((await blockAt(projectId, 2, '5.2')).id, { text: 'The record shows what happened next (edited, test).' }, 'editor');
    await s.projects.reviseScript(projectId, { baseVersion: 2, sections: [1], brief: 'Tighter still, the auction first (test).' }, 'editor');
    await s.runner.drain();
    const v3 = await version(projectId, 3);
    expect(ScriptContent.parse(v3.row.content).carriedFactIssues?.map((i) => [i.ref, i.resolution])).toEqual([['5.2', 'open: found in v1; the narration changed and has not been fact-checked since']]);
    expect(v3.row.qualityPassed).toBe(false);
    expect(await factCheckState(projectId, 3)).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/^Block 5\.2: its narration changed after the fact checker found .* in v1; run a fact check/) });
  });
});

describe('a section revision of a version the fact checker never reviewed', () => {
  it('has the whole script fact-checked, so the sections it did not rewrite cannot pass unchecked; a checked base keeps the check to the rewritten section', async () => {
    const s = setup();
    const scriptHeading = (prompt: string) => prompt.split('\n').find((l) => l.startsWith('# The script'));
    const factChecked = async (v: number) => QualityReport.parse((await version(projectId, v)).row.qualityReport).checks.find((c) => c.id === 'fact_checked')?.status;
    s.ai.brokenTask = 'script.factCheck';
    const projectId = await scripted(s);
    expect(ScriptContent.parse((await version(projectId, 1)).row.content).factCheck).toBeNull();
    expect(await factChecked(1)).toBe('FAIL');

    // The checker still does not answer: the revision is as unchecked as its base.
    await s.projects.reviseScript(projectId, { baseVersion: 1, sections: [1], brief: 'Open on the auction itself, not the tavern (test).' }, 'editor');
    await s.runner.drain();
    expect(ScriptContent.parse((await version(projectId, 2)).row.content).factCheck).toBeNull();
    expect(await factChecked(2)).toBe('FAIL');

    // It answers again, and one section is sent back: the fact checker reviews the whole script, not section 2 alone,
    // because no answering fact check has seen the other sections.
    s.ai.brokenTask = null;
    await s.projects.reviseScript(projectId, { baseVersion: 2, sections: [2], brief: 'A sharper turn into the crash (test).' }, 'editor');
    await s.runner.drain();
    expect(scriptHeading(s.ai.prompts['script.factCheck']!.at(-1)!)).toBe('# The script');
    expect(ScriptContent.parse((await version(projectId, 3)).row.content).factCheck).toEqual({ verdict: 'Every block matches its evidence (test).', issues: [] });
    expect(await factChecked(3)).toBe('PASS');

    // A checked base: the next section revision has only the rewritten section checked, as before.
    await s.projects.reviseScript(projectId, { baseVersion: 3, sections: [1], brief: 'Tighter still, the auction first (test).' }, 'editor');
    await s.runner.drain();
    expect(scriptHeading(s.ai.prompts['script.factCheck']!.at(-1)!)).toBe('# The script — review and change only section 1');
    expect(await factChecked(4)).toBe('PASS');
  });
});
