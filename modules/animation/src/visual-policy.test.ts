import { CARTOON_STYLE_PACK, CastQaVision, ChannelProfile, historyEconomicsGuide, type ChannelStyleGuideContent } from '@docengine/core';
import { keyoutWhite } from '@docengine/providers/keyout';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { DRAMATIC_LOOK_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { characterPrompt, posePrompt, propPrompt, setPrompt } from './cast/prompts.ts';
import { CastQaVisionWithPresenter, keyoutChecks, qaSystemPrompt, qaVisionSchema, visionPassed, visionReasons } from './cast/qa.ts';
import { imageModelOf, promptStyleOf } from './cast/service.ts';
import { artDirectionSystemPrompt, castReviewSystemPrompt } from './stage/direction.ts';
import { lookSystemPrompt, lookThresholdOf } from './stage/look.ts';
import { choreographySystemPrompt } from './stage/prompts.ts';
import { surfacesSystemPrompt } from './stage/surfaces.ts';
import { DEFAULT_VISUAL_POLICY, isPresenter, lookWords, nameWords, visualPolicy } from './visual-policy.ts';

/**
 * The animation engine's visual policy comes from the guide version's
 * profile. History & Economics (the default) keeps its cut-out cartoon
 * prompts word for word (the golden tests); a channel drawn in dramatic light
 * with cel shading and a presenter-only stage (the look Say What? was first
 * configured with, before SW-021 made it a cut-out cartoon) gets prompts,
 * checks and judges written for that look, and none of History & Economics'
 * wording. Say What? itself (the cut-out cartoon with only its presenter) is
 * tested in say-what-look.test.ts.
 */

const AT = '2026-12-01T00:00:00.000Z';
const he = historyEconomicsGuide(AT);
const illustrated: ChannelStyleGuideContent = {
  ...he,
  visualStyle: { name: 'Say What? illustrated', promptFragment: 'premium illustrated documentary, graphic-novel style, bold controlled outlines, rich cel shading, cinematic colour', bannedLooks: ['photoreal', 'flat vector clipart', '3D render'], anchors: he.visualStyle.anchors, modernAnchors: he.visualStyle.modernAnchors },
  rules: [],
  profile: ChannelProfile.parse(DRAMATIC_LOOK_PROFILE_V1),
};
const thijs = { name: 'Thijs', description: 'a lanky young florist at night, dimly lit', basis: 'FICTION' as const, costume: 'a green doublet in candlelight', features: 'a red nose' };

/** Every prompt the engine builds for a guide (system prompts and cast prompts). */
function everyPrompt(g: ChannelStyleGuideContent): Record<string, string> {
  const style = promptStyleOf({ content: g }, true);
  const c = characterPrompt(style, thijs);
  const p = posePrompt(style, { basis: 'FICTION', costume: 'a green doublet', features: 'a red nose' }, 'pointing');
  const prop = propPrompt(style, 'a clay cup');
  const set = setPrompt(style, 'a still canal at night between brick houses, moonlit');
  return {
    choreography: choreographySystemPrompt(g),
    look: lookSystemPrompt(g, true),
    qa: qaSystemPrompt(g),
    review: castReviewSystemPrompt(g),
    direction: artDirectionSystemPrompt(g, { character: true, set: true }),
    surfaces: surfacesSystemPrompt(visualPolicy(g.profile)),
    character: `${c.prompt}\n${c.negativePrompt}`,
    pose: `${p.prompt}\n${p.negativePrompt}`,
    prop: `${prop.prompt}\n${prop.negativePrompt}`,
    set: `${set.prompt}\n${set.negativePrompt}`,
  };
}

describe('the visual policy of a guide version', () => {
  it('is History & Economics for its guide (and the defaults); the cast service draws its golden prompts', () => {
    expect(visualPolicy(he.profile)).toEqual(DEFAULT_VISUAL_POLICY);
    expect(DEFAULT_VISUAL_POLICY).toMatchObject({ descriptor: 'cut-out cartoon history channel', medium: 'cut-out cartoon', lighting: 'flat-even', shading: 'none', presence: 'every-scene', periodCostume: true, presenter: null });
    // What the cast service sends for History & Economics is what the golden cases build from the bare pack.
    const style = promptStyleOf({ content: he }, true);
    const bare = { pack: CARTOON_STYLE_PACK, anchored: true };
    expect(characterPrompt(style, thijs)).toEqual(characterPrompt(bare, thijs));
    expect(posePrompt(style, { basis: 'FICTION' }, 'shocked')).toEqual(posePrompt(bare, { basis: 'FICTION' }, 'shocked'));
    expect(propPrompt(style, 'a pipe')).toEqual(propPrompt(bare, 'a pipe'));
    expect(setPrompt(style, 'a canal at night')).toEqual(setPrompt(bare, 'a canal at night'));
    expect(surfacesSystemPrompt(visualPolicy(he.profile))).toBe(surfacesSystemPrompt());
    expect(imageModelOf({ content: he })).toBeNull();
    expect(lookThresholdOf(he, undefined)).toBe(6);
    expect(lookThresholdOf(he, 7)).toBe(7);
  });

  it("is the channel's own for another profile", () => {
    expect(visualPolicy(illustrated.profile)).toEqual({
      descriptor: 'illustrated documentary entertainment channel of extraordinary true stories',
      medium: 'fully illustrated graphic-novel documentary',
      lighting: 'dramatic',
      shading: 'cel',
      presence: 'presenter-only',
      periodCostume: true,
      presenter: {
        castKey: 'say-what-presenter',
        name: 'The Say What? presenter',
        aliases: ['the Say What? mascot', 'retro television presenter'],
        look: expect.stringMatching(/^a retro television set for a head: yellow casing, white screen/),
      },
    });
    expect(lookWords(visualPolicy(illustrated.profile))).toBe('cel shading, dramatic key light');
  });
});

describe('dramatic light and cel shading', () => {
  const style = promptStyleOf({ content: illustrated }, true);
  const FRAMING = 'cel-shaded with a dramatic key light, a hard clean bold outline closed all around, isolated on a plain pure white background, no backdrop, no glow, no cast shadow, nothing else in the picture';

  it('draws characters, poses and props cel-shaded in a key light, still isolated on pure white with no cast shadow', () => {
    const c = characterPrompt(style, thijs);
    const p = posePrompt(style, { basis: 'FICTION', costume: 'a green doublet', features: 'a red nose' }, 'pointing at a moonlit canal');
    const prop = propPrompt(style, 'a clay cup glowing at night');
    for (const x of [c, p, prop]) {
      expect(x.prompt.endsWith(FRAMING)).toBe(true);
      expect(x.prompt).not.toMatch(/flat even lighting|cartoon/);
      expect(x.negativePrompt.split(', ')).toEqual(expect.arrayContaining(['cast shadow', 'dark background', 'black background', 'gradient background', 'ground shadow', 'rim light', 'glow', 'backdrop']));
      expect(x.negativePrompt).not.toMatch(/dramatic lighting|\bshadows\b/);
      // A sprite carries no time of day: the set does.
      expect(x.prompt).not.toMatch(/\bat night\b|\bmoonlit\b|\bdimly lit\b|candlelight/);
    }
    expect(c.prompt.startsWith('in exactly the same drawing style as the reference image: premium illustrated documentary')).toBe(true);
    expect(prop.prompt).toMatch(/^a single inanimate object drawn as an illustrated prop, matching the line and the way of colouring of the reference image \(the reference is another picture, given only for its drawing style: draw nothing that is in it\)/);
  });

  it('paints a set in its own light, with atmosphere, depth and perspective', () => {
    const s = setPrompt(style, 'a still canal at night between brick houses, moonlit');
    // The place first (this profile's anchors are style only: see cast/prompts.test.ts), then its light, atmosphere and depth.
    expect(s.prompt.startsWith('background scene of ONE place: a still canal at night between brick houses, moonlit. Draw this place and only this place')).toBe(true);
    expect(s.prompt).toContain('an illustrated environment with dramatic lighting, atmosphere, depth and perspective, cel-shaded, wide shot');
    expect(s.negativePrompt).not.toContain('dark night scene');
    expect(s.negativePrompt.split(', ')).toEqual(expect.arrayContaining(['people', 'characters', 'text']));
  });

  it('puts what the key-out needs in the prompt itself, never a rim light: a model run without guidance ignores the negative prompt', () => {
    const real = { name: 'Jan Steen', description: 'the painter', basis: 'REAL_LABELLED' as const, genericFigure: 'a painter in a dark smock', costume: 'a smock', features: 'a brush' };
    const prompts = [characterPrompt(style, thijs), characterPrompt(style, real), posePrompt(style, { basis: 'FICTION', costume: 'a green doublet' }, 'pointing'), posePrompt(style, { basis: 'REAL_LABELLED', costume: 'a smock' }, 'pointing'), propPrompt(style, 'a clay cup')];
    for (const x of prompts) {
      for (const must of ['plain pure white background', 'a hard clean bold outline closed all around', 'no backdrop', 'no glow', 'no cast shadow']) expect(x.prompt).toContain(must);
      expect(x.prompt).not.toMatch(/\brim\b/);
    }
    // A real person's generic face is in the prompt too (the likeness words of the negative prompt may be ignored).
    expect(characterPrompt(style, real).prompt).toContain('one single person: a generic illustrated figure with a generic, non-portrait face: a painter in a dark smock, not a likeness of any real person');
    expect(posePrompt(style, { basis: 'REAL_LABELLED', costume: 'a smock' }, 'pointing').prompt).toMatch(/^the same character as the first reference image, same face \(a generic, non-portrait face\), same facial hair/);
    expect(characterPrompt(style, thijs).prompt).not.toContain('non-portrait');
    // The art director and the judges no longer ask for (or excuse) a rim light on a sprite.
    for (const text of [artDirectionSystemPrompt(illustrated, { character: true, set: true }), qaSystemPrompt(illustrated), castReviewSystemPrompt(illustrated), lookSystemPrompt(illustrated, true)]) expect(text).not.toMatch(/\brim\b/);
  });

  it('keys a cel-shaded, rim-lit figure with a closed bold outline out of its white background', async () => {
    // Two-tone cel shading, a near-white rim light just inside a closed dark outline, on pure white, no cast shadow.
    const svg = `<svg width="256" height="256" xmlns="http://www.w3.org/2000/svg">
      <defs><clipPath id="b"><ellipse cx="128" cy="160" rx="50" ry="70"/></clipPath></defs>
      <rect width="256" height="256" fill="#ffffff"/>
      <ellipse cx="128" cy="160" rx="50" ry="70" fill="#c0392b"/>
      <rect x="128" y="80" width="60" height="160" fill="#7b241c" clip-path="url(#b)"/>
      <ellipse cx="128" cy="160" rx="43" ry="63" fill="none" stroke="#fafafa" stroke-width="5" stroke-dasharray="70 400" clip-path="url(#b)"/>
      <ellipse cx="128" cy="160" rx="50" ry="70" fill="none" stroke="#111111" stroke-width="8"/>
      <circle cx="128" cy="62" r="30" fill="#f2c9a0" stroke="#111111" stroke-width="8"/>
    </svg>`;
    const png = new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
    const k = await keyoutWhite(png);
    const r = await keyoutChecks(k.png, k.bbox, k.source);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    // The rim light inside the outline survives the key-out (only white reached from the edges is cut).
    const { data } = await sharp(k.png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let rim = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] === 255 && data[i]! > 240 && data[i + 1]! > 240 && data[i + 2]! > 240) rim++;
    expect(rim).toBeGreaterThan(20);
  });

  it("has the asset QA and the look judge judge against the channel's look instead of failing it", () => {
    const qa = qaSystemPrompt(illustrated);
    expect(qa).toContain('You are the art QA of an illustrated documentary entertainment channel of extraordinary true stories.');
    expect(qa).toContain("the figure's own cel shading, dramatic key light are this channel's look, never a fault; sets: true (a set carries dramatic light, atmosphere, depth and perspective).");
    expect(qa).toContain('(line weight, bold closed outline, proportions, cel shading, dramatic key light)');
    expect(qa).not.toMatch(/evenly lit|wobbly outline|flat colours/);
    const look = lookSystemPrompt(illustrated, true);
    expect(look).toContain("no photoreal look (cel shading, dramatic key light and bold outlines are this channel's look, never a fault)");
    expect(look).toContain('never mark a set down for its light, darkness, atmosphere or depth');
    expect(look).toContain('Never ask to add a stand-in character or the presenter to a scene');
    expect(look).not.toMatch(/CARTOON|guide character|painted look/);
    const review = castReviewSystemPrompt(illustrated);
    expect(review).toContain('fully illustrated graphic-novel documentary');
    expect(review).toContain('cel shading, dramatic key light');
  });

  it('tells the art director and the choreographer that sets carry the light and nobody stands in', () => {
    const direction = artDirectionSystemPrompt(illustrated, { character: true, set: true });
    expect(direction).toContain('You are the art director of an illustrated documentary entertainment channel of extraordinary true stories.');
    expect(direction).toContain('sprites are drawn cel-shaded with a dramatic key light and a hard clean outline, isolated on plain white with no backdrop and no glow');
    expect(direction).toContain('the same place by day and by night is two sets');
    expect(direction).toContain(
      'NO STAND-IN: cast only the people the shots show; a shot where the record shows nobody shows the place and its objects, never an invented companion. The channel\'s presenter, "The Say What? presenter" (a retro television set for a head: yellow casing, white screen',
    );
    expect(direction).toContain('light chunky shoes), is never cast here, nor any character that looks like it or is named after it: it is drawn from its own master in its own segments.');
    expect(direction).toContain('PERIOD COSTUME');
    const choreography = choreographySystemPrompt(illustrated);
    expect(choreography).toContain('you stage storyboard shots as illustrated scenes');
    expect(choreography).toContain('THIS IS AN ILLUSTRATED STAGE, NOT A FILM');
    expect(choreography).toContain('never add a stand-in character, and an ABSENCE shot has no actors at all');
    expect(choreography).toContain('The channel\'s presenter, "The Say What? presenter" (a retro television set for a head');
    expect(choreography).toContain('light chunky shoes), never appears in these scenes, nor any character, pose or prop that looks like it: it has its own segments.');
    expect(choreography).not.toContain('the GUIDE (the FICTION character of the cast) stands in');
    expect(surfacesSystemPrompt(visualPolicy(illustrated.profile))).toContain('in an illustrated background picture');
  });
});

