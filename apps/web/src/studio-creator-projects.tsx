import type { BillingOrder, BillingOrdersView } from '@docengine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { useStudioSession } from './studio-account.tsx';
import { formatCents, useBilling } from './studio-billing.ts';
import { projectGroup, projectShelf, projectTiming, titleOf, type ProjectFilter } from './studio-creator.ts';
import { SeriesPlanner } from './studio-series.tsx';
import { CreativeProfile } from './studio-memory.tsx';
import { needsAction, orderKind, orderLabel, overdue } from './studio-orders.ts';
import { latestBriefLink } from './studio-wizard-drafts.ts';
import { StoryboardFrame } from './studio-reel-art.tsx';
import { runtimeTitle } from './studio-runtime.ts';
import { canDirect } from './studio-director-data.ts';
import { StudioEntry } from './studio-director.tsx';
import { BoardArt } from './studio-board-art.tsx';
import { StyleSketch } from './studio-wizard-art.tsx';

const modes = [
  ['all', 'All projects'],
  ['action', 'Needs you'],
  ['production', 'In progress'],
  ['delivered', 'Delivered'],
] as const;

function Arrow() {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden className="shrink-0">
    <path d="M3 10h13m-5.5-5.5L16 10l-5.5 5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

function EmptyStudio({ settings }: { settings: BillingOrdersView }) {
  const offer = settings.standardOffer;
  return (
    <div className="space-y-7">
      <section className="creator-hero creator-card">
        <div className="space-y-5">
          <p className="creator-label">Your workspace</p>
          <h1 className="creator-title">Create your first video</h1>
          <p className="creator-muted max-w-md leading-relaxed">Bring a topic or a script. Choose the look and voice, then review your quote before reserving any credit.</p>
          <Link className="creator-primary" to="/orders?new=SAMPLE">Start a project</Link>
        </div>
        <Link to="/orders?new=SAMPLE" aria-label="Create a sample" className="creator-landscape">
          <StoryboardFrame scene="coast" />
        </Link>
      </section>
      <div className="grid gap-4 sm:grid-cols-2">
        {(['SAMPLE', 'EPISODE'] as const).map((kind) => {
          const sample = kind === 'SAMPLE';
          const price = offer ? formatCents(sample ? offer.sampleCents : offer.episodeCents) : null;
          return (
            <Link key={kind} to={`/orders?new=${kind}`} className="creator-card creator-project space-y-3 p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="creator-subtitle">{sample ? '30-second sample' : offer ? `${offer.episodeMinutes}-minute episode` : 'Full episode'}</h2>
                <Arrow />
              </div>
              <p className="creator-muted text-sm leading-relaxed">{sample ? 'Try the style first. Your highest-priced delivered sample counts towards your first episode, up to the episode price.' : 'Plan a full video with your own brief, a reusable brand kit and a final preview for approval.'}</p>
              <p className="creator-link text-sm font-semibold">{settings.adaptive && offer ? 'Get an instant quote' : price ? `${price} · studio format` : 'Request a custom quote'}</p>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function ProjectCard({ order, now }: { order: BillingOrder; now: number }) {
  const kit = order.creative?.kit;
  const board = order.creative?.board;
  const action = needsAction(order, false, now);
  const delivered = order.status === 'DELIVERED';
  const cover = kit?.look ?? String((order.id.charCodeAt(0) + order.id.charCodeAt(order.id.length - 1)) % 3);
  const active = projectGroup(order, now) === 'production';
  return (
    <Link to={`/orders?project=${encodeURIComponent(order.id)}`} className="creator-card creator-project creator-film">
      <div className="creator-cover">
        {board && kit ? <BoardArt style={board.style} color={kit.color} scene={0} host={board.scenes[0].host ? board.host : null}/> :
          <StyleSketch styleKey={cover} accent={kit?.color} />}
        <div className="absolute inset-x-3 top-3 flex flex-wrap items-center justify-between gap-2">
          <span className="creator-badge" data-state={action ? 'action' : delivered ? 'delivered' : undefined}>{orderLabel(order, now)}</span>
          {order.production?.mode === 'rehearsal' && <span className="creator-badge">Rehearsal</span>}
        </div>
      </div>
      <div className="flex min-w-0 grow flex-col p-5 sm:p-6">
        <p className="creator-muted text-sm wrap-anywhere">{board?.episode ? runtimeTitle(board.episode) : orderKind(order)}{kit?.name && ` · ${kit.name}`}</p>
        <h3 className="creator-subtitle mt-2 line-clamp-2 wrap-anywhere">{titleOf(order)}</h3>
        {active && order.production && <p className="creator-muted mt-2 line-clamp-2 text-sm">{order.production.stage}</p>}
        <p className={`mt-auto pt-4 text-sm ${overdue(order, now) ? 'text-red-700' : 'creator-muted'}`}>{projectTiming(order, now)}</p>
        <div className="creator-link mt-4 flex items-center justify-between gap-2 border-t pt-3 text-sm font-semibold">
          <span>{action ? order.status === 'QUOTED' ? 'Review quote' : 'Watch preview' : delivered ? 'Open downloads' : 'View project'}</span>
          <Arrow />
        </div>
      </div>
    </Link>
  );
}

export function CreatorProjects({ orders, data, now, lastSync }: { orders: BillingOrder[]; data: BillingOrdersView; now: number; lastSync: number }) {
  const [filter, setFilter] = useState<ProjectFilter>('all');
  const [search, setSearch] = useState('');
  const session = useStudioSession();
  const { user, workspace } = session;
  const billing = useBilling();
  const account = billing.data?.accounts.find((account) => account.id === user?.id);
  const visible = projectShelf(orders, filter, search, now);
  const latestBrand = visible.filter((order) => order.creative?.kit).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  const isClosing = !!account?.deletionRequestedAt;
  const studio = !isClosing && canDirect(session, data.automation) && <StudioEntry/>;
  const draftUrl = !isClosing && latestBriefLink(workspace.id, user?.id, new Set(orders.filter(order => order.creative?.kit).map(order => order.id)));
  const draftBanner = (draftUrl || data.intakeClosed) && !isClosing && (
    <div className="flex flex-wrap items-center justify-between gap-2 creator-notice rounded-xl px-5 py-3 text-sm">
      <p>{data.intakeClosed ? 'New orders are paused. You can still prepare your next brief.' : 'You have an unfinished brief in this tab.'}</p>
      {draftUrl && <Link className="inline-flex min-h-11 items-center gap-2 font-semibold hover:underline" to={draftUrl}>Continue draft <Arrow /></Link>}
    </div>
  );
  if (!orders.length && !isClosing) return <div className="space-y-5">{draftBanner}{studio}<EmptyStudio settings={data} /><SeriesPlanner orders={orders} /><CreativeProfile /></div>;
  return (
    <div className="space-y-7">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <p className="creator-label">Your workspace</p>
          <h1 className="creator-title">Projects</h1>
        </div>
        {!isClosing && <div className="flex flex-wrap items-center gap-3">
          {latestBrand && <Link to={`/orders?new=EPISODE&kit=${encodeURIComponent(latestBrand.id)}`} className="inline-flex min-h-11 max-w-full items-center px-1 creator-link text-sm font-semibold hover:underline">
            Reuse brand{latestBrand.creative?.kit.name && <span className="sr-only sm:not-sr-only sm:ml-1 sm:max-w-36 sm:truncate">· {latestBrand.creative.kit.name}</span>}
          </Link>}
          <Link to="/orders?new=SAMPLE" className="creator-primary"><span aria-hidden className="text-xl leading-none font-normal">+</span>New project</Link>
        </div>}
      </header>
      {draftBanner}
      {studio}
      {isClosing && <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-950">Account deletion is pending. You can still view your existing orders.</p>}
      <section className="creator-filters" aria-label="Filter projects">
        {modes.map(([key, name]) => {
          const count = key === 'all' ? orders.length : orders.filter((order) => projectGroup(order, now) === key).length;
          return <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>
            <span>{name}{key === 'action' && count > 0 && <span className="creator-attention" aria-hidden />}</span>
            <strong>{count}</strong>
          </button>;
        })}
      </section>
      <section aria-label="Project library" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="creator-subtitle">Project library</h2>
            <p className="creator-muted mt-1 text-sm" role="status">
              {visible.length} of {orders.length}{lastSync > 0 && ` · Updated ${new Date(lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
            </p>
          </div>
          <label className="creator-search flex min-h-11 w-full items-center gap-2 rounded-full px-4 sm:w-72">
            <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-5 shrink-0">
              <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" strokeLinecap="round" />
            </svg>
            <input className="min-w-0 grow py-2 text-base sm:text-sm" type="search" aria-label="Search projects" placeholder="Search briefs or brands" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
        </div>
        {!visible.length ? <div className="creator-card p-7 text-center">
          <p className="font-semibold">No matching projects</p>
          <button type="button" className="creator-link min-h-11 text-sm underline" onClick={() => { setFilter('all'); setSearch(''); }}>Clear filters</button>
        </div> : <div className="creator-library">
          {visible.map((order) => <ProjectCard key={order.id} order={order} now={now} />)}
        </div>}
      </section>
      {account && <Link to="/billing" className="creator-card creator-project flex min-h-16 flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
        <span className="flex flex-wrap gap-x-6 gap-y-2">
          <span>Available credit <strong className="ml-2 tabular-nums">{formatCents(account.availableCents)}</strong></span>
          {account.reservedCents > 0 && <span>Reserved <strong className="ml-2 tabular-nums">{formatCents(account.reservedCents)}</strong></span>}
        </span>
        <span className="inline-flex items-center gap-2 creator-link font-semibold">Manage billing <Arrow /></span>
      </Link>}
      {!isClosing && <SeriesPlanner orders={orders} />}
      {!isClosing && <CreativeProfile />}
    </div>
  );
}
