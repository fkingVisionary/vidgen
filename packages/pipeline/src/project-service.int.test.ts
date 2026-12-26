import { HISTORY_ECONOMICS_PROFILE, ScriptJobInput, historyEconomicsGuide } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { ConflictError, NonRetryableError, NotFoundError } from './errors.ts';
import type { StageHandler } from './handlers.ts';
import { ProjectService, RENDER_ABANDONED_NOTE, RENDER_UNFINISHED_NOTE, slugify } from './project-service.ts';
import { PostgresJobQueue } from './queue.ts';
import { JobRunner } from './runner.ts';
import { createMockStageHandlers } from './stages/mock-stages.ts';

const db = useTestDatabase();
const service = new ProjectService({ db });

describe('ProjectService (PostgreSQL)', () => {
  it('creates a project with its master language version and an audit event', async () => {
    const p = await service.createProject(tulipInput, 'test');
    expect(p).toMatchObject({ slug: 'tulip-mania', status: 'IDEA', phaseSeq: 0, masterLanguage: 'en', targetMinutesMin: 10, targetMinutesMax: 15 });
    const lvs = await db.languageVersion.findMany({ where: { projectId: p.id } });
    expect(lvs).toHaveLength(1);
    expect(lvs[0]).toMatchObject({ language: 'en', status: 'IN_PRODUCTION' });
    expect(await db.projectEvent.count({ where: { projectId: p.id, type: 'PROJECT_CREATED' } })).toBe(1);
  });

  it('generates unique slugs', async () => {
    await service.createProject(tulipInput, 'test');
    const second = await service.createProject(tulipInput, 'test');
    expect(second.slug).toBe('tulip-mania-2');
    expect(slugify('Économie de la Rome antique!')).toBe('economie-de-la-rome-antique');
  });

  it('starts the research phase when the first RESEARCH job is enqueued', async () => {
    const p = await service.createProject(tulipInput, 'test');
    const job = await service.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    const after = await db.project.findUniqueOrThrow({ where: { id: p.id } });
    expect(after).toMatchObject({ status: 'RESEARCHING', phaseSeq: 1 });
    expect(job).toMatchObject({ type: 'RESEARCH', status: 'QUEUED', phaseSeq: 1, attempts: 0, maxAttempts: 3 });
    const lv = await db.languageVersion.findFirstOrThrow({ where: { projectId: p.id } });
    expect(job.languageVersionId).toBe(lv.id);
  });

  it('refuses jobs outside the current phase and duplicate active jobs', async () => {
    const p = await service.createProject(tulipInput, 'test');
    await expect(service.enqueueJob(p.id, { type: 'SCRIPT' }, 'test')).rejects.toBeInstanceOf(ConflictError);
    await service.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await expect(service.enqueueJob(p.id, { type: 'RESEARCH' }, 'test')).rejects.toThrow(/already queued or running/);
  });

  it('refuses unknown projects and language versions from other projects', async () => {
    await expect(service.enqueueJob('01990000-0000-7000-8000-000000000000', { type: 'RESEARCH' }, 'test')).rejects.toBeInstanceOf(NotFoundError);
    const a = await service.createProject(tulipInput, 'test');
    const b = await service.createProject({ ...tulipInput, title: 'South Sea Bubble' }, 'test');
    const bLv = await db.languageVersion.findFirstOrThrow({ where: { projectId: b.id } });
    await expect(service.enqueueJob(a.id, { type: 'RESEARCH', languageVersionId: bLv.id }, 'test')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('only accepts the approval gate matching the current status', async () => {
    const p = await service.createProject(tulipInput, 'test');
    await expect(service.recordApproval(p.id, { gate: 'RESEARCH', decision: 'APPROVED' }, 'test')).rejects.toThrow(/not an approval gate/);
  });

  it('records a rewind, starts a new phase run and cancels obsolete queued jobs', async () => {
    const p = await service.createProject(tulipInput, 'test');
    const job = await service.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    const rewound = await service.rewind(p.id, { to: 'IDEA', reason: 'Start over' }, 'test');
    expect(rewound).toMatchObject({ status: 'IDEA', phaseSeq: 2 });
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'CANCELLED' });
    await expect(service.rewind(p.id, { to: 'RESEARCH_REVIEW', reason: 'forward' }, 'test')).rejects.toThrow(/Illegal/);
  });

  it('runs a phase again only by rewinding to it, in one step', async () => {
    const p = await service.createProject(tulipInput, 'test');
    await expect(service.restartPhase(p.id, 'STORY_MINING', {}, 'test', 'forward')).rejects.toThrow(/Cannot run STORY_MINING again from IDEA/);
    await db.project.update({ where: { id: p.id }, data: { status: 'STORY_REVIEW', phaseSeq: 5 } });
    const job = await service.restartPhase(p.id, 'STORY_MINING', { notes: 'More about the courts' }, 'editor', 'Another mining pass');
    expect(await db.project.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'STORY_MINING', phaseSeq: 6 });
    expect(job).toMatchObject({ type: 'STORY_MINING', status: 'QUEUED', phaseSeq: 6, input: { notes: 'More about the courts' } });
    const rewound = await db.projectEvent.findFirstOrThrow({ where: { projectId: p.id, type: 'STATUS_CHANGED' }, orderBy: { createdAt: 'desc' } });
    expect(rewound.data).toMatchObject({ from: 'STORY_REVIEW', to: 'STORY_MINING', kind: 'REWIND', reason: 'Another mining pass', actor: 'editor' });
  });

  it('KI-974: a phase that failed takes a new pass, asked again from nothing; other failures are as before', async () => {
    const p = await service.createProject(tulipInput, 'test');
    const failedAt = (failedFromStatus: 'RESEARCHING' | 'STORY_MINING' | 'STORY_ARCHITECTING') =>
      db.project.update({ where: { id: p.id }, data: { status: 'FAILED', failedFromStatus, phaseSeq: 5 } });
    const failed = await db.job.create({ data: { projectId: p.id, type: 'STORY_MINING', status: 'FAILED', phaseSeq: 5, checkpoint: { mine: 'saved' }, error: 'Story mining quality gate failed: …' } });

    // Failed before it, at the research: it cannot be skipped, as before.
    await failedAt('RESEARCHING');
    await expect(service.restartPhase(p.id, 'STORY_MINING', {}, 'editor', 'Another pass')).rejects.toThrow(new ConflictError('Cannot run STORY_MINING again from FAILED'));
    expect(await db.job.count({ where: { projectId: p.id } })).toBe(1);

    await failedAt('STORY_MINING');
    const job = await service.restartPhase(p.id, 'STORY_MINING', { notes: 'Too few candidates' }, 'editor', 'Another pass');
    expect(job).toMatchObject({ type: 'STORY_MINING', status: 'QUEUED', phaseSeq: 5, input: { notes: 'Too few candidates' }, checkpoint: null });
    expect(await db.project.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ status: 'STORY_MINING', failedFromStatus: null, phaseSeq: 5 });
    expect(await lastStatusChange(p.id)).toMatchObject({ from: 'FAILED', to: 'STORY_MINING', kind: 'RECOVER', reason: 'Another pass', actor: 'editor' });
    // The failed attempt keeps what it paid for: a retry could still have used it.
    expect(await db.job.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({ status: 'FAILED', checkpoint: { mine: 'saved' } });

    // Failed after it, at the structure: back to the mining, a new phase run, as before.
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED' } });
    await failedAt('STORY_ARCHITECTING');
    expect(await service.restartPhase(p.id, 'STORY_MINING', {}, 'editor', 'Another pass')).toMatchObject({ status: 'QUEUED', phaseSeq: 6 });
    expect(await lastStatusChange(p.id)).toMatchObject({ from: 'FAILED', to: 'STORY_MINING', kind: 'REWIND' });
  });

  it('enforces one language version per language', async () => {
    const p = await service.createProject(tulipInput, 'test');
    await db.languageVersion.create({ data: { projectId: p.id, language: 'es' } });
    await expect(db.languageVersion.create({ data: { projectId: p.id, language: 'es' } })).rejects.toThrow();
  });

  it('deletes a project with all of its rows (cascade)', async () => {
    const p = await service.createProject(tulipInput, 'test');
    await service.enqueueJob(p.id, { type: 'RESEARCH' }, 'test');
    await db.project.delete({ where: { id: p.id } });
    expect(await db.job.count()).toBe(0);
    expect(await db.languageVersion.count()).toBe(0);
    expect(await db.projectEvent.count()).toBe(0);
  });
});

