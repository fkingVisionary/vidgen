import {
  COMMISSIONING_OUTCOMES,
  CommissionHardFailure,
  DURATION_MODEL,
  EPISODE_LOOPS,
  IDEA_BANDS,
  RightsScreen,
  Rubric,
  type CommissionBand,
  type CommissionOutput,
  type CommissioningOutcome,
  type CommissioningProfile,
  type FailureEvidence,
  type JudgeRisk,
  type JudgeScore,
  type MinuteRange,
} from '@docengine/core';
import { z } from 'zod';
import { weightedScore } from './verdict.ts';

/**
 * The commissioning core (docs/design/ANTHOLOGY_EPISODES.md §3.2, §3.5): a researched story candidate is scored by the
 * Judge at gate COMMISSION on its channel's commissioning criteria, and code decides. The model fills CommissionOutput
 * (a score per criterion, the profile's hard failures it sees, the rights and legal screen, whether more research
 * could resolve what holds the story back); it never gives a verdict. Here code computes the weighted mean, the band,
 * the floors and the outcome (pure); finalizeJudgement records the outcome as the judgement's verdict, the only place
 * REJECT is ever written.
 */

// ── Floors ───────────────────────────────────────────────────────────────────

/**
 * The integer floor each criterion must reach for a story to be strong, by criterion key (a key not listed gets the
 * default floor), and the fatal levels at or below which one score is a hard failure on its own ('floor:<key>'; a key
 * not listed has none). Floors keep a weighted mean from hiding one weak criterion: a 9.5 on curiosity cannot carry a
 * 6 on evidence.
 */
export const COMMISSION_FLOORS: {
  readonly default: number;
  readonly byKey: Readonly<Record<string, number>>;
  readonly fatal: Readonly<Record<string, number>>;
} = Object.freeze({
  default: 6,
  byKey: Object.freeze({ evidence: 8, runtime: 7 }),
  fatal: Object.freeze({ evidence: 5, runtime: 4 }),
});

/** A criterion's floor: its own (evidence 8, runtime 7), else the default (6). */
export function floorOf(key: string): number {
  return Object.hasOwn(COMMISSION_FLOORS.byKey, key) ? COMMISSION_FLOORS.byKey[key]! : COMMISSION_FLOORS.default;
}

/** The score at or below which a criterion is a hard failure on its own (evidence 5, runtime 4); null: it has none. */
export function fatalAt(key: string): number | null {
  return Object.hasOwn(COMMISSION_FLOORS.fatal, key) ? COMMISSION_FLOORS.fatal[key]! : null;
}

// ── The rubric ───────────────────────────────────────────────────────────────

export const COMMISSION_RUBRIC_VERSION = 'commission.1';

const COMMISSION_ARTIFACT = 'The researched story candidate under review: its dossier summary, key claims and quality report, the pitch, the probe counts, the channel catalogue and the runtime model.';

/** The pass score of a profile with no bands (strongAt and reviewAt unset: a person decides every commission). */
const UNBANDED_PASS_SCORE = 7;

/**
 * The COMMISSION rubric of a commissioning profile: one criterion per profile criterion (its key, label, guidance and
 * weight), its floor as the bar it must reach (passAt, an integer), and the review bar as the pass score. The version
 * names the guide version whose profile it is ("commission.1+guide.3"), as every rubric extended by a guide does.
 */
export function commissionRubric(profile: Pick<CommissioningProfile, 'criteria' | 'reviewAt'>, guideVersion: number | null): Rubric {
  return Rubric.parse({
    gate: 'COMMISSION',
    version: guideVersion === null ? COMMISSION_RUBRIC_VERSION : `${COMMISSION_RUBRIC_VERSION}+guide.${guideVersion}`,
    artifact: COMMISSION_ARTIFACT,
    passScore: profile.reviewAt ?? UNBANDED_PASS_SCORE,
    criteria: profile.criteria.map((c) => ({ id: c.key, label: c.label, question: c.guidance, weight: c.weight, passAt: floorOf(c.key) })),
  });
}

// ── The rights and legal screen (§3.5) ───────────────────────────────────────

/** The hard failure every rights failure is recorded as (the sixth of Say What?'s list, whatever a profile lists). */
export const RIGHTS_HARD_FAILURE = 'Rights or policy issues cannot be resolved';

