import { castKeyOf, wordsOver } from './plan.ts';
import type { CastIndex, CastPlan, ShotInput, StageWord } from './types.ts';
import type { ChoreographyOutput } from './schemas.ts';
import { derivedKey } from './story-keys.ts';

/**
 * A place as the story left it (KI-836, SW-097).
 *
 * A set is one picture of a place, and every shot of the place was staged in it: story 1's robbers smash the glass of
 * the depot's roof pyramid ("the glass gives way and a ladder goes twenty feet down"), and every later shot of the
 * roof showed the pyramid whole; they blow the depot's steel doors and its office window, and the doors stood shut in
 * every later shot of the depot. A picture cannot change, so the place needs another picture from the change on.
 *
 * Where the narration over a shot tells of a lasting change (broken, blown open, burnt, collapsed, forced open, torn
 * down, flooded, in ruins: CHANGES) to a part of the shot's place that its set's words name (a door, the glass, a
 * wall: PARTS, read strictly; never where the words are negated or only meant, "tried to break", "would blow", told as
 * hearsay, "the story goes that they blew the skylight", as story 1's legend was, or asked), the shots of
 * that place from then on are staged in an AFTER set: the same place, its picture painted from the set's own picture
 * with only that change (cast/service.ts), its words the set's own and the change. A later change to the place makes
 * another after set from that one. The shot of the change is staged in the after set where the words of the change
 * come in its first half and the place was shown before it (the change is then shown done while the narrator tells
 * of it), else from the next shot.
 * "From then on" is the narration's order: a story told out of order (a flashback to before the change) shows the
 * place as it is after.
 *
 * An after set is the place of the set it was made from (StageSet.place, place.ts): whoever stood there keeps their
 * spot, the camera carries on at a cut, what was left lying stays. At most AFTER_SETS_MAX are made a render; one that
 * cannot be had (its painting failed its checks, the budget, its earlier picture missing) leaves its shots in the
 * picture as it was, said so, and counted (the render's 'state' check: stateCheck).
 */

/** What a lasting change leaves a part of a place as (the words an after set's picture is painted from). */
export type ChangeState = 'broken' | 'blown open' | 'burnt' | 'collapsed' | 'forced open' | 'torn down' | 'flooded' | 'in ruins';

/** The most after sets a render makes (each is one more set painting). */
export const AFTER_SETS_MAX = 4;

/** The share of a shot's narration before which a change heard over it is shown done from the shot's start. */
export const CHANGE_SHOWN_FROM = 0.5;

type Pattern = readonly RegExp[];

/** The words of a lasting change, as token sequences, and what each leaves a part as. */
const CHANGES: readonly { state: ChangeState; patterns: readonly Pattern[]; forwardOnly?: true }[] = [
  // "broke down the door", "break open the safe": what is broken is after it ("the guard broke down" is no door broken).
  { state: 'forced open', patterns: [[/^(break|breaks|breaking|broke|broken)$/, /^(down|open)$/]], forwardOnly: true },
  { state: 'forced open', patterns: [[/^(burst|bursts|bursting)$/, /^open$/]] },
  {
    state: 'broken',
    patterns: [
      [/^(break|breaks|breaking|broke|broken|smash|smashes|smashing|smashed|shatter|shatters|shattering|shattered|breach|breaches|breaching|breached|burst|bursts|bursting)$/],
      [/^(give|gives|giving|gave|given)$/, /^way$/],
      [/^(cave|caves|caving|caved)$/, /^in$/],
    ],
  },
  { state: 'blown open', patterns: [[/^(blow|blows|blowing|blew|blown|blast|blasts|blasting|blasted)$/]] },
  {
    state: 'burnt',
    patterns: [
      [/^(burn|burns|burning|burned|burnt|torch|torches|torched|gut|guts|gutted|gutting)$/],
      [/^(set|sets|setting)$/, /^fire$/, /^to$/],
      [/^(set|sets|setting)$/, /^fire$/],
      [/^(set|sets|setting)$/, /^on$/, /^fire$/],
      [/^(go|goes|going|went|gone)$/, /^up$/, /^in$/, /^flames$/],
    ],
  },
  {
    state: 'collapsed',
    patterns: [
      [/^(collapse|collapses|collapsing|collapsed|crumble|crumbles|crumbling|crumbled|topple|topples|toppling|toppled)$/],
      [/^(fall|falls|falling|fell|fallen)$/, /^down$/],
    ],
  },
  {
    state: 'forced open',
    patterns: [
      [/^(cut|cuts|cutting|saw|saws|sawing|sawed|sawn|drill|drills|drilling|drilled)$/, /^(through|open)$/],
      [/^(kick|kicks|kicking|kicked|force|forces|forcing|forced|pry|pries|prying|pried|prise|prises|prising|prised|jemmy|jemmied)$/, /^(in|open|down)$/],
    ],
  },
  {
    state: 'torn down',
    patterns: [
      [/^(tear|tears|tearing|tore|torn)$/, /^down$/],
      [/^(demolish|demolishes|demolishing|demolished|raze|razes|razing|razed|bulldoze|bulldozes|bulldozing|bulldozed)$/],
      [/^(knock|knocks|knocking|knocked)$/, /^down$/],
    ],
  },
  { state: 'flooded', patterns: [[/^(flood|floods|flooding|flooded)$/]] },
  { state: 'in ruins', patterns: [[/^(destroy|destroys|destroying|destroyed|wreck|wrecks|wrecking|wrecked|ruin|ruins|ruining|ruined|devastate|devastates|devastating|devastated|obliterate|obliterates|obliterating|obliterated|level|levels|levelling|leveling|levelled|leveled)$/]] },
];

