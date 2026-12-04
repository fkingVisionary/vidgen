import { randomUUID } from 'node:crypto';
import { HISTORY_ECONOMICS_PROFILE, type ChannelBrand, type ChannelProfile, type ChannelPublishing, type ChannelThumbnail, type PackageThumbnailView, type PayOffCheckView, type ThumbnailLayout, type VideoPackageView } from '@docengine/core';
import { libraryCaller, type CallProvider } from '@docengine/animation';
import { configScriptStyle, resolveChannelConfig } from '@docengine/channel';
import type { Database, Prisma, VideoPackage } from '@docengine/database';
import { ConflictError, NotFoundError, assertProjectOpen, silentLogger, type Logger } from '@docengine/pipeline';
import { buildAssetKey, type ProviderSet } from '@docengine/providers';
import sharp, { type OverlayOptions } from 'sharp';
import { z } from 'zod';
import { channelFramingBlock } from './framing.ts';

/**
 * The Packager (STUDIO_PLAN §2): a finished video's YouTube package — title
 * options, the description (a hook, a summary, chapters at the sections'
 * real start times, sources, music credits, the AI disclosure), tags, and a
 * thumbnail composed by code from the video's own set and cast with big,
 * outlined words (so it always looks like the video it sells). One model
 * call through the ledger; the person picks the title at Gate 2.
 *
 * From the channel's profile (Stage 2B): its identity frames the prompt; its
 * thumbnail section gives the colours, font, accent and the layouts — one
 * variant per layout it allows (at most three), the person picks one; with
 * honest titles (its publishing section), the titles follow the
 * honest-curiosity rules and a second, independent call checks every title
 * and the thumbnail's words against the approved script: what fails is
 * flagged with why and never used by default. The default profile packages
 * as before, prompt for prompt.
 */

export const PACKAGE_TASK = 'studio.package';
export const PACKAGE_PROMPT_VERSION = 'studio-package-1.0-2026-12-08';
const PACKAGE_MAX_TOKENS = 8000;
export const PACKAGE_CHECK_TASK = 'studio.package-check';
export const PACKAGE_CHECK_PROMPT_VERSION = 'studio-package-check-1.0-2026-12-10';
const PACKAGE_CHECK_MAX_TOKENS = 3000;
const THUMB = { width: 1280, height: 720 } as const;
/** A package offers at most this many thumbnails (one per layout). */
export const MAX_THUMBNAIL_VARIANTS = 3;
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

const PACKAGER_ROLE = `You are the Packager of a YouTube channel: you write what makes a finished video get clicked and watched — its title options, description, chapter names, tags and the thumbnail idea. Clicks come from curiosity and a clear promise; watch time comes from the video paying that promise off, so never promise what the video does not deliver.`;

const TITLES = `TITLES (3–5, best first)
- Specific and curious: a concrete thing (a number, a person, a place, an absurd fact) and a gap the viewer wants closed. Under 70 characters where possible; sentence case or title case, never ALL CAPS, no emoji, no clickbait lies, no "You won't believe".
- Different angles across the options (the paradox, the stakes, the person, the question).`;

/** The honest-curiosity rules (a channel whose profile asks for honest titles). */
const HONEST_TITLES = `TITLES (3–5, best first; honest curiosity: an independent check reads every title against the script, and one the video does not pay off is never used)
- Specific: a concrete thing (a number, a person, a place, a date), never a vague teaser.
- The curiosity gap is built on a verified surprising fact (from the VERIFIED FACTS given): point at it without giving the answer away; never present a claim marked MYTH, DISPUTED or UNVERIFIED as record.
- Front-loaded: the strongest words first, since a phone cuts the end. Under 70 characters where possible; sentence case or title case, never ALL CAPS, no emoji.
- No generic listicle hype ("10 insane facts", "You won't believe", "shocking", "mind-blowing").
- Never a claim, a number or a promise the narration does not pay off.
- Different angles across the options (the paradox, the stakes, the person, the question).`;

const DESCRIPTION_CHAPTERS_TAGS = `DESCRIPTION
- lead: the first two lines (shown before "more"): the hook in plain words, never "In this video".
- summary: a short paragraph on what the video tells, honest about what is legend and what is record.

CHAPTERS: a short, intriguing name (2–6 words) for each chapter given, by its sectionKey; never "Introduction" or "Conclusion".

TAGS: up to 15, the searches this video answers.`;

const THUMBNAIL = `THUMBNAIL (composed by code from the video's own set and cast: a background, one character on one side, big outlined words on the other)
- text: two to four huge words that add to the title, never repeat it (an emotion, a number, a twist: "TOTALLY BROKE", "$6 → $50", "IT WAS A SCAM").
- characterKey and poseKey: the character and the pose with the strongest reaction (a shocked, laughing or panicked pose beats neutral); setKey: the most recognisable place. Use only the keys listed.`;

