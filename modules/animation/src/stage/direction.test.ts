import { historyEconomicsGuide, type ShotSpec } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { mockPainting } from '@docengine/providers';
import { ART_DIRECTION_MAX_TOKENS, ART_DIRECTION_MAX_TOKENS_CAP, ArtDirectionOutput, artDirectionMaxTokens, artDirectionPrompt, artDirectionSystemPrompt, checkCastPlan, contactSheet, derivedCastPlan, periodOf } from './direction.ts';
import { DEFAULT_LOOK_THRESHOLD, batches, lookImages, sampleTimes, scoreOf } from './look.ts';
import type { CastIndex, ShotInput } from './types.ts';

const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'p',
    description: 'Florists argue in a tavern back room (test).',
    composition: 'c',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: null, intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A tavern back room' },
    objects: [],
    lighting: 'candlelight',
    mood: 'm',
    transitionIn: 'CUT',
    transitionOut: 'CUT',
    continuity: { subjectKeys: [], notes: [] },
    mustShow: [],
    mustAvoid: [],
    specifics: [],
    overlays: [],
    uncertaintyDevice: 'NONE',
    dataSpec: null,
    depiction: 'RECONSTRUCTED',
    styleOverrides: {},
    notes: [],
    ...o,
  };
}
const detail = { role: 'PRIMARY' as const, action: 'argues', interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null };
const shot = (o: Partial<ShotInput> = {}): ShotInput => ({ key: 'SH001', sectionKey: 'SC01', startMs: 0, endMs: 4000, treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: 'RECONSTRUCTION', spec: spec(), subjects: [], beatFunctions: [], beatTitle: null, sourcedImage: null, ...o });

