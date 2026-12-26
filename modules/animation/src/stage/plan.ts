import { DEFAULT_PROP_SIZE, FIXTURE, notAThing, plannedThing, thingsNamed } from './direction.ts';
import { createHash } from 'node:crypto';
import {
  CAST_POSE_DESCRIPTIONS,
  CastCharacterSpec,
  CastKey,
  CastPropSpec,
  CastSetSpec,
  ONE_PERSON,
  PoseKey,
  RENDER_LIMITS,
  RenderChartParams,
  RenderDocumentParams,
  RenderMapParams,
  RenderMotionParams,
  RenderStageParams,
  RenderTimelineParams,
  stageIssues,
  type AnimationSceneSource,
  type CastBasis,
  type ChannelStyleGuideContent,
  honestyLabelsOf,
  type ContinuitySpec,
  type RenderTemplate,
  type StageActor,
  type StageCameraKey,
  type StagePop,
  type StageProp,
  type StageShape,
  type VisualTreatment,
} from '@docengine/core';
import { isFictional, isReal } from '@docengine/storyboard';
import { nameWordsIn, withoutLighting } from '../cast/prompts.ts';
import { DEFAULT_VISUAL_POLICY, PRESENTER_NEVER_PAINTED, anchorIsStyleOnly, cartoonWithoutGuide, dramaticLight, guideInEveryScene, isPresenter, onScreenTextOf, stagingRules, visualPolicy, type VisualPolicy } from '../visual-policy.ts';
import { FLOOR_Y, INSERT_CARD, applyStagingRules, deviceOf, devicePops, drawnAs, droppingProp, flies, insertProp, isGroup, isGroupEntry, isInsertCard, landingProp, overHead, panAcross, pictured, picturesIn, shotLight, shotNamedLight, shotTint, splitGroup, type RuledActor } from './rules.ts';
import { DANGER_WORDS, HANDLER_WORDS, keptFromDanger, namedIn, type SceneDanger } from './danger.ts';
import type { SceneLight } from './light.ts';
import { KIND_LEFT_OUT_NOTE, KIND_STAND_IN_NOTE, drawingThing, seenOf, standInFor, storyThings, wrongThing } from './kinds.ts';
import { FLOOR_LABEL_MAX } from './place.ts';
import { personOf } from './places.ts';
import { MAX_LARGE_PROP_HEIGHT, onTheFloor, realSizeOf } from './scale.ts';
import { plainWords, type WordsOf } from './plain-words.ts';
import type { ChoreographyOutput, NewCharacterOutput, SceneOutput } from './schemas.ts';
import { needOfPath, spritePath, type CastIndex, type CastNeed, type CastPlan, type CastPlanCharacter, type PlanContext, type ShotInput, type StageWord, type StoryKeys, type SubjectInput } from './types.ts';
import { REDIRECTED_NOTE, bareKey, isNewStory, numberedKey, ownAnswer, ownKey, ownNeed, ownNewCast, ownPerson, ownScene, ownSprites } from './story-keys.ts';

/**
 * Scene planning (pure): every storyboard shot becomes one scene of the
 * render. Cartoon treatments are stage scenes, from the choreographer's
 * output when it is valid and keeps every rule, else from a deterministic
 * simple staging; maps, charts, timelines and text map to their templates
 * in the cartoon style; documents and archival treatments are a stage scene
 * with a cartoon document prop labelled "Illustration" unless a sourced
 * image is attached. Rules code enforces whatever the model wrote:
 *
 * - known or requested cast only (requests are checked: a real person only
 *   as a REAL_LABELLED generic figure that does not name them; nothing that
 *   would put text into a sprite);
 * - a real person appears only as a generic figure labelled by name;
 * - fiction never interacts with real people (kept apart, never acting out
 *   words while a real person is on stage);
 * - an ABSENCE shot has no actors (but the guide, on a channel with a
 *   character in every scene);
 * - the channel's presenter is never painted from a prompt nor cast in a
 *   story scene (it is drawn from its own master): not by its key, its name
 *   or an alias, not as a storyboard subject, not as a pose;
 * - every time is a word id, resolved here to ms from the scene's start.
 *
 * What the channel's visual policy decides (the guide version's profile;
 * History & Economics when none is given): whether the guide stands in
 * where nobody is on stage, and whether time of day is a tint over the
 * stage (flat even light) or drawn into the set (dramatic light). On the
 * cut-out cartoon without a guide (the flat look, presenter only) the shot's
 * own people carry the liveliness: a shot the choreographer did not stage
 * gives each person the pose its action asks for (painted by the pose
 * painter), and a shot about one object and nobody is an insert card (the
 * object large on a sunburst, named by a pop).
 */

/** How a treatment is rendered. */
export type SceneRoute = 'stage' | 'document' | 'map' | 'chart' | 'timeline' | 'motion';

const STAGE_TREATMENTS = new Set<VisualTreatment>(['CINEMATIC_RECONSTRUCTION', 'GENERATED_STILL', 'ENVIRONMENT', 'CHARACTER_VISUAL', 'PRODUCT_OBJECT', 'PORTRAIT', 'ABSTRACT_METAPHOR']);
const DOCUMENT_TREATMENTS = new Set<VisualTreatment>(['DOCUMENT_ANIMATION', 'ARCHIVAL_IMAGE', 'ARCHIVAL_VIDEO', 'NEWS_FOOTAGE', 'SCREEN_CAPTURE']);
/** The treatments drawn by the chart and timeline templates (staged instead where the channel stages them, PILOT-FIX-6). */
const CHART_TREATMENTS = new Set<VisualTreatment>(['DATA_VISUALIZATION', 'INFOGRAPHIC', 'DIAGRAM', 'TIMELINE']);

/**
 * How a treatment is rendered. Revision 2: a text card (motion) only for a
 * chapter opener — a TRANSITION, or a text/motion-graphic treatment that
 * opens its section; anywhere else that shot is staged visually (a set,
 * a camera move, props and pops such as "THE LEGEND SAYS…"). A map is the
 * map template, except where the channel stages its maps (`maps` false,
 * PILOT-FIX-5a): there it is a stage scene in a painted map set. A chart, an
 * infographic or a diagram is the chart template and a timeline the timeline
 * template, except where the channel stages them (`charts` false,
 * PILOT-FIX-6, KI-646): there each is a stage scene like any other.
 */
export function routeOf(treatment: VisualTreatment | null, opener = false, cards = true, maps = true, charts = true): SceneRoute {
  if (treatment === null || STAGE_TREATMENTS.has(treatment)) return 'stage';
  if (DOCUMENT_TREATMENTS.has(treatment)) return 'document';
  if (treatment === 'MAP_ANIMATION') return maps ? 'map' : 'stage';
  if (CHART_TREATMENTS.has(treatment) && !charts) return 'stage';
  if (treatment === 'TIMELINE') return 'timeline';
  if (treatment === 'DATA_VISUALIZATION' || treatment === 'INFOGRAPHIC' || treatment === 'DIAGRAM') return 'chart';
  // A channel that draws no words on the picture gets no text card at all (PILOT-FIX-4): story 1's second render
  // showed "RECORD SCRATCH" and "LET'S REWIND" on black, a transition's beat title read as a chapter card.
  if (!cards) return 'stage';
  if (treatment === 'TRANSITION') return 'motion';
  return opener ? 'motion' : 'stage';
}

export const routeOfShot = (s: Pick<ShotInput, 'treatment' | 'opener' | 'cards' | 'maps' | 'charts'>) => routeOf(s.treatment, s.opener ?? false, s.cards ?? true, s.maps ?? true, s.charts ?? true);

/** A map shot staged as a scene in its painted map set (the channel stages its maps: stagesMaps, PILOT-FIX-5a). */
export const stagedMap = (s: Pick<ShotInput, 'treatment' | 'maps'>): boolean => s.treatment === 'MAP_ANIMATION' && s.maps === false;

/**
 * A chart, infographic, diagram or timeline shot staged as a scene like any other: in a set of the plan, its people
 * acting out what it says, with no chart and no words (the channel stages them: stagesCharts, PILOT-FIX-6, KI-646).
 */
export const stagedChart = (s: Pick<ShotInput, 'treatment' | 'charts'>): boolean => s.charts === false && isChartTreatment(s.treatment);

/** A treatment the chart and timeline templates draw: a chart, an infographic, a diagram or a timeline. */
export const isChartTreatment = (t: VisualTreatment | null): boolean => t !== null && CHART_TREATMENTS.has(t);

/** How the briefs mark a staged chart shot: a timeline as a TIMELINE, a chart, an infographic or a diagram as a CHART. */
export const chartMarkOf = (s: Pick<ShotInput, 'treatment'>): 'TIMELINE' | 'CHART' => (s.treatment === 'TIMELINE' ? 'TIMELINE' : 'CHART');

/**
 * Added to the render's checkpoint version where the channel stages its charts and timelines (PILOT-FIX-6): those
 * shots are choreographed, cast and judged as scenes, so saved answers from before are not reused. Every other
 * channel's version is as it was.
 */
export const STAGED_CHARTS_SUFFIX = 'charts-1';

/**
 * What a staged chart or timeline shows, as its brief says it (the narration says it, nothing is written): each item's
 * label with its figure, a timeline's by its date in the order given; at most eight.
 */
export const chartItemsOf = (shot: Pick<ShotInput, 'spec' | 'treatment'>): string[] =>
  (shot.spec.dataSpec?.items ?? []).slice(0, 8).map((i) => (shot.treatment === 'TIMELINE' && i.date ? `${i.date}: ${i.label}` : [i.label, i.figure, i.date].filter(Boolean).join(', ')));

/**
 * A set that shows a chart rather than a place (PILOT-FIX-6): its key or name says chart, graph, graphic, diagram,
 * infographic, timeline or dashboard. A staged chart is played in a place of the story, never in such a set (it would
 * be painted with bars, axes and lettering), and a chart waiting for a place is never put in one (checkCastPlan).
 */
export const CHART_SET = /\b(charts?|graphs?|graphics?|diagrams?|infographics?|timelines?|dashboards?)\b/i;
export const isChartSet = (x: { key: string; name: string }): boolean => CHART_SET.test(`${x.key.replace(/-/g, ' ')} ${x.name}`);

/**
 * Added to the render's checkpoint version where the channel stages its maps: those shots are choreographed, cast and
 * judged as scenes, so saved answers from before are not reused. Every other channel's version is as it was. 2: the
 * map set is painted as the land seen from high above, and a staged map whose map set cannot be shown is drawn as the
 * plain map (the never-blank step's saved "maps" decision).
 */
export const STAGED_MAPS_SUFFIX = 'maps-2';

/** The places a map shot names, in its order (its data's places, at most eight). */
export const placesOf = (shot: Pick<ShotInput, 'spec'>): string[] => [...new Set((shot.spec.dataSpec?.items ?? []).map((i) => i.place?.trim()).filter((p): p is string => !!p))].slice(0, 8);

/**
 * Whether a set is a map: its key, name or description says so (a map set's name says "Map of …"), or it is painted
 * from MAP_SET_DESCRIPTION, which never says "map" (a map set whose own words asked for a map, once repainted).
 */
export const isMapSet = (x: { key: string; name: string; description: string }): boolean => x.description === MAP_SET_DESCRIPTION || /\bmaps?\b/i.test(`${x.key.replace(/-/g, ' ')} ${x.name} ${x.description}`);

/**
 * Whether a set's picture is a map (KI-840): painted from MAP_SET_DESCRIPTION, or named one (its key or its name begins
 * with "map": a map set's name says "Map of …"). Not a set that only has a map in it (a room with a map on its wall,
 * which isMapSet also takes). Its people are drawn on it as small figures (set-scale.ts withMaps).
 */
export const isMapPicture = (x: { key: string; name: string; description: string }): boolean => x.description === MAP_SET_DESCRIPTION || /^maps?\b/i.test(x.key.replace(/-/g, ' ')) || /^\s*maps?\b/i.test(x.name);

/**
 * What a map set is painted from (PILOT-FIX-5a): the area seen from high above as a flat-colour picture-book
 * landscape, the land the people point at. Its words name no place and never say "map", "label", a pin or a route: an
 * image model letters the names it is given and draws a map's lettering when asked for a map, and a set with letters
 * in it fails the asset QA. The image model runs at guidance 1, where a negative prompt does nothing (KI-51), so these
 * words are all it is told besides the set prompt's own "no text" (EMPTY_OF_PEOPLE_AND_WORDS).
 */
export const MAP_SET_DESCRIPTION =
  'a wide stretch of country seen from high above, looking straight down, painted as a flat-colour picture-book landscape: patchwork green fields, soft rounded hills, a blue river winding across it to a strip of coastline, pale winding roads, and tiny houses, trees and a church tower dotted along them';

/**
 * Words in a map set's description that invite lettering (a map, a label, a name, a pin, a route): a new map set
 * whose description has one is painted from MAP_SET_DESCRIPTION instead (checkCastPlan).
 */
export const LETTERING_WORDS =
  /\b(?:maps?|atlas(?:es)?|unlabell?ed|labell?(?:ed|s)?|names?|named|signs?|signposts?|pins?|markers?|arrows?|routes?|compass(?:es)?|legends?|charts?|grids?|scale bars?|texts?|letters?|lettering|words?|writing|written|numbers?)\b/i;

/**
 * The painted map set of a staged map shot (PILOT-FIX-5a): painted from MAP_SET_DESCRIPTION, named for the area it
 * shows, keyed by its places so the shots of one map share it. The places are told by the narration and shown by the
 * people pointing them out.
 */
export function mapSetOf(shot: Pick<ShotInput, 'spec'>): Extract<CastNeed, { kind: 'set' }> {
  const places = placesOf(shot);
  const around = places.length > 1 ? `${places.slice(0, -1).join(', ')} and ${places.at(-1)}` : places[0];
  const told = stripText(withoutLighting(shot.spec.environment.description || shot.spec.description || '')).split(/[.;]/)[0]!.trim();
  const area = (around ? `the area around ${stripText(around)}` : told.replace(/^(?:an? |the )?(?:flat |schematic |simple )*(?:cartoon )?maps? (?:of |showing )?/i, '').slice(0, 100)) || 'the area of the story';
  const key = castKeyOf(`map ${places.length ? places.join(' ') : area.split(' ').slice(0, 6).join(' ')}`, 'set');
  return { kind: 'set', key, spec: { key, name: `Map of ${area}`.slice(0, 120), description: MAP_SET_DESCRIPTION } };
}

/** Shots the choreographer stages (cartoon scenes and documents without a sourced image). */
export const choreographed = (s: ShotInput) => {
  const r = routeOfShot(s);
  return r === 'stage' || (r === 'document' && !s.sourcedImage);
};

export const ILLUSTRATION_LABEL = 'Illustration';
export const DOCUMENT_PROP = { key: 'illustrated-document', name: 'Illustrated document', description: 'an aged blank sheet of paper with curled corners and a red wax seal, completely blank, no writing, no letters, no marks' };
const DEFAULT_SET_COLOUR = '#f2d9a6';
const POP_COLOUR = '#ffd447';
/**
 * Words in a cast description that would put text into a sprite. PILOT-FIX-4: story 1's second render lost 35
 * characters to the cast QA's "has text in it" for things this missed: a name card reading 'The review', a tray card
 * reading Air Force, newspapers with headlines, a radio marked SR, a clock face's numerals, a time card showing 04:43.
 */
