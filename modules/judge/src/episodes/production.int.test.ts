import { AnimationService } from '@docengine/animation';
import {
  AnimationRenderJobInput,
  EPISODE_ESCALATED,
  EPISODE_STATUS_CHANGED,
  EPISODE_STORY_REOPENED,
  EpisodeEscalatedData,
  EpisodeStatusChangedData,
  FRAME_STALENESS_CHECKED,
  OWNER_WATCHED,
  ownerHold,
  type EpisodeStatus,
} from '@docengine/core';
import { ConflictError, ProjectService } from '@docengine/pipeline';
import type { Prisma } from '@docengine/database';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { researched, scriptApproved, scriptCommission, seedGate1Approved, storyOf, type CandidateSpec, type Gate1Episode } from '../../../../test/fixtures/episode-director.ts';
import { cancelQueued, frameNarrated, frameRenderSettled, frameScriptWritten, narrated, renderPassed, rendered, scriptedEpisode, voiceProfile, withinCap } from '../../../../test/fixtures/episode-production.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { Autopilot } from '../autopilot.ts';
import { Judge } from '../judge.ts';
import { FakeStudioAI } from '../testing.ts';
import { EPISODE_BUDGET_GRANTED, EpisodeBudgetGrantData, episodeBudget, reopenStory } from './budget.ts';
import { seedCall } from './cost-fixtures.ts';
import { EpisodeDirector } from './director.ts';
import { EPISODE_RUNTIME_CHECKED, EPISODE_SEGMENT_RENDERED } from './production-facts.ts';
import { DIRECTOR_STUCK_AFTER, EPISODE_RENDER_ACCEPTED } from './steps/common.ts';
import { EPISODE_DIRECTOR_WAITING, STALL_LOOKS } from './steps/waiting.ts';

/**
 * NARRATING and PRODUCING on a real database (A5b2). The measured runtime's actions: a story dropped (a new order by
 * code, no Judge), a story tightened (rewound and revised once, measured again), the standby promoted (the order written
 * and judged again). Production: a story's segment marked from its passed render once and its catalogue row written once;
 * a story reopened for a fix marked only from a render made after (rule (a)); the frame's script asked for once per
 * order version; a story's script that moved on since the frame was written checked once (FRAME_STALENESS_CHECKED); the
 * frame render ensured once, held on its failure and asked for again on the owner's word, and asked for again when the
 * frame is narrated again after it; a story replaced in production (the order superseded and never rendered; the stories already rendered keep their renders,
 * rule (b)); ASSEMBLING. A scripted Judge and hand-written facts: nothing is paid. After every advance the episode has
 * committed no more than its cap.
 */

const db = useTestDatabase();
let directors: EpisodeDirector[] = [];

afterEach(async () => {
  for (const d of directors) {
    d.stop();
    await d.settled();
  }
  directors = [];
});

const unused = () => {
  throw new Error('not used by the EPISODE gate');
};

/** The script calls the Director makes, counted, over a real ProjectService. */
function spyScripts(projects: ProjectService) {
  const calls = { frame: [] as number[], revised: [] as { projectId: string; sections: number[]; brief: string }[], rewound: [] as string[] };
  const scripts = {
    generateFrameScript: (...a: Parameters<ProjectService['generateFrameScript']>) => {
      calls.frame.push(a[1].orderVersion);
      return projects.generateFrameScript(...a);
    },
    reviseScript: (...a: Parameters<ProjectService['reviseScript']>) => {
      const input = a[1] as { sections?: number[]; brief?: string };
      calls.revised.push({ projectId: a[0], sections: input.sections ?? [], brief: input.brief ?? '' });
      return projects.reviseScript(...a);
    },
    rewind: (...a: Parameters<ProjectService['rewind']>) => {
      calls.rewound.push(a[0]);
      return projects.rewind(...a);
    },
  };
  return { scripts, calls };
}

function director(ai: FakeStudioAI) {
  const projects = new ProjectService({ db });
  const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } } as never);
  const { scripts, calls } = spyScripts(projects);
  const d = new EpisodeDirector({ db, projects, judge, scripts });
  directors.push(d);
  return { d, calls };
}

/** The pilot's stories (as ordering.int's): three money stories, each of its own century and region, and a fourth to spare. */
const PILOT: CandidateSpec[] = [
  { title: 'The Hanoi Rat Bounty', subject: 'economics', era: '1902', region: 'Vietnam, Hanoi', tone: 'ABSURD', score: 8.4 },
  { title: "Diocletian's Price Edict", subject: 'economics', era: '301 AD', region: 'Roman Empire', tone: 'SCANDAL', score: 8.2 },
  { title: 'The Kipper- und Wipperzeit', subject: 'economics', era: '1620s', region: 'Holy Roman Empire', tone: 'ABSURD', score: 8.0 },
  { title: 'The Tulip Crash', subject: 'economics', era: '17th century', region: 'Dutch Republic', tone: 'SCANDAL', score: 7.6 },
];

const events = (projectId: string, type: string) => db.projectEvent.findMany({ where: { projectId, type }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const episodeRow = (id: string) => db.episode.findUniqueOrThrow({ where: { id } });
const lastChange = async (frameProjectId: string) => EpisodeStatusChangedData.parse((await events(frameProjectId, EPISODE_STATUS_CHANGED)).at(-1)!.data);
const checks = async (frameProjectId: string) =>
  (await events(frameProjectId, EPISODE_RUNTIME_CHECKED)).map((e) => {
    const c = e.data as { stage: string; orderVersion: number; action: string; target: string | null };
    return [c.stage, c.orderVersion, c.action, c.target];
  });
const segmentsOf = (episodeId: string, orderVersion: number, role?: 'STORY') => db.episodeSegment.findMany({ where: { episodeId, orderVersion, ...(role ? { role } : {}) }, orderBy: { position: 'asc' } });
const frameRenders = (frameProjectId: string) => db.job.findMany({ where: { projectId: frameProjectId, type: 'EPISODE_FRAME_RENDER' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

async function advance(d: EpisodeDirector, episodeId: string) {
  const r = await d.advance(episodeId, 'test');
  await withinCap(db, episodeId);
  return r;
}

/** Advances (each within the cap) until the episode is `status`. */
async function until(d: EpisodeDirector, episodeId: string, status: EpisodeStatus, max = 4) {
  for (let i = 0; i < max; i++) {
    const r = await advance(d, episodeId);
    if (r.status === status) return r;
  }
  const e = await episodeRow(episodeId);
  throw new Error(`The episode is ${e.status}${e.holdReason ? ` (held: ${e.holdReason})` : ''}, not ${status}`);
}

/** The pilot scripted, judged and narrated (each story `ms`): PRODUCING, the frame's script asked for. */
async function producing(d: EpisodeDirector, ep: Gate1Episode, profile: string, ms = 300_000): Promise<Record<string, string>> {
  const stories = await scriptedEpisode(db, d, ep);
  await until(d, ep.episodeId, 'NARRATING');
  for (const p of Object.values(stories)) await narrated(db, p, ms, profile);
  await until(d, ep.episodeId, 'PRODUCING');
  return stories;
}

describe('NARRATING: the measured runtime', () => {
  it('drops the weakest story when the measure runs over with one story more: a new order by code, no Judge, then PRODUCING', async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT, episodeCapUsd: 100 });
    // A story more than pitched, as an estimate under the floor leaves it.
    await db.episode.update({ where: { id: ep.episodeId }, data: { storiesTarget: 4 } });
    // 4 × 250 s + 121.5 s = 1121.5 s: in the window, above the standby band (the frame's planned parts since SW-033: a 3–5 s title flash, a 15–25 s intro).
    const stories = await scriptedEpisode(db, d, ep, { sec: { K1: 250, K2: 250, K3: 250, K4: 250 }, scores: { K1: 8.9, K2: 8.7, K3: 8.6, K4: 8.2 } });
    expect(Object.keys(stories)).toEqual(['K1', 'K2', 'K3', 'K4']);
    expect(await until(d, ep.episodeId, 'NARRATING')).toMatchObject({ status: 'NARRATING' });
    const profile = await voiceProfile(db);
    // 4 × 320.8 s + 121.5 s = 1404.7 s: over 21.5 min.
    for (const p of Object.values(stories)) await narrated(db, p, 320_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });

    expect(await lastChange(ep.frameProjectId)).toMatchObject({
      from: 'NARRATING',
      to: 'PRODUCING',
      by: 'director',
      reason: 'The measured runtime is 23.4 min, over the 21.5 min ceiling: the weakest story by commission score is dropped: running order v2 tells the other 3, and the stories are produced now',
    });
    expect(await checks(ep.frameProjectId)).toEqual([
      ['ESTIMATE', 1, 'IN_WINDOW', null],
      ['MEASURED', 1, 'DROP', 'K4'],
    ]);
    const e = await episodeRow(ep.episodeId);
    expect(e).toMatchObject({ orderVersion: 2, storiesTarget: 3, holdReason: null });
    expect(await db.episodeCandidate.findUniqueOrThrow({ where: { episodeId_candidateKey: { episodeId: ep.episodeId, candidateKey: 'K4' } } })).toMatchObject({ status: 'RESERVE' });
    expect((await db.project.findUniqueOrThrow({ where: { id: stories.K4! } })).archivedAt).not.toBeNull();
    expect(await db.commissioningDecision.findMany({ where: { episodeId: ep.episodeId, stage: 'EPISODE', outcome: 'RESERVE' }, select: { projectId: true } })).toEqual([{ projectId: stories.K4 }]);
    // v1 superseded; v2 tells the other three; the Judge was asked once (v1), the drop's order is code's.
    expect((await segmentsOf(ep.episodeId, 1)).every((s) => s.status === 'SUPERSEDED')).toBe(true);
    const v2 = await segmentsOf(ep.episodeId, 2, 'STORY');
    expect(v2.map((s) => s.storyProjectId).sort()).toEqual([stories.K1, stories.K2, stories.K3].sort());
    expect(ai.judgePrompts.EPISODE).toHaveLength(1);
    // PRODUCING asked for the frame's script for the order in force.
    expect(calls.frame).toEqual([2]);
  });

  it("KI-937: a tighten its story's own budget does not cover is held with what it is short of; the owner's go-on grants exactly that, once, and the cut is asked for", async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const stories = await scriptedEpisode(db, d, ep);
    await db.storyArchitecture.updateMany({ where: { projectId: { in: Object.values(stories) } }, data: { engineVersion: 2 } });
    await until(d, ep.episodeId, 'NARRATING');
    const profile = await voiceProfile(db);
    await narrated(db, stories.K1!, 400_000, profile);
    await narrated(db, stories.K2!, 410_000, profile);
    // K2 has spent $15 more of its $16: its cut and the narration made again after it do not fit.
    await db.providerCall.create({ data: { projectId: stories.K2!, kind: 'AI', provider: 'test', operation: 'story.script', isMock: true, status: 'SUCCEEDED', actualCostUsd: 15 } });
    await narrated(db, stories.K3!, 400_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'NARRATING' });
    expect(calls.rewound).toEqual([]);
    expect(calls.revised).toEqual([]);
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'budget', code: 'budget', key: expect.stringMatching(/^story-grant:tighten:runtime:MEASURED:v1:[^:]+:K2:16$/) });
    const grantUsd = held.numbers!.grantUsd!;
    expect(grantUsd).toBeGreaterThan(0);
    expect(held.choices).toEqual([{ action: 'CONTINUE', label: `Grant the story $${grantUsd.toFixed(2)} and cut it` }]);
    // To the cent: the story's spend and the estimate, less its cap.
    const short = held.numbers!.spentUsd! + held.numbers!.estimateUsd! - held.numbers!.capUsd!;
    expect(grantUsd).toBeGreaterThanOrEqual(short - 1e-9);
    expect(grantUsd).toBeLessThan(short + 0.01);
    expect(await events(ep.frameProjectId, EPISODE_BUDGET_GRANTED)).toEqual([]);

    // The owner's "go on" is the grant: exactly what the choice named, booked once with the hold's key, and the cut is
    // asked for, once (a second look grants nothing more and asks for nothing more).
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING' });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    await advance(d, ep.episodeId);
    const grants = await events(ep.frameProjectId, EPISODE_BUDGET_GRANTED);
    expect(grants).toHaveLength(1);
    expect(grants[0]!.data).toMatchObject({ projectId: stories.K2, usd: grantUsd, holdKey: held.key });
    expect(calls.rewound).toEqual([stories.K2]);
    expect(calls.revised).toHaveLength(1);
    expect(calls.revised[0]).toMatchObject({ projectId: stories.K2 });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
  });

  it('tightens the longest story when the measure runs over at the pitched count: rewound and revised once, measured again, then PRODUCING', async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const stories = await scriptedEpisode(db, d, ep);
    // A revision is written from a story engine 2 architecture.
    await db.storyArchitecture.updateMany({ where: { projectId: { in: Object.values(stories) } }, data: { engineVersion: 2 } });
    await until(d, ep.episodeId, 'NARRATING');
    const profile = await voiceProfile(db);
    // 400.8 + 410.8 + 400.8 + 111.5 = 1323.9 s: 33.9 s over; K2 (the longest) is cut to 410 − 33.9 → 376 s (its share less the fades, less the excess).
    await narrated(db, stories.K1!, 400_000, profile);
    await narrated(db, stories.K2!, 410_000, profile);
    await narrated(db, stories.K3!, 400_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING', waiting: '2 of 3 stories are narrated (K2 is not yet)' });
    expect(await checks(ep.frameProjectId)).toEqual([
      ['ESTIMATE', 1, 'IN_WINDOW', null],
      ['MEASURED', 1, 'TIGHTEN', 'K2'],
    ]);
    const tighten = (await events(ep.frameProjectId, EPISODE_RUNTIME_CHECKED)).at(-1)!.data as { tighten: { projectId: string; scriptVersion: number; sec: number } };
    expect(tighten.tighten).toMatchObject({ projectId: stories.K2, scriptVersion: 1, sec: 376 });
    expect(calls.rewound).toEqual([stories.K2]);
    expect(calls.revised).toEqual([{ projectId: stories.K2, sections: [], brief: expect.stringMatching(/^Cut this script to 376 seconds or less: .* Do not go below 240 seconds\.$/) }]);
    expect((await db.project.findUniqueOrThrow({ where: { id: stories.K2! } })).status).toBe('SCRIPT_DRAFT');
    // The script stage is told the length as a number too, not only in the brief's words (KI-972).
    expect((await db.job.findFirstOrThrow({ where: { projectId: stories.K2!, type: 'SCRIPT', status: 'QUEUED' } })).input).toMatchObject({ revise: { baseVersion: 1, sections: [], maxSec: 376 } });
    expect(await db.job.count({ where: { projectId: stories.K2!, type: 'SCRIPT', status: 'QUEUED' } })).toBe(1);
    // Asked once: a second look waits for the revision.
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING', waiting: '2 of 3 stories are narrated (K2 is not yet)' });
    expect(calls.revised).toHaveLength(1);

    // The revision lands (approved at 370 s) and is narrated: 400.8 + 370.8 + 400.8 + 111.5 = 1283.9 s, inside.
    await db.job.updateMany({ where: { projectId: stories.K2!, type: 'SCRIPT', status: 'QUEUED' }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    const v1 = await db.script.findFirstOrThrow({ where: { projectId: stories.K2!, version: 1 } });
    await db.script.update({ where: { id: v1.id }, data: { status: 'SUPERSEDED' } });
    await db.script.create({ data: { projectId: stories.K2!, storyId: v1.storyId, version: 2, status: 'APPROVED', title: 'A story, tightened (test)', estimatedDurationSec: 370, qualityPassed: true } });
    await db.project.update({ where: { id: stories.K2! }, data: { status: 'SCRIPT_APPROVED', statusChangedAt: new Date() } });
    await narrated(db, stories.K2!, 370_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(await lastChange(ep.frameProjectId)).toMatchObject({ from: 'NARRATING', to: 'PRODUCING', reason: "The measured runtime is 21.4 min, inside the episode's 15 min–21.5 min: the stories are storyboarded and rendered now, and the frame is written for running order v1" });
    expect(await checks(ep.frameProjectId)).toEqual([
      ['ESTIMATE', 1, 'IN_WINDOW', null],
      ['MEASURED', 1, 'TIGHTEN', 'K2'],
      ['MEASURED', 1, 'IN_WINDOW', null],
    ]);
    expect(calls.revised).toHaveLength(1);
    expect(ai.judgePrompts.EPISODE).toHaveLength(1);
  });

  it('promotes the standby when the measure runs under the floor: the order written and judged again with it, then narrated and PRODUCING', async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT, episodeCapUsd: 100 });
    // 3 × 270 s + 111.5 s = 921.5 s: inside the standby band (to 997.5 s): K4 is commissioned as the standby.
    const stories = await scriptedEpisode(db, d, ep, { sec: { K1: 270, K2: 270, K3: 270 } });
    await until(d, ep.episodeId, 'NARRATING');
    const k4 = await db.episodeCandidate.findUniqueOrThrow({ where: { episodeId_candidateKey: { episodeId: ep.episodeId, candidateKey: 'K4' } } });
    expect(k4).toMatchObject({ status: 'STANDBY' });
    const profile = await voiceProfile(db);
    // 3 × 240.8 s + 111.5 s = 833.9 s: under 15 min.
    for (const p of Object.values(stories)) await narrated(db, p, 240_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ORDERING' });
    expect((await events(ep.frameProjectId, EPISODE_STATUS_CHANGED)).map((x) => EpisodeStatusChangedData.parse(x.data)).find((c) => c.from === 'NARRATING')).toMatchObject({
      to: 'ORDERING',
      reason: 'The measured runtime is 13.9 min, under the 15.0 min floor: standby K4 joins the episode, and the running order is written and judged again',
    });
    expect(await episodeRow(ep.episodeId)).toMatchObject({ storiesTarget: 4, orderVersion: 1 });
    expect(await db.episodeCandidate.findUniqueOrThrow({ where: { id: k4.id } })).toMatchObject({ status: 'RESEARCHING' });

    // K4's research and script: the order is written again with it (v2) and judged, and it is narrated.
    await researched(db, k4.projectId!);
    await scriptCommission(db, k4.projectId!, 'ACCEPTED');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ORDERING', waiting: '3 of 4 scripts are approved' });
    await scriptApproved(db, k4.projectId!, { estimatedSec: 270 });
    await cancelQueued(db, ep.episodeId);
    expect(await until(d, ep.episodeId, 'NARRATING')).toMatchObject({ waiting: '3 of 4 stories are narrated (K4 is not yet)' });
    expect((await episodeRow(ep.episodeId)).orderVersion).toBe(2);
    expect(await segmentsOf(ep.episodeId, 2, 'STORY')).toHaveLength(4);
    expect(ai.judgePrompts.EPISODE).toHaveLength(2);
    await narrated(db, k4.projectId!, 240_000, profile);
    // 4 × 240.8 s + 121.5 s = 1084.7 s: inside.
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(await checks(ep.frameProjectId)).toEqual([
      ['ESTIMATE', 1, 'STANDBY', null],
      ['MEASURED', 1, 'PROMOTE_STANDBY', 'K4'],
      ['ESTIMATE', 2, 'IN_WINDOW', null],
      ['MEASURED', 2, 'IN_WINDOW', null],
    ]);
  });
});

