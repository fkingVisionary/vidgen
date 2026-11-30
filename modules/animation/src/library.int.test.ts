import { HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_SEED_RULES } from '@docengine/core';
import { ConflictError, ProjectService } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, encodeWav, type ImageRequest, type ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { CastLibrary } from './cast/service.ts';
import { seedAnimationLibrary } from './channel/seed.ts';
import { addGuideRule, addReviewNote, convertNoteToRule, dismissReviewNote, getEffectiveGuide, listReviewNotes, projectGuide, setProjectChannel } from './channel/service.ts';
import { planMusicCues } from './music/cues.ts';
import { eligibleTracks, importTrack, tagTrack } from './music/library.ts';

/**
 * The library layer against a real database with the MOCK image provider and
 * MOCK storage: the seeded channel and its guide versions, review notes made
 * rules, the cast library generating only what is missing (with the ledger,
 * the keyed sprites and the reference image), and the music library
 * measuring a locally generated WAV and filtering by the channel's tones.
 */

const db = useTestDatabase();

/** All-mock providers whose image slot records every request. */
function providers(): { set: ProviderSet; requests: ImageRequest[] } {
  const set = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const image = set.image;
  const recording = Object.assign(Object.create(Object.getPrototypeOf(image)), image) as typeof image;
  recording.generate = (req) => {
    requests.push(req);
    return image.generate(req);
  };
  return { set: { ...set, image: recording }, requests };
}

/** A generated tone (no download). */
function wav(seconds: number, amplitude = 0.2): Uint8Array {
  const rate = 22_050;
  const s = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < s.length; i++) s[i] = Math.round(Math.sin((2 * Math.PI * 330 * i) / rate) * 32_767 * amplitude);
  return encodeWav(s, rate);
}

const PIETER = { key: 'pieter', name: 'Pieter Graanhout', description: 'a plump tulip trader in a brown coat and a tall black hat', role: 'composite trader', basis: 'FICTION' as const };

describe('channels and style guides', () => {
  it('seeds History & Economics once, with the cartoon style, the tone profile and the two rules', async () => {
    const first = await seedAnimationLibrary(db);
    const again = await seedAnimationLibrary(db);
    expect(first.created).toBe(true);
    expect(again).toEqual({ channelId: first.channelId, created: false });
    expect(await db.channelStyleGuide.count()).toBe(1);
    const g = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    expect(g.version).toBe(1);
    expect(g.content.visualStyle.promptFragment).toBe('simple 2D cartoon, giant round heads, stick-thin arms and legs, dot eyes, flat colours, no shading, wobbly black outline, comedic history web animation');
    expect(g.content.visualStyle.bannedLooks).toEqual(['photoreal', 'oil painting', '3D render']);
    expect(g.content.musicTone).toEqual({ allowedTones: ['serious', 'curious', 'dramatic', 'tense', 'melancholy', 'wonder'], bannedTones: ['playful', 'novelty'], underSpeechDbBelowVoice: 20, betweenSpeechDbBelowVoice: 8, wallToWall: false });
    expect(g.content.rules.map((r) => [r.id, r.source])).toEqual(HISTORY_ECONOMICS_SEED_RULES.map((r) => [r.id, 'seed']));
  });

  it('adds rules as new immutable versions, also when two arrive at once', async () => {
    const { channelId } = await seedAnimationLibrary(db);
    const v1 = await getEffectiveGuide(db, channelId);
    const [a, b] = await Promise.all([
      addGuideRule(db, channelId, { area: 'captions', text: 'Captions never cover a face.' }, 'editor'),
      addGuideRule(db, channelId, { area: 'pacing', text: 'A pop or prop move at least every 3 seconds.' }, 'editor'),
    ]);
    expect([a.guide.version, b.guide.version].sort()).toEqual([2, 3]);
    const now = await getEffectiveGuide(db, channelId);
    expect(now.version).toBe(3);
    expect(now.content.rules.map((r) => r.id)).toEqual(expect.arrayContaining([a.rule.id, b.rule.id, ...v1.content.rules.map((r) => r.id)]));
    // Version 1 is exactly as it was.
    const first = await db.channelStyleGuide.findUniqueOrThrow({ where: { channelId_version: { channelId, version: 1 } } });
    expect(first.rules).toEqual(v1.content.rules);
    await expect(addGuideRule(db, channelId, { id: a.rule.id, area: 'captions', text: 'again' }, 'editor')).rejects.toBeInstanceOf(ConflictError);
  });

  it('turns a review note into a rule (or dismisses it), once', async () => {
    const { channelId } = await seedAnimationLibrary(db);
    const projects = new ProjectService({ db });
    const project = await projects.createProject(tulipInput, 'test');
    expect(await projectGuide(db, project.id)).toBeNull();
    await setProjectChannel(db, project.id, HISTORY_ECONOMICS_CHANNEL.slug);
    expect((await projectGuide(db, project.id))!.channelId).toBe(channelId);

    const note = await addReviewNote(db, channelId, { target: { kind: 'render', ref: 'render-123' }, text: 'The auction scene holds still for 6 seconds.', projectId: project.id }, 'editor');
    expect(note.status).toBe('OPEN');
    const other = await addReviewNote(db, channelId, { target: { kind: 'other', ref: 'thumbnail' }, text: 'Thumbnail is fine.' }, 'editor');
    expect((await listReviewNotes(db, channelId)).map((n) => n.id).sort()).toEqual([note.id, other.id].sort());

    const ruled = await convertNoteToRule(db, note.id, { area: 'pacing', text: 'No static hold longer than 3 seconds: something moves in every scene.' }, 'editor');
    expect(ruled.note).toMatchObject({ status: 'RULED', ruleId: ruled.rule.id, guideId: ruled.guide.guideId, resolvedBy: 'editor' });
    expect(ruled.rule.source).toBe('review-note');
    expect(ruled.guide.version).toBe(2);
    expect(ruled.guide.content.rules.at(-1)).toEqual(ruled.rule);
    await expect(convertNoteToRule(db, note.id, { area: 'pacing' }, 'editor')).rejects.toBeInstanceOf(ConflictError);

    expect((await dismissReviewNote(db, other.id, 'editor')).status).toBe('DISMISSED');
    await expect(dismissReviewNote(db, other.id, 'editor')).rejects.toBeInstanceOf(ConflictError);
    expect(await listReviewNotes(db, channelId)).toEqual([]);
    expect(await listReviewNotes(db, channelId, { all: true })).toHaveLength(2);
  });
});

