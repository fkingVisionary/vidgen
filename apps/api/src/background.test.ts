import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startBackground } from './background.ts';
import type { AppContainer } from './container.ts';

vi.mock('@docengine/judge', () => ({ DIRECTOR_SWEEP_MS: 60_000 }));

function fixture() {
  const heartbeats = {
    findFirst: vi.fn(async (): Promise<{ id: string; seenAt: Date } | null> => null),
    upsert: vi.fn(async (_data: { create: { role: string } }) => ({})),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  };
  const tx = { studioHeartbeat: heartbeats, $queryRaw: async () => [{ at: new Date() }] };
  const context = {
    env: {
      WORKER_ENABLED: false, AUTOPILOT_ENABLED: true, EPISODES_ENABLED: true, EPISODES_AUTOPITCH: true,
      IDEAS_AUTOGENERATE: false, IDEAS_INTERVAL_MINUTES: 5, YOUTUBE_CLIENT_ID: 'mock', YOUTUBE_CLIENT_SECRET: 'mock',
    },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    db: { studioHeartbeat: heartbeats, $executeRaw: vi.fn(async () => 1), $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)) },
    runner: { start: vi.fn(), stop: vi.fn(async () => {}) },
    director: { sweep: vi.fn(async () => 0) },
    publisher: { sweepUploadDirs: vi.fn(async () => 0), tick: vi.fn(async () => {}), stop: vi.fn() },
    decisionReconciler: { run: vi.fn(async () => null) },
    ideasScheduler: { tick: vi.fn(async () => []) },
  };
  return { ...context, start: (mode: 'server' | 'worker') => startBackground(context as unknown as AppContainer, mode) };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('periodic work on embedded and standalone workers', () => {
  it('keeps a dedicated preview worker out of elections and production sweeps', async () => {
    const c = fixture();
    Object.assign(c.env, { WORKER_ENABLED: true, WORKER_LANE: 'preview' });
    expect(() => c.start('server')).toThrow(/standalone/);
    const stop = c.start('worker');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.runner.start).toHaveBeenCalledOnce();
    expect(c.db.$executeRaw).toHaveBeenCalledTimes(9);
    expect(c.db.$transaction).not.toHaveBeenCalled();
    expect(c.director.sweep).not.toHaveBeenCalled();
    expect(c.ideasScheduler.tick).not.toHaveBeenCalled();
    expect(c.publisher.tick).not.toHaveBeenCalled();
    await stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(c.db.$executeRaw).toHaveBeenCalledTimes(9);
    expect(c.runner.stop).toHaveBeenCalledOnce();
    // It uploads nothing, so there is nothing to tell its uploader (KI-990).
    expect(c.publisher.stop).not.toHaveBeenCalled();
  });

  it('leaves a web-only process idle, and starts the full scheduler on a standalone worker', async () => {
    const c = fixture();
    const stopWeb = c.start('server');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.runner.start).not.toHaveBeenCalled();
    expect(c.db.$transaction).not.toHaveBeenCalled();
    // It still uploads what was approved through it: a stop reaches its uploader too (KI-990).
    expect(c.publisher.stop).not.toHaveBeenCalled();
    await stopWeb();
    expect(c.publisher.stop).toHaveBeenCalledOnce();
    const stop = c.start('worker');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.runner.start).toHaveBeenCalledOnce();
    expect(c.director.sweep).toHaveBeenCalledTimes(3);
    expect(c.publisher.tick).toHaveBeenCalledTimes(3);
    expect(c.publisher.sweepUploadDirs).toHaveBeenCalledOnce();
    expect(c.decisionReconciler.run).toHaveBeenCalledOnce();
    expect(c.ideasScheduler.tick).toHaveBeenCalledOnce();
    expect(c.db.$transaction).toHaveBeenCalledTimes(9);
    await stop();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(c.db.$transaction).toHaveBeenCalledTimes(9);
    expect(c.ideasScheduler.tick).toHaveBeenCalledOnce();
  });

  it('respects publishing, autopilot and episode switches on an embedded worker', async () => {
    const c = fixture();
    Object.assign(c.env, { WORKER_ENABLED: true, AUTOPILOT_ENABLED: false, IDEAS_AUTOGENERATE: true, EPISODES_ENABLED: false, YOUTUBE_CLIENT_SECRET: '' });
    const stop = c.start('server');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.runner.start).toHaveBeenCalledOnce();
    expect(c.director.sweep).not.toHaveBeenCalled();
    expect(c.publisher.tick).not.toHaveBeenCalled();
    expect(c.ideasScheduler.tick).not.toHaveBeenCalled();
    expect(c.decisionReconciler.run).toHaveBeenCalledOnce();
    await stop();
  });

  it('keeps the queue alive on standby and resumes periodic work after failover', async () => {
    const c = fixture();
    c.db.studioHeartbeat.findFirst.mockImplementation(async () => ({ id: 'other', seenAt: new Date() }));
    const stop = c.start('worker');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.db.studioHeartbeat.upsert.mock.calls.map(([x]) => x.create.role)).toEqual(Array(9).fill('worker'));
    expect(c.runner.start).toHaveBeenCalledOnce();
    expect(c.publisher.tick).not.toHaveBeenCalled();
    c.db.studioHeartbeat.findFirst.mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(c.publisher.tick).toHaveBeenCalledOnce();
    c.db.studioHeartbeat.findFirst.mockImplementation(async () => ({ id: 'other', seenAt: new Date() }));
    await vi.advanceTimersByTimeAsync(180_000);
    expect(c.publisher.tick).toHaveBeenCalledOnce();
    expect(c.ideasScheduler.tick).not.toHaveBeenCalled();
    expect(c.runner.stop).not.toHaveBeenCalled();
    await stop();
  });

  it('skips a failed heartbeat and never dispatches from a stale response', async () => {
    const c = fixture();
    c.db.$transaction.mockRejectedValueOnce(new Error('database unavailable'));
    c.db.$transaction.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(new Date()), 50_000)));
    const stop = c.start('worker');
    await vi.advanceTimersByTimeAsync(70_000);
    expect(c.logger.error).toHaveBeenCalledOnce();
    expect(c.publisher.tick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(c.publisher.tick).toHaveBeenCalledOnce();
    await stop();
  });

  it('does not overlap a slow upload or surrender its lease while that upload drains', async () => {
    const c = fixture();
    let finish!: () => void;
    c.publisher.tick.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    const stop = c.start('worker');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(c.publisher.tick).toHaveBeenCalledOnce();
    expect(c.director.sweep).toHaveBeenCalledTimes(3);
    c.db.studioHeartbeat.deleteMany.mockClear();
    const drain = stop();
    expect(stop()).toBe(drain);
    expect(c.runner.stop).toHaveBeenCalledOnce();
    // KI-990: the uploader is told first and at once, while its upload still runs: it has the least time to end known.
    expect(c.publisher.stop).toHaveBeenCalledOnce();
    expect(c.publisher.stop.mock.invocationCallOrder[0]!).toBeLessThan(c.runner.stop.mock.invocationCallOrder[0]!);
    expect(c.db.studioHeartbeat.deleteMany).not.toHaveBeenCalled();
    finish();
    await drain;
    expect(c.db.studioHeartbeat.deleteMany).toHaveBeenCalledOnce();
  });
});
