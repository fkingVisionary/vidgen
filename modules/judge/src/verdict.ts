import { clearOfCornerX } from '@docengine/animation';
import { ANIMATION_STAGING_CHECKS, AnimationPresenterReport, LOOK_BROKEN_MAX, NARRATOR_MOUTH, RENDER_LIMITS, RenderCaptionWord, RenderNarrator, decodeMouthLevels, narratorMouthOffFrames, narratorZone, type NarratorBleed, type NarratorSpan } from '@docengine/core';
import type { AnimationStagingCheck, CommissionOutput, CommissioningOutcome, JudgeFix, JudgeOutput, JudgeRisk, JudgeScore, JudgeVerdict, ModelVerdict, RiskFlag, Rubric, StoryboardQaFinding, VoiceQaFinding, JudgeGate, NarrationApproval } from '@docengine/core';
import { FRAME_CHECKS, type FrameCheckKind, type FrameFinding } from '@docengine/script';
import { decideCommission, textPieces, type CommissionDecision, type CommissionFacts } from './commissioning.ts';

export type { FrameFinding };

/**
 * The pure side of a judgement: the deterministic pre-checks run before any
 * model call (blocking QA findings send the work back, or escalate what no
 * revision can fix; a finished render's measured faults always go to the
 * owner, as it is never sent back for a new render), and the rules that turn
 * the model's answer into the verdict that is recorded (a PASS below the
 * rubric's bar is a SEND_BACK; a SEND_BACK needs a fix; a high risk or a
 * missing score escalates).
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
  /**
   * SCRIPT of an episode's frame (kind EPISODE_FRAME): the frame script's own checks (framePrechecks), absent for any
   * other project. Null: they could not run, and the frame is never judged without them (it escalates).
   */
  frameFindings?: FrameFinding[] | null;
  /**
   * SCRIPT of an episode's frame: it was written with the episode's one ask to subscribe (its saved meta's
   * subscribeAsk, SW-055), so its rubric expects that line. Absent: no ask.
   */
  subscribeAsk?: boolean;
  /** COMMISSION: what code decides the commission with (the profile, the rounds used, the sources), or why it cannot. */
  commission?: CommissionFacts;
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
  /**
   * Scenes asked of the look judge that got no score in any round (KI-908: its call would have passed the render's
   * ceiling, failed, or came back without them); absent or empty: none. Nobody has checked their pictures.
   */
  lookUnjudged?: { id: string; shotKey: string | null }[];
  /**
   * The narrator on screen (SW-024), when the render carries one (its stored spec's `narrator`: narratorFactsOf);
   * absent: no narrator, and the 'presenter' pre-check never runs.
   */
  narrator?: NarratorFacts;
  /**
   * The shots that still break one of the channel's staging rules after the render's own re-staging (its report's
   * staging, KI-353); absent: none named (a failed staging check without them is read from its detail).
   */
  staging?: StagingFact[];
  /**
   * The flash and blank frames the scan of the finished file found (FILECHECK-1, KI-897), where their counted check
   * failed; absent: none named (a failed 'flash' or 'blank' check without them is read from its detail). The render
   * made them, never the storyboard.
   */
  fileFaults?: FileFault[];
}

/** One flash or run of blank frames in the finished file (shotKey null: no shot named; frames 0: not counted). */
export interface FileFault {
  kind: 'flash' | 'blank';
  shotKey: string | null;
  frames: number;
  detail: string;
}

/** One shot that still breaks one staging rule (shotKey null: read from a check's detail, no shot named). */
export interface StagingFact {
  check: AnimationStagingCheck;
  shotKey: string | null;
  reason: string;
}

/** One beat of the narrator's track as the Judge reads it: from when (ms on the video), his face and pose, and the scene it starts in. */
export interface NarratorReactionFact {
  fromMs: number;
  expression: string;
  pose: string;
  sceneId: string | null;
}

/** What the pre-checks and the Judge read of the narrator on screen in a render that carries one (narratorFactsOf). */
export interface NarratorFacts {
  /** What the render's report measured of him (report.presenter); null: the report has none, or it cannot be read. */
  measured: AnimationPresenterReport | null;
  /**
   * The spec's narrator as drawn: his height (and his scale and bleed where the spec has them, SW-031), his windows on
   * the video's timeline and his reactions; null: it cannot be read.
   */
  drawn: { height: number; scale?: number; bleed?: NarratorBleed; windows: NarratorSpan[]; reactions: NarratorReactionFact[] } | null;
  /**
   * Frames he is on screen with his mouth half or wide open while no narration word is heard within
   * NARRATOR_MOUTH.slackMs (core's narratorMouthOffFrames): the report's presenter.mouthOffFrames, which the animation
   * job measures against the narration's word timings; else measured here against the spec's caption words. Null: not
   * measured (the report has no count, and the spec no word timings: an episode's story has no burned-in captions).
   */
  mouthOffFrames: number | null;
  /** The video's frames per second. */
  fps: number;
}

/**
 * The narrator facts of a render's report and stored spec (pure). The flag is the spec's `narrator`: what the renderer
 * drew (null: the render carries none, whatever its report says, and is judged as before). His measurements are the
 * report's `presenter`. His mouth is the report's presenter.mouthOffFrames when it is a count; when it is null or
 * absent, it is measured here against the spec's caption words if the spec has them (narratorMouthOffFrames), else
 * not measured.
 */
