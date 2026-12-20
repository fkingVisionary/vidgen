import {
  episodeCamera, studioBoardSchema, studioEngineIssue, studioProofSchema,
  type StudioBoard, type StudioProductionReport, type StudioProof, type StudioProofInput,
} from '@docengine/core';
import { DomainError } from '@docengine/pipeline';
import { scriptStats } from '../../studio-episode-tracks.ts';
import { episodeTimeline, previewJoins } from './order-episode-engine.ts';
import { episodePanel, episodePictureInput } from './order-episode-rehearsal.ts';
import { prepareOpenings } from './studio-opening.ts';

// This is a visual-only projection. The renderer never needs any other title,
// a full private brief or an account identifier for a single frame.
function proofBoard(input: StudioProofInput) {
  const scene = { visual: '', narration: '', caption: '', host: false, shot: 'auto', motion: 'auto' };
  return studioBoardSchema.parse({
    version: 1, mode: 'auto', approved: 0, research: '', title: '', outro: '', lettering: 'auto',
    style: input.style, host: input.host && { ...input.host, name: '' },
    accent: 'auto', speed: 'natural', format: input.format, captions: 'off', transition: 'cut',
    score: 'quiet', mix: 0, sfx: 'off', scenes: [scene, scene, scene],
    episode: {
      structure: input.structure, minutes: input.seconds.reduce((sum, s) => sum + s, 0) / 60,
      parts: input.seconds.map((seconds, i) => ({
        title: i === input.index ? input.title : 'Part ' + (i + 1), synopsis: '', seconds,
        ...(i === input.index && { host: !!input.host, shot: input.shot, motion: input.motion }),
      })),
    },
  });
}

export async function renderProof(body: unknown): Promise<StudioProof> {
  const parsed = studioProofSchema.safeParse(body);
  if (!parsed.success) throw new DomainError('Check the title and timing before previewing a frame.', 400, 'INVALID_PROOF');
  const input = parsed.data;
  const board = proofBoard(input);
  const { startMs, durationMs } = episodeTimeline(board.episode!)[input.index]!;
  try {
    const film = episodePictureInput(board, input.color, 1);
    const png = await episodePanel(film, input.index);
    return {
      index: input.index, width: film.width, height: film.height, startMs, durationMs,
      image: png.toString('base64'),
    };
  } catch {
    throw new DomainError('Could not prepare the frame. Check the title or retry.', 422, 'FRAME_UNAVAILABLE');
  }
}

// A bounded, per-process concurrency guard for the CPU-only Sharp renderer.
// Do not queue a burst of previews alongside a customer's running rehearsal.
export function proofRenderer() {
  const active = new Set<string>();
  return async (member: string, body: unknown) => {
    if (active.has(member) || active.size >= 2) {
      throw new DomainError('A preview is being prepared. Retry shortly.', 429, 'PREVIEW_BUSY');
    }
    active.add(member);
    try { return await renderProof(body); } finally { active.delete(member); }
  };
}

// Derive a safe report from the authorised order snapshot. The renderer can
// use private script cues internally. Never return its prompt or raw words.
export function productionReport(board: StudioBoard, color: string): StudioProductionReport {
  const plan = board.episode;
  if (!plan) throw new DomainError('Choose an episode storyboard.', 409, 'NO_PLAN');
  const timeline = episodeTimeline(plan);
  const issue = studioEngineIssue(plan);
  const prepared = prepareOpenings(board, color);
  return {
    mode: 'rehearsal', plan: issue ? 'outline' : plan.structure === 'single' ? 'film' : 'anthology', issue,
    openings: prepared.map(({ index, shot, host, style }) => {
      const part = plan.parts[index]!;
      const { readSeconds, words } = scriptStats(part, board.speed);
      const { startMs, durationMs } = timeline[index]!;
      return {
        index, startMs, durationMs, readSeconds, words,
        shot: shot.spec.shotType!, motion: shot.spec.movement.motion!,
        explicitCamera: !!episodeCamera(part), style, presenter: host,
      };
    }),
    transitions: previewJoins(plan).length,
    estimatedCaptions: !!plan.deliveryCaptions,
  };
}
