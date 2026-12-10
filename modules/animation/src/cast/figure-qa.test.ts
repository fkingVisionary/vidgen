import { sayWhatGuide } from '@docengine/channel';
import { CARTOON_STYLE_PACK, ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { ALONE_AND_BLANK, HELD_IN_HAND, STICK_BUILD, characterPrompt, personOnly, posePrompt } from './prompts.ts';
import { BODY_CLOSE_UP, CARICATURE_RULE, CastQaVision, DEFECT_PREFIX, GORE_RETRY, PAPER_RETRY, extraParts, FACE_CLOSE_UP, NOT_ALONE_PREFIX, NOT_ALONE_RETRY, OFF_BRIEF_PREFIX, PROPORTIONS_REASON, QA_PROMPT_VERSION, bodyCloseUp, checksFigures, faceCloseUp, qaPrompt, qaSystemPrompt, qaVisionSchema, recheckSystemPrompt, toldReasons, visionPassed, visionReasons } from './qa.ts';
import { promptStyleOf, retryPrompt } from './service.ts';

/**
 * A figure is drawn like the anchor's and without drawing defects
 * (2026-12-08). The second live look test of Say What? drew a chunkier cast
 * than its anchor (thick arms, a heavy face), hung a drum and a sheet of
 * paper in the air beside the hands that held them, and gave one dancer two
 * pupils in one eye; nothing caught any of it. So, where the anchors are
 * style only: the character and pose prompts of the stick-figure look say how
 * a body is built and that a held thing is in the hand; the asset QA says
 * whether the build is the anchor's and lists every drawing defect it sees
 * (either fails the picture, which is drawn again and told why); and it sees
 * the face enlarged, since an eye is a dozen pixels at sprite scale.
 * History & Economics is asked exactly what it always was.
 */

const sayWhat = { content: ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide())) };
const history = { content: historyEconomicsGuide('2026-12-01T00:00:00.000Z') };
const dancer = { name: 'A dancer', description: 'a grey-bearded townsman dancing', basis: 'GENERIC' as const, costume: 'a brown tunic and green hose', features: 'a long grey beard' };
const fine = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: null, issues: [] };

describe("the stick-figure look's prompts say how a body is built", () => {
  it('a character: a giant round head, a small body, stick-thin arms and legs, as the reference is built', () => {
    expect(STICK_BUILD).toBe(
      'a giant round head about as tall as all the rest of the figure, a small simple body, arms and legs as thin as sticks (each one thin line of even width, never thick, rounded, muscular or realistically shaped), small simple hands and feet, a face of very few lines with small dot eyes',
    );
    const anchored = characterPrompt(promptStyleOf(sayWhat, true), dancer);
    expect(anchored.prompt).toContain(`. The body is built exactly as the reference's figure is: ${STICK_BUILD}. Full body from head to feet`);
    expect(anchored.negativePrompt.split(', ')).toEqual(expect.arrayContaining(['thick arms', 'thick legs', 'muscular limbs', 'realistic body proportions', 'small head']));
    // Without an anchor (a style-anchor candidate) the build is said without a reference.
    expect(characterPrompt(promptStyleOf(sayWhat, false), dancer).prompt).toContain(`. The body is built like this: ${STICK_BUILD}. Full body from head to feet`);
  });

  it('a pose: the same build, and whatever is held is in the hand (a drum hung in the air, a paper beside the hands)', () => {
    const p = posePrompt(promptStyleOf(sayWhat, true), dancer, 'holding a small sheet of paper up in both hands');
    expect(p.prompt).toContain(`same colours, same proportions (${STICK_BUILD}), in exactly the same cartoon drawing style`);
    expect(HELD_IN_HAND).toContain('anything the person holds is gripped in the hand with the fingers closed around it');
    expect(HELD_IN_HAND).toContain('no object floats in the air beside the figure');
    expect(p.prompt).toContain(`, now holding a small sheet of paper up in both hands (${HELD_IN_HAND}), one single person (${ALONE_AND_BLANK}), full body`);
    expect(p.negativePrompt.split(', ')).toEqual(expect.arrayContaining(['thick arms', 'floating object', 'object hanging in the air']));
  });

  it("History & Economics' prompts say none of it (its golden file holds every word)", () => {
    for (const s of [promptStyleOf(history, true), promptStyleOf(history, false), { pack: CARTOON_STYLE_PACK, anchored: true }, CARTOON_STYLE_PACK]) {
      const c = characterPrompt(s, dancer);
      const p = posePrompt(s, dancer, 'holding a small sheet of paper up in both hands');
      for (const x of [c, p]) {
        expect(x.prompt).not.toContain('thin as sticks');
        expect(x.prompt).not.toContain(ALONE_AND_BLANK);
        expect(x.prompt).not.toContain('gripped in the hand');
        expect(x.negativePrompt).not.toContain('thick arms');
        expect(x.negativePrompt).not.toContain('floating object');
      }
    }
  });
});

