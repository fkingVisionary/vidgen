import type { JobStatus, JobType, ProjectStatus } from './enums.ts';
import type { AutonomyLevel, JudgeGate, JudgeVerdict } from './contracts/judge.ts';
import type {
  FilmSnapshot,
  ProductionStep,
  ProgressContext,
  ProgressHealth,
  SnapshotAction,
  SnapshotJob,
  SnapshotPublication,
  SnapshotRender,
  WaitingCode,
  WaitingOn,
} from './production-progress.ts';

/**
 * Snapshots of films as the loader reads them, for the progress model's tests. Every time is counted back from one
 * fixed NOW, so a fixture reads the same whenever the tests run.
 */

export const NOW = '2026-11-03T12:00:00.000Z';
/** `minutes` before NOW (negative: after). */
export const ago = (minutes: number, from: string = NOW): string => new Date(Date.parse(from) - minutes * 60_000).toISOString();
/** `minutes` after NOW. */
export const later = (minutes: number, from: string = NOW): string => ago(-minutes, from);

/** What each unit usually costs, as the loader passes it (the Autopilot's step estimates). */
export const UNIT_COSTS = { RESEARCH: 4.5, MINING: 1.5, ARCHITECTURE: 1.5, SCRIPT: 2, NARRATION: 2, STORYBOARD: 1, RENDER: 1, PACKAGE: 0.3, RESEARCH_GATE: 0.15, SELECTION_GATE: 0.15, STORY_GATE: 0.15, SCRIPT_GATE: 0.15, VOICE_GATE: 0.15, STORYBOARD_GATE: 0.15, RENDER_GATE: 0.15 } as const;

export const CTX: ProgressContext = { now: NOW, autopilotEnabled: true, workerConcurrency: 2, lockTimeoutMs: 15 * 60_000, unitCostsUsd: UNIT_COSTS };

export function job(type: JobType, status: JobStatus, over: Partial<SnapshotJob> = {}): SnapshotJob {
  const claimed = status !== 'QUEUED';
  const ended = status === 'SUCCEEDED' || status === 'FAILED' || status === 'CANCELLED';
  return {
    id: `job-${type.toLowerCase()}`,
    type,
    status,
    phaseSeq: 1,
    attempts: claimed ? 1 : 0,
    maxAttempts: 3,
    isMock: false,
    error: null,
    createdAt: ago(9),
    runAfter: ago(9),
    lockedAt: status === 'RUNNING' ? ago(0.2) : null,
    startedAt: claimed ? ago(8) : null,
    completedAt: ended ? ago(1) : null,
    note: null,
    ...over,
  };
}

export function render(status: SnapshotRender['status'], over: Partial<SnapshotRender> = {}): SnapshotRender {
  const done = status === 'SUCCEEDED' || status === 'FAILED';
  return {
    id: 'render-1',
    status,
    jobId: 'job-animation_render',
    jobStatus: status === 'QUEUED' ? 'QUEUED' : status === 'RUNNING' ? 'RUNNING' : status === 'SUCCEEDED' ? 'SUCCEEDED' : 'FAILED',
    storyboardVersion: 2,
    error: status === 'FAILED' ? 'ffmpeg exited with code 1\n    at mux (render.ts:412)' : null,
    createdAt: ago(70),
    startedAt: status === 'QUEUED' ? null : ago(68),
    finishedAt: done ? ago(12) : null,
    judgement: null,
    packagedAt: null,
    ...over,
  };
}

export const verdict = (v: JudgeVerdict, minutesAgo = 10, advisory = false) => ({ verdict: v, advisory, summary: v === 'PASS' ? 'It is ready to watch.' : 'Two shots show the wrong character and the ending is cut short.', at: ago(minutesAgo) });

export function publication(status: string, over: Partial<SnapshotPublication> = {}): SnapshotPublication {
  return { id: 'publication-1', renderId: 'render-1', status, publishAt: null, notBefore: null, error: null, createdAt: ago(6), updatedAt: ago(6), uploadedAt: status === 'PUBLISHED' ? ago(3) : null, ...over };
}

export function escalation(over: Partial<SnapshotAction> & { message: string }): SnapshotAction {
  return { action: 'ESCALATED', gate: null, judgementId: null, code: null, key: null, at: ago(4), ...over };
}

export interface FilmOptions extends Partial<Omit<FilmSnapshot, 'kind' | 'project' | 'channel' | 'jobs' | 'idea'>> {
  /** The channel's autonomy level; null: the film is in no channel (it runs as L0). Default L1. */
  level?: AutonomyLevel | null;
  failedFrom?: ProjectStatus;
  /** Minutes since the status last changed. Default 5. */
  since?: number;
  /** Started from an idea the owner approved (Gate 1). */
  fromIdea?: boolean;
  active?: SnapshotJob[];
  /** Newest jobs by type beside the active ones (a failed one, a finished one). */
  latest?: SnapshotJob[];
  archived?: boolean;
  channelStatus?: string;
  title?: string;
}

export function film(status: ProjectStatus, o: FilmOptions = {}): FilmSnapshot {
  const { level = 'L1', failedFrom, since = 5, fromIdea = false, active = [], latest = [], archived = false, channelStatus = 'ACTIVE', title = 'The Great Emu War', ...rest } = o;
  return {
    kind: 'FILM',
    project: {
      id: '0193b3c0-0000-7000-8000-000000000001',
      slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      title,
      status,
      failedFromStatus: failedFrom ?? null,
      phaseSeq: 1,
      createdAt: ago(600),
      statusChangedAt: ago(since),
      archivedAt: archived ? ago(2) : null,
    },
    channel: level === null ? null : { id: '0193b3c0-0000-7000-8000-0000000000c1', slug: 'odd-history', name: 'Odd History', autonomyLevel: level, status: channelStatus },
    idea: fromIdea ? { status: 'STARTED', createdAt: ago(700), decidedAt: ago(601) } : null,
    jobs: { active, latest: [...active, ...latest] },
    queue: { ahead: [], running: active.filter((j) => j.status === 'RUNNING').length },
    lastAction: null,
    sendBacks: [],
    narration: { runs: 0, whole: false },
    storyboard: null,
    render: null,
    preview: null,
    publication: null,
    spend: { spentUsd: 0, includesEstimates: false, unpricedCalls: 0 },
    cap: { usd: 15, source: 'platform' },
    mock: false,
    ...rest,
  };
}

/** A film whose storyboard is approved (the back half is read from its render): the common base of the artifact fixtures. */
export function approvedFilm(o: FilmOptions = {}): FilmSnapshot {
  return film('STORYBOARD_APPROVED', { since: 80, narration: { runs: 2, whole: true }, storyboard: { id: 'storyboard-2', version: 2 }, spend: { spentUsd: 9.4, includesEstimates: false, unpricedCalls: 0 }, ...o });
}

