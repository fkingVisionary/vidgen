import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_WORDS,
  ATTENTION_GROUP_OF,
  ATTENTION_KIND_OF_CODE,
  ATTENTION_WORDS,
  activityActorOf,
  approvalWords,
  attentionKindOf,
  compareAttention,
  judgementWords,
  runningWords,
  statusChangeWords,
} from './attention.ts';
import { ATTENTION_GROUPS, ATTENTION_KINDS, RESERVED_ATTENTION_KINDS } from './contracts/studio.ts';
import { deriveProgress, needsOwner, WAITING_CODES } from './production-progress.ts';
import { CTX, SCENARIOS } from './production-progress.fixtures.ts';

describe('which card a production makes', () => {
  it('makes a card exactly when the progress model says the owner is needed (every scenario of the model)', () => {
    let cards = 0;
    for (const [name, s] of Object.entries(SCENARIOS)) {
      const p = deriveProgress(s.snapshot, { ...CTX, ...s.ctx });
      const kind = attentionKindOf(p.waitingOn.code, s.snapshot.lastAction);
      expect(kind !== null, name).toBe(needsOwner(p));
      if (kind) cards++;
    }
    // The scenarios cover cards and no cards alike.
    expect(cards).toBeGreaterThan(20);
    expect(cards).toBeLessThan(Object.keys(SCENARIOS).length);
  });

  it('maps every waiting code, and makes no card for a paused channel, a running job, or what is finished', () => {
    expect(Object.keys(ATTENTION_KIND_OF_CODE).sort()).toEqual([...WAITING_CODES].sort());
    for (const code of ['CHANNEL_PAUSED', 'RUNNING', 'QUEUED_NEXT', 'JUDGING', 'PUBLISHED', 'ARCHIVED', 'EPISODE_HOLD'] as const) expect(ATTENTION_KIND_OF_CODE[code]).toBeNull();
  });

  it('tells the two budget caps apart by the escalation key, and keeps a budget stop with no key as a budget stop', () => {
    const esc = (over: { code?: string | null; key?: string | null; judgementId?: string | null }) => ({ code: null, key: null, judgementId: null, message: 'Cost overrun', ...over });
    expect(attentionKindOf('BUDGET_STOP', esc({ code: 'budget', key: 'budget:SCRIPT_APPROVED:VOICE:1' }))).toBe('COST_OVERRUN');
    expect(attentionKindOf('BUDGET_STOP', esc({ key: 'budget:SCRIPT_APPROVED:VOICE:1' }))).toBe('COST_OVERRUN');
    expect(attentionKindOf('BUDGET_STOP', esc({ code: 'budget', key: 'render-cap:STORYBOARD_APPROVED:3:5' }))).toBe('RENDER_CAP');
    // The Judge's pass the budget then refused names a judgement, not a key: which cap is not known.
    expect(attentionKindOf('BUDGET_STOP', esc({ code: 'budget', judgementId: 'j-1' }))).toBe('BUDGET_STOP');
    expect(attentionKindOf('BUDGET_STOP', null)).toBe('BUDGET_STOP');
    // A key is read only for a budget stop.
    expect(attentionKindOf('GATE_SCRIPT', esc({ key: 'budget:x' }))).toBe('STAGE_GATE');
  });

  it('gives each escalation its kind, and any other a generic one', () => {
    expect(ATTENTION_KIND_OF_CODE.JUDGE_ESCALATED).toBe('JUDGE_ESCALATED');
    expect(ATTENTION_KIND_OF_CODE.SEND_BACK_LIMIT).toBe('SEND_BACK_LIMIT');
    expect(ATTENTION_KIND_OF_CODE.JUDGE_UNAVAILABLE).toBe('JUDGE_UNAVAILABLE');
    expect(ATTENTION_KIND_OF_CODE.CONFIG).toBe('CONFIG');
    expect(ATTENTION_KIND_OF_CODE.DECISION_STUCK).toBe('STUCK');
    expect(ATTENTION_KIND_OF_CODE.CANNOT_START).toBe('CANNOT_START');
    for (const code of ['NOTHING_TO_JUDGE', 'CANNOT_APPROVE', 'CANNOT_SEND_BACK', 'PRONUNCIATION', 'NARRATION_BLOCKED', 'RENDER_BLOCKED', 'HELD', 'ESCALATED'] as const) {
      expect(ATTENTION_KIND_OF_CODE[code]).toBe('ESCALATION');
    }
  });

  it('reserves the episode kinds in the type, and no waiting code makes one', () => {
    expect(RESERVED_ATTENTION_KINDS).toEqual(['GATE_1_EPISODE', 'EPISODE_PRONUNCIATION', 'EPISODE_HOLD', 'GATE_2_EPISODE']);
    const made = new Set(Object.values(ATTENTION_KIND_OF_CODE));
    for (const k of RESERVED_ATTENTION_KINDS) expect(made.has(k)).toBe(false);
  });
});