describe('a face or a mask drawn as a racial caricature (CUT-3, KI-705)', () => {
  it('is a drawing defect in the first check and in the re-check of approved drawings, whatever the brief says', () => {
    // story 1's fourth render drew a robber's balaclava as a black face with big pale lips; both checks passed it
    expect(CARICATURE_RULE).toContain('a defect whatever the ITEM says');
    expect(CARICATURE_RULE).toContain('reads as blackface');
    expect(CARICATURE_RULE).toContain('a balaclava or a stocking mask is one plain colour, its eye and mouth holes plain openings');
    expect(qaSystemPrompt(sayWhat.content)).toContain(CARICATURE_RULE);
    expect(recheckSystemPrompt(sayWhat.content)).toContain(CARICATURE_RULE);
  });
});

describe('the asset QA of a figure where the anchors are style only', () => {
  it('asks for the build against the anchor and for every drawing defect, as required keys', () => {
    expect(QA_PROMPT_VERSION).toBe('animation-cast-qa-1.12-2026-12-09');
    expect(qaSystemPrompt(sayWhat.content)).toContain('Answer true or false for EVERY set, never null: an ITEM that describes a plain or abstract backdrop');
    const qa = qaSystemPrompt(sayWhat.content);
    expect(qa).toContain("- matchesProportions (CHARACTERS AND POSES ONLY, else null): the CANDIDATE's body is built like the figure in the STYLE ANCHOR: the same size of head against the body, the same thickness of arms and legs");
    expect(qa).toContain('false only for a difference anyone sees at a glance: thick, muscular or realistically shaped arms or legs where the anchor\'s are thin');
    expect(qa).toContain('- drawingDefects (CHARACTERS AND POSES ONLY, else []): every drawing defect plainly in the picture');
    for (const check of [
      'every eye has exactly one pupil',
      'two eyes, one nose and one mouth, as far as the style draws them',
      'two arms, two legs, two hands, and a believable number of fingers on each hand',
      'no doubled or merged features, no stray or extra limbs, no extra head',
      'no broken, open or melted outlines',
      'anything held or worn touches the hand or the body it belongs to (nothing hangs in the air)',
      'no text, signature or watermark',
      'Look at the FACE CLOSE-UP for the face',
      // What is never a defect: the style's own simplifications, and what a pose hides.
      "The style's own simplifications are NOT defects where the STYLE ANCHOR draws the same way (dot eyes, a face with no nose, mitten hands)",
      'a part hidden by the pose (the far eye of a profile, an arm behind the back, closed eyes) is not missing',
      'Any entry fails the picture, which is then drawn again and told what you wrote.',
    ]) {
      expect(qa, check).toContain(check);
    }
    const schema = qaVisionSchema(sayWhat.content);
    // (Say What? has a presenter and its anchors are style only: its answer also carries those two checks.)
    const asked = { ...fine, resemblesPresenter: false, rightPlace: null };
    expect(schema.safeParse({ ...asked, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [] }).success).toBe(true);
    expect(schema.safeParse({ ...asked, matchesProportions: null, drawingDefects: ['two pupils in the left eye'], parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 }, offBrief: [], otherThings: ['a small blue helicopter beside the head'], objectDefects: [] }).success).toBe(true);
    // All five are required (the parts counted and the things besides the person too): an answer without any of them is no answer.
    expect(schema.safeParse({ ...asked, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [] }).success).toBe(false);
    expect(schema.safeParse({ ...asked, matchesProportions: true, offBrief: [] }).success).toBe(false);
    expect(schema.safeParse({ ...asked, drawingDefects: [], parts: null, offBrief: [] }).success).toBe(false);
    expect(schema.safeParse({ ...asked, matchesProportions: true, drawingDefects: [] }).success).toBe(false);
    expect(schema.safeParse({ ...asked, matchesProportions: true, drawingDefects: [], offBrief: [] }).success).toBe(false);
  });

  it('a drawing defect rejects a character or a pose, with a reason the next attempt is told', () => {
    const v = { ...fine, matchesProportions: true, drawingDefects: ['two pupils in the left eye', 'the drum floats beside the hip'] };
    for (const kind of ['character', 'pose'] as const) {
      expect(visionPassed(v, kind)).toBe(false);
      expect(visionReasons(v, kind)).toEqual(['drawing defect: two pupils in the left eye', 'drawing defect: the drum floats beside the hip']);
      expect(visionPassed({ ...v, drawingDefects: [] }, kind)).toBe(true);
      expect(visionReasons({ ...v, drawingDefects: [] }, kind)).toEqual([]);
    }
    expect(DEFECT_PREFIX).toBe('drawing defect: ');
    // Only a figure is judged on it: a prop or a set answers [] and is never failed by it.
    for (const kind of ['prop', 'set'] as const) {
      expect(visionPassed({ ...v, rightPlace: true }, kind)).toBe(true);
      expect(visionReasons({ ...v, rightPlace: true }, kind)).toEqual([]);
    }
  });

  it("a body built unlike the anchor's rejects a character or a pose; no answer (no anchor shown) does not", () => {
    for (const kind of ['character', 'pose'] as const) {
      expect(visionPassed({ ...fine, matchesProportions: false, drawingDefects: [] }, kind)).toBe(false);
      expect(visionReasons({ ...fine, matchesProportions: false, drawingDefects: [], parts: null, issues: ['the arms are as thick as the body'] }, kind)).toEqual([PROPORTIONS_REASON, 'the arms are as thick as the body']);
      expect(visionPassed({ ...fine, matchesProportions: null, drawingDefects: [] }, kind)).toBe(true);
    }
    expect(PROPORTIONS_REASON).toBe("the body is not built like the style reference's figure: draw the same size of head against the body and arms and legs as thin as the reference's");
    for (const kind of ['prop', 'set'] as const) expect(visionPassed({ ...fine, rightPlace: true, matchesProportions: false, drawingDefects: [] }, kind)).toBe(true);
  });

  it("asks whether the figure is the brief's person: its clothes the brief's, its face and clothes in agreement (LABEL-1)", () => {
    const qa = qaSystemPrompt(sayWhat.content);
    for (const check of [
      "- offBrief (CHARACTERS AND POSES ONLY, else []): where the figure plainly is not the person the ITEM describes",
      '"a skirt and a laced bodice where the brief says a jerkin and hose", "a thick moustache on a figure dressed as a woman"',
      "THE CLOTHES are the brief's garments, of the kind the brief names: a jerkin is not a bodice, hose are not a skirt, a felt hat is not a bonnet",
      'THE FACE AND THE CLOTHES agree with each other and with the brief',
      'a beard or a moustache on a figure dressed as a woman, or a woman\'s dress, bodice or bonnet on a figure the brief makes a man, is an entry unless the brief asks for it',
      // The spirit stays: real contradictions strictly, small details loosely.
      'Judge real contradictions strictly and small details loosely: another shade of a colour, a different hat brim, hair length, a thicker or thinner moustache on a man, a missing button are never entries',
    ]) {
      expect(qa, check).toContain(check);
    }
    expect(qa).toContain('Judge real defects strictly and small details loosely');
  });

  it("a figure that is not the brief's person is rejected, with a reason the next attempt is told; a prop or a set never is", () => {
    const listener = { ...fine, matchesProportions: true, drawingDefects: [], parts: null, offBrief: ['a grey skirt and a mustard laced bodice where the brief says a brown woollen jerkin and grey woollen hose', 'a thick moustache on a figure dressed as a woman'] };
    for (const kind of ['character', 'pose'] as const) {
      expect(visionPassed(listener, kind)).toBe(false);
      expect(visionReasons(listener, kind)).toEqual(['not the brief: a grey skirt and a mustard laced bodice where the brief says a brown woollen jerkin and grey woollen hose', 'not the brief: a thick moustache on a figure dressed as a woman']);
      expect(visionPassed({ ...listener, offBrief: [] }, kind)).toBe(true);
      expect(visionReasons({ ...listener, offBrief: [] }, kind)).toEqual([]);
    }
    expect(OFF_BRIEF_PREFIX).toBe('not the brief: ');
    for (const kind of ['prop', 'set'] as const) expect(visionPassed({ ...listener, rightPlace: true }, kind)).toBe(true);
  });

  it('the face close-up is named in the request only when it is sent', () => {
    const base = { kind: 'pose' as const, description: 'a dancer; pose: dancing', period: 'Strasbourg, 1518', anchored: true };
    const plain = qaPrompt(base);
    const shown = qaPrompt({ ...base, closeUp: true }).split('\n');
    expect(plain).not.toContain('FACE CLOSE-UP');
    expect(shown.at(-2)).toBe('The FACE CLOSE-UP image is the top of the same figure enlarged on white: look there for the small defects of the face (pupils, eyes, mouth) that cannot be seen at the size of the whole figure.');
    expect(shown.filter((l) => !l.includes('FACE CLOSE-UP')).join('\n')).toBe(plain);
  });

  it('which pictures get the checks: characters and poses, where the anchors are style only', () => {
    expect((['character', 'pose', 'prop', 'set'] as const).map((k) => checksFigures(sayWhat.content, k))).toEqual([true, true, false, false]);
    expect((['character', 'pose', 'prop', 'set'] as const).map((k) => checksFigures(history.content, k))).toEqual([false, false, false, false]);
  });

  it('History & Economics is asked exactly what it always was, and a verdict of its own is judged as before', () => {
    const qa = qaSystemPrompt(history.content);
    expect(qa).not.toContain('matchesProportions');
    expect(qa).not.toContain('drawingDefects');
    expect(qa).not.toContain('offBrief');
    expect(qa).not.toContain('FACE CLOSE-UP');
    expect(qaVisionSchema(history.content)).toBe(CastQaVision);
    for (const kind of ['character', 'pose', 'prop', 'set'] as const) expect(visionPassed(fine, kind)).toBe(true);
  });
});

