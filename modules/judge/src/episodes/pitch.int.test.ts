import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import type { PitchCandidate } from '@docengine/core';
import type { Job } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, createStageContext, isRetryable, silentLogger } from '@docengine/pipeline';
import { ALL_MOCK, ProviderError, createProviders, type ObjectGenerationRequest, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { criterionKeysIn } from '../testing.ts';
import { EPISODE_PITCH_TASK, EpisodePitchResult, PitchRaceError, THEME_REPEAT_HOLD, WEAK_PITCH_HOLD, createEpisodePitchStage } from './pitch.ts';
import { EPISODE_EVENTS, EpisodeService } from './service.ts';
import { CountingSearch, FakePitchAI, SAY_WHAT_CRITERIA, experimentsPitch, pitchStory, themedPitch } from './testing.ts';

/**
 * The EPISODE_PITCH job through the JobRunner (§3.1), on a scripted pitch writer and a search provider that counts
 * every probe search: the guard, the probe, the ranking, the variety check and its one top-up, the theme guard, the
 * checkpoint, a repitch. The jobs are enqueued by the test: only the Director enqueues them in the product.
 */

const db = useTestDatabase();

function setup() {
  const ai = new FakePitchAI();
  const search = new CountingSearch();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, research: search };
  const projects = new ProjectService({ db });
  const stage = createEpisodePitchStage({ model: 'pitch-model' });
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects, providers, handlers: { ...createMockStageHandlers(), EPISODE_PITCH: stage }, retryBaseDelayMs: 0 });
  const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 20 });
  return { ai, search, providers, projects, stage, runner, episodes };
}
type Setup = ReturnType<typeof setup>;

async function channel() {
  return createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
}

async function runPitch(s: Setup, episode: { id: string; frameProjectId: string }, input: { mode: 'INITIAL' | 'TOP_UP'; want: number } = { mode: 'INITIAL', want: 8 }) {
  const job = await s.projects.enqueueJob(episode.frameProjectId, { type: 'EPISODE_PITCH', input: { episodeId: episode.id, ...input } }, 'test');
  await s.runner.drain();
  const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
  return { job: done, result: done.status === 'SUCCEEDED' ? EpisodePitchResult.parse(done.result) : null };
}

const story = (title: string, subjectKey: string, era: string, region: string, tone: PitchCandidate['tone'], score: number) => pitchStory({ title, subjectKey, era, region, tone, score });

/** Six strong stories with no variety: one era, one region, one tone. */
const samey = () =>
  themedPitch('Secret projects of the Cold War', [
    story('The Ghost Army', 'Ghost Army deception unit, 1944', '1950s', 'United States', 'MYSTERY', 9),
    story('Project Iceworm', 'Project Iceworm, 1960', '1950s', 'United States, Greenland base', 'MYSTERY', 9),
    story('Operation Mockingbird', 'Operation Mockingbird, 1950', '1950s', 'United States', 'MYSTERY', 9),
    story('The Acoustic Kitty', 'Acoustic Kitty project, 1961', '1950s', 'United States', 'MYSTERY', 9),
    story('Project Horizon', 'Project Horizon lunar base plan, 1959', '1950s', 'United States', 'MYSTERY', 9),
    story('Operation Paperclip', 'Operation Paperclip, 1945', '1950s', 'United States', 'MYSTERY', 9),
  ]);

/** Three varied stories for the top-up, scored `score`. */
const varied = (score: number) => ({
  candidates: [
    story('The Tsar Bomba', 'Tsar Bomba test, 1961', '1960s', 'Soviet Union', 'WONDER', score),
    story('The Kyshtym Cloud', 'Kyshtym disaster, 1957', '1950s', 'Soviet Union, Urals', 'TRAGEDY', score),
    story('The Berlin Tunnel', 'Operation Gold, 1955', '1940s', 'Germany, Berlin', 'TRIUMPH', score),
  ],
});