export function narratorFactsOf(report: unknown, spec: unknown): NarratorFacts | null {
  const s = (spec ?? {}) as { narrator?: unknown; fps?: unknown; scenes?: unknown; captions?: { words?: unknown } | null };
  if (s.narrator === undefined || s.narrator === null) return null;
  const fps = typeof s.fps === 'number' && s.fps > 0 ? s.fps : RENDER_LIMITS.fps;
  const measured = AnimationPresenterReport.safeParse((report as { presenter?: unknown } | null)?.presenter);
  const n = RenderNarrator.safeParse(s.narrator);
  const words = RenderCaptionWord.array().safeParse(s.captions?.words);
  // The scene a beat starts in: the last one started by then (scenes are in time order; a cross-fade's later scene wins).
  const scenes = (Array.isArray(s.scenes) ? (s.scenes as { id?: unknown; startMs?: unknown }[]) : []).filter((x): x is { id: string; startMs: number } => typeof x?.id === 'string' && typeof x.startMs === 'number');
  const sceneAt = (ms: number) => scenes.filter((x) => x.startMs <= ms).at(-1)?.id ?? null;
  const drawn = n.success
    ? {
        height: n.data.height,
        ...(n.data.scale !== undefined ? { scale: n.data.scale } : {}),
        ...(n.data.bleed ? { bleed: n.data.bleed } : {}),
        windows: n.data.windows.map((w) => ({ fromMs: w.fromMs, toMs: w.toMs })),
        reactions: n.data.track.map((b) => ({ fromMs: b.fromMs, expression: b.expression, pose: b.pose, sceneId: sceneAt(b.fromMs) })),
      }
    : null;
  const reported = measured.success ? measured.data.mouthOffFrames : undefined;
  const mouthOffFrames =
    typeof reported === 'number' ? reported : n.success && words.success && words.data.length ? narratorMouthOffFrames(decodeMouthLevels(n.data.mouth.levels), n.data.windows, words.data, fps) : null;
  return { measured: measured.success ? measured.data : null, drawn, mouthOffFrames, fps };
}

export interface PrecheckResult {
  /** Never REJECT: only code's decision at COMMISSION writes it (finalizeJudgement), never a pre-check. */
  verdict: Exclude<ModelVerdict, 'PASS'>;
  summary: string;
  fixes: JudgeFix[];
  risks: JudgeRisk[];
}

/** Voice findings a new take of the chunk can fix. */
const REGENERABLE = new Set<VoiceQaFinding['kind']>(['MISSING_AUDIO', 'MISSING_ALIGNMENT', 'ALIGNMENT_INCOMPLETE', 'GENERATION_FAILED', 'STORAGE_FAILED', 'TAKE_REJECTED', 'STALE_TEXT', 'DURATION_ANOMALY', 'EXCESSIVE_SILENCE', 'PRONUNCIATION_CHANGED', 'SPOKEN_FORM_CHECK', 'PERFORMANCE_CHECK']);
/** Voice findings that are the autopilot's own business (it approves the takes that pass QA) or no fault (MOCK audio). */
const NOT_A_FAULT = new Set<VoiceQaFinding['kind']>(['TAKE_UNREVIEWED', 'MOCK_AUDIO']);

/** A fix instruction's bound, in characters (JudgeFix). */
const MAX_FIX = 1500;
const fix = (instruction: string, target: string | null = null): JudgeFix => ({ instruction: instruction.slice(0, MAX_FIX), target });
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
    case 'COMMISSION':
      // No content pre-checks (a dossier that fails research's quality gate never reaches review); only a commission
      // code cannot decide is not sent to the model: without the channel's commissioning there is nothing to decide on.
      if (!f.commission) return { verdict: 'ESCALATE', summary: 'The commission has no commissioning facts to decide on: look at it yourself', fixes: [], risks: [] };
      if (f.commission.problem !== null || f.commission.profile === null) {
        return { verdict: 'ESCALATE', summary: `The commission cannot be decided: ${f.commission.problem ?? "the channel's commissioning cannot be read"}`.slice(0, 1800), fixes: [], risks: [] };
      }
      return null;
    case 'SCRIPT':
      return f.frameFindings === undefined ? findingsPrecheck(f) : framePrecheck(f.frameFindings, f);
    default:
      return findingsPrecheck(f);
  }
}

/** The stage's own blocking findings (a selection outside the limits, rejected sections, a failed quality gate): what every other gate is sent back for before any judgement. */
function findingsPrecheck(f: GateFacts, first: readonly JudgeFix[] = []): PrecheckResult | null {
  const fixes: JudgeFix[] = [...first];
  if (f.selectionProblem) fixes.push(fix(`${f.selectionProblem}: mine again and propose a selection within the limits`));
  for (const s of f.rejectedSections ?? []) fixes.push(fix(`Rewrite section ${s}: a person rejected it`, String(s)));
  if (f.qualityPassed === false) for (const c of f.failedChecks ?? []) fixes.push(fix(`${c.label}: ${c.detail}`));
  if (f.qualityPassed === false && !(f.failedChecks ?? []).length) fixes.push(fix('The quality gate failed: fix its blocking findings'));
  if (!fixes.length) return null;
  return { verdict: 'SEND_BACK', summary: `Blocking findings before any judgement: ${list(fixes.map((x) => x.instruction), 3)}`, fixes: fixes.slice(0, 12), risks: [] };
}

