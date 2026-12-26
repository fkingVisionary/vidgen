import type { StoryboardQaFinding } from '@docengine/core';
import type { Database } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { activityDetail } from './activity.ts';
import { DIGEST_MAX_CHARS, FINDINGS_MAX_CHARS, LISTED_DIGEST_MAX_CHARS, findingsDigest, loadGateArtifact, renderArtifact, type ArtifactDeps, type GateArtifact } from './artifacts.ts';
import { DigestCut, digestCutOf, digestCutWords } from './digest-cut.ts';
import { Judge } from './judge.ts';
import { FakeStudioAI } from './testing.ts';

/**
 * KI-899: the digest the Judge reads is never cut silently. From rows as the database returns them (stand-in clients:
 * only the queries a gate makes are answered), with the scripted AI: no database, no paid call.
 */

const pad = (n: number) => String(n).padStart(3, '0');
/** A shot's description of exactly `chars` characters (under the 240 a shot line shows, so no line is cut). */
const described = (n: number, chars = 230) => `Shot ${n}: the crew crosses the yard at night `.padEnd(chars, 'x');

interface BoardOptions {
  shots: number;
  /** One beat to four shots unless a test says otherwise. */
  beats?: number;
  /** Live QA findings (warnings, unless a test says otherwise). */
  findings?: StoryboardQaFinding[];
  /** Shots a person rejected. */
  rejected?: string[];
  untraced?: string[];
  /** Shots that stand in for a plan the storyboard does not have. */
  unplanned?: string[];
}

/** A storyboard version under review, its shots shared out over its beats, as the storyboard view returns it. */
function board(o: BoardOptions) {
  const beats = o.beats ?? Math.ceil(o.shots / 4);
  return {
    id: 'board-1',
    version: 2,
    beatCount: beats,
    shotCount: o.shots,
    runtimeMs: o.shots * 4000,
    approach: 'PLANNED',
    estimatedCostUsd: 12.5,
    unpricedShotCount: 0,
    inputs: { narration: { approval: 'GATE_APPROVED' } },
    qa: { saved: [], live: o.findings ?? [] },
    rhythm: { medianShotMs: 4000 },
    evidenceCoverage: { factualShots: o.shots, traced: o.shots - (o.untraced?.length ?? 0), untraced: o.untraced ?? [] },
    decisions: (o.rejected ?? []).map((shotKey) => ({ shotKey, decision: 'REJECTED' })),
    beats: Array.from({ length: beats }, (_, i) => ({ key: `VB${pad(i + 1)}`, treatment: 'STAGED_SCENE', infoClass: 'DOCUMENTED', durationMs: 16_000, content: { title: `Beat ${i + 1}` } })),
    shots: Array.from({ length: o.shots }, (_, i) => ({ key: `SH${pad(i + 1)}`, beatKey: `VB${pad(Math.floor((i * beats) / o.shots) + 1)}`, durationMs: 4000, unplanned: (o.unplanned ?? []).includes(`SH${pad(i + 1)}`), spec: { description: described(i + 1) } })),
  };
}

function boardDeps(o: BoardOptions): ArtifactDeps {
  const db = { storyboard: { findFirst: async () => ({ version: 2 }) } } as unknown as Database;
  return { db, storyboards: { view: async () => ({ storyboard: board(o) }) } } as unknown as ArtifactDeps;
}

const storyboard = async (o: BoardOptions) => (await loadGateArtifact(boardDeps(o), 'project-1', 'STORYBOARD'))!;
const warning = (ref: string): StoryboardQaFinding => ({ kind: 'CONTINUITY_RISK', severity: 'WARNING', ref, detail: `${ref}: the coat changes colour (test)` });

/** A digest section's lines (its heading left out). */
const sectionOf = (digest: string, title: string) => (digest.split(`## ${title}\n`)[1] ?? '').split('\n## ')[0]!.trimEnd().split('\n');
const shotLine = (n: number) => `- SH${pad(n)} (VB${pad(Math.floor((n - 1) / 4) + 1)}) 4 s: ${described(n)}`;

