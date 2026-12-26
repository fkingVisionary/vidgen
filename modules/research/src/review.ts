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
/**
 * KI-995: the claims were only marked, and each keeps its verdict. The gate lets that pass, but no later step makes the
 * check: a critical remark that ends here goes on to the story's writer (openRemarks), and where a person decides on
 * the research it is a question to them.
 */
const MARKED = 'Applied: flagged for verification';
const MARKED_FOR_YOU = `${FOR_YOU}; marked to be checked`;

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
 * removed with the wrong one. A fix now changes the claims it names (appliesTo), and never another one in their place.
 * Where it names none and the issue is about several, only a fix that makes them less certain goes to all; any other
 * marks them to be checked. An issue that names its claims in appliesTo alone is about those.
 */
export function applyReview(draft: DossierDraft, output: ReviewOutput, personReviews: boolean): CoherenceIssue[] {
  const known = new Set(draft.claims.map((c) => c.key));
  const claimIds = idsIn('claim', known);
  const read = (keys: readonly string[]) => [...new Set(keys.filter((k) => k.trim()).flatMap(claimIds))];
  return output.issues.map((issue) => {
    const only = read(issue.fix.appliesTo ?? []);
    const named = read(issue.claimKeys);
    const claimKeys = !named.some((k) => known.has(k)) && only.some((k) => known.has(k)) ? only : named;
    const left = { severity: issue.severity, description: issue.description, claimKeys };
    const asks = issue.severity === 'CRITICAL' && personReviews;
    const open = asks ? FOR_YOU : LEFT;
    // The claims of these that an earlier fix of this review removed.
    const goneOf = (keys: readonly string[]) =>
      keys.filter((k) => known.has(k) && !draft.claims.some((c) => c.key === k));
    if (!draft.claims.some((c) => claimKeys.includes(c.key))) {
      const gone = goneOf(claimKeys);
      return { ...left, resolution: gone.length ? removedAlready(gone) : open };
    }
    const settled = only.length > 0 && goneOf(only).length === only.length;
    const marked = asks ? MARKED_FOR_YOU : MARKED;
    return { ...left, resolution: applyFix(draft, issue.fix, claimKeys, only, settled, marked) ?? open };
  });
}

const removedAlready = (keys: readonly string[]) =>
  `Applied: ${keys.join(', ')} ${keys.length > 1 ? 'were' : 'was'} removed already`;

type Fix = ReviewOutput['issues'][number]['fix'];

/** What a fix asks for, in a word (null: nothing that can be applied). */
function askedOf(f: Fix): string | null {
  switch (f.action) {
    case 'SET_VERDICT':
      return f.verdict && `verdict ${f.verdict}`;
    case 'SET_CONFIDENCE':
      return f.confidence && `confidence ${f.confidence}`;
    case 'SET_NEEDS_VERIFICATION':
      return 'check';
    case 'REMOVE_CLAIM':
      return 'remove';
    case 'NONE':
      return null;
  }
}

/**
 * Applies one fix of an issue about `about` to the claims it is for (`only`; empty: it does not say). `settled`: every
 * claim it is for is removed already. `marked`: what to call it where the claims were only marked to be checked. Null:
 * there was nothing to apply.
 */
function applyFix(
  draft: DossierDraft,
  f: Fix,
  about: readonly string[],
  only: readonly string[],
  settled: boolean,
  marked: string,
): string | null {
  const asked = askedOf(f);
  if (!asked) return null;
  if (settled) return removedAlready(only);
  const here = (keys: readonly string[]) => draft.claims.filter((c) => keys.includes(c.key));
  const reason = f.rationale.trim() ? ` (${f.rationale.trim()})` : '';
  const flag = (claims: readonly DraftClaim[], why = '') => {
    for (const c of claims) c.needsVerification = true;
    return `${marked}: ${claims.map((c) => c.key).join(', ')}${why}${reason}`;
  };
  const named = here(about);
  const chosen = named.filter((c) => only.includes(c.key));
  if (only.length && !chosen.length) {
    // It names claims, and none of them is one of this issue that is still here: never the others in their place.
    return flag(here([...about, ...only]), `; its fix (${asked}) was for ${only.join(', ')}`);
  }
  const newVerdict = f.action === 'SET_VERDICT' && f.verdict !== 'DISPUTED';
  // By the claims the issue names, not by those still here: with one of two removed, the other is still not said to be
  // the one the fix is for.
  if ((f.action === 'REMOVE_CLAIM' || newVerdict) && !chosen.length && about.length > 1) {
    return flag(named, `; which of them to change was not said (${asked})`);
  }
  const targets = chosen.length ? chosen : named;
  const keys = targets.map((t) => t.key).join(', ');
  const whose = targets.length < named.length ? ` of ${keys}` : '';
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
      // No later prompt shows the mark. The notes are shown to the writers of the story and of its script.
      for (const t of targets) t.notes = withReason(t, f.rationale);
      return flag(targets);
    case 'REMOVE_CLAIM':
      draft.claims = draft.claims.filter((c) => !targets.includes(c));
      return `Applied: removed ${keys}${reason}`;
    case 'NONE':
      return null;
  }
}

