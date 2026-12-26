import {
  OPPORTUNITY_SCORE_KEYS,
  STORY_SCORE_KEYS,
  STORY_VALUE_KEYS,
  type HistoricalValueKey,
  type OpportunityScoreKey,
  type StoryScoreKey,
  type StoryValueKey,
} from './contracts/story.ts';
import type { BeatFunction, ClaimVerdict, ConfidenceLevel, HistoricalStatus, InformationClass, Presentation, ReconstructionLevel } from './enums.ts';

/**
 * Story ranking and evidence rules, shared by the story stage, the API and
 * the dashboard. All deterministic: the critic scores a story's appeal; how
 * far it can be trusted comes from the evidence it rests on.
 */

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/** Weights of the appeal components (they sum to 1). */
export const STORY_SCORE_WEIGHTS: Readonly<Record<StoryScoreKey, number>> = {
  intrigue: 0.2,
  humanDrama: 0.15,
  surprise: 0.13,
  stakes: 0.12,
  visualPotential: 0.12,
  escalation: 0.1,
  emotionalWeight: 0.1,
  financialStakes: 0.08,
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Weighted appeal, 0–10. */
export function appealScore(scores: Readonly<Record<StoryScoreKey, number>>): number {
  let sum = 0;
  for (const key of STORY_SCORE_KEYS) sum += STORY_SCORE_WEIGHTS[key] * scores[key];
  return round2(sum);
}

/** Appeal multiplier at historical confidence 0; it rises linearly to 1 at confidence 10. */
export const CONFIDENCE_FLOOR = 0.55;

export function confidenceMultiplier(historicalConfidence: number): number {
  const c = Math.min(10, Math.max(0, historicalConfidence));
  return CONFIDENCE_FLOOR + (1 - CONFIDENCE_FLOOR) * (c / 10);
}

/**
 * Overall rank: appeal discounted by weak evidence, so a sensational but
 * poorly supported story does not automatically beat a fascinating,
 * well-supported one.
 */
export function rankScore(appeal: number, historicalConfidence: number): number {
  return round2(appeal * confidenceMultiplier(historicalConfidence));
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

/** A dossier claim as the story rules see it. */
export interface StoryEvidenceClaim {
  key: string;
  verdict: ClaimVerdict;
  confidence: ConfidenceLevel;
  /** Retrieved, non-duplicate sources citing the claim with a verified quote. */
  sourceIds: readonly string[];
}

/** A story's status is set by the weakest kind of claim it rests on. */
export function historicalStatusOf(verdicts: readonly ClaimVerdict[]): HistoricalStatus {
  if (verdicts.length === 0) return 'UNCERTAIN';
  if (verdicts.includes('MYTH')) return 'MYTH_INVESTIGATION';
  if (verdicts.includes('DISPUTED')) return 'CONTESTED';
  if (verdicts.includes('UNVERIFIED')) return 'UNCERTAIN';
  if (verdicts.includes('PROBABLE')) return 'PROBABLE';
  return 'ESTABLISHED';
}

/** Verdicts whose claims must never be told as plain fact. */
export const CAVEAT_VERDICTS: readonly ClaimVerdict[] = ['DISPUTED', 'UNVERIFIED', 'MYTH'];

const VERDICT_STRENGTH: Record<ClaimVerdict, number> = {
  ESTABLISHED: 10,
  PROBABLE: 7,
  // The evidence shows the popular story is wrong: solid ground for telling it as a myth.
  MYTH: 8,
  DISPUTED: 4,
  UNVERIFIED: 2,
};

const CONFIDENCE_FACTOR: Record<ConfidenceLevel, number> = { HIGH: 1, MEDIUM: 0.85, LOW: 0.65 };

/**
 * 0–10: how well the evidence carries a story. Mixes the average and the
 * weakest of its claims (a story is only as strong as what it rests on) and
 * discounts stories resting on one or two sources.
 */
export function historicalConfidenceOf(claims: readonly StoryEvidenceClaim[]): number {
  if (claims.length === 0) return 0;
  const strengths = claims.map((c) => VERDICT_STRENGTH[c.verdict] * CONFIDENCE_FACTOR[c.confidence]);
  const mean = strengths.reduce((a, b) => a + b, 0) / strengths.length;
  const weakest = Math.min(...strengths);
  const sources = new Set(claims.flatMap((c) => c.sourceIds)).size;
  const breadth = sources >= 3 ? 1 : sources === 2 ? 0.95 : sources === 1 ? 0.85 : 0.6;
  return Math.max(0, Math.min(10, Math.round((0.6 * mean + 0.4 * weakest) * breadth)));
}

// ---------------------------------------------------------------------------
// Pack and selection size
// ---------------------------------------------------------------------------

export const STORY_LIMITS = {
  /** Candidates in a mined pack: fewer than `fail` fails the mining gate, fewer than `min` warns. */
  candidates: { fail: 10, min: 15, max: 30 },
  /** Primary story units selected for one documentary. */
  selection: { min: 5, max: 10 },
} as const;

/** Pack and selection sizes (STORY_LIMITS for a film of 15 minutes or more; fewer for a shorter production). */
export interface StoryLimits {
  candidates: { fail: number; min: number; max: number };
  selection: { min: number; max: number };
}

/** The longest production STORY_LIMITS are made for (a 10–15 minute film): one this long or longer gets them in full. */
export const STORY_REFERENCE_MINUTES = 15;

/** What a shorter production's limits never go below. */
export const STORY_LIMIT_FLOORS: StoryLimits = { candidates: { fail: 4, min: 6, max: 10 }, selection: { min: 2, max: 3 } };

/**
 * The pack and selection sizes for a production of these minutes (its format's: a single film's total, one story of
 * an anthology): `base` in full for one of STORY_REFERENCE_MINUTES or longer (every History & Economics film, every
 * project in no channel), else scaled by its longest length over the reference — a 4–7 minute story is mined for 7–14
 * candidates and told from 2–5 units — never below STORY_LIMIT_FLOORS and never above `base`.
 */
export function storyLimitsFor(minutes: { max: number }, base: StoryLimits = STORY_LIMITS): StoryLimits {
  const factor = Math.min(1, minutes.max / STORY_REFERENCE_MINUTES);
  if (factor >= 1) return base;
  const scaled = (value: number, floor: number) => Math.min(value, Math.max(floor, Math.round(value * factor)));
  const f = STORY_LIMIT_FLOORS;
  return {
    candidates: { fail: scaled(base.candidates.fail, f.candidates.fail), min: scaled(base.candidates.min, f.candidates.min), max: scaled(base.candidates.max, f.candidates.max) },
    selection: { min: scaled(base.selection.min, f.selection.min), max: scaled(base.selection.max, f.selection.max) },
  };
}

/**
 * The selection limits a story pack was mined with: recorded in its stats (`limits`); a pack mined before they were
 * recorded, or a record that cannot be read, has STORY_LIMITS'.
 */
export function packSelectionLimits(stats: unknown): { min: number; max: number } {
  const selection = (stats as { limits?: { selection?: { min?: unknown; max?: unknown } } } | null)?.limits?.selection;
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1;
  return selection && ok(selection.min) && ok(selection.max) && selection.min <= selection.max ? { min: selection.min, max: selection.max } : STORY_LIMITS.selection;
}

/** Why a selection of `count` units cannot be architected, or null if it can (`limits`: the pack's, STORY_LIMITS' by default). */
export function selectionProblem(count: number, limits: { min: number; max: number } = STORY_LIMITS.selection): string | null {
  const { min, max } = limits;
  if (count < min) return `Select at least ${min} story units (${count} selected)`;
  if (count > max) return `Select at most ${max} story units (${count} selected)`;
  return null;
}

// ---------------------------------------------------------------------------
// A script turned down
// ---------------------------------------------------------------------------

/** Who decides at a gate without being a person: their reasons already reach the next version as its notes. */
const NOT_A_PERSON: readonly string[] = ['judge', 'autopilot', 'director'];

/** Whether a person decided at a gate: somebody did, and not the Judge, the Autopilot or the Director. */
export const decidedByPerson = (decidedBy: string | null | undefined): boolean =>
  !!decidedBy && !NOT_A_PERSON.includes(decidedBy);

/**
 * Why a person turned a script version down, from its approvals, the oldest first (null: no person did, or they gave no
 * reason). The next version's writer is told it and the revision box opens with it, so that nobody types it twice, or
 * pays for a new version that was never told what was wrong (KI-972).
 */
export function personRejection(
  approvals: readonly { gate: string; decision: string; notes: string | null; decidedBy: string | null }[],
): string | null {
  const rejections = approvals.filter((a) => a.gate === 'SCRIPT' && a.decision === 'REJECTED');
  const byPerson = rejections.filter((a) => decidedByPerson(a.decidedBy));
  return byPerson.flatMap((a) => a.notes?.trim() || []).at(-1) ?? null;
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

export interface RuntimeTarget {
  minSec: number;
  maxSec: number;
  /** The middle of the range: what the architect aims for. */
  targetSec: number;
  /**
   * The project's own maximum, where maxSec is a shorter aim (KI-972): what a length may fail against. Over maxSec is
   * then a warning only, so an aim never leaves a script nobody can approve. Absent: maxSec is the project's own.
   */
  limitSec?: number;
}

/** What a project's runtime is read from: its minutes and, for an episode's story, the shorter aim in its metadata. */
export interface RuntimeProject {
  targetMinutesMin: number;
  targetMinutesMax: number;
  /** A person set the minutes: theirs stand, whatever the episode aimed at. */
  targetMinutesExplicit?: boolean;
  metadata?: unknown;
}

/**
 * The longest a project aims to run, in whole minutes, where that is shorter than its own maximum (null: it is not).
 * An episode's Director writes it (metadata.aimMaxMinutes) on a story it commissions once other stories are written:
 * what is left of the episode for each story still to write (KI-972). It is kept beside the project's minutes, never
 * in their place: those stay the format's, which is what a script can fail against.
 */
export function aimMaxMinutes(p: RuntimeProject): number | null {
  const aim = (p.metadata as { aimMaxMinutes?: unknown } | null | undefined)?.aimMaxMinutes;
  if (p.targetMinutesExplicit || typeof aim !== 'number' || !Number.isInteger(aim)) return null;
  return aim > p.targetMinutesMin && aim < p.targetMinutesMax ? aim : null;
}

/** What a project's story and script are written to: its own minutes, or the shorter range its episode has room for. */
export function runtimeTarget(p: RuntimeProject): RuntimeTarget {
  const aim = aimMaxMinutes(p);
  const max = aim ?? p.targetMinutesMax;
  const targetSec = Math.round((p.targetMinutesMin + max) * 30);
  const target = { minSec: p.targetMinutesMin * 60, maxSec: max * 60, targetSec };
  return aim === null ? target : { ...target, limitSec: p.targetMinutesMax * 60 };
}

/** How far under the length asked for a cut aims, in seconds: a script that lands on it has no room for a pause. */
export const CUT_MARGIN_SEC = 10;

/**
 * What a script being cut to `askedSec` seconds or less is written to (a TIGHTEN, KI-972): that length as the maximum
 * and a little under it as the aim, instead of the project's usual middle, which would cut away minutes nobody asked
 * for. The project's own maximum stays what the length can fail against, as it is when the script is approved: a
 * length asked for over that maximum (a story well past it, cut a little) does not move it. One asked for past the
 * longest that can be approved is held to that one: written to more, the script, and every version made from it,
 * would pass its own check and then be refused at approval.
 */
export function cutTarget(target: RuntimeTarget, askedSec: number): RuntimeTarget {
  const maxSec = Math.min(askedSec, Math.floor(runtimeCeilingSec(target)));
  const minSec = Math.min(target.minSec, maxSec);
  return { minSec, maxSec, targetSec: Math.max(minSec, maxSec - CUT_MARGIN_SEC), limitSec: runtimeLimitSec(target) };
}

/**
 * The length a script version was cut to, from its record (`askedMaxSec` in its stats; null: it was not). A version
 * made from it is written to that length too: without this the next revision went back to the project's own range, and
 * the same story cannot be cut twice in one running order (KI-972).
 */
export function cutLengthOf(stats: unknown): number | null {
  const asked = (stats as { askedMaxSec?: unknown } | null | undefined)?.askedMaxSec;
  return typeof asked === 'number' && Number.isInteger(asked) && asked > 0 ? asked : null;
}

/** What a script version was written to: the length it was cut to, from its record, else what its project gives. */
export function versionTarget(p: RuntimeProject, stats: unknown): RuntimeTarget {
  const own = runtimeTarget(p);
  const asked = cutLengthOf(stats);
  return asked === null ? own : cutTarget(own, asked);
}

/** The maximum a length is failed against: the project's own, where it aims at less. */
export const runtimeLimitSec = (target: RuntimeTarget): number => target.limitSec ?? target.maxSec;

/** Outside the target range by up to this share of its bound (above: runtimeLimitSec): a warning; further: a failure. */
export const RUNTIME_TOLERANCE = 0.2;

/** A long video under this cannot carry mid-roll ads on YouTube: a hard floor for any project aiming at it or more. */
export const MONETISATION_MIN_SEC = 8 * 60;

/** The shortest a project's runtime may be before it is OFF: 8:00 for a project aiming at 8 minutes or more. */
export function runtimeFloorSec(target: RuntimeTarget): number {
  const tolerated = target.minSec * (1 - RUNTIME_TOLERANCE);
  return target.minSec >= MONETISATION_MIN_SEC ? Math.max(tolerated, MONETISATION_MIN_SEC) : tolerated;
}

/** The longest a project's runtime may be before it is OFF, and its script can no longer be approved. */
export const runtimeCeilingSec = (target: RuntimeTarget): number => runtimeLimitSec(target) * (1 + RUNTIME_TOLERANCE);

export function runtimeFit(estimatedSec: number, target: RuntimeTarget): 'WITHIN' | 'NEAR' | 'OFF' {
  if (estimatedSec >= target.minSec && estimatedSec <= target.maxSec) return 'WITHIN';
  if (estimatedSec >= runtimeFloorSec(target) && estimatedSec <= runtimeCeilingSec(target)) return 'NEAR';
  return 'OFF';
}

/** Seconds of narration per structural element (~150 spoken words a minute). */
export const DURATION_MODEL = { hookSec: 20, perEventSec: 30, revealSec: 15, perCaveatSec: 12, endingSec: 10 } as const;

/**
 * Narration time a sequence needs judging by its structure alone: an opening
 * hook, each key event, landing a reveal, explaining each disputed or
 * mythical point, and an ending beat. A sanity check on the architect's own
 * estimate, which knows the material better.
 */
export function structuralDurationSec(seq: { keyEvents: readonly unknown[]; caveats: readonly unknown[]; reveal: string }): number {
  const m = DURATION_MODEL;
  return m.hookSec + m.perEventSec * seq.keyEvents.length + (seq.reveal.trim() ? m.revealSec : 0) + m.perCaveatSec * seq.caveats.length + m.endingSec;
}

// ---------------------------------------------------------------------------
// Story Engine 2.0: story value, historical value, story appeal
// ---------------------------------------------------------------------------

/**
 * Weights of STORY VALUE (they sum to 1). Human stakes weigh most: a historical
 * event without people who stand to gain or lose something is not yet a story.
 * mythInvestigation only counts when the unit has uncertain or myth material;
 * otherwise the other weights are scaled up to fill its share.
 */
export const STORY_VALUE_WEIGHTS: Readonly<Record<StoryValueKey, number>> = {
  humanStakes: 0.16,
  conflict: 0.12,
  mystery: 0.12,
  characterPotential: 0.12,
  visualPotential: 0.12,
  escalation: 0.1,
  emotionalPotential: 0.1,
  revealPotential: 0.1,
  mythInvestigation: 0.06,
};

/** Weights of HISTORICAL VALUE (they sum to 1). evidenceQuality is the computed historical confidence. */
export const HISTORICAL_VALUE_WEIGHTS: Readonly<Record<HistoricalValueKey, number>> = {
  evidenceQuality: 0.4,
  significance: 0.25,
  relevance: 0.2,
  uniqueness: 0.15,
};

/** Story-value weights in force for a unit (mythInvestigation dropped and the rest rescaled when not applicable). */
export function storyValueWeights(mythApplicable: boolean): Record<StoryValueKey, number> {
  if (mythApplicable) return { ...STORY_VALUE_WEIGHTS };
  const scale = 1 / (1 - STORY_VALUE_WEIGHTS.mythInvestigation);
  const out = {} as Record<StoryValueKey, number>;
  for (const k of STORY_VALUE_KEYS) out[k] = k === 'mythInvestigation' ? 0 : STORY_VALUE_WEIGHTS[k] * scale;
  return out;
}

/** STORY VALUE, 0–10: how strong a story the unit is, whatever its evidence. */
export function storyValue(scores: Readonly<Record<StoryValueKey, number>>, mythApplicable: boolean): number {
  const w = storyValueWeights(mythApplicable);
  let sum = 0;
  for (const k of STORY_VALUE_KEYS) sum += w[k] * scores[k];
  return round2(sum);
}

/** HISTORICAL VALUE, 0–10: evidence quality, significance, relevance and uniqueness. */
export function historicalValue(scores: Readonly<Record<HistoricalValueKey, number>>): number {
  let sum = 0;
  for (const k of Object.keys(HISTORICAL_VALUE_WEIGHTS) as HistoricalValueKey[]) sum += HISTORICAL_VALUE_WEIGHTS[k] * scores[k];
  return round2(sum);
}

/** Story appeal multiplier at historical value 0; it rises linearly to 1 at historical value 10. */
export const APPEAL_HISTORY_FLOOR = 0.6;

/**
 * STORY APPEAL, 0–10 — the ranking score. Story value drives it; historical
 * value moderates it (×0.6 to ×1), so a smaller event with great narrative
 * potential can outrank an important event with none, while a sensational
 * but poorly evidenced story still does not beat a strong, well-evidenced one.
 */
export function storyAppeal(storyVal: number, historicalVal: number): number {
  const h = Math.min(10, Math.max(0, historicalVal));
  return round2(storyVal * (APPEAL_HISTORY_FLOOR + (1 - APPEAL_HISTORY_FLOOR) * (h / 10)));
}

/** The story dimensions that contributed most to a unit's story value: why the AI thinks it is compelling. */
export function strongestStoryDimensions(scores: Readonly<Record<StoryValueKey, number>>, mythApplicable: boolean, n = 3): { dimension: StoryValueKey; score: number; weight: number; contribution: number }[] {
  const w = storyValueWeights(mythApplicable);
  return STORY_VALUE_KEYS.filter((k) => w[k] > 0)
    .map((k) => ({ dimension: k, score: scores[k], weight: round2(w[k]), contribution: round2(w[k] * scores[k]) }))
    .sort((a, b) => b.contribution - a.contribution || b.score - a.score)
    .slice(0, n);
}

// ---------------------------------------------------------------------------
// Story Engine 2.0: presentation of claims by verdict
// ---------------------------------------------------------------------------

/** The presentation each verdict requires. Everything but ESTABLISHED needs an instruction in the architecture. */
export const PRESENTATION_FOR_VERDICT: Readonly<Record<ClaimVerdict, Presentation>> = {
  ESTABLISHED: 'STATE',
  PROBABLE: 'HEDGE',
  DISPUTED: 'PRESENT_AS_DISPUTED',
  UNVERIFIED: 'PRESENT_AS_UNCONFIRMED',
  MYTH: 'INVESTIGATE_AS_MYTH',
};

/** The wording instruction for a claim whose plan gives none, by the presentation its verdict requires. */
export const DEFAULT_PRESENTATION_INSTRUCTION: Readonly<Record<Presentation, string>> = {
  STATE: 'State it.',
  HEDGE: 'Word it as probable: "records suggest", "it appears", "probably".',
  PRESENT_AS_DISPUTED: 'Say that it is disputed and by whom, if known.',
  PRESENT_AS_UNCONFIRMED: 'Say that it cannot be confirmed.',
  INVESTIGATE_AS_MYTH: 'Tell it as the popular story, then test it against the record.',
};

/** Verdicts whose claims need a presentation instruction (Engine 2 adds PROBABLE to the caveat verdicts). */
export const PRESENTATION_VERDICTS: readonly ClaimVerdict[] = ['PROBABLE', 'DISPUTED', 'UNVERIFIED', 'MYTH'];

/** Hedges in the present tense, and the words that are a hedge in any tense. */
const PRESENT_HEDGES =
  /records? (?:suggests?|indicates?|imply|implies)|(?:contemporary |surviving )?accounts? (?:suggests?|indicates?|imply|implies|say)|evidence (?:suggests?|indicates?|points)|(?:most )?likely|probably|apparently|appears? to|seems? to|it (?:seems|appears)|reportedly|it is (?:thought|believed|likely)|according to|historians (?:think|believe|suggest)|suggests?|indicates?|may have|might have|perhaps/;

/**
 * KI-997: the same hedges in the past tense, in which most of these stories are told, and the plain ones a writer uses
 * ("by one account"). The phrase itself carries the condition: "suggested", "indicated", "implied" and "pointed to" are
 * a doubt only when a source does it ("the letters suggested"), never when a person does ("he suggested a bribe", "she
 * pointed to the tower"); "reported" is one only of a newspaper, or in "was reported to have".
 */
const PAST_HEDGES = [
  '(?:evidence|records?|papers?|documents?|letters?|accounts?|reports?|signs|clues|newspapers?|historians|everything|' +
    'it)(?: (?:all|both|also|strongly|only|clearly|later))? (?:suggested|indicated|implied|pointed to)',
  '(?:experts|witnesses) (?:suggested|indicated|implied) that',
  '(?:seemed|appeared) to(?! (?:the|a|an|him|her|them|me|us|you|his|their)\\b)',
  'it seemed(?! to (?:him|her|them|me|us|you)\\b)',
  'it appeared(?! (?:in|on|at|from|under|behind|before|again)\\b)(?!(?: \\w+){1,3} (?:later|ago|earlier)\\b)',
  'historians (?:thought|believed)',
  'maybe',
  'by (?:one|some|most|several) accounts?',
  'one account (?:says|said|has)',
  "it(?: is said(?! to\\b)|['‘’]s said)",
  '(?:is|are) said to',
  '(?:was|were) said to (?:be|have)',
  '(?:was|were) reported (?:that|to (?:be|have))',
  'newspapers? reported',
  'later recalled',
  'some say(?! in\\b)',
  'as far as anyone (?:knows|can tell)',
  // The usual word for what somebody is said to have done, and a doubt of a story in any tense.
  'allegedly',
];

/** Wording that reflects a PROBABLE claim's status ("records suggest", "contemporary accounts indicated", …). */
export const HEDGE_PATTERN = new RegExp(`\\b(?:${PRESENT_HEDGES.source}|${PAST_HEDGES.join('|')})\\b`, 'i');

/** The part of it that stood before KI-997: a script's rules ask more of the phrases added then (evidence.ts there). */
export const PRESENT_HEDGE_PATTERN = new RegExp(`\\b(?:${PRESENT_HEDGES.source})\\b`, 'i');

// ---------------------------------------------------------------------------
// Story Engine 2.0: reconstruction budget, fiction limits, duration
// ---------------------------------------------------------------------------

/**
 * Warn (never fail) when reconstruction and fiction together exceed 40% of
 * the beats, or fiction alone exceeds 25%. The editor decides.
 */
export const RECONSTRUCTION_BUDGET = { creative: 0.4, fiction: 0.25 } as const;

/** Fictional devices allowed before a warning: one viewer POV and up to two composites. */
export const FICTIONAL_CAST_LIMITS = { pov: 1, composites: 2 } as const;

/** Share of beats per information class. */
export function informationShares(bases: readonly InformationClass[]): Record<InformationClass, number> {
  const out: Record<InformationClass, number> = { DOCUMENTED: 0, RECONSTRUCTION: 0, UNCERTAIN: 0, FICTION: 0 };
  if (bases.length === 0) return out;
  for (const b of bases) out[b] += 1;
  for (const k of Object.keys(out) as InformationClass[]) out[k] = round2(out[k] / bases.length);
  return out;
}

/** NONE: no reconstruction or fiction; LOW: under 20% of beats; MEDIUM: up to 40%; HIGH: over 40%. */
export function reconstructionLevelOf(shares: Readonly<Record<InformationClass, number>>): ReconstructionLevel {
  const creative = shares.RECONSTRUCTION + shares.FICTION;
  if (creative === 0) return 'NONE';
  if (creative < 0.2) return 'LOW';
  if (creative <= RECONSTRUCTION_BUDGET.creative) return 'MEDIUM';
  return 'HIGH';
}

/** Seconds of narration per beat, by dramatic function (~150 spoken words a minute). */
export const BEAT_SECONDS: Readonly<Record<BeatFunction, number>> = {
  COLD_OPEN: 20,
  ORIENTATION: 15,
  STAKES: 15,
  CONFLICT: 20,
  ESCALATION: 20,
  TURN: 15,
  REVEAL: 20,
  CONSEQUENCE: 15,
  INVESTIGATION: 25,
  TRANSITION: 8,
};

/** Extra seconds for presenting a claim with a hedge, a dispute, an open question or a myth investigation. */
export const PRESENTATION_SECONDS = 8;

/** Narration time a v2 sequence needs judging by its beats: a sanity check on the architect's estimate. */
export function structuralDurationSecV2(seq: { beats: readonly { function: BeatFunction }[]; presentation: readonly unknown[] }): number {
  return seq.beats.reduce((sum, b) => sum + BEAT_SECONDS[b.function], 0) + PRESENTATION_SECONDS * seq.presentation.length;
}

// ---------------------------------------------------------------------------
// Content opportunities
// ---------------------------------------------------------------------------

/** Weights of SHORT-FORM POTENTIAL (they sum to 1): a short lives or dies by its hook and payoff. */
export const OPPORTUNITY_SCORE_WEIGHTS: Readonly<Record<OpportunityScoreKey, number>> = {
  hook: 0.25,
  payoff: 0.2,
  standalone: 0.2,
  visual: 0.15,
  emotion: 0.1,
  pace: 0.1,
};

/** SHORT-FORM POTENTIAL, 0–10: the score short opportunities are ranked by. */
export function shortPotential(scores: Readonly<Record<OpportunityScoreKey, number>>): number {
  let sum = 0;
  for (const k of OPPORTUNITY_SCORE_KEYS) sum += OPPORTUNITY_SCORE_WEIGHTS[k] * scores[k];
  return round2(sum);
}

export const CONTENT_LIMITS = {
  /** Short-form duration bounds (seconds). */
  short: { minSec: 15, maxSec: 180, defaultSec: 60 },
  /** A long-form opportunity is at least this long (seconds). */
  longFormMinSec: 300,
  /** At most this many opportunities per architecture (the strongest are kept). */
  maxOpportunities: 12,
  /** What a 10–15 minute documentary usually yields; a guide, never a quota. */
  typicalShorts: { min: 4, max: 8 },
} as const;
