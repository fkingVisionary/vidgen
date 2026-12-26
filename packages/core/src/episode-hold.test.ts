import { describe, expect, it } from 'vitest';
import { LOOK_AGAIN_ESTIMATE_USD, OWNER_HOLD_WORDS, PITCH_ESTIMATE_USD, failedStepSentence, frameHoldHref, frameHoldStepOf, ownerHold, ownerNamedSentence, wholeEpisodeBudgetUsd, type OwnerHoldInput } from './episode-hold.ts';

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

  it('KI-1008: "Replace" on a story made on its own names the story told instead, and what starting it costs', () => {
    const titles = { K5: 'The Great Hanoi Rat Hunt', K7: 'Prohibition in Chicago' };
    const of = (label: string, code: string, message: string) =>
      ownerHold({ kind: 'config', code, message, choices: [{ action: 'REPLACE', label, candidateKey: 'K5' }], titles }, COSTS).choices[0]!;
    const stopped = ['member-escalated', 'Story K5 "The Great Hanoi Rat Hunt" waits for you: its Autopilot escalated it (retries-exhausted). boom'] as const;
    const instead = 'Tell “Prohibition in Chicago” instead of “The Great Hanoi Rat Hunt”';
    expect(of('Tell K7 "Prohibition in Chicago" instead of K5 (about $4.50)', ...stopped)).toEqual({ action: 'REPLACE', candidateKey: 'K5', label: instead, aboutUsd: 4.5 });
    // One taken back from reserve is researched already: no price.
    expect(of('Tell K7 "Prohibition in Chicago" instead of K5', ...stopped)).toMatchObject({ label: instead, aboutUsd: null });
    expect(of('Replace K5', ...stopped)).toMatchObject({ label: 'Replace “The Great Hanoi Rat Hunt” with another story', aboutUsd: 4.5 });
    const failed = ['job-failed', 'The research of K5 "The Great Hanoi Rat Hunt" failed after its retries: boom'] as const;
    expect(of('Tell K7 "Prohibition in Chicago" instead of K5 (about $4.50)', ...failed)).toMatchObject({ label: instead, aboutUsd: 4.5 });
  });

  it('KI-995: a research that fell short: what is missing, what to try at what price, which story is next', () => {
    const fell = 'The research of K5 "The Great Hanoi Rat Hunt" fell short: it rests on 4 sources, and it needs 5';
    const again = 'Write its facts up again from the pages already read (about $0.75)';
    const of = (message: string, go: string, instead: string) =>
      hold({
        kind: 'research',
        code: 'job-failed',
        message,
        choices: [
          { action: 'CONTINUE', label: go },
          { action: 'REPLACE', label: instead, candidateKey: 'K5' },
        ],
      });
    const h = of(fell, again, 'Tell K7 "Prohibition in Chicago" instead of K5 (about $4.50)');
    const instead = 'Tell “Prohibition in Chicago” instead of “The Great Hanoi Rat Hunt”';
    expect(h).toEqual({
      sentence: 'The research of “The Great Hanoi Rat Hunt” fell short: it rests on 4 sources, and it needs 5.',
      details: null,
      choices: [
        { action: 'CONTINUE', label: 'Write its facts up again from the pages already read', aboutUsd: 0.75 },
        { action: 'REPLACE', candidateKey: 'K5', label: instead, aboutUsd: 4.5 },
      ],
    });
    clean(h);
    // A story taken back from reserve is researched already: no price. None left to tell: the words of any other hold.
    const fromReserve = 'Tell K7 "Prohibition in Chicago" instead of K5';
    expect(of(fell, again, fromReserve).choices[1]).toMatchObject({ aboutUsd: null });
    expect(of(fell, 'Look for more on it (about $4.50)', 'Replace K5').choices).toEqual([
      { action: 'CONTINUE', label: 'Look for more on it', aboutUsd: 4.5 },
      {
        action: 'REPLACE',
        candidateKey: 'K5',
        label: 'Replace “The Great Hanoi Rat Hunt” with another story',
        aboutUsd: 4.5,
      },
    ]);
    // A reason that still carries a code is not shown: the sentence by its kind stands in.
    const coded = of('The research of K5 "The Great Hanoi Rat Hunt" fell short: QUALITY_GATE', again, 'Replace K5');
    expect(coded.sentence).toBe("A story's research needs you. It is about “The Great Hanoi Rat Hunt”.");
    clean(coded);
  });

  it("KI-924: the research service's own refusal is never said as tried again, and a used-up plan or credit is said as that", () => {
    const of = (error: string) =>
      hold({
        kind: 'job-failed',
        code: 'job-failed',
        message: `The research of K5 "The Great Hanoi Rat Hunt" failed after its retries: ${error}`,
        choices: [{ action: 'CONTINUE', label: 'Retry its research' }, { action: 'REPLACE', label: 'Replace K5', candidateKey: 'K5' }],
      });
    const used = of("NonRetryableError: The research provider refused the request: its plan limit or credit is used up ([tavily] /extract HTTP 432: This request exceeds your plan's set usage limit)");
    expect(used.sentence).toBe('The research of “The Great Hanoi Rat Hunt” could not run: the research service’s plan or credit is used up. Top it up, then try its research again.');
    const refused = of('NonRetryableError: The research provider refused the request ([tavily] /search HTTP 401: Unauthorized: missing or invalid API key.)');
    expect(refused.sentence).toBe('The research of “The Great Hanoi Rat Hunt” could not run: the research service refused the request.');
    for (const h of [used, refused]) {
      expect(h.choices.map((c) => c.label)).toEqual(['Retry the research of “The Great Hanoi Rat Hunt”', 'Replace “The Great Hanoi Rat Hunt” with another story']);
      clean(h);
    }
    // An outage that outlasted its retries is said as before.
    expect(of('ProviderError: [tavily] /extract HTTP 503: unavailable').sentence).toBe('The research of “The Great Hanoi Rat Hunt” stopped with an error, even after trying again.');
  });

  it('KI-910: a hold with the undecided-commission code that is about the final cut or the running order says so, with its own button', () => {
    const tooLong = hold({
      kind: 'final',
      code: 'judge-escalated',
      message: "The episode is too large to judge: what the Judge reads of it for the final review runs 31250 characters, over the Judge's 24000. Watch it yourself at Gate 2.",
      choices: [{ action: 'CONTINUE', label: "Take it to Gate 2: I'll watch it myself" }],
    });
    expect(tooLong.sentence).toBe('The finished episode is too long for the studio to check by itself. Watch it yourself before it goes out: nothing is published until you approve it.');
    expect(tooLong.choices.map((c) => [c.action, c.label, c.aboutUsd])).toEqual([['CONTINUE', 'I will watch it myself', null]]);
    expect(tooLong.sentence).not.toMatch(/research|Gate 2|Judge/);

    const order = [{ action: 'PROCEED' as const, label: 'Go on with running order v3' }, { action: 'REPLACE' as const, label: 'Replace K3', candidateKey: 'K3' }];
    const undecided = hold({ kind: 'order', code: 'judge-escalated', message: 'The Judge did not decide running order v3: the middle sags either way', choices: order });
    expect(undecided.sentence).toBe('The studio could not settle the order of the stories on its own. Go on with this order, or replace a story.');
    expect(undecided.choices.map((c) => [c.action, c.label])).toEqual([['PROCEED', 'Go on with this order'], ['REPLACE', 'Replace “The Cobra Effect” with another story']]);
    const unpaid = hold({ kind: 'order', code: 'judge-escalated', message: "The frame's reserve cannot pay for the Judge's look at running order v3, so it was not judged: The Judge's call (about $0.15) would take the frame over its share", choices: order });
    expect(unpaid.sentence).toBe('The order of the stories was not checked: this episode’s budget could not pay for the check. Go on with this order, or replace a story.');
    const sentBack = hold({ kind: 'order', code: 'rounds-exhausted', message: 'The Judge sent running order v3 back again and its 2 send-backs are used: two money stories still sit side by side', choices: order });
    expect(sentBack.sentence).toBe('The studio’s own check was not happy with the order of the stories, and it has re-ordered them as often as it may on its own. Go on with this order, or replace a story.');
    expect(sentBack.sentence).not.toMatch(/fewer stories/);
    expect(sentBack.choices[0]!.label).toBe('Go on with this order');
    for (const h of [tooLong, undecided, unpaid, sentBack]) clean(h);
  });

  it('KI-968: the studio’s own check asked to take a story out: which one, why it is still in, and what the owner can do', () => {
    const go = { action: 'PROCEED' as const, label: 'Go on with running order v1' };
    const replace = { action: 'REPLACE' as const, label: 'Replace K5', candidateKey: 'K5' };
    const said = 'What it said: the story K3 tells is the opener again. Go on with this order, or replace a story';
    const made = hold({ kind: 'order', code: 'judge-escalated', message: `The Judge asked to drop K3 "The Cobra Effect" from running order v1. It is already made, so it stays. ${said}`, choices: [go, replace] });
    expect(made.sentence).toBe('The studio’s own check of the order asked to take “The Cobra Effect” out of this episode. It is already made, so the studio keeps it. Go on with this order, or replace a story.');
    expect(made.choices.map((c) => [c.action, c.label])).toEqual([['PROCEED', 'Go on with this order'], ['REPLACE', 'Replace “The Great Hanoi Rat Hunt” with another story']]);
    const owner = hold({ kind: 'order', code: 'judge-escalated', message: `The Judge asked to drop K3 "The Cobra Effect" from running order v1. On this channel only its owner takes a story out, so it stays. ${said}`, choices: [go, replace] });
    expect(owner.sentence).toBe('The studio’s own check of the order asked to take “The Cobra Effect” out of this episode. Only you can take a story out, so it is still in. Go on with this order, or replace a story.');
    // Every story made: nothing to replace, and it does not say so.
    const all = hold({ kind: 'order', code: 'judge-escalated', message: 'The Judge asked to drop K3 "The Cobra Effect" from running order v1. It is already made, so it stays. What it said: it repeats. Go on with this order: every story in it is already made', choices: [go] });
    expect(all.sentence).toBe('The studio’s own check of the order asked to take “The Cobra Effect” out of this episode. It is already made, so the studio keeps it. Go on with this order.');
    const undecided = hold({ kind: 'order', code: 'judge-escalated', message: 'The Judge did not decide running order v3: the middle sags either way', choices: [go] });
    expect(undecided.sentence).toBe('The studio could not settle the order of the stories on its own. Go on with this order.');
    for (const h of [made, owner, all, undecided]) clean(h);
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
    const choices = [{ action: 'ACCEPT' as const, label: "Accept K5's render as it is" }, { action: 'CONTINUE' as const, label: 'I will re-plan K5 on its storyboard page' }];
    const h = hold({ kind: 'config', code: 'render-escalated', message, choices });
    expect(h).toEqual({
      sentence: "“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: the people rule (the story's people on screen for most of every shot) is still broken in scene 2 (nobody is on screen of its 3.5 s). Watch it, then keep the render as it is or re-plan the shot on its storyboard page.",
      // The sentence says the whole list: "Details" has nothing more, and never the stored message (its key, "Autopilot").
      details: null,
      choices: [
        { action: 'ACCEPT', label: 'Keep “The Great Hanoi Rat Hunt” as it is', aboutUsd: null },
        // KI-968: it says what the owner will do, and asks once: it was tapped as a plain "Go on", with nothing re-planned.
        { action: 'CONTINUE', label: 'I will re-plan it on its storyboard page', aboutUsd: null, confirm: OWNER_HOLD_WORDS.replanConfirm },
      ],
    });
    clean(h);
    // Words the sentence cannot find (another escalation's): the sentence without them.
    const other = hold({ kind: 'config', code: 'render-escalated', message: 'Story K5 "The Great Hanoi Rat Hunt" waits for you at the finished render: its Autopilot escalated it (rounds-exhausted). Judge would send it back again', choices });
    expect(other.sentence).toBe('“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made. Watch it, then keep the render as it is or re-plan the shot on its storyboard page.');
    clean(other);
  });

  it("SW-049: a finished render is never rendered again on its own; what its render left, or the Judge's faults shot by shot, are the owner's", () => {
    const choices = [{ action: 'ACCEPT' as const, label: "Accept K5's render as it is" }, { action: 'CONTINUE' as const, label: 'I will re-plan K5 on its storyboard page' }];
    const story = 'Story K5 "The Great Hanoi Rat Hunt" waits for you at the finished render: its Autopilot escalated it';
    // The pre-check: what the render left after fixing what it could while it was made.
    const left = `${story} (judge-escalated). Judge escalated the animated render of storyboard v1 (render 1) to you: The render fixed what it could while it was made; these are left: the people rule (the story's people on screen for most of every shot) still broken in shot SH002 (nobody is on screen of its 3.5 s). Watch the shot and decide whether to keep the render or re-plan the shot in the storyboard`;
    const a = hold({ kind: 'config', code: 'render-escalated', message: left, choices });
    expect(a.sentence).toBe("“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: the people rule (the story's people on screen for most of every shot) still broken in scene 2 (nobody is on screen of its 3.5 s). Watch it, then keep the render as it is or re-plan the shot on its storyboard page.");
    clean(a);
    // The model's send-back, held as render-faults: its fixes shot by shot.
    const faults = `${story} (render-faults). Judge found faults in the animated render of storyboard v1 (render 1). A finished render is not rendered again on its own, so they are yours to decide: SH003: Hold the last shot a second longer · SH007: The trader's hat changes colour. Watch those shots and decide whether to keep the render or re-plan them in the storyboard`;
    const b = hold({ kind: 'config', code: 'render-escalated', message: faults, choices });
    expect(b.sentence).toBe("“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: scene 3: Hold the last shot a second longer · scene 7: The trader's hat changes colour. Watch it, then keep the render as it is or re-plan the shot on its storyboard page.");
    clean(b);
  });

  it('KI-910: a long list of what a render left names its first faults whole and says there is more; a list cut on its way still names them', () => {
    const choices = [{ action: 'ACCEPT' as const, label: "Accept K5's render as it is" }, { action: 'CONTINUE' as const, label: 'I will re-plan K5 on its storyboard page' }];
    const story = 'Story K5 "The Great Hanoi Rat Hunt" waits for you at the finished render: its Autopilot escalated it (judge-escalated). Judge escalated the animated render of storyboard v1 (render 1) to you: ';
    const fault = (n: number) => `the people rule (the story's people on screen for most of every shot) still broken in shot SH${String(n).padStart(3, '0')} (nobody is on screen of its 3.5 s)`;
    const faults = Array.from({ length: 12 }, (_, i) => fault(i + 1));
    const plain = faults.map((f, i) => f.replace(/shot SH\d+/, `scene ${i + 1}`));
    const lead = 'The render fixed what it could while it was made; these are left: ';
    const long = hold({ kind: 'config', code: 'render-escalated', message: `${story}${lead}${faults.join('; ')}. Watch those shots and decide whether to keep the render or re-plan them in the storyboard`, choices });
    expect(long.sentence).toBe(`“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: ${plain[0]}; and more (the whole list is under Details). Watch it, then keep the render as it is or re-plan the shot on its storyboard page.`);
    // PH-6: short enough for its choices to be on the same phone screen.
    expect(long.sentence.length).toBeLessThan(420);
    // "Details" holds the whole list in the Judge's words, and nothing of the stored message around it.
    expect(long.details).toBe(plain.join('; '));
    clean(long);
    // The list cut on its way here (a line once held 600 characters of it): no decision after it, and it still names
    // the faults it holds, up to the last whole one.
    const cutList = `${lead}${faults.join('; ')}`.slice(0, 599);
    const cut = hold({ kind: 'config', code: 'render-escalated', message: `${story}${cutList}…`, choices });
    expect(cut.sentence).toBe(`“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: ${plain[0]}; and more (the whole list is under Details). Watch it, then keep the render as it is or re-plan the shot on its storyboard page.`);
    clean(cut);
    // What the Judge escalated before its list (scenes nobody judged) is kept, joined to the list.
    const unseen = 'The look judge did not see 2 scene(s) (SH004, SH009), so nobody has checked their pictures: watch them yourself';
    const both = hold({ kind: 'config', code: 'render-escalated', message: `${story}${unseen}. ${lead}${fault(2)}. Watch the shot and decide whether to keep the render or re-plan the shot in the storyboard`, choices });
    expect(both.sentence).toBe(`“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: the look judge did not see 2 scene(s) (scene 4, scene 9), so nobody has checked their pictures: watch them yourself; and more (the whole list is under Details). Watch it, then keep the render as it is or re-plan the shot on its storyboard page.`);
    clean(both);
    // A fault's own words may hold "Watch the…": the decision is the last one, so the fault is said whole.
    const faultsOf = 'Story K5 "The Great Hanoi Rat Hunt" waits for you at the finished render: its Autopilot escalated it (render-faults). Judge found faults in the animated render of storyboard v1 (render 1). A finished render is not rendered again on its own, so they are yours to decide: ';
    const own = hold({ kind: 'config', code: 'render-escalated', message: `${faultsOf}SH003: The hat changes colour. Watch the brim · SH007: Hold the last shot a second longer. Watch those shots and decide whether to keep the render or re-plan them in the storyboard`, choices });
    expect(own.sentence).toBe('“The Great Hanoi Rat Hunt” has faults its render could not fix while it was made: scene 3: The hat changes colour. Watch the brim · scene 7: Hold the last shot a second longer. Watch it, then keep the render as it is or re-plan the shot on its storyboard page.');
    clean(own);
  });

  it("a story over its share of the episode's budget: the step it cannot start, and what giving it more may spend (PILOT-DRY)", () => {
    const message = "Story K7 \"Prohibition in Chicago\" would go over its share of the episode's budget: the script (about $2.00) would take it to $17.40 of its $16.00; the episode has $12.00 of its $66.00 not yet committed: give it $6.00 more, or replace it";
    const h = hold({ kind: 'budget', code: 'story-over-share', message, choices: [{ action: 'GRANT', label: "Give K7 $6.00 more from the episode's budget" }, { action: 'CONTINUE', label: "Try K7's step again" }, { action: 'REPLACE', label: 'Replace K7', candidateKey: 'K7' }] });
    expect(h).toEqual({
      sentence: '“Prohibition in Chicago” needs more than its share of the episode’s budget to start the script. Give it more from the episode’s budget, or replace it.',
      // The figures, with the story by its title (never its key).
      details: "“Prohibition in Chicago” would go over its share of the episode's budget: the script (about $2.00) would take it to $17.40 of its $16.00; the episode has $12.00 of its $66.00 not yet committed: give it $6.00 more, or replace it",
      choices: [
        { action: 'GRANT', label: 'Give “Prohibition in Chicago” more from the episode’s budget', aboutUsd: 6 },
        { action: 'CONTINUE', label: 'Try that step again', aboutUsd: null },
        { action: 'REPLACE', candidateKey: 'K7', label: 'Replace “Prohibition in Chicago” with another story', aboutUsd: 4.5 },
      ],
    });
    clean(h);
    const full = hold({ kind: 'budget', code: 'story-over-share', message: message.replace(': give it $6.00 more, or replace it', ', not enough to give it more'), choices: [{ action: 'CONTINUE', label: "Try K7's step again" }] });
    // KI-968: with nothing to give it, what to do first and what comes of it; and the button says that, not "try again".
    const NO_ROOM = '“Prohibition in Chicago” needs more than its share of the episode’s budget to start the script, and the episode’s budget has no room left to give it more.';
    const RAISE = 'with “Change budget” on the episode’s page, and you are asked here whether to give the story more.';
    expect(full.sentence).toBe(`${NO_ROOM} Raise that budget ${RAISE}`);
    expect(full.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: I have raised the episode’s budget', aboutUsd: null }]);
    clean(full);
    const go = { action: 'CONTINUE' as const, label: "Try K7's step again" };
    const none = (left: string, choices: OwnerHoldInput['choices'] = [go]) =>
      hold({ kind: 'budget', code: 'story-over-share', message: message.replace(/the episode has .*$/, left), choices });
    const priced = 'the episode has $0.50 of its $66.00 not yet committed, not enough to give it more: a budget of $68 would be';
    expect(none(priced).sentence).toBe(`${NO_ROOM} Raise that budget to at least $68 ${RAISE}`);
    const replaceable = none(priced, [go, { action: 'REPLACE', label: 'Replace K7', candidateKey: 'K7' }]);
    expect(replaceable.sentence).toBe(`${NO_ROOM} Raise that budget to at least $68 ${RAISE} Or replace the story.`);
    clean(replaceable);
    // Never where the budget cannot be read: raising it is no way out of that.
    const unread = none("the episode's budget cannot be read, not enough to give it more");
    expect([unread.sentence, unread.choices[0]!.label]).toEqual([NO_ROOM, 'Try that step again']);
    // KI-968: a story already made is not offered to be replaced, and the sentence does not say it can be.
    const kept = hold({ kind: 'budget', code: 'story-over-share', message, choices: [{ action: 'GRANT', label: "Give K7 $6.00 more from the episode's budget" }, { action: 'CONTINUE', label: "Try K7's step again" }] });
    expect(kept.sentence).toBe('“Prohibition in Chicago” needs more than its share of the episode’s budget to start the script. Give it more from the episode’s budget.');
    clean(kept);
  });

  it("a step that waited with nothing running is not an error: how long, and that Go on looks again (PILOT-DRY)", () => {
    const message = 'The episode has waited 4 min in PRODUCING (6 looks) with nothing running and nothing changed: 1 of 3 stories are rendered (S2, S3 are not yet). Look at what it waits for (a hold or a stopped job on that project), then go on';
    const h = hold({ kind: 'job-failed', code: 'stalled', message, choices: [{ action: 'CONTINUE', label: 'Go on: look again' }] });
    expect(h).toEqual({
      sentence: 'Nothing has moved on this episode for 4 minutes, and nothing is running. Go on, and it looks again and starts what comes next.',
      // Its stored reason names a status, a count of looks and the parts by their keys: none of it is shown.
      details: null,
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
      details: null,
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
    // KI-910: the figure to raise it to is said. A hold written before the Director wrote it is read from its numbers.
    expect(budget.sentence).toBe('There is not enough left in this episode’s budget to start “Prohibition in Chicago”. It needs to be at least $46 to start it.');
    const said = (message: string) => hold({ kind: 'budget', code: 'budget', message, choices: [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }] }).sentence;
    const START = 'The episode\'s budget does not cover K7 "Prohibition in Chicago": committing 16 USD would take the episode over its cap (79.2 of 88 USD committed). ';
    expect(said(`${START}A budget of 96 USD covers it, and 128 USD covers the 3 stories still to start`)).toBe(
      'There is not enough left in this episode’s budget to start “Prohibition in Chicago”. It needs to be at least $96 to start it, or $128 to start all 3 stories still to come.',
    );
    expect(said(`${START}A budget of 96 USD covers it`)).toBe('There is not enough left in this episode’s budget to start “Prohibition in Chicago”. It needs to be at least $96 to start it.');
    // A budget hold that names no figure (a fix the cap is short for) keeps its plain sentence.
    expect(said('The episode\'s budget does not cover K7 "Prohibition in Chicago": its cap is reached')).toBe('There is not enough left in this episode’s budget to start “Prohibition in Chicago”.');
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

  it('a budget hold tells one story about money: the least that starts the next story, one figure for the whole episode, and what "Go on" starts', () => {
    const START = 'The episode\'s budget does not cover K7 "Prohibition in Chicago": committing 16 USD would take the episode over its cap (79.2 of 88 USD committed). ';
    const choices = [{ action: 'CONTINUE' as const, label: 'Go on: the episode cap is raised' }];
    const of = (message: string, expectedTotalUsd: number | null) => ownerHold({ kind: 'budget', code: 'budget', message, choices, titles: TITLES }, { ...COSTS, expectedTotalUsd });
    // The estimate of the whole episode is the one "Make the rest" reads: the figure is the same one (wholeEpisodeBudgetUsd).
    const three = of(`${START}A budget of 96 USD covers it, and 128 USD covers the 3 stories still to start`, 177.42);
    expect(three.sentence).toBe(
      'There is not enough left in this episode’s budget to start “Prohibition in Chicago”. It needs to be at least $96 to start it. To start all 3 stories still to come and finish the episode, it needs to be about $178 (an estimate of what the whole episode costs).',
    );
    expect(three.sentence).not.toContain('$128');
    // "Go on" starts the research of every story still to come that the raised budget covers: three, not one.
    expect(three.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: I have raised its budget', aboutUsd: 13.5 }]);
    // Never less than what starting them all sets aside, where the estimate is under it.
    expect(of(`${START}A budget of 96 USD covers it, and 128 USD covers the 3 stories still to start`, 101).sentence).toContain('it needs to be about $128 (an estimate');
    // One story still to come: the whole episode's figure only where it is more than what starts it.
    expect(of(`${START}A budget of 96 USD covers it`, 109.2).sentence).toBe(
      'There is not enough left in this episode’s budget to start “Prohibition in Chicago”. It needs to be at least $96 to start it. To finish the episode, it needs to be about $110 (an estimate of what the whole episode costs).',
    );
    expect(of(`${START}A budget of 96 USD covers it`, 90).sentence).toBe('There is not enough left in this episode’s budget to start “Prohibition in Chicago”. It needs to be at least $96 to start it.');
    expect(of(`${START}A budget of 96 USD covers it`, 109.2).choices[0]!.aboutUsd).toBe(4.5);
    // No estimate known (null, or a caller that passes none): what starting them all sets aside, said as that.
    expect(of(`${START}A budget of 96 USD covers it, and 128 USD covers the 3 stories still to start`, null).sentence).toBe(
      'There is not enough left in this episode’s budget to start “Prohibition in Chicago”. It needs to be at least $96 to start it, or $128 to start all 3 stories still to come.',
    );
    // One story more for the runtime starts a story's research too.
    const more = of('The episode\'s budget does not cover one story more, which the runtime needs: committing 16 USD would take the episode over its cap (79.2 of 88 USD committed). A budget of 96 USD covers it', null);
    expect(more.sentence).toBe('There is not enough left in this episode’s budget to start one more story, which the episode needs to be long enough. It needs to be at least $96 to start it.');
    expect(more.choices[0]!.aboutUsd).toBe(4.5);
    // Its figures are in the sentence: "Details" never shows the stored message ("16 USD", the story's key).
    for (const h of [three, more]) expect(h.details).toBeNull();
    clean(three);
  });

  it('the budget that is enough for the whole episode: the estimate, never under what is set aside, in whole dollars rounded up', () => {
    expect(wholeEpisodeBudgetUsd(177.42, 127.2)).toBe(178);
    expect(wholeEpisodeBudgetUsd(101, 127.2)).toBe(128);
    expect(wholeEpisodeBudgetUsd(null, 127.2)).toBe(128);
    expect(wholeEpisodeBudgetUsd(undefined, 96)).toBe(96);
    // Whole dollars already: not pushed up by a rounding error.
    expect(wholeEpisodeBudgetUsd(0.1 + 0.2 + 95.7, 0)).toBe(96);
  });

  it("a step short of its own part of the budget: what is short, by how much, and that “Go on” allows exactly the amount its choice names", () => {
    const grant = (message: string, label: string) => hold({ kind: 'budget', code: 'budget', message, choices: [{ action: 'CONTINUE', label }] });
    const ALLOW = (usd: string) => `“Go on” allows ${usd} more for this one step, out of the episode’s budget, and starts it.`;
    const PARTS = 'the money set aside for the presenter’s parts';
    // The presenter's lines (PRODUCING): the shortfall is the amount.
    const script = grant("Writing the frame's script for running order v1 (about $2.00) would take the frame's spend to $6.50, over its cap of $6.00 (its reserve and grants; $4.50 spent so far). Grant the frame more to write it", 'Grant the frame $0.50 and write it');
    expect(script).toEqual({
      sentence: `Writing the presenter’s lines costs about $2, which is $0.50 more than is left of ${PARTS}. ${ALLOW('$0.50')}`,
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: allow $0.50 more for this step', aboutUsd: 2 }],
    });
    const revision = grant("Revising the frame's script for K5's new script (about $2.10) would take the frame's spend to $7.00, over its cap of $6.00 (its reserve and grants; $4.90 spent so far). Grant the frame more to revise it", 'Grant the frame $1.00 and revise it');
    expect(revision.sentence).toBe(`Rewriting the presenter’s lines for the new script of “The Great Hanoi Rat Hunt” costs about $2.10, which is $1 more than is left of ${PARTS}. ${ALLOW('$1')}`);
    // Their render: its price is a ceiling, and the money is spent already.
    const render = grant('The frame has spent $6.10 of its $6.00 cap, so its render cannot start: grant the frame more to render it (it may spend up to $0.50 on its presenter pictures)', 'Grant the frame $0.60 and render it');
    expect(render.sentence).toBe(`Rendering the presenter’s parts may cost up to $0.50, and ${PARTS} is used up. ${ALLOW('$0.60')}`);
    expect(render.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: allow $0.60 more for this step', aboutUsd: 0.5 }]);
    // A story's script cut for the runtime: from that story's share.
    const tighten = grant(
      "K7's script is to be cut to 420 s for the runtime, and the story's budget does not cover it: Cutting K7's script and narrating it again (about $4.00) would take this video to $17.00, over its budget of $16.00 (the episode's cap per story; $13.00 spent so far). Grant the story more to cut it",
      'Grant the story $1.00 and cut it',
    );
    expect(tighten.sentence).toBe(
      `Shortening the script of “Prohibition in Chicago” so the episode is not too long, and recording its narration again costs about $4, which is $1 more than is left of that story’s share of the budget. ${ALLOW('$1')}`,
    );
    expect(tighten.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: allow $1 more for this step', aboutUsd: 4 }]);
    // The final check, the packaging and the Judge's look at the finished video are paid from the same money.
    const SHARED = `${PARTS}, which pays for this step too`;
    expect(grant('QA could not make the vision review of cut v1 in full: the review was held to $0.20 of up to $1.00', 'Grant the frame $0.80 and run QA again').sentence).toBe(`The final check of the video needs more than is left of ${SHARED}. ${ALLOW('$0.80')}`);
    expect(grant("Packaging the episode (about $0.75) would take this video to $6.60, over its budget of $6.00 (the frame's reserve and its grants; $5.85 spent so far): cut v1 is not packaged", 'Grant the frame $0.60 and package it').sentence).toBe(
      `Packaging the video (its titles and thumbnails) costs about $0.75, which is $0.60 more than is left of ${SHARED}. ${ALLOW('$0.60')}`,
    );
    expect(
      grant("The Judge's final review of cut v1 does not fit the frame's budget: The Judge's call (about $0.15) would take this video to $6.05, over its budget of $6.00 (the episode's reserve for its frame, with its grants; $5.90 spent so far)", 'Grant the frame $0.15 and judge it again').sentence,
    ).toBe(`The Judge’s check of the finished video costs about $0.15, more than is left of ${SHARED}. ${ALLOW('$0.15')}`);
    // A step these words do not know: still what is short and what the tap allows.
    const other = grant('Something new does not fit', 'Grant the story $2.00 and do it');
    expect(other.sentence).toBe(`A step of this episode needs more than is left of that story’s share of the budget. ${ALLOW('$2')}`);
    expect(other.choices[0]).toMatchObject({ label: 'Go on: allow $2 more for this step', aboutUsd: 2 });
    // None of them is answered by raising the episode's budget: none offers "I have raised its budget".
    for (const h of [script, revision, render, tighten, other]) {
      expect(h.choices.map((c) => c.label)).not.toContain('Go on: I have raised its budget');
      expect(h.sentence).not.toMatch(/to start the next (?:story|step)|frame|\bcap\b|running order|\bv\d/);
      clean(h);
    }
  });

  it("the episode's budget has no room for the amount “Go on” was to allow, or for a fix: raise it, by how much, then go on", () => {
    const afford = hold({ kind: 'budget', code: 'budget', message: "The episode cannot afford to grant the frame $0.50 for writing the frame's script for running order v1: it has $87.60 committed of its $88.00 cap. Raise the episode's cap, then go on", choices: [{ action: 'CONTINUE', label: "Go on: the episode's cap is raised" }] });
    expect(afford).toEqual({
      sentence: 'There is not enough left in this episode’s budget to allow $0.50 more for one step. It needs to be at least $89.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: I have raised its budget', aboutUsd: null }],
    });
    // KI-984: a story made again as its owner asked: what for, and the finished video to keep instead.
    const goOn = { action: 'CONTINUE' as const, label: "Go on: the episode's cap is raised" };
    const asked = "The episode cannot afford to grant story K1 \"The Van\" $6.00 for its render again as its owner asked: it has $87.60 committed of its $88.00 cap. Raise the episode's cap, then go on";
    const again = hold({ kind: 'budget', code: 'budget', message: asked, choices: [goOn, { action: 'ACCEPT', label: "Keep K1's render as it is" }] });
    expect(again.sentence).toMatch(/^There is not enough left in this episode’s budget to make .+ again with your change\. It needs to be at least \$94\. Or keep the finished video as it is\.$/);
    expect(again.choices.map((c) => c.action)).toEqual(['CONTINUE', 'ACCEPT']);
    expect(again.choices[1]!.label).toMatch(/^Keep .+ as it is$/);
    const first = hold({ kind: 'budget', code: 'budget', message: asked, choices: [goOn, { action: 'ACCEPT', label: 'Keep it as it is: show me the finished story again' }] });
    expect(first.choices[1]!.label).toBe(OWNER_HOLD_WORDS.choice.keepAndShow);
    expect(hold({ kind: 'budget', code: 'budget', message: asked, choices: [goOn] }).sentence).not.toContain('keep');
    const fix = hold({ kind: 'budget', code: 'budget', message: "Cut v2 needs K5's pictures rendered again, which commits about $16.55: the episode has $80.00 committed of its $88.00 cap, so nothing is started. Raise the episode's cap, then go on", choices: [{ action: 'CONTINUE', label: 'Try the fix again: the episode can afford it now' }] });
    expect(fix.sentence).toBe('There is not enough left in this episode’s budget to fix the video. It needs to be at least $97.');
    expect(fix.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: I have raised its budget', aboutUsd: null }]);
    // A budget hold these words do not know (one written before a choice named its amount, a ceiling only a setting
    // changes): no cause is claimed, and "I have raised its budget" is not offered for what raising it does not answer.
    const old = hold({ kind: 'budget', code: 'budget', message: "Writing the frame's script for running order v1 (about $2.00) would take the frame's spend to $6.50, over its cap of $6.00 (its reserve and grants; $4.50 spent so far). Grant the frame more to write it", choices: [{ action: 'CONTINUE', label: "Go on: the frame's budget is raised" }] });
    expect(old).toEqual({ sentence: 'A step of this episode has not started, because of a limit on what it may spend.', details: null, choices: [{ action: 'CONTINUE', label: 'Go on', aboutUsd: null }] });
    for (const h of [afford, fix, old]) clean(h);
    // A limit on one step that no budget changes: what does change it, and never "I have raised its budget".
    const render = hold({ kind: 'budget', code: 'budget', message: "Story S2's render again for its fix (about $18.20) is over the most one render may cost ($15.00, the channel's or the platform's ceiling): a grant changes nothing. Raise that ceiling, or shorten the storyboard, then go on", choices: [{ action: 'CONTINUE', label: 'Go on: the ceiling is raised' }] });
    expect(render).toEqual({
      sentence: 'Rendering a story again for its fix costs about $18.20, more than the most one render may cost ($15). Shorten its storyboard or have that limit raised, then tap “Go on”.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on', aboutUsd: null }],
    });
    const check = hold({
      kind: 'budget',
      code: 'budget',
      message: "QA could not make the vision review of cut v1 in full: the review was held to $1.00. The frame can afford the review ($2.00 spent of its $6.00), so a grant changes nothing: the review's own ceiling ($1.00 a QA run) or the QA model's price has to change first",
      choices: [{ action: 'CONTINUE', label: "Run QA again: the review's ceiling or the model's price was changed (up to $1.00)" }, { action: 'PROCEED', label: 'Go to approval without it: I will watch the whole video myself' }],
    });
    // KI-937 (H3): trying again as it is changes nothing, so the way on that needs no limit raised is offered and said.
    expect(check.sentence).toBe(
      'The final check did not look at the pictures of the video: that look could not be kept within the most one check may cost ($1), and a bigger budget does not change that. Go to approval without it and watch the whole video yourself, or try the check again once that limit is raised.',
    );
    expect(check.choices).toEqual([
      { action: 'CONTINUE', label: 'Try the check again', aboutUsd: 1 },
      { action: 'PROCEED', label: 'Go to approval without it: I will watch the whole video myself', aboutUsd: null },
    ]);
    for (const h of [render, check]) clean(h);
  });

  it('KI-937: the final check without its look at the pictures: the owner may go to approval without it, whichever hold says so', () => {
    const WITHOUT = { action: 'PROCEED' as const, label: 'Go to approval without it: I will watch the whole video myself' };
    // The presenter's money is short of the look: the grant, and the way on without it (never "Make it with the stories it has").
    const short = hold({ kind: 'budget', code: 'budget', message: 'QA could not make the vision review of cut v1 in full: the review may cost up to $1.00 and the frame has $0.40 left', choices: [{ action: 'CONTINUE', label: 'Grant the frame $0.60 and run QA again' }, WITHOUT] });
    expect(short.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: allow $0.60 more for this step', aboutUsd: 0.6 }, { ...WITHOUT, aboutUsd: null }]);
    // M5a: the look kept failing: never "This episode has fewer stories than it needs".
    const reruns = hold({ kind: 'qa', code: 'rounds-exhausted', message: 'The vision review of cut v1 is still not complete after 3 runs of QA: the review did not answer', choices: [{ action: 'CONTINUE', label: 'Run QA once more (up to $1.00)' }, WITHOUT] });
    expect(reruns).toEqual({
      sentence: 'The final check could not finish its look at the pictures of the video, even after trying again. Try it once more, or go to approval without it and watch the whole video yourself.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Try the check once more', aboutUsd: 1 }, { ...WITHOUT, aboutUsd: null }],
    });
    for (const h of [short, reruns]) {
      clean(h);
      expect(`${h.sentence} ${h.choices.map((c) => c.label).join(' ')}`).not.toMatch(/QA|vision|Gate|stories/);
    }
  });

  it('KI-937 (M1): the Judge could not answer for the finished video: asking again says its price, and the owner may watch it instead', () => {
    const h = hold({
      kind: 'final',
      code: 'judge-unavailable',
      message: 'The Judge could not be asked for its final verdict on cut v1: ProviderError: 529 overloaded_error',
      choices: [{ action: 'CONTINUE', label: 'Ask the Judge again (about $0.15)' }, { action: 'PROCEED', label: "Take it to Gate 2: I'll watch it myself" }],
    });
    expect(h.sentence).toBe('The Judge could not answer, so the Judge has not checked the finished video. Ask again, or watch it yourself: nothing is published until you approve it.');
    expect(h.choices).toEqual([{ action: 'CONTINUE', label: 'Ask the Judge again', aboutUsd: 0.15 }, { action: 'PROCEED', label: 'I will watch it myself', aboutUsd: null }]);
    clean(h);
    expect(h.sentence).not.toMatch(/Gate|cut v/);
  });

  it("KI-937 (M5): the episode's settings are not its budget; the running time's choices say what they do", () => {
    const settings = hold({ kind: 'config', code: 'config', message: "The episode's settings cannot be read (targetMinutes: expected number): nothing is narrated until they are repaired", choices: [{ action: 'CONTINUE', label: 'Go on: the settings are repaired' }] });
    expect(settings.sentence).toBe('This episode’s settings could not be read, so it cannot go on until they are fixed.');
    expect(settings.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: it is fixed', aboutUsd: null }]);
    // A part of the studio that is not set up claims neither.
    const wiring = hold({ kind: 'config', code: 'config', message: 'The Director has no Judge to ask: the deployment is not wired for it', choices: [{ action: 'CONTINUE', label: 'Go on: it is wired' }] });
    expect(wiring.sentence).not.toMatch(/budget|settings/);
    const choices = [{ action: 'PROCEED' as const, label: 'Go on at 21.3 min' }, { action: 'CONTINUE' as const, label: 'I changed a story: measure again' }];
    const over = hold({ kind: 'runtime', code: 'runtime-window', message: "The stories' narration measures 21.3 min with the frame's planned parts, over the episode's 8 min–12 min, and the Director cannot cut more on its own", choices });
    expect(over).toMatchObject({
      sentence: 'This episode comes to about 21.3 min, longer than the 8 to 12 minutes set for it. Go on at that length, or change something and have it measured again.',
      choices: [{ action: 'PROCEED', label: 'Go on at 21.3 min', aboutUsd: null }, { action: 'CONTINUE', label: 'I changed something: measure it again', aboutUsd: null }],
    });
    const under = hold({ kind: 'runtime', code: 'runtime-window', message: "The stories' scripts are estimated at 5 min, under the episode's 8 min–12 min, and the Director cannot add more on its own", choices });
    expect(under.sentence).toBe('This episode comes to about 5 min, shorter than the 8 to 12 minutes set for it. Go on at that length, or change something and have it measured again.');
    for (const h of [settings, over, under]) clean(h);
    for (const h of [over, under]) expect(h.choices.map((c) => c.label).join(' ')).not.toMatch(/stories it has/);
  });

  it("KI-937 (H1, H2): the presenter's lines turned down, and a failed step of the presenter's tried again from here, each at its price", () => {
    const rejected = (notes: string) =>
      hold({ kind: 'config', code: 'frame-script-rejected', message: `The frame's script v2 for running order v1 was rejected (${notes}), and nothing was started since: it is written again only when the owner asks`, choices: [{ action: 'CONTINUE', label: 'Write them again (about $2.00)' }] });
    expect(rejected('with notes')).toEqual({
      sentence: 'The presenter’s lines were turned down, so the episode waits for new ones. “Write them again” has them written anew, with the notes left when they were turned down.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Write them again', aboutUsd: 2 }],
    });
    expect(rejected('no notes').sentence).toBe('The presenter’s lines were turned down, so the episode waits for new ones. “Write them again” has them written anew.');
    // A failed step: "Try that step again" with what it may spend (M6); where nothing can be tried from here, no price.
    const failed = hold({ kind: 'job-failed', code: 'job-failed', message: "The frame's narration failed: ProviderError: 529 overloaded_error", choices: [{ action: 'CONTINUE', label: 'Try it again (about $2.00)' }] });
    expect(failed).toMatchObject({ sentence: 'Recording the presenter’s lines stopped with an error.', choices: [{ action: 'CONTINUE', label: 'Try that step again', aboutUsd: 2 }] });
    const render = hold({ kind: 'job-failed', code: 'job-failed', message: 'The frame render of running order v1 failed: boom', choices: [{ action: 'CONTINUE', label: 'Render it again (up to $0.50)' }] });
    expect(render.choices).toEqual([{ action: 'CONTINUE', label: 'Try that step again', aboutUsd: 0.5 }]);
    const free = hold({ kind: 'job-failed', code: 'job-failed', message: 'The frame render of running order v1 failed: boom', choices: [{ action: 'CONTINUE', label: 'Render it again' }] });
    expect(free.choices).toEqual([{ action: 'CONTINUE', label: 'Try that step again', aboutUsd: null }]);
    const noJob = hold({ kind: 'job-failed', code: 'job-failed', message: "The frame's narration failed", choices: [{ action: 'CONTINUE', label: 'Go on: I tried it again on its page' }] });
    expect(noJob.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: I tried it again on the presenter’s page', aboutUsd: null }]);
    const check = hold({ kind: 'job-failed', code: 'job-failed', message: 'The QA of cut v1 finished without a report that can be read: the cut is not judged without it', choices: [{ action: 'CONTINUE', label: 'Run QA again (up to $1.00)' }] });
    expect(check).toMatchObject({ sentence: 'The final check of the video finished, but its result could not be read.', choices: [{ label: 'Try that step again', aboutUsd: 1 }] });
    const pack = hold({ kind: 'job-failed', code: 'job-failed', message: 'Cut v1 could not be packaged: 3 tries failed, and each may have paid for its call to the Packager. The last: boom', choices: [{ action: 'CONTINUE', label: 'Package it once more (about $0.75)' }] });
    expect(pack.choices).toEqual([{ action: 'CONTINUE', label: 'Try that step again', aboutUsd: 0.75 }]);
    // The retry that could not be made from here: where it is made, and that the episode then goes on by itself.
    const refused = hold({ kind: 'job-failed', code: 'frame-retry-refused', message: "The frame's narration could not be tried again from here: Job j1 is not FAILED", choices: [{ action: 'CONTINUE', label: 'Go on: I tried it again there' }] });
    expect(refused).toEqual({
      sentence: 'Recording the presenter’s lines stopped with an error, and it could not be tried again from here. Open the presenter’s page and tap “Retry” there: the episode goes on by itself once it runs again.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: I tried it again on the presenter’s page', aboutUsd: null }],
    });
    for (const h of [rejected('with notes'), rejected('no notes'), failed, render, free, noJob, check, pack, refused]) {
      clean(h);
      expect(`${h.sentence} ${h.details ?? ''} ${h.choices.map((c) => c.label).join(' ')}`).not.toMatch(/frame|QA|script v|order v|j1|FAILED/);
    }
  });

  it("KI-937: the presenter's failed step tried again, or pictures the channel does not have yet, short of the presenter's money: the amount “Go on” allows", () => {
    const retry = hold({
      kind: 'budget',
      code: 'budget',
      message: "Trying the frame's narration again (about $2.00) would take the frame's spend to $7.20, over its cap of $6.00 (its reserve and grants; $5.20 spent so far). Grant the frame more to try it again",
      choices: [{ action: 'CONTINUE', label: 'Grant the frame $1.20 and try it again' }],
    });
    expect(retry).toEqual({
      sentence: 'Recording the presenter’s lines costs about $2, which is $1.20 more than is left of the money set aside for the presenter’s parts. “Go on” allows $1.20 more for this one step, out of the episode’s budget, and starts it.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: allow $1.20 more for this step', aboutUsd: 2 }],
    });
    // M3: not used up, but short of what the pictures may cost: never "is used up".
    const pictures = hold({
      kind: 'budget',
      code: 'budget',
      message: 'The frame has spent $5.70 of its $6.00 cap, and its render may spend up to $0.50 on presenter pictures the channel does not have yet: grant the frame more to render it',
      choices: [{ action: 'CONTINUE', label: 'Grant the frame $0.20 and render it' }],
    });
    expect(pictures.sentence).toBe('Rendering the presenter’s parts may cost up to $0.50, which is $0.20 more than is left of the money set aside for the presenter’s parts. “Go on” allows $0.20 more for this one step, out of the episode’s budget, and starts it.');
    expect(pictures.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: allow $0.20 more for this step', aboutUsd: 0.5 }]);
    for (const h of [retry, pictures]) clean(h);
  });

  it('"Details" never shows the stored message as it was written: a story by its title, dollars, no codes; nothing where a code is left', () => {
    const details = (message: string, o: Partial<OwnerHoldInput> = {}) => hold({ kind: 'runtime', code: 'runtime-window', message, choices: [], ...o }).details;
    // The frame's runtime: plain already, but for "the frame".
    expect(details('With the frame narrated the episode measures 23.4 min, over its 15 min–21.5 min: dropping a story now means writing the frame again, which is your call')).toBe(
      'With the presenter’s parts narrated the episode measures 23.4 min, over its 15 min–21.5 min: dropping a story now means writing the presenter’s parts again, which is your call',
    );
    // A story's key (with or without its title after it), an amount in USD, a version of the order, a verdict's code, a status with its looks.
    expect(details('K3 "The Cobra Effect" would cost 16 USD more in running order v2 (ESCALATE), after waiting in PRODUCING (5 looks)')).toBe('“The Cobra Effect” would cost $16 more in the order of the stories, after waiting');
    expect(details('Story K5 runs long; standby K9 is not needed')).toBe('“The Great Hanoi Rat Hunt” runs long; a story is not needed');
    // What is left that reads as a code is not shown at all: a part's key, a status, a job, a page's address, JSON.
    for (const coded of ['S2 is not rendered', 'The story is at SCRIPT_APPROVED', 'its job stopped', 'decide on /projects/p-1/voice', 'it said {"error":1}', 'its Autopilot escalated it', 'maxCostUsd is too low', 'Gate 1 waits']) expect(details(coded), coded).toBeNull();
    // Nothing more than the sentence: no fold.
    expect(hold({ message: 'something odd' }).details).toBe('something odd');
    expect(hold({ kind: 'first-watch', code: 'first-watch', message: 'Story K5 "The Great Hanoi Rat Hunt" is finished and passed the Judge: watch it before the other stories are made', choices: [] }).details).toBeNull();
  });

  it('"Make the rest" says what its tap starts straight away (every other story\'s research) and what then runs by itself, from the caller\'s figures', () => {
    const input = { kind: 'first-watch' as const, code: 'first-watch', message: 'Story K5 "The Great Hanoi Rat Hunt" is finished and passed the Judge: watch it before the other stories are made', choices: [{ action: 'CONTINUE' as const, label: 'Make the rest: start the other stories' }, { action: 'CHANGE' as const, label: 'Fix this: render it again as I say' }], titles: TITLES };
    expect(ownerHold(input, { ...COSTS, restStories: 3, restLaterUsd: 3.9 }).choices).toEqual([
      { action: 'CONTINUE', label: 'Make the rest', aboutUsd: 13.5, laterUsd: 3.9 },
      { action: 'CHANGE', label: 'Fix this', aboutUsd: null },
    ]);
    // No figure it was not given: a caller without them (the Needs-you card), an episode of one story.
    expect(ownerHold(input, COSTS).choices[0]).toEqual({ action: 'CONTINUE', label: 'Make the rest', aboutUsd: null });
    expect(ownerHold(input, { ...COSTS, restStories: 0, restLaterUsd: 0 }).choices[0]).toEqual({ action: 'CONTINUE', label: 'Make the rest', aboutUsd: null });
    expect(ownerHold(input).choices[0]).toEqual({ action: 'CONTINUE', label: 'Make the rest', aboutUsd: null });
    // KI-1008: one story next instead: its own research alone, and what then runs by itself for it, where any of it does.
    const next = (nextLaterUsd: number | null) => ownerHold(input, { ...COSTS, restStories: 3, restLaterUsd: 3.9, nextLaterUsd }).choices[0]!.next;
    expect(next(0.35)).toEqual({ aboutUsd: 4.5, laterUsd: 0.35 });
    expect(next(null)).toEqual({ aboutUsd: 4.5 });
    // What that story is likely to cost in all, which is neither its first step nor its share.
    expect(ownerHold(input, { ...COSTS, restStories: 3, nextLaterUsd: null, nextTotalUsd: 31 }).choices[0]!.next).toEqual({ aboutUsd: 4.5, totalUsd: 31 });
    // Where the studio takes its other steps itself too, that is said instead of a price for them.
    const itself = { ...COSTS, restStories: 3, nextLaterUsd: null, nextRunsOn: true };
    expect(ownerHold(input, itself).choices[0]!.next).toEqual({ aboutUsd: 4.5, runsOn: true });
    expect(ownerHold(input, { ...COSTS, restStories: 0, nextLaterUsd: 0.35 }).choices[0]!.next).toBeUndefined();
    expect(ownerHold(input, { ...COSTS, restStories: 3, nextLaterUsd: 0.35 }).choices[1]!.next).toBeUndefined();
    // "Looks good" (the first stop) starts no research.
    expect(ownerHold({ ...input, kind: 'first-script', code: 'first-script', choices: [{ action: 'CONTINUE', label: 'Looks good' }] }, { ...COSTS, restStories: 3, restLaterUsd: 3.9 }).choices[0]).toEqual({ action: 'CONTINUE', label: 'Looks good', aboutUsd: null });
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
      // A cut that failed at its first assembly is not said to have been tried again; one given several assemblies is.
      [{ message: `Cut v1 of the episode could not be assembled (${FFMPEG}): a failed cut is never assembled again by itself` }, 'Assembling the video stopped with an error.'],
      [{ message: `Cut v1 of the episode could not be assembled (3 assembly jobs did not finish it; the last: ${FFMPEG}): a failed cut is never assembled again by itself` }, 'Assembling the video stopped with an error, even after trying again.'],
      [{ message: `Cut v2's fix could not be made (S1: the cold open's words): it failed 2 times, the last: ${FFMPEG}` }, 'Making the change you asked for stopped with an error, even after trying again.'],
      [{ message: `The QA of cut v1 failed (${FFMPEG}): the cut is not judged without it` }, 'The final check of the video stopped with an error.'],
      [{ message: 'The QA of cut v1 was stopped: the cut is not judged without it' }, 'The final check of the video was stopped before it finished.'],
      [{ message: `Cut v1 could not be packaged: 3 tries failed, and each may have paid for its call to the Packager. The last: ${ISSUES}` }, 'Packaging the video (its titles and thumbnails) stopped with an error, even after trying again.'],
      [{ message: `The frame's script for running order v1 failed: ${ISSUES}` }, 'Writing the presenter’s lines stopped with an error.'],
      [{ message: `The frame render of running order v1 failed: ${FFMPEG}` }, 'Rendering the presenter’s parts stopped with an error.'],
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
    // A hold that is not a failure keeps its reason in the details, in plain words: no status name, no count of looks.
    expect(hold({ kind: 'job-failed', code: 'stalled', message: 'The episode has waited 4 min in PRODUCING (6 looks) with nothing running and nothing changed: the frame render. Look at what it waits for', choices: [] }).details).toBe(
      'The episode has waited 4 min with nothing running and nothing changed: the presenter’s parts render. Look at what it waits for',
    );
  });

  it('an assembly that ran out of time or of disk space says so, in the words the assembly ended on, where any other failure is only named', () => {
    const of = (why: string) => hold({ kind: 'job-failed', code: 'job-failed', message: `Cut v2 of the episode could not be assembled (${why}): a failed cut is never assembled again by itself`, choices: [{ action: 'CONTINUE', label: 'Assemble it again' }] });
    // The Director keeps the assembly's last words without their full stop (assemblySaid), alone or after how many were tried.
    expect(of('Mixing the sound took more than 3 hours and was stopped').sentence).toBe('Mixing the sound took more than 3 hours and was stopped.');
    expect(of('3 assembly jobs did not finish it; the last: Encoding the video took more than 1.5 hours and was stopped').sentence).toBe('Encoding the video took more than 1.5 hours and was stopped.');
    expect(of('Joining the parts took more than 1 minute and was stopped').sentence).toBe('Joining the parts took more than 1 minute and was stopped.');
    expect(of('The server does not have enough free disk space to put this episode together: 3.2 GB free, about 12.0 GB needed').sentence).toBe(
      'The server does not have enough free disk space to put this episode together: 3.2 GB free, about 12.0 GB needed.',
    );
    // Its details are where the error is kept, as any failed step's.
    expect(of('Mixing the sound took more than 3 hours and was stopped').details).toBe('What the error said is kept with the episode’s record, for whoever looks into it.');
    // Any other failure keeps the plain sentence: nothing of its error is shown.
    expect(of('ffmpeg exited with code 1: Conversion took more than expected').sentence).toBe('Assembling the video stopped with an error.');
    expect(of('its assembly failed').sentence).toBe('Assembling the video stopped with an error.');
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
    // Its stored reason names "Gate 1" and a schema error: nothing of it is shown.
    expect(h.details).toBeNull();
    expect(h.choices).toEqual([
      { action: 'KEEP_LOOKING', named: 1, label: 'Look again for “Diocletian\'s price edict, 301 AD”', aboutUsd: LOOK_AGAIN_ESTIMATE_USD },
      { action: 'DROP', named: 1, label: 'Drop “Diocletian\'s price edict, 301 AD”', aboutUsd: null },
      { action: 'SWAP', named: 1, candidateKey: 'K7', label: 'Use “Prohibition in Chicago” instead of “Diocletian\'s price edict, 301 AD”', aboutUsd: null },
      { action: 'DROP', named: 2, label: 'Drop “The Cobra Effect in Delhi”', aboutUsd: null },
    ]);
    clean(h);
  });

  it("the pitch's own note (no choice), and a hold it does not know: said by its kind, its reason kept in plain words", () => {
    expect(hold({ kind: 'pitch', message: 'pitch: not enough distinct candidates' }).sentence).toBe('A note on these stories: they are less varied than usual. You can still pick them, or turn them down and pitch again.');
    expect(hold({ kind: 'pitch', message: 'pitch: the topic you asked for ("Fixes that backfired") repeats an episode denied 3 days ago' }).sentence).toBe(
      'A note on these stories: the topic you asked for (“Fixes that backfired”) is close to another episode’s, open or turned down lately.',
    );
    const unknown = hold({ kind: 'runtime', code: 'too-long', message: 'K3 runs 14 min over the RUNTIME window', choices: [{ action: 'CONTINUE', label: 'Go on: I trimmed K3' }] });
    expect(unknown).toEqual({
      sentence: 'This episode is longer or shorter than the channel allows. It is about “The Cobra Effect”.',
      details: '“The Cobra Effect” runs 14 min over the RUNTIME window',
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
  const stop = (code: 'first-script' | 'first-watch' | 'first-refused', message: string, lastFix?: string | null) =>
    ownerHold({ lastFix, kind: code === 'first-refused' ? 'config' : code, code, message, choices: code === 'first-refused' ? [{ action: 'CONTINUE', label: 'Go on' }] : [{ action: 'CONTINUE', label: 'Go on' }, { action: 'CHANGE', label: 'Change it' }], titles: T }, COSTS);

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

  it('says at the second stop that a change came to nothing, and the video can still be kept (KI-968)', () => {
    const watch = (why: string, lastFix?: string | null) =>
      stop(
        'first-watch',
        'Story K1 "The Cobra Effect" is finished: watch it before the other stories are made. ' +
          `The fix asked for on it was not made (${why}), so this render is still the one to keep. ` +
          '"Make the rest" keeps this render as story 1. The Judge only advised on it (PASS): It holds (test).',
        lastFix,
      );
    const failed = watch('its new render failed');
    expect(failed.sentence).toBe('Making “The Cobra Effect” again with your change did not finish. The finished video is still here: keep it and go on to the next story. To go on with the same change, open its Animation page and tap “Retry” on the failed render: that goes on from what is already paid for, unless the studio was updated since (then its planning is paid again). “Fix this” starts a new render, and pays for its planning again.');
    const unmade = watch('nothing was rendered');
    expect(unmade.sentence).toBe('No new video of “The Cobra Effect” was made with your change. The finished video is still here: keep it and go on to the next story, or ask for the change again with “Fix this” (your words are still in its box).');
    for (const h of [failed, unmade]) {
      expect(h.choices.map((c) => c.label)).toEqual(['Make the rest', 'Fix this']);
      clean(h);
    }
    // KI-1008: said of the story made after the first as well, whose own first sentence names no "first story".
    const second = stop('first-watch', 'Story K1 "The Cobra Effect" is finished: watch it before the next story is made. "Make the rest" keeps this render as story 2. The Judge only advised on it (PASS): It holds (test).');
    expect(second.sentence).toBe('Watch “The Cobra Effect”, finished. The next story starts when you say so.');
    clean(second);
    // The box starts with the owner's words, so the same change is not typed twice; none where none were read.
    const noteOf = (h: ReturnType<typeof stop>) => h.choices.map((c) => c.note);
    for (const why of ['its new render failed', 'nothing was rendered']) expect(noteOf(watch(why, ' Move the map to the side '))).toEqual([undefined, 'Move the map to the side']);
    for (const none of [undefined, null, '  ']) expect(noteOf(watch('nothing was rendered', none))).toEqual([undefined, undefined]);
    // A new video, whose fix was made, starts it empty.
    expect(noteOf(stop('first-watch', 'Story K1 "The Cobra Effect" is finished and passed the Judge: watch it before the other stories are made', 'Move the map'))).toEqual([undefined, undefined]);
  });

  it('says where to make a change it could not make', () => {
    const h = stop('first-refused', "Story K1's script cannot be changed from here: the script is not approved. Change it on the story's script page");
    expect(h.sentence).toBe('The change you asked for to the first story could not be made from here. Make it on the story’s own page; the first story comes back to you once the Judge passes it.');
    expect(h.choices.map((c) => c.label)).toEqual(['Go on: I made the change on the story’s page']);
    clean(h);
    // KI-968: a finished video that could not be rendered again is not lost: going on brings it back.
    const video = stop('first-refused', "Story K1 cannot be rendered again from here: the render (about $6.00) is over what the story may spend on it ($0.00). Fix it on the story's storyboard page and render it again there, or go on: the finished story comes back to you as it is");
    expect(video.sentence).toBe('The change you asked for to “The Cobra Effect” could not be made from here. The finished video is still here. Keep it as it is, and you are asked about it again with your words still in the box; or make the change on the story’s own page.');
    expect(video.choices.map((c) => c.label)).toEqual(['Keep it as it is: show me the finished story again']);
    clean(video);
  });
});

describe('ownerHold: the presenter’s lines held for the owner at L0 (L0-FRAME, KI-640)', () => {
  const frame = (code: 'frame-script' | 'frame-voice' | 'frame-voice-review', message: string) => ownerHold({ kind: 'frame', code, message, choices: [], titles: TITLES }, COSTS);

  it('says which step waits and on which of the presenter’s pages it is done, with nothing to choose here', () => {
    const script = frame('frame-script', "The frame's script v1 for running order v1 is written and waits for the owner's approval (at L0 nothing judges or approves it on its own): read the presenter's lines on /projects/f/script and approve them; the episode goes on by itself once they are approved");
    expect(script.sentence).toBe('The presenter’s lines are written and wait for your approval. Read them on the presenter’s script page and approve them: the episode goes on by itself once you have.');
    expect(script.choices).toEqual([]);
    const fix = frame('frame-script', "The frame's script v2 for running order v1 is written and waits for the owner's approval (at L0 nothing judges or approves it on its own): read the presenter's lines on /projects/f/script and approve them, once what its checks found is fixed; the episode goes on by itself once they are approved");
    // KI-974: it names the button that does it, as the page has it (script-fix.ts in the web app).
    expect(fix.sentence).toBe('The presenter’s lines are written, and their checks found something to fix. On the presenter’s script page, tap “Fix what the checks found”, or do what the page says if that button is not there. Then approve the new version: the episode goes on by itself once you have.');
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

describe('ownerHold: a finished story and what to fix on it, in the owner’s own words (KI-984)', () => {
  const MISSING = '19 drawings could not be made, so the video is without them: white van, police station, safe and 16 more.';
  const KEEP = { action: 'ACCEPT' as const, label: "Keep K3's render as it is" };
  const three = (note?: string) => [KEEP, { action: 'CHANGE' as const, label: 'Fix this: render K3 again as I say', ...(note ? { note } : {}) }, { action: 'CONTINUE' as const, label: 'I will re-plan K3 on its storyboard page' }];
  const advised = (missing: string, verdict = 'REJECT') =>
    hold({ kind: 'config', code: 'render-escalated', message: `Story K3 "The Cobra Effect" is rendered: keep it as the story in the episode, say what to fix, or re-plan it on its storyboard page and render it again. ${missing}The Judge only advised on it (${verdict}): Two props float.`, choices: three() });

  it('three choices, each saying what it does; the drawings the video is without only where some are missing', () => {
    const full = advised('');
    expect(full.sentence).toBe('“The Cobra Effect” is rendered, and the Judge found problems with it (its notes are on the story’s Animation page). Watch it, then keep it as the story in the episode, say what to fix and have it made again, or re-plan it on its storyboard page.');
    expect(full.choices.map((c) => [c.action, c.label, c.aboutUsd])).toEqual([
      ['ACCEPT', 'Keep “The Cobra Effect” as it is', null],
      ['CHANGE', 'Fix this', null],
      ['CONTINUE', 'I will re-plan it on its storyboard page', null],
    ]);
    const without = advised(`${MISSING} `);
    expect(without.sentence).toBe(`“The Cobra Effect” is rendered, and the Judge found problems with it (its notes are on the story’s Animation page). ${MISSING} Watch it, then keep it as the story in the episode, say what to fix and have it made again, or re-plan it on its storyboard page.`);
    expect(without.choices).toEqual(full.choices);
    for (const h of [full, without]) clean(h);
  });

  it('the Autopilot’s own escalation of a render says the faults, the drawings and the same three choices', () => {
    const h = hold({
      kind: 'config',
      code: 'render-escalated',
      message: `Story K3 "The Cobra Effect" waits for you at the finished render: its Autopilot escalated it (rounds-exhausted). ${MISSING} Judge would send it back again`,
      choices: three(),
    });
    expect(h.sentence).toContain(MISSING);
    expect(h.sentence).toMatch(/say what to fix and have it made again/);
    expect(h.choices.map((c) => c.label)).toEqual(['Keep “The Cobra Effect” as it is', 'Fix this', 'I will re-plan it on its storyboard page']);
    clean(h);
  });

  it('a render again that failed: the finished video is offered again, with the words still in the box', () => {
    const h = hold({
      kind: 'config',
      code: 'render-escalated',
      message: 'Story K3 "The Cobra Effect" has its finished render, and nobody kept it yet. The fix asked for on it was not made (its new render failed), so this render is still the one to keep.',
      choices: three('Move the map to the side.'),
    });
    expect(h.sentence).toMatch(/^Making “The Cobra Effect” again with your change did not finish\. The finished video is still here to keep\./);
    expect(h.choices.map((c) => [c.action, c.note])).toEqual([['ACCEPT', undefined], ['CHANGE', 'Move the map to the side.'], ['CONTINUE', undefined]]);
    clean(h);
  });

  it('a render again over the story’s share asks for the render’s price, never for what books it', () => {
    const over = (about: string, left: string, rise: string) =>
      hold({
        kind: 'budget',
        code: 'budget',
        message: `Story K3 "The Cobra Effect"'s render again for its fix (about $${about}) is over what the story has left ($${left})`,
        choices: [{ action: 'CONTINUE', label: `Grant the story $${rise} and render it again` }, KEEP],
      });
    const part = over('6.00', '1.50', '4.50');
    expect(part.sentence).toMatch(/costs about \$6, which is \$4\.50 more than is left of that story’s share of the budget\./);
    expect(part.choices).toEqual([
      { action: 'CONTINUE', label: 'Go on: allow $4.50 more for this step', aboutUsd: 6 },
      { action: 'ACCEPT', label: 'Keep “The Cobra Effect” as it is', aboutUsd: null },
    ]);
    // Far over its share (US$79 of US$16): short by 69 in the books, and what is asked for is the render.
    const gone = over('6.00', '0.00', '6.00');
    expect(gone.sentence).toMatch(/costs about \$6, and that story’s share of the budget is used up\. “Go on” allows \$6 more/);
    expect(gone.choices[0]).toEqual({ action: 'CONTINUE', label: 'Go on: allow $6 more for this step', aboutUsd: 6 });
    // The same with the most it may come to: that is what is asked for, beside the estimate.
    const partMost = over('6.00, at most $12.00', '1.50', '10.50');
    expect(partMost.sentence).toMatch(/costs about \$6\. With the pictures that have to be drawn again it can come to \$12, which is \$10\.50 more than is left of that story’s share of the budget\./);
    expect(partMost.choices[0]).toEqual({ action: 'CONTINUE', label: 'Go on: allow $10.50 more for this step', aboutUsd: 6 });
    const goneMost = over('6.00, at most $12.00', '0.00', '12.00');
    expect(goneMost.sentence).toMatch(/costs about \$6, or up to \$12 with the pictures that have to be drawn again, and that story’s share of the budget is used up\. “Go on” allows \$12 more/);
    expect(goneMost.choices[0]).toEqual({ action: 'CONTINUE', label: 'Go on: allow $12 more for this step', aboutUsd: 6 });
    for (const h of [part, gone, partMost, goneMost]) clean(h);
  });

  it('a render again that cannot be asked for now: why, a way to try again, and the finished video to keep', () => {
    const blocked = (keep: boolean) =>
      hold({ kind: 'config', code: 'render-blocked', message: 'Story K3 "The Cobra Effect" cannot be rendered again for its fix: The storyboard was changed since it was approved', choices: [{ action: 'CONTINUE', label: 'Go on: it can render now' }, ...(keep ? [KEEP] : [])] });
    expect(blocked(true).sentence).toBe('“The Cobra Effect” could not be rendered again for its fix: the storyboard was changed since it was approved. Try again once that is put right, or keep the finished video as it is.');
    expect(blocked(true).choices.map((c) => c.label)).toEqual(['Try that step again', 'Keep “The Cobra Effect” as it is']);
    // A story sent back from the finished episode has no video to go back to.
    expect(blocked(false).sentence).toMatch(/Try again once that is put right\.$/);
    expect(blocked(false).choices.map((c) => c.action)).toEqual(['CONTINUE']);
    const unpriced = hold({ kind: 'budget', code: 'budget', message: "Story K3 \"The Cobra Effect\"'s render again for its fix cannot be priced, so it is not started: a grant changes nothing until its storyboard can be priced", choices: [{ action: 'CONTINUE', label: 'Go on: it can be priced now' }, KEEP] });
    expect(unpriced.sentence).toMatch(/cannot be priced just now, so it is not started\./);
    expect(unpriced.choices.map((c) => c.aboutUsd)).toEqual([null, null]);
    for (const h of [blocked(true), blocked(false), unpriced]) clean(h);
  });

  it('a new video meant for the episode that was not made: the earlier one is one tap away', () => {
    const h = hold({
      kind: 'config',
      code: 'earlier-video',
      message: 'The new video of story K3 "The Cobra Effect" meant for the episode was not made: its render did not finish. The episode can go on with the earlier video of it',
      choices: [{ action: 'ACCEPT', label: "Go on with K3's earlier video" }],
    });
    expect(h.sentence).toMatch(/^The new video of “The Cobra Effect” was not made: its render did not finish\. The episode can go on with the earlier video\./);
    expect(h.choices).toEqual([{ action: 'ACCEPT', label: 'Go on with the earlier video', aboutUsd: null }]);
    clean(h);
  });

  it('the first story’s: what it is without beside "Watch it", and a budget hold that brings it back as it is', () => {
    const first = { K3: 'The Cobra Effect' };
    const watch = (missing: string) => ownerHold({ kind: 'first-watch', code: 'first-watch', message: `Story K3 "The Cobra Effect" is finished and passed the Judge: watch it before the other stories are made.${missing}`, choices: [{ action: 'CONTINUE', label: 'Make the rest' }, { action: 'CHANGE', label: 'Fix this' }], titles: first }, COSTS);
    expect(watch('').sentence).toBe('Watch “The Cobra Effect”, the first story, finished. The other stories start when you say so.');
    expect(watch(` ${MISSING}`).sentence).toBe(`Watch “The Cobra Effect”, the first story, finished. The other stories start when you say so. ${MISSING}`);
    const money = hold({
      kind: 'budget',
      code: 'budget',
      message: 'Story K3 "The Cobra Effect"\'s render again for its fix (about $6.00) is over what the story has left ($0.00)',
      choices: [{ action: 'CONTINUE', label: 'Grant the story $6.00 and render it again' }, { action: 'ACCEPT', label: 'Keep it as it is: show me the finished story again' }],
    });
    expect(money.choices.map((c) => [c.label, c.aboutUsd])).toEqual([['Go on: allow $6 more for this step', 6], ['Keep it as it is: show me the finished story again', null]]);
    clean(money);
  });
});
