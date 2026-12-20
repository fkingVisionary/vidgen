import { SceneOutput, type ShotInput, type StageWord } from '@docengine/animation';
import { episodeCamera, shotKey, ShotSpec, studioBoardSchema, type BoardStyle, type StudioBoard } from '@docengine/core';
import { emptyContent } from '@docengine/storyboard';
import { directReviewPrompt, directReviewSteps } from '../../../modules/animation/src/stage/direct-review.ts';
import { CHOREOGRAPHY_SHOTS_PER_CALL } from '../../../modules/animation/src/stage/inputs.ts';
import { timedCaptions } from '../../studio-episode-tracks.ts';
import { episodeTimeline } from './order-episode-engine.ts';

// Private, in-memory input for ONE opening per part. Neither the director's
// prompt nor its narration should appear in an API response, event or log.
export type StudioOpening = {
  index: number;
  shot: ShotInput;
  scene: SceneOutput;
  words: StageWord[];
  prompt: string;
  steps: string[];
  host: boolean;
  style: BoardStyle;
};

const framing = { wide: 'WIDE', medium: 'MEDIUM', detail: 'CLOSE_UP' } as const;
const movement = { still: 'STATIC', push: 'PUSH_IN', pan: 'PAN' } as const;

// Use the preview's framing and travel within the native camera's 1.6×
// limit. Camera keys reference actual words, never fabricated dialogue.
function cameraKeys(shot: keyof typeof framing, motion: keyof typeof movement, words: StageWord[]) {
  const first = words[0];
  if (!first) return [];
  const base = { wide: 1, medium: 1.19, detail: 1.42 }[shot];
  const zoom = motion === 'pan' ? Math.min(1.6, base * 1.2) : base;
  const keys: SceneOutput['camera'] = [{ at: first.id, zoom, x: motion === 'pan' ? .055 : 0, y: 0, ease: 'snap' }];
  const last = words.at(-1)!;
  if (motion !== 'still' && last.startMs > first.startMs) {
    keys.push({ at: last.id, zoom: motion === 'push' ? Math.min(1.6, zoom * 1.14) : zoom,
      x: motion === 'pan' ? -.055 : 0, y: 0, ease: 'smooth' });
  }
  return keys;
}

/** Compile native review inputs only. No model call, score, approval or whole-film cost estimate. */
export function prepareOpenings(board: StudioBoard, color: string): StudioOpening[] {
  const parsed = studioBoardSchema.safeParse(board);
  if (!parsed.success || !parsed.data.episode || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
    throw new Error('Check the episode, story timings and brand colour before preparing openings.');
  }
  const plan = parsed.data.episode;
  const timeline = episodeTimeline(plan);
  const cues = timedCaptions(plan, parsed.data.speed, timeline);
  return timeline.map(({ startMs, durationMs }, index) => {
    const part = plan.parts[index]!;
    const key = shotKey(index + 1);
    const title = part.title.replace(/[\p{C}\s]+/gu, ' ').trim() || 'Part ' + (index + 1);
    const endMs = startMs + Math.min(durationMs, 6000);
    const cue = cues.find(c => c.startMs >= startMs && c.startMs < endMs);
    const words = (cue?.words ?? []).filter(w => w.startMs < endMs && w.endMs > w.startMs)
      .map((w, i) => ({ id: 'w' + i, text: w.text, startMs: w.startMs, endMs: Math.min(endMs, w.endMs) }));
    const { shot: frame, motion } = episodeCamera(part) ?? { shot: 'wide', motion: 'still' };
    const style = part.style ?? parsed.data.style;
    const host = !!parsed.data.host && (part.host ?? parsed.data.scenes[index % 3]!.host);
    const description = `Open with a ${frame} view in the ${style} illustration style. ` +
      `Use ${color} as the accent. ${host ? 'Include the presenter.' : 'Keep the presenter off screen.'} ` +
      ({ still: 'Hold the camera still.', push: 'Push in slowly.', pan: 'Pan across the set.' })[motion];
    const shot: ShotInput = {
      key, sectionKey: 'SC' + String(index + 1).padStart(2, '0'), startMs, endMs, beatTitle: title, opener: true,
      treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: null, subjects: [], beatFunctions: [], sourcedImage: null,
      spec: ShotSpec.parse({
        ...emptyContent(), purpose: 'Introduce the story.', description, composition: frame,
        shotType: framing[frame], movement: { motion: movement[motion], intensity: 'LOW', note: '' },
        depiction: 'ILLUSTRATIVE',
      }),
    };
    // With no spoken word the brief still records the requested presenter
    // and movement. No fake word anchors are introduced into the staging.
    const scene = SceneOutput.parse({
      shotKey: key, set: null, colour: color, props: [], pops: [], shapes: [], camera: cameraKeys(frame, motion, words),
      actors: host && words[0] ? [{
        id: 'host', character: 'presenter', subjectKey: null, x: .5, height: .6, flip: false,
        enter: { at: words[0].id, from: 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false,
      }] : [],
    });
    const prompt = directReviewPrompt({ title, shots: [{ shot, scene, brief: shot.spec.description }],
      words, names: new Map(), total: 1 });
    return { index, shot, scene, words, prompt, host, style, steps: directReviewSteps(1, CHOREOGRAPHY_SHOTS_PER_CALL) };
  });
}
