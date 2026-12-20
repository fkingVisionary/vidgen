import { CARTOON_STYLE_PACK, CAST_POSE_KEYS, CastCharacterSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { CastPromptError, castSeed, objectStyle, characterPrompt, nameWordsIn, poseDescription, posePrompt, propPrompt, SEEN_FROM_WITHIN, seenFromWithin, setPrompt, tintOf, withoutLighting } from './prompts.ts';

const style = CARTOON_STYLE_PACK;

describe('cast prompts', () => {
  it('paints a fictional character from the style pack and its description, never its name', () => {
    const p = characterPrompt(style, { name: 'Pieter Graanhout', description: 'a plump Dutch tulip trader in a brown coat and tall black hat', basis: 'FICTION' });
    expect(p.prompt.startsWith(style.promptFragment)).toBe(true);
    expect(p.prompt).toContain('a plump Dutch tulip trader');
    expect(p.prompt).toContain('Full body');
    expect(p.prompt).toContain('flat even lighting, plain pure white background');
    expect(p.prompt).not.toMatch(/Pieter|Graanhout/);
    for (const banned of style.bannedLooks) expect(p.negativePrompt).toContain(banned);
    expect(p.negativePrompt).toContain('text');
  });

  it('draws a real person only as a generic figure, never from their description or name', () => {
    const real = { name: 'Rembrandt van Rijn', description: 'Rembrandt, the painter, with his famous beret and moustache', basis: 'REAL_LABELLED' as const, genericFigure: 'a 17th-century Dutch painter in a dark smock holding a brush' };
    const p = characterPrompt(style, real);
    expect(p.prompt).toContain('a generic cartoon figure: a 17th-century Dutch painter');
    expect(p.prompt).toContain('not a likeness of any real person');
    expect(p.prompt).not.toMatch(/Rembrandt|beret|moustache/i);
    expect(p.negativePrompt).toContain('likeness of a real person');
    expect(() => characterPrompt(style, { ...real, genericFigure: 'Rembrandt in a smock' })).toThrow(CastPromptError);
    expect(() => characterPrompt(style, { ...real, genericFigure: undefined })).toThrow(CastPromptError);
    expect(CastCharacterSpec.safeParse({ key: 'rembrandt', name: real.name, description: real.description, role: 'painter', basis: 'REAL_LABELLED', costume: 'a smock', features: 'a beard' }).success).toBe(false);
    expect(nameWordsIn('Rembrandt van Rijn', 'a painter like rembrandt')).toEqual(['rembrandt']);
  });

  it('poses use the reference image wording and the core descriptions', () => {
    for (const key of CAST_POSE_KEYS) expect(poseDescription(key).length).toBeGreaterThan(10);
    expect(poseDescription('juggle-bulbs')).toBe('juggle bulbs');
    expect(poseDescription('point', 'pointing up at a price board')).toBe('pointing up at a price board');
    const p = posePrompt(style, { basis: 'FICTION' }, poseDescription('shocked'));
    expect(p.prompt).toContain('same character as the first reference image, same face, same facial hair and hair, same clothes');
    expect(p.prompt).toContain('shocked');
    expect(p.prompt).toContain('plain pure white background');
  });

  it('with a style anchor: the prototype wording, one person, the costume and features, never the time of day', () => {
    const anchored = { pack: style, anchored: true };
    const p = characterPrompt(anchored, { name: 'Thijs', description: 'a lanky young florist at night', basis: 'FICTION', costume: 'a green doublet, white falling collar, brown breeches, a dark felt hat', features: 'a red nose and a wispy moustache' });
    expect(p.prompt.startsWith(`in exactly the same cartoon drawing style as the reference image: ${style.promptFragment}`)).toBe(true);
    expect(p.prompt).toContain('one single person: a lanky young florist');
    expect(p.prompt).toContain('wearing a green doublet, white falling collar, brown breeches, a felt hat');
    expect(p.prompt).toContain('distinguishing features: a red nose and a wispy moustache');
    expect(p.prompt).not.toMatch(/night|dark/i);
    expect(p.prompt).toContain('flat even lighting, plain pure white background');
    expect(p.negativePrompt).toContain('dark background');
    expect(p.negativePrompt).toContain('extra heads');
    expect(posePrompt(anchored, { basis: 'FICTION', costume: 'a green doublet' }, 'pointing').prompt).toContain('in exactly the same cartoon drawing style as the reference images');
    expect(propPrompt(anchored, 'a clay pipe').prompt).toContain('matching the line and colours of the reference image');
    expect(setPrompt(anchored, 'a still canal at night between brick houses').prompt).not.toMatch(/night/);
  });

  it('light is a tint, never painted', () => {
    expect(withoutLighting('a still canal at night, moonlit')).toBe('a still canal');
    expect(tintOf('moonlit night')).toMatchObject({ opacity: expect.any(Number) });
    expect(tintOf('candlelit back room')).not.toBeNull();
    expect(tintOf('bright noon')).toBeNull();
  });

  it('a character is one person: a group request is refused by the spec', () => {
    const base = { key: 'florists', role: 'traders', basis: 'GENERIC' as const, costume: 'black coats', features: 'pipes' };
    expect(CastCharacterSpec.safeParse({ ...base, name: 'The florists of the tavern colleges', description: 'merchants' }).success).toBe(false);
    expect(CastCharacterSpec.safeParse({ ...base, name: 'A florist', description: 'a crowd of buyers' }).success).toBe(false);
    expect(CastCharacterSpec.safeParse({ ...base, name: 'A florist', description: 'a thin florist holding two bulbs' }).success).toBe(true);
    expect(CastCharacterSpec.safeParse({ key: 'x', name: 'A florist', description: 'a florist', role: 'r', basis: 'GENERIC' }).success).toBe(false);
  });

  it('props and sets', () => {
    expect(propPrompt(style, 'a single striped tulip bulb').prompt).toContain('plain pure white background');
    const set = setPrompt(style, 'a 1630s Dutch tavern interior');
    expect(set.prompt).toContain('no characters, no people, no text');
    expect(set.prompt).not.toContain('white background');
  });

  it('seeds are stable per item and differ between items', () => {
    expect(castSeed('c', 'pose', 'pieter', 'point')).toBe(castSeed('c', 'pose', 'pieter', 'point'));
    expect(castSeed('c', 'pose', 'pieter', 'point')).not.toBe(castSeed('c', 'pose', 'pieter', 'shocked'));
    expect(castSeed('x')).toBeGreaterThanOrEqual(0);
    expect(castSeed('x')).toBeLessThanOrEqual(0x7fffffff);
  });

  it('a pose keeps the face: features go into the prompt with the costume', () => {
    const p = posePrompt(style, { basis: 'FICTION', costume: 'a grey cloak', features: 'a short brown beard' }, 'pointing');
    expect(p.prompt).toContain('same facial hair and hair (a short brown beard)');
    expect(p.prompt).toContain('same clothes (a grey cloak)');
  });

  it('draws a prop as an object, never a character (the window that grew a face and legs)', () => {
    const p = propPrompt({ pack: style, anchored: true }, 'a tall wooden 17th-century window with blue glass panes');
    expect(p.prompt).toContain('a single inanimate object');
    expect(p.prompt).toContain('it is not a character: no face, no eyes, no mouth, no arms, no legs');
    expect(p.prompt).not.toMatch(/giant round heads|stick-thin arms|dot eyes|same cartoon drawing style/);
    for (const w of ['face', 'eyes', 'arms', 'legs', 'anthropomorphic object']) expect(p.negativePrompt).toContain(w);
    expect(objectStyle('simple 2D cartoon, giant round heads, stick-thin arms and legs, dot eyes, flat colours, no shading, wobbly black outline')).toBe('simple 2D cartoon, flat colours, no shading, wobbly black outline');
    expect(objectStyle('giant round heads')).toBe('simple 2D cartoon, flat colours, bold outline');
  });
});

describe('seenFromWithin (CUTAWAY-1): a set is never asked for as a cutaway', () => {
  const within = (place: string) => `${place}; ${SEEN_FROM_WITHIN}`;

  it.each([
    ['a cash depot cut away like a doll house: the counting centre over the vault', 'a cash depot: the counting centre over the vault'],
    ["Cutaway view of the depot's counting centre", "the depot's counting centre"],
    ["the depot's counting room drawn as a cutaway", "the depot's counting room"],
    ['A cross-section of the depot, showing the roof, the counting floor and the vault below', 'the depot, showing the roof, the counting floor and the vault below'],
    ['An isometric diorama of the hangar, a jet inside', 'the hangar, a jet inside'],
    ['The depot cutaway: the roof, the counting room and the basement vault', 'The depot: the roof, the counting room and the basement vault'],
    ['a dollhouse-style cross-sectional view showing three floors of the depot', 'three floors of the depot'],
    ['the depot seen in cross-section, three floors', 'the depot, three floors'],
    ['the depot in a cut-away style, the vault below', 'the depot, the vault below'],
    ['the depot, a cutaway view of the vault', 'the depot, the vault'],
    ["the depot's counting room, drawn as a cutaway", "the depot's counting room"],
  ])('%j: the cutaway words out, drawn from within', (asked, kept) => {
    expect(seenFromWithin(asked)).toBe(within(kept));
  });

  it.each([
    "The chapel of a saint's shrine, a small stone chapel with a vaulted ceiling",
    "a child's bedroom with a doll house in the corner and a bed",
    'a museum hall with a dinosaur diorama behind glass',
    'a hillside where the trees cut away to the sea',
  ])('%j: a place not asked for as a cutaway is left as it is', (place) => {
    expect(seenFromWithin(place)).toBe(place);
  });

  it('a description that was only cutaway words still names a place, and none grows past a set\'s 800 characters', () => {
    expect(seenFromWithin('A cutaway')).toBe(within('the place'));
    const long = seenFromWithin(`${'a long hall with many doors, '.repeat(30)}drawn as a cutaway`);
    expect(long.length).toBeLessThanOrEqual(800);
    expect(long.endsWith(SEEN_FROM_WITHIN)).toBe(true);
  });

  it('is idempotent: a description already drawn from within is not changed again', () => {
    const once = seenFromWithin("the depot's counting room drawn as a cutaway");
    expect(seenFromWithin(once)).toBe(once);
  });
});
