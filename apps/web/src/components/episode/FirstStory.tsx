import type { EpisodeFirstStoryView, EpisodePageView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { episodeMediaApi, episodesApi } from '../../api.ts';
import { captionsVtt, plainRefusal } from '../../episode-plan.ts';
import { FIRST_STORY_WORDS as W, cents, changeProblem, fill, firstStoryRefetchMs, otherStories, spokenTime } from '../../first-story-plan.ts';
import { VideoPlayer } from '../player.tsx';
import { MockLabel } from '../progress.tsx';
import { ReviewNoteItem } from '../review-notes.tsx';
import { useVttUrl } from './EpisodeProgress.tsx';

/**
 * "Make one story first" (PILOT-SAFE-1, SW-040) on the episode's page, phone first: Gate 1's option, and once started
 * where story 1 stands, with its two stops — read its script (Looks good, Change this, Stop the episode) and watch it
 * finished (Make the rest, Fix this, Stop the episode) — and what the owner said about it, each note offered as a
 * channel rule (never made one on its own).
 */

const actionButton = 'flex min-h-12 w-full items-center justify-center rounded-lg px-4 text-base font-semibold disabled:cursor-not-allowed disabled:opacity-50';
const primary = `${actionButton} bg-stone-900 text-white hover:bg-stone-700`;
const secondary = `${actionButton} bg-white text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50`;

/** Gate 1's option: a switch, in plain words, on by default before the channel's first finished episode. */
export function OneStoryFirstOption({ on, onChange, firstTime }: { on: boolean; onChange: (on: boolean) => void; firstTime: boolean }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-stone-200 bg-white px-3.5 py-3" data-one-story-first={on ? 'on' : 'off'}>
      <input type="checkbox" role="switch" className="peer sr-only" checked={on} onChange={(ev) => onChange(ev.target.checked)} aria-describedby="one-story-first-note" />
      <span className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-sky-500 ${on ? 'bg-emerald-600' : 'bg-stone-300'}`} aria-hidden="true">
        <span className={`inline-block size-6 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
      </span>
      <span className="min-w-0 space-y-0.5">
        <span className="block text-base font-semibold text-stone-900">{W.option.label}</span>
        <span id="one-story-first-note" className="block text-sm leading-snug text-stone-700">
          {on ? W.option.on : W.option.off}
        </span>
        {firstTime && <span className="block text-xs text-stone-500">{W.option.firstTime}</span>}
      </span>
    </label>
  );
}

/** Whether the page's open hold is one of the stops this section answers (the Needs-you stack leaves it to it). */
export const answeredHere = (e: Pick<EpisodePageView, 'openHold'>) => e.openHold?.code === 'first-script' || e.openHold?.code === 'first-watch';

/** The section, while the episode makes one story first (nothing when it does not). */
export function FirstStoryPanel({ e, stop }: { e: EpisodePageView; stop: ReactNode }) {
  const q = useQuery({
    queryKey: ['episode-first-story', e.id, e.hold?.at ?? null, e.firstStory?.stage ?? null],
    queryFn: () => episodesApi.firstStory(e.id),
    enabled: e.oneStoryFirst,
    refetchInterval: (query) => firstStoryRefetchMs(query.state.data),
  });
  if (!e.oneStoryFirst || !e.firstStory) return null;
  const v = q.data;
  const stage = v?.stage ?? e.firstStory.stage;
  return (
    <section className="space-y-3" aria-label={W.option.label} data-first-story={stage} id="first-story">
      <div className="flex items-start justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold text-emerald-950" data-first-story-chip>
            {W.chip}
          </p>
          <p className="text-sm leading-snug break-words text-emerald-950">{W.stage[stage]}</p>
        </div>
        {v?.mock && <MockLabel />}
      </div>
      {q.isError && <p className="text-sm break-words text-red-700">{fill(W.failed, { why: plainRefusal(q.error.message) })}</p>}
      {v && v.stop === 'READ' && <ReadStop e={e} v={v} stop={stop} />}
      {v && v.stop === 'WATCH' && <WatchStop e={e} v={v} stop={stop} />}
      {v && v.notes.length > 0 && <Notes v={v} channelName={e.channel.name} />}
    </section>
  );
}

