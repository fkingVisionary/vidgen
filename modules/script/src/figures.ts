import { checkFigures, isYear } from '@docengine/story/shared';
import { currenciesOf, moneyContexts, moneyMentions, parseAmount } from '@docengine/writing';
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
  /** KI-997: whens and bare numbers in words that stand only in a claim that is not ESTABLISHED, uncited: a warning. */
  weak: { figure: string; claimKey: string }[];
}

/** The scale words whose loss or change is the mistake KI-925 is for ("thirty-nine billion" for 39 million). */
const SCALE_WORD = /\b(?:thousand|million|billion|trillion)\b/;

/**
 * A figure as the script says it that is a bare number in words: no digit, and no scale word from a thousand up
 * ("eleven", "forty-eight", "two hundred"; not "thirty-nine billion", "39 thousand" or "4000").
 */
export const bareNumberWords = (figure: string): boolean => !/\d/.test(figure) && !SCALE_WORD.test(figure);

const MONTHS = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';
/** The day of a calendar date ("14 February", "February 14th", "the 14th of February"). */
const DAY_OF_MONTH = new RegExp(
  `(?<=\\b${MONTHS}\\s+)\\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}(?:st|nd|rd|th)?(?=\\s+(?:of\\s+)?${MONTHS}\\b)`,
  'gi',
);

/** Words that say a number close after them is money, whatever the coin ("got fifty kronor", "paid seventy"). */
const PAYS =
  'paid|pay|pays|cost|costs|got|gets|gave|gives|sold|bought|offered|asked|bid|earned|owed|spent|stole|worth|price|' +
  'sum|bribe|reward|fee|fine';
const NO_SUM_AFTER = 'at|by|in|on|to|after|before|until|than';
const COIN = /^(?:quid|bucks?|grand|cash)$/;
const SPANS =
  '(?:seconds?|minutes?|hours?|days?|nights?|weeks?|months?|years?|decades?|centur(?:y|ies)|times|per|percent)';
const SPAN = new RegExp(`^${SPANS}$`);

/** How a text says a number, in words or digits: as money, as far as its words tell, and what it counts. */
function numberSaid(figure: string, text: string, currencies: ReadonlySet<string>): { sum: boolean; of: string[] } {
  const amount = parseAmount(figure);
  const digits = amount === null ? [] : [amount.toLocaleString('en'), `${amount}`];
  const forms = [figure.replace(/[\s-]+/g, '[\\s-]+'), ...digits].join('|');
  const number = `(?<![\\p{L}\\d,.-])(?:${forms})(?![\\p{L}\\d-]|[,.]\\d)`;
  const of = [...text.matchAll(new RegExp(`${number}\\s+(\\p{L}{3,})`, 'giu'))].map((m) => m[1]!.toLowerCase());
  const paidUpTo = `\\b(?:${PAYS})(?:\\s+[\\p{L}'’]+){0,3}(?<!\\s(?:${NO_SUM_AFTER}))`;
  const paid = new RegExp(`${paidUpTo}\\s+${number}(?!\\s+${SPANS}\\b)`, 'iu');
  const known = amount !== null && moneyMentions(text, currencies).some((m) => m.amount === amount);
  return { sum: known || of.some((w) => COIN.test(w)) || paid.test(text), of: of.filter((w) => !SPAN.test(w)) };
}

/**
 * KI-997: is a bare number in words the doubtful claim's sum? The currencies the rules know are not all there are, and
 * narration leaves the coin out ("he paid seventy"), so two signs of three decide: the text says it as money, the
 * claim does, both count the same thing ("fifty kronor").
 */
function sumOfClaim(figure: string, text: string, claimKeys: readonly string[], scope: ScriptScope): boolean {
  const currencies = currenciesOf(scope.evidence);
  const here = numberSaid(figure, text, currencies);
  return claimKeys.some((k) => {
    const there = numberSaid(figure, scope.evidence.textFor([k]), currencies);
    return [here.sum, there.sum, here.of.some((w) => there.of.includes(w))].filter(Boolean).length >= 2;
  });
}

/**
 * KI-997: does this figure only say when, or is it a bare number in words that is no sum of money (`sums`: those the
 * text gives in a currency the rules know; sumOfClaim finds the others)? Such a figure is shared with a claim by chance
 * ("Paris, 1925" and a doubtful newspaper article of 1925): it says nothing the claim says. A sum, a count in digits or
 * a figure with a scale word is what a claim is about.
 */
function saysWhenOrCount(figure: string, text: string, sums: ReadonlySet<string>): boolean {
  if (sums.has(figure)) return false;
  if (bareNumberWords(figure)) return true;
  if (!/^\d+$/.test(figure)) return false;
  // "1,200" is no year: it is written with its comma, and is still in the text without the years and the days.
  const rest = text
    .replace(DAY_OF_MONTH, ' ')
    .replace(/(?<![\d,.])\d{4}(?![\d]|[,.]\d)/g, (y) => (isYear(y) ? ' ' : y));
  return !new RegExp(`(?<!\\d)${figure}(?!\\d)`).test(rest.replace(/(\d)[,.](?=\d{3}\b)/g, '$1'));
}

/**
 * KI-925: a block's figures against the evidence, read as narration says them: in words too, and each with its scale
 * word, so "thirty-nine billion" is not the evidence's "39 million". One reading for the draft's claim links, an
 * editor's change and the rules. A figure no claim states is `unsupported` (blocking) when it is in digits, as it
 * always was, or carries a scale word in words or digits; a bare number in words is `unstated` (a warning).
 *
 * KI-997: `links` names the claim to cite for a figure. Only a figure a claim is about brings a claim that is not
 * ESTABLISHED (a disputed sum told as fact must not pass); a year, a day or a bare number in words that only such a
 * claim states is `weak`. It was linked too, which failed a true block for resting on a claim nobody had cited, and
 * linked again each time a reviewer took it out.
 */
export function blockFigures(text: string, claimKeys: readonly string[], scope: ScriptScope): BlockFigures {
  const told = moneyComparisons(scope).reduce((t, p) => t.replace(p, ' '), text);
  const { unsupported, links } = checkFigures([told], claimKeys, scope.evidence, { linkFrom: scope.claims, strictYears: true, spoken: true });
  const money = links.length ? moneyMentions(told, currenciesOf(scope.evidence)) : [];
  const sums = new Set(money.flatMap((m) => [m.amountText.toLowerCase(), String(m.amount)]));
  const firm = (keys: readonly string[]) => keys.some((k) => scope.evidence.claim(k)?.verdict === 'ESTABLISHED');
  const chance = (l: (typeof links)[number]) =>
    !firm(l.claimKeys) &&
    saysWhenOrCount(l.figure, told, sums) &&
    !(bareNumberWords(l.figure) && sumOfClaim(l.figure, told, l.claimKeys, scope));
  return {
    unsupported: unsupported.filter((f) => !bareNumberWords(f)),
    links: links.filter((l) => !chance(l)),
    unstated: unsupported.filter(bareNumberWords),
    weak: links
      .filter(chance)
      .flatMap((l) => l.claimKeys.slice(0, 1).map((claimKey) => ({ figure: l.figure, claimKey }))),
  };
}

/** The figures of a text that this claim stands behind: no other of the cited claims states them, nor a firmer one. */
export function figuresResting(text: string, claimKeys: readonly string[], key: string, scope: ScriptScope): string[] {
  const without = blockFigures(text, claimKeys.filter((k) => k !== key), scope);
  return without.links.filter((l) => l.claimKeys.includes(key)).map((l) => l.figure);
}
