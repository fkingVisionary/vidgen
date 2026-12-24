import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The standalone worker's last moments (KI-921), with everything it starts replaced by fakes: a throw outside any
 * promise, or a rejection nothing handles, is logged once, runs the shutdown SIGTERM runs and exits non-zero.
 * `process.on` and `process.exit` are captured, so nothing here touches the test process.
 */

const fakes = vi.hoisted(() => {
  const order: string[] = [];
  return {
    order,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() },
    stopBackground: vi.fn(async (): Promise<void> => void order.push('worker stopped')),
    container: { close: vi.fn(async (): Promise<void> => void order.push('container closed')) },
  };
});

vi.mock('./env.ts', () => ({ loadEnv: () => ({ NODE_ENV: 'test' }) }));
vi.mock('./logger.ts', () => ({ createLogger: () => fakes.logger }));
vi.mock('./container.ts', () => ({ createBoundContainer: async () => fakes.container }));
vi.mock('./background.ts', () => ({ startBackground: () => fakes.stopBackground }));

type Handler = (...args: unknown[]) => void;
let handlers: Record<string, Handler[]>;
let exit: ReturnType<typeof vi.fn>;

/** Lets everything already resolved run (the entry point's `main` and its shutdown await only resolved fakes). */
const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

/** Imports the entry point afresh and waits until its handlers are in place. */
async function boot() {
  vi.resetModules();
  await import('./worker.ts');
  await settle();
  expect(handlers.SIGTERM).toHaveLength(1);
}

const emit = (event: string, ...args: unknown[]) => {
  for (const handler of handlers[event] ?? []) handler(...args);
};

beforeEach(() => {
  // The shutdown's 25-second guard must never fire for real in the test process.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  handlers = {};
  fakes.order.length = 0;
  for (const fn of [...Object.values(fakes.logger), fakes.stopBackground, fakes.container.close]) fn.mockClear();
  fakes.stopBackground.mockImplementation(async () => void fakes.order.push('worker stopped'));
  fakes.container.close.mockImplementation(async () => void fakes.order.push('container closed'));
  exit = vi.fn();
  vi.spyOn(process, 'exit').mockImplementation(exit as never);
  vi.spyOn(process, 'on').mockImplementation(((event: string, handler: Handler) => {
    (handlers[event] ??= []).push(handler);
    return process;
  }) as never);
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('worker.ts: what ends the process', () => {
  it('registers one handler each for SIGTERM, SIGINT, uncaughtException and unhandledRejection', async () => {
    await boot();
    expect(Object.keys(handlers).sort()).toEqual(['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection']);
    for (const list of Object.values(handlers)) expect(list).toHaveLength(1);
    expect(exit).not.toHaveBeenCalled();
  });

  it('SIGTERM stops the worker, closes the container and exits 0, as before', async () => {
    await boot();
    emit('SIGTERM');
    await settle();
    expect(fakes.order).toEqual(['worker stopped', 'container closed']);
    expect(exit.mock.calls).toEqual([[0]]);
    expect(fakes.logger.fatal).not.toHaveBeenCalled();
  });

  it.each(['uncaughtException', 'unhandledRejection'])('%s is logged once, runs the same shutdown and exits 1', async (event) => {
    await boot();
    const boom = new Error('nothing caught this');
    emit(event, boom);
    expect(fakes.logger.fatal.mock.calls).toEqual([[{ err: boom }, `${event}: worker shutting down`]]);
    await settle();
    expect(fakes.order).toEqual(['worker stopped', 'container closed']);
    expect(fakes.logger.info).toHaveBeenCalledWith({ signal: event }, 'worker shutting down');
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('whatever follows while it shuts down is neither logged nor started again', async () => {
    await boot();
    let release!: () => void;
    fakes.stopBackground.mockImplementation(() => new Promise<void>((resolve) => void (release = resolve)));
    emit('unhandledRejection', new Error('first'));
    emit('uncaughtException', new Error('second'));
    await settle();
    emit('unhandledRejection', new Error('third'));
    emit('SIGTERM');
    await settle();
    expect(fakes.logger.fatal).toHaveBeenCalledOnce();
    expect(fakes.stopBackground).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
    release();
    await settle();
    expect(fakes.container.close).toHaveBeenCalledOnce();
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('an exception during a SIGTERM shutdown is logged and turns the exit non-zero, without a second shutdown', async () => {
    await boot();
    let release!: () => void;
    fakes.stopBackground.mockImplementation(() => new Promise<void>((resolve) => void (release = resolve)));
    emit('SIGTERM');
    await settle();
    emit('uncaughtException', new Error('while stopping'));
    expect(fakes.logger.fatal).toHaveBeenCalledOnce();
    release();
    await settle();
    expect(fakes.stopBackground).toHaveBeenCalledOnce();
    expect(fakes.container.close).toHaveBeenCalledOnce();
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('a shutdown that fails after an exception still exits 1', async () => {
    await boot();
    fakes.container.close.mockImplementation(async () => {
      throw new Error('pool already closed');
    });
    emit('uncaughtException', new Error('boom'));
    await settle();
    expect(fakes.logger.error).toHaveBeenCalledWith({ err: expect.objectContaining({ message: 'pool already closed' }) }, 'error during worker shutdown');
    expect(exit.mock.calls).toEqual([[1]]);
  });

  it('a shutdown that hangs after an exception is cut off after 25 seconds and exits 1', async () => {
    await boot();
    fakes.stopBackground.mockImplementation(() => new Promise<void>(() => undefined));
    emit('uncaughtException', new Error('boom'));
    await settle();
    vi.advanceTimersByTime(24_999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fakes.logger.error).toHaveBeenCalledWith('worker shutdown timed out; exiting');
    expect(exit.mock.calls).toEqual([[1]]);
  });
});
