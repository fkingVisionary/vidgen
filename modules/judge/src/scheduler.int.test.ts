import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { historyEconomicsGuide, type ChannelProfileInput } from '@docengine/core';
import { ProjectService, type Logger } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { EpisodeService } from './episodes/service.ts';
import { IdeasService } from './ideas.ts';
import { IdeasScheduler, type IdeasSchedulerConfig } from './scheduler.ts';
import { FakeStudioAI } from './testing.ts';

/**
 * The scheduler with anthology episodes (docs/design/ANTHOLOGY_EPISODES.md §3.1): off, nothing changes (an anthology
 * channel gets single-film ideas as before); on, a channel above L0 whose guide makes anthology episodes gets no
 * ideas and is pitched an episode whenever it has none open, and every other channel is looked at as before. A pitch
 * made by the scheduler is a PITCHING row only: nothing is enqueued and nothing is paid for until the Director runs it.
 */

const db = useTestDatabase();
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function recordingLogger(lines: { level: string; msg: string; obj: object }[]): Logger {
  const log = (level: string) => (obj: object, msg?: string) => void lines.push({ level, msg: msg ?? '', obj });
  const logger: Logger = { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error'), child: () => logger };
  return logger;
}

async function channels() {
  const anthology = (slug: string, name: string, profile: ChannelProfileInput = SAY_WHAT_PROFILE) => createChannel(db, { slug, name, guide: sayWhatGuide(profile) }, 'test');
  const sayWhat = await anthology('say-what', 'Say What?');
  const quiet = await anthology('quiet', 'Quiet'); // left at L0
  const noBudgetProfile = copy(SAY_WHAT_PROFILE);
  noBudgetProfile.production = { ...noBudgetProfile.production, episodeCapUsd: null };
  const noBudget = await anthology('no-budget', 'No Budget', noBudgetProfile);
  const films = await createChannel(db, { slug: 'history-economics', name: 'History & Economics', guide: historyEconomicsGuide(new Date().toISOString()) }, 'test');
  await db.channel.updateMany({ where: { id: { in: [sayWhat.channelId, noBudget.channelId, films.channelId] } }, data: { autonomyLevel: 'L1' } });
  return { sayWhat, quiet, noBudget, films };
}

function scheduler(config: Partial<IdeasSchedulerConfig> = {}, o: { withEpisodes?: boolean } = {}) {
  const ai = new FakeStudioAI();
  const projects = new ProjectService({ db });
  const ideas = new IdeasService({ db, providers: { ai }, projects });
  const episodes = new EpisodeService({ db, projects, videoCeilingUsd: 15 });
  const lines: { level: string; msg: string; obj: object }[] = [];
  const s = new IdeasScheduler(
    { db, ideas, ...(o.withEpisodes === false ? {} : { episodes }), logger: recordingLogger(lines) },
    { enabled: true, intervalMs: 60_000, minWaiting: 3, batchSize: 3, ...config },
  );
  return { s, ai, ideas, lines };
}

const batchesOf = (channelId: string) => db.ideaBatch.count({ where: { channelId } });

describe('the ideas scheduler with anthology episodes', () => {
  it('off: an anthology channel gets single-film ideas as before, and no episode is pitched', async () => {
    const ch = await channels();
    const { s, ideas } = scheduler();
    expect((await s.tick()).sort()).toEqual(['history-economics', 'no-budget', 'say-what']);
    await ideas.settled();
    expect(await batchesOf(ch.sayWhat.channelId)).toBe(1);
    expect(await batchesOf(ch.films.channelId)).toBe(1);
    expect(await batchesOf(ch.quiet.channelId)).toBe(0);
    expect(await db.episode.count()).toBe(0);
  });

  it('on: an anthology channel above L0 is pitched an episode instead of ideas, once, and spends nothing; the others as before', async () => {
    const ch = await channels();
    const { s, ai, ideas, lines } = scheduler({ episodes: true });
    expect((await s.tick()).sort()).toEqual(['history-economics', 'say-what']);
    await ideas.settled();

    // The anthology channel: an episode made to be pitched, by the scheduler; no idea batch, nothing enqueued, no call.
    expect(await batchesOf(ch.sayWhat.channelId)).toBe(0);
    const episodes = await db.episode.findMany();
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({ channelId: ch.sayWhat.channelId, status: 'PITCHING', storiesTarget: 5, createdBy: 'scheduler', settings: expect.objectContaining({ pilot: false }) });
    expect(await db.job.count()).toBe(0);
    expect(ai.ideasPrompts).toHaveLength(1); // History & Economics' batch only
    // A channel without an episode budget is not pitched (why is logged), and gets no ideas either.
    expect(await batchesOf(ch.noBudget.channelId)).toBe(0);
    expect(lines).toContainEqual({ level: 'info', msg: 'ideas scheduler: no episode is pitched for the channel', obj: { channel: 'no-budget', code: 'NO_EPISODE_BUDGET', why: expect.stringContaining('Set the episode budget') } });
    // The L0 channel is left alone.
    expect(await batchesOf(ch.quiet.channelId)).toBe(0);
    // The single-film channel: its batch, as before.
    expect(await batchesOf(ch.films.channelId)).toBe(1);

    // Its episode open: not pitched again; History & Economics has its three ideas waiting.
    expect(await s.tick()).toEqual([]);
    expect(await db.episode.count()).toBe(1);
    // Decided (here: denied), the channel is pitched its next one.
    await db.episode.update({ where: { id: episodes[0]!.id }, data: { status: 'DENIED' } });
    expect(await s.tick()).toEqual(['say-what']);
    expect(await db.episode.count({ where: { status: 'PITCHING' } })).toBe(1);
    expect(await db.job.count()).toBe(0);
  });

  it('on, with single-film ideas off: only episodes are pitched', async () => {
    const ch = await channels();
    const { s, ideas } = scheduler({ episodes: true, ideas: false });
    expect(await s.tick()).toEqual(['say-what']);
    await ideas.settled();
    expect(await db.ideaBatch.count()).toBe(0);
    expect(await db.episode.count({ where: { channelId: ch.sayWhat.channelId } })).toBe(1);
  });

  it('on, ticking twice at once: one episode', async () => {
    const ch = await channels();
    const a = scheduler({ episodes: true, ideas: false });
    const b = scheduler({ episodes: true, ideas: false });
    const [x, y] = await Promise.all([a.s.tick(), b.s.tick()]);
    expect([...x, ...y]).toEqual(['say-what']);
    expect(await db.episode.count({ where: { channelId: ch.sayWhat.channelId } })).toBe(1);
    expect(await db.project.count({ where: { kind: 'EPISODE_FRAME' } })).toBe(1);
  });

  it('on, without an episode service wired (auto-pitch off): the anthology channel is skipped with a debug line, never given ideas, and its owner can pitch', async () => {
    const ch = await channels();
    const { s, ideas, lines } = scheduler({ episodes: true }, { withEpisodes: false });
    expect(await s.tick()).toEqual(['history-economics']);
    // The first tick's batch is written before the second tick looks (as the tests above do).
    await ideas.settled();
    expect(await s.tick()).toEqual([]);
    await ideas.settled();
    expect(await batchesOf(ch.sayWhat.channelId)).toBe(0);
    expect(await db.episode.count()).toBe(0);
    // Not a warning at every tick: auto-pitch is off on purpose.
    expect(lines.filter((l) => l.level === 'warn')).toEqual([]);
    expect(lines.filter((l) => l.level === 'debug' && l.msg.includes('auto-pitch is off')).map((l) => (l.obj as { channel: string }).channel).sort()).toEqual(['no-budget', 'no-budget', 'say-what', 'say-what']);
    // The owner's pilot is not refused by an episode the scheduler pitched.
    const episodes = new EpisodeService({ db, projects: new ProjectService({ db }), videoCeilingUsd: 15 });
    expect(await episodes.pitch('say-what', 'owner', { stories: 3 })).toMatchObject({ storiesTarget: 3, pilot: true, createdBy: 'owner' });
  });
});
