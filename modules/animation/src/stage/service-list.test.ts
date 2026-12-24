import { ANIMATION_RENDER_LIST_LIMIT, AnimationRenderReport } from '@docengine/core';
import type { Database } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { AnimationService, toRenderView, type AnimationServiceDeps } from './service.ts';

/**
 * The project's list of renders is asked for every two seconds while a render runs. It carries the newest renders
 * without their two large columns (the report and the spec); the one render that is shown is read by itself, with its
 * report. These tests keep both reads narrow, and the list's rows equal to what the full view says of the same render.
 */

const PROJECT = '01900000-0000-7000-8000-00000000aaaa';
const rid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const report = (durationMs: unknown = 110_000) => ({
  width: 1920,
  height: 1080,
  durationMs,
  scenes: { total: 0, byTemplate: {}, bySource: {}, list: [] },
  fallbacks: [],
  newCast: [],
  missingCast: [],
  music: { narrationOnly: true, coverage: 0, cues: [], attributions: [], notes: [] },
  levels: null,
  loudness: null,
  stillCheck: { maxStaticHoldMs: 3000, ok: true, scenes: [] },
  probe: null,
  checks: [],
  checksPassed: true,
  render: null,
  costs: { estimateUsd: 0.4, ceilingUsd: 3, spentUsd: 0.25, aiUsd: 0.24, imagesUsd: 0.01 },
  stepsMs: {},
});

interface Row {
  id: string;
  projectId: string;
  storyboardId: string;
  storyboardVersion: number;
  voiceAssemblyId: string | null;
  status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  jobId: string | null;
  assetId: string | null;
  estimatedCostUsd: number | null;
  maxCostUsd: number;
  costUsd: number | null;
  checksPassed: boolean | null;
  error: string | null;
  createdBy: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  spec: unknown;
  report: unknown;
  job: { id: string; status: string; error: string | null; payload: unknown } | null;
}

/** Render n of the project, made on day n (a higher n is newer). */
const row = (n: number, over: Partial<Row> = {}): Row => ({
  id: rid(n),
  projectId: PROJECT,
  storyboardId: 'sb-1',
  storyboardVersion: 1,
  voiceAssemblyId: null,
  status: 'FAILED',
  jobId: null,
  assetId: null,
  estimatedCostUsd: 0.4,
  maxCostUsd: 3,
  costUsd: null,
  checksPassed: null,
  error: 'the render stopped',
  createdBy: 'owner',
  createdAt: new Date(Date.UTC(2026, 0, n, 10)),
  startedAt: null,
  finishedAt: null,
  spec: null,
  report: null,
  job: null,
  ...over,
});
const succeeded = (n: number, over: Partial<Row> = {}) =>
  row(n, { status: 'SUCCEEDED', assetId: `asset-${n}`, costUsd: 0.25, checksPassed: true, error: null, finishedAt: new Date(Date.UTC(2026, 0, n, 11)), spec: { scenes: ['a whole film'] }, report: report(), ...over });
const jobOf = (status: string, error: string | null = null) => ({ id: 'job-1', status, error, payload: { large: true } });

type Args = { where?: Record<string, unknown>; orderBy?: unknown; take?: number; select?: Record<string, unknown> };

/** Only what `select` names, as the database answers (a relation's own select too). */
function pick(value: unknown, select: Record<string, unknown>): Record<string, unknown> {
  const from = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(select).map(([k, v]) => {
      const inner = from[k];
      return [k, v === true || inner === null || inner === undefined ? inner : pick(inner, (v as { select: Record<string, unknown> }).select)];
    }),
  );
}

