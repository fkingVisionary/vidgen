import { mayMend } from '@docengine/providers';
import { z } from 'zod';
import { DANGER_WORDS } from './danger.ts';
import { SEATED_POSE } from './places.ts';
import { ACTOR_SAFE_X, unseenOf } from './plan.ts';
import { FLOOR_Y, facesLeft, stoodByRules, type RuledActor } from './rules.ts';
import type { ActorOutput, ChoreographyOutput, SceneOutput } from './schemas.ts';
import { NEW_STORY_SUFFIX, type CastPlan, type ShotInput, type StageWord } from './types.ts';

/**
 * DIRECT-REVIEW (SW-133, KI-874): a director reads each scene's staging, as the choreographer answered it, before
 * anything is drawn for it, and the scenes staged weakly are sent back to the choreographer once with the director's
 * notes. A text-only call, so a fix costs a choreographer call and never a picture: the look review sees the same
 * faults only once the drawings are paid for. The owner, of story 1's fifth render: "the court scene is just 3 people
 * kinda bumbling about ... we want excellent quality levels". Off unless ANIMATION_DIRECTOR_REVIEW is on. 2 (POINT-1,
 * KI-881): a scene whose words point at something not on stage scores as confusing, and its notes name the object.
 */
export const DIRECT_REVIEW_PROMPT_VERSION = 'direct-review-2';
/**
 * KI-982: the version of the director's words a render asks with: a new story's he is told more. A read kept with a
 * scene is held against it (keptReads), so one made with other words is made again.
 */
export const directReviewVersion = (newStory = false): string =>
  newStory ? `${DIRECT_REVIEW_PROMPT_VERSION}+${NEW_STORY_SUFFIX}` : DIRECT_REVIEW_PROMPT_VERSION;
export const DIRECT_REVIEW_TASK = 'animation.direct-review';
/** A scene the director scores under this (of 10) is sent back to the choreographer once. */
export const DIRECT_REVIEW_BAR = 7;
/**
 * At most this share of a render's staged scenes is sent back (the lowest scores first): what a render may spend on
 * the director's fixes is known before it starts. Story 1: 32 of its 107 scenes.
 */
export const DIRECT_REVIEW_MAX_SHARE = 0.3;
/** Scenes the director reads in one call: neighbours side by side (a scene like the one before it is seen as such). */
export const DIRECT_REVIEW_SHOTS_PER_CALL = 15;
/**
 * What one scene's answer is expected to take (a score, notes under the bar, and its share of the model's thinking at
 * low effort): the call's price is estimated at it.
 */
export const DIRECT_REVIEW_TOKENS_PER_SHOT = 250;
/** The answer's ceiling, thinking included: the call is never cut off for its length (it is paid for what it takes). */
export const DIRECT_REVIEW_MAX_TOKENS = 12_000;
export const directReviewOutputTokens = (shots: number): number => Math.min(DIRECT_REVIEW_MAX_TOKENS, Math.max(1_500, shots * DIRECT_REVIEW_TOKENS_PER_SHOT));

/**
 * What one scene's plan takes in the director's prompt (its heading, words, brief and staging in words), for a
 * render's estimate, made before there is any staging to write out. Measured on story 1's 107 scenes as its fourth
 * render staged them: 953 characters a scene on average.
 */
export const DIRECT_REVIEW_CHARS_PER_SCENE = 1_000;
/**
 * KI-982: what a new story's read takes besides, for the estimate: each scene's purpose and mood, and once a read the
 * names of what the story has. An allowance for some 45 names and a sentence of purpose, not a measurement.
 */
export const NEW_STORY_CHARS = { perScene: 150, perRead: 1_200 } as const;

/**
 * The director's calls for a render of `staged` choreographed shots, as the estimate prices them: its reads (runs of
 * 15, each with its prompt's length in characters and its answer's ceiling in tokens), and the most runs of `perCall`
 * scenes it may send back to the choreographer. `newStory` (KI-982): with what a new story's reads are told besides.
 */
