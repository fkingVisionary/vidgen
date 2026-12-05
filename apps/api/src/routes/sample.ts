import { SampleService } from '@docengine/animation';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';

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
 */

const ChannelParams = z.object({ ref: z.string().min(1).max(200) });

export async function sampleRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const samples = new SampleService({
    db: c.db,
    projects: c.projects,
    providers: c.providers,
    ceilingUsd: c.env.ANIMATION_MAX_COST_USD,
    realStage: c.realStages.includes('ANIMATION_RENDER'),
    aiModel: c.env.ANIMATION_MODEL ?? c.env.AI_MODEL,
    maxAttempts: c.env.JOB_MAX_ATTEMPTS,
    ...(c.env.ANIMATION_QA_MODEL ? { qaModel: c.env.ANIMATION_QA_MODEL } : {}),
  });

  app.get('/api/channels/:ref/sample', async (req) => samples.view(ChannelParams.parse(req.params).ref));

  app.post('/api/channels/:ref/sample', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const actor = actorOf(req);
    const view = await samples.start(ref, req.body ?? {}, actor);
    req.log.info({ channel: view.channel.slug, sampleId: view.sample?.id, maxCostUsd: view.sample?.maxCostUsd, estimateUsd: view.sample?.estimateUsd, actor }, 'channel sample started');
    return reply.code(202).send(view);
  });
}