/**
 * The frame report's checks (modules/script frameReport) by the kinds of finding they hold: a check whose kinds the
 * frame's own pre-checks found again is listed once, from the pre-checks. Every check of findings stands here (KI-979:
 * read from the writer's own list, so the opening's, the ask's or a new one cannot be forgotten); one of kinds the
 * pre-checks never look for (sourcing, wording) keeps its own fix, as no pre-check names it. The unchecked parts' own
 * check (episode.fact-checked, apart from the fact check's open issues) is always the fact-check fix (framePrecheck).
 */
export const FRAME_CHECKS_PRECHECKED: ReadonlyMap<string, readonly FrameCheckKind[]> = new Map(FRAME_CHECKS.map((c) => [c.id, c.kinds]));

/** The fix that settles a frame's unchecked parts: a fact check of the version as it stands, never a rewrite. */
export const FRAME_FACT_CHECK_FIX = 'Fact-check the frame as it stands';

/** Where the episode script writer's checks say a finding is ("Section 3 (T1)"), which each of their details opens with. */
const frameWhere = (x: Pick<FrameFinding, 'section' | 'part'>) => (x.section === null ? (x.part ?? 'The frame') : `Section ${x.section}${x.part ? ` (${x.part})` : ''}`);
/** A finding's detail without the place its fix already names. */
const frameDetail = (x: FrameFinding) => {
  const at = frameWhere(x);
  return x.detail.startsWith(`${at}: `) || x.detail.startsWith(`${at}, `) ? x.detail.slice(at.length + 2) : x.detail;
};
/** The frame report's check of fact-check coverage: failing, a fact check of the version settles it. */
const FRAME_FACT_CHECKED = 'episode.fact-checked';

/**
 * An episode frame's script (§7.4): its own checks first, then the stage's findings as for any script. The problems
 * in each part are one fix of its section (the frame's parts are numbered sections, so a send-back rewrites only
 * those); parts no fact check that answered has covered are one fix asking for a fact check of the version as it
 * stands, naming no section to rewrite (the Autopilot routes it to a fact check), and so is a failing coverage check
 * that names no part. A check of the frame report the pre-checks found again is not listed twice. Checks that could not run escalate: a frame is never judged without them.
 */
function framePrecheck(findings: readonly FrameFinding[] | null, f: GateFacts): PrecheckResult | null {
  if (findings === null) return { verdict: 'ESCALATE', summary: "The frame script's own checks could not run (word budgets, claim keys, spoilers, figures, fact-check coverage): look at it yourself", fixes: [], risks: [] };
  const problems = findings.filter((x) => x.severity === 'PROBLEM');
  const bySection = new Map<number | null, FrameFinding[]>();
  for (const p of problems.filter((x) => x.kind !== 'UNCHECKED')) bySection.set(p.section, [...(bySection.get(p.section) ?? []), p]);
  const fixes = [...bySection].map(([section, ps]) => fix(`${frameWhere(ps[0]!)}: ${ps.map(frameDetail).join('; ')}`, section === null ? null : String(section)));
  const unchecked = [...new Set(problems.filter((x) => x.kind === 'UNCHECKED').map((x) => x.part ?? `the part at ${x.section ?? '?'}`))];
  const coverage = f.qualityPassed === false ? (f.failedChecks ?? []).find((c) => c.id === FRAME_FACT_CHECKED) : undefined;
  if (unchecked.length) {
    const parts = unchecked.length > 1 ? `${unchecked.slice(0, -1).join(', ')} and ${unchecked.at(-1)}` : unchecked[0];
    fixes.push(fix(`${FRAME_FACT_CHECK_FIX}: no fact check that answered has covered ${unchecked.length > 1 ? 'its parts' : 'its part'} ${parts}; a fact check settles this, not a rewrite`));
  } else if (coverage) {
    // The coverage check fails with no part named (a fact checker that did not answer): the same fix, in the report's words.
    fixes.push(fix(`${FRAME_FACT_CHECK_FIX}: ${coverage.detail}`));
  }
  // The frame report's failing checks, less what is already a fix: a check of the kinds the pre-checks found, and the
  // coverage check (the fact-check fix above says it). The fact check's open critical issues stay.
  const kinds = new Set(problems.map((x) => x.kind));
  const failedChecks = (f.failedChecks ?? []).filter((c) => c.id !== FRAME_FACT_CHECKED && !(c.id !== undefined && (FRAME_CHECKS_PRECHECKED.get(c.id) ?? []).some((k) => kinds.has(k))));
  // Every failing check found again: the rest of the quality gate passed.
  const qualityPassed = f.qualityPassed === false && (f.failedChecks ?? []).length > 0 && !failedChecks.length ? true : f.qualityPassed;
  return findingsPrecheck({ ...f, qualityPassed, failedChecks }, fixes);
}

/**
 * What a send-back for the narrator asks of the choreographer in every scene ('*'): his corner kept clear (design §4:
 * people stand right of x 0.27). A narrator without a scale or a bleed keeps this text, byte for byte
 * (narratorCornerFix).
 */
export const NARRATOR_CORNER_FIX = 'stage people, props and words right of x 0.27, keeping the left fifth of the frame below the shoulders free for the narrator';

/**
 * The corner hint of a render's narrator as drawn (KI-357): for one drawn at the profile's scale or past the frame's
 * edges (SW-031), his actual corner and where people stand clear of it (clearOfCornerX, what the choreographer's
 * prompt says); otherwise NARRATOR_CORNER_FIX.
 */
