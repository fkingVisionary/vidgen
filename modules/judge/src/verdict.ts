import type { JudgeFix, JudgeOutput, JudgeRisk, JudgeScore, JudgeVerdict, Rubric, StoryboardQaFinding, VoiceQaFinding, JudgeGate, NarrationApproval } from '@docengine/core';

/**
 * The pure side of a judgement: the deterministic pre-checks run before any
 * model call (blocking QA findings send the work back, or escalate what no
 * revision can fix), and the rules that turn the model's answer into the
 * verdict that is recorded (a PASS below the rubric's bar is a SEND_BACK; a
 * SEND_BACK needs a fix; a high risk or a missing score escalates).
 */

/** What the pre-checks read of a gate's artifact (each gate fills its own fields). */
export interface GateFacts {
  gate: JudgeGate;
  /** The stage's own quality gate (dossier, pack, architecture, script). */
  qualityPassed?: boolean | null;
  /** The failing checks of that quality gate (`id`: the check's, when its report names one). */
  failedChecks?: { id?: string; label: string; detail: string }[];
  /** STORY_SELECTION: selected units (not rejected), and the selection rule's problem with that count. */
  selectionProblem?: string | null;
  /** SCRIPT: sections a person rejected. */
  rejectedSections?: number[];
  /**
   * SCRIPT: the fact checker's open critical issues as the version stands now, one kind each:
   * OPEN_CRITICAL_FACT_ISSUE (its words are still spoken, or it is on no block) or FACT_RECHECK_REQUIRED (the
   * narration changed since and waits for a fact check). Absent when the version's record cannot be read.
   */
  factFindings?: string[];
  /** VOICE: the run's live QA. */
  voiceFindings?: VoiceQaFinding[];
  /** STORYBOARD: the version's live QA, how far its narration is approved, and each shot's beat. */
  storyboardFindings?: StoryboardQaFinding[];
  narrationApproval?: NarrationApproval;
  beatOfShot?: Record<string, string>;
  /** STORYBOARD: shots a person rejected. */
  rejectedShots?: string[];
  /** ANIMATION: what the render's report measured. */
  render?: RenderFacts;
}

/** The measured facts of a finished render the ANIMATION pre-checks read. */
export interface RenderFacts {
  /** Automatic checks that failed (by name: probe, music-levels, sets, cast-qa, look, motion, …). */
  failedChecks: { name: string; detail: string }[];
  /** Characters and poses the render could not have (their scenes went without them). */
  missingCast: string[];
  /** Stage scenes of 2 s or more with nobody on stage (scene id → its shot key). */
  emptyScenes: { id: string; shotKey: string | null }[];
  /** Scenes the look judge scored under its bar, after the render's own re-staging. */
  lookFailing: { id: string; shotKey: string | null; score: number; issues: string[] }[];
  lookThreshold: number;
}

export interface PrecheckResult {
  verdict: Exclude<JudgeVerdict, 'PASS'>;
  summary: string;
  fixes: JudgeFix[];
  risks: JudgeRisk[];
}

/** Voice findings a new take of the chunk can fix. */
const REGENERABLE = new Set<VoiceQaFinding['kind']>(['MISSING_AUDIO', 'MISSING_ALIGNMENT', 'ALIGNMENT_INCOMPLETE', 'GENERATION_FAILED', 'STORAGE_FAILED', 'TAKE_REJECTED', 'STALE_TEXT', 'DURATION_ANOMALY', 'EXCESSIVE_SILENCE', 'SPOKEN_FORM_CHECK', 'PERFORMANCE_CHECK']);
/** Voice findings that are the autopilot's own business (it approves the takes that pass QA) or no fault (MOCK audio). */
const NOT_A_FAULT = new Set<VoiceQaFinding['kind']>(['TAKE_UNREVIEWED', 'MOCK_AUDIO']);

const fix = (instruction: string, target: string | null = null): JudgeFix => ({ instruction: instruction.slice(0, 1500), target });
const list = (xs: readonly string[], n = 4) => `${xs.slice(0, n).join('; ')}${xs.length > n ? '; …' : ''}`;

