import {
  audienceBrief, audienceDecisionState, audienceFollowups, channelLearnings, recordAudienceDecision, withdrawAudienceDecision,
  type AudienceAge, type AudienceBook, type AudienceDecision, type AudienceFeature,
  type AudienceFormat, type ChannelLearning as Proposal, type LearningArm,
} from '@docengine/core';
import { useMemo, useState } from 'react';
import { primary, secondary } from './components/ui.ts';
import { orderCard, orderField } from './studio-orders.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const title = 'text-base font-semibold tracking-tight';
const caution = 'rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950';
const count = (value: number) => value.toLocaleString('en-AU');
const decimal = (value: number) => value.toLocaleString('en-AU', { maximumFractionDigits: 2 });
const pct = (bps: number | null) => bps === null ? 'Unavailable' : decimal(bps / 100) + '%';

function GroupBar({ arm, max, selected }: { arm: LearningArm; max: number; selected: boolean }) {
  const score = arm.medianBps;
  return <div className="min-w-0 space-y-1.5">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
      <div className="min-w-0">
        <span className="font-medium">{arm.label}</span>
        <span className={'ml-2 ' + hint}>{count(arm.samples)} {arm.samples === 1 ? 'sample' : 'samples'}</span>
      </div>
      <span className="font-semibold tabular-nums">{pct(score)}</span>
    </div>
    <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-stone-100">
      {score !== null && <div className={'h-full rounded-full ' + (selected ? 'bg-teal-700' : 'bg-slate-400')}
        style={{ width: score * 100 / max + '%' }} />}
    </div>
  </div>;
}

const featureName: Record<AudienceFeature, string> = {
  opening: 'Opening', titleStyle: 'Title style', thumbnail: 'Thumbnail', pace: 'Pacing',
};
const metricName: Record<Proposal['metric'], string> = {
  hold30Bps: 'Retention at 30 seconds', ctrBps: 'Impression click-through rate', averageViewedBps: 'Average percentage viewed',
};
const period = (hours: AudienceAge) => hours === 1 ? 'first hour' : hours === 24 ? 'first 24 hours' : 'first ' + hours / 24 + ' days';
const points = (bps: number) => decimal(bps / 100) + (Math.abs(bps) === 100 ? ' percentage point' : ' percentage points');

function Sources({ arm, titles, shorts }: { arm: LearningArm; titles: Map<string, string>; shorts: boolean }) {
  return <div className="space-y-1.5">
    <h4 className="font-semibold">{arm.label}</h4>
    <p className={hint}>{count(arm.ids.length)} of {count(arm.total)} uploads qualified
      {arm.total > 0 && ' (' + pct(arm.coverageBps) + ')'}
      {shorts && ' · ' + count(arm.samples) + (arm.samples === 1 ? ' independent source' : ' independent sources')}</p>
    {arm.ids.length > 0 && <ul className="max-h-40 space-y-1 overflow-auto rounded-xl bg-stone-50 p-3 text-xs">
      {arm.ids.map(id => <li key={id}>{titles.get(id) ?? id}</li>)}
    </ul>}
  </div>;
}

function Evidence({ item, titles }: { item: Proposal; titles: Map<string, string> }) {
  const { variant, comparator, thresholdBps, robustBps, format } = item;
  const shorts = format === 'short';
  const min = item.metric === 'ctrBps' ? '500 impressions' : shorts ? '100 engaged views' : '100 views';
  return <details>
    <summary className="min-h-11 cursor-pointer py-3 font-medium text-teal-800">Review supporting uploads</summary>
    <div className="space-y-3 pb-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Sources arm={variant} titles={titles} shorts={shorts} />
        <Sources arm={comparator} titles={titles} shorts={shorts} />
      </div>
      <p className={hint}>Each approach needs three independent samples and at least two thirds of its uploads to qualify.
        Each upload needs {min} and the relevant measurement. The minimum gap is {points(thresholdBps)}.
        {shorts && ' Shorts from one episode count together.'}
        {robustBps !== null && (robustBps > 0
          ? ' Removing one independent sample at a time leaves a minimum gap of ' + points(robustBps) + ' in the same direction.'
          : robustBps === 0 ? ' Removing a single sample can erase the gap.' : ' Removing a single sample can reverse the difference.')}
      </p>
    </div>
  </details>;
}

