import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { HISTORY_ECONOMICS_PROFILE } from '@docengine/core';

/**
 * The publishing account's REST client (no SDK, as the Clips system does it):
 * OAuth with offline access, the account's identity and long-upload status, a
 * resumable upload sent in one request, and the custom thumbnail. Errors are
 * classified so the Publisher can wait out a platform limit instead of failing.
 */

/**
 * What the consent page asks for. Google lets the person tick each one on its own (KI-990): without the first two no
 * video can be uploaded, so a connection without them is refused; the third only reads how a video did.
 */
export const UPLOAD_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
export const READ_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
export const STATISTICS_SCOPE = 'https://www.googleapis.com/auth/yt-analytics.readonly';
export const YOUTUBE_SCOPES = [UPLOAD_SCOPE, READ_SCOPE, STATISTICS_SCOPE];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';

/**
 * UNCONFIRMED: the whole video was sent and no answer named a video (the answer was lost, could not be read, named no
 * video, or was an error of any status), so the platform may hold it. It is never sent again by itself (a second copy
 * nobody knows of): a person looks at the channel first.
 *
 * TRANSIENT (KI-990): the platform's own fault, or no way to reach it, before it had the whole video. Anything else that
 * goes wrong (the disk, the storage, the database) is no PublishError, so the two are tried again on different
 * schedules.
 *
 * STOPPED (KI-990): this server was told to stop, and the upload was ended before the platform had the whole video.
 */
export type PublishErrorKind = 'AUTH' | 'LIMIT' | 'QUOTA' | 'REJECTED' | 'TRANSIENT' | 'UNCONFIRMED' | 'STOPPED';
export class PublishError extends Error {
  constructor(
    readonly kind: PublishErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'PublishError';
  }
}

/** A request the sign-in was never given the permission for (KI-990). */
const PERMISSION_MISSING = /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i;
/** A quota that comes back with the day, or a limit the platform lifts only after hours. */
const LONG_QUOTA = /quotaExceeded|dailyLimitExceeded|uploadRateLimitExceeded/i;
/** 'Too many requests': over in a minute, unless the text says that it is the day's limit (KI-990: both waited six hours). */
const RATE_LIMIT = /rateLimitExceeded/i;
const PER_DAY = /per[\s_-]?day/i;

/**
 * A platform answer as an error of the right kind (a daily limit waits, a revoked sign-in needs the person).
 *
 * KI-990: a 403 for a permission the sign-in was never given is the sign-in's (connect again, with every box ticked), not
 * a refusal of the video. The thumbnail's 403 about an account not verified by phone names no permission of that kind and
 * stays a refusal.
 */
export function classify(status: number, body: string): PublishError {
  const text = body.slice(0, 600);
  if (/invalid_grant|Token has been expired or revoked|unauthorized_client/i.test(body) || status === 401) return new PublishError('AUTH', `the sign-in no longer works (${text}): reconnect the channel`);
  if (/uploadLimitExceeded|exceeded the number of videos/i.test(body)) return new PublishError('LIMIT', `the account's upload limit for now (${text})`);
  if (status === 403 && PERMISSION_MISSING.test(body)) return new PublishError('AUTH', `YouTube was connected without a permission this needs (${text}): reconnect the channel and tick every box Google shows`);
  const tooMany = RATE_LIMIT.test(body) || status === 429;
  if (LONG_QUOTA.test(body) || (tooMany && PER_DAY.test(body))) return new PublishError('QUOTA', `the API quota for today (${text})`);
  if (tooMany) return new PublishError('TRANSIENT', `the platform answered ${status} (${text})`);
  if (status >= 500 || status === 408) return new PublishError('TRANSIENT', `the platform answered ${status} (${text})`);
  return new PublishError('REJECTED', `the platform refused it: ${status} ${text}`);
}

