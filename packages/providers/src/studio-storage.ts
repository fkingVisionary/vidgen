import { assertValidKey, type StorageProvider, type StoredObject } from './storage.ts';

/** Keep application keys stable. Physical keys never leave the provider boundary. */
export function studioStorage(storage: StorageProvider, studioId: string): StorageProvider {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(studioId)) throw new Error('Invalid studio storage namespace');
  const prefix = 'studios/' + studioId + '/';
  function key(logical: string) {
    assertValidKey(logical);
    const full = prefix + logical;
    assertValidKey(full);
    return full;
  }
  function object(entry: StoredObject) {
    if (!entry.key.startsWith(prefix)) throw new Error('Storage returned an object outside this studio');
    return { ...entry, key: entry.key.slice(prefix.length) };
  }
  return {
    info: storage.info,
    put: async (k, body, opts) => object(await storage.put(key(k), body, opts)),
    get: async (k, opts) => storage.get(key(k), opts),
    head: async (k, opts) => {
      const result = await storage.head(key(k), opts);
      return result ? object(result) : null;
    },
    getRange: async (k, start, end, opts) => storage.getRange(key(k), start, end, opts),
    getSignedUrl: async (k, opts) => storage.getSignedUrl(key(k), opts),
    delete: async k => storage.delete(key(k)),
    list: async path => {
      if (path) key(path.endsWith('/') ? path.slice(0, -1) : path);
      return (await storage.list(prefix + path)).map(object);
    },
    ...(storage.putFile && { putFile: async (k, path, opts) => object(await storage.putFile!(key(k), path, opts)) }),
    ...(storage.getToFile && { getToFile: async (k, path, opts) => object(await storage.getToFile!(key(k), path, opts)) }),
  };
}
