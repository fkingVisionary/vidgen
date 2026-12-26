import {
  OWNER_HOLD_WORDS,
  checkFindings,
  stepPrice,
  titleSection,
  type PricedStep,
  type ProjectDetailView,
  type QualityCheck,
  type ScriptEditorialActions,
  type ScriptVersionView,
  type ScriptView,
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
  | {
      does: 'REVISE';
      brief: Brief;
      /** The brief counts findings: a failed check whole had no room in it. Otherwise it counts failed checks. */
      byFinding: boolean;
      /** The ones to write again, the others copied; none named, the whole script is. */
      sections: number[];
      /** How many failed checks are not in the brief at all: only a fact check settles them. */
      factChecks: number;
      /** Something found waits for a fact check, whole checks or a part of one. */
      factCheckDue: boolean;
    };

/** One thing a check found: `said` is whole, in the check's own words. */
interface Finding {
  check: QualityCheck;
  said: string;
  /** " (sections 2 and 4)", where the check says its sections and the finding does not. */
  where: string;
  /** The sections to write again for it; null: it is about the whole script, or that cannot be told. */
  sections: number[] | null;
  /** It holds more than one finding, and which words are whose cannot be told: its end speaks for the last one only. */
  several: boolean;
}

/** The checks only a fact check settles, whatever the words are: nobody has checked the version, or a part of it. */
const NEVER_CHECKED: readonly string[] = ['fact_checked', 'episode.fact-checked'];
/**
 * How a critical fact issue whose words were changed since ends, by the check it is in: a story's (modules/script
 * rules.ts, FACT_RECHECK_REQUIRED), and the presenter's, which names the version it was found in (carry.ts there).
 */
const RECHECK: Readonly<Record<string, RegExp>> = {
  fact_check: /; run a fact check of this version before approval$/,
  'episode.fact-check': / \(open: found in v\d+; the narration changed and has not been fact-checked since\)$/,
};
/** Where a finding begins in a check's text: "Block 3.2: …", "Section 3 (T1), …", a fact issue's "3.1: …". */
const NEXT = /; (?=Block \d+\.\d+|Section \d+ \(|\d+\.\d+: )/;
/** The section a finding begins by naming. */
const SECTION = /^(?:Block (\d+)\.\d+|Section (\d+) \(|(\d+)\.\d+: )/;
/** The end of a list that is cut. */
const CUT = /\(\+\d+ more\)$/;

const list = (ns: readonly number[]): string =>
  ns.length > 1 ? `sections ${ns.slice(0, -1).join(', ')} and ${ns.at(-1)}` : `section ${ns[0]}`;
const unique = (ns: readonly number[]): number[] => [...new Set(ns)].sort((a, b) => a - b);

/** The sections a stored check says it fails in: an optional field, so read as it comes. */
function storedSections(c: QualityCheck): number[] {
  const { sections } = c as { sections?: unknown };
  return Array.isArray(sections) ? unique(sections.filter((n): n is number => Number.isInteger(n))) : [];
}

/**
 * The findings a check's text lists, each whole; null where the text cannot be taken apart: it lists only some of them,
 * or the pieces are not as many as the check counted (its `metric`), so that one of them could be half a finding.
 */
function listed(c: QualityCheck): string[] | null {
  if (CUT.test(c.detail)) return null;
  if (c.metric === 1) return [c.detail];
  for (const by of [NEXT, '; ']) {
    const parts = c.detail.split(by);
    if (parts.length === c.metric) return parts;
  }
  return null;
}

/** What a failed check found, one by one where that can be told. `known`: the script's own sections. */
function findingsOf(c: QualityCheck, known: readonly number[]): Finding[] {
  const at = (ns: readonly number[]) => (ns.length && ns.every((n) => known.includes(n)) ? unique(ns) : null);
  const one = (said: string, n: number | null): Finding =>
    ({ check: c, said, where: '', sections: n === null ? null : at([n]), several: false });
  // A story's script says what failed it: the warnings in the same check's text are left alone.
  const saved = checkFindings(c);
  if (saved) return saved.map((f) => one(f.detail, f.section));
  const stored = storedSections(c);
  const whole = (said: string, several = false): Finding =>
    ({ check: c, said, where: stored.length ? ` (${list(stored)})` : '', sections: at(stored), several });
  const found = (listed(c) ?? []).flatMap((said): Finding[] => {
    const m = SECTION.exec(said);
    if (!m) return [whole(said)];
    const n = Number(m[1] ?? m[2] ?? m[3]);
    // The sections a check names are those of what fails it: what it found elsewhere is a remark.
    return stored.length && !stored.includes(n) ? [] : [one(said, n)];
  });
  return found.length ? found : [whole(c.detail, (c.metric ?? 1) > 1)];
}

/** Nobody checked the facts, or its words were changed since: a fact check settles it, and no writing does. */
const factCheckSettles = (f: Finding): boolean =>
  NEVER_CHECKED.includes(f.check.id) || (!f.several && !!RECHECK[f.check.id]?.test(f.said));

const lineOf = (fs: readonly Finding[]): string =>
  `${fs[0]!.check.label}${fs.find((f) => f.where)?.where ?? ''}: ${fs.map((f) => f.said).join('; ')}`;

function lead(version: number, fs: readonly Finding[]): string {
  const cut = ' Where a line ends with “(+N more)”, look for the rest of that kind too.';
  const all = 'Fix every one of them, and change nothing else than they need.';
  return `The checks of v${version} found what is listed below. ${all}${fs.some((f) => CUT.test(f.said)) ? cut : ''}`;
}

/**
 * The brief for what is to be written again, and which findings it names: a line for each failed check, as the page
 * lists them, or, where one has no room whole, a line for each finding, so that a long check is begun rather than left
 * out every time. A finding too long for any brief is named by its check and its sections.
 */
function briefOf(
  version: number,
  fs: readonly Finding[],
): { brief: Brief; byFinding: boolean; sent: readonly Finding[] } | null {
  const start = lead(version, fs);
  const checks = [...new Set(fs.map((f) => f.check))].map((c) => lineOf(fs.filter((f) => f.check === c)));
  const all = wholeBrief(start, checks);
  if (all && !all.left) return { brief: all, byFinding: false, sent: fs };
  const lines = fs.map((f) => {
    const line = lineOf([f]).trim();
    const sections = f.sections ? list(f.sections) : 'the whole script';
    const named = `${f.check.label}: more was found than this note can hold. Read ${sections} for it.`;
    return { f, line: wholeBrief(start, [line]) ? line : named };
  });
  const some = wholeBrief(start, lines.map((x) => x.line));
  const sent = lines.filter((x) => some?.sent.includes(x.line)).map((x) => x.f);
  return some && { brief: some, byFinding: true, sent };
}

/** The parts of a script version its fix is made of. */
type Checked = Pick<ScriptVersionView, 'version' | 'qualityReport' | 'sections' | 'content'>;

/** What the failed checks of a version found, and the section that is the episode's title (null: there is none). */
function foundIn(s: Omit<Checked, 'version'>): { all: Finding[]; found: Finding[]; title: number | null } {
  const failed = (s.qualityReport?.checks ?? []).filter((c) => c.status === 'FAIL');
  if (!failed.length) return { all: [], found: [], title: null };
  const known = s.sections.flatMap((x) => (x.sequenceNumber === null ? [] : [x.sequenceNumber]));
  const title = titleSection(s.content);
  const all = failed.flatMap((c) => findingsOf(c, known));
  // No writer changes the title, and a fact check leaves a fault in words that stay: what was found of it is not sent.
  const ofTitle = (f: Finding) => !factCheckSettles(f) && !!f.sections && f.sections.every((n) => n === title);
  return { all, found: all.filter((f) => !ofTitle(f)), title };
}

/**
 * All that the checks found is in the episode's title: nothing on the presenter's own page settles it, so it has no
 * button and the page says what does (TITLE_FAULT).
 */
export function onlyTitleFault(s: Omit<Checked, 'version'>): boolean {
  const { all, found } = foundIn(s);
  return all.length > 0 && !found.length;
}

/** The fix for the shown version's failed checks; null when none failed, or when what would settle them is refused. */
export function scriptFix(
  s: Checked,
  can: Pick<ScriptEditorialActions, 'revise' | 'factCheck'>,
): ScriptFix | null {
  const { found, title } = foundIn(s);
  if (!found.length) return null;
  const toWrite = found.filter((f) => !factCheckSettles(f));
  if (!toWrite.length) return can.factCheck.allowed ? { does: 'FACT_CHECK' } : null;
  if (!can.revise.allowed) return null;
  const made = briefOf(s.version, toWrite);
  if (!made) return null;
  const { brief, byFinding, sent } = made;
  // Only what the brief names is written again: a section whose finding had no room is left as it is until the next.
  const whole = sent.some((f) => f.sections === null);
  return {
    does: 'REVISE',
    brief,
    byFinding,
    sections: whole ? [] : unique(sent.flatMap((f) => f.sections ?? [])).filter((n) => n !== title),
    factChecks: new Set(found.map((f) => f.check)).size - new Set(toWrite.map((f) => f.check)).size,
    factCheckDue: toWrite.length < found.length,
  };
}

/**
 * Are the lines recorded already? A new version of a script has all of its lines recorded again, those it did not
 * change among them (KI-517), so the owner is told before the tap.
 */
export const recordedAgain = (p: Pick<ProjectDetailView, 'narration'>): string | null =>
  p.narration?.full
    ? 'The lines are already recorded: once you approve the new version, all of them are recorded again.'
    : null;

/**
 * What the page says once the script is approved. For a part of an episode the next step under it says the rest
 * (KI-975): its episode may first settle the running order, so its narration is not always what comes next.
 */
export const scriptApproved = (kind: ProjectDetailView['kind']): string =>
  kind === 'FILM'
    ? 'Script approved. Nothing starts by itself: its narration is the next step, on the Voice page.'
    : 'Script approved.';

/** Said before the tap where the newest version is approved: asking for another gives that approval up (KI-974). */
export const approvalGoes = (v: Pick<ScriptView, 'scripts'>): string =>
  v.scripts[0]?.status === 'APPROVED'
    ? ' The script is approved now: the new version goes back to review and needs your approval again.'
    : '';

/** Asked before one section is written again by hand: the studio reckons a whole script, and one section is less. */
export const sectionAsk = (section: number, v: Pick<ScriptView, 'scripts'>): string =>
  `Rewrite section ${section}? It costs less than the whole script, which is ${stepPrice('SCRIPT')}.${approvalGoes(v)}`;

/** Said in place of the button on the presenter's first section where it is the episode's title. */
export const TITLE_LINE = 'This is the episode’s title, read word for word: it is not written again on its own.';

/**
 * Said in the approval box where the title is all the checks found something in. New lines are written from nothing:
 * they carry no finding of these over, as every version made from these would (modules/script carry.ts). They open on
 * the same title, though: it is the episode's, and is only checked once more, for the price of all of them.
 */
export const TITLE_FAULT =
  'What the checks found is in the episode’s title, which is read word for word, so no button here can fix it. ' +
  'The title stays as it is: new lines only have it checked once more, and cost as much as a whole new script. ' +
  'If you see nothing wrong in the title, have that looked into before you pay. ' +
  `For new lines, reject these, then tap “${OWNER_HOLD_WORDS.choice.writeAgain}” on the episode’s page, ` +
  'which says the price.';

export interface ScriptFixWords {
  button: string;
  question: string;
  /** Said under the button: what this one request leaves for the next version. */
  note: string | null;
}

/** The button on the presenter's lines, whatever it does: the episode's own page names it (episode-hold.ts). */
const FRAME_BUTTON = 'Fix what the checks found';

/**
 * The fix in the page's words. A story's button says how many of the failed checks the page lists the brief names, or,
 * where a check had to be taken apart for room, how many of the findings.
 */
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
  const { sections, brief, byFinding } = fix;
  const [n, left] = [brief.sent.length, brief.left];
  const listed = n + left + fix.factChecks;
  const checks = listed > n ? `${n} of these ${listed}` : n === 1 ? 'this' : `these ${n}`;
  const fixed = byFinding && n + left > 1 ? `${left ? `${n} of the ${n + left}` : `the ${n}`} findings` : checks;
  const what = sections.length
    ? `${list(sections).replace(/^s/, 'S')} of v${version} ${sections.length === 1 ? 'is' : 'are'} written again, ` +
      'and the rest is kept, as a new version.'
    : `The whole of v${version} is written again, as a new version.`;
  const notes = [
    left &&
      `One request has room for ${n} of the ${n + left} findings. ` +
        `The other ${left} ${left === 1 ? 'waits' : 'wait'} for the next version.`,
    fix.factCheckDue && 'A fact check is due too. If the new version still needs one, its button is here then.',
  ].filter(Boolean);
  return words(`Have ${fixed} fixed`, 'SCRIPT', what, notes.join(' ') || null);
}
