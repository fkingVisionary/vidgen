import {
  OWNER_HOLD_WORDS,
  type ProjectDetailView,
  type QualityCheck,
  type ScriptEditorialActions,
  type ScriptVersionView,
  type ScriptView,
} from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SectionCard } from './components/script.tsx';
import { ScriptActions } from './pages/ScriptPage.tsx';
import { recordedAgain, scriptFix, scriptFixWords, sectionAsk } from './script-fix.ts';
import { BRIEF_CHARS } from './story-fix.ts';

/** What the script page offers when the checks stop the approval (KI-974): the fix, or the fact check that is due. */

const yes = { allowed: true, reason: null };
const no = { allowed: false, reason: null };
const can = { revise: yes, factCheck: yes };
/** A failed check, its `metric` the number of its findings, as the engine saves it. */
const fail = (id: string, detail: string, metric: number | null = 1, sections?: number[]): QualityCheck =>
  ({ id, label: `Label of ${id}`, status: 'FAIL', detail, metric, threshold: 0, ...(sections ? { sections } : {}) }) as QualityCheck;
const script = (...checks: QualityCheck[]): ScriptVersionView =>
  ({
    id: 's3',
    version: 3,
    status: 'IN_REVIEW',
    approvals: [],
    sections: [1, 2, 3, 4, 5].map((n) => ({ sequenceNumber: n })),
    blocking: checks.map((c) => `${c.label}: ${c.detail}`),
    qualityReport: { passed: false, generatedAt: '', checks: [...checks, { ...fail('w', 'A warning'), status: 'WARN' }], normalizations: [], coherenceIssues: [] },
  }) as unknown as ScriptVersionView;

const RECHECK = 'Block 2.1: the year is not in the claims — the words changed since; run a fact check of this version before approval';
const OPEN = 'Block 2.1: the year is not in the claims — it is not fixed: change the narration';

describe('which fix a failed script gets', () => {
  it.each([
    ['nobody checked the facts', [fail('fact_checked', 'Not fact-checked', 0)]],
    ['the words of every critical issue were changed since', [fail('fact_check', `${RECHECK}; ${RECHECK}`, 2)]],
    ['both of these', [fail('fact_check', RECHECK), fail('fact_checked', 'Not fact-checked', 0)]],
    ['a part of the presenter’s lines never checked', [fail('episode.fact-checked', 'Not fact-checked: section 2 unchecked')]],
  ])('only a fact check is due: %s', (_, checks) => {
    expect(scriptFix(script(...checks), can)).toEqual({ does: 'FACT_CHECK' });
    expect(scriptFix(script(...checks), { revise: yes, factCheck: no })).toBeNull();
  });

  it('a fact still spoken as it was found needs writing: a fact check alone would find it again', () => {
    const fix = scriptFix(script(fail('fact_check', `${RECHECK}; ${OPEN}`, 2)), can);
    expect(fix).toMatchObject({ does: 'REVISE', sections: [2], factChecks: 0 });
  });

  it('every failed check once in the brief, whole, and a fact check that is due left out of it', () => {
    const fix = scriptFix(
      script(fail('citations', 'Block 1.2: no claim'), fail('episode_reference', 'Block 4.1: "this episode" speaks of the episode'), fail('fact_checked', 'Not fact-checked', 0)),
      can,
    );
    expect(fix).toMatchObject({ does: 'REVISE', sections: [1, 4], factChecks: 1 });
    if (fix?.does !== 'REVISE') throw new Error('unreachable');
    expect(fix.brief.text).toMatch(/^The checks of v3 found what is listed below\./);
    expect(fix.brief.text.match(/\n- .+/g)).toEqual([
      '\n- Label of citations: Block 1.2: no claim',
      '\n- Label of episode_reference: Block 4.1: "this episode" speaks of the episode',
    ]);
    expect(fix.brief.text).not.toMatch(/Not fact-checked|A warning/);
  });

  it.each<[string, QualityCheck[], number[]]>([
    ['findings that all name their blocks', [fail('a', 'Block 3.2: x; Block 3.4: y', 2), fail('b', 'Block 1.1: z')], [1, 3]],
    ['a check of the whole script', [fail('a', 'Block 3.2: x'), fail('runtime', 'Target 7:00 · script 9:12', 552)], []],
    ['a check that lists only some of its findings', [fail('a', 'Block 3.2: x; (+3 more)', 4)], []],
    ['a finding of no block among them', [fail('a', 'Block 3.2: x; the ending drags', 2)], []],
    ['a block that is only mentioned', [fail('a', 'the words of Block 3.2 come back')], []],
    ['a section the script does not have', [fail('a', 'Block 9.2: x')], []],
    ['the presenter’s: the sections saved with each check', [fail('a', 'x', 2, [2, 4]), fail('b', 'y', 1, [4])], [2, 4]],
    ['the presenter’s: one check saved without them', [fail('a', 'x', 1, [2]), fail('b', 'y')], []],
    ['the presenter’s: a list that names a section it does not have', [fail('a', 'x', 1, [2, 9])], []],
    ['the presenter’s: an empty list', [fail('a', 'x', 1, [])], []],
  ])('writes again only the sections the findings name: %s', (_, checks, sections) => {
    expect(scriptFix(script(...checks), can)).toMatchObject({ does: 'REVISE', sections });
  });

  it('names the sections in the brief where the finding does not', () => {
    const fix = scriptFix(script(fail('a', 'Says “tonight”', 1, [4, 2])), can);
    if (fix?.does !== 'REVISE') throw new Error('unreachable');
    expect(fix.brief.text).toContain('\n- Label of a (sections 2 and 4): Says “tonight”');
  });

  it('a brief too short for them all names whole findings, and writes again only the sections of those', () => {
    const long = [1, 2, 3, 4, 5].map((n) => fail(`c${n}`, `Block ${n}.1: ${'x'.repeat(1300)} end${n}`));
    const fix = scriptFix(script(...long), can);
    if (fix?.does !== 'REVISE') throw new Error('unreachable');
    expect(fix.brief.text.length).toBeLessThanOrEqual(BRIEF_CHARS);
    expect(fix).toMatchObject({ sections: [1, 2, 3], brief: { left: 2 } });
    for (const n of [1, 2, 3]) expect(fix.brief.text).toContain(`end${n}`);
    expect(scriptFixWords(fix, 3, false, null)).toMatchObject({
      button: 'Have 3 of these 5 fixed (about US$2)',
      note: 'One request has room for 3 of the 5. The other 2 wait for the next version.',
    });
  });

  it('nothing to fix, nothing that can be read, or a revision refused: no button', () => {
    expect(scriptFix(script(), can)).toBeNull();
    expect(scriptFix({ ...script(), qualityReport: null }, can)).toBeNull();
    expect(scriptFix(script(fail('a', 'Block 1.1: x')), { revise: no, factCheck: yes })).toBeNull();
  });
});

