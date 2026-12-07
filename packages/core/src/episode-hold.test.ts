import { describe, expect, it } from 'vitest';
import { LOOK_AGAIN_ESTIMATE_USD, PITCH_ESTIMATE_USD, failedStepSentence, frameHoldHref, frameHoldStepOf, ownerHold, ownerNamedSentence, type OwnerHoldInput } from './episode-hold.ts';

const TITLES = { K3: 'The Cobra Effect', K5: 'The Great Hanoi Rat Hunt', K7: 'Prohibition in Chicago' };
const COSTS = { researchUsd: 4.5, pitchUsd: PITCH_ESTIMATE_USD, lookUsd: LOOK_AGAIN_ESTIMATE_USD };
const hold = (o: Partial<OwnerHoldInput> & Pick<OwnerHoldInput, 'message'>) => ownerHold({ kind: null, code: null, choices: [], titles: TITLES, ...o }, COSTS);
/** Nothing the owner reads carries a candidate key, a status name, a provider error, the Director, a mock stage or Gate 1. */
const BANNED = /\bK\d+\b|[A-Z]{4,}_[A-Z]+|RESEARCHING|SCRIPTING|ProviderError|overloaded|request_id|Director|MOCK|Gate 1/;
const clean = (h: ReturnType<typeof ownerHold>) => {
  expect(h.sentence).not.toMatch(BANNED);
  for (const c of h.choices) expect(c.label).not.toMatch(BANNED);
};

