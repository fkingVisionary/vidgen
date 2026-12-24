import { z } from 'zod';
import { ChannelProfile, HISTORY_ECONOMICS_PROFILE, NewChannelProfile } from './channel-profile.ts';
import { ScriptStyleKeySchema } from './script-style.ts';
import { MUSIC_TONES, type MusicTone } from './music.ts';
import { eraPoints } from '../era.ts';

/**
 * Channels and their style guides (Animation Engine, Revision 1 R5). A
 * channel's style guide is data: the visual style pack, caption style, the
 * music tone profile and level rules, pacing rules and the rules a person's
 * review notes became, and the channel profile (channel-profile.ts). Every
 * guide version is immutable: adding a rule makes a new version. A project is
 * pinned to the version it was bound with and keeps it until someone adopts a
 * newer one, so a video keeps the exact guide it was made with. Planners and
 * automatic checks read the project's guide version on every video.
 */

export const CHANNEL_STATUSES = ['ACTIVE', 'PAUSED', 'ARCHIVED'] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

/** A review note's life: open until it becomes a rule or is dismissed. */
export const REVIEW_NOTE_STATUSES = ['OPEN', 'RULED', 'DISMISSED'] as const;
export type ReviewNoteStatus = (typeof REVIEW_NOTE_STATUSES)[number];

/** What part of production a guide rule governs. */
export const GUIDE_RULE_AREAS = ['visual', 'music', 'pacing', 'captions', 'writing', 'other'] as const;
export type GuideRuleArea = (typeof GUIDE_RULE_AREAS)[number];

/** Where a guide rule came from. */
export const GUIDE_RULE_SOURCES = ['review-note', 'seed', 'manual'] as const;
export type GuideRuleSource = (typeof GUIDE_RULE_SOURCES)[number];

const Text = (max: number) => z.string().trim().min(1).max(max);

export const ChannelSlug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);

/**
 * The channel's approved style anchors (Revision 2, Q1): media asset ids of
 * reference images a person approved. Every cast generation passes them as
 * reference images (the character anchor for characters, poses and props;
 * the set anchor, else the character anchor, for sets), and the vision
 * checks compare against them. Null: none yet (text-only generation, flagged).
 */
export const ChannelStyleAnchors = z.object({
  character: z.uuid().nullable().default(null),
  set: z.uuid().nullable().default(null),
});
export type ChannelStyleAnchors = z.infer<typeof ChannelStyleAnchors>;
export const NO_STYLE_ANCHORS: ChannelStyleAnchors = { character: null, set: null };

/** The look every generated picture of the channel is prompted with (described, never imitated by name). */
export const ChannelStylePack = z.object({
  name: Text(80),
  /** Appended to every image prompt. */
  promptFragment: Text(600),
  /** Looks never wanted (sent as the negative prompt, checked by the vision pass). */
  bannedLooks: z.array(Text(80)).max(20),
  /** Approved reference images (a guide version stored before Revision 2 reads as none). */
  anchors: ChannelStyleAnchors.default(NO_STYLE_ANCHORS),
  /**
   * The approved reference images of a story in the modern band (MODERN-1, SW-043): a figure in modern dress and a
   * modern place in the same look, so a story from the last decades is not drawn against a period figure and room.
   * None (the default, and every version stored before): the anchors above serve every story.
   */
  modernAnchors: ChannelStyleAnchors.default(NO_STYLE_ANCHORS),
});
export type ChannelStylePack = z.infer<typeof ChannelStylePack>;

/** The modern band's length when the channel has no era setting (EraPolicy.recentYears' default). */
export const DEFAULT_RECENT_YEARS = 50;

