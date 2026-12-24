import { EPISODE_ESCALATED, EPISODE_LOOPS, EpisodeEscalatedData } from '@docengine/core';
import { ConflictError, ProjectService } from '@docengine/pipeline';
import { afterEach, describe, expect, it } from 'vitest';
import type { EpisodeFrameFixture } from '../../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { EPISODE_ASSEMBLER_VERSION, cutManifestHash } from '../../../episode-media/src/assemble.ts';
import { DEFAULT_MAX_REVIEW_COST_USD } from '../../../episode-media/src/vision-review.ts';
import { Judge } from '../judge.ts';
import { FakeStudioAI } from '../testing.ts';
import { EPISODE_BUDGET_GRANTED, episodeBudget } from './budget.ts';
import { seedCall } from './cost-fixtures.ts';
import type { DirectorDeps } from './director-ctx.ts';
import { EpisodeDirector, type AdvanceResult } from './director.ts';
import { assembled as assembledFixture, fakePackager, qaDone as qaDoneFixture, renderedEpisode as renderedFixture, type QaFindingSeed } from './finish-fixtures.ts';
import { EpisodeService } from './service.ts';
import { ASSEMBLER_VERSION, MAX_ASSEMBLE_JOBS, manifestHashOf } from './steps/assembling.ts';
import { EPISODE_PACKAGING_LEASE_MS } from '../packaging.ts';
import { EPISODE_PACKAGING_ESTIMATE_USD, EPISODE_PACKAGING_FAILED, MAX_PACKAGE_TRIES, QA_REVIEW_CEILING_USD } from './steps/qa.ts';

/**
 * ASSEMBLING and QA in the EpisodeDirector on a real database (A5b3): one cut per manifest hash however many looks,
 * a cut left ASSEMBLING with no live job taken over by a new job (KI-134) at most MAX_ASSEMBLE_JOBS times, a FAILED
 * cut held for the owner, QA run again while its vision review is incomplete (EPISODE_LOOPS.qaReruns), the
 * Packager's 409 waited out, and packaging refused over the frame's cap until the owner grants it. The jobs are
 * simulated (their rows written as the episode media stages would leave them) and the Packager is scripted: nothing
 * is paid. After every look the episode's committed cost stays within its cap.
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

const service = () => new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 20 });

const unused = () => {
  throw new Error('not used (test)');
};
/** The real Judge on the scripted model (its rubric is what a pre-check's judgement records). */
const judge = () => new Judge({ db, providers: { ai: new FakeStudioAI() }, voice: { qaOf: unused }, storyboards: { view: unused } } as never);

function director(o: { packager?: DirectorDeps['packager']; judge?: boolean } = {}): EpisodeDirector {
  const d = new EpisodeDirector({ db, projects: new ProjectService({ db }), nudgeMember: () => undefined, ...(o.packager ? { packager: o.packager } : {}), ...(o.judge ? { judge: judge() } : {}) });
  directors.push(d);
  return d;
}

/** An advance, then the budget rule: what the episode has committed never passes its cap. */
async function look(d: EpisodeDirector, episodeId: string): Promise<AdvanceResult> {
  const r = await d.advance(episodeId, 'test');
  const b = await episodeBudget(db, episodeId);
  expect(b.committedUsd).toBeLessThanOrEqual(b.episodeCapUsd);
  return r;
}

