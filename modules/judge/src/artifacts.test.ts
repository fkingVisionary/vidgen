import { STORY_LIMITS } from '@docengine/core';
import type { Database } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { loadGateArtifact, type ArtifactDeps } from './artifacts.ts';

/**
 * The artifact the Judge reads at a gate, from rows as the database returns
 * them (a stand-in client: only the queries a gate makes are answered).
 */

const unit = (n: number) => ({
  candidateKey: `SC${String(n).padStart(2, '0')}`,
  title: `Unit ${n}`,
  storyType: 'EVENT',
  historicalStatus: 'ESTABLISHED',
  historicalConfidence: 8,
  storyValue: 7,
  historicalValue: 7,
  hook: `Hook ${n}.`,
  stakes: 'a fortune',
  turningPoint: 'the court rules',
  notes: null,
  aiSelectionReason: null,
});

/** A client that answers the story-selection gate's two queries, and records what the pack was asked for. */
function selectionDb(stats: unknown, selected: number) {
  const packQueries: Record<string, unknown>[] = [];
  const pack = { id: 'pack-1', version: 1, content: { selection: { workingPremise: 'p', centralQuestion: 'q', rationale: 'r' } }, qualityPassed: true, qualityReport: { checks: [] }, stats };
  const db = {
    storyPack: {
      findFirst: async (args: Record<string, unknown>) => {
        packQueries.push(args);
        // As the database would: a `select` returns only what it names.
        const select = args.select as Record<string, boolean> | undefined;
        return select ? Object.fromEntries(Object.entries(pack).filter(([k]) => select[k])) : pack;
      },
    },
    storyCandidate: { findMany: async () => Array.from({ length: selected }, (_, i) => unit(i + 1)) },
  } as unknown as Database;
  const deps = { db } as unknown as ArtifactDeps;
  return { deps, packQueries };
}

const selectionFacts = async (stats: unknown, selected: number) => {
  const { deps, packQueries } = selectionDb(stats, selected);
  const artifact = await loadGateArtifact(deps, 'project-1', 'STORY_SELECTION');
  return { facts: artifact!.facts, packQueries };
};

describe('the story selection the Judge reads', () => {
  it("is held to the pack's own selection limits: a short production's pack takes fewer units", async () => {
    // A 4–7 minute story is told from 2–5 units (recorded on its pack when it was mined).
    const short = { limits: { candidates: { fail: 5, min: 7, max: 14 }, selection: { min: 2, max: 5 } }, minutes: { min: 4, max: 7 } };
    expect((await selectionFacts(short, 3)).facts.selectionProblem).toBeNull();
    expect((await selectionFacts(short, 2)).facts.selectionProblem).toBeNull();
    expect((await selectionFacts(short, 1)).facts.selectionProblem).toBe('Select at least 2 story units (1 selected)');
    expect((await selectionFacts(short, 6)).facts.selectionProblem).toBe('Select at most 5 story units (6 selected)');
  });

  it('reads the pack with its stats', async () => {
    const { packQueries } = await selectionFacts({ limits: { selection: { min: 2, max: 5 } } }, 3);
    expect(packQueries).toHaveLength(1);
    const select = packQueries[0]!.select as Record<string, boolean> | undefined;
    expect(select === undefined || select.stats === true).toBe(true);
  });

  it('a History & Economics pack (the full limits recorded) and a pack mined before limits were recorded: 5–10, as before', async () => {
    const full = { limits: STORY_LIMITS, minutes: { min: 8, max: 15 } };
    for (const stats of [full, null, {}]) {
      expect((await selectionFacts(stats, 4)).facts.selectionProblem).toBe('Select at least 5 story units (4 selected)');
      expect((await selectionFacts(stats, 5)).facts.selectionProblem).toBeNull();
      expect((await selectionFacts(stats, 10)).facts.selectionProblem).toBeNull();
      expect((await selectionFacts(stats, 11)).facts.selectionProblem).toBe('Select at most 10 story units (11 selected)');
    }
  });
});
