import { createHash } from 'node:crypto';
import { libraryCaller } from '@docengine/animation';
import type { Database, Prisma, Tx } from '@docengine/database';
import { NotFoundError, silentLogger, type Logger } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import type { VoiceService } from '@docengine/voice';
import { z } from 'zod';

/**
 * The pronunciation pass (docs/design/ANTHOLOGY_EPISODES.md §6.6). Every detected name blocks a whole-script
 * narration until someone decides how it is said, and an episode has several stories and a frame: without the pass
 * it would stop for its owner at almost every one. Before the Autopilot narrates a member project of an episode it
 * asks once, in one call for the batch, how each pending name is said (the voice's own reading, a spoken alias, or
 * IPA), with the sentences the name occurs in and the research claims that name it. Code decides: an answer at or
 * above PRONUNCIATION_CONFIDENCE is approved through the voice service's own updatePronunciation (as "judge", with
 * its VOICE_PRONUNCIATION_UPDATED event); anything else is left for the owner.
 *
 * What it records, durably:
 * - on the member project, one PRONUNCIATION_PASS event per batch asked (or per failed try): the names asked,
 *   approved and left. A name is asked about once: a name a pass left is never paid for again, whatever the script
 *   becomes;
 * - on the episode's frame project, one EPISODE_PRONUNCIATIONS_NEEDED event per episode and set of names left
 *   (its key is the set's hash): the owner card "N names need your pronunciation", listing every member project.
 *   The inbox reads the live list with pendingPronunciations(): a name the owner has decided leaves it.
 *
 * A single film never runs the pass: its narration plan escalates as it always did.
 */

/** The task name of the pass's call (the ledger's request.task). */
export const PRONUNCIATION_TASK = 'voice.pronounce';
export const PRONUNCIATION_PROMPT_VERSION = 'pronounce.1';
/** An answer at or above this confidence is approved; below it the name is the owner's. */
export const PRONUNCIATION_CONFIDENCE = 0.85;
/** What one batch's call is estimated to cost (USD), for the Autopilot's budget check. */
export const PRONUNCIATION_ESTIMATE_USD = 0.05;
/** The most names one call is asked about (the rest are asked on the next look, in a batch of their own). */
export const PRONUNCIATION_BATCH = 40;
/** At most this many failed tries for one batch, then its names are the owner's… */
export const PRONUNCIATION_TRIES = 2;
/** …and never two tries within this long. */
export const PRONUNCIATION_RETRY_MS = 600_000;
const MAX_TOKENS = 4000;

/** The ProjectEvent a pass writes on the member project (one per batch asked, or per failed try). */
export const PRONUNCIATION_PASS_EVENT = 'PRONUNCIATION_PASS';
/** The ProjectEvent on the episode's frame project the owner card is built from (one per episode and set of names). */
export const EPISODE_PRONUNCIATIONS_NEEDED = 'EPISODE_PRONUNCIATIONS_NEEDED';
/**
 * The ProjectEvent on the episode's frame project a failed try of the pass leaves (one per failed try: at most
 * PRONUNCIATION_TRIES per batch), so a member that waits for the pass's next try does not wait unseen.
 */
export const EPISODE_PRONUNCIATION_PASS_FAILED = 'EPISODE_PRONUNCIATION_PASS_FAILED';

const Text = (max: number) => z.string().trim().max(max);

/** The model's answer for one name. `method`: DEFAULT (the voice reads the written form right), ALIAS (a respelling spoken instead) or IPA. */
export const PronunciationAnswer = z.object({
  term: Text(200),
  method: z.enum(['DEFAULT', 'ALIAS', 'IPA']),
  pronunciation: Text(200).nullable().optional(),
  confidence: z.number().min(0).max(1),
  note: Text(600),
});
export type PronunciationAnswer = z.infer<typeof PronunciationAnswer>;

export const PronunciationOutput = z.object({ terms: z.array(PronunciationAnswer).max(200) });
export type PronunciationOutput = z.infer<typeof PronunciationOutput>;

