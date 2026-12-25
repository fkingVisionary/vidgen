import type { ApprovalDecision } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { researched, seedGate1Approved } from '../../../test/fixtures/episode-director.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { loadResearchView } from './research-views.ts';

/**
 * KI-971: the research page of an episode's story shows what the pitch warned of when the story was chosen, above the
 * approve buttons, and a decision sent from it is about the version it shows. Rows written by hand, a real database: no
 * job runs and nothing is paid.
 */
const db = useTestDatabase();

/** A story of a pitched episode with its dossier in review (as the pitch and the research leave them). */
async function researchedStory(risks?: unknown): Promise<string> {
  const { candidates } = await seedGate1Approved(db);
  const { id } = await new ProjectService({ db }).createProject(tulipInput, 'test');
  await db.episodeCandidate.update({
    where: { id: candidates.K1! },
    data: { projectId: id, ...(risks === undefined ? {} : { risks: risks as never }) },
  });
  await researched(db, id);
  return id;
}

describe('the risks noted at the pitch, on the research page (KI-971)', () => {
  it("come with the dossier of an episode's story", async () => {
    const view = await loadResearchView(db, await researchedStory());
    expect(view!.dossier).toMatchObject({ version: 1, status: 'IN_REVIEW' });
    expect(view!.storyRisks).toEqual([
      { kind: 'REAL_PEOPLE', detail: 'Name only the public officials of the time (test).' },
    ]);
  });

  it('are an empty list where the pitch noted none or what is stored cannot be read', async () => {
    for (const stored of [[], [{ kind: 'SOMETHING_ELSE', detail: 'x' }]])
      expect((await loadResearchView(db, await researchedStory(stored)))!.storyRisks).toEqual([]);
  });

  it("are absent for a film that is no episode's story, and without a dossier", async () => {
    const film = await new ProjectService({ db }).createProject(tulipInput, 'test');
    expect(await loadResearchView(db, film.id)).toEqual({ versions: [], dossier: null });
    await researched(db, film.id);
    expect(await loadResearchView(db, film.id)).not.toHaveProperty('storyRisks');
  });
});

describe('a decision on research with the version it is about (KI-971)', () => {
  const statusOf = async (id: string) => (await db.researchDossier.findUniqueOrThrow({ where: { id } })).status;

  it('is refused where another version has come up for review since: the new one stays undecided', async () => {
    const projects = new ProjectService({ db });
    const projectId = await researchedStory();
    const first = (await loadResearchView(db, projectId))!.dossier!.id;
    const decide = (decision: ApprovalDecision) =>
      projects.recordApproval(projectId, { gate: 'RESEARCH', decision, artifactId: first }, 'dashboard');
    await decide('REJECTED');
    await researched(db, projectId);
    const second = (await loadResearchView(db, projectId))!.dossier!;
    expect(second).toMatchObject({ version: 2, status: 'IN_REVIEW' });

    // The page left open on the first version: its open question is answered now.
    for (const late of ['REJECTED', 'APPROVED', 'FLAGGED'] as const)
      await expect(decide(late)).rejects.toThrow(/^RESEARCH: the version you looked at \(/);
    expect(await statusOf(second.id)).toBe('IN_REVIEW');
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).status).toBe('RESEARCH_REVIEW');
    expect(await db.approval.count({ where: { projectId } })).toBe(1);
  });

  it('names none where a film was taken back to the gate: the id of what is decided on would be refused', async () => {
    const projects = new ProjectService({ db });
    const projectId = await researchedStory();
    const { id } = (await loadResearchView(db, projectId))!.dossier!;
    await projects.recordApproval(projectId, { gate: 'RESEARCH', decision: 'APPROVED', artifactId: id }, 'dashboard');
    await projects.rewind(projectId, { to: 'RESEARCH_REVIEW', reason: 'test' }, 'dashboard');
    expect(await statusOf(id)).toBe('APPROVED'); // so the page sends no id (decidedVersion in apps/web)
    const reject = { gate: 'RESEARCH', decision: 'REJECTED' } as const;
    await expect(projects.recordApproval(projectId, { ...reject, artifactId: id }, 'dashboard')).rejects.toThrow(
      /^RESEARCH: the version you looked at \(/,
    );
    const { project } = await projects.recordApproval(projectId, reject, 'dashboard');
    expect(project.status).toBe('RESEARCHING');
  });
});
