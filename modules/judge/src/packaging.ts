import { randomUUID } from 'node:crypto';
import { HISTORY_ECONOMICS_PROFILE, type ChannelPublishing, type ChannelThumbnail, type VideoPackageView } from '@docengine/core';
import { libraryCaller } from '@docengine/animation';
import { configScriptStyle, resolveChannelConfig } from '@docengine/channel';
import type { Database, Prisma, VideoPackage } from '@docengine/database';
import { ConflictError, NotFoundError, silentLogger, type Logger } from '@docengine/pipeline';
import { buildAssetKey, type ProviderSet } from '@docengine/providers';
import sharp, { type OverlayOptions } from 'sharp';
import { z } from 'zod';

/**
 * The Packager (STUDIO_PLAN §2): a finished video's YouTube package — title
 * options, the description (a hook, a summary, chapters at the sections'
 * real start times, sources, music credits, the AI disclosure), tags, and a
 * thumbnail composed by code from the video's own set and cast with big,
 * outlined words (so it always looks like the video it sells). One model
 * call through the ledger; the person picks the title at Gate 2.
 */

export const PACKAGE_TASK = 'studio.package';
export const PACKAGE_PROMPT_VERSION = 'studio-package-1.0-2026-12-08';
const PACKAGE_MAX_TOKENS = 8000;
const THUMB = { width: 1280, height: 720 } as const;
/** YouTube chapters: the first at 0:00, at least three, each at least ten seconds long. */
const CHAPTER_MIN_MS = 10_000;

export const PackageOutput = z
  .object({
    titles: z.array(z.string().trim().min(3).max(100)).min(3).max(5),
    /** The first two lines of the description (what shows above "more"): the hook. */
    lead: z.string().trim().min(10).max(500),
    summary: z.string().trim().min(10).max(1500),
    chapterTitles: z.array(z.object({ sectionKey: z.string(), title: z.string().trim().min(2).max(60) }).strict()).max(40),
    tags: z.array(z.string().trim().min(2).max(40)).max(15),
    thumbnail: z
      .object({
        /** Two to four big words; never the title repeated. */
        text: z.string().trim().min(2).max(28),
        characterKey: z.string().nullable(),
        poseKey: z.string().nullable(),
        setKey: z.string().nullable(),
        /** Where the character stands; the words go on the other side. */
        side: z.enum(['left', 'right']),
      })
      .strict(),
    notes: z.array(z.string().trim().min(1).max(300)).max(5),
  })
  .strict();
export type PackageOutput = z.infer<typeof PackageOutput>;

export function packageSystemPrompt(): string {
  return `You are the Packager of a YouTube channel: you write what makes a finished video get clicked and watched — its title options, description, chapter names, tags and the thumbnail idea. Clicks come from curiosity and a clear promise; watch time comes from the video paying that promise off, so never promise what the video does not deliver.

TITLES (3–5, best first)
- Specific and curious: a concrete thing (a number, a person, a place, an absurd fact) and a gap the viewer wants closed. Under 70 characters where possible; sentence case or title case, never ALL CAPS, no emoji, no clickbait lies, no "You won't believe".
- Different angles across the options (the paradox, the stakes, the person, the question).

DESCRIPTION
- lead: the first two lines (shown before "more"): the hook in plain words, never "In this video".
- summary: a short paragraph on what the video tells, honest about what is legend and what is record.

CHAPTERS: a short, intriguing name (2–6 words) for each chapter given, by its sectionKey; never "Introduction" or "Conclusion".

TAGS: up to 15, the searches this video answers.

THUMBNAIL (composed by code from the video's own set and cast: a background, one character on one side, big outlined words on the other)
- text: two to four huge words that add to the title, never repeat it (an emotion, a number, a twist: "TOTALLY BROKE", "$6 → $50", "IT WAS A SCAM").
- characterKey and poseKey: the character and the pose with the strongest reaction (a shocked, laughing or panicked pose beats neutral); setKey: the most recognisable place. Use only the keys listed.

NOTES: up to five short notes for the owner on why these choices should be clicked.`;
}

