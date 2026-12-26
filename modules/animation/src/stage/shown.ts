import type { AnimationCheck, RenderStageParams, StageActor, StageProp } from '@docengine/core';
import { poseIndexAt, propAt } from '@docengine/render';
import { inView } from './arrivals.ts';
import { figureAt } from './captions.ts';
import { NOT_THE_THING, thingWords, wordsOf } from './closeups.ts';
import { namedIn } from './danger.ts';
import { leftEmpty } from './empty.ts';
import type { SpriteAspect } from './motion.ts';
import { largeKindsMentioned } from './place-words.ts';
import { playersOf, unseenOf } from './plan.ts';
import { SEEN_SCALE } from './prop-cuts.ts';
import { largeKindOf } from './scale.ts';
import { untagged } from './story-keys.ts';
import { needOfPath, spritePath, type CastPlan, type StageWord } from './types.ts';

/**
 * Said and shown (SHOWN-1, KI-901): what a shot's words name, and what its brief asks for, is in the picture.
 *
 * Story 1's owner heard the narration say "billion" over a shot with no cash on screen. The shot's brief asked for a
 * tag reading the depot's total; this channel draws no words on the picture; nothing was drawn in the tag's place.
 * Every coded check until now measured what IS on the stage (where people stand, what the camera cuts off, what moves
 * at a cut). None said that a thing the words name, or the brief asks for, is not there at all. Measured on story 1,
 * 10 of the 107 scenes of its fourth render had such a gap, and 11 of 107 as the system staged it when this was
 * written.
 *
 * So the scenes as built are read against the storyboard and the narration's words, the same way for any story:
 *
 * - SAID: a heard word that is a name word of a thing the render has a drawing for (closeups.ts thingWords: the match
 *   framing and close-ups use), where the shot's own must-show or objects name the thing too, wants the thing in the
 *   picture from the word's start to its end and SHOWN_GRACE_MS more: a prop of it in view (one riding in a thought
 *   bubble or a close-up's circle counts while its bubble or circle shows), a pose drawing named for it on someone in
 *   view, or the shot's set naming it (its one-word name, two of its name's words side by side, or its kind: one
 *   shared word of a set's long description is not the thing).
 *   Nothing of it in the scene: ABSENT. In the scene but not then: OFF-WORD.
 * - ASKED: a thing a must-show item names is seen at some time in the shot, else ABSENT. No word is needed, so this
 *   covers a thing the narration only calls "it".
 * - PERSON: a person the storyboard lists for the shot whose name is heard has a player's head in view from the word
 *   to its end and SHOWN_GRACE_MS more, else PERSON. Not asked: a BACKGROUND person, one the video never shows, and
 *   one named in passing whom the shot does not list. A person nobody of the cast plays cannot be judged: counted
 *   ('uncast'), never flagged.
 * - WORDS, only where the channel draws no words: a shot whose every must-show item is written words (wordsAsked)
 *   shows something in their place, an object in view at some time or a pose drawing that carries a word of those
 *   items, else WORDS. This is the "billion" shot: its tag could not be drawn and nothing stood in for it.
 *
 * A word is the thing's only where no longer name claims it: "helicopter" inside "the police helicopter crews at
 * Myttinge" is the crews', not the aircraft's (`claimed`). A thing nobody planned for the shot (neither its must-show
 * nor its objects name it) is not asked either: the narration names many things in passing.
 *
 * Not asked here: places and destinations (a name cannot tell where a shot is from where someone is going), amounts
 * by a list of number words (English only, and any object in view would pass it), whether the narrator's large
 * cut-in covers the thing, and how small the thing is on screen.
 *
 * It is information: the 'shown' check never counts in a render's pass or fail, and nothing here changes a staging.
 * shownFixes writes the re-staging reasons for a later, switched-off step.
 */

