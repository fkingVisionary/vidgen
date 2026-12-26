import { wellFormed } from '@docengine/core';
import { z } from 'zod';

/**
 * KI-998: a small slip in a long paid answer is mended, not paid for twice.
 *
 * One character, one list item too many or one word in the wrong case had the whole answer refused, and the same
 * question asked again, blind, at the full price (story 1's research answer: about US$1.1 and six minutes). The
 * repairs here are small and pure. Each looks only at what the JSON parser or the schema has refused, and says what it
 * changed and where, for the note on the call's ledger row. The same schema then judges the result, so nothing it
 * refuses gets through, and an answer that was right is never touched.
 *
 * What no repair does: fill in a value that is missing, close an answer that was cut off, or choose between two
 * readings. Such an answer is refused as it always was, and its caller asks again.
 */

// ── What a caller allows ────────────────────────────────────────────────────

/** What may be done to an answer beyond its form, said by the module that wrote the schema (mayMend). */
export interface Mending {
  /**
   * The lists that may be cut to their maximum, each by the end of its path ("notes", "scenes.issues"). Only a list
   * of remarks or details, whose first items stand without the last one: never a list that carries the answer itself
   * (a story's shots, the people never shown), where a cut would lose part of it without a word, nor one a check reads
   * for what it must find (an invented detail, a risk), where the last item may be the one that stops the work.
   */
  cut?: readonly string[];
  /**
   * Keys nobody asked for are left out, and a number written as text ("0.42") is read as that number. A key that has in
   * it the name of one the schema may go without ("isDanger" for danger) is not left out: nothing would say that it is
   * missing, so the answer is asked for again.
   */
  loose?: boolean;
}

/** By schema, not by request, so that an answer of the batch service is mended as a direct one is. */
const ALLOWED = new WeakMap<z.ZodType, Mending>();

/** Says what may be mended in the answers to this schema; gives the schema back. */
export function mayMend<S extends z.ZodType>(schema: S, mending: Mending): S {
  ALLOWED.set(schema, mending);
  return schema;
}

// ── Text that is not JSON ───────────────────────────────────────────────────

/** A slip put right, and where in the text it was. */
export interface SlipAt {
  kind: 'quote' | 'comma' | 'control';
  at: number;
}

/** What may follow a text that ends where it should: the value of a key, an item of a list, a key. */
const AFTER_VALUE = /\s*(?:,\s*"[^"\\]*(?:\\.[^"\\]*)*"\s*:|,?\s*\}\s*(?:[,}\]]|$))/y;
const AFTER_ITEM = /\s*(?:,\s*(?:["{[\d-]|true\b|false\b|null\b)|,?\s*\]\s*(?:[,}\]]|$))/y;
const AFTER_KEY = /\s*:/y;
/** What follows a quote that belongs to the answer's form, though not where it should: a key, a bracket, a new text. */
const OTHER_SLIP = /\s*(?:[:{}[\]]|,\s*[\w$]+\s*:)|\s+"/y;
const COMMA_NEXT = /\s*,/y;
/** After a comma: the end of its list or object. */
const LIST_ENDS = /\s*[}\]]/y;

const follows = (re: RegExp, text: string, at: number): boolean => {
  re.lastIndex = at;
  return re.test(text);
};

/**
 * Text that is not JSON, with three slips put right where it can be read in one way only: a quote inside a text that
 * was not escaped, a comma after the last item of a list or object, a raw line break or other control character inside
 * a text. One pass from start to end. Null: nothing of the kind, or a slip of another kind (a comma or a quote left
 * out), or a quote that may as well end its text; the answer is then refused as before.
 *
 * A quote inside a text is told from the one that ends it by what follows. In a list of texts a quoted word before a
 * comma looks the same as the end of an item ('the "one", the other'), so the quotes of every item, and of a text with
 * such a comma, must also make whole pairs: a sentence is never split into two items, nor two items joined into one.
 */
export function repairJson(text: string): { text: string; slips: SlipAt[] } | null {
  const slips: SlipAt[] = [];
  const open: string[] = [];
  let keyNext = false;
  let unsure = false;
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      const ends = keyNext ? AFTER_KEY : open.at(-1) === '{' ? AFTER_VALUE : AFTER_ITEM;
      const read = readText(text, i, ends, slips);
      if (!read) return null;
      unsure ||= ends === AFTER_ITEM && !read.paired;
      out += read.text;
      i = read.end;
      continue;
    }
    if (c === ',' && follows(LIST_ENDS, text, i + 1)) {
      slips.push({ kind: 'comma', at: i });
      continue;
    }
    if (c === '{' || c === '[') open.push(c);
    else if (c === '}' || c === ']') open.pop();
    if (c === '{' || c === ',') keyNext = open.at(-1) === '{';
    else if (c === ':' || c === '[') keyNext = false;
    out += c;
  }
  // Where one quote was not escaped, an item with half a pair of quotes may be half a sentence.
  if (unsure && slips.some((s) => s.kind === 'quote')) return null;
  return slips.length ? { text: out, slips } : null;
}