describe('channel isolation', () => {
  it("never gives another channel History & Economics' wording or worked examples", () => {
    const HE = /cut-out cartoon history channel|comedic history|1637|haarlem|tulip|florist|quay|merchants|clay pipe|coin purse|\bslate\b|\bjug\b|like the tavern|breeches/i;
    for (const [name, text] of Object.entries(everyPrompt(illustrated))) {
      const hit = HE.exec(text.replace(/a lanky young florist/g, ''));
      expect(hit?.[0] ?? null, name).toBeNull();
    }
    // History & Economics still has them.
    expect(Object.values(everyPrompt(he)).some((t) => HE.test(t))).toBe(true);
  });

  it('a profile without a guide in every scene and without period costume is taught neutral examples', () => {
    const modern: ChannelStyleGuideContent = { ...illustrated, profile: ChannelProfile.parse({ ...DRAMATIC_LOOK_PROFILE_V1, visual: { ...DRAMATIC_LOOK_PROFILE_V1.visual, presence: 'none', periodCostume: false, lighting: 'flat-even', shading: 'cel' } }) };
    const direction = artDirectionSystemPrompt(modern, { character: false, set: false });
    expect(direction).toContain('Every character gets a COSTUME head to toe');
    expect(direction).not.toMatch(/PERIOD COSTUME/);
    // Its presenter is never cast in a story scene, whoever else is on stage.
    expect(direction).toContain('The channel\'s presenter, "The Say What? presenter"');
    expect(direction).toContain('one set can serve day and night shots (light is a tint)');
    const qa = qaSystemPrompt(modern);
    expect(qa).toContain('clothes, objects and setting fit the time and place given');
    const sprite = characterPrompt(promptStyleOf({ content: modern }, false), thijs);
    expect(sprite.prompt.endsWith('cel-shaded, flat even lighting, a hard clean bold outline closed all around, isolated on a plain pure white background, no backdrop, no glow, no cast shadow, nothing else in the picture')).toBe(true);
  });
});

