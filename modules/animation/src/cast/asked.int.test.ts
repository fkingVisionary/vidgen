import { ALL_MOCK, ImageRefusedError, MockStorageProvider, createProviders } from '@docengine/providers';
import { PRESENTER_SET_KEYS } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { castIndex } from '../stage/inputs.ts';
import { askRedraw, askedAmong, askedNow, askedOf, redrawSettled, triedOf } from './asked.ts';
import { CastLibrary } from './service.ts';
import { ScriptedVision } from './testing.ts';

/**
 * KI-966: a drawing its owner asked for again, on the channel's library (MOCK images and storage). What a render makes of
 * it is held in stage-keep.int.test.ts; here, what is asked, what is refused, and what the drawing's record says.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

async function library() {
  const providers = { ...createProviders(ALL_MOCK), storage: new MockStorageProvider() };
  const seeded = await seedSayWhat(db, providers.storage, { voice: VOICE });
  if (seeded.skipped) throw new Error(seeded.reason);
  const cast = await CastLibrary.forChannel({ db, providers }, 'say-what');
  const person = async (key: string, name: string, real = false) =>
    (await cast.ensureCharacter({ key, name, description: 'a stern woman in her fifties', role: 'a judge', basis: real ? 'REAL_LABELLED' : 'GENERIC', ...(real ? { genericFigure: 'a stern judge in a black robe' } : {}), costume: 'a plain black robe', features: 'short grey hair' })).item;
  const judge = await person('the-judge', 'The judge');
  const pose = (await cast.ensurePose(judge.id, 'point')).item;
  const car = (await cast.ensureProp({ key: 'police-car', name: 'Police car', description: 'a white police car' })).item;
  const office = (await cast.ensureSet({ key: 'office', name: 'Office', description: 'a plain office with a desk' })).item;
  return { cast, storage: providers.storage, channelId: seeded.channelId, person, judge, pose, car, office };
}

describe('KI-966: a drawing its owner asks for again', () => {
  it('is noted on the drawing, seen by the estimate and the render, taken back, and settled once tried', { timeout: 120_000 }, async () => {
    const s = await library();
    expect((await castIndex(db, s.channelId)).asked).toBeUndefined();
    // What the record held before (its check) stays with the request on it.
    const before = (await db.castProp.findUniqueOrThrow({ where: { id: s.car.id } })).qa as Record<string, unknown> | null;
    const asked = await askRedraw(db, 'say-what', { kind: 'prop', id: s.car.id, note: '  it has three wheels ' }, 'editor');
    expect(asked).toMatchObject({ name: 'Police car', asked: { note: 'it has three wheels', by: 'editor' } });
    const { redrawAsked, ...rest } = (await db.castProp.findUniqueOrThrow({ where: { id: s.car.id } })).qa as Record<string, unknown>;
    expect(askedOf({ redrawAsked })?.note).toBe('it has three wheels');
    expect(rest).toEqual(before ?? {});

    // A person asked for again brings each pose; a pose asked for on its own is counted once.
    await askRedraw(db, 'say-what', { kind: 'pose', id: s.pose.id, note: 'six fingers' }, 'editor');
    expect((await castIndex(db, s.channelId)).asked).toEqual([{ kind: 'pose', key: 'the-judge/point' }, { kind: 'prop', key: 'police-car' }]);
    await askRedraw(db, 'say-what', { kind: 'character', id: s.judge.id, note: 'the collar is torn' }, 'editor');
    expect((await castIndex(db, s.channelId)).asked).toEqual([{ kind: 'character', key: 'the-judge' }, { kind: 'pose', key: 'the-judge/point' }, { kind: 'prop', key: 'police-car' }]);
    await askRedraw(db, 'say-what', { kind: 'pose', id: s.pose.id, note: null }, 'editor');
    await askRedraw(db, 'say-what', { kind: 'set', id: s.office.id, note: 'the window floats' }, 'editor');
    await askRedraw(db, 'say-what', { kind: 'set', id: s.office.id, note: null }, 'editor');

    // The render's side: the person before the things, only those asked for, and once tried it is not owed again.
    const drawn = [{ kind: 'prop', key: 'police-car' }, { kind: 'set', key: 'office' }, { kind: 'pose', key: 'the-judge/point' }, { kind: 'character', key: 'the-judge' }] as const;
    const renderId = randomUUID();
    expect(await askedAmong(db, s.channelId, drawn, renderId)).toEqual({ owed: [{ kind: 'character', key: 'the-judge' }, { kind: 'prop', key: 'police-car' }], done: [] });
    const car = { kind: 'prop', key: 'police-car' } as const;
    const tried = { note: 'it has three wheels', at: '2026-12-24T23:00:00.000Z', renderId, drawn: false };
    await redrawSettled(db, 'prop', s.car.id, tried);
    expect(await askedNow(db, s.channelId, car)).toBeNull();
    const after = (await db.castProp.findUniqueOrThrow({ where: { id: s.car.id } })).qa as Record<string, unknown>;
    expect(triedOf(after)).toEqual(tried);
    expect(after).toEqual({ ...(before ?? {}), redrawTried: tried });
    // The render's own later attempt reads it back; another render has nothing to do with it.
    expect((await askedAmong(db, s.channelId, drawn, renderId)).done).toEqual([{ ...car, ...tried }]);
    expect((await askedAmong(db, s.channelId, drawn, randomUUID())).done).toEqual([]);
  });

  it('is refused for a drawing not in use or not the channel’s, for the presenter, for a real person’s name in the note, while a video is being made, and on an archived channel', { timeout: 120_000 }, async () => {
    const s = await library();
    const ask = (kind: 'character' | 'pose' | 'prop' | 'set', id: string, note: string | null = 'draw it better') => askRedraw(db, 'say-what', { kind, id, note }, 'editor');
    await expect(ask('prop', randomUUID())).rejects.toThrow(/not found/i);
    await expect(ask('set', s.car.id)).rejects.toThrow(/not found/i);
    await expect(ask('prop', s.car.id, 'x')).rejects.toThrow();
    const other = await db.channel.create({ data: { slug: 'another', name: 'Another', niche: 'tests' } });
    await db.castProp.update({ where: { id: s.car.id }, data: { channelId: other.id } });
    await expect(ask('prop', s.car.id)).rejects.toThrow(/not found/i);
    await db.castProp.update({ where: { id: s.car.id }, data: { channelId: s.channelId } });
    // A pose of a person no longer in use is not in use either.
    await db.castCharacter.update({ where: { id: s.judge.id }, data: { status: 'RETIRED' } });
    await expect(ask('pose', s.pose.id)).rejects.toThrow(/not in use/);
    await db.castCharacter.update({ where: { id: s.judge.id }, data: { status: 'APPROVED' } });

    // The note is told to the painter: a real person's name never is.
    const real = await s.person('anna-lindqvist', 'Anna Lindqvist', true);
    await expect(ask('character', real.id, 'make her look like Lindqvist')).rejects.toThrow(/without the name \(lindqvist\)/);
    await expect(ask('character', real.id, 'the robe is torn')).resolves.toMatchObject({ name: 'Anna Lindqvist' });
    await db.castCharacter.update({ where: { id: real.id }, data: { key: 'say-what-presenter-2', name: 'The Say What? presenter', basis: 'FICTION' } });
    await expect(ask('character', real.id)).rejects.toThrow(/presenter: its drawing is made by hand/);
    // Where the presenter speaks from: the episode's own render paints it, and no story's would ever take the request up.
    const studio = (await s.cast.ensureSet({ key: PRESENTER_SET_KEYS[0], name: 'The studio', description: 'a warm desk area with shelves behind' })).item;
    await expect(ask('set', studio.id)).rejects.toThrow(/where the presenter speaks from/);
    // Taking a request back is never refused for what the note or the person is.
    await expect(ask('character', real.id, null)).resolves.toMatchObject({ asked: null });

    const project = await db.project.create({ data: { slug: 'p', title: 'P', topic: 'p', channelId: s.channelId } as Prisma.ProjectUncheckedCreateInput });
    const job = await db.job.create({ data: { projectId: project.id, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq: 1 } as Prisma.JobUncheckedCreateInput });
    await expect(ask('prop', s.car.id)).rejects.toThrow(/being made now/);
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED' } });
    await expect(ask('prop', s.car.id)).resolves.toMatchObject({ name: 'Police car' });
    await db.channel.update({ where: { id: s.channelId }, data: { status: 'ARCHIVED' } });
    await expect(ask('prop', s.car.id)).rejects.toThrow(/archived/);
  });
});

describe('KI-966: the note goes with every picture painted over the drawing, whichever step paints it', () => {
  const FAIL = { singleFigure: false };
  /** The library of a render, with a scripted asset QA; every picture's words, and the words the image service refuses. */
  async function rendering() {
    const s = await library();
    const ai = new ScriptedVision([{}]);
    const base = createProviders(ALL_MOCK);
    const prompts: string[] = [];
    const service = { refuses: null as string | null };
    const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image) as typeof base.image;
    image.generate = async (req) => {
      prompts.push(req.prompt);
      if (service.refuses && req.prompt.includes(service.refuses)) throw new ImageRefusedError('fake-images', 'the request was flagged');
      return base.image.generate(req);
    };
    const renderId = randomUUID();
    // The storage the first library's pictures are in: a pose is painted from its person's.
    const lib = await CastLibrary.forChannel({ db, providers: { ...base, storage: s.storage, ai, image }, renderId }, 'say-what');
    const ask = (kind: 'character' | 'pose' | 'prop' | 'set', id: string, note: string) => askRedraw(db, 'say-what', { kind, id, note }, 'editor');
    const told = (note: string) => prompts.filter((p) => p.includes(note)).length;
    const carNow = () => db.castProp.findUniqueOrThrow({ where: { id: s.car.id } });
    const CAR = { key: 'police-car', name: 'Police car', description: 'a white police car' };
    return { ...s, ai, lib, ask, told, carNow, CAR, prompts, service, renderId };
  }
  const tried = (renderId: string, note: string, drawn: boolean) => ({ note, at: expect.any(String), renderId, drawn });

  it('a redraw for another reason is told it and sees to the request; so is every later one, and the last word is kept', { timeout: 120_000 }, async () => {
    const t = await rendering();
    await t.ask('prop', t.car.id, 'it has three wheels');
    await t.lib.markDefect({ kind: 'prop', key: 'police-car' }, ['a second bonnet']);
    // The render's own pass over the cast draws it for the defect, not for the request.
    const made = await t.lib.ensureProp(t.CAR);
    expect(made.created).toBe(true);
    expect(t.prompts).toHaveLength(1);
    expect([t.told('it has three wheels'), t.told('a second bonnet')]).toEqual([1, 1]);
    const row = await t.carNow();
    expect([askedOf(row.qa), triedOf(row.qa)]).toEqual([null, tried(t.renderId, 'it has three wheels', true)]);
    const among = await askedAmong(db, t.channelId, [{ kind: 'prop', key: 'police-car' }], t.renderId);
    expect(among).toEqual({ owed: [], done: [{ kind: 'prop', key: 'police-car', ...triedOf(row.qa) }] });

    // The cast review sends it back for something else: the old fault is told with it, and what came of the request stays.
    await t.lib.ensureProp(t.CAR, { force: true, notes: ['the wrong blue'] });
    expect(t.prompts.at(-1)).toContain('it has three wheels');
    expect(t.prompts.at(-1)).toContain('the wrong blue');
    expect(triedOf((await t.carNow()).qa)).toEqual(triedOf(row.qa));
  });

  it('one that fails its check leaves the drawing and is tried once; a later picture that passes has drawn it', { timeout: 120_000 }, async () => {
    const t = await rendering();
    await t.ask('prop', t.car.id, 'it has three wheels');
    t.ai.verdicts = [FAIL];
    const failed = await t.lib.ensureProp(t.CAR, { force: true });
    expect([failed.created, failed.item.spriteAssetId]).toEqual([false, t.car.spriteAssetId]);
    const row = await t.carNow();
    expect([row.spriteAssetId, askedOf(row.qa), triedOf(row.qa)]).toEqual([t.car.spriteAssetId, null, tried(t.renderId, 'it has three wheels', false)]);
    t.ai.verdicts = [{}];
    expect((await t.lib.ensureProp(t.CAR, { force: true, notes: ['the wrong blue'] })).created).toBe(true);
    expect(t.prompts.at(-1)).toContain('it has three wheels');
    expect(triedOf((await t.carNow()).qa)).toEqual(tried(t.renderId, 'it has three wheels', true));
  });

  it('a pose drawn again keeps its own words, and one drawn again with its person is told its own note', { timeout: 120_000 }, async () => {
    const t = await rendering();
    const words = 'mid-dance, one knee up, both arms flung in the air';
    const dancing = (await t.lib.ensurePose(t.judge.id, 'dancing', { description: words })).item;
    await t.ask('pose', dancing.id, 'six fingers');
    // Nobody says the pose's words again after the story's first render.
    const again = await t.lib.ensurePose(t.judge.id, 'dancing', { force: true });
    expect(t.prompts.at(-1)).toContain(words);
    expect(t.prompts.at(-1)).toContain('six fingers');
    expect([again.item.description, triedOf(again.item.qa)]).toEqual([words, tried(t.renderId, 'six fingers', true)]);

    await t.ask('pose', dancing.id, 'her shoe is missing');
    await t.ask('character', t.judge.id, 'the collar is torn');
    const JUDGE = { key: 'the-judge', name: 'The judge', description: 'a stern woman in her fifties', role: 'a judge', basis: 'GENERIC' as const, costume: 'a plain black robe', features: 'grey hair' };
    await t.lib.ensureCharacter(JUDGE, { force: true });
    expect(triedOf((await db.castCharacter.findUniqueOrThrow({ where: { id: t.judge.id } })).qa)).toEqual(tried(t.renderId, 'the collar is torn', true));
    const withHer = await t.lib.ensurePose(t.judge.id, 'dancing');
    expect(withHer.created).toBe(true);
    expect(t.prompts.at(-1)).toContain('her shoe is missing');
    expect(t.prompts.at(-1)).toContain(words);
    expect([askedOf(withHer.item.qa), triedOf(withHer.item.qa)]).toEqual([null, tried(t.renderId, 'her shoe is missing', true)]);
  });

  it('a note the image service refuses is sent once: the drawing stays and says so, and a picture needed for another reason is drawn without it', { timeout: 120_000 }, async () => {
    const t = await rendering();
    t.service.refuses = 'covered in blood';
    await t.ask('prop', t.car.id, 'it is covered in blood');
    await expect(t.lib.ensureProp(t.CAR, { force: true })).rejects.toThrow(ImageRefusedError);
    const row = await t.carNow();
    expect([row.spriteAssetId, askedOf(row.qa), triedOf(row.qa)]).toEqual([t.car.spriteAssetId, null, { ...tried(t.renderId, 'it is covered in blood', false), refused: true }]);
    // The next picture of it is not told the note, so it can be drawn; what came of the request is still said.
    expect((await t.lib.ensureProp(t.CAR, { force: true, notes: ['the wrong blue'] })).created).toBe(true);
    expect(t.prompts.at(-1)).not.toContain('covered in blood');
    expect(triedOf((await t.carNow()).qa)).toMatchObject({ refused: true, drawn: false });

    // A person whose drawing failed a check is needed whatever the note: asked for once more without it.
    await t.ask('character', t.judge.id, 'she is covered in blood');
    await t.lib.markDefect({ kind: 'character', key: 'the-judge' }, ['two pupils in the left eye']);
    const JUDGE = { key: 'the-judge', name: 'The judge', description: 'a stern woman in her fifties', role: 'a judge', basis: 'GENERIC' as const, costume: 'a plain black robe', features: 'grey hair' };
    const before = t.prompts.length;
    const judge = await t.lib.ensureCharacter(JUDGE);
    expect([judge.created, judge.item.status]).toEqual([true, 'APPROVED']);
    expect(t.prompts.slice(before).map((p) => p.includes('covered in blood'))).toEqual([true, false]);
    expect(triedOf(judge.item.qa)).toMatchObject({ note: 'she is covered in blood', refused: true });
  });
});
