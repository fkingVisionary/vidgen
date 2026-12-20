import type { BoardEpisode, StudioEstimate, StudioEstimateInput, StudioBoard } from '@docengine/core';
import { useEffect, useState } from 'react';
import { request } from './api.ts';
import { formatCents } from './studio-billing.ts';
import { maxParts, resizeEpisode } from './studio-runtime.ts';
import { scriptReport } from './studio-episode-script.tsx';
import './studio-preflight.css';

export function estimateInput(plan: BoardEpisode): StudioEstimateInput {
  return { minutes: plan.minutes, structure: plan.structure, parts: plan.parts.map(p => p.seconds) };
}

// Only the running times travel here. A keystroke in a private script never
// issues a new price request. Unmount on schedule changes to drop stale terms.
export function QuoteCheck({ plan, speed, apply }: {
  plan: BoardEpisode; speed: StudioBoard['speed']; apply: (plan: BoardEpisode) => void;
}) {
  const input = JSON.stringify(estimateInput(plan));
  return <Estimate key={input} input={input} plan={plan} speed={speed} apply={apply}/>;
}

function Estimate({ input, plan, speed, apply }: {
  input: string; plan: BoardEpisode; speed: StudioBoard['speed']; apply: (plan: BoardEpisode) => void;
}) {
  const [result, set] = useState<StudioEstimate | 'error'>();
  const [attempt, retry] = useState(0);
  const [compare, show] = useState(false);
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      request<StudioEstimate>('POST', '/api/billing/orders/estimate', JSON.parse(input)).then(data => {
        if (current) set(data?.minutes === plan.minutes ? data : 'error');
      }, () => { if (current) set('error'); });
    }, 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [input, plan.minutes, attempt]);
  const refresh = () => { show(false); set(undefined); retry(x => x + 1); };
  if (!result) return <p className="sp-note" role="status">Checking {plan.minutes} min against the studio budget…</p>;
  if (result === 'error' || result.status === 'paused') return <div className="sp-panel">
    <strong>{result === 'error' ? 'Estimate unavailable' : 'Production is paused'}</strong>
    <p>Keep editing. Check availability again before requesting a quote.</p>
    <button type="button" className="sd-action" onClick={refresh}>Retry estimate</button>
  </div>;
  const { standard, maxMinutes, status } = result;
  const quoted = status === 'standard' && standard?.minutes === plan.minutes ? standard : null;
  const alternative = standard && standard.minutes !== plan.minutes &&
    plan.parts.length <= maxParts(standard.minutes) ? standard : null;
  const shorter = compare && alternative ? resizeEpisode(plan, alternative.minutes) : null;
  const read = shorter && scriptReport(shorter, speed);
  return <section className="sp-panel" aria-label="Budget preview">
    <div className="sp-head">
      <span>Sandbox estimate · {plan.minutes} min</span>
      <button type="button" className="sd-repair" onClick={refresh}>Refresh estimate</button>
    </div>
    {quoted ? <>
      <strong>{formatCents(quoted.totalCents)} in test credit</strong>
      {!!quoted.creditCents && <p>{formatCents(quoted.priceCents)} less {formatCents(quoted.creditCents)} sample credit</p>}
      <p>{quoted.revisionLimit} included revision{quoted.revisionLimit !== 1 && 's'} · {quoted.deliveryDays} day target</p>
    </> : <>
      <strong className={status === 'over_limit' ? 'sp-alert' : ''}>
        {status === 'over_limit' ? 'Above the current production limit' : 'Custom quote required'}
      </strong>
      <p>{status === 'over_limit'
        ? (maxMinutes ? 'The current budget covers up to ' + maxMinutes + ' min including the revision allowance. ' : 'The current budget cannot cover this cut. ') +
          'You can still send the full plan for review. It will remain unpriced.'
        : 'The studio will review this length before offering a price.'}</p>
      {alternative && <button className="sd-action" type="button" aria-expanded={compare} onClick={() => show(!compare)}>
        {compare ? 'Close comparison' : 'Compare ' + alternative.minutes + ' min · ' + formatCents(alternative.totalCents)}
      </button>}
      {shorter && read && alternative && <div className="sp-inset">
        <strong>{alternative.minutes} min · {formatCents(alternative.totalCents)} estimated</strong>
        <p>Keep all {shorter.parts.length} {shorter.parts.length === 1 ? 'part' : 'parts'} and all narration. Only the timing changes.</p>
        {read.extra > 0 && <p className="sp-alert">{read.extra}s of narration run over their slots. Review the script before ordering.</p>}
        <button type="button" className="sd-action" onClick={() => apply(shorter)}>Apply {alternative.minutes} min timing</button>
      </div>}
    </>}
    <small>Nothing reserved. Confirm the current quote before using credit.</small>
  </section>;
}
