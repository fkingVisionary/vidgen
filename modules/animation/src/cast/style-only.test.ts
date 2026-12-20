import { sayWhatGuide } from '@docengine/channel';
import { CARTOON_STYLE_PACK, ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { derivedCastPlan } from '../stage/direction.ts';
import { planScenes } from '../stage/plan.ts';
import type { CastNeed } from '../stage/types.ts';
import { visualPolicy } from '../visual-policy.ts';
import { STYLE_SWATCH_SIZE, styleSwatch } from './anchors.ts';
import { ALONE_AND_BLANK, EMPTY_HANDED, HELD_IN_HAND, STICK_BUILD, characterPrompt, furnitureOf, posePrompt, propPrompt, setPrompt } from './prompts.ts';
import { CastQaVision, placeUnanswered, qaSystemPrompt, qaVisionSchema, visionPassed, visionReasons } from './qa.ts';
import { promptStyleOf } from './service.ts';

/**
 * The anchor gives style, not content (2026-12-07). On a channel whose
 * anchors are style only (Say What?: the cartoon look's anchors are a Dutch
 * merchant and a tavern, its stories are anywhere), a picture painted with an
 * anchor as its reference is told what the reference is for, a set is checked
 * for the place it was asked for, and a set's reference is a style swatch of
 * the anchor. History & Economics, whose set anchor is one of its own places,
 * is asked and checked exactly as before (its golden files hold every word).
 *
 * The prompts below are the ones the cast library builds for the look
 * bench's Say What? fixture: they are this channel's prompt snapshots (the
 * prop is the red shoes the first sample's chapel had on its own; since its
 * scenes, SW-031, the priest holds them in his pose).
 */

const sayWhat = { content: ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide())) };
const history = { content: historyEconomicsGuide('2026-12-01T00:00:00.000Z') };
const f = SAY_WHAT_FIXTURE;
const cast = { characters: [], props: [], sets: [] };
const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast, period: f.period, visual: visualPolicy(sayWhat.content.profile) });
const needs = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide: sayWhat.content, cast, plan }, [f.direction!]).scenes.flatMap((s) => s.needs);
const need = <K extends CastNeed['kind']>(kind: K, key: string) => needs.find((n): n is Extract<CastNeed, { kind: K }> => n.kind === kind && n.key === key)!;
const style = promptStyleOf(sayWhat, true);
const LOOK = CARTOON_STYLE_PACK.promptFragment;
const OBJECT_LOOK = 'simple 2D cartoon, flat colours, no shading, wobbly black outline, comedic history web animation';
const SPRITE = 'flat even lighting, plain pure white background, nothing else in the picture';

