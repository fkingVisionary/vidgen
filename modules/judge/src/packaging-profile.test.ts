import { ChannelProfile, HISTORY_ECONOMICS_PROFILE, type ChannelProfileInput } from '@docengine/core';
import type { VideoPackage } from '@docengine/database';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { PACKAGE_SAMPLE } from './fixtures/default-profile-samples.ts';
import {
  PayOffOutput,
  composeThumbnail,
  composeThumbnailLayout,
  defaultTitleOf,
  defaultVariantOf,
  mascotAsset,
  packagePrompt,
  packageSystemPrompt,
  payOffCheckOf,
  payOffPrompt,
  payOffSystemPrompt,
  stackedLines,
  thumbnailLayoutsFor,
  toPackageView,
} from './packaging.ts';

/**
 * The Packager driven by the channel's profile (Stage 2B): framed by its
 * identity; honest-curiosity titles and an independent pays-off check when
 * its publishing section asks for them; one thumbnail per layout its
 * thumbnail section allows, in its colours, font and accent.
 */

const PRESENTER = { castKey: 'say-what-presenter', name: 'The Say What? presenter' };
const SAY_WHAT: ChannelProfileInput = {
  identity: { descriptor: 'illustrated documentary entertainment channel of extraordinary true stories', tagline: 'That Actually Happened.', promise: 'Extraordinary stories and unexpected truths.', personality: ['curious', 'occasionally cheeky'], presenter: PRESENTER },
  editorial: { subjects: ['history', 'science'] },
  thumbnail: { layouts: ['subject-dominant', 'mascot-reaction', 'character-side'], background: '#0B0B0E', textFill: '#FFD700', textStroke: '#0B0B0E', accent: '#E53935', fontFamily: 'Montserrat, sans-serif', maxWords: 4, mascot: 'preferred' },
  publishing: { honestTitles: true },
};
const profile = ChannelProfile.parse(SAY_WHAT);

describe("the Packager's instructions follow the channel's profile", () => {
  const system = packageSystemPrompt(profile);

  it('frames the channel by its identity, after its role', () => {
    expect(system).toContain('THE CHANNEL\n- What it is: illustrated documentary entertainment channel of extraordinary true stories\n- Tagline: That Actually Happened.');
    expect(system.indexOf('You are the Packager')).toBeLessThan(system.indexOf('THE CHANNEL'));
    expect(system.indexOf('THE CHANNEL')).toBeLessThan(system.indexOf('TITLES'));
  });

  it('writes titles by the honest-curiosity rules, and says they are checked', () => {
    expect(system).toContain('TITLES (3–5, best first; honest curiosity: an independent check reads every title against the script');
    expect(system).toMatch(/- Specific: a concrete thing/);
    expect(system).toMatch(/curiosity gap is built on a verified surprising fact/);
    expect(system).toMatch(/Front-loaded: the strongest words first/);
    expect(system).toMatch(/No generic listicle hype/);
    expect(system).toMatch(/Never a claim, a number or a promise the narration does not pay off/);
    expect(system).toMatch(/true of the video, since they are checked against it too/);
  });

  it('names the layouts it draws (a preferred mascot first) and the words allowed', () => {
    expect(system).toContain("- Layouts: mascot-reaction: the channel's presenter on one side reacting");
    expect(system.indexOf('mascot-reaction:')).toBeLessThan(system.indexOf('subject-dominant:'));
    expect(system).toContain('- text: two to four huge words');
    const two = packageSystemPrompt(ChannelProfile.parse({ thumbnail: { maxWords: 2 } }));
    expect(two).toContain('- text: one or two huge words');
    const words = (n: number) => /- text: ([a-z ]+) huge words/.exec(packageSystemPrompt(ChannelProfile.parse({ ...SAY_WHAT, thumbnail: { ...SAY_WHAT.thumbnail, maxWords: n } })))?.[1];
    expect([1, 2, 3, 4, 5, 8].map(words)).toEqual(['one', 'one or two', 'two or three', 'two to four', 'two to five', 'two to eight']);
  });

  it("follows the Say What? bible's profile (the fixture): honest titles, checked, in its three layouts", () => {
    const bible = packageSystemPrompt(ChannelProfile.parse(SAY_WHAT_PROFILE_V1));
    expect(bible).toContain('- What it is: illustrated documentary entertainment channel of extraordinary true stories');
    expect(bible).toContain('TITLES (3–5, best first; honest curiosity: an independent check reads every title against the script');
    expect(thumbnailLayoutsFor(ChannelProfile.parse(SAY_WHAT_PROFILE_V1).thumbnail)).toEqual(['subject-dominant', 'mascot-reaction', 'character-side']);
  });

  it('keeps the default titles when the channel does not ask for honest titles', () => {
    const plain = packageSystemPrompt(ChannelProfile.parse({ ...SAY_WHAT, publishing: {} }));
    expect(plain).toContain('TITLES (3–5, best first)\n- Specific and curious:');
    expect(plain).not.toContain('honest curiosity');
    expect(plain).toContain('in each of the channel\'s layouts');
  });

  it("gives the script's verified claims to build titles on, only when asked", () => {
    const facts = [
      { statement: 'A Viceroy bulb sold for 2,500 guilders in 1637.', verdict: 'ESTABLISHED' },
      { statement: 'People threw themselves into canals.', verdict: 'MYTH' },
    ];
    const brief = packagePrompt({ ...PACKAGE_SAMPLE, facts });
    expect(brief).toContain("VERIFIED FACTS (the approved script's claims, with the research verdict on each):\n- [ESTABLISHED] A Viceroy bulb sold for 2,500 guilders in 1637.\n- [MYTH] People threw themselves into canals.\n\nNARRATION:");
    expect(packagePrompt({ ...PACKAGE_SAMPLE, facts: [] })).toBe(packagePrompt(PACKAGE_SAMPLE));
  });
});

