import { ownerNotesWithStops, personRejection } from '@docengine/core';
import type { Database } from '@docengine/database';
import { sentences } from '@docengine/story/shared';
import { allBlocks } from './draft.ts';
import { loadById } from './store.ts';

/**
 * What a script is told besides its architecture and its evidence (KI-972), each thing in the place it belongs:
 *
 *   - the editor's brief: the words this version was asked for with, and why a person turned the last version down;
 *   - what the owner said about another story of the episode, under a heading of its own: an order to that story's
 *     writer is not one to this story's;
 *   - how the episode's other stories open and close, so that four stories in a row are not told the same way.
 */

// ── The editor's brief ───────────────────────────────────────────────────────

/** Why a person turned a script version down: the version, and their words. */
export interface ScriptRejection {
  version: number;
  notes: string;
}

/**
 * Why a person turned the project's newest script down (null: it is not turned down, or they said nothing). Their words
 * are kept on the approval only, so without this a new draft was paid for and made the same mistake again (KI-972).
 * `baseVersion`: the version being revised; the words are about the rejected version, not about an older one.
 */
export async function scriptRejection(
  db: Database,
  projectId: string,
  baseVersion: number | null,
): Promise<ScriptRejection | null> {
  const newest = await db.script.findFirst({
    where: { projectId },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, status: true },
  });
  if (newest?.status !== 'REJECTED' || (baseVersion !== null && baseVersion !== newest.version)) return null;
  const approvals = await db.approval.findMany({
    where: { projectId, scriptId: newest.id },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { gate: true, decision: true, notes: true, decidedBy: true },
  });
  const notes = personRejection(approvals);
  return notes ? { version: newest.version, notes } : null;
}

const plain = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The editor's brief for a version: why the last one was turned down first (left out when the notes already say it),
 * then the notes it was asked for with, then the owner's notes whose stop is not known (as they always were).
 */
export function editorBrief(o: {
  notes?: string | undefined;
  rejection: ScriptRejection | null;
  metadata: unknown;
}): string | null {
  const notes = o.notes?.trim() ?? '';
  const why = o.rejection && !plain(notes).includes(plain(o.rejection.notes)) ? o.rejection : null;
  const turnedDown = why ? `Script v${why.version} was turned down by the editor, who said: ${why.notes}` : '';
  const unplaced = ownerNotesWithStops(o.metadata).flatMap((n) => (n.stop === null ? [n.line] : []));
  return [turnedDown, notes, ...unplaced].filter(Boolean).join('\n') || null;
}

// ── What the owner said about another story ──────────────────────────────────

export const OWNER_SAID_HEADING = '# What the owner said about another story: apply only what is general';

/**
 * The owner's notes on another story's script, as the lines a prompt gets ([]: none). What they said about its finished
 * video is about pictures and sound: it goes to the storyboard, never to a writer.
 */
export function ownerSaid(metadata: unknown): string[] {
  const lines = ownerNotesWithStops(metadata).flatMap((n) => (n.stop === 'script' ? [`- ${n.line}`] : []));
  return lines.length ? ['', OWNER_SAID_HEADING, ...lines] : [];
}

// ── The episode's other stories ──────────────────────────────────────────────

/** How another story of the episode is told: its question, and its first and last sentences. */
export interface SiblingStory {
  question: string;
  opens: string;
  closes: string;
}

const LINE_MAX = 300;
const clip = (s: string) => (s.length > LINE_MAX ? `${s.slice(0, LINE_MAX - 1)}…` : s);

/** The first two and the last two sentences of a narration, in the order it is told. */
export function openingAndClosing(texts: readonly string[]): { opens: string; closes: string } {
  const all = sentences(texts.join('\n'));
  return { opens: clip(all.slice(0, 2).join(' ')), closes: clip(all.slice(-2).join(' ')) };
}

/** The other stories of the project's episode that have a script (approved, else under review), the oldest first. */
export async function siblingStories(
  db: Database,
  project: { id: string; episodeId: string | null },
): Promise<SiblingStory[]> {
  if (!project.episodeId) return [];
  const others = { episodeId: project.episodeId, kind: 'EPISODE_STORY', archivedAt: null, id: { not: project.id } } as const;
  const rows = await db.script.findMany({
    where: { status: { in: ['APPROVED', 'IN_REVIEW'] }, project: others },
    orderBy: [{ project: { createdAt: 'asc' } }, { projectId: 'asc' }, { version: 'desc' }],
    select: { id: true, projectId: true, status: true },
  });
  const out: SiblingStory[] = [];
  for (const projectId of new Set(rows.map((r) => r.projectId))) {
    const theirs = rows.filter((r) => r.projectId === projectId);
    const script = await loadById(db, (theirs.find((r) => r.status === 'APPROVED') ?? theirs[0]!).id);
    const texts = script ? allBlocks(script.draft).map((b) => b.text) : [];
    const question = script?.content?.centralQuestion.text.trim() ?? '';
    if (texts.length) out.push({ question: clip(question), ...openingAndClosing(texts) });
  }
  return out;
}

export const SIBLINGS_HEADING = "# The episode's other stories: style to avoid, not evidence";

/** The other stories as the lines a prompt gets ([]: none). */
export function renderSiblings(stories: readonly SiblingStory[]): string[] {
  if (!stories.length) return [];
  return [
    '',
    SIBLINGS_HEADING,
    'They are told in the same voice, minutes before or after this one. Open and close this story another way: ' +
      'not the same kind of question, not an opening built like theirs, not their closing thought. ' +
      'Take no fact from them and never mention them.',
    ...stories.flatMap((s) => [
      s.question ? `- Its question: ${s.question}` : '- A story',
      `  It opens: ${s.opens}`,
      `  It closes: ${s.closes}`,
    ]),
  ];
}