describe('ownerHold: every hold in the owner words', () => {
  it("a story's research failed: named by its title, the error never in the details (KI-369), each choice saying what it does to which story and what it may spend", () => {
    const message = 'The research of K5 "The Great Hanoi Rat Hunt" failed after its retries: ProviderError: 529 overloaded_error {"type":"error","request_id":"req_1"}';
    const h = hold({ kind: 'job-failed', code: 'job-failed', message, choices: [{ action: 'CONTINUE', label: 'Retry its research' }, { action: 'REPLACE', label: 'Replace K5', candidateKey: 'K5' }] });
    expect(h).toEqual({
      sentence: 'The research of “The Great Hanoi Rat Hunt” stopped with an error, even after trying again.',
      details: 'What the error said is kept with the episode’s record, for whoever looks into it.',
      choices: [
        { action: 'CONTINUE', label: 'Retry the research of “The Great Hanoi Rat Hunt”', aboutUsd: 4.5 },
        { action: 'REPLACE', candidateKey: 'K5', label: 'Replace “The Great Hanoi Rat Hunt” with another story', aboutUsd: 4.5 },
      ],
    });
    clean(h);
  });

  it('the Judge left a commission undecided', () => {
    const h = hold({ kind: 'research', code: 'judge-escalated', message: 'The Judge did not decide the commission of K3 "The Cobra Effect": the scores split. Approve its research on the story\'s project to keep it, or replace it', choices: [{ action: 'CONTINUE', label: 'Go on: I decide K3 on its project' }, { action: 'REPLACE', label: 'Replace K3', candidateKey: 'K3' }] });
    expect(h.sentence).toBe('The studio could not decide on its own whether to keep “The Cobra Effect”. Look at its research and approve it to keep it, or replace it.');
    expect(h.choices.map((c) => [c.label, c.aboutUsd])).toEqual([
      ['I will decide “The Cobra Effect” on its own page', null],
      ['Replace “The Cobra Effect” with another story', 4.5],
    ]);
    clean(h);
  });

  it("a story's render the Judge would not pass (an older one, rendered again): the rule and the shot in the Judge's words, keep it or re-plan it (KI-360)", () => {
    const judge = "Judge escalated the animated render of storyboard v1 (render 2) to you: The people rule (the story's people on screen for most of every shot) is still broken in shot SH002 (nobody is on screen of its 3.5 s). The render re-staged it itself and it was rendered again once with the reason (this is render 2): watch the shot and decide whether to accept it as it is or re-plan the shot in the storyboard";
    const message = `Story K5 "The Great Hanoi Rat Hunt" waits for you at the finished render: its Autopilot escalated it (judge-escalated). ${judge}`;
    const choices = [{ action: 'ACCEPT' as const, label: "Accept K5's render as it is" }, { action: 'CONTINUE' as const, label: 'Go on: I re-planned K5 on its storyboard page' }];
    const h = hold({ kind: 'config', code: 'render-escalated', message, choices });
    expect(h).toEqual({
      sentence: "“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: the people rule (the story's people on screen for most of every shot) is still broken in shot SH002 (nobody is on screen of its 3.5 s). Watch it, then keep the render as it is or re-plan the shot on its storyboard page.",
      details: message,
      choices: [
        { action: 'ACCEPT', label: 'Keep “The Great Hanoi Rat Hunt” as it is', aboutUsd: null },
        { action: 'CONTINUE', label: 'Go on: I re-planned the shot on its storyboard page', aboutUsd: null },
      ],
    });
    clean(h);
    // Words the sentence cannot find (another escalation's): the sentence without them, the details keep them.
    const other = hold({ kind: 'config', code: 'render-escalated', message: 'Story K5 "The Great Hanoi Rat Hunt" waits for you at the finished render: its Autopilot escalated it (rounds-exhausted). Judge would send it back again', choices });
    expect(other.sentence).toBe('“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made. Watch it, then keep the render as it is or re-plan the shot on its storyboard page.');
    clean(other);
  });

  it("SW-049: a finished render is never rendered again on its own; what its render left, or the Judge's faults shot by shot, are the owner's", () => {
    const choices = [{ action: 'ACCEPT' as const, label: "Accept K5's render as it is" }, { action: 'CONTINUE' as const, label: 'Go on: I re-planned K5 on its storyboard page' }];
    const story = 'Story K5 "The Great Hanoi Rat Hunt" waits for you at the finished render: its Autopilot escalated it';
    // The pre-check: what the render left after fixing what it could while it was made.
    const left = `${story} (judge-escalated). Judge escalated the animated render of storyboard v1 (render 1) to you: The render fixed what it could while it was made; these are left: the people rule (the story's people on screen for most of every shot) still broken in shot SH002 (nobody is on screen of its 3.5 s). Watch the shot and decide whether to keep the render or re-plan the shot in the storyboard`;
    const a = hold({ kind: 'config', code: 'render-escalated', message: left, choices });
    expect(a.sentence).toBe("“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: the people rule (the story's people on screen for most of every shot) still broken in shot SH002 (nobody is on screen of its 3.5 s). Watch it, then keep the render as it is or re-plan the shot on its storyboard page.");
    clean(a);
    // The model's send-back, held as render-faults: its fixes shot by shot.
    const faults = `${story} (render-faults). Judge found faults in the animated render of storyboard v1 (render 1). A finished render is not rendered again on its own, so they are yours to decide: SH003: Hold the last shot a second longer · SH007: The trader's hat changes colour. Watch those shots and decide whether to keep the render or re-plan them in the storyboard`;
    const b = hold({ kind: 'config', code: 'render-escalated', message: faults, choices });
    expect(b.sentence).toBe("“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: SH003: Hold the last shot a second longer · SH007: The trader's hat changes colour. Watch it, then keep the render as it is or re-plan the shot on its storyboard page.");
    clean(b);
  });

  it("a story over its share of the episode's budget: the step it cannot start, and what giving it more may spend (PILOT-DRY)", () => {
    const message = "Story K7 \"Prohibition in Chicago\" would go over its share of the episode's budget: the script (about $2.00) would take it to $17.40 of its $16.00; the episode has $12.00 of its $66.00 not yet committed: give it $6.00 more, or replace it";
    const h = hold({ kind: 'budget', code: 'story-over-share', message, choices: [{ action: 'GRANT', label: "Give K7 $6.00 more from the episode's budget" }, { action: 'CONTINUE', label: "Try K7's step again" }, { action: 'REPLACE', label: 'Replace K7', candidateKey: 'K7' }] });
    expect(h).toEqual({
      sentence: '“Prohibition in Chicago” needs more than its share of the episode’s budget to start the script. Give it more from the episode’s budget, or replace it.',
      details: message,
      choices: [
        { action: 'GRANT', label: 'Give “Prohibition in Chicago” more from the episode’s budget', aboutUsd: 6 },
        { action: 'CONTINUE', label: 'Try that step again', aboutUsd: null },
        { action: 'REPLACE', candidateKey: 'K7', label: 'Replace “Prohibition in Chicago” with another story', aboutUsd: 4.5 },
      ],
    });
    clean(h);
    const full = hold({ kind: 'budget', code: 'story-over-share', message: message.replace(': give it $6.00 more, or replace it', ', not enough to give it more'), choices: [{ action: 'CONTINUE', label: "Try K7's step again" }] });
    expect(full.sentence).toBe('“Prohibition in Chicago” needs more than its share of the episode’s budget to start the script, and the episode’s budget has no room left to give it more.');
    clean(full);
  });

  it("a step that waited with nothing running is not an error: how long, and that Go on looks again (PILOT-DRY)", () => {
    const message = 'The episode has waited 4 min in PRODUCING (6 looks) with nothing running and nothing changed: 1 of 3 stories are rendered (S2, S3 are not yet). Look at what it waits for (a hold or a stopped job on that project), then go on';
    const h = hold({ kind: 'job-failed', code: 'stalled', message, choices: [{ action: 'CONTINUE', label: 'Go on: look again' }] });
    expect(h).toEqual({
      sentence: 'Nothing has moved on this episode for 4 minutes, and nothing is running. Go on, and it looks again and starts what comes next.',
      details: message,
      choices: [{ action: 'CONTINUE', label: 'Go on: look again', aboutUsd: null }],
    });
    expect(h.sentence).not.toMatch(/error/);
    clean(h);
    expect(hold({ kind: 'job-failed', code: 'stalled', message: message.replace('4 min', '1 min'), choices: [] }).sentence).toContain('for a minute,');
    expect(hold({ kind: 'job-failed', code: 'stalled', message: 'The episode waited', choices: [] }).sentence).toBe('Nothing has moved on this episode for a while, and nothing is running. Go on, and it looks again and starts what comes next.');
  });

  it('names the pronunciation pass left: which name, in which story, and where to decide it (PILOT-DRY)', () => {
    const one = '1 name waits for you to decide how the narrator says it, and the narration starts when none is left. K1 "The Great Hanoi Rat Hunt": Alkmaar (the pass is 60% sure, under the 85% it needs); decide on /projects/p-1/voice';
    const h = hold({ kind: 'config', code: 'names', message: one, choices: [{ action: 'CONTINUE', label: 'Go on: the names are decided' }] });
    expect(h).toEqual({
      sentence: 'The narrator needs you to decide how to say “Alkmaar” in “The Great Hanoi Rat Hunt”. Decide it on its voice page; the narration starts once it is decided.',
      details: one,
      choices: [{ action: 'CONTINUE', label: 'Go on: the names are decided', aboutUsd: null }],
    });
    clean(h);
    const many =
      '3 names wait for you to decide how the narrator says them, and the narration starts when none is left. K1 "The Great Hanoi Rat Hunt": Alkmaar (the pass is 60% sure, under the 85% it needs), Haarlem (no answer); decide on /projects/p-1/voice. the episode\'s frame (the presenter\'s lines): Wipperzeit (the pass is 40% sure, under the 85% it needs); decide on /projects/p-f/voice';
    const m = hold({ kind: 'config', code: 'names', message: many, choices: [{ action: 'CONTINUE', label: 'Go on: the names are decided' }] });
    expect(m.sentence).toBe('The narrator needs you to decide how to say 3 names: “Alkmaar”, “Haarlem” and “Wipperzeit”. Decide them on the voice pages; the narration starts once none is left.');
    clean(m);
    const frame = hold({ kind: 'config', code: 'names', message: "1 name waits for you to decide how the narrator says it, and the narration starts when none is left. the episode's frame (the presenter's lines): Wipperzeit (no answer); decide on /projects/p-f/voice", choices: [] });
    expect(frame.sentence).toBe('The narrator needs you to decide how to say “Wipperzeit” in the presenter’s lines. Decide it on its voice page; the narration starts once it is decided.');
  });

  it('the pitch failed, or ended empty, and a repitch failed', () => {
    const failed = hold({ kind: 'pitch', code: 'job-failed', message: "The episode's pitch failed after its retries: ProviderError: 529 overloaded_error", choices: [{ action: 'CONTINUE', label: 'Pitch again' }] });
    expect(failed.sentence).toBe('Finding stories for this episode stopped with an error, even after trying again.');
    expect(failed.choices).toEqual([{ action: 'CONTINUE', label: 'Try finding stories again', aboutUsd: PITCH_ESTIMATE_USD }]);
    const empty = hold({ kind: 'pitch', code: 'stuck', message: "The episode's pitch job finished without pitching it (a MOCK stage, or the pitch skipped the episode)", choices: [{ action: 'CONTINUE', label: 'Pitch again' }] });
    expect(empty.sentence).toBe('Finding stories ended without any stories for this episode.');
    const repitch = hold({ kind: 'pitch', code: 'job-failed', message: "The episode's repitch failed after its retries: boom", choices: [{ action: 'REPITCH', label: 'Pitch again' }, { action: 'PROCEED', label: 'Go on with the 3 stories at hand' }] });
    expect(repitch.sentence).toBe('Finding more stories for this episode stopped with an error, even after trying again.');
    expect(repitch.choices.map((c) => c.label)).toEqual(['Try finding more stories again', 'Make it with the 3 stories it has']);
    for (const h of [failed, empty, repitch]) clean(h);
  });

  it('the budget, its replacements used up, and a budget that cannot be read', () => {
    const budget = hold({
      kind: 'budget',
      code: 'budget',
      message: 'The episode\'s budget does not cover K7 "Prohibition in Chicago": committing 6 USD would take the episode over its cap (40 of 42 USD committed)',
      choices: [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }, { action: 'PROCEED', label: 'Go on with the 3 stories at hand' }],
    });
    expect(budget.sentence).toBe('There is not enough left in this episode’s budget to start “Prohibition in Chicago”.');
    expect(budget.choices.map((c) => [c.label, c.aboutUsd])).toEqual([
      ['Go on: I have raised its budget', 4.5],
      ['Make it with the 3 stories it has', null],
    ]);
    const exhausted = hold({ kind: 'research', code: 'rounds-exhausted', message: 'The episode has 2 of the 3 stories it tells, and its 3 replacements are used', choices: [{ action: 'REPITCH', label: 'More replacements: the 2 pitched stories left first, then pitch more' }] });
    expect(exhausted.sentence).toBe('This episode has 2 of the 3 stories it needs, and it has tried all the replacements it may on its own.');
    expect(exhausted.choices[0]).toMatchObject({ label: 'Try the stories already suggested, then find more', aboutUsd: 4.5 });
    const unreadable = hold({ kind: 'config', code: 'config', message: "The episode's budget cannot be read (a grant is malformed): nothing is committed until the grant is repaired", choices: [{ action: 'CONTINUE', label: 'Go on: the grant is repaired' }] });
    expect(unreadable.sentence).toBe('This episode’s budget could not be read, so nothing more is spent on it until it is fixed.');
    for (const h of [budget, exhausted, unreadable]) clean(h);
  });

  it('nothing can start on a paused channel', () => {
    const story = hold({ kind: 'config', code: 'cannot-start', message: 'The Director cannot start K3 "The Cobra Effect": Say What? is paused: nothing new starts in it until it is active again', choices: [{ action: 'CONTINUE', label: 'Go on: it can start now' }] });
    expect(story.sentence).toBe('Say What? is paused, so “The Cobra Effect” cannot start. Make the channel active again, then go on.');
    expect(story.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: the channel is active again', aboutUsd: 4.5 }]);
    const pitch = hold({ kind: 'config', code: 'cannot-start', message: "The Director cannot start the episode's pitch: Say What? is archived: nothing new starts in it until it is active again", choices: [{ action: 'CONTINUE', label: 'Go on: it can start now' }] });
    expect(pitch.sentence).toBe('Say What? is archived, so finding stories cannot start. Make the channel active again, then go on.');
    expect(pitch.choices[0]!.aboutUsd).toBe(PITCH_ESTIMATE_USD);
    for (const h of [story, pitch]) clean(h);
  });

  it('a story rewound by hand, and a step that keeps failing', () => {
    const rewound = hold({ kind: 'order', code: 'hold', message: 'Story K5 "The Great Hanoi Rat Hunt" was rewound by hand to SCRIPTING on its own project, but it is rendered', choices: [{ action: 'CONTINUE', label: 'Go on with the story as it was rendered' }] });
    expect(rewound.sentence).toBe('“The Great Hanoi Rat Hunt” was moved back by hand on its own page, but the episode already has it finished. The episode goes on with the finished version.');
    expect(rewound.choices[0]!.label).toBe('Keep the finished “The Great Hanoi Rat Hunt”');
    const stuck = hold({ kind: 'job-failed', code: 'stuck', message: "The Director's SCRIPTING step ended the same way 5 times in a row, so it is no longer tried on its own: boom", choices: [{ action: 'CONTINUE', label: 'Go on: try the step again' }] });
    expect(stuck.sentence).toBe('Writing the stories keeps stopping with the same error, so it is not tried again on its own.');
    expect(stuck.details).toBe('What the error said is kept with the episode’s record, for whoever looks into it.');
    const unknown = hold({ kind: 'job-failed', code: 'stuck', message: 'The step ended the same way: boom', choices: [] });
    expect(unknown.sentence).toBe('The next step of this episode keeps stopping with the same error, so it is not tried again on its own.');
    for (const h of [rewound, stuck]) clean(h);
  });

  it('a failed step is named, and its error (an ffmpeg log, a list of issues) is never in what the owner reads (KI-369)', () => {
    const FFMPEG = 'ffmpeg exited with code 1: [libx264 @ 0x55d] height not divisible by 2 (1080x607) Error initializing output stream 0:0';
    const ISSUES = 'Invalid package: [{"code":"too_small","path":["titles"],"message":"Array must contain at least 5 element(s)"}]';
    const cases: [Partial<OwnerHoldInput> & Pick<OwnerHoldInput, 'message'>, string][] = [
      [{ message: `Cut v1 of the episode could not be assembled (${FFMPEG}): a failed cut is never assembled again by itself` }, 'Assembling the video stopped with an error, even after trying again.'],
      [{ message: `Cut v2's fix could not be made (S1: the cold open's words): it failed 2 times, the last: ${FFMPEG}` }, 'Making the change you asked for stopped with an error, even after trying again.'],
      [{ message: `The QA of cut v1 failed (${FFMPEG}): the cut is not judged without it` }, 'The final check of the video stopped with an error, even after trying again.'],
      [{ message: 'The QA of cut v1 was stopped: the cut is not judged without it' }, 'The final check of the video was stopped before it finished.'],
      [{ message: `Cut v1 could not be packaged: 3 tries failed, and each may have paid for its call to the Packager. The last: ${ISSUES}` }, 'Packaging the video (its titles and thumbnails) stopped with an error, even after trying again.'],
      [{ message: `The frame's script for running order v1 failed: ${ISSUES}` }, 'Writing the presenter’s lines stopped with an error, even after trying again.'],
      [{ message: `The frame render of running order v1 failed: ${FFMPEG}` }, 'Rendering the presenter’s parts stopped with an error, even after trying again.'],
      [{ message: 'The frame render of running order v1 was cancelled' }, 'Rendering the presenter’s parts was stopped before it finished.'],
      [{ message: 'The frame render of running order v1 finished, and COLD_OPEN, T1 are still not rendered' }, 'Rendering the presenter’s parts finished, but some of them are still not rendered.'],
      [{ code: 'member-escalated', message: `Story K5 "The Great Hanoi Rat Hunt" waits for you: its Autopilot escalated it (job-failed). ANIMATION_RENDER failed in VISUAL_PLAN_APPROVED: ${FFMPEG}. Retry it or rewind the project.` }, 'Rendering “The Great Hanoi Rat Hunt” stopped with an error, even after trying again.'],
      [{ code: 'member-escalated', message: `Story K3 "The Cobra Effect" waits for you: its Autopilot escalated it (render-failed). The animated render of storyboard v2 failed: ${FFMPEG}. Render it again from the Animation page.` }, 'Rendering “The Cobra Effect” stopped with an error, even after trying again.'],
      [{ code: 'member-escalated', message: `The episode's frame waits for you: its Autopilot escalated it (job-failed). VOICE failed in SCRIPT_APPROVED: ${ISSUES}. Retry it or rewind the project.` }, 'Recording the presenter’s lines stopped with an error, even after trying again.'],
    ];
    for (const [input, sentence] of cases) {
      const h = hold({ kind: 'job-failed', code: 'job-failed', choices: [{ action: 'CONTINUE', label: 'Try it again' }], ...input });
      expect(h.sentence, input.message).toBe(sentence);
      expect(h.details, input.message).toBe('What the error said is kept with the episode’s record, for whoever looks into it.');
      expect(`${h.sentence} ${h.details}`).not.toMatch(/ffmpeg|libx264|too_small|Invalid package|exited with code/);
      clean(h);
    }
    // A pitch that failed: its provider error is not in the details either.
    expect(hold({ kind: 'pitch', code: 'job-failed', message: "The episode's pitch failed after its retries: ProviderError: 529 overloaded_error", choices: [] }).details).toBe('What the error said is kept with the episode’s record, for whoever looks into it.');
    // A hold that is not a failure keeps its own words in the details.
    expect(hold({ kind: 'job-failed', code: 'stalled', message: 'The episode has waited 4 min in PRODUCING (6 looks) with nothing running and nothing changed: the frame render. Look at what it waits for', choices: [] }).details).toMatch(/^The episode has waited 4 min/);
  });

  it("a story's failed render: one choice renders it again, says what that costs, and what happens then (KI-510); no retry is claimed that did not happen (KI-512)", () => {
    const FFMPEG = 'ffmpeg exited with code 1: [libx264 @ 0x55d] height not divisible by 2';
    // PILOT-DRY-2: K1's render failed at attempt 1 of 3 on a non-retryable error.
    const message = `Story K5 "The Great Hanoi Rat Hunt" waits for you: its Autopilot escalated it (render-failed). The animated render of storyboard v1 failed at its first try: ${FFMPEG}. Render it again from its episode's hold, or from the Animation page. Rendering it again costs about $0.56.`;
    const h = hold({ kind: 'job-failed', code: 'member-escalated', message, choices: [{ action: 'CONTINUE', label: 'Render K5 again (about $0.56)' }] });
    expect(h).toEqual({
      sentence: 'Rendering “The Great Hanoi Rat Hunt” stopped with an error. Render it again here: it starts over, and the episode carries on once it is done.',
      details: 'What the error said is kept with the episode’s record, for whoever looks into it.',
      choices: [{ action: 'CONTINUE', label: 'Render “The Great Hanoi Rat Hunt” again', aboutUsd: 0.56 }],
    });
    clean(h);
    // Tried three times: said so. With no estimate the choice says no cost.
    const retried = hold({ kind: 'job-failed', code: 'member-escalated', message: message.replace('failed at its first try', 'failed after 3 tries').replace(' Rendering it again costs about $0.56.', ''), choices: [{ action: 'CONTINUE', label: 'Render K5 again' }] });
    expect(retried.sentence).toBe('Rendering “The Great Hanoi Rat Hunt” stopped with an error, even after trying again. Render it again here: it starts over, and the episode carries on once it is done.');
    expect(retried.choices).toEqual([{ action: 'CONTINUE', label: 'Render “The Great Hanoi Rat Hunt” again', aboutUsd: null }]);
    // A hold set before it offered "Render it again" keeps its own words: its choice is not said to render anything.
    const before = hold({ kind: 'job-failed', code: 'member-escalated', message: message.replace('failed at its first try', 'failed'), choices: [{ action: 'CONTINUE', label: 'Go on: K5 is fixed, or I decide it on its own page' }] });
    expect(before.sentence).toBe('Rendering “The Great Hanoi Rat Hunt” stopped with an error, even after trying again.');
    expect(before.choices.map((c) => c.label)).toEqual(['Go on']);
    // Any other step of a story that failed at its first try: no "even after trying again" either, on the hold or in Needs you.
    const once = 'Story K3 "The Cobra Effect" waits for you: its Autopilot escalated it (job-failed). SCRIPT failed in SCRIPTING at its first try: boom. Retry it or rewind the project.';
    expect(hold({ kind: 'job-failed', code: 'member-escalated', message: once, choices: [{ action: 'CONTINUE', label: 'Go on: K3 is fixed, or I decide it on its own page' }] }).sentence).toBe('Writing the script of “The Cobra Effect” stopped with an error.');
    expect(failedStepSentence(once, '“The Cobra Effect”')).toBe('Writing the script of “The Cobra Effect” stopped with an error.');
    expect(failedStepSentence(once.replace(' at its first try', ' after 2 tries'), '“The Cobra Effect”')).toBe('Writing the script of “The Cobra Effect” stopped with an error, even after trying again.');
    expect(failedStepSentence('A job failed in a phase at its first try: boom.', null)).toBe('A step of this episode stopped with an error.');
  });

  it('stories the owner named that could not be confirmed: each by its line, each choice saying which', () => {
    const named = { 1: "Diocletian's price edict, 301 AD", 2: 'The Cobra Effect in Delhi' };
    const message = `We could not confirm "${named[1]}": a search for it found nothing. We could not confirm "${named[2]}": the second look failed (schema error at path [0].title). Gate 1 waits until each is answered; the pitch is also held at Gate 1: not enough distinct candidates.`;
    const h = ownerHold(
      {
        kind: 'pitch',
        code: 'named-missing',
        message,
        titles: TITLES,
        named,
        choices: [
          { action: 'KEEP_LOOKING', named: 1, label: `Keep looking for "${named[1]}" (one more pitch call)` },
          { action: 'DROP', named: 1, label: 'Drop it' },
          { action: 'SWAP', named: 1, candidateKey: 'K7', label: 'Swap in K7' },
          { action: 'DROP', named: 2, label: 'Drop it' },
        ],
      },
      COSTS,
    );
    expect(h.sentence).toBe('We could not confirm 2 of the stories you asked for: “Diocletian\'s price edict, 301 AD” and “The Cobra Effect in Delhi”. Choose what to do with each, then pick the stories.');
    expect(h.details).toBe(message);
    expect(h.choices).toEqual([
      { action: 'KEEP_LOOKING', named: 1, label: 'Look again for “Diocletian\'s price edict, 301 AD”', aboutUsd: LOOK_AGAIN_ESTIMATE_USD },
      { action: 'DROP', named: 1, label: 'Drop “Diocletian\'s price edict, 301 AD”', aboutUsd: null },
      { action: 'SWAP', named: 1, candidateKey: 'K7', label: 'Use “Prohibition in Chicago” instead of “Diocletian\'s price edict, 301 AD”', aboutUsd: null },
      { action: 'DROP', named: 2, label: 'Drop “The Cobra Effect in Delhi”', aboutUsd: null },
    ]);
    clean(h);
  });

  it("the pitch's own note (no choice), and a hold it does not know: said by its kind, the raw reason kept", () => {
    expect(hold({ kind: 'pitch', message: 'pitch: not enough distinct candidates' }).sentence).toBe('A note on these stories: they are less varied than usual. You can still pick them, or turn them down and pitch again.');
    expect(hold({ kind: 'pitch', message: 'pitch: the topic you asked for ("Fixes that backfired") repeats an episode denied 3 days ago' }).sentence).toBe(
      'A note on these stories: the topic you asked for (“Fixes that backfired”) is close to another episode’s, open or turned down lately.',
    );
    const unknown = hold({ kind: 'runtime', code: 'too-long', message: 'K3 runs 14 min over the RUNTIME window', choices: [{ action: 'CONTINUE', label: 'Go on: I trimmed K3' }] });
    expect(unknown).toEqual({
      sentence: 'This episode is longer or shorter than the channel allows. It is about “The Cobra Effect”.',
      details: 'K3 runs 14 min over the RUNTIME window',
      choices: [{ action: 'CONTINUE', label: 'Go on', aboutUsd: null }],
    });
    expect(hold({ message: 'something odd' }).sentence).toBe('This episode is on hold and needs you.');
  });

  it('without estimates, nothing is priced', () => {
    const h = ownerHold({ kind: 'job-failed', code: 'job-failed', message: 'The research of K5 "x" failed after its retries: e', choices: [{ action: 'CONTINUE', label: 'Retry its research' }], titles: TITLES });
    expect(h.choices[0]!.aboutUsd).toBeNull();
  });
});

