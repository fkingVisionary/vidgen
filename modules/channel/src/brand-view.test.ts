import { randomUUID } from 'node:crypto';
import { ChannelProfile, HISTORY_ECONOMICS_PROFILE } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BRAND_REGISTRY, isBrandRegistryAsset } from './brand.ts';
import { brandView, type BrandRecord } from './brand-view.ts';
import { SAY_WHAT_BRAND_FILES, sayWhatProfile } from './channels/say-what.ts';

/**
 * The brand board's view builder, without a database: the canonical Say What?
 * set as the seed registers it, then what the builder does with a set that is
 * not Say What?'s (unknown roles, a file awaiting approval, a font the profile
 * does not name) and with no set at all.
 */

const CHANNEL = { id: 'c0000000-0000-4000-8000-000000000001', slug: 'say-what', name: 'Say What?' };
const VIEW_BOX: Record<string, string> = { 'mascot.master': '0 0 1000 1400', mouth: '282 317 498 393' };

/** The Say What? set as the seed's rows read: an id per role, the approval note as the registry writes it. */
function sayWhat() {
  const ids = new Map(SAY_WHAT_BRAND_FILES.map((f) => [f.role, randomUUID()]));
  const records: BrandRecord[] = SAY_WHAT_BRAND_FILES.map((f) => {
    const viewBox = f.kind === 'FONT' ? null : (VIEW_BOX[f.role] ?? (f.role.startsWith('mascot.mouth.') ? VIEW_BOX.mouth! : '0 0 600 600'));
    const [, , w, h] = (viewBox ?? '').split(' ').map(Number);
    return {
      assetId: ids.get(f.role)!,
      role: f.role,
      kind: f.kind,
      mimeType: f.mimeType,
      width: viewBox ? w! : null,
      height: viewBox ? h! : null,
      sizeBytes: 1234,
      version: 1,
      brandSet: 'say-what',
      approval: f.approval,
      approvedBy: f.approvedBy ? `${f.approvedBy.decision} (${f.approvedBy.date})` : null,
      viewBox,
      licence: f.licence,
    };
  });
  // Registry rows come back in no useful order: the builder must not depend on it.
  const shuffled = [...records].sort((a, b) => a.assetId.localeCompare(b.assetId));
  return { ids, records: shuffled, profile: ChannelProfile.parse(sayWhatProfile({ assets: ids })) };
}

const record = (role: string, over: Partial<BrandRecord> = {}): BrandRecord => ({
  assetId: randomUUID(),
  role,
  kind: 'VECTOR',
  mimeType: 'image/svg+xml',
  width: 100,
  height: 50,
  sizeBytes: 10,
  version: 1,
  brandSet: 'other-set',
  approval: 'approved',
  approvedBy: 'OC-001 (2027-01-15)',
  viewBox: '0 0 100 50',
  licence: 'Owner-commissioned art',
  ...over,
});

