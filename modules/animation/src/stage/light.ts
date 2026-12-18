import type { RenderStageParams } from '@docengine/core';
import { tintOfLight, type NamedLight, type StageTint } from '../cast/prompts.ts';
import type { PlannedScene } from './plan.ts';

/**
 * A place's light kept through a visit (KI-765).
 *
 * Each shot's tint was set from its own words, so a place's light could change at a straight cut within it: story 1's
 * hangar was lit warm in SH001, night blue in SH002 and SH003 and warm again from SH004, its storyboard's "pre-dawn
 * blue wash" read as dawn and its "at night" as night; the counting centre went from plain to blue and back four times,
 * where some of its shots named no light. A visit to a place (its shots one after another) now keeps one light:
 *
 * - a shot that names none takes the visit's: the light its earlier shots named, else the first its later shots name,
 *   or, first back after a cutaway of at most LIGHT_CUTAWAY shots (as the continuity check pairs them), the place's
 *   light as it was left there;
 * - one that names another light of the same time (SAME_TIME: night and pre-dawn, a candlelit room at night, the dark
 *   before sunrise and sunrise, early morning and the morning) takes the visit's too, and the place's light as it was
 *   left there first back after such a cutaway;
 * - one that names a light of another time is a move in time within the place: it is lit as its words say, and the cut
 *   into it dips through black (its `transitionIn`), which says so. Story 1's hangar goes from the pre-dawn of the
 *   robbery to the water cannon "around one in the afternoon" at such a cut, where its hand-made cut dipped.
 *
 * A cut to another place between marks a move in time already: the first shot back that names its light has it.
 *
 * One moment of the story is under one light across places (KI-778): a visit whose words name a clock time within
 * MOMENT_MIN of the last one the story named before it ("at ten to six", after "eleven minutes to six") is lit as that
 * scene was, where the lights its words name up to then are all of the same time of day as it (SAME_TIME). Story 1's
 * roof at ten to six was named "dawn" and lit warm, a minute after the hangar under its pre-dawn blue; its hand-made
 * cut lit both pre-dawn.
 *
 * Only scenes the planner gave a `light` take part (the cut-out cartoon without a guide); every other channel's tints
 * are as they were.
 */

/** How many shots of other places a place's light is kept across, for its first shot back that names none. */
export const LIGHT_CUTAWAY = 2;

/** A stage scene's light as its shot names it, for its place's light kept through a visit (KI-765). */
export interface SceneLight {
  /** The light its shot's words name (`day`: daylight named), null where they name none. */
  named: NamedLight | null;
  /** Whether its tint is the grade (seen at a glance, under the pops) or the plain tint. */
  graded: boolean;
}

/** Lights the same moment is named by in other words: never a move in time between them. */
const SAME_TIME: readonly (readonly [NamedLight, NamedLight])[] = [
  ['night', 'pre-dawn'],
  ['night', 'candlelight'],
  ['pre-dawn', 'dawn'],
  ['dawn', 'day'],
];

/** Whether two lights are one time of day (the same, or named in other words). */
export const sameTime = (a: NamedLight, b: NamedLight): boolean => a === b || SAME_TIME.some(([x, y]) => (a === x && b === y) || (a === y && b === x));

// ── One moment, one light (KI-778) ───────────────────────────────────────────

/**
 * A clock time the words name (KI-778): `minutes` since midnight where they say which half of the day it is (in the
 * morning, a.m., in the afternoon or evening, p.m., at night, noon, midnight, or a 24-hour time), else since twelve on
 * a twelve-hour clock (`half` null).
 */
export interface Clock {
  minutes: number;
  half: 'am' | 'pm' | null;
}

/** Minutes either side of a clock time that are one moment: places the story shows then are under one light. */
export const MOMENT_MIN = 10;

const ONES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'] as const;
const TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'] as const;
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50 } as const;
const W1 = `(?:${ONES.join('|')})`;
/** An hour of a twelve-hour clock, in words or figures. */
const HOUR = `(?:${[...ONES, 'ten', 'eleven', 'twelve'].join('|')}|1[0-2]|0?[1-9])`;
/** The minutes after an hour ("five twenty-one", "five oh eight", "five thirty-eight"). */
const MINUTES = `(?:(?:twenty|thirty|forty|fifty)(?:[- ]${W1})?|${TEENS.join('|')}|oh[- ]${W1})`;
/** A count of minutes before "minutes past" or "minutes to". */
const COUNT = `(?:${MINUTES}|${W1}|a|[1-5]?\\d)`;
/** Words before a time that make a bare reading one ("at ten to six", "at five thirty-eight"). */
const AT = '(?:at|around|about|by|until|till|before|after|since|approximately|roughly)';
/** An hour a span or a count follows is a number, not a time ("ten minutes to three hours", "by five to ten percent"). */
const NOT_SPAN = '(?!\\s+(?:minutes?|hours?|seconds?|days?|weeks?|months?|years?|percent|per cent|times)\\b)';
/** What a bare "ten to six" ends at when its minutes are fewer than its hour, as a span ("five to ten people") is not. */
const ENDS = `(?=\\s*(?:[,.;:!?)"']|$|o'?clock|in the (?:morning|afternoon|evening)|at night|[ap]\\.?m\\.?(?![a-z])|(?:that|this|the next|next) (?:morning|afternoon|evening|night)))`;

