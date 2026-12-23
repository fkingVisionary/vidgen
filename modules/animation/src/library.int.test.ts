import { readFile } from 'node:fs/promises';
import { ChannelProfile, HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_QUALITY_RULES, HISTORY_ECONOMICS_SEED_RULES, type CastQaVision } from '@docengine/core';
import { ConflictError, ProjectService } from '@docengine/pipeline';
import { ALL_MOCK, ProviderError, createProviders, encodeWav, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { CastLibrary, CastPresenterError, CastUnpricedError } from './cast/service.ts';
import { CastRejectedError } from './cast/service.ts';
import { HISTORY_ECONOMICS_ANCHOR_FILES, seedAnimationLibrary } from './channel/seed.ts';
import { addGuideRule, addReviewNote, convertNoteToRule, dismissReviewNote, getEffectiveGuide, listReviewNotes, projectGuide, setProjectChannel, type EffectiveGuide } from './channel/service.ts';
import { planMusicCues } from './music/cues.ts';
import { eligibleTracks, importTrack, tagTrack } from './music/library.ts';
import { PRESENTER_NEVER_PAINTED } from './visual-policy.ts';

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

const PIETER = { key: 'pieter', name: 'Pieter Graanhout', description: 'a plump tulip trader', role: 'composite trader', basis: 'FICTION' as const, costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a round red face and a forked beard' };

describe('channels and style guides', () => {
  it('seeds History & Economics once, with the cartoon style, the tone profile and the two rules', async () => {
    const first = await seedAnimationLibrary(db);
    const again = await seedAnimationLibrary(db);
    expect(first.created).toBe(true);
    expect(again).toEqual({ channelId: first.channelId, created: false, anchorsSet: false });
    expect(await db.channelStyleGuide.count()).toBe(1);
    const g = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    expect(g.version).toBe(1);
    expect(g.content.visualStyle.promptFragment).toBe('simple 2D cartoon, giant round heads, stick-thin arms and legs, dot eyes, flat colours, no shading, wobbly black outline, comedic history web animation');
    expect(g.content.visualStyle.bannedLooks).toEqual(['photoreal', 'oil painting', '3D render']);
    expect(g.content.musicTone).toEqual({ allowedTones: ['serious', 'curious', 'dramatic', 'tense', 'melancholy', 'wonder'], bannedTones: ['playful', 'novelty'], underSpeechDbBelowVoice: 20, betweenSpeechDbBelowVoice: 8, wallToWall: false, holdPerSection: false, levelsAsHeard: false });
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
    // MOCK AI: no vision possible, so the key-out checks alone approve it.
    expect(c).toMatchObject({ channelId, key: 'pieter', basis: 'FICTION', nameLabel: false, status: 'APPROVED', costume: PIETER.costume, features: PIETER.features });
    expect(c.qa).toMatchObject({ status: 'APPROVED', attempts: [{ passed: true, vision: null, keyout: { ok: true } }] });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.prompt).toContain('giant round heads');
    expect(requests[0]!.prompt).toContain('Full body');
    expect(requests[0]!.prompt).toContain('wearing a brown coat');
    expect(requests[0]!.prompt).toContain('plain pure white background');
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
    expect(req.prompt).toContain('same character as the first reference image, same face, same facial hair and hair');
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
    const look = { costume: 'a paint-stained smock and a flat cap', features: 'a stocky build' };
    await expect(cast.ensureCharacter({ key: 'rembrandt', name: 'Rembrandt van Rijn', description: 'the painter', role: 'painter', basis: 'REAL_LABELLED', ...look })).rejects.toThrow(/generic figure/);
    const { item } = await cast.ensureCharacter({ key: 'rembrandt', name: 'Rembrandt van Rijn', description: 'Rembrandt with his beret', role: 'painter', basis: 'REAL_LABELLED', genericFigure: 'a 17th-century Dutch painter in a dark smock', ...look });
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

/** A scripted vision model: answers the asset QA from a queue of verdicts (the last repeats), records what it was shown. */
class ScriptedVision implements AIProvider {
  readonly info = { kind: 'AI' as const, name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS' as const, usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: 5e-6 }] };
  seen: { task: string; labels: string[]; model: string | undefined }[] = [];
  constructor(public verdicts: Partial<CastQaVision>[]) {}
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.seen.push({ task: req.task, labels: (req.messages[0]?.images ?? []).map((i) => i.label ?? ''), model: req.model });
    const v = this.verdicts.length > 1 ? this.verdicts.shift()! : this.verdicts[0]!;
    const pass: CastQaVision = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, issues: [] };
    return { object: req.schema.parse({ ...pass, ...v }), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 5000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

describe('Revision 2: style anchors, asset QA, approved-only reuse', () => {
  it('seeds the approved anchors into the library once and sets them on the guide, with the quality rules', async () => {
    const { set } = providers();
    const first = await seedAnimationLibrary(db, set.storage);
    const again = await seedAnimationLibrary(db, set.storage);
    expect(first).toMatchObject({ created: true, anchorsSet: true });
    expect(again).toMatchObject({ created: false, anchorsSet: false });
    const g = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    expect(g.version).toBe(3); // v1 seeded, v2 the quality rules, v3 the anchors
    expect(g.content.rules.map((r) => r.id)).toEqual([...HISTORY_ECONOMICS_SEED_RULES, ...HISTORY_ECONOMICS_QUALITY_RULES].map((r) => r.id));
    const { character, set: setAnchor } = g.content.visualStyle.anchors;
    expect(character).not.toBeNull();
    expect(setAnchor).not.toBeNull();
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: character! } });
    expect(asset).toMatchObject({ channelId: first.channelId, projectId: null, kind: 'IMAGE', mimeType: 'image/png' });
    expect(Buffer.from(await set.storage.get(asset.storageKey)).equals(await readFile(HISTORY_ECONOMICS_ANCHOR_FILES.character))).toBe(true);
    expect(await db.mediaAsset.count({ where: { channelId: first.channelId } })).toBe(2);
  });

  it('passes the anchors as references to every generation and checks each picture with the vision model', async () => {
    const { set, requests } = providers();
    await seedAnimationLibrary(db, set.storage);
    const ai = new ScriptedVision([{}]);
    const cast = await CastLibrary.forChannel({ db, providers: { ...set, ai }, qaModel: 'cheap-vision', period: 'Haarlem, 1637' }, HISTORY_ECONOMICS_CHANNEL.slug);
    const anchors = (await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug)).content.visualStyle.anchors;
    const bytesOf = async (id: string) => Buffer.from(await set.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id } })).storageKey));
    const { item: c } = await cast.ensureCharacter(PIETER);
    expect(c.status).toBe('APPROVED');
    expect(requests[0]!.prompt.startsWith('in exactly the same cartoon drawing style as the reference image:')).toBe(true);
    expect(Buffer.from(requests[0]!.referenceImages![0] as Uint8Array).equals(await bytesOf(anchors.character!))).toBe(true);
    await cast.ensurePose(c.id, 'point');
    expect(requests[1]!.referenceImages).toHaveLength(2); // the base first, then the anchor
    expect(Buffer.from(requests[1]!.referenceImages![1] as Uint8Array).equals(await bytesOf(anchors.character!))).toBe(true);
    await cast.ensureProp({ key: 'bulb', name: 'Bulb', description: 'a single striped tulip bulb' });
    expect(requests[2]!.referenceImages).toHaveLength(1);
    await cast.ensureSet({ key: 'tavern', name: 'Tavern', description: 'a 1630s Dutch tavern interior at night' });
    expect(Buffer.from(requests[3]!.referenceImages![0] as Uint8Array).equals(await bytesOf(anchors.set!))).toBe(true);
    expect(requests[3]!.prompt).not.toMatch(/night/);
    // One vision check per picture, on the cheap model, with the anchor beside the candidate (and the keyed sprite).
    expect(ai.seen.map((x) => x.task)).toEqual(['animation.cast-qa', 'animation.cast-qa', 'animation.cast-qa', 'animation.cast-qa']);
    expect(ai.seen[0]).toEqual({ task: 'animation.cast-qa', labels: ['STYLE ANCHOR', 'CANDIDATE', 'KEYED SPRITE'], model: 'cheap-vision' });
    expect(ai.seen[3]!.labels).toEqual(['STYLE ANCHOR', 'CANDIDATE']);
    expect(await db.providerCall.count({ where: { operation: 'generateObject' } })).toBe(4);
  });

  it('regenerates a picture that fails the vision check with a new seed, then rejects it after two regenerations', async () => {
    const { set, requests } = providers();
    await seedAnimationLibrary(db, set.storage);
    const ai = new ScriptedVision([{ singleFigure: false, issues: ['three heads on one body'] }, {}]);
    const cast = await CastLibrary.forChannel({ db, providers: { ...set, ai } }, HISTORY_ECONOMICS_CHANNEL.slug);
    const made = await cast.ensureCharacter(PIETER);
    expect(made.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(2);
    expect(requests[1]!.seed).not.toBe(requests[0]!.seed);
    expect(made.qa!.attempts.map((a) => a.passed)).toEqual([false, true]);
    expect(made.qa!.attempts[0]!.reasons).toEqual(['not a single figure', 'three heads on one body']);

    ai.verdicts = [{ singleFigure: false, issues: ['two people merged into one body'] }];
    const bad = await cast.ensureCharacter({ ...PIETER, key: 'bare' });
    expect(bad.item.status).toBe('REJECTED');
    expect(bad.qa!.attempts).toHaveLength(3);
    expect(requests).toHaveLength(5);
    // Not painted again under the same guide: staging avoids it.
    await expect(cast.ensureCharacter({ ...PIETER, key: 'bare' })).rejects.toBeInstanceOf(CastRejectedError);
    expect(requests).toHaveLength(5);
  });

  it('History & Economics: a set the QA rejected is never painted again under the same guide, by ensureSetAgain either (its scene borrows a set, as before)', async () => {
    const { set, requests } = providers();
    await seedAnimationLibrary(db, set.storage);
    const ai = new ScriptedVision([{ singleFigure: false, issues: ['two porters stand on the quay'] }]);
    const cast = await CastLibrary.forChannel({ db, providers: { ...set, ai } }, HISTORY_ECONOMICS_CHANNEL.slug);
    const STUDY = { key: 'study', name: 'Study', description: "a physician's study with a desk and shelves of jars" };
    // The one bounded round every item gets: three attempts, the second and third told what the one before was rejected for.
    const first = await cast.ensureSetAgain(STUDY);
    expect(first.item.status).toBe('REJECTED');
    expect(first.qa!.attempts).toHaveLength(3);
    expect(requests).toHaveLength(3);
    for (const r of requests.slice(1)) expect(r.prompt).toContain('The previous attempt was rejected because: has people in it; two porters stand on the quay. Avoid that this time');
    // After that it is refused, with its reasons, and nothing more is painted or paid for: by either method, however often.
    for (const again of [() => cast.ensureSetAgain(STUDY), () => cast.ensureSet(STUDY), () => cast.ensureSetAgain(STUDY)]) {
      await expect(again()).rejects.toMatchObject({ name: 'CastRejectedError', reasons: ['has people in it', 'two porters stand on the quay'] });
    }
    expect(requests).toHaveLength(3);
    expect(await db.castSet.findFirstOrThrow({ where: { key: 'study' } })).toMatchObject({ id: first.item.id, status: 'REJECTED' });
  });

  it('reuses only APPROVED items: a retired one is regenerated in place (same row) and its poses retired', async () => {
    const { set, requests } = providers();
    await seedAnimationLibrary(db, set.storage);
    const cast = await CastLibrary.forChannel({ db, providers: set }, HISTORY_ECONOMICS_CHANNEL.slug);
    const { item: c } = await cast.ensureCharacter(PIETER);
    const { item: pose } = await cast.ensurePose(c.id, 'point');
    expect((await cast.ensureCharacter(PIETER)).created).toBe(false);
    await db.castCharacter.update({ where: { id: c.id }, data: { status: 'RETIRED' } });
    const again = await cast.ensureCharacter(PIETER);
    expect(again.created).toBe(true);
    expect(again.item.id).toBe(c.id);
    expect(again.item.baseAssetId).not.toBe(c.baseAssetId);
    expect((await db.castPose.findUniqueOrThrow({ where: { id: pose.id } })).status).toBe('RETIRED');
    expect(requests).toHaveLength(3);
  });

  it('asks the budget before every paid call', async () => {
    const { set, requests } = providers();
    await seedAnimationLibrary(db, set.storage);
    const cast = await CastLibrary.forChannel({ db, providers: set, budget: async () => false }, HISTORY_ECONOMICS_CHANNEL.slug);
    await expect(cast.ensureProp({ key: 'bulb', name: 'Bulb', description: 'a bulb' })).rejects.toThrow(/ceiling/);
    expect(requests).toHaveLength(0);
  });
});