type Action = AudienceDecision['action'];
type State = ReturnType<typeof audienceDecisionState>;
const decisionLabel = { test: 'Approved for testing', decline: 'Declined', undo: 'Decision withdrawn' };
const actionLabel = { test: 'Approve test', decline: 'Decline', undo: 'Undo decision' };
const confirmLabel = { test: 'Confirm test', decline: 'Confirm decline', undo: 'Confirm undo' };

function Comparison({ item }: { item: Proposal }) {
  const { deltaBps, variant, comparator } = item;
  // Each pair has a common zero baseline. Label the upper bound explicitly,
  // especially for click-through rates and looped Shorts above 100%.
  const step = item.metric === 'ctrBps' ? 1_000 : 10_000;
  const scale = Math.ceil(Math.max(step, variant.medianBps ?? 0, comparator.medianBps ?? 0) / step) * step;
  const ready = item.status === 'TEST';
  return <div className="min-w-0 space-y-3">
    <p className="font-medium">{metricName[item.metric]} <span className={hint}>· median · 0–{pct(scale)}</span></p>
    <GroupBar arm={variant} max={scale}
      selected={ready && deltaBps !== null && deltaBps > 0} />
    <GroupBar arm={comparator} max={scale}
      selected={ready && deltaBps !== null && deltaBps < 0} />
    {deltaBps !== null && <p className="text-sm leading-relaxed">
      {deltaBps === 0 ? 'Both groups have the same median.' : <>
        <strong>{deltaBps > 0 ? variant.label : comparator.label}</strong> was {points(Math.abs(deltaBps))} higher in this sample.
      </>}
    </p>}
  </div>;
}

type Review = {
  item: Proposal; state: State; last?: AudienceDecision; conflict: boolean;
};
type Editor = { itemId: string; action: Action };
type Change = (action: Action, reason: string) => void;