/** A database that holds these renders, answers the service's own questions and remembers them. */
function fakeDb(rows: Row[]) {
  const asked: { op: string; args: Args }[] = [];
  const raw: { sql: string; values: unknown[] }[] = [];
  const matching = (args: Args) => {
    const w = (args.where ?? {}) as { projectId?: string; id?: string | { notIn: string[] }; status?: string | { in: string[] } };
    const found = rows
      .filter((r) => w.projectId === undefined || r.projectId === w.projectId)
      .filter((r) => (w.id === undefined ? true : typeof w.id === 'string' ? r.id === w.id : !w.id.notIn.includes(r.id)))
      .filter((r) => (w.status === undefined ? true : typeof w.status === 'string' ? r.status === w.status : w.status.in.includes(r.status)))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
    const taken = args.take === undefined ? found : found.slice(0, args.take);
    if (!args.select) throw new Error('every read of a render names its columns');
    return taken.map((r) => pick(r, args.select!));
  };
  const db = {
    project: { findUnique: async ({ where }: { where: { id?: string; slug?: string } }) => (where.id === PROJECT || where.slug === 'a-story' ? { id: PROJECT, slug: 'a-story' } : null) },
    animationRender: {
      findMany: async (args: Args) => (asked.push({ op: 'findMany', args }), matching(args)),
      findFirst: async (args: Args) => (asked.push({ op: 'findFirst', args }), matching(args)[0] ?? null),
      findUnique: async (args: Args) => (asked.push({ op: 'findUnique', args }), matching(args)[0] ?? null),
    },
    // The one raw read: each asked render's length, where its report gives a number (as the SQL's own filter has it).
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      raw.push({ sql: strings.join('?'), values });
      const ids = values[0] as string[];
      return rows.flatMap((r) => {
        const ms = (r.report as { durationMs?: unknown } | null)?.durationMs;
        return ids.includes(r.id) && typeof ms === 'number' ? [{ id: r.id, durationMs: ms }] : [];
      });
    },
  };
  const service = new AnimationService({ db: db as unknown as Database, ceilingUsd: 3, realStage: true } as unknown as AnimationServiceDeps);
  return { service, asked, raw };
}

/** What the full view says of the row, less its report: what a row of the list must say too. */
const listed = (r: Row, durationMs: number | null) => {
  const { report: _report, ...fields } = toRenderView(r as unknown as Parameters<typeof toRenderView>[0]);
  return { ...fields, durationMs };
};

