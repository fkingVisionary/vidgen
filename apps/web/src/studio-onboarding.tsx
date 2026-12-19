import type { StudioKit } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from './api.ts';
import { useStudioSession } from './studio-account.tsx';
import { calendar, type ChannelPlan } from './studio-market-model.ts';

type Preferences = { kit: StudioKit | null; config: ChannelPlan | null; contact: boolean; referral: string };
const path = '/api/billing/onboarding';

export function useOnboarding(enabled: boolean) {
  const { workspace, user } = useStudioSession();
  return useQuery({
    enabled: !!workspace.storefront && user?.role === 'CLIENT' && enabled,
    queryKey: ['studio-onboarding', workspace.id, user?.id],
    queryFn: () => request<Preferences>('GET', path),
    staleTime: 30_000, retry: false,
  });
}

export function StudioPreferences({ closing }: { closing: boolean }) {
  const client = useQueryClient();
  const state = useOnboarding(true);
  const [pending, setPending] = useState<boolean>();
  const [copied, setCopied] = useState(false);
  const change = useMutation({
    mutationFn: (contact: boolean) => request('POST', path, { contact }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['studio-onboarding'] }),
    onSettled: () => setPending(undefined),
    retry: false,
  });
  if (!state.data) return state.isError ? <button className="min-h-11 underline" onClick={() => void state.refetch()}>Retry loading preferences</button> : null;
  const { contact, config, referral } = state.data;
  const href = window.location.origin + '/start?utm_source=referral&ref=' + referral;
  return (
    <section className="creator-card space-y-4 p-5 text-sm">
      <h2 className="text-lg font-semibold">Your channel plan</h2>
      {config && <>
        <details>
          <summary className="cursor-pointer py-2 font-medium">{config.name} · Four-week outline</summary>
          <p className="text-stone-600">These ideas are saved for reference. Use the series planner in Projects to schedule quotes.</p>
          <ol className="my-3 space-y-2">{calendar(config).map(item => <li key={item.day}><strong>Day {item.day}</strong> · {item.title}</li>)}</ol>
        </details>
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" className="size-5 shrink-0" checked={pending ?? contact} disabled={pending !== undefined || closing}
            onChange={e => {
              setPending(e.target.checked);
              change.mutate(e.target.checked);
            }} />
          Allow optional channel planning reminders and offers. No messages are sent in rehearsal.
        </label>
        {change.isPending && <p className="text-stone-600" role="status">Saving your preference…</p>}
        {change.isSuccess && <p className="text-[#087867]" role="status">Preference saved.</p>}
        {change.isError && <p className="text-red-700" role="alert">Unable to save preferences. Try again.</p>}
      </>}
      {!closing && <div className="space-y-2">
        <h3 className="font-semibold">Share a referral link</h3>
        <p className="text-stone-600">Anyone with this link can explore the demo. Referrals are tracked without rewards.</p>
        <div className="flex flex-wrap gap-2">
          <input value={href} readOnly aria-label="Referral link" onFocus={e => e.target.select()}
            className="min-h-11 min-w-0 flex-auto rounded-xl border border-stone-300 px-3" />
          <button className="min-h-11 rounded-xl bg-stone-900 px-4 text-white" onClick={async () => {
            try { await navigator.clipboard.writeText(href); setCopied(true); }
            catch { document.querySelector<HTMLInputElement>('input[aria-label="Referral link"]')?.select(); }
          }}>{copied ? 'Copied' : 'Copy link'}</button>
        </div>
      </div>}
    </section>
  );
}
