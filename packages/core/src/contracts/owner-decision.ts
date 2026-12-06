import { z } from 'zod';
import { PRODUCTION_STEPS } from '../production-progress.ts';
import { GUIDE_RULE_AREAS, type GuideRuleArea } from './channel.ts';
import { JUDGE_GATES, JUDGE_VERDICTS, type JudgeVerdict } from './judge.ts';

/**
 * The learning loop's capture (docs/design/LEARNING_LOOP.md §3, Phase 0): one record for every owner decision, with
 * the Judge's verdict at the time, what the machine proposed when it was not the Judge, the owner's choice, the
 * agreement computed by code, and an optional one-tap reason. Phase 0 only records: no decision, prompt or threshold
 * reads these records.
 *
 * Every record mirrors a durable fact (an approval, an event, a ledger row, a pronunciation, a note…), named by its
 * `sourceKey`, which is unique: a second write of the same fact is a no-op, so a retried request and the nightly
 * reconciler (modules/learning) never write a record twice.
 */

// ── The enums (the database enums of owner_decisions list the same values: a unit test holds them equal) ──────────

/** Where it was decided: one of the progress model's steps, or SAMPLE (the channel's sample page) and LIBRARY (the channel's guide, examples, ideas). */
export const DECISION_STAGES = [...PRODUCTION_STEPS, 'SAMPLE', 'LIBRARY'] as const;
export type DecisionStage = (typeof DECISION_STAGES)[number];

export const DECISION_KINDS = [
  'GATE1_PICK',
  'GATE1_NOT_PICKED',
  'GATE1_STRIKE',
  'GATE1_DENY',
  'IDEA_DECISION',
  'HOLD_ANSWER',
  'PRONUNCIATION',
  'GATE2_APPROVE',
  'GATE2_REJECT',
  'TITLE_PICK',
  'THUMBNAIL_PICK',
  'STAGE_GATE',
  'STORYBOARD_DECISION',
  'SHOT_DECISION',
  'SCRIPT_EDIT',
  'SECTION_REVIEW',
  'TAKE_DECISION',
  'NOTE',
  'EXAMPLE_DECISION',
  'RULE_DECISION',
  'SUGGESTION_DECISION',
  'CANCEL',
  /** "Make one story first" (PILOT-SAFE-1, SW-040): the owner read story 1's script (Looks good, or Change this). */
  'FIRST_STORY_SCRIPT',
  /** …and watched story 1 finished (Make the rest, or Fix this). */
  'FIRST_STORY_WATCH',
] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];

/**
 * AGREE; OWNER_KEPT: the Judge held it or sent it back, and the owner kept it (the Judge was stricter); OWNER_REJECTED:
 * the Judge passed it and the owner rejected it (the Judge was more lenient), or the owner chose other than the
 * machine's first proposal (a pronunciation, a title, a thumbnail); NONE: nothing to compare.
 */
export const DECISION_AGREEMENTS = ['AGREE', 'OWNER_KEPT', 'OWNER_REJECTED', 'NONE'] as const;
export type DecisionAgreement = (typeof DECISION_AGREEMENTS)[number];

/** ASKED: the "Why?" row was shown; SKIPPED: the owner tapped it away; REQUIRED: the decision's own contract demands a reason; NOT_ASKED. */
export const REASON_ASKED = ['ASKED', 'SKIPPED', 'REQUIRED', 'NOT_ASKED'] as const;
export type ReasonAsked = (typeof REASON_ASKED)[number];

// ── The chips (§3.4): one tap that points at rubric criteria and guide areas ──────────────────────────────────────

export interface WhyChip {
  label: string;
  /** The guide area it points at (null: none; an overrule or a budget choice). */
  area: GuideRuleArea | null;
  /** The rubric criteria (and code checks, as `check:<name>`) it points at; `style-*`: the script style's comic-beat criteria. */
  criteria: readonly string[];
  /** Points at the rule or check that held the work (an overrule). */
  overrule?: true;
  /** A budget choice, never a quality signal. */
  budget?: true;
}

