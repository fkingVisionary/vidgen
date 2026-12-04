import { CLAIM_VERDICTS, QualityReport } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, MockAIProvider, createProviders } from '@docengine/providers';
import { EPISODE_SCRIPT_RUBRIC, createScriptStage, loadFrameVersion } from '@docengine/script';
import { describe, expect, it } from 'vitest';
import { FRAME_TASKS, cleanFrameFactCheck, frameMockFixtures, frameWriterOutput, framingBlock, queueFrameScriptJob, seedEpisodeFrame, storyBlock, type EpisodeFrameFixture } from '../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { loadGateArtifact } from './artifacts.ts';
import { scriptRevisionPath, sectionsOf } from './autopilot.ts';
import { Judge } from './judge.ts';
import { FakeStudioAI } from './testing.ts';
import { FRAME_FACT_CHECK_FIX } from './verdict.ts';

/**
 * The SCRIPT gate of an episode's frame (§7.4) on the database: the episode script writer writes the frame (mock
 * providers, B4's fixtures), and the Judge reads it as a frame: its own checks first (one fix per part, never a
 * report check listed again; unchecked parts one fact-check fix), the episode script writer's rubric, and a digest of
 * the frame's parts with the story claims they cite.
 */

const db = useTestDatabase();

const unused = () => {
  throw new Error('not read at SCRIPT');
};
const deps = (ai: FakeStudioAI) => ({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } });
const options = { level: 'L1' as const, advisory: false, capUsd: 15 };

/** Write the frame's first version with the scripted episode writer (its fixtures by task), as the SCRIPT stage does. */
async function writeFrame(frame: EpisodeFrameFixture, fixtures: Record<string, unknown>) {
  const providers = { ...createProviders(ALL_MOCK), ai: new MockAIProvider(fixtures) };
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects: new ProjectService({ db }), providers, handlers: { ...createMockStageHandlers(), SCRIPT: createScriptStage() }, retryBaseDelayMs: 0 });
  const queued = await queueFrameScriptJob(db, frame);
  await runner.drain();
  const job = await db.job.findUniqueOrThrow({ where: { id: queued.id } });
  expect(job.status, job.error ?? '').toBe('SUCCEEDED');
  return (await loadFrameVersion(db, frame.frameProjectId, 1))!;
}

