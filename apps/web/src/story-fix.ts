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
  /** The stories found failed their check: look again, told what failed. */
  | { main: 'MINE_AGAIN'; findings: string[]; brief: Brief }
  /** The structure failed its check: its saved draft is corrected, told what failed. */
  | { main: 'CORRECT'; findings: string[]; brief: Brief; baseVersion: number };

export const MINE_LEAD =
  'The stories found last time failed these checks. Look again, so that every one of them passes:';
export const CORRECT_LEAD =
  'This version failed the checks below. Correct each one, and change nothing else than they need:';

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
  const ofReport = draft && shown?.version === draft.version ? failedChecks(shown.qualityReport) : [];
  const findings = ofReport.length ? ofReport : [list].filter(Boolean);

  const brief = wholeBrief(mining ? MINE_LEAD : CORRECT_LEAD, findings);
  if (!brief) return { main: 'RETRY' };
  if (mining) return { main: 'MINE_AGAIN', findings, brief };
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
  /** The second look: free for a mining pass; a structure that passes goes on to its last step, which is paid. */
  again: { MINE_AGAIN: 'Check the same answers again (free)', CORRECT: 'Check the same answers again' },
  againNote: 'Checking the same answers again helps only when the rules, or your own choices, changed since.',
  /** Said when the note could not name them all; the new answers go through every check again. */
  left: (b: Pick<Brief, 'sent' | 'left'>) =>
    b.left
      ? `The note has room for ${b.sent.length} of the ${b.sent.length + b.left} failed checks. ` +
        `The other ${b.left} ${b.left === 1 ? 'is' : 'are'} left for the next check.`
      : null,
} as const;
