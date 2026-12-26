import { scriptTiming, type ScriptContent } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { wordsMark } from './carry.ts';
import { allBlocks } from './draft.ts';
import { NARRATION_CHECKLIST, REFINEMENT_CHECKLIST } from './prompts.ts';
import { computeScriptReport } from './quality.ts';
import { fixtureDraft } from './testing.ts';

/**
 * The judgments of the quality report name the checklist the script editor
 * answered. That is read from the answers themselves: a restored copy keeps
 * the answers of the version it copies, but not that version's origin or the
 * record of its narration pass.
 */

const target = { minSec: 40, maxSec: 80, targetSec: 60 };
const answers = (questions: readonly string[]) => questions.map((question) => ({ question, answer: 'YES' as const, comparedToPrevious: 'BETTER' as const, note: 'Fine (test).' }));
const provenance = (origin: ScriptContent['provenance']['origin']): ScriptContent['provenance'] => ({ origin, baseVersion: 4, baseId: 'base', sections: [], brief: null, requestedBy: null, changeLog: null });

function checklistLabel(questions: readonly string[], origin: ScriptContent['provenance']['origin']) {
  const d = fixtureDraft();
  const report = computeScriptReport({
    findings: [],
    timing: scriptTiming(allBlocks(d), target),
    content: { editor: { verdict: 'Fine (test).', scores: {}, issues: [], assessment: answers(questions) }, factCheck: null, provenance: provenance(origin) },
    notes: [],
  });
  return report.judgments?.find((j) => j.id === 'checklist')?.label;
}

describe('the checklist judgment', () => {
  it('names the narration checklist on the version a narration pass made, and the refinement checklist on a refinement', () => {
    expect(checklistLabel(NARRATION_CHECKLIST, 'NARRATION')).toMatch(/^Narration checklist/);
    expect(checklistLabel(REFINEMENT_CHECKLIST, 'REFINEMENT')).toBe('Refinement checklist');
  });

  it('keeps the name on a restored copy, which has neither the origin nor the narration record', () => {
    expect(checklistLabel(NARRATION_CHECKLIST, 'RESTORE')).toMatch(/^Narration checklist/);
    expect(checklistLabel(REFINEMENT_CHECKLIST, 'RESTORE')).toBe('Refinement checklist');
  });

  it('reads a partial answer sheet too (the questions both checklists share decide nothing)', () => {
    expect(checklistLabel(NARRATION_CHECKLIST.slice(0, 3), 'RESTORE')).toMatch(/^Narration checklist/);
    const shared = NARRATION_CHECKLIST.filter((q) => (REFINEMENT_CHECKLIST as readonly string[]).includes(q));
    expect(shared.length).toBeGreaterThan(0);
    expect(checklistLabel([...REFINEMENT_CHECKLIST.slice(0, 2), ...shared], 'RESTORE')).toBe('Refinement checklist');
  });
});

describe('the fact check is required (fail closed)', () => {
  const report = (factCheck: ScriptContent['factCheck'], reason: string | null = null) => {
    const d = fixtureDraft();
    return computeScriptReport({ findings: [], timing: scriptTiming(allBlocks(d), target), content: { editor: null, factCheck }, notes: [], reviewers: { editor: null, factCheck: reason } });
  };

  it('a version the fact checker reviewed passes the check', () => {
    const r = report({ verdict: 'Sound (test).', issues: [] });
    expect(r.checks.find((c) => c.id === 'fact_checked')).toMatchObject({ status: 'PASS' });
    expect(r.passed).toBe(true);
  });

  it('a fact checker that could not answer (truncated, refused, overflowing) blocks approval instead of passing on the rules alone', () => {
    const r = report(null, 'The answer was cut off at the output limit (test)');
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.id === 'fact_checked')).toMatchObject({ status: 'FAIL', detail: expect.stringMatching(/^Not fact-checked \(The answer was cut off at the output limit \(test\)\): approval waits/) });
    // Still recorded as a judgment, beside the failing check.
    expect(r.judgments?.find((j) => j.id === 'fact_checker')).toMatchObject({ value: 'not reviewed' });
    expect(report(null).checks.find((c) => c.id === 'fact_checked')?.detail).toMatch(/^Not fact-checked: approval waits/);
  });
});

