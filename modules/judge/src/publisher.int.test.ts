import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EpisodeApproveInput } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ConflictError, JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type Logger } from '@docengine/pipeline';
import { ALL_MOCK, MockAIProvider, buildAssetKey, createProviders, fileStorage, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet, type StorageProvider } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { frameMockFixtures, queueFrameScriptJob, seedEpisodeFrame, seedSayWhatChannel, type EpisodeFrameFixture, type SayWhatChannel } from '../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { EPISODE_PACKAGE_TASK, EPISODE_PACKAGING_LEASE_MS, Packager, SPOKEN_TITLE_REASON, loadEpisodeEvidence } from './packaging.ts';
import { COSTUME_DRAW_TASK, COSTUME_JUDGE_TASK } from './thumbnails/costume-maker.ts';
import { CHECK_FOR_A_COPY, EPISODE_PUBLICATION_APPROVED, INTERRUPTED_AFTER_VIDEO, INTERRUPTED_BEFORE_SENDING, PUBLICATION_UPLOAD_STEP, PUBLICATION_UPLOAD_WAIT, Publisher, STOPPED_BEFORE_SENDING, UPLOAD_STALE_MS, approvedEpisodePublication } from './publisher.ts';
import { buildFinalDigest } from './episodes/final-artifact.ts';
import { EpisodeService, isPilot } from './episodes/service.ts';
import { YouTubeClient, seal } from './youtube.ts';

/**
 * An anthology episode at Gate 2 (ANTHOLOGY_EPISODES §10): its cut packaged (titles and thumbnail words that pay off,
 * thumbnails from the stories' own video and the channel's approved vector poses), approved by the owner through
 * approveEpisode, and uploaded by the loop as a stream from disk to a fake platform (a local HTTP server: nothing
 * leaves the machine). Gate 2 is absolute: no other path reaches an upload. A film is approved and uploaded as before.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const uid = () => randomUUID().slice(0, 8);
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const KEY = randomBytes(32);
const EPISODE_MS = 20 * 60_000;

// ── The fake platform ────────────────────────────────────────────────────────

type RequestKind = 'token' | 'session' | 'put' | 'thumbnail';

interface PlatformRequest {
  url: string;
  method: string;
  kind: RequestKind;
  init: RequestInit & { duplex?: string };
}

/**
 * The platform's endpoints answered in-process; the upload session's PUT goes over a real socket to a local server,
 * which hashes the body as it arrives (so a streamed body is really read as a stream).
 */
class FakePlatform {
  readonly requests: PlatformRequest[] = [];
  readonly received: { bytes: number; sha256: string; chunks: number; headers: IncomingHttpHeaders }[] = [];
  readonly thumbnails: { videoId: string; png: Uint8Array }[] = [];
  /** The refresh token of every access-token request, in order: whose account was asked. */
  readonly refreshTokens: string[] = [];
  /** The next session POSTs answer 400 (the platform refuses the upload). */
  refuseSessions = 0;
  /** The next session POSTs answer 403 quotaExceeded (the API's quota: the publication waits six hours). */
  quotaSessions = 0;
  /** The next upload PUTs: the whole body is read, then the connection drops before any answer. */
  dropAnswers = 0;
  /** The next upload PUTs answer 200 without a video id. */
  noIdAnswers = 0;
  /** The next upload PUTs: the whole body is read, then answered with this error status. */
  errorAnswers = 0;
  errorStatus = 503;
  /** Awaited once an upload's whole body has arrived, before it is answered (a slow answer; a look at the database meanwhile). */
  onReceived: (() => void | Promise<void>) | null = null;
  /** Called as each request arrives, before it is answered. */
  onRequest: ((kind: RequestKind) => void | Promise<void>) | null = null;
  private server: Server | null = null;
  private base = '';

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const hash = createHash('sha256');
      let bytes = 0;
      let chunks = 0;
      req.on('data', (c: Buffer) => {
        hash.update(c);
        bytes += c.length;
        chunks++;
      });
      req.on('end', () => {
        this.received.push({ bytes, sha256: hash.digest('hex'), chunks, headers: req.headers });
        void (async () => {
          await this.onReceived?.();
          if (this.dropAnswers > 0) {
            this.dropAnswers--;
            req.socket.destroy();
            return;
          }
          if (this.errorAnswers > 0) {
            this.errorAnswers--;
            res.writeHead(this.errorStatus, { 'content-type': 'text/plain' });
            res.end('backend error (test)');
            return;
          }
          const answer = this.noIdAnswers > 0 ? (this.noIdAnswers--, '{}') : JSON.stringify({ id: `video-${this.received.length}` });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(answer);
        })();
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const kind: RequestKind = url === 'https://oauth2.googleapis.com/token' ? 'token' : url.includes('uploadType=resumable') ? 'session' : url.includes('/thumbnails/set') ? 'thumbnail' : 'put';
    this.requests.push({ url, method: init?.method ?? 'GET', kind, init: (init ?? {}) as PlatformRequest['init'] });
    await this.onRequest?.(kind);
    if (kind === 'token') {
      this.refreshTokens.push(new URLSearchParams(String(init?.body)).get('refresh_token') ?? '');
      return Response.json({ access_token: 'access-token' });
    }
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable')) {
      if (this.refuseSessions > 0) {
        this.refuseSessions--;
        return new Response(JSON.stringify({ error: { message: 'invalid title (test)' } }), { status: 400 });
      }
      if (this.quotaSessions > 0) {
        this.quotaSessions--;
        return new Response(JSON.stringify({ error: { errors: [{ reason: 'quotaExceeded' }] } }), { status: 403 });
      }
      return new Response('', { status: 200, headers: { location: `${this.base}/session/${this.requests.length}` } });
    }
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set')) {
      this.thumbnails.push({ videoId: new URL(url).searchParams.get('videoId') ?? '', png: init?.body as Uint8Array });
      return Response.json({});
    }
    if (this.base && url.startsWith(this.base)) return fetch(url, init);
    throw new Error(`The test platform got an unexpected request: ${init?.method ?? 'GET'} ${url}`);
  };

  /** The session POSTs (their JSON metadata) and the PUTs of the upload bodies. */
  sessions() {
    return this.requests.filter((r) => r.url.includes('uploadType=resumable')).map((r) => JSON.parse(String(r.init.body)) as { snippet: Record<string, unknown>; status: Record<string, unknown> });
  }
  puts() {
    return this.requests.filter((r) => r.method === 'PUT');
  }
}

/** What a test does while an upload is under way. */
interface UploadHooks {
  /** Awaited once a master has been downloaded to its file: after the guard at the claim, before anything is sent to the platform. */
  onDownloaded: (() => Promise<void>) | null;
}

/** Storage that records every whole-object read (`get`: a master must never be read into memory) and every download to a file (`getToFile`). */
function watchedStorage(): { storage: StorageProvider; gets: string[]; streamed: string[]; hooks: UploadHooks } {
  const inner = createProviders(ALL_MOCK).storage;
  const gets: string[] = [];
  const streamed: string[] = [];
  const hooks: UploadHooks = { onDownloaded: null };
  const storage = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'get') return async (key: string) => (gets.push(key), target.get(key));
      if (prop === 'getToFile')
        return async (key: string, path: string) => {
          streamed.push(key);
          const got = await fileStorage(target).getToFile(key, path);
          await hooks.onDownloaded?.();
          return got;
        };
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { storage, gets, streamed, hooks };
}

/** A logger that keeps what was logged as an error. */
function errorLog(): { logger: Logger; errors: { obj: Record<string, unknown>; msg: string }[] } {
  const errors: { obj: Record<string, unknown>; msg: string }[] = [];
  const logger: Logger = { debug() {}, info() {}, warn() {}, error: (obj, msg) => void errors.push({ obj: obj as Record<string, unknown>, msg: msg ?? '' }), child: () => logger };
  return { logger, errors };
}

/**
 * The database with some writes of a publication failing, as when the connection drops at that moment: `fails` is
 * asked for every publication.update and publication.updateMany, with the data it would write.
 */
function flakyPublications(fails: (data: Record<string, unknown>) => boolean): Database {
  const failing = (run: (args: unknown) => unknown) => (args: { data?: Record<string, unknown> }) => (fails(args?.data ?? {}) ? Promise.reject(new Error('Connection terminated unexpectedly (test)')) : run(args));
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'publication')
        return new Proxy(target.publication, {
          get(pt, pp) {
            if (pp === 'update') return failing((a) => (pt.update as (a: unknown) => unknown)(a));
            if (pp === 'updateMany') return failing((a) => (pt.updateMany as (a: unknown) => unknown)(a));
            const v = Reflect.get(pt, pp, pt) as unknown;
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(pt) : v;
          },
        });
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** The mock AI with scripted answers per task: queued answers first (one per call), then the fixtures. Records every request. */
class ScriptedAI extends MockAIProvider {
  readonly requests: ObjectGenerationRequest<unknown>[] = [];
  /** Awaited when a call starts (its ledger row is RUNNING): holds a call open, or does something while it runs. */
  onCall: ((task: string) => Promise<void>) | null = null;
  constructor(
    fixtures: Record<string, unknown>,
    private readonly queued: Record<string, unknown[]> = {},
  ) {
    super(fixtures);
  }
  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.requests.push(req as ObjectGenerationRequest<unknown>);
    await this.onCall?.(req.task);
    const next = this.queued[req.task]?.shift();
    return next === undefined ? super.generateObject(req) : new MockAIProvider({ [req.task]: next }).generateObject(req);
  }
  prompts(task: string): string[] {
    return this.requests.filter((r) => r.task === task).map((r) => String(r.messages.at(-1)?.content ?? ''));
  }
}

function studio(o: { ai?: MockAIProvider; platform: FakePlatform; uploadHeartbeatMs?: number; publisherDb?: Database; logger?: Logger; saveRetryMs?: readonly number[] }) {
  const { storage, gets, streamed, hooks } = watchedStorage();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage, ...(o.ai ? { ai: o.ai } : {}) };
  const packager = new Packager({ db, providers });
  const youtube = new YouTubeClient({ clientId: 'test-client', clientSecret: 'test-secret', fetch: o.platform.fetch });
  /** A Publisher on this studio's storage and platform (another process, or one with its own database client or settings). */
  const publisherWith = (over: { uploadHeartbeatMs?: number; publisherDb?: Database; logger?: Logger; saveRetryMs?: readonly number[]; noClient?: boolean } = {}) =>
    new Publisher({ db: over.publisherDb ?? db, providers, packager, videoCapUsd: 15, key: KEY, youtube: over.noClient ? null : youtube, ...(over.uploadHeartbeatMs ? { uploadHeartbeatMs: over.uploadHeartbeatMs } : {}), ...(over.logger ? { logger: over.logger } : {}), ...(over.saveRetryMs ? { saveRetryMs: over.saveRetryMs } : {}) });
  const publisher = publisherWith(o);
  return { providers, storage, gets, streamed, hooks, packager, publisher, publisherWith };
}
type Studio = ReturnType<typeof studio>;

const platform = new FakePlatform();
let video: Uint8Array;
let scratch: string;

beforeAll(async () => {
  await platform.start();
  // A short real video for the stories' segments: the key art is a frame of it.
  scratch = mkdtempSync(join(tmpdir(), 'publisher-int-'));
  const out = join(scratch, 'story.mp4');
  execFileSync(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=10:duration=3', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', out]);
  video = readFileSync(out);
});

afterAll(async () => {
  await platform.stop();
  rmSync(scratch, { recursive: true, force: true });
});

function resetPlatform() {
  platform.requests.length = 0;
  platform.received.length = 0;
  platform.thumbnails.length = 0;
  platform.refreshTokens.length = 0;
  platform.refuseSessions = 0;
  platform.quotaSessions = 0;
  platform.dropAnswers = 0;
  platform.noIdAnswers = 0;
  platform.errorAnswers = 0;
  platform.errorStatus = 503;
  platform.onReceived = null;
  platform.onRequest = null;
}

// ── Seeds ────────────────────────────────────────────────────────────────────

async function connect(channelId: string, longUploads: string | null = 'allowed', refreshToken = 'refresh-token') {
  await db.channelConnection.create({ data: { channelId, provider: 'youtube', externalChannelId: 'UC-test', externalTitle: 'Say What? (test)', refreshTokenEnc: seal(KEY, refreshToken), scopes: 'upload', longUploads } });
}

/** The channel signed in again (as completeConnect's upsert writes it): to another account, or to the same one with a new sign-in. */
async function reconnect(channelId: string, account: { id: string; title: string }, refreshToken: string) {
  await db.channelConnection.update({ where: { channelId }, data: { externalChannelId: account.id, externalTitle: account.title, refreshTokenEnc: seal(KEY, refreshToken), status: 'CONNECTED', lastError: null, connectedAt: new Date() } });
}

async function storedAsset(s: Studio, o: { projectId: string; kind: 'RENDER' | 'IMAGE'; bytes: Uint8Array; mimeType: string; durationMs?: number }) {
  const id = randomUUID();
  const storageKey = buildAssetKey({ projectId: o.projectId, kind: o.kind, assetId: id, ext: o.kind === 'RENDER' ? 'mp4' : 'png' });
  await s.storage.put(storageKey, o.bytes, { contentType: o.mimeType });
  return db.mediaAsset.create({ data: { id, projectId: o.projectId, kind: o.kind, storageKey, mimeType: o.mimeType, sizeBytes: BigInt(o.bytes.byteLength), checksumSha256: sha256(o.bytes), durationMs: o.durationMs ?? null, isMock: true } });
}

/**
 * The channel's vector poses, registered as the brand seed registers them: approved, with the checksum of the stored
 * bytes, unless `o` says otherwise (a file registered ahead of the owner's approval; a checksum of other bytes).
 * Returns their storage keys.
 */
async function registerPoses(s: Studio, channelId: string, poses: readonly string[], o: { approval?: string; checksum?: string } = {}) {
  const keys: string[] = [];
  for (const pose of poses) {
    const svg = readFileSync(`brand/say-what/mascot/poses/pose_${pose}.svg`);
    const storageKey = `brand/test-${uid()}/pose_${pose}.svg`;
    await s.storage.put(storageKey, svg, { contentType: 'image/svg+xml' });
    await db.mediaAsset.create({
      data: { channelId, kind: 'VECTOR', storageKey, mimeType: 'image/svg+xml', sizeBytes: BigInt(svg.byteLength), checksumSha256: o.checksum ?? sha256(svg), metadata: json({ registry: 'brand', role: `mascot.pose.${pose}`, brandSet: 'say-what-test', version: 1, licence: 'owner', source: `brand/say-what/mascot/poses/pose_${pose}.svg`, approval: o.approval ?? 'approved' }) },
    });
    keys.push(storageKey);
  }
  return keys;
}

/** Each story segment rendered: its video (a real MP4), its render (with the narration it was made from and a look review), the segment RENDERED. */
async function renderStories(s: Studio, frame: EpisodeFrameFixture) {
  for (const story of frame.stories) {
    const asset = await storedAsset(s, { projectId: story.projectId, kind: 'RENDER', bytes: video, mimeType: 'video/mp4', durationMs: 3000 });
    const board = await db.storyboard.create({ data: { projectId: story.projectId, scriptId: story.scriptId, version: 1, status: 'APPROVED', scope: 'FULL' } });
    const report = { durationMs: 3000, scenes: { list: [{ id: 'a', startMs: 0, endMs: 1000 }, { id: 'b', startMs: 1000, endMs: 2000 }, { id: 'c', startMs: 2000, endMs: 3000 }] }, look: { scenes: [{ id: 'a', score: 6 }, { id: 'b', score: 9 }, { id: 'c', score: 10 }] } };
    const render = await db.animationRender.create({ data: { projectId: story.projectId, storyboardId: board.id, storyboardVersion: 1, voiceAssemblyId: story.voiceAssemblyId, status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 3, checksPassed: true, report: json(report) } });
    await db.episodeSegment.update({ where: { episodeId_orderVersion_segmentKey: { episodeId: frame.episodeId, orderVersion: frame.orderVersion, segmentKey: story.key } }, data: { animationRenderId: render.id, assetId: asset.id, status: 'RENDERED' } });
  }
}

/** The frame script written by B4's writer (scripted answers) and approved. */
async function writeFrame(frame: EpisodeFrameFixture, ai: MockAIProvider) {
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects: new ProjectService({ db }), providers, handlers: { ...createMockStageHandlers(), SCRIPT: createScriptStage() }, retryBaseDelayMs: 0 });
  const queued = await queueFrameScriptJob(db, frame);
  await runner.drain();
  const job = await db.job.findUniqueOrThrow({ where: { id: queued.id } });
  expect(job.status, job.error ?? '').toBe('SUCCEEDED');
  await db.script.updateMany({ where: { projectId: frame.frameProjectId }, data: { status: 'APPROVED' } });
}

/** The assembled cut (READY, its master stored) with its FINAL judgement; the episode awaits Gate 2. */
async function readyCut(s: Studio, o: { episodeId: string; frameProjectId: string; master: Uint8Array; version?: number; orderVersion?: number; chapters?: unknown[]; judged?: 'row' | 'field' | false }) {
  const asset = await storedAsset(s, { projectId: o.frameProjectId, kind: 'RENDER', bytes: o.master, mimeType: 'video/mp4', durationMs: EPISODE_MS });
  const cut = await db.episodeCut.create({ data: { episodeId: o.episodeId, version: o.version ?? 1, orderVersion: o.orderVersion ?? 1, status: 'READY', manifest: {}, manifestHash: `test-${uid()}`, assetId: asset.id, chapters: json(o.chapters ?? []), durationMs: EPISODE_MS } });
  if (o.judged !== false) {
    const judgement = await db.judgement.create({ data: { projectId: o.frameProjectId, gate: 'EPISODE_FINAL', artifactKind: 'episode_cut', artifactId: cut.id, verdict: 'PASS', summary: 'The episode keeps its promises (test).', rubricVersion: 'test', rubric: {}, autonomyLevel: 'L1' } });
    if (o.judged === 'field') await db.episodeCut.update({ where: { id: cut.id }, data: { finalJudgementId: judgement.id } });
  }
  await db.episode.update({ where: { id: o.episodeId }, data: { status: 'AWAITING_APPROVAL' } });
  return cut;
}

/** A new running order of the episode: the given stories of order 1 (by their keys there), in this order, between the same connective parts. */
async function reorder(frame: EpisodeFrameFixture, orderVersion: number, stories: readonly string[]) {
  const first = await db.episodeSegment.findMany({ where: { episodeId: frame.episodeId, orderVersion: 1 } });
  const from = (key: string) => first.find((x) => x.segmentKey === key)!;
  const order = ['COLD_OPEN', 'INTRO', ...stories.flatMap((key, i) => (i === 0 ? [{ key: 'S1', from: key }] : [`T${i}`, { key: `S${i + 1}`, from: key }])), 'CONCLUSION'].map((x) => (typeof x === 'string' ? { key: x, from: x } : x));
  for (const [position, x] of order.entries()) {
    const seg = from(x.from);
    await db.episodeSegment.create({ data: { episodeId: frame.episodeId, orderVersion, position, role: seg.role, segmentKey: x.key, storyProjectId: seg.storyProjectId, candidateId: seg.candidateId, plannedSec: json(seg.plannedSec) } });
  }
  await db.episode.update({ where: { id: frame.episodeId }, data: { orderVersion } });
}

const PNG = async (color: string) => sharp({ create: { width: 1280, height: 720, channels: 3, background: color } }).png().toBuffer();

/** A small episode at Gate 2 without stories: the frame project, a READY cut with its FINAL judgement and its package (three variants, the last one dropped by the pays-off check), the channel connected. */
async function gate2Episode(s: Studio, o: { channel?: SayWhatChannel; connected?: boolean; judged?: 'row' | 'field' | false; packaged?: boolean; refreshToken?: string } = {}) {
  const channel = o.channel ?? (await seedSayWhatChannel(db));
  const frame = await db.project.create({ data: { slug: `frame-${uid()}`, title: 'The frame (test)', topic: 'A test episode', kind: 'EPISODE_FRAME', status: 'SCRIPT_DRAFT', channelId: channel.channelId, channelGuideId: channel.guideId, format: 'ANTHOLOGY' } });
  const episode = await db.episode.create({ data: { channelId: channel.channelId, channelGuideId: channel.guideId, frameProjectId: frame.id, status: 'QA', theme: 'Things that refused to behave', themeKey: `t-${uid()}`, storiesTarget: 3, storyCapUsd: 12, episodeCapUsd: 46, orderVersion: 1, createdBy: 'test' } });
  await db.project.update({ where: { id: frame.id }, data: { episodeId: episode.id } });
  const master = randomBytes(1024 * 1024 + 7);
  const cut = await readyCut(s, { episodeId: episode.id, frameProjectId: frame.id, master, judged: o.judged ?? 'row' });
  let variants: { layout: string; assetId: string; text: string; paysOff: boolean; reason: string }[] = [];
  if (o.packaged ?? true) {
    const colors = { 'subject-dominant': '#203040', 'mascot-reaction': '#402030', 'character-side': '#304020' };
    for (const [layout, color] of Object.entries(colors)) {
      const asset = await storedAsset(s, { projectId: frame.id, kind: 'IMAGE', bytes: await PNG(color), mimeType: 'image/png' });
      const paysOff = layout !== 'character-side';
      variants.push({ layout, assetId: asset.id, text: paysOff ? '41 DAYS BACKWARDS' : 'KEEPER VANISHED', paysOff, reason: paysOff ? 'It rests on S1:C002, which the episode says' : 'It cites S2:C006, which the episode never says' });
    }
    await db.videoPackage.create({ data: { projectId: frame.id, renderId: cut.id, episodeCutId: cut.id, titles: ['The town that lived 41 days backwards', 'Who kept the Saltrock light burning?'], description: 'Three true stories (test).', chapters: [], tags: ['true stories'], thumbnails: json(variants), thumbnailAssetId: variants[0]!.assetId, thumbnailText: variants[0]!.text } });
  } else variants = [];
  if (o.connected ?? true) await connect(channel.channelId, 'allowed', o.refreshToken);
  return { channel, frame, episode, cut, master, variants };
}

