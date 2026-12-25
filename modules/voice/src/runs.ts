import { createHash } from 'node:crypto';
import { AssemblyEntry, ChunkPauses, ChunkSpan, NarrationAlignment, PRONUNCIATION_METHOD_LABELS, PreparedNarration, PronunciationConfig, VoiceQaFinding, type ChunkBoundary, type ChunkPerformance, type NarrationKeptBy, type Pronunciation, type PronunciationMethod, type PronunciationStatus, type PronunciationTermKind, type TakesToHear, type VoiceGenerationStatus } from '@docengine/core';
import type { Database, Prisma, Tx, VoiceChunk, VoiceGeneration } from '@docengine/database';
import { ELEVENLABS_MODELS } from '@docengine/providers';
import { z } from 'zod';
import { assemble, type AssemblyBlock, type AssemblyChunk } from './assembly.ts';
import { proposeEntries, rulesFor, unresolvedIn, type LexiconEntry } from './pronunciation.ts';
import { toSpoken } from './spoken.ts';
import { sentenceSpans, sha256 } from './text.ts';
import type { VoiceScript } from './script.ts';

/**
 * Shared by the voice stage and the voice service: the pronunciation list,
 * neighbouring context, seeds, live QA of a run and its assembly versions.
 */

type Db = Database | Tx;

// ── Stored JSON, read defensively ────────────────────────────────────────────

export const readSpans = (v: unknown): ChunkSpan[] => z.array(ChunkSpan).catch([]).parse(v);
export const readAlignment = (v: unknown): NarrationAlignment | null => NarrationAlignment.nullable().catch(null).parse(v ?? null);
export const readQa = (v: unknown): VoiceQaFinding[] => z.array(VoiceQaFinding).catch([]).parse(v ?? []);
export const readEntries = (v: unknown): AssemblyEntry[] => z.array(AssemblyEntry).catch([]).parse(v ?? []);
export function readPerformance(v: unknown): ChunkPerformance {
  const o = (v ?? {}) as Partial<ChunkPerformance>;
  return {
    pace: o.pace ?? 'NORMAL',
    energy: o.energy ?? 'MEDIUM',
    emotion: o.emotion ?? 'NEUTRAL',
    pauses: ChunkPauses.catch({ before: 'NONE', after: 'NONE', inside: [] }).parse(o.pauses),
  };
}

// ── Pronunciation list ───────────────────────────────────────────────────────

export async function lexicon(db: Db, projectId: string, language: string): Promise<(LexiconEntry & { id: string })[]> {
  const rows = await db.voicePronunciation.findMany({ where: { projectId, language }, orderBy: { term: 'asc' } });
  return rows.map((r) => ({
    id: r.id,
    term: r.term,
    kind: r.kind as PronunciationTermKind,
    method: r.method as PronunciationMethod,
    pronunciation: r.pronunciation,
    status: r.status as PronunciationStatus,
    source: r.source as LexiconEntry['source'],
    hint: r.hint,
    edited: r.updatedBy !== null,
  }));
}

/** Adds what the narration contains and the list does not (pending), from the script's notes and detection; decisions already made are kept. */
export async function syncLexicon(db: Db, projectId: string, language: string, text: string, notes: readonly Pronunciation[]): Promise<void> {
  const existing = new Set((await db.voicePronunciation.findMany({ where: { projectId, language }, select: { term: true } })).map((r) => r.term));
  const fresh = proposeEntries(text, notes, existing);
  if (!fresh.length) return;
  await db.voicePronunciation.createMany({
    data: fresh.map((e) => ({ projectId, language, term: e.term, kind: e.kind, method: e.method, pronunciation: e.pronunciation, status: e.status, source: e.source, hint: e.hint })),
    skipDuplicates: true,
  });
}

export { unresolvedIn };

// ── Context and seeds ────────────────────────────────────────────────────────

