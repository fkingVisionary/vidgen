import { episodeScriptLimit, scriptRevisionSchema, type ScriptRevision, type StudioBoard, type StudioKit } from '@docengine/core';
import { useEffect, useMemo, type RefObject } from 'react';
import { episodeCues, scriptStats } from '../../studio-episode-tracks.ts';
import { secondary } from './components/ui.ts';
import { speeds, useBoardAudio } from './studio-board-sound.tsx';
import { sceneTime } from './studio-creator.ts';
import { orderField } from './studio-orders.ts';

export function existingScript(board: StudioBoard, index: number): ScriptRevision {
  const part = board.episode!.parts[index]!;
  return { index, narration: part.narration ?? '', pace: part.pace ?? board.speed };
}

export function checkNarration(board: StudioBoard, draft: ScriptRevision) {
  const part = board.episode!.parts[draft.index]!;
  const narration = draft.narration.trim();
  const parsed = scriptRevisionSchema.safeParse({ ...draft, narration });
  const other = board.episode!.parts.reduce((sum, row, i) => sum + (i === draft.index ? 0 : row.narration?.length ?? 0), 0);
  const remaining = episodeScriptLimit - other - narration.length;
  if (remaining < 0) return { issue: 'Shorten this part by ' + -remaining + ' characters to fit the episode limit.' };
  if (!/[\p{L}\p{N}]/u.test(narration)) return { issue: 'Write the words you want the narrator to say.' };
  if (!parsed.success) return { issue: 'Check the reading pace and paste plain text without special controls.' };
  const stats = scriptStats({ ...part, ...parsed.data }, board.speed);
  if (stats.overSeconds) return { stats, issue: 'Estimated read runs ' + stats.overSeconds + 's over. Trim the script or choose a faster pace.' };
  const unchanged = narration === (part.narration ?? '').trim() && draft.pace === (part.pace ?? board.speed);
  return { stats, input: parsed.data, issue: unchanged ? 'Edit the narration or change the reading pace.' : '' };
}

// The same caption clock as the private track, applied only to this draft.
// The part's start is fixed by the approved timeline, even during a rewrite.
export function draftCues(board: StudioBoard, draft: ScriptRevision, start: number) {
  const part = board.episode!.parts[draft.index]!;
  const cues = episodeCues({ ...board.episode!, parts: [{ ...part, ...draft }] }, board.speed);
  return cues.slice(0, 3).map(cue => ({ text: cue.text, at: start + cue.start }));
}

export function NarrationFields({ board, kit, draft, check, start, player, change }: {
  board: StudioBoard; kit: StudioKit; draft: ScriptRevision; check: ReturnType<typeof checkNarration>;
  start: number; player: RefObject<HTMLVideoElement | null>; change: (next: ScriptRevision) => void;
}) {
  const { play, stop, playing, notice } = useBoardAudio();
  const { stats, input } = check;
  const part = board.episode!.parts[draft.index]!;
  const cues = useMemo(() => input ? draftCues(board, input, start) : [], [board, input, start]);
  useEffect(() => { stop(); }, [draft.index, draft.narration, draft.pace, stop]);
  function listen() {
    if (playing) return stop();
    if (!input) return;
    player.current?.pause();
    // The sound desk uses only an installed English voice. Limit the audition
    // to the opening lines and disable its usual background music and effects.
    const [first, second, third] = board.scenes;
    play({ ...board, speed: input.pace, score: 'quiet', sfx: 'off',
      scenes: [{ ...first, narration: input.narration.slice(0, 700) }, second, third] }, kit, 0, 0);
  }
  return <div className="min-w-0 space-y-3">
    <label className="block font-medium">Revised narration
      <textarea aria-label="Revised narration" className={orderField} rows={5} dir="auto" spellCheck={false}
        autoComplete="off" value={draft.narration} onChange={e => change({ ...draft, narration: e.target.value })} />
    </label>
    <label className="block font-medium">Reading pace
      <select aria-label="Reading pace" className={orderField} value={draft.pace}
        onChange={e => change({ ...draft, pace: e.target.value as ScriptRevision['pace'] })}>
        <option value="relaxed">{speeds.relaxed} · 110 wpm</option>
        <option value="natural">{speeds.natural} · 140 wpm</option>
        <option value="energetic">{speeds.energetic} · 165 wpm</option>
      </select>
    </label>
    <div role="status" className="space-y-1">
      {stats && <p className="font-semibold tabular-nums">{stats.words} / {stats.targetWords} words · {stats.readSeconds}s read · {part.seconds}s slot</p>}
      {check.issue && <p className={stats?.overSeconds ? 'text-red-700' : ''}>{check.issue}</p>}
    </div>
    {!!cues.length && <section className="space-y-2 rounded-xl bg-white p-3" aria-label="Estimated opening cues">
      <h4 className="font-semibold">Estimated opening cues</h4>
      {cues.map(({ at, text }) => <p key={at} className="flex items-baseline gap-3">
        <span className="tabular-nums">{sceneTime(Math.floor(at))}</span><span className="min-w-0 wrap-anywhere" dir="auto">{text}</span>
      </p>)}
      <button type="button" className={secondary + ' min-h-11'} onClick={listen}>
        {playing ? 'Stop audition' : 'Listen on this device'}
      </button>
      <p className="text-xs leading-relaxed">Try up to 10 seconds with an installed English voice. No credit or revision used.</p>
      {notice && <p role="status">{notice}</p>}
    </section>}
    <p>The rehearsal MP4 uses test tones to mark the new cue starts. It contains no spoken narration.</p>
    <p>{board.episode!.deliveryCaptions
      ? 'Your order includes estimated captions. Check the revised words for private details before sending.'
      : 'Caption delivery stays off. You can still review the private script here.'}</p>
  </div>;
}
