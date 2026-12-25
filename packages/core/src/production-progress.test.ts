import { describe, expect, it } from 'vitest';
import { JUDGE_GATES } from './contracts/judge.ts';
import { PROJECT_STATUSES, type ProjectStatus } from './enums.ts';
import { serviceAwayError } from './episode-progress.ts';
import { STATUS_DEFINITIONS, statusIndex } from './pipeline.ts';
import {
  BOARD_GROUPS,
  PRODUCTION_PHASES,
  PRODUCTION_STEPS,
  PROGRESS_ACTIONS,
  PROGRESS_GATE_OF_STATUS,
  PROGRESS_UNITS,
  PROGRESS_UNIT_DEFINITIONS,
  PROGRESS_WORDS,
  STEP_SHOWN_STATES,
  SEED_DURATIONS,
  STATUS_STEP,
  STEP_PHASE,
  WAITING_CODES,
  WAITING_ON,
  boardCounts,
  boardGroup,
  classifyEscalation,
  compareForBoard,
  deriveProgress,
  durationWords,
  needsOwner,
  seedDuration,
  stepOfStatus,
  uploadWaitDetail,
  type FilmSnapshot,
  type ProductionProgress,
  type ProgressContext,
  type UnitDurations,
} from './production-progress.ts';
import { CTX, GOLDEN, NOW, PRODUCTION_SHAPE, SCENARIOS, ago, approvedFilm, escalation, film, happyPath, job, later, publication, render, verdict } from './production-progress.fixtures.ts';

const derive = (snapshot: FilmSnapshot, ctx: Partial<ProgressContext> = {}): ProductionProgress => deriveProgress(snapshot, { ...CTX, ...ctx });
const names = Object.keys(SCENARIOS);

