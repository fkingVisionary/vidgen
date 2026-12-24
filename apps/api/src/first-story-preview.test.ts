import type { Database } from '@docengine/database';
import type { ProviderSet } from '@docengine/providers';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

type Guide = { channelId: string; content: { profile: { visual: { captionLook?: { name: string } } } } };
const guide = (look?: string): Guide => ({ channelId: 'C1', content: { profile: { visual: look ? { captionLook: { name: look } } : {} } } });

const burn = vi.hoisted(() => ({
  /** The renders a burn was started for, in order. */
  started: [] as string[],
  /** What the next burns do: fail, or store the preview; after waiting for `hold`, where one is set. */
  fail: true,
  hold: null as null | Promise<void>,
  pinned: null as unknown,
  newest: null as unknown,
  guideFails: false,
}));

vi.mock('@docengine/episode-media', () => ({
  captionBurnKey: (look: { name: string }) => `burn-of-${look.name}`,
  findStoryCaptionPreview: vi.fn(async () => null),
  storyCaptionPreviewAsset: vi.fn(async (_db: unknown, _storage: unknown, a: { renderId: string }) => {
    burn.started.push(a.renderId);
    if (burn.hold) await burn.hold;
    if (burn.fail) throw new Error('the encoder stopped');
    return { assetId: 'A-preview', isMock: false };
  }),
}));
vi.mock('@docengine/animation', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  projectGuide: vi.fn(async () => {
    if (burn.guideFails) throw new Error('the guide cannot be read');
    return burn.pinned;
  }),
  getEffectiveGuide: vi.fn(async () => burn.newest),
}));

const { PREVIEW_RETRY_MS, firstStorySpend, startCaptionPreview } = await import('./first-story.ts');

const db = {} as Database;
const providers = { storage: {} } as unknown as ProviderSet;
const T0 = Date.UTC(2026, 5, 1, 9);

/**
 * Stop 2's page is asked for every few seconds, and each asking starts the captioned preview where none is stored. A
 * burn that fails (after fetching the video and part of an encode) was started again on every asking, without end.
 */
describe("story 1's captioned preview, started by the page", () => {
  let warned: MockInstance<typeof console.warn>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    burn.started.length = 0;
    burn.fail = true;
    burn.hold = null;
    burn.pinned = guide('look-1');
    burn.newest = guide('look-newest');
    burn.guideFails = false;
    warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warned.mockRestore();
    vi.useRealTimers();
  });

  it('a burn that failed is not started again for ten minutes, and its failure is logged once for each try', async () => {
    const story = { projectId: 'P1', renderId: 'R-held' };
    await startCaptionPreview(db, providers, story);
    expect(burn.started).toEqual(['R-held']);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0]![0]).toMatch(/render R-held\) was not made; Stop 2 keeps the overlaid captions.*not tried again for 10 minutes: the encoder stopped$/);

    // The page keeps asking: nothing is started, nothing more is logged.
    for (const later of [3_000, 60_000, PREVIEW_RETRY_MS - 1]) {
      vi.setSystemTime(T0 + later);
      await startCaptionPreview(db, providers, story);
    }
    expect(burn.started).toEqual(['R-held']);
    expect(warned).toHaveBeenCalledTimes(1);

    // Ten minutes on it is tried once more, and held back again from then.
    expect(PREVIEW_RETRY_MS).toBe(600_000);
    vi.setSystemTime(T0 + PREVIEW_RETRY_MS);
    await startCaptionPreview(db, providers, story);
    expect(burn.started).toEqual(['R-held', 'R-held']);
    expect(warned).toHaveBeenCalledTimes(2);
    vi.setSystemTime(T0 + PREVIEW_RETRY_MS + 5_000);
    await startCaptionPreview(db, providers, story);
    expect(burn.started).toHaveLength(2);
  });

  it('another look is another burn, and another render too: neither is held back', async () => {
    await startCaptionPreview(db, providers, { projectId: 'P1', renderId: 'R-look' });
    burn.pinned = guide('look-2');
    await startCaptionPreview(db, providers, { projectId: 'P1', renderId: 'R-look' });
    await startCaptionPreview(db, providers, { projectId: 'P1', renderId: 'R-other' });
    expect(burn.started).toEqual(['R-look', 'R-look', 'R-other']);
    // The first look again, still within its ten minutes: held back.
    burn.pinned = guide('look-1');
    await startCaptionPreview(db, providers, { projectId: 'P1', renderId: 'R-look' });
    expect(burn.started).toHaveLength(3);
  });

  it("the look is the pinned guide's, else its channel's newest, as the burn resolves it", async () => {
    const story = { projectId: 'P1', renderId: 'R-newest' };
    burn.pinned = guide();
    await startCaptionPreview(db, providers, story);
    // The channel's newest guide gets another look: that is another burn.
    burn.newest = guide('look-newer');
    await startCaptionPreview(db, providers, story);
    expect(burn.started).toEqual(['R-newest', 'R-newest']);
    await startCaptionPreview(db, providers, story);
    expect(burn.started).toHaveLength(2);
  });

  it('a story with no caption look, or a guide that cannot be read, is tried and then left alone like any failure', async () => {
    burn.pinned = guide();
    burn.newest = guide();
    for (let i = 0; i < 3; i++) await startCaptionPreview(db, providers, { projectId: 'P1', renderId: 'R-no-look' });
    burn.guideFails = true;
    for (let i = 0; i < 3; i++) await startCaptionPreview(db, providers, { projectId: 'P1', renderId: 'R-no-guide' });
    expect(burn.started).toEqual(['R-no-look', 'R-no-guide']);
    expect(warned).toHaveBeenCalledTimes(2);
  });

  it('a burn that then succeeds is forgotten, and one burn runs for a render at a time', async () => {
    const story = { projectId: 'P1', renderId: 'R-heals' };
    await startCaptionPreview(db, providers, story);
    vi.setSystemTime(T0 + PREVIEW_RETRY_MS);
    burn.fail = false;
    let release = () => {};
    burn.hold = new Promise<void>((done) => (release = done));
    const running = startCaptionPreview(db, providers, story);
    // Asked again while it runs: no second burn.
    await startCaptionPreview(db, providers, story);
    release();
    await running;
    expect(burn.started).toEqual(['R-heals', 'R-heals']);
    expect(warned).toHaveBeenCalledTimes(1);
    // Nothing is remembered against it any more.
    burn.hold = null;
    await startCaptionPreview(db, providers, story);
    expect(burn.started).toHaveLength(3);
  });

  it('never fails the page that started it', async () => {
    await expect(startCaptionPreview(db, providers, { projectId: 'P1', renderId: 'R-quiet' })).resolves.toBeUndefined();
  });
});

