import { randomUUID } from 'node:crypto';
import type { Database, Prisma } from '@docengine/database';
import { EVENT } from '../../packages/pipeline/src/index.ts';
import { committedUsd, type EpisodeDirector } from '../../modules/judge/src/index.ts';
import { researched, scriptApproved, scriptCommission, storyOf, type Gate1Episode } from './episode-director.ts';

/**
 * Fixtures for the Director's production steps (A5b2): what the Autopilot, the voice engine, the renderer and the frame
 * render leave on an episode's projects, written by hand so the Director's own steps run on a real database with
 * nothing paid: the stories commissioned, researched, accepted and scripted (ORDERING); a story narrated
 * (VOICE_COMPLETE with an approved, complete narration); a story's render passed by the Judge and recorded by the
 * Autopilot as its segment (the segment pass); the frame's script under review (at L0), or approved for an order and
 * narrated; the frame render's job settled. Test text throughout.
 */

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const uid = () => randomUUID().slice(0, 8);

/** The candidates of the episode with a story project, by key. */
export async function storiesOf(db: Database, episodeId: string): Promise<Record<string, string>> {
  const rows = await db.episodeCandidate.findMany({ where: { episodeId, projectId: { not: null } }, orderBy: { candidateKey: 'asc' } });
  return Object.fromEntries(rows.map((c) => [c.candidateKey, c.projectId!]));
}

/** Cancels every queued job of the episode's story projects (a test runs no job; the Director's facts are written by hand). */
export async function cancelQueued(db: Database, episodeId: string): Promise<void> {
  await db.job.updateMany({ where: { project: { episodeId, kind: 'EPISODE_STORY' }, status: 'QUEUED' }, data: { status: 'CANCELLED' } });
}

/**
 * From Gate 1 to SCRIPTING's end: the Director commissions the stories, each is researched and accepted (`scores` by
 * key, default 8.6), then its script approved at `sec` (by key, default 330 s). The next advance writes the order.
 */
export async function scriptedEpisode(db: Database, director: Pick<EpisodeDirector, 'advance'>, ep: Pick<Gate1Episode, 'episodeId'>, o: { sec?: Record<string, number>; scores?: Record<string, number> } = {}): Promise<Record<string, string>> {
  await director.advance(ep.episodeId, 'test');
  const stories = await storiesOf(db, ep.episodeId);
  for (const [key, p] of Object.entries(stories)) {
    await researched(db, p);
    await scriptCommission(db, p, 'ACCEPTED', o.scores?.[key] !== undefined ? { score: o.scores[key] } : {});
  }
  await director.advance(ep.episodeId, 'test');
  for (const [key, p] of Object.entries(stories)) await scriptApproved(db, p, { estimatedSec: o.sec?.[key] ?? 330 });
  await cancelQueued(db, ep.episodeId);
  return stories;
}

async function languageVersionOf(db: Database, projectId: string): Promise<string> {
  const found = await db.languageVersion.findFirst({ where: { projectId }, select: { id: true } });
  return found?.id ?? (await db.languageVersion.create({ data: { projectId, language: 'en' } })).id;
}

/** A voice profile for the narrations written by hand. */
export async function voiceProfile(db: Database): Promise<string> {
  return (await db.voiceProfile.create({ data: { name: `production-test-voice-${uid()}`, version: 1, provider: 'mock', voiceId: 'mock-voice', modelId: 'mock-voice-model', language: 'en', outputFormat: 'mp3', config: {} } })).id;
}

