import { describe, expect, it } from 'vitest';
import { PROJECT_STATUSES, type ProjectStatus } from './enums.ts';
import { serviceAwayError, serviceAwayWords } from './episode-progress.ts';
import {
  JOURNEY_STEPS,
  JOURNEY_STOPS,
  JOURNEY_WORDS,
  STEP_JOURNEY,
  aboutLeft,
  deriveEpisodeJourney,
  deriveJourney,
  episodeOutSentence,
  journeySpan,
  sharedTrouble,
  storiesNamed,
  storiesWords,
  type EpisodeJourneyInput,
  type Journey,
  type JourneyStop,
} from './journey.ts';
import { ANIMATING_STORY_2, LEFT_100_MIN, WRITING_2_AND_3, episode, order, picks, story } from './journey.fixtures.ts';
import { PRODUCTION_STEPS, STATUS_STEP, WAITING_CODES, deriveProgress, type FilmSnapshot, type ProductionProgress, type ProgressContext } from './production-progress.ts';
import { CTX, SCENARIOS, ago, approvedFilm, film, happyPath, job, publication, render, verdict } from './production-progress.fixtures.ts';

const progress = (snapshot: FilmSnapshot, ctx: Partial<ProgressContext> = {}): ProductionProgress => deriveProgress(snapshot, { ...CTX, ...ctx });
const journey = (snapshot: FilmSnapshot, ctx: Partial<ProgressContext> = {}): Journey => deriveJourney(progress(snapshot, ctx));
const states = (j: Journey) => Object.fromEntries(j.stops.map((s) => [s.stop, s.state]));
/** The stops that are neither done nor not yet: where it stands. */
const open = (j: Journey) => j.stops.filter((s) => s.state !== 'DONE' && s.state !== 'TODO').map((s) => s.stop);
/** Words a phone screen must never show: a placeholder left unfilled, an enum or a code. */
const plain = (text: string) => !/[{}]/.test(text) && !/\b[A-Z]{2,}_[A-Z_]+\b/.test(text) && !/\b(undefined|null|NaN)\b/.test(text);

describe('the six steps and Out', () => {
  it('lands every one of the sixteen entries in exactly one stop, in order, and leaves no stop empty', () => {
    expect(Object.keys(STEP_JOURNEY).sort()).toEqual([...PRODUCTION_STEPS].sort());
    for (const step of PRODUCTION_STEPS) expect(JOURNEY_STOPS, step).toContain(STEP_JOURNEY[step]);
    // A stop is a run of entries: the stop never goes back as the entries go on.
    const at = PRODUCTION_STEPS.map((step) => JOURNEY_STOPS.indexOf(STEP_JOURNEY[step]));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(new Set(at).size).toBe(JOURNEY_STOPS.length);
    expect(JOURNEY_STEPS).toEqual(['STORIES', 'RESEARCH', 'WRITING', 'VOICE', 'PICTURES', 'FINISH']);
    expect(JOURNEY_STOPS.at(-1)).toBe('OUT');
    expect(PRODUCTION_STEPS.filter((s) => STEP_JOURNEY[s] === 'OUT')).toEqual(['PUBLISH']);
  });

  it('has a sentence for every answer of the progress model', () => {
    for (const code of WAITING_CODES) expect(JOURNEY_WORDS.now[code], code).toBeTruthy();
  });
});

/** Where a film at each status stands among the stops (the status path the mock stages walk included). */
const FILM_STOP: Readonly<Record<Exclude<ProjectStatus, 'FAILED'>, JourneyStop>> = {
  IDEA: 'RESEARCH',
  RESEARCHING: 'RESEARCH',
  RESEARCH_REVIEW: 'RESEARCH',
  RESEARCH_COMPLETE: 'WRITING',
  STORY_MINING: 'WRITING',
  STORY_SELECTION: 'WRITING',
  STORY_ARCHITECTING: 'WRITING',
  STORY_REVIEW: 'WRITING',
  STORY_APPROVED: 'WRITING',
  SCRIPT_DRAFT: 'WRITING',
  SCRIPT_REVIEW: 'WRITING',
  SCRIPT_APPROVED: 'VOICE',
  VOICE_GENERATING: 'VOICE',
  VOICE_REVIEW: 'VOICE',
  VOICE_COMPLETE: 'PICTURES',
  VISUAL_PLANNING: 'PICTURES',
  STORYBOARD_REVIEW: 'PICTURES',
  STORYBOARD_APPROVED: 'PICTURES',
  VISUAL_GENERATING: 'PICTURES',
  VISUAL_REVIEW: 'PICTURES',
  EDITING: 'PICTURES',
  RENDERING: 'PICTURES',
  QA: 'FINISH',
  APPROVED: 'OUT',
  PUBLISHED: 'OUT',
};

