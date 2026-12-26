import { SAY_WHAT_CHANNEL } from '@docengine/channel';
import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { STICK_BUILD } from './prompts.ts';
import { FACE_CLOSE_UP, PROPORTIONS_REASON } from './qa.ts';
import { CastLibrary, CastRejectedError } from './service.ts';

/**
 * Small drawing defects are caught and cleaned by the cast library itself
 * (MOCK images and storage, a scripted vision model, the seeded channels).
 * The owner saw two pupils in one eye of a dancer in the second live look
 * test of Say What?; nothing had caught it. Where the anchors are style only,
 * the QA of a character or a pose now lists its drawing defects as a required
 * answer, sees the face enlarged beside the whole figure (one more image in
 * the same call), and a defect is a rejection whose reason the next attempt
 * is told. History & Economics' QA is asked, and shown, what it always was.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };
const DANCER = { key: 'grey-bearded-dancer', name: 'A grey-bearded dancer', description: 'an old townsman who cannot stop dancing', role: 'a dancer', basis: 'GENERIC' as const, costume: 'a brown tunic, green hose and worn leather shoes', features: 'a long grey beard, a bald head' };
const DANCING = 'dancing wildly with both arms flung up and one knee raised';

/** Answers the asset QA from a queue of verdicts (the last repeats), recording what it was asked and shown. */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  seen: { system: string; user: string; labels: string[]; images: Uint8Array[] }[] = [];
  constructor(public verdicts: Record<string, unknown>[]) {}
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const images = req.messages[0]?.images ?? [];
    this.seen.push({ system: req.system ?? '', user: String(req.messages[0]?.content ?? ''), labels: images.map((i) => i.label ?? ''), images: images.map((i) => i.data as Uint8Array) });
    const v = this.verdicts.length > 1 ? this.verdicts.shift()! : this.verdicts[0]!;
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, resemblesPresenter: false, rightPlace: null, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse({ ...pass, ...v }), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 6000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

function providers(ai: AIProvider): { set: ProviderSet; requests: ImageRequest[] } {
  const base = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image) as typeof base.image;
  image.generate = (req) => {
    requests.push(req);
    return base.image.generate(req);
  };
  return { set: { ...base, storage: new MockStorageProvider(), ai, image }, requests };
}

