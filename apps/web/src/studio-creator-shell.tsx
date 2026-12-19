import { useEffect, useRef, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { useStudioSession } from './studio-account.tsx';
import { BuyerUpdates } from './studio-updates-inbox.tsx';
import './studio-creator.css';

export function CreatorShell({ children }: { children: ReactNode }) {
  const { workspace, user, logout } = useStudioSession();
  const menu = useRef<HTMLDetailsElement>(null);
  const { pathname, search } = useLocation();
  useEffect(() => {
    if (menu.current) menu.current.open = false;
    window.scrollTo(0, 0);
  }, [pathname, search]);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  if (!user) return null;
  const initials = user.name.split(/\s+/).slice(0, 2).map((part) => part.charAt(0)).join('').toUpperCase();
  return (
    <div className="creator-shell min-h-dvh bg-[#f8f7f3] text-[#13253a]">
      <header className="relative z-20 border-b border-black/10 bg-white/80 pt-[env(safe-area-inset-top)]">
        <div className="mx-auto grid max-w-[1192px] grid-cols-[1fr_auto] items-center gap-x-4 px-4 sm:grid-cols-[1fr_auto_1fr] sm:px-8">
          <Link to="/orders" className="flex min-h-16 min-w-0 items-center gap-2.5 text-lg font-semibold tracking-tight sm:min-h-19">
            <svg aria-hidden viewBox="0 0 40 40" width="35" height="35" className="shrink-0">
              <rect width="40" height="40" rx="11" fill="#13253a" />
              <path d="M10 10h7v20h-7z" fill="#75d9bd" />
              <path d="M17 10 32 20 17 30z" fill="#fcfaf3" />
              <path d="M10 10h7v8z" fill="#087867" />
            </svg>
            <span className="truncate">{workspace.name}</span>
          </Link>
          <nav aria-label="Client workspace" className="order-last col-span-2 flex h-full gap-5 sm:order-none sm:col-span-1">
            {([['/orders', 'Projects'], ['/billing', 'Billing']] as const).map(([route, label]) => (
              <NavLink key={route} to={route} className="inline-flex min-h-11 items-center border-b-2 border-transparent px-1 text-sm font-medium text-slate-500 hover:text-slate-900 aria-[current=page]:border-[#087867] aria-[current=page]:text-[#087867]">
                {label}
              </NavLink>
            ))}
            <BuyerUpdates />
          </nav>
          <div className="flex items-center justify-end gap-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-900">
              <span className="size-1.5 rounded-full bg-amber-500" aria-hidden />
              {workspace.billing === 'sandbox' ? 'Sandbox' : 'Stripe test'}
            </span>
            <details className="relative" ref={menu} onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}>
              <summary aria-label="Account menu" className="flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center [&::-webkit-details-marker]:hidden">
                <span className="grid size-9 place-items-center rounded-full bg-[#dcece5] text-xs font-semibold text-[#156553]">{initials}</span>
              </summary>
              <div className="absolute top-full right-0 w-64 max-w-[80vw] space-y-1 rounded-xl border border-black/10 bg-white p-4 shadow-lg">
                <p className="text-sm font-semibold wrap-anywhere">{user.name}</p>
                <p className="pb-2 text-xs wrap-anywhere text-slate-500">{user.email}</p>
                <button className="min-h-11 w-full border-t border-black/10 pt-2 text-left text-sm font-medium hover:underline" type="button" onClick={logout}>Sign out</button>
              </div>
            </details>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1192px] px-4 pt-6 pb-[calc(3rem+env(safe-area-inset-bottom))] sm:px-8 sm:pt-10">
        {children}
      </main>
    </div>
  );
}
