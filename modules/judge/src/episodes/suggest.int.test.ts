import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { EPISODE_ESCALATED, EPISODE_MORE_ASKED, EpisodeEscalatedData, EpisodeMoreAskedData, EpisodeSettings, type PitchCandidate } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ProviderSet } from '@docengine/providers';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { EpisodeDirector } from './director.ts';
import { EpisodePitchResult, WEAK_PITCH_HOLD, createEpisodePitchStage } from './pitch.ts';
import { EPISODE_EVENTS, EpisodeService } from './service.ts';
import { askHeldKey, ownerTopUps, pendingTopUp } from './steps/pitching.ts';
import { CountingSearch, FakePitchAI, experimentsPitch, pitchStory, themedPitch } from './testing.ts';

/**
 * PITCH-1 on a real database, through the service, the EpisodeDirector and the pitch job (a scripted writer and a
 * search that counts): the owner says how many stories the first pitch suggests (each through the guard and the
 * probe), and asks for more while the pitch waits for Gate 1 ("Suggest more"): one TOP_UP job for the ask, steered by
 * the note, its stories appended after the others and pickable at Gate 1, which waits until they are in (a 409 that
 * changes nothing); a double tap asks once; three asks at most; refused while pitching, after Gate 1, and while the
 * owner owes an answer; a weak pitch's hold is set aside while the stories are found and set again after. Nothing is
 * paid.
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

function setup() {
  const ai = new FakePitchAI();
  const search = new CountingSearch();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, research: search };
  const projects = new ProjectService({ db });
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects, providers, handlers: { ...createMockStageHandlers(), EPISODE_PITCH: createEpisodePitchStage() }, retryBaseDelayMs: 0 });
  const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 20 });
  const director = new EpisodeDirector({ db, projects });
  directors.push(director);
  return { ai, search, runner, episodes, director };
}
type Setup = ReturnType<typeof setup>;

async function channel() {
  return createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
}

const story = (title: string, subjectKey: string, era: string, region: string, tone: PitchCandidate['tone'], score: number) => pitchStory({ title, subjectKey, era, region, tone, score });

/** The e2e's eight stories and two more: ten for the owner to pick from (scores fall from K1 to K10). */
const tenStories = () => {
  const pitch = experimentsPitch();
  return { ...pitch, candidates: [...pitch.candidates, story('The Radium Girls', 'Radium Girls poisoning, 1917', '1910s', 'United States, New Jersey', 'TRAGEDY', 8.2), story('The Kite That Caught Lightning', 'Franklin kite experiment, 1752', '18th century', 'British America', 'WONDER', 8.1)] };
};

/** Stories for the owner's asks, none of them the episode's own (each ask takes the next ones). */
const SPARE = [
  ['The Elephant on Acid', 'Tusko the elephant LSD experiment, 1962', '1960s', 'United States, Oklahoma', 'ABSURD'],
  ['The Pigeon-Guided Missile', 'Project Pigeon, 1940s', '1940s', 'United States', 'ABSURD'],
  ['The Bat Bombs', 'Project X-Ray bat bomb, 1943', '1940s', 'United States, New Mexico', 'ABSURD'],
  ['The Stanford Prison', 'Stanford prison experiment, 1971', '1970s', 'United States, California', 'TRAGEDY'],
  ['The Cave of Robbers', 'Robbers Cave experiment, 1954', '1950s', 'United States, Oklahoma', 'MYSTERY'],
  ['The Starfish in Space', 'Starfish Prime test, 1962', '1960s', 'Pacific Ocean', 'WONDER'],
  ['The Smallpox Lab', 'Birmingham smallpox outbreak, 1978', '1970s', 'United Kingdom, Birmingham', 'TRAGEDY'],
  ['The Rainmaker', 'Charles Hatfield San Diego flood, 1916', '1910s', 'United States, San Diego', 'ABSURD'],
] as const;
let spare = 0;
/** A top-up's stories (the TOP_UP answer has candidates only), scored from `score` up, the next `n` spare ones. */
const more = (n: number, score = 7.5) => ({
  candidates: Array.from({ length: n }, (_, i) => {
    const [title, subjectKey, era, region, tone] = SPARE[spare++ % SPARE.length]!;
    return story(title, subjectKey, era, region, tone, score + i / 10);
  }),
});