export const WHY_CHIPS = {
  'too-slow': { label: 'Too slow', area: 'pacing', criteria: ['momentum', 'rhythm', 'viewer-experience'] },
  'great-hook': { label: 'Great hook', area: 'writing', criteria: ['opening-hook', 'story-hook', 'cold-open'] },
  'weak-opening': { label: 'Weak opening', area: 'writing', criteria: ['opening-hook', 'story-hook', 'cold-open'] },
  'scenes-empty': { label: 'Scenes look empty', area: 'visual', criteria: ['on-screen', 'characters', 'every-scene', 'check:people'] },
  'narrator-in-the-way': { label: 'Narrator in the way', area: 'visual', criteria: ['narrator-clear', 'narrator-steps-aside'] },
  'mouth-or-voice-off': { label: 'Mouth or voice off', area: 'visual', criteria: ['narrator-mouth', 'clean-audio', 'pronunciation'] },
  'facts-shaky': { label: 'Facts feel shaky', area: 'writing', criteria: ['accuracy', 'evidence-led', 'accuracy-at-the-joins'] },
  'not-funny': { label: 'Not funny', area: 'writing', criteria: ['style-*'] },
  'too-jokey': { label: 'Too jokey', area: 'writing', criteria: ['style-*'] },
  'title-oversells': { label: 'Title oversells', area: 'other', criteria: ['pays-off'] },
  'looks-fine': { label: 'Looks fine to me', area: null, criteria: [], overrule: true },
  'rule-too-strict': { label: 'Rule too strict here', area: null, criteria: [], overrule: true },
  'not-worth-the-cost': { label: 'Not worth the cost', area: null, criteria: [], budget: true },
  // Gate 1 is decided on taste, before any research: its chips point at the commissioning taste criteria only (§4.1).
  'makes-me-curious': { label: 'Makes me curious', area: 'other', criteria: ['curiosity'] },
  'fresh-story': { label: 'Fresh story', area: 'other', criteria: ['originality'] },
  'good-to-look-at': { label: 'Good to look at', area: 'visual', criteria: ['visual-potential'] },
  'seen-it-before': { label: 'Seen it before', area: 'other', criteria: ['originality'] },
  'not-curious': { label: 'Not curious enough', area: 'other', criteria: ['curiosity'] },
} as const satisfies Record<string, WhyChip>;
export type WhyChipKey = keyof typeof WHY_CHIPS;
export const WHY_CHIP_KEYS = Object.keys(WHY_CHIPS) as [WhyChipKey, ...WhyChipKey[]];

/** The words of the row (§3.4): after the decision, never before; one tap; skipped in one tap. */
export const WHY_WORDS = {
  question: 'Why? (optional)',
  /** After the owner went against the Judge (the row is always shown then). */
  overruled: 'You went against the Judge. Why? (optional)',
  sayMore: 'Say more…',
  placeholder: 'One line, if you like',
  send: 'Save',
  skip: 'Skip',
  thanks: 'Noted. Thank you.',
  requiredLead: 'Quick reasons (optional)',
  sampleQuestion: 'What did you think? (optional)',
  failed: 'Could not save that: it is fine to skip it.',
} as const;

/** Where a "Why?" row is shown, and with what (the decision's kind and, for a Gate 2 rejection, what was wrong). */
export interface WhyContext {
  kind: DecisionKind;
  /** Gate 2 reject: the kind chosen (picture or words). */
  rejectKind?: 'visual' | 'words' | null;
  /** The owner overruled the Judge. */
  overruled?: boolean;
}

