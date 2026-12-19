import { useEffect, useRef, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { useStudioSession } from './studio-account.tsx';
import { StudioBrand } from './studio-brand.tsx';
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
    <div className="creator-shell min-h-dvh">
      <header className="creator-mast relative z-20 pt-[env(safe-area-inset-top)]">
        <div className="creator-mast-inner mx-auto max-w-[1192px] px-4 sm:px-8">
          <Link to="/orders" className="creator-home min-w-0">
            <StudioBrand name={workspace.name} />
          </Link>
          <nav aria-label="Client workspace" className="creator-nav">
            {([['/orders', 'Projects'], ['/billing', 'Billing']] as const).map(([route, label]) => (
              <NavLink key={route} to={route}>
                {label}
              </NavLink>
            ))}
            <BuyerUpdates />
          </nav>
          <div className="flex items-center justify-end gap-3">
            <span className="creator-mode">
              {workspace.billing === 'sandbox' ? 'Sandbox' : 'Stripe test'}
            </span>
            <details className="relative" ref={menu} onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
              }
            }}>
              <summary aria-label="Account menu" className="flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center [&::-webkit-details-marker]:hidden">
                <span className="creator-avatar">{initials}</span>
              </summary>
              <div className="creator-card absolute top-full right-0 w-64 max-w-[80vw] space-y-1 p-4 shadow-lg">
                <p className="text-sm font-semibold wrap-anywhere">{user.name}</p>
                <p className="creator-muted pb-2 text-sm wrap-anywhere">{user.email}</p>
                <button className="creator-link min-h-11 w-full pt-2 text-left text-sm font-medium hover:underline" type="button" onClick={logout}>Sign out</button>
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