describe('ownerNamedSentence', () => {
  const line = "Diocletian's price edict, 301 AD";
  it('being looked for again is work in progress; why it was not confirmed otherwise, and how the second look ended', () => {
    expect(ownerNamedSentence({ line, status: 'LOOKING', why: 'a search for it found nothing' }, { message: null, asks: false })).toBe('Looking again for “Diocletian\'s price edict, 301 AD”…');
    expect(ownerNamedSentence({ line, status: 'MISSING', why: 'a search for it found nothing, so it cannot be researched' }, { message: null, asks: true })).toBe(
      'We could not confirm “Diocletian\'s price edict, 301 AD”: a search for it found nothing, so it cannot be researched.',
    );
    const failed = `We could not confirm "${line}": the second look failed (ProviderError: 500). Gate 1 waits until it is answered.`;
    expect(ownerNamedSentence({ line, status: 'LOOKING', why: null }, { message: failed, asks: true })).toBe('We looked again for “Diocletian\'s price edict, 301 AD”, but the look stopped with an error.');
    const empty = `We could not confirm "${line}": the second look found nothing it could use (no source). Gate 1 waits until it is answered.`;
    expect(ownerNamedSentence({ line, status: 'LOOKING', why: null }, { message: empty, asks: true })).toBe('We looked again for “Diocletian\'s price edict, 301 AD” and found nothing we could use.');
    expect(ownerNamedSentence({ line, status: 'PINNED', why: null }, { message: null, asks: false })).toBeNull();
  });
});