const renderJob = (step: string, fraction: number | null, minutes: number, message: string): SnapshotJob =>
  job('ANIMATION_RENDER', 'RUNNING', { createdAt: ago(minutes + 2), startedAt: ago(minutes), note: { message, at: ago(0.5), step, fraction } });

export interface Scenario {
  snapshot: FilmSnapshot;
  ctx?: Partial<ProgressContext>;
  /** What the card must say. `percent` is worked out by hand in the comment beside it. */
  expect: { step: ProductionStep; who: WaitingOn; health: ProgressHealth; code?: WaitingCode; percent?: number };
}

const GATES: readonly { status: ProjectStatus; gate: JudgeGate; step: ProductionStep; code: WaitingCode; l0Percent: number }[] = [
  // L0: the owner's gates weigh nothing, so the machine's work is 9,020 − 6 × 60 = 8,660 s.
  { status: 'RESEARCH_REVIEW', gate: 'RESEARCH', step: 'EVALUATE', code: 'GATE_RESEARCH', l0Percent: 11 }, // 1,000 / 8,660
  { status: 'STORY_SELECTION', gate: 'STORY_SELECTION', step: 'SCRIPT', code: 'GATE_STORY_SELECTION', l0Percent: 19 }, // 1,660
  { status: 'STORY_REVIEW', gate: 'STORY', step: 'SCRIPT', code: 'GATE_STORY', l0Percent: 34 }, // 2,960
  { status: 'SCRIPT_REVIEW', gate: 'SCRIPT', step: 'SCRIPT_QA', code: 'GATE_SCRIPT', l0Percent: 41 }, // 3,600
  { status: 'VOICE_REVIEW', gate: 'VOICE', step: 'NARRATE', code: 'GATE_VOICE', l0Percent: 45 }, // 3,900
  { status: 'STORYBOARD_REVIEW', gate: 'STORYBOARD', step: 'PLAN_VISUALS', code: 'GATE_STORYBOARD', l0Percent: 57 }, // 5,000
];

const WORKING: readonly { status: ProjectStatus; job: JobType; step: ProductionStep }[] = [
  { status: 'RESEARCHING', job: 'RESEARCH', step: 'RESEARCH' },
  { status: 'STORY_MINING', job: 'STORY_MINING', step: 'SCRIPT' },
  { status: 'STORY_ARCHITECTING', job: 'STORY_ARCHITECTURE', step: 'SCRIPT' },
  { status: 'SCRIPT_DRAFT', job: 'SCRIPT', step: 'SCRIPT' },
  { status: 'VOICE_GENERATING', job: 'VOICE', step: 'NARRATE' },
  { status: 'VISUAL_PLANNING', job: 'VISUAL_PLAN', step: 'PLAN_VISUALS' },
];

const MILESTONES: readonly { status: ProjectStatus; step: ProductionStep }[] = [
  { status: 'RESEARCH_COMPLETE', step: 'SCRIPT' },
  { status: 'STORY_APPROVED', step: 'SCRIPT' },
  { status: 'SCRIPT_APPROVED', step: 'NARRATE' },
  { status: 'VOICE_COMPLETE', step: 'PLAN_VISUALS' },
];

const scenarios: Record<string, Scenario> = {};

// ── Every status of the front half, at L0 and at L1 ──────────────────────────

scenarios['idea: a film made by hand waits for the owner to start it'] = { snapshot: film('IDEA', { level: 'L1' }), expect: { step: 'RESEARCH', who: 'OWNER', health: 'ATTENTION', code: 'START', percent: 0 } };
scenarios['idea at L0'] = { snapshot: film('IDEA', { level: 'L0' }), expect: { step: 'RESEARCH', who: 'OWNER', health: 'ATTENTION', code: 'START', percent: 0 } };

for (const w of WORKING) {
  scenarios[`${w.status}: the job runs`] = { snapshot: film(w.status, { active: [job(w.job, 'RUNNING')] }), expect: { step: w.step, who: 'WORKER', health: 'OK', code: 'RUNNING' } };
  scenarios[`${w.status}: the job is next in the queue`] = { snapshot: film(w.status, { level: 'L0', active: [job(w.job, 'QUEUED', { createdAt: ago(0.2), runAfter: ago(0.2) })] }), expect: { step: w.step, who: 'QUEUE', health: 'OK', code: 'QUEUED_NEXT' } };
}

for (const g of GATES) {
  const narration = { runs: 1, whole: true };
  scenarios[`${g.status} at L0: the owner's gate`] = { snapshot: film(g.status, { level: 'L0', narration }), expect: { step: g.step, who: 'OWNER', health: 'ATTENTION', code: g.code, percent: g.l0Percent } };
  scenarios[`${g.status} in no channel: the owner's gate`] = { snapshot: film(g.status, { level: null, narration }), expect: { step: g.step, who: 'OWNER', health: 'ATTENTION', code: g.code, percent: g.l0Percent } };
  if (g.gate !== 'RESEARCH') scenarios[`${g.status} at L1: the Judge decides`] = { snapshot: film(g.status, { level: 'L1', since: 1, narration }), expect: { step: g.step, who: 'JUDGE', health: 'OK', code: 'JUDGING' } };
}
scenarios["RESEARCH_REVIEW at L1: the research of a film made by hand is the owner's"] = { snapshot: film('RESEARCH_REVIEW', { level: 'L1' }), expect: { step: 'EVALUATE', who: 'OWNER', health: 'ATTENTION', code: 'GATE_RESEARCH', percent: 11 } }; // 1,000 / 8,960
scenarios['RESEARCH_REVIEW at L1: the research of an approved idea is the Judge\'s'] = { snapshot: film('RESEARCH_REVIEW', { level: 'L1', fromIdea: true, since: 1 }), expect: { step: 'EVALUATE', who: 'JUDGE', health: 'OK', code: 'JUDGING', percent: 11 } }; // 1,000 / 9,020
scenarios['SCRIPT_REVIEW at L3: runs as L1'] = { snapshot: film('SCRIPT_REVIEW', { level: 'L3', since: 1 }), expect: { step: 'SCRIPT_QA', who: 'JUDGE', health: 'OK', percent: 41 } }; // 3,720 / 8,960 (the two Judge gates before it count)

for (const m of MILESTONES) {
  scenarios[`${m.status} at L0: the owner starts the next step`] = { snapshot: film(m.status, { level: 'L0' }), expect: { step: m.step, who: 'OWNER', health: 'ATTENTION', code: 'START' } };
  scenarios[`${m.status} at L1: the Autopilot starts the next step`] = { snapshot: film(m.status, { level: 'L1', since: 0.5 }), expect: { step: m.step, who: 'AUTOPILOT', health: 'OK', code: 'STARTING' } };
}

// ── The narration: a passage is not the film ─────────────────────────────────