describe('the brand board view', () => {
  it('groups the Say What? set by role, in the order its profile names the files, each with its approval', () => {
    const { ids, records, profile } = sayWhat();
    const view = brandView({ channel: CHANNEL, guide: { version: 3, profile }, records });
    expect(view.channel).toEqual(CHANNEL);
    expect(view.guideVersion).toBe(3);
    expect(view.set).toEqual({ name: 'say-what', version: 1, files: 45, approved: 45, awaitingOwner: 0 });
    expect(view.tagline).toBe('That Actually Happened.');
    expect(view.groups.map((g) => [g.key, g.files.map((f) => f.role)])).toEqual([
      ['logos', ['logo.stacked', 'logo.horizontal', 'logo.wordmark_tagline', 'logo.icon_app', 'logo.icon_profile', 'logo.icon_mono', 'logo.outlined.stacked', 'logo.outlined.horizontal', 'logo.outlined.wordmark_tagline']],
      ['mascot', ['mascot.master']],
      ['expressions', ['neutral', 'thinking', 'shocked', 'excited', 'skeptical', 'investigating'].map((e) => `mascot.head.${e}`)],
      ['poses', ['presenting', 'investigating', 'reading_question', 'shocked', 'shrug_laugh'].map((p) => `mascot.pose.${p}`)],
      ['views', ['three_quarter', 'side', 'back'].map((v) => `mascot.view.${v}`)],
      ['mouths', ['default', 'excited', 'shocked', 'thinking', 'investigating', 'skeptical'].flatMap((e) => ['closed', 'half', 'open'].map((s) => `mascot.mouth.${e}_${s}`))],
      ['fonts', ['font.bebas-neue-400', 'font.montserrat-100-900', 'font.montserrat-italic-100-900']],
    ]);
    const master = view.groups[1]!.files[0]!;
    expect(master).toEqual({
      assetId: ids.get('mascot.master'),
      role: 'mascot.master',
      label: 'Front',
      kind: 'VECTOR',
      mimeType: 'image/svg+xml',
      url: `/api/media/${ids.get('mascot.master')}`,
      previewUrl: `/api/media/${ids.get('mascot.master')}`,
      outlineOf: null,
      size: { width: 1000, height: 1400, unit: 'viewBox' },
      viewBox: '0 0 1000 1400',
      sizeBytes: 1234,
      version: 1,
      approval: { status: 'approved', by: 'owner', decision: 'SW-013', date: '2026-12-03' },
    });
    expect(view.groups.map((g) => [g.key, g.approval])).toEqual([
      ...['logos', 'mascot', 'expressions', 'poses', 'views'].map((k) => [k, { approved: view.groups.find((g) => g.key === k)!.files.length, awaitingOwner: 0, dates: ['2026-12-03'], decisions: ['SW-013'] }]),
      ['mouths', { approved: 18, awaitingOwner: 0, dates: ['2026-12-03'], decisions: ['SW-014'] }],
      ['fonts', { approved: 3, awaitingOwner: 0, dates: ['2026-12-03'], decisions: ['SW-013'] }],
    ]);
  });

  it('draws a logo with live text from its outlined copy, and sets the mouths beside the face they belong to', () => {
    const { ids, records, profile } = sayWhat();
    const view = brandView({ channel: CHANNEL, guide: { version: 1, profile }, records });
    const logos = view.groups[0]!.files;
    const url = (role: string) => `/api/media/${ids.get(role)}`;
    expect(logos.map((f) => [f.role, f.previewUrl, f.outlineOf])).toEqual([
      ['logo.stacked', url('logo.outlined.stacked'), null],
      ['logo.horizontal', url('logo.outlined.horizontal'), null],
      ['logo.wordmark_tagline', url('logo.outlined.wordmark_tagline'), null],
      ['logo.icon_app', url('logo.icon_app'), null],
      ['logo.icon_profile', url('logo.icon_profile'), null],
      ['logo.icon_mono', url('logo.icon_mono'), null],
      ['logo.outlined.stacked', url('logo.outlined.stacked'), 'logo.stacked'],
      ['logo.outlined.horizontal', url('logo.outlined.horizontal'), 'logo.horizontal'],
      ['logo.outlined.wordmark_tagline', url('logo.outlined.wordmark_tagline'), 'logo.wordmark_tagline'],
    ]);
    const mouths = view.groups.find((g) => g.key === 'mouths')!;
    expect(mouths.sets.map((s) => [s.key, s.label, s.face?.role, s.faceRegion, s.files.map((f) => `${f.role}:${f.label}`)])).toEqual([
      // The master's own face has no head file: the master, cut to its screen (the mouth files' viewBox).
      ['default', 'Default', 'mascot.master', { x: 282, y: 317, width: 498, height: 393 }, ['mascot.mouth.default_closed:Closed', 'mascot.mouth.default_half:Half open', 'mascot.mouth.default_open:Open']],
      ...['excited', 'shocked', 'thinking', 'investigating', 'skeptical'].map((e) => [e, e[0]!.toUpperCase() + e.slice(1), `mascot.head.${e}`, null, ['closed:Closed', 'half:Half open', 'open:Open'].map((s) => `mascot.mouth.${e}_${s}`)]),
    ]);
    // Every other group has no sets.
    expect(view.groups.filter((g) => g.sets.length).map((g) => g.key)).toEqual(['mouths']);
  });

  it('reads the palette and the fonts from the profile, each font family with its registered files', () => {
    const { records, profile } = sayWhat();
    const view = brandView({ channel: CHANNEL, guide: { version: 1, profile }, records });
    expect(view.palette.map((c) => `${c.name} ${c.hex} (${c.token})`)).toEqual([
      'Primary yellow #FFD700 (primary-yellow)',
      'White #FFFFFF (white)',
      'Near black #0B0B0E (near-black)',
      'Accent red #E53935 (accent-red)',
      'Yellow cel shade #F2AE00 (yellow-cel-shade)',
      'White cel shade #D4DEE8 (white-cel-shade)',
    ]);
    expect(view.fonts.map((f) => ({ family: f.family, weights: f.weights, uses: f.uses.map((u) => `${u.label} ${u.weights.join('/')}`), licence: f.licence, files: f.files.map((x) => `${x.label} | ${x.style} | ${x.weightRange} | ${x.previewUrl}`) }))).toEqual([
      { family: 'Bebas Neue', weights: [400], uses: ['Titles 400'], licence: 'SIL Open Font License 1.1', files: ['Bebas Neue 400 | normal | 400 | null'] },
      { family: 'Montserrat', weights: [400, 500, 800], uses: ['Headlines 800', 'Support 400/500'], licence: 'SIL Open Font License 1.1', files: ['Montserrat 100–900 | normal | 100 900 | null', 'Montserrat Italic 100–900 | italic | 100 900 | null'] },
    ]);
    // A font file is one of the fonts group's files too (the same asset).
    expect(view.fonts.flatMap((f) => f.files.map((x) => x.assetId)).sort()).toEqual(view.groups.find((g) => g.key === 'fonts')!.files.map((f) => f.assetId).sort());
  });

  it('gives a channel with no brand set an empty, well-formed view, with or without a guide', () => {
    expect(brandView({ channel: CHANNEL, guide: { version: 4, profile: HISTORY_ECONOMICS_PROFILE }, records: [] })).toEqual({ channel: CHANNEL, guideVersion: 4, set: null, tagline: null, palette: [], fonts: [], groups: [] });
    expect(brandView({ channel: CHANNEL, guide: null, records: [] })).toEqual({ channel: CHANNEL, guideVersion: null, set: null, tagline: null, palette: [], fonts: [], groups: [] });
    // A palette and a tagline without files are still shown: they are the profile's.
    const { profile } = sayWhat();
    const noFiles = brandView({ channel: CHANNEL, guide: { version: 1, profile }, records: [] });
    expect(noFiles).toMatchObject({ set: null, tagline: 'That Actually Happened.', groups: [] });
    expect(noFiles.palette).toHaveLength(6);
    expect(noFiles.fonts.map((f) => [f.family, f.files])).toEqual([['Bebas Neue', []], ['Montserrat', []]]);
  });

  it('never shows a file as approved without the registry saying so, and keeps an approval note it cannot read whole', () => {
    const waiting = record('logo.badge', { approval: 'awaiting-owner', approvedBy: null });
    const odd = record('logo.seal', { approvedBy: 'the owner, by letter' });
    const bare = record('logo.stamp', { approvedBy: null });
    const view = brandView({ channel: CHANNEL, guide: null, records: [waiting, odd, bare] });
    expect(view.set).toEqual({ name: 'other-set', version: 1, files: 3, approved: 2, awaitingOwner: 1 });
    const logos = view.groups[0]!;
    expect(logos.files.map((f) => [f.role, f.approval])).toEqual([
      ['logo.badge', { status: 'awaiting-owner', by: null, decision: null, date: null }],
      ['logo.seal', { status: 'approved', by: 'owner', decision: 'the owner, by letter', date: null }],
      ['logo.stamp', { status: 'approved', by: 'owner', decision: null, date: null }],
    ]);
    expect(logos.approval).toEqual({ approved: 2, awaitingOwner: 1, dates: [], decisions: ['the owner, by letter'] });
  });

  it('does not draw a logo from an outlined copy whose approval differs from its own', () => {
    const logo = record('logo.main');
    const twin = record('logo.outlined.main', { approval: 'awaiting-owner', approvedBy: null });
    const view = brandView({ channel: CHANNEL, guide: null, records: [logo, twin] });
    expect(view.groups[0]!.files.map((f) => [f.role, f.previewUrl])).toEqual([
      ['logo.main', `/api/media/${logo.assetId}`],
      ['logo.outlined.main', `/api/media/${twin.assetId}`],
    ]);
  });

  it("groups a set that is not Say What?'s by its roles alone: unknown names keep their order by role, anything else is listed under other files", () => {
    const records = [
      record('mascot.head.sleepy'),
      record('mascot.head.excited'),
      record('mascot.mouth.sleepy_open', { viewBox: '10 10 20 20' }),
      record('mascot.mouth.sleepy_closed', { viewBox: '10 10 20 20' }),
      record('mascot.mouth.default_open', { viewBox: '900 10 200 20' }),
      record('mascot.master', { viewBox: '0 0 1000 1400', width: 1000, height: 1400 }),
      record('template.end_card', { version: 2 }),
      record('photo.owner', { kind: 'IMAGE', mimeType: 'image/png', width: 640, height: 480, viewBox: null }),
      record('font.inter-italic-400', { kind: 'FONT', mimeType: 'font/woff2', width: null, height: null, viewBox: null, licence: 'SIL Open Font License 1.1' }),
      record('font.odd name', { kind: 'FONT', mimeType: 'font/ttf', width: null, height: null, viewBox: null }),
    ];
    const view = brandView({ channel: CHANNEL, guide: null, records });
    expect(view.set).toMatchObject({ name: 'other-set', version: 2, files: 10 });
    expect(view.groups.map((g) => [g.key, g.label, g.files.map((f) => f.label)])).toEqual([
      ['mascot', 'Mascot', ['Front']],
      // The rig's own expressions first, then the others by role.
      ['expressions', 'Expressions', ['Excited', 'Sleepy']],
      ['mouths', 'Talking mouths', ['Open', 'Closed', 'Open']],
      ['fonts', 'Fonts', ['Inter Italic 400', 'Odd name']],
      ['other', 'Other files', ['Photo owner', 'Template end card']],
    ]);
    const mouths = view.groups.find((g) => g.key === 'mouths')!;
    expect(mouths.sets.map((s) => [s.key, s.face?.role ?? null, s.faceRegion, s.files.map((f) => f.label)])).toEqual([
      // A mouth box outside the master is not a part of it: the whole master is the face.
      ['default', 'mascot.master', null, ['Open']],
      ['sleepy', 'mascot.head.sleepy', null, ['Closed', 'Open']],
    ]);
    // A raster picture's size is in pixels; a font has none.
    expect(view.groups.find((g) => g.key === 'other')!.files[0]).toMatchObject({ role: 'photo.owner', size: { width: 640, height: 480, unit: 'px' }, viewBox: null, previewUrl: expect.stringMatching(/^\/api\/media\//) });
    // Font files the profile does not name are families of their own, read from their roles.
    expect(view.fonts.map((f) => [f.family, f.weights, f.uses, f.licence, f.files.map((x) => `${x.style} ${x.weightRange}`)])).toEqual([
      ['Inter', [], [], 'SIL Open Font License 1.1', ['italic 400']],
      ['Odd name', [], [], 'Owner-commissioned art', ['normal null']],
    ]);
  });
});

describe('a registered brand file', () => {
  it('is a library asset of a channel that carries the registry marker and a role, and nothing else', () => {
    const row = { channelId: CHANNEL.id, projectId: null, metadata: { registry: BRAND_REGISTRY, role: 'logo.stacked' } };
    expect(isBrandRegistryAsset(row)).toBe(true);
    expect(isBrandRegistryAsset({ ...row, channelId: null })).toBe(false);
    expect(isBrandRegistryAsset({ ...row, projectId: 'p0000000-0000-4000-8000-000000000001' })).toBe(false);
    expect(isBrandRegistryAsset({ ...row, metadata: { role: 'logo.stacked' } })).toBe(false);
    expect(isBrandRegistryAsset({ ...row, metadata: { registry: 'cast', role: 'logo.stacked' } })).toBe(false);
    expect(isBrandRegistryAsset({ ...row, metadata: { registry: BRAND_REGISTRY } })).toBe(false);
    for (const metadata of [null, undefined, 'brand', [BRAND_REGISTRY], {}]) expect(isBrandRegistryAsset({ ...row, metadata })).toBe(false);
  });
});
