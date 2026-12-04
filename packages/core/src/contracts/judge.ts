import { z } from 'zod';

/**
 * The Judge and the autopilot (STUDIO_PLAN §2–§4, "L1 Two gates"). A
 * channel's autonomy level says who decides the stage gates of its
 * productions: L0 every gate is a person's (today's system); L1 the idea
 * (for now: the research dossier) and the finished video are a person's,
 * and the Judge decides every gate between. L2 and L3 are declared, not
 * built: a channel set to them behaves as L1. A project inherits its
 * channel's level; a project in no channel is L0.
 */

export const AUTONOMY_LEVELS = ['L0', 'L1', 'L2', 'L3'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const AUTONOMY_LABELS: Readonly<Record<AutonomyLevel, string>> = {
  L0: 'L0 Manual: every stage gate is yours',
  L1: 'L1 Two gates: you approve the idea and the finished video; the Judge decides between',
  L2: 'L2 Publish on trust (not built yet: runs as L1)',
  L3: 'L3 Autonomous (not built yet: runs as L1)',
};

/** The levels whose behaviour is built; the others run as the highest of these. */
export const BUILT_AUTONOMY_LEVELS: readonly AutonomyLevel[] = ['L0', 'L1'];

/**
 * The gates the Judge scores: the five approval gates of the stages, and the
 * story-mining gate (the curated selection the architecture is built from,
 * a person's choice before an architecture is started), and ANIMATION: the
 * finished render, judged before it reaches the person at Gate 2 (a failing
 * render is rendered again with the fixes, or escalated; it is never passed
 * on as ready).
 *
 * The anthology episode's gates (docs/design/ANTHOLOGY_EPISODES.md §3.2, §5.3,
 * §9.4): COMMISSION, a story candidate after its research, scored on the
 * channel's commissioning criteria (the model scores; code decides, so its
 * output has no verdict: CommissionOutput); EPISODE, the running order before
 * narration; EPISODE_FINAL, the assembled episode and its package before the
 * person's Gate 2.
 */
export const JUDGE_GATES = [
  'RESEARCH',
  'STORY_SELECTION',
  'STORY',
  'SCRIPT',
  'VOICE',
  'STORYBOARD',
  'ANIMATION',
  'COMMISSION',
  'EPISODE',
  'EPISODE_FINAL',
] as const;
export type JudgeGate = (typeof JUDGE_GATES)[number];

export const JUDGE_GATE_LABELS: Readonly<Record<JudgeGate, string>> = {
  RESEARCH: 'the research dossier',
  STORY_SELECTION: 'the story selection',
  STORY: 'the story architecture',
  SCRIPT: 'the script',
  VOICE: 'the narration',
  STORYBOARD: 'the storyboard',
  ANIMATION: 'the finished render',
  COMMISSION: 'the story commission',
  EPISODE: 'the running order',
  EPISODE_FINAL: 'the finished episode',
};

/**
 * What a model may answer: PASS, approve; SEND_BACK, revise with the fixes;
 * ESCALATE, a person decides. The Judge's structured output (JudgeOutput)
 * accepts only these.
 */
export const MODEL_VERDICTS = ['PASS', 'SEND_BACK', 'ESCALATE'] as const;
export type ModelVerdict = (typeof MODEL_VERDICTS)[number];

/**
 * Every recorded verdict: the model's, and REJECT, which is recorded only and
 * never produced by a model: code decided a story candidate is not commissioned
 * (its commissioning ledger row says whether it is in reserve or rejected).
 */
export const JUDGE_VERDICTS = [...MODEL_VERDICTS, 'REJECT'] as const;
export type JudgeVerdict = (typeof JUDGE_VERDICTS)[number];

/** What the Judge flags for a person, whatever its verdict. */
export const RISK_FLAGS = ['FACTUAL_UNCERTAINTY', 'SENSITIVE_TOPIC', 'REAL_PERSON_LIKENESS', 'COST_OVERRUN'] as const;
export type RiskFlag = (typeof RISK_FLAGS)[number];

export const RISK_SEVERITIES = ['LOW', 'HIGH'] as const;
export type RiskSeverity = (typeof RISK_SEVERITIES)[number];

/**
 * What the autopilot did. REJECTED: it archived a story the COMMISSION gate did not commission (in reserve, or
 * rejected: the judgement's commission record says which); never written for a single film.
 */
export const AUTOPILOT_ACTIONS = ['APPROVED', 'SENT_BACK', 'ESCALATED', 'STARTED', 'REGENERATED', 'ADVISED', 'REJECTED'] as const;
export type AutopilotAction = (typeof AUTOPILOT_ACTIONS)[number];

// ── Rubrics ──────────────────────────────────────────────────────────────────

/** One thing the Judge scores, 0–10. */
export const RubricCriterion = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/),
  label: z.string().min(1).max(120),
  /** The question the Judge answers with its score. */
  question: z.string().min(1).max(1200),
  weight: z.number().min(0).max(10),
  /** Below this score the work does not pass, whatever the model's verdict. */
  passAt: z.number().int().min(0).max(10),
});
export type RubricCriterion = z.infer<typeof RubricCriterion>;

