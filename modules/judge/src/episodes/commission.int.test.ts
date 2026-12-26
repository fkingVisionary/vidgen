import { randomUUID } from 'node:crypto';
import { DECISION_KEYS, EPISODE_ESCALATED, EPISODE_RESUMED, EpisodeEscalatedData, EpisodeResumedData, ownerHold, ownerNotesWithStops, runtimeTarget } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { afterEach, describe, expect, it } from 'vitest';
import { researchApprovedBy, researchFailed, researched, scriptApproved, scriptCommission, seedGate1Approved, storyOf, stored, type CandidateSpec } from '../../../../test/fixtures/episode-director.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { EpisodeDirector } from './director.ts';
import { applyReconciles, pendingReconciles } from './ledger.ts';
import { EPISODE_STORY_COMMISSIONED } from './steps/commissioning.ts';

/**
 * COMMISSIONING on a real database (docs/design/ANTHOLOGY_EPISODES.md §3.2, §3.7, §6.1): the first stories by their
 * stored rank under canCommit, the commission's facts reconciled into the ledger and the candidates (once), the
 * replacements by the spread rule, a research quality failure rejected and replaced without asking the owner (at L0
 * the owner is asked: KI-995), the one repitch and the hold after it, a failed repitch pitched again, a budget that
 * does not cover the next story, and a
 * commission the Judge did not decide (held for the owner; replaced, or accepted once a person approves the research).
 * The Autopilot's and the research's facts are scripted (test/fixtures/episode-director.ts); nothing is paid.
 */

const db = useTestDatabase();
let directors: EpisodeDirector[] = [];

afterEach(async () => {
  for (const d of directors) {
    d.stop();
    await d.settled();
  }
  directors = [];
});

function director(): EpisodeDirector {
  const d = new EpisodeDirector({ db, projects: new ProjectService({ db }) });
  directors.push(d);
  return d;
}

const candidates = async (episodeId: string) => Object.fromEntries((await db.episodeCandidate.findMany({ where: { episodeId }, orderBy: { rank: 'asc' } })).map((c) => [c.candidateKey, c.status]));
const ledger = (episodeId: string) => db.commissioningDecision.findMany({ where: { episodeId }, orderBy: [{ createdAt: 'asc' }, { decisionKey: 'asc' }] });
const archived = async (projectId: string) => (await db.project.findUniqueOrThrow({ where: { id: projectId } })).archivedAt !== null;
const escalations = async (frameProjectId: string) => (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_ESCALATED }, orderBy: { createdAt: 'asc' } })).map((e) => EpisodeEscalatedData.parse(e.data));
const resumes = async (frameProjectId: string) => (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_RESUMED }, orderBy: { createdAt: 'asc' } })).map((e) => EpisodeResumedData.parse(e.data));
/** Above L0 the studio replaces a story whose research fell short by itself; at L0 (a new channel's level) it asks. */
const atL1 = (ep: { channelId: string }) =>
  db.channel.update({ where: { id: ep.channelId }, data: { autonomyLevel: 'L1' } });
const holdOf = async (episodeId: string) => (await db.episode.findUniqueOrThrow({ where: { id: episodeId } })).holdReason;

describe('commissioning the first stories', () => {
  it("commissions the owner's first stories, then the rest by rank, each once with its research queued, over three advances", async () => {
    const ep = await seedGate1Approved(db, { stories: 3, first: ['K4'] });
    const d = director();
    for (let i = 0; i < 3; i++) await d.advance(ep.episodeId, 'test');

    expect(await candidates(ep.episodeId)).toMatchObject({ K4: 'RESEARCHING', K1: 'RESEARCHING', K2: 'RESEARCHING', K3: 'PITCHED', K5: 'PITCHED' });
    const projects = await db.project.findMany({ where: { episodeId: ep.episodeId, kind: 'EPISODE_STORY' }, orderBy: { createdAt: 'asc' }, include: { languageVersions: true } });
    expect(projects.map((p) => p.title)).toEqual(['The Gate to Hell', 'The Lake That Exploded', 'The Molasses Wave']);
    const k4 = await db.episodeCandidate.findUniqueOrThrow({ where: { id: ep.candidates.K4! } });
    const p = projects[0]!;
    // The story project (§6.1): pinned with the episode, its brief from the pitch, its research queued with it.
    expect(p).toMatchObject({ id: k4.projectId, kind: 'EPISODE_STORY', episodeId: ep.episodeId, channelId: ep.channelId, format: 'ANTHOLOGY', status: 'RESEARCHING', topic: k4.premise, description: k4.hook, archivedAt: null });
    expect(p.languageVersions.map((l) => l.language)).toEqual(['en']);
    expect(p.metadata).toEqual({
      researchBrief: ['Event: The Gate to Hell (test)', 'Angle: The detail everyone skips (test).', 'Evidence: Contemporary reports and a modern history (test).', 'Caution (real people): Name only the public officials of the time (test).'],
      episode: { episodeId: ep.episodeId, candidateKey: 'K4' },
    });
    const jobs = await db.job.findMany({ where: { projectId: { in: projects.map((x) => x.id) } } });
    expect(jobs.map((j) => [j.type, j.status])).toEqual([['RESEARCH', 'QUEUED'], ['RESEARCH', 'QUEUED'], ['RESEARCH', 'QUEUED']]);
    expect(new Set(jobs.map((j) => j.projectId)).size).toBe(3);
    const commissioned = await db.projectEvent.findMany({ where: { projectId: ep.frameProjectId, type: EPISODE_STORY_COMMISSIONED }, orderBy: { createdAt: 'asc' } });
    expect(commissioned.map((e) => (e.data as { candidateKey: string }).candidateKey)).toEqual(['K4', 'K1', 'K2']);
    // No story is written yet, so none has less room than the format gives it (KI-972).
    expect(commissioned[0]!.data).toMatchObject({ kind: 'COMMISSION', replacement: false, commitmentUsd: 16, aimMaxMinutes: null });
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).replacementsUsed).toBe(0);
  });

  it("commits no story outside canCommit: it waits while research is in flight, and holds the episode (budget) once none is", async () => {
    // The frame's $6 and two stories' $16 each: $38 committed of a $48 cap, so a third story does not fit.
    const ep = await seedGate1Approved(db, { stories: 3, episodeCapUsd: 48 });
    const d = director();
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ actions: 2, waiting: 'the budget does not cover K3 "The Mouse Utopia" yet (a budget of 54 USD covers it): 2 stories are still in research' });
    expect(await db.project.count({ where: { episodeId: ep.episodeId, kind: 'EPISODE_STORY' } })).toBe(2);
    expect(await escalations(ep.frameProjectId)).toEqual([]);

    for (const key of ['K1', 'K2']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'COMMISSIONING' });
    expect(await db.project.count({ where: { episodeId: ep.episodeId, kind: 'EPISODE_STORY' } })).toBe(2);
    const [held] = await escalations(ep.frameProjectId);
    expect(held).toMatchObject({ kind: 'budget', code: 'budget', key: 'budget:commission:K3', numbers: { requestedUsd: 16, committedUsd: 38, capUsd: 48, headroomUsd: 10, raiseToUsd: 54 } });
    // Two stories at hand: fewer than a pilot's three, so going on with them is not offered.
    expect(held!.choices.map((c) => c.action)).toEqual(['CONTINUE']);
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).holdReason).toMatch(/^budget: The episode's budget does not cover K3 "The Mouse Utopia": /);

    // The owner raises the cap (BUDGET-1), which answers no hold, and goes on: the third story is commissioned.
    expect(await ep.episodes.setCap(ep.episodeId, { capUsd: 60 }, 'owner')).toMatchObject({ fromUsd: 48, toUsd: 60, committedUsd: 38, headroomUsd: 22 });
    expect(await holdOf(ep.episodeId)).toMatch(/^budget: /);
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ actions: 1 });
    expect(await candidates(ep.episodeId)).toMatchObject({ K3: 'RESEARCHING' });
  });
});

