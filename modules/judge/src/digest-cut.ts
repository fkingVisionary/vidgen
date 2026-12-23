import { z } from 'zod';

/**
 * What the bound left out of a digest the Judge reads (KI-899): a digest is never cut without saying so. Built with
 * the digest (artifacts.ts, `bounded`), carried on the gate's artifact (`digestCut`), and kept with the judgement of a
 * digest the Judge's model read: in its JUDGEMENT_RECORDED event's data and its ledger row's request, as `digest`.
 * Absent everywhere: the Judge was shown all of it.
 */
export const DigestCut = z.object({
  /** The digest's length with nothing left out, and the bound it was held to (characters). */
  fullChars: z.number(),
  maxChars: z.number(),
  /** Characters of the artifact left out in all: the lines counted below, and the end. */
  cutChars: z.number(),
  /** Characters cut off the digest's end, mid-text (0: only whole lines of a listing were left out). */
  tailChars: z.number(),
  /**
   * Each list of shots, scenes or beats that lost lines: what a line is, how many it has, how many of them carry a
   * fault or a flag, and how many of each kind were left out.
   */
  listings: z.array(z.object({ section: z.string(), unit: z.string(), lines: z.number(), faults: z.number(), faultsLeftOut: z.number(), cleanLeftOut: z.number() })),
});
export type DigestCut = z.infer<typeof DigestCut>;

/** "3 shots", "1 clean scene". */
export const countOf = (n: number, unit: string, kind = '') => `${n} ${kind ? `${kind} ` : ''}${unit}${n === 1 ? '' : 's'}`;

const andList = (xs: readonly string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? ''));

/** The cut a judgement's event recorded (its data.digest); null: none, the Judge read the whole digest. */
export function digestCutOf(data: unknown): DigestCut | null {
  const cut = DigestCut.safeParse((data as { digest?: unknown } | null)?.digest);
  return cut.success ? cut.data : null;
}

/**
 * A cut in one plain sentence, what was left out first (the activity log shows it under the judgement's line): whether
 * only lines that passed were left out, or also lines with a fault or a flag, or the end of the text.
 */
export function digestCutWords(cut: DigestCut): string {
  const faults = cut.listings.filter((l) => l.faultsLeftOut > 0).map((l) => `${countOf(l.faultsLeftOut, l.unit)} with a fault or a flag`);
  const clean = cut.listings.filter((l) => l.cleanLeftOut > 0).map((l) => countOf(l.cleanLeftOut, l.unit, 'clean'));
  const tail = cut.tailChars > 0 ? [`the last ${cut.tailChars} characters`] : [];
  const kept = faults.length || tail.length ? '' : '; every line with a fault or a flag was read';
  return `The Judge read this in part. Left out: ${andList([...faults, ...clean, ...tail])}${kept} (${cut.fullChars} characters, over the ${cut.maxChars} the Judge reads).`;
}