const DECADE_WORDS: Readonly<Record<string, number>> = { twenties: 20, thirties: 30, forties: 40, fifties: 50, sixties: 60, seventies: 70, eighties: 80, nineties: 90 };
const DECADE_CENTURIES: Readonly<Record<string, number>> = { seventeen: 1700, eighteen: 1800, nineteen: 1900, twenty: 2000 };
/** A decade in words ("the nineties", "the eighteen-nineties", "the twenty-twenties"). */
const DECADE_IN_WORDS = new RegExp(`\\b(?:(${Object.keys(DECADE_CENTURIES).join('|')})[-\\s]+)?(${Object.keys(DECADE_WORDS).join('|')})\\b`, 'gi');
/** People's ages, which are no decade: "in her nineties", "a couple in their late seventies and eighties". */
const AGES_IN_WORDS = (() => {
  const decade = `(?:(?:early|mid|late)[-\\s]+)?(?:${Object.keys(DECADE_WORDS).join('|')})`;
  return new RegExp(`\\b(?:his|her|their|my|your|our|its)\\s+${decade}(?:\\s*(?:,|and|or|to|-)\\s*${decade})*\\b`, 'gi');
})();
/** A decade of the last century in two digits, marked so ("the '90s", "the early 70s"): "90s" alone may be seconds. */
const DECADE_IN_TWO_DIGITS = /(?:(?<![\p{L}\d])['’]|\bthe\s+(?:(?:early|mid|late)[-\s]+)?)([2-9])0s\b/giu;
const CENTURY_WORDS = ['eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
/** A century, with the part of it named before it ("late 20th century", "the end of the nineteenth century"). */
const CENTURY = new RegExp(String.raw`\b(?:(early|beginning of the|turn of the)|(late|end of the))?[-\s]*((?:\d{1,2}(?:st|nd|rd|th)|${CENTURY_WORDS.join('|')})[-\s]+centur(?:y|ies)(?:\s+B\.?C\.?(?:E\.?)?)?)`, 'gi');

/**
 * The latest year (1000-2999, never one BC) a story's time and place names ("Stockholm, September 2009" → 2009;
 * null: none).
 * KI-929: a time named with no four-digit year is read too, by the era labels' parser (eraPoints), so a story of "the
 * nineties" or "the late twentieth century" is not drawn as a period piece for want of a year. A decade in words is
 * its first year, as "the 1990s" is 1990; a century is its middle year, or the middle of its first or last third when
 * the label says early or late. A time named as today's ("the 21st century") is left to storyIsModern, as before.
 */
export function storyYear(period: string | null | undefined): number | null {
  const text = period ?? '';
  const years = [...text.matchAll(/(?<!\d)([12]\d{3})(?!\d)(?!\s*(?:BCE?\b|B\.C\.))/gi)].map((m) => Number(m[1]));
  if (years.length) return Math.max(...years);
  if (NOW_WORDS.test(text)) return null;
  for (const m of text.replace(AGES_IN_WORDS, ' ').matchAll(DECADE_IN_WORDS)) years.push((DECADE_CENTURIES[m[1]?.toLowerCase() ?? ''] ?? 1900) + DECADE_WORDS[m[2]!.toLowerCase()]!);
  for (const m of text.matchAll(DECADE_IN_TWO_DIGITS)) years.push(1900 + Number(m[1]) * 10);
  for (const m of text.matchAll(CENTURY)) {
    const label = m[3]!.replace(new RegExp(`^(?:${CENTURY_WORDS.join('|')})`, 'i'), (w) => `${CENTURY_WORDS.indexOf(w.toLowerCase()) + 11}th`);
    const century = eraPoints(label, new Date().getUTCFullYear()).find((p) => p.to > p.from);
    if (!century) continue;
    const third = (century.to - century.from + 1) / 3;
    years.push(m[1] ? Math.round(century.from + third / 2) : m[2] ? Math.round(century.to - third / 2) : Math.floor((century.from + century.to) / 2));
  }
  const named = years.filter((y) => y >= 1000 && y <= 2999);
  return named.length ? Math.max(...named) : null;
}

/** A time named in words that is today's ("the present day", "contemporary London", "the 21st century"). */
const NOW_WORDS = /\b(?:present[- ]day|today|nowadays|contemporary|21st[- ]century|twenty-first[- ]century)\b/i;

/**
 * A time an era names that storyYear cannot put a year to: a date BC or AD, a year or century before 1000 ("the 800s",
 * "9th century"), a named age ("Dutch Golden Age", "Victorian London", "the Roman Empire"). Such an era says when, and
 * it is a period.
 */
const NAMED_AGE =
  /\b(?:centur(?:y|ies)|millenni(?:um|a)|ages?|era|epoch|ancient|antiquity|classical|medieval|renaissance|baroque|enlightenment|victorian|edwardian|georgian|regency|tudor|elizabethan|jacobean|colonial|dynasty|reign|empire|prehistoric|neolithic|wartime|interwar|post-?war|pre-?war|revolution|reformation|crusades?)\b|\b\d{1,3}0s\b/i;
const DATED_BC_AD = /\b(?:B\.?C\.?(?:E\.?)?|A\.?D\.?|C\.?E\.?)(?![\p{L}\d])/u;
export const namesAnAge = (era: string): boolean => NAMED_AGE.test(era) || DATED_BC_AD.test(era);

/**
 * NS-2: looser words for today's time ("modern-day Tokyo", "the present", "current", "recent years"). Read only where
 * the label names no other time at all: no year, decade or century that storyYear reads, no age (namesAnAge) and no
 * figure ("a recent dig at a 9th-century site" is still of its century). Not "modern" by itself: "early modern Europe"
 * and "the modern era" are the past.
 */
const NOW_WORDS_LOOSE = /\b(?:modern[- ]day|the present|current(?:ly)?|recent(?:ly)?|this (?:year|decade|century))\b/i;

/**
 * NS-2: the look the owner chose for a story, over the one its time and place say: of today (the channel's modern figure
 * and place) or of the past (its usual ones). Kept with the project (metadata.look) and carried by each render's job.
 */
export const StoryLookChoice = z.enum(['MODERN', 'PERIOD']);
export type StoryLookChoice = z.infer<typeof StoryLookChoice>;

/** Whether a story is in the modern band: its year within the channel's last `recentYears`, or, with no year named, a time named as today's. */
export function storyIsModern(period: string | null | undefined, recentYears: number = DEFAULT_RECENT_YEARS, now: number = new Date().getUTCFullYear()): boolean {
  const year = storyYear(period);
  if (year !== null) return year >= now - recentYears;
  const text = period ?? '';
  return NOW_WORDS.test(text) || (NOW_WORDS_LOOSE.test(text) && !/\d/.test(text) && !namesAnAge(text));
}

/**
 * The style anchors a story is drawn with: the modern ones for a story in the modern band when the channel has a
 * modern figure approved (its modern place, else its modern figure, for sets), else the channel's anchors. What the
 * owner chose for the story (NS-2) stands over what its time and place say.
 */
export function anchorsFor(style: Pick<ChannelStylePack, 'anchors' | 'modernAnchors'>, period: string | null | undefined, recentYears: number = DEFAULT_RECENT_YEARS, now?: number, chosen?: StoryLookChoice | null): { anchors: ChannelStyleAnchors; modern: boolean } {
  const modern = style.modernAnchors;
  if (modern.character && (chosen ? chosen === 'MODERN' : storyIsModern(period, recentYears, now))) return { anchors: modern, modern: true };
  return { anchors: style.anchors, modern: false };
}

export const ChannelCaptionStyle = z.object({
  preset: z.enum(['subtitle', 'shorts']),
  maxLines: z.number().int().min(1).max(3),
  maxCharsPerLine: z.number().int().min(12).max(80),
  highlightCurrentWord: z.boolean(),
});
export type ChannelCaptionStyle = z.infer<typeof ChannelCaptionStyle>;

const ToneList = z.array(z.enum(MUSIC_TONES)).max(MUSIC_TONES.length).refine((t) => new Set(t).size === t.length, 'tones repeat');

/** Which music a channel may use and how loud (R4). */
export const MusicToneProfile = z
  .object({
    allowedTones: ToneList.refine((t) => t.length > 0, 'at least one allowed tone'),
    bannedTones: ToneList,
    /** Under speech the music sits at least this far below the voice (short-term loudness of the stems). */
    underSpeechDbBelowVoice: z.number().min(6).max(40).default(20),
    /** Between narration it may rise to this far below the voice. */
    betweenSpeechDbBelowVoice: z.number().min(0).max(40).default(8),
    /** False: a score, placed where it earns its place; true: a bed may run under everything. */
    wallToWall: z.boolean().default(false),
    /**
     * True: one track is held through each section of the story and changes only where the section does (a second
     * track follows only where the first runs out); false: a cue per run of scenes that want the same tone (MUSIC-2).
     */
    holdPerSection: z.boolean().default(false),
    /**
     * True (MUSIC-2): the two figures are what is heard. The music plays without the voice's duck, and its envelope
     * alone lowers it under the words. False (as before): the figures are set before a duck that takes the music
     * down further wherever the narrator talks (about 10 dB more for a narrator).
     */
    levelsAsHeard: z.boolean().default(false),
  })
  .refine((p) => !p.allowedTones.some((t) => p.bannedTones.includes(t)), { message: 'a tone is both allowed and banned', path: ['bannedTones'] })
  .refine((p) => p.betweenSpeechDbBelowVoice <= p.underSpeechDbBelowVoice, { message: 'between narration music may not be quieter than under speech', path: ['betweenSpeechDbBelowVoice'] });
export type MusicToneProfile = z.infer<typeof MusicToneProfile>;

export const PacingRules = z.object({
  /** No static hold longer than this: an actor action, prop move or pop at least this often (R6). */
  maxStaticHoldMs: z.number().int().min(500).max(20_000).default(3000),
  /** A shot never runs longer than this. */
  maxShotMs: z.number().int().min(1000).max(60_000).default(8000),
  /** A hint for the scene planner: cuts per narrated sentence. */
  cutsPerSentence: z.number().min(0).max(4).default(1),
  /** Comic beats (pops, gags) per minute, a hint (null: no target). */
  jokesPerMinute: z.number().min(0).max(30).nullable().default(null),
  /**
   * Words drawn on the picture: none (the default: the captions carry the narration; floating words like "LEGEND"
   * looked tacky), marks ("!" and "?" only) or words. The fiction/illustration corner labels are never affected.
   */
  onScreenText: z.enum(['none', 'marks', 'words']).default('none'),
});
export type PacingRules = z.infer<typeof PacingRules>;

export const GuideRuleId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** One rule of a channel's guide: a person's review note made general, or a seed. */
export const GuideRule = z.object({
  id: GuideRuleId,
  area: z.enum(GUIDE_RULE_AREAS),
  text: Text(1000),
  source: z.enum(GUIDE_RULE_SOURCES),
  /** ISO time. */
  createdAt: z.iso.datetime(),
});
export type GuideRule = z.infer<typeof GuideRule>;

/** One version of a channel's style guide, as stored. */
export const ChannelStyleGuideContent = z.object({
  visualStyle: ChannelStylePack,
  captionStyle: ChannelCaptionStyle,
  musicTone: MusicToneProfile,
  pacing: PacingRules,
  /** How the channel's videos are written (script-style.ts): every writing stage follows it. Older versions: DOCUMENTARY. */
  scriptStyle: ScriptStyleKeySchema.default('DOCUMENTARY'),
  rules: z.array(GuideRule).max(200).refine((r) => new Set(r.map((x) => x.id)).size === r.length, 'rule ids repeat'),
  /** Identity, formats, commissioning, narrative, voice, visual, brand, thumbnail, production, publishing. Versions stored before profiles: the read defaults (History & Economics). */
  profile: ChannelProfile.prefault({}),
});
export type ChannelStyleGuideContent = z.infer<typeof ChannelStyleGuideContent>;

/** A guide version as a new channel is created with: its profile states the creative fields (NewChannelProfile), never inheriting them. */
export const NewChannelGuideContent = ChannelStyleGuideContent.extend({ profile: NewChannelProfile });

export const DEFAULT_CAPTION_STYLE: ChannelCaptionStyle = { preset: 'subtitle', maxLines: 2, maxCharsPerLine: 40, highlightCurrentWord: true };
export const DEFAULT_PACING_RULES: PacingRules = { maxStaticHoldMs: 3000, maxShotMs: 8000, cutsPerSentence: 1, jokesPerMinute: null, onScreenText: 'none' };

/** The default look (R1): cut-out cartoon. */
export const CARTOON_STYLE_PACK: ChannelStylePack = {
  name: 'Cut-out cartoon',
  promptFragment: 'simple 2D cartoon, giant round heads, stick-thin arms and legs, dot eyes, flat colours, no shading, wobbly black outline, comedic history web animation',
  bannedLooks: ['photoreal', 'oil painting', '3D render'],
  anchors: NO_STYLE_ANCHORS,
  modernAnchors: NO_STYLE_ANCHORS,
};

const HISTORY_TONES: MusicTone[] = ['serious', 'curious', 'dramatic', 'tense', 'melancholy', 'wonder'];

/** The seeded history & economics channel (R5: today's two review notes are its first rules). */
export const HISTORY_ECONOMICS_CHANNEL = {
  slug: 'history-economics',
  name: 'History & Economics',
  niche: 'Economic history explained with cut-out cartoon storytelling',
} as const;

export const HISTORY_ECONOMICS_SEED_RULES: readonly Omit<GuideRule, 'createdAt'>[] = [
  { id: 'no-photoreal-paintings-characters-act', area: 'visual', text: 'No near-photoreal painted look; characters must act on the narration.', source: 'seed' },
  { id: 'music-score-not-wall-to-wall', area: 'music', text: 'Music: never playful/novelty; a score, not wall-to-wall; at least 20 dB under speech.', source: 'seed' },
];

/** Revision 2 (the first production render's review, made rules): added to the guide by the seed when missing. */
export const HISTORY_ECONOMICS_QUALITY_RULES: readonly Omit<GuideRule, 'createdAt'>[] = [
  { id: 'visual-style-anchors-every-picture', area: 'visual', text: 'Every cast picture is drawn from the channel style anchors and passes the asset QA before it is reused.', source: 'seed' },
  { id: 'visual-one-person-period-costume', area: 'visual', text: 'One person per character, always in a period costume with distinguishing features; never a bare figure, never a group in one sprite.', source: 'seed' },
  { id: 'visual-sprites-white-light-tinted', area: 'visual', text: 'Sprites are drawn in flat even light on pure white; night and dusk are a tint over the stage, never painted into a sprite.', source: 'seed' },
  { id: 'pacing-staged-never-text-cards', area: 'pacing', text: 'Every shot is staged visually (legend and no-people shots too); text cards only for the title and chapter openers.', source: 'seed' },
];

export function historyEconomicsGuide(createdAt: string): ChannelStyleGuideContent {
  return ChannelStyleGuideContent.parse({
    visualStyle: CARTOON_STYLE_PACK,
    captionStyle: DEFAULT_CAPTION_STYLE,
    musicTone: { allowedTones: HISTORY_TONES, bannedTones: ['playful', 'novelty'], underSpeechDbBelowVoice: 20, betweenSpeechDbBelowVoice: 8, wallToWall: false },
    pacing: DEFAULT_PACING_RULES,
    rules: HISTORY_ECONOMICS_SEED_RULES.map((r) => ({ ...r, createdAt })),
    profile: HISTORY_ECONOMICS_PROFILE,
  });
}

// ── Inputs ───────────────────────────────────────────────────────────────────

export const CreateChannelInput = z.object({
  slug: ChannelSlug,
  name: Text(120),
  niche: Text(300).nullable().default(null),
  guide: NewChannelGuideContent,
});
export type CreateChannelInput = z.input<typeof CreateChannelInput>;

/** A channel's new profile: the whole profile (a new guide version), its creative fields stated. */
export const SetChannelProfileInput = z.object({ profile: NewChannelProfile }).strict();
export type SetChannelProfileInput = z.input<typeof SetChannelProfileInput>;

/** What the anchors service is asked: the asset ids to make the channel's anchors (omitted: kept; null: cleared). */
export const SetStyleAnchorsInput = z
  .object({ character: z.uuid().nullable().optional(), set: z.uuid().nullable().optional() })
  .strict()
  .refine((v) => v.character !== undefined || v.set !== undefined, 'name an anchor to set');
export type SetStyleAnchorsInput = z.infer<typeof SetStyleAnchorsInput>;

/** PUT /api/channels/:ref/modern-anchors: the modern figure and place the owner picked from the candidates (MODERN-1). */
export const SetModernAnchorsInput = z.object({ character: z.uuid(), set: z.uuid() }).strict();
export type SetModernAnchorsInput = z.infer<typeof SetModernAnchorsInput>;

export const AddGuideRuleInput = z.object({
  area: z.enum(GUIDE_RULE_AREAS),
  text: Text(1000),
  /** Made from the text when omitted. */
  id: GuideRuleId.optional(),
});
export type AddGuideRuleInput = z.infer<typeof AddGuideRuleInput>;

/** What a review note is about: a render (by id) or anything else, by a free reference. */
export const ReviewNoteTarget = z.object({
  /** sample and episode: the sample page's and Watch and approve's notes (docs/design/LEARNING_LOOP.md §5.3). */
  kind: z.enum(['render', 'storyboard', 'cast', 'sample', 'episode', 'other']),
  ref: Text(200),
});
export type ReviewNoteTarget = z.infer<typeof ReviewNoteTarget>;

export const AddReviewNoteInput = z.object({
  target: ReviewNoteTarget,
  text: Text(4000),
  projectId: z.uuid().nullable().default(null),
});
export type AddReviewNoteInput = z.input<typeof AddReviewNoteInput>;
