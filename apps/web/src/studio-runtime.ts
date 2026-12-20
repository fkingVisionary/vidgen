import { episodeStructures, splitBoardSeconds, type BoardEpisode } from '@docengine/core';

export type Structure = BoardEpisode['structure'];
export const countLabels = { single: 'Story', anthology: 'Story', chapters: 'Chapter', countdown: 'Entry' };
export const structureNotes: Record<Structure, string> = {
  single: 'Follow one narrative from opening to payoff.',
  anthology: 'Tell a set of independent stories under one theme.',
  chapters: 'Break a single subject into connected sections.',
  countdown: 'Rank the entries and finish with number one.',
};

export function runtimeTitle(plan?: BoardEpisode) {
  if (!plan) return '30-second sample';
  const suffix = plan.structure === 'single' ? '' : ' · ' + plan.parts.length +
    ({ anthology: ' stories', chapters: ' chapters', countdown: ' entries' }[plan.structure]);
  return plan.minutes + ' min · ' + episodeStructures[plan.structure] + suffix;
}

export function maxParts(minutes: number) {
  return Math.min(minutes * 6, 10);
}

function clip(value: string, max: number) {
  return value.length <= max ? value : value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

/** One line per story. A pipe separates its title from the private project synopsis. */
export function episodeFromBrief(brief: string, minutes: number, structure: Structure, count?: number): BoardEpisode {
  const lines = brief.split(/\n+/u).map(s => s.replace(/\s+/gu, ' ').trim()).filter(Boolean);
  const blocks = structure === 'single' ? [lines.join(' ')] : lines;
  const size = structure === 'single' ? 1 : Math.max(2, Math.min(maxParts(minutes), count ?? (blocks.length >= 2 ? blocks.length : 5)));
  const parts = splitBoardSeconds(minutes * 60, size).map((seconds, i) => {
    const block = blocks[i] || '';
    const title = block.includes('|') ? block.split('|', 1)[0]!.trim() : block.split(/(?<=[.!?])\s/u, 1)[0]!;
    const name = countLabels[structure] + (structure === 'single' ? '' : ' ' + (i + 1));
    const details = block.includes('|') ? block.slice(block.indexOf('|') + 1).trim().replaceAll('|', '·') : block.slice(title.length).trim();
    return { title: clip(title || name, 80), synopsis: clip(title.length > 80 ? block : details, 500), seconds };
  });
  return { minutes, structure, parts };
}

/** Preserve existing text and relative timing. Never silently delete a story to shorten the video. */
export function resizeEpisode(plan: BoardEpisode, minutes: number, count = plan.parts.length): BoardEpisode {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 120 || count > maxParts(minutes) ||
      (plan.structure === 'single' ? count !== 1 : count < 2)) throw new RangeError('Check the story count and length.');
  if (count !== plan.parts.length) {
    const defaults = episodeFromBrief('', minutes, plan.structure, count);
    return { ...plan, minutes, parts: defaults.parts.map((part, i) => ({ ...(plan.parts[i] ?? part), seconds: part.seconds })) };
  }
  if (minutes === plan.minutes) return plan;
  const total = minutes * 60;
  const equal = splitBoardSeconds(total, count);
  const durations = plan.parts.map(p => p.seconds);
  if (Math.max(...durations) - Math.min(...durations) <= 1) {
    return { ...plan, minutes, parts: plan.parts.map((p, i) => ({ ...p, seconds: equal[i]! })) };
  }
  // Allocate from cumulative weights to avoid losing seconds to rounding.
  let assigned = 0;
  let weight = 0;
  const parts = plan.parts.map((p, i) => {
    weight += p.seconds;
    const end = Math.min(total - 10 * (count - i - 1), Math.max(assigned + 10, Math.round(total * weight / (plan.minutes * 60))));
    const seconds = end - assigned;
    assigned = end;
    return { ...p, seconds };
  });
  return { ...plan, minutes, parts };
}

export function followBrief(previous: string, next: string, plan: BoardEpisode) {
  const old = episodeFromBrief(previous, plan.minutes, plan.structure, plan.parts.length);
  const fresh = episodeFromBrief(next, plan.minutes, plan.structure, plan.parts.length);
  return { ...plan, parts: plan.parts.map((part, i) => {
    const original = old.parts[i]!;
    return part.title === original.title && part.synopsis === original.synopsis
      ? { ...part, title: fresh.parts[i]!.title, synopsis: fresh.parts[i]!.synopsis } : part;
  }) };
}
