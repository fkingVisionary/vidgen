import type { Prisma } from '../../packages/database/src/index.ts';
import type { StageHandler } from '../../packages/pipeline/src/index.ts';
import { FAKE_CLAIMS, FAKE_CONTENT, FAKE_SOURCES } from '../../modules/story/src/testing.ts';
import type { AppContainer } from '../../apps/api/src/container.ts';
import type { ScriptedAI } from './scripted-ai.ts';

/**
 * The stages the rehearsal runs on scripted content (PILOT-DRY), installed in the running server's job runner in place
 * of the app's handlers. Only RESEARCH: with the research provider MOCK the app's RESEARCH stage is the MOCK
 * placeholder, which leaves no dossier, so an episode's story cannot reach its COMMISSION gate; and the real research
 * stage needs a real search and a model that reads real pages. The scripted stage leaves what the real one leaves: a
 * dossier IN_REVIEW for the job, its sources and its verified claims (the story tests' Tulip dossier, which the
 * studio's scripted model mines, architects and scripts), so the real Autopilot and Judge take it from there.
 */
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

export const scriptedResearch: StageHandler = {
  type: 'RESEARCH',
  mock: false,
  async run(ctx) {
    const { db, project, job } = ctx;
    await ctx.progress('Scripted research (rehearsal): the test dossier is written as the research stage leaves it');
    const sources = new Map<string, string>();
    const tag = job.id.slice(-8);
    for (const s of FAKE_SOURCES) {
      const row = await db.source.create({
        data: { projectId: project.id, sourceType: s.sourceType, title: s.title, author: s.author, url: `https://example.org/rehearsal/${tag}/${s.key}`, normalizedUrl: `https://example.org/rehearsal/${tag}/${s.key}`, domain: 'example.org', citation: `${s.title}. https://example.org/rehearsal/${tag}/${s.key}`, retrievalStatus: s.retrieved ? 'RETRIEVED' : 'FAILED' },
      });
      sources.set(s.key, row.id);
    }
    const version = (await db.researchDossier.count({ where: { projectId: project.id } })) + 1;
    const dossier = await db.researchDossier.create({
      data: {
        projectId: project.id,
        version,
        status: 'IN_REVIEW',
        summary: 'Scripted rehearsal dossier (the story tests’ test dossier).',
        content: json(FAKE_CONTENT),
        qualityReport: json({ passed: true, checks: [{ id: 'claims', status: 'PASS', label: 'Claims', detail: `${FAKE_CLAIMS.length} claims` }], coherenceIssues: [] }),
        qualityPassed: true,
        jobId: job.id,
      },
    });
    for (const [i, c] of FAKE_CLAIMS.entries()) {
      await db.researchClaim.create({
        data: {
          dossierId: dossier.id,
          claimKey: c.key,
          importance: c.importance,
          statement: c.statement,
          claimType: c.claimType,
          verdict: c.verdict,
          confidence: c.confidence,
          popularVersion: c.popularVersion ?? null,
          notes: c.notes ?? null,
          sortOrder: i,
          citations: { create: c.cites.map(([src, quote, stance, verified]) => ({ sourceId: sources.get(src)!, stance: stance ?? 'SUPPORTS', quote, quoteVerified: verified ?? true })) },
        },
      });
    }
    return { scripted: true, dossierId: dossier.id, version, claims: FAKE_CLAIMS.length };
  },
};

/** Puts the scripted stages in the runner's handler table (the runner reads it per job). */
export function installScriptedStages(c: AppContainer, _ai: ScriptedAI): void {
  const handlers = (c.runner as unknown as { o: { handlers: Record<string, StageHandler> } }).o.handlers;
  handlers.RESEARCH = scriptedResearch;
  c.logger.warn({ scripted: ['RESEARCH'] }, 'rehearsal: scripted stages installed');
}
