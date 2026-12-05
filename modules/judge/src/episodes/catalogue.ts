import type { Database, Prisma, Tx } from '@docengine/database';

/**
 * The catalogue (docs/design/ANTHOLOGY_EPISODES.md §2.10, mandate §12): one CatalogueStory row per story project whose
 * render passed the ANIMATION gate as its episode's segment, keyed on the project. Pointers only: the approved research
 * dossier, story architecture, script, narration, storyboard and render, the story's length, its rights (the
 * commission's rights screen and the render report's provenance), its commission score and the episode it was made
 * for. The Director writes it in the transaction that marks the story's segment RENDERED (A5b2, PRODUCING); a story
 * whose segment was carried over RENDERED from an earlier order (rule (b)) already has its row.
 *
 * Written once: a second look writes nothing while the row names the same render. A story reopened for a fix and
 * rendered again has its row pointed at the new versions, its QA status back to RENDER_PASSED (the new render has not
 * been through its episode's final QA). A withdrawn row (WITHDRAWN) is left as it is.
 */

/** A row as the Director writes it. */
export interface CatalogueEntry {
  channelId: string;
  projectId: string;
  storyKey: string;
  title: string;
  subject: string;
  era: string;
  region: string;
  tone: string;
  dossierId: string;
  storyId: string;
  scriptId: string;
  voiceAssemblyId: string;
  storyboardId: string;
  animationRenderId: string;
  durationMs: number;
  rights: Record<string, unknown>;
  originalEpisodeId: string;
  commissionScore: number;
}

/** What the row is made from, as loaded (null: no approved version of it). */
export interface CatalogueFacts {
  channelId: string;
  episodeId: string;
  candidate: { storyKey: string; title: string; subject: string; era: string; region: string; tone: string; commissionScore: number | null };
  projectId: string;
  dossierId: string | null;
  storyId: string | null;
  scriptId: string | null;
  render: { id: string; storyboardId: string; voiceAssemblyId: string | null; durationMs: number | null; report: unknown };
  /** The approved, complete narration of the script (the render's pinned one is preferred). */
  voiceAssemblyId: string | null;
  /** The newest accepted commission's rights screen (null: none recorded). */
  commissionRights: unknown;
}

/** The provenance of a render report worth keeping with the story: music licences, the cast it made, what it could not get. */
export function renderProvenance(report: unknown): Record<string, unknown> {
  const r = (report ?? {}) as { music?: { narrationOnly?: unknown; attributions?: unknown; cues?: unknown }; newCast?: unknown; missingCast?: unknown; guide?: unknown; variant?: unknown };
  const cues = Array.isArray(r.music?.cues) ? (r.music.cues as { trackId?: unknown; title?: unknown }[]) : [];
  const tracks = [...new Map(cues.filter((c) => typeof c.trackId === 'string').map((c) => [c.trackId as string, { trackId: c.trackId as string, title: typeof c.title === 'string' ? c.title : null }])).values()];
  const keyed = (v: unknown) => (Array.isArray(v) ? (v as { kind?: unknown; key?: unknown }[]).filter((x) => typeof x.key === 'string').map((x) => ({ kind: typeof x.kind === 'string' ? x.kind : null, key: x.key as string })) : []);
  return {
    ...(r.variant ? { variant: r.variant } : {}),
    music: { narrationOnly: r.music?.narrationOnly === true, attributions: Array.isArray(r.music?.attributions) ? r.music.attributions.filter((a): a is string => typeof a === 'string') : [], tracks },
    cast: keyed(r.newCast),
    missingCast: keyed(r.missingCast),
    ...(r.guide ? { guide: r.guide } : {}),
  };
}

/** The row from its facts, or the versions it lacks (a story that never went through a gate cannot be catalogued). */
export function catalogueEntry(f: CatalogueFacts): { entry: CatalogueEntry } | { missing: string[] } {
  const missing = [
    ...(f.dossierId ? [] : ['an approved research dossier']),
    ...(f.storyId ? [] : ['an approved story architecture']),
    ...(f.scriptId ? [] : ['an approved script']),
    ...(f.voiceAssemblyId ? [] : ['an approved narration']),
  ];
  if (missing.length) return { missing };
  const reported = Number((f.render.report as { durationMs?: unknown } | null)?.durationMs);
  const durationMs = Number.isInteger(reported) && reported > 0 ? reported : (f.render.durationMs ?? 0);
  return {
    entry: {
      channelId: f.channelId,
      projectId: f.projectId,
      storyKey: f.candidate.storyKey,
      title: f.candidate.title,
      subject: f.candidate.subject,
      era: f.candidate.era,
      region: f.candidate.region,
      tone: f.candidate.tone,
      dossierId: f.dossierId!,
      storyId: f.storyId!,
      scriptId: f.scriptId!,
      voiceAssemblyId: f.voiceAssemblyId!,
      storyboardId: f.render.storyboardId,
      animationRenderId: f.render.id,
      durationMs,
      rights: { screen: f.commissionRights ?? null, render: renderProvenance(f.render.report) },
      originalEpisodeId: f.episodeId,
      commissionScore: f.candidate.commissionScore ?? 0,
    },
  };
}