describe('per-channel generation settings', () => {
  it("holds a channel's look bar between 4 and 9, whatever a version stored before says", () => {
    const bar = (lookThreshold: number) => ({ ...illustrated, profile: ChannelProfile.parse({ ...DRAMATIC_LOOK_PROFILE_V1, production: { ...DRAMATIC_LOOK_PROFILE_V1.production, lookThreshold } }) });
    expect(lookThresholdOf(bar(0), 5)).toBe(4);
    expect(lookThresholdOf(bar(2.5), undefined)).toBe(4);
    expect(lookThresholdOf(bar(10), 5)).toBe(9);
    expect(lookThresholdOf(bar(4), 5)).toBe(4);
    expect(lookThresholdOf(bar(8.5), 5)).toBe(8.5);
    // The deployment's own setting is the operator's.
    expect(lookThresholdOf(illustrated, 2)).toBe(2);
  });

  it("reads the channel's image model and look bar from its profile", () => {
    const own: ChannelStyleGuideContent = { ...illustrated, profile: ChannelProfile.parse({ ...DRAMATIC_LOOK_PROFILE_V1, production: { ...DRAMATIC_LOOK_PROFILE_V1.production, imageModel: 'channel-image-model', lookThreshold: 7.5 } }) };
    expect(imageModelOf({ content: own })).toBe('channel-image-model');
    expect(imageModelOf({ content: illustrated })).toBeNull();
    // The channel's bar wins over the deployment's setting; without one the setting, else 6.
    expect(lookThresholdOf(own, 5)).toBe(7.5);
    expect(lookThresholdOf(illustrated, 5)).toBe(5);
    expect(lookThresholdOf(illustrated, undefined)).toBe(6);
  });
});