const renderedEpisode = () => renderedFixture(db);
const assembled = (f: EpisodeFrameFixture, cutId: string, outcome?: 'READY' | 'FAILED' | 'LOST') => assembledFixture(db, f, cutId, outcome);
const qaDone = (f: EpisodeFrameFixture, cutId: string, blocking: QaFindingSeed[]) => qaDoneFixture(db, f, cutId, blocking);
const cuts = (episodeId: string) => db.episodeCut.findMany({ where: { episodeId }, orderBy: { version: 'asc' } });
const jobsOf = (projectId: string, type: 'EPISODE_ASSEMBLE' | 'EPISODE_QA') => db.job.findMany({ where: { projectId, type }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const escalations = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_ESCALATED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((e) => EpisodeEscalatedData.parse(e.data));

/** An episode at QA with cut v1 READY, its QA job queued (the Director's own looks: a cut, then QA). */
async function atQa(d: EpisodeDirector): Promise<{ f: EpisodeFrameFixture; cutId: string }> {
  const f = await renderedEpisode();
  await look(d, f.episodeId);
  const [cut] = await cuts(f.episodeId);
  await assembled(f, cut!.id);
  expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
  return { f, cutId: cut!.id };
}

describe('the cut', () => {
  it('is made once per manifest hash, whatever the looks and Directors, with the hash the assembler makes', async () => {
    const f = await renderedEpisode();
    const [a, b] = [director(), director()];
    const both = await Promise.all([look(a, f.episodeId), look(b, f.episodeId)]);
    expect(both.map((r) => r.outcome).sort()).toEqual(['ADVANCED', 'LEASED']);
    expect(await look(a, f.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'ASSEMBLING', waiting: 'cut v1 is being assembled' });
    expect(await look(b, f.episodeId)).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v1 is being assembled' });

    const [cut, ...more] = await cuts(f.episodeId);
    expect(more).toHaveLength(0);
    expect(cut).toMatchObject({ version: 1, orderVersion: 1, status: 'ASSEMBLING' });
    const jobs = await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.input).toEqual({ episodeId: f.episodeId, cutId: cut!.id });

    // The manifest: the running order's segments in playback order, hashed as @docengine/episode-media hashes it.
    const manifest = cut!.manifest as { assemblerVersion: string; segments: { key: string; assetId: string; inputHash: string }[] };
    expect(manifest.segments.map((s) => s.key)).toEqual(f.order);
    expect(ASSEMBLER_VERSION).toBe(EPISODE_ASSEMBLER_VERSION);
    // The QA review's ceiling the Director grants against is the one episode QA holds its review to.
    expect(QA_REVIEW_CEILING_USD).toBe(DEFAULT_MAX_REVIEW_COST_USD);
    expect(cut!.manifestHash).toBe(cutManifestHash(manifest));
    const reencode = { ...manifest, reencode: ['S2', 'INTRO', 'S2'] };
    expect(manifestHashOf(reencode)).toBe(cutManifestHash(reencode));
    expect(manifestHashOf(reencode)).not.toBe(cut!.manifestHash);

    // Assembled: QA reviews it, and a later look (another Director) makes no other cut of the same segments.
    await assembled(f, cut!.id);
    expect(await look(b, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
    expect(await look(a, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
    expect(await cuts(f.episodeId)).toHaveLength(1);
    expect(await jobsOf(f.frameProjectId, 'EPISODE_QA')).toHaveLength(1);
  });

  it('left ASSEMBLING with no live job is taken over by a new job naming it (KI-134), at most MAX_ASSEMBLE_JOBS, then held; the owner gets a new cut', async () => {
    const f = await renderedEpisode();
    const d = director();
    await look(d, f.episodeId);
    const [cut] = await cuts(f.episodeId);
    for (let n = 2; n <= MAX_ASSEMBLE_JOBS; n++) {
      await assembled(f, cut!.id, 'LOST');
      expect(await look(d, f.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'ASSEMBLING', waiting: 'cut v1 is being assembled' });
      const jobs = await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE');
      expect(jobs).toHaveLength(n);
      expect(jobs.every((j) => (j.input as { cutId: string }).cutId === cut!.id)).toBe(true);
      expect(await cuts(f.episodeId)).toHaveLength(1);
    }
    await assembled(f, cut!.id, 'LOST');
    const held = await look(d, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'ASSEMBLING' });
    expect(held.waiting).toContain(`${MAX_ASSEMBLE_JOBS} assembly jobs did not finish it`);
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'job-failed', code: 'job-failed', key: `cut-failed:${cut!.id}` });
    expect(await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE')).toHaveLength(MAX_ASSEMBLE_JOBS);

    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(d, f.episodeId)).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v2 is being assembled' });
    const after = await cuts(f.episodeId);
    expect(after.map((c) => [c.version, c.status])).toEqual([
      [1, 'ASSEMBLING'],
      [2, 'ASSEMBLING'],
    ]);
    expect(after[1]!.manifestHash).toBe(cut!.manifestHash);
    expect((await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE')).at(-1)!.input).toEqual({ episodeId: f.episodeId, cutId: after[1]!.id });
  });

  it('FAILED holds the episode and is never assembled again by itself; the owner\'s "go on" makes a new cut', async () => {
    const f = await renderedEpisode();
    const d = director();
    await look(d, f.episodeId);
    const [cut] = await cuts(f.episodeId);
    await assembled(f, cut!.id, 'FAILED');
    const held = await look(d, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'ASSEMBLING' });
    expect(held.waiting).toContain('ffmpeg could not join the segments (test)');
    expect((await escalations(f.frameProjectId)).map((e) => e.key)).toEqual([`cut-failed:${cut!.id}`]);
    expect(await look(d, f.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect(await cuts(f.episodeId)).toHaveLength(1);
    expect(await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE')).toHaveLength(1);

    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(d, f.episodeId)).toMatchObject({ outcome: 'ADVANCED', waiting: 'cut v2 is being assembled' });
    expect((await cuts(f.episodeId)).map((c) => [c.version, c.status])).toEqual([
      [1, 'FAILED'],
      [2, 'ASSEMBLING'],
    ]);
    // The new cut assembled: on to QA, the failed one left as it is.
    await assembled(f, (await cuts(f.episodeId))[1]!.id);
    expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v2' });
  });

  it("an ASSEMBLY fix (QA: a segment's sound) makes one cut with the re-encode, waits for it, and takes it on to QA (review MUST-FIX 1)", async () => {
    const d = director({ judge: true });
    const { f, cutId } = await atQa(d);
    await qaDone(f, cutId, [{ check: 'segment-av', target: 'ASSEMBLY', segmentKey: 'INTRO', detail: "INTRO's sound runs 400 ms past its picture (test)." }]);
    // QA's blocking finding sends v1 back (the pre-check) and v2 is made with INTRO re-encoded.
    const r = await look(d, f.episodeId);
    expect(r).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v2 is being assembled' });
    const row = (c: { version: number; status: string; manifest: unknown; manifestHash: string }) => ({ v: c.version, status: c.status, reencode: (c.manifest as { reencode?: string[] }).reencode ?? [], hash: c.manifestHash });
    const [v1, v2] = (await cuts(f.episodeId)).map(row);
    expect(v1).toMatchObject({ v: 1, status: 'REJECTED', reencode: [] });
    expect(v2).toMatchObject({ v: 2, status: 'ASSEMBLING', reencode: ['INTRO'] });
    expect(v2!.hash).not.toBe(v1!.hash);
    // More looks while v2 is assembled: no refused third cut, no other job.
    for (let i = 0; i < 3; i++) expect(await look(d, f.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'ASSEMBLING', waiting: 'cut v2 is being assembled' });
    expect(await cuts(f.episodeId)).toHaveLength(2);
    expect(await jobsOf(f.frameProjectId, 'EPISODE_ASSEMBLE')).toHaveLength(2);
    // v2 READY: QA reviews it.
    await assembled(f, (await cuts(f.episodeId))[1]!.id);
    expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v2' });
    expect((await cuts(f.episodeId)).map(row).map((c) => [c.v, c.status, c.reencode])).toEqual([
      [1, 'REJECTED', []],
      [2, 'READY', ['INTRO']],
    ]);
  });

  it('a runtime finding is never sent to ASSEMBLY: the cut is packaged and goes to Gate 2 with it named, spending no send-back (review SHOULD-FIX 3)', async () => {
    const { packager, calls } = fakePackager();
    const d = director({ judge: true, packager });
    const { f, cutId } = await atQa(d);
    await qaDone(f, cutId, [{ check: 'runtime', target: 'ASSEMBLY', detail: 'the episode runs 31:02, outside its runtime window of 18–25 min (test)' }]);
    const r = await look(d, f.episodeId);
    expect(r).toMatchObject({ status: 'AWAITING_APPROVAL' });
    expect((await cuts(f.episodeId)).map((c) => [c.version, c.status, c.rejectedBy])).toEqual([[1, 'READY', null]]);
    expect(calls).toEqual([cutId]);
    const [j] = await db.judgement.findMany({ where: { projectId: f.frameProjectId, gate: 'EPISODE_FINAL' } });
    expect(j).toMatchObject({ artifactId: cutId, verdict: 'ESCALATE', providerCallId: null });
    expect(j!.summary).toMatch(/^Cut v1 goes to Gate 2 with faults no fix of the Director's mends .*: ASSEMBLY: runtime: the episode runs 31:02/);
  });

  it('goes back to production when a segment is not rendered', async () => {
    const f = await renderedEpisode();
    await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, segmentKey: 'T1' }, data: { status: 'PLANNED', assetId: null } });
    const r = await look(director(), f.episodeId);
    expect(r.status).toBe('PRODUCING');
    expect(await cuts(f.episodeId)).toHaveLength(0);
  });
});

describe('QA', () => {
  it(`runs again while its vision review is incomplete, at most ${EPISODE_LOOPS.qaReruns} times, then holds the episode`, async () => {
    const d = director();
    const { f, cutId } = await atQa(d);
    const incomplete = [{ check: 'vision-review', target: 'QA', detail: 'The vision review stopped after 4 of 9 frames (test).' }];
    for (let n = 2; n <= EPISODE_LOOPS.qaReruns + 1; n++) {
      await qaDone(f, cutId, incomplete);
      expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
      expect(await jobsOf(f.frameProjectId, 'EPISODE_QA')).toHaveLength(n);
    }
    await qaDone(f, cutId, incomplete);
    const held = await look(d, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'QA' });
    const runs = EPISODE_LOOPS.qaReruns + 1;
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'qa', code: 'rounds-exhausted', key: `qa-reruns:${cutId}:${runs}`, numbers: { runs, reruns: EPISODE_LOOPS.qaReruns } });
    expect(await jobsOf(f.frameProjectId, 'EPISODE_QA')).toHaveLength(runs);

    // The owner's "once more": one more run.
    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(d, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v1' });
    expect(await jobsOf(f.frameProjectId, 'EPISODE_QA')).toHaveLength(runs + 1);
  });

  it('waits out the Packager\'s 409 (another run pays for the cut) and asks again at the next look', async () => {
    const { packager, calls } = fakePackager({ conflict: true });
    const d = director({ packager });
    const { f, cutId } = await atQa(d);
    await qaDone(f, cutId, []);
    const r = await look(d, f.episodeId);
    expect(r).toMatchObject({ outcome: 'ADVANCED', status: 'QA' });
    expect(r.waiting).toMatch(/being packaged by another run/);
    expect(calls).toEqual([cutId]);
    expect(await escalations(f.frameProjectId)).toHaveLength(0);
    await look(d, f.episodeId);
    expect(calls).toEqual([cutId, cutId]);
    expect((await db.episode.findUniqueOrThrow({ where: { id: f.episodeId } })).holdReason).toBeNull();
  });

  it('does not package over the frame\'s cap: a budget hold, and the owner\'s grant pays for it', async () => {
    const { packager, calls } = fakePackager();
    const d = director({ packager });
    const { f, cutId } = await atQa(d);
    await seedCall(db, { projectId: f.frameProjectId, task: 'episode.qa.vision', actualUsd: 5.5 });
    await qaDone(f, cutId, []);
    const held = await look(d, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'QA' });
    expect(calls).toHaveLength(0);
    const need = Math.ceil((5.5 + EPISODE_PACKAGING_ESTIMATE_USD - 6) * 100) / 100;
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'budget', code: 'budget', key: `package-budget:${cutId}`, choices: [{ action: 'CONTINUE', label: `Grant the frame $${need.toFixed(2)} and package it` }] });

    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    const r = await look(d, f.episodeId);
    expect(calls).toEqual([cutId]);
    const grants = await db.projectEvent.findMany({ where: { projectId: f.frameProjectId, type: EPISODE_BUDGET_GRANTED } });
    expect(grants.map((g) => (g.data as { usd: number }).usd)).toEqual([need]);
    // Packaged: FINAL is next, and this Director has no Judge.
    expect(r).toMatchObject({ status: 'QA', waiting: 'the final review needs the Judge, and none is wired to the Director' });
  });

  it("grants once per answer: a paid run that failed leaves the frame short again, and the owner is asked again (review MUST-FIX 2)", async () => {
    let frame = '';
    let n = 0;
    const done = new Set<string>();
    const packager: NonNullable<DirectorDeps['packager']> = {
      packageEpisode: async (_e: string, cutId: string) => {
        n++;
        // The Packager's call is paid ($0.50), then the run fails (a thumbnail could not be composed).
        await seedCall(db, { projectId: frame, task: 'studio.package.episode', actualUsd: 0.5 });
        if (n === 1) throw new Error('a thumbnail could not be composed (test)');
        done.add(cutId);
        return {} as never;
      },
      forEpisodeCut: async (cutId: string) => (done.has(cutId) ? ({ shortfall: null } as never) : null),
    };
    const d = director({ packager });
    const { f, cutId } = await atQa(d);
    frame = f.frameProjectId;
    await seedCall(db, { projectId: f.frameProjectId, task: 'episode.qa.vision', actualUsd: 5.5 });
    await qaDone(f, cutId, []);
    expect(await look(d, f.episodeId)).toMatchObject({ outcome: 'HELD' });
    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    // The answer: $0.25 granted, the run paid $0.50 and failed.
    expect((await look(d, f.episodeId)).waiting).toMatch(/could not be packaged \(try 1 of 3\): a thumbnail could not be composed/);
    // The next look is short again: the owner is asked, nothing more is granted by itself.
    const again = await look(d, f.episodeId);
    expect(again).toMatchObject({ outcome: 'HELD', status: 'QA' });
    const grants = await db.projectEvent.findMany({ where: { projectId: f.frameProjectId, type: EPISODE_BUDGET_GRANTED }, orderBy: { createdAt: 'asc' } });
    expect(grants.map((g) => [(g.data as { usd: number }).usd, (g.data as { holdKey: string }).holdKey])).toEqual([[0.25, `package-budget:${cutId}`]]);
    expect(n).toBe(1);
    const asked = (await escalations(f.frameProjectId)).filter((e) => e.key === `package-budget:${cutId}`);
    expect(asked.map((e) => e.choices[0]!.label)).toEqual(['Grant the frame $0.25 and package it', 'Grant the frame $0.50 and package it']);
    // The second answer: one more grant, and the run that succeeds.
    await service().resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    await look(d, f.episodeId);
    expect(n).toBe(2);
    expect((await db.projectEvent.findMany({ where: { projectId: f.frameProjectId, type: EPISODE_BUDGET_GRANTED } })).map((g) => (g.data as { usd: number }).usd).sort()).toEqual([0.25, 0.5]);
  });

  it(`a run that pays and fails, with the Packager's 409s between, is tried ${MAX_PACKAGE_TRIES} times and then held; a refusal past the lease counts as a try (review MUST-FIX 2)`, async () => {
    let frame = '';
    let calls = 0;
    let paid = 0;
    // As the real Packager answers: a run pays and fails (a pose file missing); the next ask within the lease is a 409.
    const packager: NonNullable<DirectorDeps['packager']> = {
      packageEpisode: async () => {
        calls++;
        if (calls % 2 === 0) throw new ConflictError('Cut v1 is being packaged by another run (its call to the Packager started 30 s ago): ask again once its package is stored, or after 12:10 if that run stopped');
        paid++;
        await seedCall(db, { projectId: frame, task: 'studio.package.episode', actualUsd: 0.4 });
        throw new Error('the presenter pose file could not be read (test)');
      },
      forEpisodeCut: async () => null,
    };
    const d = director({ packager });
    const { f, cutId } = await atQa(d);
    frame = f.frameProjectId;
    await qaDone(f, cutId, []);
    for (let i = 0; i < 16; i++) await d.advance(f.episodeId, 'sweep');
    const e = await db.episode.findUniqueOrThrow({ where: { id: f.episodeId }, select: { holdReason: true } });
    expect(e.holdReason).not.toBeNull();
    expect(paid).toBe(MAX_PACKAGE_TRIES);
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'job-failed', code: 'job-failed', key: `package-failed:${cutId}:${MAX_PACKAGE_TRIES}`, choices: [{ action: 'CONTINUE', label: 'Package it once more (about $0.75)' }] });

    // A refusal that lasts past one packaging lease is a failed try, not a wait for ever.
    const g = await renderedEpisode();
    const refusing = fakePackager({ conflict: true });
    const d2 = director({ packager: refusing.packager });
    await look(d2, g.episodeId);
    const [c2] = await cuts(g.episodeId);
    await assembled(g, c2!.id);
    await look(d2, g.episodeId);
    await qaDone(g, c2!.id, []);
    expect((await look(d2, g.episodeId)).waiting).toMatch(/being packaged by another run/);
    const refusal = await db.projectEvent.findFirstOrThrow({ where: { projectId: g.frameProjectId, type: EPISODE_PACKAGING_FAILED } });
    expect(refusal.data).toMatchObject({ cutId: c2!.id, refused: true });
    await db.projectEvent.update({ where: { id: refusal.id }, data: { createdAt: new Date(Date.now() - EPISODE_PACKAGING_LEASE_MS - 60_000) } });
    expect((await look(d2, g.episodeId)).waiting).toMatch(/kept refusing for longer than its lease/);
    const tries = await db.projectEvent.findMany({ where: { projectId: g.frameProjectId, type: EPISODE_PACKAGING_FAILED }, orderBy: { createdAt: 'asc' } });
    expect(tries.map((t) => (t.data as { refused: boolean }).refused)).toEqual([true, false]);
  });
});