/** Gate 2's approval of a cut: the cut the owner saw, and what they chose. */
const approval = (cutId: string, chosen: Partial<EpisodeApproveInput> = {}): EpisodeApproveInput => ({ decision: 'APPROVE', cutId, ...chosen });

/**
 * The episode approved at Gate 2 with its upload held back: the platform's first answer is its quota, so the
 * publication waits (six hours), with its approval and the record of what was approved. Returns the publication's id.
 */
async function approvedAndWaiting(s: Studio, e: { episode: { id: string }; cut: { id: string } }, chosen: Partial<EpisodeApproveInput> = {}) {
  platform.quotaSessions = 1;
  const view = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, chosen), 'owner');
  await s.publisher.settled();
  expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: null });
  resetPlatform();
  return view.id;
}

/** The publication is due again now (as when its wait is over), as it was approved unless `data` changes it. */
const dueNow = (id: string, data: Prisma.PublicationUncheckedUpdateInput = {}) => db.publication.update({ where: { id }, data: { status: 'WAITING', notBefore: new Date(), error: null, ...data } });

// ── The scripted Packager ────────────────────────────────────────────────────

/** Five titles (two of them dishonest) and three thumbnails (the last one dishonest) for the Veldmoor, Saltrock and Orlen stories. */
const PACKAGE_ANSWER = {
  titles: [
    { text: 'The town that lived 41 days backwards', claimKeys: ['S1:C002'] },
    { text: 'The lighthouse keeper who vanished in 1911', claimKeys: ['S2:C006'] },
    { text: 'Who kept the Saltrock light burning?', claimKeys: ['S2:C001'] },
    { text: "Veldmoor's clock turned back for a hanged man", claimKeys: ['S1:C004'] },
    { text: 'The parrot who gave away the vault', claimKeys: ['S3:C005'] },
  ],
  lead: 'Three true stories of things that refused to behave, and of the people who lived with them.',
  summary: 'A clock that ran backwards, a lighthouse that stayed lit, and a parrot that knew too much: every one of them is on the record.',
  thumbnails: [
    { layout: 'subject-dominant', text: '19 NIGHTS ALONE', claimKeys: ['S2:C001'], story: 'S2', mascotPose: null },
    { layout: 'mascot-reaction', text: '41 DAYS BACKWARDS', claimKeys: ['S1:C002'], story: 'S1', mascotPose: 'shocked' },
    { layout: 'character-side', text: 'KEEPER VANISHED', claimKeys: ['S2:C006'], story: 'S2', mascotPose: 'presenting' },
  ],
  tags: ['true stories', 'strange history', 'say what'],
  notes: ['The backwards clock is the strongest image (test).'],
};

/** The cut's chapters as the assembler writes them: the transitions are their own entries. */
function cutChapters(frame: EpisodeFrameFixture) {
  const [s1, s2, s3] = frame.stories;
  return [
    { startMs: 0, title: 'Cold open', segmentKey: 'COLD_OPEN' },
    { startMs: 60_000, title: 'Introduction', segmentKey: 'INTRO' },
    { startMs: 120_000, title: s1!.story.title, segmentKey: 'S1' },
    { startMs: 420_000, title: 'T1', segmentKey: 'T1' },
    { startMs: 440_000, title: s2!.story.title, segmentKey: 'S2' },
    { startMs: 740_000, title: 'T2', segmentKey: 'T2' },
    { startMs: 760_000, title: s3!.story.title, segmentKey: 'S3' },
    { startMs: 1_060_000, title: 'Conclusion', segmentKey: 'CONCLUSION' },
  ];
}

/** A Saltrock claim the research verified but no script block cites: the episode never says it. */
async function unsaidClaim(frame: EpisodeFrameFixture) {
  await db.researchClaim.create({ data: { dossierId: frame.stories[1]!.dossierId, claimKey: 'C006', importance: 'SUPPORTING', statement: 'In 1911 the keeper of the Saltrock lighthouse vanished without a trace.', claimType: 'EVENT', verdict: 'ESTABLISHED', confidence: 'HIGH', sortOrder: 5 } });
}

async function packagerCalls(projectId: string) {
  const rows = await db.providerCall.findMany({ where: { projectId }, orderBy: { startedAt: 'asc' } });
  return rows.filter((r) => (r.request as { task?: string } | null)?.task === EPISODE_PACKAGE_TASK);
}

async function stored(s: Studio, assetId: string) {
  const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
  return s.storage.get(asset.storageKey);
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('an episode from its packaged cut to the platform', () => {
  it('packages the cut honestly, and on the owner’s approval streams its master to the platform: PUBLISHED', async () => {
    resetPlatform();
    const frame = await seedEpisodeFrame(db, { stories: 3 });
    const ai = new ScriptedAI({ ...frameMockFixtures(frame.stories), [EPISODE_PACKAGE_TASK]: PACKAGE_ANSWER });
    const s = studio({ ai, platform });
    await unsaidClaim(frame);
    await renderStories(s, frame);
    await registerPoses(s, frame.channel.channelId, ['shocked', 'presenting']);
    await writeFrame(frame, ai);
    const master = randomBytes(3 * 1024 * 1024 + 11);
    const cut = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master, chapters: cutChapters(frame), judged: 'field' });
    await connect(frame.channel.channelId);

    // ── The package ──
    const pkg = await s.packager.packageEpisode(frame.episodeId, cut.id);
    const calls = await packagerCalls(frame.frameProjectId);
    expect(calls).toHaveLength(1);
    // The Packager is shown only claims the episode says and the research verified.
    const prompt = ai.prompts(EPISODE_PACKAGE_TASK)[0]!;
    expect(prompt).toContain('S1:C002');
    expect(prompt).not.toContain('S2:C006');
    expect(prompt).not.toContain('S1:C004');

    // Titles: the two dishonest ones are dropped, each with why.
    expect(pkg.titles).toEqual(['The town that lived 41 days backwards', 'Who kept the Saltrock light burning?', 'The parrot who gave away the vault']);
    const row = await db.videoPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    expect(row).toMatchObject({ projectId: frame.frameProjectId, renderId: cut.id, episodeCutId: cut.id, providerCallId: calls[0]!.id });
    const items = (row.payOffCheck as { items: { kind: string; text: string; paysOff: boolean; reason: string }[] }).items;
    expect(items.find((i) => i.text.includes('vanished'))).toMatchObject({ paysOff: false, reason: expect.stringContaining('S2:C006, which the episode never says') });
    expect(items.find((i) => i.text.includes('hanged'))).toMatchObject({ paysOff: false, reason: expect.stringContaining('S1:C004, which the research marks MYTH') });

    // What the episode says is its claims and its scripts, not its stories' titles: their Title Case words are no names.
    const evidence = await loadEpisodeEvidence(db, cut, frame.frameProjectId);
    expect(frame.stories.map((x) => x.story.title)).toEqual(['The Clock That Ran Backwards', 'The Lighthouse That Stayed Lit', 'The Parrot Who Knew the Combination']);
    expect(['ran', 'lit', 'knew'].filter((w) => evidence.names.has(w))).toEqual([]);
    expect(['veldmoor', 'saltrock', 'orlen'].filter((w) => evidence.names.has(w))).toHaveLength(3);

    // Thumbnails: one per layout, composed and stored; the dishonest one is kept but never the default.
    const variants = row.thumbnails as { layout: string; assetId: string; text: string; paysOff: boolean; story: string; mascotPose: string | null }[];
    expect(variants.map((v) => [v.layout, v.text, v.paysOff, v.story, v.mascotPose])).toEqual([
      ['subject-dominant', '19 NIGHTS ALONE', true, 'S2', null],
      ['mascot-reaction', '41 DAYS BACKWARDS', true, 'S1', 'shocked'],
      ['character-side', 'KEEPER VANISHED', false, 'S2', 'presenting'],
    ]);
    expect(row.thumbnailAssetId).toBe(variants[0]!.assetId);
    for (const v of variants) expect(await sharp(await stored(s, v.assetId)).metadata()).toMatchObject({ width: 1280, height: 720, format: 'png' });
    expect((row.notes as string[]).join(' ')).not.toMatch(/key art|no video/);

    // Chapters: each transition folded into the story after it.
    const [s1, s2, s3] = frame.stories;
    expect(row.chapters).toEqual([
      { startMs: 0, title: 'Cold open' },
      { startMs: 60_000, title: 'Introduction' },
      { startMs: 120_000, title: s1!.story.title },
      { startMs: 420_000, title: s2!.story.title },
      { startMs: 740_000, title: s3!.story.title },
      { startMs: 1_060_000, title: 'Conclusion' },
    ]);
    expect(row.description).toContain('0:00 Cold open');
    for (const st of frame.stories) expect(row.description).toContain(st.story.title);
    expect(row.description).toContain('https://example.org/');
    const proposal = row.scheduleProposal as { publishAt: string; rule: string };
    expect(new Date(proposal.publishAt).getUTCHours()).toBe(17);
    expect(new Date(proposal.publishAt).getTime()).toBeGreaterThanOrEqual(Date.now() + 48 * 3_600_000 - 60_000);

    // Idempotent per cut: no second call.
    expect((await s.packager.packageEpisode(frame.episodeId, cut.id)).id).toBe(pkg.id);
    expect(await packagerCalls(frame.frameProjectId)).toHaveLength(1);

    // The package as Gate 2 shows it: the cut it is of, no shortfall, and the date proposed as of the reading (the
    // stored one ages: read ten days later, the proposal is ten days later).
    const shown = await s.packager.forEpisodeCut(cut.id);
    expect(shown).toMatchObject({ id: pkg.id, episodeCutId: cut.id, shortfall: null, titles: pkg.titles });
    expect(new Date(shown!.scheduleProposal!.publishAt).getUTCHours()).toBe(17);
    expect(Math.abs(new Date(shown!.scheduleProposal!.publishAt).getTime() - new Date(proposal.publishAt).getTime())).toBeLessThanOrEqual(24 * 3_600_000);
    const later = await s.packager.forEpisodeCut(cut.id, new Date(Date.now() + 10 * 24 * 3_600_000));
    expect(new Date(later!.scheduleProposal!.publishAt).getTime()).toBeGreaterThanOrEqual(Date.now() + 12 * 24 * 3_600_000 - 60_000);
    expect(new Date(later!.scheduleProposal!.publishAt).getUTCHours()).toBe(17);
    expect(await s.packager.forEpisodeCut(randomUUID())).toBeNull();

    // ── Gate 2: the owner picks the mascot thumbnail and confirms the proposed date ──
    const masterKey = (await db.mediaAsset.findUniqueOrThrow({ where: { id: cut.assetId! } })).storageKey;
    // Whether the master was already downloaded when each access token was asked for.
    const downloadedAtToken: boolean[] = [];
    platform.onRequest = (kind) => void (kind === 'token' && downloadedAtToken.push(s.streamed.includes(masterKey)));
    const view = await s.publisher.approveEpisode(frame.episodeId, approval(cut.id, { thumbnail: 'mascot-reaction', privacy: 'public', publishAt: proposal.publishAt }), 'owner');
    expect(view).toMatchObject({ projectId: frame.frameProjectId, renderId: cut.id, episodeCutId: cut.id, title: 'The town that lived 41 days backwards', privacy: 'public', publishAt: proposal.publishAt, approvedBy: 'owner' });
    await s.publisher.settled();

    const approvals = await db.approval.findMany({ where: { episodeCutId: cut.id } });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ projectId: frame.frameProjectId, gate: 'FINAL_VIDEO', decision: 'APPROVED', decidedBy: 'owner', renderId: null });
    expect((await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } })).status).toBe('APPROVED');
    expect((await db.episode.findUniqueOrThrow({ where: { id: frame.episodeId } })).status).toBe('APPROVED');
    expect(await db.videoPackage.findUniqueOrThrow({ where: { id: pkg.id } })).toMatchObject({ chosenThumbnail: 'mascot-reaction', thumbnailAssetId: variants[1]!.assetId, thumbnailText: '41 DAYS BACKWARDS' });

    // The upload: one session with the channel's metadata, then the master streamed in one PUT with its length.
    const [session] = platform.sessions();
    expect(session!.snippet).toMatchObject({ title: 'The town that lived 41 days backwards', categoryId: '27', defaultLanguage: 'en', tags: PACKAGE_ANSWER.tags });
    expect(session!.status).toMatchObject({ privacyStatus: 'private', publishAt: new Date(proposal.publishAt).toISOString(), selfDeclaredMadeForKids: false, containsSyntheticMedia: true });
    const sessionHeaders = platform.requests.find((r) => r.url.includes('uploadType=resumable'))!.init.headers as Record<string, string>;
    expect(sessionHeaders['x-upload-content-length']).toBe(String(master.byteLength));
    const [put] = platform.puts();
    expect(put!.init.body).not.toBeInstanceOf(Uint8Array);
    expect(put!.init).toMatchObject({ duplex: 'half', redirect: 'error' });
    expect(platform.received).toHaveLength(1);
    expect(platform.received[0]).toMatchObject({ bytes: master.byteLength, sha256: sha256(master) });
    expect(platform.received[0]!.headers['content-length']).toBe(String(master.byteLength));
    expect(platform.received[0]!.chunks).toBeGreaterThan(1);
    // The master was never read whole into memory.
    expect(s.gets).not.toContain(masterKey);
    // The chosen thumbnail was set.
    expect(platform.thumbnails).toHaveLength(1);
    expect(Buffer.from(platform.thumbnails[0]!.png).equals(Buffer.from(await stored(s, variants[1]!.assetId)))).toBe(true);
    // The access token is asked for before the master is downloaded (KI-990: a sign-in that lapsed is found at once),
    // and again when it is used: after the download (which can take long), and for the thumbnail (an upload can outlast
    // a token).
    expect(platform.requests.map((r) => r.kind)).toEqual(['token', 'token', 'session', 'put', 'token', 'thumbnail']);
    expect(downloadedAtToken).toEqual([false, true, true]);

    const publication = await db.publication.findFirstOrThrow({ where: { episodeCutId: cut.id } });
    expect(publication).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', thumbnailSet: true, error: null, packageId: pkg.id });
    // What Gate 2 approved is on record with the publication, and the approval says it in words.
    expect(await approvedEpisodePublication(db, publication)).toEqual({
      publicationId: publication.id,
      episodeCutId: cut.id,
      packageId: pkg.id,
      title: 'The town that lived 41 days backwards',
      thumbnail: { layout: 'mascot-reaction', assetId: variants[1]!.assetId, text: '41 DAYS BACKWARDS' },
      description: row.description,
      tags: PACKAGE_ANSWER.tags,
      privacy: 'public',
      publishAt: new Date(proposal.publishAt).toISOString(),
      approvedBy: 'owner',
      // The master's file as it was approved, the account it goes to, and no earlier upload to look into.
      master: { assetId: cut.assetId, sizeBytes: master.byteLength, checksumSha256: sha256(master) },
      account: { externalChannelId: 'UC-test', externalTitle: 'Say What? (test)' },
      checkedNoCopy: null,
    });
    expect(approvals[0]!.notes).toBe(`Approved for publishing: "The town that lived 41 days backwards", the mascot-reaction thumbnail, public, public at ${new Date(proposal.publishAt).toISOString()}`);
  });

  it('repairs a package once when too few options pay off, and asks again after a PACKAGE send-back; else an earlier cut’s options are re-checked and reused', async () => {
    resetPlatform();
    const frame = await seedEpisodeFrame(db, { stories: 3 });
    // The first answer: one honest title, two dishonest ones, and an honest one that cites a key that is no claim.
    const miskeyed = { text: PACKAGE_ANSWER.titles[2]!.text, claimKeys: ['S2:C099'] };
    const thin = { ...PACKAGE_ANSWER, titles: [PACKAGE_ANSWER.titles[0]!, PACKAGE_ANSWER.titles[1]!, PACKAGE_ANSWER.titles[3]!, miskeyed] };
    // The repair repeats the miskeyed title with the claim it rests on, and adds one.
    const repair = { ...PACKAGE_ANSWER, titles: [PACKAGE_ANSWER.titles[2]!, PACKAGE_ANSWER.titles[4]!], thumbnails: [{ layout: 'character-side', text: 'THE PARROT REPEATED', claimKeys: ['S3:C002'], story: 'S3', mascotPose: 'presenting' }] };
    const ai = new ScriptedAI(frameMockFixtures(frame.stories), { [EPISODE_PACKAGE_TASK]: [thin, repair] });
    const s = studio({ ai, platform });
    await unsaidClaim(frame);
    await renderStories(s, frame);
    await registerPoses(s, frame.channel.channelId, ['shocked', 'presenting']);
    await writeFrame(frame, ai);

    // Cut v1 was sent back for its package; v2 is packaged afresh, told why.
    const v1 = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), chapters: cutChapters(frame) });
    await db.episodeCut.update({ where: { id: v1.id }, data: { status: 'REJECTED', rejectedBy: 'judge', rejectionReason: 'The titles promise more than the stories deliver (test).', rejectionTarget: ['PACKAGE'] } });
    const v2 = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), version: 2, chapters: cutChapters(frame) });
    const p2 = await s.packager.packageEpisode(frame.episodeId, v2.id);
    const prompts = ai.prompts(EPISODE_PACKAGE_TASK);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('The titles promise more than the stories deliver (test).');
    // The repair is told what was dropped and why.
    expect(prompts[1]).toContain('The lighthouse keeper who vanished in 1911');
    expect(prompts[1]).toContain('S2:C006, which the episode never says');
    expect(prompts[1]).toContain('S2:C099, which is no claim of the cut');
    // The repair may correct an option's claim keys: the title dropped for its key pays off with the right one.
    expect(p2.titles).toEqual(['The town that lived 41 days backwards', 'Who kept the Saltrock light burning?', 'The parrot who gave away the vault']);
    const r2 = await db.videoPackage.findUniqueOrThrow({ where: { id: p2.id } });
    expect((r2.payOffCheck as { items: { text: string; paysOff: boolean; claimKeys: string[]; round: number }[] }).items.filter((i) => i.text === miskeyed.text).map((i) => [i.paysOff, i.claimKeys, i.round])).toEqual([
      [true, ['S2:C001'], 2],
      [false, ['S2:C099'], 1],
    ]);
    expect(p2.defaultTitle).toBe('The town that lived 41 days backwards');
    // One repair at most: two calls in all.
    const calls = await packagerCalls(frame.frameProjectId);
    expect(calls).toHaveLength(2);
    expect((r2.payOffCheck as { episode: { repairCallId: string; shortfall: unknown } }).episode).toMatchObject({ repairCallId: calls[1]!.id, shortfall: null });
    // The repair's thumbnail replaces the dropped one in its layout.
    expect((r2.thumbnails as { layout: string; text: string; paysOff: boolean }[]).map((v) => [v.layout, v.text, v.paysOff])).toEqual([
      ['subject-dominant', '19 NIGHTS ALONE', true],
      ['mascot-reaction', '41 DAYS BACKWARDS', true],
      ['character-side', 'THE PARROT REPEATED', true],
    ]);

    // Cut v3 after a segment fix (not the package): v2's options are re-checked and reused, with no call.
    await db.episodeCut.update({ where: { id: v2.id }, data: { status: 'REJECTED', rejectedBy: 'owner', rejectionReason: 'The S2 picture is too dark (test).', rejectionTarget: ['S2'] } });
    const v3 = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), version: 3, chapters: cutChapters(frame) });
    const p3 = await s.packager.packageEpisode(frame.episodeId, v3.id);
    expect(await packagerCalls(frame.frameProjectId)).toHaveLength(2);
    expect(p3.titles).toEqual(p2.titles);
    const r3 = await db.videoPackage.findUniqueOrThrow({ where: { id: p3.id } });
    expect((r3.payOffCheck as { episode: { reusedFrom: string } }).episode.reusedFrom).toBe(p2.id);
    expect(r3).toMatchObject({ episodeCutId: v3.id, providerCallId: null });
  });
});