const TEXT_WORDS =
  /\b(text|texts|writing|written|words?|letters?|lettering|inscri\w*|label(?:led|ed|s)?|captions?|signs? (?:saying|reading)|reads?|reading|says|saying|titled|headlines?|logos?|numbers?|numerals?|digits?|name ?(?:cards?|tags?|plates?)|(?:press|id|identity|place|tray|time|score) ?cards?|badges?|newspapers?|papers? (?:reading|saying|with)|clock ?faces?|placards?|banners?|posters?|stickers?|marked|stamped|printed|emblazoned)\b|["“”]|(?:^|\s)'[^']+'|\b\d{1,2}:\d{2}\b/i;

/**
 * A cast description without its clauses that would put text into the sprite (PILOT-FIX-4): the clause goes, the
 * person stays. A character refused for "a name card reading 'The review'" left every shot it was in empty.
 */
export function withoutTextClauses(text: string): string {
  return text
    .split(';')
    .map((part) =>
      part
        .split(',')
        .filter((x) => !TEXT_WORDS.test(x))
        .join(',')
        .trim(),
    )
    .filter(Boolean)
    .join('; ');
}

/**
 * A new character's words without their text clauses (PILOT-FIX-4); what was taken out, for the notes. A field that
 * is nothing but text ("a painter of signs with lettering") stays as it is, so the character is refused as before.
 */
export function plainCharacter<T extends { description: string; costume: string; features: string; genericFigure?: string | null }>(c: T): { character: T; stripped: boolean } {
  const plain = (s: string) => withoutTextClauses(s) || s.trim();
  const character = { ...c, description: plain(c.description), costume: plain(c.costume), features: plain(c.features), ...(c.genericFigure ? { genericFigure: plain(c.genericFigure) } : {}) };
  const stripped = character.description !== c.description.trim() || character.costume !== c.costume.trim() || character.features !== c.features.trim() || (character.genericFigure ?? null) !== (c.genericFigure?.trim() ?? null);
  return { character, stripped };
}

/** How a note says what plainWords took out of an item's words; the render's report counts the notes that say it. */
export const PLAIN_NOTE = 'taken out of its words: nothing written is drawn';
export const plainNote = (what: string, cut: readonly string[]): string =>
  `${what}: ${[...new Set(cut)].map((x) => `"${x}"`).join(', ')} ${PLAIN_NOTE}`;

/** A person's clothes where their words leave none: everyday clothes of the period, or of their own time and place. */
const plainClothes = (era: string | undefined, period: boolean): string =>
  period
    ? `plain everyday clothes of ${era?.trim() || 'the period'}, a hat or cap, sturdy shoes`
    : `plain everyday clothes of ${era?.trim() || 'their time and place'}, right for their station, everyday shoes`;

type PersonWords = { description: string; costume: string; features: string; genericFigure?: string | null };
/**
 * KI-978 (COSTUME-4, SW-200): a new person's words where the channel has staging rules, with only the writing taken out
 * of them (plainWords), and what was taken out. A uniform loses its lettering and keeps its cap and its plain badge;
 * the whole clause went before, with whatever stood in it. A field with nothing left gets plain words of its own: the
 * person is drawn, never refused for what was written on them. Their clothes are read as a thing's words, the rest as a
 * person's: "writing in a notebook" is what they do.
 */
export function plainPerson<T extends PersonWords>(c: T, period = false): { character: T; cut: string[] } {
  const cut: string[] = [];
  const plain = (said: string, otherwise: string, of: WordsOf = 'person') => {
    const x = plainWords(said, of);
    cut.push(...x.cut);
    return x.text || otherwise;
  };
  const character = {
    ...c,
    description: plain(c.description, 'an ordinary person'),
    costume: plain(c.costume, plainClothes(undefined, period), 'thing'),
    features: plain(c.features, 'an ordinary face and build'),
    ...(c.genericFigure ? { genericFigure: plain(c.genericFigure, 'a generic figure in plain everyday clothes') } : {}),
  };
  return { character, cut };
}

/**
 * KI-978 (SURFACE-1): a new thing's words with only the writing taken out of them; one with nothing left is drawn as
 * what it is called, blank. Story 1's fourth render refused both its helicopters, whose words said "no lettering".
 * The painter is told these words alone, never the name: a newspaper that lost its own clause with its headline would
 * be painted as "folded in half", so what it is called stands in front of the rest.
 */
export function plainThing(name: string, description: string): { description: string; cut: string[] } {
  const { text, cut, headless } = plainWords(description);
  if (text && !headless) return { description: text, cut };
  // A word in capitals in its name is what would be written on it ("WANTED poster").
  const called = plainWords(name).text.replace(/\b[A-Z]{4,}\b\s*/g, '').trim();
  const blank = `a plain blank ${called || name}`;
  return { description: (text ? `${blank}, ${text}` : blank).slice(0, 800), cut };
}

export interface PlannedScene {
  id: string;
  shotKey: string | null;
  /** On the narration clock (the title card: on its own, before it). */
  startMs: number;
  endMs: number;
  template: RenderTemplate;
  params: unknown;
  source: AnimationSceneSource;
  notes: string[];
  /** Library items its sprites need. */
  needs: CastNeed[];
  /** A stage scene from the choreography keeps its simple staging, used when its own sprites cannot all be had. */
  fallback: { params: RenderStageParams; needs: CastNeed[] } | null;
  fallbackReasons: string[];
  /**
   * PILOT-FIX-6 (KI-649), a channel with staging rules only: the actors of the shot's answer that were dropped because
   * their character is neither in the library nor a checked request (story 1's third render dropped its judges, its
   * clerk and its prosecutor, written under keys nobody had, from all eight courtroom shots). The shot lost those
   * people: the cast check sends it back to the choreographer with the keys it may use. Absent: none was dropped, or
   * the channel has no staging rules (its plans are as they were).
   */
  unknownCast?: UnknownActor[];
  /**
   * The light its shot names, where the channel keeps a place's light through a visit (the cut-out cartoon without a
   * guide, KI-765: light.ts); absent: its tint is its shot's own, as it always was.
   */
  light?: SceneLight;
  /** 'dip': a move in time within one place starts here (light.ts), and the cut into it dips through black. */
  transitionIn?: 'dip';
  /**
   * THREAT-1 (KI-835), a channel with staging rules: the dangers on stage (their prop keys) and the actors not handling
   * them, kept back and wary (danger.ts). The build turns those people to face them, and the render's 'danger' check
   * measures them again as built. Absent: no danger on stage.
   */
  danger?: SceneDanger;
  /**
   * DANGER-2 (KI-850): the characters (by key) on stage who handle dangers in this shot by the subject they play (the
   * storyboard's "the bomb technicians", whatever drawing plays them; HANDLER_WORDS on the subject's name), whether or not
   * the plan staged a danger here: the build never keeps them back from, or makes them wary of, a danger the place
   * carries into the shot. Absent: none.
   */
  handlers?: string[];
  /**
   * DANGER-4 (KI-863): the characters (by key) on stage whom the shot needs, by the subject they play: its narration
   * names them (danger.ts nameWords: "the crews" for "the police helicopter crews at Myttinge"), they speak in it, or they
   * are the channel's guide. In a scene with a danger lying in its place, the build leaves out everyone else not handling
   * it (clearedOut). Absent: not said (a fallback staging, a channel without staging rules), and no one is left out.
   */
  named?: string[];
}

/**
 * An actor of an answer dropped for its character: one no one has (KI-649), or one of the cast that plays none of its
 * shot's people (KI-793). Its id in the answer, the key it was given and, for the latter, the subjects that character
 * plays.
 */
export interface UnknownActor {
  actor: string;
  character: string;
  /** KI-793: the cast's character plays these subjects, none of them a person of the shot. */
  plays?: string[];
}

// ── Small helpers ────────────────────────────────────────────────────────────

/** The guide a plan reads its visual policy from (only its profile is read). */
export type PlanGuide = Pick<ChannelStyleGuideContent, 'profile'>;

/** The channel's visual policy for planning: the guide version's profile, else History & Economics'. */
export const planPolicy = (ctx: { guide?: PlanGuide | null }): VisualPolicy => (ctx.guide?.profile ? visualPolicy(ctx.guide.profile) : DEFAULT_VISUAL_POLICY);

const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const hex = (v: string | null | undefined, fallback: string) => (v && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);

/** A cast key from free text ("Pieter Graanhout" → "pieter-graanhout"), with a short hash when it had to be cut. */
export function castKeyOf(text: string, prefix = ''): string {
  const words = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  let key = [prefix, ...words].filter(Boolean).join('-');
  if (key.length > 50) key = `${key.slice(0, 44).replace(/-+$/, '')}-${createHash('sha256').update(text).digest('hex').slice(0, 5)}`;
  return CastKey.safeParse(key).success ? key : `item-${createHash('sha256').update(text).digest('hex').slice(0, 8)}`;
}

/** The words heard over a shot: those whose middle lies inside it. */
export function wordsOver(words: readonly StageWord[], shot: Pick<ShotInput, 'startMs' | 'endMs'>): StageWord[] {
  return words.filter((w) => {
    const mid = (w.startMs + w.endMs) / 2;
    return mid >= shot.startMs && mid < shot.endMs;
  });
}

/** Word id → its times from the scene's start (clamped into the scene). */
class WordClock {
  private readonly byId: Map<string, StageWord>;
  constructor(
    words: readonly StageWord[],
    private readonly shot: Pick<ShotInput, 'startMs' | 'endMs'>,
  ) {
    this.byId = new Map(words.map((w) => [w.id, w]));
  }
  get sceneMs() {
    return this.shot.endMs - this.shot.startMs;
  }
  private rel(ms: number) {
    return Math.round(clamp(ms - this.shot.startMs, 0, this.sceneMs));
  }
  start(id: string | null | undefined): number | null {
    const w = id ? this.byId.get(id) : undefined;
    return w ? this.rel(w.startMs) : null;
  }
  end(id: string | null | undefined): number | null {
    const w = id ? this.byId.get(id) : undefined;
    return w ? this.rel(w.endMs) : null;
  }
}

/** Times strictly ascending: a repeated time keeps the later entry. */
function strictlyAscending<T extends { atMs: number }>(items: T[]): T[] {
  const sorted = [...items].sort((a, b) => a.atMs - b.atMs);
  const out: T[] = [];
  for (const it of sorted) {
    if (out.length && out[out.length - 1]!.atMs === it.atMs) out[out.length - 1] = it;
    else out.push(it);
  }
  return out;
}

/** Talk ranges sorted, merged where they touch, empty ones dropped. */
function mergeRanges(ranges: [number, number][]): [number, number][] {
  const sorted = ranges.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

const cameraRoom = (zoom: number) => Math.max(0, 0.5 - 0.5 / zoom - 0.001);

/** A camera key kept inside the set at its zoom. */
function cameraKey(atMs: number, zoom: number, x: number, y: number, ease: StageCameraKey['ease']): StageCameraKey {
  const z = round3(clamp(zoom, 1, 1.6));
  const room = cameraRoom(z);
  return { atMs, zoom: z, x: round3(clamp(x, -room, room)), y: round3(clamp(y, -room, room)), ease };
}

/** A slow push-in over the whole scene: the simple staging's camera. */
const cameraPush = (sceneMs: number): StageCameraKey[] => [cameraKey(0, 1, 0, 0, 'snap'), cameraKey(sceneMs, 1.08, 0, 0, 'smooth')];

/**
 * The scene label a shot's overlays ask for (a fiction or reconstruction label), or "Illustration" for an unsourced
 * document. Where the channel's honesty labels are spoken (visual.honestyLabels, SW-039) no fiction or reconstruction
 * label is drawn on a stage scene: the narration over the shot says it, and the storyboard's rules check those words by
 * code before anything is rendered (LABELLED_LEGEND, UNCERTAINTY_MARKED, FICTION_LABEL_MISSING). An unsourced document
 * keeps its plain "Illustration" label, so a drawn page never passes for a real record. A channel that tags (the
 * default) is as it was.
 */
function sceneLabel(shot: ShotInput, document: boolean, spoken = false): string | undefined {
  const overlay = shot.spec.overlays.find((o) => o.kind === 'FICTION_LABEL' || o.kind === 'RECONSTRUCTION_LABEL');
  const text = spoken ? undefined : overlay?.text.trim();
  if (document) return text ? `${ILLUSTRATION_LABEL} · ${text}`.slice(0, 120) : ILLUSTRATION_LABEL;
  return text ? text.slice(0, 120) : undefined;
}

// ── People: who is real, who is fiction ─────────────────────────────────────

type Standing = 'real-person' | 'real-other' | 'fiction' | 'other';

function standingOf(subject: ContinuitySpec | undefined, basis: CastBasis): Standing {
  if (basis === 'REAL_LABELLED' || subject?.castKind === 'REAL_PERSON') return 'real-person';
  if (subject && isReal(subject)) return 'real-other';
  if (basis === 'FICTION' || (subject && isFictional(subject))) return 'fiction';
  return 'other';
}

/** The basis a storyboard subject's cast character gets. */
export function basisOfSubject(spec: ContinuitySpec): CastBasis {
  if (spec.castKind === 'REAL_PERSON') return 'REAL_LABELLED';
  if (isFictional(spec)) return 'FICTION';
  if (spec.anonymous || spec.castKind === 'REAL_GROUP' || spec.castKind === 'REAL_ROLE') return 'GENERIC';
  return 'RECONSTRUCTION';
}

/**
 * A generic figure for a real person, built from the subject's period look, never naming them. `period` false (a
 * channel whose figures wear their own time and place, visual.periodCostume false: Say What? since ERA-1): the same
 * without the word "period", which reads as old for a modern story.
 */
export function genericFigureOf(spec: ContinuitySpec, period = true): string {
  const parts = [spec.approximateAge, spec.clothing, spec.era ? `of ${spec.era}` : null].filter((x): x is string => !!x?.trim());
  const kind = period ? 'a period-generic figure' : 'a generic figure';
  let figure = parts.length ? `${kind}, ${parts.join(', ')}` : period ? 'a period-generic figure in plain period clothes' : 'a generic figure in plain everyday clothes of their time and place';
  const named = nameWordsIn(spec.name, figure);
  for (const w of named) figure = figure.replace(new RegExp(`\\b${w}\\b`, 'gi'), '');
  return figure.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();
}

const stripText = (v: string) => v.replace(new RegExp(TEXT_WORDS.source, 'gi'), '').replace(/\s+/g, ' ').trim();

/**
 * The period costume a subject wears (its continuity spec's clothing, else period clothes of its era): never empty.
 * `period` false (visual.periodCostume false): the fallback is everyday clothes of its time and place, no hat assumed.
 */
export function costumeOf(spec: ContinuitySpec, period = true, plain: (said: string) => string = stripText): string {
  const c = plain([spec.clothing, ...spec.visualIdentity.palette.map((p) => `${p} accents`)].filter((x): x is string => !!x?.trim()).join(', '));
  return (c || plainClothes(spec.era ?? undefined, period)).slice(0, 400);
}

/** What tells a subject apart (its physical description, silhouette, props), else a stable variation from its key. */
export function featuresOf(spec: ContinuitySpec, key: string, plain: (said: string) => string = stripText): string {
  const f = plain([spec.physicalDescription, spec.approximateAge, spec.visualIdentity.silhouette, ...spec.visualIdentity.props.map((p) => `carries ${p}`)].filter((x): x is string => !!x?.trim()).join('; '));
  if (f) return f.slice(0, 300);
  const marks = ['a long nose and a pointed beard', 'round spectacles and a bald crown', 'a bushy moustache and red cheeks', 'a tall thin build and a long face', 'a short round build and a big grin'];
  return marks[createHash('sha256').update(key).digest()[0]! % marks.length]!;
}

/**
 * Whether a group's members are split coherently (LABEL-1): where the anchors are style only (Say What?) each member
 * stays inside the group's description, is said to be a man or a woman, and differs in face, build, age, hair and
 * shade, never clothes (splitGroup). Every other channel's members are split as they were (its golden files).
 */
export const coherentGroups = (v: Partial<Pick<VisualPolicy, 'lighting' | 'shading' | 'presence' | 'periodCostume'>>): boolean =>
  v.lighting !== undefined && v.shading !== undefined && anchorIsStyleOnly({ lighting: v.lighting, shading: v.shading, ...(v.presence !== undefined ? { presence: v.presence } : {}), ...(v.periodCostume !== undefined ? { periodCostume: v.periodCostume } : {}) });

/** Whether a storyboard subject is the channel's presenter (by its name): it is never cast in a story scene. */
export const presenterSubject = (v: Pick<VisualPolicy, 'presenter'>, subject: SubjectInput | undefined): boolean => !!subject && isPresenter(v, subject.spec.name);

/**
 * The plan characters of a storyboard subject (code's derivation: the art
 * director's fallback); a group is split. None for the channel's presenter.
 * `staged` (a channel with staging rules, KI-978): who is a group is read from the storyboard's own cast kind and the
 * noun of the name (drawnAs), never from a word of the description, and only writing is taken out of the words.
 */
export function planCharactersOf(subject: SubjectInput, visual: Pick<VisualPolicy, 'presenter'> & Partial<Pick<VisualPolicy, 'periodCostume' | 'lighting' | 'shading' | 'presence'>> = DEFAULT_VISUAL_POLICY, staged = false): CastPlanCharacter[] {
  if (presenterSubject(visual, subject)) return [];
  // A channel whose figures wear their own time and place (periodCostume false, ERA-1): no "period" in code's fallbacks.
  const period = visual.periodCostume !== false;
  const basis = basisOfSubject(subject.spec);
  const key = castKeyOf(subject.spec.name);
  const plain = (of: WordsOf) => (staged ? (said: string) => plainWords(said, of).text : stripText);
  const look = plain('person')([subject.spec.physicalDescription, subject.spec.description].filter((x): x is string => !!x?.trim()).join('; ').slice(0, 780)) || (period ? 'a figure of the period' : `an everyday figure of ${subject.spec.era?.trim() || 'their time and place'}`);
  const base: CastPlanCharacter = {
    key,
    name: subject.spec.name.slice(0, 120),
    subjectKey: subject.key,
    basis,
    reuse: false,
    description: look,
    costume: costumeOf(subject.spec, period, plain('thing')),
    features: featuresOf(subject.spec, key, plain('person')),
    role: (subject.spec.description || subject.spec.name).slice(0, 200),
    genericFigure: basis === 'REAL_LABELLED' ? genericFigureOf(subject.spec, period) : null,
    group: null,
  };
  if (staged) return drawnAs(plainPerson(base, period).character, subject.spec, period, coherentGroups(visual));
  const group = subject.spec.castKind === 'REAL_GROUP' || isGroup({ name: base.name, description: '' }) || (basis !== 'REAL_LABELLED' && isGroup({ name: '', description: look }));
  return group ? splitGroup(base, 3, period, coherentGroups(visual)) : [base];
}

/** The cast need of a plan character. */
export function needOfPlanCharacter(c: CastPlanCharacter): Extract<CastNeed, { kind: 'character' }> {
  return {
    kind: 'character',
    key: c.key,
    spec: { key: c.key, name: c.name, description: c.description, role: c.role, basis: c.basis, costume: c.costume, features: c.features, ...(c.basis === 'REAL_LABELLED' && c.genericFigure ? { genericFigure: c.genericFigure } : {}) },
  };
}

/** The cast character a storyboard subject is played by (the simple staging's cast; a group's first member). */
export function characterNeedOf(subject: SubjectInput): Extract<CastNeed, { kind: 'character' }> {
  return needOfPlanCharacter(planCharactersOf(subject)[0]!);
}

/**
 * A scene's set's place where its picture is another picture of a place (KI-836, state.ts: the place as the story left
 * it): the place's first picture, which the stage takes as the place (place.ts). Nothing for any other set.
 */
export function placeOfAfter(plan: CastPlan | null | undefined, key: string): { place?: string } {
  const after = (k: string) => plan?.sets.find((s) => s.key === k)?.after;
  if (!after(key)) return {};
  const seen = new Set<string>();
  let k = key;
  for (let a = after(k); a && !seen.has(k); a = after(k)) {
    seen.add(k);
    k = a.of;
  }
  return { place: spritePath.set(k) };
}

/**
 * The set a shot's environment is staged in (the simple staging's set).
 * Under flat even light, light is the renderer's tint: the same place by day
 * and by night is one set. Under dramatic light the set is drawn in the
 * shot's light, so the same place at night is another set (its key names
 * the light).
 */
export function setNeedOf(shot: ShotInput, plan?: CastPlan | null, visual: Pick<VisualPolicy, 'lighting'> = DEFAULT_VISUAL_POLICY): Extract<CastNeed, { kind: 'set' }> {
  const planned = plan?.sets.find((x) => x.shots.includes(shot.key));
  if (planned) return { kind: 'set', key: planned.key, spec: { key: planned.key, name: planned.name, description: planned.description, ...(planned.after ? { after: planned.after } : {}), ...(planned.view ? { view: planned.view } : {}) } };
  // A staged map is played in its painted map set (PILOT-FIX-5a).
  if (stagedMap(shot)) return mapSetOf(shot);
  const place = stripText(shot.spec.environment.description || shot.spec.description || 'a simple room');
  if (dramaticLight(visual)) {
    const light = shotLight(shot);
    const lighting = stripText(shot.spec.lighting ?? '').replace(/[.\s]+$/, '');
    const description = (lighting && !place.toLowerCase().includes(lighting.toLowerCase()) ? `${place.replace(/[.\s]+$/, '')}; light: ${lighting}` : place).slice(0, 600) || 'a simple room';
    const where = (withoutLighting(place) || place).split(/[.;,]/)[0]!.split(' ').slice(0, 6).join(' ');
    const key = castKeyOf(light ? `${where} ${light}` : where, 'set');
    return { kind: 'set', key, spec: { key, name: description.slice(0, 120), description } };
  }
  const description = withoutLighting(place).slice(0, 600) || 'a simple room';
  const key = castKeyOf(description.split(/[.;,]/)[0]!.split(' ').slice(0, 6).join(' '), 'set');
  return { kind: 'set', key, spec: { key, name: description.slice(0, 120), description } };
}

/**
 * A place asked for again from its library row (a redraw), which keeps only its key, its name and its words: the view
 * it was planned in is the plan's (KI-978). A place no longer in the plan is asked for as its row has it.
 */
export function setNeedOfRow(
  row: { key: string; name: string; description: string },
  plan: Pick<CastPlan, 'sets'> | null,
): Extract<CastNeed, { kind: 'set' }> {
  const { key, name, description } = row;
  const view = plan?.sets.find((x) => x.key === key)?.view;
  return { kind: 'set', key, spec: { key, name, description, ...(view ? { view } : {}) } };
}

// ── The simple staging (deterministic fallback) ─────────────────────────────

/**
 * Set + the shot's characters (up to three, real people as labelled generic
 * figures; none on an ABSENCE shot; a group as up to three single people)
 * acting out the narration (talk bob) + a slow camera push, the staging
 * rules applied. A shot without actors is never bare: a camera pan, its
 * device's pops (a legend: "THE LEGEND SAYS…"; an absence: question marks)
 * and a prop (the document, or the shot's first object when the plan has it).
 * A document shot adds the blank document prop, labelled "Illustration".
 *
 * On the cut-out cartoon without a guide: with `acted`, each person is drawn
 * in the pose its action asks for (a pose need, so the pose painter paints
 * it; the base drawing stays where the pose cannot be had); and a shot about
 * one object and nobody (PRODUCT_OBJECT) is an insert card.
 */
export function simpleStaging(shot: ShotInput, ctx: Pick<PlanContext, 'subjects' | 'words' | 'cast' | 'plan'> & { guide?: PlanGuide | null }, opts: { acted?: boolean } = {}): { params: RenderStageParams; needs: CastNeed[] } {
  const sceneMs = shot.endMs - shot.startMs;
  const needs: CastNeed[] = [];
  const v = planPolicy(ctx);
  const lively = cartoonWithoutGuide(v);
  const known = (kind: 'characters' | 'sets' | 'props', key: string) => ctx.cast[kind].some((c) => c.key === key);
  // KEYGUARD-1 (KI-895): a place, a person or a thing code derives here is filed under the story's own key, where the
  // index is one story's (no story keys: as it was). Its words, and so its look, are the plain key's as before.
  const keys = ctx.cast.keys;
  const mine = <P extends { c: CastPlanCharacter }>(people: P[]): P[] => (keys ? people.map((p) => ({ ...p, c: ownPerson(keys, p.c) })) : people);
  const set = ownNeed(keys, setNeedOf(shot, ctx.plan, v));
  const document = routeOfShot(shot) === 'document';
  const subjects = new Map(ctx.subjects.map((s) => [s.key, s]));
  const absence = shot.spec.uncertaintyDevice === 'ABSENCE';
  // People in every shot (SW-031): an absence is told through the people around it, never by an empty set.
  const rules = stagingRules(ctx.guide?.profile);
  const withPeople = !!rules?.people && !guideInEveryScene(v);
  // A person the video never shows (KI-728) is never cast: the shot is told through the others, or the story's people.
  const hidden = unseenOf(ctx.plan).subjects;
  const people = absence && !withPeople
    ? []
    : shot.subjects
        .map((x) => ({ detail: x.detail, subject: subjects.get(x.subjectKey) }))
        // The channel's presenter is never cast in a story scene.
        .filter((x): x is { detail: typeof x.detail; subject: SubjectInput } => x.subject?.spec.kind === 'CHARACTER' && x.detail.role !== 'BACKGROUND' && !presenterSubject(v, x.subject) && !hidden.has(x.subject.key))
        .sort((a, b) => (a.detail.role === 'PRIMARY' ? 0 : 1) - (b.detail.role === 'PRIMARY' ? 0 : 1));
  // Each subject's characters: the plan's (a split group: several), else derived; a shot with nobody of its own takes
  // the story's people where every shot shows people (storyPeople).
  const own = people
    .flatMap((p) => {
      const planned = playersOf(ctx.plan, p.subject.key);
      return (planned.length ? planned : planCharactersOf(p.subject, v, !!rules).map((c) => ownPerson(keys, c))).map((c): { c: CastPlanCharacter; subject: SubjectInput | undefined } => ({ c, subject: p.subject }));
    })
    .filter(({ c }) => !isPresenter(v, c.key, c.name));
  // Where the shot is no telling (SRC-1), only people who play no one of the story: the extras, else no one.
  const named = shot.subjects.some((x) => { const s = subjects.get(x.subjectKey); return s?.spec.kind === 'CHARACTER' && !presenterSubject(v, s); });
  const cast = (own.length || !withPeople ? own : mine(storyPeople(ctx, v, !toldThroughAnyone(shot, named), !!rules))).slice(0, 3);
  const words = wordsOver(ctx.words, shot);
  const speaking: [number, number][] = words.length ? [[Math.max(0, words[0]!.startMs - shot.startMs), Math.min(sceneMs, words[words.length - 1]!.endMs - shot.startMs)]] : [];
  const anyReal = cast.some((p) => standingOf(p.subject?.spec, p.c.basis).startsWith('real'));
  const notes: string[] = [];
  const actions = new Map(people.map((p) => [p.subject.key, p.detail.action]));
  const raw: RuledActor[] = cast.map(({ c, subject }, i) => {
    const need = needOfPlanCharacter(c);
    if (!c.reuse && !known('characters', need.key) && !needs.some((n) => n.kind === 'character' && n.key === need.key)) needs.push(need);
    const standing = standingOf(subject?.spec, c.basis);
    const n = cast.length;
    // Fiction stands apart from real people and does not act out words beside them.
    const talks = i === 0 && !(standing === 'fiction' && anyReal);
    // The cartoon without a guide: the person is drawn doing what the shot says (the pose painter's picture), from the first frame.
    // A person the shot does not name (the story's people, SW-031) does what its device asks: tells, listens, stares.
    const acting = lively && opts.acted ? actionPose(subject && actions.has(subject.key) ? actions.get(subject.key) : onlookerAction(shot, i)) : null;
    if (acting && !ctx.cast.characters.find((x) => x.key === need.key)?.poses.includes(acting.pose) && !needs.some((x) => x.kind === 'pose' && x.key === `${need.key}/${acting.pose}`)) {
      needs.push({ kind: 'pose', key: `${need.key}/${acting.pose}`, character: need.key, pose: acting.pose, description: acting.description });
    }
    return {
      id: `a${i + 1}`,
      poses: [{ atMs: 0, sprite: spritePath.base(need.key) }, ...(acting ? [{ atMs: ACTED_POSE_AT_MS, sprite: spritePath.pose(need.key, acting.pose) }] : [])],
      // Fiction beside a real person stands at the far edge (it only observes or stands near).
      x: round3(standing === 'fiction' && anyReal ? 0.84 : document ? 0.22 + i * 0.12 : anyReal ? 0.15 + (0.45 * (i + 1)) / (n + 1) : (i + 1) / (n + 1)),
      y: FLOOR_Y,
      height: 0.58,
      enter: { atMs: 0, from: i % 2 === 0 ? 'left' : 'right' },
      hops: [],
      talk: talks ? mergeRanges(speaking.map(([s, e]) => [s, e])) : [],
      zIndex: 10 + i,
      ...(standing === 'real-person' ? { label: need.spec.name.slice(0, 60) } : {}),
    };
  });
  const actors = applyStagingRules(raw, notes);
  const props: StageProp[] = [];
  const pops: StagePop[] = [];
  let camera = cameraPush(sceneMs);
  let insert = false;
  // No words on the picture (SW-031): no device pops, no insert card's name; with people in every shot, no insert card.
  if (!actors.length) {
    // Never a bare picture: a pan across the set, the device's pops, and a prop.
    const device = deviceOf(shot);
    const object = objectPropOf(shot, ctx.plan, v, keys, !!rules);
    if (object && !known('props', object.key)) needs.push(object);
    if (object && lively && shot.treatment === 'PRODUCT_OBJECT' && !withPeople) {
      // A shot about one object and nobody: the insert card (the object large on a sunburst, a pop naming it).
      insert = true;
      props.push(insertProp('object', spritePath.prop(object.key)));
      if (rules?.pops !== false) pops.push(...separatePops([...(device === 'plain' ? [] : devicePops(device, sceneMs)), insertName(object.spec.name, sceneMs)], sceneMs, notes));
    } else {
      if (rules?.pops !== false) pops.push(...devicePops(device, sceneMs));
      camera = panAcross(sceneMs);
      // The cartoon without a guide: the object lands on a surface of the place at the art director's size against a
      // person (never the old fixed third of the frame, which made a clog as tall as a doorway); a vehicle or another
      // large object stands on the floor at its real size from the first frame, behind where people would stand.
      if (object) {
        const landing = landingProp('object', spritePath.prop(object.key), sceneMs, 0.7, plannedPropHeight(object.key, ctx.plan));
        props.push(!lively ? droppingProp('object', spritePath.prop(object.key), sceneMs, 0.7, 0.32) : ctx.plan?.props.find((p) => p.key === object.key)?.large ? onTheFloor(landing) : landing);
      }
    }
  }
  if (!insert && !known('sets', set.key)) needs.unshift(set);
  const label = sceneLabel(shot, document && !shot.sourcedImage, honestyLabelsOf(ctx.guide?.profile) === 'spoken');
  // Dramatic light is drawn into the set: no tint over the stage. The cartoon without a guide grades the scene (a tint seen at a glance).
  const tint = dramaticLight(v) ? null : shotTint(shot, cartoonWithoutGuide(v));
  const params: RenderStageParams = {
    set: insert ? { colour: INSERT_CARD.colour, pattern: 'sunburst' } : { background: spritePath.set(set.key), ...placeOfAfter(ctx.plan, set.key), colour: DEFAULT_SET_COLOUR, ...(tint ? { tint } : {}) },
    actors,
    props,
    pops,
    shapes: [],
    camera: { keys: camera },
    effects: [],
    ...(label ? { label, ...(cartoonWithoutGuide(v) ? { labelStyle: 'tag' as const } : {}) } : {}),
  };
  return { params, needs };
}

/**
 * Who a video never shows (KI-728, SW-058): the subjects its cast plan names unseen, and the cast keys kept off screen
 * for them (those the art director gave them anyway, and the library's drawings of them). A scene never stages them, a
 * simple staging never casts them, and no one is derived for them.
 */
export function unseenOf(plan: Pick<CastPlan, 'unseen'> | null | undefined): { subjects: ReadonlySet<string>; characters: ReadonlySet<string> } {
  const people = plan?.unseen ?? [];
  return { subjects: new Set(people.map((u) => u.subjectKey)), characters: new Set(people.flatMap((u) => u.characters)) };
}

/** The subjects a character of the plan plays (KI-793): its own, then those it also plays; empty for an extra. */
export function subjectsPlayed(c: Pick<CastPlanCharacter, 'subjectKey' | 'alsoPlays'>): string[] {
  return [...new Set([...(c.subjectKey ? [c.subjectKey] : []), ...(c.alsoPlays ?? [])])];
}

/**
 * The plan's characters who play a subject (KI-793): those cast for it, else those who also play it (story 1's masked
 * man as the robbers), so a shot of it stages them before code derives anyone new for it.
 */
export function playersOf(plan: Pick<CastPlan, 'characters'> | null | undefined, subjectKey: string): CastPlanCharacter[] {
  const own = (plan?.characters ?? []).filter((c) => c.subjectKey === subjectKey);
  return own.length ? own : (plan?.characters ?? []).filter((c) => c.alsoPlays?.includes(subjectKey));
}

/**
 * The people a shot is about, for the cast check (KI-793): its character subjects the video shows (the channel's
 * presenter is no person of a story scene). Null where any person of the story may stand in it: a shot with no shown
 * person of its own that is a telling (toldThroughAnyone: an absence, a legend, competing versions, a document, a
 * source a shot naming no one presents). Empty where only people who play no one of the story may (SRC-1, KI-833):
 * any other shot with no shown person of its own, one about someone never shown (the pilot at the counter, even where
 * a reader in the corner holds up the source) or one that names no one (the helicopter found at a forest edge). Story 1's fourth render stood its newspaper reader at the counter where the pilot ordered his coffee and by
 * the abandoned helicopter, where viewers took him for the pilot: its people there are an extra of the place (the
 * cashier), one asked for (a jogger), or no one (the narrator presents the shot, SW-064).
 */
export function shotPeopleOf(shot: Pick<ShotInput, 'subjects' | 'spec' | 'treatment' | 'opener' | 'cards' | 'maps' | 'charts'>, subjects: ReadonlyMap<string, SubjectInput>, plan: Pick<CastPlan, 'unseen'> | null | undefined, v?: Pick<VisualPolicy, 'presenter'>): ReadonlySet<string> | null {
  const hidden = unseenOf(plan).subjects;
  const named = shot.subjects.map((x) => x.subjectKey).filter((k) => subjects.get(k)?.spec.kind === 'CHARACTER' && !(v && presenterSubject(v, subjects.get(k))));
  const own = named.filter((k) => !hidden.has(k));
  if (shot.spec.uncertaintyDevice === 'ABSENCE') return null;
  if (own.length) return new Set(own);
  return toldThroughAnyone(shot, named.length > 0) ? null : new Set();
}

/**
 * A shot with no shown person of its own that anyone of the story may tell (SRC-1, KI-833): an absence (the people
 * around what is missing), a legend or competing versions (a teller and listeners), a document (a clerk at the page),
 * and where it names no person of the story (`namesSomeone` false), a source it presents (citesSource: story 1's
 * readers holding up what each paper reported). Any other such shot shows an event, a place or a thing, where a person
 * of the story who plays someone else would be taken for whoever the shot is about: one that names someone never
 * shown is no telling for a source cited (story 1's reader with the TT sheet, taken for the pilot at the counter).
 */
export function toldThroughAnyone(shot: Pick<ShotInput, 'spec' | 'treatment' | 'opener' | 'cards' | 'maps' | 'charts'>, namesSomeone = false): boolean {
  return deviceOf(shot) !== 'plain' || routeOfShot(shot) === 'document' || (!namesSomeone && citesSource(shot));
}

const SOURCE_WORDS = /\b(according to|attribut(?:es|ed|ing|ion))\b/i;

/**
 * Whether a shot presents a source (SRC-1, KI-833): the storyboard's device says so (SOURCE_SHOWN), or its own words
 * say what it is according to or attributed to (story 1's split stage: "Narration attributes this version to Expressen
 * and TT"). The narration itself is not read: a storyboard that cites a source says so in the shot.
 */
export function citesSource(shot: Pick<ShotInput, 'spec'>): boolean {
  const spec = shot.spec;
  return spec.uncertaintyDevice === 'SOURCE_SHOWN' || SOURCE_WORDS.test([spec.description, spec.purpose, ...spec.notes].join(' '));
}

/**
 * Of the plan's characters, the subjects one plays where none of them is a person of the shot (KI-793), else null: an
 * extra (it plays no subject), a character the plan does not hold (the library's, a request) and a shot any person may
 * stand in (shotPeopleOf null) are never strangers. Story 1's fourth render stood its newspaper reader among the
 * robbers on the roof and in the depot, among the depot staff and the bomb technicians, and in the radar room.
 */
export function strangerTo(people: ReadonlySet<string> | null, plan: Pick<CastPlan, 'characters'> | null | undefined, character: string): string[] | null {
  if (!people) return null;
  const c = plan?.characters.find((x) => x.key === character);
  const plays = c ? subjectsPlayed(c) : [];
  return plays.length && !plays.some((k) => people.has(k)) ? plays : null;
}

/**
 * The story's people for a shot that names nobody, where every shot shows people (SW-031): the art director's extras
 * (characters for no subject: a teller, an onlooker, a clerk), else the members of a group or a role of the story (the
 * townsfolk), else any person of it; never the channel's presenter, never a real person's labelled figure standing in
 * for someone else. Up to two: a teller and a listener, two onlookers. With `extrasOnly` (a shot that is no telling,
 * SRC-1): the extras alone, never a person of the story who plays someone else.
 */
export function storyPeople(ctx: Pick<PlanContext, 'subjects' | 'plan'>, v: VisualPolicy, extrasOnly = false, staged = false): { c: CastPlanCharacter; subject: SubjectInput | undefined }[] {
  const ok = (c: CastPlanCharacter) => c.basis !== 'REAL_LABELLED' && !isPresenter(v, c.key, c.name);
  const subjects = new Map(ctx.subjects.map((s) => [s.key, s]));
  const extras = (ctx.plan?.characters ?? []).filter((c) => c.subjectKey === null && !c.alsoPlays?.length && ok(c)).map((c) => ({ c, subject: undefined }));
  if (extras.length || extrasOnly) return extras.slice(0, 2);
  const hidden = unseenOf(ctx.plan).subjects;
  const characters = ctx.subjects.filter((s) => s.spec.kind === 'CHARACTER' && !presenterSubject(v, s) && !hidden.has(s.key));
  const ranked = [...characters.filter((s) => s.spec.castKind === 'REAL_GROUP' || s.spec.castKind === 'REAL_ROLE'), ...characters.filter((s) => s.spec.castKind !== 'REAL_GROUP' && s.spec.castKind !== 'REAL_ROLE')];
  const out: { c: CastPlanCharacter; subject: SubjectInput | undefined }[] = [];
  for (const s of ranked) {
    const planned = playersOf(ctx.plan, s.key);
    for (const c of planned.length ? planned : planCharactersOf(s, v, staged)) if (ok(c) && out.length < 2) out.push({ c, subject: subjects.get(s.key) });
    if (out.length >= 2) break;
  }
  return out;
}

/** What the story's people do in a shot that names nobody (SW-031): a legend is told and heard, an absence stared at. */
export function onlookerAction(shot: ShotInput, i: number): string {
  const device = deviceOf(shot);
  if (device === 'legend') return i === 0 ? 'tells the tale with one arm flung wide' : 'listens wide-eyed';
  if (routeOfShot(shot) === 'document') return i === 0 ? 'reads a ledger, finger on the page' : 'peers over a shoulder at the page';
  return i === 0 ? 'stares at what is missing, hands on hips' : 'looks around, puzzled';
}

/** When an acted simple staging's person takes its action pose: from the first frame (its base drawing is only what a missing pose falls back to). */
export const ACTED_POSE_AT_MS = 1;

/**
 * The pose a subject's action asks for on the cartoon stage: a key from its
 * first words and the action itself as what the pose painter draws ("dances
 * and cannot stop"). Null when the shot names no action, or one that would
 * put text into the sprite.
 */
export function actionPose(action: string | null | undefined): { pose: string; description: string } | null {
  const text = (action ?? '').trim().replace(/\s+/g, ' ').replace(/[.;,\s]+$/, '');
  if (!text || TEXT_WORDS.test(text)) return null;
  const words = text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  while (words.length && !/^[a-z]/.test(words[0]!)) words.shift();
  const pose = words.slice(0, 4).join('-').slice(0, 40).replace(/-+$/, '');
  if (!PoseKey.safeParse(pose).success || pose === 'neutral' || pose === 'base') return null;
  return { pose, description: `acting this out with the whole body and the face that goes with it: ${text}`.slice(0, 300) };
}

/** The pop that names an insert card's object, under it ("LOST WOODEN CLOG"). */
function insertName(name: string, sceneMs: number): StagePop {
  const text = name.trim().replace(/^(?:an?|the|pair of|a pair of)\s+/i, '').toUpperCase().slice(0, 24).trim() || 'THIS';
  return { atMs: Math.round(sceneMs * 0.12), x: 0.5, y: INSERT_CARD.nameY, text, size: 84, colour: '#ffffff', rotation: -2 };
}

/**
 * A prop for a shot's first object: the plan's prop of that name, else a new one (no text in it). `staged` (KI-978):
 * the first of its objects the plan draws, for "a letter" is a thing like any other there.
 */
export function objectPropOf(shot: ShotInput, plan?: CastPlan | null, visual: Pick<VisualPolicy, 'periodCostume'> = DEFAULT_VISUAL_POLICY, keys?: StoryKeys | null, staged = false): Extract<CastNeed, { kind: 'prop' }> | null {
  if (staged && plan) {
    const needed = (p: CastPlan['props'][number]): Extract<CastNeed, { kind: 'prop' }> => ({
      kind: 'prop',
      key: p.key,
      spec: { key: p.key, name: p.name, description: p.description },
    });
    for (const o of shot.spec.objects) {
      // A new story's thing is filed without where it lies (KI-981): "the old ledger, open on a desk" is "old ledger".
      const names = [o.name.trim(), ...(isNewStory(keys) ? thingsNamed(o.name) : [])].filter(Boolean);
      const called = (x: { key: string; name: string }) =>
        names.some((n) => x.key === ownKey(keys, castKeyOf(n)) || x.name.toLowerCase() === n.toLowerCase());
      const p = plan.props.find(called);
      if (p) return needed(p);
    }
    // Where the plan draws one of them under another name, code adds no second drawing of it (KI-981): that one is
    // shown, or the shot of "the cash box" would be an empty place beside the plan's "metal cash box".
    const other = isNewStory(keys) ? shot.spec.objects.map((o) => plannedThing(plan, o.name)).find((p) => p) : null;
    return other ? needed(other) : null;
  }
  const name = shot.spec.objects.map((o) => o.name.trim()).find((n) => n && !TEXT_WORDS.test(n));
  if (!name) return null;
  // Under the story's own key where it has one (KI-895): the plan's prop of that key is then found by it.
  const key = ownKey(keys, castKeyOf(name));
  const planned = plan?.props.find((p) => p.key === key || p.name.toLowerCase() === name.toLowerCase());
  if (planned) return { kind: 'prop', key: planned.key, spec: { key: planned.key, name: planned.name, description: planned.description } };
  if (plan) return null; // the plan names the props: nothing else is bought
  return { kind: 'prop', key, spec: { key, name: name.slice(0, 120), description: `a single ${name.slice(0, 200)}${visual.periodCostume ? ', period object' : ''}` } };
}

// ── The choreography → stage params ─────────────────────────────────────────

export interface RequestedCast {
  characters: Map<string, Extract<CastNeed, { kind: 'character' }>>;
  poses: Map<string, Extract<CastNeed, { kind: 'pose' }>>;
  props: Map<string, Extract<CastNeed, { kind: 'prop' }>>;
  sets: Map<string, Extract<CastNeed, { kind: 'set' }>>;
  /** A group key → the single characters it was split into (one person per character). */
  groups: Map<string, string[]>;
  /**
   * The render's extra people (SW-031, PILOT-FIX-6): those an earlier staging of the render added, then those added
   * here, in that order (each is also in `characters`). Empty where nobody may be added.
   */
  extras: CastPlanCharacter[];
  /**
   * The poses each second member (GROUP-1) is drawn in, at most SECOND_MEMBER_POSES: those its repeats are staged in
   * most (secondMembersOf). Absent: no second member, or a caller that chose none (every pose asked for is drawn).
   */
  memberPoses?: Map<string, Set<string>>;
}

/**
 * Whether the choreographer may add people to the art director's plan: where every shot shows people (SW-031) and no
 * guide stands in every scene. Everywhere else it stages the planned cast only.
 */
export const addsPeople = (guide: PlanGuide | null | undefined): boolean => !!stagingRules(guide?.profile)?.people && !guideInEveryScene(planPolicy({ guide }));

/** The most people one render may add: its own limit when a staging of it said so, else read from its shots. */
const extraLimitOf = (ctx: { shots?: PlanContext['shots']; extras?: PlanContext['extras'] }): number => ctx.extras?.limit ?? extraPeopleOf((ctx.shots ?? []).filter(choreographed).length);

/**
 * The new cast items a scene may use, checked; refused ones are noted (their
 * elements are then dropped). With the art director's plan, the plan's new
 * items are the requests and the choreographer may only add poses (any other
 * new character, prop or set is refused: the plan names the cast). Without a
 * plan, the choreography's requests are checked as they come; a group is
 * split into single people either way.
 */
export function checkNewCast(answered: ChoreographyOutput['newCast'], ctx: Pick<PlanContext, 'subjects' | 'cast' | 'plan'> & { guide?: PlanGuide | null; shots?: PlanContext['shots']; extras?: PlanContext['extras'] }, notes: string[]): RequestedCast {
  // KEYGUARD-1 (KI-895): every key the answer asks a new item under is the story's own before anything is looked up by
  // it: a person the choreographer adds as "onlooker" is this story's onlooker, never the library's.
  const keys = ctx.cast.keys;
  const out = ownNewCast(keys, answered);
  const req: RequestedCast = { characters: new Map(), poses: new Map(), props: new Map(), sets: new Map(), groups: new Map(), extras: [] };
  const subjects = new Map(ctx.subjects.map((s) => [s.key, s]));
  const refuse = (what: string, why: string) => notes.push(`new ${what} refused: ${why}`);
  const v = planPolicy(ctx);
  // KI-978: where the channel has staging rules only the writing goes out of an item's words, and nothing is refused
  // for a word like "letter" or "badge".
  const staged = stagingRules(ctx.guide?.profile) !== null;
  const plainOf = <T extends ChoreographyOutput['newCast']['characters'][number]>(said: T): T => {
    if (!staged) {
      const { character, stripped } = plainCharacter(said);
      const why = 'what would put text into the picture was taken out of its description';
      if (stripped) notes.push(`new character "${said.key}": ${why}`);
      return character;
    }
    const { character, cut } = plainPerson(said, v.periodCostume);
    if (cut.length) notes.push(plainNote(`new character "${said.key}"`, cut));
    return character;
  };
  const addGroupMember = (c: CastPlanCharacter) => {
    if (!c.group) return;
    req.groups.set(c.group, [...(req.groups.get(c.group) ?? []), c.key]);
  };
  if (ctx.plan) {
    for (const c of ctx.plan.characters) {
      addGroupMember(c);
      if (!c.reuse && !isPresenter(v, c.key, c.name)) req.characters.set(c.key, needOfPlanCharacter(c));
    }
    for (const p of ctx.plan.props) if (!p.reuse) req.props.set(p.key, { kind: 'prop', key: p.key, spec: { key: p.key, name: p.name, description: p.description } });
    for (const x of ctx.plan.sets) if (!x.reuse) req.sets.set(x.key, { kind: 'set', key: x.key, spec: { key: x.key, name: x.name, description: x.description, ...(x.after ? { after: x.after } : {}), ...(x.view ? { view: x.view } : {}) } });
    const planned = (kind: 'characters' | 'props' | 'sets', key: string) => ctx.plan![kind].some((x) => x.key === key) || ctx.cast[kind].some((x) => x.key === key) || (kind === 'characters' && req.groups.has(key));
    // People in every shot (SW-031): a person a shot needs and the plan lacks (a teller, an onlooker, a clerk) may be
    // asked for, one generic person each, drawn as the cast library draws any character; at most the render's limit
    // (extraPeopleOf its choreographed shots). PILOT-FIX-6 (KI-649): the count is the render's, whatever call asked. A
    // person an earlier staging of the render added (another section's call, a re-staging) is known by its key here
    // and never counted again; one asked for twice (two sections' calls answered alike) is added once.
    const extras = addsPeople(ctx.guide);
    const limit = extraLimitOf(ctx);
    if (extras) {
      for (const c of ctx.extras?.added ?? []) {
        // A second member (GROUP-1) is carried on even once the library holds its drawing (reused, or drawn earlier in
        // the render): it plays its first's repeats and counts against the render's second members.
        const carried = isSecondMember(c) && !ctx.plan.characters.some((p) => p.key === c.key) && !req.extras.some((e) => e.key === c.key);
        // A person an earlier render of the story added, whose drawing the library holds by now (STAGEKEEP-1, KI-896,
        // F2): a kept scene stages them by key with no request of its own, so they are carried on as the render's extra
        // people (told to a re-staging, counted against what it may add), never dropped for being in the library.
        // Nobody a render adds itself is held by the library it started with, so every other render is as it was.
        const held = !isSecondMember(c) && !ctx.plan.characters.some((p) => p.key === c.key) && ctx.cast.characters.some((x) => x.key === c.key) && !req.extras.some((e) => e.key === c.key);
        if (!carried && !held && (planned('characters', c.key) || req.characters.has(c.key))) continue;
        // A second member the library already holds is no new picture.
        if (!c.reuse && !ctx.cast.characters.some((x) => x.key === c.key)) req.characters.set(c.key, needOfPlanCharacter(c));
        req.extras.push(c);
        // A second member an earlier staging drew (GROUP-1) plays the repeats of its first again.
        if (isSecondMember(c)) req.groups.set(c.group!, [c.group!.slice(PAIR.length), c.key]);
      }
    }
    const asked = new Set<string>();
    // A person the video never shows (KI-728, SW-058) is never added back as someone new, under the key the art director
    // had given them or for their subject: such a drawing would be taken for them.
    const hidden = unseenOf(ctx.plan);
    for (const one of out.characters) {
      if (hidden.characters.has(one.key) || (one.subjectKey && hidden.subjects.has(one.subjectKey))) {
        const who = ctx.plan.unseen?.find((u) => u.characters.includes(one.key) || u.subjectKey === one.subjectKey);
        if (!asked.has(one.key)) refuse(`character "${one.key}"`, `${who ? `${who.name} (${who.subjectKey})` : 'this person'} is never shown in this video`);
        asked.add(one.key);
        continue;
      }
      if (planned('characters', one.key) || (extras && (req.characters.has(one.key) || asked.has(one.key)))) continue;
      asked.add(one.key);
      const said = plainOf(one);
      // One person by the noun of their name (KI-978): "a college student" is one, whatever their description says.
      const single = staged ? !isGroupEntry(said.name) : !isGroup(said);
      const asOne = () => drawnAs({ ...said, reuse: false, group: null }, null, v.periodCostume, coherentGroups(v))[0]!;
      const c = staged && single ? { ...said, description: asOne().description } : said;
      if (extras && c.subjectKey === null && c.basis === 'GENERIC' && single && genericExtrasOf(req.extras).length < limit) {
        // The presenter is known by its key's own words: under a story's tag (KI-895) the key is read without it.
        const problem = isPresenter(v, bareKey(keys, c.key), c.name) ? PRESENTER_NEVER_PAINTED : characterProblem(c, undefined, staged);
        if (problem) refuse(`character "${c.key}"`, problem);
        else {
          const person: CastPlanCharacter = { key: c.key, name: c.name, subjectKey: null, basis: c.basis, reuse: false, description: c.description, costume: c.costume, features: c.features, role: c.role, genericFigure: null, group: null };
          req.characters.set(c.key, needOfPlanCharacter(person));
          req.extras.push(person);
          notes.push(`new character "${c.key}" added to the plan: a person the shot needs (people in every shot)`);
        }
        continue;
      }
      refuse(`character "${c.key}"`, extras ? `not in the art director's cast plan (only ${limit} generic person(s) for no subject may be added in this render: subjectKey null, basis GENERIC, one person)` : "not in the art director's cast plan (the choreographer stages the planned cast only)");
    }
    for (const x of out.props) if (!planned('props', x.key)) refuse(`prop "${x.key}"`, "not in the art director's cast plan");
    for (const x of out.sets) if (!planned('sets', x.key)) refuse(`set "${x.key}"`, "not in the art director's cast plan");
  } else {
    for (const asked of out.characters) {
      if (ctx.cast.characters.some((x) => x.key === asked.key)) continue;
      const c = plainOf(asked);
      const subject = c.subjectKey ? subjects.get(c.subjectKey) : undefined;
      const { key, name, subjectKey, basis, description, costume, features, role, genericFigure } = c;
      const words = { description, costume, features, role, genericFigure };
      const one: CastPlanCharacter = { key, name, subjectKey, basis, reuse: false, ...words, group: null };
      const bare = { ...one, key: bareKey(keys, c.key) };
      const coherent = coherentGroups(v);
      const mine = (m: CastPlanCharacter) => (m.group ? ownPerson(keys, m) : { ...m, key });
      const members: CastPlanCharacter[] = staged
        ? drawnAs(bare, subject?.spec, v.periodCostume, coherent).map(mine)
        : isGroup(c)
          ? splitGroup(bare, 3, v.periodCostume, coherent).map(mine)
          : [one];
      if (members.length > 1) notes.push(`new character "${c.key}" is a group: split into ${members.map((m) => m.key).join(', ')} (one person per character)`);
      for (const m of members) {
        const problem = isPresenter(v, bareKey(keys, m.key), m.name) || presenterSubject(v, subject) ? PRESENTER_NEVER_PAINTED : characterProblem({ key: m.key, name: m.name, description: m.description, role: m.role, basis: m.basis, genericFigure: m.genericFigure, subjectKey: m.subjectKey, costume: m.costume, features: m.features }, subject?.spec, staged);
        if (problem) {
          refuse(`character "${m.key}"`, problem);
          continue;
        }
        addGroupMember(m);
        req.characters.set(m.key, needOfPlanCharacter(m));
      }
    }
  }
  const characterKnown = (key: string) => ctx.cast.characters.some((x) => x.key === key) || req.characters.has(key) || !!ctx.plan?.characters.some((x) => x.key === key);
  for (const p of out.poses) {
    if (!PoseKey.safeParse(p.pose).success || p.pose === 'neutral' || p.pose === 'base') {
      if (p.pose !== 'neutral') refuse(`pose "${p.character}/${p.pose}"`, 'not a pose key');
      continue;
    }
    if (!characterKnown(p.character)) {
      refuse(`pose "${p.character}/${p.pose}"`, `no character "${p.character}"`);
      continue;
    }
    // Not even a pose of the presenter's library drawing: its poses come from its own master.
    if (isPresenter(v, bareKey(keys, p.character), ctx.cast.characters.find((x) => x.key === p.character)?.name, ctx.plan?.characters.find((x) => x.key === p.character)?.name)) {
      refuse(`pose "${p.character}/${p.pose}"`, PRESENTER_NEVER_PAINTED);
      continue;
    }
    if (ctx.cast.characters.find((x) => x.key === p.character)?.poses.includes(p.pose)) continue;
    // KI-978 (SURFACE-1): "holding a folded letter in one hand" is the choreographer's own example of a pose, and it
    // was refused for its letter: the person stood still. Only the writing goes out of a pose's words.
    let description = p.description;
    if (staged && description) {
      const { text, cut } = plainWords(description, 'person');
      if (cut.length) notes.push(plainNote(`new pose "${p.character}/${p.pose}"`, cut));
      description = text || null;
    } else if (description && TEXT_WORDS.test(description)) {
      refuse(`pose "${p.character}/${p.pose}"`, 'its description would put text into the sprite');
      continue;
    }
    req.poses.set(`${p.character}/${p.pose}`, { kind: 'pose', key: `${p.character}/${p.pose}`, character: p.character, pose: p.pose, description });
  }
  for (const [list, kind] of [
    [ctx.plan ? [] : out.props, 'props'],
    [ctx.plan ? [] : out.sets, 'sets'],
  ] as const) {
    for (const item of list) {
      if (ctx.cast[kind].some((x) => x.key === item.key)) continue;
      const parsed = (kind === 'props' ? CastPropSpec : CastSetSpec).safeParse(item);
      if (!parsed.success) {
        refuse(`${kind === 'props' ? 'prop' : 'set'} "${item.key}"`, parsed.error.issues[0]?.message ?? 'invalid');
        continue;
      }
      if (staged) {
        const said = plainThing(item.name, item.description);
        if (said.cut.length) notes.push(plainNote(`new ${kind === 'props' ? 'prop' : 'set'} "${item.key}"`, said.cut));
        parsed.data.description = said.description;
      } else if (TEXT_WORDS.test(item.description)) {
        refuse(`${kind === 'props' ? 'prop' : 'set'} "${item.key}"`, 'its description would put text into the picture (text is added in the edit, never painted)');
        continue;
      }
      if (kind === 'props') req.props.set(item.key, { kind: 'prop', key: item.key, spec: parsed.data });
      else req.sets.set(item.key, { kind: 'set', key: item.key, spec: parsed.data });
    }
  }
  return req;
}

// ── GROUP-1: a second member of a group a shot needs two of ─────────────────

/** The group id of a render's second member (GROUP-1): `pair:` and the key of the character it is a second of. Never a character key (keys have no colon): an actor's character is looked up in the groups to split it. */
export const PAIR = 'pair:';
/**
 * The most second members one render draws (GROUP-1), and the most poses each is drawn in: each is a paid picture, as
 * any new person is. Story 1 needs three (the masked man as the robbers, the depot worker as the depot staff, a police
 * officer); its robbers' repeats are staged in 20 different poses, the most-used 8 cover the most of them.
 */
export const SECOND_MEMBERS_MAX = 3;
export const SECOND_MEMBER_POSES = 8;

/** Whether a character is a second member a render drew (GROUP-1). */
export const isSecondMember = (c: Pick<CastPlanCharacter, 'group'>): boolean => !!c.group?.startsWith(PAIR);

/** The render's extra people counted against its limit (PILOT-FIX-6): those a shot asked for, never a second member (GROUP-1). */
export const genericExtrasOf = <T extends Pick<CastPlanCharacter, 'group'>>(extras: readonly T[]): T[] => extras.filter((c) => !isSecondMember(c));

/**
 * Whether a subject is a group of people (GROUP-1): a real group, or a character whose name names several. By the noun of
 * the name (KI-978): "the leader of the robbers" and "the council clerk" staged twice never get a second one drawn.
 */
export const groupSubject = (s: SubjectInput | undefined): boolean =>
  s?.spec.kind === 'CHARACTER' &&
  (s.spec.castKind === 'REAL_GROUP' || (s.spec.castKind !== 'REAL_PERSON' && isGroupEntry(s.spec.name)));

/** The note of a scene whose repeat was left out (STAGE-1), and of one played by a second member (GROUP-1): the 'groups' check counts them. */
export const LEFT_OUT_NOTE = 'has no other member to play a second one; left out';
export const SECOND_MEMBER_NOTE = 'a second member drawn in this render';
/** The note of a repeat whose pose its second member is not drawn in (GROUP-1): the 'groups' check counts them. */
export const UNDRAWN_POSE_NOTE = 'is not drawn for the second member';

/**
 * GROUP-1 (KI-834): a second member drawn for a person of the plan the choreographer staged twice in shots of a group
 * they play, where nobody else of the group could play the repeat. With the art director's plan a new person of the
 * story is refused (checkNewCast), and a repeat with no other member was left out (STAGE-1): story 1's masked man stood
 * alone for the robbers in 15 shots the choreographer had staged two of them in, its depot worker for the depot staff in
 * 10. The second member is one single person of the group (splitGroup's second: the first's clothes in another shade,
 * another build, face and age), cast for the group subject the first was most often doubled for and also playing the
 * others; the repeats are then played by it (stageFromChoreography). At most SECOND_MEMBERS_MAX a render, the most
 * doubled first; the rest are noted and their repeats left out, as before. A second member an earlier render drew for the
 * same person (in the library under the first's key and a number) is reused, never drawn again. Each is drawn in the
 * SECOND_MEMBER_POSES poses its repeats use most. Only where the choreographer may add people (addsPeople) and with the
 * art director's plan; a person the video never shows, the guide and the presenter never get one.
 */
export function secondMembersOf(scenes: readonly SceneOutput[], ctx: Pick<PlanContext, 'shots' | 'subjects' | 'cast' | 'plan'> & { guide?: PlanGuide | null }, req: RequestedCast, notes: string[]): void {
  const plan = ctx.plan;
  if (!plan || !addsPeople(ctx.guide)) return;
  const v = planPolicy(ctx);
  const subjects = new Map(ctx.subjects.map((s) => [s.key, s]));
  const shots = new Map(ctx.shots.map((s) => [s.key, s]));
  const hidden = unseenOf(plan);
  const known = (key: string) => ctx.cast.characters.some((c) => c.key === key) || req.characters.has(key) || plan.characters.some((c) => c.key === key);
  const castPlan = { characters: [...plan.characters, ...req.extras] };
  const had = req.extras.filter(isSecondMember);
  const seconded = new Set(had.map((m) => m.group!.slice(PAIR.length)));
  const repeats = new Map<string, { shots: Set<string>; groups: Map<string, number> }>();
  for (const scene of scenes) {
    const shot = shots.get(scene.shotKey);
    if (!shot) continue;
    const groups = shot.subjects.map((x) => x.subjectKey).filter((k) => !hidden.subjects.has(k) && groupSubject(subjects.get(k)));
    if (!groups.length) continue;
    const people = shotPeopleOf(shot, subjects, plan, v);
    const staged = new Map<string, number>();
    for (const a of scene.actors) staged.set(a.character, (staged.get(a.character) ?? 0) + 1);
    for (const [key, n] of staged) {
      const c = plan.characters.find((x) => x.key === key);
      if (n < 2 || !c || seconded.has(key) || c.basis === 'FICTION' || hidden.characters.has(key) || isPresenter(v, c.key, c.name)) continue;
      const played = subjectsPlayed(c).filter((k) => groups.includes(k));
      if (!played.length) continue;
      // The repeats another member of its group, off stage in this scene and one of the shot's people, can play.
      const free = otherMemberOf(key, known, req.groups, ctx.cast.keys).filter((k) => !staged.has(k) && !strangerTo(people, castPlan, k));
      if (n - 1 <= free.length) continue;
      const r = repeats.get(key) ?? { shots: new Set<string>(), groups: new Map<string, number>() };
      r.shots.add(shot.key);
      for (const g of played) r.groups.set(g, (r.groups.get(g) ?? 0) + 1);
      repeats.set(key, r);
    }
  }
  const ranked = [...repeats].sort(([a, x], [b, y]) => y.shots.size - x.shots.size || a.localeCompare(b));
  let room = SECOND_MEMBERS_MAX - had.length;
  for (const [key, r] of ranked) {
    const doubled = `"${key}" was staged twice in ${r.shots.size} shot(s) of ${[...r.groups.keys()].join(', ')} with no other member`;
    if (room <= 0) {
      notes.push(`${doubled}: this render already draws ${SECOND_MEMBERS_MAX} second members, its repeats are left out`);
      continue;
    }
    const c = plan.characters.find((x) => x.key === key)!;
    const groups = [...r.groups].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([g]) => g);
    const group = subjects.get(groups[0]!)!;
    // The person's own words and a number: where the story's keys end in its tag (KI-895), the number goes before it, and
    // a second member an earlier render of the story drew is found by the same words.
    const keys = ctx.cast.keys;
    const bare = (k: string) => bareKey(keys, k);
    const stem = bare(key).replace(/-\d+$/, '').slice(0, 56);
    const nth = (n: number) => ownKey(keys, `${stem}-${n}`);
    const plays = { subjectKey: group.key, ...(groups.length > 1 ? { alsoPlays: groups.slice(1) } : {}), group: `${PAIR}${key}` };
    // The second member an earlier render drew for this person (the first's key and a number, in the library, no one of
    // this plan) is reused: the same second robber in every render of the story, never drawn again.
    const earlier = ctx.cast.characters.find((x) => x.key !== key && bare(x.key).startsWith(`${stem}-`) && /^\d+$/.test(bare(x.key).slice(stem.length + 1)) && !plan.characters.some((p) => p.key === x.key) && !req.characters.has(x.key) && !req.extras.some((e) => e.key === x.key));
    if (earlier) {
      const m: CastPlanCharacter = { key: earlier.key, name: earlier.name, basis: earlier.basis, reuse: true, description: earlier.description, costume: c.costume, features: '', role: c.role, genericFigure: null, ...plays };
      req.extras.push(m);
      req.groups.set(m.group!, [key, m.key]);
      castPlan.characters.push(m);
      room--;
      notes.push(`${doubled}: "${m.key}" (${m.name}), the second member an earlier render drew, plays the repeats (one drawing per person)`);
      continue;
    }
    let n = 2;
    while (known(nth(n)) && n < 99) n++;
    // One single person of the group in the first's clothes (another shade), with another build, face and age: never the
    // first's own marks (its build, its hair), which would draw a twin.
    // Only the writing goes out of those words (KI-978): the first's cap keeps its plain badge, and so does theirs.
    const said = {
      description: plainWords(c.description, 'person').text,
      costume: plainWords(c.costume).text || plainClothes(undefined, v.periodCostume),
    };
    const who = { name: group.spec.name, role: c.role, subjectKey: group.key, basis: c.basis };
    const first = { key: bare(key), ...who, ...said, features: '' };
    const two = splitGroup(first, 2, v.periodCostume, coherentGroups(v), false, true)[1]!;
    const m: CastPlanCharacter = { ...two, key: nth(n), ...plays };
    const problem = characterProblem({ key: m.key, name: m.name, description: m.description, role: m.role, basis: m.basis, genericFigure: m.genericFigure, subjectKey: m.subjectKey, costume: m.costume, features: m.features }, group.spec, true);
    if (problem) {
      notes.push(`${doubled}: a second member "${m.key}" refused (${problem}); its repeats are left out`);
      continue;
    }
    req.characters.set(m.key, needOfPlanCharacter(m));
    req.extras.push(m);
    req.groups.set(m.group!, [key, m.key]);
    castPlan.characters.push(m);
    room--;
    notes.push(`${doubled}: new character "${m.key}" (${m.name}) drawn as a second member of ${group.spec.name} to play the repeats (one drawing per person)`);
  }
  // The poses each second member is drawn in: those its repeats (and any actor cast as it) are staged in most, at most
  // SECOND_MEMBER_POSES; a repeat in another pose keeps the one before (stageFromChoreography).
  const pairs = req.extras.filter(isSecondMember);
  if (!pairs.length) return;
  const memberFor = new Map(pairs.map((m) => [m.group!.slice(PAIR.length), m.key]));
  const members = new Set(pairs.map((m) => m.key));
  const counts = new Map<string, Map<string, number>>();
  for (const scene of scenes) {
    const seen = new Map<string, number>();
    for (const a of scene.actors) {
      const k = (seen.get(a.character) ?? 0) + 1;
      seen.set(a.character, k);
      const member = members.has(a.character) ? a.character : k >= 2 ? memberFor.get(a.character) : undefined;
      if (!member) continue;
      const c = counts.get(member) ?? new Map<string, number>();
      // A pose the member's library drawing already has costs nothing and is never capped.
      const own = ctx.cast.characters.find((x) => x.key === member)?.poses ?? [];
      for (const pose of new Set(a.poses.map((x) => x.pose))) if (pose !== 'neutral' && !own.includes(pose)) c.set(pose, (c.get(pose) ?? 0) + 1);
      counts.set(member, c);
    }
  }
  req.memberPoses = new Map(pairs.map((m) => [m.key, new Set([...(counts.get(m.key) ?? [])].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, SECOND_MEMBER_POSES).map(([pose]) => pose))]));
}

