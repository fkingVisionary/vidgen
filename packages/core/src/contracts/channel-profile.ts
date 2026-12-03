import { z } from 'zod';
import { DEFAULT_MASTER_LANGUAGE, LANGUAGE_CODES } from '../languages.ts';
import { IDEA_SCORE_WEIGHTS } from './studio.ts';

/**
 * Channel profiles (Stage 2A of the multi-channel foundation): what makes one
 * channel's videos its own — identity and audience, formats and commissioning,
 * narrative, voice, visual style, brand assets, thumbnails, production limits,
 * quality notes and publishing — as one validated document stored with every
 * style guide version. It is versioned with the guide, so a production pinned
 * to a guide version keeps that version's profile until someone moves it on.
 *
 * Every field has a default, and the defaults are the History & Economics
 * channel as the pipeline makes it today: ChannelProfile.parse({}) is that
 * channel, and a guide version stored before profiles existed reads as it.
 * Where a default restates a value the code already used (the idea score
 * weights, the research focus areas, the thumbnail colours, the publishing
 * settings), that code reads it from here, so the two cannot drift apart.
 *
 * Sections are strict: a misspelt field is an error, never a silent default.
 */

const Text = (max: number) => z.string().trim().min(1).max(max);
/** A lower-case kebab key ("history-economics", "interest", "mascot-master"). */
const Key = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, 'a lower-case kebab key').max(60);
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a colour as #rrggbb');
const unique = (xs: readonly string[]) => new Set(xs).size === xs.length;

// ── Identity ─────────────────────────────────────────────────────────────────

/** A recurring presenter (a mascot or host): a character of the channel's cast library. */
export const ChannelPresenter = z.strictObject({
  castKey: Key,
  name: Text(80),
});
export type ChannelPresenter = z.infer<typeof ChannelPresenter>;

export const ChannelIdentity = z.strictObject({
  /** What the channel is, as its production prompts name it. */
  descriptor: Text(120).default('cut-out cartoon history channel'),
  tagline: Text(120).nullable().default(null),
  /** The editorial promise every video keeps. */
  promise: Text(300).nullable().default(null),
  /** Who the videos are for (null: the niche says it). */
  audience: Text(600).nullable().default(null),
  /** The language the channel's videos are written in. */
  language: z.enum(LANGUAGE_CODES).default(DEFAULT_MASTER_LANGUAGE),
  /** A few words each ("curious", "occasionally cheeky"); none: the script style's voice alone. */
  personality: z.array(Text(80)).max(12).default([]),
  presenter: ChannelPresenter.nullable().default(null),
});
export type ChannelIdentity = z.infer<typeof ChannelIdentity>;

// ── Editorial: formats and commissioning ─────────────────────────────────────

export const FORMAT_KEYS = ['SINGLE_FILM', 'ANTHOLOGY'] as const;
export type FormatKey = (typeof FORMAT_KEYS)[number];

/** The parts a video is built from; a single film today is one STORY part (its sequences come from the architecture). */
export const FORMAT_PARTS = ['COLD_OPEN', 'INTRO', 'STORY', 'TRANSITION', 'CONCLUSION'] as const;
export type FormatPart = (typeof FORMAT_PARTS)[number];

const MinuteRange = z.strictObject({ min: z.number().positive().max(240), max: z.number().positive().max(240) }).refine((r) => r.min <= r.max, { message: 'min is above max', path: ['max'] });

/** How many stories an anthology tells and how long each runs. */
const StoryCount = z
  .strictObject({ min: z.number().int().min(2).max(12), max: z.number().int().min(2).max(12), minutesEach: MinuteRange })
  .refine((s) => s.min <= s.max, { message: 'min is above max', path: ['max'] });

/**
 * One kind of video the channel makes. A single film tells one story; an
 * anthology tells several independently researched stories in one episode.
 * (Named ChannelFormat: ContentFormat is the long-form/short enum.)
 */