/** The deterministic verdict, when the artifact's own checks decide it (null: the Judge's model is asked). */
export function precheck(f: GateFacts): PrecheckResult | null {
  switch (f.gate) {
    case 'VOICE': {
      const blocking = (f.voiceFindings ?? []).filter((x) => x.severity === 'BLOCKING' && !NOT_A_FAULT.has(x.kind));
      if (!blocking.length) return null;
      const fixable = blocking.filter((x) => REGENERABLE.has(x.kind) && x.ref?.startsWith('#'));
      const other = blocking.filter((x) => !fixable.includes(x));
      if (other.length) {
        return { verdict: 'ESCALATE', summary: `The narration has ${other.length} blocking finding(s) a new take cannot fix: ${list(other.map((x) => `${x.ref ? `${x.ref} ` : ''}${x.detail}`))}`, fixes: [], risks: [] };
      }
      const chunks = [...new Set(fixable.map((x) => x.ref!))];
      return { verdict: 'SEND_BACK', summary: `${chunks.length} chunk(s) fail voice QA: new takes of ${chunks.join(', ')}`, fixes: chunks.map((ref) => fix(`Regenerate chunk ${ref}: ${fixable.filter((x) => x.ref === ref).map((x) => x.detail).join('; ')}`, ref)), risks: [] };
    }
    case 'STORYBOARD': {
      if (f.narrationApproval && f.narrationApproval !== 'GATE_APPROVED') {
        return { verdict: 'ESCALATE', summary: 'The storyboard is not timed on the narration the VOICE gate approved: plan it on the approved narration', fixes: [], risks: [] };
      }
      const blocking = (f.storyboardFindings ?? []).filter((x) => x.severity === 'BLOCKING');
      const stale = blocking.filter((x) => x.kind.startsWith('STALE') || x.kind === 'SCOPE_PARTIAL');
      if (stale.length) return { verdict: 'ESCALATE', summary: `The storyboard cannot pass as it stands: ${list(stale.map((x) => x.detail))}`, fixes: [], risks: [] };
      const beat = (ref: string | null) => (ref ? (f.beatOfShot?.[ref] ?? (/^VB\d+$/.test(ref) ? ref : null)) : null);
      const rejected = (f.rejectedShots ?? []).map((s) => fix(`Re-plan shot ${s}: a person rejected it`, beat(s)));
      if (!blocking.length && !rejected.length) return null;
      return {
        verdict: 'SEND_BACK',
        summary: `${blocking.length} blocking QA finding(s)${rejected.length ? ` and ${rejected.length} rejected shot(s)` : ''}: ${list(blocking.map((x) => `${x.ref ? `${x.ref} ` : ''}${x.kind}: ${x.detail}`))}`,
        fixes: [...blocking.map((x) => fix(`${x.ref ? `${x.ref}: ` : ''}${x.detail}`, beat(x.ref))), ...rejected].slice(0, 12),
        risks: [],
      };
    }
    case 'ANIMATION':
      return renderPrecheck(f.render);
    default: {
      const fixes: JudgeFix[] = [];
      if (f.selectionProblem) fixes.push(fix(`${f.selectionProblem}: mine again and propose a selection within the limits`));
      for (const s of f.rejectedSections ?? []) fixes.push(fix(`Rewrite section ${s}: a person rejected it`, String(s)));
      if (f.qualityPassed === false) for (const c of f.failedChecks ?? []) fixes.push(fix(`${c.label}: ${c.detail}`));
      if (f.qualityPassed === false && !(f.failedChecks ?? []).length) fixes.push(fix('The quality gate failed: fix its blocking findings'));
      if (!fixes.length) return null;
      return { verdict: 'SEND_BACK', summary: `Blocking findings before any judgement: ${list(fixes.map((x) => x.instruction), 3)}`, fixes: fixes.slice(0, 12), risks: [] };
    }
  }
}

/**
 * A finished render is never passed on as ready with a measured fault: a broken
 * file escalates (no new render fixes a fault code did not see coming); missing
 * cast, empty scenes, scenes under the look bar, bare sets or broken levels send
 * it back for a render again, the fixes given to the choreographer per shot
 * ("*": every scene).
 */
