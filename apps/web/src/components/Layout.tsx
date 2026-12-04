import { useQuery } from '@tanstack/react-query';
import { Suspense, useEffect, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigationType } from 'react-router';
import { api } from '../api.ts';
import { HEALTH_TONE_WORDS, TABS, activeTab, healthTone, type TabKey } from '../making-plan.ts';
import { PRODUCT_NAME } from '../product.ts';

/** Opens each newly visited page at the top; Back and Forward keep the browser's own scroll restoration. */
function ScrollToTop() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  useEffect(() => {
    if (navigationType !== 'POP') window.scrollTo(0, 0);
  }, [pathname, navigationType]);
  return null;
}

/** Simple line icons, 24 px, drawn in the text colour. */
const ICON_PATHS: Record<TabKey, ReactNode> = {
  home: <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />,
  making: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <rect x="3" y="10" width="13" height="4" rx="1" />
      <rect x="3" y="16" width="8" height="4" rx="1" />
    </>
  ),
  channels: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="m8 2 4 4 4-4" />
    </>
  ),
  money: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .9-3 2s1.3 1.7 3 2 3 .9 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6.5v11" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="19" cy="12" r="1.5" />
    </>
  ),
};

function TabIcon({ tab }: { tab: TabKey }) {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICON_PATHS[tab]}
    </svg>
  );
}

const DOT: Record<ReturnType<typeof healthTone>, string> = { green: 'bg-emerald-500', amber: 'bg-amber-400', red: 'bg-red-500' };

/** The quiet stand-in while a page's code loads. */
export function PageLoading() {
  return (
    <p className="py-8 text-center text-sm text-stone-400" aria-live="polite">
      Loading…
    </p>
  );
}

/**
 * The phone shell: a header with the product's name and a health dot, the page, and five tabs. On a phone the tabs
 * are a bar at the bottom, clear of the home indicator; from 768 px wide they are a rail on the left.
 */
export function Layout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const current = activeTab(pathname);
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 30_000 });
  const tone = healthTone(health.data, health.isError);
  // The Home badge is the inbox's count, as the old Inbox link had it: ideas waiting, and finished videos the Judge did
  // not send back. It counts what Home shows; the board's own "needs you" count is on the Making page.
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: api.inbox, refetchInterval: 60_000 });
  const waiting = (inbox.data?.ideas.length ?? 0) + (inbox.data?.videos.filter((v) => v.judge?.verdict !== 'SEND_BACK').length ?? 0);

  const tabs = TABS.map((t) => ({ ...t, active: current === t.key, badge: t.key === 'home' && waiting > 0 ? waiting : null }));

  return (
    <div className="min-h-screen">
      <ScrollToTop />
      <header className="sticky top-0 z-30 border-b border-stone-200 bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur">
        <div className="flex h-12 items-center justify-between pr-1 pl-4 md:pl-5">
          <Link to="/" className="text-base font-semibold tracking-tight text-stone-900">
            {PRODUCT_NAME}
          </Link>
          <Link to="/more/system" className="flex h-11 min-w-11 items-center justify-center gap-2 rounded-md px-2 text-xs text-stone-500 hover:bg-stone-100" aria-label={`System: ${HEALTH_TONE_WORDS[tone]}`} title={HEALTH_TONE_WORDS[tone]} data-health={tone}>
            <span className="hidden md:inline">System</span>
            <span className={`inline-block h-2.5 w-2.5 rounded-full ${DOT[tone]}`} />
          </Link>
        </div>
      </header>

      {/* The rail (desktop). */}
      <nav aria-label="Main" className="fixed top-[calc(3rem+env(safe-area-inset-top))] bottom-0 left-0 z-20 hidden w-48 border-r border-stone-200 bg-white px-2 py-3 md:block">
        <ul className="space-y-1">
          {tabs.map((t) => (
            <li key={t.key}>
              <NavLink
                to={t.to}
                aria-current={t.active ? 'page' : undefined}
                className={`flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium ${t.active ? 'bg-stone-900 text-white' : 'text-stone-700 hover:bg-stone-100'}`}
              >
                <TabIcon tab={t.key} />
                <span className="flex-1">{t.label}</span>
                {t.badge !== null && <span className={`rounded-full px-1.5 py-0.5 text-xs tabular-nums ${t.active ? 'bg-white text-stone-900' : 'bg-red-600 text-white'}`}>{t.badge}</span>}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>

      <div className="md:pl-48">
        <main className="mx-auto max-w-6xl px-4 pt-5 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-6 md:pb-8">
          <Suspense fallback={<PageLoading />}>{children}</Suspense>
        </main>
      </div>

      {/* The bottom bar (phone). */}
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-stone-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        <ul className="grid grid-cols-5">
          {tabs.map((t) => (
            <li key={t.key}>
              <NavLink
                to={t.to}
                aria-current={t.active ? 'page' : undefined}
                className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${t.active ? 'text-stone-900' : 'text-stone-500'}`}
              >
                {t.active && <span className="absolute top-0 left-1/2 h-0.5 w-8 -translate-x-1/2 rounded-full bg-stone-900" />}
                <span className="relative">
                  <TabIcon tab={t.key} />
                  {t.badge !== null && (
                    <span className="absolute -top-1.5 left-4 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] leading-4 text-white tabular-nums" aria-label={`${t.badge} waiting`}>
                      {t.badge}
                    </span>
                  )}
                </span>
                <span>{t.label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