describe('PRODUCING', () => {
  it('marks segments and writes the catalogue once, asks for the frame script once, ensures the frame render once, holds on its failure, renders again on CONTINUE, then ASSEMBLING', async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const stories = await scriptedEpisode(db, d, ep);
    await until(d, ep.episodeId, 'NARRATING');
    const profile = await voiceProfile(db);
    await narrated(db, stories.K1!, 300_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING', waiting: '1 of 3 stories are narrated (K2, K3 are not yet)' });
    await narrated(db, stories.K2!, 300_000, profile);
    await narrated(db, stories.K3!, 300_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(await lastChange(ep.frameProjectId)).toMatchObject({ from: 'NARRATING', to: 'PRODUCING', reason: "The measured runtime is 16.9 min, inside the episode's 15 min–21.5 min: the stories are storyboarded and rendered now, and the frame is written for running order v1" });
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: "0 of 3 stories are rendered (S1, S2, S3 are not yet); the frame's script for running order v1 is being written" });
    expect(calls.frame).toEqual([1]);
    expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' } })).toBe(1);

    // Two stories' renders pass the Judge: their segments are marked and catalogued, once.
    const [s1, s2, s3] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const r1 = await renderPassed(db, s1!.storyProjectId!, { durationMs: 301_000 });
    const r2 = await renderPassed(db, s2!.storyProjectId!, { durationMs: 302_000 });
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: "2 of 3 stories are rendered (S3 is not yet); the frame's script for running order v1 is being written" });
    const marked = await segmentsOf(ep.episodeId, 1, 'STORY');
    expect(marked[0]).toMatchObject({ status: 'RENDERED', animationRenderId: r1.renderId, assetId: r1.assetId, durationMs: 301_000, narrationOffsetMs: 400, inputHash: `render:${r1.renderId}` });
    expect(marked[1]).toMatchObject({ status: 'RENDERED', animationRenderId: r2.renderId, durationMs: 302_000 });
    expect(marked[2]).toMatchObject({ status: 'PLANNED' });
    const rows = await db.catalogueStory.findMany({ where: { originalEpisodeId: ep.episodeId }, orderBy: { durationMs: 'asc' } });
    expect(rows.map((r) => [r.projectId, r.animationRenderId, r.durationMs, r.qaStatus])).toEqual([
      [s1!.storyProjectId, r1.renderId, 301_000, 'RENDER_PASSED'],
      [s2!.storyProjectId, r2.renderId, 302_000, 'RENDER_PASSED'],
    ]);
    expect(rows[0]).toMatchObject({ channelId: ep.channelId, commissionScore: 8.6, rights: { screen: expect.any(Object), render: expect.objectContaining({ variant: 'EPISODE_MEMBER' }) } });
    await advance(d, ep.episodeId);
    expect(await events(ep.frameProjectId, EPISODE_SEGMENT_RENDERED)).toHaveLength(2);
    expect(await db.catalogueStory.count({ where: { originalEpisodeId: ep.episodeId } })).toBe(2);

    // The last story, and the frame narrated: the FRAME check, then the frame render, ensured once.
    await renderPassed(db, s3!.storyProjectId!);
    await frameNarrated(db, ep.episodeId, 1, profile);
    const parts = (await segmentsOf(ep.episodeId, 1)).filter((s) => s.role !== 'STORY').length;
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: `the frame's ${parts} parts are rendering (0 done)` });
    expect((await checks(ep.frameProjectId)).at(-1)).toEqual(['FRAME', 1, 'IN_WINDOW', null]);
    expect((await frameRenders(ep.frameProjectId)).map((j) => [j.status, j.input])).toEqual([['QUEUED', { episodeId: ep.episodeId, orderVersion: 1 }]]);
    await advance(d, ep.episodeId);
    expect(await frameRenders(ep.frameProjectId)).toHaveLength(1);
    expect(await db.catalogueStory.count({ where: { originalEpisodeId: ep.episodeId } })).toBe(3);

    // The frame render fails: the episode is held (job-failed), then rendered again on the owner's word.
    const failed = await frameRenderSettled(db, ep.episodeId, 1, 'FAILED');
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'job-failed', code: 'job-failed', key: `frame-render-failed:${failed}`, choices: [{ action: 'CONTINUE', label: 'Render it again (up to $0.50)' }] });
    expect((await episodeRow(ep.episodeId)).holdReason).toBe('job-failed: The frame render of running order v1 failed: The renderer stopped (test)');
    await advance(d, ep.episodeId);
    expect(await frameRenders(ep.frameProjectId)).toHaveLength(1);
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect((await frameRenders(ep.frameProjectId)).map((j) => j.status)).toEqual(['FAILED', 'QUEUED']);

    await frameRenderSettled(db, ep.episodeId, 1, 'SUCCEEDED');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ASSEMBLING' });
    expect(await lastChange(ep.frameProjectId)).toMatchObject({ from: 'PRODUCING', to: 'ASSEMBLING', by: 'director', reason: `Every part of running order v1 is rendered (3 stories and ${parts} frame parts): the episode is assembled into its master now` });
    expect(calls.frame).toEqual([1]);
    expect(await events(ep.frameProjectId, EPISODE_SEGMENT_RENDERED)).toHaveLength(3);
  });

  it("records a story's script that moved on since the frame was written (once), and renders the frame again when it is narrated again after its render", async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    await producing(d, ep, profile);
    const [s1, s2, s3] = await segmentsOf(ep.episodeId, 1, 'STORY');
    await renderPassed(db, s2!.storyProjectId!);
    await renderPassed(db, s3!.storyProjectId!);
    await frameNarrated(db, ep.episodeId, 1, profile);

    // S1's script moves on (v2, narrated) after the frame was written for its v1: checked once; nothing of it changed
    // in what the frame bridges or cites, so nothing is revised.
    const story = s1!.storyProjectId!;
    const old = await db.script.findFirstOrThrow({ where: { projectId: story, version: 1 } });
    await db.script.update({ where: { id: old.id }, data: { status: 'SUPERSEDED' } });
    await db.script.create({ data: { projectId: story, storyId: old.storyId, version: 2, status: 'APPROVED', title: 'A story, revised (test)', estimatedDurationSec: 300, qualityPassed: true } });
    await narrated(db, story, 300_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: '2 of 3 stories are rendered (S1 is not yet)' });
    const stale = await events(ep.frameProjectId, FRAME_STALENESS_CHECKED);
    expect(stale.map((e) => e.data)).toEqual([expect.objectContaining({ orderVersion: 1, segmentKey: 'S1', projectId: story, fromVersion: 1, toVersion: 2, stale: false, reasons: [] })]);
    expect(stale[0]!.message).toMatch(/^S1 \(K\d\) script v1 → v2: the frame is not affected$/);
    expect(calls.revised).toEqual([]);

    // S1 rendered: the frame render.
    await renderPassed(db, story);
    await advance(d, ep.episodeId);
    expect(await frameRenders(ep.frameProjectId)).toHaveLength(1);
    await frameRenderSettled(db, ep.episodeId, 1, 'SUCCEEDED');

    // The frame is narrated again after its render (a revision landed): its render is asked for again, not assembled.
    await frameNarrated(db, ep.episodeId, 1, profile, 165_000);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: "the frame's parts whose narration changed are rendering again" });
    expect((await frameRenders(ep.frameProjectId)).map((j) => j.status)).toEqual(['SUCCEEDED', 'QUEUED']);
    await frameRenderSettled(db, ep.episodeId, 1, 'SUCCEEDED');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ASSEMBLING' });
    expect(await events(ep.frameProjectId, FRAME_STALENESS_CHECKED)).toHaveLength(1);
    expect(calls.frame).toEqual([1]);
  });

  it('marks a story reopened for a fix only from a render made after its reopening (rule (a)), and points its catalogue row at it', async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await producing(d, ep, await voiceProfile(db));
    const [s1] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const story = s1!.storyProjectId!;
    const first = await renderPassed(db, story, { durationMs: 301_000 });
    await advance(d, ep.episodeId);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'RENDERED', animationRenderId: first.renderId });

    // The Director reopens it for a fix: its earlier render, still the newest passed one, does not mark it again.
    await db.$transaction((tx) => reopenStory(tx, { episodeId: ep.episodeId, projectId: story, grantUsd: 0, reason: 'The map shows the wrong river (test)', by: 'director' }));
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: "0 of 3 stories are rendered (S1, S2, S3 are not yet); the frame's script for running order v1 is being written" });
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'PLANNED' });

    // Rendered again and passed: marked from the new render, its catalogue row moved to it (one row).
    const again = await renderPassed(db, story, { durationMs: 305_000 });
    await advance(d, ep.episodeId);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'RENDERED', animationRenderId: again.renderId, durationMs: 305_000 });
    expect(await db.catalogueStory.findMany({ where: { projectId: story }, select: { animationRenderId: true, durationMs: true, qaStatus: true } })).toEqual([{ animationRenderId: again.renderId, durationMs: 305_000, qaStatus: 'RENDER_PASSED' }]);
    expect((await events(ep.frameProjectId, EPISODE_SEGMENT_RENDERED)).map((e) => (e.data as { renderId: string }).renderId)).toEqual([first.renderId, again.renderId]);
  });

  it('never renders a superseded order: a story replaced in production sends the order back, and the stories already rendered keep their renders (rule (b))', async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT, episodeCapUsd: 100 });
    const profile = await voiceProfile(db);
    const stories = await producing(d, ep, profile);
    // Every story rendered and marked, then the frame narrated for v1: the frame render is next.
    for (const s of await segmentsOf(ep.episodeId, 1, 'STORY')) await renderPassed(db, s.storyProjectId!);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: "all 3 stories are rendered; the frame's script for running order v1 is being written" });
    const v1 = await segmentsOf(ep.episodeId, 1, 'STORY');
    expect(v1.every((s) => s.status === 'RENDERED')).toBe(true);
    await frameNarrated(db, ep.episodeId, 1, profile);

    // Before the Director looks again, K3 is out of the episode.
    await replace(ep, 'K3');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ORDERING' });
    expect((await events(ep.frameProjectId, EPISODE_STATUS_CHANGED)).map((x) => EpisodeStatusChangedData.parse(x.data)).find((c) => c.from === 'PRODUCING')).toMatchObject({
      to: 'ORDERING',
      reason: '2 of the 3 stories are in the episode: a story is found for the open slot, and the running order is written and judged again (the stories already rendered keep their renders)',
    });
    expect(await frameRenders(ep.frameProjectId)).toEqual([]);

    // The replacement (K4, next by rank) is commissioned from ORDERING, researched, accepted and scripted.
    const k4 = await storyOf(db, ep.episodeId, 'K4');
    await researched(db, k4);
    await scriptCommission(db, k4, 'ACCEPTED');
    await advance(d, ep.episodeId);
    await scriptApproved(db, k4);
    await cancelQueued(db, ep.episodeId);
    expect(await until(d, ep.episodeId, 'NARRATING')).toMatchObject({ waiting: '2 of 3 stories are narrated (K4 is not yet)' });

    // v2 written whole, v1 superseded; K1 and K2 carried over RENDERED with their renders (rule (b)).
    expect((await episodeRow(ep.episodeId)).orderVersion).toBe(2);
    expect((await segmentsOf(ep.episodeId, 1)).every((s) => s.status === 'SUPERSEDED')).toBe(true);
    const v2 = await segmentsOf(ep.episodeId, 2, 'STORY');
    for (const key of ['K1', 'K2']) {
      const was = v1.find((s) => s.storyProjectId === stories[key])!;
      expect(v2.find((s) => s.storyProjectId === stories[key])).toMatchObject({ status: 'RENDERED', animationRenderId: was.animationRenderId, assetId: was.assetId, durationMs: was.durationMs });
    }
    expect(v2.find((s) => s.storyProjectId === k4)).toMatchObject({ status: 'PLANNED', animationRenderId: null });

    // K4 narrated, rendered; the frame written again for v2 and narrated: the frame render is asked for v2 only.
    await narrated(db, k4, 300_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(calls.frame).toEqual([1, 2]);
    await renderPassed(db, k4);
    await frameNarrated(db, ep.episodeId, 2, profile);
    await advance(d, ep.episodeId);
    expect((await frameRenders(ep.frameProjectId)).map((j) => j.input)).toEqual([{ episodeId: ep.episodeId, orderVersion: 2 }]);
    await frameRenderSettled(db, ep.episodeId, 2, 'SUCCEEDED');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ASSEMBLING' });
    expect((await frameRenders(ep.frameProjectId)).map((j) => (j.input as { orderVersion: number }).orderVersion)).toEqual([2]);
    // Only K4's segment was marked in v2: the others came over with their renders.
    expect((await events(ep.frameProjectId, EPISODE_SEGMENT_RENDERED)).map((e) => (e.data as { orderVersion: number; projectId: string }).orderVersion)).toEqual([1, 1, 1, 2]);
  });
});