/** One text of the JSON, from its opening quote at `start` to the quote that `ends` it; null where that is unclear. */
function readText(
  text: string,
  start: number,
  ends: RegExp,
  slips: SlipAt[],
): { text: string; end: number; paired: boolean } | null {
  let out = '"';
  // Quotes inside the text, the escaped ones too, and whether they open and close in turn.
  let quotes = 0;
  let paired = true;
  let raw = 0;
  let atComma = false;
  const quoted = (from: number, after: number) => {
    quotes++;
    const opens = from === start + 1 || /[\s([{'\u2018\u2013\u2014-]/.test(text[from - 1]!);
    const closes = !/[\p{L}\p{N}]/u.test(text[after] ?? '');
    if (quotes % 2 ? !opens : !closes) paired = false;
  };
  for (let i = start + 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') {
      if (text[i + 1] === '"') quoted(i, i + 2);
      out += c + (text[++i] ?? '');
      continue;
    }
    if (c < ' ') {
      slips.push({ kind: 'control', at: i });
      out += JSON.stringify(c).slice(1, -1);
      continue;
    }
    if (c !== '"') {
      out += c;
      continue;
    }
    if (follows(ends, text, i + 1)) {
      const whole = paired && quotes % 2 === 0;
      return raw && atComma && !whole ? null : { text: `${out}"`, end: i, paired: whole };
    }
    // A text that ends on a quoted word has its own quote right after this one ('he said "yes""').
    const beforeTheEnd = text[i + 1] === '"';
    if (ends === AFTER_KEY) return null;
    if (beforeTheEnd ? !follows(ends, text, i + 2) : follows(OTHER_SLIP, text, i + 1)) return null;
    if (/[{[]\s*$/.test(text.slice(Math.max(start + 1, i - 20), i))) return null;
    quoted(i, i + 1);
    raw++;
    atComma ||= follows(COMMA_NEXT, text, i + 1);
    slips.push({ kind: 'quote', at: i });
    out += '\\"';
  }
  return null;
}

/** How much of an answer a note or an error shows, around the place it speaks of. */
const SHOWN = 30;

/** Part of an answer, safe to store and to log: no half a character, and control characters as JSON writes them. */
const shown = (text: string): string =>
  wellFormed(text).replace(/[\u0000-\u001f]/g, (c) => JSON.stringify(c).slice(1, -1));

/** Where a text stops being JSON, with some 60 characters around it: "at character 1204 of 9000, near …". */
export function jsonFault(text: string, err: unknown): string {
  const at = faultAt(text, err);
  const near = shown(text.slice(Math.max(0, at - SHOWN), at + SHOWN));
  return `at character ${Math.min(at + 1, text.length)} of ${text.length}, near: ${near || 'nothing'}`;
}

function faultAt(text: string, err: unknown): number {
  const said = err instanceof Error ? err.message : '';
  const named = /at position (\d+)/.exec(said);
  if (named) return Number(named[1]);
  if (!said.startsWith('Unexpected token')) return text.length;
  // The parser names no position for a character it did not expect. Read from the start, the text fails this way from
  // that character on, so the shortest beginning of it that does ends there.
  let [good, bad] = [0, text.length];
  while (bad - good > 1) {
    const middle = Math.floor((good + bad) / 2);
    try {
      JSON.parse(text.slice(0, middle));
      good = middle;
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Unexpected token')) bad = middle;
      else good = middle;
    }
  }
  return bad - 1;
}

// ── Characters the database refuses ─────────────────────────────────────────

/** How much of a text the note on one of its characters shows, on either side of it. */
const BESIDE = 8;

/**
 * A text without the two things a JSON column refuses (KI-971): a zero character and half a character on its own. One
 * such character in an answer of the batch service stopped a render at every try, since each read the same answer
 * again. A zero character before two digits is a letter written wrong ("V\u0000e4stberga" for "V\u00e4stberga"): it
 * becomes that letter, where leaving it out would have the narrator say "Ve4stberga". Where the zero character stood
 * for a space ("the\u0000depot") that reading is wrong, and nothing in the text tells the two apart: so each place
 * names the letter and shows the words around it, for a person to see.
 */
export function storableText(text: string): { text: string; places: string[] } {
  const at: { index: number; letter: string }[] = [];
  let shift = 0;
  const lettered = text.replace(/\u0000([c-f][0-9a-f])?/gi, (found, code: string | undefined, index: number) => {
    const letter = code ? String.fromCharCode(parseInt(code, 16)) : '';
    at.push({ index: index + shift, letter });
    shift += letter.length - found.length;
    return letter;
  });
  const whole = wellFormed(lettered);
  if (whole !== lettered) {
    for (let i = 0; i < whole.length; i++) if (whole[i] !== lettered[i]) at.push({ index: i, letter: '' });
  }
  const places = at.map(({ index, letter }) => {
    const words = shown(whole.slice(Math.max(0, index - BESIDE), index + BESIDE));
    return `${letter && `read as ${letter} `}in "${words}"`;
  });
  return { text: whole, places };
}

/** storableText on every text and key of an answer; the answer itself where there is nothing to do. */
export function storable(json: unknown): { json: unknown; places: string[] } {
  const places: string[] = [];
  const clean = (text: string, path: Path): string => {
    const r = storableText(text);
    if (r.places.length) places.push(...r.places.map((place) => `${placeOf(path)}: ${place}`));
    return r.text;
  };
  const walk = (v: unknown, path: Path): unknown => {
    if (typeof v === 'string') return clean(v, path);
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...path, i]));
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => {
          const key = clean(k, [...path, 'a key']);
          return [key, walk(x, [...path, key])];
        }),
      );
    }
    return v;
  };
  const cleaned = walk(json, []);
  return { json: places.length ? cleaned : json, places };
}

