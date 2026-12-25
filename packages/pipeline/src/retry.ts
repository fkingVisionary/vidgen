import type { ProviderKind } from '@docengine/core';
import { ProviderError, type ProviderInfo } from '@docengine/providers';

/**
 * How long a failed try waits before the next one (KI-970). Every failure was tried again after 5 and 10 seconds and
 * then given up, whatever its reason, so a service that was away for a few minutes ended a job that nothing was
 * wrong with. A service that is down is waited for; any other error keeps the short pauses.
 */

/** The waits before the 2nd, 3rd, 4th try … when a service was down; the last one is used for every later try. */
export const SERVICE_RETRY_DELAYS_MS: readonly number[] = [1, 5, 15, 30].map((minutes) => minutes * 60_000);

/** An attempt that ran this long and got something done gets its try back … */
export const PROGRESS_AFTER_MS = 10 * 60_000;
/** … but a job never has more tries than this, however much each of them did. */
export const MOST_ATTEMPTS = 8;

/**
 * The wait after a try found a service down, by how many tries in a row have failed (1 for the first) and how many the
 * job has left. Before its last try it is never the shortest one: after that try the job is given up.
 */
export function serviceRetryDelayMs(
  inARow: number, left: number, delays: readonly number[] = SERVICE_RETRY_DELAYS_MS,
): number {
  const nth = Math.max(inARow, left <= 1 ? 2 : 1);
  return delays[Math.min(nth, delays.length) - 1] ?? 0;
}

const SERVICES: Record<ProviderKind, string> = {
  AI: 'The AI service',
  RESEARCH: 'The web search',
  VOICE: 'The voice service',
  IMAGE: 'The picture service',
  MUSIC: 'The music service',
  VIDEO: 'The video service',
  STORAGE: 'The file storage',
  RENDER: 'The render service',
  PUBLISHING: 'The publishing service',
};
type Provider = { info: Pick<ProviderInfo, 'kind' | 'name' | 'mock'> };

/** What a provider does, in words the owner knows; a mock, or one that is not in use here, by its own name. */
function serviceWords(name: string, providers: readonly Provider[]): string {
  const info = providers.find((p) => p.info.name === name)?.info;
  return info && !info.mock ? SERVICES[info.kind] : `The ${name} service`;
}

/**
 * What was down, in plain words ("The AI service is busy (HTTP 429)"), when an error is a service's passing fault and
 * not the job's own; null for every other error. An error may carry the service's one as its cause. `providers`: those
 * in use, which tell what a provider's name stands for.
 *
 * A provider's error is one when it may pass and says 429 or 5xx, or when no whole answer arrived (no status, or a
 * body that broke off). An answer that arrived and could not be used (it has its usage in `meta`) is not: the service
 * is up, and waiting for it would change nothing.
 */
export function serviceFault(err: unknown, providers: readonly Provider[] = []): string | null {
  for (const e of causes(err)) {
    if (e instanceof ProviderError) {
      if (!e.retryable) return null;
      const service = serviceWords(e.provider, providers);
      if (e.status === 429) return `${service} is busy (HTTP 429)`;
      if (e.status !== undefined && e.status >= 500) return `${service} is having trouble (HTTP ${e.status})`;
      return !e.meta && (e.status === undefined || e.status < 400) ? `${service} gave no usable answer` : null;
    }
    if (databaseAway(e)) return 'The database did not answer';
  }
  return null;
}

/** "in 5 minutes": a wait as the owner reads it beside the event's time. */
export function dueWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes < 1 ? 'in a moment' : minutes === 1 ? 'in a minute' : `in ${minutes} minutes`;
}

/** Prisma's own codes for a database that cannot be reached, closed the connection, or has none left to give. */
const PRISMA_AWAY = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2037']);
/** The driver adapter's names for the same (Prisma keeps them inside its error, with the code of the query's kind). */
const ADAPTER_AWAY = new Set(['DatabaseNotReachable', 'ConnectionClosed', 'SocketTimeout', 'TooManyConnections']);
/** Postgres: a connection exception, too many connections, or a server that is stopping or starting. */
const POSTGRES_AWAY = /^(08...|53300|57P0[123])$/;
/** What the driver throws as a plain Error when the connection is gone or none could be had in time. */
const DRIVER_AWAY =
  /^(Connection terminated|timeout exceeded when trying to connect|Client (has encountered a connection|was closed))/;
/**
 * What the network said while the driver looked the server up or connected, where Prisma passes it on as it is. It does
 * so for a refusal too when the server has two addresses (IPv4 and IPv6) and refused at both: Node then gives one
 * error for the two, which the adapter does not know as a connection's.
 */
const NETWORK_AWAY = new Set(['EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT']);

/** The database could not be reached, or the connection to it was lost, whatever was asked of it. */
export function databaseAway(err: unknown): boolean {
  const { code, message, inner } = databaseError(err);
  if (code && (PRISMA_AWAY.has(code) || NETWORK_AWAY.has(code))) return true;
  // P2028 also says that a transaction took too long, which is not the database's doing.
  if (code === 'P2028' && /Unable to start a transaction/.test(message)) return true;
  if (inner && (ADAPTER_AWAY.has(inner.kind ?? '') || POSTGRES_AWAY.test(inner.code ?? ''))) return true;
  return DRIVER_AWAY.test(message);
}

/**
 * A transaction that was rolled back for a reason that may be gone in a moment, so that doing it again is right: the
 * database was away, a lock was not had in time, two transactions met, or this one ran out of its time.
 */
export function transactionMayPass(err: unknown): boolean {
  const { code, inner } = databaseError(err);
  // EPIPE: a write to a connection just cut. Here it can only be the database's; elsewhere it may be another program's.
  return databaseAway(err) || ['P2028', 'P2034', 'EPIPE'].includes(code ?? '')
    || inner?.kind === 'TransactionWriteConflict' || /^(40001|40P01|55P03|57014)$/.test(inner?.code ?? '');
}

interface DatabaseError {
  code?: string;
  message: string;
  inner?: { kind?: string; code?: string };
}

function databaseError(err: unknown): DatabaseError {
  if (!(err instanceof Error)) return { message: '' };
  const e = err as Error & { code?: unknown; meta?: { driverAdapterError?: { cause?: unknown } } };
  const cause = e.meta?.driverAdapterError?.cause ?? (e.name === 'DriverAdapterError' ? e.cause : undefined);
  const inner = cause as DatabaseError['inner'] | undefined;
  return { ...(typeof e.code === 'string' ? { code: e.code } : {}), message: e.message, ...(inner ? { inner } : {}) };
}

/**
 * The error and what it says caused it, outermost first (a few levels: a cause may point back at itself). Not below a
 * web request that failed: its cause is what the network said of another server than the database's.
 */
function causes(err: unknown): unknown[] {
  const out: unknown[] = [];
  for (let e = err; e instanceof Error && out.length < 5; e = e.cause) {
    out.push(e);
    if (e.message === 'fetch failed') break;
  }
  return out;
}
