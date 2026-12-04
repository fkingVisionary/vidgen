import { EpisodeSettings, JOB_TYPES, JUDGE_GATES, microsToUsd, usdToMicros, type EpisodeCostLine, type EpisodeCostReport, type JudgeGate } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import { judgeTask } from '../prompts.ts';
import { episodeBudget } from './budget.ts';
import { compareCandidateKeys } from './running-order.ts';

/**
 * The episode's cost report (docs/design/ANTHOLOGY_EPISODES.md §11.4): the provider calls of its projects (the frame
 * and every story project, archived or not, as in budget.ts) grouped by story or frame and by stage, with expected
 * against actual, thinking tokens, the budget's headroom and the time the jobs took.
 *
 * A call's stage is, in this order:
 *   - a Judge call (a Judgement names it through judgements.provider_call_id): its gate, written as the Judge's task
 *     ("judge.commission", judgeTask(gate)), so a Judge call that recorded no Judgement (it failed) falls in the same
 *     group through its request.task;
 *   - a call with a job_id: the job's type ("RESEARCH", "SCRIPT");
 *   - any other call: its request.task ("studio.package"), else its operation.
 * A Judge call is grouped by its gate even when it ran inside a job, so the gates stay apart from the stages they judge.
 *
 * Each group reports `actualUsd` (vendor-reported: Σ actual_cost_usd), `estimatedUsd` (from the rate card: Σ
 * estimated_cost_usd of the calls with no actual cost) and `unpricedCalls` (cost_basis UNPRICED). actual + estimated
 * is what spentUsd() counts, so the report's totals equal the ledger's. `expectedUsd` is settings.estimates.perStory
 * [stage] on a story line and .perEpisode[stage] on the frame's; null when settings carry no estimates or none for
 * that stage. The total expectation is storiesTarget × Σ perStory + Σ perEpisode, where storiesTarget is the column
 * episodes.stories_target: the stories the episode tells now, which the Director raises when it adds one (§5.2).
 *
 * Thinking tokens are the vendor's own figures in a call's response.reported whose name mentions "thinking"; null
 * when no call of the group reported any. The expectation is §4.2's +2k / +4k / +8k tokens a call at effort low /
 * medium / high, from request.effort; null when no call of the stage recorded its effort.
 */

type Db = Database | Tx;

/** §4.2: the thinking tokens a call is expected to use, by effort. */
export const EXPECTED_THINKING_TOKENS = { low: 2000, medium: 4000, high: 8000 } as const;

/** The stage a Judge call of this gate is reported under (its task: "judge.commission"). */
export const judgeStage = (gate: JudgeGate): string => judgeTask(gate);

/** The label of the frame's lines. */
export const FRAME_LABEL = 'Frame';

/**
 * The episode's cost report, as of now (frozenAt null). Its `episodeId` is the episode row's own id, however the id
 * was written by the caller (a uuid in capitals finds the same row).
 */
