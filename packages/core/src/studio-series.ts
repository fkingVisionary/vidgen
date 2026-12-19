import type { StudioKit } from './billing-orders.ts';
import type { StudioDirection } from './studio-memory.ts';

/** Plain dates use the studio's reporting time zone. Amounts are USD cents. */
export type SeriesProfile = {
  name: string;
  niche: string;
  series: string;
  continuity: string;
  kit: StudioKit;
  direction?: StudioDirection;
  cadence: 'weekly' | 'twice-weekly' | 'monthly';
  firstDate: string;
  monthlyCents: number;
  /** Planning only. No Shorts are purchased as part of an episode. */
  shortsPerEpisode: number;
};

/** The date schedules preparation of a quote, never a debit. */
export type SeriesItem = { date: string; topic: string };
export type SeriesSlot = SeriesItem & {
  id: string;
  sequence: number;
  state: 'PLANNED' | 'QUOTED' | 'HELD' | 'SKIPPED';
  estimateCents: number;
  orderId: string | null;
  note: string | null;
  dueDate: string;
};
export type StudioSeries = SeriesProfile & {
  id: string;
  version: number;
  paused: boolean;
  slots: SeriesSlot[];
};
export type SeriesView = {
  channels: StudioSeries[];
  today: string;
  timeZone: string;
  priceCents: number | null;
  deliveryDays: number;
  episodeMinutes: number;
  intakeClosed: boolean;
  availableSlots: number;
  clearAt: string | null;
};

/** Stable across browser locales. Keep digits, script-specific letters and marks.
 * An empty key means the title has no searchable words. */