const THIJS = subject('CS01', { name: 'Thijs', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', era: 'Haarlem, 1637', clothing: 'a green doublet and a felt hat' });
const FLORISTS = subject('CS02', { name: 'The florists of the tavern colleges', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED', era: 'Haarlem, 1637', clothing: null });
const empty: CastIndex = { characters: [], props: [], sets: [] };

const answer = (o: Partial<ArtDirectionOutput> = {}): ArtDirectionOutput => ({
  period: 'Haarlem, 1637',
  characters: [
    { key: 'thijs', name: 'Thijs', subjectKey: 'CS01', alsoPlays: [], basis: 'FICTION', reuse: false, description: 'a lanky young man', costume: 'a green doublet, white falling collar, brown breeches, a felt hat', features: 'a red nose', role: 'a florist', genericFigure: null },
    { key: 'florists', name: 'The florists', subjectKey: 'CS02', alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'merchants', costume: 'black coats, white ruffs, black hats', features: 'clay pipes', role: 'traders', genericFigure: null },
    { key: 'ghost', name: 'Ghost', subjectKey: null, alsoPlays: [], basis: 'FICTION', reuse: true, description: 'a man', costume: 'a coat', features: 'a hat', role: 'x', genericFigure: null },
  ],
  props: [{ key: 'price-sign', name: 'Sign', description: 'a sign with prices written on it', reuse: false, sizeVsPerson: 0.12 }, { key: 'clay-pipe', name: 'Pipe', description: 'a long white clay pipe', reuse: false, sizeVsPerson: 0.12 }],
  sets: [{ key: 'back-room', name: 'Back room', description: 'a tavern back room with a long table', reuse: false, shots: ['SH001', 'SH999'] }],
  unseen: [],
  notes: [],
  ...o,
});

describe('the art director', () => {
  it('reads the continuity specs, the shots and the library, with the anchors', () => {
    const p = artDirectionPrompt({ title: 'Tulip Mania', period: 'Haarlem, 1637', shots: [shot({ subjects: [{ subjectKey: 'CS01', detail }] })], words: [], subjects: [THIJS, FLORISTS], cast: empty });
    expect(p).toContain('CS02 The florists of the tavern colleges (character, real GROUP');
    expect(p).toContain('clothing: a green doublet');
    expect(p).toContain('SH001: Florists argue');
    expect(artDirectionSystemPrompt(guide, { character: true, set: true })).toMatch(/ONE PERSON PER CHARACTER[\s\S]*PERIOD COSTUME[\s\S]*CHARACTER STYLE ANCHOR|CHARACTER STYLE ANCHOR[\s\S]*ONE PERSON PER CHARACTER/);
    expect(periodOf([THIJS, FLORISTS], 'x')).toBe('Haarlem, 1637');
  });

  it('checks the plan: groups split, reuse only of approved items, text refused, every shot a set', () => {
    const plan = checkCastPlan(answer(), { shots: [shot({ subjects: [{ subjectKey: 'CS01', detail }, { subjectKey: 'CS02', detail }] })], subjects: [THIJS, FLORISTS], cast: empty });
    expect(plan.characters.map((c) => c.key)).toEqual(['thijs', 'florists-1', 'florists-2', 'florists-3', 'ghost']);
    expect(plan.characters.find((c) => c.key === 'ghost')!.reuse).toBe(false);
    for (const c of plan.characters) expect(c.costume.length).toBeGreaterThan(3);
    expect(plan.props.map((p) => p.key)).toEqual(['clay-pipe']);
    expect(plan.sets).toEqual([{ key: 'back-room', name: 'Back room', description: 'a tavern back room with a long table', reuse: false, shots: ['SH001'] }]);
    expect(plan.notes.join('\n')).toMatch(/group/);
  });

  it('derives a plan from the continuity specs when there is no call: one person each, a costume always', () => {
    const plan = derivedCastPlan({ shots: [shot({ subjects: [{ subjectKey: 'CS02', detail }] })], subjects: [THIJS, FLORISTS], cast: empty, period: 'Haarlem, 1637' });
    expect(plan.source).toBe('derived');
    expect(plan.characters).toHaveLength(3);
    for (const c of plan.characters) {
      expect(c.costume).toMatch(/Haarlem, 1637|period/);
      expect(c.group).not.toBeNull();
    }
    expect(plan.sets).toHaveLength(1);
  });

  it('composes one labelled contact sheet', async () => {
    const sprite = await mockPainting('a figure, plain pure white background', 1, 128, 128);
    const set = await mockPainting('a set', 1, 192, 108);
    const sheet = await contactSheet([{ kind: 'character', key: 'thijs', bytes: sprite }, { kind: 'set', key: 'back-room', bytes: set }, { kind: 'prop', key: 'clay-pipe', bytes: sprite }]);
    const m = await sharp(sheet).metadata();
    expect([m.width, m.height]).toEqual([2 * 256, 2 * (256 + 34)]);
  });
});

describe('the look judge (pure parts)', () => {
  it('samples two frames per scene, batches scenes, scores by the lowest criterion', () => {
    expect(sampleTimes({ startMs: 3000, endMs: 6000 })).toEqual([4000, 5000]);
    expect(batches([1, 2, 3, 4, 5]).map((b) => b.length)).toEqual([4, 1]);
    const scene = { id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 1, brief: 'b' };
    const s = scoreOf(scene, { id: 'SH001', styleMatch: 8, legibility: 4, composition: 7, onBrief: 9, physics: 8, issues: ['dark on dark'] }, DEFAULT_LOOK_THRESHOLD)!;
    expect(s).toMatchObject({ score: 4, ok: false, restaged: false, issues: ['dark on dark'] });
    // All five marks are kept with the score (KI-900): which mark set it can be said afterwards.
    expect(s).toMatchObject({ styleMatch: 8, legibility: 4, composition: 7, onBrief: 9, physics: 8 });
    // A floating object fails the scene however good the rest is.
    expect(scoreOf(scene, { id: 'SH001', styleMatch: 9, legibility: 9, composition: 9, onBrief: 9, physics: 3, issues: ['a pipe floats beside his face'] }, DEFAULT_LOOK_THRESHOLD)).toMatchObject({ score: 3, ok: false });
    expect(scoreOf(scene, undefined, 6)).toBeNull();
    const f = new Uint8Array([1]);
    expect(lookImages([scene], new Map([['SH001', [f, f]]]), f).map((i) => i.label)).toEqual(['STYLE ANCHOR', 'SH001 frame 1', 'SH001 frame 2']);
  });
});

describe('the art director budget (KI-598)', () => {
  it('keeps a sample at 12,000 output tokens and gives a whole story more, up to the cap', () => {
    expect(artDirectionMaxTokens(12)).toBe(ART_DIRECTION_MAX_TOKENS);
    expect(artDirectionMaxTokens(40)).toBe(ART_DIRECTION_MAX_TOKENS);
    expect(artDirectionMaxTokens(80)).toBe(24_000);
    expect(artDirectionMaxTokens(107)).toBe(ART_DIRECTION_MAX_TOKENS_CAP);
    expect(artDirectionMaxTokens(400)).toBe(ART_DIRECTION_MAX_TOKENS_CAP);
  });
});