describe('the rest of an episode made one story first (KI-972)', () => {
  /** What the owner said at a stop, as the episode's service writes it: the note and the answer beside it. */
  const change = async (ep: { channelId: string; episodeId: string; frameProjectId: string }, story: string, kind: 'first-script' | 'first-watch', note: string) => {
    await db.reviewNote.create({ data: { channelId: ep.channelId, projectId: story, targetKind: 'episode', targetRef: ep.episodeId, text: note, author: 'owner' } });
    const data = EpisodeResumedData.parse({ episodeId: ep.episodeId, action: 'CHANGE', candidateKey: null, note, kind, code: kind, escalationId: null, by: 'owner' });
    await db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: EPISODE_RESUMED, message: 'owner asked for a change (test)', data: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonValue } });
  };

  it("starts each story with the length story 1 leaves it and the owner's newest notes, each with the stop it was given at", async () => {
    const ep = await seedGate1Approved(db, { stories: 4 });
    await db.episode.update({ where: { id: ep.episodeId }, data: { oneStoryFirst: true } });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    expect(await db.project.count({ where: { episodeId: ep.episodeId, kind: 'EPISODE_STORY' } })).toBe(1);
    expect((await db.project.findUniqueOrThrow({ where: { id: k1 } })).metadata).not.toHaveProperty('aimMaxMinutes');

    // Story 1 is made and runs 7:54; the owner spoke at both stops, thirteen times in all, and pressed "Make the rest".
    await researched(db, k1);
    await scriptCommission(db, k1, 'ACCEPTED');
    await scriptApproved(db, k1, { estimatedSec: 474 });
    for (let i = 1; i <= 11; i++) await change(ep, k1, 'first-script', `Script note ${i}: start closer to the event.`);
    await db.reviewNote.create({ data: { channelId: ep.channelId, projectId: k1, targetKind: 'episode', targetRef: ep.episodeId, text: 'A note with no answer beside it.', author: 'owner' } });
    await change(ep, k1, 'first-watch', 'His arms look stiff.');
    await db.episode.update({ where: { id: ep.episodeId }, data: { firstStoryProjectId: k1, restStartedAt: new Date() } });
    for (let i = 0; i < 4; i++) await d.advance(ep.episodeId, 'test');

    const others = await db.project.findMany({ where: { episodeId: ep.episodeId, kind: 'EPISODE_STORY', id: { not: k1 } }, orderBy: { createdAt: 'asc' } });
    expect(others).toHaveLength(3);
    for (const p of others) {
      // 29 minutes less the presenter's two and story 1's 7:54, shared by three: 6:21, so 4–6 minutes, aiming at 5:00.
      expect(p).toMatchObject({ targetMinutesMin: 4, targetMinutesMax: 7, targetMinutesExplicit: false, metadata: { aimMaxMinutes: 6 } });
      expect(runtimeTarget(p)).toEqual({ minSec: 240, maxSec: 360, targetSec: 300, limitSec: 420 });
      const notes = ownerNotesWithStops(p.metadata);
      expect(notes).toHaveLength(12);
      expect(notes[0]).toEqual({ line: 'The owner said, about story 1: Script note 2: start closer to the event.', stop: 'script' });
      expect(notes.slice(-2)).toEqual([{ line: 'The owner said, about story 1: A note with no answer beside it.', stop: null }, { line: 'The owner said, about story 1: His arms look stiff.', stop: 'watch' }]);
    }
    const commissioned = await db.projectEvent.findMany({ where: { projectId: ep.frameProjectId, type: EPISODE_STORY_COMMISSIONED }, orderBy: { createdAt: 'asc' } });
    expect(commissioned.map((e) => (e.data as { aimMaxMinutes: number | null }).aimMaxMinutes)).toEqual([null, 6, 6, 6]);
  });
});

