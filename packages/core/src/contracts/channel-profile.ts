import { z } from 'zod';
import { DEFAULT_MASTER_LANGUAGE, LANGUAGE_CODES } from '../languages.ts';
import { CaptionLook, captionLookIssues } from './caption-look.ts';
import { ChannelNarratorModes, NARRATOR_LIMITS, NarratorBleed, NarratorScale } from './narrator.ts';
import { RenderStylePack } from './render-spec.ts';
import { IDEA_SCORE_WEIGHTS } from './studio.ts';

/**
 * Channel profiles (Stage 2A of the multi-channel foundation): what makes one
 * channel's videos its own — identity and audience, formats and commissioning,
 * narrative, voice, visual style, brand assets, thumbnails, production limits
 * and publishing — as one validated document stored with every style guide
 * version. It is versioned with the guide, so a production pinned to a guide
 * version keeps that version's profile until someone moves it on.
 *
 * Reading and writing differ on purpose. Reading (ChannelProfile): every
 * field has a default, and the defaults are the History & Economics channel
 * as the pipeline made it before profiles, so a guide version stored before
 * profiles ('{}') and a project in no channel read exactly as before.
 * Writing a new channel or a new profile (NewChannelProfile): the creative
 * fields have no default and must be stated, so a new channel never inherits
 * History & Economics' identity, look or wording without anyone saying so.
 * Where a default restates a value the code already used (the idea score
 * weights and questions, the research focus areas, the thumbnail colours,
 * the publishing settings), that code reads it from here, so the two cannot
 * drift apart.
 *
 * Writing rules and quality standards are not here: they are the guide's
 * rules (each with an area, a source and the review note it came from) and
 * the Judge's rubrics. A section is added when something reads it; removing
 * one later would make every stored version that has it fail to parse.
 *
 * Sections are strict: a misspelt field is an error, never a silent default.
 */

const Text = (max: number) => z.string().trim().min(1).max(max);
/** A lower-case kebab key ("history-economics", "interest", "mascot-master"). */
const Key = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, 'a lower-case kebab key').max(60);
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a colour as #rrggbb');
const unique = (xs: readonly string[]) => new Set(xs).size === xs.length;

// ── Identity ─────────────────────────────────────────────────────────────────

/**
 * A recurring presenter (a mascot or host): a character of the channel's
 * cast library, drawn only from its own master and never painted from a
 * prompt. A character or storyboard subject with its key, its name or one of
 * its aliases is the presenter; its look is what the story scenes' prompts
 * and the asset QA are told never to draw.
 */
export const ChannelPresenter = z.strictObject({
  castKey: Key,
  name: Text(80),
  /** Other names it goes by ("the channel's mascot"). */
  aliases: z.array(Text(80)).max(12).default([]),
  /** Its locked traits in words (null: none written yet). */
  look: Text(400).nullable().default(null),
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
  /** The language the channel's videos are written, narrated and published in. */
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
export type FormatPartKey = (typeof FORMAT_PARTS)[number];

const MinuteRange = z.strictObject({ min: z.number().positive().max(240), max: z.number().positive().max(240) }).refine((r) => r.min <= r.max, { message: 'min is above max', path: ['max'] });
export type MinuteRange = z.infer<typeof MinuteRange>;
const SecondRange = z.strictObject({ min: z.number().int().positive().max(900), max: z.number().int().positive().max(900) }).refine((r) => r.min <= r.max, { message: 'min is above max', path: ['max'] });

/**
 * One part of a format and how long it runs (each time it occurs: a
 * transition runs between every two stories). A STORY part's length is the
 * format's (a single film's total, an anthology's minutes per story), so its
 * seconds are null; every other part states its own.
 */
/**
 * How a COLD_OPEN part opens the video (absent: TEASER, today's cold open).
 * - TEASER: the presenter teases the episode's most arresting verified moments.
 * - TITLE_FLASH: a 3-5 second animated title: the title's words animate onto the screen as the narrator reads them,
 *   with characters themed to the episode, then straight into the INTRO (SW-033). Its words are the title only.
 */
export const OPENING_STYLES = ['TEASER', 'TITLE_FLASH'] as const;
export type OpeningStyle = (typeof OPENING_STYLES)[number];

export const FormatPart = z
  .strictObject({ part: z.enum(FORMAT_PARTS), seconds: SecondRange.nullable(), style: z.enum(OPENING_STYLES).optional() })
  .superRefine((p, ctx) => {
    if (p.part === 'STORY' && p.seconds !== null) ctx.addIssue({ code: 'custom', message: "a STORY part's length is the format's: seconds must be null", path: ['seconds'] });
    if (p.part !== 'STORY' && p.seconds === null) ctx.addIssue({ code: 'custom', message: `the ${p.part} part needs its length in seconds`, path: ['seconds'] });
    if (p.style !== undefined && p.part !== 'COLD_OPEN') ctx.addIssue({ code: 'custom', message: 'only a COLD_OPEN part has an opening style', path: ['style'] });
  });
export type FormatPart = z.infer<typeof FormatPart>;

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
    parts: z.array(FormatPart).min(1),
  })
  .superRefine((f, ctx) => {
    if (f.key === 'SINGLE_FILM' && f.stories !== null) ctx.addIssue({ code: 'custom', message: 'a single film tells one story: stories must be null', path: ['stories'] });
    if (f.key === 'ANTHOLOGY' && f.stories === null) ctx.addIssue({ code: 'custom', message: 'an anthology needs its story count and length', path: ['stories'] });
    if (!unique(f.parts.map((p) => p.part))) ctx.addIssue({ code: 'custom', message: 'parts repeat', path: ['parts'] });
    if (!f.parts.some((p) => p.part === 'STORY')) ctx.addIssue({ code: 'custom', message: 'every format has a STORY part', path: ['parts'] });
    if (f.key !== 'ANTHOLOGY' || !f.stories) return;
    // The parts around the stories: a transition between every two stories, every other part once.
    const around = (stories: number, end: 'min' | 'max') => f.parts.reduce((s, p) => s + (p.seconds ? p.seconds[end] * (p.part === 'TRANSITION' ? stories - 1 : 1) : 0), 0) / 60;
    // The fewest, shortest stories must fit in the longest episode, or the format can never be made without cutting.
    if (f.stories.min * f.stories.minutesEach.min + around(f.stories.min, 'min') > f.totalMinutes.max) ctx.addIssue({ code: 'custom', message: 'the fewest, shortest stories already run past the longest episode', path: ['stories'] });
    // The most, longest stories must be able to fill the shortest episode, or it can only be reached by padding.
    if (f.stories.max * f.stories.minutesEach.max + around(f.stories.max, 'max') < f.totalMinutes.min) ctx.addIssue({ code: 'custom', message: 'even the most, longest stories cannot fill the shortest episode', path: ['stories'] });
  });