/** Six strong stories with no variety (one era, one region, one tone): the pitch is held as weak for Gate 1. */
const samey = () =>
  themedPitch('Secret projects of the Cold War', [
    story('The Ghost Army', 'Ghost Army deception unit, 1944', '1950s', 'United States', 'MYSTERY', 9),
    story('Project Iceworm', 'Project Iceworm, 1960', '1950s', 'United States, Greenland base', 'MYSTERY', 9),
    story('Operation Mockingbird', 'Operation Mockingbird, 1950', '1950s', 'United States', 'MYSTERY', 9),
    story('The Acoustic Kitty', 'Acoustic Kitty project, 1961', '1950s', 'United States', 'MYSTERY', 9),
    story('Project Horizon', 'Project Horizon lunar base plan, 1959', '1950s', 'United States', 'MYSTERY', 9),
    story('Operation Paperclip', 'Operation Paperclip, 1945', '1950s', 'United States', 'MYSTERY', 9),
  ]);

/** The owner's pitch, its INITIAL job ensured by the Director and run: the episode is PITCHED. */
async function pitched(s: Setup, input: Parameters<EpisodeService['pitch']>[2] = {}, ...answers: unknown[]) {
  const ep = await s.episodes.pitch('say-what', 'owner', input);
  expect(await s.director.advance(ep.id, 'test')).toMatchObject({ status: 'PITCHING' });
  s.ai.queue(...(answers.length ? answers : [experimentsPitch()]));
  await s.runner.drain();
  const job = await db.job.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH' }, orderBy: { createdAt: 'asc' } });
  expect(job.status).toBe('SUCCEEDED');
  expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe('PITCHED');
  return { ep, job, result: EpisodePitchResult.parse(job.result) };
}

/** The owner's ask answered: the Director ensures its job, the runner runs it, and the Director looks again. */
async function answered(s: Setup, episodeId: string) {
  await s.director.advance(episodeId, 'test');
  await s.runner.drain();
  return s.director.advance(episodeId, 'test');
}

const pitchJobs = (frameProjectId: string) => db.job.findMany({ where: { projectId: frameProjectId, type: 'EPISODE_PITCH' }, orderBy: { createdAt: 'asc' }, select: { id: true, status: true, input: true, result: true } });
const pitchedRanks = async (episodeId: string) => (await db.episodeCandidate.findMany({ where: { episodeId, status: 'PITCHED' }, orderBy: { rank: 'asc' } })).map((c) => [c.candidateKey, c.rank] as const);
const rejection = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a refusal'); }, (err: Error) => err.message);