describe('EPISODE_PITCH', () => {
  it("pitches the theme and its stories: the guard drops a retired story, the rest are probed, ranked and written; the episode is PITCHED", async () => {
    const s = setup();
    const ch = await channel();
    const retired = await db.commissioningDecision.create({ data: { decisionKey: 'retire:test-philadelphia', channelId: ch.channelId, storyKey: 'philadelphia-experiment-1943', stage: 'PITCH', outcome: 'REJECTED', reason: 'Retired by the owner (test)', resolvable: false, retired: true, guideVersion: 1, decidedBy: 'owner' } });
    const ep = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(experimentsPitch());
    const { job, result } = await runPitch(s, ep);
    expect(job.status).toBe('SUCCEEDED');

    // The guard dropped K8; the Director writes its ledger row from the result.
    expect(result).toMatchObject({ episodeId: ep.id, mode: 'INITIAL', outcome: 'PITCHED', theme: 'Experiments that went horribly wrong', themeKey: 'experiments-went-horribly-wrong', calls: 1, searches: 14, topUp: null, hold: null, resumed: false, duplicates: [] });
    expect(result!.guardDrops).toEqual([{ key: 'K8', storyKey: 'philadelphia-experiment-1943', rule: 'RETIRED', matchedStoryKey: 'philadelphia-experiment-1943', matchedBy: 'KEY', matched: 'philadelphia-experiment-1943', priorDecisionId: retired.id, resolvable: false, retired: true, reason: `resurfaced: the story is retired (ledger ${retired.id})` }]);
    expect(await db.commissioningDecision.count()).toBe(1);
    expect(result!.variety).toEqual({ ok: true, survivors: 7, eras: 5, regions: 3, tones: 4, problems: [] });
    expect(result!.candidates.map((c) => [c.key, c.status, c.rank, c.dropped])).toEqual([
      ['K1', 'PITCHED', 1, null],
      ['K2', 'PITCHED', 2, null],
      ['K3', 'PITCHED', 3, null],
      ['K4', 'PITCHED', 4, null],
      ['K5', 'PITCHED', 5, null],
      ['K6', 'PITCHED', 6, null],
      ['K7', 'PITCHED', 7, null],
      ['K8', 'DROPPED', 8, 'GUARD'],
    ]);

    // The probe: two basic searches per story the guard kept, none for K8, every one recorded on the job.
    expect(s.search.count).toBe(14);
    expect(s.search.queries.some((q) => q.query.includes('Philadelphia'))).toBe(false);
    expect(s.search.queries[0]).toMatchObject({ depth: 'basic', maxResults: 10 });
    const find = s.search.queries.find((q) => q.query === '"Lake Nyos disaster, 1986"')!;
    expect(find.excludeDomains).toContain('youtube.com');
    const coverage = s.search.queries.find((q) => q.query === '"Lake Nyos disaster, 1986" site:youtube.com')!;
    expect(coverage.excludeDomains).toBeUndefined();
    const calls = await db.providerCall.findMany({ where: { jobId: job.id }, select: { kind: true, operation: true, status: true, request: true } });
    expect(calls.filter((c) => c.kind === 'RESEARCH' && c.operation === 'search' && c.status === 'SUCCEEDED')).toHaveLength(14);
    expect(calls.filter((c) => c.kind === 'AI')).toHaveLength(1);
    expect(calls.find((c) => (c.request as { query?: string }).query === '"Lake Nyos disaster, 1986"')!.request).toMatchObject({ purpose: 'episode-probe:find', episodeId: ep.id, candidateKey: 'K1' });

    // The writer: the channel's criteria, the retired story named, the model and effort asked for.
    const req = s.ai.requests[0]!;
    expect(req).toMatchObject({ schemaName: 'EpisodePitch', model: 'pitch-model', effort: 'high', maxTokens: 16_000 });
    expect(criterionKeysIn(req.system)).toEqual([...SAY_WHAT_CRITERIA]);
    expect(req.prompt).toContain('- philadelphia-experiment-1943 — retired');
    expect(req.prompt).toContain('THE EPISODE: 5 true stories, 4–7 minutes each, 25–36 minutes in all.');

    // What was written.
    const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    expect(row).toMatchObject({ status: 'PITCHED', theme: 'Experiments that went horribly wrong', themeKey: 'experiments-went-horribly-wrong', logline: 'Experiments that went horribly wrong: true stories (test logline).', holdReason: null });
    const candidates = await db.episodeCandidate.findMany({ where: { episodeId: ep.id }, orderBy: { rank: 'asc' } });
    expect(candidates).toHaveLength(8);
    expect(candidates[0]).toMatchObject({ candidateKey: 'K1', storyKey: 'lake-nyos-disaster-1986', status: 'PITCHED', era: '1980s', region: 'Cameroon', tone: 'TRAGEDY', pitchScore: 9, rank: 1, newEvidence: null, probe: { searches: 2, results: 6, preferredHits: 2, coverageHits: 1 } });
    expect(candidates[0]!.pitchScores).toEqual({ curiosity: 9, 'narrative-depth': 9, evidence: 9, 'visual-potential': 9, originality: 9, runtime: 9 });
    expect(candidates[7]).toMatchObject({ candidateKey: 'K8', storyKey: 'philadelphia-experiment-1943', status: 'DROPPED', rank: 8, probe: { searches: 0, results: 0, preferredHits: 0, coverageHits: 0 } });
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.PITCHED } });
    expect(event.message).toBe('Pitched "Experiments that went horribly wrong": 7 candidate stories, 1 dropped by the resurfacing guard');
    // The frame's status is the pitch's own business: it stays at IDEA.
    expect(await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId } })).toMatchObject({ status: 'IDEA' });

    // A handler run again on the same job (a crash after the write) answers from the checkpoint: no call, no search.
    const project = await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId } });
    const languageVersion = await db.languageVersion.findFirstOrThrow({ where: { projectId: project.id } });
    const again = await s.stage.run(createStageContext({ job, project, languageVersion, db, providers: s.providers, logger: silentLogger, signal: new AbortController().signal }));
    expect(again).toEqual(job.result);
    expect(s.ai.requests).toHaveLength(1);
    expect(s.search.count).toBe(14);
  });

  it('a story the web cannot find is dropped after one search', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(experimentsPitch());
    s.search.unknown.add('Florence exploding whale');
    const { result } = await runPitch(s, ep);
    expect(result!.candidates.find((c) => c.key === 'K6')).toMatchObject({ status: 'DROPPED', dropped: 'PROBE', rank: 8, probe: { searches: 1, results: 0, preferredHits: 0, coverageHits: 0 } });
    expect(result!.candidates.filter((c) => c.status === 'PITCHED').map((c) => c.key)).toEqual(['K1', 'K2', 'K3', 'K4', 'K5', 'K7', 'K8']);
    expect(result).toMatchObject({ searches: 15, guardDrops: [], hold: null });
    expect(s.search.count).toBe(15);
    expect((await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.PITCHED } })).message).toBe('Pitched "Experiments that went horribly wrong": 7 candidate stories, 1 the web could not find');
  });

  it('a rejected story comes back only on a source a search finds: a made-up source or a date alone does not, and a struck story never does', async () => {
    const s = setup();
    const ch = await channel();
    const decided = new Date(Date.now() - 30 * 86_400_000);
    const since = new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10);
    const reject = (storyKey: string, decisionKey: string) =>
      db.commissioningDecision.create({ data: { decisionKey, channelId: ch.channelId, storyKey, stage: 'RESEARCH', outcome: 'REJECTED', reason: `${storyKey}: the evidence is thin (test)`, resolvable: true, retired: false, guideVersion: 1, decidedBy: 'judge', evidence: { claimKeys: [], sourceIds: [] }, createdAt: decided } });
    const nyos = await reject('lake-nyos-disaster-1986', 'commission:test-1');
    const molasses = await reject('great-molasses-flood-1919', 'commission:test-2');
    const mice = await reject('universe-25-experiment-1968', 'commission:test-3');
    const core = await reject('demon-core-criticality-accidents-1945', 'strike:00000000-0000-7000-8000-000000000001:K4');
    const crater = await reject('darvaza-gas-crater-1971', 'commission:test-5');
    const ep = await s.episodes.pitch('say-what', 'owner');
    const pitch = experimentsPitch();
    const cite = (i: number, newEvidence: string) => (pitch.candidates[i]!.newEvidence = newEvidence);
    cite(0, 'Newly published: https://www.jstor.org/stable/1'); // the probe's own results show it
    cite(1, 'A new history, "The Boston Molasses Disaster Revisited"'); // one more search finds it
    cite(2, 'See https://mouse-utopia-archive.org/files/universe-25'); // made up: no search finds it
    cite(3, `Records released on ${since}: https://www.jstor.org/stable/2`); // struck at Gate 1: nothing brings it back, a source the probe would find included
    cite(4, `Records were released on ${since}, and more in ${new Date().getUTCFullYear()}.`); // a date since the decision, and no source: nothing new
    s.ai.queue(pitch);
    const revisited = { title: 'The Boston Molasses Disaster Revisited', url: 'https://www.bostonhistory.org/molasses-revisited', snippet: 'test page' };
    s.search.pages = (q) => (q.query.startsWith('"The Boston Molasses Disaster Revisited"') ? [revisited] : []);
    const { job, result } = await runPitch(s, ep);
    expect(job.status).toBe('SUCCEEDED');

    expect(result!.admittedOver).toEqual([
      { key: 'K1', storyKey: 'lake-nyos-disaster-1986', over: 'NEW_EVIDENCE', priorDecisionId: nyos.id, source: 'https://www.jstor.org/stable/1' },
      { key: 'K2', storyKey: 'great-molasses-flood-1919', over: 'NEW_EVIDENCE', priorDecisionId: molasses.id, source: 'The Boston Molasses Disaster Revisited' },
    ]);
    expect(result!.guardDrops.map((d) => [d.key, d.rule, d.priorDecisionId, d.reason])).toEqual([
      ['K3', 'NO_NEW_EVIDENCE', mice.id, `resurfaced: the new evidence it names could not be found (ledger ${mice.id})`],
      ['K4', 'STRUCK', core.id, `resurfaced: the owner struck it at Gate 1, and only the owner lifts a strike (ledger ${core.id})`],
      ['K5', 'NO_NEW_EVIDENCE', crater.id, `resurfaced without new evidence (ledger ${crater.id})`],
    ]);
    // K1 two searches, K2 three (one for its source), K3 two (its source not found: no coverage search), K4 and K5 none.
    const probes = Object.fromEntries(result!.candidates.map((c) => [c.key, [c.status, c.dropped, c.probe.searches]]));
    expect(probes).toEqual({ K1: ['PITCHED', null, 2], K2: ['PITCHED', null, 3], K3: ['DROPPED', 'GUARD', 2], K4: ['DROPPED', 'GUARD', 0], K5: ['DROPPED', 'GUARD', 0], K6: ['PITCHED', null, 2], K7: ['PITCHED', null, 2], K8: ['PITCHED', null, 2] });
    expect(result).toMatchObject({ searches: 13, hold: null, topUp: null });
    expect(s.search.count).toBe(13);
    const evidence = s.search.queries.filter((q) => q.query === '"The Boston Molasses Disaster Revisited" Great Molasses Flood, 1919' || q.query === 'https://mouse-utopia-archive.org/files/universe-25');
    expect(evidence.map((q) => [q.depth, q.excludeDomains?.includes('youtube.com')])).toEqual([
      ['basic', true],
      ['basic', true],
    ]);
    const calls = await db.providerCall.findMany({ where: { jobId: job.id, kind: 'RESEARCH' }, select: { request: true } });
    expect(calls.map((c) => c.request as { purpose: string; candidateKey: string }).filter((r) => r.purpose === 'episode-probe:evidence').map((r) => r.candidateKey).sort()).toEqual(['K2', 'K3']);
    // The writer was told how a rejected story comes back, and that a struck one does not.
    expect(s.ai.requests[0]!.prompt).toContain('a source that cannot be found drops the story):\n- ');
    expect(s.ai.requests[0]!.prompt).toContain('- demon-core-criticality-accidents-1945 — demon-core-criticality-accidents-1945: the evidence is thin (test)');
    expect(s.ai.requests[0]!.prompt).not.toContain('struck needs a source');
    expect(s.ai.requests[0]!.system).toContain('Never invent a source or a title; a date alone, or a planned or future event, is not evidence.');
    expect(`${s.ai.requests[0]!.system}\n${s.ai.requests[0]!.prompt}`).not.toMatch(/event (?:that has happened|dated) since the decision/);
  });

  it('a retry after the search for a cited source failed searches for nothing else twice', async () => {
    const s = setup();
    const ch = await channel();
    await db.commissioningDecision.create({ data: { decisionKey: 'commission:test-r', channelId: ch.channelId, storyKey: 'great-molasses-flood-1919', stage: 'RESEARCH', outcome: 'REJECTED', reason: 'thin (test)', resolvable: true, guideVersion: 1, decidedBy: 'judge', createdAt: new Date(Date.now() - 86_400_000) } });
    const ep = await s.episodes.pitch('say-what', 'owner');
    const pitch = experimentsPitch();
    pitch.candidates[1]!.newEvidence = 'A new history, "The Boston Molasses Disaster Revisited"';
    s.ai.queue(pitch);
    let failed = false;
    s.search.before = (q) => {
      if (q.query.startsWith('"The Boston Molasses') && !failed) {
        failed = true;
        throw new ProviderError('fake-search', 'timeout (test)', true);
      }
    };
    s.search.pages = (q) => (q.query.startsWith('"The Boston Molasses') ? [{ title: 'The Boston Molasses Disaster Revisited', url: 'https://www.bostonhistory.org/molasses-revisited', snippet: 'test page' }] : []);
    const { job, result } = await runPitch(s, ep);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    // Two searches a story, and one more for K2's source.
    expect(result).toMatchObject({ resumed: true, calls: 1, searches: 17 });
    expect(result!.admittedOver).toEqual([expect.objectContaining({ key: 'K2', source: 'The Boston Molasses Disaster Revisited' })]);
    // Every search but the failed one was made once: the first attempt's finds came from the checkpoint.
    const queries = s.search.queries.map((q) => q.query);
    expect(queries.filter((q) => q.startsWith('"The Boston Molasses'))).toHaveLength(2);
    expect(queries).toHaveLength(18);
    expect(new Set(queries).size).toBe(17);
    expect(s.ai.requests).toHaveLength(1);
  });

  it('first stories without variety get exactly one top-up; still lacking, the pitch is held as weak for Gate 1', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    // The top-up's stories are varied but score lower: the first five are still the samey ones.
    s.ai.queue(samey(), varied(7));
    const { job, result } = await runPitch(s, ep);
    expect(job.status).toBe('SUCCEEDED');
    expect(s.ai.requests.map((r) => r.schemaName)).toEqual(['EpisodePitch', 'EpisodePitchTopUp']);
    const topUpPrompt = s.ai.requests[1]!.prompt;
    expect(topUpPrompt).toContain('THE THEME (fixed): "Secret projects of the Cold War"');
    expect(topUpPrompt).toContain('- K1 "The Ghost Army" (Ghost Army deception unit, 1944) — 1950s, United States, mystery; ranked 1');
    expect(topUpPrompt).toContain('WHAT THE PITCH LACKS:\n- the first 5 stories cover 1 era (at least 3)');
    expect(topUpPrompt).toMatch(/Pitch 3 more candidate stories for this theme that supply what it lacks, each strong enough to be among the first 5 researched\.$/);
    expect(result).toMatchObject({ outcome: 'PITCHED', calls: 2, searches: 18, hold: WEAK_PITCH_HOLD, topUp: { why: 'VARIETY', want: 3, problems: expect.arrayContaining([expect.stringContaining('1 era')]) } });
    expect(result!.variety).toMatchObject({ ok: false, survivors: 9, eras: 1, regions: 1, tones: 1 });
    expect(result!.candidates.map((c) => [c.key, c.rank])).toEqual([
      ['K1', 1],
      ['K2', 2],
      ['K3', 3],
      ['K4', 4],
      ['K5', 5],
      ['K6', 6],
      ['K7', 7],
      ['K8', 8],
      ['K9', 9],
    ]);
    const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    expect(row).toMatchObject({ status: 'PITCHED', holdReason: WEAK_PITCH_HOLD });
    expect(row.heldAt).toBeInstanceOf(Date);
    expect((await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.PITCHED } })).message).toBe('Pitched "Secret projects of the Cold War": 9 candidate stories. A weak pitch (not enough distinct candidates): the owner sees it at Gate 1');
  });

  it('a top-up that supplies what was missing leaves no hold', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(samey(), varied(9.5));
    const { result } = await runPitch(s, ep);
    expect(result).toMatchObject({ calls: 2, hold: null, variety: { ok: true, eras: 3, regions: 3, tones: 4 } });
    expect(result!.candidates.filter((c) => c.rank <= 3).map((c) => c.key).sort()).toEqual(['K7', 'K8', 'K9']);
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).holdReason).toBeNull();
  });

  it('a theme the owner denied lately is refused once: one more call asks for another; repeated again, the pitch is held', async () => {
    const s = setup();
    await channel();
    // An earlier episode with the theme, denied ten days ago.
    const before = await s.episodes.pitch('say-what', 'owner');
    await db.episode.update({ where: { id: before.id }, data: { status: 'DENIED', theme: 'Experiments That Went Horribly Wrong', themeKey: 'experiments-went-horribly-wrong', themeReason: 'We did experiments last month (test).', themeDecidedAt: new Date(Date.now() - 10 * 86_400_000) } });

    const ep = await s.episodes.pitch('say-what', 'owner');
    const machines = experimentsPitch();
    s.ai.queue(experimentsPitch(), themedPitch('Machines that refused to die', machines.candidates));
    const { result } = await runPitch(s, ep);
    expect(s.ai.requests.map((r) => r.schemaName)).toEqual(['EpisodePitch', 'EpisodePitch']);
    expect(s.ai.requests[0]!.prompt).toContain('- "Experiments That Went Horribly Wrong" — denied by the owner: We did experiments last month (test).');
    expect(s.ai.requests[1]!.prompt).toContain('THE THEME YOU PITCHED WAS REFUSED: "Experiments that went horribly wrong" — repeats a theme the owner denied in the last 90 days ("Experiments That Went Horribly Wrong": We did experiments last month (test).)');
    expect(result).toMatchObject({ theme: 'Machines that refused to die', themeKey: 'machines-refused-die', calls: 2, hold: null, topUp: { why: 'THEME', want: 8 } });
    // Only the stories of the theme pitched were probed.
    expect(s.search.count).toBe(16);

    // The next episode's writer repeats the theme twice: no third call, the pitch is held.
    await db.episode.update({ where: { id: ep.id }, data: { status: 'CANCELLED' } });
    const third = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(experimentsPitch(), experimentsPitch());
    const repeated = await runPitch(s, third);
    expect(repeated.result).toMatchObject({ calls: 2, hold: THEME_REPEAT_HOLD, theme: 'Experiments that went horribly wrong' });
    expect(s.ai.requests).toHaveLength(4);
    expect(await db.episode.findUniqueOrThrow({ where: { id: third.id } })).toMatchObject({ status: 'PITCHED', holdReason: THEME_REPEAT_HOLD });
  });

  it('a retry pays for nothing twice: the first answer and the probes come from the checkpoint', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(
      samey(),
      () => {
        throw new ProviderError('fake-pitch-ai', 'overloaded (test)', true);
      },
      varied(7),
    );
    const { job, result } = await runPitch(s, ep);
    expect(job).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(result).toMatchObject({ resumed: true, calls: 2, searches: 18, hold: WEAK_PITCH_HOLD });
    // The first answer was not asked for again; every story was searched for once.
    expect(s.ai.requests.map((r) => r.schemaName)).toEqual(['EpisodePitch', 'EpisodePitchTopUp', 'EpisodePitchTopUp']);
    expect(s.search.count).toBe(18);
    expect(new Set(s.search.queries.map((q) => q.query)).size).toBe(18);
  });

  it("the writer's scores must be on the profile's criteria: an answer that is not is retried, then the job fails and nothing is written", async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    const wrong = experimentsPitch(['interest', 'evidence', 'fit', 'novelty']);
    s.ai.queue(wrong, wrong, wrong);
    const { job } = await runPitch(s, ep);
    expect(job).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect(job.error).toContain('does not match EpisodePitch');
    expect(s.ai.requests).toHaveLength(3);
    expect(s.search.count).toBe(0);
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'PITCHING', theme: '' });
    expect(await db.episodeCandidate.count()).toBe(0);
    expect(await db.providerCall.count({ where: { jobId: job.id, kind: 'AI', status: 'FAILED' } })).toBe(3);
  });

  it('a repitch (TOP_UP) adds stories for the fixed theme after the episode’s own; a story the episode has is not kept', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(experimentsPitch());
    await runPitch(s, ep);
    // Before Gate 1 a repitch does nothing.
    const early = await runPitch(s, ep, { mode: 'TOP_UP', want: 4 });
    expect(early.result).toMatchObject({ outcome: 'SKIPPED', calls: 0, reason: expect.stringContaining('the episode is pitched') });
    expect(s.ai.requests).toHaveLength(1);

    await s.episodes.decide(ep.id, { decision: 'APPROVE', strike: ['K2'] }, 'owner');
    s.ai.queue({
      candidates: [
        story('The Lake That Exploded Again', 'Lake Nyos disaster, 1986', '1980s', 'Cameroon', 'TRAGEDY', 9),
        story('The Radium Girls', 'Radium Girls poisoning, 1917', '1910s', 'United States, New Jersey', 'TRAGEDY', 8),
        story('The Kite That Caught Lightning', 'Franklin kite experiment, 1752', '18th century', 'British America', 'WONDER', 8.5),
        story('The Mars Probe Lost to Inches', 'Mars Climate Orbiter loss, 1999', '1990s', 'Space', 'ABSURD', 7),
      ],
    });
    const searches = s.search.count;
    const { result } = await runPitch(s, ep, { mode: 'TOP_UP', want: 4 });
    expect(s.ai.requests[1]).toMatchObject({ schemaName: 'EpisodePitchTopUp' });
    expect(s.ai.requests[1]!.prompt).toContain('THE THEME (fixed): "Experiments that went horribly wrong"');
    expect(s.ai.requests[1]!.prompt).toContain('- K2 "The Molasses Wave" (Great Molasses Flood, 1919) — 1910s, United States, Boston, absurd; rejected');
    expect(s.ai.requests[1]!.prompt).toMatch(/Pitch 4 more candidate stories for this theme\.$/);
    expect(result).toMatchObject({ mode: 'TOP_UP', outcome: 'TOPPED_UP', theme: 'Experiments that went horribly wrong', duplicates: ['The Lake That Exploded Again'], calls: 1, searches: 6, variety: null, hold: null });
    expect(result!.candidates.map((c) => [c.key, c.rank])).toEqual([
      ['K9', 10],
      ['K10', 9],
      ['K11', 11],
    ]);
    expect(s.search.count - searches).toBe(6);
    const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    expect(row).toMatchObject({ status: 'COMMISSIONING', theme: 'Experiments that went horribly wrong' });
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.id } })).toBe(11);
  });

  it('a second run of the same job that overlapped the first returns the pitch the first wrote: nothing written twice, the result kept', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(experimentsPitch());
    const job = await s.projects.enqueueJob(ep.frameProjectId, { type: 'EPISODE_PITCH', input: { episodeId: ep.id, mode: 'INITIAL', want: 8 } }, 'test');
    const project = await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId } });
    const languageVersion = await db.languageVersion.findFirstOrThrow({ where: { projectId: project.id } });
    const run = (providers: ProviderSet) => s.stage.run(createStageContext({ job, project, languageVersion, db, providers, logger: silentLogger, signal: new AbortController().signal }));

    // The first run (a worker whose lock was taken over) asks the writer, then waits in its first search.
    const held = new CountingSearch();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let searching!: () => void;
    const inSearch = new Promise<void>((r) => (searching = r));
    held.before = async () => {
      searching();
      await gate;
    };
    const stale = run({ ...s.providers, research: held });
    await inSearch;
    // The second run takes the first's saved answer (the writer is not asked again) and writes the pitch.
    const second = await run(s.providers);
    expect(second).toMatchObject({ outcome: 'PITCHED', calls: 1, resumed: true });
    expect(s.ai.requests).toHaveLength(1);

    // The first run goes on: its saves keep the second's result, and at its write it returns that result, not SKIPPED.
    release();
    expect(await stale).toEqual(second);
    const row = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect((row.checkpoint as { done?: unknown }).done).toEqual(second);
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.id } })).toBe(8);
    expect(await db.projectEvent.count({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.PITCHED } })).toBe(1);
    // Every search either run paid for is on the job.
    expect(held.count).toBeGreaterThan(0);
    expect(await db.providerCall.count({ where: { jobId: job.id, kind: 'RESEARCH' } })).toBe(held.count + s.search.count);
  });

  it('two repitches at once never overwrite a story: the second to write is retried and keys its stories after the first’s, paying for nothing again', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(experimentsPitch());
    await runPitch(s, ep);
    await s.episodes.decide(ep.id, { decision: 'APPROVE' }, 'owner');
    const project = await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId } });
    const languageVersion = await db.languageVersion.findFirstOrThrow({ where: { projectId: project.id } });
    const enqueue = (want: number) => s.projects.enqueueJob(ep.frameProjectId, { type: 'EPISODE_PITCH', input: { episodeId: ep.id, mode: 'TOP_UP', want } }, 'test');
    // The queue holds one pitch job per phase run of the frame: a job still running from an earlier phase run (the
    // project moved on meanwhile) is what overlaps a new one.
    const a = await enqueue(2);
    await db.job.update({ where: { id: a.id }, data: { phaseSeq: { decrement: 1 }, status: 'RUNNING' } });
    const b = await enqueue(3);
    const run = (job: Job, providers: ProviderSet) => s.stage.run(createStageContext({ job, project, languageVersion, db, providers, logger: silentLogger, signal: new AbortController().signal }));

    // A is asked for two stories and B for three, one of them A's own.
    const radium = story('The Radium Girls', 'Radium Girls poisoning, 1917', '1910s', 'United States, New Jersey', 'TRAGEDY', 8);
    let bAsked!: () => void;
    const asked = new Promise<void>((r) => (bAsked = r));
    const answer = (req: ObjectGenerationRequest<unknown>) => {
      if (req.messages.some((m) => m.content.includes('Pitch 2 more candidate stories'))) {
        return { candidates: [radium, story('The Kite That Caught Lightning', 'Franklin kite experiment, 1752', '18th century', 'British America', 'WONDER', 8.5)] };
      }
      bAsked();
      return { candidates: [story('The Mars Probe Lost to Inches', 'Mars Climate Orbiter loss, 1999', '1990s', 'Space', 'ABSURD', 7), radium, story('The Smoking Beagles', 'Tobacco beagle experiments, 1970', '1970s', 'United States, Virginia', 'TRAGEDY', 7.5)] };
    };
    s.ai.queue(answer, answer);

    // Both read the episode's eight stories before either writes: A searches once B has asked its writer, and B once A
    // has written.
    s.search.before = () => asked;
    const searchB = new CountingSearch();
    let aWrote!: () => void;
    const written = new Promise<void>((r) => (aWrote = r));
    searchB.before = () => written;
    const runA = run(a, s.providers);
    const runB = run(b, { ...s.providers, research: searchB }).then(
      (r) => ({ ok: true as const, r }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    const resultA = EpisodePitchResult.parse(await runA);
    aWrote();
    expect(resultA).toMatchObject({ outcome: 'TOPPED_UP', duplicates: [] });
    expect(resultA.candidates.map((c) => [c.key, c.title, c.rank])).toEqual([
      ['K9', 'The Radium Girls', 10],
      ['K10', 'The Kite That Caught Lightning', 9],
    ]);
    const ofA = await db.episodeCandidate.findMany({ where: { episodeId: ep.id, candidateKey: { in: ['K9', 'K10'] } }, orderBy: { candidateKey: 'asc' } });

    // B keyed its stories K9–K11 after the same eight: none is written, and its error is one the runner retries.
    const firstB = await runB;
    expect(firstB.ok).toBe(false);
    const err = (firstB as { err: unknown }).err;
    expect(err).toBeInstanceOf(PitchRaceError);
    expect(isRetryable(err)).toBe(true);
    expect((err as Error).message).toContain('its last is now K10, rank 10; this one keyed after K8, rank 8');
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.id } })).toBe(10);
    const paidB = searchB.count;
    expect(paidB).toBe(6);

    // Retried, B keys its stories after A's from its saved answer and searches: its copy of A's story is not kept.
    const retried = EpisodePitchResult.parse(await run(b, { ...s.providers, research: searchB }));
    expect(retried).toMatchObject({ outcome: 'TOPPED_UP', calls: 1, resumed: true, duplicates: ['The Radium Girls'] });
    expect(retried.candidates.map((c) => [c.key, c.title, c.rank])).toEqual([
      ['K11', 'The Mars Probe Lost to Inches', 12],
      ['K12', 'The Smoking Beagles', 11],
    ]);
    expect(s.ai.requests).toHaveLength(3);
    expect(searchB.count).toBe(paidB);

    // A's stories are as A wrote them; every story has its own key and rank.
    expect(await db.episodeCandidate.findMany({ where: { episodeId: ep.id, candidateKey: { in: ['K9', 'K10'] } }, orderBy: { candidateKey: 'asc' } })).toEqual(ofA);
    const all = await db.episodeCandidate.findMany({ where: { episodeId: ep.id } });
    expect(all).toHaveLength(12);
    expect(new Set(all.map((c) => c.rank)).size).toBe(12);
    expect(await db.projectEvent.count({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.PITCHED } })).toBe(3);
  });

  it('an initial pitch for an episode no longer being pitched is skipped, writing nothing', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    await db.episode.update({ where: { id: ep.id }, data: { status: 'CANCELLED' } });
    const { job, result } = await runPitch(s, ep);
    expect(job.status).toBe('SUCCEEDED');
    expect(result).toMatchObject({ outcome: 'SKIPPED', calls: 0, searches: 0, reason: 'the episode is cancelled: only an episode being pitched gets its theme and stories' });
    expect(s.ai.requests).toHaveLength(0);
    expect(await db.episodeCandidate.count()).toBe(0);
    expect(EPISODE_PITCH_TASK).toBe('episode.pitch');
  });

  it('an episode cancelled while its pitch is under way is skipped at the write: nothing written, the paid calls kept and reported', async () => {
    const s = setup();
    await channel();
    const ep = await s.episodes.pitch('say-what', 'owner');
    s.ai.queue(experimentsPitch());
    // The owner cancels the episode while the first story is being searched for.
    let cancelled = false;
    s.search.before = async () => {
      if (cancelled) return;
      cancelled = true;
      await db.episode.update({ where: { id: ep.id }, data: { status: 'CANCELLED' } });
    };
    const { job, result } = await runPitch(s, ep);
    expect(job.status).toBe('SUCCEEDED');
    // Every story was probed (find and coverage) before the write found the episode cancelled.
    expect(s.search.count).toBe(16);
    expect(result).toMatchObject({ outcome: 'SKIPPED', reason: 'the episode is cancelled: only an episode being pitched gets its theme and stories', calls: 1, searches: 16, candidates: [], guardDrops: [], hold: null });
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'CANCELLED', theme: '', themeKey: '', holdReason: null });
    expect(await db.episodeCandidate.count()).toBe(0);
    expect(await db.projectEvent.count({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.PITCHED } })).toBe(0);
    // What was paid for stays on the job.
    expect(await db.providerCall.count({ where: { jobId: job.id, kind: 'AI', status: 'SUCCEEDED' } })).toBe(1);
    expect(await db.providerCall.count({ where: { jobId: job.id, kind: 'RESEARCH', status: 'SUCCEEDED' } })).toBe(16);
  });
});