describe('the story its owner asked for next, made on its own (KI-1008)', () => {
  type Seeded = Awaited<ReturnType<typeof seedGate1Approved>>;
  const LATE = 'That question has been answered already. The page now shows the next one.';

  /** The episode held at "Watch story n" for `story`, as the pilot's row is: the escalation the older code wrote, with no number on it. */
  async function watching(ep: Seeded, story: string): Promise<string> {
    const heldAt = new Date();
    const message = 'Story K1 "The Lake That Exploded" is finished and passed the Judge: watch it before the other stories are made';
    const choices = [{ action: 'CONTINUE', label: 'Make the rest: start the other stories' }, { action: 'CHANGE', label: 'Fix this: render it again as I say' }];
    const data = EpisodeEscalatedData.parse({ episodeId: ep.episodeId, kind: 'first-watch', code: 'first-watch', key: `first-watch:${story}:${randomUUID()}`, status: 'SCRIPTING', message, choices });
    await db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: EPISODE_ESCALATED, message, data: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonValue, createdAt: heldAt } });
    await db.episode.update({ where: { id: ep.episodeId }, data: { status: 'SCRIPTING', firstStoryProjectId: story, holdReason: `first-watch: ${message}`, heldAt } });
    return heldAt.toISOString();
  }

  /** A story researched, accepted by the Judge and scripted at 7:54. */
  async function written(story: string): Promise<void> {
    await researched(db, story);
    await scriptCommission(db, story, 'ACCEPTED');
    await scriptApproved(db, story, { estimatedSec: 474 });
  }

  /** Story 1 (K1) alone made and finished, its owner asked to watch it. */
  async function storyOneWatched(o: Parameters<typeof seedGate1Approved>[1] = {}) {
    const ep = await seedGate1Approved(db, { stories: 4, ...o });
    await db.episode.update({ where: { id: ep.episodeId }, data: { oneStoryFirst: true } });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    await written(k1);
    await d.advance(ep.episodeId, 'test');
    return { ep, k1, heldAt: await watching(ep, k1) };
  }

  /** The stories started and not replaced, by key, in the order the pages number them. */
  const started = async (episodeId: string) => (await db.episodeCandidate.findMany({ where: { episodeId, project: { archivedAt: null } }, orderBy: { rank: 'asc' } })).map((c) => c.candidateKey);
  const order = async (episodeId: string) => Object.keys(await candidates(episodeId));
  const rowOf = (episodeId: string) => db.episode.findUniqueOrThrow({ where: { id: episodeId } });
  const lookThrice = async (episodeId: string, d = director()) => {
    for (let i = 0; i < 3; i++) await d.advance(episodeId, 'test');
  };

  it('two taps start one story; a restart before it is commissioned starts that one, as story 2, and no other', async () => {
    const { ep, k1, heldAt } = await storyOneWatched();
    const before = await order(ep.episodeId);
    const taps = await Promise.allSettled([1, 2].map(() => ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', candidateKey: 'K3', heldAt }, 'owner')));
    expect(taps.map((t) => t.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(taps.find((t) => t.status === 'rejected')).toMatchObject({ reason: { message: 'That question has been answered already.' } });
    expect(await resumes(ep.frameProjectId)).toMatchObject([{ action: 'CONTINUE', kind: 'first-watch', candidateKey: 'K3', keptStory: k1 }]);
    const said = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_RESUMED } });
    expect(said.message).toBe('owner cleared the hold (first-watch): Make K3 "The Mouse Utopia" next');
    expect(await rowOf(ep.episodeId)).toMatchObject({ holdReason: null, firstStoryProjectId: null, restStartedAt: null, storiesTarget: 4 });
    // Asked for, nothing of it exists yet. It stands second; the others keep the order they had.
    expect(await started(ep.episodeId)).toEqual(['K1']);
    expect(await order(ep.episodeId)).toEqual(['K1', 'K3', ...before.filter((k) => k !== 'K1' && k !== 'K3')]);

    // Each of these directors is a new one, as after a restart: it reads the answer from the database.
    await lookThrice(ep.episodeId);
    await lookThrice(ep.episodeId);
    expect(await started(ep.episodeId)).toEqual(['K1', 'K3']);
    expect(await rowOf(ep.episodeId)).toMatchObject({ status: 'COMMISSIONING', holdReason: null, replacementsUsed: 0, restStartedAt: null });
    const k3 = await storyOf(db, ep.episodeId, 'K3');
    expect(await db.job.findMany({ where: { type: 'RESEARCH', status: 'QUEUED', project: { episodeId: ep.episodeId } }, select: { projectId: true } })).toEqual([{ projectId: k3 }]);
    // Its length is still one of the three to come (KI-972), not all the room story 1 left.
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_STORY_COMMISSIONED, data: { path: ['candidateKey'], equals: 'K3' } } });
    expect(event.data).toMatchObject({ replacement: false, aimMaxMinutes: 6, commitmentUsd: 16 });
  });

  it('an old page starts nothing: another question, a story that is no longer waiting, or no question about the next story', async () => {
    const { ep, k1, heldAt } = await storyOneWatched();
    const answer = (input: Parameters<typeof ep.episodes.resume>[1]) => ep.episodes.resume(ep.episodeId, input, 'owner');
    const row = await rowOf(ep.episodeId);
    const ranks = await order(ep.episodeId);
    // The page was read before this question was asked.
    const earlier = new Date(Date.parse(heldAt) - 60_000).toISOString();
    for (const input of [{ action: 'CONTINUE' as const }, { action: 'CONTINUE' as const, candidateKey: 'K3' }, { action: 'CHANGE' as const, note: 'Slower.' }]) {
      await expect(answer({ ...input, heldAt: earlier })).rejects.toThrow(LATE);
    }
    // Started already, or out of the pitch, or never in it.
    await db.episodeCandidate.update({ where: { id: ep.candidates.K4! }, data: { status: 'REJECTED' } });
    for (const candidateKey of ['K1', 'K4', 'K77']) {
      await expect(answer({ action: 'CONTINUE', candidateKey, heldAt })).rejects.toThrow('The story you picked is not waiting to be made any more. Nothing was started: pick another one');
    }
    expect(await rowOf(ep.episodeId)).toEqual(row);
    expect(await order(ep.episodeId)).toEqual(ranks);
    expect(await resumes(ep.frameProjectId)).toEqual([]);
    expect(await started(ep.episodeId)).toEqual(['K1']);

    // A story named at a question that is not about the next one.
    await db.episode.update({ where: { id: ep.episodeId }, data: { heldAt: null, holdReason: null } });
    const script = await watching(ep, k1);
    const escalation = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_ESCALATED }, orderBy: [{ createdAt: 'desc' }] });
    const data = { ...(escalation.data as Record<string, unknown>), kind: 'first-script', code: 'first-script', key: `first-script:${k1}:${randomUUID()}` };
    await db.projectEvent.update({ where: { id: escalation.id }, data: { data: data as Prisma.InputJsonValue } });
    await expect(answer({ action: 'CONTINUE', candidateKey: 'K3', heldAt: script })).rejects.toThrow('The episode is not asking which story to make next. Nothing was started');
    expect(await started(ep.episodeId)).toEqual(['K1']);
  });

  it('its research falls short: the owner is asked (KI-995), and told to replace it, one story takes its place and no second one starts beside it', async () => {
    const { ep, heldAt } = await storyOneWatched();
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', candidateKey: 'K3', heldAt }, 'owner');
    await lookThrice(ep.episodeId);
    await researchFailed(db, await storyOf(db, ep.episodeId, 'K3'), 'NonRetryableError: Discovery found no usable sources');
    await lookThrice(ep.episodeId);
    expect(await started(ep.episodeId)).toEqual(['K1', 'K3']);
    const asked = (await escalations(ep.frameProjectId)).at(-1)!;
    expect(asked).toMatchObject({ kind: 'research', code: 'job-failed' });
    expect(asked.choices.map((c) => c.action)).toEqual(['CONTINUE', 'REPLACE']);
    await ep.episodes.resume(ep.episodeId, { action: 'REPLACE', candidateKey: 'K3' }, 'owner');
    await lookThrice(ep.episodeId);
    const now = await started(ep.episodeId);
    expect(now).toHaveLength(2);
    expect(now[0]).toBe('K1');
    // The one the choice named, and not the one that fell short.
    expect(asked.choices[1]!.label).toMatch(new RegExp(`^Tell ${now[1]} ".+" instead of K3 `));
    expect(await rowOf(ep.episodeId)).toMatchObject({ status: 'COMMISSIONING', holdReason: null, replacementsUsed: 1, restStartedAt: null });
    // Accepted, it goes on to its script, and the two places after it stay closed.
    await written(await storyOf(db, ep.episodeId, now[1]!));
    await lookThrice(ep.episodeId);
    expect(await rowOf(ep.episodeId)).toMatchObject({ status: 'SCRIPTING', holdReason: null, firstStoryProjectId: await storyOf(db, ep.episodeId, now[1]!) });
    expect(await started(ep.episodeId)).toEqual(now);
  });

  it('no room for it: the hold asks for the budget of that one story; once raised, it starts, and nothing else does', async () => {
    // The presenter's $6 and story 1's $16 of $36: $14 is left, and a story's share is $16.
    const { ep, heldAt } = await storyOneWatched({ episodeCapUsd: 36 });
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', candidateKey: 'K3', heldAt }, 'owner');
    await lookThrice(ep.episodeId);
    expect(await started(ep.episodeId)).toEqual(['K1']);
    const held = (await escalations(ep.frameProjectId)).at(-1)!;
    expect(held).toMatchObject({ kind: 'budget', key: 'budget:commission:K3', numbers: { requestedUsd: 16, headroomUsd: 14, raiseToUsd: 38 } });
    // What the owner reads: the budget that starts this one story first, and never that figure as the whole episode's.
    const said = ownerHold({ kind: held.kind, code: held.code, message: held.message, choices: held.choices, titles: { K3: 'The Mouse Utopia' } }, { researchUsd: 4.5, pitchUsd: 1, lookUsd: 1, expectedTotalUsd: 177.5 });
    expect(said.sentence).toBe('There is not enough left in this episode’s budget to start “The Mouse Utopia”. It needs to be at least $38 to start it. To finish the episode, it needs to be about $178 (an estimate of what the whole episode costs).');
    // This is another question: a story cannot be named at it.
    await expect(ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', candidateKey: 'K2' }, 'owner')).rejects.toThrow(/not asking which story to make next/);

    await ep.episodes.setCap(ep.episodeId, { capUsd: 38 }, 'owner');
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    await lookThrice(ep.episodeId);
    expect(await started(ep.episodeId)).toEqual(['K1', 'K3']);
    expect((await rowOf(ep.episodeId)).holdReason).toBeNull();
  });

  it('the episode stopped before it is commissioned starts nothing', async () => {
    const { ep, k1, heldAt } = await storyOneWatched();
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', candidateKey: 'K3', heldAt }, 'owner');
    await ep.episodes.cancel(ep.episodeId, 'owner');
    await lookThrice(ep.episodeId);
    // Story 1's project alone, archived with the episode.
    expect(await db.project.findMany({ where: { episodeId: ep.episodeId, kind: 'EPISODE_STORY' }, select: { id: true } })).toEqual([{ id: k1 }]);
    expect(await rowOf(ep.episodeId)).toMatchObject({ status: 'CANCELLED', restStartedAt: null });
  });

  it('"Make all the others now" starts them all, after story 1 or after a later one; so does asking for the last one', async () => {
    // Right after story 1, as "Make the rest" always did.
    const a = await storyOneWatched();
    await a.ep.episodes.resume(a.ep.episodeId, { action: 'CONTINUE', heldAt: a.heldAt }, 'owner');
    expect((await rowOf(a.ep.episodeId)).restStartedAt).toBeInstanceOf(Date);
    await lookThrice(a.ep.episodeId);
    expect(await started(a.ep.episodeId)).toEqual(['K1', 'K2', 'K3', 'K4']);

    // After the story asked for next.
    const b = await storyOneWatched();
    await b.ep.episodes.resume(b.ep.episodeId, { action: 'CONTINUE', candidateKey: 'K3', heldAt: b.heldAt }, 'owner');
    await lookThrice(b.ep.episodeId);
    const k3 = await storyOf(db, b.ep.episodeId, 'K3');
    await written(k3);
    await lookThrice(b.ep.episodeId);
    await db.reviewNote.create({ data: { channelId: b.ep.channelId, projectId: k3, targetKind: 'episode', targetRef: b.ep.episodeId, text: 'Slower at the end.', author: 'owner' } });
    await b.ep.episodes.resume(b.ep.episodeId, { action: 'CONTINUE', heldAt: await watching(b.ep, k3) }, 'owner');
    await lookThrice(b.ep.episodeId);
    expect(await started(b.ep.episodeId)).toEqual(['K1', 'K3', 'K2', 'K4']);
    expect(await rowOf(b.ep.episodeId)).toMatchObject({ replacementsUsed: 0, holdReason: null });
    // What was said about it reaches the stories after it, under its own number.
    const k2 = await db.project.findUniqueOrThrow({ where: { id: await storyOf(db, b.ep.episodeId, 'K2') } });
    expect(ownerNotesWithStops(k2.metadata)).toEqual([{ line: 'The owner said, about story 2: Slower at the end.', stop: null }]);

    // The last of a three-story episode: nothing is left to choose after it, so the episode goes on as any other.
    const c = await storyOneWatched({ stories: 3 });
    await c.ep.episodes.resume(c.ep.episodeId, { action: 'CONTINUE', candidateKey: 'K2', heldAt: c.heldAt }, 'owner');
    await lookThrice(c.ep.episodeId);
    const second = await storyOf(db, c.ep.episodeId, 'K2');
    await written(second);
    await lookThrice(c.ep.episodeId);
    await c.ep.episodes.resume(c.ep.episodeId, { action: 'CONTINUE', candidateKey: 'K5', heldAt: await watching(c.ep, second) }, 'owner');
    expect((await rowOf(c.ep.episodeId)).restStartedAt).toBeInstanceOf(Date);
    await lookThrice(c.ep.episodeId);
    expect(await started(c.ep.episodeId)).toEqual(['K1', 'K2', 'K5']);
    const { keptStory, candidateKey } = (await resumes(c.ep.frameProjectId)).at(-1)!;
    expect([keptStory, candidateKey]).toEqual([second, 'K5']);
  });

  it('gone on with the stories at hand, the episode waits for no other story to be asked for', async () => {
    const { ep, k1, heldAt } = await storyOneWatched({ stories: 5 });
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', candidateKey: 'K2', heldAt }, 'owner');
    await lookThrice(ep.episodeId);
    const k2 = await storyOf(db, ep.episodeId, 'K2');
    await written(k2);
    await lookThrice(ep.episodeId);
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', candidateKey: 'K3', heldAt: await watching(ep, k2) }, 'owner');
    await lookThrice(ep.episodeId);
    const k3 = await storyOf(db, ep.episodeId, 'K3');
    await written(k3);
    await lookThrice(ep.episodeId);
    // The fourth one asked for has no story behind it, and nothing is left to take its place.
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE', candidateKey: 'K4', heldAt: await watching(ep, k3) }, 'owner');
    await lookThrice(ep.episodeId);
    await db.episodeCandidate.updateMany({ where: { episodeId: ep.episodeId, status: 'PITCHED' }, data: { status: 'REJECTED' } });
    await db.episode.update({ where: { id: ep.episodeId }, data: { replacementsUsed: 9, repitchesUsed: 9 } });
    await researchFailed(db, await storyOf(db, ep.episodeId, 'K4'), 'NonRetryableError: Discovery found no usable sources');
    await lookThrice(ep.episodeId);
    await ep.episodes.resume(ep.episodeId, { action: 'REPLACE', candidateKey: 'K4' }, 'owner');
    await lookThrice(ep.episodeId);
    const held = (await escalations(ep.frameProjectId)).at(-1)!;
    expect(held).toMatchObject({ code: 'rounds-exhausted', numbers: { live: 3, target: 5 } });
    expect(held.choices.map((c) => c.action)).toContain('PROCEED');

    await ep.episodes.resume(ep.episodeId, { action: 'PROCEED' }, 'owner');
    expect(await rowOf(ep.episodeId)).toMatchObject({ storiesTarget: 3, restStartedAt: expect.any(Date) });
    await lookThrice(ep.episodeId);
    // Its three stories are written, so it goes on to their order (which this Director, without a Judge, cannot give).
    expect(await rowOf(ep.episodeId)).toMatchObject({ status: 'ORDERING' });
    expect(await started(ep.episodeId)).toEqual(['K1', 'K2', 'K3']);
    expect(await storyOf(db, ep.episodeId, 'K1')).toBe(k1);
  });
});

