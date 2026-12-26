import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { EPISODE_FINAL_WORDS, THUMBNAIL_FAILURE_WORDS, UPLOAD_FAILURE_WORDS, aboutIn, thumbnailFailureDetails, uploadFailureDetails, uploadWaitWords } from '@docengine/core';
import type { Database } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_FOR_A_COPY,
  CHECK_FOR_A_COPY_FILM,
  CONNECTION_CHECK_MIN_MS,
  CONNECTION_UNREADABLE,
  EPISODE_PUBLICATION_APPROVED,
  INTERRUPTED_AFTER_VIDEO,
  INTERRUPTED_BEFORE_SENDING,
  INTERRUPTED_TOO_OFTEN,
  PUBLICATION_UPLOAD_STEP,
  PUBLICATION_UPLOAD_WAIT,
  Publisher,
  SIGN_IN_UNREADABLE,
  SIGN_IN_WAIT_MAX_MS,
  STOPPED_BEFORE_SENDING,
  SignInUnreadableError,
  THUMBNAIL_SIGN_IN_UNREADABLE,
  THUMBNAIL_TRIED_AGAIN,
  UPLOAD_STALE_MS,
  nextThumbnailTry,
  nextUploadTry,
  thumbnailFailure,
  thumbnailNote,
  type ConnectionCheck,
  type UploadWait,
} from './publisher.ts';
import { THUMBNAIL_MAX_BYTES } from './thumbnails/fit.ts';
import {
  PublishError,
  READ_SCOPE,
  STATISTICS_SCOPE,
  STOPPED_WHILE_SENDING,
  UPLOAD_SCOPE,
  UPLOAD_TEXT_REFUSED,
  YOUTUBE_SCOPES,
  YouTubeClient,
  seal,
  signState,
} from './youtube.ts';

/**
 * The Publisher's upload loop against a database held in memory and a platform answered in-process (the integration
 * suite runs the same loop on a real database). Nothing here can reach the real platform: every request goes to
 * `Platform.fetch`, which throws on a URL it does not know.
 */

// The channel's publishing settings, without a database behind them.
vi.mock('@docengine/channel', async (original) => ({
  ...(await original<typeof import('@docengine/channel')>()),
  resolveChannelConfig: async () => ({ profile: { publishing: { categoryId: '27', madeForKids: false, defaultPrivacy: 'private' }, identity: { language: 'en' } } }),
}));

// Gate 2's own question of the project (archived, or its channel paused) needs a real database: every project here is open.
vi.mock('@docengine/pipeline', async (original) => ({
  ...(await original<typeof import('@docengine/pipeline')>()),
  assertProjectOpen: async () => undefined,
  assertChannelAllows: async () => undefined,
}));

// ── A database in memory ─────────────────────────────────────────────────────

type Row = Record<string, unknown>;
const same = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : (a ?? null) === (b ?? null));
const at = (row: unknown, path: string[]) => path.reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Row)[k] : undefined), row);

/** Whether a row answers a `where` of the few shapes the Publisher's loop asks with. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    // Relation filters of the loop's own questions: every channel here is active, and no project archived.
    if (k === 'channel' || k === 'project') return true;
    const v = row[k];
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) return same(v, cond);
    const c = cond as Row;
    if ('path' in c) return at(v, c.path as string[]) === c.equals;
    if ('in' in c) return (c.in as unknown[]).some((x) => same(v, x));
    if ('notIn' in c) return !(c.notIn as unknown[]).some((x) => same(v, x));
    if ('not' in c) return !same(v, c.not);
    if ('lt' in c) return v instanceof Date && v.getTime() < (c.lt as Date).getTime();
    if ('lte' in c) return v instanceof Date && v.getTime() <= (c.lte as Date).getTime();
    if ('gt' in c) return typeof v === 'number' && v > (c.gt as number);
    if ('contains' in c) return typeof v === 'string' && v.includes(c.contains as string);
    throw new Error(`The test database does not know the filter on "${k}": ${JSON.stringify(cond)}`);
  });
}

/** One table. Reads give copies (a row read is not changed by a later write, as with a real database). */
function table(rows: Row[], o: { fails?: (data: Row) => boolean } = {}) {
  const copy = (r: Row | undefined) => (r ? { ...r } : null);
  const found = (where: Row) => rows.filter((r) => matches(r, where));
  return {
    rows,
    findUnique: async (a: { where: Row }) => copy(found(a.where)[0]),
    findUniqueOrThrow: async (a: { where: Row }) => {
      const r = copy(found(a.where)[0]);
      if (!r) throw new Error('No record was found (test)');
      return r;
    },
    findFirst: async (a: { where: Row }) => copy(found(a.where)[0]),
    findMany: async (a: { where: Row }) => found(a.where).map((r) => ({ ...r })),
    updateMany: async (a: { where: Row; data: Row }) => {
      if (o.fails?.(a.data)) throw new Error('Connection terminated unexpectedly (test)');
      const hit = found(a.where);
      for (const r of hit) {
        for (const [k, v] of Object.entries(a.data)) r[k] = v && typeof v === 'object' && 'increment' in v ? (r[k] as number) + (v as { increment: number }).increment : v;
        // As the real column does: every write is a sign of life, unless the write names the time itself.
        if ('updatedAt' in r && !('updatedAt' in a.data)) r.updatedAt = new Date();
      }
      return { count: hit.length };
    },
    create: async (a: { data: Row }) => {
      const row = { id: randomUUID(), createdAt: new Date(), ...a.data };
      rows.push(row);
      return { ...row };
    },
    upsert: async (a: { where: Row; create: Row; update: Row }) => {
      const row = found(a.where)[0] ?? a.create;
      if (!rows.includes(row)) rows.push(row);
      return { ...Object.assign(row, a.update) };
    },
  };
}

const KEY = randomBytes(32);
const CHANNEL = 'channel-1';
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

// ── The platform, in-process ─────────────────────────────────────────────────

type Kind = 'token' | 'session' | 'put' | 'thumbnail' | 'channel';

class Platform {
  readonly requests: { kind: Kind; init: RequestInit & { duplex?: string } }[] = [];
  /** The size of every upload body that arrived whole. */
  readonly received: number[] = [];
  readonly thumbnails: { videoId: string; contentType: string; bytes: Uint8Array }[] = [];
  /** The next answers to a thumbnail request (default: taken). One that throws is the network failing. */
  thumbnailAnswers: (() => Response)[] = [];
  /** The next answers to the request that opens an upload session (default: opened). */
  sessionAnswers: (() => Response)[] = [];
  /** The next answers to a request for a token, and to the question which channel the sign-in is for. */
  tokenAnswers: (() => Response)[] = [];
  channelAnswers: (() => Response)[] = [];
  /** The next upload bodies are read whole, and then the connection drops before any answer. */
  loseAnswers = 0;
  /**
   * The next video stands still: after its first piece ('middle'), or once it is all read ('end'). It goes on only when
   * the request is cut off, as a real one is. "end" with `endsAfterMs` answers by itself after that long.
   */
  stall: { at: 'middle' | 'end'; endsAfterMs?: number } | null = null;
  onStall: (() => void) | null = null;
  onRequest: ((kind: Kind) => void | Promise<void>) | null = null;

  kinds() {
    return this.requests.map((r) => r.kind);
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const kind: Kind | null = url === 'https://oauth2.googleapis.com/token' ? 'token' : url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable') ? 'session' : url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set') ? 'thumbnail' : url === 'https://upload.test/session' ? 'put' : url.startsWith('https://www.googleapis.com/youtube/v3/channels?') ? 'channel' : null;
    if (!kind) throw new Error(`The test platform got an unexpected request: ${init?.method ?? 'GET'} ${url}`);
    // As a real request: one whose signal is aborted already is never made.
    const signal = init?.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const cutOff = () => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason as Error)));
    this.requests.push({ kind, init: (init ?? {}) as RequestInit & { duplex?: string } });
    await this.onRequest?.(kind);
    if (kind === 'token') return this.tokenAnswers.shift()?.() ?? Response.json({ access_token: 'access-token' });
    if (kind === 'channel') return this.channelAnswers.shift()?.() ?? Response.json({ items: [{ id: 'UC-test', snippet: { title: 'Say What? (test)' }, status: { longUploadsStatus: 'allowed' } }] });
    if (kind === 'session') return this.sessionAnswers.shift()?.() ?? new Response('', { status: 200, headers: { location: 'https://upload.test/session' } });
    if (kind === 'thumbnail') {
      this.thumbnails.push({ videoId: new URL(url).searchParams.get('videoId') ?? '', contentType: (init?.headers as Record<string, string>)['content-type'] ?? '', bytes: init?.body as unknown as Uint8Array });
      return this.thumbnailAnswers.shift()?.() ?? Response.json({});
    }
    let bytes = 0;
    const { stall } = this;
    this.stall = null;
    for await (const chunk of init?.body as unknown as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (stall?.at !== 'middle') continue;
      this.onStall?.();
      await cutOff();
    }
    this.received.push(bytes);
    if (stall) {
      this.onStall?.();
      await Promise.race([cutOff(), ...(stall.endsAfterMs === undefined ? [] : [new Promise((r) => setTimeout(r, stall.endsAfterMs))])]);
    }
    if (this.loseAnswers > 0) {
      this.loseAnswers--;
      throw new TypeError('fetch failed (test: the connection dropped)');
    }
    return Response.json({ id: `video-${this.received.length}` });
  };
}

// ── A studio: one publication ready for the loop ─────────────────────────────

interface Options {
  /** 'film': a film's publication; 'episode': an anthology episode's, with its Gate 2 record. */
  kind: 'film' | 'episode';
  thumbnail?: Uint8Array | null;
  /** The key the connection's refresh token was sealed with (default: the Publisher's own). */
  sealedWith?: Buffer;
  publicationFails?: (data: Row) => boolean;
  /** The Packager Gate 2 asks for a film's package (default: none: the loop never asks). */
  packager?: unknown;
  /** No publishing client on the server. */
  noClient?: boolean;
  /** The video's size (default: 200,000 bytes). */
  videoBytes?: number;
}

