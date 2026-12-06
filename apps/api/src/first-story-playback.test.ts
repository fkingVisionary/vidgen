import type { Database } from '@docengine/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const preview = vi.hoisted(() => ({ found: null as null | { assetId: string; isMock: boolean }, fail: false }));
vi.mock('@docengine/episode-media', () => ({
  findStoryCaptionPreview: vi.fn(async () => {
    if (preview.fail) throw new Error('the story has no caption look');
    return preview.found;
  }),
  storyCaptionPreviewAsset: vi.fn(),
}));

const { firstStoryPlayback } = await import('./first-story.ts');

/** What Stop 2 plays (PILOT-SAFE-1 with CAPS-1): the captioned preview once stored, else the render with overlaid captions. */
describe("story 1's video at Stop 2", () => {
  const render = { id: 'R1', assetId: 'A-render', voiceAssemblyId: 'V1', report: { durationMs: 181_400, narrationOffsetMs: 1200 }, asset: { durationMs: 181_400, isMock: false } };
  const db = { animationRender: { findFirst: vi.fn(async () => render) } } as unknown as Database;
  beforeEach(() => {
    preview.found = null;
    preview.fail = false;
  });

  it('plays the render with the captions laid over it until the preview is stored', async () => {
    expect(await firstStoryPlayback(db, 'P1')).toEqual({ renderId: 'R1', assetId: 'A-render', seconds: 181, captions: { timelineUrl: '/api/voice/assemblies/V1/timeline', narrationOffsetMs: 1200 }, mock: false });
  });

  it('plays the stored preview with the episode captions burned in, and lays none over it', async () => {
    preview.found = { assetId: 'A-preview', isMock: true };
    expect(await firstStoryPlayback(db, 'P1')).toEqual({ renderId: 'R1', assetId: 'A-preview', seconds: 181, captions: null, mock: true });
  });

  it('keeps the overlay when the preview cannot be looked up (a guide with no caption look)', async () => {
    preview.fail = true;
    expect(await firstStoryPlayback(db, 'P1')).toMatchObject({ assetId: 'A-render', captions: { timelineUrl: '/api/voice/assemblies/V1/timeline' } });
  });
});