describe("reconciling a story's facts", () => {
  it('writes each ledger row once, from the commission it records: a reconcile run twice writes nothing the second time', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    await researched(db, k1);
    const judgementId = await scriptCommission(db, k1, 'ACCEPTED');

    // The same reconcile, applied twice (a sweep racing a nudge): the second writes nothing.
    const snap = await stored(db, ep.episodeId);
    const pending = pendingReconciles(snap);
    expect(pending).toHaveLength(1);
    expect(await db.$transaction((tx) => applyReconciles(tx, pending, new Date()))).toEqual({ rows: 1, candidates: 1, archived: 0 });
    const rows = await ledger(ep.episodeId);
    expect(await db.$transaction((tx) => applyReconciles(tx, pending, new Date()))).toEqual({ rows: 0, candidates: 0, archived: 0 });
    expect(await ledger(ep.episodeId)).toEqual(rows);
    expect(rows.map((r) => [r.decisionKey, r.stage, r.outcome, r.decidedBy, r.judgementId, r.projectId])).toEqual([[DECISION_KEYS.commission(judgementId), 'RESEARCH', 'ACCEPTED', 'judge', judgementId, k1]]);
    expect(rows[0]).toMatchObject({ score: 8.6, band: 'STRONG', resolvable: true, guideVersion: 1 });
    expect(await candidates(ep.episodeId)).toMatchObject({ K1: 'ACCEPTED' });
    expect((await db.episodeCandidate.findUniqueOrThrow({ where: { id: ep.candidates.K1! } })).commissionScore).toBe(8.6);

    // And through the Director: nothing new.
    await d.advance(ep.episodeId, 'test');
    await d.advance(ep.episodeId, 'test');
    expect(await ledger(ep.episodeId)).toEqual(rows);
  });

  it('records a further research round (MORE_RESEARCH) once and leaves the story researching; an advisory or re-run judgement writes nothing', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const k2 = await storyOf(db, ep.episodeId, 'K2');
    await researched(db, k2);
    const j = await scriptCommission(db, k2, 'MORE_RESEARCH');
    await scriptCommission(db, k2, 'REJECTED', { advisory: true });
    await d.advance(ep.episodeId, 'test');
    await d.advance(ep.episodeId, 'test');
    expect((await ledger(ep.episodeId)).map((r) => [r.decisionKey, r.outcome])).toEqual([[DECISION_KEYS.commission(j), 'MORE_RESEARCH']]);
    expect(await candidates(ep.episodeId)).toMatchObject({ K2: 'RESEARCHING' });
    expect(await archived(k2)).toBe(false);
    // The re-run of a commission writes no row either.
    await scriptCommission(db, k2, 'ACCEPTED', { rerun: true });
    await d.advance(ep.episodeId, 'test');
    expect(await ledger(ep.episodeId)).toHaveLength(1);
  });
});

