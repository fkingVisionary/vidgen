import { createHash } from 'node:crypto';
import { libraryCaller } from '@docengine/animation';
import type { PronunciationProposal } from '@docengine/core';
import type { Database, Prisma, Tx } from '@docengine/database';
import { ConflictError, NotFoundError, assertProjectOpen, silentLogger, type Logger } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import type { VoiceService } from '@docengine/voice';
import { z } from 'zod';
import { projectCaps, spentUsd } from './budget.ts';
import { EpisodeBudgetUnreadableError, episodeBudget } from './episodes/budget.ts';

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
 *   approved and left. The Autopilot asks about a name once: a name a pass left it never pays for again, whatever the
 *   script becomes (only the owner's own tap may, below);
 * - on the episode's frame project, one EPISODE_PRONUNCIATIONS_NEEDED event per episode and set of names left
 *   (its key is the set's hash): the owner card "N names need your pronunciation", listing every member project.
 *   The inbox reads the live list with pendingPronunciations(): a name the owner has decided leaves it.
 *
 * The Autopilot never runs the pass on a single film: its narration plan escalates as it always did.
 *
 * KI-993: the owner can ask for it with a tap on the voice page (PronunciationPass.suggest), for any project. Where the
 * owner decides everything (level L0) nothing had ever run the pass, so no name had a suggestion. There a tap only
 * suggests: every answer is written beside its name, as a name the pass left always was, and none is approved, however
 * sure it is. From L1 up a tap decides by the same rules as the Autopilot does. A tap may ask, and pay, again about a
 * name that got no usable suggestion: PRONUNCIATION_RETRY_MS after a call that answered, at once after one that failed.
 * And a name that another member of the episode says already has that as its suggestion before any tap
 * (pronunciationSuggestions).
 */

/** The task name of the pass's call (the ledger's request.task). */
export const PRONUNCIATION_TASK = 'voice.pronounce';
export const PRONUNCIATION_PROMPT_VERSION = 'pronounce.1';
/** An answer at or above this confidence is approved; below it the name is the owner's. */
export const PRONUNCIATION_CONFIDENCE = 0.85;
/**
 * What one batch's call is estimated to cost (USD): for the budget checks, and the price on the voice page's button
 * (KI-993), which reads it from here.
 */
export const PRONUNCIATION_ESTIMATE_USD = 0.05;
/** The most names one call is asked about (the rest are asked on the next look, in a batch of their own). */
export const PRONUNCIATION_BATCH = 40;
/** At most this many failed tries for one batch, then its names are the owner's… */
export const PRONUNCIATION_TRIES = 2;
/** …and never two tries within this long. */
export const PRONUNCIATION_RETRY_MS = 600_000;
const MAX_TOKENS = 4000;
/** A call still out after this long is ended, and counts as failed: an answer this short takes seconds. */
export const PRONUNCIATION_CALL_MS = 300_000;
/**
 * How long PRONUNCIATION_ASKED_EVENT holds its project without an answer: longer than any call lasts, so no second call
 * is made while one is out. Only a server that stopped in the middle of a call leaves one that runs out: its answer is
 * lost, and the names may then be asked about, and paid for, again.
 */
export const PRONUNCIATION_CLAIM_MS = PRONUNCIATION_CALL_MS + 60_000;

/** The ProjectEvent a pass writes on the member project (one per batch asked, or per failed try). */
export const PRONUNCIATION_PASS_EVENT = 'PRONUNCIATION_PASS';
/** The ProjectEvent written on the member project right before its call is made (KI-993): one call at a time. */
export const PRONUNCIATION_ASKED_EVENT = 'PRONUNCIATION_PASS_ASKED';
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
export const PronunciationSuggestion = z.object({
  method: z.enum(['DEFAULT', 'ALIAS', 'IPA']),
  pronunciation: z.string().nullable(),
  confidence: z.number(),
  note: z.string(),
});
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
  /** KI-993: the owner's own tap: a failed one never counts as one of the Autopilot's tries. */
  byHand: z.boolean().optional(),
  /** KI-993: the tap only suggested: what is `left` waits on the voice page, and on no card or hold of the episode. */
  suggestOnly: z.boolean().optional(),
  /** KI-993: the PRONUNCIATION_ASKED_EVENT this answers. */
  askId: z.string().nullable().optional(),
});
export type PronunciationPassData = z.infer<typeof PronunciationPassData>;