/**
 * Whether a profile's hard failure is the rights failure. A profile lists its hard failures as plain text (no key or
 * flag: CommissioningProfile.hardFailures), so it is known by its words: a profile that words it otherwise has it read
 * as any other hard failure the Judge flags (still REJECTED, resolvable as the Judge says). The rights screen's own
 * failures never depend on this (rightsHardFailures): only a flag the Judge raises from the list with a clear screen.
 */
const sameFailure = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The screen's hard failures, one per failing field, each recorded as RIGHTS_HARD_FAILURE with what failed: a named
 * private living person central to the story, an identified minor, active litigation with named living parties, a
 * high defamation risk, footage or photos the channel cannot license (it is fully illustrated), a platform-policy
 * concern the Judge marked unresolvable. A recent tragedy and a real person's likeness never fail on their own
 * (rightsRisks); a question the Judge cannot decide (needsCounsel) escalates (decideCommission).
 */
export function rightsHardFailures(r: RightsScreen): CommissionHardFailure[] {
  const failing: string[] = [];
  if (r.livingPrivatePersons.length) failing.push(`Named private living persons are central to the story: ${r.livingPrivatePersons.join('; ')}`);
  if (r.minorsIdentified) failing.push('An identified minor is part of the story');
  if (r.activeLitigation) failing.push('There is active litigation with named living parties');
  if (r.defamationRisk === 'HIGH') failing.push('The defamation risk is high');
  if (r.needsThirdPartyMedia) failing.push('The story cannot be told without footage or photos the channel cannot license (it is fully illustrated)');
  for (const p of r.policyFlags) if (p.unresolvable) failing.push(`A platform-policy concern the telling cannot resolve: ${p.flag}`);
  return failing.map((evidence) => ({ failure: RIGHTS_HARD_FAILURE, evidence: evidence.slice(0, 2000) }));
}

/**
 * The risks the screen flags without failing the story: a legal question the Judge cannot decide (HIGH: a person
 * decides), deaths less than 10 years ago (a measured tone), a real person central to the story (never a generated
 * likeness), and a platform-policy concern the telling can resolve.
 */
export function rightsRisks(r: RightsScreen): JudgeRisk[] {
  const risks: JudgeRisk[] = [];
  if (r.needsCounsel) risks.push({ flag: 'SENSITIVE_TOPIC', severity: 'HIGH', detail: 'A rights or legal question the Judge cannot decide: the owner decides it' });
  if (r.recentTragedy) risks.push({ flag: 'SENSITIVE_TOPIC', severity: 'LOW', detail: 'Deaths less than 10 years ago: the story is told in a measured tone' });
  if (r.realPersonLikeness) risks.push({ flag: 'REAL_PERSON_LIKENESS', severity: 'LOW', detail: 'Real people are central to the story: never a generated likeness of a real person' });
  for (const p of r.policyFlags) if (!p.unresolvable) risks.push({ flag: 'SENSITIVE_TOPIC', severity: 'LOW', detail: `A platform-policy concern the telling must handle: ${p.flag}`.slice(0, 800) });
  return risks.slice(0, 10);
}

// ── The runtime model (a fact the Judge is shown) ────────────────────────────

/** What the dossier's key claims would take to tell, by code (§3.2): DURATION_MODEL against the story's minutes. */
export interface CommissionRuntime {
  keyClaims: number;
  /** A hook, each key claim as one event, a reveal and an ending (DURATION_MODEL). */
  estimatedSec: number;
  /** The story's length (the format's minutes per story); null when it is not known. */
  minutes: MinuteRange | null;
  /** Where the estimate falls against those minutes (null: no minutes). */
  fit: 'SHORT' | 'WITHIN' | 'LONG' | null;
}

export function commissionRuntime(keyClaims: number, minutes: MinuteRange | null): CommissionRuntime {
  const m = DURATION_MODEL;
  const estimatedSec = m.hookSec + m.perEventSec * keyClaims + m.revealSec + m.endingSec;
  const fit = minutes === null ? null : estimatedSec < minutes.min * 60 ? 'SHORT' : estimatedSec > minutes.max * 60 ? 'LONG' : 'WITHIN';
  return { keyClaims, estimatedSec, minutes, fit };
}

// ── The decision ─────────────────────────────────────────────────────────────

