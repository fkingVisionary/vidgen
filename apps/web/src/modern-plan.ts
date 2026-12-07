import type { ModernAnchorRole, ModernAnchorsPage, ModernCandidateView, ModernDrawLast } from '@docengine/core';

/**
 * The words and choices of the channel page's "Modern look" block (MODERN-1, SW-043), kept apart from the component
 * so they are tested on their own.
 */

export interface ModernPick {
  character: string | null;
  set: string | null;
}

/** The year from which a story counts as modern ("Stories from 1976 on"). */
export const modernFrom = (recentYears: number, now: number = new Date().getFullYear()): number => now - recentYears;

/** The samples of one kind, newest first, the one in use first of all. */
export function samplesOf(page: ModernAnchorsPage, role: ModernAnchorRole): ModernCandidateView[] {
  const all = page.candidates.filter((c) => c.anchor === role);
  return [...all.filter((c) => c.chosen), ...all.filter((c) => !c.chosen)];
}

/** What is selected on the page: the owner's taps, else what is in use. */
export function selected(page: ModernAnchorsPage, taps: ModernPick): ModernPick {
  return { character: taps.character ?? page.chosen.character, set: taps.set ?? page.chosen.set };
}

/** Whether "Use this person and place" can be tapped: one of each selected, and not already the pair in use. */
export function canUse(page: ModernAnchorsPage, taps: ModernPick): boolean {
  const s = selected(page, taps);
  if (!s.character || !s.set) return false;
  return s.character !== page.chosen.character || s.set !== page.chosen.set;
}

/** The block's first line: what the owner is asked, or what is in use. */
export function headline(page: ModernAnchorsPage, now?: number): string {
  const from = modernFrom(page.recentYears, now);
  if (!page.hasAnchors) return `${page.channel.name} has no look yet: its samples come after it.`;
  if (page.chosen.character && page.chosen.set) return `Stories from ${from} on are drawn with the person and place below. Older stories keep the old look.`;
  if (!page.candidates.length) return `Stories from ${from} on need a person and a place of today in ${page.channel.name}'s style. Tap "Draw samples" (a few cents, about 2 minutes).`;
  return 'Tap one person and one place you like, then "Use this person and place".';
}

/** The line under the button while a draw runs. */
export function drawingLine(page: ModernAnchorsPage): string | null {
  const d = page.drawing;
  if (!d) return null;
  return d.total ? `Drawing samples: ${d.done} of ${d.total} done…` : 'Drawing samples…';
}

/** What the last draw did, in a line ("Kept 5 new samples. 1 didn't pass the check and was left out."). */
export function lastLine(last: ModernDrawLast | null): string | null {
  if (!last) return null;
  if (last.error) return `The last draw stopped: ${last.error}`;
  const r = last.result;
  if (!r) return null;
  const kept = r.kept.length;
  const left = r.missed.length;
  const parts = [kept ? `Kept ${kept} new sample${kept === 1 ? '' : 's'}.` : 'No new sample passed the check.'];
  if (left) parts.push(`${left} ${left === 1 ? "wasn't" : "weren't"} good enough and ${left === 1 ? 'was' : 'were'} left out.`);
  return parts.join(' ');
}

/** The line after the pick: where it took effect. */
export function pickedLine(projects: number, episodes: number): string {
  const stories = projects === 1 ? '1 story in progress' : `${projects} stories in progress`;
  const eps = episodes ? ` and ${episodes === 1 ? '1 episode' : `${episodes} episodes`}` : '';
  return projects || episodes ? `Saved. ${stories}${eps} now use${projects + episodes === 1 ? 's' : ''} them: make the video again to see them.` : 'Saved. New stories of today use them.';
}