const NOTES = `NOTES: up to five short notes for the owner on why these choices should be clicked.`;

/** How each layout is drawn, as the Packager is told. */
export const LAYOUT_WORDS: Record<ThumbnailLayout, string> = {
  'character-side': 'character-side: one character big on one side, the words on the other',
  'subject-dominant': "subject-dominant: the story's focal subject fills the frame, the words in big type across it",
  'mascot-reaction': "mascot-reaction: the channel's presenter on one side reacting, the words stacked one per line, the story's subject on the other side",
};

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** How many words the thumbnail may have, in words ("one or two", "two or three", "two to four"…). */
const wordsAllowed = (n: number) => (n === 1 ? 'one' : n === 2 ? 'one or two' : n === 3 ? 'two or three' : `two to ${NUMBER_WORDS[n] ?? n}`);

/** The thumbnail section: the default composition's words, or the channel's layouts and word count. */
function thumbnailSection(t: Pick<ChannelThumbnail, 'layouts' | 'maxWords' | 'mascot'>, honest: boolean): string {
  if (!honest && t.maxWords === 4 && t.layouts.length === 1 && t.layouts[0] === 'character-side') return THUMBNAIL;
  return [
    `THUMBNAIL (composed by code from the video's own set and cast in each of the channel's layouts, with the same words on every one; the person picks one)`,
    `- Layouts: ${thumbnailLayoutsFor(t).map((l) => LAYOUT_WORDS[l]).join('; ')}.`,
    `- text: ${wordsAllowed(t.maxWords)} huge words that add to the title, never repeat it (an emotion, a number, a twist: "TOTALLY BROKE", "$6 → $50", "IT WAS A SCAM")${honest ? '; true of the video, since they are checked against it too' : ''}.`,
    `- characterKey and poseKey: the story's subject in every layout, in the pose with the strongest reaction (a shocked, laughing or panicked pose beats neutral); setKey: the most recognisable place. Use only the keys listed.`,
  ].join('\n');
}

/**
 * The Packager's instructions: framed by the channel's identity, the titles by the honest-curiosity rules when its
 * profile asks for them, the thumbnail by its layouts. The default profile's are word for word those before profiles.
 */
export function packageSystemPrompt(profile: Pick<ChannelProfile, 'identity' | 'editorial' | 'thumbnail' | 'publishing'> = HISTORY_ECONOMICS_PROFILE): string {
  const honest = profile.publishing.honestTitles === true;
  return [PACKAGER_ROLE, channelFramingBlock(profile) || null, honest ? HONEST_TITLES : TITLES, DESCRIPTION_CHAPTERS_TAGS, thumbnailSection(profile.thumbnail, honest), NOTES].filter((x): x is string => x !== null).join('\n\n');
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
  /** The approved script's claims with their verdicts (given only for honest titles: the facts a title may build on). */
  facts?: ScriptClaim[];
}

/** A claim the approved script makes, with the research verdict on it. */
export interface ScriptClaim {
  statement: string;
  verdict: string;
}

const factLines = (facts: readonly ScriptClaim[]) => facts.map((f) => `- [${f.verdict}] ${f.statement.slice(0, 400)}`).join('\n');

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
    a.facts?.length ? `VERIFIED FACTS (the approved script's claims, with the research verdict on each):\n${factLines(a.facts.slice(0, 60))}` : null,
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

// ── The pays-off check ───────────────────────────────────────────────────────

/** A string cut to `max` UTF-16 units (never between the halves of a surrogate pair). */
const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, /[\uD800-\uDBFF]/.test(s[max - 1]!) ? max - 1 : max));
/**
 * Text trimmed and cut to its limit before it is validated: structured outputs do not hold the model to a length,
 * and one long reason must not fail the whole paid check. The schema the model is given is unchanged.
 */
const clampedText = (max: number) => z.preprocess((v) => (typeof v === 'string' ? cut(v.trim(), max).trim() : v), z.string().min(1).max(max));
const PAY_OFF_MAX_ITEMS = 12;

/** Each item checked, by its ref: T1… for the titles in order, TH for the thumbnail's words. */
export const PayOffOutput = z
  .object({
    items: z.preprocess(
      (v) => (Array.isArray(v) ? v.slice(0, PAY_OFF_MAX_ITEMS) : v),
      z
        .array(
          z
            .object({
              ref: clampedText(8),
              paysOff: z.boolean(),
              /** One sentence; for a failure, exactly what the video does not pay off. */
              reason: clampedText(400),
            })
            .strict(),
        )
        .max(PAY_OFF_MAX_ITEMS),
    ),
  })
  .strict();
export type PayOffOutput = z.infer<typeof PayOffOutput>;

export const titleRef = (i: number) => `T${i + 1}`;
export const THUMBNAIL_REF = 'TH';

