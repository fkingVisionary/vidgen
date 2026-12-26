import { QualityReport, historyEconomicsGuide, runtimeFit, runtimeTarget, type JobType } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { PROMPT_VERSION, STORY_FACT_CHECK, episodeStoryRules, scriptPromptVersion } from './prompts.ts';
import type { WriterOutput } from './schemas.ts';
import { ScriptEditing, recheckForApproval } from './editing.ts';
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

/** Two stories of one episode (its rows alone: a channel, a guide, a frame project). */
async function inOneEpisode(s: Setup, projectIds: string[]) {
  const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
  const json = (v: unknown) => v as Prisma.InputJsonValue;
  const channel = await db.channel.create({ data: { slug: 'stories', name: 'Stories (test)' } });
  const g = await db.channelStyleGuide.create({ data: { channelId: channel.id, version: 1, visualStyle: json(guide.visualStyle), captionStyle: json(guide.captionStyle), musicTone: json(guide.musicTone), pacing: json(guide.pacing), rules: json(guide.rules) } });
  const frame = await s.projects.createProject(tulipInput, 'test');
  const episode = await db.episode.create({ data: { channelId: channel.id, channelGuideId: g.id, frameProjectId: frame.id, storyCapUsd: 16, episodeCapUsd: 90, createdBy: 'test' } });
  await db.project.updateMany({ where: { id: { in: projectIds } }, data: { episodeId: episode.id } });
}

async function scripted(s: Setup, projectId: string) {
  const job = await s.projects.generateScript(projectId, {}, 'editor');
  await s.runner.drain();
  expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('SUCCEEDED');
  return (await loadVersion(db, projectId, 1))!;
}

const PARAGRAPH = episodeStoryRules(MINUTES);
const WRITING = ['script.plan', 'script.write', 'script.edit'];
const CHECKING = [['script.factCheck', true], ['script.perform', false]] as const;