/** A PRONUNCIATION_ASKED_EVENT's data. */
const PronunciationAskedData = z.looseObject({ language: z.string(), asked: z.array(z.string()) });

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
  /** KI-993: another call for this project's names is out (asked by another tap or the Autopilot), so none was made. */
  onItsWay?: true;
}

export interface PronunciationPassOptions {
  /** The narration's language (default: every language the project has pending names in is one batch each… the first found). */
  language?: string;
  /** The names that block the narration now (the plan's unresolved list). Default: every name of the project not approved. */
  terms?: readonly string[];
  /** Called before the model is (the Autopilot's budget check): a throw stops the pass before anything is paid. */
  beforeCall?: () => void | Promise<void>;
  /**
   * KI-993: the owner's own tap. A name that has no suggestion is asked about, also after the Autopilot's tries failed;
   * a name that has one never is. Nobody waits for a next try, and a failure is said on the page, not on the episode.
   */
  byHand?: boolean;
  /** KI-993: every answer is a suggestion, however sure it is: nothing is approved. */
  suggestOnly?: boolean;
}

/** What the owner's tap asks with (PronunciationPass.suggest). */
export interface PronunciationSuggestOptions {
  language: string;
  /** The names shown as undecided: only these are asked about. */
  terms: readonly string[];
  /** The platform's cap per video (USD), as the Judge asked by hand is given it. */
  capUsd: number;
  /** Whether the Autopilot is on: with it off nothing is approved on its own at any level, so a tap only suggests. */
  autopilot: boolean;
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

/** A name a pass has left, or suggested. */
interface LeftName {
  reason: string;
  suggestion: PronunciationSuggestion | null;
  /** False: only ever suggested at the owner's own tap (`suggestOnly`): no card or hold of its episode asks for it. */
  onCard: boolean;
}

/** What a project's passes have recorded, each name by `language|name`. */
interface PassRecord {
  /** The names left or suggested, by their newest record. */
  left: Map<string, LeftName>;
  /** When each name was last part of a call that answered. */
  answered: Map<string, number>;
  /** The languages a call is out for now. */
  out: Set<string>;
  /** The languages in which a tap of the owner's failed a moment ago, and no call has answered since. */
  failed: Set<string>;
}

const nameKey = (language: string, term: string) => `${language}|${term}`;

/** Every pass of a project, oldest first, as one record. */
async function passRecord(db: Db, projectId: string, now = Date.now()): Promise<PassRecord> {
  const events = await db.projectEvent.findMany({
    where: { projectId, type: { in: [PRONUNCIATION_PASS_EVENT, PRONUNCIATION_ASKED_EVENT] } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, type: true, createdAt: true, data: true },
  });
  const record: PassRecord = { left: new Map(), answered: new Map(), out: new Set(), failed: new Set() };
  const asked = new Map<string, string>();
  const ended = new Set<string>();
  for (const e of events) {
    const at = e.createdAt.getTime();
    if (e.type === PRONUNCIATION_ASKED_EVENT) {
      const claim = PronunciationAskedData.safeParse(e.data);
      if (claim.success && now - at < PRONUNCIATION_CLAIM_MS) asked.set(e.id, claim.data.language);
      continue;
    }
    const pass = PronunciationPassData.safeParse(e.data);
    if (!pass.success) continue;
    const { data } = pass;
    if (data.askId) ended.add(data.askId);
    if (data.outcome === 'FAILED') {
      if (data.byHand && now - at < PRONUNCIATION_RETRY_MS) record.failed.add(data.language);
      continue;
    }
    if (data.outcome === 'ASKED') {
      record.failed.delete(data.language);
      for (const term of data.asked) record.answered.set(nameKey(data.language, term), at);
    }
    for (const l of data.left) {
      const key = nameKey(data.language, l.term);
      const onCard = !data.suggestOnly || (record.left.get(key)?.onCard ?? false);
      record.left.set(key, { reason: l.reason, suggestion: l.suggestion, onCard });
    }
  }
  for (const [askId, language] of asked) if (!ended.has(askId)) record.out.add(language);
  return record;
}

/** How another member project of an episode says a name. */
interface EpisodeSaying {
  method: PronunciationProposal['method'];
  pronunciation: string | null;
  fromProjectId: string;
  /** "“The Tulip Crash” says", or "the presenter’s lines say". */
  whose: string;
  decidedBy: string | null;
}

/**
 * How the other members of a project's episode (its frame, its stories) say these names, in one language: what a person
 * decided before the pass's own decision, the newest first. A film has none.
 */
async function episodeSays(
  db: Db,
  project: { id: string; episodeId: string | null },
  language: string,
  terms: readonly string[],
): Promise<Map<string, EpisodeSaying>> {
  const says = new Map<string, EpisodeSaying>();
  if (!project.episodeId || !terms.length) return says;
  const { episodeId } = project;
  const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
  const members = await db.project.findMany({
    where: {
      id: { not: project.id },
      OR: [{ episodeId, kind: 'EPISODE_STORY' }, ...(episode ? [{ id: episode.frameProjectId }] : [])],
    },
    select: { id: true, title: true, kind: true },
  });
  if (!members.length) return says;
  const decided = await db.voicePronunciation.findMany({
    where: { projectId: { in: members.map((m) => m.id) }, language, status: 'APPROVED', term: { in: [...terms] } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
  });
  for (const term of terms) {
    const same = decided.filter((d) => d.term === term);
    const from = same.find((d) => d.updatedBy !== null && d.updatedBy !== 'judge') ?? same[0];
    if (!from || (from.method !== 'DEFAULT' && !from.pronunciation)) continue;
    const member = members.find((m) => m.id === from.projectId)!;
    says.set(term, {
      method: from.method,
      pronunciation: from.method === 'DEFAULT' ? null : from.pronunciation,
      fromProjectId: from.projectId,
      whose: member.kind === 'EPISODE_FRAME' ? 'the presenter’s lines say' : `“${clip(member.title, 80)}” says`,
      decidedBy: from.updatedBy,
    });
  }
  return says;
}

/** A suggestion the owner can take as it is: an alias or sound letters need their spoken form. */
const usable = (s: Pick<PronunciationProposal, 'method' | 'pronunciation'> | null | undefined): boolean =>
  !!s && (s.method === 'DEFAULT' || !!s.pronunciation?.trim());

/**
 * Whether the owner's tap asks about an undecided name (KI-993): it has no suggestion yet, and it was not part of a
 * call that answered a moment ago (a tap sent again because its answer was lost must not buy the same call twice).
 */
const wantsSuggestion = (record: PassRecord, key: string, now: number) =>
  !usable(record.left.get(key)?.suggestion) && now - (record.answered.get(key) ?? 0) >= PRONUNCIATION_RETRY_MS;

/**
 * What the pass proposed for each name of a project it left for the owner, in one language: its answer, by name (a
 * name it did not answer, or left without asking, has none). The voice page shows it beside the name (KI-370).
 */
export async function pronunciationProposals(db: Db, projectId: string, language: string): Promise<Map<string, PronunciationSuggestion>> {
  return proposalsOf(await passRecord(db, projectId), language);
}

function proposalsOf(record: PassRecord, language: string): Map<string, PronunciationSuggestion> {
  const out = new Map<string, PronunciationSuggestion>();
  for (const [key, l] of record.left) {
    const [lang, ...term] = key.split('|');
    if (lang === language && l.suggestion) out.set(term.join('|'), l.suggestion);
  }
  return out;
}

/** The names the voice page shows as undecided, as a tap for suggestions finds them (KI-993). */
export interface PronunciationSuggestions {
  /** The suggestion of each name that has one, by name: the way the episode already says it, else the pass's answer. */
  proposals: Map<string, PronunciationProposal>;
  /** Of `open`: the names with no suggestion that a tap would ask about now. */
  wanted: string[];
  /** Of `open`: the names a call was asked about, and answered nothing the owner can use. */
  unanswered: string[];
  /** A call for them is out now. */
  onItsWay: boolean;
  /** The owner's tap failed a moment ago. */
  failed: boolean;
}

/**
 * The suggestions of a project's names. `open`: those nobody has decided. One that the episode already says one way,
 * in another story or in the presenter's lines, has that as its suggestion at once: a name decided once is not asked
 * about, or paid for, again in the same episode.
 */
export async function pronunciationSuggestions(
  db: Db,
  projectId: string,
  language: string,
  open: readonly string[],
): Promise<PronunciationSuggestions> {
  const now = Date.now();
  const project = await db.project.findUnique({ where: { id: projectId }, select: { id: true, episodeId: true } });
  if (!project) throw new NotFoundError('Project', projectId);
  const record = await passRecord(db, projectId, now);
  const says = await episodeSays(db, project, language, open);
  const proposals: PronunciationSuggestions['proposals'] = new Map(proposalsOf(record, language));
  for (const [term, { method, pronunciation, whose }] of says) {
    const note = `As ${whose} it.`;
    proposals.set(term, { method, pronunciation, confidence: 1, note });
  }
  const without = open.filter((term) => !usable(proposals.get(term)));
  return {
    proposals,
    wanted: without.filter((term) => wantsSuggestion(record, nameKey(language, term), now)),
    unanswered: without.filter((term) => record.answered.has(nameKey(language, term))),
    onItsWay: record.out.has(language),
    failed: record.failed.has(language),
  };
}

/**
 * Whether the owner's tap on this project only suggests (KI-993): where the owner decides everything. As the Autopilot
 * reads the level, a channel that is paused or archived, or none, is L0 whatever its row holds.
 */
export async function suggestsOnly(db: Db, projectId: string, autopilot: boolean): Promise<boolean> {
  if (!autopilot) return true;
  const select = { channel: { select: { status: true, autonomyLevel: true } } } as const;
  const channel = (await db.project.findUnique({ where: { id: projectId }, select }))?.channel;
  return !channel || channel.status !== 'ACTIVE' || channel.autonomyLevel === 'L0';
}

/**
 * The names of an episode that wait for its owner, live: every name a pass left on a member project that is not
 * archived (the frame, the stories) and that is still not approved. The owner card lists these; a name the owner
 * decides (the voice's pronunciation route) leaves the list, and the next look narrates. A name that was only suggested
 * at the owner's own tap is not on it (KI-993): the owner has it on the voice page, and an episode made by hand is not
 * held for it.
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
    const { left } = await passRecord(db, p.id);
    if (!left.size) continue;
    const rows = await db.voicePronunciation.findMany({ where: { projectId: p.id, status: { not: 'APPROVED' } }, orderBy: [{ language: 'asc' }, { term: 'asc' }] });
    for (const r of rows) {
      const l = left.get(nameKey(r.language, r.term));
      if (!l?.onCard) continue;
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
 * Runs the pass on one project (§6.6): at most one model call. Names already approved are never asked about again, nor,
 * by the Autopilot, names an earlier pass left. Returns what it approved and what is left; the episode's owner card is
 * brought up to date when names are left. With `byHand` and `suggestOnly` it is the owner's own tap (KI-993; the
 * options say how it differs).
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
  const record = await passRecord(db, projectId);
  const known = (term: string) => record.left.get(nameKey(language, term));
  const isLeft = (term: string) => known(term)?.onCard === true;
  // Whether a name may be part of this pass's call: for the Autopilot one no pass has left or suggested, for the
  // owner's tap one without a suggestion.
  const asksAbout = (r: PassRecord, term: string) => {
    const key = nameKey(language, term);
    return opts.byHand ? wantsSuggestion(r, key, Date.now()) : !r.left.has(key);
  };

  // A name the episode already says one way is said that way here: copied from the member project that decided it
  // (a person's decision before the pass's own, the newest first), never asked about again. Written only while the
  // entry is undecided.
  const undecided = (r: (typeof mine)[number]) => r.status === 'PENDING' && r.updatedBy === null;
  const copied: z.infer<typeof PassCopied>[] = [];
  const says = await episodeSays(db, project, language, mine.filter(undecided).map((r) => r.term));
  for (const r of mine.filter(undecided)) {
    const from = says.get(r.term);
    // KI-993: where the owner decides every name, the episode's own way is only suggested (pronunciationSuggestions).
    if (!from || opts.suggestOnly) continue;
    const { method, pronunciation, fromProjectId, decidedBy } = from;
    const notes = `As the episode already says it (decided by ${decidedBy ?? 'the script'} in another of its projects).`;
    const input = { method, pronunciation, status: 'APPROVED' as const, notes: clip(notes, 1000) };
    const written = await deps.voice.updatePronunciation(r.id, input, 'judge', { onlyIfUndecided: true });
    if (written) copied.push({ term: r.term, method, pronunciation, fromProjectId, decidedBy });
  }
  const settled = new Set(opts.suggestOnly ? says.keys() : copied.map((c) => c.term));
  // A name a person flagged, or is deciding (saved, still pending), is theirs: never asked about, recorded as left once.
  const theirs = opts.byHand ? [] : mine.filter((r) => !undecided(r) && !isLeft(r.term));
  const fresh = mine
    .filter((r) => undecided(r) && !settled.has(r.term) && asksAbout(record, r.term))
    .slice(0, PRONUNCIATION_BATCH);
  const newlyLeft: z.infer<typeof PassLeft>[] = theirs.map((r) => ({ term: r.term, reason: r.status !== 'PENDING' ? 'a person flagged it' : 'a person is deciding it', suggestion: known(r.term)?.suggestion ?? null }));
  // KI-993: suggested at a tap while the owner decided every name, and still open now that the Autopilot narrates: its
  // answer is paid for and the owner has not taken it, so it is left to them, on the episode's card like the others.
  if (!opts.byHand) {
    const suggested = mine.filter((r) => undecided(r) && !settled.has(r.term) && known(r.term)?.onCard === false);
    for (const r of suggested) {
      const { reason, suggestion } = known(r.term)!;
      const why = usable(suggestion) ? 'a suggestion for it waits for you' : reason;
      newlyLeft.push({ term: r.term, reason: why, suggestion });
    }
  }
  const approved: z.infer<typeof PassApproved>[] = [];
  let outcome: PronunciationPassData['outcome'] = 'LEFT';
  let callId: string | null = null;
  let askId: string | null = null;
  let asked: string[] = [];

  if (fresh.length) {
    const key = pronunciationBatchKey(language, fresh.map((r) => r.term));
    const failed = await db.projectEvent.findMany({
      where: { projectId, type: PRONUNCIATION_PASS_EVENT, AND: [{ data: { path: ['key'], equals: key } }, { data: { path: ['outcome'], equals: 'FAILED' } }] },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, data: true },
    });
    // The owner's taps are not the Autopilot's tries, and the owner may tap again at once.
    const failures = opts.byHand ? [] : failed.filter((f) => (f.data as { byHand?: boolean }).byHand !== true);
    if (record.out.has(language)) result.onItsWay = true;
    else if (failures.length >= PRONUNCIATION_TRIES) {
      // The call failed for good: the batch's names are the owner's.
      newlyLeft.push(...fresh.map((r) => ({ term: r.term, reason: 'the pass could not be asked', suggestion: null })));
    } else if (!failures[0] || Date.now() - failures[0].createdAt.getTime() >= PRONUNCIATION_RETRY_MS) {
      await opts.beforeCall?.();
      const terms = await termsWithContext(db, projectId, fresh);
      // Read again at the last moment, so nothing is asked that another tap or the Autopilot has just asked.
      const claim = await claimCall(db, projectId, language, terms, asksAbout);
      if (claim === 'OUT') result.onItsWay = true;
      const batch = claim === 'OUT' || claim === 'SETTLED' ? null : claim;
      result.called = batch !== null;
      asked = batch?.terms.map((t) => t.term) ?? [];
      askId = batch?.askId ?? null;
      let answer: { object: PronunciationOutput; meta: { model?: string } } | null = null;
      try {
        answer = batch && await libraryCaller(db, deps.providers as ProviderSet, { projectId })(
          'ai',
          'generateObject',
          () =>
            deps.providers.ai.generateObject({
              task: PRONUNCIATION_TASK,
              system: pronunciationSystemPrompt(),
              messages: [
                { role: 'user', content: pronunciationPrompt({ title: project.title, language, terms: batch.terms }) },
              ],
              schema: PronunciationOutput,
              schemaName: 'PronunciationOutput',
              maxTokens: MAX_TOKENS,
              effort: 'low',
              signal: AbortSignal.timeout(PRONUNCIATION_CALL_MS),
              ...(deps.model ? { model: deps.model } : {}),
            }),
          { request: { task: PRONUNCIATION_TASK, promptVersion: PRONUNCIATION_PROMPT_VERSION, names: batch.terms.length }, summarize: (r) => ({ answered: r.object.terms.length }), onRecorded: (id) => (callId = id) },
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn({ projectId, names: asked.length, err: message }, 'the pronunciation pass could not be asked');
        const tries = failures.length + 1;
        const which = opts.byHand ? "at the owner's tap" : `try ${tries} of ${PRONUNCIATION_TRIES}`;
        const mark = opts.byHand ? { byHand: true } : { attempt: tries };
        const data: PronunciationPassData = { key, language, outcome: 'FAILED', asked, approved: [], left: [], askId };
        await db.projectEvent.create({
          data: { projectId, type: PRONUNCIATION_PASS_EVENT, message: `The pronunciation pass could not be asked about ${asked.length} name(s) (${which}): ${clip(message, 300)}`.slice(0, 2000), data: json({ ...data, ...mark }) },
        });
        // The owner's tap is answered on the page and leaves the names as they were: no next try, no owner to call.
        const last = opts.byHand || tries >= PRONUNCIATION_TRIES;
        if (last && !opts.byHand) newlyLeft.push(...asked.map((term) => ({ term, reason: 'the pass could not be asked', suggestion: null })));
        const retryAt = last ? null : new Date(Date.now() + PRONUNCIATION_RETRY_MS);
        result.failed = { attempt: tries, retryAt };
        // Not silent: the episode's frame carries a note of the failed try (the member waits for the next, or for the owner).
        const episode = project.episodeId && !opts.byHand ? await db.episode.findUnique({ where: { id: project.episodeId }, select: { frameProjectId: true } }) : null;
        if (episode) {
          const note: EpisodePronunciationPassFailedData = { episodeId: project.episodeId!, projectId, key, names: asked.length, attempt: tries, tries: PRONUNCIATION_TRIES, retryAt: retryAt?.toISOString() ?? null, error: clip(message, 300) };
          await db.projectEvent.create({
            data: {
              projectId: episode.frameProjectId,
              type: EPISODE_PRONUNCIATION_PASS_FAILED,
              message: `The pronunciation pass could not be asked about ${asked.length} name(s) of "${clip(project.title, 80)}" (try ${tries} of ${PRONUNCIATION_TRIES}): ${clip(message, 300)}; ${retryAt ? 'its narration waits for the next try, ten minutes on at the earliest' : 'its names are now the owner\'s to decide'}`.slice(0, 2000),
              data: json(note),
            },
          });
        }
      }
      if (batch && answer) {
        outcome = 'ASKED';
        const decision = decidePronunciations(batch.terms, answer.object);
        if (opts.suggestOnly) {
          // KI-993: where the owner decides every name, even an answer the pass is sure of is only suggested.
          const reason = 'suggested: you decide it';
          for (const a of decision.approve.splice(0)) {
            decision.left.push({ id: a.id, term: a.term, reason, suggestion: suggestionOf(a) });
          }
        }
        for (const a of decision.approve) {
          try {
            // Only while nobody has decided it: a decision made while the pass was asking stands.
            const written = await deps.voice.updatePronunciation(a.id, { method: a.method, pronunciation: a.pronunciation, status: 'APPROVED', notes: clip(`Judge (${Math.round(a.confidence * 100)}% sure): ${a.note}`, 1000) }, 'judge', { onlyIfUndecided: true });
            if (written) approved.push({ term: a.term, method: a.method, pronunciation: a.pronunciation, confidence: a.confidence });
            else {
              const now = await db.voicePronunciation.findUnique({ where: { id: a.id }, select: { status: true } });
              // Approved by a person meanwhile: nothing more to do. Anything else they did with it leaves it theirs.
              if (now && now.status !== 'APPROVED') decision.left.push({ id: a.id, term: a.term, reason: 'a person changed it while the pass was asking', suggestion: suggestionOf(a) });
            }
          } catch (err) {
            decision.left.push({ id: a.id, term: a.term, reason: `its answer could not be saved (${clip(err instanceof Error ? err.message : String(err), 120)})`, suggestion: suggestionOf(a) });
          }
        }
        newlyLeft.push(...decision.left.map((l) => ({ term: l.term, reason: l.reason, suggestion: l.suggestion })));
      }
    }
  }

  if (outcome === 'ASKED' || newlyLeft.length || copied.length) {
    // A call that failed left its own record, and ended its claim with it.
    if (outcome !== 'ASKED') [asked, askId] = [[], null];
    const named = [...newlyLeft, ...copied].map((n) => n.term);
    const data: PronunciationPassData = {
      key: pronunciationBatchKey(language, [...asked, ...named]),
      language,
      outcome,
      asked,
      approved,
      left: newlyLeft,
      ...(copied.length ? { copied } : {}),
      ...(opts.byHand ? { byHand: true } : {}),
      ...(opts.suggestOnly ? { suggestOnly: true } : {}),
      ...(askId ? { askId } : {}),
    };
    const leftPart = newlyLeft.length ? `${newlyLeft.length} name(s) left for the owner (${clip(newlyLeft.map((l) => l.term).join(', '), 600)})` : '';
    const saidPart = copied.length ? `${copied.length} name(s) said as the episode already says them (${clip(copied.map((c) => c.term).join(', '), 300)})` : '';
    const withOne = newlyLeft.filter((l) => usable(l.suggestion));
    const suggested = clip(withOne.map((l) => l.term).join(', '), 600);
    const message = opts.suggestOnly
      ? `How to say the names, suggested at the owner's tap and not decided: ${suggested || 'no suggestion came back'}`
      : outcome === 'ASKED'
        ? `Pronunciation pass: ${[`${approved.length} of ${asked.length} name(s) approved${approved.length ? ` (${clip(approved.map((a) => a.term).join(', '), 600)})` : ''}`, leftPart, saidPart].filter(Boolean).join('; ')}`
        : `Pronunciation pass: ${[leftPart, saidPart].filter(Boolean).join('; ')}`;
    await db.projectEvent.create({ data: { projectId, type: PRONUNCIATION_PASS_EVENT, message: message.slice(0, 2000), data: json({ ...data, providerCallId: callId }) } });
    logger.info({ projectId, asked: asked.length, approved: approved.length, left: newlyLeft.length, copied: copied.length }, message);
  }

  result.copied = copied.map((c) => c.term);
  result.approved = [...approved.map((a) => a.term), ...result.copied];
  const leftNow = (await passRecord(db, projectId)).left;
  result.left = mine.filter((r) => leftNow.has(nameKey(language, r.term)) && !result.approved.includes(r.term)).map((r) => r.term);
  if (project.episodeId && result.left.length && !opts.suggestOnly) result.card = await recordPronunciationCard(db, project.episodeId);
  return result;
}

const suggestionOf = (a: PronunciationDecision['approve'][number]): PronunciationSuggestion => ({
  method: a.method,
  pronunciation: a.pronunciation,
  confidence: a.confidence,
  note: a.note,
});

/**
 * The right to make the project's next call (KI-993): one at a time, so that two taps, two open pages, and a tap while
 * the Autopilot asks make one call, not two. Under the project's own lock everything is read again: a call that
 * is out (OUT) is waited for, and names answered or decided since are not asked about (SETTLED: none is left). Then the
 * PRONUNCIATION_ASKED_EVENT is written, before anything is paid; the pass's record names it (`askId`) and so ends it.
 */
async function claimCall(
  db: Database,
  projectId: string,
  language: string,
  terms: readonly PronunciationTerm[],
  asksAbout: (record: PassRecord, term: string) => boolean,
): Promise<{ askId: string; terms: PronunciationTerm[] } | 'OUT' | 'SETTLED'> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pronunciation-pass:${projectId}`}, 0))`;
    const record = await passRecord(tx, projectId);
    if (record.out.has(language)) return 'OUT';
    const rows = await tx.voicePronunciation.findMany({
      where: { id: { in: terms.map((t) => t.id) }, status: 'PENDING', updatedBy: null },
      select: { id: true },
    });
    const open = new Set(rows.map((r) => r.id));
    const asking = terms.filter((t) => open.has(t.id) && asksAbout(record, t.term));
    if (!asking.length) return 'SETTLED';
    const names = asking.map((t) => t.term);
    const message = `Asking how to say ${names.length} name(s): ${clip(names.join(', '), 600)}`;
    const event = await tx.projectEvent.create({
      data: { projectId, type: PRONUNCIATION_ASKED_EVENT, message, data: json({ language, asked: names }) },
      select: { id: true },
    });
    return { askId: event.id, terms: asking };
  });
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

