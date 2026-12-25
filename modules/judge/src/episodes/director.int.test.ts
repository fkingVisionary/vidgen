import { EPISODE_ESCALATED, EPISODE_RESUMED, EPISODE_STATUS_CHANGED, EpisodeEscalatedData, EpisodeResumedData, EpisodeStatusChangedData } from '@docengine/core';
import { ConflictError, ProjectService } from '@docengine/pipeline';
import { afterEach, describe, expect, it } from 'vitest';
import { researchFailed, researched, scriptApproved, scriptCommission, seedGate1Approved, seedPitching, storyOf, stored, type CandidateSpec } from '../../../../test/fixtures/episode-director.ts';
import { seedEpisodeFrame } from '../../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { EPISODE_BUDGET_GRANTED, committedUsd, grantsFor } from './budget.ts';
import { DirectorCtx } from './director-ctx.ts';
import { EpisodeDirector, type EpisodeDirectorDeps } from './director.ts';
import { EpisodeService } from './service.ts';
import type { AnyHandler } from './steps/index.ts';

/**
 * The EpisodeDirector on a real database (A5b1): its lease across two Directors, its bound of actions, ensureJob across
 * phase runs, a channel that is paused, the status events, an escalation that holds without changing the status, the
 * owner's resume, a finished story rewound by hand, the sweep (held episodes skipped, every open one reached past its
 * limit, a step that keeps failing held), and a closed episode's members. Mock providers and scripted facts: nothing
 * is paid.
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

function director(o: { owner?: string; projects?: Projects; nudged?: string[]; handlers?: EpisodeDirectorDeps['handlers']; sweepLimit?: number; scripts?: EpisodeDirectorDeps['scripts'] } = {}): EpisodeDirector {
  const d = new EpisodeDirector({
    db,
    projects: o.projects ?? new ProjectService({ db }),
    ...(o.scripts ? { scripts: o.scripts } : {}),
    ...(o.owner ? { owner: o.owner } : {}),
    ...(o.handlers ? { handlers: o.handlers } : {}),
    ...(o.sweepLimit ? { sweepLimit: o.sweepLimit } : {}),
    nudgeMember: (id) => void o.nudged?.push(id),
  });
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

  it('keeps a nudge that comes between the snapshot and a renewal before a paid call: another pass looks', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const b = director({ owner: 'director-b' });
    const looks: string[] = [];
    // A COMMISSIONING step that renews the lease inside its apply (as before a paid call), after B was told LEASED.
    const renewing: AnyHandler = {
      decide: () => {
        looks.push(`look ${looks.length + 1}`);
        return looks.length === 1 ? { kind: 'act', action: 'renew', why: 'a paid call (test)' } : { kind: 'wait', why: 'nothing more (test)' };
      },
      apply: async (ctx) => {
        expect(await b.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'LEASED' });
        expect(await ctx.renewLease()).toBe(true);
        return { wait: 'renewed (test)' };
      },
    };
    const a = director({ owner: 'director-a', handlers: { COMMISSIONING: renewing } });
    // B's mark survives A's renewal: A's release fails, so A looks again in a second pass before it lets go.
    expect(await a.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', status: 'COMMISSIONING', waiting: 'nothing more (test)' });
    expect(looks).toEqual(['look 1', 'look 2']);
    const after = await episodeRow(ep.episodeId);
    expect([after.leaseOwner, after.leaseUntil]).toEqual([null, null]);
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

describe('a finished story rewound by hand', () => {
  it('holds the episode (order, hold) for the owner, once per rewind; their go on leaves the story as it was rendered', async () => {
    const f = await seedEpisodeFrame(db, { stories: 3 });
    const [one, two] = f.stories as [(typeof f.stories)[number], (typeof f.stories)[number]];
    const d = director({ scripts: new ProjectService({ db }) });
    // Both stories finished: their segments are rendered. Story two is where its render left it; story one was rewound
    // by a person on its own project to its script gate (not reopened by its Director).
    await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, storyProjectId: { in: [one.projectId, two.projectId] } }, data: { status: 'RENDERED' } });
    await db.project.update({ where: { id: two.projectId }, data: { status: 'STORYBOARD_APPROVED' } });
    await db.project.update({ where: { id: one.projectId }, data: { status: 'SCRIPT_REVIEW', phaseSeq: { increment: 1 } } });
    const phaseSeq = (await db.project.findUniqueOrThrow({ where: { id: one.projectId } })).phaseSeq;

    expect(await d.advance(f.episodeId, 'test')).toMatchObject({ outcome: 'HELD', actions: 1, status: 'PRODUCING' });
    const [held] = (await events(f.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));
    expect(held).toMatchObject({ kind: 'order', code: 'hold', key: `story-rewound:${one.projectId}:${phaseSeq}`, status: 'PRODUCING', choices: [{ action: 'CONTINUE', label: 'Go on with the story as it was rendered' }, { action: 'REOPEN', label: 'Reopen the story: make its render again from where it was rewound' }] });
    expect((await episodeRow(f.episodeId)).holdReason).toMatch(/^order: Story P1 "[^"]+" was rewound by hand on its own project to before its render, but it is rendered in the episode's running order: /);
    expect((await episodeRow(f.episodeId)).status).toBe('PRODUCING');

    await new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 20 }).resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await d.advance(f.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', status: 'PRODUCING', waiting: "2 of 3 stories are rendered (S3 is not yet); the frame's script for running order v1 is being written" });
    expect(await events(f.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);
    // Rewound again (a new phase run): held again.
    await db.project.update({ where: { id: one.projectId }, data: { status: 'STORY_REVIEW', phaseSeq: { increment: 1 } } });
    expect(await d.advance(f.episodeId, 'test')).toMatchObject({ outcome: 'HELD' });
    expect(await events(f.frameProjectId, EPISODE_ESCALATED)).toHaveLength(2);
  });
});

describe("a story its Autopilot escalated (PILOT-DRY)", () => {
  it("holds the episode with the story and the Autopilot's words, once; clears it itself when the story is decided on its page", async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K1', 'K2', 'K3']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', status: 'SCRIPTING', waiting: '0 of 3 scripts are approved' });
    for (const key of ['K1', 'K3']) await scriptApproved(db, await storyOf(db, ep.episodeId, key));
    // K2's script was sent back as often as it may be: its Autopilot escalated it on the story's own project, where nothing the owner sees reads it.
    const k2 = await storyOf(db, ep.episodeId, 'K2');
    await db.project.update({ where: { id: k2 }, data: { status: 'SCRIPT_REVIEW', statusChangedAt: new Date(Date.now() - 60_000) } });
    const message = 'Judge would send Script v3 "A story (test)" back again, but it has been sent back 2 time(s) already (the limit is 2): it is yours now — the script runs 1:20 of its 5:30';
    const ev = await db.projectEvent.create({ data: { projectId: k2, type: 'AUTOPILOT_ACTION', message, data: { action: 'ESCALATED', gate: 'SCRIPT', judgementId: null, status: 'SCRIPT_REVIEW', level: 'L1', code: 'rounds-exhausted' } } });

    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    const [held] = (await events(ep.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));
    expect(held).toMatchObject({ kind: 'config', code: 'member-escalated', key: `member-escalated:${k2}:${ev.id}`, status: 'SCRIPTING', choices: [{ action: 'CONTINUE' }, { action: 'REPLACE', candidateKey: 'K2' }] });
    expect(held!.message).toContain('waits for you at the script: its Autopilot escalated it (rounds-exhausted). Judge would send Script v3');
    expect((await episodeRow(ep.episodeId)).holdReason).toMatch(/^config: Story K2 "[^"]+" waits for you at the script/);
    // Looked at again while held: nothing more.
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', actions: 0 });
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);

    // The owner approves the script on the story's own page: the Director finds the hold answered, clears it, and goes on.
    await scriptApproved(db, k2);
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'ORDERING' });
    const [cleared] = (await events(ep.frameProjectId, EPISODE_RESUMED)).map((e) => EpisodeResumedData.parse(e.data));
    expect(cleared).toMatchObject({ action: 'CONTINUE', by: 'director', code: 'member-escalated', note: 'K2 moved on since its Autopilot escalated it (it is SCRIPT_APPROVED)' });
  });

  it("nudges every open project's Autopilot when the owner goes on (the step it could not start is tried again), and holds for the next story", async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K1', 'K2', 'K3']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    await d.advance(ep.episodeId, 'test');
    const [k1, k2] = [await storyOf(db, ep.episodeId, 'K1'), await storyOf(db, ep.episodeId, 'K2')];
    for (const p of [k1, k2]) {
      await db.project.update({ where: { id: p }, data: { status: 'STORY_REVIEW', statusChangedAt: new Date(Date.now() - 60_000) } });
      await db.projectEvent.create({ data: { projectId: p, type: 'AUTOPILOT_ACTION', message: 'The autopilot could not start the next step in STORY_REVIEW: the voice profile is for another provider', data: { action: 'ESCALATED', gate: null, judgementId: null, status: 'STORY_REVIEW', level: 'L1', code: 'cannot-start' } } });
    }
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD' });
    const nudged: string[] = [];
    const service = new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 20, nudgeMember: (id) => void nudged.push(id) });
    const r = await service.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(r).toMatchObject({ action: 'CONTINUE', code: 'member-escalated' });
    const open = [ep.frameProjectId, ...(await storyProjects(ep.episodeId)).map((p) => p.id)];
    expect(nudged).toEqual(open);
    expect(nudged).toContain(k1);
    // K2's escalation is the next hold; its go-on nudges them all again.
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD' });
    const second = (await events(ep.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data)).at(-1)!;
    expect(second.key).toMatch(new RegExp(`^member-escalated:${k2}:`));
    await service.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(nudged).toEqual([...open, ...open]);
  });

  it("holds a story over its share with the overrun and the room left; the owner gives it more (GRANT, checked against the episode cap), and it is not held again for that refusal", async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K1', 'K2', 'K3']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'SCRIPTING' });
    // K2's Autopilot refused its script: the step would take the story over its share (the Autopilot's own words).
    const k2 = await storyOf(db, ep.episodeId, 'K2');
    await db.project.update({ where: { id: k2 }, data: { status: 'STORY_APPROVED', statusChangedAt: new Date(Date.now() - 60_000) } });
    const words = "Cost overrun: the script (about $2.00) would take this video to $16.60, over its budget of $16.00 (the episode's cap per story; $14.60 spent so far)";
    const ev = await db.projectEvent.create({ data: { projectId: k2, type: 'AUTOPILOT_ACTION', message: words, data: { action: 'ESCALATED', gate: null, judgementId: null, status: 'STORY_APPROVED', level: 'L1', code: 'budget', key: 'budget:STORY_APPROVED:SCRIPT:1' } } });

    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    const [held] = (await events(ep.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));
    expect(held).toMatchObject({ kind: 'budget', code: 'story-over-share', key: `member-escalated:${k2}:${ev.id}`, choices: [{ action: 'GRANT', label: "Give K2 $5.00 more from the episode's budget" }, { action: 'CONTINUE' }, { action: 'REPLACE', candidateKey: 'K2' }] });
    expect(held!.message).toMatch(/would go over its share of the episode's budget: the script \(about \$2\.00\) would take it to \$16\.60 of its \$16\.00; the episode has \$[\d.]+ of its \$[\d.]+ not yet committed: give it \$5\.00 more, or replace it$/);

    // No room in the episode at the owner's answer (its cap lowered meanwhile): refused with the numbers, nothing granted, still held.
    const row = await episodeRow(ep.episodeId);
    await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: 54.5 } });
    await expect(ep.episodes.resume(ep.episodeId, { action: 'GRANT' }, 'owner')).rejects.toThrow(/needs \$0\.60 more than its share for the script \(about \$2\.00\), and the episode has \$[\d.]+ committed of its \$54\.50 cap: there is no room to give it more\. Replace the story, or go on without it$/);
    // KI-968: made since the hold was raised, it is not replaced any more: the refusal does not send its owner there.
    await db.project.update({ where: { id: k2 }, data: { status: 'VOICE_COMPLETE' } });
    const raiseIt = /no room to give it more\. Raise the episode's budget first \("Change budget" on this page\)/;
    await expect(ep.episodes.resume(ep.episodeId, { action: 'GRANT' }, 'owner')).rejects.toThrow(raiseIt);
    await db.project.update({ where: { id: k2 }, data: { status: 'STORY_APPROVED' } });
    expect(await events(ep.frameProjectId, EPISODE_BUDGET_GRANTED)).toHaveLength(0);
    await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: row.episodeCapUsd } });

    const committed = () => committedUsd(db, ep.episodeId);
    const before = await committed();
    expect(await ep.episodes.resume(ep.episodeId, { action: 'GRANT' }, 'owner')).toMatchObject({ action: 'GRANT', code: 'story-over-share', kind: 'budget' });
    const [grant] = await events(ep.frameProjectId, EPISODE_BUDGET_GRANTED);
    expect(grant).toMatchObject({ data: { projectId: k2, usd: 5 } });
    expect(grant!.message).toBe(`owner granted "${(await db.project.findUniqueOrThrow({ where: { id: k2 } })).title}" $5.00 from the episode's budget: it would have gone over its share`);
    expect((await grantsFor(db, ep.episodeId)).get(k2)?.usd).toBe(5);
    expect(await committed()).toBeCloseTo(before + 5, 6);
    // The refusal was answered: the Director does not hold for it again.
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'SCRIPTING' });
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
  });

  it("asks again, with something to give, once the episode's budget is raised for a made story over its share (KI-968: 'Go on' did nothing, for ever)", async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K1', 'K2', 'K3']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'SCRIPTING' });
    // K2 is narrated, so it is not replaced any more; its next step is over its share, and the episode has no room left.
    const k2 = await storyOf(db, ep.episodeId, 'K2');
    await db.project.update({ where: { id: k2 }, data: { status: 'VOICE_COMPLETE', statusChangedAt: new Date(Date.now() - 60_000) } });
    const words = "Cost overrun: the storyboard (about $2.00) would take this video to $16.60, over its budget of $16.00 (the episode's cap per story; $14.60 spent so far)";
    const refused = { action: 'ESCALATED', gate: null, judgementId: null, status: 'VOICE_COMPLETE', level: 'L1', code: 'budget', key: 'budget:VOICE_COMPLETE:VISUAL_PLAN:1' };
    await db.projectEvent.create({ data: { projectId: k2, type: 'AUTOPILOT_ACTION', message: words, data: refused } });
    const committed = await committedUsd(db, ep.episodeId);
    await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: committed + 0.5 } });
    const asked = async () => (await events(ep.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));

    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD' });
    const [first] = await asked();
    expect(first).toMatchObject({ code: 'story-over-share', choices: [{ action: 'CONTINUE' }] });
    expect(first!.choices).toHaveLength(1);
    const enough = Number(/not enough to give it more: a budget of \$(\d+) would be$/.exec(first!.message)![1]);
    expect(enough).toBe(Math.ceil(committed + 1));
    // "Go on" with nothing changed: the same question is not put again on the spot.
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD' });
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    await d.advance(ep.episodeId, 'test');
    expect(await asked()).toHaveLength(1);
    // Nothing came of it for five minutes: it is asked again (the episode waited for ever), and stands.
    await db.$executeRaw`UPDATE project_events SET created_at = created_at - interval '5 minutes' WHERE project_id = ${ep.frameProjectId}::uuid`;
    await d.advance(ep.episodeId, 'test');
    await d.advance(ep.episodeId, 'test');
    expect(await asked()).toHaveLength(2);

    // The budget is raised to the figure it named, under the open question: it comes back once, with that to give.
    await ep.episodes.setCap(ep.episodeId, { capUsd: enough }, 'owner');
    for (let i = 0; i < 3; i += 1) await d.advance(ep.episodeId, 'test');
    const all = await asked();
    expect(all).toHaveLength(3);
    expect(all.map((a) => a.key)).toEqual([first!.key, first!.key, first!.key]);
    expect(all[2]!.choices.map((c) => c.action)).toEqual(['GRANT', 'CONTINUE']);
    expect((await episodeRow(ep.episodeId)).holdReason).toMatch(/^budget: Story K2 /);
    // Given more, it is over: not asked about again, however long ago that was.
    expect(await ep.episodes.resume(ep.episodeId, { action: 'GRANT' }, 'owner')).toMatchObject({ action: 'GRANT' });
    expect((await grantsFor(db, ep.episodeId)).get(k2)?.usd).toBeGreaterThanOrEqual(1);
    await db.$executeRaw`UPDATE project_events SET created_at = created_at - interval '5 minutes' WHERE project_id = ${ep.frameProjectId}::uuid`;
    await d.advance(ep.episodeId, 'test');
    expect(await asked()).toHaveLength(3);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
  });

  it('lets the owner replace the story from the hold while the episode can still commission one', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K1', 'K2', 'K3']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    await d.advance(ep.episodeId, 'test');
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    await db.project.update({ where: { id: k1 }, data: { status: 'STORY_REVIEW', statusChangedAt: new Date(Date.now() - 60_000) } });
    await db.projectEvent.create({ data: { projectId: k1, type: 'AUTOPILOT_ACTION', message: 'Cost overrun: the script (about $1.20) would take the project past its cap of $16.00', data: { action: 'ESCALATED', gate: null, judgementId: null, status: 'STORY_REVIEW', level: 'L1', code: 'budget', key: 'budget:STORY_REVIEW:SCRIPT:1' } } });
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    const [held] = (await events(ep.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));
    expect(held).toMatchObject({ kind: 'budget', code: 'member-escalated' });
    await new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 20 }).resume(ep.episodeId, { action: 'REPLACE', candidateKey: 'K1' }, 'owner');
    // K1 is out (archived, REJECTED): the episode goes back to COMMISSIONING for its replacement, and is not held for K1 again.
    expect((await db.project.findUniqueOrThrow({ where: { id: k1 } })).archivedAt).not.toBeNull();
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'COMMISSIONING' });
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);
  });
});

describe('names the pronunciation pass left (PILOT-DRY)', () => {
  it("holds the episode for them (the narration waited with 'nothing needs you'), once; clears it itself when the owner decides them, and the Autopilots look again", async () => {
    const nudged: string[] = [];
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director({ nudged });
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K1', 'K2', 'K3']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'SCRIPTING' });
    // K1's pass asked about two names and left one for the owner (its Autopilot waits, without an escalation).
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    const name = await db.voicePronunciation.create({ data: { projectId: k1, language: 'en', term: 'Alkmaar', kind: 'FOREIGN', method: 'DEFAULT', status: 'PENDING', source: 'DETECTED', hint: 'a foreign spelling an English voice may misread' } });
    await db.voicePronunciation.create({ data: { projectId: k1, language: 'en', term: 'Haarlem', kind: 'FOREIGN', method: 'DEFAULT', status: 'APPROVED', source: 'DETECTED' } });
    const left = [{ term: 'Alkmaar', reason: 'the pass is 60% sure, under the 85% it needs', suggestion: { method: 'DEFAULT', pronunciation: null, confidence: 0.6, note: 'Not sure (test).' } }];
    await db.projectEvent.create({ data: { projectId: k1, type: 'PRONUNCIATION_PASS', message: 'The pronunciation pass left 1 name (test)', data: { key: 'batch-1', language: 'en', outcome: 'ASKED', asked: ['Alkmaar', 'Haarlem'], approved: [{ term: 'Haarlem', method: 'DEFAULT', pronunciation: null, confidence: 0.95 }], left } } });

    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    const [held] = (await events(ep.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));
    expect(held).toMatchObject({ kind: 'config', code: 'names', choices: [{ action: 'CONTINUE', label: 'Go on: the names are decided' }] });
    expect(held!.message).toContain(`Alkmaar (the pass is 60% sure, under the 85% it needs); decide on /projects/${k1}/voice`);
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', actions: 0 });
    expect(await events(ep.frameProjectId, EPISODE_ESCALATED)).toHaveLength(1);

    // The owner decides it on K1's voice page, which tells no one: the sweep looks at an episode held for names (and at
    // no other held one), finds the hold answered, clears it, and every open project's Autopilot looks again.
    const other = await seedGate1Approved(db, { stories: 3 });
    await db.episode.update({ where: { id: other.episodeId }, data: { holdReason: 'config: held for another reason (test)', heldAt: new Date() } });
    nudged.length = 0;
    await db.voicePronunciation.update({ where: { id: name.id }, data: { status: 'APPROVED', updatedBy: 'owner' } });
    expect(await d.sweep()).toBe(1);
    const [cleared] = (await events(ep.frameProjectId, EPISODE_RESUMED)).map((e) => EpisodeResumedData.parse(e.data));
    expect(cleared).toMatchObject({ action: 'CONTINUE', by: 'director', code: 'names', note: 'every name it waited for is decided' });
    expect(nudged).toContain(k1);
    expect(nudged).toContain(ep.frameProjectId);
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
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
    // ORDERING writes the order and checks its runtime; this Director has no Judge wired, so it holds the order (A5b2).
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'ORDERING', waiting: 'The Director cannot judge the running order: it has no Judge wired. Restart the service with the episode wiring' });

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

  it('skips a held episode, and reaches every open episode past its limit, each sweep going on after the last', async () => {
    const open = [];
    for (let i = 0; i < 3; i++) open.push((await seedGate1Approved(db, { stories: 3 })).episodeId);
    const held = (await seedGate1Approved(db, { stories: 3 })).episodeId;
    await db.episode.update({ where: { id: held }, data: { holdReason: 'budget: held for the test', heldAt: new Date() } });
    const seen: string[] = [];
    const looking: AnyHandler = {
      decide: (snap) => {
        seen.push(snap.episode.id);
        return { kind: 'wait', why: 'looked (test)' };
      },
    };
    const d = director({ handlers: { COMMISSIONING: looking }, sweepLimit: 2 });
    const inOrder = [...open].sort();
    expect(await d.sweep()).toBe(2);
    expect(seen).toEqual(inOrder.slice(0, 2));
    // The next sweep goes on after the last one reached, and the one after starts over.
    expect(await d.sweep()).toBe(1);
    expect(seen).toEqual(inOrder);
    expect(await d.sweep()).toBe(2);
    expect(seen).toEqual([...inOrder, ...inOrder.slice(0, 2)]);
    expect(seen).not.toContain(held);
  });

  it('holds an episode whose step ends in the same error on five sweeps in a row (job-failed, stuck); a nudge neither counts nor resets', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    let broken = true;
    const failing: AnyHandler = {
      decide: () => {
        if (broken) throw new Error('the step broke (test)');
        return { kind: 'wait', why: 'mended (test)' };
      },
    };
    const d = director({ handlers: { COMMISSIONING: failing } });
    for (let i = 1; i <= 4; i++) {
      expect(await d.sweep()).toBe(1);
      if (i === 2) expect(await d.advance(ep.episodeId, 'nudge')).toMatchObject({ waiting: 'failed: the step broke (test)' });
      expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
    }
    expect(await d.sweep()).toBe(1);
    const row = await episodeRow(ep.episodeId);
    expect(row.status).toBe('COMMISSIONING');
    expect(row.holdReason).toBe("job-failed: The Director's COMMISSIONING step ended the same way 5 times in a row, so it is no longer tried on its own: failed: the step broke (test)");
    const [held] = (await events(ep.frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));
    expect(held).toMatchObject({ kind: 'job-failed', code: 'stuck', key: 'director-stuck:COMMISSIONING:failed: the step broke (test)', choices: [{ action: 'CONTINUE', label: 'Go on: try the step again' }] });
    // Held: the sweep leaves it alone.
    expect(await d.sweep()).toBe(0);
    // The owner has it mended and goes on.
    broken = false;
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', waiting: 'mended (test)' });
    expect((await episodeRow(ep.episodeId)).holdReason).toBeNull();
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