export function narratorCornerFix(drawn: Pick<NonNullable<NarratorFacts['drawn']>, 'height' | 'scale' | 'bleed'> | null): string {
  if (!drawn || (drawn.scale === undefined && !drawn.bleed)) return NARRATOR_CORNER_FIX;
  const size = { height: drawn.height, scale: drawn.scale, bleed: drawn.bleed };
  const corner = narratorZone(size).reserved;
  return `stage people, props and words right of x ${clearOfCornerX(size).toFixed(2)}, keeping the frame's left ${corner.x1.toFixed(2)} below y ${corner.y0.toFixed(2)} free for the narrator, who is drawn larger there`;
}

const pct = (share: number) => `${+(share * 100).toFixed(1)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * The 'presenter' pre-check of a render that carries the narrator (SW-024): his code-measurable faults, decided
 * before any paid call. Every one goes to the owner (a finished render is never sent back: renderPrecheck); this
 * tells apart what staging could have fixed (a part of what is left, with the fix his corner needs, kept for the
 * owner and a re-plan) from what no render fixes (an escalation, its own sentence):
 * - his measurements missing (the report has no readable presenter): an escalation, there is nothing to decide on;
 * - on screen for less of the story than the floor it was planned to (report.presenter.min): a part with its fix when
 *   at least half his time away is his corner not cleared (zone) or the look judge finding him in the way (look),
 *   which staging fixes; otherwise an escalation, as most of it is shots the storyboard planned to fill the whole frame;
 * - his corner over a story face, a pop or a label (overlaps above 0): a part with its fix;
 * - his mouth open with no narration heard for NARRATOR_MOUTH.faultMs or more: an escalation (code timed it, and a
 *   new render times it the same way);
 * - a failed 'presenter' check that none of these explains: an escalation.
 */
function narratorPrecheck(n: NarratorFacts, failedChecks: RenderFacts['failedChecks']): { escalations: string[]; fixes: JudgeFix[]; parts: string[] } {
  const escalations: string[] = [];
  const fixes: JudgeFix[] = [];
  const parts: string[] = [];
  const m = n.measured;
  const cornerFix = narratorCornerFix(n.drawn);
  const mouthMs = n.mouthOffFrames === null ? 0 : (n.mouthOffFrames * 1000) / n.fps;
  const mouth = mouthMs >= NARRATOR_MOUTH.faultMs;
  const short = m !== null && m.coverage < m.min;
  if (!m) {
    escalations.push('The render shows the narrator, but its report does not measure him (how much of the story he was on screen, what he covered): look at it yourself');
  } else {
    const corner = m.away.zone + m.away.look;
    if (short && corner > 0 && 2 * corner >= m.awayMs) {
      parts.push(`the narrator on screen for ${pct(m.coverage)} of the story (floor ${pct(m.min)})`);
      fixes.push(fix(`The narrator was on screen for ${pct(m.coverage)} of the story, under its floor of ${pct(m.min)}, mostly because his corner was not clear (away ${secs(m.away.zone)} for people, props or words in it and ${secs(m.away.look)} where the look judge found him in the way): ${cornerFix}`, '*'));
    } else if (short) {
      escalations.push(`The narrator was on screen for only ${pct(m.coverage)} of the story (its floor is ${pct(m.min)}), and most of his time away (${secs(m.awayMs - corner)} of ${secs(m.awayMs)}) is shots the storyboard planned to fill the whole frame, such as maps and documents, which a new render cannot change: decide whether to re-plan the storyboard or accept it`);
    }
    if (m.overlaps > 0) {
      parts.push(`the narrator's corner over a face, a pop or a label in ${m.overlaps} frame(s)`);
      fixes.push(fix(`The narrator's corner met a story face, a pop or a label in ${m.overlaps} frame(s): ${cornerFix}`, '*'));
    }
  }
  if (mouth) escalations.push(`The narrator's mouth moves for ${secs(mouthMs)} while no narration is heard, so it is out of time with the voice, and a new render would draw it the same way: look at it yourself`);
  const check = failedChecks.find((c) => c.name === 'presenter');
  if (check && m && !short && m.overlaps === 0 && !mouth) escalations.push(`The narrator's automatic check failed (${check.detail.slice(0, 300)}), but his measurements do not say why: look at it yourself`);
  return { escalations, fixes, parts };
}

/** A channel's staging rules by name, and in plain words as the owner's card names them (KI-353). */
const STAGING_RULE_NAMES: Readonly<Record<AnimationStagingCheck, string>> = { people: 'the people rule', 'no-pops': 'the no-floating-words rule', 'props-grounded': 'the grounded-props rule', cast: 'the known-cast rule', captions: 'the captions rule', apart: 'the room-apart rule' };
export const STAGING_RULE_WORDS: Readonly<Record<AnimationStagingCheck, string>> = {
  people: `${STAGING_RULE_NAMES.people} (the story's people on screen for most of every shot)`,
  'no-pops': `${STAGING_RULE_NAMES['no-pops']} (no words, "?" or "!" drawn on the picture)`,
  'props-grounded': `${STAGING_RULE_NAMES['props-grounded']} (a prop rests on the floor or a table, or is held)`,
  // PILOT-FIX-6 (KI-649): an actor given a character nobody has is dropped, and the shot loses that person.
  cast: `${STAGING_RULE_NAMES.cast} (every person a shot stages is a character of the cast, never one dropped for a key nobody has)`,
  // KI-739: the captions are burned over the bottom middle of the picture.
  captions: `${STAGING_RULE_NAMES.captions} (no object, face or hands of the story under the burned captions)`,
  // APART-1 (KI-885): two of the story's people drawn over each other.
  apart: `${STAGING_RULE_NAMES.apart} (no two of the story's people stand over each other)`,
};

