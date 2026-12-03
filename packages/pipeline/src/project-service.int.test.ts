import { ScriptJobInput, historyEconomicsGuide } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { ConflictError, NonRetryableError, NotFoundError } from './errors.ts';
import type { StageHandler } from './handlers.ts';
import { ProjectService, slugify } from './project-service.ts';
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

let channels = 0;
async function channelWithGuide() {
  channels += 1;
  const channel = await db.channel.create({ data: { slug: `say-what-${channels}`, name: `Say What? ${channels}`, niche: null } });
  const guide = await db.channelStyleGuide.create({
    data: { channelId: channel.id, version: 1, visualStyle: json(guideContent.visualStyle), captionStyle: json(guideContent.captionStyle), musicTone: json(guideContent.musicTone), pacing: json(guideContent.pacing), rules: json(guideContent.rules) },
  });
  return { channel, guide };
}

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
 * names and copying the others unchanged. It keeps every input it was given.
 */
function episodeWriter(received: ScriptJobInput[]): StageHandler {
  return {
    type: 'SCRIPT',
    mock: true,
    async run(ctx) {
      const input = ScriptJobInput.parse(ctx.job.input ?? {});
      received.push(input);
      const frame = input.episodeFrame;
      if (!frame) throw new NonRetryableError("A frame project's SCRIPT job names its episode and running order");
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

/** A worker whose SCRIPT stage is the scripted episode writer; every other stage is a mock. */
function frameWorker() {
  const received: ScriptJobInput[] = [];
  const projects = new ProjectService({ db });
  const runner = new JobRunner({ db, queue: new PostgresJobQueue(db), projects, handlers: { ...createMockStageHandlers(), SCRIPT: episodeWriter(received) }, providers: createProviders(ALL_MOCK), retryBaseDelayMs: 0 });
  return { projects, runner, received };
}

const projectOf = (id: string) => db.project.findUniqueOrThrow({ where: { id } });
const lastStatusChange = async (projectId: string) => (await db.projectEvent.findFirstOrThrow({ where: { projectId, type: 'STATUS_CHANGED' }, orderBy: { createdAt: 'desc' } })).data;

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
    expect(frame).toMatchObject({ kind: 'EPISODE_FRAME', episodeId: null, status: 'IDEA', phaseSeq: 0, targetMinutesExplicit: false, ...pin });
    expect(await projectOf(frame.id)).toMatchObject({ kind: 'EPISODE_FRAME', episodeId: episode.id, archivedAt: null, ...pin });
    expect(await db.languageVersion.findMany({ where: { projectId: frame.id }, select: { language: true, status: true } })).toEqual([{ language: 'en', status: 'IN_PRODUCTION' }]);
    const created = await db.projectEvent.findFirstOrThrow({ where: { projectId: frame.id, type: 'PROJECT_CREATED' } });
    expect(created.message).toBe(`Project "Episode (pitching)" created as an episode's frame project`);
    expect(created.data).toEqual({ actor: 'director', kind: 'EPISODE_FRAME', ...pin });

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
    await expect(service.createProject(FRAME_INPUT, 'director', { kind: 'EPISODE_FRAME', channelId: channel.id, format: 'ANTHOLOGY' })).rejects.toThrow(/name both the channel and the version/);
    await expect(service.createProject(FRAME_INPUT, 'director', { channelId: channel.id, channelGuideId: '01990000-0000-7000-8000-000000000000' })).rejects.toBeInstanceOf(NotFoundError);
    const binding = new ProjectService({ db, bindChannel: async () => null });
    await expect(binding.createProject({ ...FRAME_INPUT, channel: channel.slug }, 'director', { channelId: channel.id, channelGuideId: guide.id })).rejects.toThrow(/either by its request or pinned by its creator, not both/);
    expect(await db.project.count()).toBe(0);
  });

  it('creates a film as before: no kind, episode or pin of its own, and its event names only its creator', async () => {
    const film = await service.createProject(tulipInput, 'test');
    expect(film).toMatchObject({ kind: 'FILM', episodeId: null, channelId: null, channelGuideId: null, format: null, archivedAt: null });
    const created = await db.projectEvent.findFirstOrThrow({ where: { projectId: film.id, type: 'PROJECT_CREATED' } });
    expect(created.message).toBe('Project "Tulip Mania" created');
    expect(created.data).toEqual({ actor: 'test' });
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
    const story = await service.createProject({ title: 'The Great Stink', topic: 'London, summer 1858' }, 'director', { kind: 'EPISODE_STORY', episodeId: episode.id });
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
    await expect(service.factCheckScript(frame.id, { baseVersion: 1 }, 'director')).rejects.toThrow(/a fact check on its own is for films/);

    await expect(service.generateFrameScript(frame.id, { episodeId: '01990000-0000-7000-8000-000000000000', orderVersion: 1 }, 'director')).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.generateFrameScript(frame.id, { episodeId: other.episode.id, orderVersion: 1 }, 'director')).rejects.toThrow(
      new ConflictError(`Episode ${other.episode.id} has another frame project: an episode's frame script is written on its own frame project`),
    );
    await expect(service.generateFrameScript(frame.id, ref, 'director')).rejects.toThrow(new ConflictError(`Episode ${episode.id} has no running order yet: its frame script is written for one`));
    await expect(service.generateFrameScript(frame.id, { ...ref, orderVersion: 0 }, 'director')).rejects.toThrow(); // not a running order
    // A frame never researches: its IDEA starts its script.
    await expect(service.enqueueJob(frame.id, { type: 'RESEARCH' }, 'director')).rejects.toThrow(
      new ConflictError("An episode's frame project starts with its script (SCRIPT_DRAFT): RESEARCH jobs run in RESEARCHING; the project is in IDEA"),
    );
    // An archived frame (its episode denied) is never written again.
    await db.episode.update({ where: { id: episode.id }, data: { orderVersion: 1 } });
    await db.project.update({ where: { id: frame.id }, data: { archivedAt: new Date() } });
    await expect(service.generateFrameScript(frame.id, ref, 'director')).rejects.toThrow(/is archived \(its episode was denied, rejected or cancelled\)/);

    expect(await projectOf(frame.id)).toMatchObject({ status: 'IDEA', phaseSeq: 0 });
    expect(await db.job.count()).toBe(0);
  });

  it("writes an episode's story like a film, and a film as before", async () => {
    const { episode } = await episodeWithFrame();
    const film = await service.createProject(tulipInput, 'test');
    const story = await service.createProject({ title: 'The Great Stink', topic: 'London, summer 1858' }, 'director', { kind: 'EPISODE_STORY', episodeId: episode.id });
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
});
