import type { CoherenceIssue } from '@docengine/core';
import { idsIn, type DossierDraft, type DraftClaim } from './draft.ts';
import { oneLine } from './prompts.ts';
import type { ReviewOutput } from './schemas.ts';

/** What the review of a dossier leaves behind: its fixes applied, its open remarks carried on, and what to ask it. */

/** How much of the reviewer's reason goes into a claim's notes. */
const REASON_MAX = 300;

/** Where nothing was done about an issue. The gate and the page take every other word than "Applied" as open. */
const LEFT = 'Left for human review';
const FOR_YOU = 'For you to decide';

/** The review could not run: said to the person who decides, and nothing is changed. */
export const reviewUnavailable = (why: string): CoherenceIssue => ({
  severity: 'MAJOR',
  description: `Automated coherence review unavailable: ${why}`,
  claimKeys: [],
  resolution: LEFT,
});

/**
 * Applies the review's constrained fixes to the draft; every issue is reported with what was done. `personReviews`: a
 * person decides on this research (computeQualityReport), so what is left open is put to them.
 *
 * KI-995: a contradiction names both claims, and its one fix used to change both: the claim the records prove was
 * removed with the wrong one. A fix now changes the claims it names (appliesTo). Where it names none and the issue is
 * about several, only a fix that makes them less certain goes to all; any other marks them to be checked.
 */
export function applyReview(draft: DossierDraft, output: ReviewOutput, personReviews: boolean): CoherenceIssue[] {
  const known = new Set(draft.claims.map((c) => c.key));
  const claimIds = idsIn('claim', known);
  return output.issues.map((issue) => {
    const claimKeys = [...new Set(issue.claimKeys.flatMap(claimIds))];
    const left = { severity: issue.severity, description: issue.description, claimKeys };
    const claims = draft.claims.filter((c) => claimKeys.includes(c.key));
    const open = issue.severity === 'CRITICAL' && personReviews ? FOR_YOU : LEFT;
    if (!claims.length) {
      // An earlier fix of this review removed every claim it is about.
      const gone = claimKeys.filter((k) => known.has(k));
      return { ...left, resolution: gone.length ? `Applied: ${gone.join(', ')} was removed already` : open };
    }
    const only = (issue.fix.appliesTo ?? []).flatMap(claimIds);
    const chosen = claims.filter((c) => only.includes(c.key));
    return { ...left, resolution: applyFix(draft, issue.fix, chosen, claims) ?? open };
  });
}

type Fix = ReviewOutput['issues'][number]['fix'];

/** Applies one fix to the claims it is for; null: there was nothing to apply. */
function applyFix(draft: DossierDraft, f: Fix, chosen: DraftClaim[], named: DraftClaim[]): string | null {
  const targets = chosen.length ? chosen : named;
  const reason = f.rationale.trim() ? ` (${f.rationale.trim()})` : '';
  const keys = targets.map((t) => t.key).join(', ');
  const whose = targets.length < named.length ? ` of ${keys}` : '';
  const flag = () => {
    for (const t of targets) t.needsVerification = true;
  };
  const newVerdict = f.action === 'SET_VERDICT' && f.verdict && f.verdict !== 'DISPUTED';
  const changesFact = f.action === 'REMOVE_CLAIM' || newVerdict;
  if (changesFact && !chosen.length && named.length > 1) {
    flag();
    const wanted = f.action === 'REMOVE_CLAIM' ? 'remove' : `verdict ${f.verdict}`;
    return `Applied: flagged for verification: ${keys}; which of them to change was not said (${wanted})${reason}`;
  }
  switch (f.action) {
    case 'SET_VERDICT':
      if (!f.verdict) return null;
      for (const t of targets) {
        t.verdict = f.verdict;
        t.notes = withReason(t, f.rationale);
      }
      return `Applied: verdict${whose} → ${f.verdict}${reason}`;
    case 'SET_CONFIDENCE':
      if (!f.confidence) return null;
      for (const t of targets) t.confidence = f.confidence;
      return `Applied: confidence${whose} → ${f.confidence}${reason}`;
    case 'SET_NEEDS_VERIFICATION':
      flag();
      return `Applied: flagged for verification${whose && `: ${keys}`}${reason}`;
    case 'REMOVE_CLAIM':
      draft.claims = draft.claims.filter((c) => !targets.includes(c));
      return `Applied: removed ${keys}${reason}`;
    case 'NONE':
      return null;
  }
}