const BY_HAND = 'You can still decide each name yourself.';

/**
 * Why the owner's tap may not spend what a call costs (null: it may): the money limits every paid step of the project
 * keeps (KI-993). A film has its cap per video; a member of an episode has the episode's cap per story, or its reserve
 * for the frame, with what was granted to it, and a member that is finished spends what the episode has left.
 */
async function overBudget(db: Database, projectId: string, platformUsd: number): Promise<string | null> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { title: true, episodeId: true } });
  if (!project) throw new NotFoundError('Project', projectId);
  const cost = PRONUNCIATION_ESTIMATE_USD;
  let left: number;
  if (project.episodeId) {
    const budget = await episodeBudget(db, project.episodeId);
    const member = budget.members.find((m) => m.projectId === projectId);
    left = member ? member.capUsd - member.spentUsd : 0;
    if (member && !member.open) left = Math.min(left, budget.headroomUsd);
  } else {
    const caps = await projectCaps(db, projectId, { videoUsd: platformUsd, animationUsd: Number.POSITIVE_INFINITY });
    left = caps.videoUsd - (await spentUsd(db, projectId));
  }
  // To the micro-dollar, so that the last cents of a budget can be spent.
  if (Math.round((left - cost) * 1e6) >= 0) return null;
  const has = `“${clip(project.title, 80)}” has $${Math.max(0, left).toFixed(2)} left of its budget`;
  return `${has}, and suggestions cost about $${cost.toFixed(2)}: none was asked for. ${BY_HAND}`;
}

