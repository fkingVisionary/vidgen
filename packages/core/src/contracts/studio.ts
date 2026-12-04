import { z } from 'zod';
import type { ChannelStatus } from './channel.ts';

/**
 * Studio contracts (STUDIO_PLAN §2–§3, §6): the Ideas agent's pitches, the
 * person's decision at Gate 1, and the approvals inbox (ideas waiting, and
 * finished videos waiting to be watched at Gate 2).
 */

export const IDEA_STATUSES = ['PITCHED', 'APPROVED', 'DENIED', 'STARTED', 'EXPIRED', 'REJECTED'] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];

/** What the Ideas agent scores, 0–10, and how much each counts. */
export const IDEA_SCORE_WEIGHTS = { interest: 0.35, evidence: 0.25, fit: 0.25, novelty: 0.15 } as const;
export const IdeaScores = z.object({
  /** Would the channel's audience click and stay (hook, curiosity, stakes)? */
  interest: z.number().min(0).max(10),
  /** Is the history well enough documented to tell honestly at this length? */
  evidence: z.number().min(0).max(10),
  /** Does it fit the channel's niche, style and format? */
  fit: z.number().min(0).max(10),
  /** Is it fresh against the channel's own videos and the obvious takes on it? */
  novelty: z.number().min(0).max(10),
});
export type IdeaScores = z.infer<typeof IdeaScores>;

/**
 * The commissioning band of an idea, when its channel sets a bar (strongAt, reviewAt) or a hard failure applies:
 * STRONG and REVIEW wait for the person (best first); REJECT is kept with its reason, never waiting.
 */
export const IDEA_BANDS = ['STRONG', 'REVIEW', 'REJECT'] as const;
export type IdeaBand = (typeof IDEA_BANDS)[number];

export function ideaScore(s: IdeaScores): number {
  const w = IDEA_SCORE_WEIGHTS;
  return Math.round((s.interest * w.interest + s.evidence * w.evidence + s.fit * w.fit + s.novelty * w.novelty) * 100) / 100;
}

export const IDEA_RISKS = ['SENSITIVE_TOPIC', 'THIN_SOURCES', 'REAL_PEOPLE', 'CONTESTED_HISTORY', 'OVERDONE'] as const;
export type IdeaRiskKind = (typeof IDEA_RISKS)[number];
export const IdeaRisk = z.object({ kind: z.enum(IDEA_RISKS), detail: z.string().trim().min(1).max(400) });
export type IdeaRisk = z.infer<typeof IdeaRisk>;

export const GenerateIdeasInput = z.object({ count: z.number().int().min(1).max(10).default(5) }).strict();
export type GenerateIdeasInput = z.input<typeof GenerateIdeasInput>;

export const IdeaDecisionInput = z
  .object({
    decision: z.enum(['APPROVE', 'DENY']),
    /** Why: a denial's reason is a lesson the Ideas agent reads on its next batch. */
    reason: z.string().trim().max(1000).optional(),
  })
  .strict();
export type IdeaDecisionInput = z.infer<typeof IdeaDecisionInput>;

export interface IdeaView {
  id: string;
  /** Its channel, with the channel's status: a paused channel's idea can be denied but not approved, an archived channel's is only read. */
  channel: { id: string; slug: string; name: string; status: ChannelStatus };
  batchId: string | null;
  status: IdeaStatus;
  title: string;
  hook: string;
  premise: string;
  angle: string;
  whyNow: string | null;
  thumbnail: string | null;
  evidenceNotes: string;
  risks: IdeaRisk[];
  /** One score per commissioning criterion of its channel (History & Economics: interest, evidence, fit, novelty). */
  scores: Record<string, number>;
  score: number;
  /** Its commissioning band (null: the channel sets no bar and no hard failure applies; a person decides). */
  band: IdeaBand | null;
  /** The channel's hard failures flagged for it (any one rejects it). */
  hardFailures: string[];
  /** The channel guide version whose commissioning scored and banded it (null: pitched before it was kept). */
  guideVersion: number | null;
  targetMinutesMin: number;
  targetMinutesMax: number;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  projectId: string | null;
  createdAt: string;
}