describe('a film', () => {
  it('stands at one stop for every status, at L0 and at L1, and says so in plain words', () => {
    const statuses = PROJECT_STATUSES.filter((s): s is Exclude<ProjectStatus, 'FAILED'> => s !== 'FAILED');
    expect(Object.keys(FILM_STOP).sort()).toEqual([...statuses].sort());
    for (const level of ['L0', 'L1'] as const) {
      for (const status of statuses) {
        const j = journey(film(status, { level, narration: { runs: 1, whole: true } }));
        expect(j.stop, `${level} ${status}`).toBe(FILM_STOP[status]);
        expect(j.stop, `${level} ${status}`).toBe(STEP_JOURNEY[STATUS_STEP[status]]);
        if (status === 'PUBLISHED') expect(open(j)).toEqual([]);
        else expect(open(j), `${level} ${status}`).toEqual([j.stop]);
        // Everything before it is done; nothing after it has started.
        const at = JOURNEY_STOPS.indexOf(j.stop);
        for (const [i, s] of j.stops.entries()) if (i > at) expect(s.state, `${level} ${status} ${s.stop}`).toBe('TODO');
        expect(j.lanes).toHaveLength(1);
        expect(j.lanes[0]!.cells.map((c) => c.step)).toEqual([...JOURNEY_STEPS]);
        expect(plain(j.now.sentence), j.now.sentence).toBe(true);
        expect(j.what).toBe('film');
      }
    }
  });

  it('stands where it failed', () => {
    for (const from of PROJECT_STATUSES.filter((s) => s !== 'FAILED' && s !== 'PUBLISHED' && s !== 'APPROVED')) {
      const j = journey(film('FAILED', { failedFrom: from }));
      expect(open(j), from).toEqual([j.stop]);
      expect(j.stops.find((s) => s.stop === j.stop)!.state, from).toBe('FAILED');
      expect(j.now.tone).toBe('FAILED');
      expect(j.badge).toBe('Failed');
    }
  });

  it('gives every scenario of the progress model one stop, the right state and a plain sentence', () => {
    for (const [name, s] of Object.entries(SCENARIOS)) {
      const p = progress(s.snapshot, s.ctx);
      const j = deriveJourney(p);
      expect(j.stop, name).toBe(STEP_JOURNEY[p.step]);
      expect(open(j).length, name).toBeLessThanOrEqual(1);
      if (!p.finished) expect(open(j), name).toEqual([j.stop]);
      for (const text of [j.now.text, j.now.sentence, j.now.more ?? '', j.badge, j.lanes[0]!.word]) expect(plain(text), `${name}: ${text}`).toBe(true);
      const state = j.stops.find((x) => x.stop === j.stop)!.state;
      if (s.expect.who === 'FAILURE' || s.expect.who === 'STALLED') expect(state, name).toBe('FAILED');
      if (s.expect.who === 'WORKER' || s.expect.who === 'QUEUE' || s.expect.who === 'JUDGE' || s.expect.who === 'AUTOPILOT') expect(state, name).toBe('NOW');
      if (s.expect.who === 'OWNER' && s.expect.code !== 'CHANNEL_PAUSED') expect(state, name).toBe('YOU');
      for (const x of j.stops) {
        expect(x.percent, name).toBeGreaterThanOrEqual(0);
        expect(x.percent, name).toBeLessThanOrEqual(x.state === 'DONE' ? 100 : 99);
      }
    }
  });

  it('walks the stops in order from the idea to published, never going back', () => {
    for (const level of ['L0', 'L1', null] as const) {
      let last = 0;
      for (const { name, snapshot } of happyPath(level)) {
        const j = journey(snapshot);
        const at = JOURNEY_STOPS.indexOf(j.stop);
        expect(at, `${level} ${name}`).toBeGreaterThanOrEqual(last);
        last = at;
      }
      expect(last).toBe(JOURNEY_STOPS.indexOf('OUT'));
    }
  });

  it('says what the machine is doing, with "about" the time left, or nothing', () => {
    const running = journey(approvedFilm({ render: render('RUNNING', { startedAt: ago(30) }), active: [job('ANIMATION_RENDER', 'RUNNING', { startedAt: ago(30), note: { message: 'Rendering: 60% (2166/3384 frames)', at: ago(0.5), step: 'render', fraction: 0.6 } })] }));
    expect(running.stop).toBe('PICTURES');
    expect(states(running)).toEqual({ STORIES: 'DONE', RESEARCH: 'DONE', WRITING: 'DONE', VOICE: 'DONE', PICTURES: 'NOW', FINISH: 'TODO', OUT: 'TODO' });
    expect(running.now.text).toBe('Animating');
    expect(running.now.left).toMatch(/^about (\d+ h )?\d+ min left$/);
    expect(running.now.sentence).toBe(`Animating · ${running.now.left}`);
    expect(running.now.more).toBe(`${running.now.left![0]!.toUpperCase()}${running.now.left!.slice(1)}. Nothing needs you.`);
    expect(running.badge).toBe('Working');
    expect(running.lanes[0]!.word).toBe('animating');
    // The bar of the step it is on fills with the work done (the storyboard is done, the render 68% through).
    const pictures = running.stops.find((s) => s.stop === 'PICTURES')!;
    expect(pictures.percent).toBeGreaterThan(50);
    expect(pictures.percent).toBeLessThan(99);

    // The Judge at the script: by name, and the time left.
    const judged = journey(film('SCRIPT_REVIEW', { level: 'L1', since: 1 }));
    expect(judged.now.text).toBe('The Judge is reading the script');
    expect(judged.badge).toBe('The Judge');
    expect(judged.now.left).toMatch(/^about \d+ h( \d+ min)? left$/);

    // A job slower than usual: no time is said, it says so instead.
    const slow = journey(film('SCRIPT_DRAFT', { active: [job('SCRIPT', 'RUNNING', { startedAt: ago(25) })] }));
    expect(slow.now.text).toBe('Writing the script, slower than usual');
    expect(slow.now.left).toBeNull();
    expect(slow.now.sentence).toBe('Writing the script, slower than usual');
    expect(slow.now.more).toBe('It is taking longer than usual. Nothing needs you.');

    // No estimate: nothing about time.
    const p = progress(film('RESEARCHING', { active: [job('RESEARCH', 'RUNNING')] }));
    const none = deriveJourney({ ...p, timing: { ...p.timing, left: null } });
    expect(none.now.text).toBe('Researching');
    expect(none.now.left).toBeNull();
    expect(none.now.sentence).toBe('Researching');
    expect(none.now.more).toBe('Nothing needs you.');

    // A job of the Writing step says which one.
    expect(journey(film('STORY_MINING', { active: [job('STORY_MINING', 'RUNNING')] })).now.text).toBe('Finding the story in the research');
    // The queue.
    expect(journey(film('RESEARCHING', { level: 'L0', active: [job('RESEARCH', 'QUEUED', { createdAt: ago(0.2), runAfter: ago(0.2) })] })).now.text).toBe('The research starts next');
    expect(SCENARIOS['render queued behind two jobs'] && deriveJourney(progress(SCENARIOS['render queued behind two jobs']!.snapshot)).now.text).toBe('The animation starts after 2 other jobs');
    // A retry says which try.
    expect(deriveJourney(progress(SCENARIOS['failed once, retrying']!.snapshot)).now.text).toBe('Trying the script again (try 2 of 3)');
  });

  it('waits for you: what to do, and the work after it', () => {
    const gate = journey(film('SCRIPT_REVIEW', { level: 'L0' }));
    expect(gate.stop).toBe('WRITING');
    expect(states(gate)).toMatchObject({ RESEARCH: 'DONE', WRITING: 'YOU', VOICE: 'TODO' });
    expect(gate.now).toMatchObject({ tone: 'YOU', text: 'Waiting for you: approve the script', left: null, sentence: 'Waiting for you: approve the script' });
    expect(gate.now.more).toMatch(/^About \d+ h( \d+ min)? of work after that\.$/);
    expect(gate.badge).toBe('You');
    expect(gate.lanes[0]!.word).toBe('waits for you');

    expect(journey(film('IDEA', { level: 'L1' })).now.text).toBe('Waiting for you: start the research');
    expect(journey(film('STORY_SELECTION', { level: 'L0' })).now.text).toBe('Waiting for you: choose the stories to tell');

    // Finished and waiting for the owner to watch it.
    const ready = journey(approvedFilm({ fromIdea: true, render: render('SUCCEEDED', { judgement: verdict('PASS'), packagedAt: ago(8) }) }));
    expect(ready.stop).toBe('FINISH');
    expect(states(ready)).toEqual({ STORIES: 'DONE', RESEARCH: 'DONE', WRITING: 'DONE', VOICE: 'DONE', PICTURES: 'DONE', FINISH: 'YOU', OUT: 'TODO' });
    expect(ready.now.sentence).toBe('Finished: ready to watch');
    // Only the upload is left after it: too little to mention.
    expect(ready.now.more).toBeNull();
  });

  it('failed, stuck and held each have their own state and words', () => {
    const failed = journey(film('FAILED', { failedFrom: 'RESEARCHING', latest: [job('RESEARCH', 'FAILED', { attempts: 3, error: 'The research provider answered 503 three times' })] }));
    expect(states(failed)).toMatchObject({ STORIES: 'DONE', RESEARCH: 'FAILED', WRITING: 'TODO' });
    expect(failed.now).toMatchObject({ tone: 'FAILED', text: 'The research failed', left: null, more: 'Nothing moves until it is tried again.' });
    expect(failed.lanes[0]!.word).toBe('failed');

    const render_ = journey(approvedFilm({ render: render('FAILED') }));
    expect(render_.stop).toBe('PICTURES');
    expect(render_.now.text).toBe('The animation failed');

    const stuck = journey(film('SCRIPT_APPROVED', { level: 'L1', since: 10 }));
    expect(stuck.now).toMatchObject({ tone: 'FAILED', text: 'Stuck: nothing is moving', more: 'Nothing moves until it is nudged.' });
    expect(stuck.badge).toBe('Stuck');
    expect(stuck.lanes[0]!.word).toBe('stuck');

    const held = journey(film('RESEARCHING', { channelStatus: 'PAUSED', active: [job('RESEARCH', 'QUEUED', { createdAt: ago(6), runAfter: ago(6) })], queue: { ahead: [], running: 0 } }));
    expect(states(held)).toMatchObject({ RESEARCH: 'WAITING' });
    expect(held.now).toMatchObject({ tone: 'WAITING', text: 'On hold: Odd History is paused', more: 'It carries on when the channel is active again.' });
    expect(held.badge).toBe('On hold');
    expect(held.lanes[0]!.word).toBe('on hold');

    const archived = journey(film('SCRIPT_REVIEW', { level: 'L0', archived: true }));
    expect(archived.now).toMatchObject({ tone: 'ENDED', text: 'Archived' });
    expect(archived.badge).toBe('Archived');
  });

  it('goes out: approved, uploading, scheduled, published', () => {
    const packaged = (pub: ReturnType<typeof publication>) => approvedFilm({ fromIdea: true, render: render('SUCCEEDED', { judgement: verdict('PASS', 40), packagedAt: ago(38) }), publication: pub });
    const uploading = journey(packaged(publication('UPLOADING', { updatedAt: ago(1) })));
    expect(uploading.stop).toBe('OUT');
    expect(states(uploading)).toMatchObject({ FINISH: 'DONE', OUT: 'NOW' });
    expect(uploading.now.text).toBe('Uploading');
    expect(uploading.lanes[0]!.word).toBe('done');
    // KI-937: an upload that waits says what is true of every wait, never that the platform asked for it.
    const waiting = journey(packaged(publication('WAITING', { updatedAt: ago(1) })));
    expect(waiting.now.text).toBe('Publishing is not finished: tried again by itself');
    expect(waiting.now.text).not.toMatch(/platform|pause/);

    const scheduled = journey(packaged(publication('PUBLISHED', { publishAt: new Date(Date.parse(ago(0)) + 3_600_000).toISOString() })));
    expect(states(scheduled)).toMatchObject({ FINISH: 'DONE', OUT: 'WAITING' });
    expect(scheduled.badge).toBe('Scheduled');

    const out = journey(packaged(publication('PUBLISHED')));
    expect(open(out)).toEqual([]);
    expect(out.stops.every((s) => s.state === 'DONE' && s.percent === 100)).toBe(true);
    expect(out.now).toEqual({ tone: 'DONE', text: 'Out: published', left: null, sentence: 'Out: published', more: null });
    expect(out.badge).toBe('Out');
  });
});