export type ChannelFormat = z.infer<typeof ChannelFormat>;

/** One commissioning criterion: an idea is scored on it 0–10 and the scores are weighted. */
export const CommissioningCriterion = z.strictObject({
  key: Key,
  label: Text(60),
  weight: z.number().positive().max(1),
  /** The question the score answers, as the Ideas agent is asked it (criterionLine). */
  guidance: Text(400),
});
export type CommissioningCriterion = z.infer<typeof CommissioningCriterion>;

/** A criterion as the Ideas agent's prompt lists it, under SCORE HONESTLY. */
export const criterionLine = (c: Pick<CommissioningCriterion, 'key' | 'guidance'>): string => `- ${c.key}: ${c.guidance}`;

const SINGLE_FILM: z.input<typeof ChannelFormat> = { key: 'SINGLE_FILM', label: 'Single film', totalMinutes: { min: 8, max: 15 }, stories: null, parts: [{ part: 'STORY', seconds: null }] };

/** Today's idea scoring: IDEA_SCORE_WEIGHTS, and the questions exactly as the Ideas agent's prompt asks them. */
const IDEA_CRITERIA: z.input<typeof CommissioningCriterion>[] = [
  { key: 'interest', label: 'Interest', weight: IDEA_SCORE_WEIGHTS.interest, guidance: "would this channel's audience click the title and thumbnail, and stay?" },
  { key: 'evidence', label: 'Evidence', weight: IDEA_SCORE_WEIGHTS.evidence, guidance: 'is it documented well enough to tell at this length without guessing?' },
  { key: 'fit', label: 'Fit', weight: IDEA_SCORE_WEIGHTS.fit, guidance: 'does it fit the niche, the script style and the rules?' },
  { key: 'novelty', label: 'Novelty', weight: IDEA_SCORE_WEIGHTS.novelty, guidance: "is it fresh against the channel's history and the obvious takes?" },
];

const Score = z.number().min(0).max(10);

/**
 * The era policies a channel may state (ERA-1, SW-036): 'mixed' (modern and historic stories, the theme deciding),
 * 'historic' (history only) or 'modern' (modern only). The setting is per channel; Say What? is mixed.
 */
export const ERA_MIXES = ['mixed', 'historic', 'modern'] as const;
export type EraMix = (typeof ERA_MIXES)[number];

/** A year: negative before 1 AD (-500 is 500 BC); there is no year 0. */
const EraYear = z
  .number()
  .int()
  .min(-10_000)
  .max(3_000)
  .refine((y) => y !== 0, 'there is no year 0: 1 BC is -1, 1 AD is 1');

/** The years a channel's stories come from: a first year, a last year or both (null: open on that side; no last year: up to today). */
export const EraYears = z
  .strictObject({ from: EraYear.nullable(), to: EraYear.nullable() })
  .refine((r) => r.from !== null || r.to !== null, 'the years give a first year, a last year or both')
  .refine((r) => r.from === null || r.to === null || r.from <= r.to, 'the first year comes before the last');
export type EraYears = z.infer<typeof EraYears>;

/**
 * Which times the channel's stories come from (ERA-1, SW-036): a general per-channel setting.
 *
 * - 'mixed' (Say What?): an episode may be all modern, all historic or a mix, as its theme decides. The ideas offered
 *   at once spread across the modern band (the last `recentYears` years, very recent, well-documented stories
 *   included) and the earlier one: about `modernShare` of them modern (default: half), and no band more than
 *   `maxBandShare - 0.5` past its share (at an even mix: no band over `maxBandShare`, "about 60%"); an idea that spans
 *   both counts half in each (code checks it: packages/core/src/era.ts).
 * - 'historic': history only: stories from `years`, else from before the modern band. No spread check: an idea outside
 *   the years is left out.
 * - 'modern': modern only: stories from `years`, else from the modern band. No spread check: as for 'historic'.
 *
 * `years` narrows any mode (a history channel "before 1900": { from: null, to: 1899 }). With any policy each idea
 * carries its era span, and the ideas, pitch, research and commissioning prompts, the sound examples and code's
 * costume fallbacks follow it, with the evidence rules as strict for a recent story as for an old one. Absent: no
 * policy, and every prompt and check is as it was (History & Economics, and every guide version stored before it).
 */
export const EraPolicy = z.strictObject({
  mix: z.enum(ERA_MIXES),
  /** The modern band: stories from the last this many years; the rest are historic (the earlier band). */
  recentYears: z.number().int().min(10).max(200).default(50),
  /** 'mixed': the most of the ideas offered at once one band may hold at an even mix (a share; rounded to whole ideas). */
  maxBandShare: z.number().min(0.5).max(0.95).default(0.6),
  /** 'mixed': the share of the ideas offered at once meant to be modern (absent: half). */
  modernShare: z.number().min(0.1).max(0.9).optional(),
  /** The years the stories come from (absent: 'historic' before the modern band, 'modern' within it, 'mixed' any). */
  years: EraYears.optional(),
});
export type EraPolicy = z.infer<typeof EraPolicy>;

/** PUT /api/channels/:ref/guide/era: the channel's story eras (null: no setting, every prompt as it was). */
export const SetChannelEraInput = z.strictObject({ era: EraPolicy.nullable() });
export type SetChannelEraInput = z.input<typeof SetChannelEraInput>;

/** The story eras in the owner's words (the channel page's "Story eras"). */
export const ERA_MIX_WORDS: Record<EraMix, string> = { mixed: 'Any: modern and historic', historic: 'History only', modern: 'Modern only' };

