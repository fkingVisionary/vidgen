import { EPISODE_PROGRESS_WORDS, storyLaneOf, storyStepHref } from '@docengine/core';
import type {
  EpisodeStatus,
  JobView,
  NarrationRunView,
  NarrationSummaryView,
  ProjectDetailView,
  ProjectStoryboardView,
} from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { NextStepCard } from './components/NextStep.tsx';
import {
  ANCHORS,
  asksEpisode,
  failedWay,
  heldBackNote,
  nextStep,
  ownRenders,
  recordAside,
  runName,
  stepPage,
  storyOnEpisode,
  storyboardRun,
  type NextStep,
  type StoryOnEpisode,
} from './next-step.ts';

const REAL = ['RESEARCH', 'STORY_MINING', 'STORY_ARCHITECTURE', 'SCRIPT', 'VOICE', 'VISUAL_PLAN', 'STORYBOARD_PREVIEW'];

/** Tulip Mania's run 3: an audition of the acceptance experiment, variant C. */
const run3 = (approved = 0, over: Partial<NarrationRunView> = {}): NarrationRunView => ({
  id: 'run-3',
  number: 3,
  kind: 'AUDITION',
  label: 'Acceptance experiment — C expressive',
  variant: 'C expressive',
  takes: { approved, total: 11 },
  durationMs: 109_800,
  stale: false,
  ...over,
});
const narration = (chosen: NarrationRunView | null, over: Partial<NarrationSummaryView> = {}): NarrationSummaryView => ({ runs: chosen ? 7 : 0, chosen: chosen ? { ...chosen, reason: 'PROFILE' } : null, full: null, ...over });
const board = (over: Partial<ProjectStoryboardView> = {}) =>
  ({ id: 'sb-1', version: 1, status: 'IN_REVIEW', scope: 'PARTIAL', stale: false, narration: { runId: 'run-3', runNumber: 3, runKind: 'AUDITION', assemblyId: 'as-1', assemblyVersion: 1, approval: 'TAKES_APPROVED' }, approved: null, ...over }) as ProjectStoryboardView;
const job = (type: JobView['type'], status: JobView['status'] = 'RUNNING') => ({ id: `job-${type}`, type, status }) as JobView;
const project = (status: ProjectDetailView['status'], over: Partial<Pick<ProjectDetailView, 'failedFromStatus' | 'jobs' | 'storyboard' | 'narration'>> = {}) => ({ slug: 'tulip-mania', status, failedFromStatus: null, jobs: [], storyboard: null, narration: narration(run3()), ...over });