describe('an episode', () => {
  it('animating story 2 of 3: one lane per story, its own steps, the time left', () => {
    const j = deriveEpisodeJourney(ANIMATING_STORY_2);
    expect(j.kind).toBe('EPISODE');
    expect(j.what).toBe('pilot · 3 stories');
    expect(j.stop).toBe('PICTURES');
    expect(states(j)).toEqual({ STORIES: 'DONE', RESEARCH: 'DONE', WRITING: 'DONE', VOICE: 'DONE', PICTURES: 'NOW', FINISH: 'TODO', OUT: 'TODO' });
    expect(j.stops.find((s) => s.stop === 'PICTURES')!.count).toEqual({ done: 1, total: 3 });
    expect(j.stops.find((s) => s.stop === 'VOICE')!.count).toEqual({ done: 3, total: 3 });
    expect(j.now).toEqual({ tone: 'NOW', text: 'Animating “Rome\'s prices”', left: 'about 1 h 40 min left', sentence: 'Animating “Rome\'s prices” · about 1 h 40 min left', more: 'About 1 h 40 min left. Nothing needs you.' });
    expect(j.badge).toBe('Working');
    expect(j.lanes.map((l) => [l.n, l.title, l.era, l.word])).toEqual([
      [1, "Hanoi's rats", '1902', 'done'],
      [2, "Rome's prices", '301 AD', 'animating'],
      [3, 'Clipped coins', '1620s', 'waits its turn'],
    ]);
    expect(j.lanes.map((l) => l.cells.map((c) => c.state))).toEqual([
      ['DONE', 'DONE', 'DONE', 'DONE', 'DONE', 'TODO'],
      ['DONE', 'DONE', 'DONE', 'DONE', 'NOW', 'TODO'],
      ['DONE', 'DONE', 'DONE', 'DONE', 'WAITING', 'TODO'],
    ]);
  });

  it('three stories at different steps of writing', () => {
    const j = deriveEpisodeJourney(WRITING_2_AND_3);
    expect(j.stop).toBe('WRITING');
    expect(j.now.sentence).toBe('Writing 2 of 3 stories · about 10 min left');
    expect(j.lanes.map((l) => l.word)).toEqual(['waits its turn', 'being written', 'being written']);
    expect(j.lanes[0]!.cells.map((c) => c.state)).toEqual(['DONE', 'DONE', 'DONE', 'WAITING', 'TODO', 'TODO']);
    expect(j.stops.find((s) => s.stop === 'WRITING')!.count).toEqual({ done: 1, total: 3 });

    const one = deriveEpisodeJourney(episode('SCRIPTING', { stories: [story(1, 'SCRIPT_APPROVED'), story(2, 'SCRIPT_DRAFT', { working: true }), story(3, 'SCRIPT_APPROVED')] }));
    expect(one.now.sentence).toBe("Writing “Rome's prices”");
    expect(one.now.more).toBe('Nothing needs you.');
    const all = deriveEpisodeJourney(episode('COMMISSIONING', { candidates: picks('RESEARCHING'), stories: [1, 2, 3].map((n) => story(n, 'RESEARCHING', { working: true })) }));
    expect(all.now.sentence).toBe('Researching all 3 stories');
  });

  it('waiting for you, singular and plural, and what goes on meanwhile', () => {
    const voice = (you: number[]) =>
      deriveEpisodeJourney(episode('NARRATING', { stories: [1, 2, 3].map((n) => (you.includes(n) ? story(n, 'SCRIPT_APPROVED', { waitsForYou: true }) : story(n, 'VOICE_GENERATING', { working: true }))) }));
    const two = voice([2, 3]);
    expect(two.stop).toBe('VOICE');
    expect(states(two)).toMatchObject({ VOICE: 'YOU' });
    expect(two.now).toMatchObject({ tone: 'YOU', text: '2 of 3 stories wait for you', left: null, more: "“Hanoi's rats” goes on." });
    expect(two.lanes.map((l) => l.word)).toEqual(['being voiced', 'waits for you', 'waits for you']);
    expect(voice([2]).now).toMatchObject({ text: "“Rome's prices” waits for you", more: '2 of 3 stories go on.' });
    expect(voice([1, 2, 3]).now).toMatchObject({ text: 'All 3 stories wait for you', more: null });

    expect(deriveEpisodeJourney(episode('PITCHED', { candidates: picks('PITCHED') }))).toMatchObject({ stop: 'STORIES', lanes: [], now: { tone: 'YOU', sentence: 'Waiting for you: approve the stories' } });
    const ready = deriveEpisodeJourney(episode('AWAITING_APPROVAL', { stories: [1, 2, 3].map((n) => story(n, 'STORYBOARD_APPROVED')), segments: order('RENDERED', 'RENDERED', 'RENDERED') }));
    expect(ready.now.sentence).toBe('Finished: ready to watch');
    expect(states(ready)).toEqual({ STORIES: 'DONE', RESEARCH: 'DONE', WRITING: 'DONE', VOICE: 'DONE', PICTURES: 'DONE', FINISH: 'YOU', OUT: 'TODO' });
    expect(ready.lanes.every((l) => l.word === 'done' && l.cells[5]!.state === 'YOU')).toBe(true);
  });

  it('failed and held', () => {
    const failed = deriveEpisodeJourney(episode('PRODUCING', { stories: [1, 2, 3].map((n) => story(n, 'STORYBOARD_APPROVED', { working: n === 3 })), segments: order('RENDERED', 'FAILED', 'PLANNED'), left: LEFT_100_MIN }));
    expect(failed.now).toMatchObject({ tone: 'FAILED', text: "“Rome's prices” failed", left: null, more: '“Clipped coins” goes on.' });
    expect(failed.lanes.map((l) => l.word)).toEqual(['done', 'failed', 'animating']);
    expect(states(failed)).toMatchObject({ PICTURES: 'FAILED' });

    const researchFailed = deriveEpisodeJourney(episode('COMMISSIONING', { stories: [story(1, 'FAILED', { failedFromStatus: 'RESEARCHING' }), story(2, 'RESEARCH_REVIEW'), story(3, 'RESEARCHING', { working: true })] }));
    expect(researchFailed.lanes.map((l) => [l.word, l.cells[1]!.state])).toEqual([
      ['failed', 'FAILED'],
      ['research check', 'NOW'],
      ['researching', 'NOW'],
    ]);
    expect(researchFailed.now.text).toBe("“Hanoi's rats” failed");
    // Tried again: its job waits to run (or runs), so it has not failed.
    const retried = deriveEpisodeJourney(episode('COMMISSIONING', { stories: [story(1, 'FAILED', { failedFromStatus: 'RESEARCHING', queued: true }), story(2, 'FAILED', { failedFromStatus: 'RESEARCHING' }), story(3, 'FAILED', { failedFromStatus: 'RESEARCHING', working: true })] }));
    expect(retried.lanes.map((l) => [l.word, l.cells[1]!.state])).toEqual([
      ['waits its turn', 'WAITING'],
      ['failed', 'FAILED'],
      ['researching', 'NOW'],
    ]);
    expect(retried.now.text).toBe("“Rome's prices” failed");

    const held = deriveEpisodeJourney({ ...ANIMATING_STORY_2, episode: { ...ANIMATING_STORY_2.episode, hold: { reason: 'Over the cap by about $4', at: ago(3) } } });
    expect(held.now).toMatchObject({ tone: 'YOU', text: 'Waiting for you: it is on hold', left: null, more: 'Nothing moves until you answer.' });
    expect(states(held)).toMatchObject({ PICTURES: 'YOU' });
    expect(held.badge).toBe('You');

    // "Make one story first" (PILOT-SAFE-1): its two stops say which, and by its title (KI-993).
    const stop = (reason: string, title: string | null = 'The Cobra Effect') =>
      deriveEpisodeJourney({ ...ANIMATING_STORY_2, episode: { ...ANIMATING_STORY_2.episode, hold: { reason, at: ago(1) }, firstStory: { stage: 'READ', projectId: null, title, restStartedAt: null } } }).now;
    expect(stop('first-script: Story K1 "The Cobra Effect"\'s script v1 passed the Judge').text).toBe('Waiting for you: read the script of “The Cobra Effect”');
    expect(stop('first-watch: Story K1 "The Cobra Effect" is finished').text).toBe('Waiting for you: watch “The Cobra Effect”');
    expect(stop('first-watch: Story K1 is finished', null).text).toBe('Waiting for you: watch the first story');
    expect(stop('first-watch: Story K1 "The Cobra Effect" is finished').tone).toBe('YOU');
    // KI-1008: so does the stop of each story made on its own after it, which is "story 2" while it has no title.
    const second = { stage: 'WATCH' as const, projectId: 'p2', restStartedAt: null, n: 2 };
    const reason = 'first-watch: Story K3 "The Heist" is finished';
    const watched = (title: string | null) =>
      deriveEpisodeJourney({ ...ANIMATING_STORY_2, episode: { ...ANIMATING_STORY_2.episode, hold: { reason, at: ago(1) }, firstStory: { ...second, title } } }).now.text;
    expect(watched('The Heist')).toBe('Waiting for you: watch “The Heist”');
    expect(watched(null)).toBe('Waiting for you: watch story 2');
    // L0-FRAME (KI-640): the presenter's lines wait for the owner's step on the presenter's page (nothing to answer here).
    expect(stop("frame: The frame's script v1 for running order v1 is written and waits for the owner's approval")).toMatchObject({ tone: 'YOU', text: 'Waiting for you: the presenter’s lines', more: 'It goes on by itself once you have done it on the presenter’s page.' });
  });

  it('its own steps: the order, the cut, out, and an end', () => {
    const own = (status: Parameters<typeof episode>[0]) => deriveEpisodeJourney(episode(status, { stories: [1, 2, 3].map((n) => story(n, 'STORYBOARD_APPROVED')), segments: order('RENDERED', 'RENDERED', 'RENDERED') }));
    expect(own('ORDERING').now.text).toBe('Putting the stories in order');
    expect(own('ASSEMBLING')).toMatchObject({ stop: 'FINISH', now: { tone: 'NOW', text: 'Putting the video together' } });
    expect(own('QA')).toMatchObject({ badge: 'The Judge', now: { text: 'The Judge is watching the video' } });
    expect(own('APPROVED')).toMatchObject({ stop: 'OUT', now: { text: 'Approved: going out' } });
    const out = own('PUBLISHED');
    expect(out.stops.every((s) => s.state === 'DONE')).toBe(true);
    expect(out.now.sentence).toBe('Out: published');
    expect(own('REJECTED').now).toMatchObject({ tone: 'ENDED', text: 'Not going out: you turned it down' });
    expect(deriveEpisodeJourney(episode('DENIED', { candidates: picks('PITCHED') })).now).toMatchObject({ tone: 'ENDED', text: 'Not made: you turned the stories down' });
    expect(deriveEpisodeJourney(episode('PITCHING', { candidates: [] })).now).toMatchObject({ tone: 'NOW', text: 'Finding stories' });
  });

  it('with what is actually moving: working only while something works; a queued job waits to start; a step nothing does waits', () => {
    const quiet = { running: false, queued: false, fresh: false };
    const at = (status: Parameters<typeof episode>[0], activity: EpisodeJourneyInput['activity'], o: Parameters<typeof episode>[1] = {}) =>
      deriveEpisodeJourney({ ...episode(status, { stories: [1, 2, 3].map((n) => story(n, 'SCRIPT_APPROVED')), ...o }), activity });
    // The order is not built yet: nothing claims it is being done, nor that nothing needs the owner.
    const ordering = at('ORDERING', quiet);
    expect(ordering.now).toEqual({ tone: 'WAITING', text: 'Waiting: the next step is not running yet', left: null, sentence: 'Waiting: the next step is not running yet', more: null });
    expect(ordering.badge).toBe('Waiting');
    expect(states(ordering)).toMatchObject({ WRITING: 'WAITING' });
    // Just reached: the next look may be starting it.
    expect(at('ORDERING', { ...quiet, fresh: true }).now).toMatchObject({ tone: 'NOW', text: 'Getting the next step ready' });
    expect(at('ASSEMBLING', { ...quiet, running: true }).now).toMatchObject({ tone: 'NOW', text: 'Putting the video together' });
    // KI-519: approved and uploaded, before the Director marks it published: out, not "getting the next step ready".
    expect(at('APPROVED', { ...quiet, fresh: true }).now).toMatchObject({ tone: 'NOW', text: 'Getting the next step ready' });
    const t0 = new Date('2026-12-06T02:19:51Z');
    const out = episodeOutSentence({ status: 'PUBLISHED', privacy: 'private', publishAt: null }, t0);
    expect(out).toBe('Out on YouTube, private');
    const uploaded = at('APPROVED', { ...quiet, fresh: true, out });
    expect(uploaded.now).toMatchObject({ tone: 'DONE', text: 'Out on YouTube, private', more: null });
    expect(uploaded.stops.find((s) => s.stop === 'OUT')!.state).toBe('DONE');
    expect(episodeOutSentence({ status: 'PUBLISHED', privacy: 'public', publishAt: new Date(t0.getTime() + 86_400_000) }, t0)).toBe('Uploaded: it goes public at the set time');
    expect(episodeOutSentence({ status: 'PUBLISHED', privacy: 'public', publishAt: new Date(t0.getTime() - 1) }, t0)).toBe('Out on YouTube, public');
    expect(episodeOutSentence({ status: 'UPLOADING', privacy: 'private', publishAt: null }, t0)).toBeNull();
    expect(episodeOutSentence(null, t0)).toBeNull();
    // KI-976: until it is out, the upload says where it is, in the words of the episode's page; a failed one says so.
    const upload = (status: 'SCHEDULED' | 'UPLOADING' | 'WAITING' | 'FAILED', sentence: string, detail: string | null = null) => at('APPROVED', { ...quiet, upload: { status, sentence, detail, at: t0.toISOString() } });
    const failed = upload('FAILED', 'The upload did not go through', 'Approve it again to try once more.');
    expect(failed.now).toEqual({ tone: 'FAILED', text: 'The upload did not go through', left: null, sentence: 'The upload did not go through', more: 'Approve it again to try once more.' });
    expect(failed.badge).toBe('Failed');
    expect(failed.stops.find((s) => s.stop === 'OUT')!.state).toBe('FAILED');
    expect(upload('UPLOADING', 'Uploading to YouTube…').now).toMatchObject({ tone: 'NOW', text: 'Uploading to YouTube…', more: 'Nothing needs you.' });
    expect(upload('WAITING', 'Publishing to YouTube is not finished yet: it is tried again by itself', 'In about 2 h.').now).toMatchObject({ tone: 'WAITING', more: 'In about 2 h.' });
    expect(upload('SCHEDULED', 'Uploading to YouTube…').now).toMatchObject({ tone: 'WAITING', text: 'Approved: waiting to upload' });
    // A job no worker has taken.
    expect(at('PITCHING', { ...quiet, queued: true, fresh: true }, { candidates: [] }).now).toMatchObject({ tone: 'WAITING', text: 'Waiting to start', more: 'Nothing has picked it up yet.' });
    expect(at('PITCHING', { ...quiet, running: true }, { candidates: [] }).now).toMatchObject({ tone: 'NOW', text: 'Finding stories' });
    // Researching: a queued story is not working.
    const queued = at('COMMISSIONING', { ...quiet, queued: true }, { candidates: picks('RESEARCHING'), stories: [1, 2, 3].map((n) => story(n, 'RESEARCHING')) });
    expect(queued.now).toMatchObject({ tone: 'WAITING', text: 'Waiting to start' });
    expect(queued.lanes.map((l) => l.state)).toEqual(['WAITING', 'WAITING', 'WAITING']);
    // Picking waits while a named story is looked for again, or more are found.
    expect(at('PITCHED', { ...quiet, running: true, finding: 'LOOKING' }, { candidates: picks('PITCHED') }).now).toMatchObject({ tone: 'NOW', text: 'Looking again for a story you named' });
    expect(at('PITCHED', { ...quiet, running: true, finding: 'MORE' }, { candidates: picks('PITCHED') }).now).toMatchObject({ tone: 'NOW', text: 'Finding more stories' });
    // The ask's job is queued and no worker has taken it: waiting to start, not "finding".
    expect(at('PITCHED', { ...quiet, queued: true, finding: 'MORE' }, { candidates: picks('PITCHED') }).now).toMatchObject({ tone: 'WAITING', text: 'Waiting to start' });
    expect(at('PITCHED', { ...quiet, queued: true, fresh: true, finding: 'LOOKING' }, { candidates: picks('PITCHED') }).now).toMatchObject({ tone: 'WAITING', text: 'Waiting to start' });
    expect(at('PITCHED', quiet, { candidates: picks('PITCHED') }).now).toMatchObject({ tone: 'YOU', text: 'Waiting for you: approve the stories' });
  });

  it('fills a slot no story holds yet, and says "the story" for an episode of one', () => {
    const short = deriveEpisodeJourney(episode('COMMISSIONING', { candidates: picks('RESEARCHING').slice(0, 2), stories: [story(1, 'RESEARCHING', { working: true }), story(2, 'RESEARCHING', { working: true })] }));
    expect(short.lanes.map((l) => [l.title, l.projectId === null, l.word])).toEqual([
      ["Hanoi's rats", false, 'researching'],
      ["Rome's prices", false, 'researching'],
      ['Story 3', true, 'not started'],
    ]);
    expect(short.now.text).toBe('Researching 2 of 3 stories');
    const single = deriveEpisodeJourney(episode('SCRIPTING', { storiesTarget: 1, pilot: false, candidates: picks().slice(0, 1), stories: [story(1, 'SCRIPT_DRAFT', { working: true })] }));
    expect(single.now.text).toBe('Writing the story');
    expect(single.what).toBe('episode · 1 story');
  });

  it('tells the stories in the running order once there is one', () => {
    const reordered = order('RENDERED', 'PLANNED', 'PLANNED').map((s) => (s.segmentKey === 'S1' ? { ...s, position: 9 } : s));
    const j = deriveEpisodeJourney({ ...ANIMATING_STORY_2, episode: { ...ANIMATING_STORY_2.episode, segments: reordered } });
    expect(j.lanes.map((l) => l.title)).toEqual(["Rome's prices", 'Clipped coins', "Hanoi's rats"]);
    // Told first now, and still the same story: its title says so where "story 1" would name another one than before.
    expect(j.now.text).toBe("Animating “Rome's prices”");
  });

  // KI-993: a retry said by the runner, as the stories' own lines read it.
  const DOWN =
    'The voice service is having trouble. It is tried again by itself in about 5 minutes: nothing for you to do.';
  const T0 = Date.parse('2026-12-26T00:00:00Z');
  const away = (said: string, minutes: number) => {
    const ms = minutes * 60_000;
    return { words: serviceAwayWords(serviceAwayError(said, 'ProviderError'), ms)!, at: T0 + ms };
  };
  const voice = (minutes: number) => away('The voice service is having trouble (HTTP 503)', minutes);

  it('says a service that is down for every story it waits for, and only then', () => {
    const activity = { running: false, queued: true, fresh: false };
    const at = (stories: EpisodeJourneyInput['stories']) =>
      deriveEpisodeJourney({ ...episode('NARRATING', { stories: [...stories] }), activity });
    const waits = (n: number, minutes: number) => story(n, 'SCRIPT_APPROVED', { queued: true, away: voice(minutes) });
    // All three, their next tries a few minutes apart: one sentence, with the soonest.
    const all = at([waits(1, 9), waits(2, 5), waits(3, 12)]);
    expect(all.now).toEqual({ tone: 'WAITING', text: DOWN, left: null, sentence: DOWN, more: null, trouble: true });
    expect(all.badge).toBe('Waiting');
    expect(states(all)).toMatchObject({ VOICE: 'WAITING' });
    // A story already voiced is not waited for, whatever holds up its next step.
    const busy = away('The AI service is busy (HTTP 429)', 2);
    const others = at([story(1, 'VOICE_COMPLETE', { queued: true, away: busy }), waits(2, 5), waits(3, 5)]);
    expect(others.now).toMatchObject({ text: DOWN, trouble: true });
    // One is still being voiced; one waits for the owner; one failed; one is held up by something else; one waits its
    // turn.
    const storage = away('The file storage is having trouble (HTTP 503)', 5);
    for (const [why, first] of [
      ['worked on', story(1, 'VOICE_GENERATING', { working: true })],
      ['yours', story(1, 'SCRIPT_APPROVED', { waitsForYou: true })],
      ['failed', story(1, 'FAILED', { failedFromStatus: 'VOICE_GENERATING' })],
      ['another service', story(1, 'SCRIPT_APPROVED', { queued: true, away: storage })],
      ['its turn', story(1, 'SCRIPT_APPROVED')],
    ] as const) {
      const j = at([first, waits(2, 5), waits(3, 5)]);
      expect(j.now.text, why).not.toContain('service');
      expect(j.now.trouble, why).toBeUndefined();
    }
    // "Make one story first": the others have not begun, and wait for it alone, whatever step it is at.
    const alone = (stage: 'MAKING' | 'REST') => {
      const drafts = [story(2, 'SCRIPT_DRAFT'), story(3, 'SCRIPT_DRAFT')];
      const { episode: e, stories } = episode('SCRIPTING', { stories: [waits(1, 5), ...drafts] });
      const firstStory = { stage, projectId: stories[0]!.projectId, title: "Hanoi's rats", restStartedAt: null };
      return deriveEpisodeJourney({ episode: { ...e, firstStory }, stories, activity }).now;
    };
    expect(alone('MAKING')).toMatchObject({ text: DOWN, trouble: true });
    expect(alone('REST').trouble).toBeUndefined();
    // A slot no story fills yet is waited for too.
    const two = episode('NARRATING', { candidates: picks().slice(0, 2), stories: [waits(1, 5), waits(2, 5)] });
    expect(deriveEpisodeJourney({ ...two, activity }).now.trouble).toBeUndefined();
  });

  it('reads one trouble from the stories held up, or none', () => {
    for (const [why, stories, said] of [
      ['one service, one time', [{ away: voice(5) }, { away: voice(5) }], DOWN],
      ['one service, the soonest try', [{ away: voice(7) }, { away: voice(5) }], DOWN],
      ['a story worked on again', [{ away: voice(5) }, { away: voice(5), working: true }], null],
      ['only some of them', [{ away: voice(5) }, { away: null }], null],
      ['a story not begun', [{ away: voice(5) }, null], null],
      ['two different reasons', [{ away: voice(5) }, { away: away('The voice service is busy (HTTP 429)', 5) }], null],
      ['nothing awaited', [], null],
    ] as const)
      expect(sharedTrouble(stories), why).toBe(said);
  });
});