/** The costume the figures wear under an era policy: a period costume for history only, their story's own time and place otherwise. */
export const periodCostumeFor = (mix: EraMix): boolean => mix === 'historic';

/**
 * How the channel commissions ideas: weighted criteria (weights sum to 1);
 * optionally the score from which an idea is a strong candidate and the
 * score from which it is worth a further review (below it: rejected or
 * archived), set together or not at all (none: a person decides every
 * idea, as History & Economics does); and the hard failures that reject an
 * idea whatever it scores.
 */
export const CommissioningProfile = z
  .strictObject({
    criteria: z.array(CommissioningCriterion).min(1).max(12).prefault(IDEA_CRITERIA),
    strongAt: Score.nullable().default(null),
    reviewAt: Score.nullable().default(null),
    hardFailures: z.array(Text(300)).max(20).default([]),
    /** The era policy (ERA-1, SW-036). Absent: none (every prompt and check as it was). */
    era: EraPolicy.optional(),
  })
  .superRefine((c, ctx) => {
    if (!unique(c.criteria.map((x) => x.key))) ctx.addIssue({ code: 'custom', message: 'criterion keys repeat', path: ['criteria'] });
    const sum = c.criteria.reduce((s, x) => s + x.weight, 0);
    if (Math.abs(sum - 1) > 0.001) ctx.addIssue({ code: 'custom', message: `criterion weights sum to ${Math.round(sum * 1000) / 1000}, not 1`, path: ['criteria'] });
    if ((c.strongAt === null) !== (c.reviewAt === null)) ctx.addIssue({ code: 'custom', message: 'strongAt and reviewAt are set together (or both null: a person decides every idea)', path: [c.strongAt === null ? 'strongAt' : 'reviewAt'] });
    else if (c.strongAt !== null && c.reviewAt !== null && c.reviewAt >= c.strongAt) ctx.addIssue({ code: 'custom', message: 'reviewAt must be below strongAt', path: ['reviewAt'] });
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

/**
 * What a research dossier is built around. 'economic-history' (History & Economics): the dossier also records every
 * price with its context (priceEvidence) and weighs whether labels such as "bubble" or "mania" are deserved
 * (bubbleAssessment), its prompts speak of historians and economists, and search prefers economics sources too.
 * 'general': a true story of any subject (science, mysteries, disasters…): neither economics section is asked for
 * (both stay empty) and search prefers no economics sources.
 */
export const RESEARCH_LENSES = ['economic-history', 'general'] as const;
export type ResearchLens = (typeof RESEARCH_LENSES)[number];

export const ChannelEditorial = z
  .strictObject({
    /** The subjects the channel covers (none: its niche says it). */
    subjects: z.array(Text(80)).max(30).default([]),
    formats: z.array(ChannelFormat).min(1).max(FORMAT_KEYS.length).prefault([SINGLE_FILM]),
    /** The format a production is given when it is pinned to this version. */
    defaultFormat: z.enum(FORMAT_KEYS).default('SINGLE_FILM'),
    commissioning: CommissioningProfile.prefault({}),
    researchFocusAreas: z.array(Text(300)).min(1).max(30).default(RESEARCH_FOCUS_AREAS),
    researchLens: z.enum(RESEARCH_LENSES).default('economic-history'),
  })
  .superRefine((e, ctx) => {
    if (!unique(e.formats.map((f) => f.key))) ctx.addIssue({ code: 'custom', message: 'a format is listed twice', path: ['formats'] });
    if (!e.formats.some((f) => f.key === e.defaultFormat)) ctx.addIssue({ code: 'custom', message: `the default format ${e.defaultFormat} is not one of the channel's formats`, path: ['defaultFormat'] });
  });
export type ChannelEditorial = z.infer<typeof ChannelEditorial>;

// ── Narrative and voice ──────────────────────────────────────────────────────

/**
 * Fiction devices: invented characters (a composite, a guide, the viewer's
 * stand-in) and what they say. 'allowed' (History & Economics): a FICTION
 * block may give a fictional device an invented line, labelled as fiction.
 * 'forbidden': no invented line in any block, and an invented thought or
 * motive (of a real person or a device) blocks approval instead of warning.
 */
export const FICTION_DEVICE_POLICIES = ['allowed', 'forbidden'] as const;
export type FictionDevicePolicy = (typeof FICTION_DEVICE_POLICIES)[number];

export const ChannelNarrative = z.strictObject({
  /** The kind of film the writing stages are told they make. */
  framing: Text(80).default('historical documentary'),
  fictionDevices: z.enum(FICTION_DEVICE_POLICIES).default('allowed'),
});
export type ChannelNarrative = z.infer<typeof ChannelNarrative>;

/**
 * How the channel is narrated. Which voice narrates is not here: it is the
 * channel's voice setting (channels.voice_profile_family_id, set with its
 * autonomy level), a live studio setting the narration records per run.
 */
export const ChannelVoice = z.strictObject({
  /** True: nothing is narrated for the channel until its voice setting names a voice (never a library default). */
  requireExplicit: z.boolean().default(false),
  /** How the narrator delivers (null: the script style's delivery). */
  delivery: Text(600).nullable().default(null),
});
export type ChannelVoice = z.infer<typeof ChannelVoice>;

// ── Visual style ─────────────────────────────────────────────────────────────

/**
 * The presenter as the story's narrator on screen (SW-024): a small cut-out
 * in the bottom-left corner of the story scenes (the master faces right, into
 * the picture, and is never mirrored), talking with the narration and
 * reacting, stepping aside where a shot needs the whole frame. The renderer
 * draws it as its own layer: presence stays 'presenter-only' (never painted
 * or cast into a story scene). The four numbers are the owner's to change;
 * every other rule of the narrator is a constant of contracts/narrator.ts.
 */
export const ChannelNarrator = z
  .strictObject({
    /** Share of a story render he should be on screen; the planner steers to it (NARRATOR_TIMING.coverageSlack). */
    targetCoverage: z.number().min(0.3).max(0.95),
    /** Below this the render's 'presenter' check fails. */
    minCoverage: z.number().min(0).max(0.95),
    /** Figure height, a fraction of the frame's height. */
    height: z.number().min(NARRATOR_LIMITS.height.min).max(NARRATOR_LIMITS.height.max),
    /** Longest run away (ms); optional step-asides give way to it. */
    maxAwayMs: z.number().int().min(4000).max(60000),
    /**
     * 'living' (SW-031): restrained continuous body motion while he is on screen (a breathing bob, a gentle
     * sway, the antennae, a nod on stressed words, a settle and a change of face at sentence ends, a blink),
     * drawn from the master's own parts and faces, never outside his corner. Absent or 'still': he stands
     * as before (his talking mouth and his reactions only).
     */
    motion: z.enum(['still', 'living']).optional(),
    /**
     * 'lively' (SW-031, replacing the owner's restrained choice for this channel: "his lips weren't animated
     * enough like they weren't lining up with the words much"): the mouth follows the syllables (open on most
     * nuclei, closed between words and on every bilabial the characters time, 6 to 8 changes a second), timed on
     * the narration as it is heard. Absent or 'restrained': the restrained rule (SW-014) as before.
     */
    mouth: z.enum(['restrained', 'lively']).optional(),
    /**
     * Bigger and a bit off the screen (SW-031, the owner: "he could be bigger and a bit off the screen"): the figure
     * drawn `scale` times `height` (NARRATOR_FRAMING.scale), and past the frame's left and bottom edges by `bleed`
     * (shares of its width and height), so he leans in from the corner. His face, eyes, mouth and antennae stay on
     * screen at every frame; his reserved corner, which the story and the captions keep clear of, grows to match.
     * Absent: whole and at `height`, as before.
     */
    scale: NarratorScale.optional(),
    bleed: NarratorBleed.optional(),
    /**
     * His modes inside a story (SW-042, docs/design/NARRATOR_MODES.md): presenter beats, big reactions (a pop-up, or
     * a punch-in for a channel that wants one), peeks, his actions in place and how he comes and goes, never by a
     * fade; every size kept clear of the captions' band and the honesty label. Absent: his corner in every window, as
     * before.
     */
    modes: ChannelNarratorModes.optional(),
  })
  .refine((n) => n.minCoverage <= n.targetCoverage, { message: 'minCoverage is above targetCoverage', path: ['minCoverage'] });
export type ChannelNarrator = z.infer<typeof ChannelNarrator>;

/**
 * How a story's scenes are staged (SW-031; the owner on the first sample: "why is there just mostly empty images
 * without characters or anything going on and also the floating words"). Absent: as before (History & Economics,
 * and every version stored before it).
 */
export const ChannelStaging = z.strictObject({
  /**
   * Every story shot shows at least one of the story's people doing what the narration says: no empty sets. An
   * absence, a legend or a document is told through people (onlookers at what is missing, a teller and listeners,
   * a clerk at a ledger).
   */
  peopleInEveryShot: z.boolean(),
  /** False: no floating words. The choreographer is asked for no pops (its answer has no field for them), a bubble holds no words, and none is drawn from any answer. */
  textPops: z.boolean(),
  /** A prop rests on the floor, the ground or a table top, or is held: never on a wall, a window sill or a shelf high on a wall, never in mid-air. */
  propsGrounded: z.boolean(),
});
export type ChannelStaging = z.infer<typeof ChannelStaging>;

/**
 * How a shot that shows a legend, an uncertain account, a reconstruction or a fiction is marked (SW-039; the owner on
 * a Say What? sample: "I don't like the a later tale in the top corner"). 'tag': a label drawn on the scene, as every
 * channel always had it ("A later tale", "Reconstruction", "Illustration"). 'spoken': no label is drawn on a story
 * scene for a legend, a reconstruction or a fiction; the narration over the shot says it ("a later tale", "legend has
 * it", "picture this"), and the storyboard's checks accept that, and only that, as the marking. A drawn stand-in for an
 * unsourced document keeps its "Illustration" label on either.
 */
export const HONESTY_LABELS = ['tag', 'spoken'] as const;
export type HonestyLabels = (typeof HONESTY_LABELS)[number];

export const ChannelVisual = z.strictObject({
  /** The picture medium the prompts name. */
  medium: Text(80).default('cut-out cartoon'),
  /**
   * The kind of film the storyboard is told it plans the pictures of ("an
   * illustrated documentary's storyboard"); narrative.framing is the writing
   * stages'. Absent: "documentary" (History & Economics, and every version
   * stored before it).
   */
  framing: Text(80).optional(),
  /** Flat even light (time of day is a tint over the stage) or dramatic light drawn into the pictures. */
  lighting: z.enum(['flat-even', 'dramatic']).default('flat-even'),
  shading: z.enum(['none', 'cel']).default('none'),
  /** Who is on stage: characters acting in every scene, only the presenter, or no recurring figure. */
  presence: z.enum(['every-scene', 'presenter-only', 'none']).default('every-scene'),
  /**
   * The presenter as the story's narrator on screen (needs presence 'presenter-only' and identity.presenter).
   * Absent: the presenter is on screen only in its own segments (History & Economics, and every version stored
   * before it).
   */
  narrator: ChannelNarrator.optional(),
  /** Characters always wear the costume of their period. */
  periodCostume: z.boolean().default(true),
  /** The visual style profile family (the storyboard library's) the channel's storyboards use (null: each project's own choice). */
  visualProfileFamilyId: z.uuid().nullable().default(null),
  /** The renderer's colours and fonts for the channel's videos (null: the cut-out cartoon render style). */
  render: RenderStylePack.nullable().default(null),
  /**
   * False: no captions are burned into the picture (the narration's words
   * still time the render). Absent or true: they are, in the guide's caption
   * style (History & Economics, and every version stored before it).
   */
  burnInCaptions: z.boolean().optional(),
  /**
   * The one caption look (CAPS-1, SW-041): font, size, outline, shadow, colours, lines and the fixed caption band,
   * read by the renderer (a film's and the sample's captions) and by the episode's burn over its whole cut. Absent:
   * the guide's caption preset draws a film's captions, and an episode burns none (as before).
   */
  captionLook: CaptionLook.optional(),
  /** How the story's scenes are staged (SW-031). Absent: as before. */
  staging: ChannelStaging.optional(),
  /** How a legend, a reconstruction or a fiction is marked (SW-039). Absent: 'tag' (every version stored before it, and every other channel). */
  honestyLabels: z.enum(HONESTY_LABELS).optional(),
});
export type ChannelVisual = z.infer<typeof ChannelVisual>;

/** How a channel marks a legend, a reconstruction or a fiction (its profile's visual.honestyLabels; absent: 'tag'). */
export const honestyLabelsOf = (profile: { visual: Pick<ChannelVisual, 'honestyLabels'> } | null | undefined): HonestyLabels => profile?.visual.honestyLabels ?? 'tag';

// ── Brand ────────────────────────────────────────────────────────────────────

export const BrandColor = z.strictObject({ token: Key, hex: HexColor });
export type BrandColor = z.infer<typeof BrandColor>;

/** A registered font: the family as CSS names it, the weights used, and the font file among the brand assets once it is stored. */
export const BrandFont = z.strictObject({
  role: Key,
  family: Text(120),
  weights: z.array(z.number().int().min(100).max(900).multipleOf(100)).min(1).max(9),
  licence: Text(300),
  /** The brand asset (by key) that is the font file (null: not stored yet). */
  assetKey: Key.nullable().default(null),
});
export type BrandFont = z.infer<typeof BrandFont>;

/** A brand asset (a logo, the mascot's master drawing, a font file: role "font", a template): a stored media asset of the channel once it has been made. */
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
    if (!unique(b.fonts.map((f) => f.role))) ctx.addIssue({ code: 'custom', message: 'font roles repeat', path: ['fonts'] });
    if (!unique(b.assets.map((a) => a.key))) ctx.addIssue({ code: 'custom', message: 'asset keys repeat', path: ['assets'] });
    b.fonts.forEach((f, i) => {
      if (f.assetKey !== null && !b.assets.some((a) => a.key === f.assetKey && a.role === 'font')) ctx.addIssue({ code: 'custom', message: `the font file "${f.assetKey}" is not a brand asset of role "font"`, path: ['fonts', i, 'assetKey'] });
    });
  });