// ── What the schema refuses ─────────────────────────────────────────────────

type Issue = z.core.$ZodIssue;
type Path = readonly PropertyKey[];

/** A repaired copy of an answer (the answer itself where nothing was done), and each place changed, in a few words. */
export interface Repaired {
  json: unknown;
  places: string[];
}

/** What holds the value a path leads to. */
function holderOf(json: unknown, path: Path): Record<PropertyKey, unknown> | null {
  const held = (v: unknown) => (v !== null && typeof v === 'object' ? (v as Record<PropertyKey, unknown>) : null);
  let at: unknown = json;
  for (const key of path.slice(0, -1)) at = held(at)?.[key];
  return path.length ? held(at) : null;
}
const valueAt = (json: unknown, path: Path): unknown => (path.length ? holderOf(json, path)?.[path.at(-1)!] : json);

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const placeOf = (path: Path): string => wellFormed(clip(path.join('.'), 80));

interface Change {
  path: Path;
  value: unknown;
  /** What was done there, beside the place itself ("6 to 5"). */
  how?: string;
}

function changed(json: unknown, changes: readonly Change[]): Repaired {
  if (!changes.length) return { json, places: [] };
  const copy: unknown = structuredClone(json);
  for (const { path, value } of changes) holderOf(copy, path)![path.at(-1)!] = value;
  return { json: copy, places: changes.map((c) => placeOf(c.path) + (c.how ? `: ${wellFormed(c.how)}` : '')) };
}

