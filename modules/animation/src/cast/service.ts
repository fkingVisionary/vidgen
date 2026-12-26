import {
  CAST_QA_MAX_REGENERATIONS,
  CAST_QA_RECORD_MAX_ATTEMPTS,
  CAST_SET_PAINT_SIZE,
  CAST_SET_SIZE,
  CAST_SPRITE_SIZE,
  CastCharacterSpec,
  CastPropSpec,
  CastQaRecord,
  CastSetSpec,
  PoseKey,
  castHead,
  type CastQaAttempt,
  type CastQaKeyout,
  type CastRedrawKind,
  type SpriteBox,
  type StoryLookChoice,
} from '@docengine/core';
import type { CastCharacter, CastPose, CastProp, CastSet, Database, MediaAsset, Prisma } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import { ImageRefusedError, ProviderError, stopsTheJob } from '@docengine/providers';
import type { ImageReference, ImageResult, ObjectGenerationResult, ProviderSet } from '@docengine/providers';
// The key-out alone (pure pixel work): the vision index would load onnxruntime, which the cast library never needs.
import { KeyoutEmptyError, keyoutWhite, type KeyoutResult } from '@docengine/providers/keyout';
import sharp from 'sharp';
import { storeLibraryAsset, type StoreLibraryAsset } from '../assets.ts';
import { findChannel, getEffectiveGuide, type EffectiveGuide } from '../channel/service.ts';
import { libraryCaller, type CallProvider } from '../ledger.ts';
import { loadAnchors, setAnchor, storyAnchors, spriteAnchor, styleSwatch, type LoadedAnchor, type LoadedAnchors } from './anchors.ts';
import {
  afterSetPrompt,
  buildOf,
  castSeed,
  characterPrompt,
  defaultLikenessRule,
  furnitureOf,
  isCorePose,
  personOnly,
  poseDescription,
  posePrompt,
  poseWords,
  propPrompt,
  seenFromWithin,
  setPrompt,
  tableDrawnWith,
  withoutLightPhrases,
  withoutLighting,
  type CastPrompt,
  type DrawnFor,
  type PromptStyle,
} from './prompts.ts';
import { objectOnly, placesIt } from './object-only.ts';
import { harnessOf } from '../stage/harness.ts';
import { largeKindIn, looksAlone, nounPhrase, ownFaceOf, type OwnFace } from './own-face.ts';
import { askedOf, noteDrawn, ownersNote, redrawSettled, requestCarried, triedOf } from './asked.ts';
import { samePlaceChecks } from './same-place.ts';
import {
  DEFECT_PREFIX,
  OFF_BRIEF_PREFIX,
  QA_PROMPT_VERSION,
  QA_TASK,
  RECHECK_LABELS,
  RECHECK_POSES_SAME,
  RECHECK_SHEET,
  RECHECK_TASK,
  RECHECK_VERSION,
  RecheckAnswer,
  STYLE_MISMATCH_REASON,
  bodyCloseUp,
  carryReason,
  checksFigures,
  faceCloseUp,
  forVision,
  keyoutChecks,
  onGrey,
  onlyWrongThing,
  paperChecks,
  placeUnanswered,
  qaPrompt,
  qaSystemPrompt,
  qaVisionSchema,
  recheckPrompt,
  recheckReasons,
  recheckSystemPrompt,
  retryTold,
  toldReasons,
  visionPassed,
  visionReasons,
  type QaKind,
  type QaVerdict,
  type RetryWords,
} from './qa.ts';
import { SilentCalls, answerAgain, isPassing, isSchemaMismatch } from '../stage/service-wait.ts';
import { drawnAsOf, largeKindOf, onlyDescribes } from '../stage/scale.ts';
import { tagOf, untagged } from '../stage/story-keys.ts';
import { PRESENTER_NEVER_PAINTED, anchorIsStyleOnly, isPresenter, visualPolicy, withArticle } from '../visual-policy.ts';

/** How a guide version's cast is drawn: its look, its anchor, and its visual policy (light, shading, medium). */
export const promptStyleOf = (guide: Pick<EffectiveGuide, 'content'>, anchored: boolean): PromptStyle => ({ pack: guide.content.visualStyle, anchored, visual: visualPolicy(guide.content.profile) });

/** The image model a guide version's cast is drawn with (its profile's production.imageModel; null: the provider's default). */
export const imageModelOf = (guide: Pick<EffectiveGuide, 'content'>): string | null => guide.content.profile.production.imageModel ?? null;

/**
 * The cast library of one channel (R2, Revision 2): characters with poses,
 * props and sets, generated through the ImageProvider only when the library
 * has no APPROVED one, and reused by every video after.
 *
 * Every generation passes the channel's style anchor(s) as reference images
 * (a pose: the character's base first, then the anchor; a set: the set
 * anchor, else the character anchor) with the prototype's wording, and goes
 * through the asset QA: the deterministic key-out checks on the keyed sprite
 * and one cheap vision call (the original and the keyed sprite beside the
 * anchor). An attempt that fails is painted again with a new seed (at most
 * CAST_QA_MAX_REGENERATIONS times); an item that never passes is saved
 * REJECTED (with its QA) and staging avoids it. An item is APPROVED by
 * passing; with a MOCK AI provider (no vision possible) the key-out checks
 * alone approve it; when a real vision call cannot be made the item is saved
 * DRAFT (usable in this render, never reused).
 *
 * Where the anchors are style only (PILOT-FIX-5b), a person (a character or
 * a pose) whose round failed because the QA found it not the brief's person
 * gets one attempt painted without the anchor as its reference (its look in
 * words, judged by the same QA beside the anchor), and a character in many
 * shots one attempt more (furtherAttempt); never the redraw of an approved
 * one, which keeps its picture when the redraw fails. Such an attempt is never
 * kept unjudged, and its drawing style must pass. A person rejected before, in
 * the same words, is painted on from its stored attempts when they allow one.
 *
 * An item that exists but is not APPROVED (made before Revision 2, retired,
 * a draft) is regenerated in place (same row, same key; its old assets stay
 * for the renders that used them); a regenerated character's poses are
 * retired with it. A REJECTED item is tried again only under a newer guide
 * version (new anchors or rules), asked for in other words, when forced (the
 * contact-sheet review), or (a person, above) when its stored attempts allow
 * one more (see shouldPaint).
 *
 * An APPROVED character, pose or prop the look judge saw a drawing defect in
 * on screen (markDefect: two pupils in one eye) is drawn again by the next
 * call that asks for it, told the defect, in one bounded round: a picture that
 * passes replaces it (the mark goes with the old record); when none passes,
 * the approved picture stays and the mark is cleared.
 *
 * Every paid call goes through the provider_calls ledger and, inside a job,
 * the budget hook first (the render's ceiling). A real image call whose
 * model has no price is never made (CastUnpricedError): its spend could not
 * be kept under any ceiling, and the ledger would book it at $0.
 *
 * The channel's presenter (by its key, its name or an alias) is never
 * painted here, nor any pose of it: it is drawn only from its own master
 * (CastPresenterError, before anything is read, spent or stored).
 */

export interface CastLibraryDeps {
  db: Database;
  providers: ProviderSet;
  /** The job's ledger call inside a job; by default the library's own (no job). */
  callProvider?: CallProvider;
  /** The project the generation is for (ledger attribution), if any. */
  projectId?: string | null;
  /** Asked before every paid call (image or QA) with its estimate: false and the call is not made. */
  budget?: (slot: 'image' | 'ai', usd: number | null) => Promise<boolean>;
  /** The vision QA's model (ANIMATION_QA_MODEL); the provider's default when unset. */
  qaModel?: string;
  /** The period the QA judges costumes and objects against (the video's setting). */
  period?: string | null;
  /** The look the owner chose for the story (NS-2), over the one its period says. */
  look?: StoryLookChoice | null;
  signal?: AbortSignal;
  /**
   * KI-969: makes a call to a provider, or to storage, and makes it again for as long as that service is only not
   * answering (a render's ServiceWait.outlast); `usd` is the call's estimate, and `picture` says it paints one. A paid
   * call asks the budget itself, so every repeat of it is asked for too. Unset: a call is made once, and a service that
   * does not answer is met at once.
   */
  outlast?: <T>(call: () => Promise<T>, o: { usd: number | null; picture?: true }) => Promise<T>;
  /**
   * NS-3: a person, a pose or a thing (a place has ensureSetAgain) rejected before this moment (when the render was
   * asked for) is drawn again once more in it, though nothing about it changed. Unset: a rejected one is never tried
   * again in the same words.
   */
  rejectedBefore?: Date;
  /** The render the pictures are drawn for (KI-966): what came of a drawing its owner asked for again says which. */
  renderId?: string;
  /** The guide version to draw with: a render's, the version its project is pinned to (unset: the channel's newest). */
  guide?: EffectiveGuide;
}

export interface Ensured<T> {
  item: T;
  /**
   * False: no new picture was stored. An APPROVED item was already in the library (nothing spent), or stands though a
   * new picture was painted (it failed its check, or the check gave no answer), or a DRAFT had the check it owed.
   */
  created: boolean;
  /** The QA of a picture painted, or checked, by this call (absent when neither was). */
  qa?: CastQaRecord;
  /**
   * KI-969: the picture's check was asked for and gave no usable answer; the last failure. A picture stored so is a
   * DRAFT whose check is still owed: the next call that asks for the item makes it, and paints nothing for it.
   */
  noAnswer?: ProviderError;
}

/** A person to check again (CastLibrary.recheck): a character's base drawing by its key, or a pose as "character/pose". */
export interface RecheckItem {
  kind: 'character' | 'pose';
  key: string;
}

/**
 * What the re-check made of an item: passed or failed (stored on its QA record; a failed one is marked to be drawn
 * again, told what was found), unchecked (no check could be made: a MOCK AI, the ceiling, a failed call), or skipped
 * (not an approved person, or already checked under the current version with nothing marked on it).
 */
export interface RecheckOutcome extends RecheckItem {
  status: 'passed' | 'failed' | 'unchecked' | 'skipped';
  reasons: string[];
}

export interface RecheckResult {
  outcomes: RecheckOutcome[];
  /** What its calls were estimated to cost (the ceiling's reckoning). */
  costUsd: number;
  /**
   * KI-969: the service did not answer for some of them, after all the waiting: its failure. They are 'unchecked', and
   * nothing is known of them; a check of one that failed otherwise, or could not be made, leaves this unset.
   */
  noAnswer?: ProviderError;
}

/** How many re-check calls run at once. */
const RECHECK_PARALLEL = 3;

/**
 * The marks a failed re-check leaves on a picture (lookDefects), as its redraw is told them: a drawing defect in its own
 * words, a thing drawn besides the person kept with its prefix (toldReasons tells it as NOT_ALONE_RETRY, never by name).
 */
export function recheckMarks(reasons: readonly string[]): string[] {
  return [...new Set(reasons.map((r) => (r.startsWith(DEFECT_PREFIX) ? r.slice(DEFECT_PREFIX.length) : r)))].slice(0, 8);
}

/**
 * The approved picture's re-check is owed: never checked under the current version, or marked since. A pose checked
 * under an earlier version that asked a pose all the current one does (RECHECK_POSES_SAME) owes nothing new.
 */
export function recheckOwed(qa: unknown, kind: RecheckItem['kind'] = 'character'): boolean {
  const version = (qa as { recheck?: { version?: unknown } } | null)?.recheck?.version;
  const done = version === RECHECK_VERSION || (kind === 'pose' && typeof version === 'string' && RECHECK_POSES_SAME.includes(version));
  return !done || markedDefects(qa).length > 0;
}

export interface EnsureOptions {
  /** Regenerate even an APPROVED (or REJECTED) item: the contact-sheet review's fix. */
  force?: boolean;
  /** Notes the regeneration must fix (added to the prompt, recorded on the QA). */
  notes?: string[];
  /**
   * A character: how many shots of the render it is in (its base drawing, which each of its poses is drawn from,
   * carries all of them). Where the anchors are style only, one in MANY_SHOTS or more gets an attempt more (furtherAttempt).
   */
  shots?: number;
  /**
   * A character: marks for which, like what it holds or carries (KI-701), a redraw that fails keeps the approved picture
   * (the caller's, e.g. the plan's man or woman, SEX-1, KI-842: the person as they were is better than nobody).
   */
  keeps?: readonly string[];
}

/** A character in this many shots or more gets one attempt more where the anchors are style only: losing it empties every one of them. */
export const MANY_SHOTS = 5;

/** How an attempt beyond a QA round is painted: without the style anchor as its reference, or with it. */
export type FurtherAttempt = 'without the style reference' | 'with the style reference';
/** The ledger's word for an attempt painted without the style anchor as its reference (its request's `path`). */
export const WITHOUT_STYLE_REFERENCE: FurtherAttempt = 'without the style reference';
const WITH_STYLE_REFERENCE: FurtherAttempt = 'with the style reference';

/**
 * The attempt a person (a character or a pose) is painted with after its QA round failed, or null: none
 * (PILOT-FIX-5b). Only where the channel's anchors are style only and it has a figure anchor: the caller asks for
 * nothing else. On Say What? people were lost to the asset QA because the image model drew the style anchor's clothes
 * (its modern figure's light blue shirt and grey trousers) instead of the brief's, in every attempt of the round, each
 * told why the one before failed.
 *
 * - A round in which the QA found the picture not the brief's person ("not the brief: …") is followed by one attempt
 *   without the anchor as its reference: the look said in words (the style pack and the figure's build, a character's
 *   clothes said first), judged by the same QA beside the anchor. Once for an item, never again for that reason.
 * - A character in MANY_SHOTS or more shots then gets one attempt more, painted as its last was (without the anchor
 *   once an attempt was, else with it, told why the last failed).
 *
 * Nothing further after a passed attempt, a round the budget cut short, or a full record: an item gets at most two
 * attempts beyond its round, and its record never more than CAST_QA_RECORD_MAX_ATTEMPTS.
 */
export function furtherAttempt(attempts: readonly CastQaAttempt[], o: { kind: QaKind; shots?: number | undefined }): FurtherAttempt | null {
  const last = attempts.at(-1);
  if (!last || last.passed || (o.kind !== 'character' && o.kind !== 'pose')) return null;
  const round = 1 + CAST_QA_MAX_REGENERATIONS;
  if (attempts.length < round || attempts.length >= CAST_QA_RECORD_MAX_ATTEMPTS) return null;
  const without = attempts.some((x) => x.withoutStyleReference);
  if (!without && attempts.some((x) => x.reasons.some((r) => r.startsWith(OFF_BRIEF_PREFIX)))) return WITHOUT_STYLE_REFERENCE;
  const many = o.kind === 'character' && (o.shots ?? 0) >= MANY_SHOTS;
  if (attempts.length < round + (without ? 1 : 0) + (many ? 1 : 0)) return last.withoutStyleReference ? WITHOUT_STYLE_REFERENCE : WITH_STYLE_REFERENCE;
  return null;
}

/** Why an attempt painted without the style reference failed when its QA could not be made (a real AI): it is never kept unjudged. */
export const UNJUDGED_WITHOUT_REFERENCE = 'painted without the style reference, and the QA that compares it with the style anchor could not be made';

/** Why an attempt beyond its round is made, as the ledger records it (its request's `beyondRound`). */
function whyFurther(attempts: readonly CastQaAttempt[], path: FurtherAttempt, shots: number | undefined): string {
  if (path === WITHOUT_STYLE_REFERENCE && !attempts.some((x) => x.withoutStyleReference)) return "the QA found the pictures painted with the style reference not the brief's person";
  return `one attempt more for a person in ${shots ?? 0} shots`;
}

/** What a style-anchor candidate is painted from: a fictional figure, or an environment. */
export type AnchorCandidateSpec =
  | { role: 'character'; key: string; name: string; description: string; costume: string; features: string }
  | { role: 'set'; key: string; name: string; description: string };

/** A painted style-anchor candidate (nothing of it is stored). */
export interface AnchorCandidate {
  role: 'character' | 'set';
  /** The picture to anchor with: the figure as painted (on white), or the environment cropped to the frame. */
  bytes: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
  /** APPROVED: passed its QA; DRAFT: no vision check could be made; REJECTED: failed every attempt. */
  status: 'APPROVED' | 'DRAFT' | 'REJECTED';
  qa: CastQaRecord;
  prompt: CastPrompt;
  costUsd: number | null;
  providerCallId: string | null;
  mock: boolean;
}

/** The item failed its QA under the current guide: staging avoids it (it is not painted again until the guide changes). */
export class CastRejectedError extends Error {
  /** Why the QA rejected it (every attempt's reasons, once each). */
  readonly reasons: readonly string[];
  constructor(what: string, reasons: string[]) {
    super(`${what} failed its asset QA${reasons.length ? `: ${reasons.slice(0, 3).join('; ')}` : ''}`);
    this.name = 'CastRejectedError';
    this.reasons = [...reasons];
  }
}

/** Why the asset QA rejected an item, from its stored record (every attempt's reasons, once each). */
export function rejectionReasons(qa: unknown): string[] {
  const attempts = (qa as CastQaRecord | null)?.attempts;
  return Array.isArray(attempts) ? [...new Set(attempts.flatMap((a) => a.reasons ?? []))] : [];
}

/** What an attempt failed for, without the check's remarks (`issues`), which fail nothing; all of it where only those. */
const failedFor = (a: Pick<CastQaAttempt, 'reasons' | 'vision'>): string[] => {
  const remarks = new Set(a.vision?.issues ?? []);
  const faults = (a.reasons ?? []).filter((r) => !remarks.has(r));
  return faults.length ? faults : [...(a.reasons ?? [])];
};

