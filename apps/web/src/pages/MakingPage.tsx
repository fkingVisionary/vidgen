import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, episodesApi } from '../api.ts';
import { NewVideoButton } from '../components/episode/ChannelMark.tsx';
import { EpisodeCard } from '../components/episode/EpisodeCard.tsx';
import { NextEpisodeCard, OutCard } from '../components/episode/OutCard.tsx';
import { WATCH_WORDS, episodeCounts, episodeMatches, nextEpisodeChannels } from '../episode-final-plan.ts';
import { ProductionCard, useBoard } from '../components/progress.tsx';
import { BOARD_FILTERS, NO_CHANNEL, channelChips, channelKey, filterCounts, groupByChannel, matchesFilter, orderForBoard, parseFilter, type BoardFilter } from '../making-plan.ts';
import { boardRefetchMs } from '../episode-plan.ts';

const chip = 'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-medium whitespace-nowrap';
const chipOn = `${chip} bg-stone-900 text-white`;
const chipOff = `${chip} bg-white text-stone-700 ring-1 ring-stone-300 hover:bg-stone-50`;

/**
 * Making: every production as a card, grouped by channel. What waits on you first, then what failed, then what is
 * working, then the rest by most recent change. Each card says where the video is in the six plain steps (the
 * journey). /making?filter=needs-you&channel=say-what
 *
 * The filters count the open episodes too, and Out (08) lists what is going out next and what went out: each episode
 * with its link and its final cost (listed only: moving or unscheduling one is not here), then the films out.
 */
