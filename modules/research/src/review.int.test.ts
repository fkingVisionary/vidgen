import { pinProjectGuide } from '@docengine/channel';
import { historyEconomicsGuide, type QualityReport, type ResearchDossierContent } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import {
  ALL_MOCK,
  createProviders,
  type ObjectGenerationRequest,
  type ObjectGenerationResult,
  type ProviderSet,
} from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { createResearchStage } from './stage.ts';
import { FAKE_CORPUS_GATE, FakeResearchAI, FakeResearchProvider } from './testing.ts';

/**
 * KI-995: what the fact reviewer answers, through the whole stage (fake providers, SYNTHETIC corpus): a finished
 * research is not thrown away for a missing note or for a question to a person, and a fix changes only its claims.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

type Issue = { severity: string; description: string; claimKeys: string[]; fix: Record<string, unknown> };
const issue = (o: Partial<Issue> & Pick<Issue, 'fix'>): Issue => ({
  severity: 'CRITICAL',
  description: 'Two claims contradict each other',
  claimKeys: [],
  ...o,
});
const fix = (action: string, o: Record<string, unknown> = {}) => ({
  action,
  verdict: null,
  confidence: null,
  rationale: 'the log is the older record',
  ...o,
});

/** An event of the write-up. */
type DatedEvent = ResearchDossierContent['timeline'][number];

/**
 * Answers the review with these issues as is (an older answer has no `appliesTo`); keeps the writing and the review
 * requests. `events`: more events for the write-up's timeline.
 */
class ScriptedReview extends FakeResearchAI {
  readonly written: string[] = [];
  readonly reviewed: string[] = [];
  events: DatedEvent[] = [];

  constructor(readonly issues: Issue[]) {
    super();
  }

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const said = req.messages.map((m) => m.content).join('\n');
    if (req.task === 'research.synthesize') this.written.push(said);
    if (req.task === 'research.review') this.reviewed.push(said);
    const answer = await super.generateObject(req);
    if (req.task === 'research.synthesize' && this.events.length) {
      const o = answer.object as { timeline: DatedEvent[] };
      return { ...answer, object: { ...o, timeline: [...o.timeline, ...this.events] } as T };
    }
    return req.task === 'research.review' ? { ...answer, object: { issues: this.issues } as T } : answer;
  }
}

function setup(issues: Issue[], gate = FAKE_CORPUS_GATE) {
  const ai = new ScriptedReview(issues);
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, research: new FakeResearchProvider() };
  const projects = new ProjectService({ db });
  const stage = createResearchStage({ gate, readConcurrency: 3, searchConcurrency: 3 });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: { ...createMockStageHandlers(), RESEARCH: stage },
    retryBaseDelayMs: 0,
  });
  return { ai, projects, runner };
}

/** Researches a story, in no channel or in one at `level`; `job` is the finished one. */
async function research(s: ReturnType<typeof setup>, level?: 'L0' | 'L1') {
  const p = await s.projects.createProject(tulipInput, 'test');
  let channelId: string | null = null;
  if (level) {
    const slug = `reviewed-${level.toLowerCase()}`;
    channelId = (await db.channel.create({ data: { slug, name: slug, autonomyLevel: level } })).id;
    const { visualStyle, captionStyle, musicTone, pacing, rules } = guide;
    await db.channelStyleGuide.create({
      data: {
        channelId,
        version: 1,
        visualStyle: json(visualStyle),
        captionStyle: json(captionStyle),
        musicTone: json(musicTone),
        pacing: json(pacing),
        rules: json(rules),
        scriptStyle: 'CURIOSITY_DOCUMENTARY',
        profile: json(SAY_WHAT_PROFILE_V1),
      },
    });
    await db.project.update({ where: { id: p.id }, data: { channelId } });
    await pinProjectGuide(db, p.id);
  }
  const { id } = await s.projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
  await s.runner.drain();
  return { projectId: p.id, channelId, job: await db.job.findUniqueOrThrow({ where: { id } }) };
}

async function newest(projectId: string) {
  const d = await db.researchDossier.findFirstOrThrow({
    where: { projectId },
    orderBy: { version: 'desc' },
    include: { claims: true },
  });
  const claim = (key: string) => d.claims.find((c) => c.claimKey === key) ?? null;
  const report = d.qualityReport as unknown as QualityReport;
  return { d, claim, report, content: d.content as unknown as ResearchDossierContent };
}

const LEFT = issue({ description: 'The summary says a sailor was jailed; no claim does', fix: fix('NONE') });

