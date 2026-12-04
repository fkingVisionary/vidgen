import { EPISODE_ESCALATED, EPISODE_RESUMED, EPISODE_STATUS_CHANGED, EpisodeEscalatedData, EpisodeResumedData, EpisodeStatusChangedData } from '@docengine/core';
import { ConflictError, ProjectService } from '@docengine/pipeline';
import { afterEach, describe, expect, it } from 'vitest';
import { researchFailed, researched, scriptApproved, scriptCommission, seedGate1Approved, seedPitching, storyOf, stored, type CandidateSpec } from '../../../../test/fixtures/episode-director.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { DirectorCtx } from './director-ctx.ts';
import { EpisodeDirector } from './director.ts';

/**
 * The EpisodeDirector on a real database (A5b1): its lease across two Directors, its bound of actions, ensureJob across
 * phase runs, a channel that is paused, the status events, an escalation that holds without changing the status, the
 * owner's resume, the sweep, and a closed episode's members. Mock providers and scripted facts: nothing is paid.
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

type Projects = ConstructorParameters<typeof EpisodeDirector>[0]['projects'];

function director(o: { owner?: string; projects?: Projects; nudged?: string[] } = {}): EpisodeDirector {
  const d = new EpisodeDirector({ db, projects: o.projects ?? new ProjectService({ db }), ...(o.owner ? { owner: o.owner } : {}), nudgeMember: (id) => void o.nudged?.push(id) });
  directors.push(d);
  return d;
}

const episodeRow = (id: string) => db.episode.findUniqueOrThrow({ where: { id } });
const events = async (frameProjectId: string, type: string) => db.projectEvent.findMany({ where: { projectId: frameProjectId, type }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const storyProjects = (episodeId: string) => db.project.findMany({ where: { episodeId, kind: 'EPISODE_STORY' }, orderBy: { createdAt: 'asc' } });

describe('the lease', () => {
  it('lets one of two Directors advance an episode: the other is told LEASED and leaves its mark, and nothing is commissioned twice', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const real = new ProjectService({ db });
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let held = false;
    // The first Director stops after its first commission has committed (telling the queue), holding its lease.
    const slow: Projects = {
      createProject: real.createProject.bind(real),
      enqueueJob: real.enqueueJob.bind(real),
      retryJob: real.retryJob.bind(real),
      jobQueued: async () => {
        if (held) return;
        held = true;
        entered();
        await gate;
      },
    };
    const a = director({ owner: 'director-a', projects: slow });
    const b = director({ owner: 'director-b' });
    const first = a.advance(ep.episodeId, 'test');
    await inside;
    const leased = await episodeRow(ep.episodeId);
    expect(leased.leaseOwner).toBe('director-a');
    const other = await b.advance(ep.episodeId, 'test');
    expect(other).toMatchObject({ outcome: 'LEASED', actions: 0 });
    // B's mark: the lease's end moved a millisecond on.
    expect((await episodeRow(ep.episodeId)).leaseUntil!.getTime()).toBe(leased.leaseUntil!.getTime() + 1);
    open();
    expect(await first).toMatchObject({ outcome: 'ADVANCED', actions: 3, status: 'COMMISSIONING', waiting: '3 stories are still in research' });
    expect(await storyProjects(ep.episodeId)).toHaveLength(3);
    expect(await db.job.count({ where: { type: 'RESEARCH' } })).toBe(3);
    const after = await episodeRow(ep.episodeId);
    expect([after.leaseOwner, after.leaseUntil]).toEqual([null, null]);
    // B, once the lease is free: nothing more to do.
    expect(await b.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 0 });
    expect(await storyProjects(ep.episodeId)).toHaveLength(3);
  });

  it("lets a second Director in once a crashed holder's lease has expired, and not before", async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    await db.$executeRaw`UPDATE episodes SET lease_owner = 'crashed', lease_until = now() + interval '1 minute' WHERE id = ${ep.episodeId}::uuid`;
    expect(await director().advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'LEASED' });
    expect(await storyProjects(ep.episodeId)).toHaveLength(0);
    await db.$executeRaw`UPDATE episodes SET lease_owner = 'crashed', lease_until = now() - interval '1 second' WHERE id = ${ep.episodeId}::uuid`;
    expect(await director().advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 3 });
    expect(await storyProjects(ep.episodeId)).toHaveLength(3);
  });

  it('takes at most eight actions per advance; the next advance goes on from there', async () => {
    const twelve: CandidateSpec[] = Array.from({ length: 12 }, (_, i) => ({ title: `Story number ${i + 1}`, subject: `subject ${i + 1}`, era: `${1800 + i * 10}s`, region: `Region ${i + 1}` }));
    const ep = await seedGate1Approved(db, { candidates: twelve, episodeCapUsd: 500 });
    await db.episode.update({ where: { id: ep.episodeId }, data: { storiesTarget: 10 } });
    const d = director();
    d.stop(); // no look owed for later: this test advances by hand
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 8, waiting: null });
    expect(await storyProjects(ep.episodeId)).toHaveLength(8);
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 2, waiting: '10 stories are still in research' });
    expect(await storyProjects(ep.episodeId)).toHaveLength(10);
  });
});

describe('ensureJob', () => {
  it("finds the live job of a type and key whatever its phase run, queues one only when there is none, and refuses in a paused channel", async () => {
    const ep = await seedPitching(db);
    const frame = await db.project.update({ where: { id: ep.frameProjectId }, data: { phaseSeq: 3 } });
    const older = await db.job.create({ data: { projectId: frame.id, type: 'EPISODE_PITCH', status: 'QUEUED', phaseSeq: 1, input: { episodeId: ep.episodeId, mode: 'INITIAL', want: 8 } } });
    const ctx = new DirectorCtx({ db, projects: new ProjectService({ db }) }, ep.episodeId, async () => true);
    const key = { episodeId: ep.episodeId, mode: 'INITIAL' };
    expect(await ctx.ensureJob({ projectId: frame.id, type: 'EPISODE_PITCH', input: { episodeId: ep.episodeId, mode: 'INITIAL', want: 8 }, key })).toEqual({ job: { id: older.id, type: 'EPISODE_PITCH', status: 'QUEUED' }, created: false });
    // Another key (a repitch) is another job.
    const topUp = await ctx.ensureJob({ projectId: frame.id, type: 'EPISODE_PITCH', input: { episodeId: ep.episodeId, mode: 'TOP_UP', want: 4 }, key: { episodeId: ep.episodeId, mode: 'TOP_UP' } });
    expect(topUp).toMatchObject({ created: true, job: { type: 'EPISODE_PITCH', status: 'QUEUED' } });
    expect(await db.job.count({ where: { projectId: frame.id } })).toBe(2);
    // A paused channel: nothing new starts.
    await db.job.updateMany({ where: { projectId: frame.id }, data: { status: 'CANCELLED' } });
    await db.channel.update({ where: { id: ep.channelId }, data: { status: 'PAUSED' } });
    expect(await ctx.ensureJob({ projectId: frame.id, type: 'EPISODE_PITCH', input: { episodeId: ep.episodeId, mode: 'INITIAL', want: 8 }, key })).toEqual({ refused: 'Say What? is paused: nothing new starts in it until it is active again' });
    expect(await db.job.count({ where: { projectId: frame.id } })).toBe(2);
  });
});

describe('holds, escalations and resume', () => {
  it('holds a pitch in a paused channel (config) without queueing it, and pitches once the owner says go on', async () => {
    const ep = await seedPitching(db);
    await db.channel.update({ where: { id: ep.channelId }, data: { status: 'PAUSED' } });
    const d = director();
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', actions: 1, status: 'PITCHING' });
    const row = await episodeRow(ep.episodeId);
    expect(row).toMatchObject({ status: 'PITCHING', holdReason: "config: The Director cannot start the episode's pitch: Say What? is paused: nothing new starts in it until it is active again" });
    expect(await db.job.count()).toBe(0);
    const [escalation] = await events(ep.frameProjectId, EPISODE_ESCALATED);
    expect(EpisodeEscalatedData.parse(escalation!.data)).toMatchObject({ kind: 'config', code: 'cannot-start', status: 'PITCHING', choices: [{ action: 'CONTINUE' }] });
    expect(row.heldAt).toEqual(escalation!.createdAt);
    // Held: the Director does nothing more, and escalates nothing twice.
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', actions: 0 });
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);

    await db.channel.update({ where: { id: ep.channelId }, data: { status: 'ACTIVE' } });
    await expect(ep.episodes.resume(ep.episodeId, { action: 'PROCEED' }, 'owner')).rejects.toThrow(/offers CONTINUE, not PROCEED/);
    const resumed = await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', note: 'The channel is active again.' }, 'owner');
    expect(resumed).toMatchObject({ action: 'CONTINUE', kind: 'config', code: 'cannot-start', status: 'PITCHING', resumedBy: 'owner' });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    const [r] = await events(ep.frameProjectId, EPISODE_RESUMED);
    expect(EpisodeResumedData.parse(r!.data)).toMatchObject({ action: 'CONTINUE', kind: 'config', code: 'cannot-start', escalationId: escalation!.id, note: 'The channel is active again.', by: 'owner' });
    await expect(ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner')).rejects.toThrow(ConflictError);

    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 1, waiting: 'the pitch job is running' });
    const jobs = await db.job.findMany({ where: { projectId: ep.frameProjectId } });
    expect(jobs.map((j) => [j.type, j.status, j.input])).toEqual([['EPISODE_PITCH', 'QUEUED', { episodeId: ep.episodeId, mode: 'INITIAL', want: 8 }]]);
  });

  it("never changes the status with an escalation: a story's failed research holds the episode; go on retries it, replace takes it out", async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    const failedJob = await researchFailed(db, k1, 'ProviderError: the search provider timed out');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', actions: 1, status: 'COMMISSIONING' });
    const row = await episodeRow(ep.episodeId);
    expect(row.status).toBe('COMMISSIONING');
    expect(row.holdReason).toBe('job-failed: The research of K1 "The Lake That Exploded" failed after its retries: ProviderError: the search provider timed out');
    const escalated = EpisodeEscalatedData.parse((await events(ep.frameProjectId, EPISODE_ESCALATED))[0]!.data);
    expect(escalated).toMatchObject({ kind: 'job-failed', code: 'job-failed', key: `research-failed:${failedJob}`, status: 'COMMISSIONING', choices: [{ action: 'CONTINUE', label: 'Retry its research' }, { action: 'REPLACE', candidateKey: 'K1' }] });
    // No status change was recorded by the escalation.
    expect((await events(ep.frameProjectId, EPISODE_STATUS_CHANGED)).map((e) => EpisodeStatusChangedData.parse(e.data).to)).toEqual(['PITCHING', 'PITCHED', 'COMMISSIONING']);

    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 1, waiting: '3 stories are still in research' });
    const research = await db.job.findMany({ where: { projectId: k1, type: 'RESEARCH' }, orderBy: { createdAt: 'asc' } });
    expect(research.map((j) => j.status)).toEqual(['FAILED', 'QUEUED']);
    expect((await db.project.findUniqueOrThrow({ where: { id: k1 } })).status).toBe('RESEARCHING');

    // It fails again: this time the owner replaces it.
    await researchFailed(db, k1, 'ProviderError: the search provider timed out again');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD' });
    await expect(ep.episodes.resume(ep.episodeId, { action: 'REPLACE', candidateKey: 'K2' }, 'owner')).rejects.toThrow(/offers CONTINUE, REPLACE K1, not REPLACE K2/);
    const replaced = await ep.episodes.resume(ep.episodeId, { action: 'REPLACE', candidateKey: 'K1', note: 'Try another story.' }, 'owner');
    expect(replaced.replaced).toBe('K1');
    expect((await db.episodeCandidate.findUniqueOrThrow({ where: { id: ep.candidates.K1! } })).status).toBe('REJECTED');
    expect((await db.project.findUniqueOrThrow({ where: { id: k1 } })).archivedAt).toBeInstanceOf(Date);
    const ledger = await db.commissioningDecision.findMany({ where: { episodeId: ep.episodeId, decisionKey: { startsWith: 'replace:' } } });
    expect(ledger.map((l) => [l.decisionKey, l.stage, l.outcome, l.decidedBy])).toEqual([[`replace:${replaced.eventId}:K1`, 'RESEARCH', 'REJECTED', 'owner']]);
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 1 });
    expect((await db.episodeCandidate.findUniqueOrThrow({ where: { id: ep.candidates.K4! } })).status).toBe('RESEARCHING');
    expect((await episodeRow(ep.episodeId)).replacementsUsed).toBe(1);
  });

  it("refuses to resume a weak pitch's hold (Gate 1 decides it) and an episode that is not held", async () => {
    const ep = await seedGate1Approved(db, { undecided: true });
    await expect(ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner')).rejects.toThrow(/is not held/);
    await db.episode.update({ where: { id: ep.episodeId }, data: { holdReason: 'pitch: the pitch lacks variety', heldAt: new Date() } });
    await expect(ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner')).rejects.toThrow(/held for its pitch: Gate 1 decides it/);
  });
});

describe('the status events', () => {
  it('writes one EPISODE_STATUS_CHANGED for every transition, from the pitch to ORDERING, and nudges the open members at each of its own', async () => {
    const nudged: string[] = [];
    const ep = await seedGate1Approved(db, { stories: 3, first: ['K3'] });
    const d = director({ nudged });
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K3', 'K1', 'K2']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', status: 'SCRIPTING', waiting: '0 of 3 scripts are approved' });
    for (const key of ['K1', 'K2', 'K3']) await scriptApproved(db, await storyOf(db, ep.episodeId, key));
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', status: 'ORDERING', waiting: 'the episode is ordering: its step is not built yet (A5b2)' });

    const changes = (await events(ep.frameProjectId, EPISODE_STATUS_CHANGED)).map((e) => EpisodeStatusChangedData.parse(e.data));
    expect(changes.map((c) => [c.from, c.to, c.by])).toEqual([
      [null, 'PITCHING', 'owner'],
      ['PITCHING', 'PITCHED', 'pitch'],
      ['PITCHED', 'COMMISSIONING', 'owner'],
      ['COMMISSIONING', 'SCRIPTING', 'director'],
      ['SCRIPTING', 'ORDERING', 'director'],
    ]);
    const stories = (await storyProjects(ep.episodeId)).map((p) => p.id);
    // At each of its transitions, the frame and every open story were nudged.
    expect(nudged.filter((id) => id === ep.frameProjectId)).toHaveLength(2);
    for (const id of stories) expect(nudged.filter((n) => n === id)).toHaveLength(2);
  });
});

describe('the sweep', () => {
  it('advances the episodes that are open and free, and skips one another Director holds and one that is closed', async () => {
    const free = await seedGate1Approved(db, { stories: 3 });
    const leased = await seedGate1Approved(db, { stories: 3 });
    const denied = await seedGate1Approved(db, { stories: 3, undecided: true });
    await denied.episodes.decide(denied.episodeId, { decision: 'DENY', reason: 'Not this theme (test).' }, 'owner');
    await db.$executeRaw`UPDATE episodes SET lease_owner = 'elsewhere', lease_until = now() + interval '1 minute' WHERE id = ${leased.episodeId}::uuid`;
    const before = await episodeRow(leased.episodeId);
    const d = director();
    expect(await d.sweep()).toBe(1);
    expect(await storyProjects(free.episodeId)).toHaveLength(3);
    expect(await storyProjects(leased.episodeId)).toHaveLength(0);
    // Not even marked: the sweep does not ask for a lease that is taken.
    expect((await episodeRow(leased.episodeId)).leaseUntil).toEqual(before.leaseUntil);
    expect((await episodeRow(denied.episodeId)).status).toBe('DENIED');
    expect(d.sweepRunning).toBe(false);
    d.start();
    expect(d.sweepRunning).toBe(true);
    d.stop();
    expect(d.sweepRunning).toBe(false);
  });

  it("archives a rejected episode's member projects, except a story already in the channel's catalogue", async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const [k1, k2, k3] = await Promise.all(['K1', 'K2', 'K3'].map((k) => storyOf(db, ep.episodeId, k)));
    const ids = { dossierId: k1!, storyId: k1!, scriptId: k1!, voiceAssemblyId: k1!, storyboardId: k1!, animationRenderId: k1! };
    await db.catalogueStory.create({ data: { channelId: ep.channelId, projectId: k1!, storyKey: 'the-lake-that-exploded', title: 'The Lake That Exploded', subject: 'science', era: '1980s', region: 'Cameroon', tone: 'TRAGEDY', ...ids, durationMs: 300_000, originalEpisodeId: ep.episodeId, commissionScore: 8.6 } });
    await db.episode.update({ where: { id: ep.episodeId }, data: { status: 'REJECTED' } });
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 1, status: 'REJECTED', waiting: 'the episode is rejected: nothing more is made' });
    const archived = async (id: string) => (await db.project.findUniqueOrThrow({ where: { id } })).archivedAt !== null;
    expect([await archived(ep.frameProjectId), await archived(k1!), await archived(k2!), await archived(k3!)]).toEqual([true, false, true, true]);
    // Nothing left for the sweep: a closed episode whose members are archived is not looked at again.
    expect(await d.sweep()).toBe(0);
  });
});
