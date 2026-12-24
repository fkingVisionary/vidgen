import { EPISODE_FINAL_WORDS, whyChipsFor, type EpisodeFinalView, type EpisodePrivacy, type WhyChipKey } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { episodesApi } from '../../api.ts';
import {
  WATCH_WORDS,
  approveRequest,
  asksForNoCopy,
  chapterTime,
  confirmRows,
  failedWords,
  finalRefusal,
  fromLocalInput,
  initialChoice,
  needsKind,
  rejectRequest,
  timeProblem,
  toLocalInput,
  togglePlace,
  uploadingTitleOf,
  whenWords,
  type FinalChoice,
} from '../../episode-final-plan.ts';
import { usd } from '../../making-plan.ts';
import { thumbnailStyleName } from '../../thumbnail-styles.ts';
import { VideoPlayer } from '../player.tsx';
import { AboutLocal } from '../progress.tsx';
import { Details, Spinner } from './sheet.tsx';
import { WhyChips, rejectChips, rememberWhy, sendWhyTags } from '../WhyRow.tsx';

/**
 * Watch and approve (05, Gate 2 of an episode): the player with its chapters, the Judge in one line, the title and
 * the thumbnail picked from three, when and how it goes out, Approve (a confirm sheet restates the channel, the
 * account, the title, the thumbnail, the privacy and the time, and uploads on its own tap) and "Not this one" (where
 * it is wrong, in decideFinal's places, and one optional line). Then the upload going on, and what went out.
 */

const green = 'flex min-h-12 items-center justify-center rounded-lg bg-emerald-700 px-4 text-base font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-stone-300 disabled:text-stone-600';
const plain = 'flex min-h-12 items-center justify-center rounded-lg border border-stone-300 bg-white px-4 text-base font-semibold text-stone-900 hover:bg-stone-50 disabled:cursor-not-allowed disabled:text-stone-400';

function useRefresh(id: string) {
  const qc = useQueryClient();
  return (final?: EpisodeFinalView) => {
    if (final) qc.setQueryData(['episode-final', id], final);
    void qc.invalidateQueries({ queryKey: ['episode-final', id] });
    void qc.invalidateQueries({ queryKey: ['episode', id] });
    void qc.invalidateQueries({ queryKey: ['episodes'] });
    void qc.invalidateQueries({ queryKey: ['inbox'] });
  };
}

/**
 * A bottom sheet over the page (a dialog), closed by its own buttons. What is above scrolls; a `foot` (the sheet's
 * buttons, and the line that says what is still missing) never leaves the screen, however short the phone.
 */
function Sheet({ label, children, foot, onClose }: { label: string; children: ReactNode; foot?: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-stone-900/40 md:items-center" data-sheet={label}>
      <div role="dialog" aria-modal="true" aria-label={label} className="flex max-h-[92dvh] w-full max-w-lg flex-col rounded-t-2xl bg-white px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl md:rounded-2xl">
        <div className="-mx-4 min-h-0 flex-1 overflow-y-auto px-4" data-sheet-body>
          {children}
        </div>
        {foot && (
          <div className="shrink-0" data-sheet-foot>
            {foot}
          </div>
        )}
      </div>
    </div>
  );
}