describe("a project's list of renders", () => {
  it('the fixture is a report the contract reads', () => {
    expect(AnimationRenderReport.safeParse(report()).success).toBe(true);
  });

  it('carries each render without its report or its spec, and says of the report only the length of the video', async () => {
    const rows = [succeeded(3, { jobId: 'job-1', job: jobOf('SUCCEEDED') }), row(2, { status: 'RUNNING', error: null, jobId: 'job-1', job: jobOf('RUNNING') }), row(1)];
    const { service, asked, raw } = fakeDb(rows);
    const list = await service.list('a-story');

    expect(list).toEqual([listed(rows[0]!, 110_000), listed(rows[1]!, null), listed(rows[2]!, null)]);
    for (const r of list) {
      expect(r).not.toHaveProperty('report');
      expect(r).not.toHaveProperty('spec');
    }
    expect(list[0]).toMatchObject({ id: rid(3), status: 'SUCCEEDED', videoUrl: '/api/media/asset-3', costUsd: 0.25, checksPassed: true, durationMs: 110_000 });

    // The database is asked for neither large column, and for no more than the list's own number of rows.
    expect(asked).toHaveLength(1);
    const { args } = asked[0]!;
    expect(args.select).not.toHaveProperty('report');
    expect(args.select).not.toHaveProperty('spec');
    expect(args.select).toMatchObject({ job: { select: { status: true, error: true } } });
    expect(args.take).toBe(ANIMATION_RENDER_LIST_LIMIT);
    expect(args.where).toEqual({ projectId: PROJECT });
    // The lengths: one read for all the rows, of the one number.
    expect(raw).toHaveLength(1);
    expect(raw[0]!.values).toEqual([[rid(3), rid(2), rid(1)]]);
    expect(raw[0]!.sql).toMatch(/report->>'durationMs'/);
    expect(raw[0]!.sql).not.toMatch(/\bspec\b|SELECT \*|, report\b/);
  });

  it('a render left waiting by a job that was cancelled or failed reads FAILED, with the job\'s error, as its own view does', async () => {
    const rows = [row(2, { status: 'QUEUED', error: null, jobId: 'job-1', job: jobOf('CANCELLED', 'Cancelled by the owner') }), row(1, { status: 'RUNNING', error: null, jobId: 'job-1', job: jobOf('FAILED', 'The worker stopped') })];
    const { service } = fakeDb(rows);
    const list = await service.list(PROJECT);
    expect(list).toEqual(rows.map((r) => listed(r, null)));
    expect(list.map((r) => [r.status, r.error])).toEqual([
      ['FAILED', 'Cancelled by the owner'],
      ['FAILED', 'The worker stopped'],
    ]);
  });

  it('a length is given only where the report says a whole number of milliseconds (a report get cannot read has none)', async () => {
    const rows = [succeeded(4, { report: report(1500.5) }), succeeded(3, { report: report('110000') }), succeeded(2, { report: report(-1) }), succeeded(1, { report: report(0) })];
    const { service } = fakeDb(rows);
    expect((await service.list(PROJECT)).map((r) => r.durationMs)).toEqual([null, null, null, 0]);
  });

  it('a project with no render: an empty list, and nothing more is asked', async () => {
    const { service, asked, raw } = fakeDb([]);
    expect(await service.list(PROJECT)).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(raw).toHaveLength(0);
  });

  it('stops at the newest renders', async () => {
    const rows = Array.from({ length: ANIMATION_RENDER_LIST_LIMIT + 5 }, (_, i) => succeeded(i + 1));
    const { service, asked } = fakeDb(rows);
    const list = await service.list(PROJECT);
    expect(list.map((r) => r.id)).toEqual(Array.from({ length: ANIMATION_RENDER_LIST_LIMIT }, (_, i) => rid(ANIMATION_RENDER_LIST_LIMIT + 5 - i)));
    // The newest ones hold a finished render and none is under way among the older ones: one more small read, no more.
    expect(asked.map((a) => a.op)).toEqual(['findMany', 'findMany']);
    expect(asked[1]!.args.where).toMatchObject({ status: { in: ['QUEUED', 'RUNNING'] } });
  });

  it('where the newest renders hold neither, the render under way and the newest finished one are added after them', async () => {
    const newest = Array.from({ length: ANIMATION_RENDER_LIST_LIMIT }, (_, i) => row(i + 10));
    const older = [
      succeeded(8),
      // Left waiting by a cancelled job: it reads FAILED, so it is not the render under way.
      row(7, { status: 'QUEUED', error: null, jobId: 'job-1', job: jobOf('CANCELLED') }),
      row(6, { status: 'RUNNING', error: null, jobId: 'job-1', job: jobOf('RUNNING') }),
      succeeded(5),
      row(4, { status: 'QUEUED', error: null }),
    ];
    const { service, asked } = fakeDb([...newest, ...older]);
    const list = await service.list(PROJECT);

    expect(list).toHaveLength(ANIMATION_RENDER_LIST_LIMIT + 2);
    expect(list.slice(ANIMATION_RENDER_LIST_LIMIT)).toEqual([listed(older[0]!, 110_000), listed(older[2]!, null)]);
    // What the page looks up in the list is in it: the render under way, and the newest finished one.
    expect(list.find((r) => r.status === 'QUEUED' || r.status === 'RUNNING')?.id).toBe(rid(6));
    expect(list.find((r) => r.status === 'SUCCEEDED')?.id).toBe(rid(8));
    // Still newest first.
    expect(list.map((r) => r.createdAt)).toEqual([...list.map((r) => r.createdAt)].sort().reverse());
    for (const a of asked) {
      expect(a.args.select).not.toHaveProperty('report');
      expect(a.args.select).not.toHaveProperty('spec');
    }
  });

  it('where the newest renders hold both, nothing older is asked for', async () => {
    const rows = [row(40, { status: 'RUNNING', error: null, jobId: 'job-1', job: jobOf('RUNNING') }), succeeded(39), ...Array.from({ length: ANIMATION_RENDER_LIST_LIMIT }, (_, i) => succeeded(i + 1))];
    const { service, asked } = fakeDb(rows);
    expect(await service.list(PROJECT)).toHaveLength(ANIMATION_RENDER_LIST_LIMIT);
    expect(asked).toHaveLength(1);
  });
});

describe('one render', () => {
  it('is read with its report and without its spec', async () => {
    const rows = [succeeded(2, { jobId: 'job-1', job: jobOf('SUCCEEDED') }), row(1)];
    const { service, asked } = fakeDb(rows);
    const view = await service.get(rid(2));

    expect(view).toEqual(toRenderView(rows[0] as unknown as Parameters<typeof toRenderView>[0]));
    expect(view.report).toEqual(report());
    expect(view).not.toHaveProperty('spec');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.args.select).toMatchObject({ report: true });
    expect(asked[0]!.args.select).not.toHaveProperty('spec');
    expect((await service.get(rid(1))).report).toBeNull();
  });

  it('a report the contract cannot read is no report, as before', async () => {
    const { service } = fakeDb([succeeded(1, { report: { durationMs: 110_000 } })]);
    expect((await service.get(rid(1))).report).toBeNull();
  });

  it('an unknown render is not found', async () => {
    const { service } = fakeDb([row(1)]);
    await expect(service.get(rid(9))).rejects.toThrow(/not found/i);
  });
});
