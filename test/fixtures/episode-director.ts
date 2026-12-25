import { randomUUID } from 'node:crypto';
import { createChannel } from '../../modules/animation/src/index.ts';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '../../modules/channel/src/index.ts';
import { SAY_WHAT_PROFILE_V1 } from './say-what-profile.ts';
import { EpisodeSettings, formatOf, ChannelProfile, type CommissioningOutcome, type EpisodeCandidateStatus, type EpisodeStatus, type StoryTone } from '../../packages/core/src/index.ts';
import type { Database, Prisma } from '@docengine/database';
import { CommissionRecord, EpisodeService, loadSnapshot, recordEpisodeStatus, type AdvanceResult, type CandidateSnap, type EpisodeDirector, type EpisodeSnapshot, type MemberSnap } from '../../modules/judge/src/index.ts';
import { CLEAR_RIGHTS } from '../../modules/judge/src/testing.ts';
import { pitchScores } from '../../modules/judge/src/episodes/testing.ts';
import { EVENT, ProjectService } from '../../packages/pipeline/src/index.ts';

/**
 * Fixtures for the EpisodeDirector's tests (A5b1): an episode at Gate 1 approved with its pitched stories, the facts
 * the Autopilot and the research leave on a story (a commission, a failed research job, an approved script), a
 * driver that advances until a status, and snapshots built by hand for the handlers' pure decisions. Test text
 * throughout; nothing is paid.
 */

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const uid = () => randomUUID().slice(0, 8);

// ── The pitched stories ──────────────────────────────────────────────────────

export interface CandidateSpec {
  title: string;
  subject?: string;
  era?: string;
  region?: string;
  tone?: StoryTone;
  score?: number;
}

/**
 * Eight pitched stories, each its own subject, era and region except K6, which repeats K1's three (the spread rule
 * passes over it while K1 is held). Ranks follow the keys.
 */
export const DIRECTOR_CANDIDATES: readonly CandidateSpec[] = [
  { title: 'The Lake That Exploded', subject: 'science', era: '1980s', region: 'Cameroon', tone: 'TRAGEDY' },
  { title: 'The Molasses Wave', subject: 'history', era: '1910s', region: 'United States, Boston', tone: 'ABSURD' },
  { title: 'The Mouse Utopia', subject: 'nature', era: '1960s', region: 'United States, Maryland', tone: 'MYSTERY' },
  { title: 'The Gate to Hell', subject: 'geography', era: '1970s', region: 'Turkmenistan', tone: 'WONDER' },
  { title: 'The Dancing Plague', subject: 'medicine', era: '16th century', region: 'Holy Roman Empire, Strasbourg', tone: 'MYSTERY' },
  { title: 'The Second Lake', subject: 'science', era: '1980s', region: 'Cameroon', tone: 'TRAGEDY' },
  { title: 'The Tulip Crash', subject: 'economics', era: '17th century', region: 'Dutch Republic', tone: 'SCANDAL' },
  { title: 'The Invisible Ship', subject: 'technology', era: '1940s', region: 'United States, Philadelphia', tone: 'MYSTERY' },
];

const storyKey = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

// ── Gate 1 approved ──────────────────────────────────────────────────────────

export interface Gate1Options {
  /** The stories the episode tells (a pilot below the format's five; default the format's). */
  stories?: number;
  candidates?: readonly CandidateSpec[];
  /** The candidate keys the owner puts first at Gate 1, in order. */
  first?: string[];
  /** Candidate keys pitched as RESERVE (no project): not commissioned by rank, never re-activated without an accepted commission. */
  reserve?: string[];
  storyCapUsd?: number;
  episodeCapUsd?: number;
  /** Stop at PITCHED (Gate 1 not decided yet). */
  undecided?: boolean;
}

export interface Gate1Episode {
  channelId: string;
  channelSlug: string;
  episodeId: string;
  frameProjectId: string;
  /** Candidate ids by key. */
  candidates: Record<string, string>;
  episodes: EpisodeService;
  projects: ProjectService;
}

/**
 * Say What? (its guide from the channel module) with an episode pitched as the pitch job would leave it (the theme,
 * the candidates by rank, PITCHED, its status event), and Gate 1 approved by the owner with `first` put first: the
 * episode is COMMISSIONING and nothing is commissioned yet.
 */
