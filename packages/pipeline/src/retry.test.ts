import type { ProviderKind } from '@docengine/core';
import { ProviderError } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { NonRetryableError } from './errors.ts';
import { databaseAway, serviceFault, serviceRetryDelayMs, transactionMayPass, dueWords } from './retry.ts';

/** KI-970: which failures are a service that is down, how long each is waited for, and what the owner reads. */

const MINUTE = 60_000;
const answered = { provider: 'acme-ai', mock: true, usage: [] };
/** The providers in use: one vendor may do two things, and is named for the first. */
const provider = (kind: ProviderKind, name: string, mock = false) => ({ info: { kind, name, mock } });
const IN_USE = [
  provider('AI', 'acme-ai'), provider('RESEARCH', 'acme-search'), provider('VOICE', 'acme-voice'),
  provider('IMAGE', 'acme-pictures'), provider('MUSIC', 'acme-voice'), provider('STORAGE', 's3'), provider('VIDEO', 'mock', true),
];

/** An error as Prisma throws it: its own code, and the driver's error inside (the shapes were read off a real one). */
const prisma = (code: string, message: string, inner?: { kind?: string; code?: string }) =>
  Object.assign(new Error(message), {
    name: 'PrismaClientKnownRequestError', code,
    ...(inner ? { meta: { driverAdapterError: { name: 'DriverAdapterError', cause: inner } } } : {}),
  });

/** What the network says, as Node gives it. */
const network = (message: string, code: string) => Object.assign(new Error(message), { code });

const AWAY: Record<string, Error> = {
  'a query with nobody there': prisma('P1001', "Can't reach database server at db:5432", { kind: 'DatabaseNotReachable' }),
  'a raw query with nobody there': prisma('P2010', 'Raw query failed. Code: `N/A`', { kind: 'DatabaseNotReachable' }),
  'a connection closed by the other end': prisma('P1017', 'Server has closed the connection.', { kind: 'ConnectionClosed' }),
  'a server that is stopping': prisma('P2039', 'terminating connection due to administrator command', { kind: 'postgres', code: '57P01' }),
  'a server that is starting': prisma('P2010', 'the database system is starting up', { kind: 'postgres', code: '57P03' }),
  'no connection left': prisma('P2037', 'Too many database connections opened', { kind: 'TooManyConnections' }),
  'a transaction that could not start': prisma('P2028', 'Transaction API error: Unable to start a transaction in the given time.'),
  'a connection cut mid-query': new Error('Connection terminated unexpectedly'),
  'a server that never answers': new Error('Connection terminated due to connection timeout'),
  'no connection in time': new Error('timeout exceeded when trying to connect'),
  'a query on a dead connection': new Error('Client has encountered a connection error and is not queryable'),
  'a query on a connection that was closed': new Error('Client was closed and is not queryable'),
  'a name that is not found for the moment': network('getaddrinfo EAI_AGAIN db.internal', 'EAI_AGAIN'),
  'a host that is gone': network('connect EHOSTUNREACH 10.0.0.5:5432', 'EHOSTUNREACH'),
  'a server with two addresses that refuses at both': Object.assign(new AggregateError([new Error('refused')]), { code: 'ECONNREFUSED' }),
};

