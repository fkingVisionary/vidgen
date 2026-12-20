import type { BillingOrder, BoardEpisode, StudioBoard } from '@docengine/core';
import { useEffect, useMemo, useState, type RefObject } from 'react';
import { episodeCues, type EpisodeCue } from '../../studio-episode-tracks.ts';
import { secondary } from './components/ui.ts';
import { orderPath } from './studio-orders.ts';
import { outlinePosition, outlineTime, outlineTimeline } from './studio-episode-player.tsx';

type Player = RefObject<HTMLVideoElement | null>;
type Script = { plan: BoardEpisode; speed: StudioBoard['speed']; player: Player; src: string };

// Find the first cue still to finish. In a gap it is the next seek target,
// never the current line. Lookups stay logarithmic even for two-hour scripts.
export function scriptPosition(cues: readonly EpisodeCue[], seconds: number) {
  let lo = 0, hi = cues.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (cues[mid]!.end <= seconds) lo = mid + 1;
    else hi = mid;
  }
  const cue = cues[lo];
  const current = cue && cue.start <= seconds ? cue : undefined;
  return { current, previous: cues[lo - 1], next: cues[lo + (current ? 1 : 0)] };
}

export function previewClock(video: HTMLVideoElement | null, src: string, duration: number) {
  if (!video?.readyState || video.error || video.getAttribute('src') !== src ||
    !Number.isFinite(video.duration) || Math.abs(video.duration - duration) > 0.5 ||
    !Number.isFinite(video.currentTime) || video.currentTime < 0) return null;
  return video.currentTime;
}

const events = ['loadedmetadata', 'durationchange', 'emptied', 'error', 'seeking', 'seeked', 'timeupdate', 'pause', 'ended'];
const button = secondary + ' min-h-11 grow';

// Never attach a subtitle file or submit text to a service. Compute the
// renderer's estimated cues only while the private panel is open.
function CueTrack({ plan, speed, player, src }: Script) {
  const timeline = useMemo(() => outlineTimeline(plan), [plan]);
  const cues = useMemo(() => episodeCues(plan, speed), [plan, speed]);
  const [seconds, setSeconds] = useState<number | null>(null);
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    const sync = () => setSeconds(previewClock(video, src, timeline.duration));
    sync();
    for (const event of events) video.addEventListener(event, sync);
    return () => { for (const event of events) video.removeEventListener(event, sync); };
  }, [player, src, timeline.duration]);

  function seek(cue?: EpisodeCue) {
    const video = player.current;
    if (!video || !cue || previewClock(video, src, timeline.duration) === null) return;
    video.pause();
    video.currentTime = cue.start;
    setSeconds(video.currentTime);
  }

  if (!cues.length) return <p>No readable narration cues in this script.</p>;
  if (seconds === null) return <p role="status">Load the matching video to follow the script. Reload the page if the timing has changed.</p>;
  const { current, previous, next } = scriptPosition(cues, seconds);
  const { part } = outlinePosition(timeline, seconds);
  return <>
    <div className="rounded-xl bg-stone-900 p-3 text-white">
      <p className="text-xs text-stone-200">{part.label} · {outlineTime(seconds)} of {outlineTime(timeline.duration)}</p>
      <p data-testid="preview-script-cue" dir="auto" className="mt-1 min-h-12 wrap-anywhere text-base">
        {current?.text ?? 'No narration at this point.'}
      </p>
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} onClick={() => seek(cues[0])}>First cue</button>
      <button type="button" className={button} disabled={!previous} onClick={() => seek(previous)}>Previous cue</button>
      <button type="button" className={button} disabled={!next} onClick={() => seek(next)}>Next cue</button>
    </div>
    <p>Timing is estimated. The video plays test tones. {plan.deliveryCaptions
      ? 'You requested separate caption files for approved delivery. Privacy checks still apply.'
      : 'Caption files are off for delivery.'}</p>
  </>;
}

function ScriptPanel(props: Script) {
  const [open, setOpen] = useState(false);
  return <section aria-label="Private script preview" className="min-w-0 space-y-3 text-sm text-stone-700">
    <button type="button" className={secondary + ' min-h-11'} aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? 'Hide private script' : 'Show private script'}
    </button>
    {open && <CueTrack {...props}/>}
  </section>;
}

export function ReviewScript({ order, player }: { order: BillingOrder; player: Player }) {
  const board = order.creative?.board;
  const plan = board?.episode;
  const { production, previewUrl, previewVersion } = order;
  if (!board || !plan || order.episodeScriptOmitted || order.kind !== 'EPISODE' || order.status !== 'IN_REVIEW' ||
    !previewVersion || previewUrl !== orderPath(order.id) + '/preview/' + previewVersion + '/master' ||
    production?.mode !== 'rehearsal' || production.state !== 'REVIEW' ||
    previewVersion !== production.version || previewVersion !== order.revisionsUsed + 1 ||
    plan.minutes * 60 !== order.targetSeconds || plan.parts.reduce((n, part) => n + part.seconds, 0) !== order.targetSeconds ||
    !plan.parts.some(p => p.narration?.trim())) return null;
  // A new version must always start collapsed, even if the same player is reused.
  return <ScriptPanel key={previewUrl} plan={plan} speed={board.speed} player={player} src={previewUrl}/>;
}