/** A name the pass asks about. */
export interface PronunciationTerm {
  /** The voice_pronunciations row. */
  id: string;
  term: string;
  kind: string;
  /** The script's respelling hint, when it has one. */
  hint: string | null;
  sentences: string[];
  claims: string[];
}

/** What the pass thought of a name it did not approve (null: it was never asked, or did not answer). */
export const PronunciationSuggestion = z.object({ method: z.enum(['DEFAULT', 'ALIAS', 'IPA']), pronunciation: z.string().nullable(), confidence: z.number(), note: z.string() });
export type PronunciationSuggestion = z.infer<typeof PronunciationSuggestion>;

const PassApproved = z.object({ term: z.string(), method: z.string(), pronunciation: z.string().nullable(), confidence: z.number() });
const PassLeft = z.object({ term: z.string(), reason: z.string(), suggestion: PronunciationSuggestion.nullable() });
/** A name said as another member project of the episode already says it (never asked about). */
const PassCopied = z.object({ term: z.string(), method: z.string(), pronunciation: z.string().nullable(), fromProjectId: z.string(), decidedBy: z.string().nullable() });

/** A PRONUNCIATION_PASS event's data. */
export const PronunciationPassData = z.looseObject({
  /** The hash of the batch asked (its language and names). */
  key: z.string(),
  language: z.string(),
  /** ASKED: the call answered; FAILED: it did not (tried again later, at most PRONUNCIATION_TRIES times); LEFT: no call, names recorded as the owner's or copied from the episode. */
  outcome: z.enum(['ASKED', 'FAILED', 'LEFT']),
  asked: z.array(z.string()),
  approved: z.array(PassApproved),
  left: z.array(PassLeft),
  /** Names approved as another member project of the episode says them (absent on records written before it existed). */
  copied: z.array(PassCopied).optional(),
});
export type PronunciationPassData = z.infer<typeof PronunciationPassData>;

/** One name on the owner card. */
export const PendingPronunciation = z.object({
  projectId: z.string(),
  projectTitle: z.string(),
  /** The member project it is narrated in: a story, or the episode's frame. */
  role: z.enum(['STORY', 'FRAME']),
  language: z.string(),
  /** The voice_pronunciations row the owner decides (the existing pronunciation route). */
  pronunciationId: z.string(),
  term: z.string(),
  kind: z.string(),
  hint: z.string().nullable(),
  status: z.string(),
  /** Why the pass left it (below the confidence bar, flagged by a person, not answered, the call failed). */
  reason: z.string(),
  suggestion: PronunciationSuggestion.nullable(),
});
export type PendingPronunciation = z.infer<typeof PendingPronunciation>;

/** An EPISODE_PRONUNCIATIONS_NEEDED event's data: the owner card as it was when the set of names changed. */
export const EpisodePronunciationsNeededData = z.looseObject({
  /** The hash of the set of names (member project, language, name): one event per episode and set. */
  key: z.string(),
  episodeId: z.string(),
  count: z.number().int().min(1),
  names: z.array(PendingPronunciation),
});
export type EpisodePronunciationsNeededData = z.infer<typeof EpisodePronunciationsNeededData>;

/** An EPISODE_PRONUNCIATION_PASS_FAILED event's data: which member's pass failed, on which try, and when it may be tried again (null: never on its own). */
export const EpisodePronunciationPassFailedData = z.looseObject({
  episodeId: z.string(),
  projectId: z.string(),
  /** The batch's key (PRONUNCIATION_PASS events of the member carry it too). */
  key: z.string(),
  names: z.number().int().min(1),
  attempt: z.number().int().min(1),
  tries: z.number().int().min(1),
  retryAt: z.string().nullable(),
  error: z.string(),
});
export type EpisodePronunciationPassFailedData = z.infer<typeof EpisodePronunciationPassFailedData>;