export async function seedGate1Approved(db: Database, o: Gate1Options = {}): Promise<Gate1Episode> {
  const slug = `say-what-${uid()}`;
  const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  const projects = new ProjectService({ db });
  const decided: string[] = [];
  const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 20, onDecided: (id) => void decided.push(id) });
  const ep = await episodes.pitch(slug, 'owner', o.stories ? { stories: o.stories } : {});
  const specs = o.candidates ?? DIRECTOR_CANDIDATES;
  await db.episode.update({
    where: { id: ep.id },
    data: { status: 'PITCHED', theme: 'Experiments that went horribly wrong', themeKey: 'experiments-went-horribly-wrong', logline: 'Science, unsupervised (test).', whyItWorks: 'Every story turns (test).', ...(o.storyCapUsd !== undefined ? { storyCapUsd: o.storyCapUsd } : {}), ...(o.episodeCapUsd !== undefined ? { episodeCapUsd: o.episodeCapUsd } : {}) },
  });
  await recordEpisodeStatus(db, { frameProjectId: ep.frameProjectId, episodeId: ep.id, from: 'PITCHING', to: 'PITCHED', reason: 'the pitch is in (test)', by: 'pitch' });
  const candidates: Record<string, string> = {};
  for (const [i, s] of specs.entries()) {
    const key = `K${i + 1}`;
    const status: EpisodeCandidateStatus = o.reserve?.includes(key) ? 'RESERVE' : 'PITCHED';
    const row = await db.episodeCandidate.create({
      data: {
        episodeId: ep.id,
        candidateKey: key,
        storyKey: storyKey(s.title),
        status,
        title: s.title,
        subjectKey: `${s.title} (test)`,
        hook: `The moment it went wrong in ${s.title} (test).`,
        premise: `What happened in ${s.title}, and why nobody expected it (test premise).`,
        angle: 'The detail everyone skips (test).',
        evidenceNotes: 'Contemporary reports and a modern history (test).',
        subject: s.subject ?? 'science',
        era: s.era ?? '20th century',
        region: s.region ?? 'United States',
        tone: s.tone ?? 'MYSTERY',
        risks: json([{ kind: 'REAL_PEOPLE', detail: 'Name only the public officials of the time (test).' }]),
        pitchScores: json(pitchScores(s.score ?? 8)),
        pitchScore: s.score ?? 8 - i * 0.1,
        rank: i + 1,
      },
    });
    candidates[key] = row.id;
  }
  if (!o.undecided) await episodes.decide(ep.id, { decision: 'APPROVE', ...(o.first?.length ? { first: o.first } : {}) }, 'owner');
  return { channelId: channel.channelId, channelSlug: slug, episodeId: ep.id, frameProjectId: ep.frameProjectId, candidates, episodes, projects };
}

/** Say What? with an episode just made to be pitched (PITCHING, no pitch job yet: the Director's to ensure). */
export async function seedPitching(db: Database): Promise<Omit<Gate1Episode, 'candidates'>> {
  const slug = `say-what-${uid()}`;
  const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  const projects = new ProjectService({ db });
  const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 20 });
  const ep = await episodes.pitch(slug, 'owner');
  return { channelId: channel.channelId, channelSlug: slug, episodeId: ep.id, frameProjectId: ep.frameProjectId, episodes, projects };
}

// ── A story's facts ──────────────────────────────────────────────────────────

/** The story project commissioned for a candidate (throws when it has none). */
export async function storyOf(db: Database, episodeId: string, key: string): Promise<string> {
  const c = await db.episodeCandidate.findUniqueOrThrow({ where: { episodeId_candidateKey: { episodeId, candidateKey: key } } });
  if (!c.projectId) throw new Error(`${key} has no story project`);
  return c.projectId;
}

