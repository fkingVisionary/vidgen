import { describe, expect, it } from 'vitest';
import { PRODUCTION_STEPS } from '../production-progress.ts';
import { JUDGE_VERDICTS, type JudgeVerdict } from './judge.ts';
import {
  DECISION_AGREEMENTS,
  DECISION_KINDS,
  DECISION_SOURCES,
  DECISION_STAGES,
  DecisionReasonInput,
  OwnerDecision,
  OwnerDecisionDraft,
  REASON_ASKED,
  SampleNoteInput,
  WHY_ASK,
  WHY_CHIPS,
  WHY_CHIP_KEYS,
  WHY_ROW_KINDS,
  chipTargets,
  decisionAgreement,
  isLearnable,
  overruledJudge,
  shouldAskWhy,
  sourceGroup,
  sourcePart,
  whyChipsFor,
  type AskedBefore,
  type DecisionKind,
} from './owner-decision.ts';

const ID = '01930000-0000-7000-8000-000000000001';
const PROJECT = '01930000-0000-7000-8000-000000000002';
const NOW = new Date('2026-12-05T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const row = (over: Partial<OwnerDecision> = {}): OwnerDecision => ({
  id: ID,
  sourceKey: `approval:${ID}`,
  channelId: null,
  episodeId: null,
  projectId: PROJECT,
  stage: 'GATE_2',
  kind: 'GATE2_APPROVE',
  artifactKind: 'cut',
  artifactId: ID,
  artifactVersion: 2,
  guideVersion: 3,
  judgementId: ID,
  judge: { gate: 'EPISODE_FINAL', verdict: 'ESCALATE', score: 6.5, rubricVersion: 'episode-final.1', scores: { 'pays-off': 6 }, precheck: false },
  machine: null,
  choice: { action: 'APPROVE', detail: {} },
  agreement: 'OWNER_KEPT',
  reason: null,
  reasonTags: [],
  reasonAsked: 'ASKED',
  actor: 'owner',
  createdAt: NOW.toISOString(),
  reasonAt: null,
  mock: false,
  ...over,
});

