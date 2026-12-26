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
import {
  ALONE_AND_BLANK,
  EMPTY_HANDED,
  HELD_IN_HAND,
  MASK_PLAIN,
  NEAR_VIEW,
  STICK_BUILD,
  ON_THEIR_TABLE,
  TURNED_RIGHT,
  afterSetPrompt,
  characterPrompt,
  furnitureOf,
  poseDescription,
  posePrompt,
  poseWords,
  propPrompt,
  setPrompt,
  tableDrawnWith,
  withoutLightPhrases,
} from './prompts.ts';
import {
  CARICATURE_RULE,
  CastQaVision,
  WRONG_THING_REASON,
  faultClass,
  onlyWrongThing,
  placeUnanswered,
  qaPrompt,
  qaSystemPrompt,
  qaVisionSchema,
  retryTold,
  visionPassed,
  visionReasons,
  type QaKind,
  type QaVerdict,
  type RetryWords,
} from './qa.ts';
import { ownFaceOf } from './own-face.ts';
import { characterBrief, plainThing, poseBrief, promptStyleOf, propBrief, retryPrompt } from './service.ts';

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
    expect(furnitureOf('sitting on the pavement', true)).toBeNull();
    expect(furnitureOf('sitting on the roof, looking down', true)).toBeNull();
    // A thing sits there, and not the person.
    expect(furnitureOf('pointing at a small sack of cash sitting on its ledge', true)).toBeNull();
  });
  it.each([
    ['sitting on the horse, holding the reins', 'the horse they sit on is drawn whole under them, its legs on the ground'],
    ['sits on a wooden crate', 'the wooden crate they sit on is drawn whole under them'],
    ['perched on the edge of an old barrel', 'the old barrel they sit on is drawn whole under them'],
    ['sitting back on the desk, arms folded', 'the desk they sit on is drawn whole under them'],
    ['sitting on a pile of sacks', 'the pile of sacks they sit on is drawn whole under them'],
    ['sitting quietly on a low wall', 'the part of the low wall they sit on is drawn under them'],
  ])('a new story: %s has no chair, but what it names', (doing, drawn) => {
    const said = `${drawn}: nobody sits on air; this is the only thing drawn besides the person`;
    expect(furnitureOf(doing, true)).toBe(said);
    const { prompt } = posePrompt(style, person, doing, { newStory: true });
    expect(prompt).toContain(said);
    expect(prompt).not.toContain('chair');
    // An older story's poses are asked for in the words they had, or each one it rejected would be bought again.
    expect(furnitureOf(doing)).toContain('the chair (or the stool');
    expect(posePrompt(style, person, doing).prompt).toContain('the chair (or the stool');
  });
  it.each([
    'sitting on a chair',
    'sitting upright, hands on knees',
    'sitting on a bench by the wall',
    'seated at a desk, a crate beside him',
    'sitting at the table, on the phone',
    'sitting on the edge of his seat',
    'seated at a desk, stamping a report',
  ])('a new story: %s has its seat, as it had', (doing) => {
    expect(furnitureOf(doing, true)).toBe(furnitureOf(doing));
    expect(furnitureOf(doing, true)).toContain('the chair (or the stool');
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

// ── A new story's drawings (KI-980) ─────────────────────────────────────────────
//
// Only what carries a story's tag is asked for in the new words, and only here: a drawing of a story made before the
// tags keeps the words above, or each one that story had rejected would be bought again.

const forNew = { newStory: true };

describe("a new story's pose begins with what the person does, and says the way it is turned (KI-980)", () => {
  const person = { basis: 'GENERIC' as const, costume: 'a dark grey suit', features: 'round glasses' };

  it('the action is the first thing the painter reads; the person, the build and the style are all still there', () => {
    const now = posePrompt(style, person, 'pointing at a map on the wall', forNew).prompt;
    expect(now.startsWith(`pointing at a map on the wall, ${TURNED_RIGHT} (${HELD_IN_HAND}). This is what the character`)).toBe(true);
    for (const kept of [
      'the same character, same face, same facial hair and hair (round glasses), same clothes (a dark grey suit)',
      `same proportions (${STICK_BUILD})`,
      'the second reference image shows ONLY the drawing style',
      `one single person (${ALONE_AND_BLANK}), full body, ${SPRITE}`,
    ]) {
      expect(now).toContain(kept);
    }
    expect(posePrompt(style, person, 'pointing at a map on the wall').prompt.startsWith('the same character as the')).toBe(true);
    // Without the anchor as its reference it begins the same way.
    const alone = posePrompt(promptStyleOf(sayWhat, false), person, 'pointing at a map on the wall', forNew).prompt;
    expect(alone.startsWith(`pointing at a map on the wall, ${TURNED_RIGHT}`)).toBe(true);
    // The seat it sits on and the desk it works at come with it (CUT-2).
    expect(posePrompt(style, person, 'sitting at a desk, looking at a screen', forNew).prompt).toContain('nobody sits on air');
  });

  it.each([
    ['pointing at a map', 'pointing at a map'],
    ['pointing to the left', 'pointing to the right'],
    ['pointing left, mouth open', 'pointing right, mouth open'],
    ["pointing to the viewer's left with one arm", "pointing to the viewer's right with one arm"],
    ['looking toward the left side of the picture', 'looking toward the right side of the picture'],
    ['looking to his left, worried', 'looking, worried'],
    ['looking worried at a phone on the desk', 'looking worried at a phone on the desk'],
    ['looking down at a body on the floor', 'looking down at a body on the floor'],
    ['staring into the distance', 'staring into the distance'],
    ['watching the crowd', 'watching the crowd'],
    ['handing a letter to someone', 'handing a letter to someone'],
    ['holding a card out', 'holding a card out'],
    ['reaching for the door handle with the left hand', 'reaching for the door handle with the left hand'],
    ['shaking hands with a customer', 'shaking hands with a customer'],
    ['leaning forward over a counter', 'leaning forward over a counter'],
    ['leaning on a wall, arms crossed', 'leaning on a wall, arms crossed'],
    ['pushing a trolley', 'pushing a trolley'],
    ['body turned to the left', 'body turned to the right'],
    ['peeking round the corner', 'peeking round the corner'],
    ['giving a folder to a judge', 'giving a folder to a judge'],
    ['showing a card to someone', 'showing a card to someone'],
    ['showing him a card', 'showing him a card'],
    // A pose nobody described is asked for in the words of its key.
    [poseDescription('look-toward-door'), 'look toward door'],
    [poseDescription('point-at-sacks'), 'point at sacks'],
    [poseDescription('peek-round-corner'), 'peek round corner'],
    [poseDescription('reach-for-key'), 'reach for key'],
    [poseDescription('lean-on-wall'), 'lean on wall'],
    [poseDescription('push-door'), 'push door'],
    [poseDescription('hand-over-bag'), 'hand over bag'],
    [poseDescription('look-left'), 'look right'],
    [poseDescription('point'), poseDescription('point')],
    [poseDescription('hand-over'), poseDescription('hand-over')],
  ])('%s: turned to the right', (asked, doing) => {
    expect(poseWords(asked)).toBe(`${doing}, ${TURNED_RIGHT}`);
  });

  it('the thing it is about is not named where it is a vehicle, and the pose is turned toward it all the same', () => {
    expect(poseWords('pointing at the helicopter')).toBe(`pointing, ${TURNED_RIGHT}`);
    expect(poseWords('standing beside the helicopter')).toBe(poseDescription('neutral'));
  });

  it.each([
    ...(['neutral', 'hold', 'talk', 'shocked', 'laugh', 'sad', 'think', 'walk', 'cheer'] as const).map((k) => poseDescription(k)),
    'looking straight at the viewer',
    'pointing at the camera',
    'looking up',
    'looking up at the sky',
    'pointing upward',
    'looking around',
    'looking left and right',
    'looking back over the shoulder',
    'looking at his own hands',
    'leaning back in laughter',
    'arms folded, a frown',
    'running with a bag under the left arm',
    'raising the left hand',
    'both hands over his mouth',
    // What is left over is no way to turn.
    'holding up an empty sack with nothing left in it',
    'turning out both pockets, nothing left',
    'something left on the table',
    'counting the last thing left',
    'having left with the bag',
    // In the words of a key, or with a look and a hand that do nothing beside the person.
    poseDescription('look-back'),
    poseDescription('look-around'),
    poseDescription('look-over-shoulder'),
    poseDescription('look-at-watch'),
    poseDescription('hand-over-mouth'),
    poseDescription('lean-back'),
    'a look of horror over his face',
    'peering around the room',
    'giving a thumbs up',
  ])('%s: no way beside the person, so none is said and nothing is changed', (asked) => {
    expect(poseWords(asked)).toBe(asked);
  });

  it('KI-983: what lies on the table they use is drawn on it, and the check is told that it is theirs', () => {
    const c = { genericFigure: null, description: 'a clerk', costume: 'a dark grey suit' };
    const writing = 'seated at his kitchen table, writing a letter';
    const { prompt } = posePrompt(style, person, writing, forNew);
    expect(prompt).toContain(`the table they use is drawn whole in front of them; this is the only thing drawn besides the person; ${ON_THEIR_TABLE})`);
    expect(poseBrief(c, writing, true, forNew)).toBe(
      `a clerk; costume: a dark grey suit; pose: ${writing} (the table they use, and what these words put on it, are part of the pose)`,
    );
    // An older story's pose, and one with no table, are asked for and checked as before.
    expect(posePrompt(style, person, writing).prompt).not.toContain(ON_THEIR_TABLE);
    expect(poseBrief(c, writing, true)).toBe(`a clerk; costume: a dark grey suit; pose: ${writing}`);
    expect(posePrompt(style, person, 'sitting upright, hands on knees', forNew).prompt).not.toContain(ON_THEIR_TABLE);
    expect(['stamping on the desk', 'sitting on a chair', 'arms folded', writing].map(tableDrawnWith)).toEqual(['desk', null, null, 'table']);
  });

  it('is checked against the very words it is painted from; an older story’s against its own', () => {
    const c = { genericFigure: null, description: 'a clerk at night', costume: 'a dark grey suit' };
    expect(poseBrief(c, 'pointing to the left', true, forNew)).toBe(
      `a clerk; costume: a dark grey suit; pose: pointing to the right, ${TURNED_RIGHT}`,
    );
    expect(poseBrief(c, 'pointing to the left', true)).toBe('a clerk at night; costume: a dark grey suit; pose: pointing to the left');
    expect(poseBrief(c, 'pointing to the left', false, forNew)).toBe('a clerk at night; costume: a dark grey suit; pose: pointing to the left');
  });
});

describe('only the phrases of light leave the words of a new story (KI-980)', () => {
  it.each([
    ['a man in a dark navy suit', 'a man in a dark navy suit'],
    ['a midnight blue uniform', 'a midnight blue uniform'],
    ['a singer in a long evening dress', 'a singer in a long evening dress'],
    ['a night watchman', 'a night watchman'],
    ['a woman with dark skin and dark hair', 'a woman with dark skin and dark hair'],
    ['a thief in a dark coat', 'a thief in a dark coat'],
    ['a man in the dark suit', 'a man in the dark suit'],
    ['a guard at night', 'a guard'],
    ['a guard on patrol late at night, tired', 'a guard on patrol, tired'],
    ['a dancer in the evening light, a red scarf', 'a dancer, a red scarf'],
    ['a dark-haired man in the dark', 'a dark-haired man'],
    ['a sailor by moonlight with a lantern', 'a sailor with a lantern'],
    ['a priest dimly lit by a candle, a black robe', 'a priest, a black robe'],
    ['a man silhouetted against the window', 'a man'],
    ['a boy under the night sky holding a kite', 'a boy holding a kite'],
    ['a farmer, dusk', 'a farmer'],
    ['a moonlit rider', 'a rider'],
    ['at night', 'at night'],
    // "Dark" and "light" are colours of clothes and hair, and a comma or an "and" goes on with those as well.
    ['a stocky man in a dark, hooded jacket', 'a stocky man in a dark, hooded jacket'],
    ['a man in a dark and worn overcoat', 'a man in a dark and worn overcoat'],
    ['a robber in the dark, heavy coat', 'a robber in the dark, heavy coat'],
    ['a man in the dark, two-piece suit', 'a man in the dark, two-piece suit'],
    ['dressed in a dark, hooded jacket and black jeans', 'dressed in a dark, hooded jacket and black jeans'],
    ['in a light, loose linen shirt and jeans', 'in a light, loose linen shirt and jeans'],
    ['a woman in a light and airy dress', 'a woman in a light and airy dress'],
    ['a face framed by dark, curly hair', 'a face framed by dark, curly hair'],
    // Where something else plainly begins they are light.
    ['a man in the dark, smiling', 'a man, smiling'],
    ['a man in the dark, a torch in his hand', 'a man, a torch in his hand'],
    ['a man in the dark with a torch', 'a man with a torch'],
    ['a dancer in the evening light, tired and pale', 'a dancer, tired and pale'],
    ['a guard after dark, tired and pale', 'a guard, tired and pale'],
    ['a woman in the light of a lamp, tired and pale', 'a woman, tired and pale'],
    ['a guard in the light of his torch', 'a guard'],
  ])('%s', (asked, kept) => expect(withoutLightPhrases(asked)).toBe(kept));

  it('a dark coat reaches the painter and the check of a new story; an older story is asked for as before', () => {
    const look = { name: 'x', key: 'x', role: 'clerk', basis: 'FICTION' as const, description: 'a clerk at night', costume: 'a midnight blue coat', features: 'dark hair' };
    const now = characterPrompt(style, look, forNew).prompt;
    expect(now).toContain('one single person: a clerk; wearing a midnight blue coat; distinguishing features: dark hair.');
    expect(characterBrief({ ...look, genericFigure: null }, true, forNew)).toBe('a clerk; costume: a midnight blue coat; features: dark hair');
    expect(characterPrompt(style, look).prompt).toContain('one single person: a clerk; wearing a blue coat; distinguishing features: hair.');
    expect(characterBrief({ ...look, genericFigure: null }, true)).toBe('a clerk at night; costume: a midnight blue coat; features: dark hair');
    // History & Economics is asked in its own words whatever the key.
    const theirs = promptStyleOf(history, true);
    expect(characterPrompt(theirs, look, forNew)).toEqual(characterPrompt(theirs, look));
    expect(posePrompt(theirs, look, 'pointing left', forNew)).toEqual(posePrompt(theirs, look, 'pointing left'));
    expect(propPrompt(theirs, 'a dark dog', { newStory: true, ownFace: 'animal' })).toEqual(propPrompt(theirs, 'a dark dog'));
    expect(setPrompt(theirs, 'a hall', forNew)).toEqual(setPrompt(theirs, 'a hall'));
    expect(afterSetPrompt(theirs, 'a hall', 'its door open', forNew)).toEqual(afterSetPrompt(theirs, 'a hall', 'its door open'));
  });

  it("a dark balaclava keeps its colour and is asked for as the check wants it: one plain colour, plain holes", () => {
    const robber = { name: 'x', basis: 'FICTION' as const, description: 'a robber', costume: 'a dark balaclava, a black jumper', features: 'tall' };
    const now = characterPrompt(style, robber, forNew).prompt;
    expect(now).toContain(`a dark balaclava, a black jumper (${MASK_PLAIN})`);
    expect(posePrompt(style, robber, 'running', forNew).prompt).toContain(`a dark balaclava, a black jumper (${MASK_PLAIN})`);
    expect(CARICATURE_RULE).toContain('is one plain colour, its eye and mouth holes plain openings');
    expect(MASK_PLAIN).toContain('one plain colour, its eye and mouth holes plain openings');
    // What it must not look like is never named: the image model draws what it is told of.
    expect(now).not.toMatch(/lips|blackface|caricature/i);
    expect(characterPrompt(style, robber).prompt).toContain('wearing a balaclava, a black jumper;');
  });
});

describe("a new story's place is seen from near (KI-980)", () => {
  const office = 'a police office with two desks, a filing cabinet and a door';
  const words = (p: { prompt: string }) => p.prompt;

  it('a room is asked for from a few steps away at eye level; a WIDE one, and an older story’s, as a wide shot', () => {
    const old = words(setPrompt(style, office));
    expect(old).toContain('simple flat background, wide shot, flat even lighting');
    expect(words(setPrompt(style, office, forNew))).toBe(old.replace('wide shot', NEAR_VIEW));
    expect(words(setPrompt(style, office, { newStory: true, view: 'WIDE' }))).toBe(old);
    expect(words(setPrompt(style, office, { newStory: false }))).toBe(old);
    // A place in the place's words would be drawn into it: the view names nobody.
    expect(NEAR_VIEW).not.toMatch(/\b(?:person|people|figure|character|man|woman|somebody|someone|nobody|human|adult)s?\b/i);
  });

  it.each([
    'a wide stretch of country seen from high above, looking straight down',
    'the harbour, an aerial view',
    'the town seen from a distance across the fields',
  ])('%s: a place asked for from far keeps its wide shot', (far) => {
    expect(setPrompt(style, far, forNew)).toEqual(setPrompt(style, far));
  });

  it('light from above is no far view', () => {
    expect(words(setPrompt(style, 'a cell lit from above', forNew))).toContain(NEAR_VIEW);
  });

  it("as the story left it, a new story's place names no size of shot: the picture it is painted from has one", () => {
    const old = words(afterSetPrompt(style, office, 'its door blown open'));
    const now = words(afterSetPrompt(style, office, 'its door blown open', forNew));
    expect(old).toContain('wide shot');
    expect(now).toBe(old.replace('wide shot, ', ''));
    expect(now).not.toMatch(/\b(?:wide|medium|close|near)\b[^.]*\b(?:shot|view)\b/);
    expect(words(afterSetPrompt(style, office, 'its door blown open', { newStory: true, view: 'WIDE' }))).toBe(now);
  });
});

/** What a painting is described as, whatever is on it: no person of its name is drawn (KI-981). */
const FRAMED = 'a flat picture frame with a simple coloured landscape inside, no people in it';

describe('a new story’s thing is asked for by what it is, and with the face it has (KI-980)', () => {
  it.each([
    ['The duffel bag', 'large, dark green canvas with two straps', 'duffel bag: large, dark green canvas with two straps'],
    ['The abandoned Bell 206 JetRanger', 'white with a blue stripe', 'a helicopter: white with a blue stripe'],
    ['The JetRanger', 'a small white helicopter', 'a small white helicopter'],
    ["The pilot's headset", 'two black cups on a band', 'headset: two black cups on a band'],
    ['The safe on the floor of the bank', 'a grey steel box with a dial', 'safe: a grey steel box with a dial'],
    ['The boxes', 'a grey box with a red light', 'a grey box with a red light'],
    ['Box 2', 'a red metal case', 'box: a red metal case'],
    ['Rex', 'a large dark guard dog', 'a large dark guard dog'],
    ['Spare batteries', 'one battery, silver', 'one battery, silver'],
    // A name that would be written on the picture, or names no thing, is left out.
    ['The ransom letter', 'a folded sheet of cream paper', 'a folded sheet of cream paper'],
    ['The number plate', 'a white metal strip', 'a white metal strip'],
    ['The "Wanted" sheet', 'a sheet with a drawn face', 'a sheet with a drawn face'],
    ['The evidence', 'a crowbar in a clear bag', 'a crowbar in a clear bag'],
    ['The proof', 'white, folded twice', 'white, folded twice'],
    ['The notes', 'white, torn at one edge', 'white, torn at one edge'],
    ['A bundle of letters', 'tied with a red ribbon', 'tied with a red ribbon'],
    // Not a vest that is proof against bullets, nor notes that are money, nor what opens a letter.
    ['Bullet-proof vest', 'black, thick', 'bullet proof vest: black, thick'],
    ['Bullet proof vest', 'black, thick', 'bullet proof vest: black, thick'],
    ['A wad of notes', 'green, held by a rubber band', 'wad of notes: green, held by a rubber band'],
    ['A bundle of 500-krona notes', 'a thick brick in plastic', 'bundle of krona notes: a thick brick in plastic'],
    ['Bank notes', 'a thick bundle', 'bank notes: a thick bundle'],
    ['The letter opener', 'silver, sharp', 'letter opener: silver, sharp'],
    // A measure or a holder says nothing alone: what it is of does.
    ['A pair of handcuffs', 'steel, with a short chain', 'pair of handcuffs: steel, with a short chain'],
    ['A pair of handcuffs', 'steel handcuffs with a short chain', 'steel handcuffs with a short chain'],
    ['A pair of bolt cutters', 'long red handles', 'pair of bolt cutters: long red handles'],
    ['A roll of duct tape', 'silver-grey, half used', 'roll of duct tape: silver-grey, half used'],
    ['A set of keys', 'three brass pieces on a ring', 'set of keys: three brass pieces on a ring'],
    ['The stick of dynamite', 'red, with a long fuse', 'stick of dynamite: red, with a long fuse'],
    ['A flock of sheep', 'white and woolly', 'flock of sheep: white and woolly'],
    ['A suit of armour', 'dented and grey', 'suit of armour: dented and grey'],
    ['The bag of the thief', 'black canvas', 'bag: black canvas'],
    // A make, a ship or a painting is only called so, and the description says what it is.
    ['Bell 206', 'a helicopter in police colours', 'a helicopter in police colours'],
    // A make no plain word is known of keeps its whole name where the description says looks alone: more than nothing.
    ['Bell 206', 'white with a blue stripe', 'Bell 206: white with a blue stripe'],
    ['Boeing 727', 'white with red stripe', 'Boeing 727: white with red stripe'],
    ['The stolen Boeing 727', 'a large white one', 'stolen Boeing 727: a large white one'],
    ['Cessna 172', 'a small white aeroplane with a red stripe', 'a small white aeroplane with a red stripe'],
    ['The AK-47', 'black steel, with a wooden stock', 'AK-47: black steel, with a wooden stock'],
    ['The AK-47', 'an old rifle with a wooden stock', 'an old rifle with a wooden stock'],
    ['MP5', 'black and short', 'MP5: black and short'],
    ['118', 'a grey metal door', 'a grey metal door'],
    ['Black Hawk', 'a dark green military helicopter', 'a dark green military helicopter'],
    ['The Sea Wolf', 'a small fishing boat', 'a small fishing boat'],
    ['Golden Eagle', 'a heavy gold coin', 'a heavy gold coin'],
    ['Woman with a Fan', FRAMED, FRAMED],
    ['Portrait of a Woman', FRAMED, FRAMED],
    ['Dove with Green Peas', FRAMED, FRAMED],
    ['Girl with a Pearl Earring', 'small, in a gilt frame', 'small, in a gilt frame'],
    // The thing's own word stays before a plainer one, a number of its own is only left out, and a statue is one.
    ['The ambulance', 'a white van with a red cross', 'ambulance: a white van with a red cross'],
    ['Locker 118', 'a grey metal door', 'locker: a grey metal door'],
    ['The 9mm pistol', 'black and short', 'pistol: black and short'],
    ['The bicycle', 'a rusty frame with two wheels', 'bicycle: a rusty frame with two wheels'],
    ['The mug', 'white china with a picture of a cat', 'mug: white china with a picture of a cat'],
    ['The statue', 'a large lion on a plinth', 'statue: a large lion on a plinth'],
    ['The pigeon', 'a grey bird', 'pigeon: a grey bird'],
  ])('%s: %s', (name, description, asked) => expect(propBrief(name, description)).toBe(asked));

  // The one retry of a wrong thing was told the first words of the description ("the one thing ... is heavy").
  it.each([
    ['The safe', 'heavy, old steel safe with a dial', 'the safe'],
    ['The holdall', 'large, dark green canvas holdall with two straps', 'the holdall'],
    ['The petrol can', 'old and rusty, a petrol can with a spout', 'the petrol can'],
    ['A pair of handcuffs', 'steel, with a short chain', 'the pair of handcuffs'],
    ['The abandoned Bell 206 JetRanger', 'white with a blue stripe', 'a helicopter'],
    ['Bell 206', 'a helicopter in police colours', 'a helicopter'],
    ['The flatbed', 'A 4.5 m long flatbed truck', 'the flatbed'],
    ['Rex', 'a large, dark guard dog with a collar', 'a large, dark guard dog'],
    ['Woman with a Fan', FRAMED, 'a flat picture frame'],
    ['Landscape with Cows', FRAMED, 'a flat picture frame'],
    ['The ransom letter', 'a folded sheet of cream paper', 'a folded sheet of cream paper'],
    // Neither says what it is: the retry is told the check's own words.
    ['The evidence', 'heavy, wrapped in plastic', null],
    // ... or only a make's whole name does.
    ['Bell 206', 'white with a blue stripe', 'the Bell 206'],
    ['The Boeing 727', 'a large white one', 'the Boeing 727'],
    ['Cessna 172', 'a small white aeroplane with a red stripe', 'a small white aeroplane'],
  ])('%s, %s: the retry of a wrong thing is told "%s"', (name, description, thing) => {
    expect(plainThing(name, description)).toBe(thing);
    const { todo, rejected } = retryTold([WRONG_THING_REASON], 'prop', { thing: plainThing(name, description) });
    expect(todo).toEqual(thing ? [`the one thing in the picture is ${thing}`] : []);
    expect(rejected).toEqual(thing ? [] : [WRONG_THING_REASON]);
  });

  it.each([
    ['Black Hawk', 'a dark green military helicopter'],
    ['Dove with Green Peas', FRAMED],
  ])('%s is asked for as the thing it is, and its check is told of no face', (name, description) => {
    const ownFace = ownFaceOf(name, description);
    const words = propBrief(name, description);
    const { prompt } = propPrompt(style, words, { newStory: true, ownFace });
    expect(prompt).toContain(`The object: ${description}. Just the object, it is not a character: no face`);
    const asked = qaPrompt({ kind: 'prop', description: words, period: null, anchored: true, ownFace });
    expect(asked).not.toMatch(/never a fault|hawk|dove/i);
  });

  it('a thing is drawn as before but for its words; an animal and a statue keep their face, and are told so to the check', () => {
    const bag = propPrompt(style, 'duffel bag: dark green canvas', forNew).prompt;
    expect(bag).toContain('The object: duffel bag: dark green canvas. Just the object, it is not a character: no face');
    const dog = propPrompt(style, 'a large dark guard dog', { newStory: true, ownFace: 'animal' });
    expect(dog.prompt).toContain('a single animal drawn as a simple 2D cartoon prop');
    expect(dog.prompt).toContain('The animal: a large dark guard dog. Just the animal itself, whole, with the face and the body such an animal has. No people, no text');
    expect(`${dog.prompt} ${dog.negativePrompt}`).not.toMatch(/not a character|no face|no legs|anthropomorphic/);
    const statue = propPrompt(style, 'a marble statue', { newStory: true, ownFace: 'likeness' });
    expect(statue.prompt).toContain('a single inanimate object drawn as');
    expect(`${statue.prompt} ${statue.negativePrompt}`).not.toMatch(/not a character|no face|no hands|anthropomorphic/);

    // A shark is asked for with no word of legs, and its check is not told that legs are expected of every animal.
    expect(ownFaceOf('The shark', 'grey, with a white belly')).toBe('animal');
    const shark = propPrompt(style, 'shark: grey, with a white belly', { newStory: true, ownFace: 'animal' });
    expect(`${shark.prompt} ${shark.negativePrompt}`).not.toMatch(/\blegs?\b/);

    const ask = { kind: 'prop' as const, description: 'a large dark guard dog', period: null, anchored: true };
    const limbs = 'the limbs its kind has (a dog has four legs, a fish or a snake has none)';
    expect(qaPrompt({ ...ask, ownFace: 'animal' })).toContain(limbs);
    expect(qaPrompt({ ...ask, ownFace: 'animal' })).toContain('they are expected and never a fault');
    expect(qaPrompt(ask)).not.toContain('never a fault');
    expect(qaPrompt({ ...ask, ownFace: null })).toBe(qaPrompt(ask));
  });

  it.each([
    ['Bow and arrow', 'dark wood', 'bow and arrow: dark wood, drawn together as one object'],
    ['Bow and arrow', 'a single Bow and arrow', 'a single Bow and arrow, drawn together as one object'],
    ['Hammer and chisel', 'a steel chisel.', 'hammer and chisel: a steel chisel, drawn together as one object'],
    // One thing after all: as they were.
    ['Black and white photograph', 'a small photograph', 'a small photograph'],
    ['Romeo and Juliet', 'a gilt picture frame', 'a gilt picture frame'],
    ['Hammer', 'a steel hammer', 'a steel hammer'],
    ['Horse and rider', 'a brown horse', 'horse and rider: a brown horse'],
  ])('a thing of two nouns is asked for and checked as both, together: %s, "%s"', (name, description, brief) => {
    expect(propBrief(name, description)).toBe(brief);
  });

  // Asked for as "a single animal ... just the animal itself", or as "an inanimate object ... no face, no legs".
  it.each([
    ['Horse and cart', 'a brown horse harnessed to a small wooden cart', null],
    ['Horse and cart', 'a single Horse and cart', null],
    ['Cart', 'a small wooden cart pulled by a brown horse', null],
    ['Horse-drawn cart', 'a small wooden cart', 'horse-drawn cart: a small wooden cart'],
    ['Horse and cart', 'a brown horse with a white nose', 'horse and cart: a brown horse with a white nose'],
    ['The hay cart', 'piled high, pulled by a donkey', 'hay cart: piled high, pulled by a donkey'],
  ])('%s, "%s": both are asked for, whole, and both are expected by the check', (name, description, words) => {
    const asked = propBrief(name, description);
    expect(asked).toBe(words ?? description);
    const ownFace = ownFaceOf(name, description);
    const p = propPrompt(style, asked, { newStory: true, ownFace });
    expect(p.prompt).toContain(
      'an animal in harness together with what it pulls or carries, drawn as a simple 2D cartoon prop',
    );
    expect(p.prompt).toContain(`The animal and what it pulls or carries: ${asked}. Draw both, each whole`);
    expect(`${p.prompt} ${p.negativePrompt}`).not.toMatch(/a single animal|just the animal|inanimate|no face|legs, /i);
    const check = qaPrompt({ kind: 'prop', description: asked, period: null, anchored: true, ownFace });
    expect(check).toContain('Both are expected and never a fault');
    expect(check).toContain('fullBody is false where either of them is missing or cut off');
    expect(check).not.toContain('exactly one of it');
    // Its owner may ask for the cart alone, and is not told that a horse is missing.
    const told = { kind: 'prop' as const, description: asked, period: null, anchored: true, ownFace };
    expect(qaPrompt({ ...told, note: 'only the cart, please' })).toContain('that one is enough');
    expect(check).not.toContain('that one is enough');
    // The next try is never told to draw one of the two alone.
    const thing = plainThing(name, description, { newStory: true })!;
    const again = retryTold([WRONG_THING_REASON, 'not a single figure', 'not full body'], 'prop', {
      thing,
      ownFace: true,
      inHarness: true,
    }).todo;
    expect(thing).toMatch(/^the (?:horse|donkey) with the cart it pulls$/);
    expect(again).toHaveLength(2);
    // An older story's retry says what it said.
    if (name === 'Cart') expect(plainThing(name, description)).toBe(description);
    expect(again[1]).toMatch(/^draw the animal and what it pulls or carries, joined as one, both whole/);
  });
});

describe('what QA 1.13 also answers (KI-980)', () => {
  const clean: QaVerdict = {
    singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true,
    noText: true, keyoutClean: true, sameCharacter: null, rightPlace: null, matchesProportions: null, drawingDefects: [],
    offBrief: [], parts: null, otherThings: [], objectDefects: [], resemblesPresenter: false, issues: [],
  };

  it('an answer without the new fields, and an old record, read as before; the other channel is not asked', () => {
    const schema = qaVisionSchema(sayWhat.content);
    expect(schema.safeParse(clean).success).toBe(true);
    expect(schema.parse({ ...clean, faces: 'left', rightThing: null, standsAsReference: true })).toMatchObject({ faces: 'left', standsAsReference: true });
    expect(schema.safeParse({ ...clean, faces: 'up' }).success).toBe(false);
    for (const kind of ['character', 'pose', 'prop', 'set'] as const) {
      expect(visionPassed({ ...clean, rightPlace: true }, kind)).toBe(true);
    }
    expect(qaSystemPrompt(sayWhat.content)).toMatch(/\n- rightThing \(PROPS ONLY[\s\S]*\n- faces \(POSES ONLY[\s\S]*\n- standsAsReference \(POSES ONLY/);
    expect(qaSystemPrompt(history.content)).not.toMatch(/rightThing|faces \(POSES|standsAsReference/);
  });

  it('the way a pose faces, and a pose that only stands there, are recorded and fail nothing', () => {
    for (const faces of ['left', 'right', 'viewer', null] as const) {
      expect(visionPassed({ ...clean, sameCharacter: true, faces, standsAsReference: true }, 'pose')).toBe(true);
      expect(visionReasons({ ...clean, sameCharacter: true, faces, standsAsReference: true }, 'pose')).toEqual([]);
    }
  });

  it('the check of a thing its owner asked for again is told their words, for that question alone', () => {
    const ask = { kind: 'prop' as const, description: 'a long black steel crowbar', period: null, anchored: true };
    const told = qaPrompt({ ...ask, note: 'it should be a sledgehammer,\nnot a crowbar ' });
    expect(told).toContain(
      'ITEM: a prop — a long black steel crowbar\n' +
        'Its owner had it drawn again and said: "it should be a sledgehammer, not a crowbar".',
    );
    expect(told).toContain('it is the thing asked for (rightThing); it changes no other check.');
    expect(told.replace(/\nIts owner.*/, '')).toBe(qaPrompt(ask));
  });

  it.each([
    ['set', 'it is the place asked for (rightPlace), but never the STYLE ANCHOR\'s own place, '],
    ['character', 'it is the one asked for and no entry of offBrief, '],
    ['pose', 'no entry of offBrief, and no reason for sameCharacter to be false, '],
  ] as const)('so is the check of a %s asked for again, and a complaint asks for no fault', (kind, counts) => {
    const ask = { kind, description: 'as it was first described', period: null, anchored: true };
    const told = qaPrompt({ ...ask, note: 'another one,\nplease ' });
    expect(told).toContain('\nIts owner had it drawn again and said: "another one, please". Where that asks for ');
    expect(told).toContain(`${counts}and a fault they complain of is still a fault; it changes no other check.`);
    expect(told.replace(/\nIts owner.*/, '')).toBe(qaPrompt(ask));
  });

  it('the check of a pose is told what its person was made again for, and what was said of the pose itself', () => {
    const ask = { kind: 'pose' as const, description: 'a judge; pose: pointing', period: null, anchored: true };
    const told = qaPrompt({ ...ask, personNote: 'make her a man', note: 'without the wig' });
    const [, person, pose] = told.split('\n');
    expect(person).toMatch(/^Its owner had the person of the BASE DRAWING drawn again and said: "make her a man"\. /);
    expect(person).toContain('no entry of offBrief');
    // They look as the base drawing does: only what is said of the pose may part them from it.
    expect(person).not.toContain('sameCharacter');
    expect(pose).toMatch(/^Its owner had it drawn again and said: "without the wig"\. /);
    expect(told.replace(/\nIts owner.*/g, '')).toBe(qaPrompt(ask));
  });

  it('a prop fails only for plainly another kind of thing; not said is no fault, and no other kind is asked', () => {
    expect(visionPassed({ ...clean, rightThing: false }, 'prop')).toBe(false);
    expect(visionReasons({ ...clean, rightThing: false }, 'prop')).toEqual([WRONG_THING_REASON]);
    expect(faultClass(WRONG_THING_REASON)).toBe('wrong thing');
    for (const rightThing of [true, null]) expect(visionPassed({ ...clean, rightThing }, 'prop')).toBe(true);
    expect(visionPassed({ ...clean, rightThing: false }, 'set')).toBe(true);
    expect(onlyWrongThing({ ...clean, rightThing: false })).toBe(true);
    expect(onlyWrongThing({ ...clean, rightThing: false, noText: false })).toBe(false);
    expect(onlyWrongThing(clean)).toBe(false);
    expect(onlyWrongThing(null)).toBe(false);
  });
});

describe('a retry is told how the picture is to be, not what came out wrong (KI-980)', () => {
  const words: RetryWords = { costume: 'a dark coat', features: 'a grey beard', furniture: 'the chair is drawn whole', build: 'a giant round head', thing: 'a helicopter' };
  const CLOTHES = 'wearing exactly this and nothing else: a dark coat';
  const BLANK = 'draw everything the person wears or holds with a plain, blank surface';
  const ARMS = 'draw exactly two arms, each whole and ending in one simple hand';

  it.each([
    ['pose', 'drawing defect: a third hand on the hip', ARMS],
    ['pose', 'drawing defect: 3 arms (one person has two arms)', ARMS],
    ['pose', 'drawing defect: a wrong number of fingers on the left hand', ARMS],
    ['pose', 'drawing defect: an extra hand floats beside the hip', ARMS],
    ['pose', 'drawing defect: a second head', 'draw one head, whole, on one body'],
    // The part that is wrong is told, not the one it is beside.
    ['pose', 'drawing defect: a third hand beside the head', ARMS],
    ['pose', 'drawing defect: an extra hand behind the head', ARMS],
    ['pose', 'drawing defect: beside the head floats a third hand', ARMS],
    ['pose', 'drawing defect: a second head above the left arm', 'draw one head, whole, on one body'],
    ['pose', 'drawing defect: two pupils in the left eye', 'draw a simple face, its eyes alike and each with exactly one pupil'],
    ['pose', 'drawing defect: a third leg', 'draw exactly two legs, each whole and ending in one foot'],
    ['pose', 'drawing defect: sits on air with no chair', 'the chair is drawn whole'],
    ['pose', 'drawing defect: raises an empty fist: no stamp', 'draw the thing the pose names held in the hand, the fingers closed around it'],
    ['pose', 'drawing defect: the drum floats beside the hip', 'draw what the person holds gripped in the hand, and what they wear touching the body'],
    ['pose', 'drawing defect: a leg left white and unfinished', 'draw every outline clean and closed, and colour every part in'],
    ['pose', 'drawing defect: a black mask with big pale lips', 'draw the mask in one plain colour, its eye and mouth holes plain openings'],
    ['character', 'drawing defect: letters on the badge', BLANK],
    ['character', 'has text in it', BLANK],
    ['prop', 'has text in it', 'draw every surface of it plain and blank'],
    ['set', 'has text in it', 'draw every sign, board, screen, page and label in the place as a plain blank shape'],
    ['set', 'has people in it', 'draw the place empty: only its own architecture, furniture and things'],
    ['character', 'drawing defect: carries two boxes', 'draw the person with both hands empty, holding and carrying nothing'],
    ['character', 'not alone in the picture: a car behind the legs', 'draw only the person, alone on plain white, with nothing beside, behind or around them'],
    ['character', 'not the brief: a red scarf where the brief says none', 'draw the person wearing exactly this and nothing else: a dark coat; with a grey beard'],
    ['pose', 'not the same person as the base drawing', 'draw the very same person as in the first reference image: the same face, hair and facial hair (a grey beard), the same clothes'],
    ['character', 'not a single figure', 'draw one person only, with one head and one body'],
    ['character', 'not full body', 'draw the whole of it inside the picture, with white left free on every side'],
    ['prop', 'drawing defect: red drips run down the box', 'draw everything clean and whole, exactly as described'],
    ['prop', 'drawing defect: a smiling face on the door', 'draw it as the plain lifeless thing it is'],
    ['prop', WRONG_THING_REASON, 'the one thing in the picture is a helicopter'],
  ] as const)('%s, %s', (kind, reason, todo) => {
    expect(retryTold([reason], kind, words)).toEqual({ todo: [todo], rejected: [] });
  });

  // The clothes alone were told for a man drawn where the brief says a woman, and the fault itself went unsaid.
  it.each([
    ['a stern woman in her fifties', 'a man where the brief says a woman'],
    ['a stern woman in her fifties', 'a thick moustache on a figure dressed as a woman'],
    ['a judge in her fifties', 'a bearded man where the brief says a woman'],
    ['a boy of ten', 'an old man where the brief says a child'],
    ['a stern woman in her fifties', 'a red scarf where the brief says none'],
    // What else the reason says is told as clothes: "old" is said of the coat, and "German" of nobody's sex.
    ['a bank clerk', 'an old brown coat where the brief says a dark one'],
    ['a bank clerk', 'a German uniform'],
  ])('%s: "%s" is told who the person is, and what they wear', (person, fault) => {
    for (const kind of ['character', 'pose'] as const) {
      expect(retryTold([`not the brief: ${fault}`], kind, { ...words, features: 'short hair', person })).toEqual({
        todo: [`draw the person described: ${person}; ${CLOTHES}; with short hair`],
        rejected: [],
      });
    }
  });

  it.each<[person: string | null, fault: string, told?: string]>([
    [null, 'a man where the clothes are a woman’s'],
    ['a bank clerk', 'a man where the clothes are a woman’s'],
    ['a bank clerk', 'a moustache on a figure dressed as a woman'],
    ['a man in a hurry', 'a child where the brief says a man in his forties', 'a man'],
    ['a clerk', 'an elderly woman where the clothes are a girl’s'],
    ['a tall man', 'an elderly man'],
  ])('%s says nothing of it: "%s" stays in its own words', (person, fault, told) => {
    const off = [`not the brief: ${fault}`];
    const { todo, rejected } = retryTold(off, 'pose', { ...words, features: 'short hair', person });
    if (told) expect(todo[0]).toContain(told);
    else expect({ todo, rejected }).toEqual({ todo: [], rejected: off });
  });

  it('a thing its owner asked for again is never told to be what it was called before', () => {
    const { todo } = retryTold([WRONG_THING_REASON], 'prop', { thing: 'the crowbar', asked: true });
    expect(todo).toEqual(['draw the one thing described, changed as the fix says']);
  });

  const OFF = 'not the brief: a woman where their owner asked for a man';
  const OTHER_PLACE =
    "shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described";
  const ANOTHER = 'not the same person as the base drawing';
  const SAME = 'draw the very same person as in the first reference image';
  it.each<[QaKind, string, RetryWords, string]>([
    ['character', OFF, { asked: true }, 'draw the person described, changed as the fix says'],
    ['pose', OFF, { asked: true }, 'draw the person described, changed as the fix says'],
    // A pose of a person made again: as their new drawing shows them, whatever their words still say.
    ['pose', OFF, { changed: true }, SAME],
    ['pose', OFF, { asked: true, changed: true }, `${SAME}, changed as the fix says`],
    ['pose', ANOTHER, { changed: true }, `${SAME}: the same face, hair and facial hair, the same clothes`],
    [
      'pose',
      ANOTHER,
      { asked: true },
      `${SAME}: the same face, hair and facial hair (grey hair in a bun), the same clothes, ` +
        'changed only as the fix says',
    ],
    [
      'set',
      OTHER_PLACE,
      { asked: true },
      'draw the place described and no other, changed as the fix says, with its own architecture, furniture and layout',
    ],
  ])('nor is a %s: "%s", %o', (kind, reason, said, todo) => {
    const was = { person: 'a stern woman in her fifties', costume: 'a black robe', features: 'grey hair in a bun' };
    expect(retryTold([reason], kind, { ...was, ...said })).toEqual({ todo: [todo], rejected: [] });
  });

  it('a fault nothing better can be said for is told in its own words, after what to draw; each thing once, six at most', () => {
    const p = { prompt: 'a clerk', negativePrompt: 'text' };
    const told = retryPrompt(p, ['drawing defect: a third arm', 'drawing defect: an extra hand', 'drawing defect: odd shading'], 'pose', words);
    expect(told.prompt).toBe(`a clerk. This time: ${ARMS}. The previous attempt was rejected because: drawing defect: odd shading. Avoid that this time`);
    expect(told.negativePrompt).toBe('text');
    const many = retryTold(Array.from({ length: 9 }, (_, i) => `drawing defect: odd ${i}`), 'pose', words);
    expect(many.todo.length + many.rejected.length).toBe(6);
    expect(retryPrompt(p, [], 'pose', words)).toEqual(p);
    // Without the words of the request (History & Economics) a retry is told exactly as it was.
    expect(retryPrompt(p, ['drawing defect: a third arm.'], 'pose').prompt).toBe('a clerk. The previous attempt was rejected because: drawing defect: a third arm. Avoid that this time');
    // Nothing better is known of a thing with no words, or of clothes the brief does not give.
    expect(retryTold([WRONG_THING_REASON, 'not the brief: a red scarf'], 'prop', {})).toEqual({ todo: [], rejected: [WRONG_THING_REASON, 'not the brief: a red scarf'] });
  });
});
