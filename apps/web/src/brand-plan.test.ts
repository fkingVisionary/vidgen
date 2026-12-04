import type { BrandFileView, BrandFontFileView, BrandFontView, BrandGroupApprovalView, BrandGroupView, BrandSetView, ChannelBrandView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  BRAND_OPEN_KEY,
  PICTURE_FAILED,
  WAITING_MARK,
  approvalLine,
  aspectOf,
  cropPlacement,
  failedPicture,
  fileCount,
  filesLabel,
  fontFace,
  fontNote,
  fontSamples,
  formatDay,
  hasBrand,
  hasMore,
  isWide,
  logoNote,
  logoTiles,
  primaryLogo,
  readBrandOpen,
  sampleText,
  setLine,
  sourceLine,
  tilesOf,
  weightName,
  writeBrandOpen,
} from './brand-plan.ts';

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
  waiting: null,
  ...over,
});
const WAITING = { status: 'awaiting-owner', by: null, decision: null, date: null } as const;
/** A newer version of a file that waits for the owner. */
const newer = (f: BrandFileView): BrandFileView['waiting'] => {
  const { waiting: _none, ...version } = f;
  return { ...version, assetId: `${f.assetId}-v2`, url: `${f.url}-v2`, previewUrl: f.previewUrl ? `${f.previewUrl}-v2` : null, version: 2, approval: WAITING };
};
const approvals = (over: Partial<BrandGroupApprovalView> = {}): BrandGroupApprovalView => ({ approved: 0, awaitingOwner: 0, dates: [], decisions: [], notes: [], ...over });
const set = (over: Partial<BrandSetView> = {}): BrandSetView => ({ name: 'say-what', version: 1, files: 45, ...approvals({ approved: 45, dates: ['2026-12-03'], decisions: ['SW-013', 'SW-014'] }), ...over });
const group = (key: BrandGroupView['key'], files: BrandFileView[], over: Partial<BrandGroupView> = {}): BrandGroupView => {
  const all = files.flatMap((f) => (f.waiting ? [f, f.waiting] : [f]));
  const approved = all.filter((f) => f.approval.status === 'approved').length;
  return { key, label: key, files, sets: [], approval: approvals({ approved, awaitingOwner: all.length - approved, dates: approved ? ['2026-12-03'] : [], decisions: approved ? ['SW-013'] : [] }), ...over };
};
const font = (role: string, style: 'normal' | 'italic', weightRange: string | null): BrandFontFileView => ({ ...file(role, { kind: 'FONT', mimeType: 'font/ttf', previewUrl: null, size: null, viewBox: null }), style, weightRange });
const view = (over: Partial<ChannelBrandView> = {}): ChannelBrandView => ({ channel: { id: 'c1', slug: 'say-what', name: 'Say What?' }, guideVersion: 1, set: null, tagline: null, palette: [], fonts: [], groups: [], ...over });

describe('the approval line of a group', () => {
  it('says who approved it and when, in plain words', () => {
    expect(formatDay('2026-12-03', 'en-GB')).toBe('3 December 2026');
    expect(formatDay('not a day')).toBe('not a day');
    expect(approvalLine(approvals({ approved: 6, dates: ['2026-12-03'], decisions: ['SW-013'] }), 'en-GB')).toBe('Approved by the owner on 3 December 2026');
    expect(approvalLine(approvals({ approved: 6, dates: ['2026-12-03', '2027-01-15'], decisions: ['SW-013', 'SW-020'] }), 'en-GB')).toBe('Approved by the owner, last on 15 January 2027');
    expect(approvalLine(approvals({ approved: 2 }))).toBe('Approved by the owner');
  });

  it('never shows an impossible day as a date: the note is shown as it was written', () => {
    // A day that is not one is not rolled over to the next real day ("14 February 2027").
    expect(formatDay('2026-13-45', 'en-GB')).toBe('2026-13-45');
    expect(formatDay('2026-02-30', 'en-GB')).toBe('2026-02-30');
    expect(formatDay('2028-02-29', 'en-GB')).toBe('29 February 2028');
    // The view keeps such a note whole and gives it no date: the line shows the note's own text.
    expect(approvalLine(approvals({ approved: 1, decisions: ['SW-099 (2026-13-45)'], notes: ['SW-099 (2026-13-45)'] }), 'en-GB')).toBe('Approved by the owner (SW-099 (2026-13-45))');
    expect(approvalLine(approvals({ approved: 2, dates: ['2026-12-03'], decisions: ['SW-013', 'by letter'], notes: ['by letter'] }), 'en-GB')).toBe('Approved by the owner on 3 December 2026 (also recorded: by letter)');
  });

  it('never says approved of a file that waits', () => {
    expect(approvalLine(approvals({ approved: 6, awaitingOwner: 1, dates: ['2026-12-03'], decisions: ['SW-013'] }), 'en-GB')).toBe('6 approved by the owner on 3 December 2026, 1 waiting for your approval');
    expect(approvalLine(approvals({ awaitingOwner: 3 }))).toBe('Waiting for your approval');
    expect(approvalLine(approvals())).toBeNull();
    expect(WAITING_MARK).toBe('Waiting for your approval');
  });
});

