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
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { SectionCard, VoiceTab } from './components/script.tsx';
import { ScriptActions } from './pages/ScriptPage.tsx';
import {
  TITLE_FAULT,
  TITLE_LINE,
  approvalGoes,
  onlyTitleFault,
  recordedAgain,
  scriptApproved,
  scriptFix,
  scriptFixWords,
  sectionAsk,
} from './script-fix.ts';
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
/** The presenter's check says both in its own way (modules/script frameReport, carry.ts). */
const FRAME_RECHECK = '3.1: the year is not in the claims (open: found in v1; the narration changed and has not been fact-checked since)';
const FRAME_OPEN = '3.1: the year is not in the claims (open: found in v1; the words it was found in are still spoken)';

describe('which fix a failed script gets', () => {
  it.each([
    ['nobody checked the facts', [fail('fact_checked', 'Not fact-checked', 0)]],
    ['the words of every critical issue were changed since', [fail('fact_check', `${RECHECK}; ${RECHECK}`, 2)]],
    ['both of these', [fail('fact_check', RECHECK), fail('fact_checked', 'Not fact-checked', 0)]],
    ['a part of the presenter’s lines never checked', [fail('episode.fact-checked', 'Not fact-checked: section 2 unchecked')]],
    ['the presenter’s words of a critical issue were changed since', [fail('episode.fact-check', FRAME_RECHECK, 1, [3])]],
    ['two of the presenter’s, and nobody checked them', [fail('episode.fact-check', `${FRAME_RECHECK}; ${FRAME_RECHECK.replace('3.1', '4.2')}`, 2, [3, 4]), fail('episode.fact-checked', 'Not fact-checked: sections 3, 4 unchecked')]],
  ])('only a fact check is due: %s', (_, checks) => {
    expect(scriptFix(script(...checks), can)).toEqual({ does: 'FACT_CHECK' });
    expect(scriptFix(script(...checks), { revise: yes, factCheck: no })).toBeNull();
  });

  it('a fact still spoken as it was found needs writing: a fact check alone would find it again', () => {
    const fix = scriptFix(script(fail('fact_check', `${RECHECK}; ${OPEN}`, 2)), can);
    expect(fix).toMatchObject({ does: 'REVISE', sections: [2], factChecks: 0 });
    expect(scriptFix(script(fail('episode.fact-check', FRAME_OPEN, 1, [3])), can)).toMatchObject({ does: 'REVISE', sections: [3] });
  });

  it.each<[string, QualityCheck]>([
    ['the presenter’s', fail('episode.fact-check', [FRAME_OPEN, FRAME_RECHECK].map((x) => x.replace('3.1', 'S3')).join('; '), 2)],
    ['a story’s', fail('fact_check', 'the ending; as told; is in no claim; the year is not — the words changed since; run a fact check of this version before approval', 2)],
  ])('findings that cannot be told apart are all written again, however the last one ends: %s', (_, check) => {
    expect(scriptFix(script(check), can)).toMatchObject({ does: 'REVISE' });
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
      button: 'Have 3 of the 5 findings fixed (about US$2)',
      note: 'One request has room for 3 of the 5 findings. The other 2 wait for the next version.',
    });
  });

  it('a check too long for one brief is begun: as many of its findings as fit, each whole, the rest counted', () => {
    // As the presenter's checks are saved: every finding in one line of text, and how many there are.
    const said = Array.from({ length: 20 }, (_, i) => `Section ${(i % 4) + 2} (T${i}), block 2.${i}: ${'x'.repeat(210)}; end${i}`);
    const checks = [fail('episode.speech', 'Section 5 (T4): asks twice'), fail('episode.names', said.join('; '), 20)];
    const fix = scriptFix(script(...checks), can);
    if (fix?.does !== 'REVISE') throw new Error('unreachable');
    expect(fix.brief.text.length).toBeLessThanOrEqual(BRIEF_CHARS);
    const [n, left] = [fix.brief.sent.length, fix.brief.left];
    expect(n + left).toBe(21);
    expect(n).toBeGreaterThan(10);
    expect(fix.brief.text).toContain('\n- Label of episode.speech: Section 5 (T4): asks twice');
    // The long check's findings, whole and in their order, from its first.
    const sent = said.filter((x) => fix.brief.text.includes(`\n- Label of episode.names: ${x}\n`));
    expect(sent).toEqual(said.slice(0, n - 1));
    expect(fix.sections).toEqual([2, 3, 4, 5]);
    const words = scriptFixWords(fix, 3, true, null);
    expect(words.button).toBe('Fix what the checks found (about US$2)');
    expect(words.note).toBe(`One request has room for ${n} of the 21 findings. The other ${left} wait for the next version.`);
  });

  it('a finding no brief can hold is named by its check and its sections: the button is there, and it is not left out', () => {
    const long = fail('episode.names', `it says ${'x'.repeat(6000)}`, 1, [4, 2]);
    const named = 'Label of episode.names: more was found than this note can hold. Read sections 2 and 4 for it.';
    const alone = scriptFix(script(long), can);
    expect(alone).toMatchObject({ does: 'REVISE', sections: [2, 4], brief: { sent: [named], left: 0 } });
    expect(scriptFixWords(alone!, 3, false, null).button).toBe('Have this fixed (about US$2)');
    const beside = scriptFix(script(fail('a', 'Block 1.1: x'), long), can);
    expect(beside).toMatchObject({ sections: [1, 2, 4], brief: { sent: ['Label of a: Block 1.1: x', named], left: 0 } });
    // About the whole script: that is what is said.
    expect(scriptFix(script(fail('a', 'x'.repeat(6000))), can)).toMatchObject({
      sections: [],
      brief: { sent: ['Label of a: more was found than this note can hold. Read the whole script for it.'] },
    });
  });

  it('words changed since a critical issue wait for the fact check, and their section is not written again', () => {
    const changed = RECHECK.replaceAll('2.1', '4.1');
    const fix = scriptFix(script(fail('fact_check', `${OPEN}; ${changed}`, 2)), can);
    expect(fix).toMatchObject({ does: 'REVISE', sections: [2], factChecks: 0, factCheckDue: true });
    if (fix?.does !== 'REVISE') throw new Error('unreachable');
    expect(fix.brief.text).not.toContain('Block 4.1');
    expect(scriptFixWords(fix, 3, false, null).note).toMatch(/^A fact check is due too\./);
  });

  it('nothing to fix, nothing that can be read, or a revision refused: no button', () => {
    expect(scriptFix(script(), can)).toBeNull();
    expect(scriptFix({ ...script(), qualityReport: null }, can)).toBeNull();
    expect(scriptFix(script(fail('a', 'Block 1.1: x')), { revise: no, factCheck: yes })).toBeNull();
  });
});

