import { randomUUID } from 'node:crypto';
import { EPISODE_ESCALATED, EPISODE_PROGRESS_WORDS as W, EpisodeEscalatedData, holdReasonOf, type EpisodePageView } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { EPISODE_PRONUNCIATIONS_NEEDED, EPISODE_RUNTIME_CHECKED, EpisodeDirector } from '@docengine/judge';
import { EVENT, ProjectService } from '@docengine/pipeline';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { researched, scriptApproved, scriptCommission, seedGate1Approved, storyOf } from '../../../test/fixtures/episode-director.ts';
import { seedEpisodeFrame } from '../../../test/fixtures/episode-frame.ts';
import { gate2Episode } from '../../../test/fixtures/episode-gate2.ts';
import { frameNarrated, renderPassed, voiceProfile } from '../../../test/fixtures/episode-production.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { loadEpisodePage, loadEpisodeSummaries } from './episode-views.ts';

/**
 * V4: the episode's progress read model against a seeded episode at four stages: just started (the stories commissioned
 * by the Director, one researching), stories mid-way with one held (scripted, at its research check with the Autopilot's
 * escalation and the episode's hold over it, researching), the presenter's parts rendering (every story animated and in
 * the order, the runtime checked, names to check), and at Gate 2. The facts the Director, the Autopilot and the jobs
 * record are written by the Director itself where it runs without a model (commissioning), else by hand as they leave
 * them. Nothing is paid.
 */

const db = useTestDatabase();
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** What the page shows, on screen: no code, enum value, key or id in any of its sentences. */
function noCodes(p: EpisodePageView) {
  const g = p.progress;
  const said = [
    g.now.sentence,
    g.now.more ?? '',
    g.storiesLine ?? '',
    ...g.needsYou.flatMap((n) => [n.title, n.detail ?? '', n.action]),
    ...g.stories.flatMap((s) => [s.title, s.doing, s.step ?? '', s.needsYou ?? '', ...s.steps.map((x) => x.label)]),
    ...(g.frame ? [g.frame.doing, ...g.frame.parts.map((x) => x.label), ...g.frame.steps.map((x) => x.label)] : []),
    ...(g.order ? [g.order.why, ...g.order.parts.map((x) => x.label)] : []),
    ...(g.runtime ? [g.runtime.sentence, ...g.runtime.marks.flatMap((m) => [m.label, m.did ?? ''])] : []),
    ...g.budget.members.map((m) => m.label),
    g.budget.unreadable ?? '',
  ];
  for (const s of said) expect(s, s).not.toMatch(/\b[A-Z]{2,}(?:_[A-Z]+)+\b|\b[KPST]\d\b|[0-9a-f]{8}-[0-9a-f]{4}-/);
}

/** The Director's hold over a story, as DirectorCtx.escalate writes it: its EPISODE_ESCALATED event and hold_reason at the event's time. */
async function holdOver(episodeId: string, frameProjectId: string, key: string, title: string) {
  const message = `The Judge did not decide the commission of ${key} "${title}". Approve its research on the story's project to keep it, or replace it`;
  const data = EpisodeEscalatedData.parse({ episodeId, kind: 'research', code: 'judge-escalated', key: `commission-escalated:${randomUUID()}`, status: 'COMMISSIONING', message, choices: [{ action: 'CONTINUE', label: `Go on: I decide ${key} on its project` }, { action: 'REPLACE', label: `Replace ${key}`, candidateKey: key }] });
  const ev = await db.projectEvent.create({ data: { projectId: frameProjectId, type: EPISODE_ESCALATED, message: `The Director needs you (research): ${message}`, data: json(data) } });
  await db.episode.update({ where: { id: episodeId }, data: { holdReason: holdReasonOf('research', message), heldAt: ev.createdAt } });
}

/** A runtime check as the Director records it (EPISODE_RUNTIME_CHECKED on the frame). */
async function runtimeChecked(episodeId: string, frameProjectId: string, stage: 'ESTIMATE' | 'MEASURED' | 'FRAME', totalSec: number, stories: { key: string; sec: number }[], action = 'IN_WINDOW') {
  await db.projectEvent.create({
    data: { projectId: frameProjectId, type: EPISODE_RUNTIME_CHECKED, message: `runtime ${stage} (test)`, data: json({ episodeId, key: `${stage}:1:${totalSec}`, stage, orderVersion: 1, window: { minSec: 900, maxSec: 1290 }, totalSec, stories, frameSec: 140, action, target: null }) },
  });
}

