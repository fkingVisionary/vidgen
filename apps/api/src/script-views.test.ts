import { scriptTiming, type ProjectStatus, type ScriptEditorialActions, type ScriptIssue, type ScriptVersionView } from '@docengine/core';
import { computeScriptReport, frameReport, type ScriptFinding } from '@docengine/script';
import { describe, expect, it } from 'vitest';
import { carryFactIssues, type CarryArgs } from '../../../modules/script/src/carry.ts';
import { scriptFix } from '../../web/src/script-fix.ts';
import { editorialActions, savedReport } from './script-views.ts';

/** What the script page may do with the shown version, and why not. */

type Args = Parameters<typeof editorialActions>;
const approved: NonNullable<Args[2]> = { id: 'arch', version: 2, engineVersion: 2 };
const version = (over: Partial<ScriptVersionView> = {}): ScriptVersionView =>
  ({ version: 3, status: 'IN_REVIEW', qualityPassed: true, sections: [{ sequenceNumber: 1, reviewStatus: 'DRAFT' }], content: null, ...over }) as unknown as ScriptVersionView;
const project = (kind: Args[0]['kind'], status: ProjectStatus, failedFromStatus: ProjectStatus | null = null): Args[0] => ({ kind, status, failedFromStatus });
/** The names of the allowed actions. */
const allowed = (a: ScriptEditorialActions) => (Object.keys(a) as (keyof ScriptEditorialActions)[]).filter((k) => a[k].allowed);

const LINE = 'To change a line, use "Regenerate section" and say what to change';

describe("the presenter's lines (KI-974)", () => {
  const frame = (status: ProjectStatus, shown: ScriptVersionView | null = version(), o: { failedFrom?: ProjectStatus; running?: boolean; real?: boolean } = {}) =>
    editorialActions(project('EPISODE_FRAME', status, o.failedFrom), shown, null, o.running ?? false, o.real ?? true);

  it('a version that passed its checks can be approved, though its lines have no edit of their own', () => {
    const a = frame('SCRIPT_REVIEW');
    expect(allowed(a)).toEqual(['revise', 'factCheck', 'approve']);
    for (const k of ['edit', 'generate', 'refine', 'narrate'] as const) expect(a[k], k).toEqual({ allowed: false, reason: LINE });
  });

  it('a version that failed them cannot, and its sections can be written again', () => {
    const a = frame('SCRIPT_REVIEW', version({ qualityPassed: false }));
    expect(allowed(a)).toEqual(['revise', 'factCheck']);
    expect(a.approve.reason).toBe('Blocking quality findings: fix them before approving');
  });

  it.each<[ProjectStatus, boolean]>([
    ['IDEA', true],
    ['SCRIPT_DRAFT', true],
    ['SCRIPT_APPROVED', true],
    ['VOICE_COMPLETE', true],
    ['VOICE_GENERATING', false],
    ['VOICE_REVIEW', false],
    ['STORYBOARD_REVIEW', false],
  ])('in %s: written again and fact-checked: %s', (status, may) => {
    const a = frame(status, version({ status: 'APPROVED' }));
    expect(allowed(a)).toEqual(may ? ['revise', 'factCheck'] : []);
    if (!may) expect(a.revise.reason).toContain('written again from its first draft until its narration is complete');
  });

  it('after a failed script run it is written again; never without a version, beside a running job or on a practice stage', () => {
    expect(allowed(frame('FAILED', version({ status: 'REJECTED' }), { failedFrom: 'SCRIPT_DRAFT' }))).toEqual(['revise', 'factCheck']);
    expect(allowed(frame('FAILED', version(), { failedFrom: 'VOICE_GENERATING' }))).toEqual([]);
    const none = frame('SCRIPT_DRAFT', null);
    expect(allowed(none)).toEqual([]);
    expect([none.revise.reason, none.edit.reason]).toEqual(['No script yet', 'No script yet']);
    expect(frame('SCRIPT_REVIEW', version(), { running: true }).revise.reason).toBe('A script job is running');
    expect(frame('SCRIPT_REVIEW', version(), { real: false }).revise.reason).toMatch(/MOCK here: writing needs the real AI provider/);
  });
});

describe('a story or a film, as before', () => {
  const told = { content: { architecture: { id: 'arch' } } } as unknown as Partial<ScriptVersionView>;

  it.each<[string, Args[0], ScriptVersionView, (keyof ScriptEditorialActions)[]]>([
    ['under review', project('EPISODE_STORY', 'SCRIPT_REVIEW'), version(told), ['generate', 'revise', 'refine', 'narrate', 'factCheck', 'edit', 'approve']],
    ['under review, its checks failed', project('EPISODE_STORY', 'SCRIPT_REVIEW'), version({ ...told, qualityPassed: false }), ['generate', 'revise', 'refine', 'narrate', 'factCheck', 'edit']],
    ['approved', project('FILM', 'SCRIPT_APPROVED'), version({ ...told, status: 'APPROVED' }), ['generate', 'revise', 'refine', 'narrate', 'factCheck']],
    ['of an earlier architecture', project('FILM', 'SCRIPT_REVIEW'), version(), ['generate', 'edit', 'approve']],
    ['narrated', project('FILM', 'VOICE_COMPLETE'), version({ ...told, status: 'APPROVED' }), []],
  ])('%s', (_, p, shown, want) => {
    expect(allowed(editorialActions(p, shown, approved, false, true))).toEqual(want);
  });
});