describe('the storyboard digest the Judge reads (KI-899)', () => {
  it('a 200-shot storyboard whose faults sit in its last shots: they are kept and written first, clean shots are left out and counted', async () => {
    const a = await storyboard({ shots: 200, findings: [warning('SH198')], rejected: ['SH199'], untraced: ['SH200'] });
    // By arithmetic the whole digest is over the bound, and it used to lose its end: the last shots.
    expect(a.digestCut!.fullChars).toBeGreaterThan(LISTED_DIGEST_MAX_CHARS);
    expect(a.digest.length).toBeLessThanOrEqual(LISTED_DIGEST_MAX_CHARS);
    expect(a.digest).not.toContain('[digest cut');

    const shots = sectionOf(a.digest, 'Shots');
    // The rejection (a fault) before the warning and the untraced shot (flags), then the clean shots in story order.
    expect(shots.slice(1, 6)).toEqual([shotLine(199), shotLine(198), shotLine(200), shotLine(1), shotLine(2)]);
    const cleanShown = shots.length - 4;
    const leftOut = 197 - cleanShown;
    expect(leftOut).toBeGreaterThan(0);
    expect(shots.at(-1)).toBe(shotLine(cleanShown));
    // One line says how the list is ordered and how many clean lines were left out.
    expect(shots[0]).toBe(`(Listed in part, to fit the 48000 characters the Judge reads. With a QA finding, a rejection, no plan or no traced evidence: 3 shots, listed first. With none: ${cleanShown}, in order; ${leftOut} left out.)`);

    // Everything else is whole and in its own order: the findings, and every beat.
    expect(a.digest).toContain('- [WARNING] CONTINUITY_RISK SH198: SH198: the coat changes colour (test)');
    expect(sectionOf(a.digest, 'Beats').map((l) => l.split(' ')[1])).toEqual(Array.from({ length: 50 }, (_, i) => `VB${pad(i + 1)}`));

    // What was left out is reported with the artifact.
    const lineChars = shotLine(1).length + 1;
    // The three flagged shots end the whole digest, past the bound: a cut of its end lost exactly them.
    expect(a.digestCut!.fullChars - 3 * lineChars).toBeGreaterThan(LISTED_DIGEST_MAX_CHARS);
    expect(a.digestCut).toEqual({
      fullChars: a.digestCut!.fullChars,
      maxChars: LISTED_DIGEST_MAX_CHARS,
      cutChars: leftOut * lineChars,
      tailChars: 0,
      listings: [{ section: 'Shots', unit: 'shot', lines: 200, faults: 3, faultsLeftOut: 0, cleanLeftOut: leftOut }],
    });
    // No more was left out than the bound asked for: the digest is full to within two lines (a line that did not fit,
    // and the room kept for the left-out lines at their longest).
    expect(LISTED_DIGEST_MAX_CHARS - a.digest.length).toBeLessThan(2 * lineChars);
    expect(digestCutWords(a.digestCut!)).toBe(`The Judge read this in part. Left out: ${leftOut} clean shots; every line with a fault or a flag was read (${a.digestCut!.fullChars} characters, over the 48000 the Judge reads).`);
  });

  it('a shot with no plan is a fault too: kept, and written before the flags, as the one line says', async () => {
    const a = await storyboard({ shots: 200, findings: [warning('SH198')], unplanned: ['SH200'] });
    const shots = sectionOf(a.digest, 'Shots');
    expect(shots[0]).toContain('With a QA finding, a rejection, no plan or no traced evidence: 2 shots, listed first. With none: ');
    expect(shots.slice(1, 4)).toEqual([shotLine(200), shotLine(198), shotLine(1)]);
    expect(a.digestCut!.listings).toEqual([{ section: 'Shots', unit: 'shot', lines: 200, faults: 2, faultsLeftOut: 0, cleanLeftOut: 200 - (shots.length - 1) }]);
  });

  it('a storyboard that fits is written whole and in story order, as it always was, and reports no cut', async () => {
    const a = await storyboard({ shots: 12, findings: [warning('SH012')], untraced: ['SH011'] });
    expect(sectionOf(a.digest, 'Shots')).toEqual(Array.from({ length: 12 }, (_, i) => shotLine(i + 1)));
    expect(a.digest).not.toContain('Listed in part');
    expect('digestCut' in a).toBe(false);
    // The whole text, character for character, as it was before a list could be shortened (checked against that code).
    expect(a.digest).toBe(
      [
        '## Facts\n3 beats, 12 shots over 48 s; approach PLANNED; forecast $12.50 (0 unpriced shots); narration GATE_APPROVED\n',
        '## Live QA\n- [WARNING] CONTINUITY_RISK SH012: SH012: the coat changes colour (test)\n',
        '## Rhythm\n{"medianShotMs":4000}\n',
        '## Evidence coverage\n11/12 factual shots traced; untraced: SH011\n',
        `## Beats\n${[1, 2, 3].map((n) => `- VB00${n} STAGED_SCENE DOCUMENTED 16 s: Beat ${n}`).join('\n')}\n`,
        `## Shots\n${Array.from({ length: 12 }, (_, i) => shotLine(i + 1)).join('\n')}\n`,
      ].join('\n'),
    );
  });

  it('when the lines with a fault or a flag do not fit by themselves, the ones left out are counted too, never dropped silently', async () => {
    const a = await storyboard({ shots: 200, findings: Array.from({ length: 200 }, (_, i) => warning(`SH${pad(i + 1)}`)) });
    expect(a.digest.length).toBeLessThanOrEqual(LISTED_DIGEST_MAX_CHARS);
    const [shots] = a.digestCut!.listings.filter((l) => l.section === 'Shots');
    expect(shots).toMatchObject({ lines: 200, faults: 200, cleanLeftOut: 0 });
    expect(shots!.faultsLeftOut).toBeGreaterThan(0);
    const listed = sectionOf(a.digest, 'Shots');
    expect(listed[0]).toContain(`With a QA finding, a rejection, no plan or no traced evidence: ${200 - shots!.faultsLeftOut} shots, listed first (${shots!.faultsLeftOut} more left out). With none: 0, in order; 0 left out.`);
    expect(listed).toHaveLength(1 + 200 - shots!.faultsLeftOut);
    const words = digestCutWords(a.digestCut!);
    expect(words).toContain(`${shots!.faultsLeftOut} shots with a fault or a flag`);
    expect(words).not.toContain('every line with a fault or a flag was read');
  });
});