describe('a drawing defect is caught by the asset QA and cleaned by the repaint', () => {
  it('Say What?: a pose with two pupils in one eye is rejected and painted again, told so, and the second picture passes', async () => {
    const DEFECT = 'two pupils in one eye';
    const ai = new ScriptedVision([{}]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);

    const dancer = await cast.ensureCharacter(DANCER);
    expect(dancer.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(1);

    // The pose: the first picture has the defect, the second is clean.
    ai.verdicts = [{ drawingDefects: [DEFECT] }, {}];
    const pose = await cast.ensurePose(dancer.item.id, 'dancing', { description: DANCING });
    expect(pose.item.status).toBe('APPROVED');
    expect(pose.qa!.attempts.map((a) => a.passed)).toEqual([false, true]);
    expect(pose.qa!.attempts[0]!.reasons).toEqual([`drawing defect: ${DEFECT}`]);
    expect(pose.qa!.attempts[0]!.vision).toMatchObject({ drawingDefects: [DEFECT], singleFigure: true, fullBody: true, noText: true });
    expect(pose.qa!.attempts[1]!.reasons).toEqual([]);
    // Two pictures of the pose, the second told how it is to be, never the defect by name (KI-980).
    expect(requests).toHaveLength(3);
    expect(requests[1]!.prompt).not.toMatch(/rejected because|This time/);
    expect(requests[2]!.prompt).toBe(`${requests[1]!.prompt}. This time: draw a simple face, its eyes alike and each with exactly one pupil`);
    expect(requests[2]!.seed).not.toBe(requests[1]!.seed);
    // The picture that is kept is the second one (the row's seed is the retry's).
    expect(pose.item.seed).toBe(requests[2]!.seed);
    // It is in the library as approved: the next request for it paints nothing.
    expect((await cast.ensurePose(dancer.item.id, 'dancing', { description: DANCING })).created).toBe(false);
    expect(requests).toHaveLength(3);

    // One QA call per picture, as before: the face close-up is one more image in the same call.
    expect(ai.seen).toHaveLength(3);
    expect(ai.seen[0]!.labels).toEqual(['STYLE ANCHOR', 'CANDIDATE', 'KEYED SPRITE', 'FACE CLOSE-UP', 'BODY CLOSE-UP']);
    for (const call of ai.seen.slice(1)) expect(call.labels).toEqual(['STYLE ANCHOR', 'BASE DRAWING', 'CANDIDATE', 'KEYED SPRITE', 'FACE CLOSE-UP', 'BODY CLOSE-UP']);
    for (const call of ai.seen) {
      expect(call.system).toContain('- drawingDefects (CHARACTERS AND POSES ONLY, else []): every drawing defect plainly in the picture');
      expect(call.system).toContain('every eye has exactly one pupil');
      expect(call.system).toContain('- matchesProportions (CHARACTERS AND POSES ONLY, else null)');
      expect(call.user).toContain('The FACE CLOSE-UP image is the top of the same figure enlarged on white');
      // The face close-up is an enlargement: larger than the whole figure's picture (512 px), no larger than its bound.
      // The images end KEYED SPRITE, FACE CLOSE-UP, BODY CLOSE-UP (QA 1.9).
      const close = await sharp(call.images.at(-2)!).metadata();
      const whole = await sharp(call.images.at(-3)!).metadata();
      expect(Math.max(close.width!, close.height!)).toBe(FACE_CLOSE_UP.side);
      expect(Math.max(whole.width!, whole.height!)).toBeLessThanOrEqual(512);
      expect(close.hasAlpha).toBe(false);
    }

    // A prop is not a figure: no close-up, and a "defect" answered for it changes nothing.
    ai.verdicts = [{ drawingDefects: ['a stray line'], matchesProportions: false }];
    const prop = await cast.ensureProp({ key: 'red-shoes', name: 'Red shoes', description: 'a pair of small red shoes' });
    expect(prop.item.status).toBe('APPROVED');
    expect(ai.seen.at(-1)!.labels).toEqual(['STYLE ANCHOR', 'CANDIDATE', 'KEYED SPRITE']);
    expect(ai.seen.at(-1)!.user).not.toContain('FACE CLOSE-UP');
  });

  it("Say What?: a listener in a jerkin and hose drawn in a skirt and bodice with a man's moustache is rejected, told so, and the next picture passes (LABEL-1)", async () => {
    const SKIRT = 'a grey skirt and a mustard laced bodice where the brief says a brown woollen jerkin and grey woollen hose';
    const MOUSTACHE = 'a thick moustache on a figure dressed as a woman';
    const ai = new ScriptedVision([{ offBrief: [SKIRT, MOUSTACHE] }, {}]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);
    const listener = { key: 'the-listeners-at-the-market-3', name: 'Listener 3', description: 'one single listener, a man, stooped and elderly', role: 'listens to the tale', basis: 'GENERIC' as const, costume: 'a plain linen shirt, a brown woollen jerkin, grey woollen hose, a felt hat, leather shoes', features: 'grey stubble and a lined face' };
    const made = await cast.ensureCharacter(listener);
    expect(made.item.status).toBe('APPROVED');
    expect(made.qa!.attempts.map((a) => a.passed)).toEqual([false, true]);
    expect(made.qa!.attempts[0]!.reasons).toEqual([`not the brief: ${SKIRT}`, `not the brief: ${MOUSTACHE}`]);
    expect(made.qa!.attempts[0]!.vision).toMatchObject({ offBrief: [SKIRT, MOUSTACHE] });
    expect(requests).toHaveLength(2);
    const who = `${listener.description}; wearing exactly this and nothing else: ${listener.costume}`;
    expect(requests[1]!.prompt).toBe(
      `${requests[0]!.prompt}. This time: draw the person described: ${who}; with ${listener.features}`,
    );
    // The QA was asked for it, with the brief's clothes in the item it judges.
    for (const call of ai.seen) {
      expect(call.system).toContain("- offBrief (CHARACTERS AND POSES ONLY, else []): where the figure plainly is not the person the ITEM describes");
      expect(call.user).toContain('a brown woollen jerkin, grey woollen hose');
      expect(call.user).toContain('a man');
    }
  });

  it("Say What?: a character built unlike the anchor's figure is rejected with that reason, each retry told it; a defect that never goes away rejects too", async () => {
    const ai = new ScriptedVision([{ matchesProportions: false, issues: ['the arms are as thick as the body'] }]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);

    const chunky = await cast.ensureCharacter(DANCER);
    expect(chunky.item.status).toBe('REJECTED');
    expect(chunky.qa!.attempts).toHaveLength(3);
    for (const a of chunky.qa!.attempts) expect(a.reasons).toEqual([PROPORTIONS_REASON, 'the arms are as thick as the body']);
    expect(requests).toHaveLength(3);
    // The prompt itself says how the body is built; each retry is told it again, without the check's remark (KI-980).
    expect(requests[0]!.prompt).toContain("The body is built exactly as the reference's figure is: a giant round head about as tall as all the rest of the figure, a small simple body, arms and legs as thin as sticks");
    for (const r of requests.slice(1)) expect(r.prompt).toBe(`${requests[0]!.prompt}. This time: build the figure so: ${STICK_BUILD}`);
    // Rejected under this guide: not painted again (staging avoids it), and the reasons are the rejection's.
    await expect(cast.ensureCharacter(DANCER)).rejects.toMatchObject({ name: 'CastRejectedError', reasons: [PROPORTIONS_REASON, 'the arms are as thick as the body'] });
    expect(requests).toHaveLength(3);

    // Another character whose every picture has a third arm: rejected after the same bounded three attempts.
    ai.verdicts = [{ drawingDefects: ['a third arm at the left shoulder'] }];
    const other = await cast.ensureCharacter({ ...DANCER, key: 'second-dancer', name: 'A second dancer' });
    expect(other.item.status).toBe('REJECTED');
    expect(other.qa!.attempts.map((a) => a.reasons)).toEqual([['drawing defect: a third arm at the left shoulder'], ['drawing defect: a third arm at the left shoulder'], ['drawing defect: a third arm at the left shoulder']]);
    expect(requests).toHaveLength(6);
  });

  it('Say What?: a rejected character is painted again under the same guide only when it is now asked for in other words (PILOT-FIX-4)', async () => {
    const ai = new ScriptedVision([{ noText: false, issues: ["a name card reading 'Air Force'"] }]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Stockholm, 2009' }, SAY_WHAT_CHANNEL.slug);

    const first = await cast.ensureCharacter(DANCER);
    expect(first.item.status).toBe('REJECTED');
    expect(requests).toHaveLength(3);
    // Asked for in the same words, or with a call's own notes only: refused, nothing painted.
    await expect(cast.ensureCharacter(DANCER)).rejects.toMatchObject({ name: 'CastRejectedError' });
    await expect(cast.ensureCharacter(DANCER, { notes: ['give him a plain apron'] })).rejects.toMatchObject({ name: 'CastRejectedError' });
    expect(requests).toHaveLength(3);

    // Painted before a fix to how a person is asked for (its stored prompt is the older wording): painted again, in place.
    await db.castCharacter.update({ where: { id: first.item.id }, data: { prompt: 'an older way of asking for this person' } });
    ai.verdicts = [{}];
    const again = await cast.ensureCharacter(DANCER);
    expect(again).toMatchObject({ created: true, item: { id: first.item.id, status: 'APPROVED' } });
    expect(requests).toHaveLength(4);
    expect(requests[3]!.prompt).toContain('everything they wear or hold is plain and blank, with no letters, numbers, words or logos on it');
    expect(again.item.prompt).not.toBe('an older way of asking for this person');
  });

  it('Say What?: an approved picture the look judge marked is drawn again by the next call that asks for it, told the defect, in one bounded round', async () => {
    const DEFECT = 'two pupils in one eye';
    const TOLD = `a drawing defect seen on screen: ${DEFECT}`;
    const ai = new ScriptedVision([{}]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);
    const dancer = await cast.ensureCharacter(DANCER);
    const first = await cast.ensurePose(dancer.item.id, 'dancing', { description: DANCING });
    expect(first.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(2);
    const key = `${DANCER.key}/dancing`;
    const row = () => db.castPose.findUniqueOrThrow({ where: { id: first.item.id } });

    // The mark: kept on the item's QA record, once; the item stays approved (this render still shows it).
    expect(await cast.markDefect({ kind: 'pose', key }, [DEFECT])).toBe(true);
    expect(await cast.markDefect({ kind: 'pose', key }, [DEFECT])).toBe(true);
    expect(await row()).toMatchObject({ status: 'APPROVED', spriteAssetId: first.item.spriteAssetId, qa: { status: 'APPROVED', lookDefects: [DEFECT] } });
    // Nothing that is not an approved library item is marked.
    expect(await cast.markDefect({ kind: 'pose', key: `${DANCER.key}/no-such-pose` }, [DEFECT])).toBe(false);
    expect(await cast.markDefect({ kind: 'character', key: 'nobody' }, [DEFECT])).toBe(false);
    expect(await cast.markDefect({ kind: 'prop', key: 'no-such-thing' }, [DEFECT])).toBe(false);
    expect(await cast.markDefect({ kind: 'pose', key }, ['  '])).toBe(false);

    // The next call that asks for the pose draws it again, told the defect; the new picture replaces the old one.
    const again = await cast.ensurePose(dancer.item.id, 'dancing', { description: DANCING });
    expect(again).toMatchObject({ created: true, item: { id: first.item.id, status: 'APPROVED' } });
    expect(again.item.spriteAssetId).not.toBe(first.item.spriteAssetId);
    expect(requests).toHaveLength(3);
    expect(requests[2]!.prompt).toContain(`. Fix: ${TOLD}`);
    expect(requests[2]!.seed).not.toBe(requests[1]!.seed);
    expect(again.qa).toMatchObject({ status: 'APPROVED', reviewNotes: [TOLD] });
    // The mark went with the old record: the call after paints nothing.
    expect((await row()).qa).not.toHaveProperty('lookDefects');
    expect((await cast.ensurePose(dancer.item.id, 'dancing', { description: DANCING })).created).toBe(false);
    expect(requests).toHaveLength(3);

    // A mark whose redraw never passes (FIX-AT-SOURCE, SW-049): three attempts, then the pose is REJECTED with the last
    // picture; the defective approved one is never used again, and the same words paint nothing more.
    expect(await cast.markDefect({ kind: 'pose', key }, [DEFECT])).toBe(true);
    ai.verdicts = [{ drawingDefects: ['the pupils are still doubled'] }];
    const failed = await cast.ensurePose(dancer.item.id, 'dancing', { description: DANCING });
    expect(failed).toMatchObject({ created: true, item: { id: first.item.id, status: 'REJECTED' }, qa: { status: 'REJECTED' } });
    expect(failed.item.spriteAssetId).not.toBe(again.item.spriteAssetId);
    expect(failed.qa!.attempts).toHaveLength(3);
    expect(requests).toHaveLength(6);
    expect(await row()).toMatchObject({ status: 'REJECTED' });
    expect((await row()).qa).not.toHaveProperty('lookDefects');
    ai.verdicts = [{}];
    await expect(cast.ensurePose(dancer.item.id, 'dancing', { description: DANCING })).rejects.toThrow(CastRejectedError);
    expect(requests).toHaveLength(6);

    // A prop is marked and drawn again the same way.
    const shoes = { key: 'red-shoes', name: 'Red shoes', description: 'a pair of small red shoes' };
    const prop = await cast.ensureProp(shoes);
    expect(requests).toHaveLength(7);
    expect(await cast.markDefect({ kind: 'prop', key: shoes.key }, ['three shoes merged into one'])).toBe(true);
    const propAgain = await cast.ensureProp(shoes);
    expect(propAgain).toMatchObject({ created: true, item: { id: prop.item.id, status: 'APPROVED' } });
    expect(requests[7]!.prompt).toContain('. Fix: a drawing defect seen on screen: three shoes merged into one');
    expect((await cast.ensureProp(shoes)).created).toBe(false);

    // A character too: its poses were drawn from the old base, so they are retired with it and drawn again when asked for.
    expect(await cast.markDefect({ kind: 'character', key: DANCER.key }, ['a second mouth on the cheek'])).toBe(true);
    const base = await cast.ensureCharacter(DANCER);
    expect(base).toMatchObject({ created: true, item: { id: dancer.item.id, status: 'APPROVED' } });
    expect(requests[8]!.prompt).toContain('. Fix: a drawing defect seen on screen: a second mouth on the cheek');
    expect((await row()).status).toBe('RETIRED');
    expect((await cast.ensurePose(dancer.item.id, 'dancing', { description: DANCING })).created).toBe(true);
    expect(requests).toHaveLength(10);
    expect((await cast.ensureCharacter(DANCER)).created).toBe(false);
    expect(requests).toHaveLength(10);
  });

  it('History & Economics: asked and shown what it always was (no close-up, no defect or build check; such keys in an answer are not read)', async () => {
    const ai = new ScriptedVision([{ drawingDefects: ['two pupils in one eye'], matchesProportions: false }]);
    const { set, requests } = providers(ai);
    await seedAnimationLibrary(db, set.storage);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Haarlem, 1637' }, HISTORY_ECONOMICS_CHANNEL.slug);
    const made = await cast.ensureCharacter(DANCER);
    expect(made.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.prompt).not.toContain('thin as sticks');
    const pose = await cast.ensurePose(made.item.id, 'dancing', { description: DANCING });
    expect(pose.item.status).toBe('APPROVED');
    expect(requests[1]!.prompt).not.toContain('gripped in the hand');
    expect(ai.seen.map((c) => c.labels)).toEqual([['STYLE ANCHOR', 'CANDIDATE', 'KEYED SPRITE'], ['STYLE ANCHOR', 'BASE DRAWING', 'CANDIDATE', 'KEYED SPRITE']]);
    for (const call of ai.seen) {
      expect(call.system).not.toContain('drawingDefects');
      expect(call.system).not.toContain('matchesProportions');
      expect(call.user).not.toContain('FACE CLOSE-UP');
    }
    expect(made.qa!.attempts[0]!.vision).not.toHaveProperty('drawingDefects');
  });
});