/**
 * The presenter (SW-006): drawn only from its own master, never painted from
 * a prompt and never cast in a story scene. One matcher decides what is the
 * presenter: its cast key, its name and its aliases, however written.
 */
describe("the channel's presenter", () => {
  const v = visualPolicy(illustrated.profile);

  it('is matched by its key, its name and its aliases, however written, and nothing else', () => {
    for (const text of [
      'say-what-presenter',
      'The Say What? presenter',
      'the-say-what-presenter',
      'Say What presenter',
      'say-what-presenter-2',
      'SAY WHAT? PRESENTER',
      "Say What?'s presenter",
      'the Say What? mascot',
      'say-what-mascot',
      'A retro television presenter',
      'The Say What? presenter (host)',
      'say-what-presenter-mascot',
    ]) {
      expect(isPresenter(v, text), text).toBe(true);
    }
    for (const text of ['pieter-graanhout', 'The presenter', 'presenter', 'What', 'Say', 'a television', 'retro-presenter', 'say-what', 'television presenter', '', null, undefined]) {
      expect(isPresenter(v, text), String(text)).toBe(false);
    }
    // Any one of several keys and names.
    expect(isPresenter(v, 'host', 'The Say What? presenter')).toBe(true);
    // History & Economics has no presenter: nothing is it.
    expect(isPresenter(DEFAULT_VISUAL_POLICY, 'say-what-presenter', 'The Say What? presenter')).toBe(false);
    expect(nameWords('Zoë Café-Owner')).toBe('zoe cafe owner');
  });

  it("is never painted: the asset QA fails a generated look-alike (History & Economics' QA is asked as before)", () => {
    const qa = qaSystemPrompt(illustrated);
    expect(qa).toContain('- resemblesPresenter: true when the picture shows the channel\'s presenter, "The Say What? presenter" (a retro television set for a head');
    expect(qa).toContain('the presenter is never generated, so true fails the picture.');
    expect(qaSystemPrompt(he)).not.toContain('resemblesPresenter');
    // With the presenter check (and, its anchors being style only, the right-place check of a set).
    const asked = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, issues: [] };
    expect(CastQaVisionWithPresenter.safeParse({ ...asked, resemblesPresenter: false }).success).toBe(true);
    const figure = { matchesProportions: null, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [] };
    expect(qaVisionSchema(illustrated).safeParse({ ...asked, ...figure, resemblesPresenter: false, rightPlace: null }).success).toBe(true);
    expect(qaVisionSchema(illustrated).safeParse({ ...asked, ...figure, rightPlace: null }).success).toBe(false);
    expect(qaVisionSchema(illustrated).safeParse({ ...asked, ...figure, resemblesPresenter: false }).success).toBe(false);
    expect(qaVisionSchema(he)).toBe(CastQaVision);
    const fine = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: null, issues: [] };
    for (const kind of ['character', 'pose', 'prop', 'set'] as const) {
      expect(visionPassed({ ...fine, resemblesPresenter: false }, kind)).toBe(true);
      expect(visionPassed({ ...fine, resemblesPresenter: true }, kind)).toBe(false);
      expect(visionReasons({ ...fine, resemblesPresenter: true }, kind)).toEqual(["looks like the channel's presenter (drawn only from its own master, never generated)"]);
    }
    expect(visionPassed(fine, 'character')).toBe(true);
  });
});