/** The research the Director queued has run (its job SUCCEEDED) and left a dossier in review: RESEARCH_REVIEW. */
export async function researched(db: Database, projectId: string): Promise<{ dossierId: string; jobId: string }> {
  const queued = await db.job.findFirst({ where: { projectId, type: 'RESEARCH', status: { in: ['QUEUED', 'RUNNING'] } }, orderBy: { createdAt: 'desc' } });
  const job = queued
    ? await db.job.update({ where: { id: queued.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } })
    : await db.job.create({ data: { projectId, type: 'RESEARCH', status: 'SUCCEEDED', phaseSeq: 1, completedAt: new Date() } });
  const version = (await db.researchDossier.count({ where: { projectId } })) + 1;
  const dossier = await db.researchDossier.create({
    data: {
      projectId,
      version,
      status: 'IN_REVIEW',
      summary: 'What the sources say happened, in order (test).',
      content: json({ timeline: ['1932-11-02 first event (test)', '1932-11-13 second event (test)'] }),
      qualityReport: json({ passed: true, checks: [{ id: 'claims', status: 'PASS', label: 'Claims', detail: '3 claims' }], coherenceIssues: [] }),
      qualityPassed: true,
      jobId: job.id,
    },
  });
  const n = uid();
  const primary = await db.source.create({ data: { projectId, sourceType: 'PRIMARY', title: 'The record of the time (test)', url: `https://example.org/${n}/1`, normalizedUrl: `example.org/${n}/1`, domain: 'example.org', publishedDate: '1932', citation: 'The record of the time (test)' } });
  const claims: [string, 'KEY' | 'SUPPORTING', string][] = [
    ['C001', 'KEY', 'The first event happened as the record says (test).'],
    ['C002', 'KEY', 'The second event followed eleven days later (test).'],
    ['C003', 'SUPPORTING', 'It was over within a week (test).'],
  ];
  for (const [i, [claimKey, importance, statement]] of claims.entries()) {
    await db.researchClaim.create({ data: { dossierId: dossier.id, claimKey, importance, statement, claimType: 'EVENT', verdict: 'ESTABLISHED', confidence: 'HIGH', sortOrder: i + 1, citations: { create: [{ sourceId: primary.id, stance: 'SUPPORTS' }] } } });
  }
  await db.project.update({ where: { id: projectId }, data: { status: 'RESEARCH_REVIEW', statusChangedAt: new Date() } });
  return { dossierId: dossier.id, jobId: job.id };
}

/** The research the Director queued FAILED after its retries with `error` (as the runner leaves it): the project FAILED from RESEARCHING. */
export async function researchFailed(db: Database, projectId: string, error: string): Promise<string> {
  const queued = await db.job.findFirst({ where: { projectId, type: 'RESEARCH' }, orderBy: { createdAt: 'desc' } });
  const job = queued
    ? await db.job.update({ where: { id: queued.id }, data: { status: 'FAILED', error, completedAt: new Date() } })
    : await db.job.create({ data: { projectId, type: 'RESEARCH', status: 'FAILED', error, phaseSeq: 1, completedAt: new Date() } });
  await db.project.update({ where: { id: projectId }, data: { status: 'FAILED', failedFromStatus: 'RESEARCHING', statusChangedAt: new Date() } });
  return job.id;
}

const VERDICT: Record<CommissioningOutcome, 'PASS' | 'SEND_BACK' | 'REJECT'> = { ACCEPTED: 'PASS', MORE_RESEARCH: 'SEND_BACK', RESERVE: 'REJECT', REJECTED: 'REJECT' };

/** The band code gives each outcome's score here. */
const BANDS = { ACCEPTED: 'STRONG', MORE_RESEARCH: 'REVIEW', RESERVE: 'REVIEW', REJECTED: 'REJECT' } as const satisfies Record<CommissioningOutcome, string>;

export interface ScriptedCommissionFact {
  score?: number;
  /** A re-run on an existing dossier (writes no ledger row). */
  rerun?: boolean;
  /** Advice only (the Director derives nothing from it). */
  advisory?: boolean;
  /** ACCEPTED: record the research approval the Autopilot makes as the Judge (default true). */
  approve?: boolean;
  /** The research run judged (the record's jobId). */
  jobId?: string;
}

