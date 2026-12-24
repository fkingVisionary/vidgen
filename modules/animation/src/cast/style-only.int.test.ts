import { readFile } from 'node:fs/promises';
import { SAY_WHAT_CHANNEL } from '@docengine/channel';
import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { CARTOON_ANCHOR_FILES } from '../channel/anchor-files.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { styleSwatch } from './anchors.ts';
import { CastLibrary, CastRejectedError } from './service.ts';

/**
 * The anchor gives style, not content, in the cast library (MOCK images and
 * storage, a scripted vision model, the seeded channels). Say What? and
 * History & Economics share the cartoon look's anchor drawings (a Dutch
 * merchant, a tavern): for Say What? they are style only.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };
const CHAPEL = { key: 'chapel', name: 'Chapel', description: 'a small stone chapel with a vaulted ceiling and a carved wooden altar' };

/** Answers the asset QA from a queue of verdicts (the last repeats), recording the system prompt and image labels. */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  seen: { system: string; labels: string[]; bytes: number[] }[] = [];
  constructor(public verdicts: Record<string, unknown>[]) {}
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const images = req.messages[0]?.images ?? [];
    this.seen.push({ system: req.system ?? '', labels: images.map((i) => i.label ?? ''), bytes: images.map((i) => (i.data as Uint8Array).byteLength) });
    const v = this.verdicts.length > 1 ? this.verdicts.shift()! : this.verdicts[0]!;
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, matchesProportions: null, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse({ ...pass, ...v }), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 5000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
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

const sameBytes = (a: unknown, b: Uint8Array) => Buffer.from(a as Uint8Array).equals(Buffer.from(b));

