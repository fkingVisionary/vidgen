import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PublishError, STOPPED_WHILE_SENDING, UPLOAD_TEXT_REFUSED, YT_DESCRIPTION_LIMIT_BYTES, YT_DESCRIPTION_MAX_BYTES, YT_TAGS_MAX, YouTubeClient, classify, readState, seal, signInEnded, signState, studioChanged, studioRefused, tokenKey, unseal, uploadTextProblem, ytCutBytes, ytLine, ytTags, ytText, ytTitle } from './youtube.ts';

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

  it('reads a sealed secret only with its whole 16-byte tag and its own key (KI-919)', () => {
    const sealed = seal(key, '1//refresh-token');
    const [iv, tag, body] = sealed.split('.') as [string, string, string];
    expect(Buffer.from(tag, 'base64')).toHaveLength(16);
    // A shortened tag (4, 8, 12 or 15 bytes of the real one) is refused before anything is decrypted; a longer one too.
    for (const n of [0, 4, 8, 12, 15]) {
      const short = Buffer.from(tag, 'base64').subarray(0, n).toString('base64');
      expect(() => unseal(key, [iv, short, body].join('.')), String(n)).toThrow('a sealed secret cannot be read');
    }
    const long = Buffer.concat([Buffer.from(tag, 'base64'), Buffer.from([1])]).toString('base64');
    expect(() => unseal(key, [iv, long, body].join('.'))).toThrow('a sealed secret cannot be read');
    expect(() => unseal(key, 'not-sealed')).toThrow('a sealed secret cannot be read');
    // Another key (the studio's password or key changed): it throws, it never returns other text.
    expect(() => unseal(randomBytes(32), sealed)).toThrow();
    expect(unseal(key, sealed)).toBe('1//refresh-token');
  });

  it('signs the sign-in state, and refuses a forged or stale one', () => {
    const s = signState(key, { channelId: 'c1', redirectUri: 'https://x/cb', at: 1000 });
    expect(readState(key, s, 2000)).toEqual({ channelId: 'c1', redirectUri: 'https://x/cb', at: 1000 });
    expect(() => readState(randomBytes(32), s, 2000)).toThrow(/does not match/);
    expect(() => readState(key, s, 1000 + 16 * 60_000)).toThrow(/too long/);
    // The state is signed with a key made from the token key, never with the token key itself: a signature made with
    // the token key directly (as a state was signed before) is no state.
    const [payload] = s.split('.') as [string];
    const withTokenKey = `${payload}.${createHmac('sha256', key).update(payload).digest('base64url')}`;
    expect(() => readState(key, withTokenKey, 2000)).toThrow(/does not match/);
    // A changed payload under the same signature, and a state with a part missing.
    const other = Buffer.from(JSON.stringify({ channelId: 'c2', redirectUri: 'https://x/cb', at: 1000 })).toString('base64url');
    expect(() => readState(key, `${other}.${s.split('.')[1]}`, 2000)).toThrow(/does not match/);
    expect(() => readState(key, payload, 2000)).toThrow(/without a valid state/);
  });

  it('waits out a platform limit, needs the person for a revoked sign-in', () => {
    expect(classify(400, '{"error":"invalid_grant"}').kind).toBe('AUTH');
    expect(classify(400, '{"error":{"errors":[{"reason":"uploadLimitExceeded"}]}}').kind).toBe('LIMIT');
    expect(classify(403, '{"error":{"errors":[{"reason":"quotaExceeded"}]}}').kind).toBe('QUOTA');
    expect(classify(503, 'busy').kind).toBe('TRANSIENT');
    expect(classify(400, 'invalid title').kind).toBe('REJECTED');
  });

  it('tells a missing permission, an unverified account, a short limit and a day’s quota apart (KI-990)', () => {
    const google = (reason: string, message: string) => JSON.stringify({ error: { code: 403, message, errors: [{ message, domain: 'youtube', reason }] } });
    const cases: [number, string, PublishError['kind']][] = [
      // The sign-in was never given the permission: the owner connects again.
      [403, google('insufficientPermissions', 'Request had insufficient authentication scopes.'), 'AUTH'],
      [403, '{"error":{"status":"PERMISSION_DENIED","details":[{"reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}', 'AUTH'],
      [401, 'unauthorized', 'AUTH'],
      // A refusal of what was sent, or of an account not verified by phone: connecting again changes nothing.
      [403, google('forbidden', "The authenticated user doesn't have permissions to upload and set custom video thumbnails."), 'REJECTED'],
      [403, google('forbidden', 'The request metadata is not allowed.'), 'REJECTED'],
      [403, google('youtubeSignupRequired', 'Sign up first.'), 'REJECTED'],
      // The words of a missing permission under another status say nothing about the sign-in.
      [400, google('invalidDescription', 'insufficientPermissions'), 'REJECTED'],
      // The day's quota, and the limits YouTube lifts only after hours.
      [403, google('quotaExceeded', 'The request cannot be completed because you have exceeded your quota.'), 'QUOTA'],
      [403, google('dailyLimitExceeded', 'Daily Limit Exceeded'), 'QUOTA'],
      [403, google('rateLimitExceeded', "Quota exceeded for quota metric 'Queries' and limit 'Queries per day'"), 'QUOTA'],
      [429, google('rateLimitExceeded', "Quota exceeded for limit 'defaultPerDayPerProject'"), 'QUOTA'],
      [400, google('uploadRateLimitExceeded', 'The channel has uploaded too many thumbnails recently.'), 'QUOTA'],
      [400, google('uploadLimitExceeded', 'The user has exceeded the number of videos they may upload.'), 'LIMIT'],
      // Too many requests at once: over in a minute, so it is waited out like a platform that is busy, not for six hours.
      [403, google('rateLimitExceeded', "Quota exceeded for limit 'Queries per minute per user'"), 'TRANSIENT'],
      [403, google('userRateLimitExceeded', 'User Rate Limit Exceeded'), 'TRANSIENT'],
      [429, 'too many requests', 'TRANSIENT'],
      [500, 'backend error', 'TRANSIENT'],
    ];
    for (const [status, body, kind] of cases) expect(classify(status, body).kind, `${status} ${body}`).toBe(kind);
    // What the owner's page reads the sign-in's failure by, with what to do.
    expect(classify(403, google('insufficientPermissions', 'no')).message).toMatch(/reconnect the channel and tick every box Google shows$/);
  });

  it('tells a sign-in that ended from a refusal of the studio itself (KI-989)', () => {
    const cases: [number, string, 'ended' | 'studio' | 'neither'][] = [
      [400, '{"error":"invalid_grant","error_description":"Token has been expired or revoked."}', 'ended'],
      [400, '{"error":"invalid_grant","error_description":"Bad Request"}', 'ended'],
      [401, '{"error":"invalid_client","error_description":"Unauthorized"}', 'studio'],
      [401, '{"error":"deleted_client","error_description":"The OAuth client was deleted."}', 'studio'],
      [401, '{"error":"unauthorized_client"}', 'studio'],
      // The sign-in's, though nothing says that it ended: an upload still marks it, a look at the page does not.
      [401, 'Unauthorized', 'neither'],
      [403, '{"error":{"errors":[{"reason":"insufficientPermissions"}]}}', 'neither'],
      // No refusal of a sign-in at all.
      [503, 'invalid_client', 'neither'],
    ];
    for (const [status, body, of] of cases) {
      const err = classify(status, body);
      expect([signInEnded(err), studioRefused(err)], `${status} ${body}`).toEqual([of === 'ended', of === 'studio']);
    }
    expect([signInEnded(new Error('invalid_grant')), studioRefused(new Error('invalid_client'))]).toEqual([false, false]);
    // Review: of the studio's refusals, the one that a new connection of the channel mends.
    expect(cases.filter(([status, body]) => studioChanged(classify(status, body))).map(([, body]) => body)).toEqual(['{"error":"unauthorized_client"}']);
    expect(studioChanged(new Error('unauthorized_client'))).toBe(false);
  });

  it('calls no answer at all the platform out of reach, never a fault of this server (KI-990)', async () => {
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const yt = new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: offline });
    const unreachable = { name: 'PublishError', kind: 'TRANSIENT', message: 'YouTube could not be reached (fetch failed)' };
    await expect(yt.accessToken('rt')).rejects.toMatchObject(unreachable);
    await expect(yt.myChannel('at')).rejects.toMatchObject(unreachable);
    await expect(yt.setThumbnail('at', 'vid', new Uint8Array([1]))).rejects.toMatchObject(unreachable);
    await expect(yt.upload('at', { bytes: new Uint8Array([1]), title: 'T', description: 'd', tags: [], privacy: 'private', publishAt: null })).rejects.toMatchObject(unreachable);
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

