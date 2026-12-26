import type { EpisodeFirstStoryView, EpisodePageView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { plainReason } from '../../animation-plan.ts';
import { episodeMediaApi, episodesApi } from '../../api.ts';
import { BUDGET_WORDS, SHEET_WORDS, canChangeBudget, captionsVtt, plainRefusal } from '../../episode-plan.ts';
import { FIRST_STORY_WORDS as W, changeProblem, changeStart, fill, firstStoryRefetchMs, makeRestMoney, makeRestNote, makeRestPrices, naming, notesTitle, playable, sampleLimit, showsChip, spokenTime, stageWords, termCostLine, verdictWords } from '../../first-story-plan.ts';
import { refreshState, retryingMs } from '../../refresh-plan.ts';
import { VideoPlayer } from '../player.tsx';
import { MockLabel } from '../progress.tsx';
import { RefreshNote, whyOf } from '../refresh-note.tsx';
import { ReviewNoteItem } from '../review-notes.tsx';
import { useVttUrl } from './EpisodeProgress.tsx';
import { FixForm } from './sheet.tsx';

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
    // KI-911: once the rest has started the section is read once, so a read that fails is read again ("Trying again.").
    refetchInterval: (query) => retryingMs(firstStoryRefetchMs(query.state.data), query.state.status === 'error'),
  });
  if (!e.oneStoryFirst || !e.firstStory) return null;
  const v = q.data;
  const stage = v?.stage ?? e.firstStory.stage;
  const title = v?.story?.title ?? e.firstStory.title;
  return (
    <section className="space-y-3" aria-label={W.option.label} data-first-story={stage} id="first-story">
      <div className="flex items-start justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3">
        <div className="min-w-0 space-y-0.5">
          {showsChip(stage) && (
            <p className="text-sm font-semibold text-emerald-950" data-first-story-chip>
              {W.chip}
            </p>
          )}
          <p className="text-sm leading-snug break-words text-emerald-950">{stageWords(stage, title)}</p>
        </div>
        {v?.mock && <MockLabel />}
      </div>
      {/* KI-911: a refresh that fails keeps the section as it was last read, with the one line every page shows. Only a
          section never read shows the error alone: in the owner's words, and naming the story by its title. */}
      {refreshState(q) === 'STALE' ? (
        <RefreshNote why={whyOf(q.error)} />
      ) : (
        q.isError && <p className="text-sm break-words text-red-700">{naming(W.failed, title, { why: plainRefusal(plainReason(q.error.message)) })}</p>
      )}
      {v && v.stop === 'READ' && <ReadStop e={e} v={v} title={title} stop={stop} />}
      {v && v.stop === 'WATCH' && <WatchStop e={e} v={v} title={title} stop={stop} />}
      {v && v.notes.length > 0 && <Notes v={v} title={title} channelName={e.channel.name} />}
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

/**
 * The three answers of a stop: go on, change it with words, stop the episode. With `ask` (KI-909: "Make the rest"
 * starts the other stories' paid work; KI-911: "Looks good" starts the first story's), going on is asked once more,
 * with its note, before the same answer is sent.
 */
function StopActions({
  e,
  v,
  go,
  goNote,
  goFirst,
  ask,
  change,
  changeLabel,
  changePlaceholder,
  changeNote,
  fixOf,
  stop,
}: {
  e: EpisodePageView;
  v: EpisodeFirstStoryView;
  go: string;
  goNote: string;
  /** PH-7: what to do before going on (raise the budget): the main button then, with going on the second one under it. */
  goFirst?: ReactNode;
  ask?: string;
  change: string;
  changeLabel: string;
  changePlaceholder: string;
  changeNote: string;
  /** KI-984: the change makes the video of this story again: its box says which scenes it is about and what it costs. */
  fixOf?: string | null;
  stop: ReactNode;
}) {
  const answer = useAnswer(e);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  // KI-968: a change that came to nothing is asked for again with the words already written, not typed again (the
  // finished story's, in its own form below).
  const [words, setWords] = useState(() => changeStart(v.choices));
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
      {asking && ask ? (
        <div className="space-y-2 rounded-lg bg-white px-3 py-2.5 ring-1 ring-stone-300" role="group" aria-label={go} data-confirm="CONTINUE">
          <p className="text-base font-semibold text-stone-900">{ask}</p>
          <p className="text-sm leading-snug break-words text-stone-900 tabular-nums">{goNote}</p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={answer.isPending}
              onClick={() => {
                setAsking(false);
                send({ action: 'CONTINUE' });
              }}
              className="min-h-11 flex-1 rounded-lg bg-stone-900 px-3 text-sm font-semibold text-white hover:bg-stone-700 disabled:opacity-50"
              data-confirm-yes
            >
              {SHEET_WORDS.confirmYes}
            </button>
            <button type="button" onClick={() => setAsking(false)} className="min-h-11 flex-1 rounded-lg bg-white px-3 text-sm font-medium text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50">
              {SHEET_WORDS.confirmNo}
            </button>
          </div>
        </div>
      ) : !open ? (
        <>
          {can('CONTINUE') && goFirst && (
            <>
              <p className="text-sm leading-snug break-words text-stone-800 tabular-nums">{goNote}</p>
              {goFirst}
            </>
          )}
          {can('CONTINUE') && (
            <button type="button" className={goFirst ? secondary : primary} disabled={answer.isPending} onClick={() => (ask ? setAsking(true) : send({ action: 'CONTINUE' }))} data-stop-go>
              {answer.isPending ? W.sending : go}
            </button>
          )}
          {!(can('CONTINUE') && goFirst) && <p className="text-sm leading-snug break-words text-stone-700 tabular-nums">{goNote}</p>}
          {can('CHANGE') && (
            <button type="button" className={secondary} onClick={() => setOpen(true)} data-stop-change>
              {change}
            </button>
          )}
        </>
      ) : fixOf !== undefined ? (
        <FixForm
          projectId={fixOf}
          start={changeStart(v.choices)}
          label={changeLabel}
          placeholder={changePlaceholder}
          next={changeNote}
          busy={answer.isPending}
          onSend={(note) => send({ action: 'CHANGE', note })}
          onCancel={() => setOpen(false)}
        />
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
function ReadStop({ e, v, title, stop }: { e: EpisodePageView; v: EpisodeFirstStoryView; title: string | null; stop: ReactNode }) {
  return (
    <div className="space-y-3" data-read-stop>
      <div className="space-y-1">
        {/* KI-911: the heading names the story by its title, so the title is not said again under it. */}
        <h2 className="text-lg font-semibold break-words text-stone-900">{naming(W.read.title, title)}</h2>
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
        goNote={naming(W.read.looksGoodNote, title)}
        ask={naming(W.read.looksGoodAsk, title)}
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
function WatchStop({ e, v, title, stop }: { e: EpisodePageView; v: EpisodeFirstStoryView; title: string | null; stop: ReactNode }) {
  // KI-909: what "Make the rest" may spend, from the budget the page holds; where its room is short, how to raise it.
  // What the one tap starts straight away, and what then runs with no tap, are priced on the episode's open hold.
  const budget = e.progress.budget;
  const canRaise = canChangeBudget(e.status);
  return (
    <div className="space-y-3" data-watch-stop>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold break-words text-stone-900">{naming(W.watch.title, title)}</h2>
        <p className="text-sm leading-snug break-words text-stone-600">{naming(W.watch.lead, title)}</p>
      </div>
      {v.video && <FinishedStory video={v.video} />}
      <Judge v={v} />
      <StopActions
        e={e}
        v={v}
        go={W.watch.makeRest}
        goNote={makeRestNote({ stories: v.rest.stories, title: v.story?.title, firstCostUsd: v.rest.spentUsd, budget, canRaise, ...makeRestPrices(e.openHold) })}
        goFirst={
          makeRestMoney(budget, v.rest.stories).short && canRaise ? (
            <a href="#episode-budget" className={`${primary} flex items-center justify-center`} data-raise-budget>
              {BUDGET_WORDS.open}
            </a>
          ) : null
        }
        ask={W.watch.makeRestAsk}
        change={W.watch.fix}
        changeLabel={W.watch.fixLabel}
        changePlaceholder={W.watch.fixPlaceholder}
        changeNote={naming(W.watch.fixNote, title)}
        fixOf={v.story?.projectId ?? null}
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
      {video.soundNote && (
        <p className="text-xs text-amber-800" data-sound-note>
          {video.soundNote}
        </p>
      )}
      {video.missingNote && (
        <p className="text-sm break-words text-amber-800" data-missing-note>
          {video.missingNote}
        </p>
      )}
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
          {verdictWords(j.verdict)}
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
    mutationFn: (term: string) => episodesApi.sampleTerm(e.id, { term, ...sampleLimit(v.terms.find((t) => t.term === term)?.aboutUsd ?? null) }),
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
          {price && <p className="text-xs leading-snug text-stone-600">{termCostLine(price)}</p>}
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
                    disabled={pending || (!url && !playable(price, t.aboutUsd))}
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
function Notes({ v, title, channelName }: { v: EpisodeFirstStoryView; title: string | null; channelName: string }) {
  return (
    <section className="space-y-2" data-first-story-notes>
      <h3 className="text-base font-semibold break-words text-stone-900">{notesTitle(title)}</h3>
      <p className="text-sm text-stone-600">{W.notes.carried}</p>
      <ul className="space-y-2">
        {v.notes.map((n) => (
          <ReviewNoteItem key={n.id} note={n} channelName={channelName} touch />
        ))}
      </ul>
    </section>
  );
}
