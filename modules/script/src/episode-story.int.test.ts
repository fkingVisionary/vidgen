import { QualityReport, type JobType } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { PROMPT_VERSION, episodeStoryRules, scriptPromptVersion } from './prompts.ts';
import type { WriterOutput } from './schemas.ts';
import { createScriptStage } from './stage.ts';
import { loadVersion } from './store.ts';
import { FakeScriptAI } from './testing.ts';

/**
 * One story of an anthology episode (a project of kind EPISODE_STORY; docs/design/ANTHOLOGY_EPISODES.md §6.3): its
 * script prompts carry the story paragraph, and narration that speaks of the episode is a blocking finding. A single
 * film's prompts and findings are as they were. Fake AI, real database.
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
  return { ai, projects, runner };
}
type Setup = ReturnType<typeof setup>;

const SIX = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];
const MINUTES = { min: 2, max: 4 };

async function run(s: Setup, projectId: string, type: JobType) {
  const job = await s.projects.enqueueJob(projectId, { type }, 'editor');
  await s.runner.drain();
  return db.job.findUniqueOrThrow({ where: { id: job.id } });
}

/** A project with an approved architecture, of the kind given (the kind alone: the script engine reads nothing else of an episode). */
async function approvedArchitecture(s: Setup, kind: 'FILM' | 'EPISODE_STORY') {
  const p = await s.projects.createProject({ ...tulipInput, targetMinutesMin: MINUTES.min, targetMinutesMax: MINUTES.max }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2, kind } });
  await seedFakeDossier(db, p.id);
  expect((await run(s, p.id, 'STORY_MINING')).status).toBe('SUCCEEDED');
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: SIX } }, data: { selected: true } });
  s.ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  expect((await run(s, p.id, 'STORY_ARCHITECTURE')).status).toBe('SUCCEEDED');
  await s.projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  return p.id;
}

async function scripted(s: Setup, projectId: string) {
  const job = await s.projects.generateScript(projectId, {}, 'editor');
  await s.runner.drain();
  expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('SUCCEEDED');
  return (await loadVersion(db, projectId, 1))!;
}

const PARAGRAPH = episodeStoryRules(MINUTES);
const WRITING = ['script.plan', 'script.write', 'script.edit'];
const CHECKING = ['script.factCheck', 'script.perform'];

describe("an anthology story's script (fake AI, real database)", () => {
  it('tells the planner, the writer and the script editor that the script is one self-contained story; the fact checker and the performance pass are not told', async () => {
    const s = setup();
    const v1 = await scripted(s, await approvedArchitecture(s, 'EPISODE_STORY'));
    expect(v1.row.qualityPassed).toBe(true);
    for (const task of WRITING) {
      expect(s.ai.systems[task]?.length, task).toBeGreaterThan(0);
      for (const system of s.ai.systems[task]!) expect(system, task).toContain(PARAGRAPH);
    }
    for (const task of CHECKING) {
      expect(s.ai.systems[task]?.length, task).toBeGreaterThan(0);
      for (const system of s.ai.systems[task]!) expect(system, task).not.toContain('ANTHOLOGY EPISODE');
    }
    // Its record says it was written with the story's prompts, not a film's.
    expect((v1.row.stats as { promptVersion?: string }).promptVersion).toBe('script-2.0-2026-10-05.2+story-1');
    expect(scriptPromptVersion(true)).toBe('script-2.0-2026-10-05.2+story-1');
  });

  it('a single film is told nothing of it, and may say what a story may not', async () => {
    const s = setup();
    const projectId = await approvedArchitecture(s, 'FILM');
    s.ai.writerTransform = welcomeBack;
    const v1 = await scripted(s, projectId);
    for (const systems of Object.values(s.ai.systems)) for (const system of systems) expect(system).not.toContain('ANTHOLOGY EPISODE');
    // A film's script records the prompt version it always did (its saved progress is kept under the same one).
    expect((v1.row.stats as { promptVersion?: string }).promptVersion).toBe('script-2.0-2026-10-05.2');
    expect([PROMPT_VERSION, scriptPromptVersion(false)]).toEqual(['script-2.0-2026-10-05.2', 'script-2.0-2026-10-05.2']);
    expect(QualityReport.parse(v1.row.qualityReport).checks.find((c) => c.id === 'meta_narration')?.detail ?? '').not.toMatch(/Welcome back/);
    expect(v1.draft.sections.flatMap((x) => x.blocks).some((b) => b.text.startsWith('Welcome back.'))).toBe(true);
  });

  it("a story that speaks of its episode reaches review with a blocking finding: the report fails, and the SCRIPT gate refuses the approval", async () => {
    const s = setup();
    const projectId = await approvedArchitecture(s, 'EPISODE_STORY');
    s.ai.writerTransform = welcomeBack;
    const v1 = await scripted(s, projectId);
    expect(v1.draft.sections.flatMap((x) => x.blocks).some((b) => b.text.startsWith('Welcome back.'))).toBe(true);
    expect(v1.row).toMatchObject({ status: 'IN_REVIEW', qualityPassed: false });
    const check = QualityReport.parse(v1.row.qualityReport).checks.find((c) => c.id === 'meta_narration')!;
    expect(check.status).toBe('FAIL');
    expect(check.detail).toMatch(/"Welcome back" speaks of the episode/);
    await expect(s.projects.recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor')).rejects.toThrow(/blocking quality findings/);
  });
});

/** The writer opens a block of the last section with the presenter's words. */
function welcomeBack(out: WriterOutput): WriterOutput {
  const b = out.sections.at(-1)!.blocks[0]!;
  b.text = `Welcome back. ${b.text}`;
  return out;
}
