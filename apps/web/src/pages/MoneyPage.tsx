import { Link } from 'react-router';
import { AboutLocal, MockLabel, useBoard } from '../components/progress.tsx';
import { moneyGroups, usd } from '../making-plan.ts';

/**
 * Money, for now: each production's spend against its cap, grouped by channel with a total per channel, read from the
 * board (GET /api/productions). Spend by month and by step comes with the real Money page.
 */
export function MoneyPage() {
  const { query: board } = useBoard();
  const d = board.data;
  const groups = d ? moneyGroups(d) : [];
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Money</h1>
        <p className="mt-1 text-sm text-stone-600">What each production has cost so far, in US dollars, against its cap. Spend by month and by step arrives later.</p>
      </div>

      {board.isPending && <p className="text-sm text-stone-500">Loading the spend…</p>}
      {board.isError && <p className="text-sm break-words text-red-700">Could not load the spend: {board.error.message}</p>}
      {d && groups.length === 0 && <p className="text-sm text-stone-600">Nothing has been spent yet.</p>}

      {groups.map((g) => (
        <section key={g.key} className="overflow-hidden rounded-lg border border-stone-200 bg-white" data-money-channel={g.key || 'none'}>
          <div className="flex items-baseline justify-between gap-3 border-b border-stone-200 bg-stone-50 px-4 py-3">
            <h2 className="min-w-0 font-semibold break-words">{g.name}</h2>
            <p className="shrink-0 text-right text-sm tabular-nums">
              <span className="font-semibold">{usd(g.spentUsd)}</span>
              {g.capUsd > 0 && <span className="text-stone-500"> of {usd(g.capUsd)}</span>}
              <AboutLocal usd={g.spentUsd} {...(g.capUsd > 0 ? { ofUsd: g.capUsd } : {})} className="block text-xs text-stone-500" />
            </p>
          </div>
          <ul className="divide-y divide-stone-100">
            {g.rows.map((r) => (
              <li key={r.id}>
                <Link to={r.href} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 hover:bg-stone-50">
                  <span className="min-w-0 flex-1 text-sm break-words">
                    {r.title} {r.mock && <MockLabel />}
                  </span>
                  <span className="shrink-0 text-right text-sm tabular-nums">
                    <span className={r.over ? 'font-semibold text-red-700' : 'text-stone-900'}>{usd(r.spentUsd)}</span>
                    <span className="block text-xs text-stone-500">
                      {r.capUsd === null ? 'no cap' : `of ${usd(r.capUsd)}${r.over ? ', over' : ''}${r.enforced ? '' : ', not enforced'}`}
                      {r.estimated && ', part estimated'}
                      <AboutLocal usd={r.spentUsd} ofUsd={r.capUsd} className="block" />
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {(g.over > 0 || g.uncapped > 0) && (
            <p className="border-t border-stone-100 px-4 py-2 text-xs text-stone-600">
              {g.over > 0 && <span className="text-red-700">{g.over} over the cap. </span>}
              {g.uncapped > 0 && <span>{g.uncapped} without a cap (not in the total cap).</span>}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
