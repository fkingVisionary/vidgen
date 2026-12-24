import { randomUUID } from 'node:crypto';
import type { Database } from '@docengine/database';

/**
 * A database kept in memory, for unit tests of what the runner and the batch helper write to the ledger: the few
 * tables they touch, each answering the `where` shapes they ask with (a value, `in`, `not`, `OR`, a job's status
 * through the row's `jobId`). Nothing else of Prisma is here: a test that needs more belongs with the integration
 * tests.
 */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

export interface MemoryDb {
  db: Database;
  jobs: Row[];
  calls: Row[];
  events: Row[];
  renders: Row[];
}

export function memoryDb(seed: { jobs?: Row[]; calls?: Row[]; events?: Row[]; renders?: Row[]; projects?: Row[] } = {}): MemoryDb {
  const jobs = seed.jobs ?? [];
  const calls = seed.calls ?? [];
  const events = seed.events ?? [];
  const renders = seed.renders ?? [];
  const tables: Record<string, Row[]> = { job: jobs, providerCall: calls, projectEvent: events, animationRender: renders };

  const matches = (row: Row, where: Where | undefined): boolean =>
    Object.entries(where ?? {}).every(([key, cond]) => {
      if (cond === undefined) return true;
      if (key === 'OR') return (cond as Where[]).some((w) => matches(row, w));
      const value = row[key] ?? null;
      if (cond === null || typeof cond !== 'object' || cond instanceof Date) return value === cond;
      const c = cond as Where;
      if ('in' in c) return (c.in as unknown[]).includes(value);
      if ('not' in c) return value !== c.not;
      // A filter on the row's job (the only relation asked about).
      const job = key === 'job' ? jobs.find((j) => j.id === row.jobId) : undefined;
      return !!job && matches(job, c);
    });

  const sorted = (rows: Row[], orderBy?: Record<string, 'asc' | 'desc'>): Row[] => {
    const [field, dir] = Object.entries(orderBy ?? {})[0] ?? [];
    if (!field) return rows;
    const time = (r: Row) => (r[field] instanceof Date ? (r[field] as Date).getTime() : Number(r[field] ?? 0));
    return [...rows].sort((a, b) => (dir === 'desc' ? time(b) - time(a) : time(a) - time(b)));
  };

  const table = (name: string) => {
    const rows = tables[name]!;
    const insert = (data: Row): Row => {
      const row: Row = { id: randomUUID(), createdAt: new Date(), ...(name === 'providerCall' ? { startedAt: new Date(), estimatedCostUsd: null, actualCostUsd: null, error: null } : {}), ...data };
      rows.push(row);
      return row;
    };
    const update = (where: Where, data: Row): Row[] => {
      const hit = rows.filter((r) => matches(r, where));
      for (const r of hit) Object.assign(r, data);
      return hit;
    };
    return {
      create: async ({ data }: { data: Row }) => insert(data),
      createMany: async ({ data }: { data: Row[] }) => ({ count: data.map(insert).length }),
      findMany: async ({ where, orderBy }: { where?: Where; orderBy?: Record<string, 'asc' | 'desc'> } = {}) => sorted(rows.filter((r) => matches(r, where)), orderBy),
      findFirst: async ({ where, orderBy }: { where?: Where; orderBy?: Record<string, 'asc' | 'desc'> } = {}) => sorted(rows.filter((r) => matches(r, where)), orderBy)[0] ?? null,
      findUnique: async ({ where }: { where: Where }) => rows.find((r) => matches(r, where)) ?? null,
      findUniqueOrThrow: async ({ where }: { where: Where }) => {
        const row = rows.find((r) => matches(r, where));
        if (!row) throw new Error(`no ${name} row for ${JSON.stringify(where)}`);
        return row;
      },
      update: async ({ where, data }: { where: Where; data: Row }) => {
        const [row] = update(where, data);
        if (!row) throw new Error(`no ${name} row for ${JSON.stringify(where)}`);
        return row;
      },
      updateMany: async ({ where, data }: { where?: Where; data: Row }) => ({ count: update(where ?? {}, data).length }),
    };
  };

  const db: Record<string, unknown> = {
    job: table('job'),
    providerCall: table('providerCall'),
    projectEvent: table('projectEvent'),
    animationRender: table('animationRender'),
    // A project is a film that goes on, unless the test gives its row (an episode's member, with its episode).
    project: {
      findUnique: async ({ where }: { where: Where }) => seed.projects?.find((p) => p.id === where.id) ?? { kind: 'FILM', archivedAt: null, episode: null },
      findUniqueOrThrow: async ({ where }: { where: Where }) => ({ id: where.id, masterLanguage: 'en' }),
    },
    languageVersion: { findUniqueOrThrow: async () => ({ id: 'lv-1' }) },
    // The runner's one raw read: its recheck of an abandoned claim, which a test's claim always passes.
    $queryRaw: async () => [{ id: 'claimed' }],
  };
  db.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  return { db: db as unknown as Database, jobs, calls, events, renders };
}
