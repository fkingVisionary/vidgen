import type { Database, Prisma, Tx } from '@docengine/database';
import { z } from 'zod';
import { ideaWords } from '../ideas.ts';

/**
 * The stories the owner named in the pitch request (EpisodePitchInput.named, snapshotted in the episode's settings):
 * a binding request, not a hint. Each one is pitched (the writer is told to, and says which candidate is which), and
 * code checks the writer's mapping against the owner's words (namedMatches), then runs the guard and the probe on it
 * as on any story. One that survives is PINNED: it takes the first ranks, in the owner's order, without the owner
 * putting it first at Gate 1, and the variety rule never drops or demotes it. One that cannot be pitched (not mapped,
 * not found, or refused by the guard) is never dropped in silence: it is MISSING, with why in plain words, and the
 * Director holds the pitched episode for the owner (steps/pitching.ts namedHold), who answers it: KEEP_LOOKING (one
 * more pitch call for it, once: LOOKING until that job writes), DROP (its place goes to the next story), or SWAP (a
 * spare candidate takes its place, pinned there). Gate 1 approves only once none is MISSING or LOOKING.
 *
 * The state is an event on the frame project (EPISODE_NAMED_STORIES), written whole at each change: by the INITIAL
 * pitch, by a NAMED pitch (the one more look), and by the owner's answer (EpisodeService.resume). The newest is the
 * state; the older ones are its history.
 */

/** The frame project's event that holds the named stories' state (the newest is current). */
export const EPISODE_NAMED_STORIES = 'EPISODE_NAMED_STORIES';

export const NAMED_STATUSES = ['PINNED', 'MISSING', 'LOOKING', 'DROPPED'] as const;
export type NamedStatus = (typeof NAMED_STATUSES)[number];

/** One story the owner named, as it stands. */
export const NamedStory = z.object({
  /** Its number in the owner's request (1 = the first named). */
  named: z.number().int().min(1),
  /** The owner's words. */
  line: z.string(),
  status: z.enum(NAMED_STATUSES),
  /** PINNED: the candidate in its place. */
  key: z.string().nullable(),
  /** PINNED by the owner's SWAP: a spare candidate in its place. */
  swapped: z.boolean(),
  /** MISSING (and LOOKING, DROPPED: the last reason it was missing): why it could not be pitched, in plain words. */
  why: z.string().nullable(),
  /** The one more look (KEEP_LOOKING) is used. */
  lookedAgain: z.boolean(),
});
export type NamedStory = z.infer<typeof NamedStory>;

export const NamedStoriesData = z.looseObject({ episodeId: z.string(), stories: z.array(NamedStory) });
export type NamedStoriesData = z.infer<typeof NamedStoriesData>;

/** The named stories' state, from the newest EPISODE_NAMED_STORIES event (null: the episode has none). */
export interface NamedState {
  eventId: string;
  at: Date;
  stories: NamedStory[];
}

type Db = Database | Tx;

export async function readNamed(db: Db, frameProjectId: string): Promise<NamedState | null> {
  const ev = await db.projectEvent.findFirst({ where: { projectId: frameProjectId, type: EPISODE_NAMED_STORIES }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, createdAt: true, data: true } });
  if (!ev) return null;
  const d = NamedStoriesData.safeParse(ev.data);
  return d.success ? { eventId: ev.id, at: ev.createdAt, stories: d.data.stories } : null;
}

/** Writes the named stories' state whole (in the caller's transaction). */
export async function writeNamed(tx: Tx, w: { frameProjectId: string; episodeId: string; stories: NamedStory[]; message: string; jobId?: string }): Promise<void> {
  const data: NamedStoriesData = { episodeId: w.episodeId, stories: w.stories };
  await tx.projectEvent.create({ data: { projectId: w.frameProjectId, type: EPISODE_NAMED_STORIES, message: w.message.slice(0, 2000), data: data as unknown as Prisma.InputJsonValue, ...(w.jobId ? { jobId: w.jobId } : {}) } });
}

