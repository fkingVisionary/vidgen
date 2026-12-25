import { EPISODE_ESCALATED, EPISODE_STATUS_CHANGED, EpisodeEscalatedData, EpisodeStatusChangedData } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { afterEach, describe, expect, it } from 'vitest';
import { seedGate1Approved, type CandidateSpec } from '../../../../test/fixtures/episode-director.ts';
import { narrated, scriptedEpisode, voiceProfile, withinCap } from '../../../../test/fixtures/episode-production.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { memberHold } from '../autopilot.ts';
import { Judge } from '../judge.ts';
import { FakeStudioAI } from '../testing.ts';
import { loadSnapshot, type DirectorCtx } from './director-ctx.ts';
import { EpisodeDirector } from './director.ts';
import { EPISODE_ORDER_OVERRIDDEN, EPISODE_ORDER_PROPOSED, EPISODE_ORDER_SENT_BACK, EPISODE_RUNTIME_CHECKED, loadProductionView } from './production-facts.ts';
import { applyOrdering } from './steps/ordering.ts';

/**
 * ORDERING on a real database (A5b2): the running order written whole (v1, then v2 on a send-back, the order before it
 * superseded: one active version), the ESTIMATE check recorded once, the Judge asked once per artifact even when two
 * Directors advance at once, the send-backs counted until the order is held for the owner (rounds-exhausted), the
 * owner's go-on, PASS to NARRATING, and no story narrated before it. KI-280: an order the Judge sent back is never
 * written again nor judged again; when code has no other order the rules allow, the owner is asked at once
 * (no-other-order), as in the owner's pilot (three money stories). A scripted Judge and hand-written facts: nothing is
 * paid. After every advance the episode has committed no more than its cap.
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

function director(ai: FakeStudioAI, o: { owner?: string } = {}): EpisodeDirector {
  const projects = new ProjectService({ db });
  const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } } as never);
  const d = new EpisodeDirector({ db, projects, judge, scripts: projects, ...(o.owner ? { owner: o.owner } : {}) });
  directors.push(d);
  return d;
}

/**
 * The owner's pilot: three money stories (one subject), each of its own century and region: the Hanoi rat bounty
 * (1902), Diocletian's price edict (301 AD) and the Kipper- und Wipperzeit (the 1620s). Every order of them puts two
 * money stories side by side (rule 4), so the Judge's own order is always refused.
 */
const PILOT: CandidateSpec[] = [
  { title: 'The Hanoi Rat Bounty', subject: 'economics', era: '1902', region: 'Vietnam, Hanoi', tone: 'ABSURD', score: 8.4 },
  { title: "Diocletian's Price Edict", subject: 'economics', era: '301 AD', region: 'Roman Empire', tone: 'SCANDAL', score: 8.2 },
  { title: 'The Kipper- und Wipperzeit', subject: 'economics', era: '1620s', region: 'Holy Roman Empire', tone: 'ABSURD', score: 8.0 },
  { title: 'The Tulip Crash', subject: 'economics', era: '17th century', region: 'Dutch Republic', tone: 'SCANDAL', score: 7.6 },
];

/** Three stories of three subjects, centuries and regions: every order of them keeps the rules (Judge's orders taken). */
const VARIED: CandidateSpec[] = [
  { title: 'The Dancing Plague', subject: 'medicine', era: '16th century', region: 'Holy Roman Empire, Strasbourg', tone: 'MYSTERY' },
  { title: 'The Gate to Hell', subject: 'geography', era: '1970s', region: 'Turkmenistan', tone: 'WONDER' },
  { title: 'The Molasses Wave', subject: 'history', era: '1910s', region: 'United States, Boston', tone: 'ABSURD' },
];

