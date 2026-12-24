import { estimateCost } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { audioMetadata } from '../audio.ts';
import { MockVoiceProvider } from '../mock/voice.ts';
import { outOfCredit } from '../types.ts';
import { ElevenLabsVoiceProvider } from './elevenlabs.ts';
import { SOUND_EFFECTS_LICENCE, SOUND_EFFECTS_RATE_MODEL } from './sound-effects.ts';

/**
 * The voice provider's sound effects against a fake endpoint: no key, no
 * network, no credits. Nothing here may reach the provider.
 */

const KEY = 'fake-voice-key-for-sound-effects';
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
    if (url.pathname !== '/v1/sound-generation' || init?.method !== 'POST') return new Response('{}', { status: 404 });
    if (answer) return answer(body!);
    return new Response(Buffer.from(mp3For(Number(body!.duration_seconds) * 1000)), { status: 200, headers: { 'content-type': 'audio/mpeg', 'request-id': 'req-sfx-1' } });
  };
  const provider = (o: { usdPer1kChars?: number } = {}) => new ElevenLabsVoiceProvider({ apiKey: KEY, model: 'eleven_v4', outputFormat: 'mp3_44100_128', fetch: fetchImpl, sleep: async () => {}, ...o });
  return { sent, provider };
}

describe('the voice provider makes sound effects', () => {
  it('posts the documented body (no model), reads the audio, keeps the licence and prices it at $0.12 a minute', async () => {
    const f = fake();
    const p = f.provider();
    const r = await p.soundEffect({ description: '  Typewriter, close, 1920s ', seconds: 3, loop: false });
    expect(f.sent).toHaveLength(1);
    const [post] = f.sent;
    expect(post!.url.origin + post!.url.pathname).toBe('https://api.elevenlabs.io/v1/sound-generation');
    expect(post!.url.searchParams.get('output_format')).toBe('mp3_44100_128');
    expect(post!.headers['xi-api-key']).toBe(KEY);
    expect(post!.body).toEqual({ text: 'Typewriter, close, 1920s', duration_seconds: 3 });
    expect(r).toMatchObject({ mimeType: 'audio/mpeg', licence: SOUND_EFFECTS_LICENCE });
    expect(Math.abs(r.durationMs - 3000)).toBeLessThan(50);
    expect(r.meta).toMatchObject({ provider: 'elevenlabs', model: SOUND_EFFECTS_RATE_MODEL, mock: false, usage: [{ unit: 'AUDIO_SECONDS', quantity: 3 }], usageSource: 'COUNTED', providerRequestId: 'req-sfx-1' });
    expect(r.meta.actualCostUsd).toBeUndefined();
    // $0.12 a minute: 3 s is $0.006, 20 s $0.04, 30 s $0.06.
    expect(estimateCost('elevenlabs', r.meta.model, r.meta.usage, p.info.rates)).toEqual({ costUsd: 0.006, unpriced: [] });
    expect([3, 20, 30].map((s) => p.soundEffectUsd(s))).toEqual([0.006, 0.04, 0.06]);
    // A loop asks for one.
    await p.soundEffect({ description: 'Busy harbour, gulls, 1630s', seconds: 20, loop: true });
    expect(f.sent[1]!.body).toEqual({ text: 'Busy harbour, gulls, 1630s', duration_seconds: 20, loop: true });
  });

  it("adds its rate after the narration's, so narration prices are found as before (also with a plan's own price)", () => {
    const listed = fake().provider();
    expect(listed.info.rates.at(-1)).toMatchObject({ provider: 'elevenlabs', model: SOUND_EFFECTS_RATE_MODEL, unit: 'AUDIO_SECONDS', usdPerUnit: 0.002 });
    expect(listed.info.rates.filter((r) => r.unit === 'CHARACTERS').length).toBe(listed.info.rates.length - 1);
    expect(estimateCost('elevenlabs', 'eleven_v4', [{ unit: 'CHARACTERS', quantity: 1000 }], listed.info.rates)).toEqual({ costUsd: 0.08, unpriced: [] });
    const plan = fake().provider({ usdPer1kChars: 0.022 });
    expect(plan.info.rates[0]).toMatchObject({ unit: 'CHARACTERS', usdPerUnit: 0.000022 });
    expect(plan.info.rates.find((r) => !r.model)).toBe(plan.info.rates[0]);
    expect(estimateCost('elevenlabs', SOUND_EFFECTS_RATE_MODEL, [{ unit: 'AUDIO_SECONDS', quantity: 30 }], plan.info.rates).costUsd).toBe(0.06);
  });

  it('refuses a request it cannot send, before sending it', async () => {
    const f = fake();
    const p = f.provider();
    await expect(p.soundEffect({ description: ' ', seconds: 2, loop: false })).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/needs a description/) });
    await expect(p.soundEffect({ description: 'door', seconds: 0.4, loop: false })).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/0\.5 to 30 s/) });
    await expect(p.soundEffect({ description: 'door', seconds: 31, loop: false })).rejects.toMatchObject({ retryable: false });
    await expect(p.soundEffect({ description: 'x'.repeat(301), seconds: 2, loop: false })).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/at most 300/) });
    expect(f.sent).toHaveLength(0);
  });

  it('maps errors: key and credits stop, 422 is not retryable, 5xx and a timeout are; a POST is never sent twice; the key never shows', async () => {
    const status = (code: number, detail: unknown) => fake(() => Response.json({ detail }, { status: code }));
    const ask = { description: 'door', seconds: 1.5, loop: false };
    await expect(status(401, { status: 'invalid_api_key', message: `bad ${KEY}` }).provider().soundEffect(ask)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/refused the API key.*bad \[redacted\]/) });
    await expect(status(402, { status: 'quota_exceeded', message: 'Not enough credits' }).provider().soundEffect(ask)).rejects.toMatchObject({ retryable: false, status: 402, message: expect.stringMatching(/not enough credits/) });
    // Out of credits answered with 401 (as ElevenLabs does) is worded as credits, not as a refused key (KI-913), and
    // carried as status 402, which is what "out of credit" is told by (outOfCredit, KI-915).
    const empty = await status(401, { status: 'quota_exceeded', message: 'This request exceeds your quota. You have 0 credits remaining.' }).provider().soundEffect(ask).catch((e: unknown) => e);
    expect(empty).toMatchObject({ retryable: false, status: 402, message: expect.stringMatching(/^\[elevenlabs\] \/v1\/sound-generation: not enough credits for this sound/) });
    expect(outOfCredit(empty)).toBe(true);
    // A refused key is not out of credit.
    expect(outOfCredit(await status(401, { status: 'invalid_api_key', message: 'bad key' }).provider().soundEffect(ask).catch((e: unknown) => e))).toBe(false);
    await expect(status(422, [{ loc: ['body', 'text'], msg: 'bad text' }]).provider().soundEffect(ask)).rejects.toMatchObject({ retryable: false, message: expect.stringMatching(/body\.text: bad text/) });
    const down = status(503, 'busy');
    await expect(down.provider().soundEffect(ask)).rejects.toMatchObject({ retryable: true, status: 503 });
    expect(down.sent).toHaveLength(1);
    // A server error and a rejected body are never read as the account's, whatever words they carry: the owner is not
    // told to add credits they have, and the server error is still one to try again.
    const capacity = await status(503, { status: 'busy', message: 'Insufficient capacity, payment service degraded' }).provider().soundEffect(ask).catch((e: unknown) => e);
    expect(capacity).toMatchObject({ retryable: true, status: 503, message: expect.not.stringMatching(/not enough credits/) });
    expect(outOfCredit(capacity)).toBe(false);
    expect(outOfCredit(await status(422, [{ loc: ['body', 'text'], msg: 'insufficient detail in the text' }]).provider().soundEffect(ask).catch((e: unknown) => e))).toBe(false);
    // A rate-limit status that says the quota is used up is the account's, as for narration.
    expect(outOfCredit(await status(429, { status: 'quota_exceeded', message: 'You have 0 credits remaining.' }).provider().soundEffect(ask).catch((e: unknown) => e))).toBe(true);
    const unreadable = fake(() => new Response('<html>oops</html>', { status: 200 }));
    await expect(unreadable.provider().soundEffect(ask)).rejects.toMatchObject({ retryable: true, meta: { usage: [{ unit: 'AUDIO_SECONDS', quantity: 1.5 }] } });
    const hang = new ElevenLabsVoiceProvider({ apiKey: KEY, model: 'eleven_v4', outputFormat: 'mp3_44100_128', fetch: async () => Promise.reject(Object.assign(new Error(`socket ${KEY}`), { name: 'Error' })) });
    await expect(hang.soundEffect(ask)).rejects.toMatchObject({ retryable: true, message: expect.not.stringContaining(KEY) });
  });
});