/**
 * A change whose words stand round its objects ("set the barn on fire", "forced the door open", "kicked the gate in"):
 * its first word, and the words that end it within a few words, in its clause. What it is done to is between them.
 */
const GAPPED: readonly { state: ChangeState; first: RegExp; last: readonly Pattern[] }[] = [
  { state: 'burnt', first: /^(set|sets|setting)$/, last: [[/^on$/, /^fire$/], [/^(alight|ablaze)$/]] },
  { state: 'forced open', first: /^(force|forces|forcing|forced|pry|pries|prying|pried|prise|prises|prising|prised|kick|kicks|kicking|kicked|jemmy|jemmied|lever|levers|levering|levered|wrench|wrenches|wrenching|wrenched)$/, last: [[/^(open|in|down)$/]] },
  { state: 'forced open', first: /^(break|breaks|breaking|broke)$/, last: [[/^(open|down)$/]] },
];

/** The most words between a gapped change's first word and the words that end it. */
const GAP_MAX = 4;

/** The word after a "break" or a "burst" (past "the", "their") that makes it no breaking of a thing (a break-in, breaking the news, bursting through a door). */
const NOT_BROKEN_AFTER = /^(out|free|away|even|up|into|in|through|news|record|records|ground|bread|cover|silence|rules|rule|law|laws|ranks|camp|promise|promises|deal|story|heart|hearts|loose|off|ice|bank|spell|habit|tie|deadlock|stalemate|curse|cycle|streak|word|oath|fast|tradition|code|case|contract|agreement|mould|mold|forth|onto|upon|across|from|out|sound|tears|laughter|into)$/;

/** The word after a "blow" (past "the", "a") that makes it no blast (a whistle, a kiss, a mind, the wind through a room). */
const NOT_BLOWN_AFTER = /^(whistle|whistles|kiss|kisses|mind|minds|nose|cover|smoke|bubbles|away|over|trumpet|horn|horns|candle|candles|chance|deadline|budget|lead|fuse|gasket|top|raspberry)$/;

/** The word after a "blow" (not a "blast") that makes it wind or breath (the wind blew through the broken windows). */
const BLOWN_BY_WIND_AFTER = /^(through|in|across|along|around|round|past|gently|hard|cold|warm)$/;

/** The words a thing's name starts with ("the", "their"): skipped to the word a "break" or a "blow" is of. */
const DETERMINER = /^(a|an|the|its|their|his|her|our|your|my|this|that|these|those)$/;

/** The words that start an object (after the change word: it then has one, and what stands before it did the change). */
const OBJECT_START = /^(a|an|the|its|their|his|her|our|your|my|this|that|these|those|some|more|every|each|all|both|several|many|one|two|three|four|it)$/;

/** A person a change word is done to ("blasted them with a water cannon"): no part of a place is changed. */
const PERSON_OBJECT = /^(them|him|us|me|you|everyone|everybody|someone|somebody|anyone|anybody|people|guards?|police|officers?|crowds?|soldiers?)$/;

/** Words after a change's objects that lead to something else: what it was done with, where to, by whom. */
const NOT_OBJECT = /^(with|at|to|towards|toward|for|from|past|near|beside|by|using|like|into|onto|than)$/;