describe("a project's next step", () => {
  it('from an approved script: audition voices', () => {
    expect(nextStep(project('SCRIPT_APPROVED', { narration: narration(null) }), REAL)).toEqual({
      text: 'Choose a narrator: audition voices on the Voice page.',
      action: { label: 'Audition voices', to: '/projects/tulip-mania/voice?tab=generate' },
      tone: 'TODO',
    });
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11, { stale: true })) }), REAL)).toMatchObject({ text: 'Voice run 3 (C expressive) narrates an older version of the script: audition the approved script.', action: { label: 'Audition voices' } });
  });

  it('while takes are generated: wait, watching the Voice page', () => {
    for (const p of [project('VOICE_GENERATING'), project('VOICE_REVIEW', { jobs: [job('VOICE', 'QUEUED')] })]) {
      expect(nextStep(p, REAL)).toEqual({ text: 'The narration is being generated: the Voice page fills in as each chunk is done.', action: { label: 'Watch it on the Voice page', to: '/projects/tulip-mania/voice' }, tone: 'WAIT' });
    }
  });

  it('the chosen run with takes to review: approve them, on that run', () => {
    expect(nextStep(project('VOICE_REVIEW'), REAL)).toEqual({
      text: 'Approve the takes of Voice run 3 (C expressive): 0 of 11 approved.',
      action: { label: "Approve run 3's takes", to: '/projects/tulip-mania/voice?run=3#takes' },
      tone: 'TODO',
    });
  });

  it('its takes approved and no storyboard: plan the storyboard for that run', () => {
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)) }), REAL)).toEqual({
      text: 'Plan the storyboard for Voice run 3 (C expressive).',
      action: { label: 'Plan the storyboard', to: '/projects/tulip-mania/storyboard?run=3#plan' },
      tone: 'TODO',
    });
    // A storyboard of another run is an earlier try: the chosen run is planned.
    const other = board({ narration: { runId: 'run-2', runNumber: 2, runKind: 'AUDITION', assemblyId: 'as-2', assemblyVersion: 1, approval: 'TAKES_APPROVED' } });
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: other }), REAL)?.action.to).toBe('/projects/tulip-mania/storyboard?run=3#plan');
  });

  it('a storyboard being planned: wait, watching the Storyboard page', () => {
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), jobs: [job('STORYBOARD_PREVIEW')] }), REAL)).toEqual({
      text: 'The storyboard is being planned: the Storyboard page updates when it is saved.',
      action: { label: 'Watch it on the Storyboard page', to: '/projects/tulip-mania/storyboard' },
      tone: 'WAIT',
    });
  });

  it('storyboard v1 in review: review and approve it, or approve the takes it is timed on first', () => {
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: board() }), REAL)).toEqual({
      text: 'Review storyboard v1 and approve it.',
      action: { label: 'Review storyboard v1', to: '/projects/tulip-mania/storyboard?v=1#decision' },
      tone: 'TODO',
    });
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(4)), storyboard: board({ status: 'CHANGES_REQUESTED', narration: { ...board().narration, approval: 'UNREVIEWED' } }) }), REAL)).toMatchObject({
      text: 'Approve the takes of Voice run 3 (C expressive): 4 of 11 approved; then approve storyboard v1.',
      action: { to: '/projects/tulip-mania/voice?run=3#takes' },
    });
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: board({ stale: true }) }), REAL)).toMatchObject({ action: { label: 'Open storyboard v1', to: '/projects/tulip-mania/storyboard?v=1' } });
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: board({ status: 'REJECTED' }) }), REAL)).toMatchObject({ text: 'Storyboard v1 was rejected: plan the storyboard for Voice run 3 (C expressive) again.', action: { to: '/projects/tulip-mania/storyboard?run=3#plan' } });
  });

  it('a rejected edit of an approved preview: the approval stands, so narrate the whole script, not a re-plan', () => {
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: board({ version: 2, status: 'REJECTED', approved: { version: 1, stale: false } }) }), REAL)).toEqual({
      text: "Storyboard v2 was rejected; v1 stays approved. Narrate the whole script: an audition is not the film's final narration.",
      action: { label: 'Narrate the whole script', to: '/projects/tulip-mania/voice?tab=generate&scope=full' },
      tone: 'TODO',
    });
    for (const approved of [null, { version: 1, stale: true }]) {
      expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: board({ version: 2, status: 'REJECTED', approved }) }), REAL)).toMatchObject({
        text: 'Storyboard v2 was rejected: plan the storyboard for Voice run 3 (C expressive) again.',
        action: { to: '/projects/tulip-mania/storyboard?run=3#plan' },
      });
    }
  });

  it('the preview approved: narrate the whole script; then its takes; then the VOICE gate', () => {
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: board({ status: 'APPROVED' }) }), REAL)).toEqual({
      text: "Storyboard v1 is approved. Narrate the whole script: an audition is not the film's final narration.",
      action: { label: 'Narrate the whole script', to: '/projects/tulip-mania/voice?tab=generate&scope=full' },
      tone: 'TODO',
    });
    const full = run3(40, { id: 'run-9', number: 9, kind: 'FULL', variant: null, label: 'The whole script', takes: { approved: 40, total: 80 } });
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11), { full }), storyboard: board({ status: 'APPROVED' }) }), REAL)).toMatchObject({
      text: 'Approve the takes of Voice run 9 (the whole script): 40 of 80 approved.',
      action: { to: '/projects/tulip-mania/voice?run=9#takes' },
    });
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11), { full: { ...full, takes: { approved: 80, total: 80 } } }) }), REAL)).toEqual({
      text: 'Every take of the whole narration is approved: approve the narration on the Voice page.',
      action: { label: 'Approve the narration', to: '/projects/tulip-mania/voice?run=9#narration-gate' },
      tone: 'TODO',
    });
  });

  it('every take approved, and a name corrected since: to the part that says it the old way, not to a button that refuses (KI-973)', () => {
    const all = { takes: { approved: 80, total: 80 }, id: 'run-9', number: 9, kind: 'FULL' as const, variant: null };
    const step = (oldNames?: number) => nextStep(project('VOICE_REVIEW', { narration: narration(run3(11), { full: run3(80, { ...all, ...(oldNames ? { oldNames } : {}) }) }) }), REAL);
    expect(step(1)).toEqual({
      text: '1 part still says a name the old way: record it again, then approve the narration.',
      action: { label: 'Record that part again', to: `/projects/tulip-mania/voice?run=9#${ANCHORS.names}` },
      tone: 'TODO',
    });
    expect(step(3)).toMatchObject({ text: '3 parts still say a name the old way: record them again, then approve the narration.', action: { label: 'Record those parts again' } });
    expect(step()!.action.label).toBe('Approve the narration');
  });

  it('after the VOICE gate: plan the whole storyboard, wait for it, review it, and done', () => {
    expect(nextStep(project('VOICE_COMPLETE'), REAL)).toEqual({ text: 'The narration is approved: plan the storyboard of the whole film on it.', action: { label: 'Plan the storyboard', to: '/projects/tulip-mania/storyboard#plan' }, tone: 'TODO' });
    expect(nextStep(project('VISUAL_PLANNING', { jobs: [job('VISUAL_PLAN')] }), REAL)?.tone).toBe('WAIT');
    expect(nextStep(project('VISUAL_PLANNING'), REAL)).toMatchObject({ text: 'The storyboard was sent back: plan it again.', action: { to: '/projects/tulip-mania/storyboard#plan' } });
    expect(nextStep(project('STORYBOARD_REVIEW', { storyboard: board({ version: 4, scope: 'FULL' }) }), REAL)).toMatchObject({ text: 'Review storyboard v4 and approve it.', action: { to: '/projects/tulip-mania/storyboard?v=4#decision' } });
    expect(nextStep(project('STORYBOARD_APPROVED', { storyboard: board({ status: 'APPROVED', scope: 'FULL' }) }), REAL)).toEqual({ text: 'The storyboard is approved. The animated video is made from it, on the Animation page.', action: { label: 'Open the storyboard', to: '/projects/tulip-mania/storyboard' }, tone: 'DONE' });
  });

  it('a narration that stopped: to the Retry of its job, which makes only the missing parts, and why it stopped (KI-970)', () => {
    // As the voice job leaves its error after its last try.
    const error =
      'Error: The voice service is not answering. The takes already made are kept, and only the missing ones are asked ' +
      'for again. Press Retry when it works again. It said: [elevenlabs] /v1/text-to-speech/x: HTTP 503: down';
    const failed = { ...job('VOICE', 'FAILED'), error };
    const step = nextStep(project('FAILED', { failedFromStatus: 'VOICE_GENERATING', jobs: [failed] }), REAL)!;
    expect(step).toEqual({
      text: 'Making the narration stopped. Retry on its failed job makes only the parts that are missing; a new narration pays for all of them again.',
      action: { label: 'Open its jobs', to: '/projects/tulip-mania#jobs' },
      tone: 'TODO',
      note: 'The voice service is not answering. The takes already made are kept, and only the missing ones are asked for again. Press Retry when it works again.',
    });
    expect(nextStep(project('FAILED', { failedFromStatus: 'VOICE_GENERATING' }), REAL)).not.toHaveProperty('note');
    // The project's own page does not send the owner away from that Retry.
    expect(failedWay(step)).toBe('Retry the failed job below, or rewind.');
    expect(failedWay(null)).toBe('Retry the failed job below, or rewind.');
  });

  it('a failed planning job: start it again from its page', () => {
    const plan = nextStep(project('FAILED', { failedFromStatus: 'VISUAL_PLANNING' }), REAL);
    expect(plan).toEqual({
      text: 'Planning the storyboard failed: plan it again.',
      action: { label: 'Plan the storyboard', to: '/projects/tulip-mania/storyboard#plan' },
      tone: 'TODO',
    });
    expect(failedWay(plan)).toBe('Start it again from its page (the next step above), or rewind.');
    // Elsewhere, or where the stage is a MOCK placeholder, the Overview's retry stays the next action.
    expect(nextStep(project('FAILED', { failedFromStatus: 'SCRIPT_DRAFT' }), REAL)).toBeNull();
    expect(nextStep(project('FAILED', { failedFromStatus: 'VOICE_GENERATING' }), ['SCRIPT'])).toBeNull();
    expect(nextStep(project('FAILED', { failedFromStatus: 'VISUAL_PLANNING' }), ['SCRIPT', 'VOICE'])).toBeNull();
  });

  it('none before an approved script, after the storyboard, on another failure, or where the stage is a MOCK placeholder', () => {
    for (const status of ['IDEA', 'RESEARCH_REVIEW', 'STORY_SELECTION', 'SCRIPT_REVIEW', 'VISUAL_GENERATING', 'PUBLISHED', 'FAILED'] as const) expect(nextStep(project(status), REAL)).toBeNull();
    expect(nextStep(project('VOICE_REVIEW'), ['SCRIPT'])).toBeNull();
    expect(nextStep(project('VOICE_COMPLETE'), ['SCRIPT', 'VOICE'])).toBeNull();
    // Without a real storyboard, an audition's approved takes lead to the whole narration.
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)) }), ['VOICE'])?.action.label).toBe('Narrate the whole script');
  });

  it("name the page its button opens (the project tab marked)", () => {
    expect(stepPage(nextStep(project('VOICE_REVIEW'), REAL)!)).toBe('/projects/tulip-mania/voice');
    expect(stepPage(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)) }), REAL)!)).toBe('/projects/tulip-mania/storyboard');
  });

  it('name a run by its variant, or by what it narrates', () => {
    expect(runName(run3())).toBe('Voice run 3 (C expressive)');
    expect(runName({ number: 5, variant: null, kind: 'AUDITION' })).toBe('Voice run 5 (audition)');
    expect(runName({ number: 9, variant: null, kind: 'FULL' })).toBe('Voice run 9 (the whole script)');
  });
});

describe('"Storyboard this run"', () => {
  const p = (status: ProjectDetailView['status']) => ({ slug: 'tulip-mania', status });
  const r = (approved: number, over: Partial<Parameters<typeof storyboardRun>[1]> = {}) => ({ number: 3, stale: false, chunkCount: 11, takes: { APPROVED: approved, IN_REVIEW: 11 - approved }, assembly: { status: 'IN_REVIEW' }, ...over });

  it('opens the Storyboard page with the run chosen once its takes are approved', () => {
    expect(storyboardRun(p('VOICE_REVIEW'), r(11), REAL)).toEqual({ to: '/projects/tulip-mania/storyboard?run=3#plan', reason: null });
    expect(storyboardRun(p('VOICE_COMPLETE'), r(11), REAL)?.to).toBe('/projects/tulip-mania/storyboard?run=3#plan');
  });

  it('says why not yet', () => {
    expect(storyboardRun(p('VOICE_REVIEW'), r(9), REAL)).toEqual({ to: null, reason: "Approve this run's takes first" });
    expect(storyboardRun(p('VOICE_REVIEW'), r(11, { stale: true }), REAL)?.reason).toBe('This run narrates an older version of the script');
    expect(storyboardRun(p('VOICE_REVIEW'), r(11, { assembly: null }), REAL)?.reason).toBe('This run is not assembled yet');
    expect(storyboardRun(p('VOICE_GENERATING'), r(11), REAL)?.reason).toBe('A storyboard is planned once the voice job has finished');
    expect(storyboardRun(p('STORYBOARD_REVIEW'), r(11), REAL)?.reason).toBe("The storyboard is now planned on the film's approved narration");
    expect(storyboardRun(p('STORYBOARD_REVIEW'), r(11, { assembly: { status: 'APPROVED' } }), REAL)?.to).toBe('/projects/tulip-mania/storyboard?run=3#plan');
  });

  it('is not offered without a real storyboard engine or past the storyboard', () => {
    expect(storyboardRun(p('VOICE_REVIEW'), r(11), ['VOICE'])).toBeNull();
    expect(storyboardRun(p('VISUAL_GENERATING'), r(11), REAL)).toBeNull();
  });
});

