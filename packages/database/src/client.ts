import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from './generated/prisma/client.ts';

export interface DatabaseOptions {
  connectionString: string;
  /** Connection pool size. Keep modest on Railway's smaller Postgres plans. */
  maxConnections?: number;
  /** Other time limits than DATABASE_LIMITS (tests). */
  limits?: Partial<typeof DATABASE_LIMITS>;
}

/**
 * KI-970: how long the app waits for the database before it says so. There were no limits: it waited for ever for a
 * free connection, for a row held elsewhere, and for the answer of a server that had gone without closing.
 *
 * Wide on purpose. The longest transactions in the code are given 60 s; the video is made in this same process, so a
 * busy moment there must not read as a database that does not answer (30 s to connect, not less). Migrations are run by
 * Prisma's own command with a connection of its own, so none of these limits touch them.
 */
export const DATABASE_LIMITS = {
  /** A connection that is quiet for this long is asked whether the other end is still there. */
  keepAliveMs: 10_000,
  /** Getting a connection: a free one of the pool, or a new one. */
  connectMs: 30_000,
  /** One statement, start to finish. */
  statementMs: 120_000,
  /** Waiting for a row or a lock another transaction holds. */
  lockMs: 60_000,
  /** An open transaction nothing is asked of. */
  idleInTransactionMs: 120_000,
};

/**
 * A pooled connection that sends one query at a time. Prisma's driver adapter
 * sends a transaction's included relations at once on the transaction's one
 * connection; pg queues them but warns that this is deprecated (pg 9 removes
 * it). Queue them here instead, in the order they were called, as pg ran them.
 */
class OneQueryAtATime extends pg.Client {
  #last: Promise<unknown> = Promise.resolve();
  // `any`: pg's query has many overloads, and this keeps every one of them.
  override query(...args: unknown[]): any {
    const [config, values, callback] = args;
    const plain = typeof values !== 'function' && typeof callback !== 'function' && typeof (config as { submit?: unknown } | null)?.submit !== 'function';
    if (!plain) return (super.query as (...a: unknown[]) => unknown)(...args); // pool.query's callback form, submittables: unchanged
    const run = this.#last.then(() => (super.query as (...a: unknown[]) => Promise<unknown>)(config, values));
    this.#last = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

/**
 * Creates a Prisma client using the node-postgres driver adapter (Prisma 7
 * has no bundled Rust query engine). Create one per process and reuse it.
 */
export function createDatabase(opts: DatabaseOptions): PrismaClient {
  if (!opts.connectionString) throw new Error('DATABASE_URL is not set');
  // Keep lock/lease clocks, raw SQL timestamps and Prisma Date parameters in the same zone
  // even when the server default uses a local offset. The server's own time limits go the same way (KI-970).
  const limits = { ...DATABASE_LIMITS, ...opts.limits };
  const settings = {
    timezone: 'UTC',
    statement_timeout: limits.statementMs,
    lock_timeout: limits.lockMs,
    idle_in_transaction_session_timeout: limits.idleInTransactionMs,
  };
  const adapter = new PrismaPg({
    connectionString: opts.connectionString,
    options: Object.entries(settings).map(([name, value]) => `-c ${name}=${value}`).join(' '),
    max: opts.maxConnections ?? 10,
    connectionTimeoutMillis: limits.connectMs,
    keepAlive: true,
    keepAliveInitialDelayMillis: limits.keepAliveMs,
    Client: OneQueryAtATime,
  });
  return new PrismaClient({ adapter });
}

export type Database = PrismaClient;
