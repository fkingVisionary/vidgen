import { STORYBOARD_FINDING_KINDS, STORY_PREVIEW_WORDS } from '@docengine/core';
import type { Project } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { decideVersion, type DecisionDeps } from './decisions.ts';
import { editorialOf } from './views.ts';
import { blockingWords, decidedInReview, findingWords, narrationMismatch, plainKeys, planningNow, statusName } from './words.ts';

/**
 * The sentences of the storyboard its owner reads (NS-11): a refusal or the reason a button is off says a shot as
 * "shot 12" and a finding in words, names a status as the pages do, and says of a job what it does and whether it has
 * started. None carries a key, a finding's code, a job type or a status code.
 */

/** What an owner sentence never carries: a shot or beat key, a code in capitals, a job type. */
const CODE = /\bSH\d|\bVB\d|\b[A-Z]{2,}_[A-Z_]+\b|VISUAL_PLAN|STORYBOARD_PREVIEW|QUEUED|RUNNING/;

describe('owner sentences of the storyboard', () => {
  it('says a shot as "shot 12" and a finding by what it is, never by its code', () => {
    expect(findingWords({ kind: 'UNCERTAIN_AS_FACT', ref: 'SH012', detail: 'SH012: the caption states the date as fact' })).toBe('shot 12, uncertain material shown as fact: the caption states the date as fact');
    expect(findingWords({ kind: 'DEVICE_UNREALIZED', ref: 'SH004', detail: 'SH004 declares COMPETING_VERSIONS, but shows one account' })).toBe('shot 4, uncertainty device declared but not shown: declares competing versions, but shows one account');
    expect(findingWords({ kind: 'SHOT_UNPLANNED', ref: 'SH100', detail: 'SH100 covers beat VB07, whose plan could not be made valid: edit or regenerate the beat' })).toBe('shot 100, beat could not be planned: covers beat 7, whose plan could not be made valid: edit or regenerate the beat');
    expect(findingWords({ kind: 'TIMING_MISSING', ref: 'VB03', detail: 'VB03 has no times: it has no shots' })).toBe('beat 3, timing missing: has no times: it has no shots');
    // A finding of the whole version names no place.
    expect(findingWords({ kind: 'MOCK_NARRATION', ref: null, detail: '2 of 6 takes are mock audio or mock timings: never acceptable for approval' })).toBe('timed against mock narration: 2 of 6 takes are mock audio or mock timings: never acceptable for approval');
    // Every kind of finding has its words.
    for (const kind of STORYBOARD_FINDING_KINDS) expect(findingWords({ kind, ref: 'SH012', detail: `SH012: found (test)` })).not.toMatch(CODE);
  });

  it('counts the blocking findings and says the first five', () => {
    const f = (n: number) => ({ kind: 'TREATMENT_MISSING' as const, ref: `SH00${n}`, detail: `SH00${n} has no treatment` });
    expect(blockingWords([f(1)])).toBe('1 thing to put right first: shot 1, treatment missing: has no treatment');
    expect(blockingWords([1, 2, 3, 4, 5, 6].map(f))).toBe(`6 things to put right first: ${[1, 2, 3, 4, 5].map((n) => `shot ${n}, treatment missing: has no treatment`).join('; ')}; …`);
    expect(blockingWords([1, 2, 3, 4, 5, 6].map(f))).not.toMatch(CODE);
  });

  it('turns keys and codes inside a sentence into words, and leaves the rest', () => {
    expect(plainKeys('SH010 starts at 1200 ms, before SH009 ends (1500 ms)')).toBe('shot 10 starts at 1200 ms, before shot 9 ends (1500 ms)');
    expect(plainKeys('a DOCUMENT_ANIMATION shows a sourced document (a SHOWS_SOURCE claim)')).toBe('a document animation shows a sourced document (a shows source claim)');
    expect(plainKeys('Captain Lena Ostrom testified in 1913; claim H2')).toBe('Captain Lena Ostrom testified in 1913; claim H2');
  });

  it('names where the story is by the page\'s words when a whole-script storyboard cannot be decided', () => {
    expect(decidedInReview('VOICE_COMPLETE')).toBe('it is approved or sent back while the story is at "Storyboard review" (the story is now at "Voice complete")');
    expect(decidedInReview('STORYBOARD_APPROVED')).not.toMatch(/STORYBOARD|gate/);
    expect(statusName('STORYBOARD_REVIEW')).toBe('Storyboard review');
    expect(statusName('A_NEW_STATUS')).toBe('a new status');
  });

  it('says of a storyboard job what it plans, and that one not started is waiting, not running', () => {
    expect(planningNow({ type: 'VISUAL_PLAN', status: 'RUNNING' })).toBe('The storyboard is being planned');
    expect(planningNow({ type: 'VISUAL_PLAN', status: 'QUEUED' })).toBe('The storyboard is waiting to be planned');
    expect(planningNow({ type: 'STORYBOARD_PREVIEW', status: 'QUEUED' })).toBe('A storyboard preview is waiting to be planned');
    expect(planningNow({ type: 'STORYBOARD_PREVIEW', status: 'RUNNING' })).toBe('A storyboard preview is being planned');
  });

  it('says what to do about a narration that does not match its script, with the check\'s detail last', () => {
    const sentence = narrationMismatch({ run: 3, assemblyVersion: 2, scriptVersion: 4, detail: 'The narration cannot time this script: block 2.3: the word times differ from the assembly\'s stored timeline' });
    expect(sentence).toBe('The narration (voice run 3, assembly v2) does not match script v4, so the storyboard cannot be timed on it. Make the narration again from this script on the Voice page. Detail: block 2.3: the word times differ from the assembly\'s stored timeline');
    // What is wrong and what to do come within the 200 characters a card shows of a failure.
    expect(sentence.indexOf(' Detail: ')).toBeLessThan(200);
  });
});