export interface PronunciationPassResult {
  /** Names this pass approved (now APPROVED rows): on the model's answer, or as the episode already says them. */
  approved: string[];
  /** Of those, the names approved as another member project of the episode says them (not asked about). */
  copied: string[];
  /** The try of the model call that failed in this pass, if one did (`retryAt` null: not tried again on its own). */
  failed: { attempt: number; retryAt: Date | null } | null;
  /** Names of this project left for the owner: below the bar, flagged, not answered, or the call failed for good. */
  left: string[];
  /** Whether the model was called (never more than once per pass). */
  called: boolean;
  /** The episode's owner card, when names wait for the owner (`written`: this pass wrote its event; else the set's event existed). */
  card: { key: string; names: number; written: boolean } | null;
}

export interface PronunciationPassOptions {
  /** The narration's language (default: every language the project has pending names in is one batch each… the first found). */
  language?: string;
  /** The names that block the narration now (the plan's unresolved list). Default: every name of the project not approved. */
  terms?: readonly string[];
  /** Called before the model is (the Autopilot's budget check): a throw stops the pass before anything is paid. */
  beforeCall?: () => void | Promise<void>;
}

export interface PronunciationDeps {
  db: Database;
  providers: Pick<ProviderSet, 'ai'>;
  voice: Pick<VoiceService, 'updatePronunciation'>;
  /** The model the pass's call uses (unset: the provider's default). */
  model?: string;
  logger?: Logger;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The key of a batch: its language and names, whatever their order. */
export function pronunciationBatchKey(language: string, terms: readonly string[]): string {
  return sha(`${language}\n${[...new Set(terms)].sort().join('\n')}`);
}

/** The key of an episode's owner card: the set of names left (member project, language, name), whatever their order. */
export function pronunciationCardKey(names: readonly Pick<PendingPronunciation, 'projectId' | 'language' | 'term'>[]): string {
  return sha([...new Set(names.map((n) => `${n.projectId}|${n.language}|${n.term}`))].sort().join('\n'));
}

/** The sentences of `text` that say `term` (whole words, any case), at most `max`, each at most 240 characters. */
export function sentencesWith(text: string, term: string, max = 2): string[] {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, 'iu');
  const out: string[] = [];
  for (const sentence of text.split(/(?<=[.!?…])\s+|\n+/)) {
    const s = sentence.trim();
    if (!s || !re.test(s) || out.includes(s)) continue;
    out.push(clip(s, 240));
    if (out.length >= max) break;
  }
  return out;
}

export function pronunciationSystemPrompt(): string {
  return [
    'You decide how names in a narration script are said aloud by a text-to-speech voice, in the language of the narration.',
    'For each name you are given its kind, the sentences it occurs in and research claims that name it. Answer every name once, by its exact written form.',
    'method:',
    '- DEFAULT: a careful reader of the language says the written form correctly as it stands. Use it for ordinary names of the language.',
    '- ALIAS: the written form would be misread; give a respelling in plain letters that the voice reads right (no slashes, no brackets, no phonetic symbols).',
    '- IPA: only when no respelling can carry the sound; give the IPA transcription without slashes.',
    'confidence (0 to 1) is how sure you are that the voice will then say the name as a well-informed speaker would: 0.95 for a name whose standard pronunciation you know, at most 0.6 when you are inferring it from spelling alone, lower when the name is ambiguous or you do not recognise it. Never raise it to get a name approved: a name you are unsure of is decided by a person.',
    'note: one sentence on why (the origin of the name, the usual pronunciation, what you are unsure of).',
  ].join('\n');
}

export function pronunciationPrompt(o: { title: string; language: string; terms: readonly PronunciationTerm[] }): string {
  const lines = o.terms.map((t, i) =>
    [
      `${i + 1}. "${t.term}" (${t.kind.toLowerCase()}${t.hint ? `; the script's hint: ${clip(t.hint, 120)}` : ''})`,
      ...t.sentences.map((s) => `   said in: ${s}`),
      ...t.claims.map((c) => `   research: ${c}`),
    ].join('\n'),
  );
  return [`NARRATION: "${clip(o.title, 200)}" (language: ${o.language})`, '', `NAMES (${o.terms.length}):`, ...lines, '', 'Answer every name above, each once, with its exact written form as `term`.'].join('\n');
}

