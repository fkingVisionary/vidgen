import { describe, expect, it } from 'vitest';
import {
  SoundStaging,
  StorySoundStaging,
  saveStorySound,
  soundStaging,
  storySoundKey,
  storySoundStaging,
} from './preview.ts';
import type { SceneSoundOutput } from './prompt.ts';

/** KI-982 (SOUND-1): what a story's sound was planned from, kept beside its render. */
const planned = {
  durationMs: 9_000.4,
  offsetMs: 2_500,
  scenes: [
    {
      id: 'SH001',
      shotKey: 'SH001',
      startMs: 2_500.2,
      endMs: 9_000.4,
      sectionKey: 'A',
      place: 'cast/sets/market.png',
      action: 'a merchant chalks a price',
      purpose: 'REVEAL',
      beat: 'B1',
    },
  ],
  words: [{ id: 'w0', startMs: 2_500, endMs: 2_900, text: 'Nobody' }],
  answers: new Map<string, SceneSoundOutput>([
    [
      'SH001',
      {
        ambience: 'a busy market',
        effects: [{ cue: 'chalks a price', what: 'chalk on a slate', at: 'w0', length: 'short' }],
      },
    ],
  ]),
  cueScenes: [{ id: 'SH001', startMs: 2_500, endMs: 9_000, purpose: 'REVEAL', sectionKey: 'A' }],
};
const of = {
  projectId: 'project-1',
  renderId: 'render-1',
  storyboardId: 'board-1',
  storyboardVersion: 3,
  voiceAssemblyId: 'assembly-1',
  mock: true,
  savedAt: '2026-12-26T00:00:00.000Z',
};

describe("KI-982 (SOUND-1): a story's sound record", () => {
  it("holds all a sample's does, names its voice assembly, and reads back as it was written", async () => {
    const kept = storySoundStaging({ ...planned, ...of });
    const { version: _v, narrationAssetId: _n, ...sample } = soundStaging({ ...planned, narrationAssetId: 'asset-1' });
    expect(kept).toEqual({ version: 1, ...of, ...sample });
    expect(kept.scenes[0]).toMatchObject({ startMs: 2_500, endMs: 9_000 });

    const puts: [string, string, unknown][] = [];
    const storage = { put: async (key: string, body: string, o: unknown) => void puts.push([key, body, o]) };
    expect(await saveStorySound(storage as never, kept)).toBe('animation/keep/project-1/sound/render-1.json');
    expect(puts).toEqual(
      [
        [
          storySoundKey('project-1', 'render-1'),
          JSON.stringify(kept),
          { contentType: 'application/json', metadata: { render: 'render-1' } },
        ],
      ]
    );
    expect(StorySoundStaging.parse(JSON.parse(puts[0]![1]))).toEqual(kept);
  });

  it("is no sample's record, and a sample's is none of it: neither is read as the other", () => {
    expect(SoundStaging.safeParse(storySoundStaging({ ...planned, ...of })).success).toBe(false);
    expect(StorySoundStaging.safeParse(soundStaging({ ...planned, narrationAssetId: 'asset-1' })).success).toBe(false);
  });

  it('a write that fails is thrown to the render, which says so and goes on', async () => {
    const storage = { put: () => Promise.reject(new Error('the storage is down')) };
    await expect(
      saveStorySound(storage as never, storySoundStaging({ ...planned, ...of }))
    ).rejects.toThrow('the storage is down');
  });
});