// ── An anthology episode's frame project (docs/design/ANTHOLOGY_EPISODES.md §1.6, §3.1, §6.1, §7.2, §9.5) ──────────

const json = (v: unknown) => v as Prisma.InputJsonValue;
const guideContent = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const FRAME_INPUT = { title: 'Episode (pitching)', topic: 'An anthology episode of true stories' };
/** A five-story running order's connective parts, in playback order: the frame script's scenes 1…7. */
const PARTS = ['COLD_OPEN', 'INTRO', 'T1', 'T2', 'T3', 'T4', 'CONCLUSION'] as const;
const BRIEF = 'Bridge the first payoff to the second hook without a cliché';

/** A service whose own client must never be used: everything it does happens in the transaction it is given. */
const callerOnly = new ProjectService({
  db: new Proxy({} as Database, {
    get: (_, key) => {
      throw new Error(`the service used its own client (${String(key)}) instead of the caller's transaction`);
    },
  }),
});

/** The Say What? channel's anthology format, as its guide versions state it (a story of it runs 4–7 minutes). */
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
const SINGLE_FILM = HISTORY_ECONOMICS_PROFILE.editorial.formats[0]!;

let channels = 0;
async function channelWithGuide() {
  channels += 1;
  const channel = await db.channel.create({ data: { slug: `say-what-${channels}`, name: `Say What? ${channels}`, niche: null } });
  return { channel, guide: await guideVersion(channel.id, 1) };
}

/** A version of a channel's guide: by default its formats are the anthology (its default) and the single film. */
function guideVersion(channelId: string, version: number, profile: unknown = { editorial: { formats: [ANTHOLOGY, SINGLE_FILM], defaultFormat: 'ANTHOLOGY' } }) {
  return db.channelStyleGuide.create({
    data: { channelId, version, visualStyle: json(guideContent.visualStyle), captionStyle: json(guideContent.captionStyle), musicTone: json(guideContent.musicTone), pacing: json(guideContent.pacing), rules: json(guideContent.rules), profile: json(profile) },
  });
}

/** What the Director makes one of an episode's stories with (§6.1): its kind, its episode, and the episode's pin. */
const storyOf = (episode: { id: string; channelId: string; channelGuideId: string }) => ({ kind: 'EPISODE_STORY' as const, episodeId: episode.id, channelId: episode.channelId, channelGuideId: episode.channelGuideId, format: 'ANTHOLOGY' });

/** A refusal the routes answer with 409: the service's ConflictError, with this message (or one matching it). */
async function refused(request: Promise<unknown>, message: string | RegExp): Promise<void> {
  const error = await request.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ConflictError);
  expect(error).toMatchObject({ httpStatus: 409 });
  if (typeof message === 'string') expect((error as Error).message).toBe(message);
  else expect((error as Error).message).toMatch(message);
}

/** Why a frame project refuses a job it never runs. */
const notOnFrame = (type: string) => `${type} does not run on an episode's frame project: it runs only its script (SCRIPT), its narration (VOICE) and the episode's own jobs`;
const BARE_FRAME_SCRIPT = "A frame project's script is written by the episode writer for the episode's running order: ask for the frame script (generateFrameScript) or a revision by section (reviseScript), not a bare SCRIPT job";
/** A refused request prepares nothing. */
const unprepared = async (): Promise<never> => {
  throw new Error('a refused request was prepared');
};

/**
 * An episode and its frame project, inserted in one transaction as the pitch inserts them (§3.1): the frame without
 * its episode, the episode, then the frame's episode.
 */
async function episodeWithFrame(episode: Partial<Pick<Prisma.EpisodeUncheckedCreateInput, 'orderVersion' | 'status'>> = {}) {
  const { channel, guide } = await channelWithGuide();
  return db.$transaction(async (tx) => {
    const created = await callerOnly.createProject(FRAME_INPUT, 'director', { kind: 'EPISODE_FRAME', channelId: channel.id, channelGuideId: guide.id, format: 'ANTHOLOGY' }, tx);
    const row = await tx.episode.create({ data: { channelId: channel.id, channelGuideId: guide.id, frameProjectId: created.id, storyCapUsd: 25, episodeCapUsd: 120, createdBy: 'director', ...episode } });
    const frame = await tx.project.update({ where: { id: created.id }, data: { episodeId: row.id } });
    return { channel, guide, episode: row, frame };
  });
}

/** The narration of each part of a script version, by section number. */
async function partTexts(projectId: string, version: number): Promise<Map<number, string>> {
  const script = await db.script.findUniqueOrThrow({ where: { projectId_version: { projectId, version } }, include: { scenes: { include: { narrations: true } } } });
  return new Map(script.scenes.map((s) => [s.sequenceNumber!, s.narrations[0]!.text]));
}

/**
 * The episode writer, scripted (the real one is the script module's, never called here): it saves a frame script
 * version as §7.2 persists one (the parts as scenes numbered 1…N in playback order and keyed by part, blocks
 * `<seq>.<n>`, `content.episode` naming the episode and the running order), rewriting only the sections a revision
 * names and copying the others unchanged. It keeps every input it was given, and fails its first `failures` runs.
 */
function episodeWriter(received: ScriptJobInput[], failures = 0): StageHandler {
  let failing = failures;
  return {
    type: 'SCRIPT',
    mock: true,
    async run(ctx) {
      const input = ScriptJobInput.parse(ctx.job.input ?? {});
      received.push(input);
      const frame = input.episodeFrame;
      if (!frame) throw new NonRetryableError("A frame project's SCRIPT job names its episode and running order");
      if (failing > 0) {
        failing -= 1;
        throw new NonRetryableError('The episode writer failed (scripted)');
      }
      const latest = await ctx.db.script.findFirst({ where: { projectId: ctx.project.id }, orderBy: { version: 'desc' }, select: { version: true } });
      const version = (latest?.version ?? 0) + 1;
      const base = input.revise ? await partTexts(ctx.project.id, input.revise.baseVersion) : null;
      const rewritten = new Set(input.revise?.sections.length ? input.revise.sections : PARTS.map((_, i) => i + 1));
      await ctx.db.$transaction(async (tx) => {
        await tx.script.updateMany({ where: { projectId: ctx.project.id, status: 'IN_REVIEW' }, data: { status: 'SUPERSEDED' } });
        const script = await tx.script.create({
          data: {
            projectId: ctx.project.id,
            version,
            status: 'IN_REVIEW',
            qualityPassed: true,
            jobId: ctx.job.id,
            content: json({ episode: { ...frame, parts: PARTS.map((key, i) => ({ seq: i + 1, key })), stories: [] } }),
          },
        });
        for (const [i, key] of PARTS.entries()) {
          const seq = i + 1;
          const text = base && !rewritten.has(seq) ? base.get(seq)! : `${key} for running order v${frame.orderVersion}, written for v${version}${input.notes ? `: ${input.notes}` : ''}.`;
          const words = text.split(/\s+/).length;
          const scene = await tx.scene.create({ data: { scriptId: script.id, sceneKey: key, sortOrder: seq, sequenceNumber: seq } });
          const narration = await tx.sceneNarration.create({ data: { sceneId: scene.id, languageVersionId: ctx.languageVersion.id, text, wordCount: words } });
          await tx.scriptBlock.create({
            data: { scriptId: script.id, narrationId: narration.id, blockKey: `${seq}.1`, sortOrder: 1, text, generatedText: text, infoClass: 'FRAMING', beatIds: [], delivery: {}, visual: json({ intent: 'the presenter at the desk', presenter: { expression: 'neutral', pose: 'presenting' } }), wordCount: words, estimatedDurationSec: words / 2.5 },
          });
        }
      });
      return { version };
    },
  };
}

