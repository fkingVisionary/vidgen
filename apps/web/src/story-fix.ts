import { stepPrice, type QualityReport, type StoryView } from '@docengine/core';

/**
 * What a failed story step offers first (KI-974). A failed job's Retry reads its saved answers again: right when the
 * service was down, out of credit or a money ceiling stopped it, since nothing already paid for is asked twice. But
 * where the answers themselves failed the studio's check, the same answers fail it again, however often Retry is
 * tapped. There the first button asks for new ones, with what the check found.
 */

/** The most a brief may hold: StoryJobInput.notes, ReviseArchitectureInput.brief and ReviseScriptInput.brief alike. */
export const BRIEF_CHARS = 5000;

export interface Brief {
  text: string;
  /** The findings it names, each one whole. */
  sent: string[];
  /** How many more it had no room for. */
  left: number;
}

/**
 * A brief naming as many findings as it has room for, each one whole: half a finding would send the writer after the
 * wrong thing. What is left out is counted, in the brief itself and for the page. Null when it can name none.
 */
export function wholeBrief(lead: string, findings: readonly string[], max = BRIEF_CHARS): Brief | null {
  const all = [...new Set(findings.map((f) => f.trim()).filter(Boolean))];
  const textOf = (sent: readonly string[]) => {
    const left = all.length - sent.length;
    const rest = left ? `\n(${left} more ${left === 1 ? 'finding' : 'findings'} left out here for room.)` : '';
    return `${lead}${sent.map((f) => `\n- ${f}`).join('')}${rest}`;
  };
  let sent: string[] = [];
  for (const f of all) if (textOf([...sent, f]).length <= max) sent = [...sent, f];
  return sent.length ? { text: textOf(sent), sent, left: all.length - sent.length } : null;
}

/** The failed checks of a saved report, one line each. */
export const failedChecks = (report: QualityReport | null | undefined): string[] =>
  (report?.checks ?? []).filter((c) => c.status === 'FAIL').map((c) => `${c.label}: ${c.detail}`);

const GATE_FAILED = /quality gate failed: ([\s\S]*)$/;
const SAVED_AS = /\. (?:Pack|Architecture) v(\d+) saved as DRAFT/;

/** What the first button of a failed story step does. */
export type StoryFix =
  /** Today's Retry: it takes up the answers already paid for. Also when the failure cannot be read. */
  | { main: 'RETRY' }
  /**
   * The stories found failed their check: look again, told what failed and what was asked for the last time.
   * `askedUnread`: another version of the stories is open on the page, so what was asked for is not in the brief.
   */
  | { main: 'MINE_AGAIN'; findings: string[]; brief: Brief; askedUnread: boolean }
  /** The structure failed its check: its saved draft is corrected, told what failed. */
  | { main: 'CORRECT'; findings: string[]; brief: Brief; baseVersion: number };

export const MINE_LEAD =
  'The stories found last time failed these checks. Look again, so that every one of them passes:';
export const CORRECT_LEAD =
  'This version failed the checks below. Correct each one, and change nothing else than they need:';
