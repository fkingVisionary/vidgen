import { ProjectService } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { researched, seedGate1Approved } from '../../../test/fixtures/episode-director.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { loadResearchView } from './research-views.ts';

/**
 * KI-971: the research page of an episode's story shows what the pitch warned of when the story was chosen, above the
 * approve buttons. Rows written by hand, a real database: no job runs and nothing is paid.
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