/** The last sentences of a text, within `chars` (whole sentences only; empty when none fits). */
export function tailSentences(text: string, chars: number): string | null {
  if (chars <= 0) return null;
  const spans = sentenceSpans(text);
  let out = '';
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = text.slice(spans[i]!.start, spans[i]!.end);
    const next = out ? `${s} ${out}` : s;
    if (next.length > chars) break;
    out = next;
  }
  return out || null;
}

/** The first sentences of a text, within `chars`. */
export function headSentences(text: string, chars: number): string | null {
  if (chars <= 0) return null;
  let out = '';
  for (const span of sentenceSpans(text)) {
    const s = text.slice(span.start, span.end);
    const next = out ? `${out} ${s}` : s;
    if (next.length > chars) break;
    out = next;
  }
  return out || null;
}

/** A seed per chunk text and take number: the same take is reproducible, each regeneration differs. */
export function seedFor(textHash: string, generation: number): number {
  return Number.parseInt(createHash('sha256').update(`${textHash}:${generation}`).digest('hex').slice(0, 8), 16);
}

// ── Takes ────────────────────────────────────────────────────────────────────

/** A take's status as the editor reads it: a current take made before IN_REVIEW existed (GENERATED) is to review. */
export const takeStatus = (g: Pick<VoiceGeneration, 'id' | 'status'>, currentId: string | null): VoiceGenerationStatus => (g.status === 'GENERATED' && g.id === currentId ? 'IN_REVIEW' : g.status);

/** Decided or awaiting a decision: a take with audio a chunk can be heard with. */
const HEARD = new Set<VoiceGenerationStatus>(['IN_REVIEW', 'GENERATED', 'APPROVED', 'REJECTED']);

/** A current take the assembly places: stored audio of a measured length. */
export const usableTake = (g: VoiceGeneration | null): g is VoiceGeneration => !!g && !!g.audioAssetId && !!g.durationMs && HEARD.has(g.status);

// ── Live QA of a run ─────────────────────────────────────────────────────────

export type RunChunk = VoiceChunk & { current: VoiceGeneration | null };

export interface RunQaInput {
  kind: string;
  scriptVersion: number;
  approved: { id: string; version: number } | null;
  scriptId: string;
  chunks: readonly RunChunk[];
  /** Every block key of the run's script version (for completeness). */
  allBlockKeys: readonly string[];
  /** The current text of each block, for stale detection against the approved script (null when the run is of it). */
  approvedBlockText: ReadonlyMap<string, string> | null;
  unresolved: readonly string[];
  /** How the names are to be said now, for takes made before one was corrected (absent: not looked at). */
  names?: RunNames;
}

/**
 * A take read at another pace than the rest of its run (KI-915): only ever a warning, for an ear to judge. `differsBy`:
 * how far from the run's median, as a share of it; a run of fewer takes has no pace to compare with, and a take
 * of less speech is too short to measure.
 */
export const PACE_LIMITS = { differsBy: 0.35, minTakes: 4, minSpeechMs: 2000 } as const;

/**
 * A take's speaking rate, from what it already stores: the characters it says a second of timed speech, the time its
 * words themselves take (a pause between two words is not speech, so a deliberate pause does not slow it). Each
 * stretch of speech is counted once (KI-914): the words of one spoken form share its time ("1637", said as two
 * words, is two words over the same stretch), and counted per word a take with many dates read as slow. Null when it
 * cannot be measured: no provider timestamps, a word without one, or too little speech.
 */
export function speakingRate(take: Pick<VoiceGeneration, 'alignment' | 'spokenText' | 'canonicalText'>): number | null {
  const alignment = readAlignment(take.alignment);
  if (!alignment || alignment.source !== 'PROVIDER' || alignment.unmatchedWords > 0) return null;
  let speechMs = 0;
  let until = Number.NEGATIVE_INFINITY;
  for (const w of [...alignment.words].sort((a, b) => a.startMs - b.startMs)) {
    const from = Math.max(w.startMs, until);
    if (w.endMs > from) speechMs += w.endMs - from;
    until = Math.max(until, w.endMs);
  }
  const characters = (take.spokenText ?? take.canonicalText).replace(/\s+/g, '').length;
  return speechMs >= PACE_LIMITS.minSpeechMs && characters ? characters / (speechMs / 1000) : null;
}