/**
 * A finished render of `n` scenes: the look judge noted an issue in every scene, and code changed each one. `scoreAt`
 * gives a scene's look score by its index (as before when left out: the last scene 4, the rest 7, against a bar of 6).
 */
function renderDeps(n: number, scoreAt: (i: number) => number = (i) => (i === n - 1 ? 4 : 7)): Pick<ArtifactDeps, 'db'> {
  const ids = Array.from({ length: n }, (_, i) => `sc-${pad(i + 1)}`);
  const report = {
    durationMs: n * 4000,
    costs: { spentUsd: 4.06, ceilingUsd: 25 },
    checks: [{ name: 'probe', ok: true, detail: 'h264, 1080p' }],
    // The last scene is under the bar (a fault); every other scene carries a note (a flag).
    look: { threshold: 6, scenes: ids.map((id, i) => ({ id, shotKey: `SH${pad(i + 1)}`, score: scoreAt(i), ok: scoreAt(i) >= 6, issues: [`Scene ${i + 1}: `.padEnd(180, 'y')] })) },
    castPlan: { characters: [] },
    missingCast: [],
    scenes: { list: ids.map((id, i) => ({ id, shotKey: `SH${pad(i + 1)}`, template: 'stage', source: 'choreography', notes: [`Scene ${i + 1}: moved `.padEnd(150, 'z')] })) },
  };
  // The scene before the last has nobody on stage (a fault of the spec).
  const spec = { scenes: [{ id: ids[n - 2], shotKey: `SH${pad(n - 1)}`, template: 'stage', startMs: 0, endMs: 4000, params: { actors: [] } }] };
  const row = { id: 'render-1', storyboardId: 'board-1', storyboardVersion: 2, createdAt: new Date('2026-12-20T00:00:00Z'), report, spec };
  return { db: { animationRender: { findFirst: async () => row, count: async () => 1 } } as unknown as Database };
}

