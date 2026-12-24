import { EPISODE_FINAL_WORDS, type EpisodeFinalJudgeView, type EpisodeFinalQaView, type EpisodeWaitingView } from '@docengine/core';

/**
 * The Director's and the Judge's sentences in the owner's words (V5). The Director keeps what an episode waits for as
 * its own sentence (EPISODE_DIRECTOR_WAITING's `why`, written for the studio's log: "cut v2 is being assembled", "the
 * frame's 5 parts are rendering (2 done)", "S3 is not yet"); the owner reads it on a phone. Each sentence the
 * Director's watched steps write is said again plainly here, a story named by its title; anything else is cleaned
 * the same way (no version numbers, keys or status names). Pure.
 */

/** Story titles by candidate key (P1…) and by segment key (S1…). */
export type StoryTitles = Readonly<Record<string, string>>;

const KEY = /\b(?:[PSKT][1-9]\d?)\b/g;

/** "S1, S2 and S3" from keys, each by its title when known ("the Hanoi rat bounty"). */
function names(raw: string, titles: StoryTitles): string {
  const keys = raw
    .split(/,\s*|\s+and\s+/)
    .map((k) => k.trim())
    .filter(Boolean);
  const said = keys.map((k) => titles[k] ?? k);
  return said.length <= 1 ? (said[0] ?? '') : `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`;
}
const name = (key: string, titles: StoryTitles) => titles[key] ?? key;
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

type Rule = [RegExp, (m: RegExpMatchArray, titles: StoryTitles) => string];

