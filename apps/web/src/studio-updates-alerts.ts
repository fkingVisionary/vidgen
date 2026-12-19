import type { StudioUpdatesView } from '@docengine/core';
import { useEffect, useSyncExternalStore } from 'react';

const event = 'studio-project-alerts';
const title = 'Video studio';
const options = { body: 'Your projects have new activity. Open the studio to review it.', tag: 'studio-project-updates' };

export function alertKey(workspace: string, member: string) {
  return JSON.stringify(['studio-project-updates', workspace, member]);
}

// Keep only server time and opaque milestone identifiers on the device. Start quietly on
// opt-in or damaged storage. A delayed response from a second tab may not roll this back.
export function alertSnapshot(view: StudioUpdatesView, previous: string | null) {
  let prior: { at: string; ids: string[] } | undefined;
  try {
    const saved = previous && JSON.parse(previous);
    if (saved && Number.isFinite(Date.parse(saved.at)) && Array.isArray(saved.ids)) prior = saved;
  } catch { /* Start with an empty history. */ }
  if (prior && Date.parse(prior.at) >= Date.parse(view.asOf)) return null;
  const known = new Set(prior?.ids);
  const notify = !!prior && view.items.some(item => item.unread && !known.has(item.id) && item.at >= prior!.at);
  const ids = [...new Set([...view.items.map(item => item.id), ...known])].slice(0, 80);
  return { notify, saved: JSON.stringify({ at: view.asOf, ids }) };
}

function watch(refresh: () => void) {
  for (const key of [event, 'focus', 'storage']) window.addEventListener(key, refresh);
  return () => {
    for (const key of [event, 'focus', 'storage']) window.removeEventListener(key, refresh);
  };
}

function state(key: string) {
  if (typeof Notification === 'undefined' || !window.isSecureContext) return 'unavailable';
  if (Notification.permission === 'denied') return 'blocked';
  try {
    const saved = localStorage.getItem(key);
    if (saved === 'error') return 'error';
    return saved && Notification.permission === 'granted' ? 'on' : 'off';
  } catch { return 'unavailable'; }
}

export function useProjectAlertSetting(key: string) {
  return useSyncExternalStore(watch, () => state(key), () => 'unavailable' as const);
}

export async function setProjectAlerts(key: string, feed: StudioUpdatesView, enable: boolean) {
  try {
    if (!enable) localStorage.removeItem(key);
    else {
      if (await Notification.requestPermission() !== 'granted') return false;
      localStorage.setItem(key, alertSnapshot(feed, null)!.saved);
    }
    return true;
  } finally { window.dispatchEvent(new Event(event)); }
}

async function show(allowed: () => boolean) {
  if ('serviceWorker' in navigator && typeof ServiceWorkerRegistration !== 'undefined' && 'showNotification' in ServiceWorkerRegistration.prototype) {
    const registration = await navigator.serviceWorker.register('/studio-alerts-sw.js', { scope: '/orders' });
    if (!registration.active && registration.installing) {
      const worker = registration.installing;
      await new Promise<void>((resolve, reject) => {
        const changed = () => {
          if (worker.state !== 'activated' && worker.state !== 'redundant') return;
          worker.removeEventListener('statechange', changed);
          if (worker.state === 'activated') resolve();
          else reject(new Error('Could not activate alerts.'));
        };
        worker.addEventListener('statechange', changed);
        changed();
      });
    }
    if (allowed()) await registration.showNotification(title, options);
  } else if (allowed()) {
    const notice = new Notification(title, options);
    notice.onclick = () => {
      notice.close();
      window.focus();
      window.location.assign('/orders');
    };
  }
}

/** Browser-only alerts while the studio is running. No push subscription or external messages. */
export function useProjectAlerts(key: string, feed: StudioUpdatesView | undefined) {
  useEffect(() => {
    if (!feed) return;
    let closed = false;
    const allowed = () => !closed && state(key) === 'on';
    const deliver = async () => {
      if (!allowed()) return;
      const next = alertSnapshot(feed, localStorage.getItem(key));
      if (!next) return;
      localStorage.setItem(key, next.saved);
      if (next.notify) await show(allowed);
    };
    const result = navigator.locks ? navigator.locks.request(key, deliver) : deliver();
    void result.catch(() => {
      if (!allowed()) return;
      try { localStorage.setItem(key, 'error'); }
      catch { /* The browser may have revoked local storage. */ }
      window.dispatchEvent(new Event(event));
    });
    return () => { closed = true; };
  }, [key, feed]);
}
