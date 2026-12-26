import type { RuntimeTarget, ScriptIssue, ScriptReviewChange, ScriptReviewer } from '@docengine/core';
import {
  allBlocks,
  cleanRef,
  derive,
  normalizeBlock,
  parseRef,
  renumber,
  type DraftBlock,
  type ScriptDraft,
} from './draft.ts';
import { wordsMark } from './carry.ts';
import { claimLinksLost } from './evidence.ts';
import { checkScript, isBlocking, type ScriptFinding, type ScriptFindingKind } from './rules.ts';
import type { ScriptPatch, WriterBlock } from './schemas.ts';
import type { ScriptScope } from './scope.ts';

/**
 * Granular review: a reviewer's patch is a list of changes, and each change
 * is judged on its own. It is tried on a copy of the script as it stands
 * (with the changes kept so far), the rules run, and it is kept only if it
 * adds no blocking finding — no weaker evidence, class, claim link, fiction
 * or real-person boundary, quotation, uncertainty wording, architecture,
 * sequence or central question. A fault its block already had, in better
 * words, is not a new one; one that the fact checker's correction of a
 * serious issue turns up in a block it did not touch is noted on its record,
 * and the version's own gate still finds it (KI-997).
 * A change that cannot apply (its block is
 * gone, outside the sections the run may change, or it changes nothing) is
 * skipped. One bad change never costs the good ones. The record of every
 * change — what, where, why, what became of it, which rule decided — is
 * saved with the version.
 *
 * The rules prefer slightly weaker prose with correct evidence over better
 * prose that blurs it: a change that improves the writing but breaks an
 * invariant is rejected.
 */

/** What each blocking rule protects: the reason a change that breaks it is rejected. */
export const INVARIANT: Partial<Record<ScriptFindingKind, string>> = {
  CLAIM_OUTSIDE_ARCHITECTURE: 'architecture constraints',
  NOT_IN_ARCHITECTURE: 'architecture constraints',
  BLOCK_WITHOUT_EVIDENCE: 'evidence traceability',
  UNSUPPORTED_FIGURE: 'evidence traceability',
  PERSON_OUTSIDE_ARCHITECTURE: 'architecture constraints',
  PERSON_WITHOUT_EVIDENCE: 'real-person boundaries',
  ASSERTION_UNCITED: 'claim relationships',
  CLAIM_LINK_LOST: 'claim relationships',
  UNKNOWN_NAME: 'evidence traceability',
  CLASS_MISMATCH: 'information-class integrity',
  DOCUMENTED_NOT_ESTABLISHED: 'information-class integrity',
  FRAMING_WITH_FACTS: 'information-class integrity',
  FICTION_NOT_ALLOWED: 'fictional-character boundaries',
  MYTH_AS_FACT: 'uncertainty presentation',
  DISPUTED_AS_FACT: 'uncertainty presentation',
  UNVERIFIED_AS_FACT: 'uncertainty presentation',
  PROBABLE_UNHEDGED: 'uncertainty presentation',
  UNCERTAINTY_UPGRADED: 'uncertainty presentation',
  FICTION_IN_DOCUMENTED: 'fictional-character boundaries',
  FICTION_REAL_INTERACTION: 'fictional-character boundaries',
  FICTION_DOCUMENTED_ACT: 'fictional-character boundaries',
  FICTION_WITH_FACTS: 'fictional-character boundaries',
  FICTION_INVENTED_LINE: "the channel's fiction policy (no invented lines)",
  INVENTED_INTERIORITY: "the channel's fiction policy (no invented thoughts or motives)",
  UNDECLARED_SPEAKER: 'architecture constraints',
  REAL_PERSON_INVENTED_SPEECH: 'real-person boundaries',
  FICTIONAL_RECORDED_QUOTE: 'recorded-quote integrity',
  UNVERIFIED_RECORDED_QUOTE: 'recorded-quote integrity',
  FABRICATED_QUOTE: 'recorded-quote integrity',
  SEQUENCE_MISSING: 'the approved story sequence',
  CENTRAL_QUESTION_NOT_POSED: 'the central narrative question',
  CENTRAL_QUESTION_ABANDONED: 'the central narrative question',
  RUNTIME_OFF: 'the runtime range',
  OPEN_CRITICAL_FACT_ISSUE: 'factual defensibility',
  FACT_RECHECK_REQUIRED: 'factual defensibility',
  DIRECTION_IN_NARRATION: 'the semantic layers (only narration is spoken)',
  EPISODE_REFERENCE: "an anthology story's self-containment (no word of its episode)",
  NARRATION_FIGURE_CHANGED: 'factual meaning (every figure kept)',
  NARRATION_NAME_CHANGED: 'historical identities',
  NARRATION_KEPT_LINE_LOST: 'the strongest lines',
  NARRATION_QUOTE_TOUCHED: 'recorded-quote integrity',
  NARRATION_HEDGE_DROPPED: 'uncertainty presentation',
  NARRATION_PATTERN_ADDED: 'the house style (no new machine habits)',
  NARRATION_MONEY_UNSOURCED: 'money context from the evidence only',
  NARRATION_LENGTH_DRIFT: 'a polish, not a rewrite',
};

