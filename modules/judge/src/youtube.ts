import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { HISTORY_ECONOMICS_PROFILE } from '@docengine/core';

/**
 * The publishing account's REST client (no SDK, as the Clips system does it):
 * OAuth with offline access, the account's identity and long-upload status, a
 * resumable upload sent in one request, and the custom thumbnail. Errors are
 * classified so the Publisher can wait out a platform limit instead of failing.
 */

export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly'];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';

/**
 * UNCONFIRMED: the whole video was sent and no answer named a video (the answer was lost, could not be read, named no
 * video, or was an error of any status), so the platform may hold it. It is never sent again by itself (a second copy
 * nobody knows of): a person looks at the channel first.
 */
export type PublishErrorKind = 'AUTH' | 'LIMIT' | 'QUOTA' | 'REJECTED' | 'TRANSIENT' | 'UNCONFIRMED';
export class PublishError extends Error {
  constructor(
    readonly kind: PublishErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'PublishError';
  }
}

/** A platform answer as an error of the right kind (a daily limit waits, a revoked sign-in needs the person). */
export function classify(status: number, body: string): PublishError {
  const text = body.slice(0, 600);
  if (/invalid_grant|Token has been expired or revoked|unauthorized_client/i.test(body) || status === 401) return new PublishError('AUTH', `the sign-in no longer works (${text}): reconnect the channel`);
  if (/uploadLimitExceeded|exceeded the number of videos/i.test(body)) return new PublishError('LIMIT', `the account's upload limit for now (${text})`);
  if (/quotaExceeded|rateLimitExceeded|userRateLimitExceeded/i.test(body)) return new PublishError('QUOTA', `the API quota for today (${text})`);
  if (status >= 500 || status === 429 || status === 408) return new PublishError('TRANSIENT', `the platform answered ${status} (${text})`);
  return new PublishError('REJECTED', `the platform refused it: ${status} ${text}`);
}

export interface YouTubeConfig {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
}

/** A local file sent as an upload's body, streamed from disk as it is sent (never read into memory): its path and its size in bytes. */
export interface UploadFile {
  path: string;
  size: number;
}

/** What goes with the video. */
export interface UploadDetails {
  title: string;
  description: string;
  tags: string[];
  privacy: 'public' | 'unlisted' | 'private';
  /** Goes public at this time (the video is private until then). */
  publishAt: Date | null;
  /** The channel's (its profile's publishing and language); unset: History & Economics' defaults. */
  categoryId?: string;
  language?: string;
  madeForKids?: boolean;
}

/**
 * An upload: the video in memory (`bytes`, a film's render, sent as before) or a local file streamed from disk
 * (`file`, an episode's master, too big to hold in memory).
 */
export type UploadRequest = UploadDetails & ({ bytes: Uint8Array; file?: undefined } | { file: UploadFile; bytes?: undefined });

export class YouTubeClient {
  private readonly f: typeof fetch;
  constructor(private readonly cfg: YouTubeConfig) {
    this.f = cfg.fetch ?? fetch;
  }