export interface PronunciationDecision {
  approve: { id: string; term: string; method: 'DEFAULT' | 'ALIAS' | 'IPA'; pronunciation: string | null; confidence: number; note: string }[];
  left: { id: string; term: string; reason: string; suggestion: PronunciationSuggestion | null }[];
}

/**
 * Code's decision on the model's answers: a name is approved when it was asked, answered exactly once, its answer is
 * usable (an alias or IPA has its spoken form) and its confidence is at or above the bar; every other name asked is
 * left for the owner, with the answer as a suggestion. Answers for names that were not asked are ignored.
 */
export function decidePronunciations(asked: readonly Pick<PronunciationTerm, 'id' | 'term'>[], out: PronunciationOutput, bar = PRONUNCIATION_CONFIDENCE): PronunciationDecision {
  const decision: PronunciationDecision = { approve: [], left: [] };
  for (const t of asked) {
    const answers = out.terms.filter((a) => a.term === t.term);
    const a = answers[0];
    if (!a) {
      decision.left.push({ id: t.id, term: t.term, reason: 'the pass did not answer it', suggestion: null });
      continue;
    }
    const pronunciation = a.method === 'DEFAULT' ? null : (a.pronunciation ?? '').trim() || null;
    const suggestion: PronunciationSuggestion = { method: a.method, pronunciation, confidence: a.confidence, note: a.note };
    if (answers.length > 1) decision.left.push({ id: t.id, term: t.term, reason: 'the pass answered it more than once', suggestion });
    else if (a.method !== 'DEFAULT' && pronunciation === null) decision.left.push({ id: t.id, term: t.term, reason: `the pass gave no spoken form for its ${a.method === 'IPA' ? 'IPA' : 'alias'}`, suggestion });
    else if (!(a.confidence >= bar)) decision.left.push({ id: t.id, term: t.term, reason: `the pass is ${Math.round(a.confidence * 100)}% sure, under the ${Math.round(bar * 100)}% it needs`, suggestion });
    else decision.approve.push({ id: t.id, term: t.term, method: a.method, pronunciation, confidence: a.confidence, note: a.note });
  }
  return decision;
}

type Db = Database | Tx;

/** The names every pass of a project has left, newest record per (language, name). */
async function leftBy(db: Db, projectId: string): Promise<Map<string, { reason: string; suggestion: PronunciationSuggestion | null }>> {
  const events = await db.projectEvent.findMany({ where: { projectId, type: PRONUNCIATION_PASS_EVENT }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { data: true } });
  const left = new Map<string, { reason: string; suggestion: PronunciationSuggestion | null }>();
  for (const e of events) {
    const data = PronunciationPassData.safeParse(e.data);
    if (!data.success || data.data.outcome === 'FAILED') continue;
    for (const l of data.data.left) left.set(`${data.data.language}|${l.term}`, { reason: l.reason, suggestion: l.suggestion });
  }
  return left;
}

/**
 * What the pass proposed for each name of a project it left for the owner, in one language: its answer, by name (a
 * name it did not answer, or left without asking, has none). The voice page shows it beside the name (KI-370).
 */
export async function pronunciationProposals(db: Db, projectId: string, language: string): Promise<Map<string, PronunciationSuggestion>> {
  const out = new Map<string, PronunciationSuggestion>();
  for (const [key, l] of await leftBy(db, projectId)) {
    const [lang, ...term] = key.split('|');
    if (lang === language && l.suggestion) out.set(term.join('|'), l.suggestion);
  }
  return out;
}

/**
 * The names of an episode that wait for its owner, live: every name a pass left on a member project that is not
 * archived (the frame, the stories) and that is still not approved. The owner card lists these; a name the owner
 * decides (the voice's pronunciation route) leaves the list, and the next look narrates.
 */