/** One change of a patch, numbered in the reviewer's order: edits, then removals, then insertions. */
export interface ProposedChange {
  id: string;
  reviewer: ScriptReviewer;
  type: 'EDIT' | 'REMOVE' | 'INSERT';
  /** The block as the reviewer saw it ("<sequence>.<n>"); for an insertion, the block it follows ("<sequence>.0": the start of a section). */
  ref: string;
  reason: string;
  edit?: Pick<ScriptPatch['edits'][number], 'text' | 'infoClass' | 'claimKeys' | 'beatIds'>;
  block?: WriterBlock;
}

const PREFIX: Record<ScriptReviewer, string> = { SCRIPT_EDITOR: 'E', FACT_CHECKER: 'F', PERFORMANCE: 'P', NARRATION: 'N' };

export function proposals(patch: ScriptPatch, reviewer: ScriptReviewer): ProposedChange[] {
  let n = 0;
  const id = () => `${PREFIX[reviewer]}${++n}`;
  return [
    ...patch.edits.map((e) => ({
      id: id(),
      reviewer,
      type: 'EDIT' as const,
      ref: cleanRef(e.ref),
      reason: e.reason.trim(),
      edit: { text: e.text, infoClass: e.infoClass, claimKeys: e.claimKeys, beatIds: e.beatIds },
    })),
    ...patch.removals.map((r) => ({
      id: id(),
      reviewer,
      type: 'REMOVE' as const,
      ref: cleanRef(r.ref),
      reason: r.reason.trim(),
    })),
    ...patch.insertions.map((i) => ({
      id: id(),
      reviewer,
      type: 'INSERT' as const,
      ref: cleanRef(i.after),
      reason: i.reason.trim(),
      block: i.block,
    })),
  ];
}

export interface ReviewContext {
  scope: ScriptScope;
  target: RuntimeTarget;
  /** Sections the reviewer may change (a section rewrite reviews only those it rewrote). */
  allowed: ReadonlySet<number>;
  /** The version this run started from: claim links and refrains are kept against it. */
  base: ScriptDraft | null;
  /** Lines kept on purpose by a refinement. */
  kept?: readonly string[];
  /**
   * A reviewer's own invariants, beyond the rules (the narration pass's):
   * findings that reject a change, given the block before and after it. A
   * string skips the change instead (it has nothing to do there).
   */
  guard?: (before: DraftBlock | null, after: DraftBlock | null, change: ProposedChange) => ScriptFinding[] | string;
}

export interface ReviewOutcome {
  draft: ScriptDraft;
  changes: ScriptReviewChange[];
  /** Where each block the reviewer saw is now, by its reference then and now (null when removed). */
  keyMap: Map<string, string | null>;
  /** Notes from the changes that were kept (claims linked or dropped while normalizing them). */
  notes: string[];
}

type Uid = string;
interface Indexed extends DraftBlock {
  uid: Uid;
}

/** The draft with an identity on every block that survives renumbering. */
function withIds(draft: ScriptDraft): ScriptDraft {
  let n = 0;
  return { ...draft, sections: draft.sections.map((s) => ({ ...s, blocks: s.blocks.map((b) => ({ ...b, uid: `u${++n}` })) })) };
}
const uidOf = (b: DraftBlock) => (b as Indexed).uid;

function locate(draft: ScriptDraft, uid: Uid): { s: number; i: number; block: DraftBlock } | null {
  for (let s = 0; s < draft.sections.length; s++) {
    const i = draft.sections[s]!.blocks.findIndex((b) => uidOf(b) === uid);
    if (i >= 0) return { s, i, block: draft.sections[s]!.blocks[i]! };
  }
  return null;
}

/** A copy of the draft with one section's blocks replaced (renumbered). */
function withSection(draft: ScriptDraft, s: number, blocks: DraftBlock[]): ScriptDraft {
  return { ...draft, sections: draft.sections.map((x, n) => (n === s ? renumber({ ...x, blocks }) : x)) };
}

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

