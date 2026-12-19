import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { Bundle, packageTitle, prepareOrderPackage, type Extra } from './billing-delivery-bundle.ts';
import { sidecar } from './billing-delivery-bytes.ts';

const db = useTestDatabase();
let video: Buffer;
beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'order-fixture-'));
  try {
    const file = join(dir, 'mock.mp4');
    await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-v', 'error', '-nostdin', '-filter_threads', '1', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:d=30:r=6',
      '-f', 'lavfi', '-i', 'sine=d=30', '-c:v', 'libx264', '-threads', '1', '-crf', '30', '-preset', 'ultrafast',
      '-c:a', 'aac', '-movflags', '+faststart', file,
    ]);
    video = await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function fixture(kind: 'commission' | 'film' | 'rehearsal') {
  const storage = createProviders(ALL_MOCK).storage;
  const buyer = await db.studioMember.create({ data: { name: 'Private buyer', email: 'buyer@example.test', passwordHash: 'unused', role: 'CLIENT' } });
  const order = await db.billingOrder.create({ data: {
    kind: kind === 'film' ? 'EPISODE' : 'SAMPLE', targetSeconds: 30, memberId: buyer.id, status: 'IN_PROGRESS',
    fulfillmentMode: kind === 'rehearsal' ? 'rehearsal' : 'native', brief: 'Private buyer instructions', style: 'History',
    revisionNotes: 'Private revisions', sceneEdits: [{ second: 4, note: 'Private edit' }], creative: { kit: { name: 'Private kit', tone: 'flat' } },
  } });
  const { id: projectId } = await db.project.create({ data: {
    slug: 'extras', title: order.brief, topic: order.brief, metadata: { orderId: order.id, orderVersion: 1 },
  } });
  const storageKey = 'private/' + randomUUID() + '.mp4';
  await storage.put(storageKey, video, { contentType: 'video/mp4' });
  const source = { kind, id: randomUUID(), title: order.brief, durationMs: 30_000, version: 1,
    mock: kind === 'rehearsal', assetId: randomUUID(), checksum: createHash('sha256').update(video).digest('hex'), sizeBytes: String(video.length) };
  const asset = { projectId, storageKey, metadata: {
    sample: kind === 'commission', rehearsal: kind === 'rehearsal', runId: source.id, orderId: order.id, version: 1,
    qa: { passed: true, notes: order.brief }, title: 'Planetary orbits', description: 'Watch how a planet moves around its star.',
    captions: { words: ['Planets', 'History', 'flat'].map((word, i) => ({ word, startMs: i * 10_000, endMs: i * 10_000 + 500 })) },
    attributions: ['Music by Example', order.revisionNotes], notes: order.revisionNotes,
  } };
  return { storage, asset, source, order };
}

const content = (extras: Extra[], name: string) => extras.find((e) => e.name === name)?.content;

