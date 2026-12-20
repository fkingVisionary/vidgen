import { describe, expect, it, vi } from 'vitest';
import {
  approve, frameKeys, framesReady, markFrames, newBoard, quote, readBoard, revise, withRuntime, type DraftBoard,
} from './studio-director-data.ts';
import { episodeFromBrief, resizeEpisode } from './studio-runtime.ts';
import { estimateInput } from './studio-quote-check.tsx';

function fixture(): DraftBoard {
  const draft = newBoard('First light | Private detail\nAfter dark | Private second');
  const episode = episodeFromBrief(draft.brief, 30, 'anthology', 2);
  episode.parts[0]!.narration = 'Private voice track.';
  episode.parts[1]!.shot = 'detail';
  episode.parts[1]!.motion = 'push';
  return { ...draft, step: 6, board: { ...draft.board, episode, approved: 6, mode: 'director' } };
}

describe('private visual approval', () => {
  it('sends only timing for the estimate and only one title per frame', () => {
    const draft = fixture();
    const estimate = estimateInput(draft.board.episode!);
    expect(estimate).toEqual({ minutes: 30, structure: 'anthology', parts: [900, 900] });
    const keys = frameKeys(draft);
    expect(keys[0]).toContain('First light');
    expect(keys[0]).not.toMatch(/Private|After dark/);
    expect(keys[1]).not.toMatch(/Private|First light/);
    expect(JSON.parse(keys[1]!)).toMatchObject({ shot: 'detail', motion: 'push' });
  });

  it('requires a current check on every opening for director QA, keeping approval data local', () => {
    const draft = fixture();
    const keys = frameKeys(draft);
    const partial = markFrames(draft, [keys[1]!, keys[1]!, 'invented']);
    expect(framesReady(partial)).toBe(false);
    expect(approve(partial)).toBe(partial);
    const done = approve(markFrames(partial, keys));
    expect(done.board.approved).toBe(7);
    const sent = { ...done, requestId: 'test', customRequest: true };
    const payload = quote(sent, true, 2);
    expect(payload).toBeTruthy();
    expect(JSON.stringify(payload)).not.toContain('"frames"');
    expect(markFrames(sent, keys.slice(1))).toBe(sent);
    expect(markFrames(done, keys.slice(1))).toMatchObject({ requestId: null, board: { approved: 6 } });
    expect(framesReady({ ...draft, board: { ...draft.board, mode: 'auto', approved: 0 } })).toBe(true);
  });

  it('requires frame review on older drafts without invalidating a pending quote retry', () => {
    const draft = fixture();
    const legacy = { ...draft, board: { ...draft.board, approved: 7 }, savedAt: Date.now() };
    vi.stubGlobal('sessionStorage', { getItem: () => JSON.stringify(legacy) });
    try {
      expect(readBoard('old')?.board.approved).toBe(6);
      legacy.requestId = '719778a5-26f3-4d79-8c95-2ef6de54681f';
      expect(readBoard('old')).toEqual(legacy);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reopens only changed visuals while a timing change reopens the whole timeline', () => {
    const draft = fixture();
    const done = approve(markFrames(draft, frameKeys(draft)));
    const board = structuredClone(done.board);
    board.episode!.parts[1]!.motion = 'pan';
    const changed = revise(done, 1, { board });
    expect(changed.frames).toEqual([done.frames![0]]);
    expect(changed.board.approved).toBe(1);
    expect(revise(done, 3, { kit: { ...done.kit, color: '#345678' } }).frames).toEqual([]);
    expect(withRuntime(done, resizeEpisode(board.episode!, 2)).frames).toEqual([]);
    expect(revise(done, 0, { board: { ...done.board, research: 'Private notes' } }).frames).toEqual(done.frames);
    expect(withRuntime(done, undefined).frames).toEqual([]);
  });
});
