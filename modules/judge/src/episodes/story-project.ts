import {
  MAX_OWNER_NOTES,
  ownerNoteLine,
  ownerNotesMetadata,
  productionMinutes,
  type CarriedOwnerNote,
  type EpisodeSettings,
  type MinuteRange,
  type OwnerNoteStop,
} from '@docengine/core';
import type { EpisodeCandidate, Prisma } from '@docengine/database';
import type { CreateProjectExtra } from '@docengine/pipeline';
import type { EpisodeSnapshot, ResumeSnap } from './director-ctx.ts';
import { connectiveMidpointsSec } from './running-order.ts';
import { runtimeWindowSec, storySec } from './runtime.ts';

/**
 * What a story's project starts with when the Director commissions it (docs/design/ANTHOLOGY_EPISODES.md §6.1), for a
 * story of the episode (steps/commissioning.ts) and for its standby (steps/runtime-actions.ts) alike: its title, topic
 * and research brief from the pitch, the owner's notes on the story made first, each with the stop it was given at, and
 * the length it aims at where the stories already written leave less room than the format gives each (KI-972).
 */

/** The longest topic a project takes from a pitch's premise (characters). */
const TOPIC_MAX = 500;

/** The end of a sentence: not after an initial or a two-letter abbreviation ("Dr.", "St."). Its last word is kept. */
const SENTENCE_END = /(\p{L}{3,}|\d)["'”’)]*[.!?…]["'”’)]*(?=\s+["'“‘(]?\p{Lu})/gu;

/** The longer ones a name follows ("Capt. George Meredith"): a topic that ended there would lose the person's name. */
const BEFORE_A_NAME: ReadonlySet<string> = new Set(
  (
    'Mrs Messrs Mme Mlle Ste Prof Rev Hon Gov Sen Rep Pres Supt Insp Capt Gen Col Maj Lieut Sgt Cpl Pvt Cmdr Adm ' +
    'Bros Inc Ltd Corp'
  ).split(' '),
);

/**
 * A pitch's premise as a project's topic: whole when it fits; else up to its last full sentence, or to its last whole
 * word when that sentence would leave less than half of it (KI-972: a cut in the middle of a word lost the ending).
 */
export function storyTopic(premise: string, max = TOPIC_MAX): string {
  const text = premise.trim();
  if (text.length <= max) return text;
  let sentence = 0;
  for (const m of text.matchAll(SENTENCE_END)) {
    if (BEFORE_A_NAME.has(m[1]!)) continue;
    const end = m.index + m[0].length;
    if (end > max) break;
    sentence = end;
  }
  if (sentence >= max / 2) return text.slice(0, sentence);
  const head = text.slice(0, max - 1);
  // The last space of the head, unless the head ends exactly at a word's end.
  const word = /\s/.test(text[max - 1]!) ? head.length : head.search(/\s\S*$/);
  return `${(word > 0 ? head.slice(0, word) : head).replace(/[\s,;:–—-]+$/, '')}…`;
}

/**
 * The research brief a commissioned story starts with (§6.1): the event's own name and year first (the title is
 * written to be clicked, not to be searched for: KI-972), its angle, its evidence notes and its rights cautions.
 */
export function researchBrief(c: {
  subjectKey: string;
  angle: string;
  evidenceNotes: string;
  risks: unknown;
}): string[] {
  const risks = (Array.isArray(c.risks) ? c.risks : []).filter(
    (r): r is { kind: string; detail: string } => typeof (r as { detail?: unknown } | null)?.detail === 'string',
  );
  return [
    `Event: ${c.subjectKey}`,
    `Angle: ${c.angle}`,
    `Evidence: ${c.evidenceNotes}`,
    ...risks.map((r) => `Caution (${String(r.kind).toLowerCase().replace(/_/g, ' ')}): ${r.detail}`),
  ];
}

