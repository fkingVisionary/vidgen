/**
 * Claim keys as a model may write them. The plan, the script and the presenter's parts each read them by a rule of its
 * own, so "C4", "claim C004" or "C005, C006" was the claim in one of them and nobody's in the next, where one slip of
 * form gave up to eight findings that stop. This is the one reader for all of them.
 */

/** A story's claim ("C004"), with its story before it in an episode ("S3:C002"). */
const KEY = '(?:S\\d+:)?[A-Z]\\d+(?![\\p{L}\\p{N}])';
/** What may stand before a key: "claim C004", "Claim keys: C004". */
const LEAD = '(?:(?:claims?(?: +keys?)?|keys?)[\\s:#]+)?';
/** What may follow a key in a list: its verdict, or a remark in brackets without a number ("(a letter)"). */
const NOTE = '(?:[\\s:]*\\(?(?:established|probable|disputed|unverified|myth)\\)?(?!\\p{L})|\\s*\\([^()\\d]*\\))?';
/** One key of a list. */
const ITEM = `${LEAD}(?:\\(${KEY}\\)|${KEY}${NOTE})`;
/**
 * Several keys with nothing between them but a mark or "and". A dash is not among them ("C012-C014" is a range), nor
 * is a word that may take a key back ("C004, not C005").
 */
const LIST = new RegExp(`^${ITEM}(?:(?:[\\s,;/&+]|(?<!\\p{L})and(?!\\p{L}))+${ITEM})+$`, 'iu');
/** One key, and whatever is said after it ("C004 — the keys in wax"), as long as that names no second one. */
const SINGLE = new RegExp(`^${LEAD}\\(?(${KEY})(.*)$`, 'isu');
const SECOND_KEY = /(?<![\p{L}\p{N}])[A-Z]\d/iu;

/** A second number after a reference ("/013", "-13", " and 13"), with no word after it as a title has ("— 14 days"). */
export const SECOND_NUMBER =
  /^(?:\s*(?:[/,;&+‐-―-]|(?:AND|OR|TO)\b))+\s*\d{1,3}(?=\s*(?:$|,(?!\d{3})|[/;&+().‐-―-]|(?:AND|OR|TO)\b))/i;

/** A key without what may differ in writing it: "s3:c2" and "S3:C002" are one claim. */
const plainKey = (key: string) => key.toUpperCase().replace(/(\D)0+(?=\d)/g, '$1');

/** The keys a text names, as it writes them; none when it is not clear which. */
function keysIn(text: string): string[] {
  if (LIST.test(text)) return text.match(new RegExp(`(?<![\\p{L}\\p{N}:])${KEY}`, 'giu')) ?? [];
  const [, key, rest] = SINGLE.exec(text) ?? [];
  return key && !SECOND_KEY.test(rest!) && !SECOND_NUMBER.test(rest!) ? [key] : [];
}

/**
 * The claims that written keys mean, each once: whatever their zeros, case and brackets, with "claim" before them or a
 * verdict after them, and several in one string. A string is read only when every key in it is exactly one of the known
 * claims; else it stays as it was written, for the caller to refuse.
 */
export function readClaimKeys(
  written: readonly string[],
  known: { has(key: string): boolean; keys(): Iterable<string> },
): string[] {
  const read = (raw: string): string[] => {
    const whole = raw.trim();
    if (!whole || known.has(whole)) return whole ? [whole] : [];
    // Brackets and quotation marks around a key say nothing; round ones after it hold its verdict.
    const bare = whole.replace(/["'`“”‘’[\]{}]/g, ' ').trim();
    const text = bare.replace(/^\(([^()]*)\)$/, '$1').replace(/[\s.,;:]+$/, '').trim();
    const found = keysIn(text).map((x) => (known.has(x) ? [x] : [...known.keys()].filter((k) => plainKey(k) === plainKey(x))));
    return found.length > 0 && found.every((x) => x.length === 1) ? found.flat() : [whole];
  };
  return [...new Set(written.flatMap(read))];
}