scenarios['VOICE_REVIEW with only an audition: nothing to approve yet'] = {
  snapshot: film('VOICE_REVIEW', { level: 'L0', narration: { runs: 1, whole: false } }),
  expect: { step: 'NARRATE', who: 'OWNER', health: 'ATTENTION', code: 'NO_NARRATION', percent: 41 }, // 3,600 / 8,660: the narration is not done
};
scenarios['VOICE_GENERATING: an audition runs and moves nothing'] = {
  snapshot: film('VOICE_GENERATING', { level: 'L0', narration: { runs: 1, whole: false }, active: [job('VOICE', 'RUNNING')] }),
  expect: { step: 'NARRATE', who: 'WORKER', health: 'OK', percent: 41 },
};

// ── The back half, read from the render (the status stays STORYBOARD_APPROVED) ─

scenarios['storyboard approved at L0: the owner starts the render'] = { snapshot: approvedFilm({ level: 'L0' }), expect: { step: 'GENERATE_VISUALS', who: 'OWNER', health: 'ATTENTION', code: 'START', percent: 57 } }; // 5,000 / 8,660
scenarios['storyboard approved at L1: the Autopilot starts the render'] = { snapshot: approvedFilm({ since: 1 }), expect: { step: 'GENERATE_VISUALS', who: 'AUTOPILOT', health: 'OK', code: 'STARTING', percent: 59 } }; // 5,300 / 8,960
scenarios['render queued behind two jobs'] = {
  snapshot: approvedFilm({
    render: render('QUEUED', { createdAt: ago(1) }),
    active: [job('ANIMATION_RENDER', 'QUEUED', { createdAt: ago(1), runAfter: ago(1) })],
    queue: { ahead: [{ type: 'RESEARCH', status: 'RUNNING', startedAt: ago(10) }, { type: 'ANIMATION_RENDER', status: 'RUNNING', startedAt: ago(30) }], running: 2 },
  }),
  expect: { step: 'GENERATE_VISUALS', who: 'QUEUE', health: 'OK', code: 'QUEUED_BEHIND', percent: 59 },
};
scenarios['render running: designing the cast'] = {
  snapshot: approvedFilm({ render: render('RUNNING', { startedAt: ago(3) }), active: [renderJob('direct', null, 3, 'Directing the film: cast and look')] }),
  expect: { step: 'GENERATE_VISUALS', who: 'WORKER', health: 'OK', percent: 61 }, // 5,300 + 3,300 × 180/3,300 = 5,480 / 8,960
};
scenarios['render running: staging the shots'] = {
  snapshot: approvedFilm({ render: render('RUNNING', { startedAt: ago(14) }), active: [renderJob('choreograph.3', null, 14, 'Staging section 3 of 7')] }),
  expect: { step: 'EDIT', who: 'WORKER', health: 'OK', percent: 68 }, // 5,300 + 840 = 6,140 / 8,960
};
scenarios['render running: 60% of the frames'] = {
  snapshot: approvedFilm({ render: render('RUNNING', { startedAt: ago(30) }), active: [renderJob('render', 0.6, 30, 'Rendering: 60% (2166/3384 frames)')] }),
  expect: { step: 'RENDER', who: 'WORKER', health: 'OK', percent: 88 }, // 5,300 + 3,300 × (0.5 + 0.05 + 0.4 × 0.6) = 7,907 / 8,960
};
scenarios['render running: the second pass of a render made before SW-049'] = {
  snapshot: approvedFilm({ render: render('RUNNING', { startedAt: ago(48) }), active: [renderJob('render.2', 0.5, 48, 'Rendering again: 50% (1692/3384 frames)')] }),
  expect: { step: 'RENDER', who: 'WORKER', health: 'OK', percent: 92 }, // 5,300 + 3,300 × 0.9 = 8,270 / 8,960
};
scenarios['render done at L1: the Judge has it'] = {
  snapshot: approvedFilm({ render: render('SUCCEEDED', { finishedAt: ago(1) }) }),
  expect: { step: 'INDEPENDENT_QA', who: 'JUDGE', health: 'OK', code: 'JUDGING', percent: 95 }, // 8,600 / 8,960
};
scenarios['render done at L0: the Judge advises'] = {
  snapshot: approvedFilm({ level: 'L0', render: render('SUCCEEDED', { finishedAt: ago(1) }) }),
  expect: { step: 'INDEPENDENT_QA', who: 'JUDGE', health: 'OK', code: 'JUDGING', percent: 95 }, // 8,300 / 8,660
};
scenarios['render done at L0 and never judged: the owner watches it'] = {
  snapshot: approvedFilm({ level: 'L0', render: render('SUCCEEDED', { finishedAt: ago(300) }) }),
  expect: { step: 'GATE_2', who: 'OWNER', health: 'ATTENTION', code: 'GATE_2_UNJUDGED', percent: 95 },
};
scenarios['render done at L1 and never judged: stalled'] = {
  snapshot: approvedFilm({ render: render('SUCCEEDED', { finishedAt: ago(300) }) }),
  expect: { step: 'INDEPENDENT_QA', who: 'STALLED', health: 'STUCK', code: 'IDLE', percent: 95 },
};
scenarios['render passed, not packaged yet'] = {
  snapshot: approvedFilm({ render: render('SUCCEEDED', { judgement: verdict('PASS') }) }),
  expect: { step: 'GATE_2', who: 'OWNER', health: 'ATTENTION', code: 'GATE_2_UNPACKAGED', percent: 96 }, // 8,660 / 8,960
};
scenarios['at Gate 2: rendered, passed and packaged'] = {
  snapshot: approvedFilm({ fromIdea: true, render: render('SUCCEEDED', { judgement: verdict('PASS'), packagedAt: ago(8) }) }),
  expect: { step: 'GATE_2', who: 'OWNER', health: 'ATTENTION', code: 'GATE_2', percent: 98 }, // 8,840 / 9,020: only the upload is left
};
scenarios['at Gate 2 at L0'] = {
  snapshot: approvedFilm({ level: 'L0', render: render('SUCCEEDED', { judgement: verdict('PASS', 10, true), packagedAt: ago(8) }) }),
  expect: { step: 'GATE_2', who: 'OWNER', health: 'ATTENTION', code: 'GATE_2', percent: 97 }, // 8,480 / 8,660
};
scenarios['render sent back at L1: the Autopilot renders it again'] = {
  snapshot: approvedFilm({ render: render('SUCCEEDED', { judgement: verdict('SEND_BACK', 0.5) }), sendBacks: [{ gate: 'ANIMATION', used: 0, limit: 1 }] }),
  expect: { step: 'RENDER', who: 'AUTOPILOT', health: 'OK', code: 'REDOING', percent: 96 },
};
scenarios['render sent back at L0: the owner decides'] = {
  snapshot: approvedFilm({ level: 'L0', render: render('SUCCEEDED', { judgement: verdict('SEND_BACK', 10, true) }) }),
  expect: { step: 'GATE_2', who: 'OWNER', health: 'ATTENTION', code: 'GATE_2_SENT_BACK', percent: 96 }, // 8,360 / 8,660
};
scenarios['render escalated by the Judge'] = {
  snapshot: approvedFilm({ render: render('SUCCEEDED', { judgement: verdict('ESCALATE') }) }),
  expect: { step: 'GATE_2', who: 'OWNER', health: 'ATTENTION', code: 'GATE_2_ESCALATED' },
};
scenarios['render failed'] = {
  snapshot: approvedFilm({ render: render('FAILED'), latest: [job('ANIMATION_RENDER', 'FAILED', { attempts: 3, error: 'ffmpeg exited with code 1' })] }),
  expect: { step: 'RENDER', who: 'FAILURE', health: 'STUCK', code: 'RENDER_FAILED', percent: 59 }, // a failed render is no work done
};
scenarios['render queued but its job failed'] = {
  snapshot: approvedFilm({ render: render('QUEUED', { jobStatus: 'FAILED', error: null }) }),
  expect: { step: 'RENDER', who: 'FAILURE', health: 'STUCK', code: 'RENDER_FAILED' },
};
scenarios['render cancelled at L0: start it again'] = {
  snapshot: approvedFilm({ level: 'L0', render: render('QUEUED', { jobStatus: 'CANCELLED' }) }),
  expect: { step: 'GENERATE_VISUALS', who: 'OWNER', health: 'ATTENTION', code: 'START', percent: 57 },
};