describe('the render digest the Judge reads (KI-899)', () => {
  it('scenes with a measured fault are written first in both scene lists, and the two lists stop at the same scene', async () => {
    const a = (await renderArtifact(renderDeps(210), 'project-1', 'render-1'))!;
    expect(a.digestCut!.fullChars).toBeGreaterThan(LISTED_DIGEST_MAX_CHARS);
    expect(a.digest.length).toBeLessThanOrEqual(LISTED_DIGEST_MAX_CHARS);
    const look = sectionOf(a.digest, 'Look judge (bar 6/10)');
    const scenes = sectionOf(a.digest, 'Scenes (what code changed)');
    expect(look[1]).toMatch(/^- sc-210 4\/10 UNDER THE BAR: /);
    expect(look[2]).toMatch(/^- sc-001 7\/10: /);
    // Under the bar (sc-210) and nobody on stage (sc-209): both first in the list of what code changed.
    expect(scenes.slice(1, 4).map((l) => l.split(' ')[1])).toEqual(['sc-209', 'sc-210', 'sc-001']);
    // Line by line across the two lists: they stop within a scene of each other.
    const last = (lines: string[]) => Number(lines.at(-1)!.slice(5, 8));
    expect(Math.abs(last(look) - last(scenes))).toBeLessThanOrEqual(1);
    expect(a.digestCut!.tailChars).toBe(0);
    expect(a.digestCut!.listings.map((l) => [l.section, l.unit, l.lines, l.faults, l.cleanLeftOut])).toEqual([
      ['Look judge (bar 6/10)', 'scene', 210, 210, 0],
      ['Scenes (what code changed)', 'scene', 210, 210, 0],
    ]);
    // Every line here carries a flag, so flags are among what was left out: said, not hidden.
    expect(a.digestCut!.listings.every((l) => l.faultsLeftOut > 0)).toBe(true);
    expect(look[0]).toContain('more left out). With none: 0, in order; 0 left out.)');
  });

  it('a scene the look judge calls broken is said so, and is the last a digest over its bound leaves out (KI-900)', async () => {
    // Every scene under the bar, as story 1's renders score against a bar of 8; three of them broken, late in the story.
    const brokenAt = new Set([150, 175, 209]);
    const a = (await renderArtifact(renderDeps(210, (i) => (brokenAt.has(i) ? 2 : 5)), 'project-1', 'render-1'))!;
    expect(a.digestCut!.fullChars).toBeGreaterThan(LISTED_DIGEST_MAX_CHARS);
    const look = sectionOf(a.digest, 'Look judge (bar 6/10)');
    expect(look.slice(1, 5).map((l) => l.split(': ')[0])).toEqual(['- sc-151 2/10 BROKEN (3 or lower)', '- sc-176 2/10 BROKEN (3 or lower)', '- sc-210 2/10 BROKEN (3 or lower)', '- sc-001 5/10 UNDER THE BAR']);
    // Under-the-bar scenes were left out for want of room, a broken one never.
    expect(a.digestCut!.listings.find((l) => l.section === 'Look judge (bar 6/10)')!.faultsLeftOut).toBeGreaterThan(0);
    expect(look.filter((l) => l.includes('BROKEN'))).toHaveLength(3);
    // The list of what code changed keeps the same scenes first, so both of a broken scene's lines are read.
    expect(sectionOf(a.digest, 'Scenes (what code changed)').slice(1, 5).map((l) => l.split(' ')[1])).toEqual(['sc-151', 'sc-176', 'sc-210', 'sc-001']);
    // A broken scene in a render that fits: said in place, the list in the story's order.
    const fits = (await renderArtifact(renderDeps(8, (i) => (i === 2 ? 3 : i === 5 ? 4 : 7)), 'project-1', 'render-1'))!;
    expect(sectionOf(fits.digest, 'Look judge (bar 6/10)').map((l) => l.split(': ')[0])).toEqual(['- sc-001 7/10', '- sc-002 7/10', '- sc-003 3/10 BROKEN (3 or lower)', '- sc-004 7/10', '- sc-005 7/10', '- sc-006 4/10 UNDER THE BAR', '- sc-007 7/10', '- sc-008 7/10']);
  });

  it('a render that fits is written as it always was', async () => {
    const a = (await renderArtifact(renderDeps(8), 'project-1', 'render-1'))!;
    expect(sectionOf(a.digest, 'Scenes (what code changed)').map((l) => l.split(' ')[1])).toEqual(Array.from({ length: 8 }, (_, i) => `sc-${pad(i + 1)}`));
    expect(a.digest).not.toContain('Listed in part');
    expect('digestCut' in a).toBe(false);
    // The whole text, character for character, as it was before a list could be shortened (checked against that code).
    const eight = Array.from({ length: 8 }, (_, i) => i + 1);
    expect(a.digest).toBe(
      [
        '## Facts\n32 s; spent $4.06 of $25; 1 empty scene(s); 0 missing cast item(s)\n',
        '## Automatic checks\n- [PASS] probe: h264, 1080p\n',
        `## Look judge (bar 6/10)\n${eight.map((n) => `- sc-00${n} ${n === 8 ? '4/10 UNDER THE BAR' : '7/10'}: ${`Scene ${n}: `.padEnd(180, 'y')}`).join('\n')}\n`,
        '## Cast\n- none\n',
        '## Missing cast\n- none\n',
        `## Scenes (what code changed)\n${eight.map((n) => `- sc-00${n} stage/choreography: ${`Scene ${n}: moved `.padEnd(150, 'z')}`).join('\n')}\n`,
      ].join('\n'),
    );
  });
});

