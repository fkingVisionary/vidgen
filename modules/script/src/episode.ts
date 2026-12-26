import {
  AI_PATTERN_LABELS,
  DEFAULT_DELIVERY,
  EpisodeScriptMeta,
  EpisodeSettings,
  PlannedSec,
  ScriptContent,
  ScriptDelivery,
  ScriptJobInput,
  ScriptPresenter,
  StoryDesign,
  TRANSITION_MS,
  blockDurationSec,
  fmtClock,
  spokenWordCount,
  openingStyleOf,
  subscribeAskOf,
  type SubscribeAsk,
  withScriptStyle,
  type ClaimVerdict,
  type EpisodeFrameRef,
  type EpisodeScriptJobInput,
  type FictionDevicePolicy,
  type HonestyLabels,
  honestyLabelsOf,
  type OpeningStyle,
  type QualityCheck,
  type QualityReport,
  type ScriptIssue,
  type ScriptReviewChange,
  type ScriptStyleProfile,
  type ScriptVisual,
  type SectionReviewStatus,
} from '@docengine/core';
import { resolveChannelConfig } from '@docengine/channel';
import type { Database, Prisma, Tx } from '@docengine/database';
import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { ProviderError, isOutputCutOff, outOfCredit, type ReasoningEffort } from '@docengine/providers';
import { CostCeiling, EvidenceBase, INTERACTION_VERBS, MENTAL_VERBS, StepCheckpoint, configScriptStyle, figureEvidence, figureSupport, quoteFoundIn, quotedPassages, sentences, statedFigures, unknownProperNouns, wordTokens } from '@docengine/story/shared';
import { actionable, aiSignals, maskQuotes, summarise, type NarrationBlock } from '@docengine/writing';
import { z } from 'zod';
import { carryFactIssues, factIssuesOf, openCritical } from './carry.ts';
import { DEFAULT_SCRIPT_CONFIG, type ScriptConfig } from './config.ts';
import { allBlocks, parseRef, type DraftBlock, type DraftSection, type ScriptDraft } from './draft.ts';
import { BANNED_BRIDGES, EPISODE_PROMPT_VERSION, episodeFactCheckSystemPrompt, episodeRepairSystemPrompt, episodeWriterSystemPrompt, frameStyleOverride } from './episode-prompts.ts';
import { doubtTold } from './evidence.ts';
import { withFictionPolicy, withHonestyLabels } from './prompts.ts';
import { issueResolution, proposals, reviewSummary, type ProposedChange, type ReviewOutcome } from './review.ts';
import { DOUBT_ELSEWHERE, WORDING, inventedInteriorities } from './rules.ts';
import { EpisodeFactCheckOutput } from './schemas.ts';
import { loadById, saveVersion, toDraft } from './store.ts';

/**
 * The episode script writer (docs/design/ANTHOLOGY_EPISODES.md §7.1–§7.4): an anthology episode's connective script —
 * the cold open, the introduction, the transitions and the conclusion the channel's presenter speaks around the
 * approved stories — written on the episode's frame project (kind EPISODE_FRAME).
 *
 *   context (code) → writer → checks → at most one repair (kept part by part) → fact checker (+ patch) → checks → script vN
 *
 * Every fact is a claim one of the stories' approved scripts cites, cited across projects with the story key as a
 * prefix ("S2:C014"), so the frame's blocks link to the stories' research claims. Each part is one section, numbered
 * in playback order (COLD_OPEN 1, INTRO 2, T1 3, …, CONCLUSION last), so a revision rewrites parts by number and
 * copies the others unchanged. The checks never stop a version reaching review: what they find stops approval.
 */

// ── The writer's output ──────────────────────────────────────────────────────

/** A frame block's classes: the presenter's own lines, documented facts, and uncertain ones. */
export const FRAME_BLOCK_CLASSES = ['FRAMING', 'DOCUMENTED', 'UNCERTAIN'] as const;
export type FrameBlockClass = (typeof FRAME_BLOCK_CLASSES)[number];

/** How the presenter looks while a block is spoken (the presenter template's expressions and poses): a block visual's `presenter`. */
export const FramePresenter = ScriptPresenter;
export type FramePresenter = ScriptPresenter;

export const EpisodeScriptBlock = z.object({
  text: z.string(),
  infoClass: z.enum(FRAME_BLOCK_CLASSES),
  /** Story claims, prefixed with the story key: "S2:C014". */
  claimKeys: z.array(z.string()),
  delivery: ScriptDelivery,
  presenter: FramePresenter,
  /** What the viewer sees besides the presenter. No longer asked for (KI-999: nothing drew it); kept where given. */
  visualIntent: z.string().optional(),
});
export type EpisodeScriptBlock = z.infer<typeof EpisodeScriptBlock>;

/** The writer's (and the repair's) output: the parts it was asked to write, each once, keyed COLD_OPEN, INTRO, T1…, CONCLUSION. */
export const EpisodeScriptOutput = z.object({ parts: z.array(z.object({ key: z.string(), blocks: z.array(EpisodeScriptBlock) })) });
export type EpisodeScriptOutput = z.infer<typeof EpisodeScriptOutput>;

/** A frame block's visual as saved: a valid ScriptVisual (intent NONE: no storyboard) with the presenter's direction; the writer's visual note in `note`. */
export type FrameVisual = ScriptVisual & { presenter: FramePresenter };

export const EPISODE_SCRIPT_STEPS = ['write', 'repair', 'factCheck'] as const;
export type EpisodeScriptStep = (typeof EPISODE_SCRIPT_STEPS)[number];

/** The AI provider task of each step (a mock provider's fixtures are keyed by these). */
export const EPISODE_SCRIPT_TASKS = { write: 'script.episode', repair: 'script.episode.repair', factCheck: 'script.episode.factCheck' } as const satisfies Record<EpisodeScriptStep, string>;

// ── Word budgets ─────────────────────────────────────────────────────────────

/** Narration rate the budgets assume: 150 words a minute. */
export const FRAME_WORDS_PER_SECOND = 2.5;
/** A budget missed by at most this share of its bound is a warning; by more, a problem. */
export const WORD_BUDGET_TOLERANCE = 0.15;
/** The share of a story's measured narration at its end whose claims are its payoff. */
export const PAYOFF_SHARE = 0.2;
/** Seconds a story's segment adds to its narration: the member variant's fade in and its fade out (2 × TRANSITION_MS). */
export const MEMBER_FADES_SEC = (2 * TRANSITION_MS) / 1000;

export interface WordBudget {
  min: number;
  max: number;
  target: number;
}

/** A part's word budget from its length in seconds: min and max at 2.5 words a second, rounded down; the target at the midpoint. */
export function wordBudget(seconds: { min: number; max: number }): WordBudget {
  return { min: Math.floor(seconds.min * FRAME_WORDS_PER_SECOND), max: Math.floor(seconds.max * FRAME_WORDS_PER_SECOND), target: Math.round(((seconds.min + seconds.max) / 2) * FRAME_WORDS_PER_SECOND) };
}

/** Where to aim within a budget when the stories ran long: the low end (a quarter of the way up). */
export const lowEnd = (w: WordBudget) => Math.round(w.min + (w.max - w.min) / 4);

// ── Checks (pure) ────────────────────────────────────────────────────────────

/** One frame block as the checks read it. */
export interface FrameCheckBlock {
  /** "3.2"; when absent, the checks number the blocks of the section from 1. */
  key?: string;
  text: string;
  infoClass: string;
  claimKeys: readonly string[];
}

/** One part as the checks read it: its section number, its segment key and its blocks. */
export interface FrameCheckSection {
  seq: number;
  key: string;
  blocks: readonly FrameCheckBlock[];
}

export const FRAME_CHECK_KINDS = ['PARTS', 'WORDS', 'CLAIM_KEY', 'SPOILER', 'FRAMING_FIGURE', 'UNSOURCED', 'UNCITED', 'CLASS', 'WORDING', 'QUOTE', 'INTERIORITY', 'UNCHECKED', 'TITLE', 'INTRO_SPOILER', 'SUBSCRIBE', 'HOUSE_VOICE', 'ECHO', 'HOST_LINES'] as const;
export type FrameCheckKind = (typeof FRAME_CHECK_KINDS)[number];

/** What a check found: a PROBLEM blocks approval (the writer gets one repair); a WARNING is reported. */
export interface FrameFinding {
  kind: FrameCheckKind;
  severity: 'PROBLEM' | 'WARNING';
  /** The section (part) it concerns; null for the script as a whole. */
  section: number | null;
  part: string | null;
  /** The block it concerns ("3.2"), if one. */
  ref: string | null;
  detail: string;
  /**
   * How many things it reports, when more than one (figures, names or claims): a fact-check change that adds one to a
   * block already flagged for the kind adds a problem. Absent: one.
   */
  count?: number;
}

/** The evidence the sourcing and class checks read (an EvidenceBase union satisfies it). */
export interface FrameEvidence {
  /** Every claim, by its (prefixed) key. */
  readonly claims: ReadonlyMap<string, unknown>;
  textFor(keys: readonly string[]): string;
  /** Its statement says what a doubt has to be about (KI-997). */
  claim(key: string): { verdict: ClaimVerdict; statement: string } | undefined;
  /** A claim's verified quotations (the words a quotation mark may hold). */
  verifiedQuotes(key: string): string[];
  /** Every word the dossiers use. */
  dossierWords(): { has(word: string): boolean };
}

/** What a frame script is checked against. */
export interface FrameRules {
  /**
   * The running order's parts in playback order, with their budgets and the stories that play after each. `aim`: the
   * number of words the writer is asked for (KI-999); absent (a version saved before it was kept): the budget's target.
   */
  parts: readonly { seq: number; key: string; words: WordBudget; aim?: number; ahead: readonly string[] }[];
  /** The claims the frame may cite (prefixed): those the stories' approved scripts cite. */
  resolvable: ReadonlySet<string>;
  /** The stories' payoff claims (prefixed): never in a part that plays before their story. */
  payoff: ReadonlySet<string>;
  /** For the sourcing and class checks; without it they are not run. */
  evidence?: FrameEvidence;
  /**
   * Words the presenter may say without a claim: the channel's name and tagline, the presenter's names, the episode's
   * theme and logline, and the stories' titles.
   */
  ownWords?: readonly string[];
  /**
   * The presenter's names (the channel profile's presenter, with its aliases): the presenter speaks for themself, so
   * "Professor Quill thinks you will love this one." gives nobody an invented thought.
   */
  presenter?: readonly string[];
  /** How many stories the episode tells: a number the presenter may say without a claim ("three stories tonight"). */
  storyCount?: number;
  /**
   * An episode that opens on its title (SW-033): the COLD_OPEN is the title alone (its word budget is the title's), and
   * the INTRO says nothing any story's script names. Absent: a teaser cold open, checked as before.
   */
  opening?: { title: string; specifics: readonly StorySpecifics[] };
  /** The part that asks the viewer to subscribe, once (SW-055). Absent: the episode asks nothing, and nothing is checked. */
  subscribeAsk?: { key: string };
  /** The channel's tagline, said in the introduction and the sign-off (KI-999). Absent: nothing is checked. */
  tagline?: string;
  /**
   * The claims each story's first two blocks cite (prefixed; KI-979): a story that ends on its opening fact has them in
   * its payoff as well, and the transition directly before it, which leads into those very lines, may cite them.
   * Absent (a version saved before they were kept): every payoff claim is refused there, as before.
   */
  openers?: ReadonlySet<string>;
  /**
   * What the viewer hears around the transitions (KI-979): each story's first two and last two blocks, in playback
   * order. Absent: the ECHO warning is not looked for.
   */
  around?: readonly StoryEdges[];
}

/** The words a story opens and ends on: its first two blocks and its last two. */
export interface StoryEdges {
  key: string;
  first: readonly string[];
  last: readonly string[];
}

const where = (s: FrameCheckSection) => `Section ${s.seq} (${s.key})`;
/** Why facts no fact check has covered stop approval (the stories' wording, quality.ts). */
const AWAITS_FACT_CHECK = 'approval waits until a fact check of this version answers (run a fact check, or make a new version)';
const refOf = (s: FrameCheckSection, b: FrameCheckBlock, i: number) => b.key ?? `${s.seq}.${i + 1}`;
const pct = (n: number) => `${Math.round(n * 100)}%`;
const finding = (kind: FrameCheckKind, severity: FrameFinding['severity'], s: FrameCheckSection | null, ref: string | null, detail: string, count = 1): FrameFinding => ({
  kind,
  severity,
  section: s?.seq ?? null,
  part: s?.key ?? null,
  ref,
  detail,
  ...(count > 1 ? { count } : {}),
});

/** Spoken words of a part (a figure counts as it is read aloud). */
export const sectionWordCount = (s: FrameCheckSection) => s.blocks.reduce((n, b) => n + spokenWordCount(b.text), 0);

/**
 * The part's words against its budget: inside, no finding; missed by up to 15% of the bound, a warning; by more, a
 * problem. `aim`: the length the writer was asked for, so that the repair is not sent after a shorter one (KI-999).
 */
export function checkWordBudget(s: FrameCheckSection, words: WordBudget, aim = words.target): FrameFinding | null {
  const n = sectionWordCount(s);
  if (n >= words.min && n <= words.max) return null;
  const over = n > words.max;
  const miss = over ? (n - words.max) / Math.max(1, words.max) : (words.min - n) / Math.max(1, words.min);
  const severity = miss > WORD_BUDGET_TOLERANCE ? 'PROBLEM' : 'WARNING';
  return finding('WORDS', severity, s, null, `${where(s)}: ${n} words for a budget of ${words.min}–${words.max} (${pct(miss)} ${over ? 'over the maximum' : 'under the minimum'}): ${over ? 'cut' : 'bring'} it to about ${aim} words`);
}

/** Every claim key a block cites resolves to a claim its story's approved script cites. */
export function checkClaimKeys(s: FrameCheckSection, resolvable: ReadonlySet<string>): FrameFinding[] {
  return s.blocks.flatMap((b, i) =>
    b.claimKeys
      .filter((k) => !resolvable.has(k))
      .map((k) => {
        const story = /^([A-Za-z0-9_-]+):/.exec(k)?.[1];
        const why = story ? `not a claim story ${story}'s approved script cites` : 'not a story claim key ("S2:C014": the story key, a colon, the claim key)';
        return finding('CLAIM_KEY', 'PROBLEM', s, refOf(s, b, i), `${where(s)}, block ${refOf(s, b, i)}: "${k}" is ${why}`);
      }),
  );
}

/** The story a prefixed claim key belongs to ("S2:C005": S2). */
const storyOfKey = (key: string) => /^([^:]+):/.exec(key)?.[1] ?? '';

/**
 * The spoiler rule: no part cites the payoff claims of a story that plays after it (`ahead`) — not the cold open, the
 * introduction, or any transition up to and including the one into that story. The conclusion may cite any payoff.
 *
 * `openers` (given for a transition only, KI-979): the claims the stories' first two blocks cite. A payoff claim the
 * next story opens on is no spoiler in the transition straight into it: the viewer hears it from the story seconds
 * later. In every earlier part, and for every story further on, it stays refused.
 */
export function checkSpoilers(s: FrameCheckSection, payoff: ReadonlySet<string>, ahead: readonly string[], openers?: ReadonlySet<string>): FrameFinding[] {
  const later = new Set(ahead);
  const leadsInto = (k: string) => storyOfKey(k) === ahead[0] && openers?.has(k) === true;
  return s.blocks.flatMap((b, i) => {
    const spoiled = b.claimKeys.filter((k) => payoff.has(k) && later.has(storyOfKey(k)) && !leadsInto(k));
    if (!spoiled.length) return [];
    const stories = [...new Set(spoiled.map(storyOfKey))];
    const of = stories.length > 1 ? `the payoffs of ${stories.join(' and ')}` : `${stories[0]}'s payoff`;
    return [finding('SPOILER', 'PROBLEM', s, refOf(s, b, i), `${where(s)}, block ${refOf(s, b, i)}: cites ${spoiled.join(', ')}, ${of} (told in the last 20% of its narration), before the story plays: tease without giving it away`, spoiled.length)];
  });
}

/**
 * A FRAMING block (the presenter's own line) says no figure, number or date: only the presenter's own numbers (the
 * story count), and the common number idioms, which say none ("One in a million.", "A hundred years later…").
 */
export function checkFramingFigures(s: FrameCheckSection, ownWords: readonly string[] = [], storyCount?: number): FrameFinding[] {
  const own = ownTextOf(ownWords, storyCount);
  return s.blocks.flatMap((b, i) => {
    if (b.infoClass !== 'FRAMING') return [];
    const text = withoutIdioms(b.text);
    const dates = calendarDates(text);
    const said = unique([...dates.map((d) => d.text), ...spokenNumbers(withoutDates(text, dates)).filter((n) => !own.numbers.has(n.value)).map((n) => n.text)]);
    return said.length ? [finding('FRAMING_FIGURE', 'PROBLEM', s, refOf(s, b, i), `${where(s)}, block ${refOf(s, b, i)}: a FRAMING block says ${quoted(said)}: framing carries no figures, numbers or dates (say it in a DOCUMENTED or UNCERTAIN block that cites its claim, or cut it)`, said.length)] : [];
  });
}

/**
 * Factual text is sourced: every number (in digits, any size, or spelled out), calendar date and proper name in a
 * sentence is in the evidence of a claim its block cites — a name at the start of a sentence too, when it is one (see
 * firstWordName). The presenter's own words and the story count need none. A FRAMING block's numbers and dates are
 * FRAMING_FIGURE findings, not repeated here.
 *
 * KI-999: a sum may be rounded as the stories round theirs ("nearly forty million" for 39.6 million), and "ninety-eight
 * years apart" is sourced by two cited years exactly that far apart ("twelve years later" by them too, with a WARNING:
 * two years do not say which event came first). A year or a span of years said in words that no cited claim gives is a
 * WARNING: the fact checker reads it beside the claims, and the words alone cost no repair.
 */
export function checkSourcing(s: FrameCheckSection, evidence: FrameEvidence, ownWords: readonly string[] = [], storyCount?: number): FrameFinding[] {
  const own = ownTextOf(ownWords, storyCount);
  return s.blocks.flatMap((b, i) => {
    const ref = refOf(s, b, i);
    const cited = evidence.textFor(b.claimKeys);
    const figures = citedFigures(cited);
    const known = new Set([...own.tokens, ...wordTokens(cited)]);
    const out: FrameFinding[] = [];
    for (const sentence of sentences(b.text)) {
      const where_ = `("${clip(sentence, 90)}")`;
      if (b.infoClass !== 'FRAMING') {
        const loose = looseFigures(sentence, figures, own.numbers);
        const report = (severity: FrameFinding['severity'], xs: readonly string[], what: string) => {
          if (!xs.length) return;
          const detail = `${where(s)}, block ${ref}: ${quoted(xs)} ${what} ${where_}`;
          out.push(finding('UNSOURCED', severity, s, ref, detail, xs.length));
        };
        const inNone = (xs: readonly string[]) => `${xs.length > 1 ? 'are' : 'is'} in no claim the block cites`;
        report('PROBLEM', loose.figures, inNone(loose.figures));
        report('WARNING', loose.years, inNone(loose.years));
        // Two years are that far apart; whether they are the years of these events, and in this order, is to be read.
        const order =
          'years lie between two years its claims give: check in the claims what happened, and what came first';
        report('WARNING', loose.order, order);
      }
      const unknown = unknownNames(sentence, known, evidence);
      if (unknown.length) out.push(finding('UNSOURCED', 'PROBLEM', s, ref, `${where(s)}, block ${ref}: the name${unknown.length > 1 ? 's' : ''} ${quoted(unknown)} ${unknown.length > 1 ? 'are' : 'is'} in no claim the block cites ${where_}`, unknown.length));
    }
    return out;
  });
}

/** What the claims a block cites give in figures: their text, its numbers and dates, the years between its years. */
interface CitedFigures {
  text: string;
  numbers: ReadonlySet<number>;
  dates: ReadonlySet<string>;
  gaps: ReadonlySet<number>;
}

const citedFigures = (text: string): CitedFigures => ({
  text,
  numbers: new Set([...spokenNumbers(text).map((n) => n.value), ...rangeStarts(text).map((r) => r.sum)]),
  dates: new Set(calendarDates(text).flatMap((d) => d.keys)),
  gaps: yearsApart(text),
});

/**
 * What a sentence says in figures that its cited claims do not give. `years`: a year or a span of years in words, which
 * is reported and not refused (in digits it is refused, as any other figure is). `order`: a span two cited years give,
 * said so that one event comes after the other.
 */
interface LooseFigures {
  figures: string[];
  years: string[];
  order: string[];
}

function looseFigures(sentence: string, cited: CitedFigures, own: ReadonlySet<number>): LooseFigures {
  const said = calendarDates(sentence);
  const undated = withoutDates(sentence, said);
  const sums = new Map(rangeStarts(undated).map((r) => [r.at, r.sum]));
  const figures = said.filter((d) => !d.keys.every((k) => cited.dates.has(k))).map((d) => d.text);
  const years: string[] = [];
  const order: string[] = [];
  for (const n of spokenNumbers(undated)) {
    const values = [n.value, sums.get(n.at) ?? n.value];
    if (values.some((v) => cited.numbers.has(v)) || own.has(n.value) || roundedFrom(n, undated, cited.text)) continue;
    const gap = yearGap(n, undated);
    if (gap && cited.gaps.has(n.value)) {
      if (gap === 'ORDER') order.push(n.text);
    } else if (!/\d/.test(n.text) && (gap || n.year)) years.push(n.text);
    else figures.push(n.text);
  }
  return { figures: unique(figures), years: unique(years), order: unique(order) };
}

/** The proper names of a sentence that none of these known words hold. */
function unknownNames(sentence: string, known: ReadonlySet<string>, evidence: FrameEvidence): string[] {
  const names = openingNames(evidence);
  // A sentence's first word is firstWordName's to read (the shared check would read it as a name before any
  // present-tense person verb, "Money talks." included); the words inside the sentence are the shared check's.
  const words = rawWords(sentence);
  const afterColon = plainAfterColon(sentence, names, evidenceWords(evidence).lower);
  const inside = unknownProperNouns(sentence, known).filter((w) => (w !== words[0] || words.indexOf(w, 1) > 0) && !afterColon.has(w));
  const first = firstWordName(sentence, known, names, evidence.dossierWords());
  return unique([...(first ? [first] : []), ...inside]);
}

// ── The opening: a title flash, then an intro that spoils nothing (SW-033) ───

/**
 * The episode's title as its title flash reads it (SW-033): its theme as the owner approved it at Gate 1 (the pitch
 * words it; with the owner's topic it is that topic), spaces collapsed, without a closing full stop or colon, its first
 * letter a capital, at most 100 characters (cut at a word). Empty: the episode has no theme.
 */
