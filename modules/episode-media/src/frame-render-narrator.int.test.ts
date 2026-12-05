import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RenderSpec, decodeMouthLevels, narratorTally, type RenderNarrator } from '@docengine/core';
import { specFrames } from '@docengine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { clipSourceOf } from './cold-open.ts';
import { FRAME_PUBLIC, FRAME_RENDER_VERSION, NARRATED_FRAME_RENDER_VERSION, UNNARRATED_FRAME_RENDER_VERSION } from './presenter-spec.ts';
import { TEST_NARRATOR, footagePath, narrateStoryRender, renderFrame, seedEpisodeMedia, setFrameNarrator, type EpisodeMediaFixture } from './testing.ts';

/**
 * The narrator on screen (SW-024) in EPISODE_FRAME_RENDER, on mock providers, a scripted renderer that checks the
 * public files and encodes a test pattern, a real database and ffmpeg. The channel is given a narrator in this test
 * only (setFrameNarrator), and the members' renders are made into ones rendered with him (narrateStoryRender): S1
 * shows him over the whole story, S2 only over its payoff, which the cold open never cuts from.
 */

const db = useTestDatabase();
const CONNECTIVE = ['COLD_OPEN', 'INTRO', 'T1', 'CONCLUSION'];

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function setup(): Promise<EpisodeMediaFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'episode-frame-narrator-'));
  dirs.push(dir);
  return seedEpisodeMedia(db, { dir });
}

const segmentsOf = async (s: EpisodeMediaFixture) =>
  Object.fromEntries((await db.episodeSegment.findMany({ where: { episodeId: s.frame.episodeId, orderVersion: s.frame.orderVersion } })).map((x) => [x.segmentKey, x] as const));

const reportOf = async (assetId: string) => (await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).metadata as { report: Record<string, unknown> };

const coldClips = (s: EpisodeMediaFixture) => db.mediaAsset.findMany({ where: { projectId: s.frame.frameProjectId, kind: 'VIDEO_CLIP', metadata: { path: ['role'], equals: 'cold-open-clip' } }, orderBy: { createdAt: 'asc' } });

type ClipMeta = { renderId: string; storyKey: string; inMs: number; outMs: number; clean?: boolean; frameRange?: [number, number] };

