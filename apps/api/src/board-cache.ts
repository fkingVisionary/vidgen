import { BoardFilmsCache } from '@docengine/judge';
import type { FastifyInstance } from 'fastify';
import type { AppContainer } from './container.ts';

/** How long the board's reading is shared between the Making board, Home's queue and the badge's count. */
export const BOARD_SHARE_MS = 3_000;

const caches = new WeakMap<AppContainer, BoardFilmsCache>();

/**
 * The process's shared reading of the board's films (dashboard S5): GET /api/productions (its default view), GET
 * /api/inbox and GET /api/inbox/count read the films once between them every few seconds, single-flight. In tests
 * (NODE_ENV=test) nothing is kept between requests, since a test writes rows directly between two reads; a reading in
 * flight is still shared.
 */
export function boardCacheOf(c: AppContainer): BoardFilmsCache {
  let cache = caches.get(c);
  if (!cache) {
    cache = new BoardFilmsCache(c.env.NODE_ENV === 'test' ? 0 : BOARD_SHARE_MS);
    caches.set(c, cache);
  }
  return cache;
}

/**
 * A change made through the API is seen by the next read: once a request that is not a read has done its work (before
 * its answer is sent, so the page that refetches after it reads anew), the shared reading is dropped. What the worker
 * and the Autopilot change is seen within BOARD_SHARE_MS.
 */
export function registerBoardCache(app: FastifyInstance, c: AppContainer): void {
  app.addHook('onSend', async (req, _reply, payload) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') boardCacheOf(c).clear();
    return payload;
  });
}