export function episodeTitleOf(theme: string): string {
  let t = clean(theme).replace(/[\s.;:,]+$/u, '');
  if (t.length > 100) t = t.slice(0, 101).replace(/\s+\S*$/u, '').replace(/[\s.;:,]+$/u, '');
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}` : '';
}

/** What one story's script names, which the INTRO of a title-flash episode never says. */
export interface StorySpecifics {
  story: string;
  /**
   * Its people and places: words its script writes with a capital inside a sentence and never in lower case (lower-case
   * tokens), and names made only of words that name nobody alone, whole ("first world war"; KI-979).
   */
  names: string[];
  /** Its figures (every number of 10 and more it says, years among them). */
  figures: number[];
  /** Its calendar dates ("3 may", "may 1637"). */
  dates: string[];
}

/** Capitalised words that name no one: calendar and church words, and pronouns a quotation may capitalise. */
const NOT_SPECIFIC = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'christmas', 'easter', 'god', 'lord', 'christ', 'the', 'and', 'you', 'your', 'his', 'her', 'its', 'our', 'their', 'one', 'this', 'that']);

/**
 * A word every greeting may need ("Great to have you back.", "New here?", "First, a warning."; KI-979): no name by
 * itself, however a story's script writes it ("the Great Emu War", "New South Wales").
 */
const plainWord = (w: string): boolean => PLAIN_OPENERS.has(w) || (COMMON_SUBJECTS.has(w) && !NAMES_TOO.has(w));

/**
 * A story's specifics from its approved script's blocks (SW-033): the names (people, places, ships, institutions:
 * words written with a capital inside a sentence and never in lower case), every number of 10 and more (figures and
 * years) and every calendar date. The presenter's own words (`own`: the channel's name and tagline, the presenter's
 * names, the episode's theme and title) are never a story's, so they are left out. So is a plain word, but a name made
 * of nothing else ("the First World War") is kept whole.
 */
export function storySpecifics(story: string, texts: readonly string[], own: readonly string[] = []): StorySpecifics {
  const ownTokens = new Set(own.flatMap((w) => wordTokens(w)));
  const ownNumbers = new Set(own.flatMap((w) => spokenNumbers(w).map((n) => n.value)));
  const capital = new Set<string>();
  const lower = new Set<string>();
  const whole = new Set<string>();
  for (const text of texts) {
    for (const sentence of sentences(text)) {
      let run: string[] = [];
      const endRun = () => {
        if (run.length > 1 && run.every(plainWord) && !run.every((w) => ownTokens.has(w))) whole.add(run.join(' '));
        run = [];
      };
      rawWords(sentence).forEach((w, i) => {
        const token = wordTokens(w)[0];
        if (!token) return;
        if (!/^\p{Lu}/u.test(w)) {
          lower.add(token);
          endRun();
        } else if (i > 0) {
          capital.add(token);
          run.push(token);
        }
      });
      endRun();
    }
  }
  const tokens = [...capital].filter((w) => w.length >= 3 && !lower.has(w) && !/^\d/.test(w) && !isNumberWord(w) && !MONTH_NAMES.includes(w) && !NOT_SPECIFIC.has(w) && !plainWord(w) && !ownTokens.has(w));
  const names = [...tokens, ...whole].sort();
  const all = texts.join('\n');
  const figures = unique(spokenNumbers(all).map((n) => n.value)).filter((v) => v >= 10 && !ownNumbers.has(v)).sort((a, b) => a - b);
  const dates = unique(calendarDates(all).flatMap((d) => d.keys)).sort();
  return { story, names, figures, dates };
}

/** A decade or a century: an era is a date ("the 1620s", "the 17th century", "the seventeenth century"). */
const ERA = /\b(?:\d{3,4}s|\d{1,2}(?:st|nd|rd|th)[ -]century|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|twenty-first)[ -]century)\b/giu;

/**
 * The cold open of a title-flash episode (SW-033) is the episode's title, exactly, and nothing else: one FRAMING block
 * whose words are the title, citing no claim. Code writes it; the check holds every later change to it.
 */
export function checkTitleFlash(s: FrameCheckSection, title: string): FrameFinding[] {
  const said = s.blocks.map((b) => b.text).join(' ').trim();
  const only = s.blocks[0];
  if (s.blocks.length === 1 && only && only.text === title && only.infoClass === 'FRAMING' && only.claimKeys.length === 0) return [];
  return [finding('TITLE', 'PROBLEM', s, null, `${where(s)}: a title flash reads the episode's title and nothing else, "${title}", as one FRAMING line citing no claim (it says "${clip(said, 120)}"${s.blocks.length === 1 ? '' : ` in ${s.blocks.length} blocks`})`)];
}

/**
 * The INTRO of a title-flash episode spoils no story (SW-033): it cites no claim, and it says none of the stories'
 * names (their people and places), figures or dates, nor an era (a decade, a century). The number of stories is the
 * presenter's own. Each block's problems are one finding, with the story each specific belongs to.
 */
export function checkIntroSpoilers(s: FrameCheckSection, specifics: readonly StorySpecifics[], storyCount?: number): FrameFinding[] {
  return s.blocks.flatMap((b, i) => {
    const ref = refOf(s, b, i);
    const items: string[] = [];
    const add = (text: string, stories: readonly string[]) => {
      const item = `"${text}"${stories.length ? ` (${stories.join(', ')})` : ''}`;
      if (!items.includes(item)) items.push(item);
    };
    for (const k of b.claimKeys) add(k, [storyOfKey(k)].filter(Boolean));
    const text = withoutIdioms(b.text);
    const words = rawWords(text);
    const capitals = words.map((w) => (/^\p{Lu}/u.test(w) ? (wordTokens(w)[0] ?? '') : ''));
    for (const at of words.keys()) {
      const begins = (name: string) => name.split(' ').every((token, k) => token === capitals[at + k]);
      for (const name of unique(specifics.flatMap((x) => x.names.filter(begins)))) {
        const saidAs = words.slice(at, at + name.split(' ').length).join(' ');
        add(saidAs.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''), specifics.filter((x) => x.names.includes(name)).map((x) => x.story));
      }
    }
    const dates = calendarDates(text);
    for (const d of dates) add(d.text, specifics.filter((x) => d.keys.some((k) => x.dates.includes(k))).map((x) => x.story));
    const undated = withoutDates(text, dates);
    for (const m of undated.matchAll(ERA)) add(m[0], []);
    // An era's own number ("the 1620s") is said once, as the era.
    for (const n of spokenNumbers(undated.replace(ERA, (m) => ' '.repeat(m.length)))) {
      if (n.value === storyCount) continue;
      const of = specifics.filter((x) => x.figures.includes(n.value)).map((x) => x.story);
      if (of.length) add(n.text, of);
    }
    if (!items.length) return [];
    const cites = b.claimKeys.length > 0;
    return [
      finding(
        'INTRO_SPOILER',
        'PROBLEM',
        s,
        ref,
        `${where(s)}, block ${ref}: the intro ${cites ? 'cites or ' : ''}says ${items.join(', ')}: it gives the theme and the promise only, never a story's people, places, dates or figures${cites ? ', and cites no claim' : ''} (say what the stories share, not what is in them)`,
        items.length,
      ),
    ];
  });
}

// ── Numbers, dates and names the presenter says (frame-only) ─────────────────
// The shared helpers (the story engine's text.ts) check figures of 10 and more and read a sentence's first word as a
// name only before a present-tense person verb. A frame part is a few short lines spoken to camera, where "seven
// taverns", "On 3 May" or "Rembrandt bought" is as much a fact as "90,000 guilders": each needs a claim.

const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];
const quoted = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(', ');

const UNITS: Readonly<Record<string, number>> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Readonly<Record<string, number>> = { thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };
const isNumberWord = (w: string) => w in UNITS || w in TENS || w === 'hundred' || w in SCALES;
/** Figures in digits: "5,500" and "5.500" are 5500 (as the shared extractFigures reads them), "1630s" is 1630. */
const DIGITS = /\d{1,3}(?:[,.]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

/** One group of three behind a point: "5.325" is 5,325 on its own and a decimal in "5.325 million". */
const DECIMAL = /^\d{1,3}\.\d{3}$/;
/** A year written in digits: never multiplied by the word after it ("in 1998 million-dollar deals"). */
const YEAR_DIGITS = /^(?:1\d|20)\d\d$/;
const anyOf = (words: readonly string[]) => `(?:${words.join('|')})`;
const ONE_TO_NINE = anyOf(Object.keys(UNITS).slice(1, 10));
const TENS_WORDS = anyOf(Object.keys(TENS));
const BIG_SCALE = anyOf(Object.keys(SCALES));
const ANY_SCALE = anyOf(['hundred', ...Object.keys(SCALES)]);

const SCALE_AFTER =
  `(?:[^\\S\\n]+${ANY_SCALE}(?![\\p{L}\\p{N}]|[-‐]\\p{L})|[-‐]${ANY_SCALE}(?![\\p{L}\\p{N}]))+`;

/**
 * The scale words straight after a figure in digits, with "and a half" before them: "39 million", "40-million-dollar".
 */
const DIGIT_SCALE = new RegExp(
  `^([^\\S\\n]+and\\s+a\\s+half(?=\\s))?(${SCALE_AFTER})`,
  'iu',
);
const scaleOf = (words: string) =>
  [...words.toLowerCase().matchAll(/\p{L}+/gu)].reduce((n, [w]) => n * (w === 'hundred' ? 100 : (SCALES[w] ?? 1)), 1);

const COUNT_WORDS = `(?:${TENS_WORDS}[-‐]${ONE_TO_NINE}|${TENS_WORDS}|${anyOf(Object.keys(UNITS).slice(1))})`;
/** "half a million", "one and a half billion", "a million and a half": a sum with a half of its scale. */
const HALVES = new RegExp(
  `(?<![\\p{L}\\p{N}‐-])(?:half\\s+an?\\s+(${BIG_SCALE})|(${COUNT_WORDS})\\s+and\\s+a\\s+half\\s+(${BIG_SCALE})` +
    `|(an?|${COUNT_WORDS})\\s+(${BIG_SCALE})\\s+and\\s+a\\s+half)(?![\\p{L}\\p{N}])`,
  'giu',
);
/**
 * A year said in words: "nineteen oh two", "nineteen eighty-three", "twenty eleven". Only a century from thirteen up,
 * for "ten twenty" and "eleven thirty" are times of day; never before a hyphen ("nineteen ten-pound notes").
 */
const YEAR_WORDS = new RegExp(
  `(?<![\\p{L}\\p{N}‐-])(${anyOf([...Object.keys(UNITS).slice(13), 'twenty'])})\\s+` +
    `(?:oh?[\\s-](${ONE_TO_NINE})|(${anyOf(Object.keys(UNITS).slice(10))})` +
    `|(${TENS_WORDS})(?:[\\s-](${ONE_TO_NINE}))?)` +
    '(?![\\p{L}\\p{N}‐-])',
  'giu',
);
const HUNDREDS = `(?:an?|${ONE_TO_NINE})\\s+hundred(?:\\s+and\\s+${COUNT_WORDS})?`;
const RANGE_FIGURE = `(?:\\d+(?:[.,]\\d+)*|${HUNDREDS}|${COUNT_WORDS})`;
/** "20 to 30 million", "between a hundred and five hundred million": two figures and one scale word for both. */
const RANGE = new RegExp(
  `(?<![\\p{L}\\p{N}.,‐-])(between\\s+)?([$£€]?)(${RANGE_FIGURE})(?:\\s*[-‐–—]\\s*|\\s+(to|or|and)\\s+)` +
    `[$£€]?(${RANGE_FIGURE})(${SCALE_AFTER})`,
  'giu',
);

/** The first figure of a range that says its scale word once: as written, where, and the sum it stands for. */
interface RangeStart {
  text: string;
  at: number;
  sum: number;
}

/**
 * KI-999: the sums that ranges begin with. "The loss was between 100 and 500 million" gives a hundred million as well
 * as five hundred, so the true "at least a hundred million euros" is no unsourced figure. Only where the first figure
 * is the smaller one: "from 900 to 2 million" says nine hundred.
 */
function rangeStarts(text: string): RangeStart[] {
  // A lone "one" is no number to spokenNumbers; here it is one million, or one hundred.
  const valueOf = (figure: string) => spokenNumbers(figure)[0]?.value ?? 1;
  return [...text.matchAll(RANGE)].flatMap((m) => {
    const [between = '', currency = '', first = '', joint, second = '', scale = ''] = m.slice(1);
    if (joint?.toLowerCase() === 'and' && !between) return [];
    const [low, high] = [valueOf(first), valueOf(second)];
    // "two to three hundred thousand" begins at two hundred thousand, "a hundred to five hundred million" at a hundred.
    const from = (/hundred/i.test(second) ? [low * 100, low] : [low]).find((v) => v < high);
    if (from === undefined) return [];
    const sum = Math.round(from * scaleOf(scale) * 1000) / 1000;
    return [{ text: first, at: m.index + between.length + currency.length, sum }];
  });
}

/** The value of "forty", "forty-one" or "seven" ("a": one). */
const countOf = (words: string) =>
  words
    .toLowerCase()
    .split(/[-‐]/)
    .reduce((n, w) => n + (UNITS[w] ?? TENS[w] ?? 1), 0);

/** A number a text says, as written, where, and as a value. `year`: a year said in words ("nineteen eighty-three"). */
export interface SpokenNumber {
  text: string;
  at: number;
  value: number;
  year?: true;
}

/**
 * Every number a text says: in digits, of any size ("7", "5,500"), and spelled out ("nineteen", "forty-one", "a
 * hundred and twenty", "ninety thousand"). A lone "one" ("one of the strangest", "no one") is a word, not a number;
 * ordinals ("first") and fractions ("half") are not numbers here.
 *
 * KI-999: digits and the scale word after them are one number, as they are when both are words: "39 million" read as 39
 * and a million refused the true "thirty-nine million" and let "39 billion" through beside any claim of a billion. So
 * are a sum with a half in it ("one and a half billion") and a year said in words.
 */
export function spokenNumbers(source: string): SpokenNumber[] {
  const out: SpokenNumber[] = [];
  let text = source;
  /** Takes a number found whole, so that no part of it is read again. */
  const take = (at: number, said: string, value: number, year?: true) => {
    out.push({ text: said, at, value: Math.round(value * 1000) / 1000, ...(year ? { year } : {}) });
    text = `${text.slice(0, at)}${' '.repeat(said.length)}${text.slice(at + said.length)}`;
  };
  // The first figure of a range in words, on its own: "between a hundred and five hundred million" is not one number.
  for (const r of rangeStarts(source)) {
    if (!/\d/.test(r.text) && r.text.toLowerCase() !== 'one') take(r.at, r.text, spokenNumbers(r.text)[0]!.value);
  }
  for (const m of source.matchAll(DIGITS)) {
    const raw = m[0];
    const scaled = YEAR_DIGITS.test(raw) ? null : DIGIT_SCALE.exec(source.slice(m.index + raw.length));
    // Before a scale word a point is a decimal point ("$5.325 million"), never the mark of the thousands.
    const grouped = /^\d{1,3}(?:[,.]\d{3})+$/.test(raw) && !(scaled && DECIMAL.test(raw));
    const value = Number(grouped ? raw.replace(/[,.]/g, '') : raw.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    if (scaled) take(m.index, raw + scaled[0], (value + (scaled[1] ? 0.5 : 0)) * scaleOf(scaled[2]!));
    else take(m.index, raw, value);
  }
  for (const m of text.matchAll(HALVES)) {
    const [half, count, countScale, whole, wholeScale] = m.slice(1).map((x) => x?.toLowerCase());
    if (half) take(m.index, m[0], SCALES[half]! / 2);
    else take(m.index, m[0], (countOf(count ?? whole!) + 0.5) * SCALES[(countScale ?? wholeScale)!]!);
  }
  for (const m of text.matchAll(YEAR_WORDS)) {
    const [century, oh, teen, ten, unit] = m.slice(1);
    const rest = [oh, teen, ten, unit].reduce((n, words) => n + (words ? countOf(words) : 0), 0);
    take(m.index, m[0], countOf(century!) * 100 + rest, true);
  }
  type Token = { at: number; end: number; parts: string[] };
  const tokens: Token[] = [...text.matchAll(/\p{L}+(?:[-‐]\p{L}+)*/gu)].map((m) => ({ at: m.index, end: m.index + m[0].length, parts: m[0].toLowerCase().split(/[-‐]/) }));
  const numeric = (t?: Token) => !!t && t.parts.every(isNumberWord);
  const single = (t?: Token) => (t && t.parts.length === 1 ? t.parts[0] : undefined);
  const scale = (w?: string) => w === 'hundred' || (w !== undefined && w in SCALES);
  let i = 0;
  while (i < tokens.length) {
    // "a hundred", "a thousand": the article is the number's one.
    const article = single(tokens[i]) === 'a' && numeric(tokens[i + 1]) && scale(tokens[i + 1]!.parts[0]);
    if (!article && !numeric(tokens[i])) {
      i += 1;
      continue;
    }
    const from = i;
    let total = 0;
    let current = article ? 1 : 0;
    let words = 0;
    let end = tokens[i]!.end;
    let j = article ? i + 1 : i;
    run: for (; j < tokens.length; j++) {
      const t = tokens[j]!;
      // "and" inside a number: after a hundred or a scale word ("a hundred and twenty").
      if (single(t) === 'and' && j > from && scale(tokens[j - 1]!.parts.at(-1)) && numeric(tokens[j + 1])) continue;
      if (!numeric(t)) break;
      let [tTotal, tCurrent] = [total, current];
      for (const w of t.parts) {
        if (w === 'hundred') tCurrent = (tCurrent || 1) * 100;
        else if (w in SCALES) [tTotal, tCurrent] = [tTotal + (tCurrent || 1) * SCALES[w]!, 0];
        else {
          const v = UNITS[w] ?? TENS[w]!;
          const rest = tCurrent % 100;
          // A second number starts where this one cannot go on ("two three", "nineteen eleven").
          if (v >= 10 ? rest !== 0 : rest !== 0 && (rest < 20 || rest % 10 !== 0)) break run;
          tCurrent += v;
        }
      }
      [total, current, end] = [tTotal, tCurrent, t.end];
      words += t.parts.length;
    }
    const lone = words === 1 && !article && single(tokens[from]) === 'one';
    if (words > 0 && !lone) out.push({ text: text.slice(tokens[from]!.at, end), at: tokens[from]!.at, value: total + current });
    i = Math.max(j, from + 1);
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Words that say the figure after them is rounded, and those that say to which side of it the true one lies. */
const ROUNDED = /(?:^|[^\p{L}])(?:about|around|roughly|approximately|some|nearly|almost|close to)\s+[$£€]?$/iu;
const NOT_BELOW = /(?:^|[^\p{L}])(?:over|more than|at least|just above)\s+[$£€]?$/iu;
const NOT_ABOVE = /(?:^|[^\p{L}])(?:nearly|almost|just under|under|less than|close to|up to)\s+[$£€]?$/iu;

/**
 * KI-999: whether a cited claim gives this figure, rounded as the stories may round theirs (figureSupport, KI-925): a
 * sum with a scale word ("nearly forty million" for 39.6 million, never for 39 thousand), and a plain number only when
 * the line says it is rounded ("about forty men" for 39). "Over" and "nearly" must be true of it. A year is no sum:
 * "two thousand coins" is not 1911 rounded up.
 */
function roundedFrom(n: SpokenNumber, sentence: string, cited: string): boolean {
  const figure = statedFigures(sentence).find((f) => f.said !== null && Number(f.figure) === n.value);
  const before = sentence.slice(0, n.at);
  if (!figure || (figure.multiplier === null && !ROUNDED.test(before))) return false;
  const evidence = figureEvidence(cited.replace(CITED_YEARS, ' '));
  const [over, under] = [NOT_BELOW, NOT_ABOVE].map((words) => words.test(before));
  const trueSide = (v: number) => (!over || v >= n.value) && (!under || v <= n.value);
  const values = [...evidence.values, ...rangeStarts(cited).map((r) => r.sum)].filter(trueSide);
  return figureSupport(figure, { ...evidence, values: new Set(values) }) >= 2;
}

/** The years a claim's words give in digits; not a decade ("the 1620s") or part of a longer figure. */
const CITED_YEARS = /(?<![\d.,])(?:1\d|20)\d\d(?!\d|[.,]\d|s(?!\p{L}))/gu;

/** Every number of years between two years the cited claims give (KI-999). */
function yearsApart(cited: string): Set<number> {
  const inDigits = [...cited.matchAll(CITED_YEARS)].map((m) => Number(m[0]));
  const inWords = spokenNumbers(cited).filter((n) => n.year);
  const years = unique([...inDigits, ...inWords.map((n) => n.value)]);
  return new Set(years.flatMap((a) => years.map((b) => Math.abs(a - b))).filter((gap) => gap > 0));
}

/** What a sentence in prison is told with. */
const SERVED = /\b(?:prison|jail|jailed|behind bars|sentenced?|sentences|served?|serving|got|given|spent)\b/iu;

/**
 * How a number is said as the years between two events (KI-999). APART: "ninety-eight years apart", "seventy-two years
 * lie between them", "separated by ten years", which hold whichever came first. ORDER: "twelve years later", "twelve
 * years after the theft", which also say what came first; the two years alone do not say that, so the line is reported.
 * Null: anything else, "twelve years before" and "ago" among them, which stay refused unless a claim says them, and a
 * sentence that people share out ("eleven years in prison between them"), which lies between no two events.
 */
function yearGap(n: SpokenNumber, sentence: string): 'APART' | 'ORDER' | null {
  const after = /^[\s-]years?(?![\p{L}])(.*)$/isu.exec(sentence.slice(n.at + n.text.length))?.[1];
  if (after === undefined) return null;
  if (/^\s+(?:later|after(?:wards?)?)(?!\p{L})/iu.test(after)) return 'ORDER';
  if (/\bbetween them\b/iu.test(sentence) && SERVED.test(sentence)) return null;
  const apart = /^(?:\s+(?!before|earlier|ago)[\p{L}'’]+){0,2}\s+(?:apart|between|separat(?:e|es|ed|ing))(?!\p{L})/iu;
  if (apart.test(after)) return 'APART';
  if (/^\s+(?:before|earlier|ago)(?!\p{L})/iu.test(after)) return null;
  const before = /(?:separated by|between them(?:\s+(?:is|are|lie|lies))?)[\s,:]+$/iu;
  return before.test(sentence.slice(0, n.at)) ? 'APART' : null;
}

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH = String.raw`(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?`;
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
const YEAR = String.raw`(\d{3,4})(?!\d)`;
const DAY_MONTH = new RegExp(String.raw`\b${DAY}(?:\s+of)?\s+${MONTH}(?![\p{L}])(?:,?\s+${YEAR})?`, 'gu');
const MONTH_DAY = new RegExp(String.raw`\b${MONTH}\s+${DAY}\b(?!\s*\d)(?:,?\s+${YEAR})?`, 'gu');
const MONTH_YEAR = new RegExp(String.raw`\b${MONTH}\s+${YEAR}`, 'gu');
const monthOf = (m: string) => MONTH_NAMES.find((x) => x.startsWith(m.toLowerCase().replace(/\.$/, '').slice(0, 3)))!;

/** A calendar date a text says, as written, with its keys: "3 may" for a day and a month, "may 1637" for a month and a year. */
export interface CalendarDate {
  text: string;
  at: number;
  keys: string[];
}

/**
 * The calendar dates a text says: a day and a month ("3 May", "the 3rd of May", "May 3"), a month and a year ("May
 * 1637"), or all three. A month counts only with a capital and next to a day or a year ("may" is a verb; a season is
 * not a date: its year is a number).
 */
export function calendarDates(text: string): CalendarDate[] {
  const out: CalendarDate[] = [];
  const taken = (at: number, end: number) => out.some((d) => at < d.at + d.text.length && d.at < end);
  const add = (m: RegExpMatchArray, keys: string[]) => {
    const at = m.index!;
    if (!taken(at, at + m[0].length)) out.push({ text: m[0].replace(/[,\s]+$/, ''), at, keys });
  };
  for (const m of text.matchAll(DAY_MONTH)) {
    const day = Number(m[1]);
    if (day >= 1 && day <= 31) add(m, [`${day} ${monthOf(m[2]!)}`, ...(m[3] ? [`${monthOf(m[2]!)} ${m[3]}`] : [])]);
  }
  for (const m of text.matchAll(MONTH_DAY)) {
    const day = Number(m[2]);
    if (day >= 1 && day <= 31) add(m, [`${day} ${monthOf(m[1]!)}`, ...(m[3] ? [`${monthOf(m[1]!)} ${m[3]}`] : [])]);
  }
  for (const m of text.matchAll(MONTH_YEAR)) add(m, [`${monthOf(m[1]!)} ${m[2]}`]);
  return out.sort((a, b) => a.at - b.at);
}

/** A text with its dates blanked out (their days and years are the dates' to source, not numbers of their own). */
function withoutDates(text: string, dates: readonly CalendarDate[]): string {
  let out = text;
  for (const d of dates) out = `${out.slice(0, d.at)}${' '.repeat(d.text.length)}${out.slice(d.at + d.text.length)}`;
  return out;
}

/**
 * Common number idioms, figures of speech that state no figure: "one in a million", "a million to one", "a hundred
 * years later", "nine times out of ten", "a hundred percent", "two of a kind", "in two minds", "on cloud nine". Only
 * the idiom's own number: "one in five", "two hundred years later" or "a hundred to one" (a horse's odds) are figures.
 */
const NUMBER_IDIOMS = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    'one in a (?:hundred|thousand|million|billion)',
    '(?:a|one) (?:thousand|million|billion)[- ]to[- ]one',
    'a thousand times (?:no|yes)',
    'nine times out of ten',
    'ten out of ten',
    'a hundred(?: and ten)? per ?cent',
    'a (?:hundred|thousand) years (?:later|on)',
    'a hundred years apart',
    'in a million years',
    '(?:two|three) of a kind',
    '(?:in|of) two minds',
    'a (?:thing|trick) or two',
    'on cloud nine',
    'the whole nine yards',
    'worth a thousand words',
    'put two and two together',
    'forty winks',
  ].join('|')})(?![\\p{L}\\p{N}])`,
  'giu',
);

/** A text with its number idioms blanked out. */
const withoutIdioms = (text: string) => text.replace(NUMBER_IDIOMS, (m) => ' '.repeat(m.length));

/** The presenter's own words as tokens, and the numbers they say (with the story count). */
function ownTextOf(ownWords: readonly string[], storyCount?: number): { tokens: Set<string>; numbers: Set<number> } {
  return {
    tokens: new Set(ownWords.flatMap((w) => wordTokens(w))),
    numbers: new Set([...ownWords.flatMap((w) => spokenNumbers(w).map((n) => n.value)), ...(storyCount === undefined ? [] : [storyCount])]),
  };
}

/** Words as a sentence writes them (letters and digits, possessive "'s" dropped), as the shared name check reads them. */
const rawWords = (sentence: string) => [...sentence.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)].map((m) => m[0].replace(/['’]s$/u, ''));

/** How the dossiers' claims write their words, as lower-case tokens. */
interface EvidenceWords {
  /** Words written with a capital inside a sentence. */
  names: Set<string>;
  /** Words written in lower case somewhere. */
  lower: Set<string>;
  /** The names a line may not open on without a claim (see openingNames). */
  opening: Set<string>;
}

const wordsCache = new WeakMap<FrameEvidence, EvidenceWords>();
function evidenceWords(evidence: FrameEvidence): EvidenceWords {
  const cached = wordsCache.get(evidence);
  if (cached) return cached;
  const names = new Set<string>();
  const lower = new Set<string>();
  for (const key of evidence.claims.keys()) {
    for (const sentence of sentences(evidence.textFor([key]))) {
      rawWords(sentence).forEach((w, i) => {
        const word = wordTokens(w)[0];
        if (!word) return;
        if (/^\p{Ll}/u.test(w)) lower.add(word);
        else if (i > 0 && /^\p{Lu}/u.test(w) && word.length >= 3 && !isNumberWord(word) && !MONTH_NAMES.includes(word)) names.add(word);
      });
    }
  }
  const words = { names, lower, opening: new Set([...names].filter((w) => !lower.has(w) && !PLAIN_OPENERS.has(w))) };
  wordsCache.set(evidence, words);
  return words;
}

/**
 * The names the dossiers know: words they capitalise inside a sentence (people, places, ships, organisations). Wide on
 * purpose, for the invented-thoughts check, which must still read "Police feared the worst." (checkWording).
 */
const evidenceNames = (evidence: FrameEvidence): Set<string> => evidenceWords(evidence).names;

/**
 * The names the dossiers know, for the words a line opens on (KI-979). Research capitalises everyday words inside its
 * own names and headlines ("the First World War", "the New York Police Department"), and each of those made an ordinary
 * line ("First, the bad news.") an unsourced name that blocked approval. So a word some claim also writes in lower case
 * is no name here, nor is a word of the closed list.
 */
const openingNames = (evidence: FrameEvidence): Set<string> => evidenceWords(evidence).opening;

/** Past forms of the verbs that make a word act like a person (the shared lists hold present forms only). */
const PERSON_PAST = new Set(
  'said spoke told gave took shook bought sold paid met thought felt ran sat stood left kept wrote fought won lost stole hid swore chose fled brought caught taught heard saw knew came went got made found sent spent led built became began held hung wore rode sang slept threw drew drove ate drank fell flew grew wept'.split(' '),
);
/** Base forms of the shared lists' person verbs (theirs are base and third-person forms), and of a person's expressions. */
const PERSON_BASE = new Set([
  ...INTERACTION_VERBS,
  ...[...MENTAL_VERBS].map((v) => v.replace(/ies$/, 'y').replace(/s$/, '')),
  ...'smile laugh nod frown sigh shrug grin cry weep hesitate'.split(' '),
]);
const actsLikePerson = (verb: string | undefined): boolean => {
  if (!verb) return false;
  if (PERSON_PAST.has(verb)) return true;
  const stems = [verb, verb.replace(/s$/, ''), verb.replace(/es$/, ''), verb.replace(/ies$/, 'y'), verb.replace(/ed$/, ''), verb.replace(/d$/, ''), verb.replace(/ied$/, 'y'), verb.replace(/(.)\1ed$/, '$1')];
  return stems.some((x) => x !== '' && PERSON_BASE.has(x));
};

/**
 * Common nouns that open a sentence as its subject, a person's verb or not ("Greed won.", "Word got out.", "Money
 * talks.", "Police feared nothing."): never read as names, but for the few that are people's names too (NAMES_TOO).
 */
const COMMON_SUBJECTS = new Set(
  [
    'greed luck fortune fate destiny chance nature word news rumour rumor gossip trouble history money wealth poverty reason sense logic time night day dawn dusk morning evening winter summer spring autumn weather silence darkness light fear hope panic chaos madness envy pride ambition curiosity temptation love hate anger shame guilt grief sorrow joy hunger famine plague disease death life war peace disaster tragedy fame glory victory defeat revenge justice truth reality law power faith science progress demand business trade everything nothing something mankind humanity society',
    // KI-979: who acts in a news or history text, and what a dry aside is made of.
    'police court world state government army bank records crowd',
    'gravity crime punishment confidence courage doubt proof evidence memory stupidity publicity embarrassment breakfast lunch dinner supper',
  ].flatMap((line) => line.split(' ')),
);

/** The common subjects a person may be called ("John Law", "Admiral Hope"; KI-979): see namesNobody. */
const NAMES_TOO = new Set(
  'hope joy love faith glory justice law power peace chance destiny fortune dawn day summer autumn winter spring truth pride'.split(' '),
);

/**
 * What follows such a noun where it is the thing and not the person: a form of "be" ("Hope was in short supply.") or a
 * word that is no verb ("Peace at last."). Everything else may be what the person did, and no list holds every verb.
 */
const AFTER_A_THING = new Set(
  'is are was were be been isn aren wasn weren in on at of for to from by with without against as than'.split(' '),
);

/**
 * Words a line opens on that name nobody, whatever the dossiers capitalise (KI-979): function words, ordinals, words
 * of time and place, greetings, and three adjectives every line may need. Adjectives that are surnames too (Long,
 * Best, Young, Small, Little, Will) are not here: they are free only where the dossiers write them in lower case.
 */
const PLAIN_OPENERS = new Set(
  [
    'there here where when while whenever wherever why how what which who whom whose whoever whatever whichever',
    'then now not never nothing none neither nor nowhere once after before since until unless although though because whether',
    'first second third fourth fifth last next another other either every enough such same only even just still yet also too very',
    'more less fewer easier harder worse again always often sometimes rarely seldom usually soon later earlier finally eventually suddenly',
    'today tonight tomorrow yesterday meanwhile instead however perhaps maybe apparently naturally obviously clearly somehow somewhere anything',
    'out off over under down back away around across through between behind beyond inside outside above below against among along without within despite during except',
    'did does has had have was were are can could should would must might let hello welcome thanks goodbye goodnight yes sorry',
    'new great old',
  ].flatMap((line) => line.split(' ')),
);

/** Endings of nouns for an idea or a state ("Bureaucracy won.", "Paperwork won."): no person (KI-979). */
const ABSTRACT_ENDING = /(?:tion|ness|ism|ship|work|cracy)$/;

/**
 * Does this word name nobody where a line opens on it (KI-979)? A number word, a word of the closed list, a negated
 * verb ("Don't ask."), or a common noun. A noun that is a person's name too (NAMES_TOO), and that the dossiers write
 * with a capital alone, is the person ("Law died poor.", "The captain: Hope.") unless what follows shows the thing
 * (AFTER_A_THING, a number: "Day one.").
 */
function namesNobody(word: string, next: string | undefined, names: ReadonlySet<string>): boolean {
  const lower = wordTokens(word)[0] ?? '';
  if (isNumberWord(lower) || PLAIN_OPENERS.has(lower) || /n['’]t$/iu.test(word)) return true;
  if (!COMMON_SUBJECTS.has(lower)) return false;
  if (!NAMES_TOO.has(lower) || !names.has(lower)) return true;
  const after = next ? (wordTokens(next)[0] ?? '') : '';
  return AFTER_A_THING.has(after) || isNumberWord(after) || /^\d/.test(after);
}

/**
 * The words of a sentence that open what follows a colon with a capital and name nobody (KI-979): "Tonight: Four true
 * stories.", "The lesson: Never trust a bird." Only a word that names nobody by itself, or one the claims also write in
 * lower case: a colon introduces a name just as often ("The buyer: Rembrandt."). A word that stands elsewhere in the
 * sentence with its capital too is not among them.
 */
function plainAfterColon(sentence: string, names: ReadonlySet<string>, lowerCase: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  const words = rawWords(sentence);
  for (const m of sentence.matchAll(/:\s+(\p{Lu}[\p{L}\p{N}'’-]*)/gu)) {
    const word = rawWords(m[1]!)[0]!;
    const at = words.indexOf(word, 1);
    if (at < 0 || words.indexOf(word, at + 1) > 0) continue;
    const lower = wordTokens(word)[0] ?? '';
    if (namesNobody(word, words[at + 1], names) || lowerCase.has(lower)) out.add(word);
  }
  return out;
}

/**
 * A sentence's first word when it is a name, for the sourcing check (sentences start with capitals anyway), in every
 * block, a presenter's FRAMING line included: a word the dossiers know as a name (`names`: openingNames); or one that
 * acts like a person — a person's verb follows it, in any tense ("Rembrandt bought", "Rembrandt walks in", "Vermeer
 * lost") — and is no word of the dossiers, no plural, no -ing form, no noun for an idea (ABSTRACT_ENDING). What names
 * nobody is asked first (namesNobody), so a presenter's line may open on "Greed won.", "First, the bad news." or
 * "Police were called." but not on "Rembrandt bought a bulb in a tavern." Calendar words, pronouns and the known words
 * (the presenter's own among them) are never names (the shared check decides that, reading the word as it reads one
 * inside a sentence).
 */
function firstWordName(sentence: string, known: ReadonlySet<string>, names: ReadonlySet<string>, dossier: { has(word: string): boolean }): string | null {
  const words = rawWords(sentence);
  const first = words[0];
  const lower = first ? wordTokens(first)[0] : undefined;
  if (!first || !lower || !/^\p{Lu}/u.test(first) || namesNobody(first, words[1], names)) return null;
  if (!unknownProperNouns(`and ${sentence}`, known).includes(first)) return null;
  if (names.has(lower)) return first;
  if (dossier.has(lower) || /(?:s|ing)$/.test(lower) || ABSTRACT_ENDING.test(lower)) return null;
  // A person's verb in any tense; the shared check's reading of a first word (a present-tense person verb) included.
  return actsLikePerson(words[1]?.toLowerCase()) || unknownProperNouns(sentence, known).includes(first) ? first : null;
}

/**
 * Each block's class fits its claims: a DOCUMENTED or UNCERTAIN block cites the claims it states, DOCUMENTED rests on
 * ESTABLISHED claims only, and a FRAMING block (the presenter's own line) cites none.
 */
export function checkCitations(s: FrameCheckSection, evidence?: FrameEvidence): FrameFinding[] {
  return s.blocks.flatMap((b, i) => {
    const ref = refOf(s, b, i);
    if (b.infoClass === 'FRAMING') {
      return b.claimKeys.length ? [finding('CLASS', 'PROBLEM', s, ref, `${where(s)}, block ${ref}: a FRAMING block cites ${b.claimKeys.join(', ')}: framing states no facts (make it DOCUMENTED or UNCERTAIN, worded as its claims' verdicts allow, or cut the facts)`, b.claimKeys.length)] : [];
    }
    if (!b.claimKeys.length) return [finding('UNCITED', 'PROBLEM', s, ref, `${where(s)}, block ${ref}: a ${b.infoClass} block cites no claim: cite the claims it states, or make it a FRAMING line without facts`)];
    if (b.infoClass !== 'DOCUMENTED' || !evidence) return [];
    const weaker = b.claimKeys.flatMap((k) => {
      const verdict = evidence.claim(k)?.verdict;
      return verdict && verdict !== 'ESTABLISHED' ? [`${k} (${verdict})`] : [];
    });
    return weaker.length ? [finding('CLASS', 'PROBLEM', s, ref, `${where(s)}, block ${ref}: DOCUMENTED, but cites ${weaker.join(', ')}: say it as its verdict allows, as UNCERTAIN`, weaker.length)] : [];
  });
}

