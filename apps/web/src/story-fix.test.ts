import type { ProjectDetailView, QualityReport, StoryArchitectureView, StoryView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { StoryActions } from './pages/StoryPage.tsx';
import {
  ASKED,
  BRIEF_CHARS,
  CORRECT_LEAD,
  MINE_LEAD,
  STORY_FIX_WORDS,
  askedIn,
  chosenFor,
  noteToSend,
  storyApprovalGoes,
  structureApprovalGoes,
  storyFix,
  wholeBrief,
} from './story-fix.ts';

/** What a failed story step offers first (KI-974): new answers where the answers failed the check, else today's Retry. */

const FEW = { label: 'Story candidates', detail: '9 candidates (expected 15–30)' };
const QUIET = { label: 'Human stories', detail: '2: S03 names nobody; S07 names nobody' };
const report = (...failed: { label: string; detail: string }[]): QualityReport => ({
  passed: false,
  generatedAt: '2026-12-25T00:00:00.000Z',
  checks: [
    ...failed.map((c, i) => ({ id: `c${i}`, status: 'FAIL' as const, metric: null, threshold: null, ...c })),
    { id: 'ok', label: 'Evidence', status: 'WARN', detail: 'A warning is not a finding', metric: null, threshold: null },
  ],
  normalizations: [],
  coherenceIssues: [],
});
const errorOf = (what: 'mining' | 'architecture', version: number, ...failed: { label: string; detail: string }[]) =>
  `NonRetryableError: Story ${what} quality gate failed: ${failed.map((c) => `${c.label} (${c.detail})`).join('; ')}. ` +
  `${what === 'mining' ? 'Pack' : 'Architecture'} v${version} saved as DRAFT for inspection.`;

/** The story page's view after a failed step: pack v1 (or a failed v2), and, for a structure, its draft v2. */
function view(o: { packDraft?: boolean; draft?: boolean; shown?: number; revise?: boolean; packOfDraft?: number; notes?: string; olderPack?: boolean; preferences?: unknown }): StoryView {
  const notes = o.notes ?? null;
  const pack = { id: 'p', version: o.packDraft ? 2 : 1, status: o.packDraft ? 'DRAFT' : 'IN_REVIEW', qualityReport: report(FEW, QUIET), notes };
  const arch = { id: 'a', version: 2, status: 'DRAFT', packVersion: o.packOfDraft ?? 1, qualityReport: report(QUIET), notes, stats: { preferences: o.preferences ?? null } };
  const old = { id: 'b', version: 1, status: 'SUPERSEDED', packVersion: 1, qualityReport: report(FEW), stats: { preferences: { centralQuestion: 'Of the older one?' } } };
  return {
    packs: [pack],
    pack: o.olderPack ? { ...pack, version: 1, status: 'SUPERSEDED' } : pack,
    architectures: o.draft ? [arch, old] : [],
    architecture: o.draft ? (o.shown === 1 ? old : arch) : null,
    editorial: { revise: { allowed: o.revise ?? true, reason: null }, angles: { allowed: false, reason: null }, poolKeys: [], reserveKeys: [] },
    selection: { count: 6, min: 5, max: 10, problem: null },
    exploration: null,
    explorations: [],
    editable: false,
  } as unknown as StoryView;
}

describe('the first button of a failed story step', () => {
  it('stories that failed their check: look again, told every failed check', () => {
    const fix = storyFix('STORY_MINING', errorOf('mining', 2, FEW, QUIET), view({ packDraft: true }));
    expect(fix).toMatchObject({ main: 'MINE_AGAIN', brief: { left: 0 } });
    if (fix.main !== 'MINE_AGAIN') throw new Error('unreachable');
    expect(fix.brief.text).toBe(
      `${MINE_LEAD}\n- Story candidates: 9 candidates (expected 15–30)\n- Human stories: 2: S03 names nobody; S07 names nobody\n\n${ASKED} `,
    );
    // Nothing was written after it: it is not sent. What is typed there is.
    expect(noteToSend(fix.brief.text)).toMatch(/S07 names nobody$/);
    expect(noteToSend(`${fix.brief.text}The guard.`)).toMatch(/\n\nAlso asked for: The guard\.$/);
    expect([noteToSend(` ${ASKED} `), noteToSend(' Find the guard. ')]).toEqual(['', 'Find the guard.']);
    expect(fix.brief.text).not.toContain('A warning');
  });

  it('a structure that failed its check: its own draft is corrected, told what failed', () => {
    const fix = storyFix('STORY_ARCHITECTING', errorOf('architecture', 2, QUIET), view({ draft: true }));
    expect(fix).toMatchObject({ main: 'CORRECT', baseVersion: 2, findings: ['Human stories: 2: S03 names nobody; S07 names nobody'] });
    if (fix.main === 'CORRECT') expect(fix.brief.text).toBe(`${CORRECT_LEAD}\n- ${fix.findings[0]}`);
  });

  const failed = errorOf('mining', 2, FEW, QUIET);
  const noteAfter = (notes: string): string => {
    const fix = storyFix('STORY_MINING', failed, view({ packDraft: true, notes }));
    if (fix.main !== 'MINE_AGAIN') throw new Error('unreachable');
    return fix.brief.text;
  };

  it('what was asked for in the search that failed is in the new note, last and whole', () => {
    const asked = 'Tell it from the night guard, not the thieves.\nLeave the court out.';
    const first = storyFix('STORY_MINING', failed, view({ packDraft: true, notes: asked }));
    if (first.main !== 'MINE_AGAIN') throw new Error('unreachable');
    expect(first).toMatchObject({ askedUnread: false, brief: { left: 0 } });
    expect(first.brief.text).toMatch(/^The stories found last time failed/);
    expect(first.brief.text).toContain('\n- Story candidates: 9 candidates (expected 15–30)');
    expect(first.brief.text).toMatch(/\n\nAlso asked for: Tell it from the night guard, not the thieves\.\nLeave the court out\.$/);

    // The structure is corrected with what was asked of it, too; with nothing asked, its brief ends in the checks.
    const correct = (notes?: string) => storyFix('STORY_ARCHITECTING', errorOf('architecture', 2, QUIET), view({ draft: true, ...(notes ? { notes } : {}) }));
    expect(correct('Open with the auction.')).toMatchObject({ main: 'CORRECT', brief: { text: expect.stringMatching(/^This version failed the checks below\.[\s\S]*\n\nAlso asked for: Open with the auction\.$/) } });
    expect(correct()).toMatchObject({ main: 'CORRECT', brief: { text: expect.stringMatching(/S07 names nobody$/) } });
  });

  it.each<[string, string, (note: string) => string]>([
    ['at the end of the note', '', (n) => `${n}Tell it from the guard.`],
    ['at the end of what was asked before', 'Leave the court out.', (n) => `${n} Tell it from the guard.`],
    ['on a new line', 'Leave the court out.', (n) => `${n}\n\nTell it from the guard.`],
    ['as a point of their own, with a colon', 'Leave the court out.', (n) => `${n}\n- The guard: Tell it from the guard.`],
    ['under the checks, where the heading of their part was deleted', '', (n) => n.replace(`\n\n${ASKED} `, '\n- The guard: Tell it from the guard.')],
    ['above the checks', 'Leave the court out.', (n) => `Tell it from the guard.\n${n}`],
  ])('the words typed %s are kept when the search fails again and again, once, and no older check is', (_, asked, type) => {
    const third = noteAfter(noteToSend(noteAfter(noteToSend(type(noteAfter(asked))))));
    for (const once of ['Tell it from the guard.', ASKED, MINE_LEAD, '- Story candidates', '- Human stories', ...(asked ? [asked] : [])]) {
      expect(third.split(once), once).toHaveLength(2);
    }
    expect(third.indexOf('Tell it from the guard.')).toBeGreaterThan(third.indexOf(ASKED));
  });

  it('a check whose text has a line break is one line of the note, so that the next one does not take half of it for a wish', () => {
    const broken = { label: 'Myths', detail: '1: S04 The\nwager' };
    const v = view({ packDraft: true });
    const fix = storyFix('STORY_MINING', failed, { ...v, pack: { ...v.pack!, qualityReport: report(broken) } });
    expect(fix).toMatchObject({ main: 'MINE_AGAIN', brief: { sent: ['Myths: 1: S04 The wager'] } });
  });

  it('what was chosen for the structure goes with its correction, and never another version’s choices', () => {
    const preferences = { narrativeMode: 'INVESTIGATION', povStrategy: { type: 'INVESTIGATOR', description: 'reads the file' }, centralQuestion: 'Who paid for it?' };
    const gate = errorOf('architecture', 2, QUIET);
    expect(storyFix('STORY_ARCHITECTING', gate, view({ draft: true, preferences }))).toMatchObject({ main: 'CORRECT', preferences, askedUnread: false });
    expect(storyFix('STORY_ARCHITECTING', gate, view({ draft: true }))).toMatchObject({ main: 'CORRECT', preferences: undefined, askedUnread: false });
    // An older version is open: what the draft was asked for is not known here, and that is said.
    expect(storyFix('STORY_ARCHITECTING', gate, view({ draft: true, shown: 1, preferences }))).toMatchObject({ main: 'CORRECT', preferences: undefined, askedUnread: true });
    // Read as they are recorded: nothing chosen, or something this page does not know, is no choice.
    for (const saved of [null, undefined, {}, { narrativeMode: 'NO_SUCH_MODE' }, 'x']) {
      expect(chosenFor({ stats: { preferences: saved } } as unknown as StoryArchitectureView)).toBeUndefined();
    }
    expect(chosenFor(null)).toBeUndefined();
  });

  it('a note already full is sent as it was, and the page says no check is in it', () => {
    const asked = `Only this. ${'x'.repeat(4960)}`;
    const fix = storyFix('STORY_MINING', errorOf('mining', 2, FEW, QUIET), view({ packDraft: true, notes: asked }));
    expect(fix).toMatchObject({ main: 'MINE_AGAIN', brief: { text: asked, sent: [], left: 2 } });
    if (fix.main === 'MINE_AGAIN') expect(STORY_FIX_WORDS.left(fix.brief)).toMatch(/the failed checks are not in it/);
  });

  it('another version of the stories open on the page: what was asked for is not known, and that is said', () => {
    const fix = storyFix('STORY_MINING', errorOf('mining', 2, FEW), view({ packDraft: true, olderPack: true, notes: 'For the older pack' }));
    expect(fix).toMatchObject({ main: 'MINE_AGAIN', askedUnread: true });
    if (fix.main === 'MINE_AGAIN') expect(fix.brief.text).not.toContain('For the older pack');
  });

  it('reads only a person’s own words out of an earlier note', () => {
    expect(askedIn(null)).toBe('');
    expect(askedIn('  Find the guard.  ')).toBe('Find the guard.');
    expect(askedIn(`${MINE_LEAD}\n- Story candidates (9 candidates)\n(2 more findings left out here for room.)`)).toBe('');
    // A list of their own under the checks is theirs, with a colon too where the names of the checks are known.
    expect(askedIn(`${CORRECT_LEAD}\n- Human stories: 2 name nobody\n- keep the guard`)).toBe('- keep the guard');
    expect(askedIn(`${CORRECT_LEAD}\n- Human stories (2 name nobody)\n- The guard: keep him`, ['Human stories'])).toBe('- The guard: keep him');
  });

  it('another version open on the page: the findings come from the error, never from that version', () => {
    const fix = storyFix('STORY_ARCHITECTING', errorOf('architecture', 2, QUIET), view({ draft: true, shown: 1 }));
    expect(fix).toMatchObject({ main: 'CORRECT', baseVersion: 2, findings: ['Human stories (2: S03 names nobody; S07 names nobody)'] });
  });

  it('an error cut at its 4,000 characters loses its last, broken finding only', () => {
    const cut = errorOf('mining', 2, FEW, QUIET).split(' names nobody; S07')[0]!;
    const fix = storyFix('STORY_MINING', cut, view({}));
    expect(fix).toMatchObject({ main: 'MINE_AGAIN', findings: ['Story candidates (9 candidates (expected 15–30))'] });
  });

  it('anything else keeps today’s Retry: it uses the answers already paid for', () => {
    const gate = errorOf('architecture', 2, QUIET);
    const cases: [string, string | null, string | null, StoryView][] = [
      ['the service was down', 'STORY_MINING', 'ProviderError: [anthropic] overloaded (529)', view({})],
      ['the account is out of credit', 'STORY_ARCHITECTING', 'ProviderError: [anthropic] Your credit balance is too low', view({ draft: true })],
      ['the job’s money ceiling', 'STORY_MINING', 'CostCeilingError: Story mining stopped: estimated spend $6.10 exceeds the per-job ceiling of $6', view({ packDraft: true })],
      ['the per-job ceiling at the structure', 'STORY_ARCHITECTING', 'CostCeilingError: Story architecture stopped: estimated spend $5.10 exceeds the per-job ceiling of $5', view({ draft: true })],
      ['no error to read', 'STORY_MINING', null, view({ packDraft: true })],
      ['another step’s check', 'RESEARCHING', 'Research quality gate failed: Sources (2)', view({})],
      ['nothing failed', null, null, view({})],
      ['the page has not read the new draft yet', 'STORY_ARCHITECTING', errorOf('architecture', 3, QUIET), view({ draft: true })],
      ['a revision is refused now', 'STORY_ARCHITECTING', gate, view({ draft: true, revise: false })],
      ['its draft is of older stories', 'STORY_ARCHITECTING', gate, view({ draft: true, packOfDraft: 7 })],
      ['no draft was kept', 'STORY_ARCHITECTING', gate, view({})],
    ];
    for (const [why, failedFrom, error, v] of cases) expect(storyFix(failedFrom, error, v), why).toEqual({ main: 'RETRY' });
  });
});

describe('the brief', () => {
  it('names whole findings only, as many as fit, and says how many are left', () => {
    const findings = Array.from({ length: 9 }, (_, i) => `Check ${i + 1}: ${'x'.repeat(980)} end${i + 1}`);
    const brief = wholeBrief('Fix these:', findings)!;
    expect(brief.text.length).toBeLessThanOrEqual(BRIEF_CHARS);
    expect([brief.sent.length, brief.left]).toEqual([4, 5]);
    for (const f of brief.sent) expect(brief.text).toContain(`\n- ${f}`);
    expect(brief.text).toMatch(/\n\(5 more findings left out here for room\.\)$/);
    // One too long for the room is left out whole; a later one that fits is still named.
    const mixed = wholeBrief('Fix these:', ['y'.repeat(6000), 'Runtime: too long'])!;
    expect(mixed).toMatchObject({ sent: ['Runtime: too long'], left: 1 });
    expect(mixed.text).toBe('Fix these:\n- Runtime: too long\n(1 more finding left out here for room.)');
  });

  it('says a finding listed twice once, and is none when nothing fits or nothing was found', () => {
    expect(wholeBrief('Fix:', ['a', 'a ', '', 'b'])).toEqual({ text: 'Fix:\n- a\n- b', sent: ['a', 'b'], left: 0 });
    expect(wholeBrief('Fix:', ['y'.repeat(6000)])).toBeNull();
    expect(wholeBrief('Fix:', [' '])).toBeNull();
  });
});

describe('the failed box as the page draws it', () => {
  const html = (failedFromStatus: string, error: string, v: StoryView, status = 'FAILED') => {
    const project = {
      id: 'p1',
      slug: 'tulips',
      status,
      failedFromStatus,
      jobs: [{ id: 'j1', type: failedFromStatus === 'STORY_MINING' ? 'STORY_MINING' : 'STORY_ARCHITECTURE', status: 'FAILED', error }],
      events: [],
      actions: { rewindTargets: ['STORY_SELECTION'] },
    } as unknown as ProjectDetailView;
    const page = createElement(StoryActions, { project, view: v, running: false, onTab: () => {}, onVersion: () => {}, onArchitectureQueued: () => {} });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, page)));
  };

  it('stories that failed their check: the box is open with the note in it, its button first, the second look after it', () => {
    const out = html('STORY_MINING', errorOf('mining', 2, FEW, QUIET), view({ packDraft: true }));
    expect(out).toMatch(/<details class="text-sm" open="">/);
    expect(out).toMatch(/<textarea[^>]*aria-label="Brief for the mining pass"[^>]*>The stories found last time failed these checks/);
    const [again, same] = ['Look for the story again (about US$2 to 3)', 'Check the same answers again'].map((w) => out.indexOf(w));
    expect(again).toBeGreaterThan(0);
    expect(same).toBeGreaterThan(again!);
    // Not called free: saved answers of an older version of the studio are asked for, and paid for, again.
    expect(out).not.toMatch(/>Retry<|\(free\)/);
    expect(out).toContain('write it at the end of the note, after “Also asked for:”');
    expect(out).not.toContain(STORY_FIX_WORDS.askedUnread.MINE_AGAIN);
    expect(html('STORY_MINING', errorOf('mining', 2, FEW), view({ packDraft: true, olderPack: true }))).toContain(STORY_FIX_WORDS.askedUnread.MINE_AGAIN);
  });

  it('a structure that failed its check: "Have it corrected" first, the ways of before after it', () => {
    const out = html('STORY_ARCHITECTING', errorOf('architecture', 2, QUIET), view({ draft: true }));
    const at = ['Have it corrected (about US$1.50)', 'Check the same answers again', 'Back to story selection'].map((w) => out.indexOf(w));
    expect(at[0]).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(out).not.toContain(STORY_FIX_WORDS.askedUnread.CORRECT);
    const older = html('STORY_ARCHITECTING', errorOf('architecture', 2, QUIET), view({ draft: true, shown: 1 }));
    expect(older).toContain(STORY_FIX_WORDS.askedUnread.CORRECT);
  });

  it('another search says that it gives up an approved structure, and nothing of it before (KI-974)', () => {
    const gone = 'after this it needs a new structure (about US$1.50) and your approval again.';
    expect(storyApprovalGoes('STORY_APPROVED')).toContain(gone);
    for (const status of ['STORY_SELECTION', 'STORY_REVIEW', 'FAILED'] as const) {
      expect(storyApprovalGoes(status)).toBe('');
    }
    // On the page: in the box, before the button is tapped.
    expect(html('STORY_APPROVED', '', view({}), 'STORY_APPROVED')).toContain(gone);
    expect(html('STORY_REVIEW', '', view({}), 'STORY_REVIEW')).not.toContain(gone);
  });

  it('a revision towards an angle says that an approved story goes back to review, and nothing of it before', () => {
    expect(structureApprovalGoes('STORY_APPROVED')).toBe(
      ' The story is approved now: the new version goes back to review and needs your approval again.',
    );
    for (const status of ['STORY_SELECTION', 'STORY_REVIEW', 'FAILED'] as const) {
      expect(structureApprovalGoes(status)).toBe('');
    }
  });

  it('a service that was down: Retry as today, and the mining box there, closed and empty', () => {
    const out = html('STORY_MINING', 'ProviderError: [anthropic] overloaded (529)', view({}));
    // What it reuses is not promised across an update of the studio, which asks for some answers anew.
    expect(out).toContain('they are not paid again, unless the studio was updated since.');
    expect(out).toMatch(/>Retry</);
    expect(out).toContain('ProviderError: [anthropic] overloaded (529)');
    expect(out).toContain('Request another mining pass…');
    expect(out).not.toMatch(/<details class="text-sm" open/);
    expect(out).toMatch(/<textarea[^>]*aria-label="Brief for the mining pass"[^>]*><\/textarea>/);
    expect(out).not.toContain('Look for the story again');
  });
});