describe('the board', () => {
  it('sums the files up in one sentence that speaks of the files only, and counts the ones that wait', () => {
    expect(setLine(view({ set: set() }), 'en-GB')).toBe('45 files, all approved by the owner on 3 December 2026.');
    expect(setLine(view({ set: set({ files: 47, awaitingOwner: 2 }) }), 'en-GB')).toBe('47 files: 45 approved by the owner on 3 December 2026, 2 waiting for your approval.');
    expect(setLine(view({ set: set({ files: 1, approved: 0, awaitingOwner: 1, dates: [], decisions: [] }) }))).toBe('1 file, waiting for your approval.');
    expect(setLine(view({ set: set({ files: 3, approved: 0, awaitingOwner: 3, dates: [], decisions: [] }) }))).toBe('3 files, all waiting for your approval.');
    expect(setLine(view({ set: set({ files: 1, approved: 1 }) }), 'en-GB')).toBe('1 file, approved by the owner on 3 December 2026.');
    expect(setLine(view())).toBeNull();
    // Nothing in it calls the tagline, the colours or the fonts approved: they say which style guide they come from.
    for (const s of [set(), set({ files: 47, awaitingOwner: 2 })]) expect(setLine(view({ set: s, tagline: 'That Actually Happened.' }))).not.toMatch(/look|tagline|colour|font|changed/i);
    expect(sourceLine(view({ guideVersion: 2 }))).toBe('From style guide v2');
    expect(sourceLine(view({ guideVersion: null }))).toBeNull();
  });

  it('knows a channel with nothing to draw, and whether there is more to unfold', () => {
    expect(hasBrand(view())).toBe(false);
    expect(hasBrand(view({ tagline: 'That Actually Happened.' }))).toBe(true);
    expect(hasBrand(view({ palette: [{ token: 'white', name: 'White', hex: '#FFFFFF' }] }))).toBe(true);
    expect(hasMore(view({ tagline: 'That Actually Happened.' }))).toBe(false);
    expect(hasMore(view({ palette: [{ token: 'white', name: 'White', hex: '#FFFFFF' }] }))).toBe(true);
    expect(hasMore(view({ groups: [group('mascot', [file('mascot.master')])] }))).toBe(true);
    expect(sampleText(view({ tagline: 'That Actually Happened.' }))).toBe('That Actually Happened.');
    expect(sampleText(view())).toBe('Say What?');
  });

  it('gives the approved version of a role its tile, and a newer one that waits a marked tile beside it', () => {
    const neutral = file('mascot.head.neutral', { label: 'Neutral' });
    const shocked = file('mascot.head.shocked', { label: 'Shocked' });
    const withNew = { ...shocked, waiting: newer(shocked) };
    // A role with no approved version at all: its waiting file is the role's tile, marked.
    const unapproved = file('mascot.head.sleepy', { label: 'Sleepy', approval: WAITING });
    expect(tilesOf([neutral, withNew, unapproved]).map((t) => [t.key, t.file.url, t.caption, t.waiting])).toEqual([
      ['id-mascot.head.neutral', '/api/media/id-mascot.head.neutral', 'Neutral', false],
      ['id-mascot.head.shocked', '/api/media/id-mascot.head.shocked', 'Shocked', false],
      ['id-mascot.head.shocked-v2', '/api/media/id-mascot.head.shocked-v2', 'Shocked, new version', true],
      ['id-mascot.head.sleepy', '/api/media/id-mascot.head.sleepy', 'Sleepy', true],
    ]);
    // The count of a group is of its files, the waiting ones too: as many as its tiles.
    const expressions = group('expressions', [neutral, withNew, unapproved]);
    expect([fileCount(expressions), filesLabel(expressions), tilesOf(expressions.files).length]).toEqual([4, '4 files', 4]);
    expect(filesLabel(group('mascot', [file('mascot.master')]))).toBe('1 file');
  });

  it('says one plain line in place of a picture that did not load, readable on the light and on the dark tile', () => {
    expect(PICTURE_FAILED).toBe('This picture could not be loaded');
    expect(failedPicture(false)).toEqual({ text: 'This picture could not be loaded', className: 'text-stone-700' });
    // On the dark logo tile the words are light.
    expect(failedPicture(true)).toEqual({ text: 'This picture could not be loaded', className: 'text-stone-200' });
  });

  it('remembers that the viewer left the whole brand open, and works when the browser keeps nothing', () => {
    const kept = new Map<string, string>();
    const storage = () => ({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    // Folded until the viewer opens it.
    expect(readBrandOpen(storage)).toBe(false);
    writeBrandOpen(storage, true);
    expect([kept.get(BRAND_OPEN_KEY), readBrandOpen(storage)]).toEqual(['1', true]);
    writeBrandOpen(storage, false);
    expect([kept.get(BRAND_OPEN_KEY), readBrandOpen(storage)]).toEqual(['0', false]);
    // Storage that cannot be reached at all (the access itself throws), or that refuses a read or a write.
    const none = (): Storage => {
      throw new Error('storage is off');
    };
    expect(readBrandOpen(none)).toBe(false);
    expect(() => writeBrandOpen(none, true)).not.toThrow();
    const refusing = () => ({
      getItem: (): string | null => {
        throw new Error('denied');
      },
      setItem: (): void => {
        throw new Error('quota');
      },
    });
    expect(readBrandOpen(refusing)).toBe(false);
    expect(() => writeBrandOpen(refusing, true)).not.toThrow();
  });

  it('gives each logo one tile (an outlined copy is what its logo is drawn from), wide ones across the page', () => {
    const stacked = file('logo.stacked', { previewUrl: '/api/media/id-logo.outlined.stacked', size: { width: 1595, height: 668, unit: 'viewBox' } });
    const icon = file('logo.icon_app');
    const outlined = file('logo.outlined.stacked', { outlineOf: 'logo.stacked', size: { width: 1595, height: 668, unit: 'viewBox' } });
    const logos = group('logos', [stacked, icon, outlined]);
    expect(logoTiles(logos).map((f) => f.role)).toEqual(['logo.stacked', 'logo.icon_app']);
    expect(primaryLogo(view({ groups: [group('mascot', [file('mascot.master')]), logos] }))?.role).toBe('logo.stacked');
    expect(primaryLogo(view())).toBeNull();
    // The numbers add up: the tiles are fewer than the files, and the note says why.
    expect([filesLabel(logos), logoNote(logos)]).toEqual(['3 files', '2 logos in 3 files: 1 is a copy with the letters drawn as shapes.']);
    const withNew = group('logos', [{ ...stacked, waiting: newer(stacked) }, icon, outlined, file('logo.outlined.horizontal', { outlineOf: 'logo.horizontal' }), file('logo.horizontal')]);
    expect(logoNote(withNew)).toBe('3 logos in 6 files: 2 are copies with the letters drawn as shapes, 1 is a new version waiting for your approval.');
    expect(logoNote(group('logos', [icon]))).toBeNull();
    // A set with outlined copies only still shows them.
    expect(logoTiles(group('logos', [outlined])).map((f) => f.role)).toEqual(['logo.outlined.stacked']);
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

  it('says how many fonts the font files make, when they differ', () => {
    const family = (name: string, files: BrandFontFileView[]): BrandFontView => ({ family: name, weights: [], uses: [], licence: null, files });
    const fonts = [family('Bebas Neue', [bebas]), family('Montserrat', [montserrat, italic])];
    expect(fontNote(view({ fonts, groups: [group('fonts', [bebas, montserrat, italic])] }))).toBe('2 fonts in 3 files.');
    expect(fontNote(view({ fonts: [family('Bebas Neue', [bebas])], groups: [group('fonts', [bebas])] }))).toBeNull();
    expect(fontNote(view({ fonts: [family('Inter', [])] }))).toBeNull();
  });
});
