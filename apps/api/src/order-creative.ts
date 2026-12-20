import { boardIssue, boardScript, boardStages, studioBoardSchema } from '@docengine/core';
import { z } from 'zod';

const short = (max: number) => z.string().trim().max(max).refine(s => !s.includes('\0'));
export const Kit = z.strictObject({
  name: short(80), audience: short(200), tone: short(120),
  look: z.enum(['editorial', 'paper', 'cinematic']),
  voice: z.enum(['studio', 'warm', 'bright']),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export const Dislikes = (limit: number) => z.array(z.string().trim().min(1).max(120).refine(s => !/[\r\n\0]/u.test(s))).max(limit);
export const Direction = z.strictObject({
  structure: z.enum(['auto', 'chronological', 'mystery', 'explainer']),
  pace: z.enum(['auto', 'brisk', 'measured']),
  characters: short(500), visuals: short(500), narration: short(300), avoid: Dislikes(12),
});
export const Creative = z.strictObject({ kit: Kit, script: short(5000), direction: Direction.optional(), board: studioBoardSchema.optional() })
  .refine(({ board, script, direction }) => !board || (
    !direction && !boardIssue(board) && boardScript(board) === script &&
    board.approved === (board.mode === 'director' ? boardStages.length : 0)
  ), 'Review the storyboard and complete its checks before requesting a quote.');
export const Edits = z.array(z.strictObject({
  second: z.int().min(0).max(7199), note: z.string().trim().min(1).max(300).refine(s => !s.includes('\0')),
})).max(12).refine(list => new Set(list.map(item => item.second)).size === list.length, 'Use one note per timestamp.');