/**
 * `key` is out of the episode in production, as a REPLACE left it: its candidate REJECTED, its project archived. Written
 * here, because a story already made is not replaced from a hold any more (KI-968); what the Director does with an
 * episode that lost one stays as it was, and is what these tests are about.
 */
async function replace(ep: Gate1Episode, key: string): Promise<void> {
  const c = await db.episodeCandidate.update({ where: { episodeId_candidateKey: { episodeId: ep.episodeId, candidateKey: key } }, data: { status: 'REJECTED' } });
  await db.project.update({ where: { id: c.projectId! }, data: { archivedAt: new Date() } });
}

/** The replacement K4 commissioned from ORDERING, researched, accepted and scripted (`sec`), on a story engine 2 architecture. */
async function replacement(d: EpisodeDirector, ep: Gate1Episode, sec = 330): Promise<string> {
  const k4 = await storyOf(db, ep.episodeId, 'K4');
  await researched(db, k4);
  await scriptCommission(db, k4, 'ACCEPTED');
  await advance(d, ep.episodeId);
  await scriptApproved(db, k4, { estimatedSec: sec });
  await db.storyArchitecture.updateMany({ where: { projectId: k4 }, data: { engineVersion: 2 } });
  await cancelQueued(db, ep.episodeId);
  return k4;
}

/** A story's revision landed (approved at `sec`, its SCRIPT job done): the project at SCRIPT_APPROVED on script v2. */
async function revisionLanded(projectId: string, sec: number): Promise<void> {
  await db.job.updateMany({ where: { projectId, type: 'SCRIPT', status: 'QUEUED' }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
  const v1 = await db.script.findFirstOrThrow({ where: { projectId, version: 1 } });
  await db.script.update({ where: { id: v1.id }, data: { status: 'SUPERSEDED' } });
  await db.script.create({ data: { projectId, storyId: v1.storyId, version: 2, status: 'APPROVED', title: 'A story, tightened (test)', estimatedDurationSec: sec, qualityPassed: true } });
  await db.project.update({ where: { id: projectId }, data: { status: 'SCRIPT_APPROVED', statusChangedAt: new Date() } });
}

describe('Never a tighten on a story storyboarded or rendered (the A5b2 review)', () => {
  it('S1: a replacement in PRODUCING, then the measure runs over: the rendered stories keep their renders, the replacement is cut, and once it is cut the owner is asked', async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT, episodeCapUsd: 100 });
    const profile = await voiceProfile(db);
    const stories = await scriptedEpisode(db, d, ep);
    await db.storyArchitecture.updateMany({ where: { projectId: { in: Object.values(stories) } }, data: { engineVersion: 2 } });
    await until(d, ep.episodeId, 'NARRATING');
    // 480.8 + 300.8 + 300.8 + 111.5 = 1193.9 s: inside.
    await narrated(db, stories.K1!, 480_000, profile);
    await narrated(db, stories.K2!, 300_000, profile);
    await narrated(db, stories.K3!, 300_000, profile);
    await until(d, ep.episodeId, 'PRODUCING');
    for (const s of await segmentsOf(ep.episodeId, 1, 'STORY')) await renderPassed(db, s.storyProjectId!);
    await advance(d, ep.episodeId);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY')).every((s) => s.status === 'RENDERED')).toBe(true);

    await replace(ep, 'K3');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ORDERING' });
    const k4 = await replacement(d, ep);
    await until(d, ep.episodeId, 'NARRATING');
    // K4 narrated long: 480.8 + 300.8 + 400.8 + 111.5 = 1293.9 s, over 21.5 min at the pitched count. K1 is the
    // longest but rendered: K4, the longest story that may be cut, is tightened (to 400 − 3.9 → 396 s).
    await narrated(db, k4, 400_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING', waiting: '2 of 3 stories are narrated (K4 is not yet)' });
    expect((await checks(ep.frameProjectId)).slice(-1)).toEqual([['MEASURED', 2, 'TIGHTEN', 'K4']]);
    expect(calls.rewound).toEqual([k4]);
    expect(calls.revised.map((r) => [r.projectId, r.brief.match(/^Cut this script to (\d+) seconds/)?.[1]])).toEqual([[k4, '396']]);
    expect((await db.project.findUniqueOrThrow({ where: { id: stories.K1! } })).status).toBe('STORYBOARD_APPROVED');
    expect(await db.job.count({ where: { projectId: stories.K1!, type: 'SCRIPT', status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);
    expect((await segmentsOf(ep.episodeId, 2, 'STORY')).find((s) => s.storyProjectId === stories.K1)).toMatchObject({ status: 'RENDERED' });
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toEqual([]);

    // The cut lands long (410 s) and is narrated: 480.8 + 300.8 + 410.8 + 111.5 = 1303.9 s, still over. K1 and K2 are
    // rendered, K4 was chosen for a cut once in v2: no story may be cut, and the owner is asked.
    await revisionLanded(k4, 410);
    await narrated(db, k4, 410_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'NARRATING' });
    expect((await checks(ep.frameProjectId)).slice(-1)).toEqual([['MEASURED', 2, 'ESCALATE', null]]);
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'runtime', code: 'runtime-window', choices: [{ action: 'PROCEED', label: 'Go on at 21.7 min' }, { action: 'CONTINUE', label: 'I changed a story: measure again' }] });
    expect(held.message).toBe(
      "The stories' narration measures 21.7 min with the frame's planned parts, over the episode's 15 min–21.5 min, and the Director cannot cut more on its own (K1, K2 are storyboarded or rendered already, so their scripts are not cut; K4 was chosen for a cut once in running order v2 already)",
    );
    await ep.episodes.resume(ep.episodeId, { action: 'PROCEED' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(calls.rewound).toEqual([k4]);
    expect(calls.revised).toHaveLength(1);

    // KI-979: the presenter's narration comes out 48.5 s longer than planned (1352.4 s): the same question, answered
    // already for this running order. The check is recorded with its real numbers and why, and nobody is asked again.
    await frameNarrated(db, ep.episodeId, 2, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'PRODUCING' });
    expect((await checks(ep.frameProjectId)).slice(-1)).toEqual([['FRAME', 2, 'ESCALATE', null]]);
    const carried = (await events(ep.frameProjectId, EPISODE_RUNTIME_CHECKED)).at(-1)!;
    expect(carried.message).toBe('Runtime check (frame, order v2): 22.5 min against 15.0 min–21.5 min: ESCALATE. the owner already went on at 21.7 min');
    expect(carried.data).toMatchObject({ totalSec: 1352.4 });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);
  });

  it('S5: a replacement in PRODUCING, then the estimate runs over at ORDERING: the replacement is tightened from its approved script, never the rendered story', async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT, episodeCapUsd: 100 });
    const profile = await voiceProfile(db);
    // 500 + 300 + 300 + 111.5 = 1211.5 s: inside.
    const stories = await scriptedEpisode(db, d, ep, { sec: { K1: 500, K2: 300, K3: 300 } });
    await until(d, ep.episodeId, 'NARRATING');
    for (const p of Object.values(stories)) await narrated(db, p, 300_000, profile);
    await until(d, ep.episodeId, 'PRODUCING');
    for (const s of await segmentsOf(ep.episodeId, 1, 'STORY')) await renderPassed(db, s.storyProjectId!);
    await advance(d, ep.episodeId);
    await replace(ep, 'K3');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ORDERING' });
    // K4 estimated at 400 s: 500 + 300 + 400 + 111.5 = 1311.5 s, over. K1 (the longest) is rendered: K4 is cut.
    const k4 = await replacement(d, ep, 400);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ORDERING', waiting: '2 of 3 scripts are approved' });
    expect((await checks(ep.frameProjectId)).slice(-1)).toEqual([['ESTIMATE', 2, 'TIGHTEN', 'K4']]);
    expect(calls.rewound).toEqual([]);
    expect(calls.revised.map((r) => r.projectId)).toEqual([k4]);
    expect((await db.project.findUniqueOrThrow({ where: { id: stories.K1! } })).status).toBe('STORYBOARD_APPROVED');
  });

  it("S6: a story rendered but not yet marked when a replacement sends the order back is not cut, and is marked from its render once it is the story's narration", async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT, episodeCapUsd: 100 });
    const profile = await voiceProfile(db);
    const stories = await scriptedEpisode(db, d, ep);
    await db.storyArchitecture.updateMany({ where: { projectId: { in: Object.values(stories) } }, data: { engineVersion: 2 } });
    await until(d, ep.episodeId, 'NARRATING');
    await narrated(db, stories.K1!, 480_000, profile);
    await narrated(db, stories.K2!, 300_000, profile);
    await narrated(db, stories.K3!, 300_000, profile);
    await until(d, ep.episodeId, 'PRODUCING');
    // K1's render passes before the Director looks; K3 is replaced in the same moment.
    const k1Render = await renderPassed(db, stories.K1!, { durationMs: 481_000 });
    await replace(ep, 'K3');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ORDERING' });
    const k4 = await replacement(d, ep);
    await until(d, ep.episodeId, 'NARRATING');
    expect((await segmentsOf(ep.episodeId, 2, 'STORY')).find((s) => s.storyProjectId === stories.K1)).toMatchObject({ status: 'PLANNED' });
    // Over (1293.9 s): K1 is storyboarded (its segment not marked yet): K4 is cut, not K1.
    await narrated(db, k4, 400_000, profile);
    await advance(d, ep.episodeId);
    expect((await checks(ep.frameProjectId)).slice(-1)).toEqual([['MEASURED', 2, 'TIGHTEN', 'K4']]);
    expect(calls.rewound).toEqual([k4]);
    expect((await db.project.findUniqueOrThrow({ where: { id: stories.K1! } })).status).toBe('STORYBOARD_APPROVED');
    // K4's cut lands (340 s) and is narrated: 480.8 + 300.8 + 340.8 + 111.5 = 1233.9 s, inside: PRODUCING marks K1
    // from its render, which was made from K1's narration as it stands.
    await revisionLanded(k4, 340);
    await narrated(db, k4, 340_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect((await segmentsOf(ep.episodeId, 2, 'STORY')).find((s) => s.storyProjectId === stories.K1)).toMatchObject({ status: 'RENDERED', animationRenderId: k1Render.renderId, durationMs: 481_000 });
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toEqual([]);
  });

  it("marks a story's segment only from a render of its current approved narration: a story narrated again after its render waits for its new render", async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    await producing(d, ep, profile);
    const [s1] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const story = s1!.storyProjectId!;
    // Rendered from its narration, then narrated again (a voice fix on its own project) before the Director looks.
    const old = await renderPassed(db, story);
    await narrated(db, story, 290_000, profile);
    await advance(d, ep.episodeId);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'PLANNED', animationRenderId: null });
    expect(await db.catalogueStory.count({ where: { projectId: story } })).toBe(0);
    // Rendered again from the new narration: marked from that render.
    const again = await renderPassed(db, story, { durationMs: 291_000 });
    await advance(d, ep.episodeId);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'RENDERED', animationRenderId: again.renderId, durationMs: 291_000 });
    expect(again.renderId).not.toBe(old.renderId);
  });

  it('a rendered story rewound by hand: the owner goes on, and NARRATING measures it by its render (no wait for a narration that never comes)', async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT, episodeCapUsd: 100 });
    const profile = await voiceProfile(db);
    const stories = await producing(d, ep, profile);
    for (const s of await segmentsOf(ep.episodeId, 1, 'STORY')) await renderPassed(db, s.storyProjectId!);
    await advance(d, ep.episodeId);
    await replace(ep, 'K3');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ORDERING' });
    const k4 = await replacement(d, ep);
    await until(d, ep.episodeId, 'NARRATING');
    // K1, rendered and carried into v2, is rewound by hand on its own project: the owner is told, and goes on.
    await db.project.update({ where: { id: stories.K1! }, data: { status: 'SCRIPT_DRAFT', statusChangedAt: new Date() } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'NARRATING' });
    expect(EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data)).toMatchObject({ kind: 'order', code: 'hold', key: expect.stringMatching(/^story-rewound:/) });
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    await narrated(db, k4, 300_000, profile);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect((await checks(ep.frameProjectId)).slice(-1)).toEqual([['MEASURED', 2, 'IN_WINDOW', null]]);
    const measured = (await events(ep.frameProjectId, EPISODE_RUNTIME_CHECKED)).at(-1)!.data as { key: string; stories: { key: string; sec: number }[] };
    expect(measured.stories.find((s) => s.key === 'K1')).toEqual({ key: 'K1', sec: 300.8 });
    expect(calls.rewound).toEqual([]);
  });
});

