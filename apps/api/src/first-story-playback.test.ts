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
    expect(await firstStoryPlayback(db, 'P1')).toEqual({ renderId: 'R1', assetId: 'A-render', fullAssetId: null, seconds: 181, captions: { timelineUrl: '/api/voice/assemblies/V1/timeline', narrationOffsetMs: 1200 }, mock: false, soundNote: null, missingNote: null });
  });

  it('plays the stored preview with the episode captions burned in, lays none over it, and names the full file (KI-988)', async () => {
    preview.found = { assetId: 'A-preview', isMock: true };
    expect(await firstStoryPlayback(db, 'P1')).toEqual({ renderId: 'R1', assetId: 'A-preview', fullAssetId: 'A-render', seconds: 181, captions: null, mock: true, soundNote: null, missingNote: null });
  });

  it('keeps the overlay when the preview cannot be looked up (a guide with no caption look)', async () => {
    preview.fail = true;
    expect(await firstStoryPlayback(db, 'P1')).toMatchObject({ assetId: 'A-render', captions: { timelineUrl: '/api/voice/assemblies/V1/timeline' } });
  });

  it('says under the video that it was made without its sound effects, with why, on the render and on its preview (KI-935)', async () => {
    const why = 'the provider refused: [elevenlabs] /v1/sound-generation HTTP 401: quota_exceeded: You have 0 credits remaining';
    const silent = { ...render, report: { ...render.report, sfx: { placed: [], missing: [{ key: 'a', why }, { key: 'b', why }], mixedWithout: null } } };
    const quiet = { animationRender: { findFirst: vi.fn(async () => silent) } } as unknown as Database;
    const note = 'This video has no sound effects: the voice account had no credit left for them. Making the video again adds them, once the account has credit.';
    expect(await firstStoryPlayback(quiet, 'P1')).toMatchObject({ assetId: 'A-render', soundNote: note });
    preview.found = { assetId: 'A-preview', isMock: false };
    expect(await firstStoryPlayback(quiet, 'P1')).toMatchObject({ assetId: 'A-preview', soundNote: note });
  });

  it('says under the video which drawings it was made without, on the render and on its preview (KI-984)', async () => {
    const reason = 'failed the asset QA after its regenerations';
    const report = { ...render.report, missingCast: [{ kind: 'prop', key: 'white-van', reason }, { kind: 'set', key: 'police-station', reason }], checks: [{ name: 'cast-qa', ok: false, detail: '' }] };
    const some = { animationRender: { findFirst: vi.fn(async () => ({ ...render, report })) } } as unknown as Database;
    const missingNote = '2 drawings could not be made, so the video is without them: white van and police station.';
    expect(await firstStoryPlayback(some, 'P1')).toMatchObject({ assetId: 'A-render', missingNote });
    preview.found = { assetId: 'A-preview', isMock: false };
    expect(await firstStoryPlayback(some, 'P1')).toMatchObject({ assetId: 'A-preview', missingNote });
  });
});