describe('a digest with no list to shorten (KI-899)', () => {
  const architecture = async (notes: number) => {
    const row = { id: 'arch-1', version: 4, estimatedDurationSec: 400, targetDurationSec: 420, qualityPassed: true, qualityReport: { checks: [] }, content: 'c'.repeat(15_000), notes: 'n'.repeat(notes) };
    const deps = { db: { storyArchitecture: { findFirst: async () => row } } } as unknown as ArtifactDeps;
    return (await loadGateArtifact(deps, 'project-1', 'STORY'))!;
  };

  it('is cut at its end as before, with a marker that counts the cut, and reports it', async () => {
    const a = await architecture(12_000);
    const cut = a.digestCut!;
    const mark = `\n… [digest cut: ${cut.tailChars} more characters]`;
    expect(a.digest.endsWith(mark)).toBe(true);
    // The marker is inside the bound: a cut digest is never longer than the bound (it was the bound and a short
    // marker before, and the commission gate's own test still holds a digest to that).
    expect(a.digest.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    expect(DIGEST_MAX_CHARS - a.digest.length).toBeLessThan(5);
    // What the marker counts is exactly what is not there: the text shown and the count add up to the whole.
    const shown = a.digest.length - mark.length;
    expect(cut).toEqual({ fullChars: shown + cut.tailChars, maxChars: DIGEST_MAX_CHARS, cutChars: cut.tailChars, tailChars: cut.tailChars, listings: [] });
    expect(cut.tailChars).toBeGreaterThan(0);
    // It is the whole digest's own start that is shown: the same text as with a one-letter brief, the brief longer.
    const head = (await architecture(1)).digest.slice(0, -2);
    expect(a.digest.slice(0, shown)).toBe(`${head}${'n'.repeat(shown - head.length)}`);
    expect(digestCutWords(cut)).toBe(`The Judge read this in part. Left out: the last ${cut.tailChars} characters (${cut.fullChars} characters, over the 24000 the Judge reads).`);
  });

  it('is never longer than the bound, by one character over it or by many', async () => {
    // With a brief of one letter the digest is whole; each letter more makes it one character longer.
    const whole = (await architecture(1)).digest.length;
    for (const over of [-1, 0, 1, 2, 40, 41, 5000, 400_000]) {
      const a = await architecture(DIGEST_MAX_CHARS - whole + 1 + over);
      expect(a.digest.length, `${over} over`).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
      expect(a.digestCut === undefined, `${over} over`).toBe(over <= 0);
      if (over > 0) expect(a.digest, `${over} over`).toMatch(/\n… \[digest cut: \d+ more characters\]$/);
      else expect(a.digest).not.toContain('[digest cut');
    }
  });
});

describe('a digest whose text outside its lists is over the bound by itself (KI-899)', () => {
  it('leaves out every line of its lists and cuts its end, within the bound, and records both', async () => {
    // 200 blocking findings of 250 characters, which are never shortened: their section alone is over the bound, and it
    // comes before the lists.
    const findings = Array.from({ length: 200 }, (_, i) => ({ ...warning(`SH${pad(i + 1)}`), severity: 'BLOCKING' as const, detail: 'd'.repeat(250) }));
    const a = await storyboard({ shots: 200, findings });
    expect(a.digest.length).toBeLessThanOrEqual(LISTED_DIGEST_MAX_CHARS);
    expect(a.digest).toMatch(/\n… \[digest cut: \d+ more characters\]$/);
    expect(a.digest).not.toContain('## Shots');
    const cut = a.digestCut!;
    expect(cut.tailChars).toBeGreaterThan(0);
    expect(cut.listings).toEqual([
      { section: 'Beats', unit: 'beat', lines: 50, faults: 50, faultsLeftOut: 50, cleanLeftOut: 0 },
      { section: 'Shots', unit: 'shot', lines: 200, faults: 200, faultsLeftOut: 200, cleanLeftOut: 0 },
    ]);
    expect(cut.cutChars).toBeGreaterThan(cut.tailChars);
    expect(digestCutWords(cut)).toBe(`The Judge read this in part. Left out: 50 beats with a fault or a flag, 200 shots with a fault or a flag and the last ${cut.tailChars} characters (${cut.fullChars} characters, over the 48000 the Judge reads).`);
  });
});

describe('the findings a digest gives (KI-977)', () => {
  const KINDS = ['CONTINUITY_RISK', 'MUST_SHOW_DROPPED', 'ANACHRONISM_RISK', 'VISUAL_IMPLICATION', 'LONG_HOLD'];
  const many = (n: number, chars = 180, shots = 107) =>
    Array.from({ length: n }, (_, i) => ({ kind: KINDS[i % KINDS.length]!, severity: 'WARNING', ref: `SH${pad((i % shots) + 1)}`, detail: `Warning ${i + 1} (test) `.padEnd(chars, 'w') }));

  it('are one line each while they fit, and none is said so', () => {
    expect(findingsDigest([])).toBe('- no findings');
    expect(findingsDigest([{ kind: 'TAKE_REJECTED', severity: 'BLOCKING', ref: '#3', detail: 'rejected (test)' }, { kind: 'PACE', severity: 'WARNING', ref: null, detail: 'slow (test)' }])).toBe('- [BLOCKING] TAKE_REJECTED #3: rejected (test)\n- [WARNING] PACE: slow (test)');
  });

  it('are counted by kind when they do not fit: how many, every key, three examples, in at most 6,000 characters', () => {
    const lines = findingsDigest(many(169)).split('\n');
    expect(lines.join('\n').length).toBeLessThanOrEqual(FINDINGS_MAX_CHARS);
    expect(lines).toHaveLength(1 + KINDS.length);
    expect(lines[0]).toBe('(169 warnings, counted by kind to leave room for the rest:)');
    expect(lines[1]).toMatch(/^- \[WARNING\] CONTINUITY_RISK, 34 in all \(SH001, SH006, /);
    expect(lines[1]!.split(' | ')).toHaveLength(3);
    const keys = new Set(lines.flatMap((l) => l.match(/SH\d{3}/g) ?? []));
    expect(keys.size).toBe(107);
  });

  it('stay under 6,000 characters with 400 warnings, and with more keys than there is room for', () => {
    expect(findingsDigest(many(400)).length).toBeLessThanOrEqual(FINDINGS_MAX_CHARS);
    const crowded = findingsDigest(many(4000, 180, 900));
    expect(crowded.length).toBeLessThanOrEqual(FINDINGS_MAX_CHARS);
    expect(crowded).toMatch(/CONTINUITY_RISK, 800 in all \(SH001, .*and \d+ more\)/);
  });

  it('give every blocking finding whole, before the warnings, whatever room it takes', () => {
    const blocking = Array.from({ length: 30 }, (_, i) => ({ kind: 'CLAIM_INVALID', severity: 'BLOCKING', ref: `SH${pad(i + 1)}`, detail: `Fault ${i + 1} (test) `.padEnd(260, 'b') }));
    const told = findingsDigest([...many(200), ...blocking]);
    expect(told.split('\n').slice(0, 30)).toEqual(blocking.map((f) => `- [BLOCKING] CLAIM_INVALID ${f.ref}: ${f.detail}`));
    expect(told).toContain('(200 warnings, counted by kind to leave room for the rest:)\n- [WARNING] CONTINUITY_RISK, 40 in all');
  });

  it("a storyboard of story 1's size (83 beats, 107 shots, 169 warnings) is read whole: every beat, every shot and each kind of warning", async () => {
    const a = await storyboard({ shots: 107, beats: 83, findings: many(169) as StoryboardQaFinding[], untraced: ['SH107'] });
    expect('digestCut' in a).toBe(false);
    expect(a.digest.length).toBeLessThanOrEqual(LISTED_DIGEST_MAX_CHARS);
    expect(sectionOf(a.digest, 'Shots')).toEqual(Array.from({ length: 107 }, (_, i) => expect.stringMatching(new RegExp(`^- SH${pad(i + 1)} .*${described(i + 1)}$`))));
    expect(sectionOf(a.digest, 'Beats')).toHaveLength(83);
    expect(sectionOf(a.digest, 'Live QA').join('\n').length).toBeLessThanOrEqual(FINDINGS_MAX_CHARS);
    expect(a.digest).toContain('## Rhythm\n');
    expect(a.digest).toContain('## Evidence coverage\n106/107');
    // The pre-check's facts are the findings themselves, whatever the text says of them.
    expect(a.facts.gate === 'STORYBOARD' && a.facts.storyboardFindings).toHaveLength(169);
  });
});

/**
 * A client that answers what one judgement asks of the database (the project, its spend, the ledger row of the
 * Judge's call, the judgement and its event), and keeps what was written.
 */
function judgeDb() {
  const events: { message: string; data: Record<string, unknown> }[] = [];
  const ledger: { request: Record<string, unknown> }[] = [];
  const project = { id: 'project-1', slug: 'the-heist', title: 'The Heist', topic: 'A depot robbery', kind: 'FILM', targetMinutesMin: 4, targetMinutesMax: 7, channel: null, channelGuideId: null, format: null };
  const tx = {
    judgement: { create: async ({ data }: { data: Record<string, unknown> }) => ({ id: 'judgement-1', ...data }) },
    projectEvent: { create: async ({ data }: { data: { message: string; data: Record<string, unknown> } }) => void events.push(data) },
  };
  const db = {
    project: { findUnique: async () => project },
    $queryRaw: async () => [{ total: null }],
    providerCall: {
      create: async ({ data }: { data: { request: Record<string, unknown> } }) => {
        ledger.push(data);
        return { id: 'call-1' };
      },
      update: async () => ({}),
      findUnique: async () => ({ actualCostUsd: null, estimatedCostUsd: 0.05 }),
    },
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  } as unknown as Database;
  return { db, events, ledger };
}

const judged = async (artifact: GateArtifact) => {
  const { db, events, ledger } = judgeDb();
  const ai = new FakeStudioAI();
  const unused = async () => {
    throw new Error('not used');
  };
  const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } });
  const result = (await judge.judge('project-1', 'STORYBOARD', { level: 'L1', advisory: false, capUsd: 30, artifact }))!;
  return { result, event: events[0]!, request: ledger[0]?.request, prompt: ai.judgePrompts.STORYBOARD?.[0] };
};