/** The candidates pinned first, in the owner's order. */
export function pinnedKeys(stories: readonly NamedStory[]): string[] {
  return [...stories].sort((a, b) => a.named - b.named).flatMap((s) => (s.status === 'PINNED' && s.key ? [s.key] : []));
}

/** The stories the owner still has to answer for (MISSING), and those being looked for again (LOOKING). */
export const unanswered = (stories: readonly NamedStory[]) => stories.filter((s) => s.status === 'MISSING' || s.status === 'LOOKING');

/** A named story's line, short enough for a button. */
export const shortLine = (line: string) => (line.length > 60 ? `${line.slice(0, 59)}…` : line);

/** The sentence the owner reads for a story that could not be pitched. */
export const missingSentence = (s: Pick<NamedStory, 'line' | 'why'>) => `We could not confirm "${s.line}": ${s.why ?? 'the pitch did not include it'}.`;

/**
 * Whether a candidate is the story the owner named, by code: at least half of the content words of the owner's line
 * (ideaWords: no stop words, no plural s; one at least) are in the candidate's title or canonical name. The writer
 * says which candidate is which; this checks it, so a mapping the words do not bear out is not taken on trust.
 */
export function namedMatches(line: string, c: { title: string; subjectKey: string }): boolean {
  const words = ideaWords(line);
  const text = `${c.title} ${c.subjectKey}`;
  if (!words.size) return text.toLowerCase().includes(line.toLowerCase().trim());
  const have = ideaWords(text);
  const shared = [...words].filter((w) => have.has(w)).length;
  return shared >= Math.max(1, Math.ceil(words.size / 2));
}

/**
 * Which candidate each named line is (index i: the line numbered i + 1), from the writer's mapping as code checks it:
 * the one candidate that says it is that line and whose words bear it out. Otherwise null, with why in plain words.
 */
export function mapNamed(lines: readonly string[], keyed: readonly { key: string; c: { title: string; subjectKey: string; named?: number | null } }[]): { key: string | null; why: string | null }[] {
  return lines.map((line, i) => {
    const claimants = keyed.filter((k) => k.c.named === i + 1);
    const matching = claimants.filter((k) => namedMatches(line, k.c));
    if (matching.length === 1) return { key: matching[0]!.key, why: null };
    if (matching.length > 1) return { key: null, why: 'the pitch gave more than one story for it' };
    if (claimants.length) return { key: null, why: `the story the pitch gave for it ("${claimants[0]!.c.title}") is not it` };
    return { key: null, why: 'the pitch did not include it' };
  });
}

/** Why the probe left a named story out, in plain words. */
export const NAMED_NOT_FOUND = 'a search for it found nothing, so it cannot be researched';

/**
 * Puts `front` first among the episode's PITCHED candidates, in the order given, and the others after them in the order
 * they stand: the pitched candidates' own rank values, handed out again (no rank is added, none is lost, so a later
 * repitch ranks after the same last rank). A key in `front` that is not a pitched candidate is passed over.
 */
export async function rankPitched(tx: Tx, episodeId: string, front: readonly string[]): Promise<void> {
  const keyNumber = (key: string) => Number(key.slice(1));
  const pitched = (await tx.episodeCandidate.findMany({ where: { episodeId, status: 'PITCHED' }, select: { id: true, candidateKey: true, rank: true } })).sort((a, b) => a.rank - b.rank || keyNumber(a.candidateKey) - keyNumber(b.candidateKey));
  const firsts = front.flatMap((key) => pitched.filter((c) => c.candidateKey === key));
  const next = [...firsts, ...pitched.filter((c) => !front.includes(c.candidateKey))];
  const ranks = pitched.map((c) => c.rank);
  for (const [i, c] of next.entries()) if (c.rank !== ranks[i]) await tx.episodeCandidate.update({ where: { id: c.id }, data: { rank: ranks[i]! } });
}