export function directReviewCalls(staged: number, perCall: number, newStory = false): { reads: { chars: number; outputTokens: number }[]; sentBackCalls: number } {
  if (!staged) return { reads: [], sentBackCalls: 0 };
  const each = DIRECT_REVIEW_CHARS_PER_SCENE + (newStory ? NEW_STORY_CHARS.perScene : 0);
  const once = directReviewSystemPrompt(newStory).length + (newStory ? NEW_STORY_CHARS.perRead : 0);
  const reads = Array.from({ length: Math.ceil(staged / DIRECT_REVIEW_SHOTS_PER_CALL) }, (_, i) => {
    const n = Math.min(DIRECT_REVIEW_SHOTS_PER_CALL, staged - i * DIRECT_REVIEW_SHOTS_PER_CALL);
    return { chars: once + n * each, outputTokens: directReviewOutputTokens(n) };
  });
  return { reads, sentBackCalls: Math.ceil(Math.max(1, Math.floor(staged * DIRECT_REVIEW_MAX_SHARE)) / perCall) };
}

/** The checkpoint step of the director's `i`th run of scenes (0-based), and of the `i`th run sent back. */
export const reviewStep = (i: number): string => (i ? `direct.review.${i + 1}` : 'direct.review');
export const redirectStep = (i: number): string => (i ? `redirect.${i + 1}` : 'redirect');

/**
 * Every step the review may save for a render of `staged` choreographed shots, in the order they run: its reads, then
 * the runs of `perCall` scenes sent back (at most the share). The render's checkpoint keeps them after the first
 * staging, so a restart reuses them.
 */
export function directReviewSteps(staged: number, perCall: number): string[] {
  const reads = Math.ceil(staged / DIRECT_REVIEW_SHOTS_PER_CALL);
  const sent = Math.ceil(Math.max(1, Math.floor(staged * DIRECT_REVIEW_MAX_SHARE)) / perCall);
  return [...Array.from({ length: reads }, (_, i) => reviewStep(i)), ...Array.from({ length: sent }, (_, i) => redirectStep(i))];
}

export const DirectReviewOutput = z
  .object({
    scenes: z
      .array(
        z
          .object({
            shotKey: z.string().trim().min(1).max(64),
            /** 1 to 10: how well the staging tells its words (see the system prompt's scale). */
            score: z.number().min(1).max(10),
            /** Up to three notes, each one change the choreographer can make (who, what, on which word). */
            issues: z.array(z.string().trim().min(1).max(300)).max(3),
          })
          .strict(),
      )
      .max(DIRECT_REVIEW_SHOTS_PER_CALL),
  })
  .strict();
export type DirectReviewOutput = z.infer<typeof DirectReviewOutput>;
/** KI-998: a fourth note on a scene is cut, where it cost the notes on all fifteen. Never the scenes. */
mayMend(DirectReviewOutput, { cut: ['scenes.issues'] });
export type DirectScore = DirectReviewOutput['scenes'][number];
/** One read as the render saves it: the scores, or why it was not made. */
export const DirectReviewSaved = z.object({ scores: z.array(DirectReviewOutput.shape.scenes.element), note: z.string().nullable() });

/** KI-982, a new story: the band of a scene that is only a scene, with the big moment staged like any other. */
const FLAT_REVEAL = '; a reveal or a turn staged like any other shot';

/**
 * KI-982, a new story: what the director is told besides. What the story has and who is never shown (LOOK-8): he asked
 * for things nobody would draw, and a scene told without a person who is never shown read as one with somebody missing.
 * Whom the stage turns (STAGE-M1): the re-staging cannot change it. A run of like pictures (RHYTHM-4): he alone reads
 * the scenes side by side. No score is given for it: the scenes sent back stay the weakest, at most their share. What
 * the story was sent back for (askedOf): he could mark down, and have undone, just what the owner had asked for.
 */