/**
 * The words keep to the evidence (SAY_WHAT.md §5), in every block, FRAMING included: each claim that is not ESTABLISHED
 * worded as its verdict requires (the script rules' WORDING: PROBABLE hedged, DISPUTED contested, UNVERIFIED
 * unconfirmed, MYTH told as the story people tell, and only in an UNCERTAIN block), and a doubt in everyday words said of
 * that claim, as in a story (doubtTold, KI-997: "Nobody can prove that Vinter did it." excuses nothing else); every
 * quotation a verified quotation of a cited claim (or the presenter's own words); and no thought, feeling or motive
 * given to anyone the sources do not record (the script rules' inventedInteriority: the channel invents none). The
 * presenter (`presenter`: their names) speaks for themself: "Professor Quill thinks you will love this one." invents
 * nobody's thought.
 */
export function checkWording(s: FrameCheckSection, evidence: FrameEvidence, ownWords: readonly string[] = [], presenter: readonly string[] = []): FrameFinding[] {
  const names = evidenceNames(evidence);
  const host = new Set(presenter.flatMap((n) => wordTokens(n)));
  return s.blocks.flatMap((b, i) => {
    const ref = refOf(s, b, i);
    const at = `${where(s)}, block ${ref}`;
    const out: FrameFinding[] = [];
    for (const k of b.claimKeys) {
      const verdict = evidence.claim(k)?.verdict;
      const rule = verdict ? WORDING[verdict] : undefined;
      if (!rule) continue;
      const mythOutside = verdict === 'MYTH' && b.infoClass !== 'UNCERTAIN';
      if (!mythOutside && doubtTold(b.text, k, b.claimKeys, evidence)) continue;
      const why = mythOutside
        ? ` (and a myth is told in an UNCERTAIN block, not ${b.infoClass})`
        : rule.pattern.test(b.text)
          ? DOUBT_ELSEWHERE
          : '';
      out.push(finding('WORDING', 'PROBLEM', s, ref, `${at}: ${k} ${rule.what}${why}`));
    }
    for (const q of looseQuotes(b.text, b.claimKeys, evidence, ownWords)) {
      out.push(finding('QUOTE', 'PROBLEM', s, ref, `${at}: "${clip(q, 90)}" is in quotation marks but is not a verified quotation of the claims the block cites: quote the record word for word, attributed, or say it without quotation marks`));
    }
    for (const invented of inventedInteriorities(b.text, subjectsOf(b.text, names).filter((w) => !host.has(w)))) {
      out.push(finding('INTERIORITY', 'PROBLEM', s, ref, `${at}: "${clip(invented, 90)}" gives someone a thought, feeling or motive no source records: say what the record shows, or that nobody knows`));
    }
    return out;
  });
}

/** What a text puts in quotation marks that is neither a verified quotation of these claims nor the presenter's. */
function looseQuotes(
  text: string,
  keys: readonly string[],
  evidence: FrameEvidence,
  ownWords: readonly string[],
): string[] {
  const allowed = [...keys.flatMap((k) => evidence.verifiedQuotes(k)), ...ownWords];
  return quotedPassages(text).filter((q) => !allowed.some((x) => quoteFoundIn(q, x)));
}

/** The people (and places) a block names, as the interiority rule reads its subjects: capitalised words inside a sentence, and a known name opening one. */
function subjectsOf(text: string, names: ReadonlySet<string>): string[] {
  return unique(
    sentences(text).flatMap((sentence) =>
      rawWords(sentence).flatMap((w, i) => {
        const lower = wordTokens(w)[0];
        if (!lower || lower.length < 3 || !/^\p{Lu}/u.test(w) || isNumberWord(lower) || MONTH_NAMES.includes(lower)) return [];
        return i > 0 || names.has(lower) ? [lower] : [];
      }),
    ),
  );
}

// ── Hello, the tagline and goodbye (KI-999) ──────────────────────────────────

const GREETING = /(?<!\p{L})(?:hello|hi|hey|welcome|greetings|good (?:morning|afternoon|evening|day))(?!\p{L})/iu;
const GOODBYE = /(?<!\p{L})(?:good ?bye|good ?night|farewell|see you|until next time)(?!\p{L})/iu;
/** The words an aside inside the tagline may have: "That, believe it or not, actually happened." */
const TAGLINE_ASIDE = 5;
/** What sets an aside off from the words around it, or ends a sentence. */
const SET_OFF = /[,;:.!?…()—–]|\s-\s/u;

/**
 * Whether a part says the tagline: its words in order and side by side, over one sentence or more ("That. Actually
 * happened."). Other words stand between two of them only as an aside, set off on both sides: a tagline of everyday
 * words is otherwise found in the opposite ("stories that nobody thinks actually happened").
 */
function saysTagline(text: string, tagline: string): boolean {
  const wordsOf = (x: string) =>
    [...x.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
      word: wordTokens(m[0]).join(''),
      at: m.index,
      end: m.index + m[0].length,
    }));
  const said = wordsOf(text);
  const asked = wordsOf(tagline).map((w) => w.word);
  /** Nothing between word i and word j but an aside. */
  const joined = (i: number, j: number) =>
    j === i + 1 || [i, j - 1].every((k) => SET_OFF.test(text.slice(said[k]!.end, said[k + 1]!.at)));
  const from = (i: number, next: number): boolean =>
    next === asked.length ||
    said
      .slice(i + 1, i + TAGLINE_ASIDE + 2)
      .some((w, k) => w.word === asked[next] && joined(i, i + 1 + k) && from(i + 1 + k, next + 1));
  return said.some((w, i) => w.word === asked[0] && from(i, 1));
}

/**
 * The words of its own the channel asks its presenter to say (KI-999): the tagline in the introduction and in the
 * conclusion, which the prompt asks for in both, is a problem when it is missing, so the one repair can put it back.
 * No hello in the introduction, and a goodbye before the conclusion's last two blocks, are warnings: a greeting has
 * more forms than any list. Until now nothing noticed any of the three before the presenter had been recorded.
 */
export function checkHostLines(sections: readonly FrameCheckSection[], tagline: string): FrameFinding[] {
  const spoken = (s: FrameCheckSection) => s.blocks.map((b) => b.text).join(' ');
  if (!wordTokens(tagline).length) return [];
  return sections.flatMap((s) => {
    if (!s.blocks.length || (s.key !== 'INTRO' && s.key !== 'CONCLUSION')) return [];
    const out: FrameFinding[] = [];
    const intro = s.key === 'INTRO';
    if (!saysTagline(spoken(s), tagline)) {
      const missing = `it does not say the channel's tagline ("${tagline}")`;
      const put = intro ? 'say it after the hello' : 'say it in the sign-off';
      out.push(finding('HOST_LINES', 'PROBLEM', s, null, `${where(s)}: ${missing}: ${put}, word for word`));
    }
    if (intro && !GREETING.test(spoken(s))) {
      out.push(finding('HOST_LINES', 'WARNING', s, null, `${where(s)}: the presenter does not say hello`));
    }
    const goodbye = (b: FrameCheckBlock) => b.infoClass === 'FRAMING' && GOODBYE.test(b.text);
    const early = intro ? -1 : s.blocks.slice(0, -2).findIndex(goodbye);
    if (early >= 0) {
      const ref = refOf(s, s.blocks[early]!, early);
      const detail = `${where(s)}, block ${ref}: says goodbye before the last thought: keep the goodbye for the end`;
      out.push(finding('HOST_LINES', 'WARNING', s, ref, detail));
    }
    return out;
  });
}

// ── The ask to subscribe (SW-055) ────────────────────────────────────────────

/**
 * A sentence that asks the viewer to subscribe: it says "subscribe" or "subscribing" (never "subscribers",
 * "subscription" or "subscribed", which a story may name).
 */
const SUBSCRIBE = /\bsubscrib(?:e|ing)\b/i;
/** The ask is one short sentence: longer is a warning (a pitch, not an ask). */
export const SUBSCRIBE_ASK_MAX_WORDS = 16;
/** The words the ask adds to its part's aim (never past the part's maximum). */
export const SUBSCRIBE_ASK_AIM_WORDS = 10;

/**
 * The part that opens with the episode's one ask to subscribe (SW-055): the transition after the first story, where
 * the channel asks after it ('after-first-story'); null where it asks nothing (or the episode has no transition).
 */
export function subscribeAskPart(parts: readonly { key: string; role: string }[], ask: SubscribeAsk | null): string | null {
  return ask === 'after-first-story' ? (parts.find((p) => p.role === 'TRANSITION')?.key ?? null) : null;
}

/** The asking part's aim (SW-055): its aim and the ask's words, never past its maximum (its planned length holds). */
export const askAim = (words: { max: number }, aim: number): number => Math.min(words.max, aim + SUBSCRIBE_ASK_AIM_WORDS);

/**
 * The episode's one ask to subscribe (SW-055): the part that asks (the transition after the first story) says it in
 * exactly one sentence, in a FRAMING block that cites no claim, ahead of the bridge to the next story; no other
 * part asks. A missing, repeated or misplaced ask, or one in a block that states facts, is a problem; an ask longer than
 * SUBSCRIBE_ASK_MAX_WORDS words, or in the part's last block (where the turn into the next story goes), is a warning.
 * Outside the asking part only the presenter's own lines are read (a block that cites a claim is the record: a story's
 * own "subscribe" is no ask).
 */
