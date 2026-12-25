import { z } from 'zod';
import type { QualityCheck } from './contracts/research.ts';
import type { ScriptContent } from './contracts/script.ts';

/**
 * One thing that failed a check of a story's script, whole, and the section to write again for it (null: the whole
 * script is at fault). A check's own text cannot say this: it lists the warnings of its group after what failed it,
 * and only the first few of a long list, so a fix read from it wrote sections again that were only remarked on, or the
 * whole script for one bad line (KI-974). Kept beside the check, as an optional field of the saved report.
 */
export const CheckFinding = z.object({ detail: z.string(), section: z.number().int().nullable() });
export type CheckFinding = z.infer<typeof CheckFinding>;

/** What failed a saved check, finding by finding; null where its report was saved without it. */
export function checkFindings(check: QualityCheck | { findings?: unknown }): CheckFinding[] | null {
  const read = z.array(CheckFinding).min(1).safeParse((check as { findings?: unknown }).findings);
  return read.success ? read.data : null;
}

/**
 * The section of the presenter's lines that is the episode's title, read word for word (SW-033); null where the
 * episode opens otherwise. Code writes that line from the title, so asking for it to be rewritten changes nothing.
 */
export function titleSection(content: Pick<ScriptContent, 'episode'> | null | undefined): number | null {
  const episode = content?.episode;
  return episode?.opening ? (episode.parts.find((p) => p.key === 'COLD_OPEN')?.seq ?? null) : null;
}
