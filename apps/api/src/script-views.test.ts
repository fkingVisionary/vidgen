import type { ProjectStatus, ScriptEditorialActions, ScriptVersionView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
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
    const report = savedReport(raw(check({ sections: [2, 4] }), check({ id: 'b' }), check({ id: 'c', sections: 'two' })));
    if (!report.success) throw new Error('unreadable');
    expect(report.data.checks).toEqual([check({ sections: [2, 4] }), check({ id: 'b' }), check({ id: 'c' })]);
    expect(savedReport(null).success).toBe(false);
    expect(savedReport({ checks: 'none' }).success).toBe(false);
  });
});