describe('the tables', () => {
  it('has sixteen entries in five phases, in order', () => {
    expect(PRODUCTION_STEPS).toHaveLength(16);
    expect(PRODUCTION_PHASES).toEqual(['IDEA', 'WORDS', 'VOICE', 'PICTURE', 'RELEASE']);
    // A phase is a run of entries: the phase never goes back as the entries go on.
    const order = PRODUCTION_STEPS.map((step) => PRODUCTION_PHASES.indexOf(STEP_PHASE[step]));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(5);
  });

  it('maps every status to exactly one entry, and a later status never to an earlier entry', () => {
    const statuses = PROJECT_STATUSES.filter((s): s is Exclude<ProjectStatus, 'FAILED'> => s !== 'FAILED');
    expect(Object.keys(STATUS_STEP).sort()).toEqual([...statuses].sort());
    let last = 0;
    for (const status of [...statuses].sort((a, b) => statusIndex(a) - statusIndex(b))) {
      const at = PRODUCTION_STEPS.indexOf(stepOfStatus(status));
      expect(at, status).toBeGreaterThanOrEqual(last);
      last = at;
    }
    // A failed project stands where it failed.
    for (const status of statuses) expect(stepOfStatus('FAILED', status)).toBe(STATUS_STEP[status]);
    expect(PRODUCTION_STEPS).toContain(stepOfStatus('FAILED', null));
  });

  it('has a gate for every status the status machine gates with a Judge gate, and no other', () => {
    for (const [status, gate] of Object.entries(PROGRESS_GATE_OF_STATUS)) {
      expect(JUDGE_GATES).toContain(gate);
      const def = STATUS_DEFINITIONS[status as ProjectStatus];
      // STORY_SELECTION is a milestone a person (or the Judge) curates; the others are approval gates.
      expect(def.gate !== undefined || status === 'STORY_SELECTION', status).toBe(true);
    }
  });

  it('weighs the units by the seeds of the design: 9,020 s for a whole film', () => {
    expect(PROGRESS_UNITS).toHaveLength(16);
    const sum = (units: readonly (typeof PROGRESS_UNITS)[number][]) => units.reduce((n, u) => n + PROGRESS_UNIT_DEFINITIONS[u].seedSec, 0);
    expect(sum(PROGRESS_UNITS)).toBe(9020);
    expect(sum(['RESEARCH', 'RESEARCH_GATE'])).toBe(1060);
    expect(sum(['MINING', 'SELECTION_GATE', 'ARCHITECTURE', 'STORY_GATE', 'SCRIPT'])).toBe(2720);
    expect(sum(['NARRATION', 'VOICE_GATE'])).toBe(360);
    expect(sum(['STORYBOARD', 'STORYBOARD_GATE'])).toBe(1160);
    expect(sum(['RENDER'])).toBe(3300);
    expect(sum(['RENDER_GATE', 'PACKAGE'])).toBe(180);
    expect(sum(['UPLOAD'])).toBe(180);
    expect(seedDuration(600)).toEqual({ lowSec: 300, midSec: 600, highSec: 900, slowSec: 1200, basis: 'SEEDED' });
    for (const unit of PROGRESS_UNITS) expect(SEED_DURATIONS[unit].basis).toBe('SEEDED');
  });

  it('keeps every word for the owner in one table, plain and short', () => {
    const words = PROGRESS_WORDS;
    expect(Object.keys(words.steps)).toEqual([...PRODUCTION_STEPS]);
    expect(Object.keys(words.reasons).sort()).toEqual([...WAITING_CODES].sort());
    expect(Object.keys(words.actions).sort()).toEqual([...PROGRESS_ACTIONS].sort());
    expect(Object.keys(words.who).sort()).toEqual([...WAITING_ON].sort());
    expect(Object.keys(words.stepStates).sort()).toEqual([...STEP_SHOWN_STATES].sort());
    for (const text of [...Object.values(words.steps), ...Object.values(words.phases), ...Object.values(words.who), ...Object.values(words.actions), ...Object.values(words.stepStates)]) expect(text.length, text).toBeLessThanOrEqual(22);
    for (const text of Object.values(words.reasons)) {
      // Short enough for a phone's card, and nothing that goes stale between two refreshes.
      expect(text.length, text).toBeLessThanOrEqual(64);
      expect(text, text).not.toMatch(/\bfor \{|\bago\b|—|;/);
    }
    expect(durationWords(45)).toBe('45 s');
    expect(durationWords(640)).toBe('11 min');
    expect(durationWords(9020)).toBe('2.5 h');
  });
});

describe('escalations', () => {
  it('reads the code when the event has one', () => {
    expect(classifyEscalation({ code: 'budget', key: 'stuck:1' })).toBe('budget');
    expect(classifyEscalation({ code: 'judge-unavailable' })).toBe('judge-unavailable');
    expect(classifyEscalation({ code: 'ROUNDS_EXHAUSTED' })).toBe('rounds-exhausted');
    expect(classifyEscalation({ code: 'pronunciation', key: 'voice-blocked:x' })).toBe('pronunciation');
    // A code this model does not know falls back to the key, then to what the event names.
    expect(classifyEscalation({ code: 'brand-new', key: 'config:1' })).toBe('config');
    expect(classifyEscalation({ code: 'brand-new', judgementId: 'j' })).toBe('judge-escalated');
    expect(classifyEscalation({ code: 'brand-new' })).toBe('other');
  });

  it('reads the prefix of the key when the event has no code', () => {
    const byKey: Record<string, string> = {
      'failed:job-1': 'job-failed',
      'start:VOICE_COMPLETE:no narration': 'cannot-start',
      'none:SCRIPT:3': 'nothing-to-judge',
      'stuck:judgement-1': 'stuck',
      'unavailable:artifact-1': 'judge-unavailable',
      'voice-blocked:names': 'narration-blocked',
      'no-narration:4': 'no-narration',
      'no-full-run:4': 'no-narration',
      'render-failed:render-1': 'render-failed',
      'render-blocked:storyboard-1:cast': 'render-blocked',
      'config:SCRIPT_APPROVED:4': 'config',
      'budget:SCRIPT_APPROVED:VOICE:4': 'budget',
      'render-cap:STORYBOARD_APPROVED:4:5': 'budget',
    };
    for (const [key, kind] of Object.entries(byKey)) expect(classifyEscalation({ key, judgementId: 'j' }), key).toBe(kind);
  });

  it('reads an event with neither as the Judge\'s own, except the two a card must not get wrong', () => {
    expect(classifyEscalation({ judgementId: 'j', message: 'Judge escalated the script: a claim has no source' })).toBe('judge-escalated');
    expect(classifyEscalation({ judgementId: 'j', message: 'Judge passed the script, but the narration (about $2.00) would take this video to $16.20, over its budget of $15.00' })).toBe('budget');
    expect(classifyEscalation({ judgementId: 'j', message: 'Judge sent the script back again, and it has been sent back 2 times already (the limit is 2)' })).toBe('rounds-exhausted');
    expect(classifyEscalation({ message: 'Something happened' })).toBe('other');
    // The sentence is the last resort only: a key or a code is never overruled by it.
    expect(classifyEscalation({ key: 'stuck:1', message: 'over its budget' })).toBe('stuck');
  });
});

describe('deriveProgress: one fixture per case', () => {
  it.each(names)('%s', (name) => {
    const { snapshot, ctx, expect: want } = SCENARIOS[name]!;
    const p = derive(snapshot, ctx);
    expect({ step: p.step, who: p.waitingOn.who, health: p.health }).toEqual({ step: want.step, who: want.who, health: want.health });
    if (want.code) expect(p.waitingOn.code).toBe(want.code);
    if (want.percent !== undefined) expect(p.percent).toBe(want.percent);
  });

  it.each(names)('is a whole, well-formed answer: %s', (name) => {
    const { snapshot, ctx } = SCENARIOS[name]!;
    const p = derive(snapshot, ctx);
    expect(Number.isInteger(p.percent)).toBe(true);
    expect(p.percent).toBeGreaterThanOrEqual(0);
    expect(p.percent).toBeLessThanOrEqual(100);
    // 100 only when published.
    expect(p.percent === 100).toBe(p.finished);
    expect(p.finished).toBe(p.waitingOn.code === 'PUBLISHED');
    // Exactly one answer, in the table's words, with nothing left to fill in.
    expect(WAITING_ON).toContain(p.waitingOn.who);
    expect(p.waitingOn.reason.length).toBeGreaterThan(0);
    expect(p.waitingOn.reason).not.toMatch(/[{}]|undefined|null/);
    expect(Number.isNaN(Date.parse(p.waitingOn.since))).toBe(false);
    expect(Date.parse(p.waitingOn.since)).toBeLessThanOrEqual(Date.parse(NOW));
    // At most one action; the owner always has one when it is the owner's turn.
    if (p.waitingOn.action) {
      expect(p.waitingOn.action.label).toBe(p.waitingOn.code === 'RESTART' && p.waitingOn.action.key === 'START' ? PROGRESS_WORDS.startAgain : PROGRESS_WORDS.actions[p.waitingOn.action.key]);
      expect(p.waitingOn.action.label.length).toBeLessThanOrEqual(22);
      expect(p.waitingOn.action.href.startsWith('/')).toBe(true);
    }
    if (needsOwner(p)) expect(p.waitingOn.action).not.toBeNull();
    // Sixteen entries, five phases; one current entry, everything after it still to do.
    expect(p.steps.map((s) => s.step)).toEqual([...PRODUCTION_STEPS]);
    expect(p.phases.map((s) => s.phase)).toEqual([...PRODUCTION_PHASES]);
    expect(p.phase).toBe(STEP_PHASE[p.step]);
    const at = PRODUCTION_STEPS.indexOf(p.step);
    if (p.finished) expect(p.steps.every((s) => s.status === 'DONE' && s.percent === 100)).toBe(true);
    else {
      expect(p.steps[at]!.status).not.toBe('TODO');
      expect(p.steps[at]!.status).not.toBe('DONE');
      expect(p.steps.slice(at + 1).every((s) => s.status === 'TODO')).toBe(true);
      expect(p.steps.slice(0, at).every((s) => s.status === 'DONE' || s.status === 'TODO')).toBe(true);
    }
    for (const s of [...p.steps, ...p.phases]) {
      expect(s.percent).toBeGreaterThanOrEqual(0);
      expect(s.percent).toBeLessThanOrEqual(100);
      expect(s.percent === 100).toBe(s.status === 'DONE');
    }
    // Work left is the machine's, and there is none once it is published.
    if (p.finished) expect(p.timing.left).toBeNull();
    else if (p.timing.left) {
      expect(p.timing.left.lowSec).toBeLessThanOrEqual(p.timing.left.midSec);
      expect(p.timing.left.midSec).toBeLessThanOrEqual(p.timing.left.highSec);
      expect(p.timing.left.basis).toBe('SEEDED');
    }
    expect(BOARD_GROUPS).toContain(boardGroup(p));
    // A card stays small.
    expect(JSON.stringify(p).length).toBeLessThan(4096);
  });

  it('is pure: the same snapshot and context give the same answer, and neither is changed', () => {
    for (const name of names) {
      const { snapshot, ctx } = SCENARIOS[name]!;
      const before = JSON.stringify(snapshot);
      expect(derive(snapshot, ctx)).toEqual(derive(JSON.parse(before) as FilmSnapshot, ctx));
      expect(JSON.stringify(snapshot)).toBe(before);
    }
  });

  it('keeps the whole answer of six named scenarios (the golden file)', async () => {
    const golden = Object.fromEntries(GOLDEN.map((name) => [name, derive(SCENARIOS[name]!.snapshot, { ...SCENARIOS[name]!.ctx, detail: false })]));
    expect(Object.keys(golden)).toHaveLength(6);
    await expect(`${JSON.stringify(golden, null, 2)}\n`).toMatchFileSnapshot('./__snapshots__/production-progress.golden.json');
  });
});

describe('the percentage', () => {
  const levels = [
    { name: 'L0', level: 'L0' as const, fromIdea: false },
    { name: 'no channel', level: null, fromIdea: false },
    { name: 'L1, made by hand', level: 'L1' as const, fromIdea: false },
    { name: 'L1, from an approved idea', level: 'L1' as const, fromIdea: true },
  ];

  it.each(levels)('never goes down along the way of a film, and is 100 only when it is published ($name)', ({ level, fromIdea }) => {
    const path = happyPath(level, fromIdea);
    let last = -1;
    let lastName = 'the start';
    for (const { name, snapshot } of path) {
      const p = derive(snapshot);
      expect(p.percent, `${lastName} → ${name}`).toBeGreaterThanOrEqual(last);
      expect(p.percent === 100, name).toBe(name === 'published');
      last = p.percent;
      lastName = name;
    }
    expect(derive(path[0]!.snapshot).percent).toBe(0);
    expect(last).toBe(100);
  });

  it.each(levels)('moves every entry forward only, and ends with all of them done ($name)', ({ level, fromIdea }) => {
    const path = happyPath(level, fromIdea);
    let reached = 0;
    for (const { name, snapshot } of path) {
      const at = PRODUCTION_STEPS.indexOf(derive(snapshot).step);
      expect(at, name).toBeGreaterThanOrEqual(reached);
      reached = at;
    }
    expect(derive(path.at(-1)!.snapshot).steps.every((s) => s.status === 'DONE')).toBe(true);
  });

  it('never moves while the film waits for the owner, however long', () => {
    const waiting = names.filter((name) => SCENARIOS[name]!.expect.who === 'OWNER');
    expect(waiting.length).toBeGreaterThan(30);
    for (const name of waiting) {
      const { snapshot, ctx } = SCENARIOS[name]!;
      const first = derive(snapshot, ctx);
      for (const minutes of [1, 60, 60 * 24 * 3, 60 * 24 * 60]) {
        const p = derive(snapshot, { ...ctx, now: later(minutes) });
        expect(p.percent, `${name} after ${minutes} min`).toBe(first.percent);
        expect(p.waitingOn.who, `${name} after ${minutes} min`).toBe('OWNER');
        expect(p.waitingOn.since).toBe(first.waitingOn.since);
        expect(p.timing.left).toEqual(first.timing.left);
      }
    }
  });

  it('does not count a gate the owner decides, so it reads the same before and after the owner\'s own decision', () => {
    // L0: research judged by the owner. The decision itself is no machine work.
    expect(derive(film('RESEARCH_REVIEW', { level: 'L0' })).percent).toBe(derive(film('RESEARCH_COMPLETE', { level: 'L0' })).percent);
    expect(derive(film('SCRIPT_REVIEW', { level: 'L0' })).percent).toBe(derive(film('SCRIPT_APPROVED', { level: 'L0' })).percent);
    // L1: the Judge's call at the script gate is machine work, and it counts once it was acted on.
    expect(derive(film('SCRIPT_APPROVED', { level: 'L1' })).percent).toBeGreaterThan(derive(film('SCRIPT_REVIEW', { level: 'L1' })).percent);
  });

  it('grows while a job runs, by its usual time, and never finishes a unit by time alone', () => {
    const at = (minutes: number) => derive(film('RESEARCHING', { level: 'L0', active: [job('RESEARCH', 'RUNNING', { startedAt: ago(minutes) })] })).percent;
    // 1,000 s of 8,660: five minutes in is 300 / 8,660.
    expect(at(0)).toBe(0);
    expect(at(5)).toBe(3);
    expect(at(10)).toBe(6);
    // Capped at nine tenths of the unit, however long it runs.
    expect(at(600)).toBe(10);
    expect(derive(film('RESEARCH_REVIEW', { level: 'L0' })).percent).toBe(11);
    // Queued, in backoff or failed: nothing.
    expect(derive(film('RESEARCHING', { level: 'L0', active: [job('RESEARCH', 'QUEUED')] })).percent).toBe(0);
  });

  it('steps back when work is sent back, and says how often', () => {
    const before = derive(film('SCRIPT_REVIEW', { level: 'L1', since: 1 }));
    const after = derive(film('SCRIPT_DRAFT', { level: 'L1', since: 1, active: [job('SCRIPT', 'RUNNING', { startedAt: ago(0.5) })], sendBacks: [{ gate: 'SCRIPT', used: 1, limit: 2 }, { gate: 'STORY', used: 0, limit: 2 }] }));
    expect(after.percent).toBeLessThan(before.percent);
    expect(after.rework).toEqual([{ gate: 'SCRIPT', used: 1, limit: 2 }]);
    expect(after.step).toBe('SCRIPT');
    // A new render after the Judge sent the first one back: the render is no longer done.
    const judged = derive(approvedFilm({ render: render('SUCCEEDED', { judgement: verdict('SEND_BACK', 3) }) }));
    const again = derive(approvedFilm({ render: render('RUNNING', { id: 'render-2', startedAt: ago(1) }), active: [job('ANIMATION_RENDER', 'RUNNING', { startedAt: ago(1) })], sendBacks: [{ gate: 'ANIMATION', used: 1, limit: 1 }] }));
    expect(again.percent).toBeLessThan(judged.percent);
    expect(again.waitingOn.who).toBe('WORKER');
  });

  it('uses measured durations as the weights when it is given them', () => {
    const measured: UnitDurations = { ...SEED_DURATIONS, RESEARCH: { lowSec: 1800, midSec: 2000, highSec: 2400, slowSec: 3000, basis: 'MEASURED' } };
    const p = derive(film('RESEARCH_REVIEW', { level: 'L0' }), { durations: measured });
    // 2,000 of 9,660 s.
    expect(p.percent).toBe(20);
    expect(p.timing.left).toMatchObject({ basis: 'SEEDED' });
    const start = derive(film('IDEA', { level: 'L0' }), { durations: measured });
    expect(start.timing.left).toEqual({ lowSec: 1800 + Math.round((8660 - 1000) * 0.5), midSec: 9660, highSec: 2400 + Math.round((8660 - 1000) * 1.5), basis: 'MIXED' });
  });
});

describe('who it is waiting on', () => {
  it('says what a running job last said, and since when', () => {
    const p = derive(SCENARIOS['render running: 60% of the frames']!.snapshot);
    expect(p.activity).toEqual({ text: 'Rendering: 60% (2166/3384 frames)', since: ago(30), jobType: 'ANIMATION_RENDER', fraction: 0.6, attempt: 1, maxAttempts: 3 });
    expect(p.waitingOn).toMatchObject({ who: 'WORKER', reason: 'Working on: Render', since: ago(30), action: { key: 'WATCH', label: 'Watch', href: '/projects/the-great-emu-war' } });
    const quiet = derive(film('RESEARCHING', { active: [job('RESEARCH', 'RUNNING')] }));
    expect(quiet.activity?.text).toBe('Working on: Research');
  });

  it('counts the queue and names a retry, with the time it is tried again', () => {
    const queued = derive(SCENARIOS['render queued behind two jobs']!.snapshot);
    expect(queued.waitingOn.reason).toBe('Queued behind 2 jobs');
    expect(queued.activity?.text).toBe('Queued behind 2 jobs');
    const one = derive(film('RESEARCHING', { active: [job('RESEARCH', 'QUEUED', { createdAt: ago(0.5), runAfter: ago(0.5) })], queue: { ahead: [{ type: 'SCRIPT', status: 'RUNNING', startedAt: ago(2) }], running: 1 } }));
    expect(one.waitingOn.reason).toBe('Queued behind 1 job');
    const retry = derive(SCENARIOS['failed once, retrying']!.snapshot);
    expect(retry.waitingOn).toMatchObject({ who: 'QUEUE', reason: 'It failed. Try 2 of 3 is waiting', detail: 'The model timed out', until: later(0.7) });
    expect(retry.activity).toMatchObject({ attempt: 2, maxAttempts: 3 });
  });

  it('a waiting upload: a sentence true of every wait, and never the stored text of what the platform answered', () => {
    const waiting = (error: string | null) => {
      const s = SCENARIOS['the platform asked us to wait']!.snapshot;
      return derive({ ...s, publication: { ...s.publication!, error } }).waitingOn;
    };
    // What the platform answered is kept in the record: the card shows nothing of it.
    const refused = waiting('the platform answered 503: {"error":{"code":503,"errors":[{"reason":"backendError"}]}}');
    expect(refused).toMatchObject({ who: 'SCHEDULE', code: 'UPLOAD_WAITING', reason: 'Publishing is not finished yet. It is tried again by itself', detail: null, until: later(55) });
    expect(waiting('the account\'s upload limit for now ({"error":{"errors":[{"reason":"uploadLimitExceeded"}]}})').detail).toBeNull();
    expect(waiting(null).detail).toBeNull();
    // The one wait the snapshot can tell apart: the video is up and its thumbnail is tried again, in the episode page's words.
    const thumbnail = waiting('the thumbnail could not be set yet (the platform answered 503: {"error":{"code":503}})');
    expect(thumbnail.detail).toBe('The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself in about 55 minutes, and the video is not sent again.');
    expect(uploadWaitDetail({ error: 'The thumbnail could not be set yet (timeout)', notBefore: null }, Date.parse(NOW))).toBe('The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself, and the video is not sent again.');
    for (const w of [refused, thumbnail]) expect(`${w.reason} ${w.detail ?? ''}`).not.toMatch(/[{}"]|\b503\b|asked us to wait|platform answered/);
  });

  it('adds the wait for the jobs ahead to the work left when every worker is busy', () => {
    const alone = derive(approvedFilm({ render: render('QUEUED'), active: [job('ANIMATION_RENDER', 'QUEUED')] }));
    const behind = derive(SCENARIOS['render queued behind two jobs']!.snapshot);
    // A research ten minutes into its 1,000 s and a render thirty minutes into its 3,300 s, on two workers.
    expect(behind.timing.left!.midSec - alone.timing.left!.midSec).toBe(Math.round((400 + 1500) / 2));
  });

  it('gives a failure the first line of its error and a retry', () => {
    const p = derive(SCENARIOS['failed for good: the research']!.snapshot);
    expect(p.waitingOn).toMatchObject({ who: 'FAILURE', reason: 'Research failed after 3 tries', detail: 'The research provider answered 503 three times', action: { key: 'RETRY', label: 'Retry' } });
    expect(p.steps.find((s) => s.step === 'RESEARCH')).toMatchObject({ status: 'BLOCKED', percent: 0 });
    const upload = derive(SCENARIOS['the upload failed']!.snapshot);
    expect(upload.waitingOn).toMatchObject({ reason: 'The upload failed', detail: 'The channel is not connected', action: { key: 'APPROVE_AGAIN', href: '/inbox' } });
  });

  it('sends the owner to the page where the thing is decided', () => {
    const href = (name: string) => derive(SCENARIOS[name]!.snapshot, SCENARIOS[name]!.ctx).waitingOn.action;
    expect(href("RESEARCH_REVIEW at L0: the owner's gate")).toMatchObject({ key: 'REVIEW_RESEARCH', href: '/projects/the-great-emu-war/research' });
    expect(href("STORY_SELECTION at L0: the owner's gate")).toMatchObject({ key: 'CHOOSE_STORIES', href: '/projects/the-great-emu-war/story' });
    expect(href("SCRIPT_REVIEW at L0: the owner's gate")).toMatchObject({ key: 'REVIEW_SCRIPT', href: '/projects/the-great-emu-war/script' });
    expect(href("VOICE_REVIEW at L0: the owner's gate")).toMatchObject({ key: 'REVIEW_VOICE', href: '/projects/the-great-emu-war/voice' });
    expect(href("STORYBOARD_REVIEW at L0: the owner's gate")).toMatchObject({ key: 'REVIEW_STORYBOARD', href: '/projects/the-great-emu-war/storyboard' });
    expect(href('at Gate 2: rendered, passed and packaged')).toMatchObject({ key: 'WATCH_VIDEO', label: 'Watch the video', href: '/inbox' });
    expect(href('VOICE_REVIEW with only an audition: nothing to approve yet')).toMatchObject({ key: 'NARRATE', href: '/projects/the-great-emu-war/voice' });
    expect(href('storyboard approved at L0: the owner starts the render')).toMatchObject({ key: 'START', href: '/projects/the-great-emu-war/animation' });
    expect(href('STORY_APPROVED at L0: the owner starts the next step')).toMatchObject({ key: 'START', href: '/projects/the-great-emu-war/script' });
    expect(href('render failed')).toMatchObject({ key: 'RENDER_AGAIN', href: '/projects/the-great-emu-war/animation' });
    expect(href('escalation by key: the channel guide cannot be read')).toMatchObject({ key: 'OPEN_CHANNEL', href: '/channels/odd-history' });
    expect(href('escalation by key: over budget')).toMatchObject({ key: 'SEE_BUDGET' });
    // The one action that is a call, not a page.
    expect(href('the Autopilot is idle (nothing started for ten minutes)')).toEqual({ key: 'NUDGE', label: 'Nudge', href: '/projects/the-great-emu-war', post: '/api/projects/0193b3c0-0000-7000-8000-000000000001/autopilot/run' });
    // The Autopilot's own turn has no button.
    expect(href('SCRIPT_APPROVED at L1: the Autopilot starts the next step')).toBeNull();
  });

  it("keeps the Autopilot's or the Judge's own sentence as the detail of an escalation", () => {
    const p = derive(SCENARIOS['escalation by key: over budget']!.snapshot);
    expect(p.waitingOn).toMatchObject({ who: 'BUDGET', reason: 'Stopped at the budget cap', detail: 'The narration (about $2.00) would take this video to $16.20, over its budget of $15.00', since: ago(4) });
    const judged = derive(SCENARIOS['render sent back at L0: the owner decides']!.snapshot);
    expect(judged.waitingOn.detail).toBe('Two shots show the wrong character and the ending is cut short.');
  });

  it('reads an escalation as open only until something newer answers it', () => {
    const open = approvedFilm({ render: render('FAILED', { finishedAt: ago(6) }), lastAction: escalation({ gate: 'ANIMATION', key: 'render-failed:render-1', message: 'The render failed' }) });
    expect(derive(open).waitingOn.who).toBe('FAILURE');
    // The owner rendered it again: the old escalation is history.
    const again = approvedFilm({ render: render('SUCCEEDED', { id: 'render-2', createdAt: ago(3), startedAt: ago(3), finishedAt: ago(1) }), lastAction: open.lastAction });
    expect(derive(again).waitingOn).toMatchObject({ who: 'JUDGE', code: 'JUDGING' });
  });

  it('is stalled, not "working", once nothing happens: who moves with time only where time is the fact', () => {
    const snapshot = film('SCRIPT_APPROVED', { level: 'L1', since: 1 });
    expect(derive(snapshot).waitingOn.who).toBe('AUTOPILOT');
    expect(derive(snapshot, { now: later(5) }).waitingOn).toMatchObject({ who: 'STALLED', reason: 'Nothing is running. Nudge the Autopilot to carry on.', action: { key: 'NUDGE' } });
    expect(derive(snapshot, { now: later(5) }).health).toBe('STUCK');
    // A side job running beside a stalled main line is said, not hidden.
    const side = film('VOICE_COMPLETE', { level: 'L1', since: 30, active: [job('STORYBOARD_PREVIEW', 'RUNNING')] });
    expect(derive(side).waitingOn.who).toBe('WORKER');
  });

  it('gives a working step with no job back to the owner at every level, with one button', () => {
    const working: ProjectStatus[] = ['RESEARCHING', 'STORY_MINING', 'STORY_ARCHITECTING', 'SCRIPT_DRAFT', 'VOICE_GENERATING', 'VISUAL_PLANNING'];
    for (const status of working) {
      for (const level of ['L0', 'L1', 'L2', null] as const) {
        for (const autopilotEnabled of [true, false]) {
          // Just now, ten minutes on, ten hours on: the answer is the same, and it is never "the Autopilot is starting it".
          for (const since of [0.5, 10, 600]) {
            const p = derive(film(status, { level, since, narration: { runs: 1, whole: true } }), { autopilotEnabled });
            const label = `${status} at ${level}, Autopilot ${autopilotEnabled ? 'on' : 'off'}, ${since} min`;
            expect(p.waitingOn, label).toMatchObject({ who: 'OWNER', code: 'RESTART', since: ago(since), action: { key: 'START', label: 'Start it again', post: null } });
            expect(p.health, label).toBe('ATTENTION');
            expect(needsOwner(p), label).toBe(true);
            expect(boardGroup(p), label).toBe('NEEDS_YOU');
          }
        }
      }
    }
    const rejected = derive(SCENARIOS['the owner rejected the research at L1: research is theirs to start again']!.snapshot);
    expect(rejected.waitingOn).toMatchObject({ reason: 'Nothing is running. Start this step again: Research', action: { href: '/projects/the-great-emu-war/research' } });
    const rewound = derive(SCENARIOS['rewound to SCRIPT_DRAFT at L2, ten minutes ago: the script is theirs to start again']!.snapshot);
    expect(rewound.waitingOn).toMatchObject({ reason: 'Nothing is running. Start this step again: Script', action: { href: '/projects/the-great-emu-war/script' } });
    // "Starting", "nothing is running" and the nudge are for the step after a milestone, where the Autopilot does act.
    for (const name of names) {
      const { snapshot, ctx } = SCENARIOS[name]!;
      const p = derive(snapshot, ctx);
      if (p.waitingOn.code === 'IDLE') expect(p.waitingOn.action?.key, name).toBe('NUDGE');
      if (p.waitingOn.code === 'STARTING' || p.waitingOn.code === 'AUTOPILOT_OFF_START') expect(STATUS_DEFINITIONS[snapshot.project.status].next ?? (snapshot.project.status === 'STORYBOARD_APPROVED' ? 'the render' : null), name).toBeTruthy();
    }
  });

  it('reads a failed or cancelled render that was retried as working, and never offers to render it again', () => {
    const queued = derive(SCENARIOS['render failed, then retried: the retry is next in the queue']!.snapshot);
    expect(queued.waitingOn).toMatchObject({ who: 'QUEUE', code: 'QUEUED_NEXT', reason: 'Next in the queue', action: { key: 'WATCH' } });
    expect(queued.activity).toMatchObject({ text: 'Next in the queue', jobType: 'ANIMATION_RENDER', attempt: 1 });
    expect(queued.health).toBe('OK');
    expect(needsOwner(queued)).toBe(false);
    expect(boardCounts([queued])).toEqual({ total: 1, needsYou: 0, stuck: 0, working: 1, finished: 0 });
    // The render row still names the failed job: the retry is found by the render it names.
    expect(SCENARIOS['render failed, then retried: the retry is next in the queue']!.snapshot.render).toMatchObject({ status: 'FAILED', jobId: 'job-animation_render', jobStatus: 'FAILED' });

    const running = derive(SCENARIOS['render failed, then retried: the retry runs']!.snapshot);
    expect(running.waitingOn).toMatchObject({ who: 'WORKER', reason: 'Working on: Generate visuals' });
    expect(running.steps.find((x) => x.step === 'GENERATE_VISUALS')?.status).toBe('ACTIVE');

    for (const name of ['render cancelled, then retried: the retry is next in the queue', 'render failed and escalated, then retried: the retry wins']) {
      const p = derive(SCENARIOS[name]!.snapshot);
      expect(p.waitingOn.code, name).toBe('QUEUED_NEXT');
      expect(p.waitingOn.action?.key, name).toBe('WATCH');
    }
    // No retry, or a job of another render (a preview's): it is failed, and "Render again" is the way on.
    expect(derive(SCENARIOS['render failed while a preview renders: still failed']!.snapshot).waitingOn.action?.key).toBe('RENDER_AGAIN');
    // A job that names no render (written before jobs did) is the render's when the render row names it.
    const named = approvedFilm({ render: render('QUEUED', { jobId: 'job-animation_render' }), active: [job('ANIMATION_RENDER', 'QUEUED', { createdAt: ago(0.2), runAfter: ago(0.2) })] });
    expect(derive(named).waitingOn.code).toBe('QUEUED_NEXT');
  });

  it('says a paused channel holds its films, and counts them as neither needing the owner nor stuck', () => {
    const held = derive(SCENARIOS['paused channel: a queued job is held, and no worker is missing']!.snapshot);
    expect(held.waitingOn).toMatchObject({ who: 'OWNER', code: 'CHANNEL_PAUSED', reason: 'Odd History is paused', detail: null, since: ago(6), action: { key: 'OPEN_CHANNEL', label: 'Open the channel', href: '/channels/odd-history', post: null } });
    expect(held.activity?.text).toBe('Odd History is paused');
    expect(held.flags.channelPaused).toBe(true);
    expect(derive(SCENARIOS['paused channel: a job just queued is not "next in the queue"']!.snapshot).activity?.text).toBe('Odd History is paused');
    expect(derive(SCENARIOS['archived channel: its film says so']!.snapshot).waitingOn.reason).toBe('Odd History is archived');

    const paused = names.filter((name) => name.startsWith('paused channel') || name.startsWith('archived channel')).map((name) => ({ name, p: derive(SCENARIOS[name]!.snapshot, SCENARIOS[name]!.ctx) }));
    expect(paused.length).toBeGreaterThanOrEqual(8);
    for (const { name, p } of paused) {
      expect(p.waitingOn.code, name).not.toBe('NO_WORKER');
      expect(p.waitingOn.code, name).not.toBe('QUEUED_NEXT');
      expect(p.health, name).not.toBe('STUCK');
      if (p.waitingOn.code !== 'CHANNEL_PAUSED') continue;
      expect(needsOwner(p), name).toBe(false);
      expect(boardGroup(p), name).toBe('WORKING');
      expect(boardCounts([p]), name).toEqual({ total: 1, needsYou: 0, stuck: 0, working: 1, finished: 0 });
    }
    // It sorts with what waits, after everything that needs the owner.
    const gate = { ...derive(SCENARIOS["SCRIPT_REVIEW at L0: the owner's gate"]!.snapshot), id: 'gate' };
    expect([{ ...held, id: 'held' }, gate].sort(compareForBoard).map((c) => c.id)).toEqual(['gate', 'held']);
    // The same film in an active channel is what it was.
    expect(derive(film('SCRIPT_REVIEW', { level: 'L0' })).waitingOn.code).toBe('GATE_SCRIPT');
  });

  it('never says two things about one job: what is happening agrees with who has it', () => {
    const none = derive(SCENARIOS['no worker at all']!.snapshot);
    expect(none.waitingOn.reason).toBe('No worker is taking jobs');
    expect(none.activity?.text).toBe('No worker is taking jobs');
    const retry = derive(SCENARIOS['failed once, retrying']!.snapshot);
    expect(retry.activity?.text).toBe(retry.waitingOn.reason);
    for (const name of names) {
      const { snapshot, ctx } = SCENARIOS[name]!;
      const p = derive(snapshot, ctx);
      const main = snapshot.jobs.active.length === 1 && snapshot.jobs.active[0]!.status === 'QUEUED' && p.activity?.jobType === snapshot.jobs.active[0]!.type;
      if (main && (p.waitingOn.who === 'QUEUE' || p.waitingOn.who === 'STALLED' || p.waitingOn.code === 'CHANNEL_PAUSED')) expect(p.activity?.text, name).toBe(p.waitingOn.reason);
    }
  });

  it('says that a service is down, and not its raw error, while a job waits for it (KI-970)', () => {
    // As the runner writes it: were its first line to change, or to say less plainly what is down, this says so.
    const down = 'The file storage gave no usable answer';
    const error = serviceAwayError(down, 'ProviderError: [s3] GET projects/p1/a.png: fetch failed');
    const plain = `${down}. This step is tried again by itself; what is already saved is kept.`;
    const queued = job('SCRIPT', 'QUEUED', { attempts: 1, error, runAfter: later(15) });
    const waiting = derive(film('SCRIPT_DRAFT', { active: [queued] })).waitingOn;
    expect(waiting).toMatchObject({ code: 'RETRY', detail: plain, until: later(15) });
  });

  it('counts the tries as they are: "try 3 of 3", "after 1 try"', () => {
    const queued = (attempts: number) => derive(film('SCRIPT_DRAFT', { active: [job('SCRIPT', 'QUEUED', { attempts, error: 'The model timed out', runAfter: later(1) })] })).waitingOn.reason;
    expect(queued(1)).toBe('It failed. Try 2 of 3 is waiting');
    expect(queued(2)).toBe('It failed. Try 3 of 3 is waiting');
    const failed = (attempts: number) => derive(film('FAILED', { failedFrom: 'RESEARCHING', latest: [job('RESEARCH', 'FAILED', { attempts, error: 'No' })] })).waitingOn.reason;
    expect(failed(1)).toBe('Research failed after 1 try');
    expect(failed(3)).toBe('Research failed after 3 tries');
    // The failed job is not among the rows read: no count is claimed.
    expect(derive(film('FAILED', { failedFrom: 'RESEARCHING' })).waitingOn.reason).toBe('Research failed');
  });

  it('treats an uploaded video as scheduled until its time, then as published', () => {
    const snapshot = SCENARIOS['scheduled: uploaded, goes public tomorrow']!.snapshot;
    const before = derive(snapshot);
    expect(before).toMatchObject({ percent: 99, finished: false, waitingOn: { who: 'SCHEDULE', until: later(1080) }, timing: { publishesAt: later(1080), finishedAt: null, left: null } });
    const after = derive(snapshot, { now: later(1081) });
    expect(after).toMatchObject({ percent: 100, finished: true, waitingOn: { who: 'NOBODY', reason: 'Published', since: later(1080) }, timing: { finishedAt: later(1080) } });
  });

  it('does not let a preview of part of the script finish a step', () => {
    const p = derive(PRODUCTION_SHAPE);
    expect(p.preview).toEqual({ renders: 11, status: 'SUCCEEDED', finishedAt: ago(2984), judge: 'SEND_BACK', packaged: true });
    for (const step of ['GENERATE_VISUALS', 'EDIT', 'RENDER', 'INDEPENDENT_QA', 'PACKAGE', 'GATE_2', 'PUBLISH'] as const) expect(p.steps.find((s) => s.step === step)).toMatchObject({ status: 'TODO', percent: 0 });
    expect(p.waitingOn.reason).toBe('There is no narration of the whole script yet');
  });
});

describe('money', () => {
  it('shows the spend against the cap and says whether anything enforces it', () => {
    const l0 = derive(PRODUCTION_SHAPE);
    expect(l0.cost).toEqual({ spentUsd: 7.22, capUsd: 5, capSource: 'channel', capError: null, committedUsd: null, expectedTotalUsd: 11.67, over: true, enforced: false, includesEstimates: true, unpricedCalls: 2 });
    const l1 = derive(film('SCRIPT_REVIEW', { level: 'L1', spend: { spentUsd: 9.5, includesEstimates: false, unpricedCalls: 0 } }));
    expect(l1.cost).toMatchObject({ capUsd: 15, capSource: 'platform', over: false, enforced: true });
    // The Autopilot off: nothing checks the cap, whatever the level.
    expect(derive(film('SCRIPT_REVIEW', { level: 'L1' }), { autopilotEnabled: false }).cost.enforced).toBe(false);
    expect(derive(film('SCRIPT_REVIEW', { level: 'L1' }), { autopilotEnabled: false }).flags.autopilotOff).toBe(true);
    expect(derive(film('SCRIPT_REVIEW', { level: 'L0' }), { autopilotEnabled: false }).flags.autopilotOff).toBe(false);
  });

  it('shows no cap, and why, when the channel guide cannot be read', () => {
    const p = derive(SCENARIOS['escalation by key: the channel guide cannot be read']!.snapshot);
    expect(p.cost).toMatchObject({ capUsd: null, capSource: null, capError: "The channel's configuration cannot be read: its production section is not valid", over: false });
  });

  it('expects the spend so far plus what the steps left usually cost', () => {
    // L0 at the start: every job and the render's check, no Judge gate before it (the owner decides those).
    expect(derive(film('IDEA', { level: 'L0' })).cost.expectedTotalUsd).toBe(13.95);
    // L1 from an approved idea: the six Judge gates too.
    expect(derive(film('IDEA', { level: 'L1', fromIdea: true })).cost.expectedTotalUsd).toBe(14.85);
    expect(derive(film('IDEA', { level: 'L0' }), { unitCostsUsd: undefined }).cost.expectedTotalUsd).toBeNull();
    expect(derive(SCENARIOS['published']!.snapshot).cost.expectedTotalUsd).toBeNull();
  });
});

describe('flags and detail', () => {
  it('marks mock work on the card and on the step', () => {
    const p = derive(film('SCRIPT_REVIEW', { level: 'L0', mock: true, latest: [job('SCRIPT', 'SUCCEEDED', { isMock: true }), job('RESEARCH', 'SUCCEEDED', { isMock: true })] }));
    expect(p.flags.mock).toBe(true);
    expect(p.steps.filter((s) => s.mock).map((s) => s.step)).toEqual(['RESEARCH', 'SCRIPT']);
  });

  it('says when the channel is paused and when the film is archived', () => {
    expect(derive(film('SCRIPT_REVIEW', { channelStatus: 'PAUSED' })).flags.channelPaused).toBe(true);
    expect(derive(film('SCRIPT_REVIEW', { level: null })).flags.channelPaused).toBe(false);
    expect(derive(SCENARIOS['archived']!.snapshot).flags.archived).toBe(true);
  });

  it('gives each step its start and end in the detail view only', () => {
    const snapshot = film('SCRIPT_REVIEW', {
      level: 'L1',
      fromIdea: true,
      history: [
        { from: 'IDEA', to: 'RESEARCHING', kind: 'START', actor: 'owner@example.com', at: ago(590) },
        { from: 'RESEARCHING', to: 'RESEARCH_REVIEW', kind: 'COMPLETE', actor: 'system', at: ago(570) },
        { from: 'RESEARCH_REVIEW', to: 'RESEARCH_COMPLETE', kind: 'APPROVE', actor: 'judge', at: ago(568) },
        { from: 'RESEARCH_COMPLETE', to: 'STORY_MINING', kind: 'START', actor: 'autopilot', at: ago(567) },
        { from: 'STORY_MINING', to: 'STORY_SELECTION', kind: 'COMPLETE', actor: 'system', at: ago(555) },
      ],
    });
    const board = derive(snapshot);
    expect(board.steps.every((s) => !('startedAt' in s))).toBe(true);
    const detail = derive(snapshot, { detail: true });
    const step = (name: string) => detail.steps.find((s) => s.step === name);
    expect(step('GATE_1')).toMatchObject({ finishedAt: ago(601), decidedBy: 'owner' });
    expect(step('RESEARCH')).toMatchObject({ startedAt: ago(590), finishedAt: ago(570), decidedBy: 'code' });
    expect(step('EVALUATE')).toMatchObject({ finishedAt: ago(568), decidedBy: 'judge' });
    expect(step('COMMISSION')).toMatchObject({ startedAt: ago(568), finishedAt: ago(568), decidedBy: 'judge' });
    expect(step('SCRIPT')).toMatchObject({ startedAt: ago(567), finishedAt: null });
    expect(step('PUBLISH')).toMatchObject({ startedAt: null, finishedAt: null, decidedBy: null });
    // The detail adds to the card; it changes nothing on it.
    expect({ ...detail, steps: detail.steps.map(({ startedAt: _s, finishedAt: _f, decidedBy: _d, ...rest }) => rest) }).toEqual(board);
  });
});

describe('the board', () => {
  const card = (name: string, id: string) => ({ ...derive(SCENARIOS[name]!.snapshot, SCENARIOS[name]!.ctx), id });

  it('orders stuck first, then what needs the owner (oldest first), then what moves (least left first), then finished', () => {
    const cards = [
      card('published', 'f1'),
      card('SCRIPT_DRAFT: the job runs', 'w-script'),
      card('render running: 60% of the frames', 'w-render'),
      card("SCRIPT_REVIEW at L0: the owner's gate", 'o-new'),
      { ...card("STORY_REVIEW at L0: the owner's gate", 'o-old'), waitingOn: { ...card("STORY_REVIEW at L0: the owner's gate", 'o-old').waitingOn, since: ago(900) } },
      card('failed for good: the research', 's-failed'),
      card('escalation by key: over budget', 'o-budget'),
    ];
    expect([...cards].sort(compareForBoard).map((c) => c.id)).toEqual(['s-failed', 'o-old', 'o-new', 'o-budget', 'w-render', 'w-script', 'f1']);
    expect([...cards].reverse().sort(compareForBoard).map((c) => c.id)).toEqual(['s-failed', 'o-old', 'o-new', 'o-budget', 'w-render', 'w-script', 'f1']);
    expect(boardCounts(cards)).toEqual({ total: 7, needsYou: 4, stuck: 1, working: 2, finished: 1 });
  });

  it('counts a production once: it needs the owner, it is moving, or it is finished', () => {
    const cards = names.map((name, i) => card(name, String(i)));
    const counts = boardCounts(cards);
    expect(counts.needsYou + counts.working + counts.finished).toBe(counts.total);
    expect(counts.needsYou).toBe(cards.filter(needsOwner).length);
    expect(publication('PUBLISHED').status).toBe('PUBLISHED');
  });
});