describe('the words', () => {
  it('says the stories, singular and plural', () => {
    expect(storiesWords([2], 3)).toBe('story 2 of 3');
    expect(storiesWords([1, 2], 3)).toBe('stories 1 and 2 of 3');
    expect(storiesWords([1, 2, 4], 5)).toBe('stories 1, 2 and 4 of 5');
    expect(storiesWords([1, 2, 3], 3)).toBe('all 3 stories');
    expect(storiesWords([2], 3, false)).toBe('story 2');
    expect(storiesWords([1], 1)).toBe('the story');
  });

  it('names one story by its title, and counts more than one', () => {
    const bounty = `The bounty ${'that paid for more snakes '.repeat(4)}`;
    const titles: Record<number, string> = { 1: "Hanoi's rats", 2: "Rome's prices", 3: bounty, 4: ' ' };
    for (const [ns, total, said] of [
      [[1], 4, "“Hanoi's rats”"],
      [[1, 2], 4, '2 of 4 stories'],
      [[1, 2, 3], 4, '3 of 4 stories'],
      [[1, 2, 3, 4], 4, 'all 4 stories'],
      [[1], 1, 'the story'],
      // No title yet: its number, as its own line says it.
      [[4], 4, 'story 4'],
      [[5], 5, 'story 5'],
    ] as const)
      expect(storiesNamed(ns, total, (n) => titles[n]), said).toBe(said);
    // A long title stays one a phone can show: cut like every quoted title.
    const long = storiesNamed([3], 4, (n) => titles[n]);
    expect(long).toMatch(/^“The bounty that .*…”$/);
    expect(long.length).toBeLessThanOrEqual(62);
  });

  it('never calls one story by a number where it has a title', () => {
    const said = [ANIMATING_STORY_2, WRITING_2_AND_3].flatMap((i) => {
      const { now } = deriveEpisodeJourney(i);
      return [now.sentence, now.more ?? ''];
    });
    for (const s of said) expect(s).not.toMatch(/\bstor(y|ies) \d/i);
  });

  it('rounds the time left so it never reads as exact, and says nothing without an estimate', () => {
    expect(journeySpan(30)).toBe('1 min');
    expect(journeySpan(7 * 60)).toBe('7 min');
    expect(journeySpan(10 * 60 + 40)).toBe('11 min');
    expect(journeySpan(17 * 60)).toBe('15 min');
    expect(journeySpan(58 * 60)).toBe('1 h');
    expect(journeySpan(6000)).toBe('1 h 40 min');
    expect(journeySpan(3 * 3600 + 120)).toBe('3 h');
    expect(journeySpan(14.2 * 3600)).toBe('14 h');
    expect(journeySpan(3 * 86_400)).toBe('3 days');
    expect(aboutLeft({ midSec: 6000 })).toBe('about 1 h 40 min left');
    expect(aboutLeft({ midSec: 20 })).toBe('under a minute left');
    expect(aboutLeft({ midSec: 0 })).toBeNull();
    expect(aboutLeft(null)).toBeNull();
    expect(aboutLeft(undefined)).toBeNull();
  });
});
