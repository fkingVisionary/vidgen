import { mendAnswer } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { BeatsOutput, RepairOutput, ShotsOutput, type ShotOutput } from './schemas.ts';
import { fakeBeats, fakeShot } from './testing.ts';

/**
 * KI-998: one slip in a planning answer of a hundred shots cost the whole of it, some US$0.50. What is mended in one,
 * and what is asked for again (askStep) instead, because mending it would take something out of the film or make
 * something up.
 */
describe('a slip in a planning answer', () => {
  const RANGE = { from: '⟨start⟩', to: '⟨end⟩' };
  const five = ['a', 'b', 'c', 'd', 'e'];
  const good = [fakeShot('VB01', RANGE, { notes: five }), fakeShot('VB02', RANGE)];
  const person = { subjectKey: 'CS01', role: 'PRIMARY', action: '', interactions: [], likeness: 'NONE', speaks: null };
  const [beat] = fakeBeats('⟨start⟩ 1.1:end').beats;
  const shots = (o: object, schema: typeof ShotsOutput | typeof RepairOutput = ShotsOutput) => {
    const list = [good[0]!, { ...good[1]!, ...o }];
    return mendAnswer<unknown>(schema, schema === ShotsOutput ? { shots: list, beats: [] } : { beats: [{ beatKey: 'VB01', shots: list }] });
  };
  const beats = (o: object, over: object = {}) => mendAnswer(BeatsOutput, { beats: [{ ...beat!, ...o }], subjects: [], ...over });

  it('takes an answer without one as it is', () => {
    expect(shots({})).toEqual({ parsed: { success: true, data: { shots: good, beats: [] } }, notes: [] });
  });

  it.each<[name: string, slip: object, mended: object]>([
    ['six notes where five are allowed', { notes: [...five, 'f'] }, { notes: five }],
    ['a fifth overlay', { overlays: Array(5).fill({ kind: 'CAPTION', text: 'x', reason: '', claimKeys: [] }) }, { overlays: Array(4).fill({ kind: 'CAPTION', text: 'x', reason: '', claimKeys: [] }) }],
    ['an empty note', { notes: ['', 'b'] }, { notes: ['b'] }],
    ['an empty silence point', { silenceAt: '' }, { silenceAt: null }],
    ['a key nobody asked for', { startMs: 1200 }, {}],
    ['CLOSEUP', { shotType: 'CLOSEUP' }, { shotType: 'CLOSE_UP' }],
    ['wide', { shotType: 'wide' }, { shotType: 'WIDE' }],
    ['match-cut', { transitionIn: 'match-cut' }, { transitionIn: 'MATCH_CUT' }],
  ])('is mended in a shot, of a section or of a repair: %s', (_name, slip, mended) => {
    const { parsed, notes } = shots(slip);
    expect(parsed.data).toEqual({ shots: [good[0], { ...good[1], ...mended }], beats: [] });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('shots.1.');
    expect(shots(slip, RepairOutput).parsed.data).toEqual({ beats: [{ beatKey: 'VB01', shots: [good[0], { ...good[1], ...mended }] }] });
  });

  it('is mended in a beat', () => {
    const nine = Array.from({ length: 9 }, (_, i) => `fact ${i}`);
    expect(beats({ informationCommunicated: nine }).parsed.data!.beats[0]!.informationCommunicated).toEqual(nine.slice(0, 8));
  });

  it.each<[name: string, slip: Partial<Record<keyof ShotOutput, unknown>>]>([
    ['a word that is on no list', { shotType: 'GROUP' }],
    ['a word near two of the list', { movement: { motion: 'ZOOM_IN', intensity: 'LOW', note: '' } }],
    ['a field left out', { dataSpec: undefined }],
    ['a key written wrong: the right one is missing', { mood: undefined, moood: 'Quiet' } as never],
    ['a thirteenth person', { subjects: Array(13).fill(person) }],
  ])('is not made up for: %s', (_name, slip) => {
    expect(shots({ subjects: [person] }).parsed.success).toBe(true);
    expect(shots(slip).parsed.success).toBe(false);
  });

  it('never costs a picture: a shot or a beat too many is refused', () => {
    const many = (n: number) => Array.from({ length: n }, () => good[1]!);
    expect(mendAnswer(RepairOutput, { beats: [{ beatKey: 'VB01', shots: many(12) }] }).parsed.success).toBe(true);
    expect(mendAnswer(RepairOutput, { beats: [{ beatKey: 'VB01', shots: many(13) }] }).parsed.success).toBe(false);
    expect(mendAnswer(ShotsOutput, { shots: many(481), beats: [] }).parsed.success).toBe(false);
    expect(beats({}, { beats: Array(201).fill(beat) }).parsed.success).toBe(false);
  });
});
