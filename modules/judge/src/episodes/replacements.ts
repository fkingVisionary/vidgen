import { EPISODE_LOOPS, type EpisodeResumeAction } from '@docengine/core';
import type { CandidateSnap, EpisodeSnapshot, ResumeSnap } from './director-ctx.ts';
import { eraCentury, regionBucket } from './running-order.ts';

/**
 * Which candidate fills an open slot (docs/design/ANTHOLOGY_EPISODES.md §3.7), pure. The first stories of an episode
 * are its first `storiesTarget` pitched candidates by their stored rank (the owner may have put stories first at
 * Gate 1: never re-sorted by score). A replacement spreads the episode: the next pitched candidate by rank whose
 * subject, era (eraCentury) and region do not all repeat a story the episode holds; failing that the next pitched
 * candidate by rank; failing that a story in reserve whose commission was ACCEPTED (a released standby, or a story
 * dropped for length; re-activated, a REACTIVATE commitment) within REACTIVATE_DAYS. Then a repitch (TOP_UP), then
 * the owner.
 */

/** A reserve whose ACCEPTED commission is older than this is not re-activated here (its re-run of COMMISSION is not built: KI-201). */
export const REACTIVATE_DAYS = 30;

/** A candidate's place in the episode's spread: subject, era bucket, region bucket. */
export function spreadOf(c: Pick<CandidateSnap, 'subject' | 'era' | 'region'>, presentYear?: number): { subject: string; era: string | null; region: string | null } {
  return { subject: c.subject.trim().toLowerCase(), era: eraCentury(c.era, presentYear), region: regionBucket(c.region) };
}

/** Whether `c` repeats all three of a held story's subject, era bucket and region. */
export function repeatsSpread(c: Pick<CandidateSnap, 'subject' | 'era' | 'region'>, held: readonly Pick<CandidateSnap, 'subject' | 'era' | 'region'>[], presentYear?: number): boolean {
  const a = spreadOf(c, presentYear);
  return held.some((h) => {
    const b = spreadOf(h, presentYear);
    return a.subject === b.subject && a.era === b.era && a.region === b.region;
  });
}

/** The pick: a pitched candidate to commission, a reserve to re-activate, or nothing left (a repitch, then the owner). */
export type ReplacementPick = { kind: 'COMMISSION'; candidate: CandidateSnap; spread: boolean } | { kind: 'REACTIVATE'; candidate: CandidateSnap } | null;

/** The candidates the episode holds (accepted or still in research): what a replacement is spread against. */
export const heldStories = (candidates: readonly CandidateSnap[]) => candidates.filter((c) => c.projectId !== null && (c.status === 'ACCEPTED' || c.status === 'RESEARCHING' || c.status === 'STANDBY'));

/** The next of the first stories: the lowest-ranked pitched candidate (rank, then key). */
export function nextByRank(candidates: readonly CandidateSnap[]): CandidateSnap | null {
  return candidates.filter((c) => c.status === 'PITCHED' && c.projectId === null).sort(byRank)[0] ?? null;
}

/**
 * The replacement for an open slot (§3.7). `acceptedAt` gives each reserve's newest ACCEPTED commission time (absent:
 * never accepted, so it is not re-activated); a reserve older than REACTIVATE_DAYS at `now` is passed over.
 */
export function pickReplacement(candidates: readonly CandidateSnap[], acceptedAt: ReadonlyMap<string, Date>, now: Date, presentYear?: number): ReplacementPick {
  const pitched = candidates.filter((c) => c.status === 'PITCHED' && c.projectId === null).sort(byRank);
  const held = heldStories(candidates);
  const spread = pitched.find((c) => !repeatsSpread(c, held, presentYear));
  if (spread) return { kind: 'COMMISSION', candidate: spread, spread: true };
  if (pitched[0]) return { kind: 'COMMISSION', candidate: pitched[0], spread: false };
  const fresh = now.getTime() - REACTIVATE_DAYS * 86_400_000;
  const reserve = candidates.filter((c) => c.status === 'RESERVE' && c.projectId !== null && (acceptedAt.get(c.id)?.getTime() ?? -Infinity) >= fresh).sort(byRank)[0];
  return reserve ? { kind: 'REACTIVATE', candidate: reserve } : null;
}

/** Each reserve's newest ACCEPTED commission, by candidate id (from the snapshot's decisive judgements). */
export function acceptedCommissions(snap: Pick<EpisodeSnapshot, 'members'>): Map<string, Date> {
  const out = new Map<string, Date>();
  for (const m of snap.members) {
    if (!m.candidateId) continue;
    const accepted = m.commissions.filter((c) => c.record.outcome === 'ACCEPTED').at(-1);
    if (accepted) out.set(m.candidateId, accepted.createdAt);
  }
  return out;
}

/**
 * The episode's bounds as the owner has widened them: EPISODE_LOOPS' replacements and repitches, plus, for each time
 * the owner chose REPITCH when they cleared a hold, one more repitch and a fresh round of replacements for the stories
 * it brings.
 */
export function loopAllowance(resumes: readonly Pick<ResumeSnap, 'action'>[]): { replacements: number; repitches: number } {
  const repitched = resumes.filter((r) => r.action === ('REPITCH' satisfies EpisodeResumeAction)).length;
  return { replacements: EPISODE_LOOPS.replacements * (1 + repitched), repitches: EPISODE_LOOPS.repitches + repitched };
}

function byRank(a: CandidateSnap, b: CandidateSnap): number {
  return a.rank - b.rank || (Number(a.key.slice(1)) || 0) - (Number(b.key.slice(1)) || 0);
}