export const ChannelFormat = z
  .strictObject({
    key: z.enum(FORMAT_KEYS),
    label: Text(60),
    totalMinutes: MinuteRange,
    stories: StoryCount.nullable(),
    parts: z.array(z.enum(FORMAT_PARTS)).min(1).refine(unique, 'parts repeat'),
  })
  .superRefine((f, ctx) => {
    if (f.key === 'SINGLE_FILM' && f.stories !== null) ctx.addIssue({ code: 'custom', message: 'a single film tells one story: stories must be null', path: ['stories'] });
    if (f.key === 'ANTHOLOGY' && f.stories === null) ctx.addIssue({ code: 'custom', message: 'an anthology needs its story count and length', path: ['stories'] });
    if (!f.parts.includes('STORY')) ctx.addIssue({ code: 'custom', message: 'every format has a STORY part', path: ['parts'] });
    if (f.key !== 'ANTHOLOGY' || !f.stories) return;
    // The fewest, shortest stories must fit in the longest episode, or the format can never be made without cutting.
    if (f.stories.min * f.stories.minutesEach.min > f.totalMinutes.max) ctx.addIssue({ code: 'custom', message: 'the fewest, shortest stories already run past the longest episode', path: ['stories'] });
    // The most, longest stories must be able to fill the shortest episode, or it can only be reached by padding.
    if (f.stories.max * f.stories.minutesEach.max < f.totalMinutes.min) ctx.addIssue({ code: 'custom', message: 'even the most, longest stories cannot fill the shortest episode', path: ['stories'] });
  });
export type ChannelFormat = z.infer<typeof ChannelFormat>;

/** One commissioning criterion: an idea is scored on it 0–10 and the scores are weighted. */
export const CommissioningCriterion = z.strictObject({
  key: Key,
  label: Text(60),
  weight: z.number().positive().max(1),
  /** The question the score answers. */
  guidance: Text(400),
});
export type CommissioningCriterion = z.infer<typeof CommissioningCriterion>;

const SINGLE_FILM: z.input<typeof ChannelFormat> = { key: 'SINGLE_FILM', label: 'Single film', totalMinutes: { min: 8, max: 15 }, stories: null, parts: ['STORY'] };

/** Today's idea scoring (IDEA_SCORE_WEIGHTS and the IdeaScores questions), as criteria. */
const IDEA_CRITERIA: z.input<typeof CommissioningCriterion>[] = [
  { key: 'interest', label: 'Interest', weight: IDEA_SCORE_WEIGHTS.interest, guidance: "Would the channel's audience click and stay (hook, curiosity, stakes)?" },
  { key: 'evidence', label: 'Evidence', weight: IDEA_SCORE_WEIGHTS.evidence, guidance: 'Is the history well enough documented to tell honestly at this length?' },
  { key: 'fit', label: 'Fit', weight: IDEA_SCORE_WEIGHTS.fit, guidance: "Does it fit the channel's niche, style and format?" },
  { key: 'novelty', label: 'Novelty', weight: IDEA_SCORE_WEIGHTS.novelty, guidance: "Is it fresh against the channel's own videos and the obvious takes on it?" },
];

/**
 * How the channel commissions ideas: weighted criteria (weights sum to 1),
 * the score from which an idea is a strong candidate and the score from which
 * it is worth a further review (below it: rejected or archived), and the hard
 * failures that reject an idea whatever it scores.
 */
export const CommissioningProfile = z
  .strictObject({
    criteria: z.array(CommissioningCriterion).min(1).max(12).prefault(IDEA_CRITERIA),
    strongAt: z.number().min(0).max(10).default(8.5),
    reviewAt: z.number().min(0).max(10).default(7.5),
    hardFailures: z.array(Text(300)).max(20).default([]),
  })
  .superRefine((c, ctx) => {
    if (!unique(c.criteria.map((x) => x.key))) ctx.addIssue({ code: 'custom', message: 'criterion keys repeat', path: ['criteria'] });
    const sum = c.criteria.reduce((s, x) => s + x.weight, 0);
    if (Math.abs(sum - 1) > 0.001) ctx.addIssue({ code: 'custom', message: `criterion weights sum to ${Math.round(sum * 1000) / 1000}, not 1`, path: ['criteria'] });
    if (c.reviewAt >= c.strongAt) ctx.addIssue({ code: 'custom', message: 'reviewAt must be below strongAt', path: ['reviewAt'] });
  });
export type CommissioningProfile = z.infer<typeof CommissioningProfile>;

/** What the research plan covers for every topic (the plan turns them into topic questions); History & Economics' own. */
const RESEARCH_FOCUS_AREAS = [
  'What actually happened, separated from later retellings',
  'Chronology: a dated sequence of events, with uncertain dates flagged',
  'The thing being traded or valued: what it was, why it was valued, supply and rarity',
  'Economic and social context of the place and period',
  'Participants: who took part, their social background, the scale of participation',
  'Mechanisms: how trading actually worked (venues, contracts, credit, settlement)',
  'Price and quantitative evidence, and where each famous number comes from',
  'The best-known stories and anecdotes: their origin and reliability',
  'The turning point or collapse: what happened, when, and why',
  'Consequences: what changed, what did not, short and long term',
  'Interpretation: what historians and economists dispute; whether common labels (e.g. "bubble", "mania") are deserved',
  'The later narrative: how the story was retold, how myths formed, and claims of modern relevance',
];

