import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ApprovalView, ProjectDetailView, ScriptEditorialActions, ScriptVersionView, ScriptView } from '@docengine/core';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HeldNote } from './components/script.tsx';
import { ScriptActions, revisionStart, revisionText, turnedDownText } from './pages/ScriptPage.tsx';

/** A script a person turned down (KI-972): the revision box opens with their words, so that they are not typed twice. */

const WORDS = 'The ending gives nothing back. Go back to the clerk.';
const approval = (decision: ApprovalView['decision'], notes: string | null, decidedBy: string | null = 'owner'): ApprovalView => ({ id: `${decision}-${notes}`, gate: 'SCRIPT', decision, notes, decidedBy, createdAt: '2026-12-25T00:00:00.000Z' });

const yes = { allowed: true, reason: null };
const no = { allowed: false, reason: null };
const editorial: ScriptEditorialActions = { generate: yes, revise: yes, refine: no, narrate: no, factCheck: no, edit: no, approve: no, restore: no };

/** The actions as the page draws them, for a script of this status and these decisions. */
function html(status: ScriptVersionView['status'], approvals: ApprovalView[], version = 3, newest = 3, aimMaxMinutes: number | null = null): string {
  const script = { version, status, approvals, qualityReport: null, blocking: [] } as unknown as ScriptVersionView;
  const view = { scripts: [{ version: newest, status }], script, architecture: null, editorial, realStage: true } as unknown as ScriptView;
  const project = { id: 'p1', status: 'SCRIPT_DRAFT', targetMinutesMax: 7, aimMaxMinutes, events: [], jobs: [] } as unknown as ProjectDetailView;
  return page(createElement(ScriptActions, { project, view, running: false, onQueued: () => {} }));
}
/** What a component draws, with the client its requests need. */
const page = (node: ReactElement): string =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, node));
/** What the revision box holds, and whether its button can be pressed. */
const box = (out: string) => out.match(/<textarea[^>]*placeholder="What to change[^>]*>([^<]*)<\/textarea>/)?.[1];
const canRevise = (out: string) => !/<button disabled=""[^>]*>Generate Revision/.test(out);

describe('the revision box of a script', () => {
  it('opens with the words a person turned the shown version down with, ready to send', () => {
    const out = html('REJECTED', [approval('FLAGGED', 'Hm.'), approval('REJECTED', WORDS)]);
    expect(box(out)).toBe(WORDS);
    expect(canRevise(out)).toBe(true);
    expect(out).toContain('The box starts with your words from when you turned v3 down. The writer is told them either way');
    expect(out).toContain('The writer is told why you turned v3 down, in your words.');
  });

  it('is empty for a version nobody turned down, or that was turned down without a word or not by a person', () => {
    for (const out of [html('IN_REVIEW', []), html('IN_REVIEW', [approval('FLAGGED', WORDS)]), html('REJECTED', [approval('REJECTED', null)]), html('REJECTED', [approval('REJECTED', WORDS, 'judge')])]) {
      expect(box(out)).toBe('');
      expect(canRevise(out)).toBe(false);
      expect(out).not.toContain('turned v3 down');
    }
  });

  it('an older version keeps its own words; a fresh draft is told the newest version’s only', () => {
    const out = html('REJECTED', [approval('REJECTED', WORDS)], 2, 3);
    expect(box(out)).toBe(WORDS);
    expect(out).toContain('from when you turned v2 down. Change them as you like.');
    expect(out).not.toMatch(/The writer is told/);
  });

  it('what was typed for one version is never shown, or sent, as another’s', () => {
    const v = (id: string, words: string) => ({ id, status: 'REJECTED' as const, approvals: [approval('REJECTED', words)] });
    const [v1, v2] = [v('v1', 'Too much about the ships.'), v('v2', WORDS)];
    const typed = { scriptId: 'v2', text: `${WORDS} And cut the last line.` };
    expect(revisionText(v2, null)).toBe(WORDS);
    expect(revisionText(v2, typed)).toBe(typed.text);
    expect(revisionText(v1, typed)).toBe('Too much about the ships.');
    // A new version under review starts with an empty box; one the owner emptied stays empty.
    expect(revisionText({ id: 'v3', status: 'IN_REVIEW', approvals: [] }, typed)).toBe('');
    expect(revisionText(v2, { scriptId: 'v2', text: '' })).toBe('');
    expect(revisionText(null, typed)).toBe('');
  });

  it('the choice about pauses names the length the story aims at, where that is under its format’s own', () => {
    expect(html('IN_REVIEW', [])).toContain('past the 7:00 maximum. Off: the performance pass stays within it');
    const aimed = html('IN_REVIEW', [], 3, 3, 6);
    expect(aimed).toContain('past the 6:00 it aims at. Off: once it is that long they add a few seconds at most');
    expect(aimed).not.toContain('7:00');
  });

  it('a word or two is long enough to send', () => {
    expect(revisionStart({ status: 'REJECTED', approvals: [approval('REJECTED', 'Too slow')] })).toBe('What was wrong: Too slow');
    expect(revisionStart(null)).toBe('');
  });
});

describe('the first line of the page of a script that was turned down (KI-972)', () => {
  it('says that it was, in the words given, what happens next, and opens the revision with its button ready', () => {
    const out = html('REJECTED', [approval('REJECTED', WORDS)]);
    const [card] = out.match(/<div[^>]*data-turned-down[^>]*>.*?<\/div>/) ?? [''];
    expect(card).toContain('You turned v3 down');
    expect(card).toContain(`“${WORDS}”`);
    expect(card).toContain('Nothing is written until you ask for it. Have it revised below, with your words, or write a fresh draft.');
    expect(out).toMatch(/<details open=""[^>]*><summary[^>]*>Generate Revision of v3/);
    expect(out.indexOf('data-turned-down')).toBeLessThan(out.indexOf('Generate Revision of v3'));
  });

  const script = (over: object = {}) => ({ version: 3, origin: 'REVISION', status: 'REJECTED', approvals: [approval('REJECTED', WORDS)], cost: { totalUsd: 0.92 }, ...over }) as unknown as ScriptVersionView;
  interface Page { status?: string; running?: boolean; newest?: number; autopilot?: string }
  const text = (s: ScriptVersionView | null, { newest = 3, ...o }: Page = {}) => {
    const view = { script: s, scripts: [{ version: newest }] } as unknown as ScriptView;
    return turnedDownText(view, { status: 'SCRIPT_DRAFT', running: false, ...o });
  };

  it('names about what a revision costs, by what the version cost', () => {
    expect(text(script())!.next).toMatch(/ Writing v3 cost \$0\.92.*; a revision takes about as much\.$/);
    expect(text(script({ origin: 'DRAFT' }))!.next).toContain('a revision takes about as much');
    expect(text(script({ cost: { totalUsd: 0 } }))!.next).toMatch(/fresh draft\.$/);
  });

  it('sends the presenter’s owner to the episode’s page for new lines: their own page writes no fresh draft (KI-974)', () => {
    const view = { script: script(), scripts: [{ version: 3 }] } as unknown as ScriptView;
    const { next } = turnedDownText(view, { status: 'SCRIPT_DRAFT', running: false, frame: true })!;
    expect(next).toContain('Have it revised below, with your words, or tap “Write them again” on the episode’s page for new lines.');
    expect(next).not.toContain('fresh draft');
  });

  it.each(['SECTIONS', 'REFINE', 'NARRATE', 'FACT_CHECK', 'RESTORE'])('names no price by a version that was not written whole (%s)', (origin) => {
    expect(text(script({ origin, cost: { totalUsd: 0.12 } }))!.next).toMatch(/or write a fresh draft\.$/);
  });

  it('does not put another’s words, or none, in the owner’s mouth', () => {
    for (const approvals of [[approval('REJECTED', null)], [approval('REJECTED', WORDS, 'judge')]]) {
      expect(text(script({ approvals }))).toMatchObject({ title: 'Script v3 was turned down', said: null });
    }
  });

  it('is not there for any other version or state', () => {
    for (const none of [
      text(null), text(script(), { running: true }), text(script(), { status: 'SCRIPT_REVIEW' }), text(script(), { newest: 4 }),
      text(script({ status: 'IN_REVIEW' })),
      // The Autopilot has it written again by itself.
      text(script(), { autopilot: 'WORKING' }),
    ]) expect(none).toBeNull();
    expect(html('IN_REVIEW', [])).not.toContain('data-turned-down');
  });
});

/** A script cut so that its episode fits (KI-972): what is made from it is held to that length, and the page says it. */
describe('the page of a script cut to a length', () => {
  const HELD = 'Held to 5:04, so that the episode fits. A new version keeps that length;';
  const cut = { stats: { askedMaxSec: 304 }, timing: { maxSec: 304 } };
  const whole = { stats: {}, timing: { maxSec: 420 } };
  const actions = (made: object, status = 'SCRIPT_REVIEW', aimMaxMinutes: number | null = 6) => {
    const v3 = { id: 's3', version: 3, status: 'IN_REVIEW', approvals: [], qualityReport: null, blocking: [] };
    const may = { ...editorial, refine: yes, narrate: yes };
    const view = { scripts: [v3], script: { ...v3, ...made }, architecture: null, editorial: may, realStage: true };
    const project = { id: 'p1', status, targetMinutesMax: 7, aimMaxMinutes, events: [], jobs: [] };
    const props = { project: project as unknown as ProjectDetailView, view: view as unknown as ScriptView };
    return page(createElement(ScriptActions, { ...props, running: false, onQueued: () => {} }));
  };
  const count = (out: string, words: string) => out.split(words).length - 1;

  it('says above the revision box what length a new version is held to, and how to get out of it', () => {
    const out = actions(cut);
    expect(out).toContain(HELD);
    expect(out).toContain('a fresh draft, or one made from the version before the cut, does not.');
    expect(out.indexOf(HELD)).toBeLessThan(out.indexOf('placeholder="What to change'));
    expect(actions(whole)).not.toContain('Held to');
  });

  it('the choice about pauses names the cut length for what is made from it, not the aim or the maximum', () => {
    const out = actions(cut);
    // The narration pass, the refinement and the revision.
    expect(count(out, 'past the 5:04 it was cut to. Off: the performance pass stays within it')).toBe(3);
    expect(out).not.toMatch(/6:00|7:00/);
    // One that was not cut keeps its aim.
    expect(count(actions(whole), 'past the 6:00 it aims at')).toBe(3);
  });

  it('a first draft of a new architecture is not held to the cut of the script before it', () => {
    const out = actions(cut, 'STORY_APPROVED', null);
    expect(count(out, 'past the 7:00 maximum. Off: the performance pass stays within it')).toBe(1);
    expect(count(out, 'past the 5:04 it was cut to')).toBe(3);
  });

  it('the note that the revision box and a section’s own box share is empty for a version that was not cut', () => {
    const note = (made: object) => page(createElement(HeldNote, { script: made as ScriptVersionView }));
    expect(note(cut)).toContain(HELD);
    expect(note(whole)).toBe('');
  });
});