function studio(o: Options) {
  const video = randomBytes(o.videoBytes ?? 200_000);
  const thumbnail = o.thumbnail === undefined ? new Uint8Array(randomBytes(2_000)) : o.thumbnail;
  const files = new Map<string, Uint8Array>([['videos/the-video.mp4', video]]);
  if (thumbnail) files.set('images/thumb.png', thumbnail);
  const gets: string[] = [];
  const streamed: string[] = [];
  const hooks = { onFetch: null as ((signal: AbortSignal | undefined) => void | Promise<void>) | null, onDownloaded: null as (() => void | Promise<void>) | null };
  /** Where each video was downloaded to: gone once its upload has ended. */
  const paths: string[] = [];
  const storage = {
    info: { name: 'test', mock: true },
    get: async (key: string) => (gets.push(key), files.get(key)!),
    getToFile: async (key: string, path: string, opts?: { signal?: AbortSignal }) => {
      streamed.push(key);
      await hooks.onFetch?.(opts?.signal);
      await writeFile(path, files.get(key)!);
      paths.push(path);
      await hooks.onDownloaded?.();
      return { key, sizeBytes: files.get(key)!.byteLength };
    },
    putFile: async () => {
      throw new Error('Nothing is stored by an upload (test)');
    },
  };
  const projectId = randomUUID();
  const publicationId = randomUUID();
  const cutId = randomUUID();
  const packageId = randomUUID();
  const thumbnailAssetId = thumbnail ? randomUUID() : null;
  const episode = o.kind === 'episode';
  const publication: Row = {
    id: publicationId,
    projectId,
    channelId: CHANNEL,
    renderId: episode ? cutId : 'render-1',
    packageId,
    episodeCutId: episode ? cutId : null,
    status: 'SCHEDULED',
    attempts: 0,
    notBefore: new Date(Date.now() - 1_000),
    externalVideoId: null,
    url: null,
    title: 'The Tulip Crash That Never Happened',
    privacy: 'unlisted',
    publishAt: null,
    thumbnailSet: false,
    uploadedAt: null,
    error: null,
    updatedAt: new Date(),
    createdAt: new Date(),
  };
  const record = {
    publicationId,
    episodeCutId: cutId,
    packageId,
    title: publication.title,
    thumbnail: thumbnailAssetId ? { layout: 'subject-dominant', assetId: thumbnailAssetId, text: 'IT NEVER HAPPENED' } : null,
    description: 'What Gate 2 approved (test).',
    tags: ['history', 'tulips'],
    privacy: 'unlisted',
    publishAt: null,
    approvedBy: 'owner',
    master: { assetId: 'master-asset', sizeBytes: video.byteLength, checksumSha256: sha256(video) },
    account: { externalChannelId: 'UC-test', externalTitle: 'Say What? (test)' },
    checkedNoCopy: null,
  };
  const tables = {
    publication: table([publication], o.publicationFails ? { fails: o.publicationFails } : {}),
    project: table([{ id: projectId, kind: episode ? 'EPISODE_FRAME' : 'FILM', channelId: CHANNEL, title: 'The Tulip Crash' }]),
    episode: table(episode ? [{ id: 'episode-1', channelId: CHANNEL, status: 'APPROVED', frameProjectId: projectId, frame: { id: projectId, kind: 'EPISODE_FRAME', archivedAt: null, status: 'RENDERED' } }] : []),
    judgement: table([]),
    animationRender: table(episode ? [] : [{ id: 'render-1', projectId, asset: { storageKey: 'videos/the-video.mp4' } }]),
    videoPackage: table([{ id: packageId, episodeCutId: episode ? cutId : null, description: 'A film (test).', tags: ['history'], thumbnailAssetId, thumbnails: thumbnailAssetId ? [{ layout: 'subject-dominant', assetId: thumbnailAssetId, text: 'IT NEVER HAPPENED', paysOff: true }] : [] }]),
    mediaAsset: table(thumbnailAssetId ? [{ id: thumbnailAssetId, storageKey: 'images/thumb.png', mimeType: 'image/png' }] : []),
    channel: table([{ id: CHANNEL, slug: CHANNEL, name: 'Say What? (test)', status: 'ACTIVE' }]),
    channelConnection: table([{ channelId: CHANNEL, status: 'CONNECTED', lastError: null, externalChannelId: 'UC-test', externalTitle: 'Say What? (test)', refreshTokenEnc: seal(o.sealedWith ?? KEY, 'refresh-token') }]),
    episodeCut: table(
      episode
        ? [{ id: cutId, episodeId: 'episode-1', version: 1, status: 'APPROVED', assetId: 'master-asset', asset: { storageKey: 'videos/the-video.mp4', sizeBytes: BigInt(video.byteLength), checksumSha256: sha256(video) }, episode: { status: 'APPROVED', channelId: CHANNEL, frameProjectId: projectId, frame: { archivedAt: null } } }]
        : [],
    ),
    approval: table(episode ? [{ projectId, episodeCutId: cutId, gate: 'FINAL_VIDEO', decision: 'APPROVED' }] : []),
    projectEvent: table(episode ? [{ id: randomUUID(), projectId, type: EPISODE_PUBLICATION_APPROVED, message: 'Cut v1: Approved for publishing (test)', data: record }] : []),
  };
  const db = { ...tables, $transaction: async <T>(run: (tx: unknown) => Promise<T>) => run(tables) } as unknown as Database;
  const platform = new Platform();
  const start = () => new Publisher({
    db,
    providers: { storage: storage as unknown as ProviderSet['storage'] },
    packager: (o.packager ?? {}) as never,
    videoCapUsd: 15,
    key: KEY,
    youtube: o.noClient ? null : new YouTubeClient({ clientId: 'test-client', clientSecret: 'test-secret', fetch: platform.fetch }),
    uploadHeartbeatMs: 3_600_000,
    saveRetryMs: [1, 1, 1],
    stopGraceMs: { send: 20, answer: 200 },
  });
  let publisher = start();
  /** The server starts again: another process on the same database, storage and platform. */
  const restart = () => void (publisher = start());
  const row = () => tables.publication.rows[0]!;
  /** The loop looks once (as its timer does). */
  const tick = async () => {
    await publisher.tick();
    await publisher.settled();
  };
  /** The publication's wait is over. */
  const dueNow = () => void (row().notBefore = new Date(Date.now() - 1_000));
  /** The server stopped while the upload ran: UPLOADING at this attempt, last heard of over the bound ago. */
  const leftUploading = (attempts: number) => Object.assign(row(), { status: 'UPLOADING', attempts, notBefore: null, updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) });
  const steps = () => tables.projectEvent.rows.filter((e) => e.type === PUBLICATION_UPLOAD_STEP).map((e) => (e.data as { upload: { attempt: number; step: string } }).upload).map((u) => `${u.attempt}:${u.step}`);
  const step = (attempt: number, name: string) => tables.projectEvent.rows.push({ id: randomUUID(), projectId, type: PUBLICATION_UPLOAD_STEP, message: '(test)', data: { upload: { publication: publicationId, attempt, step: name } } });
  /** What goes out with the video: a film's package's description, an episode's as Gate 2's record froze it. */
  const describe = (description: string) => {
    tables.videoPackage.rows[0]!.description = description;
    if (episode) (tables.projectEvent.rows[0]!.data as Row).description = description;
  };
  /** What each wait was for, as the publication's events say. */
  const waits = () => tables.projectEvent.rows.filter((e) => e.type === PUBLICATION_UPLOAD_WAIT).map((e) => (e.data as { wait: { attempt: number; of: string; why: string } }).wait).map((w) => `${w.attempt}:${w.of}:${w.why}`);
  /** Minutes until the publication's next try, to the nearest one. */
  const waitMinutes = () => Math.round(((row().notBefore as Date).getTime() - Date.now()) / 60_000);
  return { tables, platform, get publisher() { return publisher; }, restart, waits, waitMinutes, row, tick, dueNow, leftUploading, steps, step, describe, video, thumbnail, gets, streamed, hooks, paths, publicationId, projectId, cutId, packageId };
}

const KINDS = ['film', 'episode'] as const;

// ── KI-922: a film's upload goes the way an episode's does ──────────────────

describe("a film's upload goes the way an episode's does (KI-922)", () => {
  it('streams the video from a temporary file in one PUT with the sign-in, and never reads it into memory', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      await s.tick();
      expect(s.row(), kind).toMatchObject({ status: 'PUBLISHED', attempts: 1, externalVideoId: 'video-1', url: 'https://www.youtube.com/watch?v=video-1', thumbnailSet: true, error: null });
      expect(s.platform.kinds()).toEqual(['token', 'token', 'session', 'put', 'token', 'thumbnail']);
      const put = s.platform.requests[3]!.init;
      expect(put).toMatchObject({ method: 'PUT', duplex: 'half', redirect: 'error', headers: { authorization: 'Bearer access-token', 'content-type': 'video/mp4', 'content-length': String(s.video.byteLength) } });
      expect(put.body).not.toBeInstanceOf(Uint8Array);
      expect(s.platform.received).toEqual([s.video.byteLength]);
      // The video went from storage to a file (gone now), the thumbnail alone was read whole.
      expect(s.streamed).toEqual(['videos/the-video.mp4']);
      expect(s.gets).toEqual(['images/thumb.png']);
      expect(s.paths).toHaveLength(1);
      expect(existsSync(s.paths[0]!)).toBe(false);
      // What goes with it: a film's from its publication and package, an episode's from Gate 2's record.
      const meta = JSON.parse(String(s.platform.requests[2]!.init.body)) as { snippet: Record<string, unknown>; status: Record<string, unknown> };
      expect(meta.snippet).toMatchObject({ title: 'The Tulip Crash That Never Happened', description: kind === 'film' ? 'A film (test).' : 'What Gate 2 approved (test).', tags: kind === 'film' ? ['history'] : ['history', 'tulips'], categoryId: '27', defaultLanguage: 'en' });
      expect(meta.status).toMatchObject({ privacyStatus: 'unlisted' });
      // A second look sends nothing.
      await s.tick();
      expect(s.platform.requests).toHaveLength(6);
    }
  });

  it('never sends a video again after the whole of it was sent and the answer was lost: FAILED, with the warning to look for a copy', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.platform.loseAnswers = 1;
      await s.tick();
      const failed = s.row();
      expect(failed, kind).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null, notBefore: null });
      expect(failed.error).toMatch(/^the whole video was sent, and the platform's answer was lost \(fetch failed \(test: the connection dropped\)\)\. The platform may already hold a copy of this video: look at the channel in YouTube Studio\./);
      expect(String(failed.error).endsWith(kind === 'film' ? CHECK_FOR_A_COPY_FILM : CHECK_FOR_A_COPY)).toBe(true);
      // Whatever time passes, the loop does not try again.
      s.dueNow();
      await s.tick();
      await s.tick();
      expect(s.platform.received).toHaveLength(1);
      expect(s.platform.kinds()).toEqual(['token', 'token', 'session', 'put']);
      expect(s.row().status).toBe('FAILED');
    }
    expect(CHECK_FOR_A_COPY_FILM).toBe('The platform may already hold a copy of this video: look at the channel in YouTube Studio. Once it holds no copy (or you removed it), approve the video again');
    // Review: an episode's ended on "(checkedNoCopy)", the name of a field of the request, which no owner types.
    expect(CHECK_FOR_A_COPY).toBe('The platform may already hold a copy of this video: look at the channel in YouTube Studio. Once it holds no copy (or you removed it), approve the episode again and confirm that the channel holds no copy of it');
  });

  it("writes a film's video id with the retried write, and one that is never saved ends FAILED with the id on it, never sent again", async () => {
    let failures = 2;
    const twice = studio({ kind: 'film', publicationFails: (data) => 'externalVideoId' in data && failures-- > 0 });
    await twice.tick();
    expect(twice.row()).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', attempts: 1 });
    expect(twice.platform.received).toHaveLength(1);

    let tries = 4;
    const never = studio({ kind: 'film', publicationFails: (data) => 'externalVideoId' in data && tries-- > 0 });
    await never.tick();
    expect(never.row()).toMatchObject({ status: 'FAILED', externalVideoId: 'video-1', notBefore: null });
    expect(never.row().error).toBe('The video was uploaded, and its id could not be saved (Connection terminated unexpectedly (test)): the platform holds it as video-1 (https://www.youtube.com/watch?v=video-1). Look at it in YouTube Studio: keep that video, or remove it and approve the video again');
    never.dueNow();
    await never.tick();
    expect(never.platform.received).toHaveLength(1);
  });

  it("releases a film's upload left UPLOADING by a restart: failed with the warning, never sent again by itself", async () => {
    const s = studio({ kind: 'film' });
    // Heard of within the bound: it may still be running.
    Object.assign(s.row(), { status: 'UPLOADING', attempts: 1, notBefore: null, updatedAt: new Date(Date.now() - UPLOAD_STALE_MS + 5 * 60_000) });
    await s.tick();
    expect(s.row().status).toBe('UPLOADING');
    // Silent for longer: failed for the owner (it stayed UPLOADING for ever before).
    s.leftUploading(1);
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'FAILED', notBefore: null, externalVideoId: null });
    expect(s.row().error).toBe(`The upload was interrupted: the server stopped or restarted while it ran, and nothing was heard from it for over 30 minutes. ${CHECK_FOR_A_COPY_FILM}`);
    await s.tick();
    expect(s.platform.requests).toEqual([]);
  });

  it('fails a publication at once, for a person, on a server with no publishing client', async () => {
    const s = studio({ kind: 'film' });
    const publisher = new Publisher({ db: { ...s.tables, $transaction: async () => undefined } as unknown as Database, providers: { storage: {} as never }, packager: {} as never, videoCapUsd: 15, key: KEY, youtube: null });
    await publisher.tick();
    await publisher.settled();
    expect(s.row()).toMatchObject({ status: 'FAILED', attempts: 1, error: 'Publishing is not set up on this server' });
    expect(s.streamed).toEqual([]);
  });
});

// ── KI-919: a sign-in that can no longer be read ────────────────────────────