describe('the animated render as the next step', () => {
  const ANIMATED = [...REAL, 'ANIMATION_RENDER'];
  const approved = (over: Partial<ProjectStoryboardView> = {}) => board({ status: 'APPROVED', ...over });
  const preview = (over: Partial<Pick<ProjectDetailView, 'jobs' | 'storyboard'>> = {}) => project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: approved(), ...over });

  it('an approved storyboard with no render: render it, about the estimate, on the Animation page (never one click)', () => {
    expect(nextStep(preview(), ANIMATED, { estimateUsd: 0.4231 })).toEqual({
      text: 'Storyboard v1 is approved: render the animated version (about $0.42). You confirm the cost on the Animation page first.',
      action: { label: 'Render the animated version (about $0.42)', to: '/projects/tulip-mania/animation#render' },
      tone: 'TODO',
    });
    // The estimate not known yet: no amount, the same page.
    expect(nextStep(preview(), ANIMATED)).toMatchObject({ action: { label: 'Render the animated version', to: '/projects/tulip-mania/animation#render' } });
    expect(nextStep(preview(), ANIMATED)).not.toHaveProperty('note');
    // KI-911: no estimate, for a reason that is no fault (only a preview is approved): no amount, the reason as a note.
    const noPrice = nextStep(preview(), ANIMATED, { estimateUsd: null, note: 'The full storyboard is not approved yet, so there is no price for the full video yet.' })!;
    expect(noPrice.text).toBe('Storyboard v1 is approved: render the animated version. You confirm the cost on the Animation page first.');
    expect(noPrice.note).toBe('The full storyboard is not approved yet, so there is no price for the full video yet.');
    expect(noPrice.action).toEqual({ label: 'Render the animated version', to: '/projects/tulip-mania/animation#render' });
    expect(stepPage(nextStep(preview(), ANIMATED)!)).toBe('/projects/tulip-mania/animation');
    // The whole film's storyboard approved: the same step.
    expect(nextStep(project('STORYBOARD_APPROVED', { storyboard: approved({ version: 4, scope: 'FULL' }) }), ANIMATED, { estimateUsd: 1.2 })).toMatchObject({ text: expect.stringContaining('Storyboard v4 is approved: render the animated version (about $1.20)') });
    // An approved version a rejected edit leaves standing.
    expect(nextStep(preview({ storyboard: board({ version: 2, status: 'REJECTED', approved: { version: 1, stale: false } }) }), ANIMATED)?.text).toMatch(/^Storyboard v1 is approved: render/);
  });

  it('a render running: wait; the last one failed: see why; one finished: the earlier next steps', () => {
    expect(nextStep(preview({ jobs: [job('ANIMATION_RENDER', 'RUNNING')] }), ANIMATED)).toEqual({
      text: 'The animated video is being rendered: the Animation page shows its progress.',
      // Each button names where on the page: tapped on the Animation page itself, a link to the page alone did nothing.
      action: { label: 'Watch it on the Animation page', to: '/projects/tulip-mania/animation#render-progress' },
      tone: 'WAIT',
    });
    // The failed render is the one the page opens: the button lands on why it failed, not on the form for a new paid render.
    expect(nextStep(preview({ jobs: [job('ANIMATION_RENDER', 'FAILED')] }), ANIMATED)).toMatchObject({ tone: 'TODO', action: { to: '/projects/tulip-mania/animation#open-render' }, text: expect.stringMatching(/failed/) });
    expect(nextStep(preview({ jobs: [job('ANIMATION_RENDER', 'SUCCEEDED')] }), ANIMATED)?.action.label).toBe('Narrate the whole script');
    expect(nextStep(project('STORYBOARD_APPROVED', { storyboard: approved({ scope: 'FULL' }), jobs: [job('ANIMATION_RENDER', 'SUCCEEDED')] }), ANIMATED)).toEqual({
      text: 'The animated video is rendered: watch it and leave review notes on the Animation page.',
      action: { label: 'Watch the animated video', to: '/projects/tulip-mania/animation#open-render' },
      tone: 'DONE',
    });
  });

  it('not where the render is a MOCK stage, nor before a version is approved', () => {
    expect(nextStep(preview(), REAL)?.action.label).toBe('Narrate the whole script');
    expect(nextStep(project('VOICE_REVIEW', { narration: narration(run3(11)), storyboard: board() }), ANIMATED)?.action.label).toBe('Review storyboard v1');
  });
});

describe('the next step under the autopilot (a channel at L1)', () => {
  const auto = (state: 'OFF' | 'WORKING' | 'WAITING', stage: string | null = null, reason: string | null = null) => ({ level: 'L1' as const, enabled: true, state, stage, reason, budget: { spentUsd: 1, capUsd: 15 } });

  it('while it works: wait, watching the Judge panel', () => {
    expect(nextStep({ ...project('SCRIPT_DRAFT'), autopilot: auto('WORKING', 'script') }, REAL)).toEqual({ text: 'Autopilot is working on this (script).', action: { label: 'Watch the Judge panel', to: '/projects/tulip-mania#judge' }, tone: 'WAIT' });
  });

  it('waiting for the person: the gate and why, with the stage’s own button', () => {
    expect(nextStep({ ...project('RESEARCH_REVIEW'), autopilot: auto('WAITING', 'Gate 1: the research dossier', 'At L1 you approve the idea.') }, REAL)).toEqual({
      // KI-911: the stage without the server's label for the step; the button still goes by that label.
      text: 'Waiting for you: the research dossier. At L1 you approve the idea.',
      action: { label: 'Review the research dossier', to: '/projects/tulip-mania/research' },
      tone: 'TODO',
    });
    expect(nextStep({ ...project('STORYBOARD_APPROVED'), autopilot: auto('WAITING', 'Gate 2: the finished video', null) }, REAL)).toMatchObject({ text: 'Waiting for you: the finished video.', action: { label: 'Watch the animated video', to: '/projects/tulip-mania/animation#open-render' } });
    // An escalated narration: the Voice page's own step is the button.
    expect(nextStep({ ...project('VOICE_REVIEW'), autopilot: auto('WAITING', 'the narration', 'Judge escalated it.') }, REAL)).toMatchObject({ text: 'Waiting for you: the narration. Judge escalated it.', action: { to: '/projects/tulip-mania/voice?run=3#takes' } });
    // No step of the stage's own: the Judge panel.
    expect(nextStep({ ...project('STORY_REVIEW'), autopilot: auto('WAITING', 'the story architecture', null) }, REAL)?.action).toEqual({ label: 'Open the Judge panel', to: '/projects/tulip-mania#judge' });
  });

  it('L0 (OFF): the stage’s own step, unchanged', () => {
    expect(nextStep({ ...project('VOICE_REVIEW'), autopilot: auto('OFF') }, REAL)).toEqual(nextStep(project('VOICE_REVIEW'), REAL));
  });
});

describe('the parts of a page that the episode links a story\'s step to', () => {
  it('are this app\'s own anchors: a failed animation\'s Retry stands on that render, a narration\'s among the jobs (KI-970, KI-984)', () => {
    const part = (href: string) => href.split('#')[1];
    expect(part(storyStepHref({ kind: 'RETRY', job: 'ANIMATION_RENDER' }, 'p1'))).toBe(ANCHORS.open);
    expect(part(storyStepHref({ kind: 'RETRY', job: 'VOICE' }, 'p1'))).toBe(ANCHORS.jobs);
    expect(part(storyStepHref({ kind: 'START', job: 'ANIMATION_RENDER' }, 'p1'))).toBe(ANCHORS.render);
  });
});

