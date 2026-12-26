import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EpisodeChapter,
  EpisodeScriptMeta,
  HISTORY_ECONOMICS_PROFILE,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_POSE_FILES,
  COSTUME_KEY,
  SOURCE_TIER,
  THUMBNAIL_LAYOUTS,
  THUMBNAIL_LAYOUT_WORDS,
  type ChannelBrand,
  type ChannelProfile,
  type ChannelPublishing,
  type ChannelThumbnail,
  type OpeningStyle,
  type PackageThumbnailView,
  type PayOffCheckView,
  type PresenterHeadExpression,
  type PresenterPoseFile,
  type SourceType,
  type ThumbnailLayout,
  type VideoPackageView,
} from '@docengine/core';
import { libraryCaller, type CallProvider } from '@docengine/animation';
import { brandRole, channelBrandAssets, configScriptStyle, costumeLibrary, resolveChannelConfig } from '@docengine/channel';
import type { Database, Prisma, VideoPackage } from '@docengine/database';
import { ConflictError, NotFoundError, assertProjectOpen, captureFact, silentLogger, type Logger } from '@docengine/pipeline';
import { buildAssetKey, fileStorage, isOutputCutOff, type ProviderSet, type ReasoningEffort } from '@docengine/providers';
import sharp, { type OverlayOptions } from 'sharp';
import { z } from 'zod';
import { channelFramingBlock } from './framing.ts';
import { composeBannerScene, composeBigReaction, type SceneThumbnail } from './thumbnails/compose.ts';
import { EPISODE_COSTUME_CAP_USD } from './thumbnails/costume-maker.ts';
import { HAND_MADE_OFFERS, costumeDesigners, costumeForThumbnail, costumeOffers, type CostumeChoice, type CostumeOffer, type CostumeRecord } from './thumbnails/costume-service.ts';
import { POSE_FOR_EXPRESSION, POSE_PROPS, REACTION_EXPRESSIONS } from './thumbnails/figure.ts';
import { STICKER_HALO, haloed, meanLuma, opaqueBox, rasterisedVector } from './thumbnails/halo.ts';
import { readBrandSvg } from './thumbnails/brand-art.ts';
import { fitThumbnail } from './thumbnails/fit.ts';
import { SCENE_PAINT_CAP_USD, paintScene, type PaintedScene } from './thumbnails/scene.ts';
import { YT_DESCRIPTION_MAX_BYTES, ytCutBytes, ytLine, ytTags, ytText, ytTitle } from './youtube.ts';

export { STICKER_HALO, meanLuma } from './thumbnails/halo.ts';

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
  'banner-scene': "banner-scene: the channel's presenter big on the left third over a painted scene, the words on a yellow torn-paper banner, the key word biggest",
  'big-reaction': "big-reaction: the channel's presenter's head huge, reacting, the words on a banner across the top",
};

/** The layouts drawn only for an anthology episode (THUMB-1): they need the episode's painted scene and words per layout. */
export const EPISODE_ONLY_LAYOUTS: readonly ThumbnailLayout[] = ['banner-scene', 'big-reaction'];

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

/** The most of a source's title a description line carries. */
export const SOURCE_TITLE_MAX = 160;

/**
 * One source as a line of the description: its title, then its address. The title is a web page's own words and the
 * description is published: it is one line (no page can start a line of its own in the description) and it is cut, so
 * a page with a paragraph for a title cannot take the room the summary, the chapters and the credits need.
 */
export function sourceLine(source: { title: string; url: string | null }): string {
  const line = ytLine(source.title);
  const title = line.length > SOURCE_TITLE_MAX ? `${[...line].slice(0, SOURCE_TITLE_MAX - 1).join('').trimEnd()}…` : line;
  const url = source.url?.replace(/\s+/g, '') ?? '';
  return url ? `${title}: ${url}` : title;
}

/** What the choice of a description's sources reads of a page (KI-989). */
export interface CitedSource {
  sourceType: SourceType;
  reliability: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  citations: readonly { stance: string; quoteVerified: boolean; claim: { verdict: string } }[];
}
/** What a page is read from the database with, for descriptionSources. */
const CITED_SOURCE = {
  title: true,
  url: true,
  sourceType: true,
  reliability: true,
  citations: { select: { stance: true, quoteVerified: true, claim: { select: { verdict: true } } } },
} satisfies Prisma.SourceSelect;
/** The verdicts of a claim that a page can be named for: a myth's page repeats it, and an unverified claim is not told. */
const NAMED_FOR_VERDICTS: readonly string[] = ['ESTABLISHED', 'PROBABLE', 'DISPUTED'];
const RELIABILITY_ORDER = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;

/**
 * The pages a description names, at most `n` of `rows` (which come in the order the research took them up). They are
 * public links under the channel's name, and the first ones cited were taken as they came: a page cited only because it
 * repeats a myth could be among them (KI-989).
 *
 * Named are the pages with a checked quote that supports a claim the research stands by: the stronger kinds of source
 * first (SOURCE_TIER), then the more reliable ones, a page read as unreliable behind all others and never left out, the
 * research's own order where they are alike. Where fewer than two pages are that good, the pages that support such a
 * claim without a checked quote follow, and only if there still are fewer than two, any other page up to two.
 */