describe('an illustrated stage acts calmly', () => {
  it("never teaches the choreographer the cut-out cartoon's devices; History & Economics keeps them", () => {
    const c = choreographySystemPrompt(illustrated);
    expect(c).not.toMatch(/little hops|a hop,|comic pops|sunburst|size joke|the viewer's stand-in/);
    expect(c).toContain('The stage acts calmly, never like a cartoon: leave hops empty and add no slapstick');
    expect(c).toContain('never a bare plain colour, never a pattern');
    expect(c).toContain('camera beats (slow pushes in, pans, cuts back out)');
    expect(c).toContain('unless sizeGag is true (a child);');
    expect(c).toContain('a pose change, a prop move, a pop or a camera beat.');
    expect(c).toContain('A FICTION subject (a composite) is a FICTION character.');
    // History & Economics keeps them (word for word: the golden tests).
    const h = choreographySystemPrompt(he);
    for (const x of ['little hops', 'comic pops', 'a sunburst pattern only for a title beat', 'a child or a deliberate size joke', 'a pose change, a hop, a prop move', "A FICTION subject (a composite, the viewer's stand-in)"]) expect(h).toContain(x);
  });
});

describe('period costume', () => {
  it("is asked for in words of no one period, except in the cut-out cartoon's own examples", () => {
    const direction = artDirectionSystemPrompt(illustrated, { character: true, set: true });
    expect(direction).toContain('Every character gets a PERIOD COSTUME head to toe with colours (what their period, place and station wore: headwear, top, trousers or skirt, shoes)');
    expect(direction).not.toMatch(/breeches|collar/);
    expect(artDirectionSystemPrompt(he, { character: true, set: true })).toContain('Every character gets a PERIOD COSTUME head to toe with colours (hat, collar, coat, breeches or skirt, shoes; correct for the period and their station)');
  });
});