/** Answers the stop: CONTINUE, or CHANGE with the owner's words. */
function useAnswer(e: EpisodePageView) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { action: 'CONTINUE' } | { action: 'CHANGE'; note: string }) => episodesApi.resume(e.id, a),
    onSuccess: async () => {
      await Promise.all(['episode', 'episode-first-story', 'episodes', 'inbox'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    },
  });
}

/** The three answers of a stop: go on, change it with words, stop the episode. */
function StopActions({ e, v, go, goNote, change, changeLabel, changePlaceholder, changeNote, stop }: { e: EpisodePageView; v: EpisodeFirstStoryView; go: string; goNote: string; change: string; changeLabel: string; changePlaceholder: string; changeNote: string; stop: ReactNode }) {
  const answer = useAnswer(e);
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState('');
  const busy = useRef(false);
  const can = (action: 'CONTINUE' | 'CHANGE') => v.choices.some((c) => c.action === action);
  const send = (a: Parameters<typeof answer.mutate>[0]) => {
    if (busy.current) return;
    busy.current = true;
    answer.mutate(a, { onSettled: () => (busy.current = false) });
  };
  const problem = words.trim() ? changeProblem(words) : null;
  return (
    <div className="space-y-2.5" data-stop-actions>
      {answer.isError && (
        <p role="alert" className="text-sm break-words text-red-700">
          {plainRefusal(answer.error.message)}
        </p>
      )}
      {!open ? (
        <>
          {can('CONTINUE') && (
            <button type="button" className={primary} disabled={answer.isPending} onClick={() => send({ action: 'CONTINUE' })} data-stop-go>
              {answer.isPending ? W.sending : go}
            </button>
          )}
          <p className="text-xs leading-snug text-stone-600">{goNote}</p>
          {can('CHANGE') && (
            <button type="button" className={secondary} onClick={() => setOpen(true)} data-stop-change>
              {change}
            </button>
          )}
        </>
      ) : (
        <form
          className="space-y-2 rounded-lg border border-stone-200 bg-white p-3"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!changeProblem(words)) send({ action: 'CHANGE', note: words.trim() });
          }}
          data-stop-change-form
        >
          <label htmlFor="first-story-words" className="block text-base font-semibold text-stone-900">
            {changeLabel}
          </label>
          <textarea id="first-story-words" className="block min-h-28 w-full min-w-0 rounded-lg border border-stone-300 px-3 py-2.5 text-base" value={words} maxLength={1000} placeholder={changePlaceholder} onChange={(ev) => setWords(ev.target.value)} />
          <p className="text-xs leading-snug text-stone-600">{changeNote}</p>
          {problem && <p className="text-sm text-red-700">{problem}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="submit" className={primary} disabled={answer.isPending || changeProblem(words) !== null}>
              {answer.isPending ? W.sending : W.send}
            </button>
            <button type="button" className={secondary} onClick={() => setOpen(false)}>
              {W.cancel}
            </button>
          </div>
        </form>
      )}
      {stop}
    </div>
  );
}