/**
 * Every text over its maximum length cut to fit, at a word break where one is near, ending in "…" (KI-597: a sentence
 * over a field's limit had failed, and billed, the whole call).
 */
export function clipOverlongStrings(json: unknown, issues: readonly Issue[]): Repaired {
  return changed(json, issues.flatMap((i): Change[] => {
    if (i.code !== 'too_big' || i.origin !== 'string' || typeof i.maximum !== 'number') return [];
    const limit = i.maximum - (i.inclusive === false ? 1 : 0);
    const text = valueAt(json, i.path);
    if (typeof text !== 'string' || !i.path.length || text.length <= limit || limit < 1) return [];
    return [{ path: i.path, value: clipText(text, limit) }];
  }));
}

function clipText(text: string, limit: number): string {
  let cut = text.slice(0, limit - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1); // never split a surrogate pair
  const space = cut.search(/\s\S*$/);
  if (space > limit * 0.6) cut = cut.slice(0, space);
  return `${cut.replace(/[\s,;:–—-]+$/, '')}…`;
}

const bareWord = (word: string): string => word.toLowerCase().replace(/[\s_-]+/g, '');

/**
 * A word that is not on its field's list, read as the one word on it that is the same but for capitals, spaces,
 * hyphens and underscores ("Close-up" is CLOSE_UP). None, or more than one: the word stays, and the answer is refused.
 * It is never read as the nearest word, nor as a list's OTHER: which word was meant is not for this code to say.
 */
export function matchListWords(json: unknown, issues: readonly Issue[]): Repaired {
  return changed(json, issues.flatMap((i): Change[] => {
    if (i.code !== 'invalid_value' || !i.path.length) return [];
    const said = valueAt(json, i.path);
    if (typeof said !== 'string' || !bareWord(said)) return [];
    const same = i.values.filter((v): v is string => typeof v === 'string' && bareWord(v) === bareWord(said));
    return same.length === 1 ? [{ path: i.path, value: same[0], how: `"${clip(said, 40)}" as ${same[0]}` }] : [];
  }));
}

/** How far outside a limit a number may be and still be rounding: a hundredth of the limit, always under a half. */
const hairOf = (limit: number): number => Math.min(0.49, Math.max(1, Math.abs(limit)) / 100);

/**
 * A number outside its range by a rounding error (1.004 where 1 is the most), set to the limit it passed. Never by a
 * whole step: an 11 on a scale to 10 may be meant on another scale, where it is a poor mark and not the best one, and
 * a number that points at something (item 0) would point at something else. Whole numbers are therefore never moved.
 */
export function nudgeNumbers(json: unknown, issues: readonly Issue[]): Repaired {
  return changed(json, issues.flatMap((i): Change[] => {
    if ((i.code !== 'too_big' && i.code !== 'too_small') || i.origin !== 'number' || i.inclusive === false) return [];
    const limit = Number(i.code === 'too_big' ? i.maximum : i.minimum);
    const n = valueAt(json, i.path);
    if (typeof n !== 'number' || !i.path.length || Math.abs(n - limit) > hairOf(limit)) return [];
    return [{ path: i.path, value: limit, how: `${n} to ${limit}` }];
  }));
}

const isBlank = (v: unknown): boolean => typeof v === 'string' && v.trim() === '';
const isItem = (json: unknown, path: Path): boolean => Array.isArray(holderOf(json, path));