describe('an episode that opens on its title (SW-033)', () => {
  it('is packaged and published under the title it opens on: the one title offered, "Intro" its first chapter, any other title refused at Gate 2', async () => {
    resetPlatform();
    const frame = await seedEpisodeFrame(db, { stories: 3, titleFlash: true });
    const spoken = 'Things that refused to behave';
    const ai = new ScriptedAI({ ...frameMockFixtures(frame.stories), [EPISODE_PACKAGE_TASK]: PACKAGE_ANSWER });
    const s = studio({ ai, platform });
    await renderStories(s, frame);
    await registerPoses(s, frame.channel.channelId, ['shocked', 'presenting']);
    await writeFrame(frame, ai);
    const chapters = [
      { startMs: 0, title: 'Cold open', segmentKey: 'COLD_OPEN' },
      { startMs: 4_000, title: 'Introduction', segmentKey: 'INTRO' },
      ...cutChapters(frame)
        .slice(2)
        .map((c) => ({ ...c, startMs: c.startMs - 96_000 })),
    ];
    const cut = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(64 * 1024), chapters, judged: 'field' });
    await connect(frame.channel.channelId);

    // The Packager is told the title is fixed; its own titles are recorded, not offered.
    const pkg = await s.packager.packageEpisode(frame.episodeId, cut.id);
    const prompt = ai.prompts(EPISODE_PACKAGE_TASK)[0]!;
    expect(prompt).toContain(`THE TITLE (fixed): "${spoken}". The episode opens on it, read aloud, and is published under it.`);
    expect(prompt).not.toContain('COLD OPEN (what the viewer hears first)');
    expect(pkg).toMatchObject({ titles: [spoken], defaultTitle: spoken, chosenTitle: null });
    const row = await db.videoPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    const check = row.payOffCheck as { items: { kind: string; text: string; paysOff: boolean; reason: string; claimKeys: string[] }[]; episode: { spokenTitle: string; shortfall: string | null } };
    expect(check.episode).toMatchObject({ spokenTitle: spoken, shortfall: null });
    const titles = check.items.filter((i) => i.kind === 'title');
    expect(titles[0]).toEqual(expect.objectContaining({ text: spoken, paysOff: true, reason: SPOKEN_TITLE_REASON, claimKeys: [] }));
    expect(titles.slice(1).map((t) => t.text)).toEqual(PACKAGE_ANSWER.titles.map((t) => t.text));
    for (const t of titles.slice(1)) expect(t).toMatchObject({ paysOff: false, reason: expect.stringMatching(new RegExp(`^Not offered: the episode opens on its title, "${spoken}", and is published under it`)) });
    // The check still reads the Packager's titles: a dishonest one says why it would have been dropped too.
    expect(titles.find((t) => t.text.includes('vanished'))!.reason).toMatch(/\(the check also dropped it: .*S2:C006/);
    // The thumbnails are checked and offered as for any episode.
    expect((row.thumbnails as { paysOff: boolean }[]).filter((v) => v.paysOff).length).toBeGreaterThan(0);

    // One opening chapter, "Intro" at 0:00, for the title flash and the intro.
    const [s1, s2, s3] = frame.stories;
    expect(row.chapters).toEqual([
      { startMs: 0, title: 'Intro' },
      { startMs: 24_000, title: s1!.story.title },
      { startMs: 324_000, title: s2!.story.title },
      { startMs: 644_000, title: s3!.story.title },
      { startMs: 964_000, title: 'Conclusion' },
    ]);
    expect(row.description).toContain('Chapters\n0:00 Intro\n0:24 ');

    // The Judge's FINAL digest says how the episode opens, and that its one title is the spoken one.
    const { digest } = await buildFinalDigest(db, cut.id);
    expect(digest).toContain(`## The opening\nA title flash: the episode opens on its title, read aloud ("${spoken}"), and is published under it.`);
    expect(digest).not.toContain('## Cold-open teases');
    expect(digest).toContain(`- title (spoken: the episode opens on it, the theme approved at Gate 1): "${spoken}"`);

    // Gate 2 sees the one title, fixed, and no shortfall.
    const shown = await s.packager.forEpisodeCut(cut.id);
    expect(shown).toMatchObject({ spokenTitle: spoken, shortfall: null, titles: [spoken], defaultTitle: spoken });
    // Another title is refused, in plain words, before anything is recorded; the same words pass.
    await expect(s.packager.chooseTitle(pkg.id, 'The town that lived 41 days backwards')).rejects.toThrow(ConflictError);
    await expect(s.packager.chooseTitle(pkg.id, 'The town that lived 41 days backwards')).rejects.toThrow(`The episode opens on its title, read aloud: "${spoken}". It is published under that title, so it cannot go out as "The town that lived 41 days backwards"`);
    expect((await s.packager.chooseTitle(pkg.id, ` ${spoken} `)).chosenTitle).toBe(` ${spoken} `);
    await db.videoPackage.update({ where: { id: pkg.id }, data: { chosenTitle: null } });
    const service = new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 15, publisher: s.publisher });
    await expect(service.decideFinal(frame.episodeId, approval(cut.id, { title: 'The town that lived 41 days backwards' }), 'owner')).rejects.toThrow(ConflictError);
    expect(await db.approval.count({ where: { episodeCutId: cut.id } })).toBe(0);
    expect(await db.publication.count({ where: { episodeCutId: cut.id } })).toBe(0);

    // Approved with no title: it goes out under the title it opens on.
    const d = await service.decideFinal(frame.episodeId, approval(cut.id, {}), 'owner');
    if (d.decision !== 'APPROVE') throw new Error('not an approval');
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: d.publication.id } })).toMatchObject({ status: 'PUBLISHED', title: spoken });
    expect(platform.sessions().at(-1)!.snippet).toMatchObject({ title: spoken });
  });
});

describe("the presenter on an episode's thumbnails", () => {
  it("is drawn only from the channel's own approved, unaltered vector files: never one awaiting approval, one whose bytes changed, or another channel's", async () => {
    resetPlatform();
    const frame = await seedEpisodeFrame(db, { stories: 3 });
    const honest = { ...PACKAGE_ANSWER, thumbnails: [PACKAGE_ANSWER.thumbnails[0]!, PACKAGE_ANSWER.thumbnails[1]!, { layout: 'character-side', text: 'THE PARROT REPEATED', claimKeys: ['S3:C002'], story: 'S3', mascotPose: 'presenting' }] };
    const ai = new ScriptedAI({ ...frameMockFixtures(frame.stories), [EPISODE_PACKAGE_TASK]: honest });
    const s = studio({ ai, platform });
    await writeFrame(frame, ai);
    // The channel's own files: "shocked" registered ahead of the owner's approval; "presenting" stored with other bytes than were registered.
    await registerPoses(s, frame.channel.channelId, ['shocked'], { approval: 'awaiting-owner' });
    await registerPoses(s, frame.channel.channelId, ['presenting'], { checksum: sha256(Buffer.from('the bytes that were registered')) });
    // Another channel has both poses approved and intact: they are that channel's, not this one's.
    const elsewhere = await seedSayWhatChannel(db);
    const theirs = await registerPoses(s, elsewhere.channelId, ['shocked', 'presenting']);
    const cut = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), chapters: cutChapters(frame) });

    const pkg = await s.packager.packageEpisode(frame.episodeId, cut.id);
    const row = await db.videoPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    // The layout that is the presenter is not drawn at all; the one that only adds the presenter is drawn without it.
    expect((row.thumbnails as { layout: string; mascotPose: string | null; paysOff: boolean }[]).map((v) => [v.layout, v.mascotPose, v.paysOff])).toEqual([
      ['subject-dominant', null, true],
      ['character-side', null, true],
    ]);
    expect(row.skippedLayouts).toEqual([{ layout: 'mascot-reaction', reason: 'The "shocked" pose awaits the owner\'s approval' }]);
    expect((row.notes as string[]).join('\n')).toContain('The character-side thumbnail is drawn without the presenter: The "presenting" pose\'s stored file does not match its registered checksum, so it is not drawn');
    for (const key of theirs) expect(s.gets).not.toContain(key);
    const drawn = await db.mediaAsset.findMany({ where: { projectId: frame.frameProjectId, metadata: { path: ['episodeCutId'], equals: cut.id } } });
    expect(drawn.map((a) => (a.metadata as { mascotPose: string | null }).mascotPose)).toEqual([null, null]);
  });
});

describe("an earlier cut's package under another running order", () => {
  it('is never read by its keys: other stories are packaged afresh, the same stories in another order are found again by their claims', async () => {
    resetPlatform();
    const frame = await seedEpisodeFrame(db, { stories: 3 });
    // Cut v1 (the clock, the lighthouse, the parrot) is sold by the lighthouse: S2.
    const first = {
      ...PACKAGE_ANSWER,
      titles: [
        { text: 'The light that nobody was there to keep', claimKeys: ['S2:C002'] },
        { text: 'The beam that turned on time with nobody home', claimKeys: ['S2:C002'] },
        { text: 'The town that lived 41 days backwards', claimKeys: ['S1:C002'] },
      ],
      thumbnails: [{ layout: 'subject-dominant', text: 'NOBODY WAS HOME', claimKeys: ['S2:C002'], story: 'S2', mascotPose: null }],
    };
    // Cut v2 (the clock, the parrot): the Packager's answer for those two stories.
    const second = {
      ...PACKAGE_ANSWER,
      titles: [
        { text: 'The town that lived 41 days backwards', claimKeys: ['S1:C002'] },
        { text: 'The parrot who gave away the vault', claimKeys: ['S2:C005'] },
        { text: 'The bank that kept a parrot called Admiral', claimKeys: ['S2:C001'] },
      ],
      summary: 'A clock that ran backwards and a parrot that knew too much: both are on the record.',
      thumbnails: [{ layout: 'subject-dominant', text: 'THE PARROT REPEATED', claimKeys: ['S2:C002'], story: 'S2', mascotPose: null }],
    };
    const ai = new ScriptedAI(frameMockFixtures(frame.stories), { [EPISODE_PACKAGE_TASK]: [first, second] });
    const s = studio({ ai, platform });
    await writeFrame(frame, ai);
    const cutOf = (version: number) => readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), version, orderVersion: version });
    const optionsOf = async (packageId: string) => {
      const row = await db.videoPackage.findUniqueOrThrow({ where: { id: packageId } });
      return { row, ...(row.payOffCheck as unknown as { items: { kind: string; text: string; paysOff: boolean; reason: string; claimKeys: string[]; story: string | null; claimRefs: { key: string; claimId: string; storyProjectId: string }[] }[]; episode: { reusedFrom: string | null; orderVersion: number; stories: { key: string; projectId: string }[] } }) };
    };
    const [clock, lighthouse, parrot] = frame.stories;

    const v1 = await cutOf(1);
    const p1 = await s.packager.packageEpisode(frame.episodeId, v1.id);
    expect(p1.titles).toEqual(first.titles.map((t) => t.text));
    const o1 = await optionsOf(p1.id);
    expect(o1.episode).toMatchObject({ orderVersion: 1, stories: [{ key: 'S1', projectId: clock!.projectId }, { key: 'S2', projectId: lighthouse!.projectId }, { key: 'S3', projectId: parrot!.projectId }] });
    expect(o1.items[0]!.claimRefs).toEqual([{ key: 'S2:C002', claimId: lighthouse!.claimIds.C002, storyProjectId: lighthouse!.projectId }]);

    // The lighthouse is dropped: in running order v2, S2 is the parrot. S2:C002 is now a claim of the parrot's, verified
    // and said, so v1's lighthouse titles would pass a check by their keys. They are not carried: a new call.
    await db.episodeCut.update({ where: { id: v1.id }, data: { status: 'REJECTED', rejectedBy: 'owner', rejectionReason: 'The lighthouse story does not hold up (test).', rejectionTarget: ['S2'] } });
    await reorder(frame, 2, ['S1', 'S3']);
    const v2 = await cutOf(2);
    const p2 = await s.packager.packageEpisode(frame.episodeId, v2.id);
    expect(await packagerCalls(frame.frameProjectId)).toHaveLength(2);
    expect(ai.prompts(EPISODE_PACKAGE_TASK)[1]).toContain('- S2: The Parrot Who Knew the Combination');
    expect(ai.prompts(EPISODE_PACKAGE_TASK)[1]).not.toContain('Lighthouse');
    expect(p2.titles).toEqual(second.titles.map((t) => t.text));
    const o2 = await optionsOf(p2.id);
    expect(o2.episode).toMatchObject({ reusedFrom: null, orderVersion: 2 });
    expect(o2.items.map((i) => i.text).filter((t) => /light|beam|nobody/i.test(t))).toEqual([]);
    expect(o2.row.description).not.toContain('lighthouse');
    expect((o2.row.thumbnails as { text: string; story: string; paysOff: boolean }[]).map((v) => [v.text, v.story, v.paysOff])).toEqual([['THE PARROT REPEATED', 'S2', true]]);

    // Running order v3 tells the same two stories the other way round (the parrot S1, the clock S2): v2's options are
    // carried with no call, each under this cut's keys for the claims it rested on. One option rests on a claim that is
    // gone (as after new research): it is lost, never checked against what its old key means now.
    const admiral = o2.items.findIndex((i) => i.text.includes('Admiral'));
    const tampered = o2.items.map((i, n) => (n === admiral ? { ...i, claimRefs: [{ ...i.claimRefs[0]!, claimId: randomUUID() }] } : i));
    await db.videoPackage.update({ where: { id: p2.id }, data: { payOffCheck: json({ ...(o2.row.payOffCheck as object), items: tampered }) } });
    await db.episodeCut.update({ where: { id: v2.id }, data: { status: 'REJECTED', rejectedBy: 'owner', rejectionReason: 'The parrot should open the episode (test).', rejectionTarget: ['S1'] } });
    await reorder(frame, 3, ['S3', 'S1']);
    const v3 = await cutOf(3);
    const p3 = await s.packager.packageEpisode(frame.episodeId, v3.id);
    expect(await packagerCalls(frame.frameProjectId)).toHaveLength(2);
    expect(p3.titles).toEqual(['The town that lived 41 days backwards', 'The parrot who gave away the vault']);
    const o3 = await optionsOf(p3.id);
    expect(o3.episode).toMatchObject({ reusedFrom: p2.id, orderVersion: 3, stories: [{ key: 'S1', projectId: parrot!.projectId }, { key: 'S2', projectId: clock!.projectId }] });
    expect(o3.items.map((i) => [i.kind, i.text, i.paysOff, i.claimKeys, i.story])).toEqual([
      ['title', 'The town that lived 41 days backwards', true, ['S2:C002'], null],
      ['title', 'The parrot who gave away the vault', true, ['S1:C005'], null],
      ['thumbnail', 'THE PARROT REPEATED', true, ['S1:C002'], 'S1'],
      ['title', 'The bank that kept a parrot called Admiral', false, [], null],
    ]);
    expect(o3.items[0]!.claimRefs).toEqual([{ key: 'S2:C002', claimId: clock!.claimIds.C002, storyProjectId: clock!.projectId }]);
    expect(o3.items[3]!.reason).toMatch(/rested on S2:C001 of cut v2, and S2:C001 is no claim of this cut's stories/);
    expect((o3.row.thumbnails as { text: string; story: string; paysOff: boolean }[]).map((v) => [v.text, v.story, v.paysOff])).toEqual([['THE PARROT REPEATED', 'S1', true]]);
  });
});

describe('one package per cut, paid for once', () => {
  it('joins a run in flight, refuses while another process pays, and stores one package when two runs both get through', async () => {
    resetPlatform();
    const frame = await seedEpisodeFrame(db, { stories: 3 });
    const ai = new ScriptedAI({ ...frameMockFixtures(frame.stories), [EPISODE_PACKAGE_TASK]: PACKAGE_ANSWER });
    const s = studio({ ai, platform });
    await writeFrame(frame, ai);
    const v1 = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024) });

    // The Packager's call is held open.
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const calling = new Promise<void>((resolve) => (entered = resolve));
    ai.onCall = async (task) => {
      if (task !== EPISODE_PACKAGE_TASK) return;
      entered();
      await held;
    };
    const first = s.packager.packageEpisode(frame.episodeId, v1.id);
    const joined = s.packager.packageEpisode(frame.episodeId, v1.id);
    await calling;
    // Another process (its own Packager on the same database) is refused while that call is in flight, and pays nothing.
    const other = studio({ ai, platform });
    const refused = await other.packager.packageEpisode(frame.episodeId, v1.id).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as Error).message).toMatch(/Cut v1 is being packaged by another run/);
    release();
    const [a, b] = await Promise.all([first, joined]);
    expect(a.id).toBe(b.id);
    expect(await db.videoPackage.count({ where: { episodeCutId: v1.id } })).toBe(1);
    expect(await packagerCalls(frame.frameProjectId)).toHaveLength(1);
    expect(ai.prompts(EPISODE_PACKAGE_TASK)).toHaveLength(1);
    // Stored: the other process reads it.
    expect((await other.packager.packageEpisode(frame.episodeId, v1.id)).id).toBe(a.id);

    // Two runs that both got through (the refusal is a look at the ledger, not a lock): another run stores the cut's
    // package while this one's call is in flight. Under the cut's lock this run finds it and returns it.
    await db.episodeCut.update({ where: { id: v1.id }, data: { status: 'REJECTED', rejectedBy: 'judge', rejectionReason: 'The titles are flat (test).', rejectionTarget: ['PACKAGE'] } });
    const v2 = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), version: 2 });
    let theirs = '';
    ai.onCall = async (task) => {
      if (task === EPISODE_PACKAGE_TASK) theirs = (await db.videoPackage.create({ data: { projectId: frame.frameProjectId, renderId: v2.id, episodeCutId: v2.id, titles: ['Stored first (test)'], description: 'd', chapters: [], tags: [] } })).id;
    };
    const mine = await s.packager.packageEpisode(frame.episodeId, v2.id);
    expect(mine).toMatchObject({ id: theirs, titles: ['Stored first (test)'] });
    expect(await db.videoPackage.count({ where: { episodeCutId: v2.id } })).toBe(1);
    // The thumbnails this run composed are removed with it.
    expect(await db.mediaAsset.count({ where: { projectId: frame.frameProjectId, metadata: { path: ['episodeCutId'], equals: v2.id } } })).toBe(0);
    expect(await db.mediaAsset.count({ where: { projectId: frame.frameProjectId, metadata: { path: ['episodeCutId'], equals: v1.id } } })).toBeGreaterThan(0);

    // Two processes at the same moment, nothing held open and no caller's lease: one pays, once. The other is refused
    // (the first's call is its claim on the cut, also once answered, until its package is stored).
    ai.onCall = null;
    const nextCut = async (version: number, before: string) => {
      await db.episodeCut.update({ where: { id: before }, data: { status: 'REJECTED', rejectedBy: 'judge', rejectionReason: 'The titles are flat (test).', rejectionTarget: ['PACKAGE'] } });
      return readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), version });
    };
    const v3 = await nextCut(3, v2.id);
    const paidBefore = (await packagerCalls(frame.frameProjectId)).length;
    const runs = await Promise.allSettled([s.packager.packageEpisode(frame.episodeId, v3.id), other.packager.packageEpisode(frame.episodeId, v3.id)]);
    const packaged = runs.flatMap((r) => (r.status === 'fulfilled' ? [r.value.id] : []));
    const refusals = runs.flatMap((r) => (r.status === 'rejected' ? [r.reason as Error] : []));
    expect(packaged.length).toBeGreaterThanOrEqual(1);
    expect(new Set(packaged).size).toBe(1);
    for (const r of refusals) {
      expect(r).toBeInstanceOf(ConflictError);
      expect(r.message).toMatch(/Cut v3 is being packaged by another run/);
    }
    expect(await packagerCalls(frame.frameProjectId)).toHaveLength(paidBefore + 1);
    expect(await db.videoPackage.count({ where: { episodeCutId: v3.id } })).toBe(1);
    expect((await other.packager.packageEpisode(frame.episodeId, v3.id)).id).toBe(packaged[0]);
    expect((await s.packager.packageEpisode(frame.episodeId, v3.id)).id).toBe(packaged[0]);
    expect(await packagerCalls(frame.frameProjectId)).toHaveLength(paidBefore + 1);

    // A run that paid and then stopped (its call answered, no package stored) holds the cut for the lease, no longer.
    const v4 = await nextCut(4, v3.id);
    const dead = await db.providerCall.create({ data: { projectId: frame.frameProjectId, kind: 'AI', provider: 'mock', operation: 'generateObject', isMock: true, status: 'SUCCEEDED', request: { task: EPISODE_PACKAGE_TASK, episodeCutId: v4.id, round: 1 } } });
    await expect(s.packager.packageEpisode(frame.episodeId, v4.id)).rejects.toThrow(/Cut v4 is being packaged by another run.*or after .* if that run stopped/);
    expect(await db.videoPackage.count({ where: { episodeCutId: v4.id } })).toBe(0);
    await db.providerCall.update({ where: { id: dead.id }, data: { startedAt: new Date(Date.now() - EPISODE_PACKAGING_LEASE_MS - 1000) } });
    const p4 = await s.packager.packageEpisode(frame.episodeId, v4.id);
    expect(await db.videoPackage.count({ where: { episodeCutId: v4.id } })).toBe(1);
    expect((await db.videoPackage.findUniqueOrThrow({ where: { id: p4.id } })).providerCallId).not.toBe(dead.id);
  });
});

describe('a packaging run that fails after composing its thumbnails', () => {
  it('removes them: no thumbnail is left that no package names', async () => {
    resetPlatform();
    const frame = await seedEpisodeFrame(db, { stories: 3 });
    const ai = new ScriptedAI({ ...frameMockFixtures(frame.stories), [EPISODE_PACKAGE_TASK]: PACKAGE_ANSWER });
    const s = studio({ ai, platform });
    await writeFrame(frame, ai);
    const v1 = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024) });
    const thumbnails = () => db.mediaAsset.findMany({ where: { projectId: frame.frameProjectId, metadata: { path: ['episodeCutId'], equals: v1.id } } });
    // The database fails once after the thumbnails were composed and stored (the sources are read after them).
    let composed: { storageKey: string }[] = [];
    let failOnce = true;
    const flaky = new Proxy(db, {
      get(target, prop) {
        if (prop === 'source')
          return new Proxy(target.source, {
            get(st, sp) {
              if (sp === 'findMany')
                return async (args: unknown) => {
                  if (failOnce) {
                    failOnce = false;
                    composed = await thumbnails();
                    throw new Error('Connection terminated unexpectedly (test)');
                  }
                  return (st.findMany as (a: unknown) => unknown)(args);
                };
              const v = Reflect.get(st, sp, st) as unknown;
              return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(st) : v;
            },
          });
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    const failing = new Packager({ db: flaky, providers: s.providers });
    await expect(failing.packageEpisode(frame.episodeId, v1.id)).rejects.toThrow('Connection terminated unexpectedly (test)');
    expect(composed.length).toBeGreaterThan(0);
    // Nothing of the failed run is left: neither the rows nor the stored files.
    expect(await db.videoPackage.count({ where: { episodeCutId: v1.id } })).toBe(0);
    expect(await thumbnails()).toEqual([]);
    for (const t of composed) await expect(s.storage.get(t.storageKey)).rejects.toThrow(/not found/);

    // Once the failed run's claim on the cut is over, the cut is packaged; every thumbnail left is its package's.
    await db.providerCall.updateMany({ where: { projectId: frame.frameProjectId }, data: { startedAt: new Date(Date.now() - EPISODE_PACKAGING_LEASE_MS - 1000) } });
    const pkg = await s.packager.packageEpisode(frame.episodeId, v1.id);
    const named = ((await db.videoPackage.findUniqueOrThrow({ where: { id: pkg.id } })).thumbnails as { assetId: string }[]).map((v) => v.assetId).sort();
    expect(named.length).toBeGreaterThan(0);
    expect((await thumbnails()).map((t) => t.id).sort()).toEqual(named);
  });
});