/**
 * The shots of a render that still break a staging rule: its facts' staging, else one per failed staging check
 * read from the check's detail (a report written before the staging field, or facts made without it).
 */
function stagingOf(r: RenderFacts): StagingFact[] {
  if (r.staging?.length) return r.staging;
  return r.failedChecks.filter((c): c is { name: AnimationStagingCheck; detail: string } => (ANIMATION_STAGING_CHECKS as readonly string[]).includes(c.name)).map((c) => ({ check: c.name, shotKey: null, reason: c.detail }));
}

/** What a staging reason says is wrong, without the instruction after it ("nobody is on screen of its 3.5 s"). */
const whatIsWrong = (reason: string) => (reason.lastIndexOf(': ') > 0 ? reason.slice(0, reason.lastIndexOf(': ')) : reason);

/** The bound of the render pre-check's summary, as its escalations always kept it. */
const ESCALATION_SUMMARY_MAX = 1800;
/** Text cut to `n` characters, an ellipsis marking the cut. */
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Shots in a list ("SH003, SH007"), at most `n` of them. */
const shotList = (xs: readonly string[], n = 6) => `${[...new Set(xs)].slice(0, n).join(', ')}${new Set(xs).size > n ? ', …' : ''}`;
/** "a, b and c". */
const andList = (xs: readonly string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? ''));

/** How the owner is told what a finished render still has wrong (the start of renderPrecheck's list). */
export const RENDER_LEFT_LEAD = 'The render fixed what it could while it was made; these are left: ';

/**
 * How a fix for a flash or blank frame of the finished file starts (FILECHECK-1, KI-897). The render made the frame,
 * so re-planning the shot cures nothing: renderDecision knows these fixes by this start, wherever it is asked.
 */
export const FILE_FAULT_LEAD = 'A fault of the render, not of the storyboard: ';
/** What cures one, until the render can redo the affected stretch itself. */
const FILE_FAULT_CURE = 'rendering it again is the cure for now';

/** The most flash and blank faults given a fix of their own (the summary counts them all). */
const FILE_FAULT_FIXES = 8;

/**
 * The flash and blank frames of a render's file: its facts', else one per failed 'flash' or 'blank' check read from
 * the check's detail (facts made without them).
 */
function fileFaultsOf(r: RenderFacts): FileFault[] {
  if (r.fileFaults?.length) return r.fileFaults;
  return r.failedChecks.filter((c): c is { name: FileFault['kind']; detail: string } => c.name === 'flash' || c.name === 'blank').map((c) => ({ kind: c.name, shotKey: null, frames: 0, detail: c.detail }));
}

/** "3 frame(s) flash or go blank in shots SH034, SH037 and SH065": the count, what they do, and where. */
function fileFaultsSaid(faults: readonly FileFault[]): string {
  const frames = faults.reduce((n, f) => n + f.frames, 0);
  const kinds = new Set(faults.map((f) => f.kind));
  const does = kinds.size > 1 ? 'flash or go blank' : kinds.has('flash') ? 'flash' : 'go blank';
  const shots = [...new Set(faults.map((f) => f.shotKey).filter((k): k is string => !!k))];
  const named = shots.length > 6 ? `${shots.slice(0, 6).join(', ')} and ${shots.length - 6} more` : andList(shots);
  const where = shots.length ? ` in shot${shots.length > 1 ? 's' : ''} ${named}` : '';
  // No frame counted (a failed check read from its detail): the check's own words.
  return frames ? `${frames} frame(s) ${does}${where}` : faults.map((f) => f.detail.replace(/\.+$/, '')).join('; ');
}

/**
 * What the owner is asked about a finished render's faults, as it is never rendered again on its own: by how many
 * shots its fixes name ("*" is every scene, no shot of its own), the shot, those shots, or the render as a whole.
 * Where every fault is the file's own (FILE_FAULT_LEAD), the choice is to keep it or render it again, and the
 * storyboard is left alone; where only some are, that is said after the usual choice.
 */
export function renderDecision(fixes: readonly JudgeFix[]): string {
  const shots = new Set(fixes.map((f) => f.target).filter((t): t is string => !!t && t !== '*')).size;
  const ofFile = fixes.filter((f) => f.instruction.startsWith(FILE_FAULT_LEAD)).length;
  if (ofFile && ofFile === fixes.length) {
    const watch = shots === 0 ? 'Watch the render and decide whether to keep it' : shots === 1 ? 'Watch the shot and decide whether to keep the render' : 'Watch those shots and decide whether to keep the render';
    return `${watch} or render it again: the storyboard needs no change`;
  }
  const mixed = ofFile ? '; the flash and blank frames need a new render, not a new plan' : '';
  if (shots === 0) return `Watch the render and decide whether to keep it or re-plan it in the storyboard${mixed}`;
  if (shots === 1) return `Watch the shot and decide whether to keep the render or re-plan the shot in the storyboard${mixed}`;
  return `Watch those shots and decide whether to keep the render or re-plan them in the storyboard${mixed}`;
}

/**
 * KI-908: the counted checks the render pre-check reads by name, each given its own fix and part of the list below. A
 * failed counted check that is none of these was never said to anyone: the paid Judge was asked, and could pass a
 * render whose own checks had failed. Every other failed check is now said in the same list (unreadChecks).
 */