describe('a commission the Judge did not decide', () => {
  /** K1 researched and escalated by the Judge (the story waits at its research gate): the episode is held for the owner. */
  async function escalatedK1() {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    await researched(db, k1);
    const judgementId = await scriptCommission(db, k1, null);
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', actions: 1, status: 'COMMISSIONING' });
    const [held] = await escalations(ep.frameProjectId);
    expect(held).toMatchObject({ kind: 'research', code: 'judge-escalated', key: `commission-escalated:${judgementId}`, status: 'COMMISSIONING' });
    expect(held!.choices).toEqual([
      { action: 'CONTINUE', label: 'Go on: I decide K1 on its project' },
      { action: 'REPLACE', label: 'Replace K1', candidateKey: 'K1' },
    ]);
    expect(await holdOf(ep.episodeId)).toBe('research: The Judge did not decide the commission of K1 "The Lake That Exploded": Not decided: the rights need counsel (test). Approve its research on the story\'s project to keep it, or replace it');
    // Nothing is written for it yet: the ledger waits for a decision.
    expect(await ledger(ep.episodeId)).toEqual([]);
    expect(await candidates(ep.episodeId)).toMatchObject({ K1: 'RESEARCHING' });
    return { ep, d, k1, judgementId };
  }

  it('holds the episode (research, judge-escalated) for the owner, who replaces the story', async () => {
    const { ep, d, k1 } = await escalatedK1();
    const replaced = await ep.episodes.resume(ep.episodeId, { action: 'REPLACE', candidateKey: 'K1' }, 'owner');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 1, waiting: '3 stories are still in research' });
    expect(await candidates(ep.episodeId)).toMatchObject({ K1: 'REJECTED', K2: 'RESEARCHING', K3: 'RESEARCHING', K4: 'RESEARCHING' });
    expect(await archived(k1)).toBe(true);
    // The REPLACE row says where the story was: its research undecided.
    expect((await ledger(ep.episodeId)).map((r) => [r.decisionKey, r.stage, r.outcome, r.decidedBy])).toEqual([[DECISION_KEYS.replace(replaced.eventId, 'K1'), 'RESEARCH', 'REJECTED', 'owner']]);
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 0 });
    expect(await escalations(ep.frameProjectId)).toHaveLength(1);
  });

  it("clears the hold itself once a person approves the story's research on its project, and accepts the story decided by them", async () => {
    const { ep, d, k1, judgementId } = await escalatedK1();
    // Still held while nobody decided.
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', actions: 0 });
    await researchApprovedBy(db, k1, 'owner');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 2, waiting: '2 stories are still in research' });
    expect(await holdOf(ep.episodeId)).toBeNull();
    const [cleared] = await resumes(ep.frameProjectId);
    expect(cleared).toMatchObject({ action: 'CONTINUE', kind: 'research', code: 'judge-escalated', by: 'director', note: 'owner approved the research of K1 on its project: the story is in' });
    const rows = await ledger(ep.episodeId);
    expect(rows.map((r) => [r.decisionKey, r.stage, r.outcome, r.decidedBy, r.judgementId, r.projectId])).toEqual([[DECISION_KEYS.commission(judgementId), 'RESEARCH', 'ACCEPTED', 'owner', judgementId, k1]]);
    expect(rows[0]!.reason).toMatch(/^The Judge did not decide the commission \(.*\): owner approved the research on the story's project$/);
    expect(await candidates(ep.episodeId)).toMatchObject({ K1: 'ACCEPTED' });
    // Once: nothing more is written, and the episode is not held again.
    await d.advance(ep.episodeId, 'test');
    expect(await ledger(ep.episodeId)).toEqual(rows);
    expect(await escalations(ep.frameProjectId)).toHaveLength(1);
    expect(await holdOf(ep.episodeId)).toBeNull();
  });

  it("is not held again once the owner says they decide it on the story; their approval there accepts it", async () => {
    const { ep, d, k1 } = await escalatedK1();
    await ep.episodes.resume(ep.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 0, waiting: '3 stories are still in research' });
    expect(await escalations(ep.frameProjectId)).toHaveLength(1);
    await researchApprovedBy(db, k1, 'editor');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 1 });
    expect(await candidates(ep.episodeId)).toMatchObject({ K1: 'ACCEPTED' });
    expect((await ledger(ep.episodeId)).map((r) => [r.outcome, r.decidedBy])).toEqual([['ACCEPTED', 'editor']]);
  });
});

