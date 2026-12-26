import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOOK_THRESHOLD_RANGE, RenderStageParams, honestyLabelsOf, narratorZone, type ChannelNarrator, type ChannelStyleGuideContent, type LookSceneScore } from '@docengine/core';
import { mayMend, type ChatImage, type ProviderError } from '@docengine/providers';
import { z } from 'zod';
import { cartoonWithoutGuide, cutOutExamples, dramaticLight, flatLook, guideInEveryScene, lookWords, onScreenTextOf, stagesCharts, stagesMaps, stagingRules, visualPolicy, withArticle, type StagingRules } from '../visual-policy.ts';
import { clearOfCornerX } from './narrator.ts';
import { SilentCalls, isPassing } from './service-wait.ts';
import { lightOfTint } from '../cast/prompts.ts';
import { propAt } from '@docengine/render';
import { wordsOver } from './plan.ts';
import { toldAsNew } from './prompts.ts';
import { flies } from './rules.ts';
import { untagged } from './story-keys.ts';
import { needOfPath, type ShotInput, type StageWord, type UnseenPerson } from './types.ts';

/**
 * The look judge (Revision 2, Q5): after the silent render, two frames per
 * scene (at a third and two thirds of it) are sampled with ffmpeg and sent
 * in batches to a vision model with the channel's style guide and its style
 * anchor; each scene is scored 0–10 on style match, legibility, composition
 * and being on brief, with concrete issues. A scene whose lowest score is
 * under the threshold is re-staged once (a choreography call for those shots
 * with the issues as fixes) and the video rendered again; a scene still under
 * it fails the "look" check (flagged in the report, never hidden).
 *
 * A drawing defect of a cast picture (two pupils in one eye) is nothing a
 * re-staging can fix. Every judge but History & Economics' (asked what it
 * always was) is told which cast pictures are on screen in each frame and
 * names such a defect by its cast item (castDefects). FIX-AT-SOURCE (SW-049):
 * the judge looks at stills drawn from the spec before any video (stills.ts),
 * and the render checks a person's picture on its own, told what was seen,
 * then draws what is wrong again before its video is rendered once
 * (castDefectsOf; the job's fixDrawings; CastLibrary.recheck, markDefect).
 */

export const LOOK_TASK = 'animation.look-judge';
export const LOOK_PROMPT_VERSION = 'animation-look-judge-1.11-2026-12-11';

/**
 * SW-039: the corner-label line of a channel whose honesty labels are spoken (visual.honestyLabels 'spoken'): only a
 * drawn document keeps its "Illustration" tag; a legend, a reconstruction or an invented figure has none, the narration
 * says it. A render under such a guide records SPOKEN_LOOK_SUFFIX after the judge's version; every other judge's
 * prompt and version are as they were.
 */
export const SPOKEN_CORNER_LABEL = '- THE CORNER LABEL: the small "Illustration" tag in the top-left corner of a drawn document is this channel\'s honesty label. It is REQUIRED: never ask to remove, move, shrink or restyle it, never call it a watermark, and never mark a scene down for it. A legend, a reconstruction or an invented figure carries no tag on this channel (the narration says what it is): never ask for one.\n';
export const SPOKEN_LOOK_SUFFIX = 'spoken-1';

/**
 * KI-982 (LOOK-4), a new story: the judge scores whether a scene tells the narration's moment, and was never told what
 * is heard over it; a long description pushed the must-shows past the cut of its brief too. It is given both first,
 * and how to weigh them, and that a "portrait of the Duke" is a framed landscape here (KI-981, FRAMED_PICTURE). A new
 * story's render records HEARD_LOOK_SUFFIX in its version; every other judge's prompt and version are as they were. Its
 * scores are not to be held against those of story 1's renders.
 */
export const HEARD_LOOK_RULE =
  'Judge onBrief first against what is heard and what must be shown, then the description. A thing meant to come ' +
  'later than these two frames is not a fault. A painting is always drawn as a framed landscape with nobody in it, ' +
  'whatever it is said to show: never a fault.';
export const HEARD_LOOK_SUFFIX = 'heard-1';
/** The version a judge's call is filed under (toldAsNew: a new story of a channel with staging rules). */
export const lookPromptVersion = (guide: Pick<ChannelStyleGuideContent, 'profile'>, newStory: boolean): string =>
  toldAsNew(guide, newStory) ? `${LOOK_PROMPT_VERSION}+${HEARD_LOOK_SUFFIX}` : LOOK_PROMPT_VERSION;
/** The most of each must-show, of the words heard and of the description that the judge reads, in characters. */
export const LOOK_TEXT = { must: 160, heard: 300, brief: 400 } as const;

/**
 * PILOT-FIX-5a: the scale line of the cut-out cartoon without a guide. Story 1's third render drew its getaway car and
 * its helicopter as toys at the people's feet, and its judge, told only that objects have "plausible sizes next to a
 * person", never said so. Its issue starts with "SCALE:" (as "EMPTY:" and "WORDS:" do) and goes to the re-staging
 * with the others. The same render's helicopter was a library picture of a car: a vehicle drawn as another kind than
 * its cast item names is a drawing defect of that picture (castDefects), drawn again before the video. A render
 * under such a guide records SCALE_PROMPT_SUFFIX (stage/scale.ts) in its version; every other judge's prompt is as it
 * was.
 */