/**
 * The longest a story commissioned now should aim to run, in whole minutes (null: the format's own range stands): what
 * is left of the episode's longest runtime after its presenter's parts and the stories already written, shared by the
 * stories still to write, and never under the format's shortest story and a minute. It is an aim, never a reason to
 * refuse a script: runtimeTarget keeps the format's maximum beside it.
 *
 * With no story written yet nothing is taken off: the even share of an episode with no fixed story is the format's
 * range already, and a shorter aim for every story would bring the whole episode down to where the Director commissions
 * one story more to fill it.
 */
export function storyAimMinutes(o: {
  windowMaxSec: number;
  connectiveSec: number;
  writtenSec: readonly number[];
  toWrite: number;
  minutes: MinuteRange;
}): number | null {
  if (!o.writtenSec.length || o.toWrite < 1) return null;
  const leftSec = o.windowMaxSec - o.connectiveSec - o.writtenSec.reduce((n, s) => n + s, 0);
  const aim = Math.min(o.minutes.max, Math.max(o.minutes.min + 1, Math.floor(leftSec / o.toWrite / 60)));
  return aim < o.minutes.max ? aim : null;
}

/**
 * The length of each of these stories that is written, in seconds: its approved narration, else its approved script's
 * estimate, else the script under review. A story with no script has none.
 */