/** What code decides a commission with, besides the profile and the answer. */
export interface CommissionContext {
  /** More-research rounds the candidate has had (its COMMISSION send-backs). */
  moreResearchUsed: number;
  /** The digest's source labels (S1, S2, …) and the source each names (its URL, else its title): evidence keeps the source. */
  sources?: Readonly<Record<string, string>>;
}

/** Code's decision on a commission. */
export interface CommissionDecision {
  /** ACCEPTED, MORE_RESEARCH, RESERVE or REJECTED; null: not decided (a person decides: `reason` says why). */
  outcome: CommissioningOutcome | null;
  /** From the profile's strongAt and reviewAt and the floors; null when the profile has no bands or a criterion is unscored or scored more than once. */
  band: CommissionBand | null;
  /** The weighted mean (weightedScore: two decimals), as recorded. */
  score: number | null;
  /** The weighted mean unrounded (float noise removed), as the bands compare it. */
  mean: number | null;
  /** The model's scores for the profile's criteria, in the profile's order (a criterion scored more than once has none). */
  scores: JudgeScore[];
  /** Criteria under their floor, fatal or not. */
  belowFloor: { criterion: string; score: number; floor: number }[];
  /** Every hard failure that applies: the profile's flagged by the Judge, the rights screen's, the fatal floors. Any one rejects. */
  hardFailures: CommissionHardFailure[];
  /** A rights failure applies: the story never returns, whatever more research finds. */
  rightsFailure: boolean;
  /** Could more research resolve it: the Judge's answer, never with a rights failure. */
  resolvable: boolean;
  /** MORE_RESEARCH: the further round's brief. */
  brief: string | null;
  risks: JudgeRisk[];
  /** Why, in a sentence: the ledger's reason. */
  reason: string;
  /** What code set aside from the answer (a criterion scored more than once, a hard failure number the profile does not list, a score for a criterion it does not have). */
  notes: string[];
  /** The claims and sources the flagged hard failures rest on (each source as named, not by its digest label). */
  evidence: { claimKeys: string[]; sourceIds: string[] };
}

/** The weighted mean unrounded, noise removed (to 1e-9): rounding first would lift 8.495 to a bar of 8.5, and 0.2 + 0.2 + … must never put an 8.5 just under it. */
function bandMean(rubric: Pick<Rubric, 'criteria'>, scores: readonly JudgeScore[]): number | null {
  let sum = 0;
  let weight = 0;
  for (const c of rubric.criteria) {
    const s = scores.find((x) => x.criterion === c.id);
    if (!s || c.weight === 0) continue;
    sum += s.score * c.weight;
    weight += c.weight;
  }
  return weight === 0 ? null : Math.round((sum / weight) * 1e9) / 1e9;
}

/**
 * A commission's mean as code shows it (its reasons, the activity line): two decimals, unless that would read as a bar
 * it is under (7.4999, not 7.50; a rejected 7.45 is never "7.5"). The bands compare the mean itself.
 */
export function shownMean(mean: number, bars: readonly (number | null)[]): string {
  const misread = bars.some((bar) => bar !== null && mean < bar && Number(mean.toFixed(2)) >= bar);
  return misread ? (Math.floor(mean * 10_000) / 10_000).toFixed(4) : mean.toFixed(2);
}

const shown = (mean: number, bar: number | null) => shownMean(mean, [bar]);

function evidenceText(e: FailureEvidence, sources: readonly string[]): string {
  return [e.text, e.claimKeys.length ? `claims ${e.claimKeys.join(', ')}` : null, sources.length ? `sources ${sources.join(', ')}` : null].filter(Boolean).join(' · ').slice(0, 2000);
}

const MAX_BRIEF = 2000;

/**
 * A text in pieces of at most `max` characters, never cut inside a word: each piece ends at the last sentence's end
 * in the second half of what fits, else at the last word's end (a word longer than `max` alone is cut). The
 * whitespace between pieces is dropped, so the pieces joined with a space read as the text.
 */