const NEW_STORY_NOTES = [
  "The request lists the story's people, things and places by name, and anyone the video never shows. A scene told " +
    'without someone who is never shown is right: never mark it down for that, and never ask for them. Your notes ' +
    'use what is listed. You may ask for one more ordinary person where a scene needs one (a clerk, an onlooker), but ' +
    'never for a new thing or place: nobody would draw it.',
  'The stage turns people itself: each faces the middle of the group they stand in, someone alone the middle of the ' +
    'picture, and someone walking on or off the way they walk; someone by a danger, or looking at or pointing to a ' +
    'thing, may be turned to that instead. The staging says how each will face, where that can be told beforehand. ' +
    'Ask for a different place, not a turn.',
  'Read the scenes in order. Where three or more in a row show the same people in the same place at about the same ' +
    'size, name the one that should differ and how, with what the scene already has: a closer or wider camera, ' +
    'another of their poses, or an object used. Weigh it as you see it: only a scene you score under ' +
    `${DIRECT_REVIEW_BAR} is staged again.`,
  'Where the story was sent back with a note, the request says what was asked, of every scene or of one. That is ' +
    'wanted: see whether the staging does it, never mark a scene down for it, and never ask for the opposite.',
];

/** The director's system prompt; `newStory` (KI-982): with FLAT_REVEAL and NEW_STORY_NOTES. */
export function directReviewSystemPrompt(newStory = false): string {
  return [
    'You are the director of an animated explainer. The pictures are flat cut-out cartoon drawings: people and objects on a painted set. A scene moves only by what its staging says: people enter and leave from a side on a word, stand at a place across the picture (x from 0 at the left to 1 at the right), change to another drawing of themselves (a pose) on a word, talk (their mouth moves) over words, hop on a word; objects are placed and moved by keyframes; the camera holds, punches in or pans on a word. A narrator speaks over every scene; the people of the story do not speak aloud.',
    'You read the choreographer\'s staging of each scene before anything is drawn for it, beside the words spoken over it and what the storyboard asks it to show, and you send back the scenes that would not tell their words well. Fixing one now costs a few cents; once it is drawn, much more.',
    'Score each scene from 1 to 10:',
    '- 9-10: excellent. What the words say is acted out as they say it; every person on stage has a reason to be there and does something that fits the moment; the eye knows where to look; the camera serves the beat.',
    '- 7-8: good. Clear and fitting, with at most a small missed chance.',
    '- 5-6: generic. The right people are there but they stand about; the scene would fit almost any line; the key moment of the words has no action, reaction or camera beat on it; one pose held through several beats' + (newStory ? FLAT_REVEAL : '') + '.',
    '- 3-4: confusing or wrong. It shows something else than the words, people face away from whom they deal with, the person the words are about is missing or lost in a crowd, what the words point at is not on stage ("look at that billion" with no money in the picture), an action lands long before or after its words.',
    '- 1-2: broken. Nothing the words need is shown.',
    'Judge the staging only: never the drawings themselves, colours, the narration\'s wording, captions or the narrator (he is added in a corner later). A short scene (under about 2 seconds) needs only one clear picture. A scene that carries on an action from the scene before it may keep that framing.',
    'For each scene under 7, give up to three notes, each one concrete change the choreographer can make with what the story has: who, what they do or where they go, and on which word ("on \'verdict\' the judge changes to a pose striking the gavel and the camera punches in on him"; "the two guards stand either side of the dock facing it, not in a row with the lawyer"). Prefer the people, poses, objects and place the scene already uses; ask for a new pose only where the moment needs one. Where the words point at something ("look at", "this", "that", "here", an amount), name the object of the story that shows it on that word: money as the money itself (stacked notes, sacks of cash), never a written figure. Never ask for words on screen. For a scene of 7 or more, give no notes.',
    ...(newStory ? NEW_STORY_NOTES : []),
    'Answer every scene you are given, by its key, once.',
  ].join('\n');
}

