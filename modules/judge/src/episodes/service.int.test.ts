import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { DECISION_KEYS, EpisodeSettings, historyEconomicsGuide, type ChannelProfileInput, type EpisodeDecisionInput } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { ProjectService, type Logger } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { DEFAULT_VIDEO_CAP_USD } from '../budget.ts';
import { EPISODE_EVENTS, EpisodeService, PITCH_HOLD_PREFIX, SET_EPISODE_BUDGET, frameSlug, uuidv7, type ThemeDecision } from './service.ts';
import { pitchScores } from './testing.ts';

/**
 * EpisodeService (§3.1): an episode made to be pitched (its frame project, the episode, the frame's episode, in one
 * transaction, pinned and snapshotted), the scheduler's ensurePitched, and Gate 1's decision with the strikes' ledger
 * rows written in its transaction.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The service as the API builds it; the ceiling is STUDIO_MAX_VIDEO_COST_USD's default unless a test names one. */
function service(o: { videoCeilingUsd?: number; decided?: string[]; projects?: Pick<ProjectService, 'createProject'> } = {}) {
  return new EpisodeService({
    db,
    projects: o.projects ?? new ProjectService({ db }),
    videoCeilingUsd: o.videoCeilingUsd ?? DEFAULT_VIDEO_CAP_USD,
    researchFor: (minutes) => ({ preset: 'story (test)', minutes }),
    onDecided: (id) => o.decided?.push(id),
  });
}

async function sayWhat(o: { slug?: string; name?: string; profile?: ChannelProfileInput } = {}) {
  return createChannel(db, { slug: o.slug ?? 'say-what', name: o.name ?? 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(o.profile ?? SAY_WHAT_PROFILE) }, 'test');
}

/** The pitch job's write, as far as Gate 1 needs it: the theme, the stories, PITCHED. */
async function pitched(episodeId: string, o: { hold?: string; dropped?: string[] } = {}) {
  await db.episode.update({ where: { id: episodeId }, data: { status: 'PITCHED', theme: 'Experiments that went horribly wrong', themeKey: 'experiments-went-horribly-wrong', logline: 'Science, unsupervised (test).', whyItWorks: 'Every story turns (test).', ...(o.hold ? { holdReason: o.hold, heldAt: new Date() } : {}) } });
  await db.episodeCandidate.createMany({
    data: Array.from({ length: 8 }, (_, i) => {
      const key = `K${i + 1}`;
      return {
        episodeId,
        candidateKey: key,
        storyKey: `story-${i + 1}`,
        status: o.dropped?.includes(key) ? ('DROPPED' as const) : ('PITCHED' as const),
        title: `Story ${i + 1} (test)`,
        subjectKey: `Story ${i + 1}`,
        hook: 'h',
        premise: 'p',
        angle: 'a',
        evidenceNotes: 'e',
        subject: 'science',
        era: `${1900 + i * 10}s`,
        region: 'Somewhere',
        tone: 'MYSTERY',
        pitchScores: json(pitchScores(8)),
        pitchScore: 8,
        rank: i + 1,
      };
    }),
  });
}

