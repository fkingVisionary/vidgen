import { createHash } from 'node:crypto';
import type { ScriptContent, ScriptIssue } from '@docengine/core';
import { allBlocks, type ScriptDraft } from './draft.ts';

/**
 * A critical fact issue across versions (KNOWN_ISSUES KI-01). Within a
 * version, only a change to the flagged block's narration settles it, and the
 * changed words must be fact-checked again. Across versions the same holds: a
 * version made from another carries each of its open critical issues whose
 * words it still speaks — a fresh fact check that does not find the issue
 * again does not settle it — and each whose words changed but were not
 * fact-checked in the run that made it (a rewrite of other sections, a fact
 * checker that could not answer).
 */

/** Narration as it is spoken: whitespace does not change what a block says. */
export const spokenText = (text: string) => text.replace(/\s+/g, ' ').trim();

/** A short mark of the words as spoken: the same words have the same mark (KI-997: which words were fact-checked). */
export const wordsMark = (text: string) => createHash('sha256').update(spokenText(text)).digest('hex').slice(0, 16);

/** An open critical issue on a block (or on a ref that names none): it blocks approval. */
export const openCritical = (i: ScriptIssue) => i.severity === 'CRITICAL' && i.resolution.startsWith('open') && !!i.ref;

/** Every fact issue a version answers for: its own fact check's, then the open critical issues it carries from the versions before it. */
export function factIssuesOf(content: (Pick<ScriptContent, 'factCheck'> & Partial<Pick<ScriptContent, 'carriedFactIssues'>>) | null | undefined): ScriptIssue[] {
  return [...(content?.factCheck?.issues ?? []), ...(content?.carriedFactIssues ?? [])];
}

/**
 * The words the fact checker judged when it found an issue: kept on the issue; for an issue recorded before they were
 * kept, the block's narration if nobody has edited it since (else unknown).
 */
export function checkedWords(issue: ScriptIssue, block: { text: string; editedAt: string | null }): string | undefined {
  return issue.checkedText ?? (block.editedAt === null ? block.text : undefined);
}

export interface CarryArgs {
  /** The version the run started from: its number, its draft, and the fact issues it answers for (its own and those it carried). */
  base: { version: number; draft: ScriptDraft; issues: readonly ScriptIssue[] };
  /** The new version, as it is saved. */
  draft: ScriptDraft;
  /** Each reviewer's renumbering in the run, in order (a key → its new key; null: removed). */
  keyMaps: readonly ReadonlyMap<string, string | null>[];
  /** The sections the run's fact checker reviewed (none when it could not answer). */
  reviewed: ReadonlySet<number>;
  /** The sections the writer wrote anew in the run (none for a narration pass or a fact check): a block's words may have moved within them. */
  rewritten: ReadonlySet<number>;
  /** The run's own fact issues: one it found again (the same kind on the same block) is not carried twice. */
  found: readonly ScriptIssue[];
}

/**
 * The base's open critical issues that still stand in the new version, in its numbering. An issue is carried when
 * the words it was found in are still spoken — where its block went (through the reviewers' renumbering), or, in a
 * section the writer wrote anew, wherever in that section they moved to — or when its block's words changed but no
 * fact check of this run read them. It is settled when its block is gone, or when its block's new words were
 * fact-checked in this run.
 */
export function carryFactIssues(a: CarryArgs): ScriptIssue[] {
  const before = allBlocks(a.base.draft);
  const blocks = allBlocks(a.draft);
  const sectionOf = new Map(a.draft.sections.flatMap((s) => s.blocks.map((b) => [b.key, s.sequence] as const)));
  const out: ScriptIssue[] = [];
  for (const i of a.base.issues) {
    if (!openCritical(i)) continue;
    const was = before.find((b) => b.key === i.ref);
    // On no block of the base (it failed closed there): the run's own fact check decides.
    if (!was) continue;
    const checked = checkedWords(i, was);
    const from = i.carriedFrom ?? a.base.version;
    const followed = a.keyMaps.reduce<string | null>((key, m) => (key !== null && m.has(key) ? (m.get(key) ?? null) : key), i.ref);
    const at = followed === null ? undefined : blocks.find((b) => b.key === followed);
    const same = (text: string) => checked !== undefined && spokenText(text) === spokenText(checked);
    // Words the writer kept in a section it wrote anew may sit in another block of it (the same words elsewhere in the script are another block's).
    const sequence = a.base.draft.sections.find((s) => s.blocks.some((b) => b.key === i.ref))!.sequence;
    const moved = a.rewritten.has(sequence) ? a.draft.sections.find((s) => s.sequence === sequence)?.blocks.find((b) => same(b.text)) : undefined;
    const still = at && same(at.text) ? at : moved;
    if (still) {
      const again = a.found.some((f) => openCritical(f) && f.ref === still.key && f.kind === i.kind);
      if (!again) out.push({ ...i, ref: still.key, resolution: `open: found in v${from}; the words it was found in are still spoken`, checkedText: checked!, carriedFrom: from });
      continue;
    }
    if (!at || a.reviewed.has(sectionOf.get(at.key)!)) continue;
    out.push({ ...i, ref: at.key, resolution: `open: found in v${from}; the narration changed and has not been fact-checked since`, ...(checked !== undefined ? { checkedText: checked } : {}), carriedFrom: from });
  }
  return out;
}