describe('Gate 2 for an episode (approveEpisode)', () => {
  it('refuses what is not ready to publish, recording nothing', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const approve = (input: Record<string, unknown> = {}) => s.publisher.approveEpisode(e.episode.id, { ...approval(e.cut.id), ...input }, 'owner');
    const refused = async (input: Record<string, unknown>, message: RegExp, arrange?: () => Promise<unknown>, undo?: () => Promise<unknown>) => {
      await arrange?.();
      const err = await approve(input).catch((x: unknown) => x);
      expect(err, String(message)).toBeInstanceOf(ConflictError);
      expect((err as Error).message).toMatch(message);
      await undo?.();
    };

    await expect(s.publisher.approveEpisode(e.episode.id, {} as never, 'owner')).rejects.toThrow();
    await expect(s.publisher.approveEpisode(randomUUID(), approval(e.cut.id), 'owner')).rejects.toThrow(/Episode/);
    await refused({}, /not awaiting approval/, () => db.episode.update({ where: { id: e.episode.id }, data: { status: 'QA' } }), () => db.episode.update({ where: { id: e.episode.id }, data: { status: 'AWAITING_APPROVAL' } }));
    await refused({}, /only a READY cut/, () => db.episodeCut.update({ where: { id: e.cut.id }, data: { status: 'ASSEMBLING' } }), () => db.episodeCut.update({ where: { id: e.cut.id }, data: { status: 'READY' } }));
    await refused({}, /no FINAL judgement/, () => db.judgement.deleteMany({ where: { artifactId: e.cut.id } }), () => db.judgement.create({ data: { projectId: e.frame.id, gate: 'EPISODE_FINAL', artifactKind: 'episode_cut', artifactId: e.cut.id, verdict: 'ESCALATE', summary: 'Too large to judge (test).', rubricVersion: 'test', rubric: {}, autonomyLevel: 'L1', precheck: true } }));
    await refused({}, /not connected/, () => db.channelConnection.update({ where: { channelId: e.channel.channelId }, data: { status: 'ERROR' } }), () => db.channelConnection.update({ where: { channelId: e.channel.channelId }, data: { status: 'CONNECTED' } }));
    await refused({}, /over 15 minutes/, () => db.channelConnection.update({ where: { channelId: e.channel.channelId }, data: { longUploads: null } }), () => db.channelConnection.update({ where: { channelId: e.channel.channelId }, data: { longUploads: 'allowed' } }));
    await refused({ thumbnail: 'character-side' }, /failed the pays-off check/);
    await refused({ thumbnail: 'split-screen' }, /no "split-screen" thumbnail/);
    await refused({ publishAt: new Date(Date.now() - 60_000).toISOString() }, /in the past/);
    // An archived episode is not approved (the decision would be recorded, and the upload then refused).
    const archived = (archivedAt: Date | null) => () => db.project.update({ where: { id: e.frame.id }, data: { archivedAt } });
    await refused({}, /The episode's frame project is archived: an archived episode is not approved for publishing/, archived(new Date()), archived(null));
    // A master that could not be pinned is not approved: its row needs its size and its checksum.
    const masterRow = (data: Prisma.MediaAssetUncheckedUpdateInput) => () => db.mediaAsset.update({ where: { id: e.cut.assetId! }, data });
    const asStored = masterRow({ sizeBytes: BigInt(e.master.byteLength), checksumSha256: sha256(e.master) });
    await refused({}, /^Cut v1's master has no checksum on record, so the file that is approved could not be told from another: assemble the cut again$/, masterRow({ checksumSha256: null }), asStored);
    await refused({}, /^Cut v1's master has no size on record, so the file that is approved could not be told from another/, masterRow({ sizeBytes: null }), asStored);
    await refused({}, /^Cut v1's master has no size and no checksum on record/, masterRow({ sizeBytes: null, checksumSha256: null }), asStored);
    // The approval is of the cut the owner saw: never of a cut made meanwhile, nor of a cut that is not this episode's.
    await refused({}, /Cut v1 is no longer the episode's newest \(v2 is\): look at cut v2/, () => db.episodeCut.create({ data: { episodeId: e.episode.id, version: 2, orderVersion: 1, status: 'READY', manifest: {}, manifestHash: `test-${uid()}`, chapters: [] } }), () => db.episodeCut.deleteMany({ where: { episodeId: e.episode.id, version: 2 } }));
    await refused({ cutId: randomUUID() }, /names a cut that is not this episode's: its newest is cut v1/);
    await expect(approve({ cutId: undefined })).rejects.toThrow();
    // A cut whose duration is not on record counts as long: an episode always runs over 15 minutes.
    const noDuration = async (durationMs: number | null, longUploads: string | null) => {
      await db.episodeCut.update({ where: { id: e.cut.id }, data: { durationMs } });
      await db.mediaAsset.update({ where: { id: e.cut.assetId! }, data: { durationMs } });
      await db.channelConnection.update({ where: { channelId: e.channel.channelId }, data: { longUploads } });
    };
    await refused({}, /duration is not on record \(an episode runs over 15 minutes\) and the account is not allowed long uploads/, () => noDuration(null, null), () => noDuration(EPISODE_MS, 'allowed'));
    const pkg = await db.videoPackage.findFirstOrThrow({ where: { episodeCutId: e.cut.id } });
    await refused({}, /No thumbnail paid off/, () => db.videoPackage.update({ where: { id: pkg.id }, data: { thumbnailAssetId: e.variants[2]!.assetId } }), () => db.videoPackage.update({ where: { id: pkg.id }, data: { thumbnailAssetId: e.variants[0]!.assetId } }));
    await refused({}, /No title paid off/, () => db.videoPackage.update({ where: { id: pkg.id }, data: { titles: [] } }), () => db.videoPackage.update({ where: { id: pkg.id }, data: { titles: ['The town that lived 41 days backwards'] } }));
    await refused({}, /not packaged/, () => db.videoPackage.update({ where: { id: pkg.id }, data: { episodeCutId: null } }), () => db.videoPackage.update({ where: { id: pkg.id }, data: { episodeCutId: e.cut.id } }));

    expect(await db.approval.count()).toBe(0);
    expect(await db.publication.count()).toBe(0);
    expect(await db.projectEvent.count({ where: { type: EPISODE_PUBLICATION_APPROVED } })).toBe(0);
    expect((await db.episodeCut.findUniqueOrThrow({ where: { id: e.cut.id } })).status).toBe('READY');
    expect((await db.episode.findUniqueOrThrow({ where: { id: e.episode.id } })).status).toBe('AWAITING_APPROVAL');
    expect(platform.requests).toEqual([]);

    // A rejected cut stays rejected: a second decision is a 409.
    await db.approval.create({ data: { projectId: e.frame.id, gate: 'FINAL_VIDEO', decision: 'REJECTED', notes: 'The S2 picture is too dark (test).', decidedBy: 'owner', projectStatus: 'SCRIPT_DRAFT', episodeCutId: e.cut.id } });
    await refused({}, /already decided on cut v1 \(rejected\)/);
    expect(await db.publication.count()).toBe(0);
  });

  it('records one decision per cut; a failed upload is published again by approving again, with no second decision', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s, { judged: 'field' });
    platform.refuseSessions = 1;

    // Two approvals at once: one decision, one publication.
    const both = await Promise.allSettled([s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner'), s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    await s.publisher.settled();
    expect(await db.approval.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    // The platform refused it: FAILED. The decision stands; the cut and the episode stay APPROVED.
    const failed = await db.publication.findFirstOrThrow({ where: { episodeCutId: e.cut.id } });
    expect(failed).toMatchObject({ status: 'FAILED', privacy: 'private', title: 'The town that lived 41 days backwards', error: expect.stringContaining('refused') });
    // No publish time was given: the approval and the record say that it uploads now.
    const uploadsNow = 'no publish time given: it uploads now and is private as soon as the upload ends';
    expect((await db.approval.findFirstOrThrow({ where: { episodeCutId: e.cut.id } })).notes).toBe(`Approved for publishing: "The town that lived 41 days backwards", the subject-dominant thumbnail, private, ${uploadsNow}`);
    expect(await approvedEpisodePublication(db, failed)).toMatchObject({ publicationId: failed.id, title: 'The town that lived 41 days backwards', privacy: 'private', publishAt: null, thumbnail: { layout: 'subject-dominant', assetId: e.variants[0]!.assetId } });
    expect((await db.projectEvent.findFirstOrThrow({ where: { projectId: e.frame.id, type: EPISODE_PUBLICATION_APPROVED } })).message).toBe(`Cut v1: Approved for publishing: "The town that lived 41 days backwards", the subject-dominant thumbnail, private, ${uploadsNow}`);
    expect((await db.episodeCut.findUniqueOrThrow({ where: { id: e.cut.id } })).status).toBe('APPROVED');
    expect((await db.episode.findUniqueOrThrow({ where: { id: e.episode.id } })).status).toBe('APPROVED');

    // Approving again publishes it again (with the owner's own title), recording no second decision.
    const again = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { title: 'Three Things That Refused to Behave' }), 'owner');
    await s.publisher.settled();
    expect(await db.approval.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    expect(await db.publication.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'PUBLISHED', title: 'Three Things That Refused to Behave', externalVideoId: 'video-1', thumbnailSet: true });
    // Each publication has its own record of what was approved for it.
    expect(await approvedEpisodePublication(db, { id: again.id, projectId: e.frame.id })).toMatchObject({ publicationId: again.id, title: 'Three Things That Refused to Behave', publishAt: null });
    expect(await db.projectEvent.count({ where: { projectId: e.frame.id, type: EPISODE_PUBLICATION_APPROVED } })).toBe(2);
    expect(platform.received[0]).toMatchObject({ bytes: e.master.byteLength, sha256: sha256(e.master) });
    // The default thumbnail (the first that paid off) was set.
    expect(Buffer.from(platform.thumbnails[0]!.png).equals(Buffer.from(await stored(s, e.variants[0]!.assetId)))).toBe(true);

    // Published: a further approval is a 409.
    await expect(s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')).rejects.toThrow(/already published/);
  });

  it('uploads what the owner approved, whatever becomes of the package afterwards', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const pkg = await db.videoPackage.findFirstOrThrow({ where: { episodeCutId: e.cut.id } });
    // Before Gate 2 the owner may choose among what paid off; a thumbnail the pays-off check dropped is never chosen.
    await expect(s.packager.chooseThumbnail(pkg.id, 'character-side')).rejects.toThrow(/"character-side" thumbnail's words failed the pays-off check \(It cites S2:C006, which the episode never says\): an episode is never published with it/);
    expect(await s.packager.chooseThumbnail(pkg.id, 'mascot-reaction')).toMatchObject({ chosenThumbnail: 'mascot-reaction', thumbnailText: '41 DAYS BACKWARDS' });
    expect((await s.packager.chooseTitle(pkg.id, 'Who kept the Saltrock light burning?')).chosenTitle).toBe('Who kept the Saltrock light burning?');

    // Approved, the upload held back (the platform's quota): the package's own routes change nothing any more.
    const id = await approvedAndWaiting(s, e);
    await expect(s.packager.chooseThumbnail(pkg.id, 'subject-dominant')).rejects.toThrow(/Cut v1 is approved for publishing, and its package is as Gate 2 approved it/);
    await expect(s.packager.chooseTitle(pkg.id, 'Another title altogether')).rejects.toThrow(/Cut v1 is approved for publishing/);
    // Whatever else changes it while the publication waits (a row written past those routes, a package made later for
    // the cut): the upload sends the title, the description, the tags and the thumbnail that were approved.
    await db.videoPackage.update({ where: { id: pkg.id }, data: { chosenThumbnail: 'character-side', thumbnailAssetId: e.variants[2]!.assetId, thumbnailText: 'KEEPER VANISHED', chosenTitle: 'Changed after the approval', description: 'Changed after the approval (test).', tags: ['changed'] } });
    await db.videoPackage.create({ data: { projectId: e.frame.id, renderId: e.cut.id, episodeCutId: e.cut.id, titles: ['A package made later (test)'], description: 'Made later (test).', chapters: [], tags: ['later'], thumbnails: json([e.variants[2]]), thumbnailAssetId: e.variants[2]!.assetId } });
    await dueNow(id);
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', thumbnailSet: true, title: 'Who kept the Saltrock light burning?', packageId: pkg.id });
    expect(platform.sessions()).toHaveLength(1);
    expect(platform.sessions()[0]!.snippet).toMatchObject({ title: 'Who kept the Saltrock light burning?', description: 'Three true stories (test).', tags: ['true stories'] });
    expect(platform.thumbnails).toHaveLength(1);
    expect(Buffer.from(platform.thumbnails[0]!.png).equals(Buffer.from(await stored(s, e.variants[1]!.assetId)))).toBe(true);
    expect(Buffer.from(platform.thumbnails[0]!.png).equals(Buffer.from(await stored(s, e.variants[2]!.assetId)))).toBe(false);
  });

  it('an approved episode on a server with no publishing client fails, saying so: it never waits for the platform (KI-371)', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const id = await approvedAndWaiting(s, e);
    await dueNow(id);
    const none = s.publisherWith({ noClient: true });
    await none.tick();
    await none.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'FAILED', error: 'Publishing is not set up on this server', notBefore: null, externalVideoId: null });
    expect(platform.sessions()).toHaveLength(0);
  });

  it('takes the cut id in capitals too: it is the same id', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    expect(e.cut.id.toUpperCase()).not.toBe(e.cut.id);
    const view = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id.toUpperCase()), 'owner');
    await s.publisher.settled();
    expect(view).toMatchObject({ episodeCutId: e.cut.id, renderId: e.cut.id });
    expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'PUBLISHED', episodeCutId: e.cut.id });
  });

  it('the Gate 2 service may record the decision just before: the publication follows it, without a second one', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    await db.approval.create({ data: { projectId: e.frame.id, gate: 'FINAL_VIDEO', decision: 'APPROVED', notes: 'Approved (test).', decidedBy: 'owner', projectStatus: 'SCRIPT_DRAFT', episodeCutId: e.cut.id } });
    const view = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { thumbnail: 'mascot-reaction' }), 'owner');
    await s.publisher.settled();
    expect(await db.approval.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'PUBLISHED' });
    expect((await db.episodeCut.findUniqueOrThrow({ where: { id: e.cut.id } })).status).toBe('APPROVED');
    expect((await db.episode.findUniqueOrThrow({ where: { id: e.episode.id } })).status).toBe('APPROVED');
  });
});

describe('Gate 2 is absolute: every path to an upload goes through approveEpisode', () => {
  it('refuses the film approval on an episode’s projects, and fails every publication of theirs without an approved cut, sending nothing', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    // A story project of the episode, with a finished render of its own.
    const story = await db.project.create({ data: { slug: `story-${uid()}`, title: 'The Clock That Ran Backwards', topic: 'A story (test)', kind: 'EPISODE_STORY', status: 'STORYBOARD_APPROVED', channelId: e.channel.channelId, channelGuideId: e.channel.guideId, format: 'ANTHOLOGY', episodeId: e.episode.id } });
    const script = await db.script.create({ data: { projectId: story.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: story.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    const storyVideo = await storedAsset(s, { projectId: story.id, kind: 'RENDER', bytes: video, mimeType: 'video/mp4', durationMs: 3000 });
    const render = await db.animationRender.create({ data: { projectId: story.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: storyVideo.id, maxCostUsd: 3, checksPassed: true } });
    await db.videoPackage.create({ data: { projectId: story.id, renderId: render.id, titles: ['The Clock That Ran Backwards'], description: 'd', chapters: [], tags: [] } });

    // The film's Gate 2 refuses both of the episode's projects, and the film's Packager packages neither (nothing is paid).
    await expect(s.publisher.approve(story.id, {}, 'owner')).rejects.toThrow(ConflictError);
    await expect(s.publisher.approve(e.frame.id, {}, 'owner')).rejects.toThrow(/only as the whole episode/);
    await expect(s.packager.package(story.id)).rejects.toThrow(/packaged only as the whole episode/);
    await expect(s.packager.package(e.frame.id)).rejects.toThrow(/packaged only as the whole episode/);
    expect(await db.providerCall.count()).toBe(0);

    // Publications written past Gate 2 (as a bug or a stale writer might): each fails at the upload, nothing is sent.
    const base = { channelId: e.channel.channelId, title: 'Not approved (test)', approvedBy: 'nobody', notBefore: new Date() };
    const unapproved = await db.publication.create({ data: { ...base, projectId: e.frame.id, renderId: e.cut.id, episodeCutId: e.cut.id } });
    const noCut = await db.publication.create({ data: { ...base, projectId: e.frame.id, renderId: e.cut.id } });
    const storyAlone = await db.publication.create({ data: { ...base, projectId: story.id, renderId: render.id } });
    const otherRender = await db.publication.create({ data: { ...base, projectId: e.frame.id, renderId: render.id, episodeCutId: e.cut.id } });
    // A film's publication that names the story's render: a film publishes a render of its own project only.
    const film = await db.project.create({ data: { slug: `film-${uid()}`, title: 'A film (test)', topic: 'A film (test)', status: 'STORYBOARD_APPROVED', channelId: e.channel.channelId, channelGuideId: e.channel.guideId } });
    const filmWithStoryRender = await db.publication.create({ data: { ...base, projectId: film.id, renderId: render.id } });
    await s.publisher.tick();
    await s.publisher.settled();
    const after = async (id: string) => db.publication.findUniqueOrThrow({ where: { id } });
    expect(await after(filmWithStoryRender.id)).toMatchObject({ status: 'FAILED', externalVideoId: null, error: expect.stringContaining('not a render of its project') });
    expect(await after(unapproved.id)).toMatchObject({ status: 'FAILED', error: expect.stringContaining('cut v1 has no Gate 2 approval') });
    expect(await after(noCut.id)).toMatchObject({ status: 'FAILED', error: expect.stringContaining('names no cut') });
    expect(await after(storyAlone.id)).toMatchObject({ status: 'FAILED', error: expect.stringContaining('names no cut') });
    expect(await after(otherRender.id)).toMatchObject({ status: 'FAILED', error: expect.stringContaining('not a cut of its episode') });

    // A cut approved and then rejected (the newest decision rules), or a cut marked APPROVED with no decision: refused too.
    await db.approval.create({ data: { projectId: e.frame.id, gate: 'FINAL_VIDEO', decision: 'APPROVED', decidedBy: 'owner', projectStatus: 'SCRIPT_DRAFT', episodeCutId: e.cut.id, createdAt: new Date(Date.now() - 60_000) } });
    await db.approval.create({ data: { projectId: e.frame.id, gate: 'FINAL_VIDEO', decision: 'REJECTED', notes: 'Changed my mind (test).', decidedBy: 'owner', projectStatus: 'SCRIPT_DRAFT', episodeCutId: e.cut.id } });
    await db.episodeCut.update({ where: { id: e.cut.id }, data: { status: 'APPROVED' } });
    const rejected = await db.publication.create({ data: { ...base, projectId: e.frame.id, renderId: e.cut.id, episodeCutId: e.cut.id } });
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await after(rejected.id)).toMatchObject({ status: 'FAILED', error: expect.stringContaining('no Gate 2 approval') });
    await db.approval.deleteMany({ where: { episodeCutId: e.cut.id } });
    const undecided = await db.publication.create({ data: { ...base, projectId: e.frame.id, renderId: e.cut.id, episodeCutId: e.cut.id } });
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await after(undecided.id)).toMatchObject({ status: 'FAILED', error: expect.stringContaining('no Gate 2 approval') });

    expect(platform.requests).toEqual([]);
    expect((await db.channelConnection.findUniqueOrThrow({ where: { channelId: e.channel.channelId } })).status).toBe('CONNECTED');
  });
});