/** A thing or a person may come into the picture up to this long after its word ends and still be on its word. */
export const SHOWN_GRACE_MS = 500;
/** How often a word's window is looked at: about one frame of the video (nothing shorter is seen). */
export const SHOWN_WORD_STEP_MS = 40;
/** How often a whole shot is looked at, for a thing that only has to be seen at some time. */
export const SHOWN_SHOT_STEP_MS = 100;
/** A person is in the picture where their head is: the point this share down their figure, at its middle across. */
export const SHOWN_HEAD_AT = 0.11;
/** How many flags are named in the check's detail. */
export const SHOWN_NAMED = 5;
/**
 * How many shots a render may send back to be staged again for this check alone, once that step is switched on: one
 * staging call's worth, so the fix can never cost more than one more call.
 */
export const SHOWN_RESTAGE_MAX = 5;
/** A shot gets at most this many reasons from this check: more would crowd out the counted rules' own. */
const FIX_LINES_MOST = 3;
/** A brief's item is quoted in a flag up to this many characters (an item may run to a paragraph). */
const QUOTED_MOST = 100;

/** ABSENT: not in the scene (or never seen in it). OFF-WORD: in the scene, not in the picture on its word. */
export type ShownKind = 'ABSENT' | 'OFF-WORD' | 'PERSON' | 'WORDS';
const KINDS: readonly ShownKind[] = ['ABSENT', 'OFF-WORD', 'PERSON', 'WORDS'];
/** KI-911: each kind as the check's detail line says it (the flags keep their codes). */
const KIND_WORDS: Record<ShownKind, string> = {
  ABSENT: 'named but not in the scene',
  'OFF-WORD': 'in the scene but not on screen when it is said',
  PERSON: 'a person named but not on screen',
  WORDS: 'asked for in the brief but not shown',
};

export interface ShownFlag {
  /** The scene's id, and its shot's key. */
  scene: string;
  shotKey: string;
  kind: ShownKind;
  /**
   * What is missing: the drawings the word or the item names, by key without the story's tag, joined by "/" (ABSENT,
   * OFF-WORD); the person's name (PERSON); the brief's items, each quoted, joined by " / " (WORDS).
   */
  what: string;
  /** The heard word that names it, as said, and when it starts (ms into the scene); absent where no word does. */
  word?: string;
  ms?: number;
  /** The shot is one left empty (empty.ts): the narrator presents it, so it is not sent back for this. */
  empty: boolean;
  /** The flag in plain words, led by the scene's id. */
  detail: string;
}

export interface ShownReport {
  /** In the scenes' order; within a scene SAID, ASKED, PERSON, WORDS. */
  flags: ShownFlag[];
  /** How much was judged: things (SAID and ASKED), people with a player, and shots asked only in written words. */
  asked: { things: number; people: number; wordsOnly: number };
  /** People a shot lists and its words name whom nobody of the cast plays: not judged. */
  uncast: number;
  /** Heard words left to a longer name of someone or somewhere (`claimed`). */
  guarded: number;
  /** Heard words that name a thing nobody planned for the shot: neither its must-show nor its objects name it. */
  unplanned: number;
}

/** What the check reads of a scene: the render spec's scenes in their order. */
export interface ShownScene {
  id: string;
  shotKey: string | null;
  template: string;
  startMs: number;
  endMs: number;
  params: unknown;
}

/** What it reads of a storyboard shot (a ShotInput is one) and of a continuity subject (a SubjectInput is one). */
export interface ShownShot {
  key: string;
  spec: { mustShow: readonly { detail: string }[]; objects: readonly { name: string }[] };
  subjects: readonly { subjectKey: string; detail: { role: string } }[];
}
export interface ShownSubject {
  key: string;
  spec: { kind: string; name: string };
}

export interface ShownInput {
  /** The scenes as built (the render spec's). */
  scenes: readonly ShownScene[];
  /**
   * Each scene's time on the narration clock, by its id (the planned scenes). The built scenes' own times cannot be
   * used: a title scene put first moves them all, and the words are on the narration clock.
   */
  clock: readonly { id: string; startMs: number; endMs: number }[];
  words: readonly StageWord[];
  shots: readonly ShownShot[];
  subjects: readonly ShownSubject[];
  plan: Pick<CastPlan, 'characters' | 'props' | 'sets' | 'unseen'>;
  /**
   * Who plays whom as the choreographer answered it: shot key, then character key, then the subjects that character
   * was staged as in that shot. The cast plan alone leaves many people without a player (story 1: 14 of 36 named).
   */
  links: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>;
  /** The channel draws no words on the picture: the WORDS clause is asked. */
  wordless: boolean;
  aspect?: SpriteAspect | undefined;
}