/**
 * The last line of defence for the presenter (SW-006): whatever reaches the
 * cast library, it never paints the channel's presenter (by its key, its
 * name or an alias) nor a pose of it, and nothing is spent or stored.
 */
describe("the channel's presenter in the cast library", () => {
  it('is never painted, by key or by name, nor posed; anyone else is painted as before', async () => {
    const { channelId } = await seedAnimationLibrary(db);
    const { set, requests } = providers();
    const he = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    // A guide version of this channel whose profile has a presenter.
    const withPresenter: EffectiveGuide = { ...he, content: { ...he.content, profile: ChannelProfile.parse(SAY_WHAT_PROFILE_V1) } };
    const cast = await CastLibrary.forChannel({ db, providers: set, guide: withPresenter }, HISTORY_ECONOMICS_CHANNEL.slug);
    const host = { key: 'say-what-presenter', name: 'Host', description: 'a retro television presenter', role: 'host', basis: 'FICTION' as const, costume: 'a yellow hoodie', features: 'a white screen for a face' };

    await expect(cast.ensureCharacter(host)).rejects.toBeInstanceOf(CastPresenterError);
    await expect(cast.ensureCharacter({ ...host, key: 'host', name: 'The Say What? presenter' })).rejects.toThrow(PRESENTER_NEVER_PAINTED);
    await expect(cast.ensureCharacter({ ...host, key: 'the-say-what-mascot' }, { force: true })).rejects.toBeInstanceOf(CastPresenterError);
    expect(requests).toHaveLength(0);
    expect(await db.castCharacter.count({ where: { channelId } })).toBe(0);

    // A drawing already under its key (a look-alike painted before, or its master): no pose of it is painted.
    const drawn = await (await CastLibrary.forChannel({ db, providers: set }, HISTORY_ECONOMICS_CHANNEL.slug)).ensureCharacter(host);
    const painted = requests.length;
    await expect(cast.ensurePose(drawn.item.id, 'shrug')).rejects.toBeInstanceOf(CastPresenterError);
    expect(requests).toHaveLength(painted);
    expect(await db.castPose.count({ where: { characterId: drawn.item.id } })).toBe(0);

    expect((await cast.ensureCharacter(PIETER)).created).toBe(true);
    expect(requests).toHaveLength(painted + 1);

    // A story's own key is read without its tag (KI-895): a presenter whose key is one word is the presenter still
    // under any story's tag, whatever name the request gives; a key that only ends like a word is nobody's tag.
    const base = ChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    const oneWord: EffectiveGuide = { ...he, content: { ...he.content, profile: { ...base, identity: { ...base.identity, presenter: { ...base.identity.presenter!, castKey: 'mascot', aliases: [] } } } } };
    const short = await CastLibrary.forChannel({ db, providers: set, guide: oneWord }, HISTORY_ECONOMICS_CHANNEL.slug);
    const before = requests.length;
    await expect(short.ensureCharacter({ ...host, key: 'mascot-s1a2b3c', name: 'A helper' })).rejects.toBeInstanceOf(CastPresenterError);
    await expect(short.ensureCharacter({ ...host, key: 'mascot', name: 'A helper' })).rejects.toBeInstanceOf(CastPresenterError);
    expect(requests).toHaveLength(before);
    expect((await short.ensureCharacter({ ...PIETER, key: 'mascot-keeper' })).created).toBe(true);
  });
});