/** The page's "spent so far" and MOCK mark: the ledger is summed by the database, not read row by row. */
describe('what story 1 has cost so far', () => {
  const ledger = (total: string | null, o: { mockJobs?: number; mockCall?: boolean } = {}) => {
    const asked: string[] = [];
    const fake = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        asked.push(`sum:${strings.join('?').replace(/\s+/g, ' ').trim()}:${values.join(',')}`);
        return [{ total }];
      },
      job: { count: async (a: { where: unknown }) => (asked.push(`jobs:${JSON.stringify(a.where)}`), o.mockJobs ?? 0) },
      // No findMany: the ledger's rows are never read one by one.
      providerCall: { findFirst: async (a: { where: unknown; select: unknown }) => (asked.push(`call:${JSON.stringify(a)}`), o.mockCall ? { id: 'L1' } : null) },
    };
    return { db: fake as unknown as Database, asked };
  };

  it('is the sum of each row\'s reported cost, else its estimate, to the cent', async () => {
    const { db: story, asked } = ledger('12.345678');
    expect(await firstStorySpend(story, 'P1')).toEqual({ spentUsd: 12.35, mock: false });
    expect(asked[0]).toMatch(/^sum:SELECT SUM\(COALESCE\(actual_cost_usd, estimated_cost_usd, 0\)\).* FROM provider_calls WHERE project_id = \?::uuid:P1$/);
    expect(asked).toHaveLength(3);
    expect((await firstStorySpend(ledger('0.004999').db, 'P1')).spentUsd).toBe(0);
    expect((await firstStorySpend(ledger('1234.5').db, 'P1')).spentUsd).toBe(1234.5);
  });

  it('is nothing for a story with no ledger row', async () => {
    expect(await firstStorySpend(ledger(null).db, 'P1')).toEqual({ spentUsd: 0, mock: false });
  });

  it('is MOCK where a job ran on stand-ins or a stand-in answered a call', async () => {
    const jobs = ledger('1', { mockJobs: 2 });
    expect(await firstStorySpend(jobs.db, 'P1')).toEqual({ spentUsd: 1, mock: true });
    expect(jobs.asked.filter((a) => a.startsWith('call:'))).toHaveLength(0);
    const call = ledger('1', { mockCall: true });
    expect(await firstStorySpend(call.db, 'P1')).toEqual({ spentUsd: 1, mock: true });
    expect(call.asked[2]).toBe('call:{"where":{"projectId":"P1","isMock":true},"select":{"id":true}}');
  });
});