export const SCALE_LOOK_LINE =
  "- SCALE AGAINST THE PEOPLE: check every vehicle, piece of furniture, door and building against the adults beside it. A car is about chest to shoulder high on an adult, a van or a lorry taller than one and a bus far taller, a bicycle or a cart hip high, a table waist high, a door taller than a person, a building towers over them. A vehicle or a big object stands on the ground behind or beside the people, never in front of a face and never in the air. One drawn toy-sized (a car at someone's ankles, a helicopter a person could pick up) or giant (a cup as big as a head) is 4 at most on composition and physics; write the issue starting with 'SCALE:', saying what it is and how big it should be against whom (\"SCALE: the car is ankle high: make it chest to shoulder high on the man, on the ground behind him\"). A vehicle drawn as another kind than its cast item names (a car on screen for a prop named as a helicopter) is a drawing defect of that picture: name it in castDefects.\n";

/**
 * KI-802 (SW-066): the judge's line on what flies, after its scale line on the cut-out cartoon without a guide. That
 * line has a vehicle "never in the air" and a helicopter "a person could pick up" as toy-sized: an aircraft staged in
 * the open sky is both, on purpose (it is far off), and a shot of it crossing a place with nobody on the ground is
 * the shot the direction asked for. A render under such a guide records SCALE_PROMPT_SUFFIX.
 */
export const FLIGHT_LOOK_LINE =
  "- WHAT FLIES (the one exception to 'never in the air' above): an aircraft (a helicopter, an aeroplane, an airship, a hot-air balloon) in the open sky over a place is flying, which is correct: never a floating object, never a 'SCALE:' issue for being small up there (it is far off), and a place with an aircraft crossing its sky and nobody on the ground is not empty. Mark it down only where it is in the air inside a room or in front of a face.\n";

/**
 * PILOT-FIX-5a: how the judge of a channel that stages its maps (stagesMaps) is told a map shot is translated: a scene
 * in a painted map set with the shot's people, never a schematic with names, so neither its people nor its missing
 * labels are marked down. A render under such a guide records STAGED_MAPS_SUFFIX (stage/plan.ts) in its version.
 */
export const STAGED_MAP_TRANSLATION =
  'a map shot as its people in front of a painted cartoon map of the area with no names, pins or arrows on it (the narration names the places: never ask for a label, a pin or a route line), ';

/**
 * PILOT-FIX-6 (KI-646): how the judge of a channel that stages its charts and timelines (stagesCharts) is told such a
 * shot is translated: a scene in a place of the story with its people acting out what it says, never a chart with a
 * heading, figures and dates, so neither its people nor its missing chart are marked down. A render under such a guide
 * records STAGED_CHARTS_SUFFIX (stage/plan.ts) in its version.
 */
export const STAGED_CHART_TRANSLATION =
  'a chart, a diagram or a timeline shot as a scene in a place of the story, its people acting out what it shows (more and less, up and down, before and after) with no chart, bars, figures or dates on the picture (the narration says the figures and the dates: never ask for a chart, a label or a number), ';

export const LOOK_BATCH_SCENES = 4;
export const LOOK_FRAME_WIDTH = 640;
export const DEFAULT_LOOK_THRESHOLD = 6;

/**
 * A render's look bar: the channel's (its profile's production.lookThreshold,
 * held inside LOOK_THRESHOLD_RANGE: a version stored before the range read
 * as it was) when set, else the deployment's setting, else 6.
 */
export const lookThresholdOf = (guide: Pick<ChannelStyleGuideContent, 'profile'>, configured?: number | null): number => {
  const own = guide.profile.production.lookThreshold;
  return own !== null ? Math.min(LOOK_THRESHOLD_RANGE.max, Math.max(LOOK_THRESHOLD_RANGE.min, own)) : (configured ?? DEFAULT_LOOK_THRESHOLD);
};

/** What the judge answers for one scene. */
const SCENE_ANSWER = {
  id: z.string().trim().min(1).max(64),
  styleMatch: z.number().min(0).max(10),
  legibility: z.number().min(0).max(10),
  composition: z.number().min(0).max(10),
  onBrief: z.number().min(0).max(10),
  physics: z.number().min(0).max(10),
  issues: z.array(z.string().trim().min(1).max(300)).max(6),
};

export const LookJudgeOutput = z
  .object({
    scenes: z.array(z.object(SCENE_ANSWER).strict()).max(LOOK_BATCH_SCENES),
  })
  .strict();
export type LookJudgeOutput = z.infer<typeof LookJudgeOutput>;

/** A drawing defect of a cast picture as the judge names it: the item as the scene's cast list gives it, and what is wrong with it. */
const CastDefect = z.object({ item: z.string().trim().min(1).max(160), defect: z.string().trim().min(1).max(200) }).strict();

/** The judge's answer where it is also asked for the drawing defects of the cast pictures on screen (every channel but History & Economics). */
export const LookJudgeOutputWithCast = z
  .object({
    scenes: z.array(z.object({ ...SCENE_ANSWER, castDefects: z.array(CastDefect).max(6).optional() }).strict()).max(LOOK_BATCH_SCENES),
  })
  .strict();

/** KI-998: the remarks on a scene may be cut to their maximum. Never the scenes: no cut knows which to leave out. */
for (const answer of [LookJudgeOutput, LookJudgeOutputWithCast]) {
  mayMend(answer, { cut: ['scenes.issues', 'scenes.castDefects'] });
}

/** One scene's answer, with the cast defects where they are asked for. */
export type LookJudgeAnswer = LookJudgeOutput['scenes'][number] & { castDefects?: { item: string; defect: string }[] };