describe('the OwnerDecision contract', () => {
  it('lists the stages as the progress steps plus SAMPLE and LIBRARY, and the closed enums in a fixed order', () => {
    expect(DECISION_STAGES).toEqual([...PRODUCTION_STEPS, 'SAMPLE', 'LIBRARY']);
    expect(DECISION_AGREEMENTS).toEqual(['AGREE', 'OWNER_KEPT', 'OWNER_REJECTED', 'NONE']);
    expect(REASON_ASKED).toEqual(['ASKED', 'SKIPPED', 'REQUIRED', 'NOT_ASKED']);
    expect(new Set(DECISION_KINDS).size).toBe(DECISION_KINDS.length);
    expect(DECISION_KINDS).toContain('GATE1_PICK');
    expect(DECISION_KINDS).toContain('GATE2_REJECT');
    expect(DECISION_KINDS).toContain('HOLD_ANSWER');
  });

  it('parses a record, and refuses an unknown kind, stage, agreement or chip', () => {
    expect(OwnerDecision.parse(row())).toEqual(row());
    for (const bad of [{ kind: 'GATE3' }, { stage: 'NOWHERE' }, { agreement: 'MAYBE' }, { reasonTags: ['nice'] }, { reasonAsked: 'LATER' }, { actor: '' }]) {
      expect(OwnerDecision.safeParse(row(bad as Partial<OwnerDecision>)).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('fills a draft with its defaults, and needs an artifact or a project to look a judgement up on', () => {
    const d = OwnerDecisionDraft.parse({ sourceKey: `event:${ID}`, kind: 'CANCEL', stage: 'RENDER', choice: { action: 'CANCEL' }, actor: 'owner', at: NOW.toISOString() });
    expect(d).toMatchObject({ channelId: null, episodeId: null, projectId: null, artifact: null, judgement: null, machine: null, machineAgrees: null, reason: null, reasonTags: [], reasonRequired: false, askable: true, mockProjects: [] });
    expect(d.at).toEqual(NOW);
    expect(d.choice.detail).toEqual({});
    const base = { sourceKey: `event:${ID}`, kind: 'GATE2_APPROVE', stage: 'GATE_2', choice: { action: 'APPROVE' }, actor: 'owner', at: NOW };
    expect(OwnerDecisionDraft.safeParse({ ...base, judgement: { id: ID } }).success).toBe(true);
    expect(OwnerDecisionDraft.safeParse({ ...base, judgement: { gate: 'EPISODE_FINAL', artifactId: ID, artifactVersion: 2 } }).success).toBe(true);
    expect(OwnerDecisionDraft.safeParse({ ...base, judgement: { gate: 'SCRIPT', projectId: PROJECT } }).success).toBe(true);
    expect(OwnerDecisionDraft.safeParse({ ...base, judgement: { gate: 'SCRIPT' } }).success).toBe(false);
    expect(OwnerDecisionDraft.safeParse({ ...base, sourceKey: 'ab' }).success).toBe(false);
    expect(OwnerDecisionDraft.safeParse({ ...base, mockProjects: Array.from({ length: 41 }, () => PROJECT) }).success).toBe(false);
  });

  it('takes a reason as chips, one line or a skip, and never an empty request or an unknown field', () => {
    expect(DecisionReasonInput.parse({ tags: ['too-slow'] })).toEqual({ tags: ['too-slow'] });
    expect(DecisionReasonInput.parse({ reason: '  the second story drags  ' })).toEqual({ reason: 'the second story drags' });
    expect(DecisionReasonInput.parse({ skip: true })).toEqual({ skip: true });
    // A chip tapped off, a line emptied: what is sent replaces what was there.
    expect(DecisionReasonInput.parse({ tags: [] })).toEqual({ tags: [] });
    expect(DecisionReasonInput.parse({ reason: '   ' })).toEqual({ reason: '' });
    for (const bad of [{}, { tags: ['nice'] }, { reason: 'x'.repeat(501) }, { skip: false }, { reason: 'ok', extra: 1 }]) {
      expect(DecisionReasonInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(SampleNoteInput.safeParse({ sampleId: ID, tags: ['scenes-empty'] }).success).toBe(true);
    expect(SampleNoteInput.safeParse({ sampleId: ID }).success).toBe(false);
    expect(SampleNoteInput.safeParse({ sampleId: 'job-1', reason: 'fine' }).success).toBe(false);
  });
});

describe('the agreement, computed by code (§4.1)', () => {
  const agree = (kind: DecisionKind, action: string, verdict: JudgeVerdict | null, machineAgrees: boolean | null = null) => decisionAgreement({ kind, action, verdict, machineAgrees });

  it('Gate 2: an approval agrees with a pass and keeps what the Judge held; a rejection agrees with a hold and rejects what it passed', () => {
    expect(agree('GATE2_APPROVE', 'APPROVE', 'PASS')).toBe('AGREE');
    expect(agree('GATE2_APPROVE', 'APPROVE', 'SEND_BACK')).toBe('OWNER_KEPT');
    expect(agree('GATE2_APPROVE', 'APPROVE', 'ESCALATE')).toBe('OWNER_KEPT');
    expect(agree('GATE2_REJECT', 'REJECT', 'PASS')).toBe('OWNER_REJECTED');
    expect(agree('GATE2_REJECT', 'REJECT', 'SEND_BACK')).toBe('AGREE');
    expect(agree('GATE2_REJECT', 'REJECT', 'ESCALATE')).toBe('AGREE');
    for (const kind of ['GATE2_APPROVE', 'GATE2_REJECT'] as const) {
      expect(agree(kind, 'X', null)).toBe('NONE');
      expect(agree(kind, 'X', 'REJECT')).toBe('NONE');
    }
  });

  it('a hold: accepting what the Judge held keeps it, letting it run on agrees, anything else compares nothing', () => {
    expect(agree('HOLD_ANSWER', 'ACCEPT', 'ESCALATE')).toBe('OWNER_KEPT');
    expect(agree('HOLD_ANSWER', 'CONTINUE', 'SEND_BACK')).toBe('AGREE');
    expect(agree('HOLD_ANSWER', 'GRANT', 'ESCALATE')).toBe('NONE');
    expect(agree('HOLD_ANSWER', 'REPLACE', 'ESCALATE')).toBe('NONE');
    expect(agree('HOLD_ANSWER', 'ACCEPT', null)).toBe('NONE');
  });

  it("a film's stage gate compares the owner's direction with the Judge's", () => {
    expect(agree('STAGE_GATE', 'APPROVED', 'PASS')).toBe('AGREE');
    expect(agree('STAGE_GATE', 'APPROVED', 'SEND_BACK')).toBe('OWNER_KEPT');
    expect(agree('STAGE_GATE', 'REJECTED', 'PASS')).toBe('OWNER_REJECTED');
    expect(agree('STAGE_GATE', 'REJECTED', 'ESCALATE')).toBe('AGREE');
    expect(agree('STAGE_GATE', 'CHANGES_REQUESTED', 'PASS')).toBe('NONE');
    expect(agree('STAGE_GATE', 'APPROVED', 'REJECT')).toBe('NONE');
    expect(agree('STAGE_GATE', 'APPROVED', null)).toBe('NONE');
  });

  it("a pronunciation, a title or a thumbnail compares the owner's pick with the machine's first proposal", () => {
    for (const kind of ['PRONUNCIATION', 'TITLE_PICK', 'THUMBNAIL_PICK'] as const) {
      expect(agree(kind, 'PICK', null, true)).toBe('AGREE');
      expect(agree(kind, 'PICK', null, false)).toBe('OWNER_REJECTED');
      expect(agree(kind, 'PICK', 'PASS', null)).toBe('NONE');
    }
  });

  it('the stops of "Make one story first": going on agrees with the Judge’s pass, a change rejects it (PILOT-SAFE-1)', () => {
    for (const kind of ['FIRST_STORY_SCRIPT', 'FIRST_STORY_WATCH'] as const) {
      expect(agree(kind, 'CONTINUE', 'PASS')).toBe('AGREE');
      expect(agree(kind, 'CHANGE', 'PASS')).toBe('OWNER_REJECTED');
      expect(agree(kind, 'CANCEL', 'PASS')).toBe('NONE');
      for (const verdict of [null, 'SEND_BACK', 'ESCALATE', 'REJECT'] as const) expect(agree(kind, 'CONTINUE', verdict)).toBe('NONE');
    }
    expect(WHY_ROW_KINDS).not.toContain('FIRST_STORY_SCRIPT');
    expect(WHY_ROW_KINDS).not.toContain('FIRST_STORY_WATCH');
  });

  it('every other kind compares nothing at write, whatever the verdict', () => {
    const compared = new Set<DecisionKind>(['GATE2_APPROVE', 'GATE2_REJECT', 'HOLD_ANSWER', 'STAGE_GATE', 'PRONUNCIATION', 'TITLE_PICK', 'THUMBNAIL_PICK', 'FIRST_STORY_SCRIPT', 'FIRST_STORY_WATCH']);
    for (const kind of DECISION_KINDS.filter((k) => !compared.has(k))) {
      for (const verdict of [null, ...JUDGE_VERDICTS]) {
        for (const machineAgrees of [null, true, false]) expect(agree(kind, 'APPROVE', verdict, machineAgrees), `${kind} ${verdict}`).toBe('NONE');
      }
    }
  });

  it('an overrule is a disagreement with the Judge, never with a machine proposal alone', () => {
    expect(overruledJudge('OWNER_KEPT', 'ESCALATE')).toBe(true);
    expect(overruledJudge('OWNER_REJECTED', 'PASS')).toBe(true);
    expect(overruledJudge('OWNER_REJECTED', null)).toBe(false);
    expect(overruledJudge('AGREE', 'PASS')).toBe(false);
    expect(overruledJudge('NONE', 'ESCALATE')).toBe(false);
  });
});

describe('what may teach (§4.6, §7)', () => {
  it('excludes records made with stand-ins and the Autopilot’s own approvals, and keeps everything else', () => {
    expect(isLearnable(row())).toBe(true);
    expect(isLearnable(row({ mock: true }))).toBe(false);
    expect(isLearnable(row({ actor: 'judge' }))).toBe(false);
    expect(isLearnable(row({ actor: 'owner@example.test' }))).toBe(true);
    const records = [row(), row({ mock: true }), row({ actor: 'judge' }), row({ kind: 'NOTE', mock: true })];
    expect(records.filter(isLearnable)).toHaveLength(1);
  });
});

describe('source keys', () => {
  it('names each durable fact once, and gives the records of one fact a shared group', () => {
    expect(DECISION_SOURCES.approval(ID)).toBe(`approval:${ID}`);
    expect(DECISION_SOURCES.event(ID)).toBe(`event:${ID}`);
    expect(DECISION_SOURCES.ledger('strike:ep:cand')).toBe('ledger:strike:ep:cand');
    expect(DECISION_SOURCES.pronunciation(ID, NOW)).toBe(`pronunciation:${ID}:2026-12-05T12:00:00.000Z`);
    expect(DECISION_SOURCES.note(ID)).toBe(`note:${ID}`);
    expect(DECISION_SOURCES.noteResolved(ID, 'RULED')).toBe(`note:${ID}:RULED`);
    expect(DECISION_SOURCES.storyboardDecision(ID)).toBe(`storyboard-decision:${ID}`);
    expect(DECISION_SOURCES.example(ID, 'APPROVED', 3)).toBe(`example:${ID}:APPROVED:3`);
    expect(DECISION_SOURCES.idea(ID, NOW)).toBe(`idea:${ID}:2026-12-05T12:00:00.000Z`);
    const start = DECISION_SOURCES.event(ID);
    const picked = sourcePart(start, 'cand-1');
    expect(picked).toBe(`${start}#cand-1`);
    expect(sourceGroup(picked)).toBe(start);
    expect(sourceGroup(start)).toBe(start);
  });

  it("keeps a package pick's value from opening a part of its own, and is the same key every time", () => {
    const key = DECISION_SOURCES.packagePick(ID, 'title', 'Why #1 failed');
    expect(key).toBe(`package:${ID}:title:Why %231 failed`);
    expect(sourceGroup(key)).toBe(key);
    expect(DECISION_SOURCES.packagePick(ID, 'title', 'Why #1 failed')).toBe(key);
    expect(DECISION_SOURCES.packagePick(ID, 'thumbnail', 'x'.repeat(400)).length).toBeLessThanOrEqual(300);
  });
});

describe('the "Why?" row (§3.4)', () => {
  it('offers three or four chips for each kind of decision, every one a known chip', () => {
    const contexts = [
      { kind: 'GATE1_PICK' },
      { kind: 'GATE1_DENY' },
      { kind: 'GATE2_APPROVE' },
      { kind: 'GATE2_APPROVE', overruled: true },
      { kind: 'GATE2_REJECT', rejectKind: 'visual' },
      { kind: 'GATE2_REJECT', rejectKind: 'words' },
      { kind: 'GATE2_REJECT', rejectKind: null },
      { kind: 'HOLD_ANSWER' },
      { kind: 'NOTE' },
    ] as const;
    for (const ctx of contexts) {
      const chips = whyChipsFor(ctx);
      expect(chips.length, JSON.stringify(ctx)).toBeGreaterThanOrEqual(3);
      expect(chips.length).toBeLessThanOrEqual(4);
      expect(new Set(chips).size).toBe(chips.length);
      for (const c of chips) expect(WHY_CHIP_KEYS).toContain(c);
    }
    expect(whyChipsFor({ kind: 'GATE2_APPROVE', overruled: true })).toEqual(['looks-fine', 'rule-too-strict', 'not-worth-the-cost']);
    expect(whyChipsFor({ kind: 'GATE2_REJECT', rejectKind: 'visual' })).toContain('scenes-empty');
    expect(whyChipsFor({ kind: 'GATE2_REJECT', rejectKind: 'words' })).toContain('weak-opening');
  });

  it('asks "Why?" only after the decisions whose row is built (Gate 1 picks, Gate 2 approval)', () => {
    expect(WHY_ROW_KINDS).toEqual(['GATE1_PICK', 'GATE2_APPROVE']);
    for (const k of WHY_ROW_KINDS) expect(DECISION_KINDS).toContain(k);
  });

  it('points each chip at a guide area and rubric criteria, or marks it an overrule or a budget choice', () => {
    for (const key of WHY_CHIP_KEYS) {
      const chip: { area: string | null; criteria: readonly string[]; overrule?: true; budget?: true } = WHY_CHIPS[key];
      if (chip.overrule || chip.budget) expect(chip.criteria, key).toEqual([]);
      else expect(chip.criteria.length, key).toBeGreaterThan(0);
    }
    expect(chipTargets(['too-slow', 'scenes-empty'])).toEqual({ areas: ['visual', 'pacing'], criteria: ['momentum', 'rhythm', 'viewer-experience', 'on-screen', 'characters', 'every-scene', 'check:people'], overrule: false, budget: false });
    expect(chipTargets(['looks-fine', 'not-worth-the-cost'])).toEqual({ areas: [], criteria: [], overrule: true, budget: true });
    expect(chipTargets(['makes-me-curious', 'seen-it-before'])).toMatchObject({ areas: ['other'], criteria: ['curiosity', 'originality'] });
  });

  const asked = (hoursAgo: number, answered = false, group = `g${hoursAgo}`, overruled = false): AskedBefore => ({ group, at: new Date(NOW.getTime() - hoursAgo * HOUR), answered, overruled });

  it('always asks after an overrule; otherwise at most twice in a day', () => {
    expect(shouldAskWhy({ overruled: false, now: NOW, history: [] })).toBe(true);
    expect(shouldAskWhy({ overruled: false, now: NOW, history: [asked(1, true)] })).toBe(true);
    expect(shouldAskWhy({ overruled: false, now: NOW, history: [asked(1, true), asked(3, true)] })).toBe(false);
    expect(shouldAskWhy({ overruled: true, now: NOW, history: [asked(1, true), asked(3, true)] })).toBe(true);
    // Asks after an overrule do not use up the day's two.
    expect(shouldAskWhy({ overruled: false, now: NOW, history: [asked(1, true, 'a', true), asked(3, true, 'b', true)] })).toBe(true);
    // A day later the count starts again.
    expect(shouldAskWhy({ overruled: false, now: NOW, history: [asked(25, true), asked(26, true)] })).toBe(true);
  });

  it('counts the records of one fact (a Gate 1 start’s stories) as one ask', () => {
    expect(WHY_ASK.perDay).toBe(2);
    expect(shouldAskWhy({ overruled: false, now: NOW, history: [asked(1, true, 'start'), asked(1, false, 'start'), asked(1, false, 'start')] })).toBe(true);
  });

  it('backs off for two weeks after five skips in a row, and an answer ends the run', () => {
    const skips = [30, 60, 90, 120, 150].map((h) => asked(h));
    expect(shouldAskWhy({ overruled: false, now: NOW, history: skips })).toBe(false);
    expect(shouldAskWhy({ overruled: true, now: NOW, history: skips })).toBe(true);
    expect(shouldAskWhy({ overruled: false, now: NOW, history: [asked(29, true), ...skips] })).toBe(true);
    expect(shouldAskWhy({ overruled: false, now: NOW, history: skips.slice(0, 4) })).toBe(true);
    const old = [1, 2, 3, 4, 5].map((d) => asked(WHY_ASK.backoffDays * 24 + d));
    expect(shouldAskWhy({ overruled: false, now: NOW, history: old })).toBe(true);
    expect(DAY).toBe(86_400_000);
  });
});