export async function pendingPronunciations(db: Db, episodeId: string): Promise<PendingPronunciation[]> {
  const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
  if (!episode) throw new NotFoundError('Episode', episodeId);
  const members = await db.project.findMany({
    where: { archivedAt: null, OR: [{ id: episode.frameProjectId }, { episodeId, kind: 'EPISODE_STORY' }] },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, title: true, kind: true },
  });
  const out: PendingPronunciation[] = [];
  for (const p of members) {
    const left = await leftBy(db, p.id);
    if (!left.size) continue;
    const rows = await db.voicePronunciation.findMany({ where: { projectId: p.id, status: { not: 'APPROVED' } }, orderBy: [{ language: 'asc' }, { term: 'asc' }] });
    for (const r of rows) {
      const l = left.get(`${r.language}|${r.term}`);
      if (!l) continue;
      out.push({ projectId: p.id, projectTitle: p.title, role: p.kind === 'EPISODE_FRAME' ? 'FRAME' : 'STORY', language: r.language, pronunciationId: r.id, term: r.term, kind: r.kind, hint: r.hint, status: r.status, reason: l.reason, suggestion: l.suggestion });
    }
  }
  return out;
}

/** "3 names need your pronunciation: "The Dancing Plague": Frau Troffea, Strasbourg; the episode's frame: Paracelsus". */
export function pronunciationCardMessage(names: readonly PendingPronunciation[]): string {
  const by = new Map<string, { label: string; terms: string[] }>();
  for (const n of names) {
    const entry = by.get(n.projectId) ?? { label: n.role === 'FRAME' ? "the episode's frame" : `"${clip(n.projectTitle, 80)}"`, terms: [] };
    entry.terms.push(n.term);
    by.set(n.projectId, entry);
  }
  const list = [...by.values()].map((e) => `${e.label}: ${e.terms.join(', ')}`).join('; ');
  return `${names.length} name${names.length === 1 ? '' : 's'} need${names.length === 1 ? 's' : ''} your pronunciation: ${list}`;
}

/**
 * The episode's owner card, written once per set of names: under the episode's lock (two member projects' passes
 * never write the same set twice), the live list is read and, when no EPISODE_PRONUNCIATIONS_NEEDED event on the frame
 * project has its key, one is written. Null: no name waits.
 */
