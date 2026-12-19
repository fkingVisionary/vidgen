import type { StudioOperationsView } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router';
import { request } from './api.ts';
import { PRODUCT_NAME } from './product.ts';
import { useStudioSession } from './studio-account.tsx';
import { notificationsFor, opsScope } from './studio-operations.ts';

function useScope() {
  const { mode, workspace, user } = useStudioSession();
  return {
    allowed: mode === 'legacy' || user?.role === 'OWNER' || user?.role === 'PRODUCER',
    key: opsScope(workspace.id, user?.id ?? null),
  };
}

/** The page and the listener share a cache entry, and only one of them polls at a time. */
export function useStudioOperations(listen?: boolean) {
  const { allowed, key } = useScope();
  const { pathname } = useLocation();
  const dashboard = listen === undefined;
  const optedIn = usePreference(key) === 'on';
  return useQuery({
    queryKey: ['studio-operations', key],
    queryFn: () => request<StudioOperationsView>('GET', '/api/studio/operations'),
    enabled: allowed && (dashboard || listen),
    staleTime: 15_000,
    refetchInterval: dashboard ? 30_000 : pathname === '/operations' ? false : 60_000,
    refetchIntervalInBackground: optedIn,
  });
}

const change = 'studio-alerts-changed';

function watch(callback: () => void) {
  window.addEventListener(change, callback);
  window.addEventListener('focus', callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(change, callback);
    window.removeEventListener('focus', callback);
    window.removeEventListener('storage', callback);
  };
}

function preference(key: string) {
  if (typeof Notification === 'undefined' || !window.isSecureContext) return 'unavailable';
  if (Notification.permission === 'denied') return 'blocked';
  try {
    const value = localStorage.getItem(key);
    if (value === 'error') return 'error';
    return value && Notification.permission === 'granted' ? 'on' : 'off';
  } catch {
    return 'unavailable';
  }
}

function usePreference(key: string) {
  return useSyncExternalStore(watch, () => preference(key), () => 'unavailable' as const);
}

function save(key: string, value: string | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  window.dispatchEvent(new Event(change));
}

/** Register only after the user opts in. The worker never caches authenticated requests. */
async function show(body: string) {
  const options = { body, tag: 'studio-operations', icon: '/icon-192.png' };
  if ('serviceWorker' in navigator && typeof ServiceWorkerRegistration !== 'undefined' && 'showNotification' in ServiceWorkerRegistration.prototype) {
    const registration = await navigator.serviceWorker.register('/studio-alerts-sw.js', { scope: '/operations' });
    if (!registration.active && registration.installing) {
      const worker = registration.installing;
      await new Promise<void>((resolve, reject) => {
        const onState = () => {
          if (worker.state !== 'activated' && worker.state !== 'redundant') return;
          worker.removeEventListener('statechange', onState);
          if (worker.state === 'activated') resolve();
          else reject(new Error('Could not start notifications'));
        };
        worker.addEventListener('statechange', onState);
        onState();
      });
    }
    await registration.showNotification(PRODUCT_NAME, options);
    return;
  }
  const alert = new Notification(PRODUCT_NAME, options);
  alert.onclick = () => {
    alert.close();
    window.focus();
    window.location.assign('/operations');
  };
}

/** Mounted in the shell. Polling needs an open tab. Notifications are explicitly enabled per account on this device. */
export function OpsNotifications() {
  const { key, allowed } = useScope();
  const enabled = usePreference(key) === 'on' && allowed;
  const { data, isError } = useStudioOperations(enabled);
  useEffect(() => {
    if (!enabled || !data || isError) return;
    let stopped = false;
    const deliver = async () => {
      if (stopped || preference(key) !== 'on') return;
      const next = notificationsFor(data, localStorage.getItem(key));
      if (!next) return;
      // Record before awaiting the system alert. Other tabs and React's development remount see the same incident IDs.
      localStorage.setItem(key, next.snapshot);
      if (next.body) await show(next.body);
    };
    const sending = navigator.locks ? navigator.locks.request(key, deliver) : deliver();
    void sending.catch(() => {
      if (preference(key) === 'on') save(key, 'error');
    });
    return () => { stopped = true; };
  }, [data, enabled, isError, key]);
  return null;
}

export function DeviceAlerts({ data }: { data: StudioOperationsView }) {
  const { key } = useScope();
  const setting = usePreference(key);
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const enabled = setting === 'on';
  async function toggle() {
    setBusy(true);
    setHint('');
    try {
      if (enabled) save(key, null);
      else if (await Notification.requestPermission() === 'granted') save(key, notificationsFor(data, null)!.snapshot);
      else setHint('Permission was not granted. You can still review alerts here.');
    } catch {
      setHint('Could not save notifications. Check this browser’s site permissions.');
    } finally {
      window.dispatchEvent(new Event(change));
      setBusy(false);
    }
  }
  const unavailable = setting === 'blocked' || setting === 'unavailable';
  const explanation =
    setting === 'blocked' ? 'Allow notifications in your browser settings to turn these on.' :
    setting === 'unavailable' ? 'This browser cannot show device alerts here. You can still review updates below.' :
    setting === 'error' ? 'This device could not show a notification. Check your browser settings and try again.' :
    'Get a notification for new issues, approvals and missed uploads while this browser keeps the app running.';
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-sm font-medium">Device alerts</p>
        <p className="mt-0.5 text-xs leading-relaxed text-stone-600" role="status">{hint || explanation}</p>
      </div>
      {!unavailable && (
        <button type="button" role="switch" aria-checked={enabled} aria-label="Device alerts" disabled={busy} onClick={toggle} className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-stone-700">
          {enabled ? 'On' : 'Off'}
          <span className={`flex h-6 w-11 items-center rounded-full px-1 ${enabled ? 'justify-end bg-emerald-700' : 'bg-stone-400'}`}>
            <span className="h-4 w-4 rounded-full bg-white shadow-sm" />
          </span>
        </button>
      )}
    </div>
  );
}