/** A gate's rubric: data, versioned ("script.1"), extended by the channel guide's rules ("script.1+guide.3"). */
export const Rubric = z.object({
  gate: z.enum(JUDGE_GATES),
  version: z.string().min(1).max(80),
  /** What the Judge is shown, in a sentence. */
  artifact: z.string().min(1).max(300),
  criteria: z.array(RubricCriterion).min(1).max(60),
  /** The weighted mean (0–10) a PASS needs. */
  passScore: z.number().min(0).max(10),
});
export type Rubric = z.infer<typeof Rubric>;

// ── The Judge's answer (one structured call) ─────────────────────────────────

const Text = (max: number) => z.string().trim().min(1).max(max);

export const JudgeScore = z.object({
  criterion: Text(80),
  score: z.number().int().min(0).max(10),
  reason: Text(1200),
});
export type JudgeScore = z.infer<typeof JudgeScore>;

/** A specific, actionable change; `target` names where (a section number, a beat key, a chunk number), when it is one place. */
export const JudgeFix = z.object({
  instruction: Text(1500),
  target: z.string().trim().max(80).nullable(),
});
export type JudgeFix = z.infer<typeof JudgeFix>;

export const JudgeRisk = z.object({
  flag: z.enum(RISK_FLAGS),
  severity: z.enum(RISK_SEVERITIES),
  detail: Text(800),
});
export type JudgeRisk = z.infer<typeof JudgeRisk>;

/** The model's output, validated (generateObject). A verdict of REJECT does not parse: no model produces it. */
export const JudgeOutput = z.object({
  verdict: z.enum(MODEL_VERDICTS),
  summary: Text(800),
  scores: z.array(JudgeScore).max(60),
  fixes: z.array(JudgeFix).max(12),
  risks: z.array(JudgeRisk).max(10),
});
export type JudgeOutput = z.infer<typeof JudgeOutput>;

// ── Inputs ───────────────────────────────────────────────────────────────────

export const SetChannelAutonomyInput = z
  .object({
    level: z.enum(AUTONOMY_LEVELS),
    /** The voice profile the autopilot narrates the channel's films with (a profile family; null: the project's own choice). */
    voiceProfileFamilyId: z.uuid().nullable().optional(),
  })
  .strict();
export type SetChannelAutonomyInput = z.infer<typeof SetChannelAutonomyInput>;

export const AskJudgeInput = z.object({ gate: z.enum(JUDGE_GATES).optional() }).strict();
export type AskJudgeInput = z.infer<typeof AskJudgeInput>;

// ── Views ────────────────────────────────────────────────────────────────────

export interface JudgementView {
  id: string;
  gate: JudgeGate;
  artifactKind: string;
  artifactId: string;
  artifactVersion: number | null;
  verdict: JudgeVerdict;
  summary: string;
  /** Weighted mean of the scores (null: decided by the pre-checks, no model call). */
  score: number | null;
  scores: JudgeScore[];
  fixes: JudgeFix[];
  risks: JudgeRisk[];
  /** Decided by the deterministic pre-checks (no model call). */
  precheck: boolean;
  rubricVersion: string;
  model: string | null;
  costUsd: number | null;
  /** The autopilot was off (AUTOPILOT_ENABLED=false) or the channel at L0: the judgement advised only. */
  advisory: boolean;
  createdAt: string;
}

export interface AutopilotActionView {
  id: string;
  action: AutopilotAction;
  gate: JudgeGate | null;
  judgementId: string | null;
  message: string;
  createdAt: string;
}

/** Where the autopilot stands on a project, for the project page's next step. */
export interface AutopilotStateView {
  level: AutonomyLevel;
  /** AUTOPILOT_ENABLED: false, the Judge only advises. */
  enabled: boolean;
  /**
   * OFF: L0 (or no channel); WORKING: the autopilot is on it (a job runs or it
   * acts next); WAITING: a person's turn (Gate 1, Gate 2, an escalation, a
   * failure or the kill switch).
   */
  state: 'OFF' | 'WORKING' | 'WAITING';
  /** The stage it is working on or the gate it waits at ("script", "the research dossier"). */
  stage: string | null;
  /** Why it waits, in a sentence (the Judge's reasons for an escalation). */
  reason: string | null;
  /**
   * The per-video budget: recorded spend and the cap that applies — the channel's (its profile's production
   * section) when it sets a lower one, else the platform's (STUDIO_MAX_VIDEO_COST_USD); for a member of an anthology
   * episode, its episode's cap for it plus the budget granted to it ('episode'). When the channel's
   * configuration cannot be read there is no cap to show (capUsd null) and capError says why: nothing paid
   * starts until it is fixed.
   */
  budget: { spentUsd: number; capUsd: number | null; capSource?: 'channel' | 'platform' | 'episode'; capError?: string };
}

export interface JudgePanelView {
  autopilot: AutopilotStateView;
  channel: { id: string; slug: string; name: string; autonomyLevel: AutonomyLevel } | null;
  judgements: JudgementView[];
  actions: AutopilotActionView[];
  /**
   * Only on the answer to a nudge (POST …/autopilot/run): whether this process's autopilot looked at the project, or
   * found it held by another process's autopilot (which was told, and looks again before it lets go), in a sentence.
   */
  nudge?: { looked: boolean; message: string };
}