/** Each word of a shot, by id, as said ("verdict" at 2.4 s into the shot). */
function wordsOf(shot: Pick<ShotInput, 'startMs' | 'endMs'>, words: readonly StageWord[]): StageWord[] {
  return words.filter((w) => w.startMs >= shot.startMs && w.startMs < shot.endMs);
}

/**
 * KI-982: the things of the story its people keep back from (danger.ts), by key: each one a scene of the render marks
 * as a danger, and each one named or described as one.
 */
export function dangersOf(
  plan: Pick<CastPlan, 'props'>,
  answers: readonly (ChoreographyOutput | null)[] = [],
): Set<string> {
  const staged = answers.flatMap((o) => (o?.scenes ?? []).flatMap((s) => s.props));
  const things = [...plan.props, ...answers.flatMap((o) => o?.newCast.props ?? [])];
  const named = things.filter((t) => DANGER_WORDS.test([t.name, t.description].filter(Boolean).join(' ; ')));
  return new Set([...staged.filter((p) => p.danger === true).map((p) => p.prop), ...named.map((t) => t.key)]);
}

/** A pose named for someone looking at a thing, pointing to it, reaching for it or showing it. */
const TO_A_THING =
  /(?:^|-)(?:look|point|star|peer|glanc|gaz|gestur|watch|reach|tap|show|present)(?:e|s|es|ing|ping)?(?:-|$)/;

/** A thing this near someone (a share of the frame's width) is on neither side of them (danger.ts, facingDanger). */
const AT_THEM = 0.02;

/** Where the staging rules stand the people of an answer (stoodByRules), from where it puts them. */
const stoodOf = (actors: readonly ActorOutput[]): RuledActor[] =>
  stoodByRules(
    actors.map((a) => ({
      id: a.id,
      poses: [],
      x: Math.min(ACTOR_SAFE_X[1], Math.max(ACTOR_SAFE_X[0], a.x)),
      y: FLOOR_Y,
      height: a.height,
      ...(a.sizeGag ? { sizeGag: true } : {}),
      enter: { atMs: 0, from: a.enter.from },
      hops: [],
      talk: [],
      zIndex: 0,
    })),
    [],
  );

/** Someone of a scene whom an earlier one showed in the same place: where they stood, and if they may be there yet. */
export interface SeenThere {
  x: number;
  still: boolean;
}

/**
 * KI-982: the people of each scene whom an earlier one showed in its place (shot key -> their ids in the scene): the
 * stage stands them where they stood there, whatever the new answer says (places.ts, keepBlocking), and whoever did
 * not leave is there yet as the scene opens, facing the way they faced (keepFacing). So may someone be whom the scene
 * just before sends off: they stay where this one opens on them (KI-795). `scenes`: the story's, in order; `placeOf`:
 * the place a set is a picture of. A scene without a set borrows the one before it; the floors of one picture count as
 * one place.
 */
export function seenThere(
  scenes: readonly SceneOutput[],
  placeOf: (set: string) => string = (set) => set,
): Map<string, Map<string, SeenThere>> {
  const spots = new Map<string, Map<string, number>>();
  const standing = new Map<string, string>();
  const out = new Map<string, Map<string, SeenThere>>();
  let place = '';
  let justBefore = new Set<string>();
  for (const { shotKey, set, actors } of scenes) {
    const now = set === null ? place : placeOf(set);
    if (now !== place) justBefore = new Set();
    place = now;
    const here = spots.get(place) ?? new Map<string, number>();
    const seen = new Map<string, SeenThere>();
    for (const [i, { id, x }] of stoodOf(actors).entries()) {
      const { character, exit } = actors[i]!;
      const was = here.get(character);
      const still = standing.get(character) === place || justBefore.has(character);
      if (was !== undefined) seen.set(id, { x: was, still });
      else here.set(character, x);
      if (exit) standing.delete(character);
      else standing.set(character, place);
    }
    justBefore = new Set(actors.map((a) => a.character));
    spots.set(place, here);
    out.set(shotKey, seen);
  }
  return out;
}

