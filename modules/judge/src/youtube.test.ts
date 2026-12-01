import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { YouTubeClient, classify, readState, seal, signState, tokenKey, unseal } from './youtube.ts';

const key = randomBytes(32);

describe('the publishing account', () => {
  it('seals refresh tokens at rest and refuses a tampered one', () => {
    const sealed = seal(key, '1//refresh-token');
    expect(sealed).not.toContain('refresh');
    expect(unseal(key, sealed)).toBe('1//refresh-token');
    const [iv, tag, body] = sealed.split('.');
    expect(() => unseal(key, [iv, tag, Buffer.from('xx').toString('base64') + body].join('.'))).toThrow();
    expect(tokenKey({ DASHBOARD_PASSWORD: 'p' })).toHaveLength(32);
    expect(() => tokenKey({ TOKEN_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(/32 bytes/);
  });

  it('signs the sign-in state, and refuses a forged or stale one', () => {
    const s = signState(key, { channelId: 'c1', redirectUri: 'https://x/cb', at: 1000 });
    expect(readState(key, s, 2000)).toEqual({ channelId: 'c1', redirectUri: 'https://x/cb', at: 1000 });
    expect(() => readState(randomBytes(32), s, 2000)).toThrow(/does not match/);
    expect(() => readState(key, s, 1000 + 16 * 60_000)).toThrow(/too long/);
  });

  it('waits out a platform limit, needs the person for a revoked sign-in', () => {
    expect(classify(400, '{"error":"invalid_grant"}').kind).toBe('AUTH');
    expect(classify(400, '{"error":{"errors":[{"reason":"uploadLimitExceeded"}]}}').kind).toBe('LIMIT');
    expect(classify(403, '{"error":{"errors":[{"reason":"quotaExceeded"}]}}').kind).toBe('QUOTA');
    expect(classify(503, 'busy').kind).toBe('TRANSIENT');
    expect(classify(400, 'invalid title').kind).toBe('REJECTED');
  });

  it('asks for offline access with a forced consent, and uploads in a resumable session', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', scope: 's' }));
      if (url.includes('/channels?')) return new Response(JSON.stringify({ items: [{ id: 'UC1', snippet: { title: 'History & Economics' }, status: { longUploadsStatus: 'allowed' } }] }));
      if (url.includes('uploadType=resumable')) return new Response('', { status: 200, headers: { location: 'https://upload.example/session' } });
      if (url === 'https://upload.example/session') return new Response(JSON.stringify({ id: 'vid123' }));
      return new Response('nope', { status: 404 });
    }) as unknown as typeof fetch;
    const yt = new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake });
    const consent = new URL(yt.consentUrl('https://app/cb', 'st'));
    expect(consent.searchParams.get('access_type')).toBe('offline');
    expect(consent.searchParams.get('prompt')).toBe('consent select_account');
    expect(consent.searchParams.get('scope')).toMatch(/youtube\.upload/);
    expect(await yt.exchangeCode('code', 'https://app/cb')).toEqual({ accessToken: 'at', refreshToken: 'rt', scope: 's' });
    expect(await yt.myChannel('at')).toEqual({ id: 'UC1', title: 'History & Economics', longUploads: 'allowed' });
    const at = new Date('2026-12-24T17:00:00Z');
    expect(await yt.upload('at', { bytes: new Uint8Array([1, 2, 3]), title: 't', description: 'd', tags: ['a'], privacy: 'public', publishAt: at })).toBe('vid123');
    const init = calls.find((c) => c.url.includes('uploadType=resumable'))!;
    const meta = JSON.parse(String(init.init.body)) as { status: { privacyStatus: string; publishAt: string; containsSyntheticMedia: boolean } };
    // Scheduled: private until publishAt, then public by itself; synthetic media declared.
    expect(meta.status).toMatchObject({ privacyStatus: 'private', publishAt: at.toISOString(), containsSyntheticMedia: true });
    expect((init.init.headers as Record<string, string>)['x-upload-content-length']).toBe('3');
  });
});
