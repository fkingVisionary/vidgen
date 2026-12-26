import { z } from 'zod';
import { AnimationRenderRequest } from './animation.ts';

/**
 * The owner's words on a finished video, and the render that is made from them (KI-984): how a note becomes the fix
 * lines a render reads, which scenes the note is about, what the render again may spend, and which drawings a finished
 * video was made without. The Director, the API and the pages all read it from here, so what a form says before "Send"
 * is what the render is then told.
 */

// ── A note as a render's fix lines ───────────────────────────────────────────

/** What the render job reads of its fixes (AnimationRenderJobInput): lines this long, and this many for a scene. */
export const FIX_LINE_CHARS = 500;
export const FIX_LINES = 8;

/** The longest note a "Fix this" box takes. All of it always fits in the lines a render reads (render-words.test.ts). */
export const RENDER_WORDS_MAX = 2000;

/** How a render's fix line says whose words it carries. */
export const OWNER_WATCHED = 'The owner watched this story and asked: ';

const shotsIn = (text: string) => [...new Set([...text.matchAll(/\bSH\d+\b/gi)].map((m) => m[0].toUpperCase()))];

/**
 * Where a text longer than `room` is cut: after its last sentence, else at its last space, else at `room` itself.
 * `full` leaves the sentences out: the line is filled up to its last space, so that a long note takes fewer lines.
 */