describe('the face close-up', () => {
  /** A keyed sprite 300 × 600: a red head (a disc of radius 100 centred at `cx`, 110) with one green "eye" dot, a thin black body, blue feet. */
  const figure = async (cx: number): Promise<Uint8Array> => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="600">
      <circle cx="${cx}" cy="110" r="100" fill="#d02020"/>
      <rect x="${cx + 30}" y="90" width="12" height="12" fill="#00c000"/>
      <rect x="${cx - 6}" y="210" width="12" height="330" fill="#000000"/>
      <rect x="${cx - 40}" y="540" width="80" height="60" fill="#2020d0"/>
    </svg>`;
    return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
  };
  const pixels = async (png: Uint8Array) => {
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const count = (test: (r: number, g: number, b: number, a: number) => boolean) => {
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (test(data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!)) n++;
      return n;
    };
    return { info, count };
  };

  it('is the top half of the figure, enlarged on white: the head and its eye, never the feet', async () => {
    const sprite = await figure(150);
    const close = (await faceCloseUp(sprite))!;
    const { info, count } = await pixels(close);
    // The top half of the figure (it stands from row 10 to row 599: 295 px) at most 1.2 times as wide: here the sprite's
    // whole width, 300 × 295, enlarged to 768 px on its long side.
    expect([info.width, info.height]).toEqual([FACE_CLOSE_UP.side, Math.round((FACE_CLOSE_UP.side * 295) / 300)]);
    expect(count((_r, _g, _b, a) => a < 255)).toBe(0);
    const green = count((r, g, b) => g > 150 && r < 80 && b < 80);
    // The 12 px eye is about 31 px across here: over six times the pixels it has in the whole figure at 512 px.
    expect(green).toBeGreaterThan(700);
    expect(count((r, g, b) => b > 150 && r < 90 && g < 90)).toBe(0);
    expect(count((r, g, b) => r > 180 && g < 80 && b < 80)).toBeGreaterThan(0.3 * info.width * info.height);
    // White where the sprite was transparent.
    expect(count((r, g, b) => r > 250 && g > 250 && b > 250)).toBeGreaterThan(0.2 * info.width * info.height);
  });

  it('follows the head when it is off the middle, and an empty sprite has none', async () => {
    // A wide sprite (a pose with an arm out): the head at the left, the crop no wider than 1.2 times its height.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="400">
      <circle cx="110" cy="100" r="100" fill="#d02020"/>
      <rect x="130" y="80" width="12" height="12" fill="#00c000"/>
      <rect x="104" y="190" width="12" height="210" fill="#000000"/>
      <rect x="700" y="380" width="200" height="20" fill="#2020d0"/>
    </svg>`;
    const close = (await faceCloseUp(new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer())))!;
    const { info, count } = await pixels(close);
    expect([info.width, info.height]).toEqual([FACE_CLOSE_UP.side, Math.round(FACE_CLOSE_UP.side / FACE_CLOSE_UP.aspect)]);
    expect(count((r, g, b) => g > 150 && r < 80 && b < 80)).toBeGreaterThan(700);
    expect(count((r, g, b) => r > 180 && g < 80 && b < 80)).toBeGreaterThan(0.3 * info.width * info.height);
    const blank = new Uint8Array(await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
    expect(await faceCloseUp(blank)).toBeNull();
  });
});