describe("the queue's order", () => {
  const card = (id: string, kind: (typeof ATTENTION_KINDS)[number], since: string) => ({ id, group: ATTENTION_GROUP_OF[kind], since });

  it('puts failures, then stops, then what was passed to you, then decisions; the oldest first inside a group', () => {
    const cards = [
      card('a', 'GATE_1_IDEA', '2026-11-01T00:00:00Z'),
      card('b', 'STAGE_GATE', '2026-11-03T00:00:00Z'),
      card('c', 'JOB_FAILED', '2026-11-03T10:00:00Z'),
      card('d', 'COST_OVERRUN', '2026-11-03T09:00:00Z'),
      card('e', 'JUDGE_ESCALATED', '2026-11-02T00:00:00Z'),
      card('f', 'CHANNEL_ERROR', '2026-11-03T08:00:00Z'),
      card('g', 'UPLOAD_FAILED', '2026-11-03T08:00:00Z'),
    ];
    expect(cards.sort(compareAttention).map((c) => c.id)).toEqual(['f', 'g', 'c', 'd', 'e', 'a', 'b']);
  });

  it('gives every kind a group, a label, and every group a heading', () => {
    for (const k of ATTENTION_KINDS) {
      expect(ATTENTION_GROUPS).toContain(ATTENTION_GROUP_OF[k]);
      expect(ATTENTION_WORDS.kinds[k].length).toBeGreaterThan(0);
    }
    for (const g of ATTENTION_GROUPS) expect(ATTENTION_WORDS.groups[g].length).toBeGreaterThan(0);
  });
});

describe('the words', () => {
  it('says how many productions are running in one plain sentence', () => {
    expect(runningWords(0)).toBe('Nothing is running.');
    expect(runningWords(1)).toBe('1 production is running.');
    expect(runningWords(4)).toBe('4 productions are running.');
  });

  it('reads who did it from the recorded actor', () => {
    expect(activityActorOf('judge')).toBe('JUDGE');
    expect(activityActorOf('autopilot')).toBe('AUTOPILOT');
    expect(activityActorOf('scheduler')).toBe('SCHEDULER');
    expect(activityActorOf('system')).toBe('SYSTEM');
    expect(activityActorOf('commissioning')).toBe('SYSTEM');
    expect(activityActorOf(null)).toBe('SYSTEM');
    expect(activityActorOf('dashboard')).toBe('OWNER');
    expect(activityActorOf('ana')).toBe('OWNER');
  });

  it('writes the feed lines from the labels', () => {
    expect(statusChangeWords('SCRIPT_REVIEW', 'SCRIPT_APPROVED')).toBe('Moved from Script review to Script approved');
    expect(approvalWords('SCRIPT', 'APPROVED')).toBe('Approved: Script');
    expect(judgementWords('SCRIPT', 'ESCALATE', 5.44)).toBe('Judged the script: passed to you (5.4/10)');
    expect(judgementWords('VOICE', 'PASS', 8, true)).toBe('Judged the narration: passed (8/10, advice only)');
    expect(judgementWords('ANIMATION', 'SEND_BACK')).toBe('Judged the finished render: sent back');
    expect(Object.keys(ACTIVITY_WORDS.who)).toEqual(['OWNER', 'JUDGE', 'AUTOPILOT', 'SCHEDULER', 'SYSTEM']);
  });
});