/** A worker whose SCRIPT stage is the scripted episode writer (failing its first `failures` runs); every other stage is a mock. */
function frameWorker({ failures = 0 } = {}) {
  const received: ScriptJobInput[] = [];
  const projects = new ProjectService({ db });
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects, handlers: { ...createMockStageHandlers(), SCRIPT: episodeWriter(received, failures) }, providers: createProviders(ALL_MOCK), retryBaseDelayMs: 0 });
  return { projects, runner, received };
}

const projectOf = (id: string) => db.project.findUniqueOrThrow({ where: { id } });
const lastStatusChange = async (projectId: string) => (await db.projectEvent.findFirstOrThrow({ where: { projectId, type: 'STATUS_CHANGED' }, orderBy: { createdAt: 'desc' } })).data;

/** A frame whose script is approved and narrated through the existing gates: at VOICE_COMPLETE. */
async function narratedFrame() {
  const made = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
  const { projects, runner } = frameWorker();
  await projects.generateFrameScript(made.frame.id, { episodeId: made.episode.id, orderVersion: 1 }, 'director');
  await runner.drain();
  await projects.recordApproval(made.frame.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'judge');
  await projects.enqueueJob(made.frame.id, { type: 'VOICE' }, 'autopilot');
  await runner.drain();
  await projects.recordApproval(made.frame.id, { gate: 'VOICE', decision: 'APPROVED' }, 'autopilot');
  const frame = await projectOf(made.frame.id);
  expect(frame.status).toBe('VOICE_COMPLETE');
  return { ...made, frame, projects, runner };
}