export type ChannelBrand = z.infer<typeof ChannelBrand>;

// ── Thumbnail ────────────────────────────────────────────────────────────────

/**
 * The compositions the packager draws (1280×720). The last two are THUMB-1's (SW-035): banner-scene, the owner's own
 * drafts (the presenter big on the left third over the episode's painted scene, a yellow torn-paper banner with two to
 * four words, the key word biggest over a red brush stroke); big-reaction, the presenter's head huge with a topic
 * costume, one or two words in the same banner, the episode's painted place behind him and nothing else.
 */
export const THUMBNAIL_LAYOUTS = ['character-side', 'mascot-reaction', 'subject-dominant', 'banner-scene', 'big-reaction'] as const;
export type ThumbnailLayout = (typeof THUMBNAIL_LAYOUTS)[number];
/** The layouts drawn with the presenter's vector art and the episode's painted scene (THUMB-1): they need a presenter. */
export const PRESENTER_THUMBNAIL_LAYOUTS: readonly ThumbnailLayout[] = ['mascot-reaction', 'banner-scene', 'big-reaction'];
/** How many words each layout takes, at most (the profile's maxWords caps them too) and at least. */
export const THUMBNAIL_LAYOUT_WORDS: Partial<Record<ThumbnailLayout, { min: number; max: number }>> = { 'banner-scene': { min: 2, max: 4 }, 'big-reaction': { min: 1, max: 2 } };
/**
 * The hand-made topic costumes the brand set can draw on the presenter's head: separate vector pieces over his
 * approved art (brand/say-what/costumes). THUMB-1's eight (approved by the owner, SW-035), then COSTUME-2's twelve
 * (modern and historic, awaiting the owner). Since COSTUME-2 every episode's costume is designed for its own theme
 * and setting; these are the designer's examples and the fallback when no design passes. A channel's library also
 * holds the costumes designed for it (GENERATED_COSTUME_PREFIX): their keys are not in this list.
 */
