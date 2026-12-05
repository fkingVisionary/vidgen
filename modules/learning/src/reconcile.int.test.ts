import { randomUUID } from 'node:crypto';
import { isLearnable, type OwnerDecision } from '@docengine/core';
import type { Database } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, captureFact, createMockStageHandlers, listDecisions } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { ALL_MOCK, createProviders } from '../../../packages/providers/src/index.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { DecisionReconciler, reconcileDecisions } from './reconcile.ts';

/**
 * The decision reconciler (LEARNING_LOOP §3.5) on a real database: the facts decided before capture shipped are
 * recorded by the backfill, once; a second run writes nothing; records rebuilt from scratch are the records the
 * decision paths wrote (all but the row's own id and when it was written, and whether the "Why?" row was shown);
 * the Autopilot's approvals give none; and a record made with stand-ins (a mock provider, the rehearsal's scripted
 * ones) is marked mock and never learnable. Mock providers only: nothing is paid.
 */

const db = useTestDatabase();
const projects = new ProjectService({ db });

/** A film researched (the stand-in research stage), waiting at the research gate with its dossier in review. */
async function researchedFilm(slug: string, calls: 'mock' | 'scripted' | 'real' = 'mock') {
  const queue = new PostgresJobQueue(db);
  const runner = new JobRunner({ db, queue, projects, handlers: createMockStageHandlers(), providers: createProviders(ALL_MOCK), retryBaseDelayMs: 0 });
  const p = await projects.createProject({ ...tulipInput, title: `Tulip Mania ${slug}` }, 'test');
  await projects.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
  await runner.drain();
  expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('RESEARCH_REVIEW');
  // The dossier under review and the call that wrote it (a mock provider's, the rehearsal's scripted one, or a real one).
  const dossier = await db.researchDossier.create({ data: { projectId: p.id, version: 1, status: 'IN_REVIEW', summary: 'Tulips (test).' } });
  await db.providerCall.create({ data: { projectId: p.id, kind: 'AI', operation: 'research.summary', status: 'SUCCEEDED', provider: calls === 'mock' ? 'mock' : calls === 'scripted' ? 'scripted-ai' : 'studio', isMock: calls === 'mock' } });
  // A stored file on the local stand-in, whatever the writer was: only the creative kinds (AI, voice, image) say how the work was made.
  await db.providerCall.create({ data: { projectId: p.id, kind: 'STORAGE', operation: 'storage.put', status: 'SUCCEEDED', provider: 'mock', isMock: true } });
  return { projectId: p.id, dossierId: dossier.id };
}

/** The Judge's verdict on the dossier, recorded before the owner decides. */
const judged = (f: { projectId: string; dossierId: string }, verdict: 'PASS' | 'SEND_BACK' | 'ESCALATE') =>
  db.judgement.create({ data: { projectId: f.projectId, gate: 'RESEARCH', artifactKind: 'research_dossier', artifactId: f.dossierId, verdict, summary: 'Thin in places (test).', score: 6.1, scores: [{ criterion: 'evidence-depth', score: 5 }], rubricVersion: 'research.1', rubric: {}, autonomyLevel: 'L1' } });

async function channel(slug: string) {
  return db.channel.create({ data: { slug, name: `Channel ${slug}` } });
}

/** Every record, by source key, less what a rebuild cannot know: the row's id, when it was written, whether it was asked. */
async function snapshot(): Promise<Record<string, Omit<OwnerDecision, 'id'>>> {
  const rows = await listDecisions(db, { limit: 200 });
  return Object.fromEntries(rows.map(({ id: _id, ...r }) => [r.sourceKey, r]));
}
const lessAsked = (s: Record<string, Omit<OwnerDecision, 'id'>>) => Object.fromEntries(Object.entries(s).map(([k, { reasonAsked: _a, ...r }]) => [k, r]));

