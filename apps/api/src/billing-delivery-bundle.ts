import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RenderCaptionWord } from '@docengine/core';
import type { BillingOrder, Tx } from '@docengine/database';
import type { StorageProvider } from '@docengine/providers';
import { cuesFromWords, toSrt, toVtt } from '@docengine/render';
import { z } from 'zod';
import { FileProof, MasterProof, proveMaster, sidecar } from './billing-delivery-bytes.ts';
import { orderExtras } from './order-extras.ts';
import { unavailable } from './studio-review-delivery.ts';

const Extra = z.object({
  name: z.enum(['metadata', 'description', 'chapters', 'sources', 'thumbnail', 'srt', 'vtt']),
  label: z.string(), extension: z.enum(['json', 'txt', 'png', 'jpg', 'srt', 'vtt']), type: z.string(),
  content: z.union([z.string(), FileProof]),
});
export type Extra = z.infer<typeof Extra>;
export const Bundle = z.object({
  title: z.string(), durationMs: z.number().int().positive(), mock: z.boolean(),
  master: MasterProof, extras: z.array(Extra),
});
export type Bundle = z.infer<typeof Bundle>;

const obj = (x: unknown): Record<string, unknown> => typeof x === 'object' && x && !Array.isArray(x) ? x as Record<string, unknown> : {};
const strings = (x: unknown) => Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [];
const json = (name: Extra['name'], label: string, data: unknown): Extra => ({
  name, label, extension: 'json', type: 'application/json', content: JSON.stringify(data, null, 2) + '\n',
});
const captions = {
  srt: { extension: 'srt', label: 'SRT captions', type: 'application/x-subrip' },
  vtt: { extension: 'vtt', label: 'WebVTT captions', type: 'text/vtt' },
} as const;

// A managed film's internal project title can contain the entire client brief.
export function packageTitle(extras: Extra[]): string {
  const file = extras.find((item) => item.name === 'metadata');
  if (typeof file?.content === 'string') {
    const title = obj(JSON.parse(file.content)).title;
    if (typeof title === 'string' && title.trim()) return title;
  }
  return 'Animated film';
}

type Selection = {
  kind: string; id: string; title: string; durationMs: number; version: number; mock: boolean;
  assetId: string; checksum: string; sizeBytes: string;
};
type Asset = { projectId: string | null; metadata: unknown; storageKey: string };

