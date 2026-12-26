import { Prisma, type Database } from '@docengine/database';
import { CastRedrawAsked, CastRedrawInput, CastRedrawTried, PRESENTER_SET_KEYS, type CastRedrawKind } from '@docengine/core';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import { findChannel, getEffectiveGuide } from '../channel/service.ts';
import { untagged } from '../stage/story-keys.ts';
import { isPresenter, visualPolicy } from '../visual-policy.ts';
import { nameWordsIn } from './prompts.ts';

/**
 * KI-966: a drawing its owner wants made again. A story keeps its people, places and things from one render to the next
 * (SW-139, SW-188), so one that came out wrong and passed its checks stayed for good, and a note on a scene stages the
 * scene again with the same drawing. The owner now asks for it on the channel's page: nothing is drawn or paid for then.
 * The next render that uses the drawing makes it once more, told what was wrong, in the way the cast review's own redraws
 * are made (one that fails its check leaves the drawing as it was), and its price counts it.
 *
 * The library itself (cast/service.ts) tells the note to every picture it paints over the drawing and writes what came
 * of it with that picture, so it does not matter which step of the render paints it: the redraw asked for, one for the
 * channel's new image model, a failed check, the cast review.
 */
export function askedOf(qa: unknown): CastRedrawAsked | null {
  const r = CastRedrawAsked.safeParse((qa as { redrawAsked?: unknown } | null)?.redrawAsked);
  return r.success ? r.data : null;
}

/** What came of the last redraw asked for, as the drawing's record has it. */
export function triedOf(qa: unknown): CastRedrawTried | null {
  const r = CastRedrawTried.safeParse((qa as { redrawTried?: unknown } | null)?.redrawTried);
  return r.success ? r.data : null;
}

/**
 * What the drawing's owner says is wrong with it: told to every picture painted over it, while it is asked for and after
 * (a later redraw for another reason must not bring the fault back). Null: nothing, or a note the image provider refused.
 */
export function ownersNote(qa: unknown): string | null {
  const tried = triedOf(qa);
  return askedOf(qa)?.note ?? (tried && !tried.refused ? tried.note : null);
}

/**
 * The owner's note the drawing in use was made with (KI-980): it shows what they asked for, whatever its first words
 * say. Null where none was, and where the picture told their note failed its check and the one before it stayed.
 */
export function noteDrawn(qa: unknown): string | null {
  const tried = triedOf(qa);
  return tried?.drawn ? tried.note : null;
}

/**
 * What a new picture's record keeps of the request on the drawing it was painted over (`qa`), told its note: a request is
 * seen to by the picture that was told it, `passed` or not; one that had failed before is drawn once a picture passes.
 */
export function requestCarried(qa: unknown, renderId: string, passed: boolean): { redrawTried?: CastRedrawTried } {
  const [asked, tried] = [askedOf(qa), triedOf(qa)];
  const at = new Date().toISOString();
  if (asked) return { redrawTried: { note: asked.note, at, renderId, drawn: passed } };
  if (!tried) return {};
  return { redrawTried: passed && !tried.drawn && !tried.refused ? { ...tried, at, renderId, drawn: true } : tried };
}

const TABLE: Record<CastRedrawKind, Prisma.Sql> = {
  character: Prisma.raw('cast_characters'),
  pose: Prisma.raw('cast_poses'),
  prop: Prisma.raw('cast_props'),
  set: Prisma.raw('cast_sets'),
};

/** The record with these fields written over it, in one statement: a render's own notes on the drawing are never lost. */
const write = (db: Pick<Database, '$executeRaw'>, kind: CastRedrawKind, id: string, fields: { redrawAsked?: CastRedrawAsked; redrawTried?: CastRedrawTried }, where = Prisma.sql`status = 'APPROVED'`) =>
  db.$executeRaw`UPDATE ${TABLE[kind]} SET qa = ((CASE WHEN jsonb_typeof(qa) = 'object' THEN qa ELSE '{}'::jsonb END) - 'redrawAsked') || ${JSON.stringify(fields)}::jsonb WHERE id = ${id}::uuid AND ${where}`;

interface Drawing {
  /** Its key in the library (a pose's: its person's). */
  key: string;
  name: string;
  status: string;
  /** The person it shows, where it shows one. */
  person: { key: string; name: string; real: boolean } | null;
}

/** The drawing with this id, where it is one of the channel's. */
async function drawingOf(db: Database, channelId: string, kind: CastRedrawKind, id: string): Promise<Drawing | null> {
  if (kind === 'character' || kind === 'pose') {
    const select = { key: true, name: true, status: true, channelId: true, basis: true } as const;
    const pose = kind === 'pose' ? await db.castPose.findUnique({ where: { id }, select: { poseKey: true, status: true, character: { select } } }) : null;
    const c = kind === 'pose' ? pose?.character : await db.castCharacter.findUnique({ where: { id }, select });
    if (!c || c.channelId !== channelId) return null;
    const person = { key: c.key, name: c.name, real: c.basis === 'REAL_LABELLED' };
    return pose ? { key: c.key, name: `${c.name}, ${pose.poseKey}`, status: c.status === 'APPROVED' ? pose.status : c.status, person } : { key: c.key, name: c.name, status: c.status, person };
  }
  const select = { key: true, name: true, status: true, channelId: true } as const;
  const row = kind === 'prop' ? await db.castProp.findUnique({ where: { id }, select }) : await db.castSet.findUnique({ where: { id }, select });
  return row && row.channelId === channelId ? { key: row.key, name: row.name, status: row.status, person: null } : null;
}