export async function recordPronunciationCard(db: Database, episodeId: string): Promise<PronunciationPassResult['card']> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`episode-pronunciations:${episodeId}`}, 0))`;
    const episode = await tx.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
    if (!episode) return null;
    const names = await pendingPronunciations(tx, episodeId);
    if (!names.length) return null;
    const key = pronunciationCardKey(names);
    const seen = await tx.projectEvent.findFirst({ where: { projectId: episode.frameProjectId, type: EPISODE_PRONUNCIATIONS_NEEDED, data: { path: ['key'], equals: key } }, select: { id: true } });
    if (seen) return { key, names: names.length, written: false };
    const data: EpisodePronunciationsNeededData = { key, episodeId, count: names.length, names };
    await tx.projectEvent.create({ data: { projectId: episode.frameProjectId, type: EPISODE_PRONUNCIATIONS_NEEDED, message: pronunciationCardMessage(names).slice(0, 2000), data: json(data) } });
    return { key, names: names.length, written: true };
  });
}

/**
 * Runs the pass on one project (§6.6): at most one model call. Names already approved, and names an earlier pass
 * left, are never asked about again. Returns what it approved and what is left; the episode's owner card is brought
 * up to date when names are left.
 */
export async function resolvePronunciations(deps: PronunciationDeps, projectId: string, opts: PronunciationPassOptions = {}): Promise<PronunciationPassResult> {
  const { db } = deps;
  const logger = (deps.logger ?? silentLogger).child({ component: 'pronunciation' });
  const project = await db.project.findUnique({ where: { id: projectId }, select: { id: true, title: true, episodeId: true } });
  if (!project) throw new NotFoundError('Project', projectId);
  const rows = await db.voicePronunciation.findMany({
    where: { projectId, status: { not: 'APPROVED' }, ...(opts.language ? { language: opts.language } : {}), ...(opts.terms ? { term: { in: [...opts.terms] } } : {}) },
    orderBy: [{ language: 'asc' }, { term: 'asc' }],
  });
  const result: PronunciationPassResult = { approved: [], copied: [], left: [], called: false, card: null, failed: null };
  if (!rows.length) return result;
  // One language per pass (a project narrates in its master language; another language's names are another pass).
  const language = opts.language ?? rows[0]!.language;
  const mine = rows.filter((r) => r.language === language);
  const known = await leftBy(db, projectId);
  const isLeft = (term: string) => known.has(`${language}|${term}`);

  // A name the episode already says one way is said that way here: copied from the member project that decided it
  // (a person's decision before the pass's own, the newest first), never asked about again. Written only while the
  // entry is undecided.
  const undecided = (r: (typeof mine)[number]) => r.status === 'PENDING' && r.updatedBy === null;
  const copied: z.infer<typeof PassCopied>[] = [];
  if (project.episodeId && mine.some(undecided)) {
    const episode = await db.episode.findUnique({ where: { id: project.episodeId }, select: { frameProjectId: true } });
    const members = await db.project.findMany({ where: { id: { not: projectId }, OR: [{ episodeId: project.episodeId, kind: 'EPISODE_STORY' }, ...(episode ? [{ id: episode.frameProjectId }] : [])] }, select: { id: true } });
    const decided = members.length
      ? await db.voicePronunciation.findMany({ where: { projectId: { in: members.map((m) => m.id) }, language, status: 'APPROVED', term: { in: mine.filter(undecided).map((r) => r.term) } }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] })
      : [];
    for (const r of mine.filter(undecided)) {
      const same = decided.filter((d) => d.term === r.term);
      const from = same.find((d) => d.updatedBy !== null && d.updatedBy !== 'judge') ?? same[0];
      if (!from || (from.method !== 'DEFAULT' && !from.pronunciation)) continue;
      const pronunciation = from.method === 'DEFAULT' ? null : from.pronunciation;
      const written = await deps.voice.updatePronunciation(r.id, { method: from.method, pronunciation, status: 'APPROVED', notes: clip(`As the episode already says it (decided by ${from.updatedBy ?? 'the script'} in another of its projects).`, 1000) }, 'judge', { onlyIfUndecided: true });
      if (written) copied.push({ term: r.term, method: from.method, pronunciation, fromProjectId: from.projectId, decidedBy: from.updatedBy });
    }
  }
  const settled = new Set(copied.map((c) => c.term));
  // A name a person flagged, or is deciding (saved, still pending), is theirs: never asked about, recorded as left once.
  const theirs = mine.filter((r) => !undecided(r) && !isLeft(r.term));
  const fresh = mine.filter((r) => undecided(r) && !settled.has(r.term) && !isLeft(r.term)).slice(0, PRONUNCIATION_BATCH);
  const newlyLeft: z.infer<typeof PassLeft>[] = theirs.map((r) => ({ term: r.term, reason: r.status !== 'PENDING' ? 'a person flagged it' : 'a person is deciding it', suggestion: null }));
  const approved: z.infer<typeof PassApproved>[] = [];
  let outcome: PronunciationPassData['outcome'] = 'LEFT';
  let callId: string | null = null;

  if (fresh.length) {
    const key = pronunciationBatchKey(language, fresh.map((r) => r.term));
    const failures = await db.projectEvent.findMany({
      where: { projectId, type: PRONUNCIATION_PASS_EVENT, AND: [{ data: { path: ['key'], equals: key } }, { data: { path: ['outcome'], equals: 'FAILED' } }] },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (failures.length >= PRONUNCIATION_TRIES) {
      // The call failed for good: the batch's names are the owner's.
      newlyLeft.push(...fresh.map((r) => ({ term: r.term, reason: 'the pass could not be asked', suggestion: null })));
    } else if (!failures[0] || Date.now() - failures[0].createdAt.getTime() >= PRONUNCIATION_RETRY_MS) {
      await opts.beforeCall?.();
      const terms = await termsWithContext(db, projectId, fresh);
      result.called = true;
      let answer: { object: PronunciationOutput; meta: { model?: string } } | null = null;
      try {
        answer = await libraryCaller(db, deps.providers as ProviderSet, { projectId })(
          'ai',
          'generateObject',
          () =>
            deps.providers.ai.generateObject({
              task: PRONUNCIATION_TASK,
              system: pronunciationSystemPrompt(),
              messages: [{ role: 'user', content: pronunciationPrompt({ title: project.title, language, terms }) }],
              schema: PronunciationOutput,
              schemaName: 'PronunciationOutput',
              maxTokens: MAX_TOKENS,
              effort: 'low',
              ...(deps.model ? { model: deps.model } : {}),
            }),
          { request: { task: PRONUNCIATION_TASK, promptVersion: PRONUNCIATION_PROMPT_VERSION, names: terms.length }, summarize: (r) => ({ answered: r.object.terms.length }), onRecorded: (id) => (callId = id) },
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn({ projectId, names: fresh.length, err: message }, 'the pronunciation pass could not be asked');
        const tries = failures.length + 1;
        const data: PronunciationPassData = { key, language, outcome: 'FAILED', asked: fresh.map((r) => r.term), approved: [], left: [] };
        await db.projectEvent.create({
          data: { projectId, type: PRONUNCIATION_PASS_EVENT, message: `The pronunciation pass could not be asked about ${fresh.length} name(s) (try ${tries} of ${PRONUNCIATION_TRIES}): ${clip(message, 300)}`.slice(0, 2000), data: json({ ...data, attempt: tries }) },
        });
        if (tries >= PRONUNCIATION_TRIES) newlyLeft.push(...fresh.map((r) => ({ term: r.term, reason: 'the pass could not be asked', suggestion: null })));
        const retryAt = tries >= PRONUNCIATION_TRIES ? null : new Date(Date.now() + PRONUNCIATION_RETRY_MS);
        result.failed = { attempt: tries, retryAt };
        // Not silent: the episode's frame carries a note of the failed try (the member waits for the next, or for the owner).
        const episode = project.episodeId ? await db.episode.findUnique({ where: { id: project.episodeId }, select: { frameProjectId: true } }) : null;
        if (episode) {
          const note: EpisodePronunciationPassFailedData = { episodeId: project.episodeId!, projectId, key, names: fresh.length, attempt: tries, tries: PRONUNCIATION_TRIES, retryAt: retryAt?.toISOString() ?? null, error: clip(message, 300) };
          await db.projectEvent.create({
            data: {
              projectId: episode.frameProjectId,
              type: EPISODE_PRONUNCIATION_PASS_FAILED,
              message: `The pronunciation pass could not be asked about ${fresh.length} name(s) of "${clip(project.title, 80)}" (try ${tries} of ${PRONUNCIATION_TRIES}): ${clip(message, 300)}; ${retryAt ? 'its narration waits for the next try, ten minutes on at the earliest' : 'its names are now the owner\'s to decide'}`.slice(0, 2000),
              data: json(note),
            },
          });
        }
      }
      if (answer) {
        outcome = 'ASKED';
        const decision = decidePronunciations(terms, answer.object);
        for (const a of decision.approve) {
          try {
            // Only while nobody has decided it: a decision made while the pass was asking stands.
            const written = await deps.voice.updatePronunciation(a.id, { method: a.method, pronunciation: a.pronunciation, status: 'APPROVED', notes: clip(`Judge (${Math.round(a.confidence * 100)}% sure): ${a.note}`, 1000) }, 'judge', { onlyIfUndecided: true });
            if (written) approved.push({ term: a.term, method: a.method, pronunciation: a.pronunciation, confidence: a.confidence });
            else {
              const now = await db.voicePronunciation.findUnique({ where: { id: a.id }, select: { status: true } });
              // Approved by a person meanwhile: nothing more to do. Anything else they did with it leaves it theirs.
              if (now && now.status !== 'APPROVED') decision.left.push({ id: a.id, term: a.term, reason: 'a person changed it while the pass was asking', suggestion: { method: a.method, pronunciation: a.pronunciation, confidence: a.confidence, note: a.note } });
            }
          } catch (err) {
            decision.left.push({ id: a.id, term: a.term, reason: `its answer could not be saved (${clip(err instanceof Error ? err.message : String(err), 120)})`, suggestion: { method: a.method, pronunciation: a.pronunciation, confidence: a.confidence, note: a.note } });
          }
        }
        newlyLeft.push(...decision.left.map((l) => ({ term: l.term, reason: l.reason, suggestion: l.suggestion })));
      }
    }
  }

  if (outcome === 'ASKED' || newlyLeft.length || copied.length) {
    const asked = outcome === 'ASKED' ? fresh.map((r) => r.term) : [];
    const data: PronunciationPassData = { key: pronunciationBatchKey(language, [...asked, ...newlyLeft.map((l) => l.term), ...copied.map((c) => c.term)]), language, outcome, asked, approved, left: newlyLeft, ...(copied.length ? { copied } : {}) };
    const leftPart = newlyLeft.length ? `${newlyLeft.length} name(s) left for the owner (${clip(newlyLeft.map((l) => l.term).join(', '), 600)})` : '';
    const saidPart = copied.length ? `${copied.length} name(s) said as the episode already says them (${clip(copied.map((c) => c.term).join(', '), 300)})` : '';
    const message =
      outcome === 'ASKED'
        ? `Pronunciation pass: ${[`${approved.length} of ${asked.length} name(s) approved${approved.length ? ` (${clip(approved.map((a) => a.term).join(', '), 600)})` : ''}`, leftPart, saidPart].filter(Boolean).join('; ')}`
        : `Pronunciation pass: ${[leftPart, saidPart].filter(Boolean).join('; ')}`;
    await db.projectEvent.create({ data: { projectId, type: PRONUNCIATION_PASS_EVENT, message: message.slice(0, 2000), data: json({ ...data, providerCallId: callId }) } });
    logger.info({ projectId, asked: asked.length, approved: approved.length, left: newlyLeft.length, copied: copied.length }, message);
  }

  result.copied = copied.map((c) => c.term);
  result.approved = [...approved.map((a) => a.term), ...result.copied];
  const leftNow = await leftBy(db, projectId);
  result.left = mine.filter((r) => leftNow.has(`${language}|${r.term}`) && !result.approved.includes(r.term)).map((r) => r.term);
  if (project.episodeId && result.left.length) result.card = await recordPronunciationCard(db, project.episodeId);
  return result;
}

/** Each name with the sentences of the approved script it occurs in and the research claims that name it. */
async function termsWithContext(db: Database, projectId: string, rows: readonly { id: string; term: string; kind: string; hint: string | null }[]): Promise<PronunciationTerm[]> {
  const script = await db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
  const blocks = script ? await db.scriptBlock.findMany({ where: { scriptId: script.id }, orderBy: [{ sortOrder: 'asc' }, { blockKey: 'asc' }], select: { text: true } }) : [];
  const text = blocks.map((b) => b.text).join('\n');
  const dossier = await db.researchDossier.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
  const claims = dossier ? await db.researchClaim.findMany({ where: { dossierId: dossier.id }, orderBy: [{ sortOrder: 'asc' }, { claimKey: 'asc' }], select: { statement: true } }) : [];
  return rows.map((r) => ({
    id: r.id,
    term: r.term,
    kind: r.kind,
    hint: r.hint,
    sentences: sentencesWith(text, r.term),
    claims: claims.flatMap((c) => sentencesWith(c.statement, r.term, 1)).slice(0, 2),
  }));
}

/** The pass as the Autopilot takes it (AutopilotDeps.pronunciations). */
export class PronunciationPass {
  constructor(private readonly deps: PronunciationDeps) {}

  resolve(projectId: string, opts: PronunciationPassOptions = {}): Promise<PronunciationPassResult> {
    return resolvePronunciations(this.deps, projectId, opts);
  }
}
