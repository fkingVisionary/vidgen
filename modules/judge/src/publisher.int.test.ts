import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EpisodeApproveInput } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ConflictError, JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, MockAIProvider, buildAssetKey, createProviders, fileStorage, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet, type StorageProvider } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameMockFixtures, queueFrameScriptJob, seedEpisodeFrame, seedSayWhatChannel, type EpisodeFrameFixture, type SayWhatChannel } from '../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { EPISODE_PACKAGE_TASK, EPISODE_PACKAGING_LEASE_MS, Packager, loadEpisodeEvidence } from './packaging.ts';
import { CHECK_FOR_A_COPY, EPISODE_PUBLICATION_APPROVED, Publisher, UPLOAD_STALE_MS, approvedEpisodePublication } from './publisher.ts';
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
  /** How long the answer to an upload's PUT takes (a slow upload). */
  answerDelayMs = 0;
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
        if (this.dropAnswers > 0) {
          this.dropAnswers--;
          req.socket.destroy();
          return;
        }
        const answer = this.noIdAnswers > 0 ? (this.noIdAnswers--, '{}') : JSON.stringify({ id: `video-${this.received.length}` });
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(answer);
        }, this.answerDelayMs);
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

/** Storage that records every whole-object read (`get`: a master must never be read into memory) and every download to a file (`getToFile`). */
function watchedStorage(): { storage: StorageProvider; gets: string[]; streamed: string[] } {
  const inner = createProviders(ALL_MOCK).storage;
  const gets: string[] = [];
  const streamed: string[] = [];
  const storage = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'get') return async (key: string) => (gets.push(key), target.get(key));
      if (prop === 'getToFile') return async (key: string, path: string) => (streamed.push(key), fileStorage(target).getToFile(key, path));
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { storage, gets, streamed };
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

function studio(o: { ai?: MockAIProvider; platform: FakePlatform; uploadHeartbeatMs?: number }) {
  const { storage, gets, streamed } = watchedStorage();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage, ...(o.ai ? { ai: o.ai } : {}) };
  const packager = new Packager({ db, providers });
  const youtube = new YouTubeClient({ clientId: 'test-client', clientSecret: 'test-secret', fetch: o.platform.fetch });
  const publisher = new Publisher({ db, providers, packager, videoCapUsd: 15, key: KEY, youtube, ...(o.uploadHeartbeatMs ? { uploadHeartbeatMs: o.uploadHeartbeatMs } : {}) });
  return { providers, storage, gets, streamed, packager, publisher };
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
  platform.answerDelayMs = 0;
  platform.onRequest = null;
}

// ── Seeds ────────────────────────────────────────────────────────────────────

async function connect(channelId: string, longUploads: string | null = 'allowed', refreshToken = 'refresh-token') {
  await db.channelConnection.create({ data: { channelId, provider: 'youtube', externalChannelId: 'UC-test', externalTitle: 'Say What? (test)', refreshTokenEnc: seal(KEY, refreshToken), scopes: 'upload', longUploads } });
}

async function storedAsset(s: Studio, o: { projectId: string; kind: 'RENDER' | 'IMAGE'; bytes: Uint8Array; mimeType: string; durationMs?: number }) {
  const id = randomUUID();
  const storageKey = buildAssetKey({ projectId: o.projectId, kind: o.kind, assetId: id, ext: o.kind === 'RENDER' ? 'mp4' : 'png' });
  await s.storage.put(storageKey, o.bytes, { contentType: o.mimeType });
  return db.mediaAsset.create({ data: { id, projectId: o.projectId, kind: o.kind, storageKey, mimeType: o.mimeType, sizeBytes: BigInt(o.bytes.byteLength), durationMs: o.durationMs ?? null, isMock: true } });
}