/** Three or four chips for that kind of decision (§3.4), "Say more…" aside. */
export function whyChipsFor(ctx: WhyContext): WhyChipKey[] {
  switch (ctx.kind) {
    case 'GATE1_PICK':
      return ['makes-me-curious', 'fresh-story', 'good-to-look-at', 'great-hook'];
    case 'GATE1_DENY':
      return ['seen-it-before', 'not-curious', 'facts-shaky'];
    case 'GATE2_APPROVE':
      return ctx.overruled ? ['looks-fine', 'rule-too-strict', 'not-worth-the-cost'] : ['great-hook', 'looks-fine', 'not-worth-the-cost'];
    case 'GATE2_REJECT':
      if (ctx.rejectKind === 'visual') return ['scenes-empty', 'narrator-in-the-way', 'mouth-or-voice-off', 'too-slow'];
      if (ctx.rejectKind === 'words') return ['weak-opening', 'facts-shaky', 'not-funny', 'too-jokey'];
      return ['too-slow', 'weak-opening', 'title-oversells', 'facts-shaky'];
    case 'HOLD_ANSWER':
      return ['looks-fine', 'rule-too-strict', 'not-worth-the-cost'];
    case 'NOTE':
      return ['looks-fine', 'scenes-empty', 'narrator-in-the-way', 'mouth-or-voice-off'];
    case 'TITLE_PICK':
    case 'THUMBNAIL_PICK':
      return ['great-hook', 'title-oversells'];
    default:
      return ['looks-fine', 'not-worth-the-cost'];
  }
}

// ── The record ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** A copy of the Judge's verdict at the time: judgements cascade with their project, so the record keeps its own. */
export const DecisionJudge = z.object({
  gate: z.enum(JUDGE_GATES),
  verdict: z.enum(JUDGE_VERDICTS),
  score: z.number().nullable(),
  rubricVersion: z.string(),
  scores: z.record(z.string(), z.number()),
  /** Decided by the code checks (no model call): overruling it points at the check's threshold, not at the Judge's scores. */
  precheck: z.boolean(),
});
export type DecisionJudge = z.infer<typeof DecisionJudge>;

/** The owner's choice: APPROVE, REJECT (with targets and kind), ACCEPT, GRANT (the amount), a title, a pronunciation… */
export const DecisionChoice = z.object({
  action: z.string().trim().min(1).max(60),
  detail: z.record(z.string(), z.unknown()).default({}),
});
export type DecisionChoice = z.infer<typeof DecisionChoice>;

export const DecisionReasonTags = z.array(z.enum(WHY_CHIP_KEYS)).max(8);

/** One row of owner_decisions, as the API shows it. */
export const OwnerDecision = z.object({
  id: z.uuid(),
  sourceKey: z.string().min(3).max(300),
  channelId: z.uuid().nullable(),
  episodeId: z.uuid().nullable(),
  projectId: z.uuid().nullable(),
  stage: z.enum(DECISION_STAGES),
  kind: z.enum(DECISION_KINDS),
  artifactKind: z.string().max(60).nullable(),
  artifactId: z.string().max(300).nullable(),
  artifactVersion: z.number().int().nullable(),
  guideVersion: z.number().int().nullable(),
  judgementId: z.uuid().nullable(),
  judge: DecisionJudge.nullable(),
  machine: z.record(z.string(), z.unknown()).nullable(),
  choice: DecisionChoice,
  agreement: z.enum(DECISION_AGREEMENTS),
  reason: z.string().max(4000).nullable(),
  reasonTags: DecisionReasonTags,
  reasonAsked: z.enum(REASON_ASKED),
  actor: z.string().min(1).max(200),
  createdAt: z.string(),
  reasonAt: z.string().nullable(),
  mock: z.boolean(),
});
export type OwnerDecision = z.infer<typeof OwnerDecision>;

/**
 * What a decision path hands captureDecision (packages/pipeline/src/decisions.ts): the fact, what was decided on and
 * how. The Judge's copy, the agreement, `mock` and `reasonAsked` are filled in by capture.
 */