const READ_CHECKS: ReadonlySet<string> = new Set<string>(['probe', 'sets', 'music-levels', 'sfx-levels', 'flash', 'blank', 'presenter', ...ANIMATION_STAGING_CHECKS]);
/** What such a check found, in the owner's words (a check not listed here is said by its own name). */
const CHECK_SAID: Readonly<Record<string, string>> = {
  motion: 'scenes that hold still too long',
  'style-anchors': "the channel's style drawings could not be used for the cast",
  'cast-qa': 'drawings that were rejected or could not be had',
};
const checkSaid = (name: string) => CHECK_SAID[name] ?? `the render's "${name}" check failed`;

/**
 * The failed counted checks nothing else of the pre-check reads (KI-908). 'look' is read through its scenes (under the
 * bar, or never scored) and is left to lookNotRun when it has none; 'presenter' is read through the narrator's
 * measurements (narratorPrecheck: a render whose spec carries no narrator never trips it).
 */
function unreadChecks(r: RenderFacts): RenderFacts['failedChecks'] {
  return r.failedChecks.filter((c) => !READ_CHECKS.has(c.name) && c.name !== 'look');
}

/** The look judge's failed check when it names no scene (it did not run, or scored nothing): nobody checked the pictures. */
function lookNotRun(r: RenderFacts): { name: string; detail: string } | null {
  if (r.lookFailing.length || r.lookUnjudged?.length) return null;
  return r.failedChecks.find((c) => c.name === 'look') ?? null;
}

/**
 * The render pre-check (ANIMATION). A finished render is never sent back for a new render: the channel owner decided
 * (2026-12-07) that faults are fixed inside the render, at the step that causes them, and not by rendering again until
 * nothing fails. So whatever its measured checks still find goes to the owner, named shot by shot, for them to decide
 * whether to keep the render or re-plan those shots in the storyboard:
 * - no report, or a video file that fails its probe: escalated on its own (nobody can watch it);
 * - nothing measured wrong: null, and the model judges it;
 * - otherwise ESCALATE: first the narrator's faults no render fixes (narratorPrecheck's escalations, each its own
 *   sentence, as before), then what is left (RENDER_LEFT_LEAD): cast missing, scenes with nobody on stage, the scenes
 *   the look judge calls broken and then the ones only under its bar (their shots; KI-900), scenes without a set, each
 *   staging rule still broken with its shots and what is wrong in each (KI-353, KI-649; never left to the model), the
 *   level rules, the narrator's corner. Its fixes stay per shot ("*": every scene): the owner reads them, and a later
 *   re-plan of those shots in the storyboard uses them. The fixes of scenes only short of the look bar are the last
 *   of them, so the cap of 20 drops those first (KI-900).
 *   The flash and blank frames the scan of the finished file found (FILECHECK-1, KI-897) are named with their shots as
 *   the render's own fault: the storyboard is not at fault for them, and rendering again is the cure for now.
 *   Every other counted check that failed (scenes holding still, drawings rejected, the style drawings not used: KI-908)
 *   is a part of the list too, in plain words with the check's own detail, so no failed check is left to the model.
 * - the scenes the look judge never scored, or a look judge that did not run (KI-908): an escalation, its own sentence
 *   (nobody checked those pictures, and no re-plan cures that).
 */
