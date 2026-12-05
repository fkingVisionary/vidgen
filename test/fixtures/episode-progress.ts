import { randomUUID } from 'node:crypto';
import type { Database, Prisma } from '@docengine/database';
import { EPISODE_ESCALATED, EpisodeEscalatedData, holdReasonOf } from '../../packages/core/src/index.ts';
import { EPISODE_PRONUNCIATIONS_NEEDED, EPISODE_RUNTIME_CHECKED, EpisodeDirector } from '../../modules/judge/src/index.ts';
import { EVENT, ProjectService } from '../../packages/pipeline/src/index.ts';
import type { StorageProvider } from '../../packages/providers/src/index.ts';
import { researched, scriptApproved, scriptCommission, seedGate1Approved, storyOf } from './episode-director.ts';
import { seedEpisodeFrame } from './episode-frame.ts';
import { gate2Episode, type Gate2Episode } from './episode-gate2.ts';
import { frameNarrated, renderPassed, voiceProfile } from './episode-production.ts';

/**
 * V4's episode at the four stages its progress view is checked at (apps/api/src/episode-progress.int.test.ts) and shown
 * at locally (scripts/ui/episode-progress-fixture.ts): just started (the stories commissioned by the Director itself,
 * one researching); stories mid-way with one held (scripted, at its research check with the Autopilot's escalation and
 * the episode's hold over it, researching); the presenter's parts rendering (every story animated and in the order, the
 * runtime checked, two names to check); at Gate 2. What the Director, the Autopilot and the jobs record is written by
 * the Director where it runs without a model (commissioning), else by hand as they leave it. Nothing is paid.
 */

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

export interface ProgressStage {
  episodeId: string;
  frameProjectId: string;
  /** The story projects, K1 first. */
  stories: string[];
}

/** The Director's hold over a story, as DirectorCtx.escalate writes it: its EPISODE_ESCALATED event and hold_reason at the event's time. */
export async function holdOver(db: Database, episodeId: string, frameProjectId: string, key: string, title: string): Promise<void> {
  const message = `The Judge did not decide the commission of ${key} "${title}". Approve its research on the story's project to keep it, or replace it`;
  const data = EpisodeEscalatedData.parse({ episodeId, kind: 'research', code: 'judge-escalated', key: `commission-escalated:${randomUUID()}`, status: 'COMMISSIONING', message, choices: [{ action: 'CONTINUE', label: `Go on: I decide ${key} on its project` }, { action: 'REPLACE', label: `Replace ${key}`, candidateKey: key }] });
  const ev = await db.projectEvent.create({ data: { projectId: frameProjectId, type: EPISODE_ESCALATED, message: `The Director needs you (research): ${message}`, data: json(data) } });
  await db.episode.update({ where: { id: episodeId }, data: { holdReason: holdReasonOf('research', message), heldAt: ev.createdAt } });
}

/** A runtime check as the Director records it (EPISODE_RUNTIME_CHECKED on the frame). */
export async function runtimeChecked(db: Database, episodeId: string, frameProjectId: string, stage: 'ESTIMATE' | 'MEASURED' | 'FRAME', totalSec: number, stories: { key: string; sec: number }[], action = 'IN_WINDOW'): Promise<void> {
  await db.projectEvent.create({
    data: { projectId: frameProjectId, type: EPISODE_RUNTIME_CHECKED, message: `runtime ${stage} (test)`, data: json({ episodeId, key: `${stage}:1:${totalSec}`, stage, orderVersion: 1, window: { minSec: 900, maxSec: 1290 }, totalSec, stories, frameSec: 140, action, target: null }) },
  });
}

/** Just started: Gate 1 approved, the Director commissions the stories (their research queued), K1's research running. */
export async function startedStage(db: Database, o: Titles = {}): Promise<ProgressStage> {
  const ep = await seedGate1Approved(db, { stories: 3 });
  await named(db, ep.episodeId, o);
  const director = new EpisodeDirector({ db, projects: new ProjectService({ db }) });
  await director.advance(ep.episodeId, 'test');
  const stories = [await storyOf(db, ep.episodeId, 'K1'), await storyOf(db, ep.episodeId, 'K2'), await storyOf(db, ep.episodeId, 'K3')];
  const job = await db.job.findFirstOrThrow({ where: { projectId: stories[0]!, type: 'RESEARCH' } });
  await db.job.update({ where: { id: job.id }, data: { status: 'RUNNING', startedAt: new Date() } });
  return { episodeId: ep.episodeId, frameProjectId: ep.frameProjectId, stories };
}

/**
 * Mid-way with one held: K1 researched, accepted and its script approved (330 s); K2 researched with the Autopilot's
 * escalation at its research check and the episode's hold over it; K3's research running.
 */
export async function heldStage(db: Database, o: Titles = {}): Promise<ProgressStage & { heldTitle: string }> {
  const ep = await seedGate1Approved(db, { stories: 3 });
  await named(db, ep.episodeId, o);
  const director = new EpisodeDirector({ db, projects: new ProjectService({ db }) });
  await director.advance(ep.episodeId, 'test');
  const stories = [await storyOf(db, ep.episodeId, 'K1'), await storyOf(db, ep.episodeId, 'K2'), await storyOf(db, ep.episodeId, 'K3')];
  const [k1, k2, k3] = stories as [string, string, string];
  await researched(db, k1);
  await scriptCommission(db, k1, 'ACCEPTED');
  await scriptApproved(db, k1, { estimatedSec: 330 });
  await researched(db, k2);
  await db.projectEvent.create({ data: { projectId: k2, type: EVENT.AUTOPILOT_ACTION, message: 'The Judge could not decide whether to commission K2: it is yours now.', data: json({ action: 'ESCALATED', gate: 'RESEARCH', judgementId: null, status: 'RESEARCH_REVIEW', level: 'L1', code: 'judge-escalated', key: 'k2-commission' }) } });
  await db.job.updateMany({ where: { projectId: k3, type: 'RESEARCH' }, data: { status: 'RUNNING', startedAt: new Date() } });
  await db.job.updateMany({ where: { projectId: { in: [k1, k2] }, status: 'QUEUED' }, data: { status: 'CANCELLED' } });
  const heldTitle = (await db.episodeCandidate.findFirstOrThrow({ where: { episodeId: ep.episodeId, candidateKey: 'K2' } })).title;
  await holdOver(db, ep.episodeId, ep.frameProjectId, 'K2', heldTitle);
  return { episodeId: ep.episodeId, frameProjectId: ep.frameProjectId, stories, heldTitle };
}

