import type { JobStatus, JobType, JudgeGate } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { PARTIAL_RUNS, ProgressDurations, measureDurations, unitDurationViews } from './durations.ts';
import { productionsBoard, resetProgressCaches, type ProgressDb, type ProgressDeps } from './loader.ts';

/**
 * The measured durations on a real database: the grouped statement reads real, whole-film runs only, and the board
 * weighs and estimates with what it measured. Every row is seeded directly; nothing here runs a stage or a provider.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;

const NOW = new Date('2026-12-02T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const DAY = 24 * 60;

beforeEach(() => resetProgressCaches());

let seq = 0;
const channel = (slug: string) => db.channel.create({ data: { slug, name: slug, autonomyLevel: 'L1', status: 'ACTIVE' } });
const project = (o: { channelId?: string; kind?: 'FILM' | 'EPISODE_STORY'; status?: 'RESEARCHING' | 'STORYBOARD_APPROVED'; title?: string } = {}) => {
  seq++;
  const title = o.title ?? `Film ${seq}`;
  return db.project.create({ data: { slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title, topic: 'A test film', kind: o.kind ?? 'FILM', status: o.status ?? 'STORYBOARD_APPROVED', phaseSeq: 3, channelId: o.channelId ?? null, createdAt: ago(600), statusChangedAt: ago(30) } });
};

/** A job that ran for `seconds` and ended `endedAgo` minutes ago. */
const ran = (projectId: string, type: JobType, seconds: number, o: { status?: JobStatus; isMock?: boolean; endedAgo?: number; input?: unknown } = {}) => {
  const completedAt = ago(o.endedAgo ?? 60);
  return db.job.create({
    data: { projectId, type, status: o.status ?? 'SUCCEEDED', phaseSeq: 3, attempts: 1, isMock: o.isMock ?? false, input: json(o.input ?? {}), createdAt: new Date(completedAt.getTime() - seconds * 1000 - 5_000), startedAt: new Date(completedAt.getTime() - seconds * 1000), completedAt },
  });
};

/** The Judge's call at a gate, which took `ms`. */
async function judged(projectId: string, gate: JudgeGate, ms: number | null, o: { isMock?: boolean; daysAgo?: number } = {}) {
  const call = ms === null ? null : await db.providerCall.create({ data: { projectId, kind: 'AI', provider: 'test', operation: 'generateObject', status: 'SUCCEEDED', durationMs: ms, isMock: o.isMock ?? false } });
  return db.judgement.create({
    data: { projectId, gate, artifactKind: 'script', artifactId: projectId, verdict: 'PASS', summary: 'Fine.', rubricVersion: 'test.1', rubric: json({}), autonomyLevel: 'L1', providerCallId: call?.id ?? null, createdAt: ago((o.daysAgo ?? 0) * DAY + 10) },
  });
}

async function storyboard(projectId: string, scope: 'FULL' | 'PARTIAL', version: number) {
  const script = (await db.script.findFirst({ where: { projectId } })) ?? (await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } }));
  return db.storyboard.create({ data: { projectId, scriptId: script.id, version, status: 'APPROVED', scope } });
}

/** A render job that ran for `seconds`, of a whole-film storyboard or of a preview. */
async function rendered(projectId: string, scope: 'FULL' | 'PARTIAL', seconds: number, version: number) {
  const board = await storyboard(projectId, scope, version);
  const job = await ran(projectId, 'ANIMATION_RENDER', seconds);
  await db.animationRender.create({ data: { projectId, storyboardId: board.id, storyboardVersion: board.version, status: 'SUCCEEDED', maxCostUsd: 3, jobId: job.id } });
}

/** A voice job that ran for `seconds`, narrating the whole script or auditioning a few lines. */
async function narrated(projectId: string, kind: 'AUDITION' | 'FULL', seconds: number, number: number) {
  const script = (await db.script.findFirst({ where: { projectId } })) ?? (await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } }));
  const lv = (await db.languageVersion.findFirst({ where: { projectId } })) ?? (await db.languageVersion.create({ data: { projectId, language: 'en' } }));
  const profile = (await db.voiceProfile.findFirst()) ?? (await db.voiceProfile.create({ data: { name: 'Narrator', version: 1, provider: 'mock', voiceId: 'mock-voice', modelId: 'mock-model', language: 'en', outputFormat: 'mp3_44100_128', config: {} } }));
  const run = await db.voiceRun.create({ data: { projectId, languageVersionId: lv.id, scriptId: script.id, profileId: profile.id, number, kind, scope: {}, strategy: 'PLAIN', settings: {} } });
  await ran(projectId, 'VOICE', seconds, { input: { runIds: [run.id] } });
}

