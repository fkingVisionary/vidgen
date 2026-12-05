import {
  RENDER_LIMITS,
  RENDER_SPEC_VERSION,
  RenderSpec,
  TRANSITION_MS,
  type RenderBoundary,
  type RenderScene,
  type RenderStylePack,
  type RenderTitleFlashParams,
  type TitleFlashActor,
  type TitleFlashEntrance,
  type TitleFlashProp,
  type TitleFlashWord,
} from '@docengine/core';

/**
 * The title flash (SW-033): an episode's COLD_OPEN when its format gives the
 * part `style: 'TITLE_FLASH'`. Three to five seconds: the episode's title, as
 * the narrator reads it, slamming onto the screen word by word in the brand's
 * title font and colours, over a stage themed to the episode, with one or two
 * of the episode's own story people in front and a prop or two of its stories
 * on the floor; the people run off, a sting plays, and it cuts straight into
 * the introduction. Pure: the theme, the cast, the layout, the timing, the
 * sounds and the spec. The frame render (frame-render.ts) and the channel
 * page's title preview (apps/api) feed it.
 *
 * The narrator mascot is not drawn: the introduction that follows at once is
 * his, full frame; in a 3-5 s flash his corner (the frame's bottom-left
 * quarter) would take the width the title needs to be read on a phone.
 */

// ── Timing ───────────────────────────────────────────────────────────────────

/** The flash's timing (ms). A change here changes every flash: bump FRAME_RENDER_VERSION with it. */
export const TITLE_FLASH_TIMING = {
  /** The narration starts this long in (the connective segments' lead). */
  leadMs: 400,
  /** The flash runs at least this long, and at most this long when the title is read in time. */
  minMs: 3000,
  maxMs: 5000,
  /** After the read: the full title held, then the run-off and the sting. */
  tailMs: 1300,
  /** The shortest tail (a long title): the run-off still plays in full. */
  minTailMs: 1000,
  /** The people run off this long before the end (their dash and the sting), and never before the last word has landed plus holdMs. */
  runOffBeforeEndMs: 900,
  holdMs: 250,
  /** The second runner leaves this long after the first. */
  runStaggerMs: 120,
  /** The people come in at these times, the props drop at these. */
  enterMs: [0, 120],
  propMs: [180, 320],
} as const;

/** The flash's own fade in and dip out (ms): three frames each, so it slams in and cuts to the introduction. */
export const TITLE_FLASH_BOUNDARY: RenderBoundary = { fadeInMs: 100, dipOutMs: 100 };

/** The flash's length for a narration of `narrationMs`: the lead, the read, the tail, within 3-5 s when the title fits. */
export function titleFlashMs(narrationMs: number): { durationMs: number; tailMs: number } {
  const T = TITLE_FLASH_TIMING;
  const read = T.leadMs + Math.max(0, Math.round(narrationMs));
  const durationMs = Math.max(read + T.minTailMs, Math.min(T.maxMs, Math.max(T.minMs, read + T.tailMs)));
  return { durationMs, tailMs: durationMs - read };
}

// ── The theme ────────────────────────────────────────────────────────────────

