import { randomUUID } from 'node:crypto';
import type { Prisma } from '@docengine/database';
import { ALL_MOCK, MockAIProvider, ProviderError, createProviders, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { seedEpisodeFrame, type EpisodeFrameFixture } from '../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { EPISODE_PACKAGE_TASK, Packager } from './packaging.ts';

/**
 * KI-989: what an episode's package says to the public, and its one paid call. MOCK providers only: the Packager's
 * answers are scripted and nothing is sent anywhere.
 */
const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const uid = () => randomUUID().slice(0, 8);

const ANSWER = {
  titles: [
    { text: 'The town that lived 41 days backwards', claimKeys: ['S1:C002'] },
    { text: 'Who kept the Saltrock light burning?', claimKeys: ['S2:C001'] },
  ],
  lead: 'True stories of things that refused to behave.',
  summary: 'A clock that ran backwards and a lighthouse that stayed lit.',
  thumbnails: [{ layout: 'subject-dominant', text: '19 NIGHTS ALONE', claimKeys: ['S2:C001'], story: 'S2', mascotPose: null }],
  tags: ['true stories'],
  notes: [],
};
/** An answer whose options all cite a claim the episode never says: the run asks for a repair. */
const DISHONEST = { ...ANSWER, titles: [{ text: 'The keeper who vanished in 1911', claimKeys: ['S2:C099'] }] };

const CUT_OFF = () => new ProviderError('fake-ai', `${EPISODE_PACKAGE_TASK}: output truncated at max_tokens=12000 (test)`, false);

/** The Packager's model, scripted: each call takes the next step (an answer, or an error). */
class Scripted extends MockAIProvider {
  readonly asked: { effort: string | undefined; maxTokens: number | undefined }[] = [];
  constructor(private readonly steps: (typeof ANSWER | Error)[]) {
    super({});
  }
  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task !== EPISODE_PACKAGE_TASK) return super.generateObject(req);
    this.asked.push({ effort: req.effort, maxTokens: req.maxTokens });
    const step = this.steps.shift();
    if (!step) throw new Error('The test scripted no more answers of the Packager');
    if (step instanceof Error) throw step;
    return new MockAIProvider({ [req.task]: step }).generateObject(req);
  }
}

const packager = (...steps: (typeof ANSWER | Error)[]) => {
  const ai = new Scripted(steps);
  return { ai, packager: new Packager({ db, providers: { ...createProviders(ALL_MOCK), ai } }) };
};

async function asset(projectId: string, metadata: unknown = {}) {
  return db.mediaAsset.create({ data: { projectId, kind: 'RENDER', storageKey: `test/${randomUUID()}`, mimeType: 'video/mp4', isMock: true, metadata: json(metadata) } });
}

async function track(title: string, attribution: string | null) {
  const file = await db.mediaAsset.create({ data: { kind: 'MUSIC', storageKey: `test/${randomUUID()}.mp3`, mimeType: 'audio/mpeg', isMock: true } });
  return db.musicTrack.create({ data: { source: 'OTHER', title, licence: 'A test licence', attribution, tones: [], energy: 2, instrumentation: [], durationMs: 60_000, assetId: file.id } });
}

/** An episode of two stories with its cut READY. */
async function readyEpisode() {
  const frame = await seedEpisodeFrame(db, { stories: 2 });
  const master = await asset(frame.frameProjectId);
  const cut = await db.episodeCut.create({ data: { episodeId: frame.episodeId, version: 1, orderVersion: 1, status: 'READY', manifest: {}, manifestHash: `test-${uid()}`, assetId: master.id, chapters: [], durationMs: 20 * 60_000 } });
  return { frame, cut };
}

const segment = (frame: EpisodeFrameFixture, segmentKey: string) => ({ episodeId_orderVersion_segmentKey: { episodeId: frame.episodeId, orderVersion: 1, segmentKey } });
const descriptionOf = async (id: string) => (await db.videoPackage.findUniqueOrThrow({ where: { id } })).description;
const callsOf = (projectId: string) => db.providerCall.findMany({ where: { projectId, request: { path: ['task'], equals: EPISODE_PACKAGE_TASK } }, orderBy: { startedAt: 'asc' } });

