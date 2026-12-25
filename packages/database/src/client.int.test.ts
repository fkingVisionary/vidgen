import { existsSync } from 'node:fs';
import { Socket } from 'node:net';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DATABASE_LIMITS, createDatabase, type Database } from './client.ts';
import { assertTestDatabaseUrl, countOverlappingQueries, truncateAll } from './testing.ts';

/**
 * The client createDatabase makes, against the test database: inside a
 * transaction Prisma sends a row's included relations at once, all on the
 * transaction's one connection. They must reach pg one at a time (pg 8 warns
 * about a query sent while another runs; pg 9 refuses it), with the same
 * rows as outside a transaction, and still after the pool is rebuilt.
 */

if (existsSync('.env')) process.loadEnvFile('.env');

describe('createDatabase', () => {
  const db = createDatabase({ connectionString: assertTestDatabaseUrl(process.env.TEST_DATABASE_URL), maxConnections: 2 });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("sends a transaction's included relations one query at a time on its connection, with the same rows, also after a reconnect", async () => {
    await truncateAll(db);
    const project = await db.project.create({ data: { slug: `overlap-${Date.now()}`, title: 'Overlap (test)', topic: 'Overlap (test)' } });
    await db.projectEvent.create({ data: { projectId: project.id, type: 'TEST', message: 'One event (test).' } });
    const read = (c: Pick<Database, 'project'>) => c.project.findUnique({ where: { id: project.id }, include: { jobs: true, events: true, approvals: true, scripts: { include: { blocks: true, scenes: true } } } });

    const inTx = await countOverlappingQueries(() => db.$transaction((tx) => read(tx)));
    expect(inTx.overlapping).toBe(0);
    expect(inTx.result).toEqual(await read(db));
    expect(inTx.result!.events).toHaveLength(1);

    // The pool is made again after a disconnect: its connections queue the same way.
    await db.$disconnect();
    expect((await countOverlappingQueries(() => db.$transaction((tx) => read(tx)))).overlapping).toBe(0);
  });

  it('waits for the database only so long (KI-970): the limits are set on every connection, in UTC as before', async () => {
    const [set] = await db.$queryRaw<Record<string, string>[]>`
      SELECT current_setting('statement_timeout') AS statement, current_setting('lock_timeout') AS lock,
             current_setting('idle_in_transaction_session_timeout') AS idle, current_setting('timezone') AS zone`;
    expect(set).toEqual({ statement: '2min', lock: '1min', idle: '2min', zone: 'UTC' });
  });

  it('asks a quiet connection whether the other end is still there (KI-970)', async () => {
    const asked = vi.spyOn(Socket.prototype, 'setKeepAlive');
    const fresh = createDatabase({ connectionString: assertTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
    try {
      await fresh.$queryRaw`SELECT 1 AS one`;
      expect(asked).toHaveBeenCalledWith(true, DATABASE_LIMITS.keepAliveMs);
    } finally {
      asked.mockRestore();
      await fresh.$disconnect();
    }
  });

  it('gives up a statement, a lock and a busy pool at their limits, and goes on working after each', async () => {
    const limits = { statementMs: 600, lockMs: 200, connectMs: 300 };
    const quick = createDatabase({ connectionString: assertTestDatabaseUrl(process.env.TEST_DATABASE_URL), maxConnections: 1, limits });
    try {
      await expect(quick.$queryRaw`SELECT pg_sleep(5)::text`).rejects.toThrow(/statement timeout/);
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`LOCK TABLE project_events IN ACCESS EXCLUSIVE MODE`;
        await expect(quick.projectEvent.count()).rejects.toThrow(/lock timeout/);
      });
      const busy = quick.$queryRaw`SELECT pg_sleep(0.5)::text`.then(() => 'done');
      await expect(quick.projectEvent.count()).rejects.toThrow(/timeout exceeded when trying to connect/);
      expect(await busy).toBe('done');
      expect(await quick.projectEvent.count()).toBeGreaterThanOrEqual(0);
    } finally {
      await quick.$disconnect();
    }
  });
});