/** The themes a flash is dressed in. Every colour is one of the brand's (or a tint of one, as the stage's rays are). */
export const TITLE_FLASH_THEMES = {
  'case-file': {
    label: 'Case file (a detective look: a spotlight on a dark stage)',
    backdrop: { kind: 'spotlight', colour: '#0B0B0E', second: '#FFD700', floor: '#1A1A20', floorY: 0.86 },
    colours: { text: '#FFFFFF', accent: '#FFD700', outline: '#0B0B0E' },
    /** The pose the people stand in, in order of preference (a pose the library has). */
    stand: ['think', 'point', 'neutral'],
    /** Words that make a prop fit the theme (in its key, name or description). */
    props: ['magnifying', 'lamp', 'lantern', 'letter', 'map', 'note', 'paper', 'ledger', 'book', 'key', 'rope', 'footprint', 'candle'],
    sting: 'a short tense detective sting, a muted trumpet stab over a plucked double bass',
    keywords: ['mystery', 'mysteries', 'mysterious', 'unsolved', 'solved', 'vanish', 'disappear', 'missing', 'crime', 'murder', 'theft', 'thief', 'heist', 'detective', 'case', 'cases', 'secret', 'conspiracy', 'hoax', 'fraud', 'swindle', 'forger', 'spy', 'spies', 'clue', 'evidence', 'suspect', 'investigation', 'strange', 'puzzle', 'riddle'],
  },
  money: {
    label: 'Money (the brand yellow, turning rays)',
    backdrop: { kind: 'rays', colour: '#FFD700', second: '#FFE34D', floor: '#0B0B0E', floorY: 0.86 },
    colours: { text: '#FFFFFF', accent: '#E53935', outline: '#0B0B0E' },
    stand: ['cheer', 'shocked', 'neutral'],
    props: ['coin', 'purse', 'chest', 'ledger', 'scale', 'sack', 'bag', 'note', 'banknote', 'money', 'gold', 'till', 'box', 'counting'],
    sting: 'a bright cartoon cash register ding with a jingle of coins',
    keywords: ['money', 'coin', 'coins', 'cash', 'price', 'prices', 'inflation', 'bank', 'banks', 'market', 'markets', 'debt', 'gold', 'economy', 'economic', 'currency', 'currencies', 'bubble', 'bounty', 'bounties', 'tax', 'taxes', 'trade', 'profit', 'fortune', 'worth', 'wealth', 'rich', 'pay', 'paid', 'wage', 'wages', 'budget', 'dollar', 'dollars', 'mint', 'counterfeit', 'edict', 'cost', 'costs'],
  },
  disaster: {
    label: 'Disaster (the brand red, turning rays)',
    backdrop: { kind: 'rays', colour: '#E53935', second: '#EC6461', floor: '#0B0B0E', floorY: 0.86 },
    colours: { text: '#FFFFFF', accent: '#FFD700', outline: '#0B0B0E' },
    stand: ['shocked', 'neutral'],
    props: ['bucket', 'barrel', 'crate', 'rope', 'ladder', 'sign', 'lantern'],
    sting: 'a short dramatic cartoon orchestra hit with a cymbal',
    keywords: ['disaster', 'disasters', 'fire', 'fires', 'flood', 'floods', 'plague', 'storm', 'earthquake', 'explosion', 'exploded', 'wreck', 'shipwreck', 'sank', 'sinking', 'collapse', 'collapsed', 'epidemic', 'catastrophe', 'eruption', 'volcano', 'famine', 'crash', 'deadly'],
  },
  'say-what': {
    label: 'Say What? (the brand yellow, turning rays)',
    backdrop: { kind: 'rays', colour: '#FFD700', second: '#FFE34D', floor: '#0B0B0E', floorY: 0.86 },
    colours: { text: '#FFFFFF', accent: '#E53935', outline: '#0B0B0E' },
    stand: ['cheer', 'neutral'],
    props: [],
    sting: 'a bright short cartoon brass sting',
    keywords: [],
  },
} as const satisfies Record<string, TitleFlashThemeDef>;

interface TitleFlashThemeDef {
  label: string;
  backdrop: RenderTitleFlashParams['backdrop'];
  colours: RenderTitleFlashParams['colours'];
  stand: readonly string[];
  props: readonly string[];
  sting: string;
  keywords: readonly string[];
}

export type TitleFlashThemeKey = keyof typeof TITLE_FLASH_THEMES;
/** In the order a tie is broken; the last (the brand's own) when nothing matches. */
export const TITLE_FLASH_THEME_KEYS = ['case-file', 'money', 'disaster', 'say-what'] as const satisfies readonly TitleFlashThemeKey[];

/** The theme chosen, and why (recorded in the segment's report). */
export interface TitleFlashThemeChoice {
  key: TitleFlashThemeKey;
  /** Each theme's score: the title's matches count 3, the episode's theme 2, each story's title 1. */
  scores: Record<TitleFlashThemeKey, number>;
  /** The words that matched, for the chosen theme. */
  matched: string[];
  reason: string;
}

const wordsOf = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z]+/g) ?? [];