export async function episodeCostReport(db: Db, episodeId: string): Promise<EpisodeCostReport> {
  const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { id: true, frameProjectId: true, storiesTarget: true, settings: true } });
  if (!episode) throw new NotFoundError('Episode', episodeId);
  const id = episode.id;
  const settings = readSettings(episode.settings);
  const frame = episode.frameProjectId;

  const groups = await db.$queryRaw<GroupRow[]>`
    WITH members AS (
      SELECT p.id FROM projects p
      WHERE p.id = ${frame}::uuid OR (p.episode_id = ${id}::uuid AND p.kind = 'EPISODE_STORY')
    )
    SELECT pc.project_id::text AS project_id,
           jg.gate::text AS gate,
           j.type::text AS job_type,
           pc.request->>'task' AS task,
           pc.operation AS operation,
           COUNT(*)::int AS calls,
           COALESCE(SUM(pc.actual_cost_usd), 0)::text AS actual,
           COALESCE(SUM(pc.estimated_cost_usd) FILTER (WHERE pc.actual_cost_usd IS NULL), 0)::text AS estimated,
           (COUNT(*) FILTER (WHERE pc.cost_basis = 'UNPRICED'))::int AS unpriced,
           SUM(th.tokens)::text AS thinking,
           SUM(CASE lower(pc.request->>'effort') WHEN 'low' THEN ${EXPECTED_THINKING_TOKENS.low}::int WHEN 'medium' THEN ${EXPECTED_THINKING_TOKENS.medium}::int WHEN 'high' THEN ${EXPECTED_THINKING_TOKENS.high}::int END)::text AS expected_thinking
    FROM provider_calls pc
    JOIN members m ON m.id = pc.project_id
    LEFT JOIN jobs j ON j.id = pc.job_id
    LEFT JOIN LATERAL (SELECT jd.gate FROM judgements jd WHERE jd.provider_call_id = pc.id ORDER BY jd.created_at, jd.id LIMIT 1) jg ON true
    LEFT JOIN LATERAL (
      SELECT SUM((r->>'quantity')::numeric) AS tokens
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(pc.response->'reported') = 'array' THEN pc.response->'reported' ELSE '[]'::jsonb END) r
      WHERE jsonb_typeof(r) = 'object' AND r->>'name' ILIKE '%thinking%' AND jsonb_typeof(r->'quantity') = 'number'
    ) th ON true
    GROUP BY 1, 2, 3, 4, 5`;

  const projects = await db.project.findMany({
    where: { OR: [{ id: frame }, { episodeId: id, kind: 'EPISODE_STORY' }] },
    select: { id: true, title: true, episodeCandidate: { select: { candidateKey: true, title: true } } },
  });
  const projectOf = new Map(projects.map((p) => [p.id, p]));

  const lines = new Map<string, Group>();
  const thinking = new Map<string, { tokens: number | null; expected: number | null }>();
  for (const row of groups) {
    const stage = row.gate ? judgeStage(row.gate as JudgeGate) : (row.job_type ?? row.task ?? row.operation);
    const key = `${row.project_id}\u0000${stage}`;
    const g = lines.get(key) ?? { projectId: row.project_id, stage, calls: 0, actualMicros: 0, estimatedMicros: 0, unpriced: 0, thinking: null };
    g.calls += row.calls;
    g.actualMicros += usdToMicros(Number(row.actual));
    g.estimatedMicros += usdToMicros(Number(row.estimated));
    g.unpriced += row.unpriced;
    if (row.thinking !== null) g.thinking = (g.thinking ?? 0) + Number(row.thinking);
    lines.set(key, g);
    const t = thinking.get(stage) ?? { tokens: null, expected: null };
    if (row.thinking !== null) t.tokens = (t.tokens ?? 0) + Number(row.thinking);
    if (row.expected_thinking !== null) t.expected = (t.expected ?? 0) + Number(row.expected_thinking);
    thinking.set(stage, t);
  }

  const estimates = settings.estimates;
  const costLines: EpisodeCostLine[] = [...lines.values()].map((g) => {
    const isFrame = g.projectId === frame;
    const project = projectOf.get(g.projectId);
    const candidate = project?.episodeCandidate ?? null;
    const expected = estimates ? (isFrame ? estimates.perEpisode : estimates.perStory)[g.stage] : undefined;
    return {
      scope: isFrame ? 'frame' : 'story',
      projectId: g.projectId,
      candidateKey: isFrame ? null : (candidate?.candidateKey ?? null),
      label: isFrame ? FRAME_LABEL : candidate ? `${candidate.candidateKey}: ${candidate.title}` : (project?.title ?? g.projectId),
      stage: g.stage,
      calls: g.calls,
      actualUsd: microsToUsd(g.actualMicros),
      estimatedUsd: microsToUsd(g.estimatedMicros),
      unpricedCalls: g.unpriced,
      expectedUsd: expected ?? null,
      thinkingTokens: g.thinking,
    };
  });
  costLines.sort(compareLines);

  const jobs = await db.$queryRaw<{ type: string; jobs: number; ms: string }[]>`
    SELECT j.type::text AS type, COUNT(*)::int AS jobs, ROUND(SUM(EXTRACT(EPOCH FROM (j.completed_at - j.started_at)) * 1000))::text AS ms
    FROM jobs j
    WHERE (j.project_id = ${frame}::uuid OR j.project_id IN (SELECT p.id FROM projects p WHERE p.episode_id = ${id}::uuid AND p.kind = 'EPISODE_STORY'))
      AND j.started_at IS NOT NULL AND j.completed_at IS NOT NULL
    GROUP BY 1`;
  const productionTime = jobs.map((j) => ({ stage: j.type, jobs: j.jobs, seconds: Number(j.ms) / 1000 })).sort((a, b) => compareStages(a.stage, b.stage));

  const budget = await episodeBudget(db, id);
  const sum = (f: (l: EpisodeCostLine) => number) => microsToUsd(costLines.reduce((n, l) => n + usdToMicros(f(l)), 0));
  const expectedTotal = estimates ? microsToUsd(episode.storiesTarget * sumMicros(Object.values(estimates.perStory)) + sumMicros(Object.values(estimates.perEpisode))) : null;

  return {
    episodeId: id,
    pilot: settings.pilot,
    storiesTarget: episode.storiesTarget,
    lines: costLines,
    totals: {
      calls: costLines.reduce((n, l) => n + l.calls, 0),
      actualUsd: sum((l) => l.actualUsd),
      estimatedUsd: sum((l) => l.estimatedUsd),
      unpricedCalls: costLines.reduce((n, l) => n + l.unpricedCalls, 0),
      expectedUsd: expectedTotal,
    },
    budget: { episodeCapUsd: budget.episodeCapUsd, storyCapUsd: budget.storyCapUsd, grantsUsd: budget.grantsUsd, committedUsd: budget.committedUsd, headroomUsd: budget.headroomUsd },
    thinking: [...thinking]
      .flatMap(([stage, t]) => (t.tokens === null ? [] : [{ stage, tokens: t.tokens, expectedTokens: t.expected }]))
      .sort((a, b) => compareStages(a.stage, b.stage)),
    productionTime,
    generatedAt: new Date().toISOString(),
    frozenAt: null,
  };
}

