import { describe, expect, it } from 'vitest';
import { studioStorage } from './studio-storage.ts';
import { MockStorageProvider } from './mock/storage.ts';
import { probeStorage } from './storage.ts';

describe('studio object storage', () => {
  it('isolates identical keys, range reads, signed URLs, listing, streaming and deletes', async () => {
    const raw = new MockStorageProvider();
    const a = studioStorage(raw, 'a');
    const b = studioStorage(raw, 'ab');
    const name = 'projects/shared/movie.mp4';
    for (const [store, data] of [[a, 'alice'], [b, 'barry'], [raw, 'owner']] as const) {
      expect((await store.put(name, data, { contentType: 'video/mp4' })).key).toBe(name);
    }
    for (const prefix of ['', 'projects/']) expect((await a.list(prefix)).map(x => x.key)).toEqual([name]);
    expect((await b.head(name))?.key).toBe(name);
    const bytes = await b.getRange(name, 0, 2);
    const chunks: Buffer[] = [];
    for await (const chunk of bytes.body) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toEqual('bar');
    expect(await a.getSignedUrl(name)).not.toEqual(await b.getSignedUrl(name));
    await a.delete(name);
    expect(await a.head(name)).toBeNull();
    expect(new TextDecoder().decode(await b.get(name))).toBe('barry');
    expect(new TextDecoder().decode(await raw.get(name))).toBe('owner');
    expect((await probeStorage(a)).ok).toBe(true);
    expect(await a.list('')).toEqual([]);
    await expect(a.get('../ab/' + name)).rejects.toThrow();
    await expect(a.list('../')).rejects.toThrow();
  });
});