describe("Say What?'s cast prompts (the bench fixture): the anchor is given for its style only", () => {
  it('a character: the look, the person, and that the reference is another person', () => {
    const musician = need('character', 'the-town-musician');
    expect(characterPrompt(style, musician.spec).prompt).toBe(
      `in exactly the same cartoon drawing style as the reference image: ${LOOK}. one single person: wiry, a long face, a short black beard; a musician hired by the town to play for the dancing, a fiddle in his hands and a drum at his hip; wearing a parti-coloured doublet, one half red and one half yellow, black hose, a black flat cap; distinguishing features: wiry, a long face, a short black beard. ${ALONE_AND_BLANK}. ${EMPTY_HANDED}. The reference image shows ONLY the drawing style (line, proportions, colouring): this is a different person, so copy nothing of its face, hair, hat, clothes or colours. The body is built exactly as the reference's figure is: ${STICK_BUILD}. Full body from head to feet, standing, facing the viewer, ${SPRITE}`,
    );
  });

  it('a pose: the same person as the base drawing (its first reference), doing what the shot says; the second reference is named as style only', () => {
    const musician = need('character', 'the-town-musician');
    const fiddle = need('pose', 'the-town-musician/playing-fiddle');
    expect(posePrompt(style, musician.spec, fiddle.description!).prompt).toBe(
      `the same character as the first reference image, same face, same facial hair and hair (wiry, a long face, a short black beard), same clothes (a parti-coloured doublet, one half red and one half yellow, black hose, a black flat cap), same colours, same proportions (${STICK_BUILD}), in exactly the same cartoon drawing style as the reference images: ${LOOK} (the second reference image shows ONLY the drawing style: it is another person, so copy nothing of its face, hair, hat, clothes or colours), now sawing at a fiddle tucked under his chin, one foot tapping, a small drum at his hip, eyes shut (${HELD_IN_HAND}), one single person (${ALONE_AND_BLANK}), full body, ${SPRITE}`,
    );
  });

  it('a set: the place first and in full, what the reference is for, then the look without its figure words', () => {
    const chapel = need('set', 'set-the-chapel-of-a-saint-s-shrine');
    const p = setPrompt(style, chapel.spec.description);
    expect(p.prompt).toBe(
      `background scene of ONE place: The chapel of a saint's shrine, a small stone chapel with a vaulted ceiling and a carved wooden altar on a wide stone step, racks of votive candles and a narrow arched window. Draw this place and only this place, with its own architecture, furniture and layout exactly as described. The place fills the whole picture to every edge: no border, frame, margin or blank paper around it, and never a cutaway, a cross-section or a doll house (a building is drawn from inside, or from the ground in front of it, never as a block standing on a patch of ground). The reference image is a DIFFERENT place, given ONLY for its drawing style (line, colouring, level of detail): copy none of its room, buildings, furniture, objects, colours of walls or composition. Drawn in the reference's cartoon drawing style: ${OBJECT_LOOK}, simple flat background, wide shot, flat even lighting, empty stage for cartoon characters, no characters, no people, no text. Nobody is in the place, not even small or far away; every sign, board, screen, page and label in it is blank, with no letters`,
    );
    // No figure words in a set (they draw people into it), and nothing asks for "exactly the same" picture.
    expect(p.prompt).not.toMatch(/heads|arms and legs|dot eyes|exactly the same/);
    expect(p.negativePrompt.split(', ')).toEqual(expect.arrayContaining(['people', 'characters', 'figures', 'cutaway', 'cross-section', 'doll house view']));
  });

  it('a prop: the object alone, in the line of the reference and nothing that is in it', () => {
    const shoes = 'a single pair of small red shoes, a period object';
    expect(propPrompt(style, shoes).prompt).toBe(
      `a single inanimate object drawn as a simple 2D cartoon prop, matching the line and the way of colouring of the reference image (the reference is another picture, given only for its drawing style: draw nothing that is in it): ${OBJECT_LOOK}. The object: a single pair of small red shoes, a period object. Just the object, it is not a character: no face, no eyes, no mouth, no arms, no legs. No people, no hands, no text, isolated, ${SPRITE}`,
    );
  });

  it('the five places of the fixture are five different prompts, each opening with its own place', () => {
    const sets = needs.filter((n): n is Extract<CastNeed, { kind: 'set' }> => n.kind === 'set');
    const openings = [...new Set(sets.map((s) => setPrompt(style, s.spec.description).prompt.split('. Draw this place')[0]))];
    expect(openings).toEqual([
      'background scene of ONE place: A town square of half-timbered houses in the July heat, a wide cobbled square with a stone fountain in the middle and market stalls with striped awnings along one side',
      'background scene of ONE place: A market corner of a later year, a trestle table under a striped awning at the edge of a cobbled square, half-timbered houses behind',
      "background scene of ONE place: The chapel of a saint's shrine, a small stone chapel with a vaulted ceiling and a carved wooden altar on a wide stone step, racks of votive candles and a narrow arched window",
      "background scene of ONE place: A physician's study, a small wood-panelled room with a heavy oak desk of glass flasks and a brass balance, shelves of leather-bound books and a tall-backed chair",
      'background scene of ONE place: A wooden stage in the town square, a low platform of rough planks on barrels with bunting strung between two poles and the half-timbered houses of the square behind',
    ]);
  });

  it('without an anchor nothing is said about a reference', () => {
    const plain = promptStyleOf(sayWhat, false);
    expect(setPrompt(plain, 'an empty chapel').prompt).toBe(`${LOOK}, background scene: an empty chapel, simple flat background, wide shot, flat even lighting, empty stage for cartoon characters, no characters, no people, no text`);
    expect(characterPrompt(plain, need('character', 'the-town-musician').spec).prompt).not.toContain('reference');
  });

  it('History & Economics is asked exactly as before: its set anchor is one of its own places', () => {
    for (const s of [promptStyleOf(history, true), { pack: CARTOON_STYLE_PACK, anchored: true }, { pack: CARTOON_STYLE_PACK, anchored: true, visual: { medium: 'cut-out cartoon', lighting: 'flat-even' as const, shading: 'none' as const } }]) {
      expect(setPrompt(s, 'an empty chapel').prompt).toBe(`in exactly the same cartoon drawing style as the reference image: ${LOOK}, background scene: an empty chapel, simple flat background, wide shot, flat even lighting, empty stage for cartoon characters, no characters, no people, no text`);
      expect(propPrompt(s, 'a clay pipe').prompt).toContain(', matching the line and colours of the reference image: ');
      expect(characterPrompt(s, need('character', 'the-town-musician').spec).prompt).not.toContain('different person');
    }
  });
});