describe('the saved report', () => {
  const check = (over: object) => ({ id: 'a', label: 'A', status: 'FAIL', detail: 'x', metric: 1, threshold: 0, ...over });
  const raw = (...checks: object[]) => ({ passed: false, generatedAt: '2026-12-25T00:00:00.000Z', checks, normalizations: [], coherenceIssues: [] });

  it('keeps the sections a check names, and is read as before without them', () => {
    const report = savedReport(raw(check({ sections: [2, 4] }), check({ id: 'b' })));
    if (!report.success) throw new Error('unreadable');
    expect(report.data.checks).toEqual([check({ sections: [2, 4] }), check({ id: 'b' })]);
    // What failed a check, finding by finding, the same way: kept where it reads, and left out where it does not.
    const findings = [{ detail: 'Block 2.3: x', section: 2 }, { detail: 'the whole of it', section: null }];
    const more = savedReport(raw(check({ findings }), check({ findings: [{ detail: 7 }] })));
    if (!more.success) throw new Error('unreadable');
    expect(more.data.checks).toEqual([check({ findings }), check({})]);
    expect(savedReport(null).success).toBe(false);
    expect(savedReport({ checks: 'none' }).success).toBe(false);
  });
});

/** From the script engine's own report to the button of the page (KI-974). */
describe('one bad line has its own section written again, whatever else is remarked on', () => {
  const wrong: ScriptFinding = { kind: 'UNSUPPORTED_FIGURE', ref: '2.3', detail: 'Block 2.3: 4321 is in no claim of the approved architecture' };
  const remark = (i: number): ScriptFinding => ({ kind: 'NUMBER_IN_WORDS_UNSTATED', ref: `${(i % 5) + 1}.1`, detail: `Block ${(i % 5) + 1}.1 says "eleven", which no claim states` });
  const fixOf = (findings: ScriptFinding[]) => {
    const report = computeScriptReport({
      findings,
      timing: scriptTiming([], { minSec: 40, maxSec: 80, targetSec: 60 }),
      content: { editor: null, factCheck: { verdict: 'Sound (test).', issues: [] } },
      notes: [],
    });
    // As it is saved, and read again for the page.
    const saved = savedReport(JSON.parse(JSON.stringify(report)));
    if (!saved.success) throw new Error('unreadable');
    const shown = { version: 3, qualityReport: saved.data, sections: [1, 2, 3, 4, 5].map((n) => ({ sequenceNumber: n })), content: null } as unknown as ScriptVersionView;
    const yes = { allowed: true, reason: null };
    const fix = scriptFix(shown, { revise: yes, factCheck: yes });
    if (fix?.does !== 'REVISE') throw new Error(`offered ${fix?.does}`);
    return fix;
  };

  it.each([0, 3, 6, 20])('with %i remarks in the same check', (n) => {
    const fix = fixOf([...Array.from({ length: n }, (_, i) => remark(i)), wrong]);
    expect(fix.sections).toEqual([2]);
    expect(fix.brief.text).toContain('4321 is in no claim');
    expect(fix.brief.text).not.toContain('eleven');
  });

  it('more bad lines than the check’s text lists are all sent, and their sections written', () => {
    const many = Array.from({ length: 9 }, (_, i): ScriptFinding => ({ ...wrong, ref: `${i < 8 ? 2 : 4}.${i + 1}`, detail: `Block ${i < 8 ? 2 : 4}.${i + 1}: ${1000 + i} is in no claim` }));
    const fix = fixOf(many);
    expect(fix.sections).toEqual([2, 4]);
    for (const f of many) expect(fix.brief.text).toContain(f.detail);
  });

  it('a fault of the whole telling still has the whole script written', () => {
    expect(fixOf([wrong, { kind: 'CENTRAL_QUESTION_ABANDONED', ref: '2.1', detail: 'The central question is answered in block 2.1, not at the end of the film' }]).sections).toEqual([]);
    expect(fixOf([{ kind: 'SEQUENCE_MISSING', ref: 'S3', detail: 'Sequence 3 "The court" has no narration' }]).sections).toEqual([3]);
  });
});

/** From what a version carries of an older one's fact issue, as the engine words it, to the button of the page. */
describe('a critical fact issue of the presenter’s lines, in the version after the one it was found in', () => {
  const issue = { kind: 'CLAIM_MISMATCH', severity: 'CRITICAL', ref: '3.1', note: 'the year is in no claim', resolution: 'open', checkedText: 'It was 1720.' } as unknown as ScriptIssue;
  const draft = (text: string) => ({ sections: [{ sequence: 3, blocks: [{ key: '3.1', text, editedAt: null }] }] }) as unknown as CarryArgs['draft'];
  const fixOf = (text: string) => {
    const carried = carryFactIssues({ base: { version: 1, draft: draft('It was 1720.'), issues: [issue] }, draft: draft(text), keyMaps: [], reviewed: new Set(), rewritten: new Set([3]), found: [] });
    expect(carried).toHaveLength(1);
    // The fact checker could not answer: the section written again was read by nobody.
    const report = savedReport(JSON.parse(JSON.stringify(frameReport([], { factCheck: null, carried, unavailable: 'overloaded', unchecked: [3], stories: [] }))));
    if (!report.success) throw new Error('unreadable');
    const shown = { version: 2, qualityReport: report.data, sections: [1, 2, 3].map((n) => ({ sequenceNumber: n })), content: null } as unknown as ScriptVersionView;
    const yes = { allowed: true, reason: null };
    return scriptFix(shown, { revise: yes, factCheck: yes });
  };

  it('its words were written again: only the fact check is due, not the same section once more', () => {
    expect(fixOf('It was in 1721.')).toEqual({ does: 'FACT_CHECK' });
  });

  it('its words are still spoken: they are written again', () => {
    expect(fixOf('It was 1720.')).toMatchObject({ does: 'REVISE', sections: [3], factCheckDue: true });
  });
});