const events = (projectId: string, type: string) => db.projectEvent.findMany({ where: { projectId, type }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const episodeRow = (id: string) => db.episode.findUniqueOrThrow({ where: { id } });

async function advance(d: EpisodeDirector, episodeId: string) {
  const r = await d.advance(episodeId, 'test');
  await withinCap(db, episodeId);
  return r;
}

describe('ORDERING', () => {
  it("holds the owner's pilot at once when the Judge sends it back and code has no other order (KI-280): one Judge call, then PROCEED → NARRATING", async () => {
    const ai = new FakeStudioAI();
    const d = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await scriptedEpisode(db, d, ep);
    // The Judge sends v1 back with its own order, then would pass anything: it is never asked a second time.
    ai.judgements.EPISODE = [{ verdict: 'SEND_BACK', score: 6, summary: 'Open on the edict (test).', fixes: [{ instruction: 'S2,S1,S3', target: 'order' }] }, { score: 9 }];
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'ORDERING' });
    expect(ai.judgePrompts.EPISODE).toHaveLength(1);
    // The digest states the one subject as a fact no order avoids, and the runtime as computed.
    expect(ai.judgePrompts.EPISODE![0]).toMatch(/no order the opener and closer rules allow keeps them apart/);
    expect(ai.judgePrompts.EPISODE![0]).toMatch(/Runtime \(computed by code; a fact\): estimated 1101\.5 s/);

    // Its order (K2, K1, K3) puts the two ABSURD money stories side by side (+5): refused; code's order with it as the
    // tiebreak is v1 again, the order the Judge just sent back. No v2 is written; the owner is asked at once.
    const e = await episodeRow(ep.episodeId);
    expect(e.orderVersion).toBe(1);
    expect(e.holdReason).toMatch(
      /^order: All three stories are about economics, so two of them must sit side by side; the Judge would prefer they did not \(it sent running order v1 back: Open on the edict \(test\)\)\. Its own order \(K2, K1, K3\) was refused: .*K1.* and .*K3.* are two similar stories side by side \(\+5: .*\)\. Go on with this order, or replace a story$/,
    );
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'order', code: 'no-other-order' });
    expect(held.choices.map((c) => [c.action, c.candidateKey ?? null])).toEqual([
      ['PROCEED', null],
      ['REPLACE', 'K1'],
      ['REPLACE', 'K2'],
      ['REPLACE', 'K3'],
    ]);
    expect(await db.episodeSegment.count({ where: { episodeId: ep.episodeId, orderVersion: { not: 1 } } })).toBe(0);
    expect(await events(ep.frameProjectId, EPISODE_ORDER_SENT_BACK)).toEqual([]);
    expect(await db.job.count({ where: { type: 'VOICE', project: { episodeId: ep.episodeId } } })).toBe(0);
    // A look again changes nothing and asks nobody.
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'ORDERING' });
    expect(ai.judgePrompts.EPISODE).toHaveLength(1);

    // The owner goes on with v1: the override is recorded (with the judgement it answers) and the stories are narrated.
    await ep.episodes.resume(ep.episodeId, { action: 'PROCEED' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING' });
    expect((await events(ep.frameProjectId, EPISODE_ORDER_OVERRIDDEN)).map((x) => x.data)).toEqual([expect.objectContaining({ orderVersion: 1, by: 'owner' })]);
    expect(ai.judgePrompts.EPISODE).toHaveLength(1);
    const judgements = await db.judgement.findMany({ where: { projectId: ep.frameProjectId, gate: 'EPISODE' } });
    expect(judgements.map((j) => [j.verdict, j.artifactVersion])).toEqual([['SEND_BACK', 1]]);
    const changes = (await events(ep.frameProjectId, EPISODE_STATUS_CHANGED)).map((x) => EpisodeStatusChangedData.parse(x.data));
    expect(changes.at(-1)).toMatchObject({ from: 'ORDERING', to: 'NARRATING' });
  });

  it("writes v2 on the Judge's send-back when its order gives code another one (v1 superseded: one active version), and goes to NARRATING on PASS", async () => {
    const ai = new FakeStudioAI();
    const d = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await scriptedEpisode(db, d, ep);
    ai.judgements.EPISODE = [{ verdict: 'SEND_BACK', score: 6, summary: 'Close on the edict (test).', fixes: [{ instruction: 'K3,K2,K1', target: 'order' }] }, { score: 9 }];
    const r = await advance(d, ep.episodeId);
    expect(r).toMatchObject({ status: 'NARRATING' });

    const segments = await db.episodeSegment.findMany({ where: { episodeId: ep.episodeId }, orderBy: [{ orderVersion: 'asc' }, { position: 'asc' }] });
    expect([...new Set(segments.map((s) => s.orderVersion))]).toEqual([1, 2]);
    expect(segments.filter((s) => s.orderVersion === 1).every((s) => s.status === 'SUPERSEDED')).toBe(true);
    expect(segments.filter((s) => s.orderVersion === 2).every((s) => s.status === 'PLANNED')).toBe(true);
    expect((await episodeRow(ep.episodeId)).orderVersion).toBe(2);
    // The Judge's order still has two money stories side by side (every order of the pilot has): refused, and code's
    // order with it as the tiebreak is the other order of the lowest penalty: K3, K2, K1, not v1 again.
    const keyOf = new Map((await db.episodeCandidate.findMany({ where: { episodeId: ep.episodeId } })).map((c) => [c.id, c.candidateKey]));
    const storiesOf = (v: number) => segments.filter((s) => s.orderVersion === v && s.role === 'STORY').map((s) => keyOf.get(s.candidateId!));
    expect(storiesOf(1)).toEqual(['K1', 'K2', 'K3']);
    expect(storiesOf(2)).toEqual(['K3', 'K2', 'K1']);
    expect((await events(ep.frameProjectId, EPISODE_ORDER_PROPOSED)).at(-1)!.message).toMatch(/^Running order v2 written \(S1 K3, S2 K2, S3 K1; estimated 1101\.5 s, penalty 6\), v1 superseded: the Judge sent running order v1 back: Close on the edict \(test\)\. \(its order did not keep the rules: .*code's order with it as the tiebreak\)$/);
    expect((await events(ep.frameProjectId, EPISODE_ORDER_PROPOSED)).map((e) => (e.data as { orderVersion: number }).orderVersion)).toEqual([1, 2]);
    const sentBack = (await events(ep.frameProjectId, EPISODE_ORDER_SENT_BACK)).map((e) => e.data as { by: string; judgedOrder: string[] });
    expect(sentBack.map((x) => x.by)).toEqual(['judge']);
    expect(sentBack[0]!.judgedOrder.map((k) => k.split('@')[0])).toEqual(['K1', 'K2', 'K3']);
    // One ESTIMATE check per order version; one judgement per artifact.
    const checks = (await events(ep.frameProjectId, EPISODE_RUNTIME_CHECKED)).map((e) => e.data as { stage: string; orderVersion: number; action: string });
    expect(checks.map((c) => [c.stage, c.orderVersion, c.action])).toEqual([
      ['ESTIMATE', 1, 'IN_WINDOW'],
      ['ESTIMATE', 2, 'IN_WINDOW'],
    ]);
    const judgements = await db.judgement.findMany({ where: { projectId: ep.frameProjectId, gate: 'EPISODE' }, orderBy: { createdAt: 'asc' } });
    expect(judgements.map((j) => [j.verdict, j.artifactVersion])).toEqual([
      ['SEND_BACK', 1],
      ['PASS', 2],
    ]);
    expect(new Set(judgements.map((j) => j.artifactId)).size).toBe(2);

    const changes = (await events(ep.frameProjectId, EPISODE_STATUS_CHANGED)).map((e) => EpisodeStatusChangedData.parse(e.data));
    expect(changes.at(-1)).toMatchObject({ from: 'ORDERING', to: 'NARRATING', by: 'director', reason: 'The Judge passed running order v2 (9.0/10): the 3 stories are narrated now' });
  });

  it('never writes nor judges again an order the Judge sent back (KI-280): v2, then a send-back that leads to v1 again holds at once', async () => {
    const ai = new FakeStudioAI();
    const d = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await scriptedEpisode(db, d, ep);
    ai.judgements.EPISODE = [
      { verdict: 'SEND_BACK', score: 6, summary: 'Close on the edict (test).', fixes: [{ instruction: 'K3,K2,K1', target: 'order' }] },
      { verdict: 'SEND_BACK', score: 6, summary: 'Back to the bounty first (test).', fixes: [{ instruction: 'K1,K2,K3', target: 'order' }] },
      { score: 9 },
    ];
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'ORDERING' });
    expect(ai.judgePrompts.EPISODE).toHaveLength(2);
    const e = await episodeRow(ep.episodeId);
    expect(e.orderVersion).toBe(2);
    expect(e.holdReason).toMatch(/^order: All three stories are about economics, so two of them must sit side by side; the Judge would prefer they did not \(it sent running order v2 back: Back to the bounty first \(test\)\)\. Its own order \(K1, K2, K3\) was refused: .*\. Go on with this order, or replace a story$/);
    expect(await db.episodeSegment.count({ where: { episodeId: ep.episodeId, orderVersion: 3 } })).toBe(0);
    expect(EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data)).toMatchObject({ code: 'no-other-order', numbers: { roundsUsed: 1 } });
  });

  it('asks the Judge once for one artifact when two Directors advance at once, and not again on a replay', async () => {
    const ai = new FakeStudioAI();
    const a = director(ai, { owner: 'director-a' });
    const b = director(ai, { owner: 'director-b' });
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    await scriptedEpisode(db, a, ep);
    // The Judge sends back without an order, then never answers again: the hold proves nobody asked a second time.
    ai.judgements.EPISODE = [{ verdict: 'ESCALATE', score: 5, summary: 'Cannot decide (test).' }];
    const both = await Promise.all([a.advance(ep.episodeId, 'test'), b.advance(ep.episodeId, 'test')]);
    await withinCap(db, ep.episodeId);
    expect(both.map((r) => r.outcome).sort()).toEqual(['HELD', 'LEASED']);
    await a.advance(ep.episodeId, 'test');
    await b.advance(ep.episodeId, 'test');
    expect(ai.judgePrompts.EPISODE).toHaveLength(1);
    const judgements = await db.judgement.findMany({ where: { projectId: ep.frameProjectId, gate: 'EPISODE' } });
    expect(judgements).toHaveLength(1);
    const e = await episodeRow(ep.episodeId);
    expect(e).toMatchObject({ status: 'ORDERING' });
    expect(e.holdReason).toMatch(/^order: The Judge did not decide running order v1/);
    // No story is narrated while the order is held: their Autopilot holds them at their approved scripts.
    for (const p of await db.project.findMany({ where: { episodeId: ep.episodeId, kind: 'EPISODE_STORY' } })) {
      expect(memberHold({ kind: 'EPISODE_STORY', status: p.status, episode: { status: e.status }, candidate: { status: 'ACCEPTED' } })).toMatch(/stories are narrated once the running order has passed/);
    }
    expect(await db.job.count({ where: { type: 'VOICE', project: { episodeId: ep.episodeId } } })).toBe(0);
  });

  it('holds the order (rounds-exhausted) when its send-backs are used, with typed choices, and goes on when the owner says so', async () => {
    const ai = new FakeStudioAI();
    const d = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: VARIED });
    await scriptedEpisode(db, d, ep);
    // Code's v1 keeps the two 20th-century stories (K2, K3) apart; the Judge's orders keep the rules and are new orders.
    const back = (order: string) => ({ verdict: 'SEND_BACK' as const, score: 6, summary: 'Still flat (test).', fixes: [{ instruction: order, target: 'order' }] });
    ai.judgements.EPISODE = [back('K1,K2,K3'), back('K2,K3,K1'), back('K3,K2,K1')];
    // Eight actions an advance: the third order's verdict comes on the second.
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'ORDERING' });
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'ORDERING' });
    const e = await episodeRow(ep.episodeId);
    expect(e.orderVersion).toBe(3);
    expect(e.holdReason).toMatch(/^order: The Judge sent running order v3 back again and its 2 send-backs are used: Still flat \(test\)\./);
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'order', code: 'rounds-exhausted' });
    // The choices follow the order in force (v3: the Judge's second order, taken as it is).
    expect(held.choices.map((c) => [c.action, c.candidateKey ?? null])).toEqual([
      ['PROCEED', null],
      ['REPLACE', 'K2'],
      ['REPLACE', 'K3'],
      ['REPLACE', 'K1'],
    ]);
    expect(await db.job.count({ where: { type: 'VOICE', project: { episodeId: ep.episodeId } } })).toBe(0);

    // The owner goes on with v3: the Director records the override and narrates.
    await ep.episodes.resume(ep.episodeId, { action: 'PROCEED' }, 'owner');
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING' });
    expect((await events(ep.frameProjectId, EPISODE_ORDER_OVERRIDDEN)).map((x) => x.data)).toEqual([expect.objectContaining({ orderVersion: 3, by: 'owner' })]);
    expect(ai.judgePrompts.EPISODE).toHaveLength(3);
  });

  it('skips a standby the budget does not cover (Q2), recorded, with no hold, and goes on to the Judge', async () => {
    const ai = new FakeStudioAI();
    const d = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: PILOT });
    // 3 × 270 s + 111.5 s (the pilot's frame with SW-033's opening) = 921.5 s: inside 15–21.5 min and inside its standby band.
    const stories = await scriptedEpisode(db, d, ep, { sec: { K1: 270, K2: 270, K3: 270 } });
    expect(Object.keys(stories)).toEqual(['K1', 'K2', 'K3']);
    expect(await advance(d, ep.episodeId)).toMatchObject({ status: 'NARRATING' });
    const checks = (await events(ep.frameProjectId, EPISODE_RUNTIME_CHECKED)).map((e) => e.data as { action: string; standby: string | null; totalSec: number });
    expect(checks).toEqual([expect.objectContaining({ action: 'STANDBY', standby: 'budget', totalSec: 921.5 })]);
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.episodeId, status: 'STANDBY' } })).toBe(0);
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toEqual([]);
  });

  it('the Judge drops a story that is not made, and never one that is (KI-968): the owner is asked, above L0 too', async () => {
    const back = (key: string) => ({ verdict: 'SEND_BACK' as const, score: 5, summary: 'It repeats the opener (test).', fixes: [{ instruction: 'It repeats the opener (test).', target: `story:${key}` }] });
    const ai = new FakeStudioAI();
    const d = director(ai);
    const ep = await seedGate1Approved(db, { stories: 3, candidates: VARIED });
    const stories = await scriptedEpisode(db, d, ep);
    // K1 was narrated before the order was looked at, as the owner's first story is.
    await narrated(db, stories.K1!, 300_000, await voiceProfile(db));
    ai.judgements.EPISODE = [back('K1'), { score: 9 }];
    expect(await advance(d, ep.episodeId)).toMatchObject({ outcome: 'HELD', status: 'ORDERING' });
    expect(ai.judgePrompts.EPISODE![0]).toMatch(/Already made and paid for: S\d \(K1\)\./);
    const held = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED)).at(-1)!.data);
    expect(held).toMatchObject({ kind: 'order', code: 'judge-escalated', key: expect.stringMatching(/^order-rounds:/) });
    expect(held.choices.map((c) => c.candidateKey ?? c.action).sort()).toEqual(['K2', 'K3', 'PROCEED']);
    expect(await events(ep.frameProjectId, EPISODE_ORDER_SENT_BACK)).toEqual([]);
    expect(await db.project.findUniqueOrThrow({ where: { id: stories.K1! } })).toMatchObject({ archivedAt: null, status: 'VOICE_COMPLETE' });

    // A drop decided on a look before the story was finished is refused where it is written, and changes nothing.
    await db.episode.update({ where: { id: ep.episodeId }, data: { holdReason: null, heldAt: null } });
    const snap = (await loadSnapshot(db, ep.episodeId))!;
    const before = { ...snap, members: snap.members.map((m) => ({ ...m, status: 'SCRIPT_APPROVED' as const, made: false })) };
    const drop = (key: string) => ({ kind: 'DROP_FOR_JUDGE' as const, judgementId: 'jud', candidateKey: key, reason: 'It repeats the opener (test).' });
    const view = await loadProductionView(db, snap);
    const x = { view, content: new Map(), artifact: null, judgement: null };
    expect(await applyOrdering({ db } as DirectorCtx, before, drop('K1'), x)).toEqual({ wait: 'K1 stays in the episode: it is already made, or only its owner takes it out' });
    // So is any story's once the channel is at L0.
    await db.channel.update({ where: { id: ep.channelId }, data: { autonomyLevel: 'L0' } });
    expect(await applyOrdering({ db } as DirectorCtx, before, drop('K2'), x)).toEqual({ wait: 'K2 stays in the episode: it is already made, or only its owner takes it out' });
    expect(await db.project.count({ where: { episodeId: ep.episodeId, archivedAt: { not: null } } })).toBe(0);
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.episodeId, status: 'ACCEPTED' } })).toBe(3);
  });
});