describe('the episode as a progress view (V4)', () => {
  it('just started: the stories commissioned, one researching, the presenter waits for them', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const director = new EpisodeDirector({ db, projects: new ProjectService({ db }) });
    await director.advance(ep.episodeId, 'test');
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    const job = await db.job.findFirstOrThrow({ where: { projectId: k1, type: 'RESEARCH' } });
    await db.job.update({ where: { id: job.id }, data: { status: 'RUNNING', startedAt: new Date() } });

    const page = await loadEpisodePage(db, ep.episodeId);
    const g = page.progress;
    expect(page.status).toBe('COMMISSIONING');
    expect(g.now).toMatchObject({ tone: 'NOW', sentence: 'Working: researching story 1 of 3', more: W.now.nothingYou });
    expect(g.stories.map((s) => [s.n, s.step, s.state, s.doing, s.done, s.total])).toEqual([
      [1, 'Research', 'WORKING', 'Researching', 0, 7],
      [2, 'Research', 'WAIT', W.wait.QUEUED, 0, 7],
      [3, 'Research', 'WAIT', W.wait.QUEUED, 0, 7],
    ]);
    expect(g.stories.every((s) => s.href === `/projects/${s.projectId}` && s.capUsd !== null && s.video === null && s.narration === null)).toBe(true);
    expect(g.storiesLine).toBe('0 of 3 stories researched');
    expect(g.frame).toMatchObject({ state: 'TODO', doing: W.frame.notYet, done: 0, total: 4, parts: [] });
    expect(g.needsYou).toEqual([]);
    expect(g.activity).toEqual({ running: true, queued: true });
    expect(g.order).toBeNull();
    expect(g.runtime).toBeNull();
    // Committed: three open stories at their cap and the presenter's reserve.
    expect(g.budget).toMatchObject({ spentUsd: 0, capUsd: page.episodeCapUsd, committedUsd: 3 * page.storyCapUsd + 6, unreadable: null });
    expect(g.budget.members.map((m) => m.label)).toEqual(["The presenter's parts", 'Story 1', 'Story 2', 'Story 3']);
    expect(g.shows).toEqual({ needsYou: false, rail: true, stories: true, frame: true, order: false, runtime: false, cost: true, cuts: false });
    noCodes(page);

    // The card says the same now, and each story's line.
    const [card] = await loadEpisodeSummaries(db, { open: true });
    expect(card!.progress).toMatchObject({ now: g.now, needsYou: [], storiesLine: '0 of 3 stories researched', activity: { running: true, queued: true } });
    expect(card!.progress.stories.map((s) => s.doing)).toEqual(['Researching', W.wait.QUEUED, W.wait.QUEUED]);
  });

  it('stories mid-way with one held: scripted, at its check with an escalation and the hold over it, researching', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const director = new EpisodeDirector({ db, projects: new ProjectService({ db }) });
    await director.advance(ep.episodeId, 'test');
    const [k1, k2, k3] = [await storyOf(db, ep.episodeId, 'K1'), await storyOf(db, ep.episodeId, 'K2'), await storyOf(db, ep.episodeId, 'K3')];
    await researched(db, k1);
    await scriptCommission(db, k1, 'ACCEPTED');
    await scriptApproved(db, k1, { estimatedSec: 330 });
    await researched(db, k2);
    await db.projectEvent.create({ data: { projectId: k2, type: EVENT.AUTOPILOT_ACTION, message: 'The Judge could not decide whether to commission K2: it is yours now.', data: json({ action: 'ESCALATED', gate: 'RESEARCH', judgementId: null, status: 'RESEARCH_REVIEW', level: 'L1', code: 'judge-escalated', key: 'k2-commission' }) } });
    await db.job.updateMany({ where: { projectId: k3, type: 'RESEARCH' }, data: { status: 'RUNNING', startedAt: new Date() } });
    await db.job.updateMany({ where: { projectId: { in: [k1, k2] }, status: 'QUEUED' }, data: { status: 'CANCELLED' } });
    const k2Title = (await db.episodeCandidate.findFirstOrThrow({ where: { episodeId: ep.episodeId, candidateKey: 'K2' } })).title;
    await holdOver(ep.episodeId, ep.frameProjectId, 'K2', k2Title);

    const page = await loadEpisodePage(db, ep.episodeId);
    const g = page.progress;
    expect(g.now).toEqual({ tone: 'YOU', sentence: W.now.held, more: W.now.heldMore });
    const byTitle = new Map(g.stories.map((s) => [s.projectId, s]));
    expect(byTitle.get(k1)).toMatchObject({ step: 'Narration', state: 'WAIT', doing: W.wait.ORDER, done: 4, held: false, runtime: { seconds: 330, basis: 'ESTIMATE' } });
    expect(byTitle.get(k2)).toMatchObject({ title: k2Title, step: 'Research check', state: 'YOU', doing: 'The Judge wants you to look at it', needsYou: 'The Judge wants you to look at it', done: 1, held: true });
    expect(byTitle.get(k3)).toMatchObject({ step: 'Research', state: 'WORKING', doing: 'Researching', done: 0, held: false });
    expect(g.storiesLine).toBe('2 of 3 stories researched');
    expect(g.needsYou.map((n) => [n.kind, n.title, n.href])).toEqual([
      ['HOLD', W.needs.hold, null],
      ['STORY', `“${k2Title}”: the Judge wants you to look at it`, `/projects/${k2}`],
    ]);
    expect(g.needsYou[0]!.detail).toContain(k2Title);
    expect(g.needsYou[1]!.detail).toBe(`The Judge could not decide whether to commission ${k2Title}: it is yours now.`);
    expect(g.shows.needsYou).toBe(true);
    noCodes(page);

    const [card] = await loadEpisodeSummaries(db, { open: true });
    expect(card!.progress.needsYou).toHaveLength(2);
    expect(card!.progress.now.sentence).toBe(W.now.held);
  });

  it("the presenter's parts rendering: every story animated and in the order, the runtime checked, names to check", async () => {
    const f = await seedEpisodeFrame(db, { stories: 3 });
    const profile = await voiceProfile(db);
    for (const s of f.stories) {
      const r = await renderPassed(db, s.projectId);
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: r.assetId } });
      await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, orderVersion: 1, storyProjectId: s.projectId }, data: { status: 'RENDERED', assetId: asset.id, animationRenderId: r.renderId, durationMs: 300_000, narrationOffsetMs: 400 } });
    }
    await frameNarrated(db, f.episodeId, 1, profile);
    await db.job.create({ data: { projectId: f.frameProjectId, type: 'EPISODE_FRAME_RENDER', status: 'RUNNING', phaseSeq: 1, startedAt: new Date(), input: json({ episodeId: f.episodeId, orderVersion: 1 }) } });
    for (const key of ['COLD_OPEN', 'INTRO']) {
      const assetId = randomUUID();
      await db.mediaAsset.create({ data: { id: assetId, projectId: f.frameProjectId, kind: 'VIDEO_CLIP', storageKey: `test/${assetId}.mp4`, mimeType: 'video/mp4', durationMs: 12_000, provider: 'episode-frame-render', isMock: true } });
      await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId, orderVersion: 1, segmentKey: key }, data: { status: 'RENDERED', assetId, durationMs: 12_000, narrationOffsetMs: 0 } });
    }
    const keys = ['K1', 'K2', 'K3'];
    await runtimeChecked(f.episodeId, f.frameProjectId, 'ESTIMATE', 1060, keys.map((key) => ({ key, sec: 300 })));
    await runtimeChecked(f.episodeId, f.frameProjectId, 'MEASURED', 1040, keys.map((key) => ({ key, sec: 300 })));
    await runtimeChecked(f.episodeId, f.frameProjectId, 'FRAME', 1110, keys.map((key) => ({ key, sec: 300 })));
    const s2 = f.stories[1]!.projectId;
    const names = [];
    for (const term of ['Wipperzeit', 'Diocletian']) {
      const row = await db.voicePronunciation.create({ data: { projectId: s2, language: 'en', term, kind: 'PERSON', source: 'DETECTED' } });
      names.push({ projectId: s2, projectTitle: 'x', role: 'STORY', language: 'en', pronunciationId: row.id, term, kind: 'PERSON', hint: null, status: 'PENDING', reason: 'unsure', suggestion: null });
    }
    await db.projectEvent.create({ data: { projectId: f.frameProjectId, type: EPISODE_PRONUNCIATIONS_NEEDED, message: '2 names (test)', data: json({ key: 'names-1', episodeId: f.episodeId, count: 2, names }) } });

    const page = await loadEpisodePage(db, f.episodeId);
    const g = page.progress;
    expect(g.now).toEqual({ tone: 'NOW', sentence: "Working: making the presenter's parts (2 of 5 done)", more: '1 thing below needs you.' });
    expect(g.stories.map((s) => [s.state, s.done, s.doing])).toEqual(Array.from({ length: 3 }, () => ['DONE', 7, W.done]));
    expect(g.storiesLine).toBe('All 3 stories animated');
    for (const s of g.stories) {
      expect(s.video).toMatchObject({ url: expect.stringMatching(/^\/api\/media\//), seconds: 300, inEpisode: true, captions: { timelineUrl: expect.stringMatching(/^\/api\/voice\/assemblies\/.+\/timeline$/), narrationOffsetMs: 400 } });
      expect(s.runtime).toEqual({ seconds: 300, basis: 'ANIMATION' });
      expect(s.narration).toMatchObject({ url: expect.stringMatching(/^\/api\/voice\/assemblies\/.+\/audio$/) });
    }
    expect(g.frame).toMatchObject({ state: 'WORKING', done: 3, total: 4, narration: { seconds: 160 } });
    expect(g.frame!.parts.map((p) => [p.label, p.state, p.seconds])).toEqual([
      ['Cold open', 'DONE', 12],
      ['Introduction', 'DONE', 12],
      ['Link: story 1 to 2', 'WORKING', null],
      ['Link: story 2 to 3', 'WORKING', null],
      ['Ending', 'WORKING', null],
    ]);
    expect(g.order).toMatchObject({ version: 1, why: W.order.first });
    expect(g.order!.parts.map((p) => [p.label, p.story, p.measured, p.state])).toEqual([
      ['Cold open', null, true, 'DONE'],
      ['Introduction', null, true, 'DONE'],
      [g.stories[0]!.title, 1, true, 'DONE'],
      ['Link: story 1 to 2', null, false, 'WORKING'],
      [g.stories[1]!.title, 2, true, 'DONE'],
      ['Link: story 2 to 3', null, false, 'WORKING'],
      [g.stories[2]!.title, 3, true, 'DONE'],
      ['Ending', null, false, 'WORKING'],
    ]);
    expect(g.runtime!.marks.map((m) => [m.kind, m.seconds])).toEqual([
      ['ESTIMATE', 1060],
      ['FRAME', 1110],
    ]);
    expect(g.runtime).toMatchObject({ window: { minSec: page.runtimeMinutes.min * 60, maxSec: page.runtimeMinutes.max * 60 } });
    expect(g.needsYou.map((n) => [n.kind, n.title, n.detail, n.href])).toEqual([['NAMES', `Check how 2 names are said in “${g.stories[1]!.title}”`, 'Wipperzeit · Diocletian', `/projects/${s2}/voice`]]);
    expect(g.shows).toEqual({ needsYou: true, rail: true, stories: true, frame: true, order: true, runtime: true, cost: true, cuts: false });
    noCodes(page);

    // A name approved is no longer asked.
    await db.voicePronunciation.updateMany({ where: { projectId: s2, term: 'Wipperzeit' }, data: { status: 'APPROVED' } });
    const [card] = await loadEpisodeSummaries(db, { open: true });
    expect(card!.progress.needsYou.map((n) => n.title)).toEqual([`Check how 1 name is said in “${g.stories[1]!.title}”`]);
    expect(card!.progress.storiesLine).toBe('All 3 stories animated');
  });

  it('at Gate 2: the finished video waits for the owner, its length on the runtime scale', async () => {
    const providers = createProviders(ALL_MOCK);
    const g2 = await gate2Episode(db, providers.storage, { theme: 'Fixes that backfired' });
    const page = await loadEpisodePage(db, g2.episodeId);
    const g = page.progress;
    expect(page.status).toBe('AWAITING_APPROVAL');
    expect(g.now).toEqual({ tone: 'YOU', sentence: W.now.approve, more: null });
    expect(g.needsYou.map((n) => n.kind)).toEqual(['GATE_2']);
    expect(g.stories.every((s) => s.state === 'DONE' && s.video?.inEpisode)).toBe(true);
    expect(g.frame).toMatchObject({ state: 'DONE', done: 4, doing: W.frame.madeAll });
    expect(g.runtime!.marks.at(-1)).toMatchObject({ kind: 'CUT', seconds: 3 * 300 + 5 * 20 });
    expect(g.order!.parts.every((p) => p.state === 'DONE' && p.measured && p.videoUrl)).toBe(true);
    expect(g.shows).toMatchObject({ needsYou: true, cuts: true, runtime: true, order: true });
    noCodes(page);
  });
});
