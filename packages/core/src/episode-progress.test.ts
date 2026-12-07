import { describe, expect, it } from 'vitest';
import {
  EPISODE_PROGRESS_WORDS as W,
  clock,
  episodeNowOf,
  frameLaneOf,
  partLabel,
  runtimeOf,
  sectionsOf,
  storiesLineOf,
  storyLaneOf,
  type NowFacts,
  type StoryFacts,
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
      { n: 1, at: null, state: 'DONE' as const },
      { n: 2, at: 'RENDER' as const, state: 'WORKING' as const },
      { n: 3, at: 'STORYBOARD' as const, state: 'WORKING' as const },
    ];
    expect(episodeNowOf(now({ lanes }))).toEqual({ tone: 'NOW', sentence: 'Working: animating story 2 of 3 and storyboarding story 3 of 3', more: W.now.nothingYou });
    expect(episodeNowOf(now({ lanes: lanes.slice(0, 2), frame: { state: 'WORKING', doing: W.frame.recording }, needs: [{ title: 'Check how 2 names are said in “X”' }] }))).toEqual({
      tone: 'NOW',
      sentence: "Working: animating story 2 of 3 and recording the presenter's lines",
      more: '1 thing below needs you.',
    });
    expect(episodeNowOf(now({ lanes: [{ n: 2, at: 'COMMISSION', state: 'JUDGE' }], status: 'COMMISSIONING' })).sentence).toBe('Working: the Judge is checking story 2 of 3');
  });

  it('the episode’s own step runs: the pitch, the assembly, the final check', () => {
    expect(episodeNowOf(now({ status: 'ASSEMBLING', ownRunning: true })).sentence).toBe('Working: putting the video together');
    expect(episodeNowOf(now({ status: 'QA', ownRunning: true })).sentence).toBe('Working: the final check is watching the video');
  });

  it('nothing runs and something needs the owner: needs you', () => {
    expect(episodeNowOf(now({ needs: [{ title: 'Check how 2 names are said in “X”' }, { title: 'Other' }] }))).toEqual({ tone: 'YOU', sentence: 'Needs you: check how 2 names are said in “X”', more: '1 thing below needs you.' });
  });

  it('a hold, Gate 1 and Gate 2 need the owner; an ended episode is stopped', () => {
    expect(episodeNowOf(now({ held: true })).sentence).toBe(W.now.held);
    // "Make one story first" (PILOT-SAFE-1): its stops say which, and that nothing else is spent meanwhile.
    expect(episodeNowOf(now({ held: true, stop: 'READ' }))).toEqual({ tone: 'YOU', sentence: 'Waiting for you: read story 1’s script', more: W.now.heldStopMore });
    expect(episodeNowOf(now({ held: true, stop: 'WATCH' })).sentence).toBe('Waiting for you: watch story 1');
    expect(episodeNowOf(now({ held: false, stop: 'READ' })).sentence).not.toBe(W.now.heldRead);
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
    expect(episodeNowOf(now({ journey: { tone: 'NOW', text: 'Getting the next step ready', more: null } }))).toMatchObject({ tone: 'NOW', sentence: 'Working: getting the next step ready' });
  });

  it('a paused or archived channel leads the sentence while the episode is open; what runs goes on under it (KI-366)', () => {
    const lanes = [{ n: 1, at: 'RENDER' as const, state: 'WORKING' as const }];
    const paused = { name: 'Say What?', status: 'PAUSED' as const };
    expect(episodeNowOf(now({ lanes, channel: paused }))).toEqual({ tone: 'WAITING', sentence: 'Say What? is paused: this episode goes on when you resume it.', more: 'Work already running finishes: animating story 1 of 3.' });
    expect(episodeNowOf(now({ channel: paused }))).toEqual({ tone: 'WAITING', sentence: 'Say What? is paused: this episode goes on when you resume it.', more: 'Waiting: the next step is not running yet' });
    expect(episodeNowOf(now({ held: true, channel: { name: 'Say What?', status: 'ARCHIVED' } }))).toMatchObject({ sentence: 'Say What? is archived: this episode goes on when you bring it back.', more: W.now.held });
    // Active, or the episode over: as before.
    expect(episodeNowOf(now({ lanes, channel: { name: 'Say What?', status: 'ACTIVE' } })).sentence).toBe('Working: animating story 1 of 3');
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
    expect(runtimeOf(window, [check('ESTIMATE', 1400, 'a', 'ESCALATE')], null)).toMatchObject({ verdict: 'OVER', marks: [{ did: 'outside the window: you were asked' }] });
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
