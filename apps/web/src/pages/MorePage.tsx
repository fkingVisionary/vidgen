import { useStudioSession } from '../studio-account.tsx';
import { ATTENTION_WORDS } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { HEALTH_KEY, fetchHealth } from '../components/Layout.tsx';
import { HEALTH_TONE_WORDS, healthTone, providerSlots } from '../making-plan.ts';

const row = 'flex min-h-12 items-center justify-between gap-3 px-4 py-2 hover:bg-stone-50';

function LinkList({ items }: { items: { to: string; label: string; note: string }[] }) {
  return (
    <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-stone-200 bg-white">
      {items.map((i) => (
        <li key={i.to}>
          <Link to={i.to} className={row}>
            <span className="min-w-0">
              <span className="block text-sm font-medium text-stone-900">{i.label}</span>
              <span className="block text-xs text-stone-500">{i.note}</span>
            </span>
            <span className="text-stone-400" aria-hidden="true">
              ›
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** More: everything that is not one of the four questions. The libraries, the projects table, and System. */

/**
 * Provider slots whose real work runs outside the slot, so the slot stays a mock on purpose (KNOWN_ISSUES KI-09):
 * shown as "not used" with where the work really happens, not as a placeholder.
 */
const UNUSED_SLOTS: Record<string, string> = {
  VIDEO: 'Not used: pictures are drawn, then animated by the studio\'s own renderer',
  RENDER: 'Not used: videos are made by the animation render, which is real',
  PUBLISHING: 'Not used: uploads go through each channel\'s own YouTube connection',
};

/** What a mock slot that does matter means for the videos. */
const SLOT_NOTES: Record<string, string> = {
  MUSIC: 'No background music yet: videos have narration and sound effects only',
};

export function MorePage() {
  const { user, workspace } = useStudioSession();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">More</h1>
      <section className="space-y-2">
        <h2 className="break-words text-sm font-semibold tracking-wide text-stone-500 uppercase">{workspace.name}</h2>
        <LinkList items={[
          ...(user?.role === 'OWNER' ? [
            { to: '/audience', label: 'Audience insights', note: 'Compare uploads, inspect retention and plan channel tests' },
          ] : []),
          ...(user?.role === 'OWNER' && workspace.billing && workspace.billing !== 'off' ? [
            { to: '/command', label: 'Command centre', note: 'Daily numbers, interventions and personal deadlines' },
            { to: '/readiness', label: 'Production readiness', note: 'Verify anthology revisions, match receipts and rehearse delivery' },
            { to: '/episode-qa', label: 'Full episode QA', note: 'Check story continuity, audio timing, chapters and revisions' },
            { to: '/economics', label: 'Studio economics', note: 'Production receipts, sustainable prices and weekly capacity' },
            { to: '/benchmark', label: 'Continuity benchmark', note: 'Compare judge results and correction costs' },
            { to: '/orders', label: 'Client orders', note: 'Quote requests, review rounds and approved deliveries' },
            ...(workspace.storefront ? [{ to: '/growth', label: 'Growth', note: 'Acquisition, applications, memberships and retention' }] : []),
            { to: '/billing', label: 'Billing', note: 'Client balances, allowances and account requests' },
          ] : []),
          { to: '/operations', label: 'Operations', note: 'Production health, costs and alerts' },
          { to: '/reviews', label: user ? 'Reviews & delivery' : 'Delivery', note: user ? 'Review finished versions, read notes and download approved masters' : 'Approve and download finished masters without uploading to YouTube' },
          ...(user?.role === 'OWNER' ? [{ to: '/team', label: 'Team', note: 'Invite members and manage their access' }] : []),
        ]} />
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold tracking-wide text-stone-500 uppercase">Productions</h2>
        <LinkList
          items={[
            { to: '/projects', label: 'Projects', note: 'Every project as a table; start a new one' },
            { to: '/more/activity', label: ATTENTION_WORDS.activityLink, note: ATTENTION_WORDS.activityHint },
          ]}
        />
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold tracking-wide text-stone-500 uppercase">Libraries</h2>
        <LinkList
          items={[
            { to: '/writing', label: 'House style', note: 'Examples, the style bible and the rubric' },
            { to: '/voice-profiles', label: 'Voice profiles', note: 'How narration sounds' },
            { to: '/visual-profiles', label: 'Visual profiles', note: 'How a film looks' },
          ]}
        />
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold tracking-wide text-stone-500 uppercase">System</h2>
        <LinkList items={[{ to: '/more/system', label: 'System', note: 'Health, which providers are mock, the version' }]} />
      </section>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-sm">
      <dt className="shrink-0 text-stone-500">{label}</dt>
      <dd className="min-w-0 text-right break-words text-stone-900">{children}</dd>
    </div>
  );
}

const STATE_TONE: Record<string, string> = { ok: 'text-emerald-700', embedded: 'text-emerald-700', error: 'text-red-700', degraded: 'text-red-700', disabled: 'text-stone-700', mock: 'text-amber-800' };

/**
 * More > System: what GET /api/health says, in full. The header's dot opens it. Mock is said per provider slot,
 * exactly as the API reports each one.
 */
export function SystemPage() {
  const health = useQuery({ queryKey: HEALTH_KEY, queryFn: fetchHealth, refetchInterval: 30_000 });
  const h = health.data;
  const tone = healthTone(h, health.isError);
  const slots = h ? providerSlots(h) : [];
  // Slots whose real work runs elsewhere (KI-09): a mock there is not a placeholder in any video, so it is not counted as one.
  const mock = slots.filter((s) => s.mock && !UNUSED_SLOTS[s.kind]);
  return (
    <div className="space-y-6">
      <div>
        <Link to="/more" className="inline-flex min-h-11 items-center text-sm text-stone-500 hover:underline">
          ← More
        </Link>
        <h1 className="text-2xl font-semibold">System</h1>
        <p className="mt-1 flex items-center gap-2 text-sm text-stone-700" data-health={tone}>
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${tone === 'green' ? 'bg-emerald-500' : tone === 'amber' ? 'bg-amber-400' : 'bg-red-500'}`} />
          {HEALTH_TONE_WORDS[tone]}
        </p>
      </div>

      {health.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {health.isError && <p className="text-sm break-words text-red-700">The server did not answer: {health.error.message}</p>}

      {h && (
        <>
          <section className="space-y-2">
            <h2 className="text-sm font-semibold tracking-wide text-stone-500 uppercase">Health</h2>
            <dl className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
              <Fact label="API">
                <span className={STATE_TONE[h.status]}>{h.status}</span>
              </Fact>
              <Fact label="Database">
                <span className={STATE_TONE[h.database]}>{h.database}</span>
              </Fact>
              <Fact label="Worker">
                {/* "disabled" means this process does not run jobs; a worker running as its own service is not visible here. */}
                <span className={STATE_TONE[h.worker]}>{h.worker === 'embedded' ? 'runs inside the API' : 'not checked here'}</span>
                {h.worker !== 'embedded' && <span className="block text-xs text-stone-500">The API does not run jobs itself; a worker service, if there is one, is not visible from it.</span>}
              </Fact>
              <Fact label="Storage">
                <span className={STATE_TONE[h.storage]}>{h.storage}</span>
                {h.storageDetail && <span className="block text-xs text-stone-500">{h.storageDetail}</span>}
              </Fact>
              <Fact label="Voice">
                <span className={STATE_TONE[h.voice]}>{h.voice}</span>
                {h.voiceDetail && <span className="block text-xs text-stone-500">{h.voiceDetail}</span>}
              </Fact>
            </dl>
          </section>

          <section className="space-y-2" data-provider-slots>
            <h2 className="text-sm font-semibold tracking-wide text-stone-500 uppercase">Providers</h2>
            <p className="text-sm text-stone-700">
              {mock.length === 0
                ? 'Every provider slot is real.'
                : mock.length === slots.length
                  ? 'Every provider slot is a mock: no work is real.'
                  : `${mock.length} of ${slots.length} provider slots are mocks: ${mock.map((s) => s.kind.toLowerCase()).join(', ')}. Work in those slots is a labelled placeholder; the rest is real.`}
            </p>
            <ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
              {slots.map((s) => (
                <li key={s.kind} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm" data-slot={s.kind} data-mock={s.mock}>
                  <span className="min-w-0">
                    <span className="block font-medium text-stone-900">{s.kind.length <= 2 ? s.kind : s.kind.charAt(0) + s.kind.slice(1).toLowerCase()}</span>
                    <span className="block text-xs break-words text-stone-500">{s.mock ? (UNUSED_SLOTS[s.kind] ?? SLOT_NOTES[s.kind] ?? s.name) : s.name}</span>
                  </span>
                  {s.mock && UNUSED_SLOTS[s.kind] ? (
                    <span className="shrink-0 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-semibold text-stone-600">not used</span>
                  ) : s.mock ? (
                    <span className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">MOCK</span>
                  ) : (
                    <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-900">real</span>
                  )}
                </li>
              ))}
            </ul>
            {h.realStages.length > 0 && <p className="text-xs text-stone-600">Stages that run for real: {h.realStages.map((s) => s.toLowerCase().replaceAll('_', ' ')).join(', ')}.</p>}
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold tracking-wide text-stone-500 uppercase">Version</h2>
            <dl className="divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white">
              <Fact label="Version">v{h.version}</Fact>
              <Fact label="Commit">{h.commit ? <code className="text-xs">{h.commit.slice(0, 12)}</code> : 'not reported'}</Fact>
              <Fact label="Environment">{h.environment}</Fact>
            </dl>
          </section>
        </>
      )}
    </div>
  );
}