describe('Gate 2 is absolute: an approved cut is uploaded only while the decision stands, on its channel, once', () => {
  it.each(['attempt', 'schedule'] as const)('does not claim a stale WAITING publication after its %s changed', async (changed) => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const id = await approvedAndWaiting(s, e);
    await dueNow(id);
    // Pause this poll after it reads the due row. Simulate another process
    // changing only one field before the poll tries to claim its snapshot.
    let polled = false;
    const stale = db.$extends({ query: { publication: {
      async findFirst({ args, query }) {
        if (polled) return null;
        const result = await query(args);
        polled = true;
        await db.publication.update({
          where: { id },
          data: changed === 'attempt' ? { attempts: { increment: 1 } } : { notBefore: new Date(Date.now() + 60_000) },
        });
        return result;
      },
    } } });
    await s.publisherWith({ publisherDb: stale as unknown as Database }).tick();
    expect(polled).toBe(true);
    expect(platform.requests).toHaveLength(0);
    expect(await db.publication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'WAITING', attempts: changed === 'attempt' ? 2 : 1 });
    await dueNow(id);
    await s.publisher.tick();
    expect(platform.puts()).toHaveLength(1);
  });

  it('refuses, before anything is sent, a publication whose episode, cut, channel or approved content is no longer what the owner approved', async () => {
    resetPlatform();
    const s = studio({ platform });
    // Two channels, both connected, each to its own account.
    const e = await gate2Episode(s, { refreshToken: 'refresh-A' });
    const channelB = await seedSayWhatChannel(db);
    await connect(channelB.channelId, 'allowed', 'refresh-B');
    const id = await approvedAndWaiting(s, e, { privacy: 'public' });
    const row = () => db.publication.findUniqueOrThrow({ where: { id } });
    const approvedRow = await row();

    /** The waiting publication comes due under `arrange`: it fails for that reason, with no request to the platform (`asked`: one made before the reason could be seen). */
    let refusals = 0;
    const refused = async (why: RegExp, arrange: () => Promise<unknown>, undo: () => Promise<unknown>, asked: RequestKind[] = []) => {
      refusals++;
      await dueNow(id);
      await arrange();
      resetPlatform();
      await s.publisher.tick();
      await s.publisher.settled();
      const p = await row();
      expect(p.error ?? '', String(why)).toMatch(why);
      expect(p, String(why)).toMatchObject({ status: 'FAILED', externalVideoId: null });
      expect(platform.requests.map((r) => r.kind), String(why)).toEqual(asked);
      await undo();
    };
    const episodeStatus = (status: 'APPROVED' | 'CANCELLED' | 'REJECTED' | 'AWAITING_APPROVAL') => () => db.episode.update({ where: { id: e.episode.id }, data: { status } });
    const set = (data: Prisma.PublicationUncheckedUpdateInput) => () => db.publication.update({ where: { id }, data });
    /** Another publication of the same cut, as a stale writer or a second process would leave one. */
    const another = (data: { status: string; externalVideoId?: string; error?: string }) => () => db.publication.create({ data: { projectId: e.frame.id, channelId: e.channel.channelId, renderId: e.cut.id, episodeCutId: e.cut.id, title: 'Another (test)', approvedBy: 'nobody', ...data } });
    const noOther = () => db.publication.deleteMany({ where: { episodeCutId: e.cut.id, id: { not: id } } });

    // The episode is no longer approved (cancelled, rejected, or back at Gate 2).
    await refused(/the episode is CANCELLED, no longer approved for publishing/, episodeStatus('CANCELLED'), episodeStatus('APPROVED'));
    await refused(/the episode is REJECTED, no longer approved/, episodeStatus('REJECTED'), episodeStatus('APPROVED'));
    await refused(/the episode is AWAITING_APPROVAL, no longer approved/, episodeStatus('AWAITING_APPROVAL'), episodeStatus('APPROVED'));
    // Its frame project is archived: the publication is not taken up while it is (an archive can be undone, so it waits
    // rather than fails), and nothing is sent.
    const archived = (archivedAt: Date | null) => () => db.project.update({ where: { id: e.frame.id }, data: { archivedAt } });
    await dueNow(id);
    const waiting = (await row()).status;
    await archived(new Date())();
    resetPlatform();
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await row()).toMatchObject({ status: waiting, externalVideoId: null });
    expect(platform.requests).toEqual([]);
    await archived(null)();
    // A newer cut exists: the approved one is no longer the episode's newest.
    await refused(/cut v1 is no longer the episode's newest \(v2 is\)/, () => db.episodeCut.create({ data: { episodeId: e.episode.id, version: 2, orderVersion: 1, status: 'READY', manifest: {}, manifestHash: `test-${uid()}`, chapters: [] } }), () => db.episodeCut.deleteMany({ where: { episodeId: e.episode.id, version: 2 } }));
    // The publication names another channel (connected too): its account is never asked.
    await refused(/names another channel than the episode's/, set({ channelId: channelB.channelId }), set({ channelId: e.channel.channelId }));
    // Another publication of the cut is uploading, is published, or holds a video on the platform.
    await refused(/another publication of cut v1 is uploading/, another({ status: 'UPLOADING' }), noOther);
    await refused(/another publication of cut v1 is published/, another({ status: 'PUBLISHED', externalVideoId: 'video-other' }), noOther);
    await refused(/another publication of cut v1 holds a video on the platform \(video-other\)/, another({ status: 'FAILED', externalVideoId: 'video-other' }), noOther);
    // Gate 2 has no record of what was approved for it, or the publication no longer says what the record says.
    const record = (type: string) => () => db.projectEvent.updateMany({ where: { projectId: e.frame.id, data: { path: ['publicationId'], equals: id } }, data: { type } });
    await refused(/Gate 2 has no record of what was approved for this publication/, record('SOMETHING_ELSE'), record(EPISODE_PUBLICATION_APPROVED));
    const asApproved = set({ title: approvedRow.title, privacy: approvedRow.privacy, publishAt: approvedRow.publishAt, packageId: approvedRow.packageId });
    await refused(/no longer says what Gate 2 approved for it/, set({ title: 'A title nobody approved' }), asApproved);
    await refused(/no longer says what Gate 2 approved for it/, set({ privacy: 'unlisted' }), asApproved);
    await refused(/no longer says what Gate 2 approved for it/, set({ publishAt: new Date(Date.now() + 3_600_000) }), asApproved);
    await refused(/no longer says what Gate 2 approved for it/, set({ packageId: randomUUID() }), asApproved);
    // Two records name the publication: a newer one written past Gate 2, the same in all the publication says (cut,
    // package, title, privacy, time), with another description, other tags and the thumbnail the pays-off check
    // dropped. Gate 2 writes exactly one: neither is trusted, and the newer never wins.
    const real = (await approvedEpisodePublication(db, approvedRow))!;
    const dropped = { layout: e.variants[2]!.layout, assetId: e.variants[2]!.assetId, text: e.variants[2]!.text };
    const forged = { ...real, description: 'NOT WHAT THE OWNER APPROVED', tags: ['forged'], thumbnail: dropped };
    await refused(
      /more than one record says what was approved for this publication \(Gate 2 writes exactly one\), so none is trusted/,
      () => db.projectEvent.create({ data: { projectId: e.frame.id, type: EPISODE_PUBLICATION_APPROVED, message: 'written past Gate 2 (test)', data: json(forged) } }),
      () => db.projectEvent.deleteMany({ where: { projectId: e.frame.id, message: 'written past Gate 2 (test)' } }),
    );
    expect(await approvedEpisodePublication(db, approvedRow)).toEqual(real);
    // The one record names a thumbnail the pays-off check dropped, or one that is not its package's; or it cannot be read.
    const theRecord = await db.projectEvent.findFirstOrThrow({ where: { projectId: e.frame.id, type: EPISODE_PUBLICATION_APPROVED, data: { path: ['publicationId'], equals: id } } });
    const recordSays = (data: Record<string, unknown>) => () => db.projectEvent.update({ where: { id: theRecord.id }, data: { data: json(data) } });
    await refused(/the thumbnail on record is not one of the approved package's that passed the pays-off check/, recordSays({ ...real, thumbnail: dropped }), recordSays(real));
    await refused(/the thumbnail on record is not one of the approved package's that passed the pays-off check/, recordSays({ ...real, thumbnail: { ...real.thumbnail!, assetId: randomUUID() } }), recordSays(real));
    const { master: _noMaster, ...withoutMaster } = real;
    await refused(/Gate 2's record of what was approved for this publication cannot be read/, recordSays(withoutMaster), recordSays(real));
    // The cut's master is another file than the one approved, or its row says another size than it had.
    const otherMaster = await storedAsset(s, { projectId: e.frame.id, kind: 'RENDER', bytes: randomBytes(700_000), mimeType: 'video/mp4', durationMs: EPISODE_MS });
    const cutMaster = (assetId: string) => () => db.episodeCut.update({ where: { id: e.cut.id }, data: { assetId } });
    await refused(/cut v1's master is no longer the file Gate 2 approved/, cutMaster(otherMaster.id), cutMaster(e.cut.assetId!));
    const masterSize = (bytes: number) => () => db.mediaAsset.update({ where: { id: e.cut.assetId! }, data: { sizeBytes: BigInt(bytes) } });
    await refused(/cut v1's master is no longer the file Gate 2 approved/, masterSize(700_000), masterSize(e.master.byteLength));
    // The stored file itself was replaced, its row unchanged: seen once it is downloaded, before anything is sent.
    const masterKey = (await db.mediaAsset.findUniqueOrThrow({ where: { id: e.cut.assetId! } })).storageKey;
    const storedMaster = (bytes: Uint8Array) => () => s.storage.put(masterKey, bytes, { contentType: 'video/mp4' });
    await refused(new RegExp(`the master's stored file \\(700000 bytes\\) is not the file Gate 2 approved \\(${e.master.byteLength} bytes\\)`), storedMaster(randomBytes(700_000)), storedMaster(e.master), ['token']);
    // An earlier upload of the cut may have left a video on the platform, and this approval does not say the owner looked.
    await refused(/an earlier upload of cut v1 may have left a video on the platform, and this approval does not say that the owner looked/, another({ status: 'FAILED', error: `the answer was lost (test). ${CHECK_FOR_A_COPY}` }), noOther);
    // The channel is no longer connected, or is connected to another account than the one the episode was approved for.
    const connection = (status: string) => () => db.channelConnection.update({ where: { channelId: e.channel.channelId }, data: { status } });
    await refused(/the channel is not connected to its publishing account any more/, connection('ERROR'), connection('CONNECTED'));
    await refused(
      /the channel is now connected to another account \("Another account \(test\)"\) than the one this episode was approved for \("Say What\? \(test\)"\)/,
      () => reconnect(e.channel.channelId, { id: 'UC-other', title: 'Another account (test)' }, 'refresh-OTHER'),
      () => reconnect(e.channel.channelId, { id: 'UC-test', title: 'Say What? (test)' }, 'refresh-A'),
    );

    // All of it holds again: the upload goes out, once, on the episode's channel, as approved.
    await dueNow(id);
    resetPlatform();
    await s.publisher.tick();
    await s.publisher.settled();
    expect(refusals).toBe(23);
    expect(await row()).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', thumbnailSet: true, attempts: 1 + refusals + 1 });
    // Its token is asked for before the fetch, before the send and for the thumbnail.
    expect(platform.refreshTokens).toEqual(['refresh-A', 'refresh-A', 'refresh-A']);
    expect(platform.received).toHaveLength(1);
    expect(platform.received[0]).toMatchObject({ bytes: e.master.byteLength, sha256: sha256(e.master) });
    expect(platform.sessions()[0]!.status).toMatchObject({ privacyStatus: 'public' });

    // Published: a further publication of the cut, on either channel, with or without the published one's title, sends nothing.
    resetPlatform();
    const strayB = await db.publication.create({ data: { projectId: e.frame.id, channelId: channelB.channelId, renderId: e.cut.id, episodeCutId: e.cut.id, packageId: approvedRow.packageId, title: approvedRow.title, privacy: 'public', approvedBy: 'nobody', notBefore: new Date() } });
    const strayA = await db.publication.create({ data: { projectId: e.frame.id, channelId: e.channel.channelId, renderId: e.cut.id, episodeCutId: e.cut.id, packageId: approvedRow.packageId, title: approvedRow.title, privacy: 'public', approvedBy: 'nobody', notBefore: new Date() } });
    // Even with a record of its own (as a writer that copied everything would leave), the cut is published already.
    const copied = (await approvedEpisodePublication(db, approvedRow))!;
    await db.projectEvent.create({ data: { projectId: e.frame.id, type: EPISODE_PUBLICATION_APPROVED, message: 'copied (test)', data: json({ ...copied, publicationId: strayA.id }) } });
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: strayB.id } })).toMatchObject({ status: 'FAILED', externalVideoId: null, error: expect.stringContaining("another channel than the episode's") });
    expect(await db.publication.findUniqueOrThrow({ where: { id: strayA.id } })).toMatchObject({ status: 'FAILED', externalVideoId: null, error: expect.stringContaining('another publication of cut v1 is published') });
    expect(platform.requests).toEqual([]);
    expect((await db.channelConnection.findUniqueOrThrow({ where: { channelId: channelB.channelId } })).status).toBe('CONNECTED');
  });
});

describe('before anything is sent to the platform, everything is looked at again', () => {
  it('sends nothing when the decision is withdrawn while the master is being downloaded, and never turns the failed publication back', async () => {
    // The publication is failed and the rejection recorded (the cut REJECTED, the episode CANCELLED) during the download.
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    let requestsAtTheWithdrawal: string[] | null = null;
    s.hooks.onDownloaded = async () => {
      requestsAtTheWithdrawal = platform.requests.map((r) => r.kind);
      await db.publication.updateMany({ where: { episodeCutId: e.cut.id }, data: { status: 'FAILED', notBefore: null, error: 'The approval was withdrawn (test)' } });
      await db.approval.create({ data: { projectId: e.frame.id, gate: 'FINAL_VIDEO', decision: 'REJECTED', notes: 'Changed my mind (test).', decidedBy: 'owner', projectStatus: 'SCRIPT_DRAFT', episodeCutId: e.cut.id } });
      await db.episodeCut.update({ where: { id: e.cut.id }, data: { status: 'REJECTED', rejectedBy: 'owner', rejectionReason: 'Changed my mind (test).', rejectionTarget: ['EPISODE'] } });
      await db.episode.update({ where: { id: e.episode.id }, data: { status: 'CANCELLED' } });
    };
    const view = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { privacy: 'public' }), 'owner');
    await s.publisher.settled();
    // Only the sign-in's token had been asked for, before the download; nothing is asked after the withdrawal.
    expect(requestsAtTheWithdrawal).toEqual(['token']);
    expect(platform.requests.map((r) => r.kind)).toEqual(['token']);
    expect(platform.received).toEqual([]);
    expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'FAILED', externalVideoId: null, attempts: 1, error: 'The approval was withdrawn (test)' });

    // Only the decision is withdrawn, the publication left as it was: the guard, run again, fails it. Nothing is sent.
    resetPlatform();
    const s2 = studio({ platform });
    const e2 = await gate2Episode(s2);
    s2.hooks.onDownloaded = async () => {
      await db.approval.create({ data: { projectId: e2.frame.id, gate: 'FINAL_VIDEO', decision: 'REJECTED', notes: 'Changed my mind (test).', decidedBy: 'owner', projectStatus: 'SCRIPT_DRAFT', episodeCutId: e2.cut.id } });
    };
    const view2 = await s2.publisher.approveEpisode(e2.episode.id, approval(e2.cut.id, { privacy: 'public' }), 'owner');
    await s2.publisher.settled();
    expect(platform.requests.map((r) => r.kind)).toEqual(['token']);
    expect(await db.publication.findUniqueOrThrow({ where: { id: view2.id } })).toMatchObject({ status: 'FAILED', externalVideoId: null, error: expect.stringContaining('cut v1 has no Gate 2 approval') });
  });

  it('uploads to the account connected now, and only if it is the account the episode was approved for', async () => {
    const during = async (change: (e: Awaited<ReturnType<typeof gate2Episode>>, s: Studio) => Promise<void>) => {
      resetPlatform();
      const s = studio({ platform });
      const e = await gate2Episode(s, { refreshToken: 'refresh-AT-THE-APPROVAL' });
      s.hooks.onDownloaded = () => change(e, s);
      const view = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner');
      await s.publisher.settled();
      s.hooks.onDownloaded = null;
      return { s, e, publication: await db.publication.findUniqueOrThrow({ where: { id: view.id } }) };
    };

    // The channel is connected to another account while the master is downloaded: nothing goes to either account (the
    // token was asked for before the download).
    const other = await during((e) => reconnect(e.channel.channelId, { id: 'UC-new', title: 'The new account' }, 'refresh-NEW-ACCOUNT'));
    expect(other.publication).toMatchObject({ status: 'FAILED', externalVideoId: null });
    expect(other.publication.error).toMatch(/the channel is now connected to another account \("The new account"\) than the one this episode was approved for \("Say What\? \(test\)"\): approve the episode again to publish it there/);
    expect(platform.requests.map((r) => r.kind)).toEqual(['token']);
    expect(platform.refreshTokens).toEqual(['refresh-AT-THE-APPROVAL']);
    // Approving again approves it for the account connected now (nothing was sent: no word about a copy is needed).
    resetPlatform();
    const again = await other.s.publisher.approveEpisode(other.e.episode.id, approval(other.e.cut.id), 'owner');
    await other.s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1' });
    expect((await approvedEpisodePublication(db, { id: again.id, projectId: other.e.frame.id }))!.account).toEqual({ externalChannelId: 'UC-new', externalTitle: 'The new account' });
    expect(platform.refreshTokens).toEqual(['refresh-NEW-ACCOUNT', 'refresh-NEW-ACCOUNT', 'refresh-NEW-ACCOUNT']);

    // The channel is disconnected while the master is downloaded (the channel page's own route): nothing is sent.
    const gone = await during((e, st) => st.publisher.disconnect(e.channel.channelId));
    expect(gone.publication).toMatchObject({ status: 'FAILED', externalVideoId: null });
    expect(gone.publication.error).toMatch(/the channel is not connected to its publishing account any more: connect it on the channel page, then approve the episode again/);
    expect(platform.requests.map((r) => r.kind)).toEqual(['token']);
    expect(await db.channelConnection.count({ where: { channelId: gone.e.channel.channelId } })).toBe(0);

    // The same account signed in again meanwhile: the upload goes out with the sign-in that is current.
    const same = await during((e) => reconnect(e.channel.channelId, { id: 'UC-test', title: 'Say What? (test)' }, 'refresh-SIGNED-IN-AGAIN'));
    expect(same.publication).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1' });
    expect(platform.refreshTokens).toEqual(['refresh-AT-THE-APPROVAL', 'refresh-SIGNED-IN-AGAIN', 'refresh-SIGNED-IN-AGAIN']);
  });

  it('uploads the file that was approved: a stored master whose bytes changed is not sent', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    // The master's row carries its checksum, so Gate 2's record pins it.
    const asset = await db.mediaAsset.update({ where: { id: e.cut.assetId! }, data: { checksumSha256: sha256(e.master) } });
    const id = await approvedAndWaiting(s, e);
    expect((await approvedEpisodePublication(db, { id, projectId: e.frame.id }))!.master).toEqual({ assetId: asset.id, sizeBytes: e.master.byteLength, checksumSha256: sha256(e.master) });
    // Other bytes of the same length under the same key.
    await s.storage.put(asset.storageKey, randomBytes(e.master.byteLength), { contentType: 'video/mp4' });
    await dueNow(id);
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'FAILED', externalVideoId: null, error: expect.stringContaining("the master's stored file is not the file Gate 2 approved (its checksum differs)") });
    expect(platform.requests.map((r) => r.kind)).toEqual(['token']);
    expect(platform.received).toEqual([]);
    // The file as approved again: approving again publishes exactly it.
    await s.storage.put(asset.storageKey, e.master, { contentType: 'video/mp4' });
    const again = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner');
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'PUBLISHED' });
    expect(platform.received).toHaveLength(1);
    expect(platform.received[0]).toMatchObject({ bytes: e.master.byteLength, sha256: sha256(e.master) });
  });
});

describe('UPLOADING is the point of no return (withdrawEpisodePublication)', () => {
  it('fails a publication that has not started, with the reason; refuses while one is uploading, and once it is published', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const id = await approvedAndWaiting(s, e);
    const row = () => db.publication.findUniqueOrThrow({ where: { id } });

    // In the caller's transaction (the Gate 2 rejection's): rolled back with it.
    await expect(
      db.$transaction(async (tx) => {
        expect(await s.publisher.withdrawEpisodePublication(e.cut.id, 'The ending is wrong (test).', tx)).toHaveLength(1);
        throw new Error('the rejection failed (test)');
      }),
    ).rejects.toThrow('the rejection failed (test)');
    expect((await row()).status).toBe('WAITING');

    // A publication that waits is failed with the reason, and nothing of it is sent afterwards.
    const withdrawn = await s.publisher.withdrawEpisodePublication(e.cut.id, 'The ending is wrong (test).');
    expect(withdrawn).toHaveLength(1);
    expect(withdrawn[0]).toMatchObject({ id, status: 'FAILED', error: 'Withdrawn before it was uploaded: The ending is wrong (test).' });
    expect(await row()).toMatchObject({ status: 'FAILED', notBefore: null, externalVideoId: null });
    await s.publisher.tick();
    await s.publisher.settled();
    expect(platform.requests).toEqual([]);
    // Nothing left to withdraw: no publication is touched, and the rejection may be recorded.
    expect(await s.publisher.withdrawEpisodePublication(e.cut.id, 'Again (test).')).toEqual([]);
    await expect(s.publisher.withdrawEpisodePublication(randomUUID(), 'No such cut (test).')).rejects.toThrow(/EpisodeCut/);

    // While the upload runs (here: its master is downloaded, nothing sent yet) it cannot be recalled.
    resetPlatform();
    const s2 = studio({ platform });
    const e2 = await gate2Episode(s2);
    let tooLate: unknown = null;
    s2.hooks.onDownloaded = async () => {
      tooLate = await s2.publisher.withdrawEpisodePublication(e2.cut.id, 'Too late (test).').catch((err: unknown) => err);
    };
    const view = await s2.publisher.approveEpisode(e2.episode.id, approval(e2.cut.id), 'owner');
    await s2.publisher.settled();
    expect(tooLate).toBeInstanceOf(ConflictError);
    expect((tooLate as Error).message).toBe('Cut v1 is being uploaded right now, and an upload cannot be recalled once it has started. Wait until it has ended: the video can then be set private or removed in YouTube Studio');
    // Nothing was changed by the refused call: the upload ran to its end.
    expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', error: null });
    await expect(s2.publisher.withdrawEpisodePublication(e2.cut.id, 'After the fact (test).')).rejects.toThrow(/Cut v1 is already published \(video video-1\): a published episode is not withdrawn here\. Set the video private or remove it in YouTube Studio/);
    expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'PUBLISHED' });

    // An upload that stopped long ago is no upload in flight: it is failed as interrupted, and the rejection goes on.
    resetPlatform();
    const s3 = studio({ platform });
    const e3 = await gate2Episode(s3);
    const id3 = await approvedAndWaiting(s3, e3);
    await db.publication.update({ where: { id: id3 }, data: { status: 'UPLOADING', notBefore: null, updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) } });
    expect(await s3.publisher.withdrawEpisodePublication(e3.cut.id, 'The ending is wrong (test).')).toEqual([]);
    expect(await db.publication.findUniqueOrThrow({ where: { id: id3 } })).toMatchObject({ status: 'FAILED', error: expect.stringContaining(CHECK_FOR_A_COPY) });

    // A publication that waits with its video already on the platform (only its last steps are left) is past the
    // point of no return too: refused with the video named, and nothing is changed.
    resetPlatform();
    const s4 = studio({ platform });
    const e4 = await gate2Episode(s4);
    const id4 = await approvedAndWaiting(s4, e4);
    const out = await db.publication.update({ where: { id: id4 }, data: { externalVideoId: 'video-out', url: 'https://www.youtube.com/watch?v=video-out' } });
    const sent = await s4.publisher.withdrawEpisodePublication(e4.cut.id, 'The ending is wrong (test).').catch((err: unknown) => err);
    expect(sent).toBeInstanceOf(ConflictError);
    expect((sent as Error).message).toBe('Cut v1 is already on the platform (video video-out): its upload went through, and only its last steps are waiting, so it cannot be withdrawn here. Set the video private or remove it in YouTube Studio');
    expect(await db.publication.findUniqueOrThrow({ where: { id: id4 } })).toMatchObject({ status: 'WAITING', externalVideoId: 'video-out', error: out.error });
    expect(platform.requests).toEqual([]);
  });
});