// ── Written words ───────────────────────────────────────────────────────────

/**
 * The renderer's own honesty labels ("'Illustration'", "a reconstruction label"): it writes those itself on any
 * channel, so their quotation marks are no quotation and the label so named asks the stage for nothing.
 */
const OWN_LABELS = /['‘"“](?:illustration|reconstruction)['’"”](?:\s+labels?\b)?/gi;
const OWN_LABEL_WORDS = /\b(?:illustration|reconstruction) label\b/gi;
/** Quoted words, a clock time, a verb of reading, or a thing that carries words and is not said to be blank. */
const QUOTE = /["“”]|(?:^|[\s(])['‘][^'’]+['’]/;
const CLOCK = /\b\d{1,2}[:.]\d{2}\b/;
const READ = /\b(reads?|reading|saying|says|labell?ed|titled|captioned|headed|lettered|inscribed|spelling|spelled|spelt|written|worded|naming)\b/i;
const CARRIER = /\b(?<!blank )(?<!unlabell?ed )(?<!empty )(tags?|labels?|captions?|headlines?|placards?|banners?|scoreboards?|(?:name|date|time|place|title|attribution|role) ?(?:cards?|tags?|plates?|stamps?))\b/i;

/**
 * Whether a must-show item asks for written words on the picture ("Tag reading depot total, not haul", "Clock hands
 * landing on 05:08", "A waypoint pin labelled Grusgropen"). Narrower than the cast's test for a drawing that carries
 * text (plan.ts): that one reads "Poster-coloured legend scene" as text, which here flagged two shots that ask for
 * no words at all.
 */
export function wordsAsked(text: string): boolean {
  const t = text.replace(OWN_LABELS, '').replace(OWN_LABEL_WORDS, '');
  return QUOTE.test(t) || CLOCK.test(t) || READ.test(t) || CARRIER.test(t);
}

// ── Names ───────────────────────────────────────────────────────────────────

const spaced = (key: string) => key.replace(/-/g, ' ');
/** A drawing's file name: a prop's or a set's key, a pose's name. */
const fileName = (sprite: string) => (sprite.split('/').pop() ?? sprite).replace(/\.png$/i, '');
/** The words of a text that can name a thing (closeups.ts: the one list of words that say nothing). */
const content = (text: string): string[] => wordsOf(text).filter((w) => !NOT_THE_THING.has(w));
/**
 * A word that ends a joined word ("hammer" in "sledgehammer"): four letters or more, with a word's worth (three
 * letters) before it. A doing word is no joined name ("walking" is no king, "entering" no ring: most pose drawings
 * are named for what someone does), and neither is a word that only rhymes ("sprocket" is no rocket, "clamp" no lamp).
 */
const joined = (long: string, short: string): boolean => short.length >= 4 && long.length - short.length >= 3 && long.endsWith(short) && !long.endsWith('ing');
/** One word is the other, or its ending as a joined word. */
const sameWord = (a: string, b: string): boolean => a === b || joined(a, b) || joined(b, a);
/**
 * A cast key as one person: without the story's tag (a tag would read as a name word, and hide the member number
 * before it) and without a member number ("the-pilot-2-s1a2b3c" and "the-pilot" are one).
 */
const personOf = (key: string): string => untagged(key).replace(/-\d+$/, '');
/** The cast key an actor is drawn from (its first pose's drawing), as one person. */
function personStaged(a: StageActor): string {
  const need = needOfPath(a.poses[0]!.sprite);
  return personOf(need?.kind === 'character' ? need.key : need?.kind === 'pose' ? need.key.split('/')[0]! : a.id);
}

/** The drawings a render has of things: each one's name words, and its large kind where it is one (a helicopter). */
interface Drawings {
  words: Map<string, Set<string>>;
  kinds: Map<string, string>;
}

/**
 * Every thing the render has a drawing for, by key without the story's tag: the plan's props, and every prop drawing
 * staged in any scene (the choreographer may ask for one the plan did not list). A piece cut from the set is the set's.
 */
function drawingsOf(input: Pick<ShownInput, 'scenes' | 'plan'>): Drawings {
  const planned = new Map(input.plan.props.map((p) => [untagged(p.key), p]));
  const keys = new Set(planned.keys());
  for (const s of input.scenes) {
    if (s.template !== 'stage') continue;
    for (const x of (s.params as RenderStageParams).props) {
      const need = x.piece ? null : needOfPath(x.sprite);
      if (need?.kind === 'prop') keys.add(untagged(need.key));
    }
  }
  const out: Drawings = { words: new Map(), kinds: new Map() };
  for (const key of keys) {
    out.words.set(key, thingWords(spritePath.prop(key)));
    // Its key's words first, as the name: a plan kept from an earlier version may carry no name.
    const kind = largeKindOf(spaced(key), planned.get(key)?.name, planned.get(key)?.description)?.kind;
    if (kind) out.kinds.set(key, kind);
  }
  return out;
}

/** A thing as the check knows it: the drawings a word names, their name words together, and their large kinds. */
interface Thing {
  props: string[];
  words: Set<string>;
  kinds: Set<string>;
}

function thingNamed(d: Drawings, word: string): Thing | null {
  const props = [...d.words].filter(([, words]) => words.has(word)).map(([key]) => key);
  if (!props.length) return null;
  return { props, words: new Set(props.flatMap((k) => [...d.words.get(k)!])), kinds: new Set(props.flatMap((k) => (d.kinds.has(k) ? [d.kinds.get(k)!] : []))) };
}

/**
 * Whether a short text (a pose's name) shows a thing: one of its words is one of the thing's, or it names the thing's
 * large kind.
 */
const textShows = (text: string, thing: Thing): boolean =>
  wordsOf(text).some((x) => [...thing.words].some((n) => sameWord(x, n))) || (thing.kinds.size > 0 && [...largeKindsMentioned(text)].some((k) => thing.kinds.has(k)));

/**
 * Whether a text's words name a drawing: they hold its name where that is one word ("ladder"), or two of its name's
 * words side by side ("jet fuel" of the jet-fuel tank model; "water" alone is not the water cannon).
 */
function named(words: readonly string[], name: readonly string[]): boolean {
  if (name.length === 1) return words.includes(name[0]!);
  return name.some((w, j) => j + 1 < name.length && words.some((x, i) => x === w && words[i + 1] === name[j + 1]));
}

/** The storyboard's kinds of subject whose names can claim a word: people and places. */
const NAMING_KINDS: ReadonlySet<string> = new Set(['CHARACTER', 'BUILDING', 'ENVIRONMENT', 'LOCATION', 'MAP']);

/**
 * The longer names a heard word may belong to instead of a thing: the storyboard's people and places, the plan's sets
 * (by key) and its people (by key and by name). Only names of two words or more: a run of one claims nothing.
 */
function otherNames(input: Pick<ShownInput, 'subjects' | 'plan'>): string[][] {
  return [
    ...input.subjects.filter((s) => NAMING_KINDS.has(s.spec.kind)).map((s) => content(s.spec.name)),
    ...input.plan.sets.map((s) => content(spaced(untagged(s.key)))),
    ...input.plan.characters.flatMap((c) => [content(spaced(untagged(c.key))), content(c.name ?? '')]),
  ].filter((name) => name.length >= 2);
}

/** The longest run of neighbouring words, through the word at `at`, that also stand together in a name. */
function runAt(name: readonly string[], words: readonly string[], at: number): number {
  let best = 0;
  name.forEach((w, i) => {
    if (w !== words[at]) return;
    let run = 1;
    for (let a = at - 1, b = i - 1; a >= 0 && b >= 0 && words[a] === name[b]; a--, b--) run++;
    for (let a = at + 1, b = i + 1; a < words.length && b < name.length && words[a] === name[b]; a++, b++) run++;
    best = Math.max(best, run);
  });
  return best;
}

// ── The check ───────────────────────────────────────────────────────────────

/** A narration word heard over a scene: when it starts and ends, ms into the scene. */
interface Heard {
  text: string;
  from: number;
  to: number;
}

const secs = (ms: number) => (ms / 1000).toFixed(1);
/** A heard word without the punctuation round it ("cash." is "cash"). */
const bare = (text: string) => text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || text;
const quoted = (text: string) => `"${text.length > QUOTED_MOST ? `${text.slice(0, QUOTED_MOST - 1).trimEnd()}…` : text}"`;
/** The moments from `from` to `to`, a step apart. */
function timesFrom(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let t = from; t <= to; t += step) out.push(t);
  return out;
}

/**
 * What the scenes as built do not show of what their words name and their briefs ask (see above). Only stage scenes
 * of a storyboard shot are read; a scene the clock does not know has no heard words, so only its brief is asked.
 */
export function shownFlags(input: ShownInput): ShownReport {
  const { plan, aspect } = input;
  const shots = new Map(input.shots.map((s) => [s.key, s]));
  const subjects = new Map(input.subjects.map((s) => [s.key, s]));
  const clock = new Map(input.clock.map((c) => [c.id, c]));
  const sets = new Map(plan.sets.map((s) => [untagged(s.key), s]));
  const unseen = unseenOf(plan).subjects;
  const drawings = drawingsOf(input);
  const names = otherNames(input);
  const known = new Map<string, Thing | null>();
  const thingOf = (word: string): Thing | null => {
    if (!known.has(word)) known.set(word, thingNamed(drawings, word));
    return known.get(word) ?? null;
  };
  /**
   * Whether the word at its place is another name's, not the thing's: it stands in a run of two or more words of a
   * person's, a place's or a set's name, longer than the run it stands in of the thing's own key.
   */
  const claimed = (words: readonly string[], at: number, thing: Thing): boolean => {
    const own = Math.max(...thing.props.map((k) => runAt(content(spaced(k)), words, at)));
    const other = Math.max(0, ...names.map((name) => runAt(name, words, at)));
    return other >= 2 && other > own;
  };
  const report: ShownReport = { flags: [], asked: { things: 0, people: 0, wordsOnly: 0 }, uncast: 0, guarded: 0, unplanned: 0 };

  for (const sc of input.scenes) {
    if (sc.template !== 'stage' || !sc.shotKey) continue;
    const shot = shots.get(sc.shotKey);
    const sceneMs = sc.endMs - sc.startMs;
    if (!shot || sceneMs <= 0) continue;
    const p = sc.params as RenderStageParams;
    const last = sceneMs - 1;
    const at = clock.get(sc.id);
    // The words heard over the scene: those whose middle lies inside it (as closeups.ts heardOver), each with its end.
    const heard: Heard[] = at
      ? input.words.flatMap((w) => {
          const mid = (w.startMs + w.endMs) / 2;
          return mid >= at.startMs && mid < at.endMs ? [{ text: w.text, from: Math.max(0, w.startMs - at.startMs), to: w.endMs - at.startMs }] : [];
        })
      : [];
    const spoken = heard.flatMap((h) => content(h.text).map((word) => ({ ...h, word })));
    const spokenWords = spoken.map((h) => h.word);
    /** A word's window: from its start to its end and the grace, inside the scene (at least its one last moment). */
    const windowOf = (h: Heard): number[] => {
      const end = Math.min(last, h.to + SHOWN_GRACE_MS);
      return timesFrom(Math.min(h.from, end), end, SHOWN_WORD_STEP_MS);
    };
    const shotTimes = timesFrom(0, last, SHOWN_SHOT_STEP_MS);
    const empty = leftEmpty(p, sceneMs);
    const flag = (kind: ShownKind, what: string, detail: string, cue?: Heard) => {
      report.flags.push({ scene: sc.id, shotKey: shot.key, kind, what, ...(cue ? { word: bare(cue.text), ms: Math.round(cue.from) } : {}), empty, detail: `${sc.id}: ${detail}` });
    };

    // How the scene can show a thing: a prop of it, a pose drawing named for it, the set's own words.
    // A prop riding on a shape (a thought bubble's picture, a close-up's circle) is drawn only while its shape shows
    // (KI-806). The renderer draws both for 120 ms more, shrinking away (stage-motion.ts ridesShownAt, KI-983). Those
    // are left out here on purpose: a thing on its way out does not count as shown.
    const rides = (x: StageProp, t: number): boolean => {
      const host = x.attachTo === undefined ? undefined : p.shapes.find((sh) => sh.id === x.attachTo);
      return !host || (t >= host.atMs && (host.untilMs === undefined || t <= host.untilMs));
    };
    const propSeen = (x: StageProp, t: number): boolean => {
      const st = propAt(x, t);
      return !!st && st.scale >= SEEN_SCALE && rides(x, t) && inView(p, t, st.x, st.y);
    };
    const isThing = (x: StageProp, thing: Thing): boolean => {
      if (x.piece) return false;
      const key = untagged(fileName(x.sprite));
      const kind = drawings.kinds.get(key);
      return [...(drawings.words.get(key) ?? thingWords(spritePath.prop(key)))].some((n) => thing.words.has(n)) || (kind !== undefined && thing.kinds.has(kind));
    };
    // (The neutral drawing's file is "base": a file name, not a word for what it shows.)
    const poseShows = (sprite: string, thing: Thing): boolean => fileName(sprite) !== 'base' && textShows(spaced(fileName(sprite)), thing);
    const onStage = (a: StageActor, t: number): boolean => t >= a.enter.atMs && !(a.exit && t >= a.exit.atMs);
    const setKey = untagged(fileName(p.set.background ?? ''));
    const setWords = `${spaced(setKey)} ${sets.get(setKey)?.name ?? ''} ${sets.get(setKey)?.description ?? ''}`;
    const setSays = content(setWords);
    // A set's words are a paragraph about a place, and a paragraph holds a word of many a drawing's name: story 1's
    // hangar has "water all round the island" (no water cannon) and its office "a cork pin board" (no map pin). So one
    // shared word is not enough here, as it is in a pose's short name: the set must name the thing (`named`) or its
    // kind.
    const inSet = (thing: Thing) =>
      (thing.kinds.size > 0 && [...largeKindsMentioned(setWords)].some((k) => thing.kinds.has(k))) || thing.props.some((k) => named(setSays, [...drawings.words.get(k)!]));
    const inPose = (thing: Thing) => p.actors.some((a) => a.poses.some((q) => poseShows(q.sprite, thing)));
    const propSeenAt = (thing: Thing, t: number) => p.props.some((x) => isThing(x, thing) && propSeen(x, t));
    const poseSeenAt = (thing: Thing, t: number) =>
      p.actors.some((a) => {
        if (!onStage(a, t) || !poseShows(a.poses[poseIndexAt(a.poses, t)]!.sprite, thing)) return false;
        const f = figureAt(a, t, aspect);
        return inView(p, t, (f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2);
      });
    /** When a thing is first in the picture in the shot, to the millisecond; null: never. */
    const firstSeen = (thing: Thing): number | null => {
      let t = timesFrom(0, last, SHOWN_WORD_STEP_MS).find((ms) => propSeenAt(thing, ms) || poseSeenAt(thing, ms));
      if (t === undefined) return null;
      while (t > 0 && (propSeenAt(thing, t - 1) || poseSeenAt(thing, t - 1))) t--;
      return t;
    };

    // What the shot's own brief plans: the things its must-show items name (each with the item that names it) and the
    // things its objects name. A word a longer name claims is no more the thing's in a brief than in the narration.
    const must = new Map<string, string>();
    for (const m of shot.spec.mustShow) {
      const words = content(m.detail);
      words.forEach((w, i) => {
        const thing = thingOf(w);
        if (thing && !must.has(w) && !claimed(words, i, thing)) must.set(w, m.detail);
      });
    }
    const objects = new Set<string>();
    for (const o of shot.spec.objects) {
      const words = content(o.name);
      words.forEach((w, i) => {
        const thing = thingOf(w);
        if (thing && !claimed(words, i, thing)) objects.add(w);
      });
    }

    // Once a drawing a shot: what has been asked, as the drawings each asking word names. A word that names the same
    // drawings, or those and more, adds nothing ("the launch" after "the tower"). One that names fewer is a question of
    // its own, whichever comes first: "the tower" after "the launch", which the launch button alone had answered.
    const asked: string[][] = [];
    const again = (thing: Thing) => asked.some((props) => props.every((k) => thing.props.includes(k)));

    // SAID: a thing named on a word.
    spoken.forEach((h, i) => {
      const thing = thingOf(h.word);
      if (!thing || again(thing)) return;
      if (claimed(spokenWords, i, thing)) {
        report.guarded++;
        return;
      }
      if (!must.has(h.word) && !objects.has(h.word)) {
        report.unplanned++;
        return;
      }
      asked.push(thing.props);
      report.asked.things++;
      // The set shows what it names all through the shot.
      if (inSet(thing)) return;
      const what = thing.props.join('/');
      const said = `"${bare(h.text)}" is heard at ${secs(h.from)} s`;
      if (!inPose(thing) && !p.props.some((x) => isThing(x, thing))) {
        flag('ABSENT', what, `${said} and ${what} is not in the scene`, h);
        return;
      }
      if (windowOf(h).some((t) => propSeenAt(thing, t) || poseSeenAt(thing, t))) return;
      const first = firstSeen(thing);
      flag('OFF-WORD', what, `${said} and ${what} is in the scene but not in the picture then (${first === null ? 'it is never in the picture' : `seen at ${secs(first)} s`})`, h);
    });

    // ASKED: a thing the brief must show that no word asked for above: in the picture at some time. A pose drawing
    // named for it holds it, and a set that names it shows it, whenever they are there.
    // The word that names the fewest drawings first, so that the brief's own word order changes nothing.
    const planned = [...must].map(([word, item]) => ({ item, thing: thingOf(word)! }));
    for (const { item, thing } of planned.sort((a, b) => a.thing.props.length - b.thing.props.length)) {
      if (again(thing)) continue;
      asked.push(thing.props);
      report.asked.things++;
      if (inPose(thing) || inSet(thing) || shotTimes.some((t) => propSeenAt(thing, t))) continue;
      const what = thing.props.join('/');
      flag('ABSENT', what, `must show ${quoted(item)} and ${what} is never in the picture`);
    }

    // PERSON: someone the shot lists whose name is heard; the first word that names them is their cue.
    const here = new Map<string, StageActor[]>();
    for (const a of p.actors) here.set(personStaged(a), [...(here.get(personStaged(a)) ?? []), a]);
    const answered = [...(input.links.get(shot.key) ?? [])];
    for (const x of shot.subjects) {
      const s = subjects.get(x.subjectKey);
      if (!s || s.spec.kind !== 'CHARACTER') continue;
      const cue = heard.find((h) => namedIn([h.text], s.spec.name));
      if (!cue || x.detail.role === 'BACKGROUND' || unseen.has(x.subjectKey)) continue;
      // Who plays them: the plan's cast for them, and whoever the choreographer staged as them in this shot.
      const players = new Set([...playersOf(plan, x.subjectKey).map((c) => personOf(c.key)), ...answered.filter(([, played]) => played.has(x.subjectKey)).map(([character]) => personOf(character))]);
      if (!players.size) {
        report.uncast++;
        continue;
      }
      report.asked.people++;
      const actors = [...players].flatMap((k) => here.get(k) ?? []);
      const headSeen = (a: StageActor, t: number): boolean => {
        if (!onStage(a, t)) return false;
        const f = figureAt(a, t, aspect);
        return inView(p, t, (f.x0 + f.x1) / 2, f.y0 + (f.y1 - f.y0) * SHOWN_HEAD_AT);
      };
      if (actors.length && windowOf(cue).some((t) => actors.some((a) => headSeen(a, t)))) continue;
      const who = `${s.spec.name} (${[...players].join(', ')})`;
      flag('PERSON', s.spec.name, `"${bare(cue.text)}" is heard at ${secs(cue.from)} s and ${who} is ${actors.length ? 'in the scene but not in the picture then' : 'not in the scene'}`, cue);
    }

    // WORDS: a brief that asks only for written words, on a channel that draws none.
    const items = shot.spec.mustShow.map((m) => m.detail);
    if (input.wordless && items.length && items.every((item) => wordsAsked(item))) {
      report.asked.wordsOnly++;
      const asked = [...new Set(items.flatMap(content))];
      const carried = p.actors.some((a) => a.poses.some((q) => fileName(q.sprite) !== 'base' && wordsOf(spaced(fileName(q.sprite))).some((y) => asked.some((x) => sameWord(x, y)))));
      if (!carried && !shotTimes.some((t) => p.props.some((x) => !x.piece && propSeen(x, t)))) {
        const what = items.map(quoted).join(' / ');
        flag('WORDS', what, `asked only in written words (${what}), which this channel does not draw, and nothing is drawn in their place`);
      }
    }
  }
  return report;
}

/**
 * The 'shown' check: information (it is to be listed in INFORMATION_CHECKS), never counted in a render's pass or
 * fail. The shots are counted once each; the kinds count flags (a shot may have two); "in shots left empty" counts
 * the flagged shots the narrator presents because nothing of the story is staged in them (empty.ts).
 */
export function shownCheck(report: ShownReport): AnimationCheck {
  const asked = `${report.asked.things} thing(s), ${report.asked.people} person(s), ${report.asked.wordsOnly} words-only shot(s) asked`;
  if (!report.flags.length) {
    return {
      name: 'shown',
      ok: true,
      detail: `of the things the cast has a drawing for, every one a shot's words name is in the picture on its word and every one its brief asks for is in it; every listed person whose name is heard is in view; no shot asked only in written words is left with nothing drawn (${asked}; ${report.uncast} named with no drawing in the cast, not judged; a thing with no drawing of its own is not asked for)`,
    };
  }
  const scenes = new Set(report.flags.map((f) => f.scene));
  // KI-911: the owner reads this line on the render's page: each kind is in words, and one with no flag is left out.
  const kinds = KINDS.flatMap((k) => {
    const n = report.flags.filter((f) => f.kind === k).length;
    return n ? [`${KIND_WORDS[k]}: ${n}`] : [];
  }).join(', ');
  const empty = new Set(report.flags.filter((f) => f.empty).map((f) => f.scene)).size;
  const named = report.flags.slice(0, SHOWN_NAMED).map((f) => f.detail).join('; ');
  return {
    name: 'shown',
    ok: false,
    detail: `${scenes.size} shot(s) do not show what their words name or their brief asks (${kinds}; ${empty} in shots left empty): ${named}${report.flags.length > SHOWN_NAMED ? '; …' : ''} (${asked}; ${report.uncast} not judged)`,
  };
}

/**
 * The re-staging reasons of the flagged shots, by shot key, each in the form the counted rules' reasons take
 * (staging.ts stagingFixes: the rule's name, then what is wrong and what to do). For a later step that is switched
 * off: until the flags have been judged against a real render, nothing is staged again for them.
 *
 * Only ABSENT, OFF-WORD and WORDS: no PERSON flag has been seen yet to write its reason against. Never a shot left
 * empty: the narrator presents it. At most FIX_LINES_MOST lines a shot.
 */
export function shownFixes(report: ShownReport): Map<string, string[]> {
  const fixes = new Map<string, string[]>();
  for (const f of report.flags) {
    if (f.empty || f.kind === 'PERSON') continue;
    const lines = fixes.get(f.shotKey) ?? [];
    if (lines.length >= FIX_LINES_MOST) continue;
    // A word may name several drawings: the first is asked for, and the reason names it as words and as its key.
    const key = f.what.split('/')[0]!;
    const heard = f.word !== undefined && f.ms !== undefined ? { word: f.word, s: secs(f.ms) } : null;
    const line =
      f.kind === 'WORDS'
        ? `the brief asks for written words (${f.what}) and this channel draws none: show the thing those words are about as an object on stage, in view while it is talked about`
        : f.kind === 'OFF-WORD' && heard
          ? `"${heard.word}" is heard at ${heard.s} s and ${spaced(key)} is not in the picture then: have it in view from ${heard.s} s until the word ends`
          : `the shot must show ${spaced(key)} and it is never in the picture: put prop ${key} on stage where the camera shows it${heard ? `, there when "${heard.word}" is heard (${heard.s} s)` : ''}`;
    // (Two words of one brief can ask for the same drawing: one reason.)
    if (!lines.includes(`SHOWN: ${line}`)) fixes.set(f.shotKey, [...lines, `SHOWN: ${line}`]);
  }
  return fixes;
}