/**
 * Whose fault a refused sign-in is (KI-989). Google answers 401 too when it does not take the studio itself: its secret
 * was changed (invalid_client), or its client deleted or switched off. That is a setting of this server, and no
 * channel's sign-in is marked as broken for it: the stored one works again once the same client is put right.
 */
export const studioRefused = (err: unknown): boolean =>
  err instanceof PublishError && err.kind === 'AUTH' && /\b(?:invalid|unauthorized|deleted|disabled)_client\b/i.test(err.message);
/**
 * The studio is known, and the stored sign-in was given to another client than the one set now (KI-989, review). It is
 * kept like the others above, as the setting may be put back; else only connecting the channel again gives a sign-in
 * that this client may use, so the owner is not told that it does not help.
 */
export const studioChanged = (err: unknown): boolean => studioRefused(err) && /\bunauthorized_client\b/i.test((err as PublishError).message);
/** The channel's own sign-in was refused: it ran out or was taken back, and only connecting again gives a new one (KI-989). */
export const signInEnded = (err: unknown): err is PublishError =>
  err instanceof PublishError && err.kind === 'AUTH' && !studioRefused(err) && /invalid_grant|Token has been expired or revoked/i.test(err.message);

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/** No answer came (KI-990): no network, or the platform is down. An error with a kind of its own keeps it (a stop's). */
const unreachable = (err: unknown): PublishError => (err instanceof PublishError ? err : new PublishError('TRANSIENT', `YouTube could not be reached (${reasonOf(err)})`));

/**
 * What a publication says when a stop of the server ended its upload part way through the video (KI-990). Review: it
 * ended "starts again by itself", the words by which Gate 2's page knows an interrupted fetch (UPLOAD_WAIT_WORDS), so
 * the owner read that nothing had been sent, of a video that was part way out.
 */
export const STOPPED_WHILE_SENDING = 'The server restarted while the video was being sent, before YouTube had all of it, so YouTube holds no video. The upload is tried again by itself.';

/**
 * How a stop of this server reaches an upload under way (KI-990). Nothing is opened once `signal` is aborted. A video
 * already on its way gets `sendMs` to go out whole: if the file is not all read from disk by then it is cut off, which
 * leaves no video on the platform. Once every byte is read, cutting off would only turn a likely success into a doubt,
 * so the platform's answer is waited for until `answerMs`.
 */
export interface UploadStop {
  signal: AbortSignal;
  sendMs: number;
  answerMs: number;
}

// ── Text the platform takes (KI-930) ──────────────────────────────────────────

/** The description's budget in UTF-8 bytes, which the packaging writes within: under the platform's limit (KI-930). */
export const YT_DESCRIPTION_MAX_BYTES = 4900;
/** The platform's own limit for a description: 5,000 bytes of UTF-8, not characters. Over it the whole upload is refused (KI-930). */
export const YT_DESCRIPTION_LIMIT_BYTES = 5000;
/** The tags' budget as the platform counts them (its limit is 500): see ytTags (KI-930). */
export const YT_TAGS_MAX = 480;
/** A title's limit in characters. */
export const YT_TITLE_MAX = 100;

/** Control characters, a line break and a tab aside: the platform refuses or mangles them (KI-930). */
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
/**
 * Half of a two-unit character (review): a first half with no second after it, or a second with no first before it.
 * A cut made somewhere before leaves one, it is no character, and it went out as it was.
 */
const HALF_CHARS = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Text as the platform takes it (KI-930): it refuses a title, a description or a tag that holds `<` or `>` (a source
 * titled "Home > History" would fail the whole upload, with the text frozen at approval), so each becomes the single
 * angle quote that looks like it, and control characters are dropped, as is half of a two-unit character. Line breaks
 * and tabs stay.
 */
export const ytText = (s: string): string => s.replace(/</g, '‹').replace(/>/g, '›').replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '').replace(HALF_CHARS, '');

