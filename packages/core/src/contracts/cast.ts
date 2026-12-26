import { z } from 'zod';

/**
 * The cast library (Animation Engine, Revision 1 R2): per channel, reused
 * across videos. A character has a base sprite and poses, each a sprite
 * generated with the base as reference image and keyed out of its plain
 * white background; props and sets (backgrounds) likewise. A video only
 * generates what the library lacks. Real historical people are never given
 * an invented likeness: they appear as clearly generic cartoon figures
 * labelled by name (REAL_LABELLED), or not at all.
 */

/** What a character stands for. */
export const CAST_BASES = ['FICTION', 'RECONSTRUCTION', 'GENERIC', 'REAL_LABELLED'] as const;
export type CastBasis = (typeof CAST_BASES)[number];

/**
 * Review state of a library item (characters, poses, props, sets). Revision 2:
 * an item is reused only when APPROVED (it passed the asset QA: vision check
 * against the style anchor + deterministic key-out checks); REJECTED: it
 * failed QA after its regenerations (staging avoids it); DRAFT: made before
 * QA existed or not checked; RETIRED: withdrawn (regenerated when needed).
 */
export const CAST_ASSET_STATUSES = ['DRAFT', 'APPROVED', 'RETIRED', 'REJECTED'] as const;
export type CastAssetStatus = (typeof CAST_ASSET_STATUSES)[number];

/** The core pose vocabulary; other keys are allowed (free-form, same spelling rules). */
export const CAST_POSE_KEYS = ['neutral', 'point', 'hold', 'hand-over', 'talk', 'shocked', 'laugh', 'sad', 'think', 'walk', 'cheer'] as const;
export type CastPoseKey = (typeof CAST_POSE_KEYS)[number];

/**
 * How each core pose is described in its prompt. Directional poses face the viewer's RIGHT (Revision 2): the stage
 * flips an actor to face the action, so every sprite must face the same way when unflipped.
 */
export const CAST_POSE_DESCRIPTIONS: Readonly<Record<CastPoseKey, string>> = {
  neutral: 'standing relaxed, arms at the sides, facing the viewer',
  point: "pointing to the viewer's right with one arm fully outstretched, body turned three-quarters to the right",
  hold: 'holding an object up in front of the chest with both hands',
  'hand-over': "reaching to the viewer's right with one arm, handing something over",
  talk: 'talking with the mouth wide open, one hand raised in a gesture',
  shocked: 'shocked, eyes wide, mouth a big O, hands up beside the face',
  laugh: 'laughing with head tilted back, mouth wide open',
  sad: 'sad, head down, shoulders slumped, mouth turned down',
  think: 'thinking, one hand on the chin, looking upward',
  walk: "walking to the viewer's right in mid-stride, side view facing right",
  cheer: 'cheering with both arms raised high, big smile',
};

export const CastKey = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60);
export const PoseKey = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(40);

const Text = (max: number) => z.string().trim().min(1).max(max);

/**
 * Words that make a character request a group (Revision 2: one person per
 * character — a "group" sprite came out as one body with three heads). The
 * words found, or none. Plural people nouns, collectives and counts.
 */
const COLLECTIVE = /\b(groups?|crowds?|gathering|assembly|council|committee|colleges?|guilds?|members|people|persons|men|women|couple|trio|family|families|townsfolk|villagers|everyone)\b/gi;
const PLURAL_ROLE = /\b(pair|traders|merchants|florists|buyers|sellers|dealers|growers|farmers|craftsmen|weavers|citizens|soldiers|sailors|workers|officials|magistrates|regents|brothers|sisters|several|many|two|three|four|five|six|dozens?|hundreds?|[a-z]+s of the)\b/gi;
const found = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => m[0]!.toLowerCase());
/** The group words of a character request: collectives anywhere, plural roles and counts in its name. */
export function groupWords(name: string, description = ''): string[] {
  return [...new Set([...found(COLLECTIVE, `${name} ${description}`), ...found(PLURAL_ROLE, name)])];
}

/** Why a character that names several people is refused. */
export const ONE_PERSON = 'a character is one person: a group is cast as separate characters';