export function textPieces(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const fits = rest.slice(0, max + 1);
    const sentence = [...fits.matchAll(/[.!?]['")\]]*(?=\s)/g)].map((m) => m.index + m[0].length).filter((i) => i >= max / 2).at(-1);
    const word = fits.search(/\s\S*$/);
    const cut = sentence ?? (word > 0 ? word : max);
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

/** A text cut to `max` characters at a sentence's or a word's end (textPieces' first piece). */
const clipText = (text: string, max: number) => textPieces(text, max)[0] ?? '';

/**
 * The commission as code decides it (§3.2), from the profile, the Judge's answer and the rounds used. In order:
 * - any hard failure (one the Judge flagged from the profile's list, the rights screen's, a fatal floor) rejects the
 *   story whatever it scores: REJECTED, resolvable only as the Judge says and never with a rights failure;
 * - a criterion scored more than once (none of its scores counts) or left unscored, a legal question the Judge cannot
 *   decide (needsCounsel), or a profile with no bands: not decided (a person decides);
 * - the band: STRONG from strongAt with every floor met, REVIEW from reviewAt, else REJECT (the unrounded mean);
 * - STRONG: ACCEPTED; REVIEW, resolvable, with a more-research round left (EPISODE_LOOPS.moreResearch): MORE_RESEARCH
 *   with the Judge's brief (else the weak criteria's reasons); REVIEW otherwise: RESERVE; REJECT: REJECTED.
 */
export function decideCommission(profile: CommissioningProfile, out: CommissionOutput, ctx: CommissionContext): CommissionDecision {
  const rubric = commissionRubric(profile, null);
  const notes: string[] = [];
  const keys = new Set(profile.criteria.map((c) => c.key));
  // A criterion scored more than once has no score code can use (taking either would let the answer's order decide):
  // it counts for nothing, and the commission is not decided unless a hard failure already rejects it.
  const given = profile.criteria.map((c) => ({ key: c.key, all: out.scores.filter((s) => s.criterion === c.key) }));
  const scores = given.flatMap((g) => (g.all.length === 1 ? g.all : []));
  const twice = given.filter((g) => g.all.length > 1);
  for (const g of twice) notes.push(`${g.key} was scored ${g.all.length} times (${g.all.map((s) => s.score).join(', ')}): none of its scores counts`);
  const unknown = [...new Set(out.scores.filter((s) => !keys.has(s.criterion)).map((s) => s.criterion))];
  if (unknown.length) notes.push(`scores for criteria the profile does not have were set aside: ${unknown.join(', ')}`);
  const missing = given.filter((g) => g.all.length === 0).map((g) => g.key);
  const score = weightedScore(rubric, scores);
  const mean = bandMean(rubric, scores);
  const scored = (key: string) => scores.find((s) => s.criterion === key);

  // The hard failures: the profile's (by number, each once), the rights screen's, the fatal floors.
  const sources = ctx.sources ?? {};
  const named = (ref: string) => (Object.hasOwn(sources, ref) ? sources[ref]! : ref);
  const claimKeys = new Set<string>();
  const sourceIds = new Set<string>();
  const flagged: CommissionHardFailure[] = [];
  const seen = new Set<number>();
  for (const h of out.hardFailures) {
    if (seen.has(h.index)) continue;
    seen.add(h.index);
    const failure = profile.hardFailures[h.index - 1];
    if (failure === undefined) {
      notes.push(`hard failure ${h.index} names none of the profile's ${profile.hardFailures.length}: set aside`);
      continue;
    }
    const refs = h.evidence.sourceIds.map(named);
    for (const k of h.evidence.claimKeys) claimKeys.add(k);
    for (const s of refs) sourceIds.add(s);
    flagged.push({ failure, evidence: evidenceText(h.evidence, refs) });
  }
  const rights = rightsHardFailures(out.rights);
  const fatal = profile.criteria.flatMap((c) => {
    const s = scored(c.key);
    const at = fatalAt(c.key);
    return s !== undefined && at !== null && s.score <= at ? [{ failure: `floor:${c.key}`, evidence: `${c.label} scored ${s.score} (fatal at ${at} or below): ${s.reason}`.slice(0, 2000) }] : [];
  });
  const hardFailures = [...flagged, ...rights, ...fatal];
  const rightsFailure = rights.length > 0 || flagged.some((h) => sameFailure(h.failure, RIGHTS_HARD_FAILURE));
  const resolvable = out.resolvable && !rightsFailure;

  const belowFloor = profile.criteria.flatMap((c) => {
    const s = scored(c.key);
    return s !== undefined && s.score < floorOf(c.key) ? [{ criterion: c.key, score: s.score, floor: floorOf(c.key) }] : [];
  });
  const { strongAt, reviewAt } = profile;
  const band: CommissionBand | null = strongAt === null || reviewAt === null || mean === null || missing.length || twice.length ? null : mean >= strongAt && !belowFloor.length ? 'STRONG' : mean >= reviewAt ? 'REVIEW' : 'REJECT';

  const base = { band, score, mean, scores, belowFloor, hardFailures, rightsFailure, resolvable, risks: rightsRisks(out.rights), notes, evidence: { claimKeys: [...claimKeys], sourceIds: [...sourceIds] } };
  const decide = (outcome: CommissioningOutcome | null, reason: string, brief: string | null = null): CommissionDecision => ({ ...base, outcome, brief, reason: reason.slice(0, 1000) });

  if (hardFailures.length) {
    const failures = [...new Set(hardFailures.map((h) => h.failure))];
    return decide('REJECTED', `Rejected: ${hardFailures.length === 1 ? 'a hard failure applies' : `${hardFailures.length} hard failures apply`}: ${failures.join('; ')}`);
  }
  if (twice.length) return decide(null, `Not decided: the Judge scored ${twice.map((g) => g.key).join(', ')} more than once`);
  if (missing.length) return decide(null, `Not decided: the Judge did not score ${missing.join(', ')}`);
  if (out.rights.needsCounsel) return decide(null, 'Not decided: a rights or legal question needs counsel, so the owner decides it');
  if (band === null || strongAt === null || reviewAt === null || mean === null) return decide(null, "Not decided: the channel's commissioning sets no bars (strongAt and reviewAt), so a person decides");

  const under = belowFloor.map((b) => `${b.criterion} ${b.score} (floor ${b.floor})`).join(', ');
  const reviewBand =
    mean >= strongAt
      ? `it scored ${shown(mean, null)}, but under the floor: ${under}, so it is in the review band`
      : `it scored ${shown(mean, strongAt)}, in the review band (${reviewAt} up to ${strongAt})${under ? `; under the floor: ${under}` : ''}`;
  if (band === 'STRONG') return decide('ACCEPTED', `Commissioned: it scored ${shown(mean, strongAt)} (strong from ${strongAt}) with every criterion at its floor`);
  if (band === 'REVIEW' && resolvable && ctx.moreResearchUsed < EPISODE_LOOPS.moreResearch) {
    return decide('MORE_RESEARCH', `More research: ${reviewBand}, and more research could resolve it (round ${ctx.moreResearchUsed + 1} of ${EPISODE_LOOPS.moreResearch})`, researchBrief(out, profile, scores, belowFloor, strongAt));
  }
  if (band === 'REVIEW') {
    return decide('RESERVE', `Reserve: ${reviewBand}, and ${resolvable ? `its more-research rounds are used (${ctx.moreResearchUsed} of ${EPISODE_LOOPS.moreResearch})` : 'more research could not resolve it'}`);
  }
  return decide('REJECTED', `Rejected: it scored ${shown(mean, reviewAt)}, under the review bar of ${reviewAt}`);
}

/** The further round's brief: the Judge's, else what holds the story back (the criteria under their floor, else under the strong bar) with the Judge's reasons. */
function researchBrief(out: CommissionOutput, profile: CommissioningProfile, scores: readonly JudgeScore[], belowFloor: readonly { criterion: string }[], strongAt: number): string {
  if (out.moreResearch.trim()) return clipText(out.moreResearch, MAX_BRIEF);
  const weak = belowFloor.length ? new Set(belowFloor.map((b) => b.criterion)) : new Set(scores.filter((s) => s.score < strongAt).map((s) => s.criterion));
  const lines = profile.criteria.flatMap((c) => {
    const s = scores.find((x) => x.criterion === c.key);
    return s && weak.has(c.key) ? [`${c.label} (${s.score}/10): ${s.reason}`] : [];
  });
  return clipText(`Research what holds the story back: ${lines.join(' ')}`, MAX_BRIEF);
}

// ── The record (what the Director derives the ledger from) ───────────────────

/** The commissioning facts a COMMISSION artifact carries (loadGateArtifact): what code decides with, besides the answer. */
export interface CommissionFacts {
  /** The profile that applies: the episode's snapshot (settings.commissioning), else the channel's; null when none can be read. */
  profile: CommissioningProfile | null;
  /** Why the commission cannot be judged (no profile can be read): an ESCALATE before any model call. */
  problem: string | null;
  /** The guide version whose profile applies (the ledger's guideVersion). */
  guideVersion: number | null;
  /** More-research rounds the candidate has had since its research was last approved: its COMMISSION send-backs that ran (the Autopilot's events, or the earlier dossier versions a judgement that acted sent back). */
  moreResearchUsed: number;
  /** The digest's source labels and the source each names. */
  sources: Record<string, string>;
  runtime: CommissionRuntime | null;
  /** A re-run on an existing dossier (§3.7): no further research round can follow (moreResearchUsed is held at its limit). */
  rerun: boolean;
  /** The research run that made the dossier judged. */
  jobId: string | null;
  candidate: { id: string; key: string; storyKey: string } | null;
}

const CommissionRuntimeRecord = z.object({
  keyClaims: z.number().int().min(0),
  estimatedSec: z.number().min(0),
  minutes: z.object({ min: z.number(), max: z.number() }).nullable(),
  fit: z.enum(['SHORT', 'WITHIN', 'LONG']).nullable(),
});

/**
 * What a COMMISSION judgement decided, as its JUDGEMENT_RECORDED event records it (data.commission), in the
 * judgement's own transaction: the Director derives the candidate and the ledger row (DECISION_KEYS.commission) from
 * it. The judgement's verdict is the outcome's (ACCEPTED: PASS, MORE_RESEARCH: SEND_BACK, RESERVE and REJECTED:
 * REJECT, not decided: ESCALATE).
 */
export const CommissionRecord = z.looseObject({
  outcome: z.enum(COMMISSIONING_OUTCOMES).nullable(),
  band: z.enum(IDEA_BANDS).nullable(),
  score: z.number().nullable(),
  mean: z.number().nullable(),
  /** { [criterionKey]: 0–10 } as the Judge scored them (the ledger's scores). */
  scores: z.record(z.string(), z.number()),
  hardFailures: z.array(CommissionHardFailure),
  resolvable: z.boolean(),
  /** MORE_RESEARCH: the further round's brief (the Autopilot appends it to the project's editorial brief). */
  brief: z.string().nullable(),
  reason: z.string(),
  /** What code set aside from the answer (the ledger's evidence.notes). */
  notes: z.array(z.string()),
  rights: RightsScreen,
  evidence: z.object({ claimKeys: z.array(z.string()), sourceIds: z.array(z.string()) }),
  runtime: CommissionRuntimeRecord.nullable(),
  moreResearchUsed: z.number().int().min(0),
  /** A re-run on an existing dossier (§3.7): never MORE_RESEARCH; anything but ACCEPTED leaves the story in reserve. */
  rerun: z.boolean(),
  /**
   * An advisory judgement's (a level where the Autopilot does not act on it): advice for a person, never acted on. The
   * Director derives no candidate status or ledger row from it, and a further round never counts it.
   */
  advisory: z.boolean(),
  guideVersion: z.number().int().nullable(),
  /** The research run judged (the ledger's jobId). */
  jobId: z.string().nullable(),
  candidateId: z.string().nullable(),
  storyKey: z.string().nullable(),
});
export type CommissionRecord = z.infer<typeof CommissionRecord>;

/** The record of a decided commission (`advisory`: the judgement's, never acted on). */
export function commissionRecord(d: CommissionDecision, out: Pick<CommissionOutput, 'rights'>, facts: CommissionFacts, advisory: boolean): CommissionRecord {
  return {
    outcome: d.outcome,
    band: d.band,
    score: d.score,
    mean: d.mean,
    scores: Object.fromEntries(d.scores.map((s) => [s.criterion, s.score])),
    hardFailures: d.hardFailures,
    resolvable: d.resolvable,
    brief: d.brief,
    reason: d.reason,
    notes: d.notes,
    rights: out.rights,
    evidence: d.evidence,
    runtime: facts.runtime,
    moreResearchUsed: facts.moreResearchUsed,
    rerun: facts.rerun,
    advisory,
    guideVersion: facts.guideVersion,
    jobId: facts.jobId,
    candidateId: facts.candidate?.id ?? null,
    storyKey: facts.candidate?.storyKey ?? null,
  };
}

/** A COMMISSION judgement's record from its JUDGEMENT_RECORDED event's data (null: none, or not readable). */
export function commissionRecordOf(eventData: unknown): CommissionRecord | null {
  const r = CommissionRecord.safeParse((eventData as { commission?: unknown } | null)?.commission);
  return r.success ? r.data : null;
}