/**
 * KI-995: a claim's notes with the reviewer's reason for its new verdict. The gate asks for the reason of a dispute
 * there; where the reviewer gave none, the evidence against the claim is named instead (normalizeDraft), if it has any.
 */
function withReason(c: DraftClaim, rationale: string): string {
  const why = oneLine(rationale, REASON_MAX);
  if (why) return [c.notes, `Reviewer: ${why}`].filter(Boolean).join(' ');
  if (c.notes || c.verdict !== 'DISPUTED') return c.notes;
  return c.citations.some((x) => x.stance === 'CONTRADICTS') ? '' : 'Marked as disputed in review';
}

/** Whether nothing was done about an issue. */
const isOpen = (i: CoherenceIssue) => !i.resolution.startsWith('Applied');

/**
 * KI-995: what the review left open, as open questions of the dossier, first. The summary goes to the story's writer
 * whole, so a remark about it that stayed in the report alone was lost exactly where it matters. Critical remarks, and
 * major ones that no claim carries (about the summary or a section, which no fix can change).
 */
export function openRemarks(
  draft: DossierDraft,
  issues: readonly CoherenceIssue[],
): DossierDraft['content']['openQuestions'] {
  const keys = new Set(draft.claims.map((c) => c.key));
  return issues
    .filter((i) => isOpen(i) && (i.severity === 'CRITICAL' || (i.severity === 'MAJOR' && !i.claimKeys.length)))
    .map((i) => ({
      question: i.description,
      whyUnresolved: 'The fact review raised this and could not settle it: never state it as settled',
      whatWouldResolveIt: 'A person who looks at the sources, or a source that settles it',
      claimKeys: i.claimKeys.filter((k) => keys.has(k)),
    }));
}

/** A claim that says a person did it, or was found to have. */
const SAYS_DID_IT = /\b(?:convicted|guilty|stole|killed)\b/i;
/** The same in a quotation, in any of its forms: where one is there, the quotation speaks for the claim. */
const QUOTE_SAYS_DID_IT = /\b(?:convict|guilt|stole|steal|theft|thie[fv]|kill|murder)/i;
/** A quotation that says less than that, or the opposite. */
const QUOTE_SAYS_LESS = /\b(?:not guilty|acquitted|cleared|overturned|suspected|accused|alleged(?:ly)?)\b/i;
/** A claim that already says it with care, or says that it was not so. */
const SAID_WITH_CARE =
  /\b(?:not|never|nobody|no one|without|wrongly|suspected|accused|alleged(?:ly)?|acquitted|cleared|overturned)\b/i;

/**
 * KI-995: what to ask the reviewer about by name: a claim that says a person was convicted, is guilty, stole or killed,
 * where none of the quotations for it says so and one says acquitted, suspected or the like. It changes no verdict: the
 * words of a quotation are a reason to look, not proof (a good paraphrase or a page in another language is not asked).
 */
export function quoteQuestions(claims: readonly DraftClaim[]): string[] {
  return claims.flatMap((c) => {
    if (!SAYS_DID_IT.test(c.statement) || SAID_WITH_CARE.test(c.statement)) return [];
    const quotes = c.citations.filter((x) => x.stance === 'SUPPORTS').map((x) => x.quote);
    if (quotes.some((q) => QUOTE_SAYS_DID_IT.test(q.replace(/\bnot guilty\b/gi, '')))) return [];
    const less = quotes.map((q) => QUOTE_SAYS_LESS.exec(q)?.[0]).find(Boolean);
    return less ? [`${c.key}: the quotation says "${less.toLowerCase()}"; is the claim right?`] : [];
  });
}