describe('replacements', () => {
  /** K1–K3 commissioned for a pilot of three; K4 repeats K2's subject, era and region; K5 does not. */
  const SPREAD: CandidateSpec[] = [
    { title: 'The Lake That Exploded', subject: 'science', era: '1980s', region: 'Cameroon' },
    { title: 'The Molasses Wave', subject: 'history', era: '1910s', region: 'United States, Boston' },
    { title: 'The Mouse Utopia', subject: 'nature', era: '1960s', region: 'United States, Maryland' },
    { title: 'The Treacle Tide', subject: 'history', era: '1910s', region: 'United States, Boston' },
    { title: 'The Dancing Plague', subject: 'medicine', era: '16th century', region: 'Holy Roman Empire, Strasbourg' },
  ];

  it('rejects a story the Judge did not commission (ledger, archived) and replaces it by the spread rule, not only by rank', async () => {
    const ep = await seedGate1Approved(db, { stories: 3, candidates: SPREAD });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const k1 = await storyOf(db, ep.episodeId, 'K1');
    await researched(db, k1);
    const j = await scriptCommission(db, k1, 'REJECTED');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 2, waiting: '3 stories are still in research' });

    expect((await ledger(ep.episodeId)).map((r) => [r.decisionKey, r.stage, r.outcome])).toEqual([[DECISION_KEYS.commission(j), 'RESEARCH', 'REJECTED']]);
    expect(await archived(k1)).toBe(true);
    // K4 would repeat K2 (history, 1910s, Boston), which the episode holds: K5 replaces K1.
    expect(await candidates(ep.episodeId)).toMatchObject({ K1: 'REJECTED', K2: 'RESEARCHING', K3: 'RESEARCHING', K4: 'PITCHED', K5: 'RESEARCHING' });
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_STORY_COMMISSIONED, data: { path: ['candidateKey'], equals: 'K5' } } });
    expect(event.data).toMatchObject({ replacement: true, spread: true });
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).replacementsUsed).toBe(1);
  });

  it('rejects a story whose research found too little (each quality kind), replaces it, and never asks the owner', async () => {
    const KINDS: [string, string][] = [
      ['NO_SOURCES', 'NonRetryableError: Discovery found no usable sources'],
      ['QUALITY_GATE', 'NonRetryableError: Research quality gate failed: claims: 3 of 8. Dossier v1 saved as DRAFT for inspection.'],
      ['COST_CEILING', 'NonRetryableError: Research stopped: estimated spend $4.57 exceeds the per-run ceiling of $4'],
    ];
    const ep = await seedGate1Approved(db, { stories: 3 });
    await atL1(ep);
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const jobIds: string[] = [];
    for (const [i, [, error]] of KINDS.entries()) jobIds.push(await researchFailed(db, await storyOf(db, ep.episodeId, `K${i + 1}`), error));
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 4, waiting: '3 stories are still in research' });

    const rows = await ledger(ep.episodeId);
    expect(rows.map((r) => [r.decisionKey, r.stage, r.outcome, r.decidedBy, r.resolvable])).toEqual(jobIds.map((id) => [DECISION_KEYS.researchFailed(id), 'RESEARCH', 'REJECTED', 'code', true]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    for (const [i, [kind]] of KINDS.entries()) {
      const row = rows.find((r) => r.jobId === jobIds[i])!;
      expect(row.reason).toBe(kind === 'COST_CEILING' ? 'The story needs more research than its budget allows' : 'The evidence is insufficient');
      expect(row.evidence).toMatchObject({ researchFailure: { kind } });
    }
    // The spread compares a replacement with the live stories only: K6 repeats K1, which is no longer one of them.
    expect(await candidates(ep.episodeId)).toMatchObject({ K1: 'REJECTED', K2: 'REJECTED', K3: 'REJECTED', K4: 'RESEARCHING', K5: 'RESEARCHING', K6: 'RESEARCHING', K7: 'PITCHED' });
    for (const key of ['K1', 'K2', 'K3']) expect(await archived(await storyOf(db, ep.episodeId, key))).toBe(true);
    // No owner was asked.
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).holdReason).toBeNull();
    expect(await escalations(ep.frameProjectId)).toEqual([]);
  });

  it('repitches once when no pitched story is left, then holds the episode (research, rounds-exhausted)', async () => {
    const ep = await seedGate1Approved(db, { stories: 3, candidates: SPREAD.slice(0, 4) });
    await atL1(ep);
    const d = director();
    await d.advance(ep.episodeId, 'test');
    // K1 out: K4 replaces it (the last pitched story).
    await researchFailed(db, await storyOf(db, ep.episodeId, 'K1'), 'NonRetryableError: Discovery found no usable sources');
    await d.advance(ep.episodeId, 'test');
    expect(await candidates(ep.episodeId)).toMatchObject({ K1: 'REJECTED', K4: 'RESEARCHING' });
    // K4 out too: nothing is left to commission, so the Director asks for more stories, once.
    const k4 = await storyOf(db, ep.episodeId, 'K4');
    await researched(db, k4);
    await scriptCommission(db, k4, 'REJECTED');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ waiting: 'the repitch is running' });
    const topUps = await db.job.findMany({ where: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH' } });
    expect(topUps.map((j) => [j.status, j.input])).toEqual([['QUEUED', { episodeId: ep.episodeId, mode: 'TOP_UP', want: 4 }]]);
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).repitchesUsed).toBe(1);
    await d.advance(ep.episodeId, 'test');
    expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH' } })).toBe(1);

    // The repitch brings nothing the guard lets through: the owner decides.
    await db.job.update({ where: { id: topUps[0]!.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'COMMISSIONING' });
    const [held] = await escalations(ep.frameProjectId);
    expect(held).toMatchObject({ kind: 'research', code: 'rounds-exhausted', numbers: { live: 2, target: 3, replacementsUsed: 1, repitchesUsed: 1, repitches: 1 } });
    expect(held!.choices.map((c) => c.action)).toEqual(['REPITCH']);
    expect(held!.message).toBe('The episode has 2 of the 3 stories it tells, and its 1 repitch is used and no pitched story is left');
    expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH' } })).toBe(1);

    // The owner asks for one more repitch.
    await ep.episodes.resume(ep.episodeId, { action: 'REPITCH' }, 'owner');
    await d.advance(ep.episodeId, 'test');
    expect(await db.job.count({ where: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH', status: 'QUEUED' } })).toBe(1);
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).repitchesUsed).toBe(2);
  });

  it("holds a failed repitch (pitch, job-failed) with 'Pitch again', which pitches again without a rounds-exhausted hold first", async () => {
    const ep = await seedGate1Approved(db, { stories: 3, candidates: SPREAD.slice(0, 4) });
    await atL1(ep);
    const d = director();
    await d.advance(ep.episodeId, 'test');
    await researchFailed(db, await storyOf(db, ep.episodeId, 'K1'), 'NonRetryableError: Discovery found no usable sources');
    await d.advance(ep.episodeId, 'test');
    const k4 = await storyOf(db, ep.episodeId, 'K4');
    await researched(db, k4);
    await scriptCommission(db, k4, 'REJECTED');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ waiting: 'the repitch is running' });
    const [repitch] = await db.job.findMany({ where: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH' } });
    await db.job.update({ where: { id: repitch!.id }, data: { status: 'FAILED', error: 'ProviderError: overloaded (test)', completedAt: new Date() } });

    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'COMMISSIONING' });
    const [held] = await escalations(ep.frameProjectId);
    expect(held).toMatchObject({ kind: 'pitch', code: 'job-failed', key: `pitch-failed:${repitch!.id}`, message: "The episode's repitch failed after its retries: ProviderError: overloaded (test)" });
    // Two stories at hand: fewer than a pilot's three, so going on with them is not offered.
    expect(held!.choices).toEqual([{ action: 'REPITCH', label: 'Pitch again' }]);

    await ep.episodes.resume(ep.episodeId, { action: 'REPITCH' }, 'owner');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'ADVANCED', waiting: 'the repitch is running' });
    const pitches = await db.job.findMany({ where: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH' }, orderBy: { createdAt: 'asc' } });
    expect(pitches.map((j) => j.status)).toEqual(['FAILED', 'QUEUED']);
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).repitchesUsed).toBe(2);
    // No rounds-exhausted hold came first: the owner was asked once.
    expect((await escalations(ep.frameProjectId)).map((e) => e.code)).toEqual(['job-failed']);
  });
});