describe('cast library (MOCK image provider, MOCK storage)', () => {
  it('generates a character once, keyed, stored as library assets, with the ledger', async () => {
    const { channelId } = await seedAnimationLibrary(db);
    const { set, requests } = providers();
    const cast = await CastLibrary.forChannel({ db, providers: set }, HISTORY_ECONOMICS_CHANNEL.slug);

    const made = await cast.ensureCharacter(PIETER);
    expect(made.created).toBe(true);
    const c = made.item;
    expect(c).toMatchObject({ channelId, key: 'pieter', basis: 'FICTION', nameLabel: false, status: 'DRAFT' });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.prompt).toContain('giant round heads');
    expect(requests[0]!.prompt).toContain('full body');
    expect(requests[0]!.prompt).toContain('plain white background');
    expect(requests[0]!.prompt).not.toContain('Pieter');
    expect(requests[0]!.negativePrompt).toContain('photoreal');

    const assets = await db.mediaAsset.findMany({ where: { id: { in: [c.baseAssetId, c.baseOriginalAssetId] } } });
    expect(assets).toHaveLength(2);
    for (const a of assets) expect(a).toMatchObject({ projectId: null, channelId, kind: 'IMAGE', isMock: true });
    const sprite = assets.find((a) => a.id === c.baseAssetId)!;
    expect(sprite.storageKey).toMatch(new RegExp(`^library/channels/${channelId}/image/`));
    const meta = await sharp(await set.storage.get(sprite.storageKey)).metadata();
    expect(meta.channels).toBe(4);

    const call = await db.providerCall.findUniqueOrThrow({ where: { id: c.providerCallId! } });
    expect(call).toMatchObject({ kind: 'IMAGE', operation: 'image.generate', status: 'SUCCEEDED', isMock: true, costBasis: 'MOCK', outputAssetId: c.baseAssetId, projectId: null });
    expect(call.usage).toEqual([{ unit: 'IMAGES', quantity: 1 }]);

    const again = await cast.ensureCharacter(PIETER);
    expect(again).toEqual({ item: c, created: false });
    expect(requests).toHaveLength(1);
    expect(await db.providerCall.count()).toBe(1);
  });

  it('paints poses from the base image as reference, once each', async () => {
    await seedAnimationLibrary(db);
    const { set, requests } = providers();
    const cast = await CastLibrary.forChannel({ db, providers: set }, HISTORY_ECONOMICS_CHANNEL.slug);
    const { item: c } = await cast.ensureCharacter(PIETER);
    const base = await set.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id: c.baseOriginalAssetId } })).storageKey);

    const point = await cast.ensurePose(c.id, 'point');
    expect(point.created).toBe(true);
    const req = requests[1]!;
    expect(req.referenceImages).toHaveLength(1);
    expect(Buffer.from(req.referenceImages![0] as Uint8Array).equals(Buffer.from(base))).toBe(true);
    expect(req.prompt).toContain('same character as the reference image, same face, same clothes');
    expect(req.prompt).toContain('pointing');
    expect(point.item).toMatchObject({ poseKey: 'point', referenceAssetId: c.baseOriginalAssetId });

    const free = await cast.ensurePose(c.id, 'juggle-bulbs', { description: 'juggling three tulip bulbs' });
    expect(free.item.description).toBe('juggling three tulip bulbs');
    expect((await cast.ensurePose(c.id, 'point')).created).toBe(false);
    expect(requests).toHaveLength(3);
    expect((await cast.character('pieter'))!.poses.map((p) => p.poseKey)).toEqual(['point', 'juggle-bulbs']);
    await expect(cast.ensurePose(c.id, 'Not A Key')).rejects.toThrow();
  });

  it('draws a real person as a labelled generic figure, never a likeness', async () => {
    await seedAnimationLibrary(db);
    const { set, requests } = providers();
    const cast = await CastLibrary.forChannel({ db, providers: set }, HISTORY_ECONOMICS_CHANNEL.slug);
    await expect(cast.ensureCharacter({ key: 'rembrandt', name: 'Rembrandt van Rijn', description: 'the painter', role: 'painter', basis: 'REAL_LABELLED' })).rejects.toThrow(/generic figure/);
    const { item } = await cast.ensureCharacter({ key: 'rembrandt', name: 'Rembrandt van Rijn', description: 'Rembrandt with his beret', role: 'painter', basis: 'REAL_LABELLED', genericFigure: 'a 17th-century Dutch painter in a dark smock' });
    expect(item).toMatchObject({ nameLabel: true, basis: 'REAL_LABELLED' });
    expect(item.likenessRule).toMatch(/Never a likeness/);
    expect(requests[0]!.prompt).not.toMatch(/Rembrandt|beret/i);
    expect(requests[0]!.prompt).toContain('not a likeness of any real person');
  });

  it('props are keyed sprites; sets are painted 1920×1088 and cropped to 1920×1080', async () => {
    await seedAnimationLibrary(db);
    const { set, requests } = providers();
    const cast = await CastLibrary.forChannel({ db, providers: set }, HISTORY_ECONOMICS_CHANNEL.slug);
    const prop = await cast.ensureProp({ key: 'bulb', name: 'Tulip bulb', description: 'a single striped tulip bulb' });
    expect(prop.created).toBe(true);
    const tavern = await cast.ensureSet({ key: 'tavern', name: 'Tavern', description: 'a 1630s Dutch tavern interior with long tables' });
    const req = requests[1]!;
    expect([req.width, req.height]).toEqual([1920, 1088]);
    expect(req.prompt).toContain('no characters, no people, no text');
    const [image, original] = await Promise.all([tavern.item.imageAssetId, tavern.item.originalAssetId].map((id) => db.mediaAsset.findUniqueOrThrow({ where: { id } })));
    expect([image!.width, image!.height]).toEqual([1920, 1080]);
    expect([original!.width, original!.height]).toEqual([1920, 1088]);
    const m = await sharp(await set.storage.get(image!.storageKey)).metadata();
    expect([m.width, m.height]).toEqual([1920, 1080]);
    expect((await cast.ensureSet({ key: 'tavern', name: 'Tavern', description: 'anything' })).created).toBe(false);
    expect(await db.providerCall.count({ where: { operation: 'image.generate' } })).toBe(2);
  });
});

