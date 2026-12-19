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
import { StyleSketch } from './studio-wizard-art.tsx';

const createLink = 'inline-flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-xl bg-[#087867] px-5 text-sm font-semibold text-white hover:bg-[#056555]';
const small = 'text-xs font-medium tracking-[.12em] uppercase';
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
      <section className="creator-hero grid items-center gap-5 overflow-hidden rounded-3xl p-6 text-white sm:p-10 md:grid-cols-[1.04fr_1fr] lg:p-12">
        <div className="space-y-5">
          <p className={`${small} text-[#96e6ce]`}>The studio</p>
          <h1 className="creator-title">Create your first video</h1>
          <p className="max-w-md text-base leading-relaxed text-slate-200">Bring a topic or a script. Choose the look and voice, then review your quote before reserving any credit.</p>
          <Link className="inline-flex min-h-12 items-center gap-4 rounded-xl bg-[#a7ebd4] px-5 text-sm font-semibold text-[#133d37] hover:bg-white" to="/orders?new=SAMPLE">Start a project <Arrow /></Link>
        </div>
        <Link to="/orders?new=SAMPLE" aria-label="Create a sample" className="group relative mx-auto aspect-[1.5] w-full max-w-[465px] rounded-2xl">
          <div className="creator-frame top-[10%] right-[5%] rotate-[10deg]"><StyleSketch styleKey="paper" /></div>
          <div className="creator-frame top-[19%] left-[6%] -rotate-[8deg]"><StyleSketch styleKey="editorial" /></div>
          <div className="absolute right-[7%] bottom-[6%] grid size-14 place-items-center rounded-full bg-[#a7ebd4] shadow-xl group-hover:bg-white sm:size-20">
            <svg aria-hidden width="44%" height="44%" viewBox="0 0 24 24"><path d="M4 12h16M12 4v16" stroke="#13253a" strokeWidth="2" strokeLinecap="round" /></svg>
          </div>
        </Link>
      </section>
      <div className="grid gap-4 sm:grid-cols-2">
        {(['SAMPLE', 'EPISODE'] as const).map((kind) => {
          const sample = kind === 'SAMPLE';
          const price = offer ? formatCents(sample ? offer.sampleCents : offer.episodeCents) : null;
          return (
            <Link key={kind} to={`/orders?new=${kind}`} className="creator-card creator-project space-y-3 p-5 sm:p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-semibold tracking-tight">{sample ? '30-second sample' : offer ? `${offer.episodeMinutes}-minute episode` : 'Full episode'}</h2>
                <Arrow />
              </div>
              <p className="text-sm leading-relaxed text-slate-600">{sample ? 'Try the style first. Your highest-priced delivered sample counts towards your first episode, up to the episode price.' : 'Plan a full video with your own brief, a reusable brand kit and a final preview for approval.'}</p>
              <p className="text-sm font-semibold text-[#087867]">{settings.adaptive && offer ? 'Get an instant quote' : price ? `${price} · studio format` : 'Request a custom quote'}</p>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function ProjectCard({ order, now }: { order: BillingOrder; now: number }) {
  const kit = order.creative?.kit;
  const action = needsAction(order, false, now);
  const delivered = order.status === 'DELIVERED';
  const cover = kit?.look ?? String((order.id.charCodeAt(0) + order.id.charCodeAt(order.id.length - 1)) % 3);
  const active = projectGroup(order, now) === 'production';
  return (
    <Link to={`/orders?project=${encodeURIComponent(order.id)}`} className="creator-card creator-project flex min-w-0 flex-col overflow-hidden">
      <div className="relative aspect-[2.45] overflow-hidden bg-slate-100">
        <StyleSketch styleKey={cover} accent={kit?.color} />
        <div className="absolute inset-x-3 top-3 flex flex-wrap items-center justify-between gap-2">
          <span className={`rounded-full px-3 py-1 text-xs font-semibold shadow-sm ${action ? 'bg-[#ffedca] text-amber-950' : delivered ? 'bg-[#d8f5e9] text-[#125742]' : 'bg-white/95 text-[#13253a]'}`}>
            {orderLabel(order, now)}
          </span>
          {order.production?.mode === 'rehearsal' && <span className="rounded-md bg-black/75 px-2 py-1 text-xs font-medium text-white">Rehearsal</span>}
        </div>
      </div>
      <div className="flex grow flex-col p-5">
        <p className="text-xs font-medium text-slate-500">{orderKind(order)}{kit?.name && ` · ${kit.name}`}</p>
        <h3 className="mt-2 line-clamp-2 text-lg leading-snug font-semibold tracking-tight wrap-anywhere">{titleOf(order)}</h3>
        {active && order.production && <p className="mt-2 line-clamp-2 text-sm text-slate-600">{order.production.stage}</p>}
        <p className={`mt-auto pt-4 text-xs ${overdue(order, now) ? 'text-red-700' : 'text-slate-500'}`}>{projectTiming(order, now)}</p>
        <div className="mt-4 flex items-center justify-between gap-2 border-t border-black/10 pt-3 text-sm font-semibold text-[#087867]">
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
  const { user, workspace } = useStudioSession();
  const billing = useBilling();
  const account = billing.data?.accounts.find((account) => account.id === user?.id);
  const visible = projectShelf(orders, filter, search, now);
  const latestBrand = visible.filter((order) => order.creative?.kit).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  const isClosing = !!account?.deletionRequestedAt;
  const draftUrl = !isClosing && latestBriefLink(workspace.id, user?.id, new Set(orders.filter(order => order.creative?.kit).map(order => order.id)));
  const draftBanner = (draftUrl || data.intakeClosed) && !isClosing && (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#eaf5ef] px-5 py-3 text-sm text-[#135649]">
      <p>{data.intakeClosed ? 'New orders are paused. You can still prepare your next brief.' : 'You have an unfinished brief in this tab.'}</p>
      {draftUrl && <Link className="inline-flex min-h-11 items-center gap-2 font-semibold hover:underline" to={draftUrl}>Continue draft <Arrow /></Link>}
    </div>
  );
  if (!orders.length && !isClosing) return <div className="space-y-5">{draftBanner}<EmptyStudio settings={data} /><SeriesPlanner orders={orders} /><CreativeProfile /></div>;
  return (
    <div className="space-y-7">
      <header className="flex flex-wrap items-end justify-between gap-5">
        <div className="space-y-2">
          <p className={`${small} text-[#087867]`}>Your workspace</p>
          <h1 className="creator-title">Projects</h1>
        </div>
        {!isClosing && <div className="flex flex-wrap items-center gap-3">
          {latestBrand && <Link to={`/orders?new=EPISODE&kit=${encodeURIComponent(latestBrand.id)}`} className="inline-flex min-h-11 max-w-full items-center px-1 text-sm font-semibold text-[#087867] hover:underline">
            Reuse brand{latestBrand.creative?.kit.name && <span className="ml-1 max-w-36 truncate">· {latestBrand.creative.kit.name}</span>}
          </Link>}
          <Link to="/orders?new=SAMPLE" className={createLink}><span aria-hidden className="text-xl leading-none font-normal">+</span>New project</Link>
        </div>}
      </header>
      {draftBanner}
      {!isClosing && <SeriesPlanner orders={orders} />}
      {!isClosing && <CreativeProfile />}
      {isClosing && <p className="rounded-xl bg-amber-50 p-4 text-sm text-amber-950">Account deletion is pending. You can still view your existing orders.</p>}
      <section className="creator-card grid grid-cols-2 gap-px overflow-hidden sm:grid-cols-4" aria-label="Filter projects">
        {modes.map(([key, name]) => {
          const count = key === 'all' ? orders.length : orders.filter((order) => projectGroup(order, now) === key).length;
          return <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
            className="group relative space-y-1 p-4 text-left hover:bg-[#f4f8f6] aria-pressed:bg-[#13253a] aria-pressed:text-white sm:px-6 sm:py-5">
            <span className="flex items-center gap-2 text-sm font-medium text-slate-600 group-aria-pressed:text-[#d1dfec]">
              {name}{key === 'action' && count > 0 && <span aria-hidden className="size-2 rounded-full bg-amber-400" />}
            </span>
            <span className="block text-3xl font-semibold tracking-tight tabular-nums">{count}</span>
            <span aria-hidden className="absolute right-4 bottom-5 text-[#82dfc0] opacity-0 group-aria-pressed:opacity-100"><Arrow /></span>
          </button>;
        })}
      </section>
      <section aria-label="Project library" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">Project library</h2>
            <p className="mt-1 text-xs text-slate-500" role="status">
              {visible.length} of {orders.length}{lastSync > 0 && ` · Updated ${new Date(lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
            </p>
          </div>
          <label className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-black/10 bg-white px-3 sm:w-72">
            <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="size-5 shrink-0 text-slate-500">
              <circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" strokeLinecap="round" />
            </svg>
            <input className="min-w-0 grow bg-transparent py-2 text-base sm:text-sm" type="search" aria-label="Search projects" placeholder="Search briefs or brands" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
        </div>
        {!visible.length ? <div className="creator-card p-7 text-center">
          <p className="font-semibold">No matching projects</p>
          <button type="button" className="min-h-11 text-sm text-[#087867] underline" onClick={() => { setFilter('all'); setSearch(''); }}>Clear filters</button>
        </div> : <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((order) => <ProjectCard key={order.id} order={order} now={now} />)}
        </div>}
      </section>
      {account && <Link to="/billing" className="creator-card flex min-h-16 flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
        <span>Available credit <strong className="ml-2 tabular-nums">{formatCents(account.availableCents)}</strong></span>
        <span className="inline-flex items-center gap-2 font-semibold text-[#087867]">Manage billing <Arrow /></span>
      </Link>}
    </div>
  );
}
