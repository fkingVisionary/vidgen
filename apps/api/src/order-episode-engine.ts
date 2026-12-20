import { boardEpisodeSchema, type BoardEpisode, type StudioBoard } from '@docengine/core';
import { sampleFrameTimes, segmentTimeline, toSrt, toVtt } from '@docengine/render';
import { chapterMarks, timedCaptions } from '../../studio-episode-tracks.ts';

// The rehearsal encoder runs at 24 fps. Use the assembler's cumulative frame
// clock for both its picture cuts and the approved customer's sidecar files.
export const rehearsalFps = 24;
export function episodeTimeline(episode: BoardEpisode) {
  const plan = boardEpisodeSchema.parse(episode);
  const timeline = segmentTimeline(plan.parts.map((part, i) => ({
    segmentKey: 'part-' + i, role: 'STORY', frames: part.seconds * rehearsalFps,
  })), rehearsalFps);
  return timeline.map(segment => ({ ...segment, role: 'STORY' as const }));
}

// Reuse the engine's continuity sampling positions on the authenticated
// preview. A seek point is a prompt for a human reviewer, never an approval.
export function previewJoins(plan: BoardEpisode) {
  const timeline = episodeTimeline(plan);
  const samples = sampleFrameTimes(timeline, rehearsalFps);
  return timeline.slice(1).flatMap((part, i) => {
    const before = samples.find(row => row.kind === 'before-join' && row.segmentKey === timeline[i]!.segmentKey);
    const after = samples.find(row => row.kind === 'after-join' && row.segmentKey === part.segmentKey);
    if (!before || !after || before.atMs >= part.startMs || after.atMs <= part.startMs) return [];
    return [{ part: i + 2, cutMs: part.startMs, beforeMs: before.atMs, afterMs: after.atMs }];
  });
}

export function episodeTracks(board: Pick<StudioBoard, 'episode' | 'speed'>) {
  const plan = board.episode;
  if (!plan) throw new Error('Missing episode plan.');
  const timeline = episodeTimeline(plan);
  const chapters = chapterMarks(plan, timeline);
  const cues = plan.deliveryCaptions === true ? timedCaptions(plan, board.speed, timeline) : [];
  return { chapters, srt: cues.length ? toSrt(cues) : '', vtt: cues.length ? toVtt(cues) : '' };
}