type Tried = { draft: ScriptDraft; original: string | null; proposed: string | null; uid: Uid | null } | { skip: string; original: string | null; proposed: string | null };

/** Apply one change to a copy of the draft, or say why it cannot apply. */
function applyChange(work: ScriptDraft, c: ProposedChange, shown: ReadonlyMap<string, Uid>, ctx: ReviewContext, notes: string[]): Tried {
  if (c.type === 'INSERT') {
    const proposed = clean(c.block?.text);
    const r = parseRef(c.ref);
    const s = r ? work.sections.findIndex((x) => x.sequence === r.sequence) : -1;
    if (!r || s < 0) return { skip: `There is no section to insert into at ${c.ref}`, original: null, proposed };
    if (!ctx.allowed.has(r.sequence)) return { skip: `Section ${r.sequence} is not one this run may change`, original: null, proposed };
    let at = 0;
    if (r.index >= 0) {
      const anchor = shown.get(c.ref);
      if (!anchor) return { skip: `There is no block ${c.ref} in the version it reviewed`, original: null, proposed };
      const idx = work.sections[s]!.blocks.findIndex((b) => uidOf(b) === anchor);
      if (idx < 0) return { skip: `The block it follows (${c.ref}) was removed by an earlier change`, original: null, proposed };
      at = idx + 1;
    }
    const fresh = { ...normalizeBlock(c.block!, ctx.scope, notes, `${c.id} (after ${c.ref})`), uid: c.id };
    if (!fresh.text) return { skip: 'The new block is empty', original: null, proposed };
    const blocks = [...work.sections[s]!.blocks];
    blocks.splice(at, 0, fresh);
    return { draft: withSection(work, s, blocks), original: null, proposed: fresh.text, uid: c.id };
  }
  const uid = shown.get(c.ref);
  const proposedText = c.type === 'EDIT' ? clean(c.edit?.text) || null : null;
  if (!uid) return { skip: `There is no block ${c.ref} in the version it reviewed`, original: null, proposed: proposedText };
  const at = locate(work, uid);
  if (!at) return { skip: `Block ${c.ref} was removed by an earlier change`, original: null, proposed: proposedText };
  const sequence = work.sections[at.s]!.sequence;
  const original = at.block.text;
  if (!ctx.allowed.has(sequence)) return { skip: `Section ${sequence} is not one this run may change`, original, proposed: proposedText };
  if (c.type === 'REMOVE') {
    const blocks = work.sections[at.s]!.blocks.filter((_, i) => i !== at.i);
    return { draft: withSection(work, at.s, blocks), original, proposed: null, uid };
  }
  const e = c.edit!;
  const b = at.block;
  const text = clean(e.text) || b.text;
  const infoClass = e.infoClass ?? b.infoClass;
  const claimKeys = e.claimKeys ?? b.claimKeys;
  const beatIds = e.beatIds ?? b.beatIds;
  if (text === b.text && infoClass === b.infoClass && sameList(claimKeys, b.claimKeys) && sameList(beatIds, b.beatIds)) return { skip: 'It changes nothing', original, proposed: text };
  const fresh = normalizeBlock({ text, infoClass, beatIds, claimKeys, speakerId: b.speakerId, speechKind: b.speechKind, visual: b.visual }, ctx.scope, notes, `${c.id} (${c.ref})`);
  const next = derive({ ...fresh, key: b.key, generatedText: fresh.text, delivery: b.delivery, centralQuestion: b.centralQuestion, uid } as Indexed, ctx.scope);
  const blocks = [...work.sections[at.s]!.blocks];
  blocks[at.i] = next;
  return { draft: withSection(work, at.s, blocks), original, proposed: next.text, uid };
}

interface Judged {
  blocking: Map<string, { finding: ScriptFinding; uid: Uid | null }>;
  all: Map<string, ScriptFinding>;
}

/** Rules on the whole telling that name a block all the same: a change answers for them wherever they turn up. */
const WHOLE_SCRIPT: readonly ScriptFindingKind[] = [
  'CENTRAL_QUESTION_ABANDONED',
  'CLAIM_LINK_LOST',
  'OPEN_CRITICAL_FACT_ISSUE',
  'FACT_RECHECK_REQUIRED',
];

/**
 * The findings of a draft keyed by what they are about: blocking findings by
 * rule, block identity and what they name (its claims, people and figures:
 * `about`; without it the wording, block numbers aside, which change when
 * blocks move); warnings by rule and place. KI-997: the wording quotes the
 * sentence, so a sentence that was only put better had a "new" fault, and the
 * good edit was thrown away.
 */