/** The project's newest approved script narrated (an approved, complete assembly of `ms`), the project VOICE_COMPLETE. */
export async function narrated(db: Database, projectId: string, ms: number, profileId: string): Promise<string> {
  const script = await db.script.findFirstOrThrow({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const languageVersionId = await languageVersionOf(db, projectId);
  const number = (await db.voiceRun.count({ where: { projectId } })) + 1;
  const run = await db.voiceRun.create({ data: { projectId, languageVersionId, scriptId: script.id, profileId, number, kind: 'FULL', scope: { kind: 'FULL' }, strategy: 'RESTRAINED', settings: {} } });
  // All at once and with its VOICE approval, as the product writes it: an Autopilot that looks at the story between two
  // of these writes, or finds no approval, holds it with "no-narration" (KI-984: 3 of 60 runs of the Director's test).
  return db.$transaction(async (tx) => {
    const assembly = await tx.voiceAssembly.create({ data: { runId: run.id, projectId, scriptId: script.id, profileId, version: number, status: 'APPROVED', entries: [], timeline: [], totalDurationMs: ms, complete: true, qa: {} } });
    await tx.approval.create({ data: { projectId, gate: 'VOICE', decision: 'APPROVED', projectStatus: 'VOICE_REVIEW', voiceAssemblyId: assembly.id, decidedBy: 'judge' } });
    await tx.project.update({ where: { id: projectId }, data: { status: 'VOICE_COMPLETE', statusChangedAt: new Date() } });
    return assembly.id;
  });
}

/**
 * A finished member render of the story: storyboard approved, render SUCCEEDED with its MP4 (no Judge yet). `asPreview`:
 * its storyboard planned and approved as a preview on the whole recording, as the pilot's story 1 was (KI-992): it is
 * stored PARTIAL, and its project stays where its narration left it (VOICE_COMPLETE).
 */
export async function rendered(db: Database, projectId: string, o: { durationMs?: number; asPreview?: boolean } = {}): Promise<{ renderId: string; assetId: string; storyboardId: string }> {
  const durationMs = o.durationMs ?? 300_000;
  const script = await db.script.findFirstOrThrow({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const assembly = await db.voiceAssembly.findFirst({ where: { scriptId: script.id, status: 'APPROVED' }, orderBy: { createdAt: 'desc' } });
  const version = (await db.storyboard.count({ where: { projectId } })) + 1;
  await db.storyboard.updateMany({ where: { projectId, status: 'APPROVED' }, data: { status: 'SUPERSEDED' } });
  const timed = { voiceAssemblyId: assembly?.id ?? null, ...(o.asPreview ? { scope: 'PARTIAL' as const, voiceRunId: assembly?.runId ?? null } : {}) };
  const board = await db.storyboard.create({ data: { projectId, scriptId: script.id, version, status: 'APPROVED', ...timed, shotCount: 1 } });
  const assetId = randomUUID();
  await db.mediaAsset.create({ data: { id: assetId, projectId, kind: 'VIDEO_CLIP', storageKey: `test/${projectId}/${assetId}.mp4`, mimeType: 'video/mp4', durationMs, provider: 'animation-render', isMock: true } });
  const render = await db.animationRender.create({ data: { projectId, storyboardId: board.id, storyboardVersion: version, voiceAssemblyId: assembly?.id ?? null, status: 'SUCCEEDED', report: json({ variant: 'EPISODE_MEMBER', narrationOffsetMs: 400, durationMs }), assetId, maxCostUsd: 0, checksPassed: true, finishedAt: new Date() } });
  if (!o.asPreview) await db.project.update({ where: { id: projectId }, data: { status: 'STORYBOARD_APPROVED', statusChangedAt: new Date() } });
  return { renderId: render.id, assetId, storyboardId: board.id };
}

/** The Judge passed the render at the ANIMATION gate, and the Autopilot recorded it as the story's segment (§6.5). */
export async function segmentPassed(db: Database, projectId: string, renderId: string): Promise<string> {
  const j = await db.judgement.create({ data: { projectId, gate: 'ANIMATION', artifactKind: 'animation_render', artifactId: renderId, artifactVersion: 1, verdict: 'PASS', summary: 'The render holds (test).', score: 8.2, rubricVersion: 'animation-test', rubric: json({}), autonomyLevel: 'L1', advisory: false } });
  await db.projectEvent.create({ data: { projectId, type: EVENT.AUTOPILOT_ACTION, message: 'Judge passed the render: the story segment is ready for its episode (test)', data: json({ action: 'APPROVED', gate: 'ANIMATION', judgementId: j.id, status: 'STORYBOARD_APPROVED', level: 'L1', segment: true }) } });
  return j.id;
}

/** A story rendered and its render passed as its segment: rendered then segmentPassed. */
export async function renderPassed(db: Database, projectId: string, o: { durationMs?: number } = {}): Promise<{ renderId: string; assetId: string }> {
  const r = await rendered(db, projectId, o);
  await segmentPassed(db, projectId, r.renderId);
  return r;
}

/**
 * The frame's script for order v`orderVersion` written (its SCRIPT job SUCCEEDED), as a new version at `status`. Its
 * content.episode names the order's parts and stories.
 */
async function frameScript(db: Database, episodeId: string, orderVersion: number, status: 'IN_REVIEW' | 'APPROVED', sec: number): Promise<{ frame: string; scriptId: string }> {
  const e = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
  const frame = e.frameProjectId;
  await db.job.updateMany({ where: { projectId: frame, type: 'SCRIPT', status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
  const segments = await db.episodeSegment.findMany({ where: { episodeId, orderVersion }, orderBy: { position: 'asc' } });
  const connective = segments.filter((s) => s.role !== 'STORY');
  const stories = [];
  for (const s of segments.filter((x) => x.role === 'STORY')) {
    const script = await db.script.findFirstOrThrow({ where: { projectId: s.storyProjectId!, status: 'APPROVED' }, orderBy: { version: 'desc' } });
    const voice = await db.voiceAssembly.findFirst({ where: { scriptId: script.id, status: 'APPROVED' }, orderBy: { createdAt: 'desc' } });
    stories.push({ key: s.segmentKey, projectId: s.storyProjectId!, scriptId: script.id, scriptVersion: script.version, voiceAssemblyId: voice?.id ?? null, cited: [], payoff: [] });
  }
  const meta = { episodeId, orderVersion, parts: connective.map((s, i) => ({ seq: i + 1, key: s.segmentKey, words: { min: 10, max: 120, target: 60 }, ahead: [] })), stories, ownWords: [] };
  const version = (await db.script.count({ where: { projectId: frame } })) + 1;
  if (status === 'APPROVED') await db.script.updateMany({ where: { projectId: frame, status: 'APPROVED' }, data: { status: 'SUPERSEDED' } });
  const script = await db.script.create({ data: { projectId: frame, version, status, title: 'The frame (test)', estimatedDurationSec: sec, qualityPassed: true, content: json({ engineVersion: 1, episode: meta }) } });
  return { frame, scriptId: script.id };
}

/**
 * The frame's script for order v`orderVersion` written by its SCRIPT job and under review (L0-FRAME): the frame at
 * SCRIPT_REVIEW with the version IN_REVIEW, its checks passed, as the job leaves it when nothing judges it (at L0).
 */
export async function frameScriptWritten(db: Database, episodeId: string, orderVersion: number, sec = 160): Promise<{ scriptId: string }> {
  const { frame, scriptId } = await frameScript(db, episodeId, orderVersion, 'IN_REVIEW', sec);
  await db.project.update({ where: { id: frame }, data: { status: 'SCRIPT_REVIEW', statusChangedAt: new Date() } });
  return { scriptId };
}

/**
 * The frame's script for order v`orderVersion` written (its SCRIPT job SUCCEEDED), approved and narrated (`ms`): the
 * frame at VOICE_COMPLETE, as the Autopilot leaves it. Its content.episode names the order's parts and stories.
 */
export async function frameNarrated(db: Database, episodeId: string, orderVersion: number, profileId: string, ms = 160_000): Promise<{ scriptId: string; assemblyId: string }> {
  const { frame, scriptId } = await frameScript(db, episodeId, orderVersion, 'APPROVED', ms / 1000);
  const assemblyId = await narrated(db, frame, ms, profileId);
  return { scriptId, assemblyId };
}

/** The frame render of order v`orderVersion` settled: SUCCEEDED (every connective segment RENDERED) or FAILED. */
export async function frameRenderSettled(db: Database, episodeId: string, orderVersion: number, outcome: 'SUCCEEDED' | 'FAILED', error = 'The renderer stopped (test)'): Promise<string> {
  const e = await db.episode.findUniqueOrThrow({ where: { id: episodeId } });
  const job = await db.job.findFirstOrThrow({ where: { projectId: e.frameProjectId, type: 'EPISODE_FRAME_RENDER', status: { in: ['QUEUED', 'RUNNING'] }, input: { path: ['orderVersion'], equals: orderVersion } } });
  if (outcome === 'FAILED') {
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', error, completedAt: new Date() } });
    return job.id;
  }
  const segments = await db.episodeSegment.findMany({ where: { episodeId, orderVersion, role: { not: 'STORY' } } });
  for (const s of segments) {
    const assetId = randomUUID();
    await db.mediaAsset.create({ data: { id: assetId, projectId: e.frameProjectId, kind: 'VIDEO_CLIP', storageKey: `test/${e.frameProjectId}/${assetId}.mp4`, mimeType: 'video/mp4', durationMs: 10_000, provider: 'episode-frame-render', isMock: true } });
    await db.episodeSegment.update({ where: { id: s.id }, data: { status: 'RENDERED', assetId, inputHash: `frame:${s.segmentKey}:${uid()}`, durationMs: 10_000, narrationOffsetMs: 0 } });
  }
  await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
  return job.id;
}

/** Fails the test when the episode has committed more than its cap. */
export async function withinCap(db: Database, episodeId: string): Promise<void> {
  const e = await db.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { episodeCapUsd: true } });
  const committed = await committedUsd(db, episodeId);
  if (committed > Number(e.episodeCapUsd) + 1e-9) throw new Error(`The episode committed $${committed}, over its cap of $${e.episodeCapUsd}`);
}