export const THUMBNAIL_COSTUMES = [
  'detective-fedora',
  'explorer-hat',
  'miner-helmet',
  'laurel-wreath',
  'top-hat',
  'captain-cap',
  'hard-hat',
  'lab-goggles',
  // COSTUME-2: modern
  'astronaut-helmet',
  'chef-toque',
  'firefighter-helmet',
  'baseball-cap',
  'headset',
  'graduation-cap',
  // historic
  'aviator-cap',
  'viking-helmet',
  'knight-helmet',
  'crown',
  'pirate-hat',
  'cowboy-hat',
] as const;
export type ThumbnailCostume = (typeof THUMBNAIL_COSTUMES)[number];
/** Who designs a channel's episode costumes (ChannelThumbnail.costumes). */
export const THUMBNAIL_COSTUME_DESIGNERS = ['drawn', 'painted', 'both', 'library'] as const;
export type ThumbnailCostumeDesigners = (typeof THUMBNAIL_COSTUME_DESIGNERS)[number];
/** A costume drawn for a channel on demand (COSTUME-2) has a key with this prefix ("gen-aviator-leather-helmet"). */
export const GENERATED_COSTUME_PREFIX = 'gen-';
/** A costume's key in a channel's library: a hand-made one's, or a generated one's (lowercase words and hyphens). */
export const COSTUME_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** How the code composes the thumbnail; the defaults are the composition the packager draws today. */
export const ChannelThumbnail = z.strictObject({
  /**
   * The compositions the packager may choose from for a video (the story decides); the first is the default.
   * character-side: the set, one character big on one side, the words on the other.
   */
  layouts: z
    .array(z.enum(THUMBNAIL_LAYOUTS))
    .min(1)
    .refine(unique, 'layouts repeat')
    .default(['character-side']),
  /** The background when the video has no set picture. */
  background: HexColor.default('#d9b77a'),
  textFill: HexColor.default('#FFD400'),
  textStroke: HexColor.default('#111111'),
  /** A highlight colour (a word, a mark); null: none. */
  accent: HexColor.nullable().default(null),
  /** The words' font as CSS names it; with brand fonts registered, its first family must be one of them. */
  fontFamily: Text(200).default('DejaVu Sans, Inter, sans-serif'),
  maxWords: z.number().int().min(1).max(8).default(4),
  mascot: z.enum(['none', 'optional', 'preferred']).default('none'),
  /**
   * Who designs each episode's costume for big-reaction (COSTUME-2): 'drawn' (a model draws it as vector art to the
   * head's anchor), 'painted' (the image model edits a render of his head, checked by code to keep him identical),
   * 'both' (candidates from each, the Judge picks), or 'library' (no design: the closest hand-made piece). Absent:
   * 'drawn', the recommended default (THUMBNAILS.md). Optional with no default, so a stored profile reads as it did.
   */
  costumes: z.enum(THUMBNAIL_COSTUME_DESIGNERS).optional(),
});
export type ChannelThumbnail = z.infer<typeof ChannelThumbnail>;

