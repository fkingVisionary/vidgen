import { seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import { JUDGE_GATES } from '@docengine/core';
import { AUTOPILOT_LEASE_SECONDS, judgeTask } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import { seedFakeDossier } from '@docengine/story/testing';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The Autopilot's project lease (docs/design/ANTHOLOGY_EPISODES.md §1.8, §6.4): two Autopilots (two processes: the
 * API's and the worker's, or two workers) advancing one project never both act on it. One Judge call, one approval,
 * one escalation; a crashed holder's lease frees itself. A scripted model, real database, nothing paid.
 */

const db = useTestDatabase();
let open: AppContainer[] = [];

afterEach(async () => {
  for (const c of open) await c.close();
  open = [];
});

/** The scripted model, with a Judge that can be made to wait (the moment in which a second Autopilot arrives). */
class WaitingJudge extends FakeStudioAI {
  private gate: Promise<void> | null = null;
  private open: (() => void) | null = null;
  /** Judge calls that have arrived (answered or waiting). */
  arrived = 0;

  hold(): void {
    this.gate = new Promise((resolve) => (this.open = resolve));
  }

  release(): void {
    this.open?.();
    this.gate = null;
  }

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (JUDGE_GATES.some((g) => judgeTask(g) === req.task)) {
      this.arrived++;
      if (this.gate) await this.gate;
    }
    return super.generateObject(req);
  }
}

/** Two containers on one database and one model: two processes of the studio, each with its own Autopilot. */
function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true' });
  const ai = new WaitingJudge();
  ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  const providers = { ...createProviders(ALL_MOCK), ai };
  const a = createContainer(env, pino({ level: 'silent' }), { db, providers });
  const b = createContainer(env, pino({ level: 'silent' }), { db, providers });
  open.push(a, b);
  return { a, b, ai };
}
type Studio = ReturnType<typeof start>;

/** A film of the history channel whose architecture is under review (STORY_REVIEW), made at L0; then the channel is at L1. */
async function architectureUnderReview(s: Studio): Promise<string> {
  const { channelId } = await seedAnimationLibrary(db);
  await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L0' } });
  const p = await s.a.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await setProjectChannel(db, p.id, channelId);
  for (const type of ['STORY_MINING', 'STORY_ARCHITECTURE'] as const) {
    await s.a.projects.enqueueJob(p.id, { type }, 'editor');
    await s.a.runner.runOnce();
    await s.a.autopilot.settled();
  }
  expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('STORY_REVIEW');
  await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L1' } });
  return p.id;
}

const until = async (what: () => boolean | Promise<boolean>, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await what()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('until: timed out');
};
const lease = async (id: string) => (await db.$queryRaw<{ owner: string | null; until: Date | null }[]>`SELECT autopilot_lease_owner AS owner, autopilot_lease_until AS until FROM projects WHERE id = ${id}::uuid`)[0]!;
const actions = async (id: string) => (await db.projectEvent.findMany({ where: { projectId: id, type: 'AUTOPILOT_ACTION' }, orderBy: { createdAt: 'asc' } })).map((e) => e.data as { action: string; gate: string | null; code?: string; key?: string });
const judgeCalls = (ai: FakeStudioAI) => ai.calls[judgeTask('STORY')] ?? 0;
const settled = (s: Studio) => Promise.all([s.a.autopilot.settled(), s.b.autopilot.settled()]);