function Reason({ action, change, error, cancel }: {
  action: Action; change: Change; error: string; cancel: () => void;
}) {
  const [reason, setReason] = useState('');
  return <form className="space-y-3 rounded-xl bg-stone-100 p-3"
    onSubmit={event => { event.preventDefault(); if (reason.trim()) change(action, reason.trim()); }}>
    <label className="block text-sm font-medium">{actionLabel[action]} · Reason
      <input className={orderField} type="text" value={reason} placeholder={action === 'test'
        ? 'What will this test tell you?' : 'Why are you changing this?'} autoComplete="off" required maxLength={240}
        onChange={event => setReason(event.currentTarget.value)} />
    </label>
    <p className={hint}>Use a short, private note. This note stays unsaved until you confirm. Switching views clears it.</p>
    {error && <p role="alert" className={caution}>{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={primary + ' min-h-11'} type="submit" disabled={!reason.trim()}>{confirmLabel[action]}</button>
      <button className={secondary + ' min-h-11'} type="button" onClick={cancel}>Cancel</button>
    </div>
  </form>;
}

function ProposalCard({ review, titles, editor, edit, change, error }: {
  review: Review; titles: Map<string, string>; editor: Editor | null;
  edit: (next: Editor | null) => void; change: Change; error: string;
}) {
  const { item, state, last, conflict } = review;
  const open = editor?.itemId === item.id;
  const ready = item.status === 'TEST';
  const canReview = ready && (state === 'pending' || state === 'stale');
  const status = state === 'stale' ? 'Evidence changed' : state !== 'pending' ? decisionLabel[state]
    : ready ? 'Ready to test' : item.status === 'COLLECT' ? 'More data needed' : 'Inconclusive';
  const actions: Action[] = [];
  if (canReview) actions.push('test', 'decline');
  if (state !== 'pending') actions.push('undo');
  const colour = state === 'test' || (ready && state === 'pending')
    ? 'bg-teal-100 text-teal-950' : state === 'decline' ? 'bg-stone-100 text-stone-800' : 'bg-amber-100 text-amber-950';
  return <article className={orderCard}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className={title}>{featureName[item.feature]}</h3>
      <span className={'rounded-lg px-2 py-1 text-xs font-semibold ' + colour}>{status}</span>
    </div>
    <Comparison item={item} />
    <p className="leading-relaxed">{item.nextTest}</p>
    {!!item.reasons.length && <ul className={'list-disc space-y-1 pl-4 ' + hint}>
      {item.reasons.map(reason => <li key={reason}>{reason}</li>)}
    </ul>}
    <Evidence item={item} titles={titles} />
    {state !== 'pending' && last && <p className={hint}>Version {last.version} · {decisionLabel[last.action]} · {last.reason}</p>}
    {state === 'stale' && <p className={caution}>The sample changed since your decision. This test stays out of the brief until you review the new evidence.</p>}
    {canReview && conflict && <p className={caution}>There is already a test for this feature. Undo its approval before choosing a replacement.</p>}
    {open ? <Reason key={editor.action} action={editor.action} error={error} change={change} cancel={() => edit(null)} />
      : actions.length > 0 && <div className="flex flex-wrap gap-2">
        {actions.map(action => <button type="button" key={action} disabled={!!editor || (action === 'test' && conflict)}
          className={(action === 'test' ? primary : secondary) + ' min-h-11'}
          onClick={() => edit({ itemId: item.id, action })}>{actionLabel[action]}</button>)}
      </div>}
  </article>;
}

type Props = {
  book: AudienceBook; ageHours: AudienceAge; format: AudienceFormat;
  onChange: (next: AudienceBook) => void;
  download?: (filename: string, content: string) => void;
};

type Followup = ReturnType<typeof audienceFollowups>[number];
const followupStatus = {
  COLLECTING: ['Collecting', 'bg-stone-100 text-stone-700'],
  REPEATED: ['Pattern repeated', 'bg-teal-100 text-teal-950'],
  REVERSED: ['Direction reversed', 'bg-amber-100 text-amber-950'],
  UNCLEAR: ['Unclear', 'bg-slate-100 text-slate-900'],
} as const;

const gap = (bps: number | null) => bps === null ? 'Pending' : (bps > 0 ? '+' : '') + decimal(bps / 100) + ' pp';

function FollowupRow({ row }: { row: Followup }) {
  const [status, tone] = followupStatus[row.status];
  const collecting = row.status === 'COLLECTING';
  const cutoff = new Date(row.cutoff).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  return <article className="space-y-2 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{featureName[row.feature]} · Version {row.version}</h3>
      <span className={'rounded-lg px-2 py-1 text-xs font-semibold ' + tone}>{status}</span>
    </div>
    <p className={hint}>{metricName[row.metric]} · After <time dateTime={row.cutoff}>{cutoff}</time></p>
    <p className="tabular-nums">{row.variant} ({count(row.variantCount)}) vs {row.comparator} ({count(row.comparatorCount)})</p>
    {collecting ? <p className={hint + ' tabular-nums'}>Before {gap(row.baselineBps)} · After {gap(row.deltaBps)}</p> :
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-stone-50 p-3 tabular-nums">
        <div><dt className={hint}>Before</dt><dd className="text-lg font-semibold">{gap(row.baselineBps)}</dd></div>
        <div><dt className={hint}>After</dt><dd className="text-lg font-semibold">{gap(row.deltaBps)}</dd></div>
      </dl>}
    <p className={collecting ? hint : 'leading-relaxed'}>{row.explanation}</p>
  </article>;
}

function Followups({ rows }: { rows: Followup[] }) {
  if (!rows.length) return null;
  return <section className={orderCard}>
    <h2 className={title}>Follow-up results</h2>
    <p className={hint}>Counts show new samples from uploads published after each decision. Median gaps are in percentage points (pp),
      first approach minus second. These patterns cannot establish cause. New tests still need your approval.</p>
    <div className="divide-y divide-stone-200">
      {rows.slice(0, 4).map(row => <FollowupRow key={row.version} row={row} />)}
    </div>
    {rows.length > 4 && <details>
      <summary className="min-h-11 cursor-pointer py-3 font-medium text-teal-800">Earlier tests · {rows.length - 4}</summary>
      <div className="divide-y divide-stone-200">
        {rows.slice(4).map(row => <FollowupRow key={row.version} row={row} />)}
      </div>
    </details>}
  </section>;
}

function History({ rows, names, editor, edit, error, withdraw }: {
  rows: AudienceDecision[]; names: Map<string, string>; editor: Editor | null;
  edit: (next: Editor | null) => void; error: string; withdraw: (version: number, reason: string) => void;
}) {
  const latest = new Map([...rows].reverse().map(d => [d.learningId, d.version]));
  if (!rows.length) return null;
  return <details className={orderCard}>
    <summary className="min-h-11 cursor-pointer py-3 font-semibold">Decision history · {rows.length}</summary>
    <p className={hint}>Latest first for the selected format and age. Undoing a decision adds a version and keeps earlier notes.</p>
    <ol className="max-h-96 divide-y divide-stone-200 overflow-auto">
      {rows.map(row => <li key={row.version} className="space-y-1 py-3">
        <p className="font-medium">Version {row.version} · {featureName[row.feature]} · {decisionLabel[row.action]}</p>
        <p className={hint}>{names.get(row.learningId) ?? 'Outside the current comparisons'}</p>
        <p>{row.reason}</p>
        {!names.has(row.learningId) && latest.get(row.learningId) === row.version && row.action !== 'undo' &&
          (editor?.itemId === row.learningId
            ? <Reason action="undo" change={(_, note) => withdraw(row.version, note)} error={error} cancel={() => edit(null)} />
            : <button className={secondary + ' min-h-11'} type="button"
                onClick={() => edit({ itemId: row.learningId, action: 'undo' })}>Undo decision</button>)}
      </li>)}
    </ol>
  </details>;
}

export function ChannelLearningPanel({ book, ageHours, format, onChange, download }: Props) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const titles = useMemo(() => new Map(book.videos.map(v => [v.id, v.title])), [book.videos]);
  const { history, names, reviews, brief, followups } = useMemo(() => {
    const history = book.decisions.filter(d => d.ageHours === ageHours && d.format === format);
    const latest = new Map(history.map(d => [d.learningId, d]));
    const proposals = channelLearnings(book, ageHours, format);
    const names = new Map(proposals.map(p => [p.id, p.variant.label + ' vs ' + p.comparator.label]));
    const decisions = proposals.map(item => ({ item, state: audienceDecisionState(book, item), last: latest.get(item.id) }));
    const reviews = decisions.map(d => ({
      ...d, conflict: decisions.some(other => other.state === 'test' && other.item.feature === d.item.feature && other.item.id !== d.item.id),
    }));
    // Imported histories can contain incompatible approvals. Keep the cards
    // available for withdrawal, but never export a conflicting brief.
    const conflict = reviews.some(r => r.state === 'test' && r.conflict);
    return {
      history: history.reverse(), names, reviews, brief: conflict ? null : audienceBrief(book, ageHours, format),
      followups: conflict ? [] : audienceFollowups(book, ageHours, format),
    };
  }, [ageHours, format, book]);

  const active = reviews.filter(r => r.item.status === 'TEST' || r.state !== 'pending');
  const deferred = reviews.filter(r => r.item.status !== 'TEST' && r.state === 'pending');
  const pending = active.filter(r => r.item.status === 'TEST' && (r.state === 'pending' || r.state === 'stale')).length;

  function edit(next: Editor | null) {
    setNotice('');
    setError('');
    setEditor(next);
  }

  function change(item: Proposal | number, action: Action, reason: string) {
    try {
      const next = typeof item === 'number' ? withdrawAudienceDecision(book, item, reason)
        : recordAudienceDecision(book, item, action, reason);
      onChange(next);
      edit(null);
      setNotice('Version ' + next.decisions.length + ' · ' + decisionLabel[action] + '. Use Download workbook to keep this change.');
    } catch {
      setError(book.decisions.length >= 500
        ? 'This workbook has reached 500 decisions. Archive it before adding more.'
        : 'Could not record this decision. Check the note and the latest evidence. Undo any existing test for this feature before replacing it.');
    }
  }

  function card(review: Review) {
    return <ProposalCard key={review.item.id} {...{ review, titles, editor, edit, error }}
      change={(action, reason) => change(review.item, action, reason)} />;
  }

  return <>
    <section className="space-y-3 rounded-2xl bg-slate-900 p-4 text-white sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">What to test next</h2>
        <span className="text-xs text-slate-200">{format === 'episode' ? 'Episodes' : 'Shorts'} · {period(ageHours)}</span>
      </div>
      <dl className="grid grid-cols-3 gap-2 tabular-nums">
        {[['To review', pending], ['In brief', brief?.tests.length ?? 0], ['On hold', deferred.length]].map(([label, value]) =>
          <div key={label}><dt className="text-xs text-slate-200">{label}</dt><dd className="text-xl font-semibold">{value}</dd></div>)}
      </dl>
      <p className="text-sm leading-relaxed text-teal-100">Compare one creative choice at a time. Topic, timing and audience mix can also explain a difference.</p>
      <p className="text-xs leading-relaxed text-slate-300">
        {book.source === 'demo' && 'Synthetic example. '}Decisions stay in this workbook. No editor, publishing or channel settings change.
      </p>
    </section>
    {notice && <p role="status" className="rounded-xl bg-teal-50 px-3 py-2 text-teal-950">{notice}</p>}
    {!brief && <p role="alert" className={caution}>Two approvals cover the same feature. Undo one before downloading your brief.</p>}
    {brief && brief.tests.length > 0 && <section className={orderCard}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={title}>{format === 'episode' ? 'Next episode brief' : 'Next Short brief'}</h2>
        <p className={hint}>Version {brief.version}</p>
      </div>
      {brief.tests.length > 1 && <p>Run these tests separately so you can tell which change matters.</p>}
      {brief.tests.map(test => <div key={test.version} className="space-y-2 rounded-xl bg-teal-50 p-3 text-teal-950">
        <h3 className="font-semibold">{featureName[test.feature]} · {metricName[test.metric]}</h3>
        <p>{test.instruction}</p>
        <p className="text-xs">Your note · {test.reason}</p>
      </div>)}
      {download && <div className="space-y-2">
        <button className={secondary + ' min-h-11'} type="button" disabled={!!editor}
          onClick={() => download('brief.json', JSON.stringify(brief, null, 2))}>Download brief</button>
        <p className={hint}>Includes approved tests and your private notes. Use Download workbook to retain the full history.</p>
      </div>}
    </section>}
    <Followups rows={followups} />
    <History rows={history} {...{ names, editor, edit, error }}
      withdraw={(version, reason) => change(version, 'undo', reason)} />
    {!reviews.length && <section className={orderCard}>
      <h2 className={title}>No comparable groups yet</h2>
      <p>Label at least two distinct approaches to an opening, title, thumbnail or pace. Add results from the same age and format for each approach.</p>
    </section>}
    {active.length > 0 && <section className="space-y-3">
      <h2 className={title}>Test proposals</h2>
      {active.map(card)}
    </section>}
    {deferred.length > 0 && <section className="space-y-3">
      <h2 className={title}>Comparisons on hold</h2>
      <p className={hint}>These samples do not yet justify a test. Check the sample sizes, publication age and measurement coverage before choosing a change.</p>
      {deferred.map(card)}
    </section>}
  </>;
}