const anyOf = (...words: string[]) => new RegExp(`^(?:${words.join(' ').replaceAll(' ', '|')})$`);
/** What follows one of these says more of a person, never who they are: "the leader | of the robbers". */
const NAME_ENDS = anyOf(
  'of from at in with without no who whose on for outside inside by behind beside near under to that against between',
  'among around as dressed called known holding wearing carrying guarding watching driving leading working standing',
  'sitting waiting showing',
);
const COUNT = anyOf(
  '\\d+ two three four five six seven eight nine ten both all several many some few dozen dozens hundred hundreds',
  'thousand thousands',
);
/** "Policemen", "townspeople"; an abdomen and Carmen are neither. */
const MEN = '(?!(?:abdo|car|o|speci|ye)men$)[a-z]*(?:men|women|people|folk)';
/** Several people under one word. A force, a court or a company is a body someone is from, never counted here. */
const TOGETHER = anyOf(
  'groups? gangs? crowds? mobs? police staff crews? teams? squads? jury juries press media paparazzi public army navy',
  'patrols? troops? militia people persons folk family families couples? pairs? trio duo councils? committees?',
  'assembly gathering audience congregation choir delegation guilds? unions? colleges? clergy children everyone',
  `everybody members others rest ${MEN}`,
);
/** Plurals that are people wherever they stand, in a title's capital letters too ("Bank Robbers"). */
const PEOPLE_PLURAL = anyOf(
  'accomplices adults agents boys brothers burglars buyers bystanders cashiers citizens clerks colleagues commuters',
  'cops couriers criminals crooks customers dealers demonstrators detectives doctors drivers employees engineers',
  'farmers figures firefighters florists friends gangsters girls growers guards guests hijackers hostages inmates',
  'investigators journalists judges kidnappers kids lawyers magistrates mechanics merchants mourners neighbou?rs',
  'negotiators nuns nurses officers officials onlookers operators paramedics passengers photographers pilots',
  'prisoners prosecutors protesters regents relatives reporters residents robbers sailors shoppers sisters smugglers',
  'soldiers spectators students suspects technicians teenagers tellers thieves tourists traders twins victims',
  'villagers visitors weavers witnesses workers',
);
/** A plural by its ending ("hostages"), and none that only look like one ("boss", "genius", "Lars", "Mrs"). */
const PLURAL = /^(?!(?:anders|charles|claes|hans|james|jones|lars|mats|moses|nils)$)[a-z]{3,}(?<![aius])s$/;

/**
 * The words that say who a cast entry is (KI-978), in small letters and without the article: its name up to the word
 * that says where they are from, what they hold or whom they belong to, and without a number at the end. "The leader of
 * the robbers" is "leader", "Helicopter crew member 2" is "helicopter crew member"; the last of them is its noun.
 */
