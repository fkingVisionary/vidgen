import { EPISODE_PROGRESS_WORDS as W, storyLaneOf, wholeEpisodeBudgetUsd, type EpisodeCost, type StoryFacts } from '@docengine/core';
import { EPISODE_ORDER_OVERRIDDEN, EPISODE_ORDER_SENT_BACK, EPISODE_PACKAGING_ESTIMATE_USD, FIX_TAIL_USD, STEP_ESTIMATES_USD } from '@docengine/judge';
import { describe, expect, it } from 'vitest';
import {
  HOLD_ESTIMATES,
  STORY_ESTIMATE_USD,
  STORY_STEP_ESTIMATES_USD,
  budgetViewOf,
  cutView,
  escalationOf,
  expectedBeforeStartUsd,
  expectedTotalUsdOf,
  heldOver,
  heldStoryOf,
  listedStep,
  needsYouOf,
  openHoldOf,
  orderWhy,
  ownerMovesStories,
  restLaterUsdOf,
  standingEscalation,
} from './episode-views.ts';

/** V4's derivations in the read model that are not core's: needs you, the hold over a story, the order's why, the cost. */

const at = new Date('2026-12-01T10:00:00Z');

describe('cutView: the captions of a cut (KI-988)', () => {
  const cut = {
    id: 'cut-1',
    episodeId: 'episode-1',
    version: 1,
    status: 'READY',
    orderVersion: 1,
    manifestHash: 'h',
    assetId: 'master',
    srtAssetId: 'srt',
    vttAssetId: 'vtt',
    chapters: [],
    loudness: null,
    qaReportId: null,
    durationMs: 1000,
    createdAt: at,
  };
  const view = (manifest: unknown, o: object = {}) => cutView({ ...cut, ...o, manifest } as unknown as Parameters<typeof cutView>[0]);
  const captionBurn = { key: 'k', version: 'caption-burn.3', cues: 3, events: 5, ms: 10, skipRoles: [] };

  it('lays no caption file over a picture that has the captions burned in; the file stays to download', () => {
    expect(view({ captionBurn })).toMatchObject({ srtUrl: '/api/media/srt', vttUrl: null });
    // As the page loads it: the copy to watch and the burn alone, the copy played.
    expect(view({ watch: null, captionBurn })).toMatchObject({ videoUrl: '/api/media/master', srtUrl: '/api/media/srt', vttUrl: null });
  });

  it.each([[{ captionBurn: null }], [{ watch: null, captionBurn: null }], [{}], [null]])('lays it over one that has none: %j', (manifest) => {
    expect(view(manifest)).toMatchObject({ srtUrl: '/api/media/srt', vttUrl: '/api/media/vtt' });
    expect(view(manifest, { srtAssetId: null, vttAssetId: null })).toMatchObject({ srtUrl: null, vttUrl: null });
  });
});

describe('escalationOf', () => {
  it('reads an open escalation from the Autopilot’s newest action, classified by its code', () => {
    expect(escalationOf({ data: { action: 'ESCALATED', gate: 'RESEARCH', code: 'judge-escalated', key: 'k', judgementId: 'j' }, message: 'The Judge could not decide.', created_at: at })).toEqual({ kind: 'judge-escalated', message: 'The Judge could not decide.', at });
    expect(escalationOf({ data: { action: 'ESCALATED', code: 'cost-overrun' }, message: 'm', created_at: at })?.kind).toBe('budget');
  });
  it('anything else is not one', () => {
    expect(escalationOf({ data: { action: 'APPROVED', gate: 'ANIMATION', segment: true }, message: 'm', created_at: at })).toBeNull();
    expect(escalationOf(undefined)).toBeNull();
  });
});

describe('standingEscalation: a failed step is not the owner’s once it is being done again (KI-511)', () => {
  const failed = { kind: 'render-failed' as const, message: 'The animated render of storyboard v1 failed at its first try: boom.', at };
  const later = new Date(at.getTime() + 60_000);
  const earlier = new Date(at.getTime() - 60_000);
  const none = { jobsActive: false, render: null, renderAgain: false };
  it('stands while nothing is done about it', () => {
    expect(standingEscalation(failed, none)).toBe(failed);
    expect(standingEscalation(failed, { ...none, render: { status: 'FAILED', createdAt: at } })).toBe(failed);
    // The render it failed on (or an older one) is no new render.
    expect(standingEscalation(failed, { ...none, render: { status: 'SUCCEEDED', createdAt: earlier } })).toBe(failed);
  });
  it('is not the owner’s while the story renders again (queued, running or finished and waiting for the Judge), or once they asked for it again', () => {
    // PILOT-DRY-2: rendered again from the Animation page at 00:27:49, queued behind K3 until 00:51:24, judged at 01:32:43.
    for (const status of ['QUEUED', 'RUNNING', 'SUCCEEDED']) expect(standingEscalation(failed, { ...none, render: { status, createdAt: later } }), status).toBeNull();
    expect(standingEscalation(failed, { ...none, render: { status: 'FAILED', createdAt: later } })).toBe(failed);
    expect(standingEscalation(failed, { ...none, jobsActive: true })).toBeNull();
    expect(standingEscalation(failed, { ...none, renderAgain: true })).toBeNull();
    expect(standingEscalation({ ...failed, kind: 'job-failed' }, { ...none, jobsActive: true })).toBeNull();
  });
  it('is not the owner’s once they sent the finished render back with their words, whatever it was about (KI-984)', () => {
    for (const kind of ['render-failed', 'other', 'budget'] as const) expect(standingEscalation({ ...failed, kind }, { ...none, fixAsked: true }), kind).toBeNull();
    expect(standingEscalation(failed, { ...none, fixAsked: false })).toBe(failed);
  });
  it('leaves every other escalation as it is: a budget or a send-back used up is the owner’s whatever runs', () => {
    const budget = { kind: 'budget' as const, message: 'over its cap', at };
    expect(standingEscalation(budget, { jobsActive: true, render: { status: 'QUEUED', createdAt: later }, renderAgain: true })).toBe(budget);
    expect(standingEscalation(null, none)).toBeNull();
  });
});