describe('what is asked before the tap', () => {
  const recorded = recordedAgain({ narration: { full: {} } } as Pick<ProjectDetailView, 'narration'>);

  it('a story: how many, the price, and what is written again', () => {
    const words = (...checks: QualityCheck[]) => scriptFixWords(scriptFix(script(...checks), can)!, 3, false, null);
    expect(words(fail('a', 'Block 3.2: x'), fail('b', 'Block 1.1: z'))).toEqual({
      button: 'Have these 2 fixed (about US$2)',
      question:
        'Have these 2 fixed? Sections 1 and 3 of v3 are written again, and the rest is kept, as a new version. ' +
        'It costs about US$2, this step’s usual cost.',
      note: null,
    });
    expect(words(fail('runtime', 'too long', 552))).toMatchObject({
      button: 'Have this fixed (about US$2)',
      question: 'Have this fixed? The whole of v3 is written again, as a new version. It costs about US$2, this step’s usual cost.',
    });
    expect(words(fail('a', 'Block 3.2: x'), fail('fact_checked', 'Not fact-checked', 0))).toMatchObject({
      button: 'Have 1 of these 2 fixed (about US$2)',
      note: 'A fact check is due too. If the new version still needs one, its button is here then.',
    });
    expect(words(fail('fact_checked', 'Not fact-checked', 0))).toMatchObject({ button: 'Have the facts checked (about US$0.50)' });
  });

  it('the presenter’s lines: the button the episode page names, and that recorded lines are all recorded again', () => {
    const words = (...checks: QualityCheck[]) => scriptFixWords(scriptFix(script(...checks), can)!, 3, true, recorded);
    const written = words(fail('episode.speech', 'x', 1, [2]));
    expect(written.button).toBe('Fix what the checks found (about US$2)');
    expect(OWNER_HOLD_WORDS.frameScriptFix).toContain('tap “Fix what the checks found”');
    expect(written.question).toMatch(/^Fix what the checks found\? Section 2 of v3 is written again, and the rest is kept/);
    expect(written.question).toMatch(/The lines are already recorded: once you approve the new version, all of them are recorded again\.$/);
    expect(words(fail('episode.fact-checked', 'Not fact-checked')).button).toBe('Fix what the checks found (about US$0.50)');
    // Not recorded yet, or a view without its narration: nothing is said of it.
    expect(recordedAgain({ narration: { full: null } } as Pick<ProjectDetailView, 'narration'>)).toBeNull();
    expect(recordedAgain({} as Pick<ProjectDetailView, 'narration'>)).toBeNull();
  });

  it('one section written again by hand: less than the whole script', () => {
    expect(sectionAsk(2)).toBe('Rewrite section 2? It costs less than the whole script, which is about US$2.');
  });
});

