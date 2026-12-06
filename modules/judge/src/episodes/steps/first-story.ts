import { ConflictError, EVENT } from '@docengine/pipeline';
import { budgetCheck, renderMaxCostUsd, stepEstimateUsd } from '../../budget.ts';
import { episodeBudget } from '../budget.ts';
import { DIRECTOR_ACTOR, startRefusal, type Applied, type CandidateSnap, type Decision, type DirectorCtx, type EpisodeSnapshot } from '../director-ctx.ts';
import { renderRoom } from '../fix-routes.ts';
import { EPISODE_RENDER_ACCEPTED, cannotStartHold, resumedFor } from './common.ts';
import { scriptsMissingHold } from './runtime-actions.ts';

/**
 * "Make one story first" (PILOT-SAFE-1, SW-040). The owner's words (2026-12-06): "I wanna get the system as perfect as
 * possible before wasting 100$ on a full video". An episode started with the option (episodes.one_story_first, chosen
 * at Gate 1's Start) makes its first story alone, and stops twice for its owner before anything is spent on the others:
 *
 * - the first story is the first by the pitch's stored rank (the order Gate 1 lists them in, the owner's "first" picks
 *   first): the one the Director commissions first on any episode. While the option waits (no "Make the rest" yet) the
 *   episode tells one story: COMMISSIONING commissions that one alone, a replacement takes its place, and nothing of the
 *   others is researched. Their caps are not committed: a story's cap is committed when it is commissioned (canCommit),
 *   so the others' are committed when the owner releases them, each checked against the episode's cap as always;
 * - Stop 1, "Read story 1's script" (hold kind first-script): once the Judge passed its script (SCRIPT_APPROVED), before
 *   anything is voiced. "Looks good" (CONTINUE) lets its Autopilot take it on past the episode's waits
 *   (first_story_project_id: autopilot memberHold): voice, storyboard, render; "Change this" (CHANGE, the owner's
 *   words) revises its script with their words as the brief, the Judge checks the revision, and the stop comes back;
 * - Stop 2, "Watch story 1" (hold kind first-watch): once the Judge passed its render and its Autopilot gave it to the
 *   episode. "Make the rest" (CONTINUE: rest_started_at) lets the episode tell all its stories: SCRIPTING sends it back to
 *   COMMISSIONING for the others, and it goes on as any other; "Fix this" (CHANGE) renders story 1 again with the
 *   owner's words as its fixes (the visual fix path), and the stop comes back once the Judge passes the render.
 *
 * "Stop the episode" is the episode's cancel. The stops are answered through EpisodeService.resume (captured as
 * FIRST_STORY_SCRIPT and FIRST_STORY_WATCH decisions); a CHANGE's words are kept as an episode note the other stories'
 * briefs carry.
 */

export const FIRST_SCRIPT = 'first-script';
export const FIRST_WATCH = 'first-watch';

/** The option is on and the owner has not yet tapped "Make the rest". */
export const firstStoryPending = (e: Pick<EpisodeSnapshot['episode'], 'oneStoryFirst' | 'restStartedAt'>): boolean => !!e.oneStoryFirst && !e.restStartedAt;

/** How many stories the episode tells now: one while the option waits, else its target. */
export const storiesTargetNow = (snap: Pick<EpisodeSnapshot, 'episode'>): number => (firstStoryPending(snap.episode) ? 1 : snap.episode.storiesTarget);

/**
 * Whether a commission fills a slot again (a replacement) under the option: the slots opened so far (one while it
 * waits, then the episode's target) are each filled once by a first commission; any other is a replacement.
 */
export const firstStoryReplacement = (snap: Pick<EpisodeSnapshot, 'episode'>): boolean => (snap.episode.firstCommissions ?? 0) >= storiesTargetNow(snap);

/** What the stops read of story 1 (null: the option does not wait, or no story is in the episode yet). */
export interface FirstStoryLoad {
  projectId: string;
  /** Its approved script, and the Judge's SCRIPT pass on it (judgementId null: a person approved it). */
  script: { id: string; version: number; judgementId: string | null } | null;
  /** Its newest render the Judge passed (or the owner kept) that its Autopilot gave the episode. */
  render: { id: string; storyboardId: string; storyboardVersion: number; judgementId: string } | null;
  /** When its script was last asked to be revised (null: never). */
  revisedAt: Date | null;
  /** When it was last asked to be rendered (its newest render; null: never). */
  renderedAt: Date | null;
}