/** The checker's instructions: a sceptical viewer with no stake in the packaging (a separate call from the Packager's). */
export function payOffSystemPrompt(): string {
  return `You check a YouTube video's packaging against the video itself, as a sceptical viewer who clicked it would. You did not write the titles or the thumbnail's words and have no stake in them.

For each item (a title option, or the thumbnail's words), decide whether the video pays it off:
- paysOff is true only if the narration delivers everything the item states or implies: every fact, number, name and claim in it is told in the narration and supported by the verified claims (a claim marked MYTH, DISPUTED or UNVERIFIED cannot be stated as fact), and the curiosity it opens is answered by the video.
- paysOff is false for a promise the video never keeps, a number or a fact the narration does not contain, an exaggeration of what the record shows, a legend sold as record, or a question the video leaves unanswered.
- reason: one sentence; for a failure, say exactly what is not paid off.

Answer every item once, by its ref.`;
}

export interface PayOffPromptInput {
  titles: readonly string[];
  thumbnailText: string;
  narration: string;
  claims: readonly ScriptClaim[];
}

export function payOffPrompt(a: PayOffPromptInput): string {
  return [
    `ITEMS (ref, what it is, its words):\n${a.titles.map((t, i) => `- ${titleRef(i)} (title): "${t}"`).join('\n')}\n- ${THUMBNAIL_REF} (thumbnail words): "${a.thumbnailText}"`,
    `VERIFIED CLAIMS (the approved script's, with the research verdict on each):\n${factLines(a.claims.slice(0, 80)) || '- none'}`,
    `NARRATION:\n${a.narration.slice(0, 16_000) || '(none)'}`,
  ].join('\n\n');
}

const NO_VERDICT = 'The check gave no verdict on it, so it is not used by default';

/**
 * The check's answer as stored: one verdict per title (in order) and one for the thumbnail's words; an item it skipped
 * fails, and an item it answered more than once fails if any answer does (the cautious verdict stands).
 */
export function payOffCheckOf(titles: readonly string[], thumbnailText: string, out: PayOffOutput, providerCallId: string | null = null): PayOffCheckView {
  const by = new Map<string, PayOffOutput['items'][number]>();
  for (const i of out.items) {
    const ref = i.ref.trim().toUpperCase();
    const seen = by.get(ref);
    if (!seen || (seen.paysOff && !i.paysOff)) by.set(ref, i);
  }
  const item = (kind: 'title' | 'thumbnail', text: string, ref: string) => {
    const v = by.get(ref);
    return v ? { kind, text, paysOff: v.paysOff, reason: v.reason } : { kind, text, paysOff: false, reason: NO_VERDICT };
  };
  return { status: 'RAN', items: [...titles.map((t, i) => item('title', t, titleRef(i))), item('thumbnail', thumbnailText, THUMBNAIL_REF)], error: null, providerCallId };
}

/** The title used when the person chooses none: the first; with a check, the first that pays off (none when it could not run). */
export function defaultTitleOf(titles: readonly string[], check: PayOffCheckView | null): string | null {
  if (!check) return titles[0] ?? null;
  if (check.status !== 'RAN') return null;
  const titleItems = check.items.filter((i) => i.kind === 'title');
  return titles.find((t, n) => (titleItems[n]?.text === t ? titleItems[n]!.paysOff : titleItems.some((i) => i.text === t && i.paysOff))) ?? null;
}

/** The thumbnail used when the person chooses none: the first variant whose words were not flagged (none when the check could not run). */
export function defaultVariantOf<V extends { paysOff: boolean | null }>(variants: readonly V[], check: PayOffCheckView | null): V | null {
  if (check && check.status !== 'RAN') return null;
  return variants.find((v) => v.paysOff !== false) ?? null;
}

// ── Thumbnails ───────────────────────────────────────────────────────────────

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

/** The words stacked one per line (more words than lines: as evenly as they go). */
export function stackedLines(text: string, maxLines = 4): string[] {
  const words = text.toUpperCase().split(/\s+/).filter(Boolean);
  if (words.length <= maxLines) return words;
  const per = Math.ceil(words.length / maxLines);
  return Array.from({ length: Math.ceil(words.length / per) }, (_, i) => words.slice(i * per, (i + 1) * per).join(' '));
}

/** The layouts a package draws, in order (a preferred mascot first), at most three. */
export function thumbnailLayoutsFor(t: Pick<ChannelThumbnail, 'layouts' | 'mascot'>): ThumbnailLayout[] {
  const layouts = [...t.layouts];
  if (t.mascot === 'preferred' && layouts.includes('mascot-reaction')) layouts.sort((a, b) => Number(b === 'mascot-reaction') - Number(a === 'mascot-reaction'));
  return layouts.slice(0, MAX_THUMBNAIL_VARIANTS);
}