function judge(draft: ScriptDraft, ctx: ReviewContext): Judged {
  const uids = new Map(allBlocks(draft).map((b) => [b.key, uidOf(b)]));
  const blocking: Judged['blocking'] = new Map();
  const all = new Map<string, ScriptFinding>();
  for (const f of checkScript(draft, ctx.scope, { target: ctx.target, previous: ctx.base, kept: ctx.kept })) {
    const where = f.ref === null ? 'script' : (uids.get(f.ref) ?? f.ref);
    const block = f.ref !== null && uids.has(f.ref);
    if (isBlocking(f)) {
      const uid = block && !WHOLE_SCRIPT.includes(f.kind) ? where : null;
      const about = f.about?.length === 0 ? [''] : (f.about ?? [block ? f.detail.replace(/\b\d+\.\d+\b/g, '#') : '']);
      for (const x of about) blocking.set(`${f.kind}|${where}|${x}`, { finding: f, uid });
    }
    all.set(`${f.kind}|${where}`, f);
  }
  return { blocking, all };
}

const unique = <T>(xs: readonly T[]) => [...new Set(xs)];

/** Why a change was rejected, in the words of the invariant it breaks and the rule that found it. */
export function rejection(fs: readonly ScriptFinding[]): string {
  const first = fs[0]!;
  const invariants = unique(fs.map((f) => INVARIANT[f.kind] ?? 'the rules'));
  const more = fs.length > 1 ? ` (and ${fs.length - 1} more: ${unique(fs.slice(1).map((f) => f.kind)).join(', ')})` : '';
  return `Violates ${invariants.join('; ')} — ${first.detail} [${first.kind}]${more}`;
}

/** A reviewer's changes, with the issues it found (the fact checker's say what each correction is worth). */
export type ReviewerPatch = ScriptPatch & { issues?: readonly Pick<ScriptIssue, 'ref' | 'severity'>[] };

/** Judge every change of a reviewer's patch on its own, keep the safe ones, and record what became of each. */
export function reviewPatch(
  draft: ScriptDraft,
  patch: ReviewerPatch,
  reviewer: ScriptReviewer,
  ctx: ReviewContext,
): ReviewOutcome {
  const initial = withIds(draft);
  const shown = new Map(allBlocks(initial).map((b) => [b.key, uidOf(b)]));
  const changes: ScriptReviewChange[] = [];
  const saved = new Map<string, Uid | null>();
  const notes: string[] = [];
  let work = initial;
  let current = judge(work, ctx);
  const start = current;
  // Faults that turned up in blocks the kept changes did not touch: noted, and no reason to throw those changes out.
  const elsewhere = new Set<string>();
  // The blocks the fact checker found something serious in: what it corrects there is worth a fault elsewhere.
  const serious = new Set(
    reviewer === 'FACT_CHECKER'
      ? (patch.issues ?? []).filter((i) => i.ref && i.severity !== 'MINOR').map((i) => cleanRef(i.ref!))
      : [],
  );

  for (const c of proposals(patch, reviewer)) {
    const local: string[] = [];
    const tried = applyChange(work, c, shown, ctx, local);
    const section = parseRef(c.ref)?.sequence ?? null;
    const record = { id: c.id, reviewer, type: c.type, section, ref: c.ref, savedRef: null, originalText: tried.original, proposedText: tried.proposed, reason: c.reason };
    if ('skip' in tried) {
      changes.push({ ...record, status: 'SKIPPED', rulesImpacted: [], rejectionReason: tried.skip });
      continue;
    }
    let guarded: ScriptFinding[] = [];
    if (ctx.guard) {
      const before = c.type === 'INSERT' ? null : (allBlocks(work).find((b) => uidOf(b) === tried.uid) ?? null);
      const now = c.type === 'REMOVE' ? null : (allBlocks(tried.draft).find((b) => uidOf(b) === tried.uid) ?? null);
      const g = ctx.guard(before, now, c);
      if (typeof g === 'string') {
        changes.push({ ...record, status: 'SKIPPED', rulesImpacted: [], rejectionReason: g });
        continue;
      }
      guarded = g;
    }
    const after = judge(tried.draft, ctx);
    const added = [...after.blocking].filter(([k]) => !current.blocking.has(k));
    // KI-997: some rules read the whole script (which words are its topic), so taking a word out of one block can turn
    // up a fault in another. It was the fact checker's true correction, refused for a block it never touched. The fault
    // still stops the version, so only a serious issue is worth it: a minor point, or a line that only reads better, is
    // refused as before.
    const remarks = serious.has(c.ref) ? added.filter(([, x]) => x.uid !== null && x.uid !== tried.uid) : [];
    // New blocking findings, claim links this change itself dropped, and the reviewer's own invariants.
    const introduced = [
      ...unique(added.filter((x) => !remarks.includes(x)).map(([, x]) => x.finding)),
      ...claimLinksLost(tried.draft, work, ctx.scope),
      ...guarded,
    ];
    if (introduced.length) {
      changes.push({ ...record, status: 'REJECTED', rulesImpacted: unique(introduced.map((f) => f.kind)), rejectionReason: rejection(introduced) });
      continue;
    }
    const resolved = [...current.all].filter(([k]) => !after.all.has(k)).map(([, f]) => `resolves ${f.kind}`);
    const noted = remarks.map(([k, x]) => {
      elsewhere.add(k);
      return `adds ${x.finding.kind} in block ${x.finding.ref}, which it does not change`;
    });
    const places = new Set(remarks.map(([, x]) => `${x.finding.kind}|${x.uid}`));
    const adds = [...after.all]
      .filter(([k]) => !current.all.has(k) && !places.has(k))
      .map(([, f]) => `adds ${f.kind}${isBlocking(f) ? '' : ' (warning)'}`);
    changes.push({
      ...record,
      status: 'ACCEPTED',
      rulesImpacted: unique([...resolved, ...adds, ...noted]),
      rejectionReason: null,
    });
    saved.set(c.id, c.type === 'REMOVE' ? null : tried.uid);
    work = tried.draft;
    current = after;
    notes.push(...local);
  }

  // Final validation: the kept changes together add no blocking finding and lose no claim link.
  const left = [...current.blocking]
    .filter(([k]) => !start.blocking.has(k) && !elsewhere.has(k))
    .map(([, x]) => x.finding);
  const broken = [...unique(left), ...claimLinksLost(work, initial, ctx.scope)];
  if (broken.length && changes.some((c) => c.status === 'ACCEPTED')) {
    for (const c of changes) if (c.status === 'ACCEPTED') Object.assign(c, { status: 'REJECTED', rulesImpacted: unique(broken.map((f) => f.kind)), rejectionReason: `Final validation: the kept changes together — ${rejection(broken)}` });
    work = initial;
    saved.clear();
    notes.length = 0;
  }

  const keyOf = new Map(allBlocks(work).map((b) => [uidOf(b), b.key]));
  for (const c of changes) {
    if (c.status !== 'ACCEPTED') continue;
    const uid = saved.get(c.id);
    c.savedRef = uid ? (keyOf.get(uid) ?? null) : null;
  }
  const keyMap = new Map([...shown].map(([ref, uid]) => [ref, keyOf.get(uid) ?? null]));
  return { draft: reviewer === 'FACT_CHECKER' ? markRead(work, ctx.allowed) : work, changes, keyMap, notes };
}

