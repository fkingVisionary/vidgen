import { QualityReport, ScriptContent } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { ScriptEditing } from './editing.ts';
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

function setup() {
  const ai = new FakeScriptAI();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const projects = new ProjectService({ db });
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