describe('what failed a check, saved beside it', () => {
  const known = (c: QualityCheck, ...findings: { detail: string; section: number | null }[]) => ({ ...c, findings }) as QualityCheck;

  it('only that is sent and written again: a warning in the check’s text is neither', () => {
    const text = 'Block 2.3: 4321 is in no claim; Block 1.1 says "eleven"; Block 3.1 says "two"; (+4 more)';
    const fix = scriptFix(script(known(fail('figures_names', text, 7), { detail: 'Block 2.3: 4321 is in no claim', section: 2 })), can);
    expect(fix).toMatchObject({ does: 'REVISE', sections: [2], brief: { sent: ['Label of figures_names: Block 2.3: 4321 is in no claim'], left: 0 } });
    if (fix?.does === 'REVISE') expect(fix.brief.text).not.toMatch(/eleven|more\)/);
  });

  it('a fault of the whole script, or a section it does not have, has the whole of it written', () => {
    for (const section of [null, 9]) {
      const fix = scriptFix(script(known(fail('structure', 'No block poses it'), { detail: 'No block poses it', section }, { detail: 'x', section: 2 })), can);
      expect(fix, String(section)).toMatchObject({ does: 'REVISE', sections: [] });
    }
  });

  it('the presenter’s: a remark on a section the check does not fail in is left out', () => {
    const text = 'Section 2 (INTRO): asks to subscribe twice; Section 4 (T2), block 4.1: one short sentence';
    const fix = scriptFix(script(fail('episode.subscribe', text, 2, [2])), can);
    expect(fix).toMatchObject({ does: 'REVISE', sections: [2] });
    if (fix?.does === 'REVISE') expect(fix.brief.text).not.toContain('Section 4');
  });
});