/**
 * What a round given again to a rejected item is told its pictures failed for. Where the anchors are style only the
 * check's remarks are left out (KI-980): "the shirt is a slightly different blue" is no reason to draw it otherwise,
 * and told as one it took the place of what had failed the picture.
 */
function failuresOf(qa: unknown, styleOnly: boolean): string[] {
  const attempts = (qa as CastQaRecord | null)?.attempts;
  if (!styleOnly || !Array.isArray(attempts)) return rejectionReasons(qa);
  return [...new Set(attempts.flatMap(failedFor))];
}

/** The drawing defects the look judge marked on an item (its stored QA record's lookDefects), if any. */
export function markedDefects(qa: unknown): string[] {
  const marks = (qa as { lookDefects?: unknown } | null)?.lookDefects;
  return Array.isArray(marks) ? marks.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

/** A stored QA record without its marks. */
const unmarked = (qa: unknown): unknown => {
  if (!qa || typeof qa !== 'object') return qa;
  const { lookDefects: _gone, ...rest } = qa as Record<string, unknown>;
  return rest;
};

/** The marks an approved row is drawn again for (none on any other row: a draft or a rejected one is painted anyway). */
const marksOf = (row: { status: string; qa: unknown } | null): string[] => (row?.status === 'APPROVED' ? markedDefects(row.qa) : []);

/** How a marked defect reads among the notes a redraw is told (and its QA record's reviewNotes keep). */
export const SEEN_ON_SCREEN = 'a drawing defect seen on screen: ';

/**
 * The notes a redraw is told: the caller's, then the defects marked on it (at most eight in all, as a record holds); a
 * mark on a person that names a thing drawn besides the person is told as NOT_ALONE_RETRY, never by name, and blood or
 * drips as GORE_RETRY (toldReasons, by the picture's kind).
 */
const notesWith = (notes: string[] | undefined, marks: readonly string[], kind: QaKind): string[] | undefined =>
  marks.length ? [...new Set([...(notes ?? []), ...toldReasons(marks, kind).map((m) => `${SEEN_ON_SCREEN}${m}`)])].slice(0, 8) : notes;

/** The notes a picture painted over this drawing is told: what its owner says is wrong with it first (KI-966), then the call's own. */
const toldNotes = (qa: unknown, notes: string[] | undefined): string[] | undefined => {
  const own = ownersNote(qa);
  return own ? [...new Set([own, ...(notes ?? [])])].slice(0, 8) : notes;
};

/** The image provider refused a picture its owner's note was part of, and the picture is needed all the same: asked for again without it. */
class NoteRefusedError extends ImageRefusedError {}

/** The channel's presenter: drawn only from its own master, never painted from a prompt (nothing was spent or stored). */
export class CastPresenterError extends Error {
  constructor(what: string) {
    super(`${what} refused: ${PRESENTER_NEVER_PAINTED}`);
    this.name = 'CastPresenterError';
  }
}

/** The image model has no price with the (real) image provider: the call was not made. */
export class CastUnpricedError extends Error {
  constructor(what: string, model: string, source: string) {
    super(`${what}: the image model "${model}" has no price (${source}), so nothing is painted with it: a spend that cannot be bounded is never made`);
    this.name = 'CastUnpricedError';
  }
}

/** Over the render's ceiling: the call was not made. */
export class CastBudgetError extends Error {
  constructor(what: string) {
    super(`${what}: over the render's ceiling`);
    this.name = 'CastBudgetError';
  }
}

const json = (v: unknown) => v as Prisma.InputJsonValue;
/** KI-969: how often one check is asked for while its answers do not match their schema. */
const CHECK_ASKS = 3;

/**
 * KI-969: a person painted without the style reference whose check gave no answer. Only that check compares such a
 * picture with the style anchor, so it is kept to be checked next time, and is not shown before that.
 */
export const unjudgedWithoutReference = (row: { status: string; qa?: unknown }): boolean => {
  const attempts = (row.qa as { attempts?: CastQaAttempt[] } | null)?.attempts;
  const last = Array.isArray(attempts) ? attempts.at(-1) : undefined;
  return row.status === 'DRAFT' && last?.passed === true && last.vision === null && last.withoutStyleReference === true;
};

const isUniqueViolation = (err: unknown): boolean => !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';

interface Painted {
  result: ImageResult;
  callId: string | null;
  costUsd: number | null;
}

interface Passed {
  painted: Painted;
  key: KeyoutResult | null;
  qa: CastQaRecord;
  status: 'APPROVED' | 'REJECTED' | 'DRAFT';
  seed: number;
  /** The check of the last picture gave no usable answer (Ensured.noAnswer). */
  noAnswer?: ProviderError;
}

/**
 * How an item is painted: not at all or from the start; what furtherAttempt allows a rejected person (`earlier`); a
 * round of its own again (`again`); the rest of the round its stored attempts began (`onward`, KI-969; `fresh`: that
 * was such a round of its own, whose pictures have seeds of their own, and there is one only).
 */
type Paint =
  | boolean
  | { earlier: CastQaAttempt[] }
  | { again: string[] }
  | { onward: CastQaAttempt[]; fresh: boolean };

/** The most reference images a picture is sent (the library sends at most two: a pose's base drawing and the style anchor). */
const MAX_PAINT_REFERENCES = 4;

/** An item of the library the drawing model comparison draws again (MODEL-1): a person, one of their poses, or a place. */
export type TrialItem = { kind: 'character'; key: string } | { kind: 'pose'; characterKey: string; poseKey: string } | { kind: 'set'; key: string };

/** One drawing of the comparison: as painted and as the QA judged it, never stored in the library. */
export interface TrialDrawing {
  model: string;
  /** The picture as painted (a place at its painted size, 1920×1088). */
  original: Uint8Array;
  /** A person's picture keyed out of its white (null: a place, or nothing left after the key-out). */
  sprite: Uint8Array | null;
  /** APPROVED: it passed the drawing check; REJECTED: it failed it (the reasons are in the QA); DRAFT: it could not be checked. */
  status: 'APPROVED' | 'REJECTED' | 'DRAFT';
  qa: CastQaRecord;
  costUsd: number | null;
  /** The words it was painted from. */
  prompt: string;
  /** What the request asked for that the model could not take (its seed, a negative prompt), and any resize. */
  notes: string[];
}

/** The vision QA call's estimate: about 1,600 input tokens an image, the prompt, ~1,500 output tokens. */
export function qaCallTokens(images: number, promptChars: number): { input: number; output: number } {
  return { input: images * 1600 + Math.ceil(promptChars / 4), output: 1500 };
}

/** NS-3: whether a rejected item already had its one round more (shouldPaint). */
const hadFreshRound = (qa: unknown): boolean => !!qa && typeof qa === 'object' && (qa as { freshRound?: unknown }).freshRound === true;

/** What an ensured item says of the check its new picture had. */
const judged = (done: Passed): Pick<Ensured<unknown>, 'qa' | 'noAnswer'> =>
  done.noAnswer ? { qa: done.qa, noAnswer: done.noAnswer } : { qa: done.qa };

/** What `generate` is told of how an item is painted. */
const roundOf = (paint: Paint): { earlier?: CastQaAttempt[]; furtherOnly?: boolean; again?: string[] } => {
  if (typeof paint !== 'object') return {};
  if ('again' in paint) return { again: paint.again };
  if ('onward' in paint) return { earlier: paint.onward, ...(paint.fresh ? { again: [] } : {}) };
  return { earlier: paint.earlier, furtherOnly: true };
};

/** The anchor pictures a QA record names (the asset ids it was painted from and judged with). */
const anchorIdsOf = (a: LoadedAnchors): string[] =>
  [a.character?.assetId, a.set?.assetId].filter((x): x is string => !!x);

/**
 * What a verdict rejects a picture for (none: it passes). Painted without the style reference (`without`), its drawing
 * style is the QA's to vouch for: the one style answer that fails a picture.
 */
const faultsOf = (v: QaVerdict, kind: QaKind, without: boolean): string[] => [
  ...(visionPassed(v, kind) ? [] : visionReasons(v, kind)),
  ...(without && v.matchesStyleAnchor === false ? [STYLE_MISMATCH_REASON] : []),
];

/**
 * What a picture's record says of its last check beside the verdict (KI-980): the way a pose faces, for the stage, and
 * `wrongThing` on a prop kept though the check called it another thing than the one asked for (onlyWrongThing).
 */
const recordedOf = (kind: QaKind, vision: QaVerdict | null): Record<string, unknown> => ({
  ...(kind === 'pose' && vision?.faces ? { faces: vision.faces } : {}),
  ...(kind === 'prop' && vision?.rightThing === false ? { wrongThing: true } : {}),
});

/** How many of a prop's attempts came back as another thing and nothing else wrong: the second is kept, marked. */
const wrongThings = (kind: QaKind, attempts: readonly CastQaAttempt[]): number =>
  kind === 'prop' ? attempts.filter((x) => onlyWrongThing(x.vision)).length : 0;

/** Whether a prop's record says the picture kept may be another thing than the one asked for (recordedOf). */
export const keptAsOther = (qa: unknown): boolean => (qa as { wrongThing?: unknown } | null)?.wrongThing === true;

/**
 * Whether an approved prop gives its place to a new picture whose only fault is that the check calls it another thing
 * (onlyWrongThing). Most stand. One whose owner asked for it again and has not had it yet does not: they may want
 * another thing than its words say ("it should be a sledgehammer, not a crowbar"). Nor does one that was itself kept
 * though the check called it so: every new picture of it was paid for and thrown away, whoever asked for it.
 */
const givesWay = (qa: unknown): boolean => {
  const tried = triedOf(qa);
  return !!askedOf(qa) || (!!tried && !tried.drawn && !tried.refused) || keptAsOther(qa);
};

/** Whom a drawing is for, by its key: a story whose keys carry its tag is a new one (KI-980). */
const drawnFor = (key: string, view?: 'WIDE'): DrawnFor => ({
  newStory: tagOf(key) !== null,
  ...(view ? { view } : {}),
});

/** A set's spec as it is painted and checked (CUTAWAY-1): never asked for as a cutaway, the painter and the QA told the same words. */
const withinSpec = (spec: CastSetSpec): CastSetSpec => ({ ...spec, description: seenFromWithin(spec.description) });

export class CastLibrary {
  private readonly call: CallProvider;
  private anchorsCache: { guideId: string; anchors: LoadedAnchors } | null = null;
  /** Each guide version's image model, read once (null: it names none). */
  private readonly guideModels = new Map<string, string | null>();

  private constructor(
    private readonly deps: CastLibraryDeps,
    readonly channelId: string,
  ) {
    this.call = deps.callProvider ?? libraryCaller(deps.db, deps.providers, { projectId: deps.projectId ?? null });
  }

  /** The library of a channel (by id or slug); with a guide version given, that version must be the channel's (its newest is not read). */
  static async forChannel(deps: CastLibraryDeps, channelRef: string): Promise<CastLibrary> {
    if (deps.guide) {
      const channel = await findChannel(deps.db, channelRef);
      if (deps.guide.channelId !== channel.id) throw new ConflictError(`Guide v${deps.guide.version} of ${deps.guide.channelSlug} is not a guide of the channel ${channel.slug}`);
      return new CastLibrary(deps, channel.id);
    }
    return new CastLibrary(deps, (await getEffectiveGuide(deps.db, channelRef)).channelId);
  }

  private async guide(): Promise<EffectiveGuide> {
    return this.deps.guide ?? getEffectiveGuide(this.deps.db, this.channelId);
  }

  /** The guide's anchors for the library's period (storyAnchors: a modern story's modern ones) with their bytes (read once per guide version). */
  async anchors(guide?: EffectiveGuide): Promise<LoadedAnchors> {
    const g = guide ?? (await this.guide());
    if (this.anchorsCache?.guideId !== g.guideId) this.anchorsCache = { guideId: g.guideId, anchors: await loadAnchors(this.deps.db, this.deps.providers.storage, storyAnchors(g.content, this.deps.period, this.deps.look).anchors) };
    return this.anchorsCache.anchors;
  }

  /**
   * The image model a library picture was drawn with (MODEL-2, SW-050): the one stored on its QA record, else its guide
   * version's (a pose has none of its own), else the image provider's default: no Say What? version named a model
   * before SW-050, so every picture drawn before it is the default's.
   */
  private async drawnWith(row: { qa?: unknown; styleGuideId?: string }): Promise<string> {
    const stored = (row.qa as { model?: unknown } | null)?.model;
    if (typeof stored === 'string' && stored) return stored;
    const id = row.styleGuideId;
    if (id && !this.guideModels.has(id)) {
      const g = await this.deps.db.channelStyleGuide.findUnique({ where: { id }, select: { profile: true } });
      const own = (g?.profile as { production?: { imageModel?: unknown } } | null)?.production?.imageModel;
      this.guideModels.set(id, typeof own === 'string' && own ? own : null);
    }
    return (id ? this.guideModels.get(id) : null) ?? this.deps.providers.image.defaults.model;
  }

  /**
   * Whether an approved picture is drawn again for the channel's image model (MODEL-2, SW-050): it was drawn with another
   * model, and no redraw for this one has failed its QA (that one kept the approved picture, and is not tried again).
   * MOCK pictures are placeholders, whatever model is named: never drawn again for one.
   */
  /**
   * Whether an approved prop is drawn again as the object alone (KI-848): it was drawn from a description that put it
   * somewhere (placesIt), and no redraw for that has failed its QA (placeRedrawn).
   */
  owesAlone(row: { status: string; qa?: unknown; description: string }): boolean {
    return row.status === 'APPROVED' && !placeRedrawn(row.qa) && placesIt(row.description);
  }

  async owesModel(row: { status: string; qa?: unknown; styleGuideId?: string }): Promise<boolean> {
    if (row.status !== 'APPROVED' || this.deps.providers.image.info.mock) return false;
    const now = imageModelOf(await this.guide()) ?? this.deps.providers.image.defaults.model;
    if ((row.qa as { modelRedraw?: { model?: unknown } } | null)?.modelRedraw?.model === now) return false;
    return (await this.drawnWith(row)) !== now;
  }

  /**
   * KI-969: whether an approved picture of a place as the story left it is drawn again, because the picture of the
   * place before the change (set `of`) that it was painted from is not the place's picture any more. The two were drawn
   * again one after the other, and a drawing service that went down between them left one room before the change and
   * another after it, in every later video too. A record that names no picture (notePlace) owes nothing.
   */
  async owesPlace(row: { status: string; qa?: unknown }, of: string): Promise<boolean> {
    const from = paintedFrom(row.qa);
    if (row.status !== 'APPROVED' || from === null) return false;
    const where = { channelId_key: { channelId: this.channelId, key: of } };
    const place = await this.deps.db.castSet.findUnique({ where, select: { status: true, imageAssetId: true } });
    return place?.status === 'APPROVED' && place.imageAssetId !== from;
  }

  /**
   * KI-969: before set `of` is drawn again, the picture that place `key`, as the story left it, was painted from is
   * noted where its record names none (approved before records did), so that owesPlace can tell a new one from it.
   */
  async notePlace(key: string, of: string): Promise<void> {
    const { db } = this.deps;
    const at = (k: string) => ({ channelId_key: { channelId: this.channelId, key: k } });
    const after = await db.castSet.findUnique({ where: at(key) });
    const place = await db.castSet.findUnique({ where: at(of) });
    if (after?.status !== 'APPROVED' || place?.status !== 'APPROVED' || paintedFrom(after.qa) !== null) return;
    const base = (after.qa && typeof after.qa === 'object' ? after.qa : {}) as Record<string, unknown>;
    const qa = json({ ...base, paintedFrom: place.imageAssetId });
    await db.castSet.update({ where: { id: after.id }, data: { qa } });
  }

  /**
   * An approved picture's redraw for the channel's image model (MODEL-2, SW-050): painted and checked as any other. One
   * the budget, the price or the provider refuses keeps the approved picture as it is (null: tried again next time);
   * one that fails its QA keeps it too, marked so that it is not tried again for this model ('kept'). `existing` null:
   * not a redraw for the model (painted as it always was). An approved set's redraw for blank paper (CUT-4) is made the
   * same way, its failure marked as `paperRedraw` (paperRedrawn: not tried again), and an approved prop's redraw as the
   * object alone (KI-848) as `placeRedraw` (placeRedrawn).
   */
  private async forModel<T extends { id: string; qa: unknown }>(existing: T | null, keep: (id: string, qa: Prisma.InputJsonValue) => Promise<T>, paint: () => Promise<Passed>, mark: 'modelRedraw' | 'paperRedraw' | 'placeRedraw' = 'modelRedraw'): Promise<{ done: Passed } | { kept: T; qa?: CastQaRecord }> {
    if (!existing) return { done: await paint() };
    let done: Passed;
    try {
      done = await paint();
    } catch (err) {
      // Nor is a job being stopped (a deploy): its next run draws it.
      this.deps.signal?.throwIfAborted();
      // No credit left (KI-893) or a refused key (KI-969) is not a failed redraw: the render stops on it.
      if (stopsTheJob(err, this.deps.providers)) throw err;
      if (err instanceof CastBudgetError || err instanceof CastUnpricedError || err instanceof ProviderError) return { kept: existing };
      throw err;
    }
    // Nor is one whose check gave no answer (KI-969): its caller keeps the approved picture, and nothing is marked.
    if (done.status === 'APPROVED' || done.noAnswer) return { done };
    const model = imageModelOf(await this.guide()) ?? this.deps.providers.image.defaults.model;
    const base = (existing.qa && typeof existing.qa === 'object' ? existing.qa : {}) as Record<string, unknown>;
    return { kept: await keep(existing.id, json({ ...base, [mark]: { model, at: new Date().toISOString(), passed: false } })), qa: done.qa };
  }

  // ── Services that do not answer (KI-969) ───────────────────────────────────

  /** A call made through the render's wait for its services (deps.outlast), else made once. */
  private outlast<T>(call: () => Promise<T>, o: { usd: number | null; picture?: true } = { usd: null }): Promise<T> {
    return this.deps.outlast ? this.deps.outlast(call, o) : call();
  }

  /**
   * One check's answer: waited for while the service is not answering (outlast), and asked for again with its errors
   * while the answer does not match its schema (CHECK_ASKS asks in all). The budget is asked before every ask.
   * 'unchecked': the budget refused it, or the provider refused it for good. A ProviderError: it was asked for and gave
   * no usable answer.
   */
  private async checkAnswer<T>(
    usd: number | null,
    ask: (correction: string | null) => Promise<ObjectGenerationResult<T>>,
  ): Promise<T | 'unchecked' | ProviderError> {
    let failed: ProviderError | null = null;
    for (let asks = 1; ; asks++) {
      const correction = failed ? answerAgain(failed.message) : null;
      try {
        const answer = await this.outlast(async () => {
          if (this.deps.budget && !(await this.deps.budget('ai', usd))) throw new CastBudgetError('a check');
          return ask(correction);
        }, { usd });
        return answer.object;
      } catch (err) {
        // A job being stopped (a deploy), or an AI account with no credit left or a refused key, is not a check that
        // gave no answer: thrown, so nothing is kept as unchecked for it.
        this.deps.signal?.throwIfAborted();
        if (stopsTheJob(err, this.deps.providers)) throw err;
        if (err instanceof CastBudgetError) return failed ?? 'unchecked';
        if (!(err instanceof ProviderError)) throw err;
        if (!err.retryable) return 'unchecked';
        if (!isSchemaMismatch(err) || asks >= CHECK_ASKS) return err;
        failed = err;
      }
    }
  }

  /**
   * The check a stored picture still owes, made on it as it is. A DRAFT whose picture was painted and never judged was
   * painted, and paid for, again by the next render, though nothing was wrong with it. Only a picture this call would
   * paint first all the same: the same words, anchors and image model, and no MOCK placeholder in a run that paints for
   * real.
   *
   * `had`: the item as its check leaves it: approved, rejected with its last attempt, or a DRAFT as it was where the
   * check still cannot be made. `paint`: the check failed it, and its round goes on. Null: no check is owed, or the
   * picture is not this call's: decided as ever (shouldPaint).
   */
  private async checkOwed<T extends { status: string; qa: unknown; prompt: string; styleGuideId?: string }>(
    row: T,
    o: {
      kind: QaKind;
      force: boolean | undefined;
      guide: EffectiveGuide;
      /** The words this call would paint it from, without notes. */
      asked: () => Promise<string>;
      /** The picture as it was painted (its asset). */
      originalId: string;
      description: string;
      /** A prop with a face or legs of its own. */
      ownFace?: OwnFace | null | undefined;
      /** A pose: its character's base drawing, and the owner's note that was made with (KI-980). */
      identity?: () => Promise<Uint8Array>;
      personNote?: string | null;
      /** A place painted from its picture before a change (KI-836): that picture. */
      samePlace?: () => Promise<Uint8Array>;
      /** A person: whether anything is allowed beyond a full round (furtherAttempt). */
      further?: ((attempts: readonly CastQaAttempt[]) => Promise<boolean>) | undefined;
      save: (data: { qa: Prisma.InputJsonValue; status: 'APPROVED' | 'REJECTED' | 'DRAFT' }) => Promise<T>;
    },
  ): Promise<{ had: Ensured<T> } | { paint: Paint } | null> {
    const { db, providers } = this.deps;
    const { kind, guide } = o;
    if (o.force || row.status !== 'DRAFT' || providers.ai.info.mock || askedOf(row.qa)) return null;
    if (!CastQaRecord.safeParse(row.qa).success) return null;
    // As stored (the parse would drop the channel's own QA answers).
    const record = row.qa as CastQaRecord;
    const last = record.attempts.at(-1);
    if (!last?.passed || last.vision !== null) return null;
    const anchors = await this.anchors(guide);
    if (anchorIdsOf(anchors).join() !== record.anchors.join()) return null;
    if ((await this.drawnWith(row)) !== (imageModelOf(guide) ?? providers.image.defaults.model)) return null;
    if ((await o.asked()) !== withoutNotes(row.prompt)) return null;
    const select = { storageKey: true, isMock: true } as const;
    const asset = await db.mediaAsset.findUnique({ where: { id: o.originalId }, select });
    if (!asset || (asset.isMock && !providers.image.info.mock)) return null;
    const original = await this.outlast(() => providers.storage.get(asset.storageKey));
    const reasons: string[] = [];
    if (kind === 'set') {
      // As its generation checks a place before its vision check: blank paper, then the place it was painted from.
      const shown = await cropToFrame(original);
      reasons.push(...(await paperChecks(shown, o.description)).problems);
      const compared = !reasons.length && !!o.samePlace && !providers.image.info.mock;
      if (compared) reasons.push(...(await samePlaceChecks(shown, await o.samePlace!())).problems);
    }
    let vision: QaVerdict | null = null;
    if (!reasons.length) {
      const sprite = kind === 'set' ? null : (await keyoutWhite(original)).png;
      const anchor = kind === 'set' ? setAnchor(anchors) : kind === 'prop' ? anchors.set : spriteAnchor(anchors);
      const identity = o.identity ? { identity: await o.identity() } : {};
      const { description, ownFace, personNote } = o;
      const told = { description, ownFace, personNote, note: ownersNote(row.qa) };
      const v = await this.vision({ kind, ...told, anchor, ...identity }, original, sprite);
      if (v === 'unchecked') return { had: { item: row, created: false } };
      if (v instanceof ProviderError) return { had: { item: row, created: false, noAnswer: v } };
      vision = v;
      reasons.push(...faultsOf(v, kind, last.withoutStyleReference === true));
    }
    let attempts = [...record.attempts.slice(0, -1), { ...last, passed: reasons.length === 0, vision, reasons }];
    // Another thing than the one asked for, as in its round (KI-980): a second one, or the last, is kept, marked.
    const left = attempts.length <= CAST_QA_MAX_REGENERATIONS;
    if (kind === 'prop' && onlyWrongThing(vision) && (!left || wrongThings(kind, attempts) > 1)) {
      attempts = [...attempts.slice(0, -1), { ...last, passed: true, vision, reasons: [] }];
    }
    const passed = attempts.at(-1)!.passed;
    // Attempts left in its round: the next picture is told what this one failed for, as within any round.
    if (!passed && left) return { paint: { onward: attempts, fresh: hadFreshRound(row.qa) } };
    // A set the check did not say shows its own place stays unchecked, as a newly painted one does.
    const open = passed && !!vision && placeUnanswered(vision, kind, guide.content);
    const status = open ? 'DRAFT' : passed ? 'APPROVED' : 'REJECTED';
    const at = new Date().toISOString();
    const checked = status === 'APPROVED' && checksFigures(guide.content, kind);
    const qa: CastQaRecord = {
      ...record,
      status: status === 'DRAFT' ? 'UNCHECKED' : status,
      attempts,
      ...recordedOf(kind, vision),
      ...(checked ? { recheck: { version: RECHECK_VERSION, at, passed: true, reasons: [] } } : {}),
      ...(status === 'APPROVED' ? requestCarried(row.qa, this.deps.renderId ?? '', true) : {}),
      checkedAt: at,
    };
    const item = await o.save({ qa: json(qa), status });
    // A person whose full round failed may have what furtherAttempt allows, as one rejected before has.
    if (status === 'REJECTED' && (await o.further?.(attempts))) return { paint: { earlier: attempts } };
    return { had: { item, created: false, qa } };
  }

  // ── A drawing its owner asked for again (KI-966) ───────────────────────────

  /** What a picture painted over `existing` keeps of its owner's request. */
  private carried(existing: { qa: unknown } | null, done: Passed): ReturnType<typeof requestCarried> {
    return existing ? requestCarried(existing.qa, this.deps.renderId ?? '', done.status === 'APPROVED') : {};
  }

  /** The new picture failed its check and the drawing stays: a request on it has been tried, and is not paid for again. */
  private async stays<T extends { id: string; qa: unknown }>(kind: CastRedrawKind, row: T): Promise<T> {
    const asked = askedOf(row.qa);
    if (asked) await redrawSettled(this.deps.db, kind, row.id, { note: asked.note, at: new Date().toISOString(), renderId: this.deps.renderId ?? '', drawn: false });
    return row;
  }

  /** An ensure, made once more where the image provider refused the owner's note and the picture is needed all the same (the note is not told again). */
  private async orWithoutNote<T>(ensure: () => Promise<T>): Promise<T> {
    try {
      return await ensure();
    } catch (err) {
      if (!(err instanceof NoteRefusedError)) throw err;
      return ensure();
    }
  }

  // ── Characters and poses ───────────────────────────────────────────────────

  /** The character with this key: the APPROVED one, else painted (base sprite) with the anchor and checked. */
  async ensureCharacter(input: CastCharacterSpec, opts: EnsureOptions = {}): Promise<Ensured<CastCharacter>> {
    return this.orWithoutNote(() => this.characterOf(input, opts));
  }

  private async characterOf(input: CastCharacterSpec, opts: EnsureOptions): Promise<Ensured<CastCharacter>> {
    const spec = CastCharacterSpec.parse(input);
    const { db } = this.deps;
    const guide = await this.guide();
    // A story's own key is read without its tag: "mascot-sab12cd" is the presenter's key all the same (KI-895).
    if (isPresenter(visualPolicy(guide.content.profile), untagged(spec.key), spec.name)) throw new CastPresenterError(`character ${spec.key}`);
    const where = { channelId_key: { channelId: this.channelId, key: spec.key } };
    const existing = await db.castCharacter.findUnique({ where });
    const own = drawnFor(spec.key);
    const characterAsked = async () =>
      characterPrompt(promptStyleOf(guide, !!spriteAnchor(await this.anchors(guide))), spec, own).prompt;
    // Where the anchors are style only, a person can be painted without the anchor as its reference (PILOT-FIX-5b).
    const styleOnly = anchorIsStyleOnly(visualPolicy(guide.content.profile));
    const further = styleOnly ? async (attempts: readonly CastQaAttempt[]) => !!spriteAnchor(await this.anchors(guide)) && furtherAttempt(attempts, { kind: 'character', shots: opts.shots }) !== null : undefined;
    const owed = existing
      ? await this.checkOwed(existing, {
          kind: 'character',
          force: opts.force,
          guide,
          asked: characterAsked,
          originalId: existing.baseOriginalAssetId,
          description: characterBrief(spec, styleOnly, own),
          further,
          save: (data) => db.castCharacter.update({ where: { id: existing.id }, data }),
        })
      : null;
    if (owed && 'had' in owed) return owed.had;
    const decide = (row: CastCharacter) =>
      this.shouldPaint(row, guide, opts, `character ${spec.key}`, undefined, characterAsked, further);
    const paint = owed ? owed.paint : existing ? await decide(existing) : true;
    if (existing && !paint) return { item: existing, created: false };
    const marks = marksOf(existing);
    const notes = notesWith(toldNotes(existing?.qa, opts.notes), marks, 'character');
    const anchors = await this.anchors(guide);
    const anchor = spriteAnchor(anchors);
    const p = withNotes(characterPrompt(promptStyleOf(guide, !!anchor), spec, own), notes);
    const description = characterBrief(spec, styleOnly, own);
    // Without the anchor: the look in words (the style pack and the figure's build), the clothes said first, no reference.
    // Not for the review's forced redraw of an approved person (a failed one keeps it, nobody is lost); the redraw of a
    // marked defect gets it, since a failed one leaves the person rejected (FIX-AT-SOURCE, SW-049), or, marked only for
    // what it holds or carries, with the picture it had (KI-701).
    const withoutReference = anchor && styleOnly && (existing?.status !== 'APPROVED' || marks.length > 0) ? { prompt: withNotes(characterPrompt(promptStyleOf(guide, false), spec, { ...own, clothesFirst: true }), notes), references: [] } : null;
    // An approved picture painted again only because it was drawn with another image model (MODEL-2, SW-050).
    const forModelOnly = existing?.status === 'APPROVED' && !marks.length && !opts.force;
    const painted = await this.forModel(forModelOnly ? existing : null, (id, qa) => db.castCharacter.update({ where: { id }, data: { qa } }), () =>
      this.generate({
        kind: 'character',
        item: `character:${spec.key}`,
        over: existing,
        prompt: p,
        size: CAST_SPRITE_SIZE,
        references: anchor ? [anchor.bytes] : [],
        anchor,
        anchorIds: anchors,
        seedParts: ['character', spec.key, guide.guideId],
        description,
        notes,
        words: styleOnly
          ? { ...personWords(spec, own, promptStyleOf(guide, !!anchor)), asked: !!ownersNote(existing?.qa) }
          : undefined,
        model: imageModelOf(guide),
        ...(withoutReference ? { further: { withoutReference, shots: opts.shots } } : {}),
        ...roundOf(paint),
      }),
    );
    if ('kept' in painted) return painted.qa ? { item: await this.stays('character', painted.kept), created: false, qa: painted.qa } : { item: painted.kept, created: false };
    const done = painted.done;
    // A new picture whose check gave no answer never takes the place of an approved one that a failed redraw would have
    // left standing (KI-969): nothing is marked as tried, so the redraw is still owed.
    const stands = marks.every((m) => carryReason(m) || !!opts.keeps?.includes(m));
    if (existing?.status === 'APPROVED' && done.noAnswer && stands) {
      return { item: existing, created: false, ...judged(done) };
    }
    // A forced redraw (the contact-sheet review) that fails its QA keeps the approved item as it was. The redraw of a
    // marked defect (found in the drawing itself by the re-check, FIX-AT-SOURCE, SW-049) that fails is stored as it
    // came out, REJECTED: a picture that failed a check is never used again, so the person is left out of the render.
    if (existing?.status === 'APPROVED' && done.status !== 'APPROVED' && !marks.length) return { item: await this.stays('character', existing), created: false, qa: done.qa };
    // Marked only for what it holds or carries (KI-701: the re-check's question of a base drawing, or the look judge's
    // "holds a phone"), or for what the caller keeps (opts.keeps), a failed redraw keeps the approved picture: a thing in
    // the hands, which every render before had, is better than the person missing from every shot. Its marks are cleared
    // and the failure kept (carryRedraw), so it is not drawn again for them under this re-check; its poses stay.
    if (existing?.status === 'APPROVED' && done.status !== 'APPROVED' && stands) {
      const base = (unmarked(existing.qa) ?? {}) as Record<string, unknown>;
      const item = await db.castCharacter.update({ where: { id: existing.id }, data: { qa: json({ ...base, carryRedraw: { version: RECHECK_VERSION, at: new Date().toISOString(), passed: false, marks } }) } });
      return { item: await this.stays('character', item), created: false, qa: done.qa };
    }
    const stored = await this.keyed(done, `character:${spec.key}`);
    const data = {
      name: spec.name,
      description: spec.description,
      role: spec.role,
      basis: spec.basis,
      likenessRule: spec.basis === 'REAL_LABELLED' ? defaultLikenessRule('REAL_LABELLED') : (spec.likenessRule ?? defaultLikenessRule(spec.basis)),
      nameLabel: spec.basis === 'REAL_LABELLED',
      genericFigure: spec.genericFigure ?? null,
      costume: spec.costume,
      features: spec.features,
      styleGuideId: guide.guideId,
      prompt: p.prompt,
      negativePrompt: p.negativePrompt,
      seed: done.seed,
      baseAssetId: stored.sprite.id,
      baseOriginalAssetId: stored.original.id,
      bbox: json(stored.bbox),
      costUsd: done.painted.costUsd,
      providerCallId: done.painted.callId,
      qa: json({ ...done.qa, ...this.carried(existing, done) }),
      status: done.status,
    };
    try {
      const item = existing ? await db.castCharacter.update({ where: { id: existing.id }, data }) : await db.castCharacter.create({ data: { channelId: this.channelId, key: spec.key, ...data } });
      // Its poses were drawn from the old base: retired, painted again from the new one when needed.
      if (existing) await db.castPose.updateMany({ where: { characterId: existing.id }, data: { status: 'RETIRED' } });
      return { item, created: true, ...judged(done) };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.discard([stored.sprite, stored.original]);
      return { item: await db.castCharacter.findUniqueOrThrow({ where }), created: false };
    }
  }

  /**
   * A character's pose: the APPROVED one, else painted from its base (first reference) and the style anchor, and checked.
   * Without a `description` it is drawn from the words it was drawn from before: a story says them once, when it first
   * asks for the pose, and "dancing" alone is not the "mid-dance, one knee up" its scenes were staged with.
   */
  async ensurePose(characterId: string, poseKey: string, opts: EnsureOptions & { description?: string } = {}): Promise<Ensured<CastPose>> {
    return this.orWithoutNote(() => this.poseOf(characterId, poseKey, opts));
  }

  private async poseOf(characterId: string, poseKey: string, opts: EnsureOptions & { description?: string }): Promise<Ensured<CastPose>> {
    const key = PoseKey.parse(poseKey);
    const { db, providers } = this.deps;
    const character = await db.castCharacter.findUnique({ where: { id: characterId }, include: { baseOriginalAsset: true } });
    if (!character || character.channelId !== this.channelId) throw new NotFoundError('Cast character', characterId);
    const guide = await this.guide();
    if (isPresenter(visualPolicy(guide.content.profile), untagged(character.key), character.name)) throw new CastPresenterError(`pose ${character.key}/${key}`);
    const where = { characterId_poseKey: { characterId, poseKey: key } };
    const existing = await db.castPose.findUnique({ where });
    // A rejected core pose is asked for in the code's words, so that better ones there draw it again (shouldPaint).
    const description = poseDescription(key, opts.description ?? (existing?.status === 'REJECTED' && isCorePose(key) ? undefined : existing?.description));
    const own = drawnFor(character.key);
    const poseAsked = async () =>
      posePrompt(promptStyleOf(guide, !!spriteAnchor(await this.anchors(guide))), character, description, own).prompt;
    // Where the anchors are style only, a pose can be painted from its base drawing alone, without the anchor (PILOT-FIX-5b).
    const styleOnly = anchorIsStyleOnly(visualPolicy(guide.content.profile));
    const further = styleOnly ? async (attempts: readonly CastQaAttempt[]) => !!spriteAnchor(await this.anchors(guide)) && furtherAttempt(attempts, { kind: 'pose' }) !== null : undefined;
    const usable = character.status !== 'RETIRED' && character.status !== 'REJECTED';
    const personNote = noteDrawn(character.qa);
    const owed =
      existing && usable
        ? await this.checkOwed(existing, {
            kind: 'pose',
            force: opts.force,
            guide,
            asked: poseAsked,
            originalId: existing.originalAssetId,
            description: poseBrief(character, description, styleOnly, own),
            identity: () => this.outlast(() => providers.storage.get(character.baseOriginalAsset.storageKey)),
            personNote,
            further,
            save: (data) => db.castPose.update({ where: { id: existing.id }, data }),
          })
        : null;
    if (owed && 'had' in owed) return owed.had;
    const decide = (row: CastPose) =>
      this.shouldPaint(row, guide, opts, `pose ${character.key}/${key}`, character.styleGuideId, poseAsked, further);
    const paint = owed ? owed.paint : existing ? await decide(existing) : true;
    if (existing && !paint) return { item: existing, created: false };
    // A marked pose of a character that can have no new poses stays as it is.
    if (existing?.status === 'APPROVED' && !opts.force && (character.status === 'RETIRED' || character.status === 'REJECTED')) return { item: existing, created: false };
    if (character.status === 'RETIRED') throw new ConflictError(`${character.name} is retired: no new poses`);
    if (character.status === 'REJECTED') throw new CastRejectedError(`character ${character.key}`, ['its base drawing failed the QA: no poses']);
    const anchors = await this.anchors(guide);
    const anchor = spriteAnchor(anchors);
    const marks = marksOf(existing);
    const notes = notesWith(toldNotes(existing?.qa, opts.notes), marks, 'pose');
    const p = withNotes(posePrompt(promptStyleOf(guide, !!anchor), character, description, own), notes);
    const base = await providers.storage.get(character.baseOriginalAsset.storageKey);
    // Without the anchor: the base drawing its only reference, the look in words (the style pack and the figure's build).
    // Not for the review's forced redraw of an approved pose (a failed one keeps it); a marked defect's redraw gets it.
    const withoutReference = anchor && styleOnly && (existing?.status !== 'APPROVED' || marks.length > 0) ? { prompt: withNotes(posePrompt(promptStyleOf(guide, false), character, description, own), notes), references: [base] } : null;
    // An approved picture painted again only because it was drawn with another image model (MODEL-2, SW-050).
    const forModelOnly = existing?.status === 'APPROVED' && !marks.length && !opts.force;
    const painted = await this.forModel(forModelOnly ? existing : null, (id, qa) => db.castPose.update({ where: { id }, data: { qa } }), () =>
      this.generate({
        kind: 'pose',
        item: `pose:${character.key}/${key}`,
        over: existing,
        prompt: p,
        size: CAST_SPRITE_SIZE,
        references: [base, ...(anchor ? [anchor.bytes] : [])],
        anchor,
        anchorIds: anchors,
        seedParts: ['pose', character.key, key, character.id, guide.guideId],
        identity: base,
        personNote,
        description: poseBrief(character, description, styleOnly, own),
        notes,
        words: styleOnly
          ? {
              ...personWords(character, own, promptStyleOf(guide, !!anchor), description),
              asked: !!ownersNote(existing?.qa),
              changed: personNote !== null,
            }
          : undefined,
        model: imageModelOf(guide),
        ...(withoutReference ? { further: { withoutReference } } : {}),
        ...roundOf(paint),
      }),
    );
    if ('kept' in painted) return painted.qa ? { item: await this.stays('pose', painted.kept), created: false, qa: painted.qa } : { item: painted.kept, created: false };
    const done = painted.done;
    // Nor does a new pose whose check gave no answer take an approved one's place (KI-969), as a character's.
    if (existing?.status === 'APPROVED' && done.noAnswer && !marks.length) {
      return { item: existing, created: false, ...judged(done) };
    }
    // A forced redraw (the contact-sheet review) that fails its QA keeps the approved item as it was; the redraw of a
    // marked defect that fails is stored REJECTED (as a character's): the pose is never shown with its defect.
    if (existing?.status === 'APPROVED' && done.status !== 'APPROVED' && !marks.length) return { item: await this.stays('pose', existing), created: false, qa: done.qa };
    const stored = await this.keyed(done, `pose:${character.key}/${key}`);
    const data = {
      description,
      prompt: p.prompt,
      negativePrompt: p.negativePrompt,
      seed: done.seed,
      spriteAssetId: stored.sprite.id,
      originalAssetId: stored.original.id,
      referenceAssetId: character.baseOriginalAssetId,
      bbox: json(stored.bbox),
      costUsd: done.painted.costUsd,
      providerCallId: done.painted.callId,
      qa: json({ ...done.qa, ...this.carried(existing, done) }),
      status: done.status,
    };
    try {
      const item = existing ? await db.castPose.update({ where: { id: existing.id }, data }) : await db.castPose.create({ data: { characterId, poseKey: key, ...data } });
      return { item, created: true, ...judged(done) };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.discard([stored.sprite, stored.original]);
      return { item: await db.castPose.findUniqueOrThrow({ where }), created: false };
    }
  }

  // ── Props and sets ────────────────────────────────────────────────────────

  async ensureProp(input: CastPropSpec, opts: EnsureOptions = {}): Promise<Ensured<CastProp>> {
    return this.orWithoutNote(() => this.propOf(input, opts));
  }

  private async propOf(input: CastPropSpec, opts: EnsureOptions): Promise<Ensured<CastProp>> {
    const spec = CastPropSpec.parse(input);
    const { db } = this.deps;
    const where = { channelId_key: { channelId: this.channelId, key: spec.key } };
    const existing = await db.castProp.findUnique({ where });
    const guide = await this.guide();
    // The object alone, never the place its description puts it in (KI-848): the stage puts it there.
    const described = objectOnly(spec.description);
    const own = drawnFor(spec.key);
    const styleOnly = anchorIsStyleOnly(visualPolicy(guide.content.profile));
    // A new story's thing is asked for by its name too, and with the face it has (KI-980); its row keeps `described`.
    const better = styleOnly && !!own.newStory;
    const words = better ? propBrief(spec.name, described) : described;
    const ownFace = better ? ownFaceOf(spec.name, described) : null;
    const propAsked = async () =>
      propPrompt(promptStyleOf(guide, !!(await this.anchors(guide)).set), words, { ...own, ownFace }).prompt;
    // An approved prop drawn from a description that put it somewhere (story 1's GPS on a park bench) is drawn again
    // once as the object alone; one that fails its QA keeps the approved drawing, marked so (placeRedrawn).
    const placed = !!existing && !opts.force && this.owesAlone(existing);
    const owed = existing
      ? await this.checkOwed(existing, {
          kind: 'prop',
          force: opts.force,
          guide,
          asked: propAsked,
          originalId: existing.originalAssetId,
          description: words,
          ownFace,
          save: (data) => db.castProp.update({ where: { id: existing.id }, data }),
        })
      : null;
    if (owed && 'had' in owed) return owed.had;
    const decide = (row: CastProp) => this.shouldPaint(row, guide, opts, `prop ${spec.key}`, undefined, propAsked);
    const paint = owed ? owed.paint : existing && !placed ? await decide(existing) : true;
    if (existing && !paint) return { item: existing, created: false };
    const anchors = await this.anchors(guide);
    // The set anchor, never the character anchor (not even as a fallback): a character reference turns an object into a character.
    const anchor = anchors.set;
    const marks = marksOf(existing);
    const told = notesWith(toldNotes(existing?.qa, opts.notes), marks, 'prop');
    const notes = placed ? [...(told ?? []), ALONE_RETRY] : told;
    const p = withNotes(propPrompt(promptStyleOf(guide, !!anchor), words, { ...own, ownFace }), notes);
    const forModelOnly = existing?.status === 'APPROVED' && !marks.length && !opts.force;
    const painted = await this.forModel(
      forModelOnly ? existing : null,
      (id, qa) => db.castProp.update({ where: { id }, data: { qa } }),
      () =>
        this.generate({
          kind: 'prop',
          item: `prop:${spec.key}`,
          over: existing,
          prompt: p,
          size: CAST_SPRITE_SIZE,
          references: anchor ? [anchor.bytes] : [],
          anchor,
          anchorIds: anchors,
          seedParts: ['prop', spec.key, guide.guideId],
          description: words,
          ownFace,
          notes,
          words: styleOnly
            ? {
                thing: plainThing(spec.name, described, { newStory: better }),
                ownFace: !!ownFace,
                inHarness: ownFace === 'harness',
                asked: !!ownersNote(existing?.qa),
              }
            : undefined,
          model: imageModelOf(guide),
          ...roundOf(paint),
        }),
      placed ? 'placeRedraw' : 'modelRedraw',
    );
    if ('kept' in painted) return painted.qa ? { item: await this.stays('prop', painted.kept), created: false, qa: painted.qa } : { item: painted.kept, created: false };
    const done = painted.done;
    // An approved prop stands where its new picture's check gave no answer, and is not marked as tried for it (KI-969).
    if (existing?.status === 'APPROVED' && done.noAnswer) return { item: existing, created: false, ...judged(done) };
    // A forced redraw (the contact-sheet review) that fails its QA keeps the approved item as it was; so does the redraw
    // of a marked defect, and its mark is cleared (one bounded round a mark), and the redraw as the object alone made
    // with it is marked as tried (KI-848).
    if (existing?.status === 'APPROVED' && done.status !== 'APPROVED') {
      const tried = placed ? { placeRedraw: { at: new Date().toISOString(), passed: false } } : {};
      const qa = marks.length || placed ? await db.castProp.update({ where: { id: existing.id }, data: { qa: json({ ...(unmarked(existing.qa) as Record<string, unknown>), ...tried }) } }) : existing;
      return { item: await this.stays('prop', qa), created: false, qa: done.qa };
    }
    const stored = await this.keyed(done, `prop:${spec.key}`);
    const data = { name: spec.name, description: described, styleGuideId: guide.guideId, prompt: p.prompt, negativePrompt: p.negativePrompt, seed: done.seed, spriteAssetId: stored.sprite.id, originalAssetId: stored.original.id, bbox: json(stored.bbox), costUsd: done.painted.costUsd, providerCallId: done.painted.callId, qa: json({ ...done.qa, ...this.carried(existing, done) }), status: done.status };
    try {
      const item = existing ? await db.castProp.update({ where: { id: existing.id }, data }) : await db.castProp.create({ data: { channelId: this.channelId, key: spec.key, ...data } });
      return { item, created: true, ...judged(done) };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.discard([stored.sprite, stored.original]);
      return { item: await db.castProp.findUniqueOrThrow({ where }), created: false };
    }
  }

  /** A set (background): painted at 1920×1088 from the set anchor with no characters, people or text, cropped to 1920×1080. */
  async ensureSet(input: CastSetSpec, opts: EnsureOptions = {}): Promise<Ensured<CastSet>> {
    return this.orWithoutNote(() => this.ensureSetAs(withinSpec(CastSetSpec.parse(input)), opts, false));
  }

  /** ensureSet; `resumable` (resumeSet only): a retry the budget refuses after a failed attempt leaves the set a DRAFT, its attempts kept. */
  private async ensureSetAs(spec: CastSetSpec, opts: EnsureOptions, resumable: boolean): Promise<Ensured<CastSet>> {
    const { db } = this.deps;
    const where = { channelId_key: { channelId: this.channelId, key: spec.key } };
    const existing = await db.castSet.findUnique({ where, include: { imageAsset: { select: { storageKey: true } } } });
    const guide = await this.guide();
    // A place as the story left it (KI-836): painted from the approved picture of the place before the change.
    const own = drawnFor(spec.key, spec.view);
    const asked = (style: PromptStyle) =>
      spec.after
        ? afterSetPrompt(style, spec.description, spec.after.change, own)
        : setPrompt(style, spec.description, own);
    const setAsked = async () => asked(promptStyleOf(guide, !!setAnchor(await this.anchors(guide)))).prompt;
    // An approved set painted on blank paper (CUT-4: approved before the paper check existed) is painted again, told so.
    // A pixel check of the picture the stage shows, made each time it is used, until a redraw for it has failed its QA.
    const onPaper = existing?.status === 'APPROVED' && !opts.force && !paperRedrawn(existing.qa) ? (await paperChecks(await this.deps.providers.storage.get(existing.imageAsset.storageKey), spec.description)).problems : [];
    const changed = spec.after;
    const shown = { imageAsset: { select: { storageKey: true } } } as const;
    const owed = existing
      ? await this.checkOwed(existing, {
          kind: 'set',
          force: opts.force,
          guide,
          asked: setAsked,
          originalId: existing.originalAssetId,
          description: spec.description,
          ...(changed ? { samePlace: async () => (await this.pictureBefore(spec.key, changed.of)).bytes } : {}),
          save: (data) => db.castSet.update({ where: { id: existing.id }, data, include: shown }),
        })
      : null;
    if (owed && 'had' in owed) return owed.had;
    // A rejected place is not given NS-3's round (shouldPaint, by the row's time): its own more is ensureSetAgain's, told
    // everything it was rejected for. Given it here, it was painted again in the same words and seeds, told nothing.
    const { updatedAt: _notForPlaces, ...row } = existing ?? {};
    const stale = !!existing && !!changed && (await this.owesPlace(existing, changed.of));
    if (existing && !owed && !onPaper.length && !stale && !(await this.shouldPaint({ ...row, status: existing.status }, guide, opts, `set ${spec.key}`, undefined, setAsked))) return { item: existing, created: false };
    const notes = [...(toldNotes(existing?.qa, opts.notes) ?? []), ...toldReasons(onPaper, 'set')].slice(0, 8);
    const anchors = await this.anchors(guide);
    const anchor = setAnchor(anchors);
    const before = spec.after ? await this.pictureBefore(spec.key, spec.after.of) : null;
    const p = withNotes(asked(promptStyleOf(guide, !!anchor)), notes);
    // Where the anchors are style only, the set's reference is a style swatch of the anchor (its central square), never
    // the whole picture at the set's own shape, which reads as the place to rework. The QA still sees the whole anchor.
    // A place as the story left it is painted from its own picture before the change, which is the place to rework.
    const styleOnly = anchorIsStyleOnly(visualPolicy(guide.content.profile));
    const reference = before?.bytes ?? (anchor ? (styleOnly ? await styleSwatch(anchor.bytes) : anchor.bytes) : null);
    const forModelOnly = existing?.status === 'APPROVED' && !markedDefects(existing.qa).length && !opts.force && !stale;
    const painted = await this.forModel(
      forModelOnly ? existing : null,
      (id, qa) => db.castSet.update({ where: { id }, data: { qa }, include: { imageAsset: { select: { storageKey: true } } } }),
      () =>
        this.generate({
          kind: 'set',
          item: `set:${spec.key}`,
          over: existing,
          prompt: p,
          size: CAST_SET_PAINT_SIZE,
          references: reference ? [reference] : [],
          anchor,
          anchorIds: anchors,
          seedParts: ['set', spec.key, guide.guideId],
          description: spec.description,
          notes,
          words: styleOnly ? { asked: !!ownersNote(existing?.qa) } : undefined,
          model: imageModelOf(guide),
          ...(before ? { samePlace: before.bytes } : {}),
          ...(resumable ? { draftOnBudget: true } : {}),
          ...roundOf(owed?.paint ?? true),
        }),
      onPaper.length ? 'paperRedraw' : 'modelRedraw',
    );
    if ('kept' in painted) return painted.qa ? { item: await this.stays('set', painted.kept), created: false, qa: painted.qa } : { item: painted.kept, created: false };
    const done = painted.done;
    // An approved place stands where its new picture's check gave no answer (KI-969).
    if (existing?.status === 'APPROVED' && done.noAnswer) return { item: existing, created: false, ...judged(done) };
    // A forced redraw (the contact-sheet review) that fails its QA keeps the approved item as it was; so does one from
    // its place's new picture, which counts as tried for that picture (owesPlace).
    if (existing?.status === 'APPROVED' && done.status !== 'APPROVED') {
      const base = (existing.qa && typeof existing.qa === 'object' ? existing.qa : {}) as Record<string, unknown>;
      const tried = before && { qa: json({ ...base, paintedFrom: before.assetId }) };
      const kept = tried ? await db.castSet.update({ where: { id: existing.id }, data: tried }) : existing;
      return { item: await this.stays('set', kept), created: false, qa: done.qa };
    }
    return this.saveSet(spec, guide, p, done, existing, before?.assetId);
  }

  /**
   * The picture a place as the story left it is painted from (KI-836): the approved picture of set `of`, the place
   * before the change, as the stage shows it. Without it the set cannot be had (CastRejectedError: its shots are
   * staged in the place as it was).
   */
  private async pictureBefore(key: string, of: string): Promise<{ assetId: string; bytes: Uint8Array }> {
    const row = await this.deps.db.castSet.findUnique({ where: { channelId_key: { channelId: this.channelId, key: of } }, include: { imageAsset: { select: { storageKey: true } } } });
    if (!row || row.status !== 'APPROVED') throw new CastRejectedError(`set ${key}`, [`its place's picture before the change (set ${of}) has not been had`]);
    return { assetId: row.imageAssetId, bytes: await this.deps.providers.storage.get(row.imageAsset.storageKey) };
  }

  /**
   * A painted set stored (its original, and the picture cropped to the frame) and its row written: the existing row in
   * place, else a new one. `from`: the picture of its place before a change it was painted from (owesPlace).
   */
  private async saveSet(spec: CastSetSpec, guide: EffectiveGuide, p: CastPrompt, done: Passed, existing: CastSet | null, from?: string): Promise<Ensured<CastSet>> {
    const { db } = this.deps;
    const where = { channelId_key: { channelId: this.channelId, key: spec.key } };
    const painted = done.painted;
    const cropped = await cropToFrame(painted.result.bytes);
    const original = await this.store(painted.result.bytes, painted.result.mimeType, painted.result, { role: 'original', item: `set:${spec.key}`, seed: done.seed });
    const image = await this.storeAsset({
      channelId: this.channelId,
      kind: 'IMAGE',
      bytes: cropped,
      mimeType: 'image/png',
      width: CAST_SET_SIZE.width,
      height: CAST_SET_SIZE.height,
      provider: painted.result.meta.provider,
      isMock: painted.result.meta.mock,
      metadata: { role: 'set', item: `set:${spec.key}`, croppedFrom: original.id },
    });
    await this.linkCall(painted.callId, image.id);
    const data = { name: spec.name, description: spec.description, styleGuideId: guide.guideId, prompt: p.prompt, negativePrompt: p.negativePrompt, seed: done.seed, imageAssetId: image.id, originalAssetId: original.id, costUsd: painted.costUsd, providerCallId: painted.callId, qa: json({ ...done.qa, ...this.carried(existing, done), ...(from ? { paintedFrom: from } : {}) }), status: done.status };
    try {
      const item = existing ? await db.castSet.update({ where: { id: existing.id }, data }) : await db.castSet.create({ data: { channelId: this.channelId, key: spec.key, ...data } });
      return { item, created: true, ...judged(done) };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      await this.discard([image, original]);
      return { item: await db.castSet.findUniqueOrThrow({ where }), created: false };
    }
  }

  /**
   * A set taken up where its last generation stopped, for a caller that runs again and again (an episode's frame
   * render and its presenter sets): a DRAFT is never painted from the start again.
   *
   * The asset QA its stored picture still owes is made first. A picture that passes is APPROVED as it is. One that
   * fails is painted again only while the row's QA record counts fewer than 1 + CAST_QA_MAX_REGENERATIONS attempts:
   * the count is kept on the row, so it holds across runs, and the set is REJECTED after the last. A DRAFT whose
   * check still cannot be made (over the ceiling, a refused or failed call) is returned as it is, unpainted.
   *
   * Only a failed last attempt rejects a set here, never the budget: when the budget refuses the next picture after
   * one that failed, the set is left a DRAFT with its attempts (QA status UNCHECKED), and a later run with room
   * paints the next. A caller must not show a DRAFT whose last attempt failed.
   *
   * A picture is counted on the row as soon as it is painted, before it is judged or stored, so a run that fails
   * between the two does not paint that attempt again. (A set with no row yet has nowhere to count its first
   * picture until it is saved: the row needs its picture.) Two failures give the count back, as nobody judged the
   * picture: the job being stopped, and an AI account with no credit left (KI-967) or a refused key (KI-969).
   *
   * Any other set (none yet, APPROVED, REJECTED, retired, a draft made before the QA existed) is ensured as usual,
   * with the same rule for a refusing budget.
   */
  async resumeSet(input: CastSetSpec): Promise<Ensured<CastSet>> {
    const spec = withinSpec(CastSetSpec.parse(input));
    const { db, providers } = this.deps;
    const existing = await db.castSet.findUnique({ where: { channelId_key: { channelId: this.channelId, key: spec.key } }, include: { originalAsset: { select: { storageKey: true } } } });
    const record = existing?.status === 'DRAFT' ? CastQaRecord.safeParse(existing.qa) : null;
    if (!existing || spec.after || !record?.success || !record.data.attempts.length) return this.ensureSetAs(spec, {}, true);
    const guide = await this.guide();
    const anchors = await this.anchors(guide);
    const anchor = setAnchor(anchors);
    const attempts = [...record.data.attempts];
    const mark = async (status: 'APPROVED' | 'REJECTED' | 'DRAFT'): Promise<Ensured<CastSet>> => {
      const qa: CastQaRecord = { ...record.data, status: status === 'DRAFT' ? 'UNCHECKED' : status, attempts, checkedAt: new Date().toISOString() };
      return { item: await db.castSet.update({ where: { id: existing.id }, data: { qa: json(qa), status } }), created: false, qa };
    };
    const last = attempts.at(-1)!;
    if (last.passed && last.vision === null) {
      // The stored picture's check is still owed: made on the picture as it was painted, as its generation would have
      // (the paper check first: a picture on paper fails without its vision check).
      const stored = await providers.storage.get(existing.originalAsset.storageKey);
      const paper = (await paperChecks(await cropToFrame(stored), spec.description)).problems;
      if (paper.length) attempts[attempts.length - 1] = { ...last, passed: false, reasons: paper };
      else {
        const v = await this.vision({ kind: 'set', description: spec.description, anchor }, stored, null);
        if (v === 'unchecked') return { item: existing, created: false };
        if (v instanceof ProviderError) return { item: existing, created: false, noAnswer: v };
        const reasons = visionPassed(v, 'set') ? [] : visionReasons(v, 'set');
        attempts[attempts.length - 1] = { ...last, passed: reasons.length === 0, vision: v, reasons };
      }
    }
    if (attempts.at(-1)!.passed) return mark('APPROVED');
    if (attempts.length > CAST_QA_MAX_REGENERATIONS) return mark('REJECTED');
    // The verdict is kept before anything is painted, so a run that stops here does not pay for the same check again.
    await mark('DRAFT');
    // A picture just painted is counted on the row before anything else can fail (the row still shows the one before it).
    // `unjudged`: the attempts before one that is counted and has no verdict yet.
    let unjudged: readonly CastQaAttempt[] | null = null;
    const counted = async (all: readonly CastQaAttempt[]) => {
      unjudged = all.slice(0, -1);
      await write(all);
    };
    // A verdict that failed it is kept at once, reasons and all, for the attempt after it (one that passed is saved below).
    const judged = async (all: readonly CastQaAttempt[]) => {
      unjudged = null;
      if (!all.at(-1)!.passed) await write(all);
    };
    const write = async (all: readonly CastQaAttempt[]) => {
      const qa: CastQaRecord = { ...record.data, status: 'UNCHECKED', attempts: [...all], checkedAt: new Date().toISOString() };
      await db.castSet.update({ where: { id: existing.id }, data: { qa: json(qa), status: 'DRAFT' } });
    };
    const p = setPrompt(promptStyleOf(guide, !!anchor), spec.description, drawnFor(spec.key, spec.view));
    // As ensureSetAs: where the anchors are style only, the reference is the anchor's style swatch.
    const styleOnly = anchorIsStyleOnly(visualPolicy(guide.content.profile));
    const reference = anchor ? (styleOnly ? await styleSwatch(anchor.bytes) : anchor.bytes) : null;
    const done = await this.generate({ kind: 'set', item: `set:${spec.key}`, prompt: p, size: CAST_SET_PAINT_SIZE, references: reference ? [reference] : [], anchor, anchorIds: anchors, seedParts: ['set', spec.key, guide.guideId], description: spec.description, words: styleOnly ? {} : undefined, model: imageModelOf(guide), earlier: attempts, draftOnBudget: true, onPainted: counted, onJudged: judged }).catch(async (err: unknown) => {
      // The job's stop (a deploy) or an AI account with no credit left came before the picture was judged: it is not one of
      // the attempts the QA failed. Counted as one, the last of them would reject the set for good, seen by nobody.
      if (unjudged && (this.deps.signal?.aborted || stopsTheJob(err, providers))) await write(unjudged);
      throw err;
    });
    return this.saveSet(spec, guide, p, done, existing);
  }

  /**
   * A set for a shot that cannot be shown without it (never blank), where the
   * channel's anchors are style only; on any other channel this is ensureSet. As
   * ensureSet, but a set an earlier run left REJECTED under this same guide
   * version gets one more bounded round (1 + CAST_QA_MAX_REGENERATIONS
   * attempts, under the same ceiling), told what it was rejected for. Within a
   * round every attempt is already told why the one before it failed. A set
   * that is still REJECTED comes back REJECTED with its QA record: the caller
   * fails the shot with those reasons, it never shows another place or a
   * blank card. A rejection made under a newer guide version is never painted
   * over (CastRejectedError, as ensureSet).
   */
  async ensureSetAgain(input: CastSetSpec): Promise<Ensured<CastSet>> {
    try {
      return await this.ensureSet(input);
    } catch (err) {
      if (!(err instanceof CastRejectedError)) throw err;
      // Only where the anchors are style only (the channel's places change with each story, so a shot cannot stand in
      // another shot's place). Elsewhere a rejected set is never painted again under the same guide: its scene borrows.
      if (!anchorIsStyleOnly(visualPolicy((await this.guide()).content.profile))) throw err;
      const spec = CastSetSpec.parse(input);
      const row = await this.deps.db.castSet.findUnique({ where: { channelId_key: { channelId: this.channelId, key: spec.key } } });
      if (!row || row.status !== 'REJECTED' || row.styleGuideId !== (await this.guide()).guideId) throw err;
      const { todo, rejected } = retryTold(failuresOf(row.qa, true), 'set', {});
      const told = [...todo, ...rejected];
      return this.ensureSet(input, {
        force: true,
        notes: told.length ? told : ['the last picture failed its check: draw exactly what the description says'],
      });
    }
  }

  /**
   * Approved people checked again before a render shows them (FIX-AT-SOURCE, SW-049; RECHECK_VERSION): a character's
   * base drawing (its key) or a pose ("character/pose"). Story 1's third render reused crew drawn with helicopters
   * beside their heads and poses with a third hand, approved before QA 1.9 existed: approved pictures were reused
   * forever under the checks they were made with.
   *
   * Checked: an APPROVED item whose re-check is owed (recheckOwed: none under the current version, or marked since).
   * Its marks (lookDefects) and the `claims` given for it are asked as CLAIMS: one the drawing does not plainly show on
   * its own (the look judge saw it where other people and things stood around the figure) is dropped. RECHECK_SHEET
   * drawings a call, each the keyed sprite on white.
   *
   * Each result is stored on the item's QA record (recheck). A failed item is marked with what was found (lookDefects,
   * recheckMarks), so the caller's next ensure of it draws it again told that, and a redraw that fails leaves it
   * REJECTED: a picture that failed a check is never used. A passed one loses its marks. Nothing is checked where the
   * channel's figures get no figure checks (History & Economics: every item 'skipped'), and with a MOCK AI, over the
   * ceiling or when the call fails, the item is 'unchecked' and nothing is stored. Where the service is down (no answer
   * for two calls in a row, SilentCalls), the rest are 'unchecked' without a call, and `noAnswer` says so.
   */
  async recheck(items: readonly RecheckItem[], opts: { claims?: ReadonlyMap<string, readonly string[]> } = {}): Promise<RecheckResult> {
    const { db, providers } = this.deps;
    const guide = await this.guide();
    const outcomes: RecheckOutcome[] = [];
    let costUsd = 0;
    const skip = (it: RecheckItem) => outcomes.push({ ...it, status: 'skipped', reasons: [] });
    if (!checksFigures(guide.content, 'character')) {
      for (const it of items) skip(it);
      return { outcomes, costUsd };
    }
    type Row = { item: RecheckItem; id: string; qa: unknown; storageKey: string; claims: string[] };
    const rows: Row[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      const id = `${it.kind}:${it.key}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const [characterKey, poseKey] = it.key.split('/') as [string, string | undefined];
      const character = await db.castCharacter.findUnique({ where: { channelId_key: { channelId: this.channelId, key: characterKey } }, include: { baseAsset: { select: { storageKey: true } } } });
      const row =
        it.kind === 'character'
          ? character && { id: character.id, status: character.status, qa: character.qa, storageKey: character.baseAsset.storageKey }
          : character && poseKey
            ? await db.castPose
                .findUnique({ where: { characterId_poseKey: { characterId: character.id, poseKey } }, include: { spriteAsset: { select: { storageKey: true } } } })
                .then((p) => p && { id: p.id, status: p.status, qa: p.qa, storageKey: p.spriteAsset.storageKey })
            : null;
      const claims = [...new Set([...markedDefects(row?.qa), ...(opts.claims?.get(it.key) ?? [])].map((x) => x.trim()).filter(Boolean))].slice(0, 6);
      if (!row || row.status !== 'APPROVED' || (!recheckOwed(row.qa, it.kind) && !claims.length)) {
        skip(it);
        continue;
      }
      rows.push({ item: it, id: row.id, qa: row.qa, storageKey: row.storageKey, claims });
    }
    const unchecked = (list: readonly Row[]) => {
      for (const r of list) outcomes.push({ ...r.item, status: 'unchecked', reasons: [] });
    };
    const silent = new SilentCalls();
    let noAnswer = null as ProviderError | null;
    if (providers.ai.info.mock) {
      unchecked(rows);
      return { outcomes, costUsd };
    }
    const system = recheckSystemPrompt(guide.content);
    const sheets: Row[][] = [];
    for (let i = 0; i < rows.length; i += RECHECK_SHEET) sheets.push(rows.slice(i, i + RECHECK_SHEET));
    const store = async (r: Row, passed: boolean, reasons: string[]) => {
      const base = (r.qa && typeof r.qa === 'object' ? r.qa : {}) as Record<string, unknown>;
      const recheck = { version: RECHECK_VERSION, at: new Date().toISOString(), passed, reasons: reasons.slice(0, 16) };
      const qa = json(passed ? { ...(unmarked(base) as Record<string, unknown>), recheck } : { ...base, recheck, lookDefects: recheckMarks(reasons) });
      if (r.item.kind === 'character') await db.castCharacter.update({ where: { id: r.id }, data: { qa } });
      else await db.castPose.update({ where: { id: r.id }, data: { qa } });
      outcomes.push({ ...r.item, status: passed ? 'passed' : 'failed', reasons });
    };
    const one = async (sheet: Row[]) => {
      const drawings = sheet.map((r, i) => ({ label: RECHECK_LABELS[i]!, kind: r.item.kind, claims: r.claims }));
      const content = recheckPrompt(drawings);
      const images = await Promise.all(
        sheet.map(async (r, i) => ({ mimeType: 'image/png' as const, data: await forVision(await onWhite(await providers.storage.get(r.storageKey))), label: `DRAWING ${RECHECK_LABELS[i]!}` })),
      );
      const usd = qaUsd(providers.ai.info, this.deps.qaModel, { input: images.length * 1600 + Math.ceil((system.length + content.length) / 4), output: 250 * images.length });
      if (usd === null) return unchecked(sheet);
      const answer = await this.checkAnswer(usd, (correction) => {
        costUsd += usd;
        return this.call(
          'ai',
          'generateObject',
          () =>
            providers.ai.generateObject({
              task: RECHECK_TASK,
              schema: RecheckAnswer,
              schemaName: 'CastRecheck',
              system,
              cacheSystemPrompt: true,
              messages: [{ role: 'user', content: correction ? `${content}\n\n${correction}` : content, images }],
              effort: 'low',
              maxTokens: 3000,
              ...(this.deps.qaModel ? { model: this.deps.qaModel } : {}),
              ...(this.deps.signal ? { signal: this.deps.signal } : {}),
            }),
          { request: { task: RECHECK_TASK, items: sheet.map((r) => `${r.item.kind}:${r.item.key}`), version: RECHECK_VERSION }, summarize: (x) => x.object },
        );
      });
      silent.note(answer);
      if (answer instanceof ProviderError && isPassing(answer)) noAnswer = answer;
      if (answer === 'unchecked' || answer instanceof ProviderError) return unchecked(sheet);
      for (const [i, r] of sheet.entries()) {
        const d = answer.drawings.find((x) => x.drawing === RECHECK_LABELS[i]);
        if (!d) {
          unchecked([r]);
          continue;
        }
        const reasons = recheckReasons(d, r.claims, r.item.kind);
        await store(r, reasons.length === 0, reasons);
      }
    };
    for (let i = 0; i < sheets.length; i += RECHECK_PARALLEL) {
      const group = sheets.slice(i, i + RECHECK_PARALLEL);
      if (silent.down) for (const sheet of group) unchecked(sheet);
      else await Promise.all(group.map(one));
    }
    // In the order the items were asked for (sheets answer in any order).
    const asked = new Map<string, number>();
    for (const [i, it] of items.entries()) if (!asked.has(`${it.kind}:${it.key}`)) asked.set(`${it.kind}:${it.key}`, i);
    outcomes.sort((a, b) => asked.get(`${a.kind}:${a.key}`)! - asked.get(`${b.kind}:${b.key}`)!);
    return { outcomes, costUsd: Math.round(costUsd * 1e6) / 1e6, ...(noAnswer ? { noAnswer } : {}) };
  }

  /**
   * A drawing defect the look judge saw on screen in an APPROVED character, pose (key "character/pose") or prop: kept
   * on its QA record (lookDefects, at most eight, once each), so the next call that asks for the item draws it again,
   * told the defect (shouldPaint). False: there is no such approved item, and nothing was marked. A set is never marked
   * (a set is judged as a place, by its own QA).
   */
  async markDefect(item: { kind: 'character' | 'pose' | 'prop'; key: string }, defects: readonly string[]): Promise<boolean> {
    const { db } = this.deps;
    const add = defects.map((d) => d.trim()).filter(Boolean);
    if (!add.length) return false;
    const marked = (qa: unknown) => json({ ...((qa && typeof qa === 'object' ? qa : {}) as Record<string, unknown>), lookDefects: [...new Set([...markedDefects(qa), ...add])].slice(0, 8) });
    if (item.kind === 'prop') {
      const row = await db.castProp.findUnique({ where: { channelId_key: { channelId: this.channelId, key: item.key } } });
      if (row?.status !== 'APPROVED') return false;
      await db.castProp.update({ where: { id: row.id }, data: { qa: marked(row.qa) } });
      return true;
    }
    const [characterKey, poseKey] = item.key.split('/') as [string, string | undefined];
    const character = await db.castCharacter.findUnique({ where: { channelId_key: { channelId: this.channelId, key: characterKey } } });
    if (!character) return false;
    if (item.kind === 'character') {
      if (character.status !== 'APPROVED') return false;
      await db.castCharacter.update({ where: { id: character.id }, data: { qa: marked(character.qa) } });
      return true;
    }
    const pose = poseKey ? await db.castPose.findUnique({ where: { characterId_poseKey: { characterId: character.id, poseKey } } }) : null;
    if (pose?.status !== 'APPROVED') return false;
    await db.castPose.update({ where: { id: pose.id }, data: { qa: marked(pose.qa) } });
    return true;
  }

  /** A character with its poses, by key. */
  async character(key: string): Promise<(CastCharacter & { poses: CastPose[] }) | null> {
    return this.deps.db.castCharacter.findUnique({ where: { channelId_key: { channelId: this.channelId, key } }, include: { poses: { orderBy: { createdAt: 'asc' } } } });
  }

  // ── Style-anchor candidates ───────────────────────────────────────────────

  /**
   * A style-anchor candidate for a channel that has no approved anchors yet
   * (the look bench): one fictional figure on plain white (the character
   * anchor) or one illustrated environment (the set anchor), painted from the
   * style pack alone with the cast's own prompts. It takes no reference image,
   * whatever anchors the guide has, so a new candidate never copies an old
   * one. It goes through the same budget, ledger and asset QA as the cast (the
   * key-out checks for the figure, the vision check, at most
   * CAST_QA_MAX_REGENERATIONS redraws), and nothing is saved: the caller
   * decides what becomes an anchor. `nonce` varies the seed (a fresh candidate
   * is a new picture, not the same one again).
   *
   * `styleOfAnchor` (MODERN-1): a candidate is painted in the channel's own
   * style. A figure gets the character anchor as its reference (the drawing
   * style only: a different person, in the clothes described). A place is
   * painted as a story's set is: a style swatch of the set anchor (never the
   * whole picture, whose place reads through) and the style-only wording,
   * which says the place is empty. Without it, the place was asked for in the
   * look's figure words and every modern place came back with a person in it.
   * Either is checked against its anchor.
   */
  async paintAnchorCandidate(input: AnchorCandidateSpec, opts: { nonce?: string; styleOfAnchor?: boolean } = {}): Promise<AnchorCandidate> {
    const guide = await this.guide();
    const none: LoadedAnchors = { character: null, set: null, problems: [] };
    const seedParts = ['anchor', input.role, input.key, guide.guideId, opts.nonce ?? ''];
    if (input.role === 'character') {
      const spec = CastCharacterSpec.parse({ key: input.key, name: input.name, description: input.description, role: 'style anchor candidate', basis: 'FICTION', costume: input.costume, features: input.features });
      if (isPresenter(visualPolicy(guide.content.profile), spec.key, spec.name)) throw new CastPresenterError(`anchor candidate ${spec.key}`);
      const own = opts.styleOfAnchor ? await loadAnchors(this.deps.db, this.deps.providers.storage, { character: guide.content.visualStyle.anchors.character, set: null }) : none;
      const anchor = spriteAnchor(own);
      const prompt = characterPrompt(promptStyleOf(guide, !!anchor), spec);
      const done = await this.generate({ kind: 'character', item: `anchor:character:${spec.key}`, prompt, size: CAST_SPRITE_SIZE, references: anchor ? [anchor.bytes] : [], anchor, anchorIds: own, seedParts, description: `${spec.description}; costume: ${spec.costume}; features: ${spec.features}`, model: imageModelOf(guide) });
      const r = done.painted.result;
      return { role: 'character', bytes: r.bytes, mimeType: r.mimeType, width: r.width, height: r.height, status: done.status, qa: done.qa, prompt, costUsd: done.painted.costUsd, providerCallId: done.painted.callId, mock: r.meta.mock };
    }
    const spec = CastSetSpec.parse({ key: input.key, name: input.name, description: input.description });
    const own = opts.styleOfAnchor ? await loadAnchors(this.deps.db, this.deps.providers.storage, guide.content.visualStyle.anchors) : none;
    const anchor = setAnchor(own);
    const prompt = setPrompt(promptStyleOf(guide, !!anchor), spec.description);
    const reference = anchor ? (anchorIsStyleOnly(visualPolicy(guide.content.profile)) ? await styleSwatch(anchor.bytes) : anchor.bytes) : null;
    const done = await this.generate({ kind: 'set', item: `anchor:set:${spec.key}`, prompt, size: CAST_SET_PAINT_SIZE, references: reference ? [reference] : [], anchor, anchorIds: own, seedParts, description: spec.description, model: imageModelOf(guide) });
    const r = done.painted.result;
    return { role: 'set', bytes: await cropToFrame(r.bytes), mimeType: 'image/png', width: CAST_SET_SIZE.width, height: CAST_SET_SIZE.height, status: done.status, qa: done.qa, prompt, costUsd: done.painted.costUsd, providerCallId: done.painted.callId, mock: r.meta.mock };
  }

  // ── The drawing model comparison (MODEL-1) ────────────────────────────────

  /**
   * An item of the library drawn again with another image model, in the words every story's drawings were asked for in
   * before KI-980 (a new story's own better words are left out: each model is given the same ones), from the
   * same references (the style anchor of the library's period; a pose's base drawing), the same key-out and the same
   * drawing check, once (no retry: how the model draws it the first time). Nothing is stored: the library's rows and
   * files are left as they are, and the picture is the caller's. A pose is drawn from `base`, the same model's drawing
   * of the person (as the library would after a switch); without one, from the library's own base drawing.
   */
  async trial(item: TrialItem, model: string, opts: { base?: Uint8Array } = {}): Promise<TrialDrawing> {
    const { db, providers } = this.deps;
    const guide = await this.guide();
    const anchors = await this.anchors(guide);
    const styleOnly = anchorIsStyleOnly(visualPolicy(guide.content.profile));
    const once = { anchorIds: anchors, model, once: true } as const;
    let done: Passed;
    let prompt: CastPrompt;
    if (item.kind === 'set') {
      const row = await db.castSet.findUnique({ where: { channelId_key: { channelId: this.channelId, key: item.key } } });
      if (!row) throw new NotFoundError('Cast set', item.key);
      const anchor = setAnchor(anchors);
      prompt = setPrompt(promptStyleOf(guide, !!anchor), row.description);
      const reference = anchor ? (styleOnly ? await styleSwatch(anchor.bytes) : anchor.bytes) : null;
      done = await this.generate({ ...once, kind: 'set', item: `trial:set:${row.key}`, prompt, size: CAST_SET_PAINT_SIZE, references: reference ? [reference] : [], anchor, seedParts: ['set', row.key, guide.guideId], description: row.description });
    } else {
      const key = item.kind === 'character' ? item.key : item.characterKey;
      const character = await db.castCharacter.findUnique({ where: { channelId_key: { channelId: this.channelId, key } }, include: { baseOriginalAsset: true } });
      if (!character) throw new NotFoundError('Cast character', key);
      if (isPresenter(visualPolicy(guide.content.profile), untagged(character.key), character.name)) throw new CastPresenterError(`character ${character.key}`);
      const anchor = spriteAnchor(anchors);
      if (item.kind === 'character') {
        const spec = { name: character.name, description: character.description, role: character.role, basis: character.basis, genericFigure: character.genericFigure, costume: character.costume ?? '', features: character.features ?? '' };
        prompt = characterPrompt(promptStyleOf(guide, !!anchor), CastCharacterSpec.parse({ key: character.key, ...spec, genericFigure: spec.genericFigure ?? undefined }));
        done = await this.generate({ ...once, kind: 'character', item: `trial:character:${character.key}`, prompt, size: CAST_SPRITE_SIZE, references: anchor ? [anchor.bytes] : [], anchor, seedParts: ['character', character.key, guide.guideId], description: characterBrief(spec, styleOnly) });
      } else {
        const pose = await db.castPose.findUnique({ where: { characterId_poseKey: { characterId: character.id, poseKey: item.poseKey } } });
        const description = poseDescription(item.poseKey, pose?.description);
        prompt = posePrompt(promptStyleOf(guide, !!anchor), character, description);
        const base = opts.base ?? (await providers.storage.get(character.baseOriginalAsset.storageKey));
        done = await this.generate({ ...once, kind: 'pose', item: `trial:pose:${character.key}/${item.poseKey}`, prompt, size: CAST_SPRITE_SIZE, references: [base, ...(anchor ? [anchor.bytes] : [])], anchor, seedParts: ['pose', character.key, item.poseKey, character.id, guide.guideId], identity: base, description: poseBrief(character, description, styleOnly) });
      }
    }
    const r = done.painted.result;
    return { model, original: r.bytes, sprite: done.key?.png ?? null, status: done.status, qa: done.qa, costUsd: done.painted.costUsd, prompt: prompt.prompt, notes: r.notes };
  }

  // ── Generation and QA ─────────────────────────────────────────────────────

  /**
   * Whether an existing row is painted (again): never an APPROVED one unless
   * forced, or marked with a drawing defect the look judge saw on screen
   * (markDefect); a REJECTED one only by a guide version newer than the one it was
   * made with, or by the same version when it is now asked for in other words
   * (`askedNow`, its prompt as it would be painted, differs from the one stored, a call's notes aside;
   * PILOT-FIX-4), else CastRejectedError: a project pinned to an older version
   * never repaints, and so never overwrites, what a newer version rejected;
   * anything else (a draft, a retired one) always. The library is one row per
   * channel and key, shared by every version: an APPROVED item drawn under a
   * newer version is reused by a project pinned to an older one.
   *
   * A person rejected by the same version in the same words (`further`: where
   * the anchors are style only) is painted on from its stored attempts when
   * furtherAttempt allows them (PILOT-FIX-5b: a person rejected before the
   * attempt without the style reference existed gets it once): `earlier` holds
   * the stored attempts, and only the further ones are painted.
   *
   * NS-3: one rejected by the same version in the same words, with no attempt left, gets one round more in a render
   * asked for after it (`rejectedBefore`; never in a Retry of the render that rejected it): `again` holds what its last
   * pictures failed for, told to the first new one. Once: the record says so (freshRound), and it stays out from then
   * on, until a newer guide version or other words ask for it.
   */
  private async shouldPaint(row: { status: string; qa?: unknown; styleGuideId?: string; prompt?: string; updatedAt?: Date }, guide: EffectiveGuide, opts: EnsureOptions, what: string, guideOf?: string, askedNow?: () => Promise<string>, further?: (attempts: readonly CastQaAttempt[]) => Promise<boolean>): Promise<Paint> {
    if (opts.force) return true;
    // A marked defect, or a picture drawn with another image model than the channel's now (MODEL-2, SW-050).
    if (row.status === 'APPROVED') return markedDefects(row.qa).length > 0 || (await this.owesModel(row));
    if (row.status === 'REJECTED') {
      const madeWith = row.styleGuideId ?? guideOf;
      const made = madeWith === undefined ? null : madeWith === guide.guideId ? { version: guide.version } : await this.deps.db.channelStyleGuide.findUnique({ where: { id: madeWith }, select: { version: true } });
      if (made && made.version >= guide.version) {
        // The same version asking for it in other words now (PILOT-FIX-4: a fix to how a person is asked for) paints it
        // again: story 1's 35 people rejected for a name card or a crowd were never drawn again under that version.
        // The words as asked, without a call's own notes (". Fix: …"): notes alone never paint a rejected item again.
        if (made.version === guide.version && askedNow && row.prompt !== undefined && (await askedNow()) !== withoutNotes(row.prompt)) return true;
        // In the same words, a person goes on from its stored round when that round allows an attempt more (bounded:
        // each one is stored with it, and furtherAttempt allows none past its two).
        if (made.version === guide.version && further) {
          // Checked against the record's shape, and kept as stored (the parse would drop the channel's own QA answers).
          const stored = CastQaRecord.safeParse(row.qa);
          if (stored.success && (await further(stored.data.attempts))) return { earlier: [...(row.qa as CastQaRecord).attempts] };
        }
        // NS-3: a render asked for after the rejection gives it one round more, in new pictures, once.
        const since = this.deps.rejectedBefore;
        if (since && row.updatedAt && row.updatedAt < since && !hadFreshRound(row.qa)) {
          return { again: failuresOf(row.qa, anchorIsStyleOnly(visualPolicy(guide.content.profile))).slice(0, 4) };
        }
        throw new CastRejectedError(what, rejectionReasons(row.qa));
      }
    }
    return true;
  }

  /**
   * Paints until an attempt passes the QA (new seed each time, at most 1 + CAST_QA_MAX_REGENERATIONS attempts in a
   * round); a person whose round failed goes on with the attempts furtherAttempt allows (`further`).
   */
  private async generate(a: {
    kind: QaKind;
    item: string;
    /** The row it is painted over, if any: what its owner says is wrong with it is among the notes (toldNotes). */
    over?: { id: string; status: string; qa: unknown } | null;
    prompt: CastPrompt;
    size: { width: number; height: number };
    references: ImageReference[];
    anchor: LoadedAnchor | null;
    anchorIds: LoadedAnchors;
    seedParts: string[];
    description: string;
    /** A prop with a face or legs of its own: its check expects them (KI-980). */
    ownFace?: OwnFace | null;
    notes?: string[];
    /** Where the anchors are style only: what a retry says again, instead of what came out wrong (KI-980). */
    words?: RetryWords | undefined;
    /** A pose: the character's approved base drawing, which the QA compares it with. */
    identity?: Uint8Array;
    /** A pose: the owner's note that base drawing was made with, which the QA is told too (KI-980). */
    personNote?: string | null;
    /** The image model to draw with (the guide's profile; null: the provider's default). */
    model?: string | null;
    /** The attempts an earlier run already made (resumeSet): this one goes on from their count, never from the start. */
    earlier?: readonly CastQaAttempt[];
    /** resumeSet only: a retry the budget refuses after a failed attempt ends as a DRAFT with its attempts kept, not as REJECTED (a later run goes on from their count). */
    draftOnBudget?: boolean;
    /** resumeSet only: called when a picture has been painted, with every attempt so far and that picture's (counted as failed until it is judged). */
    onPainted?: (attempts: readonly CastQaAttempt[]) => Promise<void>;
    /** resumeSet only: called when that picture has its verdict, with every attempt so far. */
    onJudged?: (attempts: readonly CastQaAttempt[]) => Promise<void>;
    /**
     * A person, where the channel's anchors are style only and it has a figure anchor (PILOT-FIX-5b): how it is painted
     * without the anchor as its reference (its prompt, and its references: none for a character, its base drawing for
     * a pose), and the shots a character is in. A round that fails goes on with what furtherAttempt allows.
     */
    further?: { withoutReference: { prompt: CastPrompt; references: ImageReference[] }; shots?: number | undefined };
    /** With `earlier` (a person's stored round, shouldPaint): only the attempts furtherAttempt allows, never the round again. */
    furtherOnly?: boolean;
    /** NS-3: a round given again to a rejected item: its pictures get seeds of their own, and the first is told this. */
    again?: readonly string[];
    /** One attempt and no retry (the drawing model comparison: how a model draws it the first time). */
    once?: boolean;
    /** A set painted from its place's picture before a change (KI-836): that picture, which it must stay the place of. */
    samePlace?: Uint8Array;
  }): Promise<Passed> {
    const attempts: CastQaAttempt[] = [...(a.earlier ?? [])];
    // Written by each attempt below (typed as declared: a closure assigns them).
    let last = null as { painted: Painted; key: KeyoutResult | null; seed: number } | null;
    // A prop's latest picture whose only fault is that it is another thing than the one asked for, and its attempt.
    let other = null as { picture: NonNullable<typeof last>; at: number } | null;
    let unchecked = false as boolean;
    let refused = false as boolean;
    let unjudged = false as boolean;
    // KI-969: the check of the last picture was asked for and gave no usable answer.
    let noAnswer = null as ProviderError | null;
    const notesPart = a.notes?.length ? `review:${a.notes.join('|')}` : '';
    // One attempt (`path`: an attempt beyond the round): painted, keyed and judged. False: the budget refused its picture.
    const attempt = async (n: number, path: FurtherAttempt | null): Promise<boolean> => {
      const without = path === WITHOUT_STYLE_REFERENCE;
      // A round given again never paints the pictures of the round before it: the same words and seeds make the same ones.
      const parts = a.again ? [...a.seedParts, 'again'] : a.seedParts;
      const seed = path ? castSeed(this.channelId, ...parts, notesPart, `retry-${n}`, path) : castSeed(this.channelId, ...parts, notesPart, n === 0 ? '' : `retry-${n}`);
      const { image } = this.deps.providers;
      const references = without ? a.further!.withoutReference.references : a.references;
      const refs = references.slice(0, MAX_PAINT_REFERENCES).length;
      const price = image.estimateCostUsd({ ...a.size, ...(a.model ? { model: a.model } : {}), ...(refs ? { references: refs } : {}) });
      // Fail closed: a real call without a price would pass any ceiling unseen (MOCK pictures cost nothing).
      if (price.usd === null && !image.info.mock) throw new CastUnpricedError(a.item, a.model ?? image.defaults.model, price.source);
      const usd = price.usd;
      // A retry is told what was wrong with the attempt before it (a new seed alone repeats the same mistake). The first
      // picture without the anchor is not: what the anchor's pictures were rejected for names the anchor's clothes.
      const before = attempts.at(-1);
      const asked = without ? a.further!.withoutReference.prompt : a.prompt;
      const failed = before ? (a.words ? failedFor(before) : before.reasons) : [];
      const told = failed.length && (!without || before!.withoutStyleReference) ? failed : !before && a.again ? a.again : [];
      const prompt = told.length ? retryPrompt(asked, told, a.kind, a.words) : asked;
      // Where a person can be painted without the anchor, the ledger says how each of its pictures and checks was made.
      const ledger = a.further ? { path: path ?? WITH_STYLE_REFERENCE, ...(path ? { beyondRound: whyFurther(attempts, path, a.further.shots) } : {}) } : {};
      // A service that is only not answering is waited for here, the attempts made so far kept (KI-969); the budget is
      // asked before each request for the picture.
      const paint = async () => {
        if (this.deps.budget && !(await this.deps.budget('image', usd))) throw new CastBudgetError(a.item);
        return this.paint(prompt, seed, a.size, references, { item: a.item, attempt: n, ...ledger }, a.model ?? null);
      };
      const painted = await this.outlast(paint, { usd, picture: true }).catch(async (err: unknown) => {
        if (err instanceof CastBudgetError) {
          refused = true;
          if (last) return null; // keep what was painted: judged below as it stands
          throw err;
        }
        const note = ownersNote(a.over?.qa);
        if (!(err instanceof ImageRefusedError) || !a.over || !note) throw err;
        // Sent once: a note the provider refuses would be refused in every render, and keep other redraws from being made.
        await redrawSettled(this.deps.db, a.kind, a.over.id, { note, at: new Date().toISOString(), renderId: this.deps.renderId ?? '', drawn: false, refused: true });
        throw a.over.status === 'APPROVED' && !markedDefects(a.over.qa).length ? err : new NoteRefusedError(this.deps.providers.image.info.name, err.message);
      });
      if (!painted) return false;
      await a.onPainted?.([...attempts, { seed, passed: false, vision: null, keyout: null, reasons: [] }]);
      let key: KeyoutResult | null = null;
      let keyout: CastQaKeyout | null = null;
      if (a.kind !== 'set') {
        try {
          key = await keyoutWhite(painted.result.bytes);
          keyout = await keyoutChecks(key.png, key.bbox, key.source);
        } catch (err) {
          if (!(err instanceof KeyoutEmptyError)) throw err;
          keyout = { ok: false, borderTransparent: 1, subjectArea: 0, partialAlpha: 0, problems: ['the picture is blank after the key-out'] };
        }
      }
      last = { painted, key, seed };
      const reasons = keyout && !keyout.ok ? [...keyout.problems] : [];
      // A set on blank paper (CUT-4) is painted again, told so, without paying for its vision check.
      if (a.kind === 'set') reasons.push(...(await paperChecks(await cropToFrame(painted.result.bytes), a.description)).problems);
      // A place as the story left it that is not the place in its picture before the change is painted again, told so
      // (a MOCK picture is no painting of anything: not compared).
      if (a.kind === 'set' && a.samePlace && !reasons.length && !this.deps.providers.image.info.mock) reasons.push(...(await samePlaceChecks(await cropToFrame(painted.result.bytes), a.samePlace)).problems);
      let vision: QaVerdict | null = null;
      if (!reasons.length) {
        const judge = { ...a, note: ownersNote(a.over?.qa), ledger };
        const v = await this.vision(judge, painted.result.bytes, key?.png ?? null);
        if (v instanceof ProviderError) {
          // Nobody found anything wrong with it: kept with its check owed (checkOwed), never rejected for it.
          noAnswer = v;
          unchecked = true;
        } else if (v === 'unchecked') {
          // Painted without the anchor, a picture is never kept unjudged: only the QA compares it with the anchor (a
          // MOCK AI judges nothing: the key-out alone approves it, as it does any picture).
          if (without && !this.deps.providers.ai.info.mock) {
            reasons.push(UNJUDGED_WITHOUT_REFERENCE);
            unjudged = true;
          } else unchecked = true;
        } else {
          vision = v;
          reasons.push(...faultsOf(v, a.kind, without));
          // A set the QA did not say shows its own place (where the anchors are style only) was not checked for it.
          if (!reasons.length && placeUnanswered(v, a.kind, (await this.guide()).content)) unchecked = true;
        }
      }
      const passed = reasons.length === 0;
      attempts.push({ seed, passed, vision, keyout, reasons, ...(without ? { withoutStyleReference: true } : {}) });
      if (a.kind === 'prop' && onlyWrongThing(vision)) other = { picture: last, at: attempts.length - 1 };
      await a.onJudged?.(attempts);
      return true;
    };
    for (let n = attempts.length; !a.furtherOnly && n <= (a.once ? 0 : CAST_QA_MAX_REGENERATIONS); n++) {
      if (!(await attempt(n, null)) || attempts.at(-1)!.passed || wrongThings(a.kind, attempts) > 1) break;
    }
    // A person whose round failed: what furtherAttempt allows (none after the budget refused a picture, nor after a
    // picture whose QA could not be made: the next one could not be judged either).
    if (a.further && !refused) {
      for (let path = furtherAttempt(attempts, { kind: a.kind, shots: a.further.shots }); path; path = furtherAttempt(attempts, { kind: a.kind, shots: a.further.shots })) {
        if (!(await attempt(attempts.length, path)) || unjudged) break;
      }
    }
    // A prop with nothing wrong but that it is another thing (KI-980) was drawn again once, and nothing better came: it
    // is kept, marked, for a shot without its thing is worse. Its attempt goes last: the last one is the picture kept.
    // An approved drawing stands, but for the two givesWay names.
    if (other && !attempts.at(-1)!.passed && (a.over?.status !== 'APPROVED' || givesWay(a.over.qa))) {
      const [kept] = attempts.splice(other.at, 1);
      attempts.push({ ...kept!, passed: true, reasons: [] });
      last = other.picture;
    }
    // Nothing painted (a stored round given nothing further: shouldPaint never asks for one): still rejected.
    if (!last) throw new CastRejectedError(a.item.replace(':', ' '), [...new Set(attempts.flatMap((x) => x.reasons))]);
    const final = attempts.at(-1)!;
    // A failed last attempt rejects the item, unless the budget alone stopped the retries of a resumable set.
    const status: Passed['status'] = final.passed ? (unchecked && !this.deps.providers.ai.info.mock ? 'DRAFT' : 'APPROVED') : refused && a.draftOnBudget ? 'DRAFT' : 'REJECTED';
    // A person passed by this QA (its figure checks made, QA 1.9 or later) owes no re-check under the current version.
    const checked = status === 'APPROVED' && final.vision !== null && checksFigures((await this.guide()).content, a.kind);
    const at = new Date().toISOString();
    const qa: CastQaRecord = {
      status: status === 'APPROVED' ? 'APPROVED' : status === 'REJECTED' ? 'REJECTED' : 'UNCHECKED',
      anchors: anchorIdsOf(a.anchorIds),
      attempts,
      ...recordedOf(a.kind, final.vision),
      reviewNotes: a.notes ?? [],
      ...(checked ? { recheck: { version: RECHECK_VERSION, at, passed: true, reasons: [] } } : {}),
      // The model it was drawn with: a later change of the channel's model draws it again (MODEL-2, SW-050).
      model: a.model ?? this.deps.providers.image.defaults.model,
      ...(a.again ? { freshRound: true } : {}),
      checkedAt: at,
    };
    return { painted: last!.painted, key: last!.key, qa, status, seed: last!.seed, ...(noAnswer ? { noAnswer } : {}) };
  }

  /**
   * The vision check of one attempt: 'unchecked' when none can be made (a MOCK AI, over the ceiling, a call refused for
   * good), a ProviderError when it was asked for and gave no usable answer (checkAnswer, KI-969). `note`: what the owner
   * of the drawing it is painted over says of it, and `personNote` of a pose's person. The check is told both where it
   * asks for the right thing, place or person: where the anchors are style only (KI-980).
   */
  private async vision(
    a: {
      kind: QaKind;
      description: string;
      ownFace?: OwnFace | null | undefined;
      note?: string | null;
      personNote?: string | null | undefined;
      anchor: LoadedAnchor | null;
      identity?: Uint8Array;
      ledger?: Record<string, unknown>;
    },
    original: Uint8Array,
    sprite: Uint8Array | null,
  ): Promise<QaVerdict | 'unchecked' | ProviderError> {
    const { providers } = this.deps;
    if (providers.ai.info.mock) return 'unchecked';
    const guide = await this.guide();
    const system = qaSystemPrompt(guide.content);
    // A figure's face and its body enlarged, where its drawing defects are checked: two more images in the same call.
    const figure = !!sprite && checksFigures(guide.content, a.kind);
    const closeUp = figure ? await faceCloseUp(sprite) : null;
    const body = figure ? await bodyCloseUp(sprite) : null;
    const told = anchorIsStyleOnly(visualPolicy(guide.content.profile));
    const notes = {
      ...(told && a.note ? { note: a.note } : {}),
      ...(told && a.personNote ? { personNote: a.personNote } : {}),
    };
    const content = qaPrompt({
      kind: a.kind,
      description: a.description,
      period: this.deps.period ?? null,
      anchored: !!a.anchor,
      ownFace: a.ownFace ?? null,
      ...notes,
      ...(closeUp ? { closeUp: true } : {}),
      ...(body ? { bodyCloseUp: true } : {}),
    });
    const images = [
      ...(a.anchor ? [{ mimeType: 'image/png' as const, data: await forVision(a.anchor.bytes), label: 'STYLE ANCHOR' }] : []),
      ...(a.identity ? [{ mimeType: 'image/png' as const, data: await forVision(a.identity), label: 'BASE DRAWING' }] : []),
      { mimeType: 'image/png' as const, data: await forVision(original), label: 'CANDIDATE' },
      ...(sprite ? [{ mimeType: 'image/png' as const, data: await onGrey(sprite), label: 'KEYED SPRITE' }] : []),
      ...(closeUp ? [{ mimeType: 'image/png' as const, data: closeUp, label: 'FACE CLOSE-UP' }] : []),
      ...(body ? [{ mimeType: 'image/png' as const, data: body, label: 'BODY CLOSE-UP' }] : []),
    ];
    const tokens = qaCallTokens(images.length, system.length + content.length);
    return this.checkAnswer(qaUsd(providers.ai.info, this.deps.qaModel, tokens), (correction) =>
      this.call(
        'ai',
        'generateObject',
        () =>
          providers.ai.generateObject({
            task: QA_TASK,
            schema: qaVisionSchema(guide.content),
            schemaName: 'CastQaVision',
            system,
            cacheSystemPrompt: true,
            messages: [{ role: 'user', content: correction ? `${content}\n\n${correction}` : content, images }],
            effort: 'low',
            maxTokens: 4000,
            ...(this.deps.qaModel ? { model: this.deps.qaModel } : {}),
            ...(this.deps.signal ? { signal: this.deps.signal } : {}),
          }),
        { request: { task: QA_TASK, kind: a.kind, images: images.length, promptVersion: QA_PROMPT_VERSION, ...a.ledger }, summarize: (x) => x.object },
      ),
    );
  }

  /** One picture through the image provider, on the channel's image model when its profile names one (else the provider's default). */
  private async paint(p: CastPrompt, seed: number, size: { width: number; height: number }, references: ImageReference[], summary: { item: string; attempt: number; path?: FurtherAttempt; beyondRound?: string }, model: string | null = null): Promise<Painted> {
    const image = this.deps.providers.image;
    let callId: string | null = null;
    const refs = references.slice(0, MAX_PAINT_REFERENCES);
    const own = model ? { model } : {};
    const result = await this.call('image', 'image.generate', () => image.generate({ prompt: p.prompt, negativePrompt: p.negativePrompt, width: size.width, height: size.height, seed, ...own, ...(refs.length ? { referenceImages: refs } : {}), ...(this.deps.signal ? { signal: this.deps.signal } : {}) }), {
      request: { ...summary, prompt: p.prompt, negativePrompt: p.negativePrompt, width: size.width, height: size.height, seed, model: model ?? image.defaults.model, referenceImages: refs.length },
      summarize: (r) => ({ width: r.width, height: r.height, seed: r.seed, costUsd: r.costUsd, notes: r.notes }),
      onRecorded: (id) => (callId = id),
    });
    const costUsd = result.costUsd ?? image.estimateCostUsd({ width: size.width, height: size.height, ...own, ...(refs.length ? { references: refs.length } : {}) }).usd;
    return { result, callId, costUsd };
  }

  private store(bytes: Uint8Array, mimeType: string, r: ImageResult, metadata: Record<string, unknown>): Promise<MediaAsset> {
    return this.storeAsset({ channelId: this.channelId, kind: 'IMAGE', bytes, mimeType, width: r.width, height: r.height, provider: r.meta.provider, isMock: r.meta.mock, metadata });
  }

  /** A painted picture stored, storage waited for where it is only not answering: it is paid for (KI-969). */
  private storeAsset(a: StoreLibraryAsset): Promise<MediaAsset> {
    return this.outlast(() => storeLibraryAsset(this.deps.db, this.deps.providers.storage, a));
  }

  /** Stores the original and its keyed sprite (a rejected attempt's too: the row keeps what failed); the ledger call is linked to the sprite. */
  private async keyed(done: Passed, item: string): Promise<{ sprite: MediaAsset; original: MediaAsset; bbox: SpriteBox }> {
    const r = done.painted.result;
    const key = done.key ?? (await keyoutWhite(r.bytes).catch(() => null));
    const original = await this.store(r.bytes, r.mimeType, r, { role: 'original', item, seed: r.seed, qa: done.qa.status });
    // A blank key-out (nothing left) keeps the original as its "sprite": it is REJECTED and never shown.
    const png = key?.png ?? r.bytes;
    const bbox = key?.bbox ?? { x: 0, y: 0, width: r.width, height: r.height };
    const sprite = await this.storeAsset({
      channelId: this.channelId,
      kind: 'IMAGE',
      bytes: png,
      mimeType: 'image/png',
      width: bbox.width,
      height: bbox.height,
      provider: r.meta.provider,
      isMock: r.meta.mock,
      metadata: { role: 'sprite', item, keyedFrom: original.id, bbox, qa: done.qa.status },
    });
    await this.linkCall(done.painted.callId, sprite.id);
    return { sprite, original, bbox };
  }

  private async linkCall(callId: string | null, assetId: string): Promise<void> {
    if (callId) await this.deps.db.providerCall.updateMany({ where: { id: callId, outputAssetId: null }, data: { outputAssetId: assetId } });
  }

  /** Removes assets made for an item someone else saved first (best effort). */
  private async discard(assets: MediaAsset[]): Promise<void> {
    const ids = assets.map((a) => a.id);
    await this.deps.db.providerCall.updateMany({ where: { outputAssetId: { in: ids } }, data: { outputAssetId: null } });
    await this.deps.db.mediaAsset.deleteMany({ where: { id: { in: ids } } });
    for (const a of assets) await this.deps.providers.storage.delete(a.storageKey).catch(() => undefined);
  }
}

/** A person's words as their check is told them: the person alone where people are drawn alone; no light for a new story. */
const briefWords =
  (styleOnly: boolean, o: DrawnFor) =>
  (text: string | null | undefined): string => {
    const own = styleOnly ? personOnly(text) : (text ?? '');
    return styleOnly && o.newStory ? withoutLightPhrases(own) : own;
  };

/**
 * What a person's retry says again (KI-980), as in its prompt: who they are (a real person only as the generic figure
 * they are drawn as), the clothes, the features, the build and the seat.
 */
function personWords(
  c: Pick<CastCharacter, 'basis' | 'description'> & {
    genericFigure?: string | null | undefined;
    costume?: string | null;
    features?: string | null;
  },
  o: DrawnFor,
  style: PromptStyle,
  pose?: string,
): RetryWords {
  const words = (text: string | null | undefined) => {
    const own = personOnly(text);
    return own ? (o.newStory ? withoutLightPhrases(own) : withoutLighting(own)) : null;
  };
  const furniture = pose === undefined ? null : furnitureOf(personOnly(pose), !!o.newStory);
  const person = words(c.basis === 'REAL_LABELLED' ? c.genericFigure : c.description);
  return { person, costume: words(c.costume), features: words(c.features), furniture, build: buildOf(style) };
}

/**
 * Names that would be written on the picture, or that say nothing of the thing: the description is asked for alone. No
 * such name: a letter opener, a bullet-proof vest, and notes that are money ("a wad of notes", "the bank notes").
 */
const NO_NAME = new RegExp(
  `\\b(?:${[
    'text|writ(?:ing|ten)|words?|lettering|inscri\\w*|label\\w*|numbers?|digits?|signs?|notices?|messages?',
    'headlines?|newspapers?|posters?|banners?|certificates?|evidence|exhibits?|clues?',
    'letters?(?![\\s-]+(?:opener|box|rack|knife|bomb))',
    '(?<!-|\\b(?:bullet|fire|water|sound|shock|theft)\\s)proof',
    '(?<!\\b(?:bank|money|cash|dollar|pound|euro|krona|kronor|franc|counterfeit)[\\s-]' +
      '|\\b(?:wad|bundle|roll|brick)s?\\s+of\\s+(?:[\\w-]+\\s+){0,2})notes?',
  ].join('|')})\\b`,
  'i',
);

/** Whether a description names a thing by this noun, one of it or several. */
const namesNoun = (noun: string, description: string): boolean => {
  const one = noun.replace(/ies$/, 'y').replace(/(ch|sh|ss|x)es$/, '$1').replace(/([^s])s$/, '$1');
  const stem = one.replace(/[^a-z0-9]/g, '.').replace(/y$/, '(?:y|ie)');
  return new RegExp(`\\b${stem}(?:s|es)?\\b`, 'i').test(description);
};

/** Words for a measure or a holder: what they are of is the thing ("a pair of handcuffs", "a roll of duct tape"). */
const MEASURES = new RegExp(
  `^(?:${[
    'pair|set|roll|reel|coil|stack|pile|heap|bundle|bunch|wad|stick|bar|block|brick|lump|piece|sheet|strip|slice',
    'length|box|can|tin|bag|sack|case|crate|packet|pack|carton|bottle|jar|jug|cup|mug|glass|bowl|plate|tray|tub|tube',
    'bucket|barrel|drum|canister|vial|basket|flock|herd|team|swarm|litter|couple|row|string|cluster|collection',
    'bouquet|loaf|suit',
  ].join('|')})(?:e?s)?$`,
);
/** Things that come by the number ("Locker 118"). Any other number is a model's, and its make alone misleads. */
const NUMBERED = /^(?:box|locker|container|crate|case|bag|key|door|safe|vault|drawer|parcel|card|cabinet)$/;
/** A picture, by its description's own noun. Who or what the picture is of is never drawn for its name's sake. */
const PICTURE = new RegExp(
  '\\bframed\\b|\\b(?:(?:picture|photo|painting|portrait|gilt) frames?|pictures?|paintings?|portraits?|photos?' +
    '|photographs?|prints?|posters?|drawings?|sketch(?:es)?|engravings?|etchings?)$',
);
/** A person is no name for a thing ("Girl with a Pearl Earring"): they would be drawn. */
const A_PERSON = /^(?:(?:wo)?m[ae]n|girls?|boys?|lad(?:y|ies)|child(?:ren)?|persons?|people)$/;
/** Whether a name has this noun in small letters: then it is the thing's own word, and no make, ship or title. */
const ownWord = (noun: string, name: string): boolean =>
  new RegExp(`\\b${noun.replace(/[^a-z0-9]/g, '.')}\\b`).test(name);

/**
 * What a thing's name calls it: its own noun and what is said of it, never where it is, whose it is or a number. Null
 * where the name says nothing that can be drawn: words that would be written on it, or a person. `noun`: the word that
 * says what it is. `model`: a make whose number is its other half ("Bell 206" is a helicopter, and "bell" is none), in
 * its whole name; no word of it says what it is, so it is said only where the description does not either.
 */
function calledThing(name: string): { words: string; noun: string; model?: true } | null {
  if (/["“”]/.test(name) || NO_NAME.test(name)) return null;
  const own = objectOnly(name).replace(/^.*['’]s?\s+/, '');
  const head = castHead(own).filter((w) => !/\d/.test(w));
  const noun = head.at(-1);
  const whole = own.replace(/^(?:an?|the)\s+/i, '');
  // Nothing but letters and numbers in one: "MP5", "an M16".
  if (!noun) return /[a-z]-?\d/i.test(whole) ? { words: whole, noun: whole.toLowerCase(), model: true } : null;
  if (A_PERSON.test(noun)) return null;
  const of = MEASURES.test(noun) ? /\bof\s+(?!(?:the|an?|his|her|their)\b)(.+)$/i.exec(own)?.[1] : undefined;
  const what = of ? castHead(of).filter((w) => !/\d/.test(w)) : [];
  if (what.length) return { words: `${head.join(' ')} of ${what.join(' ')}`, noun: what.at(-1)! };
  const said = noun.replace(/[^a-z0-9]/g, '.');
  const model = new RegExp(`\\b${said}(?:-\\d|[\\s-]+(?:\\d{3,}|[a-z]+-?\\d|\\d+[a-z]))`, 'i');
  if (model.test(own) && !NUMBERED.test(noun) && !ownWord(noun, name)) return { words: whole, noun, model: true };
  return { words: head.join(' '), noun };
}

/**
 * Whether a description says what the thing is, whatever its name: an animal, a picture, or a vehicle or a piece of
 * furniture whose name may be only a name. "Bell 206", "The Sea Wolf" and "Black Hawk" are a make, a ship and a
 * helicopter, and with "bell", "wolf" or "hawk" before "a helicopter in police colours" that would be drawn too. The
 * thing's own word says more than its description ("the ambulance", "a white van with a red cross") and stays.
 */
function saysItself(name: string, noun: string, description: string): boolean {
  if (PICTURE.test(nounPhrase(description))) return true;
  // "Rex" is "a large guard dog" by its description alone; "The statue", "a large lion on a plinth", is not.
  const [face, called] = [ownFaceOf(name, description), ownFaceOf(name)];
  if (called ? !face : face && ownFaceOf(description) === face) return true;
  return !!largeKindIn(description) && !largeKindOf(name) && !ownWord(noun, name);
}

/**
 * A thing its name gives by two nouns ("Bow and arrow"), both of them (KI-981): its check is to find "exactly one
 * object", and a description that names one of the two says nothing of the other. Null for any other name ("Black and
 * white photograph"), and where the description says itself what the thing is.
 */
function bothNamed(name: string, description: string): { words: string; nouns: string[] } | null {
  if (/["\u201c\u201d]/.test(name) || NO_NAME.test(name)) return null;
  const words = objectOnly(name).replace(/^.*['\u2019]s?\s+/, '').replace(/^(?:an?|the)\s+/i, '').trim();
  const nouns = (/^([\w\s-]+) and ([\w\s-]+)$/i.exec(words) ?? []).slice(1).map((x) => x.split(/\s+/).at(-1)!);
  if (nouns.length < 2 || nouns.some((noun) => onlyDescribes(noun)) || /^[A-Z]/.test(nouns[1]!)) return null;
  if (/\b(?:and .* and|with|of|in|on|for|from)\b/i.test(words)) return null;
  if (PICTURE.test(nounPhrase(description)) || largeKindIn(description) || ownFaceOf(name, description)) return null;
  return { words: words.toLowerCase(), nouns: nouns.map((noun) => noun.toLowerCase()) };
}

/**
 * What a new story's thing is drawn from and checked against (KI-980): its description, led by what it is where the
 * description does not say so. A description that said only what a thing looks like ("a large canvas holdall", "white,
 * with a blue stripe") was painted as something else, and its check, told the same words, could not see it. For a make
 * or a model the plain word leads ("a helicopter", drawnAsOf), and for a measure what it is of ("pair of handcuffs"). A
 * make no plain word is known of leads by its whole name where the description says looks alone: it says more than
 * nothing ("Boeing 727: white with a red stripe"). An animal in harness is always said with what it pulls or carries:
 * "a brown horse with a white nose" of a "Horse and cart" would be painted, and passed, without its cart (KI-981).
 */
export function propBrief(name: string, description: string): string {
  if (harnessOf(name, description)) {
    if (harnessOf('', description)) return description;
    const own = (harnessOf(name)?.words ?? objectOnly(name)).replace(/^.*['\u2019]s?\s+/, '');
    return `${own.replace(/^(?:an?|the)\s+/i, '').toLowerCase()}: ${description}`;
  }
  const both = bothNamed(name, description);
  if (both) {
    const says = both.nouns.every((noun) => namesNoun(noun, description));
    return `${says ? '' : `${both.words}: `}${description.replace(/[\s.,;]+$/, '')}, drawn together as one object`;
  }
  const as = drawnAsOf(name, description);
  if (as) return namesNoun(as, description) ? description : `${withArticle(as)}: ${description}`;
  const called = calledThing(name);
  if (!called || namesNoun(called.noun, description)) return description;
  const says = called.model ? !looksAlone(description) : saysItself(name, called.noun, description);
  return says ? description : `${called.words}: ${description}`;
}

/** The phrase a description opens with, from its article to where what it has or where it is begins. */
const OPENING = new RegExp(
  '^(?:an?|the|one|two|three)\\s+[^\\s.;:(,][^\\s]*(?:[^.;:(]|\\.(?=\\d))*?' +
    '(?=\\s*(?:$|[;:(]|\\.(?!\\d)|\\s(?:with|on|in|at|that|which|showing)\\b))',
  'i',
);

/**
 * What a prop is, in a few words with its own noun in them, for the one retry that corrects a wrong thing (KI-980):
 * the plain word of a make, what its name calls it, else what its description opens with ("a folded sheet of cream
 * paper"), else the whole name of a make ("the Boeing 727"). Null where none names it: the first words of a description
 * are often looks alone, and "the one thing in the picture is heavy" ("heavy, old steel safe with a dial") corrected
 * nothing. In a new story an animal in harness is both, never "the horse" or "the cart".
 */
export function plainThing(name: string, description: string, o: DrawnFor = {}): string | null {
  const pair = o.newStory ? harnessOf(name, description) : null;
  if (pair) return `the ${pair.animal} with ${pair.thing ? `the ${pair.thing} it pulls` : 'its load'}`;
  const as = drawnAsOf(name, description);
  if (as) return withArticle(as);
  const called = calledThing(name);
  if (called && !called.model && !saysItself(name, called.noun, description)) return `the ${called.words}`;
  const opening = OPENING.exec(description.trim())?.[0].replace(/[\s,]+$/, '');
  return opening && !looksAlone(opening) ? opening : called?.model ? `the ${called.words}` : (opening ?? null);
}

/**
 * What the QA is told a character's drawing shows. Where people are drawn alone (the anchors are style only) it is the
 * person alone (personOnly): a brief that said "standing by their grounded aircraft" let a helicopter in the picture
 * pass as the brief's. A new story's is told without the phrases of light its painter is not told either (KI-980).
 */
export function characterBrief(
  spec: { basis: string; genericFigure?: string | null | undefined; description: string; costume: string | null; features: string | null },
  styleOnly: boolean,
  o: DrawnFor = {},
): string {
  const own = briefWords(styleOnly, o);
  return `${own(spec.basis === 'REAL_LABELLED' ? spec.genericFigure : spec.description) || 'one person'}; costume: ${own(spec.costume)}; features: ${own(spec.features)}`;
}

/**
 * What the QA is told a pose shows (the person alone where people are drawn alone, as characterBrief). A new story's
 * pose in the very words it is painted from, the way it is turned among them (poseWords, KI-980).
 */
export function poseBrief(
  character: Pick<CastCharacter, 'genericFigure' | 'description' | 'costume'>,
  description: string,
  styleOnly: boolean,
  o: DrawnFor = {},
): string {
  const own = briefWords(styleOnly, o);
  const costume = own(character.costume);
  const pose = o.newStory ? poseWords(description) : personOnly(description) || 'a new pose of the same person';
  // The check fails a picture for anything beside the person that the pose does not sit on, lean on or hold (KI-983).
  const table = o.newStory ? tableDrawnWith(pose) : null;
  const theirs = table ? ` (the ${table} they use, and what these words put on it, are part of the pose)` : '';
  return styleOnly
    ? `${own(character.genericFigure ?? character.description) || 'one person'}${costume ? `; costume: ${costume}` : ''}; pose: ${pose}${theirs}`
    : `${character.genericFigure ?? character.description}${character.costume ? `; costume: ${character.costume}` : ''}; pose: ${description}`;
}

/**
 * The prompt of a retry: the QA's reasons for rejecting the previous attempt, as things to avoid this time. With
 * `words` (where the anchors are style only, KI-980) it is told how the picture is to be ("This time: …"), and a reason
 * only where nothing better can be said for it.
 */
export function retryPrompt(
  p: CastPrompt,
  reasons: readonly string[],
  kind: QaKind = 'character',
  words?: RetryWords,
): CastPrompt {
  if (words) {
    const { todo, rejected } = retryTold(reasons, kind, words);
    const told = todo.length ? `. This time: ${todo.join('; ')}` : '';
    const why = rejected.length
      ? `. The previous attempt was rejected because: ${rejected.join('; ')}. Avoid that this time`
      : '';
    return { ...p, prompt: `${p.prompt}${told}${why}` };
  }
  const r = [...new Set(toldReasons(reasons, kind).map((x) => x.trim().replace(/[.;\s]+$/, '')).filter(Boolean))].slice(0, 6);
  return r.length ? { ...p, prompt: `${p.prompt}. The previous attempt was rejected because: ${r.join('; ')}. Avoid that this time` } : p;
}

/** Whether an approved set was already painted again for blank paper and the redraw failed its QA (kept as it was, CUT-4). */
export const paperRedrawn = (qa: unknown): boolean => !!qa && typeof qa === 'object' && 'paperRedraw' in qa;
/** Whether an approved prop's redraw as the object alone (KI-848) was tried and failed its QA: not tried again. */
export const placeRedrawn = (qa: unknown): boolean => !!qa && typeof qa === 'object' && 'placeRedraw' in qa;
/** The picture (its asset) a place as the story left it was painted from, as its record has it (owesPlace, KI-969). */
const paintedFrom = (qa: unknown): string | null => {
  const from = (qa as { paintedFrom?: unknown } | null)?.paintedFrom;
  return typeof from === 'string' ? from : null;
};
/** What a prop drawn with the place its description put it in is told when drawn again as the object alone (KI-848). */
const ALONE_RETRY = 'draw the object alone, with nothing under, behind or around it: no seat, bench, table, shelf, floor, ground or vehicle';

function withNotes(p: CastPrompt, notes?: string[]): CastPrompt {
  const n = (notes ?? []).map((x) => x.trim().replace(/[.;\s]+$/, '')).filter(Boolean);
  return n.length ? { ...p, prompt: `${p.prompt}. Fix: ${n.join('; ')}` } : p;
}

/** A stored prompt without the notes withNotes added to it (". Fix: …"). */
const withoutNotes = (prompt: string): string => prompt.replace(/\. Fix: [\s\S]*$/, '');

/** The QA call's estimated USD at the QA model's rates (the provider's dearest when that model is not listed); null: unpriced. */
export function qaUsd(info: ProviderSet['ai']['info'], model: string | undefined, tokens: { input: number; output: number }): number | null {
  if (info.mock) return 0;
  const own = info.rates.filter((r) => r.provider === info.name);
  const pick = (unit: string) => (model ? own.find((r) => r.model === model && r.unit === unit) : undefined) ?? own.filter((r) => r.unit === unit).sort((x, y) => y.usdPerUnit - x.usdPerUnit)[0];
  const input = pick('INPUT_TOKENS');
  const output = pick('OUTPUT_TOKENS');
  if (!input || !output) return null;
  return Math.round((tokens.input * input.usdPerUnit + tokens.output * output.usdPerUnit) * 1e6) / 1e6;
}

/** A keyed sprite flattened on white, as it was drawn (the re-check judges it as a picture of one person on white). */
async function onWhite(sprite: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await sharp(sprite).flatten({ background: '#ffffff' }).png().toBuffer());
}

/** The painted 1920×1088 set cropped to the 1920×1080 frame (centred: 4 px off the top and bottom). */
export async function cropToFrame(bytes: Uint8Array): Promise<Uint8Array> {
  const meta = await sharp(bytes).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (width < CAST_SET_SIZE.width || height < CAST_SET_SIZE.height) throw new Error(`A set must be at least ${CAST_SET_SIZE.width}×${CAST_SET_SIZE.height} (got ${width}×${height})`);
  const left = Math.floor((width - CAST_SET_SIZE.width) / 2);
  const top = Math.floor((height - CAST_SET_SIZE.height) / 2);
  return new Uint8Array(await sharp(bytes).extract({ left, top, width: CAST_SET_SIZE.width, height: CAST_SET_SIZE.height }).png().toBuffer());
}