/**
 * KI-982: whether each person of a scene will face left once the stage has turned them: as facesLeft says of where the
 * staging rules stand them (stoodOf: a crowded group is spread out first). Null, and so nothing is said, where the
 * stage may turn them another way:
 * - a danger, which whoever does not handle it is turned to, rests on their other side, or a thing does and a pose of
 *   theirs looks at one or points to one (KI-983 turns them to it). Who handles a danger, and which thing a look is at,
 *   is only known once the scene is built;
 * - people an earlier scene showed in this place (`seen`: seenThere) are stood where they were, and there they face
 *   another way than where the answer puts them;
 * - they are standing there yet and are alone, or seated all through: they go on facing the way they faced;
 * - they are alone and walk on: they keep the way they walk, but the build may bring them on by the other side (with a
 *   narrator in his corner), or have them there from the cut, and then they face the middle.
 * The room made later on for someone new beside people who stand where they stood, and for the narrator in his corner,
 * is not known here, and turns a few in a group: of 37,632 people in random stories put through buildScenes, 0.5% were
 * told the wrong way, where it was 23% by the answer's own places. A person past MAX_ACTORS is not staged, and has no
 * entry.
 */
function facedAs(
  scene: SceneOutput,
  dangers: ReadonlySet<string>,
  seen: ReadonlyMap<string, SeenThere>,
): (boolean | null)[] {
  const stood = stoodOf(scene.actors);
  const alone = stood.length === 1;
  const at = stood.map((a) => a.x);
  const kept = stood.map((a) => seen.get(a.id)?.x ?? a.x);
  const usual = facesLeft(at);
  const asKept = facesLeft(kept);
  const things = scene.props.flatMap((p) => {
    const { x } = p.keys.at(-1)!;
    const danger = p.danger === true || (p.danger !== false && dangers.has(p.prop));
    return x >= 0 && x <= 1 && (danger || p.placement !== 'flies') ? [{ x, danger }] : [];
  });
  return stood.map(({ id }, i) => {
    const a = scene.actors[i]!;
    const seated = a.poses.length > 0 && a.poses.every((p) => SEATED_POSE.test(p.pose));
    const walksOn = a.enter.from === 'left' || a.enter.from === 'right';
    if (usual[i] !== asKept[i] || (alone && walksOn) || (seen.get(id)?.still && (alone || seated))) return null;
    const looks = !a.talk.length && a.poses.some((p) => TO_A_THING.test(p.pose));
    const behind = (thing: number) =>
      [at[i]!, kept[i]!].some((x) => Math.abs(thing - x) > AT_THEM && (thing < x) !== usual[i]);
    return things.some((t) => (t.danger || looks) && behind(t.x)) ? null : usual[i]!;
  });
}

/**
 * One scene's staging as the director reads it: who is on stage (by name), where, from which word to which, in which
 * pose; the objects; the camera. Word references are the words said ("on 'verdict' (2.4 s)"). `newStory` (KI-982):
 * each person faces the way the stage will turn them (facedAs, with the story's `dangers`: dangersOf, and those an
 * earlier scene showed there, `seen`: seenThere), not the way the answer said, which it overwrites; where that is not
 * certain, no way is said.
 */
