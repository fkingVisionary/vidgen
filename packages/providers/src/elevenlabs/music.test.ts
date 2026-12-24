import { describe, expect, it } from 'vitest';
import { runMusicContract } from '../contract/index.ts';
import { outOfCredit } from '../types.ts';
import { ElevenLabsMusicProvider } from './music.ts';

/**
 * ElevenLabs Music against a fake endpoint: no key, no network, no credits.
 * Nothing here may reach api.elevenlabs.io.
 */

const KEY = 'fake-elevenlabs-music-key';
const FRAME_MS = 1152 / 44.1;

/** MPEG-1 layer III frames (128 kbps, 44.1 kHz) lasting about `ms`. */
function mp3For(ms: number): Uint8Array {
  const frames = Math.round(ms / FRAME_MS);
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0xc4]);
  const out = new Uint8Array(417 * frames);
  for (let i = 0; i < frames; i++) out.set(frame, i * 417);
  return out;
}

interface Sent {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: Record<string, unknown>;
}

function fake(answer?: (body: Record<string, unknown>) => Response) {
  const sent: Sent[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    sent.push({ url, method: init?.method ?? 'GET', headers: Object.fromEntries(new Headers(init?.headers).entries()), ...(body ? { body } : {}) });
    if (url.pathname === '/v1/user') return Response.json({ subscription: { tier: 'creator' } });
    if (url.pathname !== '/v1/music' || init?.method !== 'POST') return new Response('{}', { status: 404 });
    if (answer) return answer(body!);
    return new Response(Buffer.from(mp3For(Number(body!.music_length_ms))), { status: 200, headers: { 'content-type': 'audio/mpeg', 'song-id': 'song-1', 'request-id': 'req-1' } });
  };
  return { sent, provider: () => new ElevenLabsMusicProvider({ apiKey: KEY, fetch: fetchImpl }) };
}

runMusicContract('elevenlabs (fake endpoint)', () => fake().provider());

describe('ElevenLabsMusicProvider', () => {
  it('posts the documented body, records the seed as not sent, and estimates $0.15/min', async () => {
    const f = fake();
    const p = f.provider();
    const r = await p.compose({ prompt: 'Slow baroque strings, uneasy', lengthMs: 60_000, instrumental: true, seed: 9 });
    expect(f.sent).toHaveLength(1);
    const [post] = f.sent;
    expect(post!.url.origin + post!.url.pathname).toBe('https://api.elevenlabs.io/v1/music');
    expect(post!.url.searchParams.get('output_format')).toBe('mp3_44100_128');
    expect(post!.headers['xi-api-key']).toBe(KEY);
    expect(post!.body).toEqual({ prompt: 'Slow baroque strings, uneasy', music_length_ms: 60_000, model_id: 'music_v2_5', force_instrumental: true });
    expect(r.notes).toEqual(['seed 9 not sent: ElevenLabs Music takes no seed with a prompt']);
    expect(r).toMatchObject({ mimeType: 'audio/mpeg', costUsd: null });
    expect(Math.abs(r.durationMs - 60_000)).toBeLessThan(50);
    expect(r.meta).toMatchObject({ provider: 'elevenlabs', model: 'music_v2_5', mock: false, usage: [{ unit: 'AUDIO_SECONDS', quantity: 60 }], providerJobId: 'song-1', providerRequestId: 'req-1' });
    expect(r.meta.actualCostUsd).toBeUndefined();
    expect(p.estimateCostUsd({ lengthMs: 60_000 })).toEqual({ usd: 0.15, source: expect.stringMatching(/elevenlabs\.io\/pricing.*2026-11-30/) });
    expect(p.info.rates).toEqual([expect.objectContaining({ unit: 'AUDIO_SECONDS', model: 'music_v2_5', usdPerUnit: 0.15 / 60 })]);
  });

  it('maps errors: key and credits stop, 422 is not retryable, 5xx is; a POST is never sent twice', async () => {
    const status = (code: number, detail: unknown) => fake(() => Response.json({ detail }, { status: code }));
    await expect(status(401, { status: 'invalid_api_key', message: `bad ${KEY}` }).provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true })).rejects.toMatchObject({
      retryable: false,
      message: expect.stringMatching(/refused the API key.*bad \[redacted\]/),
    });
    await expect(status(402, { status: 'quota_exceeded', message: 'Not enough credits' }).provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true })).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/not enough ElevenLabs credits/) });
    // Out of credits answered with 401 (as ElevenLabs does) is worded as credits, not as a refused key (KI-913), and
    // carried as status 402, which is what "out of credit" is told by (outOfCredit, KI-915).
    const empty = await status(401, { status: 'quota_exceeded', message: 'This request exceeds your quota. You have 0 credits remaining.' }).provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true }).catch((e: unknown) => e);
    expect(empty).toMatchObject({
      retryable: false,
      status: 402,
      message: expect.stringMatching(/^\[elevenlabs\] \/v1\/music: not enough ElevenLabs credits for this music/),
    });
    expect(outOfCredit(empty)).toBe(true);
    // A refused key is not out of credit.
    expect(outOfCredit(await status(401, { status: 'invalid_api_key', message: 'bad key' }).provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true }).catch((e: unknown) => e))).toBe(false);
    await expect(status(422, [{ loc: ['body', 'prompt'], msg: 'bad prompt' }]).provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true })).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/body\.prompt: bad prompt/) });
    const down = status(503, 'busy');
    await expect(down.provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true })).rejects.toMatchObject({ retryable: true, status: 503 });
    expect(down.sent).toHaveLength(1);
    // A server error is never read as the account's, whatever words it carries.
    const capacity = await status(503, { status: 'busy', message: 'Insufficient capacity, payment service degraded' }).provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true }).catch((e: unknown) => e);
    expect(capacity).toMatchObject({ retryable: true, status: 503, message: expect.not.stringMatching(/not enough ElevenLabs credits/) });
    expect(outOfCredit(capacity)).toBe(false);
    expect(outOfCredit(await status(429, { status: 'quota_exceeded', message: 'You have 0 credits remaining.' }).provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true }).catch((e: unknown) => e))).toBe(true);
  });

  it('audio it cannot read keeps the billed usage', async () => {
    const f = fake(() => new Response('<html>oops</html>', { status: 200 }));
    await expect(f.provider().compose({ prompt: 'x', lengthMs: 5_000, instrumental: true })).rejects.toMatchObject({ retryable: true, meta: { usage: [{ unit: 'AUDIO_SECONDS', quantity: 5 }] } });
  });

  it('check() uses the free GET /v1/user, never composes, never throws, never shows the key', async () => {
    const f = fake();
    expect(await f.provider().check()).toEqual({ ok: true, detail: 'key accepted; music generation on, model music_v2_5 (not called)' });
    expect(f.sent.map((s) => `${s.method} ${s.url.pathname}`)).toEqual(['GET /v1/user']);
    const refused = new ElevenLabsMusicProvider({ apiKey: KEY, fetch: async () => Response.json({ detail: { status: 'invalid_api_key', message: `Invalid ${KEY}` } }, { status: 401 }) });
    expect(await refused.check()).toEqual({ ok: false, detail: 'key not confirmed: /v1/user: HTTP 401: invalid_api_key: Invalid [redacted]' });
    const broken = new ElevenLabsMusicProvider({ apiKey: KEY, fetch: async () => Promise.reject(new Error('socket hang up')) });
    expect(await broken.check()).toEqual({ ok: false, detail: 'key not confirmed: /v1/user: failed: socket hang up' });
  });
});