// ── Production, publishing ───────────────────────────────────────────────────

/**
 * The bar a channel may set for its rendered scenes' look (lowest score of
 * 0–10): under 4 lets scenes that look wrong pass, over 9 re-stages nearly
 * every scene. A new profile is refused outside it; a version stored before
 * is read as it was and its bar held inside it where it is used.
 */
export const LOOK_THRESHOLD_RANGE = { min: 4, max: 9 } as const;

/** Spend and model settings of the channel's productions; null everywhere: the studio's settings. */
export const ChannelProduction = z.strictObject({
  /** The per-video budget across all stages (USD). */
  videoCapUsd: z.number().min(0.5).max(500).nullable().default(null),
  /** The ceiling of one render's spend (USD). */
  animationCapUsd: z.number().min(0.1).max(50).nullable().default(null),
  /** The image model cast pictures are drawn with. */
  imageModel: Text(100).nullable().default(null),
  /** A rendered scene whose lowest look score (0–10) is under this is staged again once (a new profile: LOOK_THRESHOLD_RANGE). */
  lookThreshold: z.number().min(0).max(10).nullable().default(null),
  /**
   * The budget of one anthology episode across all its stories and its own work (USD), snapshotted into the episode
   * when it is pitched (a pilot's is scaled by its story count: scaledEpisodeCapUsd). Absent or null: no episode
   * budget, so the channel is never pitched an episode. Optional, so every guide stored before it reads as it was.
   */
  episodeCapUsd: z.number().min(1).max(1000).nullable().optional(),
});
export type ChannelProduction = z.infer<typeof ChannelProduction>;

/** When an episode asks the viewer to subscribe (publishing.subscribeAsk, SW-055). */
export const SUBSCRIBE_ASKS = ['after-first-story'] as const;
export type SubscribeAsk = (typeof SUBSCRIBE_ASKS)[number];
/** The finished episode's picture (publishing.resolution, SW-055). */
export const MASTER_RESOLUTIONS = ['1080p', '2160p'] as const;
export type MasterResolution = (typeof MASTER_RESOLUTIONS)[number];

/** How the channel's videos are uploaded (the language is identity.language). */
export const ChannelPublishing = z.strictObject({
  /** The video platform's category id ("27": Education). */
  categoryId: z.string().regex(/^\d{1,3}$/).default('27'),
  /** What Gate 2 offers first (a person still chooses). */
  defaultPrivacy: z.enum(['private', 'unlisted', 'public']).default('public'),
  madeForKids: z.boolean().default(false),
  /** The line every description ends with: how the video was made. */
  disclosureLine: Text(500).default('Illustrated and animated with AI-assisted tools; the history is researched from the sources above.'),
  /**
   * Honest curiosity: the Packager writes titles by the honest-curiosity rules (specific, a gap built on a verified
   * surprising fact, front-loaded, no listicle hype, nothing the video does not pay off), and an independent check
   * reads every title and the thumbnail's words against the approved script: one that fails is flagged with why and
   * never chosen by default. Absent or false: the packaging of the default profile, unchanged.
   */
  honestTitles: z.boolean().optional(),
  /**
   * The episode asks the viewer to subscribe, once (SW-055; the owner: "telling people to subscribe somewhere
   * throughout the video generally in the first 30% I guess but not to early maybe after the first story").
   * 'after-first-story': the presenter's one short spoken ask opens the transition after the first story (T1), about
   * a quarter of the way into a four-story episode, and no other part asks. Spoken only: no button and no words on
   * the screen (SW-031). Absent: no ask (every version stored before it, and every other channel).
   */
  subscribeAsk: z.enum(SUBSCRIBE_ASKS).optional(),
  /**
   * The finished episode's picture (SW-055; the owner: "4k scaling"). '2160p': the master is 3840×2160, the cut's
   * 1920×1080 picture scaled up (lanczos) where its captions are burned in, so libass draws the captions at 4K. The
   * stories and the frame still render at 1920×1080. Absent: '1080p' (every version stored before it).
   */
  resolution: z.enum(MASTER_RESOLUTIONS).optional(),
});
export type ChannelPublishing = z.infer<typeof ChannelPublishing>;

/** A channel's episode master picture (its profile's publishing.resolution; absent: '1080p'). */
export const masterResolutionOf = (profile: { publishing: Pick<ChannelPublishing, 'resolution'> } | null | undefined): MasterResolution => profile?.publishing.resolution ?? '1080p';
/** When a channel's episodes ask the viewer to subscribe (its profile's publishing.subscribeAsk; absent: never). */
export const subscribeAskOf = (profile: { publishing: Pick<ChannelPublishing, 'subscribeAsk'> } | null | undefined): SubscribeAsk | null => profile?.publishing.subscribeAsk ?? null;

// ── Sound effects ────────────────────────────────────────────────────────────

/**
 * Sound effects in a story's mix (SW-030): an ambience bed for each place and
 * a few spot effects on the actions on screen, far under the voice and never
 * above the music (docs/design/SOUND_EFFECTS.md). Every level is dB below the
 * narration's voice, measured the way the mixer measures music. Absent from a
 * profile: no sound effects (History & Economics, and every version stored
 * before it), and the render's prompts and mix are what they were.
 */