/** Whether this channel's judge is told the cast on screen and asked for its drawing defects: every channel but History & Economics, whose judge is asked what its golden file holds. */
export const judgesCast = (guide: Pick<ChannelStyleGuideContent, 'profile'>): boolean => !cutOutExamples(visualPolicy(guide.profile));

/** The schema a channel's look judge answers in. */
export const lookJudgeSchema = (guide: Pick<ChannelStyleGuideContent, 'profile'>): z.ZodType<{ scenes: LookJudgeAnswer[] }> => (judgesCast(guide) ? LookJudgeOutputWithCast : LookJudgeOutput);

export interface LookScene {
  id: string;
  shotKey: string | null;
  /** On the output timeline. */
  startMs: number;
  endMs: number;
  /** What the shot should show (its storyboard description and must-shows). */
  brief: string;
  /** The time of day the scene is graded for (the cut-out cartoon without a guide; absent or null: daylight, or not said). */
  light?: string | null;
  /** The cast pictures on screen in each of the two frames, left to right, as "kind key" (sceneCast; absent or null: not said). */
  cast?: [string[], string[]] | null;
  /** What must be shown, and the words heard over the shot (heardAndShown, KI-982); absent: not said. */
  must?: string[];
  heard?: string;
}

/**
 * KI-982: what a new story's judge is told of a scene besides its description: its shot's must-shows and the words
 * heard over it. Nothing for any other story, a channel without staging rules or a scene of no shot. An empty part is
 * left out.
 */
export function heardAndShown(
  guide: Pick<ChannelStyleGuideContent, 'profile'>,
  shot: ShotInput | undefined,
  words: readonly StageWord[],
  newStory: boolean,
): Pick<LookScene, 'must' | 'heard'> {
  if (!shot || !toldAsNew(guide, newStory)) return {};
  const must = shot.spec.mustShow.map((m) => m.detail.trim()).filter(Boolean);
  const heard = wordsOver(words, shot).map((w) => w.written ?? w.text).join(' ').trim();
  return { ...(must.length ? { must } : {}), ...(heard ? { heard } : {}) };
}

/**
 * The cast pictures on screen in a stage scene at a time on the output timeline, left to right, each as "kind key"
 * ("pose the-dancer/dancing", "character the-physician", "prop red-shoes"): every actor who has entered and not left,
 * in the pose it holds then, and every object that has appeared. Sets are not listed (a set is judged as a place).
 */
export function castOnScreen(scene: { template: string; params: unknown; startMs: number }, atMs: number): string[] {
  if (scene.template !== 'stage') return [];
  const p = RenderStageParams.safeParse(scene.params);
  if (!p.success) return [];
  const local = atMs - scene.startMs;
  const seen: { x: number; item: string }[] = [];
  for (const a of p.data.actors) {
    if (a.enter.atMs > local || (a.exit && a.exit.atMs < local)) continue;
    const pose = [...a.poses].reverse().find((x) => x.atMs <= local) ?? a.poses[0]!;
    const need = needOfPath(pose.sprite);
    if (need && need.kind !== 'set') seen.push({ x: a.x, item: `${need.kind} ${need.key}` });
  }
  for (const prop of p.data.props) {
    const key = [...prop.keys].reverse().find((k) => k.atMs <= local);
    const need = needOfPath(prop.sprite);
    // A thing that flies (KI-802) is in the still only while it is inside the picture, where it is then.
    const at = key && flies(prop) ? propAt(prop, local, 'calm') : key;
    if (at && (!flies(prop) || (at.x > 0 && at.x < 1)) && need?.kind === 'prop') seen.push({ x: at.x, item: `prop ${need.key}` });
  }
  return [...new Set(seen.sort((a, b) => a.x - b.x).map((s) => s.item))];
}

/**
 * The cast on screen in a scene's two sampled frames, for a judge that is asked for the cast's drawing defects. Null
 * for History & Economics (its judge is asked what it always was) and for a scene with no cast picture in either frame.
 */
export function sceneCast(guide: Pick<ChannelStyleGuideContent, 'profile'>, scene: { template: string; params: unknown; startMs: number; endMs: number }): [string[], string[]] | null {
  if (!judgesCast(guide)) return null;
  const [first, second] = sampleTimes(scene);
  const cast: [string[], string[]] = [castOnScreen(scene, first), castOnScreen(scene, second)];
  return cast[0].length + cast[1].length ? cast : null;
}

/**
 * The time of day a scene is graded for, for the judge: the light of the grade it carries (a tint laid under the pops:
 * the cut-out cartoon without a guide), which is its place's through a visit (KI-765), not always its own shot's words.
 * Null for daylight, an insert card, a scene without a shot, and every scene of a channel whose tint is the plain one
 * (its judge is asked what it always was).
 */
export function gradedLight(scene: { template: string; params: unknown }, shot: ShotInput | undefined): string | null {
  if (!shot || scene.template !== 'stage') return null;
  const tint = (scene.params as { set?: { tint?: { colour: string; opacity: number; keepPops?: boolean } } }).set?.tint;
  return tint?.keepPops ? lightOfTint(tint) : null;
}

const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';