describe('a stored sign-in that cannot be decrypted (KI-919)', () => {
  it('leaves the publication waiting, unclaimed, and the connection as it is; nothing is fetched or sent; it goes by itself once the sign-in can be read', async () => {
    for (const kind of KINDS) {
      // The server's key is not the one the sign-in was sealed with (a deploy with another TOKEN_ENCRYPTION_KEY).
      const s = studio({ kind, sealedWith: randomBytes(32) });
      await s.tick();
      expect(s.row(), kind).toMatchObject({ status: 'WAITING', attempts: 0, externalVideoId: null, error: SIGN_IN_UNREADABLE });
      const wait = (s.row().notBefore as Date).getTime() - Date.now();
      expect(wait).toBeGreaterThan(14 * 60_000);
      expect(wait).toBeLessThanOrEqual(15 * 60_000);
      // Not failed for the owner, and the connection is not marked: nothing needs a reconnect once the key is back.
      expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'CONNECTED', lastError: null });
      expect(s.platform.requests).toEqual([]);
      expect(s.streamed).toEqual([]);
      expect(s.steps()).toEqual([]);
      // While the wait lasts: every look says the same, and no try is counted (the upload keeps all of its tries).
      for (let look = 0; look < 6; look++) {
        s.dueNow();
        await s.tick();
      }
      expect(s.row(), kind).toMatchObject({ status: 'WAITING', attempts: 0, error: SIGN_IN_UNREADABLE });
      expect(s.platform.requests).toEqual([]);
      expect(s.streamed).toEqual([]);
      // The key is right again (here: the same sign-in, sealed with the server's key): the next look uploads it, once.
      s.tables.channelConnection.rows[0]!.refreshTokenEnc = seal(KEY, 'refresh-token');
      s.dueNow();
      await s.tick();
      expect(s.row(), kind).toMatchObject({ status: 'PUBLISHED', attempts: 1, externalVideoId: 'video-1', thumbnailSet: true, error: null });
      expect(s.platform.received).toHaveLength(1);
      expect(s.steps()).toEqual(['1:fetching', '1:sending']);
    }
    expect(SIGN_IN_UNREADABLE).toBe('The saved YouTube sign-in could not be read, so nothing was sent. The upload waits, and goes on by itself as soon as the sign-in can be read again. Connecting YouTube again on the channel page puts it right too. If the sign-in still cannot be read after about an hour, the upload stops and has to be approved again.');
    // The owner's view says it in its own words, as a wait (never as a failed upload).
    expect(uploadWaitWords({ error: SIGN_IN_UNREADABLE, videoOut: false, when: '' })).toMatchObject({ key: 'signIn', sentence: 'The saved YouTube sign-in could not be read: the upload waits' });
  });

  it('says the same of a sealed token whose tag was shortened', async () => {
    const s = studio({ kind: 'episode' });
    const [iv, tag, body] = String(s.tables.channelConnection.rows[0]!.refreshTokenEnc).split('.') as [string, string, string];
    s.tables.channelConnection.rows[0]!.refreshTokenEnc = [iv, Buffer.from(tag, 'base64').subarray(0, 4).toString('base64'), body].join('.');
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'WAITING', attempts: 0, error: SIGN_IN_UNREADABLE });
    expect(s.platform.requests).toEqual([]);
  });

  it('a publication another run changed since it was read is left to that run', async () => {
    const s = studio({ kind: 'film', sealedWith: randomBytes(32) });
    // Withdrawn (failed) between the loop's read and its look at the sign-in.
    const find = s.tables.channelConnection.findUnique;
    s.tables.channelConnection.findUnique = async (a) => {
      Object.assign(s.row(), { status: 'FAILED', notBefore: null, error: 'Withdrawn before it was uploaded: (test)' });
      return find(a);
    };
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'FAILED', attempts: 0, error: 'Withdrawn before it was uploaded: (test)' });
    expect(s.platform.requests).toEqual([]);
  });

  it('waits for about an hour, counted from the first look that could not read the sign-in, then fails for a person as before (review)', async () => {
    const MIN = 60_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const kind of KINDS) {
        const start = new Date('2026-12-01T10:00:00Z').getTime();
        vi.setSystemTime(start);
        const s = studio({ kind, sealedWith: randomBytes(32) });
        // Approved seven hours ago, and it waited six of them for the platform's quota: none of that is the sign-in's.
        Object.assign(s.row(), { status: 'WAITING', attempts: 1, error: 'the API quota for today (test)', createdAt: new Date(start - 7 * 60 * MIN), updatedAt: new Date(start - 6 * 60 * MIN) });
        await s.tick();
        expect(s.row(), kind).toMatchObject({ status: 'WAITING', attempts: 1, error: SIGN_IN_UNREADABLE, updatedAt: new Date(start), notBefore: new Date(start + 15 * MIN) });
        // A look every quarter of an hour: it still waits, no try is counted, the row keeps the time the wait began.
        for (const minutes of [15, 30, 45]) {
          vi.setSystemTime(start + minutes * MIN + 1_000);
          await s.tick();
          expect(s.row(), `${kind}, ${minutes} minutes in`).toMatchObject({ status: 'WAITING', attempts: 1, error: SIGN_IN_UNREADABLE, updatedAt: new Date(start) });
        }
        // The last wait ends with the hour, not a quarter of an hour after its look.
        expect(s.row().notBefore).toEqual(new Date(start + SIGN_IN_WAIT_MAX_MS));
        expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'CONNECTED', lastError: null });
        // The hour is over and the sign-in still cannot be read: failed for a person, the connection marked,
        // nothing sent.
        vi.setSystemTime(start + SIGN_IN_WAIT_MAX_MS + 1_000);
        await s.tick();
        expect(s.row(), kind).toMatchObject({ status: 'FAILED', attempts: 2, notBefore: null, externalVideoId: null, error: CONNECTION_UNREADABLE });
        expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'ERROR', lastError: CONNECTION_UNREADABLE });
        // Whatever time passes, the loop does not take it up again.
        s.dueNow();
        await s.tick();
        expect(s.row().status).toBe('FAILED');
        expect(s.platform.requests).toEqual([]);
        expect(s.streamed).toEqual([]);
        expect(s.steps()).toEqual([]);
      }
    } finally {
      vi.useRealTimers();
    }
    expect(SIGN_IN_WAIT_MAX_MS).toBe(60 * MIN);
    expect(CONNECTION_UNREADABLE).toBe('The saved YouTube sign-in can no longer be read, so nothing was sent. Connect YouTube again on the channel page, then approve the video again.');
    // The owner reads the failure as the sign-in's, with what to do.
    expect(uploadFailureDetails(CONNECTION_UNREADABLE)).toBe(`${UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === 'signIn')!.words} ${UPLOAD_FAILURE_WORDS.kept}`);
  });

  it('never fails for the clock a sign-in that can be read again: the look reads it first', async () => {
    const s = studio({ kind: 'film' });
    // In the wait since three hours ago (its channel was paused meanwhile, so nothing looked at it); the key is back.
    Object.assign(s.row(), { status: 'WAITING', error: SIGN_IN_UNREADABLE, updatedAt: new Date(Date.now() - 3 * SIGN_IN_WAIT_MAX_MS) });
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', attempts: 1, externalVideoId: 'video-1', error: null });
    expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'CONNECTED', lastError: null });
  });

  it('never turns back a row that another run failed, took or published since it was read: within the wait, and after it', async () => {
    for (const over of [false, true]) {
      for (const status of ['FAILED', 'UPLOADING', 'PUBLISHED']) {
        const s = studio({ kind: 'film', sealedWith: randomBytes(32) });
        if (over) Object.assign(s.row(), { status: 'WAITING', error: SIGN_IN_UNREADABLE, updatedAt: new Date(Date.now() - SIGN_IN_WAIT_MAX_MS - 60_000) });
        // Changed by another run between the loop's read and its look at the sign-in.
        const theirs = { status, attempts: 1, notBefore: null, error: status === 'FAILED' ? 'Withdrawn before it was uploaded: (test)' : null, updatedAt: new Date() };
        const find = s.tables.channelConnection.findUnique;
        s.tables.channelConnection.findUnique = async (a) => {
          Object.assign(s.row(), theirs);
          return find(a);
        };
        await s.tick();
        expect(s.row(), `${status}, wait over: ${over}`).toMatchObject(theirs);
        expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'CONNECTED', lastError: null });
        expect(s.platform.requests).toEqual([]);
        expect(s.streamed).toEqual([]);
      }
    }
  });

  it("writes the wait only on the row as it was read: another status, another try, another time or a video's id on it leaves it alone", async () => {
    // Each one alone, the rest of the row as it was read: a row failed or withdrawn, taken or published by another run
    // is never turned back to waiting, whatever else of it still looks the same.
    const changes: Row[] = [{ status: 'FAILED' }, { status: 'UPLOADING' }, { status: 'PUBLISHED' }, { attempts: 1 }, { notBefore: new Date(Date.now() + 3_600_000) }, { notBefore: null }, { externalVideoId: 'video-9' }];
    for (const change of changes) {
      const s = studio({ kind: 'film', sealedWith: randomBytes(32) });
      const read = { ...s.row() };
      // Changed since the loop read it.
      Object.assign(s.row(), change);
      const now = { ...s.row() };
      const waits = await (s.publisher as unknown as { waitsForSignIn(p: Row): Promise<boolean> }).waitsForSignIn(read);
      // This look does nothing more with it, and wrote nothing on it.
      expect(waits, JSON.stringify(change)).toBe(true);
      expect(s.row(), JSON.stringify(change)).toEqual(now);
    }
    // As it was read: the wait is written.
    const s = studio({ kind: 'film', sealedWith: randomBytes(32) });
    await (s.publisher as unknown as { waitsForSignIn(p: Row): Promise<boolean> }).waitsForSignIn({ ...s.row() });
    expect(s.row()).toMatchObject({ status: 'WAITING', attempts: 0, error: SIGN_IN_UNREADABLE });
  });

  it('still fails for a person what was failing for a person: no publishing client, or a channel that is not connected', async () => {
    const noClient = studio({ kind: 'film', sealedWith: randomBytes(32), noClient: true });
    await noClient.tick();
    expect(noClient.row()).toMatchObject({ status: 'FAILED', attempts: 1, error: 'Publishing is not set up on this server' });

    const disconnected = studio({ kind: 'episode', sealedWith: randomBytes(32) });
    disconnected.tables.channelConnection.rows[0]!.status = 'ERROR';
    await disconnected.tick();
    expect(disconnected.row()).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null });
    expect(disconnected.row().error).toMatch(/^the channel is not connected to its publishing account any more/);
    expect(disconnected.streamed).toEqual([]);
  });

  it('a sign-in that became unreadable after the claim is the sign-in’s failure, as before: nothing is fetched or sent', async () => {
    const s = studio({ kind: 'episode' });
    // Readable at the look before the claim; rewritten (sealed with another key) by the time the upload reads it.
    const find = s.tables.channelConnection.findUnique;
    let looks = 0;
    s.tables.channelConnection.findUnique = async (a) => {
      if (looks++ === 1) s.tables.channelConnection.rows[0]!.refreshTokenEnc = seal(randomBytes(32), 'refresh-token');
      return find(a);
    };
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'FAILED', attempts: 1, notBefore: null, externalVideoId: null, error: CONNECTION_UNREADABLE });
    expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'ERROR', lastError: CONNECTION_UNREADABLE });
    expect(s.platform.requests).toEqual([]);
    expect(s.streamed).toEqual([]);
  });

  it('a video that is already out is never held back or failed by it: its thumbnail is tried again, and set once the sign-in can be read (review)', async () => {
    const s = studio({ kind: 'episode' });
    s.platform.thumbnailAnswers = [() => new Response('backend error (test)', { status: 503 })];
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: 'video-1' });
    expect(s.platform.kinds()).toEqual(['token', 'token', 'session', 'put', 'token', 'thumbnail']);
    // The key is wrong at the thumbnail's next try (a deploy): it was published without its thumbnail at once.
    s.tables.channelConnection.rows[0]!.refreshTokenEnc = seal(randomBytes(32), 'refresh-token');
    s.dueNow();
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'WAITING', attempts: 2, externalVideoId: 'video-1', thumbnailSet: false, error: `${THUMBNAIL_TRIED_AGAIN} (${THUMBNAIL_SIGN_IN_UNREADABLE})` });
    const wait = (s.row().notBefore as Date).getTime() - Date.now();
    expect(wait).toBeGreaterThan(14 * 60_000);
    expect(wait).toBeLessThanOrEqual(15 * 60_000);
    // Not a failure of the connection for a person, and nothing was asked of the platform with a sign-in it could not
    // read.
    expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'CONNECTED', lastError: null });
    expect(s.platform.kinds().slice(6)).toEqual([]);
    expect(uploadWaitWords({ error: String(s.row().error), videoOut: true, when: '' }).key).toBe('thumbnail');
    // The key is back: the thumbnail is set, and the video went out once.
    s.tables.channelConnection.rows[0]!.refreshTokenEnc = seal(KEY, 'refresh-token');
    s.dueNow();
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', attempts: 3, externalVideoId: 'video-1', thumbnailSet: true, error: null });
    expect(s.platform.kinds().slice(6)).toEqual(['token', 'thumbnail']);
    expect(s.platform.received).toHaveLength(1);
  });

  it('gives that thumbnail up at the last of the tries, in words that are true of a video that is out (review)', async () => {
    const s = studio({ kind: 'film' });
    s.platform.thumbnailAnswers = [() => new Response('backend error (test)', { status: 503 })];
    await s.tick();
    s.tables.channelConnection.rows[0]!.refreshTokenEnc = seal(randomBytes(32), 'refresh-token');
    // The second and third tries wait again; the fourth is the last.
    for (const attempts of [2, 3]) {
      s.dueNow();
      await s.tick();
      expect(s.row(), `try ${attempts}`).toMatchObject({ status: 'WAITING', attempts, externalVideoId: 'video-1', thumbnailSet: false });
    }
    s.dueNow();
    await s.tick();
    const note = thumbnailNote(THUMBNAIL_SIGN_IN_UNREADABLE, true);
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', attempts: 4, externalVideoId: 'video-1', thumbnailSet: false, error: note });
    expect(note).toBe('the thumbnail could not be set, even after trying again (the saved YouTube sign-in could not be read)');
    // A published video cannot be approved again, something was sent, and keys and passwords are nothing the owner
    // acts on.
    expect(note).not.toMatch(/approve|nothing was sent|password|\bkey\b/i);
    expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'CONNECTED', lastError: null });
    expect(s.platform.received).toHaveLength(1);
    expect(s.platform.kinds().slice(6)).toEqual([]);
    // The owner reads it as the thumbnail's matter, with what to do.
    expect(thumbnailFailureDetails(note)).toBe(`${THUMBNAIL_FAILURE_WORDS.rules.find((r) => r.key === 'unreadable')!.words} ${UPLOAD_FAILURE_WORDS.kept}`);
  });
});