// ── Poses staged but not asked for ──────────────────────────────────────────

/** The note of a pose a scene stages that nobody is drawn in (the report counts them), and of one asked for for it. */
export const UNKNOWN_POSE_NOTE = 'is neither in the library nor a checked request';
export const STAGED_POSE_NOTE = 'staged but not asked for: added';

/**
 * KI-978 (SURFACE-M1): every pose the scenes stage a person in is a request, whether or not the answer listed it. The
 * choreographer is told of walk, point, think and shocked as poses to use, and where its answer staged one without
 * ordering it the pose was dropped and the person stood still. Story 1's fourth render lost 35 poses in 21 of its 107
 * scenes, refused for a word or never ordered. A core pose needs no words of its own; another takes the words it was
 * ordered with for somebody else in the render, so "swing-hammer" is the same pose for both robbers. Never for the
 * presenter, for a person the video never shows, for a key nobody has or for a group's (its members stand in their
 * base drawings), nor for anyone the scene will leave out; a second member keeps to the poses chosen for it
 * (secondMembersOf). Each is one more picture, under the render's own ceiling as every picture is.
 */
export function askForStagedPoses(
  scenes: readonly SceneOutput[],
  requested: RequestedCast,
  ctx: Pick<PlanContext, 'shots' | 'subjects' | 'cast' | 'plan'> & { guide?: PlanGuide | null },
  notes: string[],
): void {
  if (!stagingRules(ctx.guide?.profile)) return;
  const v = planPolicy(ctx);
  const hidden = unseenOf(ctx.plan);
  const subjects = new Map(ctx.subjects.map((s) => [s.key, s]));
  const castPlan = { characters: [...(ctx.plan?.characters ?? []), ...requested.extras] };
  const words = new Map<string, string>();
  for (const p of requested.poses.values()) if (p.description && !words.has(p.pose)) words.set(p.pose, p.description);
  const actors = scenes.flatMap((s) => s.actors.map((a) => ({ ...a, shotKey: s.shotKey })));
  for (const { shotKey, character, subjectKey, poses } of actors) {
    // An actor the scene will leave out (KI-793: they play none of the shot's people) is staged in no pose.
    const shot = ctx.shots.find((s) => s.key === shotKey);
    if (!shot || strangerTo(shotPeopleOf(shot, subjects, ctx.plan, v), castPlan, character)) continue;
    const held = ctx.cast.characters.find((c) => c.key === character);
    const asked = requested.characters.get(character);
    const chosen = requested.memberPoses?.get(character);
    if ((!held && !asked) || requested.groups.has(character)) continue;
    if (hidden.characters.has(character) || (subjectKey && hidden.subjects.has(subjectKey))) continue;
    if (isPresenter(v, bareKey(ctx.cast.keys, character), held?.name, asked?.spec.name)) continue;
    for (const { pose } of poses) {
      const key = `${character}/${pose}`;
      if (pose === 'neutral' || pose === 'base' || !PoseKey.safeParse(pose).success) continue;
      if (held?.poses.includes(pose) || requested.poses.has(key) || (chosen && !chosen.has(pose))) continue;
      const description = pose in CAST_POSE_DESCRIPTIONS ? null : (words.get(pose) ?? null);
      requested.poses.set(key, { kind: 'pose', key, character, pose, description });
      notes.push(`pose "${key}" ${STAGED_POSE_NOTE}`);
    }
  }
}