export function stagingText(
  scene: SceneOutput,
  ctx: {
    shot: Pick<ShotInput, 'startMs' | 'endMs'>;
    words: readonly StageWord[];
    names: ReadonlyMap<string, string>;
    newStory?: boolean;
    dangers?: ReadonlySet<string>;
    seen?: ReadonlyMap<string, SeenThere>;
  },
): string {
  const byId = new Map(ctx.words.map((w) => [w.id, w] as const));
  const on = (id: string | null | undefined): string => {
    if (!id) return 'the start';
    const w = byId.get(id);
    return w ? `'${w.written ?? w.text}' (${((w.startMs - ctx.shot.startMs) / 1000).toFixed(1)} s)` : `word ${id}`;
  };
  const name = (key: string | null | undefined): string => (key ? (ctx.names.get(key) ?? key) : 'none');
  const x = (n: number) => n.toFixed(2);
  const lines: string[] = [];
  lines.push(`set: ${scene.set ? name(scene.set) : `a plain colour${scene.colour ? ` (${scene.colour})` : ''}`}${scene.floor ? `, on ${scene.floor}` : ''}`);
  if (!scene.actors.length) lines.push('people: nobody');
  const turned = ctx.newStory ? facedAs(scene, ctx.dangers ?? new Set(), ctx.seen ?? new Map()) : null;
  for (const [i, a] of scene.actors.entries()) {
    const left = turned ? (turned[i] ?? null) : a.flip;
    const facing = left === null ? '' : `, facing ${left ? 'left' : 'right'}`;
    const parts = [`${name(a.character)} (${a.id}) at x ${x(a.x)}, ${x(a.height)} of the picture tall${facing}`];
    parts.push(a.enter.from === 'none' ? (a.enter.at ? `there from ${on(a.enter.at)}` : 'there from the start') : `enters from the ${a.enter.from} on ${on(a.enter.at)}`);
    if (a.exit) parts.push(`leaves to the ${a.exit.to} on ${on(a.exit.at)}`);
    if (a.poses.length) parts.push(`poses: ${a.poses.map((p) => `${p.pose} on ${on(p.at)}`).join(', ')}`);
    if (a.talk.length) parts.push(`talks ${a.talk.map((t) => `${on(t.from)}-${on(t.to)}`).join(', ')}`);
    if (a.hops.length) parts.push(`hops on ${a.hops.map((h) => on(typeof h === 'string' ? h : h.at)).join(', ')}`);
    if (a.sizeGag) parts.push('drawn oversized as a gag');
    lines.push(`- ${parts.join('; ')}`);
  }
  for (const p of scene.props) {
    const keys = p.keys.map((k) => `(${x(k.x)}, ${x(k.y)}) on ${on(k.at)}`).join(' then ');
    lines.push(`- object ${name(p.prop)} (${p.placement}${p.danger ? ', a danger' : ''}), ${x(p.height)} tall, at ${keys}`);
  }
  if (scene.pops.length) lines.push(`pop-ups: ${scene.pops.map((p) => `"${p.text}" on ${on(p.at)}`).join(', ')}`);
  lines.push(scene.camera.length ? `camera: ${scene.camera.map((c) => `${c.zoom === 1 ? 'wide' : `zoom ${c.zoom.toFixed(2)}`} at (${x(c.x)}, ${x(c.y)}) ${c.ease} on ${on(c.at)}`).join(', ')}` : 'camera: still, wide');
  return lines.join('\n');
}

/** The names a staging's keys stand for: the cast plan's and the answer's new cast's (people, objects, places). */
export function namesOf(plan: Pick<CastPlan, 'characters' | 'props' | 'sets'> | null | undefined, answers: readonly (ChoreographyOutput | null)[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const c of plan?.characters ?? []) names.set(c.key, c.name);
  for (const p of plan?.props ?? []) names.set(p.key, p.name);
  for (const s of plan?.sets ?? []) names.set(s.key, s.name);
  for (const o of answers) {
    for (const c of o?.newCast.characters ?? []) if (!names.has(c.key)) names.set(c.key, c.name);
    for (const p of o?.newCast.props ?? []) if (!names.has(p.key)) names.set(p.key, p.name);
    for (const s of o?.newCast.sets ?? []) if (!names.has(s.key)) names.set(s.key, s.name);
  }
  return names;
}