describe('heldOver', () => {
  it('is the story the hold’s sentence names, never every story of an order question', () => {
    const research = { kind: 'research' as const, message: 'The Judge did not decide the commission of K2 "The Rat Bounty". Approve its research on the story’s project to keep it, or replace it' };
    expect(heldOver(research, 'K2')).toBe(true);
    expect(heldOver(research, 'K1')).toBe(false);
    expect(heldOver({ ...research, message: 'K12 "x"' }, 'K1')).toBe(false);
    expect(heldOver({ kind: 'order', message: 'Running order v1 with K1, K2 and K3: no other order' }, 'K2')).toBe(false);
    expect(heldOver(null, 'K2')).toBe(false);
  });
  it('is the one story its REPLACE choice would replace, whatever its sentence says', () => {
    const hold = { kind: 'runtime' as const, message: 'K1 and K2 run long', choices: [{ action: 'CONTINUE' }, { action: 'REPLACE', candidateKey: 'K2' }] };
    expect(heldOver(hold, 'K2')).toBe(true);
    expect(heldOver(hold, 'K1')).toBe(false);
  });
});

describe('needsYouOf', () => {
  const member = (o: Partial<Parameters<typeof needsYouOf>[0]['members'][number]> = {}) => ({ n: 2, title: 'The Rat Bounty', projectId: 'p2', escalation: null, names: [], ...o });

  it('the hold first, answered on the page', () => {
    const needs = needsYouOf({ status: 'COMMISSIONING', hold: { sentence: 'Replace “The Rat Bounty” or decide it yourself.', at: at.toISOString() }, finding: false, members: [] });
    expect(needs).toEqual([{ kind: 'HOLD', title: W.needs.hold, detail: 'Replace “The Rat Bounty” or decide it yourself.', story: null, href: null, action: W.needs.answerAction, since: at.toISOString() }]);
  });

  it('an L0 frame hold (L0-FRAME, KI-640): its step is done on the frame’s own page, which it links to; any other hold is answered here', () => {
    const hold = (code: string | null) => ({ sentence: 'The presenter’s lines …', at: at.toISOString(), code });
    const need = (code: string | null, frameProjectId?: string) => needsYouOf({ status: 'PRODUCING', hold: hold(code), ...(frameProjectId ? { frameProjectId } : {}), finding: false, members: [] })[0];
    expect(need('frame-script', 'f1')).toEqual({ kind: 'HOLD', title: W.needs.hold, detail: 'The presenter’s lines …', story: null, href: '/projects/f1/script', action: 'Read the lines', since: at.toISOString() });
    expect(need('frame-voice', 'f1')).toMatchObject({ href: '/projects/f1/voice?tab=generate&scope=full', action: 'Have the lines voiced' });
    expect(need('frame-voice-review', 'f1')).toMatchObject({ href: '/projects/f1/voice#narration-gate', action: 'Listen and approve' });
    expect(need('first-script', 'f1')).toMatchObject({ href: null, action: W.needs.answerAction });
    expect(need(null, 'f1')).toMatchObject({ href: null, action: W.needs.answerAction });
    // Without the frame project to link to: answered here, as before.
    expect(need('frame-script')).toMatchObject({ href: null, action: W.needs.answerAction });
    // KI-937: a failed step of the presenter's that could not be tried again from the episode links to their own page.
    expect(need('frame-retry-refused', 'f1')).toMatchObject({ kind: 'HOLD', href: '/projects/f1', action: "Open the presenter's parts" });
    expect(need('frame-retry-refused')).toMatchObject({ href: null, action: W.needs.answerAction });
  });

  it('Gate 1 (unless stories are still being found) and Gate 2', () => {
    expect(needsYouOf({ status: 'PITCHED', hold: null, finding: false, members: [] }).map((n) => n.kind)).toEqual(['GATE_1']);
    expect(needsYouOf({ status: 'PITCHED', hold: null, finding: true, members: [] })).toEqual([]);
    expect(needsYouOf({ status: 'AWAITING_APPROVAL', hold: null, finding: false, members: [] }).map((n) => n.kind)).toEqual(['GATE_2']);
  });

  it('names to check on each member’s voice page, and each escalation on its project, in plain words', () => {
    const needs = needsYouOf({
      status: 'NARRATING',
      hold: null,
      finding: false,
      titles: { K2: 'The Rat Bounty' },
      members: [member({ names: ['Wipperzeit', 'Diocletian'] }), member({ n: null, title: 'x', projectId: 'f', names: ['Paracelsus'] }), member({ n: 3, title: 'The Edict', projectId: 'p3', escalation: { kind: 'budget', message: 'The VOICE step of K2 would take it over its cap (12 USD). Raise it.', at } })],
    });
    expect(needs).toEqual([
      { kind: 'NAMES', title: 'Check how 2 names are said in “The Rat Bounty”', detail: 'Wipperzeit · Diocletian', story: 2, href: '/projects/p2/voice?tab=pronunciation', action: W.needs.namesAction, since: null, projectId: 'p2', card: 'EPISODE_PRONUNCIATION' },
      { kind: 'NAMES', title: "Check how 1 name is said in the presenter's parts", detail: 'Paracelsus', story: null, href: '/projects/f/voice?tab=pronunciation', action: W.needs.namesAction, since: null, projectId: 'f', card: 'EPISODE_PRONUNCIATION' },
      { kind: 'STORY', title: '“The Edict”: its next step costs more than its budget allows', detail: 'The voice step of The Rat Bounty would take it over its cap ($12).', story: 3, href: '/projects/p3', action: W.needs.storyAction, since: at.toISOString(), projectId: 'p3', card: 'BUDGET_STOP' },
    ]);
    for (const n of needs) expect(`${n.title} ${n.detail}`).not.toMatch(/\b[A-Z]{2,}_[A-Z]+\b|\bK\d\b/);
  });

  it("a member's failed step is named, never its error (KI-369)", () => {
    const ffmpeg = 'ffmpeg exited with code 1: [libx264 @ 0x55d] height not divisible by 2 (1080x607)';
    const needs = needsYouOf({
      status: 'PRODUCING',
      hold: null,
      finding: false,
      members: [
        member({ escalation: { kind: 'job-failed', message: `ANIMATION_RENDER failed in VISUAL_PLAN_APPROVED: ${ffmpeg}. Retry it or rewind the project.`, at } }),
        member({ n: 3, title: 'The Edict', projectId: 'p3', escalation: { kind: 'render-failed', message: `The animated render of storyboard v2 failed: ${ffmpeg}. Render it again from the Animation page.`, at } }),
        member({ n: null, title: 'x', projectId: 'f', escalation: { kind: 'job-failed', message: `VOICE failed in SCRIPT_APPROVED: ${ffmpeg}. Retry it or rewind the project.`, at } }),
      ],
    });
    expect(needs.map((n) => n.detail)).toEqual([
      'Rendering “The Rat Bounty” stopped with an error, even after trying again.',
      'Rendering “The Edict” stopped with an error, even after trying again.',
      'Recording the presenter’s lines stopped with an error, even after trying again.',
    ]);
    for (const n of needs) expect(`${n.title} ${n.detail}`).not.toMatch(/ffmpeg|libx264|exited/);
  });

  it('a pronunciation escalation with its names listed is said once; an ended episode asks nothing more', () => {
    expect(needsYouOf({ status: 'NARRATING', hold: null, finding: false, members: [member({ names: ['A'], escalation: { kind: 'pronunciation', message: 'm', at } })] }).map((n) => n.kind)).toEqual(['NAMES']);
    expect(needsYouOf({ status: 'CANCELLED', hold: null, finding: false, members: [member({ names: ['A'] })] })).toEqual([]);
  });
});

