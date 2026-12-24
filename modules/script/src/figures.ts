import { checkFigures } from '@docengine/story/shared';
import { moneyContexts } from '@docengine/writing';
import type { ScriptScope } from './scope.ts';

const comparisonsByScope = new WeakMap<ScriptScope, RegExp[]>();

/**
 * The comparisons the evidence's money context works out ("more than eighteen years' pay for a skilled craftsman").
 * Their figure is a price over a wage and stands in neither claim, so no claim is asked for it. That a comparison is
 * told of its own sum, and in these words, is the narration guard's check.
 */
function moneyComparisons(scope: ScriptScope): RegExp[] {
  let patterns = comparisonsByScope.get(scope);
  if (!patterns) {
    const worked = moneyContexts(scope.evidence, scope.claimSet).filter((c) => c.ratio !== null);
    const pattern = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['‘’]").replace(/\s+/g, '\\s+');
    patterns = worked.map((c) => new RegExp(String.raw`(?<![\p{L}\p{N}])${pattern(c.explanation)}(?![\p{L}\p{N}])`, 'giu'));
    comparisonsByScope.set(scope, patterns);
  }
  return patterns;
}

/** A block's figures against the evidence: those that stop approval, and the numbers in words that only warn. */
export interface BlockFigures extends ReturnType<typeof checkFigures> {
  /**
   * Numbers said in words with no scale word ("eleven years later", "forty-eight hours", "two hundred years") that no
   * claim states. As often the writer's own arithmetic, a conversion or a turn of phrase as a mistake: a warning.
   */
  unstated: string[];
}

/** The scale words whose loss or change is the mistake KI-925 is for ("thirty-nine billion" for 39 million). */
const SCALE_WORD = /\b(?:thousand|million|billion|trillion)\b/;

/**
 * A figure as the script says it that is a bare number in words: no digit, and no scale word from a thousand up
 * ("eleven", "forty-eight", "two hundred"; not "thirty-nine billion", "39 thousand" or "4000").
 */
export const bareNumberWords = (figure: string): boolean => !/\d/.test(figure) && !SCALE_WORD.test(figure);

/**
 * KI-925: a block's figures against the evidence, read as narration says them: in words too, and each with its scale
 * word, so "thirty-nine billion" is not the evidence's "39 million". One reading for the draft's claim links, an
 * editor's change and the rules. A figure no claim states is `unsupported` (blocking) when it is in digits, as it
 * always was, or carries a scale word in words or digits; a bare number in words is `unstated` (a warning).
 */
export function blockFigures(text: string, claimKeys: readonly string[], scope: ScriptScope): BlockFigures {
  const told = moneyComparisons(scope).reduce((t, p) => t.replace(p, ' '), text);
  const { unsupported, links } = checkFigures([told], claimKeys, scope.evidence, { linkFrom: scope.claims, strictYears: true, spoken: true });
  return { unsupported: unsupported.filter((f) => !bareNumberWords(f)), links, unstated: unsupported.filter(bareNumberWords) };
}
