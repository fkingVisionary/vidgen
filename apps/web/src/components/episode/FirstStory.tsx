import type { EpisodeFirstStoryView, EpisodePageView, NextStoryOption } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { plainReason } from '../../animation-plan.ts';
import { episodeMediaApi, episodesApi } from '../../api.ts';
import { BUDGET_WORDS, canChangeBudget, captionsVtt, plainRefusal } from '../../episode-plan.ts';
import {
  FIRST_STORY_WORDS as W,
  changeProblem,
  changeStart,
  chipWords,
  fill,
  firstStoryRefetchMs,
  makeAllLine,
  makeNextMoney,
  makeNextNote,
  makeNextPrices,
  makeRestMoney,
  makeRestNote,
  makeRestPrices,
  naming,
  nextChoice,
  notesTitle,
  playable,
  sampleLimit,
  spokenTime,
  stageWords,
  termCostLine,
  verdictWords,
} from '../../first-story-plan.ts';
import { refreshState, retryingMs } from '../../refresh-plan.ts';
import { VideoPlayer } from '../player.tsx';
import { MockLabel } from '../progress.tsx';
import { RefreshNote, whyOf } from '../refresh-note.tsx';
import { ReviewNoteItem } from '../review-notes.tsx';
import { useVttUrl } from './EpisodeProgress.tsx';
import { AskInPlace, FixForm } from './sheet.tsx';

/**
 * "Make one story first" (PILOT-SAFE-1, SW-040) on the episode's page, phone first: Gate 1's option, and once started
 * where story 1 stands, with its two stops — read its script (Looks good, Change this, Stop the episode) and watch it
 * finished (Make the rest, Fix this, Stop the episode) — and what the owner said about it, each note offered as a
 * channel rule (never made one on its own). KI-1008: once a story is watched, the owner says which one is made next; it
 * is made alone and watched the same way, and "Make all the others now" stands under it.
 */

const actionButton = 'flex min-h-12 w-full items-center justify-center rounded-lg px-4 py-2 text-center text-base font-semibold disabled:cursor-not-allowed disabled:opacity-50';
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

/** How long a refusal is still said once the question it was about has gone from the page. */
const REFUSAL_SHOWN_MS = 60_000;

/** Whether the page's open hold is one of the stops this section answers (the Needs-you stack leaves it to it). */
export const answeredHere = (e: Pick<EpisodePageView, 'openHold'>) => e.openHold?.code === 'first-script' || e.openHold?.code === 'first-watch';

/** The section, while the episode makes one story first (nothing when it does not). */
export function FirstStoryPanel({ e, stop }: { e: EpisodePageView; stop: ReactNode }) {
  const q = useQuery({
    queryKey: ['episode-first-story', e.id, e.hold?.at ?? null, e.firstStory?.stage ?? null, e.firstStory?.n ?? null],
    queryFn: () => episodesApi.firstStory(e.id),
    enabled: e.oneStoryFirst,
    // KI-911: once the rest has started the section is read once, so a read that fails is read again ("Trying again.").
    refetchInterval: (query) => retryingMs(firstStoryRefetchMs(query.state.data), query.state.status === 'error'),
  });
  const answer = useAnswer(e);
  if (!e.oneStoryFirst || !e.firstStory) return null;
  const v = q.data;
  const stage = v?.stage ?? e.firstStory.stage;
  const title = v?.story?.title ?? e.firstStory.title;
  const n = v?.n ?? e.firstStory.n ?? 1;
  const chip = chipWords(stage, n);
  // KI-1008: a tap that was refused because its question had gone: said here, for its card is not on the page any more.
  const { mutation } = answer;
  const gone = mutation.isError && (!v?.stop || !sameStop(mutation.variables, v)) && Date.now() - mutation.submittedAt < REFUSAL_SHOWN_MS;
  return (
    <section className="space-y-3" aria-label={W.option.label} data-first-story={stage} id="first-story">
      <div className="flex items-start justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3">
        <div className="min-w-0 space-y-0.5">
          {chip && (
            <p className="text-sm font-semibold text-emerald-950" data-first-story-chip>
              {chip}
            </p>
          )}
          <p className="text-sm leading-snug break-words text-emerald-950">{stageWords(stage, title, n)}</p>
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
      {gone && (
        <p role="alert" className="text-sm break-words text-red-700" data-refused>
          {plainRefusal(mutation.error.message)}
        </p>
      )}
      {/* KI-1008: each stop starts afresh: a story marked, or a question open, at one of them is never the next one's. */}
      {v && v.stop === 'READ' && <ReadStop key={v.heldAt} e={e} v={v} title={title} answer={answer} stop={stop} />}
      {v && v.stop === 'WATCH' && <WatchStop key={v.heldAt} e={e} v={v} title={title} answer={answer} stop={stop} />}
      {v && v.notes.length > 0 && <Notes v={v} title={title} n={n} channelName={e.channel.name} />}
    </section>
  );
}

