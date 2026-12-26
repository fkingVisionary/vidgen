import { ApprovalInput, ArchiveProjectInput, CreateProjectInput, EPISODE_JOB_TYPES, EnqueueJobInput, HIDDEN_ARCHIVED_HEADER, PROJECT_LIST_INCLUDES, RewindInput, UnarchiveProjectInput, listIncludes } from '@docengine/core';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import { VISUAL_GENERATION_HELD, nudgeAfterDecision, visualGenerationHeld, type AppContainer } from '../container.ts';
import { loadResearchView } from '../research-views.ts';
import { StoryTitleInput, changeStoryTitle } from '../story-title.ts';
import { architecturePreflight } from '../story-views.ts';
import { findProject, listProjects, loadProjectDetail, toJobView } from '../views.ts';

const Params = z.object({ id: z.string().trim().min(1).max(100) });
const ListQuery = z.object({ include: listIncludes(PROJECT_LIST_INCLUDES) });

export async function projectRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const requireProject = async (raw: unknown) => {
    const { id } = Params.parse(raw);
    const project = await findProject(c.db, id);
    if (!project) throw new NotFoundError('Project', id);
    return project;
  };
  const detail = async (id: string) => {
    const episodes = c.env.EPISODES_ENABLED;
    const { db, projects, storyboards, providers, autopilot, logger } = c;
    const d = await loadProjectDetail(db, projects, storyboards, providers, autopilot, id, episodes, logger);
    if (!d) throw new NotFoundError('Project', id);
    return d;
  };

  /** The projects; archived films are left out unless ?include=archived (the header says how many were left out). */
  app.get('/api/projects', async (req, reply) => {
    const { include } = ListQuery.parse(req.query ?? {});
    const { projects, hiddenArchived } = await listProjects(c.db, { archived: include.includes('archived') });
    void reply.header(HIDDEN_ARCHIVED_HEADER, String(hiddenArchived));
    return projects;
  });

  app.post('/api/projects', async (req, reply) => {
    const body = req.body ?? {};
    const input = CreateProjectInput.parse(body);
    // A target of the project's own only when the request names one: the parsed input always has minutes (the
    // defaults). Without one, the project follows its channel format's minutes while it is in a channel.
    const named = (key: 'targetMinutesMin' | 'targetMinutesMax') => (body as Record<string, unknown>)[key] !== undefined;
    const { targetMinutesMin: _min, targetMinutesMax: _max, ...unset } = input;
    const project = await c.projects.createProject(named('targetMinutesMin') || named('targetMinutesMax') ? input : unset, actorOf(req));
    return reply.code(201).send(await detail(project.id));
  });

  app.get('/api/projects/:id', async (req) => detail(Params.parse(req.params).id));

  /** Enqueue a pipeline job (may START the next phase, e.g. IDEA → RESEARCHING). */
  app.post('/api/projects/:id/jobs', async (req, reply) => {
    const project = await requireProject(req.params);
    const input = EnqueueJobInput.parse(req.body ?? {});
    // Revisions and angle explorations have their own routes: they check the base version, the angle and the pack, and record the brief.
    if (input.type === 'STORY_ANGLES') throw new ConflictError('Use POST /api/projects/:id/story/angles to explore alternative angles');
    if (input.type === 'ANIMATION_RENDER') throw new ConflictError('Use POST /api/projects/:id/animation/renders to render an approved storyboard version (it is confirmed with its estimate)');
    if ((EPISODE_JOB_TYPES as readonly string[]).includes(input.type)) throw new ConflictError("An episode's jobs are started by its Director");
    if (input.type === 'STORY_ARCHITECTURE' && input.input?.revise !== undefined) throw new ConflictError('Use POST /api/projects/:id/story/architecture/revise to revise an architecture');
    if (input.type === 'SCRIPT' && input.input?.revise !== undefined) throw new ConflictError('Use POST /api/projects/:id/script/revise to rewrite a script');
    // Real narration starts through the voice routes: they plan the run from the approved script and confirm its cost (a bare VOICE job has no run).
    if (input.type === 'VOICE' && c.realStages.includes('VOICE')) throw new ConflictError('Use POST /api/projects/:id/voice/runs to generate narration');
    // A real storyboard is planned through its own route: it pins the narration and the visual profile, and confirms the paid planning.
    if ((input.type === 'VISUAL_PLAN' || input.type === 'STORYBOARD_PREVIEW') && c.realStages.includes(input.type)) {
      throw new ConflictError('Use POST /api/projects/:id/storyboard/generate (the Storyboard page) to plan the storyboard');
    }
    // The hard stop after the storyboard: no visual is generated while the storyboard is real, whatever the project's status.
    if (visualGenerationHeld(c.realStages, input.type)) throw new ConflictError(VISUAL_GENERATION_HELD);
    // The real script stage starts through its own service: it checks for an approved architecture first.
    if (input.type === 'SCRIPT' && c.realStages.includes('SCRIPT')) {
      const notes = typeof input.input?.notes === 'string' ? input.input.notes : undefined;
      return reply.code(202).send(toJobView(await c.projects.generateScript(project.id, notes ? { notes } : {}, actorOf(req))));
    }
    // The real architecture stage needs a selection of 5–10 units: say so now rather than fail the job.
    if (input.type === 'STORY_ARCHITECTURE' && c.realStages.includes('STORY_ARCHITECTURE')) {
      const problem = await architecturePreflight(c.db, project.id);
      if (problem) throw new ConflictError(problem);
    }
    const job = await c.projects.enqueueJob(project.id, input, actorOf(req));
    return reply.code(202).send(toJobView(job));
  });

  /** Record a human decision at the current approval gate. */
  app.post('/api/projects/:id/approvals', async (req, reply) => {
    const project = await requireProject(req.params);
    await c.projects.recordApproval(project.id, ApprovalInput.parse(req.body ?? {}), actorOf(req));
    // A person's decision (Gate 1, or a gate the Judge escalated): a project at L1 moves on from it. Not a held one.
    await nudgeAfterDecision(c.db, c.autopilot, req.log)(project.id, 'approval');
    // One of an episode's projects: its Director looks too, so a hold the decision answered is lifted now, not at its next
    // sweep (L0-FRAME: the frame's script or narration approved on its own page at L0).
    if (project.episodeId) c.director?.nudge(project.episodeId);
    return reply.code(201).send(await detail(project.id));
  });

  /** Research dossier viewer: latest version, or ?version=N. */
  app.get('/api/projects/:id/research', async (req) => {
    const project = await requireProject(req.params);
    const { version } = z.object({ version: z.coerce.number().int().min(1).optional() }).parse(req.query ?? {});
    const keepsStaging = c.env.ANIMATION_KEEP_STAGING === 'on';
    const view = await loadResearchView(c.db, project.id, version, { keepsStaging });
    if (!view) throw new NotFoundError('Research dossier version', String(version));
    return view;
  });

  /** KI-995: another title for an episode's story ({ title }); 409 once the presenter's parts that show it are made. */
  app.patch('/api/projects/:id/title', async (req) => {
    const project = await requireProject(req.params);
    const { title } = StoryTitleInput.parse(req.body ?? {});
    await changeStoryTitle(c.db, project.id, title, actorOf(req));
    return detail(project.id);
  });

  /** Move the project back to an earlier status (e.g. re-open the script). */
  app.post('/api/projects/:id/rewind', async (req) => {
    const project = await requireProject(req.params);
    await c.projects.rewind(project.id, RewindInput.parse(req.body ?? {}), actorOf(req));
    return detail(project.id);
  });

  /**
   * Archive a film ({ reason }): it starts nothing and is left out of the default lists and the inbox until it is
   * brought back. Every row is kept. 409 while it has a queued or running job or a video waiting to upload, and for
   * an episode's project (its episode archives it).
   */
  app.post('/api/projects/:id/archive', async (req) => {
    const project = await requireProject(req.params);
    const input = ArchiveProjectInput.parse(req.body ?? {});
    const actor = actorOf(req);
    await c.projects.archiveProject(project.id, input, actor);
    req.log.info({ actor, projectId: project.id, reason: input.reason }, 'film archived');
    return detail(project.id);
  });

  /** Bring an archived film back ({ reason? }): it is where it was, and behaves as before. */
  app.post('/api/projects/:id/unarchive', async (req) => {
    const project = await requireProject(req.params);
    const input = UnarchiveProjectInput.parse(req.body ?? {});
    const actor = actorOf(req);
    await c.projects.unarchiveProject(project.id, input, actor);
    req.log.info({ actor, projectId: project.id, reason: input.reason ?? null }, 'film brought back');
    return detail(project.id);
  });
}