describe('music library', () => {
  it('imports a generated WAV, measured, idempotent by source key, and filters by the channel’s tones', async () => {
    const { channelId } = await seedAnimationLibrary(db);
    const { set } = providers();
    const deps = { db, storage: set.storage };
    const licence = { licence: 'test licence', attribution: null, artist: null, originUrl: null };
    const { track: serious, created } = await importTrack(deps, { bytes: wav(4) }, { ...licence, source: 'OTHER', sourceKey: 'test:serious', title: 'Serious Bed', tags: { tones: ['serious', 'curious'], energy: 2, instrumentation: ['strings'] } }, 'editor');
    expect(created).toBe(true);
    expect(serious.durationMs).toBeGreaterThanOrEqual(3990);
    expect(serious.durationMs).toBeLessThanOrEqual(4010);
    expect(serious.loudnessLufs).toBeLessThan(-10);
    expect(serious.loudnessLufs).toBeGreaterThan(-25);
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: serious.assetId } });
    expect(asset).toMatchObject({ kind: 'MUSIC', projectId: null, channelId: null, mimeType: 'audio/wav' });
    expect(asset.storageKey).toMatch(/^library\/music\//);

    const again = await importTrack(deps, { bytes: new Uint8Array([1, 2, 3]) }, { ...licence, source: 'OTHER', sourceKey: 'test:serious', title: 'Serious Bed', tags: { tones: ['serious'], energy: 2, instrumentation: [] } }, 'editor');
    expect(again).toEqual({ track: serious, created: false });

    // A URL import goes through the injected fetch (no network in tests).
    const fetched: string[] = [];
    const fakeFetch = (async (u: string | URL | Request) => {
      fetched.push(String(u));
      return new Response(wav(3, 0.1));
    }) as typeof fetch;
    const { track: playful } = await importTrack({ ...deps, fetch: fakeFetch }, { url: 'https://example.test/cosy.wav' }, { ...licence, source: 'EMPORIUM', sourceKey: 'test:cosy', title: 'Cosy Shop', tags: { tones: ['playful', 'novelty'], energy: 3, instrumentation: ['marimba'] } }, 'editor');
    expect(fetched).toEqual(['https://example.test/cosy.wav']);
    expect(playful.originUrl).toBe('https://example.test/cosy.wav');
    const { track: tense } = await importTrack(deps, { bytes: wav(5) }, { ...licence, source: 'OTHER', sourceKey: null, title: 'Tense Pulse', tags: { tones: ['tense', 'dramatic'], energy: 4, instrumentation: ['strings'] } }, 'editor');
    await expect(importTrack(deps, { bytes: new TextEncoder().encode('nope') }, { ...licence, source: 'OTHER', title: 'Bad', tags: { tones: ['serious'], energy: 1, instrumentation: [] } }, 'editor')).rejects.toThrow(/audio/);

    const guide = await getEffectiveGuide(db, channelId);
    expect((await eligibleTracks(db, guide)).map((t) => t.title)).toEqual(['Serious Bed', 'Tense Pulse']);
    expect((await eligibleTracks(db, guide, 'tense')).map((t) => t.title)).toEqual(['Tense Pulse']);
    expect(await eligibleTracks(db, guide, 'playful')).toEqual([]);

    await tagTrack(db, tense.id, { claimStatus: 'CLAIMED' });
    expect((await eligibleTracks(db, guide)).map((t) => t.title)).toEqual(['Serious Bed']);
    const retagged = await tagTrack(db, playful.id, { tones: ['curious', 'wonder'], energy: 1 });
    expect(retagged.tones).toEqual(['curious', 'wonder']);
    expect((await eligibleTracks(db, guide)).map((t) => t.title)).toEqual(['Cosy Shop', 'Serious Bed']);
    await expect(tagTrack(db, tense.id, {})).rejects.toBeInstanceOf(ConflictError);

    // The cue planner on what the library offers this channel.
    const tracks = await eligibleTracks(db, guide);
    const plan = planMusicCues({
      scenes: [
        { id: 'a', startMs: 0, endMs: 3000, purpose: 'title' },
        { id: 'b', startMs: 3000, endMs: 20_000, purpose: 'explain' },
        { id: 'c', startMs: 20_000, endMs: 24_000, purpose: 'ending' },
      ],
      words: [{ startMs: 3500, endMs: 19_000 }],
      profile: guide.content.musicTone,
      tracks,
    });
    expect(plan.cues.length).toBeGreaterThan(0);
    for (const cue of plan.cues) expect(tracks.map((t) => t.id)).toContain(cue.trackId);
  });
});