describe('ownerHold: the stops of "Make one story first" (PILOT-SAFE-1)', () => {
  const T = { K1: 'The Cobra Effect' };
  const stop = (code: 'first-script' | 'first-watch' | 'first-refused', message: string) =>
    ownerHold({ kind: code === 'first-refused' ? 'config' : code, code, message, choices: code === 'first-refused' ? [{ action: 'CONTINUE', label: 'Go on' }] : [{ action: 'CONTINUE', label: 'Go on' }, { action: 'CHANGE', label: 'Change it' }], titles: T }, COSTS);

  it('names the story, says nothing is spent on the others, and labels the choices in plain words', () => {
    const read = stop('first-script', 'Story K1 "The Cobra Effect"\'s script v1 passed the Judge: read it before anything is voiced');
    expect(read.sentence).toBe('Read the script of “The Cobra Effect”, the first story, before anything is recorded. Nothing has been spent on the other stories yet.');
    expect(read.choices.map((c) => [c.action, c.label, c.aboutUsd])).toEqual([
      ['CONTINUE', 'Looks good', null],
      ['CHANGE', 'Change this', null],
    ]);
    clean(read);
    const watch = stop('first-watch', 'Story K1 "The Cobra Effect" is finished and passed the Judge: watch it before the other stories are made');
    expect(watch.sentence).toBe('Watch “The Cobra Effect”, the first story, finished. The other stories start when you say so.');
    expect(watch.choices.map((c) => c.label)).toEqual(['Make the rest', 'Fix this']);
    clean(watch);
  });

  it('says where to make a change it could not make', () => {
    const h = stop('first-refused', "Story K1's script cannot be changed from here: the script is not approved. Change it on the story's script page");
    expect(h.sentence).toBe('The change you asked for to the first story could not be made from here. Make it on the story’s own page; the first story comes back to you once the Judge passes it.');
    expect(h.choices.map((c) => c.label)).toEqual(['Go on: I made the change on the story’s page']);
    clean(h);
  });
});