function cutAt(text: string, room: number, full: boolean): number {
  const head = text.slice(0, room);
  if (!full) {
    const sentence = [...head.matchAll(/[.!?…]["'”’)]*(?=\s)/g)].at(-1);
    // A first short sentence is not a line by itself: the words after it still fit.
    if (sentence && sentence.index + sentence[0].length >= room / 2) return sentence.index + sentence[0].length;
  }
  const space = head.search(/\s\S*$/);
  // A line cut in full is never left mostly empty for one long word after it.
  if (space > (full ? room * 0.85 : 0)) return space;
  // One long word: never cut through a character written as a surrogate pair (an emoji).
  return /[\uD800-\uDBFF]$/.test(head) ? room - 1 : room;
}

/** One note as its fix lines (fixLines). */
function noteLines(note: string, prefix: string, full: boolean): string[] {
  let rest = note.trim();
  if (!rest) return [];
  if (prefix.length + rest.length <= FIX_LINE_CHARS) return [`${prefix}${rest}`];
  // A note that names shots is read as being for those shots only (modules/animation keep-staging.ts sentBack), and one
  // that names none as being for every scene: a line cut from such a note says which shots it is about, or it would
  // have the whole story staged again.
  const about = shotsIn(rest).slice(0, 20);
  const lead = about.length ? `(about ${about.join(', ')}) ` : '';
  const room = FIX_LINE_CHARS - prefix.length - lead.length;
  const lines: string[] = [];
  while (rest) {
    const line = rest.length <= room ? rest : rest.slice(0, cutAt(rest, room, full)).trimEnd();
    lines.push(`${prefix}${shotsIn(line).length ? '' : lead}${line}`);
    rest = rest.slice(line.length).trimStart();
  }
  return lines;
}

/**
 * Notes as the fixes a render reads (KI-968): each line is at most FIX_LINE_CHARS with its prefix, cut at the end of a
 * sentence or between two words, and FIX_LINES at most in all. A longer line made the whole render job unreadable: it
 * failed as it started, and the owner's words were lost with it. Every note keeps its first line before any gets more.
 * KI-984: where cutting at sentences takes more lines than a render reads, the lines are filled instead, so the end of
 * a long note is not the part that is lost; what still does not fit in FIX_LINES is left out.
 */
export function fixLines(notes: readonly string[], prefix = ''): string[] {
  const cutAll = (full: boolean) => notes.map((n) => noteLines(n, prefix, full)).filter((lines) => lines.length);
  const bySentence = cutAll(false);
  const fits = bySentence.reduce((n, lines) => n + lines.length, 0) <= FIX_LINES;
  const cut = (fits ? bySentence : cutAll(true)).slice(0, FIX_LINES);
  let left = FIX_LINES - cut.length;
  return cut.flatMap((lines) => {
    const more = Math.min(left, lines.length - 1);
    left -= more;
    return lines.slice(0, 1 + more);
  });
}

/** The owner's words on a finished video as the fixes its render again reads, for every scene. */
export const ownerFixes = (words: string): Record<string, string[]> => ({ '*': fixLines([words], OWNER_WATCHED) });

// ── Which scenes a note is about ─────────────────────────────────────────────

/** A scene of the video the owner watched: its shot's key, its number as the pages say it ("18"), and its time in it. */
export interface WatchedScene {
  key: string;
  n: string;
  startMs: number;
  endMs: number;
}

const ReportScenes = z.array(z.looseObject({ shotKey: z.string().nullish(), startMs: z.number(), endMs: z.number() }));

/**
 * The scenes of a finished video, from the list in its render's report (one that is no shot, a title, has no key and is
 * left out). None for a list that cannot be read: a note is then about the whole video, as it was before.
 */
export function watchedScenes(list: unknown): WatchedScene[] {
  return (ReportScenes.safeParse(list).data ?? []).flatMap((s) => {
    const m = /^SH0*(\d+)([a-z]?)$/i.exec(s.shotKey ?? '');
    return m ? [{ key: s.shotKey!, n: `${m[1]}${m[2]!.toLowerCase()}`, startMs: s.startMs, endMs: s.endMs }] : [];
  });
}

/** A time as a player shows it ("3:12"), not a time of day ("9:30 pm") nor a longer figure ("1:02:33"). */
const TIME = /(?<![\d:.])\d{1,3}:[0-5]\d(?!\d|:\d|\.\d)(?!\s*(?:[ap]\.?m\b|o['’]?clock\b))/i;
/**
 * The same time in the other ways it is written ("at 3.20", "around 3 min 20", "3m20s"), only behind a word that leads
 * to a time or behind the first time of a stretch, and not where it is an amount of something ("to 1.50 metres").
 */
const LOOSE_TIME =
  String.raw`(?<=\b(?:at|around|about|near|from|to|until|till|between|and|after|before)\s+|\d\s*[-–]\s*)\d{1,2}` +
  String.raw`(?:\.[0-5]\d(?![\d:]|\.\d|\s*(?:[ap]\.?m\b|o['’]?clock\b|%|(?:x|times|m|metres?|meters?|s|secs?|seconds?` +
  String.raw`|dollars?|euros?|pounds?|million|billion)\b))` +
  String.raw`|\s?m(?:in(?:ute)?s?)?\.?\s*(?:and\s+)?[0-5]?\d(?!\d)(?:\s?s(?:ec(?:ond)?s?)?\b)?)`;
const ANY_TIME = `(?:${TIME.source}|${LOOSE_TIME})`;
/** From one time to another ("3:10 to 3:40", "3:10-3:40", "between 3:10 and 3:40"): every scene shown in it is meant. */
const STRETCH = String.raw`${ANY_TIME}\s*(?:to|until|till|-|–)\s*${ANY_TIME}|(?<=\bbetween\s+)${ANY_TIME}\s+and\s+${ANY_TIME}`;
/** A scene's number ("Scene 18: too dark"): not of a time ("scene 3:12") or a length ("scene 18, 2 seconds longer"). */
const NUMBER = String.raw`\d{1,3}[a-z]?\b(?!:\d|\s*(?:s|secs?|seconds?|mins?|minutes?|times)\b)`;
/** What stands between two numbers of a list of scenes. */
const BETWEEN = String.raw`,\s*(?:and|&)|,|and|&|to|-|–`;
/**
 * "scene 18", "scenes 18, 19 and 21", "scenes 18 to 20" (never "shot 3": the owner's pages say scene), with every
 * number after the first that may belong to it: scenesSaid says which do.
 */
const SCENES = String.raw`\bscenes?\s+${NUMBER}(?:\s*(?:${BETWEEN})\s*${NUMBER})*`;
const NAMED = new RegExp(`${STRETCH}|${ANY_TIME}|${SCENES}|\\bSH\\d+[a-z]?\\b`, 'gi');
const FURTHER = new RegExp(String.raw`(\s*)(${BETWEEN})(\s*)(0*\d{1,3})[a-z]?\b`, 'gi');

/**
 * What may follow a scene's number in a list, and not the number of some people or things ("scene 18, 3 guards"): the
 * end, a stop or a comma, another number of the list, or a word that goes on about the scenes ("are", "need", "the").
 */
const GOES_ON = new RegExp(
  String.raw`^\s*(?:$|[.,;:!?)\]"'”’…]|(?:and|&|to|or|-|–)\s*\d|(?:${[
    "is|are|was|were|has|have|had|do|does|did|don['’]t|doesn['’]t|look|looks|feel|feels|seem|seems",
    'need|needs|go|goes|run|runs|should|must|can|could|may|might|will|would',
    'too|both|all|still|again|also|not|please|where|when|while|because|but|so',
    'the|a|an|this|that|it|he|she|they|we|you|i|his|her|their|my|nobody|nothing|someone|everyone|everybody',
    'in|on|at|from|for|with|without|until|after|before',
  ].join('|')})\b)`,
  'i',
);

/** What shows that a comma's number behind one "scene" ended a list of scenes: a colon, the sentence's end, or no more. */
const LIST_ENDS = /^\s*(?:$|:(?!\d)|[.!?](?:\s|$))/;

/**
 * How much of a match of SCENES names scenes: its first number always, a further one only where it reads as a scene's.
 * "In scene 18, 3 guards stand too close" is about scene 18: read on over the comma, the render was told of scene 3
 * too, and the guards lost their number. A scene missed here is still in the words, and the form shows before "Send"
 * which ones were read. `after`: the note behind the match.
 */
function scenesSaid(said: string, after: string): string {
  const many = /^scenes/i.test(said);
  const first = new RegExp(String.raw`^scenes?\s+0*(\d{1,3})[a-z]?`, 'i').exec(said)!;
  let end = first[0].length;
  let last = Number(first[1]);
  let listed = false;
  for (const m of said.slice(end).matchAll(FURTHER)) {
    const n = Number(m[4]);
    const joined = /and|&/i.test(m[2]!);
    const range = /^(?:to|-|–)$/i.test(m[2]!);
    const next = first[0].length + m.index + m[0].length;
    const goesOn = GOES_ON.test(said.slice(next) + after);
    // "scenes 18 to 20", "scene 18-20"; not "change scene 18 to 3 guards". After one "scene", a comma begins something
    // else, unless its list ends as one ("scene 18, 19 and 20 are", "scene 12, 13, 14: wrong"): its number waits for
    // that. After "scenes", the "and" of the list ends it, whatever follows ("scenes 5 and 6 guards face away").
    let belongs = goesOn;
    if (range) belongs = n > last && (many || goesOn || !(m[1] || m[3]));
    else if (many) belongs ||= joined && !listed;
    if (!belongs) break;
    if (!many && !range && !joined && !LIST_ENDS.test(said.slice(next) + after)) {
      last = n;
      continue;
    }
    listed ||= joined;
    last = n;
    end = next;
  }
  return said.slice(0, end);
}

/** The scenes the numbers of "scenes 18 to 20" name. */
function numbered(text: string, scenes: readonly WatchedScene[]): WatchedScene[] {
  const wanted = new Set<string>();
  const parts = [...text.matchAll(/(to|-|–)?\s*\b0*(\d{1,3})([a-z]?)\b/gi)];
  parts.forEach((p, i) => {
    const from = i > 0 && p[1] ? Number(parts[i - 1]![2]) : null;
    const to = Number(p[2]);
    if (from !== null && to > from) for (let n = from; n <= to; n += 1) wanted.add(String(n));
    wanted.add(`${to}${p[3]!.toLowerCase()}`);
  });
  return scenes.filter((s) => wanted.has(s.n));
}

/**
 * The scene shown at a time as the player writes it ("3:12" is anywhere in that second, so its middle is read), or each
 * one shown in a stretch of time. A stretch that runs backwards is read as its two times.
 */
function shownAt(said: string, scenes: readonly WatchedScene[]): WatchedScene[] {
  const times = [...said.matchAll(/(\d+)\D+(\d+)/g)].map((m) => (Number(m[1]) * 60 + Number(m[2])) * 1000 + 500);
  const at = (ms: number) => scenes.find((x) => x.startMs <= ms && ms < x.endMs);
  const [from, to] = times;
  if (from === undefined || to === undefined || to <= from) return times.flatMap((ms) => at(ms) ?? []);
  return scenes.filter((x) => x.startMs <= to && from < x.endMs);
}

/** What a note is about (PAGES-4): its scenes, and the note as the render is told it. */
export interface AimedWords {
  /** The scenes it names, in the order of the video (none: it is about the whole video). */
  scenes: WatchedScene[];
  /** Times and scene numbers in it that the video does not have. */
  unknown: string[];
  /** The note with each of those scenes by its key beside it ("At 3:12 (SH018) the guard …"). */
  words: string;
}

/**
 * Which scenes the owner's words are about, by the times and the scene numbers in them, read against the video they
 * watched (PAGES-4). The render stages a scene by its key and has no other way to know which one "at 3:12" is. A note
 * with none of them is about every scene, as before; and the rule for which scenes are staged again is not this one's
 * (KI-896). A note the added keys would make too long for the lines a render reads is told as it was written.
 */
export function aimWords(note: string, scenes: readonly WatchedScene[]): AimedWords {
  const found = new Set<string>();
  const unknown: string[] = [];
  let last = '';
  const words = note.replace(NAMED, (match: string, at: number) => {
    const said = /^scene/i.test(match) ? scenesSaid(match, note.slice(at + match.length)) : match;
    const rest = match.slice(said.length);
    if (/^SH\d/i.test(said)) {
      const s = scenes.find((x) => x.key.toLowerCase() === said.toLowerCase());
      if (s) found.add(s.key);
      return match;
    }
    const about = /^\d/.test(said) ? shownAt(said, scenes) : numbered(said, scenes);
    if (!about.length) {
      if (scenes.length) unknown.push(said);
      return match;
    }
    about.forEach((s) => found.add(s.key));
    const keys = [...new Set(about.map((s) => s.key.toUpperCase()))].join(', ');
    if (keys === last) return match;
    last = keys;
    return `${said} (${keys})${rest}`;
  });
  const about = scenes.filter((s, i) => found.has(s.key) && scenes.findIndex((x) => x.key === s.key) === i);
  return { scenes: about, unknown: [...new Set(unknown)], words: allTold(words) ? words : note };
}

/** Whether a render again would read the whole of a note (its lines put together again, without what each adds). */
function allTold(words: string): boolean {
  const letters = (s: string) => s.replace(/\s+/g, '').length;
  const told = fixLines([words], OWNER_WATCHED).map((l) => l.slice(OWNER_WATCHED.length).replace(/^\(about SH[^)]*\) /, ''));
  return told.reduce((n, l) => n + letters(l), 0) >= letters(words);
}

// ── Asking for the render again ──────────────────────────────────────────────

/**
 * POST /api/projects/:id/animation/renders: a render asked for on the Animation page, with (KI-984) the owner's words
 * on the finished video, that video (the times in the words are read against it), and whether a story the episode
 * already has a video of is to use the new one instead.
 */
export const RenderAgainRequest = AnimationRenderRequest.extend({
  words: z.string().trim().max(RENDER_WORDS_MAX).optional(),
  watchedRenderId: z.uuid().optional(),
  useInEpisode: z.boolean().optional(),
});
export type RenderAgainRequest = z.infer<typeof RenderAgainRequest>;

/** What the episode does with a story's new video (null on the view: the episode has no video of it, or it is a film). */
export interface EpisodeUseView {
  episodeId: string;
  /** The new video can be used in the episode instead of the one it has: the owner's own tap, sent with the render. */
  canUse: boolean;
  /** Why it cannot, in plain words (null: it can). */
  why: string | null;
  /** Where a finished episode is sent back instead (null: nowhere to go for it). */
  href: string | null;
}

/** GET /api/projects/:id/animation/again: what a "Fix this" form says before it sends anything. */
export interface RenderAgainView {
  projectId: string;
  /**
   * The finished video the words are about, with its scenes (null: none is finished). They are the scenes of its own
   * storyboard: a render of another version is told a time as it was written, for its scenes are others.
   */
  watched: { renderId: string; storyboardId: string; scenes: WatchedScene[] } | null;
  /** About what the render costs (US$; null: it cannot be priced now). */
  aboutUsd: number | null;
  /** The most it may spend when it is asked for from the episode's page (null: not priced, or not an episode's story). */
  limitUsd: number | null;
  /** What the owner is asked to allow on top of the story's share first (0: its share covers it). */
  shortUsd: number;
  /** Why it cannot start now (null: it can). */
  blocked: string | null;
  episode: EpisodeUseView | null;
}

// ── What a render again may spend ────────────────────────────────────────────

/** A shortfall in whole cents rounded up, from micro-dollars (0.7999999 is 0.80, never 0.81). */
export const centsUp = (x: number) => Math.max(0, Math.ceil(Math.round(x * 1e6) / 1e4) / 100);

/**
 * The most a render of this price is asked for. Its estimate counts each drawing once, and those that fail their check
 * are drawn again: story 1's fourth render was estimated at US$12.12 and came to US$23.80. Given its estimate alone, a
 * render leaves those drawings out, and the video its owner asked to have fixed comes back worse. So: twice the
 * estimate, at least US$2 over it, and never more than one render may cost.
 */
export function renderNeedUsd(totalUsd: number, ceilingUsd: number): number {
  return totalUsd <= 0 ? 0 : Math.max(totalUsd, Math.min(ceilingUsd, centsUp(Math.max(totalUsd * 2, totalUsd + 2))));
}

/** What a story has for a render, and what it is short of (KI-984). */
export interface RenderMoney {
  /** What is left of its share (never under 0): what the render may use as it stands. */
  remainingUsd: number;
  /** What its share must rise by for the render to fit: more than the render needs, where the share is overspent. */
  grantUsd: number;
  /** What that adds to what the episode has set aside: never more than the render needs. This is what is asked. */
  riseUsd: number;
}

/**
 * The room in a story's share for a render of `totalUsd` (PATH-M2, DIRECTOR-3). `left` is its share less what it has
 * spent, below 0 where it spent more. Read as 0 there, the shortfall was too small: each "yes" to it was followed by
 * the same question again. A render over the most one render may cost is not helped by a larger share.
 *
 * Where something is asked for, it is what the render needs (renderNeedUsd), not its estimate alone. `whole`: that is
 * asked for as well where what is left covers the estimate but not the drawings that need another try.
 */
export function renderMoney(f: { totalUsd: number | null; ceilingUsd: number; left: number; whole?: boolean }): RenderMoney {
  const remainingUsd = Math.max(0, f.left);
  const need = f.totalUsd !== null && f.totalUsd <= f.ceilingUsd ? renderNeedUsd(f.totalUsd, f.ceilingUsd) : 0;
  const short = need > 0 && (f.whole ? need : f.totalUsd!) > remainingUsd;
  const grantUsd = short ? centsUp(need - f.left) : 0;
  return { remainingUsd, grantUsd, riseUsd: riseUsd(f.left, grantUsd) };
}

/** What a rise of a share by `grantUsd` adds to what the episode has set aside, where `left` (or less than 0) is left. */
export const riseUsd = (left: number, grantUsd: number): number =>
  Math.round((Math.max(0, left + grantUsd) - Math.max(0, left)) * 1e6) / 1e6;

// ── What a finished video was made without ───────────────────────────────────

const Missing = z.object({ kind: z.string(), key: z.string(), reason: z.string() });
const MissingReport = z.looseObject({
  missingCast: z.array(Missing).default([]),
  checks: z.array(z.looseObject({ name: z.string(), ok: z.boolean() })).default([]),
  castPlan: z.looseObject({ characters: z.array(z.looseObject({ key: z.string(), name: z.string() })) }).optional().catch(undefined),
});

/** The drawings a finished video was made without: how many, and their names in plain words. */
export interface MissingDrawings {
  count: number;
  names: string[];
}

/** A drawing by a name the owner can read: a person by name, "white-van" as "white van", a pose by whose it is. */
function drawingName(m: { kind: string; key: string }, people: ReadonlyMap<string, string>): string {
  const plain = (s: string) => s.replace(/[-_]+/g, ' ').replace(/[^\p{L}\p{N}’' ]/gu, ' ').replace(/\s+/g, ' ').trim();
  const [who, pose] = m.key.split('/');
  const person = plain(people.get(who!) ?? who!);
  return m.kind === 'pose' && pose ? `one pose of ${person}` : person;
}

/**
 * The drawings the render of `report` could not make (PHONE-5): what its failed picture check ("cast-qa") left out.
 * Null where that check passed, where nothing is missing, and for a report that cannot be read: nothing is said then.
 */
export function missingDrawings(report: unknown): MissingDrawings | null {
  const r = MissingReport.safeParse(report);
  if (!r.success || !r.data.missingCast.length) return null;
  if (r.data.checks.find((c) => c.name === 'cast-qa')?.ok !== false) return null;
  const people = new Map((r.data.castPlan?.characters ?? []).map((c) => [c.key, c.name]));
  const names = [...new Set(r.data.missingCast.map((m) => drawingName(m, people)).filter(Boolean))];
  return { count: r.data.missingCast.length, names };
}

/** How many of the missing drawings a sentence names. */
const NAMES_SAID = 3;

/** "19 drawings could not be made, so the video is without them: guard, white van, safe and 16 more." */
export function missingSentence(m: MissingDrawings): string {
  const said = m.names.slice(0, NAMES_SAID);
  const more = m.count - said.length;
  const all = more > 0 ? [...said, `${more} more`] : said;
  const list = all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : (all[0] ?? '');
  const lead = m.count === 1 ? '1 drawing could not be made, so the video is without it' : `${m.count} drawings could not be made, so the video is without them`;
  return `${lead}${list ? `: ${list}` : ''}.`;
}

/** missingSentence's words inside a longer text (a hold's stored message), or null. */
export const missingSaidIn = (text: string): string | null => /\b\d+ drawings? could not be made, so the video is without (?:it|them)(?:: [^.]*)?\./.exec(text)?.[0] ?? null;

/** Why a drawing is missing, in plain words, by the render's own reason. */
const MISSING_WHY: readonly { match: RegExp; why: string }[] = [
  { match: /not checked by the asset QA/i, why: 'Its picture could not be checked' },
  { match: /over the render's ceiling/i, why: 'The render had reached the most it may cost' },
  { match: /asset QA|failed a check/i, why: 'It did not pass the picture check' },
];
const MISSING_WHY_ELSE = 'It could not be drawn';

/** The missing drawings grouped by why (PHONE-5), the largest group first: one line for nineteen with one cause. */
export function missingByReason<T extends { reason: string }>(missing: readonly T[]): { why: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const m of missing) {
    const why = MISSING_WHY.find((w) => w.match.test(m.reason))?.why ?? MISSING_WHY_ELSE;
    groups.set(why, [...(groups.get(why) ?? []), m]);
  }
  return [...groups].map(([why, items]) => ({ why, items })).sort((a, b) => b.items.length - a.items.length);
}