/** The first stop: the script as it will be spoken, the Judge beside it, the names to hear, the answers. */
function ReadStop({ e, v, stop }: { e: EpisodePageView; v: EpisodeFirstStoryView; stop: ReactNode }) {
  return (
    <div className="space-y-3" data-read-stop>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-stone-900">{W.read.title}</h2>
        {v.story && <p className="text-sm break-words text-stone-700">{v.story.title}</p>}
        <p className="text-sm leading-snug text-stone-600">{W.read.lead}</p>
        {v.script && (
          <p className="text-xs text-stone-500 tabular-nums">{fill(W.read.length, { time: v.script.seconds !== null ? spokenTime(v.script.seconds) : '?', words: v.script.words })}</p>
        )}
      </div>
      <Judge v={v} />
      {v.script && (
        <article className="space-y-4 rounded-lg border border-stone-200 bg-white px-4 py-4" data-script>
          {v.script.parts.map((p) => (
            <section key={p.n} className="space-y-2">
              <h3 className="text-sm font-semibold tracking-wide text-stone-500 uppercase">
                {fill(W.read.part, { n: p.n })}
                {p.title ? ` · ${p.title}` : ''}
              </h3>
              {p.paragraphs.map((x, i) => (
                <p key={i} className={`text-[17px] leading-relaxed break-words text-stone-900 ${x.quote ? 'border-l-4 border-stone-300 pl-3 italic' : ''}`}>
                  {x.quote && <span className="sr-only">{W.read.quote}: </span>}
                  {x.text}
                </p>
              ))}
            </section>
          ))}
        </article>
      )}
      <Terms e={e} v={v} />
      <StopActions
        e={e}
        v={v}
        go={W.read.looksGood}
        goNote={W.read.looksGoodNote}
        change={W.read.change}
        changeLabel={W.read.changeLabel}
        changePlaceholder={W.read.changePlaceholder}
        changeNote={W.read.changeNote}
        stop={stop}
      />
    </div>
  );
}

/** The second stop: the finished story with its captions, the Judge's notes, the answers. */
function WatchStop({ e, v, stop }: { e: EpisodePageView; v: EpisodeFirstStoryView; stop: ReactNode }) {
  return (
    <div className="space-y-3" data-watch-stop>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-stone-900">{W.watch.title}</h2>
        {v.story && <p className="text-sm break-words text-stone-700">{v.story.title}</p>}
        <p className="text-sm leading-snug text-stone-600">{W.watch.lead}</p>
      </div>
      {v.video && <FinishedStory video={v.video} />}
      <Judge v={v} />
      <StopActions
        e={e}
        v={v}
        go={W.watch.makeRest}
        goNote={fill(W.watch.makeRestNote, { n: otherStories(v.rest.stories) })}
        change={W.watch.fix}
        changeLabel={W.watch.fixLabel}
        changePlaceholder={W.watch.fixPlaceholder}
        changeNote={W.watch.fixNote}
        stop={stop}
      />
    </div>
  );
}

/** Story 1's video, with captions from the narration it was timed on. */
function FinishedStory({ video }: { video: NonNullable<EpisodeFirstStoryView['video']> }) {
  const timeline = useQuery({ queryKey: ['narration-timeline', video.captions?.timelineUrl], queryFn: () => episodeMediaApi.timeline(video.captions!.timelineUrl), enabled: !!video.captions, staleTime: Number.POSITIVE_INFINITY });
  const vtt = useMemo(() => (timeline.data ? captionsVtt(timeline.data.timeline, video.captions?.narrationOffsetMs ?? 0) : null), [timeline.data, video.captions?.narrationOffsetMs]);
  const url = useVttUrl(vtt);
  return (
    <div className="space-y-1" data-first-story-video>
      <VideoPlayer key={url ?? 'none'} src={video.url} captions={url ? { url } : null} className="aspect-video w-full rounded-lg bg-black" />
      <p className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
        {video.seconds !== null && <span className="tabular-nums">{spokenTime(video.seconds)}</span>}
        {timeline.isSuccess && !vtt && <span>{W.watch.noCaptions}</span>}
        {video.mock && <MockLabel />}
      </p>
    </div>
  );
}

