import { SampleService, SoundPreviewService, addReviewNote } from '@docengine/animation';
import { SampleNoteInput, WHY_CHIPS, type DecisionRef } from '@docengine/core';
import { NotFoundError, captureFact, primaryDecision } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { CostumePreviewService } from '../costume-preview.ts';
import { ThumbnailPreviewService } from '../thumbnail-preview.ts';
import { TitlePreviewService } from '../title-preview.ts';

/**
 * A channel's sample (modules/animation/src/sample): about 30 seconds of the
 * channel's output made by the production render, from its channel page.
 * Authenticated like every /api route (auth.ts).
 *
 *   GET  /api/channels/:ref/sample   → 200 SampleView: the cap ({ defaultUsd, maxUsd }), the estimate by provider,
 *                                      why a tap would be refused now (`refused`), the MOCK providers, and the latest
 *                                      sample (null: none yet): its status (QUEUED, RUNNING, DONE, FAILED), progress
 *                                      line, spend, and its result (the video at /api/media/:assetId, streamed with
 *                                      byte ranges; the look scores, the narrator's coverage, the music, the
 *                                      captions, the checks) or its failure in plain words
 *   POST /api/channels/:ref/sample   { maxCostUsd? } (default $3, at most ANIMATION_MAX_COST_USD) → 202 SampleView
 *                                      400 CAP_ABOVE_LIMIT: a cap above ANIMATION_MAX_COST_USD
 *                                      409 SAMPLE_RUNNING / RENDER_RUNNING: a sample, or an ANIMATION_RENDER,
 *                                      EPISODE_FRAME_RENDER or EPISODE_ASSEMBLE job, is queued or running
 *                                      409 OVER_CAP / CONFLICT: the estimate passes the cap or cannot be priced; the
 *                                      channel is paused or archived; no voice; the narrator's files await approval
 *
 * The sample runs on the job runner (the worker) as an ANIMATION_RENDER job.
 * In split mode only another sample blocks it. An offline preview worker
 * refuses new requests, and the production worker cannot pick them up.
 *
 * The title intro preview (SW-033, title-preview.ts): the title flash of a typed title or a topic idea, with the real
 * voice and the channel library's people and props, on its own cap of US$0.50.
 *
 *   GET  /api/channels/:ref/title-preview[?title=…] → 200 TitlePreviewView: the cap, the estimate for the title (or
 *                                      a nominal one), the channel's topic ideas, the library's people and props, why
 *                                      a tap would be refused now, and the latest preview (its video when DONE)
 *   POST /api/channels/:ref/title-preview  { title, maxCostUsd? } → 202 TitlePreviewView
 *                                      400 BAD_TITLE (empty, longer than 80 characters) / CAP_ABOVE_LIMIT
 *                                      409 PREVIEW_RUNNING / SAMPLE_RUNNING / RENDER_RUNNING / OVER_CAP / CONFLICT
 *
 * It runs on the job runner as an EPISODE_FRAME_RENDER job of the sample project (only where the episode stages run).
 *
 * The sound preview (SOUND-3, modules/animation/src/sample/sound-preview.ts): the newest sample's narration and staging
 * mixed again with real sound effects (production's path and cache) and the channel library's music, on its own cap of
 * US$0.50, with the cue list (each effect, its time, its words, its level against the voice).
 *
 *   GET  /api/channels/:ref/sound-preview → 200 SoundPreviewView: the cap, the sample it would remix, the cue list it
 *                                      would play, the estimate (every planned sound made now), why a tap would be
 *                                      refused now, and the latest preview (its audio at /api/media/:assetId when DONE)
 *   POST /api/channels/:ref/sound-preview  { maxCostUsd? } → 202 SoundPreviewView
 *                                      400 CAP_ABOVE_LIMIT
 *                                      409 NO_SAMPLE / PREVIEW_RUNNING / SAMPLE_RUNNING / RENDER_RUNNING / OVER_CAP / CONFLICT
 *
 * It runs on the job runner as an ANIMATION_RENDER job of the sample project (input `soundPreview`).
 *
 * The owner's word on a finished sample (docs/design/LEARNING_LOOP.md §3.4, §5.3): the sample's "Why?" row.
 *
 *   POST /api/channels/:ref/sample/notes  { sampleId, tags?, reason? } → 201 { noteId, ownerDecision }: a review note
 *                                      on the sample (target kind `sample`), recorded as the owner's NOTE with its chips
 *                                      404: no such sample of the channel
 */

const ChannelParams = z.object({ ref: z.string().min(1).max(200) });
const PreviewQuery = z.object({ title: z.string().max(200).optional() });