/** An answer to a stop: go on (KI-1008: with `candidateKey`, that story next, alone), or change it with the owner's words. */
type StopAnswer = { action: 'CONTINUE'; candidateKey?: string } | { action: 'CHANGE'; note: string };

/** Whether an answer was given to the stop the section shows now. */
const sameStop = (a: { heldAt?: string } | undefined, v: Pick<EpisodeFirstStoryView, 'heldAt'>) => (a?.heldAt ?? null) === (v.heldAt ?? null);

/**
 * Answers the stop, one answer at a time (a second tap sends nothing). KI-1008: the answer names the stop it was given
 * for (`heldAt`), so a page left open never answers a later one; the page is read again when it is refused, too.
 */
function useAnswer(e: EpisodePageView) {
  const qc = useQueryClient();
  const refresh = () => Promise.all(['episode', 'episode-first-story', 'episodes', 'inbox'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const busy = useRef(false);
  const mutation = useMutation({
    mutationFn: (a: StopAnswer & { heldAt?: string }) => episodesApi.resume(e.id, a),
    onSuccess: async () => {
      await refresh();
    },
    onError: () => void refresh(),
  });
  const send = (v: Pick<EpisodeFirstStoryView, 'heldAt'>, a: StopAnswer) => {
    if (busy.current) return;
    busy.current = true;
    mutation.mutate({ ...a, ...(v.heldAt ? { heldAt: v.heldAt } : {}) }, { onSettled: () => (busy.current = false) });
  };
  return { mutation, send };
}

/** One way to go on from a stop: its button, what it starts, and the question it is asked with (absent: sent at once). */
interface Going {
  label: string;
  /** Said by the button, and again in its question. */
  note: string;
  ask?: string;
  /** KI-1008: the story asked for next (absent: everything that is left). */
  key?: string;
}

/**
 * The answers of a stop: go on, change it with words, stop the episode. With `ask` (KI-909: "Make the rest" starts the
 * other stories' paid work; KI-911: "Looks good" starts the first story's), going on is asked once more, with its note,
 * before the same answer is sent. KI-1008: `pick` is the list of stories to choose from, above the button it names, and
 * `all` the quieter second way on (`line`: what is said under its button; its whole note is in its question).
 */
function StopActions({
  v,
  answer,
  go,
  goFirst,
  pick,
  all,
  change,
  changeLabel,
  changePlaceholder,
  changeNote,
  fixOf,
  stop,
}: {
  v: EpisodeFirstStoryView;
  answer: ReturnType<typeof useAnswer>;
  go: Going;
  /** PH-7: what to do before going on (raise the budget): the main button then, with going on the second one under it. */
  goFirst?: ReactNode;
  pick?: ReactNode;
  all?: (Going & { line: string }) | null;
  change: string;
  changeLabel: string;
  changePlaceholder: string;
  changeNote: string;
  /** KI-984: the change makes the video of this story again: its box says which scenes it is about and what it costs. */
  fixOf?: string | null;
  stop: ReactNode;
}) {
  const { mutation } = answer;
  const [open, setOpen] = useState(false);
  // Which way on is being asked about. KI-1008: a story that can no longer be asked for takes its question with it: the
  // question never turns into one about another story under the finger.
  const [askingOf, setAskingOf] = useState<string | null>(null);
  const idOf = (g: Going) => g.key ?? 'ALL';
  const asking = [go, ...(all ? [all] : [])].find((g) => g.ask !== undefined && idOf(g) === askingOf) ?? null;
  // KI-968: a change that came to nothing is asked for again with the words already written, not typed again (the
  // finished story's, in its own form below).
  const [words, setWords] = useState(() => changeStart(v.choices));
  const can = (action: 'CONTINUE' | 'CHANGE') => v.choices.some((c) => c.action === action);
  const send = (a: StopAnswer) => answer.send(v, a);
  const goOn = (g: Going) => send({ action: 'CONTINUE', ...(g.key ? { candidateKey: g.key } : {}) });
  const tap = (g: Going) => (g.ask ? setAskingOf(idOf(g)) : goOn(g));
  const problem = words.trim() ? changeProblem(words) : null;
  return (
    <div className="space-y-2.5" data-stop-actions>
      {mutation.isError && sameStop(mutation.variables, v) && (
        <p role="alert" className="text-sm break-words text-red-700">
          {plainRefusal(mutation.error.message)}
        </p>
      )}
      {asking ? (
        <AskInPlace
          key={idOf(asking)}
          label={asking.label}
          action="CONTINUE"
          ask={asking.ask}
          words={asking.note}
          busy={mutation.isPending}
          onYes={() => {
            setAskingOf(null);
            goOn(asking);
          }}
          onNo={() => setAskingOf(null)}
        />
      ) : !open ? (
        <>
          {can('CONTINUE') && pick}
          {can('CONTINUE') && goFirst && (
            <>
              <p className="text-sm leading-snug break-words text-stone-800 tabular-nums">{go.note}</p>
              {goFirst}
            </>
          )}
          {can('CONTINUE') && (
            <button type="button" className={goFirst ? secondary : primary} disabled={mutation.isPending} onClick={() => tap(go)} data-stop-go={go.key ?? ''}>
              {mutation.isPending ? W.sending : go.label}
            </button>
          )}
          {!(can('CONTINUE') && goFirst) && <p className="text-sm leading-snug break-words text-stone-700 tabular-nums">{go.note}</p>}
          {can('CONTINUE') && all && (
            <>
              <button type="button" className={secondary} disabled={mutation.isPending} onClick={() => tap(all)} data-stop-all>
                {all.label}
              </button>
              <p className="text-sm leading-snug break-words text-stone-700 tabular-nums">{all.line}</p>
            </>
          )}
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
          busy={mutation.isPending}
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
            <button type="submit" className={primary} disabled={mutation.isPending || changeProblem(words) !== null}>
              {mutation.isPending ? W.sending : W.send}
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
function ReadStop({ e, v, title, answer, stop }: { e: EpisodePageView; v: EpisodeFirstStoryView; title: string | null; answer: ReturnType<typeof useAnswer>; stop: ReactNode }) {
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
        v={v}
        answer={answer}
        go={{ label: W.read.looksGood, note: naming(W.read.looksGoodNote, title), ask: naming(W.read.looksGoodAsk, title) }}
        change={W.read.change}
        changeLabel={W.read.changeLabel}
        changePlaceholder={W.read.changePlaceholder}
        changeNote={W.read.changeNote}
        stop={stop}
      />
    </div>
  );
}

/**
 * KI-1008: "Which story next?": the stories that can be asked for, each with its one-line pitch, one marked. A story is
 * marked here and asked for with the button under it, never by a tap on the list. One story alone is only named.
 */
function NextStories({ options, picked, disabled, onPick }: { options: readonly NextStoryOption[]; picked: string; disabled: boolean; onPick: (key: string) => void }) {
  const [all, setAll] = useState(false);
  const choice = nextChoice(options, picked, all);
  if (!choice) return null;
  const words = (o: NextStoryOption) => (
    <span className="min-w-0 space-y-0.5">
      <span className="block text-base leading-snug font-semibold break-words text-stone-900">“{o.title}”</span>
      <span className="block text-sm leading-snug break-words text-stone-700">{o.pitch}</span>
    </span>
  );
  if (options.length === 1) {
    return (
      <div className="space-y-1.5" data-next-stories={1}>
        <h3 className="text-base font-semibold text-stone-900">{W.next.only}</h3>
        <div className="rounded-lg border border-stone-200 bg-white px-3 py-2.5">{words(choice.picked)}</div>
      </div>
    );
  }
  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled} data-next-stories={options.length}>
      <legend className="mb-1.5 text-base font-semibold text-stone-900">{W.next.title}</legend>
      {choice.shown.map((o) => {
        const on = o.key === choice.picked.key;
        return (
          <label key={o.key} className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-lg bg-white px-3 py-2.5 ${on ? 'ring-2 ring-stone-900' : 'ring-1 ring-stone-300'}`} data-next-story={o.key}>
            <input type="radio" name="next-story" className="mt-0.5 size-5 shrink-0 accent-stone-900" checked={on} onChange={() => onPick(o.key)} />
            {words(o)}
          </label>
        );
      })}
      {choice.folded > 0 && (
        <button type="button" onClick={() => setAll(true)} className="min-h-11 w-full rounded-lg px-3 text-sm font-medium text-stone-900 underline underline-offset-2" data-next-more>
          {fill(W.next.more, { n: choice.folded })}
        </button>
      )}
    </fieldset>
  );
}

/** The second stop: the finished story with its captions, the Judge's notes, the answers. */
function WatchStop({ e, v, title, answer, stop }: { e: EpisodePageView; v: EpisodeFirstStoryView; title: string | null; answer: ReturnType<typeof useAnswer>; stop: ReactNode }) {
  const [picked, setPicked] = useState<string | null>(null);
  // KI-909: what "Make the rest" may spend, from the budget the page holds; where its room is short, how to raise it.
  // What the one tap starts straight away, and what then runs with no tap, are priced on the episode's open hold.
  const budget = e.progress.budget;
  const canRaise = canChangeBudget(e.status);
  const rest = makeRestPrices(e.openHold);
  const restNote = makeRestNote({ stories: v.rest.stories, title: v.story?.title, firstCostUsd: v.rest.spentUsd, budget, canRaise, ...rest });
  // KI-1008: one story next, where one can be asked for: the main answer, with the room for that story alone; all the
  // others at once stand under it, unless that one story is all that is left.
  const options = v.next ?? [];
  const next = nextChoice(options, picked)?.picked ?? null;
  const last = v.rest.stories <= 1;
  const short = next ? makeNextMoney(budget, e.storyCapUsd).short : makeRestMoney(budget, v.rest.stories).short;
  const go: Going = next
    ? {
        key: next.key,
        label: naming(W.next.make, next.title),
        ask: naming(W.next.ask, next.title),
        note: makeNextNote({ title: next.title, last, watched: { title: v.story?.title, costUsd: v.rest.spentUsd }, budget, shareUsd: e.storyCapUsd, canRaise, ...makeNextPrices(e.openHold) }),
      }
    : { label: W.watch.makeRest, ask: W.watch.makeRestAsk, note: restNote };
  return (
    <div className="space-y-3" data-watch-stop>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold break-words text-stone-900">{naming(W.watch.title, title)}</h2>
        <p className="text-sm leading-snug break-words text-stone-600">{naming(W.watch.lead, title)}</p>
      </div>
      {v.video && <FinishedStory video={v.video} />}
      <Judge v={v} />
      <StopActions
        v={v}
        answer={answer}
        pick={next && <NextStories options={options} picked={next.key} disabled={answer.mutation.isPending} onPick={setPicked} />}
        go={go}
        all={next && !last ? { label: W.next.all, ask: W.next.allAsk, note: restNote, line: makeAllLine(v.rest.stories, rest.startsUsd) } : null}
        goFirst={
          short && canRaise ? (
            <a href="#episode-budget" className={`${primary} flex items-center justify-center`} data-raise-budget>
              {BUDGET_WORDS.open}
            </a>
          ) : null
        }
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

/** The story's video, with captions from the narration it was timed on. */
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
function Notes({ v, title, n, channelName }: { v: EpisodeFirstStoryView; title: string | null; n: number; channelName: string }) {
  return (
    <section className="space-y-2" data-first-story-notes>
      <h3 className="text-base font-semibold break-words text-stone-900">{notesTitle(title, n)}</h3>
      <p className="text-sm text-stone-600">{W.notes.carried}</p>
      <ul className="space-y-2">
        {v.notes.map((n) => (
          <ReviewNoteItem key={n.id} note={n} channelName={channelName} touch />
        ))}
      </ul>
    </section>
  );
}
