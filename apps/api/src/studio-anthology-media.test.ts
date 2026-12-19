import { describe, expect, it } from 'vitest';
import { anthologyReader } from './studio-anthology-media.ts';

const hash = 'a'.repeat(64);
const video = (ms: number, digest = hash) => `0,${ms},${ms},1000,256,${digest}`;
const audio = (start: number, samples: number) => `1,${start},${start},${samples},${4 * samples},${hash}`;

function begin(starts: number[]) {
  const streams = anthologyReader(starts, 16_000, 1);
  for (const line of ['#tb 0: 1/1000', '#tb 1: 1/16000', '#dimensions 0: 320x180', '#sample_rate 1: 16000']) {
    streams.frame(line);
  }
  return streams;
}

function render(extra: number, options: { sample?: number; frame?: number; start?: number; chunk?: number } = {}) {
  const start = options.start ?? 0;
  const total = (3 + extra) * 16_000;
  const streams = begin([0, 1000, 2000 + extra * 1000]);
  for (let i = 0; i < 3 + extra; i++) streams.frame(video(i * 1000, options.frame === i ? 'f'.repeat(64) : hash));
  const bytes = Buffer.alloc(total * 4);
  // Same decoded sample sequences re-packetised across the edit.
  for (let i = 0; i < total; i += 4096) streams.frame(audio(i + start, Math.min(4096, total - i)));
  bytes.fill(1, 0, 16_000 * 4);
  bytes.fill(2, 16_000 * 4, (total - 16_000) * 4);
  bytes.fill(3, (total - 16_000) * 4);
  if (options.sample !== undefined) bytes.writeUInt32LE(1, options.sample * 4);
  const size = options.chunk ?? 271;
  for (let i = 0; i < bytes.length; i += size) streams.pcm(bytes.subarray(i, i + size));
  return streams.finish();
}

describe('offline anthology fingerprints', () => {
  it('isolates a longer middle segment despite shifted frames and split audio packets', () => {
    const a = render(0);
    const b = render(15, { chunk: 32768 });
    expect(a.videoEndMs).toBe(3000);
    expect(b.audioEndMs).toBe(18000);
    expect(a.fingerprints[0]).toBe(b.fingerprints[0]);
    expect(a.fingerprints[1]).not.toBe(b.fingerprints[1]);
    expect(a.fingerprints[2]).toBe(b.fingerprints[2]);
    expect(render(0, { chunk: 400000 })).toEqual(a);
  });

  it('detects changes immediately before and after a sample boundary and on shifted video', () => {
    const same = render(0).fingerprints;
    const left = render(0, { sample: 31999 }).fingerprints;
    const right = render(0, { sample: 32000 }).fingerprints;
    expect(left[1]).not.toBe(same[1]);
    expect(left[2]).toBe(same[2]);
    expect(right[1]).toBe(same[1]);
    expect(right[2]).not.toBe(same[2]);
    expect(render(15, { frame: 17 }).fingerprints[2]).not.toBe(same[2]);
  });

  it('retains an opening audio delay and checks stream lengths independently', () => {
    const delayed = render(0, { start: 4000 });
    expect(delayed.audioStartMs).toBe(250);
    expect(delayed.videoStartMs).toBe(0);
    expect(delayed.videoEndMs).toBe(3000);
    expect(delayed.audioEndMs).toBe(3250);
  });

  it('rejects gaps, overlaps, packet size errors and out-of-order frame timestamps', () => {
    const s = begin([0]);
    s.frame(audio(0, 4096));
    expect(() => s.frame(audio(4095, 1024))).toThrow(/overlap/);
    expect(() => s.frame(audio(4097, 1024))).toThrow(/gap/);
    expect(() => s.frame(audio(4096, 1024).replace(',4096,a', ',4095,a'))).toThrow();
    s.frame(video(0));
    expect(() => s.frame(video(0))).toThrow();
    expect(() => begin([0, 400, 400])).toThrow();
    expect(() => begin([10])).toThrow();
  });

  it('rejects truncated or extra PCM and cuts that lack either stream', () => {
    const s = begin([0]);
    s.frame(video(0));
    s.frame(audio(0, 8000));
    s.pcm(Buffer.alloc(31999));
    expect(() => s.finish()).toThrow();
    expect(() => s.pcm(Buffer.alloc(2))).toThrow();
    const missing = begin([0, 500]);
    missing.frame(video(0));
    missing.frame(audio(0, 16000));
    missing.pcm(Buffer.alloc(64000));
    expect(() => missing.finish()).toThrow();
  });
});