// ── KI-930: text the platform would refuse ──────────────────────────────────

describe('text the platform would refuse stops the upload before anything is fetched or sent (KI-930, review)', () => {
  const bytes = (x: string) => Buffer.byteLength(x, 'utf8');
  // 4,880 characters, 60 of them curly quotes and dashes of three bytes each: 5,000 bytes, the platform's limit exactly.
  const atTheLimit = `${'“Tulips” — a mania. '.repeat(20)}${'a'.repeat(4880 - 20 * 20)}`;

  it('fails for the owner, saying what to do, with no download, no request and no word of a copy; it is not tried again', async () => {
    expect(bytes(atTheLimit)).toBe(5000);
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.describe(`${atTheLimit}a`);
      await s.tick();
      const failed = s.row();
      expect(failed, kind).toMatchObject({ status: 'FAILED', attempts: 1, notBefore: null, externalVideoId: null, error: kind === 'film' ? UPLOAD_TEXT_REFUSED.description : UPLOAD_TEXT_REFUSED.episodeDescription });
      expect(s.platform.requests).toEqual([]);
      expect(s.streamed).toEqual([]);
      // Nothing says that it was sent, or that the channel may hold a copy: an episode is approved again without that question.
      expect(s.steps()).toEqual([]);
      expect(String(failed.error)).not.toMatch(/copy/i);
      s.dueNow();
      await s.tick();
      expect(s.row().attempts).toBe(1);
      expect(s.platform.requests).toEqual([]);
    }
    // In the owner's view of an episode: the same sentence, and where the text is kept.
    expect(uploadFailureDetails(UPLOAD_TEXT_REFUSED.episodeDescription)).toBe(`${UPLOAD_TEXT_REFUSED.episodeDescription} ${UPLOAD_FAILURE_WORDS.kept}`);
    expect(uploadFailureDetails(UPLOAD_TEXT_REFUSED.title)).toBe(`${UPLOAD_TEXT_REFUSED.title} ${UPLOAD_FAILURE_WORDS.kept}`);
  });

  it('sends a description of exactly 5,000 bytes whole, as it was approved', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.describe(atTheLimit);
      await s.tick();
      expect(s.row(), kind).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1' });
      const meta = JSON.parse(String(s.platform.requests[2]!.init.body)) as { snippet: { description: string } };
      expect(meta.snippet.description).toBe(atTheLimit);
    }
  });

  it("refuses a film's package that grew past the limit while its video was fetched, before any of it is sent", async () => {
    const s = studio({ kind: 'film' });
    s.hooks.onDownloaded = () => s.describe(`${atTheLimit}a`);
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null, error: UPLOAD_TEXT_REFUSED.description });
    expect(s.platform.kinds()).toEqual(['token']);
    // It was fetched, and never recorded as sending: nothing says a copy may exist.
    expect(s.steps()).toEqual(['1:fetching']);
    expect(existsSync(s.paths[0]!)).toBe(false);
  });

  it('refuses a title with nothing in it that the platform can show', async () => {
    const s = studio({ kind: 'film' });
    s.row().title = ' \u0000\u0007 ';
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'FAILED', attempts: 1, error: UPLOAD_TEXT_REFUSED.title });
    expect(s.platform.requests).toEqual([]);
    expect(s.streamed).toEqual([]);
  });

  it("Gate 2 refuses a film's approval with the same sentence, and makes no publication", async () => {
    const pkg = { id: 'package-2', chosenTitle: 'The Tulip Crash That Never Happened', defaultTitle: null, payOffCheck: null, thumbnails: [], thumbnailUrl: null, description: `${atTheLimit}a` };
    const s = studio({ kind: 'film', packager: { forRender: async () => pkg } });
    // The render Gate 2 finds (the whole film's), and no publication of it standing in the way.
    s.tables.animationRender.findFirst = async () => ({ id: 'render-1', assetId: 'asset-1', asset: { durationMs: 240_000 } });
    Object.assign(s.row(), { status: 'FAILED', notBefore: null, error: 'the platform refused it: 400 (test)' });
    const refused = await s.publisher.approve(s.projectId, {}, 'owner').then(
      () => null,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as Error).message).toBe('The description is longer than YouTube allows, so nothing was sent. Make the package again, then approve it again.');
    expect(s.tables.publication.rows).toHaveLength(1);
    // One that fits is approved as before.
    pkg.description = atTheLimit;
    const approved = await s.publisher.approve(s.projectId, {}, 'owner');
    await s.publisher.settled();
    expect(approved).toMatchObject({ projectId: s.projectId, renderId: 'render-1', title: 'The Tulip Crash That Never Happened', privacy: 'private', approvedBy: 'owner' });
    expect(s.tables.publication.rows).toHaveLength(2);
    expect(s.tables.publication.rows[1]).toMatchObject({ packageId: 'package-2', renderId: 'render-1' });
  });

  it('never cuts a title that is too long: Gate 2 refuses it, and an upload approved before that is refused before anything is fetched (review)', async () => {
    // A film whose package offers no title: the project's own is used, and it is longer than the platform takes.
    const long = `${'The Tulip Crash That Never Happened, '.repeat(3)}and what it cost`;
    expect(long.length).toBeGreaterThan(100);
    const pkg = { id: 'package-2', chosenTitle: null, defaultTitle: null as string | null, payOffCheck: null, thumbnails: [], thumbnailUrl: null, description: 'A film (test).' };
    const s = studio({ kind: 'film', packager: { forRender: async () => pkg } });
    s.tables.project.rows[0]!.title = long;
    s.tables.animationRender.findFirst = async () => ({ id: 'render-1', assetId: 'asset-1', asset: { durationMs: 240_000 } });
    Object.assign(s.row(), { status: 'FAILED', notBefore: null, error: 'the platform refused it: 400 (test)' });
    const refused = await s.publisher.approve(s.projectId, {}, 'owner').then(
      () => null,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as Error).message).toBe('The title is longer than the hundred characters YouTube allows, so nothing was sent. Choose a shorter title or make the package again, then approve it again.');
    expect(s.tables.publication.rows).toHaveLength(1);
    expect(s.platform.requests).toEqual([]);
    // With a title that fits it is approved as before.
    pkg.defaultTitle = 'The Tulip Crash That Never Happened';
    expect(await s.publisher.approve(s.projectId, {}, 'owner')).toMatchObject({ title: 'The Tulip Crash That Never Happened' });
    await s.publisher.settled();

    // Approved before titles were looked at: the upload stops for the owner, and the title is not cut to fit.
    for (const kind of KINDS) {
      const old = studio({ kind });
      old.row().title = long;
      if (kind === 'episode') (old.tables.projectEvent.rows[0]!.data as Row).title = long;
      await old.tick();
      expect(old.row(), kind).toMatchObject({ status: 'FAILED', attempts: 1, notBefore: null, externalVideoId: null, error: kind === 'film' ? UPLOAD_TEXT_REFUSED.titleTooLong : UPLOAD_TEXT_REFUSED.episodeTitleTooLong });
      expect(old.platform.requests).toEqual([]);
      expect(old.streamed).toEqual([]);
      expect(old.steps()).toEqual([]);
      old.dueNow();
      await old.tick();
      expect(old.row().attempts).toBe(1);
    }
    // In the owner's view of an episode: what to do, and where the text is kept.
    expect(uploadFailureDetails(UPLOAD_TEXT_REFUSED.episodeTitleTooLong)).toBe(`${UPLOAD_TEXT_REFUSED.episodeTitleTooLong} ${UPLOAD_FAILURE_WORDS.kept}`);
  });

  it("Gate 2 refuses an episode's approval with what to do, before any decision, record or publication is written", async () => {
    const s = studio({ kind: 'episode' });
    // The cut approved once, its upload failed with nothing sent: the owner approves it again.
    Object.assign(s.row(), { status: 'FAILED', notBefore: null, error: 'the platform refused it: 400 (test)' });
    Object.assign(s.tables.episodeCut.rows[0]!, { finalJudgementId: 'judgement-1', durationMs: 18 * 60_000 });
    s.tables.channelConnection.rows[0]!.longUploads = 'allowed';
    Object.assign(s.tables.videoPackage.rows[0]!, { titles: ['The Tulip Crash That Never Happened'], chosenTitle: null });
    s.describe(`${atTheLimit}a`);
    const before = { publications: s.tables.publication.rows.length, approvals: s.tables.approval.rows.length, events: s.tables.projectEvent.rows.length };
    const refused = await s.publisher.approveEpisode('episode-1', { decision: 'APPROVE', cutId: s.cutId }, 'owner').then(
      () => null,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as Error).message).toBe('The description is longer than YouTube allows, so nothing was sent. Send the title and thumbnail back with “Not this one”: they are made again, with a description that fits.');
    expect({ publications: s.tables.publication.rows.length, approvals: s.tables.approval.rows.length, events: s.tables.projectEvent.rows.length }).toEqual(before);
    expect(s.row().status).toBe('FAILED');
  });
});

// ── The waits, and the words said of them ───────────────────────────────────