describe('the pays-off check', () => {
  const titles = ['The Tulip Crash That Never Happened', 'One Bulb for a Canal House', '10 Insane Tulip Facts'];

  it('is its own call: a sceptic with its own instructions, every item by its ref', () => {
    expect(payOffSystemPrompt()).toMatch(/^You check a YouTube video's packaging against the video itself/);
    expect(payOffSystemPrompt()).not.toContain('You are the Packager');
    const prompt = payOffPrompt({ titles, thumbnailText: 'IT WAS A SCAM', narration: 'In 1637 a bulb sold for a house.', claims: [{ statement: 'A bulb sold for 2,500 guilders.', verdict: 'ESTABLISHED' }] });
    expect(prompt).toContain('- T1 (title): "The Tulip Crash That Never Happened"\n- T2 (title): "One Bulb for a Canal House"\n- T3 (title): "10 Insane Tulip Facts"\n- TH (thumbnail words): "IT WAS A SCAM"');
    expect(prompt).toContain('- [ESTABLISHED] A bulb sold for 2,500 guilders.');
    expect(prompt).toMatch(/NARRATION:\nIn 1637 a bulb sold for a house\.$/);
  });

  it('flags what fails with its reason, and an item it skipped', () => {
    const out = PayOffOutput.parse({ items: [{ ref: 'T1', paysOff: false, reason: 'The video says the crash did happen, only smaller.' }, { ref: 't2', paysOff: true, reason: 'Told in chapter one.' }, { ref: 'TH', paysOff: true, reason: 'The narration calls the trade a swindle.' }] });
    const check = payOffCheckOf(titles, 'IT WAS A SCAM', out);
    expect(check.status).toBe('RAN');
    expect(check.items).toEqual([
      { kind: 'title', text: titles[0], paysOff: false, reason: 'The video says the crash did happen, only smaller.' },
      { kind: 'title', text: titles[1], paysOff: true, reason: 'Told in chapter one.' },
      { kind: 'title', text: titles[2], paysOff: false, reason: 'The check gave no verdict on it, so it is not used by default' },
      { kind: 'thumbnail', text: 'IT WAS A SCAM', paysOff: true, reason: 'The narration calls the trade a swindle.' },
    ]);
    // Never a flagged title by default: the first that pays off.
    expect(defaultTitleOf(titles, check)).toBe(titles[1]);
  });

  it('takes a long answer cut to its limits, never failing the paid check; a ref answered twice fails if any answer does', () => {
    const long = 'The narration never says the crash ruined anyone, only that prices fell. '.repeat(10);
    const out = PayOffOutput.parse({
      items: [
        { ref: '  T1  ', paysOff: true, reason: long },
        { ref: 'T1', paysOff: false, reason: 'The video never pays off the canal house.' },
        { ref: 'T1', paysOff: true, reason: 'Told in chapter one.' },
        { ref: 'T2-the-second-title', paysOff: true, reason: 'Told.' },
        ...Array.from({ length: 12 }, () => ({ ref: 'TH', paysOff: true, reason: 'Told.' })),
      ],
    });
    expect(out.items).toHaveLength(12);
    expect(out.items[0]).toEqual({ ref: 'T1', paysOff: true, reason: long.trim().slice(0, 400).trim() });
    expect(out.items[3]!.ref).toBe('T2-the-s');
    const check = payOffCheckOf(titles, 'IT WAS A SCAM', out, 'call-1');
    expect(check.items.map((i) => [i.paysOff, i.reason])).toEqual([
      [false, 'The video never pays off the canal house.'],
      [false, 'The check gave no verdict on it, so it is not used by default'],
      [false, 'The check gave no verdict on it, so it is not used by default'],
      [true, 'Told.'],
    ]);
    expect(check.providerCallId).toBe('call-1');
    // What the model is asked for is unchanged: the limits are still in the schema it is given.
    const item = (z.toJSONSchema(PayOffOutput) as unknown as { properties: { items: { maxItems: number; items: { properties: Record<string, { maxLength?: number }> } } } }).properties.items;
    expect([item.maxItems, item.items.properties.ref!.maxLength, item.items.properties.reason!.maxLength]).toEqual([12, 8, 400]);
  });

  it('reads a stored check that cannot be read as one that could not run: nothing is used by default', () => {
    const row = (payOffCheck: unknown) => ({ id: 'p', projectId: 'pr', renderId: 'r', status: 'READY', titles, chosenTitle: null, description: '', chapters: [], tags: [], thumbnailText: 'IT WAS A SCAM', thumbnailAssetId: null, thumbnails: [], chosenThumbnail: null, skippedLayouts: [], payOffCheck, notes: [], providerCallId: null, createdAt: new Date(0), updatedAt: new Date(0) }) as unknown as VideoPackage;
    for (const stored of ['RAN', 42, [], {}, { status: 'PASSED', items: [] }, { status: 'RAN', items: 'all good' }]) {
      const view = toPackageView(row(stored));
      expect(view.payOffCheck).toMatchObject({ status: 'FAILED', items: [] });
      expect(view.payOffCheck!.error).toMatch(/^The pays-off check stored with this package cannot be read/);
      expect(view.defaultTitle).toBeNull();
    }
    // None stored: no check (the default profile's packaging), the first title.
    expect(toPackageView(row(null))).toMatchObject({ payOffCheck: null, defaultTitle: titles[0] });
    expect(toPackageView(row({ status: 'RAN', items: [{ kind: 'title', text: titles[1], paysOff: true, reason: 'Told.' }], error: null, providerCallId: 'call-2' })).payOffCheck).toMatchObject({ status: 'RAN', providerCallId: 'call-2' });
  });

  it('chooses nothing by default when everything fails or the check could not run; the first without a check', () => {
    const allFail = payOffCheckOf(titles, 'IT WAS A SCAM', { items: [] });
    expect(defaultTitleOf(titles, allFail)).toBeNull();
    expect(defaultTitleOf(titles, { status: 'FAILED', items: [], error: 'down' })).toBeNull();
    expect(defaultTitleOf(titles, null)).toBe(titles[0]);
    const variants = [
      { layout: 'subject-dominant', paysOff: false },
      { layout: 'character-side', paysOff: false },
    ];
    expect(defaultVariantOf(variants, allFail)).toBeNull();
    expect(defaultVariantOf([{ layout: 'a', paysOff: true }], { status: 'FAILED', items: [], error: 'down' })).toBeNull();
    expect(defaultVariantOf([{ layout: 'a', paysOff: null }], null)).toEqual({ layout: 'a', paysOff: null });
  });
});

describe('the thumbnail layouts', () => {
  it('draws the layouts the channel allows, a preferred mascot first, at most three', () => {
    expect(thumbnailLayoutsFor(HISTORY_ECONOMICS_PROFILE.thumbnail)).toEqual(['character-side']);
    expect(thumbnailLayoutsFor(profile.thumbnail)).toEqual(['mascot-reaction', 'subject-dominant', 'character-side']);
    expect(thumbnailLayoutsFor({ ...profile.thumbnail, mascot: 'optional' })).toEqual(['subject-dominant', 'mascot-reaction', 'character-side']);
  });

  it("finds the mascot's image among the brand assets, or says why there is none", () => {
    expect(mascotAsset({ assets: [] })).toEqual({ reason: "No mascot image among the channel's brand assets (a stored image of role mascot-reaction, mascot, mascot-master, presenter)" });
    const master = { role: 'mascot-master', key: 'mascot-master', assetId: null, version: 1, licence: 'Owned', source: 'The brand pack' };
    expect(mascotAsset({ assets: [master] })).toEqual({ reason: 'The mascot\'s brand asset "mascot-master" has no stored image yet' });
    const id = '0190a1b2-0000-7000-8000-000000000001';
    expect(mascotAsset({ assets: [master, { ...master, role: 'mascot', key: 'mascot-shocked', assetId: id }] })).toEqual({ assetId: id, key: 'mascot-shocked' });
  });

  it('stacks the words one per line for the mascot layout', () => {
    expect(stackedLines('it was a scam')).toEqual(['IT', 'WAS', 'A', 'SCAM']);
    expect(stackedLines('one two three four five six')).toEqual(['ONE TWO', 'THREE FOUR', 'FIVE SIX']);
  });

  const picture = async (w: number, h: number, colour: string) => new Uint8Array(await sharp({ create: { width: w, height: h, channels: 4, background: colour } }).png().toBuffer());
  const mascotSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><circle cx="150" cy="120" r="100" fill="#FFD700"/><rect x="60" y="220" width="180" height="180" fill="#0B0B0E"/></svg>');

  it('composes every layout at 1280×720, with or without a set and a subject', async () => {
    const set = await picture(1920, 1080, '#8a6a4a');
    const sprite = await picture(400, 800, '#1e783c');
    for (const layout of ['character-side', 'subject-dominant', 'mascot-reaction'] as const) {
      for (const a of [
        { set, sprite, mascot: mascotSvg, text: 'it was a scam', side: 'left' as const },
        { set: null, sprite: null, mascot: mascotSvg, text: '$6 → $50', side: 'right' as const },
      ]) {
        const meta = await sharp(await composeThumbnailLayout(layout, a, profile.thumbnail)).metadata();
        expect([layout, meta.width, meta.height, meta.format]).toEqual([layout, 1280, 720, 'png']);
      }
    }
  });

  it('cannot draw the mascot layout without the mascot image', async () => {
    await expect(composeThumbnailLayout('mascot-reaction', { set: null, sprite: null, text: 'say what', side: 'left' }, profile.thumbnail)).rejects.toThrow(/needs the mascot image/);
  });

  it('draws the default composition as before, and marks the last line in the accent colour when the channel has one', async () => {
    const sprite = await picture(400, 800, '#1e783c');
    const a = { set: null, sprite, text: 'totally broke', side: 'left' as const };
    const before = await composeThumbnail(a);
    expect(Buffer.from(await composeThumbnailLayout('character-side', a, HISTORY_ECONOMICS_PROFILE.thumbnail)).equals(Buffer.from(before))).toBe(true);
    const accented = await composeThumbnail(a, { ...HISTORY_ECONOMICS_PROFILE.thumbnail, accent: '#E53935' });
    expect(Buffer.from(accented).equals(Buffer.from(before))).toBe(false);
  });
});

describe('a package as the dashboard sees it', () => {
  const row = (over: Partial<VideoPackage>): VideoPackage =>
    ({ id: 'p', projectId: 'pr', renderId: 'r', status: 'DRAFT', titles: ['A', 'B', 'C'], chosenTitle: null, description: 'd', chapters: [], tags: [], thumbnailText: 'IT WAS', thumbnailAssetId: null, thumbnails: [], chosenThumbnail: null, skippedLayouts: [], payOffCheck: null, notes: [], providerCallId: null, createdAt: new Date(0), updatedAt: new Date(0), ...over }) as VideoPackage;

  it('a package made before variants reads as before: its one thumbnail, the first title by default', () => {
    const v = toPackageView(row({ thumbnailAssetId: 'a1' }));
    expect(v).toMatchObject({ thumbnailUrl: '/api/media/a1', thumbnails: [], skippedLayouts: [], payOffCheck: null, defaultTitle: 'A', chosenThumbnail: null });
  });

  it('carries its variants with their verdicts, the skipped layouts and the check', () => {
    const check = { status: 'RAN', items: [{ kind: 'title', text: 'A', paysOff: false, reason: 'Not in the video.' }, { kind: 'title', text: 'B', paysOff: true, reason: 'Told.' }, { kind: 'title', text: 'C', paysOff: true, reason: 'Told.' }, { kind: 'thumbnail', text: 'IT WAS', paysOff: true, reason: 'Told.' }] };
    const v = toPackageView(row({ thumbnailAssetId: 'a1', thumbnails: [{ layout: 'subject-dominant', assetId: 'a1', text: 'IT WAS', paysOff: true, reason: 'Told.' }, { layout: 'character-side', assetId: 'a2', text: 'IT WAS', paysOff: true, reason: 'Told.' }], skippedLayouts: [{ layout: 'mascot-reaction', reason: 'No mascot image' }], payOffCheck: check }));
    expect(v.thumbnails).toEqual([
      { layout: 'subject-dominant', url: '/api/media/a1', text: 'IT WAS', paysOff: true, reason: 'Told.' },
      { layout: 'character-side', url: '/api/media/a2', text: 'IT WAS', paysOff: true, reason: 'Told.' },
    ]);
    expect(v.skippedLayouts).toEqual([{ layout: 'mascot-reaction', reason: 'No mascot image' }]);
    expect(v.payOffCheck?.items[0]).toEqual({ kind: 'title', text: 'A', paysOff: false, reason: 'Not in the video.' });
    expect(v.defaultTitle).toBe('B');
  });
});