/** A number in words or figures (1 to 59), null where it is none. */
function numberOf(word: string): number | null {
  const w = word.trim().toLowerCase().replace(/^oh[- ]/, '');
  if (/^\d+$/.test(w)) return Number(w);
  if (w === 'a' || w === 'an') return 1;
  const [tens, one] = w.split(/[- ]/);
  if (tens && tens in TENS) {
    const u = one ? ONES.indexOf(one as (typeof ONES)[number]) + 1 : 0;
    return one && u === 0 ? null : TENS[tens as keyof typeof TENS] + u;
  }
  const u = ONES.indexOf(w as (typeof ONES)[number]);
  if (u >= 0) return u + 1;
  const t = TEENS.indexOf(w as (typeof TEENS)[number]);
  return t >= 0 ? t + 10 : null;
}

/** The half of the day the words just after a time say (null: none), for an hour on a twelve-hour clock. */
function halfAfter(rest: string, hour: number): 'am' | 'pm' | null {
  const r = /^\s*(?:(in the morning|a\.?m\.?(?![a-z])|(?:that|this|the next|next) morning)|(in the (?:afternoon|evening)|p\.?m\.?(?![a-z])|(?:that|this|the next|next) (?:afternoon|evening))|(at night|(?:that|this|the next|next) night|tonight))/i.exec(rest);
  if (!r) return null;
  if (r[1]) return 'am';
  if (r[2]) return 'pm';
  return hour >= 6 && hour <= 11 ? 'pm' : 'am';
}

/** A time from an hour and minutes past it on a twelve-hour clock (`to`: minutes before it), with the half the words after it say. */
function clockAt(hour: number, minutes: number, to: boolean, rest: string): Clock {
  const half = halfAfter(rest, hour);
  const twelve = (((hour % 12) * 60 + (to ? -minutes : minutes)) % 720 + 720) % 720;
  return { minutes: half === 'pm' ? twelve + 720 : twelve, half };
}

/**
 * The clock times a sentence names, in order (KI-778): "five twenty-one in the morning", "eight minutes past five",
 * "at eleven minutes to six", "at ten to six", "at five thirty-eight", "half past four", "one in the afternoon",
 * "six o'clock", "05:50", "5.50 a.m.", "at noon". A count or a year is not one ("twenty-one staff", "in 2009"), nor a
 * bare hour with nothing that makes it a time ("around eight"), nor a span ("around five to ten people", "ten minutes
 * to three hours", "about three fifteen-year-olds") or a thing ("the first one in the morning").
 */