export function descriptionSources<T extends CitedSource>(rows: readonly T[], n: number): T[] {
  const supports = (s: T, checked: boolean) => s.citations.some((c) => c.stance === 'SUPPORTS' && NAMED_FOR_VERDICTS.includes(c.claim.verdict) && (!checked || c.quoteVerified));
  const reliability = (s: T) => RELIABILITY_ORDER[s.reliability ?? 'MEDIUM'];
  const low = (s: T) => (s.reliability === 'LOW' ? 1 : 0);
  // Array.sort is stable: what compares equal stays in the research's order.
  const best = (xs: readonly T[]) => [...xs].sort((a, b) => low(a) - low(b) || SOURCE_TIER[a.sourceType] - SOURCE_TIER[b.sourceType] || reliability(a) - reliability(b));
  const checked = rows.filter((s) => supports(s, true));
  if (checked.length >= 2) return best(checked).slice(0, n);
  const unchecked = rows.filter((s) => !supports(s, true) && supports(s, false));
  const named = [...best(checked), ...best(unchecked)];
  const others = best(rows.filter((s) => !supports(s, false))).slice(0, Math.max(0, 2 - named.length));
  return [...named, ...others].slice(0, n);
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

/**
 * The tail of a description, which always goes out whole: the music credits (a licence asks for them), the fiction note
 * and the channel's disclosure line. Only credits that could not fit even alone are ever dropped (last first); the
 * fiction note and the disclosure line always stay. `leftOut`: how many credits were dropped.
 */
function descriptionTail(a: { music: readonly string[]; fiction: readonly string[] }, publishing: Pick<ChannelPublishing, 'disclosureLine'>): { tail: string; leftOut: number } {
  const lines = (xs: readonly string[]) => xs.map(ytLine).filter((x) => x);
  const joined = (parts: (string | null)[]) => parts.filter((x): x is string => !!x).join('\n\n');
  const fiction = lines(a.fiction);
  const note = fiction.length ? `${fiction.join(', ')} ${fiction.length === 1 ? 'is an invented character' : 'are invented characters'}, a guide through the story; everyone else is from the record.` : null;
  const tailWith = (music: string[]) => joined([music.length ? `Music\n${music.map((m) => `- ${m}`).join('\n')}` : null, note, ytText(publishing.disclosureLine)]);
  const credits = lines(a.music);
  let music = credits;
  while (music.length && Buffer.byteLength(tailWith(music), 'utf8') > YT_DESCRIPTION_MAX_BYTES) music = music.slice(0, -1);
  return { tail: tailWith(music), leftOut: credits.length - music.length };
}

/**
 * How many music credits a description made of these leaves out, and the note that tells the owner (review: credits
 * that could not fit were dropped without a word).
 */
export const creditsLeftOut = (a: { music: readonly string[]; fiction: readonly string[] }, publishing: Pick<ChannelPublishing, 'disclosureLine'>): number => descriptionTail(a, publishing).leftOut;
const CREDITS_LEFT_OUT = 'The description had no room for every music credit';
export const creditsLeftOutNote = (n: number): string => `${CREDITS_LEFT_OUT}: the last ${n === 1 ? 'one was' : `${n} were`} left out. Check what the music’s licence asks for before you publish.`;
const CREDITS_NOT_FOUND = 'The credit of some of the music could not be looked up';
/** KI-989: tracks heard in the presenter's parts that the music library no longer has: their credit is never guessed. */
export const creditsNotFoundNote = (n: number): string => `${CREDITS_NOT_FOUND}: ${n === 1 ? 'one track is' : `${n} tracks are`} no longer in the music library. Check what the music’s licence asks for before you publish.`;
const isCreditsNote = (n: string) => n.startsWith(CREDITS_LEFT_OUT) || n.startsWith(CREDITS_NOT_FOUND);
/** The credits notes among a package's notes (null: its description names every one), for a page that shows them alone. */
export const creditsNoteOf = (notes: readonly string[]): string | null => notes.filter(isCreditsNote).join(' ') || null;
/**
 * A package's notes, with the notes of what its own description leaves out of the music credits. They come first, so a
 * list cut to a length keeps them. The same notes of an earlier package are dropped: an episode's package takes over the
 * notes of the one before it, and those were said of another description. `notFound`: tracks whose credit is not known.
 */
export function notesWithCredits(notes: readonly string[], a: { music: readonly string[]; fiction: readonly string[]; notFound?: number }, publishing: Pick<ChannelPublishing, 'disclosureLine'>): string[] {
  const leftOut = creditsLeftOut(a, publishing);
  return [...(leftOut ? [creditsLeftOutNote(leftOut)] : []), ...(a.notFound ? [creditsNotFoundNote(a.notFound)] : []), ...notes.filter((n) => !isCreditsNote(n))];
}

/**
 * The description as posted: lead, summary, chapters, sources, music credits, the fiction note and the channel's
 * disclosure line (its profile's).
 *
 * KI-930 (review): fitted the way an episode's is (composeEpisodeDescription). Every piece is cleaned as the platform
 * takes it, and the whole is fitted in UTF-8 bytes, which is what the platform's limit counts. It was cut at 5,000
 * characters from the end: with curly quotes and dashes (three bytes each) that is over the limit, and the cut took the
 * credits, the fiction note and the disclosure line first. The tail always goes out whole: the music credits (a licence
 * asks for them), the fiction note and the disclosure line. What gives way is, in order: source lines (the last first,
 * never half a line), then the summary, then the lead, then the chapters.
 *
 * Review: when the chapters do not fit before the tail at all they go, and the summary went with them, though the
 * lead and a summary shortened to the room left would fit. The summary is kept then, as long as there is room for it.
 */
export function composeDescription(
  a: { lead: string; summary: string; chapters: { startMs: number; title: string }[]; sources: string[]; music: string[]; fiction: string[] },
  publishing: Pick<ChannelPublishing, 'disclosureLine'> = HISTORY_ECONOMICS_PROFILE.publishing,
): string {
  const max = YT_DESCRIPTION_MAX_BYTES;
  const size = (s: string) => Buffer.byteLength(s, 'utf8');
  const lines = (xs: readonly string[]) => xs.map(ytLine).filter((x) => x);
  const joined = (parts: (string | null)[]) => parts.filter((x): x is string => !!x).join('\n\n');
  const lead = ytText(a.lead);
  const summary = ytText(a.summary);
  const chapters = a.chapters.length ? `Chapters\n${a.chapters.map((c) => `${clock(c.startMs)} ${ytLine(c.title)}`).join('\n')}` : null;
  const { tail } = descriptionTail(a, publishing);
  const cited = lines(a.sources);
  const sources = (n: number) => (n > 0 ? `Sources\n${cited.slice(0, n).map((s) => `- ${s}`).join('\n')}` : null);
  // Fewer sources (then none) until it fits what the packaging writes within (4,900 bytes); never a line cut in half.
  for (let n = cited.length; n >= 0; n--) {
    const text = joined([lead, summary, chapters, sources(n), tail]);
    if (size(text) <= max) return text;
  }
  // Still too long with no source: the tail is reserved first and the summary is shortened to the room that is left.
  // The two bytes are a blank line.
  const room = (...kept: (string | null)[]) => max - size(joined([...kept, tail])) - 2;
  if (room(lead, chapters) >= 0) return joined([lead, shortenedTo(summary, room(lead, chapters)), chapters, tail]);
  // Not even the lead and the chapters fit before the tail: the lead is shortened too, and after it the chapters go.
  if (room(chapters) >= 0) return joined([shortenedTo(lead, room(chapters)), chapters, tail]);
  // The chapters went: the lead whole and the summary in the room it leaves, where the lead fits.
  if (room(lead) >= 0) return joined([lead, shortenedTo(summary, room(lead)), tail]);
  return joined([shortenedTo(lead, room()), tail]);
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
  /** The image provider paints an episode's thumbnail scene (THUMB-1); without one, the thumbnails use the story's own picture. */
  providers: Pick<ProviderSet, 'ai' | 'storage'> & Partial<Pick<ProviderSet, 'image'>>;
  model?: string;
  /**
   * The models an episode's costume design uses (COSTUME-2): the drawing's, the Judge's vision model and the image
   * edit's (undefined: the drawing the Packager's own model, the Judge the provider's default, the edit the channel's
   * image model).
   */
  costumeModels?: { draw?: string; judge?: string; paint?: string };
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

/** The music of a presenter's part, as its report beside its file records it: the tracks by id, with no credit (KI-989). */
const PresenterMusic = z.object({ report: z.object({ music: z.object({ cues: z.array(z.object({ trackId: z.string() })) }) }) });
/** The tracks heard in the presenter's parts, by their files' metadata, each once. A part without music has none. */
export const presenterTrackIds = (metadata: readonly unknown[]): string[] => [
  ...new Set(metadata.flatMap((m) => PresenterMusic.safeParse(m).data?.report.music.cues.map((c) => c.trackId) ?? [])),
];

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

export class Packager {
  private readonly logger: Logger;
  /** The cuts being packaged by this Packager: a second request for one joins the run in flight. */
  private readonly packaging = new Map<string, Promise<VideoPackageView>>();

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
    await this.refuseApprovedEpisodePackage(packageId);
    const pkg = await this.deps.db.videoPackage.findUnique({ where: { id: packageId }, select: { payOffCheck: true } });
    const spoken = pkg ? spokenTitleOf(pkg.payOffCheck) : null;
    if (spoken && !sameTitle(title, spoken)) throw new ConflictError(spokenTitleConflict(spoken, title));
    const row = await this.deps.db.videoPackage.update({ where: { id: packageId }, data: { chosenTitle: title } }).catch(() => null);
    if (!row) throw new NotFoundError('Video package', packageId);
    // The learning loop's record (LEARNING_LOOP.md §3.2: a film's package only; an episode's pick is Gate 2's).
    await captureFact(this.deps.db, { package: packageId }, { live: true });
    return toPackageView(row);
  }

  /**
   * The person picks one of the package's thumbnails (by its layout); a film's flagged one too, since it is their
   * decision. An episode's package never takes a thumbnail the pays-off check dropped (SW-005), and once its cut is
   * approved at Gate 2 it is not changed at all: what is uploaded is what was approved.
   */
  async chooseThumbnail(packageId: string, layout: string): Promise<VideoPackageView> {
    const { db } = this.deps;
    const row = await db.videoPackage.findUnique({ where: { id: packageId } });
    if (!row) throw new NotFoundError('Video package', packageId);
    await this.refuseApprovedEpisodePackage(packageId);
    const variants = variantsOf(row.thumbnails);
    const v = variants.find((x) => x.layout === layout);
    if (!v) throw new ConflictError(`The package has no "${layout}" thumbnail (${variants.length ? `its thumbnails: ${variants.map((x) => x.layout).join(', ')}` : 'it has none'})`);
    if (row.episodeCutId && v.paysOff !== true) throw new ConflictError(`The "${layout}" thumbnail's words failed the pays-off check${v.reason ? ` (${v.reason})` : ''}: an episode is never published with it`);
    const chosen = await db.videoPackage.update({ where: { id: packageId }, data: { chosenThumbnail: v.layout, thumbnailAssetId: v.assetId, thumbnailText: v.text } });
    await captureFact(db, { package: packageId }, { live: true });
    return toPackageView(chosen);
  }

  /** An episode's package is frozen once its cut is approved at Gate 2: the upload sends what the owner approved. */
  private async refuseApprovedEpisodePackage(packageId: string): Promise<void> {
    const { db } = this.deps;
    const row = await db.videoPackage.findUnique({ where: { id: packageId }, select: { episodeCutId: true } });
    if (!row?.episodeCutId) return;
    const cut = await db.episodeCut.findUnique({ where: { id: row.episodeCutId }, select: { version: true, status: true } });
    if (cut?.status === 'APPROVED') throw new ConflictError(`Cut v${cut.version} is approved for publishing, and its package is as Gate 2 approved it: to change the title or the thumbnail, approve the episode again once its publication has failed`);
  }

  /**
   * An episode cut's package as Gate 2 shows it (null: not packaged yet): the package, the cut it is of, why it falls
   * short of FINAL if it does, and the proposed publishing date. The date is worked out again at `now` (the rule is
   * deterministic, and the one stored at packaging ages: it may be past by Gate 2), so the card can always send it.
   */
  async forEpisodeCut(cutId: string, now: Date = new Date()): Promise<EpisodePackageView | null> {
    const { db } = this.deps;
    const row = await db.videoPackage.findFirst({ where: { episodeCutId: cutId }, orderBy: { createdAt: 'desc' } });
    if (!row) return null;
    const cut = await db.episodeCut.findUnique({ where: { id: cutId }, select: { episode: { select: { channelId: true } } } });
    const shortfall = recordOf(recordOf(row.payOffCheck).episode).shortfall;
    const view = toPackageView(row);
    const spokenTitle = spokenTitleOf(row.payOffCheck);
    return {
      ...view,
      episodeCutId: cutId,
      scheduleProposal: cut ? proposeSchedule({ lastPublishAt: await lastChannelPublishAt(db, cut.episode.channelId) }, now) : null,
      shortfall: typeof shortfall === 'string' ? shortfall : episodePackageShortfall(view, spokenTitle),
      spokenTitle,
    };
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
    // An anthology episode's story or frame is packaged only as the whole episode (packageEpisode): nothing is paid for a package nobody can publish.
    if (project.kind !== 'FILM') throw new ConflictError("This project is part of an anthology episode: it is packaged only as the whole episode, once its cut is ready");
    // KI-927: the whole film's render. A preview rendered since (the film voiced and planned again) is never packaged.
    const render = await db.animationRender.findFirst({ where: { projectId, status: 'SUCCEEDED', storyboard: { scope: 'FULL' } }, orderBy: { createdAt: 'desc' } });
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
    const cited = await db.source.findMany({ where: { projectId, retrievalStatus: 'RETRIEVED', duplicateOfId: null, citations: { some: {} } }, orderBy: { createdAt: 'asc' }, select: CITED_SOURCE });
    const sources = descriptionSources(cited, 8).map(sourceLine);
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
      if (EPISODE_ONLY_LAYOUTS.includes(layout)) {
        skipped.push({ layout, reason: "It is drawn for anthology episodes only (the episode's painted scene and its own words for each layout)" });
        continue;
      }
      if (layout === 'mascot-reaction' && mascot && 'reason' in mascot) {
        skipped.push({ layout, reason: mascot.reason });
        continue;
      }
      try {
        pictures ??= { set: set ? await providers.storage.get(set.imageAsset.storageKey) : null, sprite: spriteKey ? await providers.storage.get(spriteKey) : null };
        const png = await composeThumbnailLayout(layout, { ...pictures, mascot: mascot && 'bytes' in mascot ? mascot.bytes : null, text: out.thumbnail.text, side: out.thumbnail.side }, profile.thumbnail);
        const assetId = randomUUID();
        // KI-931: stored as what the platform takes (a PNG over its 2 MB limit becomes a JPEG).
        const file = await fitThumbnail(png);
        const storageKey = buildAssetKey({ projectId, kind: 'IMAGE', assetId, ext: file.ext });
        await providers.storage.put(storageKey, file.bytes, { contentType: file.mimeType, metadata: { role: 'thumbnail', render: render.id, layout } });
        await db.mediaAsset.create({ data: { id: assetId, projectId, kind: 'IMAGE', storageKey, mimeType: file.mimeType, sizeBytes: BigInt(file.bytes.byteLength), width: THUMB.width, height: THUMB.height, provider: 'packager', isMock: providers.storage.info.mock, metadata: { role: 'thumbnail', renderId: render.id, layout } as Prisma.InputJsonValue } });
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
        // Review: credits that could not fit were dropped without a word. The notes, which the owner reads, say so.
        notes: notesWithCredits(out.notes, { music: report.music?.attributions ?? [], fiction }, profile.publishing),
        providerCallId: callId,
      },
    });
    this.logger.info({ projectId, renderId: render.id, packageId: row.id, chapters: yt.length, thumbnail: !!used, thumbnails: variants.length, skipped: skipped.length, payOff: check?.status ?? null }, 'video packaged');
    return toPackageView(row);
  }

  // ── Episodes ────────────────────────────────────────────────────────────────

  /**
   * Packages a READY cut of an anthology episode (ANTHOLOGY_EPISODES §10), on the episode's frame project: the options
   * from one model call (or carried from an earlier cut's package when the package was not sent back and the cut tells
   * the same stories, §9.5: no call; each option is found again by the claims it rested on, never by its keys),
   * every option checked by code against the claims the cut says and the failures dropped (§10.4), one repair call when
   * fewer than two titles or no thumbnail are left; the thumbnails composed from frames of the stories' own video, the
   * presenter only from the channel's approved vector files; the chapters and the description from the cut; a proposed
   * publishing date.
   *
   * One package per cut, paid for once, whoever asks and however often (no caller's lease is relied on): the cut's
   * package is returned as it is; a second request while this Packager packages the cut joins that run; and across
   * processes a run claims the cut before its first call. The claim is the call's own ledger row, looked for and
   * written under a lock on the cut's row: a run that finds another run's call for the cut, in flight or answered
   * within EPISODE_PACKAGING_LEASE_MS, with no package stored yet, pays nothing and is refused (a 409: ask again once
   * the package is stored). The package is stored under the same lock with a second look, so runs that pay nothing (an
   * earlier cut's options carried) or outlast the lease still leave one package, which all of them return.
   */
  packageEpisode(episodeId: string, cutId: string): Promise<VideoPackageView> {
    const key = `${episodeId}:${cutId}`;
    const running = this.packaging.get(key);
    if (running) return running;
    const run = this.packageEpisodeCut(episodeId, cutId).finally(() => this.packaging.delete(key));
    this.packaging.set(key, run);
    return run;
  }

  private async packageEpisodeCut(episodeId: string, cutId: string): Promise<VideoPackageView> {
    const { db, providers } = this.deps;
    const cut = await db.episodeCut.findUnique({ where: { id: cutId }, include: { episode: { include: { channel: { select: { name: true } } } } } });
    if (!cut || cut.episodeId !== episodeId) throw new NotFoundError('Episode cut', cutId);
    const existing = await db.videoPackage.findFirst({ where: { episodeCutId: cut.id }, orderBy: { createdAt: 'desc' } });
    if (existing) return toPackageView(existing);
    if (cut.status !== 'READY' || !cut.assetId) throw new ConflictError(`Cut v${cut.version} cannot be packaged: it is ${cut.status}${cut.assetId ? '' : ' with no master'} (a cut is packaged once it is READY)`);
    const { episode } = cut;
    const frameProjectId = episode.frameProjectId;
    const profile = (await resolveChannelConfig(db, frameProjectId)).profile;
    const material = await loadEpisodeEvidence(db, cut, frameProjectId);
    if (!material.stories.length) throw new ConflictError(`Running order v${cut.orderVersion} of the episode has no story to package`);
    const layouts = thumbnailLayoutsFor(profile.thumbnail);
    const rules = { maxWords: profile.thumbnail.maxWords, layouts };
    const call = libraryCaller(db, providers as ProviderSet, { projectId: frameProjectId });
    // COSTUME-2: the channel's costume library as it stands (approved and awaiting pieces), for big-reaction's fallback.
    const costumes = layouts.includes('big-reaction') ? await costumeOffers(db, episode.channelId) : HAND_MADE_OFFERS;
    const recentTitles = (await db.publication.findMany({ where: { channelId: episode.channelId, status: { not: 'FAILED' } }, orderBy: { createdAt: 'desc' }, take: 12, select: { title: true } })).map((p) => p.title);
    let claimed = false;
    let cutOff = false;
    // SW-033: an episode that opens on its title, read aloud, is published under it; the Packager's titles are not offered.
    const spoken = material.openingTitle;
    const ask = async (round: number, extra: Pick<EpisodePackagePromptInput, 'fixes' | 'dropped'>) => {
      const input = { theme: episode.theme, logline: episode.logline, channel: episode.channel.name, stories: material.stories, coldOpen: material.coldOpen, recentTitles, ...(spoken ? { title: spoken } : {}), ...extra };
      // This run's first call claims the cut: nothing is paid for a package another run is paying for.
      const first = !claimed;
      claimed = true;
      const send = (effort: ReasoningEffort) =>
        first
          ? this.claimAndAsk(cut, frameProjectId, (onStarted) => this.askEpisodePackager(call, cut.id, round, profile, costumes, input, effort, onStarted))
          : this.askEpisodePackager(call, cut.id, round, profile, costumes, input, effort);
      try {
        return await send('medium');
      } catch (err) {
        // KI-989: an answer cut off at its limit is paid for and lost, and the same ask would be cut off again: the
        // thinking counts against the limit. It is asked once more with less thinking, once in a run. A call that
        // failed claims nothing, so the second one claims the cut again.
        if (cutOff || !isOutputCutOff(err)) throw err;
        cutOff = true;
        this.logger.warn({ episodeId, cutId, round }, "the Packager's answer was cut off at its limit: it is asked once more, with less thinking");
        return send('low');
      }
    };

    // The options: an earlier cut's package's, unless the package was sent back or the stories changed since; else the Packager's.
    const earlier = await this.earlierEpisodePackage(cut, material);
    let basis: { lead: string; summary: string; tags: string[]; notes: string[]; options: EpisodeOption[]; callId: string | null; reusedFrom: string | null };
    // Options of the earlier package that rest on claims this cut's stories no longer have: dropped, never re-checked by their old keys.
    const lost = earlier.reuse?.lost ?? [];
    let checked: CheckedEpisodeOption[];
    let repairCallId: string | null = null;
    let short: string | null;
    const notes: string[] = [];
    try {
      if (earlier.reuse) basis = { lead: earlier.reuse.lead, summary: earlier.reuse.summary, tags: earlier.reuse.tags, notes: earlier.reuse.notes, options: earlier.reuse.options, reusedFrom: earlier.reuse.reusedFrom, callId: null };
      else {
        const r = await ask(1, { fixes: earlier.fixes });
        basis = { lead: r.out.lead, summary: r.out.summary, tags: r.out.tags, notes: r.out.notes, options: optionsOf(r.out, 1), callId: r.callId, reusedFrom: null };
      }
      notes.push(...basis.notes);
      // The spoken title an earlier cut's package offered is not one of the Packager's: it is offered again below.
      checked = payoffCheck(spoken ? basis.options.filter((o) => !(o.kind === 'title' && sameTitle(o.text, spoken))) : basis.options, material, rules);
      const first = offered(checked, layouts);
      short = shortOf(spoken ? 1 : first.titles.length, first.thumbs.filter((t) => t.paysOff).length, spoken ? 1 : EPISODE_MIN_TITLES);
      if (short) {
        // One repair call, never more: the drops with why; what passes is added to what passed before, and an option
        // dropped for the claims it cited pays off when the repair repeats it with the right ones.
        try {
          const r = await ask(2, { fixes: earlier.fixes, dropped: [...checked.filter((o) => !o.paysOff), ...lost].filter((o) => !spoken || o.kind === 'thumbnail').map((o) => ({ kind: o.kind, text: o.text, reason: o.reason })) });
          repairCallId = r.callId;
          checked = payoffCheck([...checked.map(({ paysOff: _p, reason: _r, ...o }) => o), ...optionsOf(r.out, 2)], material, rules);
        } catch (err) {
          if (err instanceof PackagedMeanwhile || err instanceof ConflictError) throw err;
          this.logger.warn({ episodeId, cutId, err: errText(err) }, 'the repair call could not run');
          notes.push(`The repair call could not run (${errText(err)})`);
        }
      }
    } catch (err) {
      // Another run stored the cut's package before this run paid anything: that package is the cut's.
      if (err instanceof PackagedMeanwhile) return toPackageView(err.row);
      throw err;
    }
    const proposed = offered(checked, layouts);
    const thumbs = proposed.thumbs;
    // With a spoken title, it is the one title offered, and every title the Packager wrote is recorded as not offered.
    const titles = spoken ? [spokenTitleOption(spoken)] : proposed.titles;
    if (spoken) checked = checked.map((o) => (o.kind === 'title' ? { ...o, paysOff: false, reason: notOfferedReason(spoken, o) } : o));
    short = shortOf(titles.length, thumbs.filter((t) => t.paysOff).length, spoken ? 1 : EPISODE_MIN_TITLES);

    // The thumbnails: a frame of the story's own video, the presenter from the approved vector files.
    const variants: (StoredVariant & { story: string; claimKeys: string[]; mascotPose: PresenterPoseFile | null; halo: boolean; expression?: PresenterHeadExpression | null; costume?: string | null; keyWord?: string | null; scene?: SceneRecord; costumeRecord?: CostumeRecord })[] = [];
    const skipped: { layout: string; reason: string }[] = layouts.filter((l) => !thumbs.some((t) => t.layout === l)).map((layout) => ({ layout, reason: 'The Packager proposed no thumbnail in this layout' }));
    // A run that fails from here on (a pose file, a frame of the video, the database) leaves no thumbnail behind: no
    // package names the ones it composed, so they are removed with it.
    const removeVariants = async () => {
      for (const v of variants) {
        const asset = await db.mediaAsset.delete({ where: { id: v.assetId }, select: { storageKey: true } }).catch(() => null);
        if (asset) await providers.storage.delete(asset.storageKey).catch(() => undefined);
      }
    };
    let stored: { row: VideoPackage; created: boolean };
    try {
      const dir = await mkdtemp(join(tmpdir(), 'episode-package-'));
      try {
        const keyArt = new Map<string, { png: Uint8Array | null; note: string | null }>();
        const poses = new Map<string, { svg: Uint8Array } | { reason: string }>();
        // THUMB-1: the painted scene, one call a package, made for the first of its layouts that needs it.
        let scene: PaintedScene | null = null;
        // COSTUME-2: big-reaction's costume, designed once a package (the same design asked again is the same costume).
        const costumeChoices = new Map<string, CostumeChoice>();
        for (const option of thumbs) {
          const layout = option.layout!;
          const story = material.stories.find((s) => s.key === option.story) ?? material.stories.find((s) => option.claimKeys[0]?.startsWith(`${s.key}:`)) ?? material.stories[0]!;
          if (EPISODE_ONLY_LAYOUTS.includes(layout)) {
            if (profile.thumbnail.mascot === 'none') {
              skipped.push({ layout, reason: 'The channel draws no presenter on thumbnails' });
              continue;
            }
            if (!keyArt.has(story.key)) keyArt.set(story.key, await this.storyKeyArt(story, dir));
            if (!scene) {
              scene = await paintScene(call, providers.image, {
                theme: episode.theme,
                story: { title: story.title, moments: option.claimKeys.flatMap((k) => (material.claims.get(k)?.statement ? [material.claims.get(k)!.statement] : [])) },
                model: profile.production.imageModel ?? null,
                seedKey: cut.id,
                capUsd: SCENE_PAINT_CAP_USD,
              });
              if (scene.note) notes.push(`Thumbnail scene: ${scene.note}`);
            }
            let putKey: string | null = null;
            let worn: CostumeChoice | null = null;
            if (layout === 'big-reaction' && (option.costumeDesign || option.costume)) {
              const ask = JSON.stringify([option.costumeDesign?.name ?? null, option.costumeDesign?.setting ?? null, option.costume ?? null]);
              worn = costumeChoices.get(ask) ?? null;
              if (!worn) {
                worn = await this.episodeCostume(episode.channelId, call, profile, option, { theme: episode.theme, cutId: cut.id });
                costumeChoices.set(ask, worn);
                if (worn.record.note) notes.push(`Costume: ${worn.record.note}`);
              }
            }
            try {
              const drawn = await this.sceneThumbnail(episode.channelId, layout, option, scene.png ?? keyArt.get(story.key)!.png, profile.thumbnail, cut.id, worn);
              if ('reason' in drawn) {
                skipped.push({ layout, reason: drawn.reason });
                continue;
              }
              notes.push(...drawn.notes);
              const assetId = randomUUID();
              // KI-931: stored as what the platform takes (a PNG over its 2 MB limit becomes a JPEG).
              const file = await fitThumbnail(drawn.t.png);
              const storageKey = buildAssetKey({ projectId: frameProjectId, kind: 'IMAGE', assetId, ext: file.ext });
              await providers.storage.put(storageKey, file.bytes, { contentType: file.mimeType, metadata: { role: 'thumbnail', cut: cut.id, layout } });
              putKey = storageKey;
              const sceneRecord: SceneRecord = { source: scene.source, mock: scene.mock, costUsd: scene.costUsd, providerCallId: scene.providerCallId, capUsd: SCENE_PAINT_CAP_USD };
              const chosen = { mascotPose: drawn.pose, expression: drawn.expression, costume: drawn.costume, keyWord: drawn.keyWord };
              const costumeRecord = worn ? { costumeRecord: worn.record } : {};
              await db.mediaAsset.create({ data: { id: assetId, projectId: frameProjectId, kind: 'IMAGE', storageKey, mimeType: file.mimeType, sizeBytes: BigInt(file.bytes.byteLength), width: THUMB.width, height: THUMB.height, provider: 'packager', isMock: providers.storage.info.mock || scene.mock || (worn?.record.mock ?? false), metadata: { role: 'thumbnail', episodeCutId: cut.id, layout, story: story.key, ...chosen, halo: drawn.t.geometry.halo, scene: sceneRecord, ...costumeRecord } as unknown as Prisma.InputJsonValue } });
              putKey = null;
              variants.push({ layout, assetId, text: option.text, paysOff: option.paysOff, reason: option.reason, story: story.key, claimKeys: option.claimKeys, ...chosen, halo: drawn.t.geometry.halo, scene: sceneRecord, ...costumeRecord });
            } catch (err) {
              if (putKey) await providers.storage.delete(putKey).catch(() => undefined);
              skipped.push({ layout, reason: `It could not be composed (${errText(err)})` });
              this.logger.warn({ episodeId, cutId, layout, err: errText(err) }, 'the thumbnail could not be composed');
            }
            continue;
          }
          const poseName = profile.thumbnail.mascot === 'none' || layout === 'subject-dominant' ? null : (option.mascotPose ?? DEFAULT_POSE[layout] ?? null);
          if (poseName && !poses.has(poseName)) poses.set(poseName, await this.mascotPoseFile(episode.channelId, poseName));
          const pose = poseName ? poses.get(poseName)! : null;
          if (layout === 'mascot-reaction' && (!pose || 'reason' in pose)) {
            skipped.push({ layout, reason: pose && 'reason' in pose ? pose.reason : 'The channel draws no presenter on thumbnails' });
            continue;
          }
          if (pose && 'reason' in pose) notes.push(`The ${layout} thumbnail is drawn without the presenter: ${pose.reason}`);
          if (!keyArt.has(story.key)) keyArt.set(story.key, await this.storyKeyArt(story, dir));
          const art = keyArt.get(story.key)!;
          let putKey: string | null = null;
          try {
            const t = await composeEpisodeThumbnail({ layout, keyArt: art.png, mascotPose: pose && 'svg' in pose ? pose.svg : null, text: option.text }, profile.thumbnail);
            const assetId = randomUUID();
            // KI-931: stored as what the platform takes (a PNG over its 2 MB limit becomes a JPEG).
            const file = await fitThumbnail(t.png);
            const storageKey = buildAssetKey({ projectId: frameProjectId, kind: 'IMAGE', assetId, ext: file.ext });
            await providers.storage.put(storageKey, file.bytes, { contentType: file.mimeType, metadata: { role: 'thumbnail', cut: cut.id, layout } });
            putKey = storageKey;
            await db.mediaAsset.create({ data: { id: assetId, projectId: frameProjectId, kind: 'IMAGE', storageKey, mimeType: file.mimeType, sizeBytes: BigInt(file.bytes.byteLength), width: THUMB.width, height: THUMB.height, provider: 'packager', isMock: providers.storage.info.mock, metadata: { role: 'thumbnail', episodeCutId: cut.id, layout, story: story.key, mascotPose: t.mascot ? poseName : null, halo: t.mascot?.halo ?? false } as Prisma.InputJsonValue } });
            putKey = null;
            variants.push({ layout, assetId, text: option.text, paysOff: option.paysOff, reason: option.reason, story: story.key, claimKeys: option.claimKeys, mascotPose: t.mascot ? poseName : null, halo: t.mascot?.halo ?? false });
          } catch (err) {
            // A file stored whose row could not be written belongs to nothing: it is removed.
            if (putKey) await providers.storage.delete(putKey).catch(() => undefined);
            skipped.push({ layout, reason: `It could not be composed (${errText(err)})` });
            this.logger.warn({ episodeId, cutId, layout, err: errText(err) }, 'the thumbnail could not be composed');
          }
        }
        for (const [key, art] of keyArt) if (art.note) notes.push(`${key}: ${art.note}`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }

      // Chapters from the cut; sources grouped by story; music credits from the stories' renders and the presenter's
      // parts; the fiction note from the stories' renders.
      const cutChapters = (Array.isArray(cut.chapters) ? cut.chapters : []).flatMap((c) => {
        const parsed = EpisodeChapter.safeParse(c);
        return parsed.success ? [parsed.data] : [];
      });
      const chapters = episodeChapters(cutChapters, cut.durationMs ?? 0, spoken ? 'TITLE_FLASH' : 'TEASER');
      const sources: { story: string; lines: string[] }[] = [];
      for (const s of material.stories) {
        const rows = await db.source.findMany({ where: { projectId: s.projectId, retrievalStatus: 'RETRIEVED', duplicateOfId: null, citations: { some: {} } }, orderBy: { createdAt: 'asc' }, select: CITED_SOURCE });
        sources.push({ story: s.title, lines: descriptionSources(rows, 5).map(sourceLine) });
      }
      const reports = material.stories.map((s) => (s.report ?? {}) as ReportShape);
      // KI-989: a track heard only in the presenter's parts was published without the credit its licence asks for.
      const presenter = await this.presenterMusic(cut);
      const music = [...new Set([...reports.flatMap((r) => r.music?.attributions ?? []), ...presenter.credits])];
      const fiction = [...new Set(reports.flatMap((r) => (r.castPlan?.characters ?? []).filter((c) => c.basis === 'FICTION').map((c) => c.name)))];
      const description = composeEpisodeDescription({ lead: basis.lead, summary: basis.summary, chapters, sources, music, fiction }, profile.publishing);
      const scheduleProposal = proposeSchedule({ lastPublishAt: await lastChannelPublishAt(db, episode.channelId) }, new Date());

      // What was offered: the titles that pay off first (in their order), then everything dropped, each with its claim keys.
      const items = [...[...titles, ...checked.filter((o) => !titles.includes(o))].map((o) => storedOption(o, material.claims)), ...lost.map((o) => storedOption(o, new Map()))];
      const used = variants.find((v) => v.paysOff === true) ?? null;
      // Stored under a lock on the cut, with a second look: of two runs that both got here, the second returns the first's package.
      const data: Prisma.VideoPackageUncheckedCreateInput = {
        projectId: frameProjectId,
        renderId: cut.id,
        episodeCutId: cut.id,
        titles: titles.map((t) => t.text),
        description,
        chapters,
        // KI-930: as the platform takes and counts them (no `<` or `>`, within its 500 characters for all of them).
        tags: ytTags(basis.tags),
        thumbnailText: used?.text ?? null,
        thumbnailAssetId: used?.assetId ?? null,
        thumbnails: variants as unknown as Prisma.InputJsonValue,
        skippedLayouts: skipped,
        payOffCheck: {
          status: 'RAN',
          items,
          error: null,
          providerCallId: basis.callId,
          // The running order the keys are of: which story each "Sk" was, so a later cut never reads them by position.
          episode: { lead: basis.lead, summary: basis.summary, reusedFrom: basis.reusedFrom, repairCallId, shortfall: short, orderVersion: cut.orderVersion, stories: material.stories.map((s) => ({ key: s.key, projectId: s.projectId })), ...(spoken ? { spokenTitle: spoken } : {}) },
        } as unknown as Prisma.InputJsonValue,
        // Review: credits that could not fit were dropped without a word. The notes say so, of this description only.
        notes: notesWithCredits(notes, { music, fiction, notFound: presenter.notFound }, profile.publishing).slice(0, 12),
        scheduleProposal: scheduleProposal as unknown as Prisma.InputJsonValue,
        providerCallId: basis.callId ?? repairCallId,
      };
      stored = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${cut.id}::uuid FOR UPDATE`;
        const first = await tx.videoPackage.findFirst({ where: { episodeCutId: cut.id }, orderBy: { createdAt: 'desc' } });
        return first ? { row: first, created: false } : { row: await tx.videoPackage.create({ data }), created: true };
      });
    } catch (err) {
      await removeVariants();
      throw err;
    }
    const row = stored.row;
    if (!stored.created) {
      // Another run stored the cut's package first: its package stands, and this run's thumbnails are removed.
      await removeVariants();
      this.logger.warn({ episodeId, cutId, packageId: row.id }, 'the cut was packaged by another run meanwhile: its package is used');
      return toPackageView(row);
    }
    this.logger.info({ episodeId, cutId, packageId: row.id, titles: titles.length, thumbnails: variants.length, dropped: checked.filter((o) => !o.paysOff).length + lost.length, reused: !!basis.reusedFrom, repaired: !!repairCallId, short }, 'episode packaged');
    return toPackageView(row);
  }

  /**
   * A run's first call to the Packager for a cut, as its claim on the cut (one payer per cut, across processes). Under a
   * lock on the cut's row: a package stored meanwhile ends the run with it (PackagedMeanwhile); another run's call for
   * the cut, in flight or answered within the lease, refuses this one (a 409); else the call is started, and the lock
   * is held until its ledger row exists, so the next run to take the lock finds it. A call that failed claims nothing.
   */
  private async claimAndAsk<T>(cut: { id: string; version: number }, frameProjectId: string, start: (onStarted: () => void) => Promise<T>): Promise<T> {
    let answer: Promise<T> | null = null;
    const claim = this.deps.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${cut.id}::uuid FOR UPDATE`;
      const stored = await tx.videoPackage.findFirst({ where: { episodeCutId: cut.id }, orderBy: { createdAt: 'desc' } });
      if (stored) throw new PackagedMeanwhile(stored);
      const paying = await tx.providerCall.findFirst({
        where: { projectId: frameProjectId, status: { in: ['PENDING', 'RUNNING', 'SUCCEEDED'] }, startedAt: { gte: new Date(Date.now() - EPISODE_PACKAGING_LEASE_MS) }, AND: [{ request: { path: ['task'], equals: EPISODE_PACKAGE_TASK } }, { request: { path: ['episodeCutId'], equals: cut.id } }] },
        orderBy: { startedAt: 'desc' },
        select: { startedAt: true },
      });
      if (paying) {
        const until = new Date(paying.startedAt.getTime() + EPISODE_PACKAGING_LEASE_MS).toISOString();
        throw new ConflictError(`Cut v${cut.version} is being packaged by another run (its call to the Packager started ${Math.max(0, Math.round((Date.now() - paying.startedAt.getTime()) / 1000))} s ago): ask again once its package is stored, or after ${until} if that run stopped`);
      }
      const started = new Promise<void>((resolve) => {
        answer = start(resolve);
      });
      // The lock is released once the call's ledger row exists (or the call ended before it could be written).
      await Promise.race([started, answer!.then(() => undefined, () => undefined)]);
    });
    try {
      await claim;
    } catch (err) {
      // Refused before any call. Once the call was started its answer is this run's, whatever became of the lock.
      if (!answer) throw err;
    }
    return answer!;
  }

  /** The Packager's call for an episode (through the ledger). `onStarted` is called once the call's ledger row exists, before the model is asked. */
  private async askEpisodePackager(call: CallProvider, cutId: string, round: number, profile: ChannelProfile, costumes: readonly CostumeOffer[], input: EpisodePackagePromptInput, effort: ReasoningEffort, onStarted?: () => void): Promise<{ out: EpisodePackageOutput; callId: string | null }> {
    const { providers } = this.deps;
    let callId: string | null = null;
    const r = await call(
      'ai',
      'generateObject',
      () => {
        onStarted?.();
        return providers.ai.generateObject({
          task: EPISODE_PACKAGE_TASK,
          schema: EpisodePackageOutput,
          schemaName: 'EpisodePackage',
          system: episodePackageSystemPrompt(profile, costumes),
          messages: [{ role: 'user', content: episodePackagePrompt(input) }],
          effort,
          maxTokens: EPISODE_PACKAGE_MAX_TOKENS,
          ...(this.deps.model ? { model: this.deps.model } : {}),
        });
      },
      { request: { task: EPISODE_PACKAGE_TASK, renderId: cutId, episodeCutId: cutId, round, effort, promptVersion: EPISODE_PACKAGE_PROMPT_VERSION }, summarize: (x) => ({ titles: x.object.titles.length, thumbnails: x.object.thumbnails.length }), onRecorded: (id) => (callId = id) },
    );
    return { out: r.object, callId };
  }

  /**
   * The credits of the music heard in the presenter's parts of a cut's running order (KI-989). Their reports name the
   * tracks by id only, so each is looked up in the library. `notFound`: tracks that are not there.
   */
  private async presenterMusic(cut: { episodeId: string; orderVersion: number }): Promise<{ credits: string[]; notFound: number }> {
    const { db } = this.deps;
    const parts = await db.episodeSegment.findMany({
      where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion, role: { not: 'STORY' } },
      orderBy: { position: 'asc' },
      select: { asset: { select: { metadata: true } } },
    });
    const ids = presenterTrackIds(parts.map((p) => p.asset?.metadata));
    // An id that is no uuid is no track of the library, and would fail the whole read.
    const known = ids.filter((id) => z.uuid().safeParse(id).success);
    const tracks = new Map((await db.musicTrack.findMany({ where: { id: { in: known } }, select: { id: true, attribution: true } })).map((t) => [t.id, t.attribution]));
    return { credits: ids.flatMap((id) => tracks.get(id) ?? []), notFound: ids.filter((id) => !tracks.has(id)).length };
  }

  /**
   * The package an earlier cut of the episode can lend this one (§9.5): the newest earlier cut's, unless a cut since was
   * sent back with a PACKAGE target (then a new call, told why), or this cut tells other stories than that package was
   * made for (a story dropped, added or replaced: its lead and summary tell of the old ones, so a new call).
   *
   * A claim key is positional ("S2:C002" is a claim of the second story of one running order), so nothing is carried by
   * its key: each option that paid off is found again by the claims it rested on (the research claims' own rows) and
   * given this cut's keys for them, its thumbnail the story's place in this cut. An option resting on a claim this cut's
   * stories do not have is lost: dropped with why, never checked against whatever its old key means now. The carried
   * options are checked against this cut like any others; the lead, the summary, the tags and the notes are kept.
   */
  private async earlierEpisodePackage(
    cut: { id: string; episodeId: string; version: number },
    material: Pick<EpisodeMaterial, 'claims' | 'stories'>,
  ): Promise<{ reuse: { lead: string; summary: string; tags: string[]; notes: string[]; options: EpisodeOption[]; lost: CheckedEpisodeOption[]; reusedFrom: string } | null; fixes: string | null }> {
    const { db } = this.deps;
    const earlier = await db.episodeCut.findMany({ where: { episodeId: cut.episodeId, version: { lt: cut.version } }, orderBy: { version: 'desc' }, select: { id: true, version: true, rejectionTarget: true, rejectionReason: true } });
    for (const c of earlier) {
      if (c.rejectionTarget.includes('PACKAGE')) return { reuse: null, fixes: c.rejectionReason ?? 'The package was sent back' };
      const pkg = await db.videoPackage.findFirst({ where: { episodeCutId: c.id }, orderBy: { createdAt: 'desc' } });
      if (!pkg) continue;
      const basis = recordOf(recordOf(pkg.payOffCheck).episode);
      const paid = episodePackageOptions(pkg.payOffCheck).filter((o) => o.paysOff);
      if (typeof basis.lead !== 'string' || typeof basis.summary !== 'string' || !paid.length) return { reuse: null, fixes: null };
      // The stories that package was made for (key and project), against this cut's: the same stories, in any order.
      const before = (Array.isArray(basis.stories) ? basis.stories : []).map(recordOf).flatMap((x) => (typeof x.key === 'string' && typeof x.projectId === 'string' ? [{ key: x.key, projectId: x.projectId }] : []));
      const keyNow = new Map(material.stories.map((x) => [x.projectId, x.key]));
      if (!before.length || before.length !== keyNow.size || before.some((x) => !keyNow.has(x.projectId))) return { reuse: null, fixes: null };
      const claimNow = new Map([...material.claims.values()].flatMap((x) => (x.id ? [[x.id, x.key] as const] : [])));
      const options: EpisodeOption[] = [];
      const lost: CheckedEpisodeOption[] = [];
      for (const o of paid) {
        const base = { kind: o.kind, text: o.text, round: 0, ...(o.kind === 'thumbnail' ? { layout: o.layout ?? undefined, mascotPose: o.mascotPose, keyWord: o.keyWord ?? null, expression: o.expression ?? null, costume: o.costume ?? null, costumeDesign: o.costumeDesign ?? null } : {}) };
        const keys = o.claimKeys.map((k) => claimNow.get(o.claimRefs.find((r) => r.key === k)?.claimId ?? '') ?? null);
        const story = o.kind === 'thumbnail' ? keyNow.get(before.find((x) => x.key === o.story)?.projectId ?? '') : undefined;
        const gone = o.claimKeys.filter((_, i) => keys[i] === null);
        if (gone.length || (o.kind === 'thumbnail' && !story)) {
          lost.push({ ...base, claimKeys: [], ...(story ? { story } : {}), paysOff: false, reason: `It rested on ${o.claimKeys.join(', ')} of cut v${c.version}, and ${gone.length ? `${gone.join(', ')} is no claim of this cut's stories` : 'its story is not in this cut'}` });
          continue;
        }
        options.push({ ...base, claimKeys: keys as string[], ...(story ? { story } : {}) });
      }
      if (!options.length) return { reuse: null, fixes: null };
      const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
      return { reuse: { lead: basis.lead, summary: basis.summary, tags: strings(pkg.tags), notes: strings(pkg.notes), options, lost, reusedFrom: pkg.id }, fixes: null };
    }
    return { reuse: null, fixes: null };
  }

  /**
   * A brand vector file from the channel's registry, exactly as registered (its bytes match the registered checksum),
   * as SVG text. An approved file only, unless `awaitingOk` (a topic costume: the owner sees every thumbnail at Gate 2).
   */
  private brandSvg(channelId: string, role: string, what: string, awaitingOk = false): Promise<{ svg: string } | { reason: string }> {
    return readBrandSvg(this.deps.db, this.deps.providers.storage, channelId, role, what, awaitingOk);
  }

  /**
   * big-reaction's costume (COSTUME-2): a generated costume of the library already made to this design (an earlier cut
   * of the episode, or an episode asking for the very same) is worn again, unless the owner removed it; else the design
   * is made by the channel's designers (profile.thumbnail.costumes) through the frame project's ledger, capped at
   * EPISODE_COSTUME_CAP_USD, and the best above the bar is registered awaiting the owner; else the fallback library
   * piece the Packager named; else none. Never throws.
   */
  private async episodeCostume(channelId: string, call: CallProvider, profile: ChannelProfile, option: EpisodeOption, at: { theme: string; cutId: string }): Promise<CostumeChoice> {
    const { db, providers } = this.deps;
    const design = option.costumeDesign ?? null;
    try {
      if (design) {
        const made = (await costumeLibrary(db, channelId)).find((e) => e.origin === 'generated' && e.name !== null && e.name.toLowerCase() === design.name.trim().toLowerCase());
        if (made && made.status !== 'removed') {
          const file = await this.brandSvg(channelId, made.role, `"${made.key}" costume`, true);
          if ('svg' in file) {
            const designers = costumeDesigners(profile.thumbnail);
            return { svg: file.svg, key: made.key, design: null, record: { design: { name: design.name, setting: design.setting ?? null }, fallback: option.costume ?? null, key: made.key, source: 'library', designers, costUsd: 0, capUsd: EPISODE_COSTUME_CAP_USD, estimateUsd: null, providerCallIds: [], candidates: [], winner: null, mock: false, note: `the library's ${made.key}, designed before to this very design, worn again` } };
          }
        }
      }
      const models = this.deps.costumeModels ?? {};
      const paint = models.paint ?? profile.production.imageModel ?? undefined;
      return await costumeForThumbnail(
        { db, storage: providers.storage, ai: providers.ai, image: providers.image ?? null, call, models: { ...(models.draw ?? this.deps.model ? { draw: models.draw ?? this.deps.model } : {}), ...(models.judge ? { judge: models.judge } : {}), ...(paint ? { paint } : {}) } },
        channelId,
        { design, fallback: option.costume ?? null, theme: at.theme, requestedFor: `episode cut ${at.cutId}`, designers: costumeDesigners(profile.thumbnail), capUsd: EPISODE_COSTUME_CAP_USD, seed: seedOf(at.cutId) },
      );
    } catch (err) {
      this.logger.warn({ channelId, err: errText(err) }, 'the costume could not be had');
      return { svg: null, key: null, design: null, record: { design: design ? { name: design.name, setting: design.setting ?? null } : null, fallback: option.costume ?? null, key: null, source: 'none', designers: [], costUsd: 0, capUsd: EPISODE_COSTUME_CAP_USD, estimateUsd: null, providerCallIds: [], candidates: [], winner: null, mock: false, note: `The costume could not be had (${errText(err)}): drawn without a costume` } };
    }
  }

  /**
   * A thumbnail in one of THUMB-1's layouts: the presenter from his approved pose with an expression's face (the
   * option's, else the pose's own; big-reaction's default is the strongest reaction), a topic costume on his head for
   * big-reaction, the words with the key word, over the scene; nothing else in the frame (no side figures).
   */
  private async sceneThumbnail(
    channelId: string,
    layout: ThumbnailLayout,
    option: CheckedEpisodeOption,
    picture: Uint8Array | null,
    style: ChannelThumbnail,
    seed: string,
    worn: Pick<CostumeChoice, 'svg' | 'key'> | null = null,
  ): Promise<{ t: SceneThumbnail; pose: PresenterPoseFile; expression: PresenterHeadExpression | null; costume: string | null; keyWord: string | null; notes: string[] } | { reason: string }> {
    const notes: string[] = [];
    let expression = option.expression ?? (layout === 'big-reaction' ? REACTION_EXPRESSIONS[0]! : null);
    const pose = option.mascotPose ?? (expression ? POSE_FOR_EXPRESSION[expression] : (DEFAULT_POSE[layout] ?? 'shocked'));
    const poseFile = await this.brandSvg(channelId, brandRole.mascotPose(pose), `"${pose}" pose`);
    if ('reason' in poseFile) return { reason: `It needs the presenter: ${poseFile.reason}` };
    let face: string | null = null;
    if (expression) {
      const head = await this.brandSvg(channelId, brandRole.mascotHead(expression), `"${expression}" head`);
      if ('reason' in head) {
        notes.push(`The ${layout} thumbnail shows the "${pose}" pose's own face: ${head.reason}`);
        expression = null;
      } else face = head.svg;
    }
    // The costume found or designed for it (COSTUME-2: episodeCostume); none for the other layouts.
    const costume = layout === 'big-reaction' && worn?.svg ? worn.key : null;
    const costumeSvg = costume ? worn!.svg : null;
    const words = option.text.toUpperCase().split(/\s+/).filter(Boolean);
    const keyWord = layout === 'banner-scene' && option.keyWord && words.some((w) => w.replace(/[^\p{L}\p{N}]/gu, '') === option.keyWord!.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')) ? option.keyWord : null;
    const input = { scene: picture, presenter: { pose: poseFile.svg, face, costume: costumeSvg }, text: option.text, keyWord, seed: `${seed}:${layout}`, fontFamily: style.fontFamily, background: style.background };
    const t = layout === 'banner-scene' ? await composeBannerScene(input) : await composeBigReaction(input);
    return { t, pose, expression, costume, keyWord, notes };
  }

  /**
   * The presenter's pose from the channel's brand registry, exactly as registered (SW-006, SW-013): an approved vector
   * file whose bytes match its registered checksum; anything else is not drawn, with why.
   */
  private async mascotPoseFile(channelId: string, pose: PresenterPoseFile): Promise<{ svg: Uint8Array } | { reason: string }> {
    const role = brandRole.mascotPose(pose);
    const file = (await channelBrandAssets(this.deps.db, channelId)).get(role);
    if (!file) return { reason: `The brand registry has no "${pose}" pose (${role})` };
    if (file.awaitingApproval) return { reason: `The "${pose}" pose awaits the owner's approval` };
    if (file.mimeType !== 'image/svg+xml') return { reason: `The "${pose}" pose is not a vector file (${file.mimeType})` };
    try {
      const svg = await this.deps.providers.storage.get(file.storageKey);
      if (!file.checksumSha256 || sha256Hex(svg) !== file.checksumSha256) return { reason: `The "${pose}" pose's stored file does not match its registered checksum, so it is not drawn` };
      return { svg };
    } catch (err) {
      return { reason: `The "${pose}" pose could not be read (${errText(err)})` };
    }
  }

  /** A story's key art: a full-size frame of its segment's video at its best-scored moment (keyArtMoment); null with why when it cannot be read. */
  private async storyKeyArt(story: EpisodeStoryMaterial, dir: string): Promise<{ png: Uint8Array | null; note: string | null }> {
    const { db, providers } = this.deps;
    const fallback = (why: string) => ({ png: null, note: `${why}: its thumbnails show the channel's background` });
    if (!story.assetId) return fallback('the story has no video');
    try {
      const asset = await db.mediaAsset.findUnique({ where: { id: story.assetId }, select: { storageKey: true } });
      if (!asset) return fallback("the story's video is not stored");
      const video = join(dir, `${story.key}.mp4`);
      await fileStorage(providers.storage).getToFile(asset.storageKey, video);
      const moment = keyArtMoment(story.report);
      return { png: await videoFrame(video, moment.atMs, join(dir, `${story.key}.png`)), note: null };
    } catch (err) {
      this.logger.warn({ story: story.key, err: errText(err) }, 'the key art could not be read');
      return fallback(`the key art could not be read (${errText(err)})`);
    }
  }
}

// ── Anthology episodes (ANTHOLOGY_EPISODES §10) ──────────────────────────────
//
// An episode's package is made for one cut: five title options and three thumbnail ideas from one model call, each
// citing the claims it rests on; a deterministic pays-off check (§10.4) drops every option that cites a claim the cut
// never says (SW-005); the thumbnails composed by code from a frame of each story's own video, with the presenter drawn
// only from the channel's approved vector files (SW-006, SW-013); the chapters and the description from the cut; and a
// proposed publishing date (§10.5). A single film's package is made as before (package() above).

export const EPISODE_PACKAGE_TASK = 'studio.package.episode';
/**
 * 1.2 (THUMB-1): the two new layouts' words, the key word, the presenter's face and the topic costume. 1.3 (COSTUME-2):
 * big-reaction's costume designed for the episode (costumeDesign), the fallback from the channel's costume library as it
 * stands (approved and awaiting pieces, by key). A profile without big-reaction gets the same prompt as 1.2.
 */
export const EPISODE_PACKAGE_PROMPT_VERSION = 'studio-package-episode-1.3-2026-12-06';
/** The answer and the thinking before it (KI-989): the design expects some 5,500 of the two, so 6,000 was tight. */
const EPISODE_PACKAGE_MAX_TOKENS = 12_000;
/** The title options an episode's package asks for (§10.1). */
export const EPISODE_TITLE_OPTIONS = 5;
/** Fewer titles than this, or no thumbnail, left after the pays-off check: one repair call, then the FINAL pre-check sends the package back (§9.4). */
export const EPISODE_MIN_TITLES = 2;
/**
 * How long a run's first call to the Packager for a cut keeps another run from paying for the same package: from the
 * call's start until the package is stored (a run ends well within it: the call, a repair call, the thumbnails). A run
 * that stopped after paying stops counting after it.
 */
export const EPISODE_PACKAGING_LEASE_MS = 10 * 60_000;

/** Another run stored the cut's package before this run paid for one: that package is the cut's. */
class PackagedMeanwhile extends Error {
  constructor(readonly row: VideoPackage) {
    super('the cut was packaged by another run meanwhile');
  }
}
/** The research verdicts a title or a thumbnail may sell (SW-005, §10.4 rule 2). */
export const PAYS_OFF_VERDICTS: readonly string[] = ['ESTABLISHED', 'PROBABLE'];
/** A story's key art is never taken from its last fifth, where it pays off (the share the frame script's spoiler rule uses). */
const KEY_ART_BEFORE = 0.8;
/** The presenter's pose a layout draws when the Packager names none. */
const DEFAULT_POSE: Partial<Record<ThumbnailLayout, PresenterPoseFile>> = { 'mascot-reaction': 'shocked', 'character-side': 'presenting', 'banner-scene': 'shocked', 'big-reaction': 'shocked' };

/** How a THUMB-1 variant's scene was made: painted (its call, cost and cap) or the story's own picture. */
interface SceneRecord {
  source: PaintedScene['source'];
  mock: boolean;
  costUsd: number | null;
  providerCallId: string | null;
  capUsd: number;
}

const upTo = (n: number) => (v: unknown) => (Array.isArray(v) ? v.slice(0, n) : v);
const ClaimKeyList = z.preprocess(upTo(6), z.array(z.string().trim().min(1).max(40)).max(6));

/** The Packager's answer for an episode: every title and thumbnail with the claim keys ("S2:C014") it rests on. */
export const EpisodePackageOutput = z
  .object({
    titles: z.preprocess(upTo(EPISODE_TITLE_OPTIONS), z.array(z.object({ text: z.string().trim().min(3).max(100), claimKeys: ClaimKeyList }).strict()).min(1).max(EPISODE_TITLE_OPTIONS)),
    /** The first two lines of the description (what shows above "more"): the hook. */
    lead: z.string().trim().min(10).max(500),
    summary: z.string().trim().min(10).max(1500),
    thumbnails: z.preprocess(
      upTo(MAX_THUMBNAIL_VARIANTS),
      z
        .array(
          z
            .object({
              layout: z.enum(THUMBNAIL_LAYOUTS),
              /** A few huge words (the profile's maxWords). */
              text: z.string().trim().min(1).max(40),
              claimKeys: ClaimKeyList,
              /** The story whose picture it shows (S1…). */
              story: z.string().trim().min(1).max(4),
              /** The presenter's pose for a layout with the presenter, else null. */
              mascotPose: z.enum(PRESENTER_POSE_FILES).nullable(),
              /** banner-scene: the word that gets its own line, the biggest (null: the code picks it; elsewhere null). */
              keyWord: z.string().trim().min(1).max(40).nullable().default(null),
              /** banner-scene and big-reaction: the presenter's face (null: the pose's own; big-reaction: shocked). */
              expression: z.enum(PRESENTER_HEAD_EXPRESSIONS).nullable().default(null),
              /** big-reaction: the closest piece of the channel's costume library, the fallback (null: none). Checked against the library by code. */
              costume: z.string().trim().min(1).max(60).nullable().default(null),
              /** big-reaction: the costume designed for this episode alone (COSTUME-2; null: none). */
              costumeDesign: z
                .object({ name: z.string().trim().min(3).max(100), setting: z.string().trim().max(160).nullable().default(null) })
                .strict()
                .nullable()
                .default(null),
            })
            .strict(),
        )
        .min(1)
        .max(MAX_THUMBNAIL_VARIANTS),
    ),
    tags: z.preprocess(upTo(15), z.array(z.string().trim().min(2).max(40)).max(15)),
    notes: z.preprocess(upTo(5), z.array(z.string().trim().min(1).max(300)).max(5)),
  })
  .strict();
export type EpisodePackageOutput = z.infer<typeof EpisodePackageOutput>;

const EPISODE_PACKAGER_ROLE = `You are the Packager of a YouTube channel's anthology episodes: one video that tells several true stories on one theme, joined by the channel's presenter. You write what makes the episode get clicked and watched: its title options, the opening of its description, its tags and its thumbnail ideas. Clicks come from honest curiosity and watch time from the episode paying off every promise, so never promise what it does not deliver.`;

/** How each layout is drawn for an episode, as the Packager is told. */
const EPISODE_LAYOUT_WORDS: Record<ThumbnailLayout, (mascot: boolean) => string> = {
  'subject-dominant': () => "subject-dominant: the story's picture full-bleed, the words big across its lower part",
  'mascot-reaction': () => "mascot-reaction: the story's picture on the left two-thirds, the presenter reacting on the right",
  'character-side': (m) => `character-side: the story's picture with the words on one side${m ? ', the presenter small in the opposite corner' : ''}`,
  'banner-scene': () => "banner-scene: a painted scene of the episode full-bleed, the presenter big on the left third, the words on a yellow torn-paper banner, the key word on its own line, biggest, over a red brush stroke",
  'big-reaction': () => "big-reaction: the presenter's head huge in the middle, reacting, a topic costume on his head, the words on the banner across the top, the story's place behind him and nothing else in the frame",
};

/** The most words a layout takes: its own limit (THUMBNAIL_LAYOUT_WORDS) within the channel's maxWords. */
export const layoutMaxWords = (layout: ThumbnailLayout | undefined, maxWords: number) => Math.min(maxWords, (layout && THUMBNAIL_LAYOUT_WORDS[layout]?.max) || maxWords);
/** The fewest words a layout takes (1 without a rule of its own). */
export const layoutMinWords = (layout: ThumbnailLayout | undefined) => (layout && THUMBNAIL_LAYOUT_WORDS[layout]?.min) || 1;
const wordsRange = (min: number, max: number) => (min >= max ? (NUMBER_WORDS[max] ?? String(max)) : min === 1 ? wordsAllowed(max) : `${NUMBER_WORDS[min] ?? min} to ${NUMBER_WORDS[max] ?? max}`);

/** The lines a profile with THUMB-1's layouts adds to the thumbnails' instructions (none without them: the prompt is as before). */
function sceneLayoutRules(layouts: readonly ThumbnailLayout[], maxWords: number, costumes: readonly CostumeOffer[]): string[] {
  const own = layouts.filter((l) => THUMBNAIL_LAYOUT_WORDS[l]);
  if (!own.length) return [];
  const big = layouts.includes('big-reaction');
  return [
    `- words per layout: ${own.map((l) => `${l} ${wordsRange(layoutMinWords(l), layoutMaxWords(l, maxWords))}`).join('; ')}; each layout's words its own, never another's.`,
    ...(layouts.includes('banner-scene') ? ['- keyWord: for banner-scene, the one word of its text that gets its own line, the biggest (the twist: "THE TRAIN THAT / DISAPPEARED"); null for the other layouts.'] : []),
    `- expression: the presenter's face (${PRESENTER_HEAD_EXPRESSIONS.join(', ')}) for ${own.join(' and ')}, the strongest reaction to the words${big ? ' (big-reaction: shocked, excited or skeptical beat neutral)' : ''}; null for the other layouts. Hand props come only with a pose: ${Object.entries(POSE_PROPS).map(([pose, prop]) => `${pose} holds ${prop}`).join(', ')}.`,
    ...(big
      ? [
          `- costumeDesign: for big-reaction, the costume designed for this episode alone, on the presenter's head, that says its theme, setting and period in half a second: {name: the costume named exactly, with its era, trade and look ("a 1920s air-mail pilot's leather helmet with goggles", "a 1960s mission-control headset"), setting: the stories' place and period}. A headpiece he wears (a hat, helmet, cap, crown, headset, goggles pushed up), never a mask over his face; never text, insignia, a brand, or national, ethnic or religious dress; never one that mocks a group. Null for the other layouts.`,
          `- costume: for big-reaction, the closest piece of the channel's costume library, worn if the design cannot be made, or null when none fits: ${costumes.map((c) => `${c.key} (${c.about})`).join('; ')}; null for the other layouts.`,
        ]
      : []),
  ];
}

/** The episode Packager's instructions: the channel's identity, the honest-curiosity rules with claim keys, the channel's layouts. */
export function episodePackageSystemPrompt(profile: Pick<ChannelProfile, 'identity' | 'editorial' | 'thumbnail'>, costumes: readonly CostumeOffer[] = HAND_MADE_OFFERS): string {
  const t = profile.thumbnail;
  const mascot = t.mascot !== 'none';
  const layouts = thumbnailLayoutsFor(t);
  return [
    EPISODE_PACKAGER_ROLE,
    channelFramingBlock(profile) || null,
    `TITLES (exactly ${EPISODE_TITLE_OPTIONS}, best first). Code checks every title against the episode and drops the ones that fail:
- claimKeys: the verified claims the title rests on, by their keys exactly as listed (S2:C014). A title that cites none, cites a key not listed, or says a figure or a name that is in none of the claims it cites is dropped. A figure is read with its unit: $15 million is not $15 billion, and 50% is not 50.
- Sell the episode by its strongest story or the paradox in its theme, never by counting its stories: never "15 CRAZY STORIES", "5 insane facts", "You won't believe", "shocking" or "mind-blowing".
- Point at a surprise without giving it away: tease a story's PAYOFF claims, never state them.
- Specific and front-loaded (a number, a person, a place, a date), under 70 characters where possible; no emoji.
- Sentence case: a capital on the first word and on names only, never Title Case or ALL CAPS. The check reads every capitalised word as a name, and drops a title that names someone or something the episode never says.
- Never one of the channel's recent titles; different angles across the options.`,
    `DESCRIPTION
- lead: the first two lines (shown before "more"): the hook in plain words, never "In this video".
- summary: a short paragraph on the stories the episode tells, honest about what is legend and what is record.`,
    `THUMBNAILS (exactly ${layouts.length}, one per layout: ${layouts.map((l) => EPISODE_LAYOUT_WORDS[l](mascot)).join('; ')}). Code composes each from a frame of one story's own video${mascot ? " and the presenter's approved artwork" : ''}, and checks its words like a title:
- text: ${wordsAllowed(t.maxWords)} huge words that add to the titles, never repeat one (an emotion, a number, a twist: "IT WAS A SCAM", "$6 → $50").
- claimKeys: as for titles; the words must be true of the claims cited.
- story: the key of the story whose picture it shows (S1…).
- mascotPose: ${mascot ? `the presenter's pose (${PRESENTER_POSE_FILES.join(', ')}) for a layout with the presenter, the strongest reaction to the words; null for subject-dominant` : 'always null (this channel draws no presenter on thumbnails)'}.${mascot ? sceneLayoutRules(layouts, t.maxWords, costumes).map((l) => `\n${l}`).join('') : ''}`,
    `TAGS: up to 15, the searches this episode answers.`,
    `NOTES: up to five short notes for the owner on why these choices should be clicked.`,
  ]
    .filter((x): x is string => x !== null)
    .join('\n\n');
}

/** A claim of an episode's stories, keyed as the episode cites it ("S2:C014"). */
export interface EpisodeClaim {
  key: string;
  statement: string;
  verdict: string;
  /** Cited by a script block of the cut's segments (a story's narrated script or the frame's): the episode says it. */
  said: boolean;
  /**
   * The research claim's row and its story's project (set when read from the database). A key is positional ("S2" is
   * the second story of one running order), so an option carried to another cut is found again by these, never by its key.
   */
  id?: string;
  storyProjectId?: string;
}

/** What the pays-off check reads: the stories' claims, the names the episode's own words know and every word it says. */
export interface EpisodeEvidence {
  claims: ReadonlyMap<string, EpisodeClaim>;
  /** Names (lower-case word tokens) the episode's claims and scripts write with a capital inside a sentence and never in lower case. */
  names: ReadonlySet<string>;
  /**
   * Every word (lower-case word tokens) of the episode's claims and scripts, in any case: a capitalised word of a title
   * that is not among them is a name the episode never says. Not given: the words of the claims.
   */
  words?: ReadonlySet<string>;
}

/** A story of the cut as packaging reads it. */
export interface EpisodeStoryMaterial {
  key: string;
  projectId: string;
  title: string;
  /** The segment's video (the story render's MP4) and the render's report (key art, music credits, cast). */
  assetId: string | null;
  report: unknown;
  /** The approved script its narration speaks. */
  scriptId: string | null;
  /** The claims the episode says of it that a title may sell (ESTABLISHED or PROBABLE), in dossier order. */
  claims: EpisodeClaim[];
  /** Its payoff claims (the frame script's record: cited in the last fifth of its narration). */
  payoff: string[];
}

/** Everything an episode's package is made from, read from the cut's running order, scripts and dossiers. */
export interface EpisodeMaterial extends EpisodeEvidence {
  stories: EpisodeStoryMaterial[];
  /** What the viewer hears first (the frame script's cold open). */
  coldOpen: string;
  frameScriptId: string | null;
  /** The title the episode opens on, read aloud (SW-033: the frame script's opening is a title flash), else null. */
  openingTitle: string | null;
}

export interface EpisodePackagePromptInput {
  theme: string;
  logline: string;
  channel: string;
  stories: readonly Pick<EpisodeStoryMaterial, 'key' | 'title' | 'claims' | 'payoff'>[];
  coldOpen: string;
  recentTitles: readonly string[];
  /** SW-033: the title the episode opens on, read aloud, and is published under (absent: the Packager's titles are offered). */
  title?: string | null;
  /** Why the previous package was sent back (a PACKAGE target at FINAL or Gate 2). */
  fixes?: string | null;
  /** The repair call: what the check dropped, with why. */
  dropped?: readonly { kind: 'title' | 'thumbnail'; text: string; reason: string }[];
}

const clipped = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function episodePackagePrompt(a: EpisodePackagePromptInput): string {
  const story = (s: EpisodePackagePromptInput['stories'][number]) => {
    const payoff = new Set(s.payoff);
    const claims = s.claims.slice(0, 30).map((c) => `  - ${c.key} [${c.verdict}${payoff.has(c.key) ? ' · PAYOFF' : ''}] ${clipped(c.statement.replace(/\s+/g, ' ').trim(), 300)}`);
    return `- ${s.key}: ${s.title}\n${claims.join('\n') || '  - (no claim a title may sell)'}`;
  };
  return [
    `EPISODE THEME: ${a.theme}`,
    a.logline ? `LOGLINE: ${a.logline}` : null,
    `CHANNEL: ${a.channel}`,
    `THE STORIES, in playback order (key: title; then the verified claims the episode says: key [verdict] statement; PAYOFF marks a story's answer):\n${a.stories.map(story).join('\n')}`,
    a.title
      ? `THE TITLE (fixed): "${a.title}". The episode opens on it, read aloud, and is published under it. Your titles are alternatives recorded for the owner, never published; write the thumbnails' words to add to this title, never to repeat it.`
      : `COLD OPEN (what the viewer hears first):\n${clipped(a.coldOpen.trim(), 2000) || '(none)'}`,
    `RECENT TITLES ON THE CHANNEL (never repeat one):\n${a.recentTitles.map((t) => `- ${t}`).join('\n') || '- none'}`,
    a.fixes ? `THE LAST PACKAGE WAS SENT BACK; fix this:\n${clipped(a.fixes.trim(), 2000)}` : null,
    a.dropped?.length
      ? `REPAIR: the check dropped these options. Write a complete new set (${EPISODE_TITLE_OPTIONS} titles and the thumbnails) that cites only the claims listed and avoids their faults:\n${a.dropped.map((d) => `- ${d.kind} "${d.text}": ${d.reason}`).join('\n')}`
      : null,
  ]
    .filter((x): x is string => x !== null)
    .join('\n\n');
}

// ── The pays-off check (§10.4) ───────────────────────────────────────────────

/** The costume the Packager designed for an episode's big-reaction thumbnail (COSTUME-2). */
export interface CostumeDesignAsk {
  name: string;
  setting: string | null;
}

/** A stored costume design, read back (null: none, or not one). */
function designAskOf(v: unknown): CostumeDesignAsk | null {
  const d = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return typeof d.name === 'string' && d.name.trim() ? { name: d.name.slice(0, 100), setting: typeof d.setting === 'string' ? d.setting.slice(0, 160) : null } : null;
}

/** A stable number from a text (a design's seed). */
const seedOf = (s: string) => Number.parseInt(createHash('sha256').update(s).digest('hex').slice(0, 8), 16);

/** A title or thumbnail option with the claims it rests on. */
export interface EpisodeOption {
  kind: 'title' | 'thumbnail';
  text: string;
  claimKeys: string[];
  layout?: ThumbnailLayout;
  story?: string;
  mascotPose?: PresenterPoseFile | null;
  /** banner-scene: the key word; banner-scene and big-reaction: the face; big-reaction: the costume (THUMB-1). */
  keyWord?: string | null;
  expression?: PresenterHeadExpression | null;
  /** big-reaction: the library piece the Packager named as the fallback (a key of the channel's costume library). */
  costume?: string | null;
  /** big-reaction: the costume designed for this episode (COSTUME-2): what it is, and its setting and period. */
  costumeDesign?: CostumeDesignAsk | null;
  /** 0: copied from an earlier cut's package; 1: the Packager's call; 2: its repair. */
  round?: number;
}

/** An option with the check's verdict: paysOff false is dropped, never offered. */
export interface CheckedEpisodeOption extends EpisodeOption {
  paysOff: boolean;
  reason: string;
}

/** A claim key as the episode writes it: "S2:C014". */
const episodeClaimKey = (k: string) => k.trim().toUpperCase().replace(/\s+/g, '');
const STORY_CLAIM_KEY = /^S[1-9]\d?:[A-Z0-9][A-Z0-9_.-]*$/;

/** Lower-case, accents stripped, quotes and dashes unified (as the story stage's text matching reads text). */
function normalized(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[‐-―]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}
const wordTokensOf = (s: string) => normalized(s).split(/[^a-z0-9]+/).filter(Boolean);

/** A word without its common endings ("lived", "living" and "lives" are "liv"), so a title may inflect a word the episode says. */
function stemOf(token: string): string {
  let s = token;
  if (s.length > 4 && s.endsWith('ies')) s = `${s.slice(0, -3)}y`;
  else if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith('es')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  if (s.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(s)) s = s.slice(0, -1);
  return s;
}

const MAGNITUDES: Record<string, number> = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, mn: 1e6, billion: 1e9, bn: 1e9, trillion: 1e12 };
/** Numbers written as words. "One" is left out on its own (it is a pronoun as often as a count) and read only after a ten ("twenty-one"). */
const UNIT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEEN_WORDS: Record<string, number> = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TEN_WORDS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUMBER_WORD = `(?:(?:${Object.keys(TEN_WORDS).join('|')})(?:[\\s-](?:${Object.keys(UNIT_WORDS).join('|')}))?|${Object.keys(TEEN_WORDS).join('|')}|${Object.keys(UNIT_WORDS).filter((w) => w !== 'one').join('|')})`;
const FIGURE = new RegExp(
  `([$£€])?\\s?(\\d{1,3}(?:[,.]\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|(?<![\\p{L}\\p{N}])${NUMBER_WORD}(?![\\p{L}\\p{N}]))` +
    `(?:[\\s-]?(hundred)\\b)?(?:[\\s-]?(thousand|million|billion|trillion)\\b|\\s?(bn|mn)\\b|(k|m)\\b)?(\\s?%|\\s?(?:per\\s?cent|percent)\\b)?`,
  'giu',
);
/** The words a figure is written with. */
const FIGURE_WORDS = new Set([...Object.keys(UNIT_WORDS), ...Object.keys(TEEN_WORDS), ...Object.keys(TEN_WORDS), 'hundred', 'thousand', 'million', 'billion', 'trillion']);
/** Money as a figure names it: by its sign, or by the word after it ("2 million pounds"). */
const CURRENCY_SIGNS: Record<string, string> = { $: 'dollar', '£': 'pound', '€': 'euro' };
const CURRENCY_WORDS = new Set(['dollar', 'pound', 'euro', 'franc', 'mark', 'guilder', 'florin', 'yen', 'rupee', 'rouble', 'peso', 'shilling', 'ducat', 'lira']);
function currencyOf(word: string | null | undefined): string | null {
  const w = (word ?? '').toLowerCase().replace(/s$/, '');
  if (w === 'sterling') return 'pound';
  if (w === 'ruble') return 'rouble';
  return CURRENCY_WORDS.has(w) ? w : null;
}

/** A figure as a text says it: its value with its magnitude word multiplied in, whether it is a share, and the words around it. */
interface Figure {
  /** As the text writes it ("$15 billion", "nine"). */
  text: string;
  value: number;
  percent: boolean;
  /** It carries a currency sign, a percent sign or a magnitude word: checked however small it is. */
  unit: boolean;
  /** The currency it is in, by its sign or by the word after it; null: none said. */
  currency: string | null;
  /** The word that follows it ("ships" in "3 ships"): as written, and as its stem; null: none. */
  next: string | null;
  noun: string | null;
  /** The word before it ("killed" in "killed 6"): as written, and as its stem; null: none. */
  before: string | null;
  verb: string | null;
}

const figureKey = (f: Pick<Figure, 'value' | 'percent'>) => `${f.value}${f.percent ? '%' : ''}`;

/** A number as a text writes it: in digits ("5,200" and "5.200" are 5200) or in words ("nine", "twenty-five"). */
function numberOf(raw: string): number {
  if (/^\d/.test(raw)) return Number(/^\d{1,3}(?:[,.]\d{3})+$/.test(raw) ? raw.replace(/[,.]/g, '') : raw.replace(/,/g, ''));
  return raw.toLowerCase().split(/[\s-]+/).reduce((sum, w) => sum + (TEN_WORDS[w] ?? TEEN_WORDS[w] ?? UNIT_WORDS[w] ?? NaN), 0);
}

/**
 * Every figure of a text, in digits or in words. "5,200" and "5.200" are 5200, "1630s" is 1630, "nine" is 9 and
 * "twenty-five" is 25 ("one" alone is no figure: it is a pronoun as often). A magnitude is part of the figure ("$15
 * million" and "fifteen million dollars" are 15000000, never 15; "two hundred thousand" is 200000; "40K" is 40000;
 * "2bn" and "2 mn" are 2 billion and 2 million; "m" counts after a currency sign or before a currency word only, since
 * "12m" is also twelve metres), and so is a percent sign ("50%" and "50 per cent" are a share, never the count 50).
 */
function figuresOf(text: string): Figure[] {
  const out: Figure[] = [];
  for (const m of text.matchAll(FIGURE)) {
    const [, sign, raw = '', hundred, word, spaced, tight, percent] = m;
    const n = numberOf(raw);
    if (!Number.isFinite(n)) continue;
    const after = /^[\s-]*([\p{L}][\p{L}\p{M}'’]*)/u.exec(text.slice(m.index + m[0].length))?.[1] ?? null;
    const before = /([\p{L}][\p{L}\p{M}'’]*)[\s-]*$/u.exec(text.slice(0, m.index))?.[1] ?? null;
    const currency = (sign ? CURRENCY_SIGNS[sign] : null) ?? currencyOf(after);
    const short = (spaced ?? tight ?? '').toLowerCase();
    const abbreviation = short && (short !== 'm' || currency) ? short : null;
    const magnitude = (hundred ? 100 : 1) * (MAGNITUDES[(word ?? abbreviation ?? '').toLowerCase()] ?? 1);
    const stem = (w: string | null) => (w ? stemOf(wordTokensOf(w)[0] ?? '') || null : null);
    out.push({ text: m[0].trim(), value: Number((n * magnitude).toPrecision(12)), percent: !!percent, unit: !!sign || !!percent || magnitude !== 1, currency, next: after, noun: stem(after), before, verb: stem(before) });
  }
  return out;
}

/**
 * The figures of a text that the pays-off check holds a title to, each once: every figure of 10 or more, and a
 * smaller one that carries a currency sign, a percent sign or a magnitude word (a bare small count is too common to
 * check on its own). A magnitude is multiplied in ("$15 million" is "15000000") and a share ends in "%".
 */
export function figuresIn(text: string): string[] {
  return [...new Set(figuresOf(text).filter((f) => f.value >= 10 || f.unit).map(figureKey))];
}

const NOT_NAMES = new Set(['sir', 'lord', 'lady', 'mr', 'mrs', 'ms', 'dr', 'saint']);

/**
 * The names an episode's words know: tokens written with a capital inside a sentence (a sentence's first word could be
 * anything) and never in lower case anywhere (a word also written in lower case is a common word too). Words in
 * capitals (a thumbnail's) say which of them are names only through this list.
 */
export function episodeNames(texts: readonly string[]): Set<string> {
  const capital = new Set<string>();
  const lower = new Set<string>();
  for (const text of texts) {
    for (const sentence of text.split(/(?<=[.!?…:;])\s+|\n+/)) {
      const words = [...sentence.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu)].map((m) => m[0]);
      words.forEach((w, i) => {
        const into = /^\p{Lu}/u.test(w) ? (i > 0 ? capital : null) : /^\p{Ll}/u.test(w) ? lower : null;
        if (into) for (const t of wordTokensOf(w)) into.add(t);
      });
    }
  }
  return new Set([...capital].filter((t) => t.length >= 3 && !/^\d/.test(t) && !lower.has(t) && !NOT_NAMES.has(t)));
}

/** Every word an episode's texts say, in any case (lower-case word tokens). */
export function episodeVocabulary(texts: readonly string[]): Set<string> {
  return new Set(texts.flatMap(wordTokensOf));
}

/**
 * Words that are never a name, whatever their capital: the articles, conjunctions, prepositions, pronouns, auxiliaries,
 * question words and the commonest adverbs. Every other capitalised word of a title has to be a word the episode says.
 */
const NEVER_NAMES = new Set(
  `a an the and or but nor so yet for of in on at to from by with without into onto over under after before between through during
   about against above below up down off out near around across behind beyond along among inside outside toward towards upon within
   who whom whose which what when where why how that this these those there here
   i you he she it we they me him her us them my your his its our their mine yours ours theirs myself himself herself itself themselves
   is are was were be been being am do does did done have has had having will would can could shall should may might must
   not no never ever only just also too very more most less least much many few some any all each every both either neither none
   as if then than because while until since though although whether once now still again away back almost nearly`.split(/\s+/),
);

/**
 * Ordinary words a title opens with: imperatives, indefinite pronouns and sentence adverbs. Sentence case gives a
 * sentence's first word its capital whatever the word is, so one of these at the start of a sentence is never read as
 * a name ("Meet the city…", "Nobody saw…", "Remember when…"). A closed list: any other opening word the episode never
 * says is still read as a name ("Napoleon and the…").
 */
const TITLE_OPENERS = new Set(
  `meet nobody everybody everyone someone somebody anyone anybody nothing something everything anything
   remember imagine picture consider suppose behold watch see look listen think guess forget believe discover witness enter welcome
   introducing beware let take ask tell stop wait come try find
   today tonight yesterday tomorrow meanwhile finally suddenly sometimes somehow somewhere nowhere everywhere maybe perhaps apparently actually really yes please`.split(/\s+/),
);

/** The words next to a figure that say what it counts or what was done ("killed" and "people" in "killed 6 people"): their stems, without the words that say nothing. */
function countedBy(f: Figure): string[] {
  const telling = (word: string | null, stem: string | null) => (word && stem && stem.length >= 3 && !NEVER_NAMES.has(wordTokensOf(word)[0] ?? '') ? [stem] : []);
  return [...telling(f.next, f.noun), ...telling(f.before, f.verb)];
}

/** The words of an option that count towards the channel's limit: runs of letters or digits ("HE-STAYED-ALONE" and "IT/WAS/A/SCAM" are three and four words; "5,200" and "IT'S" are one each). */
const optionWords = (text: string) => (text.replace(/(?<=\p{N})[.,](?=\p{N})/gu, '').replace(/(?<=\p{L})['’](?=\p{L})/gu, '').match(/[\p{L}\p{N}]+/gu) ?? []).length;

/**
 * The deterministic pays-off check (§10.4) of an episode's options against the claims its cut says. An option pays off
 * when (1) it cites at least one claim key; (2) every key resolves to a claim of the cut's stories with verdict
 * ESTABLISHED or PROBABLE; (3) every such claim is cited by a script block of the cut's segments (the stories' narrated
 * scripts and the frame's), so the video says it; and (4) every figure and every name in its words is in the text of
 * the claims it cites.
 *
 * A figure is read in digits or in words ("nine", "two billion"), with its magnitude ("$15 billion" is not "$15
 * million"; "2bn" is 2 billion) and its percent sign; one below 10 is checked when it carries a currency sign, a
 * percent sign or a magnitude word, and a bare one when the claims cited count the same thing, or tell the same deed,
 * with another number ("9 ships" against "3 ships", "killed 9" against "killed 6 people"). A figure in a currency is
 * not sold in another ("2 million dollars" against "2 million pounds"). A name is a word the episode writes as one; in
 * a title also any capitalised word the episode never says at all, in any form (titles are written in sentence case,
 * so a capital marks a name: a person or a place the episode never mentions is never sold), except an ordinary word
 * that opens a sentence (TITLE_OPENERS). A thumbnail's words are drawn in capitals, which say nothing: there only the
 * names the episode knows are checked.
 *
 * A thumbnail must also fit the channel's word count and one of its layouts. An option repeating one that paid off is
 * dropped too (one that repeats a dropped option with the right claims pays off: the repair's natural fix). Everything
 * that fails says why.
 */
export function payoffCheck(options: readonly EpisodeOption[], evidence: EpisodeEvidence, rules: { maxWords: number; layouts: readonly string[] }): CheckedEpisodeOption[] {
  const paid = new Set<string>();
  const vocabulary = evidence.words ?? episodeVocabulary([...evidence.claims.values()].map((c) => c.statement));
  const stems = new Set([...vocabulary].map(stemOf));
  return options.map((o): CheckedEpisodeOption => {
    const keys = [...new Set(o.claimKeys.map(episodeClaimKey).filter(Boolean))];
    const checked = (paysOff: boolean, reason: string): CheckedEpisodeOption => ({ ...o, claimKeys: keys, paysOff, reason });
    const what = o.kind === 'title' ? 'title' : "thumbnail's words";
    const same = `${o.kind}:${o.kind === 'thumbnail' ? `${o.layout}:` : ''}${normalized(o.text)}`;
    if (paid.has(same)) return checked(false, `The same ${o.kind === 'title' ? 'title' : 'thumbnail'} as an earlier option`);
    if (o.kind === 'thumbnail') {
      if (!o.layout || !rules.layouts.includes(o.layout)) return checked(false, `The layout "${o.layout ?? 'none'}" is not one of the channel's (${rules.layouts.join(', ')})`);
      const max = layoutMaxWords(o.layout, rules.maxWords);
      if (optionWords(o.text) > max) return checked(false, max < rules.maxWords ? `${optionWords(o.text)} words: the ${o.layout} layout takes at most ${max}` : `${optionWords(o.text)} words: the channel's thumbnails have at most ${rules.maxWords}`);
      if (optionWords(o.text) < layoutMinWords(o.layout)) return checked(false, `${optionWords(o.text)} word: the ${o.layout} layout takes at least ${layoutMinWords(o.layout)}`);
    }
    if (!keys.length) return checked(false, `The ${what} cite no claim: every title and thumbnail must rest on a verified claim the episode says`);
    const claims: EpisodeClaim[] = [];
    for (const key of keys) {
      if (!STORY_CLAIM_KEY.test(key)) return checked(false, `"${key}" is not a claim key of the episode (they name their story: S2:C014)`);
      const c = evidence.claims.get(key);
      if (!c) return checked(false, `It cites ${key}, which is no claim of the cut's stories`);
      if (!PAYS_OFF_VERDICTS.includes(c.verdict)) return checked(false, `It cites ${key}, which the research marks ${c.verdict}: only an ESTABLISHED or PROBABLE claim can be sold`);
      if (!c.said) return checked(false, `It cites ${key}, which the episode never says: no script block of the cut's segments cites it`);
      claims.push(c);
    }
    const source = claims.map((c) => c.statement).join('\n');
    const cited = `(${keys.join(', ')})`;

    // Figures: each with its magnitude and percent sign; a small bare count against the same thing counted in the claims.
    const sourceFigures = figuresOf(source);
    const said = new Set(sourceFigures.map(figureKey));
    for (const f of figuresOf(o.text)) {
      if (f.value >= 10 || f.unit) {
        if (!said.has(figureKey(f))) return checked(false, `It says ${f.text}, which is in none of the claims it cites ${cited}${f.unit ? ': a figure is read with its magnitude (million, billion) and its percent sign' : ''}`);
      } else {
        // A bare small count: against the same thing counted, or the same deed told, in the claims.
        // A year in a claim counts nothing ("In February 1637 tulip prices…" is no count of tulips).
        const counts = sourceFigures.filter((x) => !x.unit && !/^(?:1\d|20)\d\d$/.test(x.text));
        const shared = countedBy(f).find((w) => counts.some((x) => countedBy(x).includes(w)));
        const counted = shared ? counts.filter((x) => countedBy(x).includes(shared)) : [];
        const withWord = (x: Figure) => (x.noun === shared ? `${x.text} ${x.next}` : `${x.before} ${x.text}`);
        if (shared && !counted.some((x) => x.value === f.value)) return checked(false, `It says ${withWord(f)} where the claims it cites ${cited} say ${withWord(counted[0]!)}`);
      }
      // Money: the same figure in another currency than every claim cited gives it in is another figure.
      if (f.currency) {
        const same = sourceFigures.filter((x) => figureKey(x) === figureKey(f));
        const inWords = (x: Figure) => (currencyOf(x.next) ? `${x.text} ${x.next}` : x.text);
        if (same.length && same.every((x) => x.currency && x.currency !== f.currency)) return checked(false, `It says ${inWords(f)} where the claims it cites ${cited} say ${inWords(same[0]!)}: the currency is part of the figure`);
      }
    }

    // Names: one the episode knows must be in the claims cited; in a title, a capitalised word the episode never says is a name it never says.
    const sourceWords = new Set(wordTokensOf(source));
    const missingName = wordTokensOf(o.text).find((t) => evidence.names.has(t) && !sourceWords.has(t));
    if (missingName) return checked(false, `It names "${missingName}", who or which is in none of the claims it cites ${cited}`);
    if (o.kind === 'title') {
      for (const m of o.text.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu)) {
        const word = m[0];
        if (!/^\p{Lu}/u.test(word)) continue;
        // An ordinary word that opens a sentence has its capital from sentence case alone.
        const opens = /(?:^|[.!?:;…]\s+|[—–]\s*)["'“‘(]*$/u.test(o.text.slice(0, m.index));
        if (opens && TITLE_OPENERS.has(word.toLowerCase())) continue;
        // A number in words is a figure, checked above as one ("Forty thousand investors").
        if (word.toLowerCase().split('-').every((w) => FIGURE_WORDS.has(w))) continue;
        const unsaid = wordTokensOf(word).find((t) => t.length >= 3 && !/^\d/.test(t) && !NEVER_NAMES.has(t) && !NOT_NAMES.has(t) && !sourceWords.has(t) && !vocabulary.has(t) && !stems.has(stemOf(t)));
        if (unsaid) return checked(false, `It names "${unsaid}", which the episode never says: a capitalised word in a title is read as a name (write titles in sentence case)`);
      }
    }
    paid.add(same);
    return checked(true, `It rests on ${keys.join(', ')}, which the episode says`);
  });
}

/** The options a package offers: the titles that pay off (at most five, first come first) and per layout the thumbnail that pays off, else the first that does not (so the owner sees why). */
function offered(checked: readonly CheckedEpisodeOption[], layouts: readonly ThumbnailLayout[]) {
  const titles = checked.filter((o) => o.kind === 'title' && o.paysOff).slice(0, EPISODE_TITLE_OPTIONS);
  const thumbs = layouts.flatMap((layout) => {
    const of = checked.filter((o) => o.kind === 'thumbnail' && o.layout === layout);
    const pick = of.find((o) => o.paysOff) ?? of[0];
    return pick ? [pick] : [];
  });
  return { titles, thumbs };
}

/**
 * Why a package of these options falls short of FINAL (§9.4: fewer than two titles or no thumbnail left), else null.
 * `minTitles`: one for an episode published under the title it opens on (SW-033), which is its only title.
 */
function shortOf(titles: number, thumbnails: number, minTitles: number = EPISODE_MIN_TITLES): string | null {
  const why = [titles < minTitles ? `${titles === 0 ? 'no title' : titles === 1 ? 'one title' : `${titles} titles`} left (at least ${minTitles} are needed)` : null, thumbnails === 0 ? 'no thumbnail left' : null].filter((x): x is string => !!x);
  return why.length ? `After the pays-off check the package has ${why.join(' and ')}` : null;
}

/**
 * The FINAL pre-check's packaging rule (§9.4): why an episode's package cannot go to FINAL (fewer than two titles, or
 * no thumbnail, left after the pays-off check), else null. With the title the episode opens on (SW-033), that title
 * is the package's one title, and only a thumbnail can be missing.
 */
export function episodePackageShortfall(pkg: Pick<VideoPackageView, 'titles' | 'thumbnails'>, spokenTitle: string | null = null): string | null {
  return shortOf(spokenTitle ? (pkg.titles.includes(spokenTitle) ? 1 : 0) : pkg.titles.length, pkg.thumbnails.filter((t) => t.paysOff === true).length, spokenTitle ? 1 : EPISODE_MIN_TITLES);
}

// ── The spoken title (SW-033) ────────────────────────────────────────────────

/** Why the title an episode opens on is offered without the pays-off check: it is the theme the owner approved. */
export const SPOKEN_TITLE_REASON = "The episode's title, read aloud as it opens: the theme the owner approved at Gate 1 (SW-033)";

/** The title an episode's package records as spoken (pay_off_check.episode.spokenTitle), else null. */
export function spokenTitleOf(payOffCheck: unknown): string | null {
  const t = recordOf(recordOf(payOffCheck).episode).spokenTitle;
  return typeof t === 'string' && t.trim() ? t : null;
}

/** The same title, but for spacing. */
export const sameTitle = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/** Why another title than the spoken one is refused (409), in plain words. */
export function spokenTitleConflict(spoken: string, asked: string): string {
  return `The episode opens on its title, read aloud: "${spoken}". It is published under that title, so it cannot go out as "${clipped(asked.trim(), 100)}": leave the title as it is`;
}

const spokenTitleOption = (title: string): CheckedEpisodeOption => ({ kind: 'title', text: title, claimKeys: [], round: 0, paysOff: true, reason: SPOKEN_TITLE_REASON });
const notOfferedReason = (spoken: string, o: CheckedEpisodeOption) => `Not offered: the episode opens on its title, "${spoken}", and is published under it${o.paysOff ? '' : ` (the check also dropped it: ${o.reason})`}`;

/** An option as an episode's package stores it (video_packages.pay_off_check.items), with its claim keys. */
export interface StoredEpisodeOption {
  kind: 'title' | 'thumbnail';
  text: string;
  paysOff: boolean;
  reason: string;
  claimKeys: string[];
  layout: ThumbnailLayout | null;
  story: string | null;
  mascotPose: PresenterPoseFile | null;
  /** THUMB-1's choices for its layouts (absent: none, or stored before them). */
  keyWord?: string | null;
  expression?: PresenterHeadExpression | null;
  costume?: string | null;
  costumeDesign?: CostumeDesignAsk | null;
  round: number;
  /**
   * What each claim key was when the package was made: the research claim's row and its story's project. Keys are
   * positional, so a later cut finds an option's claims again by these (empty for a key that resolved to no claim).
   */
  claimRefs: { key: string; claimId: string; storyProjectId: string }[];
}

/** Every option an episode's package was offered, with its claim keys and verdict (for the FINAL digest: titles, thumbnail texts and layouts, their claim keys and the drops). */
export function episodePackageOptions(payOffCheck: unknown): StoredEpisodeOption[] {
  const items = (payOffCheck && typeof payOffCheck === 'object' && Array.isArray((payOffCheck as { items?: unknown }).items) ? (payOffCheck as { items: unknown[] }).items : []) as unknown[];
  return items.flatMap((x): StoredEpisodeOption[] => {
    const i = (x ?? {}) as Record<string, unknown>;
    if ((i.kind !== 'title' && i.kind !== 'thumbnail') || typeof i.text !== 'string' || typeof i.paysOff !== 'boolean' || !Array.isArray(i.claimKeys)) return [];
    return [
      {
        kind: i.kind,
        text: i.text,
        paysOff: i.paysOff,
        reason: typeof i.reason === 'string' ? i.reason : '',
        claimKeys: i.claimKeys.filter((k): k is string => typeof k === 'string'),
        layout: (THUMBNAIL_LAYOUTS as readonly unknown[]).includes(i.layout) ? (i.layout as ThumbnailLayout) : null,
        story: typeof i.story === 'string' ? i.story : null,
        mascotPose: (PRESENTER_POSE_FILES as readonly unknown[]).includes(i.mascotPose) ? (i.mascotPose as PresenterPoseFile) : null,
        ...(typeof i.keyWord === 'string' ? { keyWord: i.keyWord } : {}),
        ...((PRESENTER_HEAD_EXPRESSIONS as readonly unknown[]).includes(i.expression) ? { expression: i.expression as PresenterHeadExpression } : {}),
        ...(typeof i.costume === 'string' && COSTUME_KEY.test(i.costume) ? { costume: i.costume } : {}),
        ...(designAskOf(i.costumeDesign) ? { costumeDesign: designAskOf(i.costumeDesign) } : {}),
        round: typeof i.round === 'number' ? i.round : 1,
        claimRefs: (Array.isArray(i.claimRefs) ? i.claimRefs : []).map(recordOf).flatMap((r) => (typeof r.key === 'string' && typeof r.claimId === 'string' && typeof r.storyProjectId === 'string' ? [{ key: r.key, claimId: r.claimId, storyProjectId: r.storyProjectId }] : [])),
      },
    ];
  });
}

const storedOption = (o: CheckedEpisodeOption, claims: ReadonlyMap<string, EpisodeClaim>): StoredEpisodeOption => ({
  kind: o.kind,
  text: o.text,
  paysOff: o.paysOff,
  reason: o.reason,
  claimKeys: o.claimKeys,
  layout: o.layout ?? null,
  story: o.story ?? null,
  mascotPose: o.mascotPose ?? null,
  ...(o.keyWord ? { keyWord: o.keyWord } : {}),
  ...(o.expression ? { expression: o.expression } : {}),
  ...(o.costume ? { costume: o.costume } : {}),
  ...(o.costumeDesign ? { costumeDesign: o.costumeDesign } : {}),
  round: o.round ?? 1,
  claimRefs: o.claimKeys.flatMap((key) => {
    const c = claims.get(key);
    return c?.id && c.storyProjectId ? [{ key, claimId: c.id, storyProjectId: c.storyProjectId }] : [];
  }),
});

// ── The evidence ─────────────────────────────────────────────────────────────

const recordOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const frameMetaOf = (content: unknown) => {
  const parsed = EpisodeScriptMeta.safeParse(recordOf(content).episode);
  return parsed.success ? parsed.data : null;
};

/**
 * What an episode's cut says (§10.4 rule 3), read from its running order: each story segment's narrated script (its
 * render's narration; else the version the frame was written against; else the story's newest approved script), the
 * frame script of the cut's running order, every claim their blocks cite (keyed by story: "S2:C014"), the other
 * claims of the same dossiers (known, not said), the names their words know and every word they say.
 */
export async function loadEpisodeEvidence(db: Database, cut: { episodeId: string; orderVersion: number }, frameProjectId: string): Promise<EpisodeMaterial> {
  const segments = await db.episodeSegment.findMany({
    where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion },
    orderBy: { position: 'asc' },
    include: { storyProject: { select: { title: true } }, animationRender: { select: { voiceAssemblyId: true, report: true, assetId: true } } },
  });
  const storySegments = segments.filter((s) => s.role === 'STORY' && s.storyProjectId);
  // The frame script of the cut's running order (else the newest approved one).
  const frames = await db.script.findMany({ where: { projectId: frameProjectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, content: true } });
  const frame = frames.find((f) => frameMetaOf(f.content)?.orderVersion === cut.orderVersion) ?? frames[0] ?? null;
  const meta = frame ? frameMetaOf(frame.content) : null;

  const assemblies = await db.voiceAssembly.findMany({ where: { id: { in: storySegments.flatMap((s) => (s.animationRender?.voiceAssemblyId ? [s.animationRender.voiceAssemblyId] : [])) } }, select: { id: true, scriptId: true } });
  const stories: EpisodeStoryMaterial[] = [];
  for (const s of storySegments) {
    const narrated = assemblies.find((a) => a.id === s.animationRender?.voiceAssemblyId)?.scriptId;
    // The frame's record of the story, by its project: its key there is its place in the frame's own running order.
    const framed = meta?.stories.find((x) => x.projectId === s.storyProjectId);
    const written = framed?.scriptId;
    const scriptId = narrated ?? written ?? (await db.script.findFirst({ where: { projectId: s.storyProjectId!, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } }))?.id ?? null;
    const payoff = framed?.payoff ?? [];
    stories.push({ key: s.segmentKey, projectId: s.storyProjectId!, title: s.storyProject?.title ?? s.segmentKey, assetId: s.assetId ?? s.animationRender?.assetId ?? null, report: s.animationRender?.report ?? null, scriptId, claims: [], payoff: payoff.map((k) => `${s.segmentKey}:${k}`.toUpperCase()) });
  }

  const scriptIds = [...stories.flatMap((s) => (s.scriptId ? [s.scriptId] : [])), ...(frame ? [frame.id] : [])];
  const cited = scriptIds.length ? await db.scriptBlockClaim.findMany({ where: { block: { scriptId: { in: scriptIds } } }, select: { claimId: true, claim: { select: { dossierId: true } } } }) : [];
  const said = new Set(cited.map((c) => c.claimId));
  const dossierIds = [...new Set(cited.map((c) => c.claim.dossierId))];
  const rows = dossierIds.length
    ? await db.researchClaim.findMany({ where: { dossierId: { in: dossierIds } }, orderBy: [{ sortOrder: 'asc' }, { claimKey: 'asc' }], select: { id: true, claimKey: true, statement: true, verdict: true, dossier: { select: { projectId: true } } } })
    : [];
  const storyOf = new Map(stories.map((s) => [s.projectId, s.key]));
  const claims = new Map<string, EpisodeClaim>();
  for (const r of rows) {
    const story = storyOf.get(r.dossier.projectId);
    if (!story) continue;
    const key = `${story}:${r.claimKey}`.toUpperCase();
    const seen = claims.get(key);
    // Two dossier versions with the same key: the one the episode says.
    if (seen?.said && !said.has(r.id)) continue;
    claims.set(key, { key, statement: r.statement, verdict: r.verdict, said: said.has(r.id), id: r.id, storyProjectId: r.dossier.projectId });
  }
  for (const s of stories) s.claims = [...claims.values()].filter((c) => c.said && PAYS_OFF_VERDICTS.includes(c.verdict) && c.key.startsWith(`${s.key}:`));

  const blocks = scriptIds.length ? await db.scriptBlock.findMany({ where: { scriptId: { in: scriptIds } }, orderBy: { sortOrder: 'asc' }, select: { scriptId: true, blockKey: true, text: true } }) : [];
  const coldOpenSeq = meta?.parts.find((p) => p.key === 'COLD_OPEN')?.seq;
  const coldOpen = frame && coldOpenSeq !== undefined ? blocks.filter((b) => b.scriptId === frame.id && b.blockKey.split('.')[0] === String(coldOpenSeq)).map((b) => b.text).join(' ') : '';
  // What the episode says: its claims and its scripts' words. Not the stories' titles: a title in Title Case would teach
  // its common words ("Who", "Knew") as names, and an honest option using one would be dropped.
  const texts = [...rows.map((r) => r.statement), ...blocks.map((b) => b.text)];
  return { claims, names: episodeNames(texts), words: episodeVocabulary(texts), stories, coldOpen, frameScriptId: frame?.id ?? null, openingTitle: meta?.opening?.title ?? null };
}

// ── Chapters and description (§10.2) ─────────────────────────────────────────

/** The chapter that opens an episode that opens on its title (SW-033): the title flash and the intro, from 0:00. */
export const OPENING_CHAPTER_TITLE = 'Intro';

/**
 * An episode's chapters as YouTube gets them: from the cut's (one per story, plus the cold open, the introduction and
 * the conclusion), a transition folded into the story after it (that story's chapter starts where the transition does,
 * so a 5–15 s bridge never makes a chapter too short; one with no story after it folds into the one before), then
 * YouTube's rules (from 0:00, at least three, at least ten seconds each). An episode that opens on its title
 * (`opening` TITLE_FLASH, SW-033) has one opening chapter, "Intro" at 0:00, for the title flash and the intro.
 */
export function episodeChapters(chapters: readonly { startMs: number; title: string; segmentKey: string }[], durationMs: number, opening: OpeningStyle = 'TEASER'): { startMs: number; title: string }[] {
  const sorted = [...chapters].sort((a, b) => a.startMs - b.startMs);
  const folded: { startMs: number; title: string }[] = [];
  let bridge: number | null = null;
  for (const c of sorted) {
    if (/^T\d+$/.test(c.segmentKey)) {
      bridge ??= c.startMs;
      continue;
    }
    if (opening === 'TITLE_FLASH' && (c.segmentKey === 'COLD_OPEN' || c.segmentKey === 'INTRO')) {
      if (!folded.some((x) => x.title === OPENING_CHAPTER_TITLE && x.startMs === 0)) folded.push({ startMs: 0, title: OPENING_CHAPTER_TITLE });
      continue;
    }
    folded.push({ startMs: /^S\d+$/.test(c.segmentKey) && bridge !== null ? bridge : c.startMs, title: c.title });
    bridge = null;
  }
  return youtubeChapters(folded, durationMs);
}

/** `s` shortened to at most `maxBytes` of UTF-8 at the end of a word, with an ellipsis ('' when nothing of it fits). */
function shortenedTo(s: string, maxBytes: number): string {
  if (Buffer.byteLength(s, 'utf8') <= maxBytes) return s;
  // The ellipsis takes three bytes of the budget.
  const cutAt = ytCutBytes(s, maxBytes - 3);
  const kept = (cutAt.replace(/\s+\S*$/, '') || cutAt).trimEnd();
  return kept ? `${kept}…` : '';
}

/**
 * The episode's description: the lead, the summary, the chapters, the sources grouped under each story's title, the
 * music credits, the fiction note and the channel's disclosure line.
 *
 * KI-930: every piece is cleaned as the platform takes it (a source titled "Home > History" refused the whole upload,
 * with the text frozen at approval), and it is fitted in UTF-8 bytes, which is what the platform's limit counts (curly
 * quotes and dashes take three each). The tail always goes out whole: the music credits (a licence asks for them), the
 * fiction note and the disclosure line. What gives way is, in order: source lines, then the summary, then the lead,
 * then the chapters (review: with the chapters gone the summary is kept, shortened to the room the lead leaves).
 */
export function composeEpisodeDescription(
  a: { lead: string; summary: string; chapters: { startMs: number; title: string }[]; sources: { story: string; lines: string[] }[]; music: string[]; fiction: string[] },
  publishing: Pick<ChannelPublishing, 'disclosureLine'>,
): string {
  const max = YT_DESCRIPTION_MAX_BYTES;
  const size = (s: string) => Buffer.byteLength(s, 'utf8');
  const lines = (xs: readonly string[]) => xs.map(ytLine).filter((x) => x);
  const joined = (parts: (string | null)[]) => parts.filter((x): x is string => !!x).join('\n\n');
  const lead = ytText(a.lead);
  const summary = ytText(a.summary);
  const chapters = a.chapters.length ? `Chapters\n${a.chapters.map((c) => `${clock(c.startMs)} ${ytLine(c.title)}`).join('\n')}` : null;
  const { tail } = descriptionTail(a, publishing);
  const sources = (perStory: number) => {
    const groups = a.sources.map((g) => ({ story: ytLine(g.story), lines: lines(g.lines).slice(0, perStory) })).filter((g) => g.lines.length);
    return groups.length ? `Sources\n${groups.map((g) => `${g.story}\n${g.lines.map((s) => `- ${s}`).join('\n')}`).join('\n\n')}` : null;
  };
  // Fewer sources per story (then none) until it fits what the upload sends (4,900 bytes); never a line cut in half.
  for (let n = 5; n >= 0; n--) {
    const text = joined([lead, summary, chapters, sources(n), tail]);
    if (size(text) <= max) return text;
  }
  // Still too long with no source: the tail is reserved first and the summary is shortened to the room that is left
  // (a cut from the end, as before, dropped the credits and the disclosure line). The two bytes are a blank line.
  const room = (...kept: (string | null)[]) => max - size(joined([...kept, tail])) - 2;
  if (room(lead, chapters) >= 0) return joined([lead, shortenedTo(summary, room(lead, chapters)), chapters, tail]);
  // Not even the lead and the chapters fit before the tail: the lead is shortened too, and after it the chapters go.
  if (room(chapters) >= 0) return joined([shortenedTo(lead, room(chapters)), chapters, tail]);
  // The chapters went: the lead whole and the summary in the room it leaves, where the lead fits.
  if (room(lead) >= 0) return joined([lead, shortenedTo(summary, room(lead)), tail]);
  return joined([shortenedTo(lead, room()), tail]);
}

// ── Scheduling (§10.5) ───────────────────────────────────────────────────────

const HOUR = 3_600_000;
/** The proposal's rule: at least this long ahead, at least this long after the channel's last publication, at this hour (UTC). */
export const SCHEDULE_RULE = { aheadMs: 48 * HOUR, afterLastMs: 72 * HOUR, hourUtc: 17 } as const;

/** A proposed publishing date (video_packages.schedule_proposal), confirmed or edited at Gate 2. */
export interface ScheduleProposal {
  publishAt: string;
  rule: string;
}

/** An episode cut's package as Gate 2 shows it: the package's view with what an episode adds. */
export interface EpisodePackageView extends VideoPackageView {
  episodeCutId: string;
  /** The proposed publishing date as of the reading (null: the cut is gone). Gate 2 sends a date explicitly: without one an approval publishes as soon as the upload ends. */
  scheduleProposal: ScheduleProposal | null;
  /** Why the package cannot go to FINAL (fewer than two titles, or no thumbnail, left after the pays-off check), else null. */
  shortfall: string | null;
  /**
   * SW-033: the title the episode opens on, read aloud (null: it opens on a teaser). The package's one title: Gate 2
   * shows it fixed, and any other title is refused (409), so the published title is always the spoken one. Optional
   * for views built elsewhere; forEpisodeCut always sets it.
   */
  spokenTitle?: string | null;
}

/**
 * The proposed publishing date (§10.5, deterministic): the earliest 17:00 UTC that is at least 48 h after `now` and at
 * least 72 h after the channel's last publication (its last scheduled, uploading, waiting or published video's public
 * time). The profile has no timezone or slot settings.
 */
export function proposeSchedule(channel: { lastPublishAt: Date | null }, now: Date): ScheduleProposal {
  const earliest = Math.max(now.getTime() + SCHEDULE_RULE.aheadMs, channel.lastPublishAt ? channel.lastPublishAt.getTime() + SCHEDULE_RULE.afterLastMs : -Infinity);
  const day = new Date(earliest);
  let at = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), SCHEDULE_RULE.hourUtc);
  if (at < earliest) at += 24 * HOUR;
  const last = channel.lastPublishAt ? `, and at least 72 h after the channel's last publication (${channel.lastPublishAt.toISOString()})` : ' (the channel has no publication yet)';
  return { publishAt: new Date(at).toISOString(), rule: `The earliest ${SCHEDULE_RULE.hourUtc}:00 UTC at least 48 h ahead${last}` };
}

/** When the channel's last publication goes (or went) public: its publish time, else its upload, else its approval; null: none. */
export async function lastChannelPublishAt(db: Database, channelId: string): Promise<Date | null> {
  const rows = await db.publication.findMany({ where: { channelId, status: { in: ['SCHEDULED', 'UPLOADING', 'WAITING', 'PUBLISHED'] } }, select: { publishAt: true, uploadedAt: true, createdAt: true } });
  const times = rows.map((r) => (r.publishAt ?? r.uploadedAt ?? r.createdAt).getTime());
  return times.length ? new Date(Math.max(...times)) : null;
}

// ── Episode thumbnails (§10.3) ───────────────────────────────────────────────

/** What an episode thumbnail is drawn from (§10.3). */
export interface EpisodeThumbnailInput {
  layout: ThumbnailLayout;
  /** The story's key art (a frame of its own video), or null: the channel's background colour. */
  keyArt: Uint8Array | null;
  /** The presenter's pose as its approved vector file (the registered SVG's bytes, exactly), or null: no presenter. */
  mascotPose: Uint8Array | null;
  text: string;
}

export interface EpisodeThumbnail {
  png: Uint8Array;
  /** Where the presenter was drawn and whether with the sticker halo (null: not drawn). */
  mascot: { left: number; top: number; width: number; height: number; halo: boolean } | null;
}

/** A condensed display face (Bebas Neue) sets about half an em per capital; anything else is measured as a heavy sans. */
const capWidth = (family: string) => (/bebas/i.test(family) ? 0.5 : 0.84);
const weightOf = (family: string) => (/bebas/i.test(family) ? 400 : 900);

/** The words as outlined text in a box (as big as fit), with the channel's accent bar above them. */
function episodeWords(lines: readonly string[], box: { x0: number; x1: number; y0: number; y1: number }, style: ThumbStyle, maxSize: number, align: 'left' | 'center'): string {
  const longest = Math.max(...lines.map((l) => [...l].length), 1);
  const bar = style.accent ? 1 : 0;
  const size = Math.max(40, Math.min(maxSize, Math.floor((box.x1 - box.x0 - 20) / (longest * capWidth(style.fontFamily))), Math.floor((box.y1 - box.y0) / (lines.length * 1.05 + bar * 0.3))));
  const block = lines.length * size * 1.05 + bar * size * 0.3;
  const top = (box.y0 + box.y1) / 2 - block / 2 + bar * size * 0.3;
  const x = align === 'left' ? box.x0 : Math.round((box.x0 + box.x1) / 2);
  const anchor = align === 'left' ? 'start' : 'middle';
  const text = lines
    .map((l, i) => `<text x="${x}" y="${Math.round(top + size * 0.85 + i * size * 1.05)}" text-anchor="${anchor}" font-family="${xml(style.fontFamily)}" font-weight="${weightOf(style.fontFamily)}" font-size="${size}" fill="${style.textFill}" stroke="${style.textStroke}" stroke-width="${Math.round(size / 9)}" paint-order="stroke" stroke-linejoin="round">${xml(l)}</text>`)
    .join('');
  if (!style.accent) return text;
  const width = Math.max(120, Math.round(Math.min(box.x1 - box.x0, longest * capWidth(style.fontFamily) * size) * 0.45));
  const height = Math.max(10, Math.round(size * 0.1));
  const left = align === 'left' ? box.x0 : Math.round(x - width / 2);
  return `<rect x="${left}" y="${Math.round(top - height - size * 0.12)}" width="${width}" height="${height}" fill="${style.accent}"/>${text}`;
}

/**
 * An episode thumbnail, 1280×720 (§10.3), in one of three layouts:
 * - subject-dominant: the story's key art full-bleed, the words big across its lower part;
 * - mascot-reaction: the key art on the left two-thirds, the presenter's pose on the right, rasterised from its vector
 *   file at 720 px;
 * - character-side: the key art, the words on the left, the presenter small in the opposite corner.
 * The words in the channel's thumbnail font and colours (thumbLines' line breaks) with its accent bar; the presenter
 * with the sticker halo where the backdrop behind it is near-black (SW-013).
 */
export async function composeEpisodeThumbnail(a: EpisodeThumbnailInput, style: ThumbStyle = HISTORY_ECONOMICS_PROFILE.thumbnail): Promise<EpisodeThumbnail> {
  const { width: W, height: H } = THUMB;
  const artWidth = a.layout === 'mascot-reaction' ? Math.round((W * 2) / 3) : W;
  const lines = thumbLines(a.text);
  // The backdrop: the key art a little dimmed and richer (so the figure and the words pop), the background elsewhere.
  const under: OverlayOptions[] = [];
  if (a.keyArt) under.push({ input: await sharp(a.keyArt).resize(artWidth, H, { fit: 'cover' }).modulate({ brightness: 0.85, saturation: 1.1 }).png().toBuffer(), left: 0, top: 0 });
  // A shade where the words go.
  if (a.layout === 'character-side') under.push(svgLayer(`<defs><linearGradient id="shade" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity="0.65"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient></defs><rect x="0" y="0" width="${Math.round(W * 0.62)}" height="${H}" fill="url(#shade)"/>`));
  else {
    const shadeTop = Math.round(H * 0.42);
    under.push(svgLayer(`<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.65"/></linearGradient></defs><rect x="0" y="${shadeTop}" width="${artWidth}" height="${H - shadeTop}" fill="url(#shade)"/>`));
  }
  const backdrop = await sharp({ create: { width: W, height: H, channels: 3, background: style.background } }).composite(under).png().toBuffer();

  const over: OverlayOptions[] = [];
  let mascot: EpisodeThumbnail['mascot'] = null;
  if (a.mascotPose && a.layout !== 'subject-dominant') {
    // The pose's whole canvas at 720 px (mascot-reaction) or about half the frame (character-side), the halo computed on it.
    const canvas = await rasterisedVector(a.mascotPose, a.layout === 'mascot-reaction' ? H : Math.round(H * 0.56));
    const withHalo = await haloed(canvas.data, canvas.width, canvas.height);
    const box = await opaqueBox(withHalo);
    let plain = await sharp(canvas.data).extract(box).png().toBuffer();
    let ringed = await sharp(withHalo).extract(box).png().toBuffer();
    let [w, h] = [box.width, box.height];
    const room = a.layout === 'mascot-reaction' ? W - artWidth - 24 : Math.round(W * 0.34);
    if (w > room || h > H) {
      const k = Math.min(room / w, H / h);
      [w, h] = [Math.max(1, Math.floor(w * k)), Math.max(1, Math.floor(h * k))];
      plain = await sharp(plain).resize(w, h).png().toBuffer();
      ringed = await sharp(ringed).resize(w, h).png().toBuffer();
    }
    const left = a.layout === 'mascot-reaction' ? artWidth + Math.round((W - artWidth - w) / 2) : W - w - 24;
    const top = H - h;
    const behind = await sharp(backdrop).extract({ left, top, width: w, height: h }).ensureAlpha().raw().toBuffer();
    const halo = meanLuma(behind) <= STICKER_HALO.nearBlackLuma;
    over.push({ input: halo ? ringed : plain, left, top });
    mascot = { left, top, width: w, height: h, halo };
  }
  const words =
    a.layout === 'subject-dominant'
      ? episodeWords(lines, { x0: 40, x1: W - 40, y0: Math.round(H * 0.5), y1: H - 28 }, style, 230, 'center')
      : a.layout === 'mascot-reaction'
        ? episodeWords(lines, { x0: 40, x1: artWidth - 28, y0: Math.round(H * 0.44), y1: H - 28 }, style, 200, 'left')
        : episodeWords(lines, { x0: 44, x1: (mascot ? mascot.left : W) - 36, y0: 56, y1: H - 56 }, style, 210, 'left');
  over.push(svgLayer(words));
  return { png: new Uint8Array(await sharp(backdrop).composite(over).png().toBuffer()), mascot };
}

// ── Key art ──────────────────────────────────────────────────────────────────

/**
 * Where a story's key art is taken from its video: the middle of the scene its look review scored highest (the
 * earliest of equals) among those that end before its last fifth (its payoff); without scores, a third of the way in.
 */
export function keyArtMoment(report: unknown): { atMs: number; sceneId: string | null; score: number | null } {
  const r = recordOf(report);
  const list = (Array.isArray(recordOf(r.scenes).list) ? (recordOf(r.scenes).list as unknown[]) : []).map(recordOf).filter((s) => typeof s.id === 'string' && typeof s.startMs === 'number' && typeof s.endMs === 'number' && (s.endMs as number) > (s.startMs as number)) as { id: string; startMs: number; endMs: number }[];
  const duration = typeof r.durationMs === 'number' && r.durationMs > 0 ? r.durationMs : Math.max(0, ...list.map((s) => s.endMs));
  const scores = new Map(((Array.isArray(recordOf(r.look).scenes) ? recordOf(r.look).scenes : []) as unknown[]).map(recordOf).filter((s) => typeof s.id === 'string' && typeof s.score === 'number').map((s) => [s.id as string, s.score as number]));
  let best: { id: string; startMs: number; endMs: number; score: number } | null = null;
  for (const s of [...list].sort((x, y) => x.startMs - y.startMs)) {
    const score = scores.get(s.id);
    if (score === undefined || s.endMs > duration * KEY_ART_BEFORE) continue;
    if (!best || score > best.score) best = { ...s, score };
  }
  if (best) return { atMs: Math.round((best.startMs + best.endMs) / 2), sceneId: best.id, score: best.score };
  return { atMs: Math.round(duration / 3), sceneId: null, score: null };
}

const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';

/** One full-size frame of a video at a time, as PNG bytes. */
async function videoFrame(video: string, atMs: number, out: string): Promise<Uint8Array> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegBin(), ['-hide_banner', '-v', 'error', '-y', '-ss', (atMs / 1000).toFixed(3), '-i', video, '-frames:v', '1', out], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-2).join(' ')}`))));
  });
  return new Uint8Array(await readFile(out));
}

const sha256Hex = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** The Packager's answer as options: the titles, then the thumbnails. Exported for its test. */
export function optionsOf(out: EpisodePackageOutput, round: number): EpisodeOption[] {
  return [
    // KI-930: a title is offered as the platform takes it (no `<` or `>`): what is checked and approved is what goes.
    ...out.titles.flatMap((t): EpisodeOption[] => (ytTitle(t.text) ? [{ kind: 'title', text: ytTitle(t.text), claimKeys: t.claimKeys, round }] : [])),
    ...out.thumbnails.map((t): EpisodeOption => ({ kind: 'thumbnail', text: t.text, claimKeys: t.claimKeys, layout: t.layout, story: t.story.trim().toUpperCase(), mascotPose: t.mascotPose, keyWord: t.keyWord ?? null, expression: t.expression ?? null, costume: t.costume ?? null, costumeDesign: t.costumeDesign ?? null, round })),
  ];
}