/** One clause of the Director's sentence, said plainly (null: no rule knows it). */
const RULES: Rule[] = [
  // PRODUCING: the stories' renders, then the presenter's (the frame's) script, narration and parts.
  [/^(\d+) of (\d+) stories are rendered \((.+) (?:is|are) not yet\)$/, (m, t) => `${m[1]} of ${m[2]} stories have their pictures (${names(m[3]!, t)} not yet)`],
  [/^all (\d+) stories are rendered$/, (m) => `All ${m[1]} stories have their pictures`],
  [/^the frame's script for running order v\d+ is being written$/, () => "The presenter's script is being written"],
  [/^the frame's script for running order v\d+ is with the Judge\b.*$/, () => "The Judge is reading the presenter's script"],
  [/^the frame's narration of its earlier script finishes\b.*$/, () => "The presenter's earlier recording is finishing first"],
  [/^the frame's script is being revised$/, () => "The presenter's script is being revised"],
  [/^the frame project is FAILED\b.*$/, () => "The presenter's part stopped: it needs to be tried again"],
  [/^the frame's script v\d+ for running order v\d+ is approved: its narration is under way$/, () => "The presenter's lines are being recorded"],
  [/^(\S+)'s approved narration cannot be found\b.*$/, (m, t) => `${name(m[1]!, t)}'s narration cannot be found yet`],
  [/^the frame's parts whose narration changed are rendering again$/, () => "The presenter's changed parts are being made again"],
  [/^the frame's parts that show (.+) \(rendered again\) are rendering$/, (m, t) => `The presenter's parts around ${names(m[1]!, t)} are being made again`],
  [/^the frame's (\d+) parts are rendering \((\d+) done\)$/, (m) => `The presenter's ${m[1]} parts are being made (${m[2]} done)`],
  // ASSEMBLING and QA.
  [/^the presenter's parts are being rendered\b.*$/, () => "The presenter's parts are being made: the video is put together after"],
  [/^cut v\d+ is being assembled$/, () => 'The video is being put together'],
  [/^an assembly of the episode runs\b.*$/, () => 'The video is being put together'],
  [/^QA reviews cut v\d+$/, () => 'The final check is watching the video'],
  [/^cut v\d+'s QA finished without a report it can read$/, () => 'The final check ended without a report it can read'],
  [/\bno Packager is wired\b/, () => 'The title and thumbnail cannot be made: the studio is not set up for it'],
  [/^the final review needs the Judge\b.*$/, () => 'The Judge is not set up for the final review'],
  // NARRATING.
  [/^(\d+) of (\d+) stories are narrated \((.+) (?:is|are) not yet\)$/, (m, t) => `${m[1]} of ${m[2]} stories are narrated (${names(m[3]!, t)} not yet)`],
  [/^the episode's budget cannot be read$/, () => "The episode's budget cannot be read"],
  [/^(\S+)'s script is being tightened for the runtime$/, (m, t) => `${name(m[1]!, t)}'s script is being shortened to fit the running time`],
  [/^the measured check's \S+ is carried out$/, () => 'The running time is being adjusted'],
  // ORDERING (and the commissioning it waits for).
  [/^a story (?:of running order v\d+ )?has no runtime estimate\b.*$/, () => "Waiting for a story's length"],
  [/^(\S+) has no runtime estimate on its approved script yet$/, (m, t) => `Waiting for ${name(m[1]!, t)}'s length`],
  [/^the running order is not ready to be judged$/, () => 'The running order is being made ready for the Judge'],
  [/^(\d+) (?:story is|stories are) still in research$/, (m) => `${m[1]} ${plural(Number(m[1]), 'story is', 'stories are')} still being researched`],
  // KI-910: a story the budget does not cover yet, with the budget that would start it now (and all those still to start).
  [
    /^the budget does not cover (\S+) "(.+)" yet(?: \(a budget of (\d+(?:\.\d+)?) USD covers it(?:, and (\d+(?:\.\d+)?) USD covers the (\d+) stories still to start)?\))?: (\d+) (?:story is|stories are) still in research$/,
    (m, t) =>
      `There is not enough left in the budget to start “${t[m[1]!] ?? m[2]}” yet${m[3] ? `: it needs to be at least $${m[3]}${m[4] ? `, or $${m[4]} for all ${m[5]} stories still to come` : ''}` : ''}. It waits while ${m[6]} ${plural(Number(m[6]), 'story is', 'stories are')} still being researched`,
  ],
  [/^the repitch is running$/, () => 'More stories are being looked for'],
  [/^(\d+) of (\d+) scripts are approved$/, (m) => `${m[1]} of ${m[2]} scripts are written`],
  [/^every slot is filled$/, () => 'Every story is in'],
  [/^the episode has (\d+) stories: it tells at least (\d+)$/, (m) => `The episode has ${m[1]} ${plural(Number(m[1]), 'story', 'stories')}: it needs at least ${m[2]}`],
];

const capital = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** A sentence no rule knows, cleaned: no versions, keys, codes or status names. */
function cleaned(clause: string, titles: StoryTitles): string {
  return clause
    .replace(/\brunning order v\d+/g, 'the running order')
    .replace(/\bthe the running order/g, 'the running order')
    .replace(/\bcut v\d+'s\b/g, "the video's")
    .replace(/\bcut v\d+/g, 'the video')
    .replace(/\bthe frame project\b/g, "the presenter's part")
    .replace(/\bthe frame's\b/g, "the presenter's")
    .replace(/\bQA\b/g, 'the final check')
    .replace(/\bGate 2\b/g, 'your approval')
    .replace(/\bGate 1\b/g, 'your pick of the stories')
    .replace(/\(KI-\d+\)/g, '')
    .replace(KEY, (k) => titles[k] ?? 'a story')
    .replace(/\b[A-Z]{2,}(?:_[A-Z]+)*\b/g, (w) => w.toLowerCase().replace(/_/g, ' '))
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** The Director's wait sentence in the owner's words (its clauses, joined by "; ", each said plainly). */
export function ownerWaitSentence(why: string, titles: StoryTitles = {}): string {
  const clauses = why
    .split(/;\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
  const said = clauses.map((c) => {
    for (const [re, say] of RULES) {
      const m = c.match(re);
      if (m) return say(m, titles);
    }
    return capital(cleaned(c, titles));
  });
  // A later clause goes on the sentence: its first word lower-cased when it is a plain word (never a story's title).
  return said.map((s, i) => (i === 0 ? capital(s) : /^(?:The|All|Waiting|More|Every)\b/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s)).join('; ');
}

/** The newest kept wait, as the Director wrote it (EPISODE_DIRECTOR_WAITING's data). */
export interface WaitingData {
  status: string;
  why: string;
  idle: boolean;
  since: string | null;
  at: Date;
}

/** Reads the event's data (null: not a wait sentence). */
export function waitingData(data: unknown, at: Date): WaitingData | null {
  const d = (data ?? {}) as Record<string, unknown>;
  if (typeof d.why !== 'string' || typeof d.status !== 'string' || !d.why.trim()) return null;
  return { status: d.status, why: d.why, idle: d.idle === true, since: typeof d.since === 'string' ? d.since : null, at };
}

/**
 * The wait sentence the episode's reads show: only while the episode is not held and its status is the one the
 * sentence was written for; with "nothing has moved for N min" while nothing is in progress.
 */
export function waitingViewOf(e: { status: string; holdReason: string | null }, w: WaitingData | null, titles: StoryTitles, now: Date): EpisodeWaitingView | null {
  if (!w || e.holdReason || e.status !== w.status) return null;
  const sinceDate = w.since && !Number.isNaN(new Date(w.since).getTime()) ? new Date(w.since) : w.at;
  const minutes = w.idle ? Math.max(1, Math.round((now.getTime() - sinceDate.getTime()) / 60_000)) : null;
  const sentence = ownerWaitSentence(w.why, titles);
  return {
    sentence: minutes === null ? sentence : `${sentence}, and ${EPISODE_FINAL_WORDS.idle.replace('{n}', String(minutes))}`,
    why: w.why,
    idle: w.idle,
    idleMinutes: minutes,
    since: sinceDate.toISOString(),
    at: w.at.toISOString(),
  };
}

/** The first sentences of a summary, up to `max` characters (cut at a sentence's end where one falls). */
export function firstSentences(text: string, max = 220): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return end > 40 ? `${cut.slice(0, end + 1)}` : `${cut.slice(0, cut.lastIndexOf(' ')).trim()}…`;
}

/** The Judge's word on the finished episode in one line: "The Judge: ready. <its summary>". */
export function judgeLine(j: { verdict: string; summary: string; score: number | null }): EpisodeFinalJudgeView {
  const verdict = (['PASS', 'SEND_BACK', 'ESCALATE', 'REJECT'] as const).find((v) => v === j.verdict) ?? 'ESCALATE';
  const summary = cleaned(firstSentences(j.summary), {});
  return { verdict, ready: verdict === 'PASS', line: summary ? `${EPISODE_FINAL_WORDS.judge[verdict]} ${capital(summary)}` : EPISODE_FINAL_WORDS.judge[verdict], score: j.score };
}

/**
 * KI-937: the final check's line when all that blocks is its own look at the pictures (it had no price, did not fit
 * the most one check may cost, or did not answer): said as that, never as problems found in the video. An owner who
 * went on to approval without that look reads here that it was not made.
 */
export const FINAL_CHECK_NO_PICTURES = 'The final check did not finish its look at the pictures of the video. Watch all of it before you approve it.';
const PICTURE_CHECKS: readonly string[] = ['vision-review', 'vision-review-budget'];

/** The final check in one line, from its report's findings. */
export function qaLine(r: { hasBlockingErrors: boolean; findings: unknown }): EpisodeFinalQaView {
  const f = (r.findings ?? {}) as { warnings?: unknown; blockingErrors?: unknown };
  const items: unknown[] = Array.isArray(f.blockingErrors) ? f.blockingErrors : [];
  const blocking = items.length;
  const warnings = Array.isArray(f.warnings) ? f.warnings.length : 0;
  const w = EPISODE_FINAL_WORDS.qa;
  if (blocking > 0 && items.every((b) => PICTURE_CHECKS.includes(String((b as { check?: unknown } | null)?.check)))) return { passed: false, line: FINAL_CHECK_NO_PICTURES };
  if (r.hasBlockingErrors || blocking > 0) {
    const n = Math.max(1, blocking);
    return { passed: false, line: w.blocking.replace('{n}', String(n)).replace('{problems}', plural(n, 'problem', 'problems')) };
  }
  if (warnings > 0) return { passed: true, line: w.notes.replace('{n}', String(warnings)).replace('{notes}', plural(warnings, 'note', 'notes')) };
  return { passed: true, line: w.clean };
}