describe("an anthology story's script (fake AI, real database)", () => {
  it('tells the planner, the writer and the script editor that the script is one self-contained story; the fact checker gets its own few lines (KI-999), the performance pass none', async () => {
    const s = setup();
    const v1 = await scripted(s, await approvedArchitecture(s, 'EPISODE_STORY'));
    expect(v1.row.qualityPassed).toBe(true);
    for (const task of WRITING) {
      expect(s.ai.systems[task]?.length, task).toBeGreaterThan(0);
      for (const system of s.ai.systems[task]!) expect(system, task).toContain(PARAGRAPH);
    }
    for (const [task, told] of CHECKING) {
      expect(s.ai.systems[task]?.length, task).toBeGreaterThan(0);
      for (const system of s.ai.systems[task]!) {
        expect(system, task).not.toContain(PARAGRAPH);
        expect(system.includes(STORY_FACT_CHECK), task).toBe(told);
        expect(system.includes('ANTHOLOGY EPISODE'), task).toBe(told);
      }
    }
    // Its record says it was written with the story's prompts, not a film's.
    expect((v1.row.stats as { promptVersion?: string }).promptVersion).toBe('script-2.0-2026-10-05.2+story-4');
    expect(scriptPromptVersion(true)).toBe('script-2.0-2026-10-05.2+story-4');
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

describe('a story made after another of its episode (KI-972; fake AI, real database)', () => {
  const SAID = 'The owner said, about story 1: Start closer to the event (test).';
  const WATCHED = 'The owner said, about story 1: His arms look stiff (test).';

  it("aims at the length its episode has left, and is told the owner's words on the first story's script and how that story opens and closes — never what was said about its pictures", async () => {
    const s = setup();
    const first = await approvedArchitecture(s, 'EPISODE_STORY');
    const v1 = await scripted(s, first);
    await s.projects.recordApproval(first, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
    // The first story was told of no other: there was none.
    for (const task of WRITING) for (const prompt of s.ai.prompts[task]!) expect(prompt, task).not.toMatch(/# The episode's other stories|# What the owner said/);

    const second = await approvedArchitecture(s, 'EPISODE_STORY');
    await inOneEpisode(s, [first, second]);
    // As the Director commissions it: its minutes are the format's, not a person's.
    await db.project.update({ where: { id: second }, data: { targetMinutesExplicit: false, metadata: { aimMaxMinutes: 3, ownerNotes: [SAID, WATCHED], ownerNoteStops: ['script', 'watch'] } } });
    const at = Object.fromEntries(Object.entries(s.ai.prompts).map(([task, prompts]) => [task, prompts.length]));
    const v2 = await scripted(s, second);

    const mine = (task: string) => s.ai.prompts[task]!.slice(at[task]);
    expect(mine('script.plan')[0]).toContain('about 2:30 of narration (acceptable 2:00–3:00)');
    expect(s.ai.systems['script.plan']!.at(-1)).toContain(episodeStoryRules({ min: 2, max: 3 }));
    const opening = v1.draft.sections[0]!.blocks[0]!.text.split('.')[0]!;
    for (const task of WRITING) {
      const prompt = mine(task).join('\n');
      expect(prompt, task).toContain(`# What the owner said about another story: apply only what is general\n- ${SAID}`);
      expect(prompt, task).toContain("# The episode's other stories: style to avoid, not evidence");
      expect(prompt, task).toContain(`- Its question: ${v1.content!.centralQuestion.text}`);
      expect(prompt, task).toContain(`  It opens: ${opening}`);
      // Never an order: not in the editor's brief.
      expect(prompt, task).not.toContain("# The editor's brief for this version");
    }
    // What was said about the finished video goes to no writer; what the checkers read has none of it.
    for (const prompt of Object.keys(s.ai.prompts).filter((t) => t.startsWith('script.')).flatMap(mine)) expect(prompt).not.toContain('His arms look stiff');
    for (const [task] of CHECKING) for (const prompt of mine(task)) expect(prompt, task).not.toMatch(/# What the owner said|# The episode's other stories/);

    // The last step that can add length is told the aim too, not the four minutes behind it.
    expect(mine('script.perform')[0]).toContain('Runtime budget: the acceptable range is 2:00–3:00;');

    // Over the aim is a warning; the format's own four minutes are what a script can fail against.
    const target = runtimeTarget(await db.project.findUniqueOrThrow({ where: { id: second } }));
    expect(target).toEqual({ minSec: 120, maxSec: 180, targetSec: 150, limitSec: 240 });
    expect(v2.row).toMatchObject({ status: 'IN_REVIEW', qualityPassed: true, targetDurationSec: 150 });
  });

  it('a script cut to a length is written to that length: the planner, the writer and the editor are given it, and what came back is recorded beside it', async () => {
    const s = setup();
    const projectId = await approvedArchitecture(s, 'EPISODE_STORY');
    await scripted(s, projectId);
    const job = await s.projects.reviseScript(projectId, { baseVersion: 1, brief: 'Cut this script to 140 seconds or less (test).', maxSec: 140 }, 'editor');
    await s.runner.drain();
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('SUCCEEDED');
    const v2 = (await loadVersion(db, projectId, 2))!;
    for (const task of WRITING) {
      expect(s.ai.prompts[task]!.at(-1), task).toContain('about 2:10 of narration (acceptable 2:00–2:20)');
      expect(s.ai.systems[task]!.at(-1), task).toContain('2:00 to 2:20 long (minutes and seconds)');
    }
    const seconds = v2.row.estimatedDurationSec!;
    expect(v2.row.stats).toMatchObject({ askedMaxSec: 140, targetSec: 130 });
    const progress = (await db.projectEvent.findMany({ where: { projectId, type: 'JOB_PROGRESS', jobId: job.id }, orderBy: { createdAt: 'asc' } })).map((e) => e.message);
    expect(progress[0]).toMatch(/^Revising the whole script of script v1 from the editor's brief: .*, to run 140 s or less$/);
    expect(progress.at(-1)).toContain(`; cut to 140 s or less asked for, ${seconds} s made`);
  });

  it('a version made from a cut one keeps the length: the next revision does not go back to the range it was cut from', async () => {
    const s = setup();
    const projectId = await approvedArchitecture(s, 'EPISODE_STORY');
    await scripted(s, projectId);
    const revised = async (input: Parameters<Setup['projects']['reviseScript']>[1]) => {
      await s.projects.reviseScript(projectId, input, 'editor');
      await s.runner.drain();
      return (await loadVersion(db, projectId, input.baseVersion + 1))!;
    };
    await revised({ baseVersion: 1, brief: 'Cut this script to 140 seconds or less (test).', maxSec: 140 });
    // As the Judge sends a script back: a brief, and no length.
    const v3 = await revised({ baseVersion: 2, brief: 'The opening is slow: start with the sale (test).' });
    for (const task of WRITING) expect(s.ai.prompts[task]!.at(-1), task).toContain('about 2:10 of narration (acceptable 2:00–2:20)');
    expect(s.ai.prompts['script.perform']!.at(-1)).toContain('the acceptable range is 2:00–2:20;');
    expect(v3.row).toMatchObject({ targetDurationSec: 130, stats: { askedMaxSec: 140, targetSec: 130 } });
    // From one that was never cut, the project's own range stands.
    await db.script.update({ where: { id: v3.row.id }, data: { stats: {} } });
    const v4 = await revised({ baseVersion: 3, brief: 'The ending is flat: give the listener the last sale (test).' });
    expect(v4.row.targetDurationSec).toBe(180);
    expect(v4.row.stats).not.toHaveProperty('askedMaxSec');
  });

  it('a cut script is still measured against its cut when a person edits it, restores it or approves it, also where the minutes they set are all longer', async () => {
    const s = setup();
    const projectId = await approvedArchitecture(s, 'EPISODE_STORY');
    await scripted(s, projectId);
    await s.projects.reviseScript(projectId, { baseVersion: 1, brief: 'Cut this script to 140 seconds or less (test).', maxSec: 140 }, 'editor');
    await s.runner.drain();
    const v2 = (await loadVersion(db, projectId, 2))!;
    expect(v2.row.qualityPassed).toBe(true);
    // The least a person's minutes may be for this script to count as far too short for them.
    const min = Math.ceil(v2.row.estimatedDurationSec! / 48) + 1;
    const project = await db.project.update({ where: { id: projectId }, data: { targetMinutesMin: min, targetMinutesMax: min + 2, targetMinutesExplicit: true } });
    expect(runtimeFit(v2.row.estimatedDurationSec!, runtimeTarget(project))).toBe('OFF');

    const editing = new ScriptEditing(db);
    const runtime = async (v: number) => QualityReport.parse((await loadVersion(db, projectId, v))!.row.qualityReport).checks.find((c) => c.id === 'runtime')!;
    const block = await db.scriptBlock.findFirstOrThrow({ where: { scriptId: v2.row.id } });
    await editing.editBlock(block.id, { delivery: { pace: 'NORMAL' } }, 'editor');
    // The page names the length it was cut to, not the minutes of the project.
    expect(await runtime(2)).toMatchObject({ status: expect.stringMatching(/PASS|WARN/), detail: expect.stringContaining('(2:20–2:20)') });

    await editing.restore(projectId, { version: 1 }, 'editor');
    // Version 1 was never cut: it answers to the minutes set.
    expect((await runtime(3)).detail).toContain(`(${min}:00–${min + 2}:00)`);
    const back = await editing.restore(projectId, { version: 2 }, 'editor');
    expect((await runtime(back.version)).detail).toContain('(2:20–2:20)');

    await new ProjectService({ db, scriptRecheck: recheckForApproval }).recordApproval(projectId, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
    expect(await db.script.findFirstOrThrow({ where: { projectId, version: back.version } })).toMatchObject({ status: 'APPROVED', qualityPassed: true });
  });
});

/** The writer opens a block of the last section with the presenter's words. */
function welcomeBack(out: WriterOutput): WriterOutput {
  const b = out.sections.at(-1)!.blocks[0]!;
  b.text = `Welcome back. ${b.text}`;
  return out;
}
