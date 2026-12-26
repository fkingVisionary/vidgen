import { ANIMATION_RENDER_LIST_LIMIT, LOOK_BROKEN_MAX, RENDER_WORDS_MAX, lookTiers, missingByReason, startedWords, type AnimationEstimateView, type AnimationRenderReport, type AnimationRenderSummaryView, type AnimationRenderView, type EpisodeUseView, type ProjectDetailView, type WatchedScene } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import {
  RENDER_STATUS_WORDS,
  againRequest,
  castItemText,
  askedSaid,
  castReviewSaid,
  checkName,
  confirmKey,
  confirmText,
  costText,
  cueRange,
  estimateText,
  informs,
  lastLikeText,
  lastStepWords,
  levelsText,
  lookWords,
  mockText,
  pillWord,
  plainReason,
  progressWords,
  renderLabel,
  renderLine,
  renderProgressEvent,
  renderRequest,
  renderRetry,
  scenesText,
  sourcesText,
  speedText,
  type ReportRead,
  type VersionChoice,
} from '../animation-plan.ts';
import { judgeAsk, judgePractice, requesterWords, retryAsk } from '../ask-plan.ts';
import { FIX_WORDS, fixPlan } from '../first-story-plan.ts';
import { formatDate, formatLength, withLocal } from '../format.ts';
import { fixTargetWords, sceneName, verdictWords } from '../judge-plan.ts';
import { pickable } from '../lifecycle-plan.ts';
import { ANCHORS } from '../next-step.ts';
import { AskFirst } from './ask-first.tsx';
import { StoryPlayer } from './episode/EpisodeProgress.tsx';
import { Details } from './episode/sheet.tsx';
import { ReviewNoteItem, useChannelChange } from './review-notes.tsx';
import { input, pill, primary, secondary } from './ui.ts';

/**
 * The Animation page's parts: the project's channel, the render form (the
 * approved version, the server's estimate, the confirmation tied to exactly
 * that request and estimate, and the paid button), a running render's
 * progress, the renders, and one render — its video, its report in plain
 * words and its review notes, each of which can become a channel rule.
 */

/** The queries a render request makes stale. */
const KEYS = ['project', 'projects', 'renders', 'animation-estimate', 'render-again'];

const STATUS_TONE: Record<AnimationRenderView['status'], string> = { QUEUED: 'bg-stone-100 text-stone-700', RUNNING: 'bg-sky-100 text-sky-800', SUCCEEDED: 'bg-emerald-100 text-emerald-800', FAILED: 'bg-red-100 text-red-800' };

export function RenderStatusBadge({ status }: { status: AnimationRenderView['status'] }) {
  return <span className={`${pill} ${STATUS_TONE[status]}`}>{RENDER_STATUS_WORDS[status]}</span>;
}

// ── The channel ──────────────────────────────────────────────────────────────