function run(args: readonly string[], signal?: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'ignore', 'pipe'], signal });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', rej);
    child.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-3).join('\n')}`))));
  });
}

/** The two sample times of a scene (a third and two thirds in), ms on the output timeline. */
export const sampleTimes = (s: Pick<LookScene, 'startMs' | 'endMs'>): [number, number] => {
  const len = Math.max(1, s.endMs - s.startMs);
  return [Math.round(s.startMs + len / 3), Math.round(s.startMs + (2 * len) / 3)];
};

/** Two PNG frames per scene of a video, written to `dir` as `<id>-1.png`, `<id>-2.png`. */
export async function sampleFrames(video: string, scenes: readonly LookScene[], dir: string, signal?: AbortSignal): Promise<Map<string, [Uint8Array, Uint8Array]>> {
  await mkdir(dir, { recursive: true });
  const out = new Map<string, [Uint8Array, Uint8Array]>();
  for (const s of scenes) {
    const frames: Uint8Array[] = [];
    for (const [i, t] of sampleTimes(s).entries()) {
      const file = join(dir, `${s.id}-${i + 1}.png`);
      await run(['-hide_banner', '-v', 'error', '-y', '-ss', (t / 1000).toFixed(3), '-i', video, '-frames:v', '1', '-vf', `scale=${LOOK_FRAME_WIDTH}:-2`, file], signal);
      frames.push(new Uint8Array(await readFile(file)));
    }
    out.set(s.id, [frames[0]!, frames[1]!]);
  }
  return out;
}

/** What a judge that is asked for the cast's drawing defects is told (never History & Economics'). */
export const CAST_DEFECTS_RULE =
  '- CAST DEFECTS (castDefects): a scene\'s line lists the cast pictures on screen ("pose <character>/<pose>", "character <key>", "prop <key>"). When one of them has a DRAWING defect of its own, which no staging can fix (two pupils in one eye, a missing or extra eye, arm, leg, hand or finger, a doubled, merged or melted feature, a broken outline, letters inside the drawing), name it in that scene\'s castDefects: "item" copied exactly from the scene\'s list, "defect" in a few words. Something beside a person that seems to be part of that person\'s own picture (an aircraft, a vehicle, another figure or a box drawn with them) is a defect of that person\'s picture too. The picture is checked on its own and drawn again before the video is made, so name what you see. Never for a set, never for a staging fault (position, size, overlap, cut off by the frame, an object not in a hand, the wrong pose), which belongs in issues, and never for the channel\'s own way of drawing (what the STYLE ANCHOR also does). [] when you see none.';

/**
 * PILOT-FIX-6: the narrator's own red question mark. His reading pose has one beside his antenna (and his hoodie
 * carries one), drawn in his approved vector art; story 1's third render had the look judge file it as floating words
 * ("WORDS:") and score SH079 3 and SH081 4 for it. It ends every narrator line (narratorLookLine). A render whose guide
 * has a narrator records NARRATOR_MARK_SUFFIX after the judge's version; every other judge's prompt and version are as
 * they were.
 */
export const NARRATOR_OWN_MARK =
  "His red question mark (beside his antenna in his reading pose, and on his hoodie) is his own, part of his approved art: it is never floating words (never a 'WORDS:' issue) and never a reason to mark a scene down; never ask to remove or move it.";
export const NARRATOR_MARK_SUFFIX = 'narrator-mark-1';

/** What the look judge is told of the narrator in his corner (where the channel's profile puts him on screen without a scale or a bleed: narratorLookLine). */
export const NARRATOR_LOOK_LINE = `A small cartoon narrator (a retro TV with a face, drawn from approved vector art) stands in the bottom-left corner of story scenes. He is intended: never mark styleMatch, onBrief or composition down for him and never ask to remove or move him. If he covers a story character's face, a text pop or the object the scene is about, write that issue starting with 'NARRATOR:'. ${NARRATOR_OWN_MARK}`;

/** And of a narrator drawn larger and past the frame's edges (the profile's narrator.bleed, SW-031). */
export const NARRATOR_LOOK_BLEED = "He is drawn larger and cut off by the frame's bottom and left edges on purpose, leaning in from the corner: never a cropping fault.";

/**
 * The look judge's line for the channel's narrator, read from his actual corner (KI-357): a narrator drawn at the
 * profile's scale or past the frame's edges (SW-031) is not called small, and his corner and where the story's people
 * stand clear of it (clearOfCornerX, as the choreographer is told) are named; one without either keeps
 * NARRATOR_LOOK_LINE, byte for byte. Either ends with his own question mark (NARRATOR_OWN_MARK, PILOT-FIX-6).
 */
export function narratorLookLine(narrator: Pick<ChannelNarrator, 'height' | 'scale' | 'bleed'>): string {
  if (narrator.scale === undefined && !narrator.bleed) return NARRATOR_LOOK_LINE;
  const size = { height: narrator.height, scale: narrator.scale, bleed: narrator.bleed };
  const corner = narratorZone(size).reserved;
  return `A cartoon narrator (a retro TV with a face, drawn from approved vector art) stands in the bottom-left corner of story scenes, in the frame's left ${corner.x1.toFixed(2)} below y ${corner.y0.toFixed(2)}; the story's people, props and words stand right of x ${clearOfCornerX(size).toFixed(2)}. He is intended: never mark styleMatch, onBrief or composition down for him and never ask to remove or move him. If he covers a story character's face, a text pop or the object the scene is about, write that issue starting with 'NARRATOR:'. ${NARRATOR_OWN_MARK}`;
}

/**
 * The look judge's system prompt: the channel's look and visual policy (the
 * guide version's profile) are what the frames are judged against, so a
 * channel drawn in dramatic light and cel shading is never marked down for
 * its own look, and a channel without a guide in every scene is never asked
 * for one. `newStory` (KI-982): with HEARD_LOOK_RULE, where the channel has staging rules (toldAsNew).
 */
