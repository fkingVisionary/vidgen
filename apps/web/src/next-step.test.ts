import { storyStepHref } from '@docengine/core';
import type { JobView, NarrationRunView, NarrationSummaryView, ProjectDetailView, ProjectStoryboardView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { ANCHORS, failedWay, nextStep, runName, stepPage, storyboardRun } from './next-step.ts';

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
  it('are this app\'s own anchors: the Retry of a failed animation or narration stands in the project\'s jobs (KI-968, KI-970)', () => {
    const part = (href: string) => href.split('#')[1];
    expect(part(storyStepHref({ kind: 'RETRY', job: 'ANIMATION_RENDER' }, 'p1'))).toBe(ANCHORS.jobs);
    expect(part(storyStepHref({ kind: 'RETRY', job: 'VOICE' }, 'p1'))).toBe(ANCHORS.jobs);
    expect(part(storyStepHref({ kind: 'START', job: 'ANIMATION_RENDER' }, 'p1'))).toBe(ANCHORS.render);
  });
});