export function checkSubscribeAsk(sections: readonly FrameCheckSection[], key: string): FrameFinding[] {
  const out: FrameFinding[] = [];
  const at = sections.find((s) => s.key === key);
  for (const s of sections) {
    s.blocks.forEach((b, i) => {
      if (s.key !== key && b.claimKeys.length) return;
      const asks = sentences(b.text).filter((t) => SUBSCRIBE.test(t));
      if (!asks.length) return;
      const ref = refOf(s, b, i);
      if (s.key !== key) {
        out.push(finding('SUBSCRIBE', 'PROBLEM', s, ref, `${where(s)}, block ${ref}: only ${key} asks the viewer to subscribe, once: take "${clip(asks[0]!, 80)}" out of here`));
        return;
      }
      if (b.infoClass !== 'FRAMING' || b.claimKeys.length) out.push(finding('SUBSCRIBE', 'PROBLEM', s, ref, `${where(s)}, block ${ref}: the ask to subscribe is the presenter's own line: a FRAMING block of its own that cites no claim, ahead of the bridge`));
      for (const a of asks) {
        const n = spokenWordCount(a);
        if (n > SUBSCRIBE_ASK_MAX_WORDS) out.push(finding('SUBSCRIBE', 'WARNING', s, ref, `${where(s)}, block ${ref}: the ask to subscribe runs ${n} words: one short sentence of at most ${SUBSCRIBE_ASK_MAX_WORDS}`));
      }
      if (s.blocks.length > 1 && i === s.blocks.length - 1) out.push(finding('SUBSCRIBE', 'WARNING', s, ref, `${where(s)}, block ${ref}: the ask to subscribe comes first; the part ends on the turn into the next story`));
    });
  }
  const said = at ? at.blocks.reduce((n, b) => n + sentences(b.text).filter((t) => SUBSCRIBE.test(t)).length, 0) : 0;
  const s = at ?? { seq: 0, key, blocks: [] };
  if (at && said === 0) out.push(finding('SUBSCRIBE', 'PROBLEM', s, null, `${where(s)}: it opens with the episode's one ask to subscribe, which it does not say: one short FRAMING sentence that says "subscribe" (at most ${SUBSCRIBE_ASK_MAX_WORDS} words), ahead of the bridge`));
  if (said > 1) out.push(finding('SUBSCRIBE', 'PROBLEM', s, null, `${where(s)}: it asks the viewer to subscribe ${said} times: ask once`, said));
  return out;
}

// ── The house voice of the presenter's parts (KI-898) ────────────────────────
// A story's narration is read by coded checks for stock phrases and machine-writing habits (rules.ts AI_PHRASES,
// editorial.ts AI_PATTERN). The presenter's parts, which hold the upload's first seconds and every bridge, were held
// to the same voice by the writer's prompt and the Judge alone. The same functions of the writing engine read them
// here. What they find is a WARNING, never a PROBLEM: it is reported, it rides along with a repair that already runs
// for a problem, and it never starts a repair or stops approval by itself.

/** A quotation in a text, as the writing engine masks one. */
const QUOTATION = /["“][^"”]*["”]/gu;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A phrase as a pattern on spoken text: typographic apostrophes and any white space between its words. */
const phrasePattern = (phrase: string) => escapeRe(phrase).replace(/'/g, "['‘’]").replace(/\s+/g, '\\s+');
/** Each banned bridge (the writer's prompt and this check share the list) as a pattern: whole words, any case. */
const BRIDGES = BANNED_BRIDGES.map((phrase) => ({ phrase, re: new RegExp(`(?<![\\p{L}\\p{N}])${phrasePattern(phrase)}(?![\\p{L}\\p{N}])`, 'iu') }));

/**
 * The presenter's own words as one pattern, longest first, each with the closing punctuation it is written with where
 * the text has it too ("Say What?" is a name, not a question). Null: there are none.
 */
function ownWordsPattern(ownWords: readonly string[]): RegExp | null {
  const alternatives = unique(ownWords.map((w) => clean(w)))
    .filter((w) => !/["“”]/u.test(w))
    .sort((a, b) => b.length - a.length)
    .flatMap((w) => {
      const core = w.replace(/[\s.!?…,;:]+$/u, '');
      const closing = w.slice(core.length).trim();
      return /[\p{L}\p{N}]/u.test(core) ? [`${phrasePattern(core)}(?![\\p{L}\\p{N}])${closing ? `(?:${escapeRe(closing)})?` : ''}`] : [];
    });
  return alternatives.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})`, 'giu') : null;
}

/**
 * A text with the presenter's own words put in quotation marks (outside the quotations it already has), so the
 * writing engine reads them as it reads a quotation: words the writer did not choose and no rewrite may change. A
 * tagline or a title that happens to hold a stock phrase is then no finding, on any channel (KI-898).
 */
function ownWordsQuoted(text: string, own: RegExp | null): string {
  if (!own) return text;
  const quote = (s: string) => s.replace(own, (m) => `"${m}"`);
  let out = '';
  let at = 0;
  for (const q of text.matchAll(QUOTATION)) {
    out += quote(text.slice(at, q.index)) + q[0];
    at = q.index + q[0].length;
  }
  return out + quote(text.slice(at));
}

/** The parts that bridge two stories (the transitions): a story has played before them and one plays after. */
function bridgeParts(rules: Pick<FrameRules, 'parts' | 'storyCount'>): Set<string> {
  const stories = rules.storyCount ?? Math.max(0, ...rules.parts.map((p) => p.ahead.length));
  return new Set(rules.parts.filter((p) => p.ahead.length > 0 && p.ahead.length < stories).map((p) => p.key));
}

/**
 * The house voice of the presenter's parts (KI-898), read by the checks a story's narration gets: the writing
 * engine's stock phrases and machine-writing patterns (aiSignals, with the stories' own thresholds: a pattern that is
 * fine once warns only when it piles up over the parts together), and, in a transition (`bridges`: the keys of the
 * parts between two stories), the bridges the writer's prompt bans (BANNED_BRIDGES). Phrase lists and heuristics,
 * stated as such: they find the common cases. Each finding is a WARNING with the block it is in.
 *
 * The presenter's own words (`ownWords`: the channel's name and tagline, the presenter's names, the episode's theme and
 * logline, the stories' titles) are read as quotations are, never as the writer's phrasing. Two of a story's rules are
 * not the presenter's and are left out: what the picture shows (the presenter is the picture), and how many questions
 * are asked (a cold open teases by asking; two questions in a row are still found).
 */
export function checkHouseVoice(sections: readonly FrameCheckSection[], o: { ownWords?: readonly string[]; bridges?: ReadonlySet<string> } = {}): FrameFinding[] {
  const own = ownWordsPattern(o.ownWords ?? []);
  const placed = sections.flatMap((s) => s.blocks.map((b, i) => ({ s, b, ref: refOf(s, b, i), text: ownWordsQuoted(b.text, own) })));
  // The engine knows a block by its place in this list, never by the key it shows: a finding stays its own block's even
  // where two blocks show one key (a saved key beside a block numbered from its place).
  const blocks: NarrationBlock[] = placed.map((x, n) => ({ key: String(n), section: x.s.seq, text: x.text, infoClass: x.b.infoClass, speakerId: null, claimKeys: x.b.claimKeys }));
  // Thresholds against the diagnostics' own word count, as a story's editorial findings take them (editorial.ts).
  const all = aiSignals(blocks);
  const signals = actionable(all, summarise(blocks, all).words);
  return placed.flatMap(({ s, ref, text }, n) => {
    const at = `${where(s)}, block ${ref}`;
    const mine = signals.filter((x) => x.ref === String(n));
    const stock = unique(mine.filter((x) => x.pattern === 'stock_phrase').map((x) => x.excerpt));
    const patterns = unique(mine.filter((x) => x.pattern !== 'stock_phrase' && x.pattern !== 'visual_description' && !(x.pattern === 'rhetorical_question' && x.kind === 'DENSITY')).map((x) => x.pattern));
    const said = maskQuotes(text);
    const bridges = o.bridges?.has(s.key) ? BRIDGES.filter((x) => x.re.test(said)).map((x) => x.phrase) : [];
    const out: FrameFinding[] = [];
    if (stock.length) out.push(finding('HOUSE_VOICE', 'WARNING', s, ref, `${at}: ${quoted(stock)} ${stock.length > 1 ? 'are stock phrases' : 'is a stock phrase'}: say it in the presenter's own plain words, or cut it`));
    // "Reads as": the list is literal, so an innocent use ("the sun was coming up") is found too. The repair and the
    // Judge read this line, and it must not tell them as a fact what only the phrase suggests (KI-898).
    if (bridges.length) out.push(finding('HOUSE_VOICE', 'WARNING', s, ref, `${at}: ${quoted(bridges)} read${bridges.length > 1 ? '' : 's'} as announcing the next story instead of bridging to it: carry the last story's payoff to the question the next one answers, and cut any announcement`));
    if (patterns.length) out.push(finding('HOUSE_VOICE', 'WARNING', s, ref, `${at}: reads as machine-written (${patterns.map((p) => AI_PATTERN_LABELS[p]).join(', ')}): say it plainly, the facts carry the drama`));
    return out;
  });
}

// ── A transition that says a story's own line (KI-979) ───────────────────────
// One voice ends a story, bridges and opens the next, so a transition that says the line on either side of it again is
// heard twice within seconds. The writer is told not to; this reads what was written. A WARNING, never a PROBLEM: two
// texts about one event share words by right, and code cannot tell a repeat from a fact said once more on purpose.

/** So many words in a row that a transition shares with a story's block are the story's line said again. */
const ECHO_RUN_WORDS = 6;
/** So large a share of a sentence's content words, all in one block of the story, is the same line in other words. */
const ECHO_CONTENT_SHARE = 0.7;
/** A sentence with fewer content words than this is too short to compare by them. */
const ECHO_MIN_CONTENT_WORDS = 4;
/** Words that carry no content, besides PLAIN_OPENERS: pronouns, prepositions and forms of be, have, do and will. */
const LINKING_WORDS = new Set('that this these those with from into onto they them their theirs your yours mine ours been being having doing will shall each both many most some than about upon until'.split(' '));

/** The words of a line that carry its content: numbers, and words of four letters or more but for function words. */
const contentWords = (text: string) => unique(wordTokens(text).filter((w) => /^\d/.test(w) || (w.length >= 4 && !PLAIN_OPENERS.has(w) && !LINKING_WORDS.has(w))));

/** The first run of ECHO_RUN_WORDS or more words, as long as it goes, that `line` shares with `other`; null: none. */
function sharedRun(line: string, other: string): string | null {
  const a = wordTokens(line);
  const hay = ` ${wordTokens(other).join(' ')} `;
  const shared = (from: number, to: number) => hay.includes(` ${a.slice(from, to).join(' ')} `);
  for (let i = 0; i + ECHO_RUN_WORDS <= a.length; i++) {
    if (!shared(i, i + ECHO_RUN_WORDS)) continue;
    let end = i + ECHO_RUN_WORDS;
    while (end < a.length && shared(i, end + 1)) end += 1;
    return a.slice(i, end).join(' ');
  }
  return null;
}

/**
 * A transition's block that says again how the story before it ends or how the story after it begins (KI-979): a run of
 * six words or more, or a sentence most of whose content words stand together in one of the story's last two or first
 * two blocks. `around` is the two stories it bridges; the presenter's own words (a story's title, the theme) are no
 * echo. One WARNING for each block and story.
 */
export function checkEcho(s: FrameCheckSection, around: { before: StoryEdges; after: StoryEdges }, ownWords: readonly string[] = []): FrameFinding[] {
  const own = ownWordsPattern(ownWords);
  const sides = [
    { lines: around.before.last, told: `says again how ${around.before.key} ends, which the viewer has just heard: carry its thought on in other words` },
    { lines: around.after.first, told: `says how ${around.after.key} begins, which the viewer is about to hear: end on the question or turn that line answers` },
  ];
  return s.blocks.flatMap((b, i) => {
    const ref = refOf(s, b, i);
    // The presenter's own words are cut out as a line break is: no run of words goes through them.
    const pieces = (own ? b.text.replace(own, '\n') : b.text).split('\n');
    return sides.flatMap(({ lines, told }) => {
      const run = pieces.flatMap((x) => lines.map((l) => sharedRun(x, l))).find((x) => x !== null);
      const same = pieces.flatMap((x) => sentences(x)).find((x) => {
        const mine = contentWords(x);
        return mine.length >= ECHO_MIN_CONTENT_WORDS && lines.some((l) => mine.filter((w) => contentWords(l).includes(w)).length >= mine.length * ECHO_CONTENT_SHARE);
      });
      const said = run ?? same;
      return said ? [finding('ECHO', 'WARNING', s, ref, `${where(s)}, block ${ref}: "${clip(said, 90)}" ${told}`)] : [];
    });
  });
}

/** The two stories a transition bridges, as they sound where it stands (null: another part, or edges not known). */
function bridged(rules: Pick<FrameRules, 'around'>, ahead: readonly string[]): { before: StoryEdges; after: StoryEdges } | null {
  const at = rules.around?.findIndex((x) => x.key === ahead[0]) ?? -1;
  return at > 0 ? { before: rules.around![at - 1]!, after: rules.around![at]! } : null;
}

/** The warnings a repair is told when it runs anyway: how a line sounds (KI-898), and a line said twice (KI-979). */
const RIDE_ALONG: ReadonlySet<FrameCheckKind> = new Set<FrameCheckKind>(['HOUSE_VOICE', 'ECHO']);

/**
 * The warnings a repair is told besides its problems (RIDE_ALONG; KI-898): those of the parts it is already mending
 * (a part the run writes that has a problem), so the one paid call it makes anyway fixes both. With no problem there
 * is no repair and nothing to tell: a warning never starts one. A part without a problem keeps the writer's version
 * whatever the repair returns for it (keepRepair), so its warnings are not sent.
 */
export function houseVoiceForRepair(found: readonly FrameFinding[], problems: readonly FrameFinding[], write: ReadonlySet<number>): FrameFinding[] {
  const mending = new Set(problems.flatMap((p) => (p.section !== null && write.has(p.section) ? [p.section] : [])));
  return found.filter((f) => RIDE_ALONG.has(f.kind) && f.section !== null && mending.has(f.section));
}

/**
 * Every part asked for is written exactly once, and nothing outside the running order is. `order` is every part key of
 * the running order (default: the parts asked for); a part of the order that was not asked for is ignored.
 */
export function checkParts(written: readonly string[], expected: readonly { seq: number; key: string }[], order: readonly string[] = expected.map((p) => p.key)): FrameFinding[] {
  const out: FrameFinding[] = [];
  const keys = new Set(order);
  for (const p of expected) {
    const n = written.filter((k) => k === p.key).length;
    const s = { seq: p.seq, key: p.key, blocks: [] };
    if (n === 0) out.push(finding('PARTS', 'PROBLEM', s, null, `${where(s)} is missing: write it`));
    if (n > 1) out.push(finding('PARTS', 'PROBLEM', s, null, `${where(s)} is written ${n} times: write it once`));
  }
  for (const k of new Set(written.filter((x) => !keys.has(x)))) out.push(finding('PARTS', 'PROBLEM', null, null, `"${k}" is not a part of the running order (${order.join(', ')})`));
  return out;
}

/**
 * Every check of a frame script: the parts written, their budgets, their claims, the spoiler rule, framing and
 * sourcing, and, as warnings only, a transition's echo (KI-979) and the house voice (KI-898).
 */
export function validateFrame(sections: readonly FrameCheckSection[], rules: FrameRules): FrameFinding[] {
  const out: FrameFinding[] = [];
  const bridges = bridgeParts(rules);
  for (const part of rules.parts) {
    const s = sections.find((x) => x.seq === part.seq);
    if (!s) continue;
    // A title flash runs as long as its title: no word budget, the title exactly.
    const flash = rules.opening && part.key === 'COLD_OPEN';
    const words = flash ? null : checkWordBudget(s, part.words, part.aim);
    if (words) out.push(words);
    out.push(...checkClaimKeys(s, rules.resolvable), ...checkSpoilers(s, rules.payoff, part.ahead, bridges.has(part.key) ? rules.openers : undefined), ...checkFramingFigures(s, rules.ownWords, rules.storyCount), ...checkCitations(s, rules.evidence));
    if (rules.evidence) out.push(...checkSourcing(s, rules.evidence, rules.ownWords, rules.storyCount), ...checkWording(s, rules.evidence, rules.ownWords, rules.presenter));
    out.push(...openingChecks(s, part.key, rules));
    const around = bridges.has(part.key) ? bridged(rules, part.ahead) : null;
    if (around) out.push(...checkEcho(s, around, rules.ownWords));
  }
  if (rules.subscribeAsk) out.push(...checkSubscribeAsk(sections, rules.subscribeAsk.key));
  if (rules.tagline) out.push(...checkHostLines(sections, rules.tagline));
  // The house voice (KI-898), over the parts together: never a title flash, which code writes from the title.
  const spoken = rules.parts.filter((p) => !(rules.opening && p.key === 'COLD_OPEN')).flatMap((p) => sections.find((x) => x.seq === p.seq) ?? []);
  out.push(...checkHouseVoice(spoken, { ownWords: rules.ownWords, bridges }));
  return out;
}

/** An episode that opens on its title (SW-033): its COLD_OPEN is the title exactly, and its INTRO spoils no story. */
function openingChecks(s: FrameCheckSection, key: string, rules: Pick<FrameRules, 'opening' | 'storyCount'>): FrameFinding[] {
  if (!rules.opening) return [];
  if (key === 'COLD_OPEN') return checkTitleFlash(s, rules.opening.title);
  if (key === 'INTRO') return checkIntroSpoilers(s, rules.opening.specifics, rules.storyCount);
  return [];
}

/** The claim sets a version's `content.episode` records, prefixed as the frame's blocks cite them. */
export function rulesFromMeta(meta: EpisodeScriptMeta): FrameRules {
  return {
    parts: meta.parts.map((p) => ({
      seq: p.seq,
      key: p.key,
      words: p.words,
      ...(p.aim === undefined ? {} : { aim: p.aim }),
      ahead: p.ahead,
    })),
    resolvable: new Set(meta.stories.flatMap((s) => s.cited.map((k) => `${s.key}:${k}`))),
    payoff: new Set(meta.stories.flatMap((s) => s.payoff.map((k) => `${s.key}:${k}`))),
    openers: new Set(meta.stories.flatMap((s) => (s.openers ?? []).map((k) => `${s.key}:${k}`))),
    ownWords: meta.ownWords,
    storyCount: meta.stories.length,
    ...(meta.opening ? { opening: { title: meta.opening.title, specifics: meta.opening.specifics } } : {}),
    ...(meta.subscribeAsk ? { subscribeAsk: { key: meta.subscribeAsk.key } } : {}),
    ...(meta.tagline ? { tagline: meta.tagline } : {}),
  };
}

/**
 * The SCRIPT gate's code pre-checks for a frame script (§7.4), run on a saved version: a word budget missed by more
 * than 15%, an unresolved claim key, a payoff before its story, a FRAMING block with a figure, and a part no fact
 * check has covered (fail closed: the version's `unchecked`); for an episode that opens on its title (SW-033), a cold
 * open that is not the title exactly and an INTRO that names a story's people, places, dates or figures; for a version
 * that keeps its channel's tagline (KI-999), an introduction or a conclusion without it. Each is a problem with the
 * section it concerns, so a send-back names the section to rewrite; none needs a model call.
 */
export function framePrechecks(meta: EpisodeScriptMeta, sections: readonly FrameCheckSection[]): FrameFinding[] {
  const rules = rulesFromMeta(meta);
  const bridges = bridgeParts(rules);
  const out: FrameFinding[] = [];
  for (const part of rules.parts) {
    const s = sections.find((x) => x.seq === part.seq) ?? { seq: part.seq, key: part.key, blocks: [] };
    const words = rules.opening && part.key === 'COLD_OPEN' ? null : checkWordBudget(s, part.words, part.aim);
    if (words?.severity === 'PROBLEM') out.push(words);
    out.push(...checkClaimKeys(s, rules.resolvable), ...checkSpoilers(s, rules.payoff, part.ahead, bridges.has(part.key) ? rules.openers : undefined), ...checkFramingFigures(s, rules.ownWords, rules.storyCount), ...openingChecks(s, part.key, rules));
  }
  if (rules.subscribeAsk) out.push(...checkSubscribeAsk(sections, rules.subscribeAsk.key).filter((f) => f.severity === 'PROBLEM'));
  if (rules.tagline) out.push(...checkHostLines(sections, rules.tagline).filter((f) => f.severity === 'PROBLEM'));
  for (const seq of meta.unchecked ?? []) {
    const s = { seq, key: meta.parts.find((p) => p.seq === seq)?.key ?? '?', blocks: [] };
    out.push(finding('UNCHECKED', 'PROBLEM', s, null, `${where(s)}: no fact check that answered has covered it: ${AWAITS_FACT_CHECK}`));
  }
  return out;
}

const PAYOFF_VERDICTS: ReadonlySet<ClaimVerdict> = new Set(['ESTABLISHED', 'PROBABLE']);

/** The parts of a voice assembly's timeline entry (NarrationTimelineEntry) the payoff rule reads. */
const TimelineTiming = z.looseObject({
  scriptBlock: z.looseObject({ key: z.string() }),
  endMs: z.number(),
  words: z.array(z.looseObject({ startMs: z.number() })).default([]),
});
export type TimelineTiming = z.infer<typeof TimelineTiming>;

/**
 * A story's payoff blocks: those spoken in the last 20% of its measured narration (a word starting at or after the
 * cutoff; an entry without word timings: one ending after it). Returns the block keys.
 */
export function payoffBlockKeys(timeline: readonly TimelineTiming[], totalMs: number): Set<string> {
  const cutoff = totalMs * (1 - PAYOFF_SHARE);
  return new Set(timeline.filter((e) => (e.words.length ? e.words.some((w) => w.startMs >= cutoff) : e.endMs > cutoff)).map((e) => e.scriptBlock.key));
}

/** Without a measured narration: the blocks ending after 80% of the script's estimated duration. */
export function estimatedPayoffBlockKeys(blocks: readonly { key: string; estimatedDurationSec: number }[]): Set<string> {
  const total = blocks.reduce((n, b) => n + b.estimatedDurationSec, 0);
  const cutoff = total * (1 - PAYOFF_SHARE);
  let at = 0;
  const out = new Set<string>();
  for (const b of blocks) {
    at += b.estimatedDurationSec;
    if (at > cutoff) out.add(b.key);
  }
  return out;
}

/**
 * A story's claims as the frame may use them: its payoff claims (cited by a payoff block: never before the story plays), its
 * tease-able claims (cited elsewhere only, ESTABLISHED or PROBABLE), and the rest it cites.
 */
export function storyClaimSets(blocks: readonly { key: string; claimKeys: readonly string[] }[], payoffBlocks: ReadonlySet<string>, verdictOf: (key: string) => ClaimVerdict | undefined): { cited: string[]; payoff: string[]; teaseable: string[]; other: string[] } {
  const cited = [...new Set(blocks.flatMap((b) => b.claimKeys))];
  const payoff = new Set(blocks.filter((b) => payoffBlocks.has(b.key)).flatMap((b) => b.claimKeys));
  const teaseable = cited.filter((k) => !payoff.has(k) && PAYOFF_VERDICTS.has(verdictOf(k) ?? 'UNVERIFIED'));
  const tease = new Set(teaseable);
  return { cited, payoff: cited.filter((k) => payoff.has(k)), teaseable, other: cited.filter((k) => !payoff.has(k) && !tease.has(k)) };
}

// ── The frame's context (code) ───────────────────────────────────────────────

const PART_ROLES = ['COLD_OPEN', 'INTRO', 'TRANSITION', 'CONCLUSION'] as const;
type PartRole = (typeof PART_ROLES)[number];

export interface FramePart {
  seq: number;
  key: string;
  role: PartRole;
  seconds: { min: number; max: number };
  words: WordBudget;
  /** Where to aim: the target, or the low end when the stories ran long. */
  aim: number;
  /** A transition: the story before it and the story after it. */
  between: [string, string] | null;
  /** The stories that play after this part, in playback order: their payoff claims never appear in it. */
  ahead: string[];
  title: string;
  /** The part opens with the episode's one ask to subscribe (SW-055: the transition after the first story). */
  subscribeAsk?: boolean;
}

