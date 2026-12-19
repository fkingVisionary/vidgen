/** Only assignment IDs are exposed to reviewers. The server resolves the exact cut and its master. */
export interface StudioCutLabel {
  kind: 'film' | 'episode';
  finishedAt: string | null;
  channel: string;
  title: string;
  version: number;
  durationMs: number;
}

export interface StudioReviewAssignment extends StudioCutLabel {
  id: string;
  reviewer: string;
  noteCount: number;
  revokedAt: string | null;
}

export interface StudioReviewOptions {
  cuts: (StudioCutLabel & { id: string })[];
  reviewers: { id: string; name: string; email: string }[];
}

export interface StudioTimedNote {
  id: string;
  atMs: number;
  text: string;
  createdAt: string;
}

export interface StudioReviewPage<T> {
  items: T[];
  before: string | null;
}

/** Echo the selected master's identity on approval. Never substitute a later render. */
export interface StudioMaster extends StudioCutLabel {
  id: string;
  assetId: string;
  sizeBytes: string;
  checksum: string;
  mock: boolean;
}

export interface StudioDeliveryView extends StudioCutLabel {
  id: string;
  approvedAt: string;
  sizeBytes: string;
  available: boolean;
  mock: boolean;
}