export function renderPrecheck(r: RenderFacts | undefined): PrecheckResult | null {
  if (!r) return { verdict: 'ESCALATE', summary: 'The render has no report to judge: look at it yourself', fixes: [], risks: [] };
  const failed = (name: string) => r.failedChecks.find((c) => c.name === name);
  const probe = failed('probe');
  if (probe) return { verdict: 'ESCALATE', summary: `The video file fails its probe: ${probe.detail}`, fixes: [], risks: [] };
  const narrator = r.narrator ? narratorPrecheck(r.narrator, r.failedChecks) : null;
  const staging = stagingOf(r);
  const fixes: JudgeFix[] = [];
  if (r.missingCast.length) fixes.push(fix(`Characters missing from the render (drawn again on the next one): ${list(r.missingCast, 8)}; stage every scene with the cast it has`, '*'));
  // Every scene's ('*'), ahead of the per-scene fixes so the cap never drops them.
  if (narrator) fixes.push(...narrator.fixes);
  for (const s of r.emptyScenes) fixes.push(fix(`Nobody is on stage in ${s.id}: stage a character acting on the narration (the guide if the record shows nobody)`, s.shotKey ?? '*'));
  // The staging rules' own words, as the render's re-staging gave them to the choreographer ("PEOPLE: …").
  for (const p of staging) fixes.push(fix(`${p.check.toUpperCase()}: ${p.reason} (still broken after the render's own re-staging)`, p.shotKey ?? '*'));
  // KI-900: the scenes the look judge calls broken (LOOK_BROKEN_MAX or lower) are said apart from the ones only short
  // of its bar, and first.
  const lookBroken = r.lookFailing.filter((s) => s.score <= LOOK_BROKEN_MAX);
  const lookUnder = r.lookFailing.filter((s) => s.score > LOOK_BROKEN_MAX);
  for (const s of lookBroken) fixes.push(fix(`${s.id} is broken for the look judge (${s.score}/10, bar ${r.lookThreshold}): ${list(s.issues, 3)}`, s.shotKey ?? '*'));
  const sets = failed('sets');
  if (sets) fixes.push(fix(sets.detail, '*'));
  const levels = failed('music-levels');
  if (levels) fixes.push(fix(`The mix breaks the level rule: ${levels.detail}`, '*'));
  // The sound effects' level rule, as the music's (KI-320).
  const sfxLevels = failed('sfx-levels');
  if (sfxLevels) fixes.push(fix(`The mix breaks the sound effects' level rule: ${sfxLevels.detail}`, '*'));
  // The finished file's flash and blank frames, each with its shot: the render's fault, never the storyboard's.
  const fileFaults = fileFaultsOf(r);
  for (const f of fileFaults.slice(0, FILE_FAULT_FIXES)) fixes.push(fix(`${FILE_FAULT_LEAD}${clip(f.detail.replace(/\.+$/, ''), 400)} (${FILE_FAULT_CURE})`, f.shotKey ?? '*'));
  // KI-908: every other counted check that failed, in the check's own words: ahead of the scenes only short of the
  // look bar, so the cap never drops one.
  const unread = unreadChecks(r);
  for (const c of unread) fixes.push(fix(`${upperFirst(checkSaid(c.name))}: ${clip(c.detail.replace(/\.+$/, ''), 400)}`, '*'));
  // Last, the scenes only short of the look bar: on a channel whose bar nearly no scene reaches they are a hundred
  // fixes, and the cap of 20 must drop them before a set, a level rule or a fault of the file (KI-900).
  for (const s of lookUnder) fixes.push(fix(`${s.id} scored ${s.score}/10 (bar ${r.lookThreshold}): ${list(s.issues, 3)}`, s.shotKey ?? '*'));
  const shotOf = (s: { id: string; shotKey: string | null }) => s.shotKey ?? s.id;
  const escalations = [...(narrator?.escalations ?? [])];
  // KI-908: pictures nobody checked. Not a fault of the plan, so no fix: its own sentence, as the narrator's are.
  const unjudged = r.lookUnjudged ?? [];
  if (unjudged.length) escalations.push(`The look judge did not see ${unjudged.length} scene(s) (${shotList(unjudged.map(shotOf))}), so nobody has checked their pictures: watch them yourself`);
  const noLook = lookNotRun(r);
  if (noLook) escalations.push(`The look judge gave no verdict on any scene (${clip(noLook.detail.replace(/\.+$/, ''), 300)}), so nobody has checked the pictures: watch the render yourself`);
  if (!fixes.length && !escalations.length) return null;
  // Each staging rule still broken: its shots, and what is wrong in each in the render's own words.
  const rules = ANIMATION_STAGING_CHECKS.filter((c) => staging.some((p) => p.check === c)).map((c) => {
    const of = staging.filter((p) => p.check === c);
    const where = of.filter((p) => p.shotKey).map((p) => `${p.shotKey} (${whatIsWrong(p.reason)})`);
    return where.length ? `${STAGING_RULE_WORDS[c]} still broken in shot${where.length > 1 ? 's' : ''} ${andList(where)}` : `${STAGING_RULE_WORDS[c]} still broken: ${of.map((p) => p.reason).join('; ')}`;
  });
  const parts = [
    // Where the drawing check's own failed check is said below, its words cover the missing cast too (KI-908).
    r.missingCast.length && !unread.some((c) => c.name === 'cast-qa') ? `${r.missingCast.length} cast item(s) missing` : null,
    r.emptyScenes.length ? `${r.emptyScenes.length} scene(s) with nobody on stage (${shotList(r.emptyScenes.map(shotOf))})` : null,
    lookBroken.length ? `${lookBroken.length} scene(s) the look judge calls broken (${shotList(lookBroken.map(shotOf))})` : null,
    lookUnder.length ? `${lookUnder.length} scene(s) under the look bar (${shotList(lookUnder.map(shotOf))})` : null,
    sets ? 'scenes without a set' : null,
    ...rules,
    levels ? 'the music level rule broken' : null,
    sfxLevels ? "the sound effects' level rule broken" : null,
    ...unread.map((c) => `${checkSaid(c.name)} (${clip(c.detail.replace(/\.+$/, ''), 160)})`),
    ...(narrator?.parts ?? []),
    fileFaults.length ? `${fileFaultsSaid(fileFaults)} (a fault of the render, not of the storyboard: ${FILE_FAULT_CURE})` : null,
  ].filter((x): x is string => !!x);
  // Only the narrator's faults no render fixes: his sentences, as they always were.
  if (!fixes.length) return { verdict: 'ESCALATE', summary: escalations.join('. ').slice(0, ESCALATION_SUMMARY_MAX), fixes: [], risks: [] };
  // Every fix above has its part; should none be named (a staging fact of a rule this module does not list), the fixes' own words.
  const left = parts.length ? parts : fixes.map((f) => f.instruction);
  const decide = renderDecision(fixes);
  const head = escalations.length ? `${escalations.join('. ')}. ` : '';
  // The list gives way to the bound, never the decision the owner is asked for.
  const room = Math.max(200, ESCALATION_SUMMARY_MAX - head.length - RENDER_LEFT_LEAD.length - decide.length - 2);
  const summary = `${head}${RENDER_LEFT_LEAD}${clip(left.join('; '), room).replace(/\.+$/, '')}. ${decide}`.slice(0, ESCALATION_SUMMARY_MAX);
  return { verdict: 'ESCALATE', summary, fixes: fixes.slice(0, 20), risks: [] };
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

/** A commission's recorded verdict, with code's decision (the outcome the Director derives the candidate and the ledger from). */
export interface CommissionVerdict extends FinalVerdict {
  /** Null: no decision (the answer or the commissioning facts were not a commission's). */
  commission: CommissionDecision | null;
}

/**
 * A commission's outcome as the judgement's verdict: ACCEPTED passes, MORE_RESEARCH is a send-back (one further
 * research round), RESERVE and REJECTED are REJECT. The only place REJECT is ever written: no model answers it
 * (MODEL_VERDICTS), and CommissionOutput has no verdict at all.
 */
const COMMISSION_VERDICTS: Readonly<Record<CommissioningOutcome, JudgeVerdict>> = {
  ACCEPTED: 'PASS',
  MORE_RESEARCH: 'SEND_BACK',
  RESERVE: 'REJECT',
  REJECTED: 'REJECT',
};

/**
 * The recorded verdict from the model's answer: scores kept for the
 * rubric's criteria only; a criterion left unscored, or a HIGH risk,
 * escalates; a PASS below the pass score or below any criterion's bar is a
 * SEND_BACK with the failing criteria as fixes; a SEND_BACK without a fix
 * escalates (nothing to revise with); its fixes are the criteria below their
 * bar, else those below the pass score.
 *
 * COMMISSION: the model gives no verdict (CommissionOutput); code decides (decideCommission, from the commissioning
 * facts) and the outcome is the verdict (COMMISSION_VERDICTS), not decided: ESCALATE. A MORE_RESEARCH send-back's
 * fixes are the further round's brief.
 */
/**
 * A risk the Judge flags, in the owner's words (KI-910). What code overrode is appended to the summary, and the summary
 * is read on the activity line and on a hold card: so it names a criterion by its label and a risk by these words with
 * the Judge's own detail, never by the rubric's ids or the flag's name.
 */
export const RISK_WORDS: Readonly<Record<RiskFlag, string>> = {
  FACTUAL_UNCERTAINTY: 'a fact that may be wrong',
  SENSITIVE_TOPIC: 'a sensitive subject',
  REAL_PERSON_LIKENESS: 'the likeness of a real person',
  COST_OVERRUN: 'the cost',
};
const RISK_DETAIL_MAX = 140;
function riskSaid(r: JudgeRisk): string {
  const detail = r.detail.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  if (!detail) return RISK_WORDS[r.flag];
  return `${RISK_WORDS[r.flag]} (${detail.length > RISK_DETAIL_MAX ? `${detail.slice(0, RISK_DETAIL_MAX - 1).trimEnd()}…` : detail})`;
}

export function finalizeJudgement(rubric: Rubric, out: JudgeOutput): FinalVerdict;
export function finalizeJudgement(rubric: Rubric, out: CommissionOutput, commission: CommissionFacts | undefined): CommissionVerdict;
export function finalizeJudgement(rubric: Rubric, out: JudgeOutput | CommissionOutput, commission?: CommissionFacts): FinalVerdict | CommissionVerdict {
  if (rubric.gate === 'COMMISSION' || !('verdict' in out)) return finalizeCommission(rubric, out, commission);
  const scores = rubric.criteria.flatMap((c) => out.scores.filter((s) => s.criterion === c.id).slice(0, 1));
  const score = weightedScore(rubric, scores);
  const overrides: string[] = [];
  let verdict = out.verdict;
  let fixes = out.fixes;
  const missing = rubric.criteria.filter((c) => !scores.some((s) => s.criterion === c.id)).map((c) => c.label);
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
    overrides.push(`high risk: ${high.map(riskSaid).join('; ')}`);
  }
  if (verdict === 'PASS' && (failing.length || (score !== null && score < rubric.passScore))) {
    verdict = 'SEND_BACK';
    overrides.push(failing.length ? `below the bar: ${failing.map((c) => c.label).join(', ')}` : `score ${score} below ${rubric.passScore}`);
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

/** The commission's verdict: code's decision on the Judge's scores, flagged failures and rights screen. */
function finalizeCommission(rubric: Rubric, out: JudgeOutput | CommissionOutput, facts: CommissionFacts | undefined): CommissionVerdict {
  const undecided = (why: string): CommissionVerdict => ({ verdict: 'ESCALATE', summary: `${out.summary} [${why}]`.slice(0, 1000), score: null, scores: [], fixes: [], risks: [], overrides: [why], commission: null });
  // A verdict where none belongs, or a commission answer at another gate: nothing a model says decides a commission.
  if (rubric.gate !== 'COMMISSION' || 'verdict' in out) return undecided(`not a commission: ${rubric.gate} judged with ${'verdict' in out ? "the Judge's verdict" : "a commission's answer"}`);
  if (!facts?.profile) return undecided(`the commission cannot be decided: ${facts?.problem ?? 'no commissioning profile applies'}`);
  const d = decideCommission(facts.profile, out, { moreResearchUsed: facts.moreResearchUsed, sources: facts.sources });
  const verdict: JudgeVerdict = d.outcome === null ? 'ESCALATE' : COMMISSION_VERDICTS[d.outcome];
  // The brief, in fix-sized pieces cut between sentences or words (the Autopilot appends the record's whole brief to
  // the editorial brief of the further round).
  const brief = d.outcome === 'MORE_RESEARCH' && d.brief ? textPieces(d.brief, MAX_FIX).map((x) => fix(x)) : [];
  const overrides = [d.reason, ...d.notes];
  return { verdict, summary: `${out.summary} [${overrides.join('; ')}]`.slice(0, 1000), score: d.score, scores: d.scores, fixes: brief, risks: d.risks, overrides, commission: d };
}