describe('A refused tighten is a refusal (KI-286)', () => {
  it('S2: refused before anything moves (no story engine 2 architecture): nothing rewound or narrated again, counted on each sweep, and held for the owner after the usual number', async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const stories = await scriptedEpisode(db, d, ep);
    await until(d, ep.episodeId, 'NARRATING');
    const profile = await voiceProfile(db);
    await narrated(db, stories.K1!, 400_000, profile);
    await narrated(db, stories.K2!, 410_000, profile);
    await narrated(db, stories.K3!, 400_000, profile);
    const refusal = "refused: K2's script cannot be tightened for the runtime: its architecture v1 was built by story engine 1, and a revision needs a Story Engine 2.0 one";
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING', waiting: refusal });
    for (let i = 1; i < DIRECTOR_STUCK_AFTER; i++) {
      expect(await d.sweep()).toBe(1);
      expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    }
    expect(await d.sweep()).toBe(1);
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'job-failed', code: 'stuck', key: `director-stuck:NARRATING:${refusal}` });
    expect(held.message).toContain(refusal);
    expect(calls.rewound).toEqual([]);
    expect(calls.revised).toEqual([]);
    expect(await db.voiceRun.count({ where: { projectId: stories.K2! } })).toBe(1);
    expect(await checks(ep.frameProjectId)).toEqual([
      ['ESTIMATE', 1, 'IN_WINDOW', null],
      ['MEASURED', 1, 'TIGHTEN', 'K2'],
    ]);
  });

  it('refused after the rewind: asked again while nothing moved, and once the story is narrated again it is measured again and not cut again (one narration more at most)', async () => {
    const ai = new FakeStudioAI();
    const projects = new ProjectService({ db });
    const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } } as never);
    const { scripts, calls } = spyScripts(projects);
    let refuse = '';
    const d = new EpisodeDirector({
      db,
      projects,
      judge,
      scripts: {
        ...scripts,
        reviseScript: async (...a: Parameters<ProjectService['reviseScript']>) => {
          if (a[0] === refuse) {
            calls.revised.push({ projectId: a[0], sections: [], brief: 'refused (test)' });
            throw new ConflictError('The project changed meanwhile (test)');
          }
          return scripts.reviseScript(...a);
        },
      },
    });
    directors.push(d);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const stories = await scriptedEpisode(db, d, ep);
    await db.storyArchitecture.updateMany({ where: { projectId: { in: Object.values(stories) } }, data: { engineVersion: 2 } });
    refuse = stories.K2!;
    await until(d, ep.episodeId, 'NARRATING');
    const profile = await voiceProfile(db);
    await narrated(db, stories.K1!, 400_000, profile);
    await narrated(db, stories.K2!, 410_000, profile);
    await narrated(db, stories.K3!, 400_000, profile);
    const refusal = "refused: K2's script cannot be tightened for the runtime: The project changed meanwhile (test)";
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING', waiting: refusal });
    expect(calls.rewound).toEqual([stories.K2]);
    expect((await db.project.findUniqueOrThrow({ where: { id: stories.K2! } })).status).toBe('SCRIPT_APPROVED');
    // Asked again while K2 waits at its approved script (nothing narrated is thrown away by it).
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING', waiting: refusal });
    expect(calls.rewound).toEqual([stories.K2]);
    // Its Autopilot narrates it again (NARRATING does not hold an approved script): the runtime is measured again, K2
    // was chosen for a cut once in v1 and is not cut again: the next longest story is.
    await narrated(db, stories.K2!, 410_000, profile);
    refuse = '';
    await advance(d, ep.episodeId);
    expect(await checks(ep.frameProjectId)).toEqual([
      ['ESTIMATE', 1, 'IN_WINDOW', null],
      ['MEASURED', 1, 'TIGHTEN', 'K2'],
      ['MEASURED', 1, 'TIGHTEN', 'K3'],
    ]);
    expect(calls.rewound).toEqual([stories.K2, stories.K3]);
    expect(await db.voiceRun.count({ where: { projectId: stories.K2! } })).toBe(2);
  });
});

