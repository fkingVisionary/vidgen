import { INTERRUPTED_NOTE } from '@docengine/animation';
import { SAY_WHAT_CAPTION_LOOK } from '@docengine/channel';
import { EPISODE_ESCALATED, EPISODE_PROGRESS_WORDS as W, EPISODE_RESUMED, serviceAwayError, type EpisodePageView } from '@docengine/core';
import { storyPreviewAssetId, storyPreviewKey } from '@docengine/episode-media';
import { EVENT } from '@docengine/pipeline';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { setFrameCaptionLook } from '../../../modules/episode-media/src/testing.ts';
import { scriptApproved } from '../../../test/fixtures/episode-director.ts';
import { voiceProfile } from '../../../test/fixtures/episode-production.ts';
import { frameRenderingStage, gate2Stage, heldStage, startedStage } from '../../../test/fixtures/episode-progress.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { loadEpisodePage, loadEpisodeSummaries } from './episode-views.ts';

/**
 * V4: the episode's progress read model against a seeded episode at four stages (test/fixtures/episode-progress.ts):
 * just started, stories mid-way with one held, the presenter's parts rendering, and at Gate 2. Nothing is paid.
 */

const db = useTestDatabase();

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

describe('the episode as a progress view (V4)', () => {
  it('just started: the stories commissioned, one researching, the presenter waits for them', async () => {
    const ep = await startedStage(db);

    const page = await loadEpisodePage(db, ep.episodeId);
    const g = page.progress;
    expect(page.status).toBe('COMMISSIONING');
    expect(g.now).toMatchObject({ tone: 'NOW', sentence: `Working: researching “${g.stories[0]!.title}”`, more: W.now.nothingYou });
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
    // KI-278: committed and expected (an estimate) on the page's cost and the card's, where they were null.
    const expected = Math.round((30.95 * 3 + 6) * 100) / 100;
    expect(g.budget.expectedUsd).toBe(expected);
    expect(page.cost).toMatchObject({ committedUsd: 3 * page.storyCapUsd + 6, expectedTotalUsd: expected });
    expect(g.budget.members.map((m) => m.label)).toEqual(["The presenter's parts", 'Story 1', 'Story 2', 'Story 3']);
    expect(g.shows).toEqual({ needsYou: false, rail: true, stories: true, frame: true, order: false, runtime: false, cost: true, cuts: false });
    noCodes(page);

    // The card says the same now, and each story's line.
    const [card] = await loadEpisodeSummaries(db, { open: true });
    expect(card!.progress).toMatchObject({ now: g.now, needsYou: [], storiesLine: '0 of 3 stories researched', activity: { running: true, queued: true } });
    expect(card!.cost).toMatchObject({ committedUsd: 3 * page.storyCapUsd + 6, expectedTotalUsd: expected });
    expect(card!.progress.stories.map((s) => s.doing)).toEqual(['Researching', W.wait.QUEUED, W.wait.QUEUED]);
  });

  it('stories mid-way with one held: scripted, at its check with an escalation and the hold over it, researching', async () => {
    const ep = await heldStage(db);
    const [k1, k2, k3] = ep.stories as [string, string, string];
    const k2Title = ep.heldTitle;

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
    const f = await frameRenderingStage(db);
    const s2 = f.stories[1]!;
    const rendering = { projectId: f.frameProjectId, type: 'EPISODE_FRAME_RENDER' } as const;
    await db.job.updateMany({ where: rendering, data: { startedAt: new Date(Date.now() - 25.5 * 60_000) } });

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
    // KI-976: his lane says when that began. The sentence on top, about no step of the episode's own, does not.
    expect(g.frame).toMatchObject({ state: 'WORKING', done: 3, total: 4, narration: { seconds: 160 } });
    expect(g.frame!.started).toBe('Started 25 min ago.');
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
    expect(g.needsYou.map((n) => [n.kind, n.title, n.detail, n.href])).toEqual([['NAMES', `Check how 2 names are said in “${g.stories[1]!.title}”`, 'Wipperzeit · Diocletian', `/projects/${s2}/voice?tab=pronunciation`]]);
    expect(g.shows).toEqual({ needsYou: true, rail: true, stories: true, frame: true, order: true, runtime: true, cost: true, cuts: false });
    noCodes(page);

    // A name approved is no longer asked.
    await db.voicePronunciation.updateMany({ where: { projectId: s2, term: 'Wipperzeit' }, data: { status: 'APPROVED' } });
    const [card] = await loadEpisodeSummaries(db, { open: true });
    expect(card!.progress.needsYou.map((n) => n.title)).toEqual([`Check how 1 name is said in “${g.stories[1]!.title}”`]);
    expect(card!.progress.storiesLine).toBe('All 3 stories animated');
  });

  it('KI-988: each finished story plays its lighter copy once it is stored, with the full video beside it; until then one is asked for', async () => {
    const f = await frameRenderingStage(db);
    const asked: { projectId: string; renderId: string }[][] = [];
    const read = async () => (await loadEpisodePage(db, f.episodeId, { makePreviews: (r) => asked.push(r) })).progress.stories;
    const before = await read();
    const renders = await db.animationRender.findMany({ where: { projectId: { in: f.stories } }, select: { id: true, projectId: true, assetId: true } });
    // The channel has no caption look: there is no captioned copy to make, and the videos play as they are.
    expect(asked).toEqual([]);
    expect(before.map((s) => s.video!.url).sort()).toEqual(renders.map((r) => `/api/media/${r.assetId}`).sort());
    expect(before.every((s) => s.video!.captions !== null && s.video!.fullUrl === undefined)).toBe(true);

    await setFrameCaptionLook(db, f.frameProjectId, SAY_WHAT_CAPTION_LOOK);
    await read();
    const mine = (id: string) => renders.find((r) => r.projectId === id)!;
    const [first, second, third] = f.stories as [string, string, string];
    expect(new Set(asked.pop()!.map((r) => r.renderId))).toEqual(new Set(renders.map((r) => r.id)));

    // The first story's copy is stored, and the second one's storyboard is replaced: another render of it is coming.
    const id = storyPreviewAssetId(mine(first).id, storyPreviewKey(SAY_WHAT_CAPTION_LOOK));
    await db.mediaAsset.create({
      data: { id, projectId: first, kind: 'RENDER', storageKey: `test/${id}.mp4`, mimeType: 'video/mp4', durationMs: 300_000, provider: 'story-caption-preview', isMock: true },
    });
    await db.storyboard.updateMany({ where: { projectId: second }, data: { status: 'SUPERSEDED' } });
    const after = new Map((await read()).map((s) => [s.projectId, s]));
    expect(after.get(first)!.video).toMatchObject({ url: `/api/media/${id}`, fullUrl: `/api/media/${mine(first).assetId}`, captions: null, seconds: 300, inEpisode: true });
    expect(after.get(third)!.video).toMatchObject({ url: `/api/media/${mine(third).assetId}`, captions: { narrationOffsetMs: 400 } });
    expect(after.get(third)!.video!.fullUrl).toBeUndefined();
    expect(asked.pop()).toEqual([{ projectId: third, renderId: mine(third).id }]);
    // The episode is still made from the render itself.
    const segment = await db.episodeSegment.findFirstOrThrow({ where: { episodeId: f.episodeId, storyProjectId: first } });
    expect(segment.assetId).toBe(mine(first).assetId);

    // An episode that is over asks for nothing.
    asked.length = 0;
    await db.episode.update({ where: { id: f.episodeId }, data: { status: 'CANCELLED' } });
    await read();
    expect(asked).toEqual([]);
  });

  it('a render a restart stopped: it waits to carry on, then says where it resumed (a story at its scene, the presenter at its part; KI-23)', async () => {
    const ep = await heldStage(db);
    const k1 = ep.stories[0]!;
    const script = await db.script.findFirstOrThrow({ where: { projectId: k1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: k1, scriptId: script.id, version: 1, status: 'APPROVED', shotCount: 12 } });
    await db.project.update({ where: { id: k1 }, data: { status: 'STORYBOARD_APPROVED', statusChangedAt: new Date() } });
    // As the render job leaves it when a shutdown stops it (modules/animation/src/stage/job.ts).
    const render = await db.animationRender.create({ data: { projectId: k1, storyboardId: board.id, storyboardVersion: 1, status: 'QUEUED', error: INTERRUPTED_NOTE, maxCostUsd: 1, startedAt: new Date(Date.now() - 120_000) } });
    const resumed = (scene: number, at: Date) =>
      db.projectEvent.create({ data: { projectId: k1, type: EVENT.ANIMATION_RENDER_RESUMED, message: `Rendering: resumed at scene ${scene} of 12 after a restart (test)`, data: { renderId: render.id, scene, scenes: 12, kept: 2, chunks: 5 }, createdAt: at } });
    const page = () => loadEpisodePage(db, ep.episodeId);

    const waiting = await page();
    expect(waiting.progress.stories[0]).toMatchObject({ step: 'Animation', state: 'WAIT', doing: W.wait.RESTART });
    noCodes(waiting);
    // An earlier attempt's resumption is not this one's: the next attempt starts and says nothing of it until it resumes.
    await resumed(3, new Date(Date.now() - 60_000));
    await db.animationRender.update({ where: { id: render.id }, data: { status: 'RUNNING', error: null, startedAt: new Date() } });
    expect((await page()).progress.stories[0]).toMatchObject({ state: 'WORKING', doing: W.working.RENDER });
    await resumed(7, new Date(Date.now() + 1_000));
    const running = await page();
    expect(running.progress.stories[0]).toMatchObject({ state: 'WORKING', doing: 'Animating: resumed at scene 7 of 12 after a restart' });
    noCodes(running);
    const [card] = await loadEpisodeSummaries(db, { open: true });
    expect(card!.progress.stories[0]!.doing).toBe('Animating: resumed at scene 7 of 12 after a restart');

    // The presenter's parts: a frame render a restart stopped waits to carry on, then says the part it resumed at.
    const fr = await frameRenderingStage(db);
    await db.voicePronunciation.updateMany({ where: { term: { in: fr.names } }, data: { status: 'APPROVED' } });
    const frameJob = await db.job.findFirstOrThrow({ where: { projectId: fr.frameProjectId, type: 'EPISODE_FRAME_RENDER' } });
    await db.job.update({ where: { id: frameJob.id }, data: { status: 'QUEUED', checkpoint: { interrupted: new Date().toISOString() } } });
    const frameWaits = await loadEpisodePage(db, fr.episodeId);
    expect(frameWaits.progress.frame).toMatchObject({ state: 'WAIT', doing: W.wait.RESTART });
    noCodes(frameWaits);
    await db.job.update({ where: { id: frameJob.id }, data: { status: 'RUNNING', checkpoint: {}, startedAt: new Date() } });
    expect((await loadEpisodePage(db, fr.episodeId)).progress.frame!.doing).toBe("Making the presenter's parts (2 of 5 done)");
    await db.projectEvent.create({ data: { projectId: fr.frameProjectId, jobId: frameJob.id, type: EVENT.EPISODE_FRAME_RESUMED, message: 'Resumed at part 3 of 5 after a restart (test)', data: { episodeId: fr.episodeId, orderVersion: 1, part: 3, parts: 5, kept: 2 }, createdAt: new Date(Date.now() + 1_000) } });
    const frameResumed = await loadEpisodePage(db, fr.episodeId);
    expect(frameResumed.progress.frame).toMatchObject({ state: 'WORKING', doing: "Making the presenter's parts: resumed at part 3 of 5 after a restart" });
    noCodes(frameResumed);
  });

  it("a story's failed render: on Needs-you until it is rendered again, from its hold or the Animation page, not until its status moves (KI-510, KI-511)", async () => {
    const ep = await heldStage(db);
    const k1 = ep.stories[0]!;
    const script = await db.script.findFirstOrThrow({ where: { projectId: k1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: k1, scriptId: script.id, version: 1, status: 'APPROVED', shotCount: 12 } });
    await db.project.update({ where: { id: k1 }, data: { status: 'STORYBOARD_APPROVED', statusChangedAt: new Date(Date.now() - 600_000) } });
    const failed = await db.animationRender.create({ data: { projectId: k1, storyboardId: board.id, storyboardVersion: 1, status: 'FAILED', error: 'out of credit', maxCostUsd: 1, createdAt: new Date(Date.now() - 300_000) } });
    // As the Autopilot escalates it (modules/judge/src/autopilot.ts renderFailedMessage), and the Director's hold over it.
    const escalation = await db.projectEvent.create({
      data: {
        projectId: k1,
        type: EVENT.AUTOPILOT_ACTION,
        message: "The animated render of storyboard v1 failed at its first try: out of credit. Render it again from its episode's hold, or from the Animation page. Rendering it again costs about $0.56.",
        data: { action: 'ESCALATED', gate: null, judgementId: null, status: 'STORYBOARD_APPROVED', level: 'L1', code: 'render-failed', key: `render-failed:${failed.id}` },
        createdAt: new Date(Date.now() - 240_000),
      },
    });
    const hold = await db.projectEvent.create({
      data: {
        projectId: ep.frameProjectId,
        type: EPISODE_ESCALATED,
        message: 'The Director needs you (job-failed): story K1 stopped',
        data: { episodeId: ep.episodeId, kind: 'job-failed', code: 'member-escalated', key: `member-escalated:${k1}:${escalation.id}`, status: 'COMMISSIONING', message: 'story K1 stopped', choices: [{ action: 'CONTINUE', label: 'Render K1 again (about $0.56)' }] },
        createdAt: new Date(Date.now() - 200_000),
      },
    });
    const resumed = (by: string) =>
      db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: EPISODE_RESUMED, message: `Resumed (test, ${by})`, data: { episodeId: ep.episodeId, action: 'CONTINUE', candidateKey: null, note: null, kind: 'job-failed', code: 'member-escalated', escalationId: hold.id, by } } });
    const k1Card = async () => (await loadEpisodePage(db, ep.episodeId)).progress.needsYou.filter((n) => n.kind === 'STORY' && n.href === `/projects/${k1}`);
    const k1Lane = async () => (await loadEpisodePage(db, ep.episodeId)).progress.stories.find((s) => s.projectId === k1)!;

    const before = await k1Card();
    expect(before).toHaveLength(1);
    // KI-512: one try, said as one.
    expect(before[0]!.detail).not.toMatch(/again/i);
    expect((await k1Lane()).state).toBe('YOU');
    noCodes(await loadEpisodePage(db, ep.episodeId));

    // The Director clearing its own hold is not the owner's answer: it stays.
    await resumed('director');
    expect(await k1Card()).toHaveLength(1);

    // The owner answers the hold with "Render it again": not theirs any more, before its Autopilot has looked.
    const owner = await resumed('owner');
    expect(await k1Card()).toEqual([]);
    expect((await k1Lane()).state).not.toBe('YOU');
    await db.projectEvent.delete({ where: { id: owner.id } });
    expect(await k1Card()).toHaveLength(1);

    // Rendered again from the Animation page: a newer render queued, then running, takes it off; failing again brings it back.
    const again = await db.animationRender.create({ data: { projectId: k1, storyboardId: board.id, storyboardVersion: 1, status: 'QUEUED', maxCostUsd: 1 } });
    expect(await k1Card()).toEqual([]);
    expect((await k1Lane()).state).not.toBe('YOU');
    await db.animationRender.update({ where: { id: again.id }, data: { status: 'RUNNING', startedAt: new Date() } });
    expect(await k1Card()).toEqual([]);
    await db.animationRender.update({ where: { id: again.id }, data: { status: 'FAILED', error: 'out of credit' } });
    expect(await k1Card()).toHaveLength(1);
  });

  it('its channel paused: the page and the card lead with it; resumed at L0: they say the stories wait (KI-365, KI-366)', async () => {
    const ep = await startedStage(db);
    const { channelId } = await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId }, select: { channelId: true } });
    const channel = await db.channel.update({ where: { id: channelId }, data: { status: 'PAUSED', autonomyLevel: 'L0' } });
    const paused = `${channel.name} is paused: this episode goes on when you resume it.`;

    const page = await loadEpisodePage(db, ep.episodeId);
    expect(page.progress.now).toEqual({ tone: 'WAITING', sentence: paused, more: `Work already running finishes: researching “${page.progress.stories[0]!.title}”.` });
    expect(page.progress.channelNote).toEqual({ kind: 'PAUSED', sentence: paused, href: `/channels/${channel.slug}`, link: 'Resume it on its page' });
    const [card] = await loadEpisodeSummaries(db, { open: true });
    expect(card!.progress.now.sentence).toBe(paused);
    expect(card!.progress.channelNote?.kind).toBe('PAUSED');

    // Resumed at L0 (by design): nothing is paused, and the page and card say the stories wait for the owner.
    await db.channel.update({ where: { id: channelId }, data: { status: 'ACTIVE', autonomyLevel: 'L0' } });
    const resumed = await loadEpisodePage(db, ep.episodeId);
    expect(resumed.progress.now.sentence).toBe(`Working: researching “${resumed.progress.stories[0]!.title}”`);
    expect(resumed.progress.channelNote).toMatchObject({ kind: 'L0', href: `/channels/${channel.slug}`, link: 'Set the level on its page' });
    expect(resumed.progress.channelNote!.sentence).toMatch(/is set to Manual, so the stories of this episode wait for you at every step\. Set it to Two gates on the channel page/);
    expect((await loadEpisodeSummaries(db, { open: true }))[0]!.progress.channelNote?.kind).toBe('L0');
    // At L1: nothing to say; with the Autopilot switched off: that.
    await db.channel.update({ where: { id: channelId }, data: { autonomyLevel: 'L1' } });
    expect((await loadEpisodePage(db, ep.episodeId)).progress.channelNote).toBeNull();
    expect((await loadEpisodePage(db, ep.episodeId, { autopilotEnabled: false })).progress.channelNote?.kind).toBe('AUTOPILOT_OFF');

    // Every story done, the presenter's parts being made: the level holds nothing of theirs, so nothing is said of it.
    const fr = await frameRenderingStage(db);
    const { channelId: frChannel } = await db.episode.findUniqueOrThrow({ where: { id: fr.episodeId }, select: { channelId: true } });
    await db.channel.update({ where: { id: frChannel }, data: { autonomyLevel: 'L0' } });
    expect((await loadEpisodePage(db, fr.episodeId)).progress.channelNote).toBeNull();
  });

  it('at Gate 2: the finished video waits for the owner, its length on the runtime scale; approved and uploaded, it says it is out (KI-519)', async () => {
    const providers = createProviders(ALL_MOCK);
    const g2 = await gate2Stage(db, providers.storage);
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

    // KI-519: approved and uploaded, before the Director's next look marks it published: it says it is out.
    await db.episode.update({ where: { id: g2.episodeId }, data: { status: 'APPROVED' } });
    const ep = await db.episode.findUniqueOrThrow({ where: { id: g2.episodeId }, select: { channelId: true } });
    const pub = await db.publication.create({ data: { projectId: g2.frameProjectId, channelId: ep.channelId, renderId: g2.gate2.cut.id, episodeCutId: g2.gate2.cut.id, packageId: g2.gate2.packageId, title: 'The pilot (test)', privacy: 'private', approvedBy: 'owner', status: 'UPLOADING' } });
    const uploading = await loadEpisodePage(db, g2.episodeId);
    // KI-335, KI-976: it says that it is uploading, as its Publishing section does, not that no step is running.
    expect(uploading.progress.now).toMatchObject({ tone: 'NOW', sentence: 'Uploading to YouTube…' });
    // KI-976: refused, it says so, in the same words (it said "Waiting: the next step is not running yet").
    await db.publication.update({ where: { id: pub.id }, data: { status: 'FAILED', error: 'quotaExceeded (test)' } });
    const failed = await loadEpisodePage(db, g2.episodeId);
    expect(failed.journey.now).toMatchObject({ tone: 'FAILED', text: 'The upload did not go through' });
    expect(failed.progress.now).toMatchObject({ tone: 'FAILED', sentence: 'The upload did not go through', more: failed.journey.now.more });
    expect(failed.journey.now.more).toBeTruthy();
    noCodes(failed);
    await db.publication.update({ where: { id: pub.id }, data: { status: 'PUBLISHED', uploadedAt: new Date(), url: 'https://example.invalid/watch' } });
    const out = await loadEpisodePage(db, g2.episodeId);
    expect(out.progress.now).toEqual({ tone: 'DONE', sentence: 'Out on YouTube, private', more: null });
    expect(out.progress.now.sentence).not.toMatch(/next step/i);
    noCodes(out);
    const [card] = await loadEpisodeSummaries(db, {});
    expect(card!.progress.now.sentence).toBe('Out on YouTube, private');
  });

  it('KI-993: one service down for every story it waits for is the top line, on the page and the card; down for some, it is not', async () => {
    const ep = await startedStage(db);
    const error = serviceAwayError('The web search is having trouble (HTTP 503)', 'ProviderError: [x] HTTP 503');
    const now = Date.now();
    for (const [i, id] of ep.stories.entries())
      await db.job.updateMany({ where: { projectId: id, type: 'RESEARCH' }, data: { status: 'QUEUED', startedAt: null, attempts: 1, runAfter: new Date(now + (5 + 3 * i) * 60_000), error } });
    const said = 'The web search is having trouble. It is tried again by itself in about 5 minutes: nothing for you to do.';
    const page = await loadEpisodePage(db, ep.episodeId);
    expect(page.progress.now).toEqual({ tone: 'WAITING', sentence: said, more: null });
    // The words are the story's own line's.
    expect(page.progress.stories[0]!.doing).toBe(said);
    noCodes(page);
    const [card] = await loadEpisodeSummaries(db, { open: true });
    expect(card!.progress.now.sentence).toBe(said);
    // Story 2 goes on: the episode is not held up by the service alone.
    await db.job.updateMany({ where: { projectId: ep.stories[1]!, type: 'RESEARCH' }, data: { status: 'RUNNING', startedAt: new Date() } });
    const some = await loadEpisodePage(db, ep.episodeId);
    expect(some.progress.now.sentence).toBe(`Working: researching “${some.progress.stories[1]!.title}”`);
  });

  it('KI-976: at its narration’s check at Manual, a story whose whole script is not recorded is to be recorded, not approved', async () => {
    const ep = await startedStage(db);
    const k2 = ep.stories[1]!;
    await db.job.deleteMany({ where: { projectId: { in: ep.stories } } });
    await scriptApproved(db, k2);
    const came = new Date(Date.now() - 3 * 3_600_000);
    await db.project.update({ where: { id: k2 }, data: { status: 'VOICE_REVIEW', statusChangedAt: came } });
    await db.episode.update({ where: { id: ep.episodeId }, data: { status: 'NARRATING' } });
    const old = await db.script.findFirstOrThrow({ where: { projectId: k2, status: 'APPROVED' } });
    const profileId = await voiceProfile(db);
    const { id: languageVersionId } = await db.languageVersion.upsert({ where: { projectId_language: { projectId: k2, language: 'en' } }, create: { projectId: k2, language: 'en' }, update: {} });
    const run = (scriptId: string, kind: 'AUDITION' | 'FULL', number: number) => db.voiceRun.create({ data: { projectId: k2, languageVersionId, scriptId, profileId, number, kind, scope: { kind }, strategy: 'RESTRAINED', settings: {} } });
    const step = async () => (await loadEpisodePage(db, ep.episodeId)).progress.needsYou.find((n) => n.projectId === k2)!;
    const start = { kind: 'STEP', title: expect.stringMatching(/: start the recording$/), detail: W.you.record.why, href: `/projects/${k2}/voice?tab=generate&scope=full`, card: 'NEXT_STEP', since: came.toISOString() };

    // A short try of the voice alone: there is nothing to approve yet.
    await run(old.id, 'AUDITION', 1);
    expect(await step()).toMatchObject(start);
    // The whole script recorded: its approval waits.
    await run(old.id, 'FULL', 2);
    expect(await step()).toMatchObject({ title: expect.stringMatching(/: approve its narration$/), href: `/projects/${k2}/voice#narration-gate`, card: 'STAGE_GATE' });
    // A newer script approved since: the recording is of an older one.
    await db.script.create({ data: { projectId: k2, storyId: old.storyId, version: 2, status: 'APPROVED', title: 'A story (test)', estimatedDurationSec: 330, qualityPassed: true } });
    expect(await step()).toMatchObject(start);
    noCodes(await loadEpisodePage(db, ep.episodeId));
  });

  it.each([
    ['ASSEMBLING', 'EPISODE_ASSEMBLE', W.now.own.ASSEMBLING],
    ['QA', 'EPISODE_QA', W.now.own.QA],
  ] as const)('KI-976: the episode’s own step at %s says when it began, on its page and its card', async (...at) => {
    const [status, type, doing] = at;
    const f = await frameRenderingStage(db);
    const projectId = f.frameProjectId;
    await db.voicePronunciation.updateMany({ where: { term: { in: f.names } }, data: { status: 'APPROVED' } });
    await db.job.updateMany({ where: { projectId }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    await db.episodeSegment.updateMany({ where: { episodeId: f.episodeId }, data: { status: 'RENDERED' } });
    await db.episode.update({ where: { id: f.episodeId }, data: { status } });
    const startedAt = new Date(Date.now() - 12.5 * 60_000);
    const own = await db.job.create({ data: { projectId, type, status: 'RUNNING', phaseSeq: 1, attempts: 1, startedAt } });
    const now = async () => (await loadEpisodePage(db, f.episodeId)).progress.now;
    expect(await now()).toMatchObject({ tone: 'NOW', sentence: `Working: ${doing}`, started: 'Started 12 min ago.' });
    expect((await loadEpisodeSummaries(db, { open: true }))[0]!.progress.now.started).toBe('Started 12 min ago.');
    // Tried again, it says so; only waiting to start, it has no start to say.
    await db.job.update({ where: { id: own.id }, data: { attempts: 2 } });
    expect((await now()).started).toBe('Started again 12 min ago.');
    await db.job.update({ where: { id: own.id }, data: { status: 'QUEUED' } });
    expect(await now()).not.toHaveProperty('started');
  });

  it('KI-976: a render says when it began and what a first one takes; failed, it waits since it ended', async () => {
    const ep = await heldStage(db);
    const k1 = ep.stories[0]!;
    await db.episode.update({ where: { id: ep.episodeId }, data: { status: 'PRODUCING', holdReason: null, heldAt: null } });
    const script = await db.script.findFirstOrThrow({ where: { projectId: k1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: k1, scriptId: script.id, version: 1, status: 'APPROVED', shotCount: 12 } });
    await db.project.update({ where: { id: k1 }, data: { status: 'STORYBOARD_APPROVED', statusChangedAt: new Date(Date.now() - 9 * 3_600_000) } });
    const at = new Date(Date.now() - 80.5 * 60_000);
    const job = await db.job.create({ data: { projectId: k1, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq: 9, attempts: 1, startedAt: at } });
    const render = await db.animationRender.create({ data: { projectId: k1, storyboardId: board.id, storyboardVersion: 1, status: 'RUNNING', maxCostUsd: 1, startedAt: at } });
    const lane = async () => (await loadEpisodePage(db, ep.episodeId)).progress.stories.find((s) => s.projectId === k1)!;
    expect(await lane()).toMatchObject({ state: 'WORKING', doing: W.working.RENDER, started: "Started 1 h 20 min ago. A story's first render takes several hours." });
    // K3's research runs too: its own start, and nothing of a render.
    expect((await loadEpisodePage(db, ep.episodeId)).progress.stories.find((s) => s.projectId === ep.stories[2]!)).toMatchObject({ state: 'WORKING', started: 'Started just now.' });

    // What it said in the try that runs changes nothing. A shutdown hands the try back, so a render that carried on
    // after one is on its first try again: what it said before its present start tells that it had been worked on.
    const said = { projectId: k1, jobId: job.id, type: EVENT.JOB_PROGRESS, message: 'Rendering: 40% (test)' };
    await db.projectEvent.create({ data: { ...said, createdAt: new Date(at.getTime() + 60_000) } });
    expect((await lane()).started).toMatch(/^Started 1 h 20 min ago\./);
    await db.job.update({ where: { id: job.id }, data: { startedAt: new Date(Date.now() - 10.5 * 60_000) } });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ attempts: 1 });
    expect((await lane()).started).toBe("Started again 10 min ago. A story's first render takes several hours.");

    // A step that says nothing while it calls a service: a call made before its present start tells the same. So does a
    // second try, whatever is recorded of the first.
    const k3 = ep.stories[2]!;
    const research = await db.job.findFirstOrThrow({ where: { projectId: k3, type: 'RESEARCH' } });
    const third = async () => {
      const { stories } = (await loadEpisodePage(db, ep.episodeId)).progress;
      return stories.find((s) => s.projectId === k3)!.started;
    };
    const call = { projectId: k3, jobId: research.id, provider: 'mock', kind: 'AI', operation: 'test', isMock: true } as const;
    await db.providerCall.create({ data: { ...call, startedAt: new Date() } });
    expect(await third()).toBe('Started just now.');
    const old = await db.providerCall.create({ data: { ...call, startedAt: new Date(Date.now() - 3_600_000) } });
    expect(await third()).toBe('Started again just now.');
    await db.providerCall.delete({ where: { id: old.id } });
    await db.job.update({ where: { id: research.id }, data: { attempts: 2 } });
    expect(await third()).toBe('Started again just now.');

    // It fails: it is the owner's at Manual, since it ended (the status it stands at is hours old).
    const ended = new Date(Date.now() - 5 * 60_000);
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', completedAt: ended } });
    await db.animationRender.update({ where: { id: render.id }, data: { status: 'FAILED', error: 'out of credit', finishedAt: ended } });
    expect(await lane()).not.toHaveProperty('started');
    expect((await loadEpisodePage(db, ep.episodeId)).progress.needsYou.find((n) => n.projectId === k1)).toMatchObject({ kind: 'STEP', card: 'RENDER_FAILED', since: ended.toISOString() });
  });
});