interface StoryBlockView {
  key: string;
  text: string;
  infoClass: string;
  claimKeys: string[];
}

export interface FrameStory {
  key: string;
  projectId: string;
  title: string;
  centralQuestion: string;
  coldOpen: { text: string; basis: string } | null;
  scriptId: string;
  scriptVersion: number;
  voiceAssemblyId: string | null;
  /** True: the payoff comes from the narration's word timings; false: from the script's estimate. */
  measured: boolean;
  /** The segment's length: its narration (measured, else the script's estimate) plus the member variant's fades. */
  seconds: number;
  hook: StoryBlockView[];
  ending: StoryBlockView[];
  /** The story's own claim keys ("C014"), in dossier order. */
  cited: string[];
  payoff: string[];
  teaseable: string[];
  other: string[];
  evidence: EvidenceBase;
  /** Every block of its approved script (the INTRO spoiler check's specifics are read from their words). */
  narration: StoryBlockView[];
}

export interface EpisodeFrameContext {
  episode: { id: string; theme: string; logline: string; whyItWorks: string; orderVersion: number };
  /** The running order's keys in playback order (COLD_OPEN, INTRO, S1, T1, …). */
  order: string[];
  parts: FramePart[];
  stories: FrameStory[];
  window: { minSec: number; maxSec: number };
  storiesSec: number;
  /** The parts' targets added up (seconds). */
  frameTargetSec: number;
  /** The stories ran long: the writer aims for the low end of every budget. */
  tight: boolean;
  channel: {
    name: string | null;
    tagline: string | null;
    promise: string | null;
    presenter: { castKey: string; name: string; aliases: string[] } | null;
    personality: string[];
    framing: string;
    delivery: string | null;
    guide: { id: string; version: number } | null;
  };
  style: ScriptStyleProfile;
  fictionDevices: FictionDevicePolicy;
  /** SW-039: 'spoken' where the channel draws no honesty labels (absent: 'tag'); its prompts then say the words are the only marking. */
  honestyLabels?: HonestyLabels;
  union: EvidenceBase;
  /**
   * How the episode opens (its format's COLD_OPEN style), and for a title flash (SW-033) the title it reads and each
   * story's specifics the INTRO never says; null for a teaser.
   */
  opening: OpeningStyle;
  flash: { title: string; specifics: StorySpecifics[] } | null;
  /** The part that asks the viewer to subscribe, once (SW-055: the channel's publishing.subscribeAsk); null or absent: none asks. */
  subscribeAsk?: { key: string } | null;
}

/** What a frame run checks its draft against, from its context (the parts of it the rules read). */
export interface FrameRulesContext {
  parts: readonly (Pick<FramePart, 'seq' | 'key' | 'words' | 'ahead'> & Partial<Pick<FramePart, 'aim'>>)[];
  /** The stories in playback order; `hook` and `ending` (absent: not looked at) are what the parts around them echo. */
  stories: readonly (Pick<FrameStory, 'key' | 'title' | 'cited' | 'payoff'> & Partial<Pick<FrameStory, 'hook' | 'ending'>>)[];
  union: FrameEvidence;
  episode: Pick<EpisodeFrameContext['episode'], 'theme' | 'logline'>;
  channel: Pick<EpisodeFrameContext['channel'], 'name' | 'tagline' | 'presenter'>;
  /** A title flash (SW-033); absent or null: a teaser. */
  flash?: EpisodeFrameContext['flash'];
  /** The part that asks the viewer to subscribe (SW-055); absent or null: none asks. */
  subscribeAsk?: EpisodeFrameContext['subscribeAsk'];
}

/**
 * The rules a frame run checks its draft against: each part's budget and the stories after it, the claims the stories'
 * approved scripts cite and their payoffs, the union evidence base, the presenter's names (the channel profile's
 * presenter and its aliases, who speaks for themself), and what the presenter may say without a claim: the channel's
 * and the presenter's names, the tagline, the episode's theme and logline, the stories' titles and their number.
 */
export function frameRulesOf(c: FrameRulesContext): FrameRules & { ownWords: string[]; presenter: string[] } {
  const presenter = unique([c.channel.presenter?.name, ...(c.channel.presenter?.aliases ?? [])].map((x) => clean(x)).filter(Boolean));
  const ownWords = unique([c.channel.name, c.channel.tagline, ...presenter, c.episode.theme, c.episode.logline, ...c.stories.map((s) => s.title)].map((x) => clean(x)).filter(Boolean));
  return {
    parts: c.parts.map((p) => {
      const aim = p.aim === undefined ? {} : { aim: p.aim };
      return { seq: p.seq, key: p.key, words: p.words, ...aim, ahead: p.ahead };
    }),
    resolvable: new Set(c.stories.flatMap((s) => s.cited.map((k) => `${s.key}:${k}`))),
    payoff: new Set(c.stories.flatMap((s) => s.payoff.map((k) => `${s.key}:${k}`))),
    openers: new Set(c.stories.flatMap((s) => openersOf(s).map((k) => `${s.key}:${k}`))),
    around: c.stories.map((s) => ({ key: s.key, first: (s.hook ?? []).map((b) => b.text), last: (s.ending ?? []).map((b) => b.text) })),
    evidence: c.union,
    ownWords,
    presenter,
    storyCount: c.stories.length,
    ...(c.flash ? { opening: { title: c.flash.title, specifics: c.flash.specifics } } : {}),
    ...(c.subscribeAsk ? { subscribeAsk: { key: c.subscribeAsk.key } } : {}),
    ...(clean(c.channel.tagline) ? { tagline: clean(c.channel.tagline) } : {}),
  };
}

/** The claims a story's first two blocks cite, its own keys in the order it cites them (KI-979). */
const openersOf = (s: Partial<Pick<FrameStory, 'hook'>>): string[] => unique((s.hook ?? []).flatMap((b) => b.claimKeys));

/** The architecture fields the context reads (the rest of a Story Engine 2.0 architecture is not needed here). */
const ArchitectureOpening = z.looseObject({ sequences: z.array(z.looseObject({ candidateIds: z.array(z.string()) })) });

const PART_TITLES: Record<Exclude<PartRole, 'TRANSITION'>, string> = { COLD_OPEN: 'Cold open', INTRO: 'Introduction', CONCLUSION: 'Conclusion' };
/** A title flash's section title (SW-033). */
const TITLE_FLASH_TITLE = 'Title flash';

function roleOf(role: string): PartRole | 'STORY' {
  if (role === 'STORY' || (PART_ROLES as readonly string[]).includes(role)) return role as PartRole | 'STORY';
  throw new NonRetryableError(`A running order segment has an unknown role ${role}`);
}

/** A schema's failures, each named by its field ("episode.settings.runtimeMinutes.min: …"), the first three of them. */
function fieldIssues(root: string, error: z.ZodError): string {
  const named = error.issues.slice(0, 3).map((i) => `${[root, ...i.path.map(String)].join('.')}: ${i.message}`);
  return `${named.join('; ')}${error.issues.length > 3 ? `; and ${error.issues.length - 3} more` : ''}`;
}

/** Build the writer's context from the episode, its running order and the stories' approved scripts, dossiers and narration. */
export async function buildFrameContext(db: Database, frameProjectId: string, ref: EpisodeFrameRef): Promise<EpisodeFrameContext> {
  const episode = await db.episode.findUnique({ where: { id: ref.episodeId }, include: { channel: { select: { name: true } } } });
  if (!episode) throw new NonRetryableError(`Episode ${ref.episodeId} does not exist`);
  if (episode.frameProjectId !== frameProjectId) throw new NonRetryableError(`This project is not the frame of episode ${episode.id}`);
  if (episode.orderVersion !== ref.orderVersion) throw new NonRetryableError(`Running order v${ref.orderVersion} is not the episode's current order (v${episode.orderVersion}): write the frame for the current order`);
  const segments = await db.episodeSegment.findMany({ where: { episodeId: episode.id, orderVersion: ref.orderVersion }, orderBy: { position: 'asc' } });
  if (!segments.length) throw new NonRetryableError(`Running order v${ref.orderVersion} of episode ${episode.id} has no segments`);

  const config = await resolveChannelConfig(db, frameProjectId);
  // The format and the runtime window the episode was pitched with (snapshotted in its settings): never a default.
  const settings = EpisodeSettings.safeParse(episode.settings);
  if (!settings.success) throw new NonRetryableError(`Episode ${episode.id} has invalid settings (${fieldIssues('episode.settings', settings.error)}): they are snapshotted when the episode is pitched, and its frame is written to them`);
  const { format, runtimeMinutes: windowMinutes } = settings.data;
  const storyCount = segments.filter((s) => s.role === 'STORY').length;
  if (storyCount < 2) throw new NonRetryableError(`Running order v${ref.orderVersion} has ${storyCount} stor${storyCount === 1 ? 'y' : 'ies'}: an episode bridges at least two`);

  const stories: FrameStory[] = [];
  for (const seg of segments.filter((s) => s.role === 'STORY')) {
    if (!seg.storyProjectId) throw new NonRetryableError(`Story ${seg.segmentKey} of running order v${ref.orderVersion} has no story project`);
    stories.push(await loadFrameStory(db, seg.segmentKey, seg.storyProjectId));
  }

  const connective = segments.filter((s) => roleOf(s.role) !== 'STORY');
  const storiesSec = round1(stories.reduce((n, s) => n + s.seconds, 0));
  const draftParts = connective.map((seg, i) => {
    const role = roleOf(seg.role) as PartRole;
    const planned = PlannedSec.safeParse(seg.plannedSec);
    const formatPart = format.parts.find((p) => p.part === role)?.seconds ?? null;
    const seconds = planned.success && planned.data.max > 0 ? planned.data : formatPart;
    if (!seconds) throw new NonRetryableError(`Part ${seg.segmentKey} has no planned length (neither its segment nor the format gives one)`);
    let between: [string, string] | null = null;
    if (role === 'TRANSITION') {
      const before = segments.filter((s) => s.role === 'STORY' && s.position < seg.position).at(-1);
      const after = segments.find((s) => s.role === 'STORY' && s.position > seg.position);
      if (!before || !after) throw new NonRetryableError(`Transition ${seg.segmentKey} is not between two stories in running order v${ref.orderVersion}`);
      between = [before.segmentKey, after.segmentKey];
    }
    const ahead = segments.filter((s) => s.role === 'STORY' && s.position > seg.position).map((s) => s.segmentKey);
    return { seq: i + 1, key: seg.segmentKey, role, seconds: { min: seconds.min, max: seconds.max }, words: wordBudget(seconds), between, ahead };
  });
  const frameTargetSec = round1(draftParts.reduce((n, p) => n + p.words.target / FRAME_WORDS_PER_SECOND, 0));
  const window = { minSec: windowMinutes.min * 60, maxSec: windowMinutes.max * 60 };
  const tight = storiesSec + frameTargetSec > window.maxSec;
  // How the episode opens: its format's (snapshotted with the episode), a title flash read from its theme (SW-033).
  const opening = openingStyleOf(format);
  // The episode's one ask to subscribe (SW-055), where its guide version asks: the transition after the first story,
  // whose aim grows by the ask's words (never past its maximum, so its planned length still holds).
  const askKey = subscribeAskPart(draftParts, subscribeAskOf(config.profile));
  const parts: FramePart[] = draftParts.map((p) => {
    const aim = tight ? lowEnd(p.words) : p.words.target;
    return {
      ...p,
      aim: p.key === askKey ? askAim(p.words, aim) : aim,
      title: p.between ? `${p.key} (${p.between[0]} → ${p.between[1]})` : opening === 'TITLE_FLASH' && p.role === 'COLD_OPEN' ? TITLE_FLASH_TITLE : PART_TITLES[p.role as Exclude<PartRole, 'TRANSITION'>],
      ...(p.key === askKey ? { subscribeAsk: true } : {}),
    };
  });

  const profile = config.profile;
  const channelName = config.channel?.name ?? episode.channel.name;
  let flash: EpisodeFrameContext['flash'] = null;
  if (opening === 'TITLE_FLASH') {
    const title = episodeTitleOf(episode.theme);
    if (!title) throw new NonRetryableError(`Episode ${episode.id} has no theme, so its title flash has no title to read: its theme is set when it is pitched`);
    // The presenter's own words are never a story's specific; the stories' titles and the logline are not among them.
    const presenterNames = profile.identity.presenter ? [profile.identity.presenter.name, ...profile.identity.presenter.aliases] : [];
    const own = [channelName, profile.identity.tagline ?? '', ...presenterNames, episode.theme, title];
    flash = { title, specifics: stories.map((s) => storySpecifics(s.key, s.narration.map((b) => b.text), own)) };
  }
  return {
    episode: { id: episode.id, theme: episode.theme, logline: episode.logline, whyItWorks: episode.whyItWorks, orderVersion: ref.orderVersion },
    order: segments.map((s) => s.segmentKey),
    parts,
    stories,
    window,
    storiesSec,
    frameTargetSec,
    tight,
    channel: {
      name: channelName,
      tagline: profile.identity.tagline,
      promise: profile.identity.promise,
      presenter: profile.identity.presenter ? { castKey: profile.identity.presenter.castKey, name: profile.identity.presenter.name, aliases: profile.identity.presenter.aliases } : null,
      personality: profile.identity.personality,
      framing: profile.narrative.framing,
      delivery: profile.voice.delivery,
      guide: config.guide ? { id: config.guide.id, version: config.guide.version } : null,
    },
    style: configScriptStyle(config),
    fictionDevices: profile.narrative.fictionDevices,
    honestyLabels: honestyLabelsOf(profile),
    union: EvidenceBase.union(stories.map((s) => ({ prefix: s.key, base: s.evidence }))),
    opening,
    flash,
    subscribeAsk: askKey ? { key: askKey } : null,
  };
}

/** One story of the order: its approved script, dossier, opening design and narration. */
async function loadFrameStory(db: Database, key: string, projectId: string): Promise<FrameStory> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { title: true } });
  if (!project) throw new NonRetryableError(`Story ${key}: project ${projectId} does not exist`);
  const approved = await db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
  if (!approved) throw new NonRetryableError(`Story ${key} (${project.title}) has no approved script`);
  const script = (await loadById(db, approved.id))!;
  const blocks = allBlocks(script.draft);
  if (!blocks.length) throw new NonRetryableError(`Story ${key}: script v${script.row.version} has no blocks`);

  const architecture = script.row.storyId ? await db.storyArchitecture.findUnique({ where: { id: script.row.storyId }, select: { dossierId: true, content: true } }) : null;
  let dossierId = architecture?.dossierId ?? null;
  if (!dossierId) {
    const claim = await db.scriptBlockClaim.findFirst({ where: { block: { scriptId: script.row.id } }, select: { claim: { select: { dossierId: true } } } });
    dossierId = claim?.claim.dossierId ?? null;
  }
  if (!dossierId) throw new NonRetryableError(`Story ${key}: script v${script.row.version} rests on no research dossier`);
  const evidence = await EvidenceBase.load(db, dossierId);

  // The story's own cold open line (its opening unit's story design), when it has one.
  const opening = architecture ? ArchitectureOpening.safeParse(architecture.content) : null;
  const firstUnits = opening?.success ? (opening.data.sequences[0]?.candidateIds ?? []) : [];
  const units = firstUnits.length ? await db.storyCandidate.findMany({ where: { id: { in: firstUnits } }, select: { id: true, storyDesign: true } }) : [];
  const design = firstUnits.map((id) => StoryDesign.safeParse(units.find((u) => u.id === id)?.storyDesign)).find((d) => d.success);

  // The narration the VOICE gate approved (else the newest complete one) of this script version.
  const assembly =
    (await db.voiceAssembly.findFirst({ where: { projectId, scriptId: script.row.id, status: 'APPROVED' }, orderBy: { createdAt: 'desc' } })) ??
    (await db.voiceAssembly.findFirst({ where: { projectId, scriptId: script.row.id, complete: true }, orderBy: { createdAt: 'desc' } }));
  const parsed = assembly ? z.array(TimelineTiming).safeParse(assembly.timeline) : null;
  const timeline = parsed?.success && parsed.data.length ? parsed.data : null;
  const measured = !!(assembly && timeline);
  const totalMs = assembly && timeline ? assembly.totalDurationMs || Math.max(...timeline.map((e) => e.endMs)) : 0;
  const payoffBlocks = timeline ? payoffBlockKeys(timeline, totalMs) : estimatedPayoffBlockKeys(blocks);
  const sets = storyClaimSets(blocks, payoffBlocks, (k) => evidence.claim(k)?.verdict);
  const inDossierOrder = (keys: readonly string[]) => {
    const set = new Set(keys);
    return [...evidence.claims.keys()].filter((k) => set.has(k));
  };
  const content = ScriptContent.safeParse(script.row.content);
  const view = (b: DraftBlock): StoryBlockView => ({ key: b.key, text: b.text, infoClass: b.infoClass, claimKeys: [...b.claimKeys] });
  const narration = blocks.map(view);
  return {
    key,
    projectId,
    title: project.title,
    centralQuestion: content.success ? content.data.centralQuestion.text : '',
    coldOpen: design?.success ? { text: design.data.coldOpen.text, basis: design.data.coldOpen.basis } : null,
    scriptId: script.row.id,
    scriptVersion: script.row.version,
    voiceAssemblyId: assembly?.id ?? null,
    measured,
    seconds: round1((measured ? totalMs / 1000 : (script.row.estimatedDurationSec ?? blocks.reduce((n, b) => n + b.estimatedDurationSec, 0))) + MEMBER_FADES_SEC),
    hook: narration.slice(0, 2),
    ending: narration.slice(-2),
    cited: inDossierOrder(sets.cited),
    payoff: inDossierOrder(sets.payoff),
    teaseable: inDossierOrder(sets.teaseable),
    other: inDossierOrder(sets.other),
    evidence,
    narration,
  };
}

// ── Prompt rendering ─────────────────────────────────────────────────────────

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const round1 = (n: number) => Math.round(n * 10) / 10;
const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Claims with their verdicts and up to two verified quotations (no source labels: "S1" is a story here). */
function renderClaims(union: EvidenceBase, keys: readonly string[]): string {
  return keys
    .flatMap((k) => {
      const c = union.claim(k);
      if (!c) return [];
      // An interpretation is marked (KI-999): its verdict says how sure it is, not that it is somebody's view.
      const lines = [`${k} [${c.verdict} · ${c.confidence}${c.claimType === 'INTERPRETATION' ? ' · INTERPRETATION' : ''}] ${c.statement}`];
      if (c.popularVersion) lines.push(`   popular version: ${c.popularVersion}`);
      if (c.notes) lines.push(`   notes: ${c.notes}`);
      const quotes = union.verifiedQuotes(k).slice(0, 2).map((q) => `"${clip(clean(q), 240)}"`);
      if (quotes.length) lines.push(`   evidence: ${quotes.join(' | ')}`);
      return [lines.join('\n')];
    })
    .join('\n');
}

function renderStoryBlock(story: string, b: StoryBlockView): string {
  const keys = b.claimKeys.map((k) => `${story}:${k}`);
  return `  [${b.key} ${b.infoClass}${keys.length ? ` · ${keys.join(', ')}` : ''}] ${b.text}`;
}

const WHOLE_NARRATION =
  'Its whole narration, for callbacks only, never retell it (a fact you call back to still cites its claim, shown with its block):';

/**
 * The writer's context: the episode, the channel and its presenter, the lengths, the parts, and each story in order.
 * `narration` (KI-979, the writer's own call only): each story's whole narration too, so a transition or the conclusion
 * can call back to an odd detail from the middle of a story, not only to its first and last lines. Each block shows the
 * claims it cites, as the first and last ones do: a callback that states a fact cites the claim it rests on, and one
 * matched to the wrong claim is an unsourced fact that starts the paid repair.
 */
export function renderFrameContext(c: EpisodeFrameContext, only: ReadonlySet<number> | null = null, o: { narration?: boolean } = {}): string {
  const ch = c.channel;
  const out: string[] = [];
  out.push(
    '# The channel and its presenter',
    `Channel: ${ch.name ?? '(unnamed)'}${ch.tagline ? ` — tagline: "${ch.tagline}"` : ''}`,
    ...(ch.promise ? [`Its promise: ${ch.promise}`] : []),
    `Its films: ${ch.framing}`,
    ch.presenter ? `The presenter (you): ${ch.presenter.name} (cast ${ch.presenter.castKey}), on screen in every part you write.` : 'The presenter (you): the channel\'s narrator, speaking in the first person.',
    ...(ch.personality.length ? [`Personality: ${ch.personality.join(', ')}`] : []),
    ...(ch.delivery ? [`Delivery: ${ch.delivery}`] : []),
    '',
    '# The episode',
    `Theme: ${c.episode.theme || '(none recorded)'}`,
    `Logline: ${c.episode.logline || '(none recorded)'}`,
    ...(c.flash ? [`Title (the episode opens on it, read aloud): "${c.flash.title}"`] : []),
    ...(c.episode.whyItWorks ? [`Why it works: ${c.episode.whyItWorks}`] : []),
    `Running order v${c.episode.orderVersion}: ${c.order.join(' · ')}`,
    '',
    '# Length',
    `The stories run ${fmtClock(c.storiesSec)} (${c.stories.map((s) => `${s.key} ${fmtClock(s.seconds)}${s.measured ? '' : ' estimated'}`).join(', ')}); the episode's window is ${fmtClock(c.window.minSec)}–${fmtClock(c.window.maxSec)}, so the frame has ${fmtClock(Math.max(0, c.window.minSec - c.storiesSec))}–${fmtClock(Math.max(0, c.window.maxSec - c.storiesSec))} (its parts at their targets: ${fmtClock(c.frameTargetSec)}).`,
    ...(c.tight ? ['The stories ran long: aim for the low end of every budget.'] : []),
    '',
    `# The parts${only ? ' (you write the ones marked WRITE)' : ' to write, in this order'}`,
  );
  for (const p of c.parts) {
    if (c.flash && p.role === 'COLD_OPEN') {
      // The title flash is written by code (SW-033): shown, never asked for.
      out.push(`${only ? 'code  ' : ''}${p.seq}. ${p.key} — ${p.title}: "${c.flash.title}", the title read aloud (${p.seconds.min}–${p.seconds.max} s); written for you: do not write it`);
      continue;
    }
    const mark = only ? (only.has(p.seq) ? 'WRITE ' : 'keep  ') : '';
    out.push(`${mark}${p.seq}. ${p.key} — ${p.title}: ${p.words.min}–${p.words.max} words, aim for about ${p.aim} (${p.seconds.min}–${p.seconds.max} s)${p.subscribeAsk ? '; it opens with the ask to subscribe (below)' : ''}`);
  }
  const ask = c.parts.find((p) => p.subscribeAsk);
  if (ask) {
    out.push(
      '',
      `# The ask to subscribe (${ask.key}, straight after ${ask.between?.[0] ?? 'the first story'})`,
      `${ask.key} opens with the episode's one ask to subscribe, then bridges to ${ask.between?.[1] ?? 'the next story'} as every transition does. The ask is one short sentence of at most ${SUBSCRIBE_ASK_MAX_WORDS} words that says the word "subscribe", in your own voice: warm, glad of the viewer's company, never pushy or needy (the idea: if you are enjoying these, subscribe, there are plenty more). Make it its own FRAMING block, citing no claim, delivered with a lift (energy MEDIUM or HIGH, emotion EXCITED or CURIOUS; presenter excited or presenting). No other part asks the viewer to subscribe, and no part asks them to like, comment or turn on notifications.`,
    );
  }
  if (c.flash) {
    out.push('', "# What the INTRO never says (each story's names, figures and dates, from its script): the theme and the promise only");
    const named = (name: string) => name.split(' ').map((w) => `${w[0]!.toUpperCase()}${w.slice(1)}`).join(' ');
    for (const x of c.flash.specifics) out.push(`${x.story}: ${[...x.names.map(named), ...x.figures.map(String), ...x.dates].join(', ') || '(nothing named)'}`);
  }
  out.push('', '# The stories, in playback order');
  for (const s of c.stories) {
    const prefixed = (keys: readonly string[]) => keys.map((k) => `${s.key}:${k}`);
    // The transition straight into this story, and the payoff claims the story opens on: the one part they are free in.
    const into = c.parts.find((p) => p.role === 'TRANSITION' && p.ahead[0] === s.key);
    const opensOn = into ? prefixed(openersOf(s).filter((k) => s.payoff.includes(k))) : [];
    out.push(
      '',
      `## ${s.key} — ${s.title}`,
      `Central question: ${s.centralQuestion || '(none recorded)'}`,
      ...(s.coldOpen ? [`Its own opening line (${s.coldOpen.basis}): "${s.coldOpen.text}"`] : []),
      'How it begins (its hook):',
      ...s.hook.map((b) => renderStoryBlock(s.key, b)),
      'How it ends (its payoff):',
      ...s.ending.map((b) => renderStoryBlock(s.key, b)),
      ...(o.narration && s.narration.length ? [WHOLE_NARRATION, ...s.narration.map((b) => renderStoryBlock(s.key, b))] : []),
      `Tease-able claims (${c.flash ? 'for the transitions and the conclusion: the cold open is the title, and the intro names nothing of any story' : 'may be teased in the cold open'}; ${s.measured ? 'cited before the last 20% of its narration' : 'cited before the last 20% of its estimated narration'}):`,
      renderClaims(c.union, prefixed(s.teaseable)) || '  (none)',
      `Payoff claims (cited in the last 20% of its narration): NEVER before ${s.key} plays (${c.parts.filter((p) => p.ahead.includes(s.key)).map((p) => p.key).join(', ')}); the conclusion may land them:`,
      renderClaims(c.union, prefixed(s.payoff)) || '  (none)',
      ...(opensOn.length ? [`${s.key} opens on ${opensOn.join(', ')} as well: ${into!.key} alone, straight before it, may cite ${opensOn.length > 1 ? 'them' : 'it'}, and says no more of ${opensOn.length > 1 ? 'them' : 'it'} than the story's first two lines say.`] : []),
      ...(s.other.length ? ['Other claims its script cites (for transitions and the conclusion, worded as their verdicts allow; not for teasing):', c.union.renderClaimList(prefixed(s.other))] : []),
    );
  }
  return out.join('\n');
}