describe('a judgement of a digest read in part (KI-899)', () => {
  it('keeps what was left out with the judgement (its event and its ledger row), and says so on its line', async () => {
    const artifact = await storyboard({ shots: 200, findings: [warning('SH198')], untraced: ['SH200'] });
    const { result, event, request, prompt } = await judged(artifact);
    expect(result.judgement).toMatchObject({ verdict: 'PASS', precheck: false });
    // The Judge's model read the flagged last shots.
    expect(prompt).toContain(shotLine(198));
    expect(prompt).toContain(shotLine(200));
    expect(event.data.digest).toEqual(artifact.digestCut);
    expect(digestCutOf(event.data)).toEqual(artifact.digestCut);
    expect(request?.digest).toEqual(artifact.digestCut);
    expect(event.message).toMatch(/^Judge on the storyboard v2: PASS \(score 8\.0\/10\) — read in part: /);
    expect(result.artifact.digestCut).toEqual(artifact.digestCut);
    // The activity log says it under the judgement's line.
    expect(activityDetail({ source: 'JUDGEMENT_RECORDED', message: event.message, data: event.data })).toBe(digestCutWords(artifact.digestCut!));
  });

  it('records nothing for a digest read whole, nor for a pre-check (code answers from the facts, which are whole)', async () => {
    const whole = await judged(await storyboard({ shots: 12, findings: [warning('SH012')] }));
    expect(whole.result.judgement.precheck).toBe(false);
    expect('digest' in whole.event.data).toBe(false);
    expect('digest' in whole.request!).toBe(false);
    expect(whole.event.message).not.toContain('read in part');
    expect(activityDetail({ source: 'JUDGEMENT_RECORDED', message: whole.event.message, data: whole.event.data })).toBeNull();

    // A rejected shot sends the storyboard back before any model call: nobody read the digest.
    const sentBack = await judged(await storyboard({ shots: 200, rejected: ['SH199'] }));
    expect(sentBack.result.judgement).toMatchObject({ verdict: 'SEND_BACK', precheck: true });
    expect(sentBack.result.artifact.digestCut).toBeDefined();
    expect(sentBack.prompt).toBeUndefined();
    expect('digest' in sentBack.event.data).toBe(false);
    expect(sentBack.event.message).not.toContain('read in part');
  });
});