/** The brand roles a mascot image is found under, in order of preference. */
export const MASCOT_ROLES = ['mascot-reaction', 'mascot', 'mascot-master', 'presenter'] as const;
/** The pictures a thumbnail can draw a mascot from. */
const MASCOT_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

/** The channel's mascot image among its brand assets (a stored one), or why there is none. */
export function mascotAsset(brand: Pick<ChannelBrand, 'assets'>): { assetId: string; key: string } | { reason: string } {
  const candidates = MASCOT_ROLES.flatMap((r) => brand.assets.filter((a) => a.role === r));
  const stored = candidates.find((a) => a.assetId);
  if (stored?.assetId) return { assetId: stored.assetId, key: stored.key };
  if (candidates[0]) return { reason: `The mascot's brand asset "${candidates[0].key}" has no stored image yet` };
  return { reason: `No mascot image among the channel's brand assets (a stored image of role ${MASCOT_ROLES.join(', ')})` };
}

type ThumbStyle = Pick<ChannelThumbnail, 'background' | 'textFill' | 'textStroke' | 'fontFamily'> & Partial<Pick<ChannelThumbnail, 'accent'>>;

/** What a thumbnail is drawn from: the set, the story's character (its sprite), the mascot's image, the words. */
export interface ThumbnailInput {
  set: Uint8Array | null;
  sprite: Uint8Array | null;
  /** The channel's mascot image (the mascot-reaction layout only). */
  mascot?: Uint8Array | null;
  text: string;
  /** Where the story's character stands. */
  side: 'left' | 'right';
}

/** The set, dimmed a little and richer so the figures and the words pop off it; the background colour without one. */
async function thumbBase(set: Uint8Array | null, style: ThumbStyle) {
  const { width: W, height: H } = THUMB;
  return set ? sharp(await sharp(set).resize(W, H, { fit: 'cover' }).modulate({ brightness: 0.78, saturation: 1.15 }).png().toBuffer()) : sharp({ create: { width: W, height: H, channels: 3, background: style.background } });
}

/** The words as outlined SVG text, centred in a box, as big as fit; the last line in the accent colour when the channel has one. */
function wordsSvg(lines: readonly string[], box: { x0: number; x1: number; y0: number; y1: number }, style: ThumbStyle, maxSize: number): string {
  const longest = Math.max(...lines.map((l) => [...l].length), 1);
  const size = Math.max(40, Math.min(maxSize, Math.floor((box.x1 - box.x0 - 20) / (longest * 0.84)), Math.floor((box.y1 - box.y0) / (lines.length * 1.05))));
  const cx = Math.round((box.x0 + box.x1) / 2);
  const top = (box.y0 + box.y1) / 2 - (lines.length * size * 1.05) / 2 + size * 0.85;
  return lines
    .map((l, i) => {
      const fill = style.accent && lines.length > 1 && i === lines.length - 1 ? style.accent : style.textFill;
      return `<text x="${cx}" y="${Math.round(top + i * size * 1.05)}" text-anchor="middle" font-family="${xml(style.fontFamily)}" font-weight="900" font-size="${size}" fill="${fill}" stroke="${style.textStroke}" stroke-width="${Math.round(size / 9)}" paint-order="stroke" stroke-linejoin="round">${xml(l)}</text>`;
    })
    .join('');
}

/** A figure (a sprite, the mascot) trimmed and fitted inside a box. */
async function fitted(png: Uint8Array, maxW: number, maxH: number): Promise<{ buf: Buffer; width: number; height: number }> {
  const buf = await sharp(png, { density: 200 }).trim().resize({ width: maxW, height: maxH, fit: 'inside' }).png().toBuffer();
  const m = await sharp(buf).metadata();
  return { buf, width: m.width ?? maxW, height: m.height ?? maxH };
}

/** The figure placed at (left, top), whatever falls below the frame cut off. */
async function placed(f: { buf: Buffer; width: number; height: number }, left: number, top: number): Promise<OverlayOptions> {
  const x = Math.max(0, Math.min(left, THUMB.width - f.width));
  const y = Math.max(0, top);
  const visible = Math.min(f.height, THUMB.height - y);
  const input = visible < f.height ? await sharp(f.buf).extract({ left: 0, top: 0, width: f.width, height: visible }).png().toBuffer() : f.buf;
  return { input, left: x, top: y };
}

const svgLayer = (body: string): OverlayOptions => ({ input: Buffer.from(`<svg width="${THUMB.width}" height="${THUMB.height}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`), left: 0, top: 0 });

/**
 * The thumbnail: the set (cover), the character big on one side, the words huge and outlined on the other, in the
 * channel's thumbnail colours and font (its profile's). The character-side layout.
 */