// ── After Gate 2 ─────────────────────────────────────────────────────────────

const packaged = (o: FilmOptions = {}) => approvedFilm({ fromIdea: true, render: render('SUCCEEDED', { judgement: verdict('PASS', 40), packagedAt: ago(38) }), ...o });
scenarios['approved at Gate 2: waiting to upload'] = { snapshot: packaged({ publication: publication('SCHEDULED', { createdAt: ago(0.5), updatedAt: ago(0.5) }) }), expect: { step: 'PUBLISH', who: 'QUEUE', health: 'OK', code: 'UPLOAD_QUEUED', percent: 98 } };
scenarios['uploading'] = { snapshot: packaged({ publication: publication('UPLOADING', { updatedAt: ago(1) }) }), expect: { step: 'PUBLISH', who: 'WORKER', health: 'OK', code: 'UPLOADING', percent: 98 } }; // 8,840 + 60 = 8,900 / 9,020
scenarios['upload stuck'] = { snapshot: packaged({ publication: publication('UPLOADING', { updatedAt: ago(40) }) }), expect: { step: 'PUBLISH', who: 'STALLED', health: 'STUCK', code: 'UPLOAD_STUCK' } };
scenarios['the platform asked us to wait'] = {
  snapshot: packaged({ publication: publication('WAITING', { updatedAt: ago(2), notBefore: later(55), error: 'The daily upload limit is reached' }) }),
  expect: { step: 'PUBLISH', who: 'SCHEDULE', health: 'OK', code: 'UPLOAD_WAITING', percent: 98 },
};
scenarios['scheduled: uploaded, goes public tomorrow'] = {
  snapshot: packaged({ publication: publication('PUBLISHED', { publishAt: later(1080) }) }),
  expect: { step: 'PUBLISH', who: 'SCHEDULE', health: 'OK', code: 'GOES_PUBLIC', percent: 99 }, // everything is done, and it is not public
};
scenarios['published'] = { snapshot: packaged({ publication: publication('PUBLISHED') }), expect: { step: 'PUBLISH', who: 'NOBODY', health: 'OK', code: 'PUBLISHED', percent: 100 } };
scenarios['published at its set time'] = { snapshot: packaged({ publication: publication('PUBLISHED', { publishAt: ago(1), uploadedAt: ago(600) }) }), expect: { step: 'PUBLISH', who: 'NOBODY', health: 'OK', code: 'PUBLISHED', percent: 100 } };
scenarios['the upload failed'] = {
  snapshot: packaged({ publication: publication('FAILED', { error: 'The channel is not connected\n  at upload' }) }),
  expect: { step: 'PUBLISH', who: 'FAILURE', health: 'STUCK', code: 'UPLOAD_FAILED', percent: 98 },
};

// ── The status path mock stages still walk ───────────────────────────────────

scenarios['VISUAL_GENERATING (status path): the job runs'] = { snapshot: film('VISUAL_GENERATING', { active: [job('VISUAL_GENERATION', 'RUNNING', { isMock: true })], mock: true }), expect: { step: 'GENERATE_VISUALS', who: 'WORKER', health: 'OK' } };
scenarios['VISUAL_REVIEW (status path)'] = { snapshot: film('VISUAL_REVIEW', { mock: true }), expect: { step: 'GENERATE_VISUALS', who: 'OWNER', health: 'ATTENTION', code: 'GATE_VISUALS', percent: 64 } }; // 5,300 + 495 = 5,795 / 8,960
scenarios['EDITING (status path)'] = { snapshot: film('EDITING', { active: [job('EDIT', 'RUNNING', { isMock: true })], mock: true }), expect: { step: 'EDIT', who: 'WORKER', health: 'OK' } };
scenarios['RENDERING (status path)'] = { snapshot: film('RENDERING', { active: [job('RENDER', 'RUNNING', { isMock: true })], mock: true }), expect: { step: 'RENDER', who: 'WORKER', health: 'OK' } };
scenarios['QA (status path): the check runs'] = { snapshot: film('QA', { active: [job('QA', 'RUNNING', { isMock: true })], mock: true }), expect: { step: 'INDEPENDENT_QA', who: 'WORKER', health: 'OK' } };
scenarios['QA (status path): checked, the owner approves'] = { snapshot: film('QA', { latest: [job('QA', 'SUCCEEDED', { isMock: true })], mock: true }), expect: { step: 'GATE_2', who: 'OWNER', health: 'ATTENTION', code: 'GATE_2', percent: 96 } }; // 8,660 / 8,960
scenarios['APPROVED (status path): publishing'] = { snapshot: film('APPROVED', { active: [job('PUBLISH', 'RUNNING')] }), expect: { step: 'PUBLISH', who: 'WORKER', health: 'OK' } };
scenarios['PUBLISHED (status path)'] = { snapshot: film('PUBLISHED'), expect: { step: 'PUBLISH', who: 'NOBODY', health: 'OK', code: 'PUBLISHED', percent: 100 } };

// ── Failures and stuck cases (the audit's §3.7) ──────────────────────────────