describe('a recorded cut, read back (KI-899)', () => {
  const cut: DigestCut = {
    fullChars: 41_200,
    maxChars: 24_000,
    cutChars: 17_950,
    tailChars: 300,
    listings: [
      { section: 'Shots', unit: 'shot', lines: 120, faults: 9, faultsLeftOut: 1, cleanLeftOut: 40 },
      { section: 'Beats', unit: 'beat', lines: 30, faults: 2, faultsLeftOut: 0, cleanLeftOut: 1 },
    ],
  };

  it('says what was left out, the lines with a fault first, then the clean ones, then the end', () => {
    expect(digestCutWords(cut)).toBe('The Judge read this in part. Left out: 1 shot with a fault or a flag, 40 clean shots, 1 clean beat and the last 300 characters (41200 characters, over the 24000 the Judge reads).');
  });

  it("reads a judgement event's data, and nothing from one that records no cut or an unreadable one", () => {
    expect(digestCutOf({ judgementId: 'j', digest: cut })).toEqual(cut);
    expect(digestCutOf({ judgementId: 'j' })).toBeNull();
    expect(digestCutOf({ digest: { fullChars: 'many' } })).toBeNull();
    expect(digestCutOf(null)).toBeNull();
    expect(activityDetail({ source: 'JUDGEMENT_RECORDED', message: null, data: { gate: 'STORYBOARD', verdict: 'PASS', digest: cut } })).toBe(digestCutWords(cut));
    // Any other line's data is not read for one.
    expect(activityDetail({ source: 'STATUS_CHANGED', message: null, data: { digest: cut } })).toBeNull();
  });
});