describe('where the storyboard says them', () => {
  const editorial = (activeJob: { type: string; status: string } | null, status = 'VOICE_REVIEW') => editorialOf({ project: { status, failedFromStatus: null } as unknown as Project, realStage: true, activeJob, approved: true, loaded: null, newest: 0, underReview: null, canRetime: false });

  it('the page gives a waiting or running job as the reason its Plan button is off, in words', () => {
    expect(editorial({ type: 'VISUAL_PLAN', status: 'QUEUED' }).generate).toEqual({ allowed: false, reason: 'The storyboard is waiting to be planned: wait for it to finish' });
    expect(editorial({ type: 'STORYBOARD_PREVIEW', status: 'RUNNING' }).generate).toEqual({ allowed: false, reason: 'A storyboard preview is being planned: wait for it to finish' });
    expect(editorial(null).generate).toEqual({ allowed: true, reason: null });
  });

  it('an episode\'s story is offered no preview, which the server refuses: the reason says what comes first (KI-974)', () => {
    const story = (status: string, loaded: unknown = null, whole = false) =>
      editorialOf({ project: { kind: 'EPISODE_STORY', status, failedFromStatus: null } as unknown as Project, realStage: true, activeJob: null, approved: true, loaded: loaded as never, newest: 1, underReview: null, canRetime: false, whole });
    const [plan, render] = [{ allowed: false, reason: STORY_PREVIEW_WORDS.plan }, { allowed: false, reason: STORY_PREVIEW_WORDS.render }];
    expect(story('VOICE_REVIEW').generate).toEqual(plan);
    // Its narration approved, the whole storyboard is planned as before.
    expect(story('VOICE_COMPLETE').generate).toEqual({ allowed: true, reason: null });
    expect(story('SCRIPT_APPROVED').generate.reason).toMatch(/^A storyboard is planned while the narration is reviewed/);
    // A preview it already has is not planned again either; a whole one is.
    const board = (scope: string) => ({ row: { id: 'b1', version: 1, scope, status: 'IN_REVIEW' } });
    const preview = story('VOICE_COMPLETE', board('PARTIAL'));
    expect([preview.regenerateBeats, preview.approach]).toEqual([render, render]);
    expect(story('VOICE_COMPLETE', board('FULL')).regenerateBeats).toEqual({ allowed: true, reason: null });
    // KI-992: and so is a preview of the whole recording, which is the story's storyboard.
    const pilot = story('VOICE_COMPLETE', board('PARTIAL'), true);
    expect([pilot.regenerateBeats, pilot.approach]).toEqual([{ allowed: true, reason: null }, { allowed: true, reason: null }]);
    expect(story('VOICE_REVIEW', board('PARTIAL'), true).regenerateBeats.allowed).toBe(false);
  });

  it('a decision on a whole-script storyboard outside its review is refused in the page\'s words', async () => {
    const deps = { db: { storyboard: { findUnique: async () => ({ id: 'sb-2', projectId: 'p-1', version: 2, scope: 'FULL', project: { status: 'VOICE_COMPLETE' } }) } } } as unknown as DecisionDeps;
    await expect(decideVersion(deps, 'sb-2', { decision: 'APPROVED', expectedVersion: 2 }, 'owner')).rejects.toThrow('Storyboard v2 covers the whole script: it is approved or sent back while the story is at "Storyboard review" (the story is now at "Voice complete")');
  });
});