/**
 * The report frozen into episodes.settings.finalCost, keeping every other settings key, and returned. The Director
 * calls it when the episode is published, and only a PUBLISHED episode is frozen: a freeze is for good, and one made
 * earlier would leave out what the episode spends afterwards. Idempotent: once frozen, the stored report is returned
 * unchanged; of two calls at once, one freezes and both return that one report. The report and every message name
 * the episode row's own id, so an id passed in capitals freezes, and finds, the same report. It fails with:
 *   - NotFoundError: there is no such episode;
 *   - ConflictError "The cost report of episode <id> is frozen when the episode is published: it is <STATUS>";
 *   - Error "settings.finalCost of episode <id> holds the cost report of episode <other id>": a stored report that
 *     names another episode is never taken as this one's, and is not overwritten;
 *   - Error "The cost report of episode <id> could not be frozen: …": its settings are not an object, or
 *     settings.finalCost holds an object that is not a cost report;
 *   - whatever episodeCostReport fails with (an unreadable budget grant, see budget.ts).
 */
export async function freezeCostReport(db: Db, episodeId: string): Promise<EpisodeCostReport> {
  const before = await db.episode.findUnique({ where: { id: episodeId }, select: { id: true, status: true, settings: true } });
  if (!before) throw new NotFoundError('Episode', episodeId);
  // The row's own id from here on: the stored report names it, whatever case the caller wrote the id in.
  const id = before.id;
  const frozen = frozenCostReport(before.settings, id);
  if (frozen) return frozen;
  if (before.status !== 'PUBLISHED') throw notPublished(id, before.status);
  const report = await episodeCostReport(db, id);
  const final: EpisodeCostReport = { ...report, frozenAt: new Date().toISOString() };
  // One statement decides who freezes: it writes only while the episode is published and holds no report yet.
  const written = await db.$queryRaw<{ id: string }[]>`
    UPDATE episodes
    SET settings = jsonb_set(settings, '{finalCost}', ${JSON.stringify(final)}::jsonb, true), updated_at = now()
    WHERE id = ${id}::uuid AND status = 'PUBLISHED' AND jsonb_typeof(settings) = 'object' AND jsonb_typeof(settings->'finalCost') IS DISTINCT FROM 'object'
    RETURNING id::text AS id`;
  if (written.length) return final;
  // Nothing was written: another call froze the report first (return that one), or the episode changed under this call.
  const after = await db.episode.findUnique({ where: { id }, select: { status: true, settings: true } });
  if (!after) throw new NotFoundError('Episode', id);
  const stored = frozenCostReport(after.settings, id);
  if (stored) return stored;
  if (after.status !== 'PUBLISHED') throw notPublished(id, after.status);
  throw new Error(`The cost report of episode ${id} could not be frozen: its settings are not an object, or settings.finalCost holds something that is not a cost report`);
}