describe("an episode frame's SCRIPT gate (real database)", () => {
  it("judges a clean frame on the episode script writer's rubric, reading its parts and the story claims they cite", async () => {
    const frame = await seedEpisodeFrame(db);
    const v1 = await writeFrame(frame, frameMockFixtures(frame.stories));
    expect(v1.row.qualityPassed).toBe(true);

    const artifact = (await loadGateArtifact(deps(new FakeStudioAI()), frame.frameProjectId, 'SCRIPT'))!;
    expect(artifact).toMatchObject({ kind: 'script', id: v1.row.id, version: 1, label: 'the frame script v1', facts: { gate: 'SCRIPT', qualityPassed: true, failedChecks: [], frameFindings: [] } });
    const digest = artifact.digest;
    // The parts as numbered sections, each block with its class, the story claims it cites and the presenter's direction.
    expect(digest).toContain('### 1. COLD_OPEN — Cold open (');
    expect(digest).toContain('### 3. T1 — T1 (S1 → S2) (');
    expect(digest).toContain(`### 5. CONCLUSION — Conclusion (`);
    expect(digest).toMatch(/^\[1\.2 DOCUMENTED · S1:C\d{3}[^\]]* · investigating\/investigating\] /m);
    // Every claim the frame cites, keyed as the frame cites it, with its verdict.
    const cited = [...new Set(v1.draft.sections.flatMap((s) => s.blocks.flatMap((b) => b.claimKeys)))].sort();
    expect(cited.length).toBeGreaterThan(3);
    const claims = digest.slice(digest.indexOf('## The story claims it cites'));
    expect(claims.split('\n')[0]).toBe(`## The story claims it cites (${cited.length}), with their verdicts`);
    for (const key of cited) expect(claims).toMatch(new RegExp(`^- ${key} \\[(${CLAIM_VERDICTS.join('|')}) · (HIGH|MEDIUM|LOW)\\] \\S`, 'm'));
    // Its parts' word budgets and the stories they play before; each story's payoff; its quality gate and fact check.
    expect(digest).toMatch(/^- 1\. COLD_OPEN: \d+–\d+ words \(about \d+\); before S1, S2, S3, whose payoffs it must not give away$/m);
    expect(digest).toMatch(/^- 5\. CONCLUSION: \d+–\d+ words \(about \d+\)$/m);
    expect(digest).toMatch(/^- S1: S1:C\d{3}/m);
    expect(digest).toContain('## Quality gate (passed)\n- [PASS] ');
    expect(digest).toContain('## Fact check\n');
    expect(digest).toMatch(/, in 5 parts around 3 stories \(S1, S2, S3\)/);
    // Not a film's digest.
    expect(digest).not.toMatch(/^## Narration$|^### Section /m);

    const ai = new FakeStudioAI();
    const r = (await new Judge(deps(ai)).judge(frame.frameProjectId, 'SCRIPT', options))!;
    expect(r.judgement).toMatchObject({ verdict: 'PASS', precheck: false });
    expect(r.judgement.rubricVersion).toMatch(/^episode-script\.1(\+|$)/);
    const rubric = r.judgement.rubric as { criteria: { id: string }[] };
    expect(rubric.criteria.map((c) => c.id)).toEqual(expect.arrayContaining(EPISODE_SCRIPT_RUBRIC.criteria.map((c) => c.id)));
    // The Judge was asked on that rubric and that digest.
    const prompt = ai.judgePrompts.SCRIPT![0]!;
    for (const c of EPISODE_SCRIPT_RUBRIC.criteria) expect(prompt).toContain(c.id);
    expect(prompt).toContain('### 3. T1 — T1 (S1 → S2) (');
    expect((r.judgement.scores as { criterion: string }[]).map((s) => s.criterion)).toEqual(expect.arrayContaining(EPISODE_SCRIPT_RUBRIC.criteria.map((c) => c.id)));
  });

  it("sends a spoiler back as one fix of its part, without a model call or the frame report's failure listed again", async () => {
    // B4's case: the draft spoils S1's payoff in the cold open, and the repair is worse, so the draft is kept.
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const good = frameWriterOutput(frame.stories);
    const spoiled = structuredClone(good);
    spoiled.parts[0]!.blocks.splice(2, 0, storyBlock('S1', frame.stories[0]!.story.frame.landing));
    const worse = structuredClone(spoiled);
    worse.parts[1]!.blocks.push(framingBlock('It all began in 1892, and I counted 41 days.'));
    worse.parts[2]!.blocks[1]!.claimKeys = ['S2:C099'];
    const v1 = await writeFrame(frame, { [FRAME_TASKS.write]: spoiled, [FRAME_TASKS.repair]: worse, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });
    expect(v1.row.qualityPassed).toBe(false);
    expect(QualityReport.parse(v1.row.qualityReport).checks.filter((c) => c.status === 'FAIL').map((c) => c.id)).toEqual(['episode.spoilers']);

    const ai = new FakeStudioAI();
    const r = (await new Judge(deps(ai)).judge(frame.frameProjectId, 'SCRIPT', options))!;
    expect(r.judgement).toMatchObject({ verdict: 'SEND_BACK', precheck: true, score: null });
    expect(r.judgement.rubricVersion).toMatch(/^episode-script\.1(\+|$)/);
    expect(r.judgement.fixes).toEqual([
      { instruction: "Section 1 (COLD_OPEN): block 1.3: cites S1:C005, S1's payoff (told in the last 20% of its narration), before the story plays: tease without giving it away", target: '1' },
    ]);
    expect(sectionsOf(r.judgement.fixes as { instruction: string; target: string | null }[])).toEqual([1]);
    expect(ai.judgePrompts.SCRIPT).toBeUndefined();
  });

  it('sends unchecked parts back as one fix that asks for a fact check, naming no section to rewrite', async () => {
    // B4's case: the fact checker does not answer, so every part stays unchecked and the quality gate fails closed.
    const frame = await seedEpisodeFrame(db);
    const fixtures = frameMockFixtures(frame.stories);
    delete fixtures[FRAME_TASKS.factCheck];
    const v1 = await writeFrame(frame, fixtures);
    expect(v1.meta.unchecked).toEqual([1, 2, 3, 4, 5]);
    expect(QualityReport.parse(v1.row.qualityReport).checks.filter((c) => c.status === 'FAIL').map((c) => c.id)).toEqual(['episode.fact-checked']);

    const ai = new FakeStudioAI();
    const r = (await new Judge(deps(ai)).judge(frame.frameProjectId, 'SCRIPT', options))!;
    expect(r.judgement).toMatchObject({ verdict: 'SEND_BACK', precheck: true });
    expect(r.judgement.fixes).toEqual([{ instruction: `${FRAME_FACT_CHECK_FIX}: no fact check that answered has covered its parts COLD_OPEN, INTRO, T1, T2 and CONCLUSION; a fact check settles this, not a rewrite`, target: null }]);
    expect(sectionsOf(r.judgement.fixes as { instruction: string; target: string | null }[])).toEqual([]);
    // The Autopilot reads the same facts as a fact check alone, never a paid rewrite.
    expect(scriptRevisionPath(r.artifact.facts)).toBe('FACT_CHECK');
    expect(ai.judgePrompts.SCRIPT).toBeUndefined();
  });

  it('escalates a frame version whose own checks cannot run (its record does not read as a frame)', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 2 });
    const v1 = await writeFrame(frame, frameMockFixtures(frame.stories));
    const content = v1.row.content as Record<string, unknown>;
    await db.script.update({ where: { id: v1.row.id }, data: { content: { ...content, episode: { parts: 'unreadable (test)' } } as Prisma.InputJsonValue } });

    const ai = new FakeStudioAI();
    const r = (await new Judge(deps(ai)).judge(frame.frameProjectId, 'SCRIPT', options))!;
    expect(r.judgement).toMatchObject({ verdict: 'ESCALATE', precheck: true, fixes: [] });
    expect(r.judgement.summary).toMatch(/^The frame script's own checks could not run/);
    expect(r.artifact.label).toBe('the frame script v1');
    expect(ai.judgePrompts.SCRIPT).toBeUndefined();
  });
});