export interface DirectReviewShot {
  shot: ShotInput;
  /** What the storyboard asks the shot to show (briefOf). */
  brief: string;
  scene: SceneOutput;
  /** KI-982: the notes the shot was sent back with for this render (the owner's, the Judge's), a new story's. */
  asked?: readonly string[];
}

/** KI-982: what a new story has, by name, and the people it never shows (unseenOf): the director's notes keep to it. */
export interface DirectReviewCast {
  people: string[];
  things: string[];
  places: string[];
  neverShown: string[];
}

/**
 * The lists of a cast plan, with the people the first staging asks for besides (`answers`: they are staged too).
 * Someone never shown is in no other list, though the plan may hold a drawing of them or the first staging may ask for
 * one (by their key, for their subject, or by their name): the stage shows neither.
 */
export function directReviewCast(
  plan: Pick<CastPlan, 'characters' | 'props' | 'sets' | 'unseen'>,
  answers: readonly (ChoreographyOutput | null)[] = [],
): DirectReviewCast {
  const hidden = unseenOf(plan);
  const names = (items: readonly { name: string }[]) => [...new Set(items.map((x) => x.name.trim()).filter(Boolean))];
  const shown = (c: { key: string; subjectKey?: string | null }) =>
    !hidden.characters.has(c.key) && !hidden.subjects.has(c.subjectKey ?? '');
  const neverShown = names(plan.unseen ?? []);
  const plain = (name: string) => name.trim().toLowerCase();
  const never = new Set(neverShown.map(plain));
  const added = answers.flatMap((o) => o?.newCast.characters ?? []).filter((c) => !never.has(plain(c.name)));
  return {
    people: names([...plan.characters, ...added].filter(shown)),
    things: names(plan.props),
    places: names(plan.sets),
    neverShown,
  };
}

/** What the story was sent back for (KI-982), as a line of the request: said of `of`; none where nothing was. */
const askedOf = (of: string, notes: readonly string[]): string[] =>
  notes.length ? [`Sent back with this asked of ${of}: ${notes.join('; ')}`] : [];

/** Those lists as the request's lines (an empty one leaves none). */
function castLines(cast: DirectReviewCast): string[] {
  const line = (label: string, names: readonly string[]) => (names.length ? [`${label}: ${names.join('; ')}`] : []);
  return [
    ...line("The story's people", cast.people),
    ...line("The story's things", cast.things),
    ...line("The story's places", cast.places),
    ...line('Never shown in this video', cast.neverShown),
  ];
}

/**
 * The director's request for one run of neighbouring scenes. `newStory` (KI-982): with what the story has (`cast`),
 * each shot's purpose and mood, what it was sent back for (a note every scene of the run has, once, before them), and
 * the way each person will face (`dangers`: dangersOf; `seen`: seenThere).
 */
export function directReviewPrompt(o: {
  title: string;
  shots: readonly DirectReviewShot[];
  words: readonly StageWord[];
  names: ReadonlyMap<string, string>;
  total: number;
  newStory?: boolean;
  cast?: DirectReviewCast;
  dangers?: ReadonlySet<string>;
  seen?: ReadonlyMap<string, ReadonlyMap<string, SeenThere>>;
}): string {
  const notes = (s: DirectReviewShot) => (o.newStory ? (s.asked ?? []) : []);
  const [first, ...rest] = o.shots;
  const every = first && rest.length ? notes(first).filter((n) => rest.every((s) => notes(s).includes(n))) : [];
  const told = [...(o.newStory && o.cast ? castLines(o.cast) : []), ...askedOf('every scene', every)];
  const out = [`Story: ${o.title}`, `${o.shots.length} scene(s) of the story's ${o.total}, in order.`, ...told, ''];
  for (const item of o.shots) {
    const { shot, brief, scene } = item;
    const said = wordsOf(shot, o.words).map((w) => w.written ?? w.text).join(' ');
    out.push(`## ${shot.key} (${((shot.endMs - shot.startMs) / 1000).toFixed(1)} s)${shot.beatTitle ? ` — ${shot.beatTitle}` : ''}`);
    out.push(`Words: "${said}"`);
    out.push(`Brief: ${brief}`);
    if (o.newStory) out.push(...meantBy(shot), ...askedOf('this scene', notes(item).filter((n) => !every.includes(n))));
    out.push('Staging:');
    const { words, names, newStory = false, dangers } = o;
    const seen = o.seen?.get(shot.key);
    const known = { ...(dangers ? { dangers } : {}), ...(seen ? { seen } : {}) };
    out.push(stagingText(scene, { shot, words, names, newStory, ...known }));
    out.push('');
  }
  return out.join('\n');
}

