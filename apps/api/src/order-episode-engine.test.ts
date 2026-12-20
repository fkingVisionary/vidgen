import { boardEpisodeSchema, type BoardEpisode } from '@docengine/core';
import { expect, it } from 'vitest';
import { chapterMarks, episodeSrt, episodeVtt } from '../../studio-episode-tracks.ts';
import { episodeTimeline, episodeTracks, previewJoins } from './order-episode-engine.ts';

const plan: BoardEpisode = {
  minutes: 2, structure: 'anthology', deliveryCaptions: true,
  parts: [33, 67, 20].map((seconds, i) => ({
    seconds, title: 'Story ' + (i + 1), synopsis: 'Private material', narration: 'Here is part ' + (i + 1) + '.',
  })),
};

it('uses the actual engine review frames on either side of each part, in master time', () => {
  expect(episodeTimeline(plan).map(p => p.startMs)).toEqual([0, 33000, 100000]);
  expect(previewJoins(plan)).toEqual([
    { part: 2, cutMs: 33000, beforeMs: 32500, afterMs: 33500 },
    { part: 3, cutMs: 100000, beforeMs: 99500, afterMs: 100500 },
  ]);
  const single = boardEpisodeSchema.parse({ ...plan, structure: 'single', parts: [{ ...plan.parts[0], seconds: 120 }] });
  expect(previewJoins(single)).toEqual([]);
  expect(() => previewJoins({ ...plan, minutes: 1 })).toThrow();
});

it('matches browser chapters and estimated subtitle files, including silence and explicit opt-out', () => {
  const episode = structuredClone(plan);
  delete episode.parts[1]!.narration;
  const board = { episode, speed: 'relaxed' as const };
  const tracks = episodeTracks(board);
  expect(tracks).toEqual({
    chapters: chapterMarks(episode), srt: episodeSrt(episode, board.speed), vtt: episodeVtt(episode, board.speed),
  });
  expect(tracks.srt).toContain('00:01:40,000');
  expect(JSON.stringify(tracks)).not.toContain('Private material');
  delete episode.deliveryCaptions;
  expect(episodeTracks(board)).toMatchObject({ srt: '', vtt: '' });
});
