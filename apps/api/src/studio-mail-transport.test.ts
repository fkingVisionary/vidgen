import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from './env.ts';
import { deliverStudioMessage, type StudioMessage } from './studio-mail-transport.ts';

const origin = 'https://studio.example.test';
const key = 're_test-only-key';
const env = {
  STUDIO_PUBLIC_URL: origin, STUDIO_MAIL_FROM: 'studio@example.test', STUDIO_MAIL_API_KEY: key, STUDIO_NAME: 'Test Studio',
} as Env;
const token = 'private_'.padEnd(43, '-');
const message: StudioMessage = { id: randomUUID(), kind: 'verify', to: 'client@example.test', token };
const send = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', send);
  send.mockReset().mockImplementation(async () => Response.json({ id: randomUUID() }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('transactional studio mail', () => {
  it.each([['verify', '30 minutes'], ['reset', '20 minutes'], ['invite', '48 hours']] as const)(
    'sends one plain-text %s link and retries with a stable delivery key', async (kind, expiry) => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      const mail = { ...message, kind };
      await deliverStudioMessage(env, mail);
      await deliverStudioMessage(env, mail);
      expect(timeout).toHaveBeenCalledWith(8_000);
      expect(send).toHaveBeenCalledTimes(2);
      for (const [url, request] of send.mock.calls) {
        expect(url).toBe('https://api.resend.com/emails');
        expect(request).toMatchObject({
          method: 'POST', redirect: 'error', signal: expect.any(AbortSignal),
          headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': 'studio-' + message.id },
        });
        const body = JSON.parse(String(request?.body));
        expect(body).toMatchObject({ from: env.STUDIO_MAIL_FROM, to: [message.to] });
        expect(body.html).toBeUndefined();
        expect(body.subject).not.toContain(token);
        expect(body.text).toContain(origin + '/#' + kind + '=' + token);
        expect(body.text.split(token)).toHaveLength(2);
        expect(body.text).toContain(expiry);
        expect(request?.body).not.toContain(key);
      }
      expect(send.mock.calls[0]![1]?.body).toEqual(send.mock.calls[1]![1]?.body);
    });

  it('directs clients to their authenticated orders without sharing a file, script or private link', async () => {
    await deliverStudioMessage(env, { id: message.id, kind: 'delivery', to: message.to });
    const data = JSON.parse(String(send.mock.calls[0]![1]?.body));
    expect(data.text).toContain(origin + '/orders');
    expect(data.text).not.toMatch(/[#?]|\.mp4|\/api\/|preview/);
    expect(data.attachments).toBeUndefined();
  });

  it('rejects malformed headers, unsafe origins and invalid actions without contacting a provider', async () => {
    for (const change of [
      { STUDIO_PUBLIC_URL: 'http://studio.example.test' }, { STUDIO_PUBLIC_URL: origin + '/path' },
      { STUDIO_PUBLIC_URL: 'https://name@studio.example.test' }, { STUDIO_MAIL_FROM: 'test@example.test\r\nBcc: other@example.test' },
      { STUDIO_NAME: 'Studio\nCc: other@example.test' }, { STUDIO_MAIL_API_KEY: 'fake\r\nX-Injected: 1' },
      { STUDIO_MAIL_API_KEY: undefined },
    ]) await expect(deliverStudioMessage({ ...env, ...change }, message)).rejects.toThrow('Invalid studio email');
    for (const change of [
      { id: 'bad\r\nHeader: bad' }, { to: 'test@example.test,more@example.test' }, { to: 'a@example.test\n' },
      { token: undefined }, { token: token.slice(1) + '&' }, { kind: 'delivery' as const },
    ]) await expect(deliverStudioMessage(env, { ...message, ...change })).rejects.toThrow('Invalid studio email');
    expect(send).not.toHaveBeenCalled();
  });

  it('never treats a failed or ambiguous response as success or includes provider details in the error', async () => {
    const sensitive = [key, token, message.to].join(' ');
    send.mockRejectedValueOnce(new Error(sensitive))
      .mockResolvedValueOnce(new Response(sensitive, { status: 429 }))
      .mockResolvedValueOnce(new Response(sensitive))
      .mockResolvedValueOnce(Response.json({ id: sensitive }))
      .mockResolvedValueOnce(Response.json({}));
    for (let n = 0; n < 5; n++) {
      await expect(deliverStudioMessage(env, message)).rejects.toThrow(/^The studio email service did not confirm delivery\.$/);
    }
  });
});