export const ChannelEditorial = z
  .strictObject({
    /** The subjects the channel covers (none: its niche says it). */
    subjects: z.array(Text(80)).max(30).default([]),
    formats: z.array(ChannelFormat).min(1).max(FORMAT_KEYS.length).prefault([SINGLE_FILM]),
    /** The format of a production that names none. */
    defaultFormat: z.enum(FORMAT_KEYS).default('SINGLE_FILM'),
    commissioning: CommissioningProfile.prefault({}),
    researchFocusAreas: z.array(Text(300)).min(1).max(30).default(RESEARCH_FOCUS_AREAS),
  })
  .superRefine((e, ctx) => {
    if (!unique(e.formats.map((f) => f.key))) ctx.addIssue({ code: 'custom', message: 'a format is listed twice', path: ['formats'] });
    if (!e.formats.some((f) => f.key === e.defaultFormat)) ctx.addIssue({ code: 'custom', message: `the default format ${e.defaultFormat} is not one of the channel's formats`, path: ['defaultFormat'] });
  });
export type ChannelEditorial = z.infer<typeof ChannelEditorial>;

// ── Narrative and voice ──────────────────────────────────────────────────────

export const ChannelNarrative = z.strictObject({
  /** The kind of film the writing stages are told they make. */
  framing: Text(80).default('historical documentary'),
  /** Writing rules of the channel beyond its script style. */
  rules: z.array(Text(400)).max(30).default([]),
});
export type ChannelNarrative = z.infer<typeof ChannelNarrative>;

export const ChannelVoice = z.strictObject({
  /** The narrator's saved voice profile family (null: the channel's voice setting, else each project's choice). */
  familyId: z.uuid().nullable().default(null),
  /** True: a production never narrates with a voice nobody chose for it. */
  requireExplicit: z.boolean().default(false),
  /** How the narrator delivers (null: the script style's delivery). */
  delivery: Text(600).nullable().default(null),
});
export type ChannelVoice = z.infer<typeof ChannelVoice>;

// ── Visual style ─────────────────────────────────────────────────────────────

export const ChannelVisual = z.strictObject({
  /** The picture medium the prompts name. */
  medium: Text(80).default('cut-out cartoon'),
  /** Flat even light (time of day is a tint over the stage) or dramatic light drawn into the pictures. */
  lighting: z.enum(['flat-even', 'dramatic']).default('flat-even'),
  shading: z.enum(['none', 'cel']).default('none'),
  /** Who is on stage: characters acting in every scene, only the presenter, or no recurring figure. */
  presence: z.enum(['every-scene', 'presenter-only', 'none']).default('every-scene'),
  /** Characters always wear the costume of their period. */
  periodCostume: z.boolean().default(true),
  /** A visual profile preset for the channel's storyboards (null: each project's own choice). */
  visualProfileKey: Key.nullable().default(null),
});
export type ChannelVisual = z.infer<typeof ChannelVisual>;

// ── Brand ────────────────────────────────────────────────────────────────────

export const BrandColor = z.strictObject({ token: Key, hex: HexColor });
export type BrandColor = z.infer<typeof BrandColor>;

export const BrandFont = z.strictObject({ role: Key, family: Text(120), licence: Text(300) });
export type BrandFont = z.infer<typeof BrandFont>;

/** A brand asset (a logo, the mascot's master drawing, a template): a stored media asset once it has been made. */
export const BrandAsset = z.strictObject({
  role: Key,
  key: Key,
  assetId: z.uuid().nullable().default(null),
  version: z.number().int().min(1).default(1),
  licence: Text(300),
  /** Where it came from (who made it, from what). */
  source: Text(300),
});
export type BrandAsset = z.infer<typeof BrandAsset>;

export const ChannelBrand = z
  .strictObject({
    colors: z.array(BrandColor).max(24).default([]),
    fonts: z.array(BrandFont).max(12).default([]),
    assets: z.array(BrandAsset).max(100).default([]),
  })
  .superRefine((b, ctx) => {
    if (!unique(b.colors.map((c) => c.token))) ctx.addIssue({ code: 'custom', message: 'colour tokens repeat', path: ['colors'] });
    if (!unique(b.assets.map((a) => a.key))) ctx.addIssue({ code: 'custom', message: 'asset keys repeat', path: ['assets'] });
  });
export type ChannelBrand = z.infer<typeof ChannelBrand>;

// ── Thumbnail ────────────────────────────────────────────────────────────────

