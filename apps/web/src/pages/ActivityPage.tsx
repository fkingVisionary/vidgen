import { ACTIVITY_WORDS, fillWords, type ActivityLine, type ActivityView } from '@docengine/core';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { attentionApi, lifecycleApi } from '../api.ts';
import { costWords, linesByDay, whenWords, whoWords } from '../attention-plan.ts';
import { useMinuteNow } from '../components/attention.tsx';
import { MockLabel } from '../components/progress.tsx';
import { clockOffset } from '../making-plan.ts';

const WHO_TONE: Record<ActivityLine['who'], string> = {
  OWNER: 'bg-stone-900 text-white',
  JUDGE: 'bg-violet-100 text-violet-900',
  AUTOPILOT: 'bg-sky-100 text-sky-900',
  SCHEDULER: 'bg-emerald-100 text-emerald-900',
  SYSTEM: 'bg-stone-200 text-stone-800',
};

function Line({ line, now }: { line: ActivityLine; now: number }) {
  const cost = costWords(line.costUsd);
  return (
    <li className="space-y-1 px-4 py-3" data-line={line.id} data-kind={line.kind}>
      {/* Who (and MOCK) on the left, the cost and the time on the right; on a narrow phone the right side drops to its own line, never under the labels. */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-stone-600">
        <span className="flex shrink-0 items-center gap-1.5">
          <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${WHO_TONE[line.who]}`}>{whoWords(line)}</span>
          {line.mock && <MockLabel />}
        </span>
        <span className="ml-auto shrink-0 tabular-nums">
          {cost && <span className="mr-2 text-stone-800">{cost}</span>}
          <time dateTime={line.at}>{whenWords(line.at, now)}</time>
        </span>
      </div>
      <p className="text-sm leading-snug break-words text-stone-900">{line.what}</p>
      {line.detail && <p className="line-clamp-2 text-xs break-words text-stone-700">{line.detail}</p>}
      {(line.production || line.channel) && (
        <p className="text-xs break-words text-stone-600">
          {/* The film link's touch area is 44px over its 15px line (the text above and the line's padding do nothing), without moving it. */}
          {line.production && (
            <Link to={line.production.href} className="relative font-medium text-stone-800 underline after:absolute after:inset-x-0 after:-inset-y-[15px]">
              {line.production.title}
            </Link>
          )}
          {line.production && line.channel && ' · '}
          {line.channel && <span>{line.channel.name}</span>}
        </p>
      )}
    </li>
  );
}

/**
 * More > Activity (dashboard S5, owner-controls OC-6): what the studio did, newest first, by day. Each line says when,
 * who (you, the Judge, the Autopilot, the scheduler, the studio), what, the film and its channel, and what it cost
 * when that is known. Read-only. `?channel=` narrows it to one channel.
 */
export function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const channel = params.get('channel') ?? '';
  const channels = useQuery({ queryKey: ['channels', 'lifecycle', false], queryFn: () => lifecycleApi.channels(false) });
  const feed = useInfiniteQuery({
    queryKey: ['activity', channel],
    queryFn: ({ pageParam }) => attentionApi.activity({ ...(channel ? { channel } : {}), ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (last: ActivityView) => last.next ?? undefined,
    // The newest page is read again each minute; once older pages are open, the feed stays as read (a refetch would read every page).
    refetchInterval: (q) => ((q.state.data?.pages.length ?? 0) > 1 ? false : 60_000),
  });
  const first = feed.data?.pages[0];
  const now = useMinuteNow(clockOffset(first?.serverNow, feed.dataUpdatedAt));
  const lines = feed.data?.pages.flatMap((p) => p.lines) ?? [];
  const days = linesByDay(lines);

  return (
    <div className="space-y-5">
      <div>
        <Link to="/more" className="inline-flex min-h-11 items-center text-sm text-stone-500 hover:underline">
          {ACTIVITY_WORDS.back}
        </Link>
        <h1 className="text-2xl font-semibold">{ACTIVITY_WORDS.title}</h1>
        <p className="mt-1 text-xs text-stone-600">{ACTIVITY_WORDS.intro}</p>
      </div>

      <label className="block max-w-sm text-sm">
        <span className="text-xs font-medium text-stone-600">{ACTIVITY_WORDS.channelLabel}</span>
        <select
          className="mt-1 block min-h-11 w-full rounded-md border border-stone-300 bg-white px-2 text-sm"
          value={channel}
          onChange={(e) => {
            const next = new URLSearchParams(params);
            if (e.target.value) next.set('channel', e.target.value);
            else next.delete('channel');
            setParams(next, { replace: true });
          }}
        >
          <option value="">{ACTIVITY_WORDS.allChannels}</option>
          {(channels.data?.items ?? []).map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.name}
            </option>
          ))}
          {channel && !(channels.data?.items ?? []).some((c) => c.slug === channel) && <option value={channel}>{channel}</option>}
        </select>
      </label>

      {feed.isPending && <p className="text-sm text-stone-500">{ACTIVITY_WORDS.loading}</p>}
      {feed.isError && <p className="text-sm break-words text-red-700">{fillWords(ACTIVITY_WORDS.failed, { reason: feed.error.message })}</p>}
      {feed.isSuccess && lines.length === 0 && <p className="rounded-lg border border-stone-200 bg-white p-4 text-sm text-stone-700">{ACTIVITY_WORDS.empty}</p>}

      {days.map((d) => (
        <section key={d.key} className="space-y-2" data-day={d.key}>
          <h2 className="text-sm font-semibold tracking-wide text-stone-600 uppercase">{d.title}</h2>
          <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 bg-white">
            {d.lines.map((l) => (
              <Line key={l.id} line={l} now={now} />
            ))}
          </ul>
        </section>
      ))}

      {feed.hasNextPage && (
        <button type="button" className="inline-flex min-h-11 items-center rounded-md bg-white px-4 text-sm font-medium text-stone-800 ring-1 ring-stone-300 hover:bg-stone-50 disabled:opacity-50" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>
          {feed.isFetchingNextPage ? ACTIVITY_WORDS.loading : ACTIVITY_WORDS.older}
        </button>
      )}
    </div>
  );
}
