import { historyEconomicsGuide } from '@docengine/core';
import { pinProjectGuide } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { CHECKPOINT_VERSION } from './checkpoint.ts';
import { DEFAULT_RESEARCH_CONFIG } from './config.ts';
import { ECONOMICS_DOMAINS, PREFERRED_DOMAINS } from './domains.ts';
import { PROMPT_VERSION } from './prompts.ts';
import { createResearchStage } from './stage.ts';
import { FAKE_CORPUS_GATE, FakeResearchAI, FakeResearchProvider } from './testing.ts';

/**
 * Research reads the project's channel profile: its focus areas, the kind of
 * film it names, its research lens, and a configuration scaled to the
 * production's minutes, recorded on the dossier. A project in no channel is
 * researched exactly as before.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

function setup() {
  const ai = new FakeResearchAI();
  const research = new FakeResearchProvider();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, research };
  const projects = new ProjectService({ db });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: { ...createMockStageHandlers(), RESEARCH: createResearchStage({ gate: FAKE_CORPUS_GATE, readConcurrency: 3, searchConcurrency: 3 }) },
    retryBaseDelayMs: 0,
  });
  return { ai, research, projects, runner };
}

async function research(s: ReturnType<typeof setup>, channel: { slug: string; name: string; profile: unknown } | null, opts: { before?: (jobId: string) => Promise<void>; own?: { targetMinutesMin: number; targetMinutesMax: number } } = {}) {
  const p = await s.projects.createProject({ ...tulipInput, ...opts.own }, 'test');
  if (channel) {
    const ch = await db.channel.create({ data: { slug: channel.slug, name: channel.name } });
    await db.channelStyleGuide.create({ data: { channelId: ch.id, version: 1, visualStyle: json(guide.visualStyle), captionStyle: json(guide.captionStyle), musicTone: json(guide.musicTone), pacing: json(guide.pacing), rules: json(guide.rules), scriptStyle: 'CURIOSITY_DOCUMENTARY', profile: json(channel.profile) } });
    await db.project.update({ where: { id: p.id }, data: { channelId: ch.id } });
    await pinProjectGuide(db, p.id);
  }
  const job = await s.projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
  await opts.before?.(job.id);
  await s.runner.drain();
  expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('SUCCEEDED');
  return db.researchDossier.findFirstOrThrow({ where: { projectId: p.id }, include: { claims: true } });
}

describe("research and the project's channel", () => {
  it('a project in no channel: the default focus areas, framing, economics sections and preferred domains, the configuration in full', async () => {
    const s = setup();
    const dossier = await research(s, null);
    const stats = dossier.stats as { config: Record<string, unknown> };
    expect(stats.config).toEqual({
      ...DEFAULT_RESEARCH_CONFIG,
      readConcurrency: 3,
      searchConcurrency: 3,
      gate: FAKE_CORPUS_GATE,
      minutes: { min: 8, max: 15 },
      scale: 1,
      framing: { framing: 'historical documentary', lens: 'economic-history' },
    });
    expect(s.ai.systems['research.plan']![0]).toMatch(/^You are the lead researcher for a premium historical documentary studio\./);
    // The topic searches prefer every preferred domain (an open-access lookup prefers none).
    expect(s.research.preferred.filter((d) => d.length).map((d) => d.length)).toEqual(Array(8).fill(PREFERRED_DOMAINS.length));
    const content = dossier.content as { priceEvidence: unknown[]; bubbleAssessment: { summary: string } };
    expect(content.priceEvidence).toHaveLength(1);
    expect(content.bubbleAssessment.summary).toBe('Contested');
    expect(s.ai.readPrompts.length).toBeGreaterThan(0);
  });

  it('a Say What? story: its framing and focus areas, no economics sections or sources, and a lighter configuration recorded on the dossier', async () => {
    const s = setup();
    const dossier = await research(s, { slug: 'say-what', name: 'Say What?', profile: SAY_WHAT_PROFILE_V1 });
    const stats = dossier.stats as { config: Record<string, unknown>; searches: number };
    expect(stats.config).toMatchObject({
      minutes: { min: 4, max: 7 },
      scale: 0.467,
      framing: { framing: 'illustrated true-story documentary', lens: 'general' },
      maxQuestions: 6,
      maxQueriesPerQuestion: 2,
      resultsPerQuery: 5,
      maxSourcesToRetrieve: 21,
      maxOpenAccessLookups: 5,
      maxCostUsd: 18.67,
      // The fake corpus's small gate is never raised by the floors; what is above them comes down.
      gate: { ...FAKE_CORPUS_GATE, minCitedSources: 6, minHighTierSources: 2, minDomains: 4 },
    });
    for (const task of ['research.plan', 'research.triage', 'research.read', 'research.synthesize']) expect(s.ai.systems[task]!.every((x) => !/historical documentary|historian/.test(x))).toBe(true);
    expect(s.ai.systems['research.plan']![0]).toMatch(/^You are the lead researcher for a premium illustrated true-story documentary studio\./);
    expect(s.ai.systems['research.synthesize']![0]).not.toMatch(/priceEvidence|bubbleAssessment/);
    // The plan covers the channel's focus areas.
    expect(s.ai.systems['research.read']![0]).toContain('F3: The turning point: the "say what?" moment and what explains it');
    // Searches prefer no economics source.
    expect(s.research.preferred.length).toBe(stats.searches);
    expect(s.research.preferred.flat().filter((d) => ECONOMICS_DOMAINS.includes(d))).toEqual([]);
    // The dossier keeps its shape; the economics sections are empty.
    const content = dossier.content as { priceEvidence: unknown[]; bubbleAssessment: unknown };
    expect(content.priceEvidence).toEqual([]);
    expect(content.bubbleAssessment).toEqual({ summary: '', argumentsFor: [], argumentsAgainst: [], claimKeys: [] });
    expect(dossier.claims.length).toBeGreaterThan(0);
  });

  it("saved progress is resumed only under the framing it was saved under: one planned as History & Economics starts over", async () => {
    const sayWhat = { slug: 'say-what', name: 'Say What?', profile: SAY_WHAT_PROFILE_V1 };
    // Saved under the channel's own framing: a retry resumes it.
    const resumed = setup();
    resumed.ai.failNextTask = 'research.review';
    const again = await research(resumed, sayWhat);
    expect(again.stats).toMatchObject({ resumedSteps: ['plan', 'candidates', 'selection', 'retrieved', 'synthesis'] });
    expect(resumed.ai.calls['research.plan']).toBe(1);
    // Saved before research read the channel (no framing on it): its plan was made for History & Economics.
    const stale = setup();
    const plan = [{ id: 'Q1', category: 'prices', question: 'What did a bulb cost in February 1637? (planned as History & Economics, test)', rationale: 'test', queries: ['tulip bulb prices 1637'] }];
    const fresh = await research(stale, { ...sayWhat, slug: 'say-what-2' }, { before: (jobId) => db.job.update({ where: { id: jobId }, data: { checkpoint: json({ version: CHECKPOINT_VERSION, promptVersion: PROMPT_VERSION, plan }) } }).then(() => undefined) });
    expect(fresh.stats).toMatchObject({ resumedSteps: [] });
    expect(stale.ai.calls['research.plan']).toBe(1);
  });

  it("a Say What? project with a longer target of its own is researched for its own minutes; a shorter one, for its format's", async () => {
    const longer = await research(setup(), { slug: 'say-what', name: 'Say What?', profile: SAY_WHAT_PROFILE_V1 }, { own: { targetMinutesMin: 10, targetMinutesMax: 15 } });
    expect((longer.stats as { config: Record<string, unknown> }).config).toMatchObject({ minutes: { min: 10, max: 15 }, scale: 1, maxQuestions: DEFAULT_RESEARCH_CONFIG.maxQuestions, maxSourcesToRetrieve: DEFAULT_RESEARCH_CONFIG.maxSourcesToRetrieve });
    const shorter = await research(setup(), { slug: 'say-what-2', name: 'Say What?', profile: SAY_WHAT_PROFILE_V1 }, { own: { targetMinutesMin: 3, targetMinutesMax: 5 } });
    expect((shorter.stats as { config: Record<string, unknown> }).config).toMatchObject({ minutes: { min: 4, max: 7 }, scale: 0.467, maxSourcesToRetrieve: 21 });
  });
});