export interface PackagePromptInput {
  title: string;
  channel: string;
  style: string;
  idea: { hook: string; thumbnail: string | null } | null;
  narration: string;
  chapters: { sectionKey: string; startMs: number; firstWords: string }[];
  cast: { key: string; name: string; poses: string[] }[];
  sets: { key: string; name: string }[];
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

export function packagePrompt(a: PackagePromptInput): string {
  return [
    `VIDEO: ${a.title}`,
    `CHANNEL: ${a.channel} (${a.style})`,
    a.idea ? `THE IDEA'S HOOK: ${a.idea.hook}${a.idea.thumbnail ? `\nTHE IDEA'S THUMBNAIL: ${a.idea.thumbnail}` : ''}` : null,
    `CHAPTERS (sectionKey, start, first words heard):\n${a.chapters.map((c) => `- ${c.sectionKey} at ${clock(c.startMs)}: "${c.firstWords}"`).join('\n') || '- none'}`,
    `CAST (characterKey: name; poses):\n${a.cast.map((c) => `- ${c.key}: ${c.name}; poses ${['neutral', ...c.poses].join(', ')}`).join('\n') || '- none'}`,
    `SETS (setKey: name):\n${a.sets.map((s) => `- ${s.key}: ${s.name}`).join('\n') || '- none'}`,
    `NARRATION:\n${a.narration.slice(0, 16_000)}`,
  ]
    .filter((x): x is string => x !== null)
    .join('\n\n');
}

/** YouTube's chapter rules: from 0:00, at least three, each at least ten seconds (shorter ones merge into the one before). */
export function youtubeChapters(chapters: readonly { startMs: number; title: string }[], durationMs: number): { startMs: number; title: string }[] {
  const sorted = [...chapters].sort((a, b) => a.startMs - b.startMs);
  const out: { startMs: number; title: string }[] = [];
  for (const c of sorted) {
    const prev = out[out.length - 1];
    if (prev && c.startMs - prev.startMs < CHAPTER_MIN_MS) continue;
    out.push({ ...c });
  }
  if (out[0]) out[0].startMs = 0;
  const last = out[out.length - 1];
  if (last && durationMs - last.startMs < CHAPTER_MIN_MS) out.pop();
  return out.length >= 3 ? out : [];
}

/** The description as posted: lead, summary, chapters, sources, music credits, the fiction note and the channel's disclosure line (its profile's). */
export function composeDescription(
  a: { lead: string; summary: string; chapters: { startMs: number; title: string }[]; sources: string[]; music: string[]; fiction: string[] },
  publishing: Pick<ChannelPublishing, 'disclosureLine'> = HISTORY_ECONOMICS_PROFILE.publishing,
): string {
  return [
    a.lead,
    a.summary,
    a.chapters.length ? `Chapters\n${a.chapters.map((c) => `${clock(c.startMs)} ${c.title}`).join('\n')}` : null,
    a.sources.length ? `Sources\n${a.sources.map((s) => `- ${s}`).join('\n')}` : null,
    a.music.length ? `Music\n${a.music.map((m) => `- ${m}`).join('\n')}` : null,
    a.fiction.length ? `${a.fiction.join(', ')} ${a.fiction.length === 1 ? 'is an invented character' : 'are invented characters'}, a guide through the story; everyone else is from the record.` : null,
    publishing.disclosureLine,
  ]
    .filter((x): x is string => !!x)
    .join('\n\n')
    .slice(0, 5000);
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The words split into one or two balanced lines. */
export function thumbLines(text: string): string[] {
  const words = text.toUpperCase().split(/\s+/).filter(Boolean);
  if (words.length <= 1 || text.length <= 10) return [words.join(' ')];
  let best = [words.join(' ')];
  let score = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const d = Math.abs(a.length - b.length);
    if (d < score) {
      score = d;
      best = [a, b];
    }
  }
  return best;
}

/**
 * The thumbnail: the set (cover), the character big on one side, the words huge and outlined on the other, in the
 * channel's thumbnail colours and font (its profile's).
 */
export async function composeThumbnail(
  a: { set: Uint8Array | null; sprite: Uint8Array | null; text: string; side: 'left' | 'right' },
  style: Pick<ChannelThumbnail, 'background' | 'textFill' | 'textStroke' | 'fontFamily'> = HISTORY_ECONOMICS_PROFILE.thumbnail,
): Promise<Uint8Array> {
  const { width: W, height: H } = THUMB;
  // The set a little dimmed and richer, so the character and the words pop off it.
  const base = a.set ? sharp(await sharp(a.set).resize(W, H, { fit: 'cover' }).modulate({ brightness: 0.78, saturation: 1.15 }).png().toBuffer()) : sharp({ create: { width: W, height: H, channels: 3, background: style.background } });
  const layers: OverlayOptions[] = [];
  let textX0 = 40;
  let textX1 = W - 40;
  if (a.sprite) {
    // Big: the figure at about 1.5× the frame height, cropped at the waist, so the face reads on a phone.
    const sprite = await sharp(a.sprite).trim().resize({ height: Math.round(H * 1.5), fit: 'inside' }).png().toBuffer();
    const meta = await sharp(sprite).metadata();
    const w = Math.min(meta.width ?? 0, Math.round(W * 0.5));
    const fitted = w < (meta.width ?? 0) ? await sharp(sprite).resize({ width: w }).png().toBuffer() : sprite;
    const fm = await sharp(fitted).metadata();
    const left = a.side === 'left' ? 10 : W - (fm.width ?? w) - 10;
    // The figure fills the height with its head near the top; whatever falls below the frame is cut off.
    const top = Math.max(0, Math.min(Math.round(H * 0.04), H - (fm.height ?? H)));
    const visible = Math.min(fm.height ?? H, H - top);
    const cropped = visible < (fm.height ?? H) ? await sharp(fitted).extract({ left: 0, top: 0, width: fm.width ?? w, height: visible }).png().toBuffer() : fitted;
    layers.push({ input: cropped, left, top });
    if (a.side === 'left') textX0 = (fm.width ?? w) + 20;
    else textX1 = W - (fm.width ?? w) - 20;
  }
  const lines = thumbLines(a.text);
  const boxW = textX1 - textX0;
  const longest = Math.max(...lines.map((l) => l.length), 1);
  const size = Math.max(64, Math.min(170, Math.floor((boxW - 40) / (longest * 0.84)), Math.floor((H * 0.7) / lines.length)));
  const cx = (textX0 + textX1) / 2;
  const top = H / 2 - (lines.length * size * 1.05) / 2 + size * 0.85;
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${lines
    .map((l, i) => `<text x="${cx}" y="${Math.round(top + i * size * 1.05)}" text-anchor="middle" font-family="${xml(style.fontFamily)}" font-weight="900" font-size="${size}" fill="${style.textFill}" stroke="${style.textStroke}" stroke-width="${Math.round(size / 9)}" paint-order="stroke" stroke-linejoin="round">${xml(l)}</text>`)
    .join('')}</svg>`;
  layers.push({ input: Buffer.from(svg), left: 0, top: 0 });
  return new Uint8Array(await base.composite(layers).png().toBuffer());
}

export interface PackagerDeps {
  db: Database;
  providers: Pick<ProviderSet, 'ai' | 'storage'>;
  model?: string;
  logger?: Logger;
}

const iso = (d: Date) => d.toISOString();

export function toPackageView(row: VideoPackage, thumbnailUrl: string | null): VideoPackageView {
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    id: row.id,
    projectId: row.projectId,
    renderId: row.renderId,
    status: row.status,
    titles: arr(row.titles).filter((x): x is string => typeof x === 'string'),
    chosenTitle: row.chosenTitle,
    description: row.description,
    chapters: arr(row.chapters) as { startMs: number; title: string }[],
    tags: arr(row.tags).filter((x): x is string => typeof x === 'string'),
    thumbnailText: row.thumbnailText,
    thumbnailUrl,
    notes: arr(row.notes).filter((x): x is string => typeof x === 'string'),
    createdAt: iso(row.createdAt),
  };
}

interface ReportShape {
  durationMs?: number;
  chapters?: { sectionKey: string; startMs: number; firstWords: string }[];
  castPlan?: { characters?: { key: string; name: string; basis: string }[] };
  music?: { attributions?: string[] };
}

export class Packager {
  private readonly logger: Logger;

  constructor(private readonly deps: PackagerDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  /** The newest package of a project's newest finished render (null: none yet). */
  async latest(projectId: string): Promise<VideoPackageView | null> {
    const row = await this.deps.db.videoPackage.findFirst({ where: { projectId }, orderBy: { createdAt: 'desc' } });
    return row ? toPackageView(row, row.thumbnailAssetId ? `/api/media/${row.thumbnailAssetId}` : null) : null;
  }

  async forRender(renderId: string): Promise<VideoPackageView | null> {
    const row = await this.deps.db.videoPackage.findFirst({ where: { renderId }, orderBy: { createdAt: 'desc' } });
    return row ? toPackageView(row, row.thumbnailAssetId ? `/api/media/${row.thumbnailAssetId}` : null) : null;
  }

  async chooseTitle(packageId: string, title: string): Promise<VideoPackageView> {
    const row = await this.deps.db.videoPackage.update({ where: { id: packageId }, data: { chosenTitle: title } }).catch(() => null);
    if (!row) throw new NotFoundError('Video package', packageId);
    return toPackageView(row, row.thumbnailAssetId ? `/api/media/${row.thumbnailAssetId}` : null);
  }

  /** Packages the project's newest finished render (one model call, the thumbnail composed by code). */
  async package(projectId: string): Promise<VideoPackageView> {
    const { db, providers } = this.deps;
    const project = await db.project.findUnique({ where: { id: projectId }, include: { channel: true, idea: true } });
    if (!project) throw new NotFoundError('Project', projectId);
    const render = await db.animationRender.findFirst({ where: { projectId, status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' } });
    if (!render) throw new ConflictError('The project has no finished render to package');
    const report = (render.report ?? {}) as ReportShape;
    // The guide version the project is made with (its pinned version), as every stage reads it.
    const channelConfig = await resolveChannelConfig(db, projectId);

    // The narration (the approved script's blocks, in order), the cast and the sets the video shows.
    const script = await db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
    const blocks = script ? await db.scriptBlock.findMany({ where: { scriptId: script.id }, select: { blockKey: true, text: true } }) : [];
    const order = (k: string) => k.split('.').map((x) => Number(x) || 0);
    blocks.sort((a, b) => {
      const [a1 = 0, a2 = 0] = order(a.blockKey);
      const [b1 = 0, b2 = 0] = order(b.blockKey);
      return a1 - b1 || a2 - b2;
    });
    const narration = blocks.map((b) => b.text).join('\n');
    const planned = report.castPlan?.characters ?? [];
    const characters = project.channelId ? await db.castCharacter.findMany({ where: { channelId: project.channelId, key: { in: planned.map((c) => c.key) }, status: 'APPROVED' }, include: { poses: { where: { status: 'APPROVED' } }, baseAsset: true } }) : [];
    const spec = (render.spec ?? {}) as { scenes?: { params?: { set?: { background?: string } } }[] };
    const setKeys = [...new Set((spec.scenes ?? []).map((s) => /^cast\/sets\/([a-z0-9-]+)\.png$/.exec(s.params?.set?.background ?? '')?.[1]).filter((x): x is string => !!x))];
    const sets = project.channelId ? await db.castSet.findMany({ where: { channelId: project.channelId, key: { in: setKeys } }, include: { imageAsset: true } }) : [];
    const chapters = report.chapters ?? [];

    const content = packagePrompt({
      title: project.title,
      channel: project.channel?.name ?? 'the channel',
      style: configScriptStyle(channelConfig).label,
      idea: project.idea ? { hook: project.idea.hook, thumbnail: project.idea.thumbnail } : null,
      narration,
      chapters,
      cast: characters.map((c) => ({ key: c.key, name: c.name, poses: c.poses.map((p) => p.poseKey) })),
      sets: sets.map((s) => ({ key: s.key, name: s.name })),
    });
    let callId: string | null = null;
    const call = libraryCaller(db, providers as ProviderSet, { projectId });
    const r = await call(
      'ai',
      'generateObject',
      () =>
        providers.ai.generateObject({
          task: PACKAGE_TASK,
          schema: PackageOutput,
          schemaName: 'VideoPackage',
          system: packageSystemPrompt(),
          messages: [{ role: 'user', content }],
          effort: 'medium',
          maxTokens: PACKAGE_MAX_TOKENS,
          ...(this.deps.model ? { model: this.deps.model } : {}),
        }),
      { request: { task: PACKAGE_TASK, renderId: render.id, promptVersion: PACKAGE_PROMPT_VERSION }, summarize: (x) => ({ titles: x.object.titles.length }), onRecorded: (id) => (callId = id) },
    );
    const out = r.object;

    // Chapters at the sections' real start times, named by the Packager, within YouTube's rules.
    const named = chapters.map((c) => ({ startMs: c.startMs, title: out.chapterTitles.find((t) => t.sectionKey === c.sectionKey)?.title ?? '' })).filter((c) => c.title);
    const yt = youtubeChapters(named, report.durationMs ?? 0);
    const sources = (await db.source.findMany({ where: { projectId, retrievalStatus: 'RETRIEVED', duplicateOfId: null, citations: { some: {} } }, orderBy: { createdAt: 'asc' }, take: 8, select: { title: true, url: true } })).map((s) => (s.url ? `${s.title}: ${s.url}` : s.title));
    const fiction = planned.filter((c) => c.basis === 'FICTION').map((c) => c.name);
    const description = composeDescription({ lead: out.lead, summary: out.summary, chapters: yt, sources, music: report.music?.attributions ?? [], fiction }, channelConfig.profile.publishing);

    // The thumbnail: the chosen set and character pose (else the first of each), composed by code.
    const set = sets.find((s) => s.key === out.thumbnail.setKey) ?? sets[0] ?? null;
    const character = characters.find((c) => c.key === out.thumbnail.characterKey) ?? characters[0] ?? null;
    const pose = character?.poses.find((p) => p.poseKey === out.thumbnail.poseKey) ?? null;
    const spriteAssetId = pose?.spriteAssetId ?? character?.baseAssetId ?? null;
    const spriteKey = spriteAssetId ? (await db.mediaAsset.findUnique({ where: { id: spriteAssetId }, select: { storageKey: true } }))?.storageKey : null;
    let thumbnailAssetId: string | null = null;
    try {
      const png = await composeThumbnail(
        {
          set: set ? await providers.storage.get(set.imageAsset.storageKey) : null,
          sprite: spriteKey ? await providers.storage.get(spriteKey) : null,
          text: out.thumbnail.text,
          side: out.thumbnail.side,
        },
        channelConfig.profile.thumbnail,
      );
      const assetId = randomUUID();
      const storageKey = buildAssetKey({ projectId, kind: 'IMAGE', assetId, ext: 'png' });
      await providers.storage.put(storageKey, png, { contentType: 'image/png', metadata: { role: 'thumbnail', render: render.id } });
      await db.mediaAsset.create({ data: { id: assetId, projectId, kind: 'IMAGE', storageKey, mimeType: 'image/png', sizeBytes: BigInt(png.byteLength), width: THUMB.width, height: THUMB.height, provider: 'packager', isMock: providers.storage.info.mock, metadata: { role: 'thumbnail', renderId: render.id } as Prisma.InputJsonValue } });
      thumbnailAssetId = assetId;
    } catch (err) {
      this.logger.warn({ projectId, err: err instanceof Error ? err.message : String(err) }, 'the thumbnail could not be composed');
    }
    const row = await db.videoPackage.create({
      data: {
        projectId,
        renderId: render.id,
        titles: out.titles,
        description,
        chapters: yt,
        tags: out.tags,
        thumbnailText: out.thumbnail.text,
        thumbnailAssetId,
        notes: out.notes,
        providerCallId: callId,
      },
    });
    this.logger.info({ projectId, renderId: render.id, packageId: row.id, chapters: yt.length, thumbnail: !!thumbnailAssetId }, 'video packaged');
    return toPackageView(row, thumbnailAssetId ? `/api/media/${thumbnailAssetId}` : null);
  }
}