/**
 * The report frozen in an episode's settings (settings.finalCost), or null when it has not been frozen. A stored
 * report that names another episode is never taken as this one's; it is an error: "settings.finalCost of episode
 * <id> holds the cost report of episode <other id>". The stored report names the episode row's own id, so pass that
 * (freezeCostReport does); two spellings of one uuid that differ only in case are the same episode.
 */
export function frozenCostReport(settings: unknown, episodeId: string): EpisodeCostReport | null {
  if (!isObject(settings)) return null;
  const report = settings.finalCost;
  if (!isObject(report) || typeof report.episodeId !== 'string' || typeof report.frozenAt !== 'string' || !Array.isArray(report.lines)) return null;
  if (report.episodeId.toLowerCase() !== episodeId.toLowerCase()) throw new Error(`settings.finalCost of episode ${episodeId} holds the cost report of episode ${report.episodeId}`);
  return report as unknown as EpisodeCostReport;
}

// ── Internals ────────────────────────────────────────────────────────────────

interface GroupRow {
  project_id: string;
  gate: string | null;
  job_type: string | null;
  task: string | null;
  operation: string;
  calls: number;
  actual: string;
  estimated: string;
  unpriced: number;
  thinking: string | null;
  expected_thinking: string | null;
}

interface Group {
  projectId: string;
  stage: string;
  calls: number;
  actualMicros: number;
  estimatedMicros: number;
  unpriced: number;
  thinking: number | null;
}

const notPublished = (episodeId: string, status: string) => new ConflictError(`The cost report of episode ${episodeId} is frozen when the episode is published: it is ${status}`);

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const sumMicros = (values: readonly number[]) => values.reduce((n, v) => n + usdToMicros(v), 0);

/** The settings the report reads (the pilot flag and the estimates), read leniently: a report never fails on them. */
function readSettings(raw: unknown): { pilot: boolean; estimates: EpisodeSettings['estimates'] } {
  const object = isObject(raw) ? raw : {};
  const estimates = EpisodeSettings.pick({ estimates: true }).safeParse(object);
  return { pilot: object.pilot === true, estimates: estimates.success ? estimates.data.estimates : null };
}

const JUDGE_STAGES: readonly string[] = JUDGE_GATES.map(judgeStage);

/** Stages in production order: job types as the pipeline lists them, then the Judge's gates, then tasks by name. */
function compareStages(a: string, b: string): number {
  const rank = (s: string): [number, number] => {
    const job = (JOB_TYPES as readonly string[]).indexOf(s);
    if (job >= 0) return [0, job];
    const gate = JUDGE_STAGES.indexOf(s);
    return gate >= 0 ? [1, gate] : [2, 0];
  };
  const [ra, rb] = [rank(a), rank(b)];
  return ra[0] - rb[0] || ra[1] - rb[1] || (a < b ? -1 : a > b ? 1 : 0);
}

/** Stories by candidate key (natural order; a story with no candidate after them, by label), then the frame; each by stage. */
function compareLines(a: EpisodeCostLine, b: EpisodeCostLine): number {
  if (a.scope !== b.scope) return a.scope === 'story' ? -1 : 1;
  if (a.projectId !== b.projectId) {
    if (a.candidateKey && b.candidateKey) return compareCandidateKeys(a.candidateKey, b.candidateKey);
    if (a.candidateKey || b.candidateKey) return a.candidateKey ? -1 : 1;
    return a.label < b.label ? -1 : a.label > b.label ? 1 : a.projectId < b.projectId ? -1 : 1;
  }
  return compareStages(a.stage, b.stage);
}