describe('the QA counts a figure\'s parts (PILOT-FIX-4: extra limbs and eyes got past the open list of defects)', () => {
  const fine = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, issues: [], matchesProportions: true, drawingDefects: [], offBrief: [], otherThings: [], objectDefects: [] };
  const one = { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 };
  it('more than one head, or more than two arms, hands, legs or eyes, fails a character or a pose and says what', () => {
    for (const kind of ['character', 'pose'] as const) {
      expect(visionPassed({ ...fine, parts: one }, kind)).toBe(true);
      expect(visionPassed({ ...fine, parts: { ...one, arms: 1, eyes: 0 } }, kind)).toBe(true);
      expect(visionPassed({ ...fine, parts: { ...one, arms: 3 } }, kind)).toBe(false);
      expect(visionReasons({ ...fine, parts: { ...one, arms: 3, eyes: 3 } }, kind)).toEqual(['drawing defect: 3 arms (one person has two arms)', 'drawing defect: 3 eyes (one person has two eyes)']);
      expect(visionReasons({ ...fine, parts: { ...one, heads: 2 } }, kind)).toEqual(['drawing defect: 2 heads (one person has one head)']);
    }
  });
  it("is a required answer on Say What?, absent from History & Economics' check", () => {
    const answer = { ...fine, resemblesPresenter: false, rightPlace: null };
    expect(qaVisionSchema(sayWhat.content).safeParse(answer).success).toBe(false);
    expect(qaVisionSchema(sayWhat.content).safeParse({ ...answer, parts: one }).success).toBe(true);
    expect(qaSystemPrompt(sayWhat.content)).toContain('- parts (CHARACTERS AND POSES ONLY, else null): COUNT what you see of the figure');
    expect(qaSystemPrompt(history.content)).not.toContain('COUNT what you see');
    expect(extraParts(null)).toEqual([]);
  });
});