describe('EpisodeService.pitch', () => {
  it("makes the frame, the episode and the frame's episode in one transaction, pinned to the newest guide and snapshotted", async () => {
    const channel = await sayWhat();
    const s = service({ videoCeilingUsd: 20 });
    const ep = await s.pitch('say-what', 'owner');
    expect(ep).toMatchObject({ channelId: channel.channelId, channelGuideId: channel.guideId, guideVersion: 1, status: 'PITCHING', storiesTarget: 5, pilot: false, runtimeMinutes: { min: 25, max: 36 }, storyCapUsd: 16, episodeCapUsd: 110, createdBy: 'owner' });
    // A time-ordered id, made before its row so the frame's slug can derive from it.
    expect(ep.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const frame = await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId }, include: { languageVersions: true } });
    expect(frame).toMatchObject({ kind: 'EPISODE_FRAME', episodeId: ep.id, channelId: channel.channelId, channelGuideId: channel.guideId, format: 'ANTHOLOGY', slug: frameSlug(ep.id), title: 'Episode (pitching)', status: 'IDEA', archivedAt: null });
    expect(frame.languageVersions.map((l) => l.language)).toEqual(['en']);

    const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    expect(row).toMatchObject({ frameProjectId: frame.id, channelGuideId: channel.guideId, format: 'ANTHOLOGY', status: 'PITCHING', theme: '', storiesTarget: 5, createdBy: 'owner' });
    expect(Number(row.storyCapUsd)).toBe(16);
    expect(Number(row.episodeCapUsd)).toBe(110);
    const settings = EpisodeSettings.parse(row.settings);
    expect(settings.format.key).toBe('ANTHOLOGY');
    expect(settings.commissioning.criteria.map((c) => c.key)).toEqual(['curiosity', 'narrative-depth', 'evidence', 'visual-potential', 'originality', 'runtime']);
    expect(settings).toMatchObject({ pilot: false, runtimeMinutes: { min: 25, max: 36 }, research: { preset: 'story (test)', minutes: { min: 4, max: 7 } }, estimates: null });

    const created = await db.projectEvent.findFirstOrThrow({ where: { projectId: frame.id, type: EPISODE_EVENTS.CREATED } });
    expect(created.message).toBe("Episode made to be pitched for Say What?: 5 stories, 25–36 minutes, caps $16 a story (the channel's video cap) and $110 the episode (guide v1)");
    expect(created.data).toMatchObject({ storyCapUsd: 16, storyCapSource: 'channel', channelVideoCapUsd: 16, videoCeilingUsd: 20, episodeCapUsd: 110, guideVersion: 1 });
    // Nothing enqueued: the pitch job is the Director's to ensure.
    expect(await db.job.count()).toBe(0);
  });

  it("holds a story to the channel's cap within the platform's ceiling, and says which applied", async () => {
    await sayWhat();
    // The default ceiling ($15) is below Say What?'s $16: the ceiling applies, as it does to every project of the channel.
    const ep = await service().pitch('say-what', 'owner');
    expect(ep.storyCapUsd).toBe(15);
    const created = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.CREATED } });
    expect(created.message).toBe("Episode made to be pitched for Say What?: 5 stories, 25–36 minutes, caps $15 a story (STUDIO_MAX_VIDEO_COST_USD; the channel's own is $16) and $110 the episode (guide v1)");
    expect(created.data).toMatchObject({ storyCapUsd: 15, storyCapSource: 'platform', channelVideoCapUsd: 16, videoCeilingUsd: 15 });

    // A guide that sets no video cap of its own: the ceiling, and the event says the channel sets none.
    await db.episode.updateMany({ data: { status: 'CANCELLED' } });
    await sayWhat({ slug: 'no-cap', name: 'No Cap', profile: { ...copy(SAY_WHAT_PROFILE), production: { ...copy(SAY_WHAT_PROFILE).production, videoCapUsd: null } } });
    const uncapped = await service({ videoCeilingUsd: 20 }).pitch('no-cap', 'owner');
    expect(uncapped.storyCapUsd).toBe(20);
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: uncapped.frameProjectId, type: EPISODE_EVENTS.CREATED } });
    expect(event.message).toContain('caps $20 a story (STUDIO_MAX_VIDEO_COST_USD; the channel sets none)');
    expect(event.data).toMatchObject({ storyCapUsd: 20, storyCapSource: 'platform', channelVideoCapUsd: null, videoCeilingUsd: 20 });
  });

  it('pitches a pilot of fewer stories: its window and cap scaled, a lower cap asked for kept; a count outside 3 to the format maximum refused', async () => {
    await sayWhat();
    const s = service({ videoCeilingUsd: 20 });
    const pilot = await s.pitch('say-what', 'owner', { stories: 3 });
    expect(pilot).toMatchObject({ storiesTarget: 3, pilot: true, runtimeMinutes: { min: 15, max: 21.5 }, storyCapUsd: 16, episodeCapUsd: 66 });
    await db.episode.update({ where: { id: pilot.id }, data: { status: 'CANCELLED' } });
    expect(await s.pitch('say-what', 'owner', { stories: 3, capUsd: 50 })).toMatchObject({ storiesTarget: 3, episodeCapUsd: 50 });
    await db.episode.updateMany({ data: { status: 'CANCELLED' } });
    // Six stories (the format's maximum): no pilot, the cap scaled up.
    expect(await s.pitch('say-what', 'owner', { stories: 6 })).toMatchObject({ storiesTarget: 6, pilot: false, runtimeMinutes: { min: 30, max: 43 }, episodeCapUsd: 132 });
    await db.episode.updateMany({ data: { status: 'CANCELLED' } });
    await expect(s.pitch('say-what', 'owner', { stories: 7 })).rejects.toMatchObject({ httpStatus: 409, message: expect.stringContaining('at most 6 stories') });
    await expect(s.pitch('say-what', 'owner', { stories: 2 })).rejects.toThrow();
    expect(await db.episode.count({ where: { status: { not: 'CANCELLED' } } })).toBe(0);
  });

  it("takes any story count the owner chooses at the start, 3 to the format's maximum, each with its runtime and cap scaled by the count; 2 and 7 are refused in plain words", async () => {
    await sayWhat();
    const s = service({ videoCeilingUsd: 20 });
    // Say What?'s format tells 5 to 6 stories, 25–36 minutes and $110 for five: a count is scaled from five.
    const expected: Record<number, { min: number; max: number; cap: number }> = { 3: { min: 15, max: 21.5, cap: 66 }, 4: { min: 20, max: 29, cap: 88 }, 5: { min: 25, max: 36, cap: 110 }, 6: { min: 30, max: 43, cap: 132 } };
    for (const [n, e] of Object.entries(expected).map(([k, v]) => [Number(k), v] as const)) {
      const ep = await s.pitch('say-what', 'owner', { stories: n });
      expect(ep, `${n} stories`).toMatchObject({ storiesTarget: n, runtimeMinutes: { min: e.min, max: e.max }, storyCapUsd: 16, episodeCapUsd: e.cap });
      const settings = EpisodeSettings.parse((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).settings);
      expect(settings.runtimeMinutes, `${n} stories`).toEqual({ min: e.min, max: e.max });
      // What the owner reads: the count, and that the runtime and the cap are scaled to it; never "a pilot".
      const created = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.CREATED } });
      expect(created.message, `${n} stories`).toBe(
        `Episode made to be pitched for Say What?: ${n} stories${n === 5 ? '' : ` (the runtime and the episode cap scaled from the format's 5 to ${n})`}, ${e.min}–${e.max} minutes, caps $16 a story (the channel's video cap) and $${e.cap} the episode (guide v1)`,
      );
      expect(created.message).not.toMatch(/pilot/i);
      await db.episode.update({ where: { id: ep.id }, data: { status: 'CANCELLED' } });
    }
    // Fewer than three, or more than the format's maximum: refused, in plain words, before anything is made.
    const two = await s.pitch('say-what', 'owner', { stories: 2 }).catch((err: unknown) => err);
    expect(two).toBeInstanceOf(ZodError);
    expect((two as ZodError).issues.map((i) => i.message)).toEqual(['an episode tells at least 3 stories']);
    await expect(s.pitch('say-what', 'owner', { stories: 7 })).rejects.toMatchObject({ httpStatus: 409, message: 'An episode on Say What? tells 3 to 6 stories: 7 is not pitched (its anthology format tells at most 6 stories)' });
    expect(await db.episode.count({ where: { status: { not: 'CANCELLED' } } })).toBe(0);
  });

  it("snapshots the owner's brief into the episode's settings and records it on EPISODE_CREATED; without one, neither has the key", async () => {
    await sayWhat();
    const s = service({ videoCeilingUsd: 20 });
    const brief = "For the pilot: the Hanoi rat bounty of 1902, Diocletian's price edict of 301 AD,\nand the Kipper- und Wipperzeit of the 1620s.";
    // Trimmed, and kept as the owner wrote it.
    const ep = await s.pitch('say-what', 'owner', { stories: 3, brief: `  ${brief}\n\n` });
    expect(ep).toMatchObject({ storiesTarget: 3, pilot: true, brief });
    const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    expect((row.settings as { brief?: unknown }).brief).toBe(brief);
    expect(EpisodeSettings.parse(row.settings)).toMatchObject({ pilot: true, brief });
    const created = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.CREATED } });
    expect(created.message).toBe(
      `Episode made to be pitched for Say What?: 3 stories (the runtime and the episode cap scaled from the format's 5 to 3), 15–21.5 minutes, caps $16 a story (the channel's video cap) and $66 the episode (guide v1). With the owner's brief (${brief.length} characters): it names the stories to consider first, and changes no rule`,
    );
    expect(created.data).toMatchObject({ episodeId: ep.id, actor: 'owner', storiesTarget: 3, pilot: true, brief });
    // Nothing else of the episode moved: the caps and the window are the pilot's own.
    expect(ep).toMatchObject({ runtimeMinutes: { min: 15, max: 21.5 }, storyCapUsd: 16, episodeCapUsd: 66 });

    // A brief too short, too long or not text is refused before anything is made.
    await db.episode.update({ where: { id: ep.id }, data: { status: 'CANCELLED' } });
    const before = { episodes: await db.episode.count(), projects: await db.project.count() };
    for (const bad of ['Too short', '   ', 'x'.repeat(2001), 42 as unknown as string]) await expect(s.pitch('say-what', 'owner', { brief: bad })).rejects.toThrow();
    // A brief the store cannot hold (a NUL, half of a surrogate pair) or nobody can see is refused by the contract, as a
    // validation error the routes answer with 400: never an error from the database.
    for (const bad of [`Pitch the rat${String.fromCharCode(0)} bounty of 1902 first`, `Pitch the rat ${String.fromCharCode(0xd800)} bounty of 1902 first`, String.fromCharCode(0x200b).repeat(10)]) {
      await expect(s.pitch('say-what', 'owner', { brief: bad }), JSON.stringify(bad)).rejects.toBeInstanceOf(ZodError);
    }
    expect({ episodes: await db.episode.count(), projects: await db.project.count() }).toEqual(before);
    // Lines ended any other way are stored as lines, and a tab as a space.
    const lined = await s.pitch('say-what', 'owner', { brief: `Pitch the rat bounty of 1902.${String.fromCharCode(0x2028)}Then the\tprice edict.\rAnd the coin clippers.` });
    expect(lined.brief).toBe('Pitch the rat bounty of 1902.\nThen the price edict.\nAnd the coin clippers.');
    expect(((await db.episode.findUniqueOrThrow({ where: { id: lined.id } })).settings as { brief?: unknown }).brief).toBe(lined.brief);
    await db.episode.update({ where: { id: lined.id }, data: { status: 'CANCELLED' } });

    // No brief: the settings and the event are as they were before a pitch could carry one. The scheduler's pitch has none.
    const plain = await s.ensurePitched((await db.channel.findUniqueOrThrow({ where: { slug: 'say-what' } })).id);
    if (plain.outcome !== 'PITCHED') throw new Error(`expected a pitch, got ${plain.outcome}`);
    expect(plain.episode.brief).toBeNull();
    const plainRow = await db.episode.findUniqueOrThrow({ where: { id: plain.episode.id } });
    expect(Object.keys(plainRow.settings as object).sort()).toEqual(['commissioning', 'estimates', 'format', 'pilot', 'research', 'runtimeMinutes']);
    const plainEvent = await db.projectEvent.findFirstOrThrow({ where: { projectId: plain.episode.frameProjectId, type: EPISODE_EVENTS.CREATED } });
    expect(plainEvent.message).toBe("Episode made to be pitched for Say What?: 5 stories, 25–36 minutes, caps $16 a story (the channel's video cap) and $110 the episode (guide v1)");
    expect(Object.keys(plainEvent.data as object).sort()).toEqual(['actor', 'channelVideoCapUsd', 'episodeCapUsd', 'episodeId', 'guideVersion', 'pilot', 'runtimeMinutes', 'storiesTarget', 'storyCapSource', 'storyCapUsd', 'videoCeilingUsd']);
  });

  it('refuses a channel that pitches no episode, with why, and makes nothing', async () => {
    const s = service();
    // A single-film channel.
    await createChannel(db, { slug: 'history-economics', name: 'History & Economics', guide: historyEconomicsGuide(new Date().toISOString()) }, 'test');
    await expect(s.pitch('history-economics', 'owner')).rejects.toMatchObject({ httpStatus: 409, message: expect.stringContaining('makes no anthology episodes') });
    // A channel without a guide.
    const bare = await db.channel.create({ data: { slug: 'bare', name: 'Bare' } });
    await expect(s.pitch(bare.id, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: expect.stringContaining('has no style guide') });
    // An anthology channel whose guide has no episode budget: "set the episode budget".
    const noBudget = copy(SAY_WHAT_PROFILE);
    noBudget.production = { ...noBudget.production, episodeCapUsd: null };
    const nb = await sayWhat({ slug: 'no-budget', name: 'No Budget', profile: noBudget });
    await expect(s.pitch('no-budget', 'owner')).rejects.toMatchObject({ httpStatus: 409, message: expect.stringMatching(new RegExp(`^${SET_EPISODE_BUDGET}: No Budget's guide v1 has no episode cap`)) });
    expect(await s.ensurePitched(nb.channelId)).toEqual({ outcome: 'REFUSED', code: 'NO_EPISODE_BUDGET', message: expect.stringContaining(SET_EPISODE_BUDGET) });
    // An archived channel.
    const archived = await sayWhat({ slug: 'archived', name: 'Archived' });
    await db.channel.update({ where: { id: archived.channelId }, data: { status: 'ARCHIVED' } });
    expect(await s.ensurePitched(archived.channelId)).toMatchObject({ outcome: 'REFUSED', code: 'ARCHIVED' });
    await expect(s.pitch('nobody', 'owner')).rejects.toMatchObject({ httpStatus: 404 });
    expect(await db.episode.count()).toBe(0);
    expect(await db.project.count()).toBe(0);
  });

  it('keeps one episode open to a pitch per channel: a second pitch is refused, ensurePitched finds the open one', async () => {
    const channel = await sayWhat();
    const s = service();
    const first = await s.pitch('say-what', 'owner');
    await expect(s.pitch('say-what', 'owner')).rejects.toMatchObject({ httpStatus: 409, message: expect.stringContaining('already has an episode being pitched') });
    expect(await s.ensurePitched(channel.channelId)).toEqual({ outcome: 'OPEN', episodeId: first.id });
    await pitched(first.id);
    expect(await s.ensurePitched(channel.channelId)).toEqual({ outcome: 'OPEN', episodeId: first.id });
    // Once decided, the next is pitched (never a pilot by the scheduler, made by it).
    await s.decide(first.id, { decision: 'APPROVE' }, 'owner');
    const next = await s.ensurePitched(channel.channelId);
    expect(next).toMatchObject({ outcome: 'PITCHED', episode: { storiesTarget: 5, pilot: false, createdBy: 'scheduler' } });
    expect(await db.episode.count()).toBe(2);
  });

  it('two pitches at once leave one episode: the loser of the race reads the winner as open', async () => {
    const channel = await sayWhat();
    // Both pass the open-pitch check before either inserts: the partial unique index decides.
    const real = new ProjectService({ db });
    let arrived = 0;
    let release!: () => void;
    const both = new Promise<void>((r) => (release = r));
    const projects: Pick<ProjectService, 'createProject'> = {
      createProject: async (...args) => {
        if (++arrived === 2) release();
        await both;
        return real.createProject(...args);
      },
    };
    const s = service({ projects });
    const results = await Promise.all([s.ensurePitched(channel.channelId), s.ensurePitched(channel.channelId)]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['OPEN', 'PITCHED']);
    const winner = results.find((r) => r.outcome === 'PITCHED')!;
    expect(results.find((r) => r.outcome === 'OPEN')).toEqual({ outcome: 'OPEN', episodeId: winner.outcome === 'PITCHED' ? winner.episode.id : null });
    expect(await db.episode.count()).toBe(1);
    // The loser's frame went with its transaction.
    expect(await db.project.count()).toBe(1);

    // pitch() itself: one wins, the other is a 409.
    await db.episode.updateMany({ data: { status: 'CANCELLED' } });
    arrived = 0;
    const again = new Promise<void>((r) => (release = r));
    const racing = new EpisodeService({
      db,
      videoCeilingUsd: DEFAULT_VIDEO_CAP_USD,
      projects: {
        createProject: async (...args) => {
          if (++arrived === 2) release();
          await again;
          return real.createProject(...args);
        },
      },
    });
    const settled = await Promise.allSettled([racing.pitch(channel.channelId, 'owner'), racing.pitch(channel.channelId, 'owner')]);
    expect(settled.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((settled.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ httpStatus: 409 });
    expect(await db.episode.count({ where: { status: 'PITCHING' } })).toBe(1);
  });

  it('a pitch that loses the race to one already decided or cancelled again is still a 409, not a 500', async () => {
    const channel = await sayWhat();
    const real = new ProjectService({ db });
    const other = service();
    let winner: string | null = null;
    // The other pitch is made, and wins, while this one makes its frame.
    const s = service({
      projects: {
        createProject: async (...args) => {
          winner ??= (await other.pitch(channel.channelId, 'owner')).id;
          return real.createProject(...args);
        },
      },
    });
    // The winner is cancelled before the loser looks for it (its second read of the open pitch).
    const internals = s as unknown as { openPitch(channelId: string): Promise<unknown> };
    const openPitch = internals.openPitch.bind(s);
    let reads = 0;
    internals.openPitch = async (channelId: string) => {
      if (++reads === 2) await db.episode.update({ where: { id: winner! }, data: { status: 'CANCELLED' } });
      return openPitch(channelId);
    };
    await expect(s.pitch(channel.channelId, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: 'Say What? had another episode pitched at the same moment, already decided or cancelled: pitch again' });
    expect(reads).toBe(2);
    expect(await db.episode.findMany({ select: { id: true, status: true } })).toEqual([{ id: winner, status: 'CANCELLED' }]);
    // The loser's frame went with its transaction.
    expect(await db.project.count()).toBe(1);
  });

  it('makes time-ordered ids', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a < b).toBe(true);
    expect(a.slice(0, 13)).toBe('018bcfe5-6800');
  });
});