/**
 * What became of the poses a render's scenes stage (KI-978), for its report: how many were added, how many refused and
 * how many a scene still lost, so a pose is never lost without a word. Null where nothing of the kind happened.
 */
export function posesTold(notes: readonly string[], scenes: readonly Pick<PlannedScene, 'notes'>[]): string | null {
  const said = [...new Set(notes)];
  const added = said.filter((n) => n.endsWith(STAGED_POSE_NOTE)).length;
  const refused = said.filter((n) => /^new pose ".*" refused:/.test(n)).length;
  const lost = scenes.reduce((n, s) => n + s.notes.filter((x) => x.includes(UNKNOWN_POSE_NOTE)).length, 0);
  if (!added && !refused && !lost) return null;
  const became = [`${added} staged but not asked for were added`, `${refused} refused`];
  return `poses: ${became.join(', ')}, ${lost} dropped for want of a drawing`;
}

/**
 * What became of the repeats of a person staged twice in a scene (GROUP-1, KI-834), as the render's scenes noted it:
 * played by a second member drawn in this render, or left out with no other member to play them (STAGE-1). Information
 * only: a repeat left out loses a person the choreographer staged, never a drawing twice.
 */
export function groupsCheck(planned: readonly Pick<PlannedScene, 'id' | 'notes'>[]): { name: 'groups'; ok: boolean; detail: string } {
  const left = planned.filter((p) => p.notes.some((n) => n.includes(LEFT_OUT_NOTE)));
  const second = planned.filter((p) => p.notes.some((n) => n.includes(SECOND_MEMBER_NOTE)));
  const undrawn = planned.filter((p) => p.notes.some((n) => n.includes(UNDRAWN_POSE_NOTE)));
  const ids = (xs: typeof planned) => `${xs.slice(0, 12).map((x) => x.id).join(', ')}${xs.length > 12 ? `, … (${xs.length - 12} more)` : ''}`;
  return {
    name: 'groups',
    ok: left.length === 0,
    detail: `${second.length} scene(s) where a second member drawn in this render plays a repeat${second.length ? ` (${ids(second)})` : ''}${undrawn.length ? `, ${undrawn.length} of them with a pose it is not drawn in (${ids(undrawn)})` : ''}; ${left.length} scene(s) where a repeat with no other member was left out${left.length ? ` (${ids(left)})` : ''}`,
  };
}