/** A frame draft as the repair, the fact checker and a revision read it: numbered sections, blocks with class, claims and presenter. */
export function renderFrameDraft(sections: readonly DraftSection[], only: ReadonlySet<number> | null = null): string {
  return sections
    .filter((s) => !only || only.has(s.sequence))
    .map((s) => {
      const words = s.blocks.reduce((n, b) => n + spokenWordCount(b.text), 0);
      const lines = s.blocks.map((b) => {
        const presenter = b.visual.presenter;
        return `[${b.key} ${b.infoClass}${b.claimKeys.length ? ` · ${b.claimKeys.join(', ')}` : ''}${presenter ? ` · ${presenter.expression}/${presenter.pose}` : ''}] ${b.text}`;
      });
      return `## ${s.sequence}. ${s.key} — ${s.title} (${words} words)\n${lines.join('\n') || '(empty)'}`;
    })
    .join('\n\n');
}

// ── Drafts ───────────────────────────────────────────────────────────────────

/** A writer's block as a saved block: derived counts recomputed, the presenter's direction in the visual. */
function frameBlock(seq: number, n: number, b: EpisodeScriptBlock): DraftBlock {
  const text = clean(b.text);
  const delivery: ScriptDelivery = { ...b.delivery, emphasis: b.delivery.emphasis.filter((e) => text.includes(e.text)) };
  const visual: FrameVisual = { intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: clip(clean(b.visualIntent), 300), presenter: b.presenter };
  return {
    key: `${seq}.${n}`,
    text,
    generatedText: text,
    infoClass: b.infoClass,
    beatIds: [],
    claimKeys: [...new Set(b.claimKeys.map((k) => k.trim()).filter(Boolean))],
    speakerId: null,
    speechKind: null,
    fictionalDevice: false,
    delivery,
    visual,
    presentation: [],
    wordCount: spokenWordCount(text),
    estimatedDurationSec: blockDurationSec(text, delivery),
    editedBy: null,
    editedAt: null,
    centralQuestion: null,
  };
}

function frameSection(p: FramePart, blocks: readonly EpisodeScriptBlock[]): DraftSection {
  return {
    sequence: p.seq,
    key: p.key,
    title: p.title,
    plan: null,
    reviewStatus: 'PENDING' as SectionReviewStatus,
    editorNotes: null,
    reviewedBy: null,
    reviewedAt: null,
    targetDurationSec: Math.round(p.words.target / FRAME_WORDS_PER_SECOND),
    blocks: blocks.filter((b) => clean(b.text)).map((b, i) => frameBlock(p.seq, i + 1, b)),
    written: true,
  };
}

/**
 * The title flash's one block (SW-033): the episode's title, word for word, a FRAMING line citing no claim, said with
 * energy while the presenter presents it; its picture is the title's words animating onto the screen.
 */
export function titleFlashBlock(title: string): EpisodeScriptBlock {
  return {
    text: title,
    infoClass: 'FRAMING',
    claimKeys: [],
    delivery: { ...DEFAULT_DELIVERY, energy: 'HIGH', emotion: 'EXCITED' },
    presenter: { expression: 'excited', pose: 'presenting' },
    visualIntent: "The episode's title, its words animating onto the screen as they are read",
  };
}

/** The parts a writer's output gives for the sections it was asked to write (a part it skipped is an empty section). */
function sectionsFromOutput(out: EpisodeScriptOutput, parts: readonly FramePart[], write: ReadonlySet<number>): DraftSection[] {
  return parts.filter((p) => write.has(p.seq)).map((p) => frameSection(p, out.parts.find((x) => x.key.trim() === p.key)?.blocks ?? []));
}

// ── Slips of form that code mends (KI-999) ───────────────────────────────────
// A part keyed "Intro", a claim key in brackets or a name whose claim stands one line further on each started the paid
// repair of every part, and in the fact check left a right correction unread. Code reads them where there is one way
// to read them, and says so in the version's report; anything else goes to the repair, as before.

/** A part's key as the answer may write it ("Intro", "Cold open", "T1 (S1 → S2)"); as written when it is none. */
export function readPartKey(key: string, order: readonly string[]): string {
  const known = (written: string | undefined) => order.find((k) => k.toUpperCase() === written?.toUpperCase());
  return known(key.trim().replace(/[\s-]+/g, '_')) ?? known(/\p{L}[\p{L}\p{N}_]*/u.exec(key)?.[0]) ?? key.trim();
}

/** A claim key without what may differ in writing it: "s3:c2" and "S3:C002" are one claim. */
const plainKey = (key: string) => key.toUpperCase().replace(/(\D)0+(?=\d)/g, '$1');

/**
 * Claim keys as an answer may write them: in brackets, several in one string, in small letters, without their zeros.
 * One is read only when every key in it is exactly one key of the stories; else it is left as written, and refused.
 */
export function readClaimKeys(written: readonly string[], known: ReadonlySet<string>): string[] {
  const read = (raw: string): string[] => {
    const whole = raw.trim();
    if (!whole || known.has(whole)) return whole ? [whole] : [];
    const found = whole
      .replace(/["'`()[\]{}]/g, ' ')
      .split(/[\s,;]+/)
      .filter((x) => /\d/.test(x))
      .map((x) => (known.has(x) ? [x] : [...known].filter((k) => plainKey(k) === plainKey(x))));
    return found.length && found.every((x) => x.length === 1) ? found.flat() : [whole];
  };
  return unique(written.flatMap(read));
}

/** A block reference as a reviewer may write it ("block 6.4", "[6.4]"); as written when it holds none, or two. */
export function readBlockRef(ref: string): string {
  const found = unique([...ref.matchAll(/\d+\.\d+/g)].map((m) => m[0]));
  return found.length === 1 ? found[0]! : ref.trim();
}

/** A fact check whose references are read as the blocks they name. */
export function withBlockRefs(fact: EpisodeFactCheckOutput): EpisodeFactCheckOutput {
  const at = <T extends { ref: string }>(x: T): T => ({ ...x, ref: readBlockRef(x.ref) });
  const issues = fact.issues.map((i) => (i.ref === null ? i : { ...i, ref: readBlockRef(i.ref) }));
  return { ...fact, issues, edits: fact.edits.map(at), removals: fact.removals.map(at) };
}

/** Lower-case words inside one name: "Vincent van Gogh", "the Queen of Norway". */
const NAME_JOINT = anyOf(['of(?: the)?', ...'van von de der den del della la le du di da al bin'.split(' ')]);
/** A name as a text writes it: capitalised words side by side. */
const NAME_RUN = new RegExp(
  `(?<![\\p{L}\\p{N}'’-])\\p{Lu}[\\p{L}\\p{N}'’-]*` +
    `(?:[^\\S\\n]+(?:${NAME_JOINT}[^\\S\\n]+){0,2}\\p{Lu}[\\p{L}\\p{N}'’-]*)*`,
  'gu',
);
/** The capitalised words of each name in a text ("Stockholm's Lars Holm" is two names). */
const nameRuns = (text: string): string[][] =>
  [...text.matchAll(NAME_RUN)]
    .flatMap((m) => m[0].split(/(?<=['’]s|s['’])\s+/u))
    .map((run) => rawWords(run).filter((w) => /^\p{Lu}/u.test(w)));

/** Words a line opens on that are no part of the name after them ("In Stockholm", "For Holm"), beside PLAIN_OPENERS. */
const BEFORE_A_NAME = new Set(
  'a i in on at by to of up as if so he we it my no is do an or for into onto near towards half almost like'.split(' '),
);

/** Whether a capitalised word is part of the name it stands in: not a month, a pronoun or an opening "When". */
function inName(word: string, next: string | undefined, opens: boolean, names: ReadonlySet<string>): boolean {
  const lower = wordTokens(word)[0] ?? '';
  if (!lower || BEFORE_A_NAME.has(lower)) return false;
  // "Hope Holm": a common word that is a person's name too is hers.
  if (opens && !NAMES_TOO.has(lower) && namesNobody(word, next, names)) return false;
  return lower.length < 3 || unknownProperNouns(`and ${word}`, { has: () => false }).length > 0;
}

/**
 * The claims to cite for the names a block says and its own claims do not hold: a neighbour's claim in the story the
 * block already cites. Only when no other story holds the name, the claim's verdict fits the block as it is worded,
 * and it is no payoff still to come. The fact checker then reads the block beside it, as beside any claim it cites.
 *
 * The claim is there for the name and excuses nothing else: it is not added when a figure, a date, a year or a
 * quotation of the block would be sourced by it too (the claim that names Stockholm gives forty-one guards, not the
 * forty-one paintings of the line), nor when it holds only a part of the name ("Lars Holm" by a claim on Anna Holm).
 */
function claimsForNames(
  b: Pick<EpisodeScriptBlock, 'text' | 'infoClass'>,
  keys: readonly string[],
  ahead: readonly string[],
  rules: FrameRules,
): { name: string; key: string }[] {
  const { evidence } = rules;
  if (!evidence || b.infoClass === 'FRAMING' || !keys.length) return [];
  const own = ownTextOf(rules.ownWords ?? [], rules.storyCount);
  const said = sentences(b.text);
  const tokensOf = (ws: readonly string[]) => ws.flatMap((w) => wordTokens(w));
  const capitals = (key: string) => new Set(nameRuns(evidence.textFor([key])).flatMap(tokensOf));
  const fits = (key: string, cites: readonly string[]) => {
    const verdict = evidence.claim(key)?.verdict;
    if (!verdict || (rules.payoff.has(key) && ahead.includes(storyOfKey(key)))) return false;
    const all = [...cites, key];
    const told = (k: string, beside: readonly string[]) => doubtTold(b.text, k, beside, evidence);
    // A word both claims have shows no longer which one a doubt is about: a doubt that is told stays told (KI-997).
    if (cites.some((k) => told(k, cites) && !told(k, all))) return false;
    return verdict === 'ESTABLISHED' || (b.infoClass === 'UNCERTAIN' && told(key, all));
  };
  // What the block says that these claims do not give, its names apart.
  const lacks = (cites: readonly string[]) => {
    const figures = citedFigures(evidence.textFor(cites));
    const quotes = looseQuotes(b.text, cites, evidence, rules.ownWords ?? []);
    return JSON.stringify([said.map((x) => looseFigures(x, figures, own.numbers)), quotes]);
  };
  const known = new Set([...own.tokens, ...wordTokens(evidence.textFor(keys))]);
  const names = unique(said.flatMap((x) => unknownNames(x, known, evidence)));
  const inNames = openingNames(evidence);
  /** Each whole name of the block a word stands in. */
  const wholes = new Map(
    names.map((name) => {
      const runs = said.flatMap((x) => {
        const first = rawWords(x)[0];
        return nameRuns(x).flatMap((run, r) => {
          const parts = run.filter((w, i) => inName(w, run[i + 1], r === 0 && i === 0 && w === first, inNames));
          return run.includes(name) ? [tokensOf(parts)] : [];
        });
      });
      return [name, runs] as const;
    }),
  );
  /** Whether a claim gives a name whole: its words in one name of the claim, or plain words of it ("the captain"). */
  const gives = (key: string, name: string): boolean => {
    const text = evidence.textFor([key]);
    const plain = new Set(tokensOf(rawWords(text).filter((w) => /^\p{Ll}/u.test(w))));
    const runs = nameRuns(text).map((run) => new Set(tokensOf(run)));
    const holds = (whole: readonly string[]) =>
      runs.some((run) => whole.some((w) => run.has(w)) && whole.every((w) => run.has(w) || plain.has(w)));
    const said = wholes.get(name)!.filter((whole) => whole.length > 0);
    return (said.length ? said : [wordTokens(name)]).every(holds);
  };
  const out: { name: string; key: string }[] = [];
  const given = (name: string) => out.some((x) => gives(x.key, name));
  for (const name of names) {
    if (given(name)) continue;
    const holding = [...rules.resolvable].filter((key) => wordTokens(name).every((w) => capitals(key).has(w))).sort();
    const [story, ...others] = unique(holding.map(storyOfKey));
    if (others.length || !keys.some((k) => storyOfKey(k) === story)) continue;
    const cites = [...keys, ...out.map((x) => x.key)];
    const key = holding.find((k) => {
      const words = new Set(wordTokens(evidence.textFor([k])));
      const excused = names.filter((n) => words.has(wordTokens(n)[0]!) && !given(n));
      return fits(k, cites) && excused.every((n) => gives(k, n)) && lacks([...cites, k]) === lacks(cites);
    });
    if (key) out.push({ name, key });
  }
  return out;
}

/** What code read or added in an answer, and in which part. */
interface Mend {
  part: string;
  what: string;
  /** A claim code added to a block for a name in its words. */
  added?: { key: string; name: string };
}

const citedToo = (at: string, x: { key: string; name: string }) => `${at}: ${x.key} is cited too, for the name "${x.name}"`;

/**
 * The mends of the version each part is kept in. A repair is shown the draft as code mended it: where it copied a claim
 * that code had added, nobody else says so, so that one mend of the writer's draft is told of the block that has it now.
 */
export function mendsKept(writer: readonly Mend[], repair: readonly Mend[], parts: readonly { key: string; seq: number; repaired: boolean; blocks: readonly { claimKeys: readonly string[] }[] }[]): string[] {
  return parts.flatMap((p) => {
    const own = (from: readonly Mend[]) => from.filter((m) => m.part === p.key);
    if (!p.repaired) return own(writer).map((m) => m.what);
    const copied = own(writer).flatMap(({ added }) => {
      if (!added || own(repair).some((m) => m.added?.key === added.key)) return [];
      const n = p.blocks.findIndex((b) => b.claimKeys.includes(added.key));
      return n < 0 ? [] : [citedToo(`Block ${p.seq}.${n + 1}`, added)];
    });
    return [...copied, ...own(repair).map((m) => m.what)];
  });
}

/** A writer's (or the repair's) answer with its slips of form mended, and each mend told (KI-999). */
export function mendFrameOutput(
  out: EpisodeScriptOutput,
  rules: FrameRules,
): { out: EpisodeScriptOutput; mends: Mend[] } {
  const mends: Mend[] = [];
  const parts = out.parts.map((p) => {
    const key = readPartKey(p.key, rules.parts.map((x) => x.key));
    const part = rules.parts.find((x) => x.key === key);
    const mended = (what: string) => mends.push({ part: key, what });
    if (key !== p.key.trim()) mended(`The part "${p.key.trim()}" is read as ${key}`);
    // An introduction that names no story cites no claim: none is added there.
    const cites = part && !(rules.opening && key === 'INTRO') ? part : null;
    const blocks = p.blocks.filter((b) => clean(b.text)).map((b, i) => {
      const at = `Block ${part?.seq ?? key}.${i + 1}`;
      const written = unique(b.claimKeys.map((k) => k.trim()).filter(Boolean));
      const keys = readClaimKeys(written, rules.resolvable);
      if (!sameKeys(keys, written)) mended(`${at}: ${quoted(written)} is read as ${keys.join(', ')}`);
      const added = cites ? claimsForNames(b, keys, cites.ahead, rules) : [];
      for (const { key: claim, name } of added) mends.push({ part: key, what: citedToo(at, { key: claim, name }), added: { key: claim, name } });
      return { ...b, claimKeys: unique([...keys, ...added.map((x) => x.key)]) };
    });
    return { ...p, key, blocks };
  });
  return { out: { ...out, parts }, mends };
}

const asCheck = (sections: readonly DraftSection[]): FrameCheckSection[] => sections.map((s) => ({ seq: s.sequence, key: s.key, blocks: s.blocks }));

// ── Saved frame versions ─────────────────────────────────────────────────────

const FRAME_INCLUDE = {
  scenes: {
    orderBy: { sortOrder: 'asc' },
    include: {
      narrations: {
        include: { blocks: { orderBy: { sortOrder: 'asc' }, include: { claims: { include: { claim: { select: { id: true, claimKey: true, sortOrder: true, dossier: { select: { projectId: true } } } } } } } } },
      },
    },
  },
} as const satisfies Prisma.ScriptInclude;
type FrameRow = Prisma.ScriptGetPayload<{ include: typeof FRAME_INCLUDE }>;

export interface LoadedFrame {
  row: FrameRow;
  meta: EpisodeScriptMeta;
  content: ScriptContent | null;
  /** The saved sections and blocks as they are stored (raw delivery and visual), with claim keys prefixed by story. */
  draft: ScriptDraft;
}

/** A saved frame version with its blocks' claims as the frame cites them ("S2:C014"); null when it is not a frame version. */
export async function loadFrameVersion(db: Database | Tx, projectId: string, version: number): Promise<LoadedFrame | null> {
  const row = await db.script.findUnique({ where: { projectId_version: { projectId, version } }, include: FRAME_INCLUDE });
  return row ? frameOf(row) : null;
}

export async function loadFrameById(db: Database | Tx, scriptId: string): Promise<LoadedFrame | null> {
  const row = await db.script.findUnique({ where: { id: scriptId }, include: FRAME_INCLUDE });
  return row ? frameOf(row) : null;
}

function frameOf(row: FrameRow): LoadedFrame | null {
  const meta = EpisodeScriptMeta.safeParse((row.content as { episode?: unknown } | null)?.episode);
  if (!meta.success) return null;
  const storyOf = new Map(meta.data.stories.map((s, i) => [s.projectId, { key: s.key, index: i }] as const));
  // toDraft reads everything (the visual with the presenter's direction) but the claims, which it keys by the story's own claim key: re-key them by story.
  const base = toDraft(row as unknown as Parameters<typeof toDraft>[0]);
  const sections = base.draft.sections.map((s, si) => {
    const narration = row.scenes[si]!.narrations[0];
    return {
      ...s,
      blocks: s.blocks.map((b, bi) => {
        const claims = [...(narration?.blocks[bi]?.claims ?? [])]
          .map((c) => ({ story: storyOf.get(c.claim.dossier.projectId), c }))
          .sort((x, y) => (x.story?.index ?? 99) - (y.story?.index ?? 99) || x.c.claim.sortOrder - y.c.claim.sortOrder)
          .map(({ story, c }) => `${story?.key ?? '?'}:${c.claim.claimKey}`);
        return { ...b, claimKeys: claims };
      }),
    };
  });
  return { row, meta: meta.data, content: base.content, draft: { sections, pronunciations: base.draft.pronunciations } };
}

// ── The fact checker's patch ─────────────────────────────────────────────────

interface PatchOutcome {
  draft: ScriptDraft;
  changes: ScriptReviewChange[];
  keyMap: Map<string, string | null>;
  /** The claim keys of its kept changes that code had to read (KI-999). */
  mends: string[];
}

type Uid = string;

/**
 * Judge each change of the fact checker's patch on its own (kept when it adds no problem the checks find), then all
 * kept changes together. `known`: the stories' claim keys, to read a key written a little differently (readClaimKeys).
 */
export function applyFramePatch(draft: ScriptDraft, patch: EpisodeFactCheckOutput, allowed: ReadonlySet<number>, problems: (d: ScriptDraft) => FrameFinding[], known: ReadonlySet<string> = new Set()): PatchOutcome {
  const uids = new WeakMap<DraftBlock, Uid>();
  const shown = new Map<string, Uid>();
  for (const s of draft.sections) {
    for (const b of s.blocks) {
      uids.set(b, b.key);
      shown.set(b.key, b.key);
    }
  }
  // A problem is known by its kind and where it is (its block, else its part), never by its wording, which counts
  // words and quotes the text a change changes. A part's word budget is a problem only when it is missed by more than
  // 15%: a change adds one only when it moves the part from within that margin to outside it.
  const keyOf = (f: FrameFinding, d: ScriptDraft) => {
    const block = f.ref ? d.sections.flatMap((s) => s.blocks).find((b) => b.key === f.ref) : undefined;
    return `${f.kind}|${block ? `block ${uids.get(block)}` : f.section !== null ? `part ${f.section}` : 'script'}`;
  };
  // Counted per key, finding by finding and item by item: a change that adds a sentence, figure, name or claim to a
  // block already flagged for the kind adds a problem.
  type Judged = Map<string, { n: number; fs: FrameFinding[] }>;
  const judge = (d: ScriptDraft): Judged => {
    const out: Judged = new Map();
    for (const f of problems(d).filter((x) => x.severity === 'PROBLEM')) {
      const k = keyOf(f, d);
      const at = out.get(k) ?? { n: 0, fs: [] };
      out.set(k, { n: at.n + (f.count ?? 1), fs: [...at.fs, f] });
    }
    return out;
  };
  // The problems `after` has more of than `before`: each told by a finding `before` has not, else by its first.
  const added = (before: Judged, after: Judged) =>
    [...after].filter(([k, v]) => v.n > (before.get(k)?.n ?? 0)).map(([k, v]) => v.fs.find((f) => !before.get(k)?.fs.some((g) => g.detail === f.detail)) ?? v.fs[0]!);
  const renumbered = (d: ScriptDraft): ScriptDraft => ({
    ...d,
    sections: d.sections.map((s) => ({
      ...s,
      blocks: s.blocks.map((b, i) => {
        const next = { ...b, key: `${s.sequence}.${i + 1}` };
        uids.set(next, uids.get(b)!);
        return next;
      }),
    })),
  });
  const changes: ScriptReviewChange[] = [];
  const kept = new Map<string, Uid | null>();
  let mends: string[] = [];
  let work = draft;
  let current = judge(work);
  const start = current;

  for (const c of proposals(patch, 'FACT_CHECKER')) {
    const section = parseRef(c.ref)?.sequence ?? null;
    const record = { id: c.id, reviewer: 'FACT_CHECKER' as const, type: c.type, section, ref: c.ref, savedRef: null, reason: c.reason };
    const tried = tryChange(work, c, shown, allowed, uids, known);
    if ('skip' in tried) {
      changes.push({ ...record, originalText: tried.original, proposedText: tried.proposed, status: 'SKIPPED', rulesImpacted: [], rejectionReason: tried.skip });
      continue;
    }
    const next = renumbered(tried.draft);
    const after = judge(next);
    const introduced = added(current, after);
    if (introduced.length) {
      changes.push({ ...record, originalText: tried.original, proposedText: tried.proposed, status: 'REJECTED', rulesImpacted: [...new Set(introduced.map((f) => f.kind))], rejectionReason: `Adds a problem the checks find — ${introduced[0]!.detail} [${introduced[0]!.kind}]${introduced.length > 1 ? ` (and ${introduced.length - 1} more)` : ''}` });
      continue;
    }
    const resolved = added(after, current).map((f) => `resolves ${f.kind}`);
    changes.push({ ...record, originalText: tried.original, proposedText: tried.proposed, status: 'ACCEPTED', rulesImpacted: [...new Set(resolved)], rejectionReason: null });
    kept.set(c.id, tried.uid);
    if (tried.mend) mends.push(`Fact check, block ${c.ref}: ${tried.mend}`);
    work = next;
    current = after;
  }

  // The kept changes together add no problem either.
  const broken = added(start, current);
  if (broken.length && changes.some((c) => c.status === 'ACCEPTED')) {
    for (const c of changes) if (c.status === 'ACCEPTED') Object.assign(c, { status: 'REJECTED', rulesImpacted: [...new Set(broken.map((f) => f.kind))], rejectionReason: `Final validation: the kept changes together add a problem — ${broken[0]!.detail}` });
    work = draft;
    mends = [];
    kept.clear();
  }
  const finalKey = new Map(work.sections.flatMap((s) => s.blocks.map((b) => [uids.get(b)!, b.key] as const)));
  for (const c of changes) if (c.status === 'ACCEPTED') c.savedRef = kept.get(c.id) ? (finalKey.get(kept.get(c.id)!) ?? null) : null;
  return { draft: work, changes, keyMap: new Map([...shown].map(([ref, uid]) => [ref, finalKey.get(uid) ?? null])), mends };
}

type Tried = { draft: ScriptDraft; original: string | null; proposed: string | null; uid: Uid | null; mend?: string } | { skip: string; original: string | null; proposed: string | null };

function tryChange(work: ScriptDraft, c: ProposedChange, shown: ReadonlyMap<string, Uid>, allowed: ReadonlySet<number>, uids: WeakMap<DraftBlock, Uid>, known: ReadonlySet<string>): Tried {
  if (c.type === 'INSERT') return { skip: 'A frame block is fixed where it stands: the fact check adds no block', original: null, proposed: clean(c.block?.text) || null };
  const uid = shown.get(c.ref);
  const proposed = c.type === 'EDIT' ? clean(c.edit?.text) || null : null;
  if (!uid) return { skip: `There is no block ${c.ref} in the version it reviewed`, original: null, proposed };
  const s = work.sections.findIndex((x) => x.blocks.some((b) => uids.get(b) === uid));
  if (s < 0) return { skip: `Block ${c.ref} was removed by an earlier change`, original: null, proposed };
  const section = work.sections[s]!;
  const i = section.blocks.findIndex((b) => uids.get(b) === uid);
  const b = section.blocks[i]!;
  if (!allowed.has(section.sequence)) return { skip: `Section ${section.sequence} is not one this run may change`, original: b.text, proposed };
  const withBlocks = (blocks: DraftBlock[]): ScriptDraft => ({ ...work, sections: work.sections.map((x, j) => (j === s ? { ...x, blocks } : x)) });
  if (c.type === 'REMOVE') {
    if (section.blocks.length === 1) return { skip: `Block ${c.ref} is its part's only block: edit it instead`, original: b.text, proposed: null };
    return { draft: withBlocks(section.blocks.filter((_, j) => j !== i)), original: b.text, proposed: null, uid };
  }
  const e = c.edit!;
  if (e.infoClass !== null && !(FRAME_BLOCK_CLASSES as readonly string[]).includes(e.infoClass)) return { skip: `${e.infoClass} is not a frame block's class (${FRAME_BLOCK_CLASSES.join(', ')})`, original: b.text, proposed };
  const text = clean(e.text) || b.text;
  const infoClass = (e.infoClass ?? b.infoClass) as FrameBlockClass;
  const written = e.claimKeys && unique(e.claimKeys.map((k) => k.trim()).filter(Boolean));
  // A framing line cites nothing, so an edit that makes one and names no claims has none (KI-999): the block's old
  // claims stayed on it, and the change was refused for them.
  const claimKeys = written ? readClaimKeys(written, known) : infoClass === 'FRAMING' ? [] : b.claimKeys;
  const mended = written && !sameKeys(claimKeys, written);
  const mend = mended ? `${quoted(written)} is read as ${claimKeys.join(', ')}` : undefined;
  if (text === b.text && infoClass === b.infoClass && sameKeys(claimKeys, b.claimKeys)) return { skip: 'It changes nothing', original: b.text, proposed: text };
  const delivery = { ...b.delivery, emphasis: b.delivery.emphasis.filter((x) => text.includes(x.text)) };
  const next: DraftBlock = { ...b, text, generatedText: text, infoClass, claimKeys, delivery, wordCount: spokenWordCount(text), estimatedDurationSec: blockDurationSec(text, delivery) };
  uids.set(next, uid);
  const blocks = [...section.blocks];
  blocks[i] = next;
  return { draft: withBlocks(blocks), original: b.text, proposed: text, uid, ...(mend ? { mend } : {}) };
}

// ── The job ──────────────────────────────────────────────────────────────────

export interface EpisodeScriptConfig {
  maxCostUsd: number;
  effort: Record<EpisodeScriptStep, ReasoningEffort>;
  maxTokens: Record<EpisodeScriptStep, number>;
  /** Model overrides (the writer's for write and repair, the fact checker's for factCheck); unset: the provider's default. */
  models: Partial<Record<EpisodeScriptStep, string>>;
}

export const DEFAULT_EPISODE_SCRIPT_CONFIG: EpisodeScriptConfig = {
  maxCostUsd: DEFAULT_SCRIPT_CONFIG.maxCostUsd,
  effort: { write: 'high', repair: 'high', factCheck: 'high' },
  // The writer returns a few short parts, but its thinking counts against the limit too (KI-979): twice the 16k of
  // §7.2, of which only what is written is billed. The fact checker gets the stories' budget, so a long frame's check
  // is not cut off (a truncated answer leaves the parts unchecked).
  maxTokens: { write: 32_000, repair: 32_000, factCheck: DEFAULT_SCRIPT_CONFIG.maxTokens.factCheck },
  models: {},
};

/** The script stage's settings as the episode writer reads them (its cost ceiling, the fact checker's token budget and per-step model overrides). */
export function episodeConfigOf(cfg: ScriptConfig): EpisodeScriptConfig {
  const models: Partial<Record<EpisodeScriptStep, string>> = {};
  if (cfg.models.write) models.write = models.repair = cfg.models.write;
  if (cfg.models.factCheck) models.factCheck = cfg.models.factCheck;
  return { ...DEFAULT_EPISODE_SCRIPT_CONFIG, maxCostUsd: cfg.maxCostUsd, maxTokens: { ...DEFAULT_EPISODE_SCRIPT_CONFIG.maxTokens, factCheck: cfg.maxTokens.factCheck }, models };
}

/**
 * A frame project's SCRIPT job input as the episode writer takes it: the frame, the notes, and a revision of numbered
 * sections or a fact check alone. The brief of a revision travels in the job's `notes` (as a film's does) and becomes
 * `revise.brief`.
 */
export function episodeJobInput(raw: unknown): EpisodeScriptJobInput {
  const input = ScriptJobInput.parse(raw ?? {});
  if (!input.episodeFrame) throw new NonRetryableError('A frame project\'s script is written for one of its episode\'s running orders, and this SCRIPT job names none (input.episodeFrame): write it with generateFrameScript, or revise a frame script version');
  if (input.revise?.refine || input.revise?.narration) throw new NonRetryableError('A frame script is revised by section (or whole), with its fact check, or fact-checked alone: a refinement or a narration pass is not made for it');
  return {
    episodeFrame: input.episodeFrame,
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.revise ? { revise: { baseVersion: input.revise.baseVersion, sections: input.revise.sections, brief: input.notes ?? '', ...(input.revise.factCheck ? { factCheck: true } : {}) } } : {}),
  };
}

/** A film's or a story's SCRIPT job never names an episode's frame: such a job is refused rather than written as a film. */
export function refuseFrameInput(raw: unknown): void {
  const frame = raw !== null && typeof raw === 'object' ? (raw as { episodeFrame?: unknown }).episodeFrame : undefined;
  if (frame !== undefined && frame !== null) throw new NonRetryableError('This SCRIPT job names an episode\'s running order (input.episodeFrame), but the project is not an episode\'s frame project: only a frame project\'s script is written for a running order');
}

/** What a run makes: a first draft, a rewrite of named sections, a whole rewrite, or a fact check alone of a version as it stands. */
type FrameMode = 'DRAFT' | 'SECTIONS' | 'REVISION' | 'FACT_CHECK';

/** The same claim keys, in any order. */
function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((k) => y.has(k));
}