export const OwnerDecisionDraft = z.object({
  sourceKey: z.string().trim().min(3).max(300),
  kind: z.enum(DECISION_KINDS),
  stage: z.enum(DECISION_STAGES),
  channelId: z.uuid().nullable().default(null),
  episodeId: z.uuid().nullable().default(null),
  projectId: z.uuid().nullable().default(null),
  artifact: z.object({ kind: z.string().min(1).max(60), id: z.string().min(1).max(300), version: z.number().int().nullable().default(null) }).nullable().default(null),
  guideVersion: z.number().int().nullable().default(null),
  /** The Judge's verdict: one the path already knows, or the newest on this artifact (and version) before the decision (§3.3). */
  judgement: z
    .union([
      z.object({ id: z.uuid() }),
      z
        .object({ gate: z.enum(JUDGE_GATES).optional(), artifactId: z.string().min(1).optional(), artifactVersion: z.number().int().nullable().optional(), projectId: z.uuid().optional() })
        .refine((j) => j.artifactId !== undefined || j.projectId !== undefined, { message: 'an artifact or a project to look the judgement up on' }),
    ])
    .nullable()
    .default(null),
  machine: z.record(z.string(), z.unknown()).nullable().default(null),
  /** Whether the owner took the machine's first proposal (pronunciation, title, thumbnail); null: no proposal to compare. */
  machineAgrees: z.boolean().nullable().default(null),
  choice: DecisionChoice,
  reason: z.string().trim().max(4000).nullable().default(null),
  reasonTags: DecisionReasonTags.default([]),
  /** The decision's own contract demands a reason (Gate 1 deny, Gate 2 reject). */
  reasonRequired: z.boolean().default(false),
  /** This record may be asked "Why?" (false: a sibling of the record that is, as the stories not picked at Gate 1). */
  askable: z.boolean().default(true),
  actor: z.string().trim().min(1).max(200),
  /** When the decision was made: the fact's own time. */
  at: z.coerce.date(),
  /** The projects whose provider calls say whether the work was made with stand-ins (a mock provider, the rehearsal's scripted ones). */
  mockProjects: z.array(z.uuid()).max(40).default([]),
  /** Known already (a sample made on stand-ins). */
  mock: z.boolean().optional(),
});
export type OwnerDecisionDraft = z.input<typeof OwnerDecisionDraft>;
export type ParsedDecisionDraft = z.output<typeof OwnerDecisionDraft>;

/**
 * PATCH /api/decisions/:id/reason: chips, one line, or skip (the row tapped away). What is sent replaces what was
 * there (an empty line or no chips clears it: a chip tapped off); something must be sent.
 */
export const DecisionReasonInput = z
  .strictObject({
    reason: z.string().trim().max(500).optional(),
    tags: DecisionReasonTags.optional(),
    skip: z.literal(true).optional(),
  })
  .refine((v) => v.skip === true || v.reason !== undefined || v.tags !== undefined, { message: 'a reason, a chip, or skip' });
export type DecisionReasonInput = z.infer<typeof DecisionReasonInput>;

/** POST /api/channels/:ref/sample/notes: the owner's word on the sample (the sample's "Why?" row, a review note). */
export const SampleNoteInput = z
  .strictObject({
    sampleId: z.uuid(),
    reason: z.string().trim().max(500).optional(),
    tags: DecisionReasonTags.optional(),
  })
  .refine((v) => (v.reason?.length ?? 0) > 0 || (v.tags?.length ?? 0) > 0, { message: 'a chip or a line' });
export type SampleNoteInput = z.infer<typeof SampleNoteInput>;

/** What a decision route adds to its answer (§3.2): the new record, so the phone can attach a reason to it. */
export interface DecisionRef {
  id: string;
  kind: DecisionKind;
  /** Show the "Why?" row (§3.4: always after an overrule; otherwise at most twice a day, and not after five skips in a row). */
  ask: boolean;
  /** The owner overruled the Judge. */
  overruled: boolean;
  reasonAsked: ReasonAsked;
}

// ── Source keys ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The durable fact a record mirrors. One fact can give several records (a Gate 1 start: one per story); they share the
 * part before `#`, their group: a reason given on one is given to its siblings of the same kind.
 */