describe('an interrupted or unanswered upload never blocks the owner, and is never sent twice by itself', () => {
  const NEEDS_THE_OWNERS_WORD = /Look at the channel in YouTube Studio: once it holds no copy \(or you removed it\), approve the episode again and confirm that the channel holds no copy of it$/;

  it('fails a publication left UPLOADING with no sign of life, with a warning to look for a copy; the cut is approved again only with the owner’s word that the channel holds no copy', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const id = await approvedAndWaiting(s, e);
    const row = () => db.publication.findUniqueOrThrow({ where: { id } });
    /** The server stopped during the upload: the publication is left UPLOADING, last heard of so many minutes ago. */
    const left = (minutesAgo: number) => db.publication.update({ where: { id }, data: { status: 'UPLOADING', notBefore: null, updatedAt: new Date(Date.now() - minutesAgo * 60_000) } });
    const staleMinutes = UPLOAD_STALE_MS / 60_000;
    expect(staleMinutes).toBe(30);

    // Heard of within the bound: it may still be running. Nothing is sent, and it still stands in the way.
    await left(staleMinutes - 5);
    await s.publisher.tick();
    await s.publisher.settled();
    expect((await row()).status).toBe('UPLOADING');
    await expect(s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { checkedNoCopy: true }), 'owner')).rejects.toThrow(/Cut v1 is already approved for publishing/);
    expect(platform.requests).toEqual([]);

    // Silent for longer than the bound: the loop fails it for the owner, and sends nothing again by itself.
    await left(staleMinutes + 1);
    await s.publisher.tick();
    await s.publisher.settled();
    const failed = await row();
    expect(failed).toMatchObject({ status: 'FAILED', externalVideoId: null, notBefore: null });
    expect(failed.error).toMatch(/^The upload was interrupted: the server stopped or restarted while it ran, and nothing was heard from it for over 30 minutes\./);
    expect(failed.error).toContain(CHECK_FOR_A_COPY);
    await s.publisher.tick();
    await s.publisher.settled();
    expect(platform.requests).toEqual([]);

    // A second upload of the cut needs a person's eyes: approving again, as it stands, is refused, saying why.
    for (const chosen of [{}, { checkedNoCopy: false }]) {
      const refused = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, chosen), 'owner-2').catch((err: unknown) => err);
      expect(refused).toBeInstanceOf(ConflictError);
      expect((refused as Error).message).toMatch(/^An earlier upload of cut v1 ended without the platform saying whether it kept the video \(The upload was interrupted: the server stopped or restarted while it ran, and nothing was heard from it for over 30 minutes\)\. /);
      expect((refused as Error).message).toMatch(NEEDS_THE_OWNERS_WORD);
    }
    expect(await db.publication.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    expect(await db.approval.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    expect(platform.requests).toEqual([]);

    // The owner looked at the channel and says so: a new publication, a new decision and a new record, each with who confirmed it.
    const again = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { checkedNoCopy: true }), 'owner-2');
    await s.publisher.settled();
    expect(again.id).not.toBe(id);
    expect(await db.publication.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', approvedBy: 'owner-2' });
    const decisions = await db.approval.findMany({ where: { episodeCutId: e.cut.id }, orderBy: { createdAt: 'asc' } });
    expect(decisions.map((d) => [d.decision, d.decidedBy])).toEqual([['APPROVED', 'owner'], ['APPROVED', 'owner-2']]);
    expect(decisions[1]!.notes).toContain(`Approved again after an upload whose end was in doubt: owner-2 confirmed that the channel holds no copy of it (publication ${id})`);
    const record = (await approvedEpisodePublication(db, { id: again.id, projectId: e.frame.id }))!;
    expect(record.checkedNoCopy).toEqual({ by: 'owner-2', at: expect.any(String), publications: [{ id, videoId: null }] });
    expect(Math.abs(new Date(record.checkedNoCopy!.at).getTime() - Date.now())).toBeLessThan(60_000);
    expect((await approvedEpisodePublication(db, { id, projectId: e.frame.id }))!.checkedNoCopy).toBeNull();
    expect(platform.received).toHaveLength(1);
    expect((await row()).status).toBe('FAILED');
  });

  it('approving again does not wait for the loop: the approval itself fails the interrupted upload first, and then asks for the owner’s word', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const id = await approvedAndWaiting(s, e);
    await db.publication.update({ where: { id }, data: { status: 'UPLOADING', notBefore: null, updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) } });
    await expect(s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { title: 'Three things that refused to behave' }), 'owner')).rejects.toThrow(NEEDS_THE_OWNERS_WORD);
    expect(await db.publication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'FAILED', error: expect.stringContaining(CHECK_FOR_A_COPY) });
    expect(platform.requests).toEqual([]);
    const again = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { title: 'Three things that refused to behave', checkedNoCopy: true }), 'owner');
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'PUBLISHED', title: 'Three things that refused to behave' });
    expect(await db.approval.count({ where: { episodeCutId: e.cut.id } })).toBe(2);
    expect(platform.received).toHaveLength(1);
  });

  it('finishes an interrupted upload whose video the platform stored, sending no video again; a failed publication that holds a video needs the owner’s word', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const id = await approvedAndWaiting(s, e);
    // The upload went through and its id was saved; the server stopped before the thumbnail.
    await db.publication.update({ where: { id }, data: { status: 'UPLOADING', notBefore: null, externalVideoId: 'video-kept', url: 'https://www.youtube.com/watch?v=video-kept', updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) } });
    await expect(s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { checkedNoCopy: true }), 'owner')).rejects.toThrow(/Cut v1 is already approved for publishing/);
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-kept', thumbnailSet: true });
    expect(platform.requests.map((r) => r.kind)).toEqual(['token', 'thumbnail']);
    expect(platform.received).toEqual([]);
    expect(platform.thumbnails[0]!.videoId).toBe('video-kept');
    expect(await db.publication.count({ where: { episodeCutId: e.cut.id } })).toBe(1);

    // A publication that failed after the platform stored its video: the cut is on the platform, and is not uploaded
    // again unless the owner says the channel holds no copy (they removed the video).
    await db.publication.update({ where: { id }, data: { status: 'FAILED', error: 'the last step failed (test)' } });
    resetPlatform();
    await expect(s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')).rejects.toThrow(
      /^Cut v1 is already on the platform \(video video-kept\), though its publication failed \(the last step failed \(test\)\)\. Look at it in YouTube Studio: keep that video, or remove it and approve the episode again and confirm that the channel holds no copy of it$/,
    );
    expect(await db.publication.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    expect(platform.requests).toEqual([]);
    const again = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { checkedNoCopy: true }), 'owner');
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1' });
    expect((await approvedEpisodePublication(db, { id: again.id, projectId: e.frame.id }))!.checkedNoCopy).toMatchObject({ by: 'owner', publications: [{ id, videoId: 'video-kept' }] });
    expect((await db.approval.findMany({ where: { episodeCutId: e.cut.id }, orderBy: { createdAt: 'asc' } })).at(-1)!.notes).toContain(`(publication ${id}, video video-kept)`);
    expect(platform.received).toHaveLength(1);
  });

  it('a running upload gives signs of life, so it is not taken for an interrupted one', async () => {
    resetPlatform();
    const s = studio({ platform, uploadHeartbeatMs: 15 });
    const e = await gate2Episode(s);
    const seen: { at: string; status: string; updatedAt: Date }[] = [];
    const look = async (at: string) => {
      const p = await db.publication.findFirstOrThrow({ where: { episodeCutId: e.cut.id } });
      seen.push({ at, status: p.status, updatedAt: p.updatedAt });
    };
    platform.onRequest = (kind) => (kind === 'session' ? look('session') : undefined);
    // The platform has the whole master and takes its time to answer.
    platform.onReceived = async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      await look('received');
    };
    await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner');
    await s.publisher.settled();
    expect(seen.map((x) => [x.at, x.status])).toEqual([['session', 'UPLOADING'], ['received', 'UPLOADING']]);
    // Nothing else writes the row between the claim and the answer: the later time is the upload's own sign of life.
    expect(seen[1]!.updatedAt.getTime()).toBeGreaterThan(seen[0]!.updatedAt.getTime());
    expect(await db.publication.findFirstOrThrow({ where: { episodeCutId: e.cut.id } })).toMatchObject({ status: 'PUBLISHED' });
  });

  it('an upload taken for an interrupted one while it still runs never turns its failed publication back: the video it left is recorded on it, for the owner', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    // Process A: its signs of life do not arrive (as when its database connection is down while the upload goes on).
    const a = s.publisherWith({ uploadHeartbeatMs: 3_600_000 });
    let release!: () => void;
    let arrived!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const whole = new Promise<void>((resolve) => (arrived = resolve));
    let first = true;
    platform.onReceived = async () => {
      if (!first) return;
      first = false;
      arrived();
      await held;
    };
    const v1 = await a.approveEpisode(e.episode.id, approval(e.cut.id), 'owner');
    await whole;
    await db.publication.update({ where: { id: v1.id }, data: { updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) } });
    // Process B: the owner approves again. The first upload is failed as interrupted, and a second one needs their word.
    const b = s.publisherWith();
    await expect(b.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')).rejects.toThrow(NEEDS_THE_OWNERS_WORD);
    await b.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: v1.id } })).toMatchObject({ status: 'FAILED', externalVideoId: null, error: expect.stringContaining(CHECK_FOR_A_COPY) });
    // The first upload ends: the platform stored the video. Its publication stays FAILED, with the video and what to do.
    release();
    await a.settled();
    const ended = await db.publication.findUniqueOrThrow({ where: { id: v1.id } });
    expect(ended).toMatchObject({ status: 'FAILED', externalVideoId: 'video-1', url: 'https://www.youtube.com/watch?v=video-1', thumbnailSet: false, uploadedAt: null });
    expect(ended.error).toMatch(/^The upload went through after its publication was failed \(The upload was interrupted: .*for over 30 minutes\): the platform holds the video as video-1 \(https:\/\/www\.youtube\.com\/watch\?v=video-1\)\. Look at it in YouTube Studio: keep that video, or set it private or remove it$/);
    // One master went out, one publication exists, and no thumbnail was set on a video that is not the publication's.
    expect(platform.received).toHaveLength(1);
    expect(platform.thumbnails).toEqual([]);
    expect(await db.publication.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    expect(await db.approval.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    // The cut is on the platform: approving again is refused with the video's id, until the owner says it is gone.
    await expect(b.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')).rejects.toThrow(/^Cut v1 is already on the platform \(video video-1\), though its publication failed/);
    expect(platform.received).toHaveLength(1);
  });

  it('the owner’s word covers a publication as it was when they gave it: a first upload that ends afterwards with a video stops the second, and no second copy goes out', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    // Process A: its signs of life do not arrive, and the platform holds the whole master without answering yet.
    const a = s.publisherWith({ uploadHeartbeatMs: 3_600_000 });
    let release!: () => void;
    let arrived!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const whole = new Promise<void>((resolve) => (arrived = resolve));
    let first = true;
    platform.onReceived = async () => {
      if (!first) return;
      first = false;
      arrived();
      await held;
    };
    const v1 = await a.approveEpisode(e.episode.id, approval(e.cut.id), 'owner');
    await whole;
    await db.publication.update({ where: { id: v1.id }, data: { updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) } });
    // Process B: the first upload is failed as interrupted. The owner looks (the channel shows no copy yet) and
    // approves again with their word; the second publication waits (the platform's quota).
    const b = s.publisherWith();
    await expect(b.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')).rejects.toThrow(NEEDS_THE_OWNERS_WORD);
    platform.quotaSessions = 1;
    const v2 = await b.approveEpisode(e.episode.id, approval(e.cut.id, { checkedNoCopy: true }), 'owner');
    await b.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: v2.id } })).toMatchObject({ status: 'WAITING', externalVideoId: null });
    expect((await approvedEpisodePublication(db, { id: v2.id, projectId: e.frame.id }))!.checkedNoCopy).toMatchObject({ by: 'owner', publications: [{ id: v1.id, videoId: null }] });
    // The first upload ends after all: its failed publication now holds the video.
    release();
    await a.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id: v1.id } })).toMatchObject({ status: 'FAILED', externalVideoId: 'video-1' });
    // The second is due: the owner's word was about a publication without a video, and it has one now. Nothing is sent.
    const requests = platform.requests.length;
    await dueNow(v2.id);
    await b.tick();
    await b.settled();
    const second = await db.publication.findUniqueOrThrow({ where: { id: v2.id } });
    expect(second).toMatchObject({ status: 'FAILED', externalVideoId: null });
    expect(second.error).toContain('an earlier upload of cut v1 left a video on the platform (video-1) after the owner had confirmed that the channel held no copy: an episode is uploaded only as its cut approved at Gate 2');
    expect(platform.requests).toHaveLength(requests);
    expect(platform.received).toHaveLength(1);
    // Approving again names the video, and needs the owner's word about it.
    await expect(b.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')).rejects.toThrow(/^Cut v1 is already on the platform \(video video-1\), though its publication failed/);
    expect(platform.received).toHaveLength(1);
  });

  it('fails, with the warning, an upload the platform answered with an error after it had read the whole master, and never sends it again by itself', async () => {
    for (const status of [503, 500, 504]) {
      resetPlatform();
      const s = studio({ platform });
      const e = await gate2Episode(s);
      platform.errorAnswers = 1;
      platform.errorStatus = status;
      const view = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { privacy: 'public' }), 'owner');
      await s.publisher.settled();
      const row = () => db.publication.findUniqueOrThrow({ where: { id: view.id } });
      const failed = await row();
      expect(failed, String(status)).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null, notBefore: null });
      expect(failed.error).toBe(`the whole video was sent, and the platform answered ${status} without naming a video (backend error (test)). ${CHECK_FOR_A_COPY}`);
      expect(platform.received).toHaveLength(1);
      expect(platform.received[0]).toMatchObject({ bytes: e.master.byteLength, sha256: sha256(e.master) });
      // Whatever time passes, the loop does not try again: the platform may hold the first copy.
      await db.publication.updateMany({ where: { id: view.id }, data: { notBefore: new Date(Date.now() - 3_600_000) } });
      await s.publisher.tick();
      await s.publisher.settled();
      expect(platform.received, String(status)).toHaveLength(1);
      expect(platform.sessions()).toHaveLength(1);
      expect((await row()).status).toBe('FAILED');
      await expect(s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')).rejects.toThrow(NEEDS_THE_OWNERS_WORD);
    }
  });

  it('never sends a video again because its id could not be saved: the write is tried again, and a video whose id is never saved ends FAILED', async () => {
    const writesTheId = (data: Record<string, unknown>) => 'externalVideoId' in data;

    // The write fails once (the connection dropped at that moment): tried again, saved, published. One master went out.
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    let failures = 1;
    const once = s.publisherWith({ publisherDb: flakyPublications((data) => writesTheId(data) && failures-- > 0), saveRetryMs: [5, 5, 5] });
    const view = await once.approveEpisode(e.episode.id, approval(e.cut.id), 'owner');
    await once.settled();
    expect(failures).toBeLessThan(1);
    expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', attempts: 1, thumbnailSet: true });
    await s.publisher.tick();
    await s.publisher.settled();
    expect(platform.received).toHaveLength(1);

    // Every try fails, and then the database answers again: the publication is FAILED with the video on it, never
    // WAITING, and the id is logged.
    resetPlatform();
    const s2 = studio({ platform });
    const e2 = await gate2Episode(s2);
    const log2 = errorLog();
    let tries = 4;
    const fourTimes = s2.publisherWith({ publisherDb: flakyPublications((data) => writesTheId(data) && tries-- > 0), saveRetryMs: [5, 5, 5], logger: log2.logger });
    const view2 = await fourTimes.approveEpisode(e2.episode.id, approval(e2.cut.id), 'owner');
    await fourTimes.settled();
    const failed = await db.publication.findUniqueOrThrow({ where: { id: view2.id } });
    expect(failed).toMatchObject({ status: 'FAILED', externalVideoId: 'video-1', url: 'https://www.youtube.com/watch?v=video-1', notBefore: null, attempts: 1 });
    expect(failed.error).toMatch(/^The video was uploaded, and its id could not be saved \(Connection terminated unexpectedly \(test\)\): the platform holds it as video-1 \(https:\/\/www\.youtube\.com\/watch\?v=video-1\)\. Look at it in YouTube Studio: keep that video, or remove it and approve the episode again and confirm/);
    expect(log2.errors).toHaveLength(1);
    expect(log2.errors[0]).toMatchObject({ obj: { publicationId: view2.id, videoId: 'video-1' }, msg: expect.stringContaining('ITS VIDEO ID COULD NOT BE SAVED') });
    await s2.publisher.tick();
    await s2.publisher.settled();
    expect(platform.received).toHaveLength(1);
    await expect(s2.publisher.approveEpisode(e2.episode.id, approval(e2.cut.id), 'owner')).rejects.toThrow(/^Cut v1 is already on the platform \(video video-1\)/);

    // The id can never be written: the publication stays UPLOADING (never WAITING), the id is logged, nothing is sent
    // again, and it ends FAILED as an interrupted upload, with the warning.
    resetPlatform();
    const s3 = studio({ platform });
    const e3 = await gate2Episode(s3);
    const log3 = errorLog();
    const never = s3.publisherWith({ publisherDb: flakyPublications(writesTheId), saveRetryMs: [5, 5, 5], logger: log3.logger });
    const view3 = await never.approveEpisode(e3.episode.id, approval(e3.cut.id), 'owner');
    await never.settled();
    const row3 = () => db.publication.findUniqueOrThrow({ where: { id: view3.id } });
    expect(await row3()).toMatchObject({ status: 'UPLOADING', externalVideoId: null, attempts: 1 });
    expect(log3.errors.map((x) => [x.obj.videoId, x.msg.split(':')[0]])).toEqual([
      ['video-1', 'AN EPISODE WAS UPLOADED AND ITS VIDEO ID COULD NOT BE SAVED'],
      ['video-1', 'THE PUBLICATION OF AN UPLOADED EPISODE COULD NOT BE WRITTEN AT ALL'],
    ]);
    await s3.publisher.tick();
    await s3.publisher.settled();
    expect((await row3()).status).toBe('UPLOADING');
    expect(platform.received).toHaveLength(1);
    await db.publication.update({ where: { id: view3.id }, data: { updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) } });
    await s3.publisher.tick();
    await s3.publisher.settled();
    expect(await row3()).toMatchObject({ status: 'FAILED', externalVideoId: null, notBefore: null, error: expect.stringContaining(CHECK_FOR_A_COPY) });
    await s3.publisher.tick();
    await s3.publisher.settled();
    expect(platform.received).toHaveLength(1);
    expect(platform.sessions()).toHaveLength(1);
  });

  it('records a lost or id-less answer after the whole master was sent as FAILED with the warning, and never sends the master again by itself', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const approve = async (chosen: Partial<EpisodeApproveInput> = {}) => {
      const view = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, chosen), 'owner');
      await s.publisher.settled();
      return db.publication.findUniqueOrThrow({ where: { id: view.id } });
    };

    // The platform read the whole master, and the connection dropped before its answer.
    platform.dropAnswers = 1;
    const lost = await approve();
    expect(lost).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null, notBefore: null });
    expect(lost.error).toMatch(/^the whole video was sent, and the platform's answer was lost \(.*\)\. /);
    expect(lost.error).toContain(CHECK_FOR_A_COPY);
    expect(platform.received).toHaveLength(1);
    expect(platform.received[0]).toMatchObject({ bytes: e.master.byteLength, sha256: sha256(e.master) });
    // The loop does not try again: a second upload would leave a second video nobody knows of.
    await s.publisher.tick();
    await s.publisher.settled();
    expect(platform.received).toHaveLength(1);
    expect((await db.channelConnection.findUniqueOrThrow({ where: { channelId: e.channel.channelId } })).status).toBe('CONNECTED');
    // Nor does approving again, without the owner's word that the channel holds no copy.
    await expect(approve()).rejects.toThrow(/^An earlier upload of cut v1 ended without the platform saying whether it kept the video \(the whole video was sent, and the platform's answer was lost \(.*\)\)\. /);
    expect(platform.received).toHaveLength(1);

    // The owner looked, and says so: this time the platform answers 200 without a video id.
    platform.noIdAnswers = 1;
    const noId = await approve({ checkedNoCopy: true });
    expect(noId).toMatchObject({ status: 'FAILED', attempts: 1, externalVideoId: null });
    expect(noId.error).toMatch(/^the whole video was sent, and the platform's answer named no video\. /);
    expect(noId.error).toContain(CHECK_FOR_A_COPY);
    await s.publisher.tick();
    await s.publisher.settled();
    expect(platform.received).toHaveLength(2);
    await expect(approve()).rejects.toThrow(NEEDS_THE_OWNERS_WORD);

    // And again: published. Each second upload is a decision of its own, and each publication has its own record,
    // which names every earlier upload the owner looked into.
    const published = await approve({ checkedNoCopy: true });
    expect(published).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-3' });
    expect(platform.received).toHaveLength(3);
    expect(await db.approval.count({ where: { episodeCutId: e.cut.id } })).toBe(3);
    expect(await db.projectEvent.count({ where: { projectId: e.frame.id, type: EPISODE_PUBLICATION_APPROVED } })).toBe(3);
    expect((await approvedEpisodePublication(db, published))!.checkedNoCopy!.publications).toEqual([{ id: lost.id, videoId: null }, { id: noId.id, videoId: null }]);
  });

  it('never both releases an interrupted upload as "nothing was sent" and starts to send it: on two connections, each waits for the other on the row (review)', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const id = await approvedAndWaiting(s, e);
    const { projectId } = await db.publication.findUniqueOrThrow({ where: { id } });
    const row = () => db.publication.findUniqueOrThrow({ where: { id } });
    /** What the tries of this number recorded of their upload. */
    const stepsOf = async (attempt: number) =>
      (await db.projectEvent.findMany({ where: { projectId, type: PUBLICATION_UPLOAD_STEP } }))
        .map((ev) => (ev.data as { upload: { attempt: number; step: string } }).upload)
        .filter((u) => u.attempt === attempt)
        .map((u) => u.step)
        .sort();
    /** A try that was fetching its video, and has given no sign of life for longer than an upload may. */
    const fetchingLongAgo = async (attempt: number) => {
      await db.publication.update({ where: { id }, data: { status: 'UPLOADING', attempts: attempt, notBefore: null, error: null, updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) } });
      await db.projectEvent.create({ data: { projectId, type: PUBLICATION_UPLOAD_STEP, message: 'The video is being fetched (test)', data: { upload: { publication: id, attempt, step: 'fetching' } } } });
      return { id, status: 'UPLOADING' as const, attempts: attempt };
    };
    /** The two steps under test, which the loop and Gate 2 reach by themselves. */
    type Steps = { markSending(p: { id: string; projectId: string }, mine: { id: string; status: 'UPLOADING'; attempts: number }): Promise<boolean>; releaseInterrupted(where: { episodeCutId?: string }, now: number, client: unknown): Promise<void> };
    const gate = () => {
      let open!: () => void;
      const opened = new Promise<void>((done) => (open = done));
      return { open, opened };
    };
    /** Whether a step is still not over after a while (it waits for the other's transaction to end). */
    const stillWaits = async (step: Promise<unknown>) => {
      let over = false;
      void step.then(() => (over = true), () => (over = true));
      await new Promise((done) => setTimeout(done, 400));
      return !over;
    };
    const long = { timeout: 30_000, maxWait: 15_000 };

    // 1. The send starts first: its transaction has written the row and its record, and has not ended yet.
    const second = await fetchingLongAgo(2);
    const wrote = gate();
    const mayEnd = gate();
    const holding = new Proxy(db, {
      get(target, prop) {
        if (prop === '$transaction')
          return (run: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
            target.$transaction(async (tx) => {
              const out = await run(tx);
              wrote.open();
              await mayEnd.opened;
              return out;
            }, long);
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    }) as unknown as Database;
    const sender = s.publisherWith({ publisherDb: holding }) as unknown as Steps;
    const another = s.publisherWith() as unknown as Steps;
    const sending = sender.markSending({ id, projectId }, second);
    await wrote.opened;
    // Another process looks for interrupted uploads now. It reads the row as it was (silent for too long, only its
    // fetch on record), and cannot call it unsent while the send's record is being written: it waits on the row.
    const releasing = another.releaseInterrupted({}, Date.now(), db);
    expect(await stillWaits(releasing)).toBe(true);
    mayEnd.open();
    expect(await sending).toBe(true);
    await releasing;
    // The send goes on, and the release left the row alone: it is not waiting to be sent a second time.
    expect(await row()).toMatchObject({ status: 'UPLOADING', attempts: 2, notBefore: null, error: null });
    expect(await stepsOf(2)).toEqual(['fetching', 'sending']);

    // 2. The release comes first: its transaction has moved the row back to waiting, and has not ended yet.
    const third = await fetchingLongAgo(3);
    const released = gate();
    const mayCommit = gate();
    const releasingFirst = db.$transaction(async (tx) => {
      await another.releaseInterrupted({}, Date.now(), tx);
      released.open();
      await mayCommit.opened;
    }, long);
    await released.opened;
    // The interrupted try was not dead after all, and reaches the point where it would send: it waits on the row too.
    const sendingLate = (s.publisher as unknown as Steps).markSending({ id, projectId }, third);
    expect(await stillWaits(sendingLate)).toBe(true);
    mayCommit.open();
    await releasingFirst;
    // The row is no longer its own, so it sends nothing and records no send; the publication starts again by itself.
    expect(await sendingLate).toBe(false);
    expect(await row()).toMatchObject({ status: 'WAITING', attempts: 3, error: INTERRUPTED_BEFORE_SENDING });
    expect(await stepsOf(3)).toEqual(['fetching']);

    // 3. Why the send's last look writes the row. One that only read it would not make the release wait: the look
    // would find the row its own and go on to send, the release would call the same try unsent, and the video would
    // be sent a second time by itself. (This is what the two cases above would fail on.)
    await fetchingLongAgo(3);
    const looked = gate();
    const lookEnds = gate();
    const onlyLooking = db.$transaction(async (tx) => {
      const own = await tx.publication.count({ where: { ...third, externalVideoId: null } });
      looked.open();
      await lookEnds.opened;
      return own > 0;
    }, long);
    await looked.opened;
    await another.releaseInterrupted({}, Date.now(), db);
    lookEnds.open();
    expect(await onlyLooking).toBe(true);
    expect(await row()).toMatchObject({ status: 'WAITING', error: INTERRUPTED_BEFORE_SENDING });
    // Nothing went to the platform in any of this.
    expect(platform.sessions()).toHaveLength(0);
  });

  it('removes the copies interrupted uploads left on disk, and none that gave a sign of life within the bound', async () => {
    const s = studio({ platform });
    const leftover = mkdtempSync(join(tmpdir(), 'episode-upload-'));
    const running = mkdtempSync(join(tmpdir(), 'episode-upload-'));
    const unrelated = mkdtempSync(join(tmpdir(), 'publisher-int-other-'));
    try {
      const longAgo = new Date(Date.now() - UPLOAD_STALE_MS - 60_000);
      utimesSync(leftover, longAgo, longAgo);
      utimesSync(unrelated, longAgo, longAgo);
      expect(await s.publisher.sweepUploadDirs()).toBeGreaterThanOrEqual(1);
      expect(existsSync(leftover)).toBe(false);
      expect(existsSync(running)).toBe(true);
      expect(existsSync(unrelated)).toBe(true);
    } finally {
      for (const dir of [leftover, running, unrelated]) rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('an earlier cut’s upload whose end is in doubt is asked about before the next cut goes out (KI-990)', () => {
  const ASKS = /approve the episode again and confirm that the channel holds no copy of it$/;
  type Episode = Awaited<ReturnType<typeof gate2Episode>>;

  /** The cut sent back at Gate 2 and the next one made, judged and packaged: the episode awaits Gate 2 again. */
  async function nextCut(s: Studio, e: Episode, before: { id: string }, version: number) {
    // What the rejection asks of the Publisher: nothing of this cut waits or is on its way, so it goes on.
    await s.publisher.withdrawEpisodePublication(before.id, 'The ending is wrong (test).');
    await db.approval.create({ data: { projectId: e.frame.id, gate: 'FINAL_VIDEO', decision: 'REJECTED', notes: 'The ending is wrong (test).', decidedBy: 'owner', projectStatus: 'SCRIPT_DRAFT', episodeCutId: before.id } });
    await db.episodeCut.update({ where: { id: before.id }, data: { status: 'REJECTED' } });
    const cut = await readyCut(s, { episodeId: e.episode.id, frameProjectId: e.frame.id, master: randomBytes(300_000 + version), version });
    await db.videoPackage.create({ data: { projectId: e.frame.id, renderId: cut.id, episodeCutId: cut.id, titles: [`The town that lived 41 days backwards, again (${version})`], description: 'Three true stories (test).', chapters: [], tags: ['true stories'], thumbnails: json(e.variants), thumbnailAssetId: e.variants[0]!.assetId, thumbnailText: e.variants[0]!.text } });
    return cut;
  }
  /** Gate 2's approval of a cut, and what became of its publication (or why it was refused). */
  async function approve(s: Studio, e: Episode, cut: { id: string }, chosen: Partial<EpisodeApproveInput> = {}) {
    const view = await s.publisher.approveEpisode(e.episode.id, approval(cut.id, chosen), 'owner').catch((err: unknown) => err as Error);
    await s.publisher.settled();
    if (view instanceof Error) {
      expect(view).toBeInstanceOf(ConflictError);
      return { refused: view.message, row: null };
    }
    return { refused: null, row: await db.publication.findUniqueOrThrow({ where: { id: view.id } }) };
  }
  /** What a refused approval leaves: no publication and no decision of the cut, and nothing asked of the platform. */
  async function nothingOf(cut: { id: string }) {
    expect(await db.publication.count({ where: { episodeCutId: cut.id } })).toBe(0);
    expect(await db.approval.count({ where: { episodeCutId: cut.id } })).toBe(0);
    expect(platform.requests).toEqual([]);
  }
  /** A publication of a cut as an upload would have left it. */
  const publicationOf = (e: Episode, cutId: string, data: { status: string; externalVideoId?: string; error?: string; updatedAt?: Date }) =>
    db.publication.create({ data: { projectId: e.frame.id, channelId: e.channel.channelId, renderId: cutId, episodeCutId: cutId, title: 'The first cut (test)', approvedBy: 'owner', attempts: 1, ...data } });

  it('refuses the next cut with the words of the tick, sends one video after it, and does not ask again of the cut after that', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    // The platform read the whole of cut v1, and its answer was lost.
    platform.dropAnswers = 1;
    const first = (await approve(s, e, e.cut)).row!;
    expect(first).toMatchObject({ status: 'FAILED', externalVideoId: null, error: expect.stringContaining(CHECK_FOR_A_COPY) });
    expect(platform.received).toHaveLength(1);

    const v2 = await nextCut(s, e, e.cut, 2);
    resetPlatform();
    const { refused } = await approve(s, e, v2);
    expect(refused).toMatch(/^An earlier version of this episode \(v1\) was being uploaded before, and that upload ended without the platform saying whether it kept the video \(the whole video was sent, and the platform's answer was lost \(.*\)\)\. Look at the channel in YouTube Studio: once it holds no copy \(or you removed it\), /);
    expect(refused).toMatch(ASKS);
    // The page says "this cut" for "cut v…": the older one is named in other words.
    expect(refused).not.toMatch(/\bcut v\d/i);
    await nothingOf(v2);

    // The owner looked, and says so. (The platform refuses this upload before anything is sent.)
    platform.refuseSessions = 1;
    const second = (await approve(s, e, v2, { checkedNoCopy: true })).row!;
    expect(second).toMatchObject({ status: 'FAILED', externalVideoId: null, error: expect.stringContaining('the platform refused it') });
    expect((await approvedEpisodePublication(db, second))!.checkedNoCopy).toMatchObject({ by: 'owner', publications: [{ id: first.id, videoId: null }] });
    expect((await db.approval.findFirstOrThrow({ where: { episodeCutId: v2.id } })).notes).toContain(`(publication ${first.id} of cut v1)`);
    expect(platform.received).toEqual([]);

    // The word stands for the same cut approved again, and for the cut after it: neither is asked about cut v1 again.
    platform.refuseSessions = 1;
    expect((await approve(s, e, v2)).row).toMatchObject({ status: 'FAILED', error: expect.stringContaining('the platform refused it') });
    const v3 = await nextCut(s, e, v2, 3);
    resetPlatform();
    const third = (await approve(s, e, v3)).row!;
    expect(third).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1' });
    expect((await approvedEpisodePublication(db, third))!.checkedNoCopy).toBeNull();
    expect(platform.received.map((r) => r.bytes)).toEqual([300_003]);
  });

  it('names a video an earlier cut left there, sends one after the tick, and asks again when that upload has gained another since', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const v2 = await nextCut(s, e, e.cut, 2);
    const first = await publicationOf(e, e.cut.id, { status: 'FAILED', externalVideoId: 'video-kept', error: 'the last step failed (test)' });
    expect((await approve(s, e, v2)).refused).toMatch(/^An earlier version of this episode \(v1\) is already on the platform \(video video-kept\), though its publication failed \(the last step failed \(test\)\)\. Look at it in YouTube Studio: keep that video, or remove it and approve the episode again and confirm that the channel holds no copy of it$/);
    await nothingOf(v2);
    platform.refuseSessions = 1;
    const second = (await approve(s, e, v2, { checkedNoCopy: true })).row!;
    expect((await approvedEpisodePublication(db, second))!.checkedNoCopy!.publications).toEqual([{ id: first.id, videoId: 'video-kept' }]);
    const v3 = await nextCut(s, e, v2, 3);
    // Another video turned up on it after the owner had looked: their word does not cover that one.
    await db.publication.update({ where: { id: first.id }, data: { externalVideoId: 'video-late' } });
    resetPlatform();
    expect((await approve(s, e, v3)).refused).toMatch(/\(video video-late\)/);
    await nothingOf(v3);
    expect((await approve(s, e, v3, { checkedNoCopy: true })).row).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1' });
    expect(platform.received).toHaveLength(1);
  });

  it('asks nothing when the earlier upload failed before anything was sent', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    platform.refuseSessions = 1;
    expect((await approve(s, e, e.cut)).row).toMatchObject({ status: 'FAILED', externalVideoId: null });
    const v2 = await nextCut(s, e, e.cut, 2);
    resetPlatform();
    expect((await approve(s, e, v2)).row).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1' });
    expect(platform.received).toHaveLength(1);
  });

  it('approves no cut beside an earlier one that is on its way or out, whatever the owner confirms, and asks about one whose upload was cut off', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const v2 = await nextCut(s, e, e.cut, 2);
    const stands: [Parameters<typeof publicationOf>[2], RegExp][] = [
      [{ status: 'UPLOADING' }, /^An earlier version of this episode \(v1\) is being uploaded right now, and an upload cannot be recalled: wait until it has ended$/],
      [{ status: 'PUBLISHED', externalVideoId: 'video-out' }, /^An earlier version of this episode \(v1\) is already published \(video video-out\): this one is not uploaded beside it$/],
      [{ status: 'WAITING', externalVideoId: 'video-out' }, /^An earlier version of this episode \(v1\) is already on the platform \(video video-out\), and the last steps of its upload are being finished/],
    ];
    for (const [data, why] of stands) {
      const first = await publicationOf(e, e.cut.id, data);
      expect((await approve(s, e, v2, { checkedNoCopy: true })).refused, data.status).toMatch(why);
      await nothingOf(v2);
      await db.publication.delete({ where: { id: first.id } });
    }
    // The upload of cut v1 was cut off half an hour ago: the approval of cut v2 itself fails it, and asks.
    const first = await publicationOf(e, e.cut.id, { status: 'UPLOADING', updatedAt: new Date(Date.now() - UPLOAD_STALE_MS - 60_000) });
    expect((await approve(s, e, v2)).refused).toMatch(ASKS);
    expect(await db.publication.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: 'FAILED', error: expect.stringContaining(CHECK_FOR_A_COPY) });
    await nothingOf(v2);
  });

  it('asks inside the approval too: an earlier upload whose end becomes doubtful after the first look', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const v2 = await nextCut(s, e, e.cut, 2);
    // The package is read after the first look and before the transaction.
    const late = db.$extends({ query: { videoPackage: { async findFirst({ args, query }) {
      await publicationOf(e, e.cut.id, { status: 'FAILED', error: `the answer was lost (test). ${CHECK_FOR_A_COPY}` });
      return query(args);
    } } } });
    const publisher = s.publisherWith({ publisherDb: late as unknown as Database });
    await expect(publisher.approveEpisode(e.episode.id, approval(v2.id), 'owner')).rejects.toThrow(ASKS);
    await publisher.settled();
    await nothingOf(v2);
  });

  it('stops the send itself when an earlier cut’s publication is uploading, published or in doubt, also after the approval', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const v2 = await nextCut(s, e, e.cut, 2);
    const id = await approvedAndWaiting(s, { episode: e.episode, cut: v2 });
    const cases: [Parameters<typeof publicationOf>[2], string][] = [
      [{ status: 'UPLOADING' }, 'another publication of cut v1 is uploading'],
      [{ status: 'PUBLISHED', externalVideoId: 'video-out' }, 'another publication of cut v1 is published'],
      [{ status: 'WAITING', externalVideoId: 'video-out' }, 'another publication of cut v1 holds a video on the platform (video-out)'],
      [{ status: 'FAILED', externalVideoId: 'video-out' }, 'another publication of cut v1 holds a video on the platform (video-out)'],
      [{ status: 'FAILED', error: `the answer was lost (test). ${CHECK_FOR_A_COPY}` }, 'an earlier upload of cut v1 may have left a video on the platform, and this approval does not say that the owner looked'],
    ];
    for (const [data, why] of cases) {
      // On a channel's row that is not due itself: only the approved cut is taken up.
      const first = await publicationOf(e, e.cut.id, data);
      await db.publication.update({ where: { id: first.id }, data: { notBefore: new Date(Date.now() + 3_600_000) } });
      await dueNow(id);
      await s.publisher.tick();
      await s.publisher.settled();
      expect(await db.publication.findUniqueOrThrow({ where: { id } }), why).toMatchObject({ status: 'FAILED', externalVideoId: null, error: `${why}: an episode is uploaded only as its cut approved at Gate 2` });
      expect(platform.requests, why).toEqual([]);
      await db.publication.delete({ where: { id: first.id } });
    }
    await dueNow(id);
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await db.publication.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1' });
    expect(platform.received).toHaveLength(1);
  });
});

