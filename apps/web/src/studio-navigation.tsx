import { useEffect, useRef } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { HEALTH_TONE_WORDS, type HealthTone } from './making-plan.ts';
import { badgeWords } from './attention-plan.ts';
import { useStudioSession, type StudioSessionView } from './studio-account.tsx';
import { StudioBrand } from './studio-brand.tsx';

export function hasOwnerDashboard({ user, workspace, mode }: StudioSessionView) {
  return mode === 'accounts' && workspace.kind === 'customer' && user?.role === 'OWNER' &&
    (workspace.billing === 'sandbox' || workspace.billing === 'stripe_test');
}

/** Only the customer studio uses this entry point. Keep the production inbox reachable. */
export function StudioNavigation({ system }: { system?: { tone: HealthTone; waiting: number } }) {
  const session = useStudioSession();
  const { workspace, user, logout } = session;
  const menu = useRef<HTMLDetailsElement>(null);
  const location = useLocation();
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [location.key]);
  useEffect(() => {
    const close = (event: Event) => {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('focusin', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('focusin', close);
    };
  }, []);
  if (!hasOwnerDashboard(session) || !user) return null;
  const initials = user.name.trim().split(/\s+/).slice(0, 2).map(word => word.charAt(0)).join('').toUpperCase();
  return <header className="studio-mast">
    <div className="studio-mast-inner">
      <Link to="/command" className="min-w-0"><StudioBrand name={workspace.name} /></Link>
      <nav aria-label="Owner workspace" className="studio-nav">
        <NavLink to="/command">Overview</NavLink>
        <NavLink to="/orders">Orders</NavLink>
        {workspace.storefront && <NavLink to="/growth">Growth</NavLink>}
        <NavLink to="/billing">Billing</NavLink>
      </nav>
      <div className="studio-profile">
        <span className="studio-mode">{workspace.billing === 'sandbox' ? 'Sandbox' : 'Stripe test'}</span>
        <details ref={menu} onKeyDown={e => {
          if (e.key === 'Escape') {
            e.currentTarget.open = false;
            e.currentTarget.querySelector('summary')?.focus();
          }
        }}>
          <summary aria-label="Account and studio tools">
            <span className="studio-avatar">{initials}</span>
            {system && system.waiting > 0 && <span className="studio-count">{system.waiting}</span>}
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m3 6 5 5 5-5"/></svg>
          </summary>
          <div className="studio-menu">
            <div><strong>{user.name}</strong><span>Studio owner</span></div>
            <nav aria-label="Workspace reports">
              <NavLink to="/economics">Economics</NavLink>
              <NavLink to="/audience">Audience insights</NavLink>
              <NavLink to="/readiness">Production readiness</NavLink>
              <NavLink to="/episode-qa">Episode QA</NavLink>
              <NavLink to="/benchmark">Benchmark</NavLink>
            </nav>
            {system && <>
              <nav aria-label="Production">
                <NavLink to="/inbox">Inbox {system.waiting > 0 && <span>{badgeWords(system.waiting)}</span>}</NavLink>
                <NavLink to="/making">Making</NavLink>
                <NavLink to="/channels">Channels</NavLink>
                <NavLink to="/reviews">Reviews &amp; delivery</NavLink>
                <NavLink to="/money">Costs</NavLink>
                <NavLink to="/operations">Operations</NavLink>
                <NavLink to="/team">Team</NavLink>
                <NavLink to="/more/system">System <span data-health={system.tone}>{HEALTH_TONE_WORDS[system.tone]}</span></NavLink>
                <NavLink to="/more" end>More tools</NavLink>
              </nav>
              <button type="button" onClick={logout}>Sign out</button>
            </>}
          </div>
        </details>
      </div>
    </div>
  </header>;
}