describe('KI-656: at L0 a story waiting for its owner’s step is said so, and Needs you lists it', () => {
  const channel = (o: { status?: 'ACTIVE' | 'PAUSED' | 'ARCHIVED'; autonomyLevel?: 'L0' | 'L1' | 'L2' } = {}) => ({ status: 'ACTIVE' as const, autonomyLevel: 'L0' as const, ...o });
  const member = (o: Partial<Parameters<typeof needsYouOf>[0]['members'][number]> = {}) => ({ n: 1, title: 'The Rat Bounty', projectId: 'p1', escalation: null, names: [], ...o });
  /** A story's lane as the read model says it, at L0 (`owner`) or not. */
  const lane = (o: Partial<StoryFacts>) => storyLaneOf({ n: 1, episodeStatus: 'SCRIPTING', status: 'SCRIPT_REVIEW', ...o });

  it('nobody but the owner moves the stories while they are made: at L0, or with the Autopilot off, read as the channel note reads it', () => {
    for (const status of ['COMMISSIONING', 'SCRIPTING', 'ORDERING', 'NARRATING', 'PRODUCING'] as const) expect(ownerMovesStories(status, channel(), true), status).toBe(true);
    expect(ownerMovesStories('NARRATING', channel({ autonomyLevel: 'L1' }), true)).toBe(false);
    expect(ownerMovesStories('NARRATING', channel({ autonomyLevel: 'L2' }), true)).toBe(false);
    expect(ownerMovesStories('NARRATING', channel({ autonomyLevel: 'L1' }), false)).toBe(true);
    // A paused or archived channel holds the episode (its note says so); before and after the stories, nothing is theirs.
    expect(ownerMovesStories('NARRATING', channel({ status: 'PAUSED' }), true)).toBe(false);
    expect(ownerMovesStories('NARRATING', channel({ status: 'ARCHIVED' }), true)).toBe(false);
    for (const status of ['PITCHING', 'PITCHED', 'ASSEMBLING', 'QA', 'AWAITING_APPROVAL', 'PUBLISHED', 'CANCELLED'] as const) expect(ownerMovesStories(status, channel(), true), status).toBe(false);
    expect(ownerMovesStories('NARRATING', null, true)).toBe(false);
  });

  it('one item per story waiting for its owner, after the hold, the names and the escalations, in lane order, linked to the page and tab', () => {
    const needs = needsYouOf({
      status: 'PRODUCING',
      hold: null,
      finding: false,
      members: [
        member({ step: { kind: 'APPROVE', gate: 'SCRIPT' } }),
        member({ n: 2, title: 'The Edict', projectId: 'p2', step: { kind: 'START', job: 'VOICE' } }),
        member({ n: 3, title: 'The Clipping Years', projectId: 'p3', names: ['Wipperzeit'] }),
        member({ n: 4, title: 'The Tulip Crash', projectId: 'p4', step: { kind: 'APPROVE', gate: 'VOICE' } }),
        member({ n: 5, title: 'Stone Money', projectId: 'p5', step: { kind: 'START', job: 'ANIMATION_RENDER' } }),
        member({ n: null, title: 'x', projectId: 'f', step: { kind: 'APPROVE', gate: 'SCRIPT' } }),
      ],
    });
    expect(needs).toEqual([
      { kind: 'NAMES', title: 'Check how 1 name is said in “The Clipping Years”', detail: 'Wipperzeit', story: 3, href: '/projects/p3/voice?tab=pronunciation', action: W.needs.namesAction, since: null, projectId: 'p3', card: 'EPISODE_PRONUNCIATION' },
      { kind: 'STEP', title: '“The Rat Bounty”: approve its script', detail: null, story: 1, href: '/projects/p1/script', action: 'Open the script', since: null, projectId: 'p1', card: 'STAGE_GATE' },
      { kind: 'STEP', title: '“The Edict”: have it voiced', detail: null, story: 2, href: '/projects/p2/voice?tab=generate&scope=full', action: 'Open the narration', since: null, projectId: 'p2', card: 'NEXT_STEP' },
      { kind: 'STEP', title: '“The Tulip Crash”: approve its narration', detail: null, story: 4, href: '/projects/p4/voice#narration-gate', action: 'Open the narration', since: null, projectId: 'p4', card: 'STAGE_GATE' },
      { kind: 'STEP', title: '“Stone Money”: start its animation', detail: null, story: 5, href: '/projects/p5/animation#render', action: 'Open the animation', since: null, projectId: 'p5', card: 'NEXT_STEP' },
    ]);
    for (const n of needs) expect(`${n.title} ${n.action}`).not.toMatch(/\b[A-Z]{2,}_[A-Z]+\b|\bK\d\b/);
    // The hold comes first; an ended episode asks nothing more.
    const held = needsYouOf({ status: 'PRODUCING', hold: { sentence: 'Keep it or re-plan it.', at: at.toISOString() }, finding: false, members: [member({ step: { kind: 'START', job: 'VISUAL_PLAN' } })] });
    expect(held.map((n) => [n.kind, n.href])).toEqual([
      ['HOLD', null],
      ['STEP', '/projects/p1/storyboard#plan'],
    ]);
    expect(needsYouOf({ status: 'CANCELLED', hold: null, finding: false, members: [member({ step: { kind: 'APPROVE', gate: 'SCRIPT' } })] })).toEqual([]);
  });

  it('KI-984: a hold that a "Fix this" came to is about that story, as the hold on its finished render is', () => {
    const id = '01900000-0000-7000-8000-00000000000a';
    expect(heldStoryOf(`member-escalated:${id}:ev`)).toEqual({ projectId: id, again: false });
    for (const key of [`story-render:${id}:ev:ch`, `story-render-budget:${id}:ev:ch`, `first-watch-budget:${id}:ch`, `first-watch-refused:${id}:board`, `story-earlier:${id}:ev`]) expect(heldStoryOf(key), key).toEqual({ projectId: id, again: true });
    for (const key of [null, undefined, '', `fix-render-budget:cut:${id}`, `story-rewound:${id}:3`, 'member-escalated:K1:ev']) expect(heldStoryOf(key), String(key)).toBeNull();
  });

  it('KI-658: a story whose step failed is listed to try it again, the step named and never its error', () => {
    const needs = needsYouOf({
      status: 'NARRATING',
      hold: null,
      finding: false,
      members: [member({ step: { kind: 'RETRY', job: 'VOICE' } }), member({ n: 2, title: 'Stone Money', projectId: 'p2', step: { kind: 'RETRY', job: 'ANIMATION_RENDER' } })],
    });
    expect(needs).toEqual([
      { kind: 'STEP', title: '“The Rat Bounty”: try its narration again', detail: `Recording the narration of “The Rat Bounty” stopped with an error. ${W.you.retryVoice}`, story: 1, href: '/projects/p1#jobs', action: 'Open its jobs', since: null, projectId: 'p1', card: 'JOB_FAILED' },
      // KI-984: the way that keeps what is paid: the Retry on the failed render, never the form that starts over.
      { kind: 'STEP', title: '“Stone Money”: try its animation again', detail: `Rendering “Stone Money” stopped with an error. ${W.you.retryRender}`, story: 2, href: '/projects/p2/animation#open-render', action: 'Open the animation', since: null, projectId: 'p2', card: 'RENDER_FAILED' },
    ]);
    for (const n of needs) expect(`${n.title} ${n.detail} ${n.action}`).not.toMatch(/\b[A-Z]{2,}_[A-Z]+\b|\bK\d\b/);
    // Read from its lane at L0, as the episode's page lists it; above L0 its Autopilot escalates it instead.
    const failed = { lane: lane({ owner: true, status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT' }), held: false, projectId: 'p1' };
    expect(failed.lane).toMatchObject({ state: 'FAILED', doing: 'Failed: try writing its script again' });
    expect(listedStep(failed, null)).toEqual({ kind: 'RETRY', job: 'SCRIPT' });
    expect(listedStep({ lane: lane({ status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT' }), held: false, projectId: 'p1' }, null)).toBeNull();
    // An escalation says the failure in its own words (and is listed as one), and the hold over it asks for it: not twice.
    expect(listedStep({ lane: lane({ owner: true, status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', escalation: { kind: 'job-failed' } }), held: false, projectId: 'p1' }, null)).toBeNull();
    expect(listedStep({ lane: lane({ owner: true, status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT', held: true }), held: true, projectId: 'p1' }, null)).toBeNull();
    // A failed research is the episode's: its Director replaces the story.
    expect(listedStep({ lane: lane({ owner: true, episodeStatus: 'COMMISSIONING', status: 'FAILED', failedFromStatus: 'RESEARCHING' }), held: false, projectId: 'p1' }, null)).toBeNull();
  });

  it('the lane’s step is listed, except for a story the open hold is about, or the one a stop of "Make one story first" asks about', () => {
    const waiting = { lane: lane({ owner: true }), held: false, projectId: 'p1' };
    expect(waiting.lane).toMatchObject({ state: 'YOU', doing: 'Waits for you: approve its script' });
    expect(listedStep(waiting, null)).toEqual({ kind: 'APPROVE', gate: 'SCRIPT' });
    expect(listedStep(waiting, 'p2')).toEqual({ kind: 'APPROVE', gate: 'SCRIPT' });
    expect(listedStep(waiting, 'p1')).toBeNull();
    const held = { lane: lane({ owner: true, held: true }), held: true, projectId: 'p1' };
    expect(held.lane).toMatchObject({ state: 'YOU', doing: W.held });
    expect(listedStep(held, null)).toBeNull();
    // KI-968: but its failed render is listed beside the hold and the stop: their card only asks about the finished one.
    const failed = { owner: true, status: 'STORYBOARD_APPROVED', render: { status: 'FAILED', passed: false } } as const;
    const retry = { kind: 'RETRY', job: 'ANIMATION_RENDER' };
    expect(listedStep({ lane: lane({ ...failed, held: true }), held: true, projectId: 'p1' }, 'p1')).toEqual(retry);
    expect(listedStep({ lane: lane(failed), held: false, projectId: 'p1' }, 'p1')).toEqual(retry);
    expect(listedStep({ lane: lane({ ...failed, held: true, running: ['ANIMATION_RENDER'] }), held: true, projectId: 'p1' }, 'p1')).toBeNull();
    // Its names or its escalation ask for it in their own words; something of its own queued is not theirs yet.
    expect(listedStep({ lane: lane({ owner: true, episodeStatus: 'NARRATING', status: 'SCRIPT_APPROVED', names: 1 }), held: false, projectId: 'p1' }, null)).toBeNull();
    expect(listedStep({ lane: lane({ owner: true, escalation: { kind: 'judge-escalated' } }), held: false, projectId: 'p1' }, null)).toBeNull();
    expect(listedStep({ lane: lane({ owner: true, queued: ['SCRIPT'] }), held: false, projectId: 'p1' }, null)).toBeNull();
    // A planned wait of the episode is nobody's step.
    expect(listedStep({ lane: lane({ owner: true, status: 'SCRIPT_APPROVED' }), held: false, projectId: 'p1' }, null)).toBeNull();
  });

  it('at L1 nothing changes: the Judge has the gate, the start is its turn, and nothing is listed', () => {
    const l1 = { lane: lane({}), held: false, projectId: 'p1' };
    expect(l1.lane).toMatchObject({ state: 'JUDGE', doing: 'The Judge is reading the script' });
    expect(listedStep(l1, null)).toBeNull();
    expect(listedStep({ lane: lane({ status: 'STORY_APPROVED' }), held: false, projectId: 'p1' }, null)).toBeNull();
    expect(needsYouOf({ status: 'SCRIPTING', hold: null, finding: false, members: [member({ step: listedStep(l1, null) })] })).toEqual([]);
  });
});

describe('orderWhy', () => {
  it('the first order, one the Judge sent back, one the owner went on with, one written again', () => {
    expect(orderWhy(1, [])).toBe(W.order.first);
    expect(orderWhy(2, [{ type: EPISODE_ORDER_SENT_BACK, orderVersion: 1 }])).toBe(W.order.sentBack);
    expect(orderWhy(1, [{ type: EPISODE_ORDER_OVERRIDDEN, orderVersion: 1 }])).toBe(W.order.overridden);
    expect(orderWhy(3, [{ type: EPISODE_ORDER_SENT_BACK, orderVersion: 1 }])).toBe(W.order.redone);
  });
});

describe('budgetViewOf: the cost against the cap', () => {
  const cost: EpisodeCost = { spentUsd: 29.95, capUsd: 66, capSource: 'episode', capError: null, committedUsd: null, expectedTotalUsd: null, over: false, enforced: true, includesEstimates: true, unpricedCalls: 0 };
  const members = [
    { projectId: 's2', role: 'STORY' as const, archived: false, finished: false, open: true, spentUsd: 9.75, grantsUsd: 0, capUsd: 18, headroomUsd: 8.25 },
    { projectId: 'f', role: 'FRAME' as const, archived: false, finished: false, open: true, spentUsd: 1.9, grantsUsd: 0, capUsd: 6, headroomUsd: 4.1 },
    { projectId: 's1', role: 'STORY' as const, archived: false, finished: true, open: false, spentUsd: 11.2, grantsUsd: 2, capUsd: 20, headroomUsd: 0 },
    { projectId: 'old', role: 'STORY' as const, archived: true, finished: false, open: false, spentUsd: 7.1, grantsUsd: 0, capUsd: 18, headroomUsd: 0 },
  ];
  it('spent, committed and headroom, with each member against its own cap, the presenter first then the stories in order', () => {
    const v = budgetViewOf(cost, { committedUsd: 52.1, headroomUsd: 13.9, members }, new Map([['s1', 1], ['s2', 2], ['old', 3]]));
    expect(v).toMatchObject({ spentUsd: 29.95, capUsd: 66, committedUsd: 52.1, headroomUsd: 13.9, includesEstimates: true, unreadable: null });
    expect(v.members.map((m) => [m.label, m.story, m.spentUsd, m.capUsd, m.grantsUsd])).toEqual([
      ["The presenter's parts", null, 1.9, 6, 0],
      ['Story 1', 1, 11.2, 20, 2],
      ['Story 2', 2, 9.75, 18, 0],
      ['A replaced story', null, 7.1, 18, 0],
    ]);
    // KI-1008: what is set aside and not spent yet, so the page can say why the money free is less than what is unspent;
    // none for a story that is done, or out.
    expect(v.members.map((m) => m.asideUsd)).toEqual([4.1, undefined, 8.25, undefined]);
  });
  it('an episode that ended (stopped, KI-367): its stories, archived with it, keep their numbers; a story it replaced is still said so', () => {
    const archived = members.map((x) => ({ ...x, archived: true, open: false, headroomUsd: 0 }));
    const v = budgetViewOf(cost, { committedUsd: 29.95, headroomUsd: 0, members: archived }, new Map([['s1', 1], ['s2', 2]]), null, true);
    expect(v.members.map((m) => [m.label, m.story])).toEqual([
      ["The presenter's parts", null],
      ['Story 1', 1],
      ['Story 2', 2],
      ['A replaced story', null],
    ]);
  });
  it('an unreadable budget shows the spend and says why committed is not shown', () => {
    expect(budgetViewOf(cost, null, new Map())).toMatchObject({ spentUsd: 29.95, committedUsd: null, headroomUsd: null, members: [], unreadable: W.budgetUnreadable });
  });
});

describe('the expected cost, an estimate from what the app already estimates (KI-278)', () => {
  it("a story's seven steps at what they usually cost, each with its Judge's check; the presenter at its share", () => {
    // KI-934: the storyboard and the render at what they measure (3.40 and 15), not the Autopilot's $1 placeholders.
    expect(STORY_STEP_ESTIMATES_USD).toEqual({ RESEARCH: 4.5, COMMISSION: 0.15, STORY: 3.3, SCRIPT: 2.15, NARRATION: 2.15, STORYBOARD: 3.55, RENDER: 15.15 });
    expect(STORY_ESTIMATE_USD).toBe(30.95);
    // The pilot before Start: three stories and the presenter's $6 reserve.
    expect(expectedBeforeStartUsd(3)).toBe(98.85);
    expect(expectedBeforeStartUsd(5)).toBe(160.75);
  });
  it('KI-934: a new story is expected at what one measures ($25 to $35), never at half of it', () => {
    expect(STORY_ESTIMATE_USD).toBeGreaterThanOrEqual(25);
    expect(STORY_ESTIMATE_USD).toBeLessThanOrEqual(35);
  });

  const members = [
    { projectId: 'f', role: 'FRAME' as const, archived: false, finished: false, open: true, spentUsd: 0.35, grantsUsd: 0, capUsd: 6, headroomUsd: 5.65 },
    { projectId: 's1', role: 'STORY' as const, archived: false, finished: true, open: false, spentUsd: 11.2, grantsUsd: 0, capUsd: 16, headroomUsd: 0 },
    { projectId: 's2', role: 'STORY' as const, archived: false, finished: false, open: true, spentUsd: 9, grantsUsd: 0, capUsd: 16, headroomUsd: 7 },
    { projectId: 's3', role: 'STORY' as const, archived: false, finished: false, open: true, spentUsd: 15, grantsUsd: 0, capUsd: 16, headroomUsd: 1 },
    { projectId: 'old', role: 'STORY' as const, archived: true, finished: false, open: false, spentUsd: 4.6, grantsUsd: 0, capUsd: 16, headroomUsd: 0 },
  ];
  it('during the run: spent, each open story’s steps not done (not held to its share, KI-934), and the presenter’s share left', () => {
    const spent = 0.35 + 11.2 + 9 + 15 + 4.6;
    const v = expectedTotalUsdOf({
      spentUsd: spent,
      storiesTarget: 3,
      lanes: [
        { projectId: 's1', left: [] },
        { projectId: 's2', left: ['STORYBOARD', 'RENDER'] },
        { projectId: 's3', left: ['STORYBOARD', 'RENDER'] },
      ],
      budget: { members },
    });
    // s2 and s3: a storyboard and a render each (3.55 + 15.15), though s3's share has $1 left: it will stop, ask and be
    // given more. The presenter: $5.65 of its share left.
    expect(v).toBe(Math.round((spent + 18.7 + 18.7 + 5.65) * 100) / 100);
  });
  it('before the stories are picked: every story at its estimate; a place no story fills yet, a whole story', () => {
    const frameOnly = { members: [members[0]!] };
    expect(expectedTotalUsdOf({ spentUsd: 0.35, storiesTarget: 3, lanes: [], budget: frameOnly })).toBe(expectedBeforeStartUsd(3));
    expect(expectedTotalUsdOf({ spentUsd: 0.35, storiesTarget: 3, lanes: [{ projectId: null, left: [] }], budget: frameOnly })).toBe(Math.round((0.35 + 30.95 + 5.65) * 100) / 100);
  });
});

describe('openHoldOf: a hold about one story’s render links to that story (KI-910)', () => {
  const P = '00000000-0000-7000-8000-0000000000a1';
  const e = { holdReason: 'config: Story K2 “The Mouse Utopia” is rendered', heldAt: at };
  const escalation = (code: string, key: string) => ({ data: { episodeId: '00000000-0000-7000-8000-0000000000e1', kind: 'config' as const, code, key, status: 'PRODUCING' as const, message: 'Story K2 "The Mouse Utopia" is rendered: keep it as the story in the episode, or re-plan it on its storyboard page and render it again. The Judge only advised on it (PASS): fine', choices: [] } });

  it('its Animation page for a render the owner keeps or re-plans; nothing for any other hold', () => {
    expect(openHoldOf(e, escalation('render-escalated', `member-escalated:${P}:event-1`), { K2: 'The Mouse Utopia' }, [])).toMatchObject({ code: 'render-escalated', storyHref: `/projects/${P}/animation` });
    expect(openHoldOf(e, escalation('budget', 'budget:commission:K3'), {}, [])).toMatchObject({ storyHref: null });
    // A key that names no story's project is never guessed at.
    expect(openHoldOf(e, escalation('render-escalated', 'member-escalated:not-a-project'), {}, [])).toMatchObject({ storyHref: null });
    expect(openHoldOf(e, undefined, {}, [])).toMatchObject({ storyHref: null });
  });
});

describe('openHoldOf: the money a hold says is the money the page says', () => {
  const held = (kind: 'budget' | 'first-watch', code: string, message: string, choices: { action: 'CONTINUE' | 'CHANGE'; label: string }[]) => ({
    e: { holdReason: `${kind}: ${message}`, heldAt: at },
    escalation: { data: { episodeId: '00000000-0000-7000-8000-0000000000e1', kind, code, key: `${code}:1`, status: 'COMMISSIONING' as const, message, choices } },
  });
  const TITLES = { K5: 'The Great Hanoi Rat Hunt', K7: 'Prohibition in Chicago' };

  it('a budget hold names one figure for the whole episode, the one "Make the rest" names from the same estimate; "Go on" is priced for every story it starts', () => {
    // Story 1 cost $79.20 of an $88 budget; three stories of a $16 share each are still to start.
    const { e, escalation } = held(
      'budget',
      'budget',
      'The episode\'s budget does not cover K7 "Prohibition in Chicago": committing 16 USD would take the episode over its cap (79.2 of 88 USD committed). A budget of 96 USD covers it, and 128 USD covers the 3 stories still to start',
      [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }],
    );
    // What the page's budget expects the episode to cost in all: what is spent, three stories at their estimate, and
    // what is left of the presenter's share (expectedTotalUsdOf).
    const expected = Math.round((79.2 + 3 * STORY_ESTIMATE_USD + 5.4) * 100) / 100;
    const enough = wholeEpisodeBudgetUsd(expected, 79.2 + 3 * 16);
    const hold = openHoldOf(e, escalation, TITLES, [], { expectedTotalUsd: expected })!;
    expect(hold.sentence).toBe(
      `There is not enough left in this episode’s budget to start “Prohibition in Chicago”. It needs to be at least $96 to start it. To start all 3 stories still to come and finish the episode, it needs to be about $${enough} (an estimate of what the whole episode costs).`,
    );
    expect(enough).toBeGreaterThan(128);
    // Three stories' research, as HOLD_ESTIMATES prices one.
    expect(hold.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: I have raised its budget', aboutUsd: 3 * HOLD_ESTIMATES.researchUsd }]);
    expect(hold.details).toBeNull();
    // With no estimate (a budget that cannot be read) it says what starting them sets aside, as before.
    expect(openHoldOf(e, escalation, TITLES, [])!.sentence).toMatch(/It needs to be at least \$96 to start it, or \$128 to start all 3 stories still to come\.$/);
    expect(openHoldOf(e, escalation, TITLES, [], { expectedTotalUsd: null })!.sentence).toMatch(/or \$128 to start all 3 stories still to come\.$/);
  });

  it('"Make the rest" carries what it starts straight away and about what then runs by itself, each from the estimates the studio checks its own calls against', () => {
    const { e, escalation } = held('first-watch', 'first-watch', 'Story K5 "The Great Hanoi Rat Hunt" is finished and passed the Judge: watch it before the other stories are made', [
      { action: 'CONTINUE', label: 'Make the rest: start the other stories' },
      { action: 'CHANGE', label: 'Fix this: render it again as I say' },
    ]);
    // Three more stories: a look at each once rendered and one at their order, the presenter's lines, the final check
    // with the look at the finished video, and the packaging.
    expect(restLaterUsdOf(3)).toBe(Math.round((3 * STEP_ESTIMATES_USD.JUDGE + STEP_ESTIMATES_USD.JUDGE + STEP_ESTIMATES_USD.SCRIPT + FIX_TAIL_USD + EPISODE_PACKAGING_ESTIMATE_USD) * 100) / 100);
    expect(restLaterUsdOf(3)).toBe(3.9);
    expect(restLaterUsdOf(1)).toBe(3.6);
    expect(openHoldOf(e, escalation, TITLES, [], { restStories: 3, restLaterUsd: restLaterUsdOf(3) })!.choices).toEqual([
      { action: 'CONTINUE', label: 'Make the rest', aboutUsd: 3 * STEP_ESTIMATES_USD.RESEARCH, laterUsd: 3.9 },
      { action: 'CHANGE', label: 'Fix this', aboutUsd: null },
    ]);
    // Where the Autopilot runs the stories' steps too, no "by itself" figure is given: it would name a part of it.
    expect(openHoldOf(e, escalation, TITLES, [], { restStories: 3 })!.choices[0]).toEqual({ action: 'CONTINUE', label: 'Make the rest', aboutUsd: 13.5 });
    // KI-1008: one story next instead: its own research, and the Judge's one look at its video.
    expect(openHoldOf(e, escalation, TITLES, [], { restStories: 3, restLaterUsd: restLaterUsdOf(3), nextLaterUsd: STEP_ESTIMATES_USD.JUDGE })!.choices[0]).toEqual({
      action: 'CONTINUE',
      label: 'Make the rest',
      aboutUsd: 13.5,
      laterUsd: 3.9,
      next: { aboutUsd: STEP_ESTIMATES_USD.RESEARCH, laterUsd: STEP_ESTIMATES_USD.JUDGE },
    });
  });
});

describe('KI-976: what waits for the owner says since when, whose it is, and the card it makes', () => {
  const T = (h: number) => new Date(Date.UTC(2026, 11, 26, h));
  const member = (o: Partial<Parameters<typeof needsYouOf>[0]['members'][number]> = {}) => ({ n: 2, title: 'The Edict', projectId: 'p2', escalation: null, names: [], ...o });
  const needs = (o: Partial<Parameters<typeof needsYouOf>[0]>) => needsYouOf({ status: 'NARRATING', hold: null, finding: false, members: [], ...o });

  it('since of each kind: the names’ card, the story’s step, an escalation, the hold; none for the episode’s own gate', () => {
    const [names, story, step] = needs({
      members: [
        member({ names: ['Wipperzeit'], namesSince: T(1) }),
        member({ n: 3, projectId: 'p3', escalation: { kind: 'judge-escalated', message: 'Two readings are possible.', at: T(2) } }),
        member({ n: 4, projectId: 'p4', step: { kind: 'APPROVE', gate: 'SCRIPT' }, stepSince: T(3) }),
      ],
    });
    expect([names, story, step].map((n) => [n!.kind, n!.projectId, n!.card, n!.since])).toEqual([
      ['NAMES', 'p2', 'EPISODE_PRONUNCIATION', T(1).toISOString()],
      ['STORY', 'p3', 'JUDGE_ESCALATED', T(2).toISOString()],
      ['STEP', 'p4', 'STAGE_GATE', T(3).toISOString()],
    ]);
    const [gate] = needs({ status: 'PITCHED' });
    expect(gate).toMatchObject({ kind: 'GATE_1', since: null });
    expect(gate).not.toHaveProperty('card');
  });

  it('nothing is counted twice: the hold names no card, nor does the escalation it asks about; both stay listed on the page', () => {
    const escalation = { kind: 'rounds-exhausted' as const, message: 'Sent back three times.', at: T(2) };
    const hold = { sentence: 'Keep it or replace it.', at: T(4).toISOString() };
    const list = needs({ hold, holdAbout: 'p3', members: [member({ n: 3, projectId: 'p3', escalation, asked: true }), member({ escalation })] });
    expect(list.map((n) => [n.kind, n.projectId, n.card])).toEqual([
      ['HOLD', 'p3', undefined],
      ['STORY', 'p3', undefined],
      ['STORY', 'p2', 'SEND_BACK_LIMIT'],
    ]);
    // A hold about the episode as a whole names no project.
    expect(needs({ hold })[0]).not.toHaveProperty('projectId');
  });

  it('names to check make no card while the Director’s hold asks for them; any other hold leaves them theirs', () => {
    const members = [member({ names: ['Alkmaar'] }), member({ n: null, projectId: 'f', names: ['Paracelsus'] })];
    const list = (code: string) => {
      const hold = { sentence: 'Decide how to say them.', at: T(4).toISOString(), code };
      return needs({ hold, members }).map((n) => [n.kind, n.projectId, n.card]);
    };
    expect(list('names')).toEqual([
      ['HOLD', undefined, undefined],
      ['NAMES', 'p2', undefined],
      ['NAMES', 'f', undefined],
    ]);
    expect(list('budget').slice(1)).toEqual([
      ['NAMES', 'p2', 'EPISODE_PRONUNCIATION'],
      ['NAMES', 'f', 'EPISODE_PRONUNCIATION'],
    ]);
  });

  it('at its narration’s check with nothing recorded in full, the step is to start the recording, and why', () => {
    const lane = storyLaneOf({ n: 2, episodeStatus: 'NARRATING', status: 'VOICE_REVIEW', owner: true, hasFullRun: false });
    const [step] = needs({ members: [member({ step: listedStep({ lane, held: false, projectId: 'p2' }, null) })] });
    expect(step).toMatchObject({ title: '“The Edict”: start the recording', detail: W.you.record.why, href: '/projects/p2/voice?tab=generate&scope=full', card: 'NEXT_STEP' });
  });
});