/** Stage only managed native video. The same blocks supply the proof and the thumbnail, with no extra object read. */
export async function prepareOrderPackage(db: Tx, storage: StorageProvider, source: Selection, asset: Asset, order?: BillingOrder) {
  const file = { id: source.assetId, key: asset.storageKey, size: Number(source.sizeBytes), checksum: source.checksum };
  if (!order && ['commission', 'rehearsal'].includes(source.kind)) throw unavailable();
  if (!order || source.kind === 'rehearsal') {
    const master = await proveMaster(storage, file);
    const extras = order ? await orderExtras(db, storage, source, asset, order) : await packageFiles(db, storage, source, asset);
    return { master, extras };
  }
  const dir = await mkdtemp(join(tmpdir(), 'order-preview-'));
  try {
    const path = join(dir, 'master.mp4');
    const local = await open(path, 'wx', 0o600);
    const master = await proveMaster(storage, file, (block) => local.writeFile(block)).finally(() => local.close());
    const extras = await orderExtras(db, storage, source, asset, order, path);
    return { master, extras };
  } catch {
    throw unavailable();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Pin public package fields only. Never expose reports, prompts, raw sources, notes or storage keys. */
export async function packageFiles(db: Tx, storage: StorageProvider, source: Selection, asset: Asset) {
  const projectId = asset.projectId;
  if (!projectId) throw unavailable();
  const extras: Extra[] = [];
  const projects = [projectId];
  const credits = new Set(strings(obj(asset.metadata).attributions));
  const credit = (report: unknown) => strings(obj(obj(report).music).attributions).forEach((v) => credits.add(v));
  const pkg = source.kind === 'sample' ? null : await db.videoPackage.findFirst({
    where: { projectId, renderId: source.id, episodeCutId: source.kind === 'episode' ? source.id : null },
    orderBy: { createdAt: 'desc' },
    select: { chosenTitle: true, titles: true, description: true, tags: true, chapters: true, thumbnailAssetId: true },
  });
  async function stored(id: string, name: 'thumbnail' | 'srt' | 'vtt') {
    const row = await db.mediaAsset.findFirst({
      where: { id, projectId, kind: name === 'thumbnail' ? 'IMAGE' : 'SUBTITLE' },
      select: { storageKey: true, mimeType: true, checksumSha256: true, sizeBytes: true },
    });
    if (!row?.sizeBytes) throw unavailable();
    const { checksum } = await sidecar(storage, row.storageKey, Number(row.sizeBytes), row.checksumSha256);
    const content = { id, key: row.storageKey, size: Number(row.sizeBytes), checksum };
    if (name === 'thumbnail') {
      if (row.mimeType !== 'image/png' && row.mimeType !== 'image/jpeg') return;
      extras.push({ name, content, type: row.mimeType, extension: row.mimeType === 'image/png' ? 'png' : 'jpg', label: 'Thumbnail' });
    } else extras.push({ name, content, ...captions[name] });
  }
  if (pkg?.thumbnailAssetId) await stored(pkg.thumbnailAssetId, 'thumbnail');
  let chapters: unknown = pkg?.chapters;
  if (source.kind === 'episode') {
    const cut = await db.episodeCut.findFirstOrThrow({
      where: { id: source.id, episode: { frameProjectId: projectId } },
      select: { episodeId: true, orderVersion: true, chapters: true, srtAssetId: true, vttAssetId: true },
    });
    if (cut.srtAssetId) await stored(cut.srtAssetId, 'srt');
    if (cut.vttAssetId) await stored(cut.vttAssetId, 'vtt');
    chapters ??= cut.chapters;
    const segments = await db.episodeSegment.findMany({
      where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion },
      select: { storyProjectId: true, animationRender: { select: { report: true } } },
    });
    for (const segment of segments) {
      if (segment.storyProjectId) projects.push(segment.storyProjectId);
      credit(segment.animationRender?.report);
    }
  } else if (source.kind === 'film') {
    const film = await db.animationRender.findFirstOrThrow({
      where: { id: source.id, projectId }, select: { report: true, spec: true },
    });
    chapters ??= obj(film.report).chapters;
    credit(film.report);
    const words = z.array(RenderCaptionWord).nonempty().safeParse(obj(obj(film.spec).captions).words);
    if (words.success) {
      const cues = cuesFromWords(words.data);
      extras.push({ name: 'srt', ...captions.srt, content: toSrt(cues) }, { name: 'vtt', ...captions.vtt, content: toVtt(cues) });
    }
  } else {
    const job = await db.job.findFirstOrThrow({ where: { id: source.id, projectId }, select: { result: true } });
    const report = obj(obj(job.result).report);
    chapters = report.chapters;
    credit(report);
  }
  if (Array.isArray(chapters)) {
    const valid = chapters.flatMap((item) => {
      const { title, firstWords, startMs } = obj(item);
      const text = typeof title === 'string' ? title : firstWords;
      return typeof text === 'string' && typeof startMs === 'number' ? [{ startMs, title: text }] : [];
    });
    if (valid.length) extras.push(json('chapters', 'Chapters', valid));
  }
  const sources = source.kind === 'sample' ? [] : await db.source.findMany({
    where: { projectId: { in: projects }, retrievalStatus: 'RETRIEVED' },
    select: { title: true, citation: true, author: true, publisher: true, publishedDate: true }, orderBy: { id: 'asc' },
  });
  if (sources.length || credits.size) extras.push(json('sources', 'Sources and credits', { sources, credits: [...credits] }));
  extras.push(json('metadata', 'Video details', {
    title: pkg?.chosenTitle || strings(pkg?.titles)[0] || source.title,
    description: pkg?.description ?? '', tags: strings(pkg?.tags), durationMs: source.durationMs, version: source.version, mock: source.mock,
  }));
  return extras;
}
