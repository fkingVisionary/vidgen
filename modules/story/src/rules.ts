import type { ClaimImportance, ClaimVerdict } from '@docengine/core';
import type { EvidenceBase } from './evidence.ts';
import {
  WordIndex,
  extractFigures,
  figureSupport,
  fullYearRanges,
  isYear,
  nameGrounded,
  nameTokens,
  statedFigures,
  statesPeriod,
  yearPeriods,
  withoutStated,
  type StatedFigure,
} from './text.ts';

/**
 * The evidence rules shared by mining, architecture and both quality gates.
 * Normalization uses them to repair what can be repaired (linking the claim a
 * figure or person comes from) and to remove what cannot; the gates run them
 * again on the final result.
 */

const IMPORTANCE_ORDER: Record<ClaimImportance, number> = { KEY: 0, SUPPORTING: 1, BACKGROUND: 2 };
const VERDICT_ORDER: Record<ClaimVerdict, number> = { ESTABLISHED: 0, PROBABLE: 1, DISPUTED: 2, MYTH: 3, UNVERIFIED: 4 };

/**
 * Claim keys, best to link first: firmer verdicts (so a myth or dispute is
 * only pulled into a story when nothing firmer has the fact), then key claims.
 */
export function strongestFirst(evidence: EvidenceBase, keys: readonly string[]): string[] {
  return [...keys].sort((a, b) => {
    const ca = evidence.claim(a)!;
    const cb = evidence.claim(b)!;
    return VERDICT_ORDER[ca.verdict] - VERDICT_ORDER[cb.verdict] || IMPORTANCE_ORDER[ca.importance] - IMPORTANCE_ORDER[cb.importance];
  });
}

/** Claims linked automatically for one figure, person or character: the single best source of it. */
export const MAX_AUTO_LINKS = 1;

/** Where evidence for a figure or person may come from. */
export interface EvidenceScope {
  /** Claims a figure or person missing from the cited evidence may be linked from (default: the whole dossier). */
  linkFrom?: readonly string[];
  /** Years must also come from the cited or linkable evidence, not merely appear somewhere in the dossier. */
  strictYears?: boolean;
  /**
   * KI-925: the texts are narration. Its figures are read as it says them: in words too (10 and more, or with a scale
   * word), and each together with its scale word, so "39 thousand" is not the evidence's "39 million".
   */
  spoken?: boolean;
}

export interface FigureCheck {
  /** Figures not found in the allowed evidence (by default: nowhere in the dossier; years: absent from it). */
  unsupported: string[];
  /** Figures in the allowed evidence but not in the cited claims, with the claims to link. */
  links: { figure: string; claimKeys: string[] }[];
}

/**
 * Every figure in `texts` must come from the evidence of `claimKeys`. By
 * default years only need to appear somewhere in the dossier, and a figure
 * found in another claim gets that claim linked (traceability); `scope`
 * narrows both. A figure found nowhere allowed is unsupported.
 *
 * KI-996: how a number is written is no reason to refuse it. A figure in digits also counts where the evidence says it
 * in words ("66" for "sixty-six men"), a range of years is its two years ("1860-72"), and a decade or a century counts
 * where the evidence has a year in it ("the 1850s", "19th-century" for 1855). Digits with a scale word count where the
 * evidence has the same sum another way ("300 million" for "300,000,000"), and an honest rounding of a cited claim's
 * sum counts too, by the one rule for every text (figureSupport): "300 million" for 294,307,500, and in digits alone
 * after a word that says so ("nearly 800,000" for 780,000). Any other number stays unsupported.
 */
