import { z } from 'zod';

const short = (max: number) => z.string().trim().max(max).refine(s => !s.includes('\0'));
export const Kit = z.strictObject({
  name: short(80), audience: short(200), tone: short(120),
  look: z.enum(['editorial', 'paper', 'cinematic']),
  voice: z.enum(['studio', 'warm', 'bright']),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export const Creative = z.strictObject({ kit: Kit, script: short(5000) });
export const Edits = z.array(z.strictObject({
  second: z.int().min(0).max(7199), note: z.string().trim().min(1).max(300).refine(s => !s.includes('\0')),
})).max(12).refine(list => new Set(list.map(item => item.second)).size === list.length, 'Use one note per timestamp.');