export async function composeThumbnail(a: ThumbnailInput, style: ThumbStyle = HISTORY_ECONOMICS_PROFILE.thumbnail): Promise<Uint8Array> {
  const { width: W, height: H } = THUMB;
  // The set a little dimmed and richer, so the character and the words pop off it.
  const base = await thumbBase(a.set, style);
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
  const fill = (i: number) => (style.accent && lines.length > 1 && i === lines.length - 1 ? style.accent : style.textFill);
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">${lines
    .map((l, i) => `<text x="${cx}" y="${Math.round(top + i * size * 1.05)}" text-anchor="middle" font-family="${xml(style.fontFamily)}" font-weight="900" font-size="${size}" fill="${fill(i)}" stroke="${style.textStroke}" stroke-width="${Math.round(size / 9)}" paint-order="stroke" stroke-linejoin="round">${xml(l)}</text>`)
    .join('')}</svg>`;
  layers.push({ input: Buffer.from(svg), left: 0, top: 0 });
  return new Uint8Array(await base.composite(layers).png().toBuffer());
}

/** subject-dominant: the story's focal subject fills most of the frame, the words in big type across its lower part. */
export async function composeSubjectDominant(a: ThumbnailInput, style: ThumbStyle = HISTORY_ECONOMICS_PROFILE.thumbnail): Promise<Uint8Array> {
  const { width: W, height: H } = THUMB;
  const base = await thumbBase(a.set, style);
  const layers: OverlayOptions[] = [];
  const lines = thumbLines(a.text);
  if (a.sprite) {
    // The subject at about 2.2× the frame height (its head and shoulders fill the frame), up to 70% of the width.
    const f = await fitted(a.sprite, Math.round(W * 0.7), Math.round(H * 2.2));
    const left = a.side === 'left' ? Math.round(W * 0.08) : W - f.width - Math.round(W * 0.08);
    layers.push(await placed(f, left, Math.round(H * 0.02)));
    // A shade under the words so they read over the subject.
    const shadeTop = Math.round(H * 0.45);
    const shade = `<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.6"/></linearGradient></defs><rect x="0" y="${shadeTop}" width="${W}" height="${H - shadeTop}" fill="url(#shade)"/>`;
    layers.push(svgLayer(shade + wordsSvg(lines, { x0: 30, x1: W - 30, y0: Math.round(H * 0.56), y1: H - 24 }, style, 230)));
  } else {
    layers.push(svgLayer(wordsSvg(lines, { x0: 40, x1: W - 40, y0: 40, y1: H - 40 }, style, 260)));
  }
  return new Uint8Array(await base.composite(layers).png().toBuffer());
}

/**
 * mascot-reaction: the channel's mascot on one side reacting, the words stacked one per line next to it, the story's
 * subject on the other side (where the Packager put the character).
 */
export async function composeMascotReaction(a: ThumbnailInput, style: ThumbStyle = HISTORY_ECONOMICS_PROFILE.thumbnail): Promise<Uint8Array> {
  if (!a.mascot) throw new Error('the mascot-reaction layout needs the mascot image');
  const { width: W, height: H } = THUMB;
  const base = await thumbBase(a.set, style);
  const layers: OverlayOptions[] = [];
  const mascotLeft = a.side === 'right';
  // The subject first (the words may overlap its inner edge), then the mascot standing on the bottom edge.
  let x0 = 40;
  let x1 = W - 40;
  if (a.sprite) {
    const s = await fitted(a.sprite, Math.round(W * 0.36), Math.round(H * 1.3));
    const left = mascotLeft ? W - s.width - 12 : 12;
    layers.push(await placed(s, left, Math.round(H * 0.05)));
    if (mascotLeft) x1 = left + Math.round(s.width * 0.35);
    else x0 = left + Math.round(s.width * 0.65);
  }
  const m = await fitted(a.mascot, Math.round(W * 0.32), Math.round(H * 0.94));
  const mLeft = mascotLeft ? 16 : W - m.width - 16;
  layers.push(await placed(m, mLeft, H - m.height));
  if (mascotLeft) x0 = Math.max(x0, mLeft + m.width + 16);
  else x1 = Math.min(x1, mLeft - 16);
  layers.push(svgLayer(wordsSvg(stackedLines(a.text), { x0, x1, y0: Math.round(H * 0.06), y1: Math.round(H * 0.94) }, style, 200)));
  return new Uint8Array(await base.composite(layers).png().toBuffer());
}

/** A thumbnail in one of the layouts (1280×720 PNG). */
export function composeThumbnailLayout(layout: ThumbnailLayout, a: ThumbnailInput, style: ThumbStyle = HISTORY_ECONOMICS_PROFILE.thumbnail): Promise<Uint8Array> {
  if (layout === 'subject-dominant') return composeSubjectDominant(a, style);
  if (layout === 'mascot-reaction') return composeMascotReaction(a, style);
  return composeThumbnail(a, style);
}