describe('a person is alone in the picture, and its hands are counted arm by arm (QA 1.9, FIX-AT-SOURCE, SW-049)', () => {
  // Story 1's third render: the helicopter crew were described as "crew figures for Stockholm's two police helicopters,
  // standing by their grounded aircraft", drawn with small helicopters beside their heads, and passed; poses drawn with
  // folded arms and a third hand on the hip passed too.
  const crew =
    "one single crew, a man, in his thirties, medium height with broad shoulders, one of the police helicopter crews at Myttinge; Cut-out cartoon figures, giant round heads, dot eyes, stick-thin limbs; Generic crew figures for Stockholm's two police helicopters, standing by their grounded aircraft. No individual is identified.";
  const verdict = { ...fine, resemblesPresenter: false, rightPlace: null, matchesProportions: true, drawingDefects: [], parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 }, offBrief: [] };

  it('a thing drawn besides the person fails a character or a pose, and the retry is never told it by name', () => {
    const v = { ...verdict, otherThings: ['a small blue helicopter beside the head', 'a building behind the legs'] };
    for (const kind of ['character', 'pose'] as const) {
      expect(visionPassed(v, kind)).toBe(false);
      expect(visionReasons(v, kind)).toEqual([`${NOT_ALONE_PREFIX}a small blue helicopter beside the head`, `${NOT_ALONE_PREFIX}a building behind the legs`]);
      expect(visionPassed({ ...v, otherThings: [] }, kind)).toBe(true);
    }
    for (const kind of ['prop', 'set'] as const) expect(visionPassed({ ...v, rightPlace: true }, kind)).toBe(true);
    // The image model draws every thing it is told of: the retry says only that the person is drawn alone.
    expect(toldReasons(visionReasons(v, 'pose'))).toEqual([NOT_ALONE_RETRY]);
    expect(toldReasons(['drawing defect: a small blue helicopter floats beside the face', 'drawing defect: 3 hands (one person has two hands)'])).toEqual([NOT_ALONE_RETRY, 'drawing defect: 3 hands (one person has two hands)']);
    const retry = retryPrompt({ prompt: 'a crew member', negativePrompt: '' }, visionReasons(v, 'character')).prompt;
    expect(retry).toContain(NOT_ALONE_RETRY);
    expect(retry).not.toMatch(/helicopter|building/);
  });

  it('asks for the things besides the person, and for the hands arm by arm with the body enlarged, on Say What? only', () => {
    const qa = qaSystemPrompt(sayWhat.content);
    for (const check of [
      '- otherThings (CHARACTERS AND POSES ONLY, else []): everything drawn in the picture that is neither the person nor something they wear or hold',
      'Look at every edge and corner and around the head: a small, faint or half-hidden thing counts.',
      'whatever else the ITEM says about where they are, what they stand by or what their story is, the picture holds nothing but the person',
      'Count the hands arm by arm: trace each arm from its shoulder to its end, where its hand is',
      'so folded arms with a hand also on the hip are three hands',
      'Use the BODY CLOSE-UP for the arms and hands.',
    ]) {
      expect(qa, check).toContain(check);
    }
    const history = qaSystemPrompt(historyEconomicsGuide('2026-12-01T00:00:00.000Z'));
    expect(history).not.toContain('otherThings');
    expect(history).not.toContain('BODY CLOSE-UP');
    expect(qaVisionSchema(sayWhat.content).safeParse({ ...verdict }).success).toBe(false);
    expect(qaVisionSchema(sayWhat.content).safeParse({ ...verdict, otherThings: [] }).success).toBe(false);
    expect(qaVisionSchema(sayWhat.content).safeParse({ ...verdict, otherThings: [], objectDefects: [] }).success).toBe(true);
    const base = { kind: 'pose' as const, description: 'a crew member; pose: waving', period: null, anchored: true };
    expect(qaPrompt(base)).not.toContain('BODY CLOSE-UP');
    expect(qaPrompt({ ...base, closeUp: true, bodyCloseUp: true })).toContain('The BODY CLOSE-UP image is the rest of the same figure enlarged on white (its arms, hands and legs): count the arms and hands there, one by one.');
  });

  it("a person's words keep no vehicle or place they would put into the picture; everything else of them stays", () => {
    expect(personOnly(crew)).toBe('one single crew, a man, in his thirties, medium height with broad shoulders, one of the police crews at Myttinge; Cut-out cartoon figures, giant round heads, dot eyes, stick-thin limbs; Generic crew figures. No individual is identified');
    expect(personOnly('A morning jogger on the forest track who notices the abandoned helicopter from a distance.')).toBe('A morning jogger on the forest track');
    expect(personOnly("An anonymous staff member of a small flying operator's hangar, standing at the empty spot where a helicopter was kept.")).toBe('An anonymous staff member, standing at the empty spot');
    expect(personOnly("A helicopter operator's hangar worker and flight instructor in plain overalls, a generic figure.")).toBe("An operator's worker and flight instructor in plain overalls, a generic figure");
    expect(personOnly('a pilot in a flight suit beside his helicopter')).toBe('a pilot in a flight suit');
    expect(personOnly('a dark blue flight suit with a helicopter patch, black boots')).toBe('a dark blue flight suit with a patch, black boots');
    // A pose keeps what the person does, without what it is done to.
    expect(personOnly('pointing at the helicopter')).toBe('pointing');
    expect(personOnly('staring at the empty hangar floor')).toBe('staring at the empty floor');
    // Nothing of a person is lost that names no vehicle: words that only look like one, a name, a chair they sit on.
    for (const kept of ['a woman with jet-black hair', 'Vincent van Gogh style painter in a blue smock', 'sitting on a chair, head in hands', 'an office worker in a light blue shirt and grey trousers', 'wiry, a long face, a short black beard; a musician hired by the town to play for the dancing, a fiddle in his hands and a drum at his hip']) {
      expect(personOnly(kept)).toBe(kept);
    }
    expect(personOnly('beside the helicopter')).toBe('');
  });

  it("the crew's prompts name no helicopter on Say What?; History & Economics' are asked as before", () => {
    const spec = { name: 'Crew 1', description: crew, basis: 'GENERIC' as const, costume: 'a dark blue flight suit with a helicopter patch', features: 'a bushy brown moustache' };
    for (const anchored of [true, false]) {
      const c = characterPrompt(promptStyleOf(sayWhat, anchored), spec).prompt;
      expect(c).not.toMatch(/helicopter|aircraft/i);
      expect(c).toContain('one single person: one single crew, a man, in his thirties');
      expect(c).toContain(ALONE_AND_BLANK);
      const p = posePrompt(promptStyleOf(sayWhat, anchored), spec, 'pointing at the helicopter').prompt;
      expect(p).not.toMatch(/helicopter|aircraft/i);
      expect(p).toContain(', now pointing (');
      // A pose that was nothing but where the person stands is drawn standing relaxed.
      expect(posePrompt(promptStyleOf(sayWhat, anchored), spec, 'beside the helicopter').prompt).toContain(', now standing relaxed, arms at the sides, facing the viewer (');
    }
    expect(ALONE_AND_BLANK).toContain('alone on the plain white page with nothing around them');
    expect(ALONE_AND_BLANK).toContain('they have exactly two arms and two hands');
    const plain = { content: historyEconomicsGuide('2026-12-01T00:00:00.000Z') };
    expect(characterPrompt(promptStyleOf(plain, true), spec).prompt).toContain("standing by their grounded aircraft");
  });

  it('the body close-up is the figure from a third of its height down, enlarged on white: the hands, never the face', async () => {
    // A keyed sprite 300 × 600: a red head at the top, a black body, a green "third hand" at the hip, blue feet.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="600">
      <circle cx="150" cy="110" r="100" fill="#d02020"/>
      <rect x="144" y="210" width="12" height="330" fill="#000000"/>
      <rect x="160" y="330" width="30" height="30" fill="#00c000"/>
      <rect x="110" y="540" width="80" height="60" fill="#2020d0"/>
    </svg>`;
    const close = (await bodyCloseUp(new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer())))!;
    const { data, info } = await sharp(close).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const count = (test: (r: number, g: number, b: number) => boolean) => {
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (test(data[i]!, data[i + 1]!, data[i + 2]!)) n++;
      return n;
    };
    expect(Math.max(info.width, info.height)).toBe(BODY_CLOSE_UP.side);
    // The hand is enlarged (30 px across in the sprite): far more of it than at the size of the whole figure.
    expect(count((r, g, b) => g > 150 && r < 80 && b < 80)).toBeGreaterThan(2000);
    expect(count((r, g, b) => b > 150 && r < 90 && g < 90)).toBeGreaterThan(0);
    // The head starts above a third of the figure's height: at most its lowest rim is in the crop.
    expect(count((r, g, b) => r > 180 && g < 80 && b < 80)).toBeLessThan(0.05 * info.width * info.height);
    const blank = new Uint8Array(await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
    expect(await bodyCloseUp(blank)).toBeNull();
  });
});

describe('QA 1.12 (CUT-4): gore, an empty raised hand, and the defects of an object or a place', () => {
  const thing = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, issues: [], resemblesPresenter: false, rightPlace: true, matchesProportions: null, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [] };

  it('asks for the defects of a prop or a set, and for gore and an empty raised hand on a person, on Say What? only', () => {
    const qa = qaSystemPrompt(sayWhat.content);
    expect(qa).toContain('- objectDefects (PROPS AND SETS ONLY, else []): every defect plainly in the object or the place');
    expect(qa).toContain('a cracked box is not a bleeding one');
    expect(qa).toContain('a place drawn on a sheet of blank paper, with a white margin or border round it (a cutaway standing on white), is an entry');
    expect(qa).toContain('an empty raised fist where the ITEM says the person raises a stamp is a defect');
    expect(qa).toContain('Blood, wounds or gore the ITEM does not ask for are a defect');
    const history = qaSystemPrompt(historyEconomicsGuide('2026-12-01T00:00:00.000Z'));
    expect(history).not.toContain('objectDefects');
    // A required answer: without it the answer is no answer.
    const { objectDefects: _left, ...without } = thing;
    expect(qaVisionSchema(sayWhat.content).safeParse(without).success).toBe(false);
    expect(qaVisionSchema(sayWhat.content).safeParse(thing).success).toBe(true);
  });

  it('a defect of its own fails a prop or a set with its reason; a person is judged as before', () => {
    // Story 1's decoy box was drawn with red drips running down it; its depot stood on a sheet of blank paper.
    expect(visionPassed(thing, 'prop')).toBe(true);
    expect(visionPassed(thing, 'set')).toBe(true);
    const drips = { ...thing, objectDefects: ['red drips run down the right box'] };
    expect(visionPassed(drips, 'prop')).toBe(false);
    expect(visionReasons(drips, 'prop')).toEqual([`${DEFECT_PREFIX}red drips run down the right box`]);
    const paper = { ...thing, objectDefects: ['the place stands on blank white paper'] };
    expect(visionPassed(paper, 'set')).toBe(false);
    expect(visionReasons(paper, 'set')).toEqual([`${DEFECT_PREFIX}the place stands on blank white paper`]);
    expect(visionPassed({ ...drips, matchesProportions: true, parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 } }, 'character')).toBe(true);
  });

  it('the retry is never told what it would draw again: drips, paper, or (for a person only) a vehicle', () => {
    expect(toldReasons([`${DEFECT_PREFIX}red drips run down the right box`], 'prop')).toEqual([GORE_RETRY]);
    expect(toldReasons([`${DEFECT_PREFIX}blood on the shirt`], 'pose')).toEqual([GORE_RETRY]);
    expect(toldReasons(['blank paper round the place (25% of the picture, 100% of its edge): draw the place to every edge of the picture, with no white margin, border or paper around it'], 'set')).toEqual([PAPER_RETRY]);
    expect(toldReasons([`${DEFECT_PREFIX}the place stands on blank white paper`], 'set')).toEqual([PAPER_RETRY]);
    // A prop or a set may be the very vehicle or hangar: its reason keeps its words (a person's never does).
    expect(toldReasons(["the helicopter's tail is cut off at the edge"], 'prop')).toEqual(["the helicopter's tail is cut off at the edge"]);
    expect(toldReasons(['the hangar has no doors'], 'set')).toEqual(['the hangar has no doors']);
    expect(toldReasons(["the helicopter's tail is cut off at the edge"], 'character')).toEqual([NOT_ALONE_RETRY]);
    expect(retryPrompt({ prompt: 'a police helicopter', negativePrompt: '' }, ["the helicopter's tail is cut off at the edge"], 'prop').prompt).toBe("a police helicopter. The previous attempt was rejected because: the helicopter's tail is cut off at the edge. Avoid that this time");
    // A sheet of paper a person holds is not a set's paper.
    expect(toldReasons([`${DEFECT_PREFIX}the paper floats beside the hand`], 'pose')).toEqual([`${DEFECT_PREFIX}the paper floats beside the hand`]);
  });
});