// ── Text the platform takes (KI-930) ─────────────────────────────────────────

describe('text the platform takes (KI-930)', () => {
  const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

  it('replaces < and > and drops control characters, keeping line breaks', () => {
    expect(ytText('Home > History > The <i>Vasa</i>')).toBe('Home › History › The ‹i›Vasa‹/i›');
    expect(ytText('one\r\ntwo\rthree\u0000\u0007\u001b[0m\u007f\u0085 end\tx')).toBe('one\ntwo\nthree[0m end\tx');
    expect(ytText('Tulips, 1637: “a mania” — nothing to clean')).toBe('Tulips, 1637: “a mania” — nothing to clean');
    expect(ytLine('  The\n <b>Vasa</b> \t sank  ')).toBe('The ‹b›Vasa‹/b› sank');
  });

  it('drops half of a two-unit character, and keeps every whole one (review)', () => {
    const [first, second] = ['😀'[0]!, '😀'[1]!];
    // A cut made somewhere before left half of the character: it is no character, and it went out as it was.
    expect(ytText(`Tulips ${first}`)).toBe('Tulips ');
    expect(ytText(`${second} Tulips`)).toBe(' Tulips');
    expect(ytText(`a${first}b${second}c`)).toBe('abc');
    expect(ytText(`${first}${first}${second}${second}`)).toBe('😀');
    expect(ytText(`${second}${first}`)).toBe('');
    // Whole ones stay, wherever they stand.
    expect(ytText('😀 Tulips 😀😀 — “mania” 𝒳')).toBe('😀 Tulips 😀😀 — “mania” 𝒳');
    for (const clean of [ytText(`a${first}`), ytLine(`${second}a ${first}`), ytTitle(`Five ${first}Bubbles${second}`), ...ytTags([`tag${first}`, `${second}`])]) {
      expect(clean).toBe(Buffer.from(clean, 'utf8').toString('utf8'));
      expect(clean).not.toMatch(/[\uD800-\uDFFF]|\uFFFD/);
    }
    expect(ytTitle(`Five ${first}Bubbles${second}`)).toBe('Five Bubbles');
    expect(ytTags([`tag${first}`, `${second}`])).toEqual(['tag']);
    // A title of nothing else has nothing in it that the platform can show.
    expect(uploadTextProblem({ title: `${first} ${second}`, description: '' })).toBe(UPLOAD_TEXT_REFUSED.title);
  });

  it('cuts by UTF-8 bytes, never inside a character', () => {
    expect(ytCutBytes('abc', 10)).toBe('abc');
    // The dash takes bytes 4,899 to 4,901: a cut at 4,900 bytes stops before it.
    const dashAtTheCut = `${'a'.repeat(4899)}—${'b'.repeat(50)}`;
    expect(ytCutBytes(dashAtTheCut, 4900)).toBe('a'.repeat(4899));
    expect(ytCutBytes(`${'a'.repeat(4897)}—bbb`, 4900)).toBe(`${'a'.repeat(4897)}—`);
    // A four-byte character (two UTF-16 units) is kept whole or not at all.
    for (const max of [1, 2, 3, 4, 5]) expect(ytCutBytes('😀😀', max), String(max)).toBe(max >= 4 ? '😀' : '');
    expect(ytCutBytes('abc', 0)).toBe('');
    expect(ytCutBytes('abc', -5)).toBe('');
  });

  it('keeps a title to one clean line of 100 characters', () => {
    expect(ytTitle('Home > History > The <i>Vasa</i>')).toBe('Home › History › The ‹i›Vasa‹/i›');
    expect(ytTitle('x'.repeat(140))).toHaveLength(100);
    // The 100th unit would be the first half of a two-unit character: it goes whole.
    const cut = ytTitle(`${'x'.repeat(99)}😀 and more`);
    expect(cut).toBe('x'.repeat(99));
    expect(ytTitle('Five Bubbles')).toBe('Five Bubbles');
  });

  it('counts tags as the platform does and keeps them in order within 480', () => {
    // 15 tags of 35 characters: 13 of them and their 12 separators make 467; a 14th would make 503.
    const tags = Array.from({ length: 15 }, (_, i) => `${String(i).padStart(2, '0')}${'t'.repeat(33)}`);
    expect(tags.every((t) => t.length === 35)).toBe(true);
    expect(ytTags(tags)).toEqual(tags.slice(0, 13));
    // A tag with a space counts two more (it goes in quotes): 12 of 37 and their 11 separators make 455; a 13th, 493.
    const spaced = tags.map((t) => `${t.slice(0, 17)} ${t.slice(18)}`);
    expect(ytTags(spaced)).toEqual(spaced.slice(0, 12));
    // Short tags: all of them, cleaned, the empty ones gone, never more than 15.
    expect(ytTags(['history', ' <b>bubbles</b> ', '\u0000', 'south sea'])).toEqual(['history', '‹b›bubbles‹/b›', 'south sea']);
    expect(ytTags(Array.from({ length: 20 }, (_, i) => `tag${i}`))).toHaveLength(15);
  });

  it('leaves out a tag that does not fit and keeps the ones after it, within the limit (review)', () => {
    // As the platform counts: each tag's length, two more for one with a space, one for each separator.
    const counted = (kept: string[]) => kept.reduce((n, t, i) => n + t.length + (t.includes(' ') ? 2 : 0) + (i ? 1 : 0), 0);
    expect(ytTags(['a'.repeat(481), 'short'])).toEqual(['short']);
    expect(ytTags(['history', 'x'.repeat(600), 'south sea', 'tulips'])).toEqual(['history', 'south sea', 'tulips']);
    // 13 tags of 35 make 467: the 14th (503 with it) is left out, and a short one after it still fits (470).
    const tags = Array.from({ length: 15 }, (_, i) => `${String(i).padStart(2, '0')}${'t'.repeat(33)}`);
    const kept = ytTags([...tags.slice(0, 14), 'ab', tags[14]!, 'south sea']);
    expect(kept).toEqual([...tags.slice(0, 13), 'ab']);
    expect(counted(kept)).toBe(470);
    // Whatever is given, in whatever order: never over the limit, never more than 15, and in the order given.
    const mixed = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? `long ${'y'.repeat(90 + i)}` : `t${i}`));
    const out = ytTags(mixed);
    expect(counted(out)).toBeLessThanOrEqual(YT_TAGS_MAX);
    expect(out.length).toBeLessThanOrEqual(15);
    expect(out).toEqual(mixed.filter((t) => out.includes(t)));
    expect(out).toContain('t1');
  });

  /** A client whose platform takes everything: what each session was opened with, and every request made. */
  const taking = () => {
    const sent: { snippet: { title: string; description: string; tags: string[] } }[] = [];
    const requests: string[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      requests.push(url);
      if (url.includes('uploadType=resumable')) {
        sent.push(JSON.parse(String(init.body)) as (typeof sent)[number]);
        return new Response('', { status: 200, headers: { location: 'https://upload.example/session' } });
      }
      return new Response(JSON.stringify({ id: 'vid' }));
    }) as unknown as typeof fetch;
    return { sent, requests, yt: new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake }) };
  };
  // 4,880 characters, 60 of them curly quotes and dashes of three bytes each: 5,000 bytes, the platform's limit exactly.
  const atTheLimit = `${'“Tulips” — a mania. '.repeat(20)}${'a'.repeat(4880 - 20 * 20)}`;
  const tags = Array.from({ length: 15 }, (_, i) => `${String(i).padStart(2, '0')}${'t'.repeat(33)}`);

  it('cleans what an upload sends, whatever it was given, and sends the description whole (review)', async () => {
    const { sent, yt } = taking();
    expect(atTheLimit).toHaveLength(4880);
    expect(atTheLimit.match(/[“”—]/g)).toHaveLength(60);
    expect(bytes(atTheLimit)).toBe(YT_DESCRIPTION_LIMIT_BYTES);
    const withSources = `Sources\n- Home > History > The <i>Vasa</i>\n${'“Tulips” — a mania. '.repeat(20)}\n\nMade with AI-assisted tools.`;
    await yt.upload('at', { bytes: new Uint8Array([1]), title: 'Home > History > The <i>Vasa</i>', description: withSources, tags: [...tags.slice(0, 2), 'a <b> tag'], privacy: 'private', publishAt: null });
    await yt.upload('at', { bytes: new Uint8Array([1]), title: 'Five Bubbles', description: atTheLimit, tags, privacy: 'private', publishAt: null });
    const [first, second] = sent as [(typeof sent)[number], (typeof sent)[number]];
    expect(first.snippet.title).toBe('Home › History › The ‹i›Vasa‹/i›');
    // Every line of it, to its last one: cleaned, never cut.
    expect(first.snippet.description).toBe(`Sources\n- Home › History › The ‹i›Vasa‹/i›\n${'“Tulips” — a mania. '.repeat(20)}\n\nMade with AI-assisted tools.`);
    expect(first.snippet.tags).toEqual([...tags.slice(0, 2), 'a ‹b› tag']);
    for (const m of sent) expect(`${m.snippet.title}${m.snippet.description}${m.snippet.tags.join('')}`).not.toMatch(/[<>]/);
    // Exactly the platform's 5,000 bytes: it goes out whole (it was cut to 4,900 before, silently).
    expect(second.snippet.description).toBe(atTheLimit);
    expect(bytes(second.snippet.description)).toBeGreaterThan(YT_DESCRIPTION_MAX_BYTES);
    expect(second.snippet.title).toBe('Five Bubbles');
    expect(second.snippet.tags).toEqual(tags.slice(0, 13));
  });

  it('refuses a description over 5,000 bytes before any request, and says what to do (review)', async () => {
    const { requests, yt } = taking();
    const refused = async (description: string, title = 'Five Bubbles') => {
      const err = await yt.upload('at', { bytes: new Uint8Array([1]), title, description, tags, privacy: 'private', publishAt: null }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(PublishError);
      // Not tried again by itself: the text is frozen at the approval, and a second try would send the same.
      expect((err as PublishError).kind).toBe('REJECTED');
      return (err as PublishError).message;
    };
    // One byte over; and one that is over only once it is cleaned (each < becomes a three-byte angle quote).
    expect(await refused(`${atTheLimit}a`)).toBe(UPLOAD_TEXT_REFUSED.description);
    const grows = `${'a'.repeat(4998)}<`;
    expect(bytes(grows)).toBe(4999);
    expect(bytes(ytText(grows))).toBe(5001);
    expect(await refused(grows)).toBe(UPLOAD_TEXT_REFUSED.description);
    // A title with nothing left once it is cleaned.
    expect(await refused('Fine.', ' \u0000\n\t ')).toBe(UPLOAD_TEXT_REFUSED.title);
    expect(requests).toEqual([]);
    // The words: plain, with what to do, and no claim that anything went out.
    expect(UPLOAD_TEXT_REFUSED.description).toBe('The description is longer than YouTube allows, so nothing was sent. Make the package again, then approve it again.');
    for (const words of Object.values(UPLOAD_TEXT_REFUSED)) {
      expect(words).toMatch(/nothing was sent/);
      expect(words).not.toMatch(/may|copy|bytes|\d/i);
    }
    // The same question, asked at the approval: an episode's package is made again by sending it back.
    expect(uploadTextProblem({ title: 'Five Bubbles', description: atTheLimit })).toBeNull();
    expect(uploadTextProblem({ title: 'Five Bubbles', description: `${atTheLimit}a` })).toBe(UPLOAD_TEXT_REFUSED.description);
    expect(uploadTextProblem({ title: 'Five Bubbles', description: `${atTheLimit}a` }, true)).toBe(UPLOAD_TEXT_REFUSED.episodeDescription);
    expect(uploadTextProblem({ title: '\u0007', description: '' }, true)).toBe(UPLOAD_TEXT_REFUSED.title);
  });

  it('refuses a title over 100 characters before any request, and never cuts one that was approved (review)', async () => {
    const { requests, sent, yt } = taking();
    const long = `${'The Tulip Crash That Never Happened, '.repeat(3)}and what it cost`;
    expect(long.length).toBeGreaterThan(100);
    const err = await yt.upload('at', { bytes: new Uint8Array([1]), title: long, description: 'd', tags, privacy: 'private', publishAt: null }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PublishError);
    // Not tried again by itself: the title is frozen at the approval. It was cut to 100 as it was sent, without a word.
    expect(err).toMatchObject({ kind: 'REJECTED', message: UPLOAD_TEXT_REFUSED.titleTooLong });
    expect(requests).toEqual([]);
    expect(UPLOAD_TEXT_REFUSED.titleTooLong).toBe('The title is longer than the hundred characters YouTube allows, so nothing was sent. Choose a shorter title or make the package again, then approve it again.');
    expect(UPLOAD_TEXT_REFUSED.episodeTitleTooLong).toBe('The title is longer than the hundred characters YouTube allows, so nothing was sent. Send the title and thumbnail back with “Not this one”: they are made again.');
    // The same question at the approval: one character over is refused, in the words of what is being approved.
    expect(uploadTextProblem({ title: 'x'.repeat(101), description: '' })).toBe(UPLOAD_TEXT_REFUSED.titleTooLong);
    expect(uploadTextProblem({ title: 'x'.repeat(101), description: '' }, true)).toBe(UPLOAD_TEXT_REFUSED.episodeTitleTooLong);
    // As the platform takes it: counted once it is cleaned (spaces around it and runs of them are not the title's).
    expect(uploadTextProblem({ title: 'x'.repeat(100), description: '' })).toBeNull();
    expect(uploadTextProblem({ title: `  ${'x'.repeat(50)}  \n ${'y'.repeat(49)}  `, description: '' })).toBeNull();
    // Exactly 100 goes out whole.
    const exact = `${'The Tulip Crash '.repeat(6)}1637`;
    expect(exact).toHaveLength(100);
    await yt.upload('at', { bytes: new Uint8Array([1]), title: exact, description: 'd', tags, privacy: 'private', publishAt: null });
    expect(sent[0]!.snippet.title).toBe(exact);
  });

  it('sends a thumbnail as the type it is stored as', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      return new Response('{}');
    }) as unknown as typeof fetch;
    const yt = new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake });
    await yt.setThumbnail('at', 'vid', new Uint8Array([1]));
    await yt.setThumbnail('at', 'vid', new Uint8Array([2]), 'image/jpeg');
    expect(calls.map((c) => (c.init.headers as Record<string, string>)['content-type'])).toEqual(['image/png', 'image/jpeg']);
    expect(calls.every((c) => c.url.includes('/thumbnails/set?videoId=vid'))).toBe(true);
  });
});