describe('a publication that waits says what it waits for, and until when (review)', () => {
  const limit = () => new Response(JSON.stringify({ error: { errors: [{ reason: 'uploadLimitExceeded' }] } }), { status: 403 });
  const quota = () => new Response(JSON.stringify({ error: { errors: [{ reason: 'quotaExceeded' }] } }), { status: 403 });
  const busy = () => new Response('backend error (test)', { status: 503 });
  const MIN = 60_000;

  it("waits two hours for the account's upload limit, six for the quota and a quarter of an hour for a busy platform, and says so", async () => {
    const cases: [string, () => Response, number, string, string][] = [
      ['limit', limit, 120 * MIN, 'limit', 'YouTube asked us to wait: the upload is tried again by itself in about 2 hours'],
      ['quota', quota, 360 * MIN, 'limit', 'YouTube asked us to wait: the upload is tried again by itself in about 6 hours'],
      ['busy', busy, 15 * MIN, 'other', 'The upload did not go through yet: it is tried again by itself in about 15 minutes'],
    ];
    for (const [what, answer, waitMs, key, sentence] of cases) {
      const s = studio({ kind: 'episode' });
      s.platform.sessionAnswers = [answer];
      const before = Date.now();
      await s.tick();
      const row = s.row();
      expect(row, what).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: null });
      const due = (row.notBefore as Date).getTime();
      expect(due, what).toBeGreaterThanOrEqual(before + waitMs);
      expect(due, what).toBeLessThanOrEqual(Date.now() + waitMs);
      // The owner's view, from the row as the Publisher left it: never "shortly", never the platform's text.
      const said = uploadWaitWords({ error: row.error as string, videoOut: false, when: aboutIn(row.notBefore as Date, new Date(before)) });
      expect(said, what).toMatchObject({ key, sentence });
      expect(`${said.sentence} ${said.details}`).not.toMatch(/shortly|\d{3}|[{}"]/);
      // Nothing goes out before the wait is over; then it is sent once.
      await s.tick();
      expect(s.platform.received).toEqual([]);
      s.dueNow();
      await s.tick();
      expect(s.row(), what).toMatchObject({ status: 'PUBLISHED', attempts: 2 });
      expect(s.platform.received).toHaveLength(1);
    }
  });

  it("says a thumbnail's next try from its own wait, and the other waits of a video that is out as what they are", async () => {
    for (const [answer, when] of [[quota, ' in about 6 hours'], [limit, ' in about 2 hours'], [busy, ' in about 15 minutes']] as const) {
      const s = studio({ kind: 'episode' });
      s.platform.thumbnailAnswers = [answer];
      const before = new Date();
      await s.tick();
      const row = s.row();
      expect(row).toMatchObject({ status: 'WAITING', externalVideoId: 'video-1' });
      expect(String(row.error).startsWith(`${THUMBNAIL_TRIED_AGAIN} (`)).toBe(true);
      expect(aboutIn(row.notBefore as Date, before)).toBe(when);
      expect(uploadWaitWords({ error: row.error as string, videoOut: true, when })).toEqual({
        key: 'thumbnail',
        sentence: 'The video is on YouTube: its thumbnail is still being set',
        details: `The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself${when}, and the video is not sent again.`,
      });
    }
    expect(THUMBNAIL_TRIED_AGAIN).toBe('The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself later, and the video is not sent again.');
    // An upload interrupted after the platform stored the video waits for no thumbnail (its package may have none).
    expect(uploadWaitWords({ error: INTERRUPTED_AFTER_VIDEO, videoOut: true, when: '' })).toMatchObject({ key: 'out', sentence: 'The video is on YouTube: the last steps of its upload are being finished' });
    // One whose fetch a restart interrupted was not asked to wait by anyone.
    expect(uploadWaitWords({ error: INTERRUPTED_BEFORE_SENDING, videoOut: false, when: '' })).toMatchObject({ key: 'interrupted', sentence: 'The upload was interrupted and starts again by itself' });
    // The page's own headline for any wait is true of them all.
    expect(EPISODE_FINAL_WORDS.publication.WAITING).toBe('Publishing to YouTube is not finished yet: it is tried again by itself');
  });
});

// ── KI-931: the thumbnail ───────────────────────────────────────────────────

describe('a thumbnail that could not be set (KI-931)', () => {
  const busy = () => new Response('backend error (test)', { status: 503 });
  const forbidden = () => new Response(JSON.stringify({ error: { errors: [{ reason: 'forbidden' }], message: 'The authenticated user does not have permission to upload and set custom video thumbnails (test)' } }), { status: 403 });

  it('tells a passing failure from a refusal', () => {
    expect(thumbnailFailure(new PublishError('TRANSIENT', 'the platform answered 503 (busy)'))).toMatchObject({ retry: true, waitMs: 15 * 60_000, why: 'the platform answered 503 (busy)' });
    expect(thumbnailFailure(new PublishError('QUOTA', 'the API quota for today'))).toMatchObject({ retry: true, waitMs: 6 * 3_600_000 });
    expect(thumbnailFailure(new PublishError('LIMIT', "the account's upload limit for now"))).toMatchObject({ retry: true, waitMs: 2 * 3_600_000 });
    expect(thumbnailFailure(new TypeError('fetch failed'))).toMatchObject({ retry: true, waitMs: 15 * 60_000, why: 'fetch failed' });
    expect(thumbnailFailure(new PublishError('REJECTED', 'the platform refused it: 403 forbidden'))).toMatchObject({ retry: false, why: 'the platform refused it: 403 forbidden' });
    expect(thumbnailFailure(new PublishError('AUTH', 'the sign-in no longer works'))).toMatchObject({ retry: false });
    // Review: a stored sign-in that could not be read is tried again (the key may be back by then), with the
    // thumbnail's own reason; a sign-in the account refuses is still given up at once, whatever its words.
    expect(thumbnailFailure(new SignInUnreadableError())).toEqual({ retry: true, waitMs: 15 * 60_000, why: THUMBNAIL_SIGN_IN_UNREADABLE });
    expect(new SignInUnreadableError()).toMatchObject({ kind: 'AUTH', message: CONNECTION_UNREADABLE });
    expect(thumbnailFailure(new PublishError('AUTH', CONNECTION_UNREADABLE))).toMatchObject({ retry: false });
  });

  it('leaves the publication for a later run after a passing failure, and that run sets the thumbnail only: no video is ever sent again', async () => {
    for (const kind of KINDS) {
      for (const failing of [busy, () => { throw new TypeError('fetch failed (test)'); }]) {
        const s = studio({ kind });
        s.platform.thumbnailAnswers = [failing];
        await s.tick();
        // The video is out and its id is saved; the publication waits for the thumbnail's next try.
        const waiting = s.row();
        expect(waiting, kind).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: 'video-1', url: 'https://www.youtube.com/watch?v=video-1', thumbnailSet: false, uploadedAt: null });
        expect(String(waiting.error).startsWith(`${THUMBNAIL_TRIED_AGAIN} (`)).toBe(true);
        expect((waiting.notBefore as Date).getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
        expect(s.platform.kinds()).toEqual(['token', 'token', 'session', 'put', 'token', 'thumbnail']);
        // Not due yet: nothing happens.
        await s.tick();
        expect(s.platform.requests).toHaveLength(6);
        // Due: the run asks for a token and sets the thumbnail. No session, no PUT, no download.
        s.dueNow();
        await s.tick();
        expect(s.platform.kinds().slice(6)).toEqual(['token', 'thumbnail']);
        expect(s.platform.received).toHaveLength(1);
        expect(s.streamed).toHaveLength(1);
        expect(s.platform.thumbnails.map((t) => t.videoId)).toEqual(['video-1', 'video-1']);
        expect(s.row()).toMatchObject({ status: 'PUBLISHED', attempts: 2, externalVideoId: 'video-1', thumbnailSet: true, error: null });
        expect(s.row().uploadedAt).toBeInstanceOf(Date);
      }
    }
  });

  it('gives up after the last try, published without the thumbnail and with the reason; no run ever sent the video twice', async () => {
    const s = studio({ kind: 'episode' });
    s.platform.thumbnailAnswers = [busy, busy, busy, busy, busy];
    for (let attempt = 1; attempt <= 4; attempt++) {
      s.dueNow();
      await s.tick();
      expect(s.row().attempts).toBe(attempt);
      expect(s.row().status, String(attempt)).toBe(attempt < 4 ? 'WAITING' : 'PUBLISHED');
    }
    // Three earlier runs tried it: "even after trying again" is what happened.
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', thumbnailSet: false, externalVideoId: 'video-1', error: 'the thumbnail could not be set, even after trying again (the platform answered 503 (backend error (test)))' });
    expect(thumbnailFailureDetails(String(s.row().error))).toBe(`The thumbnail could not be sent to YouTube, even after trying again. Set it in YouTube Studio. ${UPLOAD_FAILURE_WORDS.kept}`);
    expect(s.platform.kinds().filter((k) => k === 'session' || k === 'put')).toEqual(['session', 'put']);
    expect(s.platform.received).toHaveLength(1);
    expect(s.platform.thumbnails).toHaveLength(4);
  });

  it('gives a thumbnail four tries of its own, however many its video took (KI-990)', async () => {
    // Three tries ended with the platform too busy to open a session; the fourth sent the video, and the thumbnail
    // failed: it was given up there, at its first try.
    const s = studio({ kind: 'episode' });
    s.platform.sessionAnswers = [busy, busy, busy];
    s.platform.thumbnailAnswers = [busy, busy, busy, busy];
    for (let attempt = 1; attempt <= 7; attempt++) {
      s.dueNow();
      await s.tick();
      expect(s.row(), String(attempt)).toMatchObject({ attempts: attempt, status: attempt < 7 ? 'WAITING' : 'PUBLISHED' });
    }
    expect(s.platform.thumbnails).toHaveLength(4);
    expect(s.row()).toMatchObject({ thumbnailSet: false, externalVideoId: 'video-1', error: 'the thumbnail could not be set, even after trying again (the platform answered 503 (backend error (test)))' });
    expect(s.platform.received).toHaveLength(1);
    // A refusal at the first try says nothing of trying again.
    expect(thumbnailNote('the platform refused it: 403 forbidden', false)).toBe('the thumbnail could not be set (the platform refused it: 403 forbidden)');
    expect(thumbnailFailureDetails('the thumbnail could not be set (the platform answered 503 (busy))')).toBe(`The thumbnail could not be sent to YouTube. Set it in YouTube Studio. ${UPLOAD_FAILURE_WORDS.kept}`);
  });

  it('records the real reason of a refusal, and publishes without the thumbnail at once', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.platform.thumbnailAnswers = [forbidden];
      await s.tick();
      const done = s.row();
      expect(done, kind).toMatchObject({ status: 'PUBLISHED', attempts: 1, externalVideoId: 'video-1', thumbnailSet: false });
      expect(done.error).toMatch(/^the thumbnail could not be set \(the platform refused it: 403 .*does not have permission to upload and set custom video thumbnails \(test\)/);
      expect(done.error).not.toMatch(/phone-verified/);
      s.dueNow();
      await s.tick();
      expect(s.platform.requests).toHaveLength(6);
    }
  });

  it('whatever is wrong with the account on the later run is the thumbnail’s failure: the video that is out is never called a failed upload', async () => {
    const s = studio({ kind: 'episode' });
    s.platform.thumbnailAnswers = [busy];
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'WAITING', externalVideoId: 'video-1' });
    // The channel was disconnected meanwhile.
    s.tables.channelConnection.rows[0]!.status = 'ERROR';
    s.dueNow();
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', thumbnailSet: false });
    // An earlier run had tried it, and this one could not: the note says so, and the owner reads the sign-in's words.
    expect(s.row().error).toMatch(/^the thumbnail could not be set, even after trying again \(the channel is not connected to its publishing account any more/);
    expect(thumbnailFailureDetails(String(s.row().error))).toBe(`${THUMBNAIL_FAILURE_WORDS.rules.find((r) => r.key === 'signIn')!.words} ${UPLOAD_FAILURE_WORDS.kept}`);
    expect(s.platform.received).toHaveLength(1);
    expect(s.platform.kinds().slice(6)).toEqual([]);
  });

  it('sends a stored thumbnail over the limit as a JPEG under it, and a light one as it is', async () => {
    const width = 1280;
    const height = 720;
    const noise = randomBytes(width * height * 4);
    const heavy = new Uint8Array(await sharp(noise, { raw: { width, height, channels: 4 } }).png().toBuffer());
    expect(heavy.byteLength).toBeGreaterThan(3_000_000);
    const s = studio({ kind: 'episode', thumbnail: heavy });
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', thumbnailSet: true });
    const [sent] = s.platform.thumbnails;
    expect(sent!.contentType).toBe('image/jpeg');
    expect(sent!.bytes.byteLength).toBeLessThanOrEqual(THUMBNAIL_MAX_BYTES);
    expect((await sharp(sent!.bytes).metadata()).format).toBe('jpeg');

    const light = studio({ kind: 'film' });
    await light.tick();
    expect(light.platform.thumbnails[0]).toMatchObject({ contentType: 'image/png', bytes: light.thumbnail });
  });

  it('publishes a video whose package has no thumbnail without asking for one', async () => {
    const s = studio({ kind: 'film', thumbnail: null });
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', thumbnailSet: false, error: null });
    expect(s.platform.kinds()).toEqual(['token', 'token', 'session', 'put']);
  });
});

// ── KI-110: a restart while the video was only being fetched ────────────────

