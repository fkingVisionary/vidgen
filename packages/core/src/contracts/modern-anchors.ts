import type { ChannelStyleAnchors } from './channel.ts';

/**
 * The channel page's modern samples (MODERN-1, SW-043): the people and places
 * of today drawn in the channel's style, the one person and one place the owner
 * picked, and the draw that is running or ran last.
 */

export type ModernAnchorRole = 'character' | 'set';

/** A sample kept for the owner: a library image of the channel. */
export interface ModernCandidateView {
  assetId: string;
  /** The picture (the media route). */
  url: string;
  anchor: ModernAnchorRole;
  label: string;
  /** APPROVED: passed its check; DRAFT: no vision check could be made (the owner's eyes are the check). */
  status: 'APPROVED' | 'DRAFT';
  /** The draw it came from. */
  batch: string;
  drawnAt: string;
  /** A MOCK provider's placeholder. */
  mock: boolean;
  /** It is the channel's modern person or place now. */
  chosen: boolean;
}

/** A sample a draw did not keep: failed every check, not drawn under the cap, or a provider error. */
export interface ModernCandidateMiss {
  anchor: ModernAnchorRole;
  label: string;
  status: 'REJECTED' | 'OVER_BUDGET' | 'FAILED';
  reasons: string[];
}

export interface ModernDrawResult {
  batch: string;
  kept: ModernCandidateView[];
  missed: ModernCandidateMiss[];
  /** What the cap counted (estimates, the recorded cost where higher), USD. */
  spentUsd: number;
}

export interface ModernAnchorsView {
  channel: { id: string; slug: string; name: string };
  guideVersion: number;
  /** The channel's anchors are set (a draw needs its character anchor). */
  hasAnchors: boolean;
  /** The years a story counts as modern within (the era setting's recentYears, else 50). */
  recentYears: number;
  chosen: ChannelStyleAnchors;
  /** Newest first. */
  candidates: ModernCandidateView[];
}

/** A draw that is running. */
export interface ModernDrawRunning {
  startedAt: string;
  startedBy: string;
  done: number;
  total: number;
}

/** The channel's last draw since the server started. */
export interface ModernDrawLast {
  finishedAt: string;
  /** Null: the draw ran to its end. */
  error: string | null;
  result: ModernDrawResult | null;
}

/** GET /api/channels/:ref/modern-anchors. */
export interface ModernAnchorsPage extends ModernAnchorsView {
  drawing: ModernDrawRunning | null;
  last: ModernDrawLast | null;
}

/** PUT /api/channels/:ref/modern-anchors: the pick made, as a new guide version. */
export interface ModernAnchorsPickedView {
  page: ModernAnchorsPage;
  guideVersion: number;
  /** The stories and episodes in progress moved to the new version. */
  projects: number;
  episodes: number;
}