/**
 * Asks for a drawing to be made again in the next render that uses it, or takes that back (`note` null). Refused while a
 * video of the channel is waiting or being made (its price was agreed without this drawing), for the channel's presenter
 * (it has one drawing, made by hand) and the places the presenter speaks from (no story's render draws them, so it would
 * be asked for ever), and for a note that names a real person: the note is part of what the painter is told, and a real
 * person is never drawn by name.
 */
export async function askRedraw(db: Database, channelRef: string, raw: CastRedrawInput, actor: string): Promise<{ name: string; asked: CastRedrawAsked | null }> {
  const input = CastRedrawInput.parse(raw);
  const channel = await findChannel(db, channelRef);
  if (channel.status === 'ARCHIVED') throw new ConflictError('This channel is archived: bring it back before changing its drawings');
  const drawing = await drawingOf(db, channel.id, input.kind, input.id);
  if (!drawing) throw new NotFoundError('Drawing', input.id);
  if (drawing.status !== 'APPROVED') throw new ConflictError(`"${drawing.name}" is not in use: a render draws it by itself when it needs it`);
  if (input.note !== null && input.kind === 'set' && (PRESENTER_SET_KEYS as readonly string[]).includes(drawing.key)) {
    throw new ConflictError(`"${drawing.name}" is where the presenter speaks from: a story's video does not draw it, so it cannot be asked for here`);
  }
  if (input.note !== null && drawing.person) {
    const guide = await getEffectiveGuide(db, channel.id);
    if (isPresenter(visualPolicy(guide.content.profile), untagged(drawing.person.key), drawing.person.name)) throw new ConflictError(`"${drawing.person.name}" is the channel's presenter: its drawing is made by hand and is never drawn again by a render`);
    const named = drawing.person.real ? nameWordsIn(drawing.person.name, input.note) : [];
    if (named.length) throw new ConflictError(`Say what is wrong without the name (${named.join(', ')}): a real person is drawn as a general figure, never by name`);
  }
  const busy = await db.job.findFirst({ where: { type: 'ANIMATION_RENDER', status: { in: ['QUEUED', 'RUNNING'] }, project: { channelId: channel.id } }, select: { id: true } });
  if (busy) throw new ConflictError('A video of this channel is being made now: ask again when it is finished');
  const asked = input.note === null ? null : { note: input.note, by: actor.slice(0, 200), at: new Date().toISOString() };
  if (!(await write(db, input.kind, input.id, asked ? { redrawAsked: asked } : {}))) throw new ConflictError(`"${drawing.name}" is not in use any more: reload the page`);
  return { name: drawing.name, asked };
}

/** A drawing of a render's cast, by its library key ("person/pose" for a pose). */
export interface AskedDrawing {
  kind: CastRedrawKind;
  key: string;
}

/** A drawing's row in the channel's library, where it is approved. */
async function rowOf(db: Database, channelId: string, d: AskedDrawing): Promise<{ id: string; qa: unknown } | null> {
  const [key, poseKey] = d.key.split('/') as [string, string | undefined];
  const where = { channelId_key: { channelId, key } };
  const select = { id: true, qa: true, status: true } as const;
  let row: { id: string; qa: unknown; status: string } | null = null;
  if (d.kind === 'pose') row = poseKey ? await db.castPose.findFirst({ where: { poseKey, character: { channelId, key } }, select }) : null;
  else if (d.kind === 'character') row = await db.castCharacter.findUnique({ where, select });
  else if (d.kind === 'prop') row = await db.castProp.findUnique({ where, select });
  else row = await db.castSet.findUnique({ where, select });
  return row?.status === 'APPROVED' ? row : null;
}

/** What is still asked of this drawing, read when its turn comes: a person drawn again brings their poses with them. */
export async function askedNow(db: Database, channelId: string, d: AskedDrawing): Promise<CastRedrawAsked | null> {
  return askedOf((await rowOf(db, channelId, d))?.qa);
}

/** Those of a render's drawings that were asked for again, a person before their poses; and those this render has seen to (`renderId`), in this attempt of its job or an earlier one. */
export async function askedAmong(db: Database, channelId: string, drawn: readonly AskedDrawing[], renderId: string): Promise<{ owed: AskedDrawing[]; done: (AskedDrawing & CastRedrawTried)[] }> {
  const order: Record<CastRedrawKind, number> = { character: 0, pose: 1, prop: 2, set: 3 };
  const owed: AskedDrawing[] = [];
  const done: (AskedDrawing & CastRedrawTried)[] = [];
  for (const { kind, key } of [...drawn].sort((a, b) => order[a.kind] - order[b.kind])) {
    const qa = (await rowOf(db, channelId, { kind, key }))?.qa;
    const tried = triedOf(qa);
    if (askedOf(qa)) owed.push({ kind, key });
    else if (tried?.renderId === renderId) done.push({ kind, key, ...tried });
  }
  return { owed, done };
}

/** A redraw that was asked for has been tried and the drawing with this id stays: the request goes, and what came of it is on its record. */
export async function redrawSettled(db: Pick<Database, '$executeRaw'>, kind: CastRedrawKind, id: string, tried: CastRedrawTried): Promise<void> {
  await write(db, kind, id, { redrawTried: tried }, Prisma.sql`TRUE`);
}