/**
 * The COMMISSION judgement of a story as the Judge and the Autopilot record it: the judgement, its JUDGEMENT_RECORDED
 * event carrying the commission record (what code decided), and, for ACCEPTED, the research approval as the Judge.
 * A null outcome is a commission the Judge did not decide (ESCALATE, the record's outcome null): the story waits at
 * its research gate for a person. The candidate and the ledger are left to the Director.
 */
export async function scriptCommission(db: Database, projectId: string, outcome: CommissioningOutcome | null, o: ScriptedCommissionFact = {}): Promise<string> {
  const dossier = await db.researchDossier.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });
  const candidate = await db.episodeCandidate.findFirst({ where: { projectId } });
  const score = o.score ?? (outcome === 'ACCEPTED' ? 8.6 : outcome === 'MORE_RESEARCH' ? 7.8 : outcome === 'RESERVE' || outcome === null ? 7.6 : 5.2);
  const scores = Object.fromEntries(['curiosity', 'narrative-depth', 'evidence', 'visual-potential', 'originality', 'runtime'].map((k) => [k, score]));
  const record = CommissionRecord.parse({
    outcome,
    band: outcome ? BANDS[outcome] : null,
    score,
    mean: score,
    scores,
    hardFailures: [],
    resolvable: outcome !== 'REJECTED',
    brief: outcome === 'MORE_RESEARCH' ? 'Find a primary account (test).' : null,
    reason: outcome ? `The commission: ${outcome.toLowerCase()} (test)` : 'Not decided: the rights need counsel (test)',
    notes: [],
    rights: CLEAR_RIGHTS,
    evidence: { claimKeys: ['C001'], sourceIds: [] },
    runtime: null,
    moreResearchUsed: outcome === 'MORE_RESEARCH' ? 1 : 0,
    rerun: o.rerun ?? false,
    advisory: o.advisory ?? false,
    guideVersion: 1,
    jobId: o.jobId ?? dossier?.jobId ?? null,
    candidateId: candidate?.id ?? null,
    storyKey: candidate?.storyKey ?? null,
  });
  const j = await db.judgement.create({
    data: {
      projectId,
      gate: 'COMMISSION',
      artifactKind: 'research_dossier',
      artifactId: dossier?.id ?? randomUUID(),
      artifactVersion: dossier?.version ?? 1,
      verdict: outcome ? VERDICT[outcome] : 'ESCALATE',
      summary: `Commission ${outcome ? outcome.toLowerCase() : 'escalated'} (test).`,
      score,
      rubricVersion: 'commission-test',
      rubric: json({}),
      autonomyLevel: 'L1',
      advisory: o.advisory ?? false,
    },
  });
  await db.projectEvent.create({ data: { projectId, type: EVENT.JUDGEMENT_RECORDED, message: `Judge on the research dossier: ${j.verdict} (test)`, data: json({ judgementId: j.id, gate: 'COMMISSION', artifactId: j.artifactId, version: j.artifactVersion, verdict: j.verdict, score, advisory: j.advisory, commission: record }) } });
  if (outcome === 'ACCEPTED' && o.approve !== false && !o.advisory) {
    await db.approval.create({ data: { projectId, gate: 'RESEARCH', decision: 'APPROVED', decidedBy: 'judge', projectStatus: 'RESEARCH_REVIEW', ...(dossier ? { dossierId: dossier.id } : {}) } });
    if (dossier) await db.researchDossier.update({ where: { id: dossier.id }, data: { status: 'APPROVED' } });
    await db.project.update({ where: { id: projectId }, data: { status: 'RESEARCH_COMPLETE', statusChangedAt: new Date() } });
  }
  return j.id;
}

/** A person approves the story's research on its own project (the gate the Judge escalated): RESEARCH_COMPLETE. */
export async function researchApprovedBy(db: Database, projectId: string, by: string): Promise<void> {
  const dossier = await db.researchDossier.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });
  await db.approval.create({ data: { projectId, gate: 'RESEARCH', decision: 'APPROVED', decidedBy: by, projectStatus: 'RESEARCH_REVIEW', ...(dossier ? { dossierId: dossier.id } : {}) } });
  if (dossier) await db.researchDossier.update({ where: { id: dossier.id }, data: { status: 'APPROVED' } });
  await db.project.update({ where: { id: projectId }, data: { status: 'RESEARCH_COMPLETE', statusChangedAt: new Date() } });
}