scenarios['failed for good: the research'] = {
  snapshot: film('FAILED', { failedFrom: 'RESEARCHING', latest: [job('RESEARCH', 'FAILED', { attempts: 3, error: 'The research provider answered 503 three times\n    at call (provider.ts:88)' })] }),
  expect: { step: 'RESEARCH', who: 'FAILURE', health: 'STUCK', code: 'JOB_FAILED', percent: 0 },
};
scenarios['failed for good: the script'] = {
  snapshot: film('FAILED', { level: 'L0', failedFrom: 'SCRIPT_DRAFT', latest: [job('SCRIPT', 'FAILED', { attempts: 3, error: 'The script did not pass its checks' }), job('RESEARCH', 'SUCCEEDED')] }),
  expect: { step: 'SCRIPT', who: 'FAILURE', health: 'STUCK', code: 'JOB_FAILED', percent: 34 }, // 2,960 / 8,660: the script job's work is lost
};
scenarios['failed once, retrying'] = {
  snapshot: film('SCRIPT_DRAFT', { active: [job('SCRIPT', 'QUEUED', { attempts: 1, error: 'The model timed out\n  at stream', runAfter: later(0.7) })] }),
  expect: { step: 'SCRIPT', who: 'QUEUE', health: 'ATTENTION', code: 'RETRY' },
};
scenarios['the worker went quiet'] = {
  snapshot: film('RESEARCHING', { active: [job('RESEARCH', 'RUNNING', { lockedAt: ago(4) })] }),
  expect: { step: 'RESEARCH', who: 'WORKER', health: 'ATTENTION', code: 'WORKER_SILENT' },
};
scenarios['the worker is gone and the job was not recovered'] = {
  snapshot: film('RESEARCHING', { active: [job('RESEARCH', 'RUNNING', { startedAt: ago(50), lockedAt: ago(40) })] }),
  expect: { step: 'RESEARCH', who: 'STALLED', health: 'STUCK', code: 'WORKER_GONE' },
};
scenarios['no worker at all'] = {
  snapshot: film('RESEARCHING', { active: [job('RESEARCH', 'QUEUED', { createdAt: ago(6), runAfter: ago(6) })], queue: { ahead: [], running: 0 } }),
  expect: { step: 'RESEARCH', who: 'STALLED', health: 'STUCK', code: 'NO_WORKER' },
};
scenarios['a slow job'] = {
  snapshot: film('SCRIPT_DRAFT', { active: [job('SCRIPT', 'RUNNING', { startedAt: ago(25) })] }),
  expect: { step: 'SCRIPT', who: 'WORKER', health: 'ATTENTION', code: 'SLOW' }, // 25 min; twice the 640 s seed is 21 min
};
scenarios['the Autopilot is idle (nothing started for ten minutes)'] = {
  snapshot: film('SCRIPT_APPROVED', { level: 'L1', since: 10 }),
  expect: { step: 'NARRATE', who: 'STALLED', health: 'STUCK', code: 'IDLE' },
};
scenarios['the Judge never answered'] = {
  snapshot: film('SCRIPT_REVIEW', { level: 'L1', since: 30 }),
  expect: { step: 'SCRIPT_QA', who: 'STALLED', health: 'STUCK', code: 'IDLE' },
};
scenarios['a working status with no job at L0'] = {
  snapshot: film('SCRIPT_DRAFT', { level: 'L0', latest: [job('SCRIPT', 'CANCELLED')] }),
  expect: { step: 'SCRIPT', who: 'OWNER', health: 'ATTENTION', code: 'RESTART' },
};
// A working status with nothing queued or running is the owner's to start again at every level: the Autopilot starts
// the step after a milestone, and never a working phase again (a rejected gate and a rewind both enqueue nothing).
for (const level of ['L0', 'L1', 'L2'] as const) {
  scenarios[`the owner rejected the research at ${level}: research is theirs to start again`] = {
    snapshot: film('RESEARCHING', { level, since: 1, latest: [job('RESEARCH', 'SUCCEEDED')] }),
    expect: { step: 'RESEARCH', who: 'OWNER', health: 'ATTENTION', code: 'RESTART', percent: 0 },
  };
  scenarios[`rewound to SCRIPT_DRAFT at ${level}, ten minutes ago: the script is theirs to start again`] = {
    snapshot: film('SCRIPT_DRAFT', { level, since: 10, latest: [job('SCRIPT', 'SUCCEEDED'), job('RESEARCH', 'SUCCEEDED')] }),
    expect: { step: 'SCRIPT', who: 'OWNER', health: 'ATTENTION', code: 'RESTART' },
  };
}
scenarios['a working status with no job at L1, the Autopilot off'] = {
  snapshot: film('VISUAL_PLANNING', { level: 'L1', since: 10, narration: { runs: 1, whole: true } }),
  ctx: { autopilotEnabled: false },
  expect: { step: 'PLAN_VISUALS', who: 'OWNER', health: 'ATTENTION', code: 'RESTART' },
};

// A failed or cancelled render the owner retried: the retry is a new job that names the render (the render's row keeps
// the old job until a worker claims the new one). The film is working, not failed.
const retryOf = (status: 'QUEUED' | 'RUNNING', over: Partial<SnapshotJob> = {}) => job('ANIMATION_RENDER', status, { id: 'job-retry', renderId: 'render-1', createdAt: ago(0.3), runAfter: ago(0.3), startedAt: status === 'RUNNING' ? ago(0.2) : null, ...over });
scenarios['render failed, then retried: the retry is next in the queue'] = {
  snapshot: approvedFilm({ render: render('FAILED'), active: [retryOf('QUEUED')] }),
  expect: { step: 'GENERATE_VISUALS', who: 'QUEUE', health: 'OK', code: 'QUEUED_NEXT', percent: 59 }, // 5,300 / 8,960: the failed render is still no work done
};
scenarios['render failed, then retried: the retry runs'] = {
  snapshot: approvedFilm({ render: render('FAILED'), active: [retryOf('RUNNING')] }),
  expect: { step: 'GENERATE_VISUALS', who: 'WORKER', health: 'OK', code: 'RUNNING' },
};
scenarios['render cancelled, then retried: the retry is next in the queue'] = {
  snapshot: approvedFilm({ level: 'L0', render: render('QUEUED', { jobStatus: 'CANCELLED' }), active: [retryOf('QUEUED')] }),
  expect: { step: 'GENERATE_VISUALS', who: 'QUEUE', health: 'OK', code: 'QUEUED_NEXT' },
};
scenarios['render failed and escalated, then retried: the retry wins'] = {
  snapshot: approvedFilm({ render: render('FAILED', { finishedAt: ago(6) }), active: [retryOf('QUEUED')], lastAction: escalation({ gate: 'ANIMATION', key: 'render-failed:render-1', message: 'The render failed: ffmpeg exited with code 1' }) }),
  expect: { step: 'GENERATE_VISUALS', who: 'QUEUE', health: 'OK', code: 'QUEUED_NEXT' },
};
scenarios['render failed while a preview renders: still failed'] = {
  snapshot: approvedFilm({ render: render('FAILED'), active: [job('ANIMATION_RENDER', 'RUNNING', { id: 'job-preview', renderId: 'render-preview' })] }),
  expect: { step: 'RENDER', who: 'FAILURE', health: 'STUCK', code: 'RENDER_FAILED' },
};

