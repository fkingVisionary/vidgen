import { z } from 'zod';
import { boardEpisodeSchema, boardHostSchema, boardIdentitySchema, type StudioBoard } from './studio-board.ts';

// Transmit only the public-facing title of the requested card. No scripts,
// order or account IDs, presenter names, kit labels, sources or other titles.
export const studioProofSchema = z.strictObject({
  index: z.int().min(0).max(9),
  title: z.string().trim().min(1).max(80).refine(s => /[^\p{C}\p{Z}]/u.test(s) && !/[\p{Cc}\p{Cs}]/u.test(s)),
  seconds: z.array(z.int().min(10).max(7200)).min(1).max(10),
  structure: boardEpisodeSchema.shape.structure,
  style: boardIdentitySchema.shape.style, format: boardIdentitySchema.shape.format,
  host: boardHostSchema.omit({ name: true }).nullable(),
  color: boardHostSchema.shape.color,
  shot: boardEpisodeSchema.shape.parts.element.shape.shot,
  motion: boardEpisodeSchema.shape.parts.element.shape.motion,
}).refine(data => {
  const total = data.seconds.reduce((sum, n) => sum + n, 0);
  return data.index < data.seconds.length && total <= 7200 && total % 60 === 0 &&
    (data.structure === 'single' ? data.seconds.length === 1 : data.seconds.length > 1);
}, 'Check the story count and timing.');

export type StudioProofInput = z.infer<typeof studioProofSchema>;
export type StudioProof = {
  image: string; width: number; height: number; index: number; startMs: number; durationMs: number;
};
export type StudioProductionReport = {
  mode: 'rehearsal';
  plan: 'film' | 'anthology' | 'outline';
  issue: string | null;
  openings: {
    index: number; startMs: number; durationMs: number; readSeconds: number; words: number;
    shot: string; motion: string; style: string; presenter: boolean; explicitCamera: boolean;
  }[];
  transitions: number;
  estimatedCaptions: boolean;
};

export function proofInput(board: StudioBoard, color: string, index: number): StudioProofInput {
  const plan = board.episode;
  const part = plan?.parts[index];
  if (!part || !plan) throw new Error('Choose a story to proof.');
  const presenter = (part.host ?? board.scenes[index % 3]!.host) ? board.host : null;
  return studioProofSchema.parse({
    index, title: part.title, structure: plan.structure, seconds: plan.parts.map(p => p.seconds),
    style: part.style ?? board.style, color, format: board.format,
    host: presenter && {
      face: presenter.face, hair: presenter.hair, hairColor: presenter.hairColor,
      outfit: presenter.outfit, glasses: presenter.glasses, color: presenter.color,
    },
    shot: part.shot, motion: part.motion,
  });
}
