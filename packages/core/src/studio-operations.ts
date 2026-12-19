/** Owner-only snapshot for one studio. All money is USD. Dates are UTC ISO strings. */
export interface StudioSpend {
  calls: number;
  /** Vendor-reported amounts take precedence over estimates. */
  actualUsd: number;
  /** Rate-card estimates only for calls without a vendor amount. */
  estimatedUsd: number;
  spentUsd: number;
  unpricedCalls: number;
  failedCalls: number;
  /** Recorded cost of failed calls, included in spentUsd. */
  failedUsd: number;
  pendingCalls: number;
}

export interface StudioSpendRow extends StudioSpend {
  /** Provider, stage or project id. Null indicates spend outside a project. */
  key: string | null;
  label: string;
}

export interface StudioActiveJob {
  id: string;
  type: string;
  status: 'RUNNING' | 'QUEUED';
  projectId: string;
  projectTitle: string;
  attempts: number;
  startedAt: string | null;
  queuedAt: string;
  heartbeatAt: string | null;
  /** Latest durable progress or provider activity. Independent of worker heartbeats. */
  checkpointAt: string | null;
  /** Fixed vocabulary only. No raw prompts, errors, events or checkpoint payloads. */
  checkpoint: string;
  stalled: boolean;
}

export interface StudioAlert {
  /** Stable for this incident. A repeat incident gets a new id. */
  id: string;
  kind: 'approval' | 'overdue' | 'delivery' | 'budget' | 'heartbeat' | 'stalled' | 'failed' | 'unpriced';
  severity: 'warning' | 'critical' | 'info';
  message: string;
  projectId: string | null;
  episodeId: string | null;
}

export interface StudioHeartbeatView {
  role: 'worker' | 'scheduler';
  status: 'healthy' | 'stale' | 'unknown';
  seenAt: string | null;
  startedAt: string | null;
}

export interface StudioEpisodeStage {
  label: string;
  jobCount: number;
  failedJobs: number;
  retryAttempts: number;
  /** Sum of latest recorded attempts for this stage. Parallel job times can overlap. */
  elapsedMs: number | null;
  spentUsd: number;
}

/** Lifetime spend, including failed work and retries, for one recent episode. */
export interface StudioEpisodeReport extends StudioSpend {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  elapsedMs: number;
  capUsd: number;
  renderedStories: number;
  totalStories: number;
  retryAttempts: number;
  failedJobs: number;
  lastRecovery: string | null;
  lastRecoveryAt: string | null;
  stages: StudioEpisodeStage[];
}

export interface StudioOperationsView {
  generatedAt: string;
  since: string;
  /** Non-mock provider calls started in the rolling 30-day window. */
  totals: StudioSpend;
  byProvider: StudioSpendRow[];
  byStage: StudioSpendRow[];
  byProject: StudioSpendRow[];
  /** Newest three episodes by creation time. Independent of the spend window. */
  recentEpisodes?: StudioEpisodeReport[];
  /** Latest approved cut per episode approved in the window, with all its projects' lifetime spend. */
  approvedMinutes: number;
  approvedUsd: number;
  costPerApprovedMinuteUsd: number | null;
  approvedEpisodes: number;
  retriedJobs: number;
  retryAttempts: number;
  failedJobs: number;
  queue: { running: number; queued: number; stalled: number };
  jobs: StudioActiveJob[];
  alerts: StudioAlert[];
  heartbeats: StudioHeartbeatView[];
}