export const DECISION_SOURCES = {
  approval: (id: string) => `approval:${id}`,
  event: (id: string) => `event:${id}`,
  ledger: (decisionKey: string) => `ledger:${decisionKey}`,
  pronunciation: (id: string, updatedAt: Date) => `pronunciation:${id}:${updatedAt.toISOString()}`,
  /** A film package's pick before Gate 2 (one record per value picked: the package keeps only the latest). */
  packagePick: (id: string, what: 'title' | 'thumbnail', value: string) => `package:${id}:${what}:${value.slice(0, 200).replace(/#/g, '%23')}`,
  note: (id: string) => `note:${id}`,
  noteResolved: (id: string, status: string) => `note:${id}:${status}`,
  storyboardDecision: (id: string) => `storyboard-decision:${id}`,
  example: (id: string, status: string, version: number) => `example:${id}:${status}:${version}`,
  /** An idea is decided once (its status moves on after: APPROVED, then STARTED): named by when. */
  idea: (id: string, decidedAt: Date) => `idea:${id}:${decidedAt.toISOString()}`,
} as const;

/** One record of several from the same fact. */
export const sourcePart = (sourceKey: string, part: string): string => `${sourceKey}#${part}`;
/** The fact a record mirrors, less the part: the group its siblings share. */
export const sourceGroup = (sourceKey: string): string => sourceKey.split('#')[0]!;

// ── The agreement, by code (§4.1) ──────────────────────────────────────────────────────────────────────────────────

export interface AgreementInput {
  kind: DecisionKind;
  /** The owner's action (APPROVE, REJECT, ACCEPT, CONTINUE, APPROVED, REJECTED…). */
  action: string;
  /** The Judge's verdict at the time (null: none). */
  verdict: JudgeVerdict | null;
  /** The owner took the machine's first proposal (null: none to compare). */
  machineAgrees: boolean | null;
}

const APPROVING = new Set(['APPROVE', 'APPROVED']);
const REJECTING = new Set(['REJECT', 'REJECTED']);

/**
 * How the owner's decision compares with the Judge's verdict at the time, or with the machine's first proposal
 * (docs/design/LEARNING_LOOP.md §4.1). Only the comparisons that table names are made at write; every other kind is
 * NONE (a Gate 1 pick is compared later, with the COMMISSION scores on the taste criteria, by Phase 1).
 */
export function decisionAgreement(a: AgreementInput): DecisionAgreement {
  const v = a.verdict;
  switch (a.kind) {
    case 'GATE2_APPROVE':
      if (!v || v === 'REJECT') return 'NONE';
      return v === 'PASS' ? 'AGREE' : 'OWNER_KEPT';
    case 'GATE2_REJECT':
      if (!v || v === 'REJECT') return 'NONE';
      return v === 'PASS' ? 'OWNER_REJECTED' : 'AGREE';
    case 'HOLD_ANSWER':
      if (!v) return 'NONE';
      if (a.action === 'ACCEPT') return 'OWNER_KEPT';
      if (a.action === 'CONTINUE') return 'AGREE';
      return 'NONE';
    case 'FIRST_STORY_SCRIPT':
    case 'FIRST_STORY_WATCH':
      // The stop is made once the Judge passed story 1's script (its render): going on agrees, asking for a change
      // rejects what the Judge passed.
      if (v !== 'PASS') return 'NONE';
      if (a.action === 'CONTINUE') return 'AGREE';
      if (a.action === 'CHANGE') return 'OWNER_REJECTED';
      return 'NONE';
    case 'STAGE_GATE':
      if (!v || v === 'REJECT') return 'NONE';
      if (APPROVING.has(a.action)) return v === 'PASS' ? 'AGREE' : 'OWNER_KEPT';
      if (REJECTING.has(a.action)) return v === 'PASS' ? 'OWNER_REJECTED' : 'AGREE';
      return 'NONE';
    case 'PRONUNCIATION':
    case 'TITLE_PICK':
    case 'THUMBNAIL_PICK':
      if (a.machineAgrees === null) return 'NONE';
      return a.machineAgrees ? 'AGREE' : 'OWNER_REJECTED';
    default:
      return 'NONE';
  }
}