export function MakingPage() {
  const { query: board } = useBoard();
  // The open episodes, above the films (none while episodes are switched off).
  // Episodes are read only while they are switched on (the health says so): no episode route is called otherwise.
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const episodes = useQuery({ queryKey: ['episodes', 'open'], queryFn: () => episodesApi.list(true), refetchInterval: (q) => boardRefetchMs(q.state.data), enabled: health.data?.episodes === true });
  const openEpisodes = episodes.data ?? [];
  const out = useQuery({ queryKey: ['episodes', 'out'], queryFn: episodesApi.out, refetchInterval: 60_000, enabled: health.data?.episodes === true });
  const outEpisodes = out.data?.out ?? [];
  const nextEpisodes = out.data?.next ?? [];
  const [params, setParams] = useSearchParams();
  const filter = parseFilter(params.get('filter'));
  const channelParam = params.get('channel');

  const set = (key: 'filter' | 'channel', value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null || (key === 'filter' && value === 'all')) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const d = board.data;
  const chips = useMemo(() => (d ? channelChips(d) : []), [d]);
  const showChips = chips.length > 1;
  const channel = showChips && channelParam !== null && chips.some((c) => c.key === channelParam) ? channelParam : null;
  const inChannel = useMemo(() => (d ? orderForBoard(d.items.filter((p) => channel === null || channelKey(p) === channel)) : []), [d, channel]);
  const filmCounts = filterCounts(inChannel);
  const epCounts = episodeCounts(openEpisodes, outEpisodes.length);
  const counts = Object.fromEntries(BOARD_FILTERS.map((f) => [f.key, filmCounts[f.key] + epCounts[f.key]])) as Record<BoardFilter, number>;
  const shown = inChannel.filter((p) => matchesFilter(p, filter));
  const groups = d ? groupByChannel(d.channels, shown, true) : [];
  const shownEpisodes = openEpisodes.filter((e) => episodeMatches(e, filter));
  const anything = (d?.items.length ?? 0) > 0 || openEpisodes.length > 0 || outEpisodes.length > 0 || nextEpisodes.length > 0;
  const outView = filter === 'done';

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Making</h1>
        <div className="flex items-center gap-3">
          <Link to="/projects" className="inline-flex min-h-11 items-center text-sm text-stone-600 underline hover:text-stone-900">
            See as a table
          </Link>
          <NewVideoButton />
        </div>
      </div>

      {anything && (
        <div className="grid grid-cols-4 gap-1 rounded-lg bg-stone-100 p-1" role="group" aria-label="Show" data-board-filters>
          {BOARD_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => set('filter', f.key satisfies BoardFilter)}
              className={`flex min-h-11 min-w-0 flex-col items-center justify-center rounded-md px-1 text-xs leading-tight font-medium sm:flex-row sm:gap-1.5 sm:text-sm ${filter === f.key ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600'}`}
            >
              <span className="truncate">{f.label}</span>
              <span className={`tabular-nums ${f.key === 'needs-you' && counts[f.key] > 0 ? 'font-semibold text-amber-800' : 'text-stone-600'}`}>{counts[f.key]}</span>
            </button>
          ))}
        </div>
      )}

      {outView && (health.data?.episodes === true || nextEpisodes.length > 0) && (
        <section className="space-y-2" data-going-out-next>
          <h2 className="text-lg font-semibold">{WATCH_WORDS.goingOutNext}</h2>
          {nextEpisodes.length === 0 ? (
            <p className="text-sm text-stone-600">{WATCH_WORDS.nothingScheduled}</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {nextEpisodes.map((o) => (
                <OutCard key={o.episodeId} o={o} />
              ))}
            </div>
          )}
        </section>
      )}

      {outView && outEpisodes.length > 0 && (
        <section className="space-y-2" data-out-episodes>
          <h2 className="flex items-center gap-x-2 text-lg font-semibold">
            {WATCH_WORDS.out} <span className="font-normal text-stone-500 tabular-nums">{outEpisodes.length}</span>
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {outEpisodes.map((o) => (
              <OutCard key={o.episodeId} o={o} />
            ))}
          </div>
          {nextEpisodeChannels(openEpisodes, outEpisodes).map((ch) => (
            <NextEpisodeCard key={ch.slug} channel={ch} />
          ))}
        </section>
      )}

      {outView && outEpisodes.length === 0 && shown.length === 0 && <p className="text-sm text-stone-600">Nothing is out yet.</p>}

      {!outView && shownEpisodes.length > 0 && (
        <section className="space-y-2" data-episodes>
          <h2 className="flex items-center gap-x-2 text-lg font-semibold">
            Episodes <span className="text-sm font-normal text-stone-500 tabular-nums">{shownEpisodes.length}</span>
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shownEpisodes.map((e) => (
              <EpisodeCard key={e.id} e={e} />
            ))}
          </div>
        </section>
      )}

      {board.isPending && <p className="text-sm text-stone-500">Loading what is being made…</p>}
      {board.isError && <p className="text-sm break-words text-red-700">Could not load what is being made: {board.error.message}</p>}
      {d && d.items.length === 0 && openEpisodes.length === 0 && <p className="text-sm text-stone-600">Nothing is being made yet.</p>}

      {d && d.items.length > 0 && (
        <>
          {/* Under the episodes, the films have a heading of their own. */}
          {(openEpisodes.length > 0 || outEpisodes.length > 0) && (shown.length > 0 || !outView) && (
            <h2 className="flex items-center gap-x-2 pt-2 text-lg font-semibold" data-films-heading>
              Films <span className="text-sm font-normal text-stone-500 tabular-nums">{shown.length}</span>
            </h2>
          )}
          {showChips && (
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" aria-label="Channel">
              <button type="button" className={channel === null ? chipOn : chipOff} aria-pressed={channel === null} onClick={() => set('channel', null)}>
                All channels
              </button>
              {chips.map((c) => (
                <button key={c.key} type="button" className={channel === c.key ? chipOn : chipOff} aria-pressed={channel === c.key} onClick={() => set('channel', c.key)}>
                  {c.name}
                  <span className={`text-xs tabular-nums ${channel === c.key ? 'text-stone-300' : 'text-stone-600'}`}>{c.count}</span>
                </button>
              ))}
            </div>
          )}

          {shown.length === 0 && shownEpisodes.length === 0 && !outView && <p className="text-sm text-stone-600">Nothing to show under this filter.</p>}

          {groups.map((g) => (
            <section key={g.key} className="space-y-2" data-channel={g.key || 'none'}>
              <h2 className="flex flex-wrap items-center gap-x-2 text-lg font-semibold">
                {g.channel ? (
                  <Link to={`/channels/${g.channel.slug}`} className="inline-flex min-h-11 items-center hover:underline">
                    {g.channel.name}
                  </Link>
                ) : (
                  NO_CHANNEL
                )}
                {g.channel && g.channel.status !== 'ACTIVE' && <span className="rounded-full bg-stone-200 px-2 py-0.5 text-xs font-medium text-stone-700">{g.channel.status.toLowerCase()}</span>}
                <span className="text-sm font-normal text-stone-500 tabular-nums">{g.items.length}</span>
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {g.items.map((p) => (
                  <ProductionCard key={p.id} p={p} />
                ))}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}