describe('the narrator on screen in the frame render (a narrator in the profile and the members, in this test only)', () => {
  it('re-renders only the cold open: his clips rendered again without him, the other cut as before, the channel’s narrator over them', { timeout: 120_000 }, async () => {
    const s = await setup();

    // ── Without a narrator: every segment as before, hashed and reported with episode-frame.2.
    const first = await renderFrame(db, s);
    expect(first.status, first.error ?? '').toBe('SUCCEEDED');
    expect(first.result).toMatchObject({ rendered: CONNECTIVE });
    expect(s.renderer.specs.every((x) => x.narrator === undefined)).toBe(true);
    expect(s.renderer.options.every((x) => x.frameRange === null)).toBe(true);
    const before = await segmentsOf(s);
    for (const key of CONNECTIVE) expect((await reportOf(before[key]!.assetId!)).report.frameRenderVersion, key).toBe(UNNARRATED_FRAME_RENDER_VERSION);
    const cut = (await coldClips(s)).map((c) => c.metadata as ClipMeta);
    expect(cut.map((c) => c.storyKey).sort()).toEqual(['S1', 'S2']);
    expect(cut.some((c) => c.clean)).toBe(false);

    // ── The channel and its members with him: S1 over its whole length, S2 over its payoff only.
    await setFrameNarrator(db, s.frame.frameProjectId, TEST_NARRATOR);
    const s1 = s.renders.S1!;
    const s2 = s.renders.S2!;
    const s1Spec = await narrateStoryRender(db, s1, { key: 'S1', windows: [{ fromMs: 0, toMs: s1.durationMs }] });
    const payoff = s2.scenes.find((x) => x.shotKey === 'SH005')!.startMs;
    await narrateStoryRender(db, s2, { key: 'S2', windows: [{ fromMs: payoff, toMs: s2.durationMs }] });

    const second = await renderFrame(db, s);
    expect(second.status, second.error ?? '').toBe('SUCCEEDED');
    // Only the cold open changes: the other segments keep their hash and version (episode-frame.2) and are not rendered again.
    expect(second.result).toMatchObject({ rendered: ['COLD_OPEN'], skipped: ['INTRO', 'T1', 'CONCLUSION'] });
    const after = await segmentsOf(s);
    for (const key of ['INTRO', 'T1', 'CONCLUSION']) expect(after[key]!.inputHash, key).toBe(before[key]!.inputHash);
    expect(after.COLD_OPEN!.inputHash).not.toBe(before.COLD_OPEN!.inputHash);

    // The clean render: S1's stored spec without `narrator`, frames a..b only, in a public directory rebuilt from its report's publicFiles.
    expect(s.renderer.specs).toHaveLength(CONNECTIVE.length + 2);
    const clean = s.renderer.specs[4]!;
    const cleanOptions = s.renderer.options[4]!;
    const { narrator: _narrator, ...withoutHim } = s1Spec;
    expect(clean).toEqual(withoutHim);
    expect(clean.narrator).toBeUndefined();
    expect(cleanOptions.publicDir).toMatch(new RegExp(`/members/${s1.renderId}$`));
    expect(cleanOptions.files).toEqual([footagePath('S1')]);
    const clips = (await coldClips(s)).map((c) => c.metadata as ClipMeta);
    const s1Clean = clips.find((c) => c.clean)!;
    expect(clips.filter((c) => c.clean)).toHaveLength(1);
    expect(s1Clean).toMatchObject({ renderId: s1.renderId, storyKey: 'S1' });
    expect(clipSourceOf(s1Clean, { windows: [{ fromMs: 0, toMs: s1.durationMs }] })).toEqual({ kind: 'clean', frameRange: cleanOptions.frameRange });
    expect(s1Clean.frameRange).toEqual(cleanOptions.frameRange);
    expect(s1Clean.frameRange![1] - s1Clean.frameRange![0] + 1).toBe(Math.round(((s1Clean.outMs - s1Clean.inMs) * 30) / 1000));
    // S2's range misses his windows: its clip is the ffmpeg cut, the one already stored.
    expect(clips.filter((c) => c.storyKey === 'S2')).toEqual([cut.find((c) => c.storyKey === 'S2')]);

    // The cold open: his clips' scenes play the clean clip; the channel's narrator over the clips only, never with the presenter.
    const cold = s.renderer.specs[5]!;
    expect(cold.scenes.at(-1)!.id).toBe('COLD_OPEN-logo');
    const clipScenes = cold.scenes.filter((x) => x.template === 'clip');
    expect(clipScenes.map((x) => (x.params as { video: string }).video)).toEqual([
      FRAME_PUBLIC.clip(`${s1.renderId}-${s1Clean.inMs}-${s1Clean.outMs}-clean`),
      FRAME_PUBLIC.clip(`${s2.renderId}-${cut.find((c) => c.storyKey === 'S2')!.inMs}-${cut.find((c) => c.storyKey === 'S2')!.outMs}`),
    ]);
    // The lower third leaves his corner: the clip template reads the spec's narrator (clip.tsx).
    const narrator = cold.narrator as RenderNarrator;
    expect(narrator).toBeDefined();
    expect(narrator.height).toBe(TEST_NARRATOR.height);
    expect(narrator.windows.length).toBeGreaterThan(0);
    for (const w of narrator.windows) {
      for (const p of cold.scenes.filter((x) => x.template === 'presenter')) expect(w.fromMs < p.endMs && w.toMs > p.startMs, `${p.id} meets a window`).toBe(false);
    }
    expect(decodeMouthLevels(narrator.mouth.levels)).toHaveLength(specFrames(cold));
    expect(RenderSpec.safeParse(cold).success).toBe(true);

    // Its report: FRAME_RENDER_VERSION (his cold open), the clean clip and how long it took, his windows and time on screen.
    const report = (await reportOf(after.COLD_OPEN!.assetId!)).report as {
      frameRenderVersion: string;
      cleanClips: { renderId: string; frames: number; renderMs: number; frameRange: [number, number] }[];
      narrator: { height: number; windows: unknown[]; onMs: number; coverage: number; mouthOffFrames: number };
    };
    expect(report.frameRenderVersion).toBe(FRAME_RENDER_VERSION);
    expect(report.cleanClips).toEqual([expect.objectContaining({ renderId: s1.renderId, frameRange: s1Clean.frameRange, frames: s1Clean.frameRange![1] - s1Clean.frameRange![0] + 1 })]);
    expect(report.narrator).toMatchObject({ height: TEST_NARRATOR.height, windows: narrator.windows, onMs: narratorTally(narrator.windows, cold.durationMs).onMs });
    expect(report.narrator.mouthOffFrames).toBe(0);

    // ── A third run, nothing changed: nothing is rendered, the clean clip is reused.
    const third = await renderFrame(db, s);
    expect(third.status, third.error ?? '').toBe('SUCCEEDED');
    expect(third.result).toMatchObject({ rendered: [], skipped: CONNECTIVE });
    expect(s.renderer.specs).toHaveLength(CONNECTIVE.length + 2);

    // ── Without him again (the profile's narrator removed): the cold open goes back to episode-frame.2's hash.
    await setFrameNarrator(db, s.frame.frameProjectId, null);
    await narrateStoryRender(db, s1, { key: 'S1', windows: [] });
    const fourth = await renderFrame(db, s);
    expect(fourth.status, fourth.error ?? '').toBe('SUCCEEDED');
    expect(fourth.result).toMatchObject({ rendered: ['COLD_OPEN'] });
    expect((await segmentsOf(s)).COLD_OPEN!.inputHash).toBe(before.COLD_OPEN!.inputHash);
    expect(s.renderer.specs.at(-1)!.narrator).toBeUndefined();
  });

  it('renders a transition’s still again without the story’s narrator where he stands in it', { timeout: 90_000 }, async () => {
    const s = await setup();
    const s2 = s.renders.S2!;
    // He stands in S2's first shot, where T1's still is taken (its middle: 1 s).
    const first = s2.scenes[0]!;
    await narrateStoryRender(db, s2, { key: 'S2', windows: [{ fromMs: first.startMs, toMs: first.endMs }] });
    const job = await renderFrame(db, s);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const done = await segmentsOf(s);
    const still = await db.mediaAsset.findFirstOrThrow({ where: { projectId: s.frame.frameProjectId, kind: 'IMAGE', metadata: { path: ['role'], equals: 'transition-still' } } });
    expect(still.metadata).toMatchObject({ renderId: s2.renderId, atMs: 1_000, storyKey: 'S2', clean: true, frameRange: [30, 30] });
    // The one frame, from S2's spec without him, in S2's rebuilt public directory.
    const i = s.renderer.options.findIndex((o) => o.frameRange?.[0] === 30 && o.frameRange[1] === 30 && o.publicDir?.endsWith(`/members/${s2.renderId}`));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(s.renderer.specs[i]!.narrator).toBeUndefined();
    expect(s.renderer.options[i]!.files).toEqual([footagePath('S2')]);
    // T1 is episode-frame.3 (a still rendered again without him; SCENE-2 leaves it as it was) and says so; the intro and the conclusion are untouched (episode-frame.2).
    const t1 = (await reportOf(done.T1!.assetId!)).report;
    expect(t1).toMatchObject({ frameRenderVersion: NARRATED_FRAME_RENDER_VERSION, cleanStill: { renderId: s2.renderId, atMs: 1_000, frameRange: [30, 30], frames: 1 } });
    for (const key of ['INTRO', 'CONCLUSION']) expect((await reportOf(done[key]!.assetId!)).report.frameRenderVersion, key).toBe(UNNARRATED_FRAME_RENDER_VERSION);
    // The presenter's own spec is unchanged: no narrator in a transition.
    expect(s.renderer.specs.find((x) => x.scenes[0]!.id === 'T1')!.narrator).toBeUndefined();
  });

  it('refuses a clip under a member’s narrator when the member’s report lists no public files to render it again from', { timeout: 90_000 }, async () => {
    const s = await setup();
    const s1 = s.renders.S1!;
    await narrateStoryRender(db, s1, { key: 'S1', windows: [{ fromMs: 0, toMs: s1.durationMs }], publicFiles: null });
    const job = await renderFrame(db, s);
    expect(job).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(job.error).toContain(`S1's render ${s1.renderId} shows the narrator where the cold open cuts it, but its report lists no public files`);
    // Nothing was rendered from it.
    expect(s.renderer.options.some((o) => o.frameRange !== null)).toBe(false);
  });
});