describe('PRODUCING: the frame lane checked before it moves on (the A5b2 review)', () => {
  /** PRODUCING with every story rendered and marked, the frame narrated, and its first render SUCCEEDED. */
  async function frameRendered(d: EpisodeDirector, ep: Gate1Episode, profile: string): Promise<void> {
    await producing(d, ep, profile);
    for (const s of await segmentsOf(ep.episodeId, 1, 'STORY')) await renderPassed(db, s.storyProjectId!);
    await frameNarrated(db, ep.episodeId, 1, profile);
    await advance(d, ep.episodeId);
    expect((await frameRenders(ep.frameProjectId)).map((j) => j.status)).toEqual(['QUEUED']);
    await frameRenderSettled(db, ep.episodeId, 1, 'SUCCEEDED');
  }

  it('S4: the newest frame render of the order FAILED while its parts are still RENDERED from an earlier one: held (job-failed), asked again on CONTINUE, then ASSEMBLING', async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await frameRendered(d, ep, await voiceProfile(db));
    // A second frame render of v1 (as a fix of the frame's visuals asks for one, the parts left RENDERED), FAILED.
    const frame = await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId } });
    const failed = await db.job.create({ data: { projectId: ep.frameProjectId, phaseSeq: frame.phaseSeq, type: 'EPISODE_FRAME_RENDER', status: 'FAILED', input: { episodeId: ep.episodeId, orderVersion: 1, fixes: { P1: ['test'] } }, error: 'The renderer stopped (test)', completedAt: new Date() } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    expect(EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data)).toMatchObject({ kind: 'job-failed', code: 'job-failed', key: `frame-render-failed:${failed.id}`, choices: [{ action: 'CONTINUE', label: 'Render it again (up to $0.50)' }] });
    expect((await episodeRow(ep.episodeId)).holdReason).toBe('job-failed: The frame render of running order v1 failed: The renderer stopped (test)');

    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect((await frameRenders(ep.frameProjectId)).map((j) => j.status)).toEqual(['SUCCEEDED', 'FAILED', 'QUEUED']);
    await frameRenderSettled(db, ep.episodeId, 1, 'SUCCEEDED');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ASSEMBLING' });
  });

  it("renders the frame again, once, when a story's segment is marked with a new render after the frame render (a reopened story rendered again), then ASSEMBLING", async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await frameRendered(d, ep, await voiceProfile(db));
    // S1 is reopened for a fix before the Director looks again: it waits for S1's new render, not ASSEMBLING.
    const [s1] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const story = s1!.storyProjectId!;
    await db.$transaction((tx) => reopenStory(tx, { episodeId: ep.episodeId, projectId: story, grantUsd: 0, reason: 'The map shows the wrong river (test)', by: 'director' }));
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: '2 of 3 stories are rendered (S1 is not yet)' });

    // Its new render passes: marked, and the frame's parts that show it (the cold open's clips, the transitions'
    // stills) are rendered again by one new frame render of v1, asked once (CPU only: no grant).
    const again = await renderPassed(db, story, { durationMs: 305_000 });
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: "the frame's parts that show S1 (rendered again) are rendering" });
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'RENDERED', animationRenderId: again.renderId });
    expect((await frameRenders(ep.frameProjectId)).map((j) => [j.status, j.input])).toEqual([
      ['SUCCEEDED', { episodeId: ep.episodeId, orderVersion: 1 }],
      ['QUEUED', { episodeId: ep.episodeId, orderVersion: 1 }],
    ]);
    await advance(d, ep.episodeId);
    expect(await frameRenders(ep.frameProjectId)).toHaveLength(2);
    expect(await events(ep.frameProjectId, EPISODE_BUDGET_GRANTED)).toEqual([]);
    await frameRenderSettled(db, ep.episodeId, 1, 'SUCCEEDED');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'ASSEMBLING' });
    expect(await frameRenders(ep.frameProjectId)).toHaveLength(2);
  });

  it("checks the frame's cap before its script is asked for: held (budget) when the SCRIPT estimate does not fit, asked once the owner grants the frame more", async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    const stories = await scriptedEpisode(db, d, ep);
    await until(d, ep.episodeId, 'NARRATING');
    for (const p of Object.values(stories)) await narrated(db, p, 300_000, profile);
    // The frame has spent $4.50 more of its $6.00 reserve (earlier scripts, say): a script (about $2.00) does not fit.
    await db.providerCall.create({ data: { projectId: ep.frameProjectId, kind: 'AI', provider: 'test', operation: 'frame.script', isMock: true, status: 'SUCCEEDED', actualCostUsd: 4.5 } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    expect(calls.frame).toEqual([]);
    expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' } })).toBe(0);
    // Its choice names what the script is short of, to the cent (the frame's spend and the estimate, less its cap).
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'budget', code: 'budget', key: 'frame-grant:script:v1:6', choices: [{ action: 'CONTINUE', label: expect.stringMatching(/^Grant the frame \$0\.5\d and write it$/) }] });
    const grantUsd = held.numbers!.grantUsd!;
    expect(held.choices[0]!.label).toBe(`Grant the frame $${grantUsd.toFixed(2)} and write it`);
    expect(grantUsd).toBeGreaterThanOrEqual(0.5);
    expect(grantUsd).toBeLessThan(0.6);
    // (The Judge's look at the running order, a mock call, is paid from the frame too: a cent or so.)
    expect((await episodeRow(ep.episodeId)).holdReason).toMatch(
      /^budget: Writing the frame's script for running order v1 \(about \$2\.00\) would take the frame's spend to \$6\.5\d, over its cap of \$6\.00 \(its reserve and grants; \$4\.5\d spent so far\)\. Grant the frame more to write it$/,
    );

    // The owner's "go on" is the grant: exactly what the choice named, booked once with the hold's key, and the script
    // is asked for, once (a second look grants nothing more and asks for nothing more).
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: "0 of 3 stories are rendered (S1, S2, S3 are not yet); the frame's script for running order v1 is being written" });
    await advance(d, ep.episodeId);
    const grants = await events(ep.frameProjectId, EPISODE_BUDGET_GRANTED);
    expect(grants).toHaveLength(1);
    expect(grants[0]!.data).toMatchObject({ projectId: ep.frameProjectId, usd: grantUsd, holdKey: 'frame-grant:script:v1:6' });
    expect(calls.frame).toEqual([1]);
  });

  it("holds when the frame's script job is cancelled (never a silent wait), and asks for it again on CONTINUE", async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await producing(d, ep, await voiceProfile(db));
    expect(calls.frame).toEqual([1]);
    const job = await db.job.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' } });
    await db.job.update({ where: { id: job.id }, data: { status: 'CANCELLED', completedAt: new Date() } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    expect((await episodeRow(ep.episodeId)).holdReason).toBe("job-failed: The frame's script for running order v1 was cancelled");
    expect(EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data)).toMatchObject({ key: `frame-script-failed:${job.id}`, choices: [{ action: 'CONTINUE', label: expect.stringMatching(/^Write it again \(about \$\d+\.\d\d\)$/) }] });

    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    await advance(d, ep.episodeId);
    expect(calls.frame).toEqual([1, 1]);
    expect((await db.job.findMany({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' }, orderBy: { createdAt: 'asc' } })).map((j) => j.status)).toEqual(['CANCELLED', 'QUEUED']);
  });

  it("KI-937 (H1): the presenter's lines turned down hold the episode, saying so; nothing is written until the owner asks, and then they are written anew with the notes", async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await producing(d, ep, await voiceProfile(db));
    expect(calls.frame).toEqual([1]);
    // The lines are written and under review; the owner reads them on the presenter's page and turns them down.
    const { scriptId } = await frameScriptWritten(db, ep.episodeId, 1);
    await new ProjectService({ db }).recordApproval(ep.frameProjectId, { gate: 'SCRIPT', decision: 'REJECTED', notes: 'Too stiff: let him joke.' }, 'owner');
    expect((await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId } })).status).toBe('SCRIPT_DRAFT');
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'config', code: 'frame-script-rejected', key: `frame-script-rejected:${scriptId}`, choices: [{ action: 'CONTINUE', label: expect.stringMatching(/^Write them again \(about \$\d+\.\d\d\)$/) }] });
    expect(ownerHold({ kind: held.kind, code: held.code, message: held.message, choices: held.choices, titles: {} })).toEqual({
      sentence: 'The presenter’s lines were turned down, so the episode waits for new ones. “Write them again” has them written anew, with the notes left when they were turned down.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Write them again', aboutUsd: expect.any(Number) }],
    });
    // A second look starts nothing: the lines are written again only when the owner asks.
    await advance(d, ep.episodeId);
    expect(calls.frame).toEqual([1]);
    expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'SCRIPT', status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);

    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(calls.frame).toEqual([1, 1]);
    const again = await db.job.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: 'SCRIPT', status: 'QUEUED' } });
    expect(again.input).toMatchObject({ notes: 'Too stiff: let him joke.' });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    // Being written: a further look asks for nothing more.
    await advance(d, ep.episodeId);
    expect(calls.frame).toEqual([1, 1]);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
  });

  it("KI-937 (H2): a step of the presenter's that failed for good: the owner's “try it again” retries the failed job from the episode's page", async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await producing(d, ep, await voiceProfile(db));
    const job = await db.job.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' } });
    // The script job fails for good, as the runner leaves it: the job FAILED, the frame FAILED from its script step.
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'The writer stopped (test)', completedAt: new Date() } });
    await db.project.update({ where: { id: ep.frameProjectId }, data: { status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', statusChangedAt: new Date() } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'job-failed', code: 'job-failed', key: `frame-failed:SCRIPT_DRAFT:${job.id}`, choices: [{ action: 'CONTINUE', label: expect.stringMatching(/^Try it again \(about \$\d+\.\d\d\)$/) }] });
    expect(ownerHold({ kind: held.kind, code: held.code, message: held.message, choices: held.choices, titles: {} }).choices).toEqual([{ action: 'CONTINUE', label: 'Try that step again', aboutUsd: expect.any(Number) }]);

    // "Go on" used to change nothing here. Now it is the retry: the frame is back at its script step, with a new job.
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect((await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId } })).status).toBe('SCRIPT_DRAFT');
    const jobs = await db.job.findMany({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    expect(jobs.map((j) => j.status)).toEqual(['FAILED', 'QUEUED']);
    expect(jobs[1]!.input).toEqual(job.input);
    // A retry, not a new script asked for; and the hold does not come back.
    expect(calls.frame).toEqual([1]);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    await advance(d, ep.episodeId);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' } })).toBe(2);
  });

  it("KI-937 (H2): tried again on the presenter's own page instead: the sweep finds the held episode and its hold clears by itself", async () => {
    const ai = new FakeStudioAI();
    const { d, calls } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await producing(d, ep, await voiceProfile(db));
    const job = await db.job.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' } });
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'The writer stopped (test)', completedAt: new Date() } });
    await db.project.update({ where: { id: ep.frameProjectId }, data: { status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', statusChangedAt: new Date() } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    // Held, and nothing moved: the sweep looks at it and leaves the hold.
    expect(await d.sweep()).toBe(1);
    expect((await episodeRow(ep.episodeId)).holdReason).toBe("job-failed: The frame's script for running order v1 failed: The writer stopped (test)");

    // The owner taps Retry on the presenter's page: nobody tells the episode, and the next sweep sees it.
    await new ProjectService({ db }).retryJob(job.id, 'owner');
    expect(await d.sweep()).toBe(1);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    expect(calls.frame).toEqual([1]);
    expect((await db.job.findMany({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((j) => j.status)).toEqual(['FAILED', 'QUEUED']);
  });
});

describe('Waits kept for the dashboard, and a stall held (the A5b2 review)', () => {
  it(`keeps the wait sentence (EPISODE_DIRECTOR_WAITING), and holds (stalled) after ${STALL_LOOKS} looks over 4 min with nothing in progress: the frame stopped at its SCRIPT gate`, async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    // The channel at L1: the Autopilot moves the stories on (and stops the frame at its gate). KI-656: at L0 the
    // stories at their storyboards wait for their owner, and the watch leaves that wait to them (below).
    await db.channel.update({ where: { id: ep.channelId }, data: { autonomyLevel: 'L1' } });
    await producing(d, ep, await voiceProfile(db));
    const writing = "0 of 3 stories are rendered (S1, S2, S3 are not yet); the frame's script for running order v1 is being written";
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: writing });
    const kept = async () => (await events(ep.frameProjectId, EPISODE_DIRECTOR_WAITING)).map((e) => e.data as { episodeId: string; status: string; why: string; looks: number; idle: boolean; since: string });
    // Something is in progress (the frame's SCRIPT job): the sentence is kept once, and no look is counted.
    expect((await kept()).filter((k) => k.why === writing)).toEqual([expect.objectContaining({ episodeId: ep.episodeId, status: 'PRODUCING', why: writing, looks: 0, idle: false })]);

    // The frame's script job finished and its Autopilot stopped it at its SCRIPT gate (escalated there): no job runs,
    // nothing changes. Each look is counted.
    await db.job.updateMany({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    await db.project.update({ where: { id: ep.frameProjectId }, data: { status: 'SCRIPT_REVIEW' } });
    const gate = "0 of 3 stories are rendered (S1, S2, S3 are not yet); the frame's script for running order v1 is with the Judge (its SCRIPT gate) or being revised";
    for (let i = 0; i < STALL_LOOKS; i++) expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'PRODUCING', waiting: gate });
    expect((await kept()).filter((k) => k.why === gate).map((k) => [k.looks, k.idle])).toEqual([1, 2, 3, 4, 5].map((n) => [n, true]));
    // Five looks within a minute are not a stall: one more keeps nothing more and holds nothing.
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', waiting: gate });
    expect((await kept()).filter((k) => k.why === gate)).toHaveLength(STALL_LOOKS);

    // The first of the looks was 5 minutes ago: held, with what the episode waits for.
    const last = (await events(ep.frameProjectId, EPISODE_DIRECTOR_WAITING)).at(-1)!;
    await db.projectEvent.update({ where: { id: last.id }, data: { data: { ...(last.data as Record<string, unknown>), since: new Date(Date.now() - 5 * 60_000).toISOString() } } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    expect((await episodeRow(ep.episodeId)).holdReason).toBe(
      `job-failed: The episode has waited 5 min in PRODUCING (6 looks) with nothing running and nothing changed: ${gate}. Look at what it waits for (a hold or a stopped job on that project), then go on`,
    );
    expect(EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data)).toMatchObject({ kind: 'job-failed', code: 'stalled', choices: [{ action: 'CONTINUE', label: 'Go on: look again' }], numbers: { looks: 6, minutes: 5 } });

    // The owner goes on: a new count starts.
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'PRODUCING', waiting: gate });
    expect((await kept()).at(-1)).toMatchObject({ why: gate, looks: 1, idle: true });
  });

  it("KI-656: at L0 the same wait, while the stories wait for their owner's step, is theirs: kept once, never counted, never held", async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    // The channel at L0 (as created): nothing moves the stories on but their owner.
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const stories = await producing(d, ep, await voiceProfile(db));
    const keys = Object.keys(stories);
    expect(keys).toHaveLength(3);
    const kept = async () => (await events(ep.frameProjectId, EPISODE_DIRECTOR_WAITING)).map((e) => ({ message: e.message, ...(e.data as { why: string; looks: number; idle: boolean; owner?: string[] }) }));
    await db.job.updateMany({ where: { projectId: ep.frameProjectId, type: 'SCRIPT' }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    await db.project.update({ where: { id: ep.frameProjectId }, data: { status: 'SCRIPT_REVIEW' } });
    const gate = "0 of 3 stories are rendered (S1, S2, S3 are not yet); the frame's script for running order v1 is with the Judge (its SCRIPT gate) or being revised";
    // Narrated, each story waits for its owner to plan its storyboard: no look is counted, however many there are.
    for (let i = 0; i < STALL_LOOKS + 1; i++) expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'PRODUCING', waiting: gate });
    const once = (await kept()).filter((k) => k.why === gate);
    expect(once).toEqual([expect.objectContaining({ looks: 0, idle: false, owner: keys })]);
    expect(once[0]!.message).toBe(`PRODUCING: ${gate} (the owner's step on ${keys.join(', ')})`);
    // Hours on: still theirs, and the episode is not held.
    const last = (await events(ep.frameProjectId, EPISODE_DIRECTOR_WAITING)).at(-1)!;
    await db.projectEvent.update({ where: { id: last.id }, data: { data: { ...(last.data as Record<string, unknown>), since: new Date(Date.now() - 5 * 60 * 60_000).toISOString() } } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'PRODUCING', waiting: gate });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    expect((await events(ep.frameProjectId, EPISODE_ESCALATED)).filter((e) => (e.data as { code?: string }).code === 'stalled')).toEqual([]);

    // Each story's storyboard planned and in review: still the owner's (approve it). Once nothing waits for them, the
    // watch counts again.
    for (const p of Object.values(stories)) await db.project.update({ where: { id: p }, data: { status: 'STORYBOARD_REVIEW' } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', waiting: gate });
    expect((await kept()).at(-1)).toMatchObject({ why: gate, looks: 0, idle: false, owner: keys });
    // KI-659: one story rendered, then planned again and its new storyboard approved (the storyboard its render was made
    // of superseded): that render is not its animation, so it waits for its owner to start the new one, never counted.
    const again = Object.values(stories)[0]!;
    await rendered(db, again);
    await db.storyboard.updateMany({ where: { projectId: again, status: 'APPROVED' }, data: { status: 'SUPERSEDED' } });
    const approvedScript = await db.script.findFirstOrThrow({ where: { projectId: again, status: 'APPROVED' }, orderBy: { version: 'desc' } });
    await db.storyboard.create({ data: { projectId: again, scriptId: approvedScript.id, version: 2, status: 'APPROVED', scope: 'FULL' } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', waiting: gate });
    expect((await kept()).at(-1)).toMatchObject({ why: gate, looks: 0, idle: false, owner: keys });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    await db.channel.update({ where: { id: ep.channelId }, data: { autonomyLevel: 'L1' } });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', waiting: gate });
    expect((await kept()).at(-1)).toMatchObject({ why: gate, looks: 1, idle: true });
    expect((await kept()).at(-1)!.owner).toBeUndefined();
  });
});

describe("a story's render the Judge would not pass (KI-360)", () => {
  /** The Judge at a story's render that still breaks a staging rule (never rendered again on its own, SW-049): ESCALATE, its summary naming the shot and the rule. */
  const JUDGE =
    "The render fixed what it could while it was made; these are left: the people rule (the story's people on screen for most of every shot) still broken in shot SH002 (nobody is on screen of its 3.5 s). Watch the shot and decide whether to keep the render or re-plan the shot in the storyboard";

  /** The story rendered, the Judge escalating the render, and its Autopilot handing it to a person on the story's own project. */
  async function escalatedRender(story: string) {
    const r = await rendered(db, story, { durationMs: 298_000 });
    const j = await db.judgement.create({ data: { projectId: story, gate: 'ANIMATION', artifactKind: 'animation_render', artifactId: r.renderId, artifactVersion: 2, verdict: 'ESCALATE', summary: JUDGE, score: 5.2, rubricVersion: 'animation-test', rubric: {}, autonomyLevel: 'L1', advisory: false } });
    const ev = await db.projectEvent.create({ data: { projectId: story, type: 'AUTOPILOT_ACTION', message: `Judge escalated the animated render of storyboard v1 (render 2) to you: ${JUDGE}`, data: { action: 'ESCALATED', gate: 'ANIMATION', judgementId: j.id, status: 'STORYBOARD_APPROVED', level: 'L1', code: 'judge-escalated' } } });
    return { ...r, judgementId: j.id, eventId: ev.id };
  }

  it("holds the episode at the next look with the Judge's words (not the generic stall after several looks); the owner keeps the render as it is and its segment is marked from it", async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    await producing(d, ep, profile);
    const [s1] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const story = s1!.storyProjectId!;
    const r = await escalatedRender(story);

    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    const [held] = (await events(ep.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));
    expect(held).toMatchObject({ kind: 'config', code: 'render-escalated', key: `member-escalated:${story}:${r.eventId}`, status: 'PRODUCING', choices: [{ action: 'ACCEPT' }, { action: 'CHANGE' }, { action: 'CONTINUE' }] });
    expect(held!.message).toContain(`waits for you at the finished render: its Autopilot escalated it (judge-escalated). Judge escalated the animated render of storyboard v1 (render 2) to you: ${JUDGE}`);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'PLANNED' });

    // The owner watched the shot and keeps it: the fact on the frame project, then the segment marked from that render, and no hold again.
    await ep.episodes.resume(ep.episodeId, { action: 'ACCEPT' }, 'owner');
    const [kept] = await events(ep.frameProjectId, EPISODE_RENDER_ACCEPTED);
    expect(kept).toMatchObject({ data: { episodeId: ep.episodeId, projectId: story, renderId: r.renderId, judgementId: r.judgementId, by: 'owner' } });
    expect(kept!.message).toMatch(/^owner kept the render of ".+" as it is \(the Judge would not pass it\): it is the story's segment$/);
    await advance(d, ep.episodeId);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'RENDERED', animationRenderId: r.renderId, assetId: r.assetId, durationMs: 298_000 });
    // PILOT-DRY: the segment's fact says the owner kept it, not that it passed the Judge.
    const [marked] = await events(ep.frameProjectId, EPISODE_SEGMENT_RENDERED);
    expect(marked!.message).toMatch(/^S1 \(K\d+\) is rendered for running order v1: the owner kept its render as it is \(the Judge would not pass it\) \(298\.0 s\)$/);
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
  });

  it('re-plans instead (go on): nothing is marked from the escalated render, and the next render that passes is the segment', async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    await producing(d, ep, profile);
    const [s1] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const story = s1!.storyProjectId!;
    const r = await escalatedRender(story);
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD' });
    // ACCEPT names only this hold's render: a render that is not finished is refused, and nothing is written.
    await db.animationRender.update({ where: { id: r.renderId }, data: { status: 'FAILED' } });
    await expect(ep.episodes.resume(ep.episodeId, { action: 'ACCEPT' }, 'owner')).rejects.toThrow(/is failed.*only a finished render is kept as it is/);
    expect(await events(ep.frameProjectId, EPISODE_RENDER_ACCEPTED)).toHaveLength(0);
    await db.animationRender.update({ where: { id: r.renderId }, data: { status: 'SUCCEEDED' } });

    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    await advance(d, ep.episodeId);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'PLANNED' });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    const again = await renderPassed(db, story, { durationMs: 301_000 });
    await advance(d, ep.episodeId);
    expect((await segmentsOf(ep.episodeId, 1, 'STORY'))[0]).toMatchObject({ status: 'RENDERED', animationRenderId: again.renderId });
  });
});