describe('serviceFault', () => {
  it.each<[string, unknown, string | null]>([
    // Busy, in trouble, or not answering.
    ['an AI that is busy', new ProviderError('acme-ai', 'overloaded', true, { status: 429 }), 'The AI service is busy (HTTP 429)'],
    ['an AI in trouble', new ProviderError('acme-ai', 'overloaded', true, { status: 529 }), 'The AI service is having trouble (HTTP 529)'],
    ['an AI that cannot be reached', new ProviderError('acme-ai', 'connection failed', true), 'The AI service gave no usable answer'],
    ['a voice in trouble, its attempt priced', new ProviderError('acme-voice', 'HTTP 503', true, { status: 503, meta: answered }), 'The voice service is having trouble (HTTP 503)'],
    ['pictures that time out', new ProviderError('acme-pictures', 'request timed out', true, { attempts: 3 }), 'The picture service gave no usable answer'],
    ['a search in trouble', new ProviderError('acme-search', 'HTTP 502', true, { status: 502 }), 'The web search is having trouble (HTTP 502)'],
    ['a file that broke off', new ProviderError('s3', 'HTTP 200, then reading the response failed', true, { status: 200 }), 'The file storage gave no usable answer'],
    ['a MOCK, named as one', new ProviderError('mock', 'down', true, { status: 500 }), 'The mock service is having trouble (HTTP 500)'],
    ['a service that is not in use here', new ProviderError('acme-old', 'down', true), 'The acme-old service gave no usable answer'],
    // It is down all the same when the job says it in words of its own.
    ['a service named as the cause', new Error('the cast could not be read', { cause: new ProviderError('s3', 'GET', true, { status: 503 }) }), 'The file storage is having trouble (HTTP 503)'],
    // The service is up: what it answered cannot be used, or it refused.
    ['an answer that is not valid JSON', new ProviderError('acme-ai', 'was not valid JSON', true, { meta: answered }), null],
    ['a whole answer that cannot be used', new ProviderError('acme-voice', 'no audio', true, { status: 200, meta: answered }), null],
    ['no credit left', new ProviderError('acme-pictures', 'insufficient credits', false, { status: 402 }), null],
    ['a rejected request', new ProviderError('acme-ai', 'HTTP 400', false, { status: 400 }), null],
    ['no such object', new ProviderError('s3', 'GET a: HTTP 404', false, { status: 404 }), null],
    // The job's own errors.
    ['a plain error', new Error('cannot read properties of undefined'), null],
    ['a refusal', new NonRetryableError('bad input'), null],
    ['a thrown string', 'odd', null],
    ['nothing', undefined, null],
  ])('%s', (_what, err, says) => expect(serviceFault(err, IN_USE)).toBe(says));

  it.each(Object.entries(AWAY))('the database: %s', (_what, err) => {
    expect(databaseAway(err)).toBe(true);
    expect(serviceFault(err)).toBe('The database did not answer');
    expect(transactionMayPass(err)).toBe(true);
  });

  it('is not the database for what the database answered, nor for a call that lost its connection elsewhere', () => {
    for (const err of [
      prisma('P2002', 'Unique constraint failed'),
      prisma('P2025', 'No record was found'),
      prisma('P2010', 'syntax error', { kind: 'postgres', code: '42601' }),
      prisma('P2010', 'canceling statement due to statement timeout', { kind: 'postgres', code: '57014' }),
      prisma('P2028', 'A query cannot be executed on an expired transaction.'),
      network('read ECONNRESET', 'ECONNRESET'),
      new TypeError('fetch failed', { cause: network('getaddrinfo EAI_AGAIN a-web-page.example', 'EAI_AGAIN') }),
    ]) expect(serviceFault(err)).toBeNull();
  });

  it('does not go round for ever in an error that is its own cause', () => {
    const err = new Error('round');
    err.cause = err;
    expect(serviceFault(err)).toBeNull();
  });
});

describe('transactionMayPass', () => {
  it('writes an outcome again after a lock, a conflict or a transaction that ran out of time, never after a refusal', () => {
    expect(transactionMayPass(prisma('P2028', 'A commit cannot be executed on an expired transaction.'))).toBe(true);
    expect(transactionMayPass(prisma('P2034', 'write conflict or a deadlock', { kind: 'TransactionWriteConflict' }))).toBe(true);
    expect(transactionMayPass(prisma('P2039', 'canceling statement due to lock timeout', { kind: 'postgres', code: '55P03' }))).toBe(true);
    expect(transactionMayPass(network('write EPIPE', 'EPIPE'))).toBe(true);
    expect(serviceFault(network('write EPIPE', 'EPIPE'))).toBeNull();
    expect(transactionMayPass(prisma('P2002', 'Unique constraint failed'))).toBe(false);
    expect(transactionMayPass(new Error('the stage left nothing to review'))).toBe(false);
  });
});

describe('the wait for a service', () => {
  it('is 1, 5, 15 and then 30 minutes, by the failures in a row', () => {
    expect([1, 2, 3, 4, 5, 8].map((n) => serviceRetryDelayMs(n, 3) / MINUTE)).toEqual([1, 5, 15, 30, 30, 30]);
    expect(serviceRetryDelayMs(2, 3, [0])).toBe(0);
    expect(serviceRetryDelayMs(1, 3, [])).toBe(0);
  });

  it('is never the shortest one before the last try the job has', () => {
    expect([1, 2, 3, 4].map((n) => serviceRetryDelayMs(n, 1) / MINUTE)).toEqual([5, 5, 15, 30]);
    expect(serviceRetryDelayMs(1, 2) / MINUTE).toBe(1);
    expect(serviceRetryDelayMs(1, 1, [0])).toBe(0);
  });

  it('is said in words', () => {
    expect([0, 1, 5, 30].map((m) => dueWords(m * MINUTE))).toEqual(['in a moment', 'in a minute', 'in 5 minutes', 'in 30 minutes']);
  });
});