/** The Judge's verdict, notes and scores (the scores folded: the notes are what the owner reads first). */
function Judge({ v }: { v: EpisodeFirstStoryView }) {
  const j = v.judge;
  if (!j) return null;
  return (
    <section className="space-y-2 rounded-lg border border-violet-200 bg-violet-50 px-4 py-3" data-judge>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-base font-semibold text-violet-950">{W.judge.title}</h3>
        <span className="text-sm text-violet-900 tabular-nums">
          {j.verdict === 'PASS' ? W.judge.passed : j.verdict}
          {j.score !== null ? ` · ${fill(W.judge.score, { score: j.score.toFixed(1) })}` : ''}
        </span>
      </div>
      <p className="text-[15px] leading-snug break-words text-violet-950">{j.summary}</p>
      {j.notes.length > 0 && (
        <div>
          <p className="text-sm font-semibold text-violet-950">{W.judge.notes}</p>
          <ul className="list-disc space-y-1 pl-5 text-[15px] leading-snug break-words text-violet-950">
            {j.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}
      {j.scores.length > 0 && (
        <details className="text-sm text-violet-950">
          <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold">{W.judge.scores}</summary>
          <ul className="space-y-1.5">
            {j.scores.map((s) => (
              <li key={s.label} className="break-words">
                <span className="font-semibold tabular-nums">{s.score}/10</span> {s.label}
                <span className="block text-xs text-violet-900">{s.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** Every name the narrator could get wrong, each with a play button (made once, priced first). */
function Terms({ e, v }: { e: EpisodePageView; v: EpisodeFirstStoryView }) {
  const qc = useQueryClient();
  const [made, setMade] = useState<Record<string, string>>({});
  const audio = useRef<HTMLAudioElement | null>(null);
  const sample = useMutation({
    mutationFn: (term: string) => episodesApi.sampleTerm(e.id, { term, ...(v.termSample?.aboutUsd ? { maxCostUsd: Math.max(0.01, Math.ceil(v.termSample.aboutUsd * 100) / 100) } : {}) }),
    onSuccess: (r) => {
      setMade((m) => ({ ...m, [r.term]: r.url }));
      play(r.url);
      void qc.invalidateQueries({ queryKey: ['episode-first-story', e.id] });
    },
  });
  const play = (url: string) => {
    if (!audio.current) audio.current = new Audio();
    audio.current.src = url;
    void audio.current.play().catch(() => undefined);
  };
  const price = v.termSample;
  return (
    <section className="space-y-2 rounded-lg border border-stone-200 bg-white px-4 py-3" data-terms={v.terms.length}>
      <h3 className="text-base font-semibold text-stone-900">{W.terms.title}</h3>
      {v.terms.length === 0 ? (
        <p className="text-sm text-stone-600">{W.terms.none}</p>
      ) : (
        <>
          {price && <p className="text-xs leading-snug text-stone-600">{price.mock || !price.aboutUsd ? W.terms.costMock : fill(W.terms.cost, { cents: cents(price.aboutUsd), voice: price.voice })}</p>}
          <ul className="divide-y divide-stone-100">
            {v.terms.map((t) => {
              const url = made[t.term] ?? t.sample?.url ?? null;
              const pending = sample.isPending && sample.variables === t.term;
              return (
                <li key={t.term} className="flex items-center justify-between gap-3 py-1.5" data-term={t.term}>
                  <div className="min-w-0">
                    <p className="text-[17px] font-medium break-words text-stone-900">{t.term}</p>
                    {t.sayAs && <p className="text-xs break-words text-stone-600">{fill(W.terms.sayAs, { sayAs: t.sayAs })}</p>}
                  </div>
                  <button
                    type="button"
                    className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full bg-stone-900 px-3 text-sm font-semibold text-white disabled:opacity-50"
                    aria-label={fill(W.terms.play, { term: t.term })}
                    disabled={pending}
                    onClick={() => (url ? play(url) : sample.mutate(t.term))}
                    data-play-term
                  >
                    <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden="true">
                      <path d="M8 5v14l11-7z" />
                    </svg>
                    {pending ? W.terms.playing : null}
                  </button>
                </li>
              );
            })}
          </ul>
          {sample.isError && (
            <p role="alert" className="text-sm break-words text-red-700">
              {plainRefusal(sample.error.message)}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/** What the owner said at the stops: carried into the other stories, and each offered as a channel rule. */
function Notes({ v, channelName }: { v: EpisodeFirstStoryView; channelName: string }) {
  return (
    <section className="space-y-2" data-first-story-notes>
      <h3 className="text-base font-semibold text-stone-900">{W.notes.title}</h3>
      <p className="text-sm text-stone-600">{W.notes.carried}</p>
      <ul className="space-y-2">
        {v.notes.map((n) => (
          <ReviewNoteItem key={n.id} note={n} channelName={channelName} />
        ))}
      </ul>
    </section>
  );
}
