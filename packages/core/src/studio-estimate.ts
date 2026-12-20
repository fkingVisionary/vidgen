import type { BoardEpisode } from './studio-board.ts';

/** Seconds in running order. No creative text, account identifiers or quote terms. */
export type StudioEstimateInput = {
  minutes: number;
  structure: BoardEpisode['structure'];
  parts: number[];
};

/** Indicative sandbox terms. Only the quote and acceptance paths can authorise work. */
export type StudioEstimate = {
  minutes: number;
  status: 'standard' | 'custom' | 'over_limit' | 'paused';
  /** Maximum whole minutes under the quote caps and revision buffer, before capacity checks. */
  maxMinutes: number | null;
  /** A comparison at its own duration. Never a price for a custom length. */
  standard: {
    minutes: number;
    priceCents: number;
    creditCents: number;
    totalCents: number;
    revisionLimit: number;
    deliveryDays: number;
  } | null;
};
