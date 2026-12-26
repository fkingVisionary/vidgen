import { QualityReport, STORY_LIMITS, historyEconomicsGuide, scriptStyleProfile, type JobType } from '@docengine/core';
import { pinProjectGuide } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { createStoryAnglesStage } from './angles-stage.ts';
import { createStoryArchitectureStage } from './architecture-stage.ts';
import { createStoryMiningStage } from './mining-stage.ts';
import { NO_FICTION_IN_THE_STORY, PARTS_OF_ONE_STORY, PROMPT_VERSION } from './prompts.ts';
import { FakeStoryAI, seedFakeDossier } from './testing.ts';

/**
 * The story stages and the project's channel: a production's pack and
 * selection sizes scale with its minutes and are recorded on the pack (every
 * later check of its selection reads them back), and the prompts name the
 * channel's kind of film. A project in no channel is mined exactly as before.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

function setup() {
  const ai = new FakeStoryAI();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const projects = new ProjectService({ db });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: { ...createMockStageHandlers(), STORY_MINING: createStoryMiningStage(), STORY_ARCHITECTURE: createStoryArchitectureStage(), STORY_ANGLES: createStoryAnglesStage() },
    retryBaseDelayMs: 0,
  });
  return { ai, projects, runner };
}
type Setup = ReturnType<typeof setup>;

async function researched(s: Setup, sayWhat: boolean, own?: { targetMinutesMin: number; targetMinutesMax: number }) {
  const p = await s.projects.createProject({ ...tulipInput, ...own }, 'test');
  if (sayWhat) {
    const ch = await db.channel.create({ data: { slug: 'say-what', name: 'Say What?' } });
    await db.channelStyleGuide.create({ data: { channelId: ch.id, version: 1, visualStyle: json(guide.visualStyle), captionStyle: json(guide.captionStyle), musicTone: json(guide.musicTone), pacing: json(guide.pacing), rules: json(guide.rules), scriptStyle: 'CURIOSITY_DOCUMENTARY', profile: json(SAY_WHAT_PROFILE_V1) } });
    await db.project.update({ where: { id: p.id }, data: { channelId: ch.id } });
    await pinProjectGuide(db, p.id);
  }
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  return p.id;
}

async function run(s: Setup, projectId: string, type: JobType) {
  const job = await s.projects.enqueueJob(projectId, { type }, 'test');
  await s.runner.drain();
  return db.job.findUniqueOrThrow({ where: { id: job.id } });
}

const latestPack = (projectId: string) => db.storyPack.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' }, include: { candidates: { orderBy: { rank: 'asc' } } } });

async function selectFirst(projectId: string, n: number) {
  const pack = await latestPack(projectId);
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { id: { in: pack.candidates.slice(0, n).map((c) => c.id) } }, data: { selected: true } });
}

describe("story mining and the project's channel", () => {
  it('a project in no channel: the full limits recorded on the pack, the default framing, the selection of 5–10', async () => {
    const s = setup();
    const projectId = await researched(s, false);
    expect((await run(s, projectId, 'STORY_MINING')).status).toBe('SUCCEEDED');
    const pack = await latestPack(projectId);
    expect(pack.stats).toMatchObject({ limits: STORY_LIMITS, minutes: { min: 8, max: 15 } });
    expect(s.ai.prompts['story.mine']![0]).toContain('Propose 24 story candidates');
    for (const prompt of Object.values(s.ai.prompts).flat()) expect(prompt).not.toMatch(/# What was approved|parts of one story/i);
    expect(s.ai.systems['story.mine']![0]).toMatch(/^You are the story producer of a premium historical documentary series\./);
    expect(s.ai.systems['story.critic']![0]).toMatch(/^You are the senior editor of a premium historical documentary series /);
    expect(s.ai.systems['story.select']![0]).toContain('select between 5 and 10 primary units');
    // The fake proposes seven units: within 5–10, all kept.
    expect(pack.candidates.filter((c) => c.aiSelected)).toHaveLength(7);
    // Its profile allows fiction devices: no word of the policy, and the version its progress was always kept under.
    for (const system of Object.values(s.ai.systems).flat()) expect(system).not.toContain("THE CHANNEL'S FICTION POLICY");
    expect(pack.stats).toMatchObject({ promptVersion: PROMPT_VERSION });
  });

  it('a Say What? story of 4–7 minutes: a smaller pack and selection recorded on the pack and read back by the architecture; its framing in the prompts', async () => {
    const s = setup();
    const projectId = await researched(s, true);
    expect((await run(s, projectId, 'STORY_MINING')).status).toBe('SUCCEEDED');
    const pack = await latestPack(projectId);
    expect(pack.stats).toMatchObject({ limits: { candidates: { fail: 3, min: 7, max: 14 }, selection: { min: 2, max: 5 } }, minutes: { min: 4, max: 7 } });
    expect(pack.candidates.length).toBeLessThanOrEqual(14);
    // A short film's candidates are the parts of one story, as many as its dossier holds (KI-996).
    expect(s.ai.prompts['story.mine']![0]).toContain('Propose up to 11 story candidates');
    for (const task of ['story.mine', 'story.select']) expect(s.ai.prompts[task]![0], task).toContain(PARTS_OF_ONE_STORY);
    expect(s.ai.systems['story.mine']![0]).toMatch(/^You are the story producer of a premium illustrated true-story documentary series\./);
    expect(s.ai.systems['story.critic']![0]).toMatch(/^You are the senior editor of a premium illustrated true-story documentary series /);
    expect(s.ai.systems['story.select']![0]).toContain('select between 2 and 5 primary units');
    for (const system of Object.values(s.ai.systems).flat()) expect(system).not.toContain('historical documentary series');
    // The fake proposes seven units: cut to the story's five.
    expect(pack.candidates.filter((c) => c.aiSelected)).toHaveLength(5);

    // Six units are too many for this pack; the architecture refuses them by the pack's own rules.
    await selectFirst(projectId, 6);
    const tooMany = await run(s, projectId, 'STORY_ARCHITECTURE');
    expect(tooMany.status).toBe('FAILED');
    expect(tooMany.error).toMatch(/Cannot build the architecture: Select at most 5 story units \(6 selected\)/);
  });

  it("a Say What? project with a longer target of its own is mined for its own minutes; a shorter one, for its format's", async () => {
    const s = setup();
    const longer = await researched(s, true, { targetMinutesMin: 10, targetMinutesMax: 15 });
    expect((await run(s, longer, 'STORY_MINING')).status).toBe('SUCCEEDED');
    expect((await latestPack(longer)).stats).toMatchObject({ limits: STORY_LIMITS, minutes: { min: 10, max: 15 } });
    expect(s.ai.systems['story.select']!.at(-1)).toContain('select between 5 and 10 primary units');
    await db.channel.update({ where: { slug: 'say-what' }, data: { slug: 'say-what-longer' } });
    const shorter = await researched(s, true, { targetMinutesMin: 3, targetMinutesMax: 5 });
    expect((await run(s, shorter, 'STORY_MINING')).status).toBe('SUCCEEDED');
    expect((await latestPack(shorter)).stats).toMatchObject({ limits: { candidates: { fail: 3, min: 7, max: 14 }, selection: { min: 2, max: 5 } }, minutes: { min: 4, max: 7 } });
  });

  it('three units are enough for a Say What? story (fewer than the five a long film needs)', async () => {
    const s = setup();
    const projectId = await researched(s, true);
    // A story of an episode, with what the owner approved (KI-996).
    const approved = { description: 'A bulb costs more than a house.', metadata: json({ researchBrief: ['Be careful: the prices were never paid.'] }) };
    await db.project.update({ where: { id: projectId }, data: { kind: 'EPISODE_STORY', ...approved } });
    expect((await run(s, projectId, 'STORY_MINING')).status).toBe('SUCCEEDED');
    await selectFirst(projectId, 3);
    // Three sequences of 110 seconds: inside the story's 4–7 minutes (the target follows its format).
    s.ai.architectOptions = { secondsPerSequence: 110 };
    const job = await run(s, projectId, 'STORY_ARCHITECTURE');
    expect(job.error ?? '').toBe('');
    expect(job.status).toBe('SUCCEEDED');
    expect(s.ai.systems['story.architect']![0]).toMatch(/^You are the story architect of a premium illustrated true-story documentary series\./);
    expect(s.ai.systems['story.storyEditor']?.[0] ?? '').not.toContain('historical documentary series');

    // The channel forbids fiction devices (KI-972): every step that designs the story is told, last of all; the critic,
    // which scores what was mined, is not.
    for (const task of ['story.mine', 'story.select', 'story.architect', 'story.storyEditor', 'story.review']) {
      expect(s.ai.systems[task]?.length, task).toBeGreaterThan(0);
      for (const system of s.ai.systems[task]!) expect(system.endsWith(`\n\n${NO_FICTION_IN_THE_STORY}`), task).toBe(true);
    }
    expect(s.ai.systems['story.critic']!.join('')).not.toContain("THE CHANNEL'S FICTION POLICY");
    // The critic scores by the channel's style too, as the steps before and after it work by it (KI-996).
    const style = scriptStyleProfile('CURIOSITY_DOCUMENTARY').blocks.story!;
    for (const task of ['story.mine', 'story.critic', 'story.select', 'story.architect']) expect(s.ai.systems[task]![0], task).toContain(style);
    // The fake architect casts "You" all the same: a warning the reviewers and the editor see, and no more than that.
    const v1 = await db.storyArchitecture.findFirstOrThrow({ where: { projectId } });
    expect(v1).toMatchObject({ qualityPassed: true, stats: { promptVersion: `${PROMPT_VERSION}+no-fiction-1` } });
    const check = QualityReport.parse(v1.qualityReport).checks.find((c) => c.id === 'fiction_policy')!;
    expect(check.status).toBe('WARN');
    expect(check.detail).toContain('the cast has the viewer as a character ("You")');
    expect(s.ai.prompts['story.review']![0]).toContain('the cast has the viewer as a character ("You")');

    // Every step that chooses, plans or checks reads what the owner approved.
    for (const task of ['story.mine', 'story.critic', 'story.select', 'story.architect', 'story.storyEditor', 'story.review']) {
      for (const prompt of s.ai.prompts[task]!) expect(prompt, task).toMatch(/# What was approved\n[^\n]*\n- Hook: A bulb costs more than a house\.\n- Be careful: the prices were never paid\./);
    }

    // The planner and both reviewers know what to do with foreign speech (KI-996).
    for (const task of ['story.architect', 'story.storyEditor', 'story.review']) {
      for (const prompt of s.ai.prompts[task]!) expect(prompt, task).toMatch(/said in another language .* never as a RECORDED_QUOTE/);
    }

    // The angles are explored under the same policy.
    await run(s, projectId, 'STORY_ANGLES');
    expect(s.ai.systems['story.angles']![0]!.endsWith(NO_FICTION_IN_THE_STORY)).toBe(true);
  });
});