const ASKED = 'What was asked for last time still holds: ';
/** The lines wholeBrief adds under its lead: a check by its label, or how many were left out. */
const LISTED = /^(?:- .+?(?:: | \()|\(\d+ more findings? left out here for room\.\)$)/;

/**
 * What a person asked for in the note of the step that failed: the note without what this page wrote into it after an
 * earlier failure, so a second failure does not carry the first one's checks along.
 */
export function askedIn(note: string | null | undefined): string {
  const lines = (note ?? '').split('\n');
  const at = lines.findIndex((l) => l === MINE_LEAD || l === CORRECT_LEAD);
  if (at >= 0) {
    let end = at + 1;
    while (end < lines.length && LISTED.test(lines[end]!)) end++;
    lines.splice(at, end - at);
  }
  const text = lines.join('\n').trim();
  return text.startsWith(ASKED) ? text.slice(ASKED.length).trim() : text;
}

/**
 * The brief for new answers: first what was asked for the last time, whole, then as many failed checks as fit. A new
 * search starts from nothing, so what is not said here is forgotten, and the owner would pay for the wrong stories.
 */
function againBrief(lead: string, findings: readonly string[], asked: string): Brief | null {
  const brief = wholeBrief(asked ? `${ASKED}${asked}\n\n${lead}` : lead, findings);
  if (brief || !asked) return brief;
  // Their own words fill the note: they go alone, and the page says that no check is in it.
  return findings.length ? { text: asked.slice(0, BRIEF_CHARS), sent: [], left: findings.length } : null;
}

/**
 * Which button a failed story step shows first, from what its newest failed job says and what it saved.
 * `error`: that job's error. The checks are read from the saved version's report; where another version is open on the
 * page, from the error, which holds the same list (its first 4,000 characters: a list cut there loses its last piece).
 */
export function storyFix(
  failedFrom: string | null | undefined,
  error: string | null | undefined,
  v: Pick<StoryView, 'packs' | 'pack' | 'architectures' | 'architecture' | 'editorial'>,
): StoryFix {
  const said = GATE_FAILED.exec(error ?? '')?.[1];
  if (said === undefined) return { main: 'RETRY' };
  const mining = failedFrom === 'STORY_MINING';
  if (!mining && failedFrom !== 'STORY_ARCHITECTING') return { main: 'RETRY' };

  const saved = SAVED_AS.exec(said);
  const [newest, shown] = mining ? [v.packs[0], v.pack] : [v.architectures[0], v.architecture];
  // The draft this failure saved: the page may still hold the versions from before it.
  const draft = newest?.status === 'DRAFT' && (!saved || Number(saved[1]) === newest.version) ? newest : null;
  const list = saved ? said.slice(0, saved.index) : said.slice(0, Math.max(0, said.lastIndexOf('; ')));
  const own = draft && shown?.version === draft.version ? shown : null;
  const ofReport = failedChecks(own?.qualityReport);
  const findings = ofReport.length ? ofReport : [list].filter(Boolean);

  const brief = againBrief(mining ? MINE_LEAD : CORRECT_LEAD, findings, askedIn(own?.notes));
  if (!brief) return { main: 'RETRY' };
  if (mining) return { main: 'MINE_AGAIN', findings, brief, askedUnread: !own };
  // Only a draft of the current stories can be corrected, as the server has it: else what is offered is what works.
  const ofPack = v.architectures[0]?.packVersion === v.packs[0]?.version;
  if (!draft || !ofPack || !v.editorial.revise.allowed) return { main: 'RETRY' };
  return { main: 'CORRECT', findings, brief, baseVersion: draft.version };
}

export const STORY_FIX_WORDS = {
  /** Above the list, where the check is what failed. */
  why: {
    MINE_AGAIN: 'The stories found did not pass the studio’s own check:',
    CORRECT: 'The story’s structure did not pass the studio’s own check:',
  },
  mineAgain: `Look for the story again (${stepPrice('STORY_MINING')})`,
  mineAsk:
    'Look for the story again? New stories are asked for, with your note below. ' +
    `It costs ${stepPrice('STORY_MINING')}.`,
  correct: `Have it corrected (${stepPrice('STORY_ARCHITECTURE')})`,
  correctAsk: (version: number) =>
    `Have the structure corrected? Version ${version} is corrected where its check failed and saved as a new ` +
    `version. It costs ${stepPrice('STORY_ARCHITECTURE')}.`,
  /**
   * The second look. It is asked first as well: saved answers of an older version of the studio are thrown away and
   * asked for again, and a structure that passes goes on to its last step. Both are paid.
   */
  again: 'Check the same answers again',
  againAsk: {
    MINE_AGAIN:
      'Check the same answers again? This is free, unless the studio was updated since they were found: then the ' +
      `whole search starts again, for ${stepPrice('STORY_MINING')}.`,
    CORRECT:
      'Check the same answers again? The check itself is free. If the structure passes now, its last step is paid; ' +
      `if the studio was updated since, the whole step starts again, for ${stepPrice('STORY_ARCHITECTURE')}.`,
  },
  againNote: 'Checking the same answers again helps only when the rules, or your own choices, changed since.',
  /** Said when the note could not name them all; the new answers go through every check again. */
  left: (b: Pick<Brief, 'sent' | 'left'>): string | null => {
    if (!b.left) return null;
    if (!b.sent.length) return 'The note is full with what was asked for last time: the failed checks are not in it.';
    return (
      `The note has room for ${b.sent.length} of the ${b.sent.length + b.left} failed checks. ` +
      `The other ${b.left} ${b.left === 1 ? 'is' : 'are'} left for the next check.`
    );
  },
  /** Said by the note where what was asked for the last time could not be read. */
  askedUnread:
    'Another version of the stories is open on this page, so anything you asked for in the last search is not in the ' +
    'note. Open the newest version above to have it filled in, or write it here again.',
} as const;