describe('an upload interrupted before anything was sent (KI-110)', () => {
  it('records that it fetches before the download, and that it sends before the first request that can carry the video', async () => {
    const s = studio({ kind: 'episode' });
    const seen: string[] = [];
    s.hooks.onDownloaded = () => void seen.push(`downloaded after ${s.steps().join(',')}`);
    s.platform.onRequest = (kind) => void seen.push(`${kind} after ${s.steps().join(',')}`);
    await s.tick();
    expect(seen).toEqual(['token after 1:fetching', 'downloaded after 1:fetching', 'token after 1:fetching', 'session after 1:fetching,1:sending', 'put after 1:fetching,1:sending', 'token after 1:fetching,1:sending', 'thumbnail after 1:fetching,1:sending']);
    // The records name the publication under `upload`, never at the top level (where Gate 2's record names its own).
    const records = s.tables.projectEvent.rows.filter((e) => e.type === PUBLICATION_UPLOAD_STEP);
    expect(records.map((e) => e.data)).toEqual([{ upload: { publication: s.publicationId, attempt: 1, step: 'fetching' } }, { upload: { publication: s.publicationId, attempt: 1, step: 'sending' } }]);
    expect(records.map((e) => e.message)).toEqual(['The upload to YouTube started: the sign-in is checked and the video fetched from storage (try 1).', 'The video is being sent to YouTube (try 1).']);
  });

  it('starts again by itself when the restart came while the video was only being fetched, and sends it once', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.step(1, 'fetching');
      s.leftUploading(1);
      await s.tick();
      // Released to waiting (never "may already hold a copy"), taken up in the same look, and uploaded once.
      expect(s.row(), kind).toMatchObject({ status: 'PUBLISHED', attempts: 2, externalVideoId: 'video-1' });
      expect(s.platform.received).toHaveLength(1);
      expect(s.steps()).toEqual(['1:fetching', '2:fetching', '2:sending']);
    }
    // The release itself, seen before the loop takes the publication up again (its channel is looked at as paused).
    const s = studio({ kind: 'episode' });
    s.step(1, 'fetching');
    s.leftUploading(1);
    const due = s.tables.publication.findFirst;
    s.tables.publication.findFirst = async () => null;
    await s.tick();
    s.tables.publication.findFirst = due;
    expect(s.row()).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: null, error: INTERRUPTED_BEFORE_SENDING });
    expect((s.row().notBefore as Date).getTime()).toBeLessThanOrEqual(Date.now());
    expect(String(s.row().error)).not.toContain('may already hold a copy');
    expect(s.platform.requests).toEqual([]);
  });

  it('leaves alone an upload that gave a sign of life between the look for interrupted ones and their release (review)', async () => {
    for (const videoOut of [false, true]) {
      const s = studio({ kind: 'episode' });
      s.step(1, 'fetching');
      s.leftUploading(1);
      if (videoOut) s.row().externalVideoId = 'video-7';
      // Read as silent for too long, with a record that says it only fetched. Before the release is written the upload
      // shows it is alive: it starts to send (the row's time is written, then the record), as markSending does.
      const heard = new Date();
      const alive = () => void ((s.row().updatedAt = heard), s.step(1, 'sending'));
      const events = s.tables.projectEvent.findMany;
      s.tables.projectEvent.findMany = async (a) => {
        const found = await events(a);
        alive();
        return found;
      };
      const stale = s.tables.publication.findMany;
      s.tables.publication.findMany = async (a) => {
        const found = await stale(a);
        if (videoOut) alive();
        return found;
      };
      await s.tick();
      // Still that upload's claim: not released to start again (it would be sent twice), not failed, nothing sent here.
      expect(s.row(), `video out: ${videoOut}`).toMatchObject({ status: 'UPLOADING', attempts: 1, notBefore: null, error: null, updatedAt: heard });
      expect(s.platform.requests).toEqual([]);
      expect(s.streamed).toEqual([]);
    }
  });

  it('keeps failing, with the warning, an interrupted upload that had started to send, and one that says nothing of how far it got', async () => {
    const cases: [string, (s: ReturnType<typeof studio>) => void][] = [
      ['it recorded that it started to send', (s) => (s.step(1, 'fetching'), s.step(1, 'sending'))],
      ['no record at all (an upload of before these records)', () => undefined],
      ['only a record of sending', (s) => s.step(1, 'sending')],
      ['its fetching is on record for another attempt only', (s) => s.step(0, 'fetching')],
      ['a later attempt is on record as sending', (s) => (s.step(1, 'fetching'), s.step(2, 'sending'))],
      ['a record that cannot be read', (s) => (s.step(1, 'fetching'), s.step(1, 'somewhere'))],
    ];
    for (const kind of KINDS) {
      for (const [what, arrange] of cases) {
        const s = studio({ kind });
        arrange(s);
        s.leftUploading(1);
        await s.tick();
        expect(s.row(), `${kind}: ${what}`).toMatchObject({ status: 'FAILED', attempts: 1, notBefore: null, externalVideoId: null });
        expect(String(s.row().error), what).toBe(`The upload was interrupted: the server stopped or restarted while it ran, and nothing was heard from it for over 30 minutes. ${kind === 'film' ? CHECK_FOR_A_COPY_FILM : CHECK_FOR_A_COPY}`);
        await s.tick();
        expect(s.platform.requests, what).toEqual([]);
      }
    }
  });

  it('an earlier attempt that started to send and was answered does not count against a later one that only fetched', async () => {
    // Attempt 1 reached the platform and was told to wait (its quota); attempt 2 was interrupted while it fetched.
    const s = studio({ kind: 'episode' });
    s.step(1, 'fetching');
    s.step(1, 'sending');
    s.step(2, 'fetching');
    s.leftUploading(2);
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', attempts: 3 });
    expect(s.platform.received).toHaveLength(1);
  });

  it('does not start again for ever: after the last try it is failed, saying that nothing was sent (no copy to look for)', async () => {
    const s = studio({ kind: 'episode' });
    s.step(4, 'fetching');
    s.leftUploading(4);
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'FAILED', attempts: 4, notBefore: null, error: INTERRUPTED_TOO_OFTEN });
    expect(INTERRUPTED_TOO_OFTEN).not.toContain('may already hold a copy');
    expect(s.platform.requests).toEqual([]);
    // Review: true whatever stopped the earlier tries (here nothing says that they were interrupted too).
    expect(INTERRUPTED_TOO_OFTEN).toBe('The upload was tried several times without getting through. At the last try the server restarted while the video was still being fetched, and nothing was sent to YouTube. Approve it again to try once more.');
    expect(INTERRUPTED_TOO_OFTEN).not.toMatch(/in a row/);
    expect(uploadFailureDetails(INTERRUPTED_TOO_OFTEN)).toBe(`${UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === 'interrupted')!.words} ${UPLOAD_FAILURE_WORDS.kept}`);
  });

  it('finishes an interrupted upload whose video the platform stored without sending it again, whatever its records say', async () => {
    const s = studio({ kind: 'episode' });
    s.step(1, 'fetching');
    Object.assign(s.leftUploading(1), { externalVideoId: 'video-kept', url: 'https://www.youtube.com/watch?v=video-kept' });
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-kept', thumbnailSet: true });
    expect(s.platform.kinds()).toEqual(['token', 'thumbnail']);
    expect(s.streamed).toEqual([]);
  });

  it('sends nothing when the publication is taken from the run at the last moment, or when the record of sending cannot be written', async () => {
    // Taken (here: failed as interrupted by another process) between the last look and the first request.
    const taken = studio({ kind: 'episode' });
    taken.platform.onRequest = (kind) => void (kind === 'token' && taken.paths.length && Object.assign(taken.row(), { status: 'FAILED', error: 'taken (test)' }));
    await taken.tick();
    expect(taken.platform.kinds()).toEqual(['token', 'token']);
    expect(taken.row()).toMatchObject({ status: 'FAILED', error: 'taken (test)', externalVideoId: null });
    expect(taken.steps()).toEqual(['1:fetching']);

    // A video's id appeared on it meanwhile: it is not this run's to send.
    const held = studio({ kind: 'film' });
    held.platform.onRequest = (kind) => void (kind === 'token' && held.paths.length && Object.assign(held.row(), { externalVideoId: 'video-other' }));
    await held.tick();
    expect(held.platform.kinds()).toEqual(['token', 'token']);
    expect(held.platform.received).toEqual([]);
    // Nothing is written on it either: it stays the claim it was (never failed, never waiting to send), holding that
    // video, with no record of sending.
    expect(held.row()).toMatchObject({ status: 'UPLOADING', attempts: 1, externalVideoId: 'video-other', error: null, thumbnailSet: false });
    expect(held.steps()).toEqual(['1:fetching']);
    // Left like that, it is released as an upload whose video the platform stored, and finished: its thumbnail only.
    held.platform.onRequest = null;
    held.leftUploading(1);
    await held.tick();
    expect(held.row()).toMatchObject({ status: 'PUBLISHED', attempts: 2, externalVideoId: 'video-other', thumbnailSet: true });
    expect(held.platform.kinds()).toEqual(['token', 'token', 'token', 'thumbnail']);
    expect(held.platform.received).toEqual([]);
    expect(held.platform.thumbnails.map((t) => t.videoId)).toEqual(['video-other']);

    // The record cannot be written: the run fails as any passing error does, and nothing was sent.
    const unwritten = studio({ kind: 'episode' });
    const create = unwritten.tables.projectEvent.create;
    unwritten.tables.projectEvent.create = async (a: { data: Row }) => {
      if ((a.data.data as { upload?: { step?: string } }).upload?.step === 'sending') throw new Error('The database is away (test)');
      return create(a);
    };
    await unwritten.tick();
    expect(unwritten.platform.kinds()).toEqual(['token', 'token']);
    expect(unwritten.row()).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: null, error: 'The database is away (test)' });
  });
});

// ── KI-990: one upload, one video ───────────────────────────────────────────