const rowsOf = (rows: Awaited<ReturnType<typeof measureDurations>>, type: string) => rows.filter((r) => r.type === type);

describe('what is measured', () => {
  it('is nothing on an empty studio, in one statement', async () => {
    let statements = 0;
    const client = db.$extends({ query: { $allOperations: ({ args, query }) => (statements++, query(args)) } }) as unknown as ProgressDb;
    expect(await measureDurations(client, NOW)).toEqual([]);
    expect(statements).toBe(1);
  });

  it('reads real runs only: succeeded, not mock, longer than five seconds, of the last 120 days', async () => {
    const alpha = await channel('alpha');
    const film = await project({ channelId: alpha.id });
    for (const seconds of [100, 200, 300, 400]) await ran(film.id, 'RESEARCH', seconds);
    // None of these says how long research takes.
    await ran(film.id, 'RESEARCH', 9_000, { isMock: true });
    await ran(film.id, 'RESEARCH', 9_000, { status: 'FAILED' });
    await ran(film.id, 'RESEARCH', 9_000, { status: 'CANCELLED' });
    await ran(film.id, 'RESEARCH', 2);
    await ran(film.id, 'RESEARCH', 9_000, { endedAgo: 121 * DAY });
    await db.job.create({ data: { projectId: film.id, type: 'RESEARCH', status: 'RUNNING', phaseSeq: 3, attempts: 1, startedAt: ago(300), lockedAt: ago(0.1) } });
    // One from 119 days ago still counts.
    await ran(film.id, 'SCRIPT', 600, { endedAgo: 119 * DAY });

    const rows = await measureDurations(db, NOW);
    const figures = { samples: 4, p25Sec: 175, p50Sec: 250, p75Sec: 325, p90Sec: 370 };
    expect(rowsOf(rows, 'RESEARCH')).toEqual([
      { type: 'RESEARCH', scope: 'CHANNEL', kind: 'FILM', channelId: alpha.id, ...figures },
      { type: 'RESEARCH', scope: 'KIND', kind: 'FILM', channelId: null, ...figures },
      { type: 'RESEARCH', scope: 'TYPE', kind: null, channelId: null, ...figures },
    ]);
    expect(rowsOf(rows, 'SCRIPT').map((r) => [r.scope, r.samples, r.p50Sec])).toEqual([['CHANNEL', 1, 600], ['KIND', 1, 600], ['TYPE', 1, 600]]);
    expect(new Set(rows.map((r) => r.type))).toEqual(new Set(['RESEARCH', 'SCRIPT']));
  });

  it('groups by channel and project kind, by kind, and overall, and each film takes the nearest with three runs', async () => {
    const alpha = await channel('alpha');
    const beta = await channel('beta');
    const a = await project({ channelId: alpha.id });
    const b = await project({ channelId: beta.id });
    const loose = await project();
    const story = await project({ channelId: alpha.id, kind: 'EPISODE_STORY' });
    for (const seconds of [100, 200, 300, 400]) await ran(a.id, 'RESEARCH', seconds);
    for (const seconds of [1_000, 2_000]) await ran(b.id, 'RESEARCH', seconds);
    await ran(loose.id, 'RESEARCH', 500);
    for (const seconds of [4_000, 4_000, 4_000]) await ran(story.id, 'RESEARCH', seconds);

    const rows = rowsOf(await measureDurations(db, NOW), 'RESEARCH');
    const brief = (scope: string, kind: string | null, channelId: string | null) => {
      const r = rows.find((x) => x.scope === scope && x.kind === kind && x.channelId === channelId);
      return r ? [r.samples, r.p50Sec] : null;
    };
    expect(rows).toHaveLength(7);
    expect(brief('CHANNEL', 'FILM', alpha.id)).toEqual([4, 250]);
    expect(brief('CHANNEL', 'FILM', beta.id)).toEqual([2, 1_500]);
    // Films in no channel are a group of their own.
    expect(brief('CHANNEL', 'FILM', null)).toEqual([1, 500]);
    expect(brief('CHANNEL', 'EPISODE_STORY', alpha.id)).toEqual([3, 4_000]);
    // 100, 200, 300, 400, 500, 1,000, 2,000.
    expect(brief('KIND', 'FILM', null)).toEqual([7, 400]);
    expect(brief('KIND', 'EPISODE_STORY', null)).toEqual([3, 4_000]);
    // The same seven and three stories at 4,000: the median is between 500 and 1,000.
    expect(brief('TYPE', null, null)).toEqual([10, 750]);

    const research = (kind: string, channelId: string | null) => unitDurationViews(rows, kind, channelId).find((u) => u.unit === 'RESEARCH')!;
    expect(research('FILM', alpha.id)).toMatchObject({ source: 'MEASURED', scope: 'CHANNEL', samples: 4, midSec: 250 });
    expect(research('FILM', beta.id)).toMatchObject({ source: 'MEASURED', scope: 'KIND', samples: 7, midSec: 400 });
    expect(research('FILM', null)).toMatchObject({ source: 'MEASURED', scope: 'KIND', samples: 7, midSec: 400 });
    expect(research('EPISODE_STORY', alpha.id)).toMatchObject({ source: 'MEASURED', scope: 'CHANNEL', samples: 3, midSec: 4_000 });
    expect(research('EPISODE_FRAME', alpha.id)).toMatchObject({ source: 'MEASURED', scope: 'TYPE', samples: 10, midSec: 750 });
  });

  it('times a render by renders of the whole film, and a narration by narrations of the whole script', async () => {
    const film = await project();
    await rendered(film.id, 'FULL', 3_000, 1);
    await rendered(film.id, 'FULL', 3_600, 2);
    await rendered(film.id, 'FULL', 4_200, 3);
    // Previews: a fraction of the length, and of the time.
    for (const version of [4, 5, 6, 7]) await rendered(film.id, 'PARTIAL', 300, version);
    // A render job with no render row (it failed before it made one, then was marked done by hand): not counted.
    await ran(film.id, 'ANIMATION_RENDER', 50);

    await narrated(film.id, 'FULL', 280, 1);
    await narrated(film.id, 'FULL', 300, 2);
    await narrated(film.id, 'FULL', 340, 3);
    for (const number of [4, 5, 6, 7]) await narrated(film.id, 'AUDITION', 20, number);
    // A voice job naming no run.
    await ran(film.id, 'VOICE', 15);

    const rows = await measureDurations(db, NOW);
    expect(rowsOf(rows, 'ANIMATION_RENDER').find((r) => r.scope === 'TYPE')).toMatchObject({ samples: 3, p25Sec: 3_300, p50Sec: 3_600, p75Sec: 3_900 });
    expect(rowsOf(rows, 'VOICE').find((r) => r.scope === 'TYPE')).toMatchObject({ samples: 3, p50Sec: 300 });
    const units = unitDurationViews(rows, 'FILM', null);
    expect(units.find((u) => u.unit === 'RENDER')).toMatchObject({ source: 'MEASURED', midSec: 3_600, lowSec: 3_300, highSec: 3_900 });
    expect(units.find((u) => u.unit === 'NARRATION')).toMatchObject({ source: 'MEASURED', midSec: 300 });
  });

  it('measures whole units only: a job that does part of a unit under the same type is left out', async () => {
    const film = await project();
    // The whole of each unit, three times.
    await narrated(film.id, 'FULL', 280, 1);
    await narrated(film.id, 'FULL', 300, 2);
    await narrated(film.id, 'FULL', 340, 3);
    const wholeRun = await db.voiceRun.findFirstOrThrow({ where: { projectId: film.id, kind: 'FULL' } });
    for (const seconds of [1_000, 1_100, 1_200]) await ran(film.id, 'VISUAL_PLAN', seconds, { input: { mode: 'GENERATE', narration: { runId: wholeRun.id } } });
    // A first draft (no revise), a whole rewrite to a brief (revise with no sections), and a job queued with no input.
    await ran(film.id, 'SCRIPT', 600);
    await ran(film.id, 'SCRIPT', 640, { input: { notes: 'Tighter', revise: { baseVersion: 1, sections: [] } } });
    await ran(film.id, 'SCRIPT', 700, { input: {} });

    // Each shape of PARTIAL_RUNS, as its service queues it: several short runs that would drag every figure down.
    const partial: Record<string, { type: 'VOICE' | 'VISUAL_PLAN' | 'SCRIPT'; inputs: unknown[] }> = {
      'new takes of some passages of a narration': { type: 'VOICE', inputs: [{ runIds: [wholeRun.id], generationIds: ['g1', 'g2'] }] },
      're-plan of some beats of a storyboard': { type: 'VISUAL_PLAN', inputs: [{ mode: 'BEATS', beatKeys: ['1.2'], base: { version: 1 } }, { mode: 'APPROACH', base: { version: 1 } }] },
      'rewrite of some sections of a script': { type: 'SCRIPT', inputs: [{ notes: 'Section 2 drags', revise: { baseVersion: 1, sections: ['2'] } }] },
      'fact check of a script as it stands': { type: 'SCRIPT', inputs: [{ revise: { baseVersion: 1, sections: [], factCheck: true } }] },
      'refinement or narration pass over a written script': { type: 'SCRIPT', inputs: [{ revise: { baseVersion: 1, sections: [], refine: true } }, { revise: { baseVersion: 1, sections: [], refine: false, narration: true } }] },
    };
    // Every shape the table names has an example here, and the other way round.
    expect(Object.keys(partial).sort()).toEqual(PARTIAL_RUNS.map((p) => p.what).sort());
    for (const p of PARTIAL_RUNS) expect(partial[p.what]!.type, p.what).toBe(p.type);

    const figures = async () => {
      const rows = await measureDurations(db, NOW);
      const of = (type: string) => rows.find((r) => r.type === type && r.scope === 'TYPE');
      return { VOICE: [of('VOICE')?.samples, of('VOICE')?.p50Sec], VISUAL_PLAN: [of('VISUAL_PLAN')?.samples, of('VISUAL_PLAN')?.p50Sec], SCRIPT: [of('SCRIPT')?.samples, of('SCRIPT')?.p50Sec] };
    };
    const whole = { VOICE: [3, 300], VISUAL_PLAN: [3, 1_100], SCRIPT: [3, 640] };
    expect(await figures()).toEqual(whole);
    for (const [what, { type, inputs }] of Object.entries(partial)) {
      for (const input of inputs) for (let i = 0; i < 4; i++) await ran(film.id, type, 20, { input });
      expect(await figures(), what).toEqual(whole);
    }
    const units = unitDurationViews(await measureDurations(db, NOW), 'FILM', null);
    expect(units.find((u) => u.unit === 'NARRATION')).toMatchObject({ source: 'MEASURED', samples: 3, midSec: 300 });
    expect(units.find((u) => u.unit === 'STORYBOARD')).toMatchObject({ source: 'MEASURED', samples: 3, midSec: 1_100 });
    expect(units.find((u) => u.unit === 'SCRIPT')).toMatchObject({ source: 'MEASURED', samples: 3, midSec: 640 });
  });

  it('does not let one run of five hours set the slow mark at four hours', async () => {
    const film = await project();
    await rendered(film.id, 'FULL', 600, 1);
    await rendered(film.id, 'FULL', 700, 2);
    await rendered(film.id, 'FULL', 18_000, 3);
    const rows = await measureDurations(db, NOW);
    expect(rows.find((r) => r.type === 'ANIMATION_RENDER' && r.scope === 'TYPE')).toMatchObject({ samples: 3, p25Sec: 650, p50Sec: 700, p75Sec: 9350, p90Sec: 14_540 });
    // max(p75, min(p90, 3 × median)) = max(9,350, min(14,540, 2,100)): the 75th percentile, not the 90th.
    expect(unitDurationViews(rows, 'FILM', null).find((u) => u.unit === 'RENDER')).toMatchObject({ source: 'MEASURED', midSec: 700, highSec: 9350, slowSec: 9350 });
  });

  it('times the Judge by its own call at each gate', async () => {
    const film = await project();
    for (const ms of [20_000, 30_000, 40_000]) await judged(film.id, 'SCRIPT', ms);
    await judged(film.id, 'SCRIPT', 900_000, { isMock: true });
    await judged(film.id, 'SCRIPT', 900_000, { daysAgo: 121 });
    // Decided by the pre-checks: no call.
    await judged(film.id, 'SCRIPT', null);
    await judged(film.id, 'RESEARCH', 12_340);

    const rows = await measureDurations(db, NOW);
    expect(rowsOf(rows, 'JUDGE:SCRIPT').find((r) => r.scope === 'TYPE')).toEqual({ type: 'JUDGE:SCRIPT', scope: 'TYPE', kind: null, channelId: null, samples: 3, p25Sec: 25, p50Sec: 30, p75Sec: 35, p90Sec: 38 });
    expect(rowsOf(rows, 'JUDGE:RESEARCH').find((r) => r.scope === 'TYPE')).toMatchObject({ samples: 1, p50Sec: 12.3 });
    const units = unitDurationViews(rows, 'FILM', null);
    expect(units.find((u) => u.unit === 'SCRIPT_GATE')).toMatchObject({ source: 'MEASURED', measuredFrom: 'JUDGE:SCRIPT', lowSec: 25, midSec: 30, highSec: 35, slowSec: 38 });
    expect(units.find((u) => u.unit === 'RESEARCH_GATE')).toMatchObject({ source: 'SEED', midSec: 60 });
  });
});