/**
 * The presenter's parts rendering: every story animated, passed and RENDERED in order v1 (5 min each, its narration
 * 0.4 s in); the presenter narrated; its frame render running with the cold open and the introduction done; the
 * runtime checked three times; two names of story 2 to check (the Director's card on the frame).
 */
export async function frameRenderingStage(db: Database, o: Titles = {}): Promise<ProgressStage & { renders: string[]; names: string[] }> {
  const f = await seedEpisodeFrame(db, { stories: 3 });
  await named(db, f.episodeId, o);
  const profile = await voiceProfile(db);
  const renders: string[] = [];
  for (const s of f.stories) {
    const r = await renderPassed(db, s.projectId);
    renders.push(r.assetId);
    await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, orderVersion: 1, storyProjectId: s.projectId }, data: { status: 'RENDERED', assetId: r.assetId, animationRenderId: r.renderId, durationMs: 300_000, narrationOffsetMs: 400 } });
  }
  await frameNarrated(db, f.episodeId, 1, profile);
  await db.job.create({ data: { projectId: f.frameProjectId, type: 'EPISODE_FRAME_RENDER', status: 'RUNNING', phaseSeq: 1, startedAt: new Date(), input: json({ episodeId: f.episodeId, orderVersion: 1 }) } });
  for (const key of ['COLD_OPEN', 'INTRO']) {
    const assetId = randomUUID();
    await db.mediaAsset.create({ data: { id: assetId, projectId: f.frameProjectId, kind: 'VIDEO_CLIP', storageKey: `test/${assetId}.mp4`, mimeType: 'video/mp4', durationMs: 12_000, provider: 'episode-frame-render', isMock: true } });
    await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, orderVersion: 1, segmentKey: key }, data: { status: 'RENDERED', assetId, durationMs: 12_000, narrationOffsetMs: 0 } });
  }
  const keys = ['K1', 'K2', 'K3'];
  await runtimeChecked(db, f.episodeId, f.frameProjectId, 'ESTIMATE', 1060, keys.map((key) => ({ key, sec: 300 })));
  await runtimeChecked(db, f.episodeId, f.frameProjectId, 'MEASURED', 1040, keys.map((key) => ({ key, sec: 300 })));
  await runtimeChecked(db, f.episodeId, f.frameProjectId, 'FRAME', 1110, keys.map((key) => ({ key, sec: 300 })));
  const s2 = f.stories[1]!.projectId;
  const names = ['Wipperzeit', 'Diocletian'];
  const cards = [];
  for (const term of names) {
    const row = await db.voicePronunciation.create({ data: { projectId: s2, language: 'en', term, kind: 'PERSON', source: 'DETECTED' } });
    cards.push({ projectId: s2, projectTitle: 'x', role: 'STORY', language: 'en', pronunciationId: row.id, term, kind: 'PERSON', hint: null, status: 'PENDING', reason: 'unsure', suggestion: null });
  }
  await db.projectEvent.create({ data: { projectId: f.frameProjectId, type: EPISODE_PRONUNCIATIONS_NEEDED, message: '2 names (test)', data: json({ key: 'names-1', episodeId: f.episodeId, count: 2, names: cards }) } });
  return { episodeId: f.episodeId, frameProjectId: f.frameProjectId, stories: f.stories.map((s) => s.projectId), renders, names };
}

/** At Gate 2: the finished video (cut v1) ready, judged, checked and packaged (episode-gate2.ts). */
export async function gate2Stage(db: Database, storage: StorageProvider, o: Titles = {}): Promise<ProgressStage & { gate2: Gate2Episode }> {
  const g = await gate2Episode(db, storage, { theme: o.theme ?? 'Fixes that backfired', ...(o.titles ? { titles: [...o.titles] } : {}) });
  return { episodeId: g.episodeId, frameProjectId: g.frame.frameProjectId, stories: g.frame.stories.map((s) => s.projectId), gate2: g };
}

/** The episode's theme and its stories' titles (K1 first), as a local run names them for its screenshots; the fixtures' own by default. */
export interface Titles {
  theme?: string;
  titles?: readonly string[];
}

async function named(db: Database, episodeId: string, o: Titles): Promise<void> {
  if (o.theme) await db.episode.update({ where: { id: episodeId }, data: { theme: o.theme } });
  const titles = o.titles ?? [];
  if (!titles.length) return;
  const candidates = await db.episodeCandidate.findMany({ where: { episodeId }, orderBy: { candidateKey: 'asc' } });
  for (const [i, c] of candidates.entries()) {
    const title = titles[i];
    if (!title) continue;
    await db.episodeCandidate.update({ where: { id: c.id }, data: { title } });
    if (c.projectId) await db.project.update({ where: { id: c.projectId }, data: { title } });
  }
}