/** Empty texts the schema refused in a list, left out: they say nothing. The list still has to reach its minimum. */
export function dropBlankItems(json: unknown, issues: readonly Issue[]): Repaired {
  const blank = new Map<string, { path: Path; at: Set<unknown> }>();
  for (const { path } of issues) {
    if (!isItem(json, path) || !isBlank(valueAt(json, path))) continue;
    const list = path.slice(0, -1);
    const key = JSON.stringify(list);
    if (!blank.has(key)) blank.set(key, { path: list, at: new Set() });
    blank.get(key)!.at.add(path.at(-1));
  }
  return changed(json, [...blank.values()].filter(({ path }) => path.length).map(({ path, at }): Change => {
    const list = valueAt(json, path) as unknown[];
    return { path, value: list.filter((_, n) => !at.has(n)), how: `${at.size} left out` };
  }));
}

/** An empty text the schema refused, read as "none" (null) where the field may be none; elsewhere it stays. */
export function blankToNull(json: unknown, issues: readonly Issue[], schema: z.ZodType): Repaired {
  const blank = issues.filter((i) => i.path.length > 0 && !isItem(json, i.path) && isBlank(valueAt(json, i.path)));
  if (!blank.length) return { json, places: [] };
  const none = (i: Issue): Change => ({ path: i.path, value: null });
  const left = schema.safeParse(changed(json, blank.map(none)).json).error?.issues ?? [];
  const refused = new Set(left.map((i) => JSON.stringify(i.path)));
  return changed(json, blank.filter((i) => !refused.has(JSON.stringify(i.path))).map(none));
}

/** A list over its maximum cut to its first items, after any empty ones: only the lists named in Mending.cut. */
export function cutLists(json: unknown, issues: readonly Issue[], _: z.ZodType, { cut = [] }: Mending): Repaired {
  return changed(json, issues.flatMap((i): Change[] => {
    if (i.code !== 'too_big' || i.origin !== 'array' || !i.path.length) return [];
    const name = `.${i.path.filter((k) => typeof k !== 'number').join('.')}`;
    if (!cut.some((l) => name.endsWith(`.${l}`))) return [];
    const [list, most] = [valueAt(json, i.path), Number(i.maximum)];
    if (!Array.isArray(list) || list.length <= most) return [];
    const value = list.filter((item) => !isBlank(item)).slice(0, most);
    return [{ path: i.path, value, how: `${list.length} to ${value.length}` }];
  }));
}

/** The names of a schema's own keys at any depth, and those of the keys an answer may leave out. */
function ownKeys(schema: z.ZodType): { all: Set<string>; optional: Set<string> } {
  const all = new Set<string>();
  const optional = new Set<string>();
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    const { type, properties, required = [] } = node as z.core.JSONSchema.ObjectSchema;
    for (const key of type === 'object' && properties ? Object.keys(properties) : []) {
      all.add(key);
      if (!required.includes(key)) optional.add(key);
    }
    Object.values(node).forEach(walk);
  };
  walk(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));
  return { all, optional };
}

/** Changes a copy of an answer at each key its schema does not know; `change` says what it did there, or null. */
function atUnknownKeys(
  json: unknown,
  issues: readonly Issue[],
  change: (held: Record<string, unknown>, key: string) => string | null,
): Repaired {
  const copy: unknown = structuredClone(json);
  const places: string[] = [];
  for (const i of issues) {
    if (i.code !== 'unrecognized_keys') continue;
    const held = valueAt(copy, i.path) as Record<string, unknown>;
    for (const key of i.keys) {
      const done = Object.hasOwn(held, key) ? change(held, key) : null;
      if (done !== null) places.push(placeOf([...i.path, key]) + done);
    }
  }
  return places.length ? { json: copy, places } : { json, places };
}

/**
 * A key the schema does not know, read as the one of its keys that is the same but for capitals, spaces, hyphens and
 * underscores ("Danger" is danger), as a word of a list is (matchListWords). Not where the answer gives that key too:
 * which of the two is meant is not for this code to say.
 */
