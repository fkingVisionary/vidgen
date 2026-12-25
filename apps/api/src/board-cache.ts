import type { OpenEpisodes } from '@docengine/core';
import { BoardFilmsCache } from '@docengine/judge';
import type { FastifyInstance } from 'fastify';
import type { AppContainer } from './container.ts';
import { CLOSED_EPISODE_STATUSES, episodeTitle, loadEpisodeSummaries } from './episode-views.ts';

/** How long the board's reading is shared between the Making board, Home's queue and the badge's count. */
export const BOARD_SHARE_MS = 3_000;

/** What the shared readings need of the process (the Operations page is given no more of it). */
export type SharedReadsDeps = Pick<AppContainer, 'db'> & {
  env: Pick<AppContainer['env'], 'NODE_ENV'> & Partial<Pick<AppContainer['env'], 'AUTOPILOT_ENABLED'>>;
  logger?: Pick<AppContainer['logger'], 'warn'>;
};

/** One reading: its answer, and when it came (null: still being read). */
interface Reading {
  value: Promise<OpenEpisodes>;
  settledAt: number | null;
}

/**
 * The board's shared reading of the films, and beside it (KI-976) the open episodes as their own pages read them,
 * shared the same way: Home's queue, the badge's count, the Operations page's alerts and a story's own pages read them
 * once between them every few seconds, single-flight. A reading that failed is not kept.
 */
export class BoardCache extends BoardFilmsCache {
  private open: Reading | null = null;
  /** How many times the open episodes were read (the measure of what the sharing saves). */
  episodeReads = 0;

  constructor(
    private readonly shareMs: number,
    private readonly readOpen: () => Promise<OpenEpisodes>,
    private readonly clock: () => number = Date.now,
  ) {
    super(shareMs, clock);
  }

  episodes(): Promise<OpenEpisodes> {
    const e = this.open;
    if (e && (e.settledAt === null || this.clock() - e.settledAt < this.shareMs)) return e.value;
    const entry: Reading = { value: this.readOpen(), settledAt: null };
    this.open = entry;
    this.episodeReads++;
    const drop = () => {
      if (this.open === entry) this.open = null;
    };
    // One that could not read them is not kept: the next asks again.
    const keep = (v: OpenEpisodes) => {
      if (v.unread.length) drop();
      else entry.settledAt = this.clock();
    };
    entry.value.then(keep, drop);
    return entry.value;
  }

  override clear(): void {
    super.clear();
    this.open = null;
  }
}

/**
 * KI-976: the open episodes, by the loader of the episode's own page. When it fails, each open episode by its name
 * alone, in one plain statement, so that Home can say which one could not be read and link to it. Where even that
 * fails, so does the reading, and Home says that its queue could not be read.
 */
async function readOpenEpisodes(c: SharedReadsDeps): Promise<OpenEpisodes> {
  const autopilot = c.env.AUTOPILOT_ENABLED;
  const setting = autopilot === undefined ? {} : { autopilotEnabled: autopilot };
  try {
    return { read: await loadEpisodeSummaries(c.db, { open: true, ...setting }), unread: [] };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    c.logger?.warn({ err: reason }, 'the open episodes could not be read: Home says so for each');
    const rows = await c.db.episode.findMany({
      where: {
        channel: { internal: false, status: { not: 'ARCHIVED' } },
        status: { notIn: [...CLOSED_EPISODE_STATUSES] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, theme: true, settings: true, channel: { select: { id: true, slug: true, name: true } } },
    });
    return {
      read: [],
      unread: rows.map((e) => ({ id: e.id, title: episodeTitle(e), href: `/episodes/${e.id}`, channel: e.channel })),
    };
  }
}

const caches = new WeakMap<object, BoardCache>();

/**
 * The process's shared readings (dashboard S5): GET /api/productions (its default view), GET /api/inbox and GET
 * /api/inbox/count read the films once between them every few seconds, single-flight, and the open episodes the same
 * way (KI-976). In tests (NODE_ENV=test) nothing is kept between requests, since a test writes rows directly between
 * two reads; a reading in flight is still shared.
 */
export function boardCacheOf(c: SharedReadsDeps): BoardCache {
  let cache = caches.get(c);
  if (!cache) {
    cache = new BoardCache(c.env.NODE_ENV === 'test' ? 0 : BOARD_SHARE_MS, () => readOpenEpisodes(c));
    caches.set(c, cache);
  }
  return cache;
}

/**
 * A change made through the API is seen by the next read: once a request that is not a read has done its work (before
 * its answer is sent, so the page that refetches after it reads anew), the shared readings are dropped. What the worker
 * and the Autopilot change is seen within BOARD_SHARE_MS.
 */
export function registerBoardCache(app: FastifyInstance, c: AppContainer): void {
  app.addHook('onSend', async (req, _reply, payload) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') boardCacheOf(c).clear();
    return payload;
  });
}
