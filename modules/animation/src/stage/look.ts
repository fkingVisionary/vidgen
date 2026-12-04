import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOOK_THRESHOLD_RANGE, type ChannelStyleGuideContent, type LookSceneScore } from '@docengine/core';
import type { ChatImage } from '@docengine/providers';
import { z } from 'zod';
import { cartoonWithoutGuide, cutOutExamples, dramaticLight, flatLook, guideInEveryScene, lookWords, visualPolicy, withArticle } from '../visual-policy.ts';
import { shotLight } from './rules.ts';
import type { ShotInput } from './types.ts';

/**
 * The look judge (Revision 2, Q5): after the silent render, two frames per
 * scene (at a third and two thirds of it) are sampled with ffmpeg and sent
 * in batches to a vision model with the channel's style guide and its style
 * anchor; each scene is scored 0–10 on style match, legibility, composition
 * and being on brief, with concrete issues. A scene whose lowest score is
 * under the threshold is re-staged once (a choreography call for those shots
 * with the issues as fixes) and the video rendered again; a scene still under
 * it fails the "look" check (flagged in the report, never hidden).
 */

export const LOOK_TASK = 'animation.look-judge';
export const LOOK_PROMPT_VERSION = 'animation-look-judge-1.5-2026-12-08';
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

export const LookJudgeOutput = z
  .object({
    scenes: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(64),
            styleMatch: z.number().min(0).max(10),
            legibility: z.number().min(0).max(10),
            composition: z.number().min(0).max(10),
            onBrief: z.number().min(0).max(10),
            physics: z.number().min(0).max(10),
            issues: z.array(z.string().trim().min(1).max(300)).max(6),
          })
          .strict(),
      )
      .max(LOOK_BATCH_SCENES),
  })
  .strict();
export type LookJudgeOutput = z.infer<typeof LookJudgeOutput>;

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
}

/**
 * The time of day a scene is graded for, for the judge: its shot's, where the scene carries a grade (a tint laid under
 * the pops: the cut-out cartoon without a guide). Null for daylight, an insert card, and every scene of a channel
 * whose tint is the plain one (its judge is asked what it always was).
 */