export function seriesKey(topic: string): string {
  const key = topic.normalize('NFKC').toLowerCase()
    .replace(/[‘’'\u02bc\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(key) ? key : '';
}

const day = 86_400_000;

// UTC here represents a plain calendar day. The API supplies "today" in studio
// time. Device time zones and clock changes cannot move a slot to a different day.
function dayValue(date: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const value = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(value) && asDate(value) === date ? value : NaN;
}

function asDate(value: number) {
  if (!Number.isFinite(value)) return '';
  const date = new Date(value);
  return date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : '';
}

/** Indicative due day if accepted immediately. The accepted order sets the final deadline. */
export function seriesDueDate(date: string, deliveryDays: number): string {
  if (!Number.isSafeInteger(deliveryDays) || deliveryDays < 0) return '';
  return asDate(dayValue(date) + day * deliveryDays);
}

/** Four weeks from the first eligible day or a single monthly occurrence.
 * A 31st anchor becomes February's last day and returns to the 31st in March. */
export function seriesDates(profile: SeriesProfile, from: string): string[] {
  const anchor = dayValue(profile.firstDate);
  const start = Math.max(anchor, dayValue(from));
  if (!Number.isFinite(start)) return [];
  if (profile.cadence === 'monthly') {
    const date = new Date(start);
    const anchorDay = new Date(anchor).getUTCDate();
    const occurrence = (offset: number) => {
      const end = new Date(start);
      end.setUTCMonth(date.getUTCMonth() + offset + 1, 0);
      return end.setUTCDate(Math.min(anchorDay, end.getUTCDate()));
    };
    const current = occurrence(0);
    const next = asDate(current >= start ? current : occurrence(1));
    return next ? [next] : [];
  }
  const dates: string[] = [];
  for (let i = 0; i < 28; i++) {
    const offset = ((start - anchor) / day + i) % 7;
    if (offset !== 0 && !(offset === 3 && profile.cadence === 'twice-weekly')) continue;
    const date = asDate(start + i * day);
    if (date) dates.push(date);
  }
  return dates;
}

export type SeriesMonth = {
  month: string;
  existingCents: number;
  plannedCents: number;
  remainingCents: number;
  overBudget: boolean;
};

/** Project only the months of this proposal. Include unresolved holds at the
 * full estimate. Pass current slots with cancelled orders removed. */
export function seriesForecast(
  items: SeriesItem[], profile: SeriesProfile, priceCents: number, slots: SeriesSlot[] = [],
): SeriesMonth[] {
  const months = new Map<string, SeriesMonth>();
  for (const item of items) {
    if (!Number.isFinite(dayValue(item.date))) continue;
    const month = item.date.slice(0, 7);
    const row = months.get(month) ?? { month, existingCents: 0, plannedCents: 0, remainingCents: 0, overBudget: false };
    row.plannedCents += priceCents;
    months.set(month, row);
  }
  for (const slot of slots) {
    const row = months.get(slot.date.slice(0, 7));
    if (row && slot.state !== 'SKIPPED') row.existingCents += slot.estimateCents;
  }
  for (const row of months.values()) {
    row.remainingCents = profile.monthlyCents - row.existingCents - row.plannedCents;
    row.overBudget = row.remainingCents < 0;
  }
  return [...months.values()].sort((a, b) => a.month < b.month ? -1 : a.month > b.month ? 1 : 0);
}

// Questions and angles are prompts for research. They imply no evidence of
// popularity and draw only on the profile selected for this channel.
const angles = {
  chronological: [
    'The earliest records of @', 'How @ changed across generations',
    'A turning point in the history of @', 'How people first learned about @',
    'How @ spread from place to place', 'What came before @?',
    'A timeline of breakthroughs in @', 'How early accounts of @ compare with evidence today',
  ],
  mystery: [
    'What is still unexplained about @?', 'The most persistent misconception about @',
    'Which clues would change our understanding of @?', 'An open question about @ and how to test it',
    'Do eyewitness accounts of @ agree?', 'What happens when @ disappears?',
    'Following a surprising piece of evidence about @', 'Where do experts disagree about @?',
  ],
  explainer: [
    'A beginner’s guide to @', 'How researchers study @ in the field',
    'What would it take to recreate @?', 'The numbers behind @',
    'An illustrated guide to the language of @', 'How to recognise @ in everyday life',
    'The science behind @', 'Explaining @ through one real example',
  ],
  auto: [
    'A day in the life of someone studying @', 'Who makes decisions about @?',
    'A map of the places that shaped @', 'How @ appears in popular culture',
    'What can a single photograph reveal about @?', 'How two communities see @ differently',
    'The people behind @', 'What the next decade could mean for @',
  ],
};

/** Rotate the starting angle by series. Prefer the chosen structure while
 * varying topics across the batch. Never repeat a known idea to fill a quota. */
export function seriesIdeas(profile: SeriesProfile, used: string[], count: number): string[] {
  if (!Number.isInteger(count) || count < 1) return [];
  const subjects = profile.niche.split(/[,;\n]/u).map(value => value.replace(/\s+/gu, ' ').trim()).filter(seriesKey);
  if (!subjects.length) return [];
  const seen = new Set(used.map(seriesKey));
  const preferred = angles[profile.direction?.structure ?? 'auto'];
  const groups = [preferred, ...Object.values(angles).filter(group => group !== preferred)];
  const seed = [...seriesKey(profile.series)].reduce((sum, ch) => sum + ch.codePointAt(0)!, 0);
  const ideas: string[] = [];
  const size = preferred.length * groups.length;
  for (let n = 0; n < size * subjects.length; n++) {
    const group = groups[n % groups.length]!;
    const angle = group[(Math.floor(n / groups.length) + seed) % group.length]!;
    // Move each angle to the next subject after one rotation, even when
    // the number of subjects is an exact divisor of the number of angles.
    const subject = subjects[(n % size + Math.floor(n / size)) % subjects.length]!;
    const topic = angle.replace('@', () => subject);
    const key = seriesKey(topic);
    if (topic.length > 500 || seen.has(key)) continue;
    seen.add(key);
    ideas.push(topic);
    if (ideas.length >= Math.min(count, 12)) break;
  }
  return ideas;
}