describe("Gate 1: EpisodeService.decide", () => {
  it("approves the theme, strikes candidates with their ledger rows in the decision's transaction, and clears a weak pitch's hold", async () => {
    const channel = await sayWhat();
    const decided: string[] = [];
    const s = service({ decided });
    const ep = await s.pitch('say-what', 'owner');
    // Not before the pitch is in.
    await expect(s.decide(ep.id, { decision: 'APPROVE' }, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: expect.stringContaining('still being pitched') });
    await pitched(ep.id, { hold: `${PITCH_HOLD_PREFIX} not enough distinct candidates`, dropped: ['K8'] });

    // A key that is not the episode's, or a candidate that is not pitched: nothing changes.
    await expect(s.decide(ep.id, { decision: 'APPROVE', strike: ['K7', 'K12'] }, 'owner')).rejects.toMatchObject({ httpStatus: 404 });
    await expect(s.decide(ep.id, { decision: 'APPROVE', strike: ['K8'] }, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: expect.stringContaining('K8 is dropped') });
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'PITCHED' });
    expect(await db.commissioningDecision.count()).toBe(0);
    expect(decided).toEqual([]);

    const d = await s.decide(ep.id, { decision: 'APPROVE', strike: ['K7', 'K3'], reason: 'K7 is too gruesome for this channel (test).' }, 'owner');
    expect(d).toMatchObject({ episodeId: ep.id, decision: 'APPROVE', status: 'COMMISSIONING', theme: 'Experiments that went horribly wrong', struck: ['K7', 'K3'], retired: false, reason: 'K7 is too gruesome for this channel (test).', decidedBy: 'owner' });
    const row = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    expect(row).toMatchObject({ status: 'COMMISSIONING', themeDecidedBy: 'owner', themeReason: 'K7 is too gruesome for this channel (test).', holdReason: null, heldAt: null });
    expect(row.themeDecidedAt).toBeInstanceOf(Date);
    const candidates = await db.episodeCandidate.findMany({ where: { episodeId: ep.id }, orderBy: { rank: 'asc' } });
    expect(candidates.filter((c) => c.status === 'REJECTED').map((c) => c.candidateKey)).toEqual(['K3', 'K7']);
    const ledger = await db.commissioningDecision.findMany({ orderBy: { decisionKey: 'asc' } });
    expect(ledger.map((l) => l.decisionKey)).toEqual([DECISION_KEYS.strike(ep.id, 'K3'), DECISION_KEYS.strike(ep.id, 'K7')]);
    const k7 = candidates.find((c) => c.candidateKey === 'K7')!;
    expect(ledger[1]).toMatchObject({ channelId: channel.channelId, episodeId: ep.id, candidateId: k7.id, storyKey: 'story-7', stage: 'PITCH', outcome: 'REJECTED', resolvable: true, retired: false, guideVersion: 1, decidedBy: 'owner', reason: 'Struck at Gate 1 by owner: K7 is too gruesome for this channel (test).' });
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.THEME_DECIDED } });
    expect(event.message).toBe('Gate 1: owner approved the theme "Experiments that went horribly wrong", striking K7, K3: K7 is too gruesome for this channel (test).');
    expect(decided).toEqual([ep.id]);

    // A second decision is a 409, whatever it says.
    await expect(s.decide(ep.id, { decision: 'DENY', reason: 'Changed my mind about it (test).' }, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: expect.stringContaining('already decided') });
    await expect(s.decide(ep.id, { decision: 'APPROVE' }, 'owner')).rejects.toMatchObject({ httpStatus: 409 });
    expect(await db.commissioningDecision.count()).toBe(2);
    await expect(s.decide('0190a0a0-0000-7000-8000-000000000000', { decision: 'APPROVE' }, 'owner')).rejects.toMatchObject({ httpStatus: 404 });
  });

  it('puts the candidates the owner names first: the lowest ranks in the order given, the others in their order after them, no rank added or lost', async () => {
    await sayWhat();
    const decided: string[] = [];
    const s = service({ decided });
    const ep = await s.pitch('say-what', 'owner');
    await pitched(ep.id, { dropped: ['K8'] });
    const ranks = async () => Object.fromEntries((await db.episodeCandidate.findMany({ where: { episodeId: ep.id } })).map((c) => [c.candidateKey, c.rank]));
    const asPitched = { K1: 1, K2: 2, K3: 3, K4: 4, K5: 5, K6: 6, K7: 7, K8: 8 };

    // Refused, each in plain words naming the key, and nothing changes: a key that is not the episode's, a candidate
    // that is not pitched (dropped by the pitch, or rejected), more than the episode tells stories.
    await db.episodeCandidate.update({ where: { episodeId_candidateKey: { episodeId: ep.id, candidateKey: 'K7' } }, data: { status: 'REJECTED' } });
    await expect(s.decide(ep.id, { decision: 'APPROVE', first: ['K5', 'K12'] }, 'owner')).rejects.toMatchObject({ httpStatus: 404, message: expect.stringContaining('K12') });
    await expect(s.decide(ep.id, { decision: 'APPROVE', first: ['K5', 'K8'] }, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: 'Candidate K8 is dropped: only a pitched candidate is put first' });
    await expect(s.decide(ep.id, { decision: 'APPROVE', first: ['K7'] }, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: 'Candidate K7 is rejected: only a pitched candidate is put first' });
    const tooMany = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6'].slice(0, ep.storiesTarget + 1);
    expect(tooMany).toHaveLength(ep.storiesTarget + 1);
    await expect(s.decide(ep.id, { decision: 'APPROVE', first: tooMany }, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: `Episode ${ep.id} tells ${ep.storiesTarget} stories: at most ${ep.storiesTarget} candidates are put first, not ${ep.storiesTarget + 1}` });
    // A candidate struck in the same decision cannot be put first, nor one named twice, nor any at a denial: the contract's.
    for (const bad of [
      { decision: 'APPROVE', strike: ['K5'], first: ['K4', 'K5'] },
      { decision: 'APPROVE', first: ['K4', 'K4'] },
      { decision: 'DENY', reason: 'Too close to last month (test).', first: ['K4'] },
      { decision: 'APPROVE', first: ['four'] },
    ] as EpisodeDecisionInput[]) await expect(s.decide(ep.id, bad, 'owner'), JSON.stringify(bad)).rejects.toBeInstanceOf(ZodError);
    // A strike that would pass is not kept when the candidates put first are refused: one transaction.
    await expect(s.decide(ep.id, { decision: 'APPROVE', strike: ['K2'], first: ['K8'] }, 'owner')).rejects.toMatchObject({ httpStatus: 409 });
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'PITCHED' });
    expect(await db.commissioningDecision.count()).toBe(0);
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.id, status: 'REJECTED' } })).toBe(1);
    expect(await ranks()).toEqual(asPitched);
    expect(decided).toEqual([]);

    // K6 then K3 first, K2 struck. The pitched candidates are K1, K3, K4, K5, K6 with ranks 1, 3, 4, 5, 6: those five
    // ranks are handed out again, to K6, K3, then K1, K4, K5 in their order. K2 (struck), K7 and K8 keep theirs.
    const d = await s.decide(ep.id, { decision: 'APPROVE', strike: ['K2'], first: ['K6', 'K3'], reason: 'Open with the two the brief asked for (test).' }, 'owner');
    expect(d).toMatchObject({ decision: 'APPROVE', status: 'COMMISSIONING', struck: ['K2'], first: ['K6', 'K3'] });
    expect(await ranks()).toEqual({ K6: 1, K2: 2, K3: 3, K1: 4, K4: 5, K5: 6, K7: 7, K8: 8 });
    const inOrder = await db.episodeCandidate.findMany({ where: { episodeId: ep.id, status: 'PITCHED' }, orderBy: { rank: 'asc' } });
    expect(inOrder.map((c) => c.candidateKey)).toEqual(['K6', 'K3', 'K1', 'K4', 'K5']);
    // The same rank values as before, each once: the highest did not move.
    expect(Object.values(await ranks()).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_EVENTS.THEME_DECIDED } });
    expect(event.message).toBe('Gate 1: owner approved the theme "Experiments that went horribly wrong", striking K2, putting K6, K3 first: Open with the two the brief asked for (test).');
    expect(event.data).toMatchObject({ decision: 'APPROVE', strike: ['K2'], first: ['K6', 'K3'] });
    expect(decided).toEqual([ep.id]);

    // Without any put first, nothing is ranked again and the event has no such key.
    await db.episode.update({ where: { id: ep.id }, data: { status: 'CANCELLED' } });
    const plain = await s.pitch('say-what', 'owner');
    await pitched(plain.id);
    for (const none of [{ decision: 'APPROVE' as const, first: [] }]) expect(await s.decide(plain.id, none, 'owner')).toMatchObject({ first: [] });
    expect(Object.fromEntries((await db.episodeCandidate.findMany({ where: { episodeId: plain.id } })).map((c) => [c.candidateKey, c.rank]))).toEqual(asPitched);
    expect((await db.projectEvent.findFirstOrThrow({ where: { projectId: plain.frameProjectId, type: EPISODE_EVENTS.THEME_DECIDED } })).data).not.toHaveProperty('first');
  });

  it('retires the struck stories when asked; an escalation hold that is not the pitch’s stays', async () => {
    await sayWhat();
    const s = service();
    const ep = await s.pitch('say-what', 'owner');
    await pitched(ep.id, { hold: 'COST_OVERRUN: the owner raises the cap (test)' });
    await s.decide(ep.id, { decision: 'APPROVE', strike: ['K2'], strikeRetire: true }, 'owner');
    expect(await db.commissioningDecision.findFirstOrThrow({ where: { decisionKey: DECISION_KEYS.strike(ep.id, 'K2') } })).toMatchObject({ resolvable: false, retired: true, reason: 'Struck at Gate 1 by owner and retired' });
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'COMMISSIONING', holdReason: 'COST_OVERRUN: the owner raises the cap (test)' });
  });

  it('denies the theme with a reason (the next pitch’s lesson) and archives the frame; a denial strikes nothing', async () => {
    const channel = await sayWhat();
    const decided: string[] = [];
    const s = service({ decided });
    const ep = await s.pitch('say-what', 'owner');
    await pitched(ep.id);
    await expect(s.decide(ep.id, { decision: 'DENY' }, 'owner')).rejects.toThrow(/a denial needs a reason/);
    await expect(s.decide(ep.id, { decision: 'DENY', reason: 'Too close to last month (test).', strike: ['K1'] }, 'owner')).rejects.toThrow(/a denial ends the pitch/);
    const d = await s.decide(ep.id, { decision: 'DENY', reason: 'Too close to last month (test).' }, 'owner');
    expect(d).toMatchObject({ status: 'DENIED', struck: [], reason: 'Too close to last month (test).' });
    expect(await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).toMatchObject({ status: 'DENIED', themeReason: 'Too close to last month (test).', themeDecidedBy: 'owner' });
    expect((await db.project.findUniqueOrThrow({ where: { id: ep.frameProjectId } })).archivedAt).toBeInstanceOf(Date);
    expect(await db.commissioningDecision.count()).toBe(0);
    expect(await db.episodeCandidate.count({ where: { status: 'REJECTED' } })).toBe(0);
    expect(decided).toEqual([ep.id]);
    // A denied episode is not open: the channel is pitched again.
    expect(await s.ensurePitched(channel.channelId)).toMatchObject({ outcome: 'PITCHED' });
  });

  it("a decision stands when the Director's nudge fails, thrown or rejected: logged, never an error", async () => {
    await sayWhat();
    const lines: { level: string; msg: string; obj: object }[] = [];
    const log = (level: string) => (obj: object, msg?: string) => void lines.push({ level, msg: msg ?? '', obj });
    const logger: Logger = { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error'), child: () => logger };
    const failing = (onDecided: (id: string) => void | Promise<void>) => new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: DEFAULT_VIDEO_CAP_USD, logger, onDecided });

    const throwing = failing(() => {
      throw new Error('the Director is down (test)');
    });
    const one = await throwing.pitch('say-what', 'owner');
    await pitched(one.id);
    expect(await throwing.decide(one.id, { decision: 'APPROVE', strike: ['K2'] }, 'owner')).toMatchObject({ status: 'COMMISSIONING', struck: ['K2'] });

    const rejecting = failing(async () => {
      throw new Error('the Director is busy (test)');
    });
    const two = await rejecting.pitch('say-what', 'owner');
    await pitched(two.id);
    expect(await rejecting.decide(two.id, { decision: 'DENY', reason: 'Too close to last month (test).' }, 'owner')).toMatchObject({ status: 'DENIED' });
    await new Promise((r) => setImmediate(r));

    // Both decisions are committed, with their events and strike rows.
    expect(await db.episode.findUniqueOrThrow({ where: { id: one.id } })).toMatchObject({ status: 'COMMISSIONING' });
    expect(await db.episode.findUniqueOrThrow({ where: { id: two.id } })).toMatchObject({ status: 'DENIED' });
    expect(await db.commissioningDecision.count({ where: { episodeId: one.id } })).toBe(1);
    expect(await db.projectEvent.count({ where: { type: EPISODE_EVENTS.THEME_DECIDED } })).toBe(2);
    expect(lines.filter((l) => l.level === 'error')).toEqual([
      { level: 'error', msg: "Gate 1 decided, but the Director's nudge failed: its next tick finds the episode", obj: { episodeId: one.id, err: 'the Director is down (test)' } },
      { level: 'error', msg: "Gate 1 decided, but the Director's nudge failed: its next tick finds the episode", obj: { episodeId: two.id, err: 'the Director is busy (test)' } },
    ]);
  });

  it('two decisions at once: one wins, the other is a 409; one THEME_DECIDED event, and no strike rows from the loser', async () => {
    await sayWhat();
    const decided: string[] = [];
    const s = service({ decided });
    const approve: EpisodeDecisionInput = { decision: 'APPROVE', strike: ['K2', 'K3'] };
    const deny: EpisodeDecisionInput = { decision: 'DENY', reason: 'Too close to last month (test).' };
    type Settled = { ok: true; value: ThemeDecision } | { ok: false; reason: unknown };
    const settle = (p: Promise<ThemeDecision>): Promise<Settled> => p.then((value) => ({ ok: true as const, value }), (reason: unknown) => ({ ok: false as const, reason }));
    const lockWaits = async () => Number((await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n);
    const until = async (n: number) => {
      while ((await lockWaits()) < n) await new Promise((r) => setTimeout(r, 10));
    };

    /**
     * The test holds the episode's row: the first decision takes the frame project's lock and waits for the episode's;
     * the second waits for the frame's. Released, the first decides and the second finds the theme decided.
     */
    async function race(first: EpisodeDecisionInput, second: EpisodeDecisionInput) {
      const ep = await s.pitch('say-what', 'owner');
      await pitched(ep.id);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let held!: () => void;
      const holding = new Promise<void>((r) => (held = r));
      const holder = db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${ep.id}::uuid FOR UPDATE`;
          held();
          await gate;
        },
        { timeout: 20_000 },
      );
      await holding;
      const a = settle(s.decide(ep.id, first, 'owner'));
      await until(1);
      const b = settle(s.decide(ep.id, second, 'owner'));
      await until(2);
      release();
      await holder;
      return { ep, won: await a, lost: await b };
    }

    // DENY first: the approval that would have struck K2 and K3 loses, and strikes nothing.
    const one = await race(deny, approve);
    expect(one.won).toMatchObject({ ok: true, value: { decision: 'DENY', status: 'DENIED' } });
    expect(one.lost).toMatchObject({ ok: false, reason: { httpStatus: 409, message: expect.stringContaining('was already decided: the episode is denied') } });
    expect(await db.episode.findUniqueOrThrow({ where: { id: one.ep.id } })).toMatchObject({ status: 'DENIED', themeReason: 'Too close to last month (test).' });
    expect(await db.projectEvent.count({ where: { projectId: one.ep.frameProjectId, type: EPISODE_EVENTS.THEME_DECIDED } })).toBe(1);
    expect(await db.commissioningDecision.count({ where: { episodeId: one.ep.id } })).toBe(0);
    expect(await db.episodeCandidate.count({ where: { episodeId: one.ep.id, status: 'REJECTED' } })).toBe(0);

    // APPROVE first: its strikes are the only ones; the denial loses and archives nothing.
    const two = await race(approve, deny);
    expect(two.won).toMatchObject({ ok: true, value: { decision: 'APPROVE', status: 'COMMISSIONING', struck: ['K2', 'K3'] } });
    expect(two.lost).toMatchObject({ ok: false, reason: { httpStatus: 409, message: expect.stringContaining('was already decided: the episode is commissioning') } });
    expect(await db.projectEvent.count({ where: { projectId: two.ep.frameProjectId, type: EPISODE_EVENTS.THEME_DECIDED } })).toBe(1);
    expect((await db.commissioningDecision.findMany({ where: { episodeId: two.ep.id }, orderBy: { decisionKey: 'asc' } })).map((d) => d.decisionKey)).toEqual([DECISION_KEYS.strike(two.ep.id, 'K2'), DECISION_KEYS.strike(two.ep.id, 'K3')]);
    expect((await db.project.findUniqueOrThrow({ where: { id: two.ep.frameProjectId } })).archivedAt).toBeNull();
    // The Director is nudged once per decision made.
    expect(decided).toEqual([one.ep.id, two.ep.id]);
  });
});