// ── The upload body ──────────────────────────────────────────────────────────

const RESUMABLE = 'uploadType=resumable';

/** A local server standing in for the upload session: it hashes what it receives as it arrives (never holding it) and answers with a video id. */
async function sessionServer(answer: { status: number; body: string } = { status: 200, body: JSON.stringify({ id: 'vid-streamed' }) }) {
  const received: { method: string; headers: IncomingHttpHeaders; bytes: number; chunks: number; sha256: string }[] = [];
  const server = createServer((req, res) => {
    const hash = createHash('sha256');
    let bytes = 0;
    let chunks = 0;
    req.on('data', (c: Buffer) => {
      hash.update(c);
      bytes += c.length;
      chunks++;
    });
    req.on('end', () => {
      received.push({ method: req.method ?? '', headers: req.headers, bytes, chunks, sha256: hash.digest('hex') });
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/upload/session`;
  return { url, received, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** A client whose resumable session points at `location`; every request it makes is recorded (the session's PUT goes over the wire). */
function clientTo(location: string) {
  const calls: { url: string; init: RequestInit & { duplex?: string } }[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    if (url.includes(RESUMABLE)) return new Response('', { status: 200, headers: { location } });
    return fetch(url, init);
  }) as unknown as typeof fetch;
  return { yt: new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: f }), calls };
}

const details = { title: 'Five Bubbles', description: 'd', tags: ['history'], privacy: 'private' as const, publishAt: null };

describe('the upload body', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });
  async function file(size: number): Promise<{ path: string; size: number; sha256: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'yt-upload-'));
    dirs.push(dir);
    const path = join(dir, 'master.mp4');
    const bytes = randomBytes(size);
    await writeFile(path, bytes);
    return { path, size, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  it('sends bytes exactly as before: their length in the session, then one PUT of the same bytes', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url.includes(RESUMABLE)) return new Response('', { status: 200, headers: { location: 'https://upload.example/session' } });
      return new Response(JSON.stringify({ id: 'vid-bytes' }));
    }) as unknown as typeof fetch;
    const yt = new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake });
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    expect(await yt.upload('at', { ...details, bytes })).toBe('vid-bytes');
    expect(calls).toHaveLength(2);
    expect((calls[0]!.init.headers as Record<string, string>)['x-upload-content-length']).toBe('5');
    const put = calls[1]!;
    expect(put.url).toBe('https://upload.example/session');
    // The same request as before streaming existed: method, headers and the bytes themselves, nothing else.
    expect(Object.keys(put.init)).toEqual(['method', 'headers', 'body']);
    expect(put.init).toMatchObject({ method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': '5' } });
    expect(put.init.headers).toEqual({ 'content-type': 'video/mp4', 'content-length': '5' });
    expect(put.init.body).toBe(bytes);
  });

  it('streams a file from disk in the one PUT, with its content-length (never chunked, never a buffer)', async () => {
    const server = await sessionServer();
    try {
      const master = await file(6 * 1024 * 1024 + 17);
      const { yt, calls } = clientTo(server.url);
      expect(await yt.upload('at', { ...details, file: { path: master.path, size: master.size } })).toBe('vid-streamed');
      // The session announces the file's size.
      const init = calls.find((c) => c.url.includes(RESUMABLE))!;
      expect((init.init.headers as Record<string, string>)['x-upload-content-length']).toBe(String(master.size));
      // The PUT's body is a stream read from disk, half-duplex, redirects refused (a redirect would tee it into memory).
      const put = calls.find((c) => c.url === server.url)!;
      expect(put.init.body).not.toBeInstanceOf(Uint8Array);
      expect(typeof put.init.body).not.toBe('string');
      expect(Symbol.asyncIterator in (put.init.body as object)).toBe(true);
      expect(put.init).toMatchObject({ method: 'PUT', duplex: 'half', redirect: 'error', headers: { 'content-type': 'video/mp4', 'content-length': String(master.size) } });
      // KI-930: the PUT carries the same sign-in as the request that opened the session.
      expect((init.init.headers as Record<string, string>).authorization).toBe('Bearer at');
      expect((put.init.headers as Record<string, string>).authorization).toBe('Bearer at');
      // On the wire: one PUT with a content-length (no chunked transfer), every byte, arriving in pieces.
      expect(server.received).toHaveLength(1);
      const got = server.received[0]!;
      expect(got.method).toBe('PUT');
      expect(got.headers.authorization).toBe('Bearer at');
      expect(got.headers['content-length']).toBe(String(master.size));
      expect(got.headers['transfer-encoding']).toBeUndefined();
      expect(got.bytes).toBe(master.size);
      expect(got.sha256).toBe(master.sha256);
      expect(got.chunks).toBeGreaterThan(1);
    } finally {
      await server.close();
    }
  });

  it('classifies an answer that comes while the file is still being sent as before: nothing is on the platform, so it may be tried again', async () => {
    // The platform answers at once, without waiting for the body.
    const early = createServer((_req, res) => void res.writeHead(503, { 'content-type': 'text/plain' }).end('busy'));
    await new Promise<void>((r) => early.listen(0, '127.0.0.1', r));
    try {
      const master = await file(48 * 1024 * 1024);
      const { yt } = clientTo(`http://127.0.0.1:${(early.address() as AddressInfo).port}/session`);
      const err = await yt.upload('at', { ...details, file: master }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PublishError);
      expect(err).toMatchObject({ kind: 'TRANSIENT', message: 'the platform answered 503 (busy)' });
    } finally {
      early.closeAllConnections();
      await new Promise<void>((r) => early.close(() => r()));
    }
  });

  it('never tries again after an error answer to the whole file, of any status: the platform may hold the video (UNCONFIRMED)', async () => {
    const master = await file(64 * 1024);
    const answers = [
      [500, 'backend error'],
      [503, 'busy'],
      [504, 'gateway timeout'],
      [408, 'request timeout'],
      [403, '{"error":{"errors":[{"reason":"quotaExceeded"}]}}'],
      [401, 'unauthorized'],
      [400, 'bad request'],
    ] as const;
    for (const [status, body] of answers) {
      // The platform reads the whole body, then answers with an error.
      const server = await sessionServer({ status, body });
      try {
        const err = await clientTo(server.url).yt.upload('at', { ...details, file: master }).catch((e: unknown) => e);
        expect(server.received, String(status)).toHaveLength(1);
        expect(server.received[0]!.bytes).toBe(master.size);
        expect(err, String(status)).toBeInstanceOf(PublishError);
        expect((err as PublishError).kind, String(status)).toBe('UNCONFIRMED');
        expect((err as PublishError).message).toBe(`the whole video was sent, and the platform answered ${status} without naming a video (${body})`);
      } finally {
        await server.close();
      }
    }
  });

  it('never calls a lost, unreadable or id-less answer after the whole file was sent a failure to try again: UNCONFIRMED', async () => {
    const kindOf = async (location: string, master: { path: string; size: number }) => {
      const err = await clientTo(location).yt.upload('at', { ...details, file: master }).catch((e: unknown) => e);
      return err instanceof PublishError ? `${err.kind}: ${err.message}` : `not a PublishError: ${String(err)}`;
    };
    const master = await file(256 * 1024);
    // The platform reads the whole body, then the connection drops before its answer.
    const dropping = createServer((req) => {
      req.resume();
      req.on('end', () => req.socket.destroy());
    });
    await new Promise<void>((r) => dropping.listen(0, '127.0.0.1', r));
    try {
      expect(await kindOf(`http://127.0.0.1:${(dropping.address() as AddressInfo).port}/session`, master)).toMatch(/^UNCONFIRMED: the whole video was sent, and the platform's answer was lost/);
    } finally {
      await new Promise<void>((r) => dropping.close(() => r()));
    }
    // A 2xx that names no video, and one that cannot be read.
    for (const [body, message] of [['{}', /^UNCONFIRMED: .*named no video/], ['<html>ok</html>', /^UNCONFIRMED: .*could not be read/]] as const) {
      const server = await sessionServer({ status: 200, body });
      try {
        expect(await kindOf(server.url, master)).toMatch(message);
        expect(server.received).toHaveLength(1);
      } finally {
        await server.close();
      }
    }
    // The connection drops while the file is still being sent: the platform holds no video, so it is tried again as before.
    const large = await file(48 * 1024 * 1024);
    const cutting = createServer((req) => {
      req.once('data', () => req.socket.destroy());
    });
    await new Promise<void>((r) => cutting.listen(0, '127.0.0.1', r));
    try {
      expect(await kindOf(`http://127.0.0.1:${(cutting.address() as AddressInfo).port}/session`, large)).toMatch(/^TRANSIENT: YouTube could not be reached \(/);
    } finally {
      await new Promise<void>((r) => cutting.close(() => r()));
    }
  });

  it('says a fault of the disk as it is, not as the platform’s (KI-990)', async () => {
    const server = await sessionServer();
    try {
      const err = await clientTo(server.url).yt.upload('at', { ...details, file: { path: join(tmpdir(), 'no-such-video.mp4'), size: 10 } }).catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(PublishError);
      expect(err).toMatchObject({ code: 'ENOENT' });
      expect(server.received).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it('takes a success whose words were lost as sent, however much of the video had been read; a refusal like that as not sent (KI-990)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'yt-answer-'));
    try {
      const path = join(dir, 'video.mp4');
      await writeFile(path, randomBytes(400_000));
      /** An answer to the PUT that comes before the video is read, and whose body then breaks off. */
      const answering = (status: number) => (async (_url: unknown, init?: RequestInit) =>
        init?.method === 'PUT'
          ? new Response(new ReadableStream({ start: (c) => c.error(new Error('the connection dropped (test)')) }), { status })
          : new Response('', { status: 200, headers: { location: 'https://upload.example/session' } })) as typeof fetch;
      const sent = (status: number) => new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: answering(status) }).upload('at', { ...details, file: { path, size: 400_000 } });
      await expect(sent(200)).rejects.toMatchObject({ kind: 'UNCONFIRMED', message: "the whole video was sent, and the platform's answer was lost (the connection dropped (test))" });
      await expect(sent(503)).rejects.toMatchObject({ kind: 'TRANSIENT', message: 'YouTube could not be reached (the connection dropped (test))' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe('a stop of the server while a video is sent (KI-990)', () => {
    /** A platform that stops reading after the first piece ('stalls'), or reads the whole video and answers when told. */
    async function platform(mode: 'stalls' | 'reads') {
      const seen = { requests: 0, whole: 0, answer: () => undefined as void };
      const server = createServer((req, res) => {
        seen.requests++;
        seen.answer = () => void res.end(JSON.stringify({ id: 'vid-late' }));
        if (mode === 'stalls') req.once('data', () => void req.pause());
        else req.resume();
        req.on('end', () => void seen.whole++);
      });
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const close = async () => {
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      };
      return { seen, close, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/session` };
    }
    const stopping = (o: { sendMs: number; answerMs: number }) => {
      const halt = new AbortController();
      return { stop: { signal: halt.signal, ...o }, halt: () => halt.abort(new PublishError('STOPPED', 'nothing was sent (test)')) };
    };

    it('cuts off a video that is not all read by the end of its grace: STOPPED, and the platform never had the whole of it', async () => {
      const server = await platform('stalls');
      try {
        const master = await file(48 * 1024 * 1024);
        const s = stopping({ sendMs: 40, answerMs: 60_000 });
        const upload = clientTo(server.url).yt.upload('at', { ...details, file: master }, s.stop).catch((e: unknown) => e);
        await expect.poll(() => server.seen.requests).toBe(1);
        s.halt();
        expect(await upload).toMatchObject({ kind: 'STOPPED', message: STOPPED_WHILE_SENDING });
        expect(server.seen).toMatchObject({ requests: 1, whole: 0 });
      } finally {
        await server.close();
      }
    });

    it('waits for the answer to a video sent whole, and takes the video when it comes', async () => {
      const server = await platform('reads');
      try {
        const master = await file(256 * 1024);
        const s = stopping({ sendMs: 10, answerMs: 60_000 });
        const upload = clientTo(server.url).yt.upload('at', { ...details, file: master }, s.stop);
        await expect.poll(() => server.seen.whole).toBe(1);
        s.halt();
        // Well past the grace of a video still on its way: nothing cuts this one off.
        await new Promise((r) => setTimeout(r, 80));
        server.seen.answer();
        expect(await upload).toBe('vid-late');
      } finally {
        await server.close();
      }
    });

    it('ends in doubt, never as STOPPED, when a video sent whole gets no answer in time', async () => {
      const server = await platform('reads');
      try {
        const master = await file(256 * 1024);
        const s = stopping({ sendMs: 10, answerMs: 60 });
        const upload = clientTo(server.url).yt.upload('at', { ...details, file: master }, s.stop).catch((e: unknown) => e);
        await expect.poll(() => server.seen.whole).toBe(1);
        s.halt();
        expect(await upload).toMatchObject({ kind: 'UNCONFIRMED', message: "the whole video was sent, and the platform's answer was lost (the server restarted before the answer came)" });
      } finally {
        await server.close();
      }
    });

    it('opens no session once the server is stopping, and begins no video in one it was opening', async () => {
      const server = await sessionServer();
      try {
        const master = await file(64 * 1024);
        const before = stopping({ sendMs: 10, answerMs: 20 });
        before.halt();
        const { yt, calls } = clientTo(server.url);
        await expect(yt.upload('at', { ...details, file: master }, before.stop)).rejects.toMatchObject({ kind: 'STOPPED', message: 'nothing was sent (test)' });
        expect(calls).toEqual([]);
        // The stop comes while the platform opens the session.
        const during = stopping({ sendMs: 10, answerMs: 20 });
        const urls: string[] = [];
        const opening = (async (url: string) => (urls.push(url), during.halt(), new Response('', { status: 200, headers: { location: server.url } }))) as unknown as typeof fetch;
        await expect(new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: opening }).upload('at', { ...details, file: master }, during.stop)).rejects.toMatchObject({ kind: 'STOPPED' });
        expect(urls).toHaveLength(1);
        expect(server.received).toEqual([]);
      } finally {
        await server.close();
      }
    });
  });

  it('never tries a bytes upload again once its PUT was made and no answer named a video: it ends as a file’s does (review)', async () => {
    const session = () => new Response('', { status: 200, headers: { location: 'https://upload.example/session' } });
    /** The session opens; the PUT is answered by `answer` (one that throws is the connection dropping). */
    const ended = async (answer: () => Response) => {
      const urls: string[] = [];
      const fake = (async (url: string) => (urls.push(url), url.includes(RESUMABLE) ? session() : answer())) as unknown as typeof fetch;
      const err = await new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: fake }).upload('at', { ...details, bytes: new Uint8Array([1, 2, 3]) }).catch((e: unknown) => e);
      expect(urls).toHaveLength(2);
      expect(err).toBeInstanceOf(PublishError);
      return err as PublishError;
    };
    // It was TRANSIENT ("the upload finished without a video id"): tried again, which can leave a second video.
    expect(await ended(() => new Response('{}'))).toMatchObject({ kind: 'UNCONFIRMED', message: "the whole video was sent, and the platform's answer named no video" });
    expect(await ended(() => new Response('<html>ok</html>'))).toMatchObject({ kind: 'UNCONFIRMED', message: "the whole video was sent, and the platform's answer could not be read (<html>ok</html>)" });
    expect(await ended(() => new Response('backend error', { status: 503 }))).toMatchObject({ kind: 'UNCONFIRMED', message: 'the whole video was sent, and the platform answered 503 without naming a video (backend error)' });
    expect(
      await ended(() => {
        throw new TypeError('fetch failed (test: the connection dropped)');
      }),
    ).toMatchObject({ kind: 'UNCONFIRMED', message: "the whole video was sent, and the platform's answer was lost (fetch failed (test: the connection dropped))" });
    // Before the PUT nothing has gone out: a session that does not open is classified and tried again as before.
    const busy = (async () => new Response('backend error', { status: 503 })) as unknown as typeof fetch;
    const early = await new YouTubeClient({ clientId: 'cid', clientSecret: 'sec', fetch: busy }).upload('at', { ...details, bytes: new Uint8Array([1, 2, 3]) }).catch((e: unknown) => e);
    expect(early).toMatchObject({ kind: 'TRANSIENT', message: 'the platform answered 503 (backend error)' });
  });

  it('refuses to follow a redirect with a streamed body', async () => {
    const redirecting = createServer((req, res) => {
      req.resume();
      req.on('end', () => res.writeHead(308, { location: 'http://127.0.0.1:9/elsewhere' }).end());
    });
    await new Promise<void>((r) => redirecting.listen(0, '127.0.0.1', r));
    try {
      const master = await file(128 * 1024);
      const { yt } = clientTo(`http://127.0.0.1:${(redirecting.address() as AddressInfo).port}/session`);
      await expect(yt.upload('at', { ...details, file: master })).rejects.toThrow();
    } finally {
      await new Promise<void>((r) => redirecting.close(() => r()));
    }
  });

  // A large master (LARGE_IO=1, as the storage's large-file test): memory stays far below the file's size.
  it.skipIf(!process.env.LARGE_IO)('streams a large master with memory bounded far below its size', { timeout: 300_000 }, async () => {
    const MiB = 1024 * 1024;
    const SIZE = 300 * MiB;
    const dir = await mkdtemp(join(tmpdir(), 'yt-large-'));
    dirs.push(dir);
    const path = join(dir, 'master.mp4');
    await new Promise<void>((resolve, reject) => {
      const out = createWriteStream(path);
      const chunk = randomBytes(MiB);
      let written = 0;
      const more = () => {
        while (written < SIZE) {
          written += MiB;
          if (!out.write(chunk)) return void out.once('drain', more);
        }
        out.end(resolve);
      };
      out.on('error', reject);
      more();
    });
    const server = await sessionServer();
    try {
      const { yt } = clientTo(server.url);
      global.gc?.();
      const baseline = process.memoryUsage().rss;
      let peak = baseline;
      const sampler = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
      try {
        expect(await yt.upload('at', { ...details, file: { path, size: (await stat(path)).size } })).toBe('vid-streamed');
      } finally {
        clearInterval(sampler);
      }
      expect(server.received[0]!.bytes).toBe(SIZE);
      console.log(`rss grew ${((peak - baseline) / MiB).toFixed(1)} MB streaming ${SIZE / MiB} MB`);
      expect(peak - baseline).toBeLessThan(SIZE / 4);
    } finally {
      await server.close();
    }
  });
});