export function lookSystemPrompt(guide: ChannelStyleGuideContent, anchored: boolean, newStory = false): string {
  const rules = guide.rules.filter((r) => r.area === 'visual' || r.area === 'pacing').map((r) => `- ${r.text}`).join('\n');
  const v = visualPolicy(guide.profile);
  const flat = flatLook(v);
  const style = `the anchor's drawing style; ${v.periodCostume ? 'costumes and period detail' : 'costumes and detail of the time and place'}; ${flat ? 'no photoreal or painted look' : `no photoreal look (${lookWords(v)} and bold outlines are this channel's look, never a fault)`}; no bare blobs.`;
  const cartoon = flat ? 'CARTOON' : 'ILLUSTRATED SCENE';
  // The channel's staging rules (SW-031): an empty scene and floating words are defects (none: the rubric as it was).
  const staging = stagingRules(guide.profile);
  const translates = staging?.people && !guideInEveryScene(v)
    ? `an "empty" or "no people" shot told through the people around it (onlookers staring at what is missing, a teller and listeners for a legend, the event itself acted by the story's own people for a record or a report), ${stagesMaps(guide) ? STAGED_MAP_TRANSLATION : ''}${stagesCharts(guide) ? STAGED_CHART_TRANSLATION : ''}a wide instead of a macro, a small prop held up instead of a page, two characters at a table instead of hands. Never ask to add a stand-in character${v.presenter ? ' or the presenter' : ''} for a real person who cannot be shown, to film a page, hands or a texture, or to show a sourced painting.`
    : guideInEveryScene(v)
    ? 'the guide character standing in an "empty" or "no people" shot, a wide instead of a macro, a small prop held up instead of a page, two characters at a table instead of hands. Never ask to remove the guide, to film a page, hands or a texture, or to show a sourced painting.'
    : `an "empty" or "no people" shot shown as the place itself with the camera moving across it, a wide instead of a macro, ${cartoonWithoutGuide(v) ? 'one object shown large on a sunburst insert card with its name instead of a close-up (the card is this channel\'s device: never a missing set, and its object is not floating), ' : ''}${stagesMaps(guide) ? STAGED_MAP_TRANSLATION : ''}${stagesCharts(guide) ? STAGED_CHART_TRANSLATION : ''}a small prop held up instead of a page, two characters at a table instead of hands. Never ask to add a stand-in character${v.presenter ? ' or the presenter' : ''} to a scene, to film a page, hands or a texture, or to show a sourced painting.`;
  const sets = flat
    ? 'The SETS are the approved set style (a detailed, warm, outlined cartoon background like the tavern): do not mark a set down as "painterly"; judge the CHARACTERS against the anchor.'
    : dramaticLight(v)
      ? 'The SETS are the approved set style (illustrated environments with dramatic light, atmosphere, depth and perspective): never mark a set down for its light, darkness, atmosphere or depth; judge the CHARACTERS against the anchor.'
      : 'The SETS are the approved set style (detailed, outlined backgrounds in flat even light): do not mark a set down as "painterly"; judge the CHARACTERS against the anchor.';
  const examples = cutOutExamples(v) ? '("the two merchants overlap: spread them apart", "the florist is black on a black background")' : '("the two figures overlap: spread them apart", "the woman in black is lost against the dark set")';
  // What the second live look test was marked down for although it is the channel's own doing: the honesty label
  // ("remove the small 'Illustration' watermark") and a time of day the judge was never told about.
  const ownDevices = cutOutExamples(v)
    ? ''
    : `${guide.pacing.onScreenText === 'words' || staging ? (honestyLabelsOf(guide.profile) === 'spoken' ? SPOKEN_CORNER_LABEL : '- THE CORNER LABEL: the small tag in the top-left corner ("Illustration", or the label of an invented character or a reconstruction) is this channel\'s honesty label. It is REQUIRED: never ask to remove, move, shrink or restyle it, never call it a watermark, and never mark a scene down for it.\n') : ''}${cartoonWithoutGuide(v) ? '- TIME OF DAY: a scene whose line names a time of day (night, pre-dawn, dusk, candlelight, dawn) is shown under a colour grade the renderer lays over the whole scene; the sets and the figures themselves are drawn in daylight. Judge whether the frame reads as that time of day at a glance (onBrief); never ask for a painted moon, lanterns, a low sun or a repainted sky, and never mark the grade\'s colour cast down as a style fault.\n' : ''}${CAST_DEFECTS_RULE}\n`;
  // The channel's narrator on screen (its profile's visual.narrator): intended, and a scene he is in the way of is one code
  // steps him aside for (an issue starting "NARRATOR:"), never one re-staged for him.
  const narrator = guide.profile.visual.narrator ? `- ${narratorLookLine(guide.profile.visual.narrator)}${guide.profile.visual.narrator.bleed ? ` ${NARRATOR_LOOK_BLEED}` : ''}\n` : '';
  // Scale against the people (PILOT-FIX-5a): the cut-out cartoon without a guide only.
  const defects = `${staging ? stagingDefects(staging) : ''}${cartoonWithoutGuide(v) ? `${SCALE_LOOK_LINE}${FLIGHT_LOOK_LINE}` : ''}`;
  const mode = onScreenTextOf(guide);
  return `You are the picture editor of ${withArticle(v.descriptor)} judging frames of a finished render before a person sees it.
THE LOOK: ${guide.visualStyle.promptFragment}. Banned looks: ${guide.visualStyle.bannedLooks.join(', ') || 'none'}.
${anchored ? 'The STYLE ANCHOR image is the approved look: characters and sets must match it.' : 'No style anchor is set: judge against the look in words.'}
THE CHANNEL'S RULES
${rules || '- (none)'}

Score each scene 0–10 (10 = broadcast-ready, 6 = acceptable, below 6 = must be fixed), from its two frames:
- styleMatch: ${style}
- legibility: you can tell what is going on at a glance; figures read clearly against the set (not dark on dark); ${staging && !staging.pops ? 'no words float on the picture.' : 'text pops are readable.'}
- composition: figures on one floor, sensible and consistent sizes, not overlapping, facing the action; nothing cut off; not empty.
- onBrief: the scene tells the narration's moment as ${flat ? 'a' : 'an'} ${cartoon}. The brief is written in film language (macro, close-up, over-the-shoulder, hands, a page of text, an empty street, "no people"); the ${flat ? 'cartoon' : 'stage'} TRANSLATES it, and that is correct, never a fault: ${translates}${toldAsNew(guide, newStory) ? ` ${HEARD_LOOK_RULE}` : ''}
- physics: nothing is wrong with the world: every object is held in a character's hand (drawn into the pose), standing on a surface (table, counter, floor) or visibly flying; NOTHING FLOATS in the air (${cutOutExamples(v) ? 'a pipe, paper, chalk or jug' : 'a cup, paper, tool or lamp'} hanging beside someone is a 3 at most); objects have plausible sizes next to a person; no part of a building (a window, a door) loose in the scene; no text cut off at the frame edge and no label printed twice. One floating object makes this below 6.
${ownDevices}${narrator}${defects}${mode === 'words' ? '' : `- NO WORDS ON THE PICTURE is this channel's rule (the captions carry the narration${mode === 'marks' ? '; only "!" or "?" marks' : ''}): never ask for a tag, label, lower third, caption card or dashed box, and never mark a scene down for not having one. The small corner label (an invented character, an illustration) is the only text and is correct.\n`}${sets}
issues: short concrete fixes a choreographer can act on in a ${flat ? 'cartoon' : 'staged scene'} (positions, spacing, a missing reaction, a cut-off figure or pop, an unreadable prop) ${examples}.`;
}

/**
 * Who is on stage, judged on the stills (CUT-3, SW-052): the owner stopped the hand-made cut at its first scene, a
 * masked man setting down fake bombs in front of two hangar crew who stood by with their arms folded, his body over
 * theirs. A judge that scores style and spacing passes that frame; this line makes it a defect.
 */
export const WHO_IS_THERE_DEFECT =
  "- PEOPLE WHO WOULD NOT BE THERE, OR ONE PERSON OVER ANOTHER, are defects on this channel: someone on stage at a moment they could not be at (onlookers calmly watching a crime done in secret, staff standing by during a break-in, one person in two places) is 4 at most on onBrief, written starting with 'WHO:' and naming who should not be there; one person's body covering another's (in front or behind) is 4 at most on composition, written starting with 'OVERLAP:' and saying who to move.";

/**
 * The defects a channel's staging rules add to the rubric (SW-031; the owner: "mostly empty images without characters
 * or anything going on and also the floating words"): each line written only where the channel has the rule.
 */
export function stagingDefects(s: StagingRules): string {
  return [
    s.people ? `${WHO_IS_THERE_DEFECT}\n` : '',
    s.people
      ? "- AN EMPTY SCENE, WITH NOBODY DOING ANYTHING, is a defect on this channel: every story scene shows at least one person of the story acting on the narration (the narrator in his corner does not count). A frame with nobody in it, or only a set and an object, is 3 at most on onBrief and composition; write the issue starting with 'EMPTY:' and say who should be there doing what.\n"
      : '',
    !s.pops
      ? "- FLOATING WORDS are a defect on this channel: a word, a date, a \"?\" or a \"!\" floating on the picture or written in a bubble (the captions at the bottom and the small corner label aside) is 4 at most on legibility and onBrief; write the issue starting with 'WORDS:' to take them out and show it with what the people do.\n"
      : '',
  ].join('');
}

/** A scene's cast as its line says it (nothing when not said). */
function castLine(cast: LookScene['cast']): string {
  if (!cast || !(cast[0].length + cast[1].length)) return '';
  const list = (items: readonly string[]) => items.join(', ') || 'none';
  const same = cast[0].length === cast[1].length && cast[0].every((x, i) => x === cast[1][i]);
  return ` | cast on screen, left to right: ${same ? `both frames: ${list(cast[0])}` : `frame 1: ${list(cast[0])}; frame 2: ${list(cast[1])}`}`;
}

/**
 * KI-728 (SW-058): the judge is told who the video never shows (a real private person whose face was never published),
 * so that a figure viewers would take for them, in their seat, in the dock or at the controls, is a WHO: defect.
 */
export function unseenLookLine(unseen: readonly Pick<UnseenPerson, 'name' | 'why'>[]): string | null {
  if (!unseen.length) return null;
  return `NEVER SHOWN in this video (real people whose faces were never published): ${unseen.map((u) => `${u.name} (${u.why})`).join('; ')}. A figure viewers would take for one of them (in their seat, in the dock, at the controls, doing what the story says they did) is a defect: 4 at most on onBrief, written starting with 'WHO:' and naming the figure to take out.`;
}

/** What a scene should tell: its must-shows and the words heard where they are given (KI-982), then its brief. */
function sceneSays(s: Pick<LookScene, 'brief' | 'must' | 'heard'>): string {
  return [
    ...(s.must?.length ? [`must show: ${s.must.map((m) => m.slice(0, LOOK_TEXT.must)).join('; ')}`] : []),
    ...(s.heard ? [`heard: "${s.heard.slice(0, LOOK_TEXT.heard)}"`] : []),
    s.brief.slice(0, LOOK_TEXT.brief),
  ].join(' | ');
}

export function lookPrompt(scenes: readonly LookScene[], unseen: readonly Pick<UnseenPerson, 'name' | 'why'>[] = []): string {
  const never = unseenLookLine(unseen);
  return ['SCENES (two frames each, in this order):', ...scenes.map((s) => `- ${s.id}${s.shotKey ? ` (shot ${s.shotKey})` : ''}: ${sceneSays(s)}${s.light ? ` | time of day: ${s.light} (a colour grade over the scene)` : ''}${castLine(s.cast)}`), ...(never ? [never] : []), 'Score every scene by its id.'].join('\n');
}

/** The images of one batch: the anchor (if any), then each scene's two frames, labelled. */
export function lookImages(scenes: readonly LookScene[], frames: ReadonlyMap<string, [Uint8Array, Uint8Array]>, anchor: Uint8Array | null): ChatImage[] {
  return [
    ...(anchor ? [{ mimeType: 'image/png' as const, data: anchor, label: 'STYLE ANCHOR' }] : []),
    ...scenes.flatMap((s) => {
      const f = frames.get(s.id);
      return f ? [{ mimeType: 'image/png' as const, data: f[0], label: `${s.id} frame 1` }, { mimeType: 'image/png' as const, data: f[1], label: `${s.id} frame 2` }] : [];
    }),
  ];
}

/** A drawing defect the judge saw in a cast picture on screen, mapped to its cast item. */
export interface LookCastDefect {
  /** The scene it was seen in. */
  scene: string;
  kind: 'character' | 'pose' | 'prop';
  key: string;
  defect: string;
}

/** An issue that reads like a drawing defect of a figure rather than a staging fault (a count or a deformity of a body part). */
const DEFECT_WORDS = /\b(?:two|double|doubled|extra|second|third|three|four|missing|melted|merged|fused|deformed|malformed|mangled|distorted|garbled|broken)\b[^.;]*\b(?:pupils?|eyes?|eyebrows?|arms?|legs?|hands?|fingers?|thumbs?|heads?|mouths?|noses?|faces?|outlines?)\b/i;

/** Whether a text holds a cast key as a whole key (not as the start, the end or the middle of a longer one). */
function holdsKey(text: string, key: string): boolean {
  const KEY_CHAR = /[a-z0-9/-]/;
  for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + 1)) {
    const before = text[at - 1];
    const after = text[at + key.length];
    if (!(before && KEY_CHAR.test(before)) && !(after && KEY_CHAR.test(after))) return true;
  }
  return false;
}

/** A cast key without its story's tag (a pose's, "the-judge-sab12cd/point": its person's without it, then the pose). */
const plainKey = (key: string): string => {
  const [who, ...pose] = key.split('/');
  return [untagged(who!), ...pose].join('/');
};

/**
 * KI-907: the one on-screen item the judge's words name once the story's tag is left out of both. A new story's keys
 * end in its tag (story-keys.ts) and the judge is shown "pose the-judge-sab12cd/point"; one that answers "pose
 * the-judge/point" named a picture that is on screen, and its defect was noted and never drawn again. Taken only where
 * exactly one item on screen is named so (by its line, by its key, or held as a whole key): two is nobody's.
 */
function plainHit(onScreen: readonly string[], named: string): string | undefined {
  const said = named.split(' ').map(plainKey).join(' ');
  const matches = onScreen.filter((item) => {
    const at = item.indexOf(' ');
    const key = plainKey(item.slice(at + 1));
    return said === `${item.slice(0, at)} ${key}` || said === key || holdsKey(said, key);
  });
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * The drawing defects of cast pictures in one scene's answer, each mapped to a cast item that is on screen in that
 * scene: by the item's line exactly, else by its key, else by the one on-screen key the judge's words contain as a
 * whole key (the longest; "the-physician/shrugging" does not contain the key "the-physician", so a pose that is not
 * on screen is never taken for its character), else by the same without the story's tag where that names exactly one
 * (plainHit, KI-907). What cannot be mapped is not marked: it becomes a note that
 * names the item it most likely belongs to. An issue that reads like a drawing defect where the judge named no cast
 * item is noted the same way.
 */
export function castDefectsOf(s: LookScene, answer: LookJudgeAnswer | undefined): { defects: LookCastDefect[]; notes: string[] } {
  const onScreen = [...new Set([...(s.cast?.[0] ?? []), ...(s.cast?.[1] ?? [])])];
  const keyOf = (item: string) => item.slice(item.indexOf(' ') + 1);
  const figures = onScreen.filter((i) => !i.startsWith('prop '));
  const likely = figures.length === 1 ? ` (most likely ${figures[0]})` : figures.length ? ` (one of: ${figures.join(', ')})` : '';
  const norm = (x: string) => x.toLowerCase().replace(/["'`\u201c\u201d]/g, '').replace(/\s+/g, ' ').trim();
  const defects: LookCastDefect[] = [];
  const notes: string[] = [];
  for (const d of answer?.castDefects ?? []) {
    const named = norm(d.item);
    const contained = onScreen.filter((i) => holdsKey(named, keyOf(i))).sort((a, b) => keyOf(b).length - keyOf(a).length);
    const hit = onScreen.find((i) => i === named) ?? onScreen.find((i) => keyOf(i) === named) ?? (contained.length && (contained.length === 1 || keyOf(contained[0]!).length > keyOf(contained[1]!).length) ? contained[0] : undefined) ?? plainHit(onScreen, named);
    if (!hit) {
      notes.push(`${s.id}: the judge saw a drawing defect ("${d.defect}") in "${d.item}", which is no cast picture on screen in this scene${likely}: nothing was marked`);
      continue;
    }
    const kind = hit.slice(0, hit.indexOf(' ')) as LookCastDefect['kind'];
    if (!defects.some((x) => x.kind === kind && x.key === keyOf(hit) && x.defect === d.defect)) defects.push({ scene: s.id, kind, key: keyOf(hit), defect: d.defect });
  }
  if (!answer?.castDefects?.length && onScreen.length) {
    for (const issue of answer?.issues ?? []) {
      if (DEFECT_WORDS.test(issue)) notes.push(`${s.id}: an issue reads like a drawing defect of a cast picture ("${issue}")${likely}: the judge named no cast item, so nothing was marked`);
    }
  }
  return { defects, notes };
}