export interface PackagerDeps {
  db: Database;
  providers: Pick<ProviderSet, 'ai' | 'storage'>;
  model?: string;
  logger?: Logger;
}

const iso = (d: Date) => d.toISOString();
const mediaUrl = (assetId: string) => `/api/media/${assetId}`;

/** A thumbnail variant as stored on the package. */
interface StoredVariant {
  layout: string;
  assetId: string;
  text: string;
  paysOff: boolean | null;
  reason: string | null;
}

function variantsOf(v: unknown): StoredVariant[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x: unknown) => {
    const o = (x ?? {}) as Record<string, unknown>;
    if (typeof o.layout !== 'string' || typeof o.assetId !== 'string') return [];
    return [{ layout: o.layout, assetId: o.assetId, text: typeof o.text === 'string' ? o.text : '', paysOff: typeof o.paysOff === 'boolean' ? o.paysOff : null, reason: typeof o.reason === 'string' ? o.reason : null }];
  });
}

const UNREADABLE_CHECK = "The pays-off check stored with this package cannot be read, so nothing is used by default: choose a title and a thumbnail, or package again";

/**
 * The package's stored pays-off check: none (null) only when none was stored; one stored that cannot be read counts as
 * a check that could not run (FAILED), never as no check, so an unchecked title is never used by default.
 */