describe('a stop of the server neither loses nor doubles an upload (KI-990)', () => {
  type Studio = ReturnType<typeof studio>;
  /** A fetch from storage that ends only when it is cancelled, as the real one does; each that was is counted. */
  let cancelled = 0;
  const untilCancelled = (signal: AbortSignal | undefined) =>
    new Promise<never>((_, reject) =>
      signal!.addEventListener('abort', () => {
        cancelled++;
        reject(new Error('the download was cancelled (test)'));
      }),
    );
  const BEFORE_THE_LAST_BYTE: [string, (s: Studio) => void, string][] = [
    ['while Google is asked for a token', (s) => (s.platform.onRequest = () => s.publisher.stop()), STOPPED_BEFORE_SENDING],
    [
      'during the fetch',
      (s) => {
        s.hooks.onFetch = (signal) => {
          const fetching = untilCancelled(signal);
          s.publisher.stop();
          return fetching;
        };
      },
      STOPPED_BEFORE_SENDING,
    ],
    ['between the fetch and the send', (s) => (s.hooks.onDownloaded = () => s.publisher.stop()), STOPPED_BEFORE_SENDING],
    ['while the token is asked for again', (s) => (s.platform.onRequest = () => void (s.paths.length && s.publisher.stop())), STOPPED_BEFORE_SENDING],
    ['while the upload session is opened', (s) => (s.platform.onRequest = (kind) => void (kind === 'session' && s.publisher.stop())), STOPPED_BEFORE_SENDING],
    ['in the middle of the send', (s) => ((s.platform.stall = { at: 'middle' }), (s.platform.onStall = () => s.publisher.stop())), STOPPED_WHILE_SENDING],
  ];

  it('a stop before the last byte leaves it waiting, and the next process sends the one video', async () => {
    for (const kind of KINDS) {
      for (const [when, arrange, error] of BEFORE_THE_LAST_BYTE) {
        const s = studio({ kind, videoBytes: 1_000_000 });
        const what = `${kind}, ${when}`;
        arrange(s);
        cancelled = 0;
        await s.tick();
        // The fetch itself is ended, not left to run while the shutdown's time goes by.
        expect(cancelled, what).toBe(when === 'during the fetch' ? 1 : 0);
        // The send is on record only where it had begun: a kill right after the stop then leaves no doubt either.
        expect(s.steps(), what).toEqual(s.platform.kinds().includes('session') ? ['1:fetching', '1:sending'] : ['1:fetching']);
        expect(s.row(), what).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: null, error });
        const partSent = error === STOPPED_WHILE_SENDING;
        expect(error).toMatch(partSent ? /upload is tried again by itself\.$/ : /The upload starts again by itself\.$/);
        expect((s.row().notBefore as Date).getTime(), what).toBeLessThanOrEqual(Date.now());
        expect(s.platform.received, what).toEqual([]);
        expect(s.waits()).toEqual(['1:video:stopped']);
        expect(s.tables.channelConnection.rows[0]).toMatchObject({ status: 'CONNECTED', lastError: null });
        for (const path of s.paths) expect(existsSync(path)).toBe(false);
        // What the owner reads is true: "before anything was sent" is not, once part of the video is out (review).
        const read = uploadWaitWords({ error, videoOut: false, when: '' });
        expect(`${read.sentence}. ${read.details}`, what).toMatch(/again by itself\. .*again by itself\.$/);
        expect(/before anything was sent/.test(read.details), what).toBe(!partSent);
        // The process that was told to stop takes nothing up again, though the publication is due.
        const asked = s.platform.requests.length;
        s.platform.onRequest = s.platform.onStall = s.hooks.onFetch = s.hooks.onDownloaded = null;
        await s.tick();
        expect(s.platform.requests, what).toHaveLength(asked);
        expect(s.row().status).toBe('WAITING');
        s.restart();
        await s.tick();
        expect(s.row(), what).toMatchObject({ status: 'PUBLISHED', attempts: 2, externalVideoId: 'video-1', thumbnailSet: true, error: null });
        await s.tick();
        expect(s.platform.received, what).toEqual([1_000_000]);
      }
    }
  });

  it('waits for the answer to a video sent whole: the video is kept, and the next process sets its thumbnail only', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      // The answer comes later than a video still on its way would have been cut off.
      s.platform.stall = { at: 'end', endsAfterMs: 60 };
      s.platform.onStall = () => s.publisher.stop();
      await s.tick();
      expect(s.row(), kind).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: 'video-1', thumbnailSet: false, error: INTERRUPTED_AFTER_VIDEO });
      expect(s.waits()).toEqual(['1:thumbnail:stopped']);
      expect(s.platform.thumbnails).toEqual([]);
      // It is not even read: that is the next process's to do.
      expect(s.gets).toEqual([]);
      s.restart();
      await s.tick();
      expect(s.row(), kind).toMatchObject({ status: 'PUBLISHED', attempts: 2, externalVideoId: 'video-1', thumbnailSet: true, error: null });
      expect(s.platform.received).toHaveLength(1);
      expect(s.streamed).toHaveLength(1);
    }
  });

  it('a video sent whole without an answer in time ends in doubt, and no process sends it again', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.platform.stall = { at: 'end' };
      s.platform.onStall = () => s.publisher.stop();
      await s.tick();
      expect(s.row(), kind).toMatchObject({ status: 'FAILED', attempts: 1, notBefore: null, externalVideoId: null });
      expect(s.row().error).toBe(`the whole video was sent, and the platform's answer was lost (the server restarted before the answer came). ${kind === 'film' ? CHECK_FOR_A_COPY_FILM : CHECK_FOR_A_COPY}`);
      s.restart();
      s.dueNow();
      await s.tick();
      expect(s.platform.received).toHaveLength(1);
    }
  });

  it('a stop never fails an upload, however many tries it has had', async () => {
    const s = studio({ kind: 'episode' });
    s.row().attempts = 40;
    s.hooks.onDownloaded = () => s.publisher.stop();
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'WAITING', attempts: 41, error: STOPPED_BEFORE_SENDING });
    expect(s.platform.received).toEqual([]);
  });

  it('takes up nothing new once it is stopping: not the next publication that is due, and none at all after the stop', async () => {
    const s = studio({ kind: 'film', thumbnail: null });
    s.tables.publication.rows.push({ ...s.row(), id: randomUUID() });
    // The stop comes as the first one's last write is made.
    s.platform.stall = { at: 'end', endsAfterMs: 1 };
    s.platform.onStall = () => s.publisher.stop();
    await s.tick();
    expect(s.tables.publication.rows.map((r) => [r.status, r.attempts])).toEqual([['PUBLISHED', 1], ['SCHEDULED', 0]]);
    s.publisher.stop();
    await s.publisher.settled();
    expect(s.platform.received).toHaveLength(1);
    s.restart();
    await s.tick();
    expect(s.tables.publication.rows.map((r) => r.status)).toEqual(['PUBLISHED', 'PUBLISHED']);
    expect(s.platform.received).toHaveLength(2);
  });

  it('sends nothing after the restart when the approval no longer stands', async () => {
    const s = studio({ kind: 'episode' });
    s.hooks.onDownloaded = () => s.publisher.stop();
    await s.tick();
    expect(s.row().status).toBe('WAITING');
    s.tables.approval.rows[0]!.decision = 'REJECTED';
    s.restart();
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'FAILED', error: 'cut v1 has no Gate 2 approval: an episode is uploaded only as its cut approved at Gate 2' });
    expect(s.platform.received).toEqual([]);
  });
});

describe('how often an upload is tried (KI-990)', () => {
  const busy = () => new Response('backend error (test)', { status: 503 });
  const quota = () => new Response('{"error":{"errors":[{"reason":"quotaExceeded"}]}}', { status: 403 });
  const wait = (attempt: number, why: UploadWait['why'], of: UploadWait['of'] = 'video'): UploadWait => ({ publication: 'p', attempt, of, why });
  const minutes = (next: { waitMs: number } | null) => (next ? next.waitMs / 60_000 : null);

  it('waits long for the platform, four tries for anything else, and counts neither a limit nor a stop', () => {
    const platform = new PublishError('TRANSIENT', 'the platform answered 503 (busy)');
    const disk = new Error('ENOSPC: no space left on device');
    const all = (n: number, why: UploadWait['why']) => Array.from({ length: n }, (_, i) => wait(i + 1, why));
    expect(Array.from({ length: 12 }, (_, i) => minutes(nextUploadTry(platform, i + 1, all(i, 'platform'))))).toEqual([15, 15, 15, 30, 60, 120, 120, 120, 120, 120, 120, null]);
    expect(Array.from({ length: 4 }, (_, i) => minutes(nextUploadTry(disk, i + 1, all(i, 'other'))))).toEqual([15, 15, 15, null]);
    // Limits, stops and the platform's faults before it leave the other sort's tries as they were.
    expect(nextUploadTry(platform, 31, all(30, 'limit'))).toEqual({ why: 'platform', waitMs: 15 * 60_000 });
    expect(nextUploadTry(disk, 31, [...all(20, 'limit'), ...Array.from({ length: 10 }, (_, i) => wait(21 + i, 'platform'))])).toEqual({ why: 'other', waitMs: 15 * 60_000 });
    // An attempt that left no record (a kill, or an older version) is one of the four.
    expect(nextUploadTry(disk, 4, [])).toBeNull();
    expect(nextUploadTry(platform, 4, [])).toEqual({ why: 'platform', waitMs: 15 * 60_000 });
    for (const attempt of [1, 50]) {
      expect(nextUploadTry(new PublishError('LIMIT', ''), attempt, [])).toEqual({ why: 'limit', waitMs: 2 * 3_600_000 });
      expect(nextUploadTry(new PublishError('QUOTA', ''), attempt, [])).toEqual({ why: 'limit', waitMs: 6 * 3_600_000 });
      expect(nextUploadTry(new PublishError('STOPPED', ''), attempt, [])).toEqual({ why: 'stopped', waitMs: 0 });
      // For a person, at once: nothing is sent again by itself.
      for (const kind of ['AUTH', 'REJECTED', 'UNCONFIRMED'] as const) expect(nextUploadTry(new PublishError(kind, ''), attempt, []), kind).toBeNull();
    }
    // A limit has an end too (review: it had none): the twelfth one met, whichever of the two each was, and however
    // many tries of another sort came between.
    for (const [kind, waited] of [['LIMIT', 120], ['QUOTA', 360]] as const) {
      const met = (n: number) => {
        const others = [1, 2, 3, 4].flatMap((i) => [wait(n + 2 * i - 1, 'platform'), wait(n + 2 * i, 'stopped')]);
        return minutes(nextUploadTry(new PublishError(kind, ''), n + 9, [...all(n, 'limit'), ...others]));
      };
      expect([0, 1, 10, 11, 400].map(met), kind).toEqual([waited, waited, waited, null, null]);
    }
  });

  it('gives a thumbnail its own four tries, waits out a limit twelve times at most, and leaves one a stop cut short', () => {
    const platform = new PublishError('TRANSIENT', 'the platform answered 503 (busy)');
    const tried = (n: number, why: UploadWait['why']) => Array.from({ length: n }, (_, i) => wait(10 + i, why, 'thumbnail'));
    const video = Array.from({ length: 9 }, (_, i) => wait(i + 1, 'platform'));
    expect([0, 1, 2, 3].map((n) => minutes(nextThumbnailTry(platform, 10 + n, [...video, ...tried(n, 'other')])))).toEqual([15, 15, 15, null]);
    const limit = new PublishError('QUOTA', '');
    expect([0, 10, 11].map((n) => minutes(nextThumbnailTry(limit, 10 + n, tried(n, 'limit'))))).toEqual([360, 360, null]);
    expect(nextThumbnailTry(platform, 15, tried(5, 'limit'))).toEqual({ why: 'other', waitMs: 15 * 60_000 });
    expect(nextThumbnailTry(new PublishError('STOPPED', ''), 60, tried(40, 'other'))).toEqual({ why: 'stopped', waitMs: 0 });
    expect(nextThumbnailTry(new PublishError('REJECTED', ''), 1, [])).toBeNull();
  });

  it('sends the one video after five answers of a platform that is down', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.platform.sessionAnswers = [busy, busy, busy, busy, busy];
      const waited: number[] = [];
      for (let attempt = 1; attempt <= 5; attempt++) {
        await s.tick();
        expect(s.row(), `${kind} ${attempt}`).toMatchObject({ status: 'WAITING', attempts: attempt, externalVideoId: null, error: 'the platform answered 503 (backend error (test))' });
        waited.push(s.waitMinutes());
        s.dueNow();
      }
      expect(waited).toEqual([15, 15, 15, 30, 60]);
      expect(s.platform.received).toEqual([]);
      await s.tick();
      expect(s.row(), kind).toMatchObject({ status: 'PUBLISHED', attempts: 6, externalVideoId: 'video-1', thumbnailSet: true });
      expect(s.platform.received).toHaveLength(1);
    }
  });

  it('fails for the owner once the platform has been down for twelve tries, with nothing sent', async () => {
    const s = studio({ kind: 'episode' });
    s.platform.sessionAnswers = Array.from({ length: 13 }, () => busy);
    for (let attempt = 1; attempt <= 12; attempt++) {
      s.dueNow();
      await s.tick();
      expect(s.row().status, String(attempt)).toBe(attempt < 12 ? 'WAITING' : 'FAILED');
    }
    expect(s.row()).toMatchObject({ attempts: 12, notBefore: null, externalVideoId: null });
    expect(s.row().error).not.toContain('may already hold a copy');
    expect(s.platform.received).toEqual([]);
  });

  it('stops after four tries at a fault of its own disk, which waiting does not cure', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.hooks.onFetch = () => {
        throw new Error('ENOSPC: no space left on device, write (test)');
      };
      for (let attempt = 1; attempt <= 4; attempt++) {
        s.dueNow();
        await s.tick();
        expect(s.row(), `${kind} ${attempt}`).toMatchObject({ status: attempt < 4 ? 'WAITING' : 'FAILED', attempts: attempt, error: 'ENOSPC: no space left on device, write (test)' });
      }
      expect(s.waits()).toEqual(['1:video:other', '2:video:other', '3:video:other']);
      expect(s.platform.kinds()).toEqual(['token', 'token', 'token', 'token']);
      expect(s.platform.received).toEqual([]);
    }
  });

  it('a wait for the quota uses no try: the platform being busy after six of them is still its first', async () => {
    const s = studio({ kind: 'episode' });
    s.platform.sessionAnswers = [quota, quota, quota, quota, quota, quota, busy];
    for (let attempt = 1; attempt <= 6; attempt++) {
      s.dueNow();
      await s.tick();
      expect(s.row(), String(attempt)).toMatchObject({ status: 'WAITING', attempts: attempt });
      expect(s.waitMinutes()).toBe(360);
    }
    s.dueNow();
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'WAITING', attempts: 7 });
    expect(s.waitMinutes()).toBe(15);
    s.dueNow();
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', attempts: 8 });
    expect(s.platform.received).toHaveLength(1);
  });

  it('ends for the owner at the twelfth answer of a limit that does not lift, with nothing sent (review)', async () => {
    for (const kind of KINDS) {
      const s = studio({ kind });
      s.platform.sessionAnswers = Array.from({ length: 13 }, () => quota);
      for (let attempt = 1; attempt <= 12; attempt++) {
        s.dueNow();
        await s.tick();
        const status = attempt < 12 ? 'WAITING' : 'FAILED';
        expect(s.row(), `${kind} ${attempt}`).toMatchObject({ status, attempts: attempt, externalVideoId: null });
      }
      // Its words are the limit's, with no copy to look for: approving again is all it takes.
      expect(s.row().notBefore).toBeNull();
      const words = UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === 'limit')!.words;
      expect(uploadFailureDetails(String(s.row().error))).toBe(`${words} ${UPLOAD_FAILURE_WORDS.kept}`);
      expect(s.row().error).not.toContain('may already hold a copy');
      // It is over: no look takes it up again, and the video is not fetched a thirteenth time.
      s.dueNow();
      await s.tick();
      expect(s.streamed).toHaveLength(12);
      expect(s.platform.received).toEqual([]);
    }
  });

  it('a kill while the video was fetched is not the last try when the tries before it were waits for a limit', async () => {
    const s = studio({ kind: 'episode' });
    const waited = (attempt: number) => s.tables.projectEvent.rows.push({ id: randomUUID(), projectId: s.projectId, type: PUBLICATION_UPLOAD_WAIT, message: '(test)', data: { wait: { ...wait(attempt, 'limit'), publication: s.publicationId } } });
    [1, 2, 3, 4, 5].forEach(waited);
    s.step(6, 'fetching');
    s.leftUploading(6);
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'PUBLISHED', attempts: 7 });
    expect(s.platform.received).toHaveLength(1);
  });

  it('finds a sign-in that Google refuses, or a Google that is down, before it reads the video', async () => {
    for (const kind of KINDS) {
      const refused = studio({ kind });
      refused.platform.tokenAnswers = [() => new Response('{"error":"invalid_grant"}', { status: 400 })];
      await refused.tick();
      expect(refused.row(), kind).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null });
      expect(refused.row().error).toMatch(/^the sign-in no longer works/);
      expect(refused.tables.channelConnection.rows[0]!.status).toBe('ERROR');

      // KI-989: the studio's own key was refused. The upload ends for a person; the channel stays connected, so the
      // next approval works once the server's setting is right.
      const studioKey = studio({ kind });
      studioKey.platform.tokenAnswers = [() => new Response('{"error":"invalid_client"}', { status: 401 })];
      await studioKey.tick();
      expect(studioKey.row(), kind).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null });
      expect(studioKey.tables.channelConnection.rows[0], kind).toMatchObject({ status: 'CONNECTED', lastError: null });

      const down = studio({ kind });
      down.platform.tokenAnswers = [() => { throw new TypeError('fetch failed (test)'); }];
      await down.tick();
      expect(down.row(), kind).toMatchObject({ status: 'WAITING', attempts: 1, error: 'YouTube could not be reached (fetch failed (test))' });
      expect(down.tables.channelConnection.rows[0]!.status).toBe('CONNECTED');
      for (const s of [refused, studioKey, down]) {
        expect(s.streamed, kind).toEqual([]);
        expect(s.platform.kinds()).toEqual(['token']);
        expect(s.platform.received).toEqual([]);
      }
    }
  });

  it('a sign-in without the permission to upload is the sign-in’s failure, and the owner is asked to connect again', async () => {
    const s = studio({ kind: 'episode' });
    s.platform.sessionAnswers = [() => new Response('{"error":{"errors":[{"reason":"insufficientPermissions"}]}}', { status: 403 })];
    await s.tick();
    expect(s.row()).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null });
    expect(s.tables.channelConnection.rows[0]!.status).toBe('ERROR');
    expect(uploadFailureDetails(String(s.row().error))).toBe(`${UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === 'signIn')!.words} ${UPLOAD_FAILURE_WORDS.kept}`);
    expect(s.platform.received).toEqual([]);
  });
});