describe('ownerHold: the presenter’s lines held for the owner at L0 (L0-FRAME, KI-640)', () => {
  const frame = (code: 'frame-script' | 'frame-voice' | 'frame-voice-review', message: string) => ownerHold({ kind: 'frame', code, message, choices: [], titles: TITLES }, COSTS);

  it('says which step waits and on which of the presenter’s pages it is done, with nothing to choose here', () => {
    const script = frame('frame-script', "The frame's script v1 for running order v1 is written and waits for the owner's approval (at L0 nothing judges or approves it on its own): read the presenter's lines on /projects/f/script and approve them; the episode goes on by itself once they are approved");
    expect(script.sentence).toBe('The presenter’s lines are written and wait for your approval. Read them on the presenter’s script page and approve them: the episode goes on by itself once you have.');
    expect(script.choices).toEqual([]);
    const fix = frame('frame-script', "The frame's script v2 for running order v1 is written and waits for the owner's approval (at L0 nothing judges or approves it on its own): read the presenter's lines on /projects/f/script and approve them, once what its checks found is fixed; the episode goes on by itself once they are approved");
    expect(fix.sentence).toBe('The presenter’s lines are written, and their checks found something to fix. Fix it on the presenter’s script page, then approve them: the episode goes on by itself once you have.');
    const voice = "The frame's script v1 for running order v1 is approved and waits to be voiced (at L0 nothing voices it on its own): have the presenter's lines voiced on /projects/f/voice?tab=generate&scope=full";
    const all = frame('frame-voice', `${voice}, then approve their narration; the episode goes on by itself once it is approved`);
    expect(all.sentence).toBe('The presenter’s lines are approved and wait to be voiced. Have them voiced on the presenter’s voice page, then approve the narration: the episode goes on by itself once you have.');
    const part = frame('frame-voice', `${voice} (only part of them is voiced so far), then approve their narration; the episode goes on by itself once it is approved`);
    expect(part.sentence).toBe('Only part of the presenter’s lines is voiced. Have all of them voiced on the presenter’s voice page, then approve the narration: the episode goes on by itself once you have.');
    const review = frame('frame-voice-review', "The frame's narration of its script v1 for running order v1 is recorded and waits for the owner's approval (at L0 nothing approves it on its own): listen to it on /projects/f/voice#narration-gate and approve it; the episode goes on by itself once it is approved");
    expect(review.sentence).toBe('The presenter’s lines are voiced, and the narration waits for your approval. Listen to it on the presenter’s voice page and approve it: the episode goes on by itself once you have.');
    for (const h of [script, fix, all, part, review]) clean(h);
    // A frame hold read without its code: by its kind.
    expect(ownerHold({ kind: 'frame', code: null, message: 'x', choices: [], titles: {} }).sentence).toBe('The presenter’s lines need you before this episode can go on.');
  });

  it('links each step to the frame’s own page where it is done, by its code', () => {
    expect(frameHoldStepOf('frame-script')).toBe('SCRIPT');
    expect(frameHoldStepOf('frame-voice')).toBe('VOICE');
    expect(frameHoldStepOf('frame-voice-review')).toBe('VOICE_REVIEW');
    expect(frameHoldStepOf('first-script')).toBeNull();
    expect(frameHoldStepOf('toString')).toBeNull();
    expect(frameHoldStepOf(null)).toBeNull();
    expect(frameHoldHref('SCRIPT', 'f1')).toBe('/projects/f1/script');
    expect(frameHoldHref('VOICE', 'f1')).toBe('/projects/f1/voice?tab=generate&scope=full');
    expect(frameHoldHref('VOICE_REVIEW', 'f1')).toBe('/projects/f1/voice#narration-gate');
  });
});