describe('at L0 the owner decides what comes of a research that fell short (KI-995)', () => {
  const SHORT =
    'NonRetryableError: Research quality gate failed: Minimum source count (4 distinct sources cited; need ≥ 5). ' +
    'Dossier v1 saved as DRAFT for inspection.';
  const PAGES = { version: 1, promptVersion: 'research-v1', plan: [{ id: 'Q1' }], retrieved: [{ key: 'S1' }] };
  const saved = { ...PAGES, synthesis: { claims: [] }, review: { issues: [] } };
  const newestJob = (projectId: string) =>
    db.job.findFirstOrThrow({ where: { projectId, type: 'RESEARCH' }, orderBy: { createdAt: 'desc' } });

  /** Three stories in research, and K2's just fell short with its answers saved: the episode as its owner finds it. */
  async function fallsShort() {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    const k2 = await storyOf(db, ep.episodeId, 'K2');
    const fail = async () => {
      const id = await researchFailed(db, k2, SHORT);
      await db.job.update({ where: { id }, data: { checkpoint: saved } });
      expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ outcome: 'HELD', status: 'COMMISSIONING' });
      return id;
    };
    const go = (action: 'CONTINUE' | 'REPLACE') =>
      ep.episodes.resume(ep.episodeId, { action, ...(action === 'REPLACE' ? { candidateKey: 'K2' } : {}) }, 'owner');
    return { ep, d, k2, fail, go };
  }

  it('asks before anything is thrown away: no row, no other story, nothing archived, and one question', async () => {
    const { ep, d, k2, fail } = await fallsShort();
    const job = await fail();
    expect(await candidates(ep.episodeId)).toMatchObject({ K2: 'RESEARCHING', K4: 'PITCHED' });
    expect(await ledger(ep.episodeId)).toEqual([]);
    expect(await archived(k2)).toBe(false);
    await d.advance(ep.episodeId, 'test');
    const asked = await escalations(ep.frameProjectId);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kind: 'research', code: 'job-failed', key: `research-short:again:${k2}:${job}` });
    expect(asked[0]!.choices.map((c) => c.action)).toEqual(['CONTINUE', 'REPLACE']);
    expect(await db.job.count({ where: { projectId: k2, type: 'RESEARCH' } })).toBe(1);
  });

  it('goes on from the same pages, then from the start, each a new job without the answers it failed for', async () => {
    const { ep, d, k2, fail, go } = await fallsShort();
    await fail();
    await go('CONTINUE');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ waiting: '3 stories are still in research' });
    const again = await newestJob(k2);
    const short = ['it rests on 4 sources, and it needs 5'];
    expect(again).toMatchObject({ status: 'QUEUED', checkpoint: { ...PAGES, short } });
    expect(again.checkpoint).not.toHaveProperty('synthesis');
    expect(again.checkpoint).not.toHaveProperty('review');
    expect((await db.project.findUniqueOrThrow({ where: { id: k2 } })).status).toBe('RESEARCHING');

    const second = await fail();
    expect((await escalations(ep.frameProjectId)).at(-1)).toMatchObject({ key: `research-short:more:${k2}:${second}` });
    await go('CONTINUE');
    await d.advance(ep.episodeId, 'test');
    expect(await newestJob(k2)).toMatchObject({ status: 'QUEUED', checkpoint: null });
    // Pressed once, done once: another look queues nothing more.
    await d.advance(ep.episodeId, 'test');
    expect(await db.job.count({ where: { projectId: k2, type: 'RESEARCH' } })).toBe(3);
    expect(await candidates(ep.episodeId)).toMatchObject({ K2: 'RESEARCHING', K4: 'PITCHED' });
  });

  it('replace: the story goes with its row, and the one the choice named is researched in its place', async () => {
    const { ep, d, k2, fail, go } = await fallsShort();
    await fail();
    const label = (await escalations(ep.frameProjectId))[0]!.choices[1]!.label;
    expect(label).toBe('Tell K4 "The Gate to Hell" instead of K2 (about $4.50)');
    await go('REPLACE');
    await d.advance(ep.episodeId, 'test');
    expect(await candidates(ep.episodeId)).toMatchObject({ K2: 'REJECTED', K4: 'RESEARCHING' });
    expect(await archived(k2)).toBe(true);
    const rows = await ledger(ep.episodeId);
    expect(rows.map((r) => [r.stage, r.outcome, r.decidedBy])).toEqual([['RESEARCH', 'REJECTED', 'owner']]);
  });

  it('clears the question itself once the owner started the research again on the story’s own page', async () => {
    const { ep, d, k2, fail } = await fallsShort();
    const job = await fail();
    await ep.projects.retryJob(job, 'owner');
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ waiting: '3 stories are still in research' });
    expect(await holdOf(ep.episodeId)).toBeNull();
    expect((await resumes(ep.frameProjectId)).at(-1)).toMatchObject({ action: 'CONTINUE', by: 'director' });
    expect(await db.job.count({ where: { projectId: k2, type: 'RESEARCH' } })).toBe(2);
  });
});