/** The current takes of a run whose speaking rate differs from the run's median by more than PACE_LIMITS.differsBy. */
export function paceFindings(chunks: readonly RunChunk[]): VoiceQaFinding[] {
  const rates = chunks.flatMap((c) => {
    const rate = usableTake(c.current) ? speakingRate(c.current) : null;
    return rate === null ? [] : [{ ref: `#${c.chunkIndex + 1}`, rate }];
  });
  if (rates.length < PACE_LIMITS.minTakes) return [];
  const sorted = rates.map((r) => r.rate).sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return rates.flatMap(({ ref, rate }) => {
    const differs = (rate - median) / median;
    if (Math.abs(differs) <= PACE_LIMITS.differsBy) return [];
    const detail = `Read ${Math.round(Math.abs(differs) * 100)}% ${differs > 0 ? 'faster' : 'slower'} than the rest of this narration (${rate.toFixed(1)} characters a second against ${median.toFixed(1)}): listen to it`;
    return [{ kind: 'DURATION_ANOMALY' as const, severity: 'WARNING' as const, ref, detail }];
  });
}

// ── Names corrected after a take was made (KI-973) ───────────────────────────

/** The pronunciation rules of a run's or a take's own configuration (null: from before saved profiles, it has none). */
export function profileRulesOf(config: unknown): PronunciationConfig['rules'] | null {
  const stored = config as { effective?: { pronunciation?: { rules?: unknown } } } | null;
  const rules = stored?.effective?.pronunciation?.rules;
  return rules === undefined ? null : PronunciationConfig.shape.rules.catch([]).parse(rules);
}

/** A run's names: the project's list as it is now, and the run's own rules. */
export interface RunNames {
  entries: readonly LexiconEntry[];
  profileRules: PronunciationConfig['rules'];
  /** Whether a take that says one the old way stops approval: only the whole narration, while it is under review. */
  stopsApproval: boolean;
  /**
   * What is already made with this narration, past its review (null: nothing). A new take would then undo finished work
   * (a story's storyboard timed again and its video made again; an episode's presenter parts rendered again), so nobody
   * is asked for one: it is only told. A story can be finished and still stand at VOICE_COMPLETE (its pictures and its
   * render are side jobs), and an episode's frame never leaves it, so the status says nothing.
   */
  kept: NarrationKeptBy | null;
}

/** A name a take says another way than it is to be said now; null: the voice's own reading. */
export interface ChangedReading {
  term: string;
  was: string | null;
  now: string | null;
}

const MadeWith = PreparedNarration.pick({ spokenForms: true, dictionary: true });

/**
 * Whether the model that made a take can be sent phonemes. Read from the providers' own table, as the VOICE gate has no
 * provider to ask; a model the table does not know is sent none. The MOCK voice takes them.
 */
const takesPhonemes = (take: Pick<VoiceGeneration, 'provider' | 'model'>): boolean =>
  take.provider !== 'elevenlabs' || (ELEVENLABS_MODELS[take.model]?.phonemes ?? false);

/** Readings by the name they are of: an alias as it is said, sounds between slashes. */
const saidAs = (forms: readonly { kind: string; display: string; spoken: string }[]) =>
  forms.filter((f) => f.kind === 'ALIAS').map((f) => [f.display, f.spoken] as const);
const soundedAs = (rules: readonly { term: string; pronunciation: string }[]) =>
  rules.map((p) => [p.term, `/${p.pronunciation.replace(/^\/|\/$/g, '')}/`] as const);

