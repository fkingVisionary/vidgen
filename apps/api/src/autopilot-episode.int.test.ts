import { seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import { ChannelProfile, EPISODE_STORY_REOPENED, EpisodeSettings, EpisodeStoryReopenedData, formatOf, type AutopilotStateView, type VoiceView } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { Autopilot, EPISODE_BUDGET_GRANTED, EPISODE_PRONUNCIATION_PASS_FAILED, EPISODE_PRONUNCIATIONS_NEEDED, PRONUNCIATION_PASS_EVENT, PRONUNCIATION_TASK, PronunciationPass, RENDER_ADVICE_EVENT, commissionRecordFor, judgeTask, reopenStory, runtimeFloorSec } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, MockAIProvider, createProviders } from '@docengine/providers';
import { createScriptStage, loadFrameVersion } from '@docengine/script';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { FRAME_TASKS, cleanFrameFactCheck, frameMockFixtures, frameWriterOutput, framingBlock, queueFrameScriptJob, seedEpisodeFrame, seedSayWhatChannel, storyBlock, type EpisodeFrameFixture, type SayWhatChannel } from '../../../test/fixtures/episode-frame.ts';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The Autopilot's episode rules on the production wiring (docs/design/ANTHOLOGY_EPISODES.md §6.4, §6.6): a story of an
 * anthology episode is commissioned by the Judge (COMMISSION, decided by code), waits where its episode is not ready
 * for it, is held to its episode's cap for it plus the Director's grants, renders one at a time, and ends as a story
 * segment (no packaging, no Gate 2); the frame stops at its narration; names are decided by the pronunciation pass.
 * A scripted model, MOCK providers, a real database: nothing is paid. A single film's behaviour is frozen separately
 * (autopilot-film-snapshot.int.test.ts).
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
let open: AppContainer[] = [];

afterEach(async () => {
  for (const c of open) await c.close();
  open = [];
});

/** The studio with its own Autopilot (the container's, pronunciation pass wired) and one that records its nudges to the Director. */
function start(extra: Record<string, string> = {}, over: { animation?: AppContainer['animation'] } = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true', ...extra });
  const ai = new FakeStudioAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  open.push(c);
  const nudges: string[] = [];
  const autopilot = new Autopilot({
    db,
    projects: c.projects,
    judge: c.judge,
    voice: c.voice,
    storyboards: c.storyboards,
    animation: over.animation ?? c.animation,
    packager: c.packager,
    pronunciations: new PronunciationPass({ db, providers: c.providers, voice: c.voice }),
    nudgeEpisode: (episodeId) => void nudges.push(episodeId),
    ...(process.env.DEBUG_AP ? { logger: pino({ level: 'debug' }) as never } : {}),
    config: { enabled: env.AUTOPILOT_ENABLED, capUsd: env.STUDIO_MAX_VIDEO_COST_USD, animationCeilingUsd: env.ANIMATION_MAX_COST_USD },
  });
  return { c, ai, autopilot, nudges };
}

const BRIEF = 'Find the parliamentary record of the 1932 campaign and a primary account of the second operation.';

/** Say What? at L1 with an episode commissioning its stories, and one story researched and waiting at COMMISSION (RESEARCH_REVIEW). */
async function storyAtCommission(o: { storyCapUsd?: number; level?: 'L0' | 'L1' } = {}) {
  const projects = new ProjectService({ db });
  const channel = await seedSayWhatChannel(db);
  await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: o.level ?? 'L1' } });
  const profile = ChannelProfile.parse(SAY_WHAT_PROFILE_V1);
  const format = formatOf(profile, 'ANTHOLOGY');
  const settings = EpisodeSettings.parse({ format, commissioning: profile.editorial.commissioning, pilot: false, runtimeMinutes: format.totalMinutes, research: null, estimates: null });
  const pin = { channelId: channel.channelId, channelGuideId: channel.guideId, format: 'ANTHOLOGY' as const };
  const frame = await projects.createProject({ title: 'Episode (commissioning)', topic: 'An anthology of true stories' }, 'director', { kind: 'EPISODE_FRAME', ...pin });
  const episode = await db.episode.create({ data: { channelId: channel.channelId, channelGuideId: channel.guideId, frameProjectId: frame.id, status: 'COMMISSIONING', storyCapUsd: o.storyCapUsd ?? 16, episodeCapUsd: 110, createdBy: 'director', settings: json(settings) } });
  await db.project.update({ where: { id: frame.id }, data: { episodeId: episode.id } });
  const story = await projects.createProject({ title: 'The Great Emu War', topic: 'Australia, 1932', targetMinutesMin: 4, targetMinutesMax: 7 }, 'director', { kind: 'EPISODE_STORY', episodeId: episode.id, ...pin });
  await db.project.update({ where: { id: story.id }, data: { status: 'RESEARCH_REVIEW' } });
  const candidate = await db.episodeCandidate.create({
    data: {
      episodeId: episode.id,
      candidateKey: 'K1',
      storyKey: 'great-emu-war-1932',
      status: 'RESEARCHING',
      title: 'The Great Emu War',
      subjectKey: 'Great Emu War, 1932',
      hook: 'An army went to war with birds, and the birds won.',
      premise: 'In 1932 soldiers with machine guns were sent against twenty thousand emus in Western Australia.',
      angle: 'What the official reports admit about who won.',
      evidenceNotes: 'Parliamentary debates and newspaper reports of the time.',
      subject: 'history',
      era: '1930s',
      region: 'Australia',
      tone: 'ABSURD',
      pitchScores: json({ curiosity: 8, 'narrative-depth': 7, evidence: 6, 'visual-potential': 9, originality: 5, runtime: 7 }),
      pitchScore: 7.05,
      probe: json({ searches: 2, results: 17, preferredHits: 3, coverageHits: 6 }),
      rank: 1,
      projectId: story.id,
    },
  });
  const job = await db.job.create({ data: { projectId: story.id, type: 'RESEARCH', status: 'SUCCEEDED', phaseSeq: 1 } });
  const source = (n: number, sourceType: 'PRIMARY' | 'GENERAL_WEB', title: string) =>
    db.source.create({ data: { projectId: story.id, sourceType, title, url: `https://example.org/${n}`, normalizedUrl: `example.org/${n}`, domain: 'example.org', publishedDate: '1932', citation: title } });
  const hansard = await source(1, 'PRIMARY', 'Parliamentary debates, 1932');
  const blog = await source(2, 'GENERAL_WEB', 'Ten wars you never heard of');
  const dossier = await db.researchDossier.create({
    data: {
      projectId: story.id,
      version: 1,
      status: 'IN_REVIEW',
      summary: 'In November 1932 a small army unit was sent against emus; the birds scattered and the operation was withdrawn.',
      content: json({ timeline: ['1932-11-02 first operation', '1932-11-13 second operation'] }),
      qualityReport: json({ passed: true, checks: [{ id: 'claims', status: 'PASS', label: 'Claims', detail: '14 claims' }], coherenceIssues: [] }),
      qualityPassed: true,
      stats: json({ config: { maxCostUsd: 18.67, minutes: { min: 4, max: 7 } } }),
      jobId: job.id,
    },
  });
  const claim = (claimKey: string, importance: 'KEY' | 'SUPPORTING', verdict: 'ESTABLISHED' | 'DISPUTED', statement: string, cites: { sourceId: string; stance?: 'SUPPORTS' | 'CONTRADICTS' }[], sortOrder: number) =>
    db.researchClaim.create({ data: { dossierId: dossier.id, claimKey, importance, statement, claimType: 'EVENT', verdict, confidence: verdict === 'ESTABLISHED' ? 'HIGH' : 'LOW', sortOrder, citations: { create: cites.map((c) => ({ sourceId: c.sourceId, stance: c.stance ?? 'SUPPORTS' })) } } });
  await claim('C001', 'KEY', 'ESTABLISHED', 'Soldiers with two machine guns were sent against the emus in November 1932.', [{ sourceId: hansard.id }], 1);
  await claim('C002', 'KEY', 'DISPUTED', 'Nearly a thousand emus were killed in the first operation.', [{ sourceId: blog.id }, { sourceId: hansard.id, stance: 'CONTRADICTS' }], 2);
  await claim('C003', 'SUPPORTING', 'ESTABLISHED', 'The operation was withdrawn after a week.', [{ sourceId: hansard.id }], 3);
  return { channel, episodeId: episode.id, frameId: frame.id, storyId: story.id, candidateId: candidate.id, dossierId: dossier.id };
}

/** An episode of `n` approved, narrated stories with its frame (test/fixtures/episode-frame.ts), its channel at L1. */
async function episode(o: Parameters<typeof seedEpisodeFrame>[1] = {}): Promise<EpisodeFrameFixture> {
  const channel: SayWhatChannel = o.channel ?? (await seedSayWhatChannel(db));
  await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1' } });
  return seedEpisodeFrame(db, { stories: 2, ...o, channel });
}