/** The channel's approved vector poses, registered as the brand seed registers them (checksum of the stored bytes). */
async function registerPoses(s: Studio, channelId: string, poses: readonly string[]) {
  for (const pose of poses) {
    const svg = readFileSync(`brand/say-what/mascot/poses/pose_${pose}.svg`);
    const storageKey = `brand/test-${uid()}/pose_${pose}.svg`;
    await s.storage.put(storageKey, svg, { contentType: 'image/svg+xml' });
    await db.mediaAsset.create({
      data: { channelId, kind: 'VECTOR', storageKey, mimeType: 'image/svg+xml', sizeBytes: BigInt(svg.byteLength), checksumSha256: sha256(svg), metadata: json({ registry: 'brand', role: `mascot.pose.${pose}`, brandSet: 'say-what-test', version: 1, licence: 'owner', source: `brand/say-what/mascot/poses/pose_${pose}.svg`, approval: 'approved' }) },
    });
  }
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
    // The access token is asked for when it is used: after the master's download (which can take long), and again for
    // the thumbnail (an upload can outlast a token).
    expect(platform.requests.map((r) => r.kind)).toEqual(['token', 'session', 'put', 'token', 'thumbnail']);
    expect(downloadedAtToken).toEqual([true, true]);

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
    const pkg = await db.videoPackage.findFirstOrThrow({ where: { episodeCutId: e.cut.id } });
    await refused({}, /No thumbnail paid off/, () => db.videoPackage.update({ where: { id: pkg.id }, data: { thumbnailAssetId: e.variants[2]!.assetId } }), () => db.videoPackage.update({ where: { id: pkg.id }, data: { thumbnailAssetId: e.variants[0]!.assetId } }));
    await refused({}, /No title paid off/, () => db.videoPackage.update({ where: { id: pkg.id }, data: { titles: [] } }), () => db.videoPackage.update({ where: { id: pkg.id }, data: { titles: ['The town that lived 41 days backwards'] } }));
    await refused({}, /not packaged/, () => db.videoPackage.update({ where: { id: pkg.id }, data: { episodeCutId: null } }), () => db.videoPackage.update({ where: { id: pkg.id }, data: { episodeCutId: e.cut.id } }));

    expect(await db.approval.count()).toBe(0);
    expect(await db.publication.count()).toBe(0);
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
    expect((await db.episodeCut.findUniqueOrThrow({ where: { id: e.cut.id } })).status).toBe('APPROVED');
    expect((await db.episode.findUniqueOrThrow({ where: { id: e.episode.id } })).status).toBe('APPROVED');

    // Approving again publishes it again (with the owner's own title), recording no second decision.
    const again = await s.publisher.approveEpisode(e.episode.id, approval(e.cut.id, { title: 'Three Things That Refused to Behave' }), 'owner');
    await s.publisher.settled();
    expect(await db.approval.count({ where: { episodeCutId: e.cut.id } })).toBe(1);
    expect(await db.publication.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({ status: 'PUBLISHED', title: 'Three Things That Refused to Behave', externalVideoId: 'video-1', thumbnailSet: true });
    expect(platform.received[0]).toMatchObject({ bytes: e.master.byteLength, sha256: sha256(e.master) });
    // The default thumbnail (the first that paid off) was set.
    expect(Buffer.from(platform.thumbnails[0]!.png).equals(Buffer.from(await stored(s, e.variants[0]!.assetId)))).toBe(true);

    // Published: a further approval is a 409.
    await expect(s.publisher.approveEpisode(e.episode.id, approval(e.cut.id), 'owner')).rejects.toThrow(/already published/);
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

    // The film's Gate 2 refuses both of the episode's projects.
    await expect(s.publisher.approve(story.id, {}, 'owner')).rejects.toThrow(ConflictError);
    await expect(s.publisher.approve(e.frame.id, {}, 'owner')).rejects.toThrow(/only as the whole episode/);

    // Publications written past Gate 2 (as a bug or a stale writer might): each fails at the upload, nothing is sent.
    const base = { channelId: e.channel.channelId, title: 'Not approved (test)', approvedBy: 'nobody', notBefore: new Date() };
    const unapproved = await db.publication.create({ data: { ...base, projectId: e.frame.id, renderId: e.cut.id, episodeCutId: e.cut.id } });
    const noCut = await db.publication.create({ data: { ...base, projectId: e.frame.id, renderId: e.cut.id } });
    const storyAlone = await db.publication.create({ data: { ...base, projectId: story.id, renderId: render.id } });
    const otherRender = await db.publication.create({ data: { ...base, projectId: e.frame.id, renderId: render.id, episodeCutId: e.cut.id } });
    await s.publisher.tick();
    await s.publisher.settled();
    const after = async (id: string) => db.publication.findUniqueOrThrow({ where: { id } });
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

describe('a film at Gate 2, as before', () => {
  it('approves the newest render and uploads its bytes in one PUT, as it always did', async () => {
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

    const view = await s.publisher.approve(film.id, { privacy: 'unlisted' }, 'owner');
    expect(view).not.toHaveProperty('episodeCutId');
    expect(view).toMatchObject({ projectId: film.id, renderId: render.id, title: 'The Tulip Crash That Never Happened', privacy: 'unlisted' });
    await s.publisher.settled();

    const [put] = platform.puts();
    expect(Object.keys(put!.init)).toEqual(['method', 'headers', 'body']);
    expect(put!.init.headers).toEqual({ 'content-type': 'video/mp4', 'content-length': String(bytes.byteLength) });
    expect(put!.init.body).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(put!.init.body as Uint8Array).equals(bytes)).toBe(true);
    expect(platform.received[0]).toMatchObject({ bytes: bytes.byteLength, sha256: sha256(bytes) });
    expect(platform.sessions()[0]!.status).toMatchObject({ privacyStatus: 'unlisted' });
    expect(s.gets).toContain(asset.storageKey);
    expect(await db.publication.findUniqueOrThrow({ where: { id: view.id } })).toMatchObject({ status: 'PUBLISHED', externalVideoId: 'video-1', episodeCutId: null, thumbnailSet: false });
    expect(await db.approval.count()).toBe(0);
  });
});
