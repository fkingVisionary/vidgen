import { ALL_MOCK, createProviders, probeStorage, type StorageProbe } from '@docengine/providers';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECTIVITY_TIMEOUT_MS, STORAGE_RECHECK_MS, startConnectivityCheck } from './container.ts';
import { parseEnv, type Env } from './env.ts';

vi.mock('@docengine/providers', async importOriginal => ({
  ...await importOriginal<typeof import('@docengine/providers')>(), probeStorage: vi.fn(),
}));

const probe = vi.mocked(probeStorage);
const success = { ok: true, detail: 'healthy' };
const secret = 'fake-access-key';
const config: Env = {
  ...parseEnv({ NODE_ENV: 'test', DATABASE_URL: 'postgresql://localhost/unused_test' }),
  NODE_ENV: 'production', STUDIO_STOREFRONT: 'beta', STUDIO_FULFILLMENT: 'rehearsal', STORAGE_PROVIDER: 's3',
};

function start(env = config, mock = false) {
  const providers = createProviders(ALL_MOCK);
  providers.storage.info.mock = mock;
  providers.voice.info.mock = false;
  const voice = vi.fn(async () => success);
  providers.voice.check = voice;
  const logger = pino({ level: 'silent' });
  const warn = vi.spyOn(logger, 'warn');
  const check = startConnectivityCheck(providers, logger, [secret], env);
  return { check, voice, warn };
}

beforeEach(() => {
  vi.useFakeTimers();
  probe.mockReset().mockResolvedValue(success);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('public rehearsal storage checks', () => {
  it('refreshes only storage and redacts failures in both health views and transition logs', async () => {
    const { check, voice, warn } = start();
    expect(await check.done).toMatchObject({ storage: 'ok', voice: 'ok' });
    probe.mockResolvedValueOnce({ ok: false, detail: 'denied ' + secret });
    await vi.advanceTimersByTimeAsync(STORAGE_RECHECK_MS);
    expect(check.current()).toMatchObject({ storage: 'error', storageDetail: 'denied [redacted]', voice: 'ok' });
    expect(await check.done).toEqual(check.current());
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
    await vi.advanceTimersByTimeAsync(STORAGE_RECHECK_MS);
    expect(await check.done).toMatchObject({ storage: 'ok', storageDetail: 'healthy' });
    expect(voice).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledTimes(3);
    check.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('times out a hung check, ignores late success and waits for cleanup before probing again', async () => {
    const { check } = start({ ...config, STUDIO_STOREFRONT: 'open' });
    await check.done;
    let finish!: (result: StorageProbe) => void;
    probe.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(STORAGE_RECHECK_MS + CONNECTIVITY_TIMEOUT_MS);
    expect(check.current()).toMatchObject({ storage: 'error', storageDetail: 'no answer within 15 s' });
    await vi.advanceTimersByTimeAsync(STORAGE_RECHECK_MS);
    expect(probe).toHaveBeenCalledTimes(2);
    finish(success);
    await vi.advanceTimersByTimeAsync(0);
    expect(check.current().storage).toBe('error');
    await vi.advanceTimersByTimeAsync(STORAGE_RECHECK_MS);
    expect(check.current().storage).toBe('ok');
    expect(probe).toHaveBeenCalledTimes(3);
    check.stop();
  });

  it('recovers from a failed startup probe and clears timers even during an in-flight check', async () => {
    probe.mockRejectedValueOnce(new Error('offline ' + secret));
    const { check } = start();
    expect(await check.done).toMatchObject({ storage: 'error', storageDetail: 'offline [redacted]' });
    await vi.advanceTimersByTimeAsync(STORAGE_RECHECK_MS);
    expect(check.current().storage).toBe('ok');
    probe.mockImplementationOnce(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(STORAGE_RECHECK_MS);
    check.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * STORAGE_RECHECK_MS);
    expect(probe).toHaveBeenCalledTimes(3);
    expect(check.current().storage).toBe('ok');
  });

  it('keeps local, private, native and mock checks on their existing startup-only policy', async () => {
    for (const settings of [
      { NODE_ENV: 'test' }, { STUDIO_STOREFRONT: 'closed' }, { STUDIO_FULFILLMENT: 'native' },
    ] as const) {
      const { check } = start({ ...config, ...settings });
      await check.done;
      expect(vi.getTimerCount()).toBe(0);
    }
    const { check } = start(config, true);
    expect((await check.done).storage).toBe('mock');
    await vi.advanceTimersByTimeAsync(2 * STORAGE_RECHECK_MS);
    expect(probe).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});
