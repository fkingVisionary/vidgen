import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { runImageContract, runMusicContract } from '../contract/index.ts';
import { sniffImage } from '../image.ts';
import { MOCK_FAIL_MARKER } from './common.ts';
import { MockImageProvider } from './image.ts';
import { MockMusicProvider } from './music.ts';
import { parseWav } from './wav.ts';

runImageContract('mock', () => new MockImageProvider());
runMusicContract('mock', () => new MockMusicProvider());

describe('MOCK image provider', () => {
  const p = new MockImageProvider();
  const req = { prompt: 'Harbour at dusk, oil painting', width: 320, height: 176, seed: 7 };

  it('paints the same placeholder for the same request, a different one for another prompt, labelled MOCK at $0', async () => {
    const a = await p.generate(req);
    const b = await p.generate(req);
    const c = await p.generate({ ...req, prompt: 'Tulip field at noon' });
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
    expect(Buffer.from(a.bytes).equals(Buffer.from(c.bytes))).toBe(false);
    expect(a.meta).toMatchObject({ provider: 'mock', mock: true, actualCostUsd: 0, usage: [{ unit: 'IMAGES', quantity: 1 }] });
    expect(p.info).toMatchObject({ kind: 'IMAGE', name: 'mock', mock: true });
    expect(p.estimateCostUsd()).toEqual({ usd: 0, source: 'MOCK' });
    // A real 3-channel PNG with the requested size; the label's white pixels are in the corner.
    const { data, info } = await sharp(a.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([320, 176, 3]);
    expect(data.subarray(0, 320 * 3 * 40).reduce((m, v) => Math.max(m, v), 0)).toBe(240);
  });

  it('refuses bad sizes and empty prompts, and fails on the marker (retryable)', async () => {
    await expect(p.generate({ ...req, width: 0 })).rejects.toMatchObject({ retryable: false });
    await expect(p.generate({ ...req, prompt: '  ' })).rejects.toMatchObject({ retryable: false });
    await expect(p.generate({ ...req, prompt: `x ${MOCK_FAIL_MARKER}` })).rejects.toMatchObject({ retryable: true });
  });
});

describe('MOCK music provider', () => {
  it('composes a quiet WAV of the requested length', async () => {
    const r = await new MockMusicProvider().compose({ prompt: 'Calm harpsichord', lengthMs: 3_500, instrumental: true, seed: 3 });
    expect(parseWav(r.bytes)).toMatchObject({ sampleRate: 22_050, channels: 1, durationMs: 3_500 });
    const samples = new Int16Array(r.bytes.buffer.slice(r.bytes.byteOffset + 44, r.bytes.byteOffset + r.bytes.byteLength));
    const peak = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(500);
    expect(peak).toBeLessThan(32_767 * 0.07); // ≈ −24 dBFS: a bed, never loud
    expect(r.meta).toMatchObject({ mock: true, usage: [{ unit: 'AUDIO_SECONDS', quantity: 3.5 }] });
  });

  it('refuses to compose while disabled, and says why', async () => {
    const off = new MockMusicProvider({ disabled: 'MUSIC_GENERATION_ENABLED is not true' });
    expect(off.disabled).toMatch(/MUSIC_GENERATION_ENABLED/);
    await expect(off.compose({ prompt: 'x', lengthMs: 5_000, instrumental: true })).rejects.toThrow(/Music generation is off: MUSIC_GENERATION_ENABLED is not true/);
    expect(await off.check()).toMatchObject({ ok: true, detail: expect.stringMatching(/off/) });
  });
});

describe('sniffImage', () => {
  it('reads PNG and JPEG headers, and nothing else', async () => {
    const png = await sharp({ create: { width: 33, height: 17, channels: 3, background: '#808080' } }).png().toBuffer();
    const jpeg = await sharp({ create: { width: 48, height: 32, channels: 3, background: '#808080' } }).jpeg().toBuffer();
    expect(sniffImage(png)).toEqual({ mimeType: 'image/png', width: 33, height: 17 });
    expect(sniffImage(jpeg)).toEqual({ mimeType: 'image/jpeg', width: 48, height: 32 });
    expect(sniffImage(new TextEncoder().encode('<html>not an image</html>'))).toBeNull();
  });
});
