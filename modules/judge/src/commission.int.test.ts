import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide, type EpisodeSettings } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { EVENT, ProjectService } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { loadCommission, loadGateArtifact, type ArtifactDeps } from './artifacts.ts';
import { researchEstimateUsd } from './budget.ts';
import { RIGHTS_HARD_FAILURE, commissionRecordOf, commissionRubric } from './commissioning.ts';
import { Judge, commissionRecordFor } from './judge.ts';
import { CLEAR_RIGHTS, FakeStudioAI } from './testing.ts';

/**
 * The COMMISSION gate end to end on the database (§3.2): a researched story of an episode is judged on its channel's
 * commissioning (the episode's snapshot), the scripted model gives scores and a rights screen but no verdict, code
 * decides, and the decision is recorded with the judgement's event for the Director. Mock providers only.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const projects = new ProjectService({ db });

const ANTHOLOGY = {
  key: 'ANTHOLOGY',
  label: 'Five-story anthology',
  totalMinutes: { min: 25, max: 36 },
  stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } },
  parts: [
    { part: 'COLD_OPEN', seconds: { min: 30, max: 60 } },
    { part: 'INTRO', seconds: { min: 20, max: 40 } },
    { part: 'STORY', seconds: null },
    { part: 'TRANSITION', seconds: { min: 5, max: 15 } },
    { part: 'CONCLUSION', seconds: { min: 45, max: 90 } },
  ],
};
const COMMISSIONING = {
  criteria: [
    { key: 'curiosity', label: 'Curiosity and clickability', weight: 0.2, guidance: 'would a curious viewer click this story and need to know how it ends?' },
    { key: 'narrative-depth', label: 'Narrative depth', weight: 0.2, guidance: 'does it have a beginning, development, escalation and a payoff?' },
    { key: 'evidence', label: 'Evidence quality', weight: 0.2, guidance: 'can every central claim be supported from good sources?' },
    { key: 'visual-potential', label: 'Visual potential', weight: 0.15, guidance: 'can it be told in strong illustrated scenes?' },
    { key: 'originality', label: 'Originality', weight: 0.15, guidance: "is it fresh against the channel's stories and the obvious takes?" },
    { key: 'runtime', label: 'Runtime viability', weight: 0.1, guidance: 'does it sustain four honest minutes without padding?' },
  ],
  strongAt: 8.5,
  reviewAt: 7.5,
  hardFailures: ['The central claims cannot be supported', 'The evidence is insufficient', 'The runtime would need padding', 'The title would need exaggeration', 'It duplicates existing work without a meaningful new angle', 'Rights or policy issues cannot be resolved'],
};
const SINGLE_FILM = HISTORY_ECONOMICS_PROFILE.editorial.formats[0]!;
const settings: EpisodeSettings = { format: ANTHOLOGY as EpisodeSettings['format'], commissioning: COMMISSIONING, pilot: false, runtimeMinutes: { min: 25, max: 36 }, research: null, estimates: null };
const BRIEF = 'Find the parliamentary record of the 1932 campaign and a primary account of the second operation.';

const unused = () => {
  throw new Error('not read at COMMISSION');
};
const deps = (ai: FakeStudioAI) => ({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } });
const options = { level: 'L1' as const, advisory: false, capUsd: 15 };

/** A Say What?-like channel, an episode with its frame, and one story researched and under review at COMMISSION. */
async function setup() {
  const channel = await db.channel.create({ data: { slug: 'say-what', name: 'Say What?' } });
  const g = await db.channelStyleGuide.create({
    data: {
      channelId: channel.id,
      version: 1,
      visualStyle: json(guide.visualStyle),
      captionStyle: json(guide.captionStyle),
      musicTone: json(guide.musicTone),
      pacing: json(guide.pacing),
      rules: json(guide.rules),
      profile: json({ editorial: { formats: [ANTHOLOGY, SINGLE_FILM], defaultFormat: 'ANTHOLOGY', commissioning: COMMISSIONING } }),
    },
  });
  const pin = { channelId: channel.id, channelGuideId: g.id, format: 'ANTHOLOGY' };
  const frame = await projects.createProject({ title: 'Episode (pitching)', topic: 'An anthology of true stories' }, 'director', { kind: 'EPISODE_FRAME', ...pin });
  const episode = await db.episode.create({ data: { channelId: channel.id, channelGuideId: g.id, frameProjectId: frame.id, storyCapUsd: 16, episodeCapUsd: 90, createdBy: 'director', settings: json(settings) } });
  await db.project.update({ where: { id: frame.id }, data: { episodeId: episode.id } });
  const story = await projects.createProject({ title: 'The Great Emu War', topic: 'Australia, 1932', targetMinutesMin: 4, targetMinutesMax: 7 }, 'director', { kind: 'EPISODE_STORY', episodeId: episode.id, ...pin });
  await db.project.update({ where: { id: story.id }, data: { status: 'RESEARCH_REVIEW' } });
  const candidate = await db.episodeCandidate.create({
    data: {
      episodeId: episode.id,
      candidateKey: 'K1',
      storyKey: 'great-emu-war-1932',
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
  /** A research round's dossier (version `version`), with its claims citing the story's sources. */
  const research = async (version: number, status: 'IN_REVIEW' | 'APPROVED' = 'IN_REVIEW') => {
    const dossier = await db.researchDossier.create({
      data: {
        projectId: story.id,
        version,
        status,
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
    return dossier;
  };
  const dossier = await research(1);
  const catalogued = (title: string, qaStatus: string) =>
    db.catalogueStory.create({
      data: { channelId: channel.id, projectId: crypto.randomUUID(), storyKey: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title, subject: 'history', era: '1510s', region: 'Strasbourg', tone: 'MYSTERY', dossierId: crypto.randomUUID(), storyId: crypto.randomUUID(), scriptId: crypto.randomUUID(), voiceAssemblyId: crypto.randomUUID(), storyboardId: crypto.randomUUID(), animationRenderId: crypto.randomUUID(), durationMs: 300_000, qaStatus, originalEpisodeId: crypto.randomUUID(), commissionScore: 8.9 },
    });
  await catalogued('The Dancing Plague of 1518', 'EPISODE_QA_PASSED');
  await catalogued('A Story Taken Down', 'WITHDRAWN');
  /** The further round a send-back starts, run to its new dossier: the judged version rejected, the next one in review. */
  const furtherRound = async (from: { id: string; version: number }) => {
    await db.researchDossier.update({ where: { id: from.id }, data: { status: 'REJECTED' } });
    return research(from.version + 1);
  };
  return { channel, guide: g, episode, story, candidate, job, dossier, research, furtherRound };
}

describe('the COMMISSION gate', () => {
  it("commissions a strong story: the digest, the prompt, code's PASS, and the decision on the judgement's event", async () => {
    const s = await setup();
    // A resurfaced candidate's case for itself: the pitch writer's reasoning, like its evidence notes and self-scores.
    await db.episodeCandidate.update({ where: { id: s.candidate.id }, data: { newEvidence: 'A newly digitised war diary settles the count.' } });
    const ai = new FakeStudioAI();
    const r = (await new Judge(deps(ai)).judge(s.story.id, 'COMMISSION', options))!;
    expect(r.judgement).toMatchObject({ gate: 'COMMISSION', verdict: 'PASS', score: 9, precheck: false, artifactKind: 'research_dossier', artifactId: s.dossier.id, artifactVersion: 1, rubricVersion: 'commission.1+guide.1' });
    expect(r.artifact.label).toBe('the commission of "The Great Emu War" (research dossier v1)');

    // What the Judge is shown: the candidate as pitched (never the pitch writer's self-scores or reasoning, §1.1),
    // the probe, the key claims with their source tiers, the catalogue (not what was withdrawn), the runtime model and
    // the profile's hard failures by number.
    const prompt = ai.judgePrompts.COMMISSION![0]!;
    expect(prompt).toContain(
      '## The candidate as pitched\nK1 "The Great Emu War" (Great Emu War, 1932) · history · 1930s · Australia · ABSURD\nHook: An army went to war with birds, and the birds won.\nPremise: In 1932 soldiers with machine guns were sent against twenty thousand emus in Western Australia.\nAngle: What the official reports admit about who won.\n\n## Discovery probe',
    );
    for (const withheld of ['estimate', 'weighted', '7.05', 'curiosity 8', 'Evidence notes', 'Parliamentary debates and newspaper reports of the time', 'war diary']) expect(prompt).not.toContain(withheld);
    expect(prompt).toContain('2 searches, 17 results, 3 on the research');
    expect(prompt).toContain('## Key claims (2 of 3; by verdict: ESTABLISHED 2, DISPUTED 1)\n- C001 [ESTABLISHED · HIGH] (EVENT) Soldiers with two machine guns');
    expect(prompt).toContain('· S2 tier 4, S1 tier 1 contradicts');
    expect(prompt).toContain('- S1 tier 1 PRIMARY: "Parliamentary debates, 1932" (example.org, 1932)');
    expect(prompt).toContain("## The channel's catalogue (1 story made: for originality)\n- The Dancing Plague of 1518 (the-dancing-plague-of-1518)");
    expect(prompt).not.toContain('A Story Taken Down');
    expect(prompt).toContain('2 key claims × 30 s + a hook of 20 s, a reveal of 15 s and an ending of 10 s = 105 s (1 min 45 s), against a story of 4–7 minutes: short of it');
    expect(prompt).toContain('# Hard failures (flag one by its number only when the dossier shows that it applies)\n1. The central claims cannot be supported\n');
    expect(prompt).not.toMatch(/\bbar\b/);

    // The call is on the ledger with its own schema and prompt version.
    const call = await db.providerCall.findFirstOrThrow({ where: { projectId: s.story.id, operation: 'generateObject' } });
    expect(call.request).toEqual({ task: 'judge.commission', promptVersion: 'commission.1', rubric: 'commission.1+guide.1', artifact: { kind: 'research_dossier', id: s.dossier.id, version: 1 } });
    expect(call.response).toEqual({ scores: 6, hardFailures: [], resolvable: true, needsCounsel: false });

    // The decision the Director derives the candidate and the ledger from, in the judgement's own event.
    const record = await commissionRecordFor(db, r.judgement.id);
    expect(record).toMatchObject({
      outcome: 'ACCEPTED',
      band: 'STRONG',
      score: 9,
      scores: { curiosity: 9, 'narrative-depth': 9, evidence: 9, 'visual-potential': 9, originality: 9, runtime: 9 },
      hardFailures: [],
      resolvable: true,
      brief: null,
      guideVersion: 1,
      jobId: s.job.id,
      candidateId: s.candidate.id,
      storyKey: 'great-emu-war-1932',
      moreResearchUsed: 0,
      rerun: false,
      advisory: false,
      runtime: { keyClaims: 2, estimatedSec: 105, minutes: { min: 4, max: 7 }, fit: 'SHORT' },
      rights: CLEAR_RIGHTS,
    });
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: s.story.id, type: EVENT.JUDGEMENT_RECORDED } });
    expect(event.data).toMatchObject({ judgementId: r.judgement.id, gate: 'COMMISSION', verdict: 'PASS', score: 9 });
    expect(commissionRecordOf(event.data)).toEqual(record);
  });

  it("reads a commission's record from its own project's events only, and only a COMMISSION judgement's", async () => {
    const s = await setup();
    const r = (await new Judge(deps(new FakeStudioAI())).judge(s.story.id, 'COMMISSION', options))!;
    const own = (await commissionRecordFor(db, r.judgement.id))!;
    expect(own).toMatchObject({ outcome: 'ACCEPTED' });

    // An event of another project naming the same judgement (even an earlier one) is never read.
    const other = await projects.createProject(tulipInput, 'test');
    const forged = json({ judgementId: r.judgement.id, gate: 'COMMISSION', commission: { ...own, outcome: 'REJECTED' } });
    await db.projectEvent.create({ data: { projectId: other.id, type: EVENT.JUDGEMENT_RECORDED, message: 'not this one', createdAt: new Date(Date.now() - 60_000), data: forged } });
    expect(await commissionRecordFor(db, r.judgement.id)).toEqual(own);

    // Another gate's judgement has no commission record, whatever its event says; nor has an unknown one.
    const research = await db.judgement.create({
      data: { projectId: other.id, gate: 'RESEARCH', artifactKind: 'research_dossier', artifactId: crypto.randomUUID(), verdict: 'PASS', summary: 's', rubricVersion: 'research.1', rubric: json({}), autonomyLevel: 'L1' },
    });
    await db.projectEvent.create({ data: { projectId: other.id, type: EVENT.JUDGEMENT_RECORDED, message: 'a research judgement', data: json({ judgementId: research.id, commission: own }) } });
    expect(await commissionRecordFor(db, research.id)).toBeNull();
    expect(await commissionRecordFor(db, crypto.randomUUID())).toBeNull();
  });

  it('sends a REVIEW story back once for more research, then puts it in reserve', async () => {
    const s = await setup();
    const ai = new FakeStudioAI();
    const judge = new Judge(deps(ai));
    ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    const first = (await judge.judge(s.story.id, 'COMMISSION', options))!;
    expect(first.judgement).toMatchObject({ verdict: 'SEND_BACK', score: 8.6, fixes: [{ instruction: BRIEF, target: null }] });
    expect(await commissionRecordFor(db, first.judgement.id)).toMatchObject({ outcome: 'MORE_RESEARCH', band: 'REVIEW', brief: BRIEF, moreResearchUsed: 0 });

    // The Autopilot sends it back (A6) and the second round's dossier is judged: its one round is used.
    await db.projectEvent.create({ data: { projectId: s.story.id, type: EVENT.AUTOPILOT_ACTION, message: 'Judge sent the research back for more research', data: json({ action: 'SENT_BACK', gate: 'COMMISSION', judgementId: first.judgement.id }) } });
    await db.project.update({ where: { id: s.story.id }, data: { metadata: json({ editorialBrief: [BRIEF] }) } });
    ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    const second = (await judge.judge(s.story.id, 'COMMISSION', options))!;
    expect(second.judgement).toMatchObject({ verdict: 'REJECT', fixes: [] });
    expect(await commissionRecordFor(db, second.judgement.id)).toMatchObject({ outcome: 'RESERVE', band: 'REVIEW', brief: null, moreResearchUsed: 1 });
    expect(ai.judgePrompts.COMMISSION![1]).toContain(`## Briefs this research was given\n- ${BRIEF}`);
  });

  it("counts the round from the judgement that sent it back when the Autopilot's event was never written (a crash)", async () => {
    const s = await setup();
    const ai = new FakeStudioAI();
    const judge = new Judge(deps(ai));
    ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    const first = (await judge.judge(s.story.id, 'COMMISSION', options))!;
    expect(first.judgement).toMatchObject({ verdict: 'SEND_BACK', artifactVersion: 1 });

    // Judged again before any further round ran (the same dossier): no round is used yet.
    ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    const again = (await judge.judge(s.story.id, 'COMMISSION', options))!;
    expect(await commissionRecordFor(db, again.judgement.id)).toMatchObject({ outcome: 'MORE_RESEARCH', moreResearchUsed: 0 });

    // The Autopilot started the further round and stopped before its SENT_BACK event: the round's dossier exists.
    const v2 = await s.furtherRound(s.dossier);
    expect(await db.projectEvent.count({ where: { projectId: s.story.id, type: EVENT.AUTOPILOT_ACTION } })).toBe(0);
    ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    const second = (await judge.judge(s.story.id, 'COMMISSION', options))!;
    expect(second.judgement).toMatchObject({ verdict: 'REJECT', artifactId: v2.id, artifactVersion: 2 });
    expect(await commissionRecordFor(db, second.judgement.id)).toMatchObject({ outcome: 'RESERVE', moreResearchUsed: 1 });
  });

  it('never counts an advisory send-back as a round (nothing acted on it)', async () => {
    const s = await setup();
    const ai = new FakeStudioAI();
    const judge = new Judge(deps(ai));
    ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    const advice = (await judge.judge(s.story.id, 'COMMISSION', { ...options, level: 'L0', advisory: true }))!;
    expect(advice.judgement).toMatchObject({ verdict: 'SEND_BACK', advisory: true });
    // Its record says it is advice, so the Director derives nothing from it.
    expect(await commissionRecordFor(db, advice.judgement.id)).toMatchObject({ outcome: 'MORE_RESEARCH', advisory: true });
    await s.furtherRound(s.dossier);
    ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    const acted = (await judge.judge(s.story.id, 'COMMISSION', options))!;
    expect(await commissionRecordFor(db, acted.judgement.id)).toMatchObject({ outcome: 'MORE_RESEARCH', moreResearchUsed: 0, advisory: false });
  });

  it("re-runs an accepted story's commission on its approved dossier (§3.7): never more research, anything but PASS stays in reserve", async () => {
    const s = await setup();
    const ai = new FakeStudioAI();
    const judge = new Judge(deps(ai));
    expect((await judge.judge(s.story.id, 'COMMISSION', options))!.judgement.verdict).toBe('PASS');
    // The PASS was applied: the research is approved (so the rounds' window starts again), its dossier with it.
    await db.researchDossier.update({ where: { id: s.dossier.id }, data: { status: 'APPROVED' } });
    await db.approval.create({ data: { projectId: s.story.id, gate: 'RESEARCH', decision: 'APPROVED', decidedBy: 'judge', projectStatus: 'RESEARCH_REVIEW', dossierId: s.dossier.id } });

    // Nothing is under review any more; a re-run names its dossier version.
    expect(await loadGateArtifact({ db } as unknown as ArtifactDeps, s.story.id, 'COMMISSION')).toBeNull();
    expect(await loadCommission(db, s.story.id, { rerun: { dossierVersion: 2 } })).toBeNull();
    const rerun = (await loadCommission(db, s.story.id, { rerun: { dossierVersion: 1 } }))!;
    expect(rerun).toMatchObject({ id: s.dossier.id, version: 1, label: 'the commission of "The Great Emu War" (research dossier v1, a re-run)', facts: { commission: { moreResearchUsed: 1, rerun: true } } });

    // In the review band and resolvable, it is never sent back for more research: it stays in reserve.
    ai.commissions.push({ scores: { evidence: 7 }, moreResearch: BRIEF });
    const review = (await judge.judge(s.story.id, 'COMMISSION', { ...options, artifact: rerun }))!;
    expect(review.judgement).toMatchObject({ verdict: 'REJECT', artifactId: s.dossier.id, artifactVersion: 1, fixes: [] });
    expect(await commissionRecordFor(db, review.judgement.id)).toMatchObject({ outcome: 'RESERVE', band: 'REVIEW', brief: null, rerun: true, moreResearchUsed: 1 });

    // Still strong: PASS (the Director may re-activate it).
    const strong = (await judge.judge(s.story.id, 'COMMISSION', { ...options, artifact: (await loadCommission(db, s.story.id, { rerun: { dossierVersion: 1 } }))! }))!;
    expect(strong.judgement.verdict).toBe('PASS');
    expect(await commissionRecordFor(db, strong.judgement.id)).toMatchObject({ outcome: 'ACCEPTED', rerun: true });
  });

  it('shows the mean code decided on in the activity line: a rejected 7.45 is never "7.5"', async () => {
    const s = await setup();
    const ai = new FakeStudioAI();
    ai.commissions.push({ scores: { curiosity: 10, 'narrative-depth': 10, evidence: 8, 'visual-potential': 5, originality: 4, runtime: 5 }, resolvable: false });
    const r = (await new Judge(deps(ai)).judge(s.story.id, 'COMMISSION', options))!;
    expect(r.judgement).toMatchObject({ verdict: 'REJECT', score: 7.45 });
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: s.story.id, type: EVENT.JUDGEMENT_RECORDED } });
    expect(event.message).toMatch(/^Judge on the commission of "The Great Emu War" \(research dossier v1\): REJECT \(score 7\.45\/10\): /);
    expect(event.message).toContain('[Rejected: it scored 7.45, under the review bar of 7.5]');
  });

  it("keeps the second round's brief in the digest whatever the catalogue's length: the newest 60 titles, the summary cut", async () => {
    const s = await setup();
    const long = (label: string, n: number) => `${label} `.repeat(Math.ceil(n / (label.length + 1))).slice(0, n);
    const story = (i: number) => ({
      channelId: s.channel.id,
      projectId: crypto.randomUUID(),
      storyKey: `made-${i}`,
      title: `Story ${String(i).padStart(3, '0')}: ${long('an old tale retold', 150)}`,
      subject: 'history',
      era: '1800s',
      region: 'Europe',
      tone: 'MYSTERY',
      dossierId: crypto.randomUUID(),
      storyId: crypto.randomUUID(),
      scriptId: crypto.randomUUID(),
      voiceAssemblyId: crypto.randomUUID(),
      storyboardId: crypto.randomUUID(),
      animationRenderId: crypto.randomUUID(),
      durationMs: 300_000,
      qaStatus: 'EPISODE_QA_PASSED',
      originalEpisodeId: crypto.randomUUID(),
      commissionScore: 8.6,
      approvedAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000),
    });
    await db.catalogueStory.createMany({ data: Array.from({ length: 300 }, (_, i) => story(i)) });
    const brief = `Find the war diary. ${long('Look in the state archive and the regimental papers.', 1900)} END OF BRIEF`;
    await db.project.update({ where: { id: s.story.id }, data: { metadata: json({ editorialBrief: ['The first brief.', brief] }) } });
    await db.researchDossier.update({ where: { id: s.dossier.id }, data: { summary: long('A very long summary.', 20_000), content: json({ notes: long('Content.', 50_000) }) } });

    const ai = new FakeStudioAI();
    const r = (await new Judge(deps(ai)).judge(s.story.id, 'COMMISSION', options))!;
    expect(r.artifact.digest.length).toBeLessThanOrEqual(24_000 + 20);
    const prompt = ai.judgePrompts.COMMISSION![0]!;
    // The briefs whole, right after the candidate.
    expect(prompt).toContain(`## Briefs this research was given\n- The first brief.\n- ${brief}\n\n## Discovery probe`);
    expect(prompt).toContain('## Dossier summary\nA very long summary.');
    expect(prompt).toMatch(/## Dossier summary\nA very long summary\.[^\n]{2900,3000}… \[cut: 17000 more characters\]\n/);
    // The newest 60 of the 301 stories made: the Dancing Plague (approved now), then the 300 here from the newest.
    expect(prompt).toContain("## The channel's catalogue (301 stories made, the newest 60 shown: for originality)\n- The Dancing Plague of 1518 (the-dancing-plague-of-1518)\n- Story 299: ");
    expect(prompt).toContain('- Story 241: ');
    expect(prompt).not.toContain('- Story 240: ');
    // The key claims and the runtime model still fit.
    expect(prompt).toContain('## Key claims (2 of 3;');
    expect(prompt).toContain('## Runtime model (by code: a fact)');
  });

  it('rejects a story whose rights cannot be resolved, whatever it scores', async () => {
    const s = await setup();
    const ai = new FakeStudioAI();
    ai.commissions.push({ score: 10, rights: { ...CLEAR_RIGHTS, livingPrivatePersons: ['A private farmer of Campion'] }, resolvable: true });
    const r = (await new Judge(deps(ai)).judge(s.story.id, 'COMMISSION', options))!;
    expect(r.judgement).toMatchObject({ verdict: 'REJECT', score: 10 });
    expect(r.judgement.summary).toMatch(/\[Rejected: a hard failure applies: Rights or policy issues cannot be resolved\]$/);
    expect(await commissionRecordFor(db, r.judgement.id)).toMatchObject({
      outcome: 'REJECTED',
      resolvable: false,
      hardFailures: [{ failure: RIGHTS_HARD_FAILURE, evidence: 'Named private living persons are central to the story: A private farmer of Campion' }],
    });
  });

  it("escalates without a model call when the episode's commissioning cannot be read, and is never a film's gate", async () => {
    const s = await setup();
    const ai = new FakeStudioAI();
    await db.episode.update({ where: { id: s.episode.id }, data: { settings: json({}) } });
    const r = (await new Judge(deps(ai)).judge(s.story.id, 'COMMISSION', options))!;
    expect(r.judgement).toMatchObject({ verdict: 'ESCALATE', precheck: true, providerCallId: null });
    expect(r.judgement.summary).toMatch(/^The commission cannot be decided: the episode's settings cannot be read \(format: /);
    expect(ai.calls['judge.commission']).toBeUndefined();
    expect(await commissionRecordFor(db, r.judgement.id)).toBeNull();

    // A film under research review has no commission.
    const film = await projects.createProject(tulipInput, 'test');
    await db.researchDossier.create({ data: { projectId: film.id, version: 1, status: 'IN_REVIEW', summary: 's', qualityPassed: true } });
    expect(await loadGateArtifact({ db } as unknown as ArtifactDeps, film.id, 'COMMISSION')).toBeNull();
    expect(await new Judge(deps(ai)).judge(film.id, 'COMMISSION', options)).toBeNull();
    expect(await loadGateArtifact({ db } as unknown as ArtifactDeps, film.id, 'RESEARCH')).toMatchObject({ gate: 'RESEARCH' });
  });

  it("gives the rubric the gate decides on: the episode's snapshot of its commissioning, never its guide's later one", async () => {
    const s = await setup();
    // The episode was pitched on a commissioning its guide no longer has: a lower review bar, evidence weighted more.
    const snapshot = { ...COMMISSIONING, reviewAt: 7, criteria: COMMISSIONING.criteria.map((c) => (c.key === 'evidence' ? { ...c, weight: 0.25 } : c.key === 'runtime' ? { ...c, weight: 0.05 } : c)) };
    await db.episode.update({ where: { id: s.episode.id }, data: { settings: json({ ...settings, commissioning: snapshot }) } });
    const judge = new Judge(deps(new FakeStudioAI()));
    const rubric = await judge.rubric(s.story.id, 'COMMISSION');
    expect(rubric).toEqual(commissionRubric(snapshot, 1));
    expect(rubric).not.toEqual(commissionRubric(COMMISSIONING, 1));
    const r = (await judge.judge(s.story.id, 'COMMISSION', options))!;
    expect(r.judgement.rubric).toEqual(rubric);
    expect(r.judgement.rubricVersion).toBe(rubric.version);
    // A snapshot that cannot be read: judge() escalates, and there is no rubric to show.
    await db.episode.update({ where: { id: s.episode.id }, data: { settings: json({}) } });
    await expect(judge.rubric(s.story.id, 'COMMISSION')).rejects.toThrow(/^The commission cannot be decided: the episode's settings cannot be read/);
  });

  it("estimates a further research round from the last run's recorded spend, never below it (KI-61)", async () => {
    const s = await setup();
    // Nothing recorded on the run yet: the constant.
    expect(await researchEstimateUsd(db, s.story.id)).toBe(4.5);
    const spend = (usd: number) => db.providerCall.create({ data: { projectId: s.story.id, jobId: s.job.id, kind: 'AI', provider: 'test', operation: 'generateObject', status: 'SUCCEEDED', request: json({ task: 'research.read' }), estimatedCostUsd: usd, costBasis: 'ESTIMATED' } });
    await spend(2.5);
    expect(await researchEstimateUsd(db, s.story.id)).toBe(4.5);
    await spend(4.75);
    expect(await researchEstimateUsd(db, s.story.id)).toBe(7.25);
    await spend(20);
    // Past the ceiling the run was held to (18.67, its scaled config's, recorded on the dossier): the ceiling is checked
    // between phases, so the run as measured is the estimate.
    expect(await researchEstimateUsd(db, s.story.id)).toBe(27.25);
    // No run measured (only a dossier with a lower recorded ceiling): the constant held to that ceiling.
    await db.job.deleteMany({ where: { projectId: s.story.id, type: 'RESEARCH' } });
    await db.researchDossier.update({ where: { id: s.dossier.id }, data: { stats: json({ config: { maxCostUsd: 3.2 } }) } });
    expect(await researchEstimateUsd(db, s.story.id)).toBe(3.2);
  });
});