describe('the MOCK voice provider makes sound effects', () => {
  const mock = new MockVoiceProvider();

  it('as real WAV audio of the asked length, the same for the same description, free and labelled', async () => {
    const bed = await mock.soundEffect({ description: 'quiet counting-house, a clock', seconds: 20, loop: true });
    expect(bed.mimeType).toBe('audio/wav');
    expect(bed.durationMs).toBe(20_000);
    expect(audioMetadata(bed.bytes, 'audio/wav').durationMs).toBe(20_000);
    expect(bed.licence.text).toMatch(/^MOCK/);
    expect(bed.meta).toMatchObject({ provider: 'mock', mock: true, usage: [{ unit: 'AUDIO_SECONDS', quantity: 20 }], actualCostUsd: 0 });
    expect(Buffer.from((await mock.soundEffect({ description: 'quiet counting-house, a clock', seconds: 20, loop: true })).bytes).equals(Buffer.from(bed.bytes))).toBe(true);
    const knock = await mock.soundEffect({ description: 'a knock at the door', seconds: 1.5, loop: false });
    expect(knock.durationMs).toBe(1500);
    expect(Buffer.from(knock.bytes).equals(Buffer.from(bed.bytes))).toBe(false);
    expect(mock.soundEffectUsd(20)).toBe(0);
  });

  it('fails like an outage for MOCK_FAIL, and refuses what the provider would', async () => {
    await expect(mock.soundEffect({ description: 'door MOCK_FAIL', seconds: 2, loop: false })).rejects.toMatchObject({ retryable: true });
    await expect(mock.soundEffect({ description: 'door', seconds: 40, loop: false })).rejects.toMatchObject({ retryable: false });
  });
});