// ── KI-990: the connection ──────────────────────────────────────────────────

describe('connecting a channel (KI-990)', () => {
  const connect = async (s: ReturnType<typeof studio>, scope: string | undefined) => {
    s.platform.tokenAnswers = [() => Response.json({ access_token: 'at', refresh_token: 'new-refresh-token', ...(scope === undefined ? {} : { scope }) })];
    return s.publisher.completeConnect('code', signState(KEY, { channelId: CHANNEL, redirectUri: 'https://studio.test/callback', at: Date.now() }), 'owner');
  };

  it('stores a connection only when Google granted the upload and the reading; the statistics are not needed', async () => {
    for (let given = 0; given < 8; given++) {
      const scopes = YOUTUBE_SCOPES.filter((_, i) => given & (1 << i));
      const s = studio({ kind: 'film' });
      s.tables.channelConnection.rows.length = 0;
      const uploads = scopes.includes(UPLOAD_SCOPE);
      const reads = scopes.includes(READ_SCOPE);
      const what = scopes.join(' ') || 'nothing';
      if (uploads && reads) {
        await expect(connect(s, `openid ${what}`), what).resolves.toBe(CHANNEL);
        expect(s.tables.channelConnection.rows).toMatchObject([{ channelId: CHANNEL, status: 'CONNECTED', externalChannelId: 'UC-test', longUploads: 'allowed', scopes: `openid ${what}` }]);
        continue;
      }
      const refused = expect(connect(s, what), what).rejects;
      await refused.toMatchObject({
        kind: 'AUTH',
        message: uploads ? 'YouTube was connected without permission to see your channel. Connect again and tick every box Google shows.' : 'YouTube was connected without permission to upload. Connect again and tick every box Google shows.',
      });
      expect(s.tables.channelConnection.rows, what).toEqual([]);
      expect(s.platform.kinds()).toEqual(['token']);
    }
  });

  it('takes an answer that names no permissions as all of those asked for, and leaves a standing connection as it was when one is refused', async () => {
    const s = studio({ kind: 'film' });
    const before = { ...s.tables.channelConnection.rows[0]! };
    await expect(connect(s, STATISTICS_SCOPE)).rejects.toThrow(/without permission to upload/);
    expect(s.tables.channelConnection.rows).toEqual([before]);
    await expect(connect(s, undefined)).resolves.toBe(CHANNEL);
    expect(s.tables.channelConnection.rows).toHaveLength(1);
    expect(s.tables.channelConnection.rows[0]!.scopes).toBe(YOUTUBE_SCOPES.join(' '));
  });
});

describe('looking at a connected account again (KI-990)', () => {
  const account = (longUploadsStatus: string | undefined, id = 'UC-test') => () => Response.json({ items: [{ id, snippet: { title: 'Say What? (test)' }, status: longUploadsStatus ? { longUploadsStatus } : {} }] });
  const LONG_AGO = new Date(Date.now() - 7 * 86_400_000);
  const connected = (longUploads: string | null = 'eligible') => {
    const s = studio({ kind: 'episode' });
    Object.assign(s.tables.channelConnection.rows[0]!, { longUploads, connectedAt: LONG_AGO, checkedAt: LONG_AGO });
    return Object.assign(s, { conn: () => s.tables.channelConnection.rows[0]! });
  };
  afterEach(() => void vi.useRealTimers());

  it('sees an account that was verified by phone after it was connected, without connecting it again', async () => {
    const s = connected('eligible');
    const found = await s.publisher.refreshConnection(CHANNEL);
    expect(found.longUploads).toBe(true);
    expect(Date.now() - found.checkedAt.getTime()).toBeLessThan(5_000);
    expect(s.conn()).toMatchObject({ longUploads: 'allowed', checkedAt: found.checkedAt, status: 'CONNECTED' });
    expect(s.platform.kinds()).toEqual(['token', 'channel']);
    for (const [status, longUploads] of [['eligible', false], ['disallowed', false], ['allowed', true]] as const) {
      const other = connected('allowed');
      other.platform.channelAnswers = [account(status)];
      expect((await other.publisher.refreshConnection(CHANNEL)).longUploads, status).toBe(longUploads);
      expect(other.conn().longUploads).toBe(status);
    }
  });

  it('asks the platform at most once a minute, and once for questions asked together', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = connected();
    const together = await Promise.all([1, 2, 3].map(() => s.publisher.refreshConnection(CHANNEL)));
    expect(new Set(together.map((x) => x.checkedAt.getTime())).size).toBe(1);
    expect(s.platform.kinds()).toEqual(['token', 'channel']);
    vi.setSystemTime(Date.now() + CONNECTION_CHECK_MIN_MS - 1);
    expect(await s.publisher.refreshConnection(CHANNEL)).toEqual(together[0]);
    // Another process reads the same limit from the row.
    s.restart();
    expect(await s.publisher.refreshConnection(CHANNEL)).toEqual(together[0]);
    expect(s.platform.requests).toHaveLength(2);
    vi.setSystemTime(Date.now() + 1);
    await s.publisher.refreshConnection(CHANNEL);
    expect(s.platform.requests).toHaveLength(4);
    // A look that failed counts too: a platform that is down is not asked at every page read.
    vi.setSystemTime(Date.now() + CONNECTION_CHECK_MIN_MS);
    s.platform.tokenAnswers = [() => new Response('busy', { status: 503 })];
    const checkedAt = s.conn().checkedAt;
    expect(await s.publisher.refreshConnection(CHANNEL)).toEqual({ longUploads: true, checkedAt, unread: 'NO_ANSWER' });
    // Asked again at once, it still says why it has nothing newer (KI-989, review: only the first asker was told).
    expect(await s.publisher.refreshConnection(CHANNEL)).toEqual({ longUploads: true, checkedAt, unread: 'NO_ANSWER' });
    expect(s.platform.requests).toHaveLength(5);
    // The platform has answered since (another process asked, or the channel was connected anew): that is no longer so.
    vi.setSystemTime(Date.now() + 1);
    s.conn().checkedAt = new Date();
    expect(await s.publisher.refreshConnection(CHANNEL)).toEqual({ longUploads: true, checkedAt: s.conn().checkedAt });
    expect(s.platform.requests).toHaveLength(5);
  });

  it('keeps what is stored when the look fails or does not say, with why and the time the platform last answered', async () => {
    const failures: [string, ConnectionCheck['unread'], (s: ReturnType<typeof connected>) => void][] = [
      ['the platform is down', 'NO_ANSWER', (s) => (s.platform.tokenAnswers = [() => new Response('busy', { status: 503 })])],
      ['no network', 'NO_ANSWER', (s) => (s.platform.channelAnswers = [() => { throw new TypeError('fetch failed (test)'); }])],
      ['the account does not say', 'NOT_STATED', (s) => (s.platform.channelAnswers = [account(undefined)])],
      // KI-989: Google refuses the studio (its secret was changed, its client deleted), not this channel's sign-in.
      ['the studio’s own key is refused', 'STUDIO_KEY', (s) => (s.platform.tokenAnswers = [() => new Response('{"error":"invalid_client","error_description":"Unauthorized"}', { status: 401 })])],
      ['the studio is not the one the sign-in was given to', 'KEY_CHANGED', (s) => (s.platform.tokenAnswers = [() => new Response('{"error":"unauthorized_client"}', { status: 401 })])],
      ['a refusal that names no reason', 'NO_ANSWER', (s) => (s.platform.tokenAnswers = [() => new Response('Unauthorized', { status: 401 })])],
      ['another account answers', 'NOT_STATED', (s) => (s.platform.channelAnswers = [account('disallowed', 'UC-other')])],
      ['the sign-in cannot be decrypted here', 'NO_ANSWER', (s) => (s.conn().refreshTokenEnc = seal(randomBytes(32), 'refresh-token'))],
    ];
    for (const [what, unread, arrange] of failures) {
      const s = connected('allowed');
      arrange(s);
      const before = { ...s.conn() };
      expect(await s.publisher.refreshConnection(CHANNEL), what).toEqual({ longUploads: true, checkedAt: LONG_AGO, unread });
      expect(s.conn(), what).toEqual(before);
    }
  });

  it('marks a sign-in that Google refuses, so that the owner connects again before the approval and not after it', async () => {
    const s = connected('allowed');
    s.platform.tokenAnswers = [() => new Response('{"error":"invalid_grant"}', { status: 400 })];
    expect(await s.publisher.refreshConnection(CHANNEL)).toMatchObject({ longUploads: true, checkedAt: LONG_AGO });
    expect(s.conn()).toMatchObject({ status: 'ERROR', longUploads: 'allowed', lastError: expect.stringMatching(/^the sign-in no longer works/) });
    // Nothing to look at any more: said as Gate 2 says it.
    await expect(s.publisher.refreshConnection(CHANNEL)).rejects.toThrow('The channel is not connected to its publishing account: connect it on the channel page first');
    await expect(s.publisher.refreshConnection('no-such-channel')).rejects.toThrow(NotFoundError);
    // A look never sends anything.
    expect(s.platform.received).toEqual([]);
  });
});