export interface IdeaBatchView {
  id: string;
  channelId: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  requested: number;
  pitched: number;
  duplicates: number;
  /** Ideas the channel's commissioning rejected (kept with their reasons). */
  rejected?: number;
  requestedBy: string;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** A finished video waiting for the person at Gate 2. */
export interface InboxVideoView {
  projectId: string;
  projectTitle: string;
  channel: { slug: string; name: string } | null;
  renderId: string;
  videoUrl: string | null;
  durationMs: number | null;
  costUsd: number | null;
  finishedAt: string | null;
  /** The Judge's verdict on it (ANIMATION gate), if it has one. */
  judge: { verdict: string; score: number | null; summary: string } | null;
  /** Its YouTube package (titles, thumbnail…), once the Packager has made one. */
  package: VideoPackageView | null;
  /** The privacy Gate 2 offers first: the channel's default (its profile's publishing section); null: it cannot be read. */
  defaultPrivacy?: 'public' | 'unlisted' | 'private' | null;
}

/**
 * An autonomous channel whose Ideas agent is resting: its last batches pitched nothing for the person to decide (the
 * commissioning rejected every idea, they repeated earlier ones, or they failed), so none is started on its own until
 * `until`; a person can ask for ideas at any time, and a batch that pitches something ends the rest.
 */
export interface IdeasPauseView {
  channel: { slug: string; name: string };
  /** The batches in a row that pitched nothing. */
  batches: number;
  rejected: number;
  duplicates: number;
  failed: number;
  /** Why, in a sentence ("The channel's commissioning rejected every idea of its last 2 batches (10 ideas)."). */
  message: string;
  until: string;
}

export interface InboxView {
  ideas: IdeaView[];
  videos: InboxVideoView[];
  batches: IdeaBatchView[];
  /** Autonomous channels whose Ideas agent is resting, and why. */
  ideasPaused: IdeasPauseView[];
}

/** A finished video's YouTube package: what the person sees beside the video at Gate 2. */
export interface VideoPackageView {
  id: string;
  projectId: string;
  renderId: string;
  status: string;
  titles: string[];
  chosenTitle: string | null;
  description: string;
  chapters: { startMs: number; title: string }[];
  tags: string[];
  thumbnailText: string | null;
  /** The thumbnail used (the chosen variant's, else the default's); null: none could be used. */
  thumbnailUrl: string | null;
  notes: string[];
  createdAt: string;
  /** The thumbnail variants, one per layout the channel allows (at most three), each with its pays-off verdict when checked. */
  thumbnails: PackageThumbnailView[];
  /** The layout the person chose (null: the default variant is used). */
  chosenThumbnail: string | null;
  /** Layouts that were not drawn, with why (the mascot layout without a mascot image among the brand assets). */
  skippedLayouts: { layout: string; reason: string }[];
  /**
   * The pays-off check of every title and the thumbnail's words against the approved script (null: not asked for —
   * the channel's packaging is the default profile's).
   */
  payOffCheck: PayOffCheckView | null;
  /** The title used when the person chooses none: the first that is not flagged (null: every title is flagged). */
  defaultTitle: string | null;
}

export interface PackageThumbnailView {
  layout: string;
  url: string;
  text: string;
  /** null: not checked. */
  paysOff: boolean | null;
  reason: string | null;
}

export interface PayOffCheckView {
  /** RAN: every item has its verdict; FAILED: the check could not run (nothing is chosen by default). */
  status: 'RAN' | 'FAILED';
  items: { kind: 'title' | 'thumbnail'; text: string; paysOff: boolean; reason: string }[];
  error: string | null;
  /** The check's own call in the ledger (the package's providerCallId is the Packager's); absent on checks stored before it was kept. */
  providerCallId?: string | null;
}

export const ChooseTitleInput = z.object({ title: z.string().trim().min(3).max(100) }).strict();
export type ChooseTitleInput = z.infer<typeof ChooseTitleInput>;

/** The thumbnail variant (by its layout) the person picks at Gate 2. */
export const ChooseThumbnailInput = z.object({ layout: z.string().trim().min(1).max(40) }).strict();
export type ChooseThumbnailInput = z.infer<typeof ChooseThumbnailInput>;
