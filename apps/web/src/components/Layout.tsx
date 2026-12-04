import type { HealthView } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { Component, Suspense, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { Link, useLocation, useNavigationType } from 'react-router';
import { ApiError, api } from '../api.ts';
import { CHUNK_RELOAD_KEY, HEALTH_TONE_WORDS, TABS, activeTab, healthTone, isChunkLoadError, shouldReloadForChunk, type TabKey } from '../making-plan.ts';
import { PRODUCT_NAME } from '../product.ts';

/**
 * GET /api/health, keeping its answer when the database is down: the route then answers 503 with the same body, and
 * that body (database: error) is what the dot and System must show, not "could not be reached".
 */
/** The shell's own key: the pages' ['health'] queries throw on a 503, this one keeps the body. */
export const HEALTH_KEY = ['health', 'shell'] as const;

export async function fetchHealth(): Promise<HealthView> {
  try {
    return await api.health();
  } catch (err) {
    if (err instanceof ApiError && err.status === 503 && err.body && typeof err.body === 'object' && 'database' in err.body) return err.body as HealthView;
    throw err;
  }
}

/**
 * Opens each newly visited page at the top; Back and Forward keep the browser's own scroll restoration. A link to a
 * part of a page (#judge) is left to that page, which scrolls there once its data has loaded (useAnchor).
 */
function ScrollToTop() {
  const { pathname, hash } = useLocation();
  const navigationType = useNavigationType();
  useEffect(() => {
    if (navigationType !== 'POP' && !hash) window.scrollTo(0, 0);
  }, [pathname, hash, navigationType]);
  return null;
}

/** Reloads the page once to fetch a new build's files (sessionStorage stops a loop); false when it already tried. */
export function reloadOnceForNewBuild(): boolean {
  try {
    if (!shouldReloadForChunk(sessionStorage.getItem(CHUNK_RELOAD_KEY), Date.now())) return false;
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

/**
 * A page that throws, or whose code cannot be fetched, fails inside the shell: the header and the tabs stay, and the
 * page's place says so in one sentence with a Reload button. Code that cannot be fetched is usually a deploy that
 * replaced it: the page reloads itself once first. Keyed on the path, so another page starts clean.
 */
class PageErrorBoundary extends Component<{ children: ReactNode }, { error: unknown; reloading: boolean }> {
  override state: { error: unknown; reloading: boolean } = { error: null, reloading: false };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override componentDidCatch(error: unknown, info: ErrorInfo) {
    if (isChunkLoadError(error) && reloadOnceForNewBuild()) this.setState({ reloading: true });
    else console.error('A page failed', error, info.componentStack);
  }
  override render() {
    if (this.state.error === null) return this.props.children;
    if (this.state.reloading) return <PageLoading />;
    return (
      <div className="space-y-3 py-8 text-center" role="alert" data-page-error>
        <p className="text-sm text-stone-700">{isChunkLoadError(this.state.error) ? 'This page could not be loaded.' : 'This page could not be shown.'}</p>
        <button type="button" onClick={() => window.location.reload()} className="inline-flex min-h-11 items-center rounded-md bg-stone-900 px-4 text-sm font-medium text-white hover:bg-stone-700">
          Reload
        </button>
      </div>
    );
  }
}

/**
 * The path the browser is going to while the router still shows the old page (it renders the next page in a
 * transition, so a page whose code is still loading keeps the old one on screen). The URL changes at once; this reads
 * it after every click and Back or Forward, and clears when the new page is shown.
 */
function usePendingPath(shownPath: string): string | null {
  const [pending, setPending] = useState<string | null>(null);
  const shown = useRef(shownPath);
  shown.current = shownPath;
  useEffect(() => setPending(null), [shownPath]);
  useEffect(() => {
    const check = () => {
      const now = window.location.pathname;
      setPending(now !== shown.current ? now : null);
    };
    const onClick = () => window.setTimeout(check, 0);
    document.addEventListener('click', onClick);
    window.addEventListener('popstate', onClick);
    return () => {
      document.removeEventListener('click', onClick);
      window.removeEventListener('popstate', onClick);
    };
  }, []);
  return pending;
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
    <p className="py-8 text-center text-sm text-stone-500" aria-live="polite">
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
  const pending = usePendingPath(pathname);
  // A tapped tab is the active one at once, while its page's code is still loading.
  const current = activeTab(pending ?? pathname);
  const health = useQuery({ queryKey: HEALTH_KEY, queryFn: fetchHealth, refetchInterval: 30_000 });
  const tone = healthTone(health.data, health.isError);
  // The Home badge is the inbox's count, as the old Inbox link had it: ideas waiting, and finished videos the Judge did
  // not send back. It counts what Home shows; the board's own "needs you" count is on the Making page.
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: api.inbox, refetchInterval: 60_000 });
  const waiting = (inbox.data?.ideas.length ?? 0) + (inbox.data?.videos.filter((v) => v.judge?.verdict !== 'SEND_BACK').length ?? 0);

  const tabs = TABS.map((t) => ({ ...t, active: current === t.key, badge: t.key === 'home' && waiting > 0 ? waiting : null }));

  return (
    <div className="min-h-screen">
      <ScrollToTop />
      {pending !== null && <div className="fixed inset-x-0 top-[calc(3rem+env(safe-area-inset-top))] z-40 h-0.5 animate-pulse bg-sky-600" role="progressbar" aria-label="Loading the page" data-pending />}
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
              <Link
                to={t.to}
                aria-current={t.active ? 'page' : undefined}
                className={`flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium ${t.active ? 'bg-stone-900 text-white' : 'text-stone-700 hover:bg-stone-100'}`}
              >
                <TabIcon tab={t.key} />
                <span className="flex-1">{t.label}</span>
                {t.badge !== null && (
                  <span className={`rounded-full px-1.5 py-0.5 text-xs tabular-nums ${t.active ? 'bg-white text-stone-900' : 'bg-red-600 text-white'}`}>
                    <span aria-hidden="true">{t.badge}</span>
                    <span className="sr-only">, {t.badge} waiting</span>
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="md:pl-48">
        <main className="mx-auto max-w-6xl px-4 pt-5 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-6 md:pb-8">
          <PageErrorBoundary key={pathname}>
            <Suspense fallback={<PageLoading />}>{children}</Suspense>
          </PageErrorBoundary>
        </main>
      </div>

      {/* The bottom bar (phone). */}
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 border-t border-stone-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        <ul className="grid grid-cols-5">
          {tabs.map((t) => (
            <li key={t.key}>
              <Link
                to={t.to}
                aria-current={t.active ? 'page' : undefined}
                className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${t.active ? 'text-stone-900' : 'text-stone-500'}`}
              >
                {t.active && <span className="absolute top-0 left-1/2 h-0.5 w-8 -translate-x-1/2 rounded-full bg-stone-900" />}
                <span className="relative">
                  <TabIcon tab={t.key} />
                  {t.badge !== null && (
                    <span className="absolute -top-1.5 left-4 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] leading-4 text-white tabular-nums">
                      <span aria-hidden="true">{t.badge}</span>
                      <span className="sr-only">, {t.badge} waiting</span>
                    </span>
                  )}
                </span>
                <span>{t.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