export { PRESENTER_NEVER_PAINTED };

/**
 * How many people the choreographer may add to the art director's plan in one render where every shot shows people
 * (SW-031): each is a paid picture (a generic person cost about US$0.002 in story 1's third render, and its asset QA).
 * PILOT-FIX-6 (KI-649): one for every SHOTS_PER_EXTRA_PERSON choreographed shots, at least EXTRA_PEOPLE_MIN and at
 * most EXTRA_PEOPLE_MAX. A flat two served a sample of a minute; story 1 (107 shots, 7:54) had used both before its
 * courtroom, and the choreographer wrote the judges, the clerk and the prosecutor under keys nobody had (all dropped).
 */
export const EXTRA_PEOPLE_MIN = 2;
export const EXTRA_PEOPLE_MAX = 6;
export const SHOTS_PER_EXTRA_PERSON = 25;

/** The most people one render may add, by its choreographed shots: ceil(shots / 25), at least 2 and at most 6. */
export const extraPeopleOf = (choreographedShots: number): number => clamp(Math.ceil(choreographedShots / SHOTS_PER_EXTRA_PERSON), EXTRA_PEOPLE_MIN, EXTRA_PEOPLE_MAX);

/**
 * At most this many cast keys are named in a cast check's reason: the brief lists the whole cast, and the reason stays
 * whole within the 500 characters a fix the Judge sends back to a later render keeps.
 */
export const CAST_KEYS_SHOWN = 6;

/**
 * The cast keys a shot may give its actors, for the cast check's reason (PILOT-FIX-6, KI-649): the plan's people who
 * play the shot's own subjects first (those cast for them, then those who also play them: KI-793), then its people
 * for no subject and the render's extra people (the onlookers, tellers and clerks a shot may use). Never the
 * presenter, never another subject's person (a robber does not sit as a judge), never one the render could not draw
 * (`missing`: story 1's own court people had failed the asset QA, so naming them would only send the shot back to
 * nobody); at most CAST_KEYS_SHOWN.
 */
export function castKeysFor(shot: Pick<ShotInput, 'subjects'> | undefined, plan: CastPlan | null | undefined, extras: readonly CastPlanCharacter[], missing: ReadonlySet<string>, v: Pick<VisualPolicy, 'presenter'>): string[] {
  const own = new Set((shot?.subjects ?? []).map((x) => x.subjectKey));
  const people = [...(plan?.characters ?? []), ...extras].filter((c) => !missing.has(c.key) && !isPresenter(v, c.key, c.name));
  const ranked = [...people.filter((c) => c.subjectKey !== null && own.has(c.subjectKey)), ...people.filter((c) => c.alsoPlays?.some((k) => own.has(k))), ...people.filter((c) => !subjectsPlayed(c).length)];
  return [...new Set(ranked.map((c) => c.key))].slice(0, CAST_KEYS_SHOWN);
}

/** The library index a story scene's prompts and checks see: never the channel's presenter (it has its own segments). */
export function storyCast(cast: CastIndex, v: Pick<VisualPolicy, 'presenter'>): CastIndex {
  return v.presenter ? { ...cast, characters: cast.characters.filter((c) => !isPresenter(v, c.key, c.name)) } : cast;
}

/**
 * Why a requested character may not be made (null: it may). `staged` (a channel with staging rules, KI-978): a group is
 * known by its name's noun (the library's own rule), and only words that would still draw writing are refused.
 */
