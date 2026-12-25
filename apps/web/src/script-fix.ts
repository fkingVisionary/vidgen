import {
  stepPrice,
  type PricedStep,
  type ProjectDetailView,
  type QualityCheck,
  type ScriptEditorialActions,
  type ScriptVersionView,
} from '@docengine/core';
import { wholeBrief, type Brief } from './story-fix.ts';

/**
 * The one-tap fix for a script whose checks failed (KI-974), as the storyboard has (storyboard-fix.ts): the page said
 * what stops the approval and left the owner to write it out again in a box, or, on the presenter's lines, with nothing
 * that worked. It sends the revision the page already makes, with what the checks found as its brief. Where all that is
 * missing is a fact check, it asks for that instead: writing again would change words nobody asked to change.
 */
export type ScriptFix =
  | { does: 'FACT_CHECK' }
  /**
   * `sections`: the ones to write again, the others copied; none named, the whole script is. `factChecks`: how many
   * failed checks wait for a fact check, not in the brief: no writing settles them.
   */
  | { does: 'REVISE'; brief: Brief; sections: number[]; factChecks: number };

/** The checks only a fact check settles, whatever the words are: nobody has checked the version, or a part of it. */
const NEVER_CHECKED: readonly string[] = ['fact_checked', 'episode.fact-checked'];
/** How a critical fact issue whose words were changed since ends (modules/script rules.ts, FACT_RECHECK_REQUIRED). */
const RECHECK = /; run a fact check of this version before approval/g;
/** Where a finding of a story's script names its block ("Block 3.2: …"): its section is the first number. */
const BLOCK = /(?:^|; )Block (\d+)\.\d+/g;

function factCheckSettles(c: QualityCheck): boolean {
  if (NEVER_CHECKED.includes(c.id)) return true;
  // Every one of its findings, and there are some: one whose words are still spoken needs writing.
  return c.id === 'fact_check' && !!c.metric && (c.detail.match(RECHECK) ?? []).length === c.metric;
}

/** The sections a stored check says it fails in: an optional field, so read as it comes. */
function storedSections(c: QualityCheck): number[] {
  const { sections } = c as { sections?: unknown };
  return Array.isArray(sections) ? sections.filter((n): n is number => Number.isInteger(n)) : [];
}

/**
 * The sections a failed check is about, or null where that cannot be told: it is about the whole script, a finding
 * names no block, or the check lists only some of what it found ("(+3 more)": its `metric` counts them all).
 */
function sectionsOf(c: QualityCheck, known: readonly number[]): number[] | null {
  const stored = storedSections(c);
  if (stored.length) return stored.every((n) => known.includes(n)) ? stored : null;
  const named = [...c.detail.matchAll(BLOCK)].map((m) => Number(m[1]));
  return named.length > 0 && named.length === c.metric && named.every((n) => known.includes(n)) ? named : null;
}

const list = (ns: readonly number[]): string =>
  ns.length > 1 ? `sections ${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}` : `section ${ns[0]}`;
const unique = (ns: readonly number[]): number[] => [...new Set(ns)].sort((a, b) => a - b);

/** The line of the brief for a failed check. One that names no block says its sections, where they are stored. */
function lineOf(c: QualityCheck): string {
  const stored = unique(storedSections(c));
  return `${c.label}${stored.length ? ` (${list(stored)})` : ''}: ${c.detail}`;
}

const LEAD = (version: number) =>
  `The checks of v${version} found what is listed below. Fix every one of them, and change nothing else than they ` +
  'need. Where a line ends with “(+N more)”, look for the rest of that kind too.';

/** The fix for the shown version's failed checks; null when none failed, or when what would settle them is refused. */
export function scriptFix(
  s: Pick<ScriptVersionView, 'version' | 'qualityReport' | 'sections'>,
  can: Pick<ScriptEditorialActions, 'revise' | 'factCheck'>,
): ScriptFix | null {
  const failed = (s.qualityReport?.checks ?? []).filter((c) => c.status === 'FAIL');
  if (!failed.length) return null;
  const toWrite = failed.filter((c) => !factCheckSettles(c));
  if (!toWrite.length) return can.factCheck.allowed ? { does: 'FACT_CHECK' } : null;
  if (!can.revise.allowed) return null;
  const brief = wholeBrief(LEAD(s.version), toWrite.map(lineOf));
  if (!brief) return null;
  // Only what the brief names is written again: a section whose finding had no room is left as it is until the next.
  const known = s.sections.flatMap((x) => (x.sequenceNumber === null ? [] : [x.sequenceNumber]));
  const named = toWrite.filter((c) => brief.sent.includes(lineOf(c).trim())).map((c) => sectionsOf(c, known));
  const sections = named.some((x) => x === null) ? [] : unique(named.flatMap((x) => x ?? []));
  return { does: 'REVISE', brief, sections, factChecks: failed.length - toWrite.length };
}

/**
 * Are the lines recorded already? A new version of a script has all of its lines recorded again, those it did not
 * change among them (KI-517), so the owner is told before the tap.
 */
export const recordedAgain = (p: Pick<ProjectDetailView, 'narration'>): string | null =>
  p.narration?.full
    ? 'The lines are already recorded: once you approve the new version, all of them are recorded again.'
    : null;

/** Asked before one section is written again by hand: the studio reckons a whole script, and one section is less. */
export const sectionAsk = (section: number): string =>
  `Rewrite section ${section}? It costs less than the whole script, which is ${stepPrice('SCRIPT')}.`;

export interface ScriptFixWords {
  button: string;
  question: string;
  /** Said under the button: what this one request leaves for the next version. */
  note: string | null;
}

/** The button on the presenter's lines, whatever it does: the episode's own page names it (episode-hold.ts). */
const FRAME_BUTTON = 'Fix what the checks found';

/** The fix in the page's words. A story's button says how many of the failed checks the page lists the brief names. */
export function scriptFixWords(
  fix: ScriptFix,
  version: number,
  frame: boolean,
  recorded: string | null,
): ScriptFixWords {
  const words = (label: string, step: PricedStep, what: string, note: string | null): ScriptFixWords => ({
    button: `${frame ? FRAME_BUTTON : label} (${stepPrice(step)})`,
    question:
      `${frame ? FRAME_BUTTON : label}? ${what} It costs ${stepPrice(step)}, this step’s usual cost.` +
      (recorded ? ` ${recorded}` : ''),
    note,
  });
  if (fix.does === 'FACT_CHECK') {
    const what = `The facts of v${version} are checked. Its words stay as they are unless the check corrects one.`;
    return words('Have the facts checked', 'FACT_CHECK', what, null);
  }
  const { sections, brief } = fix;
  const [n, left] = [brief.sent.length, brief.left];
  const listed = n + left + fix.factChecks;
  const fixed = listed > n ? `${n} of these ${listed}` : n === 1 ? 'this' : `these ${n}`;
  const what = sections.length
    ? `${list(sections).replace(/^s/, 'S')} of v${version} ${sections.length === 1 ? 'is' : 'are'} written again, ` +
      'and the rest is kept, as a new version.'
    : `The whole of v${version} is written again, as a new version.`;
  const notes = [
    left &&
      `One request has room for ${n} of the ${n + left}. ` +
        `The other ${left} ${left === 1 ? 'waits' : 'wait'} for the next version.`,
    fix.factChecks > 0 && 'A fact check is due too. If the new version still needs one, its button is here then.',
  ].filter(Boolean);
  return words(`Have ${fixed} fixed`, 'SCRIPT', what, notes.join(' ') || null);
}