/** A budget never guesses: where a grant of the episode cannot be read, nothing paid starts. */
function unreadable(err: unknown): string {
  if (!(err instanceof EpisodeBudgetUnreadableError)) throw err;
  return `The episode's budget cannot be read (${err.message}), so no suggestions were asked for. ${BY_HAND}`;
}

/** The pass as the Autopilot takes it (AutopilotDeps.pronunciations), and as the owner asks for it with a tap. */
export class PronunciationPass {
  constructor(private readonly deps: PronunciationDeps) {}

  resolve(projectId: string, opts: PronunciationPassOptions = {}): Promise<PronunciationPassResult> {
    return resolvePronunciations(this.deps, projectId, opts);
  }

  /**
   * The owner's own tap for suggestions (KI-993). Refused (ConflictError) for an archived film, a film of a channel
   * that is paused or archived, and where the project's budget has no room for the call: read right before it is paid.
   */
  async suggest(projectId: string, o: PronunciationSuggestOptions): Promise<PronunciationPassResult> {
    const { db, providers } = this.deps;
    await assertProjectOpen(db, projectId, 'STAGE_WORK');
    return this.resolve(projectId, {
      language: o.language,
      terms: o.terms,
      byHand: true,
      suggestOnly: await suggestsOnly(db, projectId, o.autopilot),
      beforeCall: async () => {
        const refusal = providers.ai.info.mock ? null : await overBudget(db, projectId, o.capUsd).catch(unreadable);
        if (refusal) throw new ConflictError(refusal);
      },
    });
  }
}