/** KI-997: the draft, its words marked as read in the sections a fact check read (quality.ts tells the others). */
const markRead = (draft: ScriptDraft, read: ReadonlySet<number>): ScriptDraft => ({
  ...draft,
  sections: draft.sections.map((s) =>
    read.has(s.sequence)
      ? { ...s, blocks: s.blocks.map((b) => ({ ...b, factChecked: wordsMark(b.text) })) }
      : s,
  ),
});

/** Where a reviewer's issue stands after its changes were judged. */
export function issueResolution(named: string | null, outcome: ReviewOutcome): Pick<ScriptIssue, 'ref' | 'resolution'> {
  if (!named) return { ref: null, resolution: 'recorded' };
  const ref = cleanRef(named);
  const now = outcome.keyMap.has(ref) ? outcome.keyMap.get(ref)! : ref;
  const mine = outcome.changes.filter((c) => c.ref === ref && c.type !== 'INSERT');
  const kept = mine.find((c) => c.status === 'ACCEPTED');
  if (kept) return { ref: now, resolution: now === null ? `fixed: the block was removed (${kept.id})` : `fixed by its own change (${kept.id})` };
  const refused = mine.find((c) => c.status === 'REJECTED');
  if (refused) return { ref: now ?? ref, resolution: `open: its change ${refused.id} was rejected — ${refused.rejectionReason}` };
  return { ref: now ?? ref, resolution: 'open: left for the editor' };
}

/** One line for the run's notes: how many of a reviewer's changes were kept, rejected and skipped. */
export function reviewSummary(who: string, changes: readonly ScriptReviewChange[]): string | null {
  if (!changes.length) return null;
  const n = (s: ScriptReviewChange['status']) => changes.filter((c) => c.status === s).length;
  return `${who}: ${n('ACCEPTED')} of ${changes.length} change(s) kept, ${n('REJECTED')} rejected, ${n('SKIPPED')} skipped`;
}
