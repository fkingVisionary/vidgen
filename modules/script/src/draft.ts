import {
  DEFAULT_DELIVERY,
  blockDurationSec,
  spokenWordCount,
  type BlockPresentation,
  type Pronunciation,
  type ScriptBlockContent,
  type ScriptDelivery,
  type ScriptSectionPlan,
  type SectionReviewStatus,
} from '@docengine/core';
import { SECOND_PERSON, orderedKeys, wordTokens } from '@docengine/story/shared';
import { blockFigures } from './figures.ts';
import type { PerformanceOutput, WriterBlock, WriterOutput } from './schemas.ts';
import { beatClasses, fictionalCast, type ScriptScope } from './scope.ts';

/**
 * A script version in memory: sections (one per architecture sequence) of
 * narration blocks. Built from the writer's output, changed by reviewer
 * patches and the performance pass, then checked by the rules and saved.
 * Everything derived — durations, presentation, fiction markers — is
 * recomputed here, never taken from a model.
 */

export interface DraftBlock extends ScriptBlockContent {
  /** Database id, when loaded from a saved version. */
  rowId?: string;
  /** The text as generated (kept when the editor changes it). */
  generatedText: string;
  /**
   * KI-997: the mark of the words the last fact check of this block read (carry.ts, wordsMark), after its own
   * corrections. Absent: none has, or the version was made before the marks were kept.
   */
  factChecked?: string;
  editedBy: string | null;
  editedAt: string | null;
  /** Poses or answers the central question (tracked with the block through patches and edits). */
  centralQuestion: 'POSED' | 'ANSWERED' | null;
}

export interface DraftSection {
  /** Database id (the scene), when loaded from a saved version. */
  rowId?: string;
  sequence: number;
  /** "SC03" */
  key: string;
  title: string;
  plan: ScriptSectionPlan | null;
  reviewStatus: SectionReviewStatus;
  editorNotes: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** The architecture's estimate for the sequence. */
  targetDurationSec: number | null;
  blocks: DraftBlock[];
  /** Written in this version; false when copied unchanged from the base version. */
  written: boolean;
}

export interface ScriptDraft {
  sections: DraftSection[];
  pronunciations: Pronunciation[];
}

export const sectionKey = (sequence: number) => `SC${String(sequence).padStart(2, '0')}`;
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/**
 * The fictional devices the narration can name. A channel that forbids fiction devices has no viewer inside the story:
 * its narrator's "you" is the person watching, so a "You" an architecture still casts is not looked for in the words
 * (KI-972: every documented line that said "you" to the viewer failed the script).
 */
export const spokenDevices = (scope: ScriptScope) =>
  fictionalCast(scope).filter((c) => c.member.kind !== 'POV_PROXY' || scope.fictionDevices !== 'forbidden');

/** Fictional devices named in a text: composites by name, the viewer's POV by "you" (only when the architecture has one). */
export function fictionalMentions(text: string, scope: ScriptScope): string[] {
  const words = new Set(wordTokens(text));
  const out: string[] = [];
  for (const c of spokenDevices(scope)) {
    if (c.member.kind === 'POV_PROXY') {
      if (SECOND_PERSON.test(text)) out.push(c.member.id);
    } else if (c.tokens.some((t) => words.has(t))) out.push(c.member.id);
  }
  return out;
}

/** Recompute everything derived from a block's text, class, claims and delivery. */
export function derive(b: DraftBlock, scope: ScriptScope): DraftBlock {
  const speaker = b.speakerId ? scope.cast.get(b.speakerId) : undefined;
  const fictionalDevice = b.infoClass === 'FICTION' || Boolean(speaker?.fictional) || fictionalMentions(b.text, scope).length > 0;
  const presentation: BlockPresentation[] = b.claimKeys.flatMap((k) => {
    const p = scope.presentation.get(k);
    return p ? [{ claimKey: k, ...p }] : [];
  });
  // Emphasis must point at words that are in the text.
  const emphasis = b.delivery.emphasis.filter((e) => e.text.trim() && b.text.includes(e.text.trim())).map((e) => ({ ...e, text: e.text.trim() }));
  const delivery: ScriptDelivery = { ...b.delivery, emphasis };
  return {
    ...b,
    fictionalDevice,
    presentation,
    delivery,
    visual: { ...b.visual, fictional: fictionalDevice },
    wordCount: spokenWordCount(b.text),
    estimatedDurationSec: blockDurationSec(b.text, delivery),
  };
}

