import { mockPainting } from '@docengine/providers';
import { keyoutWhite } from '@docengine/providers/keyout';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { keyoutChecks, visionPassed, visionReasons } from './qa.ts';

/** The deterministic half of the asset QA: what the first production render's sprites would have failed. */
describe('asset QA: key-out checks', () => {
  it('passes a flat figure keyed out of a plain white background', async () => {
    const png = await mockPainting('a figure, plain pure white background', 7, 256, 256);
    const k = await keyoutWhite(png);
    const r = await keyoutChecks(k.png, k.bbox, k.source);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.borderTransparent).toBe(1);
    expect(r.subjectArea).toBeGreaterThan(0.03);
    expect(r.subjectArea).toBeLessThan(0.8);
  });

  it('fails a sprite painted on a dark background (nothing keys out: black figures on black)', async () => {
    const dark = new Uint8Array(await sharp({ create: { width: 200, height: 200, channels: 3, background: '#101018' } }).composite([{ input: Buffer.from('<svg width="200" height="200"><circle cx="100" cy="90" r="40" fill="#222"/></svg>'), left: 0, top: 0 }]).png().toBuffer());
    const k = await keyoutWhite(dark);
    const r = await keyoutChecks(k.png, k.bbox, k.source);
    expect(r.ok).toBe(false);
    expect(r.borderTransparent).toBe(0);
    expect(r.problems.join(' ')).toMatch(/did not key out/);
  });

  it('fails a speck and a dirty key', async () => {
    const speck = new Uint8Array(await sharp({ create: { width: 200, height: 200, channels: 3, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="200" height="200"><rect x="98" y="98" width="6" height="6" fill="#000"/></svg>'), left: 0, top: 0 }]).png().toBuffer());
    const k = await keyoutWhite(speck);
    expect((await keyoutChecks(k.png, k.bbox, k.source)).problems.join(' ')).toMatch(/tiny or blank/);
  });

  it('reads the vision verdict', () => {
    const v = { singleFigure: false, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: false, noText: true, keyoutClean: true, issues: ['three heads on one body'] };
    expect(visionPassed(v)).toBe(false);
    expect(visionReasons(v)).toEqual(['not a single figure', 'three heads on one body']);
    expect(visionPassed({ ...v, singleFigure: true, periodAppropriate: true, issues: [] })).toBe(true);
    // Style, period, small brief details and the cut-out are advisory: they never empty a scene.
    expect(visionPassed({ ...v, singleFigure: true, matchesStyleAnchor: false, periodAppropriate: false, keyoutClean: false, plainWhiteBackground: false })).toBe(true);
    // A set is judged as a background: scenery is expected, people and text fail it.
    const set = { ...v, singleFigure: true, fullBody: false, plainWhiteBackground: false, issues: [] };
    expect(visionPassed(set, 'set')).toBe(true);
    expect(visionPassed({ ...set, singleFigure: false }, 'set')).toBe(false);
    expect(visionReasons({ ...set, singleFigure: false }, 'set')).toEqual(['has people in it']);
    expect(visionPassed({ ...v, singleFigure: true, fullBody: false })).toBe(false);
    // A pose must be the same person as the base drawing.
    const pose = { ...v, singleFigure: true, issues: [] };
    expect(visionPassed({ ...pose, sameCharacter: false }, 'pose')).toBe(false);
    expect(visionReasons({ ...pose, sameCharacter: false }, 'pose')).toEqual(['not the same person as the base drawing']);
    expect(visionPassed({ ...pose, sameCharacter: true }, 'pose')).toBe(true);
    expect(visionPassed({ ...pose, sameCharacter: null }, 'character')).toBe(true);
  });
});