describe("the Autopilot's project lease (two Autopilots, one project)", () => {
  it('one Judge call and one approval: the second Autopilot finds the lease held and returns at once', { timeout: 60_000 }, async () => {
    const s = start();
    const id = await architectureUnderReview(s);
    expect(await lease(id)).toEqual({ owner: null, until: null });

    s.ai.hold();
    const first = s.a.autopilot.advance(id, 'test');
    await until(() => s.ai.arrived === 1);
    // The first holds the lease for ten minutes from its last step, and is with the Judge.
    const held = await lease(id);
    expect(held.owner).toEqual(expect.any(String));
    expect(held.until!.getTime() - Date.now()).toBeGreaterThan((AUTOPILOT_LEASE_SECONDS - 60) * 1000);
    // The second, nudged about the same project (twice), returns while the first still waits: it asked nothing, did nothing.
    await s.b.autopilot.advance(id, 'test');
    await s.b.autopilot.advance(id, 'test again');
    expect(s.ai.arrived).toBe(1);
    expect(await actions(id)).toEqual([]);
    expect((await lease(id)).owner).toBe(held.owner);

    s.ai.release();
    await first;
    await settled(s);
    expect(judgeCalls(s.ai)).toBe(1);
    expect(await db.judgement.count({ where: { projectId: id, gate: 'STORY' } })).toBe(1);
    expect(await db.approval.count({ where: { projectId: id, gate: 'STORY', decision: 'APPROVED' } })).toBe(1);
    // The holder went on as far as one advance goes: the approval, then the script started (once).
    expect((await actions(id)).map((a) => a.action)).toEqual(['APPROVED', 'STARTED']);
    expect(await db.job.count({ where: { projectId: id, type: 'SCRIPT' } })).toBe(1);
    // …and let go of the project.
    expect(await lease(id)).toEqual({ owner: null, until: null });

    // Nudged again, in either process: nothing more (a job is queued).
    await Promise.all([s.a.autopilot.advance(id, 'again'), s.b.autopilot.advance(id, 'again')]);
    await settled(s);
    expect(judgeCalls(s.ai)).toBe(1);
    expect((await actions(id)).map((a) => a.action)).toEqual(['APPROVED', 'STARTED']);
    expect(await lease(id)).toEqual({ owner: null, until: null });
  });

  it('one escalation: both nudged at once, and again one after the other', { timeout: 60_000 }, async () => {
    const s = start();
    const id = await architectureUnderReview(s);
    s.ai.judgements.STORY = [{ verdict: 'ESCALATE', summary: 'The architecture needs a person (test).' }];

    await Promise.all([s.a.autopilot.advance(id, 'test'), s.b.autopilot.advance(id, 'test'), s.a.autopilot.advance(id, 'test'), s.b.autopilot.advance(id, 'test')]);
    await settled(s);
    await s.b.autopilot.advance(id, 'later');
    await s.a.autopilot.advance(id, 'later');
    await settled(s);

    expect(judgeCalls(s.ai)).toBe(1);
    const acted = await actions(id);
    expect(acted).toEqual([expect.objectContaining({ action: 'ESCALATED', gate: 'STORY', code: 'judge-escalated' })]);
    expect(await db.approval.count({ where: { projectId: id, gate: 'STORY' } })).toBe(0);
    expect(await lease(id)).toEqual({ owner: null, until: null });
  });

  it('an escalation by its key is written once since the project came to its status, whatever was recorded after it', { timeout: 60_000 }, async () => {
    const s = start();
    const id = await architectureUnderReview(s);
    const job = await db.job.findFirstOrThrow({ where: { projectId: id, type: 'STORY_ARCHITECTURE' } });
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'boom (test)', completedAt: new Date() } });
    await db.project.update({ where: { id }, data: { status: 'FAILED', failedFromStatus: 'STORY_ARCHITECTING', statusChangedAt: new Date() } });

    await Promise.all([s.a.autopilot.advance(id, 'test'), s.b.autopilot.advance(id, 'test')]);
    await settled(s);
    const first = await actions(id);
    expect(first).toEqual([expect.objectContaining({ action: 'ESCALATED', gate: null, code: 'job-failed', key: `failed:${job.id}` })]);

    // Other actions land after it (another escalation, an advice): the same escalation is still not written again.
    await db.projectEvent.create({ data: { projectId: id, type: 'AUTOPILOT_ACTION', message: 'Something else needs you (test).', data: { action: 'ESCALATED', gate: null, judgementId: null, status: 'FAILED', level: 'L1', code: 'stuck', key: 'other' } } });
    await db.projectEvent.create({ data: { projectId: id, type: 'AUTOPILOT_ACTION', message: 'Judge advised (test).', data: { action: 'ADVISED', gate: 'STORY', judgementId: null, status: 'FAILED', level: 'L1' } } });
    for (const c of [s.b, s.a, s.b]) await c.autopilot.advance(id, 'again');
    await settled(s);
    expect((await actions(id)).filter((a) => a.key === `failed:${job.id}`)).toHaveLength(1);

    // The project comes to the status anew (it was retried and failed the same way): told once more, and once only.
    await new Promise((r) => setTimeout(r, 20));
    await db.project.update({ where: { id }, data: { statusChangedAt: new Date() } });
    for (const c of [s.a, s.b, s.a]) await c.autopilot.advance(id, 'failed again');
    await settled(s);
    expect((await actions(id)).filter((a) => a.key === `failed:${job.id}`)).toHaveLength(2);
  });

  it("a lease held by a process that is gone stops everyone until it runs out, then the next Autopilot takes it", { timeout: 60_000 }, async () => {
    const s = start();
    const id = await architectureUnderReview(s);
    await db.$executeRaw`UPDATE projects SET autopilot_lease_owner = 'gone:1:deadbeef', autopilot_lease_until = now() + interval '5 minutes' WHERE id = ${id}::uuid`;
    await Promise.all([s.a.autopilot.advance(id, 'test'), s.b.autopilot.advance(id, 'test')]);
    await settled(s);
    expect(judgeCalls(s.ai)).toBe(0);
    expect(await actions(id)).toEqual([]);
    expect((await lease(id)).owner).toBe('gone:1:deadbeef');

    await db.$executeRaw`UPDATE projects SET autopilot_lease_until = now() - interval '1 second' WHERE id = ${id}::uuid`;
    await Promise.all([s.a.autopilot.advance(id, 'test'), s.b.autopilot.advance(id, 'test')]);
    await settled(s);
    expect(judgeCalls(s.ai)).toBe(1);
    expect(await db.approval.count({ where: { projectId: id, gate: 'STORY', decision: 'APPROVED' } })).toBe(1);
    expect(await lease(id)).toEqual({ owner: null, until: null });
  });

  it('an Autopilot whose lease was taken over stops before its next step', { timeout: 60_000 }, async () => {
    const s = start();
    const id = await architectureUnderReview(s);
    s.ai.hold();
    const first = s.a.autopilot.advance(id, 'test');
    await until(() => s.ai.arrived === 1);
    // Its lease ran out while it waited for the Judge, and another advancer holds the project now.
    await db.$executeRaw`UPDATE projects SET autopilot_lease_owner = 'other:2:cafebabe', autopilot_lease_until = now() + interval '5 minutes' WHERE id = ${id}::uuid`;
    s.ai.release();
    await first;
    await settled(s);
    // What it had in hand is finished (the approval of what it judged); the next step (the script) is not started by it.
    expect((await actions(id)).map((a) => a.action)).toEqual(['APPROVED']);
    expect(await db.job.count({ where: { projectId: id, type: 'SCRIPT' } })).toBe(0);
    // …and it did not release a lease that is not its own.
    expect((await lease(id)).owner).toBe('other:2:cafebabe');
  });
});
