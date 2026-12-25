import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockStorageProvider } from './mock/storage.ts';
import { STORE_GRACE_MS, storageUntil, type StorageProvider, type TransferOptions } from './storage.ts';

/** KI-970: a job's transfers end with the job. The storage here is a MOCK that never answers, asked under `asked`. */
describe('the storage as one job uses it', () => {
  afterEach(() => vi.useRealTimers());

  function hanging() {
    const asked: Record<string, AbortSignal | undefined> = {};
    const hang = (what: string) => (opts?: TransferOptions) =>
      new Promise<never>((_, reject) => {
        asked[what] = opts?.signal;
        opts?.signal?.addEventListener('abort', () => reject(new Error(`${what} cut off`)), { once: true });
      });
    const never: StorageProvider = {
      info: new MockStorageProvider().info,
      put: (_key, _body, opts) => hang('put')(opts),
      get: (_key, opts) => hang('get')(opts),
      getRange: (_key, _start, _end, opts) => hang('getRange')(opts),
      head: (_key, opts) => hang('head')(opts),
      putFile: (_key, _path, opts) => hang('putFile')(opts),
      getToFile: (_key, _path, opts) => hang('getToFile')(opts),
      delete: async () => undefined,
      list: async () => [],
      getSignedUrl: async () => '',
    };
    return { never, asked };
  }

  it('ends every read at the stop, and gives a file being stored a moment more', async () => {
    vi.useFakeTimers();
    const { never, asked } = hanging();
    const stop = new AbortController();
    const storage = storageUntil(never, stop.signal);
    const type = { contentType: 'image/png' };
    const calls = {
      get: storage.get('a'),
      head: storage.head('a'),
      getRange: storage.getRange('a', 0, 1),
      getToFile: storage.getToFile!('a', '/tmp/a'),
      put: storage.put('a', 'a paid picture', type),
      putFile: storage.putFile!('a', '/tmp/a', type),
    };
    const ended: string[] = [];
    for (const [what, call] of Object.entries(calls)) void call.catch(() => ended.push(what));
    const going = () => Object.keys(asked).filter((what) => !asked[what]!.aborted);
    expect(going()).toHaveLength(6);
    stop.abort();
    expect(going()).toEqual(['put', 'putFile']);
    await vi.advanceTimersByTimeAsync(STORE_GRACE_MS - 1);
    expect(ended.sort()).toEqual(['get', 'getRange', 'getToFile', 'head']);
    // Counted from the stop, not from the call: a second file has only what is left of it.
    const late = storage.put('b', 'another', type).catch(() => 'cut off');
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toHaveLength(6);
    expect(await late).toBe('cut off');
  });

  it('is within the 25 seconds a stopping server takes to close, with room to hand the job back', () => {
    expect(STORE_GRACE_MS).toBeLessThanOrEqual(20_000);
  });

  it('is the storage as it is until then, and a signal given with a call is used', async () => {
    const mock = new MockStorageProvider();
    const storage = storageUntil(mock, new AbortController().signal);
    expect(storage.info).toBe(mock.info);
    await storage.put('a/b.txt', 'hello', { contentType: 'text/plain' });
    expect(new TextDecoder().decode(await storage.get('a/b.txt'))).toBe('hello');
    expect(await storage.head('a/b.txt')).toMatchObject({ size: 5 });
    expect((await storage.list('a/')).map((o) => o.key)).toEqual(['a/b.txt']);
    await storage.delete('a/b.txt');
    expect(await mock.head('a/b.txt')).toBeNull();

    const { never, asked } = hanging();
    const own = new AbortController();
    const read = storageUntil(never, new AbortController().signal).get('a', { signal: own.signal }).catch(() => 'cut off');
    expect(asked.get).toBe(own.signal);
    own.abort();
    expect(await read).toBe('cut off');
    // A storage that streams no files is not made to look as if it did.
    const { putFile: _p, getToFile: _g, ...plain } = never;
    expect(storageUntil(plain, own.signal).putFile).toBeUndefined();
  });
});