describe("an anthology episode's projects (PostgreSQL)", () => {
  it("creates an episode's projects inside the caller's transaction, which commits or rolls back with them", async () => {
    const { channel, guide } = await channelWithGuide();
    const pin = { channelId: channel.id, channelGuideId: guide.id, format: 'ANTHOLOGY' };

    // The pitch's three steps (§3.1): the episode and its frame point at each other, so the frame comes first.
    const { frame, episode } = await db.$transaction(async (tx) => {
      const frame = await callerOnly.createProject(FRAME_INPUT, 'director', { kind: 'EPISODE_FRAME', ...pin }, tx);
      expect(await db.project.count({ where: { id: frame.id } })).toBe(0); // not visible before the caller commits
      const episode = await tx.episode.create({ data: { channelId: channel.id, channelGuideId: guide.id, frameProjectId: frame.id, storyCapUsd: 25, episodeCapUsd: 120, createdBy: 'director' } });
      await tx.project.update({ where: { id: frame.id }, data: { episodeId: episode.id } });
      return { frame, episode };
    });
    // Pinned as a project is when its channel is set: its format's minutes (an anthology's are a story's), and the pin's event.
    expect(frame).toMatchObject({ kind: 'EPISODE_FRAME', episodeId: null, status: 'IDEA', phaseSeq: 0, targetMinutesMin: 4, targetMinutesMax: 7, targetMinutesExplicit: false, ...pin });
    expect(await projectOf(frame.id)).toMatchObject({ kind: 'EPISODE_FRAME', episodeId: episode.id, archivedAt: null, ...pin });
    expect(await db.languageVersion.findMany({ where: { projectId: frame.id }, select: { language: true, status: true } })).toEqual([{ language: 'en', status: 'IN_PRODUCTION' }]);
    const events = await db.projectEvent.findMany({ where: { projectId: frame.id }, orderBy: { type: 'asc' }, select: { type: true, message: true, data: true } });
    expect(events).toEqual([
      { type: 'CHANNEL_GUIDE_PINNED', message: `Made with ${channel.name}'s guide v1 as a five-story anthology (pinned when the project was made)`, data: { channel: channel.slug, guideId: guide.id, version: 1, format: 'ANTHOLOGY' } },
      { type: 'PROJECT_CREATED', message: `Project "Episode (pitching)" created as an episode's frame project`, data: { actor: 'director', kind: 'EPISODE_FRAME', ...pin } },
    ]);

    // A story is made for an episode that exists: inserted with its episode (§6.1), its own minutes and metadata.
    const story = await db.$transaction((tx) =>
      callerOnly.createProject(
        { title: 'The Great Stink', topic: 'London, summer 1858', targetMinutesMin: 4, targetMinutesMax: 7 },
        'director',
        { kind: 'EPISODE_STORY', episodeId: episode.id, ...pin, metadata: { episode: { episodeId: episode.id, candidateKey: 'K1' } } },
        tx,
      ),
    );
    expect(story).toMatchObject({ kind: 'EPISODE_STORY', episodeId: episode.id, targetMinutesMin: 4, targetMinutesMax: 7, targetMinutesExplicit: true, metadata: { episode: { candidateKey: 'K1' } }, ...pin });

    // Rolled back with the caller: no project, language version or event is left.
    const counts = async () => [await db.project.count(), await db.languageVersion.count(), await db.projectEvent.count()];
    const before = await counts();
    await expect(
      db.$transaction(async (tx) => {
        await callerOnly.createProject(FRAME_INPUT, 'director', { kind: 'EPISODE_FRAME', ...pin }, tx);
        throw new Error('the episode could not be inserted');
      }),
    ).rejects.toThrow('the episode could not be inserted');
    expect(await counts()).toEqual(before);
  });

  it('refuses a pin that is not one of the channel\'s guide versions, and a channel named twice', async () => {
    const { channel, guide } = await channelWithGuide();
    const other = await channelWithGuide();
    await expect(service.createProject(FRAME_INPUT, 'director', { kind: 'EPISODE_FRAME', channelId: channel.id, channelGuideId: other.guide.id, format: 'ANTHOLOGY' })).rejects.toThrow(
      new ConflictError("Guide v1 is another channel's: a project is pinned to a version of its own channel's guide"),
    );
    await expect(service.createProject(FRAME_INPUT, 'director', { channelId: channel.id, format: 'ANTHOLOGY' })).rejects.toThrow(/name both the channel and the version/);
    await expect(service.createProject(FRAME_INPUT, 'director', { channelId: channel.id, channelGuideId: '01990000-0000-7000-8000-000000000000' })).rejects.toBeInstanceOf(NotFoundError);
    const binding = new ProjectService({ db, bindChannel: async () => null });
    await expect(binding.createProject({ ...FRAME_INPUT, channel: channel.slug }, 'director', { channelId: channel.id, channelGuideId: guide.id })).rejects.toThrow(/either by its request or pinned by its creator, not both/);

    // The version must be readable and have the format.
    const pin = { channelId: channel.id, channelGuideId: guide.id };
    await refused(service.createProject(FRAME_INPUT, 'director', { kind: 'EPISODE_FRAME', ...pin, format: 'NOT_A_FORMAT' }), `${channel.name}'s guide v1 has no format "NOT_A_FORMAT" (its formats: ANTHOLOGY, SINGLE_FILM)`);
    const unreadable = await guideVersion(channel.id, 2, { identity: { descripter: 'misspelt' } });
    await refused(service.createProject(FRAME_INPUT, 'director', { kind: 'EPISODE_FRAME', channelId: channel.id, channelGuideId: unreadable.id, format: 'ANTHOLOGY' }), `${channel.name}'s guide v2 cannot be read (identity: Unrecognized key: "descripter"): no project is pinned to it`);
    expect(await db.project.count()).toBe(0);
  });

  it("makes an episode's project only pinned, and a story only with its episode's pin; a film for no episode", async () => {
    const made = await episodeWithFrame({ orderVersion: 1 });
    const { episode, channel, guide } = made;
    const story = storyOf(episode);
    const count = await db.project.count();

    // A film belongs to no episode.
    for (const kind of [undefined, 'FILM'] as const) {
      await refused(service.createProject(tulipInput, 'test', { kind, episodeId: episode.id }), "A film is made for no episode: only an episode's frame project or one of its stories names its episode");
    }
    // An episode's project is pinned at insert, with a format; a frame before its episode exists, a story for one that does.
    await refused(service.createProject(FRAME_INPUT, 'director', { kind: 'EPISODE_FRAME', channelId: channel.id, channelGuideId: guide.id }), "An episode's frame project is pinned at insert to its channel's guide version and format: name the channel, the version and the format");
    await refused(service.createProject({ title: 'Odd', topic: 'x' }, 'director', { kind: 'EPISODE_STORY', episodeId: episode.id }), "An episode's story is pinned at insert to its channel's guide version and format: name the channel, the version and the format");
    await refused(service.createProject(FRAME_INPUT, 'director', { ...story, kind: 'EPISODE_FRAME' }), "An episode's frame project is inserted before its episode, without it (each points at the other): set its episode once the episode exists, in the same transaction");
    await refused(service.createProject({ title: 'Odd', topic: 'x' }, 'director', { ...story, episodeId: undefined }), "An episode's story is made for an episode that exists: name it");
    await expect(service.createProject({ title: 'Odd', topic: 'x' }, 'director', { ...story, episodeId: '01990000-0000-7000-8000-000000000000' })).rejects.toBeInstanceOf(NotFoundError);

    // A story is made with its episode's channel, guide version and format.
    await refused(service.createProject({ title: 'Odd', topic: 'x' }, 'director', { ...story, format: 'NOT_A_FORMAT' }), /has no format "NOT_A_FORMAT"/);
    const other = await channelWithGuide();
    await refused(service.createProject({ title: 'Crossed', topic: 'x' }, 'director', { ...story, channelId: other.channel.id, channelGuideId: other.guide.id }), `Episode ${episode.id} is another channel's: a story is made in its episode's channel`);
    const v2 = await guideVersion(channel.id, 2);
    await refused(service.createProject({ title: 'Newer', topic: 'x' }, 'director', { ...story, channelGuideId: v2.id }), `Episode ${episode.id} is made with another version of the channel's guide: a story is pinned to its episode's version`);
    await refused(service.createProject({ title: 'Single', topic: 'x' }, 'director', { ...story, format: 'SINGLE_FILM' }), `Episode ${episode.id} is an anthology: a story is made in its episode's format`);
    expect(await db.project.count()).toBe(count);

    // Made as the Director makes it, it follows its format's minutes (a story of an anthology runs 4–7).
    const made2 = await service.createProject({ title: 'The Great Stink', topic: 'London, summer 1858' }, 'director', story);
    expect(made2).toMatchObject({ kind: 'EPISODE_STORY', episodeId: episode.id, channelId: channel.id, channelGuideId: guide.id, format: 'ANTHOLOGY', targetMinutesMin: 4, targetMinutesMax: 7, targetMinutesExplicit: false });
  });

  it('creates a film as before: no kind, episode or pin of its own, and its event names only its creator', async () => {
    const film = await service.createProject(tulipInput, 'test');
    expect(film).toMatchObject({ kind: 'FILM', episodeId: null, channelId: null, channelGuideId: null, format: null, archivedAt: null });
    const created = await db.projectEvent.findFirstOrThrow({ where: { projectId: film.id, type: 'PROJECT_CREATED' } });
    expect(created.message).toBe('Project "Tulip Mania" created');
    expect(created.data).toEqual({ actor: 'test' });
    expect(await db.projectEvent.count({ where: { projectId: film.id } })).toBe(1);
  });

  it("writes a frame script from IDEA for the episode's current running order, which the episode writer reads", async () => {
    const { episode, frame } = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    const { projects, runner, received } = frameWorker();
    const job = await projects.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 1, notes: 'Keep the intro under twenty seconds' }, 'director');

    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_DRAFT', phaseSeq: 1 });
    expect(await lastStatusChange(frame.id)).toMatchObject({ from: 'IDEA', to: 'SCRIPT_DRAFT', kind: 'START', actor: 'director', reason: "Writing the episode's frame script for running order v1" });
    expect(job).toMatchObject({ type: 'SCRIPT', status: 'QUEUED', phaseSeq: 1 });
    expect(job.input).toEqual({ episodeFrame: { episodeId: episode.id, orderVersion: 1 }, notes: 'Keep the intro under twenty seconds' });
    // The script stage's own contract reads it (the interface with the episode writer).
    const parsed = ScriptJobInput.parse(job.input);
    expect(parsed.episodeFrame).toEqual({ episodeId: episode.id, orderVersion: 1 });
    expect(parsed.revise).toBeUndefined();

    expect(await runner.drain()).toBe(1);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_REVIEW' });
    expect(received.map((r) => r.episodeFrame)).toEqual([{ episodeId: episode.id, orderVersion: 1 }]);
    const script = await db.script.findUniqueOrThrow({ where: { projectId_version: { projectId: frame.id, version: 1 } }, include: { scenes: { orderBy: { sortOrder: 'asc' } } } });
    expect(script).toMatchObject({ status: 'IN_REVIEW', storyId: null, content: { episode: { episodeId: episode.id, orderVersion: 1 } } });
    expect(script.scenes.map((s) => [s.sequenceNumber, s.sceneKey])).toEqual(PARTS.map((key, i) => [i + 1, key]));
  });

  it('revises a frame script by section number, for the running order its base version was written for', async () => {
    const { episode, frame } = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    const { projects, runner, received } = frameWorker();
    await projects.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 1 }, 'director');
    await runner.drain();

    await expect(projects.reviseScript(frame.id, { baseVersion: 1, sections: [9], brief: BRIEF }, 'judge')).rejects.toThrow(new ConflictError('Script v1 has no section 9'));
    // The SCRIPT gate's send-back: sections by number, no architecture, the base version's episode and order.
    const job = await projects.reviseScript(frame.id, { baseVersion: 1, sections: [5, 3, 3], brief: BRIEF }, 'judge');
    expect(job.input).toEqual({ notes: BRIEF, revise: { baseVersion: 1, sections: [3, 5] }, episodeFrame: { episodeId: episode.id, orderVersion: 1 } });
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_DRAFT', phaseSeq: 3 }); // START, COMPLETE, then the send-back
    expect(await lastStatusChange(frame.id)).toMatchObject({ from: 'SCRIPT_REVIEW', to: 'SCRIPT_DRAFT', kind: 'REJECT' });
    const requested = await db.projectEvent.findFirstOrThrow({ where: { projectId: frame.id, type: 'SCRIPT_REVISION_REQUESTED' } });
    expect(requested.message).toBe(`Sections 3, 5 of v1 to be rewritten: ${BRIEF}`);

    expect(await runner.drain()).toBe(1);
    expect(received[1]).toMatchObject({ notes: BRIEF, revise: { baseVersion: 1, sections: [3, 5] }, episodeFrame: { episodeId: episode.id, orderVersion: 1 } });
    const [v1, v2] = [await partTexts(frame.id, 1), await partTexts(frame.id, 2)];
    for (const seq of PARTS.map((_, i) => i + 1)) {
      if (seq === 3 || seq === 5) expect(v2.get(seq)).not.toBe(v1.get(seq));
      else expect(v2.get(seq)).toBe(v1.get(seq));
    }

    // A new running order: a revision would keep parts that bridge the old order's stories, so the frame is written again.
    await db.episode.update({ where: { id: episode.id }, data: { orderVersion: 2 } });
    await expect(projects.reviseScript(frame.id, { baseVersion: 2, sections: [4], brief: BRIEF }, 'director')).rejects.toThrow(
      new ConflictError("Script v2 was written for running order v1, and the episode's running order is now v2: write the frame's script again for it (a revision rewrites only some of its parts)"),
    );
    await expect(projects.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 1 }, 'director')).rejects.toThrow(
      new ConflictError("Running order v1 is not the episode's current one (v2): the frame script is written for the current running order"),
    );
    const again = await projects.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 2 }, 'director');
    expect(again.input).toEqual({ episodeFrame: { episodeId: episode.id, orderVersion: 2 } });
  });

  it('fact-checks a frame script alone, over every part, for the running order its version was written for', async () => {
    const { episode, frame } = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    const { projects, runner, received } = frameWorker();
    await projects.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 1 }, 'director');
    await runner.drain();

    // The episode writer's fact check alone: no sections named, the version's episode and order.
    const job = await projects.factCheckScript(frame.id, { baseVersion: 1 }, 'director');
    expect(job.input).toEqual({ revise: { baseVersion: 1, sections: [], factCheck: true }, episodeFrame: { episodeId: episode.id, orderVersion: 1 } });
    expect(ScriptJobInput.parse(job.input).revise).toMatchObject({ baseVersion: 1, sections: [], factCheck: true, refine: false, narration: false });
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_DRAFT' });
    const requested = await db.projectEvent.findFirstOrThrow({ where: { projectId: frame.id, type: 'SCRIPT_REVISION_REQUESTED' } });
    expect(requested).toMatchObject({ message: 'v1 to be fact-checked again as it stands', data: { actor: 'director', baseVersion: 1, kind: 'FACT_CHECK' } });
    expect(await runner.drain()).toBe(1);
    expect(received[1]).toMatchObject({ revise: { baseVersion: 1, sections: [], factCheck: true }, episodeFrame: { episodeId: episode.id, orderVersion: 1 } });

    // A version that names no running order, and one written for an order that is no longer the episode's: refused, nothing queued.
    const jobs = await db.job.count({ where: { projectId: frame.id } });
    await db.script.update({ where: { projectId_version: { projectId: frame.id, version: 1 } }, data: { content: json({}) } });
    await expect(projects.factCheckScript(frame.id, { baseVersion: 1 }, 'director')).rejects.toThrow(
      new ConflictError("Script v1 names no episode running order it was written for: write the frame's script again"),
    );
    await db.episode.update({ where: { id: episode.id }, data: { orderVersion: 2 } });
    await expect(projects.factCheckScript(frame.id, { baseVersion: 2 }, 'director')).rejects.toThrow(
      new ConflictError("Script v2 was written for running order v1, and the episode's running order is now v2: write the frame's script again for it (a fact check checks a version as it stands)"),
    );
    expect(await db.job.count({ where: { projectId: frame.id } })).toBe(jobs);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_REVIEW' });
  });

  it("rewrites a frame's words after their narration: a revision from VOICE_COMPLETE rewinds it to the script phase", async () => {
    const { episode, frame } = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    const { projects, runner } = frameWorker();
    await projects.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 1 }, 'director');
    await runner.drain();
    await projects.recordApproval(frame.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'judge');
    await projects.enqueueJob(frame.id, { type: 'VOICE' }, 'autopilot');
    expect(await runner.drain()).toBe(1);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'VOICE_REVIEW' });
    // Only once the narration is complete: not while it is reviewed.
    await expect(projects.reviseScript(frame.id, { baseVersion: 1, sections: [4], brief: BRIEF }, 'director')).rejects.toThrow(
      new ConflictError("An episode's frame script is written from IDEA, again in the script phase, or after its narration is complete (the project is VOICE_REVIEW)"),
    );
    await projects.recordApproval(frame.id, { gate: 'VOICE', decision: 'APPROVED' }, 'autopilot');
    const complete = await projectOf(frame.id);
    expect(complete.status).toBe('VOICE_COMPLETE');

    // The word-fix route (§9.5): the named sections, from VOICE_COMPLETE.
    const job = await projects.reviseScript(frame.id, { baseVersion: 1, sections: [4], brief: BRIEF }, 'director');
    expect(job.input).toEqual({ notes: BRIEF, revise: { baseVersion: 1, sections: [4] }, episodeFrame: { episodeId: episode.id, orderVersion: 1 } });
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_DRAFT', phaseSeq: complete.phaseSeq + 1 });
    expect(await lastStatusChange(frame.id)).toMatchObject({ from: 'VOICE_COMPLETE', to: 'SCRIPT_DRAFT', kind: 'REWIND', reason: 'Revising script v1' });
    expect(await runner.drain()).toBe(1);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_REVIEW' });
    expect(await db.script.findFirstOrThrow({ where: { projectId: frame.id, status: 'IN_REVIEW' }, select: { version: true } })).toEqual({ version: 2 });

    // A film's script is not rewritten from VOICE_COMPLETE: it is rewound first, as before.
    const film = await service.createProject(tulipInput, 'test');
    await db.project.update({ where: { id: film.id }, data: { status: 'VOICE_COMPLETE', phaseSeq: 9 } });
    await expect(service.reviseScript(film.id, { baseVersion: 1, sections: [1], brief: BRIEF }, 'test')).rejects.toThrow(
      new ConflictError('A script can be written once the story architecture is approved (the project is VOICE_COMPLETE)'),
    );
  });

  it("refuses the film's script requests for a frame, and a frame script for anything but its own episode's current order", async () => {
    const { episode, frame } = await episodeWithFrame();
    const other = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    const film = await service.createProject(tulipInput, 'test');
    const story = await service.createProject({ title: 'The Great Stink', topic: 'London, summer 1858' }, 'director', storyOf(episode));
    const ref = { episodeId: episode.id, orderVersion: 1 };

    await expect(service.generateFrameScript(film.id, ref, 'director')).rejects.toThrow(
      new ConflictError("Only an episode's frame project has its script written from the episode's running order: this project is a film, whose script is written from its approved story architecture"),
    );
    await expect(service.generateFrameScript(story.id, ref, 'director')).rejects.toThrow(/this project is one of an episode's stories, written like a film/);
    await expect(service.generateScript(frame.id, {}, 'director')).rejects.toThrow(
      new ConflictError("A frame project's script is written by the episode writer from its episode's running order: a draft from an approved story architecture is for films"),
    );
    await expect(service.refineScript(frame.id, { baseVersion: 1 }, 'director')).rejects.toThrow(new ConflictError("A frame project's script is written by the episode writer: refine is for films"));
    await expect(service.narrateScript(frame.id, { baseVersion: 1 }, 'director')).rejects.toThrow(new ConflictError("A frame project's script is written by the episode writer: the Human Narration Pass is for films"));
    // A frame's version is fact-checked alone by the episode writer (it has none yet).
    await expect(service.factCheckScript(frame.id, { baseVersion: 1 }, 'director')).rejects.toBeInstanceOf(NotFoundError);

    await expect(service.generateFrameScript(frame.id, { episodeId: '01990000-0000-7000-8000-000000000000', orderVersion: 1 }, 'director')).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.generateFrameScript(frame.id, { episodeId: other.episode.id, orderVersion: 1 }, 'director')).rejects.toThrow(
      new ConflictError(`Episode ${other.episode.id} has another frame project: an episode's frame script is written on its own frame project`),
    );
    await expect(service.generateFrameScript(frame.id, ref, 'director')).rejects.toThrow(new ConflictError(`Episode ${episode.id} has no running order yet: its frame script is written for one`));
    // Order v0 is no running order: the request itself is invalid (a 400, before any check).
    const notAnOrder = await service.generateFrameScript(frame.id, { ...ref, orderVersion: 0 }, 'director').then(
      () => null,
      (e: unknown) => e as { name?: string; issues?: { path: unknown[]; code: string }[] },
    );
    expect(notAnOrder?.name).toBe('ZodError');
    expect(notAnOrder?.issues?.map((i) => [i.path, i.code])).toEqual([[['orderVersion'], 'too_small']]);
    // A frame never researches: its IDEA starts its script, and only by the frame's own requests (never a bare SCRIPT job).
    await refused(service.enqueueJob(frame.id, { type: 'RESEARCH' }, 'director'), notOnFrame('RESEARCH'));
    await refused(service.enqueueJob(frame.id, { type: 'SCRIPT', input: {} }, 'someone'), BARE_FRAME_SCRIPT);
    // An archived frame (its episode denied) is never written again.
    await db.episode.update({ where: { id: episode.id }, data: { orderVersion: 1 } });
    await db.project.update({ where: { id: frame.id }, data: { archivedAt: new Date() } });
    await refused(service.generateFrameScript(frame.id, ref, 'director'), /is archived \(its episode was denied, rejected or cancelled\)/);

    expect(await projectOf(frame.id)).toMatchObject({ status: 'IDEA', phaseSeq: 0 });
    expect(await db.job.count()).toBe(0);
  });

  it("writes an episode's story like a film, and a film as before", async () => {
    const { episode } = await episodeWithFrame();
    const film = await service.createProject(tulipInput, 'test');
    const story = await service.createProject({ title: 'The Great Stink', topic: 'London, summer 1858' }, 'director', storyOf(episode));
    for (const p of [film, story]) {
      await expect(service.generateScript(p.id, {}, 'test')).rejects.toThrow(new ConflictError('A script can be written once the story architecture is approved (the project is IDEA)'));
      await expect(service.reviseScript(p.id, { baseVersion: 1, brief: BRIEF }, 'test')).rejects.toThrow(new ConflictError('A script can be written once the story architecture is approved (the project is IDEA)'));
      await expect(service.enqueueJob(p.id, { type: 'SCRIPT' }, 'test')).rejects.toThrow(new ConflictError('SCRIPT jobs run in SCRIPT_DRAFT; the project is in IDEA'));
      await expect(service.generateFrameScript(p.id, { episodeId: episode.id, orderVersion: 1 }, 'test')).rejects.toBeInstanceOf(ConflictError);

      // From an approved architecture: the script phase starts, and the job names no episode.
      await db.project.update({ where: { id: p.id }, data: { status: 'STORY_APPROVED', phaseSeq: 4 } });
      await db.storyArchitecture.create({ data: { projectId: p.id, version: 1, engineVersion: 2, status: 'APPROVED', content: {} } });
      const job = await service.generateScript(p.id, { notes: 'Open on the river' }, 'test');
      expect(job.input).toEqual({ notes: 'Open on the river' });
      expect(await projectOf(p.id)).toMatchObject({ status: 'SCRIPT_DRAFT', phaseSeq: 5 });
      expect(await lastStatusChange(p.id)).toMatchObject({ from: 'STORY_APPROVED', to: 'SCRIPT_DRAFT', kind: 'START' });
    }
  });

  it('stops a frame at VOICE_COMPLETE: no storyboard, preview or animation, and no way back into research or story', async () => {
    const { frame, projects } = await narratedFrame();
    // Its pictures are the episode's own jobs: visual planning, a preview and an animated render are refused, by every route.
    await refused(projects.enqueueJob(frame.id, { type: 'VISUAL_PLAN' }, 'someone'), notOnFrame('VISUAL_PLAN'));
    await refused(projects.storyboardJob(frame.id, 'someone', 'Plan the storyboard', unprepared), notOnFrame('VISUAL_PLAN'));
    await refused(projects.storyboardPreview(frame.id, 'someone', 'Preview the narration', unprepared), notOnFrame('STORYBOARD_PREVIEW'));
    await refused(projects.enqueueJob(frame.id, { type: 'STORYBOARD_PREVIEW' }, 'someone'), notOnFrame('STORYBOARD_PREVIEW'));
    await refused(projects.animationRenderJob(frame.id, 'someone', 'Render the storyboard', unprepared), notOnFrame('ANIMATION_RENDER'));
    // Nor is it rewound or restarted into research or story, or its script written as a bare job.
    for (const to of ['RESEARCHING', 'RESEARCH_COMPLETE', 'STORY_MINING', 'STORY_APPROVED'] as const) {
      await refused(projects.rewind(frame.id, { to, reason: 'someone rewinds the frame' }, 'someone'), `An episode's frame project has no research, story or storyboard of its own: it is rewound only to IDEA or within its script and narration, not to ${to}`);
    }
    await refused(projects.restartPhase(frame.id, 'STORY_MINING', {}, 'someone', 'Another mining pass'), notOnFrame('STORY_MINING'));
    await refused(projects.restartPhase(frame.id, 'RESEARCH', {}, 'someone', 'Research it again'), notOnFrame('RESEARCH'));
    await refused(projects.enqueueJob(frame.id, { type: 'RESEARCH' }, 'someone'), notOnFrame('RESEARCH'));
    await refused(projects.reviseArchitecture(frame.id, { baseVersion: 1, brief: BRIEF, aspects: ['STRUCTURE'] }, 'someone'), notOnFrame('STORY_ARCHITECTURE'));
    await refused(projects.exploreAngles(frame.id, { count: 2 }, 'someone'), notOnFrame('STORY_ANGLES'));
    await refused(projects.restartPhase(frame.id, 'SCRIPT', {}, 'someone', 'Write it again'), BARE_FRAME_SCRIPT);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'VOICE_COMPLETE', phaseSeq: frame.phaseSeq });
    expect((await db.job.findMany({ where: { projectId: frame.id }, select: { type: true } })).map((j) => j.type).sort()).toEqual(['SCRIPT', 'VOICE']);

    // Within its script and narration it is rewound as a film is.
    expect(await projects.rewind(frame.id, { to: 'SCRIPT_APPROVED', reason: 'Narrate it again' }, 'director')).toMatchObject({ status: 'SCRIPT_APPROVED', phaseSeq: frame.phaseSeq + 1 });
  });

  it("retries a failed frame script only for the episode's current running order; asked for again, it recovers or rewinds", async () => {
    const { episode, frame } = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    const { projects, runner, received } = frameWorker({ failures: 2 });
    const ref = { episodeId: episode.id, orderVersion: 1 };
    const first = await projects.generateFrameScript(frame.id, ref, 'director');
    expect(await runner.drain()).toBe(1);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', phaseSeq: 1 });

    // While its order is current, the failed job runs again as it was (recovering the phase).
    const second = await projects.retryJob(first.id, 'director');
    expect(second.input).toEqual({ episodeFrame: ref });
    expect(await lastStatusChange(frame.id)).toMatchObject({ from: 'FAILED', to: 'SCRIPT_DRAFT', kind: 'RECOVER' });
    expect(await runner.drain()).toBe(1);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', phaseSeq: 1 });

    // A new running order: the failed job's order is not run again; asked for again, the frame script recovers the phase.
    await db.episode.update({ where: { id: episode.id }, data: { orderVersion: 2 } });
    await refused(projects.retryJob(second.id, 'director'), `SCRIPT job ${second.id} was for running order v1, and the episode's running order is now v2: ask for the frame script again for it instead of retrying`);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'FAILED' });
    const recovered = await projects.generateFrameScript(frame.id, { ...ref, orderVersion: 2 }, 'director');
    expect(recovered.input).toEqual({ episodeFrame: { ...ref, orderVersion: 2 } });
    expect(await lastStatusChange(frame.id)).toMatchObject({ from: 'FAILED', to: 'SCRIPT_DRAFT', kind: 'RECOVER' });
    expect(await runner.drain()).toBe(1);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_REVIEW', phaseSeq: 2 });

    // Approved, it is written again by asking again: a rewind from SCRIPT_APPROVED (every version kept).
    await projects.recordApproval(frame.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'judge');
    const approved = await projectOf(frame.id);
    expect(approved.status).toBe('SCRIPT_APPROVED');
    await projects.generateFrameScript(frame.id, { ...ref, orderVersion: 2, notes: 'A warmer conclusion' }, 'director');
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_DRAFT', phaseSeq: approved.phaseSeq + 1 });
    expect(await lastStatusChange(frame.id)).toMatchObject({ from: 'SCRIPT_APPROVED', to: 'SCRIPT_DRAFT', kind: 'REWIND' });
    expect(await runner.drain()).toBe(1);
    expect(await db.script.findMany({ where: { projectId: frame.id }, orderBy: { version: 'asc' }, select: { version: true, status: true } })).toEqual([
      { version: 1, status: 'APPROVED' },
      { version: 2, status: 'IN_REVIEW' },
    ]);
    expect(received.map((r) => [r.episodeFrame?.orderVersion, r.notes])).toEqual([[1, undefined], [1, undefined], [2, undefined], [2, 'A warmer conclusion']]);
  });

  it('fails a frame SCRIPT job that names no running order at the writer, and never retries it', async () => {
    const { episode, frame } = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    const { projects, runner } = frameWorker();
    // A job that lost its running order (written by hand here: no request queues one).
    const job = await projects.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 1 }, 'director');
    await db.job.update({ where: { id: job.id }, data: { input: {} } });
    expect(await runner.drain()).toBe(1);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'FAILED', error: expect.stringContaining("A frame project's SCRIPT job names its episode and running order") });
    expect(await projectOf(frame.id)).toMatchObject({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT' });
    await refused(projects.retryJob(job.id, 'director'), `SCRIPT job ${job.id} names no running order of the episode: ask for the frame script again (generateFrameScript)`);
    // Asked for again, it recovers.
    await projects.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 1 }, 'director');
    expect(await runner.drain()).toBe(1);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'SCRIPT_REVIEW' });
  });

  it('starts nothing on an archived frame, and rewinds it nowhere', async () => {
    const { episode, frame } = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    const { projects, runner } = frameWorker();
    const ref = { episodeId: episode.id, orderVersion: 1 };
    await projects.generateFrameScript(frame.id, ref, 'director');
    await runner.drain();
    // A revision queued, then cancelled by a rewind (a job a retry would run again), and the script written again.
    const revision = await projects.reviseScript(frame.id, { baseVersion: 1, sections: [2], brief: BRIEF }, 'judge');
    await projects.rewind(frame.id, { to: 'IDEA', reason: 'Start the frame over' }, 'director');
    expect(await db.job.findUniqueOrThrow({ where: { id: revision.id } })).toMatchObject({ status: 'CANCELLED' });
    await projects.generateFrameScript(frame.id, ref, 'director');
    await runner.drain();

    // Its episode is cancelled: the frame is archived, and every request that would start work on it or move it back is refused.
    await db.project.update({ where: { id: frame.id }, data: { archivedAt: new Date() } });
    const before = await projectOf(frame.id);
    expect(before.status).toBe('SCRIPT_REVIEW');
    const archived = `Frame project ${frame.slug} is archived (its episode was denied, rejected or cancelled): nothing is started on it or rewound again`;
    await refused(projects.generateFrameScript(frame.id, ref, 'director'), archived);
    await refused(projects.reviseScript(frame.id, { baseVersion: 2, sections: [2], brief: BRIEF }, 'judge'), archived);
    await refused(projects.retryJob(revision.id, 'director'), archived);
    await refused(projects.enqueueJob(frame.id, { type: 'VOICE' }, 'autopilot'), archived);
    await refused(projects.enqueueJob(frame.id, { type: 'EPISODE_FRAME_RENDER' }, 'director'), archived);
    await refused(projects.voiceJob(frame.id, 'autopilot', 'Narrate the frame', unprepared), archived);
    await refused(projects.restartPhase(frame.id, 'SCRIPT', {}, 'director', 'Write it again'), archived);
    await refused(projects.rewind(frame.id, { to: 'IDEA', reason: 'Start over' }, 'director'), archived);
    expect(await projectOf(frame.id)).toEqual(before);
    expect(await db.job.count({ where: { projectId: frame.id, status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);
  });

  it('waits for a running order being changed, then refuses the order it replaced (the episode row is locked after the project row)', async () => {
    const { episode, frame } = await episodeWithFrame({ orderVersion: 1, status: 'PRODUCING' });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let changed!: () => void;
    const orderChanged = new Promise<void>((resolve) => (changed = resolve));
    // The Director: a new running order, then (before it commits) it looks for the frame's SCRIPT jobs.
    const director = db.$transaction(
      async (tx) => {
        await tx.episode.update({ where: { id: episode.id }, data: { orderVersion: 2 } });
        changed();
        await held;
        return tx.job.count({ where: { projectId: frame.id, type: 'SCRIPT' } });
      },
      { timeout: 20_000 },
    );
    await orderChanged;
    // The frame script for the old order is asked for while the change is open: it waits on the episode row.
    const request = service.generateFrameScript(frame.id, { episodeId: episode.id, orderVersion: 1 }, 'autopilot');
    const outcome = request.then(
      () => null,
      (e: unknown) => e,
    );
    for (let waited = 0; ; waited += 50) {
      const [row] = await db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query LIKE '%FROM episodes WHERE id = %FOR SHARE%'`;
      if (row?.n) break;
      if (waited > 5_000) throw new Error('the frame script request did not wait on the episode row');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    release();
    expect(await director).toBe(0);
    await refused(request, "Running order v1 is not the episode's current one (v2): the frame script is written for the current running order");
    expect(await outcome).toBeInstanceOf(ConflictError);
    expect(await db.job.count({ where: { projectId: frame.id } })).toBe(0);
    expect(await projectOf(frame.id)).toMatchObject({ status: 'IDEA', phaseSeq: 0 });
  });
});

describe('a render job that failed for good and the render row it left open (onJobFailed)', () => {
  it.each([
    ['its worker stopped answering', { abandoned: true }, RENDER_ABANDONED_NOTE, 'The server making this render stopped before it finished, and the render had no tries left. What it has made so far is kept. Retry it: it goes on from where it stopped.'],
    ['it ended without saying how', {}, RENDER_UNFINISHED_NOTE, 'This render stopped before it finished. What it has made so far is kept. Retry it: it goes on from where it stopped.'],
  ] as const)('closes the row saying what happened when %s, and leaves every other row as it is', async (_how, how, note, words) => {
    const p = await service.createProject(tulipInput, 'test');
    const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1 } });
    const job = await db.job.create({ data: { projectId: p.id, type: 'ANIMATION_RENDER', status: 'FAILED', phaseSeq: 0, error: 'Error: its last try failed' } });
    const other = await db.job.create({ data: { projectId: p.id, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq: 0 } });
    const row = (over: Record<string, unknown>) => db.animationRender.create({ data: { projectId: p.id, storyboardId: board.id, storyboardVersion: 1, maxCostUsd: 1, ...over } });
    const running = await row({ status: 'RUNNING', jobId: job.id });
    const waiting = await row({ status: 'QUEUED', jobId: job.id, error: 'Retrying: Error: its last try failed' });
    const closed = await row({ status: 'FAILED', jobId: job.id, error: 'closed by the render', finishedAt: new Date(0) });
    const finished = await row({ status: 'SUCCEEDED', jobId: job.id });
    const anothers = await row({ status: 'RUNNING', jobId: other.id });

    await db.$transaction((tx) => service.onJobFailed(tx, job, how));

    const of = (id: string) => db.animationRender.findUniqueOrThrow({ where: { id } });
    expect(note).toBe(words);
    for (const open of [running, waiting]) expect(await of(open.id)).toMatchObject({ status: 'FAILED', error: words, finishedAt: expect.any(Date) });
    expect(await of(closed.id)).toMatchObject({ status: 'FAILED', error: 'closed by the render', finishedAt: new Date(0) });
    expect(await of(finished.id)).toMatchObject({ status: 'SUCCEEDED', error: null });
    expect(await of(anothers.id)).toMatchObject({ status: 'RUNNING', error: null, finishedAt: null });
    // A render is a side job: the project stays where it is.
    expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('IDEA');
  });
});

describe('one render at a time, wherever it is asked for (KI-984)', () => {
  /** A project whose storyboard is approved, with a render of it that failed; and how a new one is asked for. */
  async function failedRender() {
    const p = await service.createProject(tulipInput, 'test');
    const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1, status: 'APPROVED' } });
    const project = await db.project.update({ where: { id: p.id }, data: { status: 'STORYBOARD_APPROVED' } });
    const failed = { projectId: p.id, type: 'ANIMATION_RENDER' as const, status: 'FAILED' as const, phaseSeq: project.phaseSeq, error: 'boom (test)' };
    const job = await db.job.create({ data: { ...failed, input: { renderId: board.id, storyboardId: board.id, version: 1 } } });
    const ask = (before?: (tx: Prisma.TransactionClient) => Promise<void>, prepare = async () => ({ input: { storyboardId: board.id, version: 1 } })) => service.animationRenderJob(p.id, 'owner', 'a render (test)', prepare, before);
    const count = () => db.job.count({ where: { projectId: p.id, type: 'ANIMATION_RENDER' } });
    return { p, failed, job, ask, count };
  }
  const WAIT = /^An animated render is already (queued|running) \(job .+\): wait for it to finish$/;

  it('a failed render is not tried again beside one that is queued or running; once that is done it is', async () => {
    const s = await failedRender();
    const asked = await s.ask();
    await refused(service.retryJob(s.job.id, 'owner'), WAIT);
    // Also one begun before the project moved on: its phase is another, and its rows are the same story's.
    await db.job.update({ where: { id: asked.id }, data: { status: 'RUNNING', phaseSeq: s.failed.phaseSeq - 1 } });
    await refused(service.retryJob(s.job.id, 'owner'), WAIT);
    expect(await s.count()).toBe(2);
    await db.job.update({ where: { id: asked.id }, data: { status: 'FAILED' } });
    const retried = await service.retryJob(s.job.id, 'owner');
    expect(retried).toMatchObject({ type: 'ANIMATION_RENDER', status: 'QUEUED' });
    // And the form's new render waits for that.
    await refused(s.ask(), WAIT);
    expect(await s.count()).toBe(3);
  });

  it('the failed render waits with its Retry from the tap on, not from when a worker starts it; no other render is touched', async () => {
    const s = await failedRender();
    const { storyboardId } = s.job.input as { storyboardId: string };
    const row = (over: Prisma.AnimationRenderUncheckedCreateInput | Record<string, unknown>) => db.animationRender.create({ data: { projectId: s.p.id, storyboardId, storyboardVersion: 1, maxCostUsd: 1, ...over } });
    const ended = { finishedAt: new Date(0), jobId: s.job.id };
    const failed = await row({ ...ended, status: 'FAILED', error: 'boom (test)' });
    const finished = await row({ ...ended, status: 'SUCCEEDED' });
    const another = await row({ status: 'FAILED', error: 'an older one (test)' });
    const retried = await service.retryJob(s.job.id, 'owner');
    const of = (id: string) => db.animationRender.findUniqueOrThrow({ where: { id } });
    expect(await of(failed.id)).toMatchObject({ status: 'QUEUED', jobId: retried.id, error: null, finishedAt: null });
    expect(await of(finished.id)).toMatchObject({ status: 'SUCCEEDED', jobId: s.job.id });
    expect(await of(another.id)).toMatchObject({ status: 'FAILED', error: 'an older one (test)' });
    // It fails again before its own code could say so: its row is closed by that job, as any other's is.
    await db.$transaction((tx) => service.onJobFailed(tx, retried));
    expect(await of(failed.id)).toMatchObject({ status: 'FAILED', jobId: retried.id, error: RENDER_UNFINISHED_NOTE });
  });

  it('a render whose job could not read what it was asked for keeps saying so: no Retry can help it', async () => {
    const s = await failedRender();
    const { storyboardId } = s.job.input as { storyboardId: string };
    const error = "NonRetryableError: The render job's input cannot be read: fixes.*.0: Too big (test)";
    const job = await db.job.update({ where: { id: s.job.id }, data: { error } });
    const data = { projectId: s.p.id, storyboardId, storyboardVersion: 1, maxCostUsd: 1, jobId: job.id };
    const row = await db.animationRender.create({ data });
    await db.$transaction((tx) => service.onJobFailed(tx, job));
    expect(await db.animationRender.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'FAILED', error });
  });

  it('what goes with a render is done first, in its transaction: kept with it, and undone where it is refused', async () => {
    const s = await failedRender();
    const gives = (note: string) => async (tx: Prisma.TransactionClient) => void (await tx.project.update({ where: { id: s.p.id }, data: { description: note } }));
    await expect(s.ask(gives('given up'), async () => Promise.reject(new ConflictError('not now (test)')))).rejects.toThrow('not now (test)');
    expect((await db.project.findUniqueOrThrow({ where: { id: s.p.id } })).description).not.toBe('given up');
    await s.ask(gives('given up'));
    expect((await db.project.findUniqueOrThrow({ where: { id: s.p.id } })).description).toBe('given up');
    // Refused by the first step, nothing is asked for.
    await db.job.updateMany({ where: { projectId: s.p.id }, data: { status: 'FAILED' } });
    await refused(s.ask(async () => Promise.reject(new ConflictError('the episode is finished (test)'))), 'the episode is finished (test)');
    expect(await s.count()).toBe(2);
  });
});