describe("an episode's public description (KI-989)", () => {
  it('credits a track heard only in the presenter’s parts, and says when a credit could not be looked up', async () => {
    const { frame, cut } = await readyEpisode();
    const inStory = 'Clair de lune by Test Player (test licence)';
    const [intro, silent] = [await track('Sunrise', 'Sunrise by Test Orchestra (test licence)'), await track('Room tone', null)];
    const story = frame.stories[0]!;
    const board = await db.storyboard.create({ data: { projectId: story.projectId, scriptId: story.scriptId, version: 1, status: 'APPROVED', scope: 'FULL' } });
    const render = await db.animationRender.create({ data: { projectId: story.projectId, storyboardId: board.id, storyboardVersion: 1, voiceAssemblyId: story.voiceAssemblyId, status: 'SUCCEEDED', maxCostUsd: 3, report: json({ music: { attributions: [inStory] } }) } });
    await db.episodeSegment.update({ where: segment(frame, 'S1'), data: { animationRenderId: render.id } });
    const gone = randomUUID();
    const part = (...trackIds: string[]) => ({ report: { music: { cues: trackIds.map((trackId) => ({ trackId, startMs: 0, endMs: 4000, role: 'sting', tone: 'WONDER' })) } } });
    for (const [key, ids] of [['INTRO', [intro.id]], ['T1', [intro.id, silent.id]], ['CONCLUSION', [gone, 'no-uuid']]] as const) {
      await db.episodeSegment.update({ where: segment(frame, key), data: { assetId: (await asset(frame.frameProjectId, part(...ids))).id } });
    }
    const pkg = await packager(ANSWER).packager.packageEpisode(frame.episodeId, cut.id);
    const description = await descriptionOf(pkg.id);
    // The story's credit, then the presenter's, once each; a track whose licence asks for no credit has no line.
    expect(description).toContain(`Music\n- ${inStory}\n- Sunrise by Test Orchestra (test licence)\n\n`);
    expect(description.match(/Sunrise by/g)).toHaveLength(1);
    expect(description).not.toContain('Room tone');
    expect(pkg.notes[0]).toBe('The credit of some of the music could not be looked up: 2 tracks are no longer in the music library. Check what the music’s licence asks for before you publish.');
  });

  it('names the better pages of a story, not the first ones cited', async () => {
    const { frame, cut } = await readyEpisode();
    const { projectId, dossierId } = frame.stories[0]!;
    const page = (title: string, sourceType: 'GENERAL_WEB' | 'ACADEMIC', at: string, claimId: string) =>
      db.source.create({ data: { projectId, sourceType, title, url: `https://example.org/${uid()}`, citation: title, retrievalStatus: 'RETRIEVED', createdAt: new Date(at), citations: { create: [{ claimId, stance: 'SUPPORTS', quote: 'q', quoteVerified: true }] } } });
    const [told] = await db.researchClaim.findMany({ where: { dossierId, verdict: 'ESTABLISHED' }, take: 1 });
    const myth = await db.researchClaim.create({ data: { dossierId, claimKey: 'C090', importance: 'SUPPORTING', statement: 'A tale (test).', claimType: 'EVENT', verdict: 'MYTH', confidence: 'HIGH', sortOrder: 90 } });
    await page('Ten Creepy Clocks You Will Not Believe', 'GENERAL_WEB', '2001-01-01T00:00:00Z', myth.id);
    await page('A blog about clocks', 'GENERAL_WEB', '2001-01-02T00:00:00Z', told!.id);
    await page('The Journal of Clocks', 'ACADEMIC', '2099-01-01T00:00:00Z', told!.id);
    const pkg = await packager(ANSWER).packager.packageEpisode(frame.episodeId, cut.id);
    const description = await descriptionOf(pkg.id);
    expect(description).toContain('The Journal of Clocks: https://example.org/');
    expect(description).toContain('A blog about clocks');
    expect(description.indexOf('The Journal of Clocks')).toBeLessThan(description.indexOf('A blog about clocks'));
    expect(description).not.toContain('Creepy Clocks');
  });
});

describe("the Packager's answer, cut off at its limit (KI-989)", () => {
  it('is asked once more with less thinking, and that answer is the package', async () => {
    const { frame, cut } = await readyEpisode();
    const run = packager(CUT_OFF(), ANSWER);
    const pkg = await run.packager.packageEpisode(frame.episodeId, cut.id);
    expect(pkg.titles).toEqual(ANSWER.titles.map((t) => t.text));
    expect(run.ai.asked).toEqual([{ effort: 'medium', maxTokens: 12_000 }, { effort: 'low', maxTokens: 12_000 }]);
    // Both are in the ledger, the lost one too.
    expect((await callsOf(frame.frameProjectId)).map((c) => [c.status, (c.request as { effort: string }).effort])).toEqual([['FAILED', 'medium'], ['SUCCEEDED', 'low']]);
  });

  it('is asked once more only: cut off twice, the run fails as it did, and a repair is not asked again', async () => {
    const twice = await readyEpisode();
    const run = packager(CUT_OFF(), CUT_OFF(), ANSWER);
    await expect(run.packager.packageEpisode(twice.frame.episodeId, twice.cut.id)).rejects.toThrow(/output truncated/);
    expect(run.ai.asked).toHaveLength(2);
    expect(await db.videoPackage.count({ where: { episodeCutId: twice.cut.id } })).toBe(0);

    // The first answer was asked twice already, so a repair that is cut off is noted, as any repair that fails is.
    const repair = await readyEpisode();
    const second = packager(CUT_OFF(), DISHONEST, CUT_OFF(), ANSWER);
    const pkg = await second.packager.packageEpisode(repair.frame.episodeId, repair.cut.id);
    expect(second.ai.asked).toHaveLength(3);
    expect(pkg.notes.join(' ')).toMatch(/The repair call could not run \(.*output truncated/);

    // A repair cut off for the first time is asked again; it needs no new claim on the cut, which this run holds.
    const late = await readyEpisode();
    const third = packager(DISHONEST, CUT_OFF(), ANSWER);
    expect((await third.packager.packageEpisode(late.frame.episodeId, late.cut.id)).titles).toEqual(ANSWER.titles.map((t) => t.text));
    expect(third.ai.asked.map((a) => a.effort)).toEqual(['medium', 'medium', 'low']);
  });

  it('asks nothing again for another failure', async () => {
    const { frame, cut } = await readyEpisode();
    const run = packager(new ProviderError('fake-ai', 'overloaded (test)', true), ANSWER);
    await expect(run.packager.packageEpisode(frame.episodeId, cut.id)).rejects.toThrow(/overloaded/);
    expect(run.ai.asked).toHaveLength(1);
  });
});