export const ChannelSfx = z
  .strictObject({
    ambience: z.strictObject({
      /** The beds' short-term loudness under the narrator's speech, dB below the voice in the same window. */
      underSpeechDbBelowVoice: z.number().min(12).max(60),
      /** Between narration, dB below the voice's level over all its speech. */
      betweenSpeechDbBelowVoice: z.number().min(6).max(60),
    }),
    spot: z.strictObject({
      /** A spot effect's momentary loudness, dB below the voice's level. */
      dbBelowVoice: z.number().min(10).max(60),
      /** At most this many spot effects in any minute (0: ambience only). */
      maxPerMinute: z.number().int().min(0).max(12),
    }),
    /** How long a bed fades in and out (a quarter of its length, within these); a spot effect fades out within the max. */
    fadeMs: z.strictObject({ min: z.number().int().min(50).max(3000), max: z.number().int().min(50).max(3000) }),
    /** The 'sfx-levels' check fails a measure more than this many dB short of its target. */
    toleranceDb: z.number().min(0).max(6),
    /** From a section's first word, nothing plays for this long (the narrator's first words stay clear). */
    sectionClearMs: z.number().int().min(0).max(10000),
  })
  .superRefine((s, ctx) => {
    if (s.ambience.betweenSpeechDbBelowVoice > s.ambience.underSpeechDbBelowVoice) {
      ctx.addIssue({ code: 'custom', message: 'ambience between speech is set quieter than under speech (between speech is the louder of the two)', path: ['ambience', 'betweenSpeechDbBelowVoice'] });
    }
    if (s.fadeMs.min > s.fadeMs.max) ctx.addIssue({ code: 'custom', message: 'fadeMs.min is above fadeMs.max', path: ['fadeMs', 'min'] });
  });
export type ChannelSfx = z.infer<typeof ChannelSfx>;

// ── The profile ──────────────────────────────────────────────────────────────

/** The first family of a CSS font list ('"Bebas Neue", sans-serif' → 'Bebas Neue'). */
export const firstFontFamily = (css: string): string => (css.split(',')[0] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');

const sameHex = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const PROFILE_SHAPE = {
  identity: ChannelIdentity.prefault({}),
  editorial: ChannelEditorial.prefault({}),
  narrative: ChannelNarrative.prefault({}),
  voice: ChannelVoice.prefault({}),
  visual: ChannelVisual.prefault({}),
  brand: ChannelBrand.prefault({}),
  thumbnail: ChannelThumbnail.prefault({}),
  production: ChannelProduction.prefault({}),
  publishing: ChannelPublishing.prefault({}),
  /** Sound effects in a story's mix (SW-030). Absent: none (History & Economics, and every version stored before it). */
  sfx: ChannelSfx.optional(),
};

/**
 * A channel's profile as stored with a guide version (read: every field
 * defaulted). Its sections must agree with each other: a presenter on stage
 * or in thumbnails needs a presenter, a mascot layout needs a mascot, and
 * once the brand registers colours and fonts the thumbnail and render style
 * use only those.
 */
export const ChannelProfile = z.strictObject(PROFILE_SHAPE).superRefine((p, ctx) => {
  const t = p.thumbnail;
  const needsPresenter: [boolean, (string | number)[], string][] = [
    [p.visual.presence === 'presenter-only', ['visual', 'presence'], 'a presenter-only stage'],
    [p.visual.narrator !== undefined, ['visual', 'narrator'], 'the narrator on screen'],
    [t.mascot !== 'none', ['thumbnail', 'mascot'], `a thumbnail mascot ("${t.mascot}")`],
    ...PRESENTER_THUMBNAIL_LAYOUTS.map((l): [boolean, (string | number)[], string] => [t.layouts.includes(l), ['thumbnail', 'layouts'], `the ${l} layout`]),
  ];
  for (const [needed, path, what] of needsPresenter) if (needed && !p.identity.presenter) ctx.addIssue({ code: 'custom', message: `${what} needs identity.presenter`, path });
  // The narrator is the presenter drawn over the story scenes, never cast into them: only a presenter-only stage has one.
  if (p.visual.narrator && p.visual.presence !== 'presenter-only') ctx.addIssue({ code: 'custom', message: `the narrator on screen needs visual.presence "presenter-only" (not "${p.visual.presence}")`, path: ['visual', 'narrator'] });
  // The caption band keeps clear of the narrator's corner at his largest (SW-041), in the brand's colours.
  const look = p.visual.captionLook;
  if (look) {
    for (const message of captionLookIssues(look, { narrator: p.visual.narrator })) ctx.addIssue({ code: 'custom', message, path: ['visual', 'captionLook', 'band'] });
    if (p.brand.colors.length) for (const [k, hex] of Object.entries(look.colours)) if (!p.brand.colors.some((c) => sameHex(c.hex, hex))) ctx.addIssue({ code: 'custom', message: `visual.captionLook.colours.${k} ${hex} is not one of the brand colours`, path: ['visual', 'captionLook', 'colours', k] });
  }
  for (const l of PRESENTER_THUMBNAIL_LAYOUTS) if (t.layouts.includes(l) && t.mascot === 'none') ctx.addIssue({ code: 'custom', message: `the ${l} layout needs thumbnail.mascot other than "none"`, path: ['thumbnail', 'mascot'] });

  const colors = p.brand.colors;
  if (colors.length) {
    for (const field of ['background', 'textFill', 'textStroke', 'accent'] as const) {
      const hex = t[field];
      if (hex !== null && !colors.some((c) => sameHex(c.hex, hex))) ctx.addIssue({ code: 'custom', message: `thumbnail.${field} ${hex} is not one of the brand colours`, path: ['thumbnail', field] });
    }
  }
  const families = [...new Set(p.brand.fonts.map((f) => f.family))];
  if (families.length) {
    const check = (css: string, path: (string | number)[]) => {
      if (!families.includes(firstFontFamily(css))) ctx.addIssue({ code: 'custom', message: `the font "${firstFontFamily(css)}" is not one of the brand fonts (${families.join(', ')})`, path });
    };
    check(t.fontFamily, ['thumbnail', 'fontFamily']);
    const render = p.visual.render;
    if (render) for (const role of ['display', 'body', 'caption'] as const) check(render.fonts[role], ['visual', 'render', 'fonts', role]);
  }
});
export type ChannelProfile = z.infer<typeof ChannelProfile>;
export type ChannelProfileInput = z.input<typeof ChannelProfile>;

/**
 * The fields a new channel (or a new profile for a channel) must state: its
 * creative identity has no default, so nothing of History & Economics reaches
 * another channel unless someone writes it there. A field may be stated as
 * null where null is allowed (no audience beyond the niche, for example; no
 * commissioning bands, so a person decides every idea). Commissioning is
 * stated field by field: a stated but empty commissioning would otherwise be
 * filled with History & Economics' criteria.
 */
export const PROFILE_FIELDS_WITHOUT_DEFAULT = [
  ['identity', 'descriptor'],
  ['identity', 'audience'],
  ['editorial', 'formats'],
  ['editorial', 'defaultFormat'],
  ['editorial', 'commissioning', 'criteria'],
  ['editorial', 'commissioning', 'strongAt'],
  ['editorial', 'commissioning', 'reviewAt'],
  ['editorial', 'researchFocusAreas'],
  ['editorial', 'researchLens'],
  ['narrative', 'framing'],
  ['narrative', 'fictionDevices'],
  ['visual', 'medium'],
  ['visual', 'lighting'],
  ['visual', 'shading'],
  ['visual', 'presence'],
  ['visual', 'periodCostume'],
  ['thumbnail', 'layouts'],
  ['thumbnail', 'background'],
  ['thumbnail', 'textFill'],
  ['thumbnail', 'textStroke'],
  ['thumbnail', 'fontFamily'],
  ['publishing', 'categoryId'],
  ['publishing', 'disclosureLine'],
] as const satisfies readonly (readonly [keyof typeof PROFILE_SHAPE, string, ...string[]])[];

/** An earlier new-channel template's descriptor: a placeholder, never a channel's own. */
const PLACEHOLDER_DESCRIPTOR = 'describe the new channel here';

/**
 * Whether the value at `path` is written (null counts: it is stated as none).
 * A blank is not (a template leaves these fields blank for the new channel to
 * write; no field without default may be blank), nor the placeholder.
 */
const stated = (v: unknown, path: readonly string[]): boolean => {
  let at: unknown = v;
  for (const key of path) {
    if (typeof at !== 'object' || at === null || Array.isArray(at) || !(key in at)) return false;
    at = (at as Record<string, unknown>)[key];
  }
  if (typeof at === 'string' && (at.trim() === '' || at.trim().toLowerCase() === PLACEHOLDER_DESCRIPTOR)) return false;
  return at !== undefined;
};

/**
 * A profile as a new channel or a new profile version is written: the
 * fields in PROFILE_FIELDS_WITHOUT_DEFAULT must be present, then it is read
 * as ChannelProfile (the remaining defaults are neutral: none, empty, off).
 */
export const NewChannelProfile = z
  .unknown()
  .superRefine((v, ctx) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return void ctx.addIssue({ code: 'custom', message: 'a profile is an object' });
    for (const path of PROFILE_FIELDS_WITHOUT_DEFAULT) if (!stated(v, path)) ctx.addIssue({ code: 'custom', message: 'a new profile states this (it has no default)', path: [...path] });
    const bar = (v as { production?: { lookThreshold?: unknown } }).production?.lookThreshold;
    const { min, max } = LOOK_THRESHOLD_RANGE;
    if (typeof bar === 'number' && (bar < min || bar > max)) {
      ctx.addIssue({ code: 'custom', message: `a look bar is between ${min} and ${max} (under ${min} lets scenes that look wrong pass; over ${max} re-stages nearly every scene)`, path: ['production', 'lookThreshold'] });
    }
  })
  .pipe(ChannelProfile) as unknown as z.ZodType<ChannelProfile, ChannelProfileInput>;