/** How the code composes the thumbnail; the defaults are the composition the packager draws today. */
export const ChannelThumbnail = z.strictObject({
  /** character-side: the set, one character big on one side, the words on the other. */
  layout: z.enum(['character-side', 'mascot-reaction', 'subject-dominant']).default('character-side'),
  /** The background when the video has no set picture. */
  background: HexColor.default('#d9b77a'),
  textFill: HexColor.default('#FFD400'),
  textStroke: HexColor.default('#111111'),
  fontFamily: Text(200).default('DejaVu Sans, Inter, sans-serif'),
  maxWords: z.number().int().min(1).max(8).default(4),
  mascot: z.enum(['none', 'optional', 'preferred']).default('none'),
});
export type ChannelThumbnail = z.infer<typeof ChannelThumbnail>;

// ── Production, quality, publishing ──────────────────────────────────────────

/** Spend and model settings of the channel's productions; null everywhere: the studio's settings. */
export const ChannelProduction = z.strictObject({
  /** The per-video budget across all stages (USD). */
  videoCapUsd: z.number().min(0.5).max(500).nullable().default(null),
  /** The ceiling of one render's spend (USD). */
  animationCapUsd: z.number().min(0.1).max(50).nullable().default(null),
  /** The image model cast pictures are drawn with. */
  imageModel: Text(100).nullable().default(null),
  /** A rendered scene whose lowest look score (0–10) is under this is staged again once. */
  lookThreshold: z.number().min(0).max(10).nullable().default(null),
});
export type ChannelProduction = z.infer<typeof ChannelProduction>;

export const ChannelQuality = z.strictObject({
  /** The channel's own quality standards, for its reviewers. */
  notes: z.array(Text(600)).max(30).default([]),
});
export type ChannelQuality = z.infer<typeof ChannelQuality>;

export const ChannelPublishing = z.strictObject({
  /** The video platform's category id ("27": Education). */
  categoryId: z.string().regex(/^\d{1,3}$/).default('27'),
  language: z.enum(LANGUAGE_CODES).default(DEFAULT_MASTER_LANGUAGE),
  defaultPrivacy: z.enum(['private', 'unlisted', 'public']).default('private'),
  madeForKids: z.boolean().default(false),
  /** The line every description ends with: how the video was made. */
  disclosureLine: Text(500).default('Illustrated and animated with AI-assisted tools; the history is researched from the sources above.'),
});
export type ChannelPublishing = z.infer<typeof ChannelPublishing>;

// ── The profile ──────────────────────────────────────────────────────────────

export const ChannelProfile = z.strictObject({
  identity: ChannelIdentity.prefault({}),
  editorial: ChannelEditorial.prefault({}),
  narrative: ChannelNarrative.prefault({}),
  voice: ChannelVoice.prefault({}),
  visual: ChannelVisual.prefault({}),
  brand: ChannelBrand.prefault({}),
  thumbnail: ChannelThumbnail.prefault({}),
  production: ChannelProduction.prefault({}),
  quality: ChannelQuality.prefault({}),
  publishing: ChannelPublishing.prefault({}),
});
export type ChannelProfile = z.infer<typeof ChannelProfile>;
export type ChannelProfileInput = z.input<typeof ChannelProfile>;

function deepFreeze<T extends object>(o: T): T {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
}

/** The defaults: the History & Economics channel as the pipeline makes it today (a channel with no profile reads as it). */
export const HISTORY_ECONOMICS_PROFILE: ChannelProfile = deepFreeze(ChannelProfile.parse({}));

/** A production's format: the one its key names, or the channel's default format for none. An unknown key is an error, never the default. */
export function formatOf(profile: Pick<ChannelProfile, 'editorial'>, key: string | null | undefined): ChannelFormat {
  const wanted = key ?? profile.editorial.defaultFormat;
  const format = profile.editorial.formats.find((f) => f.key === wanted);
  if (!format) throw new Error(`The channel has no format "${wanted}" (its formats: ${profile.editorial.formats.map((f) => f.key).join(', ')})`);
  return format;
}

/** The guide version a production was made with, recorded on its scripts and renders. */
export const ChannelGuideRef = z.object({ id: z.uuid(), version: z.number().int().min(1) });
export type ChannelGuideRef = z.infer<typeof ChannelGuideRef>;

/** Where a project stands with its channel's guide versions (the project page's guide line). */
export interface ProjectChannelGuideView {
  projectId: string;
  channel: { id: string; slug: string; name: string } | null;
  /** The version the project is pinned to (null: not pinned). */
  pinned: ChannelGuideRef | null;
  /** The version the project's stages read: the pinned one, else the channel's newest. */
  effective: ChannelGuideRef | null;
  /** The channel's newest version. */
  latest: ChannelGuideRef | null;
  /** Adopting the newest version would change the version the project is pinned to. */
  adoptable: boolean;
}