describe('the anchor gives style, not content', () => {
  it("Say What?: a set is asked for as its own place with a style swatch of the anchor, and one that repeats the anchor's place is rejected and painted again, told so", async () => {
    const ai = new ScriptedVision([{ resemblesPresenter: false, rightPlace: false, issues: ['it is the tavern of the reference with an altar in it'] }, { resemblesPresenter: false, rightPlace: true }]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);
    const anchor = new Uint8Array(await readFile(CARTOON_ANCHOR_FILES.set));

    const made = await cast.ensureSet(CHAPEL);
    expect(made.item.status).toBe('APPROVED');
    expect(made.qa!.attempts.map((a) => a.passed)).toEqual([false, true]);
    expect(made.qa!.attempts[0]!.reasons).toEqual(["shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described", 'it is the tavern of the reference with an altar in it']);
    expect(requests).toHaveLength(2);
    // The place first, what the reference is for, and never "exactly the same" picture.
    expect(requests[0]!.prompt.startsWith('background scene of ONE place: a small stone chapel with a vaulted ceiling and a carved wooden altar. Draw this place and only this place')).toBe(true);
    expect(requests[0]!.prompt).toContain('The reference image is a DIFFERENT place, given ONLY for its drawing style');
    expect(requests[0]!.prompt).not.toContain('exactly the same');
    // The repaint is told why the first picture failed.
    expect(requests[1]!.prompt).toContain("The previous attempt was rejected because: shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described; it is the tavern of the reference with an altar in it. Avoid that this time");
    // The reference is one picture: the anchor's central square, never the whole anchor.
    const swatch = await styleSwatch(anchor);
    for (const r of requests) {
      expect(r.referenceImages).toHaveLength(1);
      expect(sameBytes(r.referenceImages![0], swatch)).toBe(true);
      expect(sameBytes(r.referenceImages![0], anchor)).toBe(false);
    }
    // The QA is asked the right-place check and sees the anchor next to the candidate.
    expect(ai.seen[0]!.system).toContain('- rightPlace (SETS ONLY, else null)');
    expect(ai.seen[0]!.labels).toEqual(['STYLE ANCHOR', 'CANDIDATE']);

    // A character is told the reference is another person; a prop that nothing in the reference is to be drawn.
    ai.verdicts = [{ resemblesPresenter: false, rightPlace: null }];
    await cast.ensureCharacter({ key: 'physician', name: 'The physician', description: 'an elderly town physician', role: 'physician', basis: 'GENERIC', costume: "a long black scholar's gown and a flat black cap", features: 'a long grey beard and round spectacles' });
    expect(requests[2]!.prompt).toContain('this is a different person, so copy nothing of its face, hair, hat, clothes or colours');
    expect(sameBytes(requests[2]!.referenceImages![0], new Uint8Array(await readFile(CARTOON_ANCHOR_FILES.character)))).toBe(true);
    await cast.ensureProp({ key: 'red-shoes', name: 'Red shoes', description: 'a pair of small red shoes' });
    expect(requests[3]!.prompt).toContain('given only for its drawing style: draw nothing that is in it');
  });

  it('Say What? (never blank): a set an earlier run left rejected is painted again, told why, in one more bounded round; ensureSet still refuses it', async () => {
    const WHY = 'the walls are house fronts from the reference street';
    const WRONG = "shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described";
    const ai = new ScriptedVision([{ resemblesPresenter: false, rightPlace: false, issues: [WHY] }]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);
    const STUDY = { key: 'study', name: 'Study', description: "a physician's study with a desk and shelves of jars" };
    // Run 1: three attempts, the second and third told what the one before was rejected for.
    const first = await cast.ensureSetAgain(STUDY);
    expect(first.item.status).toBe('REJECTED');
    expect(first.qa!.attempts).toHaveLength(3);
    expect(requests).toHaveLength(3);
    expect(requests[0]!.prompt).not.toContain('rejected because');
    for (const r of requests.slice(1)) expect(r.prompt).toContain(`The previous attempt was rejected because: ${WRONG}; ${WHY}. Avoid that this time`);
    // ensureSet (what every other caller uses) still does not paint it again under the same guide.
    await expect(cast.ensureSet(STUDY)).rejects.toMatchObject({ name: 'CastRejectedError', reasons: [WRONG, WHY] });
    expect(requests).toHaveLength(3);
    // Run 2: one more bounded round, its first attempt told the stored reasons; still rejected, it stays REJECTED with its record.
    // The library as a render asked for after the rejection has it (NS-3): its round more is for people, poses and things.
    // A place is not painted again in the same words, told nothing: ensureSet refuses it, and this round is told why.
    const later = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518', rejectedBefore: new Date(Date.now() + 60_000) }, SAY_WHAT_CHANNEL.slug);
    await expect(later.ensureSet(STUDY)).rejects.toBeInstanceOf(CastRejectedError);
    expect(requests).toHaveLength(3);
    const second = await later.ensureSetAgain(STUDY);
    expect(second.item).toMatchObject({ id: first.item.id, status: 'REJECTED' });
    expect(requests).toHaveLength(6);
    expect(requests[3]!.prompt).toContain(`. Fix: ${WRONG}; ${WHY}`);
    expect(second.qa!.reviewNotes).toEqual([WRONG, WHY]);
    // Run 3: the QA passes the second attempt: APPROVED, the same row, and nothing is painted after that.
    ai.verdicts = [{ resemblesPresenter: false, rightPlace: false, issues: ['still a street'] }, { resemblesPresenter: false, rightPlace: true }];
    const third = await cast.ensureSetAgain(STUDY);
    expect(third.item).toMatchObject({ id: first.item.id, status: 'APPROVED' });
    expect(requests).toHaveLength(8);
    expect((await cast.ensureSetAgain(STUDY)).created).toBe(false);
    expect(requests).toHaveLength(8);
  });

  it('Say What?: a set whose right-place check got no answer is unchecked (DRAFT), never used as passed; the next run paints and checks it again', async () => {
    const ai = new ScriptedVision([{ resemblesPresenter: false, rightPlace: null }]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);
    // Everything else about the picture is fine, but the QA did not say it shows the chapel: one picture, not approved.
    const made = await cast.ensureSet(CHAPEL);
    expect(made.item.status).toBe('DRAFT');
    expect(made.qa).toMatchObject({ status: 'UNCHECKED', attempts: [{ passed: true, reasons: [], vision: { rightPlace: null } }] });
    expect(requests).toHaveLength(1);
    // A sprite is not asked the question: null is its answer, and it passes.
    const prop = await cast.ensureProp({ key: 'red-shoes', name: 'Red shoes', description: 'a pair of small red shoes' });
    expect(prop.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(2);
    // The next run does not reuse the unchecked set: it is painted again, and passes once the QA answers true.
    ai.verdicts = [{ resemblesPresenter: false, rightPlace: true }];
    const again = await cast.ensureSetAgain(CHAPEL);
    expect(again.item).toMatchObject({ id: made.item.id, status: 'APPROVED' });
    expect(requests).toHaveLength(3);
  });

  it('History & Economics: the same anchors, asked and checked exactly as before (the whole set anchor, its frozen wording, no right-place check)', async () => {
    const ai = new ScriptedVision([{}]);
    const { set, requests } = providers(ai);
    await seedAnimationLibrary(db, set.storage);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Haarlem, 1637' }, HISTORY_ECONOMICS_CHANNEL.slug);
    const made = await cast.ensureSet(CHAPEL);
    expect(made.item.status).toBe('APPROVED');
    expect(requests[0]!.prompt).toBe(
      'in exactly the same cartoon drawing style as the reference image: simple 2D cartoon, giant round heads, stick-thin arms and legs, dot eyes, flat colours, no shading, wobbly black outline, comedic history web animation, background scene: a small stone chapel with a vaulted ceiling and a carved wooden altar, simple flat background, wide shot, flat even lighting, empty stage for cartoon characters, no characters, no people, no text',
    );
    expect(sameBytes(requests[0]!.referenceImages![0], new Uint8Array(await readFile(CARTOON_ANCHOR_FILES.set)))).toBe(true);
    expect(ai.seen[0]!.system).not.toContain('rightPlace');
  });
});