type Action = { action: string; gate: string | null; code?: string; key?: string; step?: string; outcome?: string; segment?: boolean; revision?: string; message: string };
const actions = async (id: string): Promise<Action[]> => (await db.projectEvent.findMany({ where: { projectId: id, type: 'AUTOPILOT_ACTION' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((e) => ({ ...(e.data as Omit<Action, 'message'>), message: e.message }));
const project = (id: string) => db.project.findUniqueOrThrow({ where: { id } });
const jobs = async (id: string) => (await db.job.findMany({ where: { projectId: id }, orderBy: { createdAt: 'asc' } })).map((j) => `${j.type} ${j.status}`);
const commissions = (ai: FakeStudioAI) => ai.calls[judgeTask('COMMISSION')] ?? 0;
const grant = (frameProjectId: string, projectId: string, usd: number) =>
  db.projectEvent.create({ data: { projectId: frameProjectId, type: EPISODE_BUDGET_GRANTED, message: `The Director granted the project more budget (test).`, data: json({ projectId, usd, reason: 'A further research round (test).' }) } });

describe('the COMMISSION gate of an episode story (the Autopilot acts on what code decided)', () => {
  it("commissions a strong story: its research is approved as the Judge, story mining starts within the story's cap, and the Director is told", async () => {
    const s = start();
    const f = await storyAtCommission();
    await s.autopilot.advance(f.storyId, 'RESEARCH succeeded');

    expect(commissions(s.ai)).toBe(1);
    const judgement = await db.judgement.findFirstOrThrow({ where: { projectId: f.storyId, gate: 'COMMISSION' } });
    expect((await commissionRecordFor(db, judgement.id))!).toMatchObject({ outcome: 'ACCEPTED', advisory: false });
    // The story's research approval, recorded by the Judge (never a person's Gate 1: the theme was).
    const approvals = await db.approval.findMany({ where: { projectId: f.storyId } });
    expect(approvals).toEqual([expect.objectContaining({ gate: 'RESEARCH', decision: 'APPROVED', decidedBy: 'judge', dossierId: f.dossierId })]);
    expect((await db.researchDossier.findUniqueOrThrow({ where: { id: f.dossierId } })).status).toBe('APPROVED');
    const acted = await actions(f.storyId);
    expect(acted.map((a) => [a.action, a.gate])).toEqual([['APPROVED', 'COMMISSION'], ['STARTED', null]]);
    // A commission's score is shown with two decimals.
    expect(acted[0]!.message).toMatch(/^Judge approved the commission of "The Great Emu War" \(research dossier v1\) \(9\.00\/10\): /);
    expect(acted[1]).toMatchObject({ step: 'STORY_MINING' });
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED', 'STORY_MINING QUEUED']);
    expect((await project(f.storyId)).archivedAt).toBeNull();
    // The Director derives the candidate from the judgement: it is told to look now.
    expect(s.nudges).toEqual([f.episodeId]);
    // Not the autopilot's to set: the candidate is the Director's row.
    expect((await db.episodeCandidate.findUniqueOrThrow({ where: { id: f.candidateId } })).status).toBe('RESEARCHING');
  });

  it("asks for the one further research round: the decision's brief joins the project's editorial brief, the research is rejected as the Judge, RESEARCH is queued", async () => {
    const s = start();
    const f = await storyAtCommission();
    await db.project.update({ where: { id: f.storyId }, data: { metadata: json({ editorialBrief: ['Tell it from the soldiers\' side (pitch).'], other: 'kept' }) } });
    s.ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    await s.autopilot.advance(f.storyId, 'RESEARCH succeeded');

    const judgement = await db.judgement.findFirstOrThrow({ where: { projectId: f.storyId, gate: 'COMMISSION' } });
    expect((await commissionRecordFor(db, judgement.id))!).toMatchObject({ outcome: 'MORE_RESEARCH', brief: BRIEF });
    const p = await project(f.storyId);
    expect(p.status).toBe('RESEARCHING');
    expect(p.metadata).toEqual({ editorialBrief: ["Tell it from the soldiers' side (pitch).", BRIEF], other: 'kept' });
    const approvals = await db.approval.findMany({ where: { projectId: f.storyId } });
    expect(approvals).toEqual([expect.objectContaining({ gate: 'RESEARCH', decision: 'REJECTED', decidedBy: 'judge', dossierId: f.dossierId })]);
    expect(approvals[0]!.notes).toContain(`more research — ${BRIEF}`);
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED', 'RESEARCH QUEUED']);
    const acted = await actions(f.storyId);
    expect(acted.map((a) => [a.action, a.gate])).toEqual([['SENT_BACK', 'COMMISSION']]);
    expect(acted[0]!.message).toMatch(/back \(1 of 1\) for a further research round: /);
    expect(s.nudges).toEqual([f.episodeId]);

    // Nudged again while the research is queued: nothing more, and the brief is there once.
    await s.autopilot.advance(f.storyId, 'nudge');
    expect(commissions(s.ai)).toBe(1);
    expect((await project(f.storyId)).metadata).toEqual({ editorialBrief: ["Tell it from the soldiers' side (pitch).", BRIEF], other: 'kept' });
    expect(await actions(f.storyId)).toHaveLength(1);
  });

  it('does not commission a rejected story or one kept in reserve: the project is archived once, the status stays, and an archived project is left alone', async () => {
    const s = start();
    const f = await storyAtCommission();
    // 8, 8, 7, 8, 7, 6 on Say What?'s weights: 7.45, under the review bar of 7.5 (never shown as 7.5).
    s.ai.commissions.push({ scores: { curiosity: 8, 'narrative-depth': 8, evidence: 7, 'visual-potential': 8, originality: 7, runtime: 6 } });
    await s.autopilot.advance(f.storyId, 'RESEARCH succeeded');

    const first = await project(f.storyId);
    expect(first.archivedAt).toBeInstanceOf(Date);
    expect(first.status).toBe('RESEARCH_REVIEW');
    const acted = await actions(f.storyId);
    expect(acted.map((a) => [a.action, a.gate, a.outcome])).toEqual([['REJECTED', 'COMMISSION', 'REJECTED']]);
    expect(acted[0]!.message).toMatch(/^Judge did not commission the commission of "The Great Emu War" \(research dossier v1\) \(7\.45\/10\): rejected — .*under the review bar of 7\.5.*The project is archived\.$/);
    expect(await db.approval.count({ where: { projectId: f.storyId } })).toBe(0);
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED']);
    expect(s.nudges).toEqual([f.episodeId]);

    // Archived: every later look does nothing (no Judge call, no action, no nudge), and the archive time is not moved.
    for (const trigger of ['nudge', 'sweep', 'ANIMATION_RENDER succeeded']) await s.autopilot.advance(f.storyId, trigger);
    expect(commissions(s.ai)).toBe(1);
    expect(await actions(f.storyId)).toHaveLength(1);
    expect((await project(f.storyId)).archivedAt).toEqual(first.archivedAt);
    expect(s.nudges).toEqual([f.episodeId]);
    expect(await s.autopilot.state(f.storyId)).toMatchObject({ state: 'OFF', reason: expect.stringMatching(/archived/) });

    // Kept in reserve (the review band, and more research could not resolve it): archived the same way.
    const g = await storyAtCommission();
    s.ai.commissions.push({ scores: { evidence: 7 }, resolvable: false });
    await s.autopilot.advance(g.storyId, 'RESEARCH succeeded');
    expect((await project(g.storyId)).archivedAt).toBeInstanceOf(Date);
    const reserve = await actions(g.storyId);
    expect(reserve.map((a) => [a.action, a.outcome])).toEqual([['REJECTED', 'RESERVE']]);
    expect(reserve[0]!.message).toMatch(/: kept in reserve — /);
  });

  it('never acts on a commission that only advised: with the autopilot on, the story is judged again and that decision is acted on', async () => {
    const off = start({ AUTOPILOT_ENABLED: 'false' });
    const f = await storyAtCommission();
    await off.autopilot.advance(f.storyId, 'RESEARCH succeeded');
    expect(commissions(off.ai)).toBe(1);
    const advised = await db.judgement.findFirstOrThrow({ where: { projectId: f.storyId, gate: 'COMMISSION' } });
    expect(advised.advisory).toBe(true);
    expect((await commissionRecordFor(db, advised.id))!).toMatchObject({ advisory: true });
    expect((await actions(f.storyId)).map((a) => a.action)).toEqual(['ADVISED']);
    expect((await project(f.storyId)).status).toBe('RESEARCH_REVIEW');
    expect(await db.approval.count({ where: { projectId: f.storyId } })).toBe(0);

    // The advisory answer would have rejected it; the decisive one (asked again) commissions it.
    await db.judgement.update({ where: { id: advised.id }, data: { verdict: 'REJECT' } });
    const on = start();
    await on.autopilot.advance(f.storyId, 'nudge');
    expect(commissions(on.ai)).toBe(1);
    const all = await db.judgement.findMany({ where: { projectId: f.storyId, gate: 'COMMISSION' }, orderBy: { createdAt: 'asc' } });
    expect(all.map((j) => j.advisory)).toEqual([true, false]);
    expect((await actions(f.storyId)).map((a) => a.action)).toEqual(['ADVISED', 'APPROVED', 'STARTED']);
    expect(await db.approval.count({ where: { projectId: f.storyId, gate: 'RESEARCH', decision: 'APPROVED' } })).toBe(1);
  });

  it("acts on the record's outcome, never the band or the model's words: a story the band would pass is rejected on a hard failure", async () => {
    const s = start();
    const f = await storyAtCommission();
    // Every score 9 (the strong band), and the rights screen cannot be resolved: code rejects it.
    s.ai.commissions.push({ rights: { livingPrivatePersons: ['A named private person (test)'], minorsIdentified: true, activeLitigation: false, defamationRisk: 'HIGH', recentTragedy: false, needsThirdPartyMedia: false, realPersonLikeness: false, policyFlags: [], needsCounsel: false } });
    await s.autopilot.advance(f.storyId, 'RESEARCH succeeded');
    const judgement = await db.judgement.findFirstOrThrow({ where: { projectId: f.storyId, gate: 'COMMISSION' } });
    const record = (await commissionRecordFor(db, judgement.id))!;
    expect(record.band).toBe('STRONG');
    expect(record.outcome).toBe('REJECTED');
    expect((await actions(f.storyId)).map((a) => [a.action, a.outcome])).toEqual([['REJECTED', 'REJECTED']]);
    expect((await project(f.storyId)).archivedAt).toBeInstanceOf(Date);
    expect(await db.approval.count({ where: { projectId: f.storyId } })).toBe(0);
  });
});

describe("a member project's budget: its episode's cap for it, plus what the Director granted", () => {
  it("holds the further research round to the story's cap, and names the cap in the escalation (code budget)", async () => {
    const s = start();
    const f = await storyAtCommission({ storyCapUsd: 4 });
    s.ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    await s.autopilot.advance(f.storyId, 'RESEARCH succeeded');
    const acted = await actions(f.storyId);
    // As a film's refused send-back: the cost overrun, and the judgement it stopped (both code budget).
    expect(acted.map((a) => [a.action, a.gate, a.code])).toEqual([['ESCALATED', null, 'budget'], ['ESCALATED', 'COMMISSION', 'budget']]);
    expect(acted[0]!.message).toMatch(/^Cost overrun: a further research round \(about \$4\.50\) would take this video to \$\d+\.\d\d, over its budget of \$4\.00 \(the episode's cap per story; /);
    expect(acted[1]!.message).toMatch(/^Judge sent the commission of "The Great Emu War" \(research dossier v1\) back, but a further research round \(about \$4\.50\) would take this video to /);
    // Nothing was changed for a round that cannot be paid: no brief, no rejection, no job.
    const p = await project(f.storyId);
    expect(p.status).toBe('RESEARCH_REVIEW');
    expect((p.metadata as { editorialBrief?: unknown } | null)?.editorialBrief).toBeUndefined();
    expect(await db.approval.count({ where: { projectId: f.storyId } })).toBe(0);
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED']);
    expect(await s.autopilot.state(f.storyId)).toMatchObject({ state: 'WAITING', budget: { capUsd: 4, capSource: 'episode' } });
  });

  it("holds the Judge's own call to the story's cap too: over it, the Judge is not asked (code budget)", async () => {
    const s = start();
    const f = await storyAtCommission({ storyCapUsd: 0.1 });
    await s.autopilot.advance(f.storyId, 'RESEARCH succeeded');
    expect(commissions(s.ai)).toBe(0);
    const acted = await actions(f.storyId);
    expect(acted.map((a) => [a.action, a.gate, a.code])).toEqual([['ESCALATED', 'COMMISSION', 'budget']]);
    expect(acted[0]!.message).toMatch(/over its budget of \$0\.10 \(the episode's cap per story/);
  });

  it('adds the grants that name the project: a step over the cap waits (one escalation), and starts once the Director has granted enough', async () => {
    const s = start();
    const f = await storyAtCommission({ storyCapUsd: 1 });
    // The story's research is approved (as the Judge would have): story mining ($1.50) is next.
    await db.researchDossier.update({ where: { id: f.dossierId }, data: { status: 'APPROVED' } });
    await db.project.update({ where: { id: f.storyId }, data: { status: 'RESEARCH_COMPLETE', statusChangedAt: new Date() } });
    for (let i = 0; i < 3; i++) await s.autopilot.advance(f.storyId, 'nudge');
    const refused = await actions(f.storyId);
    expect(refused.map((a) => [a.action, a.code])).toEqual([['ESCALATED', 'budget']]);
    expect(refused[0]!.message).toMatch(/^Cost overrun: story mining \(about \$1\.50\) would take this video to \$1\.50, over its budget of \$1\.00 \(the episode's cap per story; \$0\.00 spent so far\)/);
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED']);

    // A grant to another project does not count; one that is too small does not start the step.
    await grant(f.frameId, f.frameId, 5);
    await grant(f.frameId, f.storyId, 0.25);
    await s.autopilot.advance(f.storyId, 'nudge');
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED']);
    expect((await s.autopilot.state(f.storyId)).budget).toMatchObject({ capUsd: 1.25, capSource: 'episode' });

    // Enough: $1.00 + $0.25 + $0.50 covers it. The refusal is not written again; the step starts.
    await grant(f.frameId, f.storyId, 0.5);
    await s.autopilot.advance(f.storyId, 'nudge');
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED', 'STORY_MINING QUEUED']);
    expect((await actions(f.storyId)).map((a) => a.action)).toEqual(['ESCALATED', 'STARTED']);
    expect((await s.autopilot.state(f.storyId)).budget).toMatchObject({ capUsd: 1.75, capSource: 'episode' });
    // The frame's own cap is its reserve of $6 (whatever the episode's cap per story), plus the $5 granted to it above.
    expect((await s.autopilot.state(f.frameId)).budget).toMatchObject({ capUsd: 11, capSource: 'episode' });
  });

  it("refuses every paid step of a member while a grant of its episode cannot be read (code config, once): the cap is never guessed, and the Judge is not asked", async () => {
    const s = start();
    const f = await storyAtCommission({ storyCapUsd: 16 });
    // A grant with no reason, as the reviewer's probe wrote it: the Director's budget reads fail on it, so the Autopilot's do too.
    const bad = await db.projectEvent.create({ data: { projectId: f.frameId, type: EPISODE_BUDGET_GRANTED, message: 'A grant (test).', data: json({ projectId: f.storyId, usd: 5 }) } });
    for (let i = 0; i < 3; i++) await s.autopilot.advance(f.storyId, 'nudge');
    // At its gate: the Judge's own call is a paid step.
    expect(commissions(s.ai)).toBe(0);
    let acted = await actions(f.storyId);
    expect(acted.map((a) => [a.action, a.code])).toEqual([['ESCALATED', 'config']]);
    expect(acted[0]!.message).toBe(`The episode's budget grants cannot be read (The budget grant ${bad.id} on frame project ${f.frameId} does not read as {projectId, usd, reason}: reason Invalid input: expected string, received undefined): nothing paid starts on its members until the grant is repaired`);
    expect((await s.autopilot.state(f.storyId)).budget).toMatchObject({ capUsd: null, capError: expect.stringMatching(/^The episode's budget grants cannot be read/) });
    // At a step it would start: refused the same way, once for the status.
    await db.researchDossier.update({ where: { id: f.dossierId }, data: { status: 'APPROVED' } });
    await db.project.update({ where: { id: f.storyId }, data: { status: 'RESEARCH_COMPLETE', statusChangedAt: new Date() } });
    for (let i = 0; i < 2; i++) await s.autopilot.advance(f.storyId, 'nudge');
    acted = await actions(f.storyId);
    expect(acted.map((a) => [a.action, a.code, a.key])).toEqual([['ESCALATED', 'config', 'grants:RESEARCH_REVIEW:0'], ['ESCALATED', 'config', 'grants:RESEARCH_COMPLETE:0']]);
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED']);
    // Repaired by hand (events are append-only; the test rewrites it): the story goes on within its cap plus the grant.
    await db.projectEvent.update({ where: { id: bad.id }, data: { data: json({ projectId: f.storyId, usd: 5, reason: 'A fix (test).' }) } });
    await s.autopilot.advance(f.storyId, 'nudge');
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED', 'STORY_MINING QUEUED']);
    expect((await s.autopilot.state(f.storyId)).budget).toMatchObject({ capUsd: 21, capSource: 'episode' });
  });
});

describe('who the Autopilot acts for', () => {
  it('treats a channel that is not active as L0, whatever level its row holds: nothing is judged, nothing starts', async () => {
    const s = start();
    const f = await storyAtCommission();
    for (const status of ['PAUSED', 'ARCHIVED'] as const) {
      await db.channel.update({ where: { id: f.channel.channelId }, data: { status } });
      await s.autopilot.advance(f.storyId, 'RESEARCH succeeded');
      expect(commissions(s.ai)).toBe(0);
      expect(await actions(f.storyId)).toEqual([]);
      expect(await s.autopilot.state(f.storyId)).toMatchObject<Partial<AutopilotStateView>>({ level: 'L0', state: 'OFF' });
    }
    expect((await db.channel.findUniqueOrThrow({ where: { id: f.channel.channelId } })).autonomyLevel).toBe('L1');
    // Active again: the level its row holds applies.
    await db.channel.update({ where: { id: f.channel.channelId }, data: { status: 'ACTIVE' } });
    await s.autopilot.advance(f.storyId, 'nudge');
    expect(commissions(s.ai)).toBe(1);
    expect((await actions(f.storyId)).map((a) => a.action)).toEqual(['APPROVED', 'STARTED']);
  });

  it('does nothing at all for a channel that is paused: a finished render is not judged as advice, and no try is used up', async () => {
    const s = start();
    // A single film on a paused channel whose row says L1, its render just finished.
    const { channelId } = await seedAnimationLibrary(db);
    const film = await s.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
    await setProjectChannel(db, film.id, channelId);
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L1', status: 'PAUSED' } });
    await db.project.update({ where: { id: film.id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
    const script = await db.script.create({ data: { projectId: film.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: film.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    await db.animationRender.create({ data: { projectId: film.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', report: REPORT, maxCostUsd: 3, costUsd: 0.03, checksPassed: true, createdBy: 'editor', finishedAt: new Date() } });
    const asked = () => db.projectEvent.count({ where: { projectId: film.id, type: RENDER_ADVICE_EVENT } });

    for (const trigger of ['ANIMATION_RENDER succeeded', 'nudge', 'ANIMATION_RENDER succeeded']) await s.autopilot.advance(film.id, trigger);
    expect(s.ai.judgePrompts.ANIMATION).toBeUndefined();
    expect(await asked()).toBe(0);
    expect(await actions(film.id)).toEqual([]);
    expect(await db.judgement.count({ where: { projectId: film.id } })).toBe(0);
    // Active again, at L0: the advice a person sees beside the video is asked for, as it always was.
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L0', status: 'ACTIVE' } });
    await s.autopilot.advance(film.id, 'ANIMATION_RENDER succeeded');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(1);
    expect((await actions(film.id)).map((a) => [a.action, a.gate])).toEqual([['ADVISED', 'ANIMATION']]);
  });

  it.each([
    ['its episode is cancelled', 'cancelled'],
    ['its episode was denied at Gate 1', 'denied'],
    ['its candidate is in reserve', 'reserve'],
    ['its candidate was dropped', 'dropped'],
    ['its episode cannot be found', 'orphan'],
  ] as const)('spends nothing at a gate on a member that is out (%s): the Judge is not asked, nothing is sent back or queued', async (_why, how) => {
    const f = await storyAtCommission();
    if (how === 'cancelled') await setEpisode(f.episodeId, 'CANCELLED');
    if (how === 'denied') await setEpisode(f.episodeId, 'DENIED');
    if (how === 'reserve') await db.episodeCandidate.update({ where: { id: f.candidateId }, data: { status: 'RESERVE' } });
    if (how === 'dropped') await db.episodeCandidate.update({ where: { id: f.candidateId }, data: { status: 'DROPPED' } });
    if (how === 'orphan') await db.project.update({ where: { id: f.storyId }, data: { episodeId: null } });
    // With the autopilot on, and with the kill switch off (where the Judge would only advise): neither pays for a call.
    for (const enabled of ['true', 'false']) {
      const s = start({ AUTOPILOT_ENABLED: enabled });
      // The Judge would ask for more research (a paid round) if it were asked.
      s.ai.commissions = [{ scores: { evidence: 7 }, moreResearch: BRIEF }];
      for (const trigger of ['RESEARCH succeeded', 'nudge']) await s.autopilot.advance(f.storyId, trigger);
      expect(commissions(s.ai)).toBe(0);
      expect(await db.judgement.count({ where: { projectId: f.storyId } })).toBe(0);
      expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED']);
      expect((await project(f.storyId)).status).toBe('RESEARCH_REVIEW');
      // Only the member nothing will ever release is told to a person, once, and only by an autopilot that is on.
      expect((await actions(f.storyId)).map((a) => [a.action, a.code])).toEqual(how === 'orphan' ? [['ESCALATED', 'hold']] : []);
      expect(s.nudges).toEqual([]);
    }
  });

  it("starts nothing paid on a finished story (its segment rendered), whoever rewound it, until its Director has reopened it", async () => {
    const requested: string[] = [];
    const animation = {
      estimate: async () => ({ blocked: null, totalUsd: 1 }),
      render: async (projectId: string) => {
        requested.push(projectId);
        await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 9 } });
      },
    } as unknown as AppContainer['animation'];
    const s = start({}, { animation });
    const ep = await episode({ episodeStatus: 'PRODUCING' });
    const [one, two] = ep.stories as [(typeof ep.stories)[number], (typeof ep.stories)[number]];
    const reopen = (projectId: string, at?: Date) =>
      db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: EPISODE_STORY_REOPENED, message: 'The Director reopened the story (test).', data: json(EpisodeStoryReopenedData.parse({ projectId, by: 'director', reason: 'A fix after the final check (test).' })), ...(at ? { createdAt: at } : {}) } });
    // Story one is finished: its segment in the running order in force is rendered. A person then rewinds it to its script gate.
    await db.episodeSegment.updateMany({ where: { episodeId: ep.episodeId, storyProjectId: one.projectId }, data: { status: 'RENDERED' } });
    await db.script.update({ where: { id: one.scriptId }, data: { status: 'IN_REVIEW' } });
    await setStatus(one.projectId, 'SCRIPT_REVIEW');
    // A reopening event alone (of another story, of this one before or after it was rendered) reopens nothing: the
    // segment's status is the one signal, and only the Director's reopenStory takes it out of RENDERED.
    await reopen(two.projectId);
    await reopen(one.projectId, new Date(Date.now() - 3_600_000));
    await reopen(one.projectId);
    for (let i = 0; i < 2; i++) await s.autopilot.advance(one.projectId, 'nudge');
    expect(s.ai.judgePrompts.SCRIPT).toBeUndefined();
    expect(await actions(one.projectId)).toEqual([]);
    // Rewound by hand: its Director is told at each advance (it holds the episode for the owner to see, once a rewind).
    expect(s.nudges).toEqual([ep.episodeId, ep.episodeId]);
    expect(await s.autopilot.state(one.projectId)).toMatchObject<Partial<AutopilotStateView>>({ state: 'WORKING', reason: 'Its segment is rendered and its Director has not reopened it, so nothing starts on it yet.' });
    // …nor where it would start a step.
    await db.script.update({ where: { id: one.scriptId }, data: { status: 'APPROVED' } });
    await storyboarded(one);
    await s.autopilot.advance(one.projectId, 'nudge');
    expect(requested).toEqual([]);
    expect(await actions(one.projectId)).toEqual([]);
    // Where its render left it: finished, not rewound, so the Director is not told.
    expect(s.nudges).toHaveLength(2);
    // A story that is not finished is not held by this.
    await storyboarded(two);
    await s.autopilot.advance(two.projectId, 'nudge');
    expect(requested).toEqual([two.projectId]);
    await db.job.updateMany({ where: { projectId: two.projectId, type: 'ANIMATION_RENDER' }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    // Reopened by its Director (its segment leaves RENDERED with the reopening, in one transaction): it goes on.
    await db.$transaction((tx) => reopenStory(tx, { episodeId: ep.episodeId, projectId: one.projectId, grantUsd: 0, reason: 'A fix after the final check (test).', by: 'director' }));
    expect((await db.episodeSegment.findFirstOrThrow({ where: { episodeId: ep.episodeId, storyProjectId: one.projectId, role: 'STORY' } })).status).toBe('PLANNED');
    expect(await db.projectEvent.count({ where: { projectId: ep.frameProjectId, type: EPISODE_STORY_REOPENED } })).toBe(4);
    await s.autopilot.advance(one.projectId, 'nudge');
    expect(requested).toEqual([two.projectId, one.projectId]);
    expect((await actions(one.projectId)).map((a) => [a.action, a.step])).toEqual([['STARTED', 'ANIMATION_RENDER']]);
  });

  it('tells a person once about a member whose episode cannot be found (code hold): nothing would ever release it', async () => {
    const s = start();
    const f = await storyAtCommission();
    await db.researchDossier.update({ where: { id: f.dossierId }, data: { status: 'APPROVED' } });
    await db.project.update({ where: { id: f.storyId }, data: { status: 'RESEARCH_COMPLETE', statusChangedAt: new Date(), episodeId: null } });
    for (let i = 0; i < 3; i++) await s.autopilot.advance(f.storyId, 'nudge');
    const acted = await actions(f.storyId);
    expect(acted.map((a) => [a.action, a.code])).toEqual([['ESCALATED', 'hold']]);
    expect(acted[0]!.message).toMatch(/^The project is a member of an episode that cannot be found: nothing starts on it/);
    expect(await jobs(f.storyId)).toEqual(['RESEARCH SUCCEEDED']);
    expect(s.nudges).toEqual([]);
  });
});

const pronounced = (ai: FakeStudioAI) => ai.calls[PRONUNCIATION_TASK] ?? 0;
/** Names of the story's narration waiting to be decided, as the narration plan lists the ones it detects (every one blocks a whole narration). */
const names = (projectId: string, terms: readonly string[] = ['Veldmoor', 'Anselm Brask']) => db.voicePronunciation.createMany({ data: terms.map((term) => ({ projectId, language: 'en', term, kind: 'NAME', source: 'DETECTED' })) });
/** The channel's own narrator (Say What? narrates only with a voice chosen for it). */
async function giveVoice(s: ReturnType<typeof start>, ep: EpisodeFrameFixture): Promise<void> {
  const narrator = await s.c.voice.createProfileFamily({ name: 'Say What narrator (test)' }, 'editor');
  await db.channel.update({ where: { id: ep.channel.channelId }, data: { voiceProfileFamilyId: narrator.familyId } });
}
const eventsOf = (projectId: string, type: string) => db.projectEvent.findMany({ where: { projectId, type }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const setStatus = (projectId: string, status: Parameters<typeof db.project.update>[0]['data']['status'], extra: Prisma.ProjectUpdateInput = {}) => db.project.update({ where: { id: projectId }, data: { status, statusChangedAt: new Date(), ...extra } });
const setEpisode = (episodeId: string, status: Prisma.EpisodeUpdateInput['status']) => db.episode.update({ where: { id: episodeId }, data: { status } });

describe('a member of an episode waits where its episode is not ready for it (planned waits, never escalations)', () => {
  it("holds a story's approved script until its episode narrates and while it is a standby; then its names are decided in one call and the narration starts", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'SCRIPTING', unnarrated: ['S1', 'S2'] });
    const story = ep.stories[0]!;
    await giveVoice(s, ep);
    await names(story.projectId);
    await setStatus(story.projectId, 'SCRIPT_APPROVED');
    const before = await jobs(story.projectId);
    for (const status of ['COMMISSIONING', 'SCRIPTING', 'ORDERING'] as const) {
      await setEpisode(ep.episodeId, status);
      await s.c.autopilot.advance(story.projectId, 'nudge');
      expect(await s.c.autopilot.state(story.projectId)).toMatchObject({ state: 'WORKING', reason: `Its episode is ${status.toLowerCase()}: stories are narrated once the running order has passed, so nothing starts on it yet.` });
    }
    // The running order has passed, and the story is a standby: still held.
    await setEpisode(ep.episodeId, 'NARRATING');
    await db.episodeCandidate.updateMany({ where: { projectId: story.projectId }, data: { status: 'STANDBY' } });
    await s.c.autopilot.advance(story.projectId, 'nudge');
    expect(await s.c.autopilot.state(story.projectId)).toMatchObject({ state: 'WORKING', reason: expect.stringMatching(/^The story is a standby: /) });
    expect(await actions(story.projectId)).toEqual([]);
    expect(await jobs(story.projectId)).toEqual(before);
    expect(await db.voiceRun.count({ where: { projectId: story.projectId } })).toBe(0);
    expect(pronounced(s.ai)).toBe(0);

    // Promoted into the episode: the production wiring's own Autopilot decides the names (one call), then narrates.
    await db.episodeCandidate.updateMany({ where: { projectId: story.projectId }, data: { status: 'ACCEPTED' } });
    await s.c.autopilot.advance(story.projectId, 'nudge');
    await s.c.autopilot.settled();
    expect(pronounced(s.ai)).toBe(1);
    const acted = await actions(story.projectId);
    expect(acted.map((a) => [a.action, a.step])).toEqual([['STARTED', 'VOICE']]);
    expect(acted[0]!.message).toMatch(/^Autopilot started the whole-script narration \(voice run 1, /);
    expect(await db.voiceRun.count({ where: { projectId: story.projectId } })).toBe(1);
    expect(await eventsOf(story.projectId, PRONUNCIATION_PASS_EVENT)).toHaveLength(1);
    expect(await db.voicePronunciation.count({ where: { projectId: story.projectId, status: { not: 'APPROVED' } } })).toBe(0);
    expect(await eventsOf(ep.frameProjectId, EPISODE_PRONUNCIATIONS_NEEDED)).toEqual([]);
  });

  it("a try of the pass that fails is not silent: one note on the episode's frame, the Director told, and the story waits for the next try", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'NARRATING', unnarrated: ['S1', 'S2'] });
    const story = ep.stories[0]!;
    await giveVoice(s, ep);
    await names(story.projectId);
    await setStatus(story.projectId, 'SCRIPT_APPROVED');
    s.ai.pronounceDown = true;
    for (let i = 0; i < 3; i++) await s.autopilot.advance(story.projectId, 'nudge');

    // One call, whatever the nudges; no narration, no escalation on the story, no owner card yet.
    expect(pronounced(s.ai)).toBe(1);
    expect(await actions(story.projectId)).toEqual([]);
    expect(await db.voiceRun.count({ where: { projectId: story.projectId } })).toBe(0);
    expect(await eventsOf(ep.frameProjectId, EPISODE_PRONUNCIATIONS_NEEDED)).toEqual([]);
    const notes = await eventsOf(ep.frameProjectId, EPISODE_PRONUNCIATION_PASS_FAILED);
    expect(notes.map((n) => n.message)).toEqual(['The pronunciation pass could not be asked about 2 name(s) of "The Clock That Ran Backwards" (try 1 of 2): overloaded (test); its narration waits for the next try, ten minutes on at the earliest']);
    expect(notes[0]!.data).toMatchObject({ episodeId: ep.episodeId, projectId: story.projectId, names: 2, attempt: 1, tries: 2 });
    expect(s.nudges).toEqual([ep.episodeId]);

    // Ten minutes on the pass answers: the names are decided and the narration starts; no second note.
    await db.projectEvent.updateMany({ where: { projectId: story.projectId, type: PRONUNCIATION_PASS_EVENT }, data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
    await s.autopilot.advance(story.projectId, 'nudge');
    expect(pronounced(s.ai)).toBe(2);
    expect((await actions(story.projectId)).map((a) => [a.action, a.step])).toEqual([['STARTED', 'VOICE']]);
    expect(await eventsOf(ep.frameProjectId, EPISODE_PRONUNCIATION_PASS_FAILED)).toHaveLength(1);
    expect(s.nudges).toEqual([ep.episodeId]);
  });

  it("leaves the names the pass is not sure of on the episode's one card, with no escalation on the story; the narration starts once the owner has decided them", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'NARRATING', unnarrated: ['S1', 'S2'] });
    const story = ep.stories[0]!;
    await giveVoice(s, ep);
    await names(story.projectId);
    await setStatus(story.projectId, 'SCRIPT_APPROVED');
    s.ai.pronunciations.push((names) => ({ terms: names.map((term) => ({ term, method: 'DEFAULT' as const, confidence: 0.5, note: 'Inferred from the spelling (test).' })) }));
    for (let i = 0; i < 3; i++) await s.autopilot.advance(story.projectId, 'nudge');

    // One call, whatever the nudges; nothing escalated on the story; one card on the frame; the Director told once.
    expect(pronounced(s.ai)).toBe(1);
    expect(await actions(story.projectId)).toEqual([]);
    expect(await db.voiceRun.count({ where: { projectId: story.projectId } })).toBe(0);
    const card = await eventsOf(ep.frameProjectId, EPISODE_PRONUNCIATIONS_NEEDED);
    expect(card).toHaveLength(1);
    expect(card[0]!.message).toBe('2 names need your pronunciation: "The Clock That Ran Backwards": Anselm Brask, Veldmoor');
    expect(s.nudges).toEqual([ep.episodeId]);

    // The owner decides each name through the voice's own route; the next look narrates, with no further call.
    const pending = await db.voicePronunciation.findMany({ where: { projectId: story.projectId, status: { not: 'APPROVED' } } });
    expect(pending).toHaveLength(2);
    for (const p of pending) await s.c.voice.updatePronunciation(p.id, { method: 'DEFAULT', pronunciation: null, status: 'APPROVED' }, 'owner');
    await s.autopilot.advance(story.projectId, 'nudge');
    expect(pronounced(s.ai)).toBe(1);
    expect((await actions(story.projectId)).map((a) => [a.action, a.step])).toEqual([['STARTED', 'VOICE']]);
  });

  it("shows the owner, beside each name the pass left, what it proposed and how sure it was in words; one tap decides it through the pronunciation route (KI-370)", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'NARRATING', unnarrated: ['S1', 'S2'] });
    const story = ep.stories[0]!;
    await giveVoice(s, ep);
    await names(story.projectId);
    await setStatus(story.projectId, 'SCRIPT_APPROVED');
    // The pass answers one name under the bar and leaves the other unanswered.
    s.ai.pronunciations.push({ terms: [{ term: 'Veldmoor', method: 'ALIAS', pronunciation: 'FELT-more', confidence: 0.72, note: 'A Dutch-looking place name; the usual reading is inferred (test).' }] });
    await s.autopilot.advance(story.projectId, 'nudge');
    expect(pronounced(s.ai)).toBe(1);
    expect(await db.voiceRun.count({ where: { projectId: story.projectId } })).toBe(0);

    const app = await buildApp(s.c);
    try {
      const page = async () => {
        const r = await app.inject({ method: 'GET', url: `/api/projects/${story.projectId}/voice` });
        expect(r.statusCode).toBe(200);
        return new Map((r.json() as VoiceView).pronunciations.map((p) => [p.term, p]));
      };
      const before = await page();
      // Only what the pass produced: its answer beside the name it left with one; nothing beside the one it did not answer.
      expect(before.get('Veldmoor')!.proposal).toEqual({ method: 'ALIAS', pronunciation: 'FELT-more', confidence: 0.72, note: 'A Dutch-looking place name; the usual reading is inferred (test).', saying: 'Say it like “FELT-more”', sureness: 'Fairly sure' });
      expect(before.get('Anselm Brask')).toMatchObject({ status: 'PENDING', proposal: null });

      // "Use this": the proposal sent as it is through the existing route decides the name; it then shows no proposal.
      const d = before.get('Veldmoor')!;
      const used = await app.inject({ method: 'PATCH', url: `/api/voice/pronunciations/${d.id}`, payload: { method: d.proposal!.method, pronunciation: d.proposal!.pronunciation, status: 'APPROVED' } });
      expect(used.statusCode).toBe(200);
      const after = await page();
      expect(after.get('Veldmoor')).toMatchObject({ status: 'APPROVED', method: 'ALIAS', pronunciation: 'FELT-more', updatedBy: expect.any(String), proposal: null });
      expect(after.get('Anselm Brask')).toMatchObject({ status: 'PENDING', proposal: null });
      // A single film's page carries no proposal at all.
      const film = await s.c.projects.createProject(tulipInput, 'test');
      await names(film.id, ['Haarlem']);
      const filmPage = (await app.inject({ method: 'GET', url: `/api/projects/${film.id}/voice` })).json() as VoiceView;
      expect(filmPage.pronunciations.map((p) => [p.term, 'proposal' in p])).toEqual([['Haarlem', false]]);
    } finally {
      await app.close();
    }
  });

  it("holds a narrated story until its episode's measured runtime is checked: no storyboard before the episode produces", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'NARRATING' });
    const story = ep.stories[0]!;
    await db.approval.create({ data: { projectId: story.projectId, gate: 'VOICE', decision: 'APPROVED', projectStatus: 'VOICE_REVIEW', voiceAssemblyId: story.voiceAssemblyId, decidedBy: 'judge' } });
    for (let i = 0; i < 2; i++) await s.autopilot.advance(story.projectId, 'nudge');
    expect(await actions(story.projectId)).toEqual([]);
    expect(await db.job.count({ where: { projectId: story.projectId, type: 'VISUAL_PLAN' } })).toBe(0);
    expect(await s.autopilot.state(story.projectId)).toMatchObject({ state: 'WORKING', reason: 'Its episode is narrating: the storyboard waits for the measured runtime, so nothing starts on it yet.' });

    await setEpisode(ep.episodeId, 'PRODUCING');
    await s.autopilot.advance(story.projectId, 'nudge');
    const acted = await actions(story.projectId);
    expect(acted.map((a) => [a.action, a.step])).toEqual([['STARTED', 'VISUAL_PLAN']]);
    expect(await db.job.count({ where: { projectId: story.projectId, type: 'VISUAL_PLAN', status: 'QUEUED' } })).toBe(1);
    expect((await s.autopilot.state(story.projectId)).reason).toBeNull();
  });

  it("starts nothing on a story estimated under the format's floor and tells its Director; a story at the floor goes on", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'NARRATING', stories: 3, unnarrated: ['S1', 'S2', 'S3'] });
    type Story = (typeof ep.stories)[number];
    const [short, fine, approved] = ep.stories as [Story, Story, Story];
    await giveVoice(s, ep);
    const format = formatOf(ChannelProfile.parse(SAY_WHAT_PROFILE_V1), 'ANTHOLOGY');
    const floor = runtimeFloorSec(format);
    expect(floor).toBe(216);

    // An approved script one second under the floor: no names decided, no narration, nothing escalated.
    await setStatus(short.projectId, 'SCRIPT_APPROVED');
    await db.script.update({ where: { id: short.scriptId }, data: { estimatedDurationSec: floor - 1 } });
    await s.autopilot.advance(short.projectId, 'SCRIPT approved');
    expect(await actions(short.projectId)).toEqual([]);
    expect(pronounced(s.ai)).toBe(0);
    expect(await db.voiceRun.count({ where: { projectId: short.projectId } })).toBe(0);
    expect(s.nudges).toEqual([ep.episodeId]);

    // An approved architecture under the floor: no script is paid for.
    await setStatus(short.projectId, 'STORY_APPROVED');
    await db.storyArchitecture.update({ where: { id: short.architectureId }, data: { estimatedDurationSec: 120 } });
    await s.autopilot.advance(short.projectId, 'STORY approved');
    expect(await actions(short.projectId)).toEqual([]);
    expect(await db.job.count({ where: { projectId: short.projectId, type: 'SCRIPT' } })).toBe(0);
    expect(s.nudges).toEqual([ep.episodeId, ep.episodeId]);

    // At the floor exactly: the story goes on (its names, then its narration).
    await setStatus(fine.projectId, 'SCRIPT_APPROVED');
    await db.script.update({ where: { id: fine.scriptId }, data: { estimatedDurationSec: floor } });
    await s.autopilot.advance(fine.projectId, 'SCRIPT approved');
    expect((await actions(fine.projectId)).map((a) => [a.action, a.step])).toEqual([['STARTED', 'VOICE']]);

    // KI-968: under it, but approved at that length by its owner: it goes on, and its Director keeps the story too.
    await setStatus(approved.projectId, 'SCRIPT_APPROVED');
    await db.script.update({ where: { id: approved.scriptId }, data: { estimatedDurationSec: floor - 1 } });
    await db.approval.create({ data: { projectId: approved.projectId, gate: 'SCRIPT', decision: 'APPROVED', projectStatus: 'SCRIPT_REVIEW', scriptId: approved.scriptId, decidedBy: 'owner' } });
    await s.autopilot.advance(approved.projectId, 'SCRIPT approved');
    expect((await actions(approved.projectId)).map((a) => [a.action, a.step])).toEqual([['STARTED', 'VOICE']]);

    // The episode's settings cannot be read: the floor is never guessed. One escalation (code config), nothing started.
    await db.episode.update({ where: { id: ep.episodeId }, data: { settings: json({ format: 'unreadable (test)' }) } });
    await setStatus(short.projectId, 'SCRIPT_APPROVED');
    for (let i = 0; i < 2; i++) await s.autopilot.advance(short.projectId, 'nudge');
    const acted = await actions(short.projectId);
    expect(acted.map((a) => [a.action, a.code])).toEqual([['ESCALATED', 'config']]);
    expect(acted[0]!.message).toMatch(/^The episode's settings cannot be read, so the story's runtime floor is unknown/);
    expect(await db.voiceRun.count({ where: { projectId: short.projectId } })).toBe(0);
  });

  it("leaves a story whose research failed to its Director (a nudge, no escalation); any other failed job is escalated as a film's is", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'COMMISSIONING' });
    const [one, two] = ep.stories as [(typeof ep.stories)[number], (typeof ep.stories)[number]];
    await db.job.create({ data: { projectId: one.projectId, type: 'RESEARCH', status: 'FAILED', phaseSeq: 1, error: 'The dossier failed its quality checks (test).', completedAt: new Date() } });
    await setStatus(one.projectId, 'FAILED', { failedFromStatus: 'RESEARCHING' });
    for (let i = 0; i < 2; i++) await s.autopilot.advance(one.projectId, 'RESEARCH failed');
    expect(await actions(one.projectId)).toEqual([]);
    expect(s.nudges).toEqual([ep.episodeId, ep.episodeId]);
    expect(await s.autopilot.state(one.projectId)).toMatchObject({ state: 'WORKING', reason: "The story's research failed: its episode decides whether it is replaced." });

    const failed = await db.job.create({ data: { projectId: two.projectId, type: 'STORY_MINING', status: 'FAILED', phaseSeq: 1, error: 'boom (test)', completedAt: new Date() } });
    await setStatus(two.projectId, 'FAILED', { failedFromStatus: 'STORY_MINING' });
    for (let i = 0; i < 2; i++) await s.autopilot.advance(two.projectId, 'STORY_MINING failed');
    const acted = await actions(two.projectId);
    expect(acted.map((a) => [a.action, a.code, a.key])).toEqual([['ESCALATED', 'job-failed', `failed:${failed.id}`]]);
    expect(acted[0]!.message).toBe('STORY_MINING failed in STORY_MINING: boom (test). Retry it or rewind the project.');
    expect(s.nudges).toEqual([ep.episodeId, ep.episodeId]);
  });

  it("stops the frame at its narration: its Director is told, and nothing is planned, rendered or packaged on it", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'PRODUCING', frameStatus: 'VOICE_COMPLETE' });
    for (let i = 0; i < 2; i++) await s.autopilot.advance(ep.frameProjectId, 'VOICE approved');
    expect(await actions(ep.frameProjectId)).toEqual([]);
    expect(await jobs(ep.frameProjectId)).toEqual([]);
    expect(s.nudges).toEqual([ep.episodeId, ep.episodeId]);
    // The statuses a frame never works in: nothing happens, nobody is nudged.
    for (const status of ['RESEARCH_COMPLETE', 'STORY_APPROVED', 'STORYBOARD_APPROVED'] as const) {
      await setStatus(ep.frameProjectId, status);
      await s.autopilot.advance(ep.frameProjectId, 'nudge');
    }
    expect(await actions(ep.frameProjectId)).toEqual([]);
    expect(await jobs(ep.frameProjectId)).toEqual([]);
    expect(s.nudges).toHaveLength(2);
    // Every member of an episode that is over starts nothing.
    await setEpisode(ep.episodeId, 'CANCELLED');
    await setStatus(ep.stories[0]!.projectId, 'RESEARCH_COMPLETE');
    await s.autopilot.advance(ep.stories[0]!.projectId, 'nudge');
    expect(await actions(ep.stories[0]!.projectId)).toEqual([]);
    expect(await s.autopilot.state(ep.stories[0]!.projectId)).toMatchObject({ state: 'WORKING', reason: 'Its episode is cancelled, so nothing starts on it yet.' });
  });
});