function deepFreeze<T extends object>(o: T): T {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
}

/** The read defaults: the History & Economics channel as the pipeline made it before profiles (a version stored before profiles reads as it). */
export const HISTORY_ECONOMICS_PROFILE: ChannelProfile = deepFreeze(ChannelProfile.parse({}));

/** A production's format: the one its key names, or the channel's default format for none. An unknown key is an error, never the default. */
export function formatOf(profile: Pick<ChannelProfile, 'editorial'>, key: string | null | undefined): ChannelFormat {
  const wanted = key ?? profile.editorial.defaultFormat;
  const format = profile.editorial.formats.find((f) => f.key === wanted);
  if (!format) throw new Error(`The channel has no format "${wanted}" (its formats: ${profile.editorial.formats.map((f) => f.key).join(', ')})`);
  return format;
}

/**
 * How long one production runs. A project is one film: a single film's
 * total, or one story of an anthology (the episode that assembles the
 * stories owns the anthology's total).
 */
export function productionMinutes(format: ChannelFormat): MinuteRange {
  return format.stories ? format.stories.minutesEach : format.totalMinutes;
}

/** How a format's video opens: its COLD_OPEN part's style (TEASER when the part has none, when it has no cold open, or no format is known). */
export function openingStyleOf(format: Pick<ChannelFormat, 'parts'> | null | undefined): OpeningStyle {
  return format?.parts.find((p) => p.part === 'COLD_OPEN')?.style ?? 'TEASER';
}

/** The guide version a production was made with, recorded on its scripts and renders. */
export const ChannelGuideRef = z.object({ id: z.uuid(), version: z.number().int().min(1) });
export type ChannelGuideRef = z.infer<typeof ChannelGuideRef>;

/** ProjectEvent types of channel guide pinning (written by @docengine/channel, listed in the pipeline's EVENT). */
export const CHANNEL_GUIDE_EVENTS = {
  /** A project bound to a channel was pinned to the channel's newest guide version. */
  PINNED: 'CHANNEL_GUIDE_PINNED',
  /** A person moved a project to its channel's newest guide version. */
  ADOPTED: 'CHANNEL_GUIDE_ADOPTED',
} as const;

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