/**
 * KI-984: a finished story its owner wants changed. Its hold offered "keep it" and "re-plan it" only: the words went
 * nowhere, or into a new storyboard. The render request here is the real one (its job, its row, the reading of its own
 * input), with a MOCK estimate: nothing is drawn or paid.
 */
describe('"Fix this" on a finished story (KI-984)', () => {
  const FIX = 'At 0:20 the map covers the narrator. Move it to the side and hold it a little longer before the van leaves. ';
  const NOTE = FIX.repeat(12).slice(0, 1200).trimEnd().padEnd(1200, '.');

  async function finished(money: { totalUsd: number | null; blocked?: string | null } = { totalUsd: 1.5 }, caps: { storyCapUsd?: number; episodeCapUsd?: number } = {}) {
    const ai = new FakeStudioAI();
    const projects = new ProjectService({ db });
    const animation = new AnimationService({ db, projects, ceilingUsd: 10, realStage: true } as never);
    vi.spyOn(animation, 'estimate').mockImplementation(async (_ref, storyboardId, version) => ({ storyboardId, version: version ?? 1, blocked: null, ...money }) as never);
    const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } } as never);
    const d = new EpisodeDirector({ db, projects, judge, scripts: spyScripts(projects).scripts, fixes: { projects, animation, renderCeilingUsd: 10 }, videoCeilingUsd: 20 });
    directors.push(d);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT, ...caps });
    await producing(d, ep, await voiceProfile(db));
    const story = (await segmentsOf(ep.episodeId, 1, 'STORY'))[0]!.storyProjectId!;
    const first = await rendered(db, story);
    // What its render says of its scenes and of what it was made without, as the render job stores it.
    const report = {
      durationMs: 300_000,
      narrationOffsetMs: 400,
      scenes: { list: [{ shotKey: 'SH001', startMs: 0, endMs: 15_000 }, { shotKey: 'SH002', startMs: 15_000, endMs: 300_000 }] },
      missingCast: [{ kind: 'prop', key: 'white-van', reason: 'failed the asset QA after its regenerations' }],
      checks: [{ name: 'cast-qa', ok: false, detail: '' }],
    };
    await db.animationRender.update({ where: { id: first.renderId }, data: { report } });
    await advised(story, first.renderId);
    const row = () => db.episodeSegment.findFirstOrThrow({ where: { episodeId: ep.episodeId, orderVersion: 1, storyProjectId: story } });
    const renders = () => db.animationRender.findMany({ where: { projectId: story }, orderBy: { createdAt: 'asc' } });
    const jobs = () => db.job.findMany({ where: { projectId: story, type: 'ANIMATION_RENDER' }, orderBy: { createdAt: 'asc' } });
    const held = async () => EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    const grants = async () => (await events(ep.frameProjectId, EPISODE_BUDGET_GRANTED)).map((e) => EpisodeBudgetGrantData.parse(e.data)).filter((g) => g.projectId === story);
    const resume = (input: Parameters<typeof ep.episodes.resume>[1]) => ep.episodes.resume(ep.episodeId, input, 'owner');
    return { ai, d, ep, story, first, animation, money, row, renders, jobs, held, grants, resume };
  }

  /** The Judge's advice on a render at L0, and the Autopilot's line about it, as the Autopilot leaves them. */
  async function advised(story: string, renderId: string): Promise<string> {
    const summary = 'Two props float in the bank scenes (test).';
    const judged = { projectId: story, gate: 'ANIMATION' as const, artifactKind: 'animation_render', artifactId: renderId, artifactVersion: 1, summary, score: 5, rubricVersion: 'animation-test', rubric: {} };
    const j = await db.judgement.create({ data: { ...judged, verdict: 'SEND_BACK', autonomyLevel: 'L0', advisory: true } });
    const data = { action: 'ADVISED', gate: 'ANIMATION', judgementId: j.id, status: 'STORYBOARD_APPROVED', level: 'L0', verdict: 'SEND_BACK' };
    const ev = await db.projectEvent.create({ data: { projectId: story, type: 'AUTOPILOT_ACTION', message: `Judge on the render: SEND_BACK. ${summary}`, data } });
    return ev.id;
  }

  /** The story's newest render ended: as its job leaves both rows. */
  async function ended(story: string, status: 'SUCCEEDED' | 'FAILED') {
    const r = await db.animationRender.findFirstOrThrow({ where: { projectId: story }, orderBy: { createdAt: 'desc' } });
    await db.job.update({ where: { id: r.jobId! }, data: { status, completedAt: new Date(), ...(status === 'FAILED' ? { error: 'the render stopped (test)' } : {}) } });
    const asset = status === 'SUCCEEDED' ? await db.mediaAsset.create({ data: { projectId: story, kind: 'VIDEO_CLIP', storageKey: `test/${story}/${r.id}.mp4`, mimeType: 'video/mp4', durationMs: 301_000, provider: 'animation-render', isMock: true } }) : null;
    await db.animationRender.update({ where: { id: r.id }, data: asset ? { status, assetId: asset.id, checksPassed: true, report: { durationMs: 301_000, narrationOffsetMs: 400 } } : { status, error: 'the render stopped (test)' } });
    return r.id;
  }

  it('a note of 1,200 characters gives one render whose job can read it, and is kept as a note; when that render fails, the finished video is offered again with the words', async () => {
    const s = await finished();
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    const hold = await s.held();
    expect(hold).toMatchObject({ code: 'render-escalated', key: expect.stringMatching(new RegExp(`^member-escalated:${s.story}:`)) });
    expect(hold.choices.map((c) => c.action)).toEqual(['ACCEPT', 'CHANGE', 'CONTINUE']);
    // PHONE-5: the drawing it was made without is in the question.
    expect(hold.message).toContain('1 drawing could not be made, so the video is without it: white van.');
    // Words are needed, and nothing starts without them.
    await expect(s.resume({ action: 'CHANGE' } as never)).rejects.toThrow();

    await s.resume({ action: 'CHANGE', note: NOTE });
    expect(await s.jobs()).toHaveLength(0);
    // A second tap finds the hold answered.
    await expect(s.resume({ action: 'CHANGE', note: NOTE })).rejects.toThrow(ConflictError);
    expect(await db.reviewNote.findMany({ where: { projectId: s.story } })).toMatchObject([{ targetKind: 'render', targetRef: s.first.renderId, text: NOTE, author: 'owner', status: 'OPEN' }]);
    await advance(s.d, s.ep.episodeId);
    const [job, ...more] = await s.jobs();
    expect(more).toEqual([]);
    const input = AnimationRenderJobInput.parse(job!.input);
    expect(Object.keys(input.fixes!)).toEqual(['*']);
    const told = input.fixes!['*']!.map((l) => l.slice(OWNER_WATCHED.length)).join(' ');
    // Every word of theirs, and the scene their time is in with its key beside it (PAGES-4).
    expect(told).toMatch(/^At 0:20 \(SH002\) the map covers the narrator\./);
    expect(told.replace(/ \(SH002\)|\(about SH002\) /g, '')).toBe(NOTE);
    // Looked at again and again: one answer, one render; and no hold while it is made.
    for (let i = 0; i < 3; i++) await advance(s.d, s.ep.episodeId);
    expect(await s.renders()).toHaveLength(2);
    expect((await episodeRow(s.ep.episodeId)).holdReason).toBeNull();
    expect(await s.grants()).toEqual([]);

    // It fails: the finished video is theirs to keep again, under the same key, their words still in the box.
    await ended(s.story, 'FAILED');
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    const back = await s.held();
    expect(back).toMatchObject({ code: 'render-escalated', key: hold.key });
    expect(back.choices.find((c) => c.action === 'CHANGE')?.note).toBe(NOTE);
    expect(back.message).toContain('its new render failed');
    await s.resume({ action: 'ACCEPT' });
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: s.first.renderId });
    expect(await s.renders()).toHaveLength(2);
  });

  it('the new video is asked about in its turn, and the one before it is not lost to a second "Fix this"', async () => {
    const s = await finished();
    await advance(s.d, s.ep.episodeId);
    await s.resume({ action: 'CHANGE', note: 'Move the map to the side.' });
    await advance(s.d, s.ep.episodeId);
    const second = await ended(s.story, 'SUCCEEDED');
    await advised(s.story, second);
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect((await s.held()).choices.find((c) => c.action === 'CHANGE')?.note).toBeUndefined();
    await s.resume({ action: 'ACCEPT' });
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: second });
  });

  it('far over its share: one priced question that names the render and not the book-keeping; one yes, one grant, one render', async () => {
    const s = await finished({ totalUsd: 6 }, { storyCapUsd: 16, episodeCapUsd: 200 });
    await seedCall(db, { projectId: s.story, task: 'animation.render', actualUsd: 79 });
    const before = (await episodeBudget(db, s.ep.episodeId)).committedUsd;
    await advance(s.d, s.ep.episodeId);
    await s.resume({ action: 'CHANGE', note: 'Move the map to the side.' });
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    const hold = await s.held();
    const change = (await events(s.ep.frameProjectId, 'EPISODE_RESUMED')).at(-1)!;
    expect(hold).toMatchObject({ kind: 'budget', key: expect.stringMatching(new RegExp(`^story-render-budget:${s.story}:.+:${change.id}$`)), numbers: { estimateUsd: 6, mostUsd: 10, remainingUsd: 0, grantUsd: 10 } });
    expect(hold.choices.map((c) => [c.action, c.label])).toEqual([
      ['CONTINUE', 'Grant the story $10.00 and render it again'],
      ['ACCEPT', expect.stringMatching(/^Keep K\d's render as it is$/)],
    ]);
    // Nothing is granted or started by looking.
    await advance(s.d, s.ep.episodeId);
    expect([await s.grants(), await s.jobs()]).toEqual([[], []]);

    await s.resume({ action: 'CONTINUE' });
    await advance(s.d, s.ep.episodeId);
    const grants = await s.grants();
    expect(grants).toHaveLength(1);
    // The books: its share (16) has to pass what is spent (79) by what the render needs (10, the most one may cost
    // here, for an estimate of 6); the episode commits 10 more. The render may spend all of it, not its estimate alone.
    expect(grants[0]!.usd).toBeCloseTo(73, 6);
    expect((await episodeBudget(db, s.ep.episodeId)).committedUsd - before).toBeCloseTo(10, 6);
    expect(await s.jobs()).toHaveLength(1);
    expect(AnimationRenderJobInput.parse((await s.jobs())[0]!.input).maxCostUsd).toBeCloseTo(10, 6);
    for (let i = 0; i < 2; i++) await advance(s.d, s.ep.episodeId);
    expect([(await s.grants()).length, (await s.jobs()).length]).toEqual([1, 1]);
  });

  it('a yes to one price is not a yes to a higher one, nor to the next change; "Keep it" there keeps the finished video and spends nothing', async () => {
    const s = await finished({ totalUsd: 3 }, { storyCapUsd: 16, episodeCapUsd: 200 });
    await seedCall(db, { projectId: s.story, task: 'animation.render', actualUsd: 20 });
    await advance(s.d, s.ep.episodeId);
    await s.resume({ action: 'CHANGE', note: 'Move the map to the side.' });
    await advance(s.d, s.ep.episodeId);
    expect((await s.held()).numbers).toMatchObject({ grantUsd: 6 });
    // The price rose between the question and the look that acts on the answer: asked again, at the new price.
    await s.resume({ action: 'CONTINUE' });
    s.money.totalUsd = 9;
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect((await s.held()).numbers).toMatchObject({ estimateUsd: 9, grantUsd: 10 });
    expect([await s.grants(), await s.jobs()]).toEqual([[], []]);

    await s.resume({ action: 'ACCEPT' });
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: s.first.renderId });
    expect([await s.grants(), await s.jobs()]).toEqual([[], []]);
  });

  it('over what the episode has left, no budget rises by itself: it is said once, nothing starts, and the finished video can be kept', async () => {
    const s = await finished({ totalUsd: 6 }, { storyCapUsd: 16, episodeCapUsd: 90 });
    await seedCall(db, { projectId: s.story, task: 'animation.render', actualUsd: 50 });
    await advance(s.d, s.ep.episodeId);
    await s.resume({ action: 'CHANGE', note: 'Move the map to the side.' });
    await advance(s.d, s.ep.episodeId);
    const { committedUsd, episodeCapUsd } = await episodeBudget(db, s.ep.episodeId);
    expect(committedUsd + 6).toBeGreaterThan(episodeCapUsd);
    await s.resume({ action: 'CONTINUE' });
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    const hold = await s.held();
    expect(hold).toMatchObject({ kind: 'budget', key: expect.stringMatching(/:episode$/), message: expect.stringContaining('$10.00') });
    expect(hold.choices.map((c) => c.action)).toEqual(['CONTINUE', 'ACCEPT']);
    // Going on with nothing raised finds no more room: asked again, and still nothing is granted.
    await s.resume({ action: 'CONTINUE' });
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect([await s.grants(), await s.jobs()]).toEqual([[], []]);
    // Kept as it is: the finished video joins the episode, with no money and no render (it was the larger budget or none).
    await s.resume({ action: 'ACCEPT' });
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: s.first.renderId });
    expect([await s.grants(), await s.jobs()]).toEqual([[], []]);
  });

  it('is told before anything is sent where the episode has no room for the render, and what its budget has to be', async () => {
    const s = await finished({ totalUsd: 6 }, { storyCapUsd: 16, episodeCapUsd: 90 });
    const room = () => s.ep.episodes.renderAgainRoom(s.story, { animation: s.animation, renderCeilingUsd: 10 });
    expect(await room()).toMatchObject({ aboutUsd: 6, shortUsd: 0, blocked: null });
    await seedCall(db, { projectId: s.story, task: 'animation.render', actualUsd: 50 });
    const { committedUsd } = await episodeBudget(db, s.ep.episodeId);
    const needs = Math.ceil(Math.round((committedUsd + 10) * 100) / 100);
    expect(await room()).toMatchObject({ aboutUsd: 6, shortUsd: 10, limitUsd: 10, blocked: expect.stringContaining(`It has to be at least $${needs} first`) });
    // With that budget it can be sent, and asks for what the render needs alone.
    await db.episode.update({ where: { id: s.ep.episodeId }, data: { episodeCapUsd: needs } });
    expect(await room()).toMatchObject({ aboutUsd: 6, shortUsd: 10, limitUsd: 10, blocked: null });
  });

  it('a share that covers the estimate and not the drawings that need another try is asked for the rest, unless the episode has no room for that', async () => {
    const s = await finished({ totalUsd: 6 }, { storyCapUsd: 16, episodeCapUsd: 200 });
    const room = () => s.ep.episodes.renderAgainRoom(s.story, { animation: s.animation, renderCeilingUsd: 10 });
    const spent = (await episodeBudget(db, s.ep.episodeId)).members.find((m) => m.projectId === s.story)!.spentUsd;
    await seedCall(db, { projectId: s.story, task: 'animation.render', actualUsd: 16 - spent - 7 });
    expect(await room()).toMatchObject({ aboutUsd: 6, shortUsd: 3, limitUsd: 10, blocked: null });
    // No room for the 3 more: what is left starts it, and the form says what it may spend then.
    const { committedUsd } = await episodeBudget(db, s.ep.episodeId);
    await db.episode.update({ where: { id: s.ep.episodeId }, data: { episodeCapUsd: committedUsd + 1 } });
    expect(await room()).toMatchObject({ aboutUsd: 6, shortUsd: 0, limitUsd: 7, blocked: null });
    await db.episode.update({ where: { id: s.ep.episodeId }, data: { episodeCapUsd: 200 } });

    // Asked for on the episode's page: one question for the 3, one yes, and the render has the whole 10.
    await advance(s.d, s.ep.episodeId);
    await s.resume({ action: 'CHANGE', note: 'Move the map to the side.' });
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect((await s.held()).numbers).toMatchObject({ estimateUsd: 6, mostUsd: 10, remainingUsd: 7, grantUsd: 3 });
    await s.resume({ action: 'CONTINUE' });
    await advance(s.d, s.ep.episodeId);
    expect((await s.jobs()).map((j) => AnimationRenderJobInput.parse(j.input).maxCostUsd)).toEqual([10]);
    expect(await s.grants()).toHaveLength(1);
  });

  it('a render that cannot be asked for now is said once, with the finished video to keep; "try again" asks for it once it can be', async () => {
    const s = await finished({ totalUsd: 1.5, blocked: 'The storyboard was changed since it was approved' });
    await advance(s.d, s.ep.episodeId);
    await s.resume({ action: 'CHANGE', note: 'Move the map to the side.' });
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect(await s.held()).toMatchObject({ kind: 'config', code: 'render-blocked', choices: [{ action: 'CONTINUE' }, { action: 'ACCEPT' }] });
    const asked = (await events(s.ep.frameProjectId, EPISODE_ESCALATED)).length;
    await advance(s.d, s.ep.episodeId);
    expect(await events(s.ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(asked);
    s.money.blocked = null;
    await s.resume({ action: 'CONTINUE' });
    await advance(s.d, s.ep.episodeId);
    expect(await s.jobs()).toHaveLength(1);
  });

  // ── DIRECTOR-4: the episode already has a video of the story ────────────────

  /** The story's first video kept and in the episode, and a render again asked for on its Animation page. */
  async function inEpisode() {
    const s = await finished();
    await advance(s.d, s.ep.episodeId);
    await s.resume({ action: 'ACCEPT' });
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: s.first.renderId });
    const { episodes } = s.ep;
    const again = (use: boolean) =>
      s.animation.render(s.story, { storyboardId: s.first.storyboardId, version: 1, confirm: true, maxCostUsd: 3 }, 'owner', use ? { before: (tx) => episodes.useNewVideo(tx, s.story, 'owner') } : {});
    return { ...s, episodes, again };
  }
  const reopened = (frame: string) => events(frame, EPISODE_STORY_REOPENED);

  it('without the choice the episode keeps the video it has; with it, the new one is taken', async () => {
    const s = await inEpisode();
    expect(await s.episodes.videoInEpisode(s.story)).toEqual({ episodeId: s.ep.episodeId, canUse: true, why: null, href: null });
    await s.again(false);
    const kept = await ended(s.story, 'SUCCEEDED');
    await advised(s.story, kept);
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: s.first.renderId });
    expect(await reopened(s.ep.frameProjectId)).toHaveLength(0);

    await s.again(true);
    expect(await s.row()).toMatchObject({ status: 'PLANNED', animationRenderId: s.first.renderId });
    expect(await reopened(s.ep.frameProjectId)).toHaveLength(1);
    expect(await s.grants()).toEqual([]);
    // While it is made nothing is asked, and the video before it is not taken for the new one.
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'PLANNED' });
    expect((await episodeRow(s.ep.episodeId)).holdReason).toBeNull();
    const newest = await ended(s.story, 'SUCCEEDED');
    await advised(s.story, newest);
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    await s.resume({ action: 'ACCEPT' });
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: newest });
  });

  it('a new video meant for the episode that fails: the earlier one is offered back, and one tap puts it in again', async () => {
    const s = await inEpisode();
    await s.again(true);
    await ended(s.story, 'FAILED');
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect(await s.held()).toMatchObject({ code: 'earlier-video', key: expect.stringMatching(new RegExp(`^story-earlier:${s.story}:`)), choices: [{ action: 'ACCEPT' }] });
    await s.resume({ action: 'ACCEPT' });
    await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: s.first.renderId });
    expect((await episodeRow(s.ep.episodeId)).holdReason).toBeNull();
    expect(await s.jobs()).toHaveLength(1);
  });

  it.each(['another video was made in between and not used', 'its storyboard was planned again since'])('the earlier video is taken back also when %s: asked once, and in the episode again', async (how) => {
    const s = await inEpisode();
    let board = { id: s.first.storyboardId, version: 1 };
    if (how.startsWith('another')) {
      await s.again(false);
      await advised(s.story, await ended(s.story, 'SUCCEEDED'));
    } else {
      const { scriptId } = await db.storyboard.findUniqueOrThrow({ where: { id: board.id }, select: { scriptId: true } });
      await db.storyboard.update({ where: { id: board.id }, data: { status: 'SUPERSEDED' } });
      board = await db.storyboard.create({ data: { projectId: s.story, scriptId, version: 2, status: 'APPROVED', decidedAt: new Date() }, select: { id: true, version: true } });
    }
    const before = (tx: Prisma.TransactionClient) => s.episodes.useNewVideo(tx, s.story, 'owner');
    await s.animation.render(s.story, { storyboardId: board.id, version: board.version, confirm: true, maxCostUsd: 3 }, 'owner', { before });
    await ended(s.story, 'FAILED');
    expect(await advance(s.d, s.ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect(await s.held()).toMatchObject({ code: 'earlier-video' });
    const asked = (await events(s.ep.frameProjectId, EPISODE_ESCALATED)).length;
    await s.resume({ action: 'ACCEPT' });
    for (let i = 0; i < 3; i++) await advance(s.d, s.ep.episodeId);
    expect(await s.row()).toMatchObject({ status: 'RENDERED', animationRenderId: s.first.renderId });
    expect((await episodeRow(s.ep.episodeId)).holdReason).toBeNull();
    expect(await events(s.ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(asked);
  });

  it('past production it is refused with where to go, and nothing is started or reopened', async () => {
    const s = await inEpisode();
    for (const status of ['ASSEMBLING', 'QA', 'AWAITING_APPROVAL', 'APPROVED'] as const) {
      await db.episode.update({ where: { id: s.ep.episodeId }, data: { status } });
      const use = await s.episodes.videoInEpisode(s.story);
      expect(use).toMatchObject({ canUse: false, why: expect.any(String) });
      if (status === 'AWAITING_APPROVAL') expect(use!.href).toBe(`/episodes/${s.ep.episodeId}`);
      await expect(s.again(true)).rejects.toThrow(/Nothing was started$/);
    }
    expect(await s.row()).toMatchObject({ status: 'RENDERED' });
    expect(await s.jobs()).toHaveLength(0);
    expect(await reopened(s.ep.frameProjectId)).toHaveLength(0);
    // A render refused for another reason gives nothing up either: the two go together, or not at all.
    await db.episode.update({ where: { id: s.ep.episodeId }, data: { status: 'PRODUCING' } });
    await db.storyboard.update({ where: { id: s.first.storyboardId }, data: { status: 'SUPERSEDED' } });
    await expect(s.again(true)).rejects.toThrow(/only an approved version is rendered/);
    expect(await s.row()).toMatchObject({ status: 'RENDERED' });
    expect(await reopened(s.ep.frameProjectId)).toHaveLength(0);
  });
});

describe('a story whose render failed (KI-510)', () => {
  /** The story's Autopilot on a render service that records what it is asked for (its estimate $0.60; the request queues the render's job and row). */
  function autopilotFor(ai: FakeStudioAI) {
    const requested: { projectId: string; maxCostUsd: number; actor: string; fixes?: Record<string, string[]> }[] = [];
    const animation = {
      estimate: async () => ({ blocked: null, totalUsd: 0.6 }),
      render: async (projectId: string, input: { storyboardId: string; version: number; maxCostUsd: number }, actor: string, opts?: { fixes?: Record<string, string[]> }) => {
        requested.push({ projectId, maxCostUsd: input.maxCostUsd, actor, ...(opts?.fixes ? { fixes: opts.fixes } : {}) });
        const p = await db.project.findUniqueOrThrow({ where: { id: projectId } });
        const job = await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: p.phaseSeq } });
        await db.animationRender.create({ data: { projectId, storyboardId: input.storyboardId, storyboardVersion: input.version, status: 'QUEUED', jobId: job.id, estimatedCostUsd: 0.6, maxCostUsd: input.maxCostUsd, createdBy: actor } });
      },
    };
    const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } } as never);
    const autopilot = new Autopilot({ db, projects: new ProjectService({ db }), judge, voice: {} as never, storyboards: {} as never, animation: animation as never, config: { enabled: true, capUsd: 20, animationCeilingUsd: 5 } });
    return { autopilot, requested };
  }

  /** The story's render failed at its first try on an error no retry gets past (PILOT-DRY-2: K1's spot effects had no cue). */
  async function renderFailed(story: string) {
    // The channel at L1: the Autopilot acts on its stories.
    const p0 = await db.project.findUniqueOrThrow({ where: { id: story } });
    await db.channel.update({ where: { id: p0.channelId! }, data: { autonomyLevel: 'L1' } });
    const r = await rendered(db, story);
    const p = await db.project.findUniqueOrThrow({ where: { id: story } });
    const job = await db.job.create({ data: { projectId: story, type: 'ANIMATION_RENDER', status: 'FAILED', phaseSeq: p.phaseSeq, attempts: 1, maxAttempts: 3, error: 'NonRetryableError: a spot effect has no cue (test)', completedAt: new Date() } });
    await db.animationRender.update({ where: { id: r.renderId }, data: { status: 'FAILED', assetId: null, jobId: job.id, error: 'a spot effect has no cue (test)', estimatedCostUsd: 0.56 } });
    return r.renderId;
  }

  it("holds the episode with one choice that says it renders the story again and what that costs; the owner's answer has its Autopilot render it once more, by the same request and checks", async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    await producing(d, ep, profile);
    const [s1] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const story = s1!.storyProjectId!;
    const candidate = await db.episodeCandidate.findFirstOrThrow({ where: { episodeId: ep.episodeId, projectId: story } });
    const failed = await renderFailed(story);
    const { autopilot, requested } = autopilotFor(ai);

    // The Autopilot escalates the failed render once, with its try and what rendering it again costs.
    await autopilot.advance(story, 'ANIMATION_RENDER failed');
    const escalated = (await events(story, 'AUTOPILOT_ACTION')).at(-1)!;
    expect(escalated.data).toMatchObject({ action: 'ESCALATED', code: 'render-failed', key: `render-failed:${failed}` });
    expect(escalated.message).toBe("The animated render of storyboard v1 failed at its first try: a spot effect has no cue (test). Render it again from its episode's hold, or from the Animation page. Rendering it again costs about $0.56.");

    // The Director holds the episode for it: one choice, "Render it again", at that cost.
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'job-failed', code: 'member-escalated', key: `member-escalated:${story}:${escalated.id}`, choices: [{ action: 'CONTINUE', label: `Render ${candidate.candidateKey} again (about $0.56)` }] });
    expect(held.choices).toHaveLength(1);
    // What the owner reads on the phone: what happened, what the choice does, and its cost (the page asks before it spends).
    const said = ownerHold({ kind: held.kind, code: held.code, message: held.message, choices: held.choices, titles: { [candidate.candidateKey]: candidate.title } });
    expect(said.sentence).toBe(`Rendering “${candidate.title}” stopped with an error. Render it again here: it starts over, and the episode carries on once it is done.`);
    expect(said.choices).toEqual([{ action: 'CONTINUE', label: `Render “${candidate.title}” again`, aboutUsd: 0.56 }]);

    // Looked at again before the owner answers: nothing is rendered, nothing is escalated again.
    await autopilot.advance(story, 'nudge');
    expect(requested).toEqual([]);
    expect((await events(story, 'AUTOPILOT_ACTION')).filter((e) => (e.data as { action?: string }).action === 'ESCALATED')).toHaveLength(1);

    // The owner answers: the story's Autopilot (nudged by the answer) renders it again, within its ceiling.
    const answer = await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(answer).toMatchObject({ action: 'CONTINUE', code: 'member-escalated' });
    await autopilot.advance(story, 'nudge');
    expect(requested).toEqual([{ projectId: story, maxCostUsd: expect.any(Number), actor: 'autopilot' }]);
    expect(requested[0]!.maxCostUsd).toBeGreaterThanOrEqual(0.6);
    expect(requested[0]!.maxCostUsd).toBeLessThanOrEqual(5);
    const started = (await events(story, 'AUTOPILOT_ACTION')).at(-1)!;
    expect(started.data).toMatchObject({ action: 'STARTED', step: 'ANIMATION_RENDER' });
    expect(started.message).toMatch(new RegExp(`^Autopilot requested the animated render of storyboard v1 again, as its owner asked after render ${failed} failed \\(ceiling \\$`));

    // Once: the new render is the story's newest, so another look renders nothing more, and the episode is not held again.
    await autopilot.advance(story, 'nudge');
    expect(requested).toHaveLength(1);
    await advance(d, ep.episodeId);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);
  });

  it("does not render it again on a hold the Director cleared itself, nor on a single look; a second failure holds again", async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    await producing(d, ep, profile);
    const [s1] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const story = s1!.storyProjectId!;
    await renderFailed(story);
    const { autopilot, requested } = autopilotFor(ai);
    await autopilot.advance(story, 'ANIMATION_RENDER failed');
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    const hold = (await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!;
    // The Director's own clearing of that hold (as when the story moved on) is no ask to render it.
    const e = await episodeRow(ep.episodeId);
    await db.episode.update({ where: { id: ep.episodeId }, data: { holdReason: null, heldAt: null } });
    await db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: 'EPISODE_RESUMED', message: 'director cleared the hold (test)', data: { episodeId: ep.episodeId, action: 'CONTINUE', candidateKey: null, note: 'the story moved on (test)', kind: 'job-failed', code: 'member-escalated', escalationId: hold.id, by: 'director' } } });
    expect(e.holdReason).not.toBeNull();
    await autopilot.advance(story, 'nudge');
    expect(requested).toEqual([]);

    // The owner's answer to a later hold renders it; that render fails too: a new escalation, and the episode is held again.
    await db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: 'EPISODE_RESUMED', message: 'owner cleared the hold (test)', data: { episodeId: ep.episodeId, action: 'CONTINUE', candidateKey: null, note: null, kind: 'job-failed', code: 'member-escalated', escalationId: hold.id, by: 'owner' } } });
    await autopilot.advance(story, 'nudge');
    expect(requested).toHaveLength(1);
    const again = await db.animationRender.findFirstOrThrow({ where: { projectId: story }, orderBy: { createdAt: 'desc' } });
    await db.job.update({ where: { id: again.jobId! }, data: { status: 'FAILED', attempts: 3, error: 'boom (test)', completedAt: new Date() } });
    await db.animationRender.update({ where: { id: again.id }, data: { status: 'FAILED', error: 'boom (test)' } });
    await autopilot.advance(story, 'ANIMATION_RENDER failed');
    expect((await events(story, 'AUTOPILOT_ACTION')).at(-1)!.message).toMatch(/^The animated render of storyboard v1 failed after 3 tries: boom \(test\)\./);
    expect(requested).toHaveLength(1);
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(2);
  });
});