// A channel that is not active: the owner paused it, so its films wait for that and for nothing else.
scenarios['paused channel: a queued job is held, and no worker is missing'] = {
  snapshot: film('RESEARCHING', { channelStatus: 'PAUSED', active: [job('RESEARCH', 'QUEUED', { createdAt: ago(6), runAfter: ago(6) })], queue: { ahead: [], running: 0 } }),
  expect: { step: 'RESEARCH', who: 'OWNER', health: 'OK', code: 'CHANNEL_PAUSED', percent: 0 },
};
scenarios['paused channel: a job just queued is not "next in the queue"'] = {
  snapshot: film('SCRIPT_DRAFT', { channelStatus: 'PAUSED', active: [job('SCRIPT', 'QUEUED', { createdAt: ago(0.2), runAfter: ago(0.2) })] }),
  expect: { step: 'SCRIPT', who: 'OWNER', health: 'OK', code: 'CHANNEL_PAUSED' },
};
scenarios['paused channel: at a gate of the owner'] = {
  snapshot: film('SCRIPT_REVIEW', { level: 'L0', channelStatus: 'PAUSED' }),
  expect: { step: 'SCRIPT_QA', who: 'OWNER', health: 'OK', code: 'CHANNEL_PAUSED', percent: 41 },
};
scenarios['paused channel: at a milestone the Autopilot would start'] = {
  snapshot: film('SCRIPT_APPROVED', { level: 'L1', since: 30, channelStatus: 'PAUSED' }),
  expect: { step: 'NARRATE', who: 'OWNER', health: 'OK', code: 'CHANNEL_PAUSED' },
};
scenarios['paused channel: a failed film'] = {
  snapshot: film('FAILED', { failedFrom: 'RESEARCHING', channelStatus: 'PAUSED', latest: [job('RESEARCH', 'FAILED', { attempts: 3, error: 'The research provider answered 503 three times' })] }),
  expect: { step: 'RESEARCH', who: 'OWNER', health: 'OK', code: 'CHANNEL_PAUSED' },
};
scenarios['paused channel: a job that is running runs on'] = {
  snapshot: film('RESEARCHING', { channelStatus: 'PAUSED', active: [job('RESEARCH', 'RUNNING')] }),
  expect: { step: 'RESEARCH', who: 'WORKER', health: 'OK', code: 'RUNNING' },
};
scenarios['paused channel: a published film is published'] = {
  snapshot: approvedFilm({ channelStatus: 'PAUSED', render: render('SUCCEEDED', { judgement: verdict('PASS'), packagedAt: ago(8) }), publication: publication('PUBLISHED') }),
  expect: { step: 'PUBLISH', who: 'NOBODY', health: 'OK', code: 'PUBLISHED', percent: 100 },
};
scenarios['paused channel: an approved upload not started waits for the channel, not stalled'] = {
  snapshot: packaged({ channelStatus: 'PAUSED', publication: publication('SCHEDULED', { createdAt: ago(40), updatedAt: ago(40) }) }),
  expect: { step: 'PUBLISH', who: 'OWNER', health: 'OK', code: 'CHANNEL_PAUSED' },
};
// One already uploading runs to its end through a pause (the publisher does not hold it), so it can still stall.
scenarios['an upload stuck mid-way on a paused channel is still stuck'] = {
  snapshot: packaged({ channelStatus: 'PAUSED', publication: publication('UPLOADING', { updatedAt: ago(40) }) }),
  expect: { step: 'PUBLISH', who: 'STALLED', health: 'STUCK', code: 'UPLOAD_STUCK' },
};
scenarios['archived channel: its film says so'] = {
  snapshot: film('STORY_REVIEW', { level: 'L1', since: 30, channelStatus: 'ARCHIVED' }),
  expect: { step: 'SCRIPT', who: 'OWNER', health: 'OK', code: 'CHANNEL_PAUSED' },
};

scenarios['the kill switch is off at a gate'] = {
  snapshot: film('SCRIPT_REVIEW', { level: 'L1' }),
  ctx: { autopilotEnabled: false },
  expect: { step: 'SCRIPT_QA', who: 'OWNER', health: 'ATTENTION', code: 'AUTOPILOT_OFF_GATE' },
};
scenarios['the kill switch is off at a start'] = {
  snapshot: film('SCRIPT_APPROVED', { level: 'L1' }),
  ctx: { autopilotEnabled: false },
  expect: { step: 'NARRATE', who: 'OWNER', health: 'ATTENTION', code: 'AUTOPILOT_OFF_START' },
};
scenarios['a side job runs at an owner gate: still the owner'] = {
  snapshot: film('STORY_SELECTION', { level: 'L0', active: [job('STORY_ANGLES', 'RUNNING')] }),
  expect: { step: 'SCRIPT', who: 'OWNER', health: 'ATTENTION', code: 'GATE_STORY_SELECTION' },
};
scenarios['archived'] = { snapshot: film('SCRIPT_REVIEW', { level: 'L0', archived: true }), expect: { step: 'SCRIPT_QA', who: 'NOBODY', health: 'OK', code: 'ARCHIVED' } };

// ── Escalations: by code when the event has one, by its key when it has none ──