/**
 * KI-997: an id as a model may write it ("[C004]", "c004", "beat 1.1"), as the one the evidence or the architecture
 * has. An id that is none of theirs in any of these forms stays as it came, and is dropped and noted as before.
 */
function knownId(raw: string, known: (id: string) => boolean): string {
  const id = raw.trim();
  const bare = id.replace(/^[\s[("']*(?:(?:beat|claim)\s+)?|[\s\])"'.,;:]+$/gi, '');
  return [id, bare, bare.toUpperCase()].find(known) ?? id;
}

/**
 * KI-997: who speaks, as a cast id. "NARRATOR" and "none" are the narrator (nobody of the cast), and a name that fits
 * one cast member only is that one. A reviewer's change has no field for the speaker, so a slip here cost a rewrite.
 */
function speakerOf(raw: string | null | undefined, scope: ScriptScope): string | null {
  const id = raw?.trim();
  if (!id) return null;
  if (scope.cast.has(id)) return id;
  if (/^(?:the )?(?:narrator|none|null|nobody)$/i.test(id)) return null;
  const words = wordTokens(id);
  const named = [...scope.cast.values()].filter(
    (c) => words.length > 0 && words.every((w) => wordTokens(c.member.name).includes(w)),
  );
  return named.length === 1 ? named[0]!.member.id : id;
}

/**
 * KI-997: the class a block must have for the beats it tells. Only ever the stricter one: told as documented on beats
 * that are all uncertain, it is uncertain (and must be worded so); a framing line that cites the claims of its beats
 * states facts, so it has their class and answers to its rules. Uncertain only when it cites a claim in doubt: that
 * claim's verdict is what asks for the words, so beside established claims alone a doubt told as fact ("The portrait
 * was burned in a stove.", citing that it was never found) would pass. Anything else stays, and the rules judge it.
 */
function classFor(
  b: Pick<DraftBlock, 'infoClass' | 'beatIds' | 'claimKeys'>,
  scope: ScriptScope,
): DraftBlock['infoClass'] {
  const classes = beatClasses(scope, b.beatIds);
  const plain = classes.size > 0 && [...classes].every((c) => c === 'DOCUMENTED' || c === 'UNCERTAIN');
  if (!plain || (b.infoClass !== 'DOCUMENTED' && b.infoClass !== 'FRAMING')) return b.infoClass;
  const doubtful = b.claimKeys.some((k) => scope.evidence.claim(k)?.verdict !== 'ESTABLISHED');
  if (b.infoClass === 'FRAMING' && b.claimKeys.length > 0 && !classes.has('UNCERTAIN')) return 'DOCUMENTED';
  const uncertain = b.infoClass === 'FRAMING' ? classes.has('UNCERTAIN') : !classes.has('DOCUMENTED');
  return uncertain && doubtful ? 'UNCERTAIN' : b.infoClass;
}

/**
 * A block as the writer (or a reviewer) wrote it, normalized: ids put in the
 * form the evidence has them, unknown claim keys and beat ids dropped (noted),
 * a figure found in another claim of the architecture links that claim
 * (traceability: figures.ts says when), visual details keep only claims of the
 * architecture.
 */
export function normalizeBlock(raw: WriterBlock, scope: ScriptScope, notes: string[], at: string): DraftBlock {
  const text = clean(raw.text);
  const claimId = (k: string) => knownId(k, (id) => scope.evidence.has(id));
  const claimKeys = orderedKeys(raw.claimKeys.map(claimId), scope.evidence);
  const unknownClaims = raw.claimKeys.filter((k) => !scope.evidence.has(claimId(k)));
  if (unknownClaims.length) notes.push(`${at}: ${unknownClaims.join(', ')} not in the approved dossier; dropped`);
  const beatIds = [...new Set(raw.beatIds.map((b) => knownId(b, (id) => scope.beats.has(id))))].filter((id) => {
    if (scope.beats.has(id)) return true;
    notes.push(`${at}: beat ${id} is not in the architecture; dropped`);
    return false;
  });
  const infoClass = classFor({ infoClass: raw.infoClass, beatIds, claimKeys }, scope);
  if (infoClass !== raw.infoClass) notes.push(`${at}: ${raw.infoClass} on ${beatIds.join(', ')}; told as ${infoClass}`);
  // A figure the text uses that another architecture claim has: link that claim (the rules judge the rest).
  if (infoClass !== 'FRAMING' && infoClass !== 'FICTION') {
    const figures = blockFigures(text, claimKeys, scope);
    for (const l of figures.links) {
      for (const k of l.claimKeys) if (!claimKeys.includes(k)) claimKeys.push(k);
      notes.push(`${at}: the figure ${l.figure} comes from ${l.claimKeys.join(', ')}; linked`);
    }
  }
  const mustShow = raw.visual.mustShow
    .map((m) => ({ detail: clean(m.detail), claimKeys: m.claimKeys.map(claimId).filter((k) => scope.claimSet.has(k)) }))
    .filter((m) => m.detail);
  const speakerId = speakerOf(raw.speakerId, scope);
  if (speakerId !== (raw.speakerId?.trim() || null))
    notes.push(`${at}: the speaker "${raw.speakerId}" is ${speakerId ?? 'the narrator'}`);
  const block: DraftBlock = {
    key: '',
    text,
    generatedText: text,
    infoClass,
    beatIds,
    claimKeys: orderedKeys(claimKeys, scope.evidence),
    speakerId,
    speechKind: speakerId ? (raw.speechKind ?? null) : null,
    fictionalDevice: false,
    delivery: { ...DEFAULT_DELIVERY },
    visual: { intent: raw.visual.intent, mustShow, mustAvoid: raw.visual.mustAvoid.map(clean).filter(Boolean), priority: raw.visual.priority, fictional: false, note: clean(raw.visual.note) },
    presentation: [],
    wordCount: 0,
    estimatedDurationSec: 0,
    editedBy: null,
    editedAt: null,
    centralQuestion: null,
  };
  return derive(block, scope);
}

/** Give a section's blocks their keys in order ("3.1", "3.2", …). */
export function renumber(section: DraftSection): DraftSection {
  return { ...section, blocks: section.blocks.map((b, i) => ({ ...b, key: `${section.sequence}.${i + 1}` })) };
}

/**
 * KI-997: a block reference as a model may give it back, as the key it means: the requests print a block as "[2.5]",
 * and "[2.5]", "Block 2.5", "S2.5" or "2.5." lost a reviewer's right correction. Anything else stays as it came, and
 * names no block.
 */
export function cleanRef(ref: string): string {
  const m = /^[\s[("'“‘]*(?:(?:block|section|scene|s)[\s.:#[(]*)?(\d+\.\d+)[\s\])"'”’.,;:]*$/i.exec(ref);
  return m ? m[1]! : ref.trim();
}

/** A block reference ("3.4") as section and index (0-based), or null. */
export function parseRef(ref: string): { sequence: number; index: number } | null {
  const m = /^(\d+)\.(\d+)$/.exec(cleanRef(ref));
  return m ? { sequence: Number(m[1]), index: Number(m[2]) - 1 } : null;
}

/** Sections of the writer's output, in architecture order; a sequence the writer skipped becomes an empty section. */
export function sectionsFromWriter(
  out: WriterOutput,
  scope: ScriptScope,
  sequences: readonly number[],
  plans: ReadonlyMap<number, ScriptSectionPlan>,
  notes: string[],
): DraftSection[] {
  const seen = new Set<number>();
  const byNumber = new Map<number, WriterOutput['sections'][number]>();
  for (const s of out.sections) {
    if (!sequences.includes(s.sequence)) {
      notes.push(`The writer returned section ${s.sequence}, which was not asked for; ignored`);
      continue;
    }
    if (seen.has(s.sequence)) {
      notes.push(`The writer returned section ${s.sequence} twice; the first kept`);
      continue;
    }
    seen.add(s.sequence);
    byNumber.set(s.sequence, s);
  }
  const sections = sequences.map((n) => {
    const seq = scope.sequences.get(n)!;
    const raw = byNumber.get(n);
    const blocks = (raw?.blocks ?? []).map((b, i) => normalizeBlock(b, scope, notes, `Block ${n}.${i + 1}`)).filter((b) => b.text);
    return renumber({
      sequence: n,
      key: sectionKey(n),
      title: seq.title,
      plan: plans.get(n) ?? null,
      reviewStatus: 'PENDING' as const,
      editorNotes: null,
      reviewedBy: null,
      reviewedAt: null,
      targetDurationSec: seq.estimatedDurationSec,
      blocks,
      written: true,
    });
  });
  // The central question: flagged on the blocks that pose and answer it.
  return markCentralQuestion(sections, out.centralQuestion, notes);
}

export function markCentralQuestion(sections: DraftSection[], refs: { posedIn: string | null; answeredIn: string | null }, notes: string[]): DraftSection[] {
  const mark = (ref: string | null, what: 'POSED' | 'ANSWERED') => {
    if (!ref) return;
    const r = parseRef(ref);
    const s = r && sections.find((x) => x.sequence === r.sequence);
    const b = s && s.blocks[r.index];
    if (!b) {
      notes.push(`The central question is ${what.toLowerCase()} in ${ref}, which is not a block of the script; ignored`);
      return;
    }
    for (const x of sections) for (const y of x.blocks) if (y.centralQuestion === what) y.centralQuestion = null;
    b.centralQuestion = what;
  };
  mark(refs.posedIn, 'POSED');
  mark(refs.answeredIn, 'ANSWERED');
  return sections;
}

/** Apply the performance pass: delivery for the listed blocks (others keep the default), and pronunciation notes. */
export function applyPerformance(draft: ScriptDraft, perf: PerformanceOutput, scope: ScriptScope, allowed: ReadonlySet<number>, notes: string[]): ScriptDraft {
  const sections = draft.sections.map((s) => ({ ...s, blocks: [...s.blocks] }));
  for (const p of perf.blocks) {
    const r = parseRef(p.ref);
    const s = r && sections.find((x) => x.sequence === r.sequence);
    // By key, not position: a section the editor reordered keeps its blocks' keys (a narration pass on its own copies them as they are).
    const i = s && r ? s.blocks.findIndex((x) => x.key === `${r.sequence}.${r.index + 1}`) : -1;
    const b = s && allowed.has(s.sequence) ? s.blocks[i] : undefined;
    if (!s || !b) {
      notes.push(`Performance: ${p.ref} is not a block it may change; skipped`);
      continue;
    }
    const missing = p.emphasis.filter((e) => !b.text.includes(e.text.trim()));
    if (missing.length) notes.push(`Performance: emphasis on ${missing.map((e) => `"${e.text}"`).join(', ')} in ${p.ref} is not in its text; dropped`);
    s.blocks[i] = derive({ ...b, delivery: { pace: p.pace, energy: p.energy, emotion: p.emotion, emphasis: p.emphasis, pauseBefore: p.pauseBefore, pauseAfter: p.pauseAfter } }, scope);
  }
  const pronunciations = mergePronunciations(
    draft.pronunciations,
    perf.pronunciations.map((x) => ({
      term: clean(x.term),
      respelling: clean(x.respelling),
      ipa: x.ipa ? clean(x.ipa) : null,
      language: x.language ? clean(x.language) : null,
      confidence: x.confidence,
      note: clean(x.note),
      needsReview: x.confidence !== 'HIGH',
      source: 'MODEL' as const,
    })),
  );
  return { sections, pronunciations };
}

/** Pronunciations by term: an editor's note is never replaced by a model's. */
export function mergePronunciations(base: readonly Pronunciation[], extra: readonly Pronunciation[]): Pronunciation[] {
  const byTerm = new Map(base.map((p) => [p.term.toLowerCase(), p]));
  for (const p of extra) {
    if (!p.term) continue;
    const old = byTerm.get(p.term.toLowerCase());
    if (old?.source === 'EDITOR') continue;
    byTerm.set(p.term.toLowerCase(), p);
  }
  return [...byTerm.values()].sort((a, b) => a.term.localeCompare(b.term));
}

export const allBlocks = (draft: ScriptDraft) => draft.sections.flatMap((s) => s.blocks);
export const sectionDurationSec = (s: DraftSection) => Math.round(s.blocks.reduce((n, b) => n + b.estimatedDurationSec, 0) * 10) / 10;
export const sectionWords = (s: DraftSection) => s.blocks.reduce((n, b) => n + b.wordCount, 0);