describe('how many stories the owner picks from (suggest)', () => {
  it('the first pitch asks the writer for that many: ten candidates, each through the guard, each kept one probed', async () => {
    const s = setup();
    const ch = await channel();
    await db.commissioningDecision.create({ data: { decisionKey: 'retire:test-philadelphia', channelId: ch.channelId, storyKey: 'philadelphia-experiment-1943', stage: 'PITCH', outcome: 'REJECTED', reason: 'Retired by the owner (test)', resolvable: false, retired: true, guideVersion: 1, decidedBy: 'owner' } });
    const { ep, job, result } = await pitched(s, { stories: 5, suggest: 10 }, tenStories());

    // Snapshotted with the episode, on its creation event, and asked of the writer by the Director's INITIAL job.
    const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    expect(EpisodeSettings.parse(row.settings)).toMatchObject({ suggest: 10 });
    const created = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.CREATED } });
    expect(created.data).toMatchObject({ suggest: 10 });
    expect(created.message).toContain('The owner asked for 10 stories to pick from');
    expect(job.input).toEqual({ episodeId: ep.id, mode: 'INITIAL', want: 10 });
    expect(s.ai.requests).toHaveLength(1);
    expect(s.ai.requests[0]!.prompt).toContain('and 10 candidate stories for it.');

    // Ten candidates: the guard dropped the retired K8 (no search); the probe searched each of the other nine twice.
    expect(result).toMatchObject({ outcome: 'PITCHED', calls: 1, searches: 18, topUp: null, hold: null });
    expect(result.guardDrops.map((d) => [d.key, d.rule])).toEqual([['K8', 'RETIRED']]);
    const candidates = await db.episodeCandidate.findMany({ where: { episodeId: ep.id }, orderBy: { rank: 'asc' } });
    expect(candidates).toHaveLength(10);
    expect(candidates.filter((c) => c.status === 'PITCHED').map((c) => c.candidateKey)).toEqual(['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K9', 'K10']);
    for (const c of candidates.filter((x) => x.status === 'PITCHED')) expect(c.probe).toMatchObject({ searches: 2 });
    expect(candidates.find((c) => c.candidateKey === 'K8')).toMatchObject({ status: 'DROPPED', probe: { searches: 0 } });
    expect(s.search.count).toBe(18);
    expect(s.search.queries.some((q) => q.query.includes('Philadelphia'))).toBe(false);
  });

  it('is from the story count to 12: fewer is a 409 in plain words, more a contract refusal; absent, the pitch asks for 8 as before', async () => {
    const s = setup();
    await channel();
    expect(await rejection(s.episodes.pitch('say-what', 'owner', { stories: 6, suggest: 5 }))).toBe('To pick 6 stories, ask for at least 6 suggestions');
    expect(await rejection(s.episodes.pitch('say-what', 'owner', { suggest: 13 }))).toContain('the studio suggests at most 12 stories: ask for 12 or fewer');
    expect(await rejection(s.episodes.pitch('say-what', 'owner', { suggest: 2 }))).toContain('to pick 3 stories, ask for at least 3 suggestions');
    expect(await db.episode.count()).toBe(0);

    const { ep, job } = await pitched(s);
    expect(job.input).toEqual({ episodeId: ep.id, mode: 'INITIAL', want: 8 });
    expect(EpisodeSettings.parse((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).settings).suggest).toBeUndefined();
    expect(s.ai.requests[0]!.prompt).toContain('and 8 candidate stories for it.');
  });
});