export function matchKeys(json: unknown, issues: readonly Issue[], schema: z.ZodType): Repaired {
  if (!issues.some((i) => i.code === 'unrecognized_keys')) return { json, places: [] };
  const own = [...ownKeys(schema).all];
  return atUnknownKeys(json, issues, (held, key) => {
    const same = own.filter((k) => bareWord(k) === bareWord(key));
    if (same.length !== 1 || Object.hasOwn(held, same[0]!)) return null;
    held[same[0]!] = held[key];
    delete held[key];
    return ` as ${same[0]}`;
  });
}

/** Keys nobody asked for, left out (Mending.loose), but for one that may be a key the schema can go without. */
export function dropUnknownKeys(
  json: unknown,
  issues: readonly Issue[],
  schema: z.ZodType,
  { loose }: Mending,
): Repaired {
  if (!loose || !issues.some((i) => i.code === 'unrecognized_keys')) return { json, places: [] };
  const optional = [...ownKeys(schema).optional].map(bareWord);
  return atUnknownKeys(json, issues, (held, key) => {
    if (optional.some((name) => bareWord(key).includes(name))) return null;
    delete held[key];
    return '';
  });
}

/** A number written as text ("0.42"), read as that number (Mending.loose). */
export function numbersFromText(json: unknown, issues: readonly Issue[], _: z.ZodType, { loose }: Mending): Repaired {
  return changed(json, issues.flatMap((i): Change[] => {
    if (!loose || i.code !== 'invalid_type' || i.expected !== 'number' || !i.path.length) return [];
    const said = valueAt(json, i.path);
    if (typeof said !== 'string' || !/^\s*-?\d{1,12}(?:\.\d{1,12})?\s*$/.test(said)) return [];
    return [{ path: i.path, value: Number(said) }];
  }));
}

type Repair = (json: unknown, issues: readonly Issue[], schema: z.ZodType, mending: Mending) => Repaired;

/** The repairs in order, each with its words for the cost note. Those that take items out of a list come last. */
const REPAIRS: readonly (readonly [words: string, repair: Repair])[] = [
  ['over-long text field(s) clipped to their limits', clipOverlongStrings],
  ['word(s) matched to their list', matchListWords],
  ['number(s) set to the limit they passed by a rounding error', nudgeNumbers],
  ['number(s) written as text read as numbers', numbersFromText],
  ['empty text(s) read as none', blankToNull],
  ['key(s) matched to their name', matchKeys],
  ['key(s) nobody asked for left out', dropUnknownKeys],
  ['list(s) with empty items', dropBlankItems],
  ['list(s) cut to their maximum', cutLists],
];

/** A schema checks some things only once the rest is right, so a result can show slips the answer did not. */
const ROUNDS = 3;

/** How many places a note names; it counts them all. */
const PLACES_SHOWN = 3;

/** One kind of repair for the cost note: how many, what was done, and the first few places. */
export function repairNote(words: string, places: readonly string[]): string {
  const more = places.length > PLACES_SHOWN ? `, and ${places.length - PLACES_SHOWN} more` : '';
  return `${places.length} ${words} (${places.slice(0, PLACES_SHOWN).join(', ')}${more})`;
}

/**
 * An answer as its schema takes it, mended where it was refused, and a note for each kind of repair. Refused all the
 * same: the result says what is still wrong with it, and no note is given.
 */
export function mendAnswer<T>(
  schema: z.ZodType<T>,
  answer: unknown,
): { parsed: z.ZodSafeParseResult<T>; notes: string[] } {
  const mending = ALLOWED.get(schema) ?? {};
  const done = new Map<string, string[]>();
  let json = answer;
  let parsed = schema.safeParse(json);
  for (let round = 0; round < ROUNDS && !parsed.success; round++) {
    const { issues } = parsed.error;
    let next = json;
    for (const [words, repair] of REPAIRS) {
      const r = repair(next, issues, schema, mending);
      next = r.json;
      if (r.places.length) done.set(words, [...(done.get(words) ?? []), ...r.places]);
    }
    if (next === json) break;
    json = next;
    parsed = schema.safeParse(json);
  }
  if (!parsed.success) return { parsed, notes: [] };
  return { parsed, notes: [...done].map(([words, places]) => repairNote(words, places)) };
}