/**
 * A part copied from the base (not written in this run) whose words the fact check corrected: its section's approval
 * does not carry to the new version (the words approved changed); a rejection does (it still waits to be dealt with).
 */
function reviewCorrected(draft: ScriptDraft, base: ScriptDraft, write: ReadonlySet<number>): ScriptDraft {
  const same = (a: readonly DraftBlock[], b: readonly DraftBlock[]) => a.length === b.length && a.every((x, i) => x.text === b[i]!.text && x.infoClass === b[i]!.infoClass && sameKeys(x.claimKeys, b[i]!.claimKeys));
  return {
    ...draft,
    sections: draft.sections.map((s) => {
      const was = base.sections.find((x) => x.sequence === s.sequence);
      if (write.has(s.sequence) || s.reviewStatus !== 'APPROVED' || !was || same(s.blocks, was.blocks)) return s;
      return { ...s, reviewStatus: 'PENDING', reviewedBy: null, reviewedAt: null };
    }),
  };
}

const Unavailable = z.object({ unavailable: z.string() });
const FactStep = z.union([EpisodeFactCheckOutput, Unavailable]);
const RepairStep = z.union([EpisodeScriptOutput, Unavailable, z.object({ skipped: z.literal(true) })]);

/** A draft and the problems the checks find in the parts a run writes (each with its part; a whole-script problem has none). */
export interface CheckedDraft {
  draft: ScriptDraft;
  problems: readonly FrameFinding[];
}

/**
 * The repair, kept part by part (one repair may fix a part and break another): a part the run writes takes the
 * repair's version only when the repair wrote it (a part it dropped or emptied is never taken) with fewer problems in
 * it than the writer's version; every other part keeps the writer's. The combined draft is then checked as a whole
 * (`problemsOf`) and kept only when it has no more problems than the writer's draft; else the writer's draft stands.
 * `parts` are the sections taken from the repair.
 */
export function keepRepair(writer: CheckedDraft, repair: CheckedDraft, write: ReadonlySet<number>, problemsOf: (draft: ScriptDraft) => FrameFinding[]): CheckedDraft & { parts: number[] } {
  const inPart = (fs: readonly FrameFinding[], seq: number) => fs.filter((f) => f.section === seq).length;
  const better = (seq: number) => {
    const r = repair.draft.sections.find((x) => x.sequence === seq);
    return r !== undefined && r.blocks.length > 0 && inPart(repair.problems, seq) < inPart(writer.problems, seq) ? r : null;
  };
  const taken = new Map(writer.draft.sections.flatMap((s) => (write.has(s.sequence) ? [[s.sequence, better(s.sequence)] as const] : [])).filter((e): e is readonly [number, DraftSection] => e[1] !== null));
  const unchanged = { draft: writer.draft, problems: writer.problems, parts: [] };
  if (!taken.size) return unchanged;
  const draft: ScriptDraft = { ...writer.draft, sections: writer.draft.sections.map((s) => taken.get(s.sequence) ?? s) };
  const problems = problemsOf(draft);
  return problems.length <= writer.problems.length ? { draft, problems, parts: [...taken.keys()] } : unchanged;
}

/**
 * A paid call whose answer may be cut off at the output limit, asked once more at medium effort when it is (KI-979):
 * the thinking counts against the limit, so the same ask at the same effort would be cut off again. The parts the
 * presenter speaks have no other way round a cut-off: it stopped the whole episode, and every "Try it again" paid for
 * the same unusable answer. The cut-off is kept (`keep`) before anything else can fail: `known` tells the job's next
 * attempt, after a passing fault or a deploy, that the full ask was cut off already, so it is never bought again.
 * `before` runs ahead of the medium ask (the job's cost ceiling, the progress line). Cut off again, or failing in any
 * other way, the call fails as it did before.
 */
export async function onceMoreWhenCutOff<T>(
  ask: (effort?: ReasoningEffort) => Promise<T>,
  o: { known: boolean; keep: () => Promise<void>; before: () => Promise<void> },
): Promise<T> {
  if (!o.known) {
    try {
      return await ask();
    } catch (err) {
      if (!isOutputCutOff(err)) throw err;
    }
    await o.keep();
  }
  await o.before();
  return ask('medium');
}

/**
 * Write (or revise) an episode's frame script on its frame project and save it for review (SCRIPT_DRAFT →
 * SCRIPT_REVIEW is the runner's). The script stage hands a frame project's SCRIPT job here.
 */
export async function runEpisodeScript(ctx: StageContext, input: EpisodeScriptJobInput, overrides: Partial<EpisodeScriptConfig> = {}): Promise<Record<string, unknown>> {
  return new FrameRun(ctx, { ...DEFAULT_EPISODE_SCRIPT_CONFIG, ...overrides }).run(input);
}

class FrameRun {
  private readonly steps: StepCheckpoint<EpisodeScriptStep>;
  private readonly ceiling: CostCeiling;
  private readonly models: Partial<Record<EpisodeScriptStep, string>> = {};
  private context!: EpisodeFrameContext;

  constructor(
    private readonly ctx: StageContext,
    private readonly cfg: EpisodeScriptConfig,
  ) {
    this.steps = new StepCheckpoint(ctx, EPISODE_SCRIPT_STEPS, EPISODE_PROMPT_VERSION);
    this.ceiling = new CostCeiling(ctx, cfg.maxCostUsd, 'Episode script');
  }