export type FirstStoryAction =
  | { kind: 'FIRST_REVISE'; projectId: string; candidateKey: string; baseVersion: number; words: string }
  | { kind: 'FIRST_RENDER_AGAIN'; projectId: string; candidateKey: string; storyboardId: string; storyboardVersion: number; words: string };

/** Story 1 while the option waits: the one story in the episode (the first by rank, should there be more). */
function firstLive(live: readonly CandidateSnap[]): CandidateSnap | null {
  return [...live].sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key, undefined, { numeric: true }))[0] ?? null;
}

export async function loadFirstStory(ctx: DirectorCtx, snap: EpisodeSnapshot, live: readonly CandidateSnap[]): Promise<FirstStoryLoad | null> {
  if (!firstStoryPending(snap.episode)) return null;
  const c = firstLive(live);
  if (!c?.projectId) return null;
  const projectId = c.projectId;
  const { db } = ctx;
  const script = await db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
  const pass = script ? await db.judgement.findFirst({ where: { projectId, gate: 'SCRIPT', artifactId: script.id, advisory: false, verdict: 'PASS' }, orderBy: { createdAt: 'desc' }, select: { id: true } }) : null;
  const revised = await db.projectEvent.findFirst({ where: { projectId, type: EVENT.SCRIPT_REVISION_REQUESTED }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  const newest = await db.animationRender.findFirst({ where: { projectId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { createdAt: true } });
  const done = await db.animationRender.findFirst({
    where: { projectId, status: 'SUCCEEDED', assetId: { not: null }, storyboard: { status: 'APPROVED' } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, storyboardId: true, storyboard: { select: { version: true } } },
  });
  let render: FirstStoryLoad['render'] = null;
  if (done) {
    // As PRODUCING marks a segment (segmentMarks): the Judge's ANIMATION pass the Autopilot gave the episode, or a render
    // the owner kept as it is (EPISODE_RENDER_ACCEPTED).
    const kept = await db.projectEvent.findMany({ where: { projectId: snap.episode.frameProjectId, type: EPISODE_RENDER_ACCEPTED }, select: { data: true } });
    const accepted = kept.map((k) => (k.data as { judgementId?: unknown } | null)?.judgementId).filter((id): id is string => typeof id === 'string');
    const judgements = await db.judgement.findMany({ where: { projectId, gate: 'ANIMATION', advisory: false, artifactId: done.id, OR: [{ verdict: 'PASS' }, ...(accepted.length ? [{ id: { in: accepted } }] : [])] }, select: { id: true } });
    const passes = judgements.length
      ? await db.projectEvent.findMany({ where: { projectId, type: EVENT.AUTOPILOT_ACTION, AND: [{ data: { path: ['action'], equals: 'APPROVED' } }, { data: { path: ['segment'], equals: true } }] }, select: { data: true } })
      : [];
    const given = new Set([...passes.map((p) => (p.data as { judgementId?: unknown } | null)?.judgementId).filter((id): id is string => typeof id === 'string'), ...accepted]);
    const j = judgements.find((x) => given.has(x.id));
    if (j) render = { id: done.id, storyboardId: done.storyboardId, storyboardVersion: done.storyboard.version, judgementId: j.id };
  }
  return { projectId, script: script ? { id: script.id, version: script.version, judgementId: pass?.id ?? null } : null, render, revisedAt: revised?.createdAt ?? null, renderedAt: newest?.createdAt ?? null };
}

const quotedTitle = (c: CandidateSnap) => `${c.key} "${c.title.length > 60 ? `${c.title.slice(0, 59)}…` : c.title}"`;

/** Stop 1's key: story 1 and the Judge's pass on the script read (its script, when a person approved it). */
export const firstScriptKey = (projectId: string, passId: string) => `${FIRST_SCRIPT}:${projectId}:${passId}`;
/** Stop 2's key: story 1 and the pass on the render watched. */
export const firstWatchKey = (projectId: string, judgementId: string) => `${FIRST_WATCH}:${projectId}:${judgementId}`;

/**
 * SCRIPTING while the option waits (null: it does not): story 1 is written, read by the owner (Stop 1), made, and
 * watched (Stop 2). A CHANGE is acted on once (a revision or a render asked for since it).
 */
export function decideFirstStory(snap: EpisodeSnapshot, live: readonly CandidateSnap[], x: FirstStoryLoad | null): Decision<FirstStoryAction> | null {
  if (!firstStoryPending(snap.episode)) return null;
  const c = firstLive(live);
  const m = c ? snap.members.find((p) => p.projectId === c.projectId) : undefined;
  if (!c || !m || !x || x.projectId !== m.projectId) return { kind: 'wait', why: 'the first story is being written; the others wait until the owner has watched it' };
  const story = quotedTitle(c);
  if (snap.episode.firstStoryProjectId !== m.projectId) {
    if (m.status !== 'SCRIPT_APPROVED' || !m.script || !x.script) return { kind: 'wait', why: `story 1 ${story} is being written: the owner reads its script once the Judge passes it` };
    const key = firstScriptKey(m.projectId, x.script.judgementId ?? x.script.id);
    const change = resumedFor(snap, key, 'CHANGE');
    if (change) {
      if (x.revisedAt && x.revisedAt.getTime() >= change.createdAt.getTime()) return { kind: 'wait', why: `story 1 ${story}'s script is being changed as the owner asked` };
      return { kind: 'act', action: { kind: 'FIRST_REVISE', projectId: m.projectId, candidateKey: c.key, baseVersion: x.script.version, words: change.note ?? '' }, why: `the owner asked for a change to story 1 ${story}'s script` };
    }
    // "Looks good" sets first_story_project_id in the same transaction as the answer: an answer without it is not one.
    return {
      kind: 'hold',
      hold: {
        kind: 'first-script',
        code: 'first-script',
        key,
        message: `Story ${story}'s script v${x.script.version} passed the Judge: read it before anything is voiced (the other stories wait, nothing spent on them)`,
        choices: [
          { action: 'CONTINUE', label: 'Looks good: voice it, storyboard it and render it' },
          { action: 'CHANGE', label: 'Change this: revise the script as I say' },
        ],
        numbers: { scriptVersion: x.script.version },
      },
    };
  }
  if (!x.render) return { kind: 'wait', why: `story 1 ${story} is being voiced, storyboarded and rendered: the owner watches it once the Judge passes its render` };
  const key = firstWatchKey(m.projectId, x.render.judgementId);
  const change = resumedFor(snap, key, 'CHANGE');
  if (change) {
    if (x.renderedAt && x.renderedAt.getTime() > change.createdAt.getTime()) return { kind: 'wait', why: `story 1 ${story} is being rendered again with the owner's fixes` };
    return {
      kind: 'act',
      action: { kind: 'FIRST_RENDER_AGAIN', projectId: m.projectId, candidateKey: c.key, storyboardId: x.render.storyboardId, storyboardVersion: x.render.storyboardVersion, words: change.note ?? '' },
      why: `the owner asked for a fix to story 1 ${story}`,
    };
  }
  return {
    kind: 'hold',
    hold: {
      kind: 'first-watch',
      code: 'first-watch',
      key,
      message: `Story ${story} is finished and passed the Judge: watch it before the other stories are made`,
      choices: [
        { action: 'CONTINUE', label: 'Make the rest: start the other stories' },
        { action: 'CHANGE', label: 'Fix this: render it again as I say' },
      ],
    },
  };
}

/** The owner's words as a script brief (ReviseScriptInput's brief: at least a sentence). */
export const ownerScriptBrief = (words: string) =>
  `The owner read this script before it was voiced and asked for this change, in their words: "${words.trim().slice(0, 1500)}". Rewrite the script so it does what they asked. Keep every claim backed by the research, and keep the hook and the payoff.`;

async function applyRevise(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<FirstStoryAction, { kind: 'FIRST_REVISE' }>): Promise<Applied> {
  const scripts = ctx.deps.scripts;
  if (!scripts) return { hold: scriptsMissingHold(`revise ${a.candidateKey}'s script as the owner asked`) };
  const refused = await startRefusal(ctx.db, a.projectId);
  if (refused) return { hold: cannotStartHold(refused, `the change to ${a.candidateKey}'s script`) };
  const member = (await episodeBudget(ctx.db, snap.episode.id)).members.find((x) => x.projectId === a.projectId);
  const estimateUsd = await stepEstimateUsd(ctx.db, a.projectId, 'SCRIPT');
  const budget = budgetCheck(member?.spentUsd ?? 0, estimateUsd, member?.capUsd ?? snap.episode.storyCapUsd, `Changing ${a.candidateKey}'s script`, "the episode's cap per story");
  const cannot = (why: string): Applied => ({
    // A hold of its own kind (config, as a step that cannot start): the page shows it as a hold, not as the stop.
    hold: {
      kind: 'config',
      code: 'first-refused',
      key: `first-script-refused:${a.projectId}:${a.baseVersion}`,
      message: `Story ${a.candidateKey}'s script cannot be changed from here: ${why}. Change it on the story's script page; the first story's script comes back to you once the Judge passes it`,
      choices: [{ action: 'CONTINUE', label: 'Go on: I changed it on its page' }],
    },
  });
  if (!budget.ok) return cannot(budget.reason ?? "the story's budget does not cover it");
  try {
    await scripts.reviseScript(a.projectId, { baseVersion: a.baseVersion, brief: ownerScriptBrief(a.words) }, DIRECTOR_ACTOR);
  } catch (err) {
    if (err instanceof ConflictError) return cannot(err.message);
    throw err;
  }
  ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId, baseVersion: a.baseVersion }, "the Director asked for story 1's script to be changed as the owner said");
  return 'did';
}

async function applyRenderAgain(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<FirstStoryAction, { kind: 'FIRST_RENDER_AGAIN' }>): Promise<Applied> {
  const fixes = ctx.deps.fixes;
  if (!fixes) return { hold: scriptsMissingHold(`render ${a.candidateKey} again as the owner asked`) };
  const storyboard = { id: a.storyboardId, version: a.storyboardVersion };
  const key = `first-watch-refused:${a.projectId}:${a.storyboardId}`;
  const held = (why: string): Applied => ({
    hold: {
      kind: 'config',
      code: 'first-refused',
      key,
      message: `Story ${a.candidateKey} cannot be rendered again from here: ${why}. Fix it on the story's storyboard page; the first story comes back to you once the Judge passes its render`,
      choices: [{ action: 'CONTINUE', label: 'Go on: I fixed it on its page' }],
    },
  });
  // The owner asked for this once: where it cannot be done (its storyboard cannot be priced or read, the renderer
  // refuses it), they are told so in the hold above, never left with a Director that fails on every look.
  try {
    return await renderAgainNow(ctx, snap, a, storyboard, held, fixes);
  } catch (err) {
    ctx.logger.warn({ err, episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId }, "story 1 cannot be rendered again as the owner asked");
    return held(err instanceof Error ? err.message.replace(/\.$/, '') : String(err));
  }
}

async function renderAgainNow(
  ctx: DirectorCtx,
  snap: EpisodeSnapshot,
  a: Extract<FirstStoryAction, { kind: 'FIRST_RENDER_AGAIN' }>,
  storyboard: { id: string; version: number },
  held: (why: string) => Applied,
  fixes: NonNullable<DirectorCtx['deps']['fixes']>,
): Promise<Applied> {
  return ctx.db.$transaction(
    async (tx): Promise<Applied> => {
      const [turn] = await tx.$queryRaw<{ free: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`episode-render:${ctx.episodeId}`}, 0)) AS free`;
      if (!turn?.free) return { wait: `${a.candidateKey} waits its turn to render again` };
      const running = await tx.job.findFirst({ where: { type: 'ANIMATION_RENDER', status: { in: ['QUEUED', 'RUNNING'] }, project: { episodeId: ctx.episodeId, kind: 'EPISODE_STORY' } }, select: { id: true } });
      if (running) return { wait: `${a.candidateKey} waits its turn to render again (a render is running)` };
      const room = await renderRoom(tx, ctx, snap, a.projectId, storyboard);
      if (room.blocked) return held(room.blocked);
      if (room.totalUsd === null) return held('its storyboard cannot be priced');
      const allowed = Math.min(room.ceilingUsd, room.remainingUsd);
      if (room.totalUsd > allowed) return held(`the render (about $${room.totalUsd.toFixed(2)}) is over what the story may spend on it ($${allowed.toFixed(2)})`);
      const words = a.words.trim().slice(0, 500);
      await fixes.animation.render(a.projectId, { storyboardId: storyboard.id, version: storyboard.version, confirm: true, maxCostUsd: renderMaxCostUsd(allowed, room.totalUsd) }, DIRECTOR_ACTOR, { fixes: { '*': [`The owner watched this story and asked: ${words}`] } });
      ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId }, 'the Director asked for story 1 to be rendered again as the owner said');
      return 'did';
    },
    { maxWait: 20_000, timeout: 60_000 },
  );
}

export async function applyFirstStory(ctx: DirectorCtx, snap: EpisodeSnapshot, action: FirstStoryAction): Promise<Applied> {
  return action.kind === 'FIRST_REVISE' ? applyRevise(ctx, snap, action) : applyRenderAgain(ctx, snap, action);
}
