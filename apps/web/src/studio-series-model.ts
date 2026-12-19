import {
  seriesDates, seriesDueDate, seriesIdeas, seriesKey,
  type BillingOrder, type SeriesItem, type SeriesProfile, type SeriesSlot, type StudioSeries,
} from '@docengine/core';
import { cleanDirection, directionIssue } from './studio-memory-model.ts';
import { decimalCents } from './studio-orders.ts';
import { cleanKit, defaultKit, kitError } from './studio-wizard-data.ts';

export const frequencies = { weekly: 'Weekly', 'twice-weekly': 'Twice a week', monthly: 'Monthly' };
export type OrderIndex = ReadonlyMap<string, BillingOrder>;

export function seriesProfile(today: string): SeriesProfile {
  return { name: '', niche: '', series: '', continuity: '', cadence: 'weekly', firstDate: today,
    monthlyCents: 0, shortsPerEpisode: 0, kit: defaultKit };
}

/** Whitelist settings before sending an edit. Slots, version, rights and pause status
 * are separate decisions, never editable parts of a channel's creative profile. */
export function channelInput(source: SeriesProfile, budget: string): SeriesProfile {
  const { name, niche, series, continuity, cadence, firstDate, shortsPerEpisode } = source;
  const direction = source.direction && cleanDirection(source.direction);
  return {
    name: name.trim(), niche: niche.trim(), series: series.trim(), continuity: continuity.trim(),
    kit: { ...cleanKit(source.kit), name: name.trim() }, ...(direction && { direction }),
    cadence, firstDate, monthlyCents: decimalCents(budget) ?? 0, shortsPerEpisode,
  };
}

export function settingsError(profile: SeriesProfile, today: string) {
  if (!seriesKey(profile.name) || !profile.niche) return 'Enter a channel name with letters or numbers and a subject.';
  if (profile.monthlyCents < 1 || profile.monthlyCents > 99_999_999) return 'Enter a monthly limit between US$0.01 and US$999,999.99, with up to two decimal places.';
  if (!seriesDueDate(profile.firstDate, 1) || profile.firstDate < '2000-01-01' || profile.firstDate > seriesDueDate(today, 365)) return 'Choose a valid start date up to a year ahead.';
  return kitError(profile.kit) || (profile.direction && directionIssue(profile.direction)) || '';
}

export function activeSlots(channel: StudioSeries, projects: OrderIndex) {
  return channel.slots.filter(s => s.state !== 'SKIPPED' && !(s.orderId && projects.get(s.orderId)?.status === 'CANCELLED'));
}

export function followingDate(today: string, profile: SeriesProfile, active: Pick<SeriesSlot, 'date'>[]) {
  const next = active.reduce((date, slot) => slot.date >= date ? seriesDueDate(slot.date, 1) : date, today);
  return [today, profile.firstDate, next].sort().at(-1)!;
}

export function proposal(profile: SeriesProfile, start: string, last: string, active: SeriesSlot[]) {
  const dates = seriesDates(profile, start).filter(date => date <= last && !active.some(s => s.date === date));
  const ideas = seriesIdeas(profile, active.map(s => s.topic), dates.length);
  return dates.map((date, i) => ({ date, topic: ideas[i] ?? '' }));
}

/** Realigning an edited batch preserves both the count and all topic text,
 * even when it spans several calendar months or passes an existing episode. */
export function alignedDates(profile: SeriesProfile, start: string, last: string, active: SeriesSlot[], count: number) {
  const taken = new Set(active.map(s => s.date));
  const dates: string[] = [];
  let from = start;
  while (from && from <= last && dates.length < count) {
    const window = seriesDates(profile, from);
    if (!window.length) break;
    dates.push(...window.filter(date => date <= last && !taken.has(date)));
    from = seriesDueDate(window[window.length - 1]!, 1);
  }
  return dates.slice(0, count);
}

export function proposalError(items: SeriesItem[], active: SeriesSlot[], today: string) {
  if (!items.length || items.length > 12) return 'Schedule between 1 and 12 episodes at a time.';
  const dates = new Set(active.map(s => s.date));
  const topics = new Set(active.map(s => seriesKey(s.topic)));
  const last = seriesDueDate(today, 365);
  for (const { date, topic } of items) {
    if (!seriesDueDate(date, 1) || date < today || date > last) return 'Pick a quote date between today and one year from today.';
    if (dates.has(date)) return 'Choose a different date for each episode, including existing episodes.';
    dates.add(date);
    const key = seriesKey(topic);
    if (!key || topic.trim().length < 5 || topic.trim().length > 500) return 'Give each episode a topic of 5 to 500 characters.';
    if (topics.has(key)) return 'A topic repeats an episode on this channel. Change it or remove the repeat.';
    topics.add(key);
  }
  return '';
}

// These are studio-local dates, not instants in the browser's time zone.
export function calendarLabel(day: string, monthOnly = false) {
  const date = new Date(day + (monthOnly ? '-01' : '') + 'T00:00:00Z');
  return isNaN(+date) ? 'Choose date' : date.toLocaleDateString('en-AU', {
    timeZone: 'UTC', year: 'numeric', month: monthOnly ? 'long' : 'short', day: monthOnly ? undefined : 'numeric',
  });
}
