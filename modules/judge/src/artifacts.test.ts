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

/** A client that answers the script gate's two queries: version 3 under review, with `content` as stored. */
function scriptDb(content: unknown) {
  const row = {
    id: 'script-3',
    version: 3,
    wordCount: 300,
    estimatedDurationSec: 150,
    targetDurationSec: 180,
    scores: {},
    qualityPassed: false,
    qualityReport: { checks: [] },
    content,
    scenes: [{ sequenceNumber: 1, title: 'The bulb', reviewStatus: 'PENDING' }],
  };
  const db = {
    script: { findFirst: async () => row },
    scriptBlock: { findMany: async () => [{ blockKey: '1.1', text: 'The price rose past a house.', infoClass: 'DOCUMENTED', speakerId: null, editedAt: null }] },
  } as unknown as Database;
  return { db } as unknown as ArtifactDeps;
}

/** The fact-check section of the script's digest (one line of JSON). */
const factCheckSection = async (content: unknown) => /## Fact check\n(.*)\n/.exec((await loadGateArtifact(scriptDb(content), 'project-1', 'SCRIPT'))!.digest)?.[1];

describe('the fact check the Judge reads of a script', () => {
  const own = { ref: '1.1', severity: 'MAJOR', kind: 'VAGUE', note: 'Name the year (test).', resolution: 'open: left for the editor' };
  const carried = { ref: '1.1', severity: 'CRITICAL', kind: 'WRONG_DATE', note: 'The price never passed a house (test).', resolution: 'open: found in v2; the words it was found in are still spoken', checkedText: 'The price rose past a house.', carriedFrom: 2 };

  it('lists every issue the version answers for: the open critical issues it carries from the versions before it too', async () => {
    const section = await factCheckSection({ factCheck: { issues: [own], verdict: 'One vague line (test).' }, carriedFactIssues: [carried] });
    expect(JSON.parse(section!)).toEqual({ issues: [own, carried], verdict: 'One vague line (test).' });
  });

  it('a version whose fact checker did not answer shows the issues it carries', async () => {
    expect(JSON.parse((await factCheckSection({ factCheck: null, carriedFactIssues: [carried] }))!)).toEqual({ verdict: 'No fact check of this version answered', issues: [carried] });
  });

  it('a version that carries nothing, or whose record cannot be read, reads as it is stored', async () => {
    const factCheck = { issues: [own], verdict: 'One vague line (test).' };
    expect(await factCheckSection({ factCheck, carriedFactIssues: [] })).toBe(JSON.stringify(factCheck));
    expect(await factCheckSection({ factCheck })).toBe(JSON.stringify(factCheck));
    expect(await factCheckSection({ factCheck: null })).toBe('null');
    expect(await factCheckSection(null)).toBe('null');
    const unreadable = { verdict: 'v', issues: 'unreadable' };
    expect(await factCheckSection({ factCheck: unreadable, carriedFactIssues: [carried] })).toBe(JSON.stringify(unreadable));
  });
});