  /** The consent page: offline access and a forced consent screen (without both no refresh token comes back on a reconnect). */
  consentUrl(redirectUri: string, state: string): string {
    const q = new URLSearchParams({ client_id: this.cfg.clientId, redirect_uri: redirectUri, response_type: 'code', scope: YOUTUBE_SCOPES.join(' '), access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true', state });
    return `${AUTH_URL}?${q.toString()}`;
  }

  private async token(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; scope?: string }> {
    const res = await this.f(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, ...body }).toString() });
    const text = await res.text();
    if (!res.ok) throw classify(res.status, text);
    return JSON.parse(text) as { access_token: string; refresh_token?: string; scope?: string };
  }

  async exchangeCode(code: string, redirectUri: string): Promise<{ accessToken: string; refreshToken: string; scope: string }> {
    const t = await this.token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
    if (!t.refresh_token) throw new PublishError('AUTH', 'no refresh token came back: remove the app from the account\'s third-party access and connect again');
    return { accessToken: t.access_token, refreshToken: t.refresh_token, scope: t.scope ?? YOUTUBE_SCOPES.join(' ') };
  }

  async accessToken(refreshToken: string): Promise<string> {
    return (await this.token({ grant_type: 'refresh_token', refresh_token: refreshToken })).access_token;
  }

  private async json<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
    const res = await this.f(url, { ...init, headers: { authorization: `Bearer ${accessToken}`, ...(init.headers ?? {}) } });
    const text = await res.text();
    if (!res.ok) throw classify(res.status, text);
    return (text ? JSON.parse(text) : {}) as T;
  }

  /** The account the sign-in picked, and whether it may upload over 15 minutes (phone-verified: also custom thumbnails). */
  async myChannel(accessToken: string): Promise<{ id: string; title: string; longUploads: string | null }> {
    const r = await this.json<{ items?: { id: string; snippet?: { title?: string }; status?: { longUploadsStatus?: string } }[] }>(`${API}/channels?part=snippet,status&mine=true`, accessToken);
    const c = r.items?.[0];
    if (!c) throw new PublishError('REJECTED', 'the signed-in account has no channel');
    return { id: c.id, title: c.snippet?.title ?? c.id, longUploads: c.status?.longUploadsStatus ?? null };
  }

  /**
   * A resumable session, then the whole file in one PUT (a failure retries the whole upload later). A `file` is streamed
   * from disk in that PUT with its content-length; `bytes` are sent as they always were.
   */
  async upload(accessToken: string, v: UploadRequest): Promise<string> {
    // Unset: the default profile's category, language and made-for-kids flag.
    const defaults = { ...HISTORY_ECONOMICS_PROFILE.publishing, language: HISTORY_ECONOMICS_PROFILE.identity.language };
    const status: Record<string, unknown> = { privacyStatus: v.publishAt ? 'private' : v.privacy, selfDeclaredMadeForKids: v.madeForKids ?? defaults.madeForKids, containsSyntheticMedia: true };
    if (v.publishAt) status.publishAt = v.publishAt.toISOString();
    const meta = {
      snippet: { title: v.title.slice(0, 100), description: v.description.slice(0, 4900), tags: v.tags.slice(0, 15), categoryId: v.categoryId ?? defaults.categoryId, defaultLanguage: v.language ?? defaults.language, defaultAudioLanguage: v.language ?? defaults.language },
      status,
    };
    const init = await this.f(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(v.file ? v.file.size : v.bytes.byteLength) },
      body: JSON.stringify(meta),
    });
    if (!init.ok) throw classify(init.status, await init.text());
    const location = init.headers.get('location');
    if (!location) throw new PublishError('TRANSIENT', 'the upload session came back without a location');
    if (v.file) return this.streamedVideoId(location, v.file);
    const put = await this.f(location, { method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': String(v.bytes.byteLength) }, body: v.bytes as unknown as RequestInit["body"] });
    const text = await put.text();
    if (!put.ok) throw classify(put.status, text);
    const id = (JSON.parse(text) as { id?: string }).id;
    if (!id) throw new PublishError('TRANSIENT', 'the upload finished without a video id');
    return id;
  }

  /**
   * The streamed PUT's answer: the video's id. Once the whole file has been sent the platform may hold the video, so
   * any answer that carries no video id is UNCONFIRMED, never a failure to try again (a second upload would leave a
   * second video): an answer that is lost (the connection drops before or while it comes, or it never comes), that
   * cannot be read, that names no video, or that is an error of any status (a 500, 503 or 504 says nothing about what
   * the platform kept). Only a failure while the file is still being sent leaves no video, and is classified and
   * retried as before.
   */
  private async streamedVideoId(location: string, file: UploadFile): Promise<string> {
    const body = createReadStream(file.path);
    const sentAll = () => body.bytesRead >= file.size;
    const unconfirmed = (what: string) => new PublishError('UNCONFIRMED', `the whole video was sent, and ${what}`);
    const reason = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);
    try {
      let put: Response;
      let text: string;
      try {
        put = await this.putStreamed(location, file, body);
        text = await put.text();
      } catch (err) {
        if (sentAll()) throw unconfirmed(`the platform's answer was lost (${reason(err)})`);
        throw err;
      }
      if (!put.ok) {
        if (sentAll()) throw unconfirmed(`the platform answered ${put.status} without naming a video (${text.slice(0, 300)})`);
        throw classify(put.status, text);
      }
      let id: unknown;
      try {
        id = (JSON.parse(text) as { id?: unknown }).id;
      } catch {
        throw unconfirmed(`the platform's answer could not be read (${text.slice(0, 200)})`);
      }
      if (typeof id !== 'string' || !id) throw unconfirmed("the platform's answer named no video");
      return id;
    } finally {
      body.destroy();
    }
  }

  /**
   * The session's one PUT with the file as a stream: the bytes are read from disk as they are sent, with the file's
   * content-length. Redirects are refused: to follow one, fetch would first copy the request, teeing the streamed body
   * into a buffer nobody reads, and the whole master would end up in memory.
   */
  private putStreamed(location: string, file: UploadFile, body: ReadStream): Promise<Response> {
    const init = { method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': String(file.size) }, body, duplex: 'half', redirect: 'error' };
    return this.f(location, init as unknown as RequestInit);
  }

  /** The custom thumbnail (a 403 means the account is not phone-verified). */
  async setThumbnail(accessToken: string, videoId: string, png: Uint8Array): Promise<void> {
    const res = await this.f(`${UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'image/png' }, body: png as unknown as RequestInit["body"] });
    if (!res.ok) throw classify(res.status, await res.text());
  }
}

// ── Secrets at rest ──────────────────────────────────────────────────────────

/** The key refresh tokens are encrypted with: TOKEN_ENCRYPTION_KEY (base64, 32 bytes), else derived from the dashboard password. */
export function tokenKey(env: { TOKEN_ENCRYPTION_KEY?: string | undefined; DASHBOARD_PASSWORD?: string | undefined }): Buffer {
  if (env.TOKEN_ENCRYPTION_KEY) {
    const k = Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'base64');
    if (k.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64');
    return k;
  }
  return scryptSync(env.DASHBOARD_PASSWORD ?? 'development-only-key', 'docengine-token-key-v1', 32);
}

export function seal(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
}

export function unseal(key: Buffer, sealed: string): string {
  const [iv, tag, body] = sealed.split('.').map((x) => Buffer.from(x, 'base64'));
  if (!iv || !tag || !body) throw new Error('a sealed secret cannot be read');
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

/** A signed, time-limited OAuth state (the channel being connected and the redirect it used). */
export function signState(key: Buffer, data: { channelId: string; redirectUri: string; at: number }): string {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  const mac = createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

export function readState(key: Buffer, state: string, now = Date.now(), maxAgeMs = 15 * 60_000): { channelId: string; redirectUri: string; at: number } {
  const [payload, mac] = state.split('.');
  if (!payload || !mac) throw new PublishError('REJECTED', 'the sign-in came back without a valid state');
  const want = createHmac('sha256', key).update(payload).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new PublishError('REJECTED', 'the sign-in state does not match (start the connection again)');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { channelId: string; redirectUri: string; at: number };
  if (now - data.at > maxAgeMs) throw new PublishError('REJECTED', 'the sign-in took too long (start the connection again)');
  return data;
}
