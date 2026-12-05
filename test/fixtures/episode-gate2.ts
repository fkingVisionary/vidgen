import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import type { Database, Prisma } from '@docengine/database';
import { seal } from '../../modules/judge/src/index.ts';
import { buildAssetKey, type StorageProvider } from '../../packages/providers/src/index.ts';
import { segmentRendered } from '../../modules/judge/src/episodes/finish-fixtures.ts';
import { seedEpisodeFrame, type EpisodeFrameFixture, type SayWhatChannel } from './episode-frame.ts';
import { frameNarrated, voiceProfile } from './episode-production.ts';

/**
 * Gate 2 fixtures (V5, Watch and approve): an episode at AWAITING_APPROVAL as the Director leaves it there, written by
 * hand on a real database with nothing paid: its stories and the presenter's script approved and narrated for running
 * order v1 (episode-production's frameNarrated), every segment RENDERED (finish-fixtures' segmentRendered), cut v1
 * READY with its master stored (size and checksum on record), its chapters, the final QA's report, the Judge's
 * EPISODE_FINAL judgement and its package (three titles, three thumbnails stored); the channel connected to a test
 * account unless asked otherwise. And the scripted platform the e2e uploads to (no real one is ever called).
 */

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const uid = () => randomUUID().slice(0, 8);
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/**
 * The publishing platform, scripted (no network): the token, the upload session (its metadata kept), the master's
 * streamed PUT (its bytes counted, a video id answered) and the custom thumbnail. Shared with the e2e.
 */
export function scriptedPlatform() {
  const sessions: { title: string; privacyStatus: unknown; publishAt: unknown }[] = [];
  const sent: number[] = [];
  const thumbnails: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'access-token (test)' });
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable')) {
      const meta = JSON.parse(String(init?.body)) as { snippet: { title: string }; status: Record<string, unknown> };
      sessions.push({ title: meta.snippet.title, privacyStatus: meta.status.privacyStatus, publishAt: meta.status.publishAt ?? null });
      return new Response('', { status: 200, headers: { location: `https://upload.test/session/${sessions.length}` } });
    }
    if (url.startsWith('https://upload.test/session/')) {
      let bytes = 0;
      for await (const chunk of init!.body as unknown as AsyncIterable<Uint8Array>) bytes += chunk.byteLength;
      sent.push(bytes);
      return Response.json({ id: `video-e2e-${sessions.length}` });
    }
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set')) {
      thumbnails.push(new URL(url).searchParams.get('videoId') ?? '');
      return Response.json({});
    }
    throw new Error(`The scripted platform got an unexpected request: ${init?.method ?? 'GET'} ${url}`);
  };
  return { fetch, sessions, sent, thumbnails };
}

/** A file stored as the media stages store theirs: its bytes in storage, its row with size and checksum. */
async function storedAsset(db: Database, storage: StorageProvider, o: { projectId: string; kind: 'RENDER' | 'IMAGE'; bytes: Uint8Array; mimeType: string; durationMs?: number }) {
  const id = randomUUID();
  const storageKey = buildAssetKey({ projectId: o.projectId, kind: o.kind, assetId: id, ext: o.kind === 'RENDER' ? 'mp4' : 'png' });
  await storage.put(storageKey, o.bytes, { contentType: o.mimeType });
  return db.mediaAsset.create({ data: { id, projectId: o.projectId, kind: o.kind, storageKey, mimeType: o.mimeType, sizeBytes: BigInt(o.bytes.byteLength), checksumSha256: sha256(o.bytes), durationMs: o.durationMs ?? null, isMock: true } });
}

/** A plain 16:9 PNG of one colour (a real image: the platform and the browser read it). */
export function solidPng(hex: string, width = 320, height = 180): Buffer {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r!, g!, b!], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The channel connected to a test publishing account (its refresh token sealed with `key`), long uploads allowed. */
export async function connectChannel(db: Database, channelId: string, key: Buffer, o: { longUploads?: string | null; title?: string } = {}) {
  return db.channelConnection.create({
    data: { channelId, provider: 'youtube', externalChannelId: `UC-test-${uid()}`, externalTitle: o.title ?? 'Say What?', refreshTokenEnc: seal(key, 'refresh-token (test)'), scopes: 'upload', longUploads: o.longUploads === undefined ? 'allowed' : o.longUploads },
  });
}