describe('the decision reconciler', () => {
  it('writes a live decision once: a retry and the nightly run are no-ops, and a rebuild gives the same record', async () => {
    const film = await researchedFilm('live');
    const j = await judged(film, 'SEND_BACK');
    const { approval } = await projects.recordApproval(film.projectId, { gate: 'RESEARCH', decision: 'APPROVED', notes: 'Good enough to write from' }, 'owner');
    const live = await listDecisions(db, { projectId: film.projectId });
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({
      sourceKey: `approval:${approval.id}`,
      kind: 'STAGE_GATE',
      stage: 'EVALUATE',
      projectId: film.projectId,
      artifactKind: 'research_dossier',
      artifactId: film.dossierId,
      judgementId: j.id,
      judge: { gate: 'RESEARCH', verdict: 'SEND_BACK', score: 6.1, rubricVersion: 'research.1', scores: { 'evidence-depth': 5 }, precheck: false },
      choice: { action: 'APPROVED', detail: { gate: 'RESEARCH' } },
      agreement: 'OWNER_KEPT',
      reason: 'Good enough to write from',
      reasonAsked: 'NOT_ASKED', // a film's stage gate has no "Why?" row: never asked; its notes are its reason
      actor: 'owner',
      createdAt: approval.createdAt.toISOString(),
      mock: true,
    });

    // The same fact again (a retried request, a second capture): nothing new, the record already there answered.
    const again = await captureFact(db, { approval: approval.id }, { live: true });
    expect(again).toEqual([expect.objectContaining({ id: live[0]!.id, created: false })]);
    expect(await reconcileDecisions(db)).toMatchObject({ missing: 0, written: 0 });
    expect(await db.ownerDecision.count()).toBe(1);

    const before = await snapshot();
    await db.ownerDecision.deleteMany({});
    expect(await reconcileDecisions(db)).toMatchObject({ missing: 1, written: 1, byKind: { STAGE_GATE: 1 } });
    const rebuilt = await snapshot();
    expect(lessAsked(rebuilt)).toEqual(lessAsked(before));
    expect(Object.values(rebuilt)[0]!.reasonAsked).toBe('NOT_ASKED');
  });

  it('the backfill: records what was decided before capture shipped, once, and never the Autopilot’s approvals', async () => {
    const film = await researchedFilm('before');
    const byJudge = await researchedFilm('judge');
    const ch = await channel('backfill');
    await projects.recordApproval(film.projectId, { gate: 'RESEARCH', decision: 'APPROVED' }, 'owner');
    await projects.recordApproval(byJudge.projectId, { gate: 'RESEARCH', decision: 'APPROVED' }, 'judge');
    // Facts written as they were before LEARN-0 (no capture): a note made a rule, an idea turned down.
    const note = await db.reviewNote.create({ data: { channelId: ch.id, projectId: film.projectId, targetKind: 'render', targetRef: 'render-1', text: 'The scenes look empty', author: 'owner', status: 'RULED', ruleId: 'r-1', resolvedBy: 'owner', resolvedAt: new Date() } });
    const decidedAt = new Date(Date.now() - 3_600_000);
    const idea = await db.channelIdea.create({ data: { channelId: ch.id, status: 'DENIED', title: 'The paper mark', hook: 'h', premise: 'p', angle: 'a', evidenceNotes: 'e', scores: { curiosity: 6 }, score: 6.2, band: 'review', targetMinutesMin: 8, targetMinutesMax: 12, decidedBy: 'owner', decidedAt, reason: 'Seen it before' } });
    await db.ownerDecision.deleteMany({});

    const first = await reconcileDecisions(db);
    expect(first).toMatchObject({ missing: 3, written: 4, byKind: { STAGE_GATE: 1, NOTE: 1, RULE_DECISION: 1, IDEA_DECISION: 1 } });
    const all = await listDecisions(db, { limit: 50 });
    expect(all.every((r) => r.reasonAsked === 'NOT_ASKED' && r.actor === 'owner')).toBe(true);
    expect(all.find((r) => r.kind === 'IDEA_DECISION')).toMatchObject({ sourceKey: `idea:${idea.id}:${decidedAt.toISOString()}`, stage: 'GATE_1', channelId: ch.id, choice: { action: 'DENY' }, reason: 'Seen it before', machine: { score: 6.2, band: 'review' }, createdAt: decidedAt.toISOString(), mock: false });
    expect(all.find((r) => r.kind === 'RULE_DECISION')).toMatchObject({ sourceKey: `note:${note.id}:RULED`, choice: { action: 'MAKE_RULE', detail: { ruleId: 'r-1' } }, reasonAsked: 'NOT_ASKED' });
    expect(all.filter((r) => r.projectId === byJudge.projectId)).toEqual([]);

    // Nightly: nothing missing, nothing written; and a reason given since is kept.
    const ideaRecord = all.find((r) => r.kind === 'IDEA_DECISION')!;
    await db.ownerDecision.update({ where: { id: ideaRecord.id }, data: { reasonTags: ['seen-it-before'] } });
    expect(await reconcileDecisions(db)).toMatchObject({ missing: 0, written: 0, byKind: {} });
    expect((await db.ownerDecision.findUniqueOrThrow({ where: { id: ideaRecord.id } })).reasonTags).toEqual(['seen-it-before']);

    // From scratch: the same rows.
    const before = await snapshot();
    await db.ownerDecision.deleteMany({});
    await reconcileDecisions(db);
    const rebuilt = await snapshot();
    expect(Object.keys(rebuilt).sort()).toEqual(Object.keys(before).sort());
    const { reasonTags: _t, ...ideaBefore } = before[ideaRecord.sourceKey]!;
    expect(rebuilt[ideaRecord.sourceKey]).toMatchObject({ ...ideaBefore, reasonTags: [] });
    for (const key of Object.keys(before).filter((k) => k !== ideaRecord.sourceKey)) expect(rebuilt[key], key).toEqual(before[key]);
  });

  it('marks a record made with stand-ins mock (a mock provider, a scripted one), and never learnable', async () => {
    const mocked = await researchedFilm('mocked', 'mock');
    const scripted = await researchedFilm('scripted', 'scripted');
    const real = await researchedFilm('real', 'real');
    for (const f of [mocked, scripted, real]) await projects.recordApproval(f.projectId, { gate: 'RESEARCH', decision: 'REJECTED', notes: 'Too thin' }, 'owner');
    const of = async (projectId: string) => (await listDecisions(db, { projectId }))[0]!;
    expect(await of(mocked.projectId)).toMatchObject({ mock: true, choice: { action: 'REJECTED' }, agreement: 'NONE' });
    expect(await of(scripted.projectId)).toMatchObject({ mock: true });
    expect(await of(real.projectId)).toMatchObject({ mock: false });
    expect((await listDecisions(db)).filter(isLearnable).map((r) => r.projectId)).toEqual([real.projectId]);

    // A sample's note takes its job's word (a sample made on the mock providers).
    const ch = await channel('sample');
    const job = await db.job.create({ data: { projectId: real.projectId, type: 'ANIMATION_RENDER', phaseSeq: 0, isMock: true, status: 'SUCCEEDED' } });
    const note = await db.reviewNote.create({ data: { channelId: ch.id, projectId: real.projectId, targetKind: 'sample', targetRef: job.id, text: 'Scenes look empty', author: 'owner' } });
    const [captured] = await captureFact(db, { note: note.id }, { live: true, reason: { text: null, tags: ['scenes-empty'] } });
    expect(await db.ownerDecision.findUniqueOrThrow({ where: { id: captured!.id } })).toMatchObject({ kind: 'NOTE', stage: 'SAMPLE', artifactKind: 'sample', artifactId: job.id, reasonTags: ['scenes-empty'], reasonAsked: 'ASKED', mock: true });
  });

  it("compares a name's pronunciation and a film's title and thumbnail with the machine's first proposal; a later pick is a record of its own", async () => {
    const film = await researchedFilm('names');
    await db.projectEvent.create({ data: { projectId: film.projectId, type: 'PRONUNCIATION_PASS', message: 'test', data: { left: [{ term: 'Diocletian', suggestion: { method: 'ALIAS', pronunciation: 'die-oh-KLEE-shun', confidence: 0.6 } }] } } });
    const name = await db.voicePronunciation.create({ data: { projectId: film.projectId, language: 'en', term: 'Diocletian', kind: 'person', method: 'ALIAS', pronunciation: 'dye-oh-KLEE-shun', status: 'APPROVED', source: 'owner', updatedBy: 'owner' } });
    const pkg = await db.videoPackage.create({
      data: {
        projectId: film.projectId,
        renderId: film.dossierId,
        titles: ['The bulb that broke a nation', 'Tulips, briefly'],
        chosenTitle: 'Tulips, briefly',
        description: 'd',
        chapters: [],
        tags: [],
        thumbnails: [{ layout: 'subject-dominant', assetId: randomUUID(), text: 'BROKE', paysOff: false }, { layout: 'mascot-reaction', assetId: randomUUID(), text: 'BROKE', paysOff: true }],
        chosenThumbnail: 'mascot-reaction',
      },
    });
    const first = await reconcileDecisions(db);
    expect(first).toMatchObject({ written: 3, byKind: { PRONUNCIATION: 1, TITLE_PICK: 1, THUMBNAIL_PICK: 1 } });
    const rows = await listDecisions(db, { projectId: film.projectId });
    expect(rows.find((r) => r.kind === 'PRONUNCIATION')).toMatchObject({ sourceKey: `pronunciation:${name.id}:${name.updatedAt.toISOString()}`, stage: 'NARRATE', machine: { method: 'ALIAS', pronunciation: 'die-oh-KLEE-shun', confidence: 0.6 }, agreement: 'OWNER_REJECTED', choice: { action: 'APPROVED', detail: { pronunciation: 'dye-oh-KLEE-shun' } } });
    expect(rows.find((r) => r.kind === 'TITLE_PICK')).toMatchObject({ sourceKey: `package:${pkg.id}:title:Tulips, briefly`, stage: 'PACKAGE', agreement: 'OWNER_REJECTED', machine: { first: 'The bulb that broke a nation' }, reasonAsked: 'NOT_ASKED' });
    expect(rows.find((r) => r.kind === 'THUMBNAIL_PICK')).toMatchObject({ agreement: 'AGREE', machine: { default: 'mascot-reaction' } });

    // The owner changes the name and the title: two new records; the earlier ones stay.
    const renamed = await db.voicePronunciation.update({ where: { id: name.id }, data: { pronunciation: 'die-oh-KLEE-shun' } });
    await db.videoPackage.update({ where: { id: pkg.id }, data: { chosenTitle: 'The bulb that broke a nation' } });
    expect(await reconcileDecisions(db)).toMatchObject({ written: 2, byKind: { PRONUNCIATION: 1, TITLE_PICK: 1 } });
    const after = await listDecisions(db, { projectId: film.projectId });
    expect(after.filter((r) => r.kind === 'PRONUNCIATION').map((r) => r.agreement).sort()).toEqual(['AGREE', 'OWNER_REJECTED']);
    expect(after.find((r) => r.sourceKey === `pronunciation:${name.id}:${renamed.updatedAt.toISOString()}`)).toMatchObject({ agreement: 'AGREE' });
    expect(after.filter((r) => r.kind === 'TITLE_PICK').map((r) => r.agreement).sort()).toEqual(['AGREE', 'OWNER_REJECTED']);
    expect(await reconcileDecisions(db)).toMatchObject({ written: 0 });
  });

  it('runs on a timer where the worker runs, and a run in hand is joined, never doubled', async () => {
    const film = await researchedFilm('timer');
    await projects.recordApproval(film.projectId, { gate: 'RESEARCH', decision: 'APPROVED' }, 'owner');
    await db.ownerDecision.deleteMany({});
    const r = new DecisionReconciler({ db: db as Database }, { intervalMs: 60_000, firstAfterMs: 60_000 });
    const [a, b] = [r.run(), r.run()];
    expect(a).toBe(b);
    expect(await a).toMatchObject({ written: 1 });
    r.start();
    await r.stop();
    expect(await db.ownerDecision.count()).toBe(1);
  });
});