describe('the approval box as the page draws it', () => {
  const editorial: ScriptEditorialActions = { generate: yes, revise: yes, refine: yes, narrate: yes, factCheck: yes, edit: yes, approve: no, restore: no };
  function html(s: ScriptVersionView, o: { kind?: string; status?: string; editorial?: ScriptEditorialActions } = {}): string {
    const view = { scripts: [{ version: 3, status: s.status }], script: s, architecture: null, editorial: o.editorial ?? editorial, realStage: true } as unknown as ScriptView;
    const project = { id: 'p1', kind: o.kind ?? 'EPISODE_STORY', status: o.status ?? 'SCRIPT_REVIEW', targetMinutesMax: 7, aimMaxMinutes: null, events: [], jobs: [] } as unknown as ProjectDetailView;
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(ScriptActions, { project, view, running: false, onQueued: () => {} })));
  }

  it('a failed check: its button is in the box, and the other tools wait in one closed fold after it', () => {
    const out = html(script(fail('a', 'Block 3.2: x')));
    const at = ['Have this fixed (about US$2)', 'Approve Entire Script', 'Fact-check v3 again', 'Other ways to change it', 'Generate Revision of v3', 'Write a fresh draft'].map((w) => out.indexOf(w));
    expect(at[0]).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(out).toContain('<details class="text-sm"><summary class="cursor-pointer text-stone-600">Other ways to change it');
  });

  it('no failed check, or a script turned down: the page as it was', () => {
    for (const out of [html(script()), html({ ...script(fail('a', 'Block 3.2: x')), status: 'REJECTED' }, { status: 'SCRIPT_DRAFT' })]) {
      expect(out).toContain('Generate Revision of v3');
      expect(out).not.toMatch(/Other ways to change it|Have this fixed/);
    }
  });

  it('the presenter’s lines: their button, and none of a film’s tools', () => {
    const frame = { ...editorial, generate: no, refine: no, narrate: no, edit: no };
    const out = html(script(fail('episode.speech', 'x', 1, [2])), { kind: 'EPISODE_FRAME', editorial: frame });
    expect(out).toContain('Fix what the checks found (about US$2)');
    expect(out).toContain('The presenter’s lines are all written again from your brief');
    expect(out).not.toMatch(/Human Narration Pass|Refine the narration|Write a fresh draft|Generate Script Draft|Let pauses and slower delivery/);
  });
});

describe('a section of the script as the page draws it', () => {
  const card = (editorial: Pick<ScriptEditorialActions, 'edit' | 'revise'>, presenter?: { recorded: string | null }): string => {
    const section = { id: 'x2', sequenceNumber: 2, title: 'Intro', reviewStatus: 'DRAFT', estimatedDurationSec: 20, wordCount: 40, plan: null, targetDurationSec: null, editorNotes: null, blocks: [] };
    const view = { scripts: [{ version: 3 }], editorial } as unknown as ScriptView;
    const props = { projectId: 'p1', view, script: { version: 3, sectionsWritten: [], origin: 'DRAFT' }, section, claims: [], cast: new Map(), presenter };
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(SectionCard, props as unknown as Parameters<typeof SectionCard>[0])));
  };

  it('the presenter’s section is written again, with no decisions, notes or edits of its own', () => {
    const out = card({ edit: no, revise: yes }, { recorded: null });
    expect(out).toContain('Regenerate section…');
    expect(out).not.toMatch(/Approve section|Reject|Add note/);
    expect(card({ edit: yes, revise: yes })).toMatch(/Approve section[\s\S]*Reject[\s\S]*Add note[\s\S]*Regenerate section…/);
    expect(card({ edit: no, revise: no })).not.toContain('Regenerate section…');
  });
});