export function gradedLight(scene: { template: string; params: unknown }, shot: ShotInput | undefined): string | null {
  if (!shot || scene.template !== 'stage') return null;
  const tint = (scene.params as { set?: { tint?: { keepPops?: boolean } } }).set?.tint;
  return tint?.keepPops ? shotLight(shot) : null;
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

/**
 * The look judge's system prompt: the channel's look and visual policy (the
 * guide version's profile) are what the frames are judged against, so a
 * channel drawn in dramatic light and cel shading is never marked down for
 * its own look, and a channel without a guide in every scene is never asked
 * for one.
 */
export function lookSystemPrompt(guide: ChannelStyleGuideContent, anchored: boolean): string {
  const rules = guide.rules.filter((r) => r.area === 'visual' || r.area === 'pacing').map((r) => `- ${r.text}`).join('\n');
  const v = visualPolicy(guide.profile);
  const flat = flatLook(v);
  const style = `the anchor's drawing style; ${v.periodCostume ? 'costumes and period detail' : 'costumes and detail of the time and place'}; ${flat ? 'no photoreal or painted look' : `no photoreal look (${lookWords(v)} and bold outlines are this channel's look, never a fault)`}; no bare blobs.`;
  const cartoon = flat ? 'CARTOON' : 'ILLUSTRATED SCENE';
  const translates = guideInEveryScene(v)
    ? 'the guide character standing in an "empty" or "no people" shot, a wide instead of a macro, a small prop held up instead of a page, two characters at a table instead of hands. Never ask to remove the guide, to film a page, hands or a texture, or to show a sourced painting.'
    : `an "empty" or "no people" shot shown as the place itself with the camera moving across it, a wide instead of a macro, ${cartoonWithoutGuide(v) ? 'one object shown large on a sunburst insert card with its name instead of a close-up (the card is this channel\'s device: never a missing set, and its object is not floating), ' : ''}a small prop held up instead of a page, two characters at a table instead of hands. Never ask to add a stand-in character${v.presenter ? ' or the presenter' : ''} to a scene, to film a page, hands or a texture, or to show a sourced painting.`;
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
    : `${guide.pacing.onScreenText === 'words' ? '- THE CORNER LABEL: the small tag in the top-left corner ("Illustration", or the label of an invented character or a reconstruction) is this channel\'s honesty label. It is REQUIRED: never ask to remove, move, shrink or restyle it, never call it a watermark, and never mark a scene down for it.\n' : ''}${cartoonWithoutGuide(v) ? '- TIME OF DAY: a scene whose line names a time of day (night, dusk, candlelight, dawn) is shown under a colour grade the renderer lays over the whole scene; the sets and the figures themselves are drawn in daylight. Judge whether the frame reads as that time of day at a glance (onBrief); never ask for a painted moon, lanterns, a low sun or a repainted sky, and never mark the grade\'s colour cast down as a style fault.\n' : ''}`;
  return `You are the picture editor of ${withArticle(v.descriptor)} judging frames of a finished render before a person sees it.
THE LOOK: ${guide.visualStyle.promptFragment}. Banned looks: ${guide.visualStyle.bannedLooks.join(', ') || 'none'}.
${anchored ? 'The STYLE ANCHOR image is the approved look: characters and sets must match it.' : 'No style anchor is set: judge against the look in words.'}
THE CHANNEL'S RULES
${rules || '- (none)'}

Score each scene 0–10 (10 = broadcast-ready, 6 = acceptable, below 6 = must be fixed), from its two frames:
- styleMatch: ${style}
- legibility: you can tell what is going on at a glance; figures read clearly against the set (not dark on dark); text pops are readable.
- composition: figures on one floor, sensible and consistent sizes, not overlapping, facing the action; nothing cut off; not empty.
- onBrief: the scene tells the narration's moment as ${flat ? 'a' : 'an'} ${cartoon}. The brief is written in film language (macro, close-up, over-the-shoulder, hands, a page of text, an empty street, "no people"); the ${flat ? 'cartoon' : 'stage'} TRANSLATES it, and that is correct, never a fault: ${translates}
- physics: nothing is wrong with the world: every object is held in a character's hand (drawn into the pose), standing on a surface (table, counter, floor) or visibly flying; NOTHING FLOATS in the air (${cutOutExamples(v) ? 'a pipe, paper, chalk or jug' : 'a cup, paper, tool or lamp'} hanging beside someone is a 3 at most); objects have plausible sizes next to a person; no part of a building (a window, a door) loose in the scene; no text cut off at the frame edge and no label printed twice. One floating object makes this below 6.
${ownDevices}${guide.pacing.onScreenText === 'words' ? '' : `- NO WORDS ON THE PICTURE is this channel's rule (the captions carry the narration${guide.pacing.onScreenText === 'marks' ? '; only "!" or "?" marks' : ''}): never ask for a tag, label, lower third, caption card or dashed box, and never mark a scene down for not having one. The small corner label (an invented character, an illustration) is the only text and is correct.\n`}${sets}
issues: short concrete fixes a choreographer can act on in a ${flat ? 'cartoon' : 'staged scene'} (positions, spacing, a missing reaction, a cut-off figure or pop, an unreadable prop) ${examples}.`;
}

export function lookPrompt(scenes: readonly LookScene[]): string {
  return ['SCENES (two frames each, in this order):', ...scenes.map((s) => `- ${s.id}${s.shotKey ? ` (shot ${s.shotKey})` : ''}: ${s.brief.slice(0, 400)}${s.light ? ` | time of day: ${s.light} (a colour grade over the scene)` : ''}`), 'Score every scene by its id.'].join('\n');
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

/** A scene's score from the judge's answer (missing: null). */
export function scoreOf(s: LookScene, answer: LookJudgeOutput['scenes'][number] | undefined, threshold: number): LookSceneScore | null {
  if (!answer) return null;
  const score = Math.min(answer.styleMatch, answer.legibility, answer.composition, answer.onBrief, answer.physics);
  return { id: s.id, shotKey: s.shotKey, styleMatch: answer.styleMatch, legibility: answer.legibility, composition: answer.composition, onBrief: answer.onBrief, score, issues: answer.issues, ok: score >= threshold, restaged: false };
}

/** Scenes in batches of LOOK_BATCH_SCENES. */
export function batches<T>(items: readonly T[], size = LOOK_BATCH_SCENES): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
