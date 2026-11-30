import { JUDGE_GATE_LABELS, type JudgeGate, type Rubric } from '@docengine/core';

/** Bumped whenever the Judge's prompts change (recorded with each call). */
export const JUDGE_PROMPT_VERSION = 'judge.1';

export const JUDGE_MAX_TOKENS = 4_000;

/** The task name of a gate's call ("judge.script"): logs, cost attribution and scripted fakes. */
export const judgeTask = (gate: JudgeGate) => `judge.${gate.toLowerCase().replace(/_/g, '-')}`;

export function judgeSystemPrompt(): string {
  return [
    'You are the Judge of a documentary studio. You decide one gate of a production on behalf of the person who runs the channel: pass the work, send it back with fixes, or escalate it to them.',
    'Score every criterion of the rubric from 0 to 10 with a reason grounded in the material shown (quote or name the place). Use the criterion ids exactly as given.',
    'PASS only when the work is good enough to publish under this channel at this stage: every criterion at or above its bar.',
    'SEND_BACK when a revision by the stage can fix it: give specific, actionable fixes (what to change, where, and how), each with a target when it is one place (a section number like "3", a beat key like "VB04", a chunk like "#5"); never "improve the flow".',
    'ESCALATE when a person must decide: the evidence cannot settle a factual question, the topic is sensitive, a real person could be shown or misrepresented, the cost looks wrong, or no revision would fix it.',
    'Flag risks whatever the verdict: FACTUAL_UNCERTAINTY, SENSITIVE_TOPIC, REAL_PERSON_LIKENESS, COST_OVERRUN; HIGH only when a person must look before it goes further.',
    'Never invent facts. Judge only what is shown; what is not shown is not evidence of a fault.',
  ].join('\n');
}

export function judgePrompt(o: { gate: JudgeGate; label: string; project: { title: string; topic: string; targetMinutesMin: number; targetMinutesMax: number }; channel: string | null; rubric: Rubric; digest: string }): string {
  const criteria = o.rubric.criteria.map((c) => `- ${c.id} (weight ${c.weight}, bar ${c.passAt}): ${c.label} — ${c.question}`).join('\n');
  return [
    `# Gate: ${JUDGE_GATE_LABELS[o.gate]} — ${o.label}`,
    `Film: "${o.project.title}" — ${o.project.topic} (target ${o.project.targetMinutesMin}–${o.project.targetMinutesMax} min)${o.channel ? ` · channel ${o.channel}` : ''}`,
    '',
    `# Rubric ${o.rubric.version} (a PASS needs a weighted score of at least ${o.rubric.passScore} and every criterion at its bar)`,
    `What you are shown: ${o.rubric.artifact}`,
    criteria,
    '',
    '# The work',
    o.digest,
    '',
    '# Answer',
    'verdict, a one-paragraph summary a person reads in the activity log, one score per criterion id above, fixes (empty for a PASS), risks.',
  ].join('\n');
}
