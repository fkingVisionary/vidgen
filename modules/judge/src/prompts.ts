import { JUDGE_GATE_LABELS, eraRange, eraScopeWords, type EraPolicy, type JudgeGate, type Rubric } from '@docengine/core';

/** Bumped whenever the Judge's prompts change (recorded with each call). */
export const JUDGE_PROMPT_VERSION = 'judge.1';

export const JUDGE_MAX_TOKENS = 4_000;

/**
 * KI-910 (J8): the room for the Judge's answer, by the size of its rubric. Every criterion is answered with a score and
 * a reason, so a channel guide with many rules (a rubric of up to 60 criteria) did not fit the fixed 4,000 tokens: the
 * answer was cut off and the gate failed for want of room. Never under the 4,000 a short rubric always had (up to 14
 * criteria), and the room is paid for only as far as the answer fills it.
 */
export const judgeMaxTokens = (criteria: number): number => Math.min(16_000, Math.max(JUDGE_MAX_TOKENS, 1_600 + 170 * Math.max(0, Math.floor(criteria) || 0)));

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

// ── COMMISSION (docs/design/ANTHOLOGY_EPISODES.md §3.2): the Judge scores, flags and screens; code decides ─────────

/** Bumped whenever the commission prompts change (recorded with each call). */
export const COMMISSION_PROMPT_VERSION = 'commission.1';

/** The commission prompt's version for a story whose commissioning has an era policy (ERA-1, SW-036): one line more. */
export const COMMISSION_ERA_PROMPT_VERSION = 'commission.1-era';

/** The commission prompt's version for a commissioning profile: with an era policy, its own; without, as always. */
export const commissionPromptVersion = (era: EraPolicy | null | undefined): string => (era ? COMMISSION_ERA_PROMPT_VERSION : COMMISSION_PROMPT_VERSION);

/** The commission's era line (ERA-1): which times the channel tells, and the same evidence for a recent story. */
export function commissionEraLine(era: EraPolicy, year: number): string {
  const evidence = `Judge a recent story (from the last ${era.recentYears} years) by the same evidence as an old one: named, dated and sourced (court records, official reports, published data, reporting by a named outlet on a stated date). Rumour, social media posts and unattributed reports are not evidence. A story told at the expense of a living private person is not the channel's: name them in the rights screen.`;
  const range = eraRange(era, year);
  if (era.mix === 'mixed' && !range) return `The channel tells modern and historic stories alike. ${evidence}`;
  return `The channel tells ${eraScopeWords(era, year)}: a story from outside those years is not the channel's, so say so in the summary. ${evidence}`;
}

/**
 * The Judge's instructions for a commission. A channel with an era policy (ERA-1) tells modern stories as well as
 * historic ones: one line more says a recent story is judged by the same evidence; without one, as always.
 */
export function commissionSystemPrompt(era?: EraPolicy | null): string {
  return [
    "You are the Judge of a documentary studio. A story has been researched for an episode of the channel, and you assess whether it should be commissioned. You give no verdict: code decides from your answer (the weighted score, the bands, each criterion's floor and the hard failures).",
    'Score every criterion from 0 to 10 in whole numbers, each with a reason grounded in the dossier shown: name the claims by their keys and the sources by their labels (S1, S2, …). Use the criterion keys exactly as given.',
    'Flag a hard failure only when the dossier shows that it applies: give its number in the list, the claim keys and source labels it rests on, and what they show. Any hard failure rejects the story whatever it scores.',
    'Fill the rights and legal screen from the dossier: named private (not public) living persons central to the story; an identified minor; active litigation with named living parties; the defamation risk (NONE, LOW or HIGH); deaths less than 10 years ago; whether the story cannot be told without footage or photos the channel cannot license (the channel is fully illustrated); whether real people are central to it; platform-policy concerns (graphic violence, self-harm, …), each marked unresolvable when no telling could resolve it; and needsCounsel when you cannot decide a rights or legal question yourself.',
    'resolvable: could one further round of research resolve what holds the story back (thin or disputed evidence, a missing primary source)? If so, write that round\'s brief in moreResearch (what to find, and where to look); otherwise leave moreResearch empty.',
    'Never invent facts: judge the story on the dossier shown.',
    ...(era ? [commissionEraLine(era, new Date().getUTCFullYear())] : []),
  ].join('\n');
}

export function commissionPrompt(o: { label: string; project: { title: string; topic: string }; channel: string | null; rubric: Rubric; hardFailures: readonly string[]; digest: string }): string {
  const criteria = o.rubric.criteria.map((c) => `- ${c.id} (weight ${c.weight}): ${c.label} — ${c.question}`).join('\n');
  const failures = o.hardFailures.length ? o.hardFailures.map((f, i) => `${i + 1}. ${f}`).join('\n') : 'The channel lists none: the scores and the rights screen decide.';
  return [
    `# Gate: ${JUDGE_GATE_LABELS.COMMISSION} — ${o.label}`,
    `Story: "${o.project.title}" — ${o.project.topic}${o.channel ? ` · channel ${o.channel}` : ''}`,
    '',
    `# Criteria ${o.rubric.version} (score each from 0 to 10)`,
    `What you are shown: ${o.rubric.artifact}`,
    criteria,
    '',
    '# Hard failures (flag one by its number only when the dossier shows that it applies)',
    failures,
    '',
    '# The story',
    o.digest,
    '',
    '# Answer',
    'One score per criterion key above; the hard failures that apply (by number, with their evidence); the rights screen; resolvable, with the further round\'s brief in moreResearch when it is; a one-paragraph summary a person reads in the activity log.',
  ].join('\n');
}