/**
 * The flash's theme, by a fixed rule (no model call): every theme's keywords counted in the title (3 each), the
 * episode's theme (2 each) and the stories' titles (1 each); the highest wins, a tie goes to the earlier of
 * TITLE_FLASH_THEME_KEYS, and with no match at all the brand's own look. The same inputs always give the same theme.
 */
export function chooseTitleFlashTheme(a: { title: string; theme?: string | null; stories?: readonly string[] }): TitleFlashThemeChoice {
  const sources: [string[], number][] = [
    [wordsOf(a.title), 3],
    [wordsOf(a.theme ?? ''), 2],
    ...(a.stories ?? []).map((s): [string[], number] => [wordsOf(s), 1]),
  ];
  const scores = Object.fromEntries(TITLE_FLASH_THEME_KEYS.map((k) => [k, 0])) as Record<TitleFlashThemeKey, number>;
  const matched = new Map<TitleFlashThemeKey, Set<string>>();
  for (const key of TITLE_FLASH_THEME_KEYS) {
    const kw = new Set<string>(TITLE_FLASH_THEMES[key].keywords);
    for (const [words, weight] of sources)
      for (const w of words)
        if (kw.has(w)) {
          scores[key] += weight;
          matched.set(key, (matched.get(key) ?? new Set()).add(w));
        }
  }
  let key: TitleFlashThemeKey = 'say-what';
  for (const k of TITLE_FLASH_THEME_KEYS) if (scores[k] > scores[key]) key = k;
  const words = [...(matched.get(key) ?? [])];
  const reason = key === 'say-what' && !scores['say-what'] && !words.length ? 'no theme word in the title, the theme or the stories: the brand look' : `${words.map((w) => `"${w}"`).join(', ')} (score ${scores[key]})`;
  return { key, scores, matched: words, reason };
}

// ── The cast ─────────────────────────────────────────────────────────────────

/** A person of the episode's stories as the flash may cast them: their poses the library has approved, as files. */
export interface FlashCharacter {
  key: string;
  name: string;
  basis: string;
  /** The story they are from (its key), and their place in its cast. */
  storyKey: string;
  /** Approved pose key → its file (a path in the public directory). */
  poses: Record<string, string>;
}

export interface FlashProp {
  key: string;
  name: string;
  description: string;
  storyKey: string;
  file: string;
}

/** Who and what the flash shows, and why (recorded in the report). */
export interface FlashCastChoice {
  characters: { key: string; name: string; storyKey: string; stand: string; standPose: string; run: string }[];
  props: { key: string; name: string; storyKey: string; file: string }[];
  notes: string[];
}

/** At most two people: a third would stand in the middle, in front of the title. */
export const TITLE_FLASH_MAX_PEOPLE = 2;
export const TITLE_FLASH_MAX_PROPS = 2;

/**
 * The flash's people and props, by a fixed rule: the stories in their running order, from each the first person of
 * its cast who can run (an approved walk pose) and stand (an approved pose of the theme's list), never a real person
 * (a REAL_LABELLED figure must show its name, which would sit over the title), one per story until two; with one story,
 * two from it. The props: those whose key, name or description names a theme word first, then the stories' order;
 * at most two, none twice.
 */