describe('to SCRIPTING and back', () => {
  it('moves to SCRIPTING once the stories are accepted, and back to COMMISSIONING when a story is under the runtime floor', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K1', 'K2', 'K3']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'SCRIPTING' });
    // K2's architecture is approved at a minute: the runtime would need padding.
    const k2 = await storyOf(db, ep.episodeId, 'K2');
    await scriptApproved(db, k2, { estimatedSec: 60, stage: 'STORY' });
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'COMMISSIONING', waiting: '1 story is still in research' });
    const runtime = (await ledger(ep.episodeId)).filter((r) => r.decisionKey.startsWith('runtime:'));
    expect(runtime.map((r) => [r.decisionKey, r.stage, r.outcome, r.resolvable])).toEqual([[DECISION_KEYS.runtime(k2, 'STORY', 1), 'STORY', 'REJECTED', true]]);
    expect(runtime[0]!.reason).toMatch(/^The runtime would need padding: the approved architecture \(v1\) is estimated at 60 s, under the format's floor of \d+ s$/);
    expect(await candidates(ep.episodeId)).toMatchObject({ K2: 'REJECTED', K4: 'RESEARCHING' });
    expect(await archived(k2)).toBe(true);
  });

  it('keeps a story its owner approved at 3:25, and buys no other in its place (KI-968)', async () => {
    const ep = await seedGate1Approved(db, { stories: 3 });
    const d = director();
    await d.advance(ep.episodeId, 'test');
    for (const key of ['K1', 'K2', 'K3']) {
      const p = await storyOf(db, ep.episodeId, key);
      await researched(db, p);
      await scriptCommission(db, p, 'ACCEPTED');
    }
    await d.advance(ep.episodeId, 'test');
    const k2 = await storyOf(db, ep.episodeId, 'K2');
    await scriptApproved(db, k2, { estimatedSec: 205, by: 'owner' });
    const jobs = () => db.job.count({ where: { project: { episodeId: ep.episodeId } } });
    const before = await jobs();
    expect(await d.advance(ep.episodeId, 'test')).toMatchObject({ status: 'SCRIPTING', waiting: '1 of 3 scripts are approved' });
    expect(await candidates(ep.episodeId)).toMatchObject({ K2: 'ACCEPTED', K4: 'PITCHED' });
    expect(await archived(k2)).toBe(false);
    expect((await ledger(ep.episodeId)).filter((r) => r.decisionKey.startsWith('runtime:'))).toEqual([]);
    expect(await jobs()).toBe(before);
  });
});