// KI-975: the parts of an episode. What the Voice page has when each step is asked for.
describe('the next step of a part of an episode (KI-975)', () => {
  const ANIMATED = [...REAL, 'ANIMATION_RENDER'];
  const RECORD = '/projects/tulip-mania/voice?tab=generate&scope=full';
  type Over = Partial<
    Pick<ProjectDetailView, 'failedFromStatus' | 'jobs' | 'storyboard' | 'narration' | 'autopilot' | 'script'>
  > & {
    episode?: { href: string } | null;
    line?: StoryOnEpisode | null;
  };
  /** The story's line as its episode's page has it, from the same facts, while the owner decides every step. */
  const lineAt = (
    episodeStatus: EpisodeStatus,
    status: ProjectDetailView['status'],
    over: Partial<Parameters<typeof storyLaneOf>[0]> = {},
  ): StoryOnEpisode => {
    const { state, doing, asks } = storyLaneOf({ n: 2, episodeStatus, status, owner: true, ...over });
    return { state, doing, ...(asks ? { asks } : {}), href: '/episodes/ep-1' };
  };
  const part = (kind: 'EPISODE_STORY' | 'EPISODE_FRAME', status: ProjectDetailView['status'], over: Over = {}) => ({
    ...project(status, over),
    kind,
    ...(over.autopilot ? { autopilot: over.autopilot } : {}),
    ...(over.episode !== undefined ? { episode: over.episode } : {}),
    ...(over.line !== undefined ? { line: over.line } : {}),
    ...(over.script !== undefined ? { script: over.script } : {}),
  });
  const wholeRun = (approved: number, over: Partial<NarrationRunView> = {}) =>
    run3(approved, {
      id: 'run-9',
      number: 9,
      kind: 'FULL',
      variant: null,
      label: 'The whole script',
      takes: { approved, total: 40 },
      ...over,
    });
  /** The five things there can be to listen to. */
  const RUNS = {
    none: narration(null),
    test: narration(run3(11)),
    full: narration(wholeRun(12), { full: wholeRun(12) }),
    fullApproved: narration(wholeRun(40), { full: wholeRun(40) }),
    oldScript: narration(wholeRun(40, { stale: true })),
  };
  type Runs = keyof typeof RUNS;
  const all: Runs[] = ['none', 'test', 'full', 'fullApproved', 'oldScript'];
  const TAKES = '/projects/tulip-mania/voice?run=9#takes';
  const GATE = '/projects/tulip-mania/voice?run=9#narration-gate';
  const PLAN = '/projects/tulip-mania/storyboard#plan';

  // Status, what was recorded, where the one button goes. A run that is not the whole approved script is no recording.
  const STORY: [ProjectDetailView['status'], Runs[], string | null][] = [
    ['SCRIPT_REVIEW', all, null],
    ['SCRIPT_APPROVED', all, RECORD],
    ['VOICE_GENERATING', all, RECORD],
    ['VOICE_REVIEW', ['none', 'test', 'oldScript'], RECORD],
    ['VOICE_REVIEW', ['full'], TAKES],
    ['VOICE_REVIEW', ['fullApproved'], GATE],
    ['VOICE_COMPLETE', ['fullApproved'], PLAN],
    ['VISUAL_PLANNING', ['fullApproved'], PLAN],
    ['PUBLISHED', all, null],
  ];
  it.each(STORY)('a story at %s with %j: the button goes to %s', (status, runs, to) => {
    for (const run of runs) {
      const step = nextStep(part('EPISODE_STORY', status, { narration: RUNS[run] }), ANIMATED);
      expect(step?.action.to ?? null, run).toBe(to);
      expect(JSON.stringify(step ?? ''), run).not.toMatch(/[Aa]udition|film/);
    }
  });

  // Where the episode stands, the story's status, and what the card says: a wait, or the button of its own step.
  const ORDER = `${EPISODE_PROGRESS_WORDS.wait.ORDER}.`;
  const RUNTIME = `${EPISODE_PROGRESS_WORDS.wait.RUNTIME}.`;
  const EPISODES: [EpisodeStatus, 'SCRIPT_APPROVED' | 'VOICE_COMPLETE', { waits: string } | { to: string }][] = [
    ['COMMISSIONING', 'SCRIPT_APPROVED', { waits: ORDER }],
    ['SCRIPTING', 'SCRIPT_APPROVED', { waits: ORDER }],
    ['ORDERING', 'SCRIPT_APPROVED', { waits: ORDER }],
    ['NARRATING', 'SCRIPT_APPROVED', { to: RECORD }],
    ['PRODUCING', 'SCRIPT_APPROVED', { to: RECORD }],
    ['NARRATING', 'VOICE_COMPLETE', { waits: RUNTIME }],
    ['PRODUCING', 'VOICE_COMPLETE', { to: PLAN }],
  ];
  it.each(EPISODES)('with the episode at %s, a story at %s: %j, as its page says', (episode, status, says) => {
    const line = lineAt(episode, status);
    const runs = status === 'SCRIPT_APPROVED' ? all : (['fullApproved'] as const);
    for (const run of runs) {
      const step = nextStep(part('EPISODE_STORY', status, { narration: RUNS[run], line }), ANIMATED)!;
      if ('to' in says) expect(step, run).toMatchObject({ tone: 'TODO', action: { to: says.to } });
      else {
        expect(step, run).toEqual({
          text: says.waits,
          action: { label: 'Open the episode', to: '/episodes/ep-1' },
          tone: 'WAIT',
          note: 'Until then its episode may still shorten this story.',
        });
      }
    }
    // The episode's page says the same of the same facts.
    expect(line.state).toBe('to' in says ? 'YOU' : 'WAIT');
  });

  it('a wait never hides the first story made ahead, what runs, or the step where the episode is not known', () => {
    const ahead = lineAt('SCRIPTING', 'SCRIPT_APPROVED', { ahead: true });
    expect(nextStep(part('EPISODE_STORY', 'SCRIPT_APPROVED', { line: ahead }), ANIMATED)?.action.to).toBe(RECORD);
    for (const line of [null, undefined]) {
      const p = part('EPISODE_STORY', 'SCRIPT_APPROVED', line === null ? { line } : {});
      expect(nextStep(p, ANIMATED)?.action.to).toBe(RECORD);
    }
    const ordering = lineAt('ORDERING', 'SCRIPT_APPROVED');
    const recorded = part('EPISODE_STORY', 'SCRIPT_APPROVED', { jobs: [job('VOICE')], line: ordering });
    expect(nextStep(recorded, ANIMATED)?.text).toMatch(/^The story is being recorded/);
    const narrating = lineAt('NARRATING', 'VOICE_COMPLETE');
    const planned = part('EPISODE_STORY', 'VOICE_COMPLETE', { jobs: [job('VISUAL_PLAN')], line: narrating });
    expect(nextStep(planned, ANIMATED)?.text).toMatch(/^The storyboard is being planned/);
    // Another wait of the episode's page is said in its words alone.
    const turn = { ...ordering, doing: 'Waits its turn' };
    expect(nextStep(part('EPISODE_STORY', 'SCRIPT_APPROVED', { line: turn }), ANIMATED)).toEqual({
      text: 'Waits its turn.',
      action: { label: 'Open the episode', to: '/episodes/ep-1' },
      tone: 'WAIT',
    });
  });

  it('a wait stands over an autopilot switched off, which asks for the next step; one at work is said first', () => {
    const auto = (state: 'WORKING' | 'WAITING') =>
      ({ level: 'L1', enabled: state === 'WORKING', state, stage: 'voice', reason: null }) as never;
    const says = (state: 'WORKING' | 'WAITING', line: StoryOnEpisode) =>
      nextStep(part('EPISODE_STORY', 'SCRIPT_APPROVED', { line, autopilot: auto(state) }), ANIMATED)!.text;
    expect(says('WAITING', lineAt('ORDERING', 'SCRIPT_APPROVED'))).toBe(ORDER);
    expect(says('WAITING', lineAt('NARRATING', 'SCRIPT_APPROVED'))).toMatch(/^Waiting for you/);
    expect(says('WORKING', lineAt('ORDERING', 'SCRIPT_APPROVED'))).toMatch(/^Autopilot is working/);
  });

  // What the owner is asked about a story comes before its next paid step: the hold on its episode, its names, what the
  // studio itself could not decide. The button is where it is answered; the card said "Record the whole story" there.
  const ASKED: [string, Partial<Parameters<typeof storyLaneOf>[0]>, string, NextStep['action'], string][] = [
    [
      'its episode is on hold over it',
      { held: true },
      `${EPISODE_PROGRESS_WORDS.held}.`,
      { label: 'Open the episode', to: '/episodes/ep-1' },
      'waits for you',
    ],
    [
      'its names are not checked',
      { names: 2 },
      'Waits for you: how 2 names are said.',
      { label: 'Check the names', to: '/projects/tulip-mania/voice?tab=pronunciation' },
      'names to check',
    ],
    [
      'the studio asks about it',
      { escalation: { kind: 'budget' } },
      'Its next step costs more than its budget allows.',
      { label: 'Open the Judge panel', to: '/projects/tulip-mania#judge' },
      'waits for you',
    ],
  ];
  it.each(ASKED)('%s: that is its next step, not the paid one (KI-975)', (_name, asked, text, action, note) => {
    for (const [episode, status] of [
      ['NARRATING', 'SCRIPT_APPROVED'],
      ['ORDERING', 'SCRIPT_APPROVED'],
      ['NARRATING', 'VOICE_COMPLETE'],
      ['PRODUCING', 'VOICE_COMPLETE'],
    ] as const) {
      const line = lineAt(episode, status, asked);
      const step = nextStep(part('EPISODE_STORY', status, { narration: RUNS.fullApproved, line }), ANIMATED);
      expect(step, `${episode} ${status}`).toEqual({ text, action, tone: 'TODO' });
      expect(heldBackNote(step)).toBe(note);
      // The button for its storyboard on the Voice page says the same.
      const run = { ...wholeRun(40), chunkCount: 40, takes: { APPROVED: 40 }, assembly: { status: 'APPROVED' } };
      const p = { ...project(status), kind: 'EPISODE_STORY' as const };
      if (status === 'VOICE_COMPLETE') {
        expect(storyboardRun(p, run as never, ANIMATED, step)).toEqual({ to: null, reason: text.replace(/\.$/, '') });
        expect(storyboardRun(p, run as never, ANIMATED)?.to).toBe('/projects/tulip-mania/storyboard?run=9#plan');
      }
    }
    // An ordinary step of its owner's keeps the paid button, and its tab is ready.
    const own = lineAt('NARRATING', 'SCRIPT_APPROVED');
    const paid = nextStep(part('EPISODE_STORY', 'SCRIPT_APPROVED', { line: own }), ANIMATED);
    expect([paid?.action.to, heldBackNote(paid)]).toEqual([RECORD, null]);
  });

  it('a question to the owner stands over an autopilot switched off; its own is said with its reason', () => {
    const reason = 'Why it stopped.';
    const autopilot = { level: 'L1', enabled: false, state: 'WAITING', stage: 'voice', reason } as never;
    const says = (asked: Partial<Parameters<typeof storyLaneOf>[0]>) => {
      const line = lineAt('NARRATING', 'SCRIPT_APPROVED', asked);
      return nextStep(part('EPISODE_STORY', 'SCRIPT_APPROVED', { line, autopilot }), ANIMATED)!;
    };
    const text = `${EPISODE_PROGRESS_WORDS.held}.`;
    expect(says({ held: true })).toMatchObject({ text, action: { to: '/episodes/ep-1' } });
    expect(says({ escalation: { kind: 'budget' } })).toMatchObject({
      text: expect.stringMatching(/^Waiting for you: .*Why it stopped\.$/),
      action: { to: '/projects/tulip-mania#judge' },
    });
  });

  it('a wait is said on the tab of the step it holds back, and what runs or is done is not', () => {
    const step = (over: Over) => nextStep(part('EPISODE_STORY', 'SCRIPT_APPROVED', over), ANIMATED);
    const line = lineAt('ORDERING', 'SCRIPT_APPROVED');
    expect(heldBackNote(step({ line }))).toBe('waits for its episode');
    expect(heldBackNote(step({ line, jobs: [job('VOICE')] }))).toBeNull();
    const working = { level: 'L1', enabled: true, state: 'WORKING', stage: 'voice', reason: null } as never;
    expect(heldBackNote(step({ line, autopilot: working }))).toBeNull();
    const done = nextStep(part('EPISODE_FRAME', 'VOICE_COMPLETE', { episode: { href: '/episodes/ep-1' } }), REAL);
    expect(heldBackNote(done)).toBeNull();
    expect(heldBackNote(null)).toBeNull();
  });

  /** A recording that stopped, as the voice job leaves its error after its last try. */
  const stopped = {
    ...job('VOICE', 'FAILED'),
    error: 'Error: Your voice plan has too few characters left. It said: [elevenlabs] HTTP 401: quota_exceeded',
  };
  const FAILED: ['EPISODE_STORY' | 'EPISODE_FRAME', string, string, string][] = [
    ['EPISODE_STORY', 'the story', 'record all of it again', 'Record the whole story'],
    ['EPISODE_FRAME', 'the presenter’s lines', 'record them all again', 'Record the presenter’s lines'],
  ];
  it.each(FAILED)('%s whose recording failed: to its Retry, as a film’s, and why it stopped (KI-970)', (kind, ...words) => {
    const [what, whole, label] = words;
    const again: NextStep = {
      text: `Recording ${what} failed: ${whole}.`,
      action: { label, to: RECORD },
      tone: 'TODO',
    };
    for (const run of all) {
      const from = { failedFromStatus: 'VOICE_GENERATING', narration: RUNS[run] } as const;
      const failed = (jobs: JobView[]) => part(kind, 'FAILED', { ...from, jobs });
      // A job of another kind stands before it, and an older try that went well after it.
      const jobs = [job('SCRIPT', 'FAILED'), stopped, job('VOICE', 'SUCCEEDED')];
      const step = nextStep(failed(jobs), REAL);
      expect(step, run).toEqual({
        text:
          `Recording ${what} stopped. Retry on its failed job makes only the parts that are missing; ` +
          'a new recording pays for all of them again.',
        action: { label: 'Open its jobs', to: '/projects/tulip-mania#jobs' },
        tone: 'TODO',
        note: 'Your voice plan has too few characters left.',
      });
      // The project's page points to the same Retry, and so does the Voice page's card, before all of it again.
      expect(failedWay(step)).toBe('Retry the failed job below, or rewind.');
      expect(recordAside(failed(jobs)), run).toMatchObject({ first: true, action: { to: step!.action.to } });

      // With no failed job in the list there is no Retry to press: all of it is recorded again, and nothing names one.
      for (const none of [[], [job('VOICE', 'SUCCEEDED')]]) {
        expect(nextStep(failed(none), REAL), run).toEqual(again);
        expect(failedWay(again)).toBe('Start it again from its page (the next step above), or rewind.');
        expect(recordAside(failed(none)), run).toBeNull();
      }
    }
  });

  it.each(['FILM', 'EPISODE_STORY', 'EPISODE_FRAME'] as const)(
    '%s with every take approved, and a name corrected since: to the part that says it the old way (KI-973)',
    (kind) => {
      const step = (oldNames?: number) => {
        const full = wholeRun(40, oldNames ? { oldNames } : {});
        return nextStep({ ...project('VOICE_REVIEW', { narration: narration(full, { full }) }), kind }, REAL);
      };
      expect(step(1)).toEqual({
        text: '1 part still says a name the old way: record it again, then approve the narration.',
        action: { label: 'Record that part again', to: `/projects/tulip-mania/voice?run=9#${ANCHORS.names}` },
        tone: 'TODO',
      });
      expect(step(2)?.action.label).toBe('Record those parts again');
      expect(step()?.action).toEqual({ label: 'Approve the narration', to: GATE });
    },
  );

  it('a story whose storyboard failed is planned again; one that failed before is left to its own pages', () => {
    const planning = part('EPISODE_STORY', 'FAILED', { failedFromStatus: 'VISUAL_PLANNING' });
    expect(nextStep(planning, REAL)?.action.to).toBe(PLAN);
    expect(nextStep(part('EPISODE_STORY', 'FAILED', { failedFromStatus: 'SCRIPT_DRAFT' }), REAL)).toBeNull();
  });

  it('a story being recorded: wait; sent back (nothing runs): record again, or a few parts for less', () => {
    const recording = part('EPISODE_STORY', 'VOICE_GENERATING', { jobs: [job('VOICE')], narration: RUNS.full });
    expect(nextStep(recording, REAL)).toMatchObject({ tone: 'WAIT', action: { to: '/projects/tulip-mania/voice' } });
    expect(nextStep(part('EPISODE_STORY', 'VOICE_GENERATING', { narration: RUNS.full }), REAL)).toMatchObject({
      text: 'The narration was sent back: record the story again.',
      tone: 'TODO',
      note: 'Only some parts wrong? Record those again in voice run 9: it costs less than all of it.',
    });
    expect(nextStep(part('EPISODE_STORY', 'VOICE_GENERATING', { narration: RUNS.none }), REAL)).not.toHaveProperty(
      'note',
    );
  });

  it('says why a story is recorded: nothing yet, only a part of it, or another script', () => {
    const says = (run: Runs) => nextStep(part('EPISODE_STORY', 'VOICE_REVIEW', { narration: RUNS[run] }), REAL)!.text;
    expect(says('none')).toBe('Record the whole story. You see the price before it starts.');
    expect(says('test')).toBe('Record the whole story: a recording of a part of it is not its narration.');
    expect(says('oldScript')).toBe('The script has changed since it was recorded: record the whole story again.');
  });

  it('a story is never planned or rendered from a preview of a part, whatever was approved of it', () => {
    const preview = board({ status: 'APPROVED' });
    for (const status of ['SCRIPT_APPROVED', 'VOICE_REVIEW'] as const) {
      const p = part('EPISODE_STORY', status, { narration: RUNS.test, storyboard: preview });
      expect(nextStep(p, ANIMATED)?.action.to).toBe(RECORD);
    }
    for (const status of ['VOICE_COMPLETE', 'STORYBOARD_REVIEW', 'STORYBOARD_APPROVED'] as const) {
      const p = part('EPISODE_STORY', status, { narration: RUNS.fullApproved, storyboard: preview });
      expect(nextStep(p, ANIMATED)?.action.to, status).toBe(PLAN);
    }
    // Rendered from a preview of an audition, before the story was recorded: not the story's video.
    const early = part('EPISODE_STORY', 'VOICE_COMPLETE', {
      narration: RUNS.fullApproved,
      storyboard: preview,
      jobs: [job('ANIMATION_RENDER', 'SUCCEEDED')],
    });
    expect(nextStep(early, ANIMATED)?.action.to).toBe(PLAN);
  });

  it('a story’s own storyboard: review it, render it, watch it', () => {
    const whole = (over: Partial<ProjectStoryboardView>) => board({ version: 4, scope: 'FULL', ...over });
    const at = (status: ProjectDetailView['status'], over: Over) =>
      nextStep(part('EPISODE_STORY', status, { narration: RUNS.fullApproved, ...over }), ANIMATED);
    expect(at('STORYBOARD_REVIEW', { storyboard: whole({}) })?.action.to).toBe(
      '/projects/tulip-mania/storyboard?v=4#decision',
    );
    const approved = whole({ status: 'APPROVED' });
    expect(at('STORYBOARD_APPROVED', { storyboard: approved })?.action.to).toBe(
      '/projects/tulip-mania/animation#render',
    );
    expect(
      at('STORYBOARD_APPROVED', { storyboard: approved, jobs: [job('ANIMATION_RENDER', 'SUCCEEDED')] })?.tone,
    ).toBe('DONE');
    expect(at('VOICE_COMPLETE', { jobs: [job('VISUAL_PLAN')] })?.tone).toBe('WAIT');
  });

  const at = (hour: number) => new Date(Date.UTC(2026, 11, 25, hour)).toISOString();
  const render = (status: JobView['status'], hour: number) =>
    ({ ...job('ANIMATION_RENDER', status), id: `render-${hour}`, createdAt: at(hour) }) as JobView;
  /** A story whose own storyboard was approved at ten, with these renders (newest first, as the server lists them). */
  const approvedAtTen = (jobs: JobView[], line?: StoryOnEpisode) =>
    part('EPISODE_STORY', 'STORYBOARD_APPROVED', {
      narration: RUNS.fullApproved,
      storyboard: board({ version: 2, scope: 'FULL', status: 'APPROVED', decidedAt: at(10) }),
      jobs,
      ...(line ? { line } : {}),
    });
  const FORM = '/projects/tulip-mania/animation#render';
  const OPEN = '/projects/tulip-mania/animation#open-render';

  it('a render from before its storyboard was approved is not the story’s video: render it, never "done"', () => {
    // A preview's render before the whole storyboard; a re-planned story with its older video; one that failed.
    for (const jobs of [
      [render('SUCCEEDED', 8)],
      [render('FAILED', 9), render('SUCCEEDED', 8)],
      [render('FAILED', 9)],
    ]) {
      const p = approvedAtTen(jobs);
      expect(ownRenders(p).jobs).toEqual([]);
      expect(nextStep(p, ANIMATED, { estimateUsd: 21.5 })).toEqual({
        text:
          'Storyboard v2 is approved: render the animated version (about $21.50). ' +
          'You confirm the cost on the Animation page first.',
        action: { label: 'Render the animated version (about $21.50)', to: FORM },
        tone: 'TODO',
      });
      // As the episode's page says of the same story, whose newest render is of a storyboard replaced since (KI-659).
      expect(lineAt('PRODUCING', 'STORYBOARD_APPROVED').doing).toBe('Waits for you: start its animation');
    }
    // One still running counts whatever it is made from, as no other starts beside it.
    expect(nextStep(approvedAtTen([render('RUNNING', 9)]), ANIMATED)?.tone).toBe('WAIT');
    // Those asked for since are its own.
    expect(nextStep(approvedAtTen([render('SUCCEEDED', 11), render('FAILED', 8)]), ANIMATED)?.tone).toBe('DONE');
    const failed = nextStep(approvedAtTen([render('FAILED', 11), render('SUCCEEDED', 8)]), ANIMATED);
    expect(failed).toMatchObject({ tone: 'TODO', action: { to: OPEN }, text: expect.stringMatching(/failed/) });
    // A film counts every render, as it did.
    const film = { ...approvedAtTen([render('SUCCEEDED', 8)]), kind: 'FILM' as const };
    expect(ownRenders(film).jobs).toHaveLength(1);
    expect(nextStep(film, ANIMATED)?.tone).toBe('DONE');
  });

  it('a newer render of that storyboard failed: "done" only where the episode goes on with the finished one', () => {
    const jobs = [render('FAILED', 12), render('SUCCEEDED', 11)];
    expect(asksEpisode(approvedAtTen(jobs))).toBe(true);
    const newest = { render: { status: 'FAILED' as const, passed: false } };
    const failed = lineAt('PRODUCING', 'STORYBOARD_APPROVED', newest);
    const kept = lineAt('PRODUCING', 'STORYBOARD_APPROVED', { ...newest, segment: { status: 'RENDERED' } });
    expect([failed.state, kept.state]).toEqual(['FAILED', 'DONE']);
    for (const line of [failed, undefined]) {
      expect(nextStep(approvedAtTen(jobs, line), ANIMATED)).toMatchObject({ tone: 'TODO', action: { to: OPEN } });
    }
    expect(nextStep(approvedAtTen(jobs, kept), ANIMATED)?.tone).toBe('DONE');
    // Nothing to ask where the newest is the finished one, or where no render finished since the approval.
    const redone = [render('SUCCEEDED', 12), render('FAILED', 11)];
    expect(asksEpisode(approvedAtTen(redone))).toBe(false);
    expect(asksEpisode(approvedAtTen([render('FAILED', 11), render('SUCCEEDED', 8)]))).toBe(false);
  });

  /** The story's line on its episode for the tests below: it has the story's video, it has not, or it is not known. */
  const HAS = lineAt('PRODUCING', 'VOICE_COMPLETE', { segment: { status: 'RENDERED' } });
  const HAS_NOT = lineAt('PRODUCING', 'VOICE_COMPLETE');

  /** A story with its narration approved, storyboarded and rendered from it: by a preview, unless `over` says else. */
  const beside = (
    over: Partial<ProjectStoryboardView>,
    render: JobView['status'] | null = 'SUCCEEDED',
    line?: StoryOnEpisode | null,
  ) => {
    const narrated = {
      runId: 'run-9',
      runNumber: 9,
      runKind: 'FULL' as const,
      assemblyId: 'as-9',
      assemblyVersion: 1,
      approval: 'NARRATION_APPROVED' as const,
    };
    const story = part('EPISODE_STORY', 'VOICE_COMPLETE', {
      narration: RUNS.fullApproved,
      storyboard: board({ status: 'APPROVED', narration: narrated as never, ...over }),
      jobs: render ? [job('ANIMATION_RENDER', render)] : [],
    });
    return line === undefined ? story : { ...story, line };
  };
  const WATCH = {
    text: 'The animated video is rendered: watch it and leave review notes on the Animation page.',
    action: { label: 'Watch the animated video', to: '/projects/tulip-mania/animation#open-render' },
    tone: 'DONE',
  };

  it('a story made beside the pipeline, as the pilot’s first: its video, not "plan its storyboard" (KI-656)', () => {
    // From a preview storyboard: its video is the story's where its episode has it.
    expect(HAS.state).toBe('DONE');
    expect(nextStep(beside({}, 'SUCCEEDED', HAS), ANIMATED)).toEqual(WATCH);
    // A newer try that failed does not undo it.
    expect(nextStep(beside({}, 'FAILED', HAS), ANIMATED)).toEqual(WATCH);
    expect(nextStep(beside({}, 'RUNNING', HAS), ANIMATED)?.action.to).toMatch(/#render-progress$/);
    // From the storyboard of the whole story: its own, whatever the episode has yet.
    expect(nextStep(beside({ scope: 'FULL' }), ANIMATED)).toEqual(WATCH);
    expect(nextStep(beside({ scope: 'FULL' }, 'FAILED'), ANIMATED)?.action.to).toBe(WATCH.action.to);
    // Recorded again since: the storyboard and the video no longer match it.
    expect(nextStep(beside({ stale: true }, 'SUCCEEDED', HAS), ANIMATED)?.action.to).toBe(PLAN);
  });

  it('approved from a preview of its whole recording: that storyboard is the story’s own (KI-992)', () => {
    const whole = { wholeStory: true as const };
    // Its second stop: the episode asks the owner to watch it, so its line is theirs and not done.
    const stop = lineAt('PRODUCING', 'VOICE_COMPLETE', { held: true });
    expect(stop).toMatchObject({ state: 'YOU', asks: 'HOLD' });
    for (const line of [stop, HAS, HAS_NOT, null, undefined]) {
      expect(nextStep(beside(whole, 'SUCCEEDED', line), ANIMATED)).toEqual(WATCH);
      // Not rendered yet, or failed: that is what is left, never its storyboard again.
      expect(nextStep(beside(whole, null, line), ANIMATED)?.action.to).toBe(FORM);
      expect(nextStep(beside(whole, 'RUNNING', line), ANIMATED)?.tone).toBe('WAIT');
      expect(nextStep(beside(whole, 'FAILED', line), ANIMATED)?.action.to).toBe(OPEN);
    }
    // Edited since: the newest version waits for its review, and the approved one stands until then.
    const edited = { ...whole, version: 4, status: 'IN_REVIEW' as const };
    expect(nextStep(beside(edited, null, stop), ANIMATED)?.action.to).toBe('/projects/tulip-mania/storyboard?v=4#decision');
    const standing = { ...edited, approved: { version: 3, stale: false } as never };
    expect(nextStep(beside(standing, 'SUCCEEDED', stop), ANIMATED)).toEqual(WATCH);
    // A render from before that storyboard was approved is not of it.
    const old = { ...beside({ ...whole, decidedAt: at(10) }), jobs: [render('SUCCEEDED', 8)] };
    expect(ownRenders(old).jobs).toEqual([]);
    expect(nextStep(old, ANIMATED)?.action.to).toBe(FORM);
    // Recorded again since: it no longer matches, and its new storyboard is planned.
    expect(nextStep(beside({ ...whole, stale: true }, 'SUCCEEDED', HAS_NOT), ANIMATED)?.action.to).toBe(PLAN);
  });

  it('a video of a preview the episode does not have is not the story’s: never "done", never paid for again', () => {
    const left = nextStep(beside({}, 'SUCCEEDED', HAS_NOT), ANIMATED)!;
    expect(left).toMatchObject({ tone: 'TODO', action: { to: PLAN } });
    expect(left.note).toBe('The video there is was made from a preview storyboard: the episode does not use it.');
    for (const line of [HAS_NOT, null, undefined]) {
      expect(nextStep(beside({}, 'FAILED', line), ANIMATED)?.action.to).toBe(PLAN);
      expect(nextStep(beside({}, null, line), ANIMATED)?.action.to).toBe(PLAN);
    }
    // While the running time is still to be checked, its new storyboard waits too, whatever became of that render.
    const narrating = lineAt('NARRATING', 'VOICE_COMPLETE');
    for (const status of ['SUCCEEDED', 'FAILED', null] as const) {
      expect(nextStep(beside({}, status, narrating), ANIMATED)?.text, String(status)).toBe(RUNTIME);
    }
    // Not known: neither is guessed; the owner is sent to the episode, which says it.
    for (const line of [null, undefined]) {
      expect(nextStep(beside({}, 'SUCCEEDED', line), ANIMATED)).toEqual({
        text: 'A video of this story was made from a preview storyboard. Its episode says whether it uses that video.',
        action: { label: 'Find the episode in Making', to: '/making' },
        tone: 'TODO',
      });
    }
    const named = { ...beside({}), episode: { href: '/episodes/ep-1' } };
    expect(nextStep(named, ANIMATED)?.action).toEqual({ label: 'Open the episode', to: '/episodes/ep-1' });
  });

  it('asks its episode before a story’s narration and before its storyboard, and nowhere it does not matter', () => {
    for (const status of ['SCRIPT_APPROVED', 'VOICE_COMPLETE'] as const) {
      expect(asksEpisode(part('EPISODE_STORY', status)), status).toBe(true);
      expect(asksEpisode(part('EPISODE_FRAME', status)), status).toBe(false);
      expect(asksEpisode({ ...project(status), kind: 'FILM' }), status).toBe(false);
    }
    for (const status of ['SCRIPT_REVIEW', 'VOICE_GENERATING', 'VOICE_REVIEW', 'STORYBOARD_REVIEW'] as const) {
      expect(asksEpisode(part('EPISODE_STORY', status)), status).toBe(false);
    }
    expect(asksEpisode({ ...beside({}), status: 'STORYBOARD_APPROVED' })).toBe(false);
  });

  it('reads the story’s own line on its episode, by its project, with that page’s address', () => {
    const lanes = [
      { n: 1, projectId: 'other' },
      { n: 2, projectId: 'p2' },
      { n: 3, projectId: null },
    ];
    const episode = {
      href: '/episodes/ep-1',
      journey: { lanes },
      progress: {
        stories: [
          { n: 1, state: 'WORKING' as const, doing: 'Writing the script' },
          { n: 2, state: 'WAIT' as const, doing: 'Waits for the running order' },
          { n: 3, state: 'TODO' as const, doing: 'Not started' },
        ],
      },
    };
    const other = { href: '/episodes/ep-0', journey: { lanes: [] }, progress: { stories: [] } };
    const line = { state: 'WAIT', doing: 'Waits for the running order', href: '/episodes/ep-1' };
    expect(storyOnEpisode('p2', [other, episode])).toEqual(line);
    expect(storyOnEpisode('gone', [episode])).toBeNull();
    expect(storyOnEpisode('p2', [])).toBeNull();
  });

  it('on the page: the card waits for that answer, and then says what the episode says', () => {
    const card = (
      episodes: unknown,
      health: object = { realStages: ANIMATED, episodes: true },
      shown: ReturnType<typeof beside> = beside({}),
    ) => {
      const client = new QueryClient();
      client.setQueryData(['health'], health);
      if (episodes) client.setQueryData(['episodes', 'all', shown.status], episodes);
      client.setQueryData(['animation-estimate', shown.slug, null], { totalUsd: 21.5 });
      const story = { ...shown, id: 'p2' } as unknown as ProjectDetailView;
      const drawn = createElement(MemoryRouter, null, createElement(NextStepCard, { project: story }));
      return renderToStaticMarkup(createElement(QueryClientProvider, { client }, drawn));
    };
    const says = (state: string, doing = '') => [
      {
        href: '/episodes/ep-1',
        journey: { lanes: [{ n: 1, projectId: 'p2' }] },
        progress: { stories: [{ n: 1, state, doing }] },
      },
    ];
    expect(card(null)).toBe('');
    expect(card(says('DONE'))).toContain('data-next-step="DONE"');
    expect(card(says('YOU'))).toContain('Plan the storyboard');
    expect(card(says('YOU'))).not.toContain('data-next-step="DONE"');
    expect(card(null, { realStages: ANIMATED, episodes: false })).toContain('Find the episode in Making');
    // A story whose script is approved while the others are still written: the wait, and nothing to pay for.
    const scripted = part('EPISODE_STORY', 'SCRIPT_APPROVED', { narration: RUNS.none });
    expect(card(null, undefined, scripted)).toBe('');
    const waiting = card(says('WAIT', 'Waits for the running order'), undefined, scripted);
    expect(waiting).toContain('Waits for the running order.');
    expect(waiting).toMatch(/<a [^>]*href="\/episodes\/ep-1"/);
    expect(waiting).not.toMatch(/Record/);
    expect(card(says('YOU', 'Waits for you: have it voiced'), undefined, scripted)).toContain('Record the whole story');
    const [held] = says('YOU', EPISODE_PROGRESS_WORDS.held);
    held!.progress.stories = [{ ...held!.progress.stories[0]!, asks: 'HOLD' } as never];
    const onHold = card([held], undefined, scripted);
    expect(onHold).toContain('Open the episode');
    expect(onHold).not.toMatch(/Record/);
    // Its new storyboard approved after an older video: the step to render it, with the price read for it.
    const again = card(null, undefined, approvedAtTen([render('SUCCEEDED', 8)]) as ReturnType<typeof beside>);
    expect(again).toContain('Render the animated version (about $21.50)');
  });

  // The presenter: status, what was recorded, whether a job runs, where the button goes.
  const FRAME: [ProjectDetailView['status'], Runs[], string | null][] = [
    ['SCRIPT_DRAFT', all, null],
    ['SCRIPT_REVIEW', all, '/projects/tulip-mania/script'],
    ['SCRIPT_APPROVED', all, RECORD],
    ['VOICE_GENERATING', all, RECORD],
    ['VOICE_REVIEW', ['none', 'test', 'oldScript'], RECORD],
    ['VOICE_REVIEW', ['full'], TAKES],
    ['VOICE_REVIEW', ['fullApproved'], GATE],
    ['VOICE_COMPLETE', all, '/episodes/ep-1'],
  ];
  it.each(FRAME)('the presenter at %s with %j: the button goes to %s', (status, runs, to) => {
    for (const run of runs) {
      const over: Over = {
        narration: RUNS[run],
        storyboard: board({ status: 'APPROVED' }),
        episode: { href: '/episodes/ep-1' },
      };
      const step = nextStep(part('EPISODE_FRAME', status, over), ANIMATED);
      expect(step?.action.to ?? null, run).toBe(to);
      // No step of a film is ever named to him: he has no storyboard, no render and no audition.
      expect(JSON.stringify(step ?? ''), run).not.toMatch(/storyboard|animat|render|[Aa]udition|film/);
    }
  });

  it('the presenter’s lines whose checks failed are to be fixed, not approved (KI-974)', () => {
    const at = (qualityPassed: boolean) => {
      const script = { version: 2, status: 'IN_REVIEW', qualityPassed } as ProjectDetailView['script'];
      return nextStep(part('EPISODE_FRAME', 'SCRIPT_REVIEW', { script }), ANIMATED);
    };
    expect(at(true)?.text).toBe('Read the presenter’s lines, then approve them.');
    expect(at(false)).toEqual({
      text:
        'The checks of the presenter’s lines found something to fix. ' +
        'The script page says what, and how to have it fixed.',
      action: { label: 'See what to fix', to: '/projects/tulip-mania/script' },
      tone: 'TODO',
    });
  });

  it('the presenter’s lines approved: done, and back to the episode, or to Making where it is not named', () => {
    const done = (over: Over) => nextStep(part('EPISODE_FRAME', 'VOICE_COMPLETE', over), REAL);
    expect(done({ episode: { href: '/episodes/ep-1' } })).toEqual({
      text: 'The presenter’s lines are done: the episode goes on by itself.',
      action: { label: 'Open the episode', to: '/episodes/ep-1' },
      tone: 'DONE',
    });
    for (const over of [{}, { episode: null }]) {
      expect(done(over)).toMatchObject({
        tone: 'DONE',
        action: { label: 'Find the episode in Making', to: '/making' },
      });
    }
    // The autopilot at work on the episode does not hide it; one that waits for the owner is said first.
    const auto = (state: 'WORKING' | 'WAITING') =>
      ({
        level: 'L1',
        enabled: true,
        state,
        stage: 'the narration',
        reason: null,
        budget: { spentUsd: 1, capUsd: 15 },
      }) as ProjectDetailView['autopilot'];
    expect(done({ autopilot: auto('WORKING') })?.tone).toBe('DONE');
    expect(done({ autopilot: auto('WAITING') })?.text).toBe('Waiting for you: the narration.');
  });

  it('the presenter being recorded: wait; failed before his recording: his own pages say what to do', () => {
    expect(nextStep(part('EPISODE_FRAME', 'VOICE_REVIEW', { jobs: [job('VOICE', 'QUEUED')] }), REAL)?.tone).toBe(
      'WAIT',
    );
    expect(nextStep(part('EPISODE_FRAME', 'FAILED', { failedFromStatus: 'SCRIPT_DRAFT' }), REAL)).toBeNull();
    expect(nextStep(part('EPISODE_FRAME', 'SCRIPT_REVIEW'), ['VOICE'])).toBeNull();
  });

  it('a film named as one keeps every step it had', () => {
    const statuses = [
      'SCRIPT_REVIEW',
      'SCRIPT_APPROVED',
      'VOICE_GENERATING',
      'VOICE_REVIEW',
      'VOICE_COMPLETE',
      'VISUAL_PLANNING',
      'STORYBOARD_REVIEW',
      'STORYBOARD_APPROVED',
      'FAILED',
    ] as const;
    for (const status of statuses) {
      for (const run of all) {
        for (const storyboard of [null, board(), board({ status: 'APPROVED' })]) {
          const p = project(status, {
            narration: RUNS[run],
            storyboard,
            ...(status === 'FAILED' ? { failedFromStatus: 'VOICE_GENERATING' } : {}),
          });
          expect(nextStep({ ...p, kind: 'FILM' }, ANIMATED), `${status} ${run}`).toEqual(nextStep(p, ANIMATED));
        }
      }
    }
    expect(
      nextStep({ ...project('SCRIPT_APPROVED', { narration: RUNS.none }), kind: 'FILM' }, REAL)?.action.label,
    ).toBe('Audition voices');
  });

  it('"Storyboard this run": a story only from its approved whole recording, the presenter never', () => {
    const p = (kind: 'EPISODE_STORY' | 'EPISODE_FRAME', status: ProjectDetailView['status']) => ({
      slug: 'tulip-mania',
      status,
      kind,
    });
    const r = (kind: NarrationRunView['kind'], assembly = 'IN_REVIEW') => ({
      number: 3,
      kind,
      stale: false,
      chunkCount: 11,
      takes: { APPROVED: 11 },
      assembly: { status: assembly },
    });
    expect(storyboardRun(p('EPISODE_STORY', 'VOICE_REVIEW'), r('AUDITION'), REAL)).toEqual({
      to: null,
      reason: 'A story is storyboarded from a recording of the whole of it',
    });
    expect(storyboardRun(p('EPISODE_STORY', 'VOICE_REVIEW'), r('FULL'), REAL)?.reason).toBe(
      'Approve the narration first: the storyboard is planned on it',
    );
    expect(storyboardRun(p('EPISODE_STORY', 'VOICE_COMPLETE'), r('FULL'), REAL)?.reason).toBe(
      'The storyboard is planned on the story’s approved narration',
    );
    expect(storyboardRun(p('EPISODE_STORY', 'VOICE_COMPLETE'), r('FULL', 'APPROVED'), REAL)?.to).toBe(
      '/projects/tulip-mania/storyboard?run=3#plan',
    );
    expect(storyboardRun(p('EPISODE_FRAME', 'VOICE_COMPLETE'), r('FULL', 'APPROVED'), REAL)).toBeNull();
  });
});