export function chooseFlashCast(stories: readonly { key: string; characters: readonly FlashCharacter[]; props: readonly FlashProp[] }[], theme: TitleFlashThemeKey): FlashCastChoice {
  const def = TITLE_FLASH_THEMES[theme];
  const notes: string[] = [];
  const usable = (c: FlashCharacter) => c.basis !== 'REAL_LABELLED' && !!c.poses.walk && def.stand.some((p) => !!c.poses[p]);
  const pick = (c: FlashCharacter) => {
    const standPose = def.stand.find((p) => !!c.poses[p])!;
    return { key: c.key, name: c.name, storyKey: c.storyKey, stand: c.poses[standPose]!, standPose, run: c.poses.walk! };
  };
  const chosen: FlashCastChoice['characters'] = [];
  const taken = new Set<string>();
  // One per story, in the running order; then a second from the first stories that have one.
  for (let round = 0; round < TITLE_FLASH_MAX_PEOPLE && chosen.length < TITLE_FLASH_MAX_PEOPLE; round++) {
    for (const s of stories) {
      if (chosen.length >= TITLE_FLASH_MAX_PEOPLE) break;
      const c = s.characters.filter((x) => usable(x) && !taken.has(x.key))[0];
      if (!c) continue;
      chosen.push(pick(c));
      taken.add(c.key);
    }
  }
  const skipped = stories.flatMap((s) => s.characters.filter((c) => !usable(c)).map((c) => `${c.key} (${c.basis === 'REAL_LABELLED' ? 'a real person, shown only with a name' : !c.poses.walk ? 'no approved walk pose' : 'no approved standing pose'})`));
  if (skipped.length) notes.push(`not cast: ${skipped.slice(0, 6).join(', ')}`);
  if (!chosen.length) notes.push('no person of the stories can run (an approved walk pose): the flash has the title alone');
  const fits = (p: FlashProp) => def.props.filter((w) => `${p.key} ${p.name} ${p.description}`.toLowerCase().includes(w)).length;
  const order = new Map(stories.map((s, i) => [s.key, i]));
  const props = [...new Map(stories.flatMap((s) => s.props).map((p) => [p.key, p])).values()]
    .map((p) => ({ p, score: fits(p) }))
    .sort((a, b) => b.score - a.score || (order.get(a.p.storyKey) ?? 0) - (order.get(b.p.storyKey) ?? 0) || a.p.key.localeCompare(b.p.key))
    .slice(0, TITLE_FLASH_MAX_PROPS)
    .map(({ p }) => ({ key: p.key, name: p.name, storyKey: p.storyKey, file: p.file }));
  return { characters: chosen, props, notes };
}

// ── The words ────────────────────────────────────────────────────────────────

/** A spoken word on the segment's clock (ms). */
export interface FlashWord {
  text: string;
  startMs: number;
  endMs: number;
}

/** A word as shown: its spoken text without the punctuation around it (a question or exclamation mark stays). */
export const shownWord = (text: string): string =>
  text
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[^\p{L}\p{N}?!]+$/u, '')
    .slice(0, 40);

/**
 * The line of each word: the fewest lines (up to five) whose longest has at most nine letters, never more lines than
 * words, the words split so the longest line is as short as can be (on a tie, the longer lines first). Stacked, each
 * line is drawn as large as fits the width, so fewer letters a line make bigger letters on a phone.
 */
export function titleLines(words: readonly string[]): number[] {
  const n = words.length;
  if (!n) return [];
  const len = words.map((w) => [...w].length);
  const total = len.reduce((s, x) => s + x, 0) + n - 1;
  const lines = Math.min(n, 5, Math.max(1, Math.ceil(total / 10)));
  // Contiguous splits into `lines` lines minimising the longest (n ≤ 24, lines ≤ 5: a small search).
  let best: number[] | null = null;
  let bestMax = Infinity;
  const widthOf = (a: number, b: number) => len.slice(a, b).reduce((s, x) => s + x, 0) + (b - a - 1);
  const walk = (start: number, line: number, acc: number[], max: number) => {
    if (max >= bestMax) return;
    if (line === lines - 1) {
      const m = Math.max(max, widthOf(start, n));
      if (m < bestMax) {
        bestMax = m;
        best = [...acc, ...Array(n - start).fill(line)];
      }
      return;
    }
    for (let end = start + 1; end <= n - (lines - 1 - line); end++) walk(end, line + 1, [...acc, ...Array(end - start).fill(line)], Math.max(max, widthOf(start, end)));
  };
  walk(0, 0, [], 0);
  return best ?? words.map(() => 0);
}

/**
 * How each word enters, so that no word crosses one already in place: the title's first and last words slam (each
 * grows down onto its own place); a later word of the top line slides in from the right, drops from above the frame
 * or pops, in turn; a lower line's first word slides in from the left or pops, in turn by line, and its later words
 * slide in from the right or pop, in turn. Nothing drops onto a line below the top one: it would fall through the
 * words above it.
 */
export function entranceOf(index: number, lines: readonly number[]): TitleFlashEntrance {
  if (index === 0 || index === lines.length - 1) return 'slam';
  const line = lines[index]!;
  if (line === 0) return (['slide-right', 'drop', 'pop'] as const)[(index - 1) % 3]!;
  if (lines[index - 1] !== line) return (['pop', 'slide-left'] as const)[line % 2]!;
  return (['slide-right', 'pop'] as const)[(index - 1) % 2]!;
}