/**
 * The channel's image model (its profile's production.imageModel) is the
 * model every picture is asked for. A real image provider that has no price
 * for it paints nothing: a call without a price could pass any ceiling
 * unseen (the ledger would book it at $0). MOCK pictures are unchanged.
 */
describe("the channel's image model in the cast library", () => {
  it('asks every picture of the model; a real provider without a price for it is never called', async () => {
    const { channelId } = await seedAnimationLibrary(db);
    const he = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const withModel = (imageModel: string | null): EffectiveGuide => ({ ...he, content: { ...he.content, profile: ChannelProfile.parse({ ...he.content.profile, production: { ...he.content.profile.production, imageModel } }) } });

    // MOCK pictures: the request names the channel's model, priced at $0 as before.
    const { set, requests } = providers();
    const asked: (number | null)[] = [];
    const lib = await CastLibrary.forChannel({ db, providers: set, guide: withModel('channel-image-model'), budget: async (_slot, usd) => (asked.push(usd), true) }, HISTORY_ECONOMICS_CHANNEL.slug);
    const made = await lib.ensureCharacter(PIETER);
    expect(made.created).toBe(true);
    expect(requests.map((r) => r.model)).toEqual(['channel-image-model']);
    expect(asked).toEqual([0]);

    // A real image provider with a price for its default model only.
    let painted = 0;
    const real = {
      ...set.image,
      info: { kind: 'IMAGE' as const, name: 'priced-image', mock: false, rates: [{ provider: 'priced-image', model: 'priced-model', unit: 'IMAGES' as const, usdPerUnit: 0.004 }] },
      defaults: { model: 'priced-model' },
      estimateCostUsd: (r: { width: number; height: number; model?: string }) => ((r.model ?? 'priced-model') === 'priced-model' ? { usd: 0.003, source: 'test price' } : { usd: null, source: 'no price (test)' }),
      generate: async () => {
        painted++;
        throw new Error('never called in this test');
      },
    };
    const calls = await db.providerCall.count({ where: { kind: 'IMAGE' } });
    const unpriced = await CastLibrary.forChannel({ db, providers: { ...set, image: real }, guide: withModel('unpriced-model'), budget: async () => true }, HISTORY_ECONOMICS_CHANNEL.slug);
    const other = { ...PIETER, key: 'jan', name: 'Jan Steen' };
    await expect(unpriced.ensureCharacter(other)).rejects.toBeInstanceOf(CastUnpricedError);
    await expect(unpriced.ensureCharacter(other)).rejects.toThrow(/the image model "unpriced-model" has no price \(no price \(test\)\)/);
    // Outside a job too (no budget hook): fail closed.
    const bare = await CastLibrary.forChannel({ db, providers: { ...set, image: real }, guide: withModel('unpriced-model') }, HISTORY_ECONOMICS_CHANNEL.slug);
    await expect(bare.ensureCharacter(other)).rejects.toBeInstanceOf(CastUnpricedError);
    expect(painted).toBe(0);
    expect(await db.providerCall.count({ where: { kind: 'IMAGE' } })).toBe(calls);
    expect(await db.castCharacter.count({ where: { channelId, key: 'jan' } })).toBe(0);
  });
});