export function checkFigures(texts: readonly string[], claimKeys: readonly string[], evidence: EvidenceBase, scope: EvidenceScope = {}): FigureCheck {
  const cited = evidence.figuresFor(claimKeys);
  const allowed = scope.linkFrom ? new Set(scope.linkFrom) : null;
  const unsupported: string[] = [];
  const links: FigureCheck['links'] = [];
  // Candidate and claim keys (S10, C014) are references, not figures.
  const text = fullYearRanges(texts.join('\n').replace(/\b[CSM]\d{2,4}\b/g, ' '));
  const { periods, rest } = yearPeriods(text);
  // KI-925: narration is read as it is said; any other text by its digits alone, as always.
  const stated = evidence.statedFor(claimKeys);
  const inDigits = (figure: string): StatedFigure => ({ figure, said: null, multiplier: null, step: 0 });
  const figures = scope.spoken ? statedFigures(rest) : extractFigures(rest).map(inDigits);
  /**
   * The claims that state a figure among those the text may link. Digits rounded by a word in front of them need a
   * cited claim, or a sum of a thousand and more: "more than 40" is near some number of every dossier.
   */
  const stating = (f: StatedFigure): string[] => {
    const keys = evidence.claimsStating(f, allowed);
    if (f.said !== null || Number(f.figure) >= 1000) return keys;
    return keys.filter((k) => figureSupport(f, evidence.statedFor([k])) === 3);
  };
  /** Figures in digits that a claim the text does not cite states as a sum or rounded, by their number alone. */
  const elsewhere = new Map<string, { figure: string; claimKeys: string[] }>();
  /** Sums that no claim states, by the number before their scale word: refused whole, not as "300". */
  const wrong = new Map<string, string>();
  const isStated = (f: StatedFigure): boolean => {
    if (figureSupport(f, stated) >= 2) return true;
    const [best] = strongestFirst(evidence, stating(f).filter((k) => figureSupport(f, evidence.statedFor([k])) >= 2));
    if (best !== undefined) elsewhere.set(f.multiplier ?? f.figure, { figure: f.said ?? f.figure, claimKeys: [best] });
    else if (f.multiplier !== null) wrong.set(f.multiplier, f.said!);
    return best !== undefined;
  };
  // Asked only of a number that has no support of its own in digits, as such texts have always been read.
  const left = scope.spoken ? null : new Set(extractFigures(withoutStated(rest, isStated)));
  const refuse = (figure: string) => {
    const link = elsewhere.get(figure);
    if (!left || left.has(figure)) unsupported.push(wrong.get(figure) ?? figure);
    else if (link) links.push(link);
  };
  for (const f of figures) {
    // A figure in words or with a scale word is named as the script says it ("thirty-nine billion").
    const figure = f.said ?? f.figure;
    if (f.said === null && isYear(figure) && !scope.strictYears) {
      if (!evidence.inDossier(figure) && evidence.claimsStating(f).length === 0) refuse(figure);
      continue;
    }
    if ((f.said === null && cited.has(figure)) || figureSupport(f, stated) > 0) continue;
    const having = f.said === null ? evidence.claimsWithFigure(figure) : [];
    const from = orderedKeys([...having, ...stating(f)], evidence).filter((k) => !allowed || allowed.has(k));
    const others = strongestFirst(evidence, from).slice(0, MAX_AUTO_LINKS);
    if (others.length > 0) links.push({ figure, claimKeys: others });
    else refuse(figure);
  }
  // When something was, not a fact of its own: any claim the text may use can say it, and none is linked for it.
  const datedBy = scope.strictYears && scope.linkFrom ? evidence.textFor([...claimKeys, ...scope.linkFrom]) : evidence.dossierText();
  for (const p of periods) if (!statesPeriod(datedBy, p) && !unsupported.includes(p.figure)) unsupported.push(p.figure);
  return { unsupported, links };
}

export interface PersonCheck {
  grounded: boolean;
  /** Claims to link: the person is in the dossier, but not in the cited evidence. */
  link: string[];
}

/** Is a named person in the evidence of these claims, or in other allowed claims (then link where)? */
export function checkPerson(name: string, claimKeys: readonly string[], evidence: EvidenceBase, scope: Pick<EvidenceScope, 'linkFrom'> = {}): PersonCheck {
  if (nameGrounded(name, new WordIndex(evidence.textFor(claimKeys)))) return { grounded: true, link: [] };
  const allowed = scope.linkFrom ? new Set(scope.linkFrom) : null;
  const tokens = nameTokens(name);
  // A name of short words ("Li Bo") must stand in the claim as it is written: any text has such words (KI-996).
  const short = tokens.some((t) => t.length < 3);
  const named = (k: string) => !short || nameGrounded(name, new WordIndex(evidence.textFor([k])));
  const mentioning = evidence.claimsMentioning(tokens).filter((k) => (!allowed || allowed.has(k)) && named(k));
  if (mentioning.length === 0) return { grounded: false, link: [] };
  return { grounded: true, link: strongestFirst(evidence, mentioning).slice(0, MAX_AUTO_LINKS) };
}

/** Text addressed to the viewer ("you", "your"): a reconstruction or fiction, never documented fact. */
export const SECOND_PERSON = /\b(you|your|yours|yourself)\b/i;

/** Keys in dossier order, deduplicated, unknown keys dropped. */
export function orderedKeys(keys: Iterable<string>, evidence: EvidenceBase): string[] {
  const wanted = new Set(keys);
  return [...evidence.claims.keys()].filter((k) => wanted.has(k));
}