export function checkOf(v: unknown): PayOffCheckView | null {
  if (v === null || v === undefined) return null;
  const o = (typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const providerCallId = typeof o.providerCallId === 'string' ? o.providerCallId : null;
  if ((o.status !== 'RAN' && o.status !== 'FAILED') || (o.status === 'RAN' && !Array.isArray(o.items))) return { status: 'FAILED', items: [], error: UNREADABLE_CHECK, providerCallId };
  const items = (Array.isArray(o.items) ? o.items : []).flatMap((x: unknown): PayOffCheckView['items'] => {
    const i = (x ?? {}) as Record<string, unknown>;
    const kind = i.kind === 'title' || i.kind === 'thumbnail' ? i.kind : null;
    return kind && typeof i.text === 'string' && typeof i.paysOff === 'boolean' ? [{ kind, text: i.text, paysOff: i.paysOff, reason: typeof i.reason === 'string' ? i.reason : '' }] : [];
  });
  return { status: o.status, items, error: typeof o.error === 'string' ? o.error : null, providerCallId };
}

export function toPackageView(row: VideoPackage, thumbnailUrl: string | null = row.thumbnailAssetId ? mediaUrl(row.thumbnailAssetId) : null): VideoPackageView {
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  const titles = arr(row.titles).filter((x): x is string => typeof x === 'string');
  const payOffCheck = checkOf(row.payOffCheck);
  return {
    id: row.id,
    projectId: row.projectId,
    renderId: row.renderId,
    status: row.status,
    titles,
    chosenTitle: row.chosenTitle,
    description: row.description,
    chapters: arr(row.chapters) as { startMs: number; title: string }[],
    tags: arr(row.tags).filter((x): x is string => typeof x === 'string'),
    thumbnailText: row.thumbnailText,
    thumbnailUrl,
    notes: arr(row.notes).filter((x): x is string => typeof x === 'string'),
    createdAt: iso(row.createdAt),
    thumbnails: variantsOf(row.thumbnails).map((v): PackageThumbnailView => ({ layout: v.layout, url: mediaUrl(v.assetId), text: v.text, paysOff: v.paysOff, reason: v.reason })),
    chosenThumbnail: row.chosenThumbnail,
    skippedLayouts: arr(row.skippedLayouts).flatMap((x: unknown) => {
      const o = (x ?? {}) as Record<string, unknown>;
      return typeof o.layout === 'string' && typeof o.reason === 'string' ? [{ layout: o.layout, reason: o.reason }] : [];
    }),
    payOffCheck,
    defaultTitle: defaultTitleOf(titles, payOffCheck),
  };
}

interface ReportShape {
  durationMs?: number;
  chapters?: { sectionKey: string; startMs: number; firstWords: string }[];
  castPlan?: { characters?: { key: string; name: string; basis: string }[] };
  music?: { attributions?: string[] };
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

export class Packager {
  private readonly logger: Logger;

  constructor(private readonly deps: PackagerDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  /** The newest package of a project's newest finished render (null: none yet). */
  async latest(projectId: string): Promise<VideoPackageView | null> {
    const row = await this.deps.db.videoPackage.findFirst({ where: { projectId }, orderBy: { createdAt: 'desc' } });
    return row ? toPackageView(row) : null;
  }

  async forRender(renderId: string): Promise<VideoPackageView | null> {
    const row = await this.deps.db.videoPackage.findFirst({ where: { renderId }, orderBy: { createdAt: 'desc' } });
    return row ? toPackageView(row) : null;
  }

  async chooseTitle(packageId: string, title: string): Promise<VideoPackageView> {
    const row = await this.deps.db.videoPackage.update({ where: { id: packageId }, data: { chosenTitle: title } }).catch(() => null);
    if (!row) throw new NotFoundError('Video package', packageId);
    return toPackageView(row);
  }

  /** The person picks one of the package's thumbnails (by its layout); a flagged one too, since it is their decision. */
  async chooseThumbnail(packageId: string, layout: string): Promise<VideoPackageView> {
    const { db } = this.deps;
    const row = await db.videoPackage.findUnique({ where: { id: packageId } });
    if (!row) throw new NotFoundError('Video package', packageId);
    const variants = variantsOf(row.thumbnails);
    const v = variants.find((x) => x.layout === layout);
    if (!v) throw new ConflictError(`The package has no "${layout}" thumbnail (${variants.length ? `its thumbnails: ${variants.map((x) => x.layout).join(', ')}` : 'it has none'})`);
    return toPackageView(await db.videoPackage.update({ where: { id: packageId }, data: { chosenThumbnail: v.layout, thumbnailAssetId: v.assetId, thumbnailText: v.text } }));
  }

  /** The approved script's claims, each once, in the dossier's order. */
  private async scriptClaims(scriptId: string): Promise<ScriptClaim[]> {
    const rows = await this.deps.db.scriptBlockClaim.findMany({ where: { block: { scriptId } }, select: { claim: { select: { id: true, statement: true, verdict: true, sortOrder: true } } } });
    const unique = new Map(rows.map((r) => [r.claim.id, r.claim]));
    return [...unique.values()].sort((a, b) => a.sortOrder - b.sortOrder).map((c) => ({ statement: c.statement, verdict: c.verdict }));
  }

  /** The mascot's image from the channel's brand assets (a picture in the channel's own library), or why there is none. */
  private async mascotImage(profile: Pick<ChannelProfile, 'brand'>, channelId: string | null): Promise<{ bytes: Uint8Array } | { reason: string }> {
    const found = mascotAsset(profile.brand);
    if ('reason' in found) return found;
    const asset = await this.deps.db.mediaAsset.findUnique({ where: { id: found.assetId }, select: { storageKey: true, channelId: true, mimeType: true } });
    if (!asset) return { reason: `The mascot's brand asset "${found.key}" names an image that is not stored` };
    if (!channelId || asset.channelId !== channelId) return { reason: `The mascot's brand asset "${found.key}" names an asset that is not in the channel's library` };
    if (!MASCOT_MIME.includes(asset.mimeType)) return { reason: `The mascot's brand asset "${found.key}" is not a picture the thumbnail can use (${asset.mimeType})` };
    try {
      return { bytes: await this.deps.providers.storage.get(asset.storageKey) };
    } catch (err) {
      return { reason: `The mascot's image could not be read (${errText(err)})` };
    }
  }

  /** The independent pays-off check (its own call and instructions): every title and the thumbnail's words against the script. */
  private async payOff(call: CallProvider, renderId: string, input: PayOffPromptInput): Promise<PayOffCheckView> {
    const { providers } = this.deps;
    let callId: string | null = null;
    try {
      const r = await call(
        'ai',
        'generateObject',
        () =>
          providers.ai.generateObject({
            task: PACKAGE_CHECK_TASK,
            schema: PayOffOutput,
            schemaName: 'PayOffCheck',
            system: payOffSystemPrompt(),
            messages: [{ role: 'user', content: payOffPrompt(input) }],
            effort: 'medium',
            maxTokens: PACKAGE_CHECK_MAX_TOKENS,
            ...(this.deps.model ? { model: this.deps.model } : {}),
          }),
        { request: { task: PACKAGE_CHECK_TASK, renderId, promptVersion: PACKAGE_CHECK_PROMPT_VERSION }, summarize: (x) => ({ items: x.object.items.length, failing: x.object.items.filter((i) => !i.paysOff).length }), onRecorded: (id) => (callId = id) },
      );
      return payOffCheckOf(input.titles, input.thumbnailText, r.object, callId);
    } catch (err) {
      this.logger.warn({ renderId, err: errText(err) }, 'the pays-off check could not run');
      return { status: 'FAILED', items: [], error: `The pays-off check could not run (${errText(err)}): nothing is used by default`, providerCallId: callId };
    }
  }

  /** Packages the project's newest finished render (one model call, the thumbnails composed by code; with honest titles, a second call checks them). */
  async package(projectId: string): Promise<VideoPackageView> {
    const { db, providers } = this.deps;
    await assertProjectOpen(db, projectId, 'PACKAGE'); // a paid call: not an archived film, nor one of a paused or archived channel
    const project = await db.project.findUnique({ where: { id: projectId }, include: { channel: true, idea: true } });
    if (!project) throw new NotFoundError('Project', projectId);
    const render = await db.animationRender.findFirst({ where: { projectId, status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' } });
    if (!render) throw new ConflictError('The project has no finished render to package');
    const report = (render.report ?? {}) as ReportShape;
    // The guide version the project is made with (its pinned version), as every stage reads it.
    const channelConfig = await resolveChannelConfig(db, projectId);
    const profile = channelConfig.profile;
    const honest = profile.publishing.honestTitles === true;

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
    // Honest titles build on (and are checked against) the script's verified claims.
    const claims = honest && script ? await this.scriptClaims(script.id) : [];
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
      ...(honest ? { facts: claims } : {}),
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
          system: packageSystemPrompt(profile),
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
    const description = composeDescription({ lead: out.lead, summary: out.summary, chapters: yt, sources, music: report.music?.attributions ?? [], fiction }, profile.publishing);

    // Honest titles: an independent call checks every title and the thumbnail's words against the script.
    const check = honest ? await this.payOff(call, render.id, { titles: out.titles, thumbnailText: out.thumbnail.text, narration, claims }) : null;
    const thumbVerdict = check?.items.find((i) => i.kind === 'thumbnail') ?? null;

    // The thumbnails: the chosen set and character pose (else the first of each), composed by code in each layout.
    const set = sets.find((s) => s.key === out.thumbnail.setKey) ?? sets[0] ?? null;
    const character = characters.find((c) => c.key === out.thumbnail.characterKey) ?? characters[0] ?? null;
    const pose = character?.poses.find((p) => p.poseKey === out.thumbnail.poseKey) ?? null;
    const spriteAssetId = pose?.spriteAssetId ?? character?.baseAssetId ?? null;
    const spriteKey = spriteAssetId ? (await db.mediaAsset.findUnique({ where: { id: spriteAssetId }, select: { storageKey: true } }))?.storageKey : null;
    const layouts = thumbnailLayoutsFor(profile.thumbnail);
    const mascot = layouts.includes('mascot-reaction') ? await this.mascotImage(profile, project.channelId) : null;
    const variants: StoredVariant[] = [];
    const skipped: { layout: string; reason: string }[] = [];
    let pictures: { set: Uint8Array | null; sprite: Uint8Array | null } | null = null;
    for (const layout of layouts) {
      if (layout === 'mascot-reaction' && mascot && 'reason' in mascot) {
        skipped.push({ layout, reason: mascot.reason });
        continue;
      }
      try {
        pictures ??= { set: set ? await providers.storage.get(set.imageAsset.storageKey) : null, sprite: spriteKey ? await providers.storage.get(spriteKey) : null };
        const png = await composeThumbnailLayout(layout, { ...pictures, mascot: mascot && 'bytes' in mascot ? mascot.bytes : null, text: out.thumbnail.text, side: out.thumbnail.side }, profile.thumbnail);
        const assetId = randomUUID();
        const storageKey = buildAssetKey({ projectId, kind: 'IMAGE', assetId, ext: 'png' });
        await providers.storage.put(storageKey, png, { contentType: 'image/png', metadata: { role: 'thumbnail', render: render.id, layout } });
        await db.mediaAsset.create({ data: { id: assetId, projectId, kind: 'IMAGE', storageKey, mimeType: 'image/png', sizeBytes: BigInt(png.byteLength), width: THUMB.width, height: THUMB.height, provider: 'packager', isMock: providers.storage.info.mock, metadata: { role: 'thumbnail', renderId: render.id, layout } as Prisma.InputJsonValue } });
        variants.push({ layout, assetId, text: out.thumbnail.text, paysOff: thumbVerdict?.paysOff ?? null, reason: thumbVerdict?.reason ?? null });
      } catch (err) {
        skipped.push({ layout, reason: `It could not be composed (${errText(err)})` });
        this.logger.warn({ projectId, layout, err: errText(err) }, 'the thumbnail could not be composed');
      }
    }
    // The thumbnail used unless the person picks another: the first whose words were not flagged.
    const used = defaultVariantOf(variants, check);
    const row = await db.videoPackage.create({
      data: {
        projectId,
        renderId: render.id,
        titles: out.titles,
        description,
        chapters: yt,
        tags: out.tags,
        thumbnailText: out.thumbnail.text,
        thumbnailAssetId: used?.assetId ?? null,
        thumbnails: variants as unknown as Prisma.InputJsonValue,
        skippedLayouts: skipped,
        ...(check ? { payOffCheck: check as unknown as Prisma.InputJsonValue } : {}),
        notes: out.notes,
        providerCallId: callId,
      },
    });
    this.logger.info({ projectId, renderId: render.id, packageId: row.id, chapters: yt.length, thumbnail: !!used, thumbnails: variants.length, skipped: skipped.length, payOff: check?.status ?? null }, 'video packaged');
    return toPackageView(row);
  }
}