/**
 * The names a take says another way than the list does now. Read from what the take was made with (its aliases as
 * spoken and the phonemes sent), against the rules a new take of the same words would get: the list, then the take's
 * own profile's rules. Only names: how a number is read is no difference here, whatever has changed in that since. A
 * name still to decide is left out (PRONUNCIATION_UNRESOLVED says so), and so are a take whose making cannot be read
 * and a name given as phonemes to a model that takes none (namesWithoutPhonemes: a new take would say it no better).
 */
export function changedReadings(
  take: Pick<VoiceGeneration, 'canonicalText' | 'prepared' | 'config' | 'provider' | 'model'>,
  names: Pick<RunNames, 'entries' | 'profileRules'>,
): ChangedReading[] {
  const made = MadeWith.safeParse(take.prepared);
  if (!made.success) return [];
  const { spokenForms, dictionary } = made.data;
  const text = take.canonicalText;
  const rules = profileRulesOf(take.config) ?? names.profileRules;
  const wanted = rulesFor(text, names.entries, rules);
  const sounds = takesPhonemes(take);
  const phonemes = sounds ? wanted.phonemes : [];
  const was = new Map([...soundedAs(dictionary), ...saidAs(spokenForms)]);
  // What a new take would say, and what the list says of a name a longer one hides ("Haarlem" in "Pieter van Haarlem").
  const now = new Map([...soundedAs(phonemes), ...saidAs(toSpoken(text, { aliases: wanted.aliases }).forms)]);
  const listed = new Map([...soundedAs(phonemes), ...wanted.aliases.map((a) => [a.term, a.alias] as const)]);
  const left = new Set([
    ...unresolvedIn(text, names.entries, rules),
    ...(sounds ? [] : wanted.phonemes.map((p) => p.term)),
  ]);
  // Said as it is written is the voice's own reading.
  const other = (term: string, reading: string | undefined) => (!reading || reading === term ? null : reading);
  return [...new Set([...was.keys(), ...now.keys()])]
    .filter((term) => !left.has(term))
    .map((term) => ({ term, was: other(term, was.get(term)), now: other(term, now.get(term) ?? listed.get(term)) }))
    .filter((c) => c.was !== c.now);
}

/**
 * The names of a run given as phonemes where the voice that made a take of them takes none: a new take would say them
 * no better, however often it is bought. An alias would.
 */
export function namesWithoutPhonemes(chunks: readonly RunChunk[], names: RunNames): string[] {
  const terms = chunks.flatMap(({ current: take }) => {
    if (!usableTake(take) || takesPhonemes(take)) return [];
    const rules = profileRulesOf(take.config) ?? names.profileRules;
    return rulesFor(take.canonicalText, names.entries, rules).phonemes.map((p) => p.term);
  });
  return [...new Set(terms)];
}

/** Why no part of a narration is recorded again (`kept`), at the end of the finding. */
const KEEPS: Record<NarrationKeptBy, string> = {
  STORYBOARD: 'The storyboard is timed on this recording, so the story keeps it',
  PRESENTER_PARTS: "The presenter's parts are already made, so the episode keeps the recording they were made with",
};

/** "Thijs" is said as "Tice" in take 1 and is now to be said as "Tays": record this part again (`kept`: it is not). */
export function changedReadingText(
  changed: readonly ChangedReading[],
  generation: number,
  kept: NarrationKeptBy | null = null,
): string {
  const as = (reading: string | null) => {
    if (reading === null) return "the voice's own way";
    return reading.startsWith('/') ? `as ${reading}` : `as "${reading}"`;
  };
  const each = changed.map(
    (c) => `"${c.term}" is said ${as(c.was)} in take ${generation} and is now to be said ${as(c.now)}`,
  );
  return `${each.join('; ')}${kept ? `. ${KEEPS[kept]}` : ': record this part again'}`;
}

/** The current takes of a run that say a name the old way. */
export function takesWithOldReadings<C extends RunChunk>(
  chunks: readonly C[],
  names: RunNames,
): { chunk: C; take: VoiceGeneration; changed: ChangedReading[] }[] {
  return chunks.flatMap((chunk) => {
    const take = chunk.current;
    const changed = usableTake(take) ? changedReadings(take, names) : [];
    return take && changed.length ? [{ chunk, take, changed }] : [];
  });
}