export function characterProblem(c: NewCharacterOutput, subject: ContinuitySpec | undefined, staged = false): string | null {
  const parsed = CastCharacterSpec.safeParse({ ...c, genericFigure: c.genericFigure ?? undefined });
  if (!parsed.success) return parsed.error.issues[0]?.message ?? 'invalid';
  if (!staged && isGroup(c)) return ONE_PERSON;
  if (subject?.castKind === 'REAL_PERSON' && c.basis !== 'REAL_LABELLED') return `${subject.name} is a real person: only a REAL_LABELLED generic figure, never a likeness`;
  if (c.basis === 'REAL_LABELLED') {
    const named = nameWordsIn(c.name, c.genericFigure ?? '');
    if (named.length) return `the generic figure names the person (${named.join(', ')})`;
  }
  if (subject && isFictional(subject) && c.basis !== 'FICTION') return `${subject.name} is fiction: its character is FICTION`;
  const written = (x: string, of: WordsOf) => (staged ? plainWords(x, of).cut.length > 0 : TEXT_WORDS.test(x));
  const said = [c.description, c.genericFigure ?? '', c.features];
  if (written(c.costume, 'thing') || said.some((x) => written(x, 'person'))) {
    return 'its description would put text into the sprite';
  }
  return null;
}

/**
 * One scene of a choreography as stage params, or the reasons it cannot be
 * used. Elements that reference unknown cast, poses or words are dropped and
 * noted; rules are enforced; the result is validated against the stage's
 * schema and stageIssues().
 */
/**
 * The other members of a character's group a scene may cast instead of it (STAGE-1), in order: those its group was
 * split into (`groups`), then the keys that differ from it only in the trailing member number ("crews-1" → "crews-2"),
 * each only where `known` (in the library or this render's requests).
 */
export function otherMemberOf(key: string, known: (key: string) => boolean, groups: ReadonlyMap<string, readonly string[]>, keys?: StoryKeys | null): string[] {
  const out: string[] = [];
  for (const members of groups.values()) if (members.includes(key)) out.push(...members);
  // The member number is read before the story's tag where its keys end in one (KI-895).
  const numbered = /^(.+)-(\d+)$/.exec(bareKey(keys, key));
  if (numbered) for (let n = 1; n <= 9; n++) out.push(ownKey(keys, `${numbered[1]}-${n}`));
  return [...new Set(out)].filter((k) => k !== key && known(k));
}

/** A pose this render asked for one member, asked for the member playing the second of them (STAGE-1). */
export function borrowedPose(asked: Extract<CastNeed, { kind: 'pose' }> | undefined, character: string): Extract<CastNeed, { kind: 'pose' }> | undefined {
  return asked ? { ...asked, key: `${character}/${asked.pose}`, character } : undefined;
}