export async function sampleRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const samples = new SampleService({
    db: c.db,
    projects: c.projects,
    providers: c.providers,
    ceilingUsd: c.env.ANIMATION_MAX_COST_USD,
    realStage: c.realStages.includes('ANIMATION_RENDER'),
    dedicatedPreview: c.env.WORKER_LANE === 'production',
    aiModel: c.env.ANIMATION_MODEL ?? c.env.AI_MODEL,
    maxAttempts: c.env.JOB_MAX_ATTEMPTS,
    ...(c.env.ANIMATION_QA_MODEL ? { qaModel: c.env.ANIMATION_QA_MODEL } : {}),
    directReview: c.env.ANIMATION_DIRECTOR_REVIEW === 'on',
  });

  const previews = new TitlePreviewService({ db: c.db, projects: c.projects, providers: c.providers, realStage: c.realStages.includes('EPISODE_FRAME_RENDER'), maxAttempts: c.env.JOB_MAX_ATTEMPTS });

  app.get('/api/channels/:ref/sample', async (req) => samples.view(ChannelParams.parse(req.params).ref));

  const sound = new SoundPreviewService({ db: c.db, projects: c.projects, providers: c.providers, realStage: c.realStages.includes('ANIMATION_RENDER'), maxAttempts: c.env.JOB_MAX_ATTEMPTS });

  app.get('/api/channels/:ref/sound-preview', async (req) => sound.view(ChannelParams.parse(req.params).ref));

  app.post('/api/channels/:ref/sound-preview', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const view = await sound.start(ref, req.body ?? {}, actor);
    req.log.info({ channel: view.channel.slug, previewId: view.preview?.id, estimateUsd: view.preview?.estimateUsd, actor }, 'sound preview started');
    return reply.code(202).send(view);
  });

  app.get('/api/channels/:ref/title-preview', async (req) => previews.view(ChannelParams.parse(req.params).ref, PreviewQuery.parse(req.query ?? {}).title));

  app.post('/api/channels/:ref/title-preview', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const view = await previews.start(ref, req.body ?? {}, actor);
    req.log.info({ channel: view.channel.slug, previewId: view.preview?.id, estimateUsd: view.preview?.estimateUsd, actor }, 'title intro preview started');
    return reply.code(202).send(view);
  });

  // The thumbnail preview (THUMB-1, SW-035; thumbnail-preview.ts): both new styles for the sample's story or a topic,
  // one painting capped at $0.30 and recorded on the sample project's ledger, drawn while the request waits.
  //   GET  /api/channels/:ref/thumbnail-preview → 200 ThumbnailPreviewView
  //   POST /api/channels/:ref/thumbnail-preview { topic?, words?, bigWords?, costume?, maxCostUsd? } → 200 ThumbnailPreviewView
  //   (400: words of the wrong count, a cap above $0.30; 409 in plain words: refused, see the service)
  const thumbnails = new ThumbnailPreviewService({ db: c.db, projects: c.projects, providers: c.providers });

  app.get('/api/channels/:ref/thumbnail-preview', async (req) => thumbnails.view(ChannelParams.parse(req.params).ref));

  app.post('/api/channels/:ref/thumbnail-preview', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const view = await thumbnails.start(ref, req.body ?? {}, actor);
    req.log.info({ channel: view.channel.slug, previewId: view.preview?.id, spentUsd: view.preview?.spentUsd, actor }, 'thumbnail preview drawn');
    return reply.code(200).send(view);
  });

  app.post('/api/channels/:ref/sample/notes', async (req, reply): Promise<{ noteId: string; ownerDecision: DecisionRef | null } | undefined> => {
    const { ref } = ChannelParams.parse(req.params);
    const input = SampleNoteInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const job = await c.db.job.findUnique({ where: { id: input.sampleId }, select: { type: true, projectId: true, project: { select: { channel: { select: { id: true, slug: true } } } } } });
    const channel = job?.project.channel;
    if (!job || job.type !== 'ANIMATION_RENDER' || !channel || (channel.slug !== ref && channel.id !== ref)) throw new NotFoundError('Sample', input.sampleId);
    const tags = input.tags ?? [];
    const words = [tags.map((t) => WHY_CHIPS[t].label).join('; '), input.reason ?? ''].filter(Boolean).join('. ');
    const note = await addReviewNote(c.db, channel.id, { target: { kind: 'sample', ref: input.sampleId }, text: words, projectId: job.projectId }, actor, { capture: false });
    const captured = await captureFact(c.db, { note: note.id }, { live: true, logger: req.log, reason: { text: input.reason ?? null, tags } });
    req.log.info({ channel: channel.slug, sampleId: input.sampleId, noteId: note.id, tags, words: !!input.reason, actor }, 'a note on the sample');
    return reply.code(201).send({ noteId: note.id, ownerDecision: primaryDecision(captured) });
  });

  // The Costume preview (COSTUME-2; costume-preview.ts): a topic or setting, the candidates of every designer available,
  // their Judge's scores and costs, the one an episode would wear; the owner may keep one into the library. Capped at
  // $0.60 a preview and recorded on the sample project's ledger, made while the request waits.
  //   GET  /api/channels/:ref/costume-preview → 200 CostumePreviewView
  //   POST /api/channels/:ref/costume-preview { topic, costume?, maxCostUsd? } → 200 CostumePreviewView
  //   POST /api/channels/:ref/costume-preview/keep { previewId, label } → 200 CostumePreviewView (the candidate registered approved)
  const costumes = new CostumePreviewService({ db: c.db, projects: c.projects, providers: c.providers, models: { draw: c.env.PACKAGER_MODEL ?? c.env.AI_MODEL, judge: c.env.JUDGE_MODEL ?? c.env.AI_MODEL } });

  app.get('/api/channels/:ref/costume-preview', async (req) => costumes.view(ChannelParams.parse(req.params).ref));

  app.post('/api/channels/:ref/costume-preview', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const view = await costumes.start(ref, req.body ?? {}, actor);
    req.log.info({ channel: view.channel.slug, previewId: view.preview?.id, spentUsd: view.preview?.spentUsd, pick: view.preview?.pick, actor }, 'costume preview made');
    return reply.code(200).send(view);
  });

  app.post('/api/channels/:ref/costume-preview/keep', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const view = await costumes.keep(ref, req.body ?? {}, actor);
    req.log.info({ channel: view.channel.slug, previewId: view.preview?.id, actor }, 'costume kept from the preview');
    return reply.code(200).send(view);
  });

  app.post('/api/channels/:ref/sample', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const view = await samples.start(ref, req.body ?? {}, actor);
    req.log.info({ channel: view.channel.slug, sampleId: view.sample?.id, maxCostUsd: view.sample?.maxCostUsd, estimateUsd: view.sample?.estimateUsd, actor }, 'channel sample started');
    return reply.code(202).send(view);
  });
}