/**
 * KI-995: a claim's notes with the reviewer's reason for its new verdict or its mark. The gate asks for the reason of a
 * dispute there; where the reviewer gave none, the evidence against the claim is named instead (normalizeDraft), if it
 * has any.
 */
function withReason(c: DraftClaim, rationale: string): string {
  const why = oneLine(rationale, REASON_MAX);
  if (why) return [c.notes, `Reviewer: ${why}`].filter(Boolean).join(' ');
  if (c.notes || c.verdict !== 'DISPUTED') return c.notes;
  return c.citations.some((x) => x.stance === 'CONTRADICTS') ? '' : 'Marked as disputed in review';
}

/** Whether nothing was done about an issue. */
const isOpen = (i: CoherenceIssue) => !i.resolution.startsWith('Applied');
const onlyMarked = (i: CoherenceIssue) => i.resolution.startsWith(MARKED);

/**
 * KI-995: what the review left open, as open questions of the dossier, first. The summary goes to the story's writer
 * whole, so a remark about it that stayed in the report alone was lost exactly where it matters. Critical remarks, also
 * those that only marked their claims, and major ones that no claim carries (about the summary or a section, which no
 * fix can change).
 */
export function openRemarks(
  draft: DossierDraft,
  issues: readonly CoherenceIssue[],
): DossierDraft['content']['openQuestions'] {
  const keys = new Set(draft.claims.map((c) => c.key));
  return issues
    .filter((i) =>
      i.severity === 'CRITICAL'
        ? isOpen(i) || onlyMarked(i)
        : isOpen(i) && i.severity === 'MAJOR' && !i.claimKeys.length,
    )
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
const LESS =
  'not guilty|acquitted|cleared|overturned|quashed|suspected|on suspicion|accused|alleged(?:ly)?|charged with';
const QUOTE_SAYS_LESS = new RegExp(`\\b(?:${LESS})\\b`, 'i');
/** A claim that already says it with care, or says that it was not so. */
const SAID_WITH_CARE = new RegExp(`\\b(?:not|never|nobody|no one|without|wrongly|${LESS})\\b`, 'i');

const CRIME = '(?:stole|steal|theft|thie[fv]|kill|murder)\\w*';
/** Where the words about a suspicion or an acquittal end: what comes after may be the verdict. */
const ITS_OWN = '\\b(?:and|but|who|was|were|found|pleaded|admitted|confessed|before|after|then|later|until)\\b';
const VERDICT = '(?:convictions?|guilty verdicts?)';
const UNDONE = '(?:overturned|quashed|set aside)';
/**
 * Where a quotation names the crime only to deny or suspect it ("acquitted of the murder", "accused of stealing"), or
 * names a verdict that was undone. Without these words it speaks for the claim only if it says it somewhere else.
 */
const NAMED_ONLY = new RegExp(
  [
    `\\b(?:${LESS})\\b(?: that(?: \\w+){1,3} (?:was|were))?(?:(?!${ITS_OWN})[^.,;:]){0,60}?\\b(?:${CRIME}|guilt\\w*)` +
      `(?:,? (?:and|or)(?: of)?(?: the)? ${CRIME})*`,
    '\\bnot guilty\\b',
    `\\b${VERDICT}\\b[^.;]{0,60}?\\b${UNDONE}\\b`,
    `\\b${UNDONE}\\b[^.;]{0,60}?\\b${VERDICT}\\b`,
  ].join('|'),
  'gi',
);

/**
 * KI-995: what to ask the reviewer about by name: a claim that says a person was convicted, is guilty, stole or killed,
 * where none of the quotations for it says so and one says acquitted, suspected or the like. It changes no verdict: the
 * words of a quotation are a reason to look, not proof (a good paraphrase or a page in another language is not asked).
 */
export function quoteQuestions(claims: readonly DraftClaim[]): string[] {
  return claims.flatMap((c) => {
    if (!SAYS_DID_IT.test(c.statement) || SAID_WITH_CARE.test(c.statement)) return [];
    const quotes = c.citations.filter((x) => x.stance === 'SUPPORTS').map((x) => x.quote);
    if (quotes.some((q) => QUOTE_SAYS_DID_IT.test(q.replace(NAMED_ONLY, ' ')))) return [];
    const less = quotes.map((q) => QUOTE_SAYS_LESS.exec(q)?.[0]).find(Boolean);
    return less ? [`${c.key}: the quotation says "${less.toLowerCase()}"; is the claim right?`] : [];
  });
}