export function castHead(name: string): string[] {
  const words: string[] = [];
  // A hyphen inside a word joins two ("ex-soldier"); one that stands alone ends the name, as any other dash does.
  for (const raw of name.toLowerCase().replace(/(\S)-(?=\S)/g, '$1 ').replace(/[–—]/g, ' : ').split(/\s+/)) {
    const word = raw.replace(/^['"“”‘’#]+|['"“”‘’.!?]+$/g, '');
    const [head, rest] = word.split(/[:(,;/]|^-/, 2);
    if (head && words.length && NAME_ENDS.test(head)) break;
    if (head && (words.length || !/^(?:an?|the)$/.test(head))) words.push(head);
    // A bracket, a comma or a colon ends the name; so does the end of a sentence (a place's name is often its words).
    if (words.length && (rest !== undefined || /[a-z]{4,}[.!?]$/.test(raw))) break;
  }
  const numbered = words.length > 1 && COUNT.test(words.at(-1)!) && !/^(?:all|first|last|other)$/.test(words.at(-2)!);
  if (numbered) words.pop();
  if (numbered && words.length > 1 && /^(?:nr|number)$/.test(words.at(-1)!)) words.pop();
  return words;
}

/** Several people in the words a description opens with. */
const MANY_OF = anyOf('groups? gangs? crowds? mobs? teams? crews? squads? trio dozens? hundreds');
/** One word for a few people who belong together. */
const FEW = anyOf('couples? pairs? trio duo family families');
/** Several people as a description opens with them. Not a force or a staff: "hotel staff" is said of one porter too. */
const PEOPLE_FIRST = anyOf('persons children members everyone everybody', MEN);
/** What follows a word for people, where it says what they do and not who one of them is ("a family | man"). */
const GOES_ON = /^(?:[a-z]+(?:ing|ed)|all|each|sat|stood|laden|together)$/;

/**
 * A description that opens by naming several ("two men in grey", "people with shopping bags", "an elderly couple");
 * "both hands in his pockets" and "a family man" are one person's.
 */
function opensWithSeveral(description: string): boolean {
  const opening = description.trim().toLowerCase().replace(/^(?:an?|the)\s+/, '');
  const words = opening.split(/[^a-z\d-]+/, 5);
  if (words.slice(0, 3).some((w, i) => MANY_OF.test(w) && words[i + 1] === 'of')) return true;
  const people = (w: string) => PEOPLE_PLURAL.test(w) || TOGETHER.test(w);
  if (COUNT.test(words[0]!) && words.slice(1, 4).some(people)) return true;
  // The first phrase ends at a comma, at "and" and at what says where they are ("men | and women", "people | with").
  const phrase = opening.split(/[,;.:(]/, 1)[0]!.split(/\s+/);
  const end = phrase.findIndex((w) => NAME_ENDS.test(w) || /^(?:and|or)$/.test(w));
  const first = end < 0 ? phrase : phrase.slice(0, end);
  const at = first.slice(0, 4).findIndex((w) => FEW.test(w) || PEOPLE_FIRST.test(w) || PEOPLE_PLURAL.test(w));
  if (at < 0 || (at + 1 < first.length && !GOES_ON.test(first[at + 1]!))) return false;
  // "A pair of glasses" and "a couple of days" are no people.
  return !FEW.test(first[at]!) || phrase[at + 1] !== 'of' || phrase.slice(at + 2, at + 5).some(people);
}

/**
 * Whether a cast entry names several people (KI-978): its noun is one word for many ("the police"), a count ("three
 * robbers") or a plural ("the robbers"), or its description opens by saying so ("a crowd of onlookers"). Only the
 * entry's own noun is read: "a college student", "a family man" and "the boss of the gang" are one person each, and
 * were cast as three strangers for a word that says where they belong. A plural written as a name is one only where it
 * can be nothing else ("Bank Robbers", "The Smugglers"; "Thomas Andrews" and "the pilot Thomas Andrews" are a man).
 */
export function namesSeveral(name: string, description = ''): boolean {
  const head = castHead(name);
  const noun = head.at(-1) ?? '';
  if (TOGETHER.test(noun) || COUNT.test(noun) || PEOPLE_PLURAL.test(noun)) return true;
  if (noun.endsWith('s') && head.slice(0, -1).some((w) => COUNT.test(w))) return true;
  const alone = head.length === 1 && /^\s*the\s/i.test(name);
  if (PLURAL.test(noun) && (alone || new RegExp(`\\b${noun}\\b`).test(name))) return true;
  return opensWithSeveral(description);
}

/**
 * Whether a name that may be a group's or not ("Wardens", "The couple next door") is one, by a description that opens
 * with several people. A name that is plainly one person's ("Detective") stays one, whatever its description says.
 */
export function describesSeveral(name: string, description: string): boolean {
  const head = castHead(name);
  return (PLURAL.test(head.at(-1) ?? '') || head.some((w) => FEW.test(w))) && opensWithSeveral(description);
}

/** The structured result of one cast item's asset QA (stored on the row). */
export const CastQaVision = z.object({
  singleFigure: z.boolean(),
  fullBody: z.boolean(),
  plainWhiteBackground: z.boolean(),
  matchesStyleAnchor: z.boolean(),
  periodAppropriate: z.boolean(),
  noText: z.boolean(),
  keyoutClean: z.boolean(),
  /** A pose only: the same person as the BASE DRAWING (face, facial hair, hair, costume colours); null for other kinds. */
  sameCharacter: z.boolean().nullable().optional(),
  /** Short notes on what is wrong (empty when nothing). */
  issues: z.array(z.string().trim().min(1).max(300)).max(8),
});
export type CastQaVision = z.infer<typeof CastQaVision>;

export const CastQaKeyout = z.object({
  ok: z.boolean(),
  /** Fraction of the canvas border that keyed out transparent (1: all). */
  borderTransparent: z.number().min(0).max(1),
  /** Opaque subject area, fraction of the canvas. */
  subjectArea: z.number().min(0).max(1),
  /** Fraction of the subject's pixels with partial alpha (a dirty key when high). */
  partialAlpha: z.number().min(0).max(1),
  problems: z.array(z.string()),
});
export type CastQaKeyout = z.infer<typeof CastQaKeyout>;

/** One generation attempt's QA. */
export const CastQaAttempt = z.object({
  seed: z.number().int(),
  passed: z.boolean(),
  /** Null: no vision check ran (a mock AI, or the call could not be made). */
  vision: CastQaVision.nullable(),
  /** Null for sets (nothing keyed). */
  keyout: CastQaKeyout.nullable(),
  /** Why it failed, in words. */
  reasons: z.array(z.string()),
  /**
   * Painted without the style anchor as its reference (PILOT-FIX-5b: a person whose pictures took the anchor's clothes
   * instead of the brief's), its look said in words; judged by the same QA, beside the anchor. Absent: with it.
   */
  withoutStyleReference: z.boolean().optional(),
});
export type CastQaAttempt = z.infer<typeof CastQaAttempt>;

/** The most attempts a cast row's QA record holds. */
export const CAST_QA_RECORD_MAX_ATTEMPTS = 6;

/**
 * An approved person's picture checked again under a newer QA (FIX-AT-SOURCE, SW-049): story 1's third render reused
 * crew drawn with helicopters beside their heads and poses with a third hand, approved before the checks that catch
 * them existed. A render checks each approved person it shows once under the current re-check version, before any scene
 * uses it; one that fails is drawn again in that render, and a picture that fails is never used.
 */
export const CastQaRecheck = z.object({
  /** The re-check's version (RECHECK_VERSION): a picture checked under another is checked again. */
  version: z.string(),
  at: z.iso.datetime(),
  passed: z.boolean(),
  /** What it found, in words (empty when it passed). */
  reasons: z.array(z.string()).max(16),
});
export type CastQaRecheck = z.infer<typeof CastQaRecheck>;

/** What a cast row records about its QA. */
export const CastQaRecord = z.object({
  status: z.enum(['APPROVED', 'REJECTED', 'UNCHECKED']),
  /** The anchor asset ids it was generated and judged with. */
  anchors: z.array(z.string()),
  attempts: z.array(CastQaAttempt).max(CAST_QA_RECORD_MAX_ATTEMPTS),
  /** The contact-sheet review's notes it was regenerated with, if any. */
  reviewNotes: z.array(z.string()).max(8).default([]),
  /**
   * Drawing defects the look judge saw in this picture on screen, in a later render (two pupils in one eye): the next
   * render that uses the item draws it again once, told them, and the mark goes with that redraw. Absent: none.
   */
  lookDefects: z.array(z.string()).max(8).optional(),
  /** The last re-check of the approved picture (CastQaRecheck); absent: never re-checked. */
  recheck: CastQaRecheck.optional(),
  /** The image model the picture was drawn with (MODEL-2, SW-050); absent: drawn before it was stored (its guide version's). */
  model: z.string().max(100).optional(),
  /**
   * An approved picture drawn again for the channel's new image model, whose redraw failed its QA: the approved picture
   * was kept, and it is not drawn again for that model (MODEL-2, SW-050). Absent: never tried.
   */
  modelRedraw: z.object({ model: z.string().max(100), at: z.iso.datetime(), passed: z.boolean() }).optional(),
  /**
   * NS-3: this is the one round more a rejected item gets in a render asked for after its rejection. Rejected again, it
   * is not tried again in the same words. Absent: it was not given one.
   */
  freshRound: z.boolean().optional(),
  checkedAt: z.iso.datetime(),
});
export type CastQaRecord = z.infer<typeof CastQaRecord>;

/**
 * KI-966: a drawing its owner asked for again on the channel's page, kept on the drawing's QA record (`redrawAsked`): the
 * next render that uses it draws it once more, told the note. `redrawTried`: what came of the last one (`refused`: the
 * image provider would not draw it with that note; the note is not sent again).
 */
export const CastRedrawAsked = z.object({ note: z.string().min(1).max(200), by: z.string().max(200), at: z.iso.datetime() });
export type CastRedrawAsked = z.infer<typeof CastRedrawAsked>;
export const CastRedrawTried = z.object({ note: z.string().max(200), at: z.iso.datetime(), renderId: z.string(), drawn: z.boolean(), refused: z.boolean().optional() });
export type CastRedrawTried = z.infer<typeof CastRedrawTried>;

export const CAST_REDRAW_KINDS = ['character', 'pose', 'prop', 'set'] as const;
export type CastRedrawKind = (typeof CAST_REDRAW_KINDS)[number];

/**
 * The presenter's sets in a channel's library (their keys), painted by the episode's frame render and never by a story's:
 * @docengine/episode-media's PRESENTER_SETS (l0-frame.test.ts in the judge package reads that the two agree).
 */
export const PRESENTER_SET_KEYS = ['presenter-studio', 'presenter-archive', 'presenter-map-room'] as const;

/** What the page sends: the drawing, and what is wrong with it (null: keep it after all). */
export const CastRedrawInput = z.object({ kind: z.enum(CAST_REDRAW_KINDS), id: z.uuid(), note: z.string().trim().min(3).max(200).nullable() }).strict();
export type CastRedrawInput = z.infer<typeof CastRedrawInput>;

/** The likeness rule every REAL_LABELLED character carries. */
export const REAL_LIKENESS_RULE = 'Never a likeness of the real person: a clearly generic cartoon figure, always labelled by name on screen.';

/** What `ensureCharacter` is asked for. */
export const CastCharacterSpec = z
  .object({
    key: CastKey,
    name: Text(120),
    /** How the character looks (prompted, except for REAL_LABELLED). */
    description: Text(800),
    role: Text(200),
    basis: z.enum(CAST_BASES),
    /**
     * REAL_LABELLED only: the generic figure drawn instead of a likeness ("a 17th-century Dutch merchant in a black
     * coat and white collar"). It must not name the person.
     */
    genericFigure: Text(400).optional(),
    likenessRule: Text(500).optional(),
    /**
     * Revision 2: the period costume, head to toe, with colours ("a black wide-brimmed hat, a white millstone
     * ruff, a black doublet and breeches, black stockings, buckled shoes"). Mandatory: a figure without one
     * comes out as a bare blob.
     */
    costume: Text(400),
    /** What tells this character apart from the others at a glance (build, hair, beard, a colour, an object). */
    features: Text(300),
  })
  .refine((s) => s.basis !== 'REAL_LABELLED' || !!s.genericFigure, { message: 'a real person needs a generic figure to be drawn as (never a likeness)', path: ['genericFigure'] })
  // KI-978: refused only where the entry itself is several people, never for a group word somewhere in its description
  // ("a stocky family man"). The plan reads its new people the same way, so none is planned that the painter refuses.
  .refine((s) => !groupWords(s.name, s.description).length || !namesSeveral(s.name, s.description), {
    message: ONE_PERSON,
    path: ['description'],
  });
export type CastCharacterSpec = z.input<typeof CastCharacterSpec>;

export const CastPropSpec = z.object({ key: CastKey, name: Text(120), description: Text(800) });
/** Max regenerations (new seeds) of an item that fails its QA, before it is REJECTED. */
export const CAST_QA_MAX_REGENERATIONS = 2;
export type CastPropSpec = z.infer<typeof CastPropSpec>;

/**
 * A set (KI-836): `after`, the place of set `of` as the story left it, painted from that set's approved picture (its
 * reference) changed only by `change` ("its glass broken"); it cannot be had without that picture. `view` (KI-978): the
 * place is asked for as one wide view; without it a new story's place is asked for from near (setPrompt, KI-980).
 */
export const CastSetSpec = z.object({
  key: CastKey,
  name: Text(120),
  description: Text(800),
  after: z.object({ of: CastKey, change: Text(400) }).optional(),
  view: z.literal('WIDE').optional(),
});
export type CastSetSpec = z.infer<typeof CastSetSpec>;

/** Where the opaque part of a keyed sprite sat in the generated image (pixels). */
export const SpriteBox = z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), width: z.number().int().positive(), height: z.number().int().positive() });
export type SpriteBox = z.infer<typeof SpriteBox>;

/** The size every generated sprite and set is painted at. */
export const CAST_SPRITE_SIZE = { width: 1024, height: 1024 } as const;
/** Sets are painted at the model's 16-multiple size, then cropped to the frame. */
export const CAST_SET_PAINT_SIZE = { width: 1920, height: 1088 } as const;
export const CAST_SET_SIZE = { width: 1920, height: 1080 } as const;