// ── Worth a listen ───────────────────────────────────────────────────────────

/** At most this many takes are named after "Approve all": a list nobody hears through is no help. */
export const LISTEN_TAKES = 5;

/** What a take's QA says of figures and signs that were sent as they are written (takeQa: "…: 320, &"). */
const LEFT_AS_WRITTEN = /^left as written \(no spoken form\): /;

/**
 * Of these takes ("#3"), the ones worth hearing (KI-973), grouped by what to listen for: first a reading that was a
 * guess, each phrase with every take that says it, then an unusual pace, then what was sent as it is written (known,
 * and no guess, so it never takes a guess's place). Every other warning is left out: nothing a listener could decide
 * on (MOCK audio, a word without a timestamp, a pause a little long).
 */
export function worthAListen(
  findings: readonly VoiceQaFinding[],
  refs: ReadonlySet<string>,
): { listen: TakesToHear[]; listenMore: number } {
  const groups = new Map<string, Set<string>>();
  const of = (kind: VoiceQaFinding['kind'], why: (detail: string) => readonly string[]) => {
    for (const f of findings) {
      if (f.kind !== kind || f.severity !== 'WARNING' || !f.ref || !refs.has(f.ref)) continue;
      for (const w of why(f.detail)) groups.set(w, (groups.get(w) ?? new Set()).add(f.ref));
    }
  };
  of('SPOKEN_FORM_CHECK', (d) => (LEFT_AS_WRITTEN.test(d) ? [] : [d.replace(/ — check it$/, '')]));
  // Beside the other takes, or beside narration in general: a finding of this kind may be either.
  of('DURATION_ANOMALY', () => ['read unusually fast or slow']);
  of('SPOKEN_FORM_CHECK', (d) => {
    const left = LEFT_AS_WRITTEN.test(d) ? d.replace(LEFT_AS_WRITTEN, '').split(', ') : [];
    return left.map((what) => `"${what}" may not be read well`);
  });
  const named = new Set<string>();
  const listen = [...groups].flatMap(([why, takes]) => {
    const shown = [...takes].filter((ref) => named.has(ref) || (named.size < LISTEN_TAKES && !!named.add(ref)));
    return shown.length ? [{ why, refs: shown }] : [];
  });
  const all = new Set([...groups.values()].flatMap((takes) => [...takes]));
  return { listen, listenMore: all.size - named.size };
}