/** What became of a cast defect the judge saw, before the video was rendered (FIX-AT-SOURCE: the job's fixDrawings). */
export const DEFECT_OUTCOMES = {
  redrawn: 'drawn again before the video, told so',
  notInDrawing: 'the picture checked on its own does not have it (how the scene was staged): not drawn again',
  leftOut: 'no redraw passed: left out of this render',
  keptProp: 'no redraw passed: the prop is used as it was',
  notLibrary: 'not drawn again (it is not an approved library item)',
  notChecked: 'its picture could not be checked (the AI service did not answer): used as it was',
  marked: 'marked, the next run that uses it draws it again, told so',
} as const;
export type DefectOutcome = keyof typeof DEFECT_OUTCOMES;

/** What a run's notes say of a cast defect the judge saw. */
export const castDefectNote = (d: LookCastDefect, outcome: DefectOutcome): string => `${d.scene}: the judge saw a drawing defect in ${d.kind} ${d.key} (${d.defect}): ${DEFECT_OUTCOMES[outcome]}`;

/** A scene's score from the judge's answer (missing: null). */
export function scoreOf(s: LookScene, answer: LookJudgeAnswer | undefined, threshold: number): LookSceneScore | null {
  if (!answer) return null;
  const score = Math.min(answer.styleMatch, answer.legibility, answer.composition, answer.onBrief, answer.physics);
  return { id: s.id, shotKey: s.shotKey, styleMatch: answer.styleMatch, legibility: answer.legibility, composition: answer.composition, onBrief: answer.onBrief, physics: answer.physics, score, issues: answer.issues, ok: score >= threshold, restaged: false };
}

