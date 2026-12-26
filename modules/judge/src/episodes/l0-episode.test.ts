import { DECISION_KEYS, ownerHold } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { memberSnap, snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import { JUDGE_ADVISED, type AutopilotEscalationSnap, type EpisodeSnapshot, type EscalationSnap, type MemberSnap, type ResumeSnap } from './director-ctx.ts';
import { reconcileMember } from './ledger.ts';
import type { ProductionView } from './production-facts.ts';
import { decideCommissioning } from './steps/commissioning.ts';
import { FIX_UNMADE, MEMBER_ESCALATED, STORY_EARLIER, STORY_RENDER, STORY_RENDER_BUDGET, escalationOfKey, memberEscalationAnswered, storyFix } from './steps/common.ts';
import { decideFirstStory, firstMovedOn, firstScriptAnswered, firstScriptKey, firstWatchAnswered, firstWatchBudgetKey, firstWatchKey, firstWatchRefusedKey, type FirstStoryLoad } from './steps/first-story.ts';
import { advisedRenderHold, decideProducing, earlierVideoHold, type AdvisedRender, type ProducingExtra, type StoryRenderAgain } from './steps/producing.ts';
import { decideScripting } from './steps/scripting.ts';

/**
 * L0-EP (KI-615): at L0 the Judge decides nothing on an episode's stories (the Autopilot only advises on a finished
 * render) and the owner makes every step on the stories' own pages. The Director follows the owner's own decisions: a
 * person's approval of a story's research commissions it, story 1 voiced on its page passes the stop to read its
 * script, Stop 2 comes on its finished render with the Judge's advice, and a story's render the Judge only advised on
 * waits in PRODUCING for its owner to keep it.
 */

const P1 = '00000000-0000-7000-8000-0000000000a1';
const SCRIPT = '00000000-0000-7000-8000-0000000000b1';
const RENDER = '00000000-0000-7000-8000-0000000000d1';
const ADVICE = '00000000-0000-7000-8000-0000000000e1';
const NEWER = '00000000-0000-7000-8000-0000000000e2';
const EVENT_ID = '00000000-0000-7000-8000-0000000000f1';
const at = (iso: string) => new Date(iso);

const advice = (judgementId = ADVICE, eventId = EVENT_ID): AutopilotEscalationSnap => ({ eventId, code: JUDGE_ADVISED, gate: 'ANIMATION', message: 'Judge on the render: ESCALATE (test)', createdAt: at('2026-12-07T12:10:53.000Z'), judgementId });

describe('COMMISSIONING at L0: a person approving the research commissions the story', () => {
  /** An episode made one story first, at COMMISSIONING with K1 commissioned and researched, no COMMISSION judgement. */
  function commissioning(m: Partial<MemberSnap> = {}): EpisodeSnapshot {
    const base = snapshotOf({ episode: { status: 'COMMISSIONING', storiesTarget: 3, pitchedStories: 3, oneStoryFirst: true, firstCommissions: 1 } });
    const candidates = base.candidates.map((c, i) => (i === 0 ? { ...c, status: 'RESEARCHING' as const, projectId: P1 } : c));
    const members = [memberSnap(1, { projectId: P1, candidateId: candidates[0]!.id, status: 'VOICE_COMPLETE', activeJobs: [], lastResearchJob: { id: 'job-research', status: 'SUCCEEDED', error: null, completedAt: at('2026-12-06T09:30:00.000Z') }, commissions: [], undecidedCommission: null, ...m })];
    return { ...base, candidates, members };
  }
  const approved = { approvalId: 'approval-1', by: 'admin', at: at('2026-12-06T09:38:57.000Z') };

  it('waits for the commission while nobody decided it (as before)', () => {
    expect(decideCommissioning(commissioning())).toEqual({ kind: 'wait', why: '1 story is still in research' });
  });

  it('accepts the story once a person approved its research, decided by that person, and the episode is SCRIPTING', () => {
    const s = commissioning({ researchApprovedBy: approved });
    const r = reconcileMember(s, s.members[0]!);
    expect(r).toMatchObject({ projectId: P1, candidate: { from: 'RESEARCHING', to: 'ACCEPTED', commissionScore: null, band: null }, archive: false });
    expect(r!.rows).toHaveLength(1);
    expect(r!.rows[0]).toMatchObject({ decisionKey: DECISION_KEYS.researchApproved('approval-1'), stage: 'RESEARCH', outcome: 'ACCEPTED', decidedBy: 'admin', judgementId: null, jobId: 'job-research', resolvable: true });
    expect(decideCommissioning(s)).toMatchObject({ kind: 'act', action: { kind: 'RECONCILE' } });
    // Written: nothing more to reconcile, and the story made first is in.
    const after = { ...s, candidates: s.candidates.map((c, i) => (i === 0 ? { ...c, status: 'ACCEPTED' as const } : c)), ledgerKeys: [DECISION_KEYS.researchApproved('approval-1')] };
    expect(reconcileMember(after, after.members[0]!)).toBeNull();
    expect(decideCommissioning(after)).toMatchObject({ kind: 'status', to: 'SCRIPTING' });
  });

  it('never moves a story that is not in research, nor one a Judge decided', () => {
    const s = commissioning({ researchApprovedBy: approved });
    const reserve = { ...s, candidates: s.candidates.map((c, i) => (i === 0 ? { ...c, status: 'RESERVE' as const } : c)) };
    expect(reconcileMember(reserve, reserve.members[0]!)?.candidate ?? null).toBeNull();
  });
});

/** The hold kind of a key the tests hold on: the stops' own, else a config hold. */
const kindOf = (key: string): EscalationSnap['kind'] => (key.startsWith('first-script:') ? 'first-script' : key.startsWith('first-watch:') ? 'first-watch' : 'config');

/** An episode made one story first, at SCRIPTING with story 1 (K1) accepted and at `status`. */
function oneFirst(o: { status?: MemberSnap['status']; go?: boolean; resumes?: ResumeSnap[]; member?: Partial<MemberSnap>; held?: { key: string; at: Date } } = {}): EpisodeSnapshot {
  const base = snapshotOf({ episode: { status: 'SCRIPTING', storiesTarget: 3, pitchedStories: 3, oneStoryFirst: true, firstStoryProjectId: o.go ? P1 : null, restStartedAt: null, firstCommissions: 1 } });
  const candidates = base.candidates.map((c, i) => (i === 0 ? { ...c, status: 'ACCEPTED' as const, projectId: P1 } : c));
  const members = [memberSnap(1, { projectId: P1, status: o.status ?? 'SCRIPT_APPROVED', activeJobs: [], lastResearchJob: null, architecture: { version: 1, estimatedSec: 300 }, script: { version: 1, estimatedSec: 300 }, ...o.member })];
  const held = o.held ? { holdReason: 'first-watch: Story K1 is finished', heldAt: o.held.at } : {};
  return { ...base, episode: { ...base.episode, ...held }, candidates, members, resumes: o.resumes ?? [], escalations: o.held ? [{ id: 'esc-1', key: o.held.key, kind: kindOf(o.held.key), code: o.held.key.split(':')[0]!, createdAt: o.held.at }] : base.escalations };
}
const load = (o: Partial<FirstStoryLoad> = {}): FirstStoryLoad => ({ projectId: P1, script: { id: SCRIPT, version: 2, judgementId: null }, render: null, revisedAt: null, renderedAt: null, renderFailed: false, ...o });
const advisedRender = { id: RENDER, storyboardId: 'sb', storyboardVersion: 3, judgementId: ADVICE, advice: { verdict: 'ESCALATE', summary: 'Two props float in the bank scenes.' } };

describe('SCRIPTING at L0: story 1 made on its own pages', () => {
  it('passes the stop to read the script once story 1 was voiced on its page, recorded as "Looks good" records it', () => {
    const d = decideScripting(oneFirst({ status: 'VOICE_COMPLETE' }), load());
    expect(d).toEqual({ kind: 'act', action: { kind: 'FIRST_PASSED', projectId: P1, candidateKey: 'K1', scriptVersion: 2 }, why: expect.stringMatching(/voiced on its own page after its script v2 was approved/) });
    // At its approved script the stop still holds; a failed story waits.
    expect(decideScripting(oneFirst({ status: 'SCRIPT_APPROVED' }), load())).toMatchObject({ kind: 'hold', hold: { kind: 'first-script' } });
    expect(decideScripting(oneFirst({ status: 'FAILED' }), load())).toMatchObject({ kind: 'wait' });
  });

  it('stops for the owner to read a script a person approved (no Judge pass), saying so; and clears the stop once story 1 left it', () => {
    const d = decideScripting(oneFirst({ status: 'SCRIPT_APPROVED' }), load());
    const key = firstScriptKey(P1, SCRIPT);
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'first-script', key, message: expect.stringMatching(/script v2 is approved: read it before anything is voiced/) } });
    // With the Judge's pass: as before.
    expect(decideScripting(oneFirst({ status: 'SCRIPT_APPROVED' }), load({ script: { id: SCRIPT, version: 2, judgementId: 'pass-1' } }))).toMatchObject({ hold: { key: firstScriptKey(P1, 'pass-1'), message: expect.stringMatching(/script v2 passed the Judge/) } });
    const heldAt = at('2026-12-07T09:00:00.000Z');
    const held = (status: MemberSnap['status'], k = key) => firstScriptAnswered(oneFirst({ status, held: { key: k, at: heldAt } }));
    expect(held('SCRIPT_APPROVED')).toBeNull();
    // Voiced on its page (the voice step leaves SCRIPT_APPROVED as it starts): cleared, and FIRST_PASSED records it next.
    expect(held('VOICE_GENERATING')).toEqual({ escalationId: 'esc-1', heldAt, why: 'story 1 moved on since its script was approved (its owner had it voiced on its page (VOICE_GENERATING))' });
    expect(held('SCRIPT_REVIEW')).toMatchObject({ why: expect.stringMatching(/it is back at SCRIPT_REVIEW/) });
    expect(held('FAILED')).toMatchObject({ why: expect.stringMatching(/a step on it failed/) });
    // Never another hold: the refusal of a change (its own kind), nor Stop 2.
    expect(held('VOICE_GENERATING', `first-script-refused:${P1}:1`)).toBeNull();
    expect(held('VOICE_GENERATING', firstWatchKey(P1, ADVICE))).toBeNull();
  });

  it('holds Stop 2 on the render the Judge only advised on, with its advice, keyed by the advice', () => {
    const d = decideFirstStory(oneFirst({ go: true, status: 'VOICE_COMPLETE' }), oneFirst().candidates.filter((c) => c.projectId === P1), load({ render: advisedRender }));
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'first-watch', code: 'first-watch', key: firstWatchKey(P1, ADVICE) } });
    const hold = (d as { hold: { message: string; choices: { action: string }[] } }).hold;
    expect(hold.message).toMatch(/"Make the rest" keeps this render as story 1\. The Judge only advised on it \(ESCALATE\): Two props float in the bank scenes\./);
    expect(hold.choices.map((c) => c.action)).toEqual(['CONTINUE', 'CHANGE']);
    // The owner's words for it: the first story is finished.
    expect(ownerHold({ kind: 'first-watch', code: 'first-watch', message: hold.message, choices: hold.choices as never, titles: {} }).sentence).toMatch(/Watch .+ the first story, finished/);
  });

  it('waits, and asks nothing, while story 1 is made again on its pages', () => {
    const live = oneFirst().candidates.filter((c) => c.projectId === P1);
    const again = (member: Partial<MemberSnap>, status: MemberSnap['status'] = 'VOICE_COMPLETE') => decideFirstStory(oneFirst({ go: true, status, member }), live, load({ render: advisedRender }));
    expect(again({ activeJobs: ['VOICE'] })).toMatchObject({ kind: 'wait', why: expect.stringMatching(/being made again \(VOICE running on it\)/) });
    expect(again({}, 'VOICE_REVIEW')).toMatchObject({ kind: 'wait', why: expect.stringMatching(/back at VOICE_REVIEW/) });
    expect(again({ advised: advice(NEWER) })).toMatchObject({ kind: 'wait', why: expect.stringMatching(/a newer render of it was finished/) });
    expect(again({ advised: advice(ADVICE) })).toMatchObject({ kind: 'hold' });
  });

  it('clears a Stop 2 whose story moved on, never one that stands', () => {
    const key = firstWatchKey(P1, ADVICE);
    const heldAt = at('2026-12-07T12:20:00.000Z');
    expect(firstWatchAnswered(oneFirst({ go: true, status: 'VOICE_COMPLETE', held: { key, at: heldAt } }))).toBeNull();
    const moved = firstWatchAnswered(oneFirst({ go: true, status: 'VOICE_COMPLETE', member: { activeJobs: ['ANIMATION_RENDER'] }, held: { key, at: heldAt } }));
    expect(moved).toEqual({ escalationId: 'esc-1', heldAt, why: expect.stringMatching(/story 1 moved on since it was finished \(ANIMATION_RENDER running on it\)/) });
    // Another hold is never cleared by it.
    expect(firstWatchAnswered(oneFirst({ go: true, status: 'VOICE_COMPLETE', member: { activeJobs: ['ANIMATION_RENDER'] }, held: { key: 'budget:x', at: heldAt } }))).toBeNull();
    expect(firstMovedOn({ status: 'STORYBOARD_APPROVED', archived: false, activeJobs: [], advised: null }, ADVICE)).toBeNull();
  });

  // KI-984: its "Fix this" came to a question about money, or could not be started; it was rendered on its own page.
  it.each([
    ['its share is short', firstWatchBudgetKey(P1, 'change-1')],
    ['the episode’s budget is short', `${firstWatchBudgetKey(P1, 'change-1')}:episode`],
    ['it could not be rendered from here', firstWatchRefusedKey(P1, 'sb')],
  ])('clears the hold a fix to story 1 came to once a render of it was asked for since, and never before: %s', (_, key) => {
    const heldAt = at('2026-12-07T12:20:00.000Z');
    const change: ResumeSnap = { id: 'change-1', action: 'CHANGE', escalationKey: firstWatchKey(P1, ADVICE), candidateKey: null, kind: 'first-watch', code: 'first-watch', createdAt: at('2026-12-07T12:10:00.000Z') };
    const read = (member: Partial<MemberSnap>) => firstWatchAnswered(oneFirst({ go: true, status: 'STORYBOARD_APPROVED', resumes: [change], member, held: { key, at: heldAt } }));
    const old = { at: at('2026-12-07T11:00:00.000Z'), failed: false };
    // It stands with nothing new, and while another step runs: the Director would only set it again.
    for (const m of [{}, { lastRender: old }, { lastRender: old, activeJobs: ['STORYBOARD_PREVIEW' as const] }]) expect(read(m)).toBeNull();
    const why = expect.stringMatching(/^nothing more is asked for the fix to story 1 \(/);
    expect(read({ lastRender: old, activeJobs: ['ANIMATION_RENDER'] })).toEqual({ escalationId: 'esc-1', heldAt, why });
    for (const failed of [false, true]) expect(read({ lastRender: { at: at('2026-12-07T12:21:00.000Z'), failed } })).toMatchObject({ why });
    expect(read({ archived: true })).toMatchObject({ why });
  });

  it('counts a story voiced before the episode narrates as scripted', () => {
    const released = oneFirst({ go: true, status: 'STORYBOARD_APPROVED' });
    const all = { ...released, episode: { ...released.episode, restStartedAt: at('2026-12-07T13:00:00.000Z'), firstCommissions: 3 } };
    all.candidates = all.candidates.map((c, i) => (i === 1 || i === 2 ? { ...c, status: 'ACCEPTED' as const, projectId: `proj-${i + 1}` } : c));
    all.members = [...all.members, memberSnap(2, { status: 'VOICE_COMPLETE', activeJobs: [], lastResearchJob: null, script: { version: 1, estimatedSec: 300 } }), memberSnap(3, { status: 'SCRIPT_APPROVED', activeJobs: [], lastResearchJob: null, script: { version: 1, estimatedSec: 300 } })];
    expect(decideScripting(all, null)).toMatchObject({ kind: 'status', to: 'ORDERING' });
  });
});

