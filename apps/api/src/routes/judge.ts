import { AskJudgeInput, SetChannelAutonomyInput, type JudgePanelView } from '@docengine/core';
import { assertAutonomyAllowed, findChannel } from '@docengine/animation';
import { GATE_OF_STATUS, JudgeUnavailableError, loadJudgePanel, renderArtifact, toJudgementView } from '@docengine/judge';
import { ConflictError, DomainError, NotFoundError, assertProjectOpen } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { findProject } from '../views.ts';

const ProjectParams = z.object({ id: z.string().trim().min(1).max(100) });
const ChannelParams = z.object({ ref: z.string().trim().min(1).max(100) });
const RenderParams = z.object({ id: z.uuid() });

/**
 * The Judge and the autopilot: a project's Judge panel (where the autopilot
 * stands, every judgement with its scores, fixes and cost, every autopilot
 * action), asking the Judge for its opinion on the gate the project is at
 * (advice: recorded and shown; the autopilot may act on it at L1) or on one
 * finished render (advice only), nudging
 * the autopilot, and a channel's autonomy level (and the voice profile the
 * autopilot narrates its films with).
 */
export async function judgeRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const requireProject = async (raw: unknown) => {
    const { id } = ProjectParams.parse(raw);
    const project = await findProject(c.db, id);
    if (!project) throw new NotFoundError('Project', id);
    return project;
  };

  app.get('/api/projects/:id/judge', async (req): Promise<JudgePanelView> => {
    const project = await requireProject(req.params);
    return loadJudgePanel(c.db, c.autopilot, project.id);
  });

  /** The Judge's opinion on the gate the project is at (or the gate named): one judgement, advice only. */
  app.post('/api/projects/:id/judge', async (req, reply) => {
    const project = await requireProject(req.params);
    const input = AskJudgeInput.parse(req.body ?? {});
    const gate = input.gate ?? GATE_OF_STATUS[project.status];
    if (!gate) throw new ConflictError(`The project is in ${project.status}: no gate is open for the Judge to decide`);
    const channel = project.channelId ? await c.db.channel.findUnique({ where: { id: project.channelId }, select: { autonomyLevel: true } }) : null;
    const actor = actorOf(req);
    try {
      const r = await c.judge.judge(project.id, gate, { level: channel?.autonomyLevel ?? 'L0', advisory: true, capUsd: c.env.STUDIO_MAX_VIDEO_COST_USD });
      if (!r) throw new ConflictError(`Nothing is under review at the ${gate} gate`);
      req.log.info({ actor, projectId: project.id, gate, judgementId: r.judgement.id, verdict: r.judgement.verdict }, 'judge asked');
      return reply.code(201).send({ judgement: toJudgementView(r.judgement), panel: await loadJudgePanel(c.db, c.autopilot, project.id) });
    } catch (err) {
      if (err instanceof JudgeUnavailableError) throw new DomainError(err.message, 503, 'JUDGE_UNAVAILABLE');
      throw err;
    }
  });

  /**
   * The Judge's opinion on one finished render (any of the project's, not only the newest): one ANIMATION
   * judgement, advice only, whatever the level and the kill switch.
   */
  app.post('/api/animation/renders/:id/judge', async (req, reply) => {
    const { id } = RenderParams.parse(req.params);
    const render = await c.db.animationRender.findUnique({ where: { id }, select: { id: true, projectId: true, status: true, project: { select: { kind: true, channel: { select: { autonomyLevel: true } } } } } });
    if (!render) throw new NotFoundError('Render', id);
    const artifact = await renderArtifact(c, render.projectId, render.id);
    if (!artifact) throw new ConflictError(`The render is ${render.status.toLowerCase()}: only a finished render can be judged`);
    const actor = actorOf(req);
    try {
      const r = await c.judge.judge(render.projectId, 'ANIMATION', { level: render.project.channel?.autonomyLevel ?? 'L0', advisory: true, capUsd: c.env.STUDIO_MAX_VIDEO_COST_USD, artifact });
      if (!r) throw new ConflictError('Only a finished render can be judged');
      req.log.info({ actor, projectId: render.projectId, renderId: render.id, judgementId: r.judgement.id, verdict: r.judgement.verdict }, 'judge asked about a render');
      // KI-910: an episode offers a story's render to its owner from the Autopilot's line about the Judge's advice, so
      // the Autopilot of an episode's story looks now and writes it (adviseOnRender). Not waited for; a failure is logged.
      if (render.project.kind === 'EPISODE_STORY') void c.autopilot.look(render.projectId, 'the Judge was asked about a render').catch((err: unknown) => req.log.warn({ projectId: render.projectId, err: err instanceof Error ? err.message : String(err) }, 'the autopilot could not look after the Judge was asked about a render'));
      return reply.code(201).send({ judgement: toJudgementView(r.judgement), panel: await loadJudgePanel(c.db, c.autopilot, render.projectId) });
    } catch (err) {
      if (err instanceof JudgeUnavailableError) throw new DomainError(err.message, 503, 'JUDGE_UNAVAILABLE');
      throw err;
    }
  });

  /** Let the autopilot look at the project now (it also does after every job and gate decision). */
  app.post('/api/projects/:id/autopilot/run', async (req) => {
    const project = await requireProject(req.params);
    // Not for an archived film, nor a film of a channel that is paused or archived: the person is told why (409).
    await assertProjectOpen(c.db, project.id, 'STAGE_WORK');
    req.log.info({ actor: actorOf(req), projectId: project.id }, 'autopilot nudged');
    const outcome = await c.autopilot.look(project.id, 'nudge');
    const panel = await loadJudgePanel(c.db, c.autopilot, project.id);
    // Held by another process's autopilot: nothing was looked at here, and the answer says so.
    const nudge =
      outcome === 'HELD'
        ? { looked: false, message: "The autopilot is already looking at this project in another process: it has been told, and looks again before it lets go. If that process has stopped, its hold ends within ten minutes: nudge again then." }
        : { looked: true, message: 'The autopilot looked at the project.' };
    return { ...panel, nudge };
  });

  /** A channel's autonomy level (its projects inherit it) and the voice profile the autopilot narrates with. */
  app.put('/api/channels/:ref/autonomy', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    const input = SetChannelAutonomyInput.parse(req.body ?? {});
    const channel = await findChannel(c.db, ref);
    if (input.voiceProfileFamilyId && !(await c.db.voiceProfileFamily.findUnique({ where: { id: input.voiceProfileFamilyId }, select: { id: true } }))) {
      throw new NotFoundError('Voice profile', input.voiceProfileFamilyId);
    }
    // A channel that is paused or archived stays at L0: a level above it is refused (409) until it is active again.
    const updated = await c.db.$transaction(async (tx) => {
      await assertAutonomyAllowed(tx, channel.id, input.level);
      return tx.channel.update({
        where: { id: channel.id },
        data: { autonomyLevel: input.level, ...(input.voiceProfileFamilyId !== undefined ? { voiceProfileFamilyId: input.voiceProfileFamilyId } : {}) },
        select: { id: true, slug: true, name: true, autonomyLevel: true, voiceProfileFamilyId: true, projects: { where: { status: { notIn: ['PUBLISHED'] }, archivedAt: null }, select: { id: true } } },
      });
    });
    const actor = actorOf(req);
    req.log.info({ actor, channelId: updated.id, from: channel.autonomyLevel, to: updated.autonomyLevel, voiceProfileFamilyId: updated.voiceProfileFamilyId }, 'channel autonomy level set');
    // Raised to L1: the autopilot looks at the channel's productions now. Not at a project with an archive date, of
    // any kind: an archived film, and an episode's project that its episode archived (the `archivedAt: null` above).
    if (updated.autonomyLevel !== 'L0') for (const p of updated.projects) void c.autopilot.advance(p.id, 'autonomy level');
    const { projects, ...view } = updated;
    return { ...view, projects: projects.length };
  });
}