const REPORT = { durationMs: 4000, checks: [{ name: 'probe', ok: true, detail: '320×180, 4.00 s' }], costs: { spentUsd: 0.03, ceilingUsd: 3 } };
/** The story at STORYBOARD_APPROVED with an approved storyboard of its whole script (and, with `rendered`, one finished render of it). */
async function storyboarded(story: EpisodeFrameFixture['stories'][number], o: { rendered?: boolean } = {}) {
  await setStatus(story.projectId, 'STORYBOARD_APPROVED', { phaseSeq: 9 });
  const board = await db.storyboard.create({ data: { projectId: story.projectId, scriptId: story.scriptId, version: 1, status: 'APPROVED', scope: 'FULL' } });
  if (o.rendered) await db.animationRender.create({ data: { projectId: story.projectId, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', report: REPORT, maxCostUsd: 3, costUsd: 0.03, checksPassed: true, createdBy: 'autopilot', createdAt: new Date(Date.now() - 60_000), finishedAt: new Date() } });
  return board;
}

describe("a story's render: one at a time in its episode, and a story segment at the end", () => {
  it('waits while another story of its episode renders (no action, no escalation); of the stories that are ready at once, one takes the turn', async () => {
    // The render's estimate and request, as the animation service answers once a storyboard can be rendered ($1, its job queued).
    const requested: string[] = [];
    const animation = {
      estimate: async () => {
        await new Promise((r) => setTimeout(r, 40));
        return { blocked: null, totalUsd: 1 };
      },
      render: async (projectId: string, input: { maxCostUsd: number }) => {
        requested.push(projectId);
        expect(input.maxCostUsd).toBeGreaterThanOrEqual(1);
        const p = await project(projectId);
        await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: p.phaseSeq } });
      },
    } as unknown as AppContainer['animation'];
    const s = start({}, { animation });
    const ep = await episode({ episodeStatus: 'PRODUCING', stories: 3 });
    const [one, two, three] = ep.stories as [(typeof ep.stories)[number], (typeof ep.stories)[number], (typeof ep.stories)[number]];
    for (const story of [one, two, three]) await storyboarded(story);
    const others = [one.projectId, three.projectId];

    // Story two is rendering: the others wait, however often they are looked at.
    const rendering = await db.job.create({ data: { projectId: two.projectId, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq: 9 } });
    for (let i = 0; i < 2; i++) await Promise.all(others.map((id) => s.autopilot.advance(id, 'nudge')));
    expect(requested).toEqual([]);
    for (const id of others) expect(await actions(id)).toEqual([]);

    // Its render is done. The frame's render (or a film's) is not a story of this episode rendering: both waiting
    // stories are looked at in the same moment, and exactly one takes the turn.
    await db.job.update({ where: { id: rendering.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    await db.job.create({ data: { projectId: ep.frameProjectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 1 } });
    await Promise.all(others.map((id) => s.autopilot.advance(id, 'ANIMATION_RENDER succeeded')));
    expect(requested).toHaveLength(1);
    const [first] = requested as [string];
    const waiting = others.find((id) => id !== first)!;
    const acted = await actions(first);
    expect(acted.map((a) => [a.action, a.step])).toEqual([['STARTED', 'ANIMATION_RENDER']]);
    expect(acted[0]!.message).toMatch(/^Autopilot requested the animated render of storyboard v1 \(ceiling \$\d+\.\d\d/);
    expect(await actions(waiting)).toEqual([]);
    for (let i = 0; i < 2; i++) await s.autopilot.advance(waiting, 'nudge');
    expect(requested).toHaveLength(1);

    // …and the other takes the next.
    await db.job.updateMany({ where: { projectId: first, type: 'ANIMATION_RENDER' }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    await s.autopilot.advance(waiting, 'ANIMATION_RENDER succeeded');
    expect(requested).toEqual([first, waiting]);
    expect((await actions(waiting)).map((a) => [a.action, a.step])).toEqual([['STARTED', 'ANIMATION_RENDER']]);
  });

  it('never waits for the render turn: while another story of the episode is asking for its render, the story holds at once and its Director is told', async () => {
    const requested: string[] = [];
    const animation = {
      estimate: async () => ({ blocked: null, totalUsd: 1 }),
      render: async (projectId: string) => {
        requested.push(projectId);
        const p = await project(projectId);
        await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: p.phaseSeq } });
      },
    } as unknown as AppContainer['animation'];
    const s = start({}, { animation });
    const ep = await episode({ episodeStatus: 'PRODUCING', stories: 2 });
    const story = ep.stories[0]!;
    await storyboarded(story);

    // Another process holds the episode's render turn (it is between its look and its request).
    let letGo!: () => void;
    const asking = new Promise<void>((resolve) => (letGo = resolve));
    let taken!: () => void;
    const held = new Promise<void>((resolve) => (taken = resolve));
    const other = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`episode-render:${ep.episodeId}`}, 0))`;
        taken();
        await asking;
      },
      { timeout: 30_000 },
    );
    await held;
    const before = Date.now();
    for (let i = 0; i < 2; i++) await s.autopilot.advance(story.projectId, 'nudge');
    // Held at once (the lock used to be waited for, for as long as the other's transaction ran), with nothing recorded.
    expect(Date.now() - before).toBeLessThan(5000);
    expect(requested).toEqual([]);
    expect(await actions(story.projectId)).toEqual([]);
    expect(s.nudges.length).toBeGreaterThanOrEqual(1);
    expect(new Set(s.nudges)).toEqual(new Set([ep.episodeId]));

    // The other let the turn go without a render (it was refused, say): the next look takes it.
    letGo();
    await other;
    await s.autopilot.advance(story.projectId, 'nudge');
    expect(requested).toEqual([story.projectId]);
    expect((await actions(story.projectId)).map((a) => [a.action, a.step])).toEqual([['STARTED', 'ANIMATION_RENDER']]);
  });

  it("a render the Judge would send back is held for the owner at once: never rendered again on its own, and the next story still gets its turn", async () => {
    const requested: { projectId: string; fixes: unknown }[] = [];
    const animation = {
      estimate: async () => ({ blocked: null, totalUsd: 1 }),
      render: async (projectId: string, _input: unknown, _actor: string, extra?: { fixes?: unknown }) => {
        requested.push({ projectId, fixes: extra?.fixes ?? null });
        const p = await project(projectId);
        await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: p.phaseSeq } });
      },
    } as unknown as AppContainer['animation'];
    const s = start({}, { animation });
    const ep = await episode({ episodeStatus: 'PRODUCING' });
    const [one, two] = ep.stories as [(typeof ep.stories)[number], (typeof ep.stories)[number]];
    await storyboarded(one, { rendered: true });
    await storyboarded(two);
    s.ai.judgements.ANIMATION = [{ verdict: 'SEND_BACK', score: 6, summary: 'The last shot cuts away too soon (test).', fixes: [{ instruction: 'Hold the last shot a second longer (test).', target: 'SH003' }] }];

    // Judged once and held for the owner with the faults shot by shot (SW-049): nothing is rendered again.
    await s.autopilot.advance(one.projectId, 'ANIMATION_RENDER succeeded');
    await s.autopilot.advance(one.projectId, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(1);
    expect(await db.judgement.findMany({ where: { projectId: one.projectId, gate: 'ANIMATION' }, select: { verdict: true } })).toEqual([{ verdict: 'SEND_BACK' }]);
    expect(requested).toEqual([]);
    const acted = await actions(one.projectId);
    expect(acted.map((a) => [a.action, a.gate, a.code])).toEqual([['ESCALATED', 'ANIMATION', 'render-faults']]);
    expect(acted[0]!.message).toMatch(/^Judge found faults in the animated render of storyboard v1 \(render 1\)\. A finished render is not rendered again on its own, so they are yours to decide: SH003: Hold the last shot a second longer \(test\)\. /);

    // The held story renders nothing more, and the other story still gets its render turn.
    await s.autopilot.advance(two.projectId, 'nudge');
    expect(requested).toEqual([{ projectId: two.projectId, fixes: null }]);
    await s.autopilot.advance(one.projectId, 'nudge');
    expect(requested).toHaveLength(1);
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(1);
  });

  it('a render the Judge passes is the story segment: approved for its episode, never packaged, no Gate 2, the Director told', async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'PRODUCING' });
    const story = ep.stories[0]!;
    await storyboarded(story, { rendered: true });
    await s.autopilot.advance(story.projectId, 'ANIMATION_RENDER succeeded');
    const acted = await actions(story.projectId);
    expect(acted.map((a) => [a.action, a.gate, a.segment])).toEqual([['APPROVED', 'ANIMATION', true]]);
    expect(acted[0]!.message).toMatch(/^Judge passed the animated render of storyboard v1 \(render 1\) \(8\.0\/10\): the story segment is ready for its episode — /);
    // No titles, description or thumbnail for a story: the episode is packaged, once, by its Director.
    expect(s.ai.packagePrompts).toEqual([]);
    expect(await db.videoPackage.count({ where: { projectId: story.projectId } })).toBe(0);
    expect(s.nudges).toEqual([ep.episodeId]);
    // Nobody's Gate 2: the story's page never asks a person to approve the video.
    const state = await s.autopilot.state(story.projectId);
    expect(state.state).toBe('WORKING');
    expect(state.stage ?? '').not.toMatch(/Gate 2/);
    // Looked at again: nothing more.
    await s.autopilot.advance(story.projectId, 'nudge');
    expect(await actions(story.projectId)).toHaveLength(1);
    expect(await db.judgement.count({ where: { projectId: story.projectId, gate: 'ANIMATION' } })).toBe(1);
  });
});

/** Write the frame's first version with a scripted episode writer (its answers by task), as the SCRIPT stage does: the frame is then under review. */
async function writeFrame(frame: EpisodeFrameFixture, fixtures: Record<string, unknown>) {
  const providers = { ...createProviders(ALL_MOCK), ai: new MockAIProvider(fixtures) };
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects: new ProjectService({ db }), providers, handlers: { ...createMockStageHandlers(), SCRIPT: createScriptStage() }, retryBaseDelayMs: 0 });
  const queued = await queueFrameScriptJob(db, frame);
  await runner.drain();
  const job = await db.job.findUniqueOrThrow({ where: { id: queued.id } });
  expect(job.status, job.error ?? '').toBe('SUCCEEDED');
  expect((await project(frame.frameProjectId)).status).toBe('SCRIPT_REVIEW');
  return (await loadFrameVersion(db, frame.frameProjectId, 1))!;
}
const scriptJobs = async (projectId: string) => (await db.job.findMany({ where: { projectId, type: 'SCRIPT' }, orderBy: { createdAt: 'asc' } })).map((j) => ({ status: j.status, input: j.input as { episodeFrame?: unknown; revise?: { baseVersion: number; sections: number[]; factCheck?: boolean }; notes?: string } }));

describe("the frame's SCRIPT gate: the Autopilot takes the revision path the Judge's own checks name", () => {
  it('sends a frame no fact check has covered to a fact check alone: its words are kept, and no rewrite is paid for', async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'PRODUCING', stories: 3 });
    const fixtures = frameMockFixtures(ep.stories);
    delete fixtures[FRAME_TASKS.factCheck];
    const v1 = await writeFrame(ep, fixtures);
    expect(v1.meta.unchecked).toEqual([1, 2, 3, 4, 5]);

    await s.autopilot.advance(ep.frameProjectId, 'SCRIPT succeeded');
    // The Judge's own checks decided (no model call), and the Autopilot asked for the fact check of v1 as it stands.
    expect(s.ai.judgePrompts.SCRIPT).toBeUndefined();
    const acted = await actions(ep.frameProjectId);
    expect(acted.map((a) => [a.action, a.gate, a.revision])).toEqual([['SENT_BACK', 'SCRIPT', 'FACT_CHECK']]);
    expect(acted[0]!.message).toMatch(/^Judge sent the frame script v1 back \(1 of \d\) for a fact check of v1 as it stands: /);
    const queued = await scriptJobs(ep.frameProjectId);
    expect(queued).toHaveLength(2);
    expect(queued[1]).toEqual({ status: 'QUEUED', input: expect.objectContaining({ episodeFrame: { episodeId: ep.episodeId, orderVersion: ep.orderVersion }, revise: { baseVersion: 1, sections: [], factCheck: true } }) });
    expect((await project(ep.frameProjectId)).status).toBe('SCRIPT_DRAFT');
    // The frame is not a story: no hold, no floor, no nudge at its script gate.
    expect(s.nudges).toEqual([]);
  });

  it("sends a frame with an open critical issue, or a problem in one of its parts, to a revision of the sections the fixes name, held to the frame's reserve", async () => {
    const s = start();
    const ep = await episode({ episodeStatus: 'PRODUCING', stories: 2 });
    // The draft gives away S1's payoff in the cold open (its repair is worse, so the draft is kept): the frame's own
    // checks name the part, and the Judge's fix names its section.
    const spoiled = frameWriterOutput(ep.stories);
    spoiled.parts[0]!.blocks.splice(2, 0, storyBlock('S1', ep.stories[0]!.story.frame.landing));
    const worse = structuredClone(spoiled);
    worse.parts[1]!.blocks.push(framingBlock('It all began in 1892, and I counted 41 days.'));
    worse.parts[2]!.blocks[1]!.claimKeys = ['S2:C099'];
    const v1 = await writeFrame(ep, { [FRAME_TASKS.write]: spoiled, [FRAME_TASKS.repair]: worse, [FRAME_TASKS.factCheck]: cleanFrameFactCheck() });
    expect(v1.row.qualityPassed).toBe(false);
    expect(v1.meta.unchecked).toEqual([]);

    await s.autopilot.advance(ep.frameProjectId, 'SCRIPT succeeded');
    expect(s.ai.judgePrompts.SCRIPT).toBeUndefined();
    const acted = await actions(ep.frameProjectId);
    expect(acted.map((a) => [a.action, a.gate, a.revision])).toEqual([['SENT_BACK', 'SCRIPT', 'REVISION']]);
    expect(acted[0]!.message).toMatch(/^Judge sent the frame script v1 back \(1 of \d\) for a rewrite of section 1: Section 1 \(COLD_OPEN\): /);
    const queued = await scriptJobs(ep.frameProjectId);
    expect(queued).toHaveLength(2);
    expect(queued[1]!.status).toBe('QUEUED');
    // That part alone is rewritten: the others are copied.
    expect(queued[1]!.input.revise).toEqual({ baseVersion: 1, sections: [1] });
    expect(queued[1]!.input.notes).toMatch(/Section 1 \(COLD_OPEN\)/);
    expect((await s.autopilot.state(ep.frameProjectId)).budget).toMatchObject({ capUsd: 6, capSource: 'episode' });

    // A critical issue the fact checker left open (its own correction would spoil a payoff, so it was rejected): the
    // words are still spoken, so a fact check alone settles nothing. A revision; the fix names no section, so it is of the whole frame.
    const open = await episode({ episodeStatus: 'PRODUCING', stories: 2 });
    const fixtures = frameMockFixtures(open.stories);
    fixtures[FRAME_TASKS.factCheck] = {
      verdict: 'One critical issue (test).',
      issues: [{ ref: '1.3', severity: 'CRITICAL', kind: 'UNSUPPORTED_STATEMENT', note: 'Who kept the lamp is the story (test).' }],
      edits: [{ ref: '1.3', reason: 'test', text: 'In the winter of 1911, the Saltrock lighthouse kept shining because Maren Holt had stayed behind.', infoClass: null, claimKeys: ['S2:C001', 'S2:C005'], beatIds: null }],
      removals: [],
      insertions: [],
    };
    await writeFrame(open, fixtures);
    await s.autopilot.advance(open.frameProjectId, 'SCRIPT succeeded');
    const second = await actions(open.frameProjectId);
    expect(second.map((a) => [a.action, a.gate, a.revision])).toEqual([['SENT_BACK', 'SCRIPT', 'REVISION']]);
    expect(second[0]!.message).toMatch(/^Judge sent the frame script v1 back \(1 of \d\) for a revision of the whole script: Fact check: 1\.3: Who kept the lamp is the story/);
    const revised = await scriptJobs(open.frameProjectId);
    expect(revised[1]!.input.revise).toEqual({ baseVersion: 1, sections: [] });

    // Over the frame's reserve of $6 the revision is refused, and the refusal names the reserve.
    const other = await episode({ episodeStatus: 'PRODUCING', stories: 2 });
    await writeFrame(other, fixtures);
    await db.providerCall.create({ data: { projectId: other.frameProjectId, kind: 'AI', provider: 'test', operation: 'generateObject', status: 'SUCCEEDED', actualCostUsd: 5 } });
    await s.autopilot.advance(other.frameProjectId, 'SCRIPT succeeded');
    const refused = await actions(other.frameProjectId);
    expect(refused.map((a) => [a.action, a.code])).toEqual([['ESCALATED', 'budget'], ['ESCALATED', 'budget']]);
    expect(refused[0]!.message).toMatch(/over its budget of \$6\.00 \(the episode's reserve for its frame; \$5\.\d\d spent so far\)/);
    expect((await scriptJobs(other.frameProjectId)).map((j) => j.status)).toEqual(['SUCCEEDED']);
  });
});

describe('a single film: a send-back from the Judge is held for the owner, never rendered again (SW-049)', () => {
  it('escalates the faults as render-faults with nothing more spent, after a first render that was refused and then run', async () => {
    const requested: string[] = [];
    const animation = {
      estimate: async () => ({ blocked: null, totalUsd: 1 }),
      render: async (projectId: string) => {
        requested.push(projectId);
        await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 9 } });
      },
    } as unknown as AppContainer['animation'];
    const spend = (projectId: string, usd: number) => db.providerCall.create({ data: { projectId, kind: 'AI', provider: 'test', operation: 'generateObject', status: 'SUCCEEDED', actualCostUsd: usd } });
    // A film at L1 with an approved storyboard, $1.50 spent, under a cap of $2: its first render ($1) is refused.
    const tight = start({ STUDIO_MAX_VIDEO_COST_USD: '2' }, { animation });
    const { channelId } = await seedAnimationLibrary(db);
    const film = await tight.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
    await setProjectChannel(db, film.id, channelId);
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L1' } });
    await db.project.update({ where: { id: film.id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9, statusChangedAt: new Date() } });
    const script = await db.script.create({ data: { projectId: film.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: film.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    await spend(film.id, 1.5);
    await tight.autopilot.advance(film.id, 'nudge');
    expect(requested).toEqual([]);
    expect((await actions(film.id)).map((a) => [a.action, a.code, a.key])).toEqual([['ESCALATED', 'budget', 'budget:STORYBOARD_APPROVED:ANIMATION_RENDER:9']]);

    // The person raises the cap to $3 and nudges: the render runs ($1), and the Judge sends it back.
    const raised = start({ STUDIO_MAX_VIDEO_COST_USD: '3' }, { animation });
    await raised.autopilot.advance(film.id, 'nudge');
    expect(requested).toEqual([film.id]);
    await db.job.updateMany({ where: { projectId: film.id, type: 'ANIMATION_RENDER' }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    await db.animationRender.create({ data: { projectId: film.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', report: REPORT, maxCostUsd: 3, costUsd: 1, checksPassed: true, createdBy: 'autopilot', finishedAt: new Date() } });
    await spend(film.id, 1);
    raised.ai.judgements.ANIMATION = [{ verdict: 'SEND_BACK', score: 6, summary: 'The last shot cuts away too soon (test).', fixes: [{ instruction: 'Hold the last shot a second longer (test).', target: 'SH003' }] }];
    for (const trigger of ['ANIMATION_RENDER succeeded', 'nudge']) await raised.autopilot.advance(film.id, trigger);

    // Never rendered again on its own: the faults are the person's, shot by shot, and nothing more is spent.
    expect(requested).toEqual([film.id]);
    expect(raised.ai.judgePrompts.ANIMATION).toHaveLength(1);
    const acted = await actions(film.id);
    expect(acted.map((a) => [a.action, a.code, a.key ?? null])).toEqual([
      ['ESCALATED', 'budget', 'budget:STORYBOARD_APPROVED:ANIMATION_RENDER:9'],
      ['STARTED', undefined, null],
      ['ESCALATED', 'render-faults', null],
    ]);
    expect(acted[2]!.message).toMatch(/^Judge found faults in the animated render of storyboard v1 \(render 1\)\. A finished render is not rendered again on its own, so they are yours to decide: SH003: Hold the last shot a second longer \(test\)\. /);
    expect(acted[2]!.gate).toBe('ANIMATION');
    // The panel still sends the person to the finished video (Gate 2 is theirs); the faults are in the activity beside it.
    expect(await raised.autopilot.state(film.id)).toMatchObject<Partial<AutopilotStateView>>({ state: 'WAITING', stage: 'Gate 2: the finished video' });
  });
});