// ── The sounds ───────────────────────────────────────────────────────────────

/** The flash's sounds: a small set every flash reuses (one whoosh, one impact, the theme's sting). */
export const TITLE_FLASH_SOUNDS = {
  whoosh: { description: 'a fast cartoon whoosh, a short swish of air', seconds: 0.6 },
  impact: { description: 'a punchy cartoon impact, a short deep thud', seconds: 0.6 },
  sting: { seconds: 1.5 },
} as const;

/** A sound of the flash on its clock. */
export interface FlashSound {
  kind: 'whoosh' | 'impact' | 'sting';
  description: string;
  seconds: number;
  startMs: number;
  endMs: number;
  /** The word (index) or the run-off it goes with. */
  on: number | 'run-off';
}

/** A word's sound starts this long before it lands (the whoosh carries it in; an impact lands with it). */
export const WHOOSH_LEAD_MS = 130;

/**
 * Where the flash's sounds go: one per word for a title of up to six words (a slam lands with an impact, every other
 * entrance is carried in by a whoosh), else one per line (on its first word); the theme's sting as the people run off.
 * Each sound ends before the next starts, and inside the flash.
 */
export function titleFlashSounds(words: readonly Pick<TitleFlashWord, 'atMs' | 'entrance' | 'line'>[], runOffMs: number, durationMs: number, theme: TitleFlashThemeKey): FlashSound[] {
  const S = TITLE_FLASH_SOUNDS;
  const perWord = words.length <= 6;
  const on = words.map((w, i) => ({ w, i })).filter(({ w, i }) => perWord || i === 0 || words[i - 1]!.line !== w.line);
  const out: FlashSound[] = on.map(({ w, i }) => {
    const kind = w.entrance === 'slam' ? 'impact' : 'whoosh';
    const startMs = Math.max(0, kind === 'impact' ? w.atMs - 30 : w.atMs - WHOOSH_LEAD_MS);
    return { kind, description: S[kind].description, seconds: S[kind].seconds, startMs, endMs: startMs + S[kind].seconds * 1000, on: i };
  });
  out.push({ kind: 'sting', description: TITLE_FLASH_THEMES[theme].sting, seconds: S.sting.seconds, startMs: runOffMs, endMs: runOffMs + S.sting.seconds * 1000, on: 'run-off' });
  out.sort((a, b) => a.startMs - b.startMs);
  for (let i = 0; i < out.length; i++) {
    const next = out[i + 1];
    out[i]!.endMs = Math.min(out[i]!.endMs, next ? next.startMs : durationMs, durationMs);
  }
  return out.filter((s) => s.endMs - s.startMs >= 80);
}

// ── The spec ─────────────────────────────────────────────────────────────────

export interface TitleFlashInput {
  segmentKey: string;
  /** The words as heard, on the narration's own clock (ms from the narration slice's start). */
  words: readonly FlashWord[];
  /** The narration slice's length (ms): its first word's start to its last word's end, or the part's range. */
  narrationMs: number;
  /** How late the narration is heard after its timings' clock (a joined MP3's priming, narrationLateMs). */
  lateMs?: number;
  theme: TitleFlashThemeKey;
  cast: Pick<FlashCastChoice, 'characters' | 'props'>;
  style: RenderStylePack;
  width: number;
  height: number;
  /** The narration file in the public directory (the spec's audio). */
  narrationFile: string;
}

export interface TitleFlashSpec {
  spec: RenderSpec;
  durationMs: number;
  tailMs: number;
  /** Narration clock → the flash's (ms): the narration starts at the lead. */
  offsetMs: number;
  /** The words on the flash's clock (the mix's speech spans). */
  words: { startMs: number; endMs: number }[];
  runOffMs: number;
  sounds: FlashSound[];
  params: RenderTitleFlashParams;
}

/** The title's font: the brand's title family (Bebas Neue for Say What?), the style pack's display family. */
const titleFont = (style: RenderStylePack) => style.fonts.display;