/** What the storyboard means a shot to do, and its mood, on one line (an empty part is left out, or the whole line). */
function meantBy(shot: ShotInput): string[] {
  const purpose = shot.spec?.purpose?.trim();
  const mood = shot.spec?.mood?.trim();
  const parts = [purpose && `Purpose: ${purpose}`, mood && `Mood: ${mood}`].filter(Boolean);
  return parts.length ? [parts.join(' | ')] : [];
}

/** Runs of at most `size` neighbouring scenes, in order. */
export function reviewRuns<T>(items: readonly T[], size = DIRECT_REVIEW_SHOTS_PER_CALL): T[][] {
  const runs: T[][] = [];
  for (let i = 0; i < items.length; i += size) runs.push(items.slice(i, i + size));
  return runs;
}

/**
 * The scenes to send back: those scored under the bar, the lowest first, at most `share` of the staged scenes (at
 * least one where any is under the bar); returned in story order, each with its notes (a scene with none is asked to be
 * staged more clearly).
 */
export function toRedirect(scores: readonly DirectScore[], order: readonly string[], staged: number, opts: { bar?: number; share?: number } = {}): { shotKey: string; score: number; issues: string[] }[] {
  const bar = opts.bar ?? DIRECT_REVIEW_BAR;
  const share = opts.share ?? DIRECT_REVIEW_MAX_SHARE;
  const at = new Map(order.map((k, i) => [k, i] as const));
  const under = scores.filter((s) => s.score < bar && at.has(s.shotKey));
  const most = under.length ? Math.max(1, Math.floor(staged * share)) : 0;
  const picked = [...under].sort((a, b) => a.score - b.score || at.get(a.shotKey)! - at.get(b.shotKey)!).slice(0, most);
  return picked
    .sort((a, b) => at.get(a.shotKey)! - at.get(b.shotKey)!)
    .map((s) => ({ shotKey: s.shotKey, score: s.score, issues: s.issues.length ? [...s.issues] : [`the director scored the staging ${s.score}/10: stage what the words say more clearly`] }));
}

/**
 * The answers with the director's fixes in: a scene the re-staging answered replaces the first answer's scene for that
 * shot (dropped from it); one it did not answer keeps its first staging. The re-staging's answers are added after the
 * first ones, so their new people, objects and places are asked for as any section's are (planScenes).
 */
export function withRedirected<T extends ChoreographyOutput | null>(answers: readonly T[], redirected: readonly ChoreographyOutput[], asked: ReadonlySet<string>): { answers: (T | ChoreographyOutput)[]; replaced: string[] } {
  const kept = redirected.map((o) => ({ ...o, scenes: o.scenes.filter((s) => asked.has(s.shotKey)) })).filter((o) => o.scenes.length);
  const replaced = new Set(kept.flatMap((o) => o.scenes.map((s) => s.shotKey)));
  if (!replaced.size) return { answers: [...answers], replaced: [] };
  const first = answers.map((o) => (o && o.scenes.some((s) => replaced.has(s.shotKey)) ? ({ ...o, scenes: o.scenes.filter((s) => !replaced.has(s.shotKey)) } as T) : o));
  return { answers: [...first, ...kept], replaced: [...replaced] };
}