describe('Private automated order packages', () => {
  it('uses one verified master read and pins a real PNG, transcript, descriptions, credits and chapters', async () => {
    const { storage, asset, source, order } = await fixture('commission');
    const reads = vi.spyOn(storage, 'getRange');
    const prepared = await prepareOrderPackage(db, storage, source, asset, order);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(prepared.master.blocks.length).toBeGreaterThan(1);
    const { extras } = Bundle.parse({ ...prepared, title: packageTitle(prepared.extras), mock: false, durationMs: 30_000 });
    expect(packageTitle(extras)).toBe('Planetary orbits');
    expect(JSON.stringify(extras)).not.toMatch(/Private |buyer@example|private\//);
    expect(content(extras, 'description')).toContain(asset.metadata.description);
    expect(content(extras, 'chapters')).toContain('Planets');
    expect(content(extras, 'sources')).toContain('Music by Example');
    expect(content(extras, 'srt')).toContain('00:00:10,000');
    expect(content(extras, 'vtt')).toContain('WEBVTT');
    expect(content(extras, 'vtt')).toContain('History');
    expect(content(extras, 'vtt')).toContain('flat');
    const thumb = content(extras, 'thumbnail');
    if (!thumb || typeof thumb === 'string') throw new Error('Thumbnail missing');
    const { data } = await sidecar(storage, thumb.key, thumb.size, thumb.checksum);
    expect(await sharp(data).metadata()).toMatchObject({ format: 'png', width: 1280, height: 720 });
    await storage.put(thumb.key, Buffer.alloc(thumb.size), { contentType: 'image/png' });
    await expect(sidecar(storage, thumb.key, thumb.size, thumb.checksum)).rejects.toThrow();
    expect(await db.mediaAsset.count()).toBe(0);
    expect(await db.publication.count()).toBe(0);
  });

  it('uses only published film fields and never exposes customer instructions in metadata or chapters', async () => {
    const { storage, asset, source, order } = await fixture('film');
    const { projectId } = asset;
    const script = await db.script.create({ data: { version: 1, projectId, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { version: 1, projectId, scope: 'FULL', scriptId: script.id } });
    await db.mediaAsset.create({ data: { id: source.assetId, projectId, kind: 'VIDEO_CLIP', mimeType: 'video/mp4', storageKey: asset.storageKey } });
    await db.animationRender.create({ data: {
      id: source.id, projectId, storyboardId: board.id, storyboardVersion: 1, assetId: source.assetId, checksPassed: true,
      status: 'SUCCEEDED', maxCostUsd: 1, spec: { captions: { words: [{ text: 'Space.', startMs: 0, endMs: 500 }] } },
      report: { chapters: [{ startMs: 0, firstWords: 'Space' }], private: order.revisionNotes },
    } });
    await db.videoPackage.create({ data: {
      projectId, renderId: source.id, chosenTitle: order.brief, titles: [order.brief], description: 'Private edit',
      tags: ['Private kit'], chapters: [{ startMs: 0, title: 'Private revisions' }],
    } });
    const { extras } = await prepareOrderPackage(db, storage, source, { ...asset, metadata: { renderId: source.id } }, order);
    expect(packageTitle(extras)).toBe('Animated film');
    expect(content(extras, 'srt')).toContain('Space.');
    expect(content(extras, 'description')).toContain('Space.');
    expect(JSON.stringify(extras)).not.toContain('Private ');
  });

  it('builds a rehearsal cover without extracting private storyboard frames or adding media library rows', async () => {
    const { storage, asset, source, order } = await fixture('rehearsal');
    const { extras } = await prepareOrderPackage(db, storage, source, asset, order);
    expect(packageTitle(extras)).toBe('Playback rehearsal');
    expect(content(extras, 'description')).toContain('synthetic audio');
    expect(content(extras, 'chapters')).toContain('Playback check');
    expect(content(extras, 'srt')).toBeUndefined();
    expect(JSON.stringify(extras)).not.toContain('Private ');
    const thumbnail = content(extras, 'thumbnail');
    if (!thumbnail || typeof thumbnail === 'string') throw new Error('Missing cover');
    expect(await sharp(await storage.get(thumbnail.key)).metadata()).toMatchObject({ format: 'png', width: 1280, height: 720 });
    expect(await db.mediaAsset.count()).toBe(0);
  });

  it('never publishes a thumbnail from the wrong order or damaged bytes, even with a matching object size', async () => {
    const { storage, asset, source, order } = await fixture('commission');
    await expect(prepareOrderPackage(db, storage, source, asset, { ...order, id: randomUUID() })).rejects.toThrow();
    const broken = Buffer.alloc(video.length);
    await storage.put(asset.storageKey, broken, { contentType: 'video/mp4' });
    await expect(prepareOrderPackage(db, storage, source, asset, order)).rejects.toThrow();
    const changed = { ...source, checksum: createHash('sha256').update(broken).digest('hex') };
    await expect(prepareOrderPackage(db, storage, changed, asset, order)).rejects.toThrow();
    expect(await storage.list('orders/')).toEqual([]);
  });
});