describe('what nobody checked is never passed to the model as clean (KI-908)', () => {
  const rowOf = (report: unknown) => ({ id: 'render-1', storyboardId: 'board-1', storyboardVersion: 2, createdAt: new Date('2026-12-20T00:00:00Z'), report, spec: { scenes: [] } });
  const depsOf = (report: unknown) => ({ db: { animationRender: { findFirst: async () => rowOf(report), count: async () => 1 } } as unknown as Database });

  it('a finished render without a report (none stored, or an empty one) carries no facts: the pre-check gives it to a person', async () => {
    for (const report of [null, {}, []]) {
      const a = (await renderArtifact(depsOf(report), 'project-1', 'render-1'))!;
      expect(a.facts, JSON.stringify(report)).toEqual({ gate: 'ANIMATION' });
    }
    for (const report of [{ durationMs: 4000 }, { checks: [] }, { checks: [{ name: 'probe', ok: true, detail: 'h264' }] }]) {
      const a = (await renderArtifact(depsOf(report), 'project-1', 'render-1'))!;
      expect(a.facts, JSON.stringify(report)).toMatchObject({ gate: 'ANIMATION', render: { failedChecks: [] } });
    }
  });

  it("the scenes the look judge never scored are counted in the digest's facts and carried in the render's", async () => {
    const report = { checks: [{ name: 'probe', ok: true, detail: 'h264' }, { name: 'look', ok: false, detail: '2 scene(s) were not judged: SH004, SH009' }], look: { threshold: 6, scenes: [], unjudged: [{ id: 'S4', shotKey: 'SH004' }, { id: 'SH009', shotKey: null }] } };
    const a = (await renderArtifact(depsOf(report), 'project-1', 'render-1'))!;
    expect(a.digest).toContain('2 scene(s) the look judge never scored (SH004, SH009)');
    expect(a.facts).toMatchObject({ render: { lookUnjudged: [{ id: 'S4', shotKey: 'SH004' }, { id: 'SH009', shotKey: null }] } });
  });
});