describe('the board with measured durations', () => {
  const CONFIG = { videoCapUsd: 15, autopilotEnabled: true, workerConcurrency: 1, lockTimeoutMs: 900_000 };

  it('estimates the work left, and flags a slow job, from what the channel measured', async () => {
    const alpha = await channel('alpha');
    const done = await project({ channelId: alpha.id, title: 'Done before' });
    for (const seconds of [400, 500, 600]) await ran(done.id, 'RESEARCH', seconds);
    const film = await project({ channelId: alpha.id, status: 'RESEARCHING', title: 'In research' });
    // Running for 10 minutes: under the seed's 2,000 s, past this channel's 90th percentile (580 s).
    await db.job.create({ data: { projectId: film.id, type: 'RESEARCH', status: 'RUNNING', phaseSeq: 3, attempts: 1, createdAt: ago(11), runAfter: ago(11), startedAt: ago(10), lockedAt: ago(0.1) } });

    const durations = new ProgressDurations(db, { now: () => NOW });
    const seeded: ProgressDeps = { db, config: CONFIG, now: () => NOW };
    const measured: ProgressDeps = { ...seeded, durations: (channelId) => durations.unitsFor(channelId) };
    const card = async (deps: ProgressDeps) => (await productionsBoard(deps, {})).items.find((c) => c.title === 'In research')!;

    const before = await card(seeded);
    expect(before.waitingOn).toMatchObject({ who: 'WORKER', code: 'RUNNING' });
    expect(before.timing.slow).toBe(false);
    expect(before.timing.left?.basis).toBe('SEEDED');

    const after = await card(measured);
    expect(after.waitingOn).toMatchObject({ who: 'WORKER', code: 'SLOW' });
    expect(after.waitingOn.reason).toBe('Taking longer than usual (usually about 8 min)');
    expect(after.timing.slow).toBe(true);
    expect(after.health).toBe('ATTENTION');
    // Research is measured and everything after it is still a seed.
    expect(after.timing.left?.basis).toBe('MIXED');
    expect(after.timing.left!.midSec).toBeLessThan(before.timing.left!.midSec);
    // The same film, the same step: only the weights and the estimate differ.
    expect(after.step).toEqual(before.step);

    // The table is measured once for any number of boards.
    let statements = 0;
    const client = db.$extends({ query: { $allOperations: ({ args, query }) => (statements++, query(args)) } }) as unknown as ProgressDb;
    const shared = new ProgressDurations(client, { now: () => NOW });
    const deps: ProgressDeps = { db: client, config: CONFIG, now: () => NOW, durations: (channelId) => shared.unitsFor(channelId) };
    await productionsBoard(deps, {});
    const first = statements;
    await productionsBoard(deps, {});
    expect(statements - first).toBe(first - 1);
  });
});