export function stageFromChoreography(
  answered: SceneOutput,
  shot: ShotInput,
  ctx: Pick<PlanContext, 'subjects' | 'words' | 'cast'> & { plan?: PlanContext['plan']; guide?: PlanGuide | null; dangers?: ReadonlySet<string> },
  requested: RequestedCast,
): { ok: true; params: RenderStageParams; needs: CastNeed[]; notes: string[]; unknown: UnknownActor[]; danger?: SceneDanger; handlers?: string[]; named?: string[] } | { ok: false; reasons: string[]; notes: string[]; unknown: UnknownActor[] } {
  const notes: string[] = [];
  const needs = new Map<string, CastNeed>();
  // KEYGUARD-1 (KI-895): every person, place and thing the answer names is the story's own before it is looked up: an
  // answer that says "the-judge" (a fixes round, one read back after a resume) means this story's judge, and nobody is
  // dropped as unknown for it, nor found in another story's row. No story keys: the answer as it is.
  const scene = ownScene(ctx.cast.keys, answered);
  // The actors dropped because their character is neither in the library nor a checked request (KI-649).
  const unknown: UnknownActor[] = [];
  const v = planPolicy(ctx);
  const everyScene = guideInEveryScene(v);
  const clock = new WordClock(ctx.words, shot);
  const sceneMs = clock.sceneMs;
  const subjects = new Map(ctx.subjects.map((s) => [s.key, s]));
  const indexChar = (key: string) => ctx.cast.characters.find((c) => c.key === key);
  const at = (id: string, what: string): number | null => {
    const t = clock.start(id);
    if (t === null) notes.push(`${what}: word "${id}" is not heard over ${shot.key}; dropped`);
    return t;
  };

  // The set.
  let background: string | undefined;
  if (scene.set) {
    if (ctx.cast.sets.some((s) => s.key === scene.set)) background = spritePath.set(scene.set);
    else if (requested.sets.has(scene.set)) {
      background = spritePath.set(scene.set);
      needs.set(`set:${scene.set}`, requested.sets.get(scene.set)!);
    } else notes.push(`set "${scene.set}" is neither in the library nor a checked request: a plain colour instead`);
  }

  // Actors.
  // An ABSENCE shot ("the record shows no people here") never shows the people of the record, but the viewer's
  // guide (a FICTION character) may stand in it and react: an empty room for seconds is what made the cartoon dead.
  // A channel without a character in every scene stages no stand-in: its ABSENCE shot shows the place alone.
  const absence = shot.spec.uncertaintyDevice === 'ABSENCE';
  // People in every shot (SW-031): an absence is told through the people around it, so they stay.
  const rules = stagingRules(ctx.guide?.profile);
  const withPeople = !!rules?.people && !everyScene;
  const isGuide = (key: string) => (indexChar(key)?.basis ?? requested.characters.get(key)?.spec.basis) === 'FICTION';
  // The presenter (drawn from its own master, in its own segments) is never cast in a story scene, whatever the presence.
  const presenterActor = (a: SceneOutput['actors'][number]) => isPresenter(v, bareKey(ctx.cast.keys, a.character), indexChar(a.character)?.name, requested.characters.get(a.character)?.spec.name) || presenterSubject(v, a.subjectKey ? subjects.get(a.subjectKey) : undefined);
  const onStage = v.presenter ? scene.actors.filter((a) => !presenterActor(a)) : scene.actors;
  if (onStage.length < scene.actors.length) notes.push(`${scene.actors.length - onStage.length} actor(s) of the channel's presenter removed: the presenter appears only in its own segments${ctx.guide?.profile.visual.narrator ? ' and as the narrator in his corner of the story scenes, never as a character in them' : ''}`);
  const cast = absence && !withPeople ? (everyScene ? onStage.filter((a) => isGuide(a.character)) : []) : onStage;
  if (absence && cast.length < onStage.length) notes.push(`${shot.key} is an ABSENCE shot: ${onStage.length - cast.length} actor(s) of the record removed (${everyScene ? 'only the guide may stand in it' : 'nobody stands in it on this channel'})`);
  const placed: { actor: RuledActor; standing: Standing }[] = [];
  // A group character is played by its single members, side by side (one person per sprite).
  const expanded = cast.flatMap((a) => {
    const members = requested.groups.get(a.character);
    if (!members?.length) return [a];
    notes.push(`actor "${a.id}": the group "${a.character}" is played by ${members.length} single characters`);
    return members.map((m, k) => ({ ...a, id: `${a.id}-${k + 1}`.slice(0, 64), character: m, x: a.x + (k - (members.length - 1) / 2) * 0.16, talk: k === 0 ? a.talk : [], hops: k === 0 ? a.hops : [], poses: a.poses.filter((p) => p.pose === 'neutral') }));
  });
  // One drawing per person on stage (STAGE-1): story 1's fourth render showed the same crew member twice, side by side,
  // in 52 of its 107 scenes. A character asked for again in a scene is played by another member of its group (the
  // crews' "-1" → "-2") not yet on stage, with the poses asked for the first where they are this render's requests;
  // with no other member it is left out (noted).
  const cast_ = new Set<string>();
  const knownKey = (key: string) => !!indexChar(key) || requested.characters.has(key);
  // A person the video never shows (KI-728, SW-058): an actor playing them, or wearing a drawing kept off screen for them.
  const hidden = unseenOf(ctx.plan);
  // A person of the cast stands only in the shots of the subjects they play (KI-793): one who plays none of the shot's
  // people is dropped, and the cast check sends the shot back with the keys it may use. A channel without staging
  // rules keeps its scenes as they were.
  const people = rules ? shotPeopleOf(shot, subjects, ctx.plan, v) : null;
  // The plan's people and the render's added ones (a second member plays its group, GROUP-1; an extra plays no one).
  const castPlan = ctx.plan ? { characters: [...ctx.plan.characters, ...requested.extras] } : ctx.plan;
  const second = new Set(requested.extras.filter(isSecondMember).map((m) => m.key));
  for (const [i, staged] of expanded.entries()) {
    if ((staged.subjectKey && hidden.subjects.has(staged.subjectKey)) || hidden.characters.has(staged.character)) {
      const who = ctx.plan?.unseen?.find((u) => u.subjectKey === staged.subjectKey || u.characters.includes(staged.character));
      notes.push(`actor "${staged.id}": ${who ? `${who.name} (${who.subjectKey})` : `"${staged.character}"`} is never shown in this video; dropped`);
      continue;
    }
    const stranger = strangerTo(people, castPlan, staged.character);
    if (stranger) {
      notes.push(`actor "${staged.id}": "${staged.character}" plays ${stranger.join(', ')}, ${people!.size ? `none of ${shot.key}'s people (${[...people!].join(', ')})` : `and ${shot.key} shows no one of the story (only people who play no one stand in it)`}; dropped`);
      unknown.push({ actor: staged.id, character: staged.character, plays: stranger });
      continue;
    }
    let a = staged;
    let borrowedFrom: string | null = null;
    if (cast_.has(a.character)) {
      // Another member off stage that is one of the shot's people (never a member cast for another subject).
      const other = otherMemberOf(a.character, knownKey, requested.groups, ctx.cast.keys).find((k) => !cast_.has(k) && !strangerTo(people, castPlan, k));
      if (!other) {
        notes.push(`actor "${a.id}": "${a.character}" is already on stage and ${LEFT_OUT_NOTE} (never the same drawing twice in a scene)`);
        continue;
      }
      notes.push(`actor "${a.id}": "${a.character}" is already on stage: played by "${other}"${second.has(other) ? `, ${SECOND_MEMBER_NOTE}` : ''} (never the same drawing twice in a scene)`);
      borrowedFrom = a.character;
      a = { ...a, character: other };
    }
    const known = indexChar(a.character);
    const req = requested.characters.get(a.character);
    if (!known && !req) {
      notes.push(`actor "${a.id}": no character "${a.character}" in the library or the checked requests; dropped`);
      unknown.push({ actor: a.id, character: a.character });
      continue;
    }
    const name = known?.name ?? req!.spec.name;
    const basis = known?.basis ?? req!.spec.basis;
    const subject = a.subjectKey ? subjects.get(a.subjectKey)?.spec : undefined;
    const standing = standingOf(subject, basis);
    if (standing === 'real-person' && basis !== 'REAL_LABELLED') {
      notes.push(`actor "${a.id}": ${subject?.name ?? name} is a real person, played only by a labelled generic figure (REAL_LABELLED); dropped`);
      continue;
    }
    if (req) needs.set(`character:${a.character}`, req);
    const poses = [{ atMs: 0, sprite: spritePath.base(a.character) }];
    for (const p of a.poses) {
      const t = at(p.at, `actor "${a.id}" pose ${p.pose}`);
      if (t === null) continue;
      const has = p.pose === 'neutral' || known?.poses.includes(p.pose);
      // A second member (GROUP-1) is drawn in the poses its first is staged in: the first's library pose too.
      const firsts = borrowedFrom && second.has(a.character) && !has && indexChar(borrowedFrom)?.poses.includes(p.pose) ? { kind: 'pose' as const, key: `${a.character}/${p.pose}`, character: a.character, pose: p.pose, description: null } : undefined;
      const asked = requested.poses.get(`${a.character}/${p.pose}`) ?? (borrowedFrom && !has ? (borrowedPose(requested.poses.get(`${borrowedFrom}/${p.pose}`), a.character) ?? firsts) : undefined);
      const chosen = second.has(a.character) ? requested.memberPoses?.get(a.character) : undefined;
      if (asked && chosen && !chosen.has(p.pose)) {
        notes.push(`actor "${a.id}": pose "${p.pose}" ${UNDRAWN_POSE_NOTE} "${a.character}" (drawn in the ${SECOND_MEMBER_POSES} poses its repeats use most); dropped`);
        continue;
      }
      if (!has && !asked) {
        notes.push(`actor "${a.id}": pose "${p.pose}" ${UNKNOWN_POSE_NOTE}; dropped`);
        continue;
      }
      if (asked) needs.set(`pose:${asked.key}`, asked);
      poses.push({ atMs: t, sprite: spritePath.pose(a.character, p.pose) });
    }
    const enter = clock.start(a.enter.at) ?? 0;
    const exitAt = a.exit ? clock.start(a.exit.at) : null;
    const talk = mergeRanges(
      a.talk.flatMap((r): [number, number][] => {
        const s = clock.start(r.from);
        const e = clock.end(r.to);
        return s === null || e === null ? [] : [[s, e]];
      }),
    );
    const hops = [...new Set(a.hops.map((h) => clock.start(typeof h === 'string' ? h : h.at)).filter((t): t is number => t !== null))].sort((x, y) => x - y);
    const label = standing === 'real-person' ? name.slice(0, 60) : known?.nameLabel ? name.slice(0, 60) : undefined;
    cast_.add(a.character);
    placed.push({
      standing,
      actor: {
        id: `a${i + 1}`,
        poses: strictlyAscending(poses).slice(0, RENDER_LIMITS.stage.maxPoses),
        x: round3(clamp(a.x, ACTOR_SAFE_X[0], ACTOR_SAFE_X[1])),
        y: FLOOR_Y,
        height: round3(clamp(a.height, 0.25, 0.9)),
        ...(a.sizeGag ? { sizeGag: true } : {}),
        enter: { atMs: enter, from: a.enter.from },
        ...(a.exit && exitAt !== null && exitAt > enter ? { exit: { atMs: exitAt, to: a.exit.to } } : {}),
        ...(a.flip ? { flip: true } : {}),
        hops: hops.slice(0, RENDER_LIMITS.stage.maxKeys),
        talk: talk.slice(0, RENDER_LIMITS.stage.maxKeys),
        zIndex: 10 + i,
        ...(label ? { label } : {}),
      },
    });
  }
  // A character on stage in every scene of any length (a channel whose presence is every-scene): when the choreography
  // put nobody there, the viewer's guide (the video's FICTION character) stands at the side and reacts. Real people
  // are never added this way.
  const guide = everyScene ? guideOf(ctx, requested) : null;
  if (!placed.length && guide && sceneMs >= GUIDE_MIN_SCENE_MS) {
    const req = requested.characters.get(guide);
    if (req) needs.set(`character:${guide}`, req);
    placed.push({ standing: 'fiction', actor: { id: 'guide', poses: [{ atMs: 0, sprite: spritePath.base(guide) }], x: 0.74, y: FLOOR_Y, height: 0.55, enter: { atMs: 0, from: 'right' }, flip: true, hops: [Math.round(sceneMs * 0.45)], talk: [], zIndex: 10 } });
    notes.push(`nobody on stage: the guide "${guide}" stands in and reacts`);
  }
  // Fiction never interacts with real people: kept apart, and not acting out words beside them.
  const reals = placed.filter((p) => p.standing.startsWith('real'));
  if (reals.length) {
    for (const f of placed.filter((p) => p.standing === 'fiction')) {
      const near = reals.find((r) => Math.abs(r.actor.x - f.actor.x) < 0.3);
      if (near) {
        f.actor.x = near.actor.x < 0.5 ? 0.85 : 0.15;
        notes.push(`actor "${f.actor.id}" (fiction) moved away from a real person: fiction only observes or stands near`);
      }
      if (f.actor.talk.length) {
        f.actor.talk = [];
        notes.push(`actor "${f.actor.id}" (fiction) does not act out words while a real person is on stage`);
      }
    }
  }

  // Props.
  const props: StageProp[] = [];
  // Those that are large objects (by the staging's own name for each), set on the floor once the scene's thought
  // bubbles are known: a thing pictured in one is not.
  const large = new Map<string, string>();
  // One particular thing's drawing is never another thing of its kind (KIND-1, KI-838): where the shot names one it
  // cannot be (the police's helicopters, never the robbers'), the drawing of the one it names stands in (the plan's,
  // the library's, this render's requests), else one of the kind that is no particular thing, else the prop is left out.
  const things = storyThings(ctx.subjects);
  const drawings = [...(ctx.plan?.props ?? []), ...ctx.cast.props, ...[...requested.props.values()].map((r) => ({ key: r.key, name: r.spec.name, description: r.spec.description }))];
  const heard = wordsOver(ctx.words, shot)
    .map((w) => w.text)
    .join(' ');
  for (const [i, asked] of scene.props.entries()) {
    let p = asked;
    const drawing = drawings.find((d) => d.key === p.prop);
    const own = drawing ? drawingThing(drawing, things) : null;
    const wrong = own ? wrongThing(own, heard, seenOf(shot), things) : null;
    if (own && wrong) {
      const not = `"${p.prop}" is ${own.name}, not ${wrong.meant ? wrong.meant.name : `the thing "${wrong.phrase}" names`}`;
      const stand = standInFor(wrong, own, drawings, things);
      if (!stand) {
        notes.push(`prop "${p.id}" ${KIND_LEFT_OUT_NOTE}: ${not}, and no drawing of that one can stand in (KIND-1)`);
        continue;
      }
      notes.push(`prop "${p.id}": "${stand}" ${KIND_STAND_IN_NOTE}: ${not} (KIND-1)`);
      p = { ...p, prop: stand };
    }
    const known = ctx.cast.props.some((x) => x.key === p.prop);
    const req = requested.props.get(p.prop);
    if (!known && !req) {
      notes.push(`prop "${p.id}": no prop "${p.prop}" in the library or the checked requests; dropped`);
      continue;
    }
    // With staging rules a thing of the checked plan is not judged again (KI-981, SURFACE-3): its "window grille" was
    // drawn and paid for, and dropped here for its key's first word. Any other is judged by the noun of its own name.
    const checked = ctx.plan?.props.some((x) => x.key === p.prop);
    const name = drawings.find((d) => d.key === p.prop)?.name ?? bareKey(ctx.cast.keys, p.prop);
    if (rules ? !checked && notAThing(name) === 'PLACE' : FIXTURE.test(p.prop)) {
      notes.push(`prop "${p.id}": "${p.prop}" is part of a place (it belongs in the set): dropped`);
      continue;
    }
    const off = RENDER_LIMITS.stage.offFrame;
    const keys = strictlyAscending(
      p.keys.flatMap((k) => {
        const t = at(k.at, `prop "${p.id}" key`);
        return t === null ? [] : [{ atMs: t, x: round3(clamp(k.x, -off, 1 + off)), y: round3(clamp(k.y, -off, 1 + off)), rotation: Math.round(clamp(k.rotation, -720, 720)) }];
      }),
    );
    if (!keys.length) {
      notes.push(`prop "${p.id}": none of its keys is on a heard word; dropped`);
      continue;
    }
    if (req) needs.set(`prop:${p.prop}`, req);
    // Its size is the art director's, against a person (the choreographer's guess made pipes the size of heads). A
    // vehicle or another large object (PILOT-FIX-5a) is its kind's size under its own cap: the plan's, else (no plan,
    // the cut-out cartoon without a guide) by what the library or the request calls it.
    const planned = ctx.plan?.props.find((x) => x.key === p.prop);
    const lib = ctx.cast.props.find((x) => x.key === p.prop);
    const words = [lib?.name, lib?.description, req?.spec.name, req?.spec.description];
    const kind = !planned && cartoonWithoutGuide(v) ? realSizeOf(...words) : null;
    const big = planned ? !!planned.large : !!kind?.large;
    const height = planned ? round3(clamp(planned.sizeVsPerson * PERSON_HEIGHT, 0.02, big ? MAX_LARGE_PROP_HEIGHT : MAX_PROP_HEIGHT)) : kind ? round3(clamp(kind.size * PERSON_HEIGHT, 0.02, MAX_LARGE_PROP_HEIGHT)) : round3(clamp(p.height, 0.03, MAX_PROP_HEIGHT));
    const prop: StageProp = { id: `p${i + 1}`, sprite: spritePath.prop(p.prop), height, keys, arc: Math.round(clamp(p.arc, 0, 400)), landing: p.landing, zIndex: 30 + i, placement: p.placement ?? 'rests' };
    if (big) large.set(prop.id, p.id);
    props.push(prop);
  }

  // Pops (comic text is drawn by the renderer, never painted into a sprite).
  const pops: StagePop[] = [];
  for (const p of scene.pops) {
    // The fiction and illustration labels are code's (one, in the corner): a pop repeating them is dropped.
    if (LABEL_POP.test(p.text)) {
      notes.push(`pop "${p.text}" dropped: it repeats a label code adds`);
      continue;
    }
    const t = at(p.at, `pop "${p.text}"`);
    if (t === null) continue;
    const until = p.until ? clock.end(p.until) : null;
    pops.push({
      atMs: t,
      ...(until !== null && until > t ? { untilMs: until } : {}),
      // Inside the safe area: a camera punch-in crops the frame's edges, and the captions sit at the bottom.
      x: round3(clamp(p.x, ...popRange(p.text, clamp(p.size, 40, 240)))),
      y: round3(clamp(p.y, POP_SAFE.y[0], POP_SAFE.y[1])),
      text: p.text,
      size: Math.round(clamp(p.size, 40, 240)),
      colour: hex(p.colour, POP_COLOUR),
      rotation: Math.round(clamp(p.rotation, -30, 30)),
    });
  }

  // Shapes.
  const shapes: StageShape[] = scene.shapes.map((s, i) => {
    const appear = s.at ? (clock.start(s.at) ?? 0) : 0;
    const until = s.until ? clock.end(s.until) : null;
    return {
      id: `s${i + 1}`,
      kind: s.kind,
      x: round3(clamp(s.x, -0.2, 1.2)),
      y: round3(clamp(s.y, -0.2, 1.2)),
      w: round3(clamp(s.w, 0, 1)),
      h: round3(clamp(s.h, 0, 1)),
      ...(s.fill ? { fill: hex(s.fill, '#ffffff') } : {}),
      atMs: appear,
      ...(until !== null && until > appear ? { untilMs: until } : {}),
      rotationKeys: [],
      zIndex: 5 + i,
    };
  });

  // No blank cards: a big rectangle or ellipse is a placeholder for something the stage cannot draw (a page, a
  // legend, a panel over the water); a bubble must be small and hold a pop or a prop. Those are dropped.
  const inside = (sh: StageShape, x: number, y: number) => Math.abs(x - sh.x) <= sh.w / 2 && Math.abs(y - sh.y) <= sh.h / 2;
  const shapesKept = shapes.filter((sh) => {
    const area = sh.w * sh.h;
    const why =
      (sh.kind === 'rect' || sh.kind === 'ellipse') && area > MAX_CARD_AREA
        ? `a ${sh.kind} covering ${Math.round(area * 100)}% of the frame (a blank card)`
        : sh.kind === 'bubble' && area > MAX_BUBBLE_AREA
          ? `a bubble covering ${Math.round(area * 100)}% of the frame`
          : sh.kind === 'bubble' && !pops.some((p) => inside(sh, p.x, p.y)) && !props.some((p) => p.keys.some((k) => inside(sh, k.x, k.y)))
            ? 'an empty bubble'
            : null;
    if (why) notes.push(`shape "${sh.id}" dropped: ${why}`);
    return !why;
  });
  shapes.length = 0;
  shapes.push(...shapesKept);

  // Camera: a still start, then the beats on their words.
  const beats = scene.camera.flatMap((c) => {
    const t = at(c.at, 'camera beat');
    return t === null || t === 0 ? [] : [cameraKey(t, c.zoom, c.x, c.y, c.ease)];
  });
  const first = scene.camera.find((c) => clock.start(c.at) === 0);
  const keys = strictlyAscending([first ? cameraKey(0, first.zoom, first.x, first.y, 'snap') : cameraKey(0, 1, 0, 0, 'snap'), ...beats]).slice(0, RENDER_LIMITS.stage.maxKeys);

  // The staging rules (floor line, heights, max 4, spacing, facing the action).
  const actors = applyStagingRules(
    placed.map((p) => p.actor),
    notes,
  );
  // A person of the story from the first frame (STAGE-1): story 1's fourth render opened 25 scenes on an empty set for a
  // third of a second or more (one for two seconds), and the look judge marked six of them EMPTY. Where every shot shows
  // people, the first of them to come on comes on at the cut, from the side it was given.
  if (withPeople && actors.length && !actors.some((a) => a.enter.atMs === 0)) {
    const first = actors.reduce((m, a) => (a.enter.atMs < m.enter.atMs ? a : m));
    notes.push(`actor "${first.id}" comes on at the scene's start (was ${first.enter.atMs} ms): never an empty set at the cut`);
    first.enter = { ...first.enter, atMs: 0 };
  }
  // A thought bubble needs a thinker (the cut-out cartoon without a guide): in a scene with nobody it is not drawn, and
  // what it held stays as it is (the second live look test hung a "?" bubble in an empty chapel: "no speaker"). With
  // people on stage its tail trails to the head of the one nearest to it.
  if (cartoonWithoutGuide(v)) {
    const thought = thoughtBubbles(shapes, actors, notes);
    shapes.length = 0;
    shapes.push(...thought);
  }
  // A thing staged inside a thought bubble is the bubble's picture of it (KI-805): drawn in the bubble, at the bubble's
  // size, never set on the floor (a large one included: it was, and its bubble was then dropped as empty). What a
  // bubble left out for want of a thinker held is the thing itself, as staged.
  const pictures = picturesIn({ shapes, props });
  notes.push(...pictures.notes);
  props.length = 0;
  for (const prop of pictures.props) {
    // A large object rests on the floor behind the people (never thrown, dropped or carried); it may drive along it.
    // One staged in the air is left to the scene builder (KI-802, flight.ts): an aircraft under an open sky flies
    // there, and anything else is set back on the ground.
    const named = large.get(prop.id);
    if (named === undefined || pictured({ shapes }, prop)) {
      props.push(prop);
      continue;
    }
    notes.push(`prop "${named}": a large object at its real size (${prop.height} of the frame tall), ${flies(prop) ? 'staged in the air' : 'on the floor behind the people'}`);
    props.push(flies(prop) ? prop : onTheFloor(prop));
  }
  // What a bubble holds comes and goes with it (CUT-4): the thing appears once the bubble has opened, and a bubble
  // that still holds a thing at its end stays.
  const held = bubbleContents(shapes, props, sceneMs, notes);
  shapes.length = 0;
  shapes.push(...held.shapes);
  props.length = 0;
  props.push(...held.props);
  // Pops never print over each other ("A TAVERN" over "CREDIT: 1637 SATIRE"): a later one is moved below, else dropped.
  const separated = separatePops(pops, sceneMs, notes);
  pops.length = 0;
  pops.push(...separated);
  // No one calm beside a danger (THREAT-1, KI-835; danger.ts), where the channel has staging rules: a thing the
  // choreographer marks as one (or anywhere else in the render, unless marked not one here), or one its name calls a
  // bomb or an explosive, keeps everyone not handling it back from it, wary and facing it.
  let danger: SceneDanger | undefined;
  // Who handles a danger by the subject they play (DANGER-2, KI-850): story 1's "the bomb technicians" were played by a
  // task-force officer's drawing, whose own name and description say nothing of bombs. By the subject's name only (a
  // description may name whom its people wait for), and each member of a group that plays it.
  const handling = new Set(
    onStage.flatMap((a) => {
      const s = a.subjectKey ? subjects.get(a.subjectKey) : undefined;
      return s && HANDLER_WORDS.test(s.spec.name) ? [a.character, ...(requested.groups.get(a.character) ?? [])] : [];
    }),
  );
  const handlesBySubject = (key: string) => handling.has(key) || handling.has(ownKey(ctx.cast.keys, bareKey(ctx.cast.keys, key).replace(/-\d+$/, '')));
  const handlers = rules ? [...new Set(actors.flatMap((a) => personOf(a) ?? []))].filter(handlesBySubject).sort() : [];
  // Whom the shot needs (DANGER-4, KI-863), by the subject they play: its narration names them, or they speak in it; and
  // the channel's guide. Each member of a group that plays one.
  const heardHere = wordsOver(ctx.words, shot).map((w) => w.text);
  const speaking = new Set(shot.subjects.filter((x) => x.detail.speaks).map((x) => x.subjectKey));
  const needed = (a: SceneOutput['actors'][number]) => {
    if (isGuide(a.character)) return true;
    const s = a.subjectKey ? subjects.get(a.subjectKey) : undefined;
    return !!s && (speaking.has(s.key) || namedIn(heardHere, s.spec.name));
  };
  // A numbered member of someone the shot needs is needed too: the build reads that off a key's last number, which a
  // story's own key carries before its tag (KI-895), so each such member the render knows is named here.
  const numberedOf = (key: string) => (ctx.cast.keys?.guarded && !/-\d+$/.test(bareKey(ctx.cast.keys, key)) ? [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => numberedKey(ctx.cast.keys, key, n)).filter(knownKey) : []);
  const namedHere = rules ? [...new Set(onStage.flatMap((a) => (needed(a) ? [a.character, ...(requested.groups.get(a.character) ?? []), ...numberedOf(a.character)] : [])))].sort() : undefined;
  if (rules) {
    const marks = new Map(scene.props.map((x, i) => [`p${i + 1}`, x.danger]));
    const named = (key: string) => {
      const planned = ctx.plan?.props.find((x) => x.key === key);
      const lib = ctx.cast.props.find((x) => x.key === key);
      const req = requested.props.get(key)?.spec;
      return DANGER_WORDS.test([planned?.name, planned?.description, lib?.name, lib?.description, req?.name, req?.description].filter(Boolean).join(' ; '));
    };
    const handles = (key: string) => {
      const c = ctx.plan?.characters.find((x) => x.key === key);
      const lib = indexChar(key);
      const req = requested.characters.get(key)?.spec;
      return handlesBySubject(key) || HANDLER_WORDS.test([c?.name, c?.role, c?.description, lib?.name, lib?.description, req?.name, req?.role, req?.description].filter(Boolean).join(' ; '));
    };
    const posesOf = (key: string) => {
      const chosen = requested.memberPoses?.get(key);
      const asked = [...requested.poses.values()].filter((x) => x.character === key && (!chosen || chosen.has(x.pose))).map((x) => x.pose);
      return [...new Set([...(indexChar(key)?.poses ?? []), ...asked])];
    };
    const kept = keptFromDanger(
      { actors, props },
      {
        sceneMs,
        danger: (prop, key) => !pictured({ shapes }, prop) && marks.get(prop.id) !== false && (marks.get(prop.id) === true || !!ctx.dangers?.has(key) || named(key)),
        handler: handles,
        poses: posesOf,
        drawn: (key, pose) => !!indexChar(key)?.poses.includes(pose),
        safe: ACTOR_SAFE_X,
      },
    );
    if (kept.dangers.length) danger = { keys: kept.dangers, watchers: kept.watchers, moved: kept.moved.length, wary: kept.wary.length, shifted: kept.shifted.length };
    notes.push(...kept.notes);
    for (const key of kept.asked) {
      const asked = requested.poses.get(key);
      if (asked) needs.set(`pose:${asked.key}`, asked);
    }
    actors.splice(0, actors.length, ...kept.params.actors);
    props.splice(0, props.length, ...kept.params.props);
  }
  // A document shot is a character holding the paper (a pose drawn holding it): code no longer adds a loose sheet,
  // which stood upright on the table like a floating sign in every render.
  const document = routeOfShot(shot) === 'document';
  // The insert card (the cut-out cartoon without a guide): one object and nobody, and no set asked for: the object is
  // shown large in the middle of a sunburst (its size and place are code's, whatever the choreography wrote).
  const insert = cartoonWithoutGuide(v) && !withPeople && !scene.set && !actors.length && props.length === 1;
  if (insert) {
    const only = props[0]!;
    props[0] = insertProp(only.id, only.sprite, only.keys[0]!.atMs);
    notes.push(`an insert card: ${needOfPath(only.sprite)?.key ?? only.id} alone on a sunburst`);
  }
  // A shot without actors is never bare: at least one prop or pop (its device's), and the camera moves across it.
  let cameraKeys = keys;
  if (!actors.length && !props.length && !pops.length && rules?.pops !== false) {
    pops.push(...devicePops(deviceOf(shot), sceneMs));
    notes.push(`no actors, props or pops: the ${deviceOf(shot)} pops added (a shot is never a bare picture)`);
  }
  if (!actors.length && cameraKeys.length < 2) cameraKeys = insert ? cameraPush(sceneMs) : panAcross(sceneMs);
  const label = sceneLabel(shot, document && !shot.sourcedImage, honestyLabelsOf(ctx.guide?.profile) === 'spoken');
  // Dramatic light is drawn into the set: no tint over the stage. The cartoon without a guide grades the scene (a tint seen at a glance).
  const tint = dramaticLight(v) ? null : shotTint(shot, cartoonWithoutGuide(v));
  // The floor of the set its people stand on, as the staging named it (KI-781): the scene builder finds which it is.
  const floor = background ? scene.floor?.replace(/\s+/g, ' ').trim().slice(0, FLOOR_LABEL_MAX).trim() : undefined;
  const params = {
    set: insert ? { colour: hex(scene.colour, INSERT_CARD.colour), pattern: 'sunburst' as const } : { ...(background ? { background, ...placeOfAfter(ctx.plan, scene.set!) } : {}), ...(floor ? { floor } : {}), colour: hex(scene.colour, DEFAULT_SET_COLOUR), ...(tint ? { tint } : {}) },
    actors,
    props,
    pops: pops.slice(0, RENDER_LIMITS.stage.maxPops),
    shapes,
    camera: { keys: cameraKeys },
    effects: [],
    ...(label ? { label, ...(cartoonWithoutGuide(v) ? { labelStyle: 'tag' as const } : {}) } : {}),
  };
  const parsed = RenderStageParams.safeParse(params);
  if (!parsed.success) return { ok: false, reasons: parsed.error.issues.slice(0, 4).map((i) => `${i.path.join('.')}: ${i.message}`), notes, unknown };
  const issues = stageIssues(parsed.data, sceneMs);
  if (issues.length) return { ok: false, reasons: issues.slice(0, 4).map((i) => `${i.path.join('.')}: ${i.message}`), notes, unknown };
  // The guide code stood in does not count: a choreography that staged nothing falls back to the simple staging.
  const meaningful = parsed.data.actors.filter((x) => x.id !== 'guide').length + parsed.data.props.length + parsed.data.shapes.length;
  if (!meaningful && !absence && !background) return { ok: false, reasons: ['nothing of the choreography could be staged'], notes, unknown };
  return { ok: true, params: parsed.data, needs: [...needs.values()], notes, unknown, ...(danger ? { danger } : {}), ...(handlers.length ? { handlers } : {}), ...(namedHere ? { named: namedHere } : {}) };
}

/**
 * The scene's thought bubbles once its actors are known: none without a thinker (each is dropped and noted; the pop
 * or prop it held is not touched), else each with its tail trailing to just over the head of the actor nearest to it.
 */
export function thoughtBubbles(shapes: readonly StageShape[], actors: readonly StageActor[], notes: string[]): StageShape[] {
  return shapes.flatMap((sh) => {
    if (sh.kind !== 'bubble') return [sh];
    if (!actors.length) {
      notes.push(`shape "${sh.id}" dropped: a thought bubble with nobody on stage to think it (what it held stays)`);
      return [];
    }
    const thinker = [...actors].sort((a, b) => Math.abs(a.x - sh.x) - Math.abs(b.x - sh.x))[0]!;
    return [{ ...sh, tail: overHead(thinker) }];
  });
}

/**
 * How long a bubble takes to open: the renderer springs a shape in from nothing, and its appear spring reaches 95% of
 * the bubble's size at 167 ms in the cartoon motion and at 400 ms in the calm one (Remotion's spring at 30 fps).
 */
export const BUBBLE_OPEN_MS = 400;

/**
 * What a bubble holds comes and goes with it (CUT-4). A prop shows at its full size from its first key while its
 * bubble springs open from nothing, so a prop put in a bubble on the same word was seen outside the still-small bubble,
 * stuck on the scenery (story 1's hand-made cut: the GPS on a tree before its bubble opened). A prop whose first key
 * lies in a bubble appears once the bubble has opened: its keys move later together, none past the scene's end. A
 * prop never leaves, so a bubble that a prop ends in stays to the scene's end rather than leave the thing hanging in
 * the air. A bubble there from the cut (0 ms) is drawn whole at once and changes nothing.
 */
export function bubbleContents(shapes: readonly StageShape[], props: readonly StageProp[], sceneMs: number, notes: string[]): { shapes: StageShape[]; props: StageProp[] } {
  const inside = (sh: StageShape, x: number, y: number) => Math.abs(x - sh.x) <= sh.w / 2 && Math.abs(y - sh.y) <= sh.h / 2;
  const bubbles = shapes.filter((sh) => sh.kind === 'bubble');
  if (!bubbles.length) return { shapes: [...shapes], props: [...props] };
  const later = props.map((p) => {
    const first = p.keys[0]!;
    const opening = bubbles.filter((sh) => sh.atMs > 0 && inside(sh, first.x, first.y));
    if (!opening.length) return p;
    const opened = Math.min(sceneMs, Math.max(...opening.map((sh) => sh.atMs + BUBBLE_OPEN_MS)));
    if (first.atMs >= opened) return p;
    const shift = opened - first.atMs;
    const keys: StageProp['keys'] = [];
    for (const k of p.keys) {
      const atMs = Math.min(sceneMs, k.atMs + shift);
      if (!keys.length || atMs > keys[keys.length - 1]!.atMs) keys.push({ ...k, atMs });
    }
    notes.push(`prop "${p.id}" appears at ${opened} ms (was ${first.atMs} ms): once its bubble "${opening.map((sh) => sh.id).join('", "')}" has opened`);
    return { ...p, keys };
  });
  const kept = shapes.map((sh) => {
    if (sh.kind !== 'bubble' || sh.untilMs === undefined) return sh;
    const holds = later.filter((p) => {
      const last = p.keys[p.keys.length - 1]!;
      return inside(sh, last.x, last.y);
    });
    if (!holds.length) return sh;
    notes.push(`shape "${sh.id}" stays to the scene's end: it holds prop "${holds.map((p) => p.id).join('", "')}", which cannot leave with it`);
    const { untilMs: _ended, ...whole } = sh;
    return whole;
  });
  return { shapes: kept, props: later };
}

/** Where pops and actors may stand: a punch-in (zoom up to 1.25) crops about a tenth off each edge, captions take the bottom. */
export const POP_SAFE = { x: [0.15, 0.85], y: [0.15, 0.72] } as const;
export const ACTOR_SAFE_X = [0.15, 0.85] as const;

/** A pop's box on the frame (its text width estimated from the font size). */
function popBox(p: StagePop): { x0: number; x1: number; y0: number; y1: number } {
  const w = (p.text.length * p.size * 0.62) / 1920;
  const h = (p.size * 1.25) / 1080;
  return { x0: p.x - w / 2, x1: p.x + w / 2, y0: p.y - h / 2, y1: p.y + h / 2 };
}

/** Pops on screen at the same time never overlap: a later one moves down (inside the safe area), else it is dropped. */
export function separatePops(pops: readonly StagePop[], sceneMs: number, notes: string[]): StagePop[] {
  const kept: StagePop[] = [];
  const during = (p: StagePop): [number, number] => [p.atMs, p.untilMs ?? sceneMs];
  const clash = (a: StagePop, b: StagePop) => {
    const [as, ae] = during(a);
    const [bs, be] = during(b);
    if (as >= be || bs >= ae) return false;
    const x = popBox(a);
    const y = popBox(b);
    return x.x0 < y.x1 && y.x0 < x.x1 && x.y0 < y.y1 && y.y0 < x.y1;
  };
  for (const p of [...pops].sort((a, b) => a.atMs - b.atMs)) {
    let candidate = p;
    for (let tries = 0; tries < 4 && kept.some((k) => clash(k, candidate)); tries++) {
      const h = (candidate.size * 1.25) / 1080;
      candidate = { ...candidate, y: Math.round((candidate.y + h + 0.02) * 1000) / 1000 };
    }
    if (candidate.y > POP_SAFE.y[1] || kept.some((k) => clash(k, candidate))) {
      notes.push(`pop "${p.text}" dropped: it would print over another`);
      continue;
    }
    if (candidate !== p) notes.push(`pop "${p.text}" moved down: it printed over another`);
    kept.push(candidate);
  }
  return kept;
}

/** A standing person's height in the frame (the scale every prop's sizeVsPerson is measured against). */
export const PERSON_HEIGHT = 0.55;
/** Pops that repeat the labels code adds (fiction, illustration, the record). */
const LABEL_POP = /\b(invented|illustrat\w*|on record|fiction(al)?|reconstruction)\b/i;
/** Where a pop's centre may be so its whole text stays inside the safe area (a long pop at x 0.15 ran off the left edge). */
export function popRange(text: string, size: number): [number, number] {
  const half = Math.min(0.3, (text.length * size * 0.62) / 1920 / 2);
  const lo = Math.max(POP_SAFE.x[0], 0.04 + half);
  const hi = Math.min(POP_SAFE.x[1], 0.96 - half);
  return lo <= hi ? [lo, hi] : [0.5, 0.5];
}

/** Props are hand-sized: a prop taller than this read as a full-frame card (the giant blank parchment). */
export const MAX_PROP_HEIGHT = 0.3;

/**
 * A prop's height in the frame: the art director's size against a person (a prop the plan does not size: the
 * default), never above the cap: a hand-held object's, or a large object's own (a vehicle, PILOT-FIX-5a).
 */
export function plannedPropHeight(key: string, plan?: CastPlan | null): number {
  const planned = plan?.props.find((p) => p.key === key);
  const size = planned?.sizeVsPerson ?? DEFAULT_PROP_SIZE;
  return round3(clamp(size * PERSON_HEIGHT, 0.02, planned?.large ? MAX_LARGE_PROP_HEIGHT : MAX_PROP_HEIGHT));
}

/** On a channel with a character in every scene, a scene at least this long always has one (the guide stands in when nobody else is). */
export const GUIDE_MIN_SCENE_MS = 2_000;
/** Rectangles and ellipses larger than this share of the frame are blank cards (dropped). */
export const MAX_CARD_AREA = 0.012;
export const MAX_BUBBLE_AREA = 0.09;

/** The viewer's guide: the video's FICTION character (the plan's first, else the library's), never the channel's presenter. */
export function guideOf(ctx: Pick<PlanContext, 'cast'> & { guide?: PlanGuide | null }, requested: Pick<RequestedCast, 'characters'>): string | null {
  const v = planPolicy(ctx);
  for (const [key, r] of requested.characters) if (r.spec.basis === 'FICTION' && !isPresenter(v, key, r.spec.name)) return key;
  return ctx.cast.characters.find((c) => c.basis === 'FICTION' && !isPresenter(v, c.key, c.name))?.key ?? null;
}

// ── Mapped templates ─────────────────────────────────────────────────────────

const NUMBER = /-?\d[\d,.]*/;

/** A figure as written in a claim ("3,000 guilders", "1.5 million") → a number, or null. */
export function figureValue(figure: string | null): number | null {
  if (!figure) return null;
  const m = NUMBER.exec(figure.replace(/(\d),(\d{3})/g, '$1$2'));
  if (!m) return null;
  let v = Number(m[0].replace(/,/g, ''));
  if (!Number.isFinite(v)) return null;
  if (/\bmillion\b/i.test(figure)) v *= 1e6;
  else if (/\bthousand\b/i.test(figure)) v *= 1e3;
  return v;
}

/** The illustrative boom-and-bust shape a chart without verified data shows (labelled so). */
const ILLUSTRATIVE_POINTS = [
  { x: '1', y: 1 },
  { x: '2', y: 1.4 },
  { x: '3', y: 2.6 },
  { x: '4', y: 6 },
  { x: '5', y: 9 },
  { x: '6', y: 2 },
  { x: '7', y: 1.1 },
];

/** A non-stage treatment's template params (null: it cannot be drawn from the shot's data; stage it instead). */
export function mappedScene(shot: ShotInput, words: readonly StageWord[], route: Exclude<SceneRoute, 'stage'>): { template: RenderTemplate; params: unknown; notes: string[] } | null {
  const data = shot.spec.dataSpec;
  const title = (data?.title || shot.beatTitle || shot.spec.purpose || 'Untitled').slice(0, 120);
  const notes: string[] = [];
  if (route === 'document') {
    if (!shot.sourcedImage) return null;
    const p = RenderDocumentParams.safeParse({ image: shot.sourcedImage, label: 'Source document', regions: [{ x: 0.1, y: 0.1, w: 0.8, h: 0.8 }] });
    return p.success ? { template: 'document', params: p.data, notes } : null;
  }
  if (route === 'map') {
    const places = [...new Set((data?.items ?? []).map((i) => i.place).filter((p): p is string => !!p))].slice(0, 8);
    if (!places.length) return null;
    // Places in the order the shot names them, spread across the paper: a schematic, never an invented coastline.
    const p = RenderMapParams.safeParse({
      places: places.map((name, i) => ({ name: name.slice(0, 60), x: round3(places.length === 1 ? 0.5 : 0.15 + (0.7 * i) / (places.length - 1)), y: round3(0.45 + (i % 2 ? 0.12 : -0.08)), ...(i === 0 ? { focus: true } : {}) })),
      title,
      note: 'Schematic: places in the order named, not to scale',
    });
    return p.success ? { template: 'map', params: p.data, notes } : null;
  }
  if (route === 'timeline') {
    const events = (data?.items ?? []).filter((i) => i.date).map((i) => ({ date: i.date!.slice(0, 40), label: i.label.slice(0, 100) })).slice(0, 12);
    if (!events.length) return null;
    const p = RenderTimelineParams.safeParse({ events, title });
    return p.success ? { template: 'timeline', params: p.data, notes } : null;
  }
  if (route === 'chart') {
    const items = (data?.items ?? []).map((i) => ({ label: i.label, value: figureValue(i.figure), claimKey: i.claimKey })).filter((i): i is { label: string; value: number; claimKey: string } => i.value !== null);
    const params =
      items.length >= 2
        ? { kind: 'bar' as const, title, series: { label: title.slice(0, 80), points: items.slice(0, 40).map((i) => ({ x: i.label.slice(0, 30), y: i.value })) }, illustrative: false, sourceNote: `Source: research claims ${[...new Set(items.map((i) => i.claimKey))].join(', ')}`.slice(0, 200) }
        : { kind: 'line' as const, title, series: { label: title.slice(0, 80), points: ILLUSTRATIVE_POINTS }, illustrative: true, label: 'Illustrative shape, not data' };
    if (params.illustrative) notes.push('no verified figures in the shot: an illustrative shape, labelled so');
    const p = RenderChartParams.safeParse(params);
    return p.success ? { template: 'chart', params: p.data, notes } : null;
  }
  // motion: TEXT_ON_SCREEN, MOTION_GRAPHIC, TRANSITION.
  const quote = shot.spec.overlays.find((o) => o.kind === 'QUOTE' || o.kind === 'CAPTION' || o.kind === 'DATE_STAMP' || o.kind === 'LOCATION_STAMP');
  const spoken = wordsOver(words, shot).map((w) => w.text.replace(/\[[^\]]*\]/g, '').trim()).filter(Boolean).join(' ');
  const text = (quote?.text || (shot.treatment === 'TEXT_ON_SCREEN' ? spoken : '') || data?.title || shot.beatTitle || shot.spec.purpose || spoken || title).slice(0, 160);
  const kind = shot.treatment === 'TRANSITION' ? 'chapter' : 'kinetic';
  const p = RenderMotionParams.safeParse({ kind, text: text || title, ...(kind === 'chapter' && shot.beatTitle ? { subtitle: shot.beatTitle.slice(0, 160) } : {}) });
  return p.success ? { template: 'motion', params: p.data, notes } : null;
}