/** QA of a run as it stands: per-take findings of its current takes, and the run-level checks. */
export function runQa(input: RunQaInput): VoiceQaFinding[] {
  const out: VoiceQaFinding[] = [];
  const add = (f: VoiceQaFinding) => out.push(f);
  if (input.approved && input.approved.id !== input.scriptId) {
    add({ kind: 'STALE_SCRIPT', severity: 'BLOCKING', ref: null, detail: `Audio generated from Script v${input.scriptVersion} — current script is v${input.approved.version}` });
  }
  for (const c of input.chunks) {
    const ref = `#${c.chunkIndex + 1}`;
    const take = c.current;
    if (!take) {
      add({ kind: 'GENERATION_FAILED', severity: 'BLOCKING', ref, detail: `Chunk ${c.chunkIndex + 1} has no usable take yet` });
      continue;
    }
    if (take.textHash !== c.textHash) add({ kind: 'STALE_TEXT', severity: 'BLOCKING', ref, detail: `Take ${take.generation} was made from other text than the chunk's (hash mismatch): it is never reused` });
    if (take.status === 'REJECTED') add({ kind: 'TAKE_REJECTED', severity: 'BLOCKING', ref, detail: `The current take (${take.generation}) was rejected: regenerate it or restore an earlier take` });
    else if (take.status === 'IN_REVIEW' || take.status === 'GENERATED') add({ kind: 'TAKE_UNREVIEWED', severity: 'BLOCKING', ref, detail: `Take ${take.generation} is not approved yet` });
    else if (take.status === 'FAILED' || take.status === 'PENDING' || take.status === 'GENERATING') add({ kind: 'GENERATION_FAILED', severity: 'BLOCKING', ref, detail: `Take ${take.generation} is ${take.status.toLowerCase()}` });
    const recorded = readQa(take.qa);
    if (HEARD.has(take.status) && (!take.audioAssetId || !take.durationMs) && !recorded.some((f) => f.kind === 'MISSING_AUDIO')) {
      add({ kind: 'MISSING_AUDIO', severity: 'BLOCKING', ref, detail: `Take ${take.generation} has no stored audio${take.audioAssetId ? ' of a measured length' : ''}: regenerate it` });
    }
    for (const f of recorded) out.push(f);
    if (input.approvedBlockText && staleChunk(c, input.approvedBlockText)) {
      add({ kind: 'STALE_TEXT', severity: 'BLOCKING', ref, detail: `The script's text for chunk ${c.chunkIndex + 1} changed in v${input.approved?.version}` });
    }
  }
  for (const f of paceFindings(input.chunks)) add(f);
  for (const { chunk, take, changed } of input.names ? takesWithOldReadings(input.chunks, input.names) : []) {
    const severity = input.names?.stopsApproval ? 'BLOCKING' : 'WARNING';
    const detail = changedReadingText(changed, take.generation, input.names?.kept);
    add({ kind: 'PRONUNCIATION_CHANGED', severity, ref: `#${chunk.chunkIndex + 1}`, detail });
  }
  const noPhonemes = input.names ? namesWithoutPhonemes(input.chunks, input.names) : [];
  if (noPhonemes.length) {
    const terms = noPhonemes.map((t) => `"${t}"`).join(', ');
    const instead = `choose "${PRONUNCIATION_METHOD_LABELS.ALIAS}" and write how it sounds`;
    const detail = `This voice cannot use the phonemes given for ${terms}: ${instead}`;
    add({ kind: 'PRONUNCIATION_CHANGED', severity: 'WARNING', ref: null, detail });
  }
  const covered = new Set(input.chunks.flatMap((c) => c.blockKeys));
  const missing = input.allBlockKeys.filter((k) => !covered.has(k));
  if (missing.length) add({ kind: 'INCOMPLETE_NARRATION', severity: 'BLOCKING', ref: null, detail: input.kind === 'FULL' ? `Blocks without narration: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? '…' : ''}` : `${input.kind === 'AUDITION' ? 'An audition' : `A ${input.kind.toLowerCase()}`} run narrates ${covered.size} of ${input.allBlockKeys.length} blocks: only a full run can be approved as the narration` });
  if (input.unresolved.length) add({ kind: 'PRONUNCIATION_UNRESOLVED', severity: 'BLOCKING', ref: null, detail: `Pronunciations to decide: ${input.unresolved.join(', ')}` });
  return out;
}

/**
 * Stale: a source block of the chunk reads differently in another script
 * version (or is gone) — compared by the hash of each block's whole text, so
 * any change to a block, not only inside the chunk's own sentences, counts.
 */
export function staleChunk(c: Pick<VoiceChunk, 'blockHashes' | 'blockKeys'>, blockText: ReadonlyMap<string, string>): boolean {
  const hashes = (c.blockHashes ?? {}) as Record<string, string>;
  return c.blockKeys.some((k) => {
    const text = blockText.get(k);
    return text === undefined || !hashes[k] || sha256(text) !== hashes[k];
  });
}

/**
 * The latest assembly against the chunks' current takes: a chunk heard with
 * another take than its current one, or a usable take left out (or no
 * assembly at all), means the assembled narration is not what was reviewed.
 */