/** The owner overruled the Judge (not merely a machine proposal): the "Why?" row is always shown. */
export const overruledJudge = (agreement: DecisionAgreement, verdict: JudgeVerdict | null): boolean => verdict !== null && (agreement === 'OWNER_KEPT' || agreement === 'OWNER_REJECTED');

/**
 * Whether a record may teach anything (§4.6, §7): never one made with stand-ins or in a rehearsal (`mock`), and never
 * the Autopilot's own approvals (`judge`). Such records are kept, and never used for learning.
 */
export const isLearnable = (d: Pick<OwnerDecision, 'mock' | 'actor'>): boolean => !d.mock && d.actor !== 'judge';

// ── Asking why, without nagging (§3.4) ─────────────────────────────────────────────────────────────────────────────

export const WHY_ASK = {
  /** Asked at most this many times a day (overrulings aside). */
  perDay: 2,
  /** After this many skips in a row… */
  backoffSkips: 5,
  /** …only overrulings are asked for, for this long. */
  backoffDays: 14,
  /** A reason can be added or changed for this long (PATCH /api/decisions/:id/reason). */
  editableDays: 7,
} as const;

/**
 * The decisions the dashboard shows the "Why?" row after (LEARN-0: Gate 1's picks and Gate 2's approval). The required
 * reasons are asked with the decision itself, and the sample page's row is a note the owner chooses to write. Any other
 * decision is never asked: a record asked where no row is shown would count as a skip and back the asking off. A kind
 * joins this list with its row.
 */
export const WHY_ROW_KINDS = ['GATE1_PICK', 'GATE2_APPROVE'] as const satisfies readonly DecisionKind[];

/** One earlier decision the owner was asked about (its group: a Gate 1 start's stories count once). */
export interface AskedBefore {
  group: string;
  at: Date;
  /** A reason or a chip was given. */
  answered: boolean;
  overruled: boolean;
}

const DAY_MS = 86_400_000;

/**
 * Whether to show the "Why?" row: always when the owner overruled the Judge; otherwise at most WHY_ASK.perDay times in
 * the last day, and not while backing off (five asked decisions in a row unanswered, the newest under two weeks old).
 * An earlier row left unanswered counts as skipped once a later decision is made: the owner has left that card.
 */
export function shouldAskWhy(o: { overruled: boolean; now: Date; history: readonly AskedBefore[] }): boolean {
  if (o.overruled) return true;
  const groups = new Map<string, AskedBefore>();
  for (const h of o.history) {
    const g = groups.get(h.group);
    groups.set(h.group, g ? { ...g, at: g.at > h.at ? g.at : h.at, answered: g.answered || h.answered, overruled: g.overruled || h.overruled } : h);
  }
  const newestFirst = [...groups.values()].sort((a, b) => b.at.getTime() - a.at.getTime());
  let skips = 0;
  for (const g of newestFirst) {
    if (g.answered) break;
    skips += 1;
  }
  if (skips >= WHY_ASK.backoffSkips && o.now.getTime() - newestFirst[0]!.at.getTime() < WHY_ASK.backoffDays * DAY_MS) return false;
  const today = newestFirst.filter((g) => !g.overruled && o.now.getTime() - g.at.getTime() < DAY_MS).length;
  return today < WHY_ASK.perDay;
}

/** The guide areas and criteria a set of chips points at (what Phase 1 attributes a disagreement to). */
export function chipTargets(tags: readonly WhyChipKey[]): { areas: GuideRuleArea[]; criteria: string[]; overrule: boolean; budget: boolean } {
  const areas = new Set<GuideRuleArea>();
  const criteria = new Set<string>();
  let overrule = false;
  let budget = false;
  for (const t of tags) {
    const c: WhyChip = WHY_CHIPS[t];
    if (c.area) areas.add(c.area);
    for (const k of c.criteria) criteria.add(k);
    overrule ||= c.overrule === true;
    budget ||= c.budget === true;
  }
  return { areas: GUIDE_RULE_AREAS.filter((a) => areas.has(a)), criteria: [...criteria], overrule, budget };
}