describe("a story whose render failed, at the first story's stop (KI-510 with PILOT-SAFE-1)", () => {
  it("\"Go on\" on a first-refused hold renders nothing; the failed render's own hold does, with the owner's fix words it was asked with", async () => {
    const ai = new FakeStudioAI();
    const { d } = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    await producing(d, ep, profile);
    const [s1] = await segmentsOf(ep.episodeId, 1, 'STORY');
    const story = s1!.storyProjectId!;
    const p0 = await db.project.findUniqueOrThrow({ where: { id: story } });
    await db.channel.update({ where: { id: p0.channelId! }, data: { autonomyLevel: 'L1' } });
    // Stop 2's "Fix this": the Director rendered story 1 again with the owner's words (first-story.ts applyRenderAgain), and
    // that render failed in its job.
    const r = await rendered(db, story);
    const fixes = { '*': ['The owner watched this story and asked: move the map to the side (test)'] };
    const job = await db.job.create({ data: { projectId: story, type: 'ANIMATION_RENDER', status: 'FAILED', phaseSeq: p0.phaseSeq, attempts: 1, maxAttempts: 3, error: 'boom (test)', completedAt: new Date(), input: { renderId: r.renderId, fixes } } });
    await db.animationRender.update({ where: { id: r.renderId }, data: { status: 'FAILED', assetId: null, jobId: job.id, error: 'boom (test)', estimatedCostUsd: 0.56, createdBy: 'director' } });
    const requested: { fixes?: Record<string, string[]> }[] = [];
    const animation = {
      estimate: async () => ({ blocked: null, totalUsd: 0.6 }),
      render: async (projectId: string, input: { storyboardId: string; version: number; maxCostUsd: number }, actor: string, opts?: { fixes?: Record<string, string[]> }) => {
        requested.push({ ...(opts?.fixes ? { fixes: opts.fixes } : {}) });
        const j = await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: p0.phaseSeq } });
        await db.animationRender.create({ data: { projectId, storyboardId: input.storyboardId, storyboardVersion: input.version, status: 'QUEUED', jobId: j.id, estimatedCostUsd: 0.6, maxCostUsd: input.maxCostUsd, createdBy: actor } });
      },
    };
    const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } } as never);
    const autopilot = new Autopilot({ db, projects: new ProjectService({ db }), judge, voice: {} as never, storyboards: {} as never, animation: animation as never, config: { enabled: true, capUsd: 20, animationCeilingUsd: 5 } });
    await autopilot.advance(story, 'ANIMATION_RENDER failed');
    expect((await events(story, 'AUTOPILOT_ACTION')).at(-1)!.data).toMatchObject({ action: 'ESCALATED', code: 'render-failed' });

    // A first-refused hold (KI-492) answered "Go on": not the failed render's hold, so nothing is rendered.
    const refused = await db.projectEvent.create({
      data: {
        projectId: ep.frameProjectId,
        type: EPISODE_ESCALATED,
        message: 'The Director needs you (config): story K1 cannot be rendered again from here (test)',
        data: { episodeId: ep.episodeId, kind: 'config', code: 'first-refused', key: `first-watch-refused:${story}:${r.storyboardId}`, status: 'PRODUCING', message: 'cannot be rendered again from here (test)', choices: [{ action: 'CONTINUE', label: 'Go on: I fixed it on its page' }] },
      },
    });
    await db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: 'EPISODE_RESUMED', message: 'owner went on (test)', data: { episodeId: ep.episodeId, action: 'CONTINUE', candidateKey: null, note: null, kind: 'config', code: 'first-refused', escalationId: refused.id, by: 'owner' } } });
    await autopilot.advance(story, 'nudge');
    expect(requested).toEqual([]);

    // The failed render's own hold says what "Render it again" does; the owner's answer renders it with the same fixes.
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD' });
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ code: 'member-escalated', choices: [{ action: 'CONTINUE', label: expect.stringMatching(/^Render K\d again \(about \$0\.56\)$/) }] });
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    await autopilot.advance(story, 'nudge');
    expect(requested).toEqual([{ fixes }]);
    expect((await events(story, 'AUTOPILOT_ACTION')).at(-1)!.message).toMatch(/again, as its owner asked after render .+ failed, with the fixes it was asked with \(ceiling/);
  });
});