/** One line of ytText: a title or a tag (line breaks and runs of spaces become one space). */
export const ytLine = (s: string): string => ytText(s).replace(/\s+/g, ' ').trim();

/** `s` cut to at most `maxBytes` of UTF-8, never inside a character (KI-930: the platform's limit counts bytes). */
export function ytCutBytes(s: string, maxBytes: number): string {
  const bytes = Buffer.from(s, 'utf8');
  if (bytes.byteLength <= maxBytes) return s;
  let end = Math.max(0, maxBytes);
  // A continuation byte at the cut belongs to a character that starts before it: step back to that character's start.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

/**
 * A title as the platform takes it: one clean line of at most 100 characters, never half of a two-unit character. The
 * cut is for a title that is still to be shown to the owner (the packaging's options). One that was approved is never
 * cut: uploadTextProblem refuses it instead.
 */
export function ytTitle(s: string): string {
  const line = ytLine(s);
  if (line.length <= YT_TITLE_MAX) return line;
  const cut = line.slice(0, YT_TITLE_MAX);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trimEnd();
}

/**
 * The tags the platform takes, in order (KI-930). It allows 500 characters for all of them, counted its own way: each
 * tag's length, two more for a tag with a space (it is sent in quotes), one for each separator. A tag is kept when the
 * total stays within `max` with it; one that does not fit is left out and the next is looked at (review: one long tag
 * ended the list, and every tag after it was lost). Never more than 15, as before.
 */
export function ytTags(tags: readonly string[], max: number = YT_TAGS_MAX): string[] {
  const kept: string[] = [];
  let total = 0;
  for (const raw of tags) {
    if (kept.length >= 15) break;
    const tag = ytLine(raw);
    if (!tag) continue;
    const cost = tag.length + (tag.includes(' ') ? 2 : 0) + (kept.length ? 1 : 0);
    if (total + cost > max) continue;
    total += cost;
    kept.push(tag);
  }
  return kept;
}

/**
 * What the owner is told when a video's text cannot go out as it is (KI-930, review). True at the approval and at the
 * upload alike: both refuse before anything is sent.
 *
 * A description over the platform's limit is never cut at the upload: what goes out is what was approved, whole, and a
 * cut could take the credits, the fiction note or the disclosure line. A package made again fits (the packaging writes
 * within YT_DESCRIPTION_MAX_BYTES). An episode's package is made again by sending it back at its Gate 2.
 */
export const UPLOAD_TEXT_REFUSED = {
  /** Nothing is left of the title once it is cleaned (only spaces, or characters the platform drops). */
  title: 'The title has nothing in it that YouTube can show, so nothing was sent. Write another title, then approve it again.',
  /**
   * Review: a title over the platform's 100 characters was cut to fit as it was sent, without a word, so what went out
   * was not the title that was approved. It is refused like a description that is too long. An episode's titles are
   * made again when its package is sent back (the packaging cuts the titles it offers to fit; a title the episode
   * opens on is the owner's own, so no fit is promised).
   */
  titleTooLong: 'The title is longer than the hundred characters YouTube allows, so nothing was sent. Choose a shorter title or make the package again, then approve it again.',
  episodeTitleTooLong: 'The title is longer than the hundred characters YouTube allows, so nothing was sent. Send the title and thumbnail back with “Not this one”: they are made again.',
  description: 'The description is longer than YouTube allows, so nothing was sent. Make the package again, then approve it again.',
  episodeDescription: 'The description is longer than YouTube allows, so nothing was sent. Send the title and thumbnail back with “Not this one”: they are made again, with a description that fits.',
} as const;

/**
 * Why a video's text cannot go out as it is, in the owner's words, or null when it can (KI-930, review). Asked at Gate 2's
 * approval, before the video is fetched, and once more by upload() itself before its first request.
 */
export function uploadTextProblem(v: { title: string; description: string }, episode = false): string | null {
  if (!ytTitle(v.title)) return UPLOAD_TEXT_REFUSED.title;
  if (ytLine(v.title).length > YT_TITLE_MAX) return episode ? UPLOAD_TEXT_REFUSED.episodeTitleTooLong : UPLOAD_TEXT_REFUSED.titleTooLong;
  if (Buffer.byteLength(ytText(v.description), 'utf8') > YT_DESCRIPTION_LIMIT_BYTES) return episode ? UPLOAD_TEXT_REFUSED.episodeDescription : UPLOAD_TEXT_REFUSED.description;
  return null;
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
 * An upload: a local file streamed from disk (`file`: every video the Publisher sends, a film's as an episode's since
 * KI-922, too big to hold in memory), or a body held in memory (`bytes`: no video is sent that way any more).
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

  /** One request and its whole answer. No answer at all is the platform out of reach (KI-990), never this server's fault. */
  private async ask(url: string, init: RequestInit): Promise<{ res: Response; text: string }> {
    try {
      const res = await this.f(url, init);
      return { res, text: await res.text() };
    } catch (err) {
      throw unreachable(err);
    }
  }

  private async token(body: Record<string, string>, signal?: AbortSignal): Promise<{ access_token: string; refresh_token?: string; scope?: string }> {
    const { res, text } = await this.ask(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, ...body }).toString(), ...(signal ? { signal } : {}) });
    if (!res.ok) throw classify(res.status, text);
    return JSON.parse(text) as { access_token: string; refresh_token?: string; scope?: string };
  }

  async exchangeCode(code: string, redirectUri: string): Promise<{ accessToken: string; refreshToken: string; scope: string }> {
    const t = await this.token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
    if (!t.refresh_token) throw new PublishError('AUTH', 'no refresh token came back: remove the app from the account\'s third-party access and connect again');
    return { accessToken: t.access_token, refreshToken: t.refresh_token, scope: t.scope ?? YOUTUBE_SCOPES.join(' ') };
  }

  async accessToken(refreshToken: string, signal?: AbortSignal): Promise<string> {
    return (await this.token({ grant_type: 'refresh_token', refresh_token: refreshToken }, signal)).access_token;
  }

  private async json<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
    const { res, text } = await this.ask(url, { ...init, headers: { authorization: `Bearer ${accessToken}`, ...(init.headers ?? {}) } });
    if (!res.ok) throw classify(res.status, text);
    return (text ? JSON.parse(text) : {}) as T;
  }

  /** The account the sign-in picked, and whether it may upload over 15 minutes (phone-verified: also custom thumbnails). */
  async myChannel(accessToken: string, signal?: AbortSignal): Promise<{ id: string; title: string; longUploads: string | null }> {
    const r = await this.json<{ items?: { id: string; snippet?: { title?: string }; status?: { longUploadsStatus?: string } }[] }>(`${API}/channels?part=snippet,status&mine=true`, accessToken, signal ? { signal } : {});
    const c = r.items?.[0];
    if (!c) throw new PublishError('REJECTED', 'the signed-in account has no channel');
    return { id: c.id, title: c.snippet?.title ?? c.id, longUploads: c.status?.longUploadsStatus ?? null };
  }

  /**
   * A resumable session, then the whole file in one PUT (a failure retries the whole upload later). A `file` is streamed
   * from disk in that PUT with its content-length; `bytes` are sent as they always were.
   *
   * Review: a PUT of `bytes` that ended with no video's id (or an error, or no answer at all) was still tried again,
   * which can leave a second video. It ends as a file's does: UNCONFIRMED. Nothing says how much of a body held in
   * memory went out, so every answer to it is read as if all of it did.
   *
   * KI-930 (review): a description or a title over the platform's limit, or a title with nothing in it, is refused
   * here, before the first request, and is not tried again by itself (the text is frozen at the approval: a second try
   * sends the same). Neither is ever cut: each goes out whole, as it was approved.
   *
   * KI-990: `stop` is how a stop of this server ends it (UploadStop). No session is opened, and no video begun, once the
   * server is stopping.
   */
  async upload(accessToken: string, v: UploadRequest, stop?: UploadStop): Promise<string> {
    const problem = uploadTextProblem(v);
    if (problem) throw new PublishError('REJECTED', problem);
    // Unset: the default profile's category, language and made-for-kids flag.
    const defaults = { ...HISTORY_ECONOMICS_PROFILE.publishing, language: HISTORY_ECONOMICS_PROFILE.identity.language };
    const status: Record<string, unknown> = { privacyStatus: v.publishAt ? 'private' : v.privacy, selfDeclaredMadeForKids: v.madeForKids ?? defaults.madeForKids, containsSyntheticMedia: true };
    if (v.publishAt) status.publishAt = v.publishAt.toISOString();
    const meta = {
      // KI-930: cleaned here too, whatever the approval froze. The description and the title are whole (checked above),
      // never cut.
      snippet: { title: ytTitle(v.title), description: ytText(v.description), tags: ytTags(v.tags), categoryId: v.categoryId ?? defaults.categoryId, defaultLanguage: v.language ?? defaults.language, defaultAudioLanguage: v.language ?? defaults.language },
      status,
    };
    stop?.signal.throwIfAborted();
    const { res: init, text: answer } = await this.ask(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(v.file ? v.file.size : v.bytes.byteLength) },
      body: JSON.stringify(meta),
      ...(stop ? { signal: stop.signal } : {}),
    });
    if (!init.ok) throw classify(init.status, answer);
    const location = init.headers.get('location');
    if (!location) throw new PublishError('TRANSIENT', 'the upload session came back without a location');
    stop?.signal.throwIfAborted();
    if (v.file) return this.streamedVideoId(accessToken, location, v.file, stop);
    const bytes = v.bytes;
    const put = () => this.f(location, { method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.byteLength) }, body: bytes as unknown as RequestInit["body"] });
    return this.videoIdOf(put, () => true);
  }

  /**
   * The streamed PUT's answer: the video's id. Once the whole file has been sent the platform may hold the video, so
   * any answer that carries no video id is UNCONFIRMED, never a failure to try again (a second upload would leave a
   * second video): an answer that is lost (the connection drops before or while it comes, or it never comes), that
   * cannot be read, that names no video, or that is an error of any status (a 500, 503 or 504 says nothing about what
   * the platform kept). Only a failure while the file is still being sent leaves no video, and is classified and
   * retried as before.
   *
   * KI-990: a stop of this server cuts the send off by the same rule (UploadStop). What went wrong while the file was
   * still being sent is told apart: the stop, this server's own disk (the error as it was), or the way to the platform.
   */
  private async streamedVideoId(accessToken: string, location: string, file: UploadFile, stop?: UploadStop): Promise<string> {
    const body = createReadStream(file.path);
    const sentAll = () => body.bytesRead >= file.size;
    let diskFault: Error | null = null;
    body.on('error', (err) => void (diskFault = err));
    const cut = new AbortController();
    let cutShort = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const onStop = () => {
      timers.push(
        setTimeout(() => {
          if (sentAll()) return;
          cutShort = true;
          cut.abort(new PublishError('STOPPED', STOPPED_WHILE_SENDING));
          body.destroy();
        }, stop!.sendMs),
        setTimeout(() => cut.abort(new Error('the server restarted before the answer came')), stop!.answerMs),
      );
    };
    stop?.signal.addEventListener('abort', onStop, { once: true });
    const notSent = (err: unknown) => (cutShort ? new PublishError('STOPPED', STOPPED_WHILE_SENDING) : (diskFault ?? unreachable(err)));
    try {
      return await this.videoIdOf(() => this.putStreamed(accessToken, location, file, body, cut.signal), sentAll, notSent);
    } finally {
      stop?.signal.removeEventListener('abort', onStop);
      for (const t of timers) clearTimeout(t);
      body.destroy();
    }
  }

  /**
   * The answer to a session's PUT, read as streamedVideoId says. `sentAll`: whether the whole video has gone out.
   * `notSent`: what an error is when it had not. An answer that says the video was taken, and is then lost, counts as
   * sent whatever `sentAll` says.
   */
  private async videoIdOf(send: () => Promise<Response>, sentAll: () => boolean, notSent: (err: unknown) => unknown = unreachable): Promise<string> {
    const unconfirmed = (what: string) => new PublishError('UNCONFIRMED', `the whole video was sent, and ${what}`);
    let put: Response | null = null;
    let text: string;
    try {
      put = await send();
      text = await put.text();
    } catch (err) {
      if (sentAll() || put?.ok) throw unconfirmed(`the platform's answer was lost (${reasonOf(err)})`);
      throw notSent(err);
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
  }

  /**
   * The session's one PUT with the file as a stream: the bytes are read from disk as they are sent, with the file's
   * content-length. Redirects are refused: to follow one, fetch would first copy the request, teeing the streamed body
   * into a buffer nobody reads, and the whole master would end up in memory. It carries the session's own sign-in
   * (KI-930): the platform's protocol asks for it on the PUT, and a session opened by one request is not a promise that
   * the next is taken without it.
   */
  private putStreamed(accessToken: string, location: string, file: UploadFile, body: ReadStream, signal: AbortSignal): Promise<Response> {
    const headers = { authorization: `Bearer ${accessToken}`, 'content-type': 'video/mp4', 'content-length': String(file.size) };
    const init = { method: 'PUT', headers, body, duplex: 'half', redirect: 'error', signal };
    return this.f(location, init as unknown as RequestInit);
  }

  /** The custom thumbnail, sent as the type it is stored as (KI-931: a PNG, or the JPEG a heavy one was made into). */
  async setThumbnail(accessToken: string, videoId: string, image: Uint8Array, mimeType: string = 'image/png', signal?: AbortSignal): Promise<void> {
    const { res, text } = await this.ask(`${UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`, { method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': mimeType }, body: image as unknown as RequestInit["body"], ...(signal ? { signal } : {}) });
    if (!res.ok) throw classify(res.status, text);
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
  // KI-919: only the full 16-byte tag is taken (a shorter one is far easier to forge, and Node would accept it).
  if (!iv || !tag || !body || tag.length !== 16) throw new Error('a sealed secret cannot be read');
  const d = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

/**
 * The key a sign-in's state is signed with: made from the token key, never the token key itself. One key for two jobs
 * (sealing the saved sign-in, signing a value that travels through the browser and Google) ties the two together for
 * no reason; a key of its own costs nothing. A state lives fifteen minutes, so only a sign-in under way at a deploy
 * has to be started again.
 */
const stateKey = (key: Buffer): Buffer => createHmac('sha256', key).update('docengine-oauth-state-v1').digest();

/** A signed, time-limited OAuth state (the channel being connected and the redirect it used). */
export function signState(key: Buffer, data: { channelId: string; redirectUri: string; at: number }): string {
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  const mac = createHmac('sha256', stateKey(key)).update(payload).digest('base64url');
  return `${payload}.${mac}`;
}

export function readState(key: Buffer, state: string, now = Date.now(), maxAgeMs = 15 * 60_000): { channelId: string; redirectUri: string; at: number } {
  const [payload, mac] = state.split('.');
  if (!payload || !mac) throw new PublishError('REJECTED', 'the sign-in came back without a valid state');
  const want = createHmac('sha256', stateKey(key)).update(payload).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new PublishError('REJECTED', 'the sign-in state does not match (start the connection again)');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { channelId: string; redirectUri: string; at: number };
  if (now - data.at > maxAgeMs) throw new PublishError('REJECTED', 'the sign-in took too long (start the connection again)');
  return data;
}
