import type { Database } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { JUDGE_UNREAD_CHECKS, judgedChecks, judgedNotes, renderArtifact, renderFactsOf, type ArtifactDeps } from './artifacts.ts';
import { renderPrecheck } from './verdict.ts';

/**
 * The render's 'shown' check as the Judge's pre-check reads it (SHOWN-1, KI-901): not at all. It is information: a
 * render it flags is decided exactly as the same render without it, whether its counted checks pass or fail. Nor is it
 * in the digest the paid Judge reads, until its flags have been held against real renders.
 */

const spec = { scenes: [{ id: 'SH002', shotKey: 'SH002', template: 'stage', startMs: 0, endMs: 3500, params: { actors: [{}] } }] };
const report = (checks: { name: string; ok: boolean; detail: string }[]) => ({
  checks: [{ name: 'probe', ok: true, detail: '1920×1080' }, ...checks],
  missingCast: [],
  look: { threshold: 6, scenes: [] },
  staging: { problems: [] },
  scenes: { list: [{ id: 'SH002', shotKey: 'SH002', template: 'stage', source: 'choreographed', notes: checks.some((c) => c.name === 'shown') ? ['shown: SH002: must show "A brass telescope on the quay" and brass-telescope is never in the picture'] : [] }] },
});
const SHOWN = { name: 'shown', ok: false, detail: '1 shot(s) do not show what their words name or their brief asks (1 ABSENT, 0 OFF-WORD, 0 PERSON, 0 WORDS; 0 in shots left empty): SH002: must show "A brass telescope on the quay" and brass-telescope is never in the picture (1 thing(s), 0 person(s), 0 words-only shot(s) asked; 0 not judged)' };
const LEVELS = { name: 'sfx-levels', ok: false, detail: 'S2 more than 3 dB short of the rule (see the sfx levels report)' };

/** A finished render with that report, as the database returns it (a stand-in client: only the gate's queries). */
const deps = (r: unknown): Pick<ArtifactDeps, 'db'> => ({
  db: { animationRender: { findFirst: async () => ({ id: 'render-1', storyboardId: 'board-1', storyboardVersion: 2, createdAt: new Date('2026-12-20T00:00:00Z'), report: r, spec }), count: async () => 1 } } as unknown as Database,
});

describe("the render's 'shown' check and the digest the Judge reads (KI-901)", () => {
  it("the digest is the one of the render without it: neither its check line nor its scene notes are listed, and a note of another kind on the same scene stays", async () => {
    const other = 'the camera re-framed to keep a face clear of the captions (KI-739, KI-894)';
    const [flagged, plain] = [report([SHOWN, LEVELS]), report([LEVELS])];
    for (const r of [flagged, plain]) r.scenes.list[0]!.notes.push(other);
    const [a, b] = [(await renderArtifact(deps(flagged), 'project-1', 'render-1'))!, (await renderArtifact(deps(plain), 'project-1', 'render-1'))!];
    expect(a.digest).toBe(b.digest);
    expect(a.digest).not.toMatch(/shown|telescope/);
    expect(a.digest).toContain(`- SH002 stage/choreographed: ${other}`);
    expect(a.digest).toContain('- [FAIL] sfx-levels: ');
    expect(a.facts).toEqual(b.facts);
  });

  it('only that check and the notes that begin with its name are left out', () => {
    expect(JUDGE_UNREAD_CHECKS).toEqual(['shown']);
    expect(judgedChecks([{ name: 'probe' }, { name: 'shown' }, { name: 'sfx-levels' }, { name: 'shown-off' }]).map((c) => c.name)).toEqual(['probe', 'sfx-levels', 'shown-off']);
    expect(judgedNotes(['shown: SH002: must show "A brass telescope"', 'shown in the well of the court', 'a note that says shown: nothing'])).toEqual(['shown in the well of the court', 'a note that says shown: nothing']);
  });
});

describe("the render's 'shown' check and the Judge's pre-check (KI-901)", () => {
  it('a render it flags, all else passing, is read as one with nothing failed: no pre-check verdict, the facts those of the render without it', () => {
    const flagged = renderFactsOf(report([SHOWN]), spec);
    expect(flagged.failedChecks).toEqual([]);
    expect(flagged).toEqual(renderFactsOf(report([]), spec));
    expect(renderPrecheck(flagged)).toBeNull();
  });

  it('beside a counted check that failed it adds nothing: the same facts, the same verdict, no word of it in the fixes', () => {
    const flagged = renderFactsOf(report([LEVELS, SHOWN]), spec);
    const without = renderFactsOf(report([LEVELS]), spec);
    expect(flagged.failedChecks).toEqual([{ name: 'sfx-levels', detail: LEVELS.detail }]);
    expect(flagged).toEqual(without);
    expect(renderPrecheck(flagged)).toEqual(renderPrecheck(without));
    expect(renderPrecheck(flagged)).not.toBeNull();
    expect(JSON.stringify(renderPrecheck(flagged))).not.toMatch(/shown|telescope/);
  });
});