/** The channel the project belongs to (its guide, cast and music), or a choice of one: a review note becomes a rule of a channel. */
export function ChannelLine({ project: p, channel }: { project: ProjectDetailView; channel: AnimationEstimateView['channel'] | undefined }) {
  const channels = useQuery({ queryKey: ['channels'], queryFn: api.channels, enabled: channel === null });
  const [choice, setChoice] = useState('');
  const queryClient = useQueryClient();
  const set = useMutation({
    mutationFn: (ref: string) => api.setProjectChannel(p.id, ref),
    onSuccess: () => {
      for (const key of [...KEYS, 'channels', 'project-guide']) void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  if (channel === undefined) return null;
  if (channel)
    return (
      <p className="text-sm text-stone-700" data-channel={channel.slug}>
        Channel:{' '}
        <Link to={`/channels/${channel.slug}`} className="inline-flex min-h-11 items-center font-medium underline">
          {channel.name}
        </Link>{' '}
        <span className="text-xs text-stone-500">— its style guide, cast and music are used, and review notes become its rules.</span>
      </p>
    );
  const list = pickable(channels.data ?? []); // a paused channel takes no project
  return (
    <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" data-no-channel>
      <p>This project belongs to no channel: its render uses no channel’s style guide or music, and a review note cannot become a rule.</p>
      {list.length > 0 && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1 basis-48">
            <span className="block text-xs">Channel</span>
            <select value={choice} onChange={(e) => setChoice(e.target.value)} className={input} aria-label="Channel">
              <option value="">Choose a channel</option>
              {list.map((c) => (
                <option key={c.id} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className={primary} disabled={!choice || set.isPending} onClick={() => set.mutate(choice)}>
            Put the project in this channel
          </button>
        </div>
      )}
      {set.error && <p className="text-xs break-words text-red-700">{plainReason(set.error.message)}</p>}
    </div>
  );
}

// ── The render form ──────────────────────────────────────────────────────────

/**
 * Render an approved version: the server's estimate first, then a
 * confirmation that belongs to exactly this request and this estimate (a
 * new version or a new estimate asks again), then the paid button. Refused
 * with the server's reason where a render cannot start now.
 *
 * KI-984: once the project has a finished video (`watching`: the one open on the page, null: another is), what should
 * be different can be said in words, which are the render's fixes. And of a story whose video its episode already has,
 * the form says so, and offers to have the new one used instead: a render of it was paid for, and changed nothing.
 */
export function RenderForm({ project: p, choices, chosen, watching = null, onChoose, onStarted }: { project: ProjectDetailView; choices: VersionChoice[]; chosen: VersionChoice | null; watching?: string | null; onChoose: (id: string) => void; onStarted: (renderId: string) => void }) {
  const estimate = useQuery({ queryKey: ['animation-estimate', p.slug, chosen?.id ?? null], queryFn: () => api.animationEstimate(p.slug, chosen!.id), enabled: !!chosen, retry: false });
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const again = useQuery({ queryKey: ['render-again', p.slug, watching], queryFn: () => api.renderAgain(p.slug, watching ?? undefined), enabled: !!chosen, retry: 1 });
  const watched = again.data?.watched ?? null;
  const inEpisode = again.data?.episode ?? null;
  const [words, setWords] = useState('');
  const [useInEpisode, setUseInEpisode] = useState(false);
  const queryClient = useQueryClient();
  const send = useMutation({
    mutationFn: (e: AnimationEstimateView) =>
      api.startRender(p.id, { ...renderRequest(e), ...againRequest({ words, watchedRenderId: watched?.renderId ?? null, useInEpisode: useInEpisode && !!inEpisode?.canUse }) }),
    onSuccess: (r) => {
      setConfirmed(null);
      setWords('');
      setUseInEpisode(false);
      for (const key of [...KEYS, 'review-notes', 'episode']) void queryClient.invalidateQueries({ queryKey: [key] });
      onStarted(r.render.id);
    },
  });
  const chooseLook = useMutation({
    mutationFn: (look: 'MODERN' | 'PERIOD' | null) => api.chooseLook(p.id, look),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['animation-estimate'] }),
  });
  const e = estimate.data;
  const look = e ? lookWords(e) : null;
  const lastLike = e ? lastLikeText(e) : null;
  const key = e ? confirmKey(e) : null;
  const disabled = choices.filter((c) => c.reason);
  return (
    <section id={ANCHORS.render} className="scroll-mt-4 space-y-3 rounded-lg border-2 border-sky-300 bg-white p-4 text-sm" data-render-form>
      <h2 className="text-base font-semibold text-stone-900">Render the animated video</h2>
      {!choices.some((c) => !c.reason) ? (
        <p className="text-stone-600" data-render-blocked>
          No storyboard version is approved yet: only an approved version is rendered.{' '}
          <Link to={`/projects/${p.slug}/storyboard`} className="inline-flex min-h-11 items-center underline">
            Open the storyboard
          </Link>
        </p>
      ) : (
        <>
          <label className="block min-w-0">
            <span className="block text-xs text-stone-500">Storyboard version</span>
            <select value={chosen?.id ?? ''} onChange={(ev) => onChoose(ev.target.value)} className={input} aria-label="Storyboard version to render">
              {choices.map((c) => (
                <option key={c.id} value={c.id} disabled={!!c.reason}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          {disabled.length > 0 && (
            <ul className="space-y-0.5 text-xs text-stone-500" data-version-reasons>
              {disabled.map((c) => (
                <li key={c.id}>{c.reason}.</li>
              ))}
            </ul>
          )}
          {estimate.isPending && <p className="text-stone-500">Working out the estimate…</p>}
          {estimate.isError && <p className="break-words text-red-700">Could not work out the estimate: {plainReason(estimate.error.message)}</p>}
          {e && (
            <>
              <div>
                <p className="text-xs text-stone-500">Estimate</p>
                <p className="text-base font-medium text-stone-900" data-estimate>
                  {estimateText(e)}
                </p>
                {lastLike && (
                  <p className="mt-1 text-stone-700" data-last-like>
                    {lastLike}
                  </p>
                )}
              </div>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-stone-600">
                <li>
                  {e.shots} shots: {e.stageShots} staged as cartoon scenes, {e.mappedShots} drawn as maps, charts, timelines or titles.
                </li>
                <li>
                  {e.aiCalls} model call{e.aiCalls === 1 ? '' : 's'} at most (the art director, one choreography per section, a check of every new picture, the cast review, the look review and one re-staging){e.aiUsd !== null ? `, about ${withLocal(`$${e.aiUsd.toFixed(2)}`, e.aiUsd)}` : ''}.
                </li>
                <li>
                  {e.newImages} new character, pose, prop or set image{e.newImages === 1 ? '' : 's'} the channel’s library lacks{e.modelRedraws ? ` or drew with its earlier drawing model (${e.modelRedraws} drawn again)` : ''}{e.askedRedraws ? `, ${e.askedRedraws} of them asked for again on the channel’s page` : ''}{e.imagesUsd !== null ? `, about ${withLocal(`$${e.imagesUsd.toFixed(2)}`, e.imagesUsd)}` : ''} (an upper estimate: the rest is reused).
                </li>
                <li>{e.eligibleTracks ? `${e.eligibleTracks} music track${e.eligibleTracks === 1 ? '' : 's'} the channel allows.` : 'No music track the channel allows: the video would be narration only.'}</li>
                <li>Rendering, the mix and the checks run on our own server: no charge.</li>
              </ul>
              {look && (
                <div className={look.unsure ? 'space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950' : 'space-y-2'} data-story-look={e.look!.modern ? 'MODERN' : 'PERIOD'}>
                  <p>
                    <span className="font-medium">{look.line}</span>
                    {look.unsure && ` ${look.unsure}`}
                    {look.other && ' Change it now if it is wrong: its people and places are drawn once, in its first render.'}
                  </p>
                  {(look.other || look.undo) && (
                    <div className="flex flex-wrap gap-2">
                      {look.other && (
                        <button type="button" className={secondary} disabled={chooseLook.isPending} onClick={() => chooseLook.mutate(look.other!.look)} data-choose-look={look.other.look}>
                          {look.other.label}
                        </button>
                      )}
                      {look.undo && (
                        <button type="button" className={secondary} disabled={chooseLook.isPending} onClick={() => chooseLook.mutate(null)} data-choose-look="NONE">
                          {look.undo}
                        </button>
                      )}
                    </div>
                  )}
                  {chooseLook.error && <p className="break-words text-red-700">{plainReason(chooseLook.error.message)}</p>}
                </div>
              )}
              {mockText(e.mock) && <p className="text-xs text-amber-900">{mockText(e.mock)}</p>}
              {e.blocked ? (
                <>
                  <p className="rounded-md bg-amber-50 p-2 text-amber-950" data-render-refused>
                    {plainReason(e.blocked)}.
                  </p>
                  <button type="button" disabled className={`${primary} px-4`}>
                    {renderLabel(e)}
                  </button>
                </>
              ) : (
                <>
                  {watched && <RenderWords words={words} onWords={setWords} scenes={watched.storyboardId === e.storyboardId ? watched.scenes : []} />}
                  {inEpisode && <EpisodeUse use={inEpisode} on={useInEpisode} onChange={setUseInEpisode} />}
                  {/* KI-911: the whole line is the tap target (44 px at least), not the small box alone. */}
                  <label className="flex min-h-11 cursor-pointer items-start gap-2 py-1.5">
                    <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={confirmed === key} onChange={(ev) => setConfirmed(ev.target.checked ? key : null)} data-render-confirm />
                    <span>{confirmText(e)}</span>
                  </label>
                  <button type="button" disabled={send.isPending || confirmed !== key} onClick={() => send.mutate(e)} className={`${primary} px-4`} data-render-button>
                    {renderLabel(e)}
                  </button>
                </>
              )}
            </>
          )}
          {send.error && <p className="break-words text-red-700">{plainReason(send.error.message)}</p>}
        </>
      )}
      <p className="text-xs text-stone-500">
        The render turns the approved storyboard into a cut-out cartoon: the model choreographs each section from the shots, the channel’s cast library supplies characters, poses, props and sets (only what it lacks is generated), the music is placed as a score and kept under the voice, and automatic checks run before you watch it.
      </p>
    </section>
  );
}

/** What should be different in the video this time, in the owner's words (KI-984; left empty: the storyboard as it is). */
export function RenderWords({ words, onWords, scenes }: { words: string; onWords: (words: string) => void; scenes: readonly WatchedScene[] }) {
  const id = useId();
  const plan = fixPlan(words, scenes);
  return (
    <div className="space-y-1" data-render-words>
      <label htmlFor={id} className="block font-medium text-stone-900">
        What should change from the finished video? (optional)
      </label>
      <textarea id={id} value={words} onChange={(ev) => onWords(ev.target.value)} rows={3} maxLength={RENDER_WORDS_MAX} placeholder={FIX_WORDS.placeholder} className={`${input} text-base`} />
      {plan && (
        <p className="text-stone-700 tabular-nums" data-fix-plan>
          {plan}
        </p>
      )}
      <p className="text-xs text-stone-500">Your words are given to this render, and kept as a review note on that video.</p>
    </div>
  );
}

/** DIRECTOR-4: the episode has a video of this story already: said before another is paid for, with the way to use it. */
export function EpisodeUse({ use, on, onChange }: { use: EpisodeUseView; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-950" data-episode-use={use.canUse ? 'offered' : 'refused'}>
      <p className="font-medium">The episode already uses the earlier video of this story.</p>
      {use.canUse ? (
        <>
          <label className="flex min-h-11 cursor-pointer items-start gap-2 py-1.5">
            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={on} onChange={(ev) => onChange(ev.target.checked)} data-use-in-episode />
            <span>Use the new one in the episode</span>
          </label>
          <p className="text-xs">
            {on
              ? 'The episode waits for the new video and asks you about it. Once it is finished, it takes the place of the earlier one. If it is not made, you are offered the earlier one again.'
              : 'Leave it off, and the new video is made and paid for, but the episode keeps the earlier one.'}
          </p>
        </>
      ) : (
        <p>
          A new one does not change the episode. {use.why}{' '}
          {use.href && (
            <Link to={use.href} className="inline-flex min-h-11 items-center font-medium underline">
              Open the episode
            </Link>
          )}
        </p>
      )}
    </div>
  );
}

// ── Progress and the renders ─────────────────────────────────────────────────

/**
 * A render waiting or running: what it does now (the job's latest progress), updating as it goes. KI-976: and when it
 * began, with what a story's first one takes: the server says which that is, as it does on the episode's page.
 */
export function RenderProgress({ project: p, render }: {
  project: ProjectDetailView;
  render: Pick<AnimationRenderSummaryView, 'status' | 'storyboardVersion'>;
}) {
  const latest = render.status === 'RUNNING' ? renderProgressEvent(p) : null;
  const running = render.status === 'RUNNING';
  const job = running ? p.jobs.find((j) => j.type === 'ANIMATION_RENDER' && j.status === 'RUNNING') : undefined;
  const { startedAgain: again, firstRender } = job ?? {};
  const started = job ? startedWords(job.startedAt, new Date(), { again, firstRender }) : null;
  // The page reads its project again every few seconds while a job runs, so the time is told afresh with it.
  const last = latest ? lastStepWords(latest.createdAt, Date.now()) : null;
  return (
    <div id={ANCHORS.progress} className="scroll-mt-4 rounded-md bg-sky-50 p-3 text-sm text-sky-900" role="status" data-render-running>
      <p className="font-medium">
        {render.status === 'QUEUED' ? 'Waiting to start' : 'Rendering'} the animated video of storyboard v{render.storyboardVersion}: choreography, cast images, the render, the mix, then the checks. This page updates as it goes.
      </p>
      {started && <p className="mt-1 text-sm break-words" data-started>{started}</p>}
      {/* KI-911: the job's own progress line names frames and parts; said in plain words, and only once it runs. */}
      {latest && <p className="mt-1 text-sm break-words">{progressWords(latest.message)}</p>}
      {last && (
        <p className={last.quiet ? 'mt-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-sm break-words text-amber-900' : 'mt-0.5 text-sm text-sky-800'} data-last-step={last.quiet ? 'quiet' : 'moving'}>
          {last.text}
        </p>
      )}
    </div>
  );
}

/** The project's newest renders: no more than ANIMATION_RENDER_LIST_LIMIT of them, which the list says where it is full. */
export function RendersList({ renders, selected, onSelect }: { renders: AnimationRenderSummaryView[]; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <section className="space-y-2" data-renders>
      <h2 className="text-base font-semibold text-stone-900">Renders</h2>
      {!renders.length ? (
        <p className="text-sm text-stone-500">No render yet.</p>
      ) : (
        <ul className="space-y-2">
          {renders.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onSelect(r.id)}
                aria-current={r.id === selected ? 'true' : undefined}
                className={`flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-3 py-2 text-left text-sm ring-1 ${r.id === selected ? 'bg-stone-900 text-white ring-stone-900' : 'bg-white text-stone-800 ring-stone-200 hover:bg-stone-50'}`}
                data-render-row={r.id}
              >
                <span className="min-w-0 break-words">{renderLine(r)}</span>
                <span className={`text-xs ${r.id === selected ? 'text-white/70' : 'text-stone-500'}`}>{formatDate(r.finishedAt ?? r.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {renders.length >= ANIMATION_RENDER_LIST_LIMIT && (
        <p className="text-xs text-stone-500" data-renders-newest>
          The list shows the newest {ANIMATION_RENDER_LIST_LIMIT} renders.
        </p>
      )}
    </section>
  );
}

// ── One render ───────────────────────────────────────────────────────────────

/** A look review with scenes under the bar, in tiers (KI-900): how many the judge calls broken, how many are only short of the bar. */
function lookSaid(look: NonNullable<AnimationRenderReport['look']>): string {
  const t = lookTiers(look.scenes);
  const failing = t.broken.length + t.under.length;
  return `${failing} scene(s) below ${look.threshold} of 10: ${t.broken.length ? `${t.broken.length} broken (${LOOK_BROKEN_MAX} or lower, in bold)` : 'none broken'}${t.under.length ? `, ${t.under.length} short of the bar` : ''}`;
}

const PILL_TONE = { pass: 'bg-emerald-100 text-emerald-800', note: 'bg-amber-100 text-amber-900', fail: 'bg-red-100 text-red-800' } as const;

/**
 * A row of the report. `info` (KI-911): the row is an information check, which never counts in the render's pass or
 * fail, so one that did not pass shows an amber "note", never the red "fail".
 */
function Row({ label, children, ok, info = false }: { label: string; children: ReactNode; ok?: boolean | null; info?: boolean }) {
  const said = pillWord(ok, info);
  return (
    <div className="grid gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[12rem_1fr]" data-report-row={label}>
      <dt className="flex flex-wrap items-center gap-2 text-xs font-medium text-stone-500">
        {label}
        {said && (
          <span className={`${pill} ${PILL_TONE[said]}`} data-check-pill={said}>
            {said}
          </span>
        )}
      </dt>
      <dd className="min-w-0 text-sm break-words text-stone-800">{children}</dd>
    </div>
  );
}

/** A finished render's report, in plain words. */
function Report({ report: r }: { report: AnimationRenderReport }) {
  const levels = levelsText(r);
  const check = (name: string) => r.checks.find((c) => c.name === name);
  const probe = check('probe');
  const others = r.checks.filter((c) => !['probe', 'music-levels', 'motion', 'music', 'look'].includes(c.name));
  const stills = r.stillCheck.scenes.filter((s) => !s.ok);
  const fixed = r.stillCheck.scenes.filter((s) => s.fixed).length;
  return (
    <dl className="divide-y divide-stone-100" data-report>
      <Row label="Length and size">
        {formatLength(r.durationMs)} · {r.width}×{r.height}
      </Row>
      <Row label="Scenes">
        {r.scenes.total} scenes: {scenesText(r.scenes.byTemplate)}.
        <span className="block text-xs text-stone-500">How they were staged: {sourcesText(r.scenes.bySource)}.</span>
      </Row>
      <Row label="Fallbacks used">
        {r.fallbacks.length ? (
          <ul className="list-disc space-y-0.5 pl-5">
            {r.fallbacks.map((f) => (
              <li key={f.shotKey}>
                {sceneName(f.shotKey)}: {f.reasons.join('; ')}
              </li>
            ))}
          </ul>
        ) : (
          'None: every cartoon scene was staged as choreographed.'
        )}
      </Row>
      {/* PHONE-5: what the video is without stands above the long list of what was drawn, not folded in under it. */}
      {r.missingCast.length > 0 && (
        <Row label="Left out">
          <p className="font-medium text-amber-900">
            {r.missingCast.length === 1 ? '1 drawing could not be made, so the video is without it.' : `${r.missingCast.length} drawings could not be made, so the video is without them.`}
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5" data-left-out>
            {missingByReason(r.missingCast).map((g) => (
              <li key={g.why} className="break-words">
                {g.items.map((c) => castItemText(c)).join(', ')}
                <span className="block text-xs text-stone-500">{g.why}</span>
              </li>
            ))}
          </ul>
        </Row>
      )}
      <Row label="New cast created">
        {r.newCast.length ? (
          <ul className="list-disc space-y-0.5 pl-5">
            {r.newCast.map((c) => (
              <li key={`${c.kind}:${c.key}`}>{castItemText(c)}</li>
            ))}
          </ul>
        ) : (
          'None: the channel’s library had everything.'
        )}
      </Row>
      <Row label="Music" ok={r.music.narrationOnly ? false : null} info>
        {r.music.narrationOnly ? (
          'None: no track the channel allows, so the video is narration only.'
        ) : (
          <>
            {r.music.cues.length} cue{r.music.cues.length === 1 ? '' : 's'}, {Math.round(r.music.coverage * 100)}% of the video:
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {r.music.cues.map((c, i) => (
                <li key={i}>
                  {c.title}, {cueRange(c)}, {c.role === 'bed' ? 'under the narration' : 'in the open'}, {c.tone}
                  <span className="block text-xs text-stone-500">{c.reason}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Row>
      {r.music.attributions.length > 0 && (
        <Row label="Credit lines">
          <p className="text-xs text-stone-500">For the video description, exactly as written:</p>
          <ul className="mt-1 space-y-1" data-credits>
            {r.music.attributions.map((a) => (
              <li key={a} className="rounded bg-stone-50 px-2 py-1 font-mono text-xs break-words select-all">
                {a}
              </li>
            ))}
          </ul>
        </Row>
      )}
      <Row label="Music level check" ok={levels.ok}>
        <span data-levels>{levels.text}</span>
      </Row>
      <Row label="Motion check" ok={r.stillCheck.ok}>
        {r.stillCheck.ok ? `Pass: something moves at least every ${r.stillCheck.maxStaticHoldMs / 1000} s in every cartoon scene.` : `Fail: ${stills.map((s) => `${s.id} holds still for ${(s.longestStillMs / 1000).toFixed(1)} s`).join('; ')} (the limit is ${r.stillCheck.maxStaticHoldMs / 1000} s).`}
        {fixed > 0 && <span className="block text-xs text-stone-500">{fixed} scene{fixed === 1 ? ' was' : 's were'} given extra motion automatically.</span>}
      </Row>
      <Row label="Video file check" ok={probe ? probe.ok : null}>
        {!probe ? 'Not checked.' : probe.ok ? `Pass: ${r.width}×${r.height}, ${formatLength(r.durationMs)}, with sound, as planned.` : `Fail: ${probe.detail}.`}
      </Row>
      {/* KI-911: each check by its plain name and its pill; what the check itself wrote is folded under "Details". */}
      {others.map((c) => (
        <Row key={c.name} label={checkName(c)} ok={c.ok} info={informs(c)}>
          <Details text={c.detail} />
        </Row>
      ))}
      {r.castPlan && (
        <Row label="Cast plan">
          {r.castPlan.source === 'ai' ? 'Designed by the art director' : 'Derived from the storyboard'} for {r.castPlan.period}: {r.castPlan.characters.length} character{r.castPlan.characters.length === 1 ? '' : 's'}, {r.castPlan.props.length} prop{r.castPlan.props.length === 1 ? '' : 's'}, {r.castPlan.sets.length} set{r.castPlan.sets.length === 1 ? '' : 's'}.
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs" data-cast-plan>
            {r.castPlan.characters.map((c) => (
              <li key={c.key}>
                {c.name}
                {c.reuse ? ' (from the library)' : ''}: {c.costume}; {c.features}
              </li>
            ))}
          </ul>
        </Row>
      )}
      {!!r.castReview?.asked?.length && (
        <Row label="Drawings you asked for" ok={r.castReview.asked.every((x) => x.drawn)}>
          {askedSaid(r.castReview.asked)}
        </Row>
      )}
      {r.castReview?.ran && (
        <Row label="Cast review" ok={r.castReview.flagged.every((f) => f.fixed || f.kept)}>
          {castReviewSaid(r.castReview)}
        </Row>
      )}
      {r.look && (
        <Row label="Look review" ok={r.look.ran ? r.look.ok : null}>
          {r.look.ran ? (
            <>
              {r.look.ok ? `Every scene scores ${r.look.threshold}+ of 10` : lookSaid(r.look)} (style, legibility, composition, on brief, physics; the lowest counts){r.look.rounds > 1 ? ', after one re-staging round' : ''}.
              {/* KI-911: one stacked block a scene, its marks spelled out: four columns did not fit a phone. */}
              <ul className="mt-1 space-y-1.5 text-xs" data-look-scores>
                {r.look.scenes.map((s) => (
                  <li key={s.id} className={s.ok ? '' : s.score <= LOOK_BROKEN_MAX ? 'font-semibold text-red-800' : 'text-red-800'} data-look-tier={s.ok ? 'passed' : s.score <= LOOK_BROKEN_MAX ? 'broken' : 'under'}>
                    <span className="block">
                      {sceneName(s.id)}: {s.score} of 10{s.restaged ? ' · re-staged' : ''}
                    </span>
                    <span className="block text-stone-500">
                      style {s.styleMatch} · legibility {s.legibility} · composition {s.composition} · on brief {s.onBrief}
                      {s.physics === undefined ? '' : ` · physics ${s.physics}`}
                    </span>
                    {s.issues.length > 0 && <span className="block break-words">{s.issues.join('; ')}</span>}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            `Not run: ${r.look.notes.join('; ')}`
          )}
        </Row>
      )}
      {r.loudness && (
        <Row label="Loudness">
          Measured on the finished video.
          <Details text={`${r.loudness.integratedLufs.toFixed(1)} LUFS overall (YouTube plays at −14), peaks at ${r.loudness.truePeakDb.toFixed(1)} dB.`} />
        </Row>
      )}
      <Row label="Render speed">{speedText(r)}</Row>
      <Row label="Cost">{costText(r.costs)}</Row>
    </dl>
  );
}

/**
 * A render: the video, the report, and its review notes. `reportRead`: the report is read apart from the list the
 * render comes from, and until it is here the page says that it is loading (or why it could not be), not that the
 * render has none. `busy`: another render of the project waits or runs, so a failed one is not tried again beside it.
 */
export function RenderDetail({ render: r, channel, reportRead = { state: 'READ' }, busy = false }: { render: AnimationRenderView; channel: AnimationEstimateView['channel'] | undefined; reportRead?: ReportRead; busy?: boolean }) {
  const retries = renderRetry(r.error);
  return (
    <section className="space-y-4 rounded-lg border border-stone-200 bg-white p-4" data-render={r.id}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-stone-900">Render of storyboard v{r.storyboardVersion}</h2>
        <RenderStatusBadge status={r.status} />
        {r.checksPassed === true && <span className={`${pill} bg-emerald-100 text-emerald-800`}>every check passed</span>}
        {r.checksPassed === false && <span className={`${pill} bg-red-100 text-red-800`}>a check failed</span>}
      </div>
      <p className="text-xs text-stone-500">
        Requested {formatDate(r.createdAt)}
        {requesterWords(r.createdBy) ? ` by ${requesterWords(r.createdBy)}` : ''}
        {r.finishedAt ? ` · finished ${formatDate(r.finishedAt)}` : ''} · estimate {r.estimateUsd !== null ? withLocal(`$${r.estimateUsd.toFixed(2)}`, r.estimateUsd) : 'not priced'}, at most {withLocal(`$${r.maxCostUsd.toFixed(2)}`, r.maxCostUsd)}
      </p>
      {r.status === 'FAILED' && r.error && (
        <p className="rounded-md bg-red-50 p-3 text-sm break-words text-red-800" data-render-error>
          {/* The stored reason says what happened, what is kept and what to do first; what Retry does is said here, once. */}
          The render failed: {plainReason(r.error).replace(/\.$/, '')}. {!retries ? NO_RETRY_SAID : r.jobId ? `${RETRY_SAID} ${AGAIN_SAID}` : AGAIN_SAID}
        </p>
      )}
      {r.status === 'FAILED' && retries && r.jobId && <RenderRetry key={r.jobId} projectId={r.projectId} jobId={r.jobId} busy={busy} />}
      {/* A film's captions, if any, are drawn into its picture. A story's are not: they are laid over it (KI-988). */}
      {r.videoUrl && (
        <StoryPlayer
          video={{ url: r.videoUrl, captions: overlayOf(r) }}
          className="aspect-video w-full max-w-3xl rounded-md bg-black"
          data-render-video
        />
      )}
      {r.report ? (
        <Report report={r.report} />
      ) : reportRead.state === 'READING' ? (
        <p className="text-sm text-stone-500" data-report-reading>
          Loading the report…
        </p>
      ) : reportRead.state === 'FAILED' ? (
        <p className="text-sm break-words text-red-700">Could not load the report: {plainReason(reportRead.why)}</p>
      ) : (
        r.status === 'SUCCEEDED' && <p className="text-sm text-stone-500">This render has no report.</p>
      )}
      {r.status === 'SUCCEEDED' && <RenderJudge render={r} />}
      <RenderNotes render={r} channel={channel} />
    </section>
  );
}

/** The captions laid over an episode's story (null: a film, a render with no narration, or a report not read yet). */
const overlayOf = (r: AnimationRenderView) =>
  r.voiceAssemblyId && r.report?.variant === 'EPISODE_MEMBER'
    ? { timelineUrl: `/api/voice/assemblies/${r.voiceAssemblyId}/timeline`, narrationOffsetMs: r.report.narrationOffsetMs ?? 0 }
    : null;

const RETRY_SAID = '“Retry” goes on from the planning and drawings already paid for, unless the studio was updated since: then the planning is paid again.';
const AGAIN_SAID = 'Rendering it again with the form above reuses the drawings, but pays for the planning again.';
/** One that could not read what it was asked: every try of it would stop the same way. */
const NO_RETRY_SAID = 'Trying it again would stop the same way. Render it again with the form above: that reuses the drawings, and pays for the planning again.';

/**
 * KI-984 (PAGES-3): the Retry of a failed render where its failure is read. It stood in the project's Jobs list only,
 * and the one button here started a new render, which pays for the planning again. It can spend money, so it asks once,
 * with the question and the price Home's card for the same job shows (as the Jobs list does).
 */
function RenderRetry({ projectId, jobId, busy }: { projectId: string; jobId: string; busy: boolean }) {
  const queryClient = useQueryClient();
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: api.inbox });
  const retry = useMutation({
    mutationFn: () => api.retryJob(jobId),
    onSettled: () => {
      for (const key of [...KEYS, 'inbox', 'episode']) void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  const ask = retryAsk(jobId, inbox.data?.cards);
  // Once it was sent the render waits to start (retryJob), which the page shows; until that is read, it is not offered
  // twice. A second failure is another job's, with a Retry of its own.
  const off = busy || retry.isPending || retry.isSuccess;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-render-retry={projectId}>
      <AskFirst question={ask.question} onYes={() => retry.mutate()} off={off}>
        {(askFirst) => (
          <button type="button" className={primary} disabled={off} onClick={askFirst} data-retry-job={jobId}>
            {retry.isPending || retry.isSuccess ? 'Trying it again…' : 'Retry'}
          </button>
        )}
      </AskFirst>
      {ask.price && <span className="text-sm text-stone-600 tabular-nums">{ask.price}</span>}
      {busy && <span className="text-sm text-stone-600">A render is already waiting or running: wait for it to finish.</span>}
      {retry.error && <p className="w-full text-sm break-words text-red-700">{plainReason(retry.error.message)}</p>}
    </div>
  );
}

/** The Judge on a finished render: its newest judgement of this render, and a button to ask it (advice only). */
function RenderJudge({ render }: { render: AnimationRenderView }) {
  const queryClient = useQueryClient();
  const panel = useQuery({ queryKey: ['judge', render.projectId], queryFn: () => api.judgePanel(render.projectId) });
  const ask = useMutation({
    mutationFn: () => api.askJudgeAboutRender(render.id),
    onSuccess: (r) => queryClient.setQueryData(['judge', render.projectId], r.panel),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['judge'] }),
  });
  const latest = panel.data?.judgements.find((j) => j.gate === 'ANIMATION' && j.artifactId === render.id) ?? null;
  // KI-911: on a practice run a look by the Judge costs nothing, and the question says so in place of a price.
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  return (
    <div className="space-y-1 rounded-md border border-stone-200 p-3 text-sm" data-render-judge>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-stone-900">The Judge on this render</span>
        {latest && <span className={`${pill} ${latest.verdict === 'PASS' ? 'bg-emerald-100 text-emerald-800' : latest.verdict === 'SEND_BACK' ? 'bg-amber-100 text-amber-900' : 'bg-red-100 text-red-800'}`}>{verdictWords(latest.verdict)}</span>}
        {latest?.score != null && <span className="text-xs tabular-nums text-stone-600">{latest.score.toFixed(1)}/10</span>}
        {/* KI-911: a paid look by the Judge, asked once with its price before it is sent. The question closes if the
            button goes off under it. */}
        <AskFirst question={judgeAsk(judgePractice(health.data?.providers))} onYes={() => ask.mutate()} off={ask.isPending}>
          {(askFirst) => (
            <button type="button" className={secondary} disabled={ask.isPending} onClick={askFirst} data-ask-judge-render>
              {ask.isPending ? 'The Judge is watching…' : latest ? 'Ask the Judge again' : 'Ask the Judge about this render'}
            </button>
          )}
        </AskFirst>
      </div>
      {latest ? (
        <>
          <p className="break-words text-stone-700">{latest.summary}</p>
          {latest.fixes.length > 0 && (
            <ol className="list-decimal space-y-0.5 pl-5 text-xs text-stone-700">
              {latest.fixes.map((f, i) => (
                <li key={i} className="break-words">
                  {f.instruction}
                  {fixTargetWords(f.target) ? <span className="text-stone-500"> ({fixTargetWords(f.target)})</span> : null}
                </li>
              ))}
            </ol>
          )}
          <p className="text-xs text-stone-500">
            {latest.advisory ? 'Advice: nothing was done on it.' : 'The system acted on it.'} {formatDate(latest.createdAt)} · see the Judge panel on the project page.
          </p>
        </>
      ) : (
        panel.isSuccess && <p className="text-xs text-stone-500">Not judged yet.</p>
      )}
      {ask.error && <p className="text-xs break-words text-red-700">{plainReason(ask.error.message)}</p>}
    </div>
  );
}

/** Review notes on a render: written here, stored on the project's channel, each to become a rule or be dismissed. */
function RenderNotes({ render, channel }: { render: AnimationRenderView; channel: AnimationEstimateView['channel'] | undefined }) {
  const notes = useQuery({ queryKey: ['review-notes', channel?.slug ?? null, 'all'], queryFn: () => api.reviewNotes(channel!.slug, true), enabled: !!channel });
  const [text, setText] = useState('');
  const add = useChannelChange(() => api.addRenderNote(render.id, text.trim()), () => setText(''));
  const mine = (notes.data ?? []).filter((n) => n.target.kind === 'render' && n.target.ref === render.id);
  return (
    <div className="space-y-3 rounded-md border border-stone-200 bg-stone-50 p-3" data-review-notes>
      <h3 className="text-sm font-semibold text-stone-900">Review notes</h3>
      {!channel ? (
        <p className="text-sm text-stone-600">Put the project in a channel first (above): a note becomes a rule of a channel.</p>
      ) : (
        <>
          <p className="text-xs text-stone-600">What is wrong with this render? Every note can become a rule of {channel.name}’s style guide, so the next video gets it right without being told.</p>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) add.mutate(undefined);
            }}
          >
            <label className="block">
              <span className="block text-xs text-stone-500">A note on this render</span>
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4000} className={`${input} bg-white`} aria-label="A note on this render" />
            </label>
            <button type="submit" className={secondary} disabled={!text.trim() || add.isPending}>
              Save the note
            </button>
            {add.error && <p className="text-xs break-words text-red-700">{plainReason(add.error.message)}</p>}
          </form>
          {notes.isError && <p className="text-xs text-red-700">Could not load the notes: {plainReason(notes.error.message)}</p>}
          {mine.length > 0 && (
            <ul className="space-y-2">
              {mine.map((n) => (
                <ReviewNoteItem key={n.id} note={n} channelName={channel.name} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
