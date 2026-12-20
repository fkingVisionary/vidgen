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
const pace = z.enum(['relaxed','natural','energetic']);
export const boardSceneSchema = z.strictObject({
  visual: line(180), narration: notes(700), caption: line(90), host: z.boolean(),
  shot: framing, motion: camera,
});
export const boardIdentitySchema = z.strictObject({
  style: z.enum(boardLooks), host: boardHostSchema.nullable(), accent: z.enum(['auto','en-AU','en-GB','en-US','en-IN']),
  speed: pace, format: z.enum(['youtube','shorts','tiktok','instagram']),
  captions: z.enum(['off','plain','boxed','highlight']), transition: z.enum(['cut','dissolve','wipe']),
  score: z.enum(['auto','quiet','piano','strings','pulse','ambient']), mix: z.int().min(0).max(100),
  sfx: z.enum(['off','chime','tap','sweep']),
});
// The server owns timings, delivery options and version history. A visual
// revision may also pin one of the renderer’s existing illustration styles.
export const partRevisionSchema = z.strictObject({
  index: z.int().min(0).max(9), shot: framing.exclude(['auto']), motion: camera.exclude(['auto']),
  style: z.enum(boardLooks).optional(),
});
export type PartRevision = z.infer<typeof partRevisionSchema>;

export const episodeStructures = {
  single: 'One story', anthology: 'Anthology', chapters: 'Chapters', countdown: 'Countdown',
} as const;

/** Whole seconds only. Give leftover seconds to the earliest parts. */
export function splitBoardSeconds(totalSeconds: number, count: number): number[] {
  if (!Number.isInteger(count) || count < 1 || count > 10 || !Number.isInteger(totalSeconds) || totalSeconds < count * 10 || totalSeconds > 7200) {
    throw new RangeError('Allow at least 10 seconds per part.');
  }
  return Array.from({ length: count }, (_, i) => Math.floor(totalSeconds / count) + Number(i < totalSeconds % count));
}

// Share one script budget between all parts, including a two-hour single story.
// Keep the editor and server on one validation rule, including pasted text.
export const episodeScriptLimit = 120_000;
export const episodeNarration = z.string().max(episodeScriptLimit).refine(
  s => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/u.test(s),
  'Remove unsupported characters from the narration.',
);

// Independent of the camera payload so a change can never silently replace
// both the script and the requested illustration.
export const scriptRevisionSchema = z.strictObject({
  index: z.int().min(0).max(9), pace,
  narration: episodeNarration.transform(text => text.trim())
    .refine(text => /[\p{L}\p{N}]/u.test(text), 'Add a spoken line.'),
});
export type ScriptRevision = z.infer<typeof scriptRevisionSchema>;

// Storyboards without an episode remain the original standalone 30-second sample.
// For episodes, the three shots specify the trailer separately from the running order.
export const boardEpisodeSchema = z.strictObject({
  minutes: z.int().min(1).max(120), structure: z.enum(['single', 'anthology', 'chapters', 'countdown']),
  deliveryCaptions: z.boolean().optional(),
  parts: z.array(z.strictObject({
    title: line(80), synopsis: notes(500), seconds: z.int().min(10).max(7200),
    shot: framing.exclude(['auto']).optional(), motion: camera.exclude(['auto']).optional(),
    narration: episodeNarration.optional(), pace: pace.optional(), style: z.enum(boardLooks).optional(), host: z.boolean().optional(),
  })).min(1).max(10),
}).refine(e => e.structure === 'single' ? e.parts.length === 1 : e.parts.length >= 2,
  'Use one part for one story and at least two for a collection.')
  .refine(e => e.parts.reduce((sum, part) => sum + part.seconds, 0) === e.minutes * 60,
    'The running order must match the selected duration.')
  .refine(e => e.parts.reduce((sum, part) => sum + (part.narration?.length ?? 0), 0) <= episodeScriptLimit,
    'Keep the full episode script within 120,000 characters.');
export type BoardEpisode = z.infer<typeof boardEpisodeSchema>;

// A missing override preserves the original rotating trailer preview and
// title card. An explicit choice pins the same test camera in both views.
export function episodeCamera(part: Pick<BoardEpisode['parts'][number], 'shot' | 'motion'>) {
  if (!part.shot && !part.motion) return null;
  return { shot: part.shot ?? 'wide', motion: part.motion ?? 'still' } as const;
}

/** A rehearsal brief, never an instruction to authorise work or skip a production check. */
export const studioBoardSchema = boardIdentitySchema.extend({
  version: z.literal(1), mode: z.enum(['auto','director']), approved: z.int().min(0).max(boardStages.length),
  research: notes(700), title: line(64), lettering: z.enum(['auto','serif','bold','mono']), outro: line(80),
  scenes: z.tuple([boardSceneSchema, boardSceneSchema, boardSceneSchema]),
  episode: boardEpisodeSchema.optional(),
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
  if (board.episode) {
    if (!boardEpisodeSchema.safeParse(board.episode).success) return { step: 0, message: 'Check the length and running order.' };
    const missing = board.episode.parts.findIndex(p => !p.title.trim());
    if (missing >= 0) return { step: 0, message: 'Add a title to part ' + (missing + 1) + ' of the running order.' };
  }
  if (board.scenes.some(s => !s.narration.trim())) return { step: 1, message: 'Write a line of narration for each scene.' };
  if (boardScript(board).length > 700) return { step: 1, message: 'Shorten the combined narration to 700 characters.' };
  if (board.scenes.some(s => !s.visual.trim())) return { step: 2, message: 'Describe the visual for each scene.' };
  if (board.host && !board.host.name.trim()) return { step: 3, message: 'Name your recurring host or remove the host.' };
  if (!board.title.trim()) return { step: 5, message: 'Give the opening a title.' };
  return null;
}