const escalated = (e: Partial<SnapshotAction> & { message: string }, status: ProjectStatus = 'SCRIPT_REVIEW', o: FilmOptions = {}) => film(status, { level: 'L1', since: 20, lastAction: escalation({ gate: 'SCRIPT', ...e }), ...o });
scenarios['escalation by code: over budget'] = {
  snapshot: escalated({ gate: null, code: 'budget', key: 'budget:VOICE:SCRIPT_APPROVED', message: 'The narration (about $2.00) would take this video to $16.20, over its budget of $15.00' }, 'SCRIPT_APPROVED'),
  expect: { step: 'NARRATE', who: 'BUDGET', health: 'ATTENTION', code: 'BUDGET_STOP' },
};
scenarios['escalation by key: over budget'] = {
  snapshot: escalated({ gate: null, key: 'budget:VOICE:SCRIPT_APPROVED', message: 'The narration (about $2.00) would take this video to $16.20, over its budget of $15.00' }, 'SCRIPT_APPROVED'),
  expect: { step: 'NARRATE', who: 'BUDGET', health: 'ATTENTION', code: 'BUDGET_STOP' },
};
scenarios['escalation by key: the render is above the cap per render'] = {
  snapshot: approvedFilm({ lastAction: escalation({ key: 'render-cap:storyboard-2', message: 'The render (about $6.00) is above the cap per render ($5.00)' }) }),
  expect: { step: 'GENERATE_VISUALS', who: 'BUDGET', health: 'ATTENTION', code: 'BUDGET_STOP' },
};
scenarios['escalation with neither: the Judge passed it, but the budget'] = {
  snapshot: escalated({ judgementId: 'judgement-9', message: 'Judge passed the script, but the narration (about $2.00) would take this video over its budget of $15.00' }),
  expect: { step: 'SCRIPT_QA', who: 'BUDGET', health: 'ATTENTION', code: 'BUDGET_STOP' },
};
scenarios['escalation with neither: the Judge passed it to the owner'] = {
  snapshot: escalated({ judgementId: 'judgement-9', message: 'Judge escalated the script: a living person is named in a claim the sources do not support' }),
  expect: { step: 'SCRIPT_QA', who: 'OWNER', health: 'ATTENTION', code: 'JUDGE_ESCALATED' },
};
scenarios['escalation with neither: the send-back limit'] = {
  snapshot: escalated({ judgementId: 'judgement-9', message: 'Judge sent the script back again, and it has been sent back 2 times already (the limit is 2): it is yours now' }, 'SCRIPT_REVIEW', { sendBacks: [{ gate: 'SCRIPT', used: 2, limit: 2 }] }),
  expect: { step: 'SCRIPT_QA', who: 'OWNER', health: 'ATTENTION', code: 'SEND_BACK_LIMIT' },
};
scenarios['escalation by code: the send-back limit'] = {
  snapshot: escalated({ judgementId: 'judgement-9', code: 'rounds-exhausted', message: 'It has been sent back twice.' }),
  expect: { step: 'SCRIPT_QA', who: 'OWNER', health: 'ATTENTION', code: 'SEND_BACK_LIMIT' },
};
scenarios['escalation by key: the Judge could not answer'] = {
  snapshot: escalated({ key: 'unavailable:SCRIPT:script-3', message: 'The Judge could not judge the script: the model answered nothing usable' }),
  expect: { step: 'SCRIPT_QA', who: 'OWNER', health: 'ATTENTION', code: 'JUDGE_UNAVAILABLE' },
};
scenarios['escalation by key: the channel guide cannot be read'] = {
  snapshot: escalated({ gate: null, key: 'config:guide-4', message: "The channel's configuration cannot be read: its production section is not valid" }, 'SCRIPT_APPROVED', { cap: { error: "The channel's configuration cannot be read: its production section is not valid" } }),
  expect: { step: 'NARRATE', who: 'OWNER', health: 'STUCK', code: 'CONFIG' },
};
scenarios['escalation by key: a decision that moved nothing'] = {
  snapshot: escalated({ key: 'stuck:judgement-9', judgementId: 'judgement-9', message: 'the script was approved by the Judge and is still under review' }),
  expect: { step: 'SCRIPT_QA', who: 'OWNER', health: 'ATTENTION', code: 'DECISION_STUCK' },
};
scenarios['escalation by key: nothing is under review'] = {
  snapshot: escalated({ key: 'none:SCRIPT:1', message: 'Nothing is under review at the gate for the script' }),
  expect: { step: 'SCRIPT_QA', who: 'OWNER', health: 'ATTENTION', code: 'NOTHING_TO_JUDGE' },
};
scenarios['escalation by key: the next step could not start'] = {
  snapshot: escalated({ gate: null, key: 'start:VOICE_COMPLETE:no storyboard', message: 'The autopilot could not start the next step in VOICE_COMPLETE: no narration' }, 'VOICE_COMPLETE'),
  expect: { step: 'PLAN_VISUALS', who: 'OWNER', health: 'ATTENTION', code: 'CANNOT_START' },
};
scenarios['escalation by key: the narration is blocked'] = {
  snapshot: escalated({ gate: 'VOICE', key: 'voice-blocked:3 names have no pronunciation', message: 'The whole-script narration cannot start: 3 names have no pronunciation' }, 'SCRIPT_APPROVED'),
  expect: { step: 'NARRATE', who: 'OWNER', health: 'ATTENTION', code: 'NARRATION_BLOCKED' },
};
scenarios['escalation by key: the render failed'] = {
  snapshot: approvedFilm({ render: render('FAILED', { finishedAt: ago(6) }), lastAction: escalation({ gate: 'ANIMATION', key: 'render-failed:render-1', message: 'The render failed: ffmpeg exited with code 1' }) }),
  expect: { step: 'RENDER', who: 'FAILURE', health: 'STUCK', code: 'RENDER_FAILED' },
};
scenarios['escalation by key: the render is blocked'] = {
  snapshot: approvedFilm({ lastAction: escalation({ gate: 'ANIMATION', key: 'render-blocked:storyboard-2', message: 'The render cannot start: two characters have no drawing' }) }),
  expect: { step: 'RENDER', who: 'OWNER', health: 'ATTENTION', code: 'RENDER_BLOCKED' },
};
scenarios['escalation by key: the job failed'] = {
  snapshot: film('FAILED', { failedFrom: 'SCRIPT_DRAFT', latest: [job('SCRIPT', 'FAILED', { attempts: 3, error: 'The script did not pass its checks' })], lastAction: escalation({ key: 'failed:1', message: 'SCRIPT failed after 3 attempts' }) }),
  expect: { step: 'SCRIPT', who: 'FAILURE', health: 'STUCK', code: 'JOB_FAILED' },
};
scenarios['an escalation a new job answers: the job wins'] = {
  snapshot: escalated({ key: 'unavailable:SCRIPT:script-3', message: 'The Judge could not judge the script' }, 'SCRIPT_DRAFT', { active: [job('SCRIPT', 'RUNNING')] }),
  expect: { step: 'SCRIPT', who: 'WORKER', health: 'OK', code: 'RUNNING' },
};
scenarios['an escalation of an unknown kind'] = {
  snapshot: escalated({ gate: null, key: 'something-new:1', message: 'A thing nobody planned for happened' }, 'SCRIPT_APPROVED'),
  expect: { step: 'NARRATE', who: 'OWNER', health: 'ATTENTION', code: 'ESCALATED' },
};

// ── Money ────────────────────────────────────────────────────────────────────

scenarios['over the cap at L0: nothing enforces it'] = {
  snapshot: film('VOICE_REVIEW', { level: 'L0', narration: { runs: 3, whole: true }, spend: { spentUsd: 7.22, includesEstimates: false, unpricedCalls: 0 }, cap: { usd: 5, source: 'channel' } }),
  expect: { step: 'NARRATE', who: 'OWNER', health: 'ATTENTION', code: 'GATE_VOICE', percent: 45 },
};
scenarios['over the cap while a job runs'] = {
  snapshot: film('VISUAL_PLANNING', { level: 'L1', active: [job('VISUAL_PLAN', 'RUNNING')], spend: { spentUsd: 15.4, includesEstimates: true, unpricedCalls: 1 } }),
  expect: { step: 'PLAN_VISUALS', who: 'WORKER', health: 'ATTENTION', code: 'RUNNING' },
};

// ── Production's shape (the audit's §1.3): a film at VOICE_REVIEW whose preview was rendered and packaged ──────────