export interface Gate2Options {
  channel?: SayWhatChannel;
  stories?: number;
  /** The stories' titles, in order (default: the synthetic stories'). */
  titles?: readonly string[];
  theme?: string;
  /** The three titles the package offers (the first proposed). */
  packageTitles?: readonly string[];
  /** Connect the channel with this token key (default: not connected). */
  connectWith?: Buffer;
  /** The Judge's summary (default: a passing one). */
  judge?: { verdict: 'PASS' | 'SEND_BACK' | 'ESCALATE'; summary: string };
  /** How long each story runs (ms; default 5 min). */
  storyMs?: number;
}

export interface Gate2Episode {
  frame: EpisodeFrameFixture;
  episodeId: string;
  cut: { id: string; version: number; assetId: string };
  master: Uint8Array;
  packageId: string;
  /** The thumbnails' layouts, the proposed one first. */
  layouts: string[];
  titles: string[];
}

/** An episode at AWAITING_APPROVAL with cut v1 READY, judged, checked and packaged (see the file's note). */
export async function gate2Episode(db: Database, storage: StorageProvider, o: Gate2Options = {}): Promise<Gate2Episode> {
  const frame = await seedEpisodeFrame(db, { stories: o.stories ?? 3, ...(o.channel ? { channel: o.channel } : {}), frameStatus: 'SCRIPT_DRAFT', episodeStatus: 'PRODUCING' });
  const episodeId = frame.episodeId;
  if (o.theme) await db.episode.update({ where: { id: episodeId }, data: { theme: o.theme } });
  if (o.titles) {
    const candidates = await db.episodeCandidate.findMany({ where: { episodeId }, orderBy: { candidateKey: 'asc' } });
    for (const [i, c] of candidates.entries()) {
      const title = o.titles[i];
      if (!title) continue;
      await db.episodeCandidate.update({ where: { id: c.id }, data: { title } });
      if (c.projectId) await db.project.update({ where: { id: c.projectId }, data: { title } });
    }
  }
  // The presenter's script approved and narrated for running order v1, every segment rendered.
  await frameNarrated(db, episodeId, 1, await voiceProfile(db));
  for (const s of frame.stories) await db.project.update({ where: { id: s.projectId }, data: { status: 'STORYBOARD_APPROVED' } });
  const storyMs = o.storyMs ?? 300_000;
  const segments = await db.episodeSegment.findMany({ where: { episodeId, orderVersion: 1 }, orderBy: { position: 'asc' } });
  const titleOf = new Map((await db.episodeCandidate.findMany({ where: { episodeId }, select: { id: true, title: true } })).map((c) => [c.id, c.title]));
  const chapters: { startMs: number; title: string; segmentKey: string }[] = [];
  let at = 0;
  for (const s of segments) {
    const ms = s.role === 'STORY' ? storyMs : 20_000;
    await segmentRendered(db, episodeId, s.segmentKey, s.storyProjectId ?? frame.frameProjectId, ms);
    const title = s.role === 'STORY' ? (titleOf.get(s.candidateId ?? '') ?? s.segmentKey) : s.role === 'COLD_OPEN' ? 'Cold open' : s.role === 'INTRO' ? 'Introduction' : s.role === 'CONCLUSION' ? 'Conclusion' : null;
    if (s.role === 'TRANSITION') {
      // A transition folds into the story after it: that story's chapter starts here.
      chapters.push({ startMs: at, title: '', segmentKey: '' });
    } else if (title) {
      const pending = chapters.at(-1);
      if (pending && pending.segmentKey === '') {
        pending.title = title;
        pending.segmentKey = s.segmentKey;
      } else chapters.push({ startMs: at, title, segmentKey: s.segmentKey });
    }
    at += ms;
  }

  // Cut v1: its master stored, READY.
  const master = randomBytes(256 * 1024 + 11);
  const asset = await storedAsset(db, storage, { projectId: frame.frameProjectId, kind: 'RENDER', bytes: master, mimeType: 'video/mp4', durationMs: at });
  const cut = await db.episodeCut.create({ data: { episodeId, version: 1, orderVersion: 1, status: 'READY', manifest: {}, manifestHash: `test-${uid()}`, assetId: asset.id, chapters: json(chapters), durationMs: at, finishedAt: new Date() } });
  const qa = await db.qaReport.create({ data: { projectId: frame.frameProjectId, episodeCutId: cut.id, qaVersion: 'episode-qa.1', findings: json({ overallScore: 90, categoryScores: {}, warnings: [], blockingErrors: [] }), hasBlockingErrors: false, overallScore: 90 } });
  const judge = o.judge ?? { verdict: 'PASS' as const, summary: 'Clear and well paced; the three stories hold together.' };
  const judgement = await db.judgement.create({ data: { projectId: frame.frameProjectId, gate: 'EPISODE_FINAL', artifactKind: 'episode_cut', artifactId: cut.id, verdict: judge.verdict, summary: judge.summary, score: 8.4, rubricVersion: 'test', rubric: {}, autonomyLevel: 'L1' } });
  await db.episodeCut.update({ where: { id: cut.id }, data: { qaReportId: qa.id, finalJudgementId: judgement.id } });

  // Its package: three titles, three thumbnails whose words passed the check.
  const titles = [...(o.packageTitles ?? ['The town that lived 41 days backwards', 'Who kept the Saltrock light burning?', 'Three things that refused to behave'])];
  const colors: Record<string, string> = { 'subject-dominant': '#1d3b53', 'mascot-reaction': '#5b2a3c', 'character-side': '#2f4f2a' };
  const variants: { layout: string; assetId: string; text: string; paysOff: boolean; reason: string }[] = [];
  for (const [layout, color] of Object.entries(colors)) {
    const png = solidPng(color);
    const a = await storedAsset(db, storage, { projectId: frame.frameProjectId, kind: 'IMAGE', bytes: png, mimeType: 'image/png' });
    variants.push({ layout, assetId: a.id, text: layout === 'subject-dominant' ? 'PAID FOR TAILS' : layout === 'mascot-reaction' ? 'PRICES BY LAW' : 'CLIPPED COINS', paysOff: true, reason: 'It rests on what the episode says (test)' });
  }
  const pkg = await db.videoPackage.create({
    data: { projectId: frame.frameProjectId, renderId: cut.id, episodeCutId: cut.id, titles, description: 'Three true stories of fixes that backfired (test).', chapters: json(chapters), tags: ['true stories'], thumbnails: json(variants), thumbnailAssetId: variants[0]!.assetId, thumbnailText: variants[0]!.text },
  });
  await db.episode.update({ where: { id: episodeId }, data: { status: 'AWAITING_APPROVAL' } });
  if (o.connectWith) await connectChannel(db, frame.channel.channelId, o.connectWith);
  return { frame, episodeId, cut: { id: cut.id, version: 1, assetId: asset.id }, master, packageId: pkg.id, layouts: variants.map((v) => v.layout), titles };
}