describe('a number said in words that no claim states (KI-925)', () => {
  const report = (kinds: ('NUMBER_IN_WORDS_UNSTATED' | 'UNSUPPORTED_FIGURE')[]) => {
    const d = fixtureDraft();
    return computeScriptReport({
      findings: kinds.map((kind) => ({ kind, ref: '2.2', detail: kind === 'UNSUPPORTED_FIGURE' ? 'Block 2.2: 4321 is in no claim of the approved architecture' : 'Block 2.2 says "eleven", which no claim of the approved architecture states' })),
      timing: scriptTiming(allBlocks(d), target),
      content: { editor: null, factCheck: null, provenance: provenance('DRAFT') },
      notes: [],
    }).checks.find((c) => c.id === 'figures_names')!;
  };

  it('is shown with the figures check as a warning: it never fails the check on its own', () => {
    expect(report(['NUMBER_IN_WORDS_UNSTATED'])).toMatchObject({ status: 'WARN', metric: 1, detail: expect.stringContaining('says "eleven"') });
    expect(report([])).toMatchObject({ status: 'PASS', detail: 'No findings' });
  });

  it('stands after a figure that does fail the check, which is said first', () => {
    const both = report(['NUMBER_IN_WORDS_UNSTATED', 'UNSUPPORTED_FIGURE']);
    // KI-974: what failed it is kept apart from the warning, with the section to write again; a warning alone has none.
    expect(both).toHaveProperty('findings', [{ detail: 'Block 2.2: 4321 is in no claim of the approved architecture', section: 2 }]);
    expect(report(['NUMBER_IN_WORDS_UNSTATED'])).not.toHaveProperty('findings');
    expect(both).toMatchObject({ status: 'FAIL', metric: 2 });
    expect(both.detail.indexOf('4321')).toBeGreaterThanOrEqual(0);
    expect(both.detail.indexOf('4321')).toBeLessThan(both.detail.indexOf('eleven'));
  });
});

describe('words changed by hand after the fact check (KI-997)', () => {
  const checked = { verdict: 'Sound (test).', issues: [] };
  const report = (
    change: (d: ReturnType<typeof fixtureDraft>) => void,
    factCheck: ScriptContent['factCheck'] = checked,
  ) => {
    const d = fixtureDraft();
    change(d);
    return computeScriptReport({
      findings: [],
      timing: scriptTiming(allBlocks(d), target),
      content: { editor: null, factCheck },
      notes: [],
      draft: d,
    });
  };
  const line = (r: ReturnType<typeof report>, id = 'fact_checked') => r.checks.find((c) => c.id === id)!;
  const reword = (d: ReturnType<typeof fixtureDraft>, key: string, text?: string) => {
    const b = allBlocks(d).find((x) => x.key === key)!;
    Object.assign(b, { text: text ?? `${b.text} So there.`, editedAt: '2026-01-02T10:00:00.000Z', editedBy: 'editor' });
  };

  it('are named as read by the automatic checks only, and stop nothing', () => {
    const one = report((d) => reword(d, '2.1'));
    expect(line(one)).toMatchObject({
      status: 'WARN',
      detail:
        'The words of block 2.1 were changed after the fact check: only the automatic checks have read the new ones',
    });
    expect(one.passed).toBe(true);
    const two = report((d) => ['2.1', '3.1'].forEach((k) => reword(d, k)));
    expect(line(two).detail).toMatch(/^The words of blocks 2\.1, 3\.1 were changed after the fact check/);
  });

  it('are not a change of the delivery or the picture notes, nor words put back as they were', () => {
    const same = report((d) => reword(d, '2.1', allBlocks(d).find((b) => b.key === '2.1')!.text));
    expect(line(same)).toMatchObject({ status: 'PASS', detail: 'Reviewed' });
    expect(line(report(() => {}))).toMatchObject({ status: 'PASS', detail: 'Reviewed' });
  });

  it('are those of the last fact check, not the generated ones, once its marks are kept', () => {
    const first = (d: ReturnType<typeof fixtureDraft>) => allBlocks(d).find((b) => b.key === '2.1')!;
    const generated = first(fixtureDraft()).text;
    /** Edited by hand, then fact-checked as it stood. */
    const read = (d: ReturnType<typeof fixtureDraft>) => {
      reword(d, '2.1');
      for (const b of allBlocks(d)) b.factChecked = wordsMark(b.text);
    };
    // A later change of the delivery (which marks the block edited), or a rewrite of other sections that copies it.
    const later = report((d) => {
      read(d);
      first(d).editedAt = '2026-01-03T10:00:00.000Z';
    });
    expect(line(later)).toMatchObject({ status: 'PASS', detail: 'Reviewed' });
    // The words before the edit are the ones the fact check did not read.
    const back = report((d) => {
      read(d);
      reword(d, '2.1', generated);
    });
    expect(line(back).status).toBe('WARN');
    expect(line(back).detail).toMatch(/^The words of block 2\.1 were changed after the fact check/);
  });

  it('do not make a version that was never fact-checked look better', () => {
    expect(line(report((d) => reword(d, '2.1'), null))).toMatchObject({ status: 'FAIL' });
  });

  it('a critical issue the fact checker gave no block is said beside the critical issues, and stops nothing', () => {
    const issue = {
      ref: null,
      severity: 'CRITICAL' as const,
      kind: 'WRONG_NAME',
      note: 'It says soldiers; the claim says birds (test).',
      resolution: 'recorded',
    };
    const r = report(() => {}, { verdict: 'One thing (test).', issues: [issue] });
    expect(line(r, 'fact_check')).toMatchObject({
      status: 'WARN',
      metric: 1,
      detail:
        'The fact checker found something serious and named no block for it: "It says soldiers; the claim says birds (test)."',
    });
    expect(r.passed).toBe(true);
    const minor = report(() => {}, { verdict: 'One thing (test).', issues: [{ ...issue, severity: 'MINOR' }] });
    expect(line(minor, 'fact_check')).toMatchObject({ status: 'PASS', detail: 'No findings' });
  });
});