describe('the asset QA where the anchors are style only', () => {
  const fine = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: null, issues: [] };

  it('asks whether a set shows the place it was asked for, never the anchor\'s own', () => {
    const qa = qaSystemPrompt(sayWhat.content);
    expect(qa).toContain('- rightPlace (SETS ONLY, else null): the CANDIDATE shows the place the ITEM describes, with its own architecture, furniture and layout. The STYLE ANCHOR is a DIFFERENT place, shown only for its drawing style');
    expect(qa).toContain('a "study" walled with the anchor\'s house fronts');
    const schema = qaVisionSchema(sayWhat.content);
    // (With the figure checks every such channel's answer also carries: figure-qa.test.ts.)
    const figure = { matchesProportions: null, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [] };
    expect(schema.safeParse({ ...fine, ...figure, resemblesPresenter: false, rightPlace: false }).success).toBe(true);
    expect(schema.safeParse({ ...fine, ...figure, resemblesPresenter: false }).success).toBe(false);
  });

  it('a set that repeats the anchor\'s place fails, with a reason the repaint is told', () => {
    expect(visionPassed({ ...fine, rightPlace: false }, 'set')).toBe(false);
    expect(visionReasons({ ...fine, rightPlace: false, issues: ['the walls are the house fronts of the reference'] }, 'set')).toEqual(["shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described", 'the walls are the house fronts of the reference']);
    expect(visionPassed({ ...fine, rightPlace: true }, 'set')).toBe(true);
    // Only a set is judged on it.
    for (const kind of ['character', 'pose', 'prop'] as const) {
      expect(visionPassed({ ...fine, rightPlace: false }, kind)).toBe(true);
      expect(visionReasons({ ...fine, rightPlace: false }, kind)).toEqual([]);
    }
  });

  it('a set whose right-place check got no answer (null, or the key missing) is unchecked: only true passes', () => {
    // Not a rejection (nothing was found wrong), and not a pass: the cast library leaves such a set DRAFT.
    expect(placeUnanswered({ ...fine, rightPlace: null }, 'set', sayWhat.content)).toBe(true);
    expect(placeUnanswered({ ...fine }, 'set', sayWhat.content)).toBe(true);
    expect(placeUnanswered({ ...fine, rightPlace: true }, 'set', sayWhat.content)).toBe(false);
    expect(placeUnanswered({ ...fine, rightPlace: false }, 'set', sayWhat.content)).toBe(false);
    // Only a set, and only where the anchors are style only: History & Economics' sets are never asked.
    for (const kind of ['character', 'pose', 'prop'] as const) expect(placeUnanswered({ ...fine, rightPlace: null }, kind, sayWhat.content)).toBe(false);
    expect(placeUnanswered({ ...fine }, 'set', history.content)).toBe(false);
    expect(placeUnanswered({ ...fine, rightPlace: null }, 'set', history.content)).toBe(false);
  });

  it('History & Economics is asked exactly what it always was', () => {
    expect(qaSystemPrompt(history.content)).not.toContain('rightPlace');
    expect(qaVisionSchema(history.content)).toBe(CastQaVision);
    expect(visionPassed(fine, 'set')).toBe(true);
  });
});

