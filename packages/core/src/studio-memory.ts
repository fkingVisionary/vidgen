import type { SceneEdit, StudioKit } from './billing-orders.ts';

/** Explicit direction. Each brief carries the client's own approved snapshot. */
export type StudioDirection = {
  structure: 'auto' | 'chronological' | 'mystery' | 'explainer';
  pace: 'auto' | 'brisk' | 'measured';
  characters: string;
  visuals: string;
  narration: string;
  avoid: string[];
};

export type OrderFeedback = { score: number; note: string; dislikes: string[] };
export type StudioSuggestion = {
  label: string;
  reason: string;
  direction?: Partial<StudioDirection>;
  kit?: StudioKit;
};
export type StudioMemoryView = {
  version: number;
  profile: StudioDirection | null;
  suggestions: StudioSuggestion[];
  ratings: { count: number; average: number | null };
};

export type RevisionHistoryItem = {
  version: number;
  notes: string | null;
  sceneEdits: SceneEdit[];
  createdAt: string;
};

export type OrderExperience = {
  id: string;
  version: number;
  feedback: OrderFeedback | null;
  revisions: RevisionHistoryItem[];
};