describe('the presenter’s first section, where it is the episode’s title', () => {
  const titled = (...checks: QualityCheck[]): ScriptVersionView =>
    ({
      ...script(...checks),
      content: { episode: { opening: { style: 'TITLE_FLASH', title: 'Four true stories', specifics: [] }, parts: [{ seq: 1, key: 'COLD_OPEN' }, { seq: 2, key: 'INTRO' }] } },
    }) as unknown as ScriptVersionView;

  it('is never sent to be written again, as no writer changes it', () => {
    const [ofTitle, ofIntro] = [fail('a', 'Section 1 (COLD_OPEN): x', 1, [1]), fail('b', 'Section 2 (INTRO): y', 1, [2])];
    expect(scriptFix(titled(ofTitle), can)).toBeNull();
    const fix = scriptFix(titled(ofTitle, ofIntro), can);
    expect(fix).toMatchObject({ does: 'REVISE', sections: [2], brief: { sent: ['Label of b: Section 2 (INTRO): y'] } });
    expect(scriptFix(titled(fail('c', 'z', 1, [1, 2])), can)).toMatchObject({ sections: [2] });
    // An episode that opens another way has its first section written like any other.
    expect(scriptFix(script(ofTitle), can)).toMatchObject({ sections: [1] });
    // Nobody checked its facts: the fact check reads every section.
    expect(scriptFix(titled(fail('episode.fact-checked', 'Not fact-checked', 1, [1])), can)).toEqual({ does: 'FACT_CHECK' });
  });

  it('a fault in nothing else has no button, and that is told apart from a script with nothing to fix', () => {
    const [ofTitle, ofIntro] = [fail('a', 'Section 1 (COLD_OPEN): x', 1, [1]), fail('b', 'Section 2 (INTRO): y', 1, [2])];
    expect(onlyTitleFault(titled(ofTitle))).toBe(true);
    for (const s of [titled(ofTitle, ofIntro), titled(ofIntro), titled(), script(ofTitle)]) expect(onlyTitleFault(s)).toBe(false);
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
    const v = (...statuses: string[]) => ({ scripts: statuses.map((status) => ({ status })) }) as unknown as Pick<ScriptView, 'scripts'>;
    expect(sectionAsk(2, v('IN_REVIEW', 'APPROVED'))).toBe('Rewrite section 2? It costs less than the whole script, which is about US$2.');
    // The newest version is approved: the rewrite gives that up, and it is said.
    expect(sectionAsk(2, v('APPROVED', 'SUPERSEDED'))).toMatch(/about US\$2\. The script is approved now: the new version goes back to review and needs your approval again\.$/);
    expect(approvalGoes(v())).toBe('');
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

  it('the presenter’s only fault is in the title: the box says what works, by the name of the button on the episode’s page', () => {
    const frame = { kind: 'EPISODE_FRAME', editorial: { ...editorial, generate: no, refine: no, narrate: no, edit: no } };
    const s = script(fail('episode.fact-check', '1.1: the figure is not in the claims (open)', 1, [1]));
    const content = { episode: { opening: { style: 'TITLE_FLASH' }, parts: [{ seq: 1, key: 'COLD_OPEN' }] } };
    const out = html({ ...s, content } as unknown as ScriptVersionView, frame);
    expect(out).not.toContain('Fix what the checks found');
    expect(out).toContain(TITLE_FAULT);
    expect(TITLE_FAULT).toContain(`tap “${OWNER_HOLD_WORDS.choice.writeAgain}” on the episode’s page`);
    // New lines open on the same title: that is said before they are paid for.
    expect(TITLE_FAULT).toContain('The title stays as it is: new lines only have it checked once more');
    expect(OWNER_HOLD_WORDS.frameScriptFix).toContain('or do what the page says if that button is not there');
    // An episode that opens another way has its button for the same fault, and not the sentence.
    expect(html(s, frame)).toContain('Fix what the checks found');
    expect(html(s, frame)).not.toContain(TITLE_FAULT);
  });
});

describe('what the script page says of the narration to come', () => {
  it('approved: a film’s comes next; a part of an episode has its next step under it, maybe a wait (KI-975)', () => {
    expect(scriptApproved('FILM')).toMatch(/its narration is the next step, on the Voice page\.$/);
    expect(scriptApproved('EPISODE_STORY')).toBe('Script approved.');
    expect(scriptApproved('EPISODE_FRAME')).toBe('Script approved.');
  });

  const tab = (film: boolean) => {
    const props = { projectId: 'p1', script: { content: null } as ScriptVersionView, film };
    return renderToStaticMarkup(createElement(MemoryRouter, null, createElement(VoiceTab, props)));
  };

  it('only a film’s is auditioned first (KI-975)', () => {
    expect(tab(true)).toContain('in small chunks of natural speech, auditioned first, each take reviewed on its own.');
    expect(tab(false)).toContain('in small chunks of natural speech, each take reviewed on its own.');
  });
});

describe('a section of the script as the page draws it', () => {
  const card = (editorial: Pick<ScriptEditorialActions, 'edit' | 'revise'>, presenter?: { recorded: string | null; title: number | null }): string => {
    const section = { id: 'x2', sequenceNumber: 2, title: 'Intro', reviewStatus: 'DRAFT', estimatedDurationSec: 20, wordCount: 40, plan: null, targetDurationSec: null, editorNotes: null, blocks: [] };
    const view = { scripts: [{ version: 3 }], editorial } as unknown as ScriptView;
    const props = { projectId: 'p1', view, script: { version: 3, sectionsWritten: [], origin: 'DRAFT' }, section, claims: [], cast: new Map(), presenter };
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(SectionCard, props as unknown as Parameters<typeof SectionCard>[0])));
  };

  it('the presenter’s section is written again, with no decisions, notes or edits of its own', () => {
    const out = card({ edit: no, revise: yes }, { recorded: null, title: 1 });
    expect(out).toContain('Regenerate section…');
    expect(out).not.toMatch(/Approve section|Reject|Add note/);
    expect(card({ edit: yes, revise: yes })).toMatch(/Approve section[\s\S]*Reject[\s\S]*Add note[\s\S]*Regenerate section…/);
    expect(card({ edit: no, revise: no })).not.toContain('Regenerate section…');
  });

  it('the episode’s title has no rewrite, which would be paid for and change nothing: one sentence says why', () => {
    const out = card({ edit: no, revise: yes }, { recorded: null, title: 2 });
    expect(out).not.toContain('Regenerate section…');
    expect(out).toContain(TITLE_LINE);
    expect(card({ edit: no, revise: yes }, { recorded: null, title: null })).not.toContain(TITLE_LINE);
  });

  it('a story that is approved has no paid rewrite under each section, as before', () => {
    expect(card({ edit: no, revise: yes })).not.toContain('Regenerate section…');
  });
});
