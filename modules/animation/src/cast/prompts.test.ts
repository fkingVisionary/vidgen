import { CARTOON_STYLE_PACK, CAST_POSE_KEYS, CastCharacterSpec } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { CastPromptError, castSeed, characterPrompt, nameWordsIn, poseDescription, posePrompt, propPrompt, setPrompt } from './prompts.ts';

const style = CARTOON_STYLE_PACK;

describe('cast prompts', () => {
  it('paints a fictional character from the style pack and its description, never its name', () => {
    const p = characterPrompt(style, { name: 'Pieter Graanhout', description: 'a plump Dutch tulip trader in a brown coat and tall black hat', basis: 'FICTION' });
    expect(p.prompt.startsWith(style.promptFragment)).toBe(true);
    expect(p.prompt).toContain('a plump Dutch tulip trader');
    expect(p.prompt).toContain('full body');
    expect(p.prompt).toContain('plain white background');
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
    expect(CastCharacterSpec.safeParse({ key: 'rembrandt', name: real.name, description: real.description, role: 'painter', basis: 'REAL_LABELLED' }).success).toBe(false);
    expect(nameWordsIn('Rembrandt van Rijn', 'a painter like rembrandt')).toEqual(['rembrandt']);
  });

  it('poses use the reference image wording and the core descriptions', () => {
    for (const key of CAST_POSE_KEYS) expect(poseDescription(key).length).toBeGreaterThan(10);
    expect(poseDescription('juggle-bulbs')).toBe('juggle bulbs');
    expect(poseDescription('point', 'pointing up at a price board')).toBe('pointing up at a price board');
    const p = posePrompt(style, { basis: 'FICTION' }, poseDescription('shocked'));
    expect(p.prompt).toContain('same character as the reference image, same face, same clothes');
    expect(p.prompt).toContain('shocked');
    expect(p.prompt).toContain('plain white background');
  });

  it('props and sets', () => {
    expect(propPrompt(style, 'a single striped tulip bulb').prompt).toContain('plain white background');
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
});