export function clocksIn(sentence: string): Clock[] {
  const t = sentence.toLowerCase().replace(/[’‘]/g, "'");
  const found: { at: number; end: number; clock: Clock }[] = [];
  const take = (re: RegExp, read: (m: RegExpExecArray, rest: string) => Clock | null) => {
    for (const m of t.matchAll(re)) {
      const at = m.index!;
      const end = at + m[0].length;
      if (found.some((f) => at < f.end && end > f.at)) continue;
      const clock = read(m as RegExpExecArray, t.slice(end));
      if (clock) found.push({ at, end, clock });
    }
  };
  // "eight minutes past five", "eleven minutes to six" ("ten minutes before two officers arrived" is not one).
  take(new RegExp(`\\b(${COUNT}) minutes? (past|to) (${HOUR})\\b${NOT_SPAN}`, 'g'), (m, rest) => {
    const n = numberOf(m[1]!);
    const h = numberOf(m[3]!);
    return n !== null && h !== null && n < 60 && h >= 1 && h <= 12 ? clockAt(h, n, m[2] === 'to', rest) : null;
  });
  // "half past four", "a quarter to six".
  take(new RegExp(`\\b(half|a quarter|quarter) (past|to) (${HOUR})\\b${NOT_SPAN}`, 'g'), (m, rest) => {
    const h = numberOf(m[3]!);
    return h !== null && h >= 1 && h <= 12 ? clockAt(h, m[1] === 'half' ? 30 : 15, m[2] === 'to', rest) : null;
  });
  // "05:50", "17:50", "5:50 a.m.".
  take(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (m, rest) => {
    const h = Number(m[1]);
    if (h >= 13 || h === 0 || m[1]!.startsWith('0')) return { minutes: h * 60 + Number(m[2]), half: h >= 12 ? 'pm' : 'am' };
    return clockAt(h, Number(m[2]), false, rest);
  });
  // "5.50 a.m.", "5 p.m.": figures a half of the day follows.
  take(/\b(1[0-2]|0?[1-9])(?:\.([0-5]\d))?(?=\s*[ap]\.?m\.?(?![a-z]))/g, (m, rest) => clockAt(Number(m[1]), Number(m[2] ?? 0), false, rest));
  // "at ten to six", "at twenty past five": a bare reading after a word that makes it a time; "to" an hour above its
  // minutes only where the time ends there, as a span ("around five to ten people") does not.
  take(new RegExp(`\\b${AT} (five|ten|twenty|twenty[- ]five) (past|to) (${HOUR})\\b${NOT_SPAN}`, 'g'), (m, rest) => {
    const h = numberOf(m[3]!);
    const n = numberOf(m[1]!)!;
    if (h === null || h < 1 || h > 12) return null;
    if (m[2] === 'to' && n < h && !new RegExp(`^${ENDS}`).test(rest)) return null;
    return clockAt(h, n, m[2] === 'to', rest);
  });
  // "at five thirty-eight", "five twenty-one in the morning".
  take(new RegExp(`\\b(?:(${AT}) )?(${HOUR}) (${MINUTES})\\b(?!-\\w)`, 'g'), (m, rest) => {
    const h = numberOf(m[2]!);
    const n = numberOf(m[3]!);
    if (h === null || n === null || h < 1 || h > 12 || n >= 60) return null;
    return m[1] || halfAfter(rest, h) ? clockAt(h, n, false, rest) : null;
  });
  // "six o'clock", "one in the afternoon".
  take(new RegExp(`\\b(${HOUR})(?: o'?clock\\b|(?= (?:in the (?:morning|afternoon|evening)|at night)\\b))`, 'g'), (m, rest) => {
    const h = numberOf(m[1]!);
    // "one" is a thing as often as an hour ("a quick one in the evening"): without "o'clock", an hour only first, or
    // after a word that makes it a time ("around one in the afternoon", "it was one in the morning").
    const before = t.slice(0, m.index).trimEnd();
    if (m[1] === 'one' && !/o'?clock$/.test(m[0]) && before && !/[,.;:!?()—–-]$/.test(before) && !new RegExp(`\\b(?:${AT}|was|is|it's)$`).test(before)) return null;
    return h !== null && h >= 1 && h <= 12 ? clockAt(h, 0, false, rest.replace(/^ o'?clock/, '')) : null;
  });
  // "at noon", "around midnight".
  take(new RegExp(`\\b${AT} (noon|midday|midnight)\\b`, 'g'), (m) => (m[1] === 'midnight' ? { minutes: 0, half: 'am' } : { minutes: 720, half: 'pm' }));
  return found.sort((a, b) => a.at - b.at).map((f) => f.clock);
}

/** Whether two clock times are one moment (within MOMENT_MIN), on a twelve-hour clock where either leaves the half open. */
export function sameMoment(a: Clock, b: Clock): boolean {
  const day = a.half && b.half ? 1440 : 720;
  const d = Math.abs((a.minutes % day) - (b.minutes % day));
  return Math.min(d, day - d) <= MOMENT_MIN;
}

const placeOf = (x: PlannedScene): string | null => (x.template === 'stage' && x.light ? ((x.params as RenderStageParams).set?.background ?? null) : null);

const tinted = (p: RenderStageParams, tint: StageTint | null): RenderStageParams => {
  const { tint: _was, ...set } = p.set;
  return { ...p, set: tint ? { ...set, tint } : set };
};

const sameTint = (a: StageTint | null | undefined, b: StageTint | null): boolean => (!a && !b) || (!!a && !!b && a.colour === b.colour && a.opacity === b.opacity && !!a.keepPops === !!b.keepPops);

const say = (l: NamedLight | null): string => (l === null ? 'none' : l === 'day' ? 'daylight' : l);
const sayClock = (c: Clock): string => {
  const h = Math.floor(c.minutes / 60) % (c.half ? 24 : 12);
  return `${c.half ? h : h || 12}:${String(c.minutes % 60).padStart(2, '0')}`;
};

/**
 * Each visit to a place lit with one light, and each move in time within one place marked with a dip (see above):
 * the scenes with their tints (and their simple stagings') set, notes on what changed, and `transitionIn: 'dip'` on
 * the scene a move in time within its place starts.
 */
export function lightsKept(scenes: readonly PlannedScene[], sentences?: ReadonlyMap<string, readonly string[]>): { scenes: PlannedScene[]; notes: string[] } {
  const places = scenes.map(placeOf);
  const lit: (NamedLight | null)[] = scenes.map(() => null);
  const dips = new Set<number>();
  // The clock times the words heard over each scene name (KI-778), and the visits lit as a moment of the story.
  const clocks = scenes.map((x) => (sentences?.get(x.id) ?? []).flatMap(clocksIn));
  const moments = new Map<number, { light: NamedLight; from: number; at: Clock; was: Clock }>();
  /**
   * The light of the moment a visit (scenes i to j) opens at: its first clock time, where the last clock time named
   * before it (by the last scene before it that named one, lit) is the same moment, and the lights the visit's words
   * name up to then are all of that light's time of day.
   */
  const momentOf = (i: number, j: number) => {
    let n = i;
    while (n <= j && !clocks[n]!.length) n++;
    let m = i - 1;
    while (m >= 0 && !clocks[m]!.length) m--;
    if (n > j || m < 0) return null;
    const light = lit[m];
    if (light === null || light === undefined) return null;
    const at = clocks[n]![0]!;
    const was = clocks[m]![clocks[m]!.length - 1]!;
    if (!sameMoment(at, was)) return null;
    const named = scenes.slice(i, n + 1).flatMap((x) => (x.light!.named === null ? [] : [x.light!.named]));
    if (!named.every((a) => sameTime(a, light) && named.every((b) => sameTime(a, b)))) return null;
    return { light, from: m, at, was };
  };
  for (let i = 0; i < scenes.length; ) {
    const place = places[i];
    if (!place) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < scenes.length && places[j + 1] === place) j++;
    let k = i - 1;
    while (k >= 0 && places[k] !== place) k--;
    const left = k >= 0 && i - k - 1 <= LIGHT_CUTAWAY ? lit[k]! : null;
    const moment = momentOf(i, j);
    const atMoment = (l: NamedLight | null) => (moment && l !== null && sameTime(l, moment.light) ? moment.light : l);
    let now: NamedLight | null = null;
    for (let n = i; n <= j; n++) {
      const own = scenes[n]!.light!.named;
      if (n === i) {
        const first = scenes.slice(i, j + 1).find((x) => x.light!.named !== null)?.light!.named ?? null;
        const kept = own === null ? (left ?? first) : left !== null && sameTime(own, left) ? left : own;
        now = own === null ? (left ?? atMoment(first)) : left !== null && sameTime(own, left) ? left : atMoment(own);
        if (moment && now !== kept) moments.set(n, moment);
      } else if (own !== null && now !== null && !sameTime(own, now)) {
        dips.add(n);
        now = own;
      }
      lit[n] = now;
    }
    i = j + 1;
  }
  const notes: string[] = [];
  const out = scenes.map((x, n) => {
    if (!places[n]) return x;
    const light = x.light!;
    const tint = tintOfLight(lit[n]!, light.graded);
    const own = x.params as RenderStageParams;
    const retinted = !sameTint(own.set.tint, tint);
    const dip = dips.has(n);
    if (!retinted && !dip) return x;
    const said: string[] = [];
    const moment = moments.get(n);
    if (retinted && moment) said.push(`lit as the moment it shares with ${scenes[moment.from]!.id} (${sayClock(moment.at)} and ${sayClock(moment.was)}): ${say(lit[n]!)} (its own words name ${say(light.named)}) (KI-778)`);
    else if (retinted) said.push(`lit as its place through the visit: ${say(lit[n]!)} (its own words name ${say(light.named)}) (KI-765)`);
    if (moment) notes.push(`${x.id}: lit ${say(lit[n]!)} as ${scenes[moment.from]!.id}, one moment of the story (${sayClock(moment.at)} and ${sayClock(moment.was)}) (KI-778)`);
    if (dip) said.push(`a move in time within one place, ${say(lit[n - 1]!)} to ${say(lit[n]!)}: the cut into it dips through black (KI-765)`);
    if (dip) notes.push(`${x.id}: a move in time within one place (${say(lit[n - 1]!)} to ${say(lit[n]!)}), marked with a dip`);
    return {
      ...x,
      params: retinted ? tinted(own, tint) : own,
      fallback: x.fallback && retinted ? { ...x.fallback, params: tinted(x.fallback.params, tint) } : x.fallback,
      notes: [...x.notes, ...said],
      ...(dip ? { transitionIn: 'dip' as const } : {}),
    };
  });
  return { scenes: out, notes };
}
