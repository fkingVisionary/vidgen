import type { BeatFunction, CastBasis, ChannelStyleGuideContent, ContinuitySpec, DeliveryEmotion, EmphasisLevel, ScriptBlockClass, ShotSpec, ShotSubjectDetail, VisualTreatment } from '@docengine/core';

/**
 * The pure inputs of the animated render's planning: the storyboard's shots
 * on the narration clock, its continuity subjects, the narration's words
 * with their ids, the channel guide and the cast library index. Everything
 * here is plain data (no rows), so planning is unit-tested without a
 * database.
 */

/** A narration word as the choreographer sees it: "w12" is the 13th word of the narration's scope. */
export interface StageWord {
  id: string;
  text: string;
  /** On the narration (assembly) clock. */
  startMs: number;
  endMs: number;
  /** The word as the script writes it, with its punctuation ("day.", "records?"): what the captions show. Absent: the bare word. */
  written?: string;
}

export interface ShotInput {
  key: string;
  sectionKey: string;
  /** On the narration clock (the storyboard's timing). */
  startMs: number;
  endMs: number;
  treatment: VisualTreatment | null;
  infoClass: ScriptBlockClass | null;
  spec: ShotSpec;
  subjects: { subjectKey: string; detail: ShotSubjectDetail }[];
  /** The functions of the shot's visual beat (for the music cue plan). */
  beatFunctions: BeatFunction[];
  beatTitle: string | null;
  /** The storyboard beat the shot belongs to (where a beat starts: the narrator's reactions); absent: not said. */
  beatKey?: string;
  /** The delivery emotion of the spine block over the shot's midpoint (the narrator's reactions); absent or null: not said. */
  emotion?: DeliveryEmotion | null;
  /** The script's stressed words and phrases of the spine blocks under the shot (the narrator's modes time a pop-up or a hop on them, SW-042); absent: not said. */
  emphasis?: { text: string; level: EmphasisLevel }[];
  /** A sourced image attached to the shot (a document, an archival image), as a public-dir path; null: none. */
  sourcedImage: string | null;
  /** Revision 2: the first shot of its section (a text/motion treatment may be a chapter card only here). */
  opener?: boolean;
  /** Whether the shot may be a text card at all: false where the channel draws no words on the picture (PILOT-FIX-4); absent: true. */
  cards?: boolean;
  /**
   * Whether a map shot may be the schematic map template (place names, a heading and a note on a white grid): false
   * where the channel stages its maps (stagesMaps: the cut-out cartoon without a guide that draws no words, PILOT-FIX-5a),
   * so the shot is a stage scene in a painted map set with its people; absent: true.
   */
  maps?: boolean;
  /**
   * Whether a chart, infographic, diagram or timeline shot may be the chart or timeline template (a heading, labels,
   * figures, dates and a source note on the picture): false where the channel stages them (stagesCharts: the cut-out
   * cartoon without a guide that draws no words, PILOT-FIX-6, KI-646), so the shot is a stage scene in a set of the
   * plan with its people acting out what it says; absent: true.
   */
  charts?: boolean;
}

export interface SubjectInput {
  key: string;
  spec: ContinuitySpec;
}

/**
 * Whose keys a story's are (KEYGUARD-1, KI-895: story-keys.ts). `tag`: 's' and six hex of the story's id. `guarded`: the
 * story files every drawing under a key that ends in its tag and sees only such rows; false: a story made before the
 * tags, whose keys stay plain (rows that carry a tag are other stories' and are left alone).
 */
export interface StoryKeys {
  tag: string;
  guarded: boolean;
}

/**
 * KI-982: joins the version of a new story's saved progress and of its kept staging (never story 1's, a sample's or a
 * render's with the key guard off: theirs are what they were). It stands for every word only a new story's models are
 * told: the choreographer's (prompts.ts), the director's (direct-review.ts) and the art director's (direction.ts).
 * Raise it when one of them changes: the steps saved under the old words are asked again, and so is a kept staging.
 * Once story 2 has rendered, not again before the pilot is finished: its scenes would all be staged and paid for anew.
 */
export const NEW_STORY_SUFFIX = 'new-story-1';

/** The channel's cast library as the choreographer is told it (and as code checks references against). */
export interface CastIndex {
  characters: { key: string; name: string; description: string; basis: CastBasis; nameLabel: boolean; poses: string[] }[];
  props: { key: string; name: string; description: string }[];
  sets: { key: string; name: string; description: string }[];
  /** The approved drawings their owner asked for again (KI-966), by library key; the estimate counts them. Absent: none. */
  asked?: { kind: 'character' | 'pose' | 'prop' | 'set'; key: string }[];
  /**
   * Set where the index is one story's (KI-895): only that story's rows are in it, and everything that makes or looks
   * up a key by this index makes it the story's own. Absent: the whole library, keys as they are.
   */
  keys?: StoryKeys;
}

/**
 * The art director's cast plan for one video (Revision 2): every character
 * one person with a period costume and distinguishing features, which
 * APPROVED library items are reused, which props and sets are new. The
 * choreographer stages with this cast only.
 */
export interface CastPlanCharacter {
  key: string;
  name: string;
  subjectKey: string | null;
  /**
   * The other storyboard subjects this one person plays (KI-793, the art director's call as code checked it): the masked
   * man as the robbers, a clerk as the couriers; never another party (twoParties, KI-839). A character is staged only in
   * the shots of the subjects it plays. Absent on a plan made before it (then the character's own subject alone counts).
   */
  alsoPlays?: string[];
  basis: CastBasis;
  /** An APPROVED library character (nothing to paint). */
  reuse: boolean;
  description: string;
  costume: string;
  features: string;
  role: string;
  genericFigure: string | null;
  /** The group request it was split from ("the-florists" → three florists), if any. */
  group: string | null;
}

