import { describe, expect, it } from 'vitest';
import { frameHoldHref } from './episode-hold.ts';
import {
  EPISODE_PROGRESS_WORDS as W,
  clock,
  episodeNowOf,
  frameLaneOf,
  partLabel,
  runtimeOf,
  sectionsOf,
  serviceAwayError,
  serviceAwayWords,
  startedWords,
  storiesLineOf,
  storyLaneOf,
  storyOwnerStepOf,
  storyOwnerWords,
  storyRetryOf,
  storyStepAction,
  storyStepHref,
  type NowFacts,
  type StoryFacts,
  type StoryOwnerStep,
} from './episode-progress.ts';

const story = (o: Partial<StoryFacts> = {}): StoryFacts => ({ n: 1, episodeStatus: 'COMMISSIONING', status: 'RESEARCHING', ...o });
const states = (f: StoryFacts) => storyLaneOf(f).steps.map((s) => s.state);

describe('storyLaneOf: a story through its seven steps', () => {
  it('researching with its job running: the first step is worked on, nothing done', () => {
    const lane = storyLaneOf(story({ running: ['RESEARCH'] }));
    expect(lane).toMatchObject({ at: 'RESEARCH', state: 'WORKING', doing: 'Researching', done: 0, total: 7 });
    expect(lane.steps.map((s) => s.label)).toEqual(['Research', 'Research check', 'Story', 'Script', 'Narration', 'Storyboard', 'Animation']);
  });

  it('an episode stopped by the owner (KI-367): what is left of a story stopped with it, a job still running says it, a story done stays done', () => {
    const stopped = storyLaneOf(story({ episodeStatus: 'CANCELLED', status: 'RESEARCH_REVIEW', escalation: { kind: 'job-failed' } }));
    expect(stopped).toMatchObject({ at: 'COMMISSION', state: 'TODO', doing: 'Stopped with the episode', done: 1 });
    expect(stopped.steps.map((s) => s.state)).toEqual(['DONE', 'TODO', 'TODO', 'TODO', 'TODO', 'TODO', 'TODO']);
    expect(storyLaneOf(story({ episodeStatus: 'CANCELLED', running: ['RESEARCH'] }))).toMatchObject({ state: 'WORKING', doing: 'Researching' });
    expect(storyLaneOf(story({ episodeStatus: 'CANCELLED', status: 'STORYBOARD_APPROVED', segment: { status: 'RENDERED' } }))).toMatchObject({ state: 'DONE', doing: W.done });
    expect(frameLaneOf({ episodeStatus: 'CANCELLED', status: 'IDEA', parts: [] })).toMatchObject({ state: 'TODO', doing: 'Stopped with the episode', done: 0 });
    expect(frameLaneOf({ episodeStatus: 'CANCELLED', status: 'IDEA', running: ['EPISODE_FRAME_RENDER'], parts: [] })).toMatchObject({ state: 'WORKING' });
  });

  it('researching with nothing moving waits its turn; with its job queued it waits to start', () => {
    expect(storyLaneOf(story())).toMatchObject({ state: 'WAIT', doing: W.wait.TURN });
    expect(storyLaneOf(story({ queued: ['RESEARCH'] }))).toMatchObject({ state: 'WAIT', doing: W.wait.QUEUED });
  });

  it('at its research check the Judge has it; more research sent back from it is worked on', () => {
    expect(storyLaneOf(story({ status: 'RESEARCH_REVIEW' }))).toMatchObject({ at: 'COMMISSION', state: 'JUDGE', done: 1, doing: 'The Judge is checking the research' });
    expect(storyLaneOf(story({ status: 'RESEARCH_REVIEW', running: ['RESEARCH'] }))).toMatchObject({ at: 'COMMISSION', state: 'WORKING', doing: 'Researching' });
  });

  it('the story step: mining, planning, checked, then the script waits for its job', () => {
    expect(storyLaneOf(story({ status: 'STORY_MINING', running: ['STORY_MINING'] }))).toMatchObject({ at: 'STORY', state: 'WORKING', doing: W.mining, done: 2 });
    expect(storyLaneOf(story({ status: 'STORY_ARCHITECTING', running: ['STORY_ARCHITECTURE'] }))).toMatchObject({ doing: 'Planning the story' });
    expect(storyLaneOf(story({ status: 'STORY_REVIEW' }))).toMatchObject({ state: 'JUDGE' });
    expect(storyLaneOf(story({ status: 'STORY_APPROVED', running: ['SCRIPT'] }))).toMatchObject({ at: 'SCRIPT', state: 'WORKING', doing: 'Writing the script', done: 3 });
  });

  it('scripted before the order: a planned wait for the running order on its narration', () => {
    for (const episodeStatus of ['COMMISSIONING', 'SCRIPTING', 'ORDERING'] as const) {
      expect(storyLaneOf(story({ status: 'SCRIPT_APPROVED', episodeStatus }))).toMatchObject({ at: 'NARRATION', state: 'WAIT', doing: W.wait.ORDER, done: 4 });
    }
    expect(storyLaneOf(story({ status: 'SCRIPT_APPROVED', episodeStatus: 'NARRATING' }))).toMatchObject({ at: 'NARRATION', doing: W.wait.TURN });
    expect(storyLaneOf(story({ status: 'SCRIPT_APPROVED', episodeStatus: 'NARRATING', running: ['VOICE'] }))).toMatchObject({ state: 'WORKING', doing: 'Recording the narration' });
  });

  it('voiced while the episode is narrating: a planned wait for the running time check', () => {
    expect(storyLaneOf(story({ status: 'VOICE_COMPLETE', episodeStatus: 'NARRATING' }))).toMatchObject({ at: 'STORYBOARD', state: 'WAIT', doing: W.wait.RUNTIME, done: 5 });
    expect(storyLaneOf(story({ status: 'VOICE_COMPLETE', episodeStatus: 'PRODUCING', running: ['VISUAL_PLAN'] }))).toMatchObject({ state: 'WORKING', doing: 'Drawing the storyboard' });
  });

  it('the animation: one at a time, worked on, checked by the Judge, passed, then done once its part is rendered', () => {
    const base = story({ status: 'STORYBOARD_APPROVED', episodeStatus: 'PRODUCING' });
    expect(storyLaneOf({ ...base, otherRendering: true })).toMatchObject({ at: 'RENDER', state: 'WAIT', doing: W.wait.ONE_RENDER, done: 6 });
    expect(storyLaneOf({ ...base, render: { status: 'RUNNING', passed: false } })).toMatchObject({ state: 'WORKING', doing: 'Animating' });
    expect(storyLaneOf({ ...base, render: { status: 'SUCCEEDED', passed: false } })).toMatchObject({ state: 'JUDGE', doing: 'The Judge is watching the animation' });
    expect(storyLaneOf({ ...base, render: { status: 'SUCCEEDED', passed: true } })).toMatchObject({ state: 'WAIT', doing: W.wait.PASSED });
    expect(storyLaneOf({ ...base, render: { status: 'FAILED', passed: false } })).toMatchObject({ state: 'FAILED', doing: W.failed.RENDER });
    const done = storyLaneOf({ ...base, render: { status: 'SUCCEEDED', passed: true }, segment: { status: 'RENDERED' } });
    expect(done).toMatchObject({ at: null, state: 'DONE', doing: W.done, done: 7, total: 7 });
    expect(done.steps.every((s) => s.state === 'DONE')).toBe(true);
  });

  it('a render a restart stopped: it waits to carry on, then says where it resumed (KI-23)', () => {
    const base = story({ status: 'STORYBOARD_APPROVED', episodeStatus: 'PRODUCING' });
    expect(storyLaneOf({ ...base, render: { status: 'QUEUED', passed: false, interrupted: true } })).toMatchObject({ state: 'WAIT', doing: 'Waits to carry on after a restart' });
    expect(storyLaneOf({ ...base, render: { status: 'RUNNING', passed: false, resumed: { scene: 7, scenes: 12 } } })).toMatchObject({ state: 'WORKING', doing: 'Animating: resumed at scene 7 of 12 after a restart' });
    // Without a restart, as before.
    expect(storyLaneOf({ ...base, render: { status: 'RUNNING', passed: false, resumed: null } })).toMatchObject({ doing: 'Animating' });
    expect(storyLaneOf({ ...base, render: { status: 'QUEUED', passed: false, interrupted: false } })).toMatchObject({ doing: W.wait.QUEUED });
  });

  it('the owner first: an escalation, the hold over it, names to check (unless a job runs)', () => {
    expect(storyLaneOf(story({ status: 'RESEARCH_REVIEW', escalation: { kind: 'judge-escalated' } }))).toMatchObject({ state: 'YOU', doing: 'The Judge wants you to look at it' });
    expect(storyLaneOf(story({ status: 'SCRIPT_APPROVED', held: true }))).toMatchObject({ state: 'YOU', doing: W.held });
    expect(storyLaneOf(story({ status: 'SCRIPT_APPROVED', episodeStatus: 'NARRATING', names: 2 }))).toMatchObject({ at: 'NARRATION', state: 'YOU', doing: 'Waits for you: how 2 names are said' });
    expect(storyLaneOf(story({ status: 'SCRIPT_APPROVED', episodeStatus: 'NARRATING', names: 1, running: ['VOICE'] }))).toMatchObject({ state: 'WORKING' });
  });

  it('says what the owner is asked, for a page that offers the next paid step (KI-975)', () => {
    const asks = (o: Partial<StoryFacts>) => storyLaneOf(story({ owner: true, ...o })).asks;
    for (const [episodeStatus, status] of [
      ['ORDERING', 'SCRIPT_APPROVED'],
      ['NARRATING', 'VOICE_COMPLETE'],
    ] as const) {
      const at = { episodeStatus, status };
      expect(asks({ ...at, held: true })).toBe('HOLD');
      expect(asks({ ...at, names: 2 })).toBe('NAMES');
      expect(asks({ ...at, escalation: { kind: 'budget' }, held: true })).toBe('ESCALATION');
      // A wait, names while a job runs, and their own ordinary step ask nothing of the kind.
      expect(storyLaneOf(story({ owner: true, ...at }))).not.toHaveProperty('asks');
      expect(asks({ ...at, names: 2, running: ['VOICE'] })).toBeUndefined();
    }
    expect(asks({ episodeStatus: 'NARRATING', status: 'SCRIPT_APPROVED' })).toBeUndefined();
  });

  it('a script whose checks failed waits to be fixed, not approved (KI-974)', () => {
    const lane = (o: Partial<StoryFacts>) => storyLaneOf(story({ owner: true, status: 'SCRIPT_REVIEW', ...o }));
    expect(lane({ scriptFails: true })).toMatchObject({ state: 'YOU', doing: 'Waits for you: have its script fixed' });
    expect(lane({ scriptFails: false })).toMatchObject({ state: 'YOU', doing: 'Waits for you: approve its script' });
    const step = storyOwnerStepOf('SCRIPT_REVIEW', { scriptFails: true })!;
    expect(step).toEqual({ kind: 'APPROVE', gate: 'SCRIPT', fix: true });
    expect([storyStepHref(step, 'p1'), storyStepAction(step), storyOwnerWords(step)]).toEqual([
      '/projects/p1/script',
      'Open the script',
      'have its script fixed',
    ]);
    // Only at its review: later the script is approved, whatever an old check said.
    expect(storyOwnerStepOf('SCRIPT_APPROVED', { scriptFails: true })).toEqual({ kind: 'START', job: 'VOICE' });
  });

  it('a failed story stands failed at the step it failed in, unless it is being tried again', () => {
    expect(states(story({ status: 'FAILED', failedFromStatus: 'RESEARCHING' }))).toEqual(['FAILED', 'TODO', 'TODO', 'TODO', 'TODO', 'TODO', 'TODO']);
    expect(storyLaneOf(story({ status: 'FAILED', failedFromStatus: 'RESEARCHING' })).doing).toBe(W.failed.RESEARCH);
    expect(storyLaneOf(story({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT' }))).toMatchObject({ at: 'SCRIPT', state: 'FAILED', done: 3 });
    expect(storyLaneOf(story({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', queued: ['SCRIPT'] }))).toMatchObject({ state: 'WAIT', doing: W.wait.QUEUED });
    expect(storyLaneOf(story({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', running: ['SCRIPT'] }))).toMatchObject({ state: 'WORKING', doing: W.wait.RETRY });
  });

  it('a slot no story fills yet is not started', () => {
    expect(storyLaneOf(story({ status: null, empty: true }))).toMatchObject({ state: 'TODO', doing: W.notYet, done: 0 });
  });

  it('never says a status name', () => {
    const all = ['IDEA', 'RESEARCHING', 'RESEARCH_REVIEW', 'STORY_MINING', 'SCRIPT_DRAFT', 'VOICE_GENERATING', 'VISUAL_PLANNING', 'STORYBOARD_APPROVED'] as const;
    for (const status of all) expect(storyLaneOf(story({ status })).doing).not.toMatch(/[A-Z]{2,}_?/);
  });
});

describe('storyOwnerStepOf: the step only the owner takes, read from the pipeline (KI-656)', () => {
  it('a gate is theirs to approve; a step nobody else starts is theirs to start', () => {
    expect(storyOwnerStepOf('RESEARCH_REVIEW')).toEqual({ kind: 'APPROVE', gate: 'RESEARCH' });
    expect(storyOwnerStepOf('STORY_REVIEW')).toEqual({ kind: 'APPROVE', gate: 'STORY' });
    expect(storyOwnerStepOf('SCRIPT_REVIEW')).toEqual({ kind: 'APPROVE', gate: 'SCRIPT' });
    expect(storyOwnerStepOf('VOICE_REVIEW')).toEqual({ kind: 'APPROVE', gate: 'VOICE' });
    expect(storyOwnerStepOf('STORYBOARD_REVIEW')).toEqual({ kind: 'APPROVE', gate: 'STORYBOARD' });
    // From a milestone, the next phase's job (an approval starts none by itself).
    expect(storyOwnerStepOf('RESEARCH_COMPLETE')).toEqual({ kind: 'START', job: 'STORY_MINING' });
    expect(storyOwnerStepOf('STORY_SELECTION')).toEqual({ kind: 'START', job: 'STORY_ARCHITECTURE' });
    expect(storyOwnerStepOf('STORY_APPROVED')).toEqual({ kind: 'START', job: 'SCRIPT' });
    expect(storyOwnerStepOf('SCRIPT_APPROVED')).toEqual({ kind: 'START', job: 'VOICE' });
    expect(storyOwnerStepOf('VOICE_COMPLETE')).toEqual({ kind: 'START', job: 'VISUAL_PLAN' });
    // A story's pictures are its animation render, never the film's visual generation the table starts there.
    expect(storyOwnerStepOf('STORYBOARD_APPROVED')).toEqual({ kind: 'START', job: 'ANIMATION_RENDER' });
    // Sent back by a rejection, its own job again.
    expect(storyOwnerStepOf('SCRIPT_DRAFT')).toEqual({ kind: 'START', job: 'SCRIPT' });
    expect(storyOwnerStepOf('VOICE_GENERATING')).toEqual({ kind: 'START', job: 'VOICE' });
    expect(storyOwnerStepOf('VISUAL_PLANNING')).toEqual({ kind: 'START', job: 'VISUAL_PLAN' });
  });

  it('the research is the Director’s, and nothing past the story’s steps (or failed) is the owner’s step', () => {
    for (const status of ['IDEA', 'RESEARCHING', 'FAILED', 'VISUAL_GENERATING', 'VISUAL_REVIEW', 'EDITING', 'RENDERING', 'QA', 'APPROVED', 'PUBLISHED'] as const) expect(storyOwnerStepOf(status), status).toBeNull();
  });

  it('is linked to the page and the part of it where it is done, as the presenter’s steps are (frameHoldHref)', () => {
    const at = (status: Parameters<typeof storyOwnerStepOf>[0]) => {
      const step = storyOwnerStepOf(status)!;
      return [storyStepHref(step, 'p1'), storyStepAction(step), storyOwnerWords(step)];
    };
    expect(at('RESEARCH_REVIEW')).toEqual(['/projects/p1/research', 'Open the research', 'approve its research']);
    expect(at('RESEARCH_COMPLETE')).toEqual(['/projects/p1/story', 'Open the story', 'start finding its story']);
    expect(at('STORY_SELECTION')).toEqual(['/projects/p1/story', 'Open the story', 'plan its story']);
    expect(at('STORY_REVIEW')).toEqual(['/projects/p1/story', 'Open the story', 'approve its story']);
    expect(at('STORY_APPROVED')).toEqual([frameHoldHref('SCRIPT', 'p1'), 'Open the script', 'start its script']);
    expect(at('SCRIPT_REVIEW')).toEqual(['/projects/p1/script', 'Open the script', 'approve its script']);
    expect(at('SCRIPT_APPROVED')).toEqual([frameHoldHref('VOICE', 'p1'), 'Open the narration', 'have it voiced']);
    expect(at('SCRIPT_APPROVED')[0]).toBe('/projects/p1/voice?tab=generate&scope=full');
    expect(at('VOICE_REVIEW')).toEqual([frameHoldHref('VOICE_REVIEW', 'p1'), 'Open the narration', 'approve its narration']);
    expect(at('VOICE_REVIEW')[0]).toBe('/projects/p1/voice#narration-gate');
    expect(at('VOICE_COMPLETE')).toEqual(['/projects/p1/storyboard#plan', 'Open the storyboard', 'plan its storyboard']);
    expect(at('STORYBOARD_REVIEW')).toEqual(['/projects/p1/storyboard#decision', 'Open the storyboard', 'approve its storyboard']);
    expect(at('STORYBOARD_APPROVED')).toEqual(['/projects/p1/animation#render', 'Open the animation', 'start its animation']);
  });
});

describe('storyLaneOf at L0 (KI-656): a step nobody but the owner takes says it waits for them', () => {
  const l0 = (o: Partial<StoryFacts> = {}) => story({ owner: true, ...o });

  it('at each gate: approve it, never "the Judge has it"', () => {
    expect(storyLaneOf(l0({ status: 'RESEARCH_REVIEW' }))).toMatchObject({ at: 'COMMISSION', state: 'YOU', doing: 'Waits for you: approve its research', done: 1, you: { kind: 'APPROVE', gate: 'RESEARCH' } });
    expect(storyLaneOf(l0({ status: 'STORY_REVIEW', episodeStatus: 'SCRIPTING' }))).toMatchObject({ at: 'STORY', state: 'YOU', doing: 'Waits for you: approve its story' });
    expect(storyLaneOf(l0({ status: 'SCRIPT_REVIEW', episodeStatus: 'SCRIPTING' }))).toMatchObject({ at: 'SCRIPT', state: 'YOU', doing: 'Waits for you: approve its script', done: 3 });
    expect(storyLaneOf(l0({ status: 'VOICE_REVIEW', episodeStatus: 'NARRATING' }))).toMatchObject({ at: 'NARRATION', state: 'YOU', doing: 'Waits for you: approve its narration' });
    expect(storyLaneOf(l0({ status: 'STORYBOARD_REVIEW', episodeStatus: 'PRODUCING' }))).toMatchObject({ at: 'STORYBOARD', state: 'YOU', doing: 'Waits for you: approve its storyboard' });
    const lane = storyLaneOf(l0({ status: 'SCRIPT_REVIEW', episodeStatus: 'SCRIPTING' }));
    expect(lane.steps.map((s) => s.state)).toEqual(['DONE', 'DONE', 'DONE', 'YOU', 'TODO', 'TODO', 'TODO']);
  });

  it('where only they start its next step: start it', () => {
    expect(storyLaneOf(l0({ status: 'RESEARCH_COMPLETE' }))).toMatchObject({ at: 'STORY', state: 'YOU', doing: 'Waits for you: start finding its story', you: { kind: 'START', job: 'STORY_MINING' } });
    expect(storyLaneOf(l0({ status: 'STORY_SELECTION', episodeStatus: 'SCRIPTING' }))).toMatchObject({ at: 'STORY', state: 'YOU', doing: 'Waits for you: plan its story' });
    expect(storyLaneOf(l0({ status: 'STORY_APPROVED', episodeStatus: 'SCRIPTING' }))).toMatchObject({ at: 'SCRIPT', state: 'YOU', doing: 'Waits for you: start its script' });
    expect(storyLaneOf(l0({ status: 'SCRIPT_APPROVED', episodeStatus: 'NARRATING' }))).toMatchObject({ at: 'NARRATION', state: 'YOU', doing: 'Waits for you: have it voiced' });
    expect(storyLaneOf(l0({ status: 'VOICE_COMPLETE', episodeStatus: 'PRODUCING' }))).toMatchObject({ at: 'STORYBOARD', state: 'YOU', doing: 'Waits for you: plan its storyboard' });
    expect(storyLaneOf(l0({ status: 'STORYBOARD_APPROVED', episodeStatus: 'PRODUCING' }))).toMatchObject({ at: 'RENDER', state: 'YOU', doing: 'Waits for you: start its animation', done: 6 });
    // Sent back from a gate: its own step again.
    expect(storyLaneOf(l0({ status: 'SCRIPT_DRAFT', episodeStatus: 'SCRIPTING' }))).toMatchObject({ at: 'SCRIPT', state: 'YOU', doing: 'Waits for you: start its script' });
    expect(storyLaneOf(l0({ status: 'VISUAL_PLANNING', episodeStatus: 'PRODUCING' }))).toMatchObject({ at: 'STORYBOARD', state: 'YOU', doing: 'Waits for you: plan its storyboard' });
  });

  it('a story kept from a render of a storyboard approved as a preview (still at VOICE_COMPLETE) is done: never "plan its storyboard"', () => {
    // The pilot's story 1: its storyboard approved and rendered as side jobs, so it stays at VOICE_COMPLETE.
    const kept = storyLaneOf(l0({ status: 'VOICE_COMPLETE', episodeStatus: 'PRODUCING', segment: { status: 'RENDERED' } }));
    expect(kept).toMatchObject({ at: null, state: 'DONE', doing: W.done, done: 7 });
    expect(kept.you).toBeUndefined();
    // The Autopilot's lanes read it the same way.
    expect(storyLaneOf(story({ status: 'VOICE_COMPLETE', episodeStatus: 'PRODUCING', segment: { status: 'RENDERED' } }))).toMatchObject({ at: null, state: 'DONE' });
    // Not yet kept (its segment planned): its storyboard is still the owner's to plan.
    expect(storyLaneOf(l0({ status: 'VOICE_COMPLETE', episodeStatus: 'PRODUCING', segment: { status: 'PLANNED' } }))).toMatchObject({ at: 'STORYBOARD', state: 'YOU', you: { kind: 'START', job: 'VISUAL_PLAN' } });
    // Voiced again after it was kept: that step is the owner's as before.
    expect(storyLaneOf(l0({ status: 'VOICE_REVIEW', episodeStatus: 'PRODUCING', segment: { status: 'RENDERED' } }))).toMatchObject({ at: 'NARRATION', state: 'YOU', you: { kind: 'APPROVE', gate: 'VOICE' } });
  });

  it('what is running or queued on it is said as before; at a gate a queued job waits to start, never with the Judge', () => {
    expect(storyLaneOf(l0({ status: 'STORY_APPROVED', episodeStatus: 'SCRIPTING', running: ['SCRIPT'] }))).toMatchObject({ state: 'WORKING', doing: 'Writing the script' });
    expect(storyLaneOf(l0({ status: 'SCRIPT_APPROVED', episodeStatus: 'NARRATING', queued: ['VOICE'] }))).toMatchObject({ state: 'WAIT', doing: W.wait.QUEUED });
    expect(storyLaneOf(l0({ status: 'VOICE_REVIEW', episodeStatus: 'NARRATING', queued: ['STORYBOARD_PREVIEW'] }))).toMatchObject({ state: 'WAIT', doing: W.wait.QUEUED });
    expect(storyLaneOf(l0({ status: 'RESEARCH_REVIEW', running: ['RESEARCH'] }))).toMatchObject({ state: 'WORKING', doing: 'Researching' });
    for (const f of [l0({ status: 'SCRIPT_REVIEW', queued: ['SCRIPT'] }), l0({ status: 'SCRIPT_APPROVED', episodeStatus: 'NARRATING', running: ['VOICE'] })]) expect(storyLaneOf(f).you).toBeUndefined();
  });

  it('the episode’s planned waits and the Director’s own steps stay as they are', () => {
    expect(storyLaneOf(l0({ status: 'IDEA' }))).toMatchObject({ state: 'WAIT', doing: W.wait.TURN });
    expect(storyLaneOf(l0({ status: 'RESEARCHING' }))).toMatchObject({ state: 'WAIT', doing: W.wait.TURN });
    expect(storyLaneOf(l0({ status: 'SCRIPT_APPROVED', episodeStatus: 'SCRIPTING' }))).toMatchObject({ state: 'WAIT', doing: W.wait.ORDER });
    expect(storyLaneOf(l0({ status: 'VOICE_COMPLETE', episodeStatus: 'NARRATING' }))).toMatchObject({ state: 'WAIT', doing: W.wait.RUNTIME });
    const base = l0({ status: 'STORYBOARD_APPROVED', episodeStatus: 'PRODUCING' });
    // KI-937: another story's render does not hide the owner's step (nothing refuses theirs); once they started it, it
    // waits in the queue, and says so.
    expect(storyLaneOf({ ...base, otherRendering: true })).toMatchObject({ state: 'YOU', doing: 'Waits for you: start its animation', you: { kind: 'START', job: 'ANIMATION_RENDER' } });
    expect(storyLaneOf({ ...base, otherRendering: true, render: { status: 'QUEUED', passed: false } })).toMatchObject({ state: 'WAIT', doing: 'Waiting its turn: another story is being animated now' });
    expect(storyLaneOf({ ...base, otherRendering: true, queued: ['ANIMATION_RENDER'] }).you).toBeUndefined();
    expect(storyLaneOf({ ...base, render: { status: 'QUEUED', passed: false } })).toMatchObject({ state: 'WAIT', doing: W.wait.QUEUED });
    expect(storyLaneOf({ ...base, render: { status: 'RUNNING', passed: false } })).toMatchObject({ state: 'WORKING', doing: 'Animating' });
    // A finished render: the Judge advises on it, then the episode's hold asks the owner to keep it.
    expect(storyLaneOf({ ...base, render: { status: 'SUCCEEDED', passed: false } })).toMatchObject({ state: 'JUDGE', doing: 'The Judge is watching the animation' });
    // KI-968: once they said they would re-plan it, the Judge has nothing more to watch: it is theirs, unless something runs.
    const replan = { ...base, render: { status: 'SUCCEEDED' as const, passed: false, replan: true } };
    const decide = { kind: 'DECIDE' as const, job: 'ANIMATION_RENDER' as const };
    expect(storyLaneOf(replan)).toMatchObject({ at: 'RENDER', state: 'YOU', doing: 'Waits for you: animate it again', you: decide });
    expect([storyStepHref(decide, 'p1'), storyStepAction(decide), storyOwnerWords(decide)]).toEqual(['/projects/p1/animation#render', 'Open the animation', 'animate it again']);
    expect(storyLaneOf({ ...replan, queued: ['ANIMATION_RENDER'] }).you).toBeUndefined();
    expect(storyLaneOf({ ...replan, running: ['ANIMATION_RENDER'] })).toMatchObject({ state: 'WORKING' });
    expect(storyLaneOf({ ...replan, held: true })).toMatchObject({ state: 'YOU', doing: W.held });
    expect(storyLaneOf({ ...replan, owner: false })).toMatchObject({ state: 'JUDGE' });
    expect(storyLaneOf({ ...base, render: { ...replan.render, passed: true } })).toMatchObject({ state: 'WAIT', doing: W.wait.PASSED });
    // KI-984: sent back with their words, it waits for its new render, whoever moves the stories on: the Judge is not
    // watching it, and nothing is theirs to do. An earlier fix that failed is not theirs to try again beside it.
    const again = { ...base, render: { status: 'SUCCEEDED' as const, passed: false, again: true } };
    const waits = { at: 'RENDER', state: 'WAIT', doing: 'Waits its turn to be animated again with your change' };
    for (const f of [again, { ...again, owner: false }, { ...again, otherRendering: true }, { ...again, render: { ...again.render, status: 'FAILED' as const } }]) {
      expect(storyLaneOf(f)).toMatchObject(waits);
      expect(storyLaneOf(f).you).toBeUndefined();
    }
    expect(storyLaneOf({ ...again, held: true })).toMatchObject({ state: 'YOU', doing: W.held });
    expect(storyLaneOf({ ...again, running: ['ANIMATION_RENDER'] })).toMatchObject({ state: 'WORKING' });
    expect(storyLaneOf({ ...again, segment: { status: 'RENDERED' } })).toMatchObject({ state: 'DONE' });
    // KI-658: a failed render is theirs to start again.
    expect(storyLaneOf({ ...base, render: { status: 'FAILED', passed: false } })).toMatchObject({ state: 'FAILED', doing: 'Failed: try its animation again', you: { kind: 'RETRY', job: 'ANIMATION_RENDER' } });
    expect(storyLaneOf({ ...base, segment: { status: 'RENDERED' } })).toMatchObject({ at: null, state: 'DONE' });
  });

  it('the story made one story first goes ahead of the episode’s waits once its script is passed', () => {
    expect(storyLaneOf(l0({ status: 'SCRIPT_APPROVED', episodeStatus: 'SCRIPTING', ahead: true }))).toMatchObject({ state: 'YOU', doing: 'Waits for you: have it voiced' });
    expect(storyLaneOf(l0({ status: 'VOICE_COMPLETE', episodeStatus: 'SCRIPTING', ahead: true }))).toMatchObject({ state: 'YOU', doing: 'Waits for you: plan its storyboard' });
    expect(storyLaneOf(l0({ status: 'SCRIPT_APPROVED', episodeStatus: 'SCRIPTING', ahead: true, queued: ['VOICE'] }))).toMatchObject({ state: 'WAIT', doing: W.wait.QUEUED });
  });

  it('its escalation, the hold over it and its names come first', () => {
    expect(storyLaneOf(l0({ status: 'RESEARCH_REVIEW', escalation: { kind: 'judge-escalated' } }))).toMatchObject({ state: 'YOU', doing: 'The Judge wants you to look at it' });
    const held = storyLaneOf(l0({ status: 'SCRIPT_REVIEW', episodeStatus: 'SCRIPTING', held: true }));
    expect(held).toMatchObject({ state: 'YOU', doing: W.held });
    expect(held.you).toBeUndefined();
    expect(storyLaneOf(l0({ status: 'SCRIPT_APPROVED', episodeStatus: 'NARRATING', names: 2 }))).toMatchObject({ state: 'YOU', doing: 'Waits for you: how 2 names are said' });
    expect(storyLaneOf(l0({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', episodeStatus: 'SCRIPTING' }))).toMatchObject({ state: 'FAILED', you: { kind: 'RETRY', job: 'SCRIPT' } });
    expect(storyLaneOf(l0({ status: 'SCRIPT_REVIEW', episodeStatus: 'CANCELLED' }))).toMatchObject({ state: 'TODO', doing: W.stoppedWith });
  });

  it('at L1 nothing changes: the same lane with or without the owner’s facts off, the Judge at its gates, its turn at a start', () => {
    const statuses = ['IDEA', 'RESEARCHING', 'RESEARCH_REVIEW', 'RESEARCH_COMPLETE', 'STORY_MINING', 'STORY_SELECTION', 'STORY_ARCHITECTING', 'STORY_REVIEW', 'STORY_APPROVED', 'SCRIPT_DRAFT', 'SCRIPT_REVIEW', 'SCRIPT_APPROVED', 'VOICE_GENERATING', 'VOICE_REVIEW', 'VOICE_COMPLETE', 'VISUAL_PLANNING', 'STORYBOARD_REVIEW', 'STORYBOARD_APPROVED'] as const;
    for (const episodeStatus of ['COMMISSIONING', 'SCRIPTING', 'NARRATING', 'PRODUCING'] as const) {
      for (const status of statuses) {
        const l1 = storyLaneOf(story({ status, episodeStatus }));
        expect(storyLaneOf(story({ status, episodeStatus, owner: false, ahead: true })), `${episodeStatus} ${status}`).toEqual(l1);
        expect(l1.state, `${episodeStatus} ${status}`).not.toBe('YOU');
        expect(l1).not.toHaveProperty('you');
      }
    }
    expect(storyLaneOf(story({ status: 'SCRIPT_REVIEW', episodeStatus: 'SCRIPTING' }))).toMatchObject({ state: 'JUDGE', doing: 'The Judge is reading the script' });
    expect(storyLaneOf(story({ status: 'STORY_APPROVED', episodeStatus: 'SCRIPTING' }))).toMatchObject({ state: 'WAIT', doing: W.wait.TURN });
    expect(storyLaneOf(story({ status: 'STORYBOARD_APPROVED', episodeStatus: 'PRODUCING' }))).toMatchObject({ state: 'WAIT', doing: W.wait.TURN });
    expect(storyLaneOf(story({ status: 'SCRIPT_APPROVED', episodeStatus: 'SCRIPTING', ahead: true }))).toMatchObject({ state: 'WAIT', doing: W.wait.ORDER });
  });

  it('KI-658: a step of theirs that failed is theirs to try again, where it was started; the research stays the Director’s', () => {
    const failed = (failedFromStatus: StoryFacts['failedFromStatus'], o: Partial<StoryFacts> = {}) => storyLaneOf(l0({ status: 'FAILED', failedFromStatus, episodeStatus: 'NARRATING', ...o }));
    expect(failed('VOICE_GENERATING')).toMatchObject({ at: 'NARRATION', state: 'FAILED', doing: 'Failed: try its narration again', you: { kind: 'RETRY', job: 'VOICE' } });
    expect(failed('STORY_MINING')).toMatchObject({ at: 'STORY', state: 'FAILED', doing: 'Failed: try finding its story again', you: { kind: 'RETRY', job: 'STORY_MINING' } });
    expect(failed('STORY_ARCHITECTING')).toMatchObject({ at: 'STORY', state: 'FAILED', you: { kind: 'RETRY', job: 'STORY_ARCHITECTURE' } });
    expect(failed('SCRIPT_DRAFT')).toMatchObject({ at: 'SCRIPT', state: 'FAILED', doing: 'Failed: try writing its script again', you: { kind: 'RETRY', job: 'SCRIPT' } });
    expect(failed('VISUAL_PLANNING', { episodeStatus: 'PRODUCING' })).toMatchObject({ at: 'STORYBOARD', state: 'FAILED', doing: 'Failed: try planning its storyboard again', you: { kind: 'RETRY', job: 'VISUAL_PLAN' } });
    // The research is the episode's: its Director replaces the story.
    const research = failed('RESEARCHING', { episodeStatus: 'COMMISSIONING' });
    expect(research).toMatchObject({ at: 'RESEARCH', state: 'FAILED', doing: W.failed.RESEARCH });
    expect(research.you).toBeUndefined();
    // Tried again (queued or running): nothing waits for them.
    expect(failed('VOICE_GENERATING', { queued: ['VOICE'] })).toMatchObject({ state: 'WAIT', doing: W.wait.QUEUED });
    expect(failed('VOICE_GENERATING', { running: ['VOICE'] })).toMatchObject({ state: 'WORKING', doing: W.wait.RETRY });
    for (const o of [{ queued: ['VOICE'] }, { running: ['VOICE'] }] as const) expect(failed('VOICE_GENERATING', o).you).toBeUndefined();
    // Its escalation and the hold over it come first, as for every step of theirs.
    expect(failed('VOICE_GENERATING', { escalation: { kind: 'job-failed' } }).you).toBeUndefined();
    expect(failed('VOICE_GENERATING', { held: true }).you).toBeUndefined();
    // Above L0 nothing changes: its Autopilot escalates it.
    const l1 = storyLaneOf(story({ status: 'FAILED', failedFromStatus: 'VOICE_GENERATING', episodeStatus: 'NARRATING' }));
    expect(l1).toMatchObject({ state: 'FAILED', doing: W.failed.other });
    expect(l1.you).toBeUndefined();
    // A failed animation: started again on the Animation page, once nothing of its own runs or is queued.
    const render = l0({ status: 'STORYBOARD_APPROVED', episodeStatus: 'PRODUCING', render: { status: 'FAILED', passed: false } });
    expect(storyLaneOf(render)).toMatchObject({ at: 'RENDER', state: 'FAILED', doing: 'Failed: try its animation again', you: { kind: 'RETRY', job: 'ANIMATION_RENDER' } });
    expect(storyLaneOf({ ...render, queued: ['ANIMATION_RENDER'] }).you).toBeUndefined();
    expect(storyLaneOf({ ...render, running: ['ANIMATION_RENDER'] }).you).toBeUndefined();
    expect(storyLaneOf({ ...render, owner: false })).toMatchObject({ state: 'FAILED', doing: W.failed.RENDER });
    expect(storyLaneOf({ ...render, owner: false }).you).toBeUndefined();
    // Linked to where it is tried again, said in their words.
    const said = (step: StoryOwnerStep) => [storyStepHref(step, 'p1'), storyStepAction(step), storyOwnerWords(step)];
    // KI-970: a failed narration from the story's jobs: the Voice page has no Retry, and its button buys every part again.
    expect(said(storyRetryOf('VOICE_GENERATING')!)).toEqual(['/projects/p1#jobs', 'Open its jobs', 'try its narration again']);
    expect(said(storyRetryOf('SCRIPT_DRAFT')!)).toEqual([frameHoldHref('SCRIPT', 'p1'), 'Open the script', 'try writing its script again']);
    expect(said(storyRetryOf('VISUAL_PLANNING')!)).toEqual(['/projects/p1/storyboard#plan', 'Open the storyboard', 'try planning its storyboard again']);
    expect(said(storyRetryOf('STORY_MINING')!)).toEqual(['/projects/p1/story', 'Open the story', 'try finding its story again']);
    expect(said(storyRetryOf('STORY_ARCHITECTING')!)).toEqual(['/projects/p1/story', 'Open the story', 'try shaping its story again']);
    // KI-984: a failed animation at the failed render, whose Retry keeps what is paid; the render form starts over.
    expect(said({ kind: 'RETRY', job: 'ANIMATION_RENDER' })).toEqual(['/projects/p1/animation#open-render', 'Open the animation', 'try its animation again']);
    for (const s of [null, 'FAILED', 'RESEARCHING', 'SCRIPT_REVIEW', 'VOICE_COMPLETE', 'STORYBOARD_APPROVED'] as const) expect(storyRetryOf(s), String(s)).toBeNull();
    // Said plainly: no status name, code or key.
    for (const from of ['STORY_MINING', 'STORY_ARCHITECTING', 'SCRIPT_DRAFT', 'VOICE_GENERATING', 'VISUAL_PLANNING'] as const) expect(failed(from).doing, from).toMatch(/^Failed: try [a-z][a-z ]+ again$/);
  });

  it('KI-968: a render that failed stays its owner\'s to try again while the episode holds over the story\'s finished one', () => {
    const again = l0({ status: 'STORYBOARD_APPROVED', episodeStatus: 'SCRIPTING', held: true, render: { status: 'FAILED', passed: false } });
    expect(storyLaneOf(again)).toMatchObject({ at: 'RENDER', state: 'YOU', doing: W.held, you: { kind: 'RETRY', job: 'ANIMATION_RENDER' } });
    // Not while one runs or waits, nor of a finished one, nor where its Autopilot has it, nor once it is planned again.
    const none: Partial<StoryFacts>[] = [
      { running: ['ANIMATION_RENDER'] },
      { queued: ['ANIMATION_RENDER'] },
      { render: { status: 'SUCCEEDED', passed: false } },
      { render: null },
      { owner: false },
      { status: 'STORYBOARD_REVIEW' },
    ];
    for (const f of none) expect(storyLaneOf({ ...again, ...f }).you, JSON.stringify(f)).toBeUndefined();
  });

  it('KI-968: the story made first is finished once its owner kept it: the Judge no longer works on it', () => {
    const render = { status: 'SUCCEEDED' as const, passed: false, kept: true };
    // At its approved storyboard, or at VOICE_COMPLETE where that was approved as a preview; every step of the way.
    for (const status of ['STORYBOARD_APPROVED', 'VOICE_COMPLETE'] as const) {
      for (const episodeStatus of ['COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING', 'PRODUCING'] as const) {
        const lane = storyLaneOf(l0({ status, episodeStatus, render }));
        expect(lane, `${status} ${episodeStatus}`).toMatchObject({ at: null, state: 'DONE', doing: 'Finished. You kept it.', done: 7 });
        expect(lane.you).toBeUndefined();
      }
    }
    const first = l0({ status: 'STORYBOARD_APPROVED', episodeStatus: 'NARRATING', render });
    expect(storyLaneOf({ ...first, render: { ...render, replan: true } })).toMatchObject({ state: 'DONE' });
    expect(storyLaneOf({ ...first, segment: { status: 'RENDERED' } })).toMatchObject({ state: 'DONE', doing: W.done });
    // Asked about after all, made again, or not kept: as before.
    expect(storyLaneOf({ ...first, held: true })).toMatchObject({ state: 'YOU', doing: W.held });
    expect(storyLaneOf({ ...first, escalation: { kind: 'judge-escalated' } })).toMatchObject({ state: 'YOU' });
    expect(storyLaneOf({ ...first, running: ['ANIMATION_RENDER'] })).toMatchObject({ state: 'WORKING' });
    expect(storyLaneOf({ ...first, render: { ...render, status: 'FAILED' } })).toMatchObject({ state: 'FAILED' });
    expect(storyLaneOf({ ...first, status: 'SCRIPT_REVIEW' })).toMatchObject({ state: 'YOU', doing: 'Waits for you: approve its script' });
    expect(storyLaneOf({ ...first, render: { ...render, kept: false } })).toMatchObject({ state: 'JUDGE' });
  });

  it('KI-972: a script that was turned down is to be revised, not started', () => {
    const sent = l0({ status: 'SCRIPT_DRAFT', episodeStatus: 'SCRIPTING', scriptTurnedDown: true });
    const step = { kind: 'START' as const, job: 'SCRIPT' as const, revise: true as const };
    expect(storyLaneOf(sent)).toMatchObject({ at: 'SCRIPT', state: 'YOU', doing: 'Waits for you: have its script revised', you: step });
    expect([storyStepHref(step, 'p1'), storyStepAction(step)]).toEqual([frameHoldHref('SCRIPT', 'p1'), 'Open the script']);
    expect(storyLaneOf({ ...sent, running: ['SCRIPT'] })).toMatchObject({ state: 'WORKING', doing: 'Writing the script' });
    // A new structure since: its script is a first one again. Above L0 the Autopilot writes it.
    expect(storyLaneOf({ ...sent, status: 'STORY_APPROVED' })).toMatchObject({ doing: 'Waits for you: start its script' });
    expect(storyLaneOf({ ...sent, owner: false }).you).toBeUndefined();
  });

  it('KI-970: a step that waits for a service that is down says so, and when it is tried again', () => {
    const error = serviceAwayError('The AI service is having trouble (HTTP 503)', 'ProviderError: [llm] HTTP 503');
    const away = serviceAwayWords(error, 5 * 60_000);
    expect(away).toBe('The AI service is having trouble. It is tried again by itself in about 5 minutes: nothing for you to do.');
    expect(serviceAwayWords(error, 20_000)).toContain('in a moment');
    expect(serviceAwayWords(error, 61_000)).toContain('in about a minute:');
    expect(serviceAwayWords(serviceAwayError('The database did not answer', 'x'), 60_000)).toMatch(/^The database did not answer\. It is tried again/);
    // Due already, another error, or none.
    for (const none of [serviceAwayWords(error, 0), serviceAwayWords('Error: boom', 60_000), serviceAwayWords(null, 60_000)]) expect(none).toBeNull();

    expect(storyLaneOf(l0({ status: 'RESEARCHING', queued: ['RESEARCH'], away }))).toMatchObject({ state: 'WAIT', doing: away });
    expect(storyLaneOf(l0({ status: 'VOICE_REVIEW', queued: ['STORYBOARD_PREVIEW'], away }))).toMatchObject({ doing: away });
    expect(storyLaneOf(l0({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', queued: ['SCRIPT'], away }))).toMatchObject({ doing: away });
    const board = { status: 'STORYBOARD_APPROVED' as const, episodeStatus: 'PRODUCING' as const, queued: ['ANIMATION_RENDER' as const] };
    expect(storyLaneOf(l0({ ...board, render: { status: 'QUEUED', passed: false }, otherRendering: true, away }))).toMatchObject({ doing: away });
    const frame = { episodeStatus: 'PRODUCING' as const, status: 'SCRIPT_APPROVED' as const, parts: [], queued: ['VOICE' as const] };
    expect(frameLaneOf({ ...frame, away })).toMatchObject({ state: 'WAIT', doing: away });
    expect(frameLaneOf(frame)).toMatchObject({ state: 'WAIT', doing: W.wait.QUEUED });
    expect(storyLaneOf(l0({ status: 'RESEARCHING', queued: ['RESEARCH'], away: null }))).toMatchObject({ doing: W.wait.QUEUED });
  });

  it('says it plainly: no status name, code or key', () => {
    const statuses = ['RESEARCH_REVIEW', 'RESEARCH_COMPLETE', 'STORY_SELECTION', 'STORY_REVIEW', 'STORY_APPROVED', 'SCRIPT_DRAFT', 'SCRIPT_REVIEW', 'SCRIPT_APPROVED', 'VOICE_GENERATING', 'VOICE_REVIEW', 'VOICE_COMPLETE', 'VISUAL_PLANNING', 'STORYBOARD_REVIEW', 'STORYBOARD_APPROVED'] as const;
    for (const status of statuses) {
      const lane = storyLaneOf(l0({ status, episodeStatus: 'PRODUCING' }));
      expect(lane.state, status).toBe('YOU');
      expect(lane.doing, status).toMatch(/^Waits for you: [a-z][a-z ]+$/);
      expect(storyStepAction(lane.you!)).toMatch(/^Open the [a-z]+$/);
    }
  });
});

describe('storiesLineOf: the card line', () => {
  const lane = (f: Partial<StoryFacts>) => storyLaneOf(story(f));
  it('counts the stories through the first step not all of them are through', () => {
    expect(storiesLineOf([lane({ status: 'SCRIPT_APPROVED' }), lane({ status: 'RESEARCH_REVIEW' }), lane({ status: 'RESEARCHING' })])).toBe('2 of 3 stories researched');
    const base = { status: 'STORYBOARD_APPROVED', episodeStatus: 'PRODUCING' } as const;
    expect(storiesLineOf([lane(base), lane(base), lane({ status: 'VISUAL_PLANNING', episodeStatus: 'PRODUCING' })])).toBe('2 of 3 stories drawn');
    const done = lane({ ...base, segment: { status: 'RENDERED' } });
    expect(storiesLineOf([done, done, done])).toBe('All 3 stories animated');
    expect(storiesLineOf([])).toBeNull();
  });
});

describe('frameLaneOf: the presenter’s parts', () => {
  const parts = [{ role: 'COLD_OPEN', status: 'PLANNED' }, { role: 'INTRO', status: 'PLANNED' }, { role: 'TRANSITION', status: 'PLANNED' }, { role: 'CONCLUSION', status: 'PLANNED' }] as const;
  it('before the stories are voiced and checked it says when it starts', () => {
    for (const episodeStatus of ['COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING'] as const) {
      expect(frameLaneOf({ episodeStatus, status: 'SCRIPT_DRAFT', parts: [] })).toMatchObject({ state: 'TODO', doing: W.frame.notYet, done: 0, total: 4 });
    }
  });

  it('in production: written, checked, recorded, then its parts made', () => {
    const f = { episodeStatus: 'PRODUCING' as const, parts };
    expect(frameLaneOf({ ...f, status: 'SCRIPT_DRAFT', running: ['SCRIPT'] })).toMatchObject({ state: 'WORKING', doing: W.frame.writing, done: 0 });
    expect(frameLaneOf({ ...f, status: 'SCRIPT_REVIEW' })).toMatchObject({ state: 'JUDGE', done: 1 });
    expect(frameLaneOf({ ...f, status: 'VOICE_GENERATING', running: ['VOICE'] })).toMatchObject({ state: 'WORKING', doing: W.frame.recording, done: 2 });
    expect(frameLaneOf({ ...f, status: 'VOICE_COMPLETE' })).toMatchObject({ state: 'WAIT', doing: W.frame.partsWait, done: 3 });
    const making = frameLaneOf({ ...f, status: 'VOICE_COMPLETE', running: ['EPISODE_FRAME_RENDER'], parts: [{ role: 'COLD_OPEN', status: 'RENDERED' }, ...parts.slice(1)] });
    expect(making).toMatchObject({ state: 'WORKING', doing: "Making the presenter's parts (1 of 4 done)" });
    expect(making.parts).toEqual(['DONE', 'WORKING', 'WORKING', 'WORKING']);
    // The frame project's own status stays IDEA from the pitch: a frame job running still says what is being done.
    expect(frameLaneOf({ ...f, status: 'IDEA', running: ['EPISODE_FRAME_RENDER'] })).toMatchObject({ state: 'WORKING', doing: "Making the presenter's parts (0 of 4 done)", done: 3 });
    expect(frameLaneOf({ ...f, status: 'IDEA', running: ['VOICE'] })).toMatchObject({ state: 'WORKING', doing: W.frame.recording, done: 2 });
    const rendering = frameLaneOf({ ...f, status: 'IDEA', running: ['EPISODE_FRAME_RENDER'] });
    expect(episodeNowOf({ status: 'PRODUCING', storiesTarget: 3, held: false, journey: { tone: 'NOW', text: 'Getting the next step ready', more: null }, ownRunning: false, lanes: [], frame: rendering, needs: [], waiting: null }).sentence).toBe("Working: making the presenter's parts (0 of 4 done)");
    const made = frameLaneOf({ ...f, episodeStatus: 'ASSEMBLING', status: 'VOICE_COMPLETE', parts: parts.map((p) => ({ ...p, status: 'RENDERED' as const })) });
    expect(made).toMatchObject({ state: 'DONE', done: 4, doing: W.frame.madeAll });
  });

  it('a frame render a restart stopped: it waits to carry on, then says the part it resumed at (KI-23)', () => {
    const f = { episodeStatus: 'PRODUCING' as const, status: 'VOICE_COMPLETE' as const, parts: [{ role: 'COLD_OPEN', status: 'RENDERED' } as const, { role: 'INTRO', status: 'RENDERED' } as const, ...parts.slice(2)] };
    expect(frameLaneOf({ ...f, queued: ['EPISODE_FRAME_RENDER'], interrupted: true })).toMatchObject({ state: 'WAIT', doing: 'Waits to carry on after a restart' });
    expect(frameLaneOf({ ...f, running: ['EPISODE_FRAME_RENDER'], resumed: { part: 3, parts: 4 } })).toMatchObject({ state: 'WORKING', doing: "Making the presenter's parts: resumed at part 3 of 4 after a restart" });
    // Without a restart, as before.
    expect(frameLaneOf({ ...f, queued: ['EPISODE_FRAME_RENDER'], interrupted: false })).toMatchObject({ doing: W.wait.QUEUED });
    expect(frameLaneOf({ ...f, running: ['EPISODE_FRAME_RENDER'], resumed: null })).toMatchObject({ doing: "Making the presenter's parts (2 of 4 done)" });
  });

  it('a failed part, an escalation and names wait for the owner or say it failed', () => {
    const f = { episodeStatus: 'PRODUCING' as const, status: 'VOICE_COMPLETE' as const };
    expect(frameLaneOf({ ...f, parts: [{ role: 'INTRO', status: 'FAILED' }] })).toMatchObject({ state: 'FAILED' });
    expect(frameLaneOf({ ...f, parts, escalation: { kind: 'job-failed' } })).toMatchObject({ state: 'YOU', doing: 'A step of it failed' });
    expect(frameLaneOf({ ...f, status: 'SCRIPT_APPROVED', parts, names: 3 })).toMatchObject({ state: 'YOU', doing: 'Waits for you: how 3 names are said' });
  });

  it('at L0 its step held for the owner says the step is theirs, never the Judge’s, unless a step of it runs (L0-FRAME, KI-640)', () => {
    const f = { episodeStatus: 'PRODUCING' as const, parts };
    expect(frameLaneOf({ ...f, status: 'SCRIPT_REVIEW', held: 'SCRIPT' })).toMatchObject({ state: 'YOU', doing: 'Waits for you: read and approve the script', done: 1 });
    expect(frameLaneOf({ ...f, status: 'SCRIPT_APPROVED', held: 'VOICE' })).toMatchObject({ state: 'YOU', doing: 'Waits for you: have the lines voiced', done: 2 });
    expect(frameLaneOf({ ...f, status: 'VOICE_REVIEW', held: 'VOICE_REVIEW' })).toMatchObject({ state: 'YOU', doing: 'Waits for you: approve the narration', done: 2 });
    // Its lines being voiced (the hold clears at the Director's next look): what runs.
    expect(frameLaneOf({ ...f, status: 'VOICE_GENERATING', running: ['VOICE'], held: 'VOICE' })).toMatchObject({ state: 'WORKING', doing: W.frame.recording });
    // No such hold (above L0): as before.
    expect(frameLaneOf({ ...f, status: 'SCRIPT_REVIEW', held: null })).toMatchObject({ state: 'JUDGE', doing: W.frame.checking });
    expect(frameLaneOf({ ...f, status: 'VOICE_REVIEW' })).toMatchObject({ state: 'JUDGE', doing: W.frame.recordingCheck });
  });

  it('names its parts plainly', () => {
    expect(partLabel('COLD_OPEN', 0)).toBe('Cold open');
    expect(partLabel('INTRO', 0)).toBe('Introduction');
    expect(partLabel('TRANSITION', 2)).toBe('Link: story 2 to 3');
    expect(partLabel('CONCLUSION', 3)).toBe('Ending');
  });
});

describe('episodeNowOf: the now line', () => {
  const now = (o: Partial<NowFacts> = {}): NowFacts => ({
    status: 'PRODUCING',
    storiesTarget: 3,
    held: false,
    journey: { tone: 'WAITING', text: 'Waiting: the next step is not running yet', more: null },
    ownRunning: false,
    lanes: [],
    frame: null,
    needs: [],
    waiting: null,
    ...o,
  });

  it('says what runs, story by story, and the presenter, with what needs the owner under it', () => {
    const lanes = [
      { n: 1, title: 'The Cobra Effect', at: null, state: 'DONE' as const },
      { n: 2, title: 'The Emu War', at: 'RENDER' as const, state: 'WORKING' as const },
      { n: 3, title: 'Sparrows', at: 'STORYBOARD' as const, state: 'WORKING' as const },
    ];
    // KI-993: one story by its title, more than one as a count.
    expect(episodeNowOf(now({ lanes }))).toEqual({ tone: 'NOW', sentence: 'Working: animating “The Emu War” and storyboarding “Sparrows”', more: W.now.nothingYou });
    expect(episodeNowOf(now({ lanes: lanes.map((l) => (l.n === 3 ? { ...l, at: 'RENDER' as const } : l)) })).sentence).toBe('Working: animating 2 of 3 stories');
    expect(episodeNowOf(now({ lanes: lanes.slice(0, 2), frame: { state: 'WORKING', doing: W.frame.recording }, needs: [{ title: 'Check how 2 names are said in “X”' }] }))).toEqual({
      tone: 'NOW',
      sentence: "Working: animating “The Emu War” and recording the presenter's lines",
      more: '1 thing below needs you.',
    });
    expect(episodeNowOf(now({ lanes: [{ n: 2, at: 'COMMISSION', state: 'JUDGE' }], status: 'COMMISSIONING' })).sentence).toBe('Working: the Judge is checking story 2');
  });

  it('the episode’s own step runs: the pitch, the assembly, the final check', () => {
    expect(episodeNowOf(now({ status: 'ASSEMBLING', ownRunning: true })).sentence).toBe('Working: putting the video together');
    expect(episodeNowOf(now({ status: 'QA', ownRunning: true })).sentence).toBe('Working: the final check is watching the video');
  });

  it('nothing runs and something needs the owner: needs you', () => {
    expect(episodeNowOf(now({ needs: [{ title: 'Check how 2 names are said in “X”' }, { title: 'Other' }] }))).toEqual({ tone: 'YOU', sentence: 'Needs you: check how 2 names are said in “X”', more: '1 more thing below needs you.' });
    // KI-976: the sentence names the first, so what is left is more than it; alone, there is nothing more.
    const [a, b, c] = [{ title: 'Check a' }, { title: 'Check b' }, { title: 'Check c' }];
    expect(episodeNowOf(now({ needs: [a, b, c] })).more).toBe('2 more things below need you.');
    expect(episodeNowOf(now({ needs: [a] })).more).toBeNull();
  });

  it('a hold, Gate 1 and Gate 2 need the owner; an ended episode is stopped', () => {
    expect(episodeNowOf(now({ held: true })).sentence).toBe(W.now.held);
    // "Make one story first" (PILOT-SAFE-1): its stops say which, and that nothing else is spent meanwhile.
    const read = 'Waiting for you: read the script of “The Cobra Effect”';
    expect(episodeNowOf(now({ held: true, stop: 'READ', journey: { tone: 'YOU', text: read, more: 'Nothing moves until you answer.' } }))).toEqual({ tone: 'YOU', sentence: read, more: W.now.heldStopMore });
    // L0-FRAME (KI-640): the presenter's step, done on the presenter's page (nothing to answer here).
    expect(episodeNowOf(now({ held: true, frameHold: 'SCRIPT' }))).toEqual({ tone: 'YOU', sentence: 'Waiting for you: approve the presenter’s lines', more: W.now.heldFrameMore });
    expect(episodeNowOf(now({ held: true, frameHold: 'VOICE' })).sentence).toBe('Waiting for you: have the presenter’s lines voiced');
    expect(episodeNowOf(now({ held: true, frameHold: 'VOICE_REVIEW' })).sentence).toBe('Waiting for you: approve the presenter’s narration');
    expect(episodeNowOf(now({ held: false, frameHold: 'SCRIPT' })).sentence).not.toBe(W.now.heldFrame.SCRIPT);
    expect(episodeNowOf(now({ status: 'PITCHED' })).sentence).toBe(W.now.pick);
    expect(episodeNowOf(now({ status: 'AWAITING_APPROVAL' })).sentence).toBe(W.now.approve);
    expect(episodeNowOf(now({ status: 'CANCELLED', held: true }))).toMatchObject({ tone: 'ENDED', sentence: 'Stopped: the episode was cancelled' });
    expect(episodeNowOf(now({ status: 'PUBLISHED' }))).toMatchObject({ tone: 'DONE', sentence: W.now.published });
  });

  it('nothing runs and nothing needs the owner: the Director’s wait, else the journey', () => {
    expect(episodeNowOf(now({ waiting: '2 of 3 stories have their pictures (The X not yet)' }))).toMatchObject({ tone: 'WAITING', sentence: 'Waiting: 2 of 3 stories have their pictures (The X not yet)' });
    expect(episodeNowOf(now())).toMatchObject({ tone: 'WAITING', sentence: 'Waiting: the next step is not running yet' });
    // KI-993: one service holds up every story it waits for: that, not how many are done. Work, and the owner's own, still lead.
    const down = 'The voice service is having trouble. It is tried again by itself in about 5 minutes: nothing for you to do.';
    const trouble = { waiting: '1 of 3 stories are narrated', journey: { tone: 'WAITING' as const, text: down, more: null, trouble: true as const } };
    expect(episodeNowOf(now(trouble))).toEqual({ tone: 'WAITING', sentence: down, more: null });
    expect(episodeNowOf(now({ ...trouble, frame: { state: 'WORKING', doing: W.frame.recording } })).tone).toBe('NOW');
    expect(episodeNowOf(now({ ...trouble, needs: [{ title: 'Check a' }] })).sentence).toBe('Needs you: check a');
    expect(episodeNowOf(now({ journey: { tone: 'NOW', text: 'Getting the next step ready', more: null } }))).toMatchObject({ tone: 'NOW', sentence: 'Working: getting the next step ready' });
  });

  it('a paused or archived channel leads the sentence while the episode is open; what runs goes on under it (KI-366)', () => {
    const lanes = [{ n: 1, at: 'RENDER' as const, state: 'WORKING' as const }];
    const paused = { name: 'Say What?', status: 'PAUSED' as const };
    expect(episodeNowOf(now({ lanes, channel: paused }))).toEqual({ tone: 'WAITING', sentence: 'Say What? is paused: this episode goes on when you resume it.', more: 'Work already running finishes: animating story 1.' });
    expect(episodeNowOf(now({ channel: paused }))).toEqual({ tone: 'WAITING', sentence: 'Say What? is paused: this episode goes on when you resume it.', more: 'Waiting: the next step is not running yet' });
    expect(episodeNowOf(now({ held: true, channel: { name: 'Say What?', status: 'ARCHIVED' } }))).toMatchObject({ sentence: 'Say What? is archived: this episode goes on when you bring it back.', more: W.now.held });
    // Active, or the episode over: as before.
    expect(episodeNowOf(now({ lanes, channel: { name: 'Say What?', status: 'ACTIVE' } })).sentence).toBe('Working: animating story 1');
    expect(episodeNowOf(now({ status: 'CANCELLED', channel: paused })).sentence).toBe('Stopped: the episode was cancelled');
    expect(episodeNowOf(now({ status: 'PUBLISHED', channel: paused })).sentence).toBe(W.now.published);
  });
});

describe('runtimeOf: the runtime against its window', () => {
  const window = { minSec: 900, maxSec: 1290 };
  const check = (stage: 'ESTIMATE' | 'MEASURED' | 'FRAME', totalSec: number, at: string, action = 'IN_WINDOW') => ({ stage, totalSec, action, window, at });

  it('nothing estimated or measured yet: left out', () => {
    expect(runtimeOf(window, [], null)).toBeNull();
  });

  it('up to three markers: the scripts’ estimate, the narration (with the presenter once measured), the finished video', () => {
    const r = runtimeOf(window, [check('ESTIMATE', 1060, '2026-12-01T10:00:00Z'), check('MEASURED', 1025, '2026-12-01T11:00:00Z', 'TIGHTEN'), check('FRAME', 1100, '2026-12-01T12:00:00Z')], { seconds: 1130, at: '2026-12-01T13:00:00Z' });
    expect(r!.marks.map((m) => [m.kind, m.seconds, m.did])).toEqual([
      ['ESTIMATE', 1060, 'in the window'],
      ['FRAME', 1100, 'in the window'],
      ['CUT', 1130, null],
    ]);
    expect(r).toMatchObject({ verdict: 'INSIDE', sentence: 'The finished video: 18:50, inside the window of 15:00 to 21:30' });
  });

  it('says a total over or under the window', () => {
    expect(runtimeOf(window, [check('ESTIMATE', 1400, 'a', 'ESCALATE')], null)).toMatchObject({ verdict: 'OVER', marks: [{ did: 'outside the window: your call' }] });
    expect(runtimeOf(window, [check('MEASURED', 700, 'a', 'STANDBY')], null)).toMatchObject({ verdict: 'UNDER', marks: [{ label: 'The narration, measured', did: 'a standby story was commissioned' }] });
  });

  it('clock', () => {
    expect([clock(65), clock(1290), clock(3725)]).toEqual(['1:05', '21:30', '1:02:05']);
  });
});

describe('sectionsOf: what the page shows', () => {
  const empty = { needsYou: [], stories: [], frame: null, order: null, runtime: null };
  it('leaves out what has nothing truthful to show', () => {
    expect(sectionsOf(empty, { status: 'PITCHING', cuts: 0 })).toEqual({ needsYou: false, rail: true, stories: false, frame: false, order: false, runtime: false, cost: true, cuts: false });
  });
  it('shows each section once its facts exist; an ended episode has no rail', () => {
    const lane = { ...storyLaneOf(story()), n: 1, title: 'T', step: 'Research', projectId: 'p', era: null, place: null, thumbnailUrl: null, needsYou: null, held: false, spentUsd: 0, capUsd: 12, runtime: null, narration: null, video: null, href: null };
    const frame = { title: 'F', steps: [], state: 'TODO' as const, doing: '', done: 0, total: 4, parts: [], spentUsd: 0, capUsd: 6, narration: null };
    const s = sectionsOf({ needsYou: [{ kind: 'HOLD', title: 'x', detail: null, story: null, href: null, action: 'a', since: null }], stories: [lane], frame, order: { version: 1, why: '', parts: [{ label: 'a', story: null, seconds: 1, measured: false, state: 'TODO', videoUrl: null }], totalSec: 1 }, runtime: { window: { minSec: 1, maxSec: 2 }, marks: [], verdict: 'INSIDE', sentence: '' } }, { status: 'CANCELLED', cuts: 1 });
    expect(s).toEqual({ needsYou: true, rail: false, stories: true, frame: true, order: true, runtime: true, cost: true, cuts: true });
  });
});

describe('KI-976: whose turn it is at the narration’s check', () => {
  const at = (o: Partial<StoryFacts>) => storyLaneOf(story({ status: 'VOICE_REVIEW', episodeStatus: 'NARRATING', owner: true, ...o }));

  it('without a full recording of the script as it stands the step is to start it, not to approve one', () => {
    const lane = at({ hasFullRun: false });
    expect(lane).toMatchObject({ at: 'NARRATION', state: 'YOU', doing: 'Waits for you: start the recording' });
    expect(lane.you).toEqual({ kind: 'START', job: 'VOICE', record: true });
    expect(storyOwnerWords(lane.you!)).toBe('start the recording');
    // The page's recording form with the whole script chosen, as for a story that has no recording at all.
    expect(storyStepHref(lane.you!, 'p1')).toBe('/projects/p1/voice?tab=generate&scope=full');
    expect(storyStepAction(lane.you!)).toBe('Open the narration');
  });

  it('with one, or where it is not known, the step is the approval; before any recording it is said as before', () => {
    for (const o of [{ hasFullRun: true }, {}]) expect(at(o).you).toEqual({ kind: 'APPROVE', gate: 'VOICE' });
    expect(storyOwnerStepOf('SCRIPT_APPROVED', { hasFullRun: false })).toEqual({ kind: 'START', job: 'VOICE' });
    expect(storyOwnerWords(storyOwnerStepOf('SCRIPT_APPROVED')!)).toBe('have it voiced');
    // Above L0 the Autopilot has it: nothing is the owner's.
    expect(at({ owner: false, hasFullRun: false }).you).toBeUndefined();
    // While it is being recorded, it is being recorded.
    expect(at({ hasFullRun: false, running: ['VOICE'] })).toMatchObject({ state: 'WORKING' });
  });
});

describe('startedWords: when the work that runs began (KI-976)', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

  it('says how long ago in whole minutes and hours, from the server’s time', () => {
    expect(startedWords(ago(0.5), now)).toBe('Started just now.');
    expect(startedWords(ago(1), now)).toBe('Started 1 min ago.');
    expect(startedWords(ago(45), now)).toBe('Started 45 min ago.');
    expect(startedWords(ago(60), now)).toBe('Started 1 h ago.');
    expect(startedWords(ago(80).toISOString(), now)).toBe('Started 1 h 20 min ago.');
    expect(startedWords(ago(26 * 60), now)).toBe('Started 26 h ago.');
    // A worker's clock a little ahead of the server's is no time in the future.
    expect(startedWords(ago(-2), now)).toBe('Started just now.');
  });

  it('a first render says what one takes, never when it ends; another try, or one after a restart, says so', () => {
    expect(startedWords(ago(80), now, { firstRender: true })).toBe("Started 1 h 20 min ago. A story's first render takes several hours.");
    expect(startedWords(ago(10), now, { again: true })).toBe('Started again 10 min ago.');
    expect(startedWords(ago(0), now, { again: true, firstRender: true })).toBe("Started again just now. A story's first render takes several hours.");
    for (const words of Object.values(W.started)) expect(words).not.toMatch(/left|done by|ready by|until|finish/i);
  });

  it('a start that is not known is not said', () => {
    for (const at of [null, undefined, '', 'no date']) expect(startedWords(at, now, { firstRender: true })).toBeNull();
  });
});
