import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import { mayMend, mendAnswer } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { choreographySchema } from '../sfx/prompt.ts';
import { DirectReviewOutput } from './direct-review.ts';
import { lookJudgeSchema } from './look.ts';
import { CHOREOGRAPHY_MENDING } from './schemas.ts';
import { popFreeSchema } from './staging.ts';

/**
 * KI-998: what is mended in the render's paid answers, and what is asked for again instead: a scene, a person, an
 * object or the end of its path is never cut away.
 */
const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const times = <T>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));

describe('a slip in the choreographer\'s answer', () => {
  const schema = mayMend(popFreeSchema(sayWhat) ?? choreographySchema(sayWhat), CHOREOGRAPHY_MENDING);
  const actor = { id: 'a', character: 'the-judge', subjectKey: null, x: 0.3, height: 0.6, flip: false, enter: { at: 'w1', from: 'left' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false };
  const key = { at: 'w1', x: 0.5, y: 0.7, rotation: 0 };
  const prop = { id: 'car', prop: 'police-car', height: 0.5, keys: [key], arc: 0, landing: 'none', placement: 'rests' };
  const camera = { at: 'w1', zoom: 1, x: 0, y: 0, ease: 'smooth' };
  const scene = { shotKey: 'SH001', set: 'street', colour: null, actors: [actor], props: [prop], shapes: [], camera: [camera] };
  const newCast = { characters: [], poses: [], props: [], sets: [] };
  const good = { scenes: [scene, { ...scene, shotKey: 'SH002' }], newCast };
  const mend = (o: object, over: object = {}) => mendAnswer(schema as never, { ...good, scenes: [{ ...scene, ...o }, good.scenes[1]], ...over }) as { parsed: { success: boolean; data?: typeof good }; notes: string[] };

  it('takes an answer without one as it is', () => {
    expect(mend({})).toEqual({ parsed: { success: true, data: good }, notes: [] });
  });

  it.each<[name: string, slip: object, mended: object]>([
    ['a fast camera', { camera: times(41, () => camera) }, { camera: times(40, () => camera) }],
    ['poses too many', { actors: [{ ...actor, poses: times(13, (i) => ({ at: `w${i + 1}`, pose: 'talk' })) }] }, { actors: [{ ...actor, poses: times(12, (i) => ({ at: `w${i + 1}`, pose: 'talk' })) }] }],
    ['a number written as text', { actors: [{ ...actor, x: '0.42' }] }, { actors: [{ ...actor, x: 0.42 }] }],
    ['a key nobody asked for', { mood: 'tense' }, {}],
    ['a side in capitals', { actors: [{ ...actor, enter: { at: 'w1', from: 'LEFT' } }] }, {}],
    ['no subject, written as an empty text', { actors: [{ ...actor, subjectKey: '' }] }, {}],
  ])('is mended: %s', (_name, slip, mended) => {
    const { parsed, notes } = mend(slip);
    expect(parsed.data).toEqual({ ...good, scenes: [{ ...scene, ...mended }, good.scenes[1]] });
    expect(notes).toHaveLength(1);
  });

  it.each<[name: string, slip: object, over?: object]>([
    ['a thirteenth person in a scene', { actors: times(13, () => actor) }],
    ['the end of an object\'s path', { props: [{ ...prop, keys: times(9, () => key) }] }],
    ['a place that is missing', { actors: [{ ...actor, x: undefined }] }],
    ['a scene too many', {}, { scenes: times(61, () => scene) }],
    ['a new person too many', {}, { newCast: { ...newCast, characters: times(13, (i) => ({ key: `p${i}`, name: 'P', description: 'd', role: 'r', basis: 'GENERIC', genericFigure: null, subjectKey: null, costume: 'c', features: 'f' })) } }],
  ])('is asked for again: %s', (_name, slip, over) => {
    expect(mend(slip, over).parsed.success).toBe(false);
  });
});

describe('a remark too many', () => {
  const scored = { id: 'SH001', styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, issues: [] as string[] };
  const words = (n: number) => times(n, (i) => `remark ${i + 1}`);

  it('is cut from the look judge\'s answer; a scene too many, or a mark over the scale, is not', () => {
    for (const guide of [sayWhat, history]) {
      const schema = lookJudgeSchema(guide);
      expect(mendAnswer(schema, { scenes: [{ ...scored, issues: words(7) }] }).parsed.data!.scenes).toEqual([{ ...scored, issues: words(6) }]);
      expect(mendAnswer(schema, { scenes: times(5, () => scored) }).parsed.success).toBe(false);
      expect(mendAnswer(schema, { scenes: [{ ...scored, physics: 11 }] }).parsed.success).toBe(false);
    }
    const castDefects = times(7, (i) => ({ item: `prop p${i}`, defect: 'two handles' }));
    expect(mendAnswer(lookJudgeSchema(sayWhat), { scenes: [{ ...scored, castDefects }] }).parsed.data!.scenes[0]!.castDefects).toEqual(castDefects.slice(0, 6));
  });

  it('is cut from the director\'s notes; a score off the scale is not', () => {
    const read = (o: object) => mendAnswer(DirectReviewOutput, { scenes: [{ shotKey: 'SH001', score: 4, issues: words(3) }, { shotKey: 'SH002', score: 6, issues: [], ...o }] });
    expect(read({ issues: words(4) }).parsed.data!.scenes[1]!.issues).toEqual(words(3));
    expect(read({ score: 0 }).parsed.success).toBe(false);
  });
});