/** The player, full width on a phone, with a chapter button per chapter that seeks to it. */
function Player({ v }: { v: EpisodeFinalView }) {
  const ref = useRef<HTMLVideoElement>(null);
  const cut = v.cut!;
  const seek = (ms: number) => {
    const el = ref.current;
    if (!el) return;
    el.currentTime = ms / 1000;
    void el.play().catch(() => undefined);
  };
  return (
    <div className="space-y-2.5">
      <div className="-mx-4 bg-black md:mx-0 md:overflow-hidden md:rounded-lg">
        {cut.videoUrl ? <VideoPlayer ref={ref} src={cut.videoUrl} captions={cut.captionsUrl ? { url: cut.captionsUrl } : null} className="aspect-video w-full bg-black" data-final-player /> : null}
      </div>
      {cut.watchCopy && (
        <p className="text-xs text-stone-500" data-watch-copy>
          {EPISODE_FINAL_WORDS.watchCopy}
        </p>
      )}
      {cut.chapters.length > 0 && (
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0" aria-label="Chapters" data-chapters>
          {cut.chapters.map((c) => (
            <button key={`${c.segmentKey}-${c.startMs}`} type="button" onClick={() => seek(c.startMs)} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-white px-4 text-sm whitespace-nowrap text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50">
              <span className="font-semibold">{c.title}</span>
              <span className="text-stone-500 tabular-nums">{chapterTime(c.startMs)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The Judge in one line (its verdict bold), and the final check's line under it. */
function Verdicts({ v }: { v: EpisodeFinalView }) {
  if (!v.judge && !v.qa) return null;
  const lead = v.judge ? EPISODE_FINAL_WORDS.judge[v.judge.verdict] : '';
  const rest = v.judge ? v.judge.line.slice(lead.length).trim() : '';
  return (
    <div className="flex items-start gap-2.5" data-judge>
      <span className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full ${v.judge?.ready ? 'bg-emerald-600' : 'bg-amber-500'}`} aria-hidden="true">
        <svg viewBox="0 0 24 24" className="size-4 text-white" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
          {v.judge?.ready ? <path d="m5 12 5 5 9-10" /> : <path d="M12 7v6M12 17h.01" />}
        </svg>
      </span>
      <div className="min-w-0 space-y-0.5">
        {v.judge && (
          <p className="text-[15px] leading-snug break-words text-stone-800">
            <b className="font-semibold text-stone-900">{lead}</b> {rest}
          </p>
        )}
        {v.qa && <p className="text-sm leading-snug text-stone-600">{v.qa.line}</p>}
      </div>
    </div>
  );
}

function Radio({ on }: { on: boolean }) {
  return <span className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full border-2 ${on ? 'border-stone-900' : 'border-stone-400'}`} aria-hidden="true">{on && <span className="size-3 rounded-full bg-stone-900" />}</span>;
}

function PickHeading({ label, n }: { label: string; n: number }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <h2 className="text-sm font-semibold text-stone-700">{label}</h2>
      {n > 1 && <span className="text-sm text-stone-600">{WATCH_WORDS.pickOne(n)}</span>}
    </div>
  );
}

function Titles({ v, choice, set }: { v: EpisodeFinalView; choice: FinalChoice; set: (c: FinalChoice) => void }) {
  const titles = v.package?.titles ?? [];
  if (titles.length === 0) return null;
  return (
    <fieldset className="space-y-1" data-titles>
      <legend className="sr-only">{WATCH_WORDS.title}</legend>
      <PickHeading label={WATCH_WORDS.title} n={titles.length} />
      {titles.map((t) => (
        <label key={t} className="flex min-h-11 cursor-pointer items-center gap-3 py-1">
          <input type="radio" name="title" className="sr-only" checked={choice.title === t} onChange={() => set({ ...choice, title: t })} />
          <Radio on={choice.title === t} />
          <span className={`min-w-0 text-base leading-snug break-words ${choice.title === t ? 'font-semibold text-stone-900' : 'text-stone-800'}`}>{t}</span>
        </label>
      ))}
    </fieldset>
  );
}

function Thumbnails({ v, choice, set }: { v: EpisodeFinalView; choice: FinalChoice; set: (c: FinalChoice) => void }) {
  const thumbs = v.package?.thumbnails ?? [];
  if (thumbs.length === 0) return null;
  return (
    <fieldset className="space-y-2" data-thumbnails>
      <legend className="sr-only">{WATCH_WORDS.thumbnail}</legend>
      <PickHeading label={WATCH_WORDS.thumbnail} n={thumbs.length} />
      <div className="grid grid-cols-3 gap-2">
        {thumbs.map((t) => {
          const on = choice.thumbnail === t.layout;
          return (
            <label key={t.layout} className="flex cursor-pointer flex-col items-center gap-2">
              <input type="radio" name="thumbnail" className="sr-only" checked={on} onChange={() => set({ ...choice, thumbnail: t.layout })} aria-label={t.text || t.layout} />
              <img src={t.url} alt={t.text} className={`aspect-video w-full rounded-md bg-stone-200 object-cover ${on ? 'ring-[3px] ring-stone-900' : 'ring-1 ring-stone-300'}`} />
              <span className="text-center text-xs leading-tight text-stone-700" data-thumbnail-style={t.layout}>
                <span className="block font-medium">{thumbnailStyleName(t.layout)}</span>
                {t.text && <span className="block break-words text-stone-500">“{t.text}”</span>}
              </span>
              <Radio on={on} />
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const PRIVACIES: { value: EpisodePrivacy; label: string }[] = [
  { value: 'public', label: 'Public' },
  { value: 'unlisted', label: 'Unlisted' },
  { value: 'private', label: 'Private' },
];

/** When and how it goes out: the pilot fixed to private (with the plain note); from episode 2 public on a date, which "Change" edits. */
function WhenCard({ v, choice, set }: { v: EpisodeFinalView; choice: FinalChoice; set: (c: FinalChoice) => void }) {
  const [open, setOpen] = useState(false);
  const fixed = v.privacy.fixed;
  const privacy = fixed ? v.privacy.privacy : choice.privacy;
  const when = privacy === 'public' && choice.publishAt && !fixed ? whenWords(choice.publishAt) : WATCH_WORDS.noDate;
  const privacyWords = privacy === 'public' ? 'public' : privacy === 'unlisted' ? 'unlisted (only people with the link)' : 'private (only you see it)';
  const problem = timeProblem({ ...choice, privacy }, Date.now());
  return (
    <section className="space-y-2 rounded-xl border border-stone-200 bg-white px-4 py-3" data-when data-privacy={privacy}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-base font-semibold break-words text-stone-900" data-when-time>
            {when}
          </p>
          <p className="text-sm break-words text-stone-600">
            YouTube · {v.account.connected ? (v.account.name ?? v.channel.name) : WATCH_WORDS.accountNotConnected} · {privacyWords}
          </p>
        </div>
        {!fixed && (
          <button type="button" className="inline-flex min-h-11 shrink-0 items-center px-1 text-base text-stone-900 underline" onClick={() => setOpen(!open)} aria-expanded={open} data-change>
            {open ? WATCH_WORDS.done : WATCH_WORDS.change}
          </button>
        )}
      </div>
      {fixed && v.privacy.note && (
        <p className="text-sm leading-snug break-words text-stone-600" data-pilot-note>
          {v.privacy.note}
        </p>
      )}
      {open && !fixed && (
        <div className="space-y-3 border-t border-stone-100 pt-3">
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-stone-100 p-1" role="group" aria-label="Privacy">
            {PRIVACIES.map((p) => (
              <button
                key={p.value}
                type="button"
                aria-pressed={choice.privacy === p.value}
                className={`min-h-11 rounded-md text-sm font-medium ${choice.privacy === p.value ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600'}`}
                onClick={() => set({ ...choice, privacy: p.value, publishAt: p.value === 'public' ? (choice.publishAt ?? v.privacy.publishAt ?? v.proposedPublishAt) : choice.publishAt })}
              >
                {p.label}
              </button>
            ))}
          </div>
          {choice.privacy === 'public' ? (
            <label className="block space-y-1 text-sm text-stone-700">
              <span>Goes public on</span>
              <input
                type="datetime-local"
                className="w-full min-w-0 rounded-lg border border-stone-300 px-3 py-2.5 text-base"
                value={choice.publishAt ? toLocalInput(choice.publishAt) : ''}
                onChange={(e) => set({ ...choice, publishAt: fromLocalInput(e.target.value) })}
                data-publish-at
              />
            </label>
          ) : (
            <p className="text-sm text-stone-600">{choice.privacy === 'private' ? EPISODE_FINAL_WORDS.privacy.private : EPISODE_FINAL_WORDS.privacy.unlisted}. It goes up at once.</p>
          )}
        </div>
      )}
      {problem && (
        <p role="alert" className="text-sm text-red-700">
          {problem}
        </p>
      )}
    </section>
  );
}

/** The confirm sheet: what goes out, where and when, restated; it uploads on its own tap. */
function ConfirmSheet({ v, choice, onClose }: { v: EpisodeFinalView; choice: FinalChoice; onClose: () => void }) {
  const refresh = useRefresh(v.episodeId);
  const busy = useRef(false);
  // An earlier upload may have left a copy on the channel: the server asks once, and the tick is the owner's answer.
  const [copyAsked, setCopyAsked] = useState(false);
  const [noCopy, setNoCopy] = useState(false);
  const approve = useMutation({
    mutationFn: () => episodesApi.decideFinal(v.episodeId, approveRequest(v, choice, copyAsked && noCopy)),
    onError: (err: Error) => {
      if (asksForNoCopy(err.message)) setCopyAsked(true);
    },
    onSuccess: (r) => {
      rememberWhy(v.episodeId, r.decision.ownerDecision, whyChipsFor({ kind: 'GATE2_APPROVE', overruled: r.decision.ownerDecision?.overruled === true }));
      refresh(r.final);
      onClose();
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const rows = confirmRows(v, choice);
  const thumb = v.package?.thumbnails.find((t) => t.layout === choice.thumbnail) ?? null;
  const row = (label: string, value: ReactNode, key: string) => (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 py-2" data-confirm-row={key}>
      <dt className="text-sm text-stone-500">{label}</dt>
      <dd className="text-sm break-words text-stone-900">{value}</dd>
    </div>
  );
  return (
    <Sheet label={WATCH_WORDS.confirmTitle} onClose={onClose}>
      <h2 className="text-lg font-semibold text-stone-900">{WATCH_WORDS.confirmTitle}</h2>
      <dl className="mt-2 divide-y divide-stone-100">
        {row(WATCH_WORDS.confirmChannel, v.channel.name, 'channel')}
        {row(WATCH_WORDS.confirmAccount, v.account.name ?? WATCH_WORDS.accountUnknown, 'account')}
        {row(WATCH_WORDS.confirmTitleRow, <b className="font-semibold">{choice.title}</b>, 'title')}
        {row(WATCH_WORDS.confirmThumbnail, thumb ? <img src={thumb.url} alt={thumb.text} className="aspect-video w-36 rounded-md object-cover ring-1 ring-stone-300" /> : '—', 'thumbnail')}
        {row(WATCH_WORDS.confirmPrivacy, rows.privacy, 'privacy')}
        {row(WATCH_WORDS.confirmTime, rows.time, 'time')}
      </dl>
      {v.privacy.fixed && v.privacy.note && <p className="mt-1 text-xs leading-snug text-stone-600">{v.privacy.note}</p>}
      {approve.isError && (
        <p role="alert" className="mt-3 text-sm break-words text-red-700" data-refusal>
          {finalRefusal(approve.error.message)}
        </p>
      )}
      {copyAsked && (
        <label className="mt-3 flex min-h-11 items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm leading-snug text-amber-950" data-no-copy>
          <input type="checkbox" className="size-5 shrink-0 accent-amber-900" checked={noCopy} onChange={(ev) => setNoCopy(ev.target.checked)} />
          {WATCH_WORDS.noCopy}
        </label>
      )}
      <div className="mt-4 flex gap-2">
        <button
          type="button"
          className={`${green} flex-[1.4]`}
          disabled={approve.isPending || (copyAsked && !noCopy)}
          onClick={() => {
            if (busy.current) return;
            busy.current = true;
            approve.mutate();
          }}
          data-upload
        >
          {approve.isPending ? WATCH_WORDS.uploading : WATCH_WORDS.upload}
        </button>
        <button type="button" className={`${plain} flex-1`} onClick={onClose}>
          {WATCH_WORDS.back}
        </button>
      </div>
    </Sheet>
  );
}

/** "Not this one": where it is wrong (decideFinal's places as buttons), what is said or shown, one optional line. */
function NotThisOneSheet({ v, onClose }: { v: EpisodeFinalView; onClose: () => void }) {
  const refresh = useRefresh(v.episodeId);
  const [picked, setPicked] = useState<string[]>([]);
  const [kind, setKind] = useState<'words' | 'visual' | null>(null);
  const [line, setLine] = useState('');
  const [tags, setTags] = useState<WhyChipKey[]>([]);
  const busy = useRef(false);
  const places = v.sendBack.places;
  const req = rejectRequest(v, picked, kind, line);
  const stop = picked.includes('EPISODE');
  const reject = useMutation({
    mutationFn: () => episodesApi.decideFinal(v.episodeId, req.input!),
    onSuccess: (r) => {
      sendWhyTags(r.decision.ownerDecision, tags.filter((t) => rejectChips(kind).includes(t)));
      refresh(r.final);
      onClose();
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const chip = (on: boolean, danger = false) =>
    `inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium text-left ${on ? (danger ? 'bg-red-700 text-white' : 'bg-stone-900 text-white') : 'bg-white text-stone-800 ring-1 ring-stone-300 hover:bg-stone-50'}`;
  return (
    <Sheet
      label={WATCH_WORDS.whatWrong}
      onClose={onClose}
      foot={
        <>
          {/* What is still missing, over the button it keeps off: under the buttons it was below the screen's edge on a short phone. */}
          {!req.input && req.problem && (
            <p className="mt-3 text-center text-sm text-stone-600" data-reject-problem>
              {req.problem}
            </p>
          )}
          <div className={`flex gap-2 ${!req.input && req.problem ? 'mt-2' : 'mt-4'}`}>
            <button
              type="button"
              className={`flex min-h-12 flex-[2] items-center justify-center rounded-lg px-4 text-base font-semibold text-white disabled:cursor-not-allowed disabled:bg-stone-300 disabled:text-stone-600 ${stop ? 'bg-red-700 hover:bg-red-800' : 'bg-stone-900 hover:bg-stone-700'}`}
              disabled={!req.input || reject.isPending}
              onClick={() => {
                if (busy.current || !req.input) return;
                busy.current = true;
                reject.mutate();
              }}
              data-send-back
            >
              {reject.isPending ? WATCH_WORDS.uploading : stop ? WATCH_WORDS.stopIt : WATCH_WORDS.sendBack}
            </button>
            <button type="button" className={`${plain} flex-1`} onClick={onClose}>
              {WATCH_WORDS.back}
            </button>
          </div>
        </>
      }
    >
      <h2 className="text-lg font-semibold text-stone-900">{WATCH_WORDS.whatWrong}</h2>
      <div className="mt-3 space-y-4">
        <div className="space-y-2">
          <p className="text-sm font-semibold text-stone-700">{WATCH_WORDS.where}</p>
          <div className="flex flex-wrap gap-2" data-places>
            {places.map((p) => (
              <button key={p.key} type="button" aria-pressed={picked.includes(p.key)} className={chip(picked.includes(p.key), p.key === 'EPISODE')} onClick={() => setPicked(togglePlace(picked, p.key, places))} data-place={p.key}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
        {needsKind(picked, places) && (
          <div className="space-y-2">
            <p className="text-sm font-semibold text-stone-700">{WATCH_WORDS.which}</p>
            <div className="flex flex-wrap gap-2" data-kinds>
              {v.sendBack.kinds.map((k) => (
                <button key={k.kind} type="button" aria-pressed={kind === k.kind} className={chip(kind === k.kind)} onClick={() => setKind(k.kind)} data-kind={k.kind}>
                  {k.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {!stop && <WhyChips chips={rejectChips(kind)} selected={tags} onChange={setTags} />}
        <label className="block space-y-1">
          <span className="text-sm font-semibold text-stone-700">{WATCH_WORDS.line}</span>
          <input className="w-full min-w-0 rounded-lg border border-stone-300 px-3 py-2.5 text-base" value={line} maxLength={1500} placeholder={WATCH_WORDS.linePlaceholder} onChange={(e) => setLine(e.target.value)} data-reject-line />
        </label>
        {stop && (
          <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-900 ring-1 ring-red-200" data-stop-warning>
            {WATCH_WORDS.stopWarning}
          </p>
        )}
        {reject.isError && (
          <p role="alert" className="text-sm break-words text-red-700" data-refusal>
            {finalRefusal(reject.error.message)}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/** The page at Gate 2. */
export function WatchApprove({ v }: { v: EpisodeFinalView }) {
  const [choice, setChoice] = useState<FinalChoice>(() => initialChoice(v));
  const [sheet, setSheet] = useState<'confirm' | 'reject' | null>(null);
  // A new cut on the page: its own proposal.
  const cutId = v.cut?.id ?? null;
  const seen = useRef(cutId);
  useEffect(() => {
    if (seen.current === cutId) return;
    seen.current = cutId;
    setChoice(initialChoice(v));
  }, [cutId, v]);
  if (!v.cut) return <p className="text-sm text-stone-600">{EPISODE_FINAL_WORDS.cannot.noCut}</p>;
  const failed = v.publication?.status === 'FAILED' ? v.publication : null;
  const problem = timeProblem({ ...choice, privacy: v.privacy.fixed ? v.privacy.privacy : choice.privacy }, Date.now());
  const notConnected = v.account.configured && !v.account.connected;
  return (
    <div className="space-y-5" data-watch-approve={v.pilot ? 'pilot' : 'episode'}>
      <Player v={v} />
      {failed && (
        <section className="space-y-1 rounded-lg border-2 border-amber-400 bg-amber-50 px-3.5 py-3" data-upload-failed>
          <p className="text-sm font-semibold break-words text-stone-900">{failedWords(failed).title}</p>
          <p className="text-sm text-stone-700">{failedWords(failed).note}</p>
          <Details text={failed.error} />
        </section>
      )}
      <Verdicts v={v} />
      {v.cut.stale ? (
        <p className="rounded-lg bg-sky-50 px-3.5 py-3 text-sm break-words text-sky-950 ring-1 ring-sky-200" role="status" data-sent-back>
          {v.cannotApprove === EPISODE_FINAL_WORDS.cannot.stale || v.cannotApprove === EPISODE_FINAL_WORDS.cannot.sentBack ? v.cannotApprove : WATCH_WORDS.sentBack}
        </p>
      ) : (
        <>
          <Titles v={v} choice={choice} set={setChoice} />
          <Thumbnails v={v} choice={choice} set={setChoice} />
          {v.package?.creditsNote && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-3 text-sm leading-snug break-words text-amber-950" data-credits-note>
              {v.package.creditsNote}
            </p>
          )}
          <WhenCard v={v} choice={choice} set={setChoice} />
          {!v.canApprove && v.cannotApprove && (
            <p className="flex flex-wrap items-center gap-x-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm leading-snug break-words text-amber-900" data-cannot-approve>
              <span className="min-w-0 flex-1 py-1">{v.cannotApprove}</span>
              {notConnected && (
                <a href={v.account.connectHref} className="inline-flex min-h-11 items-center px-1 font-semibold underline" data-connect>
                  {WATCH_WORDS.connect}
                </a>
              )}
            </p>
          )}
          <div className="space-y-2">
            <div className="flex gap-2">
              <button type="button" className={`${green} flex-[1.4]`} disabled={!v.canApprove || problem !== null || !choice.title} onClick={() => setSheet('confirm')} data-approve>
                {WATCH_WORDS.approve}
              </button>
              <button type="button" className={`${plain} flex-1`} disabled={!v.canSendBack} onClick={() => setSheet('reject')} data-not-this-one>
                {WATCH_WORDS.notThis}
              </button>
            </div>
            <p className="text-center text-sm text-stone-500">{WATCH_WORDS.nothingUntil}</p>
          </div>
        </>
      )}
      {sheet === 'confirm' && <ConfirmSheet v={v} choice={choice} onClose={() => setSheet(null)} />}
      {sheet === 'reject' && <NotThisOneSheet v={v} onClose={() => setSheet(null)} />}
    </div>
  );
}

/** The cost: spent so far, or the final cost once it is out, against the cap. */
function Cost({ v, final }: { v: EpisodeFinalView; final: boolean }) {
  return (
    <p className="text-sm text-stone-600 tabular-nums" data-final-cost>
      {final ? WATCH_WORDS.finalCost : WATCH_WORDS.spentSoFar}: <b className={`font-semibold ${v.cost.over ? 'text-red-700' : 'text-stone-900'}`}>{usd(v.cost.spentUsd)}</b> of {usd(v.cost.capUsd ?? 0)}
      <AboutLocal usd={v.cost.spentUsd} ofUsd={v.cost.capUsd} lead=" · " className="" />
    </p>
  );
}

/** Approved: the upload going on (the page is read again every few seconds). */
export function Uploading({ v }: { v: EpisodeFinalView }) {
  const p = v.publication;
  const waiting = p?.status === 'WAITING';
  return (
    <section className="space-y-3 rounded-xl border border-stone-200 bg-white px-4 py-4" aria-live="polite" data-uploading={p?.status ?? 'SCHEDULED'}>
      <div className="flex items-start gap-3">
        {waiting ? <span className="mt-[5px] size-2.5 shrink-0 rounded-full bg-stone-400 ring-4 ring-stone-200" aria-hidden="true" /> : <Spinner />}
        <div className="min-w-0 space-y-0.5">
          <p className="text-base font-semibold break-words text-stone-900">{uploadingTitleOf(p)}</p>
          <p className="text-sm text-stone-600">{WATCH_WORDS.uploadingNote}</p>
          {waiting && <Details text={p?.error ?? null} />}
        </div>
      </div>
      {p && (
        <div className="space-y-0.5 border-t border-stone-100 pt-3 text-sm text-stone-700">
          <p className="font-semibold break-words text-stone-900">{p.title}</p>
          <p>
            YouTube · {v.account.name ?? v.channel.name} · {p.privacy}
            {p.publishAt ? ` · public on ${whenWords(p.publishAt)}` : ''}
          </p>
        </div>
      )}
      <Cost v={v} final={false} />
    </section>
  );
}

/** Out: the link, the privacy it went out with, the final cost; for the pilot, plainly that it is private and how it goes public. */
export function WentOut({ v }: { v: EpisodeFinalView }) {
  const p = v.publication;
  const thumb = v.package?.thumbnails.find((t) => t.layout === v.package?.proposedThumbnail) ?? v.package?.thumbnails[0] ?? null;
  const ahead = p?.publishAt && new Date(p.publishAt).getTime() > Date.now();
  // "Next episode" only while the channel has none being made (the same list Making reads).
  const open = useQuery({ queryKey: ['episodes', 'open'], queryFn: () => episodesApi.list(true) });
  const another = open.data ? open.data.some((o) => o.channel.id === v.channel.id && o.id !== v.episodeId) : true;
  return (
    <section className="space-y-3 rounded-xl border border-stone-200 bg-white px-4 py-4" data-went-out={p?.privacy ?? 'unknown'}>
      <div className="flex items-start gap-3">
        {thumb && <img src={thumb.url} alt="" className="aspect-video w-32 shrink-0 rounded-md object-cover ring-1 ring-stone-200" />}
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-semibold tracking-wide text-emerald-800 uppercase">{ahead ? WATCH_WORDS.scheduledTitle(whenWords(p!.publishAt!)) : WATCH_WORDS.outTitle}</p>
          <p className="text-base leading-snug font-semibold break-words text-stone-900">{p?.title ?? v.title}</p>
          {p && <p className="text-sm text-stone-600">{WATCH_WORDS.wentOutAs(p.privacy)}</p>}
        </div>
      </div>
      {/* KI-930: it is out, but its thumbnail could not be set. Said in one plain sentence with what to do, beside how
          it went out; why it was not set is folded under "Details". */}
      {p?.thumbnailSentence && (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-sm leading-snug break-words text-amber-950 ring-1 ring-amber-200" role="status" data-thumbnail-not-set>
          <p>{p.thumbnailSentence}</p>
          <Details text={p.thumbnailNote} />
        </div>
      )}
      {v.pilot && p?.privacy === 'private' && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm leading-snug break-words text-amber-950 ring-1 ring-amber-200" data-pilot-private>
          {WATCH_WORDS.pilotPrivate}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-stone-100 pt-3">
        {p?.url ? (
          <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 text-base font-semibold text-stone-900 underline" data-youtube-link>
            {WATCH_WORDS.openOnYouTube}
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
            </svg>
          </a>
        ) : (
          <span />
        )}
        <Cost v={v} final />
      </div>
      {!another && (
        <Link to={`/new?channel=${encodeURIComponent(v.channel.slug)}`} className="inline-flex min-h-11 items-center text-sm text-stone-700 underline" data-next-episode-link>
          {WATCH_WORDS.nextEpisode(v.channel.name)}
        </Link>
      )}
    </section>
  );
}