describe('suggestMore', () => {
  it('at PITCHED: one TOP_UP job for the ask, steered by the note; its stories appended after the others, pickable at Gate 1; who asked is on the events', async () => {
    const s = setup();
    await channel();
    const { ep } = await pitched(s);
    expect(await pitchedRanks(ep.id)).toEqual([['K1', 1], ['K2', 2], ['K3', 3], ['K4', 4], ['K5', 5], ['K6', 6], ['K7', 7], ['K8', 8]]);

    const note = 'Stories from Asia, please.\nAt least one before 1900.';
    const asked = await s.episodes.suggestMore(ep.id, { count: 3, note }, 'owner');
    expect(asked).toMatchObject({ episodeId: ep.id, asked: 3, requested: 3, note, askedBy: 'owner', asksLeft: 2 });
    const event = await db.projectEvent.findUniqueOrThrow({ where: { id: asked.askId } });
    expect(event).toMatchObject({ projectId: ep.frameProjectId, type: EPISODE_MORE_ASKED });
    expect(EpisodeMoreAskedData.parse(event.data)).toMatchObject({ episodeId: ep.id, count: 3, requested: 3, note, held: null, by: 'owner' });
    expect(event.message).toBe(`owner asked for 3 more stories for "Experiments that went horribly wrong": "${note}"`);
    expect(await pendingTopUp(db, ep.id)).toMatchObject({ askId: asked.askId, jobId: null, status: 'ASKED', count: 3, note, askedBy: 'owner' });

    // The Director starts one TOP_UP job for the ask and waits on it; looking again starts nothing more.
    expect(await s.director.advance(ep.id, 'test')).toMatchObject({ outcome: 'ADVANCED', actions: 1, status: 'PITCHED', waiting: 'finding the 3 more stories the owner asked for' });
    expect(await s.director.advance(ep.id, 'test')).toMatchObject({ actions: 0, waiting: 'finding the 3 more stories the owner asked for' });
    const jobs = await pitchJobs(ep.frameProjectId);
    expect(jobs.map((j) => [j.status, j.input])).toEqual([
      ['SUCCEEDED', { episodeId: ep.id, mode: 'INITIAL', want: 8 }],
      ['QUEUED', { episodeId: ep.id, mode: 'TOP_UP', want: 3, ask: asked.askId, note }],
    ]);
    expect(await pendingTopUp(db, ep.id)).toMatchObject({ askId: asked.askId, jobId: jobs[1]!.id, status: 'QUEUED' });

    s.ai.queue(more(3));
    await s.runner.drain();
    const done = await db.job.findUniqueOrThrow({ where: { id: jobs[1]!.id } });
    expect(done.status).toBe('SUCCEEDED');
    const result = EpisodePitchResult.parse(done.result);
    expect(result).toMatchObject({ mode: 'TOP_UP', outcome: 'TOPPED_UP', ask: asked.askId, calls: 1, searches: 6, hold: null, duplicates: [] });

    // The writer read the owner's note as data, and was asked for three more for the fixed theme.
    const prompt = s.ai.requests[1]!.prompt;
    expect(s.ai.requests[1]!.schemaName).toBe('EpisodePitchTopUp');
    expect(prompt).toContain('THE THEME (fixed): "Experiments that went horribly wrong"');
    expect(prompt).toContain("THE OWNER'S NOTE ON THESE STORIES");
    expect(prompt).toContain('> Stories from Asia, please.\n> At least one before 1900.');
    expect(prompt).toMatch(/Pitch 3 more candidate stories for this theme\.$/);

    // Appended after the eight, ranked after them; the episode is still PITCHED and waits for Gate 1.
    const ranked = await pitchedRanks(ep.id);
    expect(ranked.slice(0, 8)).toEqual([['K1', 1], ['K2', 2], ['K3', 3], ['K4', 4], ['K5', 5], ['K6', 6], ['K7', 7], ['K8', 8]]);
    expect(ranked.slice(8).map(([, r]) => r)).toEqual([9, 10, 11]);
    expect(ranked.slice(8).map(([k]) => k).sort()).toEqual(['K10', 'K11', 'K9']);
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'PITCHED', holdReason: null });
    const pitchedEvent = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.PITCHED }, orderBy: { createdAt: 'desc' } });
    expect(pitchedEvent.message).toBe('More stories the owner asked for for "Experiments that went horribly wrong": 3 added for Gate 1, after the stories pitched before');
    expect(pitchedEvent.data).toMatchObject({ ask: asked.askId });
    expect(await pendingTopUp(db, ep.id)).toBeNull();
    expect(await ownerTopUps(db, ep.id)).toEqual({ pending: null, used: 1, left: 2, last: { askId: asked.askId, status: 'SUCCEEDED', added: 3, error: null } });
    expect(await s.director.advance(ep.id, 'test')).toMatchObject({ actions: 0, waiting: 'Gate 1: the owner decides the theme' });
    expect(await pitchJobs(ep.frameProjectId)).toHaveLength(2);

    // Pickable at Gate 1: the owner puts K9 first.
    await s.episodes.decide(ep.id, { decision: 'APPROVE', first: ['K9'] }, 'owner');
    expect((await pitchedRanks(ep.id))[0]).toEqual(['K9', 1]);
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe('COMMISSIONING');

    // After Gate 1: refused in plain words.
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 2 }, 'owner'))).toBe(`The theme of episode ${ep.id} was already decided (the episode is commissioning): more stories are suggested only while the pitch waits for Gate 1`);
  });

  it('Gate 1 waits while the ask is answered (asked, queued or running): a 409 that changes nothing; once the stories are in it decides', async () => {
    const s = setup();
    await channel();
    const { ep } = await pitched(s);
    const before = await pitchedRanks(ep.id);
    const STILL = "We're still finding more stories for this episode: pick once they are in";
    const approve = () => s.episodes.decide(ep.id, { decision: 'APPROVE', strike: ['K2'], first: ['K3'] }, 'owner');
    const deny = () => s.episodes.decide(ep.id, { decision: 'DENY', reason: 'Not this theme for now, thank you (test)' }, 'owner');
    const unchanged = async () => {
      expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'PITCHED', themeDecidedAt: null, themeDecidedBy: null });
      expect(await pitchedRanks(ep.id)).toEqual(before);
      expect(await db.commissioningDecision.count()).toBe(0);
      expect(await db.project.count({ where: { episodeId: ep.id, kind: 'EPISODE_STORY' } })).toBe(0);
    };

    const asked = await s.episodes.suggestMore(ep.id, { count: 2 }, 'owner');
    // Asked: the Director has not started its job yet.
    expect(await rejection(approve())).toBe(STILL);
    expect(await rejection(deny())).toBe(STILL);
    await unchanged();
    // Queued.
    await s.director.advance(ep.id, 'test');
    expect(await rejection(approve())).toBe(STILL);
    await unchanged();
    // Running: the owner's Start lands while the probe searches.
    let tried: Promise<[string, string]> | null = null;
    s.search.before = () => {
      tried ??= (async () => {
        const job = await db.job.findFirstOrThrow({ where: { projectId: ep.frameProjectId, input: { path: ['ask'], equals: asked.askId } } });
        return [job.status, await rejection(approve())];
      })();
    };
    s.ai.queue(more(2));
    await s.runner.drain();
    s.search.before = null;
    expect(await tried).toEqual(['RUNNING', STILL]);
    expect(await ownerTopUps(db, ep.id)).toMatchObject({ pending: null, last: { askId: asked.askId, status: 'SUCCEEDED', added: 2 } });
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'PITCHED', themeDecidedAt: null });
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.id, status: 'PITCHED' } })).toBe(10);

    // The stories are in: Gate 1 decides, a new one first.
    const added = (await pitchedRanks(ep.id)).slice(8).map(([k]) => k);
    await s.episodes.decide(ep.id, { decision: 'APPROVE', strike: ['K2'], first: [added[0]!] }, 'owner');
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'COMMISSIONING', themeDecidedBy: 'owner' });
    expect((await pitchedRanks(ep.id))[0]).toEqual([added[0], 1]);
  });

  it('a double tap asks once: one ask, one job', async () => {
    const s = setup();
    await channel();
    const { ep } = await pitched(s);
    const taps = await Promise.allSettled([s.episodes.suggestMore(ep.id, { count: 2 }, 'owner'), s.episodes.suggestMore(ep.id, { count: 2 }, 'owner')]);
    expect(taps.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    const refused = taps.find((t) => t.status === 'rejected') as PromiseRejectedResult;
    expect((refused.reason as Error).message).toBe("We're already finding more stories: they will appear here");
    // Again once the job is queued, and while it runs.
    await s.director.advance(ep.id, 'test');
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 2 }, 'owner'))).toBe("We're already finding more stories: they will appear here");
    await Promise.all([s.director.advance(ep.id, 'test'), s.director.advance(ep.id, 'test')]);
    expect(await db.projectEvent.count({ where: { projectId: ep.frameProjectId, type: EPISODE_MORE_ASKED } })).toBe(1);
    expect((await pitchJobs(ep.frameProjectId)).filter((j) => (j.input as { mode: string }).mode === 'TOP_UP')).toHaveLength(1);
  });

  it('three asks at most (an ask whose job failed is not counted): the fourth is refused', async () => {
    const s = setup();
    await channel();
    const { ep } = await pitched(s);
    // The first ask's job fails (the writer has no answer): it is not counted, and the owner may ask again.
    const failed = await s.episodes.suggestMore(ep.id, { count: 1 }, 'owner');
    await answered(s, ep.id);
    expect(await ownerTopUps(db, ep.id)).toMatchObject({ pending: null, used: 0, left: 3, last: { askId: failed.askId, status: 'FAILED', added: null } });

    for (const [i, n] of [1, 2, 1].entries()) {
      s.ai.queue(more(n));
      const asked = await s.episodes.suggestMore(ep.id, { count: n }, `owner-${i + 1}`);
      expect(asked).toMatchObject({ asked: n, asksLeft: 2 - i });
      await answered(s, ep.id);
    }
    expect(await ownerTopUps(db, ep.id)).toMatchObject({ pending: null, used: 3, left: 0, last: { status: 'SUCCEEDED', added: 1 } });
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.id, status: 'PITCHED' } })).toBe(12);
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 1 }, 'owner'))).toBe('You have asked for more stories 3 times on this episode, the most there is: pick from the stories suggested so far');
    expect(await db.projectEvent.count({ where: { projectId: ep.frameProjectId, type: EPISODE_MORE_ASKED } })).toBe(4);
    const by = (await db.projectEvent.findMany({ where: { projectId: ep.frameProjectId, type: EPISODE_MORE_ASKED }, orderBy: { createdAt: 'asc' } })).map((e) => EpisodeMoreAskedData.parse(e.data).by);
    expect(by).toEqual(['owner', 'owner-1', 'owner-2', 'owner-3']);
  });

  it('is refused while the episode is pitched, while the owner owes an answer, while the channel is paused, past the candidate keys, and for no episode', async () => {
    const s = setup();
    const ch = await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 2 }, 'owner'))).toBe(`Episode ${ep.id} is still being pitched: ask for more stories once its first suggestions are in`);
    await s.director.advance(ep.id, 'test');
    s.ai.queue(experimentsPitch());
    await s.runner.drain();

    // A body the contract refuses.
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 9 }, 'owner'))).toContain('ask for at most 8 more stories at a time');
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 2, note: 'x'.repeat(501) }, 'owner'))).toContain('a note is at most 500 characters');

    // A hold that is not the pitch's own waits for the owner's answer.
    await db.episode.update({ where: { id: ep.id }, data: { holdReason: 'budget: the episode is over its cap', heldAt: new Date() } });
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 2 }, 'owner'))).toBe(`Episode ${ep.id} is held (the episode is over its cap): answer the hold first, then ask for more stories`);
    await db.episode.update({ where: { id: ep.id }, data: { holdReason: null, heldAt: null } });

    await db.channel.update({ where: { id: ch.channelId }, data: { status: 'PAUSED' } });
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 2 }, 'owner'))).toBe('Say What? is paused: nothing new starts in it until it is active again');
    await db.channel.update({ where: { id: ch.channelId }, data: { status: 'ACTIVE' } });

    // Never past K99: none left is refused, fewer left than asked is cut to them.
    await db.episodeCandidate.update({ where: { episodeId_candidateKey: { episodeId: ep.id, candidateKey: 'K8' } }, data: { candidateKey: 'K99' } });
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 2 }, 'owner'))).toBe(`Episode ${ep.id} has used every candidate key (K1–K99): no more stories are suggested for it`);
    await db.episodeCandidate.update({ where: { episodeId_candidateKey: { episodeId: ep.id, candidateKey: 'K99' } }, data: { candidateKey: 'K98' } });
    const cut = await s.episodes.suggestMore(ep.id, { count: 3 }, 'owner');
    expect(cut).toMatchObject({ asked: 1, requested: 3 });
    expect((await db.projectEvent.findUniqueOrThrow({ where: { id: cut.askId } })).message).toBe('owner asked for 1 more story for "Experiments that went horribly wrong" (3 asked: the candidate keys left)');

    expect(await rejection(s.episodes.suggestMore(randomUUID(), { count: 2 }, 'owner'))).toMatch(/not found/i);
    // After a denial at Gate 1.
    await db.projectEvent.deleteMany({ where: { id: cut.askId } });
    await s.episodes.decide(ep.id, { decision: 'DENY', reason: 'Not this theme for now, thank you (test)' }, 'owner');
    expect(await rejection(s.episodes.suggestMore(ep.id, { count: 2 }, 'owner'))).toBe(`The theme of episode ${ep.id} was already decided (the episode is denied): more stories are suggested only while the pitch waits for Gate 1`);
  });

  it("sets a weak pitch's hold aside while the stories are found, and the Director sets it again once they are in: Gate 1 still decides it", async () => {
    const s = setup();
    await channel();
    const varied = { candidates: [story('The Tsar Bomba', 'Tsar Bomba test, 1961', '1960s', 'Soviet Union', 'WONDER', 7), story('The Kyshtym Cloud', 'Kyshtym disaster, 1957', '1950s', 'Soviet Union, Urals', 'TRAGEDY', 7), story('The Berlin Tunnel', 'Operation Gold, 1955', '1940s', 'Germany, Berlin', 'TRIUMPH', 7)] };
    const { ep } = await pitched(s, {}, samey(), varied);
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'PITCHED', holdReason: WEAK_PITCH_HOLD });
    expect(await s.director.advance(ep.id, 'test')).toMatchObject({ outcome: 'HELD' });

    const asked = await s.episodes.suggestMore(ep.id, { count: 2 }, 'owner');
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ holdReason: null, heldAt: null });
    const event = await db.projectEvent.findUniqueOrThrow({ where: { id: asked.askId } });
    expect(EpisodeMoreAskedData.parse(event.data).held).toBe(WEAK_PITCH_HOLD);
    expect(event.message).toBe(`owner asked for 2 more stories for "Secret projects of the Cold War". The pitch's hold (not enough distinct candidates) is set aside until they are in`);

    s.ai.queue(more(2, 8));
    const after = await answered(s, ep.id);
    expect(after).toMatchObject({ outcome: 'HELD', waiting: 'not enough distinct candidates' });
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'PITCHED', holdReason: WEAK_PITCH_HOLD });
    const escalations = (await db.projectEvent.findMany({ where: { projectId: ep.frameProjectId, type: EPISODE_ESCALATED } })).map((e) => EpisodeEscalatedData.parse(e.data));
    expect(escalations.map((x) => [x.kind, x.key, x.choices.length])).toEqual([['pitch', askHeldKey(asked.askId), 0]]);
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.id, status: 'PITCHED' } })).toBe(11);

    // The set-again hold is the pitch's own: a second ask sets it aside again, and carries it.
    s.ai.queue(more(1, 8));
    const again = await s.episodes.suggestMore(ep.id, { count: 1 }, 'owner');
    expect(EpisodeMoreAskedData.parse((await db.projectEvent.findUniqueOrThrow({ where: { id: again.askId } })).data).held).toBe(WEAK_PITCH_HOLD);
    expect(await answered(s, ep.id)).toMatchObject({ outcome: 'HELD', waiting: 'not enough distinct candidates' });

    // Gate 1 decides the weak pitch as before: approval clears the hold.
    await s.episodes.decide(ep.id, { decision: 'APPROVE' }, 'owner');
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'COMMISSIONING', holdReason: null });
  });
});