/** A sentence that tells of a change as hearsay ("the story goes that they blew the skylight"): what is told is not shown. */
const HEARSAY: readonly Pattern[] = [
  [/^(story|stories|legend|legends|myth|tale)$/, /^(goes|went|go|has|had|says|said|tells|told)$/],
  [/^(supposedly|reportedly|allegedly|rumou?red|rumou?rs?|mythically|legendarily)$/],
  [/^(some|people|they|many)$/, /^(say|said|claim|claimed|believe|believed)$/],
  [/^(is|was|were|are)$/, /^(said|claimed|rumou?red|supposed|believed)$/],
  [/^(it's|its)$/, /^said$/],
];

/** The forms of a change word that, after "the" or "a", say what a thing is ("a broken window"), not that it changed. */
const PARTICIPLE = /^(broken|smashed|shattered|breached|burst|blasted|blown|burnt|burned|torched|gutted|collapsed|crumbled|toppled|fallen|flooded|demolished|razed|bulldozed|torn|knocked|destroyed|wrecked|ruined|devastated|obliterated|levelled|leveled)$/;

/** A word just before the change that makes it not done: negated, tried, meant, nearly. */
const NOT_DONE = /^(not|never|no|didn't|don't|doesn't|couldn't|can't|cannot|won't|wouldn't|isn't|wasn't|weren't|aren't|hadn't|haven't|hasn't|failed|fail|fails|tried|try|tries|trying|attempt|attempts|attempted|would|could|might|may|will|shall|plan|plans|planned|planning|going|wanted|want|wants|nearly|almost|threatened|threaten|threatens|if|to|unless|without)$/;

/** The parts of a place a story changes for good (its set's words must name the part: read strictly). */
const PARTS = new Set([
  'glass', 'pane', 'window', 'windowpane', 'skylight', 'door', 'doorway', 'gate', 'wall', 'roof', 'ceiling', 'floor', 'fence', 'lock', 'padlock', 'cage', 'vault', 'safe', 'shutter', 'barrier', 'bridge', 'tower', 'statue', 'dome', 'pyramid', 'house', 'building', 'barn', 'hut', 'shed', 'church', 'temple', 'cabin', 'warehouse', 'hangar', 'tent', 'palace', 'castle', 'tomb', 'dam', 'mast', 'chimney', 'stage', 'counter', 'display', 'cabinet',
]);

/** Words that end a clause: a change and a part on either side of one are not of one another. */
const CLAUSE_BREAK = /^(but|then|while|as|when|so|because|after|before|until|where|which|who|though|although|once|since|whereas)$/;

/** Words of no meaning in a part's name (never taken into it). */
const STOP = new Set(['a', 'an', 'the', 'its', 'their', 'his', 'her', 'our', 'your', 'my', 'this', 'that', 'these', 'those', 'of', 'with', 'and', 'or', 'in', 'on', 'at', 'to', 'by', 'for', 'from', 'more', 'some', 'one', 'two', 'three', 'four', 'all', 'every', 'each', 'other']);

/** A word's plain form (plural off). */
export const lemmaOf = (w: string): string => (w.endsWith('ies') && w.length > 4 ? `${w.slice(0, -3)}y` : /(ches|shes|xes|sses)$/.test(w) ? w.slice(0, -2) : w.endsWith('s') && !w.endsWith('ss') && w.length > 3 ? w.slice(0, -1) : w);

/** A text's words as the parts check reads them (lower case, letters and apostrophes). */
const wordsIn = (text: string): string[] => text.toLowerCase().replace(/[’`]/g, "'").split(/[^a-z']+/).map((w) => w.replace(/^'+|'+$/g, '')).filter(Boolean);

interface Token {
  w: string;
  /** The clause ends after this word (its written form ends a sentence or a clause). */
  end: boolean;
  /** The sentence ends after this word (. ! ?), and with a question mark. */
  sentence: boolean;
  question: boolean;
}

const tokensOf = (words: readonly StageWord[]): Token[] =>
  words.flatMap((x) => {
    const ws = wordsIn(x.text);
    const written = x.written ?? '';
    const end = /[.!?;:]["')\]]*$/.test(written);
    const sentence = /[.!?]["')\]]*$/.test(written);
    const question = /\?["')\]]*$/.test(written);
    return ws.map((w, k) => ({ w, end: end && k === ws.length - 1, sentence: sentence && k === ws.length - 1, question: question && k === ws.length - 1 }));
  });

/** A lasting change heard over a shot, to parts its set names. */
export interface PlaceChange {
  shot: string;
  /** The set the shot is staged in when the change is heard. */
  set: string;
  state: ChangeState;
  /** The parts as heard, each with the words before it its set also names ("steel door", "bulletproof office window"). */
  parts: string[];
  /** Their plain heads ("door", "window"). */
  heads: string[];
  /** Where in the shot's narration the change is heard (0: its first word, 1: its last). */
  share: number;
}

/** The match of one change pattern at token i, or 0. */
const matchAt = (tokens: readonly Token[], i: number, p: Pattern): number => {
  for (let k = 0; k < p.length; k++) {
    const t = tokens[i + k];
    if (!t || !p[k]!.test(t.w)) return 0;
    if (k < p.length - 1 && t.end) return 0;
  }
  return p.length;
};

/** The first word from `k` on that is not "the", "a", "their" (the word a "break" or a "blow" is of). */
const contentFrom = (tokens: readonly Token[], k: number): string => {
  while (tokens[k] && DETERMINER.test(tokens[k]!.w) && !tokens[k]!.end) k++;
  return tokens[k]?.w ?? '';
};

/** Whether the sentence a change is heard in tells it as hearsay before it, or asks it. */
const toldNotDone = (tokens: readonly Token[], i: number): boolean => {
  let from = i;
  while (from > 0 && !tokens[from - 1]!.sentence) from--;
  for (let k = from; k < i; k++) if (HEARSAY.some((p) => matchAt(tokens, k, p))) return true;
  let to = i;
  while (to < tokens.length - 1 && !tokens[to]!.sentence) to++;
  return tokens[to]!.question;
};

/**
 * The lasting changes heard over a shot to the parts of a place described by `description` (its set's words): each
 * change word with the parts its set names in its clause: after it (its objects: "blow a steel door, more doors and a
 * bulletproof office window"), or, where it has none, a few words before it (its subject: "the glass gives way").
 * Never a change only told of (negated, tried or meant: "tried to break"; hearsay: "the story goes that they blew";
 * asked: "did they blow the door?"), a thing as it is ("a broken window"), a change done to people ("blasted them"),
 * or another sense of the word ("break the news", "blow the whistle", "the wind blew through").
 */
export function changesHeard(words: readonly StageWord[], description: string): Omit<PlaceChange, 'shot' | 'set'>[] {
  const tokens = tokensOf(words);
  if (!tokens.length) return [];
  const named = new Set(wordsIn(description).map(lemmaOf));
  const isPart = (w: string) => PARTS.has(lemmaOf(w)) && named.has(lemmaOf(w));
  // Every change word first (a list of objects ends where another change word begins: "the glass shattered and the
  // door blew open" breaks the glass and blows the door).
  // A gapped change ("set the barn on fire") is that one change: its objects are the words between (`until`).
  const hits: { i: number; state: ChangeState; len: number; forwardOnly: boolean; until?: number }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    let hit: (typeof hits)[number] | null = null;
    for (const g of GAPPED) {
      if (!g.first.test(tokens[i]!.w) || tokens[i]!.end) continue;
      for (let j = i + 2; j <= Math.min(tokens.length - 1, i + 1 + GAP_MAX) && !tokens[j - 1]!.end && !CLAUSE_BREAK.test(tokens[j - 1]!.w); j++) {
        const len = g.last.reduce((n, p) => n || matchAt(tokens, j, p), 0);
        if (len) {
          hit = { i, state: g.state, len: 1, forwardOnly: true, until: j };
          break;
        }
      }
      if (hit) break;
    }
    for (const c of CHANGES) {
      if (hit) break;
      for (const p of c.patterns) {
        const len = matchAt(tokens, i, p);
        if (len) {
          hit = { i, state: c.state, len, forwardOnly: !!c.forwardOnly };
          break;
        }
      }
    }
    if (!hit) continue;
    hits.push(hit);
    i = (hit.until ?? i + hit.len) - 1;
  }
  const starts = new Set(hits.map((h) => h.i));
  const out: Omit<PlaceChange, 'shot' | 'set'>[] = [];
  for (const hit of hits) {
    const { i } = hit;
    const last = tokens[i + hit.len - 1]!;
    const verb = tokens[i]!.w;
    const next = last.end ? '' : contentFrom(tokens, i + hit.len);
    const nextWord = last.end ? '' : (tokens[i + hit.len]?.w ?? '');
    if (hit.len === 1 && /^(break|breaks|breaking|broke|broken|burst|bursts|bursting)$/.test(verb) && NOT_BROKEN_AFTER.test(next)) continue;
    if (hit.state === 'blown open' && NOT_BLOWN_AFTER.test(next)) continue;
    if (/^(blow|blows|blowing|blew|blown)$/.test(verb) && BLOWN_BY_WIND_AFTER.test(nextWord)) continue;
    if (PERSON_OBJECT.test(nextWord)) continue;
    // A thing as it is ("the broken window", "a burnt barn"), not a change heard.
    const before = tokens[i - 1];
    if (hit.len === 1 && PARTICIPLE.test(verb) && before && !before.end && DETERMINER.test(before.w)) continue;
    // Not done: a word of negation, trying or meaning just before it, in its clause; hearsay; a question.
    let undone = false;
    for (let k = i - 1; k >= Math.max(0, i - 3); k--) {
      if (tokens[k]!.end || CLAUSE_BREAK.test(tokens[k]!.w)) break;
      if (NOT_DONE.test(tokens[k]!.w)) {
        undone = true;
        break;
      }
    }
    if (undone || toldNotDone(tokens, i)) continue;
    // Its objects: up to 10 words on (a list joined by "and" goes on; a new subject after "and", another change word,
    // or what it was done with or where to does not).
    const found: { at: number }[] = [];
    if (!last.end) {
      for (let k = i + hit.len; k < Math.min(tokens.length, hit.until ?? i + hit.len + 10); k++) {
        const t = tokens[k]!;
        if (CLAUSE_BREAK.test(t.w) || NOT_OBJECT.test(t.w) || starts.has(k)) break;
        if (t.w === 'and' || t.w === 'or') {
          if (/^(they|he|she|it|we|you|i|then|there)$/.test(tokens[k + 1]?.w ?? '')) break;
          // "... and the door blew open": what follows has its own change word, so it is its own clause.
          let own = false;
          for (let j = k + 1; j < Math.min(tokens.length, k + 6); j++) {
            if (starts.has(j)) own = true;
            if (own || tokens[j]!.end || CLAUSE_BREAK.test(tokens[j]!.w)) break;
          }
          if (own) break;
        }
        if (isPart(t.w)) found.push({ at: k });
        if (t.end) break;
      }
    }
    // Its subject, where it has no object (up to 4 words back, never past "and"): "the glass gives way".
    if (!found.length && !hit.forwardOnly && !OBJECT_START.test(nextWord)) {
      for (let k = i - 1; k >= Math.max(0, i - 4); k--) {
        const t = tokens[k]!;
        if (t.end || CLAUSE_BREAK.test(t.w) || t.w === 'and' || t.w === 'or') break;
        if (isPart(t.w)) found.push({ at: k });
      }
    }
    if (!found.length) continue;
    // Each part as heard: its word, with the words just before it that its set also names ("steel door").
    const parts: string[] = [];
    const heads: string[] = [];
    for (const { at } of found.sort((a, b) => a.at - b.at)) {
      const head = lemmaOf(tokens[at]!.w);
      const run: string[] = [tokens[at]!.w];
      for (let k = at - 1; k >= Math.max(0, at - 2); k--) {
        const t = tokens[k]!;
        if (t.end || STOP.has(t.w) || !named.has(lemmaOf(t.w))) break;
        run.unshift(t.w);
      }
      const known = heads.indexOf(head);
      // A part heard twice ("a steel door, more doors") is named once, as many where it was heard as many.
      if (known >= 0) {
        if (tokens[at]!.w !== head && parts[known]!.endsWith(head)) parts[known] = `${parts[known]!.slice(0, -head.length)}${tokens[at]!.w}`;
        continue;
      }
      // A part inside another's name ("office" of "office window") is that part.
      if (found.some((f) => f.at > at && f.at - at <= 2 && named.has(lemmaOf(tokens[f.at]!.w)) && tokens.slice(at + 1, f.at).every((t) => !STOP.has(t.w)))) continue;
      heads.push(head);
      parts.push(run.join(' '));
    }
    out.push({ state: hit.state, parts, heads, share: tokens.length > 1 ? i / (tokens.length - 1) : 0 });
  }
  return out;
}

/** Every part a story may change, as the words of one place: the estimate reads the narration before any set is planned. */
const ANY_PLACE = [...PARTS].join(' ');

/**
 * How many pictures of places as the story left them a render of these shots may paint, as its estimate counts them:
 * one for each shot a lasting change to a part of a place is heard over, at most AFTER_SETS_MAX (a render that paints
 * fewer, its places not naming the part or the change heard late in a place's last shot, spends less).
 */
export function afterSetsHeard(shots: readonly ShotInput[], words: readonly StageWord[]): number {
  let n = 0;
  for (const shot of shots) if (changesHeard(wordsOver(words, shot), ANY_PLACE).length) n += 1;
  return Math.min(AFTER_SETS_MAX, n);
}

/** The words that say a part is already so (a set painted as it is after: "the broken pyramid pane"). */
const ALREADY: Record<ChangeState, string> = {
  broken: '(?:broken|smashed|shattered|cracked)',
  'blown open': '(?:blown|blasted|wrecked)',
  burnt: '(?:burnt|burned|charred|scorched|ruined)',
  collapsed: '(?:collapsed|fallen|ruined)',
  'forced open': '(?:forced|cut|prised|pried|open)',
  'torn down': '(?:torn|demolished|ruined)',
  flooded: '(?:flooded)',
  'in ruins': '(?:ruined|ruins|destroyed|wrecked|rubble)',
};

/** Whether a set's words already say the part is so: the word of the state within three words of the part's. */
export const alreadySo = (description: string, state: ChangeState, head: string): boolean => {
  const so = ALREADY[state];
  const part = `${head.replace(/[^a-z]/g, '')}\\w*`;
  return new RegExp(`\\b${so}\\W+(?:[a-z'-]+\\W+){0,3}${part}\\b|\\b${part}\\W+(?:[a-z'-]+\\W+){0,3}${so}\\b`, 'i').test(description);
};

/** What an after set's picture is painted from: the parts and what each change left them as ("its glass broken"). */
export const changeWords = (changes: readonly Pick<PlaceChange, 'state' | 'parts'>[]): string => {
  const byState = new Map<ChangeState, string[]>();
  for (const c of changes) byState.set(c.state, [...(byState.get(c.state) ?? []), ...c.parts.filter((p) => !byState.get(c.state)?.includes(p))]);
  const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
  return [...byState].map(([state, parts]) => `its ${list(parts)} ${state}`).join('; ');
};

/** An after set: the place it is a later picture of, and the change. */
export interface AfterOf {
  /** The set this one is the same place as, before the change (itself perhaps an after set). */
  of: string;
  /** What is changed, in words ("its glass broken"). */
  change: string;
}

export interface PlacesAfter {
  /** The plan with the after sets, each with its shots (taken from the set it was made from). */
  plan: CastPlan;
  /** Each after set by its key. */
  after: ReadonlyMap<string, AfterOf>;
  /** A shot staged in an after set → that set. */
  moved: ReadonlyMap<string, string>;
  /** The changes no after set shows (over AFTER_SETS_MAX, or one that could not be had: `skip`). */
  left: PlaceChange[];
  /** The shots after such a change, staged in the place as it was. */
  shownBefore: string[];
  /** Each change found, for the render's report. */
  changes: PlaceChange[];
  notes: string[];
}

/** The plain key of a set's earliest picture (an after set's chain followed back to the set it began as). */
export function placeRootOf(key: string, after: ReadonlyMap<string, AfterOf> | ((key: string) => AfterOf | undefined)): string {
  const get = typeof after === 'function' ? after : (k: string) => after.get(k);
  const seen = new Set<string>();
  let k = key;
  while (!seen.has(k)) {
    seen.add(k);
    const a = get(k);
    if (!a) return k;
    k = a.of;
  }
  return k;
}

type PlanSet = CastPlan['sets'][number];

/** The parts a change's words name ("its steel doors and bulletproof office window blown open" → door, window). */
const partsOf = (change: string): string[] => [...new Set(wordsIn(change).map(lemmaOf).filter((w) => PARTS.has(w)))];

/**
 * The plan with each place the story changes staged as it is after from the change on (see the top of this file).
 * `skip`: after sets that could not be had (their shots stay in the picture as it was). A set the plan already has
 * as an after set (the plan of this render settled again) is taken as it is: its words say the change, so the change
 * is not heard again over its shots, and the plan comes back as it was.
 */
export function placesAfter(plan: CastPlan, shots: readonly ShotInput[], words: readonly StageWord[], cast: Pick<CastIndex, 'sets'> | null = null, skip: ReadonlySet<string> = new Set()): PlacesAfter {
  const sets = new Map<string, PlanSet>(plan.sets.map((s) => [s.key, { ...s, shots: [...s.shots] }] as const));
  const after = new Map<string, AfterOf>();
  for (const s of plan.sets) if (s.after) after.set(s.key, s.after);
  const current = new Map<string, string>();
  for (const s of plan.sets) for (const k of s.shots) if (!current.has(k)) current.set(k, s.key);
  const ordered = [...shots].sort((a, b) => a.startMs - b.startMs || a.key.localeCompare(b.key));
  const moved = new Map<string, string>();
  const left: PlaceChange[] = [];
  const shownBefore: string[] = [];
  const changes: PlaceChange[] = [];
  const notes: string[] = [];
  // A set's chain back to the set it began as, latest first (an after set of an after set changes only what is new).
  const chainOf = (key: string): string[] => {
    const out: string[] = [];
    for (let k: string | undefined = key; k && !out.includes(k); k = after.get(k)?.of) out.push(k);
    return out;
  };
  const changedIn = (key: string): Set<string> => new Set(chainOf(key).flatMap((k) => partsOf(after.get(k)?.change ?? '')));
  // The after sets the plan has already count against the most a render makes (the plan settled again makes no more).
  let made = plan.sets.filter((s) => s.after && !s.reuse).length;
  for (const shot of ordered) {
    const key = current.get(shot.key);
    const set = key ? sets.get(key) : undefined;
    if (!key || !set) continue;
    const done = changedIn(key);
    const heard = changesHeard(wordsOver(words, shot), set.description)
      .map((c) => ({ ...c, parts: c.parts.filter((_, k) => !done.has(c.heads[k]!)), heads: c.heads.filter((h) => !done.has(h)) }))
      .map((c) => {
        const keep = c.heads.map((h) => !alreadySo(set.description, c.state, h));
        return { ...c, parts: c.parts.filter((_, k) => keep[k]), heads: c.heads.filter((_, k) => keep[k]) };
      })
      .filter((c) => c.heads.length);
    if (!heard.length) continue;
    const found = heard.map((c) => ({ ...c, shot: shot.key, set: key }));
    changes.push(...found);
    const change = changeWords(heard).slice(0, 300);
    const heads = [...new Set(heard.flatMap((c) => c.heads))];
    // The place as the story left it is the story's own picture too (KI-895): its key ends in the tag the place's key
    // carries.
    const afterKey = derivedKey(key, (plain) => castKeyOf(`${plain} after ${heads.join(' ')} ${[...new Set(heard.map((c) => c.state))].join(' ')}`));
    // The shot of the change shows the place as it is after where the change is heard in its first half, unless the
    // place has no shot before it (its picture as it was is then shown nowhere, and the after set is painted from it).
    const before = ordered.some((t) => current.get(t.key) === key && t.startMs < shot.startMs);
    const from = Math.min(...heard.map((c) => c.share)) < CHANGE_SHOWN_FROM && before;
    const later = ordered.filter((t) => current.get(t.key) === key && (t.startMs > shot.startMs || (t.key === shot.key && from)));
    if (!later.length) continue;
    const why = skip.has(afterKey) ? 'its picture as it is after could not be had' : made >= AFTER_SETS_MAX ? `this render has made its ${AFTER_SETS_MAX} pictures of places as they are after` : null;
    if (why) {
      left.push(...found);
      shownBefore.push(...later.map((t) => t.key).filter((k) => !shownBefore.includes(k)));
      notes.push(`${shot.key}: ${change} (${key}); ${why}, so ${later.map((t) => t.key).join(', ')} show${later.length === 1 ? 's' : ''} the place as it was (KI-836)`);
      continue;
    }
    made += 1;
    // Its words: the words of the set the place began as, and every change to it so far, earliest first.
    const chain = chainOf(key);
    const root = sets.get(chain.at(-1)!) ?? set;
    const story = [...chain.reverse().flatMap((k) => (after.get(k) ? [after.get(k)!.change] : [])), change].join('; ');
    const description = `${root.description.replace(/[.\s]+$/, '')}; as it is after: ${story}`.slice(0, 800);
    const name = `${root.name ?? root.key} (after: ${story})`.slice(0, 120);
    const reuse = !!cast?.sets.some((s) => s.key === afterKey);
    sets.set(afterKey, { ...set, key: afterKey, name, description, reuse, shots: [], after: { of: key, change } });
    after.set(afterKey, { of: key, change });
    for (const t of later) {
      current.set(t.key, afterKey);
      moved.set(t.key, afterKey);
    }
    notes.push(`${shot.key}: ${change} (${key}): ${later.map((t) => t.key).join(', ')} ${later.length === 1 ? 'is' : 'are'} staged in ${afterKey}, the same place as it is after, painted from its picture (KI-836)`);
  }
  if (!moved.size) return { plan, after, moved, left, shownBefore, changes, notes };
  const out = [...sets.values()].map((s) => ({ ...s, shots: s.shots.filter((k) => !moved.has(k)) }));
  for (const t of ordered) {
    const to = moved.get(t.key);
    if (to) out.find((s) => s.key === to)?.shots.push(t.key);
  }
  return { plan: { ...plan, sets: out }, after, moved, left, shownBefore, changes, notes };
}

/**
 * A choreography answer with each scene staged in the picture of its place the plan has for its shot: a shot after a
 * change staged in the place (any picture of it) is staged in its after set, and one before the change staged in an
 * after set (a re-staging may name any set it was briefed on) in the picture as it was. A scene the choreographer put
 * in another place is left.
 */
export function inAfterSets<T extends ChoreographyOutput | null | undefined>(out: T, places: Pick<PlacesAfter, 'plan' | 'after'>): T {
  if (!out || !places.after.size) return out;
  const root = (k: string) => placeRootOf(k, places.after);
  const planned = new Map<string, string>();
  for (const s of places.plan.sets) for (const k of s.shots) if (!planned.has(k)) planned.set(k, s.key);
  let changed = false;
  const scenes = out.scenes.map((s) => {
    const to = planned.get(s.shotKey);
    if (!to || !s.set || s.set === to || root(s.set) !== root(to)) return s;
    changed = true;
    return { ...s, set: to };
  });
  return changed ? ({ ...out, scenes } as T) : out;
}

/**
 * A choreography answer with each scene staged in an after set staged in the set that place began as (the plan the
 * answer was asked with is settled again before the render: its after sets are made again from the settled plan,
 * inAfterSets). The answer itself where it names none.
 */
export function outOfAfterSets<T extends ChoreographyOutput | null | undefined>(out: T, after: ReadonlyMap<string, AfterOf>): T {
  if (!out || !after.size || !out.scenes.some((s) => s.set !== null && after.has(s.set))) return out;
  return { ...out, scenes: out.scenes.map((s) => (s.set !== null && after.has(s.set) ? { ...s, set: placeRootOf(s.set, after) } : s)) } as T;
}

/** How many changes a set's picture is from the picture its place began as (0: none; painted after the one before). */
export const afterDepthOf = (key: string, after: ReadonlyMap<string, AfterOf>): number => {
  let n = 0;
  const seen = new Set<string>();
  for (let k = key; after.has(k) && !seen.has(k); k = after.get(k)!.of) {
    seen.add(k);
    n += 1;
  }
  return n;
};

/**
 * A map by set picture with each after set's picture given what the picture its place began as has (the story's own
 * vehicles parked there, KI-803: the place as the story left it still has them).
 */
export function withAfterPictures<V>(byPicture: ReadonlyMap<string, V> | undefined, after: ReadonlyMap<string, AfterOf>, pathOf: (key: string) => string): ReadonlyMap<string, V> | undefined {
  if (!byPicture || !after.size) return byPicture;
  const out = new Map(byPicture);
  for (const key of after.keys()) {
    const v = byPicture.get(pathOf(placeRootOf(key, after)));
    if (v !== undefined && !out.has(pathOf(key))) out.set(pathOf(key), v);
  }
  return out;
}

/** The render's report line (information: STATE-1, KI-836): the places shown as the story left them, and what was not. */
export function stateCheck(places: Pick<PlacesAfter, 'changes' | 'after' | 'moved' | 'shownBefore' | 'left'>): { name: string; ok: boolean; detail: string } {
  const shown = places.changes.length - places.left.length;
  const sets = [...places.after.keys()];
  return {
    name: 'state',
    ok: places.shownBefore.length === 0,
    detail: `${places.changes.length} lasting change(s) to a place heard; ${shown} shown, in ${sets.length} picture(s) of the place as it is after (${places.moved.size} shot(s) staged in them); ${places.shownBefore.length} shot(s) after a change left in the place as it was${places.shownBefore.length ? `: ${places.shownBefore.slice(0, 8).join(', ')}${places.shownBefore.length > 8 ? ', …' : ''}` : ''}`,
  };
}