/**
 * The story's architecture and script approved, as the Autopilot leaves an episode's story (held at SCRIPT_APPROVED
 * until its episode narrates), each estimated at `estimatedSec` (default 330 s, inside a Say What? story's minutes).
 */
export async function scriptApproved(db: Database, projectId: string, o: { estimatedSec?: number; stage?: 'STORY' | 'SCRIPT'; by?: string } = {}): Promise<void> {
  const sec = o.estimatedSec ?? 330;
  const story = await db.storyArchitecture.create({ data: { projectId, version: 1, status: 'APPROVED', content: json({ test: true }), estimatedDurationSec: sec, qualityPassed: true } });
  const approved = (at: { gate: 'STORY'; storyId: string } | { gate: 'SCRIPT'; scriptId: string }) =>
    o.by ? db.approval.create({ data: { projectId, ...at, decision: 'APPROVED', decidedBy: o.by, projectStatus: `${at.gate}_REVIEW` } }) : null;
  await approved({ gate: 'STORY', storyId: story.id });
  if (o.stage === 'STORY') {
    await db.project.update({ where: { id: projectId }, data: { status: 'STORY_APPROVED', statusChangedAt: new Date() } });
    return;
  }
  const script = await db.script.create({ data: { projectId, storyId: story.id, version: 1, status: 'APPROVED', title: 'A story (test)', estimatedDurationSec: sec, qualityPassed: true } });
  await approved({ gate: 'SCRIPT', scriptId: script.id });
  await db.project.update({ where: { id: projectId }, data: { status: 'SCRIPT_APPROVED', statusChangedAt: new Date() } });
}

// ── Driving the Director ─────────────────────────────────────────────────────

/** Advances until the episode is `status` (or `max` advances); returns every advance's result. */
export async function driveUntil(director: Pick<EpisodeDirector, 'advance'>, db: Database, episodeId: string, status: EpisodeStatus, max = 12): Promise<AdvanceResult[]> {
  const results: AdvanceResult[] = [];
  for (let i = 0; i < max; i++) {
    const e = await db.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { status: true } });
    if (e.status === status) return results;
    results.push(await director.advance(episodeId, 'test'));
  }
  const e = await db.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { status: true, holdReason: true } });
  if (e.status !== status) throw new Error(`The episode is ${e.status}${e.holdReason ? ` (held: ${e.holdReason})` : ''} after ${max} advances, not ${status}: ${JSON.stringify(results.map((r) => r.waiting))}`);
  return results;
}

/** The episode's snapshot as the Director reads it. */
export async function stored(db: Database, episodeId: string): Promise<EpisodeSnapshot> {
  const s = await loadSnapshot(db, episodeId);
  if (!s) throw new Error(`episode ${episodeId} cannot be found`);
  return s;
}

// ── Snapshots by hand (the handlers' pure decisions) ─────────────────────────

// The Director's pure decisions on Say What?'s anthology before its title flash (SW-033): their runtime numbers were
// worked out on its 182.5 s frame. The channels these fixtures make in the database have the canonical profile.
const SETTINGS = (() => {
  const profile = ChannelProfile.parse(SAY_WHAT_PROFILE_V1);
  const format = formatOf(profile, 'ANTHOLOGY');
  return EpisodeSettings.parse({ format, commissioning: profile.editorial.commissioning, pilot: false, runtimeMinutes: format.totalMinutes, research: null, estimates: null });
})();

/** A pitched candidate of a hand-made snapshot (K<n>, rank n). */
export function candidateSnap(n: number, o: Partial<CandidateSnap> = {}): CandidateSnap {
  const spec = DIRECTOR_CANDIDATES[(n - 1) % DIRECTOR_CANDIDATES.length]!;
  return {
    id: `cand-${n}`,
    key: `K${n}`,
    storyKey: storyKey(spec.title),
    status: 'PITCHED',
    rank: n,
    title: spec.title,
    subjectKey: spec.title,
    subject: spec.subject ?? 'science',
    era: spec.era ?? '20th century',
    region: spec.region ?? 'United States',
    projectId: null,
    commissionScore: null,
    band: null,
    ...o,
  };
}