describe('the render turn (PILOT-DRY)', () => {
  it("nudges the stories waiting for the episode's render turn once no story renders, and not while one does", async () => {
    const ai = new FakeStudioAI();
    const projects = new ProjectService({ db });
    const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } } as never);
    const nudged: string[] = [];
    const d = new EpisodeDirector({ db, projects, judge, scripts: spyScripts(projects).scripts, nudgeMember: (id) => void nudged.push(id) });
    directors.push(d);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    const profile = await voiceProfile(db);
    await producing(d, ep, profile);
    const [s1, s2, s3] = await segmentsOf(ep.episodeId, 1, 'STORY');
    // S1 is rendering; S2 and S3 have their storyboards approved and wait for their turn (their Autopilots held their renders).
    await renderPassed(db, s1!.storyProjectId!);
    await db.project.updateMany({ where: { id: { in: [s2!.storyProjectId!, s3!.storyProjectId!] } }, data: { status: 'STORYBOARD_APPROVED' } });
    const job = await db.job.create({ data: { projectId: s2!.storyProjectId!, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq: 1 } });
    nudged.length = 0;
    await advance(d, ep.episodeId);
    expect(nudged.filter((id) => id === s3!.storyProjectId)).toEqual([]);
    // S2's render ended: the turn is free, and the story still waiting (S3) is nudged at the next look, as is S2 (its render is judged).
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    nudged.length = 0;
    await advance(d, ep.episodeId);
    expect(new Set(nudged)).toEqual(new Set([s2!.storyProjectId!, s3!.storyProjectId!]));
    // A rendered story is not nudged (S1's segment is RENDERED).
    expect(nudged).not.toContain(s1!.storyProjectId);
  });
});
