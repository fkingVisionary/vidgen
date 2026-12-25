import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StageContext } from '@docengine/pipeline';
import {
  MockStorageProvider,
  MockVoiceProvider,
  ProviderError,
  type SoundEffectRequest,
  type StorageProvider,
} from '@docengine/providers';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  TITLE_FLASH_EFFECT_RULE,
  flashEffectCues,
  flashEffectRule,
  flashPlannedSounds,
  flashSoundsFor,
  openingStyleOf,
} from './frame-render-flash.ts';
import { titleFlashSounds } from './title-flash.ts';

describe('how an episode opens (openingStyleOf)', () => {
  const parts = (cold: Record<string, unknown>) => ({ format: { key: 'ANTHOLOGY', parts: [{ part: 'COLD_OPEN', seconds: { min: 3, max: 5 }, ...cold }, { part: 'STORY', seconds: null }] } });

  it('is the title flash only where the COLD_OPEN part says so; anything else is the teaser, as before', () => {
    expect(openingStyleOf(parts({ style: 'TITLE_FLASH' }))).toBe('TITLE_FLASH');
    expect(openingStyleOf(parts({ style: 'TEASER' }))).toBe('TEASER');
    expect(openingStyleOf(parts({}))).toBe('TEASER');
    expect(openingStyleOf(parts({ style: 'SOMETHING_NEW' }))).toBe('TEASER');
    expect(openingStyleOf({})).toBe('TEASER');
    expect(openingStyleOf(null)).toBe('TEASER');
    expect(openingStyleOf({ format: { parts: [{ part: 'INTRO', style: 'TITLE_FLASH' }] } })).toBe('TEASER');
  });
});

describe("the flash's sounds", () => {
  const words = [
    { atMs: 400, entrance: 'slam' as const, line: 0 },
    { atMs: 700, entrance: 'slide-right' as const, line: 0 },
    { atMs: 1000, entrance: 'drop' as const, line: 1 },
    { atMs: 1500, entrance: 'slam' as const, line: 2 },
  ];
  const sounds = titleFlashSounds(words, 2400, 3300, 'money');

  it('asks the library for one key per kind of sound: a whoosh, an impact and the theme sting, whatever the title', () => {
    const planned = flashPlannedSounds(sounds, 'COLD_OPEN');
    expect(planned.map((p) => p.role)).toEqual(planned.map(() => 'spot'));
    expect(new Set(planned.map((p) => p.key)).size).toBe(3);
    const other = flashPlannedSounds(titleFlashSounds(words.slice(0, 2), 1800, 3000, 'money'), 'COLD_OPEN');
    expect(new Set([...planned, ...other].map((p) => p.key)).size).toBe(3);
    for (const p of planned) expect(p.fadeOutMs).toBeLessThanOrEqual((p.endMs - p.startMs) / 2);
  });

  it('places only the sounds that could be had, none longer than its file', () => {
    const planned = flashPlannedSounds(sounds, 'COLD_OPEN');
    const sting = planned.at(-1)!;
    const files = new Map([[sting.key, { file: '/tmp/sting.wav', durationMs: 300 }]]);
    const cues = flashEffectCues(planned, files);
    expect(cues).toEqual([{ id: sting.id, file: '/tmp/sting.wav', startMs: sting.startMs, endMs: sting.startMs + 300, role: 'spot', loop: false, fadeInMs: sting.fadeInMs, fadeOutMs: Math.min(sting.fadeOutMs, 150) }]);
  });

  it("keeps the channel's own levels, or 12 dB under the voice without them", () => {
    expect(flashEffectRule(null)).toBe(TITLE_FLASH_EFFECT_RULE);
    expect(TITLE_FLASH_EFFECT_RULE.spot.dbBelowVoice).toBe(12);
    const sfx = { ambience: { underSpeechDbBelowVoice: 24, betweenSpeechDbBelowVoice: 16 }, spot: { dbBelowVoice: 14, maxPerMinute: 4 }, fadeMs: { min: 200, max: 1200 }, toleranceDb: 2, sectionClearMs: 2000 };
    expect(flashEffectRule(sfx)).toEqual({ ambience: { underSpeechDbBelowVoice: 24, betweenSpeechDbBelowVoice: 16 }, spot: { dbBelowVoice: 14 }, toleranceDb: 2 });
  });

  describe('while a service is away (KI-969, KI-970; MOCK voice and storage)', () => {
    const busy = new ProviderError('mock', 'sound-generation: HTTP 429: busy', true, { status: 429 });

    /**
     * The flash's sounds as one try of the job has them, its waits on a fake clock. `voiceDown`, `storeDown`: whether
     * the service fails its nth request.
     */
    const opening = async (o: { voiceDown?: (n: number) => boolean; storeDown?: (n: number) => boolean; attempts: number }) => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const dir = await mkdtemp(join(tmpdir(), 'flash-sounds-'));
      onTestFinished(() => rm(dir, { recursive: true, force: true }));
      let [asked, read] = [0, 0];
      const voice = new MockVoiceProvider();
      const make = voice.soundEffect.bind(voice);
      voice.soundEffect = async (req: SoundEffectRequest) => (o.voiceDown?.(++asked) ? Promise.reject(busy) : make(req));
      const storage: StorageProvider = new MockStorageProvider();
      const away = new ProviderError(storage.info.name, 'GET a.wav: HTTP 503', true, { status: 503 });
      const fetch = storage.getToFile!.bind(storage);
      storage.getToFile = async (...args) => (o.storeDown?.(++read) ? Promise.reject(away) : fetch(...args));
      const said: string[] = [];
      const ctx = {
        db: { mediaAsset: { findFirst: async () => null, create: async ({ data }: { data: object }) => data } },
        providers: { voice, storage },
        job: { attempts: o.attempts, maxAttempts: 3 },
        signal: new AbortController().signal,
        progress: async (line: string) => void said.push(line),
        callProvider: async (_slot: string, _operation: string, call: () => Promise<unknown>) => call(),
      } as unknown as StageContext;
      const scope = { acrossVideos: false, projectId: '0190a000-0000-7000-8000-000000000001', renderId: 'title-flash:e' };
      const settled = flashSoundsFor(ctx, { sounds, segmentKey: 'COLD_OPEN', scope, fits: async () => true, dir })
        .catch((err: unknown) => err);
      let done = false;
      void settled.then(() => (done = true));
      while (!done) await vi.advanceTimersByTimeAsync(1_000);
      return { came: await settled, away, said };
    };

    it('asks again after a request that failed: no sound is left out of the opening for it', async () => {
      const { came, said } = await opening({ voiceDown: (n) => n === 1, attempts: 1 });
      expect(came).toMatchObject({ generated: 3, missing: [], notes: [] });
      expect(said.join()).toContain('The voice service is not answering; waiting');
    });

    it('ends the try where the voice service stays away, and goes on without its sounds in the last one', async () => {
      expect((await opening({ voiceDown: () => true, attempts: 1 })).came).toBe(busy);
      expect((await opening({ voiceDown: () => true, attempts: 3 })).came).toMatchObject({ generated: 0, cues: [] });
    });

    it('ends the try, the last one too, where a sound that was made cannot be read from a storage that is away', async () => {
      for (const attempts of [1, 3]) {
        const { came, away } = await opening({ storeDown: (n) => n === 2, attempts });
        expect(came).toBe(away);
      }
    });
  });
});