/** A story project of a hand-made snapshot, for candidate `n` (project `proj-<n>`, researching). */
export function memberSnap(n: number, o: Partial<MemberSnap> = {}): MemberSnap {
  return {
    projectId: `proj-${n}`,
    candidateId: `cand-${n}`,
    candidateKey: `K${n}`,
    title: DIRECTOR_CANDIDATES[(n - 1) % DIRECTOR_CANDIDATES.length]!.title,
    status: 'RESEARCHING',
    failedFromStatus: null,
    archived: false,
    phaseSeq: 1,
    autopilotBusy: false,
    activeJobs: ['RESEARCH'],
    lastResearchJob: { id: `job-${n}`, status: 'RUNNING', error: null, completedAt: null },
    commissions: [],
    undecidedCommission: null,
    segmentStatus: null,
    architecture: null,
    script: null,
    ...o,
  };
}

/** A snapshot of an episode (COMMISSIONING, 5 stories, the eight candidates pitched), with `partial` over it. */
export function snapshotOf(partial: Partial<Omit<EpisodeSnapshot, 'episode'>> & { episode?: Partial<EpisodeSnapshot['episode']> } = {}): EpisodeSnapshot {
  const now = new Date('2026-12-04T12:00:00.000Z');
  const { episode, ...rest } = partial;
  return {
    now,
    episode: {
      id: '00000000-0000-7000-8000-000000000001',
      channelId: '00000000-0000-7000-8000-000000000002',
      channel: { name: 'Say What?', status: 'ACTIVE' },
      guideVersion: 1,
      status: 'COMMISSIONING',
      theme: 'Experiments that went horribly wrong',
      storiesTarget: 5,
      pitchedStories: 5,
      frameProjectId: 'frame',
      orderVersion: 0,
      replacementsUsed: 0,
      repitchesUsed: 0,
      holdReason: null,
      heldAt: null,
      storyCapUsd: 16,
      episodeCapUsd: 110,
      settings: SETTINGS,
      ...episode,
    },
    frame: { status: 'IDEA', archived: false, activeJobs: [] },
    candidates: DIRECTOR_CANDIDATES.map((_, i) => candidateSnap(i + 1)),
    members: [],
    pitchJobs: [{ id: 'pitch-1', status: 'SUCCEEDED', mode: 'INITIAL', error: null, createdAt: new Date(now.getTime() - 3_600_000), completedAt: new Date(now.getTime() - 3_500_000), result: null }],
    named: null,
    ledgerKeys: [],
    escalations: [],
    resumes: [],
    budget: { committedUsd: 6, capUsd: 110, headroomUsd: 104, storyCapUsd: 16 },
    ...rest,
  };
}

/** A decisive commission of a hand-made member (its record as code decided it). */
export function commissionSnap(outcome: CommissioningOutcome, o: { judgementId?: string; at?: Date; approved?: boolean; rerun?: boolean } = {}): MemberSnap['commissions'][number] {
  const score = outcome === 'ACCEPTED' ? 8.6 : outcome === 'MORE_RESEARCH' ? 7.8 : outcome === 'RESERVE' ? 7.6 : 5.2;
  return {
    judgementId: o.judgementId ?? `judgement-${outcome.toLowerCase()}`,
    createdAt: o.at ?? new Date('2026-12-04T11:00:00.000Z'),
    dossierVersion: 1,
    researchApproved: o.approved ?? outcome === 'ACCEPTED',
    record: CommissionRecord.parse({
      outcome,
      band: BANDS[outcome],
      score,
      mean: score,
      scores: { curiosity: score },
      hardFailures: [],
      resolvable: outcome !== 'REJECTED',
      brief: null,
      reason: `The commission: ${outcome.toLowerCase()} (test)`,
      notes: [],
      rights: CLEAR_RIGHTS,
      evidence: { claimKeys: [], sourceIds: [] },
      runtime: null,
      moreResearchUsed: 0,
      rerun: o.rerun ?? false,
      advisory: false,
      guideVersion: 1,
      jobId: 'job-research',
      candidateId: null,
      storyKey: null,
    }),
  };
}