/** Loads a story's catalogue facts for its render (null: the render or the candidate cannot be found). One query at a time. */
export async function loadCatalogueFacts(db: Database | Tx, a: { channelId: string; episodeId: string; projectId: string; renderId: string }): Promise<CatalogueFacts | null> {
  const candidate = await db.episodeCandidate.findFirst({ where: { projectId: a.projectId }, select: { storyKey: true, title: true, subject: true, era: true, region: true, tone: true, commissionScore: true } });
  const render = await db.animationRender.findUnique({ where: { id: a.renderId }, select: { id: true, projectId: true, storyboardId: true, voiceAssemblyId: true, report: true, asset: { select: { durationMs: true } } } });
  if (!candidate || !render || render.projectId !== a.projectId) return null;
  const dossier = await db.researchDossier.findFirst({ where: { projectId: a.projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
  const story = await db.storyArchitecture.findFirst({ where: { projectId: a.projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
  const script = await db.script.findFirst({ where: { projectId: a.projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
  const pinned = render.voiceAssemblyId ? await db.voiceAssembly.findUnique({ where: { id: render.voiceAssemblyId }, select: { id: true, status: true } }) : null;
  const approved = script && !(pinned?.status === 'APPROVED') ? await db.voiceAssembly.findFirst({ where: { scriptId: script.id, status: 'APPROVED', complete: true }, orderBy: { createdAt: 'desc' }, select: { id: true } }) : null;
  const commission = await db.commissioningDecision.findFirst({ where: { projectId: a.projectId, outcome: 'ACCEPTED' }, orderBy: { createdAt: 'desc' }, select: { evidence: true } });
  return {
    channelId: a.channelId,
    episodeId: a.episodeId,
    candidate,
    projectId: a.projectId,
    dossierId: dossier?.id ?? null,
    storyId: story?.id ?? null,
    scriptId: script?.id ?? null,
    render: { id: render.id, storyboardId: render.storyboardId, voiceAssemblyId: render.voiceAssemblyId, durationMs: render.asset?.durationMs ?? null, report: render.report },
    voiceAssemblyId: pinned?.status === 'APPROVED' ? pinned.id : (approved?.id ?? null),
    commissionRights: (commission?.evidence as { rights?: unknown } | null)?.rights ?? null,
  };
}

/** What a write did with a row. */
export type CatalogueWrite = 'created' | 'updated' | 'unchanged';

/** Writes the story's row in the caller's transaction: created once, pointed at a new render, else left alone. */
export async function upsertCatalogue(tx: Tx, entry: CatalogueEntry): Promise<CatalogueWrite> {
  const data = { ...entry, rights: entry.rights as Prisma.InputJsonValue };
  const created = await tx.catalogueStory.createMany({ data: [data], skipDuplicates: true });
  if (created.count === 1) return 'created';
  const moved = await tx.catalogueStory.updateMany({
    where: { projectId: entry.projectId, animationRenderId: { not: entry.animationRenderId }, qaStatus: { not: 'WITHDRAWN' } },
    data: { ...data, qaStatus: 'RENDER_PASSED', approvedAt: new Date() },
  });
  return moved.count === 1 ? 'updated' : 'unchanged';
}

/** The projects of these whose row is missing or names another render (the rows to write). */
export async function staleCatalogue(db: Database | Tx, renders: readonly { projectId: string; renderId: string }[]): Promise<{ projectId: string; renderId: string }[]> {
  if (!renders.length) return [];
  const rows = await db.catalogueStory.findMany({ where: { projectId: { in: renders.map((r) => r.projectId) } }, select: { projectId: true, animationRenderId: true, qaStatus: true } });
  return renders.filter((r) => {
    const row = rows.find((x) => x.projectId === r.projectId);
    return !row || (row.animationRenderId !== r.renderId && row.qaStatus !== 'WITHDRAWN');
  });
}
