import { FactCheckScriptInput, GenerateScriptInput, NarrateScriptInput, RefineScriptInput, ReorderScriptBlocksInput, RestoreScriptInput, ReviewScriptSectionInput, ReviseScriptInput, ScriptContent, UpdateScriptBlockInput, titleSection } from '@docengine/core';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { loadScriptCompare, loadScriptEditorial, loadScriptView, loadVoicePlan, ownerOfBlock, ownerOfSection } from '../script-views.ts';
import { findProject, toJobView } from '../views.ts';

const ProjectParams = z.object({ id: z.string().trim().min(1).max(100) });
const IdParams = z.object({ id: z.uuid() });
const Version = z.coerce.number().int().min(1);

/**
 * The script: the read model, writing a draft, rewriting sections or the
 * whole script, refining the narration, the editor's edits (blocks, order,
 * section decisions), restoring an earlier version, comparing versions and
 * the voice plan.
 * Approval goes through the generic approvals route (gate SCRIPT).
 */
export async function scriptRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const requireProject = async (raw: unknown) => {
    const { id } = ProjectParams.parse(raw);
    const project = await findProject(c.db, id);
    if (!project) throw new NotFoundError('Project', id);
    return project;
  };
  const realStage = () => c.realStages.includes('SCRIPT');
  const requireReal = () => {
    if (!realStage()) throw new ConflictError('The script stage is a MOCK here: writing a script needs the real AI provider (AI_PROVIDER=anthropic)');
  };
  /** The script view of one version, after a change to it. */
  const viewOf = async (projectId: string, version: number) => {
    const project = await c.db.project.findUniqueOrThrow({ where: { id: projectId } });
    return loadScriptView(c.db, project, { version }, realStage());
  };

  /** Latest script version, or ?version=N. */
  app.get('/api/projects/:id/script', async (req) => {
    const project = await requireProject(req.params);
    const q = z.object({ version: Version.optional() }).parse(req.query ?? {});
    const view = await loadScriptView(c.db, project, q, realStage());
    if (!view) throw new NotFoundError('Script', `v${q.version}`);
    return view;
  });

  /** Write a draft from the approved architecture. */
  app.post('/api/projects/:id/script', async (req, reply) => {
    const project = await requireProject(req.params);
    const input = GenerateScriptInput.parse(req.body ?? {});
    requireReal();
    const job = await c.projects.generateScript(project.id, input, actorOf(req));
    return reply.code(202).send(toJobView(job));
  });

  /** Rewrite chosen sections (the rest copied unchanged), or the whole script, from the editor's brief: a new version. */
  app.post('/api/projects/:id/script/revise', async (req, reply) => {
    const project = await requireProject(req.params);
    const input = ReviseScriptInput.parse(req.body ?? {});
    requireReal();
    if (input.sections.length) {
      // KI-974: the title is read as it is, so a rewrite of it alone would be paid for and change nothing. The page
      // offers none. (An episode's own request to make that part again does not come this way.)
      const where = { projectId_version: { projectId: project.id, version: input.baseVersion } };
      const base = await c.db.script.findUnique({ where, select: { content: true } });
      const title = titleSection(ScriptContent.safeParse(base?.content).data);
      if (input.sections.every((n) => n === title)) {
        throw new ConflictError('This section is the episode’s title, read word for word: name another one to change.');
      }
    }
    const job = await c.projects.reviseScript(project.id, input, actorOf(req));
    return reply.code(202).send(toJobView(job));
  });

  /** Refine the whole script's narration for the ear (story, classes and evidence unchanged): a new version. */
  app.post('/api/projects/:id/script/refine', async (req, reply) => {
    const project = await requireProject(req.params);
    const input = RefineScriptInput.parse(req.body ?? {});
    requireReal();
    const job = await c.projects.refineScript(project.id, input, actorOf(req));
    return reply.code(202).send(toJobView(job));
  });

  /** The Human Narration Pass on a version (Writing Engine 2: targeted edits, evidence unchanged): a new version. */
  app.post('/api/projects/:id/script/narrate', async (req, reply) => {
    const project = await requireProject(req.params);
    const input = NarrateScriptInput.parse(req.body ?? {});
    requireReal();
    const job = await c.projects.narrateScript(project.id, input, actorOf(req));
    return reply.code(202).send(toJobView(job));
  });

  /**
   * Fact-check a version again as it stands (after the editor changed a block the fact checker flagged): a new version.
   * A voiced episode frame (VOICE_COMPLETE) goes back to the script phase.
   */
  app.post('/api/projects/:id/script/fact-check', async (req, reply) => {
    const project = await requireProject(req.params);
    const input = FactCheckScriptInput.parse(req.body ?? {});
    requireReal();
    const job = await c.projects.factCheckScript(project.id, input, actorOf(req));
    return reply.code(202).send(toJobView(job));
  });

  /** A version through the writing engine: its narration pass, diagnostics now, change report against its base, semantic layers. */
  app.get('/api/projects/:id/script/versions/:version/editorial', async (req) => {
    const project = await requireProject(req.params);
    const version = Version.parse((req.params as { version?: unknown }).version);
    const view = await loadScriptEditorial(c.db, project.id, version);
    if (!view) throw new NotFoundError('Script', `v${version}`);
    return view;
  });

  /** Make an earlier version current again, as a new version (no model calls). */
  app.post('/api/projects/:id/script/restore', async (req) => {
    const project = await requireProject(req.params);
    const { version } = await c.scripts.restore(project.id, RestoreScriptInput.parse(req.body ?? {}), actorOf(req));
    return viewOf(project.id, version);
  });

  /** Compare two versions section by section: ?a=1&b=2. */
  app.get('/api/projects/:id/script/compare', async (req) => {
    const project = await requireProject(req.params);
    const q = z.object({ a: Version, b: Version }).parse(req.query ?? {});
    const view = await loadScriptCompare(c.db, project.id, q.a, q.b);
    if (!view) throw new NotFoundError('Script versions', `v${q.a}/v${q.b}`);
    return view;
  });

  /** What the planned voice provider would receive for a version (read only: no audio is generated). */
  app.get('/api/projects/:id/script/voice-plan', async (req) => {
    const project = await requireProject(req.params);
    const q = z.object({ version: Version.optional() }).parse(req.query ?? {});
    const plan = await loadVoicePlan(c.db, project.id, q.version);
    if (!plan) throw new NotFoundError('Script', q.version ? `v${q.version}` : 'latest');
    return plan;
  });

  /** The editor's change to one block of the version under review. Returns the updated script view. */
  app.patch('/api/script-blocks/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const input = UpdateScriptBlockInput.parse(req.body ?? {});
    const owner = await ownerOfBlock(c.db, id);
    if (!owner) throw new NotFoundError('Script block', id);
    await c.scripts.editBlock(id, input, actorOf(req));
    return viewOf(owner.script.projectId, owner.script.version);
  });

  /** The editor's order of one section's blocks. */
  app.put('/api/script-sections/:id/order', async (req) => {
    const { id } = IdParams.parse(req.params);
    const input = ReorderScriptBlocksInput.parse(req.body ?? {});
    const owner = await ownerOfSection(c.db, id);
    if (!owner) throw new NotFoundError('Script section', id);
    await c.scripts.reorderBlocks(id, input, actorOf(req));
    return viewOf(owner.script.projectId, owner.script.version);
  });

  /** Approve or reject a section, or note what to change. */
  app.patch('/api/script-sections/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const input = ReviewScriptSectionInput.parse(req.body ?? {});
    const owner = await ownerOfSection(c.db, id);
    if (!owner) throw new NotFoundError('Script section', id);
    await c.scripts.reviewSection(id, input, actorOf(req));
    return viewOf(owner.script.projectId, owner.script.version);
  });
}