  async run(input: EpisodeScriptJobInput): Promise<Record<string, unknown>> {
    const { ctx } = this;
    const started = Date.now();
    if (ctx.project.kind !== 'EPISODE_FRAME') throw new NonRetryableError('The episode script is written on an episode\'s frame project');
    if (!(await this.steps.load())) await ctx.progress('Saved progress from another version of the episode writer was ignored; starting again');
    const ref = input.episodeFrame;
    const c = (this.context = await buildFrameContext(ctx.db, ctx.project.id, ref));

    const base = input.revise ? await loadFrameVersion(ctx.db, ctx.project.id, input.revise.baseVersion) : null;
    if (input.revise && !base) throw new NonRetryableError(`Script v${input.revise.baseVersion} does not exist or is not a frame script`);
    if (base) {
      if (base.meta.episodeId !== ref.episodeId || base.meta.orderVersion !== ref.orderVersion) throw new NonRetryableError(`Script v${base.row.version} was written for running order v${base.meta.orderVersion}${base.meta.episodeId !== ref.episodeId ? ' of another episode' : ''}: write a new frame for v${ref.orderVersion}`);
      const same = base.meta.parts.length === c.parts.length && base.meta.parts.every((p, i) => p.seq === c.parts[i]!.seq && p.key === c.parts[i]!.key);
      if (!same) throw new NonRetryableError(`Script v${base.row.version}'s parts (${base.meta.parts.map((p) => p.key).join(', ')}) are not the running order's (${c.parts.map((p) => p.key).join(', ')})`);
    }
    const all = c.parts.map((p) => p.seq);
    const factCheckOnly = input.revise?.factCheck === true;
    const named = input.revise?.sections ?? [];
    if (factCheckOnly && named.length) throw new NonRetryableError('A fact check of a frame script covers every part of the version as it stands: it names no sections');
    const unknown = named.filter((n) => !all.includes(n));
    if (unknown.length) throw new NonRetryableError(`Section${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not part of the frame (sections 1–${all.length})`);
    const mode: FrameMode = !base ? 'DRAFT' : factCheckOnly ? 'FACT_CHECK' : named.length ? 'SECTIONS' : 'REVISION';
    // The parts the writer writes (none for a fact check alone), and the parts the fact check covers: those written
    // in this run and those no fact check that answered has covered yet (the base's unchecked parts), or, alone, every
    // part. It may correct the parts it covers; every other part is copied unchanged.
    const write = new Set(mode === 'FACT_CHECK' ? [] : named.length ? named : all);
    const baseUnchecked = new Set(base?.meta.unchecked ?? []);
    const covered = new Set(mode === 'FACT_CHECK' ? all : all.filter((n) => write.has(n) || baseUnchecked.has(n)));
    const brief = clean(input.revise?.brief ?? input.notes) || null;

    await ctx.progress(
      mode === 'FACT_CHECK'
        ? `Fact-checking frame script v${base!.row.version} as it stands: all ${all.length} parts, no writer`
        : base
          ? `Rewriting section${write.size > 1 ? 's' : ''} ${[...write].join(', ')} of frame script v${base.row.version} (the other parts copied unchanged)${brief ? `: "${clip(brief, 140)}"` : ''}`
          : `Writing the episode's frame script for running order v${ref.orderVersion}: ${c.parts.length} parts around ${c.stories.length} stories (${fmtClock(c.storiesSec)}${c.tight ? '; the stories ran long: the low end of every budget' : ''})`,
      { mode, sections: [...write], factCheck: [...covered], storiesSec: c.storiesSec, window: c.window, tight: c.tight },
    );

    const rules = frameRulesOf(c);
    const ownWords = rules.ownWords;
    const findings = (d: ScriptDraft) => validateFrame(asCheck(d.sections), rules);
    // A title flash (SW-033) is written by code from the title, never by the writer, the repair or the fact checker.
    const flashPart = c.flash ? (c.parts.find((p) => p.role === 'COLD_OPEN') ?? null) : null;
    const flashSection = flashPart && write.has(flashPart.seq) ? [frameSection(flashPart, [titleFlashBlock(c.flash!.title)])] : [];
    const modelWrite = new Set([...write].filter((n) => n !== flashPart?.seq));
    const opening = c.opening;
    const inWritten = (fs: readonly FrameFinding[]) => fs.filter((f) => f.severity === 'PROBLEM' && (f.section === null || write.has(f.section)));
    const assemble = (written: readonly DraftSection[]): ScriptDraft => ({
      sections: c.parts.map((p) => written.find((s) => s.sequence === p.seq) ?? { ...base!.draft.sections.find((s) => s.sequence === p.seq)!, written: false }),
      pronunciations: [],
    });

    let draft: ScriptDraft;
    let repaired: number[] = [];
    let repairMends: Mend[] = [];
    const mends: string[] = [];
    const notes: string[] = [];
    if (mode === 'FACT_CHECK' || modelWrite.size === 0) {
      // 1–2. No writer and no repair: the version as it stands (a fact check alone), or only the title flash to write.
      await this.steps.skip('write');
      await this.steps.skip('repair');
      draft = assemble(flashSection);
    } else {
      // 1. The writer (never the title flash: code writes it).
      await this.ceiling.check();
      const answer = await this.steps.step('write', EpisodeScriptOutput, () => this.writing('write', episodeWriterSystemPrompt(opening), this.writerPrompt(modelWrite, base, brief)));
      // Slips of form are read before the checks (KI-999): none of them is worth the paid repair.
      const { out: written, mends: mended } = mendFrameOutput(answer, rules);
      draft = assemble([...sectionsFromOutput(written, c.parts, modelWrite), ...flashSection]);
      const order = c.parts.map((p) => p.key);
      const asked = c.parts.filter((p) => modelWrite.has(p.seq));
      const found = findings(draft);
      const problems = [...checkParts(written.parts.map((p) => p.key.trim()), asked, order), ...inWritten(found)];

      // 2. At most one repair, listing the problems, kept part by part.
      if (problems.length) {
        // The repair runs for the problems alone: a warning never starts one (KI-898). Now that it runs, it is told the
        // house-voice and echo warnings of the parts it mends as well, and is kept or not by the problems, as before.
        const voice = houseVoiceForRepair(found, problems, modelWrite);
        await ctx.progress(`The checks found ${problems.length} problem(s) in the writer's draft: one repair${voice.length ? ` (told ${voice.length} warning(s) on how it sounds in the parts it mends, too)` : ''}`, { problems: problems.map((p) => p.detail).slice(0, 20) });
        await this.ceiling.check();
        const before = draft;
        const repair = await this.steps.step('repair', RepairStep, () => this.unavailableOnError(() => this.writing('repair', episodeRepairSystemPrompt(opening, { subscribeAsk: Boolean(c.subscribeAsk) }), this.repairPrompt(modelWrite, before, [...problems, ...voice], brief))));
        if ('unavailable' in repair) {
          // A repair that cannot run (a permanent provider error) costs the paid draft nothing: its problems fail the gate.
          notes.push(`Repair unavailable: ${repair.unavailable} (the writer's draft is kept, with its ${problems.length} problem(s))`);
          await ctx.progress(`The repair could not run (${clip(repair.unavailable, 140)}): the writer's draft is kept, and the gate reports its problems`);
        } else if ('parts' in repair) {
          const again = mendFrameOutput(repair, rules);
          const next = assemble([...sectionsFromOutput(again.out, c.parts, modelWrite), ...flashSection]);
          const nextParts = checkParts(again.out.parts.map((p) => p.key), asked, order);
          const nextProblems = [...nextParts, ...inWritten(findings(next))];
          const whole = (d: ScriptDraft) => [...checkParts(d.sections.filter((x) => modelWrite.has(x.sequence) && x.blocks.length).map((x) => x.key), asked, order), ...inWritten(findings(d))];
          const kept = keepRepair({ draft, problems }, { draft: next, problems: nextProblems }, modelWrite, whole);
          const lost = next.sections.filter((x) => modelWrite.has(x.sequence) && !x.blocks.length && before.sections.some((y) => y.sequence === x.sequence && y.blocks.length)).map((x) => x.sequence);
          draft = kept.draft;
          repaired = kept.parts.sort((x, y) => x - y);
          repairMends = again.mends;
          await ctx.progress(
            repaired.length
              ? `The repair is kept for section${repaired.length > 1 ? 's' : ''} ${repaired.join(', ')}: ${kept.problems.length} problem(s) left of ${problems.length}${lost.length ? ` (it dropped or emptied section${lost.length > 1 ? 's' : ''} ${lost.join(', ')}: the writer's kept)` : ''}`
              : `The repair fixed no part (${nextProblems.length} problem(s) against the draft's ${problems.length}${lost.length ? `; it dropped or emptied section${lost.length > 1 ? 's' : ''} ${lost.join(', ')}` : ''}): the draft is kept`,
            { repaired, problems: kept.problems.length, lost },
          );
        }
      } else await this.steps.skip('repair');
      // What was mended in the version each part is kept in: the repair's, or the writer's.
      const theirs = c.parts.filter((p) => modelWrite.has(p.seq));
      const blocksOf = (seq: number) => draft.sections.find((s) => s.sequence === seq)?.blocks ?? [];
      mends.push(...mendsKept(mended, repairMends, theirs.map((p) => ({ key: p.key, seq: p.seq, repaired: repaired.includes(p.seq), blocks: blocksOf(p.seq) }))));
    }

    // 3. The fact checker, on the parts this run covers, against the union of the stories' evidence.
    await this.ceiling.check();
    const checking = draft;
    const fact = await this.steps.step('factCheck', FactStep, () => this.unavailableOnError(() => this.call('factCheck', episodeFactCheckSystemPrompt(opening, { subscribeAsk: Boolean(c.subscribeAsk) }), this.factCheckPrompt(checking, covered))));
    const answered = !('unavailable' in fact);
    let factCheck: ScriptContent['factCheck'] = null;
    let reviewChanges: ScriptReviewChange[] = [];
    let keyMap = new Map<string, string | null>();
    // Fail closed: what the fact check was to cover and could not stays unchecked until a later version's check answers.
    const unchecked = answered ? [] : all.filter((n) => write.has(n) || baseUnchecked.has(n));
    if ('unavailable' in fact) notes.push(`Fact check unavailable: ${fact.unavailable}${unchecked.length ? ` (section${unchecked.length > 1 ? 's' : ''} ${unchecked.join(', ')} unchecked)` : ''}`);
    else {
      // The fact checker may correct the parts it covers, never the title flash (the title, read aloud as it is).
      const read = withBlockRefs(fact);
      const allowed = new Set([...covered].filter((n) => n !== flashPart?.seq));
      const outcome = applyFramePatch(draft, read, allowed, findings, rules.resolvable);
      draft = outcome.draft;
      reviewChanges = outcome.changes;
      keyMap = outcome.keyMap;
      mends.push(...outcome.mends);
      const resolutionOf = { draft, changes: outcome.changes, keyMap: outcome.keyMap, notes: [] } satisfies ReviewOutcome;
      const checkedText = new Map(allBlocks(draft).map((b) => [b.key, b.text]));
      factCheck = {
        verdict: fact.verdict,
        issues: read.issues.map((i) => {
          const r = issueResolution(i.ref, resolutionOf);
          const text = r.ref ? checkedText.get(r.ref) : undefined;
          return { ref: r.ref, severity: i.severity, kind: i.kind, note: i.note, resolution: r.resolution, ...(text !== undefined && r.resolution.startsWith('open') ? { checkedText: text } : {}) } satisfies ScriptIssue;
        }),
      };
      const summary = reviewSummary('Fact checker', outcome.changes);
      if (summary) notes.push(summary);
    }
    if (base) draft = reviewCorrected(draft, base.draft, write);
    const carried = base
      ? carryFactIssues({
          base: { version: base.row.version, draft: base.draft, issues: factIssuesOf(base.content) },
          draft,
          keyMaps: [keyMap],
          reviewed: answered ? covered : new Set<number>(),
          rewritten: write,
          found: factCheck?.issues ?? [],
        })
      : [];

    // 4. The quality report and the version.
    const final = findings(draft);
    const missing = checkParts(draft.sections.filter((s) => s.blocks.length).map((s) => s.key), c.parts);
    const report = frameReport([...missing, ...final], { factCheck, carried, unavailable: 'unavailable' in fact ? fact.unavailable : null, unchecked, stories: c.stories, subscribeAsk: Boolean(c.subscribeAsk), titleFlash: Boolean(c.flash), tagline: Boolean(rules.tagline), mends });
    const blocks = allBlocks(draft);
    const words = blocks.reduce((n, b) => n + b.wordCount, 0);
    const durationSec = round1(blocks.reduce((n, b) => n + b.estimatedDurationSec, 0));
    const record: EpisodeScriptMeta = {
      episodeId: c.episode.id,
      orderVersion: c.episode.orderVersion,
      parts: c.parts.map((p) => ({ seq: p.seq, key: p.key, words: p.words, aim: p.aim, ahead: p.ahead })),
      stories: c.stories.map((s) => ({ key: s.key, projectId: s.projectId, scriptId: s.scriptId, scriptVersion: s.scriptVersion, voiceAssemblyId: s.voiceAssemblyId, cited: s.cited, payoff: s.payoff, openers: openersOf(s) })),
      ownWords,
      unchecked,
      ...(c.flash ? { opening: { style: 'TITLE_FLASH' as const, title: c.flash.title, specifics: c.flash.specifics } } : {}),
      ...(c.subscribeAsk ? { subscribeAsk: { key: c.subscribeAsk.key } } : {}),
      ...(rules.tagline ? { tagline: rules.tagline } : {}),
    };
    // What the gate and the later stages read the version by: validated before it is saved.
    const parsedMeta = EpisodeScriptMeta.safeParse(record);
    if (!parsedMeta.success) throw new NonRetryableError(`The frame script's episode record does not validate (${fieldIssues('content.episode', parsedMeta.error)})`);
    const meta = parsedMeta.data;
    const content: ScriptContent = {
      engineVersion: 1,
      architecture: null,
      narrator: {
        persona: c.channel.presenter?.name ?? 'The channel\'s presenter',
        tone: c.channel.personality.join(', ') || c.style.label,
        approach: 'First person, on screen, to one viewer: the cold open, the introduction, the transitions and the conclusion around the approved stories.',
      },
      centralQuestion: { text: c.episode.logline || c.episode.theme, posedIn: null, answeredIn: null },
      pronunciations: [],
      performanceNotes: c.channel.delivery ? [c.channel.delivery] : [],
      editor: null,
      factCheck,
      ...(base ? { carriedFactIssues: carried } : {}),
      provenance: {
        origin: mode,
        baseVersion: base?.row.version ?? null,
        baseId: base?.row.id ?? null,
        sections: [...write].sort((x, y) => x - y),
        brief,
        requestedBy: (await this.requester()) ?? null,
        changeLog: null,
        guide: c.channel.guide,
      },
      reviewChanges,
      episode: meta,
    };
    const claimIds = new Map([...c.union.claims.values()].map((x) => [x.key, x.id] as const));
    const targetDurationSec = Math.round(c.parts.reduce((n, p) => n + p.words.target / FRAME_WORDS_PER_SECOND, 0));
    const spend = await this.spent();
    // What the version as saved still has in the parts this run wrote or fact-checked (the fact check's kept changes included).
    const touched = new Set([...write, ...covered]);
    const problemsLeft = [...missing, ...final].filter((f) => f.severity === 'PROBLEM' && (f.section === null || touched.has(f.section))).length;
    const saved = await ctx.db.$transaction((tx) =>
      saveVersion(tx, {
        projectId: ctx.project.id,
        languageVersionId: ctx.languageVersion.id,
        architectureId: null,
        dossierClaimIds: claimIds,
        jobId: ctx.job.id,
        revisionOfId: base?.row.id ?? null,
        notes: brief,
        draft,
        content,
        report,
        stats: {
          mode,
          problemsLeft,
          frame: { episodeId: c.episode.id, orderVersion: c.episode.orderVersion, storiesSec: c.storiesSec, window: c.window, tight: c.tight },
          parts: draft.sections.map((s) => ({ seq: s.sequence, key: s.key, words: s.blocks.reduce((n, b) => n + b.wordCount, 0), budget: c.parts.find((p) => p.seq === s.sequence)!.words, written: s.written })),
          // The parts a fact check that answered covered in this run, and those still waiting for one.
          factChecked: answered ? [...covered] : [],
          unchecked,
          words,
          durationSec,
          repaired: repaired.length > 0,
          // The parts the repair's version was kept for.
          repairedParts: repaired,
          models: this.models,
          notes,
          estimatedCostUsd: spend,
          elapsedMs: Date.now() - started,
        },
        targetDurationSec,
        status: 'IN_REVIEW',
      }),
    );
    await this.steps.clear();
    await ctx.progress(
      `Frame script v${saved.version} saved for review: ${draft.sections.length} parts, ${words} words, ${fmtClock(durationSec)} — quality gate ${report.passed ? 'PASSED' : `NOT PASSED (${report.checks.filter((x) => x.status === 'FAIL').map((x) => x.label).join('; ')})`}`,
      { scriptId: saved.id, version: saved.version, superseded: saved.superseded },
    );
    return { scriptId: saved.id, version: saved.version, qualityPassed: report.passed, words, durationSec, sections: draft.sections.length, mode, frame: true, ...(base ? { revisionOf: base.row.version } : {}), estimatedCostUsd: spend };
  }

  private writerPrompt(write: ReadonlySet<number>, base: LoadedFrame | null, brief: string | null): string {
    const c = this.context;
    const parts = [renderFrameContext(c, base ? write : null, { narration: true })];
    if (base) {
      parts.push('', `# The frame as it stands (v${base.row.version}): the parts you do not rewrite stay word for word as they are`, renderFrameDraft(base.draft.sections));
      parts.push('', `# Rewrite section${write.size > 1 ? 's' : ''} ${[...write].join(', ')} (${c.parts.filter((p) => write.has(p.seq)).map((p) => p.key).join(', ')}) and return only ${write.size > 1 ? 'those parts' : 'that part'}`);
    }
    parts.push('', "# The director's brief (answer it; it never overrides the evidence)", brief ?? 'None.');
    return parts.join('\n');
  }

  private repairPrompt(write: ReadonlySet<number>, draft: ScriptDraft, problems: readonly FrameFinding[], brief: string | null): string {
    return [
      renderFrameContext(this.context, write.size === this.context.parts.length ? null : write),
      '',
      '# Your draft',
      renderFrameDraft(draft.sections, write),
      '',
      '# The problems the checks found (fix every one)',
      ...problems.map((p) => `- ${p.detail} [${p.kind}]`),
      '',
      "# The director's brief",
      brief ?? 'None.',
    ].join('\n');
  }

  private factCheckPrompt(draft: ScriptDraft, write: ReadonlySet<number>): string {
    const c = this.context;
    const keys = [...new Set(allBlocks(draft).flatMap((b) => b.claimKeys))].filter((k) => c.union.has(k));
    const only = write.size === c.parts.length ? null : write;
    // KI-999: without the stories the checker cut the thoughts that carry one into the next, could not see an ending
    // told too early, and without the lengths its own cuts were refused.
    const lengths = c.parts.map((p) => {
      const title = c.flash && p.role === 'COLD_OPEN';
      return `- ${p.seq}. ${p.key}: ${title ? 'the title, left as it is' : `${p.words.min} to ${p.words.max} words`}`;
    });
    const stories = c.stories.flatMap((s) => {
      const heard = c.parts.filter((p) => !p.ahead.includes(s.key)).map((p) => p.key);
      const when = `already heard in ${heard.join(', ')}; still to come before that`;
      return ['', `## ${s.key} — ${s.title} (${when})`, ...s.narration.map((b) => renderStoryBlock(s.key, b))];
    });
    return [
      `Episode: ${c.episode.theme || c.episode.logline} — running order v${c.episode.orderVersion} (${c.order.join(' · ')})`,
      `Stories: ${c.stories.map((s) => `${s.key} ${s.title}`).join('; ')}`,
      '',
      `# The frame script${only ? ` — check only section${only.size > 1 ? 's' : ''} ${[...only].join(', ')}; the others are shown for context` : ''}`,
      renderFrameDraft(draft.sections),
      '',
      '# The length of each part, in spoken words (a change that leaves a part outside it is refused: replace what you cut, do not only cut)',
      ...lengths,
      '',
      '# The stories in playback order, as they are approved and narrated (shown to check the frame against: only the frame may be changed)',
      ...stories,
      '',
      `# Evidence: the ${keys.length} claims the frame cites, with their verdicts`,
      renderClaims(c.union, keys) || '(none)',
    ].join('\n');
  }

  /** A call that writes parts (the writer's, the repair's), asked once more when its answer is cut off (KI-979). */
  private writing<T>(step: 'write' | 'repair', system: string, content: string): Promise<T> {
    // Left beside the steps of the job's saved progress: a cut-off is no step's answer.
    const mark = `${step}.cutOff`;
    const known = this.steps.left(mark, z.literal(true)) !== null;
    const cutOff = `The ${step === 'write' ? 'writer' : 'repair'}'s answer was cut off at its length limit`;
    return onceMoreWhenCutOff((effort) => this.call<T>(step, system, content, effort), {
      known,
      keep: () => this.steps.leave(mark, true),
      before: async () => {
        const next = known ? ' in an earlier attempt: asked with less thinking straight away' : ': asked once more, with less thinking';
        await this.ctx.progress(`${cutOff}${next}`, { step });
        await this.ceiling.check();
      },
    });
  }

  private async call<T>(step: EpisodeScriptStep, system: string, content: string, effort: ReasoningEffort = this.cfg.effort[step]): Promise<T> {
    const { ctx, cfg } = this;
    const task = EPISODE_SCRIPT_TASKS[step];
    const schema = (step === 'factCheck' ? EpisodeFactCheckOutput : EpisodeScriptOutput) as unknown as z.ZodType<T>;
    const r = await ctx.callProvider(
      'ai',
      'generateObject',
      () =>
        ctx.providers.ai.generateObject({
          task,
          schema,
          schemaName: step === 'factCheck' ? 'EpisodeScriptFactCheck' : 'EpisodeScript',
          // The channel's style and fiction policy, then (for the parts' writer) what the frame's parts do that a story does not.
          system: `${withHonestyLabels(withFictionPolicy(withScriptStyle(system, this.context.style, 'script'), this.context.fictionDevices), this.context.honestyLabels ?? 'tag')}${step === 'factCheck' ? '' : `\n\n${frameStyleOverride(this.context.opening)}`}`,
          messages: [{ role: 'user', content }],
          effort,
          maxTokens: cfg.maxTokens[step],
          ...(cfg.models[step] ? { model: cfg.models[step] } : {}),
          signal: ctx.signal,
        }),
      { request: { task, step }, summarize: (x) => summarize(x.object) },
    );
    this.models[step] = r.meta.model;
    return r.object;
  }

  /** The fact checker that cannot run (a permanent provider error) is reported, not fatal; an account out of credit stops the job (KI-967). */
  private async unavailableOnError<T>(fn: () => Promise<T>): Promise<T | { unavailable: string }> {
    try {
      return await fn();
    } catch (err) {
      if (outOfCredit(err)) throw err;
      if (err instanceof ProviderError && !err.retryable) return { unavailable: err.message };
      throw err;
    }
  }

  private async requester(): Promise<string | null> {
    const ev = await this.ctx.db.projectEvent.findFirst({ where: { jobId: this.ctx.job.id, type: 'JOB_QUEUED' }, orderBy: { createdAt: 'asc' }, select: { data: true } });
    const actor = (ev?.data as { actor?: unknown } | null)?.actor;
    return typeof actor === 'string' ? actor : null;
  }

  private async spent(): Promise<number> {
    const [row] = await this.ctx.db.$queryRaw<{ spent: string | null }[]>`
      SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd))::text AS spent FROM provider_calls WHERE job_id = ${this.ctx.job.id}::uuid`;
    return Math.round(Number(row?.spent ?? 0) * 10_000) / 10_000;
  }
}

function summarize(x: unknown): Record<string, unknown> {
  const o = x as Partial<EpisodeScriptOutput & EpisodeFactCheckOutput>;
  if (Array.isArray(o.parts)) return { parts: o.parts.length, blocks: o.parts.reduce((n, p) => n + p.blocks.length, 0) };
  return { issues: o.issues?.length ?? 0, edits: o.edits?.length ?? 0, removals: o.removals?.length ?? 0 };
}

// ── The quality report ───────────────────────────────────────────────────────

/** A check of the report and the kinds of finding it holds. Every kind but UNCHECKED belongs to one check (KI-979). */
export interface FrameCheck {
  id: string;
  label: string;
  kinds: readonly FrameCheckKind[];
}

const CHECKS: readonly FrameCheck[] = [
  { id: 'episode.parts', label: 'Every part of the running order, once', kinds: ['PARTS'] },
  { id: 'episode.words', label: 'Word budgets', kinds: ['WORDS'] },
  { id: 'episode.claim-keys', label: 'Claim keys resolve to the stories\' approved claims', kinds: ['CLAIM_KEY'] },
  { id: 'episode.spoilers', label: 'No payoff before its story', kinds: ['SPOILER'] },
  { id: 'episode.framing-figures', label: 'Framing lines carry no figures', kinds: ['FRAMING_FIGURE'] },
  { id: 'episode.sourcing', label: 'Figures, dates and names are in a cited claim', kinds: ['UNSOURCED'] },
  { id: 'episode.citations', label: "Facts cite their claims, in a class their verdicts allow", kinds: ['UNCITED', 'CLASS'] },
  { id: 'episode.wording', label: 'Uncertain claims worded as their verdicts require', kinds: ['WORDING'] },
  { id: 'episode.quotes', label: 'Quotations are verified quotations of the cited claims', kinds: ['QUOTE'] },
  { id: 'episode.interiority', label: 'No invented thoughts, feelings or motives', kinds: ['INTERIORITY'] },
  // KI-898: its findings are warnings, so it reads WARN at worst and never fails the report.
  { id: 'episode.house-voice', label: 'House voice: no stock phrases, machine-writing patterns or announced bridges', kinds: ['HOUSE_VOICE'] },
  // KI-979: warnings too.
  { id: 'episode.echo', label: 'No link repeats the line just heard or about to be heard', kinds: ['ECHO'] },
];

/**
 * The check of a frame that opens on its title (SW-033); a teaser is not shown one. Until KI-979 no check held these
 * two kinds, so an intro that still gave a story away reached the owner as "checks passed".
 */
const OPENING_CHECK: FrameCheck = { id: 'episode.opening', label: 'The title said word for word, and an intro that gives no story away', kinds: ['TITLE', 'INTRO_SPOILER'] };

/** The check of a frame written with the episode's one ask to subscribe (SW-055); a frame without it is not shown one. */
const SUBSCRIBE_CHECK: FrameCheck = { id: 'episode.subscribe', label: 'One ask to subscribe, straight after the first story', kinds: ['SUBSCRIBE'] };

/** The check of a frame whose channel has a tagline (KI-999); a channel without one is not shown it. */
const HOST_CHECK: FrameCheck = {
  id: 'episode.host-lines',
  label: 'Hello, the tagline and goodbye',
  kinds: ['HOST_LINES'],
};

/**
 * Every check of the report that holds findings of the coded checks, the conditional ones included. The rest of its
 * rows are not findings: the fact check's (episode.fact-check, episode.fact-checked) and episode.narration.
 */
export const FRAME_CHECKS: readonly FrameCheck[] = [...CHECKS, OPENING_CHECK, SUBSCRIBE_CHECK, HOST_CHECK];

/** The sections a check's rewrite needs (KI-979), once each and in order; none when one of them is not known. */
const sectionsOfCheck = (at: readonly (number | null)[]): { sections?: number[] } =>
  at.length && at.every((n) => n !== null) ? { sections: [...new Set(at as readonly number[])].sort((a, b) => a - b) } : {};

/**
 * The frame's quality report: one check per kind of finding, the fact check's open critical issues, and the measured
 * inputs. `subscribeAsk`: the frame was written with the episode's one ask to subscribe (SW-055), which is checked too;
 * `titleFlash`: it opens on its title (SW-033), checked too; `tagline`: its channel has one (KI-999), checked too. A
 * finding is never dropped: one of a conditional check shows that check whatever the caller said. `mends`: what code
 * put right in the paid answers (KI-999), listed with the report.
 *
 * A check that is not PASS names the `sections` its result rests on (its problems', else its warnings'; KI-979), so
 * "rewrite what failed" can send those parts alone. It names none when a finding is about the whole script.
 */
export function frameReport(
  findings: readonly FrameFinding[],
  extra: { factCheck: ScriptContent['factCheck']; carried: readonly ScriptIssue[]; unavailable: string | null; unchecked?: readonly number[]; stories: readonly Pick<FrameStory, 'key' | 'measured'>[]; subscribeAsk?: boolean; titleFlash?: boolean; tagline?: boolean; mends?: readonly string[] },
): QualityReport {
  const holds = (c: FrameCheck) => findings.some((f) => c.kinds.includes(f.kind));
  const asked = new Map<FrameCheck, boolean | undefined>([
    [OPENING_CHECK, extra.titleFlash],
    [SUBSCRIBE_CHECK, extra.subscribeAsk],
    [HOST_CHECK, extra.tagline],
  ]);
  const shown = FRAME_CHECKS.filter((c) => !asked.has(c) || asked.get(c) || holds(c));
  const checks: QualityCheck[] = shown.map((c) => {
    const fs = findings.filter((f) => c.kinds.includes(f.kind));
    const problems = fs.filter((f) => f.severity === 'PROBLEM');
    const status = problems.length ? 'FAIL' : fs.length ? 'WARN' : 'PASS';
    return { id: c.id, label: c.label, status, detail: fs.length ? fs.map((f) => f.detail).join('; ') : 'None found', metric: fs.length, threshold: 0, ...sectionsOfCheck((problems.length ? problems : fs).map((f) => f.section)) };
  });
  // The fact check's open critical issues, its own and those carried from the base: settled by fixing the words.
  const open = [...(extra.factCheck?.issues ?? []), ...extra.carried].filter(openCritical);
  checks.push({
    id: 'episode.fact-check',
    label: 'Fact check',
    status: open.length ? 'FAIL' : 'PASS',
    detail: open.length ? open.map((i) => `${i.ref}: ${i.kind === 'SPOILER' ? 'gives a story away before it plays: ' : ''}${i.note} (${i.resolution})`).join('; ') : (extra.factCheck?.verdict ?? 'No open fact issue'),
    metric: open.length,
    threshold: 0,
    ...sectionsOfCheck(open.map((i) => (i.ref === null ? null : (parseRef(i.ref)?.sequence ?? null)))),
  });
  // Fail closed, under its own id: a fact checker that did not answer, or parts no fact check that answered has
  // covered, stop approval too, and a fact check alone of the version (revise.factCheck) settles them, not a rewrite.
  const unchecked = extra.unchecked ?? [];
  const notChecked = extra.unavailable !== null || unchecked.length > 0;
  checks.push({
    id: 'episode.fact-checked',
    label: 'Every part covered by a fact check that answered',
    status: notChecked ? 'FAIL' : 'PASS',
    detail: notChecked
      ? `Not fact-checked${extra.unavailable !== null ? ` (${extra.unavailable})` : ''}${unchecked.length ? `: section${unchecked.length > 1 ? 's' : ''} ${unchecked.join(', ')} unchecked` : ''}: ${AWAITS_FACT_CHECK}`
      : 'Every part covered',
    metric: unchecked.length,
    threshold: 0,
  });
  const estimated = extra.stories.filter((s) => !s.measured).map((s) => s.key);
  checks.push({ id: 'episode.narration', label: "The stories' payoffs from their measured narration", status: estimated.length ? 'WARN' : 'PASS', detail: estimated.length ? `No measured narration for ${estimated.join(', ')}: payoff claims taken from the script's estimated timing` : 'Every story measured', metric: estimated.length, threshold: 0 });
  return {
    passed: checks.every((c) => c.status !== 'FAIL'),
    generatedAt: new Date().toISOString(),
    checks,
    normalizations: [...(extra.mends ?? [])],
    coherenceIssues: [],
    measurements: [],
  };
}
