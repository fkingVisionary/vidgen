export const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

export const formatDuration = (fromIso: string | null, toIso: string | null) => {
  if (!fromIso || !toIso) return '—';
  const ms = new Date(toIso).getTime() - new Date(fromIso).getTime();
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
};

/** A project's runtime, or the length it aims at: where its episode has less room, the shorter one. */
export const formatRuntime = (p: {
  runtimeSec: number | null;
  targetMinutesMin: number;
  targetMinutesMax: number;
  aimMaxMinutes?: number | null;
}) =>
  p.runtimeSec !== null
    ? `${Math.floor(p.runtimeSec / 60)}:${String(p.runtimeSec % 60).padStart(2, '0')}`
    : `target ${p.targetMinutesMin}–${p.aimMaxMinutes ?? p.targetMinutesMax} min`;

export const formatUsd = (v: number) => `$${v.toFixed(v < 1 ? 4 : 2)}`;

/** "1:50": a length to the second. */
export const formatLength = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * The owner's own currency (SW-028, E14). Every cost is kept, capped and shown in US dollars; with a rate set
 * (DISPLAY_FX_RATE on the server, read once from GET /api/display) each US-dollar amount also shows "about A$45"
 * beside it, labelled approximate by the word "about". Without a rate nothing extra is shown. One helper makes the
 * words (localMoney); every page that shows a dollar amount uses it through aboutLocal or withLocal.
 */
export interface DisplayCurrency {
  /** ISO 4217 ("AUD"). */
  currency: string;
  /** How many of it one US dollar buys; null: nothing extra is shown. */
  rate: number | null;
}

const NO_LOCAL: DisplayCurrency = { currency: 'AUD', rate: null };
let display: DisplayCurrency = NO_LOCAL;

/** Set once, from GET /api/display, before any page shows an amount (api.ts). Anything malformed shows nothing extra. */
export function setDisplayCurrency(d: { currency?: unknown; rate?: unknown } | null | undefined): void {
  const currency = typeof d?.currency === 'string' && /^[A-Z]{3}$/.test(d.currency) ? d.currency : null;
  const rate = typeof d?.rate === 'number' && Number.isFinite(d.rate) && d.rate > 0 ? d.rate : null;
  display = currency && rate ? { currency, rate } : NO_LOCAL;
}

export const displayCurrency = (): DisplayCurrency => display;

/** How each currency is written; any other is written with its code ("SGD 45"). */
const SYMBOLS: Readonly<Record<string, string>> = { AUD: 'A$', NZD: 'NZ$', CAD: 'C$', USD: 'US$', EUR: '€', GBP: '£', HKD: 'HK$', SGD: 'S$' };
const symbol = (currency: string) => SYMBOLS[currency] ?? `${currency} `;

/**
 * A US-dollar amount in the owner's currency, rounded so it never reads as exact: to the cent under 10
 * ("A$4.35"), to the whole unit from 10 ("A$45", "A$1,204"), "less than A$0.01" for a fraction of a cent. Null when
 * no rate is set, or there is no amount.
 */
export function localMoney(usd: number | null | undefined, d: DisplayCurrency = display): string | null {
  if (d.rate === null || usd === null || usd === undefined || !Number.isFinite(usd)) return null;
  const sym = symbol(d.currency);
  const v = Math.abs(usd * d.rate);
  const sign = usd < 0 ? '-' : '';
  if (v === 0) return `${sym}0`;
  if (v < 0.01) return `less than ${sign}${sym}0.01`;
  if (v < 10) return `${sign}${sym}${v.toFixed(2)}`;
  return `${sign}${sym}${Math.round(v).toLocaleString('en-US')}`;
}

/** "about A$45", or null when no rate is set. */
export function aboutLocal(usd: number | null | undefined, d: DisplayCurrency = display): string | null {
  const money = localMoney(usd, d);
  return money === null ? null : money.startsWith('less than') ? money : `about ${money}`;
}

/** A US-dollar amount as the page writes it, with the owner's currency beside it when a rate is set: "$31.00 (about A$45)". */
export function withLocal(usdText: string, usd: number | null | undefined, d: DisplayCurrency = display): string {
  const about = aboutLocal(usd, d);
  return about === null ? usdText : `${usdText} (${about})`;
}

/** "about A$45 of A$95": spend against a cap in the owner's currency, or null when no rate is set. */
export function aboutLocalOf(spentUsd: number, capUsd: number | null, d: DisplayCurrency = display): string | null {
  const spent = aboutLocal(spentUsd, d);
  if (spent === null) return null;
  const cap = localMoney(capUsd, d);
  return cap === null ? spent : `${spent} of ${cap}`;
}

/** What the approximate amounts are, for a tooltip: "Approximate, at A$1.45 to the US dollar". Null when no rate is set. */
export function localRateWords(d: DisplayCurrency = display): string | null {
  return d.rate === null ? null : `Approximate, at ${symbol(d.currency)}${Number(d.rate.toFixed(4))} to the US dollar`;
}