export function assemblyMismatch(chunks: readonly RunChunk[], assembly: { version: number; entries: unknown } | null): VoiceQaFinding | null {
  const entries = new Map(readEntries(assembly?.entries).map((e) => [e.chunkId, e.generationId]));
  const off = chunks.filter((c) => (usableTake(c.current) ? c.current.id : undefined) !== entries.get(c.id));
  if (!off.length) return null;
  const refs = off.map((c) => `#${c.chunkIndex + 1}`);
  return {
    kind: 'ASSEMBLY_MISMATCH',
    severity: 'BLOCKING',
    ref: off.length === 1 ? refs[0]! : null,
    detail: assembly
      ? `Assembly v${assembly.version} does not hold the current take of chunk(s) ${refs.join(', ')}: it is rebuilt when a voice job finishes or a take is restored`
      : `Chunk(s) ${refs.join(', ')} have takes but the run has no assembly yet: it is built when a voice job finishes or a take is restored`,
  };
}

// ── Assembly versions ────────────────────────────────────────────────────────

export function assemblyInput(chunks: readonly RunChunk[], script: VoiceScript): { chunks: AssemblyChunk[]; blocks: Map<string, AssemblyBlock> } {
  return {
    chunks: chunks.map((c) => ({
      id: c.id,
      index: c.chunkIndex,
      sectionKey: c.sectionKey,
      blockKeys: c.blockKeys,
      spans: readSpans(c.spans),
      text: c.sourceText,
      boundary: c.boundary as ChunkBoundary,
      pauses: readPerformance(c.performance).pauses,
      take: usableTake(c.current) ? { id: c.current.id, generation: c.current.generation, durationMs: c.current.durationMs!, alignment: readAlignment(c.current.alignment), audioAssetId: c.current.audioAssetId! } : null,
    })),
    blocks: new Map([...script.blocks.values()].map((b) => [b.key, { id: b.id, key: b.key, delivery: b.delivery, visual: b.visual }])),
  };
}

/**
 * A new assembly version when the run's current takes changed (the latest
 * is returned either way). It is to review once every chunk of the run has a
 * take to hear (a draft until then); `complete` says whether it narrates the
 * whole script, which only the VOICE gate needs.
 */
export async function rebuildAssembly(db: Db, runId: string, script: VoiceScript, actor: string): Promise<{ id: string; version: number; changed: boolean } | null> {
  const run = await db.voiceRun.findUniqueOrThrow({ where: { id: runId }, include: { chunks: { orderBy: { chunkIndex: 'asc' }, include: { current: true } } } });
  const { chunks, blocks } = assemblyInput(run.chunks, script);
  if (!chunks.some((c) => c.take)) return null;
  const result = assemble(chunks, blocks);
  const latest = await db.voiceAssembly.findFirst({ where: { runId }, orderBy: { version: 'desc' } });
  if (latest && JSON.stringify(readEntries(latest.entries)) === JSON.stringify(readEntries(result.entries))) return { id: latest.id, version: latest.version, changed: false };
  const heard = chunks.every((c) => c.take);
  const covered = new Set(chunks.filter((c) => c.take).flatMap((c) => c.blockKeys));
  // A block split over chunks is narrated only when each of them is: every chunk needs its take.
  const complete = run.kind === 'FULL' && heard && [...script.blocks.keys()].every((k) => covered.has(k));
  if (latest) await db.voiceAssembly.updateMany({ where: { runId, status: { in: ['DRAFT', 'IN_REVIEW'] } }, data: { status: 'SUPERSEDED' } });
  const created = await db.voiceAssembly.create({
    data: {
      runId,
      projectId: run.projectId,
      scriptId: run.scriptId,
      profileId: run.profileId,
      version: (latest?.version ?? 0) + 1,
      status: heard ? 'IN_REVIEW' : 'DRAFT',
      entries: result.entries as unknown as Prisma.InputJsonValue,
      timeline: result.timeline as unknown as Prisma.InputJsonValue,
      totalDurationMs: result.totalDurationMs,
      complete,
      qa: result.findings as unknown as Prisma.InputJsonValue,
      createdBy: actor,
    },
  });
  return { id: created.id, version: created.version, changed: true };
}