describe('what the fact reviewer answers (KI-995; fake providers)', () => {
  it('a claim it calls disputed is explained with its reason, and the research passes', async () => {
    const disputed = fix('SET_VERDICT', { verdict: 'DISPUTED', appliesTo: ['C006'] });
    const s = setup([issue({ claimKeys: ['C006'], fix: disputed })]);
    const { projectId, job } = await research(s);
    expect(job.status).toBe('SUCCEEDED');
    const { claim } = await newest(projectId);
    expect(claim('C006')).toMatchObject({ verdict: 'DISPUTED', needsVerification: true });
    expect(claim('C006')!.notes).toContain('the log is the older record');
  });

  it('of two claims that contradict each other only the one its fix is for goes', async () => {
    const both = ['C006', 'C010'];
    const remove = setup([issue({ claimKeys: both, fix: fix('REMOVE_CLAIM', { appliesTo: ['C010'] }) })]);
    const named = await newest((await research(remove)).projectId);
    expect([named.claim('C006')?.verdict, named.claim('C010')]).toEqual(['ESTABLISHED', null]);
  });

  it('an answer that does not say which one is meant removes neither: both are to be checked', async () => {
    const old = setup([issue({ claimKeys: ['C006', 'C010'], fix: fix('REMOVE_CLAIM') })]);
    const { projectId, job } = await research(old);
    expect(job.status).toBe('SUCCEEDED');
    const { claim } = await newest(projectId);
    for (const key of ['C006', 'C010']) {
      expect(claim(key)).toMatchObject({ verdict: 'ESTABLISHED', needsVerification: true });
    }
  });

  it.each(['L0', 'L1'] as const)('a critical remark that only marks its claims reaches people: %s', async (level) => {
    const mark = fix('SET_NEEDS_VERIFICATION', { appliesTo: ['C006'] });
    const asked = ['C006 is wrong', 'C006 or C010 is wrong'];
    const s = setup([
      issue({ description: asked[0], claimKeys: ['C006'], fix: mark }),
      issue({ description: asked[1], claimKeys: ['C006', 'C010'], fix: fix('REMOVE_CLAIM') }),
    ]);
    const { projectId, job } = await research(s, level);
    // The research is not thrown away for it at any level; where the owner decides it is a question above Approve.
    expect(job.status).toBe('SUCCEEDED');
    const { claim, report, content } = await newest(projectId);
    const said = { L0: 'For you to decide; marked to be checked: C006', L1: 'Applied: flagged for verification: C006' };
    for (const i of report.coherenceIssues) expect(i.resolution).toContain(said[level]);
    const coherent = report.checks.find((c) => c.id === 'internally_coherent');
    expect(coherent?.status).toBe(level === 'L0' ? 'WARN' : 'PASS');
    // What the later writers read: the open questions, and the reason in the claim's notes.
    expect(content.openQuestions.slice(0, 2).map((q) => q.question)).toEqual(asked);
    expect(claim('C006')!.notes).toContain('Reviewer: the log is the older record');
    expect(claim('C010')!.notes ?? '').not.toContain('Reviewer');
  });

  it('an event that rests on a myth goes, unless the review calls the claim more than that', async () => {
    const event = { date: '1637', event: 'Everyone is ruined', approximate: false, claimKeys: ['C003'] };
    const told = async (issues: Issue[]) => {
      const s = setup(issues);
      s.ai.events = [event];
      const { projectId, job } = await research(s);
      expect(job.status).toBe('SUCCEEDED');
      // The review is shown the claim, and no event of it to remark on.
      expect(s.ai.reviewed[0]).toContain('C003 [');
      expect(s.ai.reviewed[0]).not.toContain(event.event);
      return (await newest(projectId)).content.timeline.map((e) => e.event);
    };
    expect(await told([])).not.toContain(event.event);
    const more = fix('SET_VERDICT', { verdict: 'DISPUTED', appliesTo: ['C003'] });
    expect(await told([issue({ claimKeys: ['C003'], fix: more })])).toContain(event.event);
  });

  it('what it leaves to a person reaches them: the research stops at its review with the question first', async () => {
    const s = setup([LEFT]);
    const { projectId, job } = await research(s);
    expect(job.status).toBe('SUCCEEDED');
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).status).toBe('RESEARCH_REVIEW');
    const { d, report, content } = await newest(projectId);
    expect(d).toMatchObject({ status: 'IN_REVIEW', qualityPassed: true });
    expect(report.checks.find((c) => c.id === 'internally_coherent')).toMatchObject({ status: 'WARN' });
    expect(report.coherenceIssues[0]).toMatchObject({ severity: 'CRITICAL', resolution: 'For you to decide' });
    expect(content.openQuestions[0]!.question).toContain('The summary says a sailor was jailed');
  });

  it('where the Judge decides it still fails; where the owner does, Retry passes it without a new call', async () => {
    const s = setup([LEFT]);
    const { projectId, channelId, job } = await research(s, 'L1');
    expect(job).toMatchObject({ status: 'FAILED', error: expect.stringContaining('1 critical unresolved') });
    const calls = { ...s.ai.calls };
    await db.channel.update({ where: { id: channelId! }, data: { autonomyLevel: 'L0' } });
    const retry = await s.projects.retryJob(job.id, 'test');
    await s.runner.drain();
    expect((await db.job.findUniqueOrThrow({ where: { id: retry.id } })).status).toBe('SUCCEEDED');
    expect((await newest(projectId)).d).toMatchObject({ status: 'IN_REVIEW', qualityPassed: true });
    expect(s.ai.calls).toEqual(calls);
  });

  it('written up again from its pages: only the writing and its review are asked, told what fell short', async () => {
    const s = setup([], { ...FAKE_CORPUS_GATE, minCitedSources: 50 });
    const { job } = await research(s);
    expect(job.status).toBe('FAILED');
    const { synthesis, review, ...pages } = job.checkpoint as Record<string, unknown>;
    expect([synthesis, review].every(Boolean)).toBe(true);
    // As the episode's Director leaves it for its owner's answer (steps/commissioning.ts savedFor).
    const retry = await s.projects.retryJob(job.id, 'test');
    const short = ['it rests on 13 sources, and it needs 50'];
    await db.job.update({ where: { id: retry.id }, data: { checkpoint: json({ ...pages, short }) } });
    const before = { ...s.ai.calls };
    await s.runner.drain();
    const asked = { 'research.synthesize': 2, 'research.review': 2 };
    expect(s.ai.calls).toEqual({ ...before, ...asked });
    expect(s.ai.written[0]).not.toContain('fell short');
    expect(s.ai.written[1]).toContain('An earlier write-up of this evidence fell short: it rests on 13 sources');
    // Its own saved answers do not carry the line on.
    const after = await db.job.findUniqueOrThrow({ where: { id: retry.id } });
    expect(after.checkpoint).not.toHaveProperty('short');
  });
});