describe('a stop of the server during an episode’s upload (KI-990)', () => {
  it('leaves it waiting on the row, and the next process finishes it: one video, whenever the stop comes', async () => {
    const stops: [string, (s: Studio, stop: () => void) => void, number][] = [
      ['once its master is fetched', (s, stop) => (s.hooks.onDownloaded = async () => stop()), 0],
      ['as the upload session is opened', (_s, stop) => (platform.onRequest = (kind) => void (kind === 'session' && stop())), 0],
      ['once the platform has the whole master', (_s, stop) => (platform.onReceived = () => stop()), 1],
    ];
    for (const [when, arrange, sent] of stops) {
      resetPlatform();
      const s = studio({ platform });
      const e = await gate2Episode(s);
      arrange(s, () => s.publisher.stop());
      const view = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner');
      await s.publisher.settled();
      const row = () => db.publication.findUniqueOrThrow({ where: { id: view.id } });
      const left = await row();
      expect(left, when).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: sent ? 'video-1' : null, error: sent ? INTERRUPTED_AFTER_VIDEO : STOPPED_BEFORE_SENDING });
      expect(left.notBefore!.getTime()).toBeLessThanOrEqual(Date.now());
      expect(platform.received, when).toHaveLength(sent);
      expect(platform.thumbnails).toEqual([]);
      expect(await db.projectEvent.findMany({ where: { projectId: e.frame.id, type: PUBLICATION_UPLOAD_WAIT }, select: { data: true } })).toEqual([{ data: { wait: { publication: view.id, attempt: 1, of: sent ? 'thumbnail' : 'video', why: 'stopped' } } }]);
      // The stopped process takes nothing up again; the next one does.
      await s.publisher.tick();
      expect((await row()).status, when).toBe('WAITING');
      platform.onRequest = platform.onReceived = s.hooks.onDownloaded = null;
      const next = s.publisherWith();
      await next.tick();
      await next.settled();
      expect(await row(), when).toMatchObject({ status: 'PUBLISHED', attempts: 2, externalVideoId: 'video-1', thumbnailSet: true, error: null });
      expect(platform.received, when).toHaveLength(1);
      expect(platform.received[0]).toMatchObject({ bytes: e.master.byteLength, sha256: sha256(e.master) });
    }
  });
});

