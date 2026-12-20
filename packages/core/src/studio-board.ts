import { z } from 'zod';

const line = (max: number) => z.string().max(max).refine(s => !/[\u0000-\u001f]/.test(s));
const notes = (max: number) => z.string().max(max).refine(s => !s.includes('\0'));
export const boardLooks = ['coast', 'woodcut', 'blueprint', 'noir', 'paper', 'pastel', 'desert', 'botanical', 'orbit', 'neon', 'monochrome', 'sunset'] as const;
export const boardStages = ['research', 'script', 'storyboard', 'artwork', 'voice', 'edit', 'qa'] as const;
export const boardHostSchema = z.strictObject({
  name: line(48), face: z.enum(['amber','tan','umber','rose']), hair: z.enum(['crop','wave','curls','bare']),
  hairColor: z.enum(['ink','chestnut','gold','silver']), outfit: z.enum(['jacket','sweater','shirt']),
  glasses: z.boolean(), color: z.string().regex(/^#[0-9a-f]{6}$/i),
});
const camera = z.enum(['auto','still','push','pan']);
const framing = z.enum(['auto','wide','medium','detail']);
export const boardSceneSchema = z.strictObject({
  visual: line(180), narration: notes(700), caption: line(90), host: z.boolean(),
  shot: framing, motion: camera,
});
export const boardIdentitySchema = z.strictObject({
  style: z.enum(boardLooks), host: boardHostSchema.nullable(), accent: z.enum(['auto','en-AU','en-GB','en-US','en-IN']),
  speed: z.enum(['relaxed','natural','energetic']), format: z.enum(['youtube','shorts','tiktok','instagram']),
  captions: z.enum(['off','plain','boxed','highlight']), transition: z.enum(['cut','dissolve','wipe']),
  score: z.enum(['auto','quiet','piano','strings','pulse','ambient']), mix: z.int().min(0).max(100),
  sfx: z.enum(['off','chime','tap','sweep']),
});
/** A rehearsal brief, never an instruction to authorise work or skip a production check. */
export const studioBoardSchema = boardIdentitySchema.extend({
  version: z.literal(1), mode: z.enum(['auto','director']), approved: z.int().min(0).max(boardStages.length),
  research: notes(700), title: line(64), lettering: z.enum(['auto','serif','bold','mono']), outro: line(80),
  scenes: z.tuple([boardSceneSchema, boardSceneSchema, boardSceneSchema]),
});
export type StudioBoard = z.infer<typeof studioBoardSchema>;
export type BoardHost = z.infer<typeof boardHostSchema>;
export type BoardIdentity = z.infer<typeof boardIdentitySchema>;
export type BoardScene = z.infer<typeof boardSceneSchema>;
export type BoardStyle = typeof boardLooks[number];

/** Use the same caption cue in the interactive player and in watermarked rehearsals. */
export function boardCaption(scene: Pick<BoardScene, 'caption' | 'narration'>, offset: number) {
  const text = scene.caption.trim() || scene.narration.trim();
  if (!text) return '';
  const words = text.match(/\S{1,30}/gu)!;
  const current = Math.min(words.length - 1, Math.floor(offset / 10 * words.length));
  let phrase = '', count = 0;
  for (const [i, word] of words.entries()) {
    if (count === 6 || (phrase && phrase.length + word.length + 1 > 36)) {
      if (i > current) break;
      phrase = '';
      count = 0;
    }
    phrase += (phrase ? ' ' : '') + word;
    count++;
  }
  return phrase;
}

export function boardScript(board: StudioBoard) {
  return board.scenes.map(s => s.narration.trim()).join('\n').trim();
}

export function boardIssue(board: StudioBoard) {
  if (board.scenes.some(s => !s.narration.trim())) return { step: 1, message: 'Write a line of narration for each scene.' };
  if (boardScript(board).length > 700) return { step: 1, message: 'Shorten the combined narration to 700 characters.' };
  if (board.scenes.some(s => !s.visual.trim())) return { step: 2, message: 'Describe the visual for each scene.' };
  if (board.host && !board.host.name.trim()) return { step: 3, message: 'Name your recurring host or remove the host.' };
  if (!board.title.trim()) return { step: 5, message: 'Give the opening a title.' };
  return null;
}