/** At L0, a passage narrated, a preview storyboard rendered eleven times, judged not ready and packaged; 7.22 spent under a 5.00 cap. */
export const PRODUCTION_SHAPE: FilmSnapshot = film('VOICE_REVIEW', {
  level: 'L0',
  title: 'Tulip Mania',
  since: 4000,
  narration: { runs: 4, whole: false },
  preview: { renders: 11, newest: render('SUCCEEDED', { id: 'render-11', storyboardVersion: 3, createdAt: ago(3000), startedAt: ago(2999), finishedAt: ago(2984), judgement: verdict('SEND_BACK', 2980, true), packagedAt: ago(2970) }) },
  spend: { spentUsd: 7.22, includesEstimates: true, unpricedCalls: 2 },
  cap: { usd: 5, source: 'channel' },
});
scenarios["production's shape: VOICE_REVIEW, a preview rendered and packaged, over the cap"] = {
  snapshot: PRODUCTION_SHAPE,
  expect: { step: 'NARRATE', who: 'OWNER', health: 'ATTENTION', code: 'NO_NARRATION', percent: 41 }, // 3,600 / 8,660: the preview finishes no step
};

export const SCENARIOS: Readonly<Record<string, Scenario>> = scenarios;

/** The six scenarios whose whole answer is kept as a golden file. */
export const GOLDEN: readonly string[] = [
  "production's shape: VOICE_REVIEW, a preview rendered and packaged, over the cap",
  'SCRIPT_DRAFT: the job runs',
  'render running: 60% of the frames',
  'at Gate 2: rendered, passed and packaged',
  'failed for good: the research',
  'scheduled: uploaded, goes public tomorrow',
];

/**
 * A film's way from the idea to published, one snapshot per fact that changes, at one level: the happy path. `fromIdea`
 * films have their research judged at L1.
 */
export function happyPath(level: AutonomyLevel | null, fromIdea = false): { name: string; snapshot: FilmSnapshot }[] {
  const base: FilmOptions = { level, fromIdea, since: 0.5 };
  const steps: { name: string; snapshot: FilmSnapshot }[] = [];
  const add = (name: string, snapshot: FilmSnapshot) => steps.push({ name, snapshot });
  const working = (status: ProjectStatus, type: JobType, o: FilmOptions = {}) => {
    add(`${status} queued`, film(status, { ...base, ...o, active: [job(type, 'QUEUED', { createdAt: ago(0.1), runAfter: ago(0.1) })] }));
    add(`${status} just started`, film(status, { ...base, ...o, active: [job(type, 'RUNNING', { startedAt: ago(0.1) })] }));
    add(`${status} running`, film(status, { ...base, ...o, active: [job(type, 'RUNNING', { startedAt: ago(6) })] }));
    add(`${status} running long`, film(status, { ...base, ...o, active: [job(type, 'RUNNING', { startedAt: ago(400) })] }));
  };
  add('IDEA', film('IDEA', base));
  working('RESEARCHING', 'RESEARCH');
  add('RESEARCH_REVIEW', film('RESEARCH_REVIEW', base));
  add('RESEARCH_COMPLETE', film('RESEARCH_COMPLETE', base));
  working('STORY_MINING', 'STORY_MINING');
  add('STORY_SELECTION', film('STORY_SELECTION', base));
  working('STORY_ARCHITECTING', 'STORY_ARCHITECTURE');
  add('STORY_REVIEW', film('STORY_REVIEW', base));
  add('STORY_APPROVED', film('STORY_APPROVED', base));
  working('SCRIPT_DRAFT', 'SCRIPT');
  add('SCRIPT_REVIEW', film('SCRIPT_REVIEW', base));
  add('SCRIPT_APPROVED', film('SCRIPT_APPROVED', base));
  const narrated = { narration: { runs: 1, whole: true } };
  working('VOICE_GENERATING', 'VOICE', narrated);
  add('VOICE_REVIEW', film('VOICE_REVIEW', { ...base, ...narrated }));
  add('VOICE_COMPLETE', film('VOICE_COMPLETE', { ...base, ...narrated }));
  working('VISUAL_PLANNING', 'VISUAL_PLAN', narrated);
  add('STORYBOARD_REVIEW', film('STORYBOARD_REVIEW', { ...base, ...narrated }));
  const back = (o: FilmOptions) => approvedFilm({ ...base, ...o });
  add('STORYBOARD_APPROVED', back({}));
  add('render queued', back({ render: render('QUEUED', { createdAt: ago(0.2) }), active: [job('ANIMATION_RENDER', 'QUEUED', { createdAt: ago(0.2), runAfter: ago(0.2) })] }));
  const running = (name: string, step: string | null, fraction: number | null, minutes: number) =>
    add(`render ${name}`, back({ render: render('RUNNING', { startedAt: ago(minutes) }), active: [job('ANIMATION_RENDER', 'RUNNING', { startedAt: ago(minutes), note: step === null ? null : { message: step, at: ago(0.1), step, fraction } })] }));
  running('claimed', null, null, 0.1);
  running('direct', 'direct', null, 2);
  running('direct, long', 'direct', null, 30);
  running('choreograph.1', 'choreograph.1', null, 31);
  running('choreograph.7', 'choreograph.7', null, 40);
  running('cast', 'cast', null, 44);
  running('review', 'review', null, 45);
  // FIX-AT-SOURCE (SW-049): the look on stills and its fixes, then the one render of the video.
  running('look.1', 'look.1', null, 46);
  running('redraw.1', 'redraw.1', null, 47);
  running('restage', 'restage', null, 48);
  running('restage.2', 'restage.2', null, 49);
  running('look.2', 'look.2', null, 50);
  running('render 0%', 'render', 0, 51);
  running('render 50%', 'render', 0.5, 57);
  running('render 100%', 'render', 1, 63);
  running('mix', 'mix', null, 64);
  const done = (o: Partial<SnapshotRender>) => render('SUCCEEDED', { finishedAt: ago(1), ...o });
  add('render done', back({ render: done({}) }));
  add('render judged', back({ render: done({ judgement: verdict('PASS', 0.5, level === 'L0' || level === null) }) }));
  add('render packaged', back({ render: done({ judgement: verdict('PASS', 0.5), packagedAt: ago(0.3) }) }));
  const pub = (name: string, p: SnapshotPublication) => add(name, back({ render: done({ judgement: verdict('PASS', 30), packagedAt: ago(29) }), publication: p }));
  pub('approved at Gate 2', publication('SCHEDULED', { createdAt: ago(0.2), updatedAt: ago(0.2) }));
  pub('uploading', publication('UPLOADING', { updatedAt: ago(0.5) }));
  pub('uploaded, public later', publication('PUBLISHED', { publishAt: later(60) }));
  pub('published', publication('PUBLISHED'));
  return steps;
}