/**
 * A real person the video never shows (KI-728, SW-058): a private person of recent times the story identifies (by
 * name, or as the one who did something: "the pilot"), whose face was never published, so any face drawn for them
 * would be taken for theirs. No character plays them; their shots show what they did and the people around them.
 */
export interface UnseenPerson {
  /** The storyboard subject. */
  subjectKey: string;
  name: string;
  /** The art director's reason, as given. */
  why: string;
  /**
   * The cast keys kept off screen for them: those the art director gave them anyway (refused) and the library's drawings
   * of them (by the key their name gives, or by their name). A scene that stages one drops it.
   */
  characters: string[];
}

export interface CastPlan {
  source: 'ai' | 'derived';
  period: string;
  characters: CastPlanCharacter[];
  /** The people the video never shows (KI-728, SW-058); absent or empty: everyone may be shown as before. */
  unseen?: UnseenPerson[];
  /**
   * sizeVsPerson: the object's height as a share of a standing person's (a pipe 0.12, a jug 0.2, a chest 0.35). large: a
   * vehicle or another large object (PILOT-FIX-5a, the cut-out cartoon without a guide): its size is its kind's (a car
   * 0.8, a bus 1.6), under its own cap, and it stands on the floor behind the people; absent: a hand-held object.
   */
  props: { key: string; name: string; description: string; reuse: boolean; sizeVsPerson: number; large?: boolean }[];
  /**
   * Each set with the shots staged in it. without (KI-803, set-vehicles.ts): the kinds of vehicle its picture is made
   * without though the place has them, because the story casts its own; own: the story's props that are those
   * vehicles (by key): there they are the place's own, and the choreographer is told to stage them. after (KI-836,
   * state.ts): the set is the place of set `of` as the story left it, painted from that set's picture with `change`.
   * view (KI-978): the place is asked for as one wide view. The check of a new story's plan sets it (KI-981,
   * checkCastPlan): for a map, a place whose words have a vehicle in it, and one where a shot shows one. Absent: any
   * other place, and every place of a story from before the tags. A plan held to the story's cast keeps it (keep.ts).
   */
  sets: { key: string; name: string; description: string; reuse: boolean; shots: string[]; without?: string[]; own?: string[]; after?: { of: string; change: string }; view?: 'WIDE' }[];
  notes: string[];
  /** What the plan has to tell whoever watches the render (KI-978), on one line of its progress. Absent: nothing. */
  tell?: string[];
}

export interface PlanContext {
  shots: readonly ShotInput[];
  subjects: readonly SubjectInput[];
  /** Every narration word of the storyboard's assembly, in order. */
  words: readonly StageWord[];
  guide: ChannelStyleGuideContent;
  cast: CastIndex;
  /** The art director's plan (Revision 2); absent: the simple staging derives the cast. */
  plan?: CastPlan | null;
  /**
   * The render's extra people (PILOT-FIX-6, KI-649): how many it may add and the ones an earlier staging of the same
   * render added (another section's call, a re-staging), known by their keys and never counted again. Absent: the
   * limit is read from these shots and nobody was added before.
   */
  extras?: ExtraPeople;
}

/**
 * The people the choreographer may add to the art director's plan where every shot shows people (SW-031): a person a
 * shot needs and the plan lacks (a teller, an onlooker, a clerk), one generic person each, drawn as the cast library
 * draws any character.
 */
export interface ExtraPeople {
  /** The most one render may add (extraPeopleOf its choreographed shots). */
  limit: number;
  /** The people added so far in the render, in the order they were added. */
  added: readonly CastPlanCharacter[];
}

/** A library item a scene needs (generated by the cast library when missing). */
export type CastNeed =
  | { kind: 'character'; key: string; spec: { key: string; name: string; description: string; role: string; basis: CastBasis; genericFigure?: string; costume: string; features: string } }
  | { kind: 'pose'; key: string; character: string; pose: string; description: string | null }
  | { kind: 'prop'; key: string; spec: { key: string; name: string; description: string } }
  | { kind: 'set'; key: string; spec: { key: string; name: string; description: string; after?: { of: string; change: string }; view?: 'WIDE' } };

/** Public-directory paths of library sprites: the plan names them, the job downloads them there. */
export const spritePath = {
  base: (character: string) => `cast/characters/${character}/base.png`,
  pose: (character: string, pose: string) => (pose === 'neutral' ? spritePath.base(character) : `cast/characters/${character}/${pose}.png`),
  prop: (key: string) => `cast/props/${key}.png`,
  set: (key: string) => `cast/sets/${key}.png`,
};

/** The need behind a sprite path (the inverse of spritePath), or null for a path that is not a library sprite. */
export function needOfPath(path: string): { kind: 'character' | 'pose' | 'prop' | 'set'; key: string } | null {
  const c = /^cast\/characters\/([a-z0-9-]+)\/([a-z0-9-]+)\.png$/.exec(path);
  if (c) return c[2] === 'base' ? { kind: 'character', key: c[1]! } : { kind: 'pose', key: `${c[1]}/${c[2]}` };
  const p = /^cast\/props\/([a-z0-9-]+)\.png$/.exec(path);
  if (p) return { kind: 'prop', key: p[1]! };
  const s = /^cast\/sets\/([a-z0-9-]+)\.png$/.exec(path);
  if (s) return { kind: 'set', key: s[1]! };
  return null;
}