export function renderPrecheck(r: RenderFacts | undefined): PrecheckResult | null {
  if (!r) return { verdict: 'ESCALATE', summary: 'The render has no report to judge: look at it yourself', fixes: [], risks: [] };
  const failed = (name: string) => r.failedChecks.find((c) => c.name === name);
  const probe = failed('probe');
  if (probe) return { verdict: 'ESCALATE', summary: `The video file fails its probe: ${probe.detail}`, fixes: [], risks: [] };
  const fixes: JudgeFix[] = [];
  if (r.missingCast.length) fixes.push(fix(`Characters missing from the render (drawn again on the next one): ${list(r.missingCast, 8)}; stage every scene with the cast it has`, '*'));
  for (const s of r.emptyScenes) fixes.push(fix(`Nobody is on stage in ${s.id}: stage a character acting on the narration (the guide if the record shows nobody)`, s.shotKey ?? '*'));
  for (const s of r.lookFailing) fixes.push(fix(`${s.id} scored ${s.score}/10 (bar ${r.lookThreshold}): ${list(s.issues, 3)}`, s.shotKey ?? '*'));
  const sets = failed('sets');
  if (sets) fixes.push(fix(sets.detail, '*'));
  const levels = failed('music-levels');
  if (levels) fixes.push(fix(`The mix breaks the level rule: ${levels.detail}`, '*'));
  if (!fixes.length) return null;
  const parts = [
    r.missingCast.length ? `${r.missingCast.length} cast item(s) missing` : null,
    r.emptyScenes.length ? `${r.emptyScenes.length} scene(s) with nobody on stage` : null,
    r.lookFailing.length ? `${r.lookFailing.length} scene(s) under the look bar` : null,
    sets ? 'scenes without a set' : null,
    levels ? 'the music level rule broken' : null,
  ].filter(Boolean);
  return { verdict: 'SEND_BACK', summary: `The render is not ready for you: ${parts.join(', ')}`, fixes: fixes.slice(0, 20), risks: [] };
}

export interface FinalVerdict {
  verdict: JudgeVerdict;
  summary: string;
  /** Weighted mean of the scores the rubric knows, 0–10, two decimals. */
  score: number | null;
  scores: JudgeScore[];
  fixes: JudgeFix[];
  risks: JudgeRisk[];
  /** Why code changed the model's verdict (empty when it did not). */
  overrides: string[];
}

/** The weighted mean of scores by criterion (null when none is scored). */
export function weightedScore(rubric: Pick<Rubric, 'criteria'>, scores: readonly JudgeScore[]): number | null {
  let sum = 0;
  let weight = 0;
  for (const c of rubric.criteria) {
    const s = scores.find((x) => x.criterion === c.id);
    if (!s || c.weight === 0) continue;
    sum += s.score * c.weight;
    weight += c.weight;
  }
  return weight === 0 ? null : Math.round((sum / weight) * 100) / 100;
}

/**
 * The recorded verdict from the model's answer: scores kept for the
 * rubric's criteria only; a criterion left unscored, or a HIGH risk,
 * escalates; a PASS below the pass score or below any criterion's bar is a
 * SEND_BACK with the failing criteria as fixes; a SEND_BACK without a fix
 * escalates (nothing to revise with); its fixes are the criteria below their
 * bar, else those below the pass score.
 */
export function finalizeJudgement(rubric: Rubric, out: JudgeOutput): FinalVerdict {
  const scores = rubric.criteria.flatMap((c) => out.scores.filter((s) => s.criterion === c.id).slice(0, 1));
  const score = weightedScore(rubric, scores);
  const overrides: string[] = [];
  let verdict = out.verdict;
  let fixes = out.fixes;
  const missing = rubric.criteria.filter((c) => !scores.some((s) => s.criterion === c.id)).map((c) => c.id);
  const failing = rubric.criteria.filter((c) => {
    const s = scores.find((x) => x.criterion === c.id);
    return s !== undefined && s.score < c.passAt;
  });
  const high = out.risks.filter((r) => r.severity === 'HIGH');
  if (verdict !== 'ESCALATE' && missing.length) {
    verdict = 'ESCALATE';
    overrides.push(`not scored: ${missing.join(', ')}`);
  }
  if (verdict !== 'ESCALATE' && high.length) {
    verdict = 'ESCALATE';
    overrides.push(`high risk: ${high.map((r) => r.flag).join(', ')}`);
  }
  if (verdict === 'PASS' && (failing.length || (score !== null && score < rubric.passScore))) {
    verdict = 'SEND_BACK';
    overrides.push(failing.length ? `below the bar: ${failing.map((c) => c.id).join(', ')}` : `score ${score} below ${rubric.passScore}`);
  }
  if (verdict === 'SEND_BACK' && !fixes.length) {
    // The criteria below their bar, else those below the pass score: what holds the work back.
    const weak = failing.length ? failing : rubric.criteria.filter((c) => (scores.find((x) => x.criterion === c.id)?.score ?? 10) < rubric.passScore);
    fixes = weak.map((c) => fix(`${c.label}: ${scores.find((s) => s.criterion === c.id)!.reason}`));
    if (!fixes.length) {
      verdict = 'ESCALATE';
      overrides.push('sent back without a fix');
    }
  }
  const summary = overrides.length ? `${out.summary} [${overrides.join('; ')}]`.slice(0, 1000) : out.summary;
  return { verdict, summary, score, scores, fixes, risks: out.risks, overrides };
}