// ── Every shot ───────────────────────────────────────────────────────────────

/**
 * A render's scenes as planned. Where the choreographer may add people (SW-031), `extras` is every person the render
 * has added by then (ctx.extras' and these answers', PILOT-FIX-6): the next staging of the same render is given them,
 * so a re-plan carries them on; absent where none was.
 */
export interface PlannedScenes {
  scenes: PlannedScene[];
  notes: string[];
  extras?: CastPlanCharacter[];
}

/**
 * The scenes of the render, one per shot, from the choreography outputs
 * (several calls' worth; null where a section's call could not be made).
 */
/**
 * KEYGUARD-1 (KI-895), the plan's last look: a stage scene that names a library picture, or needs one, under a key that
 * is not the story's own has it filed under the story's key, and says so (REDIRECTED_NOTE: the 'cast-keys' check counts
 * them). Every place that makes a key makes it the story's own, so this moves nothing; it is here so that a key made
 * somewhere new can never read or repaint another story's row. No story keys: the scene as it is.
 */
function ownPictures(keys: StoryKeys | undefined, x: PlannedScene): PlannedScene {
  if (!keys || x.template !== 'stage') return x;
  const moved = new Map<string, string>();
  const needsOf = (needs: CastNeed[]) =>
    needs.map((n) => {
      const own = ownNeed(keys, n);
      if (own !== n) moved.set(n.kind === 'pose' ? n.character : n.key, own.kind === 'pose' ? own.character : own.key);
      return own;
    });
  const params = ownSprites(keys, x.params, moved);
  const needs = needsOf(x.needs);
  const fallback = x.fallback ? { ...x.fallback, params: ownSprites(keys, x.fallback.params, moved), needs: needsOf(x.fallback.needs) } : x.fallback;
  if (!moved.size) return x;
  return { ...x, params, needs, fallback, notes: [...x.notes, ...[...moved].map(([from, to]) => `"${from}" ${REDIRECTED_NOTE} "${to}"`)] };
}

export function planScenes(ctx: PlanContext, outputs: readonly (ChoreographyOutput | null)[]): PlannedScenes {
  const notes: string[] = [];
  const merged: ChoreographyOutput = { scenes: [], newCast: { characters: [], poses: [], props: [], sets: [] } };
  for (const said of outputs) {
    // Every answer, whatever call it came from, with the story's own keys before anything is looked up (KI-895).
    const o = ownAnswer(ctx.cast.keys, said);
    if (!o) continue;
    merged.scenes.push(...o.scenes);
    merged.newCast.characters.push(...o.newCast.characters);
    merged.newCast.poses.push(...o.newCast.poses);
    merged.newCast.props.push(...o.newCast.props);
    merged.newCast.sets.push(...o.newCast.sets);
  }
  const requested = checkNewCast(merged.newCast, ctx, notes);
  secondMembersOf(merged.scenes, ctx, requested, notes);
  askForStagedPoses(merged.scenes, requested, ctx, notes);
  // A thing marked a danger in any scene is one in every scene of the render that stages it, unless marked not (THREAT-1).
  const dangers = new Set(merged.scenes.flatMap((s) => s.props.filter((p) => p.danger === true).map((p) => p.prop)));
  const lively = cartoonWithoutGuide(planPolicy(ctx));
  // The actors an answer dropped for want of a character (KI-649) are kept with the scene where the channel checks its
  // staging (the cast check); every other channel's planned scenes are as they were.
  const checked = stagingRules(ctx.guide?.profile) !== null;
  const scenes: PlannedScene[] = [];
  for (const shot of ctx.shots) {
    const route = routeOfShot(shot);
    const base = { id: shot.key, shotKey: shot.key, startMs: shot.startMs, endMs: shot.endMs };
    if (route !== 'stage' && !(route === 'document' && !shot.sourcedImage)) {
      const m = mappedScene(shot, ctx.words, route);
      if (m) {
        scenes.push({ ...base, template: m.template, params: m.params, source: 'mapped', notes: m.notes, needs: [], fallback: null, fallbackReasons: [] });
        continue;
      }
    }
    const simple = simpleStaging(shot, ctx);
    // The staging a shot gets when it has no usable choreography: on the cut-out cartoon without a guide its people
    // act (a pose each, painted by the pose painter). The simple staging kept behind a choreographed scene stays
    // plain, so no picture is bought for a scene that may never show it.
    const alone = () => (lively ? simpleStaging(shot, ctx, { acted: true }) : simple);
    const choreo = merged.scenes.find((s) => s.shotKey === shot.key);
    if (!choreo) {
      const why = route === 'stage' || route === 'document' ? 'the choreographer gave no scene for it' : `its ${shot.treatment} data could not be drawn`;
      const own = alone();
      scenes.push({ ...base, template: 'stage', params: own.params, source: 'fallback', notes: [], needs: own.needs, fallback: null, fallbackReasons: [why] });
      continue;
    }
    const r = stageFromChoreography(choreo, shot, { ...ctx, dangers }, requested);
    // An answer's actors dropped for want of a character are its fault whichever staging is shown (as its pops are):
    // the shot lost those people, and its scene says who and under what key.
    const unknown = checked && r.unknown.length ? { unknownCast: r.unknown } : {};
    // An insert card keeps no simple staging behind it: that one is only used for a scene that lost an actor, and the
    // card has none (its set and dropped object would be bought and never shown).
    if (r.ok) scenes.push({ ...base, template: 'stage', params: r.params, source: 'choreography', notes: r.notes, needs: r.needs, fallback: isInsertCard(r.params) ? null : simple, fallbackReasons: [], ...unknown, ...(r.danger ? { danger: r.danger } : {}), ...(r.handlers ? { handlers: r.handlers } : {}), ...(r.named ? { named: r.named } : {}) });
    else {
      const own = alone();
      scenes.push({ ...base, template: 'stage', params: own.params, source: 'fallback', notes: r.notes, needs: own.needs, fallback: null, fallbackReasons: r.reasons, ...unknown });
    }
  }
  // The words the stage may draw: none at all where the channel turns pops off (SW-031), whatever an answer holds.
  const mode = onScreenTextOf(ctx.guide) ?? 'none';
  // The cut-out cartoon without a guide keeps a place's light through a visit (KI-765): each stage scene says the light
  // its shot names, for the build to light the visit by (light.ts). Dramatic light is drawn into the sets: no tint.
  const lit = lively && !dramaticLight(planPolicy(ctx));
  const shotOf = new Map(ctx.shots.map((s) => [s.key, s]));
  return {
    scenes: scenes.map((x) => ownPictures(ctx.cast.keys, x)).map((x) => {
      if (x.template !== 'stage') return x;
      const own = withOnScreenText(x.params as RenderStageParams, mode);
      const shot = lit && x.shotKey ? shotOf.get(x.shotKey) : undefined;
      return { ...x, params: own.params, notes: own.dropped ? [...x.notes, own.dropped] : x.notes, fallback: x.fallback ? { ...x.fallback, params: withOnScreenText(x.fallback.params, mode).params } : null, ...(shot ? { light: { named: shotNamedLight(shot), graded: true } } : {}) };
    }),
    notes,
    ...(requested.extras.length ? { extras: requested.extras } : {}),
  };
}

/**
 * The channel's on-screen-text rule on a stage scene: with "none" (the default) no pop and no shape is drawn — the
 * captions carry the words, and floating "LEGEND" cards with a black bar looked tacky — except a bubble that holds a
 * prop; with "marks" only "!" and "?" pops stay. The corner label (fiction, illustration) is never touched.
 */
export function withOnScreenText(p: RenderStageParams, mode: 'none' | 'marks' | 'words'): { params: RenderStageParams; dropped: string | null } {
  if (mode === 'words') return { params: p, dropped: null };
  const pops = mode === 'marks' ? p.pops.filter((x) => /^[!?]+$/.test(x.text.trim())) : [];
  const inside = (sh: StageShape, x: number, y: number) => Math.abs(x - sh.x) <= sh.w / 2 && Math.abs(y - sh.y) <= sh.h / 2;
  const shapes = p.shapes.filter((sh) => sh.kind === 'bubble' && p.props.some((pr) => pr.keys.some((k) => inside(sh, k.x, k.y))));
  const gone = p.pops.length - pops.length + p.shapes.length - shapes.length;
  return { params: gone ? { ...p, pops, shapes } : p, dropped: gone ? `${gone} on-screen word(s) and shape(s) left out: the channel draws no words on the picture (the captions carry them)` : null };
}