async function writtenStoriesSec(tx: Prisma.TransactionClient, projectIds: readonly string[]): Promise<number[]> {
  if (!projectIds.length) return [];
  const rows = await tx.script.findMany({
    where: { projectId: { in: [...projectIds] }, status: { in: ['APPROVED', 'IN_REVIEW'] } },
    orderBy: { version: 'desc' },
    select: { id: true, projectId: true, status: true, estimatedDurationSec: true },
  });
  const scripts = projectIds.flatMap((id) => {
    const theirs = rows.filter((s) => s.projectId === id);
    return theirs.find((s) => s.status === 'APPROVED') ?? theirs[0] ?? [];
  });
  const voices = await tx.voiceAssembly.findMany({
    where: { scriptId: { in: scripts.map((s) => s.id) }, status: 'APPROVED', complete: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { scriptId: true, totalDurationMs: true },
  });
  return scripts.flatMap((s) => {
    const voice = voices.find((v) => v.scriptId === s.id);
    return voice ? [storySec(voice.totalDurationMs)] : s.estimatedDurationSec ? [s.estimatedDurationSec] : [];
  });
}

/** How much of the owner's words a stop's note keeps (service.ts); the answer beside it has them all. */
const NOTE_KEPT = 4000;

/** The hold kinds of the two stops of an episode made one story first, and the stop each is. */
const STOP_OF: Partial<Record<string, OwnerNoteStop>> = { 'first-script': 'script', 'first-watch': 'watch' };

/**
 * The stop each of the owner's notes was given at (KI-972). The note itself does not say; the owner's answer to the
 * stop (EPISODE_RESUMED, written with the note) does: the answer with the note's words, the nearest in time where the
 * same words were said twice. Null: no answer has them. KI-1008: `story`, the number of the story it was said about
 * (absent: story 1, the only one stopped at before stories could be made one at a time; null: it is out since).
 */
export function stopsOfNotes(
  notes: readonly { text: string; createdAt: Date; story?: number | null }[],
  answers: readonly Pick<ResumeSnap, 'action' | 'kind' | 'note' | 'createdAt'>[],
): CarriedOwnerNote[] {
  const atStops = answers.filter((a) => a.action === 'CHANGE' && !!STOP_OF[a.kind ?? '']);
  return notes.map((n) => {
    const apart = (a: { createdAt: Date }) => Math.abs(a.createdAt.getTime() - n.createdAt.getTime());
    const said = atStops.filter((a) => a.note?.slice(0, NOTE_KEPT) === n.text).sort((a, b) => apart(a) - apart(b));
    return { line: ownerNoteLine(n.text, n.story), stop: STOP_OF[said[0]?.kind ?? ''] ?? null };
  });
}

/**
 * The owner's notes at the stops of an episode made one story first (its episode notes, not dismissed): the newest,
 * the oldest of them first.
 */
async function episodeOwnerNotes(
  tx: Prisma.TransactionClient,
  episodeId: string,
  resumes: readonly ResumeSnap[],
): Promise<CarriedOwnerNote[]> {
  const notes = await tx.reviewNote.findMany({
    where: { targetKind: 'episode', targetRef: episodeId, status: { not: 'DISMISSED' } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: MAX_OWNER_NOTES,
    select: { text: true, createdAt: true, projectId: true },
  });
  const live = await tx.episodeCandidate.findMany({
    where: { episodeId, projectId: { not: null }, status: { in: ['ACCEPTED', 'RESEARCHING'] } },
    orderBy: [{ rank: 'asc' }, { createdAt: 'asc' }],
    select: { projectId: true },
  });
  // The story's place in the episode, as its page numbers it (null: the story is out since).
  const placeOf = (projectId: string | null) => live.findIndex((c) => c.projectId === projectId) + 1 || null;
  return stopsOfNotes(notes.map((n) => ({ ...n, story: placeOf(n.projectId) })).reverse(), resumes);
}

/** The aim of a story commissioned beside `beside` (the live stories' projects) into an episode of `stories`. */
async function aimBeside(
  tx: Prisma.TransactionClient,
  settings: EpisodeSettings | null,
  beside: readonly string[],
  stories: number,
): Promise<number | null> {
  // Settings that cannot be read say nothing about the length: the format's own range stands.
  if (!settings) return null;
  const writtenSec = await writtenStoriesSec(tx, beside);
  return storyAimMinutes({
    windowMaxSec: runtimeWindowSec(settings).maxSec,
    connectiveSec: connectiveMidpointsSec(settings.format, Math.max(1, stories)),
    writtenSec,
    toWrite: Math.max(1, stories - writtenSec.length),
    minutes: productionMinutes(settings.format),
  });
}

/** What createProject takes for a commissioned story, and the length it aims at (null: the format's own range). */
export interface StoryProject {
  input: { title: string; topic: string; description: string };
  extra: CreateProjectExtra;
  aimMaxMinutes: number | null;
}

/**
 * The project of a story the Director commissions (createProject's request and what it sets besides), read under the
 * caller's locks. `beside`: the episode's live stories; `stories`: how many it will tell with this one.
 */
export async function storyProject(
  tx: Prisma.TransactionClient,
  snap: Pick<EpisodeSnapshot, 'resumes'> & { episode: Pick<EpisodeSnapshot['episode'], 'settings' | 'oneStoryFirst'> },
  e: { id: string; channelId: string; channelGuideId: string; format: string },
  c: EpisodeCandidate,
  o: { beside: readonly string[]; stories: number; standby?: boolean },
): Promise<StoryProject> {
  // Made one story first (PILOT-SAFE-1): what the owner said about each story watched so far goes into this one's briefs.
  const ownerNotes = snap.episode.oneStoryFirst ? await episodeOwnerNotes(tx, e.id, snap.resumes) : [];
  const aimMaxMinutes = await aimBeside(tx, snap.episode.settings, o.beside, o.stories);
  return {
    input: { title: c.title.slice(0, 200), topic: storyTopic(c.premise), description: c.hook.slice(0, 5000) },
    extra: {
      kind: 'EPISODE_STORY',
      episodeId: e.id,
      channelId: e.channelId,
      channelGuideId: e.channelGuideId,
      format: e.format,
      metadata: {
        researchBrief: researchBrief(c),
        episode: { episodeId: e.id, candidateKey: c.candidateKey, ...(o.standby ? { standby: true } : {}) },
        ...ownerNotesMetadata(ownerNotes),
        ...(aimMaxMinutes ? { aimMaxMinutes } : {}),
      },
    },
    aimMaxMinutes,
  };
}
