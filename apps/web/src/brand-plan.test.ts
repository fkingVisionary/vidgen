import type { BrandFileView, BrandFontFileView, BrandFontView, BrandGroupView, ChannelBrandView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { approvalLine, aspectOf, cropPlacement, fontFace, fontSamples, formatDay, hasBrand, isWide, logoTiles, sampleText, setLine, weightName } from './brand-plan.ts';

const file = (role: string, over: Partial<BrandFileView> = {}): BrandFileView => ({
  assetId: `id-${role}`,
  role,
  label: role,
  kind: 'VECTOR',
  mimeType: 'image/svg+xml',
  url: `/api/media/id-${role}`,
  previewUrl: `/api/media/id-${role}`,
  outlineOf: null,
  size: { width: 1024, height: 1024, unit: 'viewBox' },
  viewBox: '0 0 1024 1024',
  sizeBytes: 100,
  version: 1,
  approval: { status: 'approved', by: 'owner', decision: 'SW-013', date: '2026-12-03' },
  ...over,
});
const font = (role: string, style: 'normal' | 'italic', weightRange: string | null): BrandFontFileView => ({ ...file(role, { kind: 'FONT', mimeType: 'font/ttf', previewUrl: null, size: null, viewBox: null }), style, weightRange });
const view = (over: Partial<ChannelBrandView> = {}): ChannelBrandView => ({ channel: { id: 'c1', slug: 'say-what', name: 'Say What?' }, guideVersion: 1, set: null, tagline: null, palette: [], fonts: [], groups: [], ...over });

describe('the approval line of a group', () => {
  it('says who approved it and when, in plain words', () => {
    expect(formatDay('2026-12-03', 'en-GB')).toBe('3 December 2026');
    expect(formatDay('not a day')).toBe('not a day');
    expect(approvalLine({ approved: 6, awaitingOwner: 0, dates: ['2026-12-03'], decisions: ['SW-013'] }, 'en-GB')).toBe('Approved by the owner on 3 December 2026');
    expect(approvalLine({ approved: 6, awaitingOwner: 0, dates: ['2026-12-03', '2027-01-15'], decisions: ['SW-013', 'SW-020'] }, 'en-GB')).toBe('Approved by the owner, last on 15 January 2027');
    expect(approvalLine({ approved: 2, awaitingOwner: 0, dates: [], decisions: [] })).toBe('Approved by the owner');
  });

  it('never says approved while a file waits', () => {
    expect(approvalLine({ approved: 4, awaitingOwner: 2, dates: ['2026-12-03'], decisions: ['SW-013'] })).toBe("2 of 6 waiting for the owner's approval");
    expect(approvalLine({ approved: 0, awaitingOwner: 3, dates: [], decisions: [] })).toBe("Waiting for the owner's approval");
    expect(approvalLine({ approved: 0, awaitingOwner: 0, dates: [], decisions: [] })).toBeNull();
  });
});

describe('the board', () => {
  it('sums the set up in one line, and knows a channel with nothing to draw', () => {
    expect(setLine(view({ set: { name: 'say-what', version: 1, files: 45, approved: 45, awaitingOwner: 0 } }))).toBe('45 files, all approved.');
    expect(setLine(view({ set: { name: 'say-what', version: 1, files: 1, approved: 0, awaitingOwner: 1 } }))).toBe("1 file, 1 waiting for the owner's approval.");
    expect(setLine(view())).toBeNull();
    expect(hasBrand(view())).toBe(false);
    expect(hasBrand(view({ tagline: 'That Actually Happened.' }))).toBe(true);
    expect(hasBrand(view({ palette: [{ token: 'white', name: 'White', hex: '#FFFFFF' }] }))).toBe(true);
    expect(sampleText(view({ tagline: 'That Actually Happened.' }))).toBe('That Actually Happened.');
    expect(sampleText(view())).toBe('Say What?');
  });

  it('gives each logo one tile (an outlined copy is what its logo is drawn from), wide ones across the page', () => {
    const stacked = file('logo.stacked', { previewUrl: '/api/media/id-logo.outlined.stacked', size: { width: 1595, height: 668, unit: 'viewBox' } });
    const icon = file('logo.icon_app');
    const outlined = file('logo.outlined.stacked', { outlineOf: 'logo.stacked', size: { width: 1595, height: 668, unit: 'viewBox' } });
    const group: BrandGroupView = { key: 'logos', label: 'Logo', files: [stacked, icon, outlined], sets: [], approval: { approved: 3, awaitingOwner: 0, dates: ['2026-12-03'], decisions: ['SW-013'] } };
    expect(logoTiles(group).map((f) => f.role)).toEqual(['logo.stacked', 'logo.icon_app']);
    // A set with outlined copies only still shows them.
    expect(logoTiles({ ...group, files: [outlined] }).map((f) => f.role)).toEqual(['logo.outlined.stacked']);
    expect([isWide(stacked), isWide(icon), isWide(file('logo.x', { size: null }))]).toEqual([true, false, false]);
    expect([aspectOf(stacked), aspectOf(file('logo.x', { size: null }))]).toEqual(['1595 / 668', '1 / 1']);
  });

  it("cuts the mascot's master to its screen: the whole picture placed so that only that part shows", () => {
    // The screen (282,317 498×393) of a 1000×1400 master: the picture is about twice the box's width, moved up and left.
    expect(cropPlacement('0 0 1000 1400', { x: 282, y: 317, width: 498, height: 393 })).toEqual({ aspectRatio: '498 / 393', width: '200.8%', left: '-56.63%', top: '-80.66%' });
    // A viewBox that does not start at zero.
    expect(cropPlacement('-100 -50 400 200', { x: 0, y: 0, width: 100, height: 100 })).toEqual({ aspectRatio: '100 / 100', width: '400%', left: '-100%', top: '-50%' });
    expect(cropPlacement(null, { x: 0, y: 0, width: 10, height: 10 })).toBeNull();
    expect(cropPlacement('0 0 0 10', { x: 0, y: 0, width: 10, height: 10 })).toBeNull();
    expect(cropPlacement('0 0 10 10', { x: 0, y: 0, width: 0, height: 10 })).toBeNull();
  });
});

describe('the font samples', () => {
  const bebas = font('font.bebas-neue-400', 'normal', '400');
  const montserrat = font('font.montserrat-100-900', 'normal', '100 900');
  const italic = font('font.montserrat-italic-100-900', 'italic', '100 900');

  it('loads a registered file as a font face of its own name, from its media URL', () => {
    expect(fontFace(montserrat)).toEqual({ family: 'brand-id-font.montserrat-100-900', source: 'url("/api/media/id-font.montserrat-100-900")', descriptors: { style: 'normal', weight: '100 900', display: 'swap' } });
    expect(fontFace(italic).descriptors).toEqual({ style: 'italic', weight: '100 900', display: 'swap' });
    expect(fontFace(font('font.odd', 'normal', null)).descriptors).toEqual({ style: 'normal', display: 'swap' });
  });

  it('draws one line for each use and weight with the file that holds it, then one for each italic file', () => {
    const family: BrandFontView = {
      family: 'Montserrat',
      weights: [400, 500, 800],
      uses: [{ key: 'headlines', label: 'Headlines', weights: [800] }, { key: 'support', label: 'Support', weights: [400, 500] }],
      licence: 'SIL Open Font License 1.1',
      files: [montserrat, italic],
    };
    expect(fontSamples(family).map((s) => [s.key, s.caption, s.file.role, s.weight])).toEqual([
      ['headlines-800', 'Headlines, extra bold', 'font.montserrat-100-900', 800],
      ['support-400', 'Support, regular', 'font.montserrat-100-900', 400],
      ['support-500', 'Support, medium', 'font.montserrat-100-900', 500],
      ['id-font.montserrat-italic-100-900', 'Italic', 'font.montserrat-italic-100-900', 400],
    ]);
    expect(fontSamples({ family: 'Bebas Neue', weights: [400], uses: [{ key: 'titles', label: 'Titles', weights: [400] }], licence: null, files: [bebas] }).map((s) => [s.caption, s.weight])).toEqual([['Titles, regular', 400]]);
  });

  it('draws no line in a file that does not hold the weight, and one line per file for a family with no stated use', () => {
    // The channel names weight 700; the only file is the 400.
    expect(fontSamples({ family: 'Bebas Neue', weights: [700], uses: [{ key: 'titles', label: 'Titles', weights: [700] }], licence: null, files: [bebas] }).map((s) => [s.caption, s.weight])).toEqual([['Regular', 400]]);
    expect(fontSamples({ family: 'Inter', weights: [], uses: [], licence: null, files: [font('font.inter-600', 'normal', '600'), font('font.odd', 'normal', null)] }).map((s) => [s.caption, s.weight])).toEqual([['Semi bold', 600], ['Regular', 400]]);
    expect(fontSamples({ family: 'Inter', weights: [400], uses: [{ key: 'body', label: 'Body', weights: [400] }], licence: null, files: [] })).toEqual([]);
    expect([weightName(800), weightName(450)]).toEqual(['Extra bold', '450']);
  });
});