describe('the style swatch a set is painted from where the anchors are style only', () => {
  it("is the anchor's central square, reduced: never the whole picture at the set's own shape", async () => {
    // A 1920×1080 anchor: red on the left, green in the middle, blue on the right.
    const strip = (colour: string, width: number) => sharp({ create: { width, height: 1080, channels: 3, background: colour } }).png().toBuffer();
    const anchor = await sharp({ create: { width: 1920, height: 1080, channels: 3, background: '#000' } })
      .composite([{ input: await strip('#ff0000', 420), left: 0, top: 0 }, { input: await strip('#00ff00', 1080), left: 420, top: 0 }, { input: await strip('#0000ff', 420), left: 1500, top: 0 }])
      .png()
      .toBuffer();
    const swatch = await styleSwatch(new Uint8Array(anchor));
    const meta = await sharp(swatch).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([STYLE_SWATCH_SIZE, STYLE_SWATCH_SIZE, 'png']);
    const { channels } = await sharp(swatch).stats();
    // Only the middle of the anchor is left.
    expect(channels.slice(0, 3).map((c) => Math.round(c.mean))).toEqual([0, 255, 0]);
    // A small anchor is not enlarged.
    const small = await styleSwatch(new Uint8Array(await sharp({ create: { width: 400, height: 300, channels: 3, background: '#fff' } }).png().toBuffer()));
    expect((await sharp(small).metadata()).width).toBe(300);
  });
});

describe('a pose drawn alone keeps the seat it sits on and the desk it works at (CUT-2, SW-052)', () => {
  const person = { basis: 'GENERIC' as const, costume: 'a grey suit', features: 'round glasses' };
  it('a seated pose is told to draw its chair: story 1 sat a review official, a guard and a pilot on air', () => {
    expect(furnitureOf('seated at a desk, stamping a report')).toBe('the chair (or the stool or bench the pose names) they sit on is drawn whole under them, its legs on the ground: nobody sits on air; the desk they use is drawn whole in front of them; this is the only thing drawn besides the person');
    expect(posePrompt(style, person, 'sitting upright, hands on knees').prompt).toContain('nobody sits on air; this is the only thing drawn besides the person');
  });
  it('a judge stamping down on the bench has the bench drawn (render 4 stamped on nothing)', () => {
    expect(furnitureOf('stamp down on the bench')).toBe('the bench they use is drawn whole in front of them; this is the only thing drawn besides the person');
  });
  it('sitting on the floor, and standing poses, add nothing', () => {
    expect(furnitureOf('sitting on the floor, hugging knees')).toBeNull();
    expect(furnitureOf('arms folded, looking up')).toBeNull();
    expect(posePrompt(style, person, 'arms folded, looking up').prompt).not.toContain('drawn whole');
  });
  it('a channel whose people are not drawn alone is as before', () => {
    expect(posePrompt(promptStyleOf(history, true), person, 'seated at a desk').prompt).not.toContain('nobody sits on air');
  });
});

describe("a person's base drawing holds nothing (CUT-2, SW-052)", () => {
  it('story 1 drew the masked man carrying the decoy boxes, and every pose kept them: the base is told its hands are empty', () => {
    expect(EMPTY_HANDED).toMatch(/^Their hands are empty and they carry nothing/);
    expect(characterPrompt(style, need('character', 'the-town-musician').spec).prompt).toContain(`${ALONE_AND_BLANK}. ${EMPTY_HANDED}.`);
    expect(characterPrompt(promptStyleOf(history, true), need('character', 'the-town-musician').spec).prompt).not.toContain(EMPTY_HANDED);
  });
});