/** The positions of one or two people: either side of the title, feet on the floor, facing the middle. */
const PEOPLE_AT = [
  { x: 0.115, flip: false, from: 'left' as const },
  { x: 0.885, flip: true, from: 'right' as const },
];

/** The flash's spec: one title-flash scene over its length, its own fade in and dip out, no captions (the title is the words on screen). */
export function buildTitleFlashSpec(a: TitleFlashInput): TitleFlashSpec {
  const T = TITLE_FLASH_TIMING;
  const def = TITLE_FLASH_THEMES[a.theme];
  const { durationMs, tailMs } = titleFlashMs(a.narrationMs);
  const late = a.lateMs ?? 0;
  const offsetMs = T.leadMs;
  const heard = a.words.map((w) => ({ text: shownWord(w.text), startMs: Math.round(w.startMs + offsetMs + late), endMs: Math.round(w.endMs + offsetMs + late) })).filter((w) => w.text);
  const shown = heard.length ? heard : [{ text: '…', startMs: offsetMs, endMs: offsetMs + 400 }];
  const lines = titleLines(shown.map((w) => w.text.toUpperCase()));
  const lastLine = Math.max(...lines);
  const words: TitleFlashWord[] = shown.slice(0, 24).map((w, i) => ({ text: w.text, atMs: Math.min(durationMs, Math.max(0, w.startMs)), line: lines[i]!, entrance: entranceOf(i, lines.slice(0, 24)), accent: lines[i] === lastLine && lastLine > 0 }));
  const lastLand = Math.max(...words.map((w) => w.atMs));
  const runOffMs = Math.min(durationMs - 300, Math.max(lastLand + T.holdMs, durationMs - T.runOffBeforeEndMs));
  const actors: TitleFlashActor[] = a.cast.characters.slice(0, TITLE_FLASH_MAX_PEOPLE).map((c, i) => {
    const at = a.cast.characters.length === 1 ? PEOPLE_AT[1]! : PEOPLE_AT[i]!;
    return {
      id: `person-${i + 1}`,
      stand: c.stand,
      run: c.run,
      x: at.x,
      y: 0.985,
      height: 0.44,
      enter: { atMs: T.enterMs[i] ?? 0, from: at.from },
      // Each runs off by the side they came in from (never across the title, which stays to the end), the left one first.
      runOff: { atMs: Math.min(durationMs - 200, runOffMs + (at.from === 'left' ? 0 : T.runStaggerMs)), to: at.from === 'left' ? 'left' : 'right' },
      flip: at.flip,
      zIndex: i,
    };
  });
  const props: TitleFlashProp[] = a.cast.props.slice(0, 2).map((p, i) => ({ id: `prop-${i + 1}`, sprite: p.file, x: a.cast.props.length === 1 ? 0.5 : i === 0 ? 0.33 : 0.67, y: 0.95, height: 0.13, atMs: T.propMs[i] ?? 0, flip: i === 1 }));
  const params: RenderTitleFlashParams = {
    backdrop: { ...def.backdrop },
    font: titleFont(a.style),
    colours: { ...def.colours },
    block: { x: 0.5, top: 0.06, bottom: 0.8, width: 0.68, maxLine: 0.24 },
    words,
    actors,
    props,
    shakePx: 10,
  };
  const scene = { id: a.segmentKey, shotKey: null, startMs: 0, endMs: durationMs, transitionIn: 'cut', transitionOut: 'cut', template: 'title-flash', params } as RenderScene;
  const spec = RenderSpec.parse({
    version: RENDER_SPEC_VERSION,
    fps: RENDER_LIMITS.fps,
    width: a.width,
    height: a.height,
    durationMs,
    transitionMs: TRANSITION_MS,
    style: a.style,
    scenes: [scene],
    boundary: TITLE_FLASH_BOUNDARY,
    audio: { narration: a.narrationFile },
  });
  const sounds = titleFlashSounds(words, runOffMs, durationMs, a.theme);
  return { spec, durationMs, tailMs, offsetMs, words: heard.map((w) => ({ startMs: w.startMs, endMs: w.endMs })), runOffMs, sounds, params };
}