describe('a saved sign-in that cannot be read holds an upload back for about an hour, and no longer (review)', () => {
  it('keeps the time the wait began on the row through every look, and fails for a person once the hour is over', async () => {
    resetPlatform();
    const s = studio({ platform });
    const e = await gate2Episode(s);
    const id = await approvedAndWaiting(s, e);
    const row = () => db.publication.findUniqueOrThrow({ where: { id } });
    const connection = () => db.channelConnection.findUniqueOrThrow({ where: { channelId: e.channel.channelId } });
    /** The publication is due for its next look, its wait having begun so many minutes ago. */
    const dueAfter = (minutes: number) => db.publication.update({ where: { id }, data: { notBefore: new Date(Date.now() - 1_000), updatedAt: new Date(Date.now() - minutes * 60_000) } });
    // The stored sign-in was sealed with another key than this server's (a wrong key in a deploy).
    await db.channelConnection.update({ where: { channelId: e.channel.channelId }, data: { refreshTokenEnc: seal(randomBytes(32), 'refresh-token') } });

    // The first look: it waits, unclaimed, and the row's own time is when the wait began.
    await dueNow(id);
    const before = Date.now();
    await s.publisher.tick();
    const first = await row();
    expect(first).toMatchObject({ status: 'WAITING', attempts: 1, externalVideoId: null });
    expect(first.error).toMatch(/^The saved YouTube sign-in could not be read, so nothing was sent\./);
    expect(first.updatedAt.getTime()).toBeGreaterThanOrEqual(before - 1_000);

    // A look half an hour into the wait: still waiting, and the time the wait began is kept, to the millisecond.
    const began = (await dueAfter(30)).updatedAt;
    await s.publisher.tick();
    const later = await row();
    expect(later).toMatchObject({ status: 'WAITING', attempts: 1, error: first.error });
    expect(later.updatedAt.getTime()).toBe(began.getTime());
    expect(later.notBefore!.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
    expect((await connection()).status).toBe('CONNECTED');

    // The last look before the hour is over is never later than its end.
    const late = (await dueAfter(55)).updatedAt;
    await s.publisher.tick();
    const last = await row();
    expect(last.updatedAt.getTime()).toBe(late.getTime());
    expect(last.notBefore!.getTime()).toBe(late.getTime() + 60 * 60_000);

    // The hour is over: the upload fails for a person, the connection says why, and nothing went to the platform.
    await dueAfter(61);
    await s.publisher.tick();
    await s.publisher.settled();
    expect(await row()).toMatchObject({ status: 'FAILED', attempts: 2, externalVideoId: null, error: 'The saved YouTube sign-in can no longer be read, so nothing was sent. Connect YouTube again on the channel page, then approve the video again.' });
    expect(await connection()).toMatchObject({ status: 'ERROR', lastError: expect.stringMatching(/^The saved YouTube sign-in can no longer be read/) });
    expect(platform.sessions()).toHaveLength(0);
  });
});

describe("SW-028 at Gate 2: the pilot goes out private; from the channel's second episode the owner's choice passes through (EpisodeService.decideFinal)", () => {
  it("the pilot is sent private and at once, whatever the owner sent; the next episode is sent as the owner chose; one that omits the privacy gets the channel's default", async () => {
    resetPlatform();
    const s = studio({ platform });
    const service = new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 15, publisher: s.publisher });
    const decide = async (e: { episode: { id: string }; cut: { id: string } }, chosen: Partial<EpisodeApproveInput>) => {
      const d = await service.decideFinal(e.episode.id, approval(e.cut.id, chosen), 'owner');
      if (d.decision !== 'APPROVE') throw new Error('not an approval');
      await s.publisher.settled();
      const [notes] = (await db.approval.findMany({ where: { episodeCutId: e.cut.id, gate: 'FINAL_VIDEO' } })).map((a) => a.notes);
      return { publication: await db.publication.findUniqueOrThrow({ where: { id: d.publication.id } }), notes: notes!, session: platform.sessions().at(-1)! };
    };
    const later = new Date(Date.now() + 3 * 24 * 3_600_000);

    // The pilot: public at a time of the owner's is sent private, at once.
    const pilot = await gate2Episode(s);
    const one = await decide(pilot, { privacy: 'public', publishAt: later.toISOString() });
    expect(one.publication).toMatchObject({ status: 'PUBLISHED', privacy: 'private', publishAt: null });
    expect(one.session.status).toMatchObject({ privacyStatus: 'private' });
    expect(one.session.status).not.toHaveProperty('publishAt');
    expect(one.notes).toMatch(/, private \(the pilot, SW-028\), no publish time given: it uploads now and is private as soon as the upload ends$/);

    // The second episode of the channel (the pilot is published): what the owner chose passes through.
    resetPlatform();
    const second = await gate2Episode(s, { channel: pilot.channel, connected: false });
    const two = await decide(second, { privacy: 'public', publishAt: later.toISOString() });
    expect(two.publication).toMatchObject({ privacy: 'public', publishAt: later });
    expect(two.session.status).toMatchObject({ privacyStatus: 'private', publishAt: later.toISOString() });
    expect(two.notes).toMatch(new RegExp(`, public, public at ${later.toISOString().replace(/[.]/g, '[.]')}$`));
    expect(two.notes).not.toContain('SW-028');

    // A third that omits the privacy and the time: the channel's default privacy (Say What?'s is private), uploaded now.
    resetPlatform();
    const third = await gate2Episode(s, { channel: pilot.channel, connected: false });
    const three = await decide(third, {});
    expect(three.publication).toMatchObject({ privacy: 'private', publishAt: null });
    expect(three.session.status).toMatchObject({ privacyStatus: 'private' });
    expect(three.notes).toMatch(/, private, no publish time given: it uploads now and is private as soon as the upload ends$/);
  });

  it("the pilot is the channel's until one of its episodes is published: a pilot whose upload failed leaves the next one the pilot", async () => {
    resetPlatform();
    const s = studio({ platform });
    const service = new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 15, publisher: s.publisher });
    const first = await gate2Episode(s);
    const d1 = await service.decideFinal(first.episode.id, approval(first.cut.id, { privacy: 'public' }), 'owner');
    await s.publisher.settled();
    if (d1.decision !== 'APPROVE') throw new Error('not an approval');
    await db.publication.update({ where: { id: d1.publication.id }, data: { status: 'FAILED', error: 'refused by the platform (test)' } });
    resetPlatform();
    const next = await gate2Episode(s, { channel: first.channel, connected: false });
    const d2 = await service.decideFinal(next.episode.id, approval(next.cut.id, { privacy: 'public' }), 'owner');
    if (d2.decision !== 'APPROVE') throw new Error('not an approval');
    expect(d2.publication).toMatchObject({ privacy: 'private', publishAt: null });
    // The episode's own earlier publication does not make it the second: approved again, it is still the pilot.
    expect(await isPilot(db, first.channel.channelId, first.episode.id)).toBe(true);
  });
});

describe('a film at Gate 2, as before', () => {
  async function filmReady() {
    resetPlatform();
    const s = studio({ platform });
    const channel = await seedSayWhatChannel(db);
    await connect(channel.channelId, null);
    const film = await db.project.create({ data: { slug: `film-${uid()}`, title: 'Tulip Mania', topic: 'The Dutch tulip bulb market of 1636–37', status: 'STORYBOARD_APPROVED', channelId: channel.channelId, channelGuideId: channel.guideId } });
    expect(film.kind).toBe('FILM');
    const script = await db.script.create({ data: { projectId: film.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: film.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    const bytes = randomBytes(300_000);
    const asset = await storedAsset(s, { projectId: film.id, kind: 'RENDER', bytes, mimeType: 'video/mp4', durationMs: 240_000 });
    const render = await db.animationRender.create({ data: { projectId: film.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 3, checksPassed: true } });
    await db.videoPackage.create({ data: { projectId: film.id, renderId: render.id, titles: ['The Tulip Crash That Never Happened'], description: 'A film (test).', chapters: [], tags: ['history'] } });
    return { s, film, render, bytes, asset };
  }

  it('creates one publication and uploads once when two film approvals pass the early check together', async () => {
    const { s, film, render } = await filmReady();
    const other = s.publisherWith();
    const lookup = s.packager.forRender.bind(s.packager);
    let release!: () => void;
    const both = new Promise<void>((resolve) => { release = resolve; });
    let count = 0;
    vi.spyOn(s.packager, 'forRender').mockImplementation(async (id) => {
      const pkg = await lookup(id);
      if (++count === 2) release();
      await both;
      return pkg;
    });
    const outcomes = await Promise.allSettled([s.publisher, other].map((p) => p.approve(film.id, { privacy: 'unlisted' }, 'owner')));
    await Promise.all([s.publisher.settled(), other.settled()]);
    expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find((r) => r.status === 'rejected')?.reason).toBeInstanceOf(ConflictError);
    expect(await db.publication.count({ where: { renderId: render.id } })).toBe(1);
    expect(platform.puts()).toHaveLength(1);
  });

  it('approves the newest render and streams it from a file in one PUT, as an episode is (KI-922)', async () => {
    const { s, film, render, bytes, asset } = await filmReady();
    const view = await s.publisher.approve(film.id, { privacy: 'unlisted' }, 'owner');
    expect(view).not.toHaveProperty('episodeCutId');
    expect(view).toMatchObject({ projectId: film.id, renderId: render.id, title: 'The Tulip Crash That Never Happened', privacy: 'unlisted' });
    await s.publisher.settled();

    // KI-922: never read into memory. The body is a stream from the downloaded file, with the sign-in and its length.
    const [put] = platform.puts();
    expect(put!.init).toMatchObject({ method: 'PUT', duplex: 'half', redirect: 'error', headers: { authorization: 'Bearer access-token', 'content-type': 'video/mp4', 'content-length': String(bytes.byteLength) } });
    expect(put!.init.body).not.toBeInstanceOf(Uint8Array);
    expect(platform.requests.map((r) => r.kind)).toEqual(['token', 'token', 'session', 'put']);
    expect(platform.received[0]).toMatchObject({ bytes: bytes.byteLength, sha256: sha256(bytes) });
    expect(platform.sessions()[0]!.status).toMatchObject({ privacyStatus: 'unlisted' });
    expect(s.streamed).toContain(asset.storageKey);
    expect(s.gets).not.toContain(asset.storageKey);
    expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', episodeCutId: null, thumbnailSet: false });
    expect(await db.approval.count()).toBe(0);
  });

  /** A preview of the film (a storyboard of part of its script), approved and rendered after the film's own render. */
  async function previewRendered(s: Studio, filmId: string) {
    const script = await db.script.findFirstOrThrow({ where: { projectId: filmId } });
    const board = await db.storyboard.create({ data: { projectId: filmId, scriptId: script.id, version: 2, status: 'APPROVED', scope: 'PARTIAL' } });
    const asset = await storedAsset(s, { projectId: filmId, kind: 'RENDER', bytes: randomBytes(50_000), mimeType: 'video/mp4', durationMs: 20_000 });
    const render = await db.animationRender.create({ data: { projectId: filmId, storyboardId: board.id, storyboardVersion: 2, status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 3, checksPassed: true, createdAt: new Date(Date.now() + 60_000) } });
    await db.videoPackage.create({ data: { projectId: filmId, renderId: render.id, titles: ['A preview'], description: 'A preview (test).', chapters: [], tags: [] } });
    return { render, asset };
  }

  it("never sends a preview: a preview rendered after the film leaves the film's own render the one approved (KI-927)", async () => {
    const { s, film, render, bytes, asset } = await filmReady();
    const preview = await previewRendered(s, film.id);
    const view = await s.publisher.approve(film.id, { privacy: 'unlisted' }, 'owner');
    expect(view).toMatchObject({ renderId: render.id, title: 'The Tulip Crash That Never Happened' });
    await s.publisher.settled();
    expect(platform.received[0]).toMatchObject({ bytes: bytes.byteLength, sha256: sha256(bytes) });
    expect(s.streamed).toContain(asset.storageKey);
    expect(s.streamed).not.toContain(preview.asset.storageKey);
    expect(await db.publication.count({ where: { renderId: preview.render.id } })).toBe(0);
  });

  it('a film with only a preview rendered has no finished render to publish: refused, nothing sent (KI-927)', async () => {
    const { s, film, render } = await filmReady();
    await previewRendered(s, film.id);
    await db.videoPackage.deleteMany({ where: { renderId: render.id } });
    await db.animationRender.delete({ where: { id: render.id } });
    await expect(s.publisher.approve(film.id, { privacy: 'unlisted' }, 'owner')).rejects.toThrow(ConflictError);
    await s.publisher.settled();
    expect(await db.publication.count()).toBe(0);
    expect(platform.puts()).toHaveLength(0);
  });
});

// ── THUMB-1 (SW-035): the two styles over one painted scene ────────────────────

/** One of the brand set's files registered in the channel's registry (its stored copy in this studio's storage). */
async function registerBrandFile(s: Studio, channelId: string, role: string, path: string, approval = 'approved') {
  const svg = readFileSync(path);
  const storageKey = `brand/test-${uid()}/${role}.svg`;
  await s.storage.put(storageKey, svg, { contentType: 'image/svg+xml' });
  await db.mediaAsset.create({ data: { channelId, kind: 'VECTOR', storageKey, mimeType: 'image/svg+xml', sizeBytes: BigInt(svg.byteLength), checksumSha256: sha256(svg), metadata: json({ registry: 'brand', role, brandSet: 'say-what-test', version: 1, licence: 'owner', source: path, approval }) } });
}

const SCENE_ANSWER = {
  ...PACKAGE_ANSWER,
  thumbnails: [
    { layout: 'banner-scene', text: '41 DAYS BACKWARDS', claimKeys: ['S1:C002'], story: 'S1', mascotPose: null, keyWord: 'BACKWARDS', expression: 'shocked' },
    { layout: 'big-reaction', text: 'BACKWARDS', claimKeys: ['S1:C002'], story: 'S1', mascotPose: null, expression: 'excited', costume: 'detective-fedora' },
    { layout: 'subject-dominant', text: '19 NIGHTS ALONE', claimKeys: ['S2:C001'], story: 'S2', mascotPose: null },
  ],
};

describe("an episode's thumbnails in the two styles of SW-035", () => {
  it('draws banner-scene and big-reaction over one MOCK painting in the frame ledger, with their words, face and costume', async () => {
    const frame = await seedEpisodeFrame(db, { stories: 3 });
    // The channel's guide with Say What?'s layouts of SW-035.
    const guide = await db.channelStyleGuide.findUniqueOrThrow({ where: { id: frame.channel.guideId } });
    const profile = guide.profile as { thumbnail: object };
    await db.channelStyleGuide.update({ where: { id: guide.id }, data: { profile: json({ ...profile, thumbnail: { ...profile.thumbnail, layouts: ['banner-scene', 'big-reaction', 'subject-dominant'] } }) } });
    const ai = new ScriptedAI({ ...frameMockFixtures(frame.stories), [EPISODE_PACKAGE_TASK]: SCENE_ANSWER });
    const s = studio({ ai, platform });
    await unsaidClaim(frame);
    await renderStories(s, frame);
    await registerPoses(s, frame.channel.channelId, ['shocked', 'shrug_laugh']);
    for (const head of ['shocked', 'excited']) await registerBrandFile(s, frame.channel.channelId, `mascot.head.${head}`, `brand/say-what/mascot/heads/head_${head}.svg`);
    await registerBrandFile(s, frame.channel.channelId, 'costume.detective-fedora', 'brand/say-what/costumes/costume_detective-fedora.svg', 'awaiting-owner');
    await writeFrame(frame, ai);
    const cut = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), chapters: cutChapters(frame), judged: 'field' });

    const pkg = await s.packager.packageEpisode(frame.episodeId, cut.id);
    const row = await db.videoPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    const variants = row.thumbnails as { layout: string; assetId: string; text: string; paysOff: boolean; keyWord?: string; expression?: string; costume?: string; scene?: { source: string; mock: boolean; capUsd: number; providerCallId: string | null } }[];
    expect(variants.map((v) => [v.layout, v.text, v.paysOff, v.keyWord ?? null, v.expression ?? null, v.costume ?? null])).toEqual([
      ['banner-scene', '41 DAYS BACKWARDS', true, 'BACKWARDS', 'shocked', null],
      ['big-reaction', 'BACKWARDS', true, null, 'excited', 'detective-fedora'],
      ['subject-dominant', '19 NIGHTS ALONE', true, null, null, null],
    ]);
    for (const v of variants) expect(await sharp(await stored(s, v.assetId)).metadata()).toMatchObject({ width: 1280, height: 720, format: 'png' });
    // One painting for both, MOCK, under its cap, in the frame project's ledger (the episode's spend).
    const painted = (await db.providerCall.findMany({ where: { projectId: frame.frameProjectId } })).filter((c) => (c.request as { task?: string } | null)?.task === 'studio.package.scene');
    expect(painted).toHaveLength(1);
    expect(painted[0]).toMatchObject({ operation: 'image.generate', isMock: true, status: 'SUCCEEDED' });
    for (const v of variants.slice(0, 2)) expect(v.scene).toMatchObject({ source: 'painted', mock: true, capUsd: 0.3, providerCallId: painted[0]!.id });
    expect((row.notes as string[]).join(' ')).toMatch(/Thumbnail scene: MOCK painted scene/);
  }, 120_000);

  it("designs the episode's own costume for big-reaction (COSTUME-2), registers it awaiting the owner, and wears it again on the next cut", async () => {
    const frame = await seedEpisodeFrame(db, { stories: 3 });
    const guide = await db.channelStyleGuide.findUniqueOrThrow({ where: { id: frame.channel.guideId } });
    const profile = guide.profile as { thumbnail: object };
    await db.channelStyleGuide.update({ where: { id: guide.id }, data: { profile: json({ ...profile, thumbnail: { ...profile.thumbnail, layouts: ['banner-scene', 'big-reaction', 'subject-dominant'] } }) } });
    const design = { name: "a 1920s air-mail pilot's leather helmet", setting: 'the US air mail, 1920s' };
    const answer = { ...SCENE_ANSWER, thumbnails: SCENE_ANSWER.thumbnails.map((t) => (t.layout === 'big-reaction' ? { ...t, costumeDesign: design } : t)) };
    // MOCK: the hand-made aviator cap stands in for the drawing model's answer; the Judge's verdict is scripted.
    const aviator = readFileSync('brand/say-what/costumes/costume_aviator-cap.svg', 'utf8');
    const verdict = { candidates: [...'ABCDEFGH'].map((label) => ({ label, scores: { onModel: 8, readsAtPhoneSize: 8, fitsTheme: 9, craft: 8, faceClear: 8 }, clean: true, notes: [] })) };
    const ai = new ScriptedAI({ ...frameMockFixtures(frame.stories), [EPISODE_PACKAGE_TASK]: answer, [COSTUME_DRAW_TASK]: { antennae: /data-antennae="under"/.test(aviator) ? 'under' : 'over', svg: aviator, notes: 'MOCK' }, [COSTUME_JUDGE_TASK]: verdict });
    const s = studio({ ai, platform });
    await unsaidClaim(frame);
    await renderStories(s, frame);
    await registerPoses(s, frame.channel.channelId, ['shocked', 'shrug_laugh']);
    for (const head of ['shocked', 'excited', 'neutral']) await registerBrandFile(s, frame.channel.channelId, `mascot.head.${head}`, `brand/say-what/mascot/heads/head_${head}.svg`);
    await registerBrandFile(s, frame.channel.channelId, 'costume.detective-fedora', 'brand/say-what/costumes/costume_detective-fedora.svg', 'approved');
    await writeFrame(frame, ai);
    const cut = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), chapters: cutChapters(frame), judged: 'field' });

    const pkg = await s.packager.packageEpisode(frame.episodeId, cut.id);
    const row = await db.videoPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    type Variant = { layout: string; costume?: string; costumeRecord?: { source: string; key: string | null; designers: string[]; candidates: { label: string; passed: boolean }[]; winner: string | null; costUsd: number; capUsd: number; mock: boolean } };
    const big = (row.thumbnails as Variant[]).find((v) => v.layout === 'big-reaction')!;
    expect(big.costume).toMatch(/^gen-/);
    expect(big.costumeRecord).toMatchObject({ source: 'designed', key: big.costume, designers: ['drawn'], winner: 'A', capUsd: 0.4, mock: true });
    expect(big.costumeRecord!.candidates.map((c) => [c.label, c.passed])).toEqual([
      ['A', true],
      ['B', true],
      ['C', true],
    ]);
    // Three drawings and one Judge call, MOCK, on the episode's ledger (no improvement round: the Judge left no notes).
    const tasks = (await db.providerCall.findMany({ where: { projectId: frame.frameProjectId } })).map((c) => (c.request as { task?: string } | null)?.task);
    expect(tasks.filter((t) => t === COSTUME_DRAW_TASK)).toHaveLength(3);
    expect(tasks.filter((t) => t === COSTUME_JUDGE_TASK)).toHaveLength(1);
    // In the channel's library, awaiting the owner, with its brief.
    const saved = await db.mediaAsset.findFirstOrThrow({ where: { channelId: frame.channel.channelId, metadata: { path: ['role'], equals: `costume.${big.costume}` } } });
    expect(saved.metadata).toMatchObject({ registry: 'brand', approval: 'awaiting-owner', origin: 'generated', name: design.name });

    // The next cut asks for the same design: worn again from the library, nothing drawn.
    const before = await db.providerCall.count({ where: { projectId: frame.frameProjectId } });
    const cut2 = await readyCut(s, { episodeId: frame.episodeId, frameProjectId: frame.frameProjectId, master: randomBytes(1024), version: 2, chapters: cutChapters(frame), judged: 'field' });
    const pkg2 = await s.packager.packageEpisode(frame.episodeId, cut2.id);
    const big2 = ((await db.videoPackage.findUniqueOrThrow({ where: { id: pkg2.id } })).thumbnails as Variant[]).find((v) => v.layout === 'big-reaction')!;
    expect(big2).toMatchObject({ costume: big.costume, costumeRecord: { source: 'library', costUsd: 0 } });
    const after = (await db.providerCall.findMany({ where: { projectId: frame.frameProjectId } })).slice(before).map((c) => (c.request as { task?: string } | null)?.task);
    expect(after.filter((t) => t === COSTUME_DRAW_TASK || t === COSTUME_JUDGE_TASK)).toEqual([]);
  }, 180_000);
});