/** Scenes in batches of LOOK_BATCH_SCENES. */
export function batches<T>(items: readonly T[], size = LOOK_BATCH_SCENES): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** What came of asking the judge about one batch: its answer, the note of a call that was not made, or its failure. */
export type BatchAsked<A> = { answer: A } | { notAsked: string } | { failed: ProviderError };

/**
 * KI-969: every batch asked about once, in order, then once more each batch whose call failed in a way that asking
 * again can mend: the service did not answer, or its answer did not match its schema. One such batch left its scenes
 * unjudged for good: never staged again, their drawing defects never drawn again. `ask` is given the failure the
 * second time. A batch that fails twice, or whose second ask does not fit under the ceiling, stands as it first failed.
 * One the service still does not answer for ends the second asks: it has been waited for by then, and is down. Two in a
 * row it does not answer for end the first asks the same way (SilentCalls): the rest stand as the last of them failed.
 *
 * `kept`: the answer a batch had in an earlier try of the job, which is not asked for again. `down`: the failure of a
 * batch the service gave no answer for, and none for any other batch since; null where there is none. A batch it did
 * not answer for, though it answered for another one after it, failed for a reason of its own.
 */
export async function askBatches<B, A>(
  list: readonly B[],
  ask: (batch: B, before: ProviderError | null) => Promise<BatchAsked<A>>,
  kept: (batch: B) => A | undefined = () => undefined,
): Promise<{ got: BatchAsked<A>[]; down: ProviderError | null }> {
  const got: BatchAsked<A>[] = [];
  let answers = 0;
  /** How many answers had come when each batch first failed. */
  const failedAt = new Map<number, number>();
  const silent = new SilentCalls();
  let last: BatchAsked<A> | null = null;
  for (const [i, batch] of list.entries()) {
    const had = kept(batch);
    if (had !== undefined) {
      got.push({ answer: had });
      continue;
    }
    const first: BatchAsked<A> = silent.down && last ? last : await ask(batch, null);
    last = first;
    got.push(first);
    if ('answer' in first) answers += 1;
    else if ('failed' in first) failedAt.set(i, answers);
    if (!('notAsked' in first)) silent.note('failed' in first ? first.failed : undefined);
  }
  for (const [i, batch] of list.entries()) {
    if (silent.down) break;
    const first = got[i]!;
    if (!('failed' in first) || !first.failed.retryable) continue;
    const again = await ask(batch, first.failed);
    if ('answer' in again) {
      got[i] = again;
      answers += 1;
    } else if ('failed' in again && isPassing(again.failed)) break;
  }
  const down = got.find((g, i) => 'failed' in g && isPassing(g.failed) && failedAt.get(i) === answers);
  return { got, down: down && 'failed' in down ? down.failed : null };
}