/** The episode out on the platform: approved and published (its publication PUBLISHED as the Publisher leaves it). */
export async function publishedEpisode(db: Database, g: Gate2Episode, o: { privacy?: 'public' | 'private' | 'unlisted'; publishAt?: Date | null; uploadedAt?: Date } = {}) {
  const uploadedAt = o.uploadedAt ?? new Date(Date.now() - 3 * 86_400_000);
  await db.episodeCut.update({ where: { id: g.cut.id }, data: { status: 'APPROVED' } });
  await db.episode.update({ where: { id: g.episodeId }, data: { status: 'PUBLISHED' } });
  const video = `video-${uid()}`;
  return db.publication.create({
    data: {
      projectId: g.frame.frameProjectId,
      channelId: g.frame.channel.channelId,
      renderId: g.cut.id,
      episodeCutId: g.cut.id,
      packageId: g.packageId,
      status: 'PUBLISHED',
      privacy: o.privacy ?? 'private',
      title: g.titles[0]!,
      publishAt: o.publishAt ?? null,
      externalVideoId: video,
      url: `https://www.youtube.com/watch?v=${video}`,
      thumbnailSet: true,
      attempts: 1,
      approvedBy: 'owner',
      createdAt: uploadedAt,
      uploadedAt,
    },
  });
}
