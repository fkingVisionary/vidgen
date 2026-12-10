import { mockPainting } from '@docengine/providers';
import { keyoutWhite } from '@docengine/providers/keyout';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { PAPER_LIMITS, keyoutChecks, paperChecks, visionPassed, visionReasons } from './qa.ts';

/** A 640x360 picture of a flat colour with SVG drawn over it. */
const picture = async (background: string, svg = ''): Promise<Uint8Array> =>
  new Uint8Array(await sharp({ create: { width: 640, height: 360, channels: 3, background } }).composite(svg ? [{ input: Buffer.from(`<svg width="640" height="360">${svg}</svg>`), left: 0, top: 0 }] : []).png().toBuffer());

describe('asset QA: a set drawn to every edge, never on blank paper (CUT-4)', () => {
  it('fails a cutaway standing on white paper, and tells the retry to draw to every edge', async () => {
    // Story 1's depot: the building in the middle, white paper on every side (a quarter of the picture or more).
    const r = await paperChecks(await picture('#ffffff', '<rect x="120" y="60" width="400" height="240" fill="#7a8f6a"/><rect x="200" y="120" width="80" height="60" fill="#c9b27a"/>'));
    expect(r.ok).toBe(false);
    expect(r.border).toBe(1);
    expect(r.area).toBeGreaterThan(PAPER_LIMITS.minArea);
    expect(r.problems).toEqual([expect.stringMatching(/^blank paper round the place \(\d+% of the picture, 100% of its edge\): draw the place to every edge of the picture, with no white margin, border or paper around it$/)]);
  });

  it('passes a place drawn to every edge, one under a white sky, a white window inside, and a place asked for as white', async () => {
    expect((await paperChecks(await picture('#8a6f4f', '<rect x="0" y="0" width="640" height="120" fill="#9fc4e0"/>'))).problems).toEqual([]);
    // A white sky over the top third meets the top edge and a little of each side: most of the edge is the place.
    const sky = await paperChecks(await picture('#6d8a5a', '<rect x="0" y="0" width="640" height="110" fill="#ffffff"/>'));
    expect(sky.ok).toBe(true);
    expect(sky.border).toBeLessThan(PAPER_LIMITS.minBorder);
    // White inside the place (a window, a sheet on a desk) is never reached from the edge.
    expect((await paperChecks(await picture('#5a4a3a', '<rect x="160" y="80" width="320" height="200" fill="#ffffff"/>'))).area).toBe(0);
    // A snowfield or a white backdrop is the place itself.
    const paper = await picture('#ffffff', '<rect x="250" y="120" width="140" height="120" fill="#444"/>');
    expect((await paperChecks(paper, 'a snowy field at the edge of the forest')).ok).toBe(true);
    expect((await paperChecks(paper, 'a photo studio with a plain white backdrop')).ok).toBe(true);
    expect((await paperChecks(paper, 'the depot cutaway: the counting centre over the vault')).ok).toBe(false);
  });

  it('a pale colour is not paper', async () => {
    // A cream wall reaching every edge: each channel near white, but tinted (255, 251, 236). Grey-white is paper.
    expect((await paperChecks(await picture('#fffbec', '<rect x="200" y="100" width="240" height="160" fill="#8a6f4f"/>'))).ok).toBe(true);
    expect((await paperChecks(await picture('#f2f2f0', '<rect x="200" y="100" width="240" height="160" fill="#8a6f4f"/>'))).ok).toBe(false);
  });
});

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