describe('PRODUCING at L0: a render the Judge only advised on waits for its owner', () => {
  const owed: AdvisedRender = { projectId: P1, candidateKey: 'K1', title: 'The Robbers (test)', segmentKey: 'S1', renderId: RENDER, eventId: EVENT_ID, judgementId: ADVICE, verdict: 'ESCALATE', summary: 'Two props float in the bank scenes.' };

  /** An episode producing order v1 of one story (K1), its frame written and being narrated. */
  function producing(): { snap: EpisodeSnapshot; x: ProducingExtra } {
    const base = snapshotOf({ episode: { status: 'PRODUCING', storiesTarget: 1, pitchedStories: 1, orderVersion: 1 } });
    const candidates = base.candidates.map((c, i) => (i === 0 ? { ...c, status: 'ACCEPTED' as const, projectId: P1 } : c));
    const members = [memberSnap(1, { projectId: P1, status: 'VOICE_COMPLETE', activeJobs: [], lastResearchJob: null, script: { version: 1, estimatedSec: 300 }, advised: advice() })];
    const snap: EpisodeSnapshot = { ...base, candidates, members, frame: { ...base.frame, status: 'SCRIPT_APPROVED' } };
    const view: ProductionView = {
      level: 'L0',
      segments: [{ id: 'seg-1', orderVersion: 1, position: 1, role: 'STORY', segmentKey: 'S1', candidateId: candidates[0]!.id, storyProjectId: P1, status: 'PLANNED', assetId: null, animationRenderId: null, inputHash: null, durationMs: null, narrationOffsetMs: null }],
      checks: [],
      sentBacks: [],
      stories: new Map(),
    };
    const x: ProducingExtra = {
      view,
      marks: [],
      advised: [owed],
      catalogue: [],
      frame: { failedFromStatus: null, jobs: [], script: { id: 'frame-script', version: 1, meta: {} as never }, voice: null, stale: [], checkedStale: [], spentUsd: 0, scriptEstimateUsd: 0.5, storyMarkedAt: new Map(), capUsd: 6, capProblem: null },
    };
    return { snap, x };
  }

  it('holds the episode for the owner to keep the render (ACCEPT), say what to fix or re-plan it, keyed as an escalation', () => {
    const { snap, x } = producing();
    const d = decideProducing(snap, x);
    expect(d).toEqual({ kind: 'hold', hold: advisedRenderHold(owed) });
    const hold = advisedRenderHold(owed);
    expect(hold).toMatchObject({ kind: 'config', code: 'render-escalated', key: `${MEMBER_ESCALATED}${P1}:${EVENT_ID}` });
    expect(hold.choices.map((c) => c.action)).toEqual(['ACCEPT', 'CHANGE', 'CONTINUE']);
    // Without it, the episode waits for the stories' renders, as before.
    expect(decideProducing(snap, { ...x, advised: [] })).toMatchObject({ kind: 'wait', why: expect.stringMatching(/0 of 1 stories are rendered/) });
  });

  it('says it to the owner plainly: rendered, what the Judge thought, and the three things they can do with it', () => {
    const hold = advisedRenderHold(owed);
    const said = ownerHold({ kind: hold.kind, code: hold.code, message: hold.message, choices: hold.choices as never, titles: { K1: 'The Robbers (test)' } });
    expect(said.sentence).toMatch(/is rendered, and the Judge found problems with it .+ keep it as the story in the episode, say what to fix and have it made again, or re-plan it/);
    const passed = advisedRenderHold({ ...owed, verdict: 'PASS' });
    expect(ownerHold({ kind: passed.kind, code: passed.code, message: passed.message, choices: passed.choices as never, titles: {} }).sentence).toMatch(/the Judge would pass it/);
    // KI-910: a look the story's budget refused is recorded as the Judge's own ESCALATE; nobody looked, and it says so.
    const refused = advisedRenderHold({ ...owed, summary: "The Judge's call (about $0.25) would take this video to $16.10, over its budget of $16.00 (the story's share; $15.85 spent so far)" });
    const unseen = ownerHold({ kind: refused.kind, code: refused.code, message: refused.message, choices: refused.choices as never, titles: { K1: 'The Robbers (test)' } }).sentence;
    expect(unseen).toMatch(/is rendered, and the Judge did not look at it, because the story’s budget did not cover the look\. Watch it, then keep it/);
    expect(unseen).not.toMatch(/found problems/);
    expect(said.choices.map((c) => c.action)).toEqual(['ACCEPT', 'CHANGE', 'CONTINUE']);
  });

  it('keeps the hold standing while the advice stands, and clears it once the story moved on', () => {
    const { snap } = producing();
    const heldAt = at('2026-12-07T14:00:00.000Z');
    const held = (m: Partial<MemberSnap>): EpisodeSnapshot => ({
      ...snap,
      episode: { ...snap.episode, holdReason: 'config: rendered', heldAt },
      members: snap.members.map((x) => ({ ...x, ...m })),
      escalations: [{ id: 'esc-2', key: `${MEMBER_ESCALATED}${P1}:${EVENT_ID}`, kind: 'config', code: 'render-escalated', createdAt: heldAt }],
    });
    expect(memberEscalationAnswered(held({}))).toBeNull();
    expect(memberEscalationAnswered(held({ advised: null }))).toMatchObject({ escalationId: 'esc-2', why: expect.stringMatching(/moved on/) });
    // KI-968: the advice is not the Autopilot's newest word any more (a later render failed), but it is still about the
    // story's newest finished render: the hold stands, look after look, as PRODUCING would set it again at once.
    const later = held({ advised: null, keepable: EVENT_ID });
    expect([memberEscalationAnswered(later), memberEscalationAnswered(later)]).toEqual([null, null]);
    expect(memberEscalationAnswered(held({ advised: null, keepable: 'ev-newer' }))).toMatchObject({ escalationId: 'esc-2' });
    expect(memberEscalationAnswered(held({ activeJobs: ['ANIMATION_RENDER'] }))).toMatchObject({ escalationId: 'esc-2' });
  });

  // ── "Fix this" on a finished story (KI-984) ─────────────────────────────────

  const asked = at('2026-12-07T13:00:00.000Z');
  const FIX_KEY = `${MEMBER_ESCALATED}${P1}:${EVENT_ID}`;
  const answer = (action: ResumeSnap['action'], key: string, o: Partial<ResumeSnap> = {}): ResumeSnap => ({ id: 'change-1', action, escalationKey: key, candidateKey: null, kind: 'config', code: 'render-escalated', createdAt: asked, by: 'admin', note: 'Move the map', ...o });
  const again: StoryRenderAgain = { projectId: P1, candidateKey: 'K1', title: 'The Robbers (test)', renderId: RENDER, eventId: EVENT_ID, words: 'Move the map', change: { id: 'change-1', createdAt: asked } };

  it.each<[string, { resumes: ResumeSnap[]; last?: { at: Date; failed: boolean } | null; keepable?: string | null }, string | null]>([
    ['nothing was asked', { resumes: [] }, null],
    ['asked, and nothing was rendered since', { resumes: [answer('CHANGE', FIX_KEY)], last: { at: at('2026-12-07T12:00:00.000Z'), failed: false } }, 'ASK'],
    ['asked, and a render was asked for since', { resumes: [answer('CHANGE', FIX_KEY)], last: { at: at('2026-12-07T13:01:00.000Z'), failed: false } }, 'RENDERING'],
    ['asked, and that render failed', { resumes: [answer('CHANGE', FIX_KEY)], last: { at: at('2026-12-07T13:01:00.000Z'), failed: true } }, 'FAILED'],
    ['the render was kept instead, on the same hold', { resumes: [answer('CHANGE', FIX_KEY), answer('ACCEPT', FIX_KEY, { id: 'keep', createdAt: at('2026-12-07T13:05:00.000Z') })] }, null],
    ['kept where the fix needed more money', { resumes: [answer('CHANGE', FIX_KEY), answer('ACCEPT', `${STORY_RENDER_BUDGET}${P1}:${EVENT_ID}:change-1`, { id: 'keep' })] }, null],
    ['kept where it could not be rendered', { resumes: [answer('CHANGE', FIX_KEY), answer('ACCEPT', `${STORY_RENDER}${P1}:${EVENT_ID}:change-1`, { id: 'keep' })] }, null],
    ['kept where the episode’s own budget had no room for it', { resumes: [answer('CHANGE', FIX_KEY), answer('ACCEPT', `${STORY_RENDER_BUDGET}${P1}:${EVENT_ID}:change-1:episode`, { id: 'keep' })] }, null],
    ['the price of an earlier fix, kept as it was, says nothing about this one', { resumes: [answer('CHANGE', FIX_KEY), answer('ACCEPT', `${STORY_RENDER_BUDGET}${P1}:${EVENT_ID}:change-0`, { id: 'keep' })] }, 'ASK'],
    ['its finished render is another one now', { resumes: [answer('CHANGE', FIX_KEY)], keepable: 'ev-newer' }, null],
  ])('what came of a fix: %s', (_, o, state) => {
    const m = { projectId: P1, keepable: o.keepable === undefined ? EVENT_ID : o.keepable, lastRender: o.last ?? null };
    expect(storyFix({ resumes: o.resumes }, m)?.state ?? null).toBe(state);
  });

  it('renders the story again with the owner’s words, before it asks about any other, and in the episode’s render turn', () => {
    const { snap, x } = producing();
    expect(decideProducing(snap, { ...x, advised: [], again: [again] })).toMatchObject({ kind: 'act', action: { kind: 'RENDER_AGAIN', projectId: P1, words: 'Move the map', change: { id: 'change-1' } } });
    // Another story renders: this one waits its turn, and nothing is asked meanwhile.
    const busy = { ...snap, members: [...snap.members, memberSnap(2, { status: 'STORYBOARD_APPROVED', activeJobs: ['ANIMATION_RENDER'], lastResearchJob: null })] };
    expect(decideProducing(busy, { ...x, advised: [], again: [again] })).toMatchObject({ kind: 'wait' });
  });

  it('offers the finished render again once the new one failed, with the owner’s words, under the key it is kept from', () => {
    const { snap, x } = producing();
    const hold = advisedRenderHold({ ...owed, unmade: { words: 'Move the map' } });
    expect(decideProducing(snap, { ...x, advised: [{ ...owed, unmade: { words: 'Move the map' } }] })).toEqual({ kind: 'hold', hold });
    expect(hold.key).toBe(FIX_KEY);
    expect(hold.message).toContain(FIX_UNMADE);
    expect(hold.choices.map((c) => [c.action, c.note])).toEqual([['ACCEPT', undefined], ['CHANGE', 'Move the map'], ['CONTINUE', undefined]]);
    // PHONE-5: what a render was made without is in its question, where some of it is missing.
    const missing = '2 drawings could not be made, so the video is without them: safe and van.';
    expect(advisedRenderHold({ ...owed, missing }).message).toContain(` ${missing} The Judge only advised on it`);
    expect(advisedRenderHold(owed).message).not.toContain('could not be made');
  });

  it('offers the earlier video back when the new one meant for the episode was not made, until the story moves on', () => {
    const { snap, x } = producing();
    const earlier = { projectId: P1, candidateKey: 'K1', title: 'The Robbers (test)', reopenedId: 'ev-reopened' };
    const d = decideProducing(snap, { ...x, advised: [], earlier: [earlier] });
    expect(d).toEqual({ kind: 'hold', hold: earlierVideoHold(earlier) });
    const { key, choices } = earlierVideoHold(earlier);
    expect(key).toBe(`${STORY_EARLIER}${P1}:ev-reopened`);
    expect(choices.map((c) => c.action)).toEqual(['ACCEPT']);
    const heldAt = at('2026-12-07T14:00:00.000Z');
    const held = (m: Partial<MemberSnap>) => ({
      ...snap,
      episode: { ...snap.episode, holdReason: 'config: earlier', heldAt },
      members: snap.members.map((y) => ({ ...y, ...m })),
      escalations: [{ id: 'esc-3', key, kind: 'config' as const, code: 'earlier-video', createdAt: heldAt }],
    });
    expect(memberEscalationAnswered(held({}))).toBeNull();
    // Its Retry was tapped, or its part has a video again.
    expect(memberEscalationAnswered(held({ activeJobs: ['ANIMATION_RENDER'] }))).toMatchObject({ escalationId: 'esc-3' });
    expect(memberEscalationAnswered(held({ segmentStatus: 'RENDERED' }))).toMatchObject({ escalationId: 'esc-3' });
  });

  it('a hold about a fix stands on the same finished render as the hold it was asked on', () => {
    const of = { projectId: P1, eventId: EVENT_ID };
    for (const key of [FIX_KEY, `${STORY_RENDER}${P1}:${EVENT_ID}:change-1`, `${STORY_RENDER_BUDGET}${P1}:${EVENT_ID}:change-1`]) expect(escalationOfKey(key)).toEqual(of);
    expect(escalationOfKey(`${STORY_EARLIER}${P1}:${EVENT_ID}`)).toBeNull();
    const { snap } = producing();
    const heldAt = at('2026-12-07T14:00:00.000Z');
    const held = (m: Partial<MemberSnap>) => ({
      ...snap,
      episode: { ...snap.episode, holdReason: 'budget: more', heldAt },
      members: snap.members.map((y) => ({ ...y, ...m })),
      escalations: [{ id: 'esc-4', key: `${STORY_RENDER_BUDGET}${P1}:${EVENT_ID}:change-1`, kind: 'budget' as const, code: 'budget', createdAt: heldAt }],
    });
    expect(memberEscalationAnswered(held({ keepable: EVENT_ID }))).toBeNull();
    expect(memberEscalationAnswered(held({ activeJobs: ['ANIMATION_RENDER'] }))).toMatchObject({ escalationId: 'esc-4' });
  });
});
